---
description: 功能不区分云主机和本地控制器 —— 非云专属能力（仓库内建知识库、项目工作流模板、Git 提交人设置、agent-gear 版本展示与手动升级引导、GitHub Issues 联动）对本地控制器开放的技术提案：契约增量、host 统一解析、索引迁移、本地触发链路与测试矩阵
type: Permanent
---

# 功能不区分云主机和本地控制器 - 技术提案

**功能名称**: 非云专属能力对本地控制器开放
**关联 PRD**: docs/product/draft/20261129-local-controller-feature-parity.md
**技术提案版本**: v1.0
**创建日期**: 2026-11-29
**作者**: ZeroAsh Agent
**feat-branch**: `feat/local-controller-feature-parity`
**领域模型影响**: `docs/knowledges/domain/30-控制器`、`docs/knowledges/domain/B0-知识库`、`docs/knowledges/domain/60-工作流`、`docs/knowledges/domain/A0-GitHub集成`、`docs/knowledges/domain/40-云资源与Harness`（口径注记）、`docs/knowledges/domain/02-上下文地图`（3.5 补注）

## 1. 概述

### 1.1 背景

对应 Issue #613 最终结论：盘点后仍被云主机独占、但本质上不属于云专属的能力共 5 项——仓库内建知识库、项目工作流模板、Git 提交人设置、agent-gear 版本展示 / 手动升级引导、GitHub Issues 联动。本提案将其对 `Controller.type === 'local'` 开放；`type=cloud` 保持现状零行为变化；`type=github` 等其它类型本期不动。云专属能力（工作负载、云存储、云电脑生命周期 / 计费 / 保活、云容器内自动升级、运行期模型清单下发、GitHub 项目设置、云电脑自身提交身份）继续保持仅云主机。

本地化原则（沿用 Issue 结论）：

- 能用现有通用链路就不新增云专属模型；
- 必须新增的契约字段优先「新增通用字段 + 保留旧字段并标记 deprecated」，避免破坏性变更；
- **服务端类型校验是权威**，前端隐藏只是展示收敛；
- 明确云专属的能力继续保持仅云主机。

### 1.2 目标

1. 5 项能力对本地控制器开放，交互与展示口径与云主机对齐（仅候选来源 / 状态口径按控制器类型分支）。
2. 云主机全部路径零行为变化（回归用例保持绿）。
3. 契约增量向后兼容：旧字段保留并 deprecated，旧前端不崩。
4. 低版本本地控制器优雅降级：不阻断主流程，提示升级。
5. TDD 推进：每项能力先补锁定测试（红）再实现（绿）。

### 1.3 范围

**做**：

| # | 能力 | 服务端 | 前端 | 契约 |
|---|---|---|---|---|
| 1 | 仓库内建知识库 | host 统一解析 + 本地候选 | 候选分组 / 文案 | knowledge-base.graphql 增通用字段 |
| 2 | 项目工作流模板 | configureFromRepo 放开 local | 工作流 tab / 检测弹窗放开 | workflow.graphql 错误文案 |
| 3 | Git 提交人设置 | 零逻辑改动（补测试锁定） | 文案 / 注释 | 无 |
| 4 | agent-gear 版本展示 | Controller.agentGearVersion 只读派生 | 顶部信息卡 + 复制命令 | agent-controller.graphql 新增 |
| 5 | GitHub Issues 联动 | 联动配置本地语义 + 触发跳过 clone + 清理 | GitHub tab + 工作区下拉 + 仓库单选 | cloud-host.graphql 增 controllerWorkspaceId |

**不做**（保持云专属 / 本期排除）：

- 工作负载（含 MCP `workload_*`、预装负载）、云存储 / 云硬盘、云电脑生命周期 / 规格 / 计费 / 保活；
- 云容器内 agent-gear 自动升级、运行期模型清单下发、GitHub 项目设置（自动 clone + GitHub 工作负载）；
- 本地控制器远程升级（仅版本展示 + 手动升级引导）；
- 本地 Issues 联动自动 clone（仅使用已存在工作区）；
- `CloudHostIssuesLinkage` → `ControllerIssuesLinkage` 重命名（后续另评估）；
- `type=github` 等其它控制器类型。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    FE[apps/agent-web] -->|GraphQL| API[servers/agent-api]
    API -->|Redis 结果键 / 缓存| R[(Redis)]
    API -->|MongoDB| M[(MongoDB)]
    API -->|publish 命令| CAPI[servers/controller-api]
    CAPI -->|Socket.IO| AC[agent-controller<br/>local / cloud]
    AC -->|knowledge-bases:scan /<br/>workflow-templates:scan| CAPI
    API -->|REST /internal| CC[servers/cloud-controller<br/>云专属链路本期零改动]
