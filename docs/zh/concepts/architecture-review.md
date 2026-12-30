[中文文档](../README.md) · [架构概览](architecture.md) · [代码关系图（UML）](code-uml.md)

# DramaClaw CE 架构评审与优化顺序

社区版继续使用单机进程、SQLite 和现有端口。下表记录从 `176ccd3c` 到本次改动的行为差异。前三项保护用户数据，后三项处理页面状态和并发读写。复现使用本地临时项目、独立连接和模拟模型，未访问真实供应商。

| 场景 | 原有行为 | 本次改动与回归测试 |
|---|---|---|
| 1. 重写分镜 | 删除和插入分别提交，第二条写入失败后旧稿也消失 | [一次事务替换](../../../src/novelvideo/sqlite_store.py)，[失败或取消时其他连接仍读到旧稿](../../../tests/test_script_persistence_atomic.py) |
| 2. 取消后立即重试 | 旧回调改回进度，清理过期项可能删掉新任务 | [按运行 ID 校验并写入](../../../src/novelvideo/task_state.py)，[强制交错两次运行](../../../tests/test_task_state_atomic.py) |
| 3. 生成期间手工编辑 | 生成结果覆盖手工提示词，已删除分镜仍可能报成功 | [提示词服务](../../../src/novelvideo/services/beat_video_prompt.py)做带版本条件的更新，[排队期间编辑](../../../tests/test_task_script_runner_store_lifecycle.py)和 [Seedance 面板冲突](../../../tests/test_api_seedance2_prompt_route.py)均保留用户输入 |
| 4. 获取列表与订阅之间任务结束 | 页面可能一直显示运行中 | [任务中心](../../../frontend/src/task-center/provider.tsx)在首次连接和重连的第一条心跳后补拉，[覆盖丢失更新、删除、慢请求和切换项目](../../../frontend/src/__tests__/task-center/provider.test.tsx) |
| 5. SQLite 写锁或历史扫描阻塞其他请求 | 写锁持有 150 ms，10 ms 定时器实测延迟到 154～204 ms 才触发 | [队列写入](../../../tests/ports/test_tasks.py)与[画布文件操作](../../../tests/test_freezone_canvas_route_to_thread.py)移到工作线程，调度仍在原事件循环 |
| 6. 重复读取与连接释放 | 无变化任务也加载日志和结果，部分提前返回依赖析构回收连接 | [按变化读取](../../../tests/test_tasks_stream_list.py)，[统一存储作用域](../../../src/novelvideo/api/deps.py)，[覆盖异常与取消](../../../tests/test_api_store_scope_lifecycle.py) |

## 1　整集保存的事务边界

[CogneeStore](../../../src/novelvideo/cognee/store.py) 先校验和构造分镜，再调用 `SQLiteStore.replace_visual_beats()`。该函数使用独立连接，在一个短事务内删除、写入并提交。生成重写替换整集，手工保存保留未提交的手工分镜及留用行的 Seedance 配置。不同集相互独立。

隔离实验在第二条新分镜上触发 SQLite 错误。旧版回滚后旧分镜从 2 条变为 0 条，改动后独立连接仍读到原来的 2 条。事务只覆盖数据库。[剧本入口](../../../src/novelvideo/api/routes/scripts.py)不再提前清理展示草图，[执行器](../../../src/novelvideo/task_backend/runners/script.py)在生成成功后清理。拒绝入队和重复提交保留原展示，见[路由测试](../../../tests/test_api_scripts.py)。

## 2　区分任务位置与一次运行

`task_key` 标识业务位置，`task_id` 标识一次运行。项目执行器携带本次运行 ID，状态管理器在同一个写事务读取、核对、合并和写回。旧回调不能复活已删除的运行，也不能覆盖重试结果。终态通常保持不变，明确完成结算对账的同一次运行可从待结算失败状态恢复，见[回执测试](../../../tests/test_workflow_recovery_receipts.py)。

过期清理同时核对项目、键、运行 ID 和观察到的到期时间。排队取消写入绝对 UTC 到期时间。旧接口仍允许无运行 ID、无上下文的调用补建任务，仅凭业务键无法判断这类调用的新旧。新执行路径应传递运行 ID。

## 3　提示词写回与数据库升级

项目库首次初始化时从版本 6 升至 7。给 `beats` 增加内部字段 `write_version`，回填存量记录，并由 SQLite 触发器在插入和更新时刷新。不会把该字段加入剧本 API 响应。同秒编辑、删除后同号重建也可区分。

