"""The native CE launcher configures, starts and stops both services."""

import os
from pathlib import Path
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import time

import pytest

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture(scope="module")
def uv_binary():
    uv = shutil.which("uv")
    node = shutil.which("node")
    if not uv or not node or not shutil.which("curl"):
        pytest.skip("CE launcher tests require uv, Node.js and curl")
    node_version = subprocess.check_output([node, "--version"], text=True).strip()
    major, minor, _ = node_version.removeprefix("v").split(".", 2)
    if (int(major), int(minor)) < (22, 13):
        pytest.skip("CE launcher requires Node.js 22.13+")
    return uv


def write_executable(path, contents):
    path.write_text(f"#!/bin/sh\nset -eu\n{contents}\n")
    path.chmod(0o755)


@pytest.fixture
def launcher(tmp_path, uv_binary, unused_tcp_port_factory):
    scripts = tmp_path / "scripts"
    scripts.mkdir()
    shutil.copyfile(ROOT / "scripts" / "start-ce.sh", scripts / "start-ce.sh")
    shutil.copyfile(ROOT / "scripts" / "ce_instance.py", scripts / "ce_instance.py")
    (tmp_path / ".env").write_text('CODEX_BIN="./my runtime/codex"\n')
    frontend = tmp_path / "frontend"
    frontend.mkdir()
    (frontend / "package.json").write_text('{"packageManager":"pnpm@11.0.0"}\n')
    binaries = tmp_path / "bin"
    binaries.mkdir()
    write_executable(binaries / "docker", "exit 1")
    write_executable(binaries / "pnpm", '[ "$1" = --version ] && echo 11.0.0')
    write_executable(
        binaries / "uv",
        'if [ "$1 $2" = "run --no-project" ]; then\n'
        '  exec "$TEST_UV" "$@"\n'
        "fi\n"
        'printf "%s\\n" "$DRAMACLAW_CHAT_BACKEND" "$CODEX_BIN" "$*" > "$UV_RESULT"\n'
        "exit 23",
    )
    env = {
        "PATH": f"{binaries}:{os.environ['PATH']}",
        "HOME": str(tmp_path),
        "TEST_UV": uv_binary,
        "NOVELVIDEO_API_PORT": str(unused_tcp_port_factory()),
        "SUPERTALE_FE_PORT": str(unused_tcp_port_factory()),
        "SETUP_RESULT": str(tmp_path / "setup-output"),
        "UV_RESULT": str(tmp_path / "uv-output"),
        "ST_CONTROL_PLANE_DSN": "must-not-use-ee",
    }
    return ["/bin/bash", str(scripts / "start-ce.sh")], env


@pytest.mark.parametrize(
    ("backend", "legacy_backend", "expected_code"),
    [
        ("", "", 23),
        ("codex", "", 23),
        (" CODEX ", "", 23),
        ("", "codex", 23),
        ("codex", "hermes", 23),
        ("hermes", "", 2),
        ("", "hermes", 2),
        ("invalid", "", 2),
    ],
)
@pytest.mark.parametrize("setup_fails", [False, True])
def test_launcher_resolves_codex_before_sync(
    tmp_path, launcher, backend, legacy_backend, expected_code, setup_fails
):
    command, env = launcher
    # An existing .env can still select the previous backend.
    with (tmp_path / ".env").open("a") as dotenv:
        dotenv.write("DRAMACLAW_CHAT_BACKEND=hermes\n")
    write_executable(
        tmp_path / "scripts" / "setup-codex.sh",
        '[ "$CODEX_BIN" = "./my runtime/codex" ]\n'
        '[ "$ST_EDITION" = ce ] && [ -z "$ST_CONTROL_PLANE_DSN" ]\n'
        'printf "%s" "$NOVELVIDEO_RUNTIME_DIR" > "$SETUP_RESULT"\n'
        + ("exit 29" if setup_fails else 'printf "%s/codex" "$PWD"\n'),
    )
    result = subprocess.run(
        command,
        env=dict(env, DRAMACLAW_CHAT_BACKEND=backend, SUPERTALE_CHAT_BACKEND=legacy_backend),
        capture_output=True,
        text=True,
        timeout=10,
    )
    setup_output = Path(env["SETUP_RESULT"])
    uv_output = Path(env["UV_RESULT"])
    if expected_code == 2:
        assert result.returncode == 2, result.stderr
        assert "Set DRAMACLAW_CHAT_BACKEND=codex in .env" in result.stderr
        assert not setup_output.exists()
        assert not uv_output.exists()
    else:
        assert setup_output.read_text() == str(tmp_path / "runtime"), result.stderr
        if setup_fails:
            assert result.returncode == 29
            assert not uv_output.exists()
        else:
            assert result.returncode == 23
            assert uv_output.read_text().splitlines() == [
                "codex",
                str(tmp_path / "codex"),
                "sync --locked --group dev",
            ]


