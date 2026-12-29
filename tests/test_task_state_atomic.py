"""Task retries reuse a logical key, but old callbacks and readers must not own it."""

import sqlite3
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timedelta, timezone

import pytest

from novelvideo import task_state
from novelvideo.project_context import ProjectContext
from novelvideo.task_state import (
    TaskStateManager,
    parse_task_timestamp,
    project_task_run_context,
    read_project_task_changes,
    task_key_for_state,
)


@pytest.fixture
def ctx(tmp_path):
    return ProjectContext(
        project_id="proj",
        project_name="book",
        owner_type="user",
        owner_id="author",
        owner_username="alice",
        requester_user_id="viewer",
        requester_username="bob",
        requester_principals=(("user", "viewer"),),
        effective_role="editor",
        home_node_id="home",
        output_dir=tmp_path / "output",
        state_dir=tmp_path / "state",
        runtime_dir=tmp_path / "runtime",
        is_home_node=True,
    )


@pytest.mark.parametrize("method", ["update_progress", "fail_task", "complete_task"])
def test_worker_locks_before_merging_progress_and_terminal_results(
    ctx, monkeypatch, method
):
    manager = TaskStateManager()
    args = ctx, "script_writer", 1
    first = manager.create_task_for_project(*args, status="running")
    entered = threading.Event()
    release = threading.Event()
    apply = manager._apply_progress_message

    def pause_after_read(*args):
        entered.set()
        assert release.wait(5)
        apply(*args)

    monkeypatch.setattr(manager, "_apply_progress_message", pause_after_read)
    update = getattr(manager, method + "_for_project")
    with ThreadPoolExecutor(1) as pool:
        work = pool.submit(
            update, *args, logs=["worker"], expected_task_id=first.task_id
        )
        try:
            assert entered.wait(5)
            with closing(
                sqlite3.connect(ctx.state_dir / "data.db", timeout=0)
            ) as other:
                # A competing cancellation/retry cannot fit between SELECT and write.
                with pytest.raises(sqlite3.OperationalError, match="locked"):
                    other.execute("BEGIN IMMEDIATE")
        finally:
            release.set()
        work.result()
    assert manager.get_task_for_project(*args).logs == ["worker"]


def test_bound_callbacks_neither_recreate_missing_task_nor_overwrite_retry(ctx):
    worker, ui = TaskStateManager(), TaskStateManager()
    args = ctx, "single_video", 1, 2, "variant"
    first = ui.create_task_for_project(*args, status="running")
    ui.update_progress_for_project(
        *args, status="cancelled", expected_task_id=first.task_id
    )
    assert ui.delete_task_for_project(*args, expected_task_id=first.task_id)
    with project_task_run_context(first.task_id):
        worker.update_progress_for_project(*args, progress=0.7)
        assert not worker.complete_task_for_project(*args)
        worker.fail_task_for_project(*args, error="late")
        assert ui.get_task_for_project(*args) is None
        second, reserved = ui.reserve_task_for_project(*args)
        assert reserved and first.task_id != second.task_id
        worker.update_progress_for_project(*args, progress=0.7)
        assert not worker.complete_task_for_project(*args)
        worker.fail_task_for_project(*args, error="late")
    actual = ui.get_task_for_project(*args)
    assert (actual.task_id, actual.status, actual.progress) == (
        second.task_id,
        "submitting",
        0,
    )


@pytest.mark.parametrize("outcome", ["completed", "failed", "cancelled"])
def test_first_terminal_result_survives_late_callbacks(ctx, outcome):
    manager = TaskStateManager()
    args = ctx, "script_writer", 1
    run = manager.create_task_for_project(*args)
    with project_task_run_context(run.task_id):
        manager.update_progress_for_project(*args, progress=0.7)
        manager.update_progress_for_project(*args, status="queued", progress=0.0)
        active = manager.get_task_for_project(*args)
        assert (active.status, active.progress) == ("running", 0.7)
        if outcome == "completed":
            assert manager.complete_task_for_project(*args, result={"asset": "saved"})
        elif outcome == "failed":
            manager.fail_task_for_project(*args, error="original")
        else:
            manager.update_progress_for_project(*args, status="cancelled")
        saved = manager.get_task_for_project(*args)
        assert saved.status == outcome and saved.completed_at
        manager.update_progress_for_project(*args, progress=0.8, logs=["late"])
        manager.fail_task_for_project(*args, error="late")
        assert not manager.complete_task_for_project(*args, result={"asset": "late"})
        assert manager.get_task_for_project(*args) == saved


def test_reconciled_late_delivery_can_finish_a_pending_settlement(ctx):
    manager = TaskStateManager()
    args = ctx, "freezone_agent_recipe_result", 0
    run = manager.create_task_for_project(*args)
    manager.fail_task_for_project(
        *args,
        error="pending",
        metadata={"error_code": "AGENT_PRODUCT_SETTLEMENT_PENDING"},
        expected_task_id=run.task_id,
    )
    assert not manager.complete_task_for_project(*args, expected_task_id=run.task_id)
    assert not manager.complete_task_for_project(
        *args, metadata={"settlement_status": "reconciled"}
    )
    assert manager.complete_task_for_project(
        *args,
        result={"delivery_status": "delivered"},
        metadata={"settlement_status": "reconciled", "error_code": None},
        expected_task_id=run.task_id,
    )
    actual = manager.get_task_for_project(*args)
    assert actual.status == "completed" and actual.error is None


