---
description: 工作组稳定性与耐用性加固（Issue #763）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：投递方式枚举与默认 QUEUE、状态×投递方式矩阵复用会话待发队列与运行中纠偏（idling 入队后立即尝试派发、creating/connecting/disconnected/ended 跳过、MCP 读工具剥离 delivery）、成员状态机 per-member 互斥 + sessionId 作用域 CAS（含 FAILED→CREATING 清旧 sessionId、CREATING→FAILED 保留本次 sessionId 与激活前会话存活校验）、Worktree 销毁先收敛 DESTROYED 与 ACTIVE 组编排者副本保护、读侧 cleanupRetryable 单一口径与前端「在飞轮询 / 可重试」双判据、workgroupSummaries 固定 3 查询汇总读模型与侧边栏三处主动刷新迁移；含 F1~F45 代码事实核对、D1~D29 计划期裁决、T-WGSTB*/API-WGSTB*/T-WGSTB-WEB* 测试矩阵与上线单
type: Permanent
---

# 工作组稳定性与耐用性加固 - 实现计划

**功能名称**：工作组稳定性与耐用性加固（消息投递 · 成员状态 · Worktree 清理 · 列表性能，Issue #763）
**关联提案**：[[../proposals/20261213-feat-workgroup-stability-hardening.md]]
**关联 PRD**：[[../../product/draft/20261213-workgroup-stability-hardening.md]]
**计划版本**：v1.0
**创建日期**：2026-12-13
**feat-branch**：`feature/20261213-workgroup-stability-hardening`
**主 PR**：[Deliay/z-agent-gear#804](https://github.com/Deliay/z-agent-gear/pull/804)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：本计划**不新增/不修改** `docs/knowledges/domain` 领域事实。上游节点已同步 `C0-工作群组/00-上下文概览.md`（不变量 9 / 23 / 24、口径陷阱 23~28）、`C0-工作群组/01-聚合与实体.md`（`WorkgroupMessage.delivery`、`cleanupRetryable`、`WorkgroupSummary`）、`50-会话与交互/00-上下文概览.md`、`02-上下文地图.md`（§3.11 分级投递链路）、索引与 `D0-渠道集成/00-上下文概览.md`。实现期以代码为准核对 §4.2 的 6 条口径，发现偏差在本分支回写。

> 本计划是 [[../proposals/20261213-feat-workgroup-stability-hardening.md]]（技术方案，PR #804 评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。
>
> **评审待确认事项处置**：上轮审核的 3 项待确认事项在本计划落地为裁决——① `ACTIVE` 组 `@orchestrator` 独立副本：单行 `INVALID_STATE`、批量计入 `skipped`、Worktrees 页签禁用且不计入「全部强制销毁」计数（**D14/§3.2/§3.3**）；② 领域模型 Mermaid 边标签与版本号收尾与本次实现同分支提交（**D23/§3.5**）；③ `REVERT_IN_PROGRESS` 按「已入队延迟派发」记 `info` 不误报失败（**D24/§3.2**）。
>
> **返工修订（本轮 5 项阻断问题）**：① MCP 读工具剥离 `delivery` 落到**服务层投影**（`mapMessage({includeDelivery:false})`，D26/§3.2/T-WGSTB23）；② 前端拆分为 `hasInFlightPending`（轮询）与 `isPendingRetryable`（可重试）两个互斥判据，并补齐组共享行「可重试」与 `ACTIVE` 组编排者行计数剔除（D19/§3.3/T-WGSTB-WEB2~11）；③ 建会话成功后**立即回写本次 `sessionId`**，使 `CREATING → FAILED` 可保留，并补 `service.test.ts` mock seed 存活 `Session` 的回填（D12/D27/F42/F44/§4.1）；④ 批量编排者跳过时机改为 `candidates` 过滤**之后**，并登记 `API-WGWT4/6` 与 `T-WGWT-WEB2/3/4` 存量断言回填（D14/F43/§4.1/§3.5）；⑤ API spec 修正 `creating/connecting` 未读断言、同步/异步失败构造路径、超时慢用例与 env 注入假设（spec §4.2/§4.5/§5.3）。另顺带落实 3 项非阻断建议：`STEER` 路径统一捕获 `REVERT_IN_PROGRESS`（D24）、`refetchQueries` 用 `DocumentNode`（D29）、聚合保持 `ObjectId`（D28）。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下五组改动：

1. **消息分级投递（contract + backend）**：消息新增投递方式 `QUEUE`（默认）/ `INTERRUPT`（紧急）只读字段；落库后按「接收者会话状态 × 投递方式」矩阵分派——`idling` 入队后立即尝试派发、`running`+`QUEUE` 入队等回合结束、`running`+`INTERRUPT` 走纠偏（cancel → idle 收敛 → 优先派发）、`creating`/`connecting`/`disconnected`/`ended` 跳过；全部实际注入复用会话域待发队列/纠偏，不新建队列；跨上下文调用按会话文档还原工作区并以会话 `userId` 为归属主体。
2. **成员状态一致性（backend）**：全部成员状态迁移收敛到 per-member 进程内互斥（启动激活、`FAILED → CREATING` 重试复位、`CREATING → FAILED`、销毁、归档、失效同步、恢复钩子、Worktree 销毁收敛）；会话驱动迁移追加 `sessionId` 作用域 CAS；`CREATING → ACTIVE` 前重读会话存活；`FAILED → CREATING` 清空旧 `sessionId` 与 `failReason`。
3. **Worktree 销毁终态（backend + agent-web）**：销毁成员目录在路径校验与清理认领通过后先收敛成员 `DESTROYED` 再关会话/删目录；失败不回滚成员终态；`ACTIVE` 组禁止销毁 `@orchestrator` 独立副本；读侧派生 `cleanupRetryable` 并成为单行/批量/弹窗计数的单一口径；前端「可重试」展示与无边界轮询收敛。
4. **列表读模型（contract + backend + agent-web）**：新增 `WorkgroupSummary` / `workgroupSummaries(archived)`（固定 3 次查询、响应不含成员与消息明细），侧边栏活跃段与归档段、以及归档/删除、新建工作组、人类阅读已读收敛三处主动刷新全部迁出 `workgroups`。
5. **回归保障**：归档/删除弹窗「待销毁数量」改为 `cleanupRetryable` 口径（含超租约 `PENDING`，排除 `REMOVED` 与租约内 `PENDING`）；已清理项不计入、全部清理完毕时不展示勾选。

### 1.2 在范围

- `contracts/workgroup.graphql` 与 agent-api 手写 schema 双写同步（新枚举/新类型/新查询/新字段）。
- agent-api：消息模型字段、投递策略模块、成员状态互斥与作用域 CAS、Worktree 销毁终态与编排者保护、`cleanupRetryable` 派生、汇总读模型、MCP `message_send.delivery`、提示词纪律、GraphQL resolver/schema。
- agent-web：GraphQL 文档/类型/codegen、侧边栏迁移汇总查询与三处主动刷新、消息发送表单投递方式与消息标记、Worktrees 页签「可重试」与轮询收敛、归档/删除弹窗计数。
- 领域模型核对（无新增事实时在 PR 描述标注「已核对，无回写」）+ 上轮审核待确认事项 ② 的 Mermaid/版本文档收尾。
- 测试：agent-api 单测、agent-web unit + browser、`tests/api` 新增独立 spec。

### 1.3 不在范围

（承接提案 §1.3 与 PRD §5.2）

- 多副本/多实例下的分布式互斥与分布式锁（沿用单实例部署约束；CAS 仅作兜底）。
- 断连自动恢复、会话自动 resume、已清理 Worktree 的重建。
- 新增消息通道、第二套队列实现、跨工作组投递、消息投递重试次数策略（沿用会话队列 3 次上限）。
- 群消息正文/已读/不可变语义、`@人类` 身份模型、`@all` 广播语义变更。
- 停滞检测与催促闭环（Issue #761）的判定逻辑变更（催促仍为 `idling` 直注，不进队列）。
- 前端整体信息架构重构、Dashboard/Graph 页签的其它交互。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动（理由见 §3.2 / §3.3）。
- 新增数据迁移与索引（`delivery` 缺字段按 `QUEUE` 读取，见 §6）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与纯函数<br/>workgroup.graphql 增量 + 手写 schema<br/>message-delivery 纯函数 T-WGSTB1~3 先红<br/>agent-web GraphQL 文档 + codegen]
    P1[Phase 1 投递链路<br/>message-dispatch + service.sendMessage<br/>MCP message_send.delivery<br/>T-WGSTB4~7 先红]
    P2[Phase 2 成员状态机<br/>per-member 互斥接入点 + sessionId CAS<br/>T-WGSTB8~12 先红]
    P3[Phase 3 Worktree 终态与口径<br/>DESTROYED 先行 + 编排者保护 + cleanupRetryable<br/>T-WGSTB13~18 先红]
    P4[Phase 4 汇总读模型<br/>summary.ts 固定 3 查询<br/>T-WGSTB19~21 先红]
    P5[Phase 5 GraphQL/MCP 暴露<br/>resolver/schema + tool definitions<br/>T-WGSTB22~23 先红]
    P6[Phase 6 agent-web<br/>侧边栏汇总 + 三处刷新 + 投递选择 + 可重试<br/>T-WGSTB-WEB* / *B 先红]
    P7[Phase 7 QA 收口<br/>API-WGSTB* + 领域模型核对 + 全量回归]

    P0 --> P1
    P0 --> P2
    P1 --> P5
    P2 --> P3
    P3 --> P5
    P0 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
```

- **契约先行（Phase 0）**：先改 `contracts/workgroup.graphql` 与 `graphql/schemas/workgroup.ts`，再跑 `pnpm --dir apps/agent-web run graphql:codegen`；`graphql:check` + `tsc -b` 是硬门禁。契约未落地前不写后端 resolver（避免双写漂移）。
- **Phase 1 / 2 / 4 可并行**：投递链路、成员状态机、汇总读模型彼此无依赖，均只依赖 Phase 0 契约。
- **Phase 3 依赖 Phase 2**：Worktree 销毁收敛 `DESTROYED` 必须走 Phase 2 落地的成员互斥，避免与启动/归档互相覆盖。
- **Phase 5 依赖 Phase 1 + 3 + 4**：resolver 只做薄的参数透传与视图映射。
- **Phase 6 依赖 Phase 0 + 5**：前端 codegen 依赖契约，运行依赖后端新字段与 `workgroupSummaries`。
- **发布顺序**（§7.1）：**agent-api → agent-web**。旧前端在新后端下只传 `delivery` 缺省即 `QUEUE`，行为安全回退；新前端在旧后端下查询 `workgroupSummaries`/`cleanupRetryable` 会失败，因此**不允许新前端 + 旧后端**组合。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workgroup.graphql` | 修改 | ① 新增枚举 `WorkgroupMessageDelivery { QUEUE INTERRUPT }`（注释写明「发送期意图、非投递结果」）；② `WorkgroupMessage` 增 `delivery: WorkgroupMessageDelivery!`（只读；历史行缺字段按 `QUEUE`）；③ `WorkgroupMessageInput` 增 `delivery: WorkgroupMessageDelivery`（可选，缺省 `QUEUE`）；④ 新增 `type WorkgroupSummary { id: ID! name: String! status: WorkgroupStatus! createdAt: String! unreadForHuman: Int! memberCount: Int! }`；⑤ `extend type Query` 增 `workgroupSummaries(archived: Boolean): [WorkgroupSummary!]!`；⑥ `WorkgroupWorktree` 与 `WorkgroupSharedWorktree` 各增 `cleanupRetryable: Boolean!`（派生，非持久化）；⑦ 顶部变更说明追加 Issue #763 增量清单与「`workgroups` 保留但不再是列表推荐路径」。 | 提案 §3.1 |
| `contracts/workgroup.graphql` | 修改（注释） | `cleanupRetryable` 注释写明派生公式 `state != REMOVED && !(state == PENDING && 租约未过期)`、租约常量只在服务端（2 分钟）、且是单行/批量/弹窗计数的**单一口径**；`workgroupSummaries.archived` 语义与 `workgroups(archived)` 逐字一致（省略=全部、true=仅已归档、false=仅活跃）。 | 提案 §3.1.2 / §3.1.3 |
| `contracts/agent-session.graphql` | **零改动** | 队列与纠偏契约（`queuedPrompts` / `enqueueSessionPrompt` / `steerSession` / `queue:error`）既有，本期只调用不扩展。 | 提案 §3.3 |
| `contracts/observability.md` | **零改动** | 新增日志事件复用既有字段字典，不新增字段/频道。 | 提案 §3.3 |
| `apps/agent-web/codegen.ts` | **零改动** | 自动加载全部非 `admin-*` 契约，新增类型自动纳入。 | frontend-rules L1 |

