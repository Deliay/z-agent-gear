---
description: 命名区分（Issue #482）技术提案——控制器→工作区概念全量更名为 WorkingDirectory（工作目录），云电脑产品称谓更名云容器并厘清与 CloudContainer 运行实例的命名边界
type: Permanent
---

# 命名区分（工作目录 / 云容器） - 技术提案

**功能名称**: 命名区分：工作目录与云容器（Issue #482）
**关联 PRD**: [[../../product/draft/20261217-working-directory-cloud-container.md]]
**技术提案版本**: v1.1（返工修订）
**创建日期**: 2026-12-17
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261217-working-directory-cloud-container`
**领域模型影响**: 更新 `docs/knowledges/domain/00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`20-工作区/00-上下文概览.md`、`20-工作区/01-聚合与实体.md`、`30-控制器/00-上下文概览.md`、`30-控制器/01-聚合与实体.md`、`40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`、`50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`60-工作流/01-聚合与实体.md`、`70-模型网关/00-上下文概览.md`、`80-计费与计量/00-上下文概览.md`、`80-计费与计量/01-聚合与实体.md`、`A0-GitHub集成/00-上下文概览.md`、`A0-GitHub集成/01-聚合与实体.md`、`B0-知识库/00-上下文概览.md`、`B0-知识库/01-聚合与实体.md`、`C0-工作群组/00-上下文概览.md`、`C0-工作群组/01-聚合与实体.md`、`E0-资源进程域/00-上下文概览.md`、`E0-资源进程域/01-聚合与实体.md`（随本提案同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

当前仓库存在两处长期演进的命名冲突：

1. **「工作区」一词一物多指**：租户级协作边界为 `Workspace`（集合 `workspaces`）；控制器上的目录 / Git 项目历史上被命名为 `ControllerWorkspace`（集合 `controllerworkspaces`，中文常称「项目工作区」）。此外，多个模型与契约用 `workspaceId` 指代 `ControllerWorkspace`（如 `WorkflowInstance.workspaceId`、`CloudHost.workspaceId`、`Session.controllerWorkspaceId` 并存），而另一些 `workspaceId` 指代租户 `Workspace`（如 `Session.workspaceId`、`Workgroup.workspaceId`）。同名不同义导致：
   - 前后端字段语义必须依赖注释区分，容易出现「把租户工作区 id 当项目目录 id」或反之的缺陷；
   - 用户界面在租户工作区切换器旁又出现「工作区 / 项目工作区」选择器，认知负担高；
   - 领域模型与契约中大量被迫写「注意：这是项目工作区，不是租户工作区」的免责注释。
2. **「云电脑」名不副实且与内部实体撞名**：面向用户的生命周期聚合为 `CloudHost`（集合 `cloudhosts`，中文旧称「云电脑」，部分文档与代码亦混用「云主机」）；底层 K8s 运行实例聚合为 `CloudContainer`（集合 `cloudcontainers`，中文旧称「云容器」）。需求明确 `CloudHost` 对用户应改称「云容器」，但代码内已存在同名中文语义的 `CloudContainer`，若不先划定代码与展示边界，会在契约、文档、后台与日志中产生新的二义。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 控制器→工作区概念统一为 Working Directory | 代码、契约、GraphQL、数据模型、事件与文档中不再以 `ControllerWorkspace` / `controllerWorkspace` 指代控制器目录；统一为 `WorkingDirectory` / `workingDirectoryId` |
| G2 | 与租户工作区 Workspace 彻底分离 | 租户工作区语义字段继续使用 `workspaceId` / `resourceWorkspaceId` / `Workspace`；所有指向控制器目录的字段完成语义审计与改名，不再混用 |
| G3 | 云电脑产品称谓改称云容器且不撞名 | 面向用户、提示词、工具描述与现行文档统一「云容器」；代码标识 `CloudHost` 保留，内部运行实例 `CloudContainer` 在文档与后台明确称为「容器运行时实例」 |
| G4 | 存量数据与外部调用平滑过渡 | 数据零丢失、运行中会话/工作流/工作组不中断；GraphQL/MCP/内部协议具备有限兼容窗口，窗口后可移除旧别名 |
| G5 | 零行为变化 | 权限、租户/工作区隔离、状态机、计费、生命周期与资源归属判定不变；性能不劣化 |

### 1.3 范围

**在范围**

- GraphQL 契约中控制器→工作区概念的完整重命名（类型、输入、查询、变更、字段、参数、错误信息与语义注释）。
- 后端模型、服务、resolver、MongoDB 集合与字段、索引、Redis 缓存/结果键、内部 REST 与 Socket.IO 载荷的命名调整（仅涉及控制器→工作区语义的标识）。
- 前端（`agent-web`）与管理后台（`admin-web`）的 GraphQL 操作、类型、组件文案、错误映射与测试同步。
- 平台内 MCP 工具、工作流/工作组/知识库/云容器工具描述与提示词模板中的术语调整；控制面 MCP 中 `projectWorkspaceId` 等指向工作目录的参数改名与兼容。
- 云电脑/云主机产品称谓改称「云容器」的全部用户可见文案、提示、通知、AI 提示词、工具描述、现行规范文档与领域模型；管理后台对底层 `CloudContainer` 明确使用「容器运行时实例」限定称谓。
- 会话当前路径展示文案由「工作目录」改称「运行目录」（仅展示文案；`cwd` / `worktreePath` 语义与字段不变）。
- 存量数据迁移与滚动发布期间的双读/双写兼容设计；旧名兼容别名与移除窗口。
- 领域模型知识库同步更新。

**不在范围**

- 租户 `Workspace` 的模型、集合、接口与权限语义变更（`workspaces`、`workspacemembers`、PAT `workspaceIds`、`x-workspace-id` 请求头、`applyWorkspaceScope` 插件语义全部保持一致）。
- `CloudHost` 代码标识、GraphQL 类型名、集合 `cloudhosts`、路由与计费模型的重命名（本次仅改产品称谓与展示文案，见决策 D3）。
- `CloudContainer` 的模型、集合、内部 REST 与 cloud-controller 协议重命名。
- Worktree 概念、Git 命令族、会话/工作流/工作组状态机、资源进程域与计费规则的行为调整。
- 历史已归档/已发布的产品方案、技术提案与验收报告追溯改写。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游实现方案负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Clients["客户端"]
        WEB["agent-web<br/>工作目录 / 云容器 / 运行目录文案"]
        ADMIN["admin-web<br/>云容器 / 容器运行时实例文案"]
        EXT["外部 MCP 客户端<br/>PAT / 控制面 MCP"]
    end

    subgraph Contracts["契约层（contracts）"]
        GQL["GraphQL 契约<br/>WorkingDirectory 类型与字段<br/>workingDirectoryId 语义"]
        MCP["平台 MCP / 控制面 MCP<br/>工具描述与参数"]
        WS["内部 REST / Socket.IO 载荷<br/>仅字段语义审计后改名"]
        OBS["可观测性契约<br/>workspaceId 保持租户语义<br/>新增 workingDirectoryId 可选字段"]
    end

    subgraph Services["服务端"]
        AG["agent-api<br/>WorkingDirectoryService<br/>工作流 / 会话 / 工作组 / 云容器 / 知识库 / Issues 联动"]
        CA["controller-api<br/>控制器目录与 Worktree 中继"]
        CC["cloud-controller<br/>CloudContainer 运行实例（代码不改名）"]
        AA["admin-api<br/>后台管理（展示文案同步）"]
    end

    subgraph Data["数据层"]
        DB[("MongoDB<br/>workingdirectories + 各集合 workingDirectoryId 字段")]
        REDIS[("Redis<br/>缓存 / 结果键 / 事件通道")]
    end

    WEB --> GQL
    ADMIN --> GQL
    EXT --> MCP
    GQL --> AG
    GQL --> AA
    MCP --> AG
    AG --> CA
    AG --> CC
    AG --> DB
    AG --> REDIS
    CA --> WS
    CC --> WS
    WS --> AG
    OBS -.-> AG
```