```

本期改动集中在 agent-api（服务层 + resolver）与 agent-web（展示与表单）；controller-api 与 agent-controller（agent-gear）**零改动**——扫描命令、中继与结果键沿用既有链路。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React + TypeScript + Vite（apps/agent-web） | 组件级改动 + graphql/types.ts、queries.ts 同步 |
| 后端 | Node.js + Express + GraphQL + Mongoose（servers/agent-api） | 服务层分支 + resolver 派生字段 |
| 数据库 | MongoDB | CloudHostIssuesLinkage 追加字段 + 索引替换（迁移 031）；IssueWorkflowTrigger 唯一键追加 `linkageId`（迁移 032，同名幂等替换） |
| 缓存 | Redis | 既有键零变更（repo-knowledge-bases:ws:*、knowledge-bases:scan:*、agent-gear:latest-version） |
| 其他 | agent-gear（本地控制器） | 版本门禁沿用既有常量；不新增事件 |

### 2.3 模块划分

```mermaid
graph LR
    subgraph agent-api
      RK[repo-knowledge-bases.ts<br/>host 统一解析 + 候选]
      CF[workflow/configured.ts<br/>configureFromRepo]
      RT[workflow/repo-templates.ts<br/>模板扫描]
      AGV[agent-gear-version.ts<br/>最新版本服务]
      CL[cloud-host-issues-linkage.ts<br/>联动配置]
      EH[workflow/issues-event-handler.ts<br/>触发链路]
    end
    subgraph agent-web
      KBS[RepoKnowledgeBaseSection]
      RWS[RepoWorkflowSection]
      GSS[GitSettingsSection]
      CCP[ControllerConfigPage]
      CIL[CloudHostIssuesLinkageSection]
    end
    KBS --> RK
    RWS --> CF
    RWS --> RT
    CCP --> AGV
    CIL --> CL
    CL --> EH
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| repo-knowledge-bases.ts | 候选列表 + 工作区解析 + 缓存 | resolveHostForWorkspace 云/本地双分支；身份标识按类型取 |
| workflow/configured.ts | REPO 来源配置 | configureFromRepo 放开 local；deleteRepoScopedByController 级联 |
| workflow/repo-templates.ts | 仓库模板扫描 | 逻辑零改动（本就不区分类型） |
| agent-gear-version.ts | 最新版本（npm registry + Redis） | 与控制器类型无关，直接复用 |
| cloud-host-issues-linkage.ts | 联动配置 CRUD + 校验 + cleanup | requireCloudController → requireSupportedController |
| workflow/issues-event-handler.ts | Issue 触发 → 工作区准备 → 实例化 | prepareWorkspace 按 type 分支；本地跳过 clone |

## 3. API 设计

### 3.1 API 契约（GraphQL 增量，先契约后实现）

#### contracts/knowledge-base.graphql

`RepoKnowledgeBaseHost` / `RepoKnowledgeBase` 新增通用字段，旧字段保留并 deprecated：

```graphql
type RepoKnowledgeBaseHost {
  controllerId: ID!      # 新增：云主机填云电脑 id，本地填控制器 id
  controllerName: String! # 新增：同上取名
  cloudHostId: ID!       # 保留 @deprecated(reason: "use controllerId")
  cloudHostName: String! # 保留 @deprecated(reason: "use controllerName")
  workspaceId: ID!
  scanSupported: Boolean!
}

type RepoKnowledgeBase {
  # ...既有字段不变
  controllerId: ID!      # 新增
  controllerName: String! # 新增
  cloudHostId: ID!       # 保留 @deprecated
  cloudHostName: String! # 保留 @deprecated
}
```

兼容口径：云主机继续填云电脑 id / name；本地控制器填控制器 id / name，保证旧前端不崩；前端逐步切换到通用字段，后续再评估移除旧字段。

#### contracts/cloud-host.graphql

`CloudHostIssuesLinkage` / `CloudHostIssuesLinkageInput` 新增可空字段：

```graphql
type CloudHostIssuesLinkage {
  # ...既有字段不变
  controllerWorkspaceId: ID # 新增：绑定的项目工作区；云主机为 null
}

input CloudHostIssuesLinkageInput {
  # ...既有字段不变
  controllerWorkspaceId: ID # 新增：本地必填且属于该控制器；云主机可空（缺省推导）
}
```

校验语义（服务端权威）：

- 本地控制器（`type=local`）：`controllerWorkspaceId` 必填、属于该控制器且对当前用户可见；`repoFullNames.length === 1`；
- 云主机（`type=cloud`）：`controllerWorkspaceId` 可空，缺省继续从 `CloudHost.workspaceId` 推导；`repoFullNames` 保持 1~50 多选，零变化。

本期保留 `CloudHostIssuesLinkage` 类型 / 模型名（语义泛化为「控制器级联动配置」），重命名 `ControllerIssuesLinkage` 非本期。

#### contracts/agent-controller.graphql

`Controller` 新增只读派生字段（新增通用类型，不含云专属的 autoUpdateIntervalMinutes）：

```graphql
type AgentGearVersion {
  currentVersion: String   # Controller.version
  latestVersion: String    # 最新版本服务；失败为 null
  upgradeAvailable: Boolean! # 两者非空且不一致
}

type Controller {
  # ...既有字段不变
  agentGearVersion: AgentGearVersion # 仅 type=local 求值；云主机为 null（走 CloudHost.agentGearVersion）
}
```

#### contracts/workflow.graphql

`configureFromRepo`（configureRepoWorkflow）错误文案调整（如涉及契约错误表同步）：

- `repo workflow only supports cloud host` → `repo workflow only supports cloud host or local controller`。

#### 前端契约同步

- `apps/agent-web/src/graphql/types.ts` / `queries.ts`：新字段与 deprecated 注释同步；查询补 `controllerId` / `controllerName` / `controllerWorkspaceId` / `agentGearVersion`。

### 3.2 内部接口

**零新增**。沿用既有链路：

- 扫描命令 `knowledge-bases:scan` / `workflow-templates:scan` 经 controller-api 白名单中继，Redis 结果键 EX 60 读后即删（controller-api 只校验控制器在线，本就对任意控制器可用）；
- 扫描发布仍使用 `workspace.controllerId`，**agent-controller（agent-gear）零改动**；
- 本地不做远程升级，**不新增 `agent-gear:upgrade` 本地下发路径**（现有本地死路径保留并加注释说明）。

## 4. 数据模型

### 4.1 数据库设计

#### 集合: cloud_host_issues_linkages（CloudHostIssuesLinkage）

