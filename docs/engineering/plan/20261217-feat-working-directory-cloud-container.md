---
description: 命名区分（Issue #482）实现计划——从已评审 PRD v1.1 与技术提案 v1.1 拆解 contract / backend / frontend / infra / qa 任务：ControllerWorkspace→WorkingDirectory 全链路更名与兼容窗口、WorktreeMode WORKSPACE→WORKING_DIRECTORY、CloudHost 默认工作目录字段、Issues 联动/知识库/控制面与工作流 MCP 兼容、云电脑→云容器/容器运行时实例文案与术语统一、Expand-Migrate-Contract 迁移 046/047、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 命名区分（工作目录 / 云容器） - 实现计划

**功能名称**：命名区分：工作目录与云容器（Issue #482）
**关联提案**：[[../proposals/20261217-feat-working-directory-cloud-container.md]]
**关联 PRD**：[[../../product/draft/20261217-working-directory-cloud-container.md]]
**计划版本**：v1.0
**创建日期**：2026-12-17
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261217-working-directory-cloud-container`
**主 PR**：[Deliay/z-agent-gear#838](https://github.com/Deliay/z-agent-gear/pull/838)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已同步更新 24 个领域模型文件（`00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`20-工作区/00,01`、`30-控制器/00,01`、`40-云资源与Harness/00,01`、`50-会话与交互/00,01`、`60-工作流/00,01`、`70-模型网关/00`、`80-计费与计量/00,01`、`A0-GitHub集成/00,01`、`B0-知识库/00,01`、`C0-工作群组/00,01`、`E0-资源进程域/00,01`）。本计划**不新增领域事实**；实现期以代码为准复核，若发现领域模型不一致以代码为准回写；同一 PR 落实审核待确认事项 2（`30-控制器/00-上下文概览.md` L132 旧操作名与 L135-L136 重复契约行修正）。

> 本计划是 [[../proposals/20261217-feat-working-directory-cloud-container.md]]（技术方案 v1.1，已评审通过）与 [[../../product/draft/20261217-working-directory-cloud-container.md]]（PRD v1.1）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约目标形态、数据模型口径以技术方案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、子项目任务（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20261217-feat-working-directory-cloud-container-api-spec.md]]（本计划 §5 / §3.5 引用；实现完成后落地于 `tests/api/src/agent-api/working-directory-cloud-container.test.ts` 与 `working-directory-cloud-container-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.1 与技术提案 v1.1 拆解为可执行任务，落地以下六组改动：

1. **术语与工程命名统一（contract + backend + frontend）**：控制器上的目录 / Git 项目统一为 `WorkingDirectory` / `workingDirectoryId` / 集合 `workingdirectories`；租户协作边界 `Workspace` / `workspaceId` / `resourceWorkspaceId` 保持不变；产品实体 `CloudHost` 保留代码标识，展示称谓统一为「云容器」，底层 `CloudContainer` 在后台与文档统一标注「容器运行时实例」；会话当前执行所在路径展示为「运行目录」（字段 `cwd` / `worktreePath` 不变）。
2. **GraphQL 契约目标形态与兼容窗口（contract）**：新增 canonical 查询/变更/类型/字段/参数；旧名以 `@deprecated` 别名共存；被改名的非空入参在窗口内降级为可选 `ID`，统一「恰好其一 / 同值兼容 / 冲突与缺失报 `BAD_USER_INPUT`」；旧枚举值 `WORKSPACE` 归一为 `WORKING_DIRECTORY`。
3. **后端双层兼容与数据迁移（backend + infra）**：`agent-api` 新增 `WorkingDirectory` 兼容服务层（新旧集合/字段双读双写、旧别名归一、旧 GraphQL 别名错误文案兼容）；迁移 `046/047` 按 Expand-Migrate 完成集合复制、字段回填、枚举归一与索引创建（`047` 受 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true` 门控，仅在全部实例升级后执行）；清理阶段 `048` 延后到兼容窗口结束后执行。
4. **MCP 与平台工具（backend）**：控制面 MCP `projectWorkspaceId` → `workingDirectoryId`（输入/输出兼容与 `WORKING_DIRECTORY_NOT_FOUND` 独立错误码）；工作流管理 MCP 三个实例化工具 `workspaceId` → `workingDirectoryId`（`anyOf` 兼容）；工作组编排者 MCP `role_create.worktree_mode` 枚举新增 `WORKING_DIRECTORY` 并兼容 `WORKSPACE`；工具描述、提示词与错误文案术语同步。
5. **前后台界面与规范文档文案（frontend + docs）**：`agent-web`、`admin-web` 全量替换旧称（含通知/错误映射/空态/确认弹窗/提示词），`agent-web` 视图切换为 canonical GraphQL 操作；现行设计规范、README 与领域模型文档同步；历史归档/已发布文档不改写。
6. **测试与验收（qa）**：后端单测/契约守卫/迁移测试、L1 GraphQL codegen 守卫、L2 前端 unit + browser 测试、L3 独立 API 集成测试 spec（`API-WDC1~31`）与 L4 E2E 文案/路径回归更新，确保「零行为回退」。

### 1.2 在范围

- **契约**：`contracts/*.graphql`（工作目录核心、首页、会话、工作流、工作组、云容器、知识库、控制器注释）、`contracts/control-plane-mcp.md`、WebSocket/内部协议契约术语注释与 `contracts/admin-*.graphql` 注释（无 schema 结构变更的保持注释级同步）。
- **后端**：`servers/agent-api`（主体：模型/迁移/服务/GraphQL schema 与 resolver/兼容层/提示词）、`servers/admin-api`（展示文案与错误文案）、`servers/cloud-controller`（用户可见错误文案与注释，代码标识/协议不变）、`packages/agent-controller`（用户可见文案与注释，协议/环境变量键不变）；`servers/controller-api` 经审计确认零代码改动（仅契约文档术语同步）。
- **前端**：`apps/agent-web`（GraphQL 操作与生成类型、组件文案与重命名、错误映射与测试）、`apps/admin-web`（后台展示文案与测试）。
- **数据**：新增 `workingdirectories` 模型/集合；受影响的 `sessions` / `workflowinstances` / `configuredworkflows` / `issue_workflow_triggers` / `cloudhosts` / `cloud_host_issues_linkages` / `workgroups` / `workgroupmembers` 字段与索引双写兼容；迁移 `046-working-directory-expand`、`047-working-directory-migrate`；清理迁移 `048-working-directory-contract` 只在兼容窗口结束后的清理 PR 落地。
- **文档**：本实现计划、独立 API spec、`docs/knowledges/domain/30-控制器/00-上下文概览.md` 两处回写、`docs/engineering/design/20261130-design-system-spec.md` / `20261130-pages-and-ia-spec.md` / `20261130-mobile-minimal-core-spec.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/frontend-testing-architecture.md`、`packages/agent-controller/README.md` 术语同步。
- **测试**：上述各子项目单测/契约守卫/迁移测试、前端 L1 codegen + L2 unit/browser、`tests/api` 新增独立套件（实现 `20261217-feat-working-directory-cloud-container-api-spec.md`）、`tests/e2e` 既有文案/选择器断言回归更新与 `@smoke` 回归。

### 1.3 不在范围