### 2.2 术语与代码标识映射

| 中文产品术语 | 英文术语 | 代码/契约标识 | 说明 |
|---|---|---|---|
| 工作区 | Workspace | `Workspace` / `workspaceId` / `resourceWorkspaceId` / `x-workspace-id` / `applyWorkspaceScope` | 租户级协作与资源可见性边界，保持不变 |
| 工作目录 | Working Directory | `WorkingDirectory` / `workingDirectoryId` / 集合 `workingdirectories` | 控制器上登记的目录 / Git 项目，替代 `ControllerWorkspace` / 项目工作区 |
| 运行目录 | Session Runtime Directory | `cwd` / `worktreePath`（字段不变，仅展示文案） | 会话当前执行所在目录；避免与「工作目录」撞名 |
| Worktree | Worktree | `worktreePath` / `worktreeBranch` / `WorktreeMode` | 保持不变 |
| 云容器 | Cloud Container | `CloudHost` / `cloudhosts`（代码标识暂保持不变） | 面向用户的产品实体，原「云电脑 / 云主机」 |
| 容器运行时实例 | Container Runtime Instance | `CloudContainer` / `cloudcontainers` | 平台底层 K8s Pod/Job 运行实体；文档与管理后台以限定名区分，避免与云容器撞名 |
| 控制器 | Controller | `Controller` / `controllerId` | 保持不变 |

### 2.3 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React 19 + TypeScript + Apollo Client + Vite | 前后台 GraphQL 操作、类型与文案同步改名；生成文件由 codegen 重建，不手改 |
| 后端 | Node.js 24+ + TypeScript + Express + GraphQL-Yoga + Mongoose | `agent-api` 为 `WorkingDirectory` 唯一写方；`controller-api` 负责控制器侧目录/Worktree 中继 |
| 数据 | MongoDB（Mongoose） | 集合重命名、字段重命名、索引重建与存量回填 |
| 缓存/通道 | Redis Pub/Sub / 结果键 / 缓存 | 工作目录相关缓存键与结果键命名同步调整；租户工作区相关键不变 |
| 执行侧 | `agent-controller` / 云容器内 `agent-gear` | 目录/Worktree 命令协议字段若承载工作目录 id 则同步改名；运行实体内代码标识 `CloudHost` 不改 |
| 可观测性 | pino 结构化日志 + OpenTelemetry | `workspaceId` 仍表示租户工作区；工作目录上下文如需记录使用 `workingDirectoryId`，遵循 `contracts/observability.md` 与共享观测单源同步流程 |

### 2.4 模块划分

```mermaid
graph LR
    subgraph 契约
        C1["工作目录契约<br/>WorkingDirectory 类型/查询/变更"]
        C2["工作流 / 会话 / 工作组 / 云容器 / 知识库 / GitHub 契约<br/>字段与参数语义改名"]
        C3["控制面 MCP 与平台 MCP<br/>参数别名与描述"]
        C4["可观测性契约"]
    end
    subgraph 控制面
        M1["WorkingDirectory 服务<br/>CRUD / Git / Worktree / 可见性"]
        M2["会话服务<br/>workingDirectoryId 落库与校验"]
        M3["工作流服务<br/>实例/模板/配置/接续/Issues 联动"]
        M4["工作组服务<br/>绑定 workingDirectoryId 与只读投影"]
        M5["云容器服务<br/>CloudHost 产品文案与默认工作目录字段映射"]
        M6["知识库 / GitHub 服务<br/>仓库知识库 host 与 Issues 联动"]
        M7["平台 MCP / 提示词<br/>术语替换"]
    end
    subgraph 前端与后台
        F1["agent-web<br/>设置 / 新建会话 / 工作流 / 工作组 / 云容器"]
        F2["admin-web<br/>云容器与容器运行时实例文案"]
    end
    C1 --> M1
    C2 --> M2
    C2 --> M3
    C2 --> M4
    C2 --> M5
    C2 --> M6
    C3 --> M7
    C4 --> M2
    M1 --> F1
    M2 --> F1
    M3 --> F1
    M4 --> F1
    M5 --> F1
    M5 --> F2
    M7 --> F1
```

## 3. API 契约设计

### 3.1 GraphQL 契约

#### 3.1.1 工作目录核心契约（目标形态）

```graphql
type WorkingDirectory {
  id: ID!
  userId: ID!
  controllerId: ID!
  name: String!
  path: String!
  isEnabled: Boolean!
  isGitRepo: Boolean
  defaultBranch: String
  createdAt: String!
  updatedAt: String!
  # 嵌套惰性字段（原 ControllerWorkspace.worktrees）
  worktrees: [WorkingDirectoryWorktree!]!
}

type WorkingDirectoryWorktree {
  path: String!
  branch: String
  sessions: [Session!]!
  sessionCount: Int!
}

input CreateWorkingDirectoryInput {
  controllerId: ID!
  path: String!
}

extend type Query {
  # 指定控制器下的工作目录（原 controllerWorkspaces）
  workingDirectories(controllerId: ID!): [WorkingDirectory!]!
  # 当前用户可用工作目录（原 workspaces；仅返回在线且未删除控制器下的条目）
  visibleWorkingDirectories: [WorkingDirectory!]!
  workingDirectoryWorktrees(controllerId: ID!, workingDirectoryId: ID!): [WorkingDirectoryWorktree!]!
  detectGitRepo(controllerId: ID!, workingDirectoryId: ID!): GitRepoInfo!
  browseFolder(controllerId: ID!, path: String): [FolderEntry!]!
  getHomeDirectory(controllerId: ID!): String
}

extend type Mutation {
  createWorkingDirectory(input: CreateWorkingDirectoryInput!): WorkingDirectory!
  deleteWorkingDirectory(id: ID!): Boolean!
  clearWorkingDirectories(controllerId: ID!): Boolean!
  toggleWorkingDirectory(id: ID!): WorkingDirectory!
  setWorkingDirectoryDefaultBranch(id: ID!, defaultBranch: String!): WorkingDirectory!
  initGitRepo(controllerId: ID!, workingDirectoryId: ID!): Boolean!
  createFolder(controllerId: ID!, parentPath: String!, folderName: String!): FolderEntry!
  deleteWorktree(controllerId: ID!, workingDirectoryId: ID!, worktreePath: String!): DeleteWorktreeResult!
  # 删除工作目录前预查询连带归档的普通会话数（原 workspaceArchiveImpact；与实际归档共用同一匹配口径）
  workingDirectoryArchiveImpact(id: ID!): WorkingDirectoryArchiveImpact!
}

type WorkingDirectoryArchiveImpact {
  # 该工作目录下将连带归档的普通会话数（不含工作流节点会话与已归档会话）
  sessionCount: Int!
}
```

