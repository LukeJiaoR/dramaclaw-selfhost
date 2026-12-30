# supertale-fe

Standalone React SPA for SuperTale — the original creator frontend for the novel-to-video pipeline. Replaces the in-repo NiceGUI UI shipped from [`supertale-be`](https://github.com/claymorelab/SuperTale) and talks to its REST API exclusively.

This is the "traditional web UI" generation of SuperTale. The next-gen chat-driven pipeline lives in `superchat` + `dramaclaw`.

## Stack

- **Vite 6** + **React 19** + **TypeScript strict**
- **TanStack Router** — file-based routing, lazy child routes for feature-heavy pages
- **TanStack Query** + **ky** — server state, hierarchical query keys, SSE-driven invalidation
- **Zustand** (persisted) — auth + client state
- **React Hook Form** + **Zod** — forms and validation
- **shadcn/ui** (base-nova) + **Tailwind CSS 4** — design system
- **react-i18next** — zh / en, HTTP backend
- **Native EventSource** — long-running task progress streams
- **Vitest** + **MSW** — tests

## Quick start

From the repository root, run `./scripts/start-ce.sh` to start the CE API and Vite together.
Open `http://127.0.0.1:5173` once the launcher reports ready. See the [installation guide](../docs/en/getting-started/installation.md).

To run Vite against an already running API, use Node.js 22.13 or newer and the pnpm version
declared in `package.json`. Run the following from `frontend/`.

```bash
pnpm install --frozen-lockfile
pnpm dev --host 127.0.0.1 --strictPort
```

Vite proxies to `http://127.0.0.1:8780` by default. Set `VITE_API_URL` to target a different API.

## Commands

| Command                 | What it does                                                    |
| ----------------------- | --------------------------------------------------------------- |
| `pnpm dev`             | Vite dev server on :5173 with `/api/v1` and `/static` proxies    |
| `pnpm build`           | Type check and build the production bundle in `dist/`          |
| `pnpm build:ce`        | Build the production bundle with the CE fallback edition        |
| `pnpm build:canvas-server` | Build the server canvas worker in `dist-canvas-server/`     |
| `pnpm preview`         | Serve the production build locally                              |
| `pnpm test`            | Run the Vitest suite once                                       |
| `pnpm test:watch`      | Run Vitest in watch mode                                        |
| `pnpm exec tsc --noEmit` | Type check only                                               |

## Environment

```bash
VITE_API_URL=http://127.0.0.1:8780   # Vite dev proxy target
```

Default and EE builds use the existing `build` command. Source-available CE release builds use
`build:ce`, which loads `.env.ce`.

At runtime, the app still prefers backend `GET /api/v1/config` as the source of truth.
`VITE_EDITION=ce` only decides the fallback edition when that request is unavailable.

Auth is cookie-backed. `AuthStore.login()` POSTs `/api/v1/auth/login` with `credentials: "include"`; the backend sets an HttpOnly `st_api_key` cookie, and the SPA persists only `{ username, role }` as a login marker. Every subsequent `ky` request uses `credentials: "include"` so the browser attaches the cookie. 401 on any request logs out + hard-redirects to `/login`.

## Route map

```
/login                                                    public
/_app                                                     auth guard (sidebar + header)
  /                                                       project dashboard
  /projects/$project/ingest                               upload novel, detect chapters
  /projects/$project/characters                           character CRUD, portraits, costumes
  /projects/$project/styles                               style lab (presets + custom)
  /projects/$project/tasks                                task monitor (filter + deep-links)
  /projects/$project/episodes                             episode list + master-detail shell
    /episodes/$episode/overview                           brief / summary / identities
    /episodes/$episode/script                             beat editing, rhythm toggle
    /episodes/$episode/sketches                           sketch pool picker
    /episodes/$episode/audio                              TTS + voice assignment
    /episodes/$episode/video                              per-beat video generation
    /episodes/$episode/compose                            final MP4 compose
```

All episode routes are code-split via `.lazy.tsx`.

## Async tasks (SSE)

All paths below are relative to `/api/v1/projects/{project}`. Both event streams use session cookies.

- `TaskCenterProvider` reads `GET /tasks`, opens `/tasks/stream?snapshot=false` and refreshes the list after the first heartbeat on each connection. The store tracks a row by `task_key` and a run by `task_id`.
- `useTaskController` shares one `useTaskStream` per scoped episode key. `useStageTask` also uses this stream for planning. The endpoint is `/tasks/{type}/{episode}/stream`. Both the stream and `DELETE /tasks/{type}/{episode}` accept `beat_num` and `scope`. The project list can supply a missed terminal event.
- Canvas jobs persist their task key, type and job ID. `resumeNodeGeneration` checks the project list and rejoins `awaitTaskCompletion`. Waiters share project events and a polling timer, which continues while jobs are pending after the project view unmounts.

## Testing

- Unit tests use Vitest and MSW. Run `pnpm test`.
- E2E: ad-hoc via [`gstack browse`](https://github.com/simonren/skills) (`$B`), no automated framework yet
- **Cost guard**: smoke walks must never click Generate / Plan / Build / Analyze / Preview / Optimize / Regenerate — those trigger paid LLM / image-gen / TTS / video endpoints

## Deployment

Hosted on Cloudflare Workers across four tag-driven environments:

| Env | URL | Trigger |
| --- | --- | --- |
| dev     | <https://tale-dev.dramaclaw.ai>     | push to `main` |
| test    | <https://tale-test.dramaclaw.ai>    | push tag `vX.Y.Z` |
| preview | <https://tale-preview.dramaclaw.ai> | `gh workflow run deploy.yml -f action=preview -f version=vX.Y.Z` (shadow-prod, Zero Trust gated) |
| prod    | <https://tale.dramaclaw.ai>         | `gh workflow run deploy.yml -f action=promote-prod -f version=vX.Y.Z` (5% canary, manual ramp) |

Full runbook — secrets setup, canary ramp/rollback, Cloudflare Zero Trust config, version-stamping recipe, caveats — in [`DEPLOY.md`](./DEPLOY.md).

## Further reading

- [`CLAUDE.md`](./CLAUDE.md) — architectural deep-dive, auth flow, query key hierarchy
- [`DEPLOY.md`](./DEPLOY.md) — operator runbook for all four environments
- [`PROJECT_SPEC.md`](./PROJECT_SPEC.md) — full product spec
- [`DESIGN.md`](./DESIGN.md) — visual design system and component patterns
- [`docs/todo.md`](./docs/todo.md) — outstanding work, backend-blocked items, recently shipped

## Related repos

- [`claymorelab/SuperTale`](https://github.com/claymorelab/SuperTale) — `supertale-be`, FastAPI + NovelVideo pipeline
- `dramaclaw` / `superchat` — next-gen chat-driven creator pipeline (internal)

## Local multi-region dev

To exercise the `multi-region` cluster mode end-to-end locally:

1. **Run two backend instances** on different ports, e.g. `:8780` (cn-1) and `:8781` (us-1). Each must:
   - Set `SUPERTALE_CORS_ORIGINS=http://localhost:5173` (or emit `Access-Control-Allow-Origin` echo-from-allowlist + `Allow-Credentials: true`)
   - Emit `st_api_key` cookie with `SameSite=Lax` (same-origin behind the local gateway)

2. **Stand up a local edge dispatcher.** Simplest is Caddy:

   ```caddy
   tale.lingshan.localhost {
     @cn1 header Cookie *server-region=cn-1*
     @us1 header Cookie *server-region=us-1*
     handle @cn1 { reverse_proxy localhost:8780 }
     handle @us1 { reverse_proxy localhost:8781 }
     handle /api/* { respond 400 `{"ok":false,"error":"no_region"}` }
     handle /static/* { respond 400 `{"ok":false,"error":"no_region"}` }
     handle { reverse_proxy localhost:5173 }
   }
   ```

   Expose the regions manifest at the SPA origin (edge serves this statically — no cookie required):

   ```
   # /cluster-config.json
   { "regions": [ { "id": "cn-1", "displayName": "CN-1" }, { "id": "us-1", "displayName": "US-1" } ] }
   ```

3. **Configure the SPA.** Create `.env.local`:

   ```
   VITE_CLUSTER_MODE=multi-region
   VITE_CLUSTER_REGIONS_URL=/cluster-config.json
   ```

4. Run `pnpm dev` and visit `http://tale.lingshan.localhost`. You should see the region picker on `/login`.

### Smoke-test checklist

- [ ] Log in to cn-1, edit a beat, open the task panel.
- [ ] Click the region badge → pick us-1 → confirm. Page should hard-reload to `/login` with us-1 preselected.
- [ ] DevTools → Application → Local Storage: `st.episode.*`, `supertale-auth`, `supertale-seen-pools` gone; `supertale-app` and `i18nextLng` still present.
- [ ] DevTools → Application → Cookies: `server-region=us-1`; `st_api_key` issued by us-1 (not the stale cn-1 one).
- [ ] Open a second tab logged into us-1; go back to the first tab; trigger any action. First tab should show lockdown banner and hard-reload.
- [ ] Hit a stale `/api/*` with no `server-region` cookie: edge returns `400 no_region`; FE clears the region and redirects to `/login`.

## License

[Elastic License 2.0](../LICENSE) — Copyright (c) 2026 ClaymoreLab. Source available; see the root [LICENSE](../LICENSE) and [NOTICE](../NOTICE).
