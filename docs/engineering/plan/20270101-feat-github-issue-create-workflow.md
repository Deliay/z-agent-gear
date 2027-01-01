---
description: 站内浏览 GitHub Issue 直接创建工作流（Issue #948）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：新增 createWorkflowFromIssue GraphQL mutation、CreateWorkflowFromIssueInput 与 WorkflowNode.prefilledInput；agent-api 新增 WorkflowFromIssueService 按「写权限 → 入参归一与显式 name 校验 → 控制器/云容器/工作目录/来源前置校验 → Issue 只读读取 → 默认名派生与预填构造 → 实例化」编排，扩展 instantiate 内部首 HUMAN 预填参数与 complete/completeRework 清理，列表与首页投影排除 prefilledInput；agent-web 在 GitHubIssueDetail/GitHubTrackerPanel/GitHubTrackerPage 增加创建工作流入口与弹窗跳转，扩展 InstantiateWorkflowDialog 支持 Issue 来源/控制器选择/默认名称不被来源覆盖，扩展共享草稿 store 与 useHumanNodeActions 一次性水合 prefilledInput 并持久化已水合标记；无新集合/索引/迁移/缓存键/环境变量；含实现顺序、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [工作流, GitHub Issue, 实现方案]
---

# 站内浏览 GitHub Issue 直接创建工作流 - 实现方案