- 租户工作区 `Workspace`（`workspaces` / `workspacemembers` / `tenantmembers` / PAT `workspaceIds` / `x-workspace-id` / `applyTenantScope` / `applyWorkspaceScope` 插件语义）的模型、接口、权限与命名变更（保持不变）。
- `CloudHost` / `cloudhosts`、`CloudContainer` / `cloudcontainers` 的代码标识、GraphQL 类型名与内部 REST/Socket.IO 字段/频道重命名（仅产品称谓与展示文案变化；`CloudHost.workspaceId` 继续映射 `resourceWorkspaceId` 租户工作区语义）。
- 工作负载、计费规则、状态机、权限模型、资源进程域、Worktree 生命周期与 Git 行为变更（严格零行为变化）。
- 执行侧跨版本协议/环境变量键改名：`HarnessSecret.defaultWorkspace`、`git:worktree:list` 的 `workspacePath`、`ZAG_DEFAULT_WORKSPACE`、PTY claims / `pty:open` 的 `workspaceId` 等显式豁免，保持原名。
- 历史已归档/已发布的产品方案、技术提案、验收报告与历史计费台账/凭证描述追溯改写（历史档案保留原文；用户自定义名称/标题/路径不强制替换）。
- 兼容别名/旧字段/旧集合/旧枚举在兼容窗口内不删除（清理属于窗口结束后的独立清理 PR，见 §8 裁决 C4）。
- 新服务、新依赖或新必填环境变量；新增 Redis 频道或修改既有频道名。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与双写守卫<br/>contracts/*.graphql 新名 + 旧别名<br/>agent-api 手写 schema 同步先红"]
    P1["Phase 1 数据模型与兼容层<br/>WorkingDirectory 模型 + 旧集合/字段双读双写<br/>迁移 046/047 + 模型/迁移测试先红"]
    P2["Phase 2 agent-api 业务与 GraphQL<br/>服务与 resolver 领航、兼容归一<br/>工作目录/会话/工作流/工作组/云容器/知识库/MCP"]
    P3["Phase 3 admin-api / cloud-controller / agent-controller 文案"]
    P4["Phase 4 agent-web / admin-web<br/>codegen + 操作/组件/文案 + L2 测试先红"]
    P5["Phase 5 QA 收口<br/>API spec 落地 + E2E 回归 + 规范/领域回写 + 上线单核对"]

    P0 --> P1
    P0 --> P4
    P1 --> P2
    P2 --> P4
    P2 --> P5
    P3 --> P5
    P4 --> P5
```

- **契约先行（Phase 0）**：先落地 `contracts/*.graphql` canonical 命名与旧别名，并同步 `servers/agent-api/src/graphql/schemas/*.ts` 双写；更新/新增契约守卫测试（先红），通过 `pnpm --dir apps/agent-web run graphql:codegen` / `pnpm --dir apps/admin-web run graphql:codegen` 生成类型，`graphql:check` + `build` 为 L1 硬门禁。
- **数据模型与兼容层先行（Phase 1）**：`WorkingDirectory` 模型、旧字段双写 schema、迁移 `046/047` 在 Phase 2 服务实现前落地；`autoIndex=false` 部署所需新索引由迁移创建（见 §6）。
- **业务收口（Phase 2）**：`agent-api` 统一走 `WorkingDirectoryService` + `working-directory-alias.ts` / `working-directory-compat.ts`；resolver/服务薄层不改领域语义。MCP 与知识库同步在同一 Phase 完成。
- **文案子项目可并行（Phase 3）**：`admin-api` / `cloud-controller` / `agent-controller` 与 `agent-api` 无构建依赖，契约 Phase 0 后可并行；`controller-api` 零代码改动仅做审计确认。
- **前端依赖 Phase 0 + Phase 2（Phase 4）**：前端只消费 canonical 操作（旧别名仅服务端兼容层存在），运行依赖新后端；代码生成文件禁止手改，必须由 `graphql:codegen` 重建。
- **发布顺序（§7.1）**：`agent-api`（含 046 迁移与兼容双写；047 受开关门控在全量升级后执行）→ `controller-api`（无代码变更，按需刷新）→ `cloud-controller` / `agent-gear`（文案刷新）→ `admin-api` → `admin-web` / `agent-web`。兼容开关默认 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=false`（写旧值），全部 agent-api 实例升级后再翻 `true`（见 §7 / §6）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`重命名` = `git mv` 后修改。无改动子项目显式标注「零改动」并给理由。测试文件与实现文件同目录同名 `*.test.ts(x)` 原则上一并更新（下文按模块列出关键测试文件，其余同模式同步更名/断言）。

### 3.1 contract

文件命名裁决见 §8 C3：**保持 `contracts/controller-workspace.graphql` 文件名不变**（提案 §9 已锁定引用，避免破坏已评审文档链接与 codegen 守卫路径），但文件内类型/字段/操作全部切换为 canonical `WorkingDirectory` 命名，旧名以下列 `@deprecated` 别名保留到兼容窗口结束。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/controller-workspace.graphql` | 修改 | 头部说明更新为「工作目录（Working Directory，原 ControllerWorkspace）」。canonical：`type WorkingDirectory { id userId controllerId name path isEnabled isGitRepo defaultBranch createdAt updatedAt }`、`type WorkingDirectoryWorktree { path branch sessions sessionCount }`、`input CreateWorkingDirectoryInput { controllerId path }`、`Query.workingDirectories(controllerId: ID!)`、`Query.visibleWorkingDirectories`、`Query.workingDirectoryWorktrees(controllerId, workingDirectoryId)`、`Query.detectGitRepo(controllerId, workingDirectoryId)`、`Query.browseFolder`、`Query.getHomeDirectory`；`Mutation.createWorkingDirectory / deleteWorkingDirectory / clearWorkingDirectories / toggleWorkingDirectory / setWorkingDirectoryDefaultBranch / initGitRepo(controllerId, workingDirectoryId) / deleteWorktree(controllerId, workingDirectoryId, worktreePath) / createFolder`。兼容别名（`@deprecated`，映射同一服务）：`ControllerWorkspace`、`WorkspaceWorktree`、`CreateWorkspaceInput`、`controllerWorkspaces`、`workspaces`、`workspaceWorktrees`、`createWorkspace`、`deleteWorkspace`、`clearWorkspaces`、`toggleWorkspace`、`setWorkspaceDefaultBranch`；`detectGitRepo` / `initGitRepo` / `deleteWorktree` / `workspaceWorktrees`（及 canonical `workingDirectoryWorktrees`）同时暴露新参数 `workingDirectoryId: ID` 与旧参数 `workspaceId: ID`（窗口内可选，服务入口按 §3.1.4 required 归一规则：仅新/仅旧/同值放行，冲突或都缺失 `BAD_USER_INPUT`）。`browseFolder` / `getHomeDirectory` / `createFolder` / `FolderEntry` / `GitRepoInfo` / `DeleteWorktreeResult` 名称行为不变。旧查询/旧 mutation 返回值类型使用旧别名类型，canonical 操作返回 `WorkingDirectory` / `WorkingDirectoryWorktree`；旧别名类型字段全部 `@deprecated` 标注并映射同一对象。 | 提案 §3.1.1 / §3.1.4；D1/D4 |
| `contracts/home.graphql` | 修改 | `HomeOverview.workingDirectories: [WorkingDirectory!]!` 为新字段；`HomeOverview.workspaces: [ControllerWorkspace!]! @deprecated(reason: "use workingDirectories")` 保留同一实现；注释更新为「工作目录（原项目工作区）」。`extend type WorkingDirectory { worktrees: [WorkingDirectoryWorktree!]! }` 与旧 `extend type ControllerWorkspace { worktrees: [WorkspaceWorktree!]! }` 双写（惰性字段，仅选择时展开）；`WorkspaceContext.myWorkspaces` 等租户工作区字段不变。 | 提案 §3.1.1 / §3.1.2；代码事实 F1 |
| `contracts/agent-session.graphql` | 修改 | 新增 `type WorkingDirectoryArchiveImpact { sessionCount: Int! }` 与 `Mutation.workingDirectoryArchiveImpact(id: ID!): WorkingDirectoryArchiveImpact!`；旧 `WorkspaceArchiveImpact` / `workspaceArchiveImpact` 作为 `@deprecated` 别名映射同一实现。`Session` 新增 `workingDirectoryId: ID`（旧契约未透出 `controllerWorkspaceId`，无旧字段别名；DB 旧字段兼容在服务端处理）。`CreateSessionInput`：`workingDirectoryId: ID` 与旧 `workspaceId: ID @deprecated` 均可选（窗口规则见 §3.1.4）；`listHistorySessions` / `importHistorySessions` 参数同样同时暴露 `workingDirectoryId: ID` 与旧 `workspaceId: ID`（均可选，归一规则一致）。`SessionReadOnlyReason.WORKSPACE_MISSING` 与 `GitErrorCode.WORKSPACE_SHARED` **枚举值不变**（见 §8 C1），仅同步注释文案；`Session.cwd` 为「运行目录」展示口径注释更新；`CloudHost` 引用字段/错误说明按 proposal 文案更新但类型引用关系不变。 | 提案 §3.1.2 / §3.1.4 / §3.1.3；C1 |
| `contracts/workflow.graphql` | 修改 | `ConfiguredWorkflow.sourceWorkingDirectoryId: ID` 新增、旧 `sourceWorkspaceId: ID @deprecated` 保留同值；`WorkflowContinuation.fromWorkingDirectoryId: ID!` / `toWorkingDirectoryId: ID!` 新增、旧 `fromWorkspaceId` / `toWorkspaceId` 保留 `@deprecated` 同值；`WorkflowInstance.workingDirectoryId: ID!` 新增、旧 `workspaceId: ID! @deprecated` 映射同值；`WorkflowInstance.workingDirectory: WorkingDirectory` 新增、旧 `workspace: ControllerWorkspace @deprecated` 保留同一 loader 结果。输入/查询参数：`ConfigureRepoWorkflowInput.workingDirectoryId: ID` + 旧 `workspaceId: ID @deprecated`（窗口二选一归一）；`InstantiateWorkflowInput.workingDirectoryId: ID` + 旧 `workspaceId: ID @deprecated`；`ContinueWorkflowInstanceInput.workingDirectoryId: ID` + 旧 `workspaceId: ID @deprecated`；`repoWorkflowTemplates(workingDirectoryId: ID, workspaceId: ID)`；`workflowInstances(workingDirectoryId: ID, workspaceId: ID, controllerId, archived, first, after)`（旧 workspaceId 保留兼容；二者均可选：皆缺失表示不按目录过滤，不作 `BAD_USER_INPUT`，仅冲突双传报 `BAD_USER_INPUT`，见 §3.1.4 可选参数规则）；`resourceWorkspaceId` / `WorkflowTemplate.resourceWorkspaceId` 等租户工作区语义字段**原样保留**；错误说明「工作区不存在」→「工作目录不存在」等文案同步。 | 提案 §3.1.2 / §3.1.4 |
| `contracts/workgroup.graphql` | 修改 | `WorkgroupProjectWorkspace` → `WorkgroupWorkingDirectory`（新类型，字段 id/name/path/controllerName），`Workgroup.workingDirectory: WorkgroupWorkingDirectory` 新增、旧 `projectWorkspace: WorkgroupProjectWorkspace @deprecated` 保留同值。`CreateWorkgroupInput`：`workingDirectoryId: ID` 与旧 `controllerWorkspaceId: ID @deprecated` 均可选并按 §3.1.4 归一；`Workgroup.workspaceId` 仍为租户工作区不变（`Workgroup` GraphQL 契约不强增 `workingDirectoryId` 读字段；目录信息经 `workingDirectory` 读投影提供，模型字段为 `workingDirectoryId`，详见 §3.2）。`enum WorkgroupMemberWorktreeMode` 增加 `WORKING_DIRECTORY`，旧 `WORKSPACE @deprecated(reason: "use WORKING_DIRECTORY")` 窗口内保留并归一；描述文案改为「直接工作目录」。错误口径注释：`worktree path is not managed by this working directory` 替换旧 `workspace` 文案；`global workspace is read-only` 等租户工作区文案不变。 | 提案 §3.1.2 / §3.1.4 / §3.2；C1 |
| `contracts/cloud-host.graphql` | 修改 | 头部与字段描述「云电脑 / 云主机」统一改为「云容器」（`CloudHost` 类型名/字段名 `cloudHosts` / `createCloudHost` 等保持）；`CloudHost.workspaceId: ID!` 注释明确映射租户工作区 `resourceWorkspaceId` 且**保持不变**；新增 `CloudHost.workingDirectoryId: ID`、`defaultWorkingDirectory: String!`、`hasDefaultWorkingDirectory: Boolean!`；旧 `defaultWorkspace: String! @deprecated`、`hasDefaultWorkspace: Boolean! @deprecated` 保留别名同值。`CloudHostIssuesLinkage` / `CloudHostIssuesLinkageInput` 新增 `workingDirectoryId: ID`，旧 `controllerWorkspaceId: ID @deprecated` 窗口内保留并归一；本地必填/云容器 null 语义不变；注释术语同步（工作区→工作目录）。 | 提案 §3.1.2 / §3.1.3 |
| `contracts/knowledge-base.graphql` | 修改 | `RepoKnowledgeBaseHost.workspaceId` → `workingDirectoryId: ID!`、`workspaceName` → `workingDirectoryName: String!`（旧字段保留 `@deprecated` 别名同值）；`RepoKnowledgeBase.workspaceId` → `workingDirectoryId: ID!`（旧字段保留 `@deprecated` 同值）；`repoKnowledgeBases(workingDirectoryId: ID, workspaceId: ID, refresh: Boolean)` 双参数兼容（窗口规则见 §3.1.4）；`id` 编码注释 `repo:<workingDirectoryId>:<source>:<encodeURIComponent(folder)>`；错误描述 `Workspace not found` → `Working directory not found`；缓存键注释 `repo-knowledge-bases:wd:{workingDirectoryId}`（兼容读旧 `ws:` 键）；类型名 `RepoKnowledgeBase*` 保留（代码标识不做破坏性改名）；`KnowledgeBase` 模型/契约里的租户 `workspaceId` 保持语义不变。 | 提案 §3.1.2 / §4.3 / §6.4；B0 领域模型 |
| `contracts/agent-controller.graphql` | 修改（仅注释/描述） | `云主机/云电脑` 注释术语改为 `云容器`（`Controller.resourceScopeCapabilities` 等 schema 结构零变化）；明确控制器 `workspaceId` 仍是租户工作区。 | 提案 §1.3 / §3.2 |
| `contracts/control-plane-mcp.md` | 修改 | `workspaceId` 永远指租户工作区（PAT allowlist）；`projectWorkspaceId` → `workingDirectoryId`（`list_sessions` / `get_session_summary` / `get_workflow_run` 输出，`create_session` / `trigger_workflow` 输入）；更新 §3 表、§3.1「`workingDirectoryId` 落 `CreateSessionInput.workingDirectoryId` / 会话 `workingDirectoryId`，租户 `workspaceId` 落会话 `workspaceId`」、§3.2；增加兼容窗口说明（输入 JSON Schema 同时暴露可选新/旧参数并用 `anyOf` 二选一，同值兼容、冲突/缺失 `VALIDATION_ERROR`；输出窗口内同时包含 canonical `workingDirectoryId` 与 deprecated `projectWorkspaceId` 同值）；§4 错误表新增 `WORKING_DIRECTORY_NOT_FOUND`（message `working directory not found`，由 `Working directory not found` 及工作目录归属/可见性失败映射，禁止落入 `INTERNAL_ERROR` 或与 `WORKSPACE_NOT_FOUND` 共用）；§6 不变量 4 更新为「工作目录（`workingDirectoryId`）不参与 PAT allowlist 裁决」；§5 审计日志字段 `workspaceId` 仍为租户工作区（可选 `workingDirectoryId` 若需记录须先更新可观测契约，本期不新增）。 | 提案 §3.1.3 / §3.2 / §6.4 |
| `contracts/agent-session-websocket.md` | 修改（仅术语/豁免声明） | 审计结论：`session:command` / `acp:*` 载荷无「指向工作目录的 workspaceId」，仅 `cwd` / `worktreePath` / `existingWorktreePath`（语义保留）；明确豁免 `git:worktree:list` 载荷 `workspacePath` 键名不变（`contracts` 注释说明）；`WORKSPACE_PATH_INVALID` 错误码保留，文案/说明更新为「控制器上的运行目录路径已不存在」（见 C1）；`agent-workflow-admin-tools` / `agent-workgroup-orchestrator-tools` 工具描述/参数名契约按 §3.2 更新（无新事件）。 | 提案 §3.2；C1 |
| `contracts/agent-controller-websocket.md` | 修改（仅术语/注释） | `云电脑` → `云容器` / `容器运行时实例` 的上下文术语同步；`register` 字段、能力上报与频道名零变化；明确 `workspaceId` 语义保持租户工作区；`ZAG_DEFAULT_WORKSPACE` 等 env 键不变。 | 提案 §3.2；D3 |
| `contracts/cloud-controller-websocket.md` | 修改（仅术语/注释） | 内部容器协议/字段零变化；注释中「云电脑」产品语义统一为「云容器」，底层 CloudContainer 标注「容器运行时实例」；显式保留 `workspaceId` 为租户工作区语义、`harness` / `ZAG_DEFAULT_WORKSPACE` / `defaultWorkspace` 显式豁免字段不变。 | 提案 §3.2 / §6.4 |
| `contracts/pty-websocket.md` | 修改（仅术语/注释） | 注明 claims `workspaceId` 为租户工作区语义，保持不变；`resourceScopeId` 等字段不变；注释术语更新「云电脑」→「云容器」。 | 提案 §3.2；用户范围 |
| `contracts/workspace.graphql` | 修改（仅注释） | 头部「ControllerWorkspace 两者不同、本期不改名」更新为「WorkingDirectory 工作目录（原 ControllerWorkspace）与租户 Workspace 是不同概念；`createTenantWorkspace` / `renameTenantWorkspace` / `deleteTenantWorkspace` 等租户工作区 mutation 不变」。 | 提案 §1.3 / §3.3 |
| `contracts/admin-billing.graphql` / `contracts/admin-cloud-spec.graphql` / `contracts/admin-cloud-workload.graphql` / `contracts/admin-llm.graphql` | 修改（仅注释） | `云电脑` 注释统一替换为 `云容器`；`CloudHost` 为产品实体、`CloudContainer` 为容器运行时实例的上下文注明；无字段/类型/枚举变更。 | PRD 功能点 2；提案 §1.3 |
| `contracts/llm.graphql` / `contracts/cloud-storage.graphql` / `contracts/billing.graphql` / `contracts/settings.graphql` / `contracts/gateway.graphql` / `contracts/mcp-server.graphql` | 修改（仅注释/描述） | `云电脑` → `云容器`；`settings.graphql` 注释提及 `workspaces` 更新为 `visibleWorkingDirectories` / `workingDirectories`（仅注释）；`mcp-server.graphql` 中 `role_create` 相关说明同步 `WORKING_DIRECTORY` 与工作目录术语；无 schema 结构变更。 | PRD 功能点 2/3 |
| `contracts/observability.md` | **零改动** | 不新增日志字段/脱敏规则/频道；`workspaceId` 继续表示租户工作区。兼容别名使用信号使用既有结构化日志字段 `component/event/alias` 记录，不改变契约字段字典（见 §3.4 / §7.3）。 | 提案 §2.3 / §5.1；D3 |

**§3.1.4 窗口期入参归一契约规则（实现与测试共同口径）**

- **Required 组（原 `ID!` 必填入参降级为可选 `ID`）**：`CreateSessionInput.workingDirectoryId` / 旧 `workspaceId`、`ConfigureRepoWorkflowInput.workingDirectoryId` / 旧 `workspaceId`、`InstantiateWorkflowInput.workingDirectoryId` / 旧 `workspaceId`、`ContinueWorkflowInstanceInput.workingDirectoryId` / 旧 `workspaceId`、`CreateWorkgroupInput.workingDirectoryId` / 旧 `controllerWorkspaceId`；Query/Mutation 参数 `detectGitRepo`、`workingDirectoryWorktrees` / 旧 `workspaceWorktrees`、`initGitRepo`、`deleteWorktree`、`listHistorySessions`、`importHistorySessions`、`repoWorkflowTemplates`、`repoKnowledgeBases`。规则：必须恰好提供其一（仅新或仅旧）；两者同值幂等按新名处理；两者不同值或都缺失 → GraphQL `BAD_USER_INPUT`（MCP `VALIDATION_ERROR`），错误文案明确二选一且不泄露 id 存在性。
- **Optional 组（原可选入参）**：`workflowInstances(workingDirectoryId?, workspaceId?)`、`CloudHostIssuesLinkageInput.workingDirectoryId?` / 旧 `controllerWorkspaceId?`。规则：仅新 / 仅旧 / 同值双传 → 归一为 canonical id 或原值；两者都缺失 → 返回 `null/undefined` 继续既有语义（`workflowInstances` 不按目录过滤；`CloudHostIssuesLinkageInput` 由服务层按控制器类型校验：本地控制器必填缺失走服务层 `Working directory not found`/`WORKING_DIRECTORY_NOT_FOUND`，云容器允许 null）；两者不同值 → `BAD_USER_INPUT`。
- **控制面/工作流管理 MCP**：`create_session` / `trigger_workflow` 的 `workingDirectoryId` / 旧 `projectWorkspaceId`、三个 `instantiateWorkflowFrom*` 的 `workingDirectoryId` / 旧 `workspaceId` 均按 Required 组规则（缺失/冲突 `VALIDATION_ERROR`）；`role_create.worktree_mode` 接受新旧枚举并归一为 canonical 输出（不影响参数缺失语义）。
- **契约文档落盘**：上述规则写入 `contracts/controller-workspace.graphql` / `agent-session.graphql` / `workflow.graphql` / `workgroup.graphql` / `cloud-host.graphql` / `knowledge-base.graphql` 注释与 `contracts/control-plane-mcp.md` 兼容窗口说明；收缩阶段恢复未改名参数为 `ID!` 并移除旧参数。

**契约守卫**：`servers/agent-api/src/graphql/schemas/` 既有守卫测试全部同步（`home.test.ts`、`workflow.test.ts`、`workgroup.test.ts`、`session.test.ts`、`cloud-host.test.ts`、`knowledge-base.test.ts`、`controller.test.ts`）；新增 `schemas/working-directory.test.ts` 校验 `contracts/controller-workspace.graphql` 与手写 `schemas/working-directory.ts` 的 canonical 类型/字段/操作及旧别名定义逐字段一致。`apps/agent-web` 与 `apps/admin-web` 的 `packages`/`contracts` 读取 glob 零改动；契约变更后执行两次 `graphql:codegen` 重建 `src/graphql/generated/{schema,operations}.ts`（禁止手改）。

### 3.2 backend

#### 3.2.1 agent-api（主体改动）

**文件重命名（`git mv`，同步更新所有 import / mock / 测试路径）**

| 旧路径 | 新路径 | 说明 |
|---|---|---|
| `servers/agent-api/src/models/controller-workspace.ts` | `servers/agent-api/src/models/working-directory.ts` | 模型名 `WorkingDirectory`、集合 `workingdirectories`；测试 `models/working-directory.test.ts` 或迁移校验 |
| `servers/agent-api/src/services/controller-workspace.ts` | `servers/agent-api/src/services/working-directory.ts` | 类 `WorkingDirectoryService`、单例 `workingDirectoryService`；方法语义不变但错误文案/双写/兼容归一更新 |
| `servers/agent-api/src/services/controller-workspace.test.ts` | `servers/agent-api/src/services/working-directory.test.ts` | 新增双集合/旧字段/别名/错误码用例 |
| `servers/agent-api/src/services/workspace-default-branch.ts` | `servers/agent-api/src/services/working-directory-default-branch.ts` | 导出 `resolveWorkingDirectoryDefaultBranch`（内部调用点同步；必要时保留旧函数导出仅内部兼容、无对外契约） |
| `servers/agent-api/src/services/workspace-default-branch.test.ts` | `servers/agent-api/src/services/working-directory-default-branch.test.ts` | 同步 mock 路径与断言 |
| `servers/agent-api/src/graphql/resolvers/controller-workspace.ts` | `servers/agent-api/src/graphql/resolvers/working-directory.ts` | 导出 `workingDirectoryResolvers`；含 canonical + 旧别名 resolver；测试新增 `resolvers/working-directory.test.ts`（复用/迁移原 schema 守卫与 resolver 测试） |
| `servers/agent-api/src/graphql/schemas/controller-workspace.ts` | `servers/agent-api/src/graphql/schemas/working-directory.ts` | 导出 `workingDirectoryTypeDefs`；`schemas/index.ts` 同步 import/注册；新增 `schemas/working-directory.test.ts` |

**数据模型（模型层同时保留旧字段/旧集合路径以支持 Expand-Migrate 双读写）**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/working-directory.ts`（重命名） | 修改 | Schema 字段与现 `ControllerWorkspace` 一致（`userId/tenantId/controllerId/name/path/isEnabled/isGitRepo/defaultBranch`），集合 `workingdirectories`；声明索引 `{userId:1, controllerId:1}`（沿用现有模型，不新增 `{controllerId,path}`，见 §8 F6）；挂 `applyTenantScope`（不挂 workspace-scope，保持团队共享可见性由控制器判定）；模型名 `WorkingDirectory`，导出 `IWorkingDirectory`。旧集合 `controllerworkspaces` 的兼容读写仅在 compat 层处理，不新增旧模型到 `models/` 导出面。 | 提案 §4.1.1 / §4.2 / §5.1；D5 |
| `servers/agent-api/src/models/session.ts` | 修改 | 新增 `workingDirectoryId: ObjectId → WorkingDirectory, default null`；保留旧 `controllerWorkspaceId: ObjectId → ControllerWorkspace` 作为窗口期兼容字段（注释 deprecated）；新增索引 `{controllerId:1, workingDirectoryId:1}` 命名 `session_controller_working_directory`；保留旧索引定义直到清理阶段；注释/字段说明「项目工作区」→「工作目录」。 | 提案 §4.1.2；D5 |
| `servers/agent-api/src/models/workflow-instance.ts` | 修改 | 新增 `workingDirectoryId: ObjectId → WorkingDirectory, required: false, default: null`（兼容窗口内**不得**设 `required: true`，否则旧数据/滚动期旧实例新建的仅含 `workspaceId` 文档在 `.save()` 时触发 ValidationError，中断运行中工作流）；保留旧 `workspaceId` 兼容字段及 ref `'ControllerWorkspace'`（同样不设 `required` 兼容旧文档），兼容窗口内由模型 `pre('validate')`（或服务层写入 helper）双向补齐 `workingDirectoryId`/`workspaceId` 同值（仅当一方有值且另一方缺失时回填，两者都缺失才抛校验错误），服务层入参校验与 compat 写入仍双写；`048` 清理移除旧字段后才将 `workingDirectoryId` 恢复 `required: true`；`continuationHistory` 新增 `fromWorkingDirectoryId/toWorkingDirectoryId`，保留旧 `fromWorkspaceId/toWorkspaceId`；新增分页索引 `workflow_instance_user_working_directory_created_id`（`{tenantId,userId,workingDirectoryId,createdAt:-1,_id:-1}`）与 `workflow_instance_resource_working_directory_created_id`（`{resourceWorkspaceId,workingDirectoryId,createdAt:-1,_id:-1}`）；保留旧索引定义至清理；`resourceWorkspaceId` 字段不变。 | 提案 §4.1.2 / §5.1；代码事实 F6 |
| `servers/agent-api/src/models/configured-workflow.ts` | 修改 | 新增 `sourceWorkingDirectoryId: ObjectId → WorkingDirectory, default null`；保留旧 `sourceWorkspaceId` 兼容字段（deprecated）；`resourceWorkspaceId` 不变；无新增索引（与现状一致）。 | 提案 §4.1.2 |
| `servers/agent-api/src/models/issue-workflow-trigger.ts` | 修改 | 集合名 `issue_workflow_triggers` 不变；新增 `workingDirectoryId`（ObjectId → WorkingDirectory, default null）；保留旧 `workspaceId` 兼容字段；`status` 枚举**不变**（`PENDING_WORKSPACE` / `LOCAL_WORKSPACE_NOT_READY` 为既有持久化值，见 §8 C1）；唯一索引 `uniq_issue_workflow_trigger` 不变。 | 提案 §4.1.2；C1 |
| `servers/agent-api/src/models/cloud-host.ts` | 修改 | 新增 `workingDirectoryId: ObjectId → WorkingDirectory, default null`（原 `workspaceId` 字段语义）；保留旧 `workspaceId` 兼容字段（deprecated）；`resourceWorkspaceId` 不变；注释 `cloudhosts` 产品实体更新为「云容器」，明确 `workingDirectoryId` 是工作目录、`resourceWorkspaceId` 是租户工作区；索引不变（`{userId,status}`、`{controllerId}`）。 | 提案 §4.1.2 / §4.1.3；40 领域模型 |
| `servers/agent-api/src/models/cloud-host-issues-linkage.ts` | 修改 | 新增 `workingDirectoryId: ObjectId → WorkingDirectory, default null`；保留旧 `controllerWorkspaceId` 兼容字段；**兼容窗口内 Schema 不得声明新唯一索引 `uniq_cloud_host_issues_linkage_working_directory_label`**（`agent-api` 未关闭全局 `autoIndex`，Mongoose 默认 `autoIndex=true` 会在启动/测试自动建出该唯一索引，滚动期旧实例只写旧字段产生 `workingDirectoryId=null` 同名标签行会触发 `E11000` 误冲突，违反 C5）；窗口期只保留旧唯一索引 `uniq_cloud_host_issues_linkage_workspace_label`（键含 `controllerWorkspaceId`）并由新代码双写旧字段受其保护；如新字段查询确有需要仅可声明非唯一索引 `{controllerId:1, workingDirectoryId:1}`；新唯一索引声明与建索引一并延后至清理 PR `048`（先建新后删旧）；服务层重复校验读新字段 fallback 旧字段；pre-validate 归一逻辑不变。 | 提案 §4.1.2 / §4.2；C5；review 阻断 3 |
| `servers/agent-api/src/models/workgroup.ts` | 修改 | 新增 `workingDirectoryId: ObjectId → WorkingDirectory, required: false, default: null`（同 WorkflowInstance 理由，禁止窗口期 `required: true` 导致旧文档 `.save()` 崩溃）；保留旧 `controllerWorkspaceId` 兼容字段（不设 required）；窗口期模型 `pre('validate')`/写入 helper 双向补齐仅一方有值的文档，两者都缺失才抛校验错误；读取 fallback 旧字段；`048` 清理移除旧字段后才恢复 `required: true`；`workspaceId` 仍为租户工作区；索引 `resourceScopeId` 等不变；注释更新。 | 提案 §4.1.2；review 阻断 2 |
| `servers/agent-api/src/models/workgroup-member.ts` | 修改 | `WORKGROUP_MEMBER_WORKTREE_MODES` 增加 `'WORKING_DIRECTORY'`，保留 `'WORKSPACE'`（deprecated 窗口值）；`WorkgroupMemberWorktreeMode` 类型包含两值或导出 canonical 类型；新增兼容归一 helper 由 `workgroup/worktree-mode.ts` 使用；不改变 `HUMAN` 跳过等规则。 | 提案 §4.1.2 / §4.2；C1 |
| `servers/agent-api/src/models/cloud-host-issues-linkage.test.ts` / `models/tenant-isolation.test.ts` / `models/workspace-isolation.test.ts` / `models/workflow-instance.test.ts` / `models/workgroup.test.ts` | 修改/新增 | 更新模型名/集合/ref 断言（`WorkingDirectory` / `workingdirectories` / ref `'WorkingDirectory'` / `CloudHost.workingDirectoryId`）；`tenant-isolation.test.ts` 对历史 `013` 的 `controllerworkspaces` 条目做兼容豁免并校验 canonical 集合与模型；`workspace-isolation.test.ts` 第 258/260 行 ref 断言改为 `WorkingDirectory`，更新字段名 `workingDirectoryId`；新增模型兼容单测：仅旧字段的 WorkflowInstance/Workgroup 文档 `.save()` 不报 `ValidationError` 且 pre('validate') 双向补齐；`cloud-host-issues-linkage` Schema 不含新唯一索引声明（检查 `schema.indexes()` 名称仅旧唯一索引，防 autoIndex 误建）；不丢 31/10 集合矩阵覆盖。 | 测试矩阵 §5；review 阻断 2/3 |

**兼容层与公共模块**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/working-directory-alias.ts` | 新增 | 纯函数 + GraphQL/MCP 适配：拆分两类归一函数：`resolveRequiredWorkingDirectoryId({ workingDirectoryId?, legacyId, canonicalKey, legacyKey })`（Required 组）——恰好提供其一；同值幂等；两者不同或都缺失抛 `WorkingDirectoryAliasError`（`code='BAD_USER_INPUT'`）；`resolveOptionalWorkingDirectoryId({ workingDirectoryId?, legacyId })`（Optional 组：`workflowInstances` / `CloudHostIssuesLinkageInput`）——两者都缺失返回 `null/undefined`；仅一或同值返回 canonical id；仅冲突双传抛 `BAD_USER_INPUT`（本地 CloudHostIssuesLinkage 必填缺失由服务层按 `Working directory not found`/`WORKING_DIRECTORY_NOT_FOUND` 校验）；GraphQL 适配输出 `GraphQLError(message, { extensions: { code: 'BAD_USER_INPUT' } })`，MCP 适配输出 `AdminToolError('VALIDATION_ERROR', ...)` / `ControlPlaneError('VALIDATION_ERROR')`；`normalizeMemberWorktreeMode(value)` 将 `WORKSPACE` 归一为 `WORKING_DIRECTORY`，canonical 值原样，其他返回非法；`withLegacyErrorTranslation`（旧 GraphQL 别名路径把 `Working directory not found` 等映射回 `Workspace not found` / `Workspace already exists` / `Maximum workspaces reached` / `worktree path is not managed by this workspace`，并保留 `extensions.code` 新码）；`logLegacyAliasUse(surface, legacyName, canonicalName)` 记录兼容使用日志（`logger.child({ component: 'compat-working-directory' }).info({ event:'compat.working_directory.legacy_alias_used', surface, legacyName, canonicalName })`，不含敏感值；用于 §8 C4 清理判据）。 | 提案 §3.1.4 / §3.2 / §6.4；C1/C4 |
| `servers/agent-api/src/services/working-directory-compat.ts` | 新增 | 数据层兼容（anti-corruption layer）：① `WorkingDirectory` 集合双读（新集合优先，miss 回退 `controllerworkspaces`）与双写（同 `_id` 同步写 `workingdirectories` 与 `controllerworkspaces`；删除/清空/toggle/分支更新/`findByIdsVisible` 同步新旧集合）；② 受影响的业务集合字段双写 helper（如 `workingDirectoryFieldWriteSet(value)` 返回 `{ workingDirectoryId: value, <legacyField>: value }`；`workingDirectoryFieldFilter(value)` 返回 `{ $or: [{ workingDirectoryId: value }, { workingDirectoryId: null, <legacyField>: value }] }` 或在迁移后兼容旧写入 `{ $or: [{ workingDirectoryId: value }, { <legacyField>: value }] }`，按集合封装）；③ 读取 helper `pickWorkingDirectoryId(doc, legacyField)` 新字段优先回退旧字段；④ `WorkingDirectory` 实体兼容映射（`mapWorkingDirectory` 只输出 canonical 数据，旧 GraphQL 别名复用同一 map）。所有新旧字段/集合名映射集中于此，其他服务不散落字符串判断。 | 提案 §4.2 / §4.3 / §5.1；D4/D5 |
| `servers/agent-api/src/services/working-directory-cache.ts` 或置于 `repo-knowledge-bases.ts` | 新增/修改 | 仓库知识库缓存键兼容：canonical `repo-knowledge-bases:wd:{workingDirectoryId}`；旧键 `repo-knowledge-bases:ws:{workingDirectoryId}` 只读回退（新键 miss 时读旧键并回填新键）、写入只写新键、`refresh:true` 同时删除新旧键；TTL 300s 不变；不写库不新增实体。 | 提案 §4.3 / §6.4 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增可选 env 解析 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL`（布尔，默认 `false`；缺省/非法按 `false` 安全缺省并记录 warn；仅用于窗口期写值选择，不是必填 env）；更新配置单测（如有）。 | 提案 §4.2 / §6.4；C1 |
| `servers/agent-api/src/index.ts` | 修改 | 注册迁移 `migration046` 始终进入 `runMigrations([...])`（排在 045 后）；**`migration047` 仅当 `config.workgroupMemberWorktreeModeWriteCanonical === true` 时才加入本次 `runMigrations` 列表**（`flag=false` 步骤 2 滚动部署阶段不传入 runner，避免提前回填旧实例无法识别的 `WORKING_DIRECTORY` 并错误写入迁移账本）；计划/运维在全部实例升级后开启 flag 并滚动重启时 047 才首次执行（或另经统一迁移入口显式触发）；初始化兼容日志/服务；不新增路由/频道/环境变量；保持首行 `import './observability/register.js'`。 | 提案 §4.2 / §6.4；review 阻断 1 |

**迁移（详见 §6）**

| 文件 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/migrations/046-working-directory-expand.ts` | 新增 | Expand：新建 `workingdirectories` 并分批幂等复制 `controllerworkspaces`（保留 `_id`、缺失 `tenantId` 以 `userId` 回填、复制全部业务字段）；在 `workingdirectories` 建 `{userId:1,controllerId:1}` 与 `{tenantId:1}` 索引；对 `sessions`、`workflowinstances`（含 `continuationHistory.$[]`）、`configuredworkflows`、`issue_workflow_triggers`、`cloudhosts`、`cloud_host_issues_linkages`、`workgroups` 分批幂等回填新字段（仅新字段缺失/null 且旧字段非空时写入；`workflowinstances`/`workgroups` 回填后校验新旧字段至少一方非空）；创建新非唯一索引 `session_controller_working_directory`、`workflow_instance_user_working_directory_created_id`、`workflow_instance_resource_working_directory_created_id`（不建 `uniq_cloud_host_issues_linkage_working_directory_label`，理由见 C5）；不删旧集合/旧字段/旧索引；日志 `logger.child({ component: 'migration/046-working-directory-expand' })`，输出每集合 scanned/copied/backfilled/skipped 统计，不打印凭据/路径明文。 |
| `servers/agent-api/src/migrations/047-working-directory-migrate.ts` | 新增 | Migrate：幂等回填 `workgroupmembers.worktreeMode = 'WORKSPACE' → 'WORKING_DIRECTORY'`（仅匹配 `kind != 'HUMAN'` 或全部匹配均可，按原语义保留 HUMAN 不参与；`updateMany` 返回 modifiedCount）；二次校验 046 各字段回填残留数为 0（输出 `remaining` 统计，不阻塞启动但告警）；日志 `component: 'migration/047-working-directory-migrate'`。**执行门控**：仅由 `index.ts` 在 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true`（全部 agent-api 实例升级完成后）注册执行；`flag=false` 时不进入迁移列表、不写 `migrations` 账本。清理阶段 `048` 才做最终残留回填+删除旧结构（见 §6/C4）。 |
| `servers/agent-api/src/migrations/046-working-directory-expand.test.ts` / `047-working-directory-migrate.test.ts` / `index.migration-gating.test.ts` | 新增 | T-WDC-MIG1~8：幂等重跑零变化、`_id` 保留、字段只补缺失不覆盖已有新值、`tenantId` 回填、枚举只改旧值、重复执行统计为 0、旧集合/旧索引未删、日志不打印敏感内容；新增 T-WDC-MIG9：`WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=false` 时迁移列表不含 047（不写迁移账本），`true` 时包含并按序执行。 |

**服务层（业务与解析）**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/working-directory.ts`（重命名） | 修改 | `WorkingDirectoryService`：CRUD/查询/归档影响/文件夹/Git 检测与初始化/默认分支/toggle 全部 canonical 命名；错误改为 `Working directory not found` / `Working directory already exists` / `Maximum working directories reached`，通过错误码映射输出 `WORKING_DIRECTORY_NOT_FOUND` / `WORKING_DIRECTORY_ALREADY_EXISTS` / `WORKING_DIRECTORY_LIMIT_REACHED`（GraphQL resolver 映射 `extensions.code`）；`MAX_WORKING_DIRECTORIES = 10`（原 `MAX_WORKSPACES`）；`archiveByWorkspace` 调用改为 `sessionService.archiveByWorkingDirectory`；`findAllByUser` → `findVisibleAllByUser`（语义不变，结果基于 `workingdirectories` 优先+旧集合 fallback）；`findAllByController` / `findById` / `findByIdsVisible` 使用 compat；`create` 生成 ObjectId 后双写新旧集合；`delete`/`clear` 删除双集合文档；`detectGitRepo`/`initGitRepo`/`setDefaultBranch`/`toggle` 双写新字段与旧集合；`ensureCloudHostWorkspace` → `ensureCloudHostWorkingDirectory`、`ensureWorkspace` → `ensureWorkingDirectory`（幂等 upsert 双集合、保留 `{controllerId,path}` 语义）；`mapWorkspace` → `mapWorkingDirectory` 输出 canonical 字段。 | 提案 §3.1.1 / §3.1.3 / §4.1.1；F1/F6 |
| `servers/agent-api/src/services/session.ts` | 修改 | `create` 入参 `workingDirectoryId`（可选；resolver 归一旧 `workspaceId`）；校验工作目录兼容查询；写入 `workingDirectoryId` 与旧 `controllerWorkspaceId` 双字段；`findAllByUser`/`findById` 投影带出 `workingDirectoryId`（fallback 旧字段）与 `workspaceId`（租户工作区不变）；fork/handoff 复制双字段；`resolveSessionReadOnlyReason` 判定工作目录缺失使用新字段 fallback 旧字段（`WORKSPACE_MISSING` 枚举值不变）；`archiveByWorkspace` 重命名/新增 `archiveByWorkingDirectory`（删除工作目录连带归档匹配 `{controllerId, workingDirectoryId}` + 旧字段 fallback，普通会话过滤口径不变）；`closeByResourceScope` 等相关字段读取兼容；错误文案/日志组件更新（工作目录错误不泄露存在性）。 | 提案 §3.1.2 / §3.1.3 / §4.1.2；C1 |
| `servers/agent-api/src/services/session-import.ts` | 修改 | `listHistorySessions` / `importHistorySessions` 入参 canonical `workingDirectoryId`；查询/落库兼容新字段与旧 `controllerWorkspaceId`；错误文案 `Working directory not found`；返回结果结构不变；租户 `workspaceId` 仍来自上下文。 | 提案 §3.1.2 / §3.1.4 |
| `servers/agent-api/src/services/session-handoff.ts` | 修改 | 读取 `workingDirectoryId` fallback `controllerWorkspaceId`；交接源会话工作目录归属解析改用新字段/兼容查询；拷贝字段双写；不改变交接协议/行为。 | 提案 §4.1.2 |
| `servers/agent-api/src/services/worktree.ts` | 修改 | `list(controllerId, workingDirectoryId, userId)` / `deleteWorktree(controllerId, workingDirectoryId, worktreePath, userId)` 入参改名并兼容旧字段查询；工作目录存在性校验走 compat；结果类型字段不变；错误 `Working directory not found` / `worktree path is not managed by this working directory`。 | 提案 §3.1.1 / §3.1.3 |
| `servers/agent-api/src/services/working-directory-default-branch.ts`（重命名） | 修改 | 内部函数/字段使用 `workingDirectoryId`；查询/更新工作目录兼容新旧集合与旧字段；GitHub 回填 defaultBranch 不变。 | 提案 §4.1.2 |
| `servers/agent-api/src/services/cloud-host-service.ts` | 修改 | 统一 `workingDirectoryId` / `defaultWorkingDirectory` / `hasDefaultWorkingDirectory` 命名；`mapCloudHost` 返回 canonical 字段（含 `workingDirectoryId`、`defaultWorkingDirectory`、`hasDefaultWorkingDirectory`）及旧兼容值（供 resolver 映射 `defaultWorkspace`/`hasDefaultWorkspace`、`CloudHost.workspaceId` 仍 `resourceWorkspaceId`）；创建/ready/默认会话逻辑读 `host.workingDirectoryId` fallback `host.workspaceId`；默认工作目录路径解析 `defaultWorkingDirectory` 查询 `WorkingDirectory.path`（compat 新旧集合/字段）；`ensureCloudHostWorkingDirectory` 双写旧字段/旧集合；日志/错误文案「云电脑」→「云容器」（如 `创建云容器`、`CloudHost` 相关 desc）；不改变计费/生命周期/停止即销毁语义。 | 提案 §3.1.2 / §4.1.2；PRD 功能点 2 |
| `servers/agent-api/src/services/cloud-host-github-service.ts` | 修改 | 字段 `workspaceId` → `workingDirectoryId`（Git 项目设置 clone 后 CAS 回写工作目录，双写旧 `workspaceId` 字段；默认工作目录创建走 `WorkingDirectoryService` 兼容）；注释/错误文案术语同步（工作目录/云容器）；不改变 GitHub 绑定与 clone 流程。 | 提案 §4.1.2；PRD 功能点 1/2 |
| `servers/agent-api/src/services/cloud-host-issues-linkage.ts` | 修改 | 输入/输出字段 `workingDirectoryId`（兼容归一由 resolver 适配/或服务接收 canonical id）；模型字段双写新旧；查询过滤兼容；错误文案 `Working directory not found`（替换 `workspace not found`，同时保留控制器错误 `cloud host not found` 若前端映射依赖则同步更新映射）；唯一性校验读新字段 fallback 旧字段；列表/映射返回 canonical 及旧别名所需字段；注释术语更新。 | 提案 §3.1.2 / §3.1.3 / §4.1.2 |
| `servers/agent-api/src/services/cloud-host-model-push.ts` / `cloud-host-workload-service.ts` 等云容器链路 | 审计/修改 | 审计其中 `workspaceId` 若是租户工作区 `resourceWorkspaceId` 保持不改；若为工作目录引用则改 `workingDirectoryId` + compat；用户可见/日志中文术语 `云电脑`→`云容器`；无行为变化。 | 提案 §1.3 / §3.2；代码事实 F8 |
| `servers/agent-api/src/services/repo-knowledge-bases.ts` | 修改 | 类型/接口字段 `RepoKnowledgeBaseHost.workingDirectoryId/workingDirectoryName`、`RepoKnowledgeBaseView.workingDirectoryId`；方法 `resolveHostForWorkspace` → `resolveHostForWorkingDirectory`；内部变量 `workspaceId` → `workingDirectoryId`（ID 编码格式保持 `repo:<id>:<source>:<folder>` 仅语义名迁移）；缓存键前缀 `repo-knowledge-bases:wd:`，兼容读旧 `ws:` 键、写新键、refresh 删新旧键；查询 `CloudHost.workingDirectoryId`（fallback 旧字段）/`ControllerWorkspace` 改为 `WorkingDirectory` compat；错误 `Working directory not found`；扫描结果/映射同时提供旧 deprecated 别名值供旧契约字段输出；候选主机过滤条件保持 RUNNING + 未软删 + workingDirectoryId 非空 / 本地控制器 online + 启用工作目录（行为不变）。 | 提案 §3.1.2 / §4.3 / §6.4；B0 领域模型 |
| `servers/agent-api/src/services/workflow/configured.ts` | 修改 | `ConfigureRepoWorkflowInput` 内部 canonical `workingDirectoryId`；保存 `sourceWorkingDirectoryId` 并双写旧 `sourceWorkspaceId`；读取映射新字段+旧 fallback；错误文案/术语更新；`resourceWorkspaceId` 解析由请求上下文保持不变；`ConfigureWorkflowInput`/`updateConfiguredWorkflow` 等不变。 | 提案 §3.1.2 / §4.1.2 |
| `servers/agent-api/src/services/workflow/repo-templates.ts` | 修改 | `scan(userId, workingDirectoryId)` 使用 compat 查找工作目录；控制器离线/版本不足/目录不存在返回空列表口径不变；错误 `repo workflow only supports cloud host or local controller` 保持（前端/契约已引用）。 | 提案 §3.1.2 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | `InstantiateWorkflowInput.workspaceId` → `workingDirectoryId`（resolver 归一）；实例落库双写 `workingDirectoryId` + 旧 `workspaceId`；工作目录校验/查询走 compat；`list` 过滤参数 `workingDirectoryId` + 旧 `workspaceId` 兼容（查询 `$or` 新旧字段或 `workingDirectoryId` fallback 旧）；`deleteInstance` 中清理工作目录引用 `WorkingDirectory` compat；`map` 输出新字段/旧别名；`resourceWorkspaceId` 不变；日志字段 `workspaceId` 若为工作目录语义改为 `workingDirectoryId`，租户字段保留。 | 提案 §3.1.2 / §4.1.2 |
| `servers/agent-api/src/services/workflow/continuation.ts` | 修改 | `ContinueWorkflowInstanceInput` 内部 `workingDirectoryId`；续接历史 `$push` 同时写 `fromWorkingDirectoryId/toWorkingDirectoryId` 与旧 `fromWorkspaceId/toWorkspaceId`；查询/校验工作目录走 compat；`resourceWorkspaceId` 不变；错误文案同步；`resume/start` 会话工作目录字段沿用 Session 新字段。 | 提案 §3.1.2 / §4.1.2 |
| `servers/agent-api/src/services/workflow/issues-event-handler.ts` | 修改 | 触发记录/联动配置字段 `workingDirectoryId`（fallback 旧 `workspaceId`/`controllerWorkspaceId`）；本地工作目录准备逻辑查询 compat；`CloudHost.workingDirectoryId` 读取 fallback；日志字段 `workspaceId`（工作目录语义）改 `workingDirectoryId`，租户上下文 `workspaceId` 保留；`PENDING_WORKSPACE` / `LOCAL_WORKSPACE_NOT_READY` 枚举值不变（C1）；中文注释「项目工作区」/「云电脑」→「工作目录」/「云容器」。 | 提案 §3.1.2 / §4.1.2；C1 |
| `servers/agent-api/src/services/workflow/instance-page.ts` / `orchestrator.ts` / `pr-event-handler.ts` / `tool-handlers.ts` / `worktree-utils.ts` / `workflow-worktree.ts` | 修改 | `instance-page` 排序筛选支持 `workingDirectoryId`（兼容旧 `workspaceId` 参数/字段，含 `workflowInstances` Optional 组语义：皆缺失时不按目录过滤）；`orchestrator` 传入 `resourceScopeId`/`workingDirectoryId` 处按新字段读取；`tool-handlers` MCP 工具参数与描述术语同步（工作目录/云容器）；`worktree-utils`/`workflow-worktree` 变量命名清理（无行为变化）；相关单测同步。 | 提案 §3.1.2 / §3.2 |
| `servers/agent-api/src/services/workflow/admin-tools.ts` | 修改 | 三个实例化工具 inputSchema：`workingDirectoryId` 为新 canonical 可选字段；窗口内保留旧 `workspaceId` 可选字段；`required` 移除 `workspaceId`，增加 `anyOf: [{ required: ['workingDirectoryId'] }, { required: ['workspaceId'] }]`（与 `required` 同时生效）；服务端调用归一 helper：仅新 / 仅旧 / 同值双传放行；冲突双传或都缺失返回 `AdminToolError('VALIDATION_ERROR', 'Provide either workingDirectoryId or workspaceId')`（新增错误码，既有 `INVALID_PARAMS` 保留给其他旧校验）；`instantiateFromSource` 传 canonical `workingDirectoryId`；工具描述/字段说明「工作区 ID」→「工作目录 ID」；捕获 `ResourceScopeError` 仍按既有映射；`getWorkflowToolInputSchema` 返回同步新 schema。 | 提案 §3.2 / §6.4；C1 |
| `servers/agent-api/src/services/workflow/admin-prompts.ts` / `workflow/template.ts` 等提示词 | 修改 | MCP resources 提示词中「项目工作区 / 工作区」按语境改为「工作目录」（tenant workspace 语境保留工作区），`云电脑`→`云容器`，`WORKSPACE`→`WORKING_DIRECTORY`（role_create 指南）；`admin-prompts.test.ts` 防漂移断言同步。 | PRD 功能点 1/2/3；提案 §3.2 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | `CreateWorkgroupInput` 内部 canonical `workingDirectoryId`（resolver 归一旧 `controllerWorkspaceId`）；`Workgroup` 落库双写 `workingDirectoryId` + 旧 `controllerWorkspaceId`；查询过滤/成员会话创建工作目录读取 fallback；`projectWorkspace` 读投影改名 `workingDirectory`（返回相同结构，`controllerName` join 逻辑不变）；工作目录校验/错误文案 `Working directory not found`；`worktreeMode` 写入通过 helper（canonical/legacy 按开关），成员 `worktreeMode` 读取归一 `WORKING_DIRECTORY`；`worktree path is not managed by this working directory` 错误文案；日志/注释术语更新；删除/归档/子组清理等行为不变。 | 提案 §3.1.2 / §3.1.3 / §4.1.2；C1 |
| `servers/agent-api/src/services/workgroup/worktree-mode.ts` | 修改 | 常量/校验接受 `WORKING_DIRECTORY` 与旧 `WORKSPACE`；`resolveMemberWorktreeMode` 输入归一为 canonical `WORKING_DIRECTORY`（输出 canonical；读旧值 `WORKSPACE` 归一）；`resolveMemberWorktreeScope` / 策略矩阵中旧 `WORKSPACE` 分支替换/并入 `WORKING_DIRECTORY`（`INHERIT`/`ISOLATED` 不变，直接工作目录返回 `null`）；写值 helper `toStoredMemberWorktreeMode(canonical)` 根据 `config.workgroupMemberWorktreeModeWriteCanonical` 返回 `WORKING_DIRECTORY` 或 `WORKSPACE`（窗口期兼容）。 | 提案 §4.1.2 / §4.2 / §6.4；C1 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.ts` | 修改 | 工作目录关联查询走 compat（`WorkingDirectory` 新旧集合/字段）；错误文案改 `worktree path is not managed by this working directory`；行为不变。 | 提案 §3.1.3 / §4.1.2 |
| `servers/agent-api/src/services/workgroup/platform-servers.ts` / `tool-handlers.ts` / `orchestrator-tools.ts` / `workgroup-prompts.ts` | 修改 | `role_create` inputSchema `worktree_mode.enum` 改为 `['INHERIT', 'ISOLATED', 'WORKING_DIRECTORY', 'WORKSPACE']`（窗口期同时接受旧值，描述标注 `WORKSPACE` deprecated 兼容）；`role_create` 入参经 `normalizeMemberWorktreeMode` 归一；输出 `worktree_mode` 只输出 canonical `WORKING_DIRECTORY`；`workgroup_create` 工具描述/提示词术语更新；`workgroup-prompts.ts` 策略说明改为 `WORKING_DIRECTORY 直接工作目录`；工具描述「工作区」→「工作目录」，`云电脑`→`云容器`（语境匹配）。 | 提案 §3.2 / §6.4；C1 |
| `servers/agent-api/src/services/control-plane-mcp/tools.ts` | 修改 | `list_controllers` 输出 `workspaceId` 租户工作区不变；`list_sessions` / `get_session_summary` / `get_workflow_run` 输出新增 `workingDirectoryId`（canonical），窗口内同时输出旧 `projectWorkspaceId` 同值（deprecated 由 schema 描述标注）；`create_session` / `trigger_workflow` 参数归一：`workingDirectoryId` 新参数、`projectWorkspaceId` 旧参数，二者按 §3.1.4 Required 组规则（仅一/同值/冲突/缺失 -> `VALIDATION_ERROR`）；**MCP SDK 注册使用 Zod raw shape（`registerTool`）不会自动生成手写 JSON Schema 的 `anyOf`：本项以 Zod 双可选字段 + 字段 description 说明 + handler 入口 `resolveRequired...` 校验并返回 `VALIDATION_ERROR` 落地，contracts/control-plane-mcp.md 同步说明该行为；管理工具 `admin-tools.ts`（手写 JSON Schema）仍显式写 `anyOf`**；`workspaceId` 仍为租户工作区必填且 PAT allowlist 裁决；`toToolError` 映射 `Working directory not found` → 新增 `WORKING_DIRECTORY_NOT_FOUND`；`workspace not found` / allowlist 越界仍 `WORKSPACE_NOT_FOUND`；工具 JSON Schema 输入字段描述更新（`anyOf` 二选一）；工具输出 schema/描述文档同步；ingress 变量名 `workspaceId` 保留租户语义。 | 提案 §3.2 / §3.1.3 / §6.4；C1 |
| `servers/agent-api/src/services/control-plane-mcp/errors.ts` / `types.ts`（及 `contracts/control-plane-mcp.md`） | 修改 | `ToolErrorCode` 联合类型新增 `WORKING_DIRECTORY_NOT_FOUND`；`TOOL_ERROR_MESSAGES` 新增 `WORKING_DIRECTORY_NOT_FOUND: 'working directory not found'`；`toToolError` 在 `WORKSPACE_NOT_FOUND` 判断之前识别 `Working directory not found` / 工作目录归属失败消息映射新码；保持会话/工作组/未知错误兜底规则；`workspace not found` 及 `工作区不存在`/`不属于该控制器`（若为租户工作区）继续映射 `WORKSPACE_NOT_FOUND`；单测覆盖两类错误不串码。 | 提案 §3.1.3 / §3.2 |
| `servers/agent-api/src/services/platform-mcp-servers.ts` / 其它平台 MCP 定义 | 审计/修改 | 检索 `workspace_id` / `working directory` 语义参数；当前仓库仅 `agent-workflow-admin-tools` 与 `agent-workgroup-orchestrator-tools` 有工作目录语义入参/枚举（实现阶段全量 grep 复检）；其余工具描述术语同步（云电脑→云容器、工作区→工作目录按语义），租户 workspace 参数保持不变。 | 提案 §3.2；F1 |
| `servers/agent-api/src/services/controller.ts` / `graphql/resolvers/controller.ts` | 审计/修改 | `Controller.workspaceId` 继续是租户工作区；仅注释/日志中文术语同步（云主机/云电脑→云容器），无逻辑变化。 | 提案 §3.3；D2 |
| `servers/agent-api/src/graphql/schemas/working-directory.ts` / `home.ts` / `session.ts` / `workflow.ts` / `workgroup.ts` / `cloud-host.ts` / `knowledge-base.ts` / `workspace.ts` / `schemas/index.ts` | 修改 | 与 §3.1 契约逐字段双写：新增 canonical 类型/字段/输入/参数/枚举；保留旧类型/字段/参数/枚举 `@deprecated` 别名；`working-directory.ts` 导出 `workingDirectoryTypeDefs` 并在 `schemas/index.ts` 注册；`home.ts` 注册 `WorkingDirectory` 与旧 `ControllerWorkspace` 的 `worktrees` 扩展字段；`cloud-host.ts` 注册 `CloudHost.workingDirectoryId`/`defaultWorkingDirectory`/`hasDefaultWorkingDirectory` 及旧别名；`knowledge-base.ts` 注册新字段/双参数；`session.ts`/`workflow.ts`/`workgroup.ts` 注册新输入字段/旧兼容字段和 `Session.workingDirectoryId`。 | 提案 §3.1；C3 |
| `servers/agent-api/src/graphql/resolvers/working-directory.ts` / `resolvers/index.ts` | 修改 | 实现 canonical 查询/变更并返回 `WorkingDirectory` 对象；旧查询/变更 resolver 复用同一服务并做旧错误文案翻译与兼容日志；`detectGitRepo` / `initGitRepo` / `deleteWorktree` / `workspaceWorktrees` / `workingDirectoryWorktrees` 参数归一；**`workingDirectoryArchiveImpact` 与旧 `workspaceArchiveImpact` 两个 Mutation 统一收敛在 `resolvers/working-directory.ts`（从 `resolvers/session.ts` 迁移旧实现，禁止两文件重复维护）**，resolve 同一统计（复用 `sessionService` 归档匹配口径，旧普通会话排除工作流/已归档）；`resolvers/index.ts` 合并 `workingDirectoryResolvers` 的 Query/Mutation 及旧 alias/child type mapping；不遗漏类型级 resolver 登记（backend-rules 陷阱）。 | 提案 §3.1.1 / §3.1.4；F2 |
| `servers/agent-api/src/graphql/resolvers/home.ts` | 修改 | `homeOverview.workingDirectories` + 旧 `workspaces` 同源返回；`WorkingDirectory.worktrees` + 旧 `ControllerWorkspace.worktrees` 惰性解析（在线/失败降级 [] 不变）；分支字段选择器兼容；不新增 N+1。 | 提案 §3.1.1；D3 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | `createSession` / `listHistorySessions` / `importHistorySessions` 归一新旧入参（Required 组 `BAD_USER_INPUT` 文案与扩展码）；`Session.workingDirectoryId` 映射新字段 fallback 旧字段；`createSessionPtyToken` 等路径读取 Session `workspaceId` 仍为租户工作区；**移除原 `workspaceArchiveImpact` resolver（统一迁入 `resolvers/working-directory.ts` 与 `workingDirectoryArchiveImpact` 共用实现）**；`readOnlyReason` 等错误/枚举保持（C1）；错误文案/注释同步。 | 提案 §3.1.2 / §3.1.4 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` / `loaders/workflow-instance-loaders.ts` | 修改 | `mapInstance` 输出 `workingDirectoryId` + 旧 `workspaceId`、`workingDirectory` + 旧 `workspace`（loader 仍按 id 查 WorkingDirectory 兼容集合）；`ConfiguredWorkflow` map 输出 `sourceWorkingDirectoryId` + 旧 `sourceWorkspaceId`；continuation 输出新字段+旧别名；`repoWorkflowTemplates` / `workflowInstances` / `configureRepoWorkflow` / `instantiateWorkflow` / `continueWorkflowInstance` 参数归一（`BAD_USER_INPUT`）；loader 新类型命名/兼容结果映射；`WorkflowInstance` 其它字段行为不变。 | 提案 §3.1.2 / §3.1.4 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | `createWorkgroup` 归一 `workingDirectoryId` / 旧 `controllerWorkspaceId`（Required 组）；`Workgroup.workingDirectory` + 旧 `projectWorkspace` 同一投影；**惰性投影选择检测必须同时识别 `'workingDirectory'` 与 `'projectWorkspace'`（`selectionHasField` 顺序检查两个字段名，任一被选择即批量加载工作目录，防止仅选新字段时返回 null）**；`Workgroup.workingDirectoryId` 不新增读字段（目录信息经投影）；`WorkgroupMember.worktreeMode` 输出 canonical `WORKING_DIRECTORY`（读旧值归一）；`worktreeMode` 读写按开关；错误文案通过 resolver wrap 白名单透传新错误。 | 提案 §3.1.2 / §3.1.4 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.ts` | 修改 | `CloudHost.workingDirectoryId`（DB 新字段 fallback 旧字段）、`defaultWorkingDirectory`/`hasDefaultWorkingDirectory` 字段 resolver + 旧 `defaultWorkspace`/`hasDefaultWorkspace` 别名；`CloudHost.workspaceId` 仍映射 `resourceWorkspaceId`；`CloudHostIssuesLinkage` 输入归一 `workingDirectoryId`/旧 `controllerWorkspaceId`（`BAD_USER_INPUT`），输出同时提供 canonical 与旧别名；错误包装/白名单映射新错误文案（保留旧文案可识别性）；注释术语更新。 | 提案 §3.1.2 / §3.1.4 |
| `servers/agent-api/src/graphql/resolvers/knowledge-base.ts` | 修改 | `repoKnowledgeBaseHosts` 输出 `workingDirectoryId/workingDirectoryName` + 旧 `workspaceId/workspaceName` 同值；`repoKnowledgeBases` 参数归一 `workingDirectoryId`/旧 `workspaceId`（`BAD_USER_INPUT`），错误 `Working directory not found`；`RepoKnowledgeBase.workingDirectoryId` + 旧 `workspaceId` 同值；`controllerId/controllerName` 等不变。 | 提案 §3.1.2 / §3.1.4 |
| `servers/agent-api/src/graphql/resolvers/index.ts` / `schemas/index.ts` | 修改 | 注册重命名后的 resolver/schema；保留旧 `ControllerWorkspace` 类型字段解析映射；确保 resolver 合并清单完整、类型级字段 resolver 无漏登记。 | backend-rules；F2 |
| `servers/agent-api/src/services/git-changes-service.ts` | 修改 | 引入 `working-directory-default-branch` 重命名路径；`GitErrorCode.WORKSPACE_SHARED` 枚举不变，仅错误消息字符串/注释更新为「当前工作目录正被其他活跃会话共享，无法执行写操作」（C1）；行为零变化。 | C1；PRD 功能点 1 |
| `servers/agent-api/src/services/workspace-path.ts` / `workspace-service.ts` / `workspace-context.ts` / `workspace-scope.ts` / `session-workspace.ts` | 审计/仅注释 | 均为租户工作区服务/路径工具：`workspace-service.ts` 等语义保持不变（`workspaceId` 是租户 Workspace）；仅需要时清理指向工作目录的旧注释（如 `workspace-path` 中「工作区路径」→「工作目录路径」），不改标识/行为。 | 提案 §3.3；D2 |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts`/`workflow.ts`/`session.ts`/`home.ts`/`knowledge-base.ts`/`controller.ts` | 修改 | 注释/描述中的 `云电脑`/`云主机`/`项目工作区` 等术语统一更新（保持与 §3.1 契约一致），schema 结构按契约双写；不改变现有字段默认值/枚举语义（除新增枚举值）。 | 提案 §3；PRD 功能点 2/3 |
| `servers/agent-api/src/services/workgroup/summary.ts` | 修改 | 若查询 select/映射涉及 `controllerWorkspaceId`，改为 canonical `workingDirectoryId` + 兼容读取；`resourceUnreleased` 等字段口径不变；测试同步。 | 提案 §4.1.2 |
| `servers/agent-api/src/services/resource-scope/*` / `platform-cleanup` | 审计/修改 | 清理链路引用 Session/Workflow/Workgroup 字段读取时兼容 `workingDirectoryId` fallback 旧字段；错误日志若含 `workspaceId` 区分租户工作区，工作目录不混用；行为零变化；测试同步。 | 提案 §3.3 / §5.1 |
| `servers/agent-api/src/routes/internal-cloud-host.ts` / 路由错误映射 | 修改/审计 | 注释/用户可见错误文案按上下文更新 `云电脑`→`云容器`；路由入参 `workspaceId` 等按语义审计（租户工作区字段保留）；不改变内部 REST 结构。 | 提案 §3.2 / §4.1.2 |
| `servers/agent-api/src/graphql/schemas/*.test.ts` / `resolvers/*.test.ts` | 修改/新增 | 契约守卫（`home.test.ts` / `workflow.test.ts` / `workgroup.test.ts` / `session.test.ts` / `cloud-host.test.ts` / `knowledge-base.test.ts` / `controller.test.ts` + 新增 `working-directory.test.ts`）逐字段断言 canonical + deprecated aliases；resolver 测试覆盖新旧参数矩阵、错误码/错误文案、旧别名兼容、权限/未登录/只读；既有测试所有断言按新字段/新文案更新，禁止保留旧名作为主断言。 | 测试矩阵 §5 |

**无需改动但需核对（agent-api）**

- `servers/agent-api/src/services/tenant-scope.ts`、`workspace-scope.ts`、`workspace-context.ts`、`workspace-service.ts`、`workspace-context` 插件：租户工作区语义零改动；提交前 grep 确认未误改 `workspaceId` / `resourceWorkspaceId` 的租户语义。
- `servers/agent-api/src/services/resource-scope/*` 的 `ResourceScope` 字段 `resourceWorkspaceId` 仍为租户工作区，零改名；`resourceScopeId` 本需求不动。
- `servers/agent-api/src/models/controller.ts`、`controller-key.ts`、`gateway.ts`、`cloud-storage.ts`：`workspaceId` / `resourceWorkspaceId` 均为租户工作区，零改动（仅注释审计）。

#### 3.2.2 admin-api（展示文案与错误文案，无 schema 结构变更）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/graphql/schemas/provider.ts` / `model.ts` / `cloud-workload.ts` | 修改 | 描述/注释 `云电脑` → `云容器`；底层 `CloudContainer` 相关描述用「容器运行时实例」限定（`cloud-workloads` 的 `harness` 分类语义不变）；GraphQL 字段/类型名零改动。 | 提案 §1.3 / §7 B3；D3 |
| `servers/admin-api/src/services/billing/api-key-service.ts` | 修改 | 用户可见错误文案 `云电脑 ID 非法` → `云容器 ID 非法`（两处，含 `createCloudKey` 校验）；标识符 `cloudHostId` 保持不变（D3）；错误码/校验规则不变。 | PRD 功能点 2；D3 |
| `servers/admin-api/src/routes/internal-billing.ts` | 修改 | 对应错误回执判断 `云电脑 ID 非法` 同步为 `云容器 ID 非法`；其它内部路由字段/协议不变。 | PRD 功能点 2 |
| `servers/admin-api/src/services/billing/pricing.ts` | 修改 | 静态定价 `productName` / 描述 `云电脑` → `云容器`（仅影响新播种/新记录文案；已有 `billingprices` 与历史台账（ledger/invoices）不追溯改写，见 §8 C6）；价目档/数值/幂等键不变。 | PRD 功能点 2；C6 |
| `servers/admin-api/src/services/billing/spec-charge.ts` / `one-time-charge.ts` | 修改 | 新生成账单描述 `云电脑` → `云容器`；退款描述同步；历史已生成账务记录原样保留；计费逻辑/金额不变。 | PRD 功能点 2；C6 |
| `servers/admin-api/src/index.ts` / `migrations/*` 注释 | 仅注释预期 | 核对历史迁移（如 006/009/010 预设 harness/Key 过期）中 `云电脑` 仅注释，不改已执行迁移代码；若 `seed` 文本随 `pricing.ts` 生效则由源码更新自然生效。 | 历史迁移不改写 |
| `servers/admin-api` 对应测试（`apps` 无；`tests/api/src/admin-api/billing*.test.ts`、`tests/api/src/admin-api/tenant-team.test.ts` 中描述断言/用例描述） | 修改 | 更新断言与测试描述为 `云容器`/`容器运行时实例`；不改测试意图与夹具结构（API spec §4.6 单列 `API-WDC30` 覆盖 admin-api 内部 REST `POST /internal/billing/api-keys` 400/鉴权/无旧称回归，服务层 `云容器 ID 非法` 由单测 `T-WDC5` 逐字覆盖）。 | 测试矩阵 §5 |

#### 3.2.3 controller-api（零代码改动）

| 结论 | 审计证据 / 要求 |
|---|---|
| **零改动** | `servers/controller-api/src/**` 中 `workspaceId` 仅出现在 `models/controller.ts`、`models/controller-key.ts`（租户工作区）、`services/socketio.ts`（从 `ControllerKey.workspaceId` 继承租户工作区）、`services/pty-relay.ts`（PTY claims 的租户工作区）、`observability/log-context.ts`（日志上下文 `workspaceId`）——均为租户 `Workspace` 语义，按提案 §3.3 不参与本次改名。`session:command` / `acp:*` 载荷无指向工作目录的字段（仅有 `cwd`/`worktreePath`/`existingWorktreePath`），无需字段改名；`register`/能力上报/`scope:*` 通道零变化。实现期只需在 `contracts/agent-controller-websocket.md` / `agent-session-websocket.md` / `pty-websocket.md` 同步术语注释，并回归 `controller-api` 单测确认零差异。 | 提案 §3.2 / §3.3；代码事实 F3 |

#### 3.2.4 cloud-controller（协议/代码标识零改动，仅用户可见文案与注释术语）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/cloud-controller/src/routes/internal-api.ts` | 修改 | 用户/管理端可见错误消息 `云电脑参数非法（缺少必填字段、harness key 非法或 secrets 不完整）` → `云容器参数非法（...）`；`云电脑未接受升级指令` → `云容器未接受升级指令`；注释术语同步（`云电脑` 产品语义→`云容器`；内部 `CloudContainer` 语义按上下文称「容器运行时实例」）；`workspaceId` 均为租户工作区语义，保持字段/校验/错误码；**不改** rest 路径、错误码、字段名、Job env 键。 | PRD 功能点 2；提案 §1.3 / §4.1.3；D3 |
| `servers/cloud-controller/src/services/workload-dispatcher.ts` | 修改 | 面向用户/诊断的失败原因字符串 `云电脑运行环境缺失...` / `云电脑初始化环境缺失` → `云容器运行环境缺失...` / `云容器初始化环境缺失`；常量名可保留或注释说明；不改重试/失败状态机。 | PRD 功能点 2；提案 §4.1.3 |
| `servers/cloud-controller/src/services/container-service.ts` / `k8s-job-manager.ts` / `k8s-storage-manager.ts` / `worker-version.ts` / `socketio-gateway.ts` / `storage-service.ts` / `secret-store.ts` / `repositories/container-repository.ts` / `harness-secret-repository.ts` / `models/cloud-container.ts` / `models/harness-secret.ts` / `models/cloud-workload.ts` / `index.ts` / `config/index.ts` | 修改（注释/注释性文案） | 注释/日志固定短语中 `云电脑`/`云主机` → `云容器`（产品语义）或「容器运行时实例」（后台运维语义）；代码标识 `CloudContainer`/`cloudcontainers`、字段、通道、协议、K8s Job 配置全部保持；不修改 `k8s-storage-manager.test.ts` 中用户自定义归档名测试输入（用户内容不改写）。 | 提案 §1.3 / §4.1.3；D3 |
| `servers/cloud-controller/src/services/workload-dispatcher.test.ts` | 修改 | 断言 `云电脑运行环境缺失` → `云容器运行环境缺失`（对应生产字符串更新）。 | 测试矩阵 §5 |
| `servers/cloud-controller/src`（其余文件） | 零行为改动 | 无 schema/协议/迁移改动；仅上述文案/注释。 | 提案 §1.3 |

#### 3.2.5 agent-controller（`packages/agent-controller`，用户可见文案/注释术语，协议与 env 零改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/github/project-token.ts` | 修改 | 用户可见错误文案 `云主机未绑定 Github 项目` → `云容器未绑定 Github 项目`；错误码/分支/凭据流程不变；对应测试断言同步（若有）。 | PRD 功能点 2；提案 §3.2 |
| `packages/agent-controller/src/**` 注释/日志固定短语（`cloud-host/supervisor.ts`、`index.ts`、`github/*`、`harness/*`、`workload-executor.ts`、`startup-span.ts`、`socketio-client.ts`、`workflow-templates.ts`、`knowledge-bases.ts`、`git-handler.ts`、`observability/log-context.ts` 等） | 仅注释/非用户可见日志短语修改 | `云电脑`/`云主机` 术语按语境改为 `云容器`/`运行目录`（注释性）；**显式豁免/不改名**：`git:worktree:list` 的 `workspacePath`、`HarnessSecret.defaultWorkspace`、`ZAG_DEFAULT_WORKSPACE`、`ZAG_HOST_*`/`ZAG_CONTROLLER_*` env、Socket.IO 事件名、PTY/internal payload 键、`workspace` 字段名（`supervisor.ts` 内部配置/env 键 `workspace` 对应 `ZAG_DEFAULT_WORKSPACE` 保持）；不新增依赖、不改 `package.json` 版本协议语义。 | 提案 §3.2 / §6.4；D3 |

#### 3.2.6 后端命令参考

```bash
# 类型/单测（agent-api / admin-api / controller-api / cloud-controller / agent-controller）
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/admin-api run build && pnpm --dir servers/admin-api test
pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test
pnpm --dir servers/cloud-controller run build && pnpm --dir servers/cloud-controller test
pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test
# 单文件/单用例（示例）
pnpm --dir servers/agent-api test -- run src/services/working-directory.test.ts
```

### 3.3 frontend

#### 3.3.1 agent-web

**L1 契约生成与手写操作层**

| 文件 | 改动 | 内容 |
|---|---|---|
| `apps/agent-web/codegen.ts` | 零改动 | glob `contracts/*.graphql`（非 `admin-*`）自动加载，无需改路径。 |
| `apps/agent-web/src/graphql/generated/schema.ts` / `operations.ts` | 重新生成（禁止手改） | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 重建；提交前 `graphql:check` + `build`（`tsc -b`）通过。 |
| `apps/agent-web/src/graphql/queries.ts` | 修改 | 手写查询切 canonical：`GET_CONTROLLER_WORKSPACES` → `GET_WORKING_DIRECTORIES`（`workingDirectories`）、`GET_CONTROLLER_WORKSPACES_ENABLED` → `GET_ENABLED_WORKING_DIRECTORIES`（过滤 `isEnabled` 逻辑可保留前端过滤，字段 `workingDirectories`）、`GET_WORKSPACES` → `GET_VISIBLE_WORKING_DIRECTORIES`（`visibleWorkingDirectories`）；`LIST_HISTORY_SESSIONS` 参数 `workingDirectoryId`；`DETECT_GIT_REPO` 参数 `workingDirectoryId`；`GET_CONTROLLER_CONFIG`/`GET_WORKFLOW_INSTANCE(S)` 查询字段 `workingDirectoryId`、`workingDirectory`；`WORKSPACE_WORKTREES` → `GET_WORKING_DIRECTORY_WORKTREES` 参数 `workingDirectoryId`；`GET_REPO_KNOWLEDGE_BASES` 归入 `knowledge-base.ts`；`HOME_OVERVIEW` 在 `home.ts` 中改用 `workingDirectories`、`workingDirectoryId`、`workingDirectory`；`CLOUD_HOST_FIELDS` 改用 `workingDirectoryId`/`defaultWorkingDirectory`/`hasDefaultWorkingDirectory`；保留 `workspaceContext.myWorkspaces` 租户工作区字段与查询名不混淆（命名含 `TenantWorkspace` 的保持不变）。 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 旧 mutation 新建/重命名：`CREATE_WORKSPACE` → `CREATE_WORKING_DIRECTORY`、`DELETE_WORKSPACE` → `DELETE_WORKING_DIRECTORY`、`CLEAR_WORKSPACES` → `CLEAR_WORKING_DIRECTORIES`、`TOGGLE_WORKSPACE` → `TOGGLE_WORKING_DIRECTORY`、`SET_WORKSPACE_DEFAULT_BRANCH` → `SET_WORKING_DIRECTORY_DEFAULT_BRANCH`、`INIT_GIT_REPO` 参数 `workingDirectoryId`、`DELETE_WORKTREE` 参数 `workingDirectoryId`、`WORKSPACE_ARCHIVE_IMPACT` → `WORKING_DIRECTORY_ARCHIVE_IMPACT`（`workingDirectoryArchiveImpact`）、`IMPORT_HISTORY_SESSIONS` 参数 `workingDirectoryId`、`CREATE_SESSION` 入参 `workingDirectoryId`、`CREATE_WORKGROUP` 入参 `workingDirectoryId`、`CREATE_CLOUD_HOST_ISSUES_LINKAGE`/`UPDATE_CLOUD_HOST_ISSUES_LINKAGE` 入参 `workingDirectoryId`；字段选择仅用新字段，consumed variables 命名同步。 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 手写类型：`ControllerWorkspaceData` → `WorkingDirectoryData`、`WorkspaceArchiveImpactData`/`WorkspaceArchiveImpactQuery` → `WorkingDirectoryArchiveImpactData`/`WorkingDirectoryArchiveImpactQuery`、查询/操作类型名同步；`SessionData` 增 `workingDirectoryId?: string | null`；`WorkflowInstanceData` 字段 `workspaceId` → `workingDirectoryId`、`workspace` → `workingDirectory`；`WorkflowContinuationData.from/toWorkspaceId` → `from/toWorkingDirectoryId`；`ConfiguredWorkflowData.sourceWorkspaceId` → `sourceWorkingDirectoryId`；`CloudHostData` 增 `workingDirectoryId`、`defaultWorkingDirectory`、`hasDefaultWorkingDirectory`（移除旧 `defaultWorkspace`/`hasDefaultWorkspace` 使用）；`WorkgroupData.projectWorkspace` → `workingDirectory`；`CloudHostIssuesLinkageData.controllerWorkspaceId` → `workingDirectoryId`；`RepoKnowledgeBaseHostData`/`RepoKnowledgeBaseData` 用 `workingDirectoryId`/`workingDirectoryName`；`WorkgroupMemberWorktreeMode` 改用生成类型 canonical 值；保留 `WorkspaceData` 等租户工作区类型不变。 |
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | 查询/fragments：`workflowInstances` 变量/字段改 `workingDirectoryId`；`WorkflowInstance` 片段改 `workingDirectoryId`、`workingDirectory { id name }`；`continuationHistory { fromWorkingDirectoryId toWorkingDirectoryId }`；`ConfiguredWorkflow` 改 `sourceWorkingDirectoryId`；`repoWorkflowTemplates` 参数 `workingDirectoryId`；`continueWorkflowInstance`/`instantiateWorkflow` 输入 `workingDirectoryId`；`configureRepoWorkflow` 输入字段通过 `ConfigureRepoWorkflowInput`；更新 TS 类型接口。 |
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | `WorkgroupData.projectWorkspace` → `workingDirectory`；`CreateWorkgroup` mutation 入参字段 `workingDirectoryId`；`WorkgroupMemberData.worktreeMode` 类型接受 `WORKING_DIRECTORY`；`GetWorkgroup`/`GetWorkgroups`/`GetWorkgroupSummaries` 片段字段同步；能力/标签映射消费新值；保持与租户 `workspaceId` 区分。 |
| `apps/agent-web/src/graphql/knowledge-base.ts` | 修改 | 仓库知识库查询字段/变量改 `workingDirectoryId`/`workingDirectoryName`/`repoKnowledgeBases(workingDirectoryId)`；类型接口同步；知识库本体（`KnowledgeBase`）租户工作区字段不变。 |
| `apps/agent-web/src/graphql/home.ts` | 修改 | `HOME_OVERVIEW` 的 `workspaces` → `workingDirectories`（worktrees 字段保持）、`WorkflowInstance` fragment 用 `workingDirectoryId`/`workingDirectory`、`ConfiguredWorkflow` 用 `sourceWorkingDirectoryId`；`resourceWorkspaceId` 保留；lazy 字段选择保持。 |
| `apps/agent-web/src/graphql/preview.ts` / `custom-tool.ts` / `valut.ts` 等 | 审计 | 仅含租户工作区字段/描述的保持不变；更新引用旧字段的零散 GraphQL 片段（若存在）。 |

**工作目录 / 运行目录 / 云容器文案与组件（按功能域）**

| 文件 | 改动 | 内容 |
|---|---|---|
| **文件重命名（`git mv`）**：`apps/agent-web/src/components/settings/WorkspaceSection.tsx` → `WorkingDirectorySection.tsx`、`AddWorkspaceDialog.tsx` → `AddWorkingDirectoryDialog.tsx`、`WorkspaceManagerDialog.tsx` → `WorkingDirectoryManagerDialog.tsx`（及对应测试） | 重命名 + 修改 | 仅重命名语义为工作目录的组件；`stores/workspace.ts`、`WorkspaceSwitcher.tsx`、`components/workspace/WorkspaceMembersDialog.tsx`、`pages/WorkspacePage.tsx` 属于租户工作区保持不变。所有 import 路径同步。 |
| `apps/agent-web/src/components/settings/WorkingDirectorySection.tsx`（原 WorkspaceSection） | 修改 | 标题/空态/清空确认/删除确认/Worktree 目录选择弹窗/错误提示统一「工作目录」：`工作目录`、`暂无工作目录，点击「添加」开始配置`、`确定要清空所有工作目录吗？此操作不可撤销。`、`删除工作目录`、`删除工作目录将同时归档其下 N 个会话，是否继续？`、`选择 Worktree 工作目录`、`Git Worktree 工作目录`；内部变量/状态/测试 ID 按需改 `workingDirectoryId`（保持 `data-testid` 向后兼容或同步 E2E）；查询/mutation 切新 canonical；删除/清空/归档影响文案与行为不变。 |
| `apps/agent-web/src/components/settings/AddWorkingDirectoryDialog.tsx`（原 AddWorkspaceDialog） | 修改 | 标题「添加工作目录」，说明「选择要添加到工作目录的目录」；文件名/props 同步。 |
| `apps/agent-web/src/components/settings/WorkingDirectoryManagerDialog.tsx`（原 WorkspaceManagerDialog） | 修改 | 标题「管理工作目录」，说明「管理控制器「{name}」的工作目录」；props 名称同步；不改变 Dialog 行为。 |
| `apps/agent-web/src/components/settings/ControllerListSection.tsx` | 修改 | `新建云电脑` → `新建云容器`、空态「云容器功能未开通」、类型标签 `云容器` / `本地控制器`；无逻辑变化。 |
| `apps/agent-web/src/components/settings/SettingsCloudHostEntry.tsx` / `CloudStorageSection.tsx` / `CloudStorageDetailDialog.tsx` / `NewCloudStorageDialog.tsx` | 修改 | 云电脑→云容器、工作区→工作目录（当指控制器目录/云容器默认工作目录时）、`挂载的云容器：`、`云存储仍被云容器挂载`、`销毁云容器时自动归档`、`新建云容器时挂载`、`云容器已绑定...`等文案；错误映射/测试同步；租户工作区文案保持不变。 |
| `apps/agent-web/src/pages/ControllerConfigPage.tsx` | 修改 | 页签「工作区」→「工作目录」；面板标题/操作 `云容器`、`停止云容器`、`删除云容器`；面包屑「控制器与云容器」；GitHub 项目设置说明「初始化工作目录」；查询/mutation 切 canonical；默认工作目录默认匹配字段 `defaultWorkingDirectory`。 |
| `apps/agent-web/src/components/settings/HistorySessionDialog.tsx` | 修改 | `历史会话 - {workingDirectoryName}`、空态「该工作目录下没有未导入的历史会话」；查询参数 `workingDirectoryId`；类型字段同步。 |
| `apps/agent-web/src/components/settings/GitSettingsSection.tsx` | 修改 | 「对云容器与本地 Worktree 生效」等文案；租户工作区/成员逻辑不变。 |
| `apps/agent-web/src/lib/settings-categories.ts` | 修改 | 分类 label「控制器与云容器」、description 同步。 |
| `apps/agent-web/src/components/session/NewSessionDialog.tsx` | 修改 | 控制器目录选择器 label「工作目录」、加载「加载工作目录中...」、空态「暂无工作目录，请先在设置中管理工作目录」、aria-label「工作目录」、占位「选择工作目录」；云容器提示 `该云容器未运行，无法创建会话` / `云容器未运行，暂不可创建会话`；Git Worktree 文案「启用 Git Worktree 隔离运行目录」；自定义 MCP（工作区）保留（租户工作区）；提交 `CreateSessionInput.workingDirectoryId`；默认工作目录匹配新字段。 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | 环境信息 tooltip/title 与列 label：`运行目录`（原 `工作目录`），保留 Worktree 名称；`Session.workingDirectoryId` 如需展示用工作目录；不改 session 数据字段。 |
| `apps/agent-web/src/components/session/TerminalCard.tsx` | 修改 | 终端卡片 cwd 行 label「运行目录」；其他 terminal 逻辑不变。 |
| `apps/agent-web/src/components/ui/env-capsule-popover.tsx` | 修改 | 环境信息 Popover 的 cwd row label「运行目录」；Worktree/主机/Harness 不变。 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | 只读/错误提示文案：`WORKSPACE_MISSING` → 「工作目录已不存在，会话记录仅供只读回看。」；`WORKSPACE_PATH_INVALID` → 「控制器上的运行目录路径已不存在。」；`WORKSPACE_SHARED` 映射在 `lib/git-error-messages.ts`；其它只读场景（控制器/云容器终态）用「云容器」；枚举值不变。 |
| `apps/agent-web/src/components/session/HandoffSessionDialog.tsx` / `preview/*` / `AcpCard.tsx` / `RevertConfirmDialog.tsx` / `ToolCallCard.tsx` / `AgentCapabilityPanel.tsx` | 修改（文案审计） | 若文案涉及会话路径改「运行目录」、云电脑→云容器、项目工作区→工作目录；租户工作区保持不变；纯交互逻辑不变。 |
| `apps/agent-web/src/components/cloud-host/*.tsx/.ts`（`NewCloudHostDialog`、`StopCloudHostDialog`、`DeleteCloudHostDialog`、`GithubProjectSetupDialog`、`GithubSetupProgressDialog`、`IssuesLinkageDialog`、`CloudHostIssuesLinkageSection`、`RepoWorkflowSection`、`RepoWorkflowPromptDialog`、`CloudHostWorkloadsSection`、`cloud-host-status.ts`） | 修改 | 全部用户可见 `云电脑`/`云主机` → `云容器`；本地联动选择器「项目工作区」→「工作目录」、`暂无工作目录`；`defaultWorkspace`/`hasDefaultWorkspace` 字段消费改为 `defaultWorkingDirectory`/`hasDefaultWorkingDirectory`；`controllerWorkspaceId` 入参/字段改 `workingDirectoryId`；错误映射/测试同步；新建/停止/删除行为与会话丢失/归档确认语义不变。 |
| `apps/agent-web/src/components/workflow/*.tsx/.ts`（`ConfigureRepoWorkflowDialog`、`ContinueWorkflowDialog`、`InstantiateWorkflowDialog`、`WorkflowInstanceCard`、`template-validation.ts`、`RepoWorkflowPromptDialog` 等） | 修改 | 选择器/阻断原因/摘要文案中表示控制器目录的「工作区」→「工作目录」（`请选择一个工作目录`、`当前工作目录不支持 Git...`、`当前工作目录不是 Git 仓库...`、`未知工作目录`）；`ContinueWorkflowDialog` 变量/提交 `workingDirectoryId`、历史续接字段新名；`WorkflowInstanceCard` 展示 `workingDirectory?.name`；`ConfigureRepoWorkflowDialog` 字段 `workingDirectoryId`；提示词/错误文案 `云电脑`→`云容器`；租户工作区文案不改。 |
| `apps/agent-web/src/components/workgroup/*.tsx` + `lib/workgroup-worktree.ts` | 修改 | `CreateWorkgroupDialog`：`项目工作区` → `工作目录`（`选择工作目录`/`暂无工作目录`/`该控制器暂无可用工作目录`、aria-label、提交字段 `workingDirectoryId`、文案「不建 Worktree（直接使用工作目录）」）；`WorkgroupEnvironmentSummary`：`项目工作区` → `工作目录`、缺失提示「工作目录不可用或已删除」；`WorkgroupDashboardTab`/`WorkgroupWorktreesTab`：「直接使用工作目录」；`lib/workgroup-worktree.ts`：成员模式 `WORKING_DIRECTORY` 标签「直接工作目录」，`WORKSPACE` 旧值仅作为兼容读输入映射同标签（或删除旧分支因生成类型允许兼容；保留兼容映射窗口），`worktreeScope` null 标签「直接工作目录」；`workgroup.ts` GraphQL 字段同步；测试（含 browser）同步。 |
| `apps/agent-web/src/components/knowledge-base/RepoKnowledgeBaseSection.tsx` / `pages/KnowledgeBasePage.tsx` | 修改 | 仓库知识库候选/字段 `workingDirectoryId`/`workingDirectoryName`；文案「本地工作目录」「云容器工作组件」；错误「工作目录不存在」；上传/展开/缓存行为不变；知识库本体租户工作区文案保留。 |
| `apps/agent-web/src/components/sidebar/HostsPanel.tsx` / `components/Sidebar.tsx` / `components/Sidebar/*` / `components/layout/*` / `pages/MainLayout.tsx` / `pages/HomePage.tsx` | 修改 | 主机与网关树「控制器/云容器 → 工作目录 → Worktree」；`暂无主机或云容器`；新建云容器按钮/aria/title；`新建工作目录` title/aria；未创建默认工作目录提示；云容器未运行提示；侧栏/首页默认会话自动进入注释/文案；租户工作区切换/管理文案不变。 |
| `apps/agent-web/src/components/worktree/WorktreeSidebarGroup.tsx` / `DeleteWorktreeConfirmDialog.tsx` | 修改 | props `workspaceName` → `workingDirectoryName`（或别名兼容内部调用），文案「工作目录」「{workingDirectoryName}（默认）」；删除确认「确定要删除 {workingDirectoryName} 下的 worktree ...」；Worktree 行为不变。 |
| `apps/agent-web/src/components/knowledge-base/CreateKnowledgeBaseDialog.tsx` / `KnowledgeBasePreview.tsx` / `components/settings/*` 其余（`ValutSection`、`Custom*`、`ProviderSection`、`ModelSection`、`ModelItem`、`ProviderItem`、`CloudStorage...`、`WorkspaceContextBanner` 等） | 审计/仅必要修改 | 租户工作区/工作区级资源文案保留；仅将指向控制器目录/云容器的文案改为「工作目录」「云容器」；不改变租户工作区权限/只读提示。 |
| `apps/agent-web/src/lib/*` | 修改 | `status-matrix.ts`：云容器状态标签 `STOPPED` 按 PRD 界面描述统一改为「已停止」（C9 裁决：改文案并同步更新既有测试/E2E 断言；不改后端状态枚举与生命周期）、注释「云电脑」→「云容器」；`cloud-host-agent-gear.ts`：错误映射/文案云容器；`model-config-notice.ts`：提示「已保存并下发到运行中的云容器...」；`cloud-storage.ts`：`storage is attached` 文案云容器；`harness-login.ts`：注释/文案云容器；`git-error-messages.ts`：`WORKSPACE_SHARED` → 「当前工作目录正被其他活跃会话共享，无法执行写操作」、`PATH_OUT_OF_BOUNDS` → 「文件路径不在当前会话运行目录内」；`revert-errors.ts`：`workspace is shared...` → 「当前工作目录被其他活跃会话共享，请改用 Worktree 会话。」；`handoff-error-messages.ts`：「无运行目录」；`resource-scope.ts` 注释/文案云容器；`settings-categories.ts` 更新；`lib/workspace-path.ts` → `lib/working-directory-path.ts`（若有引用同步，纯函数语义不变）；`stores/repo-workflow-prompt.ts`：文案「同一工作目录不再自动弹」；`lib/knowledge-base.ts` 仓库知识库错误映射补充 `Working directory not found` → 「工作目录不存在或已失效」，租户工作区错误保持；`lib/notification-labels.ts` `WORKSPACE` 租户工作区保持；`lib/pat.ts`/`lib/valut.ts`/`lib/custom-mcp.ts`/`lib/custom-tool.ts`/`lib/api-base.ts`/`lib/apollo.ts` 租户工作区语义保持不变（仅按需清理注释）。 |
| `apps/agent-web/src/hooks/useGithubProjectForm.ts` / `useCloudHostProvisioning.ts` / `useWorkspaceContextSync.ts` | 修改 | 表单 props `defaultWorkspace`→`defaultWorkingDirectory`、`hasDefaultWorkspace`→`hasDefaultWorkingDirectory`；创建云容器/克隆路径/工作目录文案改云容器/工作目录；租户工作区同步 hook 保持逻辑不变（仅注释）。 |
| `apps/agent-web/src/stores/workspace.ts` / `pages/WorkspacePage.tsx` / `components/WorkspaceSwitcher.tsx` / `components/workspace/WorkspaceMembersDialog.tsx` / `lib/workspace-source.ts` | 零语义改动 | 均为租户 `Workspace` 语义（多租户二期），保持命名与文案；只做全量 grep 确认不误改。 |
| `apps/agent-web/src/**/__tests__/**` / `*.test.tsx` / `*.browser.test.tsx` | 修改/新增 | 上述所有组件/文案/GraphQL 操作/生成类型对应的 unit/browser 测试断言同步更新（重点：`WorkspaceSection.test.tsx` → `WorkingDirectorySection.test.tsx`、`NewSessionDialog.test.tsx`/`.browser.test.tsx`、`ControllerConfigPage.test.tsx`、`CreateWorkgroupDialog.test.tsx`、`WorkgroupEnvironmentSummary.test.tsx`、`WorkgroupWorktreeModes.browser.test.tsx`、`cloud-host/__tests__/*`、`settings/__tests__/*`、`knowledge-base/__tests__/*`、`lib/__tests__/git-error-messages.test.ts`、`status-matrix.test.ts`、`workgroup-worktree.test.ts`、`graphql/__tests__/home.test.ts` 等）；新增浏览器测试断言：工作目录/云容器文案、窄屏无横向溢出（沿用 `expectNoHorizontalOverflow`）、`Worktree` 仍展示 `Worktree`、环境胶囊/终端显示「运行目录」。 |

#### 3.3.2 admin-web

| 文件 | 改动 | 内容 |
|---|---|---|
| `apps/admin-web/codegen.ts` / `src/graphql/generated/*` | 零结构变更/重新生成校验 | 后台契约仅注释更新；如需保持生成文件与契约同步执行 `pnpm --dir apps/admin-web run graphql:codegen`（不手改生成文件）；类型/操作字段无变更。 |
| `apps/admin-web/src/graphql/types.ts` / `queries.ts` / `mutations.ts` | 修改（仅注释/操作描述） | 注释中 `云电脑` → `云容器`；GraphQL 操作/字段名保持（`cloudHostId` 等代码标识按 D3 不改）；生成类型无需结构变更。 |
| `apps/admin-web/src/components/AdminLayout.tsx` | 修改 | 侧栏导航 `云端容器` → `容器运行时实例`；其余分组不变。 |
| `apps/admin-web/src/pages/CloudContainersPage.tsx` | 修改 | 标题「容器运行时实例」、说明「查看 cloud-controller 管理的容器运行时实例状态、工作负载与执行日志。」、空态「暂无容器运行时实例」/「点击「启动」创建一个空闲测试容器运行时实例」；表格/轮询/操作逻辑不变。 |
| `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx` | 修改 | purpose 标签 `云电脑（harness）` → `容器运行时实例（harness）`；说明「启动容器运行时实例」；表单字段/提交行为不变。 |
| `apps/admin-web/src/components/cloud-containers/DestroyConfirmDialog.tsx` / `WorkloadLogsDialog.tsx` / `labels.ts` | 修改 | 描述/标签中 `容器` 按上下文明确为「容器运行时实例」；确认/日志行为不变。 |
| `apps/admin-web/src/pages/CloudHostSpecsPage.tsx` / `components/cloud-host-specs/SpecTable.tsx` / `DeleteSpecDialog.tsx` / `SpecFormDialog.tsx` | 修改 | 标题/描述/空态/确认弹窗 `云电脑` → `云容器`；规格标题可按「云容器规格」统一，保留「规格」核心词；「三项全 0 = 不限制容器」保留规格语义（不改变校验/价目/CRUD）。 |
| `apps/admin-web/src/pages/ModelConfigPage.tsx` / `HarnessConfigsPage.tsx` | 修改 | 说明/配置项文案 `云电脑` → `云容器`；`HarnessConfigsPage` 压缩指令与模型下发配置行为不变。 |
| `apps/admin-web/src/pages/BillingPage.tsx` / `components/billing/InvoiceTable.tsx` / `pages/ReconciliationPage.tsx` | 修改（仅文案） | 分类/对账展示中 `容器` 按业务语义明确为「云容器」或「容器运行时实例」（云存储/账单仍按原状）；不改账务接口/金额/历史明细。 |
| `apps/admin-web/src/lib/status-labels.ts` / `cloud-host-spec.ts` 等注释 | 修改（仅注释/标签） | `云端容器` 组标签改「容器运行时实例」；`云电脑` 注释/标签改「云容器」；不改状态逻辑。 |
| `apps/admin-web/src/**/__tests__/**`（`AdminLayout.test.tsx`、`CloudContainersPage.test.tsx`、`CloudHostSpecsPage.test.tsx`、`status-labels.test.ts` 等） | 修改 | 文案断言/查询同步为「容器运行时实例」「云容器」「云容器规格」；UI/UX 静态守卫测试继续通过。 |

#### 3.3.3 前端命令参考

```bash
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run graphql:codegen
pnpm --dir apps/admin-web run graphql:check
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run lint
pnpm --dir apps/admin-web run test:unit
```

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/migrations/046-working-directory-expand.ts` / `047-working-directory-migrate.ts` | 新增（Phase 1） | 见 §3.2.1 与 §6；`046` 始终注册到 `servers/agent-api/src/index.ts` 的 `runMigrations([...])`（045 之后）；`047` **仅在 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true` 时注册进迁移列表**（flag=false 不执行、不写 `migrations` 账本，避免滚动期提前把存量改为旧实例无法识别的 `WORKING_DIRECTORY`）；迁移 runner 已具备 `migrations` 账本与锁，不新增迁移框架；失败日志走结构化 logger，不阻塞启动（旧字段 dual-read 仍可用，需监控告警）。 |
| `servers/agent-api/src/config/index.ts` | 修改 | 新增临时可选开关 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL`（默认 `false`，见 §7.4）；**无新增必填 env**；`ZAG_DEFAULT_WORKSPACE` 等执行侧 env 保持原名。 |
| `aspire/AgentGear.AppHost/*` | 零改动 | 不新增服务/容器/必填参数；默认即满足兼容开关缺省；如需灰度验证 canonical 写入可在部署侧注入可选 env，不修改 AppHost 代码。 |
| `deploy/**` / `packages/observability/**` | 零改动 | 不新增镜像/构建步骤/协议；`packages/observability/src` 单源与各运行时副本不修改（`workspaceId` 仍租户语义，不新增日志字段/脱敏规则）；不执行 sync 脚本以外变更。 |
| 兼容使用观测 | 新增日志事件（代码内） | `services/working-directory-alias.ts` 记录 `component: 'compat-working-directory'`、`event: 'compat.working_directory.legacy_alias_used'`（字段 `surface`, `legacyName`, `canonicalName`），用于 §8 C4 清理门槛；不记录 token/路径/请求体；可选在拉取日志侧统计。 |
| 发布/回滚物料 | 文档 | 本计划 §7 上线单；无新环境变量 `CONFIG` 文件模板/Secret 变更；回滚依赖旧字段/旧集合保留（C4/C5 方案）。 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20261217-feat-working-directory-cloud-container.md` | 新增（本文件） | 本实现计划；随 PR 提交。 |
| `docs/engineering/plan/20261217-feat-working-directory-cloud-container-api-spec.md` | 新增 | 独立 API 集成测试 spec；随 PR 提交。 |
| `tests/api/src/agent-api/working-directory-cloud-container.test.ts` | 新增 | 按 API spec `API-WDC1~31` 落地；不得以修改既有旧用例替代。 |
| `tests/api/src/agent-api/working-directory-cloud-container-support.ts` | 新增 | 该套件夹具/helper（fake controller 复用 `workflow-resource-scope-support.ts` / `repo-knowledge-base.test.ts` 样板；PAT/control-plane 复用 `support/control-plane.ts`；团队工作区复用 `support/workspace-fixtures.ts`；graphql/mcp/redis/db 辅助函数）。 |
| `tests/api/src/agent-api/*.test.ts`（既有受影响套件） | 修改 | 将既有用例中的旧 GraphQL 操作/字段改为 canonical 兼容路径并保留旧别名兼容断言（`workspace.test.ts`、`cloud-host*.test.ts`、`workflow*.test.ts`、`workgroup*.test.ts`、`repo-knowledge-base.test.ts`、`multi-tenant.test.ts`、`home.test.ts`、`session*.test.ts`、`pty-terminal.test.ts`、`control-plane-mcp-tools.test.ts`、`control-plane-mcp-protocol.test.ts`、`control-plane-mcp-isolation.test.ts` 等）；错误文案/字段名断言同步；不自造新 mock 协议，复用真实 fixture。 |
| `tests/api/src/admin-api/*.test.ts` | 修改 | `billing*.test.ts` / `cloud-host*.test.ts` / `tenant-team.test.ts` 等涉及 `云电脑` 预期文案/描述的断言更新（实现代码改动对应）；`API-WDC30` 新增在 `working-directory-cloud-container.test.ts` 或 admin-api 套件内均可（spec 指定主套件）。 |
| `tests/api/src/cloud-controller/*.test.ts` | 修改 | 若断言 `云电脑参数非法` / `云电脑未接受升级指令` 则更新为 `云容器...`；`internal-api` / `worker-handshake` 行为断言保持零变化。 |
| `tests/api/src/controller-api/*.test.ts` | 零行为改动 | 协议零变更，仅随整仓 `pnpm test` 回归；不修改断言。 |
| `tests/e2e/src/*.spec.ts` + `tests/e2e/src/helpers.ts` | 修改 | 更新因术语变化而失效的可见文本/选择器断言（`admin-cloud-container`、`admin-team-tenant`、`cloud-host-issues-linkage`、`cloud-host-readonly`、`cloud-host-repo-workflow`、`cloud-host`、`cloud-storage*`、`github-workload`、`harness-login`、`home`、`local-controller-feature-parity`、`model-config-sync`、`repo-knowledge-base`、`session-*`、`settings-cloud-host-upgrade`、`settings-controller*`、`settings-history-session`、`workgroup`、`workspace` 等）；不新增无关 E2E，`@smoke` 黄金路径回归通过。 |
| 前端静态术语/UI 守卫 | 修改/新增 | 各端 `src/__tests__/ui-ux-standards.test.ts` 保持；可选新增 `apps/agent-web/src/__tests__/terminology.test.ts` 对用户可见源文件字面量扫描（排除历史注释/测试/生成文件），断言不再出现 `云电脑`、`云主机`、`项目工作区`、`控制器工作区`；若采用须先确认不误伤租户工作区组合词并随实现交付。 |
| 文档同步 | 修改 | `docs/knowledges/domain/30-控制器/00-上下文概览.md` 修正契约表操作名/去重行；`docs/engineering/design/20261130-design-system-spec.md`、`20261130-pages-and-ia-spec.md`、`20261130-mobile-minimal-core-spec.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/frontend-testing-architecture.md`、`packages/agent-controller/README.md` 术语同步；不修改历史 proposal/product/acceptance 归档。 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片，禁止一次性堆测试）

按可独立演进的垂直切片依次推进；每个切片先写失败测试（RED）→ 最小实现（GREEN）→ 重构，且一次只为一个可观察行为写测试：

1. **别名归一切片**：先写 `working-directory-alias.test.ts`（新/旧/同值/冲突/缺失、MCP 映射、枚举归一、旧错误翻译）→ 实现 `working-directory-alias.ts`。
2. **工作目录聚合切片**：先写 `working-directory.test.ts`（CRUD/10 上限/重复路径/删除连带归档/清空失败中止/双集合双写/旧集合 fallback/错误码）→ 实现模型重命名 + compat + `WorkingDirectoryService`。
3. **迁移切片**：先写 `046/047 *.test.ts` 与 `index.migration-gating.test.ts`（幂等、`_id`、字段仅补空、枚举回填、索引、旧结构保留、日志脱敏、开关 false 时不注册 047/不写账本）→ 实现迁移并注册 `index.ts`。
4. **契约守卫切片**：先改/写 schema 守卫测试（canonical + alias 双向一致）→ 实现手写 schema + resolver 别名；跑 `graphql:codegen` + `graphql:check`。
5. **业务集成切片**：按 Session → Workflow → Workgroup → CloudHost → KnowledgeBase → ControlPlane MCP → Workflow Admin/Orchestrator MCP 顺序，每个模块先写双向参数/兼容/错误码/权限回归测试（L3 API 行为先在服务/解析器单测锁定，再由独立 API spec 端到端覆盖）→ 实现服务/resolver 改动。
6. **前端 L1→L2 切片**：契约生成通过后，先改/写 L2 unit/browser 测试（文案「工作目录/运行目录/云容器」、`WORKING_DIRECTORY` 标签、旧 `workspace` 操作切换、无横向溢出）→ 实现组件/操作；`pnpm run test:unit` / `test:browser` 逐层转绿。
7. **文案子项目切片**：admin-web/agent-web、admin-api/cloud-controller/agent-controller 先补/改断言再改文案，保证所有失败断言对应明确行为/文案变化。
8. **L3/L4 收口**：按独立 API spec 落地 `tests/api` 测试并运行；更新 E2E 选择器后串行执行（禁止与 API 套件并行，见 `tests/api/AGENTS.md` / `tests/e2e/AGENTS.md`）。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 | 本次落点 | DDD 约束 |
|---|---|---|
| `30-控制器`（WorkingDirectory 聚合） | `WorkingDirectory` 模型/服务为唯一写方；`agent-api` 负责工作目录 CRUD/Git/Worktree 中继；控制器可见性继续跟随 `Controller`（团队共享），不挂 `workspace-scope` | 聚合内不变量（10 上限、重复路径、删除连带归档失败中止）留在 `WorkingDirectoryService`；兼容层只做新旧名映射（ACL），不污染聚合内领域语言；resolver 保持薄转发。 |
| `20-工作区`（Workspace 租户边界） | 零模型/权限改动；`workspaceId` / `resourceWorkspaceId` / `x-workspace-id` / PAT allowlist 语义不变 | 不把工作目录 id 当租户工作区校验；服务入口按字段名显式解析并各自报错，防越权猜测 id（提案 §3.3）。 |
| `40-云资源与Harness`（CloudHost / CloudContainer） | `CloudHost` 产品实体保持代码标识，新增 `workingDirectoryId` 字段与默认工作目录读模型；`CloudContainer` 运行实例保持代码/协议，仅后台/文档称「容器运行时实例」 | 默认工作目录路径解析仍归 agent-api `CloudHostService`；`cloud-controller` 不读 `workingdirectories`；不改变生命周期聚合状态机。 |
| `50-会话与交互`（Session） | `Session.workingDirectoryId` 引用工作目录；`Session.workspaceId` 引用租户工作区；`cwd/worktreePath` 字段不变，展示称「运行目录」 | 会话归属/只读判定（`WORKSPACE_MISSING`）继续由 `SessionService` 计算；旧字段仅 compat 读回退，新代码只写 canonical+旧字段双写。 |
| `60-工作流`（WorkflowInstance / ConfiguredWorkflow / Trigger） | 实例/配置/接续历史/Issue 触发引用工作目录；`resourceWorkspaceId` 保持租户工作区 | 工作流不可变语义、接续/删除/模板扫描行为不变；别名归一在 resolver/MCP 入口完成，服务内部只用 canonical 参数；`workingDirectoryId` 归属校验走 `WorkingDirectoryService`。 |
| `C0-工作群组`（Workgroup / Member） | 工作组绑定 `workingDirectoryId`；成员级 `worktreeMode` 枚举新增 `WORKING_DIRECTORY`（旧 `WORKSPACE` ACL 归一）；`workgroup` 读投影 `workingDirectory` | 枚举归一与哈希/策略矩阵集中在 `workgroup/worktree-mode.ts`；写入存储兼容值由开关集中控制，业务逻辑只消费 canonical 枚举；`workspaceId` 租户语义不混用。 |
| `B0-知识库`（RepoKnowledgeBase） | 仓库知识库只读投影以 `workingDirectoryId` 为关联键；缓存键新前缀 `wd:`、旧 `ws:` 只读回退 | 仓库为唯一事实源，不新增集合/不落库；host 解析统一 `resolveHostForWorkingDirectory`；不改变权限/可见性矩阵。 |
| `90-密钥与工具` / 控制面 MCP | `ControlPlaneMcpTools` 输出 canonical + 旧 alias；`toToolError` 新增 `WORKING_DIRECTORY_NOT_FOUND`，与 `WORKSPACE_NOT_FOUND` 分码 | 对外工具契约适配层（ACL）隔离旧参数；PAT allowlist 仍只对租户工作区裁决；工作目录由服务层按控制器归属/可见性校验。 |
| `E0-资源进程域` / `80-计费与计量` / `A0-GitHub集成` | 无模型/状态机变更；仅字段引用随上游模型新名同步 + 注释术语 | 资源进程域仍按 `resourceScopeId`/租户 `resourceWorkspaceId` 逻辑；计费/账本不改规则，历史记录不改写。 |

## 5. 测试矩阵

> 测试分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约、L2 前端 unit/browser、L3 后端 API 集成（独立 spec `20261217-feat-working-directory-cloud-container-api-spec.md`）、L4 精简 E2E（只做既有黄金路径回归与文案断言更新，不新增 UI 穷举）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| 后端 unit | 别名归一 / 旧错误翻译 / 枚举映射 | T-WDC1：新旧二选一、同值幂等、冲突/缺失 `BAD_USER_INPUT`；`WORKSPACE` → `WORKING_DIRECTORY`；旧 GraphQL 路径错误文案兼容；兼容日志字段不含敏感信息 | `servers/agent-api/src/services/working-directory-alias.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/working-directory-alias.test.ts` |
| 后端 unit | WorkingDirectory 聚合与双写 | T-WDC2：CRUD/上限 10/重复路径/默认分支/toggle/删除清空连带归档失败中止；新旧集合同 `_id` 双写、旧集合 fallback、字段读写 fallback、错误码 | `services/working-directory.test.ts`、`services/working-directory-default-branch.test.ts` | `pnpm --dir servers/agent-api test -- run src/services/working-directory.test.ts` |
| 后端 unit | GraphQL schema 契约守卫 | T-WDC3：canonical 类型/字段/参数/枚举 + 旧 `@deprecated` 别名逐字段一致；`WorkingDirectory.worktrees` 双扩展；无重复类型/字段冲突 | `graphql/schemas/working-directory.test.ts`、`home.test.ts`、`workflow.test.ts`、`workgroup.test.ts`、`session.test.ts`、`cloud-host.test.ts`、`knowledge-base.test.ts` | `pnpm --dir servers/agent-api test -- run src/graphql/schemas` |
| 后端 unit | Resolver/服务业务与权限 | T-WDC4：每个模块新/旧入参矩阵、旧别名错误翻译、权限/未登录/只读、session/workflow/workgroup/cloud-host/repo-kb/control-plane MCP 行为零回归；日志脱敏 | `graphql/resolvers/*.test.ts`（新增 `working-directory.test.ts` + 更新既有）、`services/*.test.ts`、`services/workflow/*.test.ts`、`services/workgroup/*.test.ts`、`services/control-plane-mcp/*.test.ts` | `pnpm --dir servers/agent-api test` |
| 后端 unit | 迁移 046/047 | T-WDC-MIG1~9：幂等重跑零变化、`_id` 保留、仅补缺失新字段、tenantId 回填、枚举回填、新索引创建、旧集合/旧字段/旧索引保留、日志结构化脱敏；T-WDC-MIG9：flag=false 不注册 047/不写账本、flag=true 才注册执行 | `migrations/046-working-directory-expand.test.ts`、`047-working-directory-migrate.test.ts`、`index.migration-gating.test.ts`、`models/tenant-isolation.test.ts`、`models/workspace-isolation.test.ts` | `pnpm --dir servers/agent-api test -- run src/migrations` |
| 后端 unit | admin-api / cloud-controller / agent-controller 文案 | T-WDC5：错误文案 `云容器 ID 非法`、`云容器参数非法`、`云容器未接受升级指令`、`云容器运行环境缺失`、`云容器未绑定 Github 项目`；标识/协议/计费逻辑零变化断言 | 对应 `servers/admin-api/src/**/*.test.ts`、`servers/cloud-controller/src/services/workload-dispatcher.test.ts`、`routes/internal-api.test.ts`、`packages/agent-controller/src/github/**/*.test.ts` | 各子项目 `pnpm test` / `pnpm build` |
| 前端 L1 | GraphQL codegen 契约 | canonical 操作类型可编译、旧字段不再被 agent-web 代码引用、无 schema 漂移 | `apps/agent-web/src/graphql/generated/*`、`apps/admin-web/src/graphql/generated/*` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build`；`admin-web run graphql:check && build` |
| 前端 L2 unit | 组件/文案/错误映射/Store/Hook | T-WDC-WEB1~N：工作目录标题/空态/删除确认/清空确认、新建会话/工作流/工作组选择器「工作目录」、环境胶囊/终端/Header「运行目录」、云容器全量文案、`WORKING_DIRECTORY` 标签、租户工作区文案保持、GraphQL 操作新字段、错误文案映射、admin 后台标题/弹窗；既有 UI/UX 静态守卫（≥12px/颜色 token/无硬编码） | `apps/agent-web/src/**/__tests__/*.test.tsx`、`apps/admin-web/src/**/__tests__/*.test.tsx`（更新受影响断言 + 新增术语断言） | `pnpm --dir apps/agent-web run test:unit`；`pnpm --dir apps/admin-web run test:unit` |
| 前端 L2 browser | 真实 Chromium 布局/交互/窄屏 | T-WDC-WEB-B1~B3：新建会话/实例化/创建工作组选择器长路径不溢出、确认弹窗/环境胶囊/终端卡「运行目录」渲染、窄视口无横向溢出（`expectNoHorizontalOverflow`） | `NewSessionDialog.browser.test.tsx`、`WorkgroupWorktreeModes.browser.test.tsx`、`CreateWorkgroupDialog`/新增相关 `.browser.test.tsx`、`ui/__tests__/popover.test.tsx` 等 | `pnpm --dir apps/agent-web run test:browser` |
| L3 API 集成 | 跨服务 GraphQL/MCP/DB/Redis | 独立 spec `API-WDC1~31`：canonical + 旧别名、所有非空入参归一矩阵、`BAD_USER_INPUT`、旧错误兼容、`WORKING_DIRECTORY_NOT_FOUND` vs `WORKSPACE_NOT_FOUND`、MCP 输出/输入/枚举、缓存键双读、历史旧集合/旧字段 fallback、权限/多租户/只读、admin 文案 | `tests/api/src/agent-api/working-directory-cloud-container.test.ts` + `-support.ts`；`tests/api/src/agent-api/*.test.ts` 既有回归 | `pnpm --dir tests/api test -- run src/agent-api/working-directory-cloud-container.test.ts` + `pnpm --dir tests/api test` |
| L4 E2E | 跨服务核心用户路径 | 既有 smoke/黄金路径（登录、云容器创建/停止/删除、工作目录管理、新建会话、工作流/工作组、云存储、知识库、设置页）文案与交互回归；`@smoke` 通过；不新增冗余 E2E | `tests/e2e/src/*.spec.ts`（重点 `cloud-host.spec.ts`、`settings-workspace*.spec.ts`、`workflow.spec.ts`、`workgroup.spec.ts`、`session-*.spec.ts`、`admin-cloud-container.spec.ts`、`cloud-host-issues-linkage.spec.ts`、`repo-knowledge-base.spec.ts`） | `pnpm --dir tests/e2e run test:smoke`（串行，不与 API 并行） |

**回归底线**：既有单测/API/E2E 中与本次改名的字段/文案/操作直接相关的断言必须更新为 canonical 路径（不得仅保留旧名），同时旧别名兼容断言必须覆盖到兼容窗口；所有 API 测试遵循 `tests/api/AGENTS.md`（Aspire 编排、串行）与 `tests/api/src/agent-api/working-directory-cloud-container-support.ts` 约定，不新增 mock 协议。

## 6. 数据模型与迁移执行顺序

### 6.1 集合 / 字段 / 索引映射与兼容策略

| 集合（不变/新建） | 旧字段 | canonical 字段 | 窗口期双读/双写 | 新索引（由迁移创建） | 旧索引用途/处置 |
|---|---|---|---|---|---|
| `controllerworkspaces` → **`workingdirectories`**（新集合，保留 `_id`） | 文档全字段 | `WorkingDirectory` 同构 | 新集合优先 + miss 回退旧集合；创建/更新/删除/toggle/默认分支同步写两集合（同 `_id`）；旧实例仍可读写旧集合 | `{userId:1, controllerId:1}`（code fact 仅此索引） | 旧集合在窗口结束后清理（`048`）；旧集合数据由 `046` 全量复制 |
| `sessions` | `controllerWorkspaceId` | `workingDirectoryId` | 写入双写；查询/投影 fallback 旧字段；`findAll` 工作目录筛选 `$or` 新旧字段 | `session_controller_working_directory` `{controllerId:1, workingDirectoryId:1}` | 旧索引 `session_controller_workspace`（迁移 022）保留至 `048` 删除 |
| `workflowinstances` | `workspaceId`；`continuationHistory[].fromWorkspaceId` / `toWorkspaceId` | `workingDirectoryId`；`continuationHistory[].fromWorkingDirectoryId` / `toWorkingDirectoryId` | 写入双写；查询/排序 fallback 旧字段；历史记录更新时兼容两种旧记录（服务层 read pick + 写双字段） | `workflow_instance_user_working_directory_created_id`、`workflow_instance_resource_working_directory_created_id` | 迁移 041 的旧索引 `*_workspace_*` 保留至 `048`；不修改历史迁移 041 源码 |
| `configuredworkflows` | `sourceWorkspaceId` | `sourceWorkingDirectoryId` | 写入双写；读取 fallback | 无新增（沿用现状） | 无旧索引 |
| `issue_workflow_triggers` | `workspaceId` | `workingDirectoryId` | 写入双写；读取 fallback；`status` 枚举不变 | 无新增（`uniq_issue_workflow_trigger` 键不含该字段） | 无 |
| `cloudhosts` | `workspaceId`（原项目工作区语义） | `workingDirectoryId` | 写入双写；读取 fallback；`resourceWorkspaceId` 保持租户工作区 | 无新增 | 无旧索引 |
| `cloud_host_issues_linkages` | `controllerWorkspaceId` | `workingDirectoryId` | 写入双写；读取/重复校验 fallback；`controllerId/workingDirectoryId/labelNameLower` 唯一性由服务层 + 窗口内旧唯一索引共同保障 | canonical 唯一索引 `uniq_cloud_host_issues_linkage_working_directory_label` 于清理阶段 `048` 创建（窗口内不建，见 C5） | 旧唯一索引 `uniq_cloud_host_issues_linkage_workspace_label` 保留窗口期；`048` 校验/建新后删除旧 |
| `workgroups` | `controllerWorkspaceId` | `workingDirectoryId` | 写入双写；读取 fallback；join 工作目录改查 `workingdirectories`（compat fallback） | 无新增（沿用 030/`resourceScopeId` 索引） | 无 |
| `workgroupmembers` | `worktreeMode = 'WORKSPACE'`（枚举值） | `worktreeMode = 'WORKING_DIRECTORY'` | 读侧全部归一 canonical；写侧由 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` 开关决定写 `WORKSPACE`（false）或 `WORKING_DIRECTORY`（true）；全部实例升级后翻 true | 无新增 | 清理阶段 `048` 二次 sweep 残留 `WORKSPACE` 并校验为 0 |
| `cloudcontainers` / `cloudstorages` / 其它 | — | — | 零字段改名；`cloudcontainers.workspaceId` / `cloudstorages.resourceWorkspaceId` 均为租户工作区，保持不变 | — | — |
| Redis 缓存 | `repo-knowledge-bases:ws:{workingDirectoryId}` | `repo-knowledge-bases:wd:{workingDirectoryId}` | 新键写/删；读新键 miss 回退旧键（可回填新键）；旧键 TTL 自然过期；不迁移 Redis 数据 | — | — |

### 6.2 迁移执行顺序（自动启动迁移 + 发布阶段）

```mermaid
flowchart LR
    A["阶段 1 Expand + 双写窗口<br/>046-working-directory-expand（始终执行）<br/>新集合复制 + 新字段回填 + 新非唯一索引<br/>旧集合/旧字段/旧索引保留<br/>flag=false：047 不注册执行、写旧 WORKSPACE"] --> B["阶段 2 全量升级后切换<br/>全部 agent-api 实例 R1 就绪<br/>WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true + 滚动重启<br/>047-working-directory-migrate 首次进入迁移列表执行<br/>WORKSPACE→WORKING_DIRECTORY + 残留校验"]
    B --> C["阶段 3 Cleanup（独立 PR）<br/>048-working-directory-contract<br/>最终回填校验 0 残留 + 建/切唯一索引<br/>删旧字段/旧集合/旧索引 + 移除别名与开关"]
```

1. **前置**：备份 MongoDB（至少 `controllerworkspaces` 与受影响集合）；确认部署计划按阶段推进（滚动期间保留旧实例可识别字段/集合/枚举）。
2. **阶段 1 — 046 Expand + 双写窗口**：先以 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` 未设置/`false` 滚动部署 `agent-api` R1：只有 `046` 在启动时执行（045 后；幂等、失败日志告警但 dual-read fallback 保障可用）；`047` 因 flag=false **不注册、不执行、不写迁移账本**；旧实例与新实例共存期间读写兼容（新代码双写旧集合/旧字段 + 按开关默认写旧枚举 `WORKSPACE`；读新字段 fallback 旧字段/旧集合/旧枚举归一），不会把存量 `WORKSPACE` 改为旧实例无法识别的 `WORKING_DIRECTORY`。
3. **阶段 2 — 全量升级后执行 047**：全部 `agent-api` 实例升级到 R1 后，将 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true` 注入并滚动重启（或按部署平台配置变更；仅 R1 实例运行且均识别新旧枚举，安全）；此时 `index.ts` 才将 `047` 纳入迁移列表并首次执行：幂等回填 `workgroupmembers.worktreeMode='WORKSPACE' → 'WORKING_DIRECTORY'`、校验 046 字段残留并输出 remaining 统计；此后新成员写入 canonical `WORKING_DIRECTORY`，API 输出始终 canonical。
4. **阶段 3 — 清理（后续清理 PR，不在本 PR 合入）**：执行 `048-working-directory-contract`：
   - 再次幂等回填所有旧字段→新字段与 `worktreeMode` 残留（含双写窗口内旧实例遗留）；
   - 断言残留计数为 0（失败中止清理，告警）；
   - 校验 `cloud_host_issues_linkages` 新键无冲突后创建 `uniq_cloud_host_issues_linkage_working_directory_label`，再删旧唯一索引；
   - 删除旧字段/旧索引/旧集合 `controllerworkspaces`（保留备份），移除 GraphQL/MCP 旧别名、旧枚举值 `WORKSPACE`、兼容开关与兼容代码；同时更新清理相关文档/领域模型。
5. **回滚边界**：阶段 1 仅执行 046、未改写存量枚举，新旧实例可读写旧集合/旧字段，应用可直接回滚上一版本镜像（新集合/字段保留不删即可）；阶段 2 已执行 047 且写 canonical `WORKING_DIRECTORY` 后，旧版本无法识别该枚举，回滚前必须先将开关恢复 `false` 并执行反向回填 `WORKING_DIRECTORY → WORKSPACE`（运维脚本/降级开关），确认 `workgroupmembers` 无 `WORKING_DIRECTORY` 残留后再回滚旧镜像；阶段 3 Contract 之后回滚需从备份恢复/反向迁移，不做在线回滚承诺。

## 7. 上线单

### 7.1 发布步骤（滚动发布，兼容窗口内不删除旧结构）

1. **发布前准备**：
   - 备份 MongoDB（至少 `controllerworkspaces`、`sessions`、`workflowinstances`、`configuredworkflows`、`issue_workflow_triggers`、`cloudhosts`、`cloud_host_issues_linkages`、`workgroups`、`workgroupmembers`）；确认 `agent-api`、`admin-api`、`controller-api`、`cloud-controller` 运行镜像版本与回滚镜像可用。
   - 确认 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` 未设置或 `false`（默认写旧 `WORKSPACE`，保证旧实例可读）。
   - 确认无正在执行的批量迁移维护窗口冲突；步骤 2 滚动部署 `agent-api` R1（阶段 1）时仅 `046-working-directory-expand` 由启动迁移执行（lease 锁）；`047-working-directory-migrate` 受 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` 开关门控（默认 `false` 时不注册执行、不写迁移账本），仅在步骤 7 全量升级且开启开关后才执行。
2. **部署 `agent-api` R1（新版本，含契约兼容 schema + `046` Expand 迁移，开关保持 `false`）**：
   - 滚动重启 `agent-api` 实例；观察启动日志 `migration/046-working-directory-expand` 完成统计与错误告警；确认迁移账本仅记录 `046` 成功、**未记录 `047`**（`047` 尚未注册/执行）。
   - 验证 GraphQL 新操作与旧别名均可用、MCP 新旧参数兼容、`WorkingDirectory` 双集合/字段双写生效（抽样 DB 核对同 `_id` 双集合与新旧字段同值）；确认 `workgroupmembers.worktreeMode` 存量仍为旧 `WORKSPACE`、旧实例读写正常。
3. **部署 `controller-api`**（零代码差异，按常规版本刷新即可；确认无新增字段/协议变更导致回归）。
4. **部署 `cloud-controller` 与 `agent-gear` 新版本**：仅用户可见文案/注释变化，协议/env 不变；验证云容器创建/停止/删除与升级链路、错误文案为「云容器」/「容器运行时实例」；本地控制器版本可渐进升级，不强制立即升级（协议零变化）。
5. **部署 `admin-api`**：发布新文案版本；验证后台云容器管理、规格、模型配置页文案与错误文案；不执行历史账本改写。
6. **部署 `admin-web`、`agent-web`**：前端使用 canonical GraphQL 操作与术语；发布前已通过 `graphql:check` + `build`；验证工作目录/运行目录/云容器文案、会话/工作流/工作组/知识库/设置页主路径。
7. **切 canonical 枚举写入并首次执行 `047`（全部 `agent-api` 实例升级到 R1 后）**：
   - 设置 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true` 并滚动重启 `agent-api`（此时线上全部实例均为 R1，已识别新旧枚举，安全）；
   - 观察启动日志 `migration/047-working-directory-migrate` 完成统计与错误告警；确认迁移账本首次记录 `047` 成功且 remaining 为 0；确认 `workgroupmembers.worktreeMode` 存量已回填为 `'WORKING_DIRECTORY'`、新创建成员写入 `'WORKING_DIRECTORY'`，GraphQL/MCP 输出均为 `WORKING_DIRECTORY`；
   - 观察至少一个业务周期（建议 ≥ 14 天，见 §8 C4）兼容别名调用日志为 0 后，另起清理 PR 执行 `048-working-directory-contract`（不在本次发布执行）。
8. **验收与归档**：执行 L3 API spec 全套串行回归 + `tests/api` 全量 + `tests/e2e` smoke + 前端 L2 全量；更新验收/领域模型回写；入口见 §9。

### 7.2 回滚方案

| 阶段 | 回滚动作 | 前提/风险 |
|---|---|---|
| 仅部署 `agent-api` R1（阶段 1：仅 `046` 已执行，`047` 未注册执行，开关保持 `false`，旧集合/旧字段保留） | 可直接回滚 `agent-api` 到上一版本镜像；旧版本继续读写旧集合 `controllerworkspaces` 与旧字段（新版本双写保证旧字段/旧集合有数据；046 复制的新集合保留但旧版本不读；存量 `worktreeMode` 仍为 `WORKSPACE`，旧版本可正常读取） | 046 迁移账本保留；047 未执行/未写账本；新版本已创建的双写行旧版本通过旧字段/旧集合可读；不要删除新集合/字段。 |
| 阶段 2 已切 `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true` 且 `047` 已执行（未到 Contract 阶段） | 先将开关恢复 `false` 并滚动重启，再执行反向迁移 `WORKING_DIRECTORY → WORKSPACE`（运维脚本，覆盖 `047` 回填的存量 + 窗口期 canonical 新写入），确认 `workgroupmembers` 无 `WORKING_DIRECTORY` 残留后，才可回滚旧镜像 | 旧版本不识别 `WORKING_DIRECTORY`；且 `047` 已写入迁移账本、后续重启不会自动再执行；必须完成反向回填与残留核验后回滚，否则成员读取报错。 |
| 已部署前端新版本 | 回滚 `agent-web` / `admin-web` 镜像；旧版本调用旧 GraphQL/MCP 别名仍由服务端兼容窗口支持（旧错误文案兼容由旧别名路径提供） | 需要服务端兼容窗口仍在（勿提前执行 048 清理）。 |
| 已部署 `cloud-controller` / `agent-gear` / `admin-api` 文案版本 | 可直接回滚镜像；无数据/协议变更（文案差异不影响数据） | 确认无新协议字段依赖。 |
| 已执行清理迁移 048（后续清理 PR） | 从发布前备份恢复旧字段/旧集合或前滚修复；不承诺在线回滚 | 清理 PR 发布前必须完整备份并单独评审；本 PR 不执行。 |

### 7.3 监控告警

- **迁移**：阶段 1 监控 `migration/046-working-directory-expand`；阶段 2 开启开关后监控 `migration/047-working-directory-migrate` 的 `migration completed`/`migration failed` 日志、每集合 scanned/copied/backfilled/remaining 统计；失败或 `remaining > 0` 告警并阻断后续清理（不阻断服务启动，但必须人工处理）；确认阶段 1 迁移账本无 `047` 记录、阶段 2 才有记录。
- **兼容别名使用**：按 `component: 'compat-working-directory'`、`event: 'compat.working_directory.legacy_alias_used'` 聚合统计 `surface`（graphql/mcp）与 `legacyName`；上线初期观察调用量下降；若异常偏高或旧参数冲突 `BAD_USER_INPUT` 激增，告警并排查调用方。
- **API 错误率**：GraphQL/MCP 5xx、`BAD_USER_INPUT`、`VALIDATION_ERROR`、`WORKING_DIRECTORY_NOT_FOUND`、`WORKSPACE_NOT_FOUND` 分类监控；确保两类 NOT_FOUND 错误码不串码。
- **双写一致性**：抽样/定时对账 `controllerworkspaces` vs `workingdirectories` 文档数/`_id` 差集，以及各集合新旧字段差异（`workingDirectoryId` vs 旧字段）；差异 > 0 告警（窗口期双写代码/迁移异常）。
- **枚举写值**：监控 `workgroupmembers.worktreeMode` 分布（`WORKING_DIRECTORY` / `WORKSPACE` / `INHERIT` 等）；确认开关切换后新写入 canonical；`WORKSPACE` 残留趋势下降。
- **业务回归信号**：工作目录 CRUD 报错率、工作流实例化/接续失败率（`Working directory not found`/`repo workflow...`）、会话创建/历史导入错误率、仓库知识库缓存命中与扫描失败率、云容器创建/停止/删除失败率、控制面 MCP 错误码分布；旧称术语抽样巡检（UI 文案自动化测试 + 人工/脚本按用户可见范围扫描，排除历史归档/用户自定义内容）。
- **日志脱敏**：确认新日志不打印 token/secret/请求体/用户路径敏感信息；`no-console` 守卫与契约 `contracts/observability.md` 脱敏规则保持通过。

### 7.4 环境变量清单

| 变量 | 必需性 | 默认 | 说明 |
|---|---|---|---|
| `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL` | 可选（临时兼容开关） | `false`（未设置/非法按 `false`） | `agent-api`：`false` 时新代码写旧枚举值 `WORKSPACE`（保障滚动期间旧实例可读）；全部实例升级后置 `true` 写 canonical `WORKING_DIRECTORY`。清理 PR 移除该开关及兼容写值。**非必填**，不配置同样可启动。 |
| 既有 `MONGODB_URI` / `REDIS_URL` / `INTERNAL_API_TOKEN` / `JWT_SECRET` / `CREDENTIAL_ENCRYPTION_KEY` / `OTEL_*` 等 | 不变 | — | 复用现有配置，新增无必填 env、无新 Secret/Key/端口/频道。 |
| `ZAG_DEFAULT_WORKSPACE` / `ZAG_HOST_*` / `ZAG_CONTROLLER_*` / `ZAG_USER_*` 等执行侧 env | 不变（显式豁免改名） | — | 保持原名（提案 §3.2/§6.4）；云容器内运维文案变化不改键名/默认值。 |
| `K8S_ENABLED` / `RUNTIME_CLASS_NAME` 等 cloud-controller 配置 | 不变 | — | 云容器/容器运行时实例代码标识与编排配置零改动。 |

**无需新增/变更的记录**：`contracts/observability.md` 字段字典与脱敏规则零改动；`aspire/AgentGear.AppHost` 参数与 `aspire/manifest` 零改动；无新增外部依赖/镜像仓库/端口/Data Volume。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `contracts/controller-workspace.graphql` 当前 `ControllerWorkspace` 无 `worktrees` 字段，`worktrees` 由 `contracts/home.graphql` 的 `extend type ControllerWorkspace` 提供；首页 `homeOverview.workspaces` 实际是工作目录列表（`controllerWorkspaceService.findAllByUser`），租户工作区列表走 `workspaceContext.myWorkspaces`。 | 本计划按契约拆分保持：`WorkingDirectory.worktrees` 与旧 `ControllerWorkspace.worktrees` 仍在 `home.graphql` 扩展；`homeOverview.workingDirectories` 与旧 `workspaces` 同源；`workspaceContext` 租户工作区字段不动。 |
| F2 | `servers/agent-api/src/graphql/resolvers/index.ts` 手工枚举 resolver 合并键（含类型级 resolver），新增 `WorkingDirectory`/`WorkingDirectoryWorktree`/`WorkgroupWorkingDirectory` 等类型级 resolver 必须登记；新增 schema 必须注册到 `schemas/index.ts`。 | 计划在 `working-directory.ts`/`index.ts` 明确登记，守卫测试覆盖，防 resolver 合并清单遗漏（`backend-rules.md`）。 |
| F3 | `controller-api` 中 `workspaceId` 仅指向租户工作区（`Controller`/`ControllerKey`/`pty-relay` claims/log context）；`session:command` / `acp:*` 载荷无工作目录 id 字段（只有 `cwd`/`worktreePath`）。 | 确认 `controller-api` 零代码改动；`agent-session-websocket.md` 仅同步术语与豁免声明，不动机场协议字段。 |
| F4 | `CloudHost` 模型现有 `workspaceId` 指 `ControllerWorkspace`，而 `resourceWorkspaceId` 指租户 `Workspace`；GraphQL `CloudHost.workspaceId` 当前由 `mapCloudHost` 映射 `resourceWorkspaceId`；`hasDefaultWorkspace` 由 `Boolean(host.workspaceId)` 派生（原工作目录字段）。 | 计划新增 `workingDirectoryId` 替代原 `workspaceId` 字段语义，`resourceWorkspaceId` 不改；GraphQL `CloudHost.workspaceId` 继续映射租户工作区；新增 `defaultWorkingDirectory`/`hasDefaultWorkingDirectory` 并保留旧 `defaultWorkspace`/`hasDefaultWorkspace` deprecated 别名；详见 §3.1/§3.2。 |
| F5 | 当前 `contracts/agent-session.graphql` 的 `Session` 类型**未暴露** `controllerWorkspaceId`（仅 DB 字段与 resolver 内部使用）；技术提案 §3.1.2 表述为「`Session.controllerWorkspaceId`（落库/透出）→ `Session.workingDirectoryId`」。 | 计划新增 `Session.workingDirectoryId: ID` 只读字段；DB 保持 `workingDirectoryId` 新字段 + 旧 `controllerWorkspaceId` 兼容双写；旧契约无字段可保留（无需旧字段 alias）。 |
| F6 | `models/controller-workspace.ts` 当前仅声明 `{userId,controllerId}` 索引（无 `{controllerId,path}` 索引）；技术提案 §4.1.1 提及 `{userId,controllerId}` 与 `{controllerId,path}` 保持语义；`workflowinstances` 迁移 041 索引名/键含 `workspaceId`；`sessions` 索引名 `session_controller_workspace` 由迁移 022 创建；`cloud_host_issues_linkages` 唯一索引由迁移 031 创建（键含 `controllerWorkspaceId`）；`013` / `015` 历史迁移含 `controllerworkspaces` 字样。 | 计划按代码事实为准：`WorkingDirectory` 复制/创建 `{userId,controllerId}` 索引（不新增 `{controllerId,path}`，保持零行为变化）；`046` 创建新索引并用 `048` 删除旧索引，不改写历史迁移 013/015/022/031/041；`tenant-isolation.test.ts` 对历史 013 条目做兼容豁免。 |
| F7 | `workgroup` 当前接口：`CreateWorkgroupInput.controllerWorkspaceId`；`Workgroup` 读投影 `projectWorkspace: WorkgroupProjectWorkspace`（非持久化）；`WorkgroupMember` 模型枚举 `WORKSPACE`（`WORKGROUP_MEMBER_WORKTREE_MODES`），平台 MCP `role_create.worktree_mode` enum 当前为 `INHERIT/ISOLATED/WORKSPACE`；`workgroup/worktree-cleanup.ts` 等有 `worktree path is not managed by this workspace` 错误常量；`workgroup-prompts.ts` 提示词仍写 `WORKSPACE 直接工作区`。 | 按提案统一改名/枚举扩展；兼容窗口内读旧枚举归一 canonical；写开关 C1 控制；错误文案新 `working directory` 措辞，旧 GraphQL 别名路径翻译兼容。 |
| F8 | `cloud-host-model-push.ts` / `cloud-host-workload-service.ts` / `cloud-storage` 等存在 `workspaceId`（多为租户工作区）与 `CloudHost.workspaceId`（工作目录）混用历史注释；`cloud-host-service.ts` 中 `defaultWorkspace`/`hasDefaultWorkspace`/`ensureCloudHostWorkspace` 命名需改；`GitChangesService`/`frontend` 错误映射包含 `WORKSPACE_SHARED` 枚举及中文文案。 | 语义审计区分：租户工作区字段一律保留；工作目录字段按映射表改名；枚举/错误码按 C1 保持值仅改文案；实现后 grep 复检无遗漏/无误改。 |
| F9 | `cloud-controller` 实际存在用户可见中文错误消息（`routes/internal-api.ts` 880/1356、`services/workload-dispatcher.ts` 87/177/178）`云电脑` 字样；`admin-api` 存在错误文案/定价 productName/`routes/internal-billing.ts` 内部回执判断 `云电脑 ID 非法`；`packages/agent-controller/src/github/project-token.ts` 存在 `云主机未绑定 Github 项目`。 | 推翻「cloud-controller 纯注释零改动」的粗略假设：文案需按 §3.2.4/§3.2.5 精准更新（错误码/协议/字段/标识不变）；`admin-api` 仅展示文案与新记录静态 productName 改，不改历史台账（C6）；`agent-controller` 仅用户可见文案/注释更新。 |
| F10 | `servers/agent-api/src/services/repo-knowledge-bases.ts` 现缓存前缀 `repo-knowledge-bases:ws:`，ID 编码为 `repo:<workspaceId>:<source>:<encodeURIComponent(folder)>`，`resolveHostForWorkspace` 名称；`RepoKnowledgeBaseHost/RepoKnowledgeBase` 字段 `workspaceId/workspaceName`；`KnowledgeBase` 模型的 `workspaceId` 是租户工作区。 | 仅工作目录语义字段/方法/缓存键更名 + 旧键回退；`KnowledgeBase` 模型/租户工作区字段完全不动；`RepoKnowledgeBase` ID 仅语义变量改名，编码格式/字符串内容保持兼容。 |
| F11 | `contracts/agent-session.graphql` 中 `SessionReadOnlyReason.WORKSPACE_MISSING`、`GitErrorCode.WORKSPACE_SHARED`；`models/issue-workflow-trigger.ts` 枚举 `PENDING_WORKSPACE`、`LOCAL_WORKSPACE_NOT_READY`；`contracts/agent-session-websocket.md` `WORKSPACE_PATH_INVALID` 为既有持久化/协议码；前端映射存在旧中文文案。 | 按审核建议与零迁移风险：**枚举/错误码值全部保持不变**，仅更新展示文案与注释（C1）；不因命名改造新增枚举迁移与持久化字段迁移面。 |
| F12 | `servers/agent-api/src/services/control-plane-mcp/tools.ts` 当前工具层用 `projectWorkspaceId` 输入/输出并映射 `session.controllerWorkspaceId`/`instance.workspaceId`；`errors.ts` `toToolError` 将 `Workspace not found`/`workspace not found` 映射 `WORKSPACE_NOT_FOUND`；工具错误码缺工作目录独立码。 | 按提案新增 `workingDirectoryId` 输出/输入与 `WORKING_DIRECTORY_NOT_FOUND`；注意服务层错误消息大小写与新常量，`toToolError` 先匹配 `Working directory not found`/工作目录归属错误再匹配租户 `workspace not found`，避免串码；兼容输入 `projectWorkspaceId` 仅窗口期存在。 |
| F13 | `admin-web` 存在 `云端容器` 路由导航、`CloudContainersPage` 标题/说明、`StartContainerDialog` `'云电脑（harness）'`、规格页 `云电脑`、`ModelConfigPage`/`HarnessConfigsPage` `云电脑` 等文案；`agent-web` 存在大量 `云电脑`/`项目工作区`/`工作区`（控制器目录语境）及已部分混用的 `工作目录` 文案；现有 L2 测试断言多达 220 处含旧称。 | 按 PRD 功能点 1/2/3/5 全量更新用户可见文案与测试断言，保留租户工作区文案与用户自定义内容；`ui-ux-standards.test.ts` 继续守卫 >=12px/颜色 token 等，不引入布局变更。 |
| F14 | `contracts/observability.md` 当前未定义 `workingDirectoryId` 日志字段；提案 §2.3 仅说明「如需要记录使用 `workingDirectoryId`，先更新契约并按共享观测同步流程」。 | 本期不新增观测契约字段（C7）：兼容别名使用信号用既有 `component/event/alias` 字段记录；若后续观测需新增字段，另按单源流程修改 `packages/observability/src` + sync 脚本，禁止手改副本。 |
| F15 | `apps/agent-web` 契约 codegen 读取非 `admin-*` 全部 `contracts/*.graphql`；`admin-web` 亦有 `graphql:codegen` 脚本；`apps/agent-web/src/graphql/generated/*` 是生成物禁止手改。 | 实现时契约变更后必须执行两端 `graphql:codegen` 并在 PR 提交生成物；`graphql:check` + `build` 作为 L1 门禁。 |
| F16 | `servers/agent-api/src/index.ts` 的 `mongoose.connect(config.mongodbUri)` 未关闭全局 `autoIndex`（Mongoose 默认 `autoIndex=true`）；`migrations/runner.ts` 在迁移正常返回后写入 `migrations` 账本且不重跑；`engine.ts` 对查出的 WorkflowInstance 调用 `.save()`，`workgroup` service 也会对查出的工作组文档保存。 | （1）`cloud-host-issues-linkage.ts` 兼容窗口内不得声明新唯一索引（否则 dev/Aspire/默认部署自动建索引造成滚动期 null 误冲突，C5）；（2）`workflow-instance.ts`/`workgroup.ts` 的 `workingDirectoryId` 不得设 `required: true`（旧文档 `.save()` 会 ValidationError），由模型 pre('validate')/写入 helper 双向补齐；（3）`047` 在 flag=false 时不得注册进 `runMigrations`，避免提前回填枚举并写账本。 |
| F17 | `servers/agent-api/src/services/workflow/workflow-worktree.ts` 为现有工作流 Worktree 供给文件（不存在 `workflow-provisioner.ts`）；`resolvers/workgroup.ts` 惰性投影选择目前检查 `selectionHasField(...,'projectWorkspace')`；`workspaceArchiveImpact` 当前位于 `resolvers/session.ts`；`control-plane-mcp/tools.ts` 用 Zod raw shape 经 MCP SDK `registerTool` 注册（不会自动生成手写 JSON Schema 的 `anyOf`）。 | 计划按真实文件 `workflow-worktree.ts` 修正；`Workgroup` 投影选择同时检查 `workingDirectory` 与 `projectWorkspace`；`workingDirectoryArchiveImpact` 与旧 `workspaceArchiveImpact` 统一收敛到 `resolvers/working-directory.ts`；控制面 MCP 以 Zod 双可选字段 + 描述 + handler 归一（`VALIDATION_ERROR`）落地，`contracts/control-plane-mcp.md` 同步说明，管理工具手写 JSON Schema 仍写 `anyOf`。 |
| F18 | `servers/admin-api/src/routes/internal-billing.ts` 对 `POST /internal/billing/api-keys` 的 `cloudHostId` 先做 `mongoose.isValidObjectId` 预校验返回 `{error:'INVALID_BODY'}`；`云电脑 ID 非法` 由 `services/billing/api-key-service.ts` 的 `create()`/`createCloudHostScopedKey()` 抛出并由路由 catch 匹配；`admin-api` GraphQL `createBillingApiKey` 仅接受 `{name}` 无 `cloudHostId`。 | API-WDC30 改调 admin-api 内部 REST `POST /internal/billing/api-keys`（Bearer `INTERNAL_API_TOKEN`、`scope:'cloud_host'`、非法 `cloudHostId`）断言 HTTP 400 `{error:'INVALID_BODY'}` 且响应无旧称；服务层错误文案 `云容器 ID 非法` 由 admin-api 单测 `api-key-service.test.ts` 的 T-WDC5 逐字覆盖（不虚构 GraphQL 入参或穿透路由预校验）。 |

### 8.2 计划期裁决（含上游审核 4 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **次级枚举/错误码保留或改名**（审核待确认 1）：`SessionReadOnlyReason.WORKSPACE_MISSING`、`GitErrorCode.WORKSPACE_SHARED`、`IssueWorkflowTrigger.status = PENDING_WORKSPACE / LOCAL_WORKSPACE_NOT_READY`、`WORKSPACE_PATH_INVALID` | **全部保留原枚举值/错误码不变**，仅更新用户可见文案与注释：`WORKSPACE_MISSING` → 前端提示「工作目录已不存在，会话记录仅供只读回看。」；`WORKSPACE_SHARED` → 「当前工作目录正被其他活跃会话共享，无法执行写操作」；`WORKSPACE_PATH_INVALID` → 「控制器上的运行目录路径已不存在」；`PENDING_WORKSPACE` / `LOCAL_WORKSPACE_NOT_READY` 保持持久化值；`workgroupmembers.worktreeMode` 的 `WORKSPACE` 仅作为兼容枚举值保留并在读侧归一 canonical `WORKING_DIRECTORY`（窗口后清理）。 | 零持久化迁移/零跨版本枚举值兼容成本，符合「零行为变化」约束；仅运行时派生枚举改文案不改变机器判定。见 §3.1/§3.2/§3.3。 |
| C2 | **领域模型 `30-控制器/00-上下文概览.md` 契约表过期操作名与重复行**（审核待确认 2） | 在本次实现 PR 同一改动中修正：L132 契约表操作名同步为 `workingDirectories/visibleWorkingDirectories/createWorkingDirectory/deleteWorkingDirectory/clearWorkingDirectories/toggleWorkingDirectory/initGitRepo/setWorkingDirectoryDefaultBranch/browseFolder/detectGitRepo/workingDirectoryWorktrees/deleteWorktree`（保持契约文件名与 C3 一致），删除 L135-L136 重复的 `contracts/agent-session-websocket.md` 行（保留最新一行并核对内容）。 | 文档事实与代码/契约同步，属于领域模型回写；不改变领域边界/语义，不新增领域事实。 |
| C3 | **契约文件 `contracts/controller-workspace.graphql` 是否重命名为 `contracts/working-directory.graphql`**（审核待确认 3） | **保持原文件名 `contracts/controller-workspace.graphql`**，仅更新文件内容与注释；文件名重命名不在本次 PR（可在兼容窗口清理 PR 与提案/文档链接同步评估后执行）。 | 提案 §9 已锁定引用该路径；codegen glob 与 schema 守卫无须改路径，降低跨文档断链与合并冲突风险；canonical 类型/字段/操作已完全使用 `WorkingDirectory`，内部代码模块文件按 §3.2.1 重命名以落实工程命名统一。 |
| C4 | **兼容窗口清理触发条件**（审核待确认 4） | 同时满足以下条件后另起清理 PR 执行 `048-working-directory-contract` 并移除所有兼容别名/旧枚举/旧字段/旧集合：① 所有服务镜像（`agent-api`/`controller-api`/`cloud-controller`/`admin-api`）与 `agent-gear` 集群/本地升级到含 canonical 版本；② `WORKGROUP_MEMBER_WORKTREE_MODE_WRITE_CANONICAL=true` 稳定运行 ≥ **14 个自然日**且无回滚；③ 观测 `compat.working_directory.legacy_alias_used` 与旧 MCP/GraphQL 别名调用量为 **0**（连续 7 天）；④ 生产库旧字段/旧集合/`WORKSPACE` 残留校验为 0（通过 048 预检脚本/查询确认）；⑤ 无未完成的回滚/事故窗口。 | 给旧客户端/外部 MCP 明确过渡窗口且以可观测数据（别名调用日志 + DB 残留）作为移除门槛，避免「无声残留」或过早清理导致旧版本客户端/旧实例故障；清理不阻塞本次发布。见 §6.2/§7.3。 |
| C5 | **`cloud_host_issues_linkages` 唯一索引在滚动期重建策略** | 窗口期保留旧唯一索引 `uniq_cloud_host_issues_linkage_workspace_label`（键含 `controllerWorkspaceId`）并由新代码双写旧字段继续受其保护；**兼容窗口内 `models/cloud-host-issues-linkage.ts` 不得声明/创建新唯一索引 `uniq_cloud_host_issues_linkage_working_directory_label`**（`agent-api` 未关闭 Mongoose 默认全局 `autoIndex=true`，声明即可能自动建索引导致滚动期 null 误冲突），`046` 不创建新唯一索引；仅在新代码双写 + 全量升级稳定后于清理 `048` 先建新索引 `uniq_cloud_host_issues_linkage_working_directory_label`（键含 `workingDirectoryId`）再删旧索引；窗口期如有查询性能需要仅可声明/创建新字段非唯一索引或沿用旧索引。 | 若提前创建新唯一索引，滚动期间旧实例只写旧字段会产生 `workingDirectoryId=null` 的行，多个不同工作目录同名标签可能在新索引上误冲突（null 视普通值），破坏旧版本创建/更新；旧索引在双写下仍严格兜底唯一性，窗口结束后切换无空窗。见 §3.2.1/§6.1。 |
| C6 | **admin-api 计费静态文案与历史台账** | 仅更新源码中的静态 `productName`/新账单/新退款描述与错误文案（`云容器 ID 非法`）；**不追溯改写**既有 `billingprices` 已落库行、历史账单/发票/台账 `description`（历史财务记录原样保留，新记录用新称）。 | 零财务数据改写风险，符合「历史记录原样保留、用户自定义内容不改写」口径；如运营要求统一旧定价行展示，可在后续独立数据维护任务评审后执行。 |
| C7 | **可观测性契约是否新增 `workingDirectoryId` 日志字段** | 本期不新增 `contracts/observability.md` 字段与共享观测改动；`workspaceId` 仍是租户工作区；兼容日志仅用既有 `component/event/alias` 字段（不打印敏感信息）。 | 最小化共享观测单源同步与各运行时副本变更面；如需新增字段按 `common-rules.md` 单源流程另立需求。 |
| C8 | **`Session.controllerWorkspaceId` 契约历史缺口** | 新增 `Session.workingDirectoryId: ID` 透出；不新增旧 `controllerWorkspaceId` GraphQL 字段（旧契约从未暴露）；DB 旧字段保持兼容双写直到清理 048。 | 代码事实 F5；避免凭空新增旧字段扩大契约面。 |
| C9 | **`apps/agent-web/src/lib/status-matrix.ts` 云容器 `STOPPED` 文案取舍**（返工非阻断建议） | 按 PRD §3.4 界面描述状态徽标口径统一改为「已停止」，并同步更新 `apps/agent-web` 既有 unit/browser/E2E 断言；后端状态枚举 `STOPPED` 与生命周期（停止即销毁）不变，仅用户可见状态文案变化。 | 保持产品界面口径与 PRD 一致；不改变状态机/数据语义；既有测试若断言「已销毁」按新口径更新，避免文案与 PRD 漂移。 |

## 9. 验收 checklist

- [ ] **契约**：`contracts/*.graphql` canonical 类型/查询/变更/字段/参数/枚举落盘；旧名 `@deprecated` 别名与 §3.1.4 非空入参归一规则完整；`contracts/control-plane-mcp.md` 含 `workingDirectoryId` 与 `WORKING_DIRECTORY_NOT_FOUND`；契约守卫测试 `schemas/working-directory.test.ts` 等全绿；`graphql:codegen` 后 `graphql:check` + 两端 `build` 通过。
- [ ] **后端（agent-api）**：`WorkingDirectoryService` 与 `working-directory-alias.ts` / `working-directory-compat.ts` 落地；全部旧模型/服务命名清理并保留兼容双读写；错误码/消息按 C1/提案 §3.1.3 输出且旧 GraphQL 别名错误文案兼容；MCP 控制面/工作流管理/工作组编排者工具行为与 schema 兼容按 §3.2 完成；权限/多租户/只读/未登录边界零扩大；`no-console` 与观测日志规范通过。
- [ ] **后端（其它）**：`admin-api` 展示/错误文案更新且历史台账未改写；`cloud-controller` 用户可见中文错误文案更新、协议/代码标识零变化；`agent-controller` 用户可见文案/注释更新、`ZAG_DEFAULT_WORKSPACE` / `workspacePath` / `HarnessSecret.defaultWorkspace` 等豁免键零改名；`controller-api` 零代码改动经审计确认。
- [ ] **数据迁移**：`046-working-directory-expand` / `047-working-directory-migrate` 实现并单测（幂等、`_id` 保留、只补缺失、索引、旧结构保留、结构化日志无敏感信息）；迁移已在 Aspire/本地库演练可重复执行零变更；旧集合/旧字段双读双写验证通过；C5 唯一索引窗口策略落地。
- [ ] **前端**：`agent-web` 与 `admin-web` 生成物由 codegen 更新；所有旧称（云电脑/云主机/项目工作区/控制器工作区及会话路径「工作目录」展示）已替换为「云容器 / 工作目录 / 运行目录」口径；租户「工作区」文案保持；`WORKING_DIRECTORY` 标签与旧枚举兼容表现正确；L2 unit + browser 失败断言全部改为新文案并新增关键术语/无溢出断言；`ui-ux-standards.test.ts` 通过。
- [ ] **测试**：后端/前端单测与构建 lint 全通过；独立 API spec `docs/engineering/plan/20261217-feat-working-directory-cloud-container-api-spec.md` 落地为 `tests/api/src/agent-api/working-directory-cloud-container.test.ts` + support；`API-WDC1~31` 全通过；`tests/api` 既有套件回归通过；`tests/e2e` smoke/isolated/serial 更新后通过（与 API 串行执行，不并行）；无遗留旧称用户可见断言。
- [ ] **领域模型与规范文档**：`docs/knowledges/domain/30-控制器/00-上下文概览.md` 两处回写完成（C2）；设计/规范/README 术语同步；历史归档文档不改写；如实现中发现领域事实偏差按代码回写并在此 PR 提交。
- [ ] **上线单**：发布步骤/回滚方案/监控告警/环境变量清单经评审；迁移备份与回滚演练确认；兼容开关默认关闭、切换与清理门槛按 C4 记录；主 PR 关联 #838；本计划与 API spec 提交到 `feature/20261217-working-directory-cloud-container` 分支。
- [ ] **PR 联动**：本节点开工/产物提交后确认主 PR #838 已关联当前节点（`linkPullRequest`），PR 描述/评审意见逐项回复（如有），最终通过后合并。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261217-working-directory-cloud-container.md]]
- 关联技术提案：[[../proposals/20261217-feat-working-directory-cloud-container.md]]
- 独立 API 集成测试 spec：[[20261217-feat-working-directory-cloud-container-api-spec.md]]
- 领域模型：[[../../knowledges/domain/00-领域模型库-索引.md]]、[[../../knowledges/domain/01-通用语言-术语表.md]]、[[../../knowledges/domain/30-控制器/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 代码/契约入口：`contracts/controller-workspace.graphql`、`contracts/control-plane-mcp.md`、`servers/agent-api/src/services/working-directory.ts`、`servers/agent-api/src/services/working-directory-compat.ts`、`servers/agent-api/src/services/working-directory-alias.ts`、`servers/agent-api/src/migrations/046-working-directory-expand.ts`、`047-working-directory-migrate.ts`。

```bash
# 完整验收（按串行纪律执行；勿同时跑 tests/api 与 tests/e2e）
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/admin-api run build && pnpm --dir servers/admin-api test
pnpm --dir servers/controller-api run build && pnpm --dir servers/controller-api test
pnpm --dir servers/cloud-controller run build && pnpm --dir servers/cloud-controller test
pnpm --dir packages/agent-controller run build && pnpm --dir packages/agent-controller test
pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run graphql:check && pnpm --dir apps/admin-web run build && pnpm --dir apps/admin-web run lint && pnpm --dir apps/admin-web run test:unit
# API（先 aspire start / aspire wait，见 tests/api/AGENTS.md；单列独立 spec）
pnpm --dir tests/api test -- run src/agent-api/working-directory-cloud-container.test.ts
pnpm --dir tests/api test
# E2E（串行；见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:smoke
```
