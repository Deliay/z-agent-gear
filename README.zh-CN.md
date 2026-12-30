<div align="center">
  <img src="apps/agent-web/public/pwa/icon-512.png" alt="ZeroAsh's Agent Gear Logo" width="88" height="88" />
  <h1>ZeroAsh's Agent Gear</h1>
  <p>
    <strong>一站式、多端协同的 AI 编程 Agent 编排与工作台平台</strong>
  </p>
  <p>
    在一个工作台中统一管理本地开发机、远程 SSH 主机与 Kubernetes 云容器——原生支持 ACP 与 TUI 双轨 Agent、可视化 DAG 工作流、多 Agent 工作群组、常驻 Bot 与 IM 双向交互。
  </p>

  <p>
    <a href="https://dev.fffdan.com"><img src="https://img.shields.io/badge/%E5%AE%98%E7%BD%91-dev.fffdan.com-006ead" alt="官网: dev.fffdan.com" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue.svg" alt="License: AGPL-3.0" /></a>
    <a href="https://www.npmjs.com/package/agent-gear"><img src="https://img.shields.io/npm/v/agent-gear?label=agent-gear&color=863bff" alt="npm version" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D24.0.0-339933?logo=node.js&logoColor=white" alt="Node.js 24+" />
    <img src="https://img.shields.io/badge/pnpm-12-F69220?logo=pnpm&logoColor=white" alt="pnpm 12" />
    <img src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
    <img src="https://img.shields.io/badge/protocol-ACP%20%7C%20MCP-006ead" alt="ACP & MCP" />
  </p>

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
  </p>

  <p>
    <a href="https://dev.fffdan.com"><strong>官方网站</strong></a> ·
    <a href="#核心能力">核心能力</a> ·
    <a href="#系统架构">系统架构</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#接入控制器agent-gear-cli">接入控制器</a> ·
    <a href="#开发与测试">开发与测试</a> ·
    <a href="#许可证">许可证</a>
  </p>
</div>

---

## 项目简介

现代 AI 辅助研发横跨本地笔记本、远程开发机与弹性云端环境。**ZeroAsh's Agent Gear（ZAG）** 将这些算力与 Agent 收敛至统一、可自托管的控制平面，让你随时通过浏览器、移动端或即时通讯软件指挥、监督和自动化你的编程 Agent。

无论你是想在带实时应用预览与 Git 检查点的会话中精细引导单个 Agent，还是在隔离的 Git Worktree 上编排多 Agent 工作群组，抑或通过定时/Webhook 触发带人工 IM 审批门禁的 DAG 工作流，Agent Gear 都提供了开箱即用的运行时、协议桥接与工作台界面。

## 核心能力

### 多端算力与云容器执行
- **本地与远程控制器（`agent-gear`）**：面向 Linux（`systemd`）、macOS（`LaunchAgent`）与 Windows（计划任务）的轻量级 Node.js 守护进程，内置 **SSH 远程一键引导**，接入密钥不落命令行参数与历史记录。
- **Kubernetes 云容器（`cloud-controller`）**：按需拉起云端工作容器，支持持久化云存储（归档 / 复原 / Fork）、休眠按需唤醒、cgroup v2 进程域隔离与可插拔 **Harness** 工作负载。

