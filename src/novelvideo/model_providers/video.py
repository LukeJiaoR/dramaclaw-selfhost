"""Provider-specific wire formats. Job ownership, retries and receipts stay in the runner."""

from __future__ import annotations

import asyncio
import base64
import copy
import mimetypes
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote, urlencode, urlsplit
from uuid import uuid4

import httpx

from .config import Target


async def frame_input(value: str) -> str:
    """Native protocols accept local frames without a public object store."""
    if value.startswith(("https://", "http://", "data:")):
        return value
    path = Path(value)
    mime = mimetypes.guess_type(path.name)[0] or "image/png"
    content = await asyncio.to_thread(path.read_bytes)
    return f"data:{mime};base64,{base64.b64encode(content).decode()}"


def _frame(value: str) -> tuple[str, str]:
    prefix, separator, encoded = value.partition(";base64,")
    if not separator or not prefix.startswith("data:image/") or not encoded:
        raise ValueError("Select a local first frame for this video provider.")
    return prefix[5:], encoded


async def _workflow(target: Target, payload: dict) -> dict:
    graph = copy.deepcopy(target.provider.workflow or {})
    prompt_set = False
    uploaded = False
    for node in graph.values():
        inputs = node["inputs"]
        title = str((node.get("_meta") or {}).get("title", "")).lower()
        kind = node["class_type"]
        if (
            not prompt_set
            and (
                "prompt" in title
                or "提示" in title
                or kind
                in {
                    "CLIPTextEncode",
                    "Text Multiline",
                    "CR Text",
                }
            )
            and "negative" not in title
            and "负面" not in title
        ):
            for field in ("text", "prompt"):
                if field in inputs and isinstance(inputs[field], str):
                    inputs[field] = payload["prompt"]
                    prompt_set = True
                    break
        for name, terms in (
            ("width", ("width", "宽")),
            ("height", ("height", "高")),
            ("duration", ("duration", "second", "时长", "秒")),
        ):
            if name in payload and any(term in title for term in terms):
                for key in (name, "value", "Number", "seconds"):
                    if key in inputs and not isinstance(inputs[key], list):
                        inputs[key] = payload[name]
                        break
        if kind == "LoadImage" and payload.get("image") and not uploaded:
            mime, encoded = _frame(payload["image"])
            filename = uuid4().hex + (mimetypes.guess_extension(mime) or ".png")
            async with httpx.AsyncClient(timeout=60, follow_redirects=False) as client:
                response = await client.post(
                    target.provider.url + "/upload/image",
                    headers=target.provider.headers,
                    files={
                        "image": (
                            filename,
                            base64.b64decode(encoded, validate=True),
                            mime,
                        )
                    },
                )
                response.raise_for_status()
                inputs["image"] = response.json()["name"]
            uploaded = True
    if not prompt_set or (payload.get("image") and not uploaded):
        raise ValueError("Workflow is missing a positive prompt or LoadImage node.")
    return {"prompt": graph}


def _volcengine(payload: dict) -> dict:
    meta = payload.get("metadata") or {}
    content: list[dict[str, Any]] = [{"type": "text", "text": payload["prompt"]}]
    for role, url in (
        ("first_frame", payload.get("image")),
        ("last_frame", meta.get("last_frame_image")),
    ):
        if url:
            content.append(
                {"type": "image_url", "image_url": {"url": url}, "role": role}
            )
    for media in ("image", "video", "audio"):
        field = media + "_url"
        for url in meta.get(f"reference_{media}s") or []:
            content.append(
                {"type": field, field: {"url": url}, "role": "reference_" + media}
            )
    body = {
        "model": payload["model"],
        "content": content,
        "duration": payload["duration"],
    }
    for field in (
        "ratio",
        "resolution",
        "generate_audio",
        "watermark",
        "return_last_frame",
        "seed",
    ):
        if field in meta:
            body[field] = meta[field]
    return body


def _autodl_h3(payload: dict) -> dict:
    meta = payload.get("metadata") or {}
    width, height = payload.get("width"), payload.get("height")
    resolution = str(meta.get("resolution") or payload.get("resolution") or "")
    portrait = meta.get("ratio") in {"9:16", "3:4"}
    low = "480" in resolution
    if width and height:
        portrait = int(height) > int(width)
        if not low and "768" not in resolution:
            low = min(int(width), int(height)) <= 600
    body = {
        "prompt": payload["prompt"],
        "duration": min(15, max(1, round(float(payload["duration"])))),
        "resolution": ("480p" if low else "768p") + ("竖" if portrait else "横"),
    }
    seed = payload.get("seed", meta.get("seed"))
    if seed not in (None, ""):
        body["seed"] = int(seed)
    images = [
        payload.get("image"),
        meta.get("first_frame_image"),
        meta.get("last_frame_image"),
        *(meta.get("reference_images") or []),
    ]
    audios = [meta.get("reference_audio"), *(meta.get("reference_audios") or [])]
    for kind, values, limit in (("image", images, 9), ("audio", audios, 3)):
        refs = list(dict.fromkeys(v for v in values if v))
        for index, ref in enumerate(refs[:limit]):
            body[f"ref_{kind}_{index}"] = ref
    return body


