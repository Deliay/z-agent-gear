---
description: Review 触发体验与评审背景透传打磨（Issue #759）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：SessionReview.summary 全链路透传、cancelSessionReview（PENDING→CANCELLED/user_cancelled）及与提交/超时/会话关闭的单终态 CAS、用户级 SSE 收口为 MainLayout 单一连接 + 类型化事件总线、当前会话桌面自动开标签/移动端仅引导条、移动端单屏评审（含取消）、提交防呆与批注汇总、状态/取消原因单一来源、多评审稳定编号、终态停轮询与文件树折叠；含 F1~F31 代码事实核对、D1~D16 计划期裁决、T-RXP*/API-RXP* 测试矩阵与上线单
type: Permanent
---

# Review 触发体验与评审背景透传打磨 - 实现计划

**功能名称**：Review 触发体验与评审背景透传打磨（Issue #759）
**关联提案**：[[../proposals/20261214-feat-review-experience-polish.md]]
**关联 PRD**：[[../../product/draft/20261214-review-experience-polish.md]]
**计划版本**：v1.0
**创建日期**：2026-12-14
**feat-branch**：`feature/20261214-review-experience-polish`
**主 PR**：[Deliay/z-agent-gear#811](https://github.com/Deliay/z-agent-gear/pull/811)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：本计划**不新增**限界上下文、聚合与外部集成事件；上游已同步 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（状态机、`summary` 透传、SSE 载荷、口径陷阱 #9「同租户其他成员不可取消」）与 `01-聚合与实体.md`（`SessionReview.summary`、`cancelReason=user_cancelled`）。实现期按 §4.2 以代码为准核对；本分支顺带修正 `01-聚合与实体.md` 的迁移编号笔误（迁移 033 → 034）。`00-领域模型库-索引.md` 与 `02-上下文地图.md` 无需变更。

> 本计划是 [[../proposals/20261214-feat-review-experience-polish.md]]（技术方案，评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **审核待确认事项处置**：上轮方案审核的 6 项非阻断建议在本计划逐条裁决（§8.2）——① 移动端当前会话只展示引导条、不自动切入单屏，点击后才全屏（D1）；② 移动端同步提供「取消评审」（D2）；③ 用户级 SSE 收口为 `MainLayout` 单一连接 + 类型化事件总线，刷新信号补齐 `sessionId/files/summary`，`GET_SESSION_REVIEWS` 兜底补查 `files`（D4/D5）；④ 侧边栏待审数达到服务端上限 20 时展示「20+」，首页文案统一「待审查」（D7/D8）；⑤ 空串/纯空白 `summary` 在服务端映射为 `null`（D9）；⑥ 领域模型补「不可取消」一句，PRD 两处技术词微调列为文档收尾（D16）。
>
> **返工修订（本轮 5 项阻断问题）**：① 移动端 Markdown 改为复用 `MarkdownContent annotate={false}`（`MarkdownPreview.readOnly` 实际未禁用批注工具栏），代码/HTML 用轻量 `<pre>`，并统一渲染 `truncated` 提示（D3/F32）；② 预览 store 增加会话级 `nextReviewOrdinal` + `reviewOrdinals`，明确关闭/重开语义，删除 `max(ordinal)+1`（D10/F18）；③ `SessionView` 移除 Apollo v4 已失效的 `onCompleted`，改由 `data` + `useEffect` 同步，补 `useIsMobile()` 引入与测试回填（F33）；④ API spec 新增团队租户 `x-workspace-id` 正/负控制与同用户跨租户隔离用例（API-RXP17~18），同步 `API-RXP1~18` 范围；⑤ 对齐任务/测试矩阵/API spec 编号：补齐 `MainLayout.test.tsx`、`WorkflowInstancePage.test.tsx`、`useUserEventStream.test.ts` 的 SSE 收口落点，消除 `T-RXP-WEB10` 重复与 `T-RXP-WEB15` 悬空，并补 `T-RXP2/6/10`。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下五组改动：

1. **评审背景全链路透传（contract + backend + frontend）**：`SessionReview.summary` 从模型 → `mapReview` → GraphQL 契约/手写 schema → 前端查询/SSE → 桌面与移动评审面板完整展示；未提供或纯空白时不占位。
2. **当前会话即时触达（frontend + backend SSE 类型）**：用户级 SSE 只保留 `MainLayout` 一条连接，经类型化事件总线分发；桌面端当前会话收到新 PENDING 评审时自动打开评审标签并展示引导条，移动端仅展示引导条、不抢占对话输入；侧边栏 Review 收纳行展示待审数量徽标。
3. **移动端评审闭环（frontend）**：移动端 `?review=` 深链与引导条进入单屏精简评审视图，可切换文件、只读阅读、填写总体意见并提交通过/驳回/仅评论，可主动取消并返回会话；逐行批注与元素拾取仍为桌面端能力。
4. **提交防呆与主动取消（contract + backend + frontend）**：空批注 + 空总体意见时前端拦截「驳回 / 仅评论」；提交区实时汇总批注数与文件数；新增 `cancelSessionReview`，`PENDING → CANCELLED(user_cancelled)` CAS 与提交、30 分钟超时、会话关闭互斥，唤醒 MCP 等待器并推送 SSE。
5. **展示一致与刷新收敛（frontend）**：状态词/状态色/取消原因复用 `review-status.ts` 单一来源；多评审标签按会话内稳定序号编号；评审详情仅 PENDING 轮询、终态停止；三种文件预览统一透传截断提示；文件树可折叠且长路径悬浮可见完整路径。

### 1.2 在范围

- `contracts/agent-session.graphql`、`contracts/agent-session.openapi.yaml` 的增量契约与 SSE 说明。
- `servers/agent-api`：`SessionReviewService` 映射、用户取消用例、终态竞争收敛、GraphQL schema/resolver、MCP 取消回执类型、单元测试与契约对齐测试。
- `apps/agent-web`：GraphQL 文档/类型、用户级 SSE 收口与事件总线、`SessionView` 触达编排与移动端接管、`ReviewPanel` 背景/防呆/汇总/取消/轮询/文件树、`MobileReviewView`、`PreviewTabBar` 编号、`review-status`、侧边栏徽标、首页文案、L1/L2 测试。
- 领域模型核对与一句口径补齐；独立 API 集成测试 spec。
- 测试：agent-api 单测、agent-web unit + browser、`tests/api` 新增独立 spec、既有 E2E 的 1 条黄金路径回归。

### 1.3 不在范围

（承接提案 §1.3 与 PRD §5.2）

- Agent 侧 Review 生成质量、MCP `review` 工具提示词与文件解析策略。
- Review 生命周期后端健壮性（分布式等待器、跨副本超时扫描、多实例互斥）——本计划只在单实例前提下收敛用户取消与既有终态的 CAS 唤醒顺序。
- 评审草稿持久化（#757）、评审历史服务端检索/导出、评审分享与跨用户协作。
- 通知渠道模板与投递策略（沿用既有 `session.review.requested` 旁路）。
- 新增数据库迁移、索引、环境变量、Redis 频道或全局状态库。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动（理由见 §3.2 / §3.3）。
- 移动端逐行批注、DOM 元素拾取、Monaco/iframe 重型预览。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>agent-session.graphql + openapi<br/>手写 schema 双写 + 契约对齐测试先红]
    P1[Phase 1 服务端领域收敛<br/>mapReview.summary<br/>cancelSessionReview CAS<br/>取消/超时/会话关闭单终态唤醒<br/>T-RXP1~10 先红]
    P2[Phase 2 GraphQL/MCP 暴露<br/>resolver + schema + codegen<br/>MCP 回执 user_cancelled]
    P3[Phase 3 前端数据与事件基础设施<br/>GraphQL 文档 + 事件总线<br/>SSE 收口 MainLayout<br/>review-refresh 载荷]
    P4[Phase 4 桌面评审体验<br/>summary/防呆/汇总/取消/轮询/截断/文件树/编号]
    P5[Phase 5 会话触达与移动端<br/>SessionView 引导条/自动开标签<br/>MobileReviewView + 深链]
    P6[Phase 6 侧边栏/首页一致性<br/>待审徽标 + 状态词]
    P7[Phase 7 QA 收口<br/>API-RXP* + L2 browser + E2E 黄金路径 + 领域模型核对]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P3 --> P5
    P4 --> P6
    P5 --> P6
    P6 --> P7