### 统一 Agent 工作台（`agent-web`）
- **ACP 与原生 TUI 双轨会话**：完整支持 [Agent Client Protocol（ACP）](https://agentclientprotocol.com/)（协议原生子会话树、实时流式输出、待发队列与运行中纠偏、会话分叉、跨 Harness 便携接力），同时支持空闲会话**临时切入原生 TUI** 以及零代码配置的 **`PTY_CLI` 通用终端 Harness**。
- **实时应用预览与可视化元素拾取（Design Mode Lite）**：会话内分屏预览，支持 Dev Server 并发代理、WebSocket/HMR 透传、零重载悬停拾取 DOM 元素与局部截图，以及 Monaco 代码 / Markdown / HTML 精准内联批注。
- **一体化 Git 与 GitHub 交付闭环**：轮次级自动 Git 检查点与一键回滚、全量 Diff 审阅、AI 生成提交说明、推送与 PR 创建，以及应用内 **GitHub Issue / PR 面板**，一键将失败 CI 日志与未解决 Review 评论回传至当前会话。
- **多窗格工作台与 Needs You 收件箱**：拖拽自由分屏、全局 `Cmd/Ctrl+K` 快速跳转、内嵌交互式 Web PTY 终端、中英文语音输入，以及聚合权限审批、问询、Review、工作流人类节点与工作群组停滞提醒的 **`/needs-you`** 统一收件箱。

### 编排与自动化
- **可视化 DAG 工作流**：**模板 → 配置 → 实例**三段式引擎，支持 AI 节点、人类审批节点、返工循环、单控制器最大并发限制与 FIFO 排队调度、执行代次（`executionEpoch`）容错，以及工作流级 **`ResourceScope`** 资源整体回收。
- **多 Agent 工作群组（Workgroup）**：基于角色的群组协作编排，支持 `@人类` 参与、组共享或每成员独立 Git Worktree、排队/紧急打断分级投递、运行期切换模型与停滞自动催促。
- **定时 Cron 与通用 Webhook 触发器**：支持标准 5 段 Cron（含 IANA 时区）与 HMAC-SHA256 / Bearer 验签入站 Webhook（内置 GitLab / Linear / Jira / 监控告警预设），可触发工作流、会话、工作群组或 Bot。

### 常驻 Bot 与 IM 双向交互
- **工作区 Bot 与项目 Bot**：提供服务端托管工具循环运行时、可版本回滚的分层长期记忆（含项目仓库 `.zag/bots/` 知识库装配），以及按用户严格隔离的个人会话。
- **多平台 IM 双向闭环**：原生接入 **Slack**、**飞书**、**QQ 官方机器人**、**个人微信（iLink）** 与 **企业微信**，可直接在 IM 中与 Bot 对话，并通过卡片或短码完成 Agent 交互与工作流人类节点的远程审批；同时支持 Web Push 与 Webhook 通知。

### 平台治理与扩展能力（`admin-web` / `admin-api`）
- **多租户控制平面**：租户与工作区隔离、OAuth / OIDC 登录，以及通过个人访问令牌（PAT）向外部客户端开放平台 **MCP** 控制面能力。
- **统一模型网关与计费计量**：集中管理 LLM 供应商与模型下发、会话级安全凭据、用量计量与基于 RabbitMQ 的计费事件骨干。
- **密钥保险库、自定义 MCP 与知识库**：加密 Valut、自定义 MCP/工具注册表、平台 + 仓库内建知识库，以及开箱即用的 **OpenTelemetry** 链路追踪与指标监控。

## 系统架构

```mermaid
flowchart TB
    subgraph Clients["客户端与外部渠道"]
        Web["agent-web<br/>(前台工作台)"]
        AdminWeb["admin-web<br/>(管理后台)"]
        IM["IM 与外部集成<br/>(Slack / 飞书 / 企微 /<br/>Webhooks / MCP)"]
    end

    subgraph ControlPlane["控制平面"]
        AgentAPI["agent-api<br/>(GraphQL + SSE + MCP)"]
        AdminAPI["admin-api<br/>(GraphQL)"]
        ControllerAPI["controller-api<br/>(Socket.IO 网关)"]
        CloudCtrl["cloud-controller<br/>(K8s 编排器)"]
    end

    subgraph Infra["数据与消息基础设施"]
        Mongo[(MongoDB)]
        Redis[(Redis)]
        Rabbit[(RabbitMQ)]
    end

    subgraph Execution["执行平面"]
        Local["agent-gear 守护进程<br/>(Linux / macOS / Windows)"]
        K8s["K8s 云端工作容器<br/>(ACP / TUI / PTY / Worktree)"]
    end

    Web -->|GraphQL / SSE / WS| AgentAPI
    AdminWeb -->|GraphQL| AdminAPI
    IM -->|Webhooks / IM / MCP| AgentAPI

    AgentAPI <--> ControllerAPI
    AgentAPI <--> CloudCtrl
    AdminAPI <--> CloudCtrl

    AgentAPI --> Mongo & Redis
    AdminAPI --> Mongo & Redis & Rabbit
    ControllerAPI --> Mongo & Redis
    CloudCtrl --> Mongo & Rabbit

    ControllerAPI <-->|Socket.IO| Local
    ControllerAPI <-->|Socket.IO| K8s
    CloudCtrl <-->|K8s API & /worker WS| K8s
```

### 仓库结构

```text
z-agent-gear/
├── apps/
│   ├── agent-web/           # React 19 + TypeScript + Vite 前台工作台
│   └── admin-web/           # React 19 + TypeScript + Vite 管理后台
├── servers/
│   ├── agent-api/           # Express 5 + GraphQL Yoga + Mongoose 核心业务后端
│   ├── admin-api/           # Express 5 + GraphQL Yoga 管理与计费后端
│   ├── controller-api/      # Express 5 + Socket.IO 控制器与会话网关
│   └── cloud-controller/    # Express 5 + Socket.IO + Kubernetes 云容器控制器
├── packages/
│   ├── agent-controller/    # `agent-gear` CLI 守护进程与 ACP/PTY 运行时桥接
│   └── observability/       # 共享 OpenTelemetry 与 Pino 日志观测模块
├── deploy/
│   ├── images/worker/       # 默认云端工作容器镜像
│   ├── images/archiver/     # 云存储归档器镜像
│   └── k8s/                 # Kubernetes 部署清单（cloud-controller、OTel Collector）
├── aspire/
│   ├── AgentGear.AppHost/   # .NET Aspire 服务编排入口
│   └── manifest/            # 自动生成的 Docker Compose 部署产物
├── contracts/               # GraphQL、WebSocket、CLI、Webhook 与可观测性契约
├── docs/
│   ├── knowledges/domain/   # 领域模型知识库（15 个限界上下文）
│   ├── engineering/         # 工程规范、设计文档与测试体系
│   └── product/             # 产品需求文档（PRD）
└── tests/                   # API 集成测试与 E2E 测试套件
```

## 技术栈

| 分层 | 技术选型 |
| --- | --- |
| **前端** | React 19、TypeScript、Vite 8、Tailwind CSS v4、Apollo Client v4、React Router v7、Monaco Editor、xterm.js、React Flow（`@xyflow/react`）、shadcn / Base UI |
| **后端** | Node.js 24+、TypeScript（strict ESM）、Express 5、GraphQL Yoga、Socket.IO、Mongoose、`@agentclientprotocol/sdk`、`@modelcontextprotocol/sdk` |
| **CLI / 运行时** | `agent-gear`（`commander`、`node-pty`、`socket.io-client`、`smol-toml`），Node.js >= 20 |
| **数据与消息** | MongoDB 7、Redis 8、RabbitMQ 3 |
| **编排与云原生** | .NET Aspire 13（.NET 10）、Docker Compose、Kubernetes（`@kubernetes/client-node`） |
| **观测与测试** | OpenTelemetry（OTLP）、Pino、Vitest、Playwright、Testing Library |

## 快速开始

### 前置条件

- **Node.js 24+** 用于前后端服务开发（独立安装的 `agent-gear` CLI 支持 **Node.js >= 20**）
- **pnpm 12**（`pnpm@12.16.1`）—— 首次使用请运行 `corepack enable` 或 `npm install -g pnpm@12.16.1`
- **Docker**（或 Podman），用于运行 MongoDB、Redis 与 RabbitMQ 容器
- **.NET 10 SDK 与 Aspire CLI**（推荐的本地编排方式）

### 方式一：.NET Aspire 一键启动（本地开发推荐）

Aspire 会统一拉起全部业务服务（`agent-api`、`admin-api`、`controller-api`、`cloud-controller`、`agent-web`、`admin-web`）以及 MongoDB、Redis、RabbitMQ 和内置 OpenTelemetry 观测面板：

```bash
git clone https://github.com/Deliay/z-agent-gear.git
cd z-agent-gear

# 启动全部服务与基础设施容器
aspire start

# 查看各服务运行状态与访问地址
aspire describe

# 停止全部服务
aspire stop
```

> [!IMPORTANT]
> **安全说明与管理员初始密码**：`admin-jwt-secret`、`internal-api-token`、`admin-initial-password` 等敏感参数**不会提交任何默认明文到仓库中**。Aspire 每次启动都会随机生成密钥，管理员初始密码会在 `admin-api` 首次种子初始化时一次性打印到启动日志。
>
> 如需固定值（例如本地联调或自动化测试），可通过环境变量注入：
> ```bash
> Parameters__admin-initial-password=<password> \
> Parameters__internal-api-token=<token> \
> Parameters__admin-jwt-secret=<secret> \
> aspire start
> ```

> [!CAUTION]
> 一次性管理员初始密码会以明文输出至 stdout：**请勿**让日志采集或聚合系统收集、索引或长期保留 `admin-api` 的启动日志。建议直连终端查看或做好脱敏，并在首次登录后立即修改密码。

### 方式二：Docker Compose 部署

可通过 Aspire AppHost 一键生成 Docker Compose 部署文件：

```bash
aspire publish -o aspire/manifest
rm -f aspire/manifest/*.Dockerfile

# 编辑 aspire/manifest/.env，填入镜像地址与运行参数
# （含 cloud-controller 所需的 ADMIN_API_URL / INTERNAL_API_TOKEN / WORKER_IMAGE / PUBLIC_WS_ENDPOINT）

docker compose -f aspire/manifest/docker-compose.yaml up -d

# 停止并清理
docker compose -f aspire/manifest/docker-compose.yaml down
```

Kubernetes 云端工作容器集群部署清单见 [`deploy/k8s/cloud-controller.yaml`](deploy/k8s/cloud-controller.yaml)。

### 方式三：手动本地启动

确保本地已启动 MongoDB、Redis 与（可选）RabbitMQ，然后分别安装依赖并启动服务：

```bash
# 安装依赖（统一使用 pnpm 12）
for dir in servers/agent-api servers/admin-api servers/controller-api servers/cloud-controller apps/agent-web apps/admin-web; do
  (cd "$dir" && pnpm install)
done

# 在各自终端启动服务
cd servers/agent-api && pnpm run dev
cd servers/admin-api && pnpm run dev
cd servers/controller-api && pnpm run dev
cd servers/cloud-controller && pnpm run dev
cd apps/agent-web && pnpm run dev
cd apps/admin-web && pnpm run dev
```

> [!NOTE]
> 在 Vite 开发模式（直接执行 `pnpm run dev` 且未设置 `VITE_API_URL` / `VITE_CONTROLLER_API_URL`）下，`agent-web` 会跳过线上入口探测，默认直连本地 `agent-api`（`http://localhost:4000`）与 `controller-api`（`http://localhost:4001`）。如需指向其他环境，显式配置上述环境变量即可覆盖。

## 接入控制器（`agent-gear` CLI）

在 `agent-web` 界面生成控制器密钥后，一条命令即可将本机或任意远端 SSH 主机接入平台。

### 本机一键安装守护进程

```bash
# 推荐通过 stdin 传入 Key，避免进入 shell 历史或进程命令行参数
npx -y agent-gear@latest service install --server <controller-api-url> --key-stdin --name my-workstation
```

该命令幂等执行，会自动注册原生用户级守护进程（Linux `systemd` / macOS `LaunchAgent` / Windows 计划任务）、以严格权限写入 `~/.zag/config.toml` 并校验在线状态。

### SSH 远程一键引导

```bash
agent-gear ssh-bootstrap user@dev-box --server <controller-api-url> --key-stdin --name dev-box
# 可选参数：--port 2222 --identity ~/.ssh/id_ed25519 --install-node
```

### 常用守护管理命令

```bash
agent-gear service status      # 查看守护状态、PID 与最近连接
agent-gear service logs -f     # 实时跟踪轮转日志
agent-gear service uninstall   # 停止进程树并注销守护（保留 config.toml）
```

完整 CLI 文档与故障排查请参见 [`packages/agent-controller/README.md`](packages/agent-controller/README.md)。

## 开发与测试

本项目遵循**契约先行（Contract-First）**与 **TDD（红-绿-重构）**开发流程：

1. **契约先行**：涉及接口、WebSocket、CLI 或 Webhook 变更时，先更新 [`contracts/`](contracts/) 中的契约文件再编写实现。
2. **领域模型同步**：产品与技术方案变更需同步更新 [`docs/knowledges/domain/`](docs/knowledges/domain/00-领域模型库-索引.md) 中的 15 个限界上下文领域文档。
3. **本地验证**：
   ```bash
   # 在对应 package / server / app 目录下执行
   pnpm run build    # TypeScript 编译与生产构建
   pnpm run lint     # ESLint 检查
   pnpm test         # Vitest 单元测试与组件测试
   ```
   完整的 API 集成测试与 Playwright E2E 测试位于 `tests/api/` 与 `tests/e2e/`。

### 相关文档

- [官方网站](https://dev.fffdan.com) — 在线平台与产品主页
- [领域模型知识库索引](docs/knowledges/domain/00-领域模型库-索引.md) — 限界上下文、聚合实体与状态机
- [API 与协议契约目录](contracts/) — GraphQL Schema、WebSocket 协议、CLI 与 Webhook 规范
- [控制器 CLI 使用指南](packages/agent-controller/README.md) — 守护进程安装、SSH 远程引导与排错
- [更新日志](CHANGELOG.md) — 版本发布历史与特性演进

## 许可证

Copyright (C) 2026 Zero Ash.

本项目采用 **[GNU Affero General Public License v3.0](LICENSE)**（SPDX：`AGPL-3.0-only`）授权。

你可以在遵守 AGPL-3.0 条款的前提下自由使用、修改和分发本项目。若将修改后的版本分发，或作为网络服务提供给第三方使用，必须以同一许可证公开完整的对应源代码。如需闭源商用，需另行获得作者授权。
