"""Regression checks for script replacement, versioned prompt saves and cache ownership."""

import asyncio
import sqlite3
from contextlib import closing
from types import SimpleNamespace

import pytest

from novelvideo.cognee.store import CogneeStore
from novelvideo.models import NovelEpisode, NovelProp, NovelVisualBeat
from novelvideo.sqlite_schema import mark_schema_component
from novelvideo.sqlite_store import SQLiteStore


def _beat(number, *, episode=1, manual=False):
    return NovelVisualBeat(
        episode_number=episode,
        beat_number=number,
        is_manual_shot=manual,
        narration="old",
        video_prompt="original",
    )


@pytest.fixture
async def store(tmp_path):
    facade = CogneeStore(
        "test", output_dir=str(tmp_path / "out"), state_dir=str(tmp_path / "state")
    )
    try:
        await facade.add_episode(
            NovelEpisode(number=1, title="first", sketch_colors_json='{"one":"blue"}')
        )
        await facade.add_visual_beats(
            [_beat(1), _beat(2), _beat(3, manual=True), _beat(1, episode=2)]
        )
        yield facade
    finally:
        await facade.close()


def _committed(store):
    with closing(sqlite3.connect(store.db_path)) as other:
        return other.execute(
            "SELECT * FROM beats ORDER BY episode_number, beat_number"
        ).fetchall()


async def _publish(store, mode):
    # Remove beat 2, update beat 1 and insert beat 4. The manual beat is omitted.
    beats = [
        dict(
            beat_number=n,
            narration_segment="new",
            visual_description="",
            audio_type="narration",
            speaker="",
        )
        for n in (1, 4)
    ]
    if mode == "editor":
        await store.persist_beats_from_script(1, beats)
    else:
        script = SimpleNamespace(
            episode_number=1, beats=[SimpleNamespace(**b) for b in beats]
        )
        await store.persist_narration_script(script)


@pytest.mark.parametrize("mode", ["editor", "generated"])
@pytest.mark.parametrize("fail_on", [1, 4])
async def test_script_failure_keeps_entire_previous_revision(store, mode, fail_on):
    old = _committed(store)
    db = await store._ensure_db()
    await db.execute(
        f"""CREATE TRIGGER reject_beat BEFORE INSERT ON beats
            WHEN NEW.beat_number = {fail_on}
            BEGIN SELECT RAISE(ABORT, 'test write failed'); END"""
    )
    await db.commit()
    with pytest.raises(sqlite3.IntegrityError, match="test write failed"):
        await _publish(store, mode)
    await db.commit()  # Even a later operation must not publish partially written rows.
    assert _committed(store) == old


@pytest.mark.parametrize("mode", ["editor", "generated"])
async def test_cancelled_publish_keeps_old_rows_visible_to_all_readers(
    store, mode, monkeypatch
):
    old = _committed(store)
    sql = store.sqlite_store
    upsert = sql._upsert_visual_beats
    entered = asyncio.Event()

    async def pause_after_one(db, beats):
        await upsert(db, beats[:1])
        entered.set()
        await asyncio.Event().wait()

    monkeypatch.setattr(sql, "_upsert_visual_beats", pause_after_one)
    task = asyncio.create_task(_publish(store, mode))
    try:
        await asyncio.wait_for(entered.wait(), timeout=3)
        assert [b.narration for b in await store.get_beats_for_episode(1)] == [
            "old"
        ] * 3
        await (await store._ensure_db()).commit()
        assert _committed(store) == old
    finally:
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    assert _committed(store) == old
    assert await sql.update_beat_asset(1, 1, video_prompt="still writable")


@pytest.mark.parametrize("mode", ["editor", "generated"])
async def test_publish_respects_manual_shots_and_other_episodes(store, mode):
    assert await store.update_beat_asset(1, 1, seedance2_config_json='{"keep":1}')
    await _publish(store, mode)
    rows = await store.get_beats_for_episode(1)
    expected = [(1, "new"), (4, "new")]
    if mode == "editor":
        expected.insert(1, (3, "old"))
        assert rows[1].is_manual_shot
        assert rows[0].seedance2_config_json == '{"keep":1}'
        await store.persist_beats_from_script(1, [])
        assert [b.beat_number for b in await store.get_beats_for_episode(1)] == [3]
    assert [(b.beat_number, b.narration) for b in rows] == expected
    assert (await store.get_beats_for_episode(2))[0].narration == "old"