- `homeOverview` 的 `workspaces` 字段同步改为 `workingDirectories`（语义为工作目录；租户工作区仍经 `workspaceContext.myWorkspaces` 提供）。
- `browseFolder` / `getHomeDirectory` / `createFolder` / `FolderEntry` / `GitRepoInfo` / `DeleteWorktreeResult` 名称与行为保持不变。
- `WorkspaceArchiveImpact` / `workspaceArchiveImpact(id: ID!)`（删除控制器工作目录前预查询连带归档普通会话数）同步更名为 `WorkingDirectoryArchiveImpact` / `workingDirectoryArchiveImpact(id: ID!)`；兼容窗口内旧名作为 `@deprecated` 别名映射同一实现。

#### 3.1.2 跨领域字段与参数语义改名规则

**总规则**：凡字段/参数/输出语义指向 `ControllerWorkspace`（控制器上的目录），统一改为 `workingDirectoryId` 或等价 `*WorkingDirectory*` 命名；凡语义指向租户 `Workspace`，保持 `workspaceId` / `resourceWorkspaceId` / `*Workspace*` 不变。

| 所属领域 | 旧契约名称/语义 | 新契约名称/语义 | 备注 |
|---|---|---|---|
| 工作目录 | `ControllerWorkspace`、`CreateWorkspaceInput`、`WorkspaceWorktree` | `WorkingDirectory`、`CreateWorkingDirectoryInput`、`WorkingDirectoryWorktree` | 类型级重命名 |
| 工作目录 | `controllerWorkspaces(controllerId)`、`workspaces`、`workspaceWorktrees`、`createWorkspace`、`deleteWorkspace`、`clearWorkspaces`、`toggleWorkspace`、`setWorkspaceDefaultBranch` | `workingDirectories(controllerId)`、`visibleWorkingDirectories`、`workingDirectoryWorktrees`、`createWorkingDirectory`、`deleteWorkingDirectory`、`clearWorkingDirectories`、`toggleWorkingDirectory`、`setWorkingDirectoryDefaultBranch` | 查询/变更重命名 |
| 工作目录 | `detectGitRepo(workspaceId)`、`initGitRepo(workspaceId)`、`deleteWorktree(workspaceId)` | 参数改为 `workingDirectoryId` | 参数语义明确化 |
| 首页 | `HomeOverview.workspaces: [ControllerWorkspace!]!` | `HomeOverview.workingDirectories: [WorkingDirectory!]!` | 租户工作区仍走 `workspaceContext.myWorkspaces` |
| 会话 | `CreateSessionInput.workspaceId`（注释注明为 ControllerWorkspace） | `CreateSessionInput.workingDirectoryId` | 租户工作区仍在请求上下文 `x-workspace-id` |
| 会话 | `listHistorySessions(controllerId, workspaceId)`、`importHistorySessions(controllerId, workspaceId)` | 参数改为 `workingDirectoryId` | 行为不变 |
| 会话 | `Session.controllerWorkspaceId`（落库/透出） | `Session.workingDirectoryId` | `Session.workspaceId` 仍为租户工作区，不改 |
| 会话 | `Session.cwd` 展示名 | 契约字段不变；文案称「运行目录」 | 不改数据结构 |
| 会话 | `WorkspaceArchiveImpact`、`workspaceArchiveImpact(id: ID!)` | `WorkingDirectoryArchiveImpact`、`workingDirectoryArchiveImpact(id: ID!)` | 删除工作目录前预查询连带归档的普通会话数；兼容窗口内保留旧别名 |
| 工作流 | `WorkflowInstance.workspaceId`（项目工作区）、`WorkflowInstance.workspace` | `WorkflowInstance.workingDirectoryId`、`WorkflowInstance.workingDirectory: WorkingDirectory` | `WorkflowInstance.resourceWorkspaceId` 为租户工作区，保持 |
| 工作流 | `WorkflowContinuation.fromWorkspaceId` / `toWorkspaceId` | `fromWorkingDirectoryId` / `toWorkingDirectoryId` | 均为工作目录语义 |
| 工作流 | `ConfigureRepoWorkflowInput.workspaceId`、`InstantiateWorkflowInput.workspaceId`、`ContinueWorkflowInstanceInput.workspaceId`、`repoWorkflowTemplates(workspaceId)`、`workflowInstances(workspaceId)` | 全部改为 `workingDirectoryId` | 全部为工作目录语义 |
| 工作流 | `ConfiguredWorkflow.sourceWorkspaceId`（REPO 模板所在项目工作区） | `ConfiguredWorkflow.sourceWorkingDirectoryId` | `resourceWorkspaceId` 保持租户工作区 |
| 工作流 | `IssueTrigger` 持久化 `workspaceId`（原 `ControllerWorkspace` 引用） | `workingDirectoryId` | 索引与事件匹配字段同步 |
| 工作组 | `CreateWorkgroupInput.controllerWorkspaceId`（DB `workgroups.controllerWorkspaceId`） | `CreateWorkgroupInput.workingDirectoryId`（DB `workgroups.workingDirectoryId`） | GraphQL `Workgroup` 类型本身没有 `controllerWorkspaceId` 字段；`Workgroup.workspaceId` 保持租户工作区；`workgroups` 集合字段与索引同步 |
| 工作组 | `Workgroup.projectWorkspace`、`WorkgroupProjectWorkspace` | `Workgroup.workingDirectory`、`WorkgroupWorkingDirectory` | 非持久化读投影（按 `workingDirectoryId` join `workingdirectories`）；兼容窗口内旧名作为 `@deprecated` 别名 |
| 工作组 | `WorkgroupMember.worktreeMode` 枚举值 `WORKSPACE`（强制直接工作区目录） | 枚举值 `WORKING_DIRECTORY`（强制直接工作目录） | 前端标签同步为「直接工作目录」；`INHERIT` / `ISOLATED` / `NONE` / `GROUP_SHARED` / `PER_MEMBER` 不变；兼容窗口内 GraphQL/MCP 同时接受旧值 `WORKSPACE` 并归一为 `WORKING_DIRECTORY`（见 §4.1.2、§4.2） |
| 云容器 | `CloudHost.workspaceId`（DB 字段为工作目录引用）、`CloudHost.defaultWorkspace`、`CloudHost.hasDefaultWorkspace` | DB 字段改 `workingDirectoryId`；GraphQL 增补 `CloudHost.workingDirectoryId: ID`；`defaultWorkingDirectory`、`hasDefaultWorkingDirectory` | GraphQL `CloudHost.workspaceId` 现映射租户 `resourceWorkspaceId`，**保持 `workspaceId` 不变**以维持租户语义；解析层注释澄清 |
| 云容器 | `CloudHostIssuesLinkage.controllerWorkspaceId`、`CloudHostIssuesLinkageInput.controllerWorkspaceId` | `workingDirectoryId` | 本地控制器必填、云容器为空，行为不变 |
| 知识库 | `RepoKnowledgeBaseHost.workspaceId` / `workspaceName`（实为工作目录）、`RepoKnowledgeBase.workspaceId`、`repoKnowledgeBases(workspaceId)` | `RepoKnowledgeBaseHost.workingDirectoryId` / `workingDirectoryName`、`RepoKnowledgeBase.workingDirectoryId`、`repoKnowledgeBases(workingDirectoryId)` | 仓库知识库缓存键前缀与 id 编码中的语义名同步更新；`resolveHostForWorkspace` → `resolveHostForWorkingDirectory`；租户工作区上下文仍走请求头 |
| 控制面 MCP | `list_sessions` / `create_session` / `trigger_workflow` 等输出与入参 `projectWorkspaceId` | `workingDirectoryId`（入参兼容窗口内接受旧名） | 租户工作区参数 `workspaceId` 保持 |
| 云容器产品名 | 类型名 `CloudHost`、`cloudHosts`、`createCloudHost`、`stopCloudHost`、`deleteCloudHost` 等 | **不变** | 仅修改字段描述、错误文案与界面展示；不改 GraphQL 类型/字段名 |
| 内部配置 / 协议 | `ZAG_DEFAULT_WORKSPACE` 等运行环境变量与内部协议字段、`CloudContainer` 相关字段 | **不变** | 涉及执行侧跨版本兼容的 env/协议键不改名；仅中文文案/注释更新为「云容器 / 容器运行时实例」 |
| 跨版本内部协议 | `HarnessSecret.defaultWorkspace`（`contracts/cloud-controller-websocket.md`）、`git:worktree:list` 载荷 `workspacePath`（`contracts/agent-session-websocket.md`） | **不变** | 执行侧与控制器跨版本兼容字段保持原名；仅 GraphQL `CloudHost.defaultWorkspace` / `hasDefaultWorkspace` 改为 `defaultWorkingDirectory` / `hasDefaultWorkingDirectory` |