入队前校验权限和素材，随任务传递目标分镜版本。执行时重新读取一次剧本和分镜版本，写回时用一条条件更新检查版本和受影响行数。同步接口遇到版本冲突返回 HTTP 409，后台任务报告失败。冲突时保留当前内容，未保存的生成文本不会自动合并。旧任务没有提交时版本，只能保护执行器读取之后的编辑。当前校验范围是目标分镜，不覆盖相邻分镜和外部素材文件。

## 4　快照、事件和画布等待者

[项目 SSE](../../../src/novelvideo/api/routes/tasks.py) 建立比较基准后发送心跳。隔离实验让任务在首次 GET 和订阅之间从 `running` 变为 `completed`。此时服务端只有心跳，第二次 GET 能读到完成状态。客户端合并这次请求期间收到的更新和删除，避免较慢的响应覆盖新事件。对账失败后在后续心跳重试。

[项目轮询](../../../frontend/src/api/tasks.ts)供任务中心和画布共用。存在画布等待者时，每轮结束后约 4 秒再请求。仅任务中心降级时约 5 秒。单任务订阅与项目订阅仍服务于不同调用方。见 [UML 图 11](code-uml.md#11-进度与取消) 和 [图 13](code-uml.md#13-画布图片生成)。

## 5　主事件循环与并发

[本地任务后端](../../../src/novelvideo/ports/local/tasks.py)在工作线程执行预订、标记入队和取消写入。先持久化入队状态，再提交给原事件循环管理的通道。签名、等待数据库期间发生取消时，只清理该次运行。画布历史扫描和文件变更复用现有工作线程，保留互斥、版本检查、备份与原子替换。

在同样的 150 ms 写锁实验中，两轮各测三次，10 ms 定时器都在 11.0～13.2 ms 触发。提交请求本身仍需等待 SQLite 写锁。实验只测同一事件循环上其他工作被推迟多久。

## 6　按需读写和资源释放

对 `api/routes` 中具有常见 HTTP 装饰器的顶层异步路由做同口径 AST 扫描。直接调用 SQLite 或 Cognee 工厂的函数从 54 个降到 8 个，其中未发现关闭或作用域调用的从 46 个降到 0 个。该计数只能筛查直接调用，不能推算实际泄漏数量。另在剧本路由缺少身份计划的提前返回场景中，未显式关闭连接的警告从 1 次降到 0 次。

- SSE 先比较任务键、ID、状态、进度、更新时间和过期信息，再在同一读快照内批量加载变化任务。HTTP 列表仍返回完整快照。孤儿任务回收独立执行。
- [生成路由](../../../src/novelvideo/api/routes/generation.py)与角色、分集、道具、剧本、旁白等入口复用存储作用域。纯分镜和部分素材查询跳过整图预加载，配色来自同一次读取的分集对象。需要全局资产信息的路径保留预加载。见[生成路由释放测试](../../../tests/test_api_generation_store_lifecycle.py)。
- [画布存储](../../../src/novelvideo/freezone/canvas_store.py)用同一份 UTF-8 字节检查大小和写入文件。保留落盘前的锁检查和文件替换。

本机使用 Python 3.12.13 和 SQLite 3.53.1，创建 200 个无变化任务，每个任务带 20 条日志。每轮各测 21 次，取单次处理中位耗时。

| 读取与比较方式 | 第一轮 | 第二轮 |
|---|---:|---:|
| 读取完整记录，生成响应后比较 | 11.04 ms | 7.51 ms |
| 先比较轻量字段，按变化读取 | 3.15 ms | 2.37 ms |

完整列表未压缩约 352 KB，无变化的 SSE 不传输这份列表。另一组 200 集的项目在关闭图加载后仍可读到相同剧本与配色。这些结果用于验证改动方向，不能推算线上吞吐量。

## 合并的重复实现

| 范围 | 处理方式 | 保留的边界 |
|---|---|---|
| [Freezone 路由](../../../src/novelvideo/api/routes/freezone.py) | 移除无调用的旧任务启动函数，走项目任务后端 | 入口授权、用量、执行上下文和结果恢复 |
| [剧本工厂](../../../src/novelvideo/workflows/script_writing.py) | 删除只转发调用的子类，委托逐行工作流工厂 | 保留旧导入名和参数，反射读到实际类名 |
| [语音生成](../../../src/novelvideo/generators/tts_generator.py) | 复用批量生成与音频时长读取 | 各供应商自行处理生成参数与返回值 |
| [媒体预览](../../../src/novelvideo/api/routes/files.py) | 两个入口复用项目解析、缩略图和文件响应 | API 和静态预览 URL 都保留 |
| [剧本与素材缓存](../../../src/novelvideo/cognee/store.py) | CogneeStore 委托 SQLiteStore 持有已加载实体 | 仍保留图谱业务操作及兼容入口 |

## 任务订阅清理与后续核对（[#6](https://github.com/LukeJiaoR/dramaclaw-selfhost/issues/6)）

前端和共享工具分别调用 HTTP 接口。核对命名导入、再导出、动态加载、脚本和测试替身后，移除了私有前端包里无人调用的单条任务查询封装。[共享 MCP](../../../.hermes/plugins/dramaclaw/__init__.py) 的 `dramaclaw_get_task` 仍直接调用 `GET /api/v1/projects/{project}/tasks/{task_type}/{episode}`，因此保留[服务端路由](../../../src/novelvideo/api/routes/tasks.py)和[契约测试](../../../tests/contract/test_m07_tasks.py)。

本批合并了任务面板的筛选与计数、剧集控制器的终态处理和画布的 3D 结果解析。项目订阅负责同步整个列表，单任务订阅仍提供按分镜和作用域选择的日志、结果与取消操作。画布刷新后根据持久化的任务键继续等待。具体时序见 [图 11](code-uml.md#11-进度与取消) 和 [图 13](code-uml.md#13-画布图片生成)。

下面每行都可以单独验证和提交。

| 后续候选 | 调用证据 | 风险与验证 |
|---|---|---|
| 合并任务列表的请求构造 | [任务中心](../../../frontend/src/task-center/provider.tsx)、[剧集查询](../../../frontend/src/lib/queries/tasks.ts)和[画布等待者](../../../frontend/src/api/tasks.ts)都读项目任务列表 | 三处的取消信号、缓存策略和返回结构有差异。保留切换项目时的请求取消，验证慢快照、重连期间的删除和无任务中心时的轮询。 |
| 核对剧集规划的两处订阅 | [剧集页](../../../frontend/src/routes/_app/projects.$project/episodes.tsx)的角色和规划任务仍用 [useStageTask](../../../frontend/src/hooks/use-stage-task.ts)，部分调用位于控制器提供者之外。导入页和角色页还直接使用单任务流 | 迁移前验证订阅者卸载后能交接、旧调用未提供运行 ID 时仍能恢复。区分页面的业务提示与通用完成提醒，覆盖两个事件流的不同到达顺序。 |
| 合并画布恢复时的列表预查 | [Canvas](../../../frontend/src/features/canvas/Canvas.tsx) 逐节点调用 [resumeNodeGeneration](../../../frontend/src/features/canvas/application/resumeGeneration.ts)，确认任务是否消失后才进入共享等待 | 多节点可共享同一项目同一轮读取。请求失败不能算作任务缺失，仍需验证连续三次缺失、节点被替换、跨项目同键和超时后再恢复。 |
| 核对共享技能的历史查询地址 | [读取结果脚本](../../../.hermes/skills/sketch-correction-worker/scripts/read_task_result.py)调用 [API 适配器](../../../.hermes/skills/sketch-correction-worker/scripts/_api_runtime.py)，后者拼接 `/tasks/{type}/{project}/{episode}`。[当前项目路由测试](../../../tests/test_project_task_routes.py)要求旧地址返回 404 | 先确认脚本实际连接的服务和项目名到 ID 的映射，再用独立契约测试覆盖作用域、分镜和权限。保留现有共享资源及运行时隔离。 |

### 单独跟踪 Vite 开发服务的旧模块

首页和配置接口返回 200 时，浏览器仍可能因缺少命名导出而无法挂载 React。用同一次加载中的 `task-center/provider.tsx` 和 `api/tasks.ts` 响应核对 `attachTaskCenter`，同时记录磁盘源码、控制台错误和项目管理中心的渲染状态。开发服务的诊断提示应覆盖首次挂载失败，避免自动刷新丢失未保存的编辑。[构建时生成的版本文件](../../../frontend/vite.config.ts)无法单独证明开发服务返回了同一版模块。
