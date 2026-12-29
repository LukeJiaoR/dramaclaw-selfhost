"""剧本生成与 Beat 编辑端点。

2.0 主线以 SQLite/Cognee 为唯一脚本状态源；不再读写 scripts/epXXX_script.json。
"""

import logging
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import JSONResponse

from novelvideo.api.auth import get_api_user
from novelvideo.api.deps import (
    cognee_store_for_resolution_scope,
    resolve_project_scope,
    sqlite_store_for_resolution_scope,
)
from novelvideo.api.schemas import (
    BeatUpdate,
    BeatVideoPromptGenerateRequest,
    Seedance2PromptGenerateRequest,
    ScriptGenerateRequest,
    ScriptSaveRequest,
)
from novelvideo.models import sync_beat_asset_refs
from novelvideo.ports import get_task_backend, get_usage_meter
from novelvideo.services.beat_video_prompt import (
    BeatPromptConflict,
    generate_and_save_beat_video_prompt,
    read_beat_prompt_snapshot,
    require_beat_video_prompt_prerequisites,
)
from novelvideo.task_identity import project_task_state_key
from novelvideo.utils.source_language import detect_episode_asset_language
from novelvideo.video_prompt_prerequisite import (
    VideoPromptPrerequisiteError,
    video_prompt_prerequisite_response,
)

logger = logging.getLogger("novelvideo.api.scripts")
router = APIRouter()

SEEDANCE2_PROMPT_FEATURE_KEY = "mainline.seedance2_prompt"
SEEDANCE2_PROMPT_TASK_TYPE = "seedance2_prompt"
MODEL_CALL_CREDIT_POLICY_FEATURE_INCLUDED = "feature_included"


def _requester_user_id_for_billing(resolved: Any, user: dict) -> str:
    ctx = getattr(resolved, "ctx", None)
    return str(
        getattr(ctx, "requester_user_id", "")
        or user.get("id")
        or user.get("user_id")
        or user.get("username")
        or ""
    )


def _prompt_conflict(exc: BeatPromptConflict) -> JSONResponse:
    return JSONResponse(
        status_code=409,
        content={"ok": False, "code": exc.error_code, "error": str(exc)},
    )


async def _prompt_language(store: Any, episode_num: int, target: dict[str, Any]) -> str:
    return await detect_episode_asset_language(
        store,
        episode_num,
        fallback_text="\n".join(
            str(target.get(field) or "")
            for field in ("narration_segment", "dialogue", "visual_description")
        ),
    )


@router.get("/projects/{project}/episodes/{episode_num}/script")
async def get_script(
    project: str, episode_num: int, user: dict = Depends(get_api_user)
):
    """获取指定集数的剧本。"""
    resolved = await resolve_project_scope(project, user, required_role="viewer")

    try:
        async with sqlite_store_for_resolution_scope(
            resolved, load_graph_state=False
        ) as store:
            script_data = await store.get_script_as_dict(episode_num)
        if script_data:
            return {"ok": True, "data": script_data}
    except Exception as exc:
        logger.exception("从 store 读取剧本失败: episode=%s", episode_num)
        raise HTTPException(
            status_code=500, detail=f"Script store read failed: {exc}"
        ) from exc

    return {"ok": True, "data": None, "message": "Script not generated yet"}


@router.post("/projects/{project}/episodes/{episode_num}/script/generate")
async def generate_script(
    project: str,
    episode_num: int,
    body: ScriptGenerateRequest | None = None,
    user: dict = Depends(get_api_user),
):
    """生成指定集数的剧本。"""
    logger.info("[%s] EP%d generate_script", project, episode_num)
    resolved = await resolve_project_scope(project, user, required_role="editor")
    ctx = resolved.ctx
    async with sqlite_store_for_resolution_scope(
        resolved, load_graph_state=False
    ) as store:
        episode = await store.get_episode_from_graph(episode_num)
    if not getattr(episode, "identity_ids", None):
        return {
            "ok": False,
            "code": "identity_plan_required",
            "error": f"第 {episode_num} 集尚未规划角色身份，请先规划身份",
        }

    # Only the runner may invalidate old previews, after the new script is committed.
    if ctx is None:
        return {"ok": False, "error": "剧本生成需要 project context"}

    queued = await get_task_backend().enqueue_project_task(
        ctx,
        product_surface="mainline",
        task_type="script_writer",
        queue_kind="default",
        episode=episode_num,
        payload={
            "episode": episode_num,
            "config": {},
            "output_dir": resolved.output_dir,
        },
    )
    return {
        "ok": True,
        "task_type": "script_writer",
        "task_id": queued.task_state.task_id,
        "task_key": project_task_state_key(
            "script_writer", ctx.project_id, episode_num
        ),
        "backend": queued.backend,
        "queue": queued.queue,
        "message": f"第 {episode_num} 集剧本生成任务已进入队列",
    }