#### 3.1.3 错误码与错误文案

- 工作目录相关错误从「Workspace」措辞改为「Working directory」措辞，避免与租户工作区错误混淆：
  - `Workspace not found`（工作目录场景）→ `Working directory not found`（GraphQL 展示消息；租户工作区仍保留 `workspace not found` 语义）
  - `Workspace already exists` → `Working directory already exists`
  - `Maximum workspaces reached` → `Maximum working directories reached`
  - `worktree path is not managed by this workspace` → 按工作目录语义改为 `worktree path is not managed by this working directory`（或产品确认的新文案，保持错误可识别）
- 前端错误映射表同步改为新文案与中文提示；兼容窗口内服务端可在 `extensions.code` 中返回稳定错误码（如 `WORKING_DIRECTORY_NOT_FOUND` / `WORKING_DIRECTORY_ALREADY_EXISTS` / `WORKING_DIRECTORY_LIMIT_REACHED`），旧版本前端按原文案或错误码兜底展示。
- 扩展现有错误白名单契约注释：租户工作区错误保持 `workspace not found` 等不变；工作目录错误使用独立白名单，禁止共用。
- 用户可见提示中的「云电脑 / 云主机」统一替换为「云容器」；底层 `CloudContainer` 相关错误若面向后台管理员，使用「容器运行时实例」限定。
- **控制面 MCP 错误映射**：服务层改抛 `Working directory not found`（含工作目录归属/可见性失败）后，`toToolError` 映射为独立工具错误码 `WORKING_DIRECTORY_NOT_FOUND`（message `working directory not found`），不得跌落 `INTERNAL_ERROR`，也不得与租户工作区 `WORKSPACE_NOT_FOUND` 共用；`workspace not found` 及 PAT allowlist 越界仍保持 `WORKSPACE_NOT_FOUND`。`contracts/control-plane-mcp.md` §4 错误表同步增加该码。

#### 3.1.4 非空入参兼容规则（GraphQL）

- GraphQL 不允许同一 Input / 参数列表同时存在两个必填（`ID!`）的互斥入参；兼容窗口内所有被改名的**非空入参**统一降级为可选 `ID`，由参数归一器在服务入口校验：
  - 必须恰好提供 `workingDirectoryId`（新名）或对应旧名之一；
  - 两者同时提供且值相同 → 按新名处理（幂等兼容）；
  - 两者同时提供且值不同，或两者都缺失 → 返回 `BAD_USER_INPUT`（错误消息明确要求二选一，且不泄露 id 存在性）；MCP 工具侧对应 `VALIDATION_ERROR`。
- 适用对象（当前为非空 `ID!` 的入参需在窗口期降级为可选 `ID`）：
  - Input 字段：`CreateSessionInput.workspaceId`、`ConfigureRepoWorkflowInput.workspaceId`、`InstantiateWorkflowInput.workspaceId`、`ContinueWorkflowInstanceInput.workspaceId`、`CreateWorkgroupInput.controllerWorkspaceId`；
  - Query / Mutation 参数：`detectGitRepo(workspaceId)`、`workspaceWorktrees(workspaceId)`、`initGitRepo(workspaceId)`、`deleteWorktree(workspaceId)`、`listHistorySessions(workspaceId)`、`importHistorySessions(workspaceId)`、`repoWorkflowTemplates(workspaceId)`、`repoKnowledgeBases(workspaceId)`。
- 原已可选的入参（`CloudHostIssuesLinkageInput.controllerWorkspaceId`、`workflowInstances(workspaceId)`、`WorkflowInstance.workspace` 的输出别名等）同样纳入「二选一 / 同值兼容 / 冲突拒绝」规则；旧参数与旧类型在兼容窗口内标记 `@deprecated`，新前端与 codegen 只生成 canonical 名称。
- 类型级兼容：`ControllerWorkspace`、`CreateWorkspaceInput`、`WorkspaceWorktree`、`WorkspaceArchiveImpact` 等旧类型在窗口内保留为 `@deprecated` 兼容对象/输入类型（映射同一底层数据与服务入口），不与 canonical 类型混用于新代码。
- 收缩阶段：删除旧参数/旧类型，并将新参数恢复为 `ID!` 必填；兼容窗口结束后任何旧名调用按契约变更失败。

