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
│   └── observability/       # 共享观测模块单一写方（sync-observability.mjs 同步至各运行时）
├── deploy/                  # 部署产物
│   ├── images/archiver/     # 云存储归档器镜像
│   ├── images/worker/       # 默认工作容器镜像（Dockerfile / entrypoint / BUILD.md）
│   └── k8s/                 # cloud-controller K8s 部署 manifest
├── aspire/
│   ├── manifest/            # Docker Compose 部署产物（aspire publish 生成）
│   └── AgentGear.AppHost/   # .NET Aspire 服务编排
├── docs/
│   ├── product/             # 产品文档（draft / reviewed / shipping / released）
│   ├── engineering/         # 工程规范、design / prototypes / proposals / plan / acceptance
│   └── knowledges/domain/   # 领域模型知识库（仓库内建知识库，编写方案时同步更新）
├── contracts/                # API 契约文件
└── tests/                    # 集成/E2E 测试
```

## 启动项目

```bash
# 方式一：Aspire（默认）
aspire start    # 启动全部服务（agent-api + admin-api + controller-api + cloud-controller + agent-web + admin-web + MongoDB + Redis）

# 方式二：Docker Compose
aspire publish -o aspire/manifest    # 生成 docker-compose.yaml
rm -f aspire/manifest/*.Dockerfile   # 清理不需要的 Dockerfile
docker compose -f aspire/manifest/docker-compose.yaml up -d
docker compose -f aspire/manifest/docker-compose.yaml down
```

## 开发流程

1. Always check and load relevant skills before starting work.
2. Follow contract-based development: define contracts first, then implement.
3. **采用TDD模式开发**：使用红-绿-重构循环，先写测试再写实现代码。
4. Reference rules in `docs/engineering/` before writing code.
5. **方案同步领域模型**：编写或修改产品方案（PRD）与技术方案（proposal / plan）时，必须同步更新 `docs/knowledges/domain` 领域模型（规范见 `docs/engineering/common-rules.md` 的 Domain Model Sync）。
6. **保持 `AGENTS.md` 精简**：各子目录 `AGENTS.md` 仅保留技术栈、架构导航、常用命令与核心约束，禁止按 PR 追加功能细目或手工维护文档/测试清单；领域事实写入 `docs/knowledges/domain/`，接口契约写入 `contracts/`。

## Skill References

| Skill | Description |
|-------|-------------|
| z-product | Product document creation and lifecycle management (PRD workflow) |
| z-project | Project creation and management (monorepo support, tech stack selection) |
| z-coding | Contract-based development workflow (proposal, contract, implementation) |
| z-git | Git workflow management (using worktree) |
| z-document | Documentation standards (Zettelkasten method, Mermaid diagrams) |
| z-aspire-orchestrator | Service orchestration with Microsoft Aspire |
| z-test | API testing and E2E testing workflow |
| z-debugging | Debugging methodology and troubleshooting |
| tdd | Test-driven development with red-green-refactor loop |
