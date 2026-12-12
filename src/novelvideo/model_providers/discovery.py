"""Explicit connection checks. Saving a provider never makes a billable request."""

from __future__ import annotations

import json

import httpx

from .config import PROTOCOLS, Provider, Target


async def discover(provider: Provider) -> list[str]:
    comfy = provider.protocol == "comfyui_native"
    path = "/system_stats" if comfy else "/models"
    async with httpx.AsyncClient(timeout=15, follow_redirects=False) as client:
        response = await client.get(provider.url + path, headers=provider.headers)
        response.raise_for_status()
        data = response.json()
    if not isinstance(data, dict):
        raise ValueError("Invalid model list.")
    if comfy:
        if "system" not in data:
            raise ValueError("Invalid ComfyUI server response.")
        return []
    models = data.get("data", data.get("models"))
    if not isinstance(models, list):
        raise ValueError("No model list. Enter a model name manually.")
    names = []
    for item in models:
        name = item.get("id") or item.get("name") if isinstance(item, dict) else item
        if isinstance(name, str) and 0 < len(name.strip()) <= 256:
            names.append(name.strip())
    return sorted(set(names).difference(provider.excluded_models))[:4096]


async def test_agent(target: Target) -> None:
    """Check the Responses stream and an actual tool call, without executing a tool."""
    provider = target.provider
    if "agent" not in PROTOCOLS[provider.protocol]:
        raise ValueError("This protocol does not support Agent requests.")
    payload = {
        "model": target.model,
        "input": "Call check_connection with no arguments.",
        "tools": [
            {
                "type": "function",
                "name": "check_connection",
                "parameters": {
                    "type": "object",
                    "properties": {},
                    "additionalProperties": False,
                },
            }
        ],
        "tool_choice": "required",
        "stream": True,
        "store": False,
    }
    async with httpx.AsyncClient(timeout=30, follow_redirects=False) as client:
        async with client.stream(
            "POST", provider.url + "/responses", headers=provider.headers, json=payload
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line.startswith("data:") or line[5:].strip() == "[DONE]":
                    continue
                event = json.loads(line[5:])
                if not isinstance(event, dict):
                    continue
                item = event.get("item")
                if event.get("type") == "response.output_item.done" and isinstance(
                    item, dict
                ):
                    if (
                        item.get("type") == "function_call"
                        and item.get("name") == "check_connection"
                    ):
                        return
    raise ValueError("The Responses stream did not return the requested tool call.")