### 3.2 MCP、内部 REST 与事件契约

- **控制面 MCP（`/mcp/control-plane`）**：
  - 输出字段 `projectWorkspaceId` → `workingDirectoryId`（`list_sessions` / `get_session_summary` / `get_workflow_run` 等）；工具描述与 JSON Schema 参数说明同步更新。
  - 输入参数改名：`create_session` / `trigger_workflow` 的 `projectWorkspaceId` → `workingDirectoryId`；兼容窗口内 JSON Schema 同时暴露新旧两个可选参数并用 `anyOf` 要求二选一，服务端校验「同值兼容、冲突拒绝」；文档标注旧名弃用与移除窗口。
  - 错误码映射：`toToolError` 将 `Working directory not found`（及对应工作目录归属失败消息）映射为新增的 `WORKING_DIRECTORY_NOT_FOUND`（message `working directory not found`）；`workspace not found` 及 PAT allowlist 越界仍为 `WORKSPACE_NOT_FOUND`。`contracts/control-plane-mcp.md` §3、§3.1、§3.2、§4、§6 同步更新（参数说明、错误表、不变量 4）。
  - `workspaceId` 始终保留租户工作区语义与 PAT allowlist 裁决，不参与本次改名。
- **工作流管理平台 MCP（`agent-workflow-admin-tools`）**：
  - `instantiateWorkflowFromTemplate`、`instantiateWorkflowFromConfigured`、`instantiateWorkflowFromContent` 三个工具的必填入参 `workspaceId` → `workingDirectoryId`；描述更新为「工作目录 ID（必填）」。
  - 兼容窗口内三个工具的 JSON Schema 同时提供可选的 `workingDirectoryId` 与旧 `workspaceId`，并以 `anyOf` 约束二选一；`required` 数组不再同时写死旧名，服务端对「仅旧名 / 仅新名 / 同值双传」放行、对「冲突双传 / 都缺失」返回 `VALIDATION_ERROR`；收缩阶段移除旧字段并把 `workingDirectoryId` 恢复为 `required`。
- **工作组编排者平台 MCP（`agent-workgroup-orchestrator-tools`）**：
  - `role_create.worktree_mode` 枚举 `['INHERIT', 'ISOLATED', 'WORKSPACE']` → `['INHERIT', 'ISOLATED', 'WORKING_DIRECTORY']`，描述更新为「WORKING_DIRECTORY 直接工作目录」；GraphQL `WorkgroupMemberWorktreeMode` 同步改名。
  - 兼容窗口内 schema / resolver 同时接受旧值 `WORKSPACE` 并归一为 `WORKING_DIRECTORY`，对外回执与读模型只输出 `WORKING_DIRECTORY`；`contracts/workgroup.graphql` 注释与前端 `workgroup-worktree` 标签同步「直接工作目录」；收缩阶段移除旧枚举值。
- **其他平台 MCP 与提示词**：`workflow` / `workgroup` / `cloud-host` / `knowledge-base` 等工具的 schema 入参（若为工作目录语义，如 `workspace_id`）更名 `working_directory_id` 或对应 camelCase 新名；当前仓库仅上述工作流管理 MCP 与工作组编排者 MCP 存在工作目录语义入参/枚举（其余平台工具参数为租户 `workspaceId`，保持不变），实现阶段仍按语义审计复检；工具描述、字段描述与工作流/工作组提示词统一使用「工作目录」「云容器」「运行目录」。平台 MCP 参数兼容窗口与错误提示（`VALIDATION_ERROR`）与 GraphQL 一致。
- **WebSocket / 内部 REST**：
  - 对 `session:command`、`acp:start` / `acp:resume` / `acp:rebuild` 等载荷中承载目录的字段做语义审计：如 `workspaceId` 指代租户工作区则保持不变；若存在指代工作目录的字段，改名 `workingDirectoryId`，并在 `contracts/cloud-controller-websocket.md` / `contracts/agent-session-websocket.md` 等契约中同步。
  - 控制器注册与能力上报协议不因本次命名调整新增字段；`CloudHost`、`CloudContainer` 运行实例相关内部协议保持不变（仅文案/注释术语更新）。
  - 显式豁免：`HarnessSecret.defaultWorkspace`（`contracts/cloud-controller-websocket.md`）与 `git:worktree:list` 载荷 `workspacePath`（`contracts/agent-session-websocket.md`）、`ZAG_DEFAULT_WORKSPACE` 等执行侧跨版本 env/协议键保持不变；仅 GraphQL `CloudHost.defaultWorkspace` / `hasDefaultWorkspace` 更名为 `defaultWorkingDirectory` / `hasDefaultWorkingDirectory`。
  - `pty-websocket.md` 中令牌 claims 的 `workspaceId` 为租户工作区上下文，保持不变。
- **Redis 键与事件载荷**：
  - 工作目录相关缓存/结果键前缀若含 `workspace` 语义（如仓库知识库缓存 `repo-knowledge-bases:ws:{workingDirectoryId}`、工作区级 Git 结果键），按新术语调整键名，并在部署过渡期采用**新旧键双读、写新键**策略；带租户工作区语义的键（`workspaceId` 上下文、`applyWorkspaceScope` 相关）保持不变。
  - 频道名属于对外/跨进程契约，本次不改频道名（`session:command` 等），只调整载荷字段语义名（如涉及）。事件负载与 SSE 推送若含工作目录 id 字段，统一改名；旧字段兼容窗口内保留。

### 3.3 鉴权与多租户边界

- **不变的部分**：
  - 请求头 `x-workspace-id` 始终解析为租户 `Workspace` 上下文；`WorkspaceContext` 结构、`actorFilter`、`applyTenantScope`、`applyWorkspaceScope` 插件规则与全局工作区只读拦截全部不变。
  - `WorkingDirectory` 仍为 `agent-api` 写方、仅挂 `tenant-scope` 插件（不挂独占型 `workspace-scope`），可见性跟随其所属 `Controller`（团队内共享）的判定规则不变；工作目录读口径继续按控制器在线且未删除过滤。
  - 云容器（`CloudHost`）归属校验、`resourceWorkspaceId` 租户隔离、计费与配额不变。
  - PAT 的 `workspaceIds` allowlist 仍只裁决租户工作区，`WorkingDirectory` 不作为 allowlist 对象；控制面 MCP 的 `workingDirectoryId` 仍由服务层校验归属控制器与可见性。
- **显式收紧/澄清**：
  - 改名后任何 GraphQL 字段/参数只要命名为 `workingDirectoryId`，服务层必须按工作目录归属与控制器可见性校验，禁止回退为租户 `Workspace` 查询；反之 `workspaceId` 只接受租户工作区 id。
  - 契约注释与错误消息不得再出现「项目工作区」等旧称，避免调用方误用；租户工作区与工作目录使用不同错误白名单。

