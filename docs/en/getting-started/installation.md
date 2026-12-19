<!-- lang-switch -->
**English** · [简体中文](../../zh/getting-started/installation.md)

# Installation Guide

> Set up the runtime environment for DramaClaw CE on macOS / Windows / Linux. If you just want the fastest path to running it, go straight to [Quickstart](quickstart.md); this guide covers per-platform prerequisites and the two installation methods (Docker and local development).

The self-hosted source build starts `api` and `web` by default. Use **Direct** in model settings to connect to providers. Provider Hub and New API are optional.

## Pick one of two installation methods

| Method | Best for | Prerequisites |
|---|---|---|
| **Docker (recommended)** | Deployment, trials, production self-hosting | Just Docker; ffmpeg and friends are in the image |
| **Local development (uv)** | Editing code, debugging | Python 3.11–3.12, uv, Node.js 22.13+, pnpm, curl |

> ffmpeg/ffprobe are **system dependencies**; CE does not distribute their binaries (see [ADR-0002](../../adr/0002-ffmpeg-system-dependency.md) for the reasoning). The Docker image already bundles them; for local development you install them yourself — see the [ffmpeg guide](../guides/ffmpeg.md).

---

## A. Docker (recommended)

Prerequisites: Docker + `docker compose`.

| Platform | Install |
|---|---|
| **macOS** | [Docker Desktop](https://www.docker.com/products/docker-desktop/) (works on both Apple Silicon and Intel) |
| **Windows** | Docker Desktop with the **WSL2** backend enabled (Settings → General → Use WSL2) |
| **Linux** | Docker Engine + `docker-compose-plugin` (from your distro's package manager) — Docker Compose **≥ 2.24** (`docker compose version`; the compose file uses the `env_file` long syntax) |

Once installed, choose **published images** or a **source build**. For published
v2.2.0 images, no gateway checkout is needed; follow [Quickstart option A](quickstart.md)
to pin `DRAMACLAW_VERSION=2.2.0` and `DRAMACLAW_GATEWAY_VERSION=v1.0.0-rc.24-dramaclaw.5`.

To build your local code instead:

```bash
git clone https://github.com/dramaclaw/dramaclaw.git
cd dramaclaw
cp .env.example .env        # at minimum, change PROMPT_EXPORT_PASSWORD to a non-default value
docker compose up -d --build
```

Source Docker is not hot-reloading. After changes, rebuild with
`docker compose up -d --build api web` (or `newapi` for gateway-only changes).

Open **`http://localhost:8080`** after startup. The REST API runs at `http://localhost:8780`. Follow [Quickstart](quickstart.md) to connect models. See the [Self-Hosting Handbook](../guides/self-hosting.md) for service control and backups.

> Windows users should clone and run inside the **WSL2 terminal** (keep it on the Linux filesystem, not under `/mnt/c/...`) to avoid volume-mount performance and line-ending issues.

---

## B. Local development (uv + Python 3.11–3.12)

### 1. Install prerequisites

- **uv and Python 3.11 or 3.12**. After installing uv, you can run `uv python install 3.12`.
- **Node.js 22.13 or newer**. CI uses Node 22. Run `corepack enable` or install the pnpm version declared in `frontend/package.json`.
- **curl** and either `shasum` on macOS or `sha256sum` on Linux. Install `ffmpeg` and `ffprobe` for media processing.

Run the launcher on macOS or Linux. On Windows, follow the Linux steps in WSL2 or use Docker.

The Agent uses Codex. `scripts/start-ce.sh` downloads the public **credential-safe
DramaClaw Codex 0.164.0** build matching your host: macOS Apple Silicon/Intel or
Linux x64/ARM64. The first download is about 250–310 MB.
The launcher checks the pinned SHA256 before execution, checks the version, and reuses
the verified cache under `runtime/codex/bin/` on subsequent starts. Custom storage roots
(`NOVELVIDEO_RUNTIME_DIR` / `NOVELVIDEO_DATA_ROOT`) are respected.

### 2. Install dependencies and start

```bash
./scripts/start-ce.sh
```

Run this from the repository root. The launcher creates `.env` from `.env.example` on first use,
syncs dependencies from `uv.lock` and `frontend/pnpm-lock.yaml`, and builds the server canvas
bundle. Once it reports `Ready`, open `http://127.0.0.1:5173`. Vite hot-reloads the UI and
proxies requests to the API at `http://127.0.0.1:8780`. Press Ctrl+C to stop both services.

Configure the model channel and key in the UI. Set `PROMPT_EXPORT_PASSWORD` in `.env` before
using prompt export. Shell variables take precedence over the root `.env`. If an older `.env`
selects a different chat backend, set `DRAMACLAW_CHAT_BACKEND=codex` in that file or prefix
the startup command with it for a one-time override.

Repeated launches print the existing addresses and state directory. Run
`./scripts/start-ce.sh --status` to inspect the launcher or `./scripts/start-ce.sh --stop`
to stop both services. If a port is occupied, check for a previous deployment.

Native projects and model settings live in `state/local`, generated files in `output/local`.
To pin an existing installation, set `DRAMACLAW_LOCAL_CE_ROOT` in its private `.env` to the
absolute parent of `state`, `output` and `runtime`. Startup checks the paths and requires
`projects.db` and `settings.db` in `state/local`. Compose rejects a pinned checkout.
Docker uses a separate volume and does not sync data with the native installation.

To change ports, stop the existing instance first. Vite uses the API address from the same run.

```bash
NOVELVIDEO_API_PORT=8781 SUPERTALE_FE_PORT=5174 ./scripts/start-ce.sh
```

Run `./scripts/start-ce.sh --help` to see bind addresses, ports, and the API readiness timeout.

To use an existing runtime, set `CODEX_BIN=/absolute/path/to/codex-dramaclaw` in `.env`.
Use a build that includes the DramaClaw credential-safety patches. A download or checksum
failure stops startup before either service is launched.

Docker builds at v2.2.0 already include credential-safe Codex 0.162.0. Both source and
release Compose select Codex by default; keep `DRAMACLAW_CHAT_BACKEND=codex` if setting
it explicitly. `CODEX_BIN` in the native instructions above is a host-side path, not a
container path.
CE defaults to `ST_EDITION=ce`, no-login single local user, and in-process inline task execution
(no Ray/Redis/Celery).

### 3. Verify

```bash
curl -fsS http://127.0.0.1:8780/api/v1/config
curl -fsS http://127.0.0.1:5173/api/v1/config
```

Both requests should return the same CE configuration.

### 4. Connect models

Add your service in **Feature Settings → Models → Providers**. Assign models under **Default models** and save. See [Configuring Models](configuring-models.md) and the [protocol guide](../../../SELFHOST.md).

---

## Optional: world features (3DGS / SHARP depth)

Heavy features such as voxel/panorama-to-3D live in the optional `world` extra; they **require a GPU and an extra toolchain** and are not installed by default:

```bash
uv sync --extra world                       # installs torch / ml-sharp / da2 and others
npm install -g @playcanvas/splat-transform  # PLY→SOG compression tool
```

Docker: `INSTALL_WORLD=1 docker compose up -d --build`. The slim base is CPU-only; GPU acceleration needs a CUDA base + nvidia runtime. Model weights are downloaded automatically at runtime, not baked into the image.

> If you're not doing any 3D/voxel workflows, you can ignore this section; plain text→finished video doesn't need it.

---

## Next steps

- Get your first result working: [Quickstart](quickstart.md)
- Connect your own model gateway: [Configuring Model Providers](configuring-models.md)
- Install/verify ffmpeg: [ffmpeg guide](../guides/ffmpeg.md)
- Running into problems: [Troubleshooting](../guides/troubleshooting.md)