async def submission(target: Target, payload: dict) -> tuple[str, dict]:
    provider = target.provider
    base = provider.url
    if provider.protocol == "autodl_comfyui_h3":
        workflow = quote(target.model, safe="")
        return f"{base}/api/v1/comfyui/comfyui_workflow/{workflow}", _autodl_h3(payload)
    if provider.protocol == "comfyui_native":
        return base + "/prompt", await _workflow(target, payload)
    if provider.protocol == "volcengine_omni":
        return base + "/contents/generations/tasks", _volcengine(payload)
    if provider.protocol == "veo3":
        meta = payload.get("metadata") or {}
        instance: dict[str, Any] = {"prompt": payload["prompt"]}
        if payload.get("image"):
            mime, data = _frame(payload["image"])
            instance["image"] = {"mimeType": mime, "bytesBase64Encoded": data}
        params = {
            "durationSeconds": payload["duration"],
            "aspectRatio": meta.get("ratio", "16:9"),
            "resolution": meta.get("resolution", "720p"),
        }
        model = quote(target.model.removeprefix("models/"), safe="")
        return f"{base}/models/{model}:predictLongRunning", {
            "instances": [instance],
            "parameters": params,
        }
    return base + "/video/generations", payload


def _operation_id(name: str) -> str:
    if not re.fullmatch(r"(?:models/[\w.-]+/)?operations/[\w-]+", name):
        raise ValueError("Invalid operation name.")
    return base64.urlsafe_b64encode(name.encode()).decode().rstrip("=")


def poll_url(target: Target, task_id: str) -> str:
    provider = target.provider
    if provider.protocol == "veo3":
        name = base64.urlsafe_b64decode(task_id + "=" * (-len(task_id) % 4)).decode()
        if _operation_id(name) != task_id:
            raise ValueError("Invalid operation ID.")
        return f"{provider.url}/{name}"
    path = {
        "autodl_comfyui_h3": "api/v1/comfyui/comfyui_workflow/result",
        "comfyui_native": "history",
        "volcengine_omni": "contents/generations/tasks",
    }.get(
        provider.protocol,
        "video/generations",
    )
    if task_id in {"", ".", ".."}:
        raise ValueError("Invalid task ID.")
    return f"{provider.url}/{path}/{quote(task_id, safe='')}"


def normalize_task(target: Target, data: dict, task_id: str = "") -> dict:
    provider = target.provider
    if provider.protocol == "autodl_comfyui_h3":
        item = data.get("data") or {}
        if str(data.get("code", "success")).lower() != "success":
            raise ValueError("AutoDL workflow request failed.")
        if not task_id:
            if not item.get("task_id"):
                raise ValueError("AutoDL did not return a task ID.")
            return {"id": item["task_id"], "status": "queued"}
        for result in item.get("results") or []:
            url = result.get("url")
            if url and (result.get("type") == "video" or ".mp4" in url.lower()):
                return {"id": task_id, "status": "completed", "video_url": url}
        terminal = str(item.get("status")).upper() in {
            "SUCCESS",
            "FAILED",
            "FAILURE",
            "ERROR",
        }
        return {"id": task_id, "status": "failed" if terminal else "running"}
    if provider.protocol == "comfyui_native":
        if not task_id:
            return {"id": data.get("prompt_id"), "status": "queued"}
        item = data.get(task_id, {})
        status = item.get("status") or {}
        if status.get("status_str") == "error":
            return {"id": task_id, "status": "failed"}
        for node in (item.get("outputs") or {}).values():
            for key in ("videos", "gifs", "images"):
                for artifact in node.get(key) or []:
                    filename = str(artifact.get("filename") or "")
                    if filename.lower().endswith((".mp4", ".webm", ".mov")):
                        query = urlencode(
                            {
                                "filename": filename,
                                "type": artifact.get("type") or "output",
                                "subfolder": artifact.get("subfolder") or "",
                            }
                        )
                        return {
                            "id": task_id,
                            "status": "completed",
                            "video_url": f"{provider.url}/view?{query}",
                        }
        return {
            "id": task_id,
            "status": "failed" if status.get("completed") else "running",
        }
    if provider.protocol == "veo3":
        operation = _operation_id(data["name"]) if data.get("name") else task_id
        if data.get("error"):
            return {"id": operation, "status": "failed"}
        if not data.get("done"):
            return {"id": operation, "status": "running"}
        samples = (
            data.get("response", {})
            .get("generateVideoResponse", {})
            .get("generatedSamples", [])
        )
        url = samples[0].get("video", {}).get("uri") if samples else None
        return {
            "id": operation,
            "status": "completed" if url else "failed",
            "video_url": url,
        }
    task = data.get("data") if isinstance(data.get("data"), dict) else data
    task = dict(task)
    task.setdefault("id", task.get("taskId"))
    status = str(task.get("status") or task.get("state") or "queued").lower()
    task["status"] = "failed" if status in {"error", "cancelled", "expired"} else status
    for field in ("content", "result", "output"):
        part = task.get(field)
        if isinstance(part, dict) and part.get("video_url"):
            task["video_url"] = part["video_url"]
    if task.get("output_url"):
        task["video_url"] = task["output_url"]
    return task


def download_headers(target: Target, url: str) -> dict[str, str]:
    """Only the configured origin may receive credentials, never a CDN or redirect."""
    provider = target.provider
    if provider.protocol not in {"veo3", "comfyui_native"}:
        return {}
    base, result = urlsplit(provider.url), urlsplit(url)
    if (result.scheme, result.netloc) != (base.scheme, base.netloc):
        return {}
    return provider.headers