## 4. 数据模型

### 4.1 数据库集合与字段

#### 4.1.1 工作目录聚合

| 旧集合/模型 | 新集合/模型 | 说明 |
|---|---|---|
| `controllerworkspaces` / `ControllerWorkspace` | `workingdirectories` / `WorkingDirectory` | 字段结构不变：`userId`、`tenantId`、`controllerId`、`name`、`path`、`isEnabled`、`isGitRepo`、`defaultBranch`、`createdAt`、`updatedAt`；索引 `{userId,controllerId}`、`{controllerId,path}`（团队共享幂等）保持语义；仅 `tenant-scope` 插件不变 |

#### 4.1.2 引用字段重命名映射（语义审计后）

| 集合 | 旧字段 | 新字段 | 语义与约束 |
|---|---|---|---|
| `sessions` | `controllerWorkspaceId` | `workingDirectoryId` | 工作目录引用；索引 `{controllerId, workingDirectoryId}` 同步重建；`sessions.workspaceId` 仍为租户工作区 |
| `workflowinstances` | `workspaceId` | `workingDirectoryId` | 工作目录引用；`resourceWorkspaceId` 仍为租户工作区；分页/排序索引与 `{resourceWorkspaceId, workingDirectoryId, createdAt}` 索引同步 |
| `workflowinstances.continuationHistory[]` | `fromWorkspaceId` / `toWorkspaceId` | `fromWorkingDirectoryId` / `toWorkingDirectoryId` | 接续历史中的工作目录 id |
| `configuredworkflows` | `sourceWorkspaceId` | `sourceWorkingDirectoryId` | REPO 来源模板所在工作目录；`resourceWorkspaceId` 保持租户工作区 |
| `issue_workflow_triggers` | `workspaceId` | `workingDirectoryId` | 触发记录落点工作目录 |
| `cloudhosts` | `workspaceId` | `workingDirectoryId` | 工作目录引用；`resourceWorkspaceId` 仍为租户工作区；GraphQL `CloudHost.workspaceId` 映射 `resourceWorkspaceId` 的既有口径不变 |
| `cloud_host_issues_linkages` | `controllerWorkspaceId` | `workingDirectoryId` | 唯一索引 `{controllerId, workingDirectoryId, labelNameLower}` 重建（保留 null 视为普通值语义） |
| `workgroups` | `controllerWorkspaceId` | `workingDirectoryId` | 工作目录落点；`workspaceId` 仍为租户工作区；相关索引与只读投影的 join 集合名改为 `workingdirectories` |
| `workgroupmembers` | `worktreeMode = 'WORKSPACE'`（枚举值） | `worktreeMode = 'WORKING_DIRECTORY'`（枚举值） | 存量枚举值迁移（非字段改名）：Expand 阶段模型 enum 同时接受新旧值、读侧均归一为 `WORKING_DIRECTORY`、对外 GraphQL/MCP 只输出新值；旧版本实例并存期间写路径保留旧值或在全部升级后切换写新值；Migrate 阶段回填 `filter({worktreeMode:'WORKSPACE'}) → $set:{worktreeMode:'WORKING_DIRECTORY'}` 并校验无残留；Contract 阶段移除旧值（见 §4.2） |
| `sessions` / 工作流 / 工作组等引用的 `ControllerWorkspace` Mongoose ref | — | `WorkingDirectory` | 模型注册名与关联 ref 同步更新 |

> 审计原则：以「是否指向控制器上的目录 / Git 项目」为唯一判据；`workspaceId` 若指向租户 `Workspace`（如 `sessions.workspaceId`、`workgroups.workspaceId`、`cloudhosts.resourceWorkspaceId`、`cloudcontainers.workspaceId`、`cloudstorages.resourceWorkspaceId`、`githubaccounts.workspaceId`、`workflowtemplates.resourceWorkspaceId`、`configuredworkflows.resourceWorkspaceId`）一律不改。

#### 4.1.3 云容器与容器运行时实例的数据模型

- `CloudHost` / `cloudhosts` 集合名、模型名、字段名（除 `workspaceId` → `workingDirectoryId` 外）全部保持不变；仅中文展示名与注释/错误文案称为「云容器」。
- `CloudContainer` / `cloudcontainers` 集合、字段、内部接口全部保持不变；文档与管理后台标注「容器运行时实例」。
- 计费/统计读取路径不因命名调整发生变化。

### 4.2 迁移与兼容设计（Expand → Migrate → Contract）

采用扩展-迁移-收缩模式，保证滚动发布期间新旧版本并存时数据一致：

```mermaid
flowchart LR
    A["阶段 1 Expand<br/>新集合/新字段/新索引就绪<br/>旧字段双写保留"] --> B["阶段 2 Migrate<br/>幂等回填存量数据<br/>校验行数与引用一致性"]
    B --> C["阶段 3 Contract<br/>全量切换到新命名<br/>停止旧字段双写"]
    C --> D["阶段 4 Cleanup<br/>确认无旧客户端后<br/>移除兼容别名与旧字段/旧集合"]
```

- **集合迁移**：新建 `workingdirectories`，幂等复制 `controllerworkspaces` 全量行（保留 `_id` 以维持所有引用关系不变），建索引后校验数量与校验和；过渡期双读（优先新集合，miss 回退旧集合）双写（新旧集合同步写，创建时复用同一 `_id`）；收缩阶段切换读写只走新集合，清理阶段删除旧集合。
- **字段迁移**：对每个引用字段按上表执行幂等回填（仅处理旧字段存在且新字段不存在或为空的行），过渡期写入同时写新旧字段并读新字段回退旧字段；索引采用「先建新索引再删旧索引」避免唯一约束空窗；`{controllerId, workingDirectoryId, labelNameLower}` 等唯一索引在回填后校验重复冲突。
- **回滚能力**：Expand/Migrate 阶段旧字段与旧集合保持写入，可回退到旧版本服务；Contract 之后回滚需反向迁移（由实现方案文件级设计，不在本提案展开）。
- **枚举值迁移（`workgroupmembers.worktreeMode`）**：Expand 阶段模型 enum 同时接受 `WORKSPACE` 与 `WORKING_DIRECTORY`，读路径把旧值归一为 `WORKING_DIRECTORY`，对外 GraphQL/MCP 只输出新值（旧值输入兼容映射）；滚动发布期间若旧实例仍在运行，写路径按兼容开关保留旧值 `WORKSPACE` 落库（避免旧版本无法识别新值），全部实例升级后切为写新值；Migrate 阶段分批幂等回填 `WORKSPACE → WORKING_DIRECTORY` 并校验残留计数为 0；Contract 阶段移除旧枚举值与兼容归一。回滚窗口内旧值仍可被旧版本读取；Contract 之后回滚需执行反向迁移或前滚修复（由实现方案细化）。
- **事件/缓存兼容**：过渡期事件与缓存可同时携带新旧字段或双键读写；旧键 TTL 自然过期后清理。
- **一致性校验**：迁移应保证引用完整性（工作目录 id 在 `workingdirectories` 中存在、控制器归属不变、`labelNameLower` 唯一性等），并具备幂等可重跑能力；`Outbox`/事件载荷与日志字段核对不得把租户 `workspaceId` 误写为 `workingDirectoryId`。

