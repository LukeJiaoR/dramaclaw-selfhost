<!-- lang-switch -->
[English](../../en/getting-started/installation.md) · **简体中文**

# 安装指南

> 在 macOS / Windows / Linux 上装好 DramaClaw CE 的运行环境。只想最快跑起来,直接看 [快速开始](quickstart.md);本篇覆盖各平台前置与本地开发两种装法。

自托管源码版默认启动 `api` 和 `web`，任务在本机运行。设置中的「内置直连」可以直接连接模型服务，Provider Hub 和 New API 均为可选项。

## 两种装法选一

| 方式 | 适合 | 前置 |
|---|---|---|
| **Docker(推荐)** | 部署、试用、生产自托管 | 只需 Docker;ffmpeg 等都在镜像里 |
| **本地开发(uv)** | 改代码、调试 | Python 3.11–3.12、uv、Node.js 22.13+、pnpm、curl |

> ffmpeg/ffprobe 是**系统依赖**,CE 不分发其二进制(原因见 [ADR-0002](../../adr/0002-ffmpeg-system-dependency.md))。Docker 镜像已自带;本地开发需自己装,见 [ffmpeg 指南](../guides/ffmpeg.md)。

---

## A. Docker(推荐)

前置:Docker + `docker compose`。

| 平台 | 安装 |
|---|---|
| **macOS** | [Docker Desktop](https://www.docker.com/products/docker-desktop/)(Apple Silicon 与 Intel 均可) |
| **Windows** | Docker Desktop,启用 **WSL2** 后端(Settings → General → Use WSL2) |
| **Linux** | Docker Engine + `docker-compose-plugin`(各发行版包管理器) —— Docker Compose **≥ 2.24**(`docker compose version` 确认;compose 文件用了 `env_file` 长语法) |

装好后，选择**官方镜像**或**源码构建**。使用 v2.2.0 官方镜像不需要克隆网关源码；
按[快速开始的方式 A](quickstart.md)指定 `DRAMACLAW_VERSION=2.2.0`
和 `DRAMACLAW_GATEWAY_VERSION=v1.0.0-rc.24-dramaclaw.5`。

需要构建本地代码时：

```bash
git clone https://github.com/dramaclaw/dramaclaw.git
cd dramaclaw
cp .env.example .env        # 至少把 PROMPT_EXPORT_PASSWORD 改成非默认值
docker compose up -d --build
```

源码 Docker 不是热更新。修改代码后用 `docker compose up -d --build api web`
重新构建；只改网关时重建 `newapi`。

启动后打开 **`http://localhost:8080`**，REST API 位于 `http://localhost:8780`。按[快速开始](quickstart.md)配置模型。起停和备份见[自托管手册](../guides/self-hosting.md)。

> Windows 用户在 **WSL2 终端**里 clone 与运行(放到 Linux 文件系统下,别放 `/mnt/c/...`),避免卷挂载性能与换行问题。

---

## B. 本地开发(uv + Python 3.11–3.12)

### 1. 装前置

- **uv 和 Python 3.11 或 3.12**。安装 uv 后可用 `uv python install 3.12` 准备 Python。
- **Node.js 22.13 或更新版本**。CI 使用 Node 22。运行 `corepack enable`，或安装 `frontend/package.json` 中 `packageManager` 指定的 pnpm 版本。
- **curl**，以及 macOS 上的 `shasum` 或 Linux 上的 `sha256sum`。处理音视频还需要 `ffmpeg` 和 `ffprobe`。

macOS 和 Linux 可直接运行。Windows 用户在 WSL2 中按 Linux 步骤操作，也可以使用 Docker。

虾导使用 Codex。`scripts/start-ce.sh` 会根据宿主机平台，自动下载公开的
**DramaClaw 凭据保护版 Codex 0.164.0**，支持 macOS Apple Silicon/Intel 和
Linux x64/ARM64。首次下载约 250–310 MB。
脚本先核对固定的 SHA256，再检查版本；文件缓存到 `runtime/codex/bin/`，后续启动
校验通过便直接复用，也遵循 `NOVELVIDEO_RUNTIME_DIR` / `NOVELVIDEO_DATA_ROOT` 自定义目录。

### 2. 装依赖并启动

```bash
./scripts/start-ce.sh
```

在仓库根目录运行。首次从 `.env.example` 创建 `.env`，每次按 `uv.lock` 和
`frontend/pnpm-lock.yaml` 同步依赖，并构建服务端画布包。看到 `Ready` 后打开
`http://127.0.0.1:5173`。Vite 支持界面热更新，并将 API 请求代理到
`http://127.0.0.1:8780`。按 Ctrl+C 停止两个进程。

在网页设置中配置模型渠道和 Key。使用提示词导出前，请在 `.env` 中设置
`PROMPT_EXPORT_PASSWORD`。启动器读取根目录的 `.env`，同名终端变量优先。
旧配置可将 `DRAMACLAW_CHAT_BACKEND` 改为 `codex`，或在启动命令前加
`DRAMACLAW_CHAT_BACKEND=codex` 临时覆盖。

重复启动会显示已有实例的地址和数据目录。运行 `./scripts/start-ce.sh --status` 查看状态，
用 `./scripts/start-ce.sh --stop` 停止这套前后端。端口被其他程序占用时会报错，请先检查是否已有旧服务。

本机项目和模型设置默认在 `state/local`，生成文件在 `output/local`。已有实例可在私有 `.env`
中将 `DRAMACLAW_LOCAL_CE_ROOT` 设为包含 `state`、`output` 和 `runtime` 的绝对目录。
启动器会核对路径和 `state/local` 中的 `projects.db`、`settings.db`，缺失时停止启动。
固定目录后，该工作区的 Compose 命令会提示使用源码入口。Docker 使用独立数据卷，不会同步本机项目。

如需更改端口，先停止当前实例，再运行以下命令。Vite 会使用同一次启动的 API 地址。

```bash
NOVELVIDEO_API_PORT=8781 SUPERTALE_FE_PORT=5174 ./scripts/start-ce.sh
```

用 `./scripts/start-ce.sh --help` 查看监听地址、端口和 API 就绪超时的配置项。

若已有配套运行时，可在 `.env` 设置 `CODEX_BIN=/absolute/path/to/codex-dramaclaw`。
请使用带 DramaClaw 凭据保护补丁的构建。下载或校验失败会在服务启动前报错。

v2.2.0 Docker 构建已内置凭据保护版 Codex 0.162.0。源码和发布版 Compose 均默认选择 Codex；
如显式设置 `DRAMACLAW_CHAT_BACKEND`，请保持为 `codex`。
上面本地 Python 命令中的 `CODEX_BIN` 是宿主机路径，不是容器内路径。
CE 默认 `ST_EDITION=ce`、免登录单本地用户、任务进程内 inline 执行(无 Ray/Redis/Celery)。

### 3. 验证

```bash
curl -fsS http://127.0.0.1:8780/api/v1/config
curl -fsS http://127.0.0.1:5173/api/v1/config
```

直连和通过 Vite 代理应返回相同的 CE 配置。

### 4. 模型配置

在 **功能设置 → 模型配置 → 模型服务** 添加服务，再到 **默认模型** 选择每个用途的服务和模型。保存后使用内置直连。详见[配置模型](configuring-models.md)和[协议说明](../../../SELFHOST.md)。

---

## 可选:world 特性(3DGS / SHARP 深度)

体素/全景转 3D 等重特性在可选 `world` extra 里,**需 GPU 与额外工具链**,默认不装:

```bash
uv sync --extra world                       # 装 torch / ml-sharp / da2 等
npm install -g @playcanvas/splat-transform  # PLY→SOG 压缩工具
```

Docker:`INSTALL_WORLD=1 docker compose up -d --build`。slim base 为 CPU;GPU 加速需 CUDA base + nvidia runtime。模型权重运行时自动下载,不烤进镜像。

> 不做 3D/体素相关流程可忽略本节,纯文本→成片不需要它。

---

## 下一步

- 跑通第一个结果:[快速开始](quickstart.md)
- 接入自己的模型网关:[配置模型供应商](configuring-models.md)
- 装/校验 ffmpeg:[ffmpeg 指南](../guides/ffmpeg.md)
- 遇到问题:[排错](../guides/troubleshooting.md)
