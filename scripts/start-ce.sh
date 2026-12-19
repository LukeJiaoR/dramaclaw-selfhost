#!/usr/bin/env bash
# Start the DramaClaw CE API and Vite development server.
set -euo pipefail

root_dir="$(cd "$(dirname "$0")/.." && pwd -P)"
cd "$root_dir"

fail() {
  printf 'Local CE: %s\n' "$*" >&2
  exit 2
}

case "${1:-}" in
  -h|--help)
    cat <<'HELP'
Usage: scripts/start-ce.sh [--status | --stop]

Start the CE API and Vite in the foreground, or show the existing instance.
Use --status to see its addresses and data directory. Press Ctrl+C or run
scripts/start-ce.sh --stop to stop both services.
Set these in .env or pass them in the shell, which takes precedence.

  NOVELVIDEO_API_HOST          127.0.0.1
  NOVELVIDEO_API_PORT          8780
  NOVELVIDEO_API_READY_TIMEOUT 90 seconds
  SUPERTALE_FE_HOST            127.0.0.1
  SUPERTALE_FE_PORT            5173
  DRAMACLAW_LOCAL_CE_ROOT      Optional, pin an existing native installation
HELP
    exit 0
    ;;
  --status|--stop)
    exec uv run --no-project -- python3 scripts/ce_instance.py "$1"
    ;;
  --env-loaded)
    # This invocation already has the dotenv values in its environment.
    ;;
  "")
    command -v uv >/dev/null 2>&1 || fail "Install uv first (https://docs.astral.sh/uv/)."
    if [ ! -e .env ]; then
      (umask 077; cp -n .env.example .env)
      echo "Created .env from .env.example."
    fi
    # Read configuration as dotenv. Explicit shell values keep priority.
    exec uv run --no-project --env-file .env -- bash "$root_dir/scripts/start-ce.sh" --env-loaded
    ;;
  *)
    fail "Unknown argument '$1'. See scripts/start-ce.sh --help."
    ;;
esac

command -v node >/dev/null 2>&1 || fail "Install Node.js 22.13 or newer."
command -v pnpm >/dev/null 2>&1 || fail "Enable Corepack or install the pnpm version in frontend/package.json."
command -v curl >/dev/null 2>&1 || fail "Install curl for readiness checks."

api_host="${NOVELVIDEO_API_HOST:-127.0.0.1}"
api_port="${NOVELVIDEO_API_PORT:-8780}"
frontend_host="${SUPERTALE_FE_HOST:-127.0.0.1}"
frontend_port="${SUPERTALE_FE_PORT:-5173}"
api_ready_timeout="${NOVELVIDEO_API_READY_TIMEOUT:-90}"

validate_port() {
  [[ "$2" =~ ^[1-9][0-9]{0,4}$ ]] && (( $2 <= 65535 )) || fail "$1 must be a port between 1 and 65535."
}
validate_port NOVELVIDEO_API_PORT "$api_port"
validate_port SUPERTALE_FE_PORT "$frontend_port"
[[ "$api_ready_timeout" =~ ^[1-9][0-9]{0,8}$ ]] || fail "NOVELVIDEO_API_READY_TIMEOUT must be a positive number of seconds."

http_origin() {
  local host="$1"
  case "$host" in
    0.0.0.0) host=127.0.0.1 ;;
    ::) host=::1 ;;
  esac
  case "$host" in *:*) host="[$host]" ;; esac
  printf 'http://%s:%s\n' "$host" "$2"
}
api_origin="$(http_origin "$api_host" "$api_port")"
frontend_origin="$(http_origin "$frontend_host" "$frontend_port")"

# Force standalone CE mode. Empty strings intentionally override any .env values.
export ST_EDITION=ce
export ST_CONTROL_PLANE_DSN=
export ST_REDIS_URL=
export ST_CELERY_BROKER_URL=
export ST_CELERY_RESULT_BACKEND=
export NOVELVIDEO_API_HOST="$api_host"
export NOVELVIDEO_API_PORT="$api_port"
export NOVELVIDEO_API_URL="$api_origin"
export DRAMACLAW_API_URL="$NOVELVIDEO_API_URL"
export SUPERTALE_API_URL="$NOVELVIDEO_API_URL"

# The CE launcher runs on the host. Resolve the container-only address from
# the shared .env template through the Hub's published host port.
export PROVIDER_HUB_BASE_URL="${PROVIDER_HUB_BASE_URL-http://127.0.0.1:18001/v1}"
case "$PROVIDER_HUB_BASE_URL" in
  http://host.docker.internal|http://host.docker.internal:*|http://host.docker.internal/*)
    PROVIDER_HUB_BASE_URL="http://127.0.0.1${PROVIDER_HUB_BASE_URL#http://host.docker.internal}"
    ;;
esac

# Keep runtime downloads and project files inside the local CE storage roots.
export NOVELVIDEO_DATA_ROOT="${NOVELVIDEO_DATA_ROOT:-${DRAMACLAW_LOCAL_CE_ROOT:-$root_dir}}"
export NOVELVIDEO_STATE_DIR="${NOVELVIDEO_STATE_DIR:-$NOVELVIDEO_DATA_ROOT/state}"
export NOVELVIDEO_OUTPUT_DIR="${NOVELVIDEO_OUTPUT_DIR:-$NOVELVIDEO_DATA_ROOT/output}"
export NOVELVIDEO_RUNTIME_DIR="${NOVELVIDEO_RUNTIME_DIR:-$NOVELVIDEO_DATA_ROOT/runtime}"

