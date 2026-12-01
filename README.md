# ZeroAsh's Agent Gear

一站式个人多端管理 Agent 解决方案。

## 项目结构

```
z-agent-gear/
├── apps/
│   ├── admin-web/           # React + TypeScript + Vite 管理后台前端
│   └── agent-web/           # React + TypeScript + Vite 前端
├── servers/
│   ├── admin-api/           # Node.js + Express + GraphQL + Mongoose 管理后台后端
│   ├── agent-api/           # Node.js + Express + GraphQL + Mongoose 后端
│   ├── cloud-controller/    # Node.js + Express + Socket.IO + K8s 云端工作容器控制器
│   └── controller-api/      # Node.js + Express + Socket.IO 后端
├── packages/
│   ├── agent-controller/    # Node.js CLI 客户端（agent-gear）
│   └── observability/       # 共享日志与可观测性模块
├── deploy/                  # 部署产物
│   ├── images/archiver/     # 云存储归档器镜像
│   ├── images/worker/       # 默认工作容器镜像（Dockerfile / entrypoint / BUILD.md）
│   └── k8s/                 # cloud-controller K8s 部署 manifest
├── aspire/
│   ├── manifest/            # Docker Compose 部署产物
│   └── AgentGear.AppHost/   # .NET Aspire 服务编排
├── docs/
│   ├── product/             # 产品文档（draft / reviewed / shipping / released）
│   ├── engineering/         # 工程规范、design / prototypes / proposals / plan / acceptance
│   └── knowledges/domain/   # 领域模型知识库（仓库内建知识库）
├── contracts/               # API 契约文件
└── tests/                   # 集成/E2E 测试
```

## 技术栈

| 分类 | 选型 |
|------|------|
| 前端 | React + TypeScript + Vite + Tailwind CSS |
| 后端 | Node.js + Express + GraphQL + Mongoose |
| 数据库 | MongoDB |
| 缓存 | Redis |
| 编排 | .NET Aspire |

## 快速开始

### 启动项目

```bash
# 方式一：Aspire（默认）
aspire start    # 启动全部服务（agent-api + admin-api + controller-api + cloud-controller + agent-web + admin-web + MongoDB + Redis）

# 方式二：Docker Compose
aspire publish -o aspire/manifest    # 生成 docker-compose.yaml
rm -f aspire/manifest/*.Dockerfile   # 清理不需要的 Dockerfile
# 编辑 aspire/manifest/.env，填入各镜像地址与环境参数（含 cloud-controller 的
# ADMIN_API_URL / INTERNAL_API_TOKEN / WORKER_IMAGE / PUBLIC_WS_ENDPOINT）
docker compose -f aspire/manifest/docker-compose.yaml up -d
docker compose -f aspire/manifest/docker-compose.yaml down
```

> 安全（问题 4/47）：`admin-jwt-secret`、`internal-api-token`、`admin-initial-password` 等敏感参数**没有任何提交进仓库的默认值**——
> Aspire 每次启动随机生成；管理员初始密码会在 admin-api 首次种子时一次性打印到启动日志。
> 如需固定值（例如跑测试），通过配置注入：`Parameters__admin-initial-password=... Parameters__internal-api-token=... Parameters__admin-jwt-secret=... aspire start`。
>
> ⚠️ 该一次性初始口令为明文 stdout 输出（建议 J）：日志聚合 / 采集系统**不得**采集、索引或长期保留 admin-api 的启动日志；
> 请将启动日志直连终端或做脱敏处理，并在首次登录后立即改密。

### 手动启动

> 包管理器统一使用 **pnpm 12**（`packageManager` 已固定为 `pnpm@12.16.1`）。首次使用先执行
> `corepack enable`；也可以直接 `npm install -g pnpm@12.16.1`。

```bash
# 安装依赖
cd servers/agent-api && pnpm install
cd servers/admin-api && pnpm install
cd servers/controller-api && pnpm install
cd servers/cloud-controller && pnpm install
cd apps/agent-web && pnpm install
cd apps/admin-web && pnpm install

# 启动服务
cd servers/agent-api && pnpm run dev
cd servers/admin-api && pnpm run dev
cd servers/controller-api && pnpm run dev
cd servers/cloud-controller && pnpm run dev
cd apps/agent-web && pnpm run dev
cd apps/admin-web && pnpm run dev
```

> **本地地址说明**：手动启动（`pnpm run dev`，未注入任何 `VITE_API_URL` / `VITE_CONTROLLER_API_URL`）时，前端处于 Vite 开发模式，会**跳过线上入口探测**并直接使用本地默认地址：agent-api `http://localhost:4000`、controller-api `http://localhost:4001`，请求全程留在本地，不会误连生产环境。如需指向其他地址（如 Aspire 编排注入），显式设置 `VITE_API_URL` / `VITE_CONTROLLER_API_URL` 即可覆盖默认值。

## 许可证

Copyright (C) 2026 Zero Ash

本项目采用 [GNU Affero General Public License v3.0](LICENSE)（SPDX：`AGPL-3.0-only`）授权。

你可以在遵守 AGPL-3.0 条款的前提下自由使用、修改和分发本项目。若将修改后的版本分发，或作为网络服务提供给第三方使用，必须以同一许可证公开完整的对应源代码。如需闭源商用，需另行获得作者授权。
