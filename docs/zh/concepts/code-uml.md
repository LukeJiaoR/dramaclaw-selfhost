[中文文档](../README.md) · [架构概览](architecture.md)

# DramaClaw 自托管版代码关系图

本页对应社区版（CE）完成[六项架构优化](architecture-review.md)后的代码。追一条视频请求时，先看 **09 提交**、**10 执行**、**11 回传**。改模型选择时看 **04 生成器** 和 **06 供应商**。排查画布任务时看 **13 图片** 和 **14 工作流**。

| 想了解什么 | 从哪里开始 |
|---|---|
| 依赖方向、进程边界 | [01 系统入口](#01-系统入口) · [02 包之间的依赖](#02-包之间的依赖) |
| 哪个类负责什么 | [03 任务端口](#03-任务端口) · [04 视频生成器](#04-视频生成器) · [05 剧本与存储](#05-剧本与存储) · [06 供应商配置](#06-供应商配置) |
| 前端和领域对象 | [07 画布接口](#07-画布接口) · [08 互动故事](#08-互动故事) |
| 一个任务的完整生命周期 | [09 提交单镜头视频](#09-提交单镜头视频) · [10 执行与写回](#10-执行与写回) · [11 进度与取消](#11-进度与取消) |
| 不同业务怎样调用 | [12 原文到剧本](#12-原文到剧本) · [13 画布图片生成](#13-画布图片生成) · [14 服务端工作流](#14-服务端工作流) · [15 项目对话](#15-项目对话) · [16 模型请求](#16-模型请求) |
| 按任务名反查代码 | [任务分发表](#任务分发表) · [范围与复核](#范围与复核) |

**读图**　类图中，实线空心三角指向父类，虚线空心三角指向接口。实心菱形位于组合关系的整体一端。普通实线箭头表示持有或引用，虚线箭头从使用者指向依赖。`«module»` 与 `«component»` 表示模块与组件。时序图从上往下读，虚线表示返回或回传事件，开口箭头表示异步派发。方法只保留与当前路径有关的部分。

## 01 系统入口

浏览器有三条主要通道。普通请求经 REST 进入路由，任务中心用 SSE 收进度，项目对话走 WebSocket。CE 的调度器和工作线程在 API 进程内。命令行也能直接调用引擎。

```mermaid
classDiagram
direction LR
class Web["React · frontend/src"] {
  <<component>>
  main.tsx
}
class API["FastAPI · api"] {
  <<component>>
  create_app()
}
class Chat["对话服务"] {
  <<component>>
  chat.service
}
class Tasks["任务执行"] {
  <<component>>
  InlineTaskBackend
  run_core.py
}
class CLI["Typer · cli"] {
  <<component>>
}
class Runtime["Codex app-server"] {
  <<process>>
}
class Engine["创作引擎"] {
  <<component>>
  workflows
  generators
}
class State["项目数据"] {
  <<storage>>
  data.db
}
class Files["媒体文件"] {
  <<storage>>
  output
}
Web ..> API : REST / SSE / WS
API ..> Chat : 项目消息
API ..> Tasks : 提交或取消
Tasks ..> Engine : 分派给 runner
CLI ..> Engine : 直接调用
Chat ..> Runtime : SDK
Tasks ..> State : 任务状态
Engine ..> State : 剧本与资产
Engine ..> Files : 生成媒体
```

[Web 入口](../../../frontend/src/main.tsx) · [ASGI 入口](../../../src/novelvideo/api/wsgi.py) · [应用生命周期](../../../src/novelvideo/api/app.py) · [路由挂载](../../../src/novelvideo/api/__init__.py) · [CLI](../../../src/novelvideo/cli.py)

`api.wsgi` 加载环境后导入 `api.app:app`。`create_app()` 挂载 `/api/v1`，启动回调调用 `ensure_bootstrap()`。CE 通过 [register_local_ports](../../../src/novelvideo/ports/local/__init__.py) 安装本地实现。`state/local/projects.db` 保存项目索引，每个项目的 `ctx.state_dir/data.db` 保存业务表和 `task_states`。成片与素材使用 `ctx.output_dir`。

## 02 包之间的依赖

数字是静态导入涉及的**不同源文件与目标文件对数**。同一对文件只计一次。比如 `api → freezone` 的 112 表示导入关系，和请求次数无关。只画与后面几条路径有关的边。

```mermaid
classDiagram
direction LR
class api["api"]
class chat["chat"]
class freezone["freezone"]
class ports["ports"]
class tasks["task_backend"]
class gen["generators"]
class verify["verification"]
class models["model_providers"]
api ..> chat : 33
api ..> freezone : 112
chat ..> freezone : 23
api ..> ports : 51
api ..> tasks : 12
ports ..> tasks : 8
tasks ..> freezone : 31
tasks ..> gen : 15
tasks ..> verify : 1
verify ..> gen : 8
gen ..> models : 6
```

几个反向依赖会影响改动范围。包级双向导入可能来自不同文件或函数内延迟导入，不能据此判定启动时出现循环导入。

| 正向 / 反向 | 文件对数 | 反向依赖在哪里 |
|---|---|---|
| `api ↔ freezone` | 112 / 11 | 工作流恢复和画布操作会用到 API 层能力，见 [server_workflow_index](../../../src/novelvideo/freezone/server_workflow_index.py) |
| `api ↔ task_backend` | 12 / 7 | [画布 runner](../../../src/novelvideo/task_backend/runners/freezone.py) 调用画布维护路由，[剧本 runner](../../../src/novelvideo/task_backend/runners/script.py) 只从 API 取存储作用域，生成逻辑见[提示词服务](../../../src/novelvideo/services/beat_video_prompt.py) |
| `ports ↔ task_backend` | 8 / 16 | [CE 实现](../../../src/novelvideo/ports/local/tasks.py) 执行任务核心，[任务客户端](../../../src/novelvideo/task_backend/client.py) 按端口取实现 |
| `frontend/src/features ↔ api` | 209 / 13 | [api/tasks.ts](../../../frontend/src/api/tasks.ts) 复用画布的 `TaskCompletionError` |

## 03 任务端口

`TaskBackend` 等 Python `Protocol` 用方法签名约束实现。`InlineTaskBackend` 没有显式继承 `TaskBackend`。协议与实现之间的虚线三角表示结构化实现。

```mermaid
classDiagram
direction LR
class TaskBackend {
  <<Protocol>>
  +enqueue_project_task()
  +cancel_project_task()
}
class CancellationStore {
  <<Protocol>>
  +request_cancel()
  +is_cancel_requested()
}
class InlineTaskBackend {
  +enqueue_project_task()
  +cancel_project_task()
  -_submit_lane_job()
  -_run_inline()
}
class TaskEnvelopeProducer {
  +sign_top_level()
}
class TaskEnvelopeConsumer {
  +consume()
}
class TaskStateManager {
  +reserve_task_for_project()
  +mark_task_enqueued_for_project()
  +update_progress_for_project()
  +complete_task_for_project()
  +fail_task_for_project()
}
TaskBackend <|.. InlineTaskBackend
CancellationStore <|.. InMemoryCancellationStore
InlineTaskBackend ..> CancellationStore : 写取消标记
InlineTaskBackend --> TaskEnvelopeProducer : _producer
InlineTaskBackend --> TaskEnvelopeConsumer : _consumer
InlineTaskBackend ..> TaskStateManager : get_task_manager
TaskStateManager ..> TaskState : 读写
QueuedTask --> TaskState : task_state
TaskBackend ..> QueuedTask : 返回
```

[端口定义](../../../src/novelvideo/ports/tasks.py) · [注册表](../../../src/novelvideo/ports/registry.py) · [查找与本地回退](../../../src/novelvideo/ports/__init__.py) · [CE 实现](../../../src/novelvideo/ports/local/tasks.py) · [状态管理](../../../src/novelvideo/task_state.py)

| 取用位置 | CE 实现 | 用途 |
|---|---|---|
| `get_auth_port()` / `get_auth_session_port()` | `FileAuthPort` / `LocalAuthSession` | [本地会话和 Agent 会话](../../../src/novelvideo/ports/local/auth.py) |
| `get_project_registry()` / `get_project_access()` | `SQLiteProjectRegistry` / `AllowAllProjectAccess` | [查项目、求有效角色](../../../src/novelvideo/ports/local/project.py) |
| `get_task_backend()` / `get_cancellation_store()` | `InlineTaskBackend` / `InMemoryCancellationStore` | 入队、取消和取消标记 |
| `get_video_receipt_store()` | `FileVideoReceiptStore` | 缺少注册时返回[文件回执存储](../../../src/novelvideo/ports/local/video_receipts.py) |
| `get_canvas_write_mutex()` | `FileLockCanvasWriteMutex` | 缺少注册时返回[文件锁实现](../../../src/novelvideo/ports/local/canvas_mutex.py) |

## 04 视频生成器

`VideoGeneratorBase` 继承 `ABC`。其 `generate()` 默认抛出 `NotImplementedError`，没有 `@abstractmethod` 装饰器。以下七个直接子类都声明了自己的 `generate()`。

```mermaid
classDiagram
direction LR
class VideoGeneratorBase {
  +generate() VideoGenResult
}
class VideoGenResult {
  +status
  +video_path
  +provider_task_id
  +error
}
class VideoGenStatus {
  <<enumeration>>
  PENDING
  PROCESSING
  DONE
  FAILED
}
ABC <|-- VideoGeneratorBase
VideoGeneratorBase <|-- SeedanceVideoGenerator
VideoGeneratorBase <|-- Seedance2VideoGenerator
VideoGeneratorBase <|-- GrokVideoGenerator
VideoGeneratorBase <|-- HuimengVideoGenerator
VideoGeneratorBase <|-- ComfyUIVideoGenerator
VideoGeneratorBase <|-- NewApiVideoGenerator
VideoGeneratorBase <|-- MockVideoGenerator
VideoGeneratorBase ..> VideoGenResult : 返回
VideoGenResult --> VideoGenStatus : status
```

[生成器与工厂](../../../src/novelvideo/generators/video_generator.py) · [单镜头 runner](../../../src/novelvideo/task_backend/runners/video.py) · [回执包装入口](../../../src/novelvideo/freezone/video_node.py)

`create_video_generator()` 优先处理 `use_mock`、可解析的 `newapi_` 和绘梦模型，再按 `VideoBackend` 枚举选择。`COMFYUI` 和 `LTX23` 都能构造 `ComfyUIVideoGenerator`。工厂中的可构造类型与当前界面允许选择的模型是两个集合，路由还会检查模型状态和请求条件。

## 05 剧本与存储

`ScriptWritingWorkflow` 是 `LiteralScriptWritingWorkflow` 的兼容别名。旧工厂负责把模板参数转换为音频模式。`CogneeStore` 持有 `SQLiteStore`，两者没有继承关系。

```mermaid
classDiagram
direction TB
class LiteralScriptWritingWorkflow {
  +run() NarrationScript
  +run_all_episodes()
}
class CogneeStore {
  +load_graph_state()
  +persist_narration_script()
}
class SQLiteStore {
  +initialize()
  +get_beats_as_dicts()
  +replace_visual_beats()
  +save_generated_beat_prompt()
}
class AssetCompiler {
  +ensure_episode_menus()
}
class ScriptFactory["script_writing.py"] {
  <<module>>
  +create_script_writing_workflow()
}
ScriptFactory ..> LiteralScriptWritingWorkflow : 委托工厂构造
LiteralScriptWritingWorkflow --> CogneeStore : cognee_store
CogneeStore --> SQLiteStore : sqlite_store
LiteralScriptWritingWorkflow ..> AssetCompiler : 构造
LiteralScriptWritingWorkflow ..> NarrationScript : 返回
NarrationScript "1" *-- "0..*" VisualBeat : beats
```

[工厂](../../../src/novelvideo/workflows/script_writing.py) · [逐行工作流](../../../src/novelvideo/workflows/literal_script_writing.py) · [资产编译](../../../src/novelvideo/agents/asset_compiler.py) · [剧本模型](../../../src/novelvideo/models.py) · [CogneeStore](../../../src/novelvideo/cognee/store.py) · [SQLiteStore](../../../src/novelvideo/sqlite_store.py)

工厂把同一个 `CogneeStore` 实例作为工作流的 `cognee_store` 和 `sqlite_store` 参数传入。图中指向 `SQLiteStore` 的实线表示 `CogneeStore` 自己的成员，不能根据工作流参数名推断类型。

## 06 供应商配置

内置直连模式用 `ProviderConfig` 管理供应商、能力绑定、功能覆盖和媒体别名。`MediaAlias` 继承 `Binding`，多出 `capability` 字段。

```mermaid
classDiagram
direction TB
class ProviderConfig {
  +target() Target
  +by_id()
  +check_bindings()
}
class Binding {
  +provider_id
  +model
}
class MediaAlias {
  +capability
}
class Provider {
  +id
  +protocol
  +models
}
class Target {
  +model
  +credentials
}
BaseModel <|-- SettingsModel
SettingsModel <|-- ProviderConfig
SettingsModel <|-- Provider
SettingsModel <|-- Binding
SettingsModel <|-- VideoOptions
Binding <|-- MediaAlias
ProviderConfig --> "0..*" Provider : providers
ProviderConfig --> "0..*" Binding : bindings / overrides
ProviderConfig --> "0..*" MediaAlias : aliases
Binding --> "0..1" VideoOptions : video_options
ProviderConfig ..> Target : 返回
Target --> "1" Provider : provider
```

[选择逻辑](../../../src/novelvideo/model_providers/config.py) · [视频协议](../../../src/novelvideo/model_providers/video.py) · [音频协议](../../../src/novelvideo/model_providers/audio.py) · [嵌入模型](../../../src/novelvideo/model_providers/embedding.py)

`target()` 先检查与能力相符的请求别名，再看功能覆盖、能力绑定。分镜图没有独立绑定时可沿用图像绑定。若没有功能覆盖，请求指定的模型还必须在已选供应商的目录里，才能替代绑定模型。

## 07 画布接口

前端在 `canvasServices.ts` 组装画布服务。前五项用 TypeScript 的 `implements`，最后一项是标注了 `AiGateway` 类型的对象。图中按接口和实现配对。

```mermaid
classDiagram
direction LR
class NodeFactory {
  <<interface>>
  +createNode()
}
class GraphImageResolver {
  <<interface>>
  +collectInputImages()
}
class GraphContentResolver {
  <<interface>>
  +collectInputContents()
}
class CanvasEventBus {
  <<interface>>
  +publish()
  +subscribe()
}
class ToolProcessor {
  <<interface>>
  +process()
}
class AiGateway {
  <<interface>>
  +generateImage()
}
class freezoneAiGateway {
  <<object>>
}
NodeFactory <|.. CanvasNodeFactory
GraphImageResolver <|.. DefaultGraphImageResolver
GraphContentResolver <|.. DefaultGraphContentResolver
CanvasEventBus <|.. InMemoryCanvasEventBus
ToolProcessor <|.. CanvasToolProcessor
AiGateway <|.. freezoneAiGateway
```

[接口定义](../../../frontend/src/features/canvas/application/ports.ts) · [实例组装](../../../frontend/src/features/canvas/application/canvasServices.ts) · [图片网关](../../../frontend/src/features/canvas/infrastructure/freezoneAiGateway.ts) · [错误类型](../../../frontend/src/features/canvas/domain/backendErrors.ts)

画布还用到了真正的类继承。`BackendStatusError` 继承 `Error`，`InsufficientCreditsError` 与 `BillingRuleNotConfiguredError` 再继承 `BackendStatusError`。

## 08 互动故事

故事草稿包含片段和选项。`StorySegment` 和 `StoryChoice` 也继承 `StoryContractModel`，图中只画它们和草稿的组合关系。每个选项通过两个 ID 连接起点与终点。单次补丁带有基础版本号和幂等键，服务把变化映射回同一张画布。

```mermaid
classDiagram
direction TB
class StoryDraftV2 {
  +start_segment_id
  +validate_references()
}
class StoryPatchV2 {
  +base_revision
  +idempotency_key
  +operations
}
class StoryChoice {
  +source_segment_id
  +target_segment_id
}
class InteractiveStoryService {
  +create()
  +patch()
  +validate()
}
class CanvasStore["freezone.canvas_store"] {
  <<module>>
  read_canvas()
  save_canvas()
}
BaseModel <|-- StoryContractModel
StoryContractModel <|-- StoryDraftV2
StoryContractModel <|-- StoryPatchV2
StoryDraftV2 "1" *-- "1..*" StorySegment : segments
StoryDraftV2 "1" *-- "0..*" StoryChoice : choices
InteractiveStoryService ..> StoryDraftV2 : 重建
InteractiveStoryService ..> StoryPatchV2 : 接收
InteractiveStoryService ..> CanvasStore : 保存
```

[互动故事路由](../../../src/novelvideo/api/routes/interactive_stories.py) · [契约](../../../src/novelvideo/interactive_story/models.py) · [服务](../../../src/novelvideo/interactive_story/service.py) · [画布映射](../../../src/novelvideo/interactive_story/canvas_mapper.py) · [画布存储](../../../src/novelvideo/freezone/canvas_store.py)

`patch()` 向 `save_canvas()` 传入 `build_payload` 回调。回调读取原故事，依次执行 `apply_story_patch()` 和 `project_story_to_canvas()`，保留其他故事与非故事节点。保存后重新读取画布得到结果。

## 09 提交单镜头视频

`POST /api/v1/projects/{project}/episodes/{episode_num}/beats/{beat_num}/video` 返回任务标识。浏览器在这里拿到的是受理结果，视频文件要等后台生成。

```mermaid
sequenceDiagram
    participant UI as useRegenerateBeatVideo
    participant API as generation.py
    participant DB as SQLiteStore
    participant B as InlineTaskBackend
    participant M as TaskStateManager
    participant P as TaskEnvelopeProducer
    UI->>API: POST 单镜头视频
    API->>API: 校验项目角色并解析路径
    API->>API: _prepare_single_video_submission()
    API->>DB: get_beats_as_dicts(episode)
    DB-->>API: 分镜数据
    API->>DB: 校验通过或提前返回时关闭连接
    API->>B: enqueue_project_task(single_video, video)
    B->>M: reserve_task_for_project()
    M-->>B: state, reserved
    alt 同一任务仍在执行
        B-->>API: 返回已有任务的状态
    else 本次成功预占
        B->>P: sign_top_level()
        P-->>B: SignedTaskEnvelope
        B->>M: mark_task_enqueued_for_project()
        opt 仍是本次运行且未取消
            B->>B: _submit_lane_job()
        end
        B-->>API: QueuedTask
    end
    API-->>UI: task_id, task_key, backend
```

[前端请求](../../../frontend/src/lib/queries/video.ts) · [generate_single_video](../../../src/novelvideo/api/routes/generation.py) · [项目解析](../../../src/novelvideo/api/deps.py) · [ProjectContext](../../../src/novelvideo/project_context.py) · [签发任务](../../../src/novelvideo/task_backend/producer.py)

`resolve_project_scope()` 通过 `resolve_project_context()` 查项目和有效角色，要求此操作具备 `editor` 权限。该路由直接调用 `get_task_backend()`。`task_id` 标识一次运行，`task_key` 标识项目内的任务位置，同一位置可先后对应不同运行。预订和标记入队在工作线程完成。签名、取消标记检查和通道调度留在原事件循环。

## 10 执行与写回

`_submit_lane_job()` 在通道有空位时创建后台协程，否则排队。协程先校验任务，再通过 `run_in_executor` 把同步入口交给线程池。图中将工厂与生成器实例合并为一个参与者，聚焦成功和普通失败两条分支。

```mermaid
sequenceDiagram
    participant B as InlineTaskBackend
    participant C as TaskEnvelopeConsumer
    participant K as run_core.py
    participant R as registry.py
    participant V as runners/video.py
    participant G as 视频生成器
    participant M as TaskStateManager
    B->>C: consume(envelope)
    C-->>B: VerifiedTaskDelivery
    B-)K: run_project_task_core_sync()
    K->>K: 导入内置 runner，构造执行上下文
    K->>M: begin_task_execution_for_project()
    K->>R: get_project_task_runner(single_video)
    R-->>K: run_single_video
    K->>V: runner(envelope, ctx)
    V->>V: 经取消检查进入单镜头异步函数
    V->>G: create_video_generator()
    V->>G: generate()
    G-->>V: VideoGenResult
    alt 生成完成
        V->>V: 尝试 add_video_to_pool()
        V-->>K: video_path, video_pool_id 等
        K->>M: complete_task_for_project()
    else 普通失败
        V-->>K: 异常
        K->>M: fail_task_for_project()
    end
```

[通道与线程池](../../../src/novelvideo/ports/local/tasks.py) · [消费校验](../../../src/novelvideo/task_backend/consumer.py) · [执行核心](../../../src/novelvideo/task_backend/run_core.py) · [任务注册表](../../../src/novelvideo/task_backend/registry.py) · [视频实现](../../../src/novelvideo/task_backend/runners/video.py) · [恢复条件](../../../src/novelvideo/freezone/video_reconciliation.py)

- `default`、`video`、`world`、`ffmpeg` 各有并发与排队上限。需要等待子任务的指定编排任务使用单独的 `orchestration` 线程池。
- 对符合条件的 `single_video` 和 `freezone_video_gen`，核心会写入 `__video_resume`。单镜头分支经 `create_freezone_video_generator()` 包装同一工厂。已有回执时只查询原任务，仍在处理时进入恢复逻辑。
- `run_single_video()` 通过 `_run_video_until_stopped()` 执行 `_run_single_video_async()`。视频池索引写入失败只记日志。进度和终态在同一写事务中校验运行 ID、合并日志并写回。过期清理同时匹配项目、任务键、运行 ID 和过期时间，避免删掉新任务。
- 整集合成另走 `compose_video()` → `compose_episode` → `run_compose_episode()`。它经 `run_project_subprocess()` 调用 FFmpeg，写入 `videos/episodes/epNNN_final.mp4`。

## 11 进度与取消

任务中心先拉取任务列表，再打开项目级 SSE。服务端默认会推初始快照，任务中心显式传入 `snapshot=false`，从连接时的状态开始比对。每次连接的首个心跳表示比较基准已建立。客户端随即补拉一次列表，补齐两次请求之间的变化。读取期间收到的更新和删除优先，补拉失败后随心跳重试。

```mermaid
sequenceDiagram
    participant EP as 剧集任务控制器
    participant UI as 任务中心
    participant API as routes/tasks.py
    participant M as TaskStateManager
    participant B as InlineTaskBackend
    participant C as InMemoryCancellationStore
    UI->>API: GET /projects/{project}/tasks
    API->>M: list_tasks_for_project()
    API-->>UI: 初始列表，publishTaskSnapshot()
    UI->>API: GET /projects/{project}/tasks/stream?snapshot=false
    API->>M: read_project_task_changes() 建立比较基准
    API-->>UI: heartbeat
    UI->>API: 首次连接或重连后补拉任务列表
    API-->>UI: 快照与期间的 SSE 变化合并
    par 订阅进度
        loop SSE 连接有效
            API->>M: 工作线程调用 read_project_task_changes()
            M-->>API: 当前比较字段及变化任务的完整记录
            API-->>UI: 按变化发送 task_updated 或 deleted
        end
    and 剧集跟踪单任务时
        EP->>API: GET /projects/{project}/tasks/{type}/{episode}/stream，可带 beat_num 和 scope
        API->>M: get_task_for_project()
        API-->>EP: 按状态发送进度、日志和结果
        UI-->>EP: useTasks 读取同步后的项目列表
        Note over EP,UI: 任一路先确认终态就收尾，已跟踪任务由任务中心发通用提示
    and 用户另发取消请求时
        UI->>API: DELETE /projects/{project}/tasks/{task_type}/{episode}
        API->>M: get_task_for_project()
        API->>B: cancel_project_task()
        B->>C: request_cancel()
        B->>B: 移出等待队列
        B->>M: 写入 cancelled
        B->>B: kill_task_processes(task_id)
        B-->>API: 取消结果
        API-->>UI: HTTP 响应
    end
```

[任务中心](../../../frontend/src/task-center/provider.tsx) · [EventSource](../../../frontend/src/task-center/stream-client.ts) · [服务端事件与取消](../../../src/novelvideo/api/routes/tasks.py) · [执行中的取消检查](../../../src/novelvideo/task_backend/cancel.py)

[剧集控制器](../../../frontend/src/hooks/use-task-controller.ts)按项目、集、类型、分镜、作用域和覆盖范围共享[单任务订阅](../../../frontend/src/hooks/use-task-stream.ts)。列表补到终态时，已有运行 ID 的订阅只接受同一 `task_id`。切换项目时立即清空单任务显示，关闭的连接不能再更新进度或触发回调。任务中心未跟踪该运行时，单任务订阅保留自己的提示。

图中省略统一前缀 `/api/v1`。服务端在一次读事务内按轻量字段比较，再按批次读出有变化的任务。首次 HTTP 列表依旧返回完整快照。取消请求与 SSE 连接相互独立。正在运行的代码还需检查取消标记，取消本地任务不保证远端服务立刻停止。画布的 `awaitTaskCompletion()` 复用这条 SSE，并按项目共享 HTTP 轮询，见图 13。

## 12 原文到剧本

原文导入、角色构建、分集和剧本生成分别提交任务。下图按业务顺序展示，省略了各次提交的入队响应和中间的身份规划任务。

```mermaid
sequenceDiagram
    participant A as 项目路由
    participant T as 任务后端
    participant R as 对应 runner
    participant I as structured_ingest
    participant D as SQLiteStore
    participant W as LiteralScriptWritingWorkflow
    participant S as CogneeStore
    A->>T: start_ingest → ingest_fast
    T-)R: run_ingest_fast()
    R->>I: ingest_source_text_structured()
    I->>I: 读原文并按模板切分
    I->>D: get_reusable_analysis_run()
    opt 没有匹配的分析计划
        I->>D: start_analysis_run(chunks)
    end
    I->>D: save_novel_content()
    I-->>R: source_ready, run_id
    Note over A,D: 独立发起构建任务
    A->>T: build_characters / build_episodes
    T-)R: 分派给 graph_build.py
    R->>D: 通过结构化构建器写入角色，或按章节建立分集
    Note over A,S: 目标集已规划角色身份后，再请求剧本
    A->>T: generate_script → script_writer
    T-)R: run_script_writer()
    R->>S: initialize()
    R->>W: 工厂构造后调用 run()
    W->>S: load_graph_state()
    W->>W: 准备素材候选，逐行生成节拍
    W->>S: persist_narration_script()
    S->>D: replace_visual_beats() 在一个事务内替换
    D-->>S: 提交成功
    W-->>R: NarrationScript
    R->>R: 生成成功后清理旧展示草图
```

[原文入口](../../../src/novelvideo/api/routes/ingest.py) · [导入 runner](../../../src/novelvideo/task_backend/runners/ingest.py) · [切分与记录](../../../src/novelvideo/structured_ingest.py) · [角色入口](../../../src/novelvideo/api/routes/characters.py) · [分集入口](../../../src/novelvideo/api/routes/episodes.py) · [构建 runner](../../../src/novelvideo/task_backend/runners/graph_build.py) · [结构化构建器](../../../src/novelvideo/structured_builders.py) · [剧本入口](../../../src/novelvideo/api/routes/scripts.py) · [剧本 runner](../../../src/novelvideo/task_backend/runners/script.py)

`source_ready` 表示原文和分析计划已保存。复用时检查原文摘要、结构版本、流水线版本和模板。`GET /projects/{project}/pipeline/status` 的 [pipeline.py](../../../src/novelvideo/api/routes/pipeline.py) 汇总进度，各阶段由相应入口触发。

手工编辑保存与生成重写使用同一个事务入口。编辑时保留未提交的手工分镜，重写时替换整集。单镜头的[提示词服务](../../../src/novelvideo/services/beat_video_prompt.py)只在目标分镜版本未变化时写回，单独返回冲突，不会覆盖后来的手工修改。

## 13 画布图片生成

图片网关先取得 `job_id` 和 `task_key`，再按任务键等待结果。任务中心将快照和 SSE 事件交给同一组等待者。同一项目共用一个轮询定时器。有画布等待者时每轮请求结束后约 4 秒再拉取，只有任务中心降级时约 5 秒。带参考图时网关改用 `submitFreezoneEdit()`。

```mermaid
sequenceDiagram
    participant UI as freezoneAiGateway
    participant FE as ops.ts 与 tasks.ts
    participant TC as 任务中心
    participant A as 项目 API
    participant T as 任务后端
    participant J as freezone/jobs.py
    participant G as nanobanana_grid
    UI->>FE: submitFreezoneGen()
    FE->>A: POST 项目下的 /freezone/gen
    A->>T: 入队 freezone_gen，scope 为 job_id
    A-->>FE: job_id, task_key
    FE-->>UI: FreezoneJobRef
    par 后台生成
        T-)J: 经 runner 调用 run_freezone_gen()
        J->>G: generate_text_to_image()
        G-->>J: 写入输出文件
        J-->>T: runner 整理结果并写回
    and 页面等待
        alt 提交后等待
            UI->>FE: awaitTaskCompletion(task_key, projectId)
        else 刷新后恢复
            UI->>FE: Canvas 调用 resumeNodeGeneration()
            FE->>A: listTasks(projectId) 核对持久化的 task_key
            FE->>FE: 任务存在或请求失败时复用 awaitTaskCompletion()
        end
        par 复用项目事件流
            A-->>TC: SSE task_updated
            TC->>FE: publishTaskState(task, projectId)
        and 共享轮询兜底
            loop 项目仍有等待者
                alt 任务中心已挂载
                    FE->>TC: 调用 attachTaskCenter 注册的 hydrate()
                    TC->>A: 读取任务列表
                    TC->>FE: publishTaskSnapshot(tasks, projectId)
                else 任务中心已卸载
                    FE->>A: listTasks(projectId)
                    A-->>FE: 任务列表
                    FE->>FE: publishTaskSnapshot(tasks, projectId)
                end
            end
        end
        FE-->>UI: 首次匹配到完成状态即返回
    end
    opt 结果里没有 output_url
        UI->>FE: fetchFreezoneJobResult()
        FE->>A: GET /freezone/jobs/{type}/{id}/result
        A-->>FE: 结果 URL
    end
```

[图片网关](../../../frontend/src/features/canvas/infrastructure/freezoneAiGateway.ts) · [提交与取结果](../../../frontend/src/api/ops.ts) · [轮询器](../../../frontend/src/api/tasks.ts) · [画布路由](../../../src/novelvideo/api/routes/freezone.py) · [任务封装](../../../src/novelvideo/task_backend/runners/freezone.py) · [媒体作业](../../../src/novelvideo/freezone/jobs.py) · [图片生成](../../../src/novelvideo/generators/nanobanana_grid.py)

同名的 `run_freezone_gen` 分属两个文件。任务注册表指向 `runners/freezone.py` 中的同步入口，内部再调 `freezone/jobs.py` 中的异步函数。轮询器长时间读不到活动时会抛出 `TaskPollTimeoutError`，仅表明页面停止跟踪，仍需用原任务键核对服务端结果。

[画布恢复](../../../frontend/src/features/canvas/application/resumeGeneration.ts)只在连续三次成功读取列表都缺少任务时判定记录消失。刷新后清理失效的内存作业 ID，保留后端任务句柄。服务端接管的节点和当前会话自行保存的 HTML 任务跳过恢复。3D 节点恢复和历史分类都用[世界模型结果解析](../../../frontend/src/features/canvas/domain/directorWorldSources.ts)的严格模式，只有已知类型的历史记录可以回退到通用素材地址。

## 14 服务端工作流

此处只画用户确认后，可以在服务端执行且需要新工作的分支。`freezone_workflow_drive` 占用编排线程池，实际生成操作可以另起子任务。

```mermaid
sequenceDiagram
    participant A as 画布确认路由
    participant S as 工作流启动
    participant T as 任务后端
    participant D as 工作流驱动
    participant R as WorkflowActionRunner
    participant H as InProcessActionHost
    A->>S: start_server_workflow_run()
    S->>S: 登记运行，准备画布
    S->>T: enqueue_server_workflow_drive()
    S-->>A: 运行记录
    T-)D: 经 _drive_workflow 调用 drive_server_workflow_run()
    D->>D: 取得租约并通过工厂创建 runner
    loop 可执行的动作
        D->>R: run_action()
        R->>H: read_canvas()
        opt 需要生成并提交新任务
            R->>H: request()
            H->>T: 复用进程内路由提交子任务
            T-->>H: 任务标识
            R->>H: task_status()
        end
        R->>H: patch_node()
        R-->>D: 动作结果
    end
    D-->>T: 工作流状态
```

[确认入口](../../../src/novelvideo/api/routes/freezone.py) · [启动](../../../src/novelvideo/api/freezone_server_workflow_start.py) · [登记与恢复](../../../src/novelvideo/freezone/server_workflow_index.py) · [驱动器](../../../src/novelvideo/freezone/server_workflow_driver.py) · [动作](../../../src/novelvideo/freezone/server_workflow_actions.py) · [宿主](../../../src/novelvideo/api/freezone_server_workflow_host.py)

`ServerActionRunner` 和 `ActionHost` 是协议。`build_server_action_runner()` 组装 `WorkflowActionRunner` 和 `InProcessActionHost`。后者在进程内调用适用的处理函数，减少一次 HTTP 往返。后台扫描器也能发现需要恢复的运行。

## 15 项目对话

以新发起的一轮项目对话为例。前端使用 WebSocket，后端通过 `AgentRuntimeThreadPort.stream()` 读取标准事件。已在运行的轮次可以由前端重新跟随。

```mermaid
sequenceDiagram
    participant UI as use-superchat
    participant A as chat_ws
    participant S as chat.service
    participant B as backend_sdk
    participant C as Codex app-server
    UI->>A: WebSocket /api/v1/chat/ws
    A->>A: 认证并解析项目作用域
    A->>S: _stream_project_turn 调用 stream_assistant_reply()
    S->>S: 检查运行锁并选择 Codex
    S->>B: CodexClient.thread_start() 或 thread_resume()
    B-->>S: CodexThread
    S->>B: thread.stream(prompt)
    B->>C: shared_codex，创建或恢复线程
    B->>C: _start_codex_turn()
    loop turn.stream() 通知
        C-->>B: 原生事件
        B->>B: _CodexNotificationMapper.map()
        B-->>S: ChatBackendEvent
        S-->>A: on_event 回调
        A-->>UI: WebSocket 帧
    end
```

[前端连接](../../../frontend/src/features/superchat/use-superchat.ts) · [WebSocket 路由](../../../src/novelvideo/api/routes/chat.py) · [对话服务](../../../src/novelvideo/chat/service.py) · [运行时协议](../../../src/novelvideo/chat/runtime_port.py) · [SDK 适配](../../../src/novelvideo/chat/backend_sdk.py) · [共享运行时](../../../src/novelvideo/chat/codex_app_server.py)

`thread_start()` / `thread_resume()` 先构造 Python 线程对象，SDK 的实际调用在流式执行时发生。默认 Codex 路径使用只读沙箱和拒绝原生命令审批的策略。`.hermes/plugins` 保留共享资源，显式选择已退役的 Hermes 会触发本地配置错误。

## 16 模型请求

以 `NewApiVideoGenerator` 在 CE 上的新提交为例。名称保留了旧接口的称呼。内置模式直接选择供应商。切到兼容网关模式后，请求发往配置的网关。

```mermaid
sequenceDiagram
    participant G as NewApiVideoGenerator
    participant C as model_providers.config
    participant V as model_providers.video
    participant H as 可选 Provider Hub
    participant P as 上游服务
    G->>C: resolve(video, requested=模型名)
    alt 本地 CE 内置直连
        C->>C: ProviderConfig.target()
        C-->>G: Target
        G->>V: submission(target, payload)
        V-->>G: URL 和协议请求体
        G->>P: _post_json()
        P-->>G: 供应商任务 ID
        loop 按需查询
            G->>V: poll_url()
            G->>P: _get_json()
            P-->>G: 状态和结果
            G->>V: normalize_task()
        end
    else 兼容网关指向独立 Hub
        C-->>G: None
        G->>H: POST /v1/video/generations
        H->>H: ProviderStore.resolve() 与 AdapterRegistry.get()
        H->>P: adapter.invoke(video_submit)
        P-->>H: 上游任务 ID
        H->>H: save_video_task()
        H-->>G: Hub 任务 ID
    end
```

[生成与下载](../../../src/novelvideo/generators/video_generator.py) · [直连选择](../../../src/novelvideo/model_providers/config.py) · [协议转换](../../../src/novelvideo/model_providers/video.py) · [Hub 路由](../../../provider-hub/src/provider_hub/app.py) · [Hub 适配器注册表](../../../provider-hub/src/provider_hub/registry.py) · [Hub 存储](../../../provider-hub/src/provider_hub/store.py)

独立 Hub 是可选服务。它依次检查精确模型路由、能力绑定和默认可用服务。`ProviderAdapter` 由 `OpenAIAdapter`、`MimoChatAudioAdapter`、`GenericVideoAdapter` 和 `ComfyUIAdapter` 等实现，实际选用哪一个取决于服务协议。

## 任务分发表

[内置模块](../../../src/novelvideo/task_backend/runners/__init__.py) 在首次导入时调用 `register_project_task_runner()`。本版本的 16 个模块注册了 61 个任务类型，对应 54 个处理函数。表中合并了共用函数的任务。不同文件里的同名函数按注册位置区分。

| 任务类型 `task_type` | 模块 | 处理函数 |
|---|---|---|
| `ingest_fast` | [ingest.py](../../../src/novelvideo/task_backend/runners/ingest.py) | `run_ingest_fast` |
| `build_characters` | [graph_build.py](../../../src/novelvideo/task_backend/runners/graph_build.py) | `run_build_characters` |
| `build_episodes` | [graph_build.py](../../../src/novelvideo/task_backend/runners/graph_build.py) | `run_build_episodes` |
| `build_props` | [graph_build.py](../../../src/novelvideo/task_backend/runners/graph_build.py) | `run_build_props` |
| `build_scenes` | [graph_build.py](../../../src/novelvideo/task_backend/runners/graph_build.py) | `run_build_scenes` |
| `episode_scene_planner`、`episode_prop_planner` | [episode_assets.py](../../../src/novelvideo/task_backend/runners/episode_assets.py) | `run_episode_asset_planner` |
| `identity_planner` | [identity.py](../../../src/novelvideo/task_backend/runners/identity.py) | `run_identity_planner` |
| `character_portrait`、`identity_image` | [character_image.py](../../../src/novelvideo/task_backend/runners/character_image.py) | `run_character_image` |
| `prop_reference_asset` | [prop_reference.py](../../../src/novelvideo/task_backend/runners/prop_reference.py) | `run_prop_reference_asset` |
| `scene_reference_asset` | [scene_reference.py](../../../src/novelvideo/task_backend/runners/scene_reference.py) | `run_scene_reference_asset` |
| `freezone_image_to_3gs` | [stage_asset.py](../../../src/novelvideo/task_backend/runners/stage_asset.py) | `run_freezone_image_to_3gs` |
| `scene_pano_generation` | [stage_asset.py](../../../src/novelvideo/task_backend/runners/stage_asset.py) | `run_scene_pano_generation` |
| `stage_asset` | [stage_asset.py](../../../src/novelvideo/task_backend/runners/stage_asset.py) | `run_stage_asset` |
| `beat_video_prompt` | [script.py](../../../src/novelvideo/task_backend/runners/script.py) | `run_beat_video_prompt` |
| `script_writer` | [script.py](../../../src/novelvideo/task_backend/runners/script.py) | `run_script_writer` |
| `sketch_generation`、`sketch_grid_generation`、`director_control_to_sketch` | [sketch.py](../../../src/novelvideo/task_backend/runners/sketch.py) | `run_sketch_generation` |
| `sketch_edit_execute` | [sketch_edit_execute.py](../../../src/novelvideo/task_backend/runners/sketch_edit_execute.py) | `run_sketch_edit_execute` |
| `grid_regenerate` | [render.py](../../../src/novelvideo/task_backend/runners/render.py) | `run_grid_regenerate` |
| `selected_regen` | [render.py](../../../src/novelvideo/task_backend/runners/render.py) | `run_selected_regen` |
| `sketch_regen` | [render.py](../../../src/novelvideo/task_backend/runners/render.py) | `run_sketch_regen` |
| `audio_generation_indextts2` | [audio.py](../../../src/novelvideo/task_backend/runners/audio.py) | `run_indextts2_audio` |
| `system_voice_setup` | [audio.py](../../../src/novelvideo/task_backend/runners/audio.py) | `run_system_voice_setup` |
| `voice_design` | [audio.py](../../../src/novelvideo/task_backend/runners/audio.py) | `run_voice_design` |
| `compose_episode` | [video.py](../../../src/novelvideo/task_backend/runners/video.py) | `run_compose_episode` |
| `freezone_video_gen` | [video.py](../../../src/novelvideo/task_backend/runners/video.py) | `run_freezone_video_gen` |
| `global_optimize_video` | [video.py](../../../src/novelvideo/task_backend/runners/video.py) | `run_global_optimize_video` |
| `single_video` | [video.py](../../../src/novelvideo/task_backend/runners/video.py) | `run_single_video` |
| `freezone_skill_import` | [skill_import.py](../../../src/novelvideo/task_backend/runners/skill_import.py) | `run_skill_import` |
| `freezone_agent_workflow_result`、`freezone_agent_recipe_result`、`freezone_agent_workflow_generate`、`freezone_agent_recipe_generate` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_agent_product` |
| `freezone_analyze` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_analyze` |
| `freezone_audio_eleven_music` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_audio_eleven_music` |
| `freezone_audio_separate` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_audio_separate` |
| `freezone_audio_speech` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_audio_speech` |
| `freezone_edit` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_edit` |
| `freezone_extract` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_extract` |
| `freezone_gen` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_gen` |
| `freezone_image_animate_gif` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_image_animate_gif` |
| `freezone_image_reverse_prompt` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_image_reverse_prompt` |
| `freezone_image_to_blockout` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_image_to_blockout` |
| `freezone_image_vectorize` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_image_vectorize` |
| `freezone_mask_edit` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_mask_edit` |
| `freezone_story_script` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_story_script` |
| `freezone_text_generate` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_text_generate` |
| `freezone_text_translate` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_text_translate` |
| `freezone_video_breakdown` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_video_breakdown` |
| `freezone_video_compose` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_video_compose` |
| `freezone_video_erase` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_video_erase` |
| `freezone_video_story` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_video_story` |
| `freezone_video_upscale` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_video_upscale` |
| `freezone_workflow_confirm` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_workflow_confirm` |
| `freezone_workflow_drive` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_freezone_workflow_drive` |
| `mainline_director_control_sketch` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_mainline_director_control_sketch` |
| `mainline_frame_from_context` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_mainline_frame_from_context` |
| `mainline_sketch_from_context` | [freezone.py](../../../src/novelvideo/task_backend/runners/freezone.py) | `run_mainline_sketch_from_context` |

## 范围与复核

- **口径**　图 02 中的 Python 数据来自 `src/novelvideo` 下 558 个 `.py` 文件。按 Python AST 解析包内绝对和相对导入，包含函数内导入与类型检查分支。前端使用 TypeScript 语法树统计 `frontend/src` 下 1,363 个 `.ts` / `.tsx` 文件，排除 `__tests__`、`__mocks__`、`.test`、`.spec`、`.gen` 和类型声明文件。解析相对路径、`@/` 别名、再导出与字面量动态导入。只计能定位到本次扫描范围内的文件对。
- **边界**　类图选取代表性继承和协作关系，时序图依据源码展开主要分支。动态注入、插件、回调和网络调用须结合注册表与调用点阅读。没有执行真实模型请求，图中顺序不表示耗时。独立 Provider Hub 单独见图 16。
- **复核**　修改端口时同时检查 [协议](../../../src/novelvideo/ports)、[注册逻辑](../../../src/novelvideo/ports/local/__init__.py) 和 [端口测试](../../../tests/ports)。新增任务时检查路由的 `task_type`、runner 模块是否被导入、注册函数与状态查询使用的键是否一致。图源是本文的 Mermaid 代码块，可在支持 Mermaid 的 Markdown 预览中打开。