**功能名称**：站内浏览 GitHub Issue 创建工作流（Issue #948）
**关联 PRD**：[[../../product/draft/20270101-github-issue-create-workflow.md]]
**关联技术提案**：[[../proposals/20270101-feat-github-issue-create-workflow.md]]
**关联 Issue**：[Deliay/z-agent-gear#948](https://github.com/Deliay/z-agent-gear/issues/948)
**计划版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-create-workflow`（主 PR 自动更新）
**领域模型影响**：上游提案已在同一分支的同一组提交（`7e41a3c2`、`052688f7`）同步更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/A0-GitHub集成/00-上下文概览.md`、`docs/knowledges/domain/A0-GitHub集成/01-聚合与实体.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（`WorkflowNode.prefilledInput`、`createWorkflowFromIssue` 编排顺序与前置校验、列表/首页投影口径）。本实现方案**不新增领域事实**，不修改已评审 PRD/提案正文与任何 `AGENTS.md`；实现阶段如发现代码事实与领域模型不一致，以代码为准在同分支回写修正并同步 PR 描述。

> 本计划是已评审 [[../proposals/20270101-feat-github-issue-create-workflow.md]]（技术提案 v1.0）与 [[../../product/draft/20270101-github-issue-create-workflow.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约结论、数据模型与规则以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、按 contract / backend / frontend / infra / qa 拆分的子项目任务与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20270101-feat-github-issue-create-workflow-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/workflow-from-issue.test.ts` 与 `workflow-from-issue-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 落地「站内浏览 Issue 直接创建工作流」，范围严格落在契约、`agent-api`、`agent-web` 与文档/测试，保持既有链路零回归：

1. **契约增量（G1）**：`contracts/workflow.graphql` 新增 `CreateWorkflowFromIssueInput`、`Mutation.createWorkflowFromIssue` 与 `WorkflowNode.prefilledInput: String`；`servers/agent-api/src/graphql/schemas/workflow.ts` 双写对齐；`InstantiateWorkflowInput` 不暴露内部预填参数；无新集合、索引、迁移、缓存键、事件或错误码枚举。
2. **服务端编排（G2/G3）**：新增 `WorkflowFromIssueService`，严格按提案 §5.2.4 顺序执行：认证/写权限 → 入参归一与显式 `name` 校验 → 控制器在线（云容器 `CloudHost` 未删除且 `RUNNING`，不依赖 `acp:capability` 缓存）/工作目录归属且 `isEnabled !== false`/`source=CONFIGURED` 配置归属前置校验 → 复用 `githubTrackerService.repoIssueDetail` 只读读取 Issue → `name == null` 时按 Issue #947 规则派生默认名、构造结构化 Issue 预填（正文 ≤64,000 UTF-8 字节，`truncateUtf8HeadWithMarker` + `…（Issue 正文已截断）`）→ 以 `creationOrigin='USER'` 调用既有 `workflowInstanceService.instantiate` 并携带内部 `firstHumanPrefilledInput` 同文档原子落库。任一前置/校验/读取失败零副作用（无实例、Worktree、资源进程域、触发记录），不向 GitHub 写入。
3. **首 HUMAN 节点预填生命周期（G4）**：`WorkflowInstance.nodes[].prefilledInput` 可选字段（默认 `null`，零迁移）；`instantiate` 仅向入度为 0 的首 HUMAN 节点写入；`completeHumanNode` 的 `complete` / `completeRework`（引擎转移内）清空 `prefilledInput`；`mapInstanceNode` 仅在 HUMAN 且状态为 `READY`/`RUNNING`/`REWORK` 时投影该字段，其余/旧数据归一 `null`；`workflowInstances` 列表重型字段投影与 `homeOverview.workflowInstances` 的 DB 读取投影均排除 `nodes.prefilledInput`（仅列表显式选择或详情读取返回）。
4. **前端入口与确认弹窗（G5）**：`GitHubIssueDetail` 操作栏新增「创建工作流」按钮（与「创建会话处理此 Issue」并列、只读/禁用/忙碌口径复用并区分文案）；`GitHubTrackerPanel` 透传；`GitHubTrackerPage` 管理弹窗状态、成功 toast + 刷新 `HOME_OVERVIEW` + 跳转 `/workflows/{id}`、失败保留弹窗输入；扩展既有 `InstantiateWorkflowDialog` 支持 Issue 来源（Issue 标题派生默认名称且不被来源切换/选定定义或模板覆盖、可选在线控制器选择、已启用工作目录过滤、提交 `CREATE_WORKFLOW_FROM_ISSUE`、错误安全映射与授权链接），非 Issue 调用方行为不变。
5. **人类节点预填水合（G5）**：扩展共享草稿 store（`workflow-node-drafts.ts`）新增持久化 `workflow-node-prefill-seen:{instanceId}:{nodeId}` 标记；`useHumanNodeActions` 仅在无本地草稿且无已水合/已清空标记时一次性水合 `prefilledInput`，本地草稿优先、5s 轮询/重取不覆盖输入；完成/打回成功或 `prefilledInput` 变为 `null` 时清理草稿与标记；列表/抽屉/多挂载点通过既有共享 store 保持一致。
6. **验证与回归（G6）**：按独立 API 集成测试 spec 落地 GraphQL API 用例（成功、名称语义、截断、完成/清空、投影、只读/未授权/控制器离线/云容器非 RUNNING/目录禁用/配置归属/显式名称非法/Issue 读取错误/实例化回滚/重复创建/多租户隔离）；更新前端 unit/browser 测试与新增 1 条精简 E2E 黄金路径；既有 `createSessionFromIssue`、`instantiateWorkflow`、Issue 标签触发、模板/自动化创建、节点状态机与并发调度行为零回归。

### 1.2 在范围

- **contract**：`contracts/workflow.graphql` 增量（`CreateWorkflowFromIssueInput`、`createWorkflowFromIssue`、`WorkflowNode.prefilledInput`）；`servers/agent-api/src/graphql/schemas/workflow.ts` 双写对齐；前端 GraphQL codegen 产物更新。
- **backend（仅 `servers/agent-api`）**：
  - 模型与投影：`models/workflow-instance.ts` 节点可选字段；`graphql/workflow-instance-projection.ts` 排除 `nodes.prefilledInput` 并支持显式选择取消排除；`services/workflow/instance.ts` 的 `list()` DB 投影排除 `nodes.prefilledInput`。
  - 编排服务：新增 `services/workflow/workflow-from-issue.ts`（`WorkflowFromIssueService`、预填构造/名称派生复用、前置校验、Tracker 读取、实例化调用与结构化日志）；`services/workflow/instance.ts` 增加内部 `firstHumanPrefilledInput` 参数并在 `WorkflowInstance.create` 同一次写入首 HUMAN 节点；`services/workflow/engine.ts` 在 `complete` / `completeRework` 清理 `prefilledInput`。
  - 读模型与 resolver：`graphql/resolvers/workflow.ts` 新增 `Mutation.createWorkflowFromIssue`、`mapInstanceNode` 投影归一与 `GitHubTrackerError` 映射；`graphql/schemas/workflow.ts` 契约双写。
  - 单元测试：新增 `workflow-from-issue.test.ts`，更新 `instance.test.ts`、`engine.test.ts`、`workflow-instance-projection.test.ts`、`resolvers/workflow.test.ts`、`schemas/workflow.test.ts` 等。
- **frontend（仅 `apps/agent-web`）**：
  - GraphQL：`src/graphql/workflow.ts` 增加 `CREATE_WORKFLOW_FROM_ISSUE`、`prefilledInput` 选择与手工类型，重生成 `src/graphql/generated/{schema,operations}.ts`。
  - 工具/store/hook：`src/lib/workflow-name.ts` 新增 Issue 标题派生默认名纯函数；`src/stores/workflow-node-drafts.ts` 增加 `workflow-node-prefill-seen:*` 标记读写与清理；`src/hooks/useHumanNodeActions.ts` 预填一次性水合；`src/components/workflow/HumanNodeActions.tsx` 透传。
  - 组件/页面：`GitHubIssueDetail.tsx`、`GitHubTrackerPanel.tsx`、`pages/GitHubTrackerPage.tsx`、`components/workflow/InstantiateWorkflowDialog.tsx` 扩展与测试；非 Issue 调用方（`WorkflowsIndexPage`/`Sidebar`/`GlobalCommandPalette`/`WorktreeSidebarGroup`）保持行为不变。
- **infra/docs**：本实现方案与独立 API 集成测试 spec；确认无新环境变量、无 Aspire/Compose/部署 manifest/镜像/观测模块/迁移改动；领域模型已在上游同分支同步（本次不新增领域事实）。
- **qa**：`servers/agent-api` 单测/构建/lint、`apps/agent-web` codegen check/build/lint/unit/browser、`tests/api` 新增 `workflow-from-issue.test.ts` 与既有回归（串行）、`tests/e2e` 新增 1 条黄金路径 + 只读失败路径与既有回归（与 API 串行）。

### 1.3 不在范围

- **GitHub 写入与联动记录**：不向 GitHub 评论/打标签/改 Issue 状态/指派；不创建或修改 `IssueWorkflowTrigger`、`CloudHostIssuesLinkage`、标签联动配置；不复用 `IssuesTriggerRunner`/`ISSUE_TRIGGER`；不做联动幂等去重或回评。
- **自动推进**：不自动完成首 HUMAN 节点、不自动启动下游 AI 节点、不提供「创建即开跑」开关；首 HUMAN 节点保持 `READY`；预填不写黑板、不进入下游提示词。
- **既有入口语义**：不修改 `createSessionFromIssue` 与「创建会话处理此 Issue」；不修改通用 `instantiateWorkflow` 的 GraphQL 入参/行为（不向 `InstantiateWorkflowInput` 暴露预填参数）；不改 Issue 标签触发命名/幂等/回评；不改模板/自动化/工作区入口实例化行为；不改节点状态机、并发排队、隔离模式、资源进程域或 Worktree 规则。
- **其它后端服务与包**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`packages/observability/**` 及各运行时 `src/observability/**` 零改动；`apps/admin-web` 零改动。
- **数据模型与配置**：不新增集合、索引、迁移脚本、回填任务、Redis 缓存键/TTL/频道、SSE/WebSocket 事件、通知事件类型、环境变量、特性开关或依赖包；不修改 `WorkflowInstance` 其它字段语义、`IssueWorkflowTrigger`/`ConfiguredWorkflow`/`WorkflowTemplate`/`ResourceScope` 字段；不处理历史数据回填/重命名。
- **范围外 UI**：不新增持久化「来源 Issue」关联面板、反查面板、Issue 回评链接或工作流完成状态回写 Issue；不新增页面/导航入口；不修改其它后端服务、OpenAPI 端点或 `AGENTS.md` 功能细目。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线核对<br/>PRD/提案/领域模型已同分支同步<br/>核对代码事实与既有测试基线"]
    P1["Phase 1 契约双写与测试（RED → GREEN）<br/>contracts/workflow.graphql + schemas/workflow.ts<br/>新增 schema 双写/契约测试；生成前端 codegen 类型"]
    P2["Phase 2 后端模型与纯逻辑 TDD（RED → GREEN）<br/>models/workflow-instance 字段、projection、workflow-from-issue 纯函数/预填/名称校验<br/>instance.test / engine.test 先补断言（预填写入/清理/投影）"]
    P3["Phase 3 后端编排与 resolver 接线（RED → GREEN）<br/>workflow-from-issue.ts 前置校验 + Tracker 读取 + instantiate 调用<br/>resolvers/workflow.ts mutation/mapInstanceNode/list 投影<br/>单测覆盖编排顺序/错误映射/零副作用"]
    P4["Phase 4 前端基础与 Hook（RED → GREEN）<br/>graphql/workflow.ts 操作 + codegen<br/>workflow-name 派生、draft store prefill-seen、useHumanNodeActions 水合<br/>unit/browser 测试"]
    P5["Phase 5 前端入口与弹窗（RED → GREEN）<br/>GitHubIssueDetail / Panel / Page 入口与跳转<br/>InstantiateWorkflowDialog Issue 模式扩展<br/>unit/browser 测试 + 非 Issue 调用方回归"]
    P6["Phase 6 独立 API 集成测试套件<br/>workflow-from-issue-support.ts + workflow-from-issue.test.ts<br/>按 API spec API-CWF1~11 落地"]
    P7["Phase 7 E2E 与 QA 收口<br/>新增黄金路径/只读失败路径 E2E（串行）<br/>全量单测/构建/lint/codegen/API/E2E 回归"]
    P8["Phase 8 文档与发布<br/>实现方案 + API spec 随分支提交<br/>按上线单先 agent-api 后 agent-web 发布"]

    P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7 --> P8
```

- **Phase 0 基线核对**：当前分支已包含 PRD、技术提案、领域模型同步提交（`7e41a3c2`、`052688f7`）；确认提案 §5.2.4 为编排顺序唯一权威（§1.3/§5.1 Mermaid 的简写不代表执行顺序，见裁决 C1）；确认当前仓库不存在 `createWorkflowFromIssue`、`CreateWorkflowFromIssueInput`、`prefilledInput` 与 `workflow-node-prefill-seen` 既有实现；确认 `contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts` 双写体系（现有 `schemas/workflow.test.ts` 守卫）。
- **Phase 1 契约先行**：先更新契约与手写 SDL 及双写测试（RED：schema 双写测试缺失新字段/类型失败；GREEN：两边同步）；再运行 `pnpm --dir apps/agent-web run graphql:codegen` 产出 `generated/{schema,operations}.ts`；确认 `InstantiateWorkflowInput` 未出现内部预填参数。契约与 codegen 产物在同分支同一 PR 提交。
- **Phase 2 后端模型与纯逻辑**：在 `workflow-instance-projection.test.ts` 先补 `nodes.prefilledInput` 默认排除与显式选择取消排除断言（RED），在 `instance.test.ts` 补 `instantiate` 首 HUMAN 写入与 `list` 投影断言（RED），在 `engine.test.ts` 补 `complete`/`completeRework` 清理断言（RED）；最小实现模型字段、投影、`instantiate` 参数、引擎清理，转 GREEN。新增 `workflow-from-issue.test.ts` 先写纯逻辑/前置校验用例（名称语义、预填格式/截断、控制器/云容器缓存命中反例、目录禁用、来源归属、错误映射、Tracker 调用参数与实例化调用参数），再实现最小模块。
- **Phase 3 后端编排与 resolver**：实现 `WorkflowFromIssueService.createWorkflowFromIssue`（严格按提案 §5.2.4 顺序）；在 `resolvers/workflow.ts` 接线 `createWorkflowFromIssue`（`requireUser` → 服务 → `mapInstance`；`GitHubTrackerError` 经 `toGitHubTrackerGraphQLError` 映射，其余错误保持既有 `GraphQLError(message)` 语义）；`mapInstanceNode` 增加 `prefilledInput` 归一；`workflowInstanceService.list` 排除 `nodes.prefilledInput`。补 resolver 单测与 `mapInstanceNode` 单测（HUMAN 待处理态有值、DONE/非 HUMAN/旧数据为 null、`prefilledInput` 缺失归一为 null）。
- **Phase 4 前端基础与 Hook**：先改 `lib/__tests__/workflow-name.test.ts`、`stores/__tests__/workflow-node-drafts.test.ts`、`hooks/useHumanNodeActions.test.tsx` 补断言（RED），再实现 `deriveIssueWorkflowName`、prefill-seen 标记、`useHumanNodeActions` 水合/清理；更新 `graphql/__tests__/workflow.test.ts` 断言 `GET_WORKFLOW_INSTANCE` 选择 `prefilledInput` 与 `CREATE_WORKFLOW_FROM_ISSUE` 操作形状。
- **Phase 5 前端入口与弹窗**：先改/补 `GitHubIssueDetail.test.tsx`、`GitHubTrackerPanel.test.tsx`、`pages/__tests__/GitHubTrackerPage.test.tsx`、`InstantiateWorkflowDialog.test.tsx`/`.browser.test.tsx` 断言，再实现组件/页面改动；保证非 Issue 调用方测试零回归；补浏览器窄视口无横向溢出与交互断言。
- **Phase 6 独立 API 集成测试套件**：按 [[20270101-feat-github-issue-create-workflow-api-spec.md]] 落地 `tests/api/src/agent-api/workflow-from-issue-support.ts` 与 `workflow-from-issue.test.ts`；核心组用真实 `agent-api` + `controller-api` + fake controller 的 `git:status`/`github:tracker` 只读回退链路（不依赖真实 GitHub 凭据/外部网络，见裁决 C6）；可先对未实现版本确认失败（RED），实现后转 GREEN。
- **Phase 7 E2E 与 QA**：新增 `tests/e2e/src/workflow-from-issue.spec.ts`（isolated）：黄金路径「`/github` Issue 详情 → 创建工作流弹窗 → 跳转 `/workflows/{id}` → 首 HUMAN 节点展示预填 → 完成节点推进」与只读失败路径（全局只读工作区入口禁用）；**`tests/api` 与 `tests/e2e` 禁止并行跑在同一套服务上**；按 §3.6 串行执行全部门禁。
- **Phase 8 文档与发布**：本实现方案与独立 API spec 随分支/主 PR 提交；无迁移/环境变量；发布顺序见 §7.1（先 `agent-api` 后 `agent-web`，所有服务同 PR 合并）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出全部关键文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 修改 | ① 在 `InstantiateWorkflowInput` 附近新增 `input CreateWorkflowFromIssueInput { repoFullName: String!, issueNumber: Int!, source: InstantiateSource!, configuredWorkflowId: ID, templateId: ID, controllerId: ID!, workingDirectoryId: ID!, name: String, nodes: [ConfiguredWorkflowNodeInput!]!, createWorkflowWorktree: Boolean, isolationMode: ResourceScopeIsolationMode }`（按提案 §3.1.1 逐字段，不含 `workspaceId` 旧别名/预填内部字段）；② `type Mutation` 追加 `createWorkflowFromIssue(input: CreateWorkflowFromIssueInput!): WorkflowInstance!`；③ `type WorkflowNode` 追加可空 `prefilledInput: String`；注释明确 `name == null`（省略/显式 null）由服务端在读取 Issue 后派生，显式字符串（含 `""`/纯空白）按 `normalizeWorkflowName` 拒绝不派生；`prefilledInput` 仅 HUMAN 待处理态返回、不写黑板。保持所有既有字段/枚举/操作不变 | 提案 §3.1.1~§3.1.3、§6 D1/D4；PRD 功能点 2/3 |
| `servers/agent-api/src/graphql/schemas/workflow.ts` | 修改 | 与 `contracts/workflow.graphql` 双写同步：新增 `input CreateWorkflowFromIssueInput`、`extend type Mutation` 的 `createWorkflowFromIssue`、`type WorkflowNode` 的 `prefilledInput: String` 及同口径注释；不改 `InstantiateWorkflowInput`（不暴露 `firstHumanPrefilledInput`） | 提案 §3.1、§8；代码事实 F1（双写守卫） |
| `servers/agent-api/src/graphql/schemas/workflow.test.ts` | 修改 | 新增 `T-CWF-SCHEMA1`：解析两份 SDL，断言 `CreateWorkflowFromIssueInput` 字段集合与类型完全一致（含 `name: String` 可空、必填项 `repoFullName/issueNumber/source/controllerId/workingDirectoryId/nodes`）、`Mutation.createWorkflowFromIssue(input: CreateWorkflowFromIssueInput!): WorkflowInstance!`、`WorkflowNode.prefilledInput: String` 双写存在；断言 `InstantiateWorkflowInput` 字段列表未新增 `firstHumanPrefilledInput`/预填字段；断言无新枚举/错误码 | 提案 §3.1、§9；代码事实 F1 |
| `apps/agent-web/src/graphql/generated/schema.ts`、`apps/agent-web/src/graphql/generated/operations.ts` | 由 codegen 重生成（禁止手改） | 执行 `pnpm --dir apps/agent-web run graphql:codegen` 生成新 schema 类型（`CreateWorkflowFromIssueInput`、`CreateWorkflowFromIssueMutation*`、`WorkflowNode.prefilledInput`），并确保 `graphql:check` 通过 | 提案 §3.1、§8；frontend-rules L1 契约防线 |
| `contracts/home.graphql`、`contracts/github.graphql`、`contracts/agent-session.graphql`、`contracts/observability.md`、`contracts/**` | 零改动（审计） | `homeOverview.workflowInstances` 复用 `WorkflowInstance` 类型，不需要新增字段；GitHub Tracker 查询/错误码与 `createSessionFromIssue` 契约不变；无新 WS/SSE/HTTP/Webhook/观测字段 | 提案 §3.1、§3.2、§7.3、§8 |

**契约影响声明**：仅**新增** GraphQL 输入类型、Mutation 字段与可空输出字段，无破坏性变更、无已有字段语义变化；旧客户端不选择 `prefilledInput` / 不调用新 mutation 完全不受影响。无新增 OpenAPI/HTTP 端点、WebSocket/SSE 事件、通知事件类型或错误码枚举（复用 `GitHubTrackerErrorCode` 与既有工作流错误文案）。前端必须通过 `graphql:codegen` 同步生成类型，禁止手写生成文件。

### 3.2 backend

#### 3.2.1 agent-api（唯一后端代码改动服务）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/workflow-instance.ts` | 修改 | `instanceNodeSchema` 新增 `prefilledInput: { type: String, default: null }`（位于 `nodeId`/展示字段区或节点快照字段区，类型 String、可选、默认 null、无 required、无索引）；不修改 `workflowInstanceSchema` 其它字段/索引/集合名；不改 `applyTenantScope`/`applyWorkspaceScope`；旧文档缺失字段读取按 null 归一，无需迁移 | 提案 §4.1；代码事实 F2 |
| `servers/agent-api/src/graphql/workflow-instance-projection.ts` | 修改 | `DEFAULT_EXCLUSIONS` 新增 `'nodes.prefilledInput': 0`；`buildWorkflowInstanceListProjection` 在 `nodeFields.has('prefilledInput')` 时 `delete projection['nodes.prefilledInput']`（显式选择时取消排除）；保持既有 `nodes` 永不整体排除及黑板书签逻辑不变 | 提案 §4.1、§7.1；代码事实 F3 |
| `servers/agent-api/src/graphql/workflow-instance-projection.test.ts` | 修改 | 默认排除断言新增 `'nodes.prefilledInput': 0`；新增显式选择 `nodes { id prefilledInput }` 时取消排除、未选择 `prefilledInput` 时保留排除、inline/named fragment 选择收集等用例；更新顶层默认排除 `toEqual` 断言 | 提案 §4.1、§9 |
| `servers/agent-api/src/services/workflow/instance.ts` | 修改 | ① `InstantiateWorkflowInput` 新增内部可选字段 `firstHumanPrefilledInput?: string \| null`（仅服务层类型，不进 GraphQL 契约）；② `instantiate` 在节点快照 `nodes` 生成并定位首个入度 0 节点（`first = nodes.find((n) => n.dependsOn.length === 0)`）后，若 `first` 存在且 `first.type === 'HUMAN'` 且 `input.firstHumanPrefilledInput != null`（非空字符串），将 `prefilledInput: input.firstHumanPrefilledInput` 写入该节点对象，随同一次 `WorkflowInstance.create` 原子落库；非首节点/非 HUMAN/空值不写（保持默认 null）；不改变既有校验/Worktree/隔离模式/资源域/回滚/通知逻辑；③ `list()` 的 Mongo 查询追加 `.select({ 'nodes.prefilledInput': 0 })`（仅 home 消费，见裁决 C2），`listLight` 保持白名单不变；④ `normalizeNodes` 不携带 prefilledInput（仅实例化入参写首节点） | 提案 §2.3、§4.1、§5.2.3~§5.2.4、§6 D2/D8；代码事实 F4/F5 |
| `servers/agent-api/src/services/workflow/engine.ts` | 修改 | `apply` 的 `case 'complete'` 与 `case 'completeRework'` 在置 `node.status = 'DONE'` 前/同处设置 `node.prefilledInput = null`（或 `undefined` 归一 null；推荐显式 `null`），随本次转移统一落库（`saveMidwayInApply`/既有 save 路径），避免第二次写入；其它事件（start/reject/rework/restart/fail 等）不清理 `prefilledInput`，读取侧按状态归一隐藏；不改变状态机转移表、产物写入/垃圾桶逻辑与 `onNodeDone` 行为 | 提案 §4.1、§5.2.3、§6 D8；代码事实 F6 |
| `servers/agent-api/src/services/workflow/workflow-from-issue.ts` | 新增 | 实现 `WorkflowFromIssueService` 与导出工具：① 输入类型 `CreateWorkflowFromIssueInput`（GraphQL 映射）；② `createWorkflowFromIssue(userId, input)` 严格按提案 §5.2.4 顺序：**(1)** `assertWorkspaceWritable(getWorkspaceContext())`（已登录由 resolver `requireUser` 保障）；**(2)** 入参归一：`repoFullName` 用 `validateRepoFullName`（trim + 格式校验，非法抛 `GITHUB_VALIDATION_ERROR`/`invalid repository name`）、`issueNumber` 显式调用 `validatePositiveNumber(input.issueNumber, 'issueNumber')`（非法抛 `GITHUB_VALIDATION_ERROR`/`invalid issueNumber`）、`controllerId`/`workingDirectoryId` 非空校验、`source` 及对应必填参数与 `instantiate` 同文案校验（`source === 'CONFIGURED' && !configuredWorkflowId` → `来源为已配置工作流时必须提供 configuredWorkflowId`；`source === 'TEMPLATE' && !templateId` → `来源为模板时必须提供 templateId`；`BLANK` 两者可空）；**若 `input.name !== null && input.name !== undefined` 立即 `normalizeWorkflowName(input.name)` 校验（`""`/纯空白/超 64 报 `invalid workflow name`），不派生；`name == null` 此阶段不派生**；**(3)** 控制器/工作目录/来源前置校验（先于 Tracker 读取）：在 DB 查询前用 `mongoose.isValidObjectId` 守卫 ID（对齐 `WorkingDirectoryService.isControllerVisible`）：非法 `controllerId` 按控制器不可用抛 `GitHubTrackerError('CONTROLLER_UNAVAILABLE','controller is offline')`；非法 `workingDirectoryId` 按 `工作目录不存在、无权限或不属于该控制器` 拒绝；`source === 'CONFIGURED'` 的非法/不存在/无权限 `configuredWorkflowId` 按 `已配置工作流不存在或无权限` 拒绝（不泄露 Mongoose `CastError`）；随后用 `Controller.findOne({ _id: controllerId, ...actorFilter(userId) })` 校验存在且 `status === 'online'`；若 `type === 'cloud'` 用 `CloudHost.findOne({ controllerId, ...actorFilter(userId), deletedAt: null })` 要求存在且 `status === 'RUNNING'`；不满足统一 `throw new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline')`（**不调用 `getAvailableServerTypes`/Redis `acp:capability` 缓存**）；工作目录经可见查询（`WorkingDirectory`/`workingDirectoryService.findById` + 既有可见性口径）校验 `controllerId` 一致且 `isEnabled !== false`，失败统一 `throw new Error('工作目录不存在、无权限或不属于该控制器')`（已禁用目录不降级）；`source === 'CONFIGURED'` 时 `ConfiguredWorkflow.findOne({ _id: configuredWorkflowId, ...actorFilter(userId) })` 不存在/无权限抛 `已配置工作流不存在或无权限`（不新增控制器匹配约束）；**(4)** 调用 `githubTrackerService.repoIssueDetail(userId, { repoFullName, number: issueNumber, controllerId, workingDirectoryId })` 只读读取 Issue（不改其授权/缓存/TTL/错误归一）；**(5)** 名称与预填：`name = input.name == null ? buildTriggerInstanceName(repoFullName, issueNumber, detail.issue.title) : normalizedName`；正文 `truncateUtf8HeadWithMarker(detail.body ?? '', PREFILL_BODY_MAX_BYTES=64000, '…（Issue 正文已截断）')` 后调用 `buildIssueNodeInput({ repoFullName: detail.repoFullName, issueNumber: detail.issue.number, issueTitle: detail.issue.title, issueUrl: detail.issue.url, issueAuthor: detail.issue.authorLogin, issueBody: truncatedBody })` 生成预填文本；**(6)** 调用 `workflowInstanceService.instantiate(userId, { source, configuredWorkflowId: source === 'CONFIGURED' ? input.configuredWorkflowId : null, templateId: source === 'TEMPLATE' ? input.templateId : null, controllerId, workingDirectoryId, name, nodes: input.nodes, createWorkflowWorktree: input.createWorkflowWorktree, isolationMode: input.isolationMode ?? null, creationOrigin: 'USER', callerSessionId: null, firstHumanPrefilledInput: prefill })`；不传 `worktreeCommitter`/`workspaceId` 别名；**(7)** 成功后记录单次 `info` 日志（`component:'workflow-from-issue'`，字段 `event:'workflow.from_issue.created'`、`userId`、`tenantId`/`workspaceId`、`workflowInstanceId`、`controllerId`、`workingDirectoryId`、`repoFullName`、`issueNumber`、`source`、`prefilledBytes`、`durationMs`；不记录 Issue 标题/正文/评论全文/token/请求头/上游响应体）并返回实例；失败记录安全错误日志（`event:'workflow.from_issue.failed'`、`code`/`err` 安全摘要、`durationMs`，不打印正文/凭据）。边界：`repoFullName`/`issueNumber` 只作为查询键；不信任客户端 Issue 内容；不写 GitHub/不写触发记录；不自动完成首节点 | 提案 §2.3、§3.1、§3.2、§5.2.1~§5.2.4、§7.3、§8；PRD §3.2；代码事实 F7~F12 |
| `servers/agent-api/src/graphql/resolvers/workflow.ts` | 修改 | ① `mapInstanceNode` 新增 `prefilledInput` 投影：当 `node.type === 'HUMAN'`、`node.status` 为 `READY`/`RUNNING`/`REWORK` 且 `node.prefilledInput` 为非空字符串时返回 `node.prefilledInput`，否则返回 `null`（旧文档/非 HUMAN/已完成/空串统一 null）；② `Mutation.createWorkflowFromIssue` resolver：`requireUser(context)` → 调 `workflowFromIssueService.createWorkflowFromIssue(userId, args.input)` → `mapInstance` 返回；捕获 `isGitHubTrackerError` 时 `throw toGitHubTrackerGraphQLError(err)`，`GraphQLError` 原样透传，其它错误保持既有 `new GraphQLError((err as Error).message)`（不泄露堆栈/上游响应）；③ 既有 `instantiateWorkflow`/`completeHumanNode`/`renameWorkflowInstance`/`workflowInstances`/`workflowInstance` 的返回投影自动包含新字段，不改变其它 resolver 行为；④ `wrap` 对 `GitHubTrackerError` 保持映射（若在通用路径捕获需先判断 `isGitHubTrackerError`，不要降级成无 extensions 的普通 GraphQLError） | 提案 §3.1、§3.1.3、§4.1、§5.2.3~§5.2.4；代码事实 F8 |
| `servers/agent-api/src/services/workflow/issues-prompts.ts` | 零改动（审计） | 复用既有 `buildIssueNodeInput`（来源/标题/链接/提交人/正文格式，逐字不变）与 `buildTriggerInstanceName`（Issue #947 命名规则：trim → 空标题兜底 `${repo}#${number}` → `slice(0, maxLength=64)`，无省略号）；预填正文截断由新编排服务在调用 `buildIssueNodeInput` 前用 `truncateUtf8HeadWithMarker` 完成，不改此文件注释/函数/测试 | 提案 §5.2.1~§5.2.2、§6 D3/D4；代码事实 F9 |
| `servers/agent-api/src/services/github-tracker-errors.ts`、`github-tracker-service.ts`、`github-tracker-auth.ts`、`github-tracker-types.ts`、`github-tracker-prompt.ts` | 零改动（审计） | 复用既有 `GitHubTrackerService.repoIssueDetail`（授权先于缓存、App/本地 gh 只读回退、60s TTL、来源隔离缓存、`GitHubTrackerErrorCode` 与 `toGitHubTrackerGraphQLError`）、`validateRepoFullName`/`validatePositiveNumber`、`truncateUtf8HeadWithMarker`；不新增读取通道、缓存键、错误码；`new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline')` 复用既有 `CONTROLLER_UNAVAILABLE` 枚举与默认映射（仅显式 message 为 `controller is offline`） | 提案 §2.3、§3.1.3、§3.2、§4.2、§8；代码事实 F10 |
| `servers/agent-api/src/services/workflow/instance.test.ts` | 修改 | ① 更新 `WorkflowInstanceService.list` mock 链（现有 `mockFind()` 只 mock `{ sort }`，需补 `select` 链并断言 `.select({ 'nodes.prefilledInput': 0 })`）；② 新增 `instantiate` 首 HUMAN `firstHumanPrefilledInput` 写入断言（单 HUMAN、HUMAN+AI、首节点非 HUMAN/缺失/空预填不写、默认不传保持 null）；③ `completeHumanNode` 相关既有测试保持通过（清理由引擎单测断言） | 提案 §4.1、§5.2.3、§9；代码事实 F5 |
| `servers/agent-api/src/services/workflow/engine.test.ts` | 修改 | 新增 `complete` / `completeRework` 清除 `prefilledInput` 断言（有预填→DONE 后 null；`completeRework` 同样清空且旧产物入垃圾桶逻辑不变；其它事件不误清）；既有 E6/E21/E23 等状态机断言不弱化 | 提案 §4.1、§5.2.3、§6 D8 |
| `servers/agent-api/src/services/workflow/workflow-from-issue.test.ts` | 新增 | 服务层单测（mock 模型/Tracker/instantiate/logger）：① 编排顺序（写权限/显式 name 校验先于控制器预检/工作目录/来源预检；`source=CONFIGURED` 缺 `configuredWorkflowId`、`source=TEMPLATE` 缺 `templateId` 在步骤 2 拒绝且不读 Issue；控制器/工作目录/来源预检先于 `repoIssueDetail`；读取失败不调 `instantiate`）；② 名称语义（`name` 省略/null 派生、显式合法 trim 覆盖、显式 `""`/空白/65 字符 `invalid workflow name` 且不读 Issue）；③ 三来源参数透传（CONFIGURED/TEMPLATE/BLANK：`configuredWorkflowId`/`templateId` 原样传 `instantiate`，BLANK/TEMPLATE 的 `configuredWorkflowId` 为 null）；④ 非法 ObjectId（controllerId/workingDirectoryId/configuredWorkflowId）经 `isValidObjectId` 守卫按对应安全错误拒绝而不抛 `CastError`；⑤ 预填格式（复用 `buildIssueNodeInput` 逐字、空正文、作者 null、正文 64,000 UTF-8 字节截断/多字节边界/marker）；⑥ 控制器预检（本地 offline、不存在/无权限、云控制器 `CloudHost` 非 RUNNING/已删除、Seeded `acp:capability` 缓存命中仍拒绝且不调用 `getAvailableServerTypes`）；⑦ 工作目录禁用/controllerId 不匹配/不可见报同一错误文案且不读 Issue；⑧ `source=CONFIGURED` 配置不存在/无权限报 `已配置工作流不存在或无权限`；⑨ Tracker 各类 `GitHubTrackerError` 透传不调 `instantiate`；⑩ `instantiate` 失败（图非法/Harness 不支持/Worktree 回滚失败）不返回实例、不二次写入；⑪ 日志字段安全（无 Issue 标题/正文/token） | 提案 §5.2.1~§5.2.4、§7.3、§9；裁决 C1 |
| `servers/agent-api/src/graphql/resolvers/workflow.test.ts` | 修改 | 新增 `createWorkflowFromIssue` resolver 单测（未登录 `Not authenticated`；成功映射 `WorkflowInstance`；`GitHubTrackerError` 保留 `extensions.code`/`managementUrl`/`retryAfterSeconds`；普通错误 message 透传）；`mapInstanceNode` 的 `prefilledInput` 归一（HUMAN READY/RUNNING/REWORK 返回、DONE/FAILED/REJECT/非 HUMAN/缺失 null）；既有 instantiate/complete/rename 测试不回归 | 提案 §3.1.2~§3.1.3、§4.1、§9 |
| `servers/agent-api/src/graphql/resolvers/home.ts`、`services/workflow/instance.ts` 调用方审计 | 零改动（审计） | 已核对全仓 `workflowInstanceService.list(` 仅 `home.ts` 一处（L176）调用，不读取 `nodes.prefilledInput`；`homeOverview.workflowInstances` 经 `mapInstance` 映射时字段缺失归一 null；无需改 home resolver；`workflowInstance(id)` 详情走 `findById` 完整读取，按 GraphQL 选择集返回 | 提案 §4.1、§7.1；代码事实 F3/F5；审核待确认 3 |
| `servers/agent-api/src/graphql/schemas/workflow.ts`、`schemas/workflow.test.ts` | 修改 | 见 §3.1 契约双写 | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/index.ts`、`graphql/schemas/index.ts` | 零改动（审计） | `workflowResolvers.Mutation` 已自动展开到 `Mutation`，无需改索引；schema 已聚合 `workflowTypeDefs`；新增 SDL 都在 `schemas/workflow.ts` 内，无新增类型文件 | 代码事实 F1/F8 |
| `servers/agent-api/src/config/index.ts`、`src/migrations/**` | 零改动（审计） | 无新环境变量/开关；`prefilledInput` 为可选字段零迁移；不修改 `runMigrations`/`startup-migrations`；生产 `autoIndex=false` 无新索引 | 提案 §4.1、§6、§8 |
| `servers/agent-api/src/observability/**`、`src/services/workflow/human-pending-notifier.ts` | 零改动（审计） | 沿用既有观测模块/`workflow.human.pending` best-effort 通知；新日志走 pino 原生签名，不新增通知事件类型/字段 | 提案 §3.1.3、§7.3 |

#### 3.2.2 admin-api（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api/**` | 零改动 | 不参与工作流实例化、GitHub Tracker 或工作流读模型；无管理员接口、集合字段、GraphQL/REST 契约、迁移或配置变更；既有 `build`/单测回归确认 |

#### 3.2.3 controller-api（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/controller-api/**` | 零改动 | 不感知 `createWorkflowFromIssue` 编排与 `prefilledInput`；复用既有 `github:tracker` 只读转发协议（`issue_detail`）与 `git:status`；无新协议字段、路由、事件或配置；既有 `pnpm test`/`build` 回归确认 |

#### 3.2.4 cloud-controller（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/cloud-controller/**` | 零改动 | 仅负责云容器生命周期与 workload 分发；本需求只读引用 `CloudHost.status/deletedAt` 做前置校验；无镜像/协议/路由/环境变量变更；既有测试回归确认 |

#### 3.2.5 agent-controller / agent-gear（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `packages/agent-controller/**` | 零改动 | 复用既有 `github:tracker`（`issue_detail`）与 `git:status` 只读回退能力；不修改 CLI 命令、参数、`gh` 包装器或 socket 事件；无依赖/版本/配置变化；既有测试回归确认 |

### 3.3 frontend

#### 3.3.1 agent-web（唯一前端代码改动应用）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workflow.ts` | 修改 | ① `GET_WORKFLOW_INSTANCE` 的 `nodes` 选择集增加 `prefilledInput`；② `WorkflowNodeData` 接口新增可空 `prefilledInput: string \| null`；③ 新增并导出 `CREATE_WORKFLOW_FROM_ISSUE` mutation（输入类型 `CreateWorkflowFromIssueInput!`，选择最小 `{ id name }` 或 `{ id name workingDirectoryId }` 以满足跳转/刷新），并在必要时补充输入类型别名；④ 不改变 `INSTANTIATE_WORKFLOW`/`COMPLETE_HUMAN_NODE` 等既有操作 | 提案 §3.1、§5.3.1~§5.3.2；代码事实 F13 |
| `apps/agent-web/src/graphql/generated/schema.ts`、`operations.ts` | 由 codegen 重生成 | 由 `pnpm --dir apps/agent-web run graphql:codegen` 生成；`CreateWorkflowFromIssueInput`、`CreateWorkflowFromIssueMutation`、`WorkflowNode.prefilledInput` 类型同步；禁止手改 | frontend-rules L1；提案 §3.1 |
| `apps/agent-web/src/lib/workflow-name.ts` | 修改 | 新增并导出 `deriveIssueWorkflowName(repoFullName: string, issueNumber: number, issueTitle: string): string`（与后端 `buildTriggerInstanceName` 同口径：`title = issueTitle.trim()`；空则 `fallback = `${repoFullName}#${issueNumber}`.trim()`；`raw.length <= 64 ? raw : raw.slice(0,64)`，不追加省略号、不按字素重写）；保留既有 `WORKFLOW_NAME_MAX_LENGTH` 与 `validateWorkflowName` 行为不变 | 提案 §5.2.1、§5.3.2；PRD 功能点 3；代码事实 F9 |
| `apps/agent-web/src/lib/__tests__/workflow-name.test.ts` | 修改 | 新增 `deriveIssueWorkflowName` 用例：正常标题、首尾空白 trim、内部空白/符号/中文/emoji 保留、64 完整/65 截断为前 64 无省略号、空/纯空白标题兜底 `repo#number`、兜底超长截断；既有 `validateWorkflowName` 断言保持 | 提案 §5.2.1、§9 |
| `apps/agent-web/src/stores/workflow-node-drafts.ts` | 修改 | 新增持久化标记键 `workflow-node-prefill-seen:{instanceId}:{nodeId}` 及方法：`workflowNodePrefillSeenKey(instanceId, nodeId)`、`hasPrefillSeen(instanceId, nodeId)`、`markPrefillSeen(instanceId, nodeId)`、`clearPrefillSeen(instanceId, nodeId)`（建议另提供 `clearDraftAndPrefillSeen(instanceId, nodeId)` 供完成/打回成功一次性清理）；标记读写直接走 localStorage（有存储判断，无存储时安全退化），与既有草稿键 `workflow-node-draft:{instanceId}:{nodeId}` 同生命周期；保留既有 `getSnapshot`/`setDraft`/`clearDraft`/`resetForTests` 语义（`resetForTests` 仅清内存缓存/订阅，不触碰 localStorage，测试自行 `localStorage.clear()`）；不新增第二套草稿存储 | 提案 §5.2.3、§5.3.3；审核待确认 2；裁决 C4 |
| `apps/agent-web/src/stores/__tests__/workflow-node-drafts.test.ts` | 修改 | 新增标记读写/幂等/隔离键格式断言、`clearPrefillSeen` 与草稿键互不清除、`clearDraftAndPrefillSeen` 一并清理；既有草稿持久化/订阅/清空断言零回归 | 提案 §5.2.3、§9 |
| `apps/agent-web/src/hooks/useHumanNodeActions.ts` | 修改 | 扩展 `HumanNodeTarget`/`UseHumanNodeActionsOptions` 接收可空 `prefilledInput?: string \| null`（保持 `{ instanceId, node }` 调用兼容）；新增水合 effect/逻辑：① 当 `prefilledInput` 非空且 `!hasPrefillSeen(instanceId, nodeId)`：若当前草稿为空字符串（无本地草稿）→ `setDraft(prefilledInput)` 并 `markPrefillSeen`；若已有非空本地草稿 → 仅 `markPrefillSeen`（草稿优先，不覆盖）；② 当 `prefilledInput == null` 且 `hasPrefillSeen` → 清理草稿与标记（节点完成/服务端清空后收敛）；③ 同一实例/节点多次重渲染或 5s 轮询/重新拉取不重复水合、不覆盖用户正在编辑内容；④ `handleComplete`/`handleReject` 成功后调用 `clearDraftAndPrefillSeen`（或先在原有 `clearDraft` 后 `clearPrefillSeen`），清空本地草稿与标记；提交参数仍保持 `input.trim() \|\| null` 与 `rejectNode` 既有语义；不改变错误 toast/提交态逻辑 | 提案 §5.2.3、§5.3.3、§6 D8；PRD 功能点 2；代码事实 F14 |
| `apps/agent-web/src/hooks/useHumanNodeActions.test.tsx` | 修改 | 新增用例：无草稿时首次水合 `prefilledInput` 并写标记；已有本地草稿优先且不被覆盖；重渲染/轮询新引用不覆盖用户编辑；用户清空预填后（`setDraft('')`）标记保留、刷新/重挂不再回填；完成/打回成功后草稿与标记一并清除；`prefilledInput` 变为 null 时清理标记与草稿；不同节点/实例隔离；既有 T-UI4-HA1~5、T-GC-C12 断言保持 | 提案 §5.2.3、§9 |
| `apps/agent-web/src/components/workflow/HumanNodeActions.tsx` | 修改 | `node` prop 类型扩展为 `{ id: string; name: string; prefilledInput?: string \| null }` 并透传给 `useHumanNodeActions({ instanceId, node })`；既有布局、文案、禁用/忙碌/打回弹窗不变 | 提案 §5.3.3；代码事实 F14 |
| `apps/agent-web/src/components/workflow/WorkflowNodeTree.tsx`、`NodeDetailDrawer.tsx`、`WorkflowGraphView.tsx` | 零改动（审计） | 两处挂载点均直接传入完整 `WorkflowNodeData` 节点对象，字段类型补齐后自动携带 `prefilledInput`；`WorkflowGraphView` 不挂载输入区；共享 draft store 已保证多挂载点同步，不新增第二套输入逻辑 | 提案 §5.3.3；代码事实 F14 |
| `apps/agent-web/src/components/github/GitHubIssueDetail.tsx` | 修改 | 扩展 `GitHubIssueDetailProps`：新增 `onCreateWorkflow?: (detail: RepoIssueDetailData) => void`、`creatingWorkflow?: boolean`、`createWorkflowDisabledReason?: string \| null`；操作栏在「创建会话处理此 Issue」旁新增「创建工作流」按钮（`data-testid="github-issue-create-workflow"`），文案简体中文、图标复用 `Plus`/`Loader2` 或既有符合 UI/UX 规范图标；禁用条件：`readOnly \|\| creatingWorkflow \|\| !onCreateWorkflow \|\| Boolean(workflowDisabledReason)`，原因优先级与文案区分创建会话（`createDisabledReason`/默认「当前工作区只读，无法创建会话」）与创建工作流（`createWorkflowDisabledReason`/`readOnly` 时默认「当前工作区只读，无法创建工作流」）；忙碌态与创建会话互不阻塞；保留既有「刷新」「在 GitHub 打开」「创建会话处理此 Issue」布局/文案/测试 id 不变；禁用原因展示不破坏既有 `github-issue-create-disabled-reason` 断言（可沿用/新增专用 data-testid，保持原文案显示） | 提案 §5.3.1；PRD 功能点 1/5；UI/UX 规范 |
| `apps/agent-web/src/components/github/__tests__/GitHubIssueDetail.test.tsx` | 修改 | 新增：存在 `onCreateWorkflow` 时展示按钮并点击回传 detail；只读/禁用原因时按钮禁用并展示区分文案；`creatingWorkflow` 忙碌态禁用且不影响创建会话忙碌语义（反之亦然）；既有刷新/外链/评论/安全渲染断言保持 | 提案 §5.3.1、§9 |
| `apps/agent-web/src/components/github/GitHubTrackerPanel.tsx` | 修改 | `GitHubTrackerPanelProps` 新增 `creatingWorkflowIssueNumber?: number \| null`、`onCreateWorkflow?: (detail: RepoIssueDetailData) => void`；向 `GitHubIssueDetail` 透传 `creatingWorkflow={creatingWorkflowIssueNumber === issueDetail.issue.number}`、`onCreateWorkflow` 与只读/禁用原因（工作区只读文案区分创建会话/创建工作流，复用既有 `readOnly`/`workspaceReadOnly` 口径）；不新增轮询/数据请求；既有 props 保持兼容 | 提案 §5.3.1；PRD 功能点 1 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPanel.test.tsx` | 修改 | 新增透传断言：`onCreateWorkflow`/`creatingWorkflowIssueNumber` 透传到详情按钮、只读原因区分文案；既有列表/详情/创建会话透传断言保持 | 提案 §5.3.1、§9 |
| `apps/agent-web/src/pages/GitHubTrackerPage.tsx` | 修改 | ① 新增组件状态 `createWorkflowDetail: RepoIssueDetailData \| null`（与既有 `createDetail` 同级独立，互不阻塞）；② 向 `GitHubTrackerPanel` 传 `creatingWorkflowIssueNumber={createWorkflowDetail?.issue.number ?? null}`、`onCreateWorkflow={(detail) => setCreateWorkflowDetail(detail)}`；③ 渲染 `InstantiateWorkflowDialog`（Issue 模式）：`open={createWorkflowDetail != null}`、`onOpenChange={(open) => { if (!open) setCreateWorkflowDetail(null) }}`、`issueContext={{ repoFullName: createWorkflowDetail.repoFullName, issueNumber: createWorkflowDetail.issue.number, title: createWorkflowDetail.issue.title }}`、`controllerId={parsed.controllerId}`（页面上下文，可选）、`workingDirectoryId={parsed.workingDirectoryId}`、`fallbackManagementUrl={managementUrlFallback}`、`onCreated={({ id }) => { toast.success('工作流实例已创建'); setCreateWorkflowDetail(null); navigate(`/workflows/${id}`) }}`；④ 弹窗 mutation 配置 `refetchQueries: [{ query: HOME_OVERVIEW }]` 刷新首页聚合；成功时若传入 `onCreated` 则由页面回调完成 toast/关闭/跳转，未传时弹窗保持原有内部 toast/关闭/跳转行为（非 Issue 调用方零变化）；⑤ 错误在弹窗内展示、不关闭不导航（弹窗保留用户配置）；不改变既有 `IssueSessionDialog` 创建会话状态/流程/文案 | 提案 §5.3.1、§5.3.2；PRD 功能点 1/4 |
| `apps/agent-web/src/pages/__tests__/GitHubTrackerPage.test.tsx` | 修改 | 新增 mock `InstantiateWorkflowDialog` 的测试：点击 panel `onCreateWorkflow` 打开弹窗并传入正确 `issueContext`/默认 controller/workingDirectory/fallbackManagementUrl；弹窗 `onCreated` 触发 toast、关闭、`navigate('/workflows/<id>')`；关闭弹窗清空状态；既有创建会话流程与只读测试保持（更新 mock panel 透传 props） | 提案 §5.3.1、§5.3.2；代码事实 F13 |
| `apps/agent-web/src/components/workflow/InstantiateWorkflowDialog.tsx` | 修改 | 扩展 props（保持既有调用方兼容）：`controllerId?: string`（原必填改为可选，Issue 模式下可从可见在线控制器选择；非 Issue 模式保留原必填语义/默认值）、`issueContext?: { repoFullName: string; issueNumber: number; title: string }`、`fallbackManagementUrl?: string \| null`、`onCreated?: (instance: { id: string }) => void`（可选；传入时成功回调由调用方处理并负责关闭/跳转，未传时沿用弹窗内部 toast/关闭/跳转）。行为：① **Issue 模式初始化与 effectiveControllerId**：名称初始值 `deriveIssueWorkflowName(repo, number, title)`；工作目录默认优先传入的 `workingDirectoryId`（须属于所选控制器且 `isEnabled !== false`），否则该控制器下首个已启用可见目录；控制器默认优先传入且可选的 `controllerId`，否则不自动选中由用户从可见且在线（云容器需 `cloudHost.status==='RUNNING' && !deletedAt`）控制器中选择；以 `effectiveControllerId = issueContext ? selectedControllerId : controllerId` 统一驱动 `selectedController` 查找、`configuredWorkflows`/`enabledWorkingDirectories` 过滤、`DETECT_GIT_REPO`/`GET_ACP_CAPABILITIES`/`useAcpServerOptions` 查询变量、`WorkflowGraphEditor`/`BatchAgentConfigToolbar` 的 `controllerId` 及提交 payload；`DETECT_GIT_REPO` 的 `skip` 条件为 `effectiveControllerId` 为空或 `selectedWorkingDirectoryId` 为空（任一为空即跳过）；`GET_ACP_CAPABILITIES` 等在无有效控制器时跳过查询；`validateTarget()` 先校验 `effectiveControllerId` 已选（未选提示选择控制器），再校验名称/目录/来源必选项；② **名称不与来源联动**：Issue 模式下 `handleSourceChange`/`handleSourceIdSelect` 不触发 `autoFilledNameRef` 自动重命名（不得清空/覆盖 Issue 默认名），非 Issue 模式保持既有行为；用户手动修改后以输入为准（清空/超长由 `validateWorkflowName` 与服务端拒绝，不回落派生）；③ **控制器选择**：Issue 模式渲染控制器选择控件（选项来自 `useHomeOverview().data.controllers` 过滤在线/云容器运行中，标签显示控制器名），切换时重置 `sourceId`、`draftKey`、工作目录为兼容默认值、隔离模式解析并清错；无可用控制器展示原因并禁用提交；④ **工作目录**：按所选控制器过滤 `GET_VISIBLE_WORKING_DIRECTORIES` 中 `isEnabled !== false` 目录，仅展示已启用可用目录；无可用目录提示并禁用；⑤ **提交**：Issue 模式调用 `CREATE_WORKFLOW_FROM_ISSUE`，payload 含 `repoFullName`/`issueNumber`/`source`/`configuredWorkflowId`/`templateId`/`controllerId`（所选）/`workingDirectoryId`/`name: name.trim()`/`nodes`/`createWorkflowWorktree`/条件 `isolationMode`（沿用既有已配置偏好解析与 `userTouchedIsolationRef` 逻辑）；`refetchQueries: [{ query: HOME_OVERVIEW }]`；成功后若传入 `onCreated` 则调用 `onCreated({ id: instanceId })`，否则 `toast.success('工作流实例已创建')`、`onOpenChange(false)`、`navigate('/workflows/{id}')`；失败保留所有已选/已填内容，错误映射：已知 `GitHubTrackerError` code 用 `extractGitHubTrackerError`（含 `GITHUB_RATE_LIMITED` 秒数、`GITHUB_SCOPE_INSUFFICIENT` managementUrl 通过 `resolveGitHubManagementUrl(info, fallbackManagementUrl ? [{ installations: [{ managementUrl: fallbackManagementUrl }] }] : undefined)` 解析并渲染「前往更新 GitHub 授权」链接 `data-testid="instantiate-error-management-link"`），无 code 的工作流校验错误显示服务端安全中文 `err.message`（不泄露原始上游响应）；错误内联展示在弹窗内且不清空配置；Issue 模式下错误区域覆盖所有步骤与全部来源（CONFIGURED/TEMPLATE/BLANK），不沿用仅 `isConfigured && selectedWorkflow && error` 的旧条件，确保步骤 1/2/提交失败均渲染 `error` 与授权管理链接（`data-testid="instantiate-error-management-link"`）并保留表单值；⑥ 顶部在 Issue 模式展示来源 Issue 说明（仓库/编号/标题）；⑦ 提交期间禁用防重；不改变非 Issue 模式字段/布局/校验/提交行为 | 提案 §5.3.2、§5.4、§6 D6；PRD 功能点 1；审核待确认 1/2；代码事实 F15/F16 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.test.tsx` | 修改 | 新增 Issue 模式用例：默名称=标题派生（含空白/超长/兜底）、切换来源/选定已配置或模板不覆盖默认名、用户手动清空/超长校验失败且不回落派生、控制器过滤（离线/云容器非 RUNNING 不可选）与切换重置、`effectiveControllerId` 驱动查询（无控制器时 `DETECT_GIT_REPO`/`GET_ACP_CAPABILITIES`/`useAcpServerOptions` 跳过、`validateTarget` 提示选择控制器）、工作目录按控制器过滤仅启用项/默认带入/无可用禁用、三来源配置与提交 payload 走 `CreateWorkflowFromIssue`（非 `InstantiateWorkflow`）、成功跳转与刷新 HOME_OVERVIEW、各步骤/来源失败保留配置并展示错误/授权链接/限流提示、无可用控制器空态；既有非 Issue 调用方用例全部保持通过 | 提案 §5.3.2、§5.4、§9 |
| `apps/agent-web/src/components/workflow/__tests__/InstantiateWorkflowDialog.browser.test.tsx` | 修改 | 新增 Issue 模式真实浏览器用例：窄视口下弹窗/控制器与目录选择/来源 Issue 说明/错误提示无横向溢出（`expectNoHorizontalOverflow`/`expectElementWithinAppViewport`）；交互（切换控制器、来源）、失败保留输入；既有非 Issue 布局回归 | 提案 §9；frontend-rules 布局；frontend-testing-architecture L2 |
| `apps/agent-web/src/components/github/__tests__/GitHubTrackerPage.browser.test.tsx` 或新增 Issue 流程浏览器用例 | 修改（或新增） | 真实浏览器验证 Issue 操作栏新增按钮/窄视口无横向溢出、打开弹窗及只读禁用原因；不依赖真实后端（mock GraphQL operation/handlers 按 L2 约定） | 提案 §9；frontend-testing-architecture L2 |
| `apps/agent-web/src/graphql/__tests__/workflow.test.ts`、`github-tracker.test.ts` | 修改 | 断言 `GET_WORKFLOW_INSTANCE` 选择 `prefilledInput`；断言 `CREATE_WORKFLOW_FROM_ISSUE` 操作存在且引用 `CreateWorkflowFromIssueInput`；既有 `INSTANTIATE_WORKFLOW`/`CREATE_SESSION_FROM_ISSUE` 选择集/断言不回归 | 提案 §3.1、§9；L1 契约防线 |
| `apps/agent-web/src/lib/github-tracker-errors.ts` | 零改动（审计） | 复用既有 `extractGitHubTrackerError`/`githubTrackerErrorMessage`/`resolveGitHubManagementUrl`/`isGitHubTrackerErrorCode`/`GITHUB_TRACKER_ERROR_MESSAGES`（已含 `CONTROLLER_UNAVAILABLE` 中文文案）；不新增错误码/原始上游输出映射（无 code 的工作流校验错误由弹窗按现有模式展示服务端安全消息） | 提案 §5.4；代码事实 F16 |
| `apps/agent-web/src/pages/WorkflowsIndexPage.tsx`、`components/Sidebar.tsx`、`components/command-palette/GlobalCommandPalette.tsx`、`components/worktree/WorktreeSidebarGroup.tsx`、`App.tsx` | 零改动（审计） | 既有 `InstantiateWorkflowDialog` 非 Issue 调用方 props 仍满足（`controllerId` 可选但兼容传入），行为默认不变；`/workflows/:id` 路由已存在；不用改导航/命令面板；回归测试确认 | 提案 §5.3.1~§5.3.2、§6 D6 |

#### 3.3.2 admin-web（零改动审计）

| 文件 / 项 | 改动 | 内容 / 理由 |
|---|---|---|
| `apps/admin-web/**` | 零改动 | 不消费工作流实例/GraphQL 工作流操作；无相关页面/查询/codegen；既有 `build`/`lint`/`test` 回归确认 |

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20270101-feat-github-issue-create-workflow.md`、`docs/engineering/plan/20270101-feat-github-issue-create-workflow-api-spec.md` | 新增 | 本实现方案与独立 API 集成测试 spec；随本分支/主 PR 提交 |
| `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md`、`A0-GitHub集成/00-上下文概览.md`、`01-聚合与实体.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`00-领域模型库-索引.md` | 零改动（审计已同步） | 上游提交 `7e41a3c2`/`052688f7` 已在同分支同步 `WorkflowNode.prefilledInput`、`createWorkflowFromIssue` 编排顺序/前置校验/列表与首页投影口径、GitHub 只读复用与不写回规则；本计划不新增领域事实；实现期间若发现代码事实与领域模型不一致（以代码为准）则同分支回写修正并同步 PR 描述 |
| `servers/agent-api/src/services/workflow/workflow-from-issue.ts` | 修改/新增（代码） | 同 §3.2.1（唯一后端新逻辑入口；不新增依赖/后台任务/定时器；日志走 pino 结构化规范） |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**`、`servers/*/package.json`、`apps/*/package.json` | 零改动 | 无新服务/端口/Volume/镜像参数/依赖包；无 `aspire publish` 必需变更；无新环境变量 |
| `packages/observability/**` 与 5 份运行时 `src/observability/**`、`contracts/observability.md` | 零改动 | 不新增日志字段/事件/脱敏规则/指标/告警通道；沿用既有 pino 字段字典，禁止手改 vendor 副本；`src` 内禁止 `console.*`（no-console 守卫） |
| `contracts/**`、`scripts/**`、`servers/*/src/migrations/**` | 仅 §3.1 的 `contracts/workflow.graphql` 修改 | 无新增迁移/索引/Redis key/频道/订阅；无生成脚本改动 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20270101-feat-github-issue-create-workflow-api-spec.md` | 新增 | 独立 API 集成测试 spec（范围/环境/数据准备/API-CWF1~11 用例与断言/失败判定/执行纪律/覆盖映射；覆盖三来源 CONFIGURED/TEMPLATE/BLANK、来源必填校验、distinct issueNumber 规避 60s 缓存、云控制器独立命令记录与 Mongo 集合名 `resourcescopes` 口径） |
| `tests/api/src/agent-api/workflow-from-issue-support.ts` | 新增 | 本套件薄 helper/夹具：复用 `github-tracker-support.ts` 的 `setupTrackerHarness`（含 `git:status` 与 `github:tracker` `issue_detail` 应答器、工作目录 origin）、`workflow-resource-scope-support.ts` 的 `gql/gqlRaw/gqlError/waitFor/getDb/oid/createUser/createWorkspace/registerFakeController/createTeamWorkspaceFixture/addTeamMember/simpleWorkflowNodes/cleanupRaceFixtures` 等；新增 `setupIssueWorkflowFixture`（单 HUMAN 节点模板+已配置工作流）、`createWorkflowFromIssue`/`queryWorkflowInstanceWithPrefill`/`listWorkflowInstancesWithPrefill`/`homeWorkflowInstancesWithPrefill` GraphQL 薄封装、`setWorkingDirectoryEnabled`、`seedCloudHostFixture`（可复用 `seedCloudHost`，支持 STOPPED/deletedAt）、`cleanupWorkflowFromIssueFixtures`（按记录清理本用例 workflowinstances/workflowtemplates/configuredworkflows/resourcescopes/触发记录/fake controller/工作区/Redis `github:tracker:*`、`acp:capability:*` 测试键；云控制器用 `attachTrackerCommandRecorder` 记录独立 `cloudTrackerCommands`）；不新增第二套协议 mock |
| `tests/api/src/agent-api/workflow-from-issue.test.ts` | 新增 | 按独立 API spec 落地 `API-CWF1~11`；不修改既有用例替代；缺少 `API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL` 时按既有 `assertRequiredEnv` 显式失败或显式 skip 并标注（建议 core required） |
| `servers/agent-api/src/services/workflow/workflow-from-issue.test.ts`、`instance.test.ts`、`engine.test.ts`、`graphql/workflow-instance-projection.test.ts`、`graphql/resolvers/workflow.test.ts`、`graphql/schemas/workflow.test.ts` | 新增/修改 | 见 §3.2.1；运行 `pnpm --dir servers/agent-api test` 全量（含 `no-console` 守卫与既有 workflow 测试） |
| `apps/agent-web` 测试 | 修改/新增 | 见 §3.3.1：`workflow-name.test.ts`、`workflow-node-drafts.test.ts`、`useHumanNodeActions.test.tsx`、`GitHubIssueDetail.test.tsx`、`GitHubTrackerPanel.test.tsx`、`pages/__tests__/GitHubTrackerPage.test.tsx`、`InstantiateWorkflowDialog.test.tsx`/`.browser.test.tsx`、`GitHubTrackerPage.browser.test.tsx`、`graphql/__tests__/workflow.test.ts`、`github-tracker.test.ts`；执行 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` |
| `tests/e2e/src/workflow-from-issue.spec.ts` | 新增 | `isolated` project：① 黄金路径（`/github` Issue 详情 → 「创建工作流」→ 选择来源/控制器/目录确认 → 跳转 `/workflows/{id}` → 首 HUMAN 节点输入框展示 Issue 预填 → 完成后节点推进/结果写入）；② 只读失败路径（全局只读工作区下「创建工作流」禁用并展示原因，直接调用接口被拒且无实例）；复用既有 E2E `registerUser`/`createControllerKey`/`registerController`/`createWorkspace` 与 Mongo 夹具（单 HUMAN 已配置工作流、mock tracker 应答 `git:status`/`github:tracker` `issue_detail`），不依赖真实 GitHub 凭据；与 `tests/api` 串行执行 |
| 后端既有 API 回归 | 运行（串行） | `github-tracker.test.ts`、`github-issues-webhook.test.ts`、`workflow.test.ts`、`workflow-issue-trigger-name.test.ts`、`workflow-session-behavior.test.ts`、`workflow-resource-scope.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts` 等全量；确认既有会话/实例化/标签触发/投影零回归 |
| 前端与 E2E 既有回归 | 运行（串行） | `apps/agent-web` 全量门禁；`apps/admin-web` `build`/`lint`/`test`（零改动确认）；`tests/e2e` 既有工作流/Issue 面板/首页黄金路径（与 API 不并行） |

### 3.6 命令参考

```bash
# 后端单测、构建与 lint（含新增/更新测试与 no-console 守卫）
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# 后端快速循环（重点单测）
pnpm --dir servers/agent-api test src/services/workflow/workflow-from-issue.test.ts \
  src/services/workflow/instance.test.ts \
  src/services/workflow/engine.test.ts \
  src/graphql/workflow-instance-projection.test.ts \
  src/graphql/resolvers/workflow.test.ts \
  src/graphql/schemas/workflow.test.ts

# 前端契约生成/检查、构建、lint、unit/browser 测试
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# admin-web 零改动回归
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run lint
pnpm --dir apps/admin-web test

# API 集成测试（仅 Aspire 编排；禁止 docker 命令；tests/api 与 tests/e2e 不得并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test src/agent-api/workflow-from-issue.test.ts

# 既有 API 全量回归（串行）
pnpm --dir tests/api test

# E2E 新增与既有回归（与 API 串行）
pnpm --dir tests/e2e run test:isolated
pnpm --dir tests/e2e run test:serial
```

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

1. **契约双写切片（RED → GREEN）**：在 `servers/agent-api/src/graphql/schemas/workflow.test.ts` 先写 `T-CWF-SCHEMA1` 断言（两份 SDL 缺新类型/字段/操作时失败），同步修改 `contracts/workflow.graphql` 与 `schemas/workflow.ts` 转 GREEN；校验 `InstantiateWorkflowInput` 未暴露内部预填字段；运行 `pnpm --dir apps/agent-web run graphql:codegen` 生成类型并跑 `graphql:check`。
2. **后端模型/投影/状态机切片（RED → GREEN → 重构）**：先在 `workflow-instance-projection.test.ts` 加 `'nodes.prefilledInput': 0` 默认排除与显式选择取消断言；在 `instance.test.ts` 的 list mock 链加 `select` 断言、补 `instantiate` 首 HUMAN 写入断言；在 `engine.test.ts` 补 `complete`/`completeRework` 清理断言（针对旧实现均为 RED）；最小实现 `workflow-instance.ts` 字段、`workflow-instance-projection.ts` 排除逻辑、`instance.ts` 内部参数与写入、`engine.ts` 清理转 GREEN；重构仅限抽小 helper/注释，不改变状态机语义。
3. **编排服务纯逻辑/守卫切片（RED → GREEN）**：在 `workflow-from-issue.test.ts` 先写：① 名称语义（省略/null 派生、显式 trim 覆盖、`""`/纯空白/65 字符 `invalid workflow name` 且不读 Issue）；② 预填格式与 64,000 UTF-8 字节截断边界；③ 顺序断言（写权限与显式名称校验在控制器预检前；控制器/云容器/目录/来源预检在 `repoIssueDetail` 前；Tracker 失败不调 `instantiate`）；④ 能力缓存命中仍拒绝（mock `acp:capability` 有效但 `Controller.status=offline` / `CloudHost.status!=RUNNING`）；⑤ 目录禁用/归属不符、配置不存在与 Tracker 错误映射；⑥ `instantiate` 调用参数 `creationOrigin:'USER'`、`firstHumanPrefilledInput`、确定的 `name`、不透传 `workspaceId`/`worktreeCommitter` 且失败不二次写入；⑦ 日志安全字段。最小实现 `workflow-from-issue.ts` 转 GREEN；提取 `buildIssuePrefillInput`/`resolveIssueWorkflowName` 纯函数便于单测与前端对照。
4. **Resolver/读模型切片（RED → GREEN）**：在 `resolvers/workflow.test.ts` 先补 `createWorkflowFromIssue`（未登录、成功映射、GitHubTrackerError extensions 保留、普通错误 message 透传）与 `mapInstanceNode.prefilledInput` 状态归一断言；在 `resolvers/workflow.ts` 实现 mutation 与投影、更新 `wrap` 错误处理；确认既有 resolver 测试全绿。
5. **前端纯函数/Store 切片（RED → GREEN）**：`lib/__tests__/workflow-name.test.ts` 先断言 `deriveIssueWorkflowName` 各边界；`stores/__tests__/workflow-node-drafts.test.ts` 先断言 `workflow-node-prefill-seen:{instanceId}:{nodeId}` 读写/清理/隔离；实现后转 GREEN；运行 `workflow-node-drafts` 既有断言不弱化。
6. **前端 Hook/组件切片（RED → GREEN）**：
   - `useHumanNodeActions.test.tsx` 先断言首次水合/草稿优先/轮询不覆盖/主动清空后刷新不回填/完成与打回清标记/`prefilledInput=null` 收敛；实现水合 effect 与清理；确认双挂载共享草稿用例保持；
   - `GitHubIssueDetail.test.tsx`、`GitHubTrackerPanel.test.tsx`、`pages/__tests__/GitHubTrackerPage.test.tsx` 先断言入口展示/禁用/忙碌/透传/弹窗打开与成功跳转；再实现组件与页面；
   - `InstantiateWorkflowDialog.test.tsx`/`.browser.test.tsx` 先断言 Issue 默认名与来源切换不覆盖、控制器过滤与切换、工作目录过滤、提交 payload 调用 `createWorkflowFromIssue` 而非 `instantiateWorkflow`、失败保留配置/错误映射/管理链接、无可用控制器/目录禁用；再扩展弹窗；非 Issue 调用方既有用例全部保持通过。
7. **API 集成切片（spec 先行）**：按 [[20270101-feat-github-issue-create-workflow-api-spec.md]] 在 `tests/api/src/agent-api/workflow-from-issue.test.ts` 与 support 落 `API-CWF1~11`；可先对未实现版本确认 RED（只读取证，不改服务），实现后转 GREEN；禁止放宽断言或用既有用例替代。
8. **E2E 与文档收口**：新增 `tests/e2e/src/workflow-from-issue.spec.ts` 黄金路径与只读失败路径；实现完成后核对契约双写、codegen 产物、领域模型零漂移、无 `AGENTS.md` 细目追加、PR 描述列出受影响领域模型文档；按 §5 串行跑完整门禁与回归。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `60-工作流`（`WorkflowInstance` 聚合、`WorkflowInstanceService`、`WorkflowEngine`） | `WorkflowInstance.nodes[].prefilledInput` 为节点快照的可选预填状态，不是黑板产物/领域事件；`WorkflowFromIssueService` 为应用层编排（聚合外服务），通过既有 `workflowInstanceService.instantiate` 唯一写入口创建实例；`instantiate` 内部参数 `firstHumanPrefilledInput` 仅在同一次 `WorkflowInstance.create` 写首 HUMAN 节点；`completeHumanNode` 经引擎 `complete`/`completeRework` 在同一次状态转移清理；读取侧 `mapInstanceNode` 按状态归一隐藏，列表/首页 DB 投影默认排除 | 不新增聚合/实体/值对象/领域事件/状态；不改变节点状态机（首 HUMAN 仍 `READY` 等待人工）；不自动推进下游；`prefilledInput` 不写 `blackboard`、不进入下游提示词；实例名称/节点图快照/并发排队/隔离模式/资源进程域语义不变；历史数据缺省字段读 null、无迁移/回填 |
| `A0-GitHub集成`（GitHub Tracker 只读边界） | `WorkflowFromIssueService` 复用既有 `GitHubTrackerService.repoIssueDetail`（授权先于缓存、App/gh 来源隔离、60s 详情缓存、错误归一、`GitHubTrackerErrorCode`）；GitHub 上下文只读，不写回评论/标签/状态，不创建 `IssueWorkflowTrigger`/`CloudHostIssuesLinkage`，不复用 `IssuesTriggerRunner`；客户端不传 Issue 详情内容 | 不扩大 GitHub 集成上下文写能力/外部契约；不新增缓存键/TTL/命令族；不修改既有 `createSessionFromIssue` 链路；Issue 标题/正文仅作纯文本命名/预填，不解析为指令/模板/路径；错误透传不泄露上游响应/token/路径；允许同一 Issue 多次创建（无幂等闸/唯一性约束） |
| `20-工作区` / `30-控制器`（工作区写权限、控制器可见性/在线态、工作目录归属） | 编排前置校验显式读取 `assertWorkspaceWritable`、`Controller`（`actorFilter`）、云控制器 `CloudHost`（未删除且 `RUNNING`）、`WorkingDirectory`（归属所选控制器且 `isEnabled !== false`）、`ConfiguredWorkflow` 归属；`instantiate` 保留既有第二道防线与 Worktree/资源进程域回滚 | 不新增权限/租户边界或写入口；不依赖/不修改 `acp:capability` 缓存；不新增环境变量/集合字段；`createWorkflowFromIssue` 以当前请求 `userId`/`WorkspaceContext`（`tenantId`、`resourceWorkspaceId`）归属，`creationOrigin='USER'` 沿用既有隔离模式/Worktree/资源域/并发排队；前置/校验失败零副作用 |
| 前端展示与本地交互边界（`agent-web`） | 仅扩展既有 `InstantiateWorkflowDialog`、`GitHubIssueDetail`/`GitHubTrackerPanel`/`GitHubTrackerPage` 与共享草稿 store/hook；`prefilledInput` 仅作为未提交输入初值，本地草稿与 `workflow-node-prefill-seen:*` 标记持久化管理水合/清空生命周期；不新增第二套存储/轮询源 | 不新增页面/导航/领域概念/实体；`HOME_OVERVIEW` 仍为 15s 唯一轮询源；非 Issue 调用方行为不变；文本按纯文本/Markdown 安全渲染，不解析执行 Issue 内容；窄视口遵循 UI/UX 规范无横向溢出 |
| 领域模型文档同步 | `docs/knowledges/domain` 的 `60-工作流/00`、`01`、`A0-GitHub集成/00`、`01`、`01-通用语言-术语表`、`02-上下文地图`、`00-领域模型库-索引` 已由上游同分支同步；本计划不新增文档条目/领域事实 | 实现期间如发现代码事实与领域模型不一致，以代码为准在同分支回写修正，并在 PR 描述列出受影响领域模型文档；不在 `AGENTS.md` 追加功能细目/索引 |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（GraphQL Codegen + 契约双写单测）、L2 前端 unit/browser、L3 后端 API 集成（独立 spec `20270101-feat-github-issue-create-workflow-api-spec.md`，落地 `tests/api/src/agent-api/workflow-from-issue.test.ts`）、L4 精简 E2E（新增 1 条黄金路径 + 只读失败路径，与 API 串行）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| L1 契约/双写 | 契约与手写 SDL 一致、无破坏性变更 | 新 input/mutation/`prefilledInput` 双写；`InstantiateWorkflowInput` 不暴露内部预填字段；既有字段/枚举/操作不变；前端 codegen 无漂移 | `contracts/workflow.graphql`、`servers/agent-api/src/graphql/schemas/workflow.ts`、`schemas/workflow.test.ts`、`apps/agent-web/src/graphql/generated/**`、`graphql/__tests__/workflow.test.ts` | `pnpm --dir servers/agent-api test src/graphql/schemas/workflow.test.ts`；`pnpm --dir apps/agent-web run graphql:check` |
| agent-api unit | 编排顺序与前置校验 | 写权限/显式 name 校验先于控制器预检；控制器未找到/offline、云控制器 `CloudHost` 非 RUNNING/已删除（含 `acp:capability` 缓存命中反例）统一 `CONTROLLER_UNAVAILABLE`/`controller is offline`；目录禁用/归属不符统一错误；`source=CONFIGURED` 配置归属；上述失败均不调 `repoIssueDetail`/`instantiate`、零副作用 | `servers/agent-api/src/services/workflow/workflow-from-issue.test.ts` | `pnpm --dir servers/agent-api test src/services/workflow/workflow-from-issue.test.ts` |
| agent-api unit | 名称/预填纯逻辑 | `name == null` 派生（正常/首尾空白/64/65/空标题兜底/兜底超长）；显式合法名称 trim 覆盖；显式 `""`/空白/超长 `invalid workflow name` 不派生；预填格式（来源/标题/链接/提交人/正文）、空正文、作者空值、正文 64,000 UTF-8 字节截断与多字节边界、marker 逐字；Tracker 调用参数 `controllerId+workingDirectoryId`；日志安全字段 | `servers/agent-api/src/services/workflow/workflow-from-issue.test.ts`、`issues-prompts.test.ts`（回归） | 同上 |
| agent-api unit | 实例化预填写入与清理 | `instantiate` 仅在首入度 0 HUMAN 节点写入 `firstHumanPrefilledInput`（单 HUMAN、HUMAN+AI；非 HUMAN/缺失/空值不写）；`list()` `.select({ 'nodes.prefilledInput': 0 })`；`engine.complete`/`completeRework` 清空 `prefilledInput`；既有状态机/回滚/Worktree/隔离模式行为不回归 | `instance.test.ts`、`engine.test.ts` | `pnpm --dir servers/agent-api test src/services/workflow/instance.test.ts src/services/workflow/engine.test.ts` |
| agent-api unit | 投影与 resolver 归一/错误映射 | 列表默认排除 `'nodes.prefilledInput': 0`、显式选择取消排除、fragment 收集；`mapInstanceNode.prefilledInput` 仅 HUMAN READY/RUNNING/REWORK 返回、DONE/REJECT/非 HUMAN/缺失 null；mutation `requireUser`、`GitHubTrackerError` extensions（code/managementUrl/retryAfterSeconds）保留、其它错误 message 透传；既有 resolver 断言不回归 | `workflow-instance-projection.test.ts`、`graphql/resolvers/workflow.test.ts` | `pnpm --dir servers/agent-api test src/graphql/workflow-instance-projection.test.ts src/graphql/resolvers/workflow.test.ts` |
| agent-api 回归 | 既有工作流/GitHub/观测守卫 | 全量单测（含 `no-console` 守卫、workflow 目录全部测试、github-tracker 相关测试）；`build` + `lint` | `servers/agent-api/src/**` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api run lint` |
| L2 前端 unit | 名称纯函数、草稿与预填标记 | `deriveIssueWorkflowName` 全边界；`workflow-node-prefill-seen:{instanceId}:{nodeId}` 读写/隔离/清理；`useHumanNodeActions` 首次水合/草稿优先/轮询不覆盖/主动清空后刷新不回填/完成与打回清标记/`prefilledInput=null` 收敛/多节点隔离；既有草稿与 hook 断言零回归 | `apps/agent-web/src/lib/__tests__/workflow-name.test.ts`、`src/stores/__tests__/workflow-node-drafts.test.ts`、`src/hooks/useHumanNodeActions.test.tsx` | `pnpm --dir apps/agent-web run test:unit` |
| L2 前端 unit | 入口/弹窗/页面行为 | Issue 详情按钮展示/禁用/忙碌/只读文案区分；Panel 透传；页面弹窗状态/成功跳转/关闭清空；Issue 弹窗默认名与来源切换不覆盖、控制器在线过滤/切换重置、目录启用过滤/默认值/无可用禁用、三来源节点配置与校验、提交调用 `createWorkflowFromIssue`、失败保留配置/错误映射/授权链接/限流提示、非 Issue 调用方零回归 | `GitHubIssueDetail.test.tsx`、`GitHubTrackerPanel.test.tsx`、`pages/__tests__/GitHubTrackerPage.test.tsx`、`InstantiateWorkflowDialog.test.tsx` | 同上 |
| L2 前端 browser | 真实浏览器布局与交互 | Issue 模式弹窗与页面窄视口无横向溢出（`expectNoHorizontalOverflow`/`expectElementWithinAppViewport`）、表单交互与失败保留、预填长文本区域无溢出、只读/错误提示可访问 | `InstantiateWorkflowDialog.browser.test.tsx`、`GitHubTrackerPage.browser.test.tsx`（或新增 Issue 流程浏览器用例，按 L2 约定 mock GraphQL） | `pnpm --dir apps/agent-web run test:browser` |
| L1/L2 前端回归与门禁 | 无漂移与既有回归 | `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 全通过；`apps/admin-web` `build`/`lint`/`test` 通过（零改动） | `apps/agent-web`、`apps/admin-web` | 见 §3.6 |
| L3 API 集成 | 从 Issue 创建工作流全链路 | 独立 spec `API-CWF1~11`：成功+预填+首节点/读模型/不写黑板；显式名称与派生边界；正文 UTF-8 64k 截断；完成节点写入产物并清预填/空输入无产物；列表/首页投影与详情显式选择；只读/未登录/输入非法/控制器离线/云容器非 RUNNING（能力缓存命中反例）/目录禁用/配置归属/显式名称非法零副作用；Issue 读取错误映射零副作用；实例化二道校验/Worktree 回滚零残留；重复创建无触发/无 GitHub 写；团队租户隔离 | `tests/api/src/agent-api/workflow-from-issue.test.ts` + `workflow-from-issue-support.ts` | `pnpm --dir tests/api test src/agent-api/workflow-from-issue.test.ts`（Aspire 环境，串行） |
| L3 API 回归 | 既有 GitHub/工作流/多租户/索引套件 | `github-tracker.test.ts`、`github-issues-webhook.test.ts`、`workflow.test.ts`、`workflow-issue-trigger-name.test.ts`、`workflow-session-behavior.test.ts`、`workflow-resource-scope.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`workflow-instance-list.test.ts`、`home.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts` 等全量通过；确认 `createSessionFromIssue`、通用 `instantiateWorkflow`、Issue 标签触发/回评/幂等、模板/自动化、投影/索引零回归 | `tests/api/src/agent-api/**`、`tests/api/src/controller-api/**` | `pnpm --dir tests/api test`（串行；禁止与 E2E 并行） |
| L4 E2E | 黄金路径与只读失败路径 | ① 站内 Issue 详情 → 创建工作流弹窗 → 提交 → 跳转 `/workflows/{id}` → 首 HUMAN 节点预填 Issue 上下文 → 完成后产物写入/节点推进；② 全局只读工作区下入口禁用并展示原因、直接调用接口被拒且无实例；既有工作流/Issue 面板/首页 E2E 回归 | `tests/e2e/src/workflow-from-issue.spec.ts`（isolated）+ 既有 spec | `pnpm --dir tests/e2e run test:isolated`；`pnpm --dir tests/e2e run test:serial`（与 API 串行） |

**回归底线**：既有 `github-tracker.test.ts`（含 `createSessionFromIssue`、gh/App 只读、缓存隔离、错误脱敏）、`workflow.test.ts`（通用 `instantiateWorkflow`、`completeHumanNode`、`renameWorkflowInstance`、列表/详情）、`workflow-issue-trigger-name.test.ts`（Issue 命名与触发回评）、`home.test.ts`（首页聚合）、`schema-index-invariants.test.ts`（无新集合/索引）断言不弱化；`issues-prompts.test.ts` 的 `buildIssueNodeInput`/`buildTriggerInstanceName`/回评/URL 逐字回归；前端 `InstantiateWorkflowDialog` 非 Issue 调用方与 `useHumanNodeActions` 既有用例全绿。

## 6. 数据模型与迁移执行顺序

### 6.1 持久化模型：仅新增一个可选节点字段

| 集合 / 资源 | 本次变动 | 说明 |
|---|---|---|
| `workflowinstances`（`nodes[]` 子文档） | 新增 `nodes[].prefilledInput`：`String`，可选，默认 `null` | 首个 HUMAN 节点的 Issue 上下文预填文本（纯文本，非黑板产物）；仅 `createWorkflowFromIssue` 成功创建时写入首个 HUMAN 节点，与 `WorkflowInstance.create` 同一次原子落库；`completeHumanNode` 的 `complete`/`completeRework` 经引擎同一次转移清空；读取侧仅 HUMAN 且状态 `READY`/`RUNNING`/`REWORK` 返回，其余/旧文档归一 `null`；不新增索引/校验器/集合 |
| `issue_workflow_triggers`、`cloud_host_issues_linkages`、`workflowtemplates`、`configuredworkflows`、`workflowconcurrencystates`、`resourcescopes` | 零改动 | 不创建/修改触发记录或联动配置；`createWorkflowFromIssue` 仅调用既有实例化资源域/隔离模式流程；实例 `creationOrigin='USER'` 既有语义不变 |
| 迁移脚本（`servers/agent-api/src/migrations/**`） | 零改动 | 不新增迁移、不修改 `runMigrations`/`startup-migrations` 登记；字段可选默认 null，旧文档无需回填；生产 `autoIndex=false` 无新索引迁移 |
| Redis keys / 频道 / 订阅 / 队列 | 零改动 | 复用既有 `github:tracker:*` 缓存与 `acp:capability:*`（仅既有读取不新增依赖预检）；不新增缓存键/TTL/频道/锁 |
| 进程内状态 / 前端缓存 | 无新后端进程内状态；前端新增本地 localStorage 键 `workflow-node-prefill-seen:{instanceId}:{nodeId}` | 与既有 `workflow-node-draft:{instanceId}:{nodeId}` 同生命周期，由 draft store 统一读写/清理；Apollo Client 复用既有 `HOME_OVERVIEW`/`GET_WORKFLOW_INSTANCE` 缓存，不新增持久化业务状态 |
| 领域模型文档 | 无新增（上游已同分支同步） | `60-工作流/**`、`A0-GitHub集成/**`、术语表、上下文地图、索引已记录；本计划不改动其它领域模型文件 |

### 6.2 数据不变量

1. **原子性**：`prefilledInput` 仅由 `workflowInstanceService.instantiate` 内部参数在同一次 `WorkflowInstance.create` 写入首 HUMAN 节点；Issue 读取失败或任何前置/校验失败不会进入创建路径，不存在「实例已建但预填缺失/先建后补」半成品。
2. **大小有界**：预填为固定页眉（来源/标题/链接/提交人）+ ≤64,000 UTF-8 字节正文；正文超限经 `truncateUtf8HeadWithMarker` 在 UTF-8 码点边界头部截断并追加 `…（Issue 正文已截断）`（marker 计入 64,000 字节上限），整体预填文本字符串有界，避免无限制放大实例文档。
3. **首 HUMAN 唯一且不自动完成**：与 `validateTemplateGraph` 既有不变量一致（入度 0 且为 HUMAN）；实例创建后首 HUMAN 保持 `READY`，下游节点维持 `INITIALIZING`；预填不写 `blackboard`/`blackboardTrash`、不进入下游提示词。
4. **读取归一**：`mapInstanceNode` 仅 `type === 'HUMAN'` 且 `status ∈ {READY, RUNNING, REWORK}` 返回非空字符串（空串归一 `null`），旧文档/其他入口/非 HUMAN/终态一律 `null`；列表默认投影与首页 DB 读取排除 `nodes.prefilledInput`，仅列表显式选择或详情读取返回。
5. **完成清理**：`completeHumanNode` 的 `complete`（`READY→start→complete` 或 `RUNNING→complete`）与 `completeRework`（`REWORK→completeRework`）在同一次状态转移中写提交产物并清空节点 `prefilledInput`；空输入提交不生成 `输入` 产物且不残留旧预填；旧产物/黑板清理语义与既有引擎一致。
6. **名称与归属**：`name == null` 派生结果恒非空且 ≤64；显式 `name != null` 经 `normalizeWorkflowName` trim 校验后落库；`prefilledInput` 不携带客户端传入的 Issue 内容；实例归属当前 `userId`/`tenantId`/`resourceWorkspaceId`，`creationOrigin='USER'`，不写触发/联动记录、不向 GitHub 写入。

### 6.3 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 基线确认：PRD/提案/领域模型已同分支同步<br/>无新集合/字段索引/迁移脚本"] --> B["2. 契约双写 + 前端 codegen<br/>contracts 与 schemas/workflow.ts 同步校验"]
    B --> C["3. agent-api 构建与单测门禁<br/>schema/model/instance/engine/projection/resolver/service 测试转绿"]
    C --> D["4. agent-web codegen/build/lint/unit/browser 门禁<br/>非 Issue 调用方回归"]
    D --> E["5. 部署 agent-api（先）<br/>无迁移日志、无新环境变量/启动任务；既有前端不受影响"]
    E --> F["6. 部署 agent-web（后）<br/>新入口/新 mutation 可用；首页轮询/详情按新字段渲染"]
    F --> G["7. 运行期：创建成功原子写入预填<br/>完成节点清理预填；旧文档缺失字段读 null"]
    G --> H["8. 回滚：先回滚 agent-web，再按需回滚 agent-api<br/>无数据回滚/schema 回退；已写入字段保留无害"]
```

1. **无迁移**：不新增迁移文件、不修改迁移登记/启动顺序；`workflowinstances` 新增可选字段默认 null，存量文档无需回填；无需备份/回填脚本（仍按常规发布流程确认既有数据库/镜像版本可用）。
2. **启动顺序**：无新增启动校验/初始化任务/环境变量；`agent-api` 与 `agent-web` 需同一 PR 合并，但发布顺序**先 `agent-api` 后 `agent-web`**（旧前端不调用新 mutation 且不选择新字段，完全兼容；新前端依赖新 mutation 存在）。`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 保持原版本无协同顺序要求。
3. **运行期**：既有实例（含存量历史实例）无 `prefilledInput` 字段，读取归一 `null`；既有 `instantiateWorkflow`/标签触发/模板/自动化实例化不写该字段；仅新 `createWorkflowFromIssue` 新实例首 HUMAN 写入。已存在的列表/首页 DB 投影排除逻辑立即生效，但 GraphQL 响应结果兼容（`prefilledInput` 可空）。
4. **回滚**：无数据库/索引/缓存/契约回滚脚本；先回滚 `agent-web`（停止使用新入口/新 mutation），必要时回滚 `agent-api`；升级期间已写入的 `nodes[].prefilledInput` 保留无害（旧版后端/旧版前端不读取或忽略；再次升级后旧实例若首 HUMAN 仍待处理且有预填值，读取侧会按状态返回，这是预期的保留数据，不做数据回滚）。旧版 `agent-api` 的 GraphQL schema 不含 `prefilledInput`/新 mutation，新前端已回滚故无兼容问题。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：`servers/agent-api` `pnpm test` + `build` + `lint` 全绿（含新增/更新的 `workflow-from-issue.test.ts`、`instance.test.ts`、`engine.test.ts`、`workflow-instance-projection.test.ts`、`resolvers/workflow.test.ts`、`schemas/workflow.test.ts`、`no-console` 守卫与既有 workflow/github-tracker 单测）；`apps/agent-web` `graphql:codegen` 后 `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 全绿；`apps/admin-web` `build` + `lint` + `test` 通过（零改动确认）；`tests/api` 新增 `workflow-from-issue.test.ts`（`API-CWF1~11`）与全部既有回归**串行**通过；`tests/e2e` 新增 `workflow-from-issue.spec.ts` 与既有黄金路径**串行**通过（**API 与 E2E 禁止并行同一套服务**）。
   - 文档门禁：本实现方案与独立 API spec 已随分支提交；契约 `contracts/workflow.graphql` 与 `schemas/workflow.ts` 双写一致；领域模型 7 份文档与实现一致；无 `AGENTS.md` 功能细目追加；无新迁移/索引/集合/缓存键/环境变量/依赖；PR 描述列出受影响领域模型文档。
   - 环境确认：既有 `MONGODB_URI`、`REDIS_URL`、`FRONTEND_URL`、`GITHUB_API_BASE`（按环境）等正常；无新增数据库迁移/集合/索引/端口/频道/依赖；`git diff --stat` 仅包含契约、`servers/agent-api` 相关源码/测试、`apps/agent-web` 源码/生成类型/测试、新增 E2E/API 测试与两份计划文档（以及上游已提交的 PRD/提案/领域模型文档）。
2. **发布 `agent-api`（先）**
   - 按既有 `agent-api` 镜像构建/部署流程发布；确认启动日志无迁移条目、无新增配置错误、`no-console`/观测无漂移。
   - 验证 GraphQL schema 新增 `createWorkflowFromIssue`/`CreateWorkflowFromIssueInput`/`WorkflowNode.prefilledInput` 且既有 `instantiateWorkflow` 入参与行为未变；旧版前端不受影响。
3. **发布 `agent-web`（后）**
   - 按既有前端构建/发布流程发布，确认 `graphql:check` 生成产物与部署一致；无需新环境变量/路由配置。
4. **发布后验证（低成本，测试/试点环境）**
   - 使用可读 Issue（App 授权或本地 gh 只读来源/本地 fake controller）在 `/github` Issue 详情点击「创建工作流」：默认名称为 Issue 标题（trim/64 截断/空白兜底），选择已配置工作流或模板/空白及可用控制器/目录提交；确认成功 toast、首页/侧边栏工作流列表出现新实例、自动跳转 `/workflows/{id}`。
   - 在详情页确认首个待处理 HUMAN 节点输入框已预填结构化 Issue 上下文（来源/标题/链接/提交人/正文），节点保持待处理状态、下游未启动、黑板产物区无「输入」产物；用户编辑后完成，确认生成「输入」产物且 `prefilledInput` 清空；另测清空输入直接完成，确认无旧预填产物残留；清空未提交刷新页面保持为空。
   - 验证显式名称：省略/`null` 派生；显式空白/超长被 `invalid workflow name` 拒绝且无实例；合法显式名称覆盖；超长 Issue 标题（>64）截断不阻断；正文超长按 64,000 UTF-8 字节截断并带 `…（Issue 正文已截断）`。
   - 验证失败零副作用：只读工作区/未登录/未授权或 Issue 不存在/授权不足/限流/控制器离线或云容器非 RUNNING/目录禁用/配置不存在/图或 Harness 非法/非 Git 目录需 Worktree 等均被拒绝并展示可读错误，弹窗保留配置，无实例/Worktree/资源域/触发记录残留；确认控制器能力缓存存在时仍拒绝离线控制器。
   - 确认全过程无 GitHub 写入（无评论/标签/状态变更）、无 `IssueWorkflowTrigger`/`CloudHostIssuesLinkage` 新记录；同一 Issue 可重复创建多个独立实例；既有「创建会话处理此 Issue」、通用 `instantiateWorkflow`、Issue 标签触发（幂等/回评/命名）零回归。
5. **验收与归档**
   - 串行执行 `tests/api` 新增套件 + 既有回归与 `tests/e2e` 回归，确认 PRD 验收标准逐条满足；记录验收结果（不修改已评审 PRD/提案正文）；如需领域模型微调以代码事实回写并随 PR 提交。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| 新前端入口/弹窗异常或新 mutation 调用失败 | 先回滚 `agent-web` 到上一版本 | 旧前端不调用 `createWorkflowFromIssue`/不选择 `prefilledInput`；`agent-api` 新 schema 为纯增量，旧前端完全兼容；无需数据回滚；已创建实例/预填保留 |
| `agent-api` 新编排/校验逻辑异常（错误率上升、错误实例创建、前置校验绕过等） | 回滚 `agent-api` 镜像到上一版本；必要时先排查结构化日志 `workflow.from_issue.failed`/`github-tracker-read-failed` | 回滚后新入口不可用（旧版无该 mutation），前端已先回滚；无 DB/索引/缓存/契约回滚脚本；升级期间已成功创建的实例保留（含 `prefilledInput`，旧版前端不读取该字段；再次升级后按状态读取）；无 Worktree/资源域半成品需清理（正常请求失败应零残留，异常残留按既有 Worktree/资源域运维手段处理） |
| 预填文本异常（截断/格式/泄露） | 回滚 `agent-api`；必要时只读核对受影响实例的 `nodes[].prefilledInput` | 不回填/不批量清理历史数据；已创建实例的预填值可通过既有节点完成/清理路径自然清除，必要时人工按实例 ID 处理；错误日志不落库/不打印正文 |
| 前端展示异常（如长文本溢出/布局） | 仅回滚或修复 `agent-web` | 不涉及 `agent-api`/数据；不改变契约与上限；修复遵循 UI/UX 规范并复用 L2 浏览器溢出断言 |
| 测试/发布期间发现需要回退契约 | 由于契约为纯增量，优先回滚前端/后端镜像；若必须回退契约与代码，按同 PR 回滚（需重新 codegen） | 已写入的 `prefilledInput` 字段在 Mongo 中非模式强制，旧代码忽略缺失/多余字段；不执行 `dropIndex`/删字段/删除数据操作 |

### 7.3 监控告警

- **日志（不新增指标/span/告警规则，复用既有 pino 结构化与 `contracts/observability.md`）**：
  - 新增 `component: 'workflow-from-issue'`：成功 `info` 单条 `event: 'workflow.from_issue.created'`（字段 `userId`、`tenantId`/`workspaceId`、`workflowInstanceId`、`controllerId`、`workingDirectoryId`、`repoFullName`、`issueNumber`、`source`、`prefilledBytes`、`durationMs`）；失败 `warn`/`error` 单条 `event: 'workflow.from_issue.failed'`（字段同上必要项 + 安全 `code`/`err`、`durationMs`）。**禁止记录 Issue 标题/正文/评论全文、token、请求头、上游响应体、本地路径**。
  - 复用既有 `github-tracker`/`github-tracker-read-failed`、`workflow-instance`、HTTP/GraphQL span；Tracer/Logger 沿用请求上下文（`userId`/`workspaceId` 由 `runWithLogContext` 注入）。
- **建议观察（复用既有日志与看板，不新增告警配置）**：
  - `workflow.from_issue.failed` 按 `code`/错误类型聚合是否异常增长（重点：`CONTROLLER_UNAVAILABLE`、`GITHUB_REPO_NOT_AUTHORIZED`、`GITHUB_ISSUE_NOT_FOUND`、`GITHUB_SCOPE_INSUFFICIENT`、`GITHUB_RATE_LIMITED`、`invalid workflow name`）；若出现未预期内部错误/500 立即排查。
  - 通过既有 GitHub Tracker 日志观察 `github-tracker-read-failed` 及读取延迟（创建新增一次详情读取，命中 60s 缓存时无外部请求）；关注 GitHub 限流/错误码分布。
  - 通过既有工作流实例看板/查询观察 `workflowinstances` 是否出现重复/异常空名称/超长名称/预填异常文档；关注 `workflow.human.pending` 待审批通知正常触发（复用既有链路，失败仅告警不回滚实例创建）。
  - 确认列表/首页 `workflowInstances` 查询延迟未因 `prefilledInput` 放大（DB 投影默认排除，首页 15s 轮询不读取大文本；可通过既有列表/首页 request/日志与 Mongo 查询观测）。
- **排障面**：`workflowinstances`（实例 `name`/`nodes[].prefilledInput`/`nodes[].status`/`blackboard`/`blackboardTrash`/`workflowWorktreePath`/`resourceScopeId`/`isolationMode`）、`configuredworkflows`/`workflowtemplates`（图校验失败）、控制器/云容器状态（`controllers`/`cloudhosts`）、`workingdirectories`（`isEnabled`/controllerId）、GitHub Tracker 既有日志与缓存键、GraphQL `workflowInstance`/`workflowInstances`/`homeOverview.workflowInstances`；不打印凭据/Token/完整正文。

### 7.4 环境变量清单

| 变量 | 默认值 / 变更 | 作用域 | 说明 |
|---|---|---|---|
| 新增变量 | 无 | — | 本次不新增任何环境变量、特性开关或配置项 |
| `MONGODB_URI` | 既有，不变 | `agent-api` / 其它服务 | 无 schema 硬迁移/新索引；`nodes[].prefilledInput` 为可选字段，旧文档无需回填；无需调整连接配置 |
| `REDIS_URL` | 既有，不变 | `agent-api` / `controller-api` 等 | 无新增 Redis key/TTL/频道/订阅/队列；复用既有 `github:tracker:*` 缓存（不新增键）与既有控制器能力读取 |
| `FRONTEND_URL` | 既有，不变 | `agent-api` | 仅既有回评/工作流链接构造；本需求不新增用途 |
| `GITHUB_API_BASE` / GitHub App 相关既有配置 | 既有，不变 | `agent-api` | 复用既有 App/gh Tracker 授权与读取通道；缺失时按既有降级/本地 gh 规则工作，不新增配置 |
| `GITHUB_WEBHOOK_SECRET` | 既有，不变 | `agent-api` | GitHub Issues webhook 验签链路未改；本需求不新增 webhook/触发逻辑 |
| `INTERNAL_API_TOKEN` | 既有，不变 | `agent-api` / 测试 | 既有内部开户与 `tests/api` 夹具使用；不新增用途 |
| `VITE_*` / 前端构建配置 | 无新增 | `agent-web` | 不新增前端环境变量；沿用既有构建与 GraphQL codegen |

> 上线确认：无新增环境变量、Secret、端口、频道、依赖、数据库迁移/索引；`aspire/**`、`deploy/**` 无需修改；仅按需确认测试/试点环境既有变量配置正确。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前主分支代码为准）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `contracts/workflow.graphql`（652 行）已有 `type WorkflowNode`（L257）、`input InstantiateWorkflowInput`（L479）、`instantiateWorkflow`/`renameWorkflowInstance`（L609/L637）；`servers/agent-api/src/graphql/schemas/workflow.ts` 为手写双写 SDL（`WorkflowNode` L205、`InstantiateWorkflowInput` L421、`extend type Mutation` L509），既有 `schemas/workflow.test.ts` 做双写守卫；`schemas/index.ts` 与 `resolvers/index.ts` 已聚合 `workflowTypeDefs`/`workflowResolvers.Mutation` | 契约与手写 SDL 必须同步新增且补 `T-CWF-SCHEMA1`；无需改索引聚合文件；`home.graphql` 复用 `WorkflowInstance` 类型无需改字段 |
| F2 | `servers/agent-api/src/models/workflow-instance.ts`：`instanceNodeSchema`（L84-148）无 `prefilledInput`；`workflowInstanceSchema`（L150-230）字段/索引齐全，旧文档缺字段读为 undefined | 仅向 `instanceNodeSchema` 加 `prefilledInput: { type: String, default: null }`；无 required/索引/迁移；读取统一 `?? null` 归一 |
| F3 | `servers/agent-api/src/graphql/workflow-instance-projection.ts`：`DEFAULT_EXCLUSIONS`（L14）当前含 `blackboard`、`blackboardTrash`、`blackboardUpdatedAt`、`additionalPrompts`、`nodes.prompts`；`buildWorkflowInstanceListProjection`（L131）按 `nodeFields` 取消 `nodes.prompts` 排除；`resolvers/workflow.ts` `workflowInstances`（L333-385）调用该投影；`resolvers/home.ts` `homeOverview`（L176）调用 `workflowInstanceService.list(userId,{archived:false})`；全仓 `workflowInstanceService.list(` 仅该处调用 | 新增 `'nodes.prefilledInput': 0` 并在 `nodeFields.has('prefilledInput')` 时删除排除；`homeOverview` 依赖 `list()` 的 DB 投影排除（裁决 C2）；更新投影测试默认值 `toEqual` 断言与 `instance.test.ts` list mock 链 |
| F4 | `servers/agent-api/src/services/workflow/instance.ts`：`InstantiateWorkflowInput`（L121-143）无预填参数；`instantiate`（L252-509）步骤 6 构建 `nodes`（L351-376）并定位 `first = nodes.find((n) => n.dependsOn.length === 0)` 置 `READY`（L378-381），随后 `WorkflowInstance.create`（L453-476）；`list()`（L151-174）当前 `WorkflowInstance.find(filter).sort(...).lean()` 无投影；`completeHumanNode`（L919-957）构造 `artifacts` 后走 `workflowEngine.transitionSequence`（READY 时先 start 后 complete；REWORK 时 `completeRework`） | 在 `nodes` 构建后、`first` READY 同处写入 `first.prefilledInput = input.firstHumanPrefilledInput`（仅 HUMAN/非空）；`list()` 追加 `.select({ 'nodes.prefilledInput': 0 })` 并同步更新 `instance.test.ts` mock；清理放引擎 `complete`/`completeRework`（裁决 C3）而非 `completeHumanNode` 二次写库 |
| F5 | `servers/agent-api/src/services/workflow/instance.ts`：`normalizeWorkflowName`（L74-80）trim 后 1~64 否则 `invalid workflow name`，`WORKFLOW_NAME_MAX_LENGTH=64`（L62）；`instantiate` 本身不校验 `name` 格式（直接落库 `input.name`）；`WorkflowInstanceService.list` 仅被 `home.ts` 调用（已核对） | `WorkflowFromIssueService` 在步骤 2 对 `name != null` 显式调用 `normalizeWorkflowName`；`name == null` 读取后按 `buildTriggerInstanceName` 派生；`list()` 排除 `nodes.prefilledInput` 对唯一调用方 `homeOverview` 零副作用（该处不读该字段） |
| F6 | `servers/agent-api/src/services/workflow/engine.ts`：`apply` 的 `case 'complete'`（L1643-1675）写产物、置 `DONE`、推进下游、`saveMidwayInApply`；`case 'completeRework'`（L1757-1790）清理旧产物入垃圾桶、写新产物、置 `DONE`、推进下游、`saveMidwayInApply`；`writeArtifacts`（L2333-2342）只写黑板 | 在这两个 case 中把 `node.prefilledInput = null` 与 `DONE`/产物同次保存；不改变转移表、产物/垃圾桶逻辑、下游推进或 hook；`issues-event-handler` 自动完成首 HUMAN 时同样经引擎 `complete` 清理（其创建实例无预填，无副作用） |
| F7 | `servers/agent-api/src/services/workflow/issues-prompts.ts`：`buildIssueNodeInput`（L33-44）输出 `来源：GitHub Issue {repo}#{num}`/`标题：{title}`/`链接：{url}`/`提交人：{author 去空白后为空则为『未知』}`/空行/正文；`buildTriggerInstanceName`（L51-60）已实现 `trim → 空标题兜底 repo#number → 长度<=maxLength ? raw : slice(0,maxLength)`，默认 64，无省略号 | 完全复用上述两函数（不改文件），预填正文在调用 `buildIssueNodeInput` 前用 `truncateUtf8HeadWithMarker(detail.body, 64000, '…（Issue 正文已截断）')` 截断；正文 markdown 作为纯文本；空正文保持空串 |
| F8 | `servers/agent-api/src/graphql/resolvers/workflow.ts`：`mapInstanceNode`（L130-176）无 `prefilledInput`；`wrap`（L254-261）对非 `GraphQLError` 仅包 `new GraphQLError(message)` 不保留 extensions；`github.ts` 的 `mapTrackerQueryError`（L28-42）将 `GitHubTrackerError` 经 `toGitHubTrackerGraphQLError` 保留 `code/managementUrl/retryAfterSeconds` | `mapInstanceNode` 加状态/类型归一投影；新 mutation resolver 自行 catch `isGitHubTrackerError` → `toGitHubTrackerGraphQLError`，其它 `GraphQLError` 透传、其它 Error 包 `GraphQLError(message)`；不改变既有 `wrap` 对既有入口行为（或让 `wrap` 先映射 `GitHubTrackerError`，需保持既有单测） |
| F9 | `servers/agent-api/src/services/github-tracker-service.ts`：`repoIssueDetail`（L919-954）返回 `RepoIssueDetailResult`（`repoFullName`/`issue{title,number,url,authorLogin,...}`/`body`/`source`/`fetchedAt`）；`validateRepoFullName`（L106-112）抛 `GitHubTrackerError('GITHUB_VALIDATION_ERROR','invalid repository name')`；`validatePositiveNumber`（L114-120）抛 `invalid ${label}`；`resolveTrackerAuthorization`（`github-tracker-auth.ts` L257-319）App 优先、否则需 `controllerId+workingDirectoryId` 且控制器在线/云容器 RUNNING、工作目录 origin/binding 与请求仓库一致，否则 `GITHUB_GH_UNAVAILABLE`/`GITHUB_REPO_NOT_AUTHORIZED`/`GITHUB_NOT_BOUND` | 新服务复用 `validateRepoFullName`/`validatePositiveNumber(input.issueNumber, 'issueNumber')`（因此输入非法 message 沿用 `invalid repository name`/`invalid issueNumber`，code `GITHUB_VALIDATION_ERROR`，符合提案「GITHUB_VALIDATION_ERROR 或 BAD_USER_INPUT」口径；issueNumber 的 label 显式约定为 `'issueNumber'` 以与 `github-issue-session.ts` 对齐，并在 API-CWF7(c) 逐字断言）；复用 `repoIssueDetail` 传 `{ repoFullName, number: issueNumber, controllerId, workingDirectoryId }`；不复制授权逻辑 |
| F10 | `servers/agent-api/src/services/github-tracker-errors.ts`：`GitHubTrackerErrorCode` 已含 `CONTROLLER_UNAVAILABLE`（默认 message `controller unavailable`），`GitHubTrackerError` 构造可传显式 message，`toGitHubTrackerGraphQLError` 保留 `extensions.code` 及可选 `managementUrl`/`retryAfterSeconds`；`github-tracker-types.ts` 导出 `truncateUtf8HeadWithMarker(text,maxBytes,marker='…（已截断）')`（字节计入 marker，`utf8Prefix` 按码点边界） | 控制器/云容器前置失败抛 `new GitHubTrackerError('CONTROLLER_UNAVAILABLE', 'controller is offline')`（提案 §3.1.3 指定文案）；正文截断显式传 marker `…（Issue 正文已截断）` 与 `maxBytes=64000`；不新增错误码 |
| F11 | `servers/agent-api/src/services/workflow/capability.ts`：`getAvailableServerTypes`（L13-48）先查 Redis `acp:capability:{controllerId}`，命中即返回，不检查 `Controller.status`/`CloudHost`；未命中才回源 `acp:check`；`models/controller.ts` 含 `type: ['local','cloud','github']`、`status: ['online','offline','registering','unbound']`；`models/cloud-host.ts` 含 `controllerId`、`status`、`deletedAt`、`actorFilter` 可用；`models/working-directory.ts` 含 `controllerId`、`isEnabled` 默认 true | 前置校验必须独立查 `Controller`（`status==='online'`）与 `CloudHost`（`controllerId`+`actorFilter`+`deletedAt:null`+`status==='RUNNING'`），不依赖能力缓存；工作目录校验 `controllerId` 一致且 `isEnabled !== false`；目录可见性复用既有 `workingDirectoryService.findById`/`WorkingDirectory` 可见口径（注意无 workspace context 时 fallback userId，与实例化一致） |
| F12 | `servers/agent-api/src/services/working-directory.ts`：`findById`（L134-138）经 `findVisibleDirectory`（可见性随控制器/工作区或 userId fallback）返回 map（含 `controllerId`/`isEnabled`）；`services/workflow/instance.ts` 工作目录校验用 `WorkingDirectory.findOne({_id, controllerId, ...(context?{}:{userId})})` 并报 `工作目录不存在、无权限或不属于该控制器` | 新服务预检与 `instantiate` 保持同一错误文案与口径，并额外要求 `isEnabled !== false`；`instantiate` 内部第二道防线仍保留（不重复加禁用校验到既有接口，避免影响历史行为） |
| F13 | `apps/agent-web/src/components/github/GitHubIssueDetail.tsx`：`GitHubIssueDetailProps` 当前含 `detail/readOnly/createDisabledReason/creating/onCreateSession/onRefresh/refreshing/refreshError/refreshManagementUrl`；`GitHubTrackerPanel.tsx` 有 `creatingIssueNumber`/`onCreateSession` 并传 `GitHubIssueDetail`；`pages/GitHubTrackerPage.tsx` 已有 `createDetail` 与 `IssueSessionDialog`、`navigate('/sessions/{id}')`；`graphql/workflow.ts` 已有 `GET_WORKFLOW_INSTANCE`（nodes 选择集 L720-760 未含 prefilledInput）、`INSTANTIATE_WORKFLOW`（L905）、`COMPLETE_HUMAN_NODE`（L929）；`graphql/github-tracker.ts` 已有 `CREATE_SESSION_FROM_ISSUE` | 按 §3.3.1 精确扩展；保留既有 session 流程与数据请求不变；`GitHubTrackerPage` 用独立 `createWorkflowDetail` 状态；`CREATE_WORKFLOW_FROM_ISSUE` 放 `workflow.ts` 并跑 codegen（生成类型从 `contracts/workflow.graphql` 自动获得 `WorkflowNode.prefilledInput`） |
| F14 | `apps/agent-web/src/stores/workflow-node-drafts.ts`（76 行）已有 `workflow-node-draft:{instanceId}:{nodeId}` 与 `cache`/`listeners`、`getSnapshot`/`setDraft`/`clearDraft`/`resetForTests`；`hooks/useHumanNodeActions.ts`（99 行）用 `useSyncExternalStore` 读取 `input`、`handleComplete`/`handleReject` 成功后仅 `clearDraft`；`HumanNodeActions.tsx` 与 `WorkflowNodeTree.tsx`（L297）/`NodeDetailDrawer.tsx`（L234）均传完整 node 对象；`WorkflowGraphView` 不挂输入区 | 新增 persisted `workflow-node-prefill-seen:*` API 与 hook 水合/清理；两挂载点因传整个 `WorkflowNodeData` 自动获得字段（仅更新类型）；`setDraft('')` 移除草稿键，必须靠持久化 seen 标记防止刷新回填（裁决 C4）；`resetForTests` 保持不清 localStorage 的既有契约 |
| F15 | `apps/agent-web/src/components/workflow/InstantiateWorkflowDialog.tsx`（772 行）：props `{open,onOpenChange,workingDirectoryId?,controllerId}`；内部 `selectedWorkingDirectoryId`、`autoFilledNameRef`、`handleSourceChange`/`handleSourceIdSelect` 有来源名自动填充逻辑、`draftKey`/`loadNodesForSource`/`validateTarget`/`validateConfiguredNodes`/`summary`、提交 `INSTANTIATE_WORKFLOW`（L361-365）刷新 `HOME_OVERVIEW` 并 `navigate('/workflows/{id}')`；调用方 `WorkflowsIndexPage`/`Sidebar`/`GlobalCommandPalette`/`WorktreeSidebarGroup` 均传 `controllerId`；弹窗内已用 `useHomeOverview`/`GET_VISIBLE_WORKING_DIRECTORIES`/`DETECT_GIT_REPO`/`GET_ACP_CAPABILITIES` | 不复制第二套弹窗；新增可选 `issueContext`/`fallbackManagementUrl`/`onCreated` 并让 `controllerId` 可选；Issue 模式内部维护可选控制器 + 过滤在线（云容器 RUNNING）/目录启用；将组件内所有原先直接使用 `controllerId` 的派生数据/query/编辑器入口统一改为 `effectiveControllerId = issueContext ? selectedControllerId : controllerId`，`DETECT_GIT_REPO` 的 skip 条件改为 `effectiveControllerId` 为空或 `selectedWorkingDirectoryId` 为空，`validateTarget()` 增加未选控制器校验；名称默认绑定 Issue 派生值且 `handleSourceChange`/`handleSourceIdSelect` 在 Issue 模式不自动改名（核对 `autoFilledNameRef` 条件）；错误块渲染条件覆盖 Issue 模式全部步骤/来源（现有 L730 仅 `isConfigured && selectedWorkflow && error`，需重构为公共错误区以支持授权链接 `data-testid="instantiate-error-management-link"`）；提交分支 `createWorkflowFromIssue`；非 Issue 调用方原 props/行为保持不变 |
| F16 | `apps/agent-web/src/lib/github-tracker-errors.ts`：`GITHUB_TRACKER_ERROR_MESSAGES` 已含 `CONTROLLER_UNAVAILABLE`；`extractGitHubTrackerError` 对未知中文无 code 消息返回兜底 `操作失败，请稍后重试`；`resolveGitHubManagementUrl(info, accounts)` 支持 `extensions.managementUrl` 与 accounts fallback；`isGitHubTrackerErrorCode` 可用于区分已知码；`lib/workflow-name.ts` 仅有 `validateWorkflowName` 与 `WORKFLOW_NAME_MAX_LENGTH=64` | 弹窗 Issue 模式：已知 GitHubTrackerError code 用 `extractGitHubTrackerError` 得到中文与 `managementUrl/retryAfterSeconds`；无 code/非已知码（服务端中文工作流校验消息）直接展示 `err.message`（与既有弹窗一致且服务端已脱敏）；不修改 errors 库（如必须抽 helper 则以最小改动+单测）；`deriveIssueWorkflowName` 放 `lib/workflow-name.ts` 并补测试 |

### 8.2 计划期裁决

| 编号 | 裁决事项 | 裁决结果与理由 |
|---|---|---|
| C1 | 技术提案 §1.3 概要句与 §5.1 Mermaid 仍为返工前简写（在 `repoIssueDetail` 前写「名称派生」、未画步骤 3 前置校验），审核意见要求以 §5.2.4 为准 | **严格以提案 §5.2.4 编排顺序为唯一实现口径**：步骤 2 仅做入参归一与显式 `name` 校验（`name == null` 不派生）；步骤 3 先做控制器在线/云容器 `CloudHost` 未删除且 `RUNNING`/工作目录归属且 `isEnabled !== false`/`source=CONFIGURED` 配置归属预检；步骤 4 调 `repoIssueDetail`；步骤 5 才在读取成功后派生默认名与构造预填；步骤 6 调 `instantiate`。不修改已评审提案正文（避免越节点改上游文档），以本计划裁决与 API spec 断言锁定。 |
| C2 | `homeOverview.workflowInstances` 与 `workflowInstanceService.list` 的投影排除实现方式及兼容性（审核待确认 3） | 全仓核对 `workflowInstanceService.list(` 仅 `resolvers/home.ts` 一处调用且不读取 `nodes.prefilledInput`；裁决在 `list()` 查询链直接 `.select({ 'nodes.prefilledInput': 0 })`（不改方法签名，避免无谓扩散），并同步更新 `instance.test.ts` 的 mock 链与断言。`listLight` 已白名单选择不含该字段不变；`workflowInstance(id)` 详情走 `findById` 完整读取；`workflowInstances` 分页列表由 `buildWorkflowInstanceListProjection` 默认排除且显式选择取消排除。若实现期间出现新的 `list()` 消费方需读该字段，改为可选投影参数并在此计划更新，但不得为首页恢复读取大文本。 |
| C3 | `prefilledInput` 清理的代码落点 | 裁决放在 `workflowEngine` 的 `complete`/`completeRework` 同一状态转移落库（而非 `completeHumanNode` 成功后二次 `updateOne`）：保证原子性、避免第二次写库与竞态，并覆盖 `completeHumanNode` 的 READY/RUNNING/REWORK 全路径及 `issues-event-handler` 自动完成路径（无预填时设置 null 无副作用）；单测在 `engine.test.ts`/`instance.test.ts` 双落点覆盖。 |
| C4 | 前端持久化「已水合/已主动清空」标记的键与清理时机（审核待确认 2） | 裁决键名 `workflow-node-prefill-seen:{instanceId}:{nodeId}`，与 `workflow-node-draft:*` 同由 `stores/workflow-node-drafts.ts` 统一管理；首次水合（或检测到已有本地草稿因此不覆盖时）写标记；用户清空草稿只移除 draft 键但保留 seen 标记，刷新/重挂不回填；完成/打回成功与 `prefilledInput` 变为 `null` 时同时清理 draft 与 seen 标记；普通无预填人类节点无标记，不受影响。 |
| C5 | 前端弹窗错误映射与授权管理链接 | 裁决不修改 `lib/github-tracker-errors.ts` 既有映射；Issue 模式提交错误处理：已知 `GitHubTrackerError` code 走 `extractGitHubTrackerError`/`githubTrackerErrorMessage`（`GITHUB_RATE_LIMITED` 展示秒数、`GITHUB_SCOPE_INSUFFICIENT` 用 `resolveGitHubManagementUrl(info, fallbackManagementUrl ? [{ installations: [{ managementUrl: fallbackManagementUrl }] }] : undefined)` 生成链接）；无 code/未知码的工作流校验错误展示服务端安全 `message`（与既有 `InstantiateWorkflowDialog` 相同），不展示上游原始响应/token；非 Issue 模式错误处理保持现状。 |
| C6 | API 集成测试的 GitHub Issue 读取来源 | 核心套件通过真实 `agent-api` + `controller-api` 注册本地 fake controller，使用真实 `git:status` 与 `github:tracker`（`action:'issue_detail'`）协议走本地 `gh` 只读回退（与 `github-tracker.test.ts` API-GH9 同模式，测试进程需 `API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL`，不依赖真实 GitHub 凭据/外部网络）；App 授权路径与既有 `repoIssueDetail` 错误归一由既有 `github-tracker.test.ts` 回归覆盖，本 spec 不重复构造第二套 mock GitHub。 |
| C7 | 前端 Issue 模式默认名称提交值 | 裁决弹窗初始化 `name = deriveIssueWorkflowName(...)` 并让用户可编辑；提交时若名称通过既有 `validateWorkflowName` 则发送 `name.trim()`（默认未修改即派生值，与服务端省略/null 派生产生同一结果；用户清空/超长在前端校验即失败，亦被服务端 `invalid workflow name` 拒绝且不回落派生）；`handleSourceChange`/`handleSourceIdSelect` 在 Issue 模式跳过自动名称覆盖逻辑，非 Issue 模式保持原行为。 |
| C8 | 新编排服务日志事件命名与脱敏 | 裁决使用 `logger.child({ component: 'workflow-from-issue' })`，成功 `info` 单条 `event:'workflow.from_issue.created'`、失败 `event:'workflow.from_issue.failed'`（字段严格按提案 §7.3，不含 Issue 标题/正文/评论/token/请求头/上游响应体）；不新增 `contracts/observability.md` 字段字典或指标/告警。 |

## 9. 验收 checklist

- [ ] **契约**：`contracts/workflow.graphql` 与 `servers/agent-api/src/graphql/schemas/workflow.ts` 双写新增 `CreateWorkflowFromIssueInput`、`Mutation.createWorkflowFromIssue`、`WorkflowNode.prefilledInput`；`InstantiateWorkflowInput` 未暴露内部预填参数；无新错误码/枚举/集合/索引/迁移/缓存键/事件/环境变量；`T-CWF-SCHEMA1` 通过；前端 codegen 产物已提交且 `graphql:check` 通过。
- [ ] **后端编排顺序**：`WorkflowFromIssueService` 严格按提案 §5.2.4（写权限 → 入参归一与显式 `name` 校验 → 控制器在线/云容器 `CloudHost` 未删除且 `RUNNING`/工作目录归属且 `isEnabled !== false`/配置归属预检 → `repoIssueDetail` → 默认名派生与预填构造 → `instantiate`）；前置校验失败不发起 Issue 读取、不写库、零副作用；能力缓存命中仍拒绝离线/非 RUNNING 控制器。
- [ ] **名称**：`input.name == null` 时读取 Issue 成功后按 Issue #947 规则派生（trim、64 截断、空白兜底 `repo#number`）；显式合法名称 trim 覆盖；`input.name != null` 的 `""`/纯空白/超 64 报 `invalid workflow name` 且不派生；Issue 标题超长/空白不阻断创建。
- [ ] **预填**：复用 `buildIssueNodeInput` 格式（来源/标题/链接/提交人/正文）；正文按 UTF-8 字节上限 64,000 经 `truncateUtf8HeadWithMarker` 截断并追加 `…（Issue 正文已截断）`；空正文/作者空值输出正确；标题完整保留；不信任客户端 Issue 内容；预填非黑板产物、不进入下游提示词、不自动完成首节点。
- [ ] **实例化与生命周期**：`firstHumanPrefilledInput` 仅在首 HUMAN 节点随同一次 `WorkflowInstance.create` 原子写入；首节点保持 `READY`、下游 `INITIALIZING`；`completeHumanNode`（complete/completeRework）同次转移清空 `prefilledInput`，有输入写入「输入」产物、空输入无旧产物残留；`mapInstanceNode` 仅 HUMAN `READY/RUNNING/REWORK` 返回非空字符串，其余/旧数据/非 HUMAN 归一 `null`；列表默认投影排除 `nodes.prefilledInput` 且显式选择可返回；`homeOverview` 的 DB 读取投影排除该字段。
- [ ] **零副作用与边界**：只读工作区/未登录/输入非法/控制器离线或不归属/云容器非 RUNNING 或已删除/工作目录禁用或不归属/配置不存在或无权限/Tracker 未授权/Issue 不存在/授权不足/限流/本地 gh 不可用/图或 Harness 非法/非 Git 目录需 Worktree/Worktree 创建失败均在创建前或回滚后无实例/Worktree/资源域/触发记录残留；不向 GitHub 写入；不创建 `IssueWorkflowTrigger`/`CloudHostIssuesLinkage`；允许同一 Issue 重复创建多个独立实例；`creationOrigin='USER'` 语义与既有隔离模式/排队/通知一致。
- [ ] **前端入口与弹窗**：Issue 详情页新增「创建工作流」按钮（与「创建会话处理此 Issue」并列、只读/禁用/忙碌态独立且文案区分）；Panel 透传；Page 管理弹窗状态、成功 toast + 刷新 `HOME_OVERVIEW` + 跳转 `/workflows/{id}`、失败保留配置并内联错误；`InstantiateWorkflowDialog` Issue 模式默认名称为 Issue 标题派生且来源切换/选定定义或模板不覆盖、可修改并校验、可选在线控制器（云容器运行中）与目录（仅启用/所属）、三来源/执行器/执行模式/Worktree 配置复用且提交调用 `createWorkflowFromIssue`；错误安全映射与授权管理链接；非 Issue 调用方行为零回归。
- [ ] **人类节点预填水合**：`useHumanNodeActions` 首次无草稿时水合 `prefilledInput` 并写 `workflow-node-prefill-seen:{instanceId}:{nodeId}`；本地草稿优先；轮询/重取/多挂载不覆盖用户编辑；用户主动清空后刷新不回填；完成/打回成功及 `prefilledInput` 变为 `null` 时清理草稿与标记；共享 draft store 多挂载点同步。
- [ ] **测试与文档**：`servers/agent-api` 单测/build/lint（含 no-console 守卫）全绿；`apps/agent-web` codegen check/build/lint/unit/browser 全绿；`apps/admin-web` 零改动回归通过；`tests/api` 新增 `workflow-from-issue.test.ts`（API spec `API-CWF1~11`）与既有回归**串行**通过；`tests/e2e` 新增黄金路径/只读失败路径与既有回归**串行**通过（API 与 E2E 不并行）；本实现方案与 API spec 已提交；领域模型 7 份文档一致且 PR 描述列出；无 `AGENTS.md` 功能细目追加；上线单（发布顺序、回滚、监控、环境变量）已核对。