| 字段 | 类型 | 变更 | 说明 |
|------|------|------|------|
| controllerWorkspaceId | ObjectId ref ControllerWorkspace | **新增，可空，默认 null** | 本地：必填绑定的项目工作区；云主机：null（维持原推导口径） |
| 其余字段 | — | 零变更 | userId / tenantId / controllerId / configuredWorkflowId / configuredWorkflowName / labelName / labelNameLower / repoFullNames |

**唯一索引升级**（需配套幂等索引迁移）：

- 旧：`uniq_cloud_host_issues_linkage_label {controllerId: 1, labelNameLower: 1}`（迁移 010 建立）；
- 新：`uniq_cloud_host_issues_linkage_workspace_label {controllerId: 1, controllerWorkspaceId: 1, labelNameLower: 1}`；
- 云主机行 `controllerWorkspaceId = null`，MongoDB 将 null 视为普通值，同云电脑内标签唯一语义**零变化**；
- 本地语义：同控制器不同工作区可复用同标签名；同工作区内大小写不敏感唯一。

**迁移 031（servers/agent-api/src/migrations/031-issues-linkage-workspace-label-index.ts）**：

- 幂等「先建后删」（沿用 029 等先例）：先 `createIndex` 新唯一索引，成功后再 `dropIndex` 旧索引；
- 存量数据无需回填（云主机行保持 null 即原语义）；
- 生产 autoIndex=false 兜底由迁移承担；迁移日志走 `logger.child({ component: 'migration/031-...' })`（no-console 守卫覆盖 migrations 目录）。

**迁移 032（servers/agent-api/src/migrations/032-issue-trigger-linkage-index.ts）**：

- 触发幂等闸同名替换：`uniq_issue_workflow_trigger` 由 `{controllerId, repoFullName, labelName, issueId}` 改为
  `{controllerId, repoFullName, labelName, issueId, linkageId}`；
- `ensureIndex` 同名不同键先删后建、幂等；`linkageId` 为既有字段，存量行无需回填（历史 null 语义）；
- 生产 autoIndex=false 兜底由迁移承担；迁移日志走 `logger.child({ component: 'migration/032-...' })`。

#### IssueWorkflowTrigger（issue_workflow_triggers）

- `workspaceId` 字段已存在（ref ControllerWorkspace，default null），无需新增；
- 本地触发记录创建时把联动配置的 `controllerWorkspaceId` 复制到 `IssueWorkflowTrigger.workspaceId`，`tenantId` 继承联动配置（事件入口无 ALS，显式继承）。
- **索引升级（迁移 032）**：唯一幂等闸由 `{controllerId, repoFullName, labelName, issueId}` 改为
  `{controllerId, repoFullName, labelName, issueId, linkageId}`（同名 `uniq_issue_workflow_trigger`，
  `ensureIndex` 同名不同键先删后建、幂等、存量不回填——base 模型已含 `linkageId` 字段，历史行为 null）。
  原因：本地允许「同控制器不同工作区复用同标签名 + 同仓库」，旧唯一键会让第二条联动配置静默落成
  `ALREADY_TRIGGERED`；追加联动配置维度后每条配置各自幂等。云电脑因标签唯一性天然一条，语义不变。

#### 其它

- 仓库知识库**不落库**（纯只读视图），无迁移；
- **无新集合**；无其它字段变更。

### 4.2 缓存设计

零变更，沿用既有键：

| 键 | 用途 | TTL |
|---|---|---|
| repo-knowledge-bases:ws:{workspaceId} | 工作区级仓库知识库解析缓存（含文档内容） | EX 300 |
| knowledge-bases:scan:{requestId} | 单次扫描结果键 | EX 60，读后即删 |
| agent-gear:latest-version | 最新 agent-gear 版本（与控制器类型无关） | 无 TTL，10 分钟刷新 |

## 5. 技术实现方案

### 5.1 核心流程

#### 5.1.1 仓库知识库候选与展开（本地）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web
    participant API as agent-api
    participant CA as controller-api
    participant AC as 本地 agent-gear

    U->>FE: 打开知识库「仓库知识库」分组
    FE->>API: repoKnowledgeBaseHosts
    API->>API: listHosts = 云电脑候选(RUNNING) ∪ 本地候选(online + 已启用工作区)
    API-->>FE: 候选(controllerId/controllerName/workspaceId/scanSupported)
    U->>FE: 展开某本地工作区
    FE->>API: repoKnowledgeBases(workspaceId)
    API->>API: resolveHostForWorkspace → 本地:type=local 且 online
    API->>API: 缓存命中 repo-knowledge-bases:ws:{id} ?
    alt 缓存未命中
        API->>CA: publish knowledge-bases:scan
        CA->>AC: 中继（控制器在线校验）
        AC->>CA: 扫描 .zag/knowledges/ 等三来源
        CA->>API: Redis 结果键 knowledge-bases:scan:{requestId}
    end
    API-->>FE: 知识库列表（逐级懒加载后续同现状）
```

#### 5.1.2 本地 Issues 联动触发（跳过 clone）

```mermaid
sequenceDiagram
    participant GH as GitHub Issues
    participant API as agent-api
    participant WF as 工作流

    GH->>API: labeled 事件（验签）
    API->>API: 匹配 linkage（repo × label，含 controllerWorkspaceId 维度）
    API->>API: 幂等写 IssueWorkflowTrigger（workspaceId=联动配置绑定工作区）
    alt 本地控制器
        API->>API: 控制器 online 校验 + 绑定工作区存在且属于控制器
        API->>API: markWorkspaceReady（直接 PENDING_INSTANTIATE，跳过 setup/clone）
    else 云主机（现状不变）
        API->>API: CloudHost RUNNING → 复用 workspaceId / 必要时 setup+clone
    end
    API->>WF: 实例化（首个人类节点输入=issueBody）
    WF-->>API: 等待人类节点完成
    API->>GH: 回评（最多 2 次尝试）
