<!-- lang-switch -->
[English](../../en/getting-started/quickstart.md) · **简体中文**

# 快速开始

> 本地跑起 DramaClaw,产出第一个结果。

自托管源码版默认启动 `api` 和 `web`，任务在本机运行。设置中的「内置直连」可以直接连接模型服务，Provider Hub 和 New API 均为可选项。

## 前置

- Docker(Desktop 或 Engine),支持 `docker compose`。
- 模型服务地址、模型名称和服务所需的密钥。

## 方式 A：使用 v2.2.0 官方镜像（免构建）

```bash
git clone https://github.com/dramaclaw/dramaclaw.git
cd dramaclaw
cp .env.example .env
```

编辑 `.env`：将 `PROMPT_EXPORT_PASSWORD` 改成非默认值，并添加或更新：

```dotenv
DRAMACLAW_VERSION=2.2.0
DRAMACLAW_GATEWAY_VERSION=v1.0.0-rc.24-dramaclaw.5
```

发布版 Compose 默认使用镜像内置的凭据保护版 Codex 0.162.0 虾导。
如果终端环境或 `.env` 已指定其他后端，请改为 `DRAMACLAW_CHAT_BACKEND=codex`。
当前源码版在网页的模型配置中选择 Agent 模型。

```bash
docker compose -f docker-compose.release.yml config --images
docker compose -f docker-compose.release.yml pull
docker compose -f docker-compose.release.yml up -d
docker compose -f docker-compose.release.yml ps
```

这两个版本也是 Compose 的默认值；显式指定版本可以明确每次升级的目标。
此方式不需要克隆网关源码，也不需要加 `--build`。

## 方式 B：用 Docker 构建本地源码

```bash
# 1. 获取源码
git clone https://github.com/dramaclaw/dramaclaw.git
cd dramaclaw

# 2. 准备配置
cp .env.example .env
#    打开 .env,至少把 PROMPT_EXPORT_PASSWORD 改成非默认值。
#    模型渠道和 key 在下一步通过网页配置，不写入 .env。

# 3. 启动 api 和 web
docker compose up -d --build

# 4. 确认已起
docker compose ps   # api, web
```

源码版 Compose 默认使用 Codex。构建使用本地 checkout 的代码，
不是 `DRAMACLAW_VERSION` 指定的发布镜像。修改代码后要重新构建，不是热更新：

```bash
docker compose up -d --build api web
# 只修改网关时：docker compose up -d --build newapi
```

需要在宿主机使用 Python/Vite 开发和前端热更新时，见[安装指南](installation.md)。

## 配置内置直连

1. 打开 **`http://localhost:8080`**，在右上角头像菜单进入 **功能设置 → 模型配置**。
2. 在 **模型服务** 填写服务名称、协议、地址和所需的密钥。
3. 在 **默认模型** 为 Agent 对话等用途选好服务和模型，保存更改。详见[配置模型](configuring-models.md)。

以上步骤适用于当前源码版。旧版发布镜像请参阅配置指南底部的旧版说明。

> CE 默认免登录、单本地用户(`ST_EDITION=ce`,compose 已强制)。REST API 在 `http://localhost:8780`(浏览器只与 `web` 通信,它再反代到 `api`)。

## 下一步

- 完整部署/升级/备份:[自托管手册](../guides/self-hosting.md)
- 接入自己的模型:[配置模型供应商](configuring-models.md)
