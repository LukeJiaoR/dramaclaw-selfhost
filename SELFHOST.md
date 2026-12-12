# DramaClaw Selfhost

Build this checkout to configure **Feature Settings → Models**.
The API connects to providers in-process. The default Compose stack runs only
`api` and `web`. Published upstream images may predate this feature.

## Run this checkout

```bash
./scripts/start-ce.sh
```

Open <http://127.0.0.1:5173>. The launcher starts the API on port 8780 and
proxies the web UI to it. Running the command again prints the existing
addresses and state directory. Use `./scripts/start-ce.sh --status` to check
the launcher or `./scripts/start-ce.sh --stop` to stop both processes.

Native projects and settings live under `state/local`, generated files under
`output/local`. To pin an existing installation, set `DRAMACLAW_LOCAL_CE_ROOT`
in its private `.env` to the absolute parent of `state`, `output` and `runtime`.
The launcher checks the paths and both databases before starting. If a check
fails, verify the original data location before creating any new files.

Docker uses a separate volume scoped to the Compose project name. Keep a
[Docker deployment](docs/en/guides/self-hosting.md) in a separate directory
with its own `.env`. Both Compose variants reject a pinned native checkout.
For maintenance of a stopped legacy stack, use its original project name and
temporarily clear the pin only for the inspection command, for example
`DRAMACLAW_LOCAL_CE_ROOT= docker compose -p dramaclaw ps -a`.

## Connect a model directly

1. In **Providers**, name your service and choose a protocol. Enter the API
   root and key. When running in Docker, use a host reachable from the API
   container. For example, a desktop host service may be at
   `http://host.docker.internal:8000/v1`.
2. Click **Connect and list models**, or enter the exact upstream model ID
   manually. This check reads the model list or ComfyUI system status.
3. Open **Default models** and choose a provider and model for each task. **Test Agent** sends a
   separate, potentially billable Responses request. It checks streaming and
   function calls without executing the tool.
4. Save changes. The next request uses these settings. A feature override
   takes precedence over its default. Storyboards inherit Images if unset.
   Other unassigned tasks have no fallback. Each provider has a stable ID,
   so two endpoints may offer models with the same name.

| Protocol | API root | Request support |
| --- | --- | --- |
| OpenAI | `https://example.org/v1` | Responses for Agent, Chat Completions for text and vision, Images, Embeddings and Speech. Video uses the asynchronous `/video/generations` contract. Music and reference audio require a service supporting the corresponding `/audio/speech` metadata. |
| MiMo Chat Audio | Service root including version | Chat Completions with base64 audio. The default voice is `mimo_default`. |
| Volcengine Ark | Service root ending in `/api/v3` | Submit and poll `/contents/generations/tasks`. |
| Google Veo | Service root ending in `/v1beta` | Submit a long-running prediction and poll the returned operation. |
| ComfyUI | Server root | Paste one API-format graph per service. The adapter fills a positive text prompt and optionally uploads the first frame to a LoadImage node. It polls history and downloads a video output. |

A listed model may support only some endpoints. For native Veo and ComfyUI
first-frame jobs, select a local image. The OpenAI-compatible video route
may need relay storage for local references. Set embedding dimensions before
creating projects. Projects retain their vector space when settings change.

Service keys and workflows are stored in the existing local `settings.db`.
Protect this file and backups. The settings API returns only their saved
status. Changing the endpoint or protocol requires a new key or explicitly
clearing the old one. Changing to Direct leaves existing gateway data in
place and does not copy credentials from another service.

## Optional gateways

An existing New API or Provider Hub can be entered as an OpenAI-compatible
provider. Use a Responses-capable endpoint for Agent. To run the older
managed NewAPI setup, set `NEWAPI_PROVISIONER_ENABLED=true` in `.env` and
use `docker compose --profile newapi up -d --build`. Only this profile needs
the gateway checkout at `../dramaclaw-gateway` or `DRAMACLAW_GATEWAY_SRC`.
Keep the existing `newapi-data` volume when upgrading.

### Start Provider Hub

```bash
cd provider-hub
docker compose up -d --build
```

Open `http://localhost:18001` and add services for the capabilities you use,
such as text, vision, embedding, image, video, and TTS. Configure credentials
in the UI; do not place real keys in tracked files.

Provider resolution follows this order:

1. An exact incoming model override.
2. The capability binding.
3. The active default service for that capability.

This lets DramaClaw keep stable logical model names while Provider Hub selects
the upstream model.

### Connect DramaClaw to Provider Hub

If you already use Provider Hub, add it under **Providers** with the OpenAI
protocol. When DramaClaw runs in Docker, use this base URL.

```text
http://host.docker.internal:18001/v1
```

For a host-native DramaClaw process, start Provider Hub as above, then run
`./scripts/start-ce.sh` from the repository root. The launcher uses the loopback
address for the Docker host URL and keeps the configured port. Use this address
with the default Hub port when configuring the model gateway:

```text
http://127.0.0.1:18001/v1
```

If Provider Hub authentication is enabled, enter the matching gateway token in
DramaClaw. The default local compose binding only exposes Provider Hub on
`127.0.0.1`; configure authentication and TLS before exposing it to a network.

### Remote ComfyUI through Provider Hub

Provider Hub can call a local or remote ComfyUI instance without NewAPI:

1. Add a `video` service in Provider Hub.
2. Select the `comfyui_native` protocol.
3. Enter the ComfyUI server root, such as
   `http://host.docker.internal:18188` or a reachable HTTPS address.
4. Add the model name and an API-format ComfyUI workflow.
5. Bind the service to the `video` capability.

The ComfyUI address is the server root whose API exposes `/prompt`, `/history`,
`/view`, and upload endpoints. It is often the same host and port used by the
ComfyUI web interface, but it must be reachable from the Provider Hub container.

## Local state

Provider Hub persists configuration in its Docker volume. DramaClaw persists
its application settings and generated data separately. Back up both volumes,
and keep credentials in local configuration or a secret manager. Files such as
`.env`, SQLite databases, logs, generated output, and browser artifacts are
ignored and must not be committed.

Upstream retired `docker-compose.selfhosted.yml`; use the maintained
`docker-compose.yml` or `docker-compose.release.yml`. Provider Hub runs separately.