```

#### 5.1.3 本地版本信息卡（无远程升级）

```mermaid
sequenceDiagram
    participant FE as agent-web
    participant API as agent-api
    FE->>API: controllers → agentGearVersion
    API->>API: currentVersion=Controller.version
    API->>API: latestVersion=getLatestAgentGearVersion()(Redis/npm, 失败 null)
    API-->>FE: {currentVersion, latestVersion, upgradeAvailable}
    FE->>FE: 顶部信息卡 + 「复制升级命令」（npm/pnpm + 重启提示）
    Note over FE: 不渲染「立即升级」；不下发 agent-gear:upgrade
```

### 5.2 关键实现点

#### 5.2.1 仓库内建知识库（services/repo-knowledge-bases.ts）

- `listHosts`：云电脑候选保持原逻辑（`CloudHost.find({status:'RUNNING', workspaceId:{$ne:null}, deletedAt:null, ...actorFilter})`，现状 421~432 行）；**追加本地候选** = 在线 `type=local` 控制器的每个已启用项目工作区（`ControllerWorkspace.isEnabled = true`），每工作区一条；**离线本地控制器不展示**（与云电脑仅 RUNNING 口径对齐）。
- 扫描支持门禁：`controller.status === 'online'` 且 `version >= 2.19.0`（沿用 `REPO_KNOWLEDGE_BASE_MIN_AGENT_GEAR_VERSION`，repo-knowledge-bases.ts:28）；在线但版本不足时候选仍展示、`scanSupported=false`，前端提示升级本地控制器。
- 新增统一解析 `resolveHostForWorkspace(userId, workspaceId)`：
  - 云主机：按 workspaceId 找 `RUNNING` 且未删除的 CloudHost（现状不变，475~484 / 560~568 行逻辑并入）；
  - 本地：`controllerWorkspaceService.findById` → 控制器 `type=local`（在线状态与版本门禁在扫描期判定，见下；缓存命中不回查在线）；
  - `listKnowledgeBases` / `listChildren` / `getDocument` 复用该函数；工作区不可见 / 不存在统一 `Workspace not found`；无缓存或 `refresh:true` 时本地离线 / 版本不足统一 `repo knowledge base scan failed`；5 分钟缓存 TTL 内命中热缓存按缓存返回（不触发扫描、不回查在线，与「缓存优先」口径一致）。
- `buildCache` 身份标识按类型取：云主机用 `CloudHost._id/name`，本地用 `Controller._id/name`（新通用字段；旧 `cloudHostId/cloudHostName` 本地填控制器 id / name 保证旧前端不崩）。
- 扫描命令、Redis 结果键 `knowledge-bases:scan:{requestId}`、缓存键 `repo-knowledge-bases:ws:{workspaceId}` 均不变；扫描发布仍用 `workspace.controllerId`。
- 前端 `KnowledgeBaseSection` / `RepoKnowledgeBaseSection`：候选分组文案「云电脑」→「主机」/「控制器」；本地候选展示「控制器名 + 工作区名」；版本不足提示「升级本地控制器 agent-gear 后可加载」；折叠懒加载、只读、重新检测、front matter 表格、错误文档标记零变化。

#### 5.2.2 项目工作流模板（services/workflow/configured.ts、repo-templates.ts、前端）

- `configureFromRepo`（configured.ts:330~367）：`controller.type !== 'cloud'` 拒绝改为允许 `cloud` / `local`；`type=github` 等继续拒绝，错误文案 `repo workflow only supports cloud host or local controller`（同步契约错误表 / 测试 / 领域模型错误文案清单）。
- 其余零改动：文件名校验（.json、无路径分隔与 `..`）、名称 1..64、`validateTemplateGraph` 图校验、agentConfig 校验、`sourceKind='REPO'` + `sourceRepoPath` + `sourceWorkspaceId` 快照落库（361~363 行）均不变；服务端不回读仓库文件。
- 扫描侧 `repo-templates.ts` 本就不区分类型（online + `REPO_TEMPLATE_MIN_AGENT_GEAR_VERSION='2.18.0'`，line 14/192），零改动。
- 级联清理：云电脑删除时的 `deleteRepoScopedByController`（370~373 行）保持不变；**本地控制器解绑 / 删除时同样调用**，清理该控制器 REPO 来源已配置工作流；工作区删除仍保留快照（与云电脑一致）。
- 前端 `ControllerConfigPage`（apps/agent-web/src/pages/ControllerConfigPage.tsx）：
  - 「工作流」tab 渲染条件 `cloudHost`（283 行、567~572 行）→ `controller.type === 'cloud' || controller.type === 'local'`（移动端同）；
  - `detectRepoWorkflow` 与 `RepoWorkflowPromptDialog` / `ConfigureRepoWorkflowDialog` 挂载条件放开至 local（本地判断 `controller.status === 'online'` 且版本满足）；
  - 新建 / 添加本地项目工作区后自动触发首次检测并弹窗提示一键配置（同会话仅一次；空结果 / 失败 / 版本不足静默）。
- `RepoWorkflowSection`（components/cloud-host/RepoWorkflowSection.tsx）props 从强依赖 `cloudHost` 改为「controllerType + 可选 cloudHost」：
  - 类型判定：`isCloud = controllerType === 'cloud'`（缺省回退 `Boolean(cloudHost)`）；云电脑 soft-delete 后 `cloudHost=null` 仍按云文案，不误判为本地；
  - 状态提示：云看 `cloudHost.status === 'RUNNING' && !deletedAt`；本地看 `controller.status === 'online'`；
  - 版本门禁统一用 `controller.version`（前端镜像常量 `apps/agent-web/src/lib/repo-workflow.ts:5`）；
  - 工作区下拉：云默认 `cloudHost.defaultWorkspace`；本地默认第一个启用工作区（无 defaultWorkspace 概念，仅初始选中）；
  - 已配置列表、删除、项目模板徽标、实例化入口零变化。

#### 5.2.3 Git 提交人设置（零服务端逻辑改动）

- 现状已打通：`sessionService.create` 对**任意控制器**的 Worktree 会话解析并下发 `worktreeCommitter`（session.ts:598~610，`git:worktree:add` 的 `committer` 字段），已有 Worktree 会话经 `git:worktree:coauthor` 同步共同作者；无 `controller.type` 门禁。
- 本期改动仅口径同步：
  - `GitSettingsSection`（apps/agent-web/src/components/settings/GitSettingsSection.tsx:50/144）文案「仅对云电脑环境生效」→「对云电脑与本地 Worktree 生效」；
  - `contracts/github.graphql` 与 `servers/agent-api/src/graphql/schemas/github.ts` 的 `commitSettings` 描述逐字同步为「对云电脑与本地 Worktree 生效（本地非 Worktree 提交仍由本机 git 配置决定）」（描述级，不改结构）；
  - `graphql/queries.ts` / `graphql/types.ts` 与 `models/user-commit-setting.ts` 注释同步；
  - `apps/agent-web/AGENTS.md`、`servers/agent-api/AGENTS.md`、`docs/product/shipping/20261029-commit-author-settings-optimization.md`、`docs/product/draft/20261031-commit-with-bot-coauthor.md` 范围描述同步。
- **版本门禁事实修正（F5）**：`committer` 2.12.0 / `coAuthor*` 2.13.0 并非代码常量，而是契约 / 文档基线（`contracts/agent-session-websocket.md:1321`、`cloud-controller/src/services/worker-version.ts:17` 注释）；旧版本 agent-gear 忽略未知字段优雅降级、不阻断建会话。现行硬门禁常量为 `MIN_HARNESS_WORKER_VERSION='2.17.1'`（已覆盖上述基线）。测试按语义锁定，不引用不存在的常量。
- 服务端仅补测试锁定「本地控制器创建 Worktree 会话时携带 committer；非 Worktree 不下发」。

#### 5.2.4 agent-gear 版本展示 + 手动升级引导

- 服务端：`Controller.agentGearVersion` 只读派生（复用 `services/agent-gear-version.ts:126` `getLatestAgentGearVersion()`，Redis `agent-gear:latest-version`）：
  - `currentVersion` = `Controller.version`；
  - `latestVersion` = `getLatestAgentGearVersion()`（失败 null）；
  - `upgradeAvailable` = 两者非空且字符串不等；
  - 仅对 `type=local` 求值；云主机继续走 `CloudHost.agentGearVersion`（cloud-host.graphql:67~73，resolver cloud-host.ts:403），零变化；
  - **不新增 `agent-gear:upgrade` 本地下发路径**；现有本地死路径保留并加注释说明（避免用户进程退出后无人拉起）。
- 前端：本地控制器配置页顶部新增精简信息卡（移动端 + 桌面端，位置对齐云主机顶部 `CloudHostPanel`）：当前 / 最新版本、升级可用提示、「复制升级命令」按钮（`npm i -g agent-gear@latest` / `pnpm add -g agent-gear@latest`）、小字「本地控制器需手动升级并重启」；**不展示「立即升级」**；最新版本获取失败仅展示当前版本。

#### 5.2.5 GitHub Issues 联动（cloud-host-issues-linkage.ts、issues-event-handler.ts）

- 数据模型：`controllerWorkspaceId: ObjectId`（可空默认 null）+ 唯一索引升级（见 §4.1，迁移 031 先建后删）。
- `cloud-host-issues-linkage.ts`：
  - `requireCloudController` → `requireSupportedController`（允许 `cloud` / `local`；`type=github` 等拒绝）；
  - 本地校验：`controllerWorkspaceId` 必填、属于该控制器、工作区可见；`repoFullNames.length === 1`（多仓库建多条配置）；云电脑路径保持原校验与 `CloudHost.workspaceId` 推导；
  - 幂等重试与重复标签校验纳入 `controllerWorkspaceId`（同控制器不同工作区可复用同标签名；同工作区内 `labelNameLower` 唯一）；
  - 事件触发幂等按联动配置维度：`IssueWorkflowTrigger` 唯一键含 `linkageId`（迁移 032），同控制器不同工作区复用同标签时各自触发一次，不互相吞并；
  - `cleanup` 本地同样可用：按该条配置的标签 × 仓库删除标签后删配置行；不同工作区复用同标签名但绑定不同仓库互不干扰；
  - 重名文案沿用 `label name already exists: 标签名`（E11000 收敛同文案）。
- `issues-event-handler.ts` `prepareWorkspace`（284~322 行）按 `controller.type` 分支：
  - 云电脑：现状不变（RUNNING 校验 → 复用已有工作区 → 必要时 `cloudHostGithubService.createOperation` setup / clone，349 行）；
  - 本地：控制器 `status === 'online'` 校验 → 读取联动配置 `controllerWorkspaceId` → 校验工作区存在且属于控制器 → 直接 `markWorkspaceReady`（`PENDING_INSTANTIATE`，跳过 setup operation / clone / GitHub 工作负载）；
  - 本地失败原因明确（`LOCAL_WORKSPACE_NOT_READY` / `LOCAL_CONTROLLER_OFFLINE`），**不自动 clone、不降级**；
  - 触发记录创建时把 `controllerWorkspaceId` 复制到 `IssueWorkflowTrigger.workspaceId`，`tenantId` 继承联动配置；
  - `resolveWorkspace`：优先 `Controller.workspaceId`（本地注册时由 ControllerKey 带入的资源工作区）；为空时用联动配置的租户 / 工作区上下文兜底；
  - `instantiateWorkflow` 及后续链路与控制器类型无关，零改动。
- 清理：删除单条配置时，本地按该配置（标签 × 仓库）best-effort 删除仓库标签后删配置行（404 视为成功、失败不阻断）；云电脑保持仅删配置行、标签保留（行为零变化）。本地控制器解绑 / 删除时 `cleanup` + `deleteByController` 清理联动配置与标签（best-effort，失败仅告警）；云电脑销毁原清理不变。
- 前端：本地控制器配置页新增「GitHub」入口，仅展示 `CloudHostIssuesLinkageSection`（不含「GitHub 项目设置」按钮）；表单新增「项目工作区」下拉（必填）+ 仓库选择器收口为**单选**；列表项补充展示绑定工作区名称；云电脑 GitHub 入口保持「GitHub 项目设置 + Issues 联动（多选仓库）」现状。

## 6. 技术决策

### 6.1 决策列表

| # | 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 契约扩展方式 | 重命名字段 | 新增通用字段 + 旧字段 deprecated | B | 避免破坏性变更，旧前端不崩（Issue 本地化原则） |
| D2 | 联动配置命名 | 本期重命名 ControllerIssuesLinkage | 保留 CloudHostIssuesLinkage | B | 控制改动面；语义泛化先行，重命名另评估 |
| D3 | 标签唯一性维度 | 沿用 (controllerId, labelNameLower) | (controllerId, controllerWorkspaceId, labelNameLower) | B | 本地多项目复用同标签名是刚需；云主机 null 值保持原语义 |
| D4 | 版本字段落点 | 仅前端拼装 | Controller.agentGearVersion（通用 AgentGearVersion 类型） | B | 服务端权威、失败降级统一；不含云专属 autoUpdateIntervalMinutes |
| D5 | 本地升级方式 | 远程下发 agent-gear:upgrade | 仅展示 + 手动升级命令 | B | 本地进程退出无人拉起（Issue 明确不做远程升级） |
| D6 | 本地 Issues 工作区 | 自动 clone | 仅绑定已存在工作区（1 仓库 + 1 工作区） | B | 本地无云上编排能力；失败明确不降级（Issue 结论） |
| D7 | configureFromRepo 门禁 | 静默放行全部类型 | 仅 cloud + local，错误文案明确支持范围 | B | github 等类型本期不动；文案可诊断 |
| D8 | 索引替换策略 | 直接删旧建新 | 先建后删幂等迁移（031 标签唯一索引、032 触发幂等索引同名替换） | B | 避免线上唯一性真空与冲突（迁移 010/029 先例） |
| D9 | host 解析 | 各查询各自分支 | 统一 resolveHostForWorkspace | B | 三查询口径一致，减少漂移 |
| D10 | Git 提交人 | 服务端补逻辑 | 零逻辑改动 + 测试锁定 + 文档同步 | B | 现状已对任意控制器生效（F5），仅口径需修正 |
| D11 | 本地解绑清理 | 仅删配置行 | cleanup 标签 + deleteRepoScopedByController | B | 与云电脑销毁口径对齐，避免残留标签 / 孤儿配置 |
| D12 | 版本门禁 | 新增常量 | 沿用 REPO_KNOWLEDGE_BASE_MIN_AGENT_GEAR_VERSION(2.19.0) / REPO_TEMPLATE_MIN_AGENT_GEAR_VERSION(2.18.0) | B | 扫描能力门禁已存在，无需新口径 |
| D13 | 触发幂等键维度 | 仅 controller + repo + label + issue | 追加 `linkageId`（每条联动配置各自幂等） | B | 开放同控制器多工作区复用同标签后，旧键会静默吞掉另一工作区；云电脑标签唯一天然一条，语义不变 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | agent-gear 版本门禁 | 知识库扫描 ≥2.19.0；工作流模板扫描 ≥2.18.0；低版本优雅降级 |
| 依赖 | GitHub 账号 / 安装授权 | Issues 联动沿用既有授权快照与标签同步 |
| 依赖 | 已存在项目工作区 | 本地 Issues 联动唯一工作区来源 |
| 约束 | 云主机零行为变化 | 所有云路径回归保持绿 |
| 约束 | agent-controller 零改动 | 扫描 / 中继 / 事件协议均沿用 |
| 约束 | 服务端类型校验权威 | 前端隐藏只是展示收敛 |
| 约束 | 迁移幂等 + 先建后删 | 生产 autoIndex=false 兜底 |

## 7. 项目结构

```
z-agent-gear/
├── contracts/
│   ├── knowledge-base.graphql          # RepoKnowledgeBaseHost/RepoKnowledgeBase + controllerId/controllerName，旧字段 deprecated
│   ├── cloud-host.graphql              # CloudHostIssuesLinkage(+Input) + controllerWorkspaceId
│   ├── agent-controller.graphql        # Controller.agentGearVersion + AgentGearVersion 类型
│   └── workflow.graphql                # configureFromRepo 错误文案
├── servers/agent-api/src/
│   ├── services/
│   │   ├── repo-knowledge-bases.ts     # listHosts 本地候选 + resolveHostForWorkspace + buildCache 身份
│   │   ├── agent-gear-version.ts       # 零改动（复用）
│   │   ├── cloud-host-issues-linkage.ts# requireSupportedController + 本地校验 + cleanup
│   │   ├── session.ts                  # 零逻辑改动（补测试）
│   │   └── workflow/
│   │       ├── configured.ts           # configureFromRepo 放开 local + 解绑级联
│   │       ├── repo-templates.ts       # 零改动
│   │       └── issues-event-handler.ts # prepareWorkspace 分支 + 本地失败原因 + 触发记录 workspaceId
│   ├── graphql/resolvers/
│   │   ├── agent-controller.ts         # Controller.agentGearVersion 派生
│   │   └── knowledge-base.ts           # 新通用字段装配
│   └── migrations/
│       ├── 031-issues-linkage-workspace-label-index.ts  # 标签唯一索引先建后删
│       └── 032-issue-trigger-linkage-index.ts           # 触发幂等键追加 linkageId（同名替换）
├── apps/agent-web/src/
│   ├── pages/ControllerConfigPage.tsx  # 工作流/GitHub tab 放开 local + 顶部版本卡
│   ├── components/
│   │   ├── cloud-host/RepoWorkflowSection.tsx        # controller + 可选 cloudHost
│   │   ├── cloud-host/CloudHostIssuesLinkageSection.tsx # 工作区下拉 + 仓库单选
│   │   ├── knowledge/RepoKnowledgeBaseSection.tsx    # 候选分组与文案
│   │   └── settings/GitSettingsSection.tsx           # 文案修正
│   └── graphql/{types.ts,queries.ts}   # 契约同步
└── docs/
    ├── product/draft/20261129-local-controller-feature-parity.md
    ├── engineering/proposals/20261129-feat-local-controller-feature-parity.md
    └── knowledges/domain/              # 领域模型同步（同分支同 PR）