契约细则（实现期必须逐条满足）：

- `delivery` 缺省链：GraphQL 入参省略 → `QUEUE`；MCP 参数省略 → `queue`；历史行无字段 → 读取按 `QUEUE`。**不接受空串/大小写混拼的 GraphQL 枚举**（GraphQL 层已校验）；MCP 字符串大小写归一后再校验。
- `delivery` 是发送期意图，**不**回写投递结果，也**不**出现在 MCP 读工具（`messages_list` / `messages_unread` / `message_body`）输出中。
- 输出变更均为追加式（新枚举/新类型/新查询/新可空入参/新非空派生字段只在**新类型行**上非空），不改既有字段可空性，无 Breaking Change。
- `WorkgroupSummary` 的 `unreadForHuman` 与 `Workgroup.unreadForHuman` 必须逐字同口径（复用 `human-unread.ts` 判定），`memberCount` 为非 `HUMAN` 成员数。

### 3.2 backend

#### agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/workgroup-message.ts` | 修改 | ① 导出 `WORKGROUP_MESSAGE_DELIVERIES = ['QUEUE','INTERRUPT'] as const` 与类型；② schema 增 `delivery: { type: String, enum: WORKGROUP_MESSAGE_DELIVERIES, default: 'QUEUE' }`；③ 注释写明「发送期意图、随消息冻结、历史行缺字段按 QUEUE 读」；④ **不新增索引**（不参与查询条件）。 | 提案 §4.1.1；F26 |
| `servers/agent-api/src/services/workgroup/message-delivery.ts` | 新增 | 投递领域纯模块（无 IO）：① `normalizeMessageDelivery(value: unknown): WorkgroupMessageDelivery`——`undefined/null/''` → `QUEUE`，大小写归一后命中 `queue`/`interrupt`，非法值抛 `WorkgroupError('INVALID_PARAMS', …, { allowed: ['queue','interrupt'] })`；② `DELIVERY_DECISIONS` 决策矩阵 `planDelivery({ sessionStatus, delivery }): { action: 'ENQUEUE_DISPATCH' \| 'ENQUEUE' \| 'STEER' \| 'SKIP'; reason?: string }`：`idling+QUEUE→ENQUEUE_DISPATCH`、`idling+INTERRUPT→STEER`、`running+QUEUE→ENQUEUE`、`running+INTERRUPT→STEER`、`creating/connecting/disconnected/ended/missing→SKIP`（含未知状态安全跳过）；③ `deliveryLabel` 不在此模块（前端展示走 `lib/workgroup-message.ts`）。 | 提案 §5.1；D3 |
| `servers/agent-api/src/services/workgroup/message-delivery.test.ts` | 新增 | T-WGSTB1~3（先红）：缺省/大小写归一/非法值回带允许集合；6 态 × 2 方式矩阵逐格断言；`requires_action` 归入 `running` 的口径（事件级布尔，不进入状态枚举）。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/message-dispatch.ts` | 新增 | 投递编排模块（唯一实际投递点）：① `dispatchWorkgroupMessage(params)` 接收 `{ workgroupId, senderSlug, message, delivery }`，内部按 `WorkgroupMember.find({workgroupId})` 过滤目标（排除 sender / `HUMAN` / 非 `ACTIVE` / 无 `sessionId`）；② 对每个目标 `Session.findById(...).select('status userId workspaceId tenantId')`，`planDelivery` 判决；③ `ENQUEUE*`/`STEER` 前 `resolveSessionWorkspaceByDoc(session)` + `runWithWorkspace(workspace, () => …)`，以**会话 `userId`** 调 `sessionQueueService.enqueue(sessionId, ownerId, { content })` / `sessionQueueSteeringService.steer(sessionId, ownerId, { content })`；④ **统一收敛派发触发点**：`ENQUEUE_DISPATCH` 在入队后调 `sessionQueueDispatcher.tryDispatch(sessionId, 'enqueue')`，`STEER` 分支的 `settleAfterMutation(..., 'steer')` 同样可能抛 `REVERT_IN_PROGRESS`（F45），两条路径统一捕获 `CheckpointError.code === 'REVERT_IN_PROGRESS'` 记 `info`「已入队、回滚持锁延迟派发」并保留 `PENDING`，**不得**计入 `workgroup-message-dispatch-failed`；⑤ 同一接收者复用 `dispatchMutex`（key `workgroup-dispatch:${workgroupId}:${memberSlug}`）串行保序，接收者之间并行；⑥ 结构化日志：queued / interrupted / skipped(debug) / failed(warn，含 `queue_full`) / deferred-revert(info)；⑦ 依赖以参数注入（`{ enqueue, steer, dispatch, resolveWorkspace, runWithWorkspace, findSession }`）便于单测替身。 | 提案 §5.1、§3.4；F45；D3/D4/D5/D9/D24 |
| `servers/agent-api/src/services/workgroup/message-dispatch.test.ts` | 新增 | T-WGSTB4~7（先红）：`idling` + `QUEUE` 走「enqueue + 派发」且**不** cancel；`running` + `QUEUE` 仅 enqueue（无 cancel、无派发）；`running` + `INTERRUPT` 走 steer（cancel 由纠偏统一发起）；`creating/connecting/disconnected/ended` 零写入；`REVERT_IN_PROGRESS` 保留 `QUEUE` 项且不记失败；工作区上下文还原（`resolveSessionWorkspaceByDoc` + `runWithWorkspace` + 会话 `userId`）；同一接收者顺序、不同接收者并行。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | ① `WorkgroupMessageView` 增 `delivery: 'QUEUE'\|'INTERRUPT'`；`mapMessage(message, unreadForHuman, opts?: { includeDelivery?: boolean })` 读取 `message.delivery ?? 'QUEUE'`，`includeDelivery` 缺省 `true`；② `sendMessage` 入参增 `delivery?: unknown`：`normalizeMessageDelivery` 后写入 `WorkgroupMessage.create`，并把 `delivery` 传给投递编排；③ `sendMessageByHuman` 透传 `input.delivery`；④ **MCP 读投影**：`listMessages` / `listUnread`（仅被 `agent-workgroup-member-tools` 消费，F41）一律以 `{ includeDelivery: false }` 调 `mapMessage`，确保 `messages_list` / `messages_unread` 输出**不含** `delivery`（D22 单一实现；`message_body` 本就只返回 `{id, body}`）；⑤ **删除私有 `dispatchMessage` 方法**（原 `cancelGeneration → addMessage` 两步紧邻实现，F1/F2），改为 `void dispatchWorkgroupMessage({...})`（仍 fire-and-forget，异常仅 warn）；⑥ 权威口径注释与 `resetIdleCycle` 说明同步（投递不复位停滞计数）。 | 提案 §5.1 / §3.2；F1/F2/F28/F41；D22 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改（状态机） | **per-member 互斥接入点**（禁止嵌套同 key，`KeyedMutex` 非可重入，F38）：① `createMember` 把「持锁后复核 → `FAILED → CREATING` 重试复位 → `startMemberSession` → 失败 `CREATING → FAILED`」整体包进 `workgroupMemberStateMutex.runExclusive(memberId)` 单段；重试复位**同步 `$set sessionId: null, failReason: null`**（F7）；② `createGroupCore` 的编排者启动同口径包锁；③ **持锁后复核（D27）**：重读成员 `_id` 并确认 `state === 'CREATING'`，同时重读组 `status === 'ACTIVE' && deletedAt === null`；任一不满足直接抛 `INVALID_STATE` 且**不创建会话**（避免与归档/销毁并发时白建孤儿会话）；④ `startMemberSession` 改为**调用方已持锁**的契约（JSDoc 写明）：会话创建 → **同一次 `WorkgroupMember.updateOne` 回写 worktree 快照与本次 `sessionId`**（F42，保证失败时 `CREATING → FAILED` 能保留本次会话 id）→ 注入初始提示 → **重读 `Session.status`**（`ended`/`removed`/文档缺失 → 关闭会话并抛错）→ CAS `{_id, state:'CREATING'}` 置 `ACTIVE`（`sessionId` 已就位，CAS 不再作为首次写入点，F6）；⑤ `destroyMember` 的 CAS + 关闭会话包锁（F9）；⑥ `archiveGroup` 逐成员 CAS 包锁（F10）；⑦ 内部 `WorkgroupSummary` 接口**重命名为 `WorkgroupListEntry`**（避免与新增 GraphQL `WorkgroupSummary` 同名混淆，F29），`list()` 返回类型同步；⑧ 新增 `listSummaries(userId, archived?)` 薄委托到 `summary.ts`。 | 提案 §5.2；F6/F7/F8/F9/F10/F29/F38/F42；D11/D12/D13/D16/D27 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | 回填既有成员/消息断言（`delivery` 默认值、`list()` 类型改名），新增 T-WGSTB8~12：旧会话迟到 `ended` 不误杀新成员（CAS `sessionId` 失配无副作用）、激活前会话已终态 → `FAILED` 且不写 `ACTIVE`、`FAILED → CREATING` 清空旧 `sessionId`、归档与启动并发最终唯一态、销毁/归档/激活互斥顺序、投递失败不影响落库与返回。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/member-status-sync.ts` | 修改 | CAS 条件追加 `sessionId: event.sessionId`（`{_id, state:'ACTIVE', sessionId}`），交互式旧会话迟到事件自然失配（幂等无操作）；日志补 `sessionId`/`from`/`to`。 | 提案 §5.2；F5 |
| `servers/agent-api/src/services/workgroup/member-status-sync.test.ts` | 修改 | 新增：`sessionId` 不匹配时零写入；匹配时置 `FAILED` + `failReason`；重复事件幂等；`HUMAN`/无 `workgroupId` 跳过。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.ts` | 修改 | ① 新增导出 `cleanupRetryable(state, attemptedAt, now?)`（纯函数，租约常量 `CLEANUP_PENDING_LEASE_MS` 单一来源）并在 `WorkgroupWorktreeView` / `WorkgroupSharedWorktreeView` 输出 `cleanupRetryable`（F14）；② `destroyOne` 在「路径校验 + 清理认领」通过后、关会话之前，**在成员互斥内** CAS `CREATING/ACTIVE/FAILED → DESTROYED` + `destroyedAt`（已 `DESTROYED` 幂等跳过；失败不回滚终态，F12）；③ `destroyOne` 增加**编排者保护**：`context.group.status === 'ACTIVE'` 且 `member.slug === 'orchestrator'` → 抛 `WorkgroupError('INVALID_STATE', '工作组仍在协作中，不能销毁编排者的 Worktree；请先归档或删除工作组')`（单行路径）；④ `destroyGroupWorktrees` 的编排者保护放在 `candidates`（`MEMBER_ISOLATED && Boolean(worktreePath)`）过滤**之后**、调用 `destroyOne` **之前**：命中则直接产出 `{ skipped:true }` 结果条目（**不捕获异常误计 `failed`**，D14）；`NONE`/`GROUP_SHARED` 模式下编排者不持独立副本、不进入 `candidates`，因此**不产生幻影 `skipped`**；⑤ 租约过期认领时补 `workgroup-worktree-cleanup-lease-expired` warn 日志；⑥ `getSharedWorktree` / `listWorkgroupWorktrees` 输出派生字段；`destroySharedWorktree` 的 ACTIVE 拒绝与 `skipped` 语义不变。 | 提案 §5.3；F12/F13/F14/F15；D14/D15 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.test.ts` | 修改 | 新增 T-WGSTB13~18：销毁活跃成员 → 先 `DESTROYED` 后 `acp:stop`/`remove`；目录移除失败成员仍 `DESTROYED` + 清理 `FAILED`；`ACTIVE` 组单行编排者副本 `INVALID_STATE` 且零副作用；批量编排者副本计 `skipped`（不计 `failed`、无 remove 命令）；归档后编排者副本可销毁；`cleanupRetryable` 五态（`NONE`/`FAILED`/租约内 `PENDING`/超租约 `PENDING`/`REMOVED`）。既有成员清理断言回填 `cleanupRetryable`。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/summary.ts` | 新增 | 汇总读模型（侧边栏专用）：① `listWorkgroupSummaries(userId, archived?)` 固定 3 次查询——`Workgroup.find({...actorFilter(userId), deletedAt:null, status?}).sort({createdAt:-1,_id:1}).lean()` → 空列表短路；成员计数聚合 `$match:{tenantId:{$in:已鉴权 tenantIds}, workgroupId:{$in:groupIds}, kind:{$ne:'HUMAN'}}` + `$group`；未读计数聚合 `$match:{tenantId:{$in}, workgroupId:{$in}, $or:[{receiverSlugs:'human'},{receiverSlugs:{$size:0}}], senderSlug:{$ne:'human'}}` + `$lookup`（`workgroupmessagereads`，`$match` 显式 `tenantId` + `messageId` + `memberSlug:'human'` + `$limit 1`，命中 `unique(messageId, memberSlug)`）；② 未读判定与 `human-unread.ts` 同口径（聚合条件逐字对齐，附注释指向单一来源）；③ 排序 `createdAt desc + _id asc`（与前端稳定次序一致）；④ **类型口径（D28）**：`tenantIds` / `groupIds` 直接沿用 `.lean()` 返回的 `ObjectId` 实例，**不转 `String`**；`aggregate()` 不会自动做字符串→`ObjectId` 转型，`$match` 与 `$lookup.tenantId` 均按 `ObjectId` 等值匹配；⑤ 日志 `workgroup-summary-list`（debug，`count` / `queryCount=3` / `durationMs`）。 | 提案 §5.4；F35/F36；D16/D17/D28 |
| `servers/agent-api/src/services/workgroup/summary.test.ts` | 新增 | T-WGSTB19~21：响应形状最小（无 members/messages）；未读与 `Workgroup.unreadForHuman` 逐字一致（含广播、排除自己发送、已读记录）；`memberCount` 排除 `HUMAN`；`archived` 三态过滤；空列表短路为 1 次查询；聚合 `$match` 显式含 `tenantId`/`groupIds`（用 spy 断言管道）。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/platform-servers.ts` | 修改 | `message_send` 增 `delivery: { type:'string', enum:['queue','interrupt'] }` 并重写工具描述（默认排队不打断；interrupt 紧急打断并等待停下；**不得**把排队描述为「立即打断」）；读工具（`messages_list`/`messages_unread`/`message_body`）不变、不透出 `delivery`。 | 提案 §3.2 |
| `servers/agent-api/src/services/workgroup/member-tools.ts` | 修改 | ① `message_send` 透传 `delivery: args.delivery`；非法值由 `normalizeMessageDelivery` 抛 `INVALID_PARAMS`（`mcp-helpers` 已把 `details` 展开进错误文本）；② `messages_list` / `messages_unread` 继续直接返回服务层投影（服务层已 `includeDelivery:false`，F41），**禁止**在本文件二次拼装/补回 `delivery`；③ 读工具不做其它字段裁剪（保持既有输出形状，零 Breaking Change）。 | 提案 §3.2；F27/F41；D22 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.test.ts` | 修改 | 回填 `message_send` 参数断言（新增 `delivery` 透传、缺省不注入）；既有 `role_create` 用例零回归。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.ts` | 修改 | 成员工具清单与协作约定补投递纪律：默认用 `queue`，仅「阻塞性纠偏 / 紧急叫停」使用 `interrupt`，避免 Agent 习惯性打断；`message_send(slug, subject, description, body, receivers?, delivery?)` 签名说明同步。 | 提案 §3.2 / §7 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.test.ts` | 修改 | 三套提示词均含投递纪律；不出现「广播会立即打断全部接收者」等与新口径冲突描述。 | TDD §4.1 |
| `servers/agent-api/src/graphql/schemas/workgroup.ts` | 修改 | 与 `contracts/workgroup.graphql` 逐字段双写：`WorkgroupMessageDelivery`、`WorkgroupMessage.delivery`、`WorkgroupMessageInput.delivery`、`WorkgroupSummary`、Query `workgroupSummaries`、两个 `cleanupRetryable`。 | 提案 §3.1；F30 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | `COMPARED_DEFINITIONS` 增 `WorkgroupMessageDelivery`、`WorkgroupSummary`；追加「`workgroupSummaries` 与 `WorkgroupMessage.delivery`/`cleanupRetryable` 契约↔手写 schema 双向同现」用例。 | TDD §4.1；F31 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | ① `sendWorkgroupMessage` 透传 `input.delivery`；② Query 增 `workgroupSummaries` → `workgroupService.listSummaries(userId, args.archived ?? undefined)`；③ 既有 `workgroups`/`workgroup`/Worktree 查询保持（视图已带派生字段）。 | 提案 §3.1；F30 |
| `servers/agent-api/src/graphql/resolvers/workgroup.test.ts` | 修改 | 新查询参数透传（`archived` 三态）、`sendWorkgroupMessage.delivery` 透传、只读工作区写拦截、错误文案；既有 resolver 用例零回归。 | TDD §4.1 |

**无需改动但需核对**：

- `servers/agent-api/src/services/workgroup/errors.ts`：不新增错误码，复用 `INVALID_PARAMS` / `INVALID_STATE` / `NOT_FOUND` / `WORKTREE_PATH_INVALID`；`INVALID_PARAMS` 可携带 `details.allowed`。
- `servers/agent-api/src/services/session-queue.ts` / `session-queue-steering.ts` / `session-queue-dispatcher.ts`：**零改动**，只作为投递入口被调用（本项目不复制队列实现；`REVERT_IN_PROGRESS` 由调用侧归类）。
- `servers/agent-api/src/services/workgroup/service.ts` 的 `nudgeMember`（催促）：仍为「目标 `idling` 直注 `addMessage`」的 Issue #761 口径，**不进待发队列**；其 `WorkgroupMessage.create` 不显式传 `delivery`，由模型默认 `QUEUE`（前端标记为普通）。本期不改催促语义与命令行为。
- `servers/agent-api/src/models/workgroup-member.ts` / `workgroup.ts`：**零结构变更**（`sessionId` 仅参与 CAS 条件；`worktreeCleanup*` 语义已存在）。
- `servers/agent-api/src/migrations/**`：**零改动**（无新增迁移，见 §6）。
- `servers/agent-api/src/index.ts`：**零改动**（无迁移注册、无新服务启动钩子——投递/状态同步复用既有订阅）。

#### admin-api / controller-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 工作组为用户侧运行时数据，管理后台无读写面；本需求不触达 admin-api 独占写集合。 |
| `servers/controller-api` | 零改动 | 仅复用既有 `session:command`（`acp:cancel`/`acp:stop`）、`git:worktree:remove`、`fs:remove-dir` 与 `session:status` 事件；无新协议、无新命令字段。 |
| `servers/cloud-controller` | 零改动 | 与云主机/工作负载生命周期无关。 |
| `packages/agent-controller` | 零改动 | 控制器已实现既有命令；本需求不新增 CLI 能力。 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | ① 类型增 `WorkgroupMessageDelivery`；`WorkgroupMessageData` 增 `delivery`；`WorkgroupMessageInputData` 增 `delivery?`；`WorkgroupWorktreeData` / `WorkgroupSharedWorktreeData` 增 `cleanupRetryable`；新增 `WorkgroupSummaryData`；② `WorkgroupMessageFields` 增 `delivery`；`WORKTREE_FIELDS` / `SHARED_WORKTREE_FIELDS` 增 `cleanupRetryable`；③ 新增 `GET_WORKGROUP_SUMMARIES`（`workgroupSummaries(archived)` 最小字段集）；④ `GET_WORKGROUPS` 保留（详情/旧客户端兼容），注释改「非列表推荐路径」。 | 提案 §5.4 / §3.1；F19/F18 |
| `apps/agent-web/src/graphql/__tests__/workgroup.test.ts` | 修改 | 选择集断言：`delivery`、`cleanupRetryable`、`GET_WORKGROUP_SUMMARIES` 不含 `members`/`messages`；既有字段零回归。 | TDD §4.1 |
| `apps/agent-web/src/lib/workgroup-message.ts` | 新增 | 纯函数：`deliveryLabel(delivery)`（普通 / 紧急）、`deliveryHint(delivery)`（「回合结束后送达」/「立即打断并等待停下」）、`normalizeDeliveryDraft(value)`（表单 → 枚举，缺省 `QUEUE`）；集中展示口径，供发送表单与消息标记复用。 | 提案 §3.1；ui-ux-standards 5.2 |
| `apps/agent-web/src/lib/__tests__/workgroup-message.test.ts` | 新增 | T-WGSTB-WEB1：两态标签/提示、缺省回退、非法草稿回落 `QUEUE`。 | TDD §4.1 |
| `apps/agent-web/src/lib/workgroup-worktree.ts` | 修改 | ① `countDestroyableWorktrees(members, shared?, opts?: { excludeSlugs?: ReadonlyArray<string> })` 改为按 `cleanupRetryable === true` 统计（成员行 + 共享行），并支持排除指定 slug（Worktrees 页签在 `!archived` 时排除 `orchestrator`）；② 新增**两个互斥判据**：`hasInFlightPending(rows, shared)` = 存在 `cleanupState === 'PENDING' && cleanupRetryable === false`（**专供轮询**），`isPendingRetryable(item)` = `cleanupState === 'PENDING' && cleanupRetryable === true`（**专供「可重试」渲染**）；③ 删除 `isDestroyableCleanupState` 的「仅 `NONE`/`FAILED`」时间口径；**前端不再做 2 分钟时间比较**。 | 提案 §5.3；F17；D19 |
| `apps/agent-web/src/lib/__tests__/workgroup-worktree.test.ts` | 修改 | T-WGSTB-WEB2：`cleanupRetryable` 五态计数（含超租约 `PENDING` 计入、租约内 `PENDING` 排除、`REMOVED` 排除）；`excludeSlugs` 生效；`hasInFlightPending` 与 `isPendingRetryable` 互斥；空态 0；共享行计入。 | TDD §4.1 |
| `apps/agent-web/src/components/sidebar/WorkgroupsPanel.tsx` | 修改 | ① 活跃段与归档段改用 `GET_WORKGROUP_SUMMARIES`（活跃 15s 轮询、归档首次展开才加载、失败就地重试三态不变）；② 条目渲染改用 `name/status/createdAt/memberCount/unreadForHuman`（本地 `sortWorkgroups` 保留 `createdAt desc + id asc`）；③ 删除对 `workgroup.members` 的本地过滤；④ 归档 mutation 后仍由 `refetchQueries` 命中本查询。 | PRD 功能点 5；提案 §5.4；F18 |
| `apps/agent-web/src/components/sidebar/__tests__/WorkgroupsPanel.test.tsx` | 修改 | T-WGSTB-WEB3：摘要渲染（未读徽标/成员数/状态/排序）、不请求成员与消息字段、归档折叠首次展开才请求、再展开不重复请求、失败就地重试不清空列表。 | TDD §4.1 |
| `apps/agent-web/src/components/sidebar/__tests__/WorkgroupsPanel.archivedRequests.test.tsx` | 修改 | 请求次数守卫改为对 `GetWorkgroupSummaries` 文档断言（归档段只 1 次、活跃段轮询 1 次/轮）。 | TDD §4.1 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | 归档 mutation 与删除 mutation 的 `refetchQueries` 由 `{ query: GET_WORKGROUPS }` 改为 **`[GET_WORKGROUP_SUMMARIES]`（直接传 `DocumentNode`，不显式给 `variables`）**：Apollo 会按「当前活跃且未 `skip`」的同文档查询各自变量重取，因此 `{archived:false}` 活跃段与「已展开过」的 `{archived:true}` 归档段都会刷新，未展开的归档段不产生请求（D29，F20）；详情查询 `GET_WORKGROUP` 不变。 | PRD 功能点 5；提案 §5.4；F20；D29 |
| `apps/agent-web/src/pages/__tests__/WorkgroupPage.test.tsx` | 修改 | T-WGSTB-WEB4：归档/删除成功后以 `DocumentNode` 触发摘要查询刷新（活跃段必刷；已展开的归档段同样刷新；未展开归档段不产生请求）；既有 tab/成员/归档用例零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 修改 | 建组 mutation 的 `refetchQueries` 改为 **`[GET_WORKGROUP_SUMMARIES]`（`DocumentNode` 直传，无显式 `variables`）**，新建后侧边栏立即出现（不等待 15s），归档段命中规则同 D29。 | PRD 功能点 5；提案 §5.4；F21；D29 |
| `apps/agent-web/src/components/workgroup/__tests__/CreateWorkgroupDialog.test.tsx` | 修改 | T-WGSTB-WEB5：提交后触发摘要查询刷新（不再用全量 `GetWorkgroups`）；既有三态 Worktree 用例零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/WorkgroupMessagesTab.tsx` | 修改 | ① 发送表单增投递方式选择（`radiogroup` 两选一，默认「普通（回合结束后送达）」，紧急项附「立即打断并等待成员停下」说明）；② 提交 `input.delivery`（`deliveryLabel`/`deliveryHint` 复用 `lib/workgroup-message.ts`）；③ 消息条目展示投递方式标记（普通/紧急，`text-xs` 语义 token，不新增状态色）；④ 人类展开正文记已读后的刷新改为 `client.refetchQueries({ include: [GET_WORKGROUP, GET_WORKGROUP_SUMMARIES] })`（徽标立即收敛；`include` 对同文档的多变量查询生效，D29）。 | PRD 功能点 1/5；提案 §5.4；F22/F23；D29 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupMessagesTab.test.tsx` | 修改/新增 | T-WGSTB-WEB6~8：默认普通、切换紧急、提交变量含 `delivery`、标记渲染、已读后摘要刷新、归档态表单禁用零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/WorkgroupWorktreesTab.tsx` | 修改 | ① **轮询判据**用 `hasInFlightPending(rows, shared)`（仅「`PENDING` 且 `cleanupRetryable === false`」时 `startPolling(5000)`，超租约立即 `stopPolling`）；② **成员行与组共享行统一**：`isPendingRetryable(item)` 为真时展示「可重试」（可点击重试），否则 `PENDING` 展示「清理中」并禁用按钮（覆盖共享卡片现有 `sharedPending` 分支，F24）；③ `ACTIVE` 组禁用 `@orchestrator` 行销毁按钮（附「请先归档或删除工作组」提示），归档后放行；④ `destroyableCount = countDestroyableWorktrees(rows, archived ? shared : null, { excludeSlugs: archived ? [] : ['orchestrator'] })`，即 `!archived` 时排除编排者副本；`WorkgroupArchiveDialog` 不传 `excludeSlugs`、照常计入（归档会先 `ARCHIVED` 再清理）。 | PRD 功能点 3/4；提案 §5.3；F24；D14/D19/D20 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupWorktreesTab.test.tsx` | 修改 | T-WGSTB-WEB9~11：`PENDING` 在飞轮询、超租约停轮询 +「可重试」（成员行与共享行）、重试成功收敛 `REMOVED`；`ACTIVE` 组编排者行禁用/不计入；批量计数按 `cleanupRetryable`；**回填 `T-WGWT-WEB2/3/4` 既有断言（F43）**。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/WorkgroupArchiveDialog.tsx` | 修改 | 待销毁数量改用 `cleanupRetryable`（成员 + 共享，**不传 `excludeSlugs`**，编排者照常计入），`N == 0` 时不展示勾选且不默认勾选；统计失败仍按 0 降级并保留警示。 | PRD 功能点 6；提案 §5.3；F25；D14 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupArchiveDialog.test.tsx` | 修改 | T-WGSTB-WEB12：仅超租约 `PENDING` 时仍展示勾选并默认勾选；全部 `REMOVED` 不展示；部分失败计数正确；统计失败降级不变。 | TDD §4.1 |
| `apps/agent-web/src/components/sidebar/__tests__/WorkgroupsPanel.browser.test.tsx` | 新增 | T-WGSTB-WEB-B1（L2 真实浏览器）：375px 下两行卡片（名称+状态徽标 / 成员数）与未读徽标不溢出（`expectNoHorizontalOverflow`），超长名称 `truncate`。 | frontend-testing-architecture §2 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupMessages.browser.test.tsx` | 新增 | T-WGSTB-WEB-B2：375px 下投递方式单选、长正文 `wrap-anywhere`、消息标记不溢出；表单切换不丢已输入正文。 | frontend-testing-architecture §2 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 必须零错误。 | frontend-rules L1 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台工作组操作面与 agent-api；`admin-web` 无工作组页面，codegen 仅加载 `contracts/admin-*.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无新增迁移、无索引变更**（`delivery` 缺字段按 `QUEUE` 读取；`cleanupRetryable` 为读侧派生；成员表无结构变更）。 |
| 契约/代码生成 | `contracts/workgroup.graphql` 变更 → agent-api 手写 schema 双写 → `apps/agent-web` 再生成 `generated/*.ts`（L1 门禁）。 |
| 依赖 | 无新增 npm 依赖（纯函数 + 复用会话队列/纠偏服务）。 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新端口/新服务/新 Redis 频道。 |
| 日志 | 事件表见提案 §3.3；本计划补充：`workgroup-message-dispatch-queued`(info)、`…-interrupted`(info)、`…-skipped`(debug)、`…-failed`(warn，含 `queue_full`)、`…-dispatch-deferred-revert`(info，D24)、`workgroup-member-activation-session-dead`(warn)、`workgroup-member-state-cas-conflict`(warn)、`workgroup-worktree-member-destroyed`(info)、`workgroup-worktree-cleanup-lease-expired`(warn)、`workgroup-summary-list`(debug)。字段口径遵循 `contracts/observability.md`，错误进 `err`。 |
| 链路 | 不新增 span；投递判决在既有请求/工具调用 span 下以属性记录（`workgroup.dispatch.mode`、`workgroup.dispatch.targets`）。 |
| 环境变量 | **无新增/无变更**（§7.4）。 |
| 发布顺序 | agent-api → agent-web。 |
| 回滚 | 见 §7.2；无破坏性迁移，回退后端可将投递策略默认分支切回「直注 + cancel」（无需数据回滚）。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/message-delivery.test.ts` | 新增 | T-WGSTB1~3（矩阵/归一/非法值） | 提案 §5.1 |
| `servers/agent-api/src/services/workgroup/message-dispatch.test.ts` | 新增 | T-WGSTB4~7（队列/纠偏/跳过/回滚锁/上下文） | 提案 §5.1 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | T-WGSTB8~12（状态机竞态与激活存活校验） | 提案 §5.2 |
| `servers/agent-api/src/services/workgroup/member-status-sync.test.ts` | 修改 | `sessionId` 作用域 CAS | 提案 §5.2 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.test.ts` | 修改 | T-WGSTB13~18（DESTROYED 先行/编排者保护/derive 口径） | 提案 §5.3 |
| `servers/agent-api/src/services/workgroup/summary.test.ts` | 新增 | T-WGSTB19~21（固定成本/未读同口径/租户约束） | 提案 §5.4 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts`、`graphql/resolvers/workgroup.test.ts`、`services/workgroup/orchestrator-tools.test.ts`、`workgroup-prompts.test.ts` | 修改 | T-WGSTB22~23（双写/resolver 透传/MCP 参数/提示词纪律） | 提案 §3.1~§3.2 |
| `apps/agent-web/src/**/__tests__/*` | 新增/修改 | T-WGSTB-WEB1~12 与 T-WGSTB-WEB-B1~B2（见 §5） | frontend-testing-architecture |
| `tests/api/src/agent-api/workgroup-stability-hardening.test.ts` | 新增 | API-WGSTB1~45，细则见独立 spec | 提案 §3/§5 |
| `tests/api/src/agent-api/workgroup-stability-hardening-support.ts` | 新增 | fake controller 变体（`acp:prompt:start/complete`、`acp:cancel` 记录、`git:worktree:*`/`fs:remove-dir`）、Redis 订阅（`session:message`/`session:queue`）、DB 直写夹具 | F37 |
| 既有套件 | 回归 | `servers/agent-api` 全量单测、`apps/agent-web` unit+browser、`tests/api` 串行全量；重点 `workgroup-optimization.test.ts`（**`API-WGWT4` 批量统计与 `API-WGWT6` 注释按 D14 回填**）、`workgroup-worktree-modes.test.ts`（编排者保护不影响其共享行用例，需逐条确认）、`workgroup.test.ts`、`session-queue.test.ts`（`API-PQ14` 超时先例）、`WorkgroupsPanel*.test.tsx`、`WorkgroupArchiveDialog.test.tsx`、`WorkgroupWorktreesTab.test.tsx`（**`T-WGWT-WEB2/3/4` 按 D14 + `cleanupRetryable` 回填**）；`service.test.ts` 的 `sessionService.create` mock 需 seed 存活 `Session`（F44）。 | common-rules「状态机语义演进要回填测试断言」 |
| E2E | **零新增** | 投递语义的确定性验证依赖 fake controller 的回合开始/结束事件，属 L3 集成层（`tests/api`）能力；真实 harness 的回合时机由 LLM 决定，不适合作为 E2E 断言。前端刷新与布局由 L2 browser 覆盖，故不新增 `tests/e2e` 用例（避免引入不确定性假红）。 | frontend-testing-architecture §6；common-rules Test Pitfalls |
| 领域模型收尾 | 修改 | 上轮审核待确认事项 ②：`C0-工作群组/00-上下文概览.md` 补 `FAILED --> CREATING` 边、去 `worktreeCleanupState` 旧括注、组级图补 `PENDING --> PENDING: 租约（2 分钟）过期允许重新认领`；PRD 与提案头部版本号统一 `v1.1`。 | 审核待确认事项 2 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261213-feat-workgroup-stability-hardening-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 纯函数（T-WGSTB1~3）：缺省/大小写归一/非法值；6 态 × 2 方式矩阵逐格；`requires_action` 归入 `running`。
  - 投递编排（T-WGSTB4~7）：`idling+QUEUE` 入队后派发且无 cancel；`running+QUEUE` 仅入队；`running+INTERRUPT` 走 steer；跳过态零写入；`REVERT_IN_PROGRESS` 保留 `PENDING`；上下文还原与会话 `userId`；同接收者保序、跨接收者并行。
  - 状态机（T-WGSTB8~12）：旧会话迟到事件失配；激活前会话已终态 → `FAILED`；`FAILED → CREATING` 清 `sessionId`；归档与启动并发最终唯一；销毁幂等。
  - Worktree（T-WGSTB13~18）：`DESTROYED` 先行；失败不回滚；编排者保护单行/批量；租约；`cleanupRetryable` 五态。
  - 汇总读模型（T-WGSTB19~21）：形状最小、未读逐字一致、租户约束、空列表短路。
  - 契约（T-WGSTB22）：新枚举/类型/查询/入参/派生字段与手写 schema 双写。
  - 前端（T-WGSTB-WEB1~12/B1~B2）：标签与计数纯函数、侧边栏摘要渲染与请求次数、投递选择与标记、可重试与停轮询、弹窗计数、窄视口无溢出。
- **绿（最小实现）**：一次只满足当前测试（例如先让 `running+QUEUE` 仅入队通过，再补 `INTERRUPT` 的 steer；先让 `NONE` 的 `cleanupRetryable=true` 通过，再补租约边界）。
- **重构**：全绿后收敛单一来源——投递判决集中 `message-delivery.ts`；实际投递集中 `message-dispatch.ts`；成员迁移统一 `workgroupMemberStateMutex`；`cleanupRetryable` 集中 `worktree-cleanup.ts`；汇总读模型集中 `summary.ts`；前端展示口径集中 `lib/workgroup-message.ts` / `lib/workgroup-worktree.ts`。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：
  - `WorkgroupMessageView` 增 `delivery` 后回填 `service.test.ts` 与 API 既有 `WORKGROUP_FIELDS`/消息断言；
  - 删除 `dispatchMessage`、改投递入口后回填 `service.test.ts` 中 `cancelGeneration` 相关断言（原「任何消息必 cancel」用例改为「仅 `INTERRUPT` 且 `running` 由纠偏 cancel」）；
  - `cleanupRetryable` 上线后回填前端 fixture 与 `WorkgroupWorktreesTab`/`ArchiveDialog` 既有断言；
  - 内部 `WorkgroupSummary` 改名 `WorkgroupListEntry` 后回填 `service.test.ts` 与 `tool-handlers` 类型引用；
  - 侧边栏查询切换后回填 `WorkgroupsPanel.archivedRequests.test.tsx` 的 operation 断言。
  - **激活前存活校验的 mock 适配（F44，必做否则既有用例全红）**：`service.test.ts` 的 `sessionService.create` 默认 mock 仅返回 `{ id }` 而不落 `Session` 文档；`startMemberSession` 新增 `Session.findById` 后，`beforeEach` 的默认实现需同步在内存 Mongo `seed` 一条**存活态** `Session`（`status:'creating'` 或 `'idling'`，`_id` 与 mock 返回值一致），或改为 `mockImplementation` 内先 `Session.create` 再返回。
  - **编排者保护行为收紧的存量断言回填（F43）**：`tests/api/src/agent-api/workgroup-optimization.test.ts` 的 `API-WGWT4` 批量越界用例（`orchestrator` + `dev` 均越界）由 `{ skipped:0, rejected:2 }` 改为 `{ skipped:1, rejected:1 }`（编排者在 `ACTIVE` 组先计 `skipped`），并同步 `API-WGWT6` 注释「orchestrator 有 worktree，会被清理」→「在 `ACTIVE` 组批量中计 `skipped`」。
  - **前端编排者行禁用的存量断言回填（F43）**：`apps/agent-web/src/components/workgroup/__tests__/WorkgroupWorktreesTab.test.tsx` 的 `T-WGWT-WEB2`（`ACTIVE` 组 orchestrator + backend → 确认数由 2 改为 1）与 `T-WGWT-WEB3`（`ACTIVE` 组点击 orchestrator 行改为断言按钮禁用；单行销毁改用 `backend` 行或切到归档态）；`T-WGWT-WEB4` 重试用例的 fixture 需补 `cleanupRetryable:true`。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划**不新增/不修改** `docs/knowledges/domain` 领域事实（仅做上轮审核待确认事项 ② 的图形与版本收尾，D23）。实现期需**以代码为准**核对以下 6 条，发现不一致则在本分支回写：

1. `C0/00` 不变量 9 + 口径陷阱 27/28：投递矩阵覆盖 `Session.status` 全部 6 态、`requires_action` 为事件级布尔、`idling` 走「入队 + 立即尝试派发」、`creating/connecting/disconnected/ended` 跳过、跨上下文还原工作区 → 对应 `message-delivery.ts` + `message-dispatch.ts`（F1/F2/F34）。
2. `C0/00` 不变量 9 末段：目标集合排除 sender/`HUMAN`/非 `ACTIVE`/无会话；同一接收者保序；投递不写已读、不 resume；失败仅告警 → 对应 `message-dispatch.ts`（F3/F4）。
3. `C0/00` 不变量 3 + 上下文地图 §3.11：会话驱动迁移必须携带 `sessionId`；`FAILED → CREATING` 清旧 `sessionId`；激活前存活校验；全部迁移共用互斥 → 对应 `service.ts` / `member-status-sync.ts`（F5~F11）。
4. `C0/00` 不变量 23 + `01-聚合与实体.md` 清理状态机：销毁序「编排者保护 → 路径校验 → 认领 → 成员 CAS `DESTROYED` → 关会话 → 移除目录」；失败不回滚终态；`ACTIVE` 组编排者副本 `INVALID_STATE` → 对应 `worktree-cleanup.ts`（F12~F15）。
5. `C0/00` 不变量 23/24 + 口径陷阱 26：`cleanupRetryable` 单一口径（`NONE` + `FAILED` + 超租约 `PENDING`），前端不复制租约常量 → 对应 `worktree-cleanup.ts` + `lib/workgroup-worktree.ts`（F17）。
6. `C0/00` 不变量 24 + `01-聚合与实体.md` 汇总读模型：固定 3 次查询、响应不含明细、未读与 `Workgroup.unreadForHuman` 逐字一致、聚合显式 `tenantId` → 对应 `summary.ts`（F35/F36）。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若实现严格按上述口径落地且无偏差，则领域模型保持零 diff（在 PR 描述中说明「已核对，无回写」）。

## 5. 测试矩阵

> 命名空间 **WGSTB**（Workgroup Stability Hardening）：`T-WGSTB*` 后端单测、`T-WGSTB-WEB*` 前端 unit、`T-WGSTB-WEB-B*` 真实浏览器、`API-WGSTB*` API 集成；全仓检索 `WGSTB` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit 纯函数 | T-WGSTB1 | 投递方式归一 | 省略/`null`/`''` → `QUEUE`；`QUEUE`/`queue`/`Interrupt` 归一；非法值 → `INVALID_PARAMS` 且 `details.allowed=['queue','interrupt']` |
| unit 纯函数 | T-WGSTB2 | 6 态 × 2 方式矩阵 | `idling+QUEUE→ENQUEUE_DISPATCH`；`idling+INTERRUPT→STEER`；`running+QUEUE→ENQUEUE`；`running+INTERRUPT→STEER`；`creating/connecting/disconnected/ended→SKIP`；未知状态 → `SKIP` |
| unit 纯函数 | T-WGSTB3 | `requires_action` 口径 | 事件级布尔归入 `running`（矩阵不出现第 7 态）；`STEER` 分支不自行判 cancel（由纠偏统一） |
| unit（agent-api） | T-WGSTB4 | `idling` + `QUEUE` | 调 `enqueue` 后调派发；**无** `steer`/cancel；派发门控未放行时保留 `PENDING` |
| unit（agent-api） | T-WGSTB5 | `running` + `QUEUE` | 仅 `enqueue`；无派发、无 cancel；回合结束边沿由队列派发器消费 |
| unit（agent-api） | T-WGSTB6 | `running` + `INTERRUPT` | 调 `steer`（cancel/超时由纠偏负责）；不直接 `addMessage` |
| unit（agent-api） | T-WGSTB7 | 跳过 / 回滚锁 / 上下文 / 并发 | 跳过态零写入且 debug 日志含 `reason`；`REVERT_IN_PROGRESS` 在 `enqueue` 与 `steer` 两条路径均保留 `PENDING` 且不记 failed（含 `idling+INTERRUPT` 分支）；`resolveSessionWorkspaceByDoc` + `runWithWorkspace` 被调用且归属为会话 `userId`；同接收者顺序、跨接收者并行；单目标失败不影响其它目标 |
| unit（agent-api） | T-WGSTB8 | 旧会话迟到事件 | `member-status-sync` CAS 带 `sessionId`：失配零写入；匹配置 `FAILED` |
| unit（agent-api） | T-WGSTB9 | 激活前存活校验 | 会话 `ended/removed`/缺失 → 关闭会话 + `CREATING → FAILED`，且成员 `sessionId` **等于本次新建会话 id**（F42/D12 保留本次 id）；不写 `ACTIVE` |
| unit（agent-api） | T-WGSTB10 | 重试复位清作用域 | `FAILED → CREATING` 后 `sessionId=null`、`failReason=null`；旧会话事件无副作用 |
| unit（agent-api） | T-WGSTB11 | 互斥顺序 | 归档并发启动：先归档 → 再建员被拒；启动持锁期间归档（`T-WGSTB11b`）→ 归档等待成员锁后收敛 `DESTROYED`；两种顺序均不存在「ARCHIVED 组 + ACTIVE 成员」 |
| unit（agent-api） | T-WGSTB12 | 投递 best-effort | 入队/注入失败不影响消息落库与 `sendMessage` 返回；`resetIdleCycle` 不被投递触发（`T-WGSTB12b` 另覆盖 delivery 缺省/显式/非法与 MCP 读投影） |
| unit（agent-api） | T-WGSTB13 | 销毁终态先行 | `destroyOne` 先 CAS `DESTROYED`（含 `destroyedAt`）再 `acp:stop` → `git:worktree:remove`/`fs:remove-dir`；已 `DESTROYED` 幂等 |
| unit（agent-api） | T-WGSTB14 | 失败不回滚终态 | 控制器离线/移除失败 → 成员仍 `DESTROYED`、清理 `FAILED` + 原因；重试成功 → `REMOVED` |
| unit（agent-api） | T-WGSTB15 | 编排者保护与跳过时机 | `ACTIVE` 组单行 → `INVALID_STATE`，会话未关、清理状态不变、无命令；批量在 `candidates` 过滤**之后**计 `skipped`（不计 `failed`、无 remove 命令）；`NONE`/`GROUP_SHARED` 组（`T-WGSTB15b`）不出现编排者幻影 `skipped`；归档后放行 |
| unit（agent-api） | T-WGSTB16 | `cleanupRetryable` 派生 | `NONE`/`FAILED`/超租约 `PENDING` → true；租约内 `PENDING`/`REMOVED` → false；成员级与组级同口径；边界（恰好 2 分钟）按未过期处理；`attemptedAt` 缺失/未来按中断遗留可重试，且认领 CAS 同步支持（`T-WGSTB16b`） |
| unit（agent-api） | T-WGSTB17 | 越界与认领失败 | 越界 → `WORKTREE_PATH_INVALID` 且成员状态/清理状态不变；租约内 `PENDING` → `skipped` |
| unit（agent-api） | T-WGSTB18 | 租约过期日志 | 超租约重新认领时 `workgroup-worktree-cleanup-lease-expired` warn（含 `attemptedAt`） |
| unit（agent-api） | T-WGSTB19 | 汇总形状与成本 | 响应仅 6 字段；无 members/messages；空列表只发 1 次查询；非空固定 3 次 |
| unit（agent-api） | T-WGSTB20 | 未读同口径 | 广播、定向、排除自己发送、已读消除——与 `buildHumanUnreadFlags` 结果逐条一致 |
| unit（agent-api） | T-WGSTB21 | 计数/过滤/租户 | `memberCount` 排除 `HUMAN`；`archived` 三态；聚合管道显式 `tenantId` + 已鉴权 `groupIds`；排序 `createdAt desc + id asc` |
| unit（agent-api） | T-WGSTB22 | 契约双写 | 新枚举/`WorkgroupSummary`/`workgroupSummaries`/`delivery`/`cleanupRetryable` 与契约逐字段一致 |
| unit（agent-api） | T-WGSTB23 | resolver / MCP / 提示词 | resolver 透传 `archived` 与 `delivery`；`message_send` 缺省不注入、非法值回带集合；**`listMessages`/`listUnread` 返回项不含 `delivery`**（`mapMessage({includeDelivery:false})`）且 `tools/list` 读工具定义无该参数；三套提示词含投递纪律 |
| 前端 unit | T-WGSTB-WEB1 | 投递标签纯函数 | 普通/紧急标签与提示；缺省回落 `QUEUE`；非法草稿回落 |
| 前端 unit | T-WGSTB-WEB2 | 可销毁计数与双判据 | `countDestroyableWorktrees` 按 `cleanupRetryable`；超租约 `PENDING` 计入、租约内排除、`REMOVED` 排除；共享行计入；`excludeSlugs:['orchestrator']` 生效；`hasInFlightPending` 与 `isPendingRetryable` 互斥（同一行不得同时为真）；空态 0 |
| 前端 unit | T-WGSTB-WEB3 | 侧边栏摘要 | 未读/成员数/状态/排序正确；只发摘要查询；归档首次展开才请求、再展开不重复；失败就地重试不清空 |
| 前端 unit | T-WGSTB-WEB4 | WorkgroupPage 刷新 | 归档/删除后以 `DocumentNode` 触发摘要查询；活跃段刷新、已展开归档段刷新、未展开不请求；`GET_WORKGROUP` 详情不变 |
| 前端 unit | T-WGSTB-WEB5 | 建组刷新 | 提交后触发摘要查询，不再用全量 `GetWorkgroups` |
| 前端 unit | T-WGSTB-WEB6 | 投递选择 | 默认普通；切换紧急；提交变量含 `delivery`；切换不丢正文 |
| 前端 unit | T-WGSTB-WEB7 | 消息标记 | 普通/紧急标记渲染；历史消息（无字段）按普通；`text-xs` 语义 token |
| 前端 unit | T-WGSTB-WEB8 | 已读收敛刷新 | 展开未读正文后触发摘要查询（徽标收敛），不等待 15s |
| 前端 unit | T-WGSTB-WEB9 | 轮询与可重试 | 存在 `PENDING && !cleanupRetryable` 时轮询；超租约 `PENDING` 立即停轮询并（成员行与组共享行均）展示「可重试」；重试成功收敛 `REMOVED`；两判据不得取反 |
| 前端 unit | T-WGSTB-WEB10 | 编排者行保护 | `ACTIVE` 组禁用 + 提示 + 不计入批量确认数（`excludeSlugs`）；归档后放行且计入 |
| 前端 unit | T-WGSTB-WEB11 | 批量计数 | 按 `cleanupRetryable` 汇总（成员 + 共享）；`!archived` 时排除编排者 |
| 前端 unit | T-WGSTB-WEB12 | 归档弹窗计数 | 仅超租约 `PENDING` 时展示勾选并默认勾选；全 `REMOVED` 不展示；统计失败降级 |
| browser（L2） | T-WGSTB-WEB-B1 | 侧边栏窄视口 | 375px 两行卡片/未读徽标无横向溢出；超长名称 `truncate` |
| browser（L2） | T-WGSTB-WEB-B2 | 消息页签窄视口 | 投递单选可用；长正文 `wrap-anywhere`；标记不溢出；切换不丢正文 |
| API 集成 | API-WGSTB1~45 | 见独立 spec | [[20261213-feat-workgroup-stability-hardening-api-spec.md]] §4 |
| 回归 | 既有全量 | 零回归 | `tests/api` 串行全量；`workgroup-optimization`/`workgroup-worktree-modes`/`workgroup`/`session-queue` 既有断言；前端 Workgroup 全套；`service.test.ts` 投递用例按新口径回填 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与执行顺序。

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `workgroupmessages.delivery` | agent-api 唯一写方 | 不存在 | `QUEUE`（默认）/`INTERRUPT`；随消息冻结；历史行缺字段按 `QUEUE` 读 | **无**（读侧兜底，不回填） |
| `workgroupmembers.state` | agent-api | `CREATING/ACTIVE/DESTROYED/FAILED` | 语义收敛：Worktree 销毁直接 `DESTROYED`；无结构变更 | **无** |
| `workgroupmembers.sessionId` | agent-api | 既有 | 参与 CAS 条件；`FAILED → CREATING` 清空 | **无** |
| `workgroupmembers.worktreeCleanupState/AttemptedAt` | agent-api | 既有（2 分钟租约） | 语义不变；读侧派生 `cleanupRetryable` | **无** |
| `workgroups.worktreeCleanup*` | agent-api | 既有 | 语义不变；读侧派生 `cleanupRetryable` | **无** |
| `sessionqueuedprompts` | 会话与交互（唯一写方） | 既有 | 工作组只调用服务入口，不直接写 | **无** |

**执行顺序**：

1. Phase 0：改契约与手写 schema → `pnpm --dir apps/agent-web run graphql:codegen`（生成物同提交）→ `graphql:check` + `tsc -b`。
2. Phase 1~4：投递链路、状态机、Worktree、汇总读模型并行落地（均无迁移）。
3. Phase 5：GraphQL/MCP 暴露。
4. Phase 6：前端 codegen 后实现页面（无迁移）。
5. Phase 7：API 集成；领域模型 6 条口径核对；上轮审核待确认事项 ② 文档收尾；无回写则在 PR 描述标注「已核对，无回写」。

**兼容性说明**：

- `delivery` 无需回填：Mongoose 新写入默认 `QUEUE`，历史行读侧 `?? 'QUEUE'`；`WorkgroupMessage.delivery` 非空由 `mapMessage` 兜底，不会因缺字段崩查询（参考 backend-rules「嵌套子文档空值归一」教训）。
- 无索引增删，不存在索引冲突或 `drop` 风险。
- 成员表零结构变更，旧代码回滚后新增 CAS 条件自然失效但数据仍可读。

## 7. 上线单

### 7.1 发布步骤

1. **前置门禁**：
   - `pnpm --dir apps/agent-web run graphql:check`
   - `pnpm --dir apps/agent-web run build`（`tsc -b`）
   - `pnpm --dir apps/agent-web run lint`
   - `pnpm --dir apps/agent-web test`
   - `pnpm --dir servers/agent-api test`
   - `pnpm --dir servers/agent-api run build`
   - `tests/api` 串行全量通过（含新增 `workgroup-stability-hardening.test.ts`）
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-api**：契约（手写 schema）+ 投递策略 + 状态机 + Worktree + 汇总读模型 + MCP。旧前端不传 `delivery` → 默认 `QUEUE`；旧前端不查新字段，功能零回退。
   2. **agent-web**：侧边栏摘要、投递选择、可重试与计数。依赖同版本 agent-api 返回 `workgroupSummaries`/`cleanupRetryable`/`delivery`；前端后发。
3. **无灰度开关**：行为变更（默认不再打断）即发布目的；如需临时回退见 §7.2。
4. **验证冒烟**（真实环境）：
   1. 成员正在执行长任务时，人类发「普通」消息：当前回合不中止，回合结束后成员收到通知；消息列表显示「普通」标记。
   2. 人类发「紧急」消息：成员当前回合被中止，且仅在停下后收到通知；超时未停下时消息仍在待发队列并可被下一轮优先送达。
   3. 成员 `idling` 时发两种消息：均不产生多余 cancel，通知即时送达。
   4. 制造一次成员拉起失败 → 同 slug 重试成功：旧会话迟到 `ended` 不影响新成员（成员保持 `ACTIVE`）。
   5. 平台重启时成员正在创建：成员收敛为「异常」并记录原因，不出现「正常但会话已结束」。
   6. 销毁运行中成员的工作目录：成员立即「已销毁」，Worktrees 显示清理状态；无「继续」入口；失败时仍为「已销毁」+「待清理」可重试。
   7. `ACTIVE` 工作组 Worktrees 页签：`@orchestrator` 销毁按钮禁用并提示；「全部强制销毁」计数不含它；归档后可清理。
   8. 把某行清理状态直写为 `PENDING` 并将 `attemptedAt` 置 3 分钟前：页签展示「可重试」且停止轮询，重试成功收敛「已清理」。
   9. 归档/删除弹窗：全部已清理时不展示勾选；仅超租约 `PENDING` 时仍展示并默认勾选。
   10. 侧边栏：新建工作组立即出现；阅读未读消息后徽标立即收敛；归档/删除后活跃段与归档段均刷新；20 个工作组下轮询请求体不随成员/消息增长。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api（与发布相反；前端先退即可恢复旧交互）。
- **交叉兼容**：
  - 旧 agent-web + 新 agent-api：旧前端不传 `delivery`（默认 `QUEUE`）、不查新字段，功能零回退。
  - 新 agent-web + 旧 agent-api：旧服务端不返回 `workgroupSummaries`/`cleanupRetryable`/`delivery`，新前端查询会失败 → **不允许此组合**；回滚时先回退前端。
- **数据兼容**：无迁移；`delivery` 缺字段按 `QUEUE` 读取；成员表结构不变。已投递到会话队列的 `QUEUE`/`STEER` 项按会话域既有语义继续消费。
- **运行期止损**：投递异常可在服务端把策略矩阵的 `QUEUE`/`INTERRUPT` 分支临时切回「直注 + cancel」（代码开关，无数据迁移）；前端异常回退 agent-web；后端异常回退 agent-api。

### 7.3 监控告警

- **结构化日志**（`component: 'workgroup-message-dispatch'` / `'workgroup-member-status-sync'` / `'workgroup-worktree-cleanup'` / `'workgroup-summary'`）：见 §3.4 事件表；`REVERT_IN_PROGRESS` 单独记 info，避免误判投递失败。
- **指标口径**：
  - `sendWorkgroupMessage` / `message_send` 的 GraphQL/MCP 错误率与 P95 延迟。
  - 投递判决分布（queued / steer / skipped / failed）与 `queue_full` 次数。
  - `workgroupSummaries` P95 延迟与响应字节数（对照 20 组 × 200 消息场景）。
  - `workgroup-member-state-cas-conflict` 与 `workgroup-member-activation-session-dead` 频率。
- **告警口径**：
  - ① `workgroup-message-dispatch-failed` 突增（尤其 `queue_full`）→ 检查会话队列容量与成员活跃度；
  - ② `workgroup-member-activation-session-dead` 突增 → 检查控制器启动回执与平台重启；
  - ③ `workgroup-member-state-cas-conflict` 突增 → 检查并发写入口是否绕过互斥；
  - ④ `workgroup-worktree-cleanup-lease-expired` 突增 → 检查 agent-api 重启与控制器在线率；
  - ⑤ `workgroup-summary-list` `durationMs` 恶化 → 检查聚合索引前缀与组规模。
- **不变量看护**：不存在「成员 `ACTIVE` 且其 `sessionId` 指向会话为 `ended/removed`」的稳定态；`ACTIVE` 组 `@orchestrator` 成员不得进入 `DESTROYED`（Worktree 销毁路径）；`cleanupRetryable` 与租约判定不得出现前端副本；侧边栏列表请求不含成员/消息明细。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 本需求不引入任何新环境变量、开关或密钥 |
| `MONGODB_URI` / `REDIS_URL` 等 | 既有 | 复用 | 见各服务配置 | 队列、纠偏与状态事件链路零变更 |
| `LOG_LEVEL` / `OTEL_*` | 全部 | 复用 | — | 可观测性口径不变 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `service.ts:1060-1072` 落库后 `void this.dispatchMessage(...)` fire-and-forget，异常仅 warn；符合「不阻塞发送方」要求。 |
| F2 | `service.ts:1085-1161` `dispatchMessage` 对每个目标先 `cancelGeneration`（:1128）再 `addMessage`（:1141），两步紧邻、无状态收敛等待；`cancelGeneration` 仅 publish。 |
| F3 | `service.ts:1097-1107` 目标过滤 = 排除 sender / `HUMAN` / 非 `ACTIVE` / 无 `sessionId`；广播按空 `receiverSlugs` 展开。 |
| F4 | `service.ts:1121-1122` 仅 `Session.findById(sessionId).select('status')`，`!session` 或 `status==='ended'` 跳过；`connecting`/`disconnected`/`creating` 仍会进入 cancel+注入。 |
| F5 | `member-status-sync.ts:44-49` CAS 仅 `{_id, state:'ACTIVE'}`，**缺 `sessionId`**；旧会话迟到 `ended` 会误杀重试后的新成员。 |
| F6 | `service.ts:388-400` 激活序为「`addMessage` → CAS `{_id, state:'CREATING'}`」，**未重读会话存活**、未持成员互斥。 |
| F7 | `service.ts:845-860` `FAILED → CREATING` 重试复用同一行，**不清旧 `sessionId`**、未持互斥。 |
| F8 | `service.ts:906-915` 拉起失败 `CREATING → FAILED` CAS 未持互斥。 |
| F9 | `service.ts:944-955` `destroyMember` CAS 与关会话未持互斥。 |
| F10 | `service.ts:1549-1561` `archiveGroup` 逐成员 CAS 未持互斥。 |
| F11 | `service.ts:1845` 恢复钩子已用 `workgroupMemberStateMutex` 且 CAS 校验 `sessionId`（既有正确样板）。 |
| F12 | `worktree-cleanup.ts:488-605` `destroyOne` 只关会话/删目录，**不收敛成员 `DESTROYED`**，随后被状态同步置 `FAILED`（目录已删却可「继续」）。 |
| F13 | `worktree-cleanup.ts:502-505` 租约内 `PENDING` → `skipped`；`:524-549` CAS 认领（`NONE`/`FAILED`/超租约 `PENDING`）。 |
| F14 | `worktree-cleanup.ts:55-83` 两个视图接口**无 `cleanupRetryable`**；`:299-366` 行装配未派生该字段。 |
| F15 | `worktree-cleanup.ts:844-861` 批量入口已对「`ACTIVE` 组共享副本」计 `skipped`（可复用为编排者保护样板）。 |
| F16 | `worktree-cleanup.ts:863-874` 成员候选 = `MEMBER_ISOLATED` 且有路径，**含 `@orchestrator`**（`PER_MEMBER` 组），当前无 `ACTIVE` 组保护。 |
| F17 | `apps/agent-web/src/lib/workgroup-worktree.ts:56-72` `isDestroyableCleanupState` 仅 `NONE`/`FAILED`，`countDestroyableWorktrees` 同口径；无租约判定。 |
| F18 | `WorkgroupsPanel.tsx:165-175` 活跃段用 `GET_WORKGROUPS`（`cache-and-network` + 15s 轮询）；`:94-102` 归档段首次展开才查询。两者都会拉取全部成员与消息。 |
| F19 | `graphql/workgroup.ts:246-272` `WORKGROUP_FIELDS` 含 `members { ... }` 与 `messages { ... }`，是列表请求体随数据量放大的根因。 |
| F20 | `WorkgroupPage.tsx:73-75` 归档 mutation `refetchQueries:[GET_WORKGROUPS]`；`:118-124` 删除 mutation 同。 |
| F21 | `CreateWorkgroupDialog.tsx:141-144` 建组 mutation `refetchQueries:[GET_WORKGROUPS]`。 |
| F22 | `WorkgroupMessagesTab.tsx:77-79` 人类展开未读正文后 `client.refetchQueries({ include: [GET_WORKGROUP, GET_WORKGROUPS] })`。 |
| F23 | `WorkgroupMessagesTab.tsx:61-74` 发送表单状态只有 body/receivers/subject/description/slug，无投递方式；`:140-148` 提交 `input` 无 `delivery`。 |
| F24 | `WorkgroupWorktreesTab.tsx:131-146` `hasPending` 为「任一 `cleanupState==='PENDING'`」→ `startPolling(5000)`，无租约判定（超时后永久轮询）。 |
| F25 | `WorkgroupArchiveDialog.tsx:50-56` 待销毁数量 = `countDestroyableWorktrees(rows, shared)`（仅 `NONE`/`FAILED`），漏掉「超租约 `PENDING`」这一唯一剩余可清理项。 |
| F26 | `models/workgroup-message.ts:9-31` 无 `delivery` 字段；索引仅 `(workgroupId, slug)` 与 `(workgroupId, createdAt)`。 |
| F27 | `platform-servers.ts:82-99` `message_send` 无 `delivery`，描述仍写「广播会立即打断全部接收者」；`member-tools.ts:49-57` 未透传。 |
| F28 | `service.ts:971-1074` `sendMessage` 入参无 `delivery`；`WorkgroupMessage.create`（:1033-1042）未写该字段；`mapMessage`（:244-258）未输出。 |
| F29 | `service.ts:146-151` 已有内部接口 `WorkgroupSummary`（MCP `workgroup_list` 用），与新增 GraphQL `WorkgroupSummary` **同名但语义不同**（前者 `workgroupId`，后者 `id`）。 |
| F30 | `graphql/schemas/workgroup.ts:186-188` Query 仅 `workgroups`/`workgroup`；`:194-196` Mutation 含 `sendWorkgroupMessage`；无新类型/字段。 |
| F31 | `graphql/schemas/workgroup.test.ts:18-42` `COMPARED_DEFINITIONS` 未含 `WorkgroupMessageDelivery`/`WorkgroupSummary`。 |
| F32 | `session-queue.ts:167-189` `enqueue`（仅 `QUEUE`）与 `createSteer`；`session-queue-steering.ts:47-85` `steer` 在 `idling` 时直接后置派发、`running` 时 `beginCancel`、其它态保留 `PENDING`（**已完整覆盖矩阵中 `STEER` 语义**）。 |
| F33 | `session-queue-dispatcher.ts:71-80` `trigger !== 'idle'` 且回滚持锁 → 抛 `CheckpointError('REVERT_IN_PROGRESS')`；`trigger === 'idle'` 仅 info 跳过。 |
| F34 | `session-workspace.ts:24-37` `resolveSessionWorkspaceByDoc(session)`：无 `workspaceId` → `undefined`（保持 `{userId}` 口径）、不可访问 → `null`。 |
| F35 | `models/workgroup.ts` 具备 `tenantId`（:38）、`status`（:66）、`archivedAt`/`deletedAt`（:73-74）；`WorkgroupMessage`/`WorkgroupMessageRead` 均带 `tenantId` 与 `(messageId, memberSlug)` 唯一索引。 |
| F36 | `human-unread.ts:33-51` 未读判定单一来源（`receiverSlugs` 含 `human` 或空、`senderSlug !== 'human'`、无 `(messageId,'human')` 已读）。 |
| F37 | `tests/api/src/agent-api/workgroup-optimization.test.ts:255-355` fake controller 已应答 `acp:start/stop/cancel`、`git:worktree:add/remove`、`fs:remove-dir`；`session-queue.test.ts:207-264` 已示范用 `acp:message`/`acp:prompt:start/complete` 驱动状态与投递观测，可直接复用。 |
| F38 | `keyed-mutex.ts:17-28` **非可重入**：同异步上下文嵌套同 key 立即抛错；因此成员锁必须放在最外层操作，禁止嵌套。 |
| F39 | `index.ts:282-287` 迁移列表止于 `migration043WorkgroupWorktreeModes`；本需求无新迁移。 |
| F40 | `contracts/workgroup.graphql:272-285` `WorkgroupMessage` 无 `delivery`；`:314` 起 `WorkgroupMessageInput` 无 `delivery`；`WorkgroupWorktree`/`WorkgroupSharedWorktree` 无 `cleanupRetryable`。 |
| F41 | `service.ts:1387-1403` `listMessages` 与 `:1425-1467` `listUnread` 均复用 `mapMessage()`，且是 `member-tools.ts:42/65` 的 MCP 读入口 → 若 `mapMessage` 无条件带 `delivery`，读工具会违反提案 §3.2「读工具不透出 `delivery`」。 |
| F42 | `service.ts:369-397`：`sessionService.create` 返回后才拿到 `sessionId`，但 `WorkgroupMember.updateOne`（:372-387）只写 worktree 快照，`sessionId` 直到 `CREATING → ACTIVE` CAS（:393-397）才首次落库 → 现有实现下失败路径无法「保留本次 `sessionId`」。 |
| F43 | 行为收紧的存量断言：`tests/api/.../workgroup-optimization.test.ts` `API-WGWT4`（:1091-1114）批量越界期望 `{skipped:0,rejected:2}`、`API-WGWT6`（:1071）注释「orchestrator 有 worktree，会被清理」；`apps/agent-web/.../__tests__/WorkgroupWorktreesTab.test.tsx` `T-WGWT-WEB2`（:180-200，确认数 2）与 `T-WGWT-WEB3`（:202-215，直接点 orchestrator 行）。 |
| F44 | `service.test.ts:41-49` mock `sessionService.create` 仅返回 `{ id: '507f1f77bcf86cd7994390a1' }`；`:122-124` `beforeEach` 同样只 reset 该 mock，**不在内存 Mongo 插入 `Session` 文档** → 新增激活前 `Session.findById` 校验会使既有建组/建员用例全红。 |
| F45 | `session-queue-steering.ts:12-14` `STEER_TIMEOUT_MS=30_000` / `STEER_GIVEUP_MS=60_000` **硬编码无 env 注入**；`:69-78` `idling` 分支 `settleAfterMutation(...,'steer')` → `tryDispatch('steer')`，在回滚持锁时同样抛 `REVERT_IN_PROGRESS`（不只是 `enqueue` 触发路径）。 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 测试命名空间 `WGSTB`；API 文件 `workgroup-stability-hardening.test.ts` + `-support.ts`。 | 全仓检索无冲突；与既有 `workgroup-*` 套件并列可独立执行。 |
| D2 | `delivery` 持久化大写枚举 `QUEUE`/`INTERRUPT`；MCP 入参小写 `queue`/`interrupt` 归一；非法值统一 `INVALID_PARAMS` 且 `details.allowed=['queue','interrupt']`。 | 契约枚举与 MCP 习惯解耦，错误可读、可被 LLM 纠正。 |
| D3 | 投递拆成「纯判决（`message-delivery.ts`）+ 编排（`message-dispatch.ts`）」两层，依赖注入以便表驱动测试；`service.dispatchMessage` 删除。 | 提案 §2.4「纯决策矩阵 + 可注入副作用」；避免 IO 与判决耦合。 |
| D4 | `idling + QUEUE` = `enqueue` 后 `tryDispatch('enqueue')`；捕获 `REVERT_IN_PROGRESS` 记 info「已入队延迟派发」，保留 `PENDING` 不记失败。 | 复用队列 FIFO/门控/回滚锁（提案 §5.1）；落实审核待确认事项 ③。 |
| D5 | `idling + INTERRUPT` 走 `steer`（其内部已后置派发且**不下发 cancel**）。 | 与 `session-queue-steering.ts:70-78` 既有语义一致，避免二次实现。 |
| D6 | `running + QUEUE` **只入队**，不调用派发（等 `idling && promptCompleted` 边沿）。 | 派发器 `dispatchWithinLock` 要求 `status==='idling'`，此时尝试必空转。 |
| D7 | `running + INTERRUPT` 走 `steer`（cancel/30s/60s 由纠偏单例统一）。 | 提案 §6.1「紧急打断的收敛实现」选择 B。 |
| D8 | `creating`/`connecting`/`disconnected`/`ended`/文档缺失一律**零写入跳过**，仅 debug 日志。 | 队列自动派发只挂 `idling && promptCompleted`，入队会滞留（提案 §6.1）。 |
| D9 | 实际投递前 `resolveSessionWorkspaceByDoc` + `runWithWorkspace`，归属主体用**会话 `userId`**；解析为 `null` 视为不可写 → 跳过 + warn；`undefined` 保持 `{userId}` 口径。 | 提案 §3.4；避免团队工作区下 `actorFilter` 退化误判 `Session not found`。 |
| D10 | 同一接收者串行复用现有 `dispatchMutex`（key `workgroup-dispatch:${workgroupId}:${memberSlug}`），接收者之间并行。 | 保持「入队序 = 发送序」；与既有实现一致，缩小改动面。 |
| D11 | 成员互斥放在**最外层操作**（`createMember`/`createGroupCore` 的整个启动段、`destroyMember`、`archiveGroup` 单成员、Worktree 收敛段），`startMemberSession` 契约改为「调用方已持锁」；严禁嵌套。 | `KeyedMutex` 非可重入（F38）；嵌套会立即抛错。 |
| D12 | `CREATING → ACTIVE` 前重读 `Session.status`，`ended/removed`/缺失 → 关会话 + 同锁内 `CREATING → FAILED`，并**保留本次 `sessionId`**（建会话成功后与 worktree 快照同一次 `updateOne` 落库，F42）；抛 `WORKGROUP_MEMBER_START_FAILED`。 | 提案 §5.2「激活语义」；消灭僵尸正常态，且失败行可追溯「本次会话已建出」。 |
| D13 | `FAILED → CREATING` 同步清 `sessionId` 与 `failReason`（`worktreeScope/Path/Branch` 不动）。 | 提案 §5.2；旧会话迟到事件必然失配。 |
| D14 | `ACTIVE` 组 `@orchestrator` 独立副本：单行抛 `INVALID_STATE`；批量在 `candidates`（`MEMBER_ISOLATED && worktreePath`）过滤**之后**直接产出 `skipped` 条目（不捕获异常误计 `failed`，也不在 `NONE`/`GROUP_SHARED` 组产生幻影 `skipped`）；归档/删除后放行；前端禁用且不计入批量确认数，归档/删除弹窗照常计入。 | 提案 §5.3 步骤 0；审核待确认事项 ①；F43。 |
| D15 | `cleanupRetryable` 由服务端纯函数派生（租约常量单一来源），成员级与组级同口径；前端**不做时间比较、不复制常量**。 | 提案 §6.1「可重试判定位置」；口径漂移防线。 |
| D16 | 汇总读模型独立模块 `summary.ts`；内部 MCP 视图接口 `WorkgroupSummary` 改名 `WorkgroupListEntry`，GraphQL 类型沿用契约名 `WorkgroupSummary`。 | F29 同名不同义，改名消除歧义；GraphQL 类型名对前端友好。 |
| D17 | 汇总排序固定 `createdAt desc + _id asc`，与侧边栏既有 `sortWorkgroups` 一致。 | 防 15s 轮询跳动；与现状展示一致。 |
| D18 | **无新增迁移、无索引变更**；`delivery` 历史行读侧兜底 `QUEUE`。 | 提案 §8.4；避免一次性回填成本与锁风险。 |
| D19 | 前端可销毁统计单一口径改为 `cleanupRetryable`；`countDestroyableWorktrees` 保留函数名并新增 `excludeSlugs`；轮询与「可重试」拆成两个互斥纯函数（`hasInFlightPending` / `isPendingRetryable`），**不得互相取反复用**。 | PRD 功能点 6；提案 §5.3；避免双口径与轮询反转。 |
| D20 | 轮询条件 = 存在「`PENDING` 且 `cleanupRetryable === false`」的行；出现超租约 `PENDING` 立即 `stopPolling` 并展示「可重试」。 | 提案 §5.3「前端收敛」；消除无边界轮询。 |
| D21 | 侧边栏活跃段/归档段 + 归档/删除、新建工作组、人类已读收敛三处刷新全部迁移 `GET_WORKGROUP_SUMMARIES`；`GET_WORKGROUPS` 保留但标注「非列表推荐路径」。 | 提案 §5.4「前端迁移」；漏迁任一处会退化为等待轮询。 |
| D22 | MCP 读工具（`messages_list`/`messages_unread`/`message_body`）**不透出** `delivery`；仅人类前端展示。 | 提案 §3.2；不扩大 Agent 工具面。 |
| D23 | 上轮审核待确认事项 ② 的领域模型 Mermaid 边标签、`workgroupCleanupState` 旧括注与 PRD/提案版本号（统一 `v1.1`）随本分支提交；不改领域事实。 | 审核结论非阻断建议，顺延至实现阶段；文档一致性收尾。 |
| D24 | `REVERT_IN_PROGRESS` 在投递侧归类为「已入队、延迟派发」（info，`event: workgroup-message-dispatch-deferred-revert`），不得计入 `dispatch-failed`；**`ENQUEUE_DISPATCH` 与 `STEER` 两条派发触发路径统一捕获**（`steer()` 的 `settleAfterMutation(...,'steer')` 同样会抛，F45）。 | 队列项仍 `PENDING` 不丢失，误报会污染投递失败告警（审核待确认事项 ③）。 |
| D25 | `admin-web`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller` 零改动；不新增 E2E。 | 本需求只触达 agent-api + agent-web + 契约；投递语义需 fake controller 确定性控制，E2E 会引入 LLM 不确定性假红。 |
| D26 | MCP 读投影由**服务层**单一实现：`mapMessage(message, unread, { includeDelivery })`，`listMessages`/`listUnread` 传 `false`；`member-tools.ts` 不二次拼装。 | 避免「视图带字段 → 读工具泄漏」；单点可测（`T-WGSTB23`）。 |
| D27 | 成员启动持锁后**复核**成员 `state==='CREATING'` 且组 `ACTIVE`（未软删），不满足即抛 `INVALID_STATE` 且不建会话。 | 与归档/销毁并发时避免「白建孤儿会话再关闭」，缩小互斥外窗口。 |
| D28 | `summary.ts` 的 `tenantIds`/`groupIds` 保持 `.lean()` 返回的 `ObjectId` 实例；`aggregate()` 不做字符串转型，`$match`/`$lookup` 全按 `ObjectId` 等值。 | Mongoose `aggregate` 不自动转型，转 `String` 会导致计数恒 0 的静默错误。 |
| D29 | 前端主动刷新统一用 `DocumentNode` 形式：`refetchQueries: [GET_WORKGROUP_SUMMARIES]`（点击已读用 `include: [GET_WORKGROUP, GET_WORKGROUP_SUMMARIES]`），**不显式传 `variables`**。 | Apollo 按活跃查询各自的变量重取：活跃段 + 已展开的归档段都刷新，未展开的归档段不误请求；显式 `{archived:undefined}` 反而可能命中错误缓存键。 |

## 9. 验收 checklist

### Phase 0 contract

- [ ] `contracts/workgroup.graphql` 新枚举/新类型/新查询/`delivery`/`cleanupRetryable` 完整，注释含「发送期意图」「单一口径」。
- [ ] `graphql/schemas/workgroup.ts` 与契约逐字段一致；`graphql/schemas/workgroup.test.ts` 新定义纳入。
- [ ] `pnpm --dir apps/agent-web run graphql:check` 与 `pnpm --dir apps/agent-web run build` 零错误。

### Phase 1 delivery

- [ ] `T-WGSTB1~7` 全绿：矩阵覆盖 6 态 × 2 方式；`idling+QUEUE` 入队后派发且无 cancel；`running+QUEUE` 仅入队；`running+INTERRUPT` 走 steer；跳过态零写入；`REVERT_IN_PROGRESS` 保留 `PENDING` 记 info；上下文还原与会话 `userId` 归属。
- [ ] `delivery` 缺省链与历史消息兜底正确；MCP 非法值回带 `['queue','interrupt']`。
- [ ] 投递失败不影响消息落库与 `sendMessage` 返回；`resetIdleCycle` 不被投递触发。

### Phase 2 member state

- [ ] 全部迁移入口接入 per-member 互斥（启动/重试复位/拉起失败/销毁/归档/失效同步/恢复钩子/Worktree 收敛），无嵌套锁；持锁后复核成员 `CREATING` 与组 `ACTIVE`（不满足不建会话）。
- [ ] 会话驱动迁移携带 `sessionId`；`FAILED → CREATING` 清空旧 `sessionId`；建会话成功后**立即回写本次 `sessionId`**，激活失败时 `FAILED` 保留本次 id；激活前存活校验生效。
- [ ] 归档与启动并发最终唯一态；重复结束通知幂等；`service.test.ts` 的 mock 已 seed 存活 `Session` 文档（F44）。
- [ ] `T-WGSTB8~12` 全绿。

### Phase 3 worktree

- [ ] 销毁活跃成员：先 `DESTROYED` 再关会话/删目录；失败不回滚终态。
- [ ] `ACTIVE` 组编排者副本：单行 `INVALID_STATE`、批量在 `candidates` 之后计 `skipped`（`NONE`/`GROUP_SHARED` 组无幻影 skipped）、前端禁用且不计入；归档后放行。
- [ ] `cleanupRetryable` 五态正确；租约过期日志存在；越界/认领失败不改状态。
- [ ] `T-WGSTB13~18` 全绿。

### Phase 4 summary

- [ ] 固定 3 次查询（空列表 1 次）；响应仅 6 字段。
- [ ] 未读与 `Workgroup.unreadForHuman` 逐条一致；`memberCount` 排除 `HUMAN`；`archived` 三态；聚合显式 `tenantId`。
- [ ] `T-WGSTB19~21` 全绿。

### Phase 5 GraphQL/MCP

- [ ] `workgroupSummaries` 可用；`sendWorkgroupMessage.delivery` 透传；`cleanupRetryable` 可读。
- [ ] MCP `message_send.delivery` 可用；**`messages_list`/`messages_unread` 输出不含 `delivery`**；提示词纪律同步。
- [ ] `T-WGSTB22~23` 全绿。

### Phase 6 frontend

- [ ] 侧边栏改用摘要查询，活跃 15s / 归档首次展开 / 失败重试三态不变；不请求成员与消息明细。
- [ ] 新建工作组、阅读未读、归档/删除三处立即刷新（不等 15s）。
- [ ] 消息页签投递方式选择（默认普通）与消息标记；历史消息按普通展示。
- [ ] Worktrees 页签：`hasInFlightPending` 驱动轮询、`isPendingRetryable` 驱动「可重试」（成员行与共享行一致）；`ACTIVE` 组编排者行禁用；批量计数按 `cleanupRetryable` 且 `!archived` 排除编排者。
- [ ] 归档/删除弹窗计数按 `cleanupRetryable`（含编排者、`N==0` 不展示勾选）。
- [ ] 375px 无横向溢出；`T-WGSTB-WEB1~12/B1~B2` 全绿；`T-WGWT-WEB2/3/4` 已按新口径回填。

### Phase 7 QA & release

- [ ] `API-WGSTB1~45` 全绿（串行、独立用户/实例）。
- [ ] `tests/api` 全量串行通过；agent-api 单测、agent-web unit+browser 全绿；`API-WGWT4/6` 与 `T-WGWT-WEB2/3/4` 回填完成（F43）。
- [ ] 领域模型 6 条口径核对完成；上轮审核待确认事项 ② 文档收尾完成；无回写则在 PR 描述标注「已核对，无回写」。
- [ ] 上线单 §7 冒烟项全部通过；无新增环境变量与迁移。

## 10. 命令参考

```bash
# 契约与前端生成
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 后端
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# 前端
pnpm --dir apps/agent-web test
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run lint

# 编排与集成测试（仅 Aspire）
aspire start && aspire wait agent-api controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 地址> \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workgroup-stability-hardening.test.ts
```

## 11. 相关文档

- 关联技术提案：[`../proposals/20261213-feat-workgroup-stability-hardening.md`](../proposals/20261213-feat-workgroup-stability-hardening.md)
- 关联 PRD：[`../../product/draft/20261213-workgroup-stability-hardening.md`](../../product/draft/20261213-workgroup-stability-hardening.md)
- 独立 API spec：[`20261213-feat-workgroup-stability-hardening-api-spec.md`](20261213-feat-workgroup-stability-hardening-api-spec.md)
- 契约：[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)、[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)、[`contracts/observability.md`](../../../contracts/observability.md)
- 领域模型：[`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`](../../knowledges/domain/C0-工作群组/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/C0-工作群组/01-聚合与实体.md)、[`50-会话与交互/00-上下文概览.md`](../../knowledges/domain/50-会话与交互/00-上下文概览.md)
- 前置计划：[`20261212-feat-workgroup-worktree-modes.md`](20261212-feat-workgroup-worktree-modes.md)、[`20261212-feat-workgroup-member-runtime-idle.md`](20261212-feat-workgroup-member-runtime-idle.md)
- 规范：[`common-rules.md`](../common-rules.md)、[`backend-rules.md`](../backend-rules.md)、[`frontend-rules.md`](../frontend-rules.md)、[`ui-ux-standards.md`](../ui-ux-standards.md)、[`frontend-testing-architecture.md`](../frontend-testing-architecture.md)、[`../../../tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)
- Issue：[Deliay/z-agent-gear#763](https://github.com/Deliay/z-agent-gear/issues/763)
