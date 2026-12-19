"""Translate the application's speech request at the provider boundary."""

from __future__ import annotations

import base64
import json
from typing import Any

import httpx

from .config import Target


def speech_request(target: Target, body: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    provider = target.provider
    metadata = body.get("metadata") or {}
    instructions = body.get("instructions") or metadata.get("emotion_prompt")
    fmt = body.get("response_format") or "mp3"
    mimo = provider.protocol == "mimo_chat_audio"
    if mimo:
        messages = []
        if instructions:
            messages.append({"role": "user", "content": instructions})
        messages.append({"role": "assistant", "content": body["input"]})
        audio = {"format": fmt}
        if "voicedesign" not in target.model.lower():
            voice = body.get("voice")
            audio["voice"] = (
                voice
                if voice and voice != "mimo_default"
                else provider.voice or "mimo_default"
            )
        payload = {"model": target.model, "messages": messages, "audio": audio}
        path = "/chat/completions"
    else:
        payload = {**body, "model": target.model}
        if not metadata.get("audio_url") and "music_length_ms" not in metadata:
            payload.pop("metadata", None)
            payload.setdefault("voice", "alloy")
            if instructions:
                payload["instructions"] = instructions
        path = "/audio/speech"

    return provider.url + path, payload


def mimo_audio(raw: bytes) -> bytes:
    try:
        data = json.loads(raw)["choices"][0]["message"]["audio"]["data"]
        return base64.b64decode(data, validate=True)
    except (KeyError, IndexError, TypeError, ValueError):
        raise ValueError("MiMo returned invalid audio data.") from None


async def request_speech(
    client: httpx.AsyncClient,
    target: Target,
    body: dict[str, Any],
) -> httpx.Response:
    url, payload = speech_request(target, body)
    result = await client.post(
        url, headers=target.provider.headers, json=payload, follow_redirects=False
    )
    result.raise_for_status()
    if target.provider.protocol != "mimo_chat_audio":
        return result
    content = mimo_audio(result.content)
    fmt = body.get("response_format") or "mp3"
    return httpx.Response(
        200,
        content=content,
        request=result.request,
        headers={"content-type": "audio/mpeg" if fmt == "mp3" else f"audio/{fmt}"},
    )