```

## 8. 测试策略

### 8.1 测试覆盖要求

- TDD 红-绿-重构：每项能力先补锁定测试（红）再实现（绿）；云主机回归用例全程保持绿。
- 单元测试覆盖率 ≥ 80%（沿用仓库基线）。
- API 测试覆盖：知识库四查询、configureRepoWorkflow、Issues 联动 CRUD、controllers.agentGearVersion。
- E2E 覆盖：本地控制器 5 项能力端到端各至少 1 条 + 云主机关键路径回归。

### 8.2 测试类型

| 类型 | 工具 | 覆盖范围 |
|------|------|---------|
| 单元测试 | vitest（servers/agent-api、apps/agent-web） | 服务层分支、校验、派生字段、前端组件 |
| 契约测试 | schema 双写守卫 | knowledge-base / cloud-host / agent-controller 新旧字段并存 |
| 迁移测试 | 迁移单测 | 031 幂等、先建后删、重复执行；032 同名索引替换、重复执行幂等、同控制器双配置各自插入 |
| API 测试 | tests/api | 本地 / 云双口径查询与错误文案 |
| E2E | tests/e2e | 本地控制器 5 能力 + 云主机零回归 |

### 8.3 用例矩阵（按能力）

- **仓库知识库**：`repo-knowledge-bases.test.ts`——云主机候选零回归、本地候选（在线 / 离线过滤 / 版本不足 / 多工作区）、本地扫描成功、缓存命中、错误口径（`Workspace not found` / `repo knowledge base scan failed`）；契约 schema 新旧字段并存；前端 `RepoKnowledgeBaseSection` 本地候选与版本门禁；E2E 本地工作区展开仓库知识库。
- **项目工作流模板**：`configured.test.ts`——本地允许、github 拒绝、云零回归；`repo-templates.test.ts`——本地在线 / 离线 / 版本不足；`ControllerConfigPage.test.tsx`——本地渲染工作流 tab、新建工作区自动检测弹窗、默认工作区、版本提示；`RepoWorkflowSection.test.tsx`——云 / 本地状态与工作区选择、云电脑 cloudHost=null 不误判本地；E2E 本地检测 `.zag/workflow/templates` 并配置。
- **Git 提交人**：`session.test.ts`——本地 + Worktree 下发 committer、非 Worktree 不下发；worktree-handler 本地模式写入提交人 / 共同作者；前端文案测试；E2E 本地 Worktree 提交作者符合设置。
- **版本展示**：resolver 测试——当前 / 最新版本、升级可用、最新版本不可用降级；前端——顶部信息卡、复制命令、无「立即升级」；云主机版本区块回归。
- **Issues 联动**：`cloud-host-issues-linkage.test.ts`——本地允许、工作区必填 / 越权 / 不存在、多仓库拒绝、同控制器不同工作区复用同标签允许、同工作区同标签拒绝、云零回归、cleanup、删除单条（本地按标签 × 仓库清标签且失败不阻断 / 云仅删行不删标签）；`issues-event-handler.test.ts`——本地在线 + 工作区存在直接实例化、本地离线 / 工作区缺失明确失败、云自动 clone 零回归；`IssueWorkflowTrigger` 租户 / 工作区归属与 `linkageId` 幂等维度（T-LIEH5 同仓库同标签两条联动配置各自创建）；迁移 032（T-MIG32 同名索引替换、幂等、双配置插入 / 同配置 11000）；前端本地 GitHub tab / 工作区选择 / 仓库单选 / 删除确认文案 / 云 tab 回归；E2E 本地 Issue 打标签触发工作流。
- **回归**：云电脑全部相关用例保持绿；`type=github` 行为不变用例。

## 9. 部署方案

### 9.1 环境规划

| 环境 | 用途 | 部署方式 |
|------|------|---------|
| 开发 / 测试 | Aspire 本地编排（MongoDB + Redis + 全服务） | `aspire start` |
| 生产 | 既有部署管线 | agent-api / agent-web 发布；迁移 031（标签唯一索引先建后删）与 032（触发幂等键同名替换）随 agent-api 启动执行 |

发布顺序与兼容：

1. 契约先行合入（schema 双写守卫绿）；
2. agent-api（含迁移 031：先建新唯一索引、后删旧索引；迁移 032：`uniq_issue_workflow_trigger` 同名替换为含 `linkageId`，均不回填存量）；
3. agent-web（新字段消费 + 文案）；
4. agent-gear 无需升级（零改动）；本地低版本走既有降级口径。

回滚：索引迁移可反向补建旧索引（幂等）；契约字段为增量，回滚无破坏。

### 9.2 配置管理

- 零新增环境变量；沿用 `AGENT_GEAR_REGISTRY_URL` / `AGENT_GEAR_VERSION_REFRESH_INTERVAL_MS`（最新版本服务）与既有版本门禁常量。
- 迁移 031 / 032 编号需与并行需求协调（当前基线 agent-api 迁移已占用至 030）。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] Contract 评审通过（knowledge-base / cloud-host / agent-controller / workflow 增量 + schema 双写守卫）
- [ ] 领域模型已同步更新（30-控制器 / B0-知识库 / 60-工作流 / A0-GitHub集成 / 40-云资源与Harness / 02-上下文地图）
- [ ] 代码实现完成（服务端 + 前端，agent-controller 零改动）
- [ ] 单元测试覆盖达标（≥80%，含迁移 031/032 幂等测试）
- [ ] API 测试通过（本地 + 云双口径）
- [ ] E2E 测试通过（本地 5 能力 + 云零回归）
- [ ] 云主机相关既有用例全程保持绿

## 11. 相关文档

- [关联 PRD] docs/product/draft/20261129-local-controller-feature-parity.md
- [需求来源] https://github.com/Deliay/z-agent-gear/issues/613
- [关联 Contract] contracts/knowledge-base.graphql、contracts/cloud-host.graphql、contracts/agent-controller.graphql、contracts/workflow.graphql
- [开发规范] docs/engineering/common-rules.md、docs/engineering/backend-rules.md、docs/engineering/frontend-rules.md
- [领域模型] docs/knowledges/domain/30-控制器、B0-知识库、60-工作流、A0-GitHub集成、40-云资源与Harness、02-上下文地图
- [相关提案] 20261116-feat-knowledge-base-repo-built-in.md、20261107-feat-workflow-template-project-persistence.md、20261029-feat-commit-author-settings-optimization.md、20261025-feat-github-issues-workflow.md、20261117-feat-cloud-agent-gear-upgrade-optimization.md

## 附录 A：代码事实核对（F1~F12）

| # | 结论 | 事实依据 |
|---|---|---|
| F1 | listHosts 仅查 RUNNING 云电脑 | `services/repo-knowledge-bases.ts:421-432`（status RUNNING、workspaceId≠null、deletedAt null） |
| F2 | 版本门禁与缓存键 | 同文件 :28 `REPO_KNOWLEDGE_BASE_MIN_AGENT_GEAR_VERSION='2.19.0'`；:35 `repo-knowledge-bases:ws:{workspaceId}` EX 300；`knowledge-bases:scan:{requestId}` EX 60 读后即删 |
| F3 | configureFromRepo 拒绝非云 | `services/workflow/configured.ts:341-343`；快照落库 :361-363；`deleteRepoScopedByController` :370-373 |
| F4 | 模板扫描不区分类型 | `services/workflow/repo-templates.ts:14`（2.18.0）、:192（online + 版本）；前端镜像 `apps/agent-web/src/lib/repo-workflow.ts:5` |
| F5 | committer 任意控制器下发；2.12.0/2.13.0 非代码常量 | `services/session.ts:598-610` 无 type 门禁；`GitSettingsSection.tsx:50/144`「仅对云电脑环境生效」；2.12.0/2.13.0 仅契约注释（agent-session-websocket.md:1321）与文档基线，硬门禁为 `MIN_HARNESS_WORKER_VERSION='2.17.1'` |
| F6 | 最新版本服务与云版本字段 | `services/agent-gear-version.ts:126`、Redis `agent-gear:latest-version`；`cloud-host.graphql:67-73` CloudHostAgentGearVersion；`agent-controller.graphql:33-40` Controller.version |
| F7 | 联动模型与触发链路 | 模型唯一索引 `uniq_cloud_host_issues_linkage_label {controllerId,labelNameLower}`（迁移 010 建立）；`requireCloudController` 限 cloud（cloud-host-issues-linkage.ts:164-171）；`prepareWorkspace` 要求 RUNNING + 自动 clone（issues-event-handler.ts:284-349）；IssueWorkflowTrigger.workspaceId 已存在，但唯一键不含联动配置维度（迁移 032 追加 linkageId） |
| F8 | 前端 tab 门控 | `ControllerConfigPage.tsx:283/567-572`（cloudHost 非空门控，与 type==='cloud' 等价）；`RepoWorkflowSection.tsx:24/53/72-74` 强依赖 cloudHost.status/defaultWorkspace |
| F9 | 契约文件面 | contracts/ 共 47 文件，本期改 4 个 |
| F10 | 迁移惯例 | `servers/agent-api/src/migrations/`（001~030 历史；本期新增 031/032）；raw createIndex 幂等、先建后删（010/029 先例） |
| F11 | 本地 agent-gear 现版本 | 2.24.0（已支持 committer / coAuthor 字段），低版本忽略未知字段优雅降级 |
| F12 | 知识库只读语义零变化 | 折叠懒加载、front matter 表格、错误文档标记、重新检测均为知识库优化一/二期口径，本期不动 |