# This launcher provisions Codex only. Do not silently ignore an older .env
# selecting another backend, or install a second agent into the application venv.
backend="$(printf '%s' "${DRAMACLAW_CHAT_BACKEND:-${SUPERTALE_CHAT_BACKEND:-codex}}" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//;s/[[:space:]]*$//')"
if [ "$backend" != codex ]; then
  echo "This launcher uses Codex. Set DRAMACLAW_CHAT_BACKEND=codex in .env (current: $backend)." >&2
  echo "For this run: DRAMACLAW_CHAT_BACKEND=codex ./scripts/start-ce.sh" >&2
  exit 2
fi
export DRAMACLAW_CHAT_BACKEND=codex

# The shell owns the open file description. The helper locks it atomically
# before dependency setup, even when a second invocation requests other ports.
mkdir -p "$root_dir/runtime"
exec 9<>"$root_dir/runtime/.ce-launcher.lock"
python3 scripts/ce_instance.py "$$" "$frontend_origin" "$api_origin" || {
  result=$?
  if [ "$result" = 10 ]; then exit 0; fi
  exit "$result"
}
stop_request="$root_dir/runtime/.ce-stop-$$"
check_stop() {
  if [ -f "$stop_request" ]; then
    rm -f "$stop_request"
    exit 0
  fi
}

# Keep both test sockets open so overlapping API and frontend bindings fail here.
node --input-type=module - "$api_host" "$api_port" "$frontend_host" "$frontend_port" <<'NODE'
import { createServer } from "node:net";

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Local CE: install Node.js 22.13 or newer (found ${process.version}).`);
  process.exit(2);
}
const [apiHost, apiPort, frontendHost, frontendPort] = process.argv.slice(2);
const bindings = [
  [apiHost, apiPort, "NOVELVIDEO_API_PORT"],
  [frontendHost, frontendPort, "SUPERTALE_FE_PORT"],
];
try {
  await Promise.all(bindings.map(([host, port, setting]) => new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", (error) => {
      reject(new Error(`Cannot listen on ${host}:${port} (${error.code}, ${setting}). Check for another API, Vite or Docker instance. No ports were changed.`));
    });
    server.listen(Number(port), host, () => {
      server.unref();
      resolve();
    });
  })));
} catch (error) {
  console.error(`Local CE: ${error.message}`);
  process.exitCode = 2;
}
NODE

(
  cd frontend
  package_manager="$(node -p 'require("./package.json").packageManager')"
  pnpm_version="$(pnpm --version)"
  [ "pnpm@$pnpm_version" = "$package_manager" ] || fail "Use $package_manager in frontend/ (found $pnpm_version)."
)

# Resolve before starting either service; assignment must preserve setup errors.
codex_bin="$(bash "$root_dir/scripts/setup-codex.sh")"
export CODEX_BIN="$codex_bin"

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "Warning: install ffmpeg and ffprobe for video/audio processing." >&2
fi

echo "Synchronizing Python dependencies from uv.lock..."
uv sync --locked --group dev
(
  cd frontend
  echo "Synchronizing frontend dependencies from pnpm-lock.yaml..."
  pnpm install --frozen-lockfile
  echo "Building the server canvas bundle..."
  pnpm run build:canvas-server
)

api_pid=""
fe_pid=""
group_running() {
  [ -n "$1" ] && kill -0 -- "-$1" 2>/dev/null
}

cleanup() {
  local status=$? pid deadline=$((SECONDS + 5))
  trap '' INT TERM
  for pid in "$fe_pid" "$api_pid"; do
    if group_running "$pid"; then
      kill -TERM -- "-$pid" 2>/dev/null || true
    fi
  done
  while group_running "$fe_pid" || group_running "$api_pid"; do
    if (( SECONDS >= deadline )); then
      break
    fi
    sleep 0.2
  done
  for pid in "$fe_pid" "$api_pid"; do
    if group_running "$pid"; then
      kill -KILL -- "-$pid" 2>/dev/null || true
    fi
    if [ -n "$pid" ]; then
      wait "$pid" 2>/dev/null || true
    fi
  done
  exit "$status"
}

check_services() {
  check_stop
  if ! kill -0 "$api_pid" 2>/dev/null; then
    echo "Local CE: API exited. See the logs above." >&2
    return 1
  fi
  if [ -n "$fe_pid" ] && ! kill -0 "$fe_pid" 2>/dev/null; then
    echo "Local CE: frontend exited. See the logs above." >&2
    return 1
  fi
}

wait_for_http() {
  local url="$1" timeout="$2"
  local deadline=$((SECONDS + timeout))
  while check_services; do
    if curl -fsS --noproxy '*' --max-time 2 "$url" >/dev/null 2>&1; then
      return 0
    fi
    if (( SECONDS >= deadline )); then
      echo "Local CE: $url did not become ready within ${timeout}s." >&2
      return 1
    fi
    sleep 0.5
  done
  return 1
}

# Separate process groups allow cleanup to reach the services' child processes.
set -m
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

check_stop
echo "Starting the API at $api_origin..."
uv run --no-sync python -m novelvideo.cli api --host "$api_host" --port "$api_port" 9>&- &
api_pid="$!"
wait_for_http "$api_origin/api/v1/config" "$api_ready_timeout"

echo "Starting Vite at $frontend_origin with API proxy to $api_origin..."
(
  cd frontend
  export VITE_API_URL="$api_origin" VITE_EDITION=ce
  exec pnpm dev --host "$frontend_host" --port "$frontend_port" --strictPort
) 9>&- &
fe_pid="$!"
wait_for_http "$frontend_origin/api/v1/config" 30
wait_for_http "$frontend_origin/" 30

printf 'ready\n' >&9
echo "Ready. Web: $frontend_origin | API: $api_origin/api/v1 | State: $NOVELVIDEO_STATE_DIR. Press Ctrl+C to stop."

while true; do
  check_services
  sleep 1
done