@router.patch("/projects/{project}/episodes/{episode_num}/beats/{beat_num}")
async def update_beat(
    project: str,
    episode_num: int,
    beat_num: int,
    body: BeatUpdate,
    user: dict = Depends(get_api_user),
):
    """编辑指定 Beat。"""
    resolved = await resolve_project_scope(project, user, required_role="editor")
    logger.info(
        "[%s] EP%d update_beat: beat=%d, fields=%s",
        project,
        episode_num,
        beat_num,
        list(body.model_dump(exclude_none=True).keys()),
    )
    async with sqlite_store_for_resolution_scope(
        resolved, load_graph_state=False
    ) as store:
        script_data = await store.get_script_as_dict(episode_num)
        if not script_data:
            raise HTTPException(status_code=404, detail="Script not found")
        beats = list(script_data.get("beats") or [])
        target = next(
            (beat for beat in beats if int(beat.get("beat_number") or 0) == beat_num),
            None,
        )
        if target is None:
            raise HTTPException(status_code=404, detail=f"Beat {beat_num} not found")

        updates = body.model_dump(exclude_none=True)
        target.update(updates)
        sync_beat_asset_refs(target)

        try:
            saved = await store.update_beat_asset(
                episode_number=episode_num, beat_number=beat_num, **updates
            )
            if not saved:
                raise RuntimeError(f"Beat {beat_num} was not updated")
        except Exception as exc:
            logger.exception("Beat 保存失败: episode=%s beat=%s", episode_num, beat_num)
            raise HTTPException(
                status_code=500, detail=f"Beat store update failed: {exc}"
            ) from exc

        return {"ok": True, "data": target}


@router.post(
    "/projects/{project}/episodes/{episode_num}/beats/{beat_num}/video-prompt/generate"
)
async def generate_beat_video_prompt(
    project: str,
    episode_num: int,
    beat_num: int,
    body: BeatVideoPromptGenerateRequest | None = None,
    user: dict = Depends(get_api_user),
):
    """AI 生成 1.x 单个 Beat 的视频提示词并保存。"""
    resolved = await resolve_project_scope(project, user, required_role="editor")

    async with sqlite_store_for_resolution_scope(resolved) as store:
        try:
            snapshot = await read_beat_prompt_snapshot(store, episode_num, beat_num)
            require_beat_video_prompt_prerequisites(
                output_dir=resolved.output_dir,
                episode=episode_num,
                snapshot=snapshot,
            )
            language = await _prompt_language(store, episode_num, snapshot.target)
            if resolved.ctx is None:
                data = await generate_and_save_beat_video_prompt(
                    store=store,
                    output_dir=resolved.output_dir,
                    project_name=resolved.project_name,
                    episode_num=episode_num,
                    beat_num=beat_num,
                    language=language,
                    snapshot=snapshot,
                )
                return {"ok": True, "data": data}
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except VideoPromptPrerequisiteError as exc:
            return JSONResponse(
                status_code=409,
                content=video_prompt_prerequisite_response(exc),
            )
        except BeatPromptConflict as exc:
            return _prompt_conflict(exc)
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        except Exception as exc:
            logger.exception(
                "Beat 视频提示词生成失败: episode=%s beat=%s", episode_num, beat_num
            )
            raise HTTPException(
                status_code=500, detail=f"Beat video prompt generation failed: {exc}"
            ) from exc

    queued = await get_task_backend().enqueue_project_task(
        resolved.ctx,
        product_surface="mainline",
        task_type="beat_video_prompt",
        queue_kind="default",
        episode=episode_num,
        beat_num=beat_num,
        payload={
            "episode": episode_num,
            "beat_num": beat_num,
            "field": snapshot.video_field,
            "expected_version": snapshot.version,
            "language": language,
            "output_dir": str(resolved.output_dir),
            "display_name": f"生成提示词 · EP{episode_num} / Beat {beat_num}",
        },
    )
    return {
        "ok": True,
        "task_type": "beat_video_prompt",
        "task_id": queued.task_state.task_id,
        "task_key": project_task_state_key(
            "beat_video_prompt",
            resolved.ctx.project_id,
            episode_num,
            beat_num=beat_num,
        ),
        "backend": queued.backend,
        "queue": queued.queue,
        "message": f"第 {episode_num} 集 Beat {beat_num} 提示词生成已入队",
    }


