"""The CE direct path must work without a provider hub, NewAPI DB or real inference."""

from __future__ import annotations

import base64
import json
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from novelvideo import config, embedding_models
from novelvideo.api.routes import model_gateway
from novelvideo.chat import service
from novelvideo.model_gateway_settings import (
    get_builtin_media_model_catalog,
    get_effective_agent_llm_config,
    get_effective_newapi_config,
    save_custom_newapi_gateway,
    set_model_gateway_mode,
)
from novelvideo.model_providers import config as routes
from novelvideo.model_providers import audio, discovery, embedding, video


@pytest.fixture(autouse=True)
def local(tmp_path, monkeypatch):
    monkeypatch.setenv("ST_EDITION", "ce")
    monkeypatch.delenv("ST_CONTROL_PLANE_DSN", raising=False)
    monkeypatch.setenv("NEWAPI_PROVISIONER_ENABLED", "false")
    monkeypatch.setattr(config, "STATE_DIR", str(tmp_path))
    monkeypatch.setattr(
        model_gateway, "restart_shared_codex_runtime_when_idle", lambda: None
    )


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(model_gateway.router)
    return TestClient(app)


def provider(name="a", protocol="openai", **kwargs):
    return {
        "id": name,
        "name": name,
        "protocol": protocol,
        "baseUrl": f"https://{name}.invalid",
        "apiKey": f"secret-for-{name}",
        **kwargs,
    }


def bind(model, service="a"):
    return {"providerId": service, "model": model}


def draft():
    return {
        "providers": [provider(), provider("b")],
        "bindings": {
            "agent": bind("codex-demo"),
            "text": bind("writer", "b"),
            "vision": bind("vision-model"),
            "image": bind("artist"),
            "video": bind("movie"),
            "tts": bind("narrator"),
            "embedding": bind("vector"),
        },
        "overrides": {"CONTENT_REWRITER_MODEL": bind("rewrite-special")},
        "embeddingDimensions": 2,
    }


def activate(data=None):
    return routes.save_config(routes.ProviderConfig.model_validate(data or draft()))


def test_save_read_rotate_and_reject_stale_config(client):
    save_custom_newapi_gateway(base_url="https://legacy.invalid", api_key="legacy")
    path = "/model-gateway/builtin/config"
    response = client.post(path, json=draft())
    assert response.status_code == 200, response.text
    assert response.json()["runtime"]["configured"]
    status = client.get("/model-gateway/config")
    assert "secret-for-" not in response.text + status.text
    assert status.json()["data"]["builtin"] == response.json()["data"]
    assert status.json()["data"]["mode"] == "builtin"
    agent = status.json()["data"]["agent"]
    assert agent["mode"] == get_effective_agent_llm_config().mode == "builtin"
    assert agent["configured"] and agent["model"] == "codex-demo"
    assert not agent["apiKeyPreview"]
    assert status.json()["data"]["builtin"]["providers"][0]["hasKey"]
    assert not get_effective_newapi_config().api_key
    assert service._codex_model() == "codex-demo"
    overrides = service._codex_gateway_config_overrides("https://a.invalid/v1")
    path_json = next(
        item for item in overrides if item.startswith("model_catalog_json=")
    )
    catalog = json.loads(Path(json.loads(path_json.split("=", 1)[1])).read_text())
    entry = next(model for model in catalog["models"] if model["slug"] == "codex-demo")
    assert entry["supports_search_tool"] is False
    assert service._codex_turn_gateway_credentials() == (
        "secret-for-a",
        "https://a.invalid/v1",
    )
    assert get_effective_agent_llm_config().base_url == "https://a.invalid/v1"
    data = draft()
    assert client.post(path, json=data).status_code == 409
    data["revision"] = response.json()["data"]["revision"]
    del data["providers"][0]["apiKey"]
    data["providers"][0]["baseUrl"] = "https://another.invalid"
    assert client.post(path, json=data).status_code == 400
    assert (
        client.post(
            "/model-gateway/builtin/test", json={"provider": data["providers"][0]}
        ).status_code
        == 400
    )
    data["providers"][0]["baseUrl"] = "https://a.invalid"
    assert client.post(path, json=data).status_code == 200
    assert routes.resolve("agent").provider.key == "secret-for-a"
    set_model_gateway_mode("custom")
    assert routes.resolve("agent") is None
    assert get_effective_newapi_config().api_key == "legacy"


