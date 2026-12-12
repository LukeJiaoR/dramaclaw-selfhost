"""Single-instance checks for the POSIX source launcher, before uv sync."""

import fcntl
import os
from pathlib import Path
import subprocess
import sys
import time


ROOT = Path.cwd()
LOCK = ROOT / "runtime/.ce-launcher.lock"


def docker_api_running() -> bool:
    # Check the checkout label too: an old `compose -p` can use another name
    # (and therefore a different volume and host port) for the same source.
    try:
        result = subprocess.run(
            [
                "docker",
                "ps",
                "--filter",
                "label=com.docker.compose.service=api",
                "--format",
                '{{.Label "com.docker.compose.project.working_dir"}}',
            ],
            capture_output=True,
            text=True,
            timeout=3,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        # A native install does not require Docker or a running daemon.
        return False
    return any(
        path and Path(path).resolve() == ROOT for path in result.stdout.splitlines()
    )


def try_lock(fd: int) -> bool:
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        return False
    return True


def existing(fd: int, action: str) -> int:
    # Read the owner's addresses, never the caller's possibly different .env.
    lines = os.read(fd, 8192).decode().splitlines()
    if len(lines) < 2 or not lines[0].isdecimal():
        print("Local CE is starting. Check scripts/start-ce.sh --status.")
        return 2 if action == "--stop" else 0
    pid, info = lines[:2]
    if action != "--stop":
        phase = "already running" if lines[2:] == ["ready"] else "starting"
        print(f"Local CE {phase}. {info}")
        return 0

    # Ask only the owning launcher to shut down its own process groups.
    # Never send a signal to a PID inferred from a port or stale file.
    request = LOCK.with_name(f".ce-stop-{pid}")
    request.touch(mode=0o600)
    for _ in range(150):
        if try_lock(fd):
            request.unlink(missing_ok=True)
            print("Local CE stopped.")
            return 0
        time.sleep(0.1)
    sys.exit("Stop requested. Check scripts/start-ce.sh --status after setup finishes.")


def main() -> int:
    action = sys.argv[1]
    if action in ("--status", "--stop"):
        if LOCK.exists():
            with LOCK.open("r+") as file:
                if not try_lock(file.fileno()):
                    return existing(file.fileno(), action)
        print("Local CE launcher is stopped.")
        return 0 if action == "--stop" else 1

    # fd 9 is shared with start-ce.sh. flock survives this helper's exit and
    # the kernel releases it when the launcher closes its last copy.
    if not try_lock(9):
        existing(9, "start")
        return 10
    pid, web, api = sys.argv[1:]
    state = Path(os.environ["NOVELVIDEO_STATE_DIR"]).resolve()
    info = f"Web: {web} | API: {api}/api/v1 | State: {state}"
    os.ftruncate(9, 0)
    os.write(9, f"{pid}\n{info}\n".encode())
    LOCK.with_name(f".ce-stop-{pid}").unlink(missing_ok=True)

    pinned = os.environ.get("DRAMACLAW_LOCAL_CE_ROOT")
    if pinned:
        root = Path(pinned).resolve()
        for key, directory in (
            ("NOVELVIDEO_DATA_ROOT", root),
            ("NOVELVIDEO_STATE_DIR", root / "state"),
            ("NOVELVIDEO_OUTPUT_DIR", root / "output"),
            ("NOVELVIDEO_RUNTIME_DIR", root / "runtime"),
        ):
            if Path(os.environ[key]).resolve() != directory:
                sys.exit(
                    f"Local CE: {key} conflicts with the pinned directory {directory}."
                )
        for name in ("projects.db", "settings.db"):
            if not (state / "local" / name).is_file():
                sys.exit(
                    f"Local CE: missing {state / 'local' / name}. Check the data root before starting."
                )
    if docker_api_running():
        sys.exit(
            "Local CE: Docker is serving this checkout. Stop that stack before starting the native instance."
        )
    print(f"Local CE. {info}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
