# Repository Guidelines

## Project Structure & Module Organization

This repository contains the SuperTale Community Edition backend and video pipeline. Python source lives under `src/novelvideo/`, with major areas such as `api/` for FastAPI routes, `task_backend/` for job execution, `generators/` for media generation, `verification/` for quality gates, `ports/` for interface boundaries, and `assets/` for bundled media. Tests live in `tests/`, with contract tests in `tests/contract/` and port-focused tests in `tests/ports/`. Operational scripts are in `scripts/`, documentation in `docs/`, examples in `examples/`, and compliance artifacts in `docs/compliance/`, `LICENSES/`, and `sbom.spdx.json`.

## Build, Test, and Development Commands

- `uv sync --group dev`: install runtime and development dependencies from `uv.lock`.
- `./scripts/start-ce.sh`: start or reuse this checkout's local API and web UI. Use `--status` to check its URL and data directory and `--stop` to stop it. A pinned native checkout uses `state/local` and `output/local`. Docker volumes are separate deployments.
- `uv run python -m pytest`: run the default test suite; `pyproject.toml` excludes `ee` and `e2e` markers by default.
- `uv run python -m pytest tests/test_api_assets.py`: run a focused test file while iterating.
- `scripts/acceptance/run.sh`: run acceptance checks when validating broader API behavior.
- `pre-commit run --all-files`: run repository hooks, currently including `gitleaks` secret scanning.

## Coding Style & Naming Conventions

Use Python 3.11-compatible code and keep imports/package paths rooted in `src/novelvideo`. Follow the existing style: 4-space indentation, type hints for public interfaces and dataclass/Pydantic models, snake_case for functions and modules, PascalCase for classes, and uppercase names for constants. Keep route handlers thin and move reusable behavior into services, ports, or task runners matching nearby modules. Avoid committing generated media or local runtime state.

For any frontend visual change, read `DESIGN.md` first — it is the source of truth for colors, typography, spacing, radii, elevation, and motion, and mirrors the CSS variables in `frontend/src/index.css`. When those variables change, update `DESIGN.md` in the same commit and keep `npx @google/design.md lint DESIGN.md` at 0 errors.

## Engineering Principles

工业化方案 + 禁止过度设计。

### 开发前先找现有实现

- 从一个实际入口追到最终写入点，找出调用方、状态归属和最近的回归测试。可先查[代码关系图与任务分发表](docs/zh/concepts/code-uml.md)，再对照当前源码确认。
- 一次改动围绕一个可验收的行为，避免顺手重写无关模块。多个 agent 并行时先划分写入范围，约定共享接口，由一人负责合并验证。
- 同一条业务规则只维护一份。路由负责鉴权、项目解析和响应，执行器负责进度与取消，两边共用的逻辑放在已有服务或领域模块。新增执行器不要导入路由私有函数。参考 [beat_video_prompt.py](src/novelvideo/services/beat_video_prompt.py)。
- 优先扩展现有实现。新增抽象、缓存、任务队列或依赖前，说明现有路径无法满足的具体需求。替换旧路径时核对注册表、动态导入、脚本和共享技能，移除已无调用的分支。仍需兼容时让旧入口委托同一实现。

### 改动时守住六条约束

| 改动范围 | 实现要求 | 必须验证的场景 |
|---|---|---|
| 整集保存 | 先校验和构造数据，复用 `SQLiteStore.replace_visual_beats()` 在同一短事务内替换。生成成功后再清旧预览。 | 中途失败或取消后，独立连接读到完整旧稿。手工保存保留未提交的手工镜头。 |
| 项目任务 | 经现有 `TaskBackend` 和注册表执行。`task_key` 标识位置，`task_id` 标识一次运行。写入时在同一事务内校验运行 ID 和状态，过期清理还要核对原到期时间。 | 取消 A 后立即重试 B，A 的迟到回调和清理都不能改变 B。 |
| 异步生成写回 | 生成内容可能被用户编辑时，随任务传递读取时的版本，写回用条件更新并检查影响行数。模型调用放在事务外。 | 排队或生成期间编辑、删除、同号重建，旧结果都不能覆盖新内容或误报成功。 |
| 任务订阅 | 复用 `frontend/src/task-center` 和 `frontend/src/api/tasks.ts` 的项目快照、SSE 与轮询。首次连接和重连都要补齐订阅间隙。 | 慢快照不会覆盖新事件或恢复已删除任务。切换项目不串数据，同一完成事件只提醒一次。 |
| 异步执行 | 同步数据库等待、目录扫描和媒体探测交给现有工作线程。一次事务整体移交，通道调度留在所属事件循环。 | 人为持锁或延迟 I/O 时，其他协程仍能运行。取消只释放本次运行的资源。 |
| 存储与读取 | 路由优先复用 [api/deps.py](src/novelvideo/api/deps.py) 的存储作用域。谁创建谁关闭，借用的连接由调用方管理。纯查询按需加载，增量订阅只为变化项读取完整记录。 | 正常、早退、异常、取消都释放自有连接。轻量读取保留配色、引用和排序。 |