def test_launcher_initializes_dotenv_from_template(tmp_path, launcher):
    command, env = launcher
    dotenv = tmp_path / ".env"
    dotenv.unlink()
    template = "DRAMACLAW_CHAT_BACKEND=legacy\n"
    (tmp_path / ".env.example").write_text(template)
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=10)
    assert result.returncode == 2, result.stderr
    assert "current: legacy" in result.stderr
    assert dotenv.read_text() == template


@pytest.mark.parametrize("setting", ["NOVELVIDEO_API_PORT", "SUPERTALE_FE_PORT"])
def test_launcher_rejects_occupied_ports_before_setup(launcher, setting):
    command, env = launcher
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        env[setting] = str(listener.getsockname()[1])
        result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=10)
    assert result.returncode == 2, result.stderr
    assert "EADDRINUSE" in result.stderr and setting in result.stderr
    assert not Path(env["UV_RESULT"]).exists()


def test_launcher_refuses_running_docker_api_from_same_checkout(tmp_path, launcher):
    command, env = launcher
    write_executable(tmp_path / "bin/docker", 'echo "$PWD"')
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=10)
    assert result.returncode != 0
    assert "Docker is serving this checkout" in result.stderr
    assert not Path(env["UV_RESULT"]).exists()


def test_pinned_launcher_refuses_empty_or_different_data(tmp_path, launcher):
    command, env = launcher
    env["DRAMACLAW_LOCAL_CE_ROOT"] = str(tmp_path)
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=10)
    assert result.returncode != 0 and "projects.db" in result.stderr
    env["NOVELVIDEO_STATE_DIR"] = str(tmp_path / "other")
    result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=10)
    assert result.returncode != 0 and "NOVELVIDEO_STATE_DIR" in result.stderr
    assert not (tmp_path / "other").exists()
    assert not Path(env["UV_RESULT"]).exists()


def test_single_instance_during_setup_and_after_failure(tmp_path, launcher):
    command, env = launcher
    setup = tmp_path / "scripts/setup-codex.sh"
    write_executable(
        setup,
        'touch "$SETUP_RESULT"\nwhile [ ! -e release ]; do sleep 0.05; done\nexit 29',
    )
    first = subprocess.Popen(command, env=env, start_new_session=True)
    try:
        deadline = time.monotonic() + 10
        while not Path(env["SETUP_RESULT"]).exists():
            assert first.poll() is None and time.monotonic() < deadline
            time.sleep(0.05)
        again = subprocess.run(command, env=env, capture_output=True, text=True, timeout=5)
        assert again.returncode == 0 and "starting" in again.stdout
    finally:
        (tmp_path / "release").touch()
        first.wait(timeout=10)
    assert first.returncode == 29
    # The lock file remains on disk, but a failed startup must release the lock.
    retry = subprocess.run(command, env=env, capture_output=True, text=True, timeout=10)
    assert retry.returncode == 29