@pytest.mark.parametrize(
    "field", ["video_prompt", "keyframe_prompt", "seedance2_config_json"]
)
async def test_prompt_write_is_conditional_and_version_stays_private(store, field):
    data, token = await store.get_script_for_prompt(1, 1)
    assert data == await store.get_script_as_dict(1)
    assert token and "write_version" not in data["beats"][0]
    assert (await store.get_script_for_prompt(1, 99))[1] is None
    assert not await store.update_beat_asset(1, 99, video_prompt="missing")
    # An unrelated beat's edit shouldn't block this result.
    assert await store.update_beat_asset(1, 2, video_prompt="another edit")
    prompt = '{"new":true}' if field == "seedance2_config_json" else "generated"
    assert await store.save_generated_beat_prompt(
        1, 1, field=field, prompt=prompt, expected_version=token
    )
    assert not await store.save_generated_beat_prompt(
        1, 1, field=field, prompt="late", expected_version=token
    )
    assert getattr((await store.get_beats_for_episode(1))[0], field) == prompt


@pytest.mark.parametrize("change", ["edit", "delete", "recreate"])
async def test_late_prompt_cannot_overwrite_another_connection(store, change):
    _, token = await store.get_script_for_prompt(1, 1)
    with closing(sqlite3.connect(store.db_path)) as other:
        other.execute("PRAGMA recursive_triggers=ON")
        if change == "edit":
            # Simulate a client that does not even advance updated_at.
            other.execute(
                "UPDATE beats SET video_prompt = 'manual' WHERE episode_number=1 AND beat_number=1"
            )
        else:
            other.execute("DELETE FROM beats WHERE episode_number=1 AND beat_number=1")
        other.commit()
    if change == "recreate":
        await store.add_visual_beats([_beat(1)])
    current = _committed(store)
    assert not await store.save_generated_beat_prompt(
        1, 1, field="video_prompt", prompt="generated", expected_version=token
    )
    assert _committed(store) == current


async def test_two_prompt_writers_can_only_publish_once(store):
    other = SQLiteStore("test", output_dir=store.project_dir, state_dir=store.state_dir)
    try:
        _, token = await store.get_script_for_prompt(1, 1)
        _, other_token = await other.get_script_for_prompt(1, 1)
        assert token == other_token
        results = await asyncio.gather(
            store.save_generated_beat_prompt(
                1, 1, field="video_prompt", prompt="first", expected_version=token
            ),
            other.save_generated_beat_prompt(
                1,
                1,
                field="video_prompt",
                prompt="second",
                expected_version=other_token,
            ),
        )
        assert results.count(True) == 1
        winner = "first" if results[0] else "second"
        assert (await store.get_beats_for_episode(1))[0].video_prompt == winner
    finally:
        await other.close()


async def test_legacy_rows_receive_versions_on_schema_upgrade(tmp_path):
    with closing(sqlite3.connect(tmp_path / "data.db")) as old:
        old.execute(
            """CREATE TABLE beats (
                episode_number INTEGER NOT NULL, beat_number INTEGER NOT NULL,
                narration TEXT, visual_description TEXT, updated_at TEXT,
                PRIMARY KEY (episode_number, beat_number)
            )"""
        )
        old.execute("INSERT INTO beats VALUES (1, 1, 'legacy', '', '')")
        mark_schema_component(old, "project_store", 6)
        old.commit()
    sql = SQLiteStore("legacy", output_dir=str(tmp_path))
    try:
        await sql.add_episode(NovelEpisode(number=1, title="legacy"))
        script, version = await sql.get_script_for_prompt(1, 1)
        assert script["beats"][0]["narration_segment"] == "legacy"
        assert version
        assert await sql.save_generated_beat_prompt(
            1, 1, field="video_prompt", prompt="new", expected_version=version
        )
        assert (await sql.get_script_for_prompt(1, 1))[1] != version
    finally:
        await sql.close()


async def test_light_script_read_and_one_shared_graph_cache(store):
    sql = SQLiteStore("test", output_dir=store.project_dir, state_dir=store.state_dir)
    try:
        assert sql.get_episode(1) is None
        assert (await sql.get_script_as_dict(1))["sketch_colors"] == {"one": "blue"}
        assert sql.get_episode(1) is None
        await sql.add_prop(NovelProp(name="book", aliases=["novel"]))
        await sql.load_graph_state()
        facade = CogneeStore("test", sqlite_store=sql)
        assert facade.get_episode(1) is sql.get_episode(1) is not None
        assert (
            facade.get_cached_prop("novel") is sql.get_cached_prop("book") is not None
        )
        db = await sql._ensure_db()
        queries = []
        await db.set_trace_callback(queries.append)
        await facade.load_graph_state()
        assert sum("SELECT * FROM props" in q for q in queries) == 1
        assert facade._props is sql._props
        await facade.close()
        assert not sql.is_closed()
    finally:
        await sql.close()