@router.post(
    "/projects/{project}/episodes/{episode_num}/beats/{beat_num}/seedance2-prompt/generate"
)
async def generate_seedance2_prompt(
    project: str,
    episode_num: int,
    beat_num: int,
    body: Seedance2PromptGenerateRequest | None = None,
    user: dict = Depends(get_api_user),
):
    """AI 生成单个 Beat 的 Seedance2 final_prompt 并保存回配置 JSON。"""
    resolved = await resolve_project_scope(project, user, required_role="editor")
    project_dir = resolved.project_dir
    body = body or Seedance2PromptGenerateRequest()

    async with sqlite_store_for_resolution_scope(resolved) as store:
        try:
            snapshot = await read_beat_prompt_snapshot(store, episode_num, beat_num)
        except LookupError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        target, next_beat = snapshot.target, snapshot.next_beat
        language = await _prompt_language(store, episode_num, target)

        from novelvideo.seedance2_i2v.models import parse_seedance2_config

        config = parse_seedance2_config(target.get("seedance2_config_json"))
        mode = getattr(config.mode, "value", str(config.mode))
        if mode == "first_last_frame" and next_beat is None:
            return {"ok": False, "error": "这是最后一个 Beat，无法使用首尾帧模式"}

        usage_meter = get_usage_meter()
        ctx = getattr(resolved, "ctx", None)
        project_id = str(getattr(ctx, "project_id", "") or "")
        request_metadata = {
            "source": "sync_api",
            "endpoint": "generate_seedance2_prompt",
            "episode": episode_num,
            "beat_num": beat_num,
            "mode": mode,
        }
        reservation = await usage_meter.reserve_feature_start_credits(
            user_id=_requester_user_id_for_billing(resolved, user),
            feature_key=SEEDANCE2_PROMPT_FEATURE_KEY,
            product_surface="mainline",
            project_id=project_id,
            resource_kind="script",
            task_type=SEEDANCE2_PROMPT_TASK_TYPE,
            metadata=request_metadata,
            require_price_rule=True,
            require_positive_cost=True,
        )
        reservation_id = str(reservation.get("id") or "")
        billing_metadata: dict[str, Any] = {
            "model_call_credit_policy": MODEL_CALL_CREDIT_POLICY_FEATURE_INCLUDED,
            "feature_key": SEEDANCE2_PROMPT_FEATURE_KEY,
            "source": "sync_api",
        }
        if reservation_id:
            billing_metadata.update(
                {
                    "feature_credit_reservation_id": reservation_id,
                    "feature_credit_charge_id": reservation_id,
                    "feature_credit_cost": str(reservation.get("cost") or 0),
                }
            )

        try:
            usage_meter.set_llm_usage_context(
                _requester_user_id_for_billing(resolved, user),
                project_id=project_id,
                resource_kind="script",
                billing_metadata=billing_metadata,
            )
            from novelvideo.seedance2_i2v.panel_service import (
                generate_seedance2_prompt_for_panel,
            )

            saved_json = await generate_seedance2_prompt_for_panel(
                store=store,
                state_dir=Path(resolved.state_dir),
                episode=episode_num,
                beat=target,
                project_dir=project_dir,
                next_beat=next_beat,
                manual_prompt_reference=body.manual_prompt_reference,
                prompt_guidance=body.prompt_guidance,
                prompt_guidance_template_keys=body.prompt_guidance_template_keys,
                language=language,
                prop_menu=list(snapshot.script.get("prop_menu") or []),
                expected_version=snapshot.version,
            )
            sync_beat_asset_refs(target)
            updated_config = parse_seedance2_config(saved_json)
        except Exception as exc:
            if reservation_id:
                try:
                    await usage_meter.settle_cancelled_feature_credit_reservation(
                        reservation_id,
                        metadata={
                            "source": "sync_api",
                            "endpoint": "generate_seedance2_prompt",
                            "episode": episode_num,
                            "beat_num": beat_num,
                            "error": str(exc),
                        },
                    )
                except Exception:
                    logger.exception(
                        "Failed to settle interrupted Seedance2 prompt reservation"
                    )
            if isinstance(exc, BeatPromptConflict):
                return _prompt_conflict(exc)
            if isinstance(exc, ValueError):
                return {"ok": False, "error": str(exc)}
            raise
        finally:
            usage_meter.clear_llm_usage_context()

        if reservation_id:
            try:
                await usage_meter.settle_feature_credit_reservation(
                    reservation_id,
                    action="confirm",
                    metadata=request_metadata,
                )
            except Exception:
                logger.exception(
                    "Seedance2 prompt succeeded but credit confirmation remains pending"
                )

        return {
            "ok": True,
            "data": {
                "beat": target,
                "seedance2_config_json": saved_json,
                "final_prompt": updated_config.final_prompt,
                "prompt_source": updated_config.prompt_source,
            },
        }


@router.put("/projects/{project}/episodes/{episode_num}/script")
async def save_script(
    project: str,
    episode_num: int,
    body: ScriptSaveRequest,
    user: dict = Depends(get_api_user),
):
    """保存（覆盖）指定集数的完整剧本。"""
    resolved = await resolve_project_scope(project, user, required_role="editor")
    logger.info(
        "[%s] EP%d save_script: %d beats", project, episode_num, len(body.beats)
    )

    normalized_beats = []
    for beat in body.beats:
        beat_payload = dict(beat)
        sync_beat_asset_refs(beat_payload)
        normalized_beats.append(beat_payload)

    async with cognee_store_for_resolution_scope(resolved) as store:
        await store.load_graph_state()
        try:
            await store.persist_beats_from_script(episode_num, normalized_beats)
        except Exception as e:
            logger.exception("完整脚本保存后回写图谱失败: episode=%s", episode_num)
            raise HTTPException(
                status_code=500,
                detail=f"Script store sync failed: {e}",
            )

    return {
        "ok": True,
        "data": {
            "episode": episode_num,
            "beats_count": len(body.beats),
        },
    }
