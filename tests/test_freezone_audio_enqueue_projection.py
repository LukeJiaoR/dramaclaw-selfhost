"""Freezone speech pins its project-state inputs at enqueue time.

Two assertions carry equal weight.  With a projector installed the enqueued
payload gains the ``projection`` envelope and the worker needs nothing from the
project database; with none installed the payload is exactly the payload this
route has always produced -- same keys, and no store opened either.  The second
one is the rollback, so "looks the same" is not enough for it.

The projection also has to stay small: only the one or two character rows the
resolution actually consults travel with the task, never the whole table.
"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from novelvideo.api.schemas import FreezoneAudioSpeechRequest, FreezoneAudioVoiceRef
from novelvideo.models import NovelCharacter
from novelvideo.project_context import ProjectContext

TASK_TYPE = "freezone_audio_speech"


def _character(name: str, *, is_main: bool = False, description: str = "") -> NovelCharacter:
    return NovelCharacter(
        name=name,
        is_main=is_main,
        description=description,
        reference_audio_path=f"assets/voices/{name}.wav",
        reference_audio_sha256=f"sha-{name}",
    )


class _FakeCharacterStore:
    """Stands in for the project SQLite store on the enqueue side."""

    def __init__(self, characters) -> None:
        self.state_dir = "/state/alice/demo"
        self.project_dir = "/output/alice/demo"
        self._characters = list(characters)
        self.list_characters_calls = 0
        self.close_calls = 0

    async def list_characters(self):
        self.list_characters_calls += 1
        return list(self._characters)

    async def close(self) -> None:
        self.close_calls += 1


class _RealProjector:
    """Stands in for the projector a non-inline deployment installs."""

    async def build(self, store, config, *, task_type):
        from novelvideo.task_backend.projection import build_projection

        return await build_projection(store, config, task_type=task_type)


@pytest.fixture
def speech_harness(monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    from novelvideo.api.routes import freezone

    project_dir = tmp_path / "output" / "alice" / "demo"
    project_dir.mkdir(parents=True, exist_ok=True)
    payloads: list[dict] = []
    store = _FakeCharacterStore(
        [
            _character("小明"),
            _character("旁白主角", is_main=True),
            _character("路人甲"),
        ]
    )
    store.project_dir = str(project_dir)
    store.state_dir = str(tmp_path / "state" / "alice" / "demo")
    voice_path = project_dir / "assets" / "voices" / "小明.wav"
    voice_path.parent.mkdir(parents=True, exist_ok=True)
    voice_path.write_bytes(b"voice")
    ctx = ProjectContext(
        project_id="proj",
        project_name="demo",
        owner_username="alice",
        owner_id="user-alice",
        owner_type="user",
        requester_username="bob",
        requester_user_id="user-bob",
        requester_principals=(("user", "user-bob"),),
        effective_role="editor",
        home_node_id="home",
        is_home_node=True,
        output_dir=project_dir,
        state_dir=Path(store.state_dir),
        runtime_dir=tmp_path / "runtime",
    )

    async def fake_resolve(project, user, **kwargs):
        return ctx, "alice", "demo", project_dir, str(project_dir)

    async def fake_enqueue(_ctx, **kwargs):
        payloads.append(kwargs["payload"])
        return SimpleNamespace(
            task_state=SimpleNamespace(task_id="task-1"), backend="inline", queue="default"
        )

    async def fake_store_for_context(_ctx):
        return store

    async def catalog(*, user_id, project_id):
        assert (user_id, project_id) == ("user-bob", "proj")
        return [
            {"id": key, "gatewayModel": model, "request": {"endpoint": endpoint}}
            for key, model, endpoint in (
                ("index-tts-2", "upstream-tts", "audio/speech"),
                ("seed-audio-1.0", "seed-audio-1.0", "audio/speech"),
                ("cosyvoice-v3.5-flash", "cosyvoice-v3.5-flash", "audio/speech"),
                ("voice-enrollment", "voice-enrollment", "audio/voice_design"),
            )
        ], True

    monkeypatch.setattr("novelvideo.audio.voice_design_service.project_audio_catalog", catalog)
    monkeypatch.setattr(freezone, "_resolve_freezone_project", fake_resolve)
    monkeypatch.setattr(
        freezone,
        "get_task_backend",
        lambda: SimpleNamespace(enqueue_project_task=fake_enqueue),
    )
    monkeypatch.setattr(freezone, "make_sqlite_store_for_context", fake_store_for_context)
    monkeypatch.setattr(freezone, "_project_job_response", lambda **kwargs: {"ok": True})
    monkeypatch.setattr(
        "novelvideo.project_config.load_effective_narration_style_for_voice_from_state_dir",
        lambda state_dir: "first_person",
    )
    monkeypatch.setattr(
        "novelvideo.project_config.load_narrator_reference_audio_from_state_dir",
        lambda state_dir: {
            "path": "assets/voices/narrator.wav",
            "sha256": "sha-narrator",
            "updated_at": "2026-08-13T00:00:00+00:00",
        },
    )

    return SimpleNamespace(
        module=freezone, ctx=ctx, payloads=payloads, store=store, project_dir=project_dir
    )


@pytest.fixture
def projector_installed():
    from novelvideo.ports.registry import _PORTS, register_port

    register_port("task_projection", _RealProjector())
    yield
    _PORTS.pop("task_projection", None)


@pytest.fixture
def projector_absent():
    from novelvideo.ports.registry import _PORTS

    previous = _PORTS.pop("task_projection", None)
    yield
    if previous is not None:
        _PORTS["task_projection"] = previous


def _speech_body(**overrides) -> FreezoneAudioSpeechRequest:
    body = {
        "text": "旁白响起。",
        "voice_ref": FreezoneAudioVoiceRef(scope="character_default", character_name="小明"),
    }
    body.update(overrides)
    return FreezoneAudioSpeechRequest(**body)


async def _enqueue_speech(harness, **overrides) -> dict:
    await harness.module.freezone_audio_speech(
        project="proj", body=_speech_body(**overrides), user={"username": "bob"}
    )
    return harness.payloads[-1]


@pytest.mark.asyncio
async def test_speech_payload_gains_the_projection_when_installed(
    speech_harness, projector_installed
) -> None:
    payload = await _enqueue_speech(speech_harness)

    projection = payload["projection"]
    assert projection["task_type"] == TASK_TYPE
    fields = projection["fields"]
    assert fields["narration_style"] == "first_person"
    assert fields["narrator_reference_audio"]["path"] == "assets/voices/narrator.wav"
    assert fields["voice_character"]["name"] == "小明"
    assert fields["narrator_main_character"]["name"] == "旁白主角"


@pytest.mark.asyncio
async def test_speech_projection_carries_only_the_characters_actually_consulted(
    speech_harness, projector_installed
) -> None:
    """One named voice plus the narrator main -- never the whole character table."""
    payload = await _enqueue_speech(speech_harness)

    blob = json.dumps(payload["projection"], ensure_ascii=False)
    assert "路人甲" not in blob
    assert blob.count("小明") >= 1
    assert speech_harness.store.list_characters_calls == 2


@pytest.mark.asyncio
async def test_speech_payload_is_unchanged_when_no_projector_is_installed(
    speech_harness, projector_absent
) -> None:
    payload = await _enqueue_speech(speech_harness)

    assert "projection" not in payload
    assert set(payload) == {
        "job_id",
        "project_dir",
        "text",
        "emotion_prompt",
        "voice_ref",
        "clone_model",
        "account_voice_username",
        "target_episode",
        "target_beat",
        "billing",
    }
    # Even without a projector, the enqueue-side prerequisite check resolves
    # the selected voice once before allocating the job.
    assert speech_harness.store.list_characters_calls == 1
    assert payload["clone_model"] == payload["billing"]["pricing_model"] == "seed-audio-1.0"


@pytest.mark.asyncio
async def test_ee_clone_choice_keeps_visible_catalog_id_separate_from_gateway_model(monkeypatch):
    from unittest.mock import AsyncMock
    from novelvideo.api.routes.freezone import _audio_clone_choices

    catalog = AsyncMock(return_value=([
        {"catalogId": "catalog-other", "id": "index-tts-2", "gatewayModel": "tts-route",
         "request": {"endpoint": "audio/speech"}},
        {"catalogId": "catalog-seed", "id": "doubao-seed", "gatewayModel": "seed-audio-1.0",
         "request": {"endpoint": "audio/speech"}},
    ], False))
    monkeypatch.setattr("novelvideo.audio.voice_design_service.project_audio_catalog", catalog)
    choices = await _audio_clone_choices(SimpleNamespace(requester_user_id="user", project_id="p"))
    catalog.assert_awaited_once_with(user_id="user", project_id="p")
    assert [(c["id"], c["model"]) for c in choices] == [
        ("catalog-seed", "seed-audio-1.0"), ("catalog-other", "tts-route"),
    ]


@pytest.mark.asyncio
async def test_voice_design_target_requires_voice_id_for_clone(monkeypatch):
    from unittest.mock import AsyncMock
    from novelvideo.api.routes.freezone import _audio_clone_choices

    catalog = AsyncMock(return_value=([
        {"catalogId": "catalog-seed", "gatewayModel": "seed-audio-1.0",
         "request": {"endpoint": "audio/speech"}},
        {"catalogId": "catalog-qwen-vd", "gatewayModel": "qwen3-tts-vd",
         "request": {"endpoint": "audio/speech"}},
        {"catalogId": "catalog-qwen-design", "gatewayModel": "qwen-voice-design",
         "request": {"endpoint": "audio/voice-designs"}, "targetModel": "catalog-qwen-vd"},
    ], False))
    monkeypatch.setattr("novelvideo.audio.voice_design_service.project_audio_catalog", catalog)
    choices = await _audio_clone_choices(SimpleNamespace(requester_user_id="user", project_id="p"))
    assert [(c["id"], c["requiresVoiceId"]) for c in choices] == [
        ("catalog-seed", False), ("catalog-qwen-vd", True),
    ]


@pytest.mark.asyncio
async def test_explicit_clone_model_uses_local_gateway_alias(speech_harness, projector_absent):
    payload = await _enqueue_speech(speech_harness, clone_model_id="index-tts-2")
    assert payload["clone_model"] == payload["billing"]["pricing_model"] == "index-tts-2"


@pytest.mark.asyncio
@pytest.mark.parametrize("key", ["deleted-model", "voice-enrollment", "cosyvoice-v3.5-flash"])
async def test_incompatible_clone_model_never_enqueued(speech_harness, key):
    from fastapi import HTTPException

    with pytest.raises(HTTPException) as error:
        await _enqueue_speech(speech_harness, clone_model_id=key)
    assert error.value.status_code == 409
    assert speech_harness.payloads == []


@pytest.mark.asyncio
async def test_speech_payload_keeps_nonempty_canvas_context(
    speech_harness, projector_absent
) -> None:
    payload = await _enqueue_speech(
        speech_harness, canvas_id="canvas-1", node_id="audio-1"
    )

    assert payload["canvas_id"] == "canvas-1"
    assert payload["node_id"] == "audio-1"


@pytest.mark.asyncio
async def test_oversized_speech_projection_raises_on_the_enqueue_side(
    speech_harness, projector_installed, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The size cap belongs to the machine that built the projection, not the worker."""
    from novelvideo.task_backend.projection import MAX_PROJECTION_BYTES

    speech_harness.store._characters = [
        _character("小明", description="x" * (MAX_PROJECTION_BYTES + 1024))
    ]

    with pytest.raises(ValueError, match="投射超出体积上限"):
        await _enqueue_speech(speech_harness)

    assert speech_harness.payloads == []
    # Both the voice prerequisites and projection builder own their store.
    assert speech_harness.store.close_calls == 2