def test_provider_names_round_trip_without_changing_routes(client):
    data = draft()
    data["providers"][0]["alternateNames"] = ["Previous channel"]
    saved = activate(data)
    first = client.get("/model-gateway/config").json()["data"]["builtin"]
    assert first["providers"][0]["alternateNames"] == ["Previous channel"]
    assert "apiKey" not in first["providers"][0]
    # An older settings page may omit the new field on a normal save.
    provider_data = data["providers"][0]
    del provider_data["alternateNames"], provider_data["apiKey"]
    data["revision"] = saved.revision
    after = activate(data)
    assert after.providers[0].alternate_names == ["Previous channel"]
    assert after.target("agent") == saved.target("agent")
    assert after.providers[0].key == "secret-for-a"
    provider_data.update(
        baseUrl="https://other.invalid",
        apiKey="new",
        alternateNames=["Previous channel"],
    )
    data["revision"] = after.revision
    assert not activate(data).providers[0].alternate_names


def test_isolation_and_missing_assignments(client, monkeypatch):
    activate({"providers": [provider()], "bindings": {"text": bind("only")}})
    with pytest.raises(ValueError, match="No vision"):
        routes.resolve_text("FREEZONE_VISION_MODEL")
    assert not get_effective_agent_llm_config().api_key
    assert get_builtin_media_model_catalog("video") == []
    monkeypatch.setenv("ST_CONTROL_PLANE_DSN", "ee")
    assert routes.resolve("text") is None
    assert client.post("/model-gateway/builtin/config", json=draft()).status_code == 403
    assert (
        client.post(
            "/model-gateway/builtin/test", json={"provider": provider()}
        ).status_code
        == 403
    )


@pytest.mark.parametrize(
    "bad",
    [
        {"providers": [provider(baseUrl="https://me:pwd@host.invalid")]},
        {"providers": [provider(baseUrl="https://host.invalid?token=abc")]},
        {"providers": [provider(), provider()]},
        {"bindings": {"image": bind("absent", "missing")}},
        {
            "providers": [provider(protocol="mimo_chat_audio")],
            "bindings": {"text": bind("wrong")},
        },
    ],
)
def test_invalid_config_cannot_replace_good_config(bad, client):
    first = activate()
    response = client.post(
        "/model-gateway/builtin/config",
        json={**draft(), "revision": first.revision, **bad},
    )
    assert response.status_code == 400
    assert "secret-for-" not in response.text
    assert routes.active_config().revision == first.revision


def test_routes_and_defaults(monkeypatch):
    data = draft()
    data["overrides"]["COGNEE_LLM_MODEL"] = bind("knowledge")
    activate(data)
    monkeypatch.setattr(
        config,
        "_newapi_text_openai_model",
        lambda name, **kw: (name, kw["base_url"], kw["api_key"]),
    )
    model = config.get_newapi_text_pydantic_model
    assert model("CONTENT_REWRITER_MODEL") == (
        "rewrite-special",
        "https://a.invalid/v1",
        "secret-for-a",
    )
    assert model("FREEZONE_TEXT_WRITER_MODEL")[0:2] == (
        "writer",
        "https://b.invalid/v1",
    )
    assert model("FREEZONE_VISION_MODEL")[0] == "vision-model"
    assert model("LLM_MODEL", capability="cognee.llm")[0] == "knowledge"
    assert model("LLM_MODEL")[0] == "writer"
    assert config.get_sketch_generation_config()["model"] == "artist"
    assert config.get_render_generation_config()["base_url"] == "https://a.invalid/v1"
    assert get_builtin_media_model_catalog("image")[0]["provider"] == "openai"
    assert get_builtin_media_model_catalog("audio")[0]["gatewayModel"] == "narrator"
    from novelvideo.freezone.video_node import resolve_freezone_video_backend
    from novelvideo.generators.video_generator import NewApiVideoGenerator

    assert resolve_freezone_video_backend(None) == "newapi_movie"
    video_model = NewApiVideoGenerator()
    assert (video_model.model, video_model.base_url) == (
        "movie",
        "https://a.invalid/v1",
    )