### 4.3 缓存与键命名

| 键/缓存 | 旧形态 | 新形态 | 兼容策略 |
|---|---|---|---|
| 仓库知识库工作目录缓存 | `repo-knowledge-bases:ws:{id}` | `repo-knowledge-bases:wd:{id}`（以新语义为准，具体前缀按实现方案） | 过渡期双读、写新键；旧键 TTL 过期 |
| 工作目录/分支相关缓存键 | 含 `workspace` 语义前缀 | 按新术语命名 | 仅工作目录语义键调整；租户工作区键不变 |
| Redis 结果键（Git/Worktree 中继） | `git:*` / `fs:*` / `worktree:*` 等 | 键名保持或仅参数语义改名 | 键名不改可降低风险，仅字段/参数改名 |
| Socket.IO 频道名 | `session:command`、`scope:*` 等 | 不变 | 不因命名调整改频道 |

## 5. 技术实现方案与决策

### 5.1 核心设计约束（不展开实现步骤）

- **契约先行**：先在 GraphQL / MCP / 内部协议契约中确定 canonical 命名与兼容别名，再同步服务层、前端生成类型与存量数据映射；服务层内部只存在 `WorkingDirectory` / `workingDirectoryId` 一套 canonical 概念。
- **按语义改名，不做字符串盲替换**：每个 `workspaceId` / `Workspace` 先按归属判定（租户 Workspace 还是控制器 WorkingDirectory）；租户工作区相关字段、插件、请求头与鉴权路径保持不变，仅工作目录语义字段进入改名映射。
- **标识与文案分层**：`CloudHost` / `CloudContainer` 代码标识、集合名与跨版本 env/协议键保持不变，产品中文称谓在展示层、提示词、通知、错误消息、文档与领域模型中统一为「云容器」/「容器运行时实例」；避免因文案改名引入大范围破坏性协议变更。
- **兼容层隔离**：旧 GraphQL/MCP 名称仅存在于契约兼容适配层与过渡期数据双读逻辑，不渗透进新前端、新内部服务与新增测试；兼容窗口结束即清理。
- **零行为变化**：不改状态机、权限判定、计费与资源生命周期；错误码与错误文案区分租户工作区与工作目录两套白名单。
- **可观测性一致**：日志 `workspaceId` 继续表示租户工作区；若需要新增 `workingDirectoryId` 关联字段，先更新 `contracts/observability.md` 并按共享观测单源流程同步。

### 5.2 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D1 工作目录代码标识 | 仅改界面文案，代码保留 `ControllerWorkspace` | 代码与契约全量改为 `WorkingDirectory` / `workingDirectoryId` | **B** | Issue 明确要求代码概念从 controller→workspace 改为 controller→working directory；一次收口可消除与租户工作区的长期歧义 |
| D2 租户工作区 | 一并改名为 Team/Project 等 | 保持 `Workspace` / `workspaceId` 语义不变 | **B** | 租户工作区已是现行稳定概念，范围仅限控制器→工作区；避免二次混乱 |
| D3 云容器代码标识 | 将 `CloudHost` 类型/集合改名为 `CloudContainer`（并重命名现有 `CloudContainer`） | 仅产品文案改「云容器」，代码 `CloudHost` 与 `CloudContainer` 保持，文档/后台将 `CloudContainer` 标注「容器运行时实例」 | **B** | 现有 `CloudContainer` 已占用代码与契约语义，强改名会造成大规模破坏性变更并增加计费/控制器协议风险；Issue 仅明确要求工作目录部分改代码 |
| D4 契约兼容策略 | 一次性硬切换（破坏性变更，无旧别名） | 新名称为 canonical + 旧名称 `@deprecated` 别名窗口 + 旧字段/集合过渡期兼容，窗口后移除 | **B** | 支持滚动发布与外部 MCP 客户端过渡，降低旧缓存页面/旧客户端故障；旧名仅存在于契约兼容适配层，不出现在新前端与内部 canonical 代码 |
| D5 数据迁移方式 | 直接 `renameCollection` + 原地改字段 | Expand-Migrate-Contract（新集合/新字段双写回填后收缩清理） | **B** | 滚动发布期间新旧版本并存时保持可读可写与可回滚；避免长时间停机与数据丢失 |
| D6 错误信息 | 复用租户 Workspace 文案 | 工作目录独立文案与错误码 | **B** | 彻底消除同名错误歧义；旧前端兼容窗口内以错误码/映射兜底 |
| D7 会话路径文案 | 继续叫「工作目录」 | 改称「运行目录」 | **B** | 避免「工作目录」一词同时指控制器登记目录与会话当前 cwd/worktree 路径 |
| D8 行为与权限 | 顺带调整工作目录归属/可见性 | 严格保持现有可见性与权限判定 | **B** | 本次仅命名修改，不引入行为变化 |
| D9 历史文档 | 全量替换历史 PRD/提案 | 仅更新现行文档与领域模型，历史归档保留 | **B** | 历史档案忠实记录当时口径；减少无意义 churn |

### 5.3 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 租户工作区与多租户二期既有模型/插件 | 不得影响 `Workspace` 鉴权与可见性逻辑 |
| 依赖 | 云容器生命周期、工作流/工作组/知识库/GitHub 集成、计费链路 | 改名后的 id 必须保持引用一致，计费与状态机不受影响 |
| 依赖 | 前后端契约同步（GraphQL codegen + schema check） | 契约改名与前后端生成类型一致，遵守前端分层测试与静态契约防线 |
| 依赖 | 领域模型同步（`docs/knowledges/domain`） | 同一 PR 提交，索引、上下文地图与受影响上下文文档同步 |
| 约束 | 需求期间其他开发暂停，先同步主干最新代码 | 减少迁移编号与契约合并冲突 |
| 约束 | 禁止手改 codegen 生成文件 | 契约变更后由 codegen 重建 |
| 约束 | 兼容别名仅限过渡窗口 | 新前端、新内部代码、新文档不得再使用旧名；窗口结束移除 |
| 约束 | 共享观测模块单源 | 若调整日志字段/脱敏需走 `packages/observability` 单源 + 同步脚本（`contracts/observability.md` 为准） |

## 6. 非功能需求

### 6.1 性能

