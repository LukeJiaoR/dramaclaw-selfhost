<!-- lang-switch -->
**English** · [简体中文](../../zh/getting-started/quickstart.md)

# Quickstart

> Run DramaClaw locally and produce your first result.

The self-hosted source build starts `api` and `web` by default. Use **Direct** in model settings to connect to providers. Provider Hub and New API are optional.

## Prerequisites

- Docker (Desktop or Engine) with `docker compose` support.
- A model service URL, a model name and any required key.

## Option A: Published v2.2.0 images (no build)

```bash
git clone https://github.com/dramaclaw/dramaclaw.git
cd dramaclaw
cp .env.example .env
```

Edit `.env`: change `PROMPT_EXPORT_PASSWORD` to a non-default value and add or update:

```dotenv
DRAMACLAW_VERSION=2.2.0
DRAMACLAW_GATEWAY_VERSION=v1.0.0-rc.24-dramaclaw.5
```

The release Compose file defaults to the bundled credential-safe Codex 0.162.0 Agent.
If your shell or `.env` already selects another backend, set `DRAMACLAW_CHAT_BACKEND=codex`.
The source build uses the Agent model selected under **Default models**.

```bash
docker compose -f docker-compose.release.yml config --images
docker compose -f docker-compose.release.yml pull
docker compose -f docker-compose.release.yml up -d
docker compose -f docker-compose.release.yml ps
```

These versions are also the Compose defaults; explicit pins make upgrades predictable.
This mode needs no gateway checkout and no `--build`.

## Option B: Build your local source with Docker

```bash
# 1. Get the source
git clone https://github.com/dramaclaw/dramaclaw.git
cd dramaclaw

# 2. Prepare configuration
cp .env.example .env
#    Open .env and at minimum change PROMPT_EXPORT_PASSWORD to a non-default value.
#    Configure the model channel and key in the web UI, not in .env.

# 3. Start api and web
docker compose up -d --build

# 4. Confirm it's up
docker compose ps   # api, web
```

Source Compose defaults to Codex. Builds use the code in your local checkouts, not the
`DRAMACLAW_VERSION` image tag. Code changes require rebuilding; this is not hot reload:

```bash
docker compose up -d --build api web
# If only the gateway changed: docker compose up -d --build newapi
```

For host-side Python/Vite development with hot reload, see the
[installation guide](installation.md#b-local-development-uv--python-311312).

## Connect directly to a model

1. Open **`http://localhost:8080`**. In the account menu, choose **Feature Settings → Models**.
2. Under **Providers**, enter a name, protocol, URL and any required key.
3. In **Default models**, choose a service and model for Agent and any other tasks you need. Save your changes. See [Configuring Models](configuring-models.md).

These steps apply to the current source build. The guide includes archived instructions for older release images.

> CE defaults to no-login, single local user (`ST_EDITION=ce`, enforced by compose). The REST API lives at `http://localhost:8780` (the browser only talks to `web`, which reverse-proxies to `api`).

## Next steps

- Full deployment/upgrade/backup: [Self-Hosting Handbook](../guides/self-hosting.md)
- Connect your own models: [Configuring Model Providers](configuring-models.md)
