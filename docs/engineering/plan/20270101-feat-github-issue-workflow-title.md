---
description: GitHub 联动创建工作流时名称直接使用 Issue 标题（Issue #947）实现方案——从已评审 PRD v1.0 与技术提案 v1.0 拆解 contract / backend / frontend / infra / qa 任务：仅调整 agent-api 既有 Issue 触发命名纯函数 buildTriggerInstanceName（title.trim → 空标题兜底 `${repoFullName}#${issueNumber}` → 既有 slice(0, maxLength=64) 截断，不追加省略号、不新增 trimEnd/字素重写），更新单元测试与触发 runner 的 instantiate name 断言，新增独立 API 集成测试套件覆盖正常标题/首尾空白/64 与 65 边界/超长/空白标题兜底/兜底超长/同名 Issue 并存/幂等与触发快照/历史实例与手动入口零回归/团队租户/Webhook 契约不变；无 GraphQL/OpenAPI/事件/数据库 schema/索引/迁移/缓存/前端/其它后端服务改动，无新环境变量，含实现顺序、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
tags: [工作流, GitHub Issue, 命名, 实现方案]
---

# GitHub 联动创建工作流时名称直接使用 Issue 标题 - 实现方案

**功能名称**：GitHub Issue 联动工作流名称优化（Issue #947）
**关联 PRD**：[[../../product/draft/20270101-github-issue-workflow-title.md]]
**关联技术提案**：[[../proposals/20270101-feat-github-issue-workflow-title.md]]
**关联 Issue**：[Deliay/z-agent-gear#947](https://github.com/Deliay/z-agent-gear/issues/947)
**计划版本**：v1.0
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-github-issue-workflow-title`
**主 PR**：[Deliay/z-agent-gear#978](https://github.com/Deliay/z-agent-gear/pull/978)（base: `main`；本实现方案与独立 API spec 随本 PR 追加提交）
**领域模型影响**：上游提案已在同一分支的同一提交（`9b58b524`）同步更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`（Issue 标签触发实例命名口径）与 `docs/knowledges/domain/60-工作流/01-聚合与实体.md`（`WorkflowInstance.name` 字段口径）；本次无新增/修改聚合、字段、索引、状态机、领域事件、权限或集合结构，`02-上下文地图.md`、`00-领域模型库-索引.md`、`A0-GitHub集成/**` 无变化。本计划**不新增领域事实**，实现阶段如发现代码事实与领域模型不一致，以代码为准在同分支回写修正；不修改已评审 PRD/提案正文与任何 `AGENTS.md`。

> 本计划是已评审 [[../proposals/20270101-feat-github-issue-workflow-title.md]]（技术提案 v1.0）与 [[../../product/draft/20270101-github-issue-workflow-title.md]]（PRD v1.0）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约结论、数据模型与命名规则以提案 §2~§6 为准并引用其路径）。本计划只做：目标与范围、实现顺序与依赖、按 contract / backend / frontend / infra / qa 拆分的子项目任务与精确文件改动、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> 独立 API 集成测试 spec 见 [[20270101-feat-github-issue-workflow-title-api-spec.md]]（本计划 §3.5 / §5 引用；实现完成后落地于 `tests/api/src/agent-api/workflow-issue-trigger-name.test.ts` 与 `workflow-issue-trigger-name-support.ts`）。

## 1. 目标与范围

### 1.1 目标

按 PRD v1.0 与技术提案 v1.0 落地单一命名规则调整，保持既有触发链路、契约、存储与展示零回归：

1. **名称主体改为 Issue 标题（backend / agent-api）**：`buildTriggerInstanceName(repoFullName, issueNumber, issueTitle, maxLength = 64)` 返回 `issueTitle.trim()`（仅去除首尾空白，不改写内部字符与空白），正常路径不再拼接 `${repoFullName}#${issueNumber} ` 前缀。
2. **保持统一 64 字符上限与既有截断口径**：`title.length > maxLength` 时取 `title.slice(0, maxLength)`，不追加省略号、不按字素重写、不新增 `trimEnd()`（详见计划期裁决 C1）；函数签名与默认 `maxLength = 64` 保持不变。
3. **空/纯空白标题确定性兜底**：`title` 为空字符串时使用 `${repoFullName}#${issueNumber}`.trim()` 作为名称主体，再按同一 `slice` 口径截断至 `maxLength`；不抛错、不阻断实例化。
4. **调用链路与下游零改动**：`IssuesTriggerRunner.createInstance` 继续经既有唯一调用点传入触发记录快照；`WorkflowInstance.name` 持久化、实例级 Worktree slug/随机后缀、`ResourceScope.rootName`、GraphQL 读模型、通知/待办、PR 检查项摘要、首个人类节点输入 `buildIssueNodeInput` 与 Issue 回评文案全部沿用既有逻辑自动生效。
5. **验证与文档收口**：更新既有命名规则单测与旧前缀断言；为 `IssuesTriggerRunner` 测试补齐传入 `workflowInstanceService.instantiate` 的 `name` 断言（正常/首尾空白/空白兜底/超长）；检索并确认 `tests/api`、`tests/e2e` 无旧名称格式断言残留；新增独立 API 集成测试套件按独立 spec 验证可观察行为；无契约、数据库、迁移、缓存、环境变量、前端与其它后端服务改动。

### 1.2 在范围

- **contract（结论确认，零改动）**：确认 `contracts/workflow.graphql` 的 `WorkflowInstance.name: String!` 语义与类型不变、`contracts/**` 零修改、GitHub Issues webhook 载荷校验与 HTTP 契约不变。
- **backend（仅 `servers/agent-api`）**：
  - `services/workflow/issues-prompts.ts`：仅修改 `buildTriggerInstanceName` 实现与 JSDoc 注释；`buildWorkflowUrl` / `buildIssueTriggerComment` / `buildIssueNodeInput` 保持逐字不变。
  - `services/workflow/issues-prompts.test.ts`：替换旧前缀断言，覆盖新命名规则全部行为与边界。
  - `services/workflow/issues-event-handler.runner.test.ts`：补齐 `instantiate` 入参 `name` 断言（正常标题、首尾空白、空白兜底、超长截断），确认首 HUMAN 节点输入与 `creationOrigin=ISSUE_TRIGGER` 断言不回归。
  - 其余 `agent-api` 文件审计确认零改动（见 §3.2.1）。
- **frontend**：`apps/agent-web`、`apps/admin-web` **零改动**（无 GraphQL/codegen/组件/样式/文案变更）；只运行既有 L1/L2 回归确认无漂移。
- **infra / docs**：本实现方案与独立 API 集成测试 spec；确认无新环境变量、无 Aspire/Compose/部署 manifest/观测模块/迁移脚本改动；领域模型已在上游同一分支同步，本节点不新增领域事实。
- **qa**：`servers/agent-api` 相关单元测试与全量回归、`tests/api` 新增独立套件与既有 Issue/工作流/多租户/索引回归（串行）、`apps/agent-web`/`apps/admin-web` 零改动回归、`tests/e2e` 既有黄金路径回归（与 API 串行，不新增 UI 用例）。

### 1.3 不在范围

- **契约结构变更**：不新增/修改/删除任何 GraphQL 类型、字段、输入、枚举、操作或错误码；不新增 OpenAPI 端点或修改 GitHub Issues webhook 入站载荷契约；不新增 Redis Pub/Sub 频道、Socket.IO/SSE 事件、通知事件类型或错误码（提案 §3 / §6 G5）。
- **其它后端服务**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` **零改动**（审计见 §3.2.2~§3.2.5）；`packages/observability/**` 与各运行时 `src/observability/**` 零改动。
- **前端与其它展示逻辑**：`apps/agent-web`、`apps/admin-web` 零改动；不调整实例名称 1~64 上限、不引入名称唯一性校验、不改列表/侧边栏/顶栏单行截断与溢出样式。
- **触发链路其它行为**：不改 `buildIssueNodeInput` 首个人类节点输入格式、Issue 回评文案与链接、webhook `issue.title` 非空且 ≤256 校验、触发幂等键与唯一索引、工作目录准备（本地/云容器分支）、隔离模式解析、并发排队、人工审批与状态流转。
- **其它创建入口与历史数据**：不改手动实例化、平台/项目模板实例化、定时/通用 Webhook 自动化、会话内派生子工作流的名称规则；不对历史 `workflowinstances.name` 做批量重命名、回填或数据迁移；不改 `renameWorkflowInstance` 语义（仍 trim 后 1~64，非法 `invalid workflow name`，不回写触发记录/首节点输入）。
- **数据模型与配置**：不新增/修改 Mongoose 集合、字段、枚举、索引、校验器或迁移脚本；不新增 Redis key/TTL/缓存失效逻辑；不新增环境变量、特性开关或依赖包。
- **观测与文档边界**：不新增日志事件/字段/等级/指标/span/告警规则；不修改已评审 PRD 与技术提案正文（含 PRD 少量偏系统表述微调，见裁决 C3）；不在 `AGENTS.md` 追加功能细目或手工索引；不新增 E2E 黄金路径（无 UI 变化）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基线核对与契约确认<br/>PRD/提案/领域模型已同步；无契约/DB/迁移变更<br/>核对代码事实与旧格式断言残留"]
    P1["Phase 1 命名纯函数 TDD（RED → GREEN）<br/>issues-prompts.test.ts 先改/补期望（旧实现失败）<br/>issues-prompts.ts 实现 trim → 空白兜底 → slice 截断"]
    P2["Phase 2 触发 runner 链路断言（RED → GREEN）<br/>issues-event-handler.runner.test.ts 补 instantiate name 断言<br/>正常 / 首尾空白 / 空白兜底 / 超长"]
    P3["Phase 3 独立 API 集成套件<br/>新增 workflow-issue-trigger-name-support.ts 与 .test.ts<br/>按 API spec API-ITN1~8（+ 可选 W1~W2）"]
    P4["Phase 4 文档收口<br/>实现方案 + 独立 API spec 随本分支提交<br/>确认领域模型与 AGENTS 边界"]
    P5["Phase 5 QA 收口<br/>agent-api 单测/build/lint + 前端零改动回归<br/>API 新增与既有回归串行 + E2E 既有回归串行"]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
```

- **Phase 0 基线核对**：当前分支已包含 PRD、技术提案与领域模型同步提交（`9b58b524`）；确认提案 §3 零契约变更、§4 零数据模型变更、§6 决策 D1~D6；检索旧名称格式断言仅存在于 `issues-prompts.test.ts`（其余测试与 `tests/api`/`tests/e2e` 无残留，见 §8 F6）。
- **Phase 1 命名纯函数先行**：在 `issues-prompts.test.ts` 先将旧前缀断言改为新规则期望并补全边界用例（RED，旧实现仍输出 `${repo}#${number} ` 前缀）；随后最小修改 `issues-prompts.ts` 的 `buildTriggerInstanceName` 与注释（GREEN）。`buildIssueNodeInput` / `buildIssueTriggerComment` / `buildWorkflowUrl` 不改。
- **Phase 2 runner 链路回归**：在 `issues-event-handler.runner.test.ts` 为已有实例化用例补 `name` 断言并新增首尾空白、空白兜底、超长用例；实现层**无需修改 `issues-event-handler.ts`**（唯一调用点已按快照传参，见 §8 F2/F9），Phase 1 完成后转 GREEN。若实现中发现调用点需要调整，仅允许保持快照传参语义的最小改动，并同步记录于计划。
- **Phase 3 独立 API 集成套件**：按 [[20270101-feat-github-issue-workflow-title-api-spec.md]] 落地薄 helper 与用例；核心套件不依赖真实 GitHub 凭据或 `GITHUB_WEBHOOK_SECRET`（通过真实本地 fake controller + 真实 GraphQL 建模板/配置 + 直写 `issue_workflow_triggers` 快照模拟异常/历史触发记录驱动真实 `IssuesTriggerRunner`），可选 webhook 组在 `GITHUB_WEBHOOK_SECRET` 缺失时显式 `skipIf` 标注。
- **Phase 4 文档**：本实现方案与独立 API spec 写入 `docs/engineering/plan/` 并随本分支/主 PR 提交；不修改上游 PRD/技术提案/领域模型正文（领域模型已同步且与实现一致）。
- **Phase 5 QA 收口**：按 §5 测试矩阵与 §3.5 命令执行；`tests/api` 与 `tests/e2e` **禁止并行跑在同一套服务上**；先跑新增 API 套件，再跑既有 API 回归，最后串行跑 E2E。
- **发布顺序（§7.1）**：仅发布 **agent-api**（其余服务与前端保持原版本）；无数据库迁移、无启动初始化任务、无新环境变量；无混合版本协议依赖（命名结果只写入既有 `WorkflowInstance.name` 字段并按既有读模型展示）。回滚仅需回滚 `agent-api` 镜像（详见 §7.2）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量改动；`零改动` = 审计确认无需改动并给出理由。测试文件与被测实现同目录同名 `*.test.ts` 一并更新；本文列出全部关键文件与覆盖点。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workflow.graphql` | 零改动（审计） | `WorkflowInstance.name: String!`（L360）含义与类型不变（1~64 字符串）；不新增/删除/修改字段、枚举、输入、操作与错误码；`instantiateWorkflow` / `renameWorkflowInstance` 等入参与校验不变；agent-web codegen 无漂移 | 提案 §3.1、§6 D5；PRD G4/G5 |
| `contracts/agent-controller-websocket.md`、`contracts/agent-session-websocket.md`、`contracts/observability.md`、`contracts/event-callback.openapi.yaml`、`contracts/**` | 零改动（审计） | 无 WS/SSE/Redis 事件或载荷变化；无新增日志字段/事件；GitHub Issues webhook 入站载荷校验（`issue.title` 非空且 ≤256）与 400 语义不变；无 OpenAPI/GraphQL 接口契约变更 | 提案 §3.2~§3.4、§7.3 |
| `servers/agent-api/src/graphql/schemas/**`、`servers/agent-api/src/graphql/resolvers/**` | 零改动（审计） | 读模型直接返回持久化 `WorkflowInstance.name`；无 schema/解析器改动；`graphql:codegen` 前端无漂移 | 提案 §3.1、§5.2 |

**契约影响声明**：零契约变更、零破坏性变更、零客户端升级要求；无 OpenAPI 端点/结构变化；无新增事件名或载荷字段。下游实现与测试仅验证既有字段 `WorkflowInstance.name` 的值符合新命名规则。

### 3.2 backend

#### 3.2.1 agent-api（唯一代码改动服务）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workflow/issues-prompts.ts` | 修改 | 仅更新 `buildTriggerInstanceName(repoFullName, issueNumber, issueTitle, maxLength = 64)` 与 JSDoc 注释，逻辑严格按提案 §5.1：① `title = issueTitle.trim()`；② 若 `title` 非空，返回 `title.length <= maxLength ? title : title.slice(0, maxLength)`；③ 若 `title` 为空字符串，`fallback = `${repoFullName}#${issueNumber}`.trim()`，返回 `fallback.length <= maxLength ? fallback : fallback.slice(0, maxLength)`。**不追加省略号、不 `trimEnd()`、不按字素/代理对重写截断、不新增异常抛出、不改变函数签名与默认 `maxLength = 64`**；`buildWorkflowUrl` / `buildIssueTriggerComment` / `buildIssueNodeInput` 逐字不变。更新注释说明新口径（`Issue 标题（trim 后，超长 64 截断，空标题兜底 repo#number）`） | 提案 §5.1、§6 D1~D4；PRD §3.2/§3.5；裁决 C1/C4 |
| `servers/agent-api/src/services/workflow/issues-prompts.test.ts` | 修改 | 保留既有工作流 URL/回评文案、首人类节点输入含 Issue 内容与缺省值测试逐字回归；替换旧「实例名截断到 64 字 + `startsWith('a/b#1 ')`」断言（L44-48）为新命名规则用例：① 正常标题（含中文/特殊符号/内部空白）原样返回；② 首尾空白 trim（含 `\t`/换行）、内部空白与符号保留；③ 去空白后长度 64 完整保留、65 截断为前 64、100 截断为前 64、无 `…`/`...` 追加；④ 自定义 `maxLength`（如 10）截断生效且默认仍为 64；⑤ 空字符串、纯空白标题兜底 `${repoFullName}#${issueNumber}`；⑥ 兜底超过 64 截断至 64；⑦ 多语言/emoji/特殊符号标题不抛错，截断结果与 JS `.slice(0, maxLength)` 一致（UTF-16 口径） | 提案 §9；PRD 功能点 1~3；裁决 C1/C2 |
| `servers/agent-api/src/services/workflow/issues-event-handler.runner.test.ts` | 修改 | 在既有 `PENDING_INSTANTIATE` 用例补 `instantiate` 入参 `name` 断言：① 既有 `triggerDoc()`（`issueTitle: '接入联动'`）用例补 `name: '接入联动'`（不再包含 `Deliay/z-agent-gear#42 ` 前缀）；② 新增首尾空白用例（如 `'  修复登录跳转  '` → `'修复登录跳转'`）；③ 新增空白标题兜底用例（`'   '` → `'Deliay/z-agent-gear#42'`）；④ 新增超长标题用例（>64 → 长度 64、等于 `issueTitle.trim().slice(0, 64)`、无仓库前缀/无省略号）。保持既有 `source:'CONFIGURED'`、`configuredWorkflowId`、`creationOrigin:'ISSUE_TRIGGER'`、不传 `isolationMode`、首 HUMAN 节点输入 `来源：GitHub Issue ...` 等断言不回归；不弱化既有断言 | 提案 §9；审核待确认 2；裁决 C2 |
| `servers/agent-api/src/services/workflow/issues-event-handler.ts` | 零改动（审计） | 唯一调用点 `createInstance`（L572-578）已按 `String(trigger.repoFullName)`、`Number(trigger.issueNumber ?? 0)`、`String(trigger.issueTitle ?? '')` 调用 `buildTriggerInstanceName` 并把返回值作为 `name` 传入 `workflowInstanceService.instantiate`；`handleIssuesEvent`（L161）在创建触发记录时保存 `event.title` 快照；`advanceHumanNode`（L678-695）以 `buildIssueNodeInput` 独立生成首个人类节点输入。编排层不重复实现 trim/截断/兜底 | 提案 §5.2、§6 D4；代码事实 F2 |
| `servers/agent-api/src/services/workflow/github-issues-webhook-payload.ts`、`routes/github-webhook.ts` | 零改动（审计） | `parseGithubIssuesEvent` 的 `requireString(issue.title, 'issue.title', 256)` 仍拒绝缺失/纯空白/超过 256 的标题并返回 400 `payload.invalid` detail `issue.title`；webhook 层不生成或截断实例名称；验签/幂等/响应语义不变 | 提案 §3.2；代码事实 F3 |
| `servers/agent-api/src/services/workflow/instance.ts`、`services/workflow/workflow-worktree.ts`、`models/workflow-instance.ts` | 零改动（审计） | `instantiate` 直接持久化传入的 `name`（无额外名称白名单/唯一性校验）；`WORKFLOW_NAME_MAX_LENGTH = 64` 与 `normalizeWorkflowName` 仅作用于改名入口；实例级 Worktree 由既有 slug 化（含中文/特殊字符兜底 `wf-<base36>`）+ 随机后缀去重；`rootName: input.name` 等下游自动消费新名称 | 提案 §5.2、§6 D5/D6；代码事实 F5 |
| `servers/agent-api/src/models/issue-workflow-trigger.ts` | 零改动（审计） | `issueTitle: String required` 快照与唯一索引 `uniq_issue_workflow_trigger` 不变；无新增字段/索引/迁移；正常 webhook 路径不会产生空白标题，空白兜底只面向异常/历史触发记录（见裁决 C5） | 提案 §4.1、§5.1；代码事实 F4 |
| `servers/agent-api/src/services/workflow/issues-event-handler.test.ts`、`issues-event-handler.flow.test.ts`、`issues-event-handler.local.test.ts`、`issues-prompts.ts` 的其余导出 | 零改动 / 回归 | 既有 `handleIssuesEvent`、触发记录创建、本地工作区准备用例不断言实例名；实现后保持全绿；`buildIssueNodeInput`/回评文案/URL 断言零回归 | 提案 §9；PRD G4 |
| `servers/agent-api/src/services/workflow/pr-check-run-sync.ts`、通知/待办/读模型、`graphql/resolvers/workflow.ts` | 零改动（审计） | 均读取 `WorkflowInstance.name` 展示/拼接摘要，无独立名称拼接逻辑；新名称自动生效 | 提案 §5.2 |
| `servers/agent-api/src/config/index.ts`、`servers/agent-api/src/migrations/**` | 零改动（审计） | 不新增环境变量/显式开关；不新增迁移脚本或 `runMigrations` 登记；`autoIndex=false` 无索引变更需迁移 | 提案 §4.1、§6；PRD §4.3 |

#### 3.2.2 admin-api（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/admin-api/**` | 零改动 | 不参与 GitHub Issue 触发工作流创建与命名链路；无管理员接口、集合字段、内部 REST 契约或模型镜像变更；不新增迁移与配置；既有 `build`/单测回归确认 |

#### 3.2.3 controller-api（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/controller-api/**` | 零改动 | 不感知 `WorkflowInstance.name` 生成逻辑；GitHub webhook 由 `agent-api` 直接受理；无可观测事件/载荷/路由变化；API 集成测试仅复用既有 fake controller Socket.IO 协议与 `git:worktree:add` 回执，不修改协议；既有 `pnpm test`/`build` 回归确认 |

#### 3.2.4 cloud-controller（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `servers/cloud-controller/**` | 零改动 | 仅负责云容器生命周期与 `/worker` 工作负载分发；Issue 触发命名在 `agent-api` 完成，云容器仅提供既有工作目录/控制器能力；无镜像/协议/路由/环境变量变更；既有测试回归确认 |

#### 3.2.5 agent-controller / agent-gear（零改动审计）

| 文件 / 项 | 改动 | 理由 |
|---|---|---|
| `packages/agent-controller/**` | 零改动 | 不参与工作流实例命名；仅沿用既有 `git:worktree:add` 命令与回执；`WorkflowInstance.name` 变化经既有 Worktree slug 传入，无需客户端适配；无依赖/版本/配置变化；既有测试回归确认 |

### 3.3 frontend

#### 3.3.1 agent-web（零改动审计）

| 文件 / 项 | 改动 | 内容 / 理由 |
|---|---|---|
| `apps/agent-web/src/components/sidebar/WorkflowsPanel.tsx`、`src/components/workflow/WorkflowInstanceCard.tsx`、`src/components/workflow/WorkflowTopBar.tsx`、`src/pages/WorkflowsIndexPage.tsx`、`src/pages/WorkflowInstancePage.tsx`、`src/pages/HomePage.tsx` | 零改动（审计） | 上述界面均直接渲染服务端返回的 `WorkflowInstance.name`（详情、列表、侧边栏、顶栏、首页聚合），已具备既有单行 `truncate`/溢出样式与纯文本转义；本次无新页面/按钮/字段/文案/交互；不修改组件或测试快照 |
| `apps/agent-web/src/graphql/**`（含 `generated/**`、`workflow.ts`、`home.ts`、`types.ts`）、`src/lib/apollo-cache.ts` | 零改动（审计） | GraphQL schema 与操作无变更，不运行/提交 codegen 产物变更；列表/详情/首页查询字段与缓存键不变；新名称按既有查询结果渲染 |
| `apps/agent-web` 测试与门禁 | 零新增用例，回归运行 | `pnpm run graphql:check`、`pnpm run build`、`pnpm run lint`、`pnpm run test:unit`、`pnpm run test:browser`（确认零漂移与既有工作流列表/侧边栏/顶栏布局回归）；遵循 `ui-ux-standards.md` 既有纯文本展示与单行溢出约束 |

#### 3.3.2 admin-web（零改动审计）

| 文件 / 项 | 改动 | 内容 / 理由 |
|---|---|---|
| `apps/admin-web/**` | 零改动（审计） | 不消费工作流实例名称或 Issue 触发链路；无相关页面/查询/GraphQL codegen；既有 `build`/`lint`/`test` 回归确认 |

### 3.4 infra

| 文件 / 资源 | 改动 | 内容 |
|---|---|---|
| `servers/agent-api/src/services/workflow/issues-prompts.ts` | 修改 | 同 §3.2.1（唯一运行时代码改动点；纯函数、无新增依赖/配置/后台任务） |
| `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md` | 零改动（审计已同步） | 上游提交 `9b58b524` 已在同分支同步 Issue 标签触发命名口径与 `WorkflowInstance.name` 字段说明；与本实现一致，无需二次修改；实现期间若发现代码事实与文档不一致则以代码为准回写修正 |
| `docs/engineering/plan/20270101-feat-github-issue-workflow-title.md`、`docs/engineering/plan/20270101-feat-github-issue-workflow-title-api-spec.md` | 新增 | 本实现方案与独立 API 集成测试 spec；随本分支/PR 提交 |
| `aspire/AgentGear.AppHost/**`、`aspire/manifest/**`、`deploy/**` | 零改动 | 无新服务/容器/端口/Volume/镜像参数/依赖；无新环境变量；无需 `aspire publish` |
| `packages/observability/**` 与 5 份运行时 `src/observability/**` | 零改动 | 不新增日志字段/事件/脱敏规则/指标通道；沿用既有 `issues-event-handler`/`workflow-instance` logger，禁止手改 vendor 副本 |
| `contracts/**`、`scripts/**`、各服务 `migrations/**` | 零改动 | 无契约文件、生成物脚本或迁移脚本变化；无 Redis key/频道/订阅变化 |

### 3.5 qa

| 文件 / 类别 | 改动 | 内容 |
|---|---|---|
| `docs/engineering/plan/20270101-feat-github-issue-workflow-title.md` | 新增（本文件） | 实现方案；随本分支/PR 提交 |
| `docs/engineering/plan/20270101-feat-github-issue-workflow-title-api-spec.md` | 新增 | 独立 API 集成测试 spec（范围/环境/数据准备/API-ITN1~8 + 可选 Webhook W1~W2 用例与断言/失败判定） |
| `tests/api/src/agent-api/workflow-issue-trigger-name-support.ts` | 新增 | 本套件薄夹具/helper：复用 `workflow-resource-scope-support.ts`（`createUser/createWorkspace/registerFakeController/gql/gqlRaw/gqlError/waitFor/getDb/oid/readWorkflowDoc/queryWorkflowInstance/listWorkflowInstances/homeWorkflowInstances/instantiateWorkflow/workflowInstantiateInput/deleteWorkflowInstance/renameWorkflowInstance/createTeamWorkspaceFixture/addTeamMember` 等）与 `workflow-retry-restart-race-support.ts`（`cleanupRaceFixtures` 等）；新增 `setupIssueTriggerWorkflow`（GraphQL 建单 HUMAN 节点模板 + `configureWorkflow`，`preferredIsolationMode:'SHARED'`）、`seedIssueTrigger`（直写 `cloud_host_issues_linkages` 与 `issue_workflow_triggers` 快照，支持空白/空标题异常夹具）、`waitTriggerCompleted`、`readTriggerDoc`、`cleanupIssueTriggerFixtures`（先删触发记录避免 runner 继续扫描，再清理实例/模板/配置/联动/fake/控制器/工作区）；不新增第二套协议 mock |
| `tests/api/src/agent-api/workflow-issue-trigger-name.test.ts` | 新增 | 按独立 API spec 落地 `API-ITN1~8` 与可选 `API-ITN-W1~W2`；不得以修改既有用例替代；核心组依赖 `API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI` 显式失败或按 spec 跳过 |
| `servers/agent-api/src/services/workflow/issues-prompts.test.ts`、`issues-event-handler.runner.test.ts` | 修改 | 见 §3.2.1；运行 `pnpm --dir servers/agent-api test` 全量（含 `no-console` 守卫与既有 workflow 全部测试） |
| 既有 API 回归 | 运行（串行） | `github-issues-webhook.test.ts`、`cloud-host-issues-linkage.test.ts`、`workflow.test.ts`、`workflow-session-behavior.test.ts`、`workflow-resource-scope.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts` 等全量回归；确认触发幂等/回评/工作目录/隔离模式/输入上下文/其他入口零回归 |
| 前端回归 | 运行 | `apps/agent-web`：`graphql:check` + `build` + `lint` + `test:unit` + `test:browser`；`apps/admin-web`：`build` + `lint` + `test`（零改动确认） |
| 既有 E2E 回归 | 运行（与 API 串行，不并行） | `tests/e2e` 既有 Issue 联动（`cloud-host-issues-linkage.spec.ts` 含 E2E-LCP5 本地触发）与工作流黄金路径回归；本需求无 UI 变化，不新增 E2E 黄金路径 |

### 3.6 命令参考

```bash
# agent-api 单测、构建与 lint（含新增/更新测试与 no-console 守卫）
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# 重点单测（快速循环）
pnpm --dir servers/agent-api test src/services/workflow/issues-prompts.test.ts src/services/workflow/issues-event-handler.runner.test.ts

# 前端零改动回归
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run lint
pnpm --dir apps/admin-web test

# API 集成测试（仅 Aspire 编排；禁止 docker 命令；tests/api 与 tests/e2e 不得并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:<agent-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
pnpm --dir tests/api test src/agent-api/workflow-issue-trigger-name.test.ts

# 既有 API 全量回归（串行）
pnpm --dir tests/api test

# 既有 E2E 回归（与 API 串行执行）
pnpm --dir tests/e2e test
```

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构（垂直切片）

1. **命名纯函数切片（RED → GREEN → 重构）**：先在 `issues-prompts.test.ts` 将旧断言改为新规则期望并加入首尾空白、内部空白保留、64/65/100 截断、无省略号、自定义 `maxLength`、空字符串/纯空白兜底、兜底超长截断、emoji/多语言不抛错用例（RED：旧实现输出 `a/b#1 ...` 前缀且空白标题输出 `repo#num ` 尾部空格）；最小实现 `issues-prompts.ts` 的 trim → 空标题兜底 → `slice` 截断（GREEN）；确认 `buildIssueNodeInput`/回评/URL 旧断言全绿后重构注释与局部变量命名，不引入额外分支或 I/O。
2. **触发 runner 链路切片（RED → GREEN）**：在 `issues-event-handler.runner.test.ts` 为 `PENDING_INSTANTIATE` 现有用例补 `name: '接入联动'` 断言，并新增首尾空白 trim、空白标题兜底、超长截断用例；在旧实现下这些断言为 RED（旧实现前缀格式）；Phase 1 修复后无需改 `issues-event-handler.ts` 即 GREEN；同时验证既有 `source:'CONFIGURED'`/`creationOrigin:'ISSUE_TRIGGER'`/首 HUMAN 节点输入与回评断言不回归。
3. **API 集成切片（spec 先行）**：按 [[20270101-feat-github-issue-workflow-title-api-spec.md]] 在 `tests/api/src/agent-api/workflow-issue-trigger-name.test.ts` 与 support 落 `API-ITN1~8`（可选 `W1~W2`）；可在实现提交前先以旧代码运行确认名称断言 RED（只读取证，不改服务），实现后转 GREEN；禁止放宽断言或用既有用例替代。
4. **文档/QA 收口**：实现完成后核对契约/DB/领域模型零漂移、无 `AGENTS.md` 细目追加、PR 描述列出受影响领域模型文档；按 §5 串行跑完整门禁与回归。

### 4.2 DDD 落点（限界上下文与聚合边界）

| 限界上下文 / 边界 | 本次落点 | DDD 约束 |
|---|---|---|
| `60-工作流`（WorkflowInstance / IssueWorkflowTrigger / 工作流应用服务） | `buildTriggerInstanceName` 继续作为 Issue 触发命名规则的唯一事实源（纯函数、无 I/O、无状态）；`IssuesTriggerRunner.createInstance` 是应用层编排，读取 `IssueWorkflowTrigger` 快照并传入 `WorkflowInstanceService.instantiate`；`WorkflowInstance.name` 仍为 1~64 必填字段 | 命名规则不进入聚合状态机、不新增实体/值对象/领域事件；`IssueWorkflowTrigger` 快照是名称与首节点输入的唯一来源，触发后 Issue 编辑不回写；不新增 `WorkflowInstance.name` 唯一性约束（实例以 ID 区分，同名 Issue 允许并存）；历史实例不迁移/不重命名 |
| `A0-GitHub集成`（Issue 事件受理 / webhook 校验） | webhook 入口继续只做验签、载荷归一化与 `issue.title` 非空 ≤256 校验，不承载实例命名逻辑；`issueTitle` 原样存入触发快照 | 不扩大外部输入契约；空白标题兜底只面向异常/历史触发记录，不改变 webhook 400 语义；不修改 GitHub 集成上下文领域模型 |
| `20-工作区` / 多租户与资源进程域 | `IssuesTriggerRunner` 既有 `resolveWorkspace` 还原目标租户工作区；`instantiate` 既有 `creationOrigin=ISSUE_TRIGGER` 隔离模式解析与 `ResourceScope.rootName = input.name` 自动消费新名称；Worktree slug 既有兜底 + 随机后缀继续保证路径/分支安全唯一 | 不新增权限/租户边界或写入口；不改变 `resourceWorkspaceId`/`tenantId` 归属；不新增/修改集合字段、索引、缓存键或事件；不跨租户操作 |
| `30-控制器` / `50-会话与交互` / `D0-渠道集成` / 前端边界 | 控制器与前端只消费既有字段与既有事件；通知/待办/PR 检查项摘要、侧边栏/列表/详情顶栏沿用既有读模型与纯文本/单行溢出展示；无契约与协议变更 | 零跨上下文协议变更；`WorkflowInstance.name` 作为展示数据自动生效；不新增 UI 组件/状态机/交互类型；领域模型无需新增事实（上游已同步 `60-工作流` 两篇，其余上下文无影响） |

## 5. 测试矩阵

> 分层遵循 `frontend-testing-architecture.md` 与 `z-test` 决策矩阵：L1 静态契约（前端零改动，仅 `graphql:check` + `build` 无漂移确认）、L2 前端 unit/browser（既有回归，无新增）、L3 后端 API 集成（独立 spec `20270101-feat-github-issue-workflow-title-api-spec.md`，落地 `tests/api/src/agent-api/workflow-issue-trigger-name.test.ts`）、L4 精简 E2E（仅既有回归，不新增）。

| 层级 | 被测面 | 关键用例 / 覆盖点 | 落点文件 | 执行命令 |
|---|---|---|---|---|
| agent-api unit | 命名纯函数规则 | 正常标题/中文与特殊符号/内部空白原样；首尾空白 trim；64 完整/65 与 100 截断为前 64 且无省略号；自定义 `maxLength` 与默认 64；空字符串/纯空白兜底 `${repo}#${number}`；兜底超长截断；emoji/多语言不抛错且与 JS `.slice` 一致 | `servers/agent-api/src/services/workflow/issues-prompts.test.ts` | `pnpm --dir servers/agent-api test src/services/workflow/issues-prompts.test.ts` |
| agent-api unit | 触发 runner 实例化入参 | `instantiate` 入参 `name` 为 Issue 标题口径（既有 `'接入联动'`、首尾空白 trim、空白标题兜底、超长 64 截断）；保留 `source:'CONFIGURED'`/`configuredWorkflowId`/`creationOrigin:'ISSUE_TRIGGER'`、不传 `isolationMode`；首 HUMAN 节点输入含 Issue 来源与标题、回评链接断言零回归 | `servers/agent-api/src/services/workflow/issues-event-handler.runner.test.ts` | `pnpm --dir servers/agent-api test src/services/workflow/issues-event-handler.runner.test.ts` |
| agent-api unit 回归 | Issue 触发其余链路与守卫 | `issues-prompts.test.ts` 的 URL/回评文案/`buildIssueNodeInput` 逐字回归；`issues-event-handler.test.ts`、`.flow.test.ts`、`.local.test.ts`、webhook payload 测试、`instance.test.ts`、`no-console` 守卫全绿；`pnpm run build`/`lint` 通过 | `servers/agent-api/src/services/workflow/*.test.ts`、`src/observability/no-console.test.ts` | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api run lint` |
| 契约/领域 | 零漂移与文档合规 | `contracts/**` 无结构变更；`WorkflowInstance.name` 字段含义不变；领域模型 `60-工作流/00`、`01` 已同步且与代码一致；无 `AGENTS.md` 功能细目追加；无迁移/环境变量/日志字段新增 | `contracts/**`、`docs/knowledges/domain/60-工作流/**`、`docs/engineering/plan/20270101-feat-github-issue-workflow-title*.md` | 人工/PR 评审 + `git diff --stat` |
| L3 API 集成 | Issue 触发实例名称全链路与回归 | 独立 spec `API-ITN1~8`：正常标题与首节点输入/读模型；首尾空白与多语言/符号保留；64/65/超长边界无省略号；空白/空标题兜底（含兜底超长与输入保留）；同名不同 Issue 并存；触发快照不可变与幂等唯一索引；手动/历史实例/重命名不回写触发记录；团队租户工作区与跨租户隔离；可选 `API-ITN-W1~W2`（需 `GITHUB_WEBHOOK_SECRET`）：webhook 快照/幂等/名称、空白与超长标题 400 契约不变 | `tests/api/src/agent-api/workflow-issue-trigger-name.test.ts` + `workflow-issue-trigger-name-support.ts` | `pnpm --dir tests/api test src/agent-api/workflow-issue-trigger-name.test.ts`（Aspire 环境，串行） |
| L3 API 回归 | 既有 Issue 与工作流套件 | `github-issues-webhook.test.ts`、`cloud-host-issues-linkage.test.ts`、`workflow.test.ts`、`workflow-session-behavior.test.ts`、`workflow-resource-scope.test.ts`、`workflow-config-edit-isolation-preference.test.ts`、`multi-tenant.test.ts`、`schema-index-invariants.test.ts` 等全量通过；确认触发幂等/回评/工作目录准备/隔离模式/输入上下文/其他入口零回归 | `tests/api/src/agent-api/**`、`tests/api/src/controller-api/**` | `pnpm --dir tests/api test`（串行；禁止与 E2E 并行） |
| 前端回归（L1/L2） | 零改动确认 | `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 通过（工作流列表/侧边栏/详情顶栏单行截断与纯文本展示回归）；`admin-web` `build`/`lint`/`test` 通过 | `apps/agent-web`、`apps/admin-web` | 见 §3.6 |
| L4 E2E 回归 | 既有黄金路径 | `cloud-host-issues-linkage.spec.ts`（含 E2E-LCP5 本地 Issue 触发）与既有工作流 E2E 串行通过；不新增 E2E 用例 | `tests/e2e/src/**` 既有 spec | `pnpm --dir tests/e2e test`（与 API 串行，不并行） |

**回归底线**：既有 `issues-prompts.test.ts` 中 URL/回评文案/`buildIssueNodeInput` 断言逐字保持；`issues-event-handler.runner.test.ts` 中工作区准备、幂等不重复实例化、首 HUMAN 自动完成输入、回评、`creationOrigin`/隔离模式断言不弱化；`workflow.test.ts` 的实例改名（现有 trim 1~64 与 `invalid workflow name` 断言）与手动/模板/自动化实例化回归通过；`schema-index-invariants.test.ts` 与既有 Issue/工作流/多租户 API 套件全绿；前端与 E2E 既有断言全绿。

## 6. 数据模型与迁移执行顺序

### 6.1 持久化模型：无变更

| 集合 / 资源 | 本次变动 | 说明 |
|---|---|---|
| `issue_workflow_triggers` | 零改动 | `issueTitle` 仍为必填字符串快照（webhook 入口校验非空且 ≤256）；`repoFullName`/`issueNumber` 仅在空白标题兜底时作为命名输入；不新增/修改字段、默认值、校验器或索引；`uniq_issue_workflow_trigger` 幂等唯一索引不变 |
| `workflowinstances` | 零改动 | `name` 仍为必填 1~64 字符串，写入按提案 §5.1 生成的新名称；不新增字段/校验器/唯一索引；Worktree 路径/分支与 `ResourceScope.rootName` 沿用既有派生字段；历史实例名称不回填、不重命名 |
| `workflowtemplates`、`configuredworkflows`、`cloud_host_issues_linkages` | 零改动 | 与命名规则无关；无字段/索引/校验变更 |
| 迁移脚本（`servers/agent-api/src/migrations/**`） | 零改动 | 不新增迁移、不修改 `runMigrations`/`startup-migrations` 登记；生产 `autoIndex=false` 无需新增索引迁移；无数据回填脚本 |
| Redis keys / 频道 / 订阅 / 队列 | 零改动 | 不新增缓存键、TTL、Pub/Sub 频道或订阅；复用既有触发 runner 扫描与 Worktree 命令 |
| 进程内状态 / 前端缓存 | 零改动 | 命名规则为无状态纯函数；Apollo Client 既有 `WorkflowInstance:<id>` 与列表/首页查询缓存按既有结果渲染新名称，不新增缓存键或失效逻辑 |
| 管理领域模型文档 | 无新增（已上游同步） | `docs/knowledges/domain/60-工作流/00-上下文概览.md` 与 `01-聚合与实体.md` 已在同分支提交 `9b58b524` 同步；本计划不修改其他领域模型文件 |

### 6.2 数据不变量

1. **命名确定性**：相同输入 `(repoFullName, issueNumber, issueTitle)` 始终产生相同结果；仅依赖触发记录快照，不读取 GitHub 实时标题。
2. **非空且 ≤64**：正常标题 `title.trim()` 非空；空标题兜底 `${repoFullName}#${issueNumber}`（触发记录字段必填保护正常记录）；输出始终 `<= maxLength`（默认 64），满足既有 `WorkflowInstance.name` 1~64 约束。
3. **快照不可变**：触发后 Issue 标题编辑不改写已创建实例的 `name` 与首节点输入；人工重命名只改实例 `name`，不回写 `issue_workflow_triggers` 或首节点输入。
4. **无唯一性约束**：不新增 `WorkflowInstance.name` 唯一索引或应用层重名校验，不同 Issue 使用相同标题可并存；触发幂等仍由 `issue_workflow_triggers` 唯一索引承担。
5. **历史数据只读**：历史实例名称保持原样，不做批量迁移/重命名/回填；其他创建入口名称规则不变。

### 6.3 迁移与启动执行顺序

```mermaid
flowchart LR
    A["1. 基线确认：PRD/提案/领域模型已同分支同步<br/>无 schema/字段/索引/迁移变更"] --> B["2. agent-api 构建与单测门禁<br/>命名纯函数 + runner 断言转绿"]
    B --> C["3. 部署 agent-api（唯一发布服务）<br/>无迁移日志、无新环境变量/启动任务"]
    C --> D["4. 运行期：新 Issue 触发按新规则命名<br/>历史实例/其他入口保持不变"]
    D --> E["5. 回滚：仅回滚 agent-api 镜像<br/>无数据回滚、无 schema 回退"]
```

1. **无迁移**：不新增迁移文件、不修改迁移登记与启动顺序；`issue_workflow_triggers`、`workflowinstances` 字段与索引保持现状；无需备份/回填脚本（仅按常规发布流程确认既有数据库可用与镜像回滚版本可用）。
2. **启动顺序**：`agent-api` 启动无新增校验/初始化任务；无新增环境变量（无需调参）；`admin-api` / `controller-api` / `cloud-controller` / 前端保持原版本，无协同发布顺序要求。
3. **运行期**：既有触发记录扫描任务（1s 轮询）对仍在 `PENDING_WORKSPACE`/`PENDING_INSTANTIATE`/`PENDING_HUMAN_NODE` 的历史触发记录，在升级后首次推进实例化时将使用新命名规则生成 `name`（因尚未创建实例，属于新创建实例而非对已存在实例重命名）；已创建实例（含 `workflowinstances` 存量行）名称不变。这是预期行为，无需数据迁移。
4. **回滚**：无数据库/索引/缓存/契约回滚脚本；回滚 `agent-api` 镜像后新触发恢复旧前缀规则；升级期间已创建实例保留其已写入的 `name`（不回填、不重命名）。

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**
   - 合并前门禁：`servers/agent-api` `pnpm test` + `pnpm run build` + `pnpm run lint` 全绿（含更新后的 `issues-prompts.test.ts`、`issues-event-handler.runner.test.ts`、既有 workflow 单测与 `no-console` 守卫）；`apps/agent-web` `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 与 `apps/admin-web` `build` + `lint` + `test` 通过（零改动确认）；`tests/api` 新增 `workflow-issue-trigger-name.test.ts`（`API-ITN1~8` + 可选 `W1~W2`）与全部既有回归串行通过；`tests/e2e` 既有 Issue 联动与工作流黄金路径串行通过（**API 与 E2E 禁止并行同一套服务**）。
   - 文档门禁：本实现方案与独立 API spec 已随分支提交；领域模型 `60-工作流/00-上下文概览.md`、`01-聚合与实体.md` 与实现一致；无 `AGENTS.md` 功能细目追加；无 `contracts/**`、迁移/索引、依赖与环境变量变更。
   - 环境确认：既有 `MONGODB_URI`、`REDIS_URL`、`INTERNAL_API_TOKEN`、`FRONTEND_URL`、`GITHUB_WEBHOOK_SECRET` 等正常；无新增数据库迁移/集合/索引/端口/频道/依赖；`git diff --stat` 仅包含 `issues-prompts.ts`、两个单测、两个新 API 测试文件与两份计划文档（以及上游已提交的 PRD/提案/领域模型文档）。
2. **发布 `agent-api`**
   - 按既有 `agent-api` 镜像构建/部署流程发布；确认启动日志无迁移条目、无新增配置错误、`no-console`/观测无漂移。
   - 验证 GraphQL schema 与操作与前版本一致（`WorkflowInstance.name` 类型与纯文本/单行截断展示逻辑不变），前端无需发布。
3. **发布后验证（低成本，测试/试点环境）**
   - 在测试仓库配置一条 GitHub Issue 标签联动（本地或云容器测试控制器）并给 Issue 打触发标签：确认新建工作流实例名称为 Issue 标题去除首尾空白后的文本，不再出现 `owner/repo#序号` 前缀；工作流列表、侧边栏、详情顶栏、待办/通知展示同一名称。
   - 用超过 64 字符的标题触发：确认实例名称长度为 64、内容为标题去空白后的前 64 字符、无省略号、实例正常创建并推进；首个人类节点输入仍包含来源、标题、链接、提交人、正文（完整原始标题）。
   - 模拟异常/历史空白标题触发记录（测试环境直接构造/复用既有测试夹具，或通过现有集成测试）：确认实例名称回退为 `owner/repo#序号`（超长截断至 64）且创建成功；确认同一 Issue 重复打标签仍幂等（`ALREADY_TRIGGERED`，不重复创建）；不同 Issue 同名标题可并存。
   - 确认升级前历史实例名称保持不变、手动实例化/模板/自动化等其他入口名称规则不变；`renameWorkflowInstance` 只改当前实例且不回写触发记录/首节点输入。
4. **验收与归档**
   - 串行执行 `tests/api` 新增套件 + 既有回归与 `tests/e2e` 回归，确认 PRD 成功标准逐条满足；记录验收结果（不修改已评审 PRD/提案正文）；如需领域模型微调以代码事实回写并随 PR 提交。

### 7.2 回滚方案

| 场景 | 回滚动作 | 影响与注意事项 |
|---|---|---|
| 发布后发现新命名不符合预期（如截断/兜底行为需调整） | 将 `agent-api` 镜像回滚到上一版本 | 回滚后新触发恢复旧 `${repoFullName}#${issueNumber} ${issueTitle}` 规则；无 DB/契约/缓存回滚；升级期间已创建实例保留各自已写入的 `name`（不重命名/不回填，符合历史数据口径）；无需重启其它服务或前端 |
| 出现异常标题导致触发失败或实例化异常（观测到触发记录 `FAILED` 异常增长） | 回滚 `agent-api` 镜像；必要时先排查日志中触发失败原因（`failureReason`） | 纯函数不抛错且输出 ≤64 非空，正常路径不应引入新失败；回滚仅恢复旧命名逻辑，无数据损坏/无迁移需要回退；已存在实例名称不回写 |
| 误操作/需完全恢复旧命名展示 | 回滚 `agent-api` 镜像即可；如确需对个别新实例改名，使用既有 `renameWorkflowInstance`（人工操作，不批量执行） | 无数据迁移；不对历史或新建实例做批量重命名/回填；前端与其它服务保持原版本无需联动回滚 |
| 测试/发布过程中发现仅前端展示问题（如名称过长溢出） | 本次无前端改动；确认既有单行截断样式，必要时仅处理前端既有样式问题并单独发布 | 后端无需回滚；不改变 64 字符上限与既有 UI/UX 规范 |

### 7.3 监控告警

- **无新增日志事件、日志字段、指标、span 或告警规则**（遵循提案 §7.3 与 `contracts/observability.md`）；沿用既有 `issues-event-handler`（组件名 `issues-event-handler`）与 `workflow-instance` 日志字段与级别，既有日志中的实例名称字段自然反映新名称，不新增完整 Issue 标题的额外写入。
- **建议观察（复用既有日志/触发记录与工作流看板，不新增告警配置）**：
  - `issue_workflow_triggers` 处于 `FAILED` 的记录是否异常增长，重点查看 `failureReason` 是否出现非既有原因（预期无新增失败原因；正常标题/兜底路径均不抛错且名称 ≤64）；
  - 通过既有 Issue 联动日志 `issues-event-handler` 观察 `advance-failed`/`create-trigger-failed` 是否异常增长（与本次命名改动无关，用于回归确认触发链路稳定）；
  - 既有工作流实例读模型/列表正常展示新名称；若出现空名称或超长名称（>64）告警类问题，检查是否存在异常触发记录字段缺失（`repoFullName`/`issueNumber` 正常受必填保护）；
  - 发布后对比测试环境触发实例名称：正常标题应无 `#序号` 前缀，超长标题长度应为 64，空白标题异常记录应回退为 `repo#number`；这些为只读验证，不新增埋点。
- **排障面**：`issue_workflow_triggers`（`issueTitle`/`repoFullName`/`issueNumber`/`status`/`failureReason`/`workflowInstanceId`）、`workflowinstances`（`name` 与首 HUMAN 节点黑板产物）、GraphQL `workflowInstance` / `workflowInstances` / `homeOverview.workflowInstances` 名称字段；不打印凭据/Token/完整正文。

### 7.4 环境变量清单

| 变量 | 默认值 / 变更 | 作用域 | 说明 |
|---|---|---|---|
| 新增变量 | 无 | — | 本次不新增任何环境变量、特性开关或配置项 |
| `MONGODB_URI` | 既有，不变 | `agent-api` / 其它服务 | 无 schema/索引/迁移变更；无需调整连接配置 |
| `REDIS_URL` | 既有，不变 | `agent-api` / `controller-api` 等 | 无新增 Redis key/频道/订阅/队列 |
| `FRONTEND_URL` | 既有，不变 | `agent-api` | 仅用于既有 Issue 回评链接 `buildWorkflowUrl`，格式不变 |
| `GITHUB_WEBHOOK_SECRET` | 既有，不变 | `agent-api` | GitHub Issues webhook 验签不变；缺失时保持既有拒绝行为；测试可选用于 Webhook 组用例 |
| `INTERNAL_API_TOKEN` | 既有，不变 | `agent-api` / 测试 | 既有内部开户与测试夹具使用；不新增用途 |
| `ISSUES_TRIGGER_HUMAN_NODE_TIMEOUT_MS` | 既有，不变（默认 `86400000`） | `agent-api` | 首个人类节点自动完成等待上限，与命名规则无关，保持默认/既有配置 |

> 上线确认：无新增环境变量、无 Secret/端口/频道/依赖/数据库迁移；`aspire/**`、`deploy/**` 无需修改；按需仅在测试/试点环境验证既有变量配置正确。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以当前主分支代码为准）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `servers/agent-api/src/services/workflow/issues-prompts.ts`（L46-55）：当前注释「实例名截断（`owner/repo#12 标题`），默认 64 字」，`buildTriggerInstanceName` 当前实现为 `const raw = `${repoFullName}#${issueNumber} ${issueTitle}`.trim(); return raw.length <= maxLength ? raw : raw.slice(0, maxLength);`；同文件 `buildWorkflowUrl`、`buildIssueTriggerComment`、`buildIssueNodeInput`（L4-44）为独立函数 | 按提案 §5.1 仅重构 `buildTriggerInstanceName` 与注释；其余函数逐字保留；`buildIssueNodeInput` 仍输出来源/标题/链接/提交人/正文，首节点输入零回归 |
| F2 | `servers/agent-api/src/services/workflow/issues-event-handler.ts`：`handleIssuesEventInner` 创建触发记录时保存 `issueTitle: event.title`（L161，原样快照）；`IssuesTriggerRunner.createInstance`（L572-578）是 `buildTriggerInstanceName` 唯一调用方，按 `String(trigger.repoFullName)`、`Number(trigger.issueNumber ?? 0)`、`String(trigger.issueTitle ?? '')` 生成 `name` 传入 `workflowInstanceService.instantiate`；`advanceHumanNode`/`completeHuman`（约 L674-695）以 `buildIssueNodeInput` 独立生成首 HUMAN 输入；`ensureComment` 使用 `buildIssueTriggerComment` | 调用方已满足快照语义与单一事实源，`issues-event-handler.ts` 无需修改；仅补强 `issues-event-handler.runner.test.ts` 对 `instance.name` 的断言（审核待确认 2） |
| F3 | `servers/agent-api/src/services/workflow/github-issues-webhook-payload.ts`：`parseGithubIssuesEvent` 用 `requireString(issue.title, 'issue.title', 256)` 校验缺失/空白/超长标题并抛 `GithubWebhookPayloadError('issue.title')`；`routes/github-webhook.ts` 捕获后返回 HTTP 400 `{ error: 'payload.invalid', detail: 'issue.title' }`；webhook 层不生成名称 | 正常 webhook 载荷不会产生空/纯空白标题触发记录；PRD 空白标题兜底仅面向异常/历史数据（单测与 API 集成夹具用直写触发记录模拟）；webhook 校验保持不变，无需修改 |
| F4 | `servers/agent-api/src/models/issue-workflow-trigger.ts`：`issueTitle: { type: String, required: true }`；`repoFullName`/`issueNumber`/`issueId`/`labelName` 必填；唯一索引 `uniq_issue_workflow_trigger {controllerId,repoFullName,labelName,issueId,linkageId}`；集合 `issue_workflow_triggers` | 无 schema/索引变更；API 集成测试为模拟空标题/历史异常记录使用 Mongo 原生 `insertOne` 写入空白/空字符串 `issueTitle`（绕过 Mongoose 校验与 webhook 校验），真实 runner 读取 `.lean()` 后走兜底逻辑，符合异常数据前提 |
| F5 | `servers/agent-api/src/services/workflow/instance.ts`：`instantiate`（L252-480）直接将 `name: input.name` 写入 `WorkflowInstance`，未做名称 trim/长度/唯一性校验；`WORKFLOW_NAME_MAX_LENGTH = 64` 与 `normalizeWorkflowName`（L62-79）仅用于改名入口；`resolveRootForCreation` 使用 `rootName: input.name`（L435）；`workflow-worktree.ts` 的 `createWorkflowWorktree` 对 `workflowName` 做既有 slug 化（`toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g,'-')...slice(0,50) || wf-<base36>`）并追加 `generateWorktreeSuffix()` 随机后缀；`github-issues-webhook-payload` 标题上限 256；`instances` 名称长度上限 64 无数据库校验器 | 命名规则只需在 `buildTriggerInstanceName` 保证输出 1~64 非空；无需修改 `instance.ts`/`workflow-worktree.ts`；下游 slug/随机后缀/rootName/读模型自动消费新名称 |
| F6 | 测试现状核对：`servers/agent-api/src/services/workflow/issues-prompts.test.ts` L44-48 存在旧前缀断言 `expect(name.startsWith('a/b#1 ')).toBe(true)`；`issues-event-handler.runner.test.ts` 的 `PENDING_INSTANTIATE` 用例仅断言 `source/controllerId/workspaceId/configuredWorkflowId/creationOrigin`，未断言 `instantiate` 的 `name`；`issues-event-handler.test.ts`、`.flow.test.ts`、`.local.test.ts` 不断言实例名；`tests/api/**` 与 `tests/e2e/**` 经检索无旧名称格式（`${repo}#${number} `）断言残留（`tests/e2e/src/cloud-host-issues-linkage.spec.ts` E2E-LCP5 仅断言触发记录工作区/状态/无 setup operation，不启用 Git 默认分支，可能因非 Git 工作区 FAILED）；`tests/api/src/agent-api/github-issues-webhook.test.ts` 依赖 `GITHUB_WEBHOOK_SECRET`/`GITHUB_TEST_REPO`/`LINKAGE_LABEL` 等环境且多数组跳过；`tests/api/src/agent-api/cloud-host-issues-linkage.test.ts` 本地部分仅覆盖校验与唯一性；`tests/api/src/agent-api/workflow.test.ts` 已有实例改名 trim 1~64 与 `invalid workflow name` 回归 | 必须更新 `issues-prompts.test.ts` 旧断言并补新规则用例；必须为 `runner.test.ts` 补 `name` 断言（正常/空白/超长）；`tests/api` 新增独立套件使用真实本地 fake controller + 已设置 `defaultBranch` 的 GraphQL 工作区 + 单 HUMAN 节点已配置工作流 + 直写触发记录（含 linkage/controllerWorkspaceId）保证稳定实例化，不依赖真实 GitHub 凭据；`GITHUB_WEBHOOK_SECRET` 仅用于可选 Webhook 组显式 `skipIf`；E2E 保持既有回归不新增用例 |
| F7 | 前端消费核对：`apps/agent-web/src/components/sidebar/WorkflowsPanel.tsx`、`components/workflow/WorkflowInstanceCard.tsx`、`components/workflow/WorkflowTopBar.tsx`、`pages/WorkflowsIndexPage.tsx`、`pages/WorkflowInstancePage.tsx`、`pages/HomePage.tsx` 均直接渲染 GraphQL 返回的 `WorkflowInstance.name`；`contracts/workflow.graphql` L360 `name: String!`；`pr-check-run-sync.ts` 使用 `instance.name` 拼摘要（L152/L244/L261）；无前端名称拼接逻辑 | 前端与 PR 检查项摘要零改动；仅需 L1 `graphql:check`/`build` 与 L2 既有回归确认零漂移与既有单行截断样式正常 |
| F8 | 领域模型核对：同分支提交 `9b58b524` 已修改 `docs/knowledges/domain/60-工作流/00-上下文概览.md` L203 新增「实例名称取触发时 Issue 标题快照 `issueTitle.trim()`（不再拼接仓库名与 Issue 序号前缀；超过 64 字符按前 64 字符截断，不追加省略号；标题空白时兜底为 `${repoFullName}#${issueNumber}` 后同样截断至 64 字符）；首个人类节点输入仍保留来源、标题、链接、提交人与正文（Issue #947 方案）」；`docs/knowledges/domain/60-工作流/01-聚合与实体.md` L60 更新 `WorkflowInstance.name` 说明；`A0-GitHub集成/**` 仅记录 `IssueWorkflowTrigger` 字段快照，无实例命名口径 | 领域模型与提案/PRD/计划口径一致，本次无需新增修改；实现期间若发现代码事实与文档不一致，以代码为准回写修正；不修改 `AGENTS.md` |
| F9 | 其它服务/依赖核对：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 无 Issue 触发命名逻辑；`packages/observability` 与运行时副本无变更需求；`servers/agent-api/src/config/index.ts` 无新增配置需求；`servers/agent-api/src/migrations` 最新条目至 053，无与命名相关迁移；`tests/api/src/agent-api/workflow-resource-scope-support.ts` 提供 `registerFakeController`（`git:worktree:add`/`acp:check`/`git:check` 处理）、`createWorkspace(...,{git:true})`（GraphQL `setWorkspaceDefaultBranch`）、`createTeamWorkspaceFixture`、`createUser`/`gql`/`waitFor`/`getDb`/`cleanupFixtures` 等，`workflow-retry-restart-race-support.ts` 提供 `cleanupRaceFixtures` | 其它服务/包零改动；API 集成套件复用既有 support，仅新增本需求最薄 helper（建模板/配置、写触发记录、等待完成、清理触发记录/模板/配置/联动），不新增协议 mock |

### 8.2 计划期裁决（含上游审核待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| C1 | **超长截断边界行为确认（审核待确认 1）**：去除首尾空白后超长标题在第 64 个 UTF-16 码元处为空格或 Emoji 代理对高半部时，`slice(0, 64)` 可能产生尾随空格或拆断代理对 | **严格按提案 §5.1 / D2 实现**：`title.length <= maxLength ? title : title.slice(0, maxLength)`，**不增加 `trimEnd()`、不实现字素/代理对安全截断、不追加省略号**；单位自始为 JS UTF-16 码元，与既有实现及平台改名 64 字符口径一致。单元测试锁定精确 `.length`/`.slice` 行为（含 emoji/多语言不抛错），API 集成用例的超长断言使用 BMP 字符（中文/ASCII）避免依赖持久化对孤立代理对的编码细节；若后续产品要求消除尾随空格，另立需求统一命名系统处理 | PRD §3.2/§3.5 明确「沿用既有截断口径」；提案 D2 明确不引入额外截断/字素复杂度；保持改动面最小与兼容性 |
| C2 | **下游测试覆盖补强（审核待确认 2）**：`issues-prompts.test.ts` 存在旧前缀断言；`issues-event-handler.runner.test.ts` 未断言传入 `instantiate` 的 `name`；需确认 `tests/api`/`tests/e2e` 无旧名称格式残留 | **全部采纳**：① 重写 `issues-prompts.test.ts` 旧断言并补全命名规则用例；② 在 `issues-event-handler.runner.test.ts` 既有实例化用例补 `name: '接入联动'` 断言，并新增首尾空白 trim、空白标题兜底、超长 64 截断断言（验证 `instantiate` 入参 `name` 与 `creationOrigin` 等既有断言不回归）；③ 已检索确认 `tests/api`、`tests/e2e`、`servers/agent-api/src` 其余测试无旧名称格式断言（仅 `issues-prompts.test.ts` L47）；不修改既有依赖真实 GitHub 环境的跳过用例，由新增独立 API 套件覆盖稳定全链路 | 审核建议明确；`common-rules.md` 测试语义演进回填；防止旧断言基线腐化与回归漏检 |
| C3 | **PRD 少量偏系统/实体表述微调（审核待确认 3）**：PRD §3.3 流程图节点「系统受理 Issue 事件并校验签名」及 §6 注释「WorkflowInstance / IssueWorkflowTrigger 实体明细」 | **本实现方案不处理，不修改已评审/上游 PRD 正文**：该微调不影响接口/组件/实现细节与产品方案独立性，留待 PRD 转入 `reviewed` 流程时按需顺带调整；本节点不因此打回上游 | 审核结论已判定非阻断、影响极低；实现节点聚焦代码与测试交付，避免无关文档 diff |
| C4 | **函数签名与兜底细节** | 保持 `buildTriggerInstanceName(repoFullName: string, issueNumber: number, issueTitle: string, maxLength = 64): string` 签名与默认 `maxLength = 64` 不变；正常路径仅 `issueTitle.trim()`；空标题兜底为 `${repoFullName}#${issueNumber}`.trim()；统一走 `<= maxLength ? value : value.slice(0, maxLength)`；不新增异常抛出、不新增配置项/helper；调用方 `issues-event-handler.ts` 继续传快照原值（`String(trigger.issueTitle ?? '')`），不在编排层重复 trim/截断/兜底 | 提案 §5.1/D3/D4；保持单一事实源与调用兼容；避免签名破坏与库内重复逻辑 |
| C5 | **空白标题在 API 集成测试中的构造方式与 Webhook 契约** | 正常 webhook 入口校验 `issue.title` 非空且 ≤256（`github-issues-webhook-payload.ts`），因此空白/空标题兜底只可能来自异常/历史触发记录。API 集成测试核心套件通过 Mongo 原生 `insertOne` 直写 `issue_workflow_triggers`（含空白/空 `issueTitle` 与配套 `cloud_host_issues_linkages` 快照，允许的异常夹具直写）驱动真实 `IssuesTriggerRunner` 与实例化；另设可选 Webhook 组（`GITHUB_WEBHOOK_SECRET` 存在时运行，否则显式 `skipIf` 标注）验证签名 webhook 创建触发快照、实例命名与幂等，以及空白/超长标题仍返回 400 `payload.invalid` detail `issue.title`；不修改共享服务环境变量、不重启服务、不以短 sleep 作为通过条件（统一 `waitFor` 轮询） | 忠实覆盖 PRD G3/§3.5 异常兜底与提案 §3.2 契约不变；避免伪造含义不清的正常接口入参；遵守 `tests/api/AGENTS.md` 与 `common-rules.md` Test Pitfalls；API 与 E2E 串行 |
| C6 | **API 集成夹具为何需要已配置 Git 默认分支的工作区** | 代码事实 F2/F5：`IssuesTriggerRunner.instantiateWorkflow` 在实例化前调用 `resolveWorkingDirectoryDefaultBranch`，本地工作区缺 `defaultBranch` 且控制器探测不到 Git 分支时直接 `FAILED`（`cannot resolve workspace default branch`）；因此新增 API 套件统一用 `registerFakeController(..., { isGitRepo:true })` + GraphQL `createWorkspace` 后 `setWorkspaceDefaultBranch(id,'main')`（复用 `createWorkspace(...,{git:true})`），并用单 HUMAN 节点模板/`configureWorkflow`（`preferredIsolationMode:'SHARED'`，避免额外 ResourceScope 收尾）创建 `configuredworkflows`；fake controller 的既有 `git:worktree:add` 回执使 runner `createWorkflowWorktree:true` 正常成功；不修改既有 E2E 本地夹具（其仅验证工作区准备分支，不承担本命名验收） | 代码事实核对 F2/F5/F6/F9；`tests/api/AGENTS.md`；保证核心套件稳定可执行、不依赖真实 GitHub/云容器/可选环境变量 |
| C7 | **文档、领域模型与 `AGENTS.md` 边界** | 领域模型两篇已由上游同分支同步且与实现一致，本节点不新增领域事实、不修改 PRD/提案正文；不在任何 `AGENTS.md` 追加功能细目/测试清单；本实现方案与独立 API spec 随本分支/主 PR #978 提交；PR 描述列出受影响的领域模型文档（`docs/knowledges/domain/60-工作流/00-上下文概览.md`、`01-聚合与实体.md`）；如实现期间发现代码事实与领域模型不一致，以代码为准同分支回写修正并说明 | `common-rules.md` Domain Model Sync；`docs/engineering/plan/AGENTS.md`；各 `AGENTS.md` 精简要求 |

## 9. 验收 checklist

- [ ] **命名纯函数行为（agent-api）**：`buildTriggerInstanceName` 正常标题返回 `issueTitle.trim()`（保留内部空白/符号/多语言/emoji），不包含仓库名与 `#序号` 前缀；去空白后长度 ≤64 完整保留；>64 截断为前 64 个 UTF-16 码元、不追加省略号、不产生新异常；空字符串与纯空白标题回退为 `${repoFullName}#${issueNumber}`.trim()（超长同样截断至 64）；函数签名、默认 `maxLength = 64` 与纯函数无 I/O 约束保持；`buildIssueNodeInput`/`buildIssueTriggerComment`/`buildWorkflowUrl` 逐字不变。
- [ ] **触发链路与首节点输入（agent-api）**：`IssuesTriggerRunner.createInstance` 传入 `workflowInstanceService.instantiate` 的 `name` 为 Issue 标题口径（`runner.test.ts` 正常/首尾空白/空白兜底/超长断言通过）；`creationOrigin:'ISSUE_TRIGGER'`、`source:'CONFIGURED'`、不显式传 `isolationMode` 断言保持；首个人类节点输入仍包含来源（仓库与序号）、完整标题、链接、提交人与正文；触发幂等、工作目录准备（本地/云容器）、回评文案与链接、人工审批与流程推进零回归；`issues-prompts.test.ts` 与全部 `servers/agent-api` 单测、`build`、`lint`（含 `no-console` 守卫）全绿。
- [ ] **API 集成测试（独立 spec 落地）**：`tests/api/src/agent-api/workflow-issue-trigger-name.test.ts` 落地 `API-ITN1~8` 全部非 skip 用例通过（正常标题与 GraphQL 详情/列表/首页展示、首尾空白/符号保留、64/65/超长截断无省略号、空白/空标题兜底含兜底超长与输入保留、同名 Issue 并存、触发快照与幂等唯一索引、手动/历史实例与重命名不回写、团队租户工作区与跨租户隔离）；可选 `API-ITN-W1~W2` 在 `GITHUB_WEBHOOK_SECRET` 存在时通过、缺失时显式 `skipIf` 标注；`tests/api` 既有 Issue/工作流/多租户/索引回归串行全绿；未弱化/跳过既有断言，清理仅在 `finally` 执行且清理本用例数据。
- [ ] **前端与其它服务零改动确认**：`apps/agent-web` `graphql:check` + `build` + `lint` + `test:unit` + `test:browser` 通过（列表/侧边栏/顶栏既有单行截断与纯文本展示回归）；`apps/admin-web` `build` + `lint` + `test` 通过；`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`packages/observability/**` 无代码改动且既有回归通过。
- [ ] **契约、数据模型与迁移**：确认无 GraphQL/OpenAPI/WS/SSE/事件/错误码/鉴权与多租户边界变更；确认无新增/修改 `issue_workflow_triggers`、`workflowinstances`、`workflowtemplates`、`configuredworkflows`、`cloud_host_issues_linkages` 字段、索引、枚举或迁移脚本；`runMigrations` 无新条目；无新增 Redis key/频道/订阅/缓存失效；历史实例名称不变、不新增名称唯一性约束；`schema-index-invariants.test.ts` 与既有套件通过。
- [ ] **领域模型与文档**：`docs/knowledges/domain/60-工作流/00-上下文概览.md` 与 `01-聚合与实体.md` 已同步且与代码一致；`02-上下文地图.md`/`00-领域模型库-索引.md`/`A0-GitHub集成/**` 无变化理由成立；本实现方案与独立 API spec 命名/front matter/必备章节/领域模型影响说明齐全并已提交；未修改 PRD/提案正文，未在 `AGENTS.md` 追加功能细目/索引。
- [ ] **上线单与验收回归**：发布步骤（仅 `agent-api`、无迁移/新环境变量）确认；回滚方案（仅镜像回滚、无数据回滚、历史/已创建实例名称保留）确认；监控告警沿用既有日志与触发记录观察无新增项；环境变量清单确认无新增；`tests/e2e` 既有 Issue 联动与工作流黄金路径与 API 串行执行通过；PR 描述列出受影响领域模型文档；如收到评审意见逐条处理并回复。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20270101-github-issue-workflow-title.md]]
- 关联技术提案：[[../proposals/20270101-feat-github-issue-workflow-title.md]]
- 关联独立 API 集成测试 Spec：[[20270101-feat-github-issue-workflow-title-api-spec.md]]
- 关联需求：[Deliay/z-agent-gear#947](https://github.com/Deliay/z-agent-gear/issues/947)
- 关联历史实现参考：[[20261025-feat-github-issues-workflow.md]]、[[20261103-feat-workflow-iteration.md]]
- 契约：`contracts/workflow.graphql`、`contracts/observability.md`（本次均无变更）
- 领域模型：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../AGENTS.md]]、[[AGENTS.md]]