### 交付前按改动范围验证

- 修复缺陷时补一个能复现原问题的测试。并发用独立连接、事件或屏障控制顺序，避免依靠固定延时碰运气。数据库变更要覆盖旧库升级和既有数据读取。
- 按涉及的模块选跑下列测试，另加受影响的路由契约。并行开发完成后，在合并后的代码上用新进程复验交叉路径。报告实际通过、跳过和未验证的项目，分组结果去重后再汇总。

```sh
# 剧本、提示词、存储生命周期
uv run python -m pytest tests/test_script_persistence_atomic.py tests/test_task_script_runner_store_lifecycle.py tests/test_api_store_scope_lifecycle.py tests/test_api_generation_store_lifecycle.py
# 任务状态、队列、事件流、画布读写
uv run python -m pytest tests/test_task_state_atomic.py tests/ports/test_tasks.py tests/test_tasks_stream_list.py tests/test_freezone_canvas_route_to_thread.py
# 前端任务中心及共享轮询
(cd frontend && pnpm exec vitest run src/__tests__/task-center src/__tests__/api/task-poll-timeout.test.ts && pnpm exec tsc -b)
```

提交前检查 `git diff --cached --check` 和暂存文件清单，按[贡献指南](CONTRIBUTING.md)使用 `git commit -s`。改变模块依赖、继承或关键时序时，同步更新相关 UML。六类问题的复现和兼容边界见[架构评审](docs/zh/concepts/architecture-review.md)。

## Testing Guidelines

Tests use `pytest` with `pytest-asyncio` set to auto mode. Name test files `test_*.py` and colocate fixtures in `tests/conftest.py` unless they are narrowly scoped. Mark enterprise-only or full end-to-end tests with `@pytest.mark.ee` or `@pytest.mark.e2e` so default runs stay community-edition friendly. Add focused regression tests for API contracts, task lifecycle changes, storage migrations, and provider error handling.

## Commit & Pull Request Guidelines

Recent history uses short conventional prefixes such as `fix:`, `feat(scope):`, `refactor(scope):`, and `chore(scope):`; keep subjects imperative and specific. PRs should describe the user-visible change, list verification commands, link related issues, and include screenshots or sample API output for UI/API contract changes. Note any migration, configuration, model-provider, or compliance impact explicitly.

## Security & Configuration Tips

Do not commit provider keys, signed URLs, credentials, or generated secrets. Configure model access through environment variables such as `MODEL_PROVIDER` and `MODEL_API_KEY`. Run the gitleaks pre-commit hook before sharing changes that touch configuration, provisioning, backup, or gateway code.

## Runtime and Sandbox Contract

Released desktop, portable and container builds use the pinned, credential-safe Codex
runtime. Hermes is retired: do not install it, add a fallback, or revive its setup
script. Explicit legacy Hermes configuration must produce a clear local configuration
error, without spawning or probing that runtime.

The `.hermes/plugins` and `.hermes/skills` paths still hold shared DramaClaw MCP and
Freezone resources consumed by Codex. Some shared modules also retain historical
`hermes_*` names; do not delete or rename them without tracing their live consumers.

Keep per-turn credentials out of persisted runtime state. Native command/file
approvals remain deny-all and Codex threads remain read-only. Keep the reviewed OS
sandbox binaries, bubblewrap and Seatbelt policies; removing the retired runtime must
not weaken isolation or introduce an unsandboxed fallback. Regression checks cover
backend selection, shared gateway/egress boundaries, and real packaged Codex turns.
