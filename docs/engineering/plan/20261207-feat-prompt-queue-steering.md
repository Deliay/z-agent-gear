---
description: 会话消息队列（Prompt Queue）与运行中纠偏（Steering）实现计划——SessionQueuedPrompt 持久化队列（agent-api 唯一事实源）+ idle 边沿 FIFO 派发器（Mongo CAS + dispatchInFlight 在途门控 + queuedPromptId 幂等键滞留自愈 + 后台上下文 runWithWorkspace 还原）+ Steering「安全中断 → 优先续发」兜底与 prompt.midRunInject 预留能力位 + queue:changed / queue:error SSE 与 QueuedPromptBar 队列管理；含 F1~F21 代码事实核对、D1~D16 计划期裁决、T-PQ*/API-PQ*/E2E-PQ* 测试矩阵与上线单
type: Permanent
---

# 会话消息队列（Prompt Queue）与运行中纠偏（Steering）实现计划

**功能名称**: 会话消息队列与运行中纠偏
**关联提案**: [[../proposals/20261207-feat-prompt-queue-steering.md]]
**关联 PRD**: [[../../product/draft/20261207-prompt-queue-steering.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-07
**feat-branch**: `feature/20261207-prompt-queue-steering`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`（SessionQueuedPrompt 聚合、待发队列与运行中纠偏状态流转）、`30-控制器/00-上下文概览.md`（能力矩阵 25→26 项 `prompt.midRunInject`）、`01-通用语言-术语表.md`、`02-上下文地图.md`（提案节点已按「方案预对齐」同步并标注 Issue #720；本计划 §4.2 列实现期以代码为准的回写清单，计划期已先行修正 `01-聚合与实体.md` 一处实现机制措辞——D3）

> 本计划是 [[../proposals/20261207-feat-prompt-queue-steering.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地会话待发队列与运行中纠偏四层全栈：

1. **契约增量**：`contracts/` 四文件落地提案 §3 冻结口径（`QueuedPrompt`/`PromptPart`/双枚举、`Session.queuedPrompts`、`queuedPrompt` 单条 Query、5 个 Mutation、SSE `queue:changed`/`queue:error`、Redis `session:queue` 信封），契约双写守卫先红。
2. **持久化队列与派发器（agent-api）**：`SessionQueuedPrompt` 模型（`sessionqueuedprompts`，唯一写方 agent-api）+ 队列服务（入队/编辑/删除/提升、上限 20、校验逐字复用 `addMessage`）+ 派发器（`running|requires_action → idle` 边沿 FIFO 消费、STEER 优先、Mongo CAS 认领、一轮一条、`dispatchInFlight` 在途门控、`queuedPromptId` 幂等键滞留自愈）。
3. **Steering 闭环（agent-api + agent-controller）**：`steerSession` 新建/提升 STEER 项 → 一期通用兜底「安全中断 `acp:cancel` → `idle` 边沿 → 优先续发」+ 30s/60s 超时兜底（不卡死、不丢内容）+ 在途 `acp:cancel` 与单例 timer 复用；`capabilities.ts` 新增预留能力位 `prompt.midRunInject`（一期恒 `none`，直推分支仅预留判定位）。
4. **前端队列交互（agent-web）**：`InputBox` 运行态解锁与三按钮态（加入队列 / 立即纠偏 / 停止）、`QueuedPromptBar` 队列管理条（查看/编辑/删除/置顶纠偏/占位卡片/恢复提示）、`SessionView` + 会话级队列状态容器（SSE `queue:changed` 全量覆盖 + GraphQL 刷新恢复）。
5. **收口**：API 集成测试 spec 独立交付（API-PQ\*）、TDD 全链路覆盖、迁移 035、领域模型按代码事实回写、上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- **原生 mid-run inject 协议对接与 Harness 侧实现**——仅预留 `prompt.midRunInject` 能力位与直推分支判定位；一期所有 Harness 走「安全中断 → 优先续发」兜底。
- `servers/controller-api` 功能变更——派发复用 `session:message`（input 转发）、纠偏复用 `session:command acp:cancel`，无新增 WS 事件、无模型变更（§3.2 零改动理由）。
- 队列的跨设备离线推送（仅会话页在线 SSE 同步 + 刷新恢复）、队列持久化历史回放（成功派发即删除，消息本体由 `acpmessages` 承载）。
- `sendSessionMessage` 既有语义变更（D2：运行态仍即写即发，前端运行态路由到入队/纠偏入口）、`cancelGeneration`「停止」语义变更、bridge `inputQueue` 职责变更。
- 工作流节点会话 / 工作组角色会话的队列语义定制（复用同一链路，无特殊编排）。
- 计费、admin 管理面、云电脑通道相关改动。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>GraphQL / SSE / Redis 四文件增量<br/>双写守卫先红] --> P1[Phase 1 agent-api 模型与队列服务<br/>SessionQueuedPrompt + 迁移 035<br/>+ 队列服务 CRUD/校验/投影/事件<br/>T-PQM* 先红]
    P1 --> P2[Phase 2 agent-api 派发器与 Steering<br/>边沿派发 + CAS + dispatchInFlight 门控<br/>+ 幂等键滞留自愈 + 超时兜底<br/>T-PQD* / T-PQS* 先红]
    P2 --> P3[Phase 3 GraphQL + SSE + 能力位<br/>Query/Mutation resolver + queue:changed<br/>+ prompt.midRunInject 26 项<br/>T-PQG* / T-PQE* / T-PQC* 先红]
    P3 --> P4[Phase 4 agent-web 前端<br/>InputBox 三态 + QueuedPromptBar<br/>+ 队列状态容器 + SSE 消费<br/>T-PQW* / T-PQWB* 先红]
    P4 --> P5[Phase 5 QA 收口<br/>tests/api API-PQ* + tests/e2e E2E-PQ1/2<br/>+ 全量回归]
    P5 --> P6[Phase 6 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；队列服务（Phase 1）是派发器/Steering（Phase 2）与 GraphQL/SSE（Phase 3）的共同底座；`addMessage` 幂等键扩展（D4）随 Phase 1 落地；前端（Phase 4）硬依赖 Phase 3 的 GraphQL/SSE 面；`capabilities.ts` 26 项（Phase 3）与 agent-api 无运行期耦合，可并行。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：agent-api（含迁移 035）→ agent-gear（能力 26 项）→ agent-web；任意单版本回退安全（§7.2），无灰度开关依赖。
- **改动收敛**：改动集中在 `contracts/`、`servers/agent-api/src/{models,services,graphql,migrations}`、`packages/agent-controller/src/acp/capabilities.ts`、`apps/agent-web/src/{components/session,stores,hooks,graphql}`、`tests/{api,e2e}/src` 与 `docs/knowledges/domain/`，随 `feature/20261207-prompt-queue-steering` 同 PR（主 PR #729 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session.graphql` | 修改 | 提案 §3.1 全量增量：`enum QueuedPromptMode { QUEUE STEER }`、`enum QueuedPromptStatus { PENDING DISPATCHING CANCELLED }`、`type PromptPart`（`type: String!` 归一化字符串，不复用 `PromptPartType` 枚举——attachments 归一化产生 audio/resource/resource_link；`text/data/mimeType/name/uri/description/size/title` 全字段）、`type QueuedPrompt`（含 `error: String`）、`type Session` 增 `queuedPrompts: [QueuedPrompt!]!`（注释形态对齐 `plans`，:553-554）、`type Query` 增 `queuedPrompt(sessionId: ID!, queuedPromptId: ID!): QueuedPrompt`、`type Mutation` 增 `enqueueSessionPrompt` / `updateQueuedPrompt` / `removeQueuedPrompt` / `steerSession` / `dispatchQueuedPrompt`（签名与语义注释逐字对齐提案 §3.1.3 语义约定表，注释风格对齐 `sendSessionMessage` :831-835）；`PromptPartType` / `PromptPartInput` / `MessageAttachmentInput`（:231-261）零改动（输入枚举保持 `text\|image`） | 提案 §3.1 |
| `contracts/agent-session-websocket.md` | 修改 | ① §4.1 增 `queue:changed` 事件节（全量快照语义、摘要投影、触发点清单、连接初态不推、刷新恢复走 GraphQL，形态对齐 `terminal:*` 小节 :2532-2543）与 `queue:error` 事件节（`kind: dispatch_failed \| steer_timeout`，独立事件不复用 `session_error` 的理由行文）；② 增 Redis `session:queue` 信封节（`{sessionId, event: 'changed' \| 'error', queuedPrompts?, error?, _meta?}`，对齐 §2.45 `session:plan` :1451-1460 形态）；③ 连接初态快照序列（:2444 与 openapi :19-25）注明维持 `history → status → subagents` 不变 | 提案 §3.2/§3.3 |
| `contracts/agent-session.openapi.yaml` | 修改 | `/session/{id}/stream` SSE examples 增 `queue_changed`（快照示例，摘要投影 `data: null`）与 `queue_error`（示例），对齐 `plan_changed`/`plan_removed`（:82-95）先例形态 | 提案 §3.2；F18 |
| `contracts/mcp-forward-redis.md` | 修改 | 频道清单与 §8 关联平台频道（:144-148）增 `session:queue`（agent-api → agent-api SSE 回环，`event:'changed'\|'error'`）；:138 `_meta` 受影响频道清单补 `session:queue`（对齐 `session:terminal` 先例） | 提案 §3.3 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**，仿既有枚举/字段比对用例 :126-149/:411-527）：`QueuedPromptMode`/`QueuedPromptStatus` 枚举双向同现 + 取值逐字、`QueuedPrompt`/`PromptPart` 字段名与类型集、`queuedPrompt` Query 签名、5 个 Mutation 签名、`Session.queuedPrompts` 同现、Mongoose `SessionQueuedPrompt.schema.path('mode'/'status').enumValues` 三方比对 | F9 |

### 3.2 backend

#### agent-api（核心：模型 + 队列服务 + 派发器 + Steering + GraphQL + SSE）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/session-queued-prompt.ts` | 新增 | `SessionQueuedPrompt` Mongoose 模型（提案 §4.1 全字段：`sessionId` ref Session 必填 index / `mode` 默认 QUEUE / `status` 默认 PENDING / `content` 必填 / `parts` Mixed 默认 [] / `attempts` 默认 0 / `error` 可空截断 ≤500 + timestamps）；索引 `{sessionId: 1, status: 1, createdAt: 1}`（schema 声明 + 迁移 035 兜底，§6）；**无 userId/tenantId、不挂 tenant-scope / workspace-scope 插件**（对齐 `acp-message.ts` / `session-plan.ts` 会话子文档口径，D8）；文档注释注明「唯一写方 agent-api，controller-api / agent-gear 不读不写」 | 提案 §4.1/§3.5 |
| `servers/agent-api/src/services/session-queue.ts` | 新增 | 队列服务（唯一写方）：`enqueue` / `update` / `remove` / `steer`（新建与提升）/ `listSummary`（摘要投影）/ `getQueuedPrompt`（单条全量）/ `publishQueueChanged` / `publishQueueError`；内容校验逐字复用 `SUPPORTED_ATTACHMENT_TYPES`（session.ts:136）、`isEffectivePromptPart`（:139-155）、`attachmentToPromptPart`（:158-170）与 12MB 上限（:1987）——错误文案逐字：`empty prompt` / `prompt parts too large` / `use steerSession for steering` / `provide either content or queuedPromptId` / `queue is full`（`QUEUE_FULL`）/ `queued prompt not found or already dispatched`（`QUEUED_PROMPT_NOT_FOUND`）；仅 `PENDING` 可编辑/删除/提升；`updateQueuedPrompt` 的 `parts: []` **特例**（D15）：不走 parts 归一化重算（`addMessage` parts 分支全空抛 `empty prompt` 不可直用），按纯文本口径校验 `content.trim()` 非空、落库 `parts=[]` 且 `content=trim`，派发时 parts 空不传 parts；per-session 串行段（复用 `KeyedMutex`，`resumeMutex` 先例 session.ts:267）内做上限计数（PENDING ≤ 20）与落库；`mapQueuedPrompt` 投影（D3）；「先落库后 publish」per-key 串行（backend-rules 并发口径）；空闲态入队/steer 的**后置派发 `await` 完成后返回**（D16，返回值口径见提案 §3.1.3「空闲态后置派发与返回值」行） | 提案 §3.1.3/§3.4/§5.4 |
| `servers/agent-api/src/services/session-queue-dispatcher.ts` | 新增 | 派发器统一入口 `tryDispatch(sessionId, trigger)`（trigger ∈ idle 边沿 / 显式 `dispatchQueuedPrompt` / 空闲态入队后置 / steer 后置；**不含 resume**——恢复后绝不自动派发，见下）：① per-session 串行段内先做 `DISPATCHING` 滞留复查（`updatedAt < now - DISPATCH_STALE_MS(60s)`：幂等键核对——已落库补删、未落库才回退 `PENDING` `attempts+1`、≥3 → `CANCELLED` + `queue:error`，D1）；② 消费条件（`Session.status === 'idling'` 且可写且无 `dispatchInFlight` 门控）；③ `findOneAndUpdate(filter, update, { sort: { mode: -1, createdAt: 1, _id: 1 } })` 原子 CAS 认领（`'QUEUE' < 'STEER'` 字典序降序陷阱，提案 §5.2 第 4 条）；④ 复用 `sessionService.addMessage` 下发（带 `queuedPromptId` 幂等键 D4；队列项 `parts` 为空数组时不传 parts 走纯文本路径 D15）→ 成功 `deleteOne` + `queue:changed` 快照 + 置位 `dispatchInFlight`；失败 CAS 回退 `PENDING`（`attempts+1`）或 ≥3 终态 `CANCELLED` + `queue:changed` + `queue:error(kind='dispatch_failed')`；**每次消费机会至多一条**；`dispatchInFlight` 门控（`Map<sessionId, {since}>`，`onSessionStatus` 任一 `running`/`idling(promptCompleted)`/`ended`/`disconnected`/`removed` 事件或 `DISPATCH_IN_FLIGHT_TTL_MS(10s)` 解除，session.ts:291-309 挂接）。**独立入口 `recoverStaleDispatching(sessionId)`（D14）**：仅做滞留复查（补删/回退 + `queue:changed`/`queue:error` 通知），**绝不认领/派发 `PENDING`**；挂接点为 `onSessionStatus` 裸 `idling`（`promptCompleted !== true`，resume 真正完成）与 `getSessionQueuedPrompts` 读路径入口（await，保证恢复后前端立即看到回退后的 `PENDING` 项）。**后台上下文还原（D13）**：`tryDispatch` / `recoverStaleDispatching` 等无请求 ALS 触发（Redis 订阅回调/timer）在 `session.workspaceId` 非空时经 `resolveSessionWorkspace` 先例（`routes/session-stream.ts:44-77`）反查工作区并 `runWithWorkspace(...)` 包裹可写判定与下发（防团队工作区共享 Controller/云电脑被 `actorFilter` 退化 `{userId}` 误判 `CONTROLLER_MISSING` 静默拒派）；无 `workspaceId`（个人/存量会话）保持 `{userId}` 口径不变 | 提案 §5.2/D11/D15；F19/F20 |
| `servers/agent-api/src/services/session-queue-steering.ts` | 新增 | Steering 编排：`steer(sessionId, {content?, queuedPromptId?}, userId)` 校验后经队列服务新建/提升 STEER 项；会话 `idling` → 后置 `tryDispatch` 直发；`running \| requires_action` → `publish('session:command', { type: 'acp:cancel', sessionId })`（复用 `cancelGeneration` 链路 session.ts:1368-1371，不新增特权）→ 等待 `idle` 边沿自然优先消费；per-session steering 状态（`idle`/`cancelling`）+ **单例**超时 timer（`STEER_TIMEOUT_MS(30s)` 重发一次 `acp:cancel`、`STEER_GIVEUP_MS(60s)` 二次超时保留 STEER 项于队首 + `queue:error(kind='steer_timeout')`）；后续 `steerSession` 复用在途 `acp:cancel` 与 timer（不重复下发、不覆盖/泄露 timer）；`prompt.midRunInject` 能力位直推分支仅保留判定位（一期恒 `none` 不生效）；进程重启 timer 丢失由 `PENDING+STEER` 自愈（轮次结束仍优先消费） | 提案 §5.3 |
| `servers/agent-api/src/services/session-lifecycle-subscriber.ts` | 修改 | `idle` 边沿（:61-74，`idling && promptCompleted === true`）在 `notifySessionIdled` 后挂接 `sessionQueueDispatcher.onIdleEdge(sessionId)`；**裸 `idling`（无 `promptCompleted`，resume 完成）挂接 `recoverStaleDispatching`（仅滞留复查不派发，D14）**；`removed` 边沿清理该会话派发/steering 进程内状态（门控、timer、串行链） | 提案 §5.2/F2 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `addMessage`（:1963）增可选 `queuedPromptId`：metadata 并入幂等键 `JSON.stringify({ parts, queuedPromptId })`（提案 §4.1 冻结形态，无 parts 时 `{ queuedPromptId }`，D4）；② 新增 `getSessionQueuedPrompts(sessionId, userId)` 读取入口（归属 `actorFilter(userId)`，`Session not found` 逐字；入口 await `recoverStaleDispatching` 保证恢复后立即可见回退项，D14）；③ `delete()` 级联清单（:1744-1748）补第六项 `SessionQueuedPrompt.deleteMany({ sessionId })`；④ **`resume()` 不挂派发**（:1456 publish `acp:resume` 即返回 `{success:true, status:'connecting'}`，DB 仍 `ended`/`disconnected`，F20）——恢复完成感知走 `onSessionStatus` 裸 `idling`（`promptCompleted !== true`，:291-309）→ `recoverStaleDispatching`（仅滞留复查不派发，PRD 功能点 5） | 提案 §3.5/§5.5/F17/F20 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | 每连接 Redis 订阅清单（:150-152）增订 `session:queue`（sessionId 过滤同款）：`event:'changed'` → SSE `queue:changed`（全量快照，消费方整体覆盖）；`event:'error'` → SSE `queue:error`；连接初态快照序列（:116-137）**不变**（不推 queue，刷新恢复走 GraphQL）；`session_error`（:430-440）零触碰（configId 专用零回归） | 提案 §3.2/D6/F8 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 提案 §3.1 全量：两枚举 + `PromptPart` + `QueuedPrompt` 类型；`type Session`（:238-292）增 `queuedPrompts: [QueuedPrompt!]!`；`extend type Query`（:608）增 `queuedPrompt`；`extend type Mutation`（:636）增 5 个 Mutation（注释含错误码与语义约定，逐字对齐提案 §3.1.3/§3.4） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | ① `Session.queuedPrompts` 字段 resolver（置于 `sessionResolvers.Session`，`resolvers/index.ts:85-87` 已 spread 登记，勿新建类型级 resolver——F9 登记陷阱）→ 服务层摘要投影；② `queuedPrompt` Query resolver（归属校验同 `sessionMessages` :249-262）；③ 5 个 Mutation resolver（错误白名单 `SESSION_WRITE_ERROR_WHITELIST` :29-30 逐字透传 + 白名单外遮蔽 `internal error`，仿 `sendSessionMessage` :647-689 / `cancelGeneration` :712-734；`dispatchQueuedPrompt` 幂等返回 `null` 不抛错） | 提案 §3.4/F5 |
| `servers/agent-api/src/migrations/035-session-queued-prompts.ts` | 新增 | `ensureIndex('sessionqueuedprompts', { sessionId: 1, status: 1, createdAt: 1 })` 幂等创建（仿 `025-session-interactions.ts` 形态 + `index-utils.ts` `ensureIndex`；生产 `autoIndex=false` 纪律，F12）；`logger.child({ component: 'migration/035-session-queued-prompts' })` 结构化日志 | §6/D8 |
| 测试（先红后绿，§5） | 新增/修改 | `services/session-queue.test.ts`（新增，T-PQM\*）、`services/session-queue-dispatcher.test.ts`（新增，T-PQD\*）、`services/session-queue-steering.test.ts`（新增，T-PQS\*）、`services/session.test.ts`（修改：addMessage 幂等键 / 级联删除 / resume 挂接）、`services/session-sse.test.ts`（修改，T-PQE\*）、`graphql/resolvers/session.test.ts`（修改，T-PQG\*）、`graphql/schemas/session.test.ts`（修改，T-PQSEQ1）、`migrations/035-session-queued-prompts.test.ts`（新增） | TDD §4.1 |

#### agent-controller / agent-gear（能力位预留）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/capabilities.ts` | 修改 | `FEATURE_IDS`（:81-107，现 25 项）新增 `prompt.midRunInject`（25→26 项，落位 `prompt.*` 分组尾部）；`PLATFORM_SUPPORT`（:52-78）登记 `'none'`（一期平台侧直推未实现）；`SOURCE_FIELD`（:110-136）登记预留说明；`declaredMapV1`（:189-234）/ `declaredMapV2`（:236-283）恒 `{ declared: false }`（一期无 Harness 声明字段，预留）；「25 项」注释（:354/:361/:371）全局回填 26（D9） | 提案 §2.3/D7；F10 |
| `packages/agent-controller/src/acp/capabilities.test.ts` | 修改 | 26 项断言回填（固定项断言 :95-97 一带）：`prompt.midRunInject` v1/v2 均 `unsupported`（未声明）、快照顺序 == `FEATURE_IDS`、长度自适应断言 | D9 |
| `packages/agent-controller/src/acp/bridge.ts` | 零改动 | `inputQueue` 防重入职责不变（:273-275/:826-832/:1241-1245）；架构约束 D1：严禁参与持久化排队 | 提案 §1.1 核心约束 |
| `packages/agent-controller/src/socketio-client.ts` | 零改动 | `acp:cancel`（:1445-1450）与 `acp:message`（:1438-1443）链路原样复用，无新增事件 | 提案 §1.3 |

#### controller-api（零改动）

无改动。理由：派发复用 `session:message`（`direction=input`，`session-command.ts:158-166` → `forwardToController`），纠偏复用 `session:command acp:cancel`（`session-command.ts:191-192` → `handleAcpCancel` :551-557 → `acp-session-manager.ts:1908-1914` emit `acp:cancel`），`running → idling` 边沿 `session:status { promptCompleted: true }` 已存在（`acp-session-manager.ts:1508-1521/:1566-1577`）；无新增 WS 事件、无模型变更、无契约变更（提案 §1.3）。

#### admin-api（零改动）

无改动。理由：本能力不触达 admin-api 独占写集合（`billing`/`authproviders`/`harnessconfigs`/`cloudhostspecs`/`cloudworkloads`），无计费、无管理面诉求。

#### cloud-controller（零改动）

无改动。理由：队列与纠偏经 controller-api 标准 Socket.IO 与 Redis 通道承载，与云电脑 `/worker` 工作负载/升级通道无关（提案 §2.1 架构图无 cloud-controller 参与）。

### 3.3 frontend

#### agent-web（运行态提交区 + QueuedPromptBar + 队列状态容器）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION`（:149-267）选择集增 `queuedPrompts`（摘要投影字段：id/content/parts 全字段——服务端对非文本块 `data` 投影为 null/mode/status/error/createdAt/updatedAt，口径同 `plans` :225-237）；新增 `GET_QUEUED_PROMPT`（单条全量，编辑态按需拉取含 `data`） | 提案 §3.1.4 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 新增 `ENQUEUE_SESSION_PROMPT` / `UPDATE_QUEUED_PROMPT` / `REMOVE_QUEUED_PROMPT` / `STEER_SESSION` / `DISPATCH_QUEUED_PROMPT`（命名与形态对齐 `SEND_SESSION_MESSAGE` :283-295 / `CANCEL_GENERATION` :297-301） | 提案 §3.1.3 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | `pnpm run graphql:codegen` 再生成（禁止手改；`graphql:check` + `tsc -b` 门禁） | frontend-rules L1 |
| `apps/agent-web/src/stores/session-queue.ts` | 新增 | 会话级队列状态容器：手写 `useSyncExternalStore` per-sessionId 注册表（仿 `stores/prompt-composer.ts:32-86`；提案「zustand store 模式」以代码惯例为准——F13/D7）：GraphQL 摘要投影初始化、SSE `queue:changed` 全量覆盖、`queue:error` 分流信息留存、卸载 `destroy` 清理 | 提案 §5.6 |
| `apps/agent-web/src/components/session/QueuedPromptBar.tsx` | 新增 | 队列管理条（`InputBox` 上方）：默认折叠「待发 N 条」、展开列表（顺序标记、文本预览、单条编辑/删除/「立即纠偏」）；图片/资源片段**占位卡片**（类型/名称/大小，不渲染 base64）；空队列收起不占位；恢复提示态高亮「N 条待发消息」+「继续发送 / 清空队列」；`data-testid="queued-prompt-bar"` 等约定；全中文文案、语义 token、字号 ≥12px、长文本 `truncate`/`wrap-anywhere` | PRD 功能点 2/5、§3.4；ui-ux-standards |
| `apps/agent-web/src/components/session/QueuedPromptEditDialog.tsx` | 新增 | 编辑态：`GET_QUEUED_PROMPT` 拉全量 `parts`（含 `data`）→ 编辑文本/片段 → `updateQueuedPrompt`（`parts` 缺省保留 vs 显式覆盖含 `[]` 的语义映射为 UI 明确操作，提案 §3.1.3） | 提案 §5.6 |
| `apps/agent-web/src/components/session/InputBox.tsx` | 修改 | ① 运行态解锁：textarea `disabled={disabled \|\| sending}`（:325）改为运行态保持可编辑（`disabled={disabled}`，placeholder 三分支 :326-332 增运行态文案「输入消息，⌘\|Ctrl + Enter 加入队列」）；② 提交区三态（:419-439）：空闲「发送」（零回归）；`isWorking` 时「加入队列」（主）+「立即纠偏」（次）+「停止」（保留，:422-427）；③ 键位（:232-235）：Cmd/Ctrl+Enter 主提交语义随会话状态迁移（空闲=发送 / 运行中=加入队列，D7 提案裁决），**新增** Cmd/Ctrl+Shift+Enter=立即纠偏，Enter 换行零回归；④ `InputBoxProps`（:31-53）增 `onEnqueue` / `onSteer`（或语义化 `onSubmit(parts, mode)`）回调并保留 `onSend` 空闲语义 | PRD 功能点 1/3；提案 §5.6 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① SSE 分支链（:553-780）增 `queue:changed`（写队列容器全量覆盖）/ `queue:error`（按 `kind` 分流 `toast.error`，**不写 `configOptionError`**——:209-210/:717-726 configId 链路零回归）；② `GET_SESSION` 初始化 `queuedPrompts`（仿 `plans` :515）；③ 挂载 `<QueuedPromptBar>`（InputBox :1340-1359 上方）；④ `useMutation` 批量声明区（:475-488）追加 5 个队列 Mutation 与 `handleEnqueue`/`handleSteer`/`handleDispatchQueuedPrompt`/`handleClearQueue`；⑤ 恢复态判定（resume 后队列非空 → 高亮「继续发送 / 清空队列」，`dispatchQueuedPrompt` 幂等 null 静默吸收连点） | 提案 §5.6/§5.5 |
| `apps/agent-web/src/hooks/useSessionStream.ts` | 修改 | `switch (data.type)`（:52-72）增 `queue:changed` / `queue:error` 分支（对齐 `terminal:*` no-op/转发注释口径，节点活动视图同口径） | 提案 §3.5 |
| 测试（先红后绿，§5） | 新增/修改 | `src/stores/__tests__/session-queue.test.ts`（新增，T-PQW1）、`src/components/session/QueuedPromptBar.test.tsx`（新增，T-PQW4~7）、`QueuedPromptBar.browser.test.tsx`（新增，T-PQWB1~4）、`InputBox.test.tsx`（修改：运行态键位/按钮三态/空闲零回归，T-PQW2~3，既有 T-SESS-IN1~6 断言保持）、`SessionView` 队列接线 unit（修改） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：管理后台无会话对话场景（PRD 目标用户与页面均在 agent-web 会话页），无队列管理诉求。

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 迁移 | **唯一迁移** `035-session-queued-prompts.ts`：`ensureIndex` 幂等创建 `{sessionId, status, createdAt}`（新集合无回填，§6） |
| 部署 | 无新增服务/端口/入口；全部经既有 GraphQL/SSE/Redis 鉴权链路；发布顺序见 §7.1（agent-api → agent-gear → agent-web） |
| Aspire | 编排零变更（无新容器、无新 env 注入） |
| 日志 | `component: 'session-queue'`（pino 契约口径）：入队 / 派发成功 / 派发失败回退 / 派发终态取消 / steer 发起 / steer 超时 / 队列清空各 `info` 至多一次（含 `sessionId`、`queuedPromptId`、`mode`、`attempts`、`queueSize`、`durationMs`）；派发尝试细节 `debug`；错误进 `err` 字段；**提示词内容零日志**（脱敏红线）；`error` 字段截断 ≤500 后入库 |
| 链路 | 派发与 Steering 编排入口各 1 个 span（低频链路）；Redis 发布经 `publishJson` 携带 `_meta.traceparent`；订阅回调/timer 回调入口显式 `runWithLogContext` 保上下文延续（backend-rules 口径） |
| 指标 | 队列长度（按会话）、派发成功率/失败回退数/终态取消数、steer 发起数与超时数、`idle → 派发完成` 延迟、`queue:changed` 下发速率（埋点位置按提案 §7.3） |
| 环境变量 | **零新增**（D5；`DISPATCH_STALE_MS` 60s、`DISPATCH_IN_FLIGHT_TTL_MS` 10s、`STEER_TIMEOUT_MS` 30s、`STEER_GIVEUP_MS` 60s、PENDING 上限 20、12MB 上限、error 截断 500 均取代码常量对齐提案 §4.2/§5 冻结值） |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/session-queue.test.ts` | 新增 | API-PQ\* 全量用例（范围/环境/数据准备/断言/失败判定见独立 spec [[20261207-feat-prompt-queue-steering-api-spec.md]]） | 提案 §9 |
| `tests/api/src/agent-api/` fake controller 扩展 | 修改/新增 | fake controller 队列场景 helper：`acp:message`（direction=input）捕获与 metadata 断言、`acp:cancel` 捕获/不应答/迟到/`startDelayMs` 延迟变体、`acp:prompt:start` / `acp:prompt:complete` / `acp:session:state(idle)` 边沿发射 helper（驱动 `session:status promptCompleted`）；对齐 `session.test.ts:169-212` fake controller 样板与 `:427-482` 排队补发回归样板 | api-spec §2.3 |
| `tests/e2e/src/session-prompt-queue.spec.ts` | 新增 | E2E-PQ1 运行中排队→逐轮消费黄金路径；E2E-PQ2 纠偏中断→续发闭环；共 ≤2 条（`isolated` project，对齐 `session-chat.spec.ts` fake controller 样板） | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `tests/api` 全量 + `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿（§5 回归行） | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-PQSEQ1）→ Phase 0 先红（schema 未改即红）。
  - 队列服务（T-PQM\*）→ Phase 1 先红：内容校验逐字、上限 20、仅 PENDING 可改、parts 覆盖/保留语义（含 `[]` 特例）、摘要投影。
  - 派发器（T-PQD\*）→ Phase 2 先红：STEER 优先 + FIFO 取序、一轮一条、CAS 幂等、`dispatchInFlight` 门控、失败回退与终态、滞留自愈两分支、恢复后仅复查不派发。
  - Steering（T-PQS\*）→ Phase 2 先红：空闲直发、中断续发全链、30s/60s 超时兜底、在途复用。
  - GraphQL/SSE/能力位（T-PQG\*/T-PQE\*/T-PQC\*）→ Phase 3 先红：权限矩阵、错误白名单、快照投影、`session_error` 零串线、26 项能力。
  - 前端（T-PQW\*/T-PQWB\*）→ Phase 4 先红：键位迁移、按钮三态、队列条交互、SSE 全量覆盖、溢出防御。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如队列服务先落单会话串行段，多实例约束后置）。
- **重构**：全绿后收敛单一来源——校验逻辑收口复用 `addMessage` helpers（不复制 12MB/空文本判定）、队列投影收口 `mapQueuedPrompt`、SSE 事件分发收口、状态文案单源（`status-matrix.ts` 如需新增矩阵）。**RED 状态不重构。**
- **状态语义演进回填断言**（common-rules Test Pitfalls）：能力快照 25→26 后全局检索「25 项」/`FEATURE_IDS` 长度断言与文档措辞逐一回填（D9 清单）；`sendSessionMessage` / `cancelGeneration` 存量断言不改（零回归红线）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（黑板产物「领域模型变更」所列 5 文件），实现期**以代码为准回写**（把预对齐标注核对为代码事实，字段/事件名与实现逐字核对）：

- **50-会话与交互**（`00-上下文概览.md`「待发队列与运行中纠偏」节 + `01-聚合与实体.md`「SessionQueuedPrompt」节）：字段级明细、状态机 PENDING→DISPATCHING→CANCELLED、`sort: {mode:-1, createdAt:1, _id:1}` 取序、`dispatchInFlight` 门控、`AcpMessage.metadata.queuedPromptId` 幂等键与滞留自愈、`session:queue` 信封与 SSE `queue:changed`/`queue:error`、错误文案 → 按实现逐字核对回写；**幂等键命中口径**按 D1 补注（metadata 为 JSON 字符串，命中核对走近窗解析而非 Mongo 路径查询）。
- **30-控制器**（`00-上下文概览.md`）：能力矩阵 25→26 项 `prompt.midRunInject`（`PLATFORM_SUPPORT: 'none'`、一期恒未声明）→ 按实现回写口径陷阱 9 表述。
- **01-通用语言-术语表.md / 02-上下文地图.md**：待发队列 / 运行中纠偏术语、集成事件清单（`session:queue`、SSE `queue:changed`/`queue:error`）→ 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **计划期已修正**：`01-聚合与实体.md` SessionQueuedPrompt.parts 行「GraphQL 输出经字段 resolver 归一化」→「经服务层投影（`mapQueuedPrompt`）归一化」（D3 裁决落地，规避 `resolvers/index.ts` 登记陷阱）。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **PQ**（prompt queue）：`T-PQM/PQD/PQS/PQG/PQE/PQC/PQW/PQWB/PQSEQ*` 单测 / `API-PQ*` API 集成 / `E2E-PQ1/2` E2E；已检索全仓无编号冲突（F16，注意存量 `T-SPQ*` 为报价、`T-IB-PQ1` 为价目引用，不同义）。方法组合沿用「fake controller 全链路 stub + 真实 Mongo/Redis + SSE 接收」分层覆盖（Test Pitfalls：fake 需带延迟变体暴露竞态）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-PQSEQ1 | schema 双写守卫 | 契约↔`schemas/session.ts` 双向同现（两枚举取值、QueuedPrompt/PromptPart 字段集、Query/Mutation 签名、Session.queuedPrompts、Mongoose enumValues 三方比对）；**先红** |
| 单测（队列服务） | T-PQM1 | 入队内容校验 | 空/全空白 → `empty prompt`；parts 合计 >12MB → `prompt parts too large`；attachments 全类型归一化产生 audio/resource/resource_link 且 `PromptPart.type: String!` 序列化不炸枚举；显式 `parts: []` + 非空 content 等价未提供（走纯文本、落库 `parts=[]`，不误抛） |
| 单测 | T-PQM2 | 上限与顺序 | 第 21 条 → `QUEUE_FULL`/`queue is full`，已有内容不动；同会话并发入队 `createdAt` 序 = 消费序（per-session 串行段） |
| 单测 | T-PQM3 | 编辑语义 | 仅 PENDING 可编辑；`parts` 缺省保留非文本片段仅重建文本（原位替换/置首）、显式传值含 `[]` 全量替换；**`parts: []` 特例**（D15）：不走 parts 重算、`content.trim()` 空则 `empty prompt`、落库 `parts=[]` + `content=trim`、派发走纯文本路径（不传 parts）；显式非空 parts 服务端重算 `content` 覆盖入参；非 PENDING → `queued prompt not found or already dispatched` 逐字 |
| 单测 | T-PQM4 | 删除软取消 | PENDING → CANCELLED（留存审计），返回 true；重复删除幂等报 NOT_FOUND |
| 单测 | T-PQM5 | 提升与纠偏入口校验 | `steerSession` content/queuedPromptId 至少其一（`provide either content or queuedPromptId`）；`queuedPromptId` 提升幂等（已 STEER 不重复提升）；`enqueueSessionPrompt(mode=STEER)` → `use steerSession for steering` |
| 单测 | T-PQM6 | 投影口径 | 列表/快照摘要投影（非文本块 `data=null` 仅元数据）；单条全量携带 `data`；`parts` 无片段归一化为空数组（非 null/`{}`） |
| 单测 | T-PQM7 | 级联与鉴权 | 会话删除级联 `deleteMany`；非归属读写 `Session not found` 逐字 |
| 单测（派发器） | T-PQD1 | 取序与一轮一条 | STEER 优先 + 同 mode `createdAt` 升序（多条 STEER 之间同 FIFO、最新不插队）；同毫秒 `_id` 兜底；`'QUEUE'<'STEER'` 降序取序陷阱；每次消费机会至多认领一条 |
| 单测 | T-PQD2 | CAS 幂等 | 并发双触发只认领一条（`findOneAndUpdate` filter `{_id, sessionId, status:'PENDING'}`），失败方幂等放弃 |
| 单测 | T-PQD3 | dispatchInFlight 门控 | 派发成功置位后窗口内二次显式/边沿派发幂等返回（请求项保留 PENDING 不双发不落 bridge `inputQueue`）；`running`/`idling(promptCompleted)`/`ended`/`disconnected`/`removed` 事件与 10s TTL 解除 |
| 单测 | T-PQD4 | 失败回退与终态 | 下发失败 CAS 回退 PENDING（`attempts+1`）；≥3 → CANCELLED + `error`（≤500 截断）+ `queue:changed` + `queue:error(dispatch_failed)`（不静默、不走 `session_error`） |
| 单测 | T-PQD5 | 滞留自愈——已落库 | 预置 DISPATCHING 滞留 + `AcpMessage` metadata 命中 `queuedPromptId` → 补删队列项不重发（addMessage 零调用） |
| 单测 | T-PQD6 | 滞留自愈——未落库 | 预置 DISPATCHING 滞留无幂等键 → 回退 PENDING（`attempts+1`）；attempts 边界 → CANCELLED |
| 单测 | T-PQD7 | 消费条件 | 非 `idling`（running/disconnected/ended）/ 只读六场景 → 不派发；`dispatchQueuedPrompt` 幂等返回 `null` 不报错、不改 `mode` |
| 单测 | T-PQD8 | 恢复后仅复查不派发 | resume 完成（裸 `idling`）触发 `recoverStaleDispatching`：DISPATCHING 滞留项补删/回退、`PENDING` 原样保留、**零认领零下发**（addMessage 零调用）；`getSessionQueuedPrompts` 读路径前置复查后前端立即可见回退项（D14） |
| 单测（Steering） | T-PQS1 | 空闲直发 | idling 态 steer 不经 `acp:cancel` 直接后置派发 STEER 项 |
| 单测 | T-PQS2 | 中断续发全链 | running 态 steer → `session:command acp:cancel` 一次 → `idle` 边沿 STEER 优先续发；与 `cancelGeneration` 语义隔离（steer=中断+续发，stop=仅中断） |
| 单测 | T-PQS3 | 超时兜底 | 30s 无 idle 边沿重发一次 `acp:cancel`；60s 二次超时保留 STEER 项于队首 + `queue:error(steer_timeout)`；后续轮次结束仍优先消费（不卡死不丢内容） |
| 单测 | T-PQS4 | 在途复用 | 短时间第二次 steer 仅追加/提升 STEER 项，不重复下发 `acp:cancel`、不新建/覆盖 timer（零泄露）；多条 STEER 按 `createdAt` 逐条续发 |
| 单测（GraphQL） | T-PQG1 | 权限矩阵 | 非归属 `Session not found` 逐字；只读六场景入队/编辑/删除/steer/dispatch 全拒 `session is ended` 逐字（含 `WORKGROUP_MEMBER_FAILED` 照拒） |
| 单测 | T-PQG2 | 错误口径 | `SESSION_WRITE_ERROR_WHITELIST` 白名单逐字透传、白名单外遮蔽 `internal error`；`QUEUE_FULL`/`QUEUED_PROMPT_NOT_FOUND`/`BAD_USER_INPUT` extensions.code 正确 |
| 单测 | T-PQG3 | 字段与投影 | `Session.queuedPrompts`（PENDING+DISPATCHING、STEER 优先、投影）与 `queuedPrompt` 单条全量；`resolvers/index.ts` 无新增类型级 resolver（D3） |
| 单测 | T-PQG4 | 后台上下文可写判定 | 团队工作区共享控制器场景（成员 A 会话跑在管理员 B 创建的 Controller）：无请求 ALS 的 `tryDispatch` / `recoverStaleDispatching` 经 `runWithWorkspace` 还原上下文后**不**误判 `CONTROLLER_MISSING`、正常派发/复查；无 `workspaceId` 存量会话保持 `{userId}` 口径不变（D13） |
| 单测（SSE） | T-PQE1 | queue:changed 快照 | 全量覆盖语义（整体替换抗乱序）；摘要投影无 base64（KB 级）；触发点全覆盖（入队/编辑/删除/提升/认领/成功移除/回退/终态/超时） |
| 单测 | T-PQE2 | queue:error 独立 | 与 `session_error`（configId 专用）互不串线；`queue:error` 不写 `configOptionError`；连接初态不推 queue（`history → status → subagents` 序列不变） |
| 单测（capabilities） | T-PQC1~2 | 26 项能力 | `prompt.midRunInject` v1/v2 恒 `unsupported`（未声明，`PLATFORM_SUPPORT:'none'`）；快照顺序 == `FEATURE_IDS`；「25 项」断言/措辞全量回填 |
| 前端（unit） | T-PQW1 | 队列状态容器 | GraphQL 初始化 + SSE `queue:changed` 全量覆盖；多端一致；卸载清理 |
| 前端 | T-PQW2 | 键位迁移 | 空闲 Cmd/Ctrl+Enter=发送（T-SESS-IN 存量断言零回归）、Enter 换行不变；运行中 Cmd/Ctrl+Enter=加入队列、Cmd/Ctrl+Shift+Enter=立即纠偏 |
| 前端 | T-PQW3 | 按钮三态 | 空闲「发送」；运行中「加入队列」（主）/「立即纠偏」（次）/「停止」（保留）；禁用态与空内容禁用逻辑 |
| 前端 | T-PQW4~6 | 队列条操作 | 展开/折叠与条数摘要；编辑保存（缺省保留 vs 显式覆盖语义映射 + `GET_QUEUED_PROMPT` 按需全量加载）；删除与「立即纠偏」转置顶 |
| 前端 | T-PQW7 | 错误分流 | `queue:error` 按 kind toast（`dispatch_failed` 提示该条已取消、`steer_timeout` 提示保留队首）；不写 `configOptionError`；`QUEUED_PROMPT_NOT_FOUND` 冲突刷新快照 |
| 前端 | T-PQW8 | 恢复提示 | resume 后队列非空高亮「N 条待发消息」+「继续发送 / 清空队列」；`dispatchQueuedPrompt` 返回 null 连点静默吸收 |
| 前端（browser） | T-PQWB1 | 队列条交互 | 展开/折叠/编辑弹窗/删除/转纠偏真实 Chromium 交互闭环 |
| 前端 | T-PQWB2 | 溢出防御 | 长文本/长文件名窄视口 `expectNoHorizontalOverflow`；`grid-cols-1`+`min-w-0`+`wrap-anywhere` 三件套；图片占位卡片不撑破布局 |
| 前端 | T-PQWB3 | 运行态输入不卸载 | SSE `queue:changed` 轮次覆盖期间输入框焦点/IME 不丢（`loading && !data` 陷阱回归） |
| 前端 | T-PQWB4 | 空态与恢复态 | 空队列收起不占位；恢复提示态高亮与操作生效 |
| API 集成 | API-PQ\* | 见独立 spec | [[20261207-feat-prompt-queue-steering-api-spec.md]] §4（API-PQ1~27） |
| E2E | E2E-PQ1 | 排队消费黄金路径 | 运行中入队多条 → 逐轮结束严格 FIFO 自动发送、呈现与手动一致（`isolated`） |
| E2E | E2E-PQ2 | 纠偏闭环 | 「立即纠偏」→ 安全中断 → 纠偏内容优先续发；超时提示保留队首（`isolated`） |
| 回归 | 既有全量 | 零回归 | `sendSessionMessage`/`cancelGeneration` 存量测试全绿；`session.test.ts:427-482` 启动前消息排队补发回归保持；`plan:changed`/`terminal:*`/`session_error` 事件链路零影响；空闲态发送/停止行为逐字不变 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261207-feat-prompt-queue-steering-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `sessionqueuedprompts`（全新） | agent-api 唯一写方（controller-api / agent-gear 不读不写） | 不存在 | 提案 §4.1 全字段（`sessionId`/`mode`/`status`/`content`/`parts`(Mixed)/`attempts`/`error`≤500 + timestamps）；索引 `{sessionId: 1, status: 1, createdAt: 1}`；无 userId/tenantId 不挂租户插件 | **迁移 035** `ensureIndex` 幂等创建（无回填） |
| `acpmessages.metadata` | 不变（agent-api 写 input 消息） | `JSON.stringify({ parts })`（session.ts:1994，Mixed 存字符串） | 口径扩展：入队派发的 input 消息 `JSON.stringify({ parts, queuedPromptId })`（D4）；**无 schema 变更**（Mixed），`metadata: String` 输出契约不变，旧消费方忽略新增键 | 无 |
| `sessions` | 不变 | 不变 | 零触达（无新字段；`Session.status` 语义不变） | 无 |

**迁移执行顺序**：

1. `SessionQueuedPrompt` 模型落地（agent-api 单服务，无镜像双写）。
2. **迁移 035**（`ensureIndex` 幂等创建索引；新集合 autoIndex 开/关均安全；无回滚脚本——新集合留库无害，索引无需 drop）。
3. `addMessage` 幂等键扩展 → 队列服务 → 派发器/Steering（服务层落地顺序，Phase 1→2）。
4. 会话删除级联接线（`Session.delete()` 补第六项 `deleteMany`）。
5. GraphQL/SSE 面（Phase 3）→ 前端（Phase 4）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 四文件与实现双写全等，T-PQSEQ1 先红后绿）；全量单测 + `pnpm -r run build` + `pnpm --dir apps/agent-web run lint` + `pnpm --dir apps/agent-web run graphql:check` 全绿（servers 包无 lint 脚本，以 `tsc` build 为准）。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-api**（迁移 035 + `sessionqueuedprompts` 队列服务/派发器/Steering + GraphQL/SSE；旧前端不请求新字段、不消费新事件，零行为变化）；
   2. **agent-gear**（能力快照 25→26 项 `prompt.midRunInject`；加性扩展，agent-api 不依赖该位，零行为变化）；
   3. **agent-web**（队列入口 + QueuedPromptBar + SSE 消费；对旧 agent-api 提前发布会因请求新字段报错，故必须最后发）。
3. **无灰度开关**：空闲态行为零变化（D2），队列/纠偏入口由用户显式操作触发；能力位一期恒 `none` 不触发直推。回滚止损即版本回退（§7.2）。
4. **验证冒烟**：① 运行态连续入队多条文本/图片，刷新页面队列完整恢复；② 轮次结束队首自动发送、严格 FIFO、与手动发送呈现一致；③ 队列条编辑/删除/「立即纠偏」实时多端同步；④「立即纠偏」安全中断并优先续发，超时提示保留队首不丢内容；⑤ 队列超 20 条、只读场景、非归属拒绝文案与发送一致；⑥ 空闲态发送/停止与 `session_error` 配置项失败链路零回归。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-gear → agent-api（与发布相反；**前端必须先退**——旧 agent-api 无 `queuedPrompts` 字段，新前端查询会报错）。
- **交叉兼容**：旧 agent-web 无 `queue:*` 消费分支（default 分支 warn 忽略）；旧 agent-gear 能力快照少一项（无消费方）；旧 agent-api 无队列链路（前端无入口即无请求）。
- **数据兼容**：`sessionqueuedprompts` 集合回退后无人读写，留库无害（`CANCELLED` 留审计、`PENDING` 待升级后继续消费，不删）；`acpmessages.metadata` 新增 `queuedPromptId` 键为 JSON 增量，旧消费方解析忽略，无数据回滚负担；迁移 035 仅建索引，无需回滚脚本。
- **运行期止损**：无独立开关（D5）；如需紧急静默，回退 agent-web 即切断入口（存量队列保留不派发不丢失）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'session-queue'`；入队/派发成功/失败回退/终态取消/steer 发起/steer 超时/清空 `info` 各至多一次（`sessionId`/`queuedPromptId`/`mode`/`attempts`/`queueSize`/`durationMs`）；派发尝试细节 `debug`；错误进 `err`；**提示词内容、parts data 一律不进日志**（脱敏红线）。
- **指标口径**（提案 §7.3）：队列长度（按会话）、派发成功率 / 失败回退数 / 终态取消数、steer 发起数与超时数、`idle → 派发完成` 延迟、`queue:changed` 下发速率。
- **告警口径**：① 派发终态取消（`dispatch_failed`）突增（下发链路异常）；② `steer_timeout` 频发（Harness 中断响应异常或链路拥塞）；③ `DISPATCHING` 滞留复查命中突增（agent-api 崩溃/重启迹象，幂等键补删 vs 回退比例）；④ `queue:changed` 快照体积异常增长（摘要投影被破坏，Redis pubsub 输出缓冲风险）。
- **不变量看护**：提示词内容零日志；`queue:changed`/`Session.queuedPrompts` 摘要投影不含 base64 `data`；一轮一条（同轮双发 = 门控失效即告警）；`session_error` 保持 configId 专用零串线。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | `DISPATCH_STALE_MS` 60s、`DISPATCH_IN_FLIGHT_TTL_MS` 10s、`STEER_TIMEOUT_MS` 30s、`STEER_GIVEUP_MS` 60s、PENDING 上限 20、parts 12MB 上限、error 截断 500 均取代码常量（提案 §4.2/§5 冻结值，D5）；如后续需运行期调整再按 UPPER_SNAKE_CASE 补 env |
| `MONGODB_URI` / `REDIS_URL` | agent-api | 复用 | — | `sessionqueuedprompts` 持久化 / `session:queue`·`session:command`·`session:message`·`session:status` 通道 |
| `OTEL_*` | 全部 | 复用 | — | 可观测性导出（未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `addMessage` 的 metadata 为 **JSON 字符串**（`session.ts:1994` `metadata = JSON.stringify({ parts: kept })`；`acp-message.ts:8` `metadata: Mixed` 实存字符串；`mapMessage` :2287-2307 输出 string）→ 提案 §4.1「按幂等键查 `acpmessages`（`{sessionId, 'metadata.queuedPromptId': id}`）」的 **Mongo 路径查询对字符串字段不可行**（D1 修正查询口径） |
| F2 | `session-lifecycle-subscriber.ts` 边沿判定 `parsed.status === 'idling' && parsed.promptCompleted === true`（:61-62）；先无过滤 `notifySessionStatus`（:42-52）再 `notifySessionIdled`（:73）；`onSessionIdled`/`onSessionStatus` 注册点 `session.ts:286-309`、`notifySessionIdled` :323-325 |
| F3 | `cancelGeneration` = `publish('session:command', { type: 'acp:cancel', sessionId })`（`session.ts:1360-1373`）→ controller-api `handleAcpCancel`（`session-command.ts:551-557`）→ `acpSessionManager.cancelGeneration`（`acp-session-manager.ts:1908-1914`）emit `acp:cancel` → `bridge.cancel()` fire-and-forget 无回执（`bridge.ts:590-594`），完成经 `idle` 边沿收敛——Steering 兜底链路全部现成 |
| F4 | `Session.status` 运行态写方为 controller-api CAS（`acp-session-manager.ts:1498-1587`：`handlePromptStart` idling→running、`handlePromptComplete` running→idling 且 `publishStatus(..., { promptCompleted: true })`）；`addMessage` 不改 `Session.status` → `idling → running` 回写窗口存在，`dispatchInFlight` 门控必要（D11 提案口径） |
| F5 | 校验/鉴权链：`assertSessionWritable`（`session.ts:382-386`）→ `assertControllerWritable`（:389-395，只读六场景统一 `session is ended`）；`resolveReadOnlyReason`（:421-485）；`WORKGROUP_MEMBER_FAILED` 仅 resume 放行（:1412-1418）；`SESSION_WRITE_ERROR_WHITELIST = new Set(['session is ended'])`（`resolvers/session.ts:29-30`），白名单外遮蔽 `internal error`（:712-734 cancelGeneration 先例） |
| F6 | 内容校验可复用件：`SUPPORTED_ATTACHMENT_TYPES`（`session.ts:136`，image/audio/resource/resource_link）、`isEffectivePromptPart`（:139-155）、`attachmentToPromptPart`（:158-170，产出全类型片段）、12MB 内联字面量（:1987）、错误文案 `empty prompt`（:1983）/`prompt parts too large`（:1988）、合并文本 `'\n\n'` 拼接口径（:1990-1993） |
| F7 | per-key 串行原语现成：`KeyedMutex`（`services/keyed-mutex.ts:20-48`，`tails: Map<string, Promise>` + 非重入），`resumeMutex` 先例（`session.ts:267`）；TTL 门控先例 `resumingSessions`（:276，`RESUME_GATE_TTL_MS=45s` :89，任一 `session:status` 事件解除 :300-301）——`dispatchInFlight` 同构 |
| F8 | SSE 面：每连接 Redis 订阅 `session:message`/`session:subagent`/`session:plan`/`session:terminal`（`session-sse.ts:150-152`，sessionId 过滤）；`plan:changed`/`plan:removed` 先例（:166-182）；`broadcastSessionError` configId 专用（:430-440）；连接初态 `history → status → subagents`（:116-137）；`publishJson` 注入 `_meta.traceparent`（`middleware/publish.ts:13-15`） |
| F9 | GraphQL 组织：`schemas/session.ts` 用 `extend type Query`（:608）/`extend type Mutation`（:636）；`PromptPartType`（:169-172）/`PromptPartInput`（:175-185）/`MessageAttachmentInput`（:155-166）现状；`Session.plans` 字段 resolver 位于 `sessionResolvers.Session` 并经 `resolvers/index.ts:85-87` spread 登记（类型级 resolver 不登记即静默失效，backend-rules 陷阱）；契约双写守卫 `schemas/session.test.ts` 直读 `contracts/agent-session.graphql` 比对（:17-22 等） |
| F10 | `capabilities.ts` `FEATURE_IDS` 现 **25 项**（:81-107）；`terminal.stream` 添加模式 = `PLATFORM_SUPPORT`（:77）+ `SOURCE_FIELD`（:135）+ `declaredMapV1`（:232）/`declaredMapV2`（:281）+ 固定项断言（`capabilities.test.ts:95-97`）+ 「25 项」注释（:354/:361/:371）；全仓无 `midRunInject` 代码（仅文档） |
| F11 | `bridge.inputQueue` 仅防重入（`bridge.ts:273-275`，`sendInput` :826-832 非 idle 入内存队列、:1241-1245 flush、:511-512 清空），职责不变；`acp:cancel` 为 socketio-client 直连事件（:1445-1450）非 `session:command`——`session:command` 由 controller-api 收转 |
| F12 | 生产 `autoIndex=false` 纪律：查询/唯一索引由迁移 `ensureIndex` 幂等创建（`session-interaction.ts:77`、`workgroup-member.ts:79` 注释；`migrations/023`/`025` 先例 + `index-utils.ts:63`）；`sessionterminals` 先例仅 schema 声明未配迁移——本计划按纪律补迁移 035（D8） |
| F13 | 前端 store 惯例为**手写 `useSyncExternalStore`**（`stores/preview.ts:6` 明示「不引入 zustand」；`stores/prompt-composer.ts:32-86` per-sessionId 注册表 + `destroy` 清理）→ 提案「zustand store 模式」措辞与代码惯例不一致（D7 按代码惯例） |
| F14 | `InputBox` 现状：props `onSend(parts)`（:31-53）、textarea `disabled={disabled \|\| sending}`（:325）、placeholder 三分支（:326-332）、键位 Enter 换行 + `Enter+(ctrl\|\|meta)` 提交（:232-235）、运行态仅「停止」（:419-439）；`SessionView` SSE 分支链（:553-780）、`configOptionError`（:209-210 / `session_error` :717-726）、`plans` 状态容器先例（:160-161/:515/:736-755）、`isWorking = status === 'running'`（:407）、useMutation 批量声明（:475-488）、InputBox 挂载（:1340-1359） |
| F15 | `requiresAction`/`promptCompleted` 前端零消费（`apps/agent-web` 无命中）；GraphQL `Session` 无 `requiresAction` 字段（契约 :3-4 注释：`requires_action` 映射 `running` + SSE `status.requiresAction` 透传）→ 前端「运行中（含 requires_action 挂起）」判定沿用 `status === 'running'`（controller-api :1549-1564 将 `requires_action` 落为 `{status:'running', requiresAction:true}`），无需新字段 |
| F16 | 测试编号空间：`API-PQ*` / `T-PQ*` 全仓无冲突（存量 `T-SPQ*` 为 spec 报价、`T-IB-PQ1` 为价目引用，不同义；`API-TS` 已被 terminal stream 占用）；`tests/api` 惯例 `it('API-XXn: …')` + 计划文档镜像编号 |
| F17 | `acp-message.ts` 会话子文档无租户插件先例；会话删除级联现 5 集合（`session.ts:1744-1748`：AcpMessage/SubagentNode/SessionPlan/SessionInteraction/SessionTerminal）+ `redis.del('session:<id>:status')`；`resume` 经 `resumeMutex` 串行（:1375-1378） |
| F18 | `mcp-forward-redis.md:138` `_meta` 清单无 `session:plan`（该频道定义于 websocket 契约 §2.45 :1451-1460）；`agent-session.openapi.yaml` SSE examples 含 `plan_changed`/`plan_removed`（:82-95）但无 terminal/queue 条目——本计划为 `queue:*` 补 openapi examples（D12） |
| F19 | `actorFilter(userId)`（`workspace-context.ts:79-80`）在无请求级 `WorkspaceContext`（AsyncLocalStorage）时退化为 `{ userId }`；`resolveReadOnlyReason`（session.ts:421-485）以 `actorFilter` 查 Workgroup/WorkgroupMember/Controller/CloudHost → 团队工作区共享资源（如管理员 B 创建的 Controller）在 Redis 订阅回调等**后台链路**被误判 `CONTROLLER_MISSING` → `session is ended` 静默拒派；`runWithWorkspace`（workspace-context.ts:66-68）是非 GraphQL 入口的上下文注入手段，「按会话归属反查工作区 + runWithWorkspace」先例在 `routes/session-stream.ts:44-77`（`resolveSessionWorkspace`，注明「历史一期会话无 `workspaceId` → 保持 `{userId}` 归属口径」） |
| F20 | `resume()`（session.ts:1456 一带）publish `session:command acp:resume` 后即返回 `{ success: true, status: 'connecting' }`，此刻 DB `Session.status` 仍 `ended`/`disconnected`；恢复真正完成是 controller-api 后续发布的**裸** `session:status { status: 'idling' }`（无 `promptCompleted`，`session-idle-waiter.ts:6` 注明）→ 在 resume 返回时刻挂 `tryDispatch` 既会命中错误状态，「恢复后自动派发」也违背 PRD 功能点 5 |
| F21 | `addMessage` 的 parts 分支（session.ts:1976-1995）：`parts !== undefined` 即过滤，`kept.length === 0` 抛 `BAD_USER_INPUT('empty prompt')`、否则重算 `content`——`updateQueuedPrompt` 传 `parts: []` **不可直用该分支**（与「清空非文本、退化纯文本」语义矛盾）；纯文本发送（不传 parts）无 12MB 校验分支（体积校验仅存在于 parts 分支） |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | **幂等键命中核对走「近窗解析」**：metadata 保持提案冻结形态 `JSON.stringify({ parts, queuedPromptId })`（字符串），滞留复查改为 `AcpMessage.find({ sessionId, direction: 'input' }).sort({ createdAt: -1 }).limit(50)` 后 JS 解析 metadata（对象/JSON 字符串双形态兼容）匹配 `queuedPromptId`——命中补删、未命中才回退（F1：Mongo 路径查询对字符串字段不可行；崩溃窗口亚秒级 + 一轮一条，50 条近窗充分；不改 schema 零迁移、不破坏 `metadata: String` 输出契约） |
| D2 | 队列与派发职责三分：`services/session-queue.ts`（CRUD/校验/投影/事件发布）、`services/session-queue-dispatcher.ts`（边沿与显式派发/CAS/门控/滞留自愈）、`services/session-queue-steering.ts`（中断编排/超时 timer）；三者共用 per-session `KeyedMutex` 串行段与统一 `tryDispatch` 入口 | 单文件过大不利测试聚焦；统一入口保证「滞留复查 → 上限计数 → 认领 → 下发」原子可见（提案 §4.2）；`sendSessionMessage` 语义零改动（D2 提案裁决保持） |
| D3 | `QueuedPrompt` 输出归一化走**服务层投影**（`mapQueuedPrompt`：`parts ?? []`、摘要投影剥离非文本 `data`、`id` 映射 `_id`），**不新增类型级 resolver** | 规避 `resolvers/index.ts` 登记陷阱（backend-rules，F9）；投影逻辑（摘要/全量两形态）本就需服务层实现，同 20261206 计划 D4 先例；提案「字段 resolver 归一化」意图（空数组归一化）由投影达成，领域模型措辞已同步修正（§4.2） |
| D4 | `addMessage` 扩展可选 `queuedPromptId` 参数并入 metadata JSON（有 parts：`{parts, queuedPromptId}`；无 parts：`{queuedPromptId}`）；`metadata` 字段类型（Mixed）与 GraphQL `metadata: String` 输出不动 | 提案 §4.1 幂等键落点；JSON 增量键向后兼容（旧消费方忽略）；避免新增 `acpmessages` 字段与迁移 |
| D5 | 全部阈值取代码常量（`DISPATCH_STALE_MS` 60s / `DISPATCH_IN_FLIGHT_TTL_MS` 10s / `STEER_TIMEOUT_MS` 30s / `STEER_GIVEUP_MS` 60s / PENDING ≤20 / 12MB / error≤500），零新增环境变量 | 提案 §4.2/§5 冻结值；常量先于 env（避免配置面膨胀），需要运行期调整再按 UPPER_SNAKE_CASE 补 |
| D6 | SSE `queue:changed`/`queue:error` 在 `session-sse` 每连接订阅层分发（仿 `session:plan` :166-182）；连接初态不推、刷新恢复走 `Session.queuedPrompts`；`session_error` 零触碰 | 提案 §3.2/D6/D14；每连接订阅是既有分发机制，事件丢失由查询快照兜底（全量快照抗乱序） |
| D7 | 前端状态容器采用手写 `useSyncExternalStore` per-sessionId store（`stores/session-queue.ts`），`SessionView` 充当 SSE 接线与操作编排容器；键位沿用提案 D7（Cmd/Ctrl+Enter 语义随状态迁移 + Cmd/Ctrl+Shift+Enter=纠偏，Enter 换行零回归） | F13 代码惯例优先于提案「zustand」措辞；键位裁决为提案冻结口径（改键破坏存量习惯） |
| D8 | 迁移 **035-session-queued-prompts** 仅 `ensureIndex`；`SessionQueuedPrompt` 不挂租户/工作区插件；会话删除级联补第六项 | F12 autoIndex=false 纪律；提案 §3.5 隔离口径（对齐 `acpmessages`）；级联同 `acpmessages` 口径（F17） |
| D9 | 能力位 `prompt.midRunInject` 落位：`FEATURE_IDS` 25→26（`prompt.*` 分组尾部）、`PLATFORM_SUPPORT: 'none'`（一期平台直推未实现）、`declaredMapV1/V2` 恒 `{declared:false}`（协议暂无声明字段）、「25 项」注释与断言全局回填 26 | 提案 D7「一期恒 `none`」；`mergeStatus` 语义下未声明即 `unsupported`，预留位不影响快照消费方；F10 添加模式照抄 `terminal.stream` |
| D10 | 测试命名空间 **PQ**：`T-PQM/PQD/PQS/PQG/PQE/PQC/PQW/PQWB/PQSEQ*`、`API-PQ1~27`、`E2E-PQ1/2` | F16 无编号冲突；按子域分段便于定位 |
| D11 | `dispatchQueuedPrompt` 幂等语义按提案 §3.1.3：队列空 / 非 `idling` / 门控未解除 → 返回 `null`（幂等不报错、请求项保留 `PENDING`、不改 `mode`）；多端连点静默吸收 | 提案 D12 冻结口径；避免 `steerSession(queuedPromptId)` 复用导致的 mode 污染与多端误报 |
| D12 | 契约落点为**四文件**：`agent-session.graphql`、`agent-session-websocket.md`（§4.1 事件节 + Redis `session:queue` 节）、`agent-session.openapi.yaml`（SSE examples 补 `queue_*`）、`mcp-forward-redis.md`（`_meta` 清单补 `session:queue`） | 提案 §3 冻结口径 + F18 现状：openapi examples 是 SSE 事件的既有双处落点（`plan_changed` 先例），补齐避免契约面遗漏 |
| D13 | **后台上下文还原**：无请求 ALS 的派发/复查入口（Redis 订阅回调、timer）在 `session.workspaceId` 非空时按 `resolveSessionWorkspace` 先例（`routes/session-stream.ts:44-77`）反查会话工作区并 `runWithWorkspace(...)` 包裹可写判定与下发；无 `workspaceId`（个人/存量会话）保持 `{userId}` 口径不变 | 修复团队工作区共享 Controller/云电脑/工作组被 `actorFilter` 退化 `{userId}` 误判 `CONTROLLER_MISSING` 静默拒派（F19）；与 SSE 路由既有口径逐字一致，团队租户不再退化 `tenantId = userId` |
| D14 | **恢复链路与派发解耦**：`tryDispatch` 触发源仅「idle 边沿 / 显式 `dispatchQueuedPrompt` / 空闲态入队后置 / steer 后置」（**不含 resume**）；新增独立入口 `recoverStaleDispatching(sessionId)` 仅做滞留复查（幂等键补删/回退 + `queue:changed`/`queue:error` 通知，绝不认领派发），挂接 `onSessionStatus` 裸 `idling`（resume 真正完成，F20）与 `getSessionQueuedPrompts` 读路径入口（await） | PRD 功能点 5「恢复后仅显式『继续发送 / 清空队列』，不处理则待本轮结束照常消费」；提案 §5.5「恢复动作同时触发一次滞留复查」语义保持；读路径挂接保证恢复后前端立即看到已回退的 `PENDING` 项 |
| D15 | **`updateQueuedPrompt` 的 `parts: []` 特例**：不走 parts 归一化重算（F21：`addMessage` parts 分支全空抛 `empty prompt`）——按纯文本口径校验 `content.trim()` 非空（空则 `BAD_USER_INPUT('empty prompt')`），落库 `parts = []` 且 `content = content.trim()`，派发时 parts 为空不传 parts 走纯文本路径（与手动纯文本发送同形）；仅显式**非空** parts 才归一化重算 `content`（校验与 12MB 同 `addMessage` parts 分支） | 消除「逐字复用 `addMessage` 校验」与「`[]` 退化纯文本 + 重算 content」的自相矛盾；提案 §3.1.3 语义表已同步冻结，T-PQM3 / API-PQ4 锁定 |
| D16 | **空闲态后置派发 `await` 语义与返回值口径**：`enqueueSessionPrompt` / `steerSession` / `dispatchQueuedPrompt` 后置派发在 Mutation 内 `await` 完成后返回（非 fire-and-forget，含 `AcpMessage` 落库与 `session:message` 发布调用）；返回值为本次操作项派发后快照——被认领 → 认领快照（`status='DISPATCHING'`，随后移除）、未被认领（含认领了其它队首/门控中）→ `PENDING`；`dispatchQueuedPrompt` 无可派发仍幂等返回 `null`。**远端 `acp:message` 到达 fake/客户端需经 Redis→controller-api→Socket.IO，测试断言须 `waitFor` 而非同步断言**（spec R8） | 返回值快照可确定性断言；远端事件时序不由 Mutation await 保证（publish 调用完成 ≠ 对端已收），API-PQ12 冻结为 waitFor；与提案 §3.1.3「空闲态后置派发与返回值」行一致 |

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir servers/agent-api test -- --run src/services/session-queue.test.ts
pnpm --dir servers/agent-api test -- --run src/services/session-queue-dispatcher.test.ts
pnpm --dir servers/agent-api test -- --run src/services/session-queue-steering.test.ts
pnpm --dir packages/agent-controller test -- --run src/acp/capabilities.test.ts

# 全量单测 / 构建（servers 包无 lint 脚本，以 tsc 为准）
pnpm -r test && pnpm -r run build

# 前端契约与测试（apps/agent-web）
pnpm --dir apps/agent-web run graphql:codegen   # 契约变更后重新生成
pnpm --dir apps/agent-web run graphql:check     # 契约一致性门禁
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web test                  # unit + browser
pnpm --dir apps/agent-web run test:browser      # 仅 L2 真实浏览器

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<token> MONGODB_URI=<uri> REDIS_URL=<uri> \
pnpm --dir tests/api test

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | `dispatchInFlight` 为进程内门控，多实例部署退化为近似 | Mongo CAS 认领保证同项不双发（提案 §6.2 单实例约束）；上限计数退化为近似值已文档化；多实例扩展前补事务/唯一索引（范围外） |
| R2 | metadata 幂等键为 JSON 字符串，近窗解析存在理论误判/成本 | 崩溃窗口亚秒级 + 一轮一条 + 仅 input 消息 + 50 条近窗（D1）；T-PQD5/6 锁定两分支；`limit(50)` 内 O(n) JSON.parse 成本可忽略 |
| R3 | 双端排队（bridge `inputQueue` 与持久化队列）顺序错乱/重复下发 | 架构红线：bridge 仅防重入零改动（F11）；门控保证常态不触发 bridge 排队；API-PQ9 断言「第二条保留 PENDING 不落 bridge.inputQueue」 |
| R4 | `queue:changed` 载荷放大（12MB×20 base64）触发 Redis pubsub 断连与前端内存暴涨 | 摘要投影（提案 D13）+ T-PQM6/API-PQ23 断言快照 KB 级无 `data` + §7.3 告警 ④ |
| R5 | Steering 超时 timer 泄露 / 重复中断 / 前一个 timer 被覆盖 | 单例 timer + 在途 `acp:cancel` 复用（提案 §5.3）；T-PQS4 断言零重复下发与零泄露；进程重启 timer 丢失由 `PENDING+STEER` 自愈 |
| R6 | 运行态输入解锁引入空闲态误发送/键位回归 | 键位/按钮三态单测（T-PQW2/3）+ 既有 T-SESS-IN1~6 断言保持 + E2E-PQ1 黄金路径 |
| R7 | 能力快照 25→26 断言基线腐化 | D9 回填清单（注释/断言/文档口径陷阱 9）+ T-PQC1 自适应断言快照长度与顺序（common-rules Test Pitfalls） |
| R8 | fake controller 秒回掩盖竞态（双发窗口、门控解除） | fake 提供 `startDelayMs` / 不应答 / 迟到变体（api-spec §2.3）；时序类用例（API-PQ9/PQ14/PQ16）复跑确认非假绿/假红 |
| R9 | 「addMessage 成功但 deleteOne 前崩溃」重复派发 | 幂等键 + 滞留复查闭环（提案 D15/D1）；API-PQ16/17 两分支断言；无条件超时回退被明确禁止 |
| R10 | 级联删除遗漏导致孤儿队列项 | `Session.delete()` 第六项 `deleteMany`（D8）+ T-PQM7/API-PQ21 断言 |
| R11 | 后台派发在团队工作区被 `actorFilter` 退化误判只读 → 队列静默拒派 | D13 `runWithWorkspace` 上下文还原（session-stream.ts 先例）+ T-PQG4 / API-PQ27 锁定；无 `workspaceId` 存量路径零变化 |
| R12 | 恢复后误自动派发 PENDING（违背 PRD 功能点 5）/ 恢复时机错位（resume 返回时 DB 未翻转） | D14 `recoverStaleDispatching` 独立入口（只复查不派发）+ 裸 `idling`（resume 完成）挂接 + T-PQD8 / API-PQ26 锁定 |

回滚：版本回退与交叉兼容见 §7.2；零数据回滚负担（§6）。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 四文件落地：GraphQL 双枚举 + `PromptPart`/`QueuedPrompt` + `Session.queuedPrompts` + `queuedPrompt` Query + 5 Mutation、SSE `queue:changed`/`queue:error`、Redis `session:queue` 信封、openapi examples；双写守卫 T-PQSEQ1 先红后绿）。
- [ ] 功能点 1（运行中入队）验收逐条过：运行态连续入队文本/图片、顺序展示、刷新恢复不丢。
- [ ] 功能点 2（待发队列可视化管理）验收逐条过：折叠/展开、编辑保存、删除、多端实时同步。
- [ ] 功能点 3（运行中纠偏）验收逐条过：安全中断 + 优先续发、队列项一键转纠偏、超时提示保留队首不丢内容、「停止」语义可区分。
- [ ] 功能点 4（轮次结束自动顺序消费）验收逐条过：每轮至多一条、严格 FIFO 不重复不乱序、与手动发送呈现一致；`idling→running` 窗口连点/多端并发不双发（`dispatchInFlight` 门控）；「addMessage 成功但删除前崩溃」不重复派发（幂等键闭环）。
- [ ] 功能点 5（中断与恢复保留）验收逐条过：断连/结束保留、恢复后「继续发送 / 清空队列」显式可选、**恢复后绝不自动派发（仅 DISPATCHING 滞留复查）**、不处理直接对话照常消费、`DISPATCHING` 滞留自愈。
- [ ] 功能点 6（权限与边界）验收逐条过：非归属/只读六场景/超限 20 条按规范拒绝且文案与发送一致；`sendSessionMessage` / `cancelGeneration` 零回归。
- [ ] TDD 全链路覆盖（§5 矩阵：队列服务/派发器/Steering/权限/SSE/前端均有红-绿记录）；API 测试通过（API-PQ1~27，细则见 api-spec）；E2E 通过（E2E-PQ1/2）；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实核对回写 5 文件）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #720 验收标准 6）。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/环境变量核对）；日志脱敏红线核对（提示词内容零日志）；全量单测 + build + graphql:check + 前端 lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261207-feat-prompt-queue-steering.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 D1-D15、非功能 §7、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261207-prompt-queue-steering.md]]（功能点 1~6、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261207-feat-prompt-queue-steering-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#720](https://github.com/Deliay/z-agent-gear/issues/720)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718)、参考调研 [#616](https://github.com/Deliay/z-agent-gear/issues/616)）；主 PR：[Deliay/z-agent-gear#729](https://github.com/Deliay/z-agent-gear/pull/729)（`feature/20261207-prompt-queue-steering` → `main`）
- 关联 Contract：`contracts/agent-session.graphql`（修改）、`contracts/agent-session-websocket.md`（修改）、`contracts/agent-session.openapi.yaml`（修改）、`contracts/mcp-forward-redis.md`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261206-feat-acp-terminal-stream.md`（SSE 聚合与取消链路先例）、`20261205-feat-acp-session-experience.md`（SessionPlan 独立存储与 `plan:changed` 先例）、`tests/api/src/agent-api/session.test.ts:427-482`（启动前消息排队补发回归基线）
