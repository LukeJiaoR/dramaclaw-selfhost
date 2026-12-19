# SPDX-License-Identifier: Elastic-2.0
# Copyright (c) 2026 ClaymoreLab
"""Watch the small signal files shared by canvas commands and change streams."""

from __future__ import annotations

import asyncio
import sys
from collections.abc import AsyncIterator
from pathlib import Path

from watchfiles import Change, awatch


def _versions(paths: tuple[Path, ...]) -> dict[Path, tuple[int, int]]:
    versions = {}
    for path in paths:
        try:
            info = path.stat()
        except FileNotFoundError:
            continue
        versions[path] = (info.st_ino, info.st_mtime_ns)
    return versions


async def watch_canvas_signals(
    *directories: Path, signal_name: str, **options
) -> AsyncIterator[set[tuple[Change, str]]]:
    # FSEvents may stall the event loop for seconds while establishing a
    # non-recursive watch. Poll once per hub on macOS, including legacy files.
    polling = sys.platform == "darwin"
    paths = tuple(directory / signal_name for directory in directories)
    previous = {}
    if polling:
        options.update(force_polling=True, poll_delay_ms=200, yield_on_timeout=True)

    async for changes in awatch(*directories, **options):
        if polling:
            # PollWatcher compares whole seconds. Include the inode and ns clock
            # to catch consecutive atomic replacements within the same second.
            current = await asyncio.to_thread(_versions, paths)
            changes = changes | {
                (Change.modified, str(path))
                for path, version in current.items()
                if previous.get(path) != version
            }
            previous = current
        if changes:
            yield changes