async def test_media_catalog_and_recommendations():
    from novelvideo.api.routes.freezone import _resolve_catalog_request
    from novelvideo.freezone.workflow_preflight import (
        resolve_generation_recommendations,
    )

    activate()
    for media, kind, model in [
        ("image", "imageGenNode", "artist"),
        ("video", "videoNode", "movie"),
    ]:
        nodes = [{"node_type": kind, "id": "1", "data": {"model": "recommended"}}]
        catalog = get_builtin_media_model_catalog(media)
        assert not resolve_generation_recommendations(
            nodes, {kind: {"ok": True, "data": catalog}}
        )
        _, _, entry = await _resolve_catalog_request(
            media, nodes[0]["data"]["model"], {}
        )
        assert entry["gatewayModel"] == model


def mock_requests(monkeypatch, handler):
    original = httpx.AsyncClient
    transport = httpx.MockTransport(handler)
    monkeypatch.setattr(
        httpx, "AsyncClient", lambda **kw: original(**kw, transport=transport)
    )


def test_model_removal_survives_sync_and_old_clients_without_changing_routes(
    client, monkeypatch
):
    data = draft()
    data["providers"][0].update(
        models=["keep", "hide"], excludedModels=["hide", "hide"]
    )
    data["providers"][1]["models"] = ["hide"]
    saved = activate(data)
    current = client.get("/model-gateway/config").json()["data"]["builtin"]
    assert current["providers"][0]["models"] == ["keep"]
    assert current["providers"][0]["excludedModels"] == ["hide"]
    assert current["providers"][1]["models"] == ["hide"]
    assert "apiKey" not in current["providers"][0]

    def handle(request):
        return httpx.Response(200, json={"data": [{"id": "hide"}, {"id": "new"}]})

    mock_requests(monkeypatch, handle)
    # Simulate an older client that resubmits the full upstream list.
    data["revision"] = saved.revision
    first, second = data["providers"]
    del first["excludedModels"], first["apiKey"]
    for provider_data, expected in [(first, ["new"]), (second, ["hide", "new"])]:
        result = client.post(
            "/model-gateway/builtin/test", json={"provider": provider_data}
        )
        assert result.status_code == 200
        assert result.json()["data"]["models"] == expected
    response = client.post("/model-gateway/builtin/config", json=data)
    assert response.status_code == 200
    after = routes.active_config()
    assert after.providers[0].models == ["keep"]
    assert after.providers[0].excluded_models == ["hide"]
    assert after.target("agent") == saved.target("agent")
    assert after.providers[0].key == "secret-for-a"

    # Restoring the last entry explicitly clears exclusions for future syncs.
    first["excludedModels"] = []
    data["revision"] = after.revision
    restored = activate(data)
    assert restored.providers[0].models == ["keep", "hide"]
    assert not restored.providers[0].excluded_models


def test_provider_exclusions_do_not_follow_an_endpoint_change():
    data = draft()
    first = data["providers"][0]
    first.update(models=[], excludedModels=["codex-demo"])
    saved = activate(data)
    assert saved.target("agent").model == "codex-demo"
    data["revision"] = saved.revision
    del first["excludedModels"]
    first.update(
        baseUrl="https://other.invalid", apiKey="replacement", models=["codex-demo"]
    )
    updated = activate(data)
    assert not updated.providers[0].excluded_models
    assert updated.providers[0].models == ["codex-demo"]


async def test_discovery_and_agent_tool_stream(monkeypatch):
    paths = []

    def handle(request):
        paths.append(request.url.path)
        assert request.headers["Authorization"] == "Bearer secret-for-a"
        if request.method == "GET":
            return httpx.Response(
                200, json={"data": [{"id": "x"}, {"id": "x"}, {"id": "y"}]}
            )
        payload = json.loads(request.content)
        assert (
            payload["stream"]
            and not payload["store"]
            and payload["model"] == "codex-demo"
        )
        event = {
            "type": "response.output_item.done",
            "item": {"type": "function_call", "name": "check_connection"},
        }
        return httpx.Response(200, text="data: " + json.dumps(event) + "\n\n")

    mock_requests(monkeypatch, handle)
    target = activate().target("agent")
    assert await discovery.discover(target.provider) == ["x", "y"]
    await discovery.test_agent(target)
    assert paths == ["/v1/models", "/v1/responses"]