def test_queued_cancel_writes_absolute_utc_expiry(ctx):
    manager = TaskStateManager()
    args = ctx, "script_writer", 1
    run = manager.create_task_for_project(*args)
    ttl = timedelta(seconds=manager.COMPLETED_TTL)
    before = datetime.now(timezone.utc)
    ok, cancelled = manager.cancel_queued_task_for_project(
        *args, expected_task_id=run.task_id
    )
    assert ok
    actual = manager.get_task_for_project(*args)
    assert actual.expires_at == cancelled.expires_at
    assert (
        before + ttl
        <= parse_task_timestamp(actual.expires_at)
        <= datetime.now(timezone.utc) + ttl
    )


@pytest.mark.parametrize(
    "read", ["get", "list", "changes", "legacy_get", "legacy_list"]
)
def test_reader_cleanup_cannot_delete_a_replacement(ctx, monkeypatch, read):
    reader, writer = TaskStateManager(), TaskStateManager()
    legacy = read.startswith("legacy")
    if legacy:
        db_path = ctx.state_dir / "data.db"
        monkeypatch.setattr(task_state, "get_project_task_db_path", lambda *_: db_path)
        monkeypatch.setattr(reader, "_list_project_db_paths", lambda _: [db_path])
        args = "script_writer", "bob", "book", 1
        create = writer.create_task
        fetch = reader.get_task
    else:
        args = ctx, "script_writer", 1
        create = writer.create_task_for_project
        fetch = reader.get_task_for_project
    old = create(*args, status="completed")
    with writer._connect_context(ctx) as conn:
        conn.execute(
            "UPDATE task_states SET expires_at = '2001-01-01T00:00:00Z' WHERE task_id = ?",
            (old.task_id,),
        )

    def replace_after_select(expires_at):
        expired = TaskStateManager._is_expired(expires_at)
        if expired:
            create(*args, status="running")
        return expired

    monkeypatch.setattr(reader, "_is_expired", replace_after_select)
    if read == "changes":
        assert read_project_task_changes(reader, ctx, {}) == ({}, [])
    elif read == "list":
        assert reader.list_tasks_for_project(ctx) == []
    elif read == "legacy_list":
        assert reader.list_tasks_for_user("bob") == []
    else:
        assert fetch(*args) is None
    fresh = fetch(*args)
    assert fresh.task_id != old.task_id and fresh.status == "running"


def test_legacy_updates_preserve_metadata_and_results(ctx, monkeypatch):
    monkeypatch.setattr(
        task_state, "get_project_task_db_path", lambda *_: ctx.state_dir / "data.db"
    )
    manager = TaskStateManager()
    args = "script_writer", "bob", "book", 1
    manager.update_progress(
        *args, progress=0.3, logs=["start"], metadata={"step": "write"}
    )
    manager.complete_task(*args, result={"file": "script"}, logs=["start", "done"])
    manager.fail_task(*args, error="late")
    actual = manager.get_task(*args)
    assert actual.status == "completed" and actual.progress == 1.0
    assert actual.logs == ["start", "done"]
    assert actual.result == {"file": "script", "task_metadata": {"step": "write"}}


def test_change_feed_only_decodes_changed_runs(ctx, monkeypatch):
    manager = TaskStateManager()
    args = ctx, "single_video", 1, 2
    original = manager.create_task_for_project(*args, status="queued")
    untouched = manager.create_task_for_project(ctx, "single_video", 1, 3)
    monkeypatch.setattr(task_state, "utc_now_iso", lambda: original.updated_at)
    decoded = []
    decode = manager._row_to_state

    def record(row):
        decoded.append(row["task_id"])
        return decode(row)

    monkeypatch.setattr(manager, "_row_to_state", record)
    baseline, changes = read_project_task_changes(manager, ctx, None)
    assert changes == [] and len(baseline) == 2
    assert read_project_task_changes(manager, ctx, baseline) == (baseline, [])
    assert decoded == []

    # Identical status, progress, and timestamp cannot hide a new run.
    retry = manager.create_task_for_project(*args, status="queued")
    current, changes = read_project_task_changes(manager, ctx, baseline)
    assert decoded == [retry.task_id]
    assert changes[0].task_id == retry.task_id
    assert set(current) == {task_key_for_state(retry), task_key_for_state(untouched)}
    assert current[task_key_for_state(retry)][0] == retry.task_id


def test_change_feed_reads_fingerprints_and_payloads_from_one_snapshot(
    ctx, monkeypatch
):
    reader, writer = TaskStateManager(), TaskStateManager()
    original = writer.create_task_for_project(ctx, "script_writer", 1)
    writer.create_task_for_project(ctx, "script_writer", 2)
    monkeypatch.setattr(task_state, "TASK_READ_BATCH_SIZE", 1)
    batch_read = reader._rows_for_keys

    def replace_before_detail(*args):
        writer.create_task_for_project(ctx, "script_writer", 1)
        return batch_read(*args)

    with monkeypatch.context() as patch:
        patch.setattr(reader, "_rows_for_keys", replace_before_detail)
        current, changes = read_project_task_changes(reader, ctx, {})
    assert len(changes) == 2
    assert all(current[task_key_for_state(row)][0] == row.task_id for row in changes)
    assert current[task_key_for_state(original)][0] == original.task_id
    _, changes = read_project_task_changes(reader, ctx, current)
    assert len(changes) == 1
    assert changes[0].episode == 1 and changes[0].task_id != original.task_id
