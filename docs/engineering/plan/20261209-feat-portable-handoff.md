---
description: 跨 Harness 会话接力（Portable Handoff，#726）实现计划——contract 双文件增量与双写守卫、agent-api handoffSession 编排（守卫矩阵 / 五节交接包 24,000 字符确定性裁剪 / reverted 过滤 / 摘要复用 + BillingApiKey 即用即销 / createSession 同口径建档与工作区形态保真 / acp:start context.handoffPack / acp:start:{requestId} 回执中转 / 失败原子清理 / 待发队列补发）、agent-gear bridge 注入形态裁决（system_prompt / first_message / failed）与回执、controller-api 结果中转、agent-web 交接弹窗 + 接力徽章 + 折叠交接上下文卡片；含 F1~F20 代码事实核对、D1~D16 计划期裁决（含「不继承 worktreeBranch」与「acp:start 回执中转」两项代码事实修正）、T-HOF*/API-HOF*/E2E-HOF* 测试矩阵与上线单
type: Permanent
---

# 跨 Harness 会话接力（Portable Handoff）- 实现计划

**功能名称**: 跨 Harness 会话接力（Portable Handoff）
**关联提案**: [[../proposals/20261209-feat-portable-handoff.md]]
**关联 PRD**: [[../../product/draft/20261209-portable-handoff.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-09
**feat-branch**: `feature/20261209-portable-handoff`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（「跨 Harness 会话接力（Portable Handoff，Issue #726 方案）」节、核心不变量 #11、口径陷阱 #16、状态机创建入口）+ `50-会话与交互/01-聚合与实体.md`（`Session.handedOffFromSessionId` 字段 + 稀疏部分索引 + handoff 错误码）+ `01-通用语言-术语表.md`（跨 Harness 会话接力 / 交接包 / 交接上下文策略）+ `02-上下文地图.md`（3.2 会话创建协作补接力链路）；`00-领域模型库-索引.md` 无文档增删不改。提案节点已在同一分支完成「方案预对齐」，本计划 §4.2/§8 给出实现期按代码事实回写清单（其中 **D6 修正提案 D15 的「继承 worktreeBranch」表述**、**D9 补齐 `acp:start` 回执中转落点**）。

> 本计划是 [[../proposals/20261209-feat-portable-handoff.md]]（技术方案，PR #737 复审 **Approved**，审核人 Deliay / 2026-12-09T04:14:48Z）到可执行任务的**拆解**，不重复撰写技术方案本身：架构 / 契约 / 数据模型以提案 §2~§6 为准并引用其路径。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。**提案与代码事实冲突处以 §8.1 F 表为准、按 §8.2 D 表裁决落地**；PR #737 的 6 项复审闭环已在 §8.3 逐项承接。

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，落地「跨 Harness 会话接力」全栈闭环：

1. **契约增量**：`contracts/agent-session.graphql` 落地提案 §3.1 冻结口径（`Session.handedOffFromSessionId`、`HandoffContextStrategy`、`HandoffSessionInput`、`handoffSession: CreateSessionPayload!`）；`contracts/agent-session-websocket.md` 落地 §3.2 的 `acp:start.context.handoffPack` 与 `acp:start:result.contextDelivery`（additive），契约双写守卫先红。
2. **交接包装配（agent-api）**：固定五节结构化 Markdown（任务目标 / 执行计划 / 历史摘要 / 最近关键对话 / Git 摘要），24,000 字符确定性裁剪、`reverted ≠ true` 过滤、Compaction 复用 + 增量摘要（模型选型回退链 / `BillingApiKey` 即用即销 / 402 静默降级）、Git 摘要逐字复用 #722 `gitChangesService.status`。
3. **拉起与注入**：复用 `createSession` 同口径建档（工作区形态保真、MCP 重签发、`providersSync`、血缘与标题），交接包以 `acp:start.context.handoffPack` 透传；agent-gear bridge 在 `initialize` 后按 `session.systemPrompt` 实际能力裁决 `system_prompt | first_message | failed`，回执经 controller-api 中转回 agent-api；**结果键 `success:true` 且 `contextDelivery` 为 `failed`/`null` 时回退 #720 待发队列补发，入队也失败才原子清理；结果键缺失/`success:false` 直接按 `HANDOFF_TARGET_UNAVAILABLE` 原子清理**（D9 二分口径）。
4. **前端（agent-web）**：`SessionHeader` 交接入口（与分叉并列）+ `HandoffSessionDialog`（可用目标过滤 / 策略 / Git 开关 / 备注 / Mode-Model 缺省口径）+ 「接力自 <源标题>」徽章一键回跳 + 降级首条消息折叠「交接上下文」卡片。
5. **收口**：API 集成测试独立 spec、TDD 全链路覆盖、领域模型按代码事实回写、迁移 037、上线单。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解）

- 反向接力（目标回交源 Harness）、多级接力的专门编排 UI（血缘仅逐级记录）。
- 跨控制器 / 跨云电脑交接（约束同执行侧同工作区）。
- 交接包持久化 / 交接历史列表 / diff 内容浏览器级查看（Git 摘要只到分支 + ahead-behind + 文件级增删计数）。
- `git:status` / `sessionGitStatus` 能力本身建设（属 #722，已由 PR #735 落定，本计划仅消费）。
- 工作流节点会话 / 工作组角色会话的编排级接力语义（产物恒为普通用户会话，服务层显式拒绝）。
- ACP 协议 / SDK 升级与能力矩阵新能力位（注入形态只经 bridge 既有 `session.systemPrompt` 门控裁决）。
- 应用内 Issue 列表与 PR Review 浏览（与本需求无关）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>GraphQL + WS 双文件增量<br/>T-HOFC1 双写守卫先红] --> P1[Phase 1 数据模型与迁移<br/>Session 字段 + 索引 + 迁移 037<br/>T-HOFM1 先红]
    P1 --> P2[Phase 2 agent-api 装配纯函数<br/>session-handoff-context + model-summary-client<br/>T-HOFX* 先红]
    P2 --> P3[Phase 3 agent-api 编排<br/>守卫 + createHandoff + contextDelivery 闭环<br/>T-HOFS* 先红]
    P3 --> P4[Phase 4 agent-gear bridge<br/>能力裁决 + 首条消息 + 回执<br/>T-HOFB1 先红]
    P4 --> P5[Phase 5 controller-api 中转<br/>context 透传 + acp:start 结果键<br/>T-HOFC2 先红]
    P5 --> P6[Phase 6 agent-api GraphQL<br/>handoffSession + 错误映射<br/>T-HOFG1 先红]
    P6 --> P7[Phase 7 agent-web 前端<br/>入口 + 弹窗 + 徽章 + 折叠卡片<br/>T-HOFW* / T-HOFWB* 先红]
    P7 --> P8[Phase 8 QA 收口<br/>tests/api API-HOF* + tests/e2e E2E-HOF1/2<br/>+ 全量回归]
    P8 --> P9[Phase 9 文档与领域模型按代码事实回写]
```

- **依赖关系**：契约（Phase 0）与数据模型（Phase 1）是全量前置；装配纯函数（Phase 2）不依赖 RPC，可先于编排完成；编排（Phase 3）依赖 Phase 1/2；bridge（Phase 4）与 controller-api（Phase 5）是 `contextDelivery` 链路两端，按契约 fixture 双向测试，可并行；GraphQL（Phase 6）依赖 Phase 3；前端（Phase 7）硬依赖 Phase 6 的 GraphQL 面；QA（Phase 8）依赖后端与前端就绪。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend，E2E 依赖 frontend。
- **发布顺序**（详见 §7.1）：agent-gear → controller-api → agent-api → agent-web；任意单版本先发均向后兼容（§7.2）。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/{acp/bridge.ts,socketio-client.ts}`、`servers/controller-api/src/services/{session-command.ts,acp-session-manager.ts}`、`servers/agent-api/src/{models,services,graphql,migrations}`、`apps/agent-web/src/{components/session,graphql,lib}`、`tests/{api,e2e}/src` 与 `docs/knowledges/domain/`，随 `feature/20261209-portable-handoff` 同 PR（主 PR #737 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session.graphql` | 修改 | 提案 §3.1 全量增量：① `type Session`（:611 块，`forkedFromSessionId` :627 之后）增 `handedOffFromSessionId: ID`，注释逐字对齐「与 forkedFromSessionId 语义区分：后者=同 Harness 原生分叉，本字段=跨 Harness 接力」；② 新增 `enum HandoffContextStrategy { SUMMARY RECENT_TURNS HYBRID }`（注释逐字对齐提案）；③ 新增 `input HandoffSessionInput`（`sourceSessionId: ID!`、`targetAcpServerType: AcpServerType!`、`targetModeId: ID`、`targetModelId: ID`、`strategy: HandoffContextStrategy = HYBRID`、`recentTurnsCount: Int = 6`、`includeGitDiff: Boolean = true`、`customNote: String`，注释含 1..20 / ≤2,000 / 跨 Harness 缺省 null 口径）；④ `type Mutation`（:1135 块）增 `handoffSession(input: HandoffSessionInput!): CreateSessionPayload!`（注释逐字对齐提案 §3.1 的失败口径与只读引用语义） | 提案 §3.1；F14 |
| `contracts/agent-session-websocket.md` | 修改 | 提案 §3.2 增量：① §2.4 `acp:start` Payload 表增 `context`（`{ handoffPack?: String }`，形状与 §2.47 `acp:rebuild` 的 `context` 对齐；注明「agent-api 不预判能力位，bridge 在 initialize 后裁决」）；② §2.5 `acp:start:result` Payload 表增 `contextDelivery?: 'system_prompt' \| 'first_message' \| 'failed'`（additive，非交接启动不携带）；③ 结果键表补 `acp:start:{requestId}`（EX 60，agent-api 轮询 `contextDelivery` 的**内部中转键**，非新增 pub/sub 信封）；④ §3 事件总览表同步 | 提案 §3.2/§3.3；F9；D9 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**，仿既有枚举/字段/签名比对用例）：`HandoffContextStrategy` 三取值双向同现、`HandoffSessionInput` 字段名/类型/默认值、`handoffSession` Mutation 签名（`describeField` 形态）、`Session.handedOffFromSessionId` 字段存在；不改既有断言基线 | F14；T-HOFC1 |
| `contracts/agent-session.openapi.yaml` / `contracts/mcp-forward-redis.md` | 不改 | **零变更**：无 REST 接口增删；无新增 pub/sub 信道（`acp:start:{requestId}` 为结果键，复用 `git:*:{requestId}` 既有模式，不新增频道），显式核对无需登记 | 提案 §3.2/§3.3；D9/D14 |

### 3.2 backend

#### agent-api（模型 / 装配 / 编排 / GraphQL / 迁移）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/session.ts` | 修改 | `sessionSchema` 增 `handedOffFromSessionId: { type: ObjectId, ref: 'Session', default: null }`（与 `forkedFromSessionId` 并列）；声明稀疏部分索引 `{ handedOffFromSessionId: 1 }`（`partialFilterExpression: { handedOffFromSessionId: { $type: 'objectId' } }`，与 :73-76 同口径）；**controller-api 镜像模型不加该字段**（血缘仅 agent-api 消费） | 提案 §4.1；F1 |
| `servers/agent-api/src/migrations/037-session-handoff.ts` | 新增 | 生产 `autoIndex=false` 兜底：`ensureIndex(sessions, { handedOffFromSessionId: 1 }, { name: 'session_handoff_source', partialFilterExpression: { handedOffFromSessionId: { $type: 'objectId' } } })`；无回填、幂等；`logger.child({ component: 'migration/037-session-handoff' })` | 提案 §4.1；F1/F17 |
| `servers/agent-api/src/migrations/037-session-handoff.test.ts` | 新增 | 迁移名、索引键/`partialFilterExpression`、重复执行幂等、无 `handedOffFromSessionId` 文档不入索引（插入 null 文档不报 duplicate key） | §6；T-HOFM1 |
| `servers/agent-api/src/index.ts` | 修改 | import 迁移 037 并登记进 `runMigrations([...])`（:212 块） | F17 |
| `servers/agent-api/src/config/index.ts` | 修改 | 增 `handoffSummaryModel: process.env.HANDOFF_SUMMARY_MODEL || ''`（可选摘要生成模型；空即回退链），位置与 `cloudHostModelBaseUrl` :68 相邻 | 提案 §6.2；D4 |
| `servers/agent-api/src/services/session-handoff-context.ts` | 新增 | **纯函数装配层（无 I/O，深模块）**：① 常量 `HANDOFF_PACK_MAX_CHARS=24_000`、`HANDOFF_MESSAGE_TEXT_MAX=2_000`、`HANDOFF_GIT_LIST_MAX=50`、`HANDOFF_GIT_LIST_TRUNCATED=20`、`HANDOFF_PLAN_MAX_SECTIONS=2`、`HANDOFF_PLAN_MAX_ENTRIES=10`、`HANDOFF_RECENT_TURNS_MIN=1`、`HANDOFF_RECENT_TURNS_MAX=20`、`HANDOFF_CUSTOM_NOTE_MAX=2_000`；② `renderHandoffPack(input)`：固定五节 Markdown（节标题与顺序冻结，见 D2）、`HandoffContextStrategy` 取舍、`extractMessageText`/轮次渲染复用 `checkpoint-context.ts`、工具调用仅保留「工具名 + 文件路径」摘要行且单条 ≤2,000、超预算按 D3 确定性顺序裁剪并返回 `{ pack, truncated, sectionFlags }`；③ 纯函数级单测友好（不 touch DB/Redis） | 提案 §5.1/D3/D10；F5/F6/F7；D2/D3 |
| `servers/agent-api/src/services/session-handoff-context.test.ts` | 新增 | T-HOFX1~X4：五节完整性、strategy 三档、reverted/子会话过滤、工具输出裁剪、单条 2,000 截断、预算裁剪顺序与保底最近 1 轮、包尾裁剪标记、Git 章节 include/omit | §5；TDD |
| `servers/agent-api/src/services/model-summary-client.ts` | 新增 | 平台侧代调模型网关的**共享客户端抽象**（从 `git-changes-service.generateCommitMessage` 内联逻辑抽取）：`generateText({sessionId,userId,tenantId,model?,messages,timeoutMs,name})` → 模型回退链（`config.handoffSummaryModel` 由调用方传入 → 源会话 `currentModelId` → `availableModels[0].id`）→ `billingClient.getOrCreateAccount('tenant', tenantId)` + `createSessionApiKey` 按次铸造 → `llmApiService.chatCompletion` → **`finally` `revokeApiKeyById` 即用即销**（成功/失败/超时均回收）；`402`/`InsufficientBalanceError` 归一 `INSUFFICIENT_BALANCE`，其余失败归一 `MODEL_UNAVAILABLE`；**不写业务策略**（402 是否降级由调用方决定） | 提案 §5.1/§6.2；F12；D4 |
| `servers/agent-api/src/services/model-summary-client.test.ts` | 新增 | 回退链逐级、Key 铸造/吊销三态（成功/失败/超时）、402 映射、缺 baseUrl/模型时 `MODEL_UNAVAILABLE` | T-HOFX3 |
| `servers/agent-api/src/services/git-changes-service.ts` | 修改 | `generateCommitMessage` 改为调用 `modelSummaryClient.generateText(...)`（提交说明 prompt 与输出归一保留在原处），**行为零变化**（既有返回/错误码/`truncatedInput` 断言全绿）；删除内联铸造/吊销块 | 提案 §6.2「与 #722 共用同一客户端抽象」；D4 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① 私有抽取 `provisionSession(userId, input)`（create :475-936 的建档 + MCP 签发 + providersSync + `acp:start` 发布），`create()` 保持签名/行为不变；② 新增 `createHandoff(userId, input)`：入参含 `cwd`（非 Worktree 源的工作目录覆盖，仅 `existingWorktreePath`/`enableWorktree` 均空时生效）、`title`、`handedOffFromSessionId`、`acpStartRequestId`、`mcpServerIds`/`customMcpServerIds`（源 endpoint 快照）、`modeId/modelId`；`existingWorktreePath` **仅源 worktreePath 非空时传**，且**不写 worktreeBranch**（D6）；不传 workflow/workgroup 打标、不传源 `systemPrompt`；返回 `{ session, requestId }`；③ `mapSession` 增 `handedOffFromSessionId`（null 归一）；④ 提供 `appendHandoffContextMessage(sessionId, pack, messageId)`：以预生成 `_id` 插入 `direction:'input'`、`type:'text'`、`metadata:'{"handoffContext":true}'` 的 `AcpMessage`，**不 publish `session:message`**（避免 controller-api 二次下发重复 prompt；前端进入新会话时 GraphQL 直读） | 提案 §5.2；F2/F3/F11；D6/D8 |
| `servers/agent-api/src/services/session-handoff.ts` | 新增 | 编排唯一入口 `handoffSession(input, userId)`：① 守卫矩阵（D5，顺序与错误码见提案 §5.3/§3.4）：`actorFilter` 归属 → `resolveSessionReadOnlyReason` 六场景 → 源就绪（`status ∉ {creating,connecting}`、`worktreePath ?? cwd` 非空、非 workflow/workgroup 会话）→ 目标 Harness 可用（`sessionService.getAcpCapabilities` 的 `available`；云会话叠加 `CloudHost.status=RUNNING ∧ harnessTypes`，复用 create 的 A-11 映射）→ 入参边界；② 有界读源：`SessionPlan.find(...).sort({updatedAt:-1,planId:1}).limit(2)`、最近 `recentTurnsCount` 轮 `AcpMessage.find({sessionId, subagentId:null, reverted:{$ne:true}})`、最近一条 `type:'compaction'` 快照、`gitChangesService.status`（5s race 超时）；③ 摘要：`SUMMARY/HYBRID` 复用 Compaction 摘要 + 其后增量消息调 `model-summary-client`（15s 超时），任一失败降级 `extractKeyTurns`（用户消息 + 回复首段，不调模型）；`RECENT_TURNS` 跳过模型；④ 调 `createHandoff` 拉起；⑤ 轮询 Redis `acp:start:{requestId}`（**35×1s，略大于 controller-api 30s `registerPendingRequest`**，避免 29.8s 慢启动/写键边界竞态），按 **D9 二分支**处理：**结果键未出现 → `HANDOFF_TARGET_UNAVAILABLE` + 原子清理**；**结果键存在且 `success:false` → `HANDOFF_TARGET_UNAVAILABLE` + 原子清理**；**结果键存在且 `success:true`，仅 `contextDelivery` 为 `null`/`'failed'`（旧 agent-gear 未回传）→ 走待发队列兜底**；⑥ `system_prompt` → 直接留痕；`first_message` → `appendHandoffContextMessage`（预生成 ObjectId 在 `createHandoff` 前分配，保证消息序在输出之前）；`failed`/`null` → `sessionQueueService.enqueue` 补发（PENDING），入队失败 → `HANDOFF_CONTEXT_DELIVERY_FAILED`；⑦ 插入系统 `notice`（info：「接力自 <源标题>（策略 / 注入形态）」）；⑧ 失败原子清理（D10）；⑨ `logger.child({component:'session-handoff'})` 事件 `handoff.created` / 单节降级 warn / 编排失败 error | 提案 §5.1~§5.4/§7.3；D3~D10 |
| `servers/agent-api/src/services/session-handoff.test.ts` | 新增 | T-HOFS1~S4：守卫逐场景逐字、createHandoff 载荷与形态、contextDelivery 三态闭环、队列兜底与清理、竞态（fake 延迟/不应答） | §5；TDD |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | `type Session`（:302 块）增 `handedOffFromSessionId: ID`；`extend type Query` 不变；`extend type Mutation`（:920 块）增 `handoffSession(input: HandoffSessionInput!): CreateSessionPayload!`；新增枚举/入参类型（与契约逐字一致） | 提案 §3.1；F14 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | 新增 `handoffSession` resolver（仿 `forkSession` :648：未认证抛 `Not authenticated`，调 `sessionHandoffService.handoffSession`，返回 `{ session }`）；新增 `mapHandoffError`：`Session not found` / `session is ended` / `HANDOFF_*` / `BAD_USER_INPUT` 逐字透传（`extensions.code` 保留），其余 `internal error`；**不新增类型级 resolver**（规避 `resolvers/index.ts` 登记陷阱） | 提案 §3.4；F14 |
| `servers/agent-api/src/services/session.test.ts` / `src/graphql/resolvers/session.test.ts` / `src/services/git-changes-service.test.ts` | 修改 | 回归：`create()` 抽取 `provisionSession` 后既有断言全绿；`mapSession` 新字段；`generateCommitMessage` 改共享客户端后响应/错误码/Key 回收断言全绿；resolver 错误映射 | TDD §4.1 |
| 复用零改动 | 零改动 | `checkpoint-context.ts`（仅复用 `extractMessageText`/`assembleCheckpointContext` 原语）、`session-queue.ts`（仅 `enqueue`）、`llm-api.ts`（`chatCompletion` 已存在）、`billing-client.ts`（`createSessionApiKey`/`revokeApiKeyById`）、`git-changes-service.status`（#722）、`session-sse.ts`（notice 走既有 `session:message`） | 提案 §6.2 |

#### controller-api（结果中转 / 载荷透传）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/services/session-command.ts` | 修改 | `SessionCommandPayload` 增 `context?: { handoffPack?: string }`（封闭白名单）；`dispatchCommand` 的 `acp:start` 分支把 `command.requestId` 与 `command.context` 透传给 `handleAcpStart`；`handleAcpStart` 入参类型扩展并传 `startSession(..., { requestId, context })`；**`acp:fork` 分支不传 context** | 提案 §3.2；F9/F12；D9 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | `startSession` 增可选 `requestId`（缺省仍生成 `req_*`，保持现有 create 调用零变化）与 `context?: { handoffPack?: string }`；`startPayload` 增 `...(context?.handoffPack ? { context } : {})`；成功/失败/异常三路径写 Redis 结果键 `acp:start:{requestId}`（`EX 60`，`{requestId,sessionId,success,contextDelivery,error}`，`contextDelivery` 缺省 null）；成功路径 `completeSessionStart` 不持久化 `contextDelivery`（仅中转） | 提案 §3.2；F12；D9 |
| `servers/controller-api/src/services/session-command.test.ts` / `src/services/acp-session-manager.test.ts` | 修改 | 透传载荷逐字断言、`context` 白名单、结果键三态写入与 EX 60、缺省 requestId 兼容（create 链路零变化） | T-HOFC2 |
| 零改动 | — | `acp-persistence.ts` / `socketio.ts`：既有 `acp:start:result` 受理与 `completeSessionStart` 链路不变（`contextDelivery` 只走结果键中转，不新增 WS 事件/不落库） | 提案 §3.2；D9 |

#### agent-controller / agent-gear（bridge 注入形态裁决）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | ① `AcpBridgeOptions` 增 `handoffPack?: string`；`AcpInitializedPayload` 增 `contextDelivery?: 'system_prompt' \| 'first_message' \| 'failed'`；② **裁决拆成两段时序（修正原表述）**：**(a) `initConnection()`（`initialize`）完成后、`this.adapter.newSession()` 调用前**判断 `supportsSystemPrompt()`——命中则 `resolveSystemPrompt()` 把 `handoffPack` 作为 append text 块**随本次 `newSession()` 入参注入**（不透传源 `systemPrompt`），置 `contextDelivery='system_prompt'`；**(b) `newSession()` + `applyProvidersSync()` + `applyInitialModeModel()` 完成后、`emit('acp:initialized')` 前**——未命中则把 `handoffPack` 写入 `inputQueue`（重试 1 次，成功置 `'first_message'`、异常置 `'failed'`），随后 `emit('acp:initialized')`（payload 携带 `contextDelivery`）并 `flushInputQueue()` 发送首条上下文消息；③ `buildInitializedPayload` 输出 `contextDelivery`（仅 handoff 启动携带；resume/fork 缺省不输出）；④ 首条消息不产生 `metadata.handoffContext`（持久化由 agent-api 收到回执后落库，D8） | 提案 §5.2；F10；D8 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | `AcpStartPayload`（:217 附近）增 `context?: { handoffPack?: string }`；`runAcpBridgeStart` 构造 `AcpSessionBridge` 时透传 `handoffPack: data.context?.handoffPack`；`buildAcpInitResult`（:84）增 `if (payload.contextDelivery) result.contextDelivery = payload.contextDelivery`；`acp:start` 既有 handler 无需改分支 | 提案 §3.2；F11；D8 |
| `packages/agent-controller/src/acp/bridge.test.ts` / `src/socketio-client.test.ts` | 修改 | T-HOFB1/B2：能力声明命中（`sessionCapabilities.systemPrompt`/`session.systemPrompt` 双栈）→ `system/new` 带 handoffPack、`contextDelivery=system_prompt`；未声明 → 首条 `session/prompt` 内容为交接包、`contextDelivery=first_message`；enqueue 异常 → `failed`；非 handoff 启动不输出该字段；`acp:fork` 不注入 | TDD §4.1 |

#### admin-api（零改动）

无改动。理由：本能力不触达 admin-api 独占写集合；`BillingApiKey` 铸造/吊销经既有 `billingClient` 内部接口（`/internal/billing/api-keys`）完成，模型网关 `billing-openai` 契约不变（提案 §6.2）。

#### cloud-controller（零改动）

无改动。理由：接力约束同控制器同工作区，不跨云电脑；云会话只做 `CloudHost.status / harnessTypes` 只读校验（agent-api 直查 Mongo），与 cloud-controller 工作负载/升级通道无关（提案 §2.1 架构图无 cloud-controller 参与）。

### 3.3 frontend

#### agent-web（交接入口 + 弹窗 + 徽章 + 折叠卡片）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION`（:150）增 `handedOffFromSessionId`；目标 Harness / Mode / Model 复用既有 `GET_ACP_CAPABILITIES` / `GET_ACP_SERVER_OPTIONS`（不新增查询） | 提案 §3.1；F15 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | 新增 `HANDOFF_SESSION`（`mutation HandoffSession($input: HandoffSessionInput!)`，选择 `session { id title status controllerId acpServerType cwd worktreePath handedOffFromSessionId }`） | 提案 §3.1 |
| `apps/agent-web/src/lib/handoff-defaults.ts` | 新增 | 纯函数：可用目标列表（过滤 `available`，默认选第一个非源 Harness，否则源）、Mode/Model 缺省（同 Harness 用源 `currentModeId/currentModelId`，跨 Harness 空）、`customNote` 长度校验；单测覆盖 | 提案 §5.5/D14；F15 |
| `apps/agent-web/src/lib/handoff-error-messages.ts` | 新增 | 错误码→简体中文文案常量表（`Session not found` / `session is ended` / `HANDOFF_TARGET_UNAVAILABLE` / `HANDOFF_SOURCE_UNAVAILABLE` / `HANDOFF_SOURCE_UNSUPPORTED` / `HANDOFF_CONTEXT_DELIVERY_FAILED` / `BAD_USER_INPUT`），未知回落「交接失败，请稍后重试」 | 提案 §3.4/§5.5 |
| `apps/agent-web/src/components/session/HandoffSessionDialog.tsx` | 新增 | 复用 `NewSessionDialog` 的 `Select`/`acpCapabilities`/`acpServerOptions` 模式（不自造第二套探测）：目标 Harness 仅列 `available:true`；Mode/Model 可选（按 `handoff-defaults` 缺省）；策略单选（摘要 / 最近轮次 / 混合，默认混合）；`includeGitDiff` 开关（默认开）；`customNote` 多行（≤2,000 计数）；提交中禁用防重；失败 Toast + 目标不可用时刷新可选项；`data-testid`：`handoff-dialog` / `handoff-target` / `handoff-mode` / `handoff-model` / `handoff-strategy` / `handoff-include-git` / `handoff-note` / `handoff-submit` / `handoff-cancel` | 提案 §5.5；F15 |
| `apps/agent-web/src/components/session/HandoffContextCard.tsx` | 新增 | 折叠「交接上下文」卡片（默认折叠、点击展开、`whitespace-pre-wrap break-words`、`min-w-0`；`data-testid="handoff-context-card"`），只读 Markdown/纯文本呈现 | 提案 §5.5；ui-ux-standards（≥12px / 断行） |
| `apps/agent-web/src/components/session/MessageItem.tsx` | 修改 | 解析 `metadata` 的 `handoffContext === true`（仅 `direction==='input'`）→ 渲染 `HandoffContextCard`，不按普通用户气泡渲染；既有 `parts` 解析与回滚入口零变化 | 提案 §5.5；F15 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | Props 增 `onHandoff` / `handoffOpen`（或 `handoffing`）/ `handedOffFromSessionId` / `handedOffFromTitle`；桌面工具栏新增 `session-handoff` 图标按钮（与 `session-fork` 并列）；溢出菜单新增 `overflow-handoff`（与 `overflow-fork` 相邻）；`showHandoff = Boolean(onHandoff)`；徽章 `session-handed-off-from`（与 `session-forked-from` 同构，点击回调回跳；源不可读降级「接力自 会话」） | 提案 §5.5；F15 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | 读取 `handedOffFromSessionId` + 源标题（仿 `forkedFromSessionId` :594-602）；`HANDOFF_SESSION` mutation；`handleHandoff`（成功后 toast + `onHandedOff` 跳转；失败按 `handoff-error-messages`）；`onHandoff={readOnly || isWorkflowNodeSession || isWorkgroupSession ? undefined : openHandoffDialog}`（与 fork 同款只读/编排会话隐藏）；挂载 `HandoffSessionDialog`；源为工作组会话时同样隐藏（`workgroupInstanceId` 判定） | 提案 §5.5/D8；F15 |
| `apps/agent-web/src/pages/SessionPage.tsx` | 修改 | `SessionView` 传 `onHandedOff={(id) => navigate(\`/sessions/${id}\`)}`（与 `onForked` 同链路） | 提案 §5.5 |
| 测试（先红后绿，§5） | 新增/修改 | `__tests__/HandoffSessionDialog.test.tsx`（可用项过滤 / 策略 / 缺省 Mode-Model / 备注计数 / 防重 / 错误文案，T-HOFW1）；`__tests__/HandoffSessionDialog.browser.test.tsx`（窄视口长备注/长 Harness 名 `expectNoHorizontalOverflow`，T-HOFWB1）；`HandoffContextCard.test.tsx` + `MessageItem.test.tsx`（折叠卡片，T-HOFW2）；`SessionHeader.test.tsx` / `SessionHeader.mobile.test.tsx`（入口显隐 + 徽章回跳，T-HOFW3）；`__tests__/SessionView.experience.test.tsx`（交接成功跳转/失败 Toast，T-HOFW4）；`lib/__tests__/handoff-defaults.test.ts`（T-HOFW5） | TDD §4.1 |

#### admin-web（零改动）

无改动。理由：管理后台无会话对话场景（PRD 目标页面均在 agent-web 会话页）。

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 迁移 | **迁移 037-session-handoff**（仅 `sessions.handedOffFromSessionId` 稀疏部分索引；零新增集合、零回填）；生产 `autoIndex=false` 由迁移兜底；执行顺序见 §6 |
| 部署 | 无新增服务/端口/入口；全部经既有 GraphQL / Redis / Socket.IO 鉴权链路；发布顺序见 §7.1（agent-gear → controller-api → agent-api → agent-web） |
| Aspire | 编排零变更（无新容器）；`HANDOFF_SUMMARY_MODEL` 为可选 env（缺省空 → 摘要走回退链/降级），不强制写入 AppHost |
| 日志 | `component:'session-handoff'`（agent-api）/ `'acp-bridge'`（bridge 既有）；`info`：`handoff.created`（`sourceSessionId` / `targetAcpServerType` / `strategy` / `contextDelivery` / `packChars` / `truncated` / `durationMs`），一次交接至多一条；`warn`：单节装配降级（`section`/`reason`）、摘要降级、回退入队；`error`：编排失败（`err` + `stage`）；**交接包内容与 `customNote` 零日志**（只记长度/截断标志） |
| 链路 | 一次交接一个根 span `session.handoff`，装配/摘要为子 span；高频消息链路不逐条开 span；Redis 发布经 `publishJson` 携带 `_meta.traceparent`；Socket.IO 回调入口显式 `runWithLogContext` |
| 指标 | 交接成功率、`contextDelivery` 三态分布、摘要生成成功率与降级率（`MODEL_UNAVAILABLE`/`INSUFFICIENT_BALANCE`/超时）、装配耗时分布与裁剪率、`packChars` 分布、队列兜底率、失败清理次数 |
| 环境变量 | 新增 `HANDOFF_SUMMARY_MODEL`（agent-api，可选，缺省 `''`）；复用 `CLOUD_HOST_MODEL_BASE_URL` / `MONGODB_URI` / `REDIS_URL` / `OTEL_*`；**无其他新增** |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/session-handoff.test.ts` | 新增 | API-HOF\* 全量用例（范围/环境/数据准备/断言/失败判定见独立 spec [[20261209-feat-portable-handoff-api-spec.md]]） | 提案 §9 |
| `tests/api/src/agent-api/session-experience-support.ts` | 修改 | 增 `waitForHandoffStart` / `ackHandoffStart(contextDelivery)` helper（复用 `createPendingSession`/`waitForEvent`；fake 回执可带 `contextDelivery`）；既有 helper 零破坏 | api-spec §2.3 |
| `tests/api/src/agent-api/session-handoff.test.ts` fake controller 扩展 | 新增/内联 | `git:status` 增强回执（#722 样板）、`acp:start` 捕获 `context.handoffPack`、`acp:start:result` 三态回执、延迟/不应答变体；模型网关用本地 `http.createServer`（可选 `CLOUD_HOST_MODEL_BASE_URL`） | api-spec §2.3 |
| `tests/e2e/src/session-handoff.spec.ts` | 新增 | E2E-HOF1 跨 Harness 交接黄金路径（源会话 → 菜单交接 → 弹窗确认 → 新会话徽章回跳 → 源会话完好）；E2E-HOF2 降级路径（无 `systemPrompt` 目标 → 折叠「交接上下文」卡片）；共 ≤2 条（`isolated` project） | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `tests/api` 全量 + `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿（§5 回归行） | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-HOFC1）→ Phase 0 先红。
  - 迁移（T-HOFM1）→ Phase 1 先红：索引键/部分过滤/幂等/null 不入索引。
  - 装配纯函数（T-HOFX\*）→ Phase 2 先红：五节完整性、strategy 三档、reverted/子会话过滤、工具输出裁剪、单条 2,000 截断、预算裁剪顺序与保底 1 轮、包尾标记、Git 章节开关。
  - 摘要客户端（T-HOFX3）→ Phase 2 先红：回退链、Key 铸造/吊销三态、402/失败映射。
  - 编排（T-HOFS\*）→ Phase 3 先红：守卫逐场景逐字（含 workflow/workgroup 拒绝）、createHandoff 载荷与形态（worktree/非 worktree / Mode-Model / MCP 重签发 / 不继承打标）、`contextDelivery` 三态闭环、队列兜底、入队失败清理、超时/失败清理、源会话零写入。
  - bridge（T-HOFB\*）→ Phase 4 先红：能力命中/未命中/异常三态、非 handoff 不输出、`acp:fork` 不注入。
  - controller-api（T-HOFC2）→ Phase 5 先红：载荷逐字、`context` 白名单、结果键三态 EX 60、缺省 requestId 兼容。
  - GraphQL（T-HOFG1）→ Phase 6 先红：未认证、归属/只读/`HANDOFF_*`/`BAD_USER_INPUT` 逐字、未知遮蔽 `internal error`、无新增类型级 resolver。
  - 前端（T-HOFW\*/T-HOFWB\*）→ Phase 7 先红：入口显隐、弹窗可用项/策略/缺省/计数/防重、徽章回跳与降级、折叠卡片、浏览器层防横向溢出。
- **绿（最小实现）**：只写通过当前测试的代码，不预测未来测试（如先落纯函数装配，再落 RPC 编排；先落单目标 Harness，再落云会话校验）。
- **重构**：全绿后收敛单一来源——`provisionSession` 抽取（create 行为零变化）、`model-summary-client` 抽取（#722 提交说明行为零变化）、错误文案常量表（前端 `handoff-error-messages.ts` / 服务层错误码映射）、`HandoffContextCard` 与既有 `NoticeCard`/`CompactionCard` 的折叠样式复用。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：`create()` 抽取后既有 `session.test.ts` 断言全绿；`generateCommitMessage` 改造后既有 API-GDC11 单测基线核对零破坏；`MessageItem` 增分支后既有 `parts`/回滚渲染测试全绿；`SessionHeader` 新增 props 后既有 fork 用例全绿。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（4 文件），实现期**以代码为准回写**：

- **50-会话与交互 / 00-上下文概览**：状态机创建入口（`handoffSession`）、「跨 Harness 会话接力」节、核心不变量 #11、口径陷阱 #16 → 按实现逐字核对；**D6 裁决「交接新会话不继承 `worktreeBranch`」需在领域模型与会话删除清理口径中补一句**（避免与提案 D15 表述冲突）。
- **50-会话与交互 / 01-聚合与实体**：`Session.handedOffFromSessionId` 字段/索引/错误码 → 按迁移 037 与模型逐字核对。
- **01-通用语言-术语表**：跨 Harness 会话接力 / 交接包 / 交接上下文策略 → 按实现核对（如需要，补「注入形态 `contextDelivery`」术语）。
- **02-上下文地图**：3.2 会话创建协作补接力链路（含 `acp:start:{requestId}` 回执中转）→ 按实现回写。
- **00-领域模型库-索引**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **HOF**（HandOff）：`T-HOF*` 单测 / `API-HOF*` API 集成 / `E2E-HOF1/2` E2E；已检索全仓无编号冲突（§8.1 F20）。方法组合沿用「fake controller 全链路 stub + 真实 Mongo/Redis + SSE 接收」分层覆盖（Test Pitfalls：fake 需带延迟/不应答变体暴露竞态）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 契约双写 | T-HOFC1 | schema 双写守卫 | 契约↔`schemas/session.ts` 双向同现（枚举三取值、入参字段/默认值、Mutation 签名、Session 字段）；**先红** |
| 迁移 | T-HOFM1 | 迁移 037 | 索引键 + `partialFilterExpression` + 幂等 + null 不入索引 |
| 单测（装配） | T-HOFX1 | 五节完整性与 strategy | 五节标题/顺序；`SUMMARY` 无第 4 节、`RECENT_TURNS` 无第 3 节且不调模型、`HYBRID` 两者兼备；customNote/源标题 |
| 单测 | T-HOFX2 | 过滤与截断 | `reverted:{$ne:true}`、`subagentId:null`；`tool_call`/`tool_result` 只留「工具名 + 文件路径」摘要、单条 ≤2,000；最近 N 轮 |
| 单测 | T-HOFX3 | 摘要与预算 | Compaction 复用 + 增量摘要；回退链逐级；`BillingApiKey` `finally` revoke（成功/失败/超时）；402 静默降级；24,000 预算裁剪顺序（⑤ 50→20→整节 → ③ 尾部 60% → ④ 最旧轮次保底 1 → ② 前 10 条 → ① 硬截断）；包尾裁剪标记 |
| 单测 | T-HOFX4 | Git 章节 | `currentBranch`/ahead-behind/三组 `GitFileEntry`（additions/deletions）；`includeGitDiff=false` 跳过；非 Git/超时静默跳过 |
| 单测（编排） | T-HOFS1 | 守卫矩阵 | 归属 `Session not found`；只读六场景逐字 `session is ended`（含 `WORKGROUP_MEMBER_FAILED`）；源 `creating/connecting`/无目录 `HANDOFF_SOURCE_UNAVAILABLE`；workflow/workgroup `HANDOFF_SOURCE_UNSUPPORTED`；目标不可用 `HANDOFF_TARGET_UNAVAILABLE`；入参 `BAD_USER_INPUT` |
| 单测 | T-HOFS2 | 拉起形态 | Worktree 源 → 同 `worktreePath` + `worktreeBranch=null`；非 Worktree 源 → 仅 `cwd`、`worktreePath=null`；Mode/Model 同 Harness 继承/跨 Harness null/显式优先；MCP 重签发不复用 token；不继承 workflow/workgroup 打标/源 systemPrompt；标题「接力自 …」≤200 |
| 单测 | T-HOFS3 | 送达闭环（二分口径） | `system_prompt` 直接留痕；`first_message` 预生成 ObjectId 落库且不 publish；**结果键 `success:true` 且 `contextDelivery` 为 `failed`/`null` → 入队 PENDING**；**结果键缺失（35s 超时）或 `success:false` → `HANDOFF_TARGET_UNAVAILABLE` + 清理**；入队失败 → `HANDOFF_CONTEXT_DELIVERY_FAILED` + 清理 |
| 单测 | T-HOFS4 | 源只读与清理 | 成功/失败源会话零写入（消息/计划/状态/标题/血缘不变）；失败无 Session/AcpMessage/SessionPlan/Queue 残留；MCP endpoint 吊销 |
| 单测（bridge） | T-HOFB1 | 注入裁决 | 能力命中（v1/v2 两栈）→ 随 `session/new` 注入、`system_prompt`；未命中 → 首条 prompt 为交接包、`first_message`；enqueue 异常 → `failed`；非 handoff 不输出；`acp:fork` 不注入 |
| 单测（bridge） | T-HOFB2 | 载荷/回执 | `socketio-client` 透传 `context.handoffPack`；`buildAcpInitResult` 输出 `contextDelivery`；旧载荷无字段零退化 |
| 单测（controller-api） | T-HOFC2 | 中转 | `acp:start` 载荷 `context` 逐字；requestId 透传；结果键 `acp:start:{requestId}` 三态 + EX 60；缺省 requestId 兼容（create 链路） |
| 单测（GraphQL） | T-HOFG1 | 权限与错误通道 | 未认证；归属/只读/`HANDOFF_*`/`BAD_USER_INPUT` 逐字（`extensions.code`）；未知遮蔽 `internal error`；`resolvers/index.ts` 无新增类型级 resolver |
| 前端（unit） | T-HOFW1 | 弹窗 | 仅列 available；策略三档；Mode/Model 缺省口径；备注 ≤2,000 计数；提交防重；失败文案 + 刷新可选项 |
| 前端 | T-HOFW2 | 折叠卡片 | `metadata.handoffContext` 输入消息渲染为折叠卡片；展开/收起；不渲染普通用户气泡 |
| 前端 | T-HOFW3 | 入口与徽章 | 只读/工作流节点/工作组会话隐藏；与分叉并列；徽章点击回跳；源不可读降级「接力自 会话」 |
| 前端 | T-HOFW4 | 会话页联动 | 成功 toast + `onHandedOff` 跳转；失败不跳转；`readOnly` 不挂载 |
| 前端 | T-HOFW5 | 缺省纯函数 | 目标默认选择、同/跨 Harness Mode-Model 缺省、备注校验 |
| 前端（browser） | T-HOFWB1 | 真实布局 | 弹窗长备注/长 Harness 名窄视口 `expectNoHorizontalOverflow`（`min-w-0` + 断行 + `text-xs` 底线） |
| API 集成 | API-HOF\* | 见独立 spec | [[20261209-feat-portable-handoff-api-spec.md]] §4（API-HOF1~28） |
| E2E | E2E-HOF1 | 交接黄金路径 | 源会话 → 菜单交接 → 确认 → 新会话徽章回跳 → 源会话完好（`isolated`） |
| E2E | E2E-HOF2 | 降级注入路径 | 目标无 `systemPrompt` → 首条折叠「交接上下文」卡片（`isolated`） |
| 回归 | 既有全量 | 零回归 | `create/fork/title/systemPrompt` 既有套件、`session-queue`、`session-compaction-notice`、`session-git-changes`、前端 `SessionHeader`/`MessageItem`/`NewSessionDialog` 全绿 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261209-feat-portable-handoff-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准（**零新增持久化集合**；`sessions` 增一字段 + 一索引；交接包不落库）：

| 聚合 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `sessions`（Session） | agent-api | 已有 `forkedFromSessionId`（#683） | 增 `handedOffFromSessionId`（默认 null；与 fork 并列）+ 稀疏部分索引 | **037-session-handoff** |
| controller-api `Session` 镜像 | controller-api | 已有镜像模型 | **不加字段**（血缘仅 agent-api 消费；镜像差异说明照旧） | 无 |
| `acpmessages`（AcpMessage） | agent-api / controller-api | 已有 `metadata`/`reverted`/`subagentId` | 降级首条消息 = `direction:'input'` + `metadata.handoffContext:true`（不新增字段/集合）；notice 复用 `type:'notice'` | 无 |
| `sessionqueuedprompts`（SessionQueuedPrompt） | agent-api | 已有（#720） | 降级失败补发复用 `enqueue`（无字段变更；队列条目按普通文本派发，不保留折叠标记） | 无 |
| 交接包 | — | — | **不持久化**（即用即弃；内容来自既有事实源） | 无 |

**迁移执行顺序**：① 发布 agent-api（模型声明字段/索引，生产 `autoIndex=false` 下索引未建不影响功能正确性，仅查询性能）；② 执行 `migrations/037-session-handoff`（索引兜底）；③ 再开放交接入口（agent-web 最后发）。迁移幂等，可重复执行；无数据回填、无数据回滚负担（字段默认 null，旧数据天然兼容）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 两文件与实现双写全等，T-HOFC1 先红后绿）；全量单测 + `pnpm -r run build` + `pnpm --dir apps/agent-web run lint` + `pnpm --dir apps/agent-web run graphql:check` 全绿（servers 包无 lint 脚本，以 `tsc` build 为准）。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-gear**（bridge 注入裁决 + 回执；旧平台不下发 `context.handoffPack` 时行为完全不变）；
   2. **controller-api**（`context` 透传 + `acp:start:{requestId}` 结果键；旧 agent-gear 回执 `success:true` 但 `contextDelivery` 为 null → agent-api 按 `failed` 走队列兜底，不丢交接包）；
   3. **agent-api**（`handoffSession` + 装配 + 结果键消费 + 迁移 037；**强依赖 controller-api 先发**——旧 controller-api 忽略 `context` 且不写结果键，agent-api 35s 轮询超时后按 `HANDOFF_TARGET_UNAVAILABLE` 失败清理，**不会**误走队列兜底；发布顺序已保证 controller-api 先于 agent-api）；
   4. **agent-web**（入口/弹窗/徽章/折叠卡片；**必须最后发**，旧 agent-api 无 `handoffSession` 字段会报错）。
3. **无灰度开关**：入口由用户显式操作触发；止损即版本回退（§7.2）。
4. **验证冒烟**：① 普通 Worktree 会话交接给另一 Harness，新会话同工作区、徽章回跳、源会话完好；② 非 Worktree 会话交接后 `worktreePath=null`、`cwd` 保持源目录；③ 目标不支持 `systemPrompt` 时出现折叠「交接上下文」卡片；④ 模拟 bridge 回执 `failed` 时会话仍可用且队列补发成功；⑤ 交接包超出 24,000 字符自动裁剪、目标 Harness 不可用/只读会话/工作流节点会话被正确拦截；⑥ 摘要网关不可用（无模型/402）时交接不中断（关键轮次提取）。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api → controller-api → agent-gear（**前端必须先退**——旧 agent-api 无新 GraphQL 字段，新前端查询会报错）。
- **交叉兼容**：旧 agent-web 无入口即无请求；旧 agent-api 不调用 `handoffSession`（bridge/controller 新字段闲置零副作用）；**旧 controller-api + 新 agent-api 属不支持组合**——旧 controller-api 既不透传 `context` 也不写 `acp:start:{requestId}`，新 agent-api 35s 轮询超时后按 `HANDOFF_TARGET_UNAVAILABLE` 失败清理（不丢脏会话，但本次交接不成功；发布顺序保证 controller-api 先于 agent-api，避免该组合）；**新 controller-api + 旧 agent-gear**——agent-gear 回执 `success:true` 但无 `contextDelivery`，controller-api 写 `contextDelivery:null`，agent-api 按 `failed` 走待发队列兜底（交接包不丢）。
- **数据兼容**：仅新增可空字段与部分索引，旧代码读写不受影响；交接包不落库，无数据回滚；已创建接力会话保留血缘字段（旧代码不读，展示为普通会话）。
- **运行期止损**：无独立开关；如需紧急静默，回退 agent-web 即切断入口（交接为用户显式操作，无后台副作用）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component:'session-handoff'`；`handoff.created`（含 `contextDelivery` / `packChars` / `truncated` / `durationMs`）一次交接至多一条；单节降级/摘要降级/队列兜底 `warn`；编排失败 `error` + `err`；**交接包内容、`customNote`、模型网关 Key、MCP token 零日志**（`REDACT_PATHS` 脱敏红线）。
- **指标口径**（提案 §7.3）：交接成功率、`contextDelivery` 三态分布、摘要成功/降级率、`packChars` 与裁剪率、装配耗时、队列兜底率、失败清理次数、目标不可用率。
- **告警口径**：① `HANDOFF_TARGET_UNAVAILABLE` 突增（目标 Harness 下线/云电脑未补装）；② `HANDOFF_CONTEXT_DELIVERY_FAILED` 命中即告警（bridge 队列/待发队列双失败）；③ 摘要 `MODEL_UNAVAILABLE`/`INSUFFICIENT_BALANCE` 突增（网关/余额异常）；④ 失败清理次数突增（建会话/启动异常）；⑤ `HANDOFF_SOURCE_UNSUPPORTED` 命中即审计（API 直调绕过前端）。
- **不变量看护**：源会话零写入（只读引用）；交接新会话 `worktreeBranch=null`（绝不误删共享 Worktree）；不继承 workflow/workgroup 打标；`BillingApiKey` 即用即销；交接包内容零日志；任何失败路径无脏会话文档。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| `HANDOFF_SUMMARY_MODEL` | agent-api | **新增（可选）** | `''` | 摘要生成模型首选；空则回退 `Session.currentModelId` → `availableModels[0].id` → 降级关键轮次提取 |
| `CLOUD_HOST_MODEL_BASE_URL` | agent-api | 复用 | `''`（缺省即降级） | 模型网关入口（与 #722 提交说明同源） |
| `MONGODB_URI` / `REDIS_URL` | agent-api / controller-api | 复用 | — | 持久化 + `acp:start:{requestId}` 结果键 / 既有 `session:command` 通道 |
| `OTEL_*` | 全部 | 复用 | — | 可观测性导出（未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发） |
| — | — | **无其他新增** | — | 24,000 字符、1..20 轮、2,000 字符、50/20 条、5s/15s 取提案冻结值；35×1s 为 D9 计划期裁决（略大于 controller-api 30s）；EX 60 取既有结果键口径 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `models/session.ts`（80 行）：`forkedFromSessionId`（:69-70）与稀疏部分索引（:73-76）；无 `handedOffFromSessionId`；`acpServerType` 枚举 8 值；`status` 六态；`worktreePath`/`worktreeBranch` 均可空。controller-api 镜像未含 fork 字段。 |
| F2 | `services/session.ts` `create()`（:475-936）：`existingWorktreePath` 分支（:675-706）设置 `cwd = worktreePath = existingWorktreePath`，**明确不写 `worktreeBranch`**（注释 :677-679「该字段标记归属，会触发 delete 的 worktree 清理」）；非 Worktree 无 `cwd` 覆盖入口（`cwd = workspace.path` :671）；`Session.create`（:811）无 `title` 入参；`acp:start` 发布（:911-935）**不带 requestId**；`mapSession`（:2180-2240）无 handoff 字段。 |
| F3 | `services/session.ts` `fork()`（:941-1092）：可作编排模板（MCP 快照重签发 :1012-1049 / providersSync :1050-1069 / `acp:fork` 发布 :1070-1082 / 失败吊销+删档）；**fork 复制 `worktreeBranch`（:1001）**，删除分叉会触发 :1621 的 worktree 清理（交接不得沿用该行为，D6）。 |
| F4 | 守卫：`assertSessionWritable`（:338-342）→ `assertControllerWritable`（:345-351，逐字 `session is ended`）；`resolveSessionReadOnlyReason`（:358-375）/ `resolveReadOnlyReason`（:377-441，六场景）；归属 `actorFilter`（`workspace-context.ts`）。 |
| F5 | `checkpoint-context.ts`（92 行）：`CHECKPOINT_CONTEXT_MAX_CHARS=32_000`、`extractMessageText`（:29-44）、`assembleCheckpointContext`（:50-92，最近优先、从最旧截断）；P1-6 复用原语（注释已标注）。 |
| F6 | `models/acp-message.ts`：`direction input/output`、`type` 含 `compaction`/`notice`、`metadata Mixed`、`subagentId` 默认 null、`reverted` 默认 false；compaction 稳定键 `compaction:{compactionId}`、content `{sessionUpdate:'compaction_update',compactionId,status,summary}`（`controller-api/acp-session-manager.ts:1364-1412`）；notice content `{severity,title,description}`（:1414-1436）。 |
| F7 | `models/session-plan.ts`：`{sessionId, planId}` unique、`entries[{content,priority,status}]`、`content/path`；plans 读取排序 `{updatedAt:-1, planId:1}`（`resolvers/session.ts:175-177`）。 |
| F8 | #722 `services/git-changes-service.ts`：`status(sessionId,userId)`（:240-245）失败回 `emptyStatus()` 不抛（仅归属缺失抛）；`SessionGitStatusView`（:62-78）含 `currentBranch/baseBranch/ahead/behind/staged/unstaged/untracked/totalCount` + `GitFileEntryView`（:53-60，`additions/deletions` 可空）；`generateCommitMessage`（:729-878）内联 Key 铸造/吊销 + 模型回退链，可抽共享客户端（D4）。 |
| F9 | `contracts/agent-session-websocket.md`：§2.4 `acp:start` 载荷无 `context`（:118-176）；§2.5 `acp:start:result` 无 `contextDelivery`（:193-236）；§2.47 `acp:rebuild` 已有 `context?: {systemPrompt?, prependBlocks?}` 形状（:1522-1540）可对齐；`acp:fork` 与 start 同构但默认不透传 systemPrompt（:1412-1428）。 |
| F10 | `packages/agent-controller/src/acp/bridge.ts`：`supportsSystemPrompt()`（:1070-1080，v1 `sessionCapabilities.systemPrompt` / v2 `session.systemPrompt`）；`resolveSystemPrompt()`（:1083-1098，未声明即丢弃）；`start()`（:396-430）initialize → `session/new` → providers → initial mode/model → emit initialized → flush；`sendInput`（:846-854）基于 `lastRunState`/`inputQueue`；`flushInputQueue`（:1300-1304）；`AcpInitializedPayload`（:112-136）。 |
| F11 | `packages/agent-controller/src/socketio-client.ts`：`AcpStartPayload`（:200-230）无 `context`；`buildAcpInitResult`（:84-107）逐字段拼装；`runAcpBridgeStart`（:954-1183）统一 start/fork/rebuild，`onInitialized` 发 `acp:start:result`（:1107-1121）；`acp:fork` handler 不透传 systemPrompt（:1193-1199）。 |
| F12 | `servers/controller-api/src/services/acp-session-manager.ts` `startSession`（:345-430）：**自生成 requestId**（:369），`acp:start` 载荷（:374-400）无 context，`registerPendingRequest` 等 30s（:403），成功 `completeSessionStart`（:437-537）、失败置 ended（:411-417）、异常 `cleanupFailedSession`（:540-556）；**当前无 Redis 结果键**。`session-command.ts` `acp:start` 分支（:203-205）与 `handleAcpStart`（:383+）按白名单透传。 |
| F13 | 输入消息链路：agent-api `addMessage`（:1968-2038）已落库并 publish `session:message`；controller-api `session-command.ts` 只 `handleInputMessage` → `forwardToController`（:373-381，注释「DB already saved by agent-api」），不重复落库。→ 降级首条消息若走 `addMessage` 会被二次转发（D8）。 |
| F14 | GraphQL：`contracts/agent-session.graphql` `type Session` :611 / `forkedFromSessionId` :627 / `type Mutation` :1135；手写 `schemas/session.ts` `type Session` :302 / `extend type Mutation` :920；`resolvers/session.ts` `forkSession` :648、`SESSION_WRITE_ERROR_WHITELIST` :37、`mapCheckpointError` :44；双写守卫 `schemas/session.test.ts`。 |
| F15 | 前端：`SessionHeader.tsx` `showFork` :136、桌面 fork 按钮 :699-716、溢出 `overflow-fork` :421-433、徽章 `session-forked-from` :290-300；`SessionView.tsx` fork 来源查询 :594-602、`handleForkSession` :1745-1770、header 挂载 :1858-1866；`GET_SESSION` :150；`FORK_SESSION` :162；`NewSessionDialog.tsx` `acpServers` 过滤 :208、`options` :255、`systemPrompt` 能力门控 :270+；`MessageItem.tsx` metadata parts :42-53；`MessageList.tsx` 分组渲染 :500-600；`SessionPage.tsx` `onForked` :90。 |
| F16 | 测试基建：`tests/api/src/agent-api/session-experience-support.ts`（`FakeController` :109-148、`createPendingSession` :174-205、`createStartedSession` :207+、`waitForEvent`）；`session-fork-title-system-prompt.test.ts` 为交接用例同族模板；`session-git-changes.test.ts` 为 fake `git:status` + 模型网关样板（`MODEL_BASE` / `billingapikeys` 断言 :810-841）；`tests/e2e` 的 `isolated` project 与 `SERIAL_SPECS` 规则。 |
| F17 | `servers/agent-api/src/migrations/` 现最大编号 **036**（`036-session-checkpoints.ts`）；`index.ts` 手工 import + `runMigrations([...])`（:66/:212）；迁移纪律 `logger.child({component:'migration/<n>-<name>'})` + `ensureIndex`。 |
| F18 | `services/llm-api.ts` `chatCompletion` 已存在（:103-121，agent-api 首个补全调用）；`config.cloudHostModelBaseUrl`（`config/index.ts:68`）；`billing-client` `createSessionApiKey`（:405-423）/`revokeApiKeyById`（:441-446）/`InsufficientBalanceError`（:153-160）。 |
| F19 | `session-queue.ts`：`QUEUE_MAX_PENDING=20`（:25）、`enqueue`（:167+）、`SESSION_QUEUE_CHANNEL`；dispatcher `addMessage`（:112）派发后删除；队列模型无 metadata 字段（降级补发不保留折叠标记）。 |
| F20 | 测试编号空间：`T-HOF*`/`API-HOF*`/`E2E-HOF*` 全仓检索无冲突；tests/api 惯例 `it('API-XXn: …')` + 计划文档镜像编号；E2E `isolated`/`serial` 划分与 `@smoke` 不扩充口径。 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 血缘独立建模 `handedOffFromSessionId` + 迁移 037（稀疏部分索引，`session_handoff_source`） | 提案 §4.1/D1；F1/F17 |
| D2 | 交接包五节标题与顺序冻结为：`## 1. 交接说明与任务目标` / `## 2. 当前执行计划` / `## 3. 历史对话摘要` / `## 4. 最近关键对话` / `## 5. Git 状态与变更摘要`；节内 Markdown 子结构由 `session-handoff-context.ts` 单点定义（测试逐字断言标题，避免文案漂移） | 提案 §5.1；可测性 |
| D3 | 裁剪顺序严格按提案 §5.1：⑤ 文件清单 50→20→整节移除 → ③ 摘要保留尾部 60%（头标「…前文已省略」）→ ④ 从最旧轮次整轮移除（保底最近 1 轮）→ ② 计划前 10 条 + 「其余 N 条已省略」→ ① `customNote` 硬截断（标题行永不裁）；每步重测；包尾写「（内容已按长度裁剪）」并记 `truncated/sectionFlags` | 提案 §5.1/D3；F5 |
| D4 | 摘要生成抽 `model-summary-client.ts` 共享客户端：#722 `generateCommitMessage` 改为调用同一实现（行为零变化），P1-6 复用；模型回退链 = `HANDOFF_SUMMARY_MODEL` → `session.currentModelId` → `availableModels[0].id` → 降级；`BillingApiKey` 按次铸造 + `finally revokeApiKeyById`；402/`InsufficientBalanceError` 由调用方静默降级（不阻断交接） | 提案 §5.1/§6.2；F8/F18；评审闭环 |
| D5 | 守卫顺序：归属（`actorFilter`）→ 只读六场景（`WORKGROUP_MEMBER_FAILED` 不放行）→ 源就绪（`status ∉ {creating,connecting}`、`worktreePath ?? cwd` 非空、非 workflow/workgroup 会话）→ 目标 Harness 可用（控制器 `available`；云会话 `CloudHost.RUNNING ∧ harnessTypes`）→ 入参边界；`recentTurnsCount` / `customNote` 越界抛 `BAD_USER_INPUT`，**非法 `targetAcpServerType` 由 GraphQL 枚举校验层拒绝（`GRAPHQL_VALIDATION_FAILED`，不进 resolver）**；其余错误码逐字按提案 §3.4 | 提案 §5.3；F4 |
| D6 | **工作区形态保真（修正提案 D15 表述）**：`existingWorktreePath` 仅源 `worktreePath` 非空时传；**新会话 `worktreeBranch=null`（不继承）**——`create()` 对 `existingWorktreePath` 明确不写该字段（F2 注释），沿用即可保证删除接力会话不触发 `git:worktree:remove` 误删源共享 Worktree；非 Worktree 源扩展 `createHandoff` 内部 `cwd` 覆盖（仅 `existingWorktreePath`/`enableWorktree` 均空时生效），**严禁把 `cwd` 填进 `existingWorktreePath`**。提案 D15 的「并继承 worktreeBranch」按代码事实修正（领域模型同步回写） | F2/F3；提案 D15；common-rules「代码 > 契约 > 领域模型」 |
| D7 | Mode/Model 缺省：显式 `targetModeId/targetModelId` 优先；否则仅 `targetAcpServerType === source.acpServerType` 时继承 `currentModeId/currentModelId`，跨 Harness 缺省 null | 提案 D14；F2 |
| D8 | 注入形态（**两段时序，评审阻塞项 2**）：**(a)** `initConnection()`/`initialize` 完成后、`adapter.newSession()` 调用前判定 `supportsSystemPrompt()`；命中 → `resolveSystemPrompt()` 把 handoffPack 作为 append text 随**本次** `newSession()` 入参注入（不透传源 systemPrompt），`contextDelivery='system_prompt'`；**(b)** `newSession()` + `applyProvidersSync()` + `applyInitialModeModel()` 完成后、`emit('acp:initialized')` 前；未命中 → 把交接包写入 `inputQueue`（重试 1 次，成功 `first_message`、异常 `failed`），`emit` 后 `flushInputQueue()` 发首条消息。**首条消息的 `AcpMessage` 持久化由 agent-api 收到回执后执行**（`appendHandoffContextMessage` 预生成 ObjectId、不 publish `session:message`，避免 controller-api 二次转发，F13）；`failed`/`null` → `SessionQueuedPrompt` 补发（补发条目按普通文本渲染，折叠标记降级，属可接受降级） | 提案 §5.2/D13；F10/F11/F13 |
| D9 | **`contextDelivery` 回执中转与二分支判定**：controller-api 在 `acp:start` 成功/失败/异常三路径写 Redis `acp:start:{requestId}`（EX 60，JSON `{requestId,sessionId,success,contextDelivery,error}`）；agent-api 轮询该键 **35×1s**（略大于 controller-api 30s `registerPendingRequest`，覆盖慢启动/写键边界）。判定分支唯一口径：**① 结果键未出现（35s 超时）→ `HANDOFF_TARGET_UNAVAILABLE` + 原子清理；② 结果键存在且 `success:false` → `HANDOFF_TARGET_UNAVAILABLE` + 原子清理；③ 结果键存在且 `success:true`，`contextDelivery` 为 `null`/`'failed'`（旧 agent-gear 未回传）→ 按 `failed` 走 `SessionQueuedPrompt` 队列补发**。requestId 由 agent-api 在 `createHandoff` 生成并随 `session:command.acp:start` 下发（controller-api 缺省仍自生成，create 链路零变化） | 提案 §5.2「回执闭环」；F12；不新增 WS 事件/pub/sub 信封；评审阻塞项 1 |
| D10 | 失败清理与错误码：`acp:start` 结果键缺失/`success:false` → `HANDOFF_TARGET_UNAVAILABLE`；结果键 `success:true` 且 `contextDelivery=failed/null` 且入队失败 → `HANDOFF_CONTEXT_DELIVERY_FAILED`；清理 = 吊销 MCP endpoint + 删除 Session/AcpMessage/SessionPlan/SessionQueuedPrompt（复用 `delete` 但 `skipAckWait`，`worktreeBranch=null` 故不触发 worktree 清理）+ 通知 removed；源会话零写入 | 提案 §5.4/§3.4；F2/F3 |
| D11 | 前端入口与徽章：桌面 `session-handoff` + 溢出 `overflow-handoff` 与分叉并列；`showHandoff = Boolean(onHandoff)`，`SessionView` 在 `readOnly || isWorkflowNodeSession || workgroupInstanceId` 时不传 `onHandoff`；徽章 `session-handed-off-from` 与 `session-forked-from` 同构；降级首条消息在 `MessageItem` 按 `metadata.handoffContext` 渲染 `HandoffContextCard`（默认折叠） | 提案 §5.5/D8；F15 |
| D12 | 前端缺省与校验：目标列表仅 `available:true`，默认第一个非源 Harness（否则源）；策略默认 `HYBRID`；`recentTurnsCount` 默认 6（UI 仅暴露策略，不单独暴露轮次数，服务端默认）；`includeGitDiff` 默认开；`customNote` ≤2,000 实时计数；提交防重；错误文案常量表 | 提案 §5.5；ui-ux-standards |
| D13 | 交接留痕：新会话插入系统 `notice`（`direction:'output'`、`type:'notice'`、content `{severity:'info',title:'接力自 <源标题>',description:'策略 … · 注入形态 …'}`），复用既有 `notice` 渲染；标题「接力自 <源标题>」截断 ≤200 | 提案 §5.2/D9；F6 |
| D14 | 契约落点仅两文件 + 双写守卫；`agent-session.openapi.yaml`/`mcp-forward-redis.md` 零变更；不新增 WS 事件/SSE 事件；`acp:start:{requestId}` 为既有结果键模式的内部键（文档记录，不新增频道） | 提案 §3；D9 |
| D15 | 测试命名空间 HOF；API 集成用例编号 `API-HOF1~28`（独立 spec），E2E ≤2 条；fake controller 必须带延迟/不应答变体（覆盖超时/竞态） | frontend-testing-architecture / tests 规范；F20 |
| D16 | 日志与安全：`handoff.created` 一次一条；交接包内容/`customNote`/Key/token 零日志；摘要调用不出模型网关边界；源会话零写入；`BillingApiKey` 即用即销 | 提案 §7.2/§7.3；`contracts/observability.md` |

### 8.3 PR #737 复审结论承接

PR #737 复审结论 **Approved**（2026-12-09T04:14:48Z，审核人 Deliay），上一轮 6 项评审意见已在 commit `584e9a7b` 全部闭环：

1. `acp:start` 载荷透传 `context.handoffPack`，由 bridge 在 `initialize` 后按 `supportsSystemPrompt()` 裁决注入形态并回执 `contextDelivery`；`success:true` 且 `contextDelivery` 为 `failed`/`null` 经 `idling` 边沿入待发队列补发，**结果键缺失/`success:false` 走启动失败清理**（→ D8/D9/T-HOFB1/T-HOFS3）；
2. 第 5 节 Git 摘要逐字复用 #722（PR #735）`git:status` 增强回执，零冲突扩展（→ D3/T-HOFX4）；
3. 工作区形态保真：仅 `source.worktreePath` 非空时传 `existingWorktreePath`，非 Worktree 源仅传 `cwd`（→ D6/T-HOFS2；本计划进一步按代码事实裁决**不继承 `worktreeBranch`**）；
4. 第 3/4 节消息读取统一过滤 `reverted:{$ne:true}`（→ D3/T-HOFX2）；
5. Mode/Model 仅同 Harness 缺省继承、跨 Harness 缺省 `null`（→ D7/T-HOFS2）；
6. 补齐模型选型回退链、`BillingApiKey` 按次铸造 + `finally` `revokeApiKeyById` 及 402 静默降级（→ D4/T-HOFX3）。

本计划无需打回上游；提案直接作为 `contracts/` 更新与任务拆解的唯一输入口径。上述 6 项即本计划 §8.2/§5 的对应落点，**无新增整改项**。

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir packages/agent-controller test -- --run src/acp/bridge.test.ts
pnpm --dir packages/agent-controller test -- --run src/socketio-client.test.ts
pnpm --dir servers/controller-api test -- --run src/services/session-command.test.ts
pnpm --dir servers/controller-api test -- --run src/services/acp-session-manager.test.ts
pnpm --dir servers/agent-api test -- --run src/services/session-handoff-context.test.ts
pnpm --dir servers/agent-api test -- --run src/services/model-summary-client.test.ts
pnpm --dir servers/agent-api test -- --run src/services/session-handoff.test.ts
pnpm --dir servers/agent-api test -- --run src/migrations/037-session-handoff.test.ts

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
pnpm --dir tests/api test -- run src/agent-api/session-handoff.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
pnpm --dir tests/e2e run test:isolated
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 交接新会话误删共享 Worktree（复制 `worktreeBranch` 后 `delete()` 触发 `git:worktree:remove`） | **D6 明确不继承 `worktreeBranch`**；T-HOFS2/S4 + API-HOF11 断言；删除清理链路回归 |
| R2 | 交接包静默丢包（bridge 未声明能力时 `systemPrompt` 被丢弃且无回执） | D8/D9：bridge 裁决 + `contextDelivery` 回执 + 结果键中转；`success:true` 且 `failed/null` 走队列兜底；**结果键缺失/`success:false` → 失败清理**；T-HOFB1/T-HOFS3/API-HOF14/16 |
| R3 | 降级首条消息双发（agent-api `addMessage` 又被 controller-api 转发） | D8：`appendHandoffContextMessage` 只落库不 publish；T-HOFS3/API-HOF13 |
| R4 | `acp:start` 回执竞态/超时（fake 秒回掩盖、真实慢启动） | fake 延迟/不应答变体（D15）；35×1s 轮询 + 超时清理；API-HOF16 |
| R5 | 源会话被意外写入/状态被改 | 编排只读；T-HOFS4 逐字段断言源会话不变；API-HOF24 |
| R6 | 24,000 预算失控/无界扫描历史 | 有界读取（计划 2 / 最近 N / 单条 Compaction / 单次 Git）；纯函数裁剪顺序测试；T-HOFX3/API-HOF6 |
| R7 | 摘要调用泄漏 24h `BillingApiKey` | `finally revoke`（D4）；T-HOFX3/API-HOF7 成功/失败/超时三态断言 |
| R8 | 异构 Mode/Model 透传导致目标初始化失败 | D7 同 Harness 门控；T-HOFS2/API-HOF9 |
| R9 | 失败留下半初始化会话 | D10 原子清理 + `removed`；T-HOFS3/API-HOF15/16/17 |
| R10 | 前端横向溢出（长交接包/长备注/长 Harness 名） | `min-w-0` + `break-words` + `text-xs` 底线；T-HOFWB1 `expectNoHorizontalOverflow` |
| R11 | `create()`/`generateCommitMessage` 重构回归 | 抽取后既有断言全绿（TDD §4.1）；API-GDC11/`session.test.ts` 回归行 |
| R12 | 旧版本组合下交接内容丢失 | 发布顺序（§7.1）+ 交叉兼容（§7.2）：旧 controller-api 不写结果键 → `HANDOFF_TARGET_UNAVAILABLE` 失败清理（不支持该降级组合，发布顺序保证不回退到旧 controller-api）；旧 agent-gear 仅缺 `contextDelivery` → `success:true` + null → 队列兜底，交接包不丢 |

回滚：版本回退与交叉兼容见 §7.2；零数据回滚负担（§6）。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 两文件落地：`Session.handedOffFromSessionId` / `HandoffContextStrategy` / `HandoffSessionInput` / `handoffSession`、WS `context.handoffPack` + `contextDelivery`；双写守卫 T-HOFC1 先红后绿；PR #737 6 项闭环已在 §8.3 逐项承接）。
- [ ] 功能点 1/2（入口 + 弹窗）验收：与分叉并列、只读/编排会话隐藏、目标仅可用项、策略三档、Git 开关、备注计数、Mode/Model 缺省口径、提交防重、成功跳转。
- [ ] 功能点 3（交接包）验收：五节齐全、Compaction 复用 + 增量摘要降级、最近 N 轮过滤超大工具输出、`reverted` 不入包、24,000 预算确定性裁剪、非 Git 省略第 5 节。
- [ ] 功能点 4（同工作区 + 血缘）验收：同工作区形态保真（Worktree/非 Worktree 各自正确、`worktreeBranch=null`）、标题「接力自 …」、`handedOffFromSessionId` 落库、源会话零写入、失败无残留。
- [ ] 功能点 5（徽章回跳）验收：新会话顶部徽章可见可点、源不可读降级、多级接力逐级回跳。
- [ ] 功能点 6（能力差异降级）验收：bridge 能力命中注入 / 未命中首条消息（折叠卡片）/ 失败队列补发 / 入队失败清理；用户全程无感。
- [ ] 安全约束逐条过：归属 `Session not found`、只读六场景逐字、目标不可用（含云 `harnessTypes`）拦截、入参边界、`BillingApiKey` 即用即销、交接包内容零日志、MCP token 重签发。
- [ ] TDD 全链路覆盖（§5 矩阵：契约/装配/编排/bridge/controller/GraphQL/前端均有红-绿记录）；API 测试通过（API-HOF1~28，细则见 api-spec）；E2E 通过（E2E-HOF1/2）；既有套件全绿为零回归证明。
- [ ] 迁移 037 就绪（索引 + 幂等 + 无回填），线上 `autoindex=false` 已验证。
- [ ] 领域模型同步完成（§4.2 按代码事实回写 4 文件，含 D6 修正）；`contracts/` 与 `docs/knowledges/domain/` 同 PR 更新。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/环境变量核对）；全量单测 + build + graphql:check + 前端 lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261209-feat-portable-handoff.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 D1-D15、非功能 §7、模块落位 §8、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261209-portable-handoff.md]]（功能点 1~6、异常与边界 §3.5、验收标准）
- 独立测试 spec：[[20261209-feat-portable-handoff-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#726](https://github.com/Deliay/z-agent-gear/issues/726)（父方案 [#718](https://github.com/Deliay/z-agent-gear/issues/718)、参考调研 [#616](https://github.com/Deliay/z-agent-gear/issues/616)）；主 PR：[Deliay/z-agent-gear#737](https://github.com/Deliay/z-agent-gear/pull/737)（`feature/20261209-portable-handoff` → `main`）
- 关联 Contract：`contracts/agent-session.graphql`（修改）、`contracts/agent-session-websocket.md`（修改）
- 复用基线：#683（fork/systemPrompt/Compaction）、#720（待发队列）、#721（`checkpoint-context` 原语）、#722 / PR #735（`git:status` 增强回执、`sessionGitStatus`、模型网关客户端口径）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/{00-上下文概览,01-聚合与实体}.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261205-feat-acp-session-experience.md`（fork/systemPrompt）、`20261207-feat-prompt-queue-steering.md`（待发队列）、`20261208-feat-git-checkpoint-revert.md`（装配原语）、`20261209-feat-git-changes-delivery.md`（Git 摘要与共享模型客户端）