async def test_mimo_and_openai_audio():
    def handle(request):
        payload = json.loads(request.content)
        if request.url.path == "/chat/completions":
            assert request.headers["api-key"] == "secret-for-a"
            assert payload["messages"][1]["content"] == "hello"
            assert "voice" not in payload["audio"]
            data = base64.b64encode(b"clip").decode()
            return httpx.Response(
                200, json={"choices": [{"message": {"audio": {"data": data}}}]}
            )
        assert request.url.path == "/v1/audio/speech"
        assert payload["voice"] == "alloy" and payload["model"] == "narrator"
        return httpx.Response(200, content=b"clip")

    body = {"input": "hello", "instructions": "calm"}
    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        for protocol, name in (
            ("mimo_chat_audio", "mimo-voicedesign"),
            ("openai", "narrator"),
        ):
            target = routes.Target(
                routes.Provider.model_validate(provider(protocol=protocol)), name
            )
            assert (await audio.request_speech(client, target, body)).content == b"clip"


async def test_embeddings_pin_vector_space(monkeypatch):
    saved = activate()
    spec = embedding_models.embedding_model_binding_for_new_project()

    def handle(request):
        assert request.url.path == "/v1/embeddings"
        assert json.loads(request.content)["model"] == "vector"
        return httpx.Response(
            200, json={"data": [{"index": 0, "embedding": [1.0, 2.0]}]}
        )

    mock_requests(monkeypatch, handle)
    assert await embedding.embed(spec, ["hello"]) == [[1.0, 2.0]]
    activate({**draft(), "revision": saved.revision, "embeddingDimensions": 3})
    with pytest.raises(RuntimeError, match="original embedding"):
        await embedding.embed(spec, ["hello"])


async def test_video_protocols_and_workflow_privacy():
    def target(protocol):
        return routes.Target(
            routes.Provider.model_validate(provider(protocol=protocol)), "demo"
        )

    payload = {
        "prompt": "sunrise",
        "duration": 6,
        "model": "demo",
        "image": "data:image/png;base64,YQ==",
    }
    ark = target("volcengine_omni")
    url, body = await video.submission(ark, payload)
    assert url.endswith("/contents/generations/tasks")
    assert body["content"][1]["role"] == "first_frame"
    assert (
        video.normalize_task(ark, {"content": {"video_url": "ok"}})["video_url"] == "ok"
    )
    veo = target("veo3")
    url, body = await video.submission(veo, payload)
    assert url.endswith("/models/demo:predictLongRunning")
    assert body["instances"][0]["image"]["bytesBase64Encoded"] == "YQ=="
    name = "models/demo/operations/123"
    task = video.normalize_task(veo, {"name": name})
    assert video.poll_url(veo, task["id"]).endswith(name)
    assert not video.download_headers(veo, "https://a.invalid.example/movie")
    graph = {
        "1": {"class_type": "CLIPTextEncode", "inputs": {"text": "private workflow"}}
    }
    saved = activate(
        {
            "providers": [provider(protocol="comfyui_native", workflow=graph)],
            "bindings": {"video": bind("workflow")},
        }
    )
    assert "private workflow" not in json.dumps(saved.public())
    comfy = saved.target("video")
    _, body = await video.submission(comfy, {"prompt": "new"})
    assert body["prompt"]["1"]["inputs"]["text"] == "new"
    assert comfy.provider.workflow == graph
    history = {"123": {"outputs": {"2": {"gifs": [{"filename": "result.mp4"}]}}}}
    result = video.normalize_task(comfy, history, "123")
    assert (
        result["status"] == "completed"
        and "/view?filename=result.mp4" in result["video_url"]
    )


