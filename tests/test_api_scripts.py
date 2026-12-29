from __future__ import annotations

from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from novelvideo.api import deps

pytestmark = pytest.mark.m03


class _ScriptEpisodeStore:
    def __init__(self, identity_ids: list[str]):
        self.closed = False
        self.episode = SimpleNamespace(identity_ids=identity_ids)
        self.get_episode_calls: list[int] = []

    async def close(self):
        self.closed = True

    async def get_episode_from_graph(self, episode_num: int):
        self.get_episode_calls.append(episode_num)
        return self.episode


def _script_client(monkeypatch, tmp_path, identity_ids: list[str], *, ctx=None):
    from novelvideo.api.routes import scripts
    from novelvideo.api.deps import ProjectResolution
    from novelvideo.utils.path_resolver import PathResolver

    store = _ScriptEpisodeStore(identity_ids)
    clean_calls = []

    async def fake_make_sqlite_store(username: str, project: str, *, load_graph_state):
        assert load_graph_state is False
        assert username == "alice"
        assert project == "demo"
        return store

    async def fake_resolve_project_scope(project, user, *, required_role="viewer"):
        assert project == "demo"
        assert user == {"username": "alice"}
        return ProjectResolution(
            ctx=ctx,
            username="alice",
            project_name="demo",
            project_dir=tmp_path,
            output_dir=str(tmp_path),
            state_dir=str(tmp_path / "state"),
            runtime_dir=str(tmp_path / "runtime"),
        )

    def fake_clean_sketches(self):
        clean_calls.append(self)
        return []

    monkeypatch.setattr(scripts, "resolve_project_scope", fake_resolve_project_scope)
    monkeypatch.setattr(deps, "make_sqlite_store", fake_make_sqlite_store)
    monkeypatch.setattr(
        deps,
        "make_sqlite_store_for_context",
        lambda ctx, **kwargs: fake_make_sqlite_store("alice", "demo", **kwargs),
    )
    monkeypatch.setattr(PathResolver, "clean_sketches", fake_clean_sketches)

    app = FastAPI()
    app.include_router(scripts.router, prefix="/api/v1")
    app.dependency_overrides[scripts.get_api_user] = lambda: {"username": "alice"}

    return TestClient(app), store, clean_calls


def test_script_generate_requires_identity_plan_before_side_effects(
    monkeypatch, tmp_path
):
    client, store, clean_calls = _script_client(monkeypatch, tmp_path, [])

    response = client.post("/api/v1/projects/demo/episodes/2/script/generate", json={})

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert body["code"] == "identity_plan_required"
    assert body["error"]
    assert store.get_episode_calls == [2]
    assert store.closed is True
    assert clean_calls == []


def test_script_without_context_preserves_sketches(monkeypatch, tmp_path):
    client, store, clean_calls = _script_client(monkeypatch, tmp_path, ["秦_幼年"])

    response = client.post("/api/v1/projects/demo/episodes/2/script/generate", json={})

    assert response.status_code == 200
    body = response.json()
    assert body["ok"] is False
    assert "project context" in body["error"]
    assert store.get_episode_calls == [2]
    assert store.closed is True
    assert clean_calls == []


def test_pipeline_script_step_uses_script_writer_task_type():
    from novelvideo.api.routes.pipeline import _STEP_MAP

    assert _STEP_MAP["script"][0] == "script_writer"


@pytest.mark.parametrize("rejected", [False, True])
def test_script_submit_preserves_previews_for_duplicate_or_rejected_tasks(
    monkeypatch, tmp_path, rejected
):
    from novelvideo.api.routes import scripts

    ctx = SimpleNamespace(project_id="test-project")
    client, store, clean_calls = _script_client(
        monkeypatch, tmp_path, ["hero"], ctx=ctx
    )

    async def enqueue(context, **kwargs):
        assert context is ctx
        assert kwargs["task_type"] == "script_writer"
        assert store.closed
        if rejected:
            raise RuntimeError("queue full")
        return SimpleNamespace(
            task_state=SimpleNamespace(task_id="already-running"),
            backend="inline",
            queue=None,
        )

    monkeypatch.setattr(
        scripts,
        "get_task_backend",
        lambda: SimpleNamespace(enqueue_project_task=enqueue),
    )
    if rejected:
        with pytest.raises(RuntimeError, match="queue full"):
            client.post("/api/v1/projects/demo/episodes/2/script/generate", json={})
    else:
        response = client.post(
            "/api/v1/projects/demo/episodes/2/script/generate", json={}
        )
        assert response.json()["task_id"] == "already-running"
    assert clean_calls == []