```

- **契约先行（Phase 0）**：先改 `contracts/agent-session.graphql` 与 `contracts/agent-session.openapi.yaml`，再同步 `servers/agent-api/src/graphql/schemas/session.ts`；契约对齐测试先红。契约未落地前不写 resolver。
- **Phase 1 / 2 是后端硬前置**：前端新查询包含 `summary`、新 mutation `cancelSessionReview`，旧后端会直接报 `Cannot query field`。**不允许新前端 + 旧后端**。
- **Phase 3 是前端唯一入口改造**：SSE 收口必须先于 `SessionView` 自动打开逻辑，否则三处连接各自消费会把「当前会话」判定与刷新放大成重复请求。
- **Phase 4 / 5 可并行**：桌面 `ReviewPanel` 与移动 `MobileReviewView` 共享 `review-status` / GraphQL 文档 / `useSessionFileContent`，但不共享布局状态。
- **Phase 6 依赖 Phase 3 + 5**：侧边栏徽标依赖 `homeOverview` 刷新；首页深链依赖移动分支。
- **发布顺序**：agent-api → agent-web（§7.1）。旧前端在新后端下完全兼容（忽略新增字段/不调用新 mutation）；新前端在旧后端下不可用。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session.graphql` | 修改 | ① `type SessionReview` 增 `summary: String`（可空，纯文本，仅展示；注释写明「Agent 经 MCP review 传入，未提供/纯空白为 null」）；② `cancelReason` 注释补 `user_cancelled`；③ `SessionReviewStatus.CANCELLED` 注释补「用户取消」；④ `type Mutation` 增 `cancelSessionReview(id: ID!): SessionReview!`（注释：仅 PENDING 可取消，CAS 失败统一 `Review not found or already resolved`）。 | 提案 §3.1 |
| `contracts/agent-session.openapi.yaml` | 修改 | ① 用户级 SSE 描述明确 `session_review_requested/updated.data.review` 恒含 `id`/`sessionId`/`status`，并含可空 `summary`；② `session_review_requested` 示例补 `summary`；③ 描述补 `cancelReason` 取值 `timeout | session_closed | user_cancelled`；④ 明确事件仍是用户级、不新增按会话订阅。 | 提案 §3.2 |
| `contracts/home.graphql` | **零改动** | `homeOverview.sessionReviews: [SessionReview!]!` 直接复用 `agent-session.graphql` 的 `SessionReview`，新增字段自动可见；不新增计数查询。 | F25 |
| `contracts/observability.md` | **零改动** | 用户取消只复用既有日志字段与级别，不新增字段/频道。 | 提案 §6.3 |
| `apps/agent-web/codegen.ts` / `apps/admin-web/codegen.ts` | **零改动** | agent-web 自动加载全部非 `admin-*` 契约；admin-web 不加载 `agent-session.graphql`。 | frontend-rules L1 |

契约细则（实现期必须逐条满足）：

- `summary` 可空、向后兼容；新增 mutation 不改变既有 `submitSessionReview` 入参与错误口径。
- `cancelSessionReview` 返回终态 `SessionReview`；成功时 `status=CANCELLED`、`cancelReason=user_cancelled`、`resolvedAt` 非空。
- 取消与提交共享同一 CAS 失败文案 `Review not found or already resolved`，不新增错误码枚举。
- SSE 载荷字段均为追加式；旧客户端忽略 `summary` 与未知 `cancelReason` 不报错。

### 3.2 backend

#### agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/session-review.ts` | 修改（注释） | ① 状态机注释补 `PENDING → CANCELLED(user_cancelled)`；② `cancelReason` 注释补 `user_cancelled`；③ **不新增字段、不新增索引**（`summary` 已存在，`cancelReason` 为 String）。 | F1；提案 §4.1 |
| `servers/agent-api/src/services/session-review-service.ts` | 修改 | ① `ReviewWaitResult` 的取消原因联合类型补 `user_cancelled`；② `mapReview` 增 `summary`：`typeof doc.summary === 'string' && doc.summary.trim() !== '' ? doc.summary : null`（保留原文，不以 trim 改写展示内容）；③ 新增 `cancel(userId, id)`：`findOneAndUpdate({_id, status:'PENDING', ...userOwnedFilter(userId)}, {$set:{status:'CANCELLED', cancelReason:'user_cancelled', resolvedAt:new Date()}}, {new:true}).lean()`；未命中抛同一文案；命中后 `wakeWaiter(id,{kind:'cancelled',reason:'user_cancelled'})` + `notify(userId,'session_review_updated',mapped)`；④ `timeoutReview` CAS 未命中时**回读终态**，按真实原因（`user_cancelled` / `session_closed`）或真实结论唤醒；仅当仍 PENDING 才以 `timeout` 兜底，避免与用户取消竞争时把等待器错误解析为 timeout；⑤ `cancelBySession` 由 `updateMany + 全量唤醒` 改为**逐条 CAS**（`findOneAndUpdate({_id,status:'PENDING'})`），只对 CAS 成功行写 `CANCELLED/session_closed`、唤醒与推送；CAS 失败行交由获胜方（提交/用户取消/超时）负责唤醒与推送，杜绝「文档已 user_cancelled、SSE/等待器却说自己 session_closed」。 | F2/F5/F6；提案 §3.1.2；D11 |
| `servers/agent-api/src/services/session-review-service.test.ts` | 修改 | ① T-SR1 增断言映射 `summary`；② 新增 T-RXP1 `summary` 映射（正常/缺省）；③ 新增 T-RXP2 空串/纯空白 → `null`；④ 新增 T-RXP3 用户取消成功（CAS 条件、写入、唤醒 `user_cancelled`、SSE）；⑤ 新增 T-RXP4 取消 CAS 未命中（终态/不存在/非法 id）统一文案；⑥ 新增 T-RXP5 超时 CAS 未命中回读 `user_cancelled`，等待器不得收到 timeout；⑦ 新增 T-RXP6 会话关闭逐条 CAS（仅成功行唤醒/推送，含部分成功）；⑧ 新增 T-RXP10 工作区上下文下 CAS 过滤含 `userId + tenantId`，他人/跨租户零写入。 | TDD §4.1；D11 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 与契约双写：`SessionReview.summary`、`cancelSessionReview(id: ID!): SessionReview!`、`cancelReason`/`CANCELLED` 注释。 | F8；提案 §3.1 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约对齐用例新增 token：`summary: String`、`cancelSessionReview(id: ID!): SessionReview!`、`user_cancelled` 注释口径；断言手写 schema 同现。 | T-RXP7 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | Mutation 增 `cancelSessionReview`：未登录 `Not authenticated`；`context.currentUser.id` + `args.id` 透传 `sessionReviewService.cancel`；异常文案原样透传（对齐 `submitSessionReview`）。 | 提案 §3.1.2 / §3.4 |
| `servers/agent-api/src/graphql/resolvers/session.test.ts` | 修改 | `vi.mock` 的 `sessionReviewService` 增 `cancel`；新增 T-RXP9：透传 userId/id、未认证拒绝、CAS 错误文案原样透传、成功返回终态。 | T-RXP9 |
| `servers/agent-api/src/services/session-preview-tools.ts` | 修改（注释/类型） | `ReviewWaitResult` 联合类型扩展后无需逻辑改动；补充注释「用户取消与超时/会话关闭统一返回 `{cancelled:true, reason}`，`reason=user_cancelled` 向后兼容」。 | F7/F9 |
| `servers/agent-api/src/services/session-preview-tools.test.ts` | 修改 | T-SPT5 增 `reason:'user_cancelled'` 用例，断言 `isError` 缺省 false、payload `{cancelled:true,reason:'user_cancelled'}`。 | T-RXP8 |

**无需改动但需核对**：

- `servers/agent-api/src/index.ts`：会话关闭/结束触发 `cancelBySession(sessionId,'session_closed')` 的既有订阅**零改动**；本计划只改服务内部 CAS 唤醒语义。
- `servers/agent-api/src/routes/user-stream.ts` / `services/session-sse.ts`：SSE 通道与 `pushToUser` **零改动**；载荷来自 `SessionReviewService.mapReview`。
- `servers/agent-api/src/graphql/resolvers/home.ts`：`homeOverview.sessionReviews` 已走 `listByUser` + `enrichSessionTitles`，新增 `summary` 自动透出；**零改动**。
- `servers/agent-api/src/migrations/**`：**零改动**（无新增迁移/索引，见 §6）。
- `servers/agent-api/src/services/notification/**`：`session.review.requested` 旁路**零改动**，用户取消不重复投递外部通知（PRD 未要求取消通知）。