async def test_direct_chat_and_first_frame_video_on_loopback(monkeypatch, tmp_path):
    """Exercise real HTTP transports including the job runner, with no external calls."""
    from unittest.mock import AsyncMock

    from aiohttp import web
    from aiohttp.test_utils import TestServer
    from novelvideo.generators import video_generator as runner
    from novelvideo.llm_gateway import call_llm_gateway

    calls = []

    async def handle(request):
        calls.append(
            (request.method, request.path, request.headers.get("Authorization"))
        )
        if request.path == "/v1/chat/completions":
            body = await request.json()
            return web.json_response(
                {"choices": [{"message": {"content": body["model"]}}]}
            )
        if request.path == "/v1/images/generations":
            body = await request.json()
            assert body["model"] == "image-test"
            return web.json_response(
                {"created": 1, "data": [{"url": str(server.make_url("/image"))}]}
            )
        if request.path == "/image":
            return web.Response(body=b"image", content_type="image/png")
        if request.path == "/v1/audio/speech":
            body = await request.json()
            assert body["model"] == "audio-test"
            assert body["voice"] == "alloy"
            return web.Response(body=b"speech", content_type="audio/mpeg")
        if request.path == "/api/v3/contents/generations/tasks":
            body = await request.json()
            assert body["content"][1]["image_url"]["url"].startswith(
                "data:image/png;base64,"
            )
            return web.json_response({"id": "accepted"})
        if request.path == "/api/v3/contents/generations/tasks/accepted":
            return web.json_response(
                {
                    "id": "accepted",
                    "status": "succeeded",
                    "content": {"video_url": str(server.make_url("/result"))},
                }
            )
        if request.path == "/result":
            return web.Response(body=b"video")
        raise web.HTTPNotFound()

    app = web.Application()
    app.router.add_route("*", "/{rest:.*}", handle)
    for kind in ("reserve", "refund", "confirm"):
        monkeypatch.setattr(
            runner, f"_{kind}_video_model_call", AsyncMock(return_value="")
        )
    async with TestServer(app) as server:
        activate(
            {
                "providers": [
                    provider(baseUrl=str(server.make_url("/"))),
                    provider(
                        "ark",
                        "volcengine_omni",
                        baseUrl=str(server.make_url("/api/v3")),
                    ),
                ],
                "bindings": {
                    "vision": bind("vision-test"),
                    "video": bind("motion", "ark"),
                    "image": bind("image-test"),
                    "tts": bind("audio-test"),
                },
            }
        )
        assert (
            await call_llm_gateway(
                model="old-model",
                prompt="hello",
                image_inputs=[(b"frame", "image/png")],
            )
            == "vision-test"
        )
        from novelvideo.freezone import audio_node
        from novelvideo.generators import nanobanana_grid
        from novelvideo.ports.local.usage import NoOpUsageMeter

        monkeypatch.setattr(nanobanana_grid, "get_usage_meter", NoOpUsageMeter)
        image = config.get_render_generation_config()
        data, _, error = await nanobanana_grid._call_openai_image_api(
            prompt="sunrise",
            api_key=image["api_key"],
            base_url=image["base_url"],
            model=image["model"],
        )
        assert data == b"image", error
        monkeypatch.setattr(audio_node, "_duration_ms", lambda _: 1200)
        speech = await audio_node.generate_freezone_audio_speech(
            username="demo",
            project="project",
            project_dir=tmp_path,
            job_id="sample",
            text="hello",
            speech_mode="preset",
        )
        assert speech.audio_path.read_bytes() == b"speech"
        frame = tmp_path / "frame.png"
        frame.write_bytes(b"local-frame")
        result = await runner.NewApiVideoGenerator().generate(
            image_path=str(frame),
            prompt="sunrise",
            output_path=str(tmp_path / "out.mp4"),
            duration=6,
            gen_mode="first_frame",
            poll_interval=0,
            max_polls=1,
        )
        assert (tmp_path / "out.mp4").exists(), result.error
        assert (tmp_path / "out.mp4").read_bytes() == b"video"
        assert calls == [
            ("POST", "/v1/chat/completions", "Bearer secret-for-a"),
            ("POST", "/v1/images/generations", "Bearer secret-for-a"),
            ("GET", "/image", None),
            ("POST", "/v1/audio/speech", "Bearer secret-for-a"),
            ("POST", "/api/v3/contents/generations/tasks", "Bearer secret-for-ark"),
            (
                "GET",
                "/api/v3/contents/generations/tasks/accepted",
                "Bearer secret-for-ark",
            ),
            ("GET", "/result", None),
        ]


def test_organization_subprocess_never_reads_local_bindings(monkeypatch):
    activate()
    monkeypatch.setenv("ST_ORG_EGRESS_MODE", "1")
    assert routes.resolve("agent") is None


