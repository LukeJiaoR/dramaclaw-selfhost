"""OpenAI-compatible embeddings, pinned to a project's vector space."""

from __future__ import annotations

import httpx

from novelvideo.embedding_models import EmbeddingModelSpec, builtin_embedding_target


async def embed(spec: EmbeddingModelSpec, texts: list[str]) -> list[list[float]]:
    target = builtin_embedding_target(spec)
    if not texts:
        return []
    payload = {"model": target.model, "input": texts, "dimensions": spec.dimensions}
    async with httpx.AsyncClient(timeout=60, follow_redirects=False) as client:
        result = await client.post(
            target.provider.url + "/embeddings",
            headers=target.provider.headers,
            json=payload,
        )
        result.raise_for_status()
        rows = sorted(result.json()["data"], key=lambda row: row["index"])
    if len(rows) != len(texts) or any(
        row["index"] != index or len(row["embedding"]) != spec.dimensions
        for index, row in enumerate(rows)
    ):
        raise ValueError("Embedding result does not match this project's vector space.")
    return [row["embedding"] for row in rows]