#### admin-api / controller-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | Review 为用户侧运行时数据，管理后台无读写面；本需求不触达 admin-api 独占写集合。 |
| `servers/controller-api` | 零改动 | 仅复用既有 `session:command` / `fs:read-file` / MCP relay 通道；无新协议、无新命令字段。 |
| `servers/cloud-controller` | 零改动 | 与云主机/工作负载生命周期无关。 |
| `packages/agent-controller` | 零改动 | `agent-session-preview-tools` 的 30 分钟 relay 超时与通用 JSON 回执已存在（`relay.ts`），`reason` 新增取值是透传文本，无需改协议或版本判断。 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/preview.ts` | 修改 | ① `SessionReviewData` 增 `summary: string | null`；② `GET_SESSION_REVIEW` 选择集增 `summary`；③ `GET_SESSION_REVIEWS` 增 `sessionId`、`files`（当前会话触达与引导条兜底）；④ `SUBMIT_SESSION_REVIEW` 返回增 `summary`；⑤ 新增 `CANCEL_SESSION_REVIEW` mutation（返回与提交同字段集）；⑥ `SidebarSessionReviewItem` 不增 `summary`（列表不展示背景）。 | F24；提案 §3.1.2 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 零错误。 | frontend-rules L1 |
| `apps/agent-web/src/lib/user-event-bus.ts` | 新增 | 类型化模块级事件总线：`UserSessionReviewEvent { reviewId, sessionId, status, files, summary, cancelReason? }` 与 `session-interaction` 载荷；导出 `emitUserEvent` / `subscribeUserEvent`。不引入全局 store、不新增轮询。 | D4/D5 |
| `apps/agent-web/src/lib/__tests__/user-event-bus.test.ts` | 新增 | 订阅/取消订阅、同事件多监听、不同事件隔离、监听器抛错不阻断其他监听。 | T-RXP-WEB16 |
| `apps/agent-web/src/hooks/useUserEventStream.ts` | 修改（类型） | `onSessionReview` 载荷类型扩展为 `{ review?: { id; sessionId?; status; files?; summary? } }`；解析后原样交给 `MainLayout`，不在 hook 内做会话判定。 | F11/F12；D4 |
| `apps/agent-web/src/components/sidebar/review-refresh.ts` | 修改 | 刷新信号由无参回调改为携带 `UserSessionReviewEvent`；`subscribeSessionReviewRefresh` / `emitSessionReviewRefresh` 内部委托 `user-event-bus`，保留现有调用方名称以减少漂移；旧监听器忽略参数时行为不变。 | F13；D5 |
| `apps/agent-web/src/pages/MainLayout.tsx` | 修改 | **唯一用户级 SSE 连接**：`onSessionReview` 收到完整 `review` 后 `emitSessionReviewRefresh(review)` + `refetch()`（驱动 `homeOverview.sessionReviews`/徽标）；`onSessionInteraction` 发 `session-interaction` 事件；harness 登录逻辑保持不变。 | F12/F14；D4 |
| `apps/agent-web/src/pages/WorkflowInstancePage.tsx` | 修改 | 删除本地 `useUserEventStream`，改订阅 `session-interaction` 事件后 `refetch()`；去掉第三条 SSE 连接。 | F12；D4 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① 删除本地 `useUserEventStream`，引入 `useIsMobile()` 驱动移动端分支；② `GET_SESSION_REVIEWS` 选择集含 `sessionId/files`，**移除 Apollo v4 已失效的 `onCompleted`（含 `as never` 强转）**，改由 `useQuery` 返回的 `data` + `useEffect`（`notifyOnNetworkStatusChange:false`）同步 `reviewMap（status/files）` 并派生 `reviewStatuses`；③ 订阅 `session-review`：状态更新；`sessionId === id && status === 'PENDING'` 时桌面端 `openReview(reviewId)`（chat 态按宽度临时分屏、`tempSplit=true`），移动端只展示引导条；④ 引导条状态 `{reviewId, files}` + `dismissedReviewId`；「查看评审」桌面打开标签/移动进入单屏，「稍后处理」仅隐藏本条；重入会话从兜底查询恢复 PENDING 引导条但不自动打开；⑤ `?review=` 深链移动端分支设置 `mobileReviewId` 并全屏接管，不再走 3:7 分屏；桌面保持现有临时分屏；⑥ 渲染 `MobileReviewView`（`onBack` 清空 `mobileReviewId`，回到对话与输入）。 | F15/F16/F17/F28/F33；D1/D5/D6/D14 |
| `apps/agent-web/src/components/session/preview/MobileReviewView.tsx` | 新增 | 单屏移动评审：顶部返回会话 + 状态/背景；文件下拉选择；只读内容——Markdown 复用 `MarkdownContent`（`components/session/MarkdownContent.tsx`，`annotate={false}`，不挂批注工具栏），代码/HTML 用轻量 `<pre className="overflow-x-auto ...">`，不挂 Monaco/iframe/拾取器；统一消费 `useSessionFileContent` 的 `truncated` 并在内容上方渲染与桌面一致的截断提示条（Markdown/代码/HTML 三态）；「逐行批注请在桌面端进行」提示；总体意见 + 通过/驳回/仅评论 + 取消评审（`ConfirmDialog`）；提交后终态展示；空意见时驳回/仅评论禁用并提示。 | PRD 功能点 3/4/5/6；D2/D3 |
| `apps/agent-web/src/components/session/MarkdownContent.tsx` | **零改动（复用）** | 纯只读 Markdown 渲染入口，已支持 `annotate={false}` 且不含批注工具栏/弹窗；移动评审直接复用，不修改桌面批注语义。 | F32；D3 |
| `apps/agent-web/src/components/session/preview/ReviewNudgeBar.tsx` | 新增 | 当前会话评审引导条：`Agent 请求你评审 N 个文件`、`查看评审`、`稍后处理`；纯展示组件，状态由 `SessionView` 持有；桌面/移动共用，移动端不触发分屏。 | PRD 功能点 1；D1/D15 |
| `apps/agent-web/src/components/session/preview/ReviewPanel.tsx` | 修改 | ① 删除本地 `STATUS_BADGES`，改用 `review-status` 的 label/classes/cancelReason；② 顶部可折叠「评审背景」：默认展开、纯文本、`whitespace-pre-wrap break-words`、`trim()` 为空不渲染；③ 批注汇总 `已批注 N 个文件 · 共 M 条批注`（`fileReviews` 非空 key/条数）；④ **本地总体意见 state 由 `summary` 重命名为 `overallComment`**（避免与 `review.summary` 背景混淆；`data-testid="review-summary"` 保持不变）；空反馈防呆：`M===0 && overallComment.trim()===''` 时驳回/仅评论 `disabled` + 就地提示，通过不受限；⑤ 取消评审次要按钮 + `ConfirmDialog`（后果说明），成功后 `refetch`/缓存收敛，失败 toast + `refetch` 并保持原状态；⑥ 详情轮询仅 PENDING（`pollInterval: resolved ? 0 : 15000`），并订阅 `review-refresh` 按 `reviewId` 精准 `refetch`；⑦ Markdown/HTML 透传 `truncated`（`MarkdownPreview` 已支持该 prop）；⑧ 文件树可折叠/展开（`aria-expanded`、折叠后保留恢复入口），文件项 `title` 显示完整相对路径；⑨ 状态徽标中文「待审查」与侧边栏一致。 | F19~F23；PRD 功能点 2/4/5/6；D8/D12 |
| `apps/agent-web/src/components/session/preview/PreviewTabBar.tsx` | 修改 | Review 标签展示 `变更审查 #N`（`N` 取 tab 上的稳定序号）；不再所有标签同名。 | F18；D10 |
| `apps/agent-web/src/stores/preview.ts` | 修改 | `PreviewReviewTab` 增 `reviewOrdinal: number`；`PreviewState` 增会话级 `nextReviewOrdinal: number`（初值 1）与 `reviewOrdinals: Record<string, number>`（reviewId → 序号）。`openReview`：已存在同 id tab 仅激活；已关闭过的同 id 从 `reviewOrdinals` 复用原号；新 id 取 `nextReviewOrdinal` 并 `nextReviewOrdinal += 1`；`closeTab` 不删 `reviewOrdinals`、不重排；`emptyPreviewState` 同步初值；`destroyPreviewStore` 随 store 清理。**禁止用 `max(state.tabs.ordinal)+1`**（关闭最大序号后会回落）。 | F18；D10 |
| `apps/agent-web/src/components/session/preview/review-status.ts` | 修改 | ① 增 `REVIEW_CANCEL_REASON_LABELS.user_cancelled = '用户取消'`；② 增 `REVIEW_STATUS_BADGE_CLASSES`（PENDING/APPROVED/REJECTED/COMMENTED/CANCELLED 的 `bg-*/text-*`），供 `ReviewPanel` 复用；③ `REVIEW_STATUS_LABELS.PENDING` 保持「待审查」，作为唯一状态词来源。 | F19；D8 |
| `apps/agent-web/src/components/session/preview/PreviewPane.tsx` | 修改（文案） | 移动端拦截文案不再宣称「评审仅桌面端」：明确「分屏代码预览、DOM 元素拾取与逐行批注仅桌面端；评审阅读与总体结论请在移动评审视图完成」，避免与 PRD 冲突。 | F17；PRD 功能点 3 |
| `apps/agent-web/src/components/sidebar/ReviewCollapseGroup.tsx` | 修改 | ① 收纳行右侧展示 PENDING 数量徽标（`sessionReviews.filter(PENDING).length`；`>=20` 显示 `20+`，`aria-label` 说明服务端上限），为 0 时整行已由父级隐藏；② PENDING 条目副标题由硬编码「等待审查」改为 `reviewStatusLabel('PENDING')`；③ 订阅刷新信号携带 payload，仍整体 `refetch`（条目级精准刷新无收益）。 | F25/F26；D7/D8 |
| `apps/agent-web/src/pages/HomePage.tsx` | 修改（文案） | 待处理卡「待评审：」改为「待审查：」，与侧边栏/评审面板统一；深链 `/sessions/:id?review=` 保持，移动端由 `SessionView` 判定。 | F27；D8 |
| `apps/agent-web/src/components/session/preview/__tests__/ReviewPanel.test.tsx` | 修改 | 回填：状态徽标中文「待审查」；新增 T-RXP-WEB4~9（背景展示/空白不展示/折叠、空反馈禁用与恢复、汇总计数、取消成功/失败、终态停轮询、截断透传、文件树折叠与 title）；本地总体意见 state 改名后语义断言不变。 | TDD §4.1 |
| `apps/agent-web/src/components/session/preview/__tests__/MobileReviewView.test.tsx` | 新增 | T-RXP-WEB13：文件切换、只读（不出现 `md-annotate-toggle` / `md-confirm`）、三态截断提示、无批注时驳回/仅评论禁用、填写意见后可提交、通过不受限、取消二次确认、返回会话、终态展示。 | TDD §4.1 |
| `apps/agent-web/src/components/session/preview/__tests__/ReviewNudgeBar.test.tsx` | 新增 | T-RXP-WEB10：文件数文案、查看/稍后回调、单条 dismiss、无 PENDING 不渲染。 | TDD §4.1 |
| `apps/agent-web/src/components/session/preview/__tests__/PreviewTabBar.test.tsx` | 修改 | 多评审标签 `#1/#2`；关闭 #1 后 #2 仍为 #2（不重排）；单评审为 #1。 | T-RXP-WEB3 |
| `apps/agent-web/src/stores/__tests__/preview.test.ts` | 修改 | T-RXP-WEB2：`nextReviewOrdinal` 单调递增、幂等 `openReview` 不新增、关闭最大序号后新 id 继续递增（不回落到 #1）、关闭后重开同 reviewId 复用原号、按 session 隔离。 | TDD §4.1 |
| `apps/agent-web/src/components/sidebar/__tests__/ReviewCollapseGroup.test.tsx` | 修改 | 回填「无数量徽标」旧断言 → 有徽标；「等待审查」→「待审查」；新增 20/21 条 PENDING 时 `20+` 与 `aria-label`。 | T-RXP-WEB14 |
| `apps/agent-web/src/pages/__tests__/HomePage.test.tsx` | 修改 | 文案断言「待评审：」→「待审查：」；移动端点击待审条目仍导航到 `?review=` 深链。 | T-RXP-WEB15 |
| `apps/agent-web/src/components/session/__tests__/SessionView.review.test.tsx` | 新增 | T-RXP-WEB11、T-RXP-WEB12：SSE 事件命中当前会话自动开标签 + 引导条；「稍后处理」不丢入口；非当前会话不打开；移动端 `?review=` 进入单屏且不产生 3:7 分屏；返回会话恢复输入区。 | TDD §4.1 |
| `apps/agent-web/src/components/session/__tests__/SessionView.split.test.tsx` | 修改 | 回填 SSE 事件载荷 `{id,sessionId,status}` 与 `reviewStatuses` 结构；**A2 状态色用例改为 `mockUseQuery` 返回 `data` 后 `rerender` 驱动（不再调用 `options.onCompleted`）**；确保既有深链用例零回归。 | common-rules Test Pitfalls；F33 |
| `apps/agent-web/src/pages/__tests__/MainLayout.test.tsx` | 修改 | T-RXP-WEB17：`useUserEventStream` 仅调用一次；`onSessionReview` 发 review 事件 + `refetch`；`onSessionInteraction` 发 interaction 事件；无 review 载荷时不抛错。 | F12/F14；D4 |
| `apps/agent-web/src/pages/__tests__/WorkflowInstancePage.test.tsx` | 修改 | T-RXP-WEB18：不再直接调用 `useUserEventStream`；订阅 `session-interaction` 后 `refetch`；卸载取消订阅。 | F12；D4 |
| `apps/agent-web/src/hooks/useUserEventStream.test.ts` | 修改 | T-RXP-WEB19：`session_review_requested/updated` 解析 `{id,sessionId,status,files,summary}` 并回调；缺失 `review` 不抛错；既有 harness/interaction 用例零回归。 | F11；D5 |
| `apps/agent-web/src/components/session/preview/__tests__/PreviewPane.test.tsx` | 修改 | T-RXP-WEB20：`isMobile=true` 文案不再宣称评审仅桌面端；含「移动评审视图」指引；桌面分支零回归。 | F17；PRD 功能点 3 |
| `apps/agent-web/src/components/session/preview/__tests__/ReviewPanel.browser.test.tsx` | 新增 | T-RXP-WEB-B1：375px/窄面板下长 `summary`、长路径文件树、批注汇总不横向溢出（`expectNoHorizontalOverflow`）。 | frontend-testing-architecture §4 |
| `apps/agent-web/src/components/session/preview/__tests__/MobileReviewView.browser.test.tsx` | 新增 | T-RXP-WEB-B2：375px 单屏评审文件下拉、只读长代码 `overflow-x-auto`、提交区与返回按钮均在视口内；`返回会话` 后对话区可见。 | frontend-testing-architecture §4 |
| `apps/agent-web/src/components/session/__tests__/SessionView.review.browser.test.tsx` | 新增 | T-RXP-WEB-B3：375px 当前会话收到评审只出现引导条（不遮挡输入、不出现 3:7 分屏），点击「查看评审」进入单屏；超长文件数文案不溢出。 | frontend-testing-architecture §4 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台会话评审与 agent-api；`admin-web` 无会话评审页面，codegen 仅加载 `contracts/admin-*.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无新增迁移、无索引变更**（`summary` 模型已存在；`cancelReason` 仅扩取值；取消走 `_id + status + userId(+tenant)` 主键 CAS，既有索引足够）。见 §6。 |
| 契约/代码生成 | `contracts/agent-session.graphql` 变更 → agent-api 手写 schema 双写 → `apps/agent-web` 再生成 `generated/*.ts`（L1 门禁）。 |
| 依赖 | 无新增 npm 依赖（服务端复用 Mongoose/既有 SSE；前端复用 Apollo、`ConfirmDialog`、`review-status`）。 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新端口/新服务/新 Redis 频道。 |
| 日志 | `session-review-cancelled`（info：`reviewId`/`sessionId`/`reason=user_cancelled`）、`session-review-cancel-cas-miss`（debug/warn：区分并发竞争）、`session-review-terminal-cas-miss`（warn：超时回读终态）、既有 `push review SSE failed`（warn）。不打印 `summary`/批注正文；字段口径遵循 `contracts/observability.md`，错误进 `err`。 |
| 链路 | 不新增 span；取消复用 GraphQL 请求 span；等待器唤醒只记事件属性。 |
| 环境变量 | **无新增/无变更**（§7.4）。 |
| 发布顺序 | agent-api → agent-web。 |
| 回滚 | 见 §7.2；无数据回滚（`user_cancelled` 行可被旧版本读取，旧前端对未知原因回退原文）。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/session-review-service.test.ts` | 修改 | T-RXP1~6、T-RXP10（映射/取消/CAS 竞争/逐条会话关闭/租户归属） | 提案 §3/§4 |
| `servers/agent-api/src/services/session-preview-tools.test.ts` | 修改 | T-RXP8（`user_cancelled` MCP 回执） | 提案 §2.3 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | T-RXP7（契约↔手写 schema 双写） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/session.test.ts` | 修改 | T-RXP9（cancel resolver） | 提案 §3.1 |
| `apps/agent-web/src/**/__tests__/*` | 新增/修改 | T-RXP-WEB1~20 与 T-RXP-WEB-B1~B3（见 §5） | frontend-testing-architecture |
| `tests/api/src/agent-api/review-experience-polish.test.ts` | 新增 | API-RXP1~18，细则见独立 spec | 独立交付物 |
| `tests/api/src/agent-api/review-experience-polish-support.ts` | 新增 | 复用 `session-review.test.ts` 的 fake controller/MCP relay/SSE 样板与 `internalApi('/internal/tenants')` 团队租户样板，抽出 `createReview`、`cancelReview`、`waitReviewTerminal`、`readReviewDoc`、`seedLegacyReview`、`createTeamWithMembers`；不另写协议 mock | F9/F10；API-RXP17~18 |
| `tests/e2e/src/session-preview.spec.ts` | 修改（1 条黄金路径） | E2E-RXP1：当前会话发起 review → 会话内引导条/自动标签 + 背景展示 → 取消评审 → 终态「已取消/用户取消」 → 侧边栏徽标清零。仅新增 1 条，归入既有 `isolated`。 | frontend-testing-architecture §6 |
| 既有套件 | 回归 | agent-api 全量单测、agent-web unit+browser、`tests/api` 串行全量；重点 `session-review.test.ts`（`summary` 新字段不破坏旧选择集）、`ReviewPanel.test.tsx`（旧提交断言按新防呆回填）、`ReviewCollapseGroup.test.tsx`（徽标/文案）、`HomePage.test.tsx`、`SessionView.split.test.tsx`。 | common-rules Test Pitfalls |
| 领域模型收尾 | 修改 | `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md` L206 迁移编号笔误修正为「迁移 034」；`00-上下文概览.md` 口径陷阱 #9 已含「不可取消」，实现期核对即可；其余无回写则在 PR 描述标注「已核对，无回写」。 | D16 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261214-feat-review-experience-polish-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 契约对齐（T-RXP7）：契约与手写 schema 的 `summary`、`cancelSessionReview` 同现；在契约未改前失败。
  - 服务映射（T-RXP1/2）：`summary` 正常保留、缺省/空串/纯空白 → `null`；当前 `mapReview` 无字段直接失败。
  - 取消状态机（T-RXP3/4）：成功 CAS 写入/唤醒/SSE；终态/不存在/非法 id/越权统一文案。
  - 竞争收敛（T-RXP5/6）：超时 CAS 未命中回读 `user_cancelled`；会话关闭逐条 CAS 只唤醒获胜行。
  - resolver/MCP（T-RXP8/9）：参数透传与错误文案；`user_cancelled` 回执。
  - 前端纯逻辑（T-RXP-WEB1~3）：取消原因中文、状态词、稳定序号。
  - 组件行为（T-RXP-WEB4~20）：背景/防呆/汇总/取消/轮询/截断/文件树/引导条/触达/移动端/徽标/文案/SSE 收口与解析。
  - 真实浏览器（T-RXP-WEB-B1~3）：窄视口无溢出、移动端单屏可用。
- **绿（最小实现）**：一次只满足当前测试。例如先让 `summary` 正常映射通过，再补空白归 null；先让用户取消成功路径通过，再补超时/会话关闭竞争；先让桌面自动开标签通过，再补移动端仅引导条与深链接管。
- **重构（全绿后）**：
  - 状态/取消原因集中 `review-status.ts`，`ReviewPanel`/`MobileReviewView`/侧边栏禁止第二套映射。
  - 评审终态竞争集中 `SessionReviewService` 三个入口（`submit` / `cancel` / `cancelBySession` / `timeoutReview`），由 CAS 成功方统一负责「唤醒 + SSE」。
  - 用户级 SSE 集中 `MainLayout` + `user-event-bus`；`SessionView` / `WorkflowInstancePage` 只订阅，不再各自建连。
  - 标签序号集中 `stores/preview.ts`；`PreviewTabBar` 只渲染。
  - 文件读取复用 `useSessionFileContent`；移动端不复制 Monaco/iframe。
- **状态语义回填断言**（common-rules Test Pitfalls）：
  - `ReviewWaitResult` 扩 `user_cancelled` 后回填 `session-preview-tools.test.ts` 与既有 `T-SPT5` 文案。
  - `cancelBySession` 从 `updateMany` 改逐条 CAS 后，`T-SR5` 的 mock（`SessionReview.updateMany`）必须改为 `findOneAndUpdate` 序列；否则既有用例会假绿/假红。
  - `SessionReviewData` 增 `summary` 后回填所有 fixture（至少 `ReviewPanel.test.tsx` 的 `pendingReview()`）；`GET_SESSION_REVIEWS` 增 `sessionId/files` 后回填 `SessionView.split.test.tsx` 的 SSE 载荷与 `reviewStatuses` 结构。
  - `ReviewCollapseGroup` 徽标上线后，旧断言「无数量徽标」必须改写为「有徽标且 20+ 口径」。
  - `PreviewReviewTab` 增 `reviewOrdinal` 后，所有直接构造 tab 的测试 fixture 需补字段（或用 `openReview` 生成）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划不新增聚合/上下文；实现期以**代码 > 契约 > 领域模型文档**核对以下 8 条，发现偏差在本分支回写：

1. **聚合与状态机**：`SessionReview` 状态为 `PENDING / APPROVED / REJECTED / COMMENTED / CANCELLED`；用户取消是 `PENDING → CANCELLED(user_cancelled)`，不新增中间态 → 对应 `models/session-review.ts`、`session-review-service.ts`（F1/F3）。
2. **单终态不变量**：提交、用户取消、超时、会话关闭四条路径共享 `{_id,status:'PENDING'}` CAS，仅一个写入终态；例如提交与取消竞争时，失败方返回 `Review not found or already resolved`，不得二次写入 → 对应 `submit` / `cancel` / `timeoutReview` / `cancelBySession`（F4/F5/F6；D11）。
3. **等待器与 MCP 回执**：终态获胜方负责 `wakeWaiter` 与 `session_review_updated`；MCP 取消回执统一 `{cancelled:true, reason}`，原因取值 `timeout | session_closed | user_cancelled` → 对应 service + `session-preview-tools.ts`（F7/F9）。
4. **`summary` 对外口径**：可空纯文本，未提供/纯空白为 `null`；随 `mapReview` 同时进入 GraphQL、SSE、MCP 创建回执；仅展示不执行 → 对应 `mapReview` 与契约（F2；D9）。
5. **归属与租户边界**：`userId` 为主键、`tenantId` 由 `applyTenantScope` 辅助；用户取消与提交同样受 `userOwnedFilter` 约束，不放宽为同租户互见/互操作 → 对应 `cancel`（D12；F4/F5）。
6. **SSE 事件事实源**：`session_review_requested` / `session_review_updated` 的 `data.review` 恒含 `id/sessionId/status`，并含可空 `summary`；事件仍是用户级，不新增服务端按会话订阅 → 对应 `notify` + openapi（F10；D4/D5）。
7. **前端呈现边界**：Review 状态词/状态色/取消原因唯一来源 `review-status.ts`；多评审编号是会话级临时 UI 状态，不落库；文件树折叠是视图偏好，不持久化 → 对应 `review-status.ts` / `stores/preview.ts` / `ReviewPanel`（F18/F19；D8/D10）。
8. **权限句核对**：`00-上下文概览.md` 口径陷阱 #9 已含「同租户其他成员不可读、不可提交、不可取消」，与 `cancelSessionReview` 的 `userOwnedFilter` 约束一致；`01-聚合与实体.md` 的迁移编号修正为 034（D16）。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若实现严格按上述口径落地且无偏差，在 PR 描述说明「已核对，无回写」。

## 5. 测试矩阵

> 命名空间 **RXP**（Review eXPerience Polish）：`T-RXP*` 后端单测、`T-RXP-WEB*` 前端 unit、`T-RXP-WEB-B*` 真实浏览器、`API-RXP*` API 集成、`E2E-RXP*` 全栈黄金路径；全仓检索 `RXP` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit（agent-api） | T-RXP1 | `mapReview.summary` | 正常字符串原样保留；`undefined/null` → `null`；不把多行内容压平 |
| unit（agent-api） | T-RXP2 | 空白 `summary` | `''` / `'   '` / `'\n'` → `null`；前端不渲染背景区 |
| unit（agent-api） | T-RXP3 | 用户取消成功 | CAS 条件含 `_id/status:PENDING/userId(+tenant)`；写 `CANCELLED/user_cancelled/resolvedAt`；等待器 `{cancelled,user_cancelled}`；SSE `session_review_updated` 终态 |
| unit（agent-api） | T-RXP4 | 取消 CAS 未命中 | 已终态/不存在/非法 id/他人评审 → 同一文案 `Review not found or already resolved`；零写入、零 SSE |
| unit（agent-api） | T-RXP5 | 超时与用户取消竞争 | 超时 CAS 未命中 → 回读 `CANCELLED/user_cancelled` 并以该原因唤醒；不得返回 timeout；已由胜者唤醒时幂等 |
| unit（agent-api） | T-RXP6 | 会话关闭逐条 CAS | 仅成功行写 `session_closed`、唤醒、推送；失败行（已被用户取消/提交）零副作用；部分成功计数正确 |
| unit（agent-api） | T-RXP7 | 契约↔手写 schema | `summary: String`、`cancelSessionReview(id: ID!): SessionReview!`、`user_cancelled` 注释双写同现；旧字段不破坏 |
| unit（agent-api） | T-RXP8 | MCP 取消回执 | `{cancelled:true,reason:'user_cancelled'}`；`isError` 缺省 false；timeout/session_closed 不回归 |
| unit（agent-api） | T-RXP9 | cancel resolver | 未认证拒绝；透传 `currentUser.id`/id；错误文案原样；成功返回终态 |
| unit（agent-api） | T-RXP10 | 租户/归属 | 工作区上下文下 CAS 过滤含 `userId + tenantId`；他人 id 不泄露存在性 |
| unit（agent-web） | T-RXP-WEB1 | 状态单一来源 | `user_cancelled` → 「用户取消」；PENDING「待审查」；未知原因回退原文 |
| unit（agent-web） | T-RXP-WEB2 | 评审标签序号 | `nextReviewOrdinal` 单调递增；幂等打开不新增；关闭最大序号后新 id 继续递增（不回落 #1）；关闭后重开同 reviewId 复用原号；按 session 隔离 |
| unit（agent-web） | T-RXP-WEB3 | 标签文案 | 单评审 `变更审查 #1`；多评审 `#1/#2`；关闭 #1 后 #2 仍 #2 |
| unit（agent-web） | T-RXP-WEB4 | 评审背景 | 有值默认展开且完整（不截断）；可折叠/展开；空白不渲染；纯文本不执行 HTML |
| unit（agent-web） | T-RXP-WEB5 | 防呆与汇总 | 0 批注 + 空意见 → 驳回/仅评论禁用 + 提示；填意见或加批注后恢复；通过始终可用；N/M 与 `fileReviews` 一致 |
| unit（agent-web） | T-RXP-WEB6 | 取消评审 | PENDING 展示入口；确认文案含后果；成功后终态/中文原因；失败 toast + 刷新且状态不变；终态无入口 |
| unit（agent-web） | T-RXP-WEB7 | 轮询收敛 | PENDING `pollInterval=15000`；终态 `pollInterval=0`；命中 `reviewId` 的刷新信号触发 `refetch`，其他 id 不触发 |
| unit（agent-web） | T-RXP-WEB8 | 截断提示 | Markdown/HTML/Code 三态均收到 `truncated` 并渲染提示；非截断不渲染 |
| unit（agent-web） | T-RXP-WEB9 | 文件树 | 可折叠/展开且有恢复入口；文件项 `title` 为完整路径；折叠后内容区仍可用 |
| unit（agent-web） | T-RXP-WEB10 | 引导条组件 | 文件数文案、查看/稍后回调、单条 dismiss、无 PENDING 不渲染 |
| unit（agent-web） | T-RXP-WEB11 | 当前会话触达 | 当前会话 PENDING 事件 → 桌面打开标签并激活 + 引导条；非当前会话不打开；「稍后处理」隐藏但入口可再触达；关闭标签回退原布局 |
| unit（agent-web） | T-RXP-WEB12 | 移动端深链/返回 | `?review=` 移动端进入单屏、无 3:7 分屏；`返回会话` 恢复对话与输入；桌面仍走临时分屏 |
| unit（agent-web） | T-RXP-WEB13 | 移动评审 | 文件下拉切换、只读（无批注工具栏）、三态截断提示、无批注时驳回/仅评论禁用、填写后可提交、通过可用、取消确认、终态展示 |
| unit（agent-web） | T-RXP-WEB14 | 侧边栏徽标 | PENDING 数徽标；20 条显示 `20+`；0 条整行隐藏；PENDING 副标题「待审查」 |
| unit（agent-web） | T-RXP-WEB15 | 首页文案/深链 | 「待审查：」；点击导航到 `/sessions/:id?review=:id` |
| unit（agent-web） | T-RXP-WEB16 | 事件总线 | 订阅/取消、同事件多监听、不同事件隔离、监听器异常不阻断 |
| unit（agent-web） | T-RXP-WEB17 | MainLayout SSE 收口 | 仅一次 `useUserEventStream`；review 事件广播 + `refetch`；interaction 广播；缺 `review` 载荷不抛错 |
| unit（agent-web） | T-RXP-WEB18 | WorkflowInstance 订阅 | 不再直接建 SSE；订阅 `session-interaction` 后 `refetch`；卸载取消订阅 |
| unit（agent-web） | T-RXP-WEB19 | SSE 解析 | `session_review_requested/updated` 解析 `{id,sessionId,status,files,summary}`；既有 harness/interaction 零回归 |
| unit（agent-web） | T-RXP-WEB20 | 移动端文案 | `PreviewPane isMobile` 不再宣称评审仅桌面端，给出移动评审视图指引 |
| browser（agent-web） | T-RXP-WEB-B1 | 桌面评审溢出 | 375px/窄面板长背景、长路径、汇总不横向溢出 |
| browser（agent-web） | T-RXP-WEB-B2 | 移动单屏评审 | 375px 下拉/长代码/提交区/返回按钮在视口内；返回后对话可见 |
| browser（agent-web） | T-RXP-WEB-B3 | 移动触达 | 375px 仅引导条、不遮挡输入；点击进入单屏；超长文案不溢出 |
| API 集成 | API-RXP1~18 | 真实 HTTP/GraphQL/SSE/MCP/DB | 见独立 spec §4（含团队租户 `x-workspace-id` 与同用户跨租户隔离） |
| E2E | E2E-RXP1 | 当前会话触发 → 取消 → 徽标清零 | 现有 `session-preview.spec.ts` 追加 1 条；仅验跨服务黄金闭环，不穷举 UI |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

复用既有 `sessionreviews` 集合，**无 schema 迁移、无新增索引**（提案 §4.1）：

| 字段 | 类型 | 本次变化 | 说明 |
|---|---|---|---|
| `userId` / `tenantId` / `sessionId` / `controllerId` | ObjectId | 不变 | 归属；`tenantId` 由 `applyTenantScope` 辅助 |
| `files` | 子文档[] | 不变 | `{path, absPath}` |
| `summary` | String | **对外暴露** | 模型已存在；本次补 `mapReview`/GraphQL/SSE/前端展示 |
| `status` | String | 不变 | `PENDING/APPROVED/REJECTED/COMMENTED/CANCELLED` |
| `fileReviews` | Mixed | 不变 | `{file: ReviewComment[]}` |
| `comment` | String | 不变 | 总体意见 |
| `cancelReason` | String | **新增取值** | `timeout/session_closed/user_cancelled`；数据库无枚举约束 |
| `resolvedAt` | Date | 不变 | 终态时间 |

### 6.2 迁移执行顺序

- **本需求零迁移**：不新增 `servers/agent-api/src/migrations/*`，不改 `index.ts` 注册。
- **既有迁移顺序保持不变**：`023-valut-foundations` → `023-session-reviews` → `034-session-review-tenant-backfill`（`index.ts` 既有注册顺序）。`023-session-reviews` 幂等创建 `{userId,status,createdAt}` 与 `{sessionId,status}`；`034` 幂等对齐 `tenantId`。
- **新环境**：由既有 runner 自动执行；实现/验收只需确认迁移记录存在与两索引存在，不手工执行。
- **存量数据**：`summary` 缺失按 `null`（前端不占位）；`cancelReason` 旧值 `timeout/session_closed` 不变；`user_cancelled` 为新增字符串，旧代码读取不报错。
- **索引判断**：取消 CAS 走 `_id + status + userId(+tenant)` 主键/索引前缀，既有索引足够；不新增 `{userId,status,resolvedAt}`（终态排序窗口限制已在注释说明，非本需求）。

### 6.3 缓存与前端状态

- **Apollo InMemoryCache**：`SessionReview.id` 归一化；提交/取消成功后用 mutation 返回值 + `refetchQueries`（`DocumentNode`）收敛。
- **会话级预览 store**：Review 标签、激活态、稳定序号均在 `getPreviewStore(sessionId)` 内维护，会话销毁清理；不跨会话泄漏。
- **模块级事件总线**：仅内存 pub/sub，不引入 Redis/全局 store/第二套轮询；`MainLayout` 单连接是唯一事件入口。
- **轮询**：评审详情仅 PENDING 15s 兜底；终态立即停止；会话评审列表保留 15s 兜底以发现漏掉的 SSE（`notifyOnNetworkStatusChange:false`，不卸载表单）。

## 7. 上线单

### 7.1 发布步骤

1. **CI 门禁**：`pnpm --dir apps/agent-web run graphql:check`、`pnpm --dir apps/agent-web run build`、`pnpm --dir apps/agent-web test`、`pnpm --dir servers/agent-api test`、`pnpm --dir servers/agent-api run build`、`pnpm --dir tests/api test`（串行）。
2. **契约与代码生成**：确认 `contracts/agent-session.graphql` / `openapi.yaml` 与 `generated/*.ts` 同提交，无手改生成物。
3. **迁移检查**：确认 `023-session-reviews`、`034-session-review-tenant-backfill` 已在目标环境执行；本需求不新增迁移。
4. **后端发布**：部署 `agent-api`（新字段/新 mutation，向后兼容）。旧前端可继续工作。
5. **后端冒烟**：用 GraphQL 查询 `sessionReview(id){summary cancelReason}`；对一条测试 PENDING 调用 `cancelSessionReview`，确认 `CANCELLED/user_cancelled`；SSE 收到 `session_review_updated`；MCP `review` 等待器返回 `{cancelled:true,reason:'user_cancelled'}`。
6. **前端发布**：部署 `agent-web`（新查询/新交互）。**禁止新前端先于新后端上线**。
7. **前端冒烟**：当前会话触发 review → 引导条/自动标签；背景展示；空反馈拦截；取消 → 中文终态；移动端 375px 单屏评审可提交/取消/返回；侧边栏徽标与首页文案。
8. **观察窗口**：发布后 30 分钟内观察 GraphQL 错误率、`Review not found or already resolved` 比例、SSE 断连/推送失败日志、MCP review 等待时长。

### 7.2 回滚方案

- **触发条件**：新前端查询报错（`summary`/`cancelSessionReview` 不存在）、取消导致误终态、SSE 触达风暴、移动端评审不可用。
- **顺序**：先回滚 `agent-web` 到上一版本，再视情况回滚 `agent-api`。**不得在新前端在线时单独回滚后端**（旧后端无 `summary` 字段，新前端查询会失败）。
- **数据兼容**：无需数据回滚。`user_cancelled` 行在旧后端可被读取（String 字段），旧前端对未知原因回退原文；终态不会被反向改写。
- **临时止血（可选）**：若仅取消入口异常，前端可通过关闭取消入口（代码回滚/构建开关）止血，保留背景/移动端能力；后端 CAS 修复不可用开关替代。

### 7.3 监控告警

| 信号 | 来源 | 告警建议 |
|---|---|---|
| GraphQL 错误率 | agent-api 访问日志/网关 | 5xx/`errors` 比例较基线翻倍告警；重点看 `Review not found or already resolved` 是否异常升高（可能前端状态漂移） |
| 取消 CAS 未命中 | `session-review-cancel-cas-miss` | 短时大量 warn 说明重复点击/状态漂移；结合前端 toast 与轮询分析 |
| 终态竞争 | `session-review-terminal-cas-miss` | 偶发 debug/warn 正常；持续升高检查会话关闭批量取消与用户取消并发 |
| SSE 推送失败 | 既有 `push review SSE failed` | 按用户维度聚合；持续失败检查 Redis/连接生命周期 |
| MCP review 等待 | 既有工具调用日志/时长 | 用户取消后等待仍超 30min 视为回归（检查唤醒路径） |
| 前端异常 | `src/lib/logger.ts`（生产静默，采样开启） | SSE 重连、`refetch` 失败、评审详情请求错误 |

不新增指标/看板；若后续接入 OTel，取消复用请求 span 属性 `review.id`/`review.cancel_reason`（不新增跨度）。

### 7.4 环境变量清单

| 变量 | 变化 | 说明 |
|---|---|---|
| `MCP_REVIEW_TIMEOUT_MS` | 不变 | Review MCP 等待上限，默认 `1_800_000`；本需求不改默认/语义 |
| `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` / `MONGODB_URI` / `REDIS_URL` | 不变 | 仅 `tests/api` 使用 |
| 前端 `VITE_*` | 不变 | 无新增开关 |
| 部署 env | 不变 | 无新端口/新服务/新频道 |

### 7.5 兼容性

- **旧前端 + 新后端**：兼容；旧前端不查 `summary`、不调 `cancelSessionReview`；新 SSE 字段被忽略。
- **新前端 + 旧后端**：不兼容；发布顺序强制后端先行。
- **旧数据**：`summary=null` 不占位；`cancelReason=timeout/session_closed` 中文标签不变。
- **多端**：桌面/窄屏/移动同一状态词与取消原因；移动端不支持逐行批注，但可完成阅读与总体结论。

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实（实现前核对，作为任务依据）

| # | 位置 | 事实 | 对本计划的影响 |
|---|---|---|---|
| F1 | `servers/agent-api/src/models/session-review.ts` | `summary` 已落库；`status` 五态；`cancelReason` 为 String（注释仅 timeout/session_closed） | 无需迁移；只需补注释与映射 |
| F2 | `session-review-service.ts` `mapReview` | 未映射 `summary`/`sessionTitle`；SSE 与 GraphQL 共用该映射 | 单点补 `summary` 即全链路透传 |
| F3 | `createForMcp` | 落库 `summary: input.summary ?? undefined`，随后用 `mapReview` 推 `session_review_requested` | 事件载荷自动获得 `summary`（修 F2 后） |
| F4 | `submit` | `findOneAndUpdate({_id,status:PENDING,...userOwnedFilter})`；未命中统一文案；命中后唤醒 + 通知 | 取消应完全复用该 CAS/错误/唤醒形态 |
| F5 | `cancelBySession` | 先 `find` PENDING，再 `updateMany`，随后对**所有先读行**唤醒/通知，未校验逐行 CAS 结果 | 并发用户取消时可能错误地以 `session_closed` 唤醒/推送；必须改逐条 CAS（D11） |
| F6 | `timeoutReview` | CAS 未命中仍 `wakeWaiter(timeout)` | 与用户取消竞争时可能把等待器解析为 timeout；必须回读真实终态（D11） |
| F7 | `ReviewWaitResult` | 取消原因联合仅 `timeout \| session_closed` | 需扩 `user_cancelled`，MCP 回执自然透传 |
| F8 | 契约/手写 schema/resolver | 无 `summary`、无 `cancelSessionReview` | 契约先行任务来源 |
| F9 | `session-preview-tools.ts` | 工具 schema 已含 `summary`；取消回包 `{cancelled:true,reason}`；30min 等待 | 无需改协议，只需扩 reason 与测试 |
| F10 | `session-review-service.ts` `notify` | `pushToUser(userId,{type,data:{review}})` | SSE 用户级事实源；不新增频道 |
| F11 | `useUserEventStream.ts` | `onSessionReview` 类型仅 `{id,status}`，解析时强转 | 需补 `sessionId/files/summary`，否则前端无法判当前会话/展示文件数 |
| F12 | `MainLayout.tsx` / `SessionView.tsx` / `WorkflowInstancePage.tsx` | 三处各自调用 `useUserEventStream`（三条 SSE 连接） | 必须收口到 `MainLayout` 单连接 + 事件总线（D4） |
| F13 | `sidebar/review-refresh.ts` | 监听器无参数，仅广播「刷新」 | 需扩展 payload（reviewId/status/sessionId/files/summary）以支持精准刷新与引导条 |
| F14 | `MainLayout.tsx` | `onSessionReview` 只 `refetch` + 广播，不向 `SessionView` 传递 review | 当前会话触达需事件总线；不能靠路由 props |
| F15 | `SessionView.tsx` 深链 | `?review=` 统一 `openReview` + chat 态临时分屏（horizontal/vertical） | 移动端需分支为单屏接管（D1/D14） |
| F16 | `SessionView.tsx` 布局 | 垂直分屏 `grid-rows-[3fr_7fr]` | 移动端若走该布局会挤压对话；移动评审必须全屏（D1） |
| F17 | `PreviewPane.tsx` | `isMobile` 时整面板拦截「桌面端专属功能」 | 当前移动端评审死路来源；需文案修正 + 深链分支 |
| F18 | `PreviewTabBar.tsx` / `stores/preview.ts` | 所有 Review 标签硬编码「变更审查」；`PreviewReviewTab` 无序号 | 需稳定 ordinal（D10） |
| F19 | `ReviewPanel.tsx` / `review-status.ts` | 面板本地 `STATUS_BADGES`（PENDING「待评审」）并直接展示英文 `cancelReason`；`review-status` 无 `user_cancelled` | 需删本地映射、补徽标 classes 与中文原因（D8） |
| F20 | `ReviewPanel.tsx` | `pollInterval: 15_000` 无条件 | 终态仍轮询；需按状态停（D6） |
| F21 | `ReviewPanel.tsx` | 提交按钮仅 `disabled={submitting}`；无汇总 | 需空反馈防呆 + 计数（D12） |
| F22 | `ReviewPanel.tsx` | 文件树 `w-48` 固定、无折叠；仅文件名 `truncate` 无 `title` | 需折叠/恢复 + 完整路径提示 |
| F23 | `ReviewPanel.tsx` | Markdown/HTML 未传 `truncated`，但两者组件已支持该 prop；Code 已传 | 三态截断提示只需补传参 |
| F24 | `graphql/preview.ts` | `GET_SESSION_REVIEW` 无 `summary`；`GET_SESSION_REVIEWS` 仅 `id/status`；submit 返回无 `summary` | 需改选择集 + 加 cancel 文档 |
| F25 | `home.ts` / `resolvers/home.ts` | `homeOverview.sessionReviews` 走 `listByUser` 默认上限 20、PENDING 在前；侧边栏消费该数据 | 徽标上限 20 的来源（D7） |
| F26 | `ReviewCollapseGroup.tsx` | 收纳行无数量徽标；PENDING 副标题硬编码「等待审查」 | 需徽标 + 状态词统一 |
| F27 | `HomePage.tsx` | 待处理卡文案「待评审：」 | 统一「待审查：」 |
| F28 | `ReviewCollapseGroup.tsx` | 条目深链 `/sessions/:id?review=:id` 已存在 | 移动端可直接复用，无需新路由 |
| F29 | `session-review-service.test.ts` | T-SR5 mock `SessionReview.updateMany`；T-SR1 未断言 summary | 改逐条 CAS 后必须回填测试 mock |
| F30 | `session-preview-tools.test.ts` | T-SPT5 仅 timeout；MCP mock service 无 cancel | 需补 `user_cancelled` 用例 |
| F31 | `ui/confirm-dialog.tsx` | 已有 `ConfirmDialog`（标题/描述/确认/loading） | 桌面与移动取消统一复用，不新建弹窗组件 |
| F32 | `MarkdownPreview.tsx` / `MarkdownContent.tsx` | `MarkdownPreview` 声明 `readOnly?: boolean` 但**未解构/未使用**，`onConfirm` 必填，且无条件渲染「批注模式」「确认回传」、`AnnotationPopup`、`AnnotationList` 与批注输入区；`MarkdownContent` 仅 `{content, annotate}`，`annotate={false}` 即纯只读、无批注 UI | 移动端**不得复用 `MarkdownPreview`**（不能改义 `readOnly`，否则破坏桌面 Markdown 批注）；改为 `MarkdownContent annotate={false}` + 外层截断条（D3） |
| F33 | `SessionView.tsx` L404-416 | `GET_SESSION_REVIEWS` 通过 `as never` 强转使用 `onCompleted`；当前 `@apollo/client@^4.1.9` 已移除 `useQuery` 的 `onCompleted`，生产运行时不会触发（存量测试因 mock 手动调用才通过）；文件当前未引入 `useIsMobile`，未设 `notifyOnNetworkStatusChange:false` | 必须改为 `data` + `useEffect` 同步，否则断线兜底/重入引导条静默失效；同时补 `useIsMobile()` 与测试回填（D5/D14） |
| F34 | `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md` L206 | 文档写「由迁移 033 幂等对齐 `tenantId`」，实际对应 `034-session-review-tenant-backfill.ts`（033 是 workgroup worktree backfill） | 文档笔误，随本分支修正为「迁移 034」（D16） |

### 8.2 计划期裁决

| # | 问题 | 裁决 | 理由/落点 |
|---|---|---|---|
| D1 | 移动端当前会话收到评审是否自动切单屏 | **不自动**。仅展示顶部引导条，用户点「查看评审」或从侧边栏/首页深链进入才全屏 | 避免遮挡对话输入；符合移动端极简核心规范；§3.3 `SessionView` |
| D2 | 移动端是否提供「取消评审」 | **提供**，与桌面共用 `ConfirmDialog` 与 `cancelSessionReview` | PRD §3.4 页面元素表已列；不提供会造成移动端无法结束评审；§3.3 `MobileReviewView` |
| D3 | 移动端内容渲染 | Markdown 用 `MarkdownContent annotate={false}`（纯只读，无批注工具栏）；代码/HTML 用轻量 `<pre>`（可横向滚动），不挂 Monaco/iframe/拾取器；三态统一消费 `useSessionFileContent.truncated` 并渲染截断条 | `MarkdownPreview.readOnly` 未禁用批注（F32），不能误用；满足只读阅读、性能与 PRD 截断一致性 |
| D4 | 用户级 SSE 收口方式 | `MainLayout` 唯一 `useUserEventStream`；新增 `lib/user-event-bus.ts`；`SessionView`/`WorkflowInstancePage`/侧边栏只订阅 | 消除三条连接与重复刷新；不新建 Provider/全局 store |
| D5 | 内部刷新信号载荷 | 扩展为 `{reviewId,sessionId,status,files,summary,cancelReason?}`；`GET_SESSION_REVIEWS` 补 `sessionId/files` 作为断线/重入兜底 | 满足引导条「N 个文件」与按 reviewId 精准刷新；旧监听忽略参数仍兼容 |
| D6 | 轮询策略 | 评审详情仅 PENDING 15s；终态 0；会话评审列表保留 15s 兜底且 `notifyOnNetworkStatusChange:false` | PRD 成功标准「终态不轮询」指详情；列表兜底用于发现漏事件 |
| D7 | 侧边栏徽标上限 | `pendingCount >= 20` 显示 `20+`，否则显示实际数；`aria-label` 说明服务端上限 20 | 不新增计数查询；避免把 20 误报为真实总数 |
| D8 | 状态词/取消原因 | 唯一来源 `review-status.ts`；PENDING「待审查」；`user_cancelled`「用户取消」；未知原因回退原文 | PRD 展示一致性；删除 `ReviewPanel` 第二套映射 |
| D9 | `summary` 空值处理 | `mapReview` 对 `trim()===''` 返回 `null`，否则保留原文；前端再做防御性 trim 判断 | 单点保证 GraphQL/SSE/MCP/前端一致；不截断、不改写正文 |
| D10 | 多评审编号 | `PreviewState` 维护 `nextReviewOrdinal`（初值 1）+ `reviewOrdinals`（reviewId→序号）；新 id 取当前值并递增；关闭最大序号后新 id 继续递增（不回落）；关闭后重开同 reviewId 复用原号；标签 `变更审查 #N`；关闭不重排 | 编号在同一 session store 生命周期内稳定；不落库（会话级 UI 状态） |
| D11 | 终态竞争唤醒 | 提交/取消/超时/会话关闭均以 CAS 成功方负责唤醒与 SSE；超时 CAS 未命中回读真实终态；`cancelBySession` 逐条 CAS | 修复 F5/F6 的错误原因/重复终态；符合领域「仅一个终态写入」 |
| D12 | 空反馈拦截位置 | **前端交互拦截**；API 保持兼容，不新增服务端拒绝 | 提案 §5.1 决策；自动化调用仍可用 |
| D13 | 取消错误码 | 复用 `Review not found or already resolved`，不新增枚举 | 与提交同口径，避免前后端第二套判定 |
| D14 | 移动端深链 | `?review=` 在移动端直接全屏 `MobileReviewView`；`返回会话` 清空视图状态；查询参数仍在消费后 `replaceState` 清除 | 复用既有深链；不新增路由；避免 3:7 分屏 |
| D15 | 引导条消失语义 | 「稍后处理」仅隐藏当前条；重入会话若仍 PENDING 则从兜底查询恢复引导条，但不自动打开标签 | 满足「不丢失入口」且不反复抢占布局 |
| D16 | 文档收尾 | 领域模型口径陷阱 #9「不可取消」已含，实现期核对即可；修正 `01-聚合与实体.md` L206「迁移 033」→「迁移 034」；PRD 两处技术词（「评审详情轮询」→「后台定时刷新」、「DOM 元素拾取」→「页面元素拾取」）列入同 PR 文档收尾，不改验收口径 | 审核建议 6；实现计划不改变产品行为 |

## 9. 验收 checklist

### 9.1 契约与服务端

- [ ] `contracts/agent-session.graphql` 含 `SessionReview.summary` 与 `cancelSessionReview(id: ID!): SessionReview!`，手写 schema 双写一致，`graphql:check` 通过。
- [ ] `sessionReview` / `sessionReviews` / `homeOverview.sessionReviews` / SSE 载荷均含 `summary`；纯空白为 `null`。
- [ ] `cancelSessionReview` 仅 PENDING 成功；终态/不存在/越权/非法 id 返回统一文案；成功写 `CANCELLED/user_cancelled/resolvedAt`。
- [ ] 提交、取消、超时、会话关闭竞争时仅一个终态；SSE 与 MCP 等待器原因与 DB 一致（无 timeout/user_cancelled 错配）。
- [ ] MCP `review` 在用户取消后返回 `{cancelled:true,reason:'user_cancelled'}` 并结束等待。
- [ ] 无新增迁移/索引，`023-session-reviews` 与 `034-session-review-tenant-backfill` 仍按既有顺序执行。

### 9.2 桌面端

- [ ] 当前会话收到新 PENDING 评审：1s 内自动打开标签并出现引导条；纯对话布局临时展开，关闭最后一个评审标签后回退原布局且不改写偏好。
- [ ] 引导条展示「Agent 请求你评审 N 个文件」；「查看评审」打开对应标签；「稍后处理」隐藏但重入仍可见。
- [ ] 评审背景完整展示、默认展开、可折叠；空白不占位；纯文本不执行 HTML。
- [ ] 空批注 + 空意见时「驳回/仅评论」禁用并提示；填写意见或加批注后恢复；「通过」不受限；汇总 N/M 与文件树一致。
- [ ] 取消入口仅 PENDING；二次确认含后果；成功中文「已取消/用户取消」；失败可重试且状态不变。
- [ ] 评审详情仅 PENDING 刷新；终态停止；状态变化无需手动刷新；多评审标签 `#1/#2` 稳定；关闭不重排。
- [ ] Markdown/HTML/Code 三态截断提示；文件树可折叠/展开；长路径悬浮可见完整路径；状态词与侧边栏一致。

### 9.3 移动端

- [ ] 侧边栏 Review 条目点击直接进入单屏评审，无「桌面端专属功能」死路。
- [ ] 可切换文件、只读阅读、提交通过/驳回/仅评论；逐行批注提示桌面端且不阻断结论。
- [ ] 空意见时驳回/仅评论禁用并提示；通过可用。
- [ ] 可取消评审（二次确认）并展示终态/中文原因。
- [ ] 「返回会话」恢复对话与输入；当前会话收到评审只出现引导条，不遮挡输入、不落入 3:7 分屏。
- [ ] 375px 无横向溢出；长路径/长代码/长背景可读。

### 9.4 侧边栏与首页

- [ ] Review 收纳行展示 PENDING 数量徽标；评审完成/取消后减少；归零整行隐藏；20 条显示 `20+`。
- [ ] 首页待处理卡文案「待审查：」；点击进入 `?review=` 深链，移动端直达单屏。
- [ ] SSE 收口后仅一条用户级连接；`SessionView`/`WorkflowInstancePage` 不再各自建连；断线 15s 内兜底可见。

### 9.5 质量门禁

- [ ] `pnpm --dir apps/agent-web run graphql:check`、`build`、`test` 全绿。
- [ ] `pnpm --dir servers/agent-api test`、`build` 全绿。
- [ ] `pnpm --dir tests/api test` 串行全绿（含 API-RXP1~18）。
- [ ] E2E-RXP1 通过；既有 `session-preview.spec.ts` 用例零回归。
- [ ] 领域模型核对完成（`00-上下文概览.md` 已含「不可取消」，`01-聚合与实体.md` 迁移编号已修正为 034），PR 描述列出受影响文档。

## 10. 命令参考

```bash
# 服务编排（仅 Aspire）
aspire start
aspire describe agent-api
aspire wait agent-api controller-api

# 契约与前端静态门禁
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run test

# 后端单测/构建
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# API 集成（串行；禁止与 e2e 并行同一套服务）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/review-experience-polish.test.ts

# E2E（仅 1 条黄金路径）
pnpm --dir tests/e2e test -- session-preview
```

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261214-review-experience-polish.md]]
- 关联技术提案：[[../proposals/20261214-feat-review-experience-polish.md]]
- 独立 API spec：[[20261214-feat-review-experience-polish-api-spec.md]]
- 关联 Issue：[Deliay/z-agent-gear#759](https://github.com/Deliay/z-agent-gear/issues/759)
- 既有 Review 设计：[[20261130-feat-review-module-optimization/proposal-review-module-optimization-contract.md]]、[[20261130-feat-review-module-optimization/proposal-review-module-optimization-frontend.md]]、[[20261105-feat-session-interaction-content-preview.md]]
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../frontend-testing-architecture.md]]、[[../ui-ux-standards.md]]
- 移动端规范：[[../design/20261130-mobile-minimal-core-spec.md]]