- 命名切换不新增额外业务请求链路；双读/双写仅在过渡阶段存在，收缩后读路径与改造前一致。
- 新集合/字段索引保证原查询计划（控制器下工作目录列表、工作流分页、Issues 联动唯一性、知识库缓存命中）不回退。
- 迁移脚本支持分批/幂等执行，避免长事务与大范围锁。

### 6.2 安全

- 不改认证方式、JWT/PAT 鉴权与租户隔离；`WorkingDirectory` 继续跟随控制器可见性，禁止通过改名扩大可见范围。
- GraphQL/MCP 输入校验强化：`workingDirectoryId` 与 `workspaceId` 不可互换传入，服务层按类型显式解析并返回各自错误，避免越权猜测 id。
- 兼容别名不绕过权限校验，别名解析后走同一服务入口与同一鉴权逻辑。
- 迁移与日志不得输出凭据、密钥或用户敏感内容；`contracts/observability.md` 脱敏规则不变。

### 6.3 可观测性

- 结构化日志沿用 pino 单行 JSON 口径；`workspaceId` 仍代表租户工作区，工作目录相关字段统一为 `workingDirectoryId`（如有），错误对象进 `err` 字段。
- 若需新增/调整日志关联字段，先更新 `contracts/observability.md` 字段字典，再按 vendor 流程修改 `packages/observability/src` 并同步各运行时副本，禁止手改副本。
- 迁移过程记录可验证的指标/日志（复制数量、冲突数、失败重试），不打印明文凭据。

### 6.4 兼容性与可维护性

- **GraphQL**：新名称 canonical；旧类型/字段/查询/变更/参数在兼容窗口内以 `@deprecated` 别名保留，兼容层只做参数归一与结果映射，内部服务只存在 `WorkingDirectory` 类型。非空入参按 §3.1.4 在窗口期降为可选 `ID` 并做「恰好其一 / 同值兼容 / 冲突与缺失报 `BAD_USER_INPUT`」校验，收缩期删除旧名并恢复 `ID!`；枚举旧值 `WORKSPACE` 窗口期保留 `@deprecated` 并归一为 `WORKING_DIRECTORY`。前端 codegen 仅生成新名操作；兼容窗口结束清理别名与旧枚举值。
- **MCP**：旧参数名（控制面 `projectWorkspaceId`、工作流管理工具 `workspaceId`）与旧枚举值 `WORKSPACE` 在窗口内兼容并提示弃用，新工具描述只使用新术语；新增 `WORKING_DIRECTORY_NOT_FOUND` 错误映射并更新 `contracts/control-plane-mcp.md`；窗口结束移除旧参数、旧枚举值与旧错误映射。
- **WebSocket / Socket.IO**：协议频道不变；载荷字段改名在过渡期双字段兼容，消费方升级后停止读旧字段。
- **数据**：按 4.2 的 Expand-Migrate-Contract 模式迁移；双写期间保持旧字段可回滚。
- **文案**：前后台界面、错误映射、通知模板、提示词与工具描述统一更新；文案变更由术语检查与页面测试覆盖，不改变交互布局与无障碍语义。

## 7. 项目结构（影响范围概览）

> 仅说明参与本次技术设计的模块范围，不展开文件级改动清单（由下游实现方案负责）。

```mermaid
flowchart LR
    subgraph Contracts["契约层"]
        C1["GraphQL 契约：工作目录 / 会话 / 工作流 / 工作组 / 云容器 / 知识库 / GitHub / 首页 / 资源进程域"]
        C2["MCP 协议与提示词契约"]
        C3["WebSocket / 内部 REST / 可观测性契约"]
    end
    subgraph Backend["服务端"]
        B1["agent-api：WorkingDirectory 服务与 resolver、会话/工作流/工作组/云容器/知识库/Issues 联动、迁移"]
        B2["controller-api：目录与 Worktree 中继协议"]
        B3["admin-api：后台展示与管理接口文案"]
        B4["cloud-controller：运行实例代码保持，仅注释/文案"]
    end
    subgraph Execution["执行侧"]
        E1["agent-controller / agent-gear：目录协议与文案审计"]
    end
    subgraph Frontend["前端"]
        F1["agent-web：工作目录 / 云容器 / 运行目录文案与 GraphQL 操作"]
        F2["admin-web：云容器 / 容器运行时实例文案"]
    end
    subgraph Docs["文档与领域模型"]
        D1["docs/knowledges/domain"]
        D2["docs/engineering/design 与 ui-ux-standards 现行规范"]
    end
    Contracts --> Backend
    Contracts --> Frontend
    Contracts --> Execution
    Backend --> Execution
    Docs --> Frontend
```

## 8. 测试策略与验收标准

> 任务拆解、测试矩阵、上线单与代码级测试用例由下游「实现方案」节点负责；本方案仅约定测试策略方向与验收关注点：契约快照/生成类型一致性、租户工作区与工作目录不可互换传参的权限边界、存量数据迁移幂等与回滚校验、旧客户端兼容窗口行为、前后台文案术语扫描与关键用户路径回归。

- [ ] 技术方案评审通过，术语映射表无歧义。
- [ ] 契约变更评审通过：工作目录 canonical 命名唯一，租户工作区字段零误改，兼容别名范围与移除窗口明确。
- [ ] 领域模型已同步更新（`docs/knowledges/domain` 索引、上下文地图、术语表及受影响上下文文档），不残留指向旧概念的现行口径。
- [ ] 数据迁移设计具备幂等、可验证、可回滚与滚动发布兼容性，含 `workgroupmembers.worktreeMode` 存量枚举值回填、兼容读与收缩方案。
- [ ] GraphQL 非空入参兼容规则（§3.1.4）、`WorkspaceArchiveImpact` 改名、控制面 MCP 错误码映射与工作流管理/工作组编排者 MCP 契约变更明确且可验收。
- [ ] 鉴权与多租户边界不变，`workspaceId` / `workingDirectoryId` 不可互换传参绕过权限。
- [ ] 所有用户可见文案、通知、错误提示、提示词与工具描述中无「云电脑」旧称及指向工作目录的「工作区」旧称；历史归档文档除外。
- [ ] 后续实现与测试按下游「实现方案」执行并通过验收（本节点不展开任务拆解、测试矩阵与上线单）。

## 9. 相关文档

- 关联 PRD：[[../../product/draft/20261217-working-directory-cloud-container.md]]
- 领域模型：[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/02-上下文地图.md]]、[[../../knowledges/domain/30-控制器/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]
- 契约：[[../../../contracts/controller-workspace.graphql]]、[[../../../contracts/workspace.graphql]]、[[../../../contracts/cloud-host.graphql]]、[[../../../contracts/workflow.graphql]]、[[../../../contracts/workgroup.graphql]]、[[../../../contracts/agent-session.graphql]]、[[../../../contracts/knowledge-base.graphql]]、[[../../../contracts/control-plane-mcp.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 关联 Issue：[Deliay/z-agent-gear#482](https://github.com/Deliay/z-agent-gear/issues/482)
