"""Check resource ownership before the test suite's store-cleanup fixture runs."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from novelvideo.api import deps
from novelvideo.api.routes import generation
from novelvideo.api.schemas import SingleVideoRequest, VideoComposeRequest
from novelvideo.models import NovelVisualBeat


@pytest.fixture
def project(tmp_path, monkeypatch):
    ctx = SimpleNamespace(
        project_id="demo",
        owner_project_label="owner/demo",
        is_home_node=True,
        output_dir=tmp_path / "output",
        state_dir=tmp_path / "state",
    )
    resolved = deps.ProjectResolution(
        ctx=ctx,
        username="owner",
        project_name="demo",
        project_dir=ctx.output_dir,
        output_dir=str(ctx.output_dir),
        state_dir=str(ctx.state_dir),
        runtime_dir=str(tmp_path / "runtime"),
    )
    monkeypatch.setattr(
        generation, "_resolve_generation_project", AsyncMock(return_value=resolved)
    )
    return ctx


async def test_compose_closes_beat_only_store_before_enqueue(project, monkeypatch):
    async with deps.sqlite_store_for_context_scope(
        project, load_graph_state=False
    ) as seed:
        await seed.add_visual_beats(
            [NovelVisualBeat(episode_number=1, beat_number=1, narration="one")]
        )

    opened = []
    factory = deps.make_sqlite_store_for_context

    async def open_store(ctx, *, load_graph_state):
        assert ctx is project and load_graph_state is False
        store = await factory(ctx, load_graph_state=load_graph_state)
        opened.append(store)
        return store

    async def enqueue(ctx, **job):
        assert len(opened) == 1 and opened[0].is_closed()
        assert ctx is project
        assert job["payload"]["beats"][0]["narration_segment"] == "one"
        return SimpleNamespace(
            task_state=SimpleNamespace(task_id="one"), queue="ffmpeg", backend="inline"
        )

    monkeypatch.setattr(deps, "make_sqlite_store_for_context", open_store)
    backend = SimpleNamespace(enqueue_project_task=enqueue)
    monkeypatch.setattr(generation, "get_task_backend", lambda: backend)
    result = await generation.compose_video("demo", 1, VideoComposeRequest(), user={})
    assert result["task_id"] == "one"


async def test_single_video_closes_store_on_missing_beat(project, monkeypatch):
    store = SimpleNamespace(
        get_beats_as_dicts=AsyncMock(return_value=[]), close=AsyncMock()
    )
    monkeypatch.setattr(
        deps, "make_sqlite_store_for_context", AsyncMock(return_value=store)
    )
    result = await generation.generate_single_video(
        "demo", 1, 2, SingleVideoRequest(), user={}
    )
    assert result == {"ok": False, "error": "Beat 2 not found"}
    store.close.assert_awaited_once_with()


@pytest.mark.parametrize("cancel", [False, True])
async def test_panel_closes_store_even_if_context_setup_fails(
    project, monkeypatch, cancel
):
    store = SimpleNamespace(
        get_beats_as_dicts=AsyncMock(
            return_value=[], side_effect=asyncio.CancelledError if cancel else None
        ),
        close=AsyncMock(),
    )
    monkeypatch.setattr(
        deps, "make_sqlite_store_for_context", AsyncMock(return_value=store)
    )
    with pytest.raises(asyncio.CancelledError if cancel else HTTPException):
        await generation.get_seedance2_beat_status("demo", 1, 2, user={})
    store.close.assert_awaited_once_with()
