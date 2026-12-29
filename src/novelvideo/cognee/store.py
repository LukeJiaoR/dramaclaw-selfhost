"""Project data facade backed by SQLite."""
import os
from pathlib import Path
from typing import Callable, Dict, List, Optional, Any, Iterable
import json

from rich.console import Console
from novelvideo.knowledge_pipeline import (
    KnowledgePipelineUnsupported,
    require_structured_pipeline,
)
from novelvideo.sqlite_store import SQLiteStore

# 路径计算工具函数 — canonical implementation lives in utils.path_resolver.
from novelvideo.utils.path_resolver import (  # noqa: F401
    compute_portrait_path,
    compute_identity_path,
    compute_scene_reference_path,
    compute_prop_reference_path,
)

from novelvideo.models import (
    BeatAssetRefRow,
    CharacterIdentity,
    NovelCharacter,
    NovelEpisode,
    NovelVisualBeat,
    NovelScene,
    SceneMenuItem,
    NovelProp,
    PropMenuItem,
    complete_detected_refs_from_visual_description,
    normalize_detected_identities,
    normalize_detected_props,
    sync_beat_asset_refs,
)

console = Console()

def _json_list_payload(values: list[str]) -> str:
    return json.dumps(list(values or []), ensure_ascii=False)


class CogneeStore:
    """SQLite persistence and project-level normalization used by API and workers."""

    def __init__(
        self,
        project_name: str,
        output_dir: str | None = None,
        state_dir: str | None = None,
        sqlite_store: SQLiteStore | None = None,
    ):
        self.project_name = project_name
        self.dataset_name = f"novelvideo_{project_name}"
        self._owns_sqlite_store = sqlite_store is None

        # 项目目录
        sqlite_project_dir = (
            str(getattr(sqlite_store, "project_dir", "") or "") if sqlite_store else ""
        )
        sqlite_state_dir = str(getattr(sqlite_store, "state_dir", "") or "") if sqlite_store else ""
        if output_dir:
            self.project_dir = output_dir
            if (
                sqlite_project_dir
                and Path(output_dir).resolve() != Path(sqlite_project_dir).resolve()
            ):
                raise ValueError(
                    "CogneeStore output_dir must match injected SQLiteStore project_dir: "
                    f"output_dir={output_dir}, sqlite_store.project_dir={sqlite_project_dir}"
                )
            os.makedirs(output_dir, exist_ok=True)
        elif sqlite_project_dir:
            self.project_dir = sqlite_project_dir
        else:
            from novelvideo.config import ensure_project_dirs

            self.project_dir = ensure_project_dirs(project_name)["base"]

        if state_dir:
            resolved_state_dir = Path(state_dir)
        elif sqlite_state_dir:
            resolved_state_dir = Path(sqlite_state_dir)
        elif "/" in project_name:
            from novelvideo.utils.project_paths import ProjectPaths

            parts = project_name.split("/", 1)
            paths = ProjectPaths(parts[0], parts[1])
            resolved_state_dir = paths.state_dir
        else:
            resolved_state_dir = Path(self.project_dir)

        if (
            state_dir
            and sqlite_state_dir
            and Path(state_dir).resolve() != Path(sqlite_state_dir).resolve()
        ):
            raise ValueError(
                "CogneeStore state_dir must match injected SQLiteStore state_dir: "
                f"state_dir={state_dir}, sqlite_store.state_dir={sqlite_state_dir}"
            )
        resolved_state_dir.mkdir(parents=True, exist_ok=True)
        self.state_dir = str(resolved_state_dir)
        self.db_path = str(resolved_state_dir / "data.db")
        self.sqlite_store = sqlite_store or SQLiteStore(
            project_name,
            output_dir=str(self.project_dir),
            state_dir=self.state_dir,
        )
        self.cognee_embedding_model: str | None = None
        self.cognee_embedding_dimensions: int | None = None

    @property
    def sqlite_store(self) -> SQLiteStore:
        store = self.__dict__.get("_sqlite_store")
        if store is None:
            # Legacy scripts may still construct a facade via __new__.
            project_name = self.__dict__.get("project_name", "")
            if not self.__dict__.get("project_dir"):
                from novelvideo.config import ensure_project_dirs

                self.project_dir = ensure_project_dirs(project_name)["base"]
            if not self.__dict__.get("state_dir"):
                db_path = self.__dict__.get("db_path")
                self.state_dir = str(Path(db_path).parent) if db_path else str(self.project_dir)
            self.db_path = str(Path(self.state_dir) / "data.db")
            store = SQLiteStore(
                project_name, output_dir=str(self.project_dir), state_dir=self.state_dir
            )
            self.sqlite_store = store
        return store

    @sqlite_store.setter
    def sqlite_store(self, store: SQLiteStore) -> None:
        # SQLiteStore mutates these dictionaries in place. Binding once keeps
        # injected (possibly already populated) stores as the only cache owner.
        self._sqlite_store = store
        self._characters = getattr(store, "_characters", {})
        self._episodes = getattr(store, "_episodes", {})
        self._props = getattr(store, "_props", {})
        self._alias_index = getattr(store, "_alias_index", {})

    @property
    def _db(self):
        """Legacy read-only alias; the connection is owned by SQLiteStore."""
        return getattr(self.sqlite_store, "_db", None)

    @_db.setter
    def _db(self, value) -> None:
        """Legacy assignment sink for tests/scripts that construct via __new__."""
        if value is not None:
            self.sqlite_store._db = value

    # 已知的风格前缀（用于清洗历史数据）
    _STYLE_PREFIXES = [
        "写实古装剧风格，",
        "写实古装剧风格,",
        "anime style,",
        "anime风格，",
        "动漫风格，",
        "realistic style,",
        "chinese period drama style,",
    ]

    def _clean_style_prefix(self, prompt: str) -> str:
        """清理 base_prompt 中的风格前缀。"""
        if not prompt:
            return prompt
        for prefix in self._STYLE_PREFIXES:
            if prompt.lower().startswith(prefix.lower()):
                return prompt[len(prefix) :].strip()
        return prompt

    def _require_cognee(self, operation: str) -> None:
        require_structured_pipeline(self.state_dir)
        raise KnowledgePipelineUnsupported(f"{operation} is unavailable for structured_v1 projects")

    def embedding_model_scope(self):
        # Guarded as well as the public graph methods: entering the scope is how
        # an embedding binding gets created, so a caller reaching past the public
        # API must not be able to bind a structured project by accident.
        self._require_cognee('embedding_model_scope')


    async def _ensure_db(self):
        """确保数据库连接已建立。

        SQLite lifecycle and project-fact schema are owned by SQLiteStore.
        CogneeStore does not hold a raw SQLite connection.
        """
        store = self.sqlite_store
        return await store._ensure_db()

    async def initialize(self):
        await self._ensure_db()

    async def close(self) -> None:
        """Release the project-scoped SQLite resource."""
        if self.__dict__.get("_owns_sqlite_store", True):
            await self.sqlite_store.close()

    # ============================================================
    # 内容存储（替代 Redis）
    # ============================================================

    def save_novel_content(self, content: str) -> None:
        """将小说原文保存到文件。"""
        self.sqlite_store.save_novel_content(content)
        novel_path = Path(self.project_dir) / "novel.txt"
        print(f"[store] 原文已保存: {novel_path} ({len(content)} 字符)")

    def load_novel_content(self) -> Optional[str]:
        """从文件加载小说原文。"""
        return self.sqlite_store.load_novel_content()

    async def save_episode_content(self, ep_num: int, content: str) -> None:
        """保存单集内容到 SQLite episodes.raw_content。"""
        await self.sqlite_store.save_episode_content(ep_num, content)

    async def load_episode_content(self, ep_num: int) -> Optional[str]:
        """从 SQLite 加载单集内容。"""
        return await self.sqlite_store.load_episode_content(ep_num)

    async def get_episode_content_count(self) -> int:
        """获取有原文内容的剧集数量。"""
        return await self.sqlite_store.get_episode_content_count()

    async def clear_episode_contents(self) -> int:
        """清除所有剧集的原文内容。"""
        return await self.sqlite_store.clear_episode_contents()

    # ============================================================
    # 导入和提取
    # ============================================================

    async def ingest_novel_fast(
        self,
        novel_path: str,
        rebuild: bool = False,
        spine_template: str | None = None,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> dict:
        self._require_cognee('ingest_novel_fast')


    async def materialize_graph_preview(self, max_nodes: int = 48) -> dict:
        self._require_cognee('materialize_graph_preview')

    async def get_graph_snapshot(self, max_nodes: int = 48) -> dict:
        self._require_cognee('get_graph_snapshot')


    async def build_characters_from_graph(
        self,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> List[NovelCharacter]:
        self._require_cognee('build_characters_from_graph')

    async def _delete_old_characters(self) -> int:
        """删除所有角色。"""
        return await self.sqlite_store.delete_all_characters()

    async def build_episodes(
        self,
        target_episodes: int = 10,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> List[NovelEpisode]:
        self._require_cognee('build_episodes')

    async def build_episodes_from_chapters(
        self,
        novel_text: str = None,
        generate_metadata: bool = False,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> List[NovelEpisode]:
        """从小说章节结构创建剧集（章节映射模式）。

        Chapter mapping reads the source text and writes SQLite; it never
        touches the graph, so the implementation lives on SQLiteStore where
        both tracks can reach it. This stays as a delegate so legacy callers
        and the in-memory episode cache behave exactly as before.
        """
        return await self.sqlite_store.build_episodes_from_chapters(
            novel_text=novel_text,
            generate_metadata=generate_metadata,
            on_progress=on_progress,
            on_log=on_log,
        )

    async def build_episodes_from_events(
        self,
        target_episodes: int,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> List[NovelEpisode]:
        self._require_cognee('build_episodes_from_events')


    async def add_episodes(self, episodes: List[NovelEpisode]) -> None:
        """批量添加剧集到 SQLite。"""
        await self.sqlite_store.add_episodes(episodes)

    async def replace_episodes(self, episodes: List[NovelEpisode]) -> None:
        """Replace planned episodes in SQLite without writing them to Cognee."""
        await self.sqlite_store.replace_episodes(episodes)

    async def ingest_novel(
        self,
        novel_path: str,
        rebuild: bool = False,
        target_episodes: int = 10,
        on_progress: Optional[Callable[[float, str], None]] = None,
    ) -> dict:
        self._require_cognee('ingest_novel')

    # ============================================================
    # 查询
    # ============================================================

    def resolve_name(self, name: str) -> str:
        """解析别名为主名称。"""
        return self._alias_index.get(name, name)

    def get_cached_prop(self, name: str) -> Optional[NovelProp]:
        """从当前缓存获取道具（支持别名查找）。"""
        return self.sqlite_store.get_cached_prop(name)

    async def _normalize_scene_menu_items(
        self, scene_menu: Iterable[Any] | None
    ) -> list[SceneMenuItem]:
        """Delegate to the shared normalizer owned by SQLiteStore."""
        return await self.sqlite_store._normalize_scene_menu_items(scene_menu)

    def _normalize_prop_menu_items(
        self, prop_menu: Iterable[Any] | None
    ) -> list[PropMenuItem]:
        """Delegate to the shared normalizer owned by SQLiteStore."""
        return self.sqlite_store._normalize_prop_menu_items(prop_menu)

    def get_character(self, name: str) -> Optional[NovelCharacter]:
        """获取角色（支持别名）。"""
        primary = self.resolve_name(name)
        return self._characters.get(primary)

    def get_character_prompt(self, name: str) -> Optional[str]:
        """获取角色的面部 Prompt（支持别名）。"""
        char = self.get_character(name)
        return char.face_prompt if char else None

    def get_episode(self, number: int) -> Optional[NovelEpisode]:
        """获取剧集。"""
        return self._episodes.get(number)

    def get_all_characters(self) -> List[NovelCharacter]:
        """获取所有角色。"""
        return list(self._characters.values())

    def get_all_episodes(self) -> List[NovelEpisode]:
        """获取所有剧集。"""
        return sorted(self._episodes.values(), key=lambda e: e.number)

    async def search(self, query: str, mode: str = "graph", top_k: int = 10) -> str:
        self._require_cognee('search')


    async def load_graph_state(self) -> None:
        """从 SQLite 加载角色和剧集到内存缓存。"""
        print("[load_graph_state] 从 SQLite 加载...")
        try:
            await self.sqlite_store.load_graph_state()
            for episode in self._episodes.values():
                episode.scene_menu = await self._normalize_scene_menu_items(episode.scene_menu)
                episode.prop_menu = self._normalize_prop_menu_items(episode.prop_menu)

            print(
                f"[load_graph_state] 加载完成: 角色={len(self._characters)}, 剧集={len(self._episodes)}, 道具={len(self._props)}"
            )
        except Exception as e:
            print(f"[load_graph_state] 加载失败: {e}，使用空数据")
            self._characters.clear()
            self._episodes.clear()
            self._props.clear()
            self._alias_index.clear()

    # ============================================================
    # 添加/更新
    # ============================================================

    async def add_character(self, character: NovelCharacter):
        """添加角色到 SQLite。"""
        await self.sqlite_store.add_character(character)

    async def update_character(self, name: str, **updates) -> None:
        """更新角色属性。"""
        await self.sqlite_store.update_character(name, **updates)

    async def rename_character(self, old_name: str, new_name: str) -> None:
        """重命名角色。"""
        await self.sqlite_store.rename_character(old_name, new_name)

    async def delete_character(self, name: str) -> None:
        """删除角色。"""
        await self.sqlite_store.delete_character(name)

    # ============================================================
    # 身份管理
    # ============================================================

    async def add_character_identity(
        self,
        character_name: str,
        identity: CharacterIdentity,
    ) -> None:
        """为角色添加一个新身份。"""
        await self.sqlite_store.add_character_identity(character_name, identity)

    async def update_character_identity(
        self,
        character_name: str,
        identity_id: str,
        **updates,
    ) -> None:
        """更新角色的某个身份。"""
        await self.sqlite_store.update_character_identity(character_name, identity_id, **updates)

    async def delete_character_identity(
        self,
        character_name: str,
        identity_id: str,
    ) -> None:
        """删除角色的某个身份。"""
        await self.sqlite_store.delete_character_identity(character_name, identity_id)

    async def _cascade_identity_change(self, old_id: str, new_id: str | None = None):
        """级联更新所有 episode 的 identity_ids。"""
        await self.sqlite_store._cascade_identity_change(old_id, new_id)

    async def delete_identity_image(
        self,
        character_name: str,
        identity_id: str,
    ) -> bool:
        """删除身份图片，保留身份本身。"""
        char = self.get_character(character_name)
        if not char:
            raise ValueError(f"角色 {character_name} 不存在")

        identities = char.identities
        target_identity = None
        for identity in identities:
            if identity.identity_id == identity_id:
                target_identity = identity
                break

        if not target_identity:
            raise ValueError(f"身份 {identity_id} 不存在")

        image_path = compute_identity_path(
            Path(self.project_dir),
            character_name,
            target_identity.identity_name,
        )
        if not image_path:
            console.print(f"[yellow]身份 {identity_id} 没有图片[/yellow]")
            return False

        image_file = Path(image_path)
        if image_file.exists():
            image_file.unlink()
            console.print(f"[green]已删除图片文件: {image_path}[/green]")
            return True

        console.print(f"[yellow]图片文件不存在: {image_path}[/yellow]")
        return False

    def get_identity_for_alias(
        self,
        alias: str,
    ) -> Optional[CharacterIdentity]:
        """根据别名获取对应的身份。

        无剧集上下文时只在角色只有一个身份时返回；多身份角色必须由上层提供 episode 级约束。
        """
        char = self.get_character(alias)
        if not char:
            return None
        if len(char.identities) != 1:
            return None
        return char.identities[0]

    async def add_episode(self, episode: NovelEpisode):
        """添加单个剧集。"""
        await self.add_episodes([episode])

    async def patch_episode(self, episode_number: int, **fields) -> None:
        """SQLiteStore refreshes the shared cache after the column-level update."""
        await self.sqlite_store.patch_episode(episode_number, **fields)

    async def update_episode(self, episode_number: int, **updates) -> None:
        """更新剧集属性。"""
        episode = self.get_episode(episode_number)
        if not episode:
            print(
                f"[update_episode] 剧集 {episode_number} 不在 _episodes 缓存中! 缓存 keys={list(self._episodes.keys())}",
                flush=True,
            )
            raise ValueError(f"剧集 {episode_number} 不存在")

        old_number = episode.number
        persisted = await self.sqlite_store.get_episode_from_graph(episode_number)
        if persisted is not None:
            protected_fields = set(updates)
            if "scene_menu" in protected_fields:
                protected_fields.add("scene_menu_json")
            if "prop_menu" in protected_fields:
                protected_fields.add("prop_menu_json")
            if "identity_default_map" in protected_fields:
                protected_fields.add("identity_default_map_json")
            for field_name in type(episode).model_fields:
                if field_name not in protected_fields:
                    setattr(episode, field_name, getattr(persisted, field_name))

        print(
            f"[update_episode] ep{episode_number} 更新前: identity_ids={episode.identity_ids}, updates={list(updates.keys())}",
            flush=True,
        )

        for key, value in updates.items():
            if key == "scene_menu":
                episode.scene_menu = await self._normalize_scene_menu_items(value or [])
            elif key == "prop_menu":
                episode.prop_menu = self._normalize_prop_menu_items(value or [])
            elif hasattr(episode, key):
                setattr(episode, key, value)
            else:
                print(f"[update_episode] 警告: ep{episode_number} 没有属性 {key}", flush=True)

        print(
            f"[update_episode] ep{episode_number} 更新后: identity_ids={episode.identity_ids}",
            flush=True,
        )

        new_number = updates.get("number", old_number)
        if new_number != old_number:
            del self._episodes[old_number]
            self._episodes[new_number] = episode

        await self.add_episodes([episode])
        console.print(f"[green]已更新剧集: 第{episode.number}集[/green]")

    def get_sketch_colors(self, episode_number: int) -> dict:
        """从 episode 读取 sketch_colors。"""
        return self.sqlite_store.get_sketch_colors(episode_number)

    async def set_sketch_colors(self, episode_number: int, colors: dict) -> None:
        """将 sketch_colors 写入 episode。"""
        await self.sqlite_store.set_sketch_colors(episode_number, colors)

    async def set_beat_detected_identities(
        self, episode_number: int, detections: dict[int, list[str]]
    ) -> int:
        """批量写入 per-beat 检测身份。"""
        count = await self.sqlite_store.set_beat_detected_identities(episode_number, detections)
        print(f"[store] set_beat_detected_identities: ep{episode_number} updated {count} beats")
        return count

    async def set_beat_detected_props(
        self, episode_number: int, detections: dict[int, list[str]]
    ) -> int:
        """批量写入 per-beat 检测道具。"""
        count = await self.sqlite_store.set_beat_detected_props(episode_number, detections)
        print(f"[store] set_beat_detected_props: ep{episode_number} updated {count} beats")
        return count

    async def add_visual_beats(self, beats: List[NovelVisualBeat]):
        """添加视觉节拍到 SQLite (delegates to SQLiteStore)."""
        await self.sqlite_store.add_visual_beats(beats)

    async def delete_beats_for_episode(self, episode_number: int) -> int:
        """删除指定剧集的所有 Beat。"""
        deleted = await self.sqlite_store.delete_beats_for_episode(episode_number)
        if deleted > 0:
            console.print(f"[dim]已删除第 {episode_number} 集的 {deleted} 个旧 Beat[/dim]")
        return deleted

    # ============================================================
    # Scene: 从图谱构建
    # ============================================================

    async def build_scenes_from_graph(
        self,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> List[NovelScene]:
        self._require_cognee('build_scenes_from_graph')

    # ============================================================
    # Prop: 从图谱构建
    # ============================================================

    async def build_props_from_graph(
        self,
        on_progress: Optional[Callable[[float, str], None]] = None,
        on_log: Optional[Callable[[str], None]] = None,
    ) -> List[NovelProp]:
        self._require_cognee('build_props_from_graph')

    async def attach_beats_to_episode(self, episode_number: int, beats: List[NovelVisualBeat]):
        """将视觉节拍关联到指定剧集（SQLite 中通过 episode_number 自动关联）。"""
        pass  # beats 表已有 episode_number 外键

    async def persist_beats_from_script(self, episode_number: int, beats_data: List[dict]):
        """从脚本数据持久化 Beats。"""
        existing_rows = await self.get_beats_for_episode(episode_number)
        existing_by_num = {beat.beat_number: beat for beat in existing_rows}
        await self._do_persist_beats(episode_number, beats_data, existing_by_num=existing_by_num)

    async def _patch_beats_missing_fields(
        self,
        episode_number: int,
        beats_data: List[dict],
    ) -> int:
        """只更新 beats 的缺失字段。"""
        return await self.sqlite_store.patch_beats_missing_fields(episode_number, beats_data)

    async def _episode_asset_ref_scope(self, episode_number: int) -> tuple[set[str], set[str]]:
        episode = await self.get_episode_from_graph(episode_number)
        allowed_identity_ids = {
            str(identity_id or "").strip()
            for identity_id in (getattr(episode, "identity_ids", []) or [])
            if str(identity_id or "").strip()
        }
        if not allowed_identity_ids:
            for character in await self.list_characters():
                for identity in getattr(character, "identities", []) or []:
                    identity_id = str(getattr(identity, "identity_id", "") or "").strip()
                    if identity_id:
                        allowed_identity_ids.add(identity_id)

        # Prop marker validity is an episode-planning concern.  ``marker_color``
        # lives on PropMenuItem, not NovelProp/the global ``props`` table.  The
        # old lookup asked NovelProp for that nonexistent field, which made the
        # allowed set permanently empty and turned valid ``[[prop]]`` markers
        # into ``__NO_PROP__`` while persisting newly generated beats.
        allowed_prop_ids = {
            str(getattr(item, "prop_id", "") or "").strip()
            for item in (getattr(episode, "prop_menu", []) or [])
            if str(getattr(item, "prop_id", "") or "").strip()
        }
        if not allowed_prop_ids:
            # Legacy episodes may have no menu yet.  Preserve compatibility for
            # explicit markers that resolve to an existing global prop.
            allowed_prop_ids = {
                str(getattr(prop, "name", "") or "").strip()
                for prop in await self.sqlite_store.list_props()
                if str(getattr(prop, "name", "") or "").strip()
            }
        return allowed_identity_ids, allowed_prop_ids

    def _complete_generated_beat_refs(
        self,
        beat_payload: dict,
        *,
        allowed_identity_ids: set[str],
        allowed_prop_ids: set[str],
    ) -> dict:
        detected_identities, detected_props = complete_detected_refs_from_visual_description(
            visual_description=str(beat_payload.get("visual_description", "") or ""),
            detected_identities=beat_payload.get("detected_identities"),
            detected_props=beat_payload.get("detected_props"),
            allowed_identity_ids=allowed_identity_ids,
            allowed_prop_ids=allowed_prop_ids,
        )
        beat_payload["detected_identities_json"] = _json_list_payload(
            normalize_detected_identities(detected_identities)
        )
        beat_payload["detected_props_json"] = _json_list_payload(
            normalize_detected_props(detected_props)
        )
        return beat_payload

    async def _do_persist_beats(
        self,
        episode_number: int,
        beats_data: List[dict],
        existing_by_num: Dict[int, NovelVisualBeat] | None = None,
    ):
        """实际执行 Beat 持久化。"""
        existing_by_num = existing_by_num or {}
        allowed_identity_ids, allowed_prop_ids = await self._episode_asset_ref_scope(episode_number)
        beats = []
        for b in beats_data:
            beat_payload = sync_beat_asset_refs(dict(b))
            beat_payload = self._complete_generated_beat_refs(
                beat_payload,
                allowed_identity_ids=allowed_identity_ids,
                allowed_prop_ids=allowed_prop_ids,
            )
            beat_number = int(beat_payload.get("beat_number", 0))
            existing = existing_by_num.get(beat_number)
            beats.append(
                NovelVisualBeat(
                    beat_number=beat_number,
                    episode_number=episode_number,
                    narration=beat_payload.get(
                        "narration_segment", existing.narration if existing else ""
                    ),
                    visual_description=beat_payload.get(
                        "visual_description",
                        existing.visual_description if existing else "",
                    ),
                    time_of_day=beat_payload.get(
                        "time_of_day", existing.time_of_day if existing else ""
                    )
                    or "",
                    detected_identities_json=(
                        beat_payload.get("detected_identities_json") or '["__NO_CHARACTER__"]'
                    ),
                    detected_props_json=(
                        beat_payload.get("detected_props_json") or '["__NO_PROP__"]'
                    ),
                    scene_ref_json=(
                        json.dumps(beat_payload.get("scene_ref"), ensure_ascii=False)
                        if beat_payload.get("scene_ref")
                        else ""
                    ),
                    audio_type=beat_payload.get(
                        "audio_type", existing.audio_type if existing else "narration"
                    ),
                    speaker=beat_payload.get("speaker", existing.speaker if existing else ""),
                    speaker_kind=beat_payload.get(
                        "speaker_kind",
                        existing.speaker_kind if existing else "character",
                    ),
                    video_mode=beat_payload.get(
                        "video_mode", existing.video_mode if existing else "first_frame"
                    ),
                    video_prompt=beat_payload.get(
                        "video_prompt", existing.video_prompt if existing else ""
                    )
                    or "",
                    keyframe_prompt=beat_payload.get(
                        "keyframe_prompt",
                        existing.keyframe_prompt if existing else "",
                    )
                    or "",
                    shot_order=(
                        beat_payload.get("shot_order")
                        if beat_payload.get("shot_order") is not None
                        else (existing.shot_order if existing else None)
                    ),
                    duration_seconds=(
                        beat_payload.get("duration_seconds")
                        if beat_payload.get("duration_seconds") is not None
                        else (existing.duration_seconds if existing else None)
                    ),
                    is_manual_shot=bool(
                        beat_payload.get(
                            "is_manual_shot",
                            existing.is_manual_shot if existing else False,
                        )
                    ),
                )
            )

        await self.sqlite_store.replace_visual_beats(
            episode_number, beats, preserve_manual_shots=True
        )

    # ============================================================
    # Phase 2: 组装 dict / persist NarrationScript
    # ============================================================

    async def get_script_as_dict(self, episode_number: int) -> Optional[Dict]:
        """从 SQLite 组装与 JSON 兼容的脚本 dict，替代 load_script()。"""
        return await self.sqlite_store.get_script_as_dict(episode_number)

    async def get_script_for_prompt(
        self, episode_number: int, beat_number: int
    ) -> tuple[dict | None, str | None]:
        return await self.sqlite_store.get_script_for_prompt(episode_number, beat_number)

    async def save_generated_beat_prompt(
        self,
        episode_number: int,
        beat_number: int,
        *,
        field: str,
        prompt: str,
        expected_version: str,
    ) -> bool:
        return await self.sqlite_store.save_generated_beat_prompt(
            episode_number,
            beat_number,
            field=field,
            prompt=prompt,
            expected_version=expected_version,
        )

    async def persist_narration_script(self, script) -> None:
        """接收 NarrationScript，映射 VisualBeat 字段到 SQLite，删旧插新。

        Args:
            script: NarrationScript 实例 (from novelvideo.models)
        """
        allowed_identity_ids, allowed_prop_ids = await self._episode_asset_ref_scope(
            script.episode_number
        )
        beats = []
        for beat in script.beats:
            detected_identities, detected_props = complete_detected_refs_from_visual_description(
                visual_description=str(getattr(beat, "visual_description", "") or ""),
                detected_identities=getattr(beat, "detected_identities", None),
                detected_props=getattr(beat, "detected_props", None),
                allowed_identity_ids=allowed_identity_ids,
                allowed_prop_ids=allowed_prop_ids,
            )
            beats.append(
                NovelVisualBeat(
                    beat_number=beat.beat_number,
                    episode_number=script.episode_number,
                    narration=beat.narration_segment,
                    visual_description=beat.visual_description,
                    source_text_sha256=getattr(beat, "source_text_sha256", "") or "",
                    time_of_day=getattr(beat, "time_of_day", "") or "",
                    detected_identities_json=_json_list_payload(
                        normalize_detected_identities(detected_identities)
                    ),
                    detected_props_json=_json_list_payload(
                        normalize_detected_props(detected_props)
                    ),
                    scene_ref_json=(
                        json.dumps(
                            getattr(beat, "scene_ref", None).model_dump(), ensure_ascii=False
                        )
                        if getattr(beat, "scene_ref", None)
                        else ""
                    ),
                    audio_type=beat.audio_type,
                    speaker=beat.speaker,
                    speaker_kind=getattr(beat, "speaker_kind", "character"),
                    video_mode=getattr(beat, "video_mode", "first_frame"),
                    video_prompt=getattr(beat, "video_prompt", "") or "",
                    keyframe_prompt=getattr(beat, "keyframe_prompt", "") or "",
                )
            )

        if not beats:
            return

        await self.sqlite_store.replace_visual_beats(
            script.episode_number, beats, preserve_manual_shots=False
        )

    # ============================================================
    # SQLite 辅助方法
    # ============================================================

    async def _update_character_field(self, name: str, field: str, value: Any) -> bool:
        """更新角色的单个字段。"""
        return await self.sqlite_store._update_character_field(name, field, value)

    async def list_characters(self) -> List[NovelCharacter]:
        """列出所有角色。"""
        return await self.sqlite_store.list_characters()

    async def list_episodes(self) -> List[NovelEpisode]:
        """列出所有剧集。"""
        return await self.sqlite_store.list_episodes()

    async def list_visual_beats(self) -> List[NovelVisualBeat]:
        """列出所有视觉节拍。"""
        return await self.sqlite_store.list_visual_beats()

    async def list_beat_asset_refs(self) -> List[BeatAssetRefRow]:
        """每个 beat 的资产引用字段（只取六列，不构造 Beat 对象）。"""
        return await self.sqlite_store.list_beat_asset_refs()

    async def get_character_from_graph(self, name: str) -> Optional[NovelCharacter]:
        """从 SQLite 获取角色（兼容旧接口名）。"""
        return await self.sqlite_store.get_character_from_graph(name)

    async def get_episode_from_graph(self, number: int) -> Optional[NovelEpisode]:
        """从 SQLite 获取剧集（兼容旧接口名）。"""
        return await self.sqlite_store.get_episode_from_graph(number)

    async def count_beats_by_episode(self) -> Dict[int, int]:
        """每集的 Beat 数（一次分组查询，不构造 Beat 对象）。"""
        return await self.sqlite_store.count_beats_by_episode()

    async def get_beats_for_episode(self, number: int) -> List[NovelVisualBeat]:
        """获取指定剧集的所有 Beat。"""
        return await self.sqlite_store.get_beats_for_episode(number)

    async def get_beats_as_dicts(self, episode_number: int) -> List[Dict[str, Any]]:
        """从 SQLite 获取 Beats，返回与 JSON 格式兼容的字典列表。"""
        return await self.sqlite_store.get_beats_as_dicts(episode_number)

    async def get_beat_prompts(
        self,
        episode_number: int,
        beat_number: int | None = None,
    ) -> Dict[str, Optional[str]]:
        """获取单个 Beat 的视频提示词字段。"""
        return await self.sqlite_store.get_beat_prompts(episode_number, beat_number)

    async def update_beat_asset(
        self,
        episode_number: int,
        beat_number: int = None,
        narration_segment: str = None,
        visual_description: str = None,
        audio_type: str = None,
        speaker: str = None,
        detected_identities: list = None,
        detected_props: list = None,
        scene_ref: dict = None,
        video_mode: str = None,
        video_prompt: str = None,
        keyframe_prompt: str = None,
        seedance2_config_json: str = None,
        time_of_day: str = None,
        shot_order: int | None = None,
        duration_seconds: float | None = None,
        is_manual_shot: bool | None = None,
    ) -> bool:
        """更新 Beat 的资源字段。"""
        return await self.sqlite_store.update_beat_asset(
            episode_number=episode_number,
            beat_number=beat_number,
            narration_segment=narration_segment,
            visual_description=visual_description,
            audio_type=audio_type,
            speaker=speaker,
            detected_identities=detected_identities,
            detected_props=detected_props,
            scene_ref=scene_ref,
            video_mode=video_mode,
            video_prompt=video_prompt,
            keyframe_prompt=keyframe_prompt,
            seedance2_config_json=seedance2_config_json,
            time_of_day=time_of_day,
            shot_order=shot_order,
            duration_seconds=duration_seconds,
            is_manual_shot=is_manual_shot,
        )

    async def delete_manual_beat(self, episode_number: int, beat_number: int) -> bool:
        """删除单个手工分镜 beat（is_manual_shot=1 才会被删）。"""
        return await self.sqlite_store.delete_manual_beat(episode_number, beat_number)

    def format_character_context(self, character: NovelCharacter) -> str:
        aliases = ", ".join(character.aliases) if character.aliases else "无"
        lines = [
            f"## {character.name}",
            f"- 角色定位: {character.role or '未知'}",
            f"- 性别: {character.gender or '未知'}",
            f"- 别名: {aliases}",
        ]
        if character.description:
            lines.append(f"- 描述: {character.description}")
        if character.face_prompt:
            lines.append(f"- 面部 Prompt: {character.face_prompt}")
        if character.identities:
            lines.append("- 可用身份:")
            lines.append(f"  - character_name 填: {character.name}")
            lines.append("  - 可选 identity_id:")
            for identity in character.identities:
                desc = ""
                if identity.appearance_details:
                    desc = (
                        f" ({identity.appearance_details[:50]}...)"
                        if len(identity.appearance_details) > 50
                        else f" ({identity.appearance_details})"
                    )
                lines.append(f"    - {identity.identity_id}{desc}")

        return "\n".join(lines)

    def format_episode_context(self, episode: NovelEpisode) -> str:
        lines = [
            f"## 第 {episode.number} 集: {episode.title}",
            f"- 内容摘要: {episode.content_summary}",
            f"- 主要冲突: {episode.main_conflict}",
            f"- 关键事件: {', '.join(episode.key_events) if episode.key_events else '无'}",
            f"- 出场角色: {', '.join(episode.character_names) if episode.character_names else '未知'}",
        ]
        if episode.cliffhanger:
            lines.append(f"- 结尾悬念: {episode.cliffhanger}")
        return "\n".join(lines)


    async def delete_project_data(self):
        """删除当前项目的所有 SQLite 数据。"""
        try:
            await self.sqlite_store.delete_project_data()

            console.print(f"[green]已删除项目 '{self.project_name}' 的所有数据[/green]")
        except Exception as e:
            console.print(f"[red]删除数据失败: {e}[/red]")
            self._characters.clear()
            self._episodes.clear()
            self._props.clear()
            self._alias_index.clear()
            raise

    # ============================================================
    # 便捷属性
    # ============================================================

    @property
    def character_count(self) -> int:
        return len(self._characters)

    @property
    def episode_count(self) -> int:
        return len(self._episodes)


# ============================================================
# 工厂函数
# ============================================================


async def create_cognee_store(project_name: str) -> CogneeStore:
    """创建并初始化 CogneeStore。"""
    store = CogneeStore(project_name)
    await store.initialize()
    await store.load_graph_state()
    return store
