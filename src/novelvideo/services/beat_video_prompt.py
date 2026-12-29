"""Generate video prompts from a single beat snapshot and save only if it is current."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from novelvideo.models import sync_beat_asset_refs
from novelvideo.utils.path_resolver import PathResolver
from novelvideo.video_prompt_prerequisite import VideoPromptPrerequisiteError


class BeatPromptConflict(RuntimeError):
    error_code = "BEAT_PROMPT_CONFLICT"

    def __init__(self, beat_num: int):
        super().__init__(f"分镜 {beat_num} 已修改或删除，提示词未写入。请刷新后重试。")


@dataclass(frozen=True)
class BeatPromptSnapshot:
    script: dict[str, Any]
    target: dict[str, Any]
    prev_beat: dict[str, Any] | None
    next_beat: dict[str, Any] | None
    version: str

    @property
    def video_field(self) -> str:
        if self.target.get("video_mode") != "keyframe":
            return "video_prompt"
        if self.next_beat is None:
            raise ValueError("这是最后一个 Beat，无法生成首尾帧过渡提示词")
        return "keyframe_prompt"


async def read_beat_prompt_snapshot(
    store: Any, episode_num: int, beat_num: int
) -> BeatPromptSnapshot:
    script, version = await store.get_script_for_prompt(episode_num, beat_num)
    if not script:
        raise LookupError("Script not found")
    by_number = {int(beat["beat_number"]): beat for beat in script["beats"]}
    if beat_num not in by_number or version is None:
        raise LookupError(f"Beat {beat_num} not found")
    return BeatPromptSnapshot(
        script=script,
        target=by_number[beat_num],
        prev_beat=by_number.get(beat_num - 1),
        next_beat=by_number.get(beat_num + 1),
        version=version,
    )


async def save_generated_prompt(
    store: Any,
    *,
    episode: int,
    beat: dict[str, Any],
    field: str,
    prompt: str,
    expected_version: str,
) -> None:
    beat_num = int(beat["beat_number"])
    saved = await store.save_generated_beat_prompt(
        episode_number=episode,
        beat_number=beat_num,
        field=field,
        prompt=prompt,
        expected_version=expected_version,
    )
    if not saved:
        raise BeatPromptConflict(beat_num)
    beat[field] = prompt


def _reference_image(paths: PathResolver, beat_num: int, *, keyframe: bool) -> str:
    frame, sketch = paths.frame(beat_num), paths.sketch(beat_num)
    for path in (frame, sketch) if keyframe else (sketch, frame):
        if path.exists():
            return str(path)
    if keyframe:
        raise VideoPromptPrerequisiteError(
            f"Beat {beat_num} 缺少首帧或草图，请先生成预览或草图"
        )
    raise VideoPromptPrerequisiteError(
        f"Beat {beat_num} 缺少草图或首帧，请先生成草图或预览"
    )


def require_beat_video_prompt_prerequisites(
    *, output_dir: str | Path, episode: int, snapshot: BeatPromptSnapshot
) -> None:
    """Check before enqueue. The runner resolves the files again after its queue wait."""
    paths = PathResolver(str(output_dir), episode)
    keyframe = snapshot.video_field == "keyframe_prompt"
    _reference_image(paths, int(snapshot.target["beat_number"]), keyframe=keyframe)
    if keyframe and snapshot.next_beat is not None:
        _reference_image(paths, int(snapshot.next_beat["beat_number"]), keyframe=True)


async def _generate_single_beat_video_prompt(
    *,
    store: Any | None = None,
    output_dir: str | Path,
    project_name: str = "",
    episode: int,
    beat: dict[str, Any],
    all_beats: list[dict[str, Any]] | None = None,
    prev_beat: dict[str, Any] | None = None,
    next_beat: dict[str, Any] | None = None,
    language: str = "en",
) -> str:
    """为 1.x 首帧视频模式生成单 Beat SuperPower 运动提示词。"""
    from novelvideo.agents.global_video_optimizer import (
        _build_color_appearance_map,
        get_global_video_optimizer,
    )

    paths = PathResolver(str(output_dir), episode)
    sketch_image_path = _reference_image(
        paths, int(beat["beat_number"]), keyframe=False
    )

    beats = list(all_beats or [beat])
    characters = []
    if store is not None and hasattr(store, "get_all_characters"):
        characters = [
            c.model_dump() if hasattr(c, "model_dump") else dict(c)
            for c in (store.get_all_characters() or [])
        ]

    character_color_map = _build_color_appearance_map(
        beats,
        characters,
        str(output_dir),
        project_name,
        episode=episode,
        cognee_store=store,
    )
    result = await get_global_video_optimizer().optimize_single_beat(
        beat=beat,
        sketch_image_path=sketch_image_path,
        character_color_map=character_color_map,
        language=language,
        prev_beat=prev_beat,
        next_beat=next_beat,
        prev_prompt=None,
        total_beats=len(beats),
    )
    return str(result.get("prompt") or "").strip()


async def _generate_single_beat_keyframe_prompt(
    *,
    output_dir: str | Path,
    episode: int,
    beat: dict[str, Any],
    next_beat: dict[str, Any],
    language: str = "en",
) -> str:
    """为 1.x 首尾帧模式生成单 Beat 过渡提示词。"""
    from novelvideo.agents.keyframe_prompt_builder import get_keyframe_prompt_builder
    from novelvideo.models import format_beat_narration

    paths = PathResolver(str(output_dir), episode)
    first_frame_path = _reference_image(paths, int(beat["beat_number"]), keyframe=True)
    last_frame_path = _reference_image(
        paths, int(next_beat["beat_number"]), keyframe=True
    )

    audio_type = str(beat.get("audio_type") or "narration")
    narration = str(beat.get("narration_segment") or "")
    next_narration = str(next_beat.get("narration_segment") or "")
    speaker = str(beat.get("speaker") or "")
    narration_text = format_beat_narration(audio_type, speaker, narration)

    return await get_keyframe_prompt_builder().build(
        first_frame_path=first_frame_path,
        last_frame_path=last_frame_path,
        narration=narration_text,
        next_narration=next_narration,
        language=language,
        visual_description=str(beat.get("visual_description") or ""),
        next_visual_description=str(next_beat.get("visual_description") or ""),
        audio_type=audio_type,
        dialogue_line=narration if audio_type == "dialogue" else "",
        allow_fallback=False,
    )


async def generate_and_save_beat_video_prompt(
    *,
    store: Any,
    output_dir: str | Path,
    project_name: str = "",
    episode_num: int,
    beat_num: int,
    language: str,
    expected_version: str | None = None,
    snapshot: BeatPromptSnapshot | None = None,
) -> dict[str, Any]:
    if snapshot is None:
        snapshot = await read_beat_prompt_snapshot(store, episode_num, beat_num)
    # Queued work may already be stale before the provider call even begins.
    if expected_version is not None and snapshot.version != expected_version:
        raise BeatPromptConflict(beat_num)
    beats = snapshot.script["beats"]
    target, next_beat, field = snapshot.target, snapshot.next_beat, snapshot.video_field

    if field == "keyframe_prompt":
        prompt = await _generate_single_beat_keyframe_prompt(
            output_dir=output_dir,
            episode=episode_num,
            beat=target,
            next_beat=next_beat,
            language=language,
        )
    else:
        prompt = await _generate_single_beat_video_prompt(
            store=store,
            output_dir=output_dir,
            project_name=project_name,
            episode=episode_num,
            beat=target,
            all_beats=beats,
            prev_beat=snapshot.prev_beat,
            next_beat=next_beat,
            language=language,
        )

    await save_generated_prompt(
        store,
        episode=episode_num,
        beat=target,
        field=field,
        prompt=prompt,
        expected_version=snapshot.version,
    )
    sync_beat_asset_refs(target)
    return {"beat": target, "field": field, "prompt": prompt}