@pytest.mark.parametrize("stop_via_script", [False, True])
def test_launcher_wires_proxy_and_releases_both_process_groups(
    tmp_path, launcher, stop_via_script, unused_tcp_port_factory
):
    command, env = launcher
    api_port = env.pop("NOVELVIDEO_API_PORT")
    web_port = env.pop("SUPERTALE_FE_PORT")
    (tmp_path / ".env").write_text(
        f"NOVELVIDEO_API_PORT={api_port}\nSUPERTALE_FE_PORT={web_port}\n"
        "PROVIDER_HUB_BASE_URL=http://host.docker.internal:18123/v1\n"
    )
    env["VITE_API_URL"] = "http://127.0.0.1:1"
    test_server = tmp_path / "server.py"
    test_server.write_text(
        "from http.server import HTTPServer, BaseHTTPRequestHandler\n"
        "import sys\n"
        "class Handler(BaseHTTPRequestHandler):\n"
        "    def do_GET(self):\n"
        "        self.send_response(200)\n"
        "        self.end_headers()\n"
        "HTTPServer(('127.0.0.1', int(sys.argv[1])), Handler).serve_forever()\n"
    )
    server_command = f"{shlex.quote(sys.executable)} {shlex.quote(str(test_server))}"
    write_executable(tmp_path / "scripts" / "setup-codex.sh", 'printf "%s/codex" "$PWD"')
    write_executable(
        tmp_path / "bin" / "uv",
        'if [ "$1 $2" = "run --no-project" ]; then exec "$TEST_UV" "$@"; fi\n'
        '[ "$1" != sync ] || exit 0\n'
        '[ "$PROVIDER_HUB_BASE_URL" = "http://127.0.0.1:18123/v1" ]\n'
        f'{server_command} "$NOVELVIDEO_API_PORT" &\n'
        "wait",
    )
    write_executable(
        tmp_path / "bin" / "pnpm",
        'case "$*" in\n'
        '  --version) echo 11.0.0 ;;\n'
        '  "install --frozen-lockfile"|"run build:canvas-server") ;;\n'
        f'  "dev --host 127.0.0.1 --port {web_port} --strictPort")\n'
        f'    [ "$VITE_API_URL" = "http://127.0.0.1:{api_port}" ]\n'
        '    [ "$VITE_EDITION" = ce ]\n'
        f'    {server_command} "$SUPERTALE_FE_PORT" &\n'
        "    wait ;;\n"
        "  *) exit 2 ;;\n"
        "esac",
    )
    log_path = tmp_path / "startup.log"
    with log_path.open("w") as log:
        process = subprocess.Popen(
            command, env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True
        )
        try:
            deadline = time.monotonic() + 10
            while "Ready. Web:" not in log_path.read_text():
                assert process.poll() is None, log_path.read_text()
                assert time.monotonic() < deadline, log_path.read_text()
                time.sleep(0.05)
            if stop_via_script:
                other = dict(
                    env,
                    NOVELVIDEO_API_PORT=str(unused_tcp_port_factory()),
                    SUPERTALE_FE_PORT=str(unused_tcp_port_factory()),
                    NOVELVIDEO_DATA_ROOT=str(tmp_path / "other"),
                )
                for args in ([], ["--status"]):
                    result = subprocess.run(
                        command + args, env=other, capture_output=True, text=True, timeout=5
                    )
                    assert result.returncode == 0, result.stderr
                    assert "already running" in result.stdout
                    assert f"http://127.0.0.1:{web_port}" in result.stdout
                    assert str(tmp_path / "state") in result.stdout
                assert not (tmp_path / "other").exists()
                subprocess.run(command + ["--stop"], env=env, check=True, timeout=20)
                assert process.wait(timeout=5) == 0, log_path.read_text()
                status = subprocess.run(command + ["--status"], env=env, timeout=5)
                assert status.returncode == 1
            else:
                process.send_signal(signal.SIGTERM)
                assert process.wait(timeout=10) == 143, log_path.read_text()
            for port in (int(api_port), int(web_port)):
                with socket.socket() as probe:
                    probe.settimeout(1)
                    assert probe.connect_ex(("127.0.0.1", port)) != 0
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=10)


def test_ce_cli_cannot_launch_a_second_api_on_another_port(tmp_path, monkeypatch):
    import typer
    import uvicorn
    from novelvideo import cli, config

    monkeypatch.setenv("ST_EDITION", "ce")
    monkeypatch.setenv("ST_CONTROL_PLANE_DSN", "")
    monkeypatch.setenv("DRAMACLAW_LOCAL_CE_ROOT", str(tmp_path))
    monkeypatch.setattr(config, "STATE_DIR", str(tmp_path / "state"))
    calls = []

    def serve(_app, *, port, **kwargs):
        calls.append(port)
        if port == 8780:
            with pytest.raises(typer.BadParameter, match="已有运行中的 API"):
                cli.ui(port=7870, host="127.0.0.1", reload=False)

    monkeypatch.setattr(uvicorn, "run", serve)
    cli.api(port=8780, host="127.0.0.1", reload=False)
    cli.api(port=8781, host="127.0.0.1", reload=False)
    assert calls == [8780, 8781]
    monkeypatch.setattr(config, "STATE_DIR", str(tmp_path / "other"))
    with pytest.raises(typer.BadParameter, match="数据目录"):
        cli.api(port=8782, host="127.0.0.1", reload=False)
    assert not (tmp_path / "other").exists()