async def test_voice_design_and_music_are_distinct():
    from novelvideo.audio.voice_design_service import (
        list_voice_design_configs,
        project_audio_catalog,
    )

    activate()
    catalog, local = await project_audio_catalog(user_id="u", project_id="p")
    assert not local and catalog[0]["gatewayModel"] == "narrator"
    designs = await list_voice_design_configs(user_id="u", project_id="p")
    assert [item.model for item in designs] == ["narrator"]
    with pytest.raises(ValueError, match="No music"):
        routes.resolve("music")


async def test_migrated_media_routes_keep_provider_options_and_default_voice():
    from novelvideo.api.routes.freezone import _resolve_catalog_video_backend
    from novelvideo.audio.voice_design_service import list_voice_design_configs
    from novelvideo.generators.video_generator import (
        NewApiVideoGenerator,
        parse_newapi_video_backend,
    )

    data = draft()
    data["providers"] += [
        provider("h3", "autodl_comfyui_h3"),
        provider("mimo", "mimo_chat_audio", voice="白桦"),
    ]
    data["bindings"]["video"]["videoOptions"] = {
        "supportedModes": ["all_reference"],
        "resolutionOptions": ["720p"],
        "ratioOptions": ["16:9", "9:16"],
        "minDuration": 10,
        "maxDuration": 10,
    }
    data["bindings"]["tts"] = bind("tts", "mimo")
    data["aliases"] = {
        "MiniMax-H3": {**bind("workflow-id", "h3"), "capability": "video"},
        "DC-voice-design": {**bind("tts-voicedesign", "mimo"), "capability": "tts"},
    }
    activate(data)
    catalog = get_builtin_media_model_catalog("video")
    assert [item["id"] for item in catalog] == ["movie", "MiniMax-H3"]
    assert catalog[0]["supportedModes"] == ["all_reference"]
    assert catalog[0]["minDuration"] == catalog[0]["maxDuration"] == 10
    assert catalog[1]["resolutionOptions"] == ["480p", "768p"]
    backend = await _resolve_catalog_video_backend(catalog[1]["apiModel"])
    generator = NewApiVideoGenerator(model=parse_newapi_video_backend(backend))
    assert generator.model == "workflow-id"
    target = routes.resolve("video", requested="MiniMax-H3")
    assert target.provider.headers == {"Authorization": "secret-for-h3"}
    url, body = await video.submission(
        target,
        {
            "prompt": "dawn",
            "duration": 16,
            "image": "first",
            "metadata": {
                "ratio": "9:16",
                "reference_images": ["first", "second"],
                "reference_audios": ["sound"],
                "seed": 0,
            },
        },
    )
    assert url == "https://h3.invalid/api/v1/comfyui/comfyui_workflow/workflow-id"
    assert body == {
        "prompt": "dawn",
        "duration": 15,
        "resolution": "768p竖",
        "seed": 0,
        "ref_image_0": "first",
        "ref_image_1": "second",
        "ref_audio_0": "sound",
    }
    assert (
        video.normalize_task(target, {"code": "Success", "data": {"task_id": "t"}})[
            "id"
        ]
        == "t"
    )
    assert video.poll_url(target, "t").endswith("/comfyui_workflow/result/t")
    assert (
        video.normalize_task(target, {"data": {"status": "ERROR"}}, "t")["status"]
        == "failed"
    )
    completed = {
        "data": {
            "status": "SUCCESS",
            "results": [{"type": "video", "url": "movie.mp4"}],
        }
    }
    assert video.normalize_task(target, completed, "t")["video_url"] == "movie.mp4"
    assert routes.resolve("text", requested="MiniMax-H3").model == "writer"
    assert routes.resolve("video", requested="DC-voice-design").model == "movie"
    designs = await list_voice_design_configs(user_id="u", project_id="p")
    assert [(d.model_id, d.model) for d in designs] == [
        ("DC-voice-design", "tts-voicedesign")
    ]
    _, tts = audio.speech_request(
        routes.resolve("tts"), {"input": "你好", "voice": "mimo_default"}
    )
    assert tts["audio"]["voice"] == "白桦"
    _, design = audio.speech_request(
        routes.resolve("tts", requested="DC-voice-design"), {"input": "你好"}
    )
    assert "voice" not in design["audio"]