async def _run_enqueued_speech(harness, monkeypatch: pytest.MonkeyPatch) -> dict:
    from novelvideo.freezone.audio_node import FreezoneAudioSpeechResult
    from novelvideo.task_backend.runners import freezone as runner

    payload = await _enqueue_speech(harness)
    seen = {}

    async def fake_store(ctx):
        assert ctx is harness.ctx
        assert "projection" not in payload
        return harness.store

    async def fake_generate(**kwargs):
        seen.update(kwargs)
        audio = harness.project_dir / "outputs" / "speech.mp3"
        audio.parent.mkdir(parents=True, exist_ok=True)
        audio.write_bytes(b"audio")
        return FreezoneAudioSpeechResult(
            audio_path=audio,
            duration_ms=1000,
            mime_type="audio/mpeg",
            model="indextts2",
            voice_source="character_default",
            voice_sha256="sha-小明",
        )

    monkeypatch.setattr(runner, "_update", lambda *_a, **_k: None)
    monkeypatch.setattr("novelvideo.api.deps.make_sqlite_store_for_context", fake_store)
    monkeypatch.setattr(
        "novelvideo.freezone.audio_node.generate_freezone_audio_speech", fake_generate
    )
    monkeypatch.setattr(
        "novelvideo.api.deps.make_static_url_for_context", lambda *_a, **_k: "/static/x.mp3"
    )
    result = await runner._run_freezone_audio_speech_async({"payload": payload}, harness.ctx)
    assert result["job_id"] == payload["job_id"]
    assert seen["account_voice_username"] == "bob"
    assert seen["username"] == "alice"
    return seen


@pytest.mark.asyncio
async def test_speech_runner_consumes_enqueued_projection_without_reopening_store(
    speech_harness, projector_installed, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = await _run_enqueued_speech(speech_harness, monkeypatch)
    assert seen["store"] is None
    projection = seen["projection"]
    assert projection.task_type == TASK_TYPE
    assert projection.require("voice_character")["name"] == "小明"
    assert projection.require("narration_style") == "first_person"
    assert speech_harness.store.close_calls == 2


@pytest.mark.asyncio
async def test_speech_runner_loads_project_when_no_projection_is_installed(
    speech_harness, projector_absent, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen = await _run_enqueued_speech(speech_harness, monkeypatch)
    assert seen["projection"] is None
    assert seen["store"] is speech_harness.store
    assert speech_harness.store.close_calls == 2
