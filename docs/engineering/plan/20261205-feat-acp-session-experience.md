---
description: ACP 能力演进 Phase 2（#683）会话体验增强实现计划：多计划独立 SessionPlan 存储（刷新直读零历史依赖）+ compaction/notice 归一持久化与专属卡片 + session/fork 会话编排 + session/set_title 双向同步 + systemPrompt 门控透传 + speed 配置分类 + 能力矩阵 21→23；含 F1~F17 代码事实核对、D1~D18 计划期裁决、T-SXP*/API-SXP*/E2E-SXP* 测试矩阵与上线单
type: Permanent
---

# ACP 会话体验增强（Phase 2）实现计划

**功能名称**: 会话体验增强（多计划、上下文压缩、通知、Fork 与标题/系统提示词）
**关联提案**: [[../proposals/20261205-feat-acp-session-experience.md]]
**关联 PRD**: [[../../product/draft/20261205-acp-session-experience.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-05
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261205-acp-session-experience`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`、`30-控制器/00-上下文概览.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`（提案节点已按「Issue #683 目标口径」同步；本计划 §4.2 列实现期以代码为准的回写清单，`00-领域模型库-索引.md` 无文档增删不改）

> 本计划是 [[../proposals/20261205-feat-acp-session-experience.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，在四层全栈（`agent-controller` → `controller-api` → `agent-api` → `agent-web`）落地上述七项 ACP 会话体验能力 + 跨功能能力门控：

1. **计划状态独立存储**：v1 单计划与 v2 多计划折算为同一「按 `planId` 维护的计划集合」，以独立 `SessionPlan` 聚合持久化（`{sessionId, planId}` 唯一）；会话页刷新经 `Session.plans` 直读展示，**不依赖历史会话数据加载**；历史 `plan` 消息零迁移零处理。
2. **系统事件链路**：`compaction_*` / `notice` 从 `IGNORED_PHASE2_UPDATES` 静默丢弃升级为「解析 → 持久化 → 广播 → 专属卡片呈现」，不落入原始 JSON、不污染助手消息。
3. **Fork 与标题双向同步**：`session/fork` 复用会话启动编排生成独立可续聊新会话（记录 `forkedFromSessionId`，失败删档无残留）；平台改名经 `session/set_title` best-effort 回写，失败不阻断、仅告警。
4. **systemPrompt 与 speed 分类**：创建会话全链路可选 `systemPrompt`（能力门控透传，服务层供工作流/工作组复用）；`speed` 分类配置项语义化分组呈现。
5. **能力门控 21→23**：`session.fork` 平台支持 `none`→`supported`，新增 `session.setTitle` / `session.systemPrompt`；严格按 `initialize` 能力快照门控，ACP v1 与不支持的 Agent 零报错零回归。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- **游标分叉**（`ForkSessionRequest.cursorId` 按历史位置分叉）——仅整会话分叉。
- **`systemPrompt` 的 `override` 模式**——本期仅 `append`。
- 原生 Subagent 树（`subagent_update`）、只读 Terminal 流（`terminal_*`）、`session_message*`、`prompt_suggestions_update`、`cursor_update`、`usage_update` 等其余 Phase 2 变体——维持静默容忍（`IGNORED_PHASE2_UPDATES` 收缩后仍保留）。
- 计划历史版本/审计回看、通知免打扰设置、`usage_update` 用量卡片。
- 工作流节点 / 工作组角色对 `systemPrompt` 的具体注入策略（本期仅打通字段与服务层入口）。
- `acpmessages` 历史 `type='plan'` 文档的迁移/回填/渲染（历史数据不用处理）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>WS/GraphQL/OpenAPI/observability 契约增量<br/>双写守卫先红] --> P1[Phase 1 agent-controller 协议面<br/>capabilities 21→23 + 变体归一上行<br/>+ fork/setTitle RPC + systemPrompt 透传<br/>+ fake-agent 扩展 T-SXPCAP*/ADP* 先红]
    P1 --> P2[Phase 2 controller-api 归一持久化<br/>SessionPlan 存储 + compaction/notice 落库<br/>+ acp:fork / acp:set-title 编排<br/>T-SXPPLN*/CMP*/NOT*/SM* 先红]
    P2 --> P3[Phase 3 agent-api 会话面<br/>forkSession / updateSessionTitle / systemPrompt<br/>+ Session.plans 读模型 + SSE plan 事件<br/>+ check-run 消费源迁移 T-SXPSESS*/CK* 先红]
    P3 --> P4[Phase 4 agent-web 呈现<br/>多计划卡片/压缩/通知卡片/Fork 入口/改名<br/>/systemPrompt 输入/speed 分组 T-SXPW* 先红]
    P4 --> P5[Phase 5 QA 收口<br/>tests/api API-SXP* + tests/e2e E2E-SXP* + 全量回归]
    P5 --> P6[Phase 6 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；agent-controller 协议面（Phase 1）与 controller-api 归一持久化（Phase 2）联调依赖双方就绪（wire 载荷由契约冻结，可并行开发）；agent-api（Phase 3）依赖 Phase 2 的 `session:plan` 通道与 `acp:fork`/`acp:set-title` 命令口径；前端（Phase 4）硬依赖 Phase 3 的 GraphQL 字段（L1 Codegen 红线）。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：agent-gear → controller-api + agent-api（同批连续）→ agent-web；无灰度开关，新能力均为增量呈现。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/{acp,socketio-client.ts}`、`servers/controller-api/src/{services,models}`、`servers/agent-api/src/{services,models,graphql}`、`apps/agent-web/src/{components/session,hooks,pages,graphql}` 与 `docs/knowledges/domain/`，随 `feature/20261205-acp-session-experience` 同 PR（主 PR 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session-websocket.md` | 修改 | ① §2.7（:324-355）`acp:message`（Controller→Server）口径改写：`plan` 仅历史文档兼容保留、**计划不入消息流**；`plan_update`/`plan_removed` 归一为 `SessionPlan` 状态（`session:plan` 通道）；`compaction_update`/`compaction_summary_chunk`/`notice` 解析持久化；:348 前向容忍清单收缩（移除上述五项，保留 `subagent_update`/`terminal_*`/`session_message*`/`usage_update`/`cursor_update` 等）；② 新增章节 `acp:fork`（Server→Controller，`AcpStartPayload` 同构 + `sourceSessionId` + `forkFromExternalSessionId`）/`acp:fork:result`（与 `acp:start:result` 同形状，`success=false` 附 `error`）、`acp:set-title`（`{sessionId,title}`）/`acp:set-title:result`（`{sessionId,success,title?,error?}`）；③ `session:command` 增 `acp:fork`/`acp:set-title` 命令类型，新增 Redis 通道 `session:plan`（`plan:upsert`/`plan:remove`）；④ :226 configOptions `category` 口径补 `speed`（`mode/model/model_config/speed/thought_level/其他`）；⑤ :208-209 `AgentCapabilitySnapshot`「21 项」→「23 项」+ `session.setTitle`/`session.systemPrompt` 说明；⑥ §2.7.1 标题链路补 `set_title` 回执归一化收敛与防环口径 | 提案 §3.1/§3.2 |
| `contracts/agent-session.graphql` | 修改 | ① `AcpMessageType`（:37-45）增 `COMPACTION`/`NOTICE`（`PLAN` 注明仅历史文档兼容保留）；② 新增 `enum SessionPlanType { ITEMS MARKDOWN UNKNOWN }`、`type SessionPlanEntry`、`type SessionPlan`（提案 §3.3 逐字）；③ `Session`（:438-488）增 `plans: [SessionPlan!]!` / `forkedFromSessionId: ID` / `systemPrompt: String`；④ `CreateSessionInput`（:594-617）增 `systemPrompt: String`；⑤ 新增 `input ForkSessionInput`/`type ForkSessionPayload`、`input UpdateSessionTitleInput`/`type UpdateSessionTitlePayload`（`syncedToAgent: Boolean!`）；⑥ `Mutation`（:660-716）增 `forkSession`/`updateSessionTitle`；⑦ :464 能力清单注释「21 项」→「23 项」 | 提案 §3.3 |
| `contracts/agent-session.openapi.yaml` | 修改 | ① SSE 事件新增 `plan:changed {sessionId, plan: SessionPlan}` / `plan:removed {sessionId, planId}`（幂等）；② `message` 事件载荷扩展（type 含 `compaction`/`notice`，**计划不走消息流**）；③ `history`（:20）口径补注「历史 `type='plan'` 文档不解析不渲染，计划经 `Session.plans` 刷新直读」；④ `AcpMessage` schema（:205）type 枚举 + `compaction`/`notice` | 提案 §3.4 |
| `contracts/observability.md` | 修改 | §6 脱敏名单（:133-148）补 `systemPrompt`/`*.systemPrompt`（内容禁入日志明文，仅记 `systemPromptLength`）——**先契约后实现**（common-rules：观测契约是唯一裁决面） | 提案 §3.6/§7.2、D15 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**）：`AcpMessageType` 新枚举、`SessionPlanType`/`SessionPlan`、`Session.plans/forkedFromSessionId/systemPrompt`、`forkSession`/`updateSessionTitle` 双向同现（仿既有 `ModelAccessMode` 守卫 :54-80） | F13 |

### 3.2 backend

#### agent-api（会话面：Fork / 标题 / systemPrompt / plans 读模型 / SSE / 消费源迁移）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/session-plan.ts` | 新增 | `sessionplans` 只读镜像（`sessionId`/`planId`/`planType`/`entries`/`content`/`path`/`raw`/时间戳），索引 `{sessionId:1, planId:1}` unique（写方唯一 controller-api，agent-api 仅 `Session.plans` 投影与级联删除） | 提案 §4.1/D10 |
| `servers/agent-api/src/models/session.ts` | 修改 | `sessionSchema` 增 `forkedFromSessionId: { type: ObjectId, ref: 'Session', default: null }`（稀疏索引用 `partialFilterExpression`，D16）与 `systemPrompt: { type: String, default: null }`（≤32,000 快照） | 提案 §4.1 |
| `servers/agent-api/src/models/acp-message.ts` | 修改 | `type` 枚举（:6）增 `'compaction'`/`'notice'`（`'plan'` 保留仅历史文档）；索引不变 | 提案 §4.1 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `create`（:477-921）内联入参类型（:477-512）增 `systemPrompt?`：trim 空串视为未填、≤32,000 校验，`Session.create`（:812）落快照，`acp:start` 装配（:905-918）透传；② 新增 `fork(sourceSessionId, userId)`：归属/可写校验（`actorFilter`+双作用域）→ `session.fork` 能力门控（`FORK_UNSUPPORTED`）→ 源 `externalSessionId` 可用（`FORK_SOURCE_UNAVAILABLE`）→ 新 `Session` 建档（`creating`、`forkedFromSessionId`、标题「分叉自 \<源标题\>」、继承 cwd/worktree/`controllerWorkspaceId`/MCP 装配/`modeId`/`modelId`）→ `publish('session:command', {type:'acp:fork', 新 sessionId + sourceSessionId + acp:start 同构载荷})`；③ 新增 `updateSessionTitle(sessionId, userId, title)`：trim 校验 1..200（文案逐字 `title must be 1-200 characters`）→ 写库即时生效 → `session.setTitle` 能力支持时 best-effort 下发 `session:command acp:set-title`（`syncedToAgent` 记录是否下发）；④ `delete` 级联（:1480-1483）增 `SessionPlan.deleteMany({sessionId})`；⑤ `mapSession`（:1756-1803）透出 `forkedFromSessionId`/`systemPrompt` | 提案 §3.3/§3.6/F8 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | `Session` type（:210-258）增 `plans`/`forkedFromSessionId`/`systemPrompt`；`CreateSessionInput`（:442-460）增 `systemPrompt`；新增 `ForkSessionInput`/`ForkSessionPayload`/`UpdateSessionTitleInput`/`UpdateSessionTitlePayload`；`Mutation`（:485-523）增 `forkSession`/`updateSessionTitle` | 提案 §3.3 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | `Session.plans` async 字段 resolver（**必须落 `sessionResolvers.Session` 内**，仿 `readOnlyReason` :140-150，规避 `resolvers/index.ts` 登记陷阱；批量 `$in` 查询收敛 N+1 仿 `availableModels` :152-171）；`createSession`（:336-379）映射 `systemPrompt`；新增 `forkSession`/`updateSessionTitle` resolvers（调 session service） | D9/F13 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | 订阅新 Redis 通道 `session:plan`，按连接过滤扇出 SSE `plan:changed`/`plan:removed`（仿 `broadcastTitleChanged` :318-325 与 message 订阅 :118-133）；`history` 事件（:92/:106）对历史 `type='plan'` 文档不解析（前端不渲染，服务端不动存量数据） | 提案 §3.4/F14 |
| `servers/agent-api/src/services/workflow/pr-check-run-subscriber.ts` + `pr-check-run-sync.ts` | 修改 | **消费源迁移**（D2）：订阅 `session:plan`（`plan:upsert` → `SessionPlan.entries` 投影为 TodoEntry，`plan:remove` → 空计划收敛），复用 `parseTodoEntries` 白名单/截断口径（`TODO_MAX_ENTRIES=100`/`TODO_MAX_CONTENT_LENGTH=500`）；`session:message` 的 `type==='plan'` 分支（subscriber :65-67）退役（历史 plan 消息不再产生，迁移完成前旧会话无计划输入属预期） | 提案 §3.1/§5.1/F5 |
| `servers/agent-api/src/config/index.ts` | 不改（仅确认） | 无新增环境变量（§7.4） | D18 |

#### controller-api（归一持久化 + Fork/标题编排）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/models/session-plan.ts` | 新增 | `SessionPlan` **写模型**（字段同提案 §4.1 表）；唯一索引 `{sessionId:1, planId:1}`（unique）；时间戳供 `updatedAt` 排序 | 提案 §4.1 |
| `servers/controller-api/src/models/acp-message.ts` | 修改 | `type` 枚举（:6）增 `'compaction'`/`'notice'` | 提案 §4.1 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | ① `processControllerMessage`（:420-551）新增归一分支（D12/D13/D14）：`plan`（v1→`planId='default'`）/`plan_update`/`plan_removed` → `SessionPlan` upsert/删除（**不写 AcpMessage**）+ `publish('session:plan', plan:upsert/plan:remove)`；`compaction_update`/`compaction_summary_chunk` → 稳定键 `messageId='compaction:'+compactionId` upsert（patch 三态合并、chunk 按序追加、`summary` 20 blocks/16 KiB 截断保尾部、`error` 2,000 截断）+ `publishMessage`；`notice` → `AcpMessage.create` 追加（`metadata.severity`，title 200/description 2,000 截断）+ `publishMessage`；② 新增 `forkSession` 编排（仿 `startSession` :199-348）：解析源 `externalSessionId`（Redis `session:{id}:acpSessionId` → Mongo 回落）→ `emit('acp:fork', withTraceMeta(acp:start 同构 + forkFromExternalSessionId))` → `registerPendingRequest` 30s → 成功写库收敛（复用 :272-292 字段集）+ `publishStatus('idling')`，失败走 `cleanupFailedSession`（:350-363）；③ 新增 `set-title` 编排：`emit('acp:set-title', {sessionId, title})` + result 收敛——`title` 归一化值 ≠ 当前值才写库 + `publishStatus({title})`（复用 :472/:1408 链路，防环幂等），失败 `warn`+`err` 不阻断；④ `cleanupFailedSession` 增 `SessionPlan.deleteMany({sessionId})`；⑤ :32/:165「21 项」注释 → 23 | 提案 §3.2/§5.4/§5.5/F9 |
| `servers/controller-api/src/services/session-command.ts` | 修改 | `SessionCommandPayload`（:25-73）增 `sourceSessionId`/`title`；`dispatchCommand` 白名单（:163-246）增 `acp:fork`（仿 `handleAcpStart` :257-311）与 `acp:set-title`（仿 `handleAcpSetConfigOption` :505-521，日志只记 title 长度） | 提案 §3.2/F9 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | `onEvent` 注册 `acp:fork:result`/`acp:set-title:result`（仿 `acp:set-config-option:result` :535-547 → 分发 acp-session-manager 收敛） | F9 |
| `servers/controller-api/src/models/session.ts` | 不改（仅确认） | 镜像**不加** `forkedFromSessionId`/`systemPrompt`（fork 编排经命令载荷传递，镜像无此读需） | 提案 §4.1 |

#### agent-controller / agent-gear（协议适配层 + RPC + 能力矩阵）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/capabilities.ts` | 修改 | 六结构 + 宣告扩展（D11）：`CLIENT_CAPABILITIES`（:33-37）v1 宣告增 `plan: {}`、`session.notices: {}`、`session.compaction: {}`（v2 无需，F3）；`PLATFORM_SUPPORT`（:42-64）`session.fork` `'none'`→`'full'`（:48）+ 新增 `session.setTitle`/`session.systemPrompt`（`'full'`）；`FEATURE_IDS`（:67-89）追加第 22/23 位；`SOURCE_FIELD`（:92-114）增 `agentCapabilities.sessionCapabilities.setTitle/.systemPrompt`（v1）与 `capabilities.session.title/.systemPrompt`（v2）映射；`PLATFORM_LIMITATION`（:116-124）删 :117 `session.fork` 条目；`declaredMapV1`（:189 区）/`declaredMapV2`（:232 区）增两键（`isTruthyCapability` 口径）；「21 项」注释（:321/:328/:338）→ 23 | 提案 §5.7 |
| `packages/agent-controller/src/acp/adapters/types.ts` | 修改 | `AcpNewSessionParams`（:124-128）/`AcpResumeSessionParams`（:130-136）增 `systemPrompt?`；`AcpProtocolAdapter`（:160-186）增 `forkSession()`/`setSessionTitle()` | 提案 §2.3 |
| `packages/agent-controller/src/acp/adapters/v1-adapter.ts` | 修改 | `newSession`（:99-122）透传 `systemPrompt`（`{mode:'append', content:[{type:'text',text}]}`）；实现 `forkSession`（`unstable_forkSession`/`methods.session.fork`，经 `@agentclientprotocol/sdk/unstable` 入口，F3）与 `setSessionTitle`（`unstable_setSessionTitle`） | 提案 §3.1.4-3.1.6 |
| `packages/agent-controller/src/acp/adapters/v2-adapter.ts` | 修改 | `IGNORED_PHASE2_UPDATES`（:51-64）移除 `plan_update`/`plan_removed`/`compaction_update`/`compaction_summary_chunk`/`notice` 五项（保留 subagent/terminal/session_message/usage/cursor 等）；`handleSessionUpdate`（:237-341）新分支**保真透传**原始变体至 `onUpdate`（wire 不变，归一在 controller-api）；`session/new`（:343-362）增 `systemPrompt`；`forkSession`/`setSessionTitle`（`experimental/v2/unstable` 入口） | 提案 §3.1/F2/F3 |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | `start()`（:348-381）/`resume()`（:383-434）装配 `systemPrompt`（门控：协商快照无 `session.systemPrompt` 声明则不携带 + `debug` 记录，D7）；新增 `forkSession()`（替代 `session/new`，在新会话专属 bridge 上执行）与 `setSessionTitle()` RPC 封装、回执归一（长度/形状截断，不信任 Agent 返回值）；`sessionUpdate`（:1134-1184）确认五类变体走 `sendUpdate`（default 分支已覆盖） | 提案 §5.4/§5.6 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① 新增 `acp:fork` 处理器（仿 `acp:start` :841-1021：创建新会话专属 bridge → `adapter.forkSession` 替代 `session/new` → `acp:initialized` → `buildAcpInitResult`（:82-100）组包 → `socket.emit('acp:fork:result')`，失败 `success:false`+`error`）；② 新增 `acp:set-title` 处理器（仿 `acp:set-config-option` :1454：`acpBridges.get(sessionId)` → `bridge.setSessionTitle` → `acp:set-title:result {sessionId, success, title?, error?}`） | 提案 §3.2/F10 |
| `packages/agent-controller/src/acp/__fixtures__/fake-v2-agent.mjs` | 修改 | 显式实现 `plan_update`/`plan_removed`/`compaction_update`/`compaction_summary_chunk`/`notice` 字节流（含高频/未知 type 变体）与 `session/fork`/`session/set_title` 应答变体（ok / reject / timeout / 归一化 title 变体）；v1 模式补 `plan`/`compaction`/`notice` 客户端能力与变体；替代 fallthrough `result: {}`（:307-309）假绿风险 | 提案 §9/F11 |

#### 其余后端子项目（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-api` | 零改动 | `sessions` 仅只读最小镜像（`models/session.ts:1-26`，userId/tenantId/status/endedAt），无 Session GraphQL 面；本期新增字段（title 链路/forkedFromSessionId/systemPrompt/plans）均不在镜像集与鉴权面（F16） |
| `cloud-controller` | 零改动 | ACP 会话消息链路零参与（`acp` 字面零命中）；`workloadPlan` 为云工作负载编排，与会话计划无关；无新工作负载/Secret/K8s 面（F16） |

### 3.3 frontend

#### agent-web（多计划 / 压缩 / 通知 / Fork / 改名 / systemPrompt / speed）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION`（:121-224）增 `plans { planId planType entries{content priority status} content path updatedAt }`、`forkedFromSessionId`、`systemPrompt` | F12 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | `CREATE_SESSION`（:140-159）input 增 `systemPrompt`；新增 `FORK_SESSION`、`UPDATE_SESSION_TITLE`（返回 `session` + `syncedToAgent`）；`pnpm run graphql:codegen` 重生成 `src/graphql/generated/*` | F12 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | `SessionData`（:697-737）增 `plans`/`forkedFromSessionId`/`systemPrompt`；新增 Fork/UpdateTitle 视图类型 | F12 |
| `apps/agent-web/src/components/session/PlanCard.tsx` | 修改 | 输入改为 `SessionPlan[]`（一卡一计划；items 列表 / markdown 全文 / unknown 降级「未知计划」三态）；删除消息流 JSON 解析（:33-52），消除与 PlanFloatingCard 双份解析 | 提案 §5.1/F12 |
| `apps/agent-web/src/components/session/PlanFloatingCard.tsx` | 修改 | 吸顶摘要读 `SessionPlan[]`（多计划切换下拉/分页签），移除独立解析（:34-53） | 提案 §5.1 |
| `apps/agent-web/src/components/session/plan-summary.ts` | 修改 | 摘要/解析单源收口（新增 `parseSessionPlan`/多计划摘要），PlanCard/PlanFloatingCard 共用 | 重构落点 |
| `apps/agent-web/src/components/session/MessageList.tsx` | 修改 | 移除 `case 'plan'` 消息渲染（:406-412）与 `lastPlanMessages` 吸顶（:315-322/:498-501，改由 `Session.plans` 驱动的计划区渲染）；`renderGroup` 增 `case 'compaction'`（`CompactionCard`）/`case 'notice'`（`NoticeCard`） | 提案 §5.2/§5.3 |
| `apps/agent-web/src/components/session/CompactionCard.tsx` | 新增 | `in_progress` → 进行中提示卡片（随 patch 更新）；completed/failed/cancelled → 分割线式卡片定格（展开读 `summary`）；未知状态降级「未知状态」 | PRD 功能点 2 |
| `apps/agent-web/src/components/session/NoticeCard.tsx` | 新增 | severity 三态语义色（`--info`/`--warning`/`--destructive` Token，**禁止硬编码色值**）+ 未知级别降级 `info`；纯文本 + 截断呈现 | PRD 功能点 3/ui-ux-standards |
| `apps/agent-web/src/components/session/group-messages.ts` | 修改 | `MessageGroup.type`（:14-19）增 `'compaction'`/`'notice'`；分派链（:64-122）按 `content.sessionUpdate` 归入；历史 `type='plan'` 消息**不解析不渲染**（:94-95 分支退役） | 提案 §3.4/F12 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① SSE 分派（:448-632）增 `plan:changed`/`plan:removed`（仿 `title:changed` :588-596，plans 状态原位替换/收敛）；plans 初始化随 `GET_SESSION` 直读；② fork 成功跳转新会话 + toast；③ 分叉来源展示「分叉自 \<源标题\>」 | 提案 §3.4/PRD 功能点 1/4 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | ① 标题就地改名（点击编辑 + 内联校验 1..200，仿 `WorkflowTopBar.tsx` 内联重命名先例）→ `UPDATE_SESSION_TITLE`，按 `syncedToAgent`/归一化值收敛展示；② 「分叉会话」入口（overflow 菜单 :267-388 与桌面更多菜单 :524-573），`capabilities.isBlocked('session.fork')` 门控隐藏/置灰 + tooltip | PRD 功能点 4/5/F12 |
| `apps/agent-web/src/components/session/NewSessionDialog.tsx` + `src/hooks/useCreateSession.ts` + `src/pages/SessionPage.tsx` | 修改 | `onCreate` 10 参 → 11 参 + `systemPrompt`（**三处签名同步**，F12）；「系统提示词」输入项（≤32,000 计数、空串视为未填）按服务探测能力快照隐藏（双保险，D7） | PRD 功能点 6 |
| `apps/agent-web/src/components/session/ConfigOptionsPanel.tsx` + `ConfigOptionCard.tsx` | 修改 | `speed` 分类专属分组（图标 + 中文文案「速度」+ 档位切换反馈），分组标题语义化映射（仿 `STATUS_META` 单源常量）；未知类别归「其他」不变（`UNCATEGORIZED` :14）；切换失败内联提示 + 回读（既有 `config-option-error` 链路 :55-63） | PRD 功能点 7 |
| `apps/agent-web/src/constants/agentFeatures.ts` | 不改（仅确认） | `AGENT_FEATURE_ORDER = FEATURE_IDS` 自动 23 项，前端禁手抄清单 | F1 |

#### admin-web（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-web` | 零改动 | 无会话管理页面、无 Session GraphQL 操作（codegen 亦排除 `admin-*`）；能力清单/会话呈现均为 agent-web 运行面（F16） |

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| 数据迁移 | **零迁移脚本** | 见 §6：`sessionplans` 新集合唯一索引走 schema 声明（autoIndex）；`sessions.forkedFromSessionId` 稀疏索引 `partialFilterExpression`（`forkedFromStorageId` 先例）；`sessions.systemPrompt`/`acpmessages.type` 枚举放宽为纯增量，无存量回填 | §6/D16 |
| 脱敏（vendor 流程） | 修改 | `contracts/observability.md` §6 先改 → `packages/observability/src/logger.ts` `REDACT_PATHS` 增 `systemPrompt`/`*.systemPrompt` → `node scripts/sync-observability.mjs` 同步 5 运行时副本（**单源 + 副本一起提交**，禁手改副本）→ `T-OBS` 断言回填 | D15/observability 契约 |
| 结构化日志 | 修改 | `component: 'acp-fork' / 'acp-set-title' / 'session-plan'`；事件 `fork.created/started/failed`、`set-title.synced/failed`（**失败 warn+err，唯一告警面**）、`plan.upserted/removed`、`compaction.upserted`、`notice.recorded`（高频类 `debug`）；字段 `sessionId/sourceSessionId/controllerId/planId/compactionId/systemPromptLength/durationMs`；错误进 `err`；`systemPrompt` 内容永不入字段 | 提案 §7.3 |
| 环境变量 | 零新增 | 见 §7.4 | D18 |
| 部署 | 顺序发版 | agent-gear → controller-api + agent-api（同批连续）→ agent-web（§7.1）；无新服务/manifest/workload | §7.1 |

### 3.5 qa（测试）

> 命名空间 **SXP**（session experience，已检索无冲突）：`T-SXP*` 单测 / `API-SXP*` API 集成 / `E2E-SXP*` E2E。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/capabilities.test.ts` / `capabilities.providers.test.ts` | 修改/扩展 | **T-SXPCAP1~N**：`session.fork` 平台支持翻转、`session.setTitle/.systemPrompt` 声明判定（v1/v2 等价）、快照 23 项归一、`FEATURE_IDS.length` 自适应断言、「21 项」字面断言回填 23（:22/:26-27/:48） | §5 |
| `packages/agent-controller/src/acp/adapters/adapters.test.ts` | 修改/扩展 | **T-SXPADP1~N**：v1 `plan`→`planId='default'` 归一、v2 `plan_update/plan_removed/compaction_*/notice` 保真透传（不再丢弃）、`IGNORED_PHASE2_UPDATES` 收缩后残留变体仍静默、`forkSession`/`setSessionTitle` wire 形态、`systemPrompt` 透传 | §5 |
| `packages/agent-controller/src/acp/dual-stack.integration.test.ts` | 修改/扩展 | **T-SXPADPI1~N**：fake v2 字节流多计划增删改、compaction chunk 合并、notice 三态、fork/set-title 应答变体（ok/reject/timeout/归一化） | §5 |
| `packages/agent-controller/src/socketio-client.test.ts` / `tests/socketio-client.test.ts` | 修改/扩展 | **T-SXPSIO1~N**：`acp:fork` 处理器（bridge 创建 + `acp:fork:result` 组包 + 失败路径）、`acp:set-title` 处理器（回执归一） | §5 |
| `servers/controller-api/src/services/acp-session-manager.test.ts` | 修改/扩展 | **T-SXPSM1~N**：SessionPlan upsert/删除（v1 default 映射、items/markdown/未知 type、未知 planId 忽略、截断防御）、compaction 稳定键 upsert + patch 三态 + chunk 有序合并、notice 追加 + 截断、fork 编排（成功收敛/失败删档含 SessionPlan 清理）、set-title 收敛防环 | §5 |
| `servers/controller-api/src/services/session-command.test.ts` | 修改/扩展 | **T-SXPCMD1~N**：白名单 +2、`acp:fork`/`acp:set-title` 载荷透传、离线/不存在 controller 失败口径 | §5 |
| `servers/agent-api/src/services/session.test.ts` | 修改/扩展 | **T-SXPSESS1~N**：create `systemPrompt` 校验（trim/超长/空串）、fork 建档（继承字段/标题/归属）、`FORK_UNSUPPORTED`/`FORK_SOURCE_UNAVAILABLE`、updateSessionTitle 校验文案逐字 + `syncedToAgent`、delete 级联 SessionPlan | §5 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | **T-SXPSCH1**：契约↔手写 schema 双写守卫（先红） | §3.1 |
| `servers/agent-api/src/services/workflow/pr-check-run-sync.test.ts`（或 co-located） | 修改/扩展 | **T-SXPCK1~N**：消费源迁移后 entries 投影/截断/节流语义不变（v1 单计划与 v2 多计划同口径）、`plan:remove` 收敛 | §5 |
| `apps/agent-web/src/components/session/__tests__/PlanCard.test.tsx` | 修改/扩展 | **T-SXPW1~N**：多计划并存/移除收敛/markdown/unknown 三态、摘要切换 | §5 |
| `apps/agent-web/src/components/session/__tests__/CompactionCard.test.tsx` / `NoticeCard.test.tsx` | 新增 | **T-SXPW-CMP/NOT**：进行中/终态/失败呈现、summary 展开、severity 三态 + 未知降级、不落入原始 JSON | §5 |
| `apps/agent-web/src/components/session/__tests__/SessionView.*.test.tsx` | 新增/扩展 | **T-SXPW-SSE**：`plan:changed`/`plan:removed` 增量、fork 跳转 toast、改名收敛（归一化值） | §5 |
| `apps/agent-web/src/components/session/SessionHeader.test.tsx` | 修改/扩展 | **T-SXPW-TTL**：就地改名（校验 1..200 内联提示）、fork 入口门控（缺快照放行/unsupported 隐藏） | §5 |
| `apps/agent-web/src/components/session/NewSessionDialog.browser.test.tsx` | 修改/扩展 | **T-SXPW-SPT**：systemPrompt 输入（计数/空串/超长校验、能力门控隐藏）、L2 无横向溢出断言回填 | §5 |
| `apps/agent-web/src/components/session/__tests__/ConfigOptionsPanel.test.tsx` | 修改/扩展 | **T-SXPW-SPD**：speed 分组/图标/文案、切换失败回读、未知类别归「其他」零回归 | §5 |
| `tests/api/src/agent-api/session-plan-events.test.ts` | 新增 | API 集成 **API-SXPP\***（计划 upsert/删除/刷新直读/SSE） | api-spec |
| `tests/api/src/agent-api/session-compaction-notice.test.ts` | 新增 | API 集成 **API-SXPC\*/API-SXPN\*** | api-spec |
| `tests/api/src/agent-api/session-fork-title-system-prompt.test.ts` | 新增 | API 集成 **API-SXPF\*/API-SXPT\*/API-SXPS\*** | api-spec |
| `tests/api/src/agent-api/session-capabilities.test.ts`、`tests/api/src/controller-api/acp-real-capabilities.test.ts`、`tests/api/src/agent-api/acp-providers-sync.test.ts` | 修改 | 「21 项」断言/措辞回填 **23 项**（F1 清单，状态语义演进回填断言） | D17 |
| `tests/e2e/src/acp-session-experience.spec.ts` | 新增 | E2E **E2E-SXP1**（@smoke，isolated）：多计划展示/刷新直读 + 压缩/通知卡片 | §5 |
| `tests/e2e/src/session-fork-title.spec.ts` | 新增 | E2E **E2E-SXP2**（isolated）：改名双向同步 + 分叉跳转可续聊（单需求 ≤2 条黄金路径） | §5 |
| `tests/e2e/src/session-capabilities.spec.ts` | 修改 | 「21 项」能力面板断言回填 23 项（:165/:175） | D17 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-SXPSCH1）→ Phase 0 先红（契约改了、手写 schema 未改即红）。
  - 协议面（T-SXPCAP\*/T-SXPADP\*/T-SXPADPI\*）→ Phase 1 先红（23 项归一、变体归一上行、fork/setTitle wire、fake-agent 变体）。
  - 归一持久化与编排（T-SXPSM\*/T-SXPCMD\*）→ Phase 2 先红（SessionPlan upsert/删除、compaction patch 三态、notice 截断、fork 失败删档）。
  - 会话面（T-SXPSESS\*/T-SXPCK\*）→ Phase 3 先红（systemPrompt 校验、fork 门控错误码、标题文案逐字、check-run 消费源迁移等价）。
  - 前端（T-SXPW\*）→ Phase 4 先红（多计划收敛、三态卡片、门控、speed 分组）。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如 fork 先整会话分叉、游标分叉字段位不实现）。
- **重构**：全绿后收敛单一来源——计划解析/摘要单源（`plan-summary.ts`）、compaction patch 合并纯函数、notice/compaction 卡片语义色词表单源、canonical↔wire 转换收口适配器。**RED 状态不重构。**
- **状态语义演进回填断言**（common-rules Test Pitfalls）：能力 21→23 后按 F1 清单全局检索「21 项」断言与措辞逐一回填；消息分派语义变更（plan 不入消息流）后检索 `type='plan'`/`case 'plan'` 存量断言同步（历史渲染断言改写为「不渲染」）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「Issue #683 目标口径」同步领域模型，实现期**以代码为准回写**（把「目标口径」标注改写为代码事实，字段/事件名与实现逐字核对）：

- **50-会话与交互**（`00-上下文概览.md` + `01-聚合与实体.md`）：`SessionPlan` 聚合（sessionplans 索引/写方/级联清理）、`Session.forkedFromSessionId/.systemPrompt`、`AcpMessage` type +`compaction`/`notice` 与 `compaction:{compactionId}` 稳定键、`session:plan` 通道与 `plan:changed/plan:removed` SSE、标题双向同步与 `syncedToAgent`、领域事件 `acp:fork`/`acp:set-title` → 按实现回写。
- **30-控制器**（`00-上下文概览.md`）：能力矩阵 21→23（`session.fork` 平台支持翻转、+`session.setTitle`/`session.systemPrompt`）、v1 客户端能力宣告扩展（`plan`/`session.notices`/`session.compaction`）、双栈变体归一口径（`IGNORED_PHASE2_UPDATES` 收缩）→ 按实现回写。
- **01-通用语言-术语表.md / 02-上下文地图.md**：多 Plan/Compaction/Notice/Fork/标题双向同步/systemPrompt/speed 术语从「目标口径」改写为落地事实；`session:plan` 集成事件清单同步 → 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **SXP**：`T-SXP*` 单测 / `API-SXP*` API 集成 / `E2E-SXP*` E2E。方法组合沿用「真实握手 + fake agent 协议字节流 + 全链路 stub」三层覆盖（Test Pitfalls）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 单测（capabilities） | T-SXPCAP1 | `session.fork` 平台支持翻转 + 23 项归一 | `PLATFORM_SUPPORT['session.fork']='full'`、无 `PLATFORM_LIMITATION` 条目；快照 23 项、顺序 == `FEATURE_IDS` |
| 单测 | T-SXPCAP2~3 | `session.setTitle/.systemPrompt` 声明判定 | v1 `sessionCaps?.title/.systemPrompt` 与 v2 `capabilities.session.*` 双栈等价；非空声明 ⇔ supported；缺声明 unsupported |
| 单测 | T-SXPCAP4 | v1 客户端能力宣告 | `CLIENT_CAPABILITIES` 含 `plan:{}`/`session.notices`/`session.compaction`；v2 不需要（宣告透传不报错） |
| 单测（adapters） | T-SXPADP1 | v1 `plan` → `planId='default'` 全量更新 | 归一状态字段（planType=items/entries）逐字段 |
| 单测 | T-SXPADP2~3 | v2 `plan_update` items/markdown/未知 type | 按 `planId` 全量替换；未知 type 仅留 `raw`；`plan_removed` 删除、未知 `planId` 忽略 |
| 单测 | T-SXPADP4 | compaction patch 三态 + chunk 合并 | 缺省保留 / `null` 清空（status 归位 in_progress）/ 值替换；chunk 按序追加；稳定键 `compaction:{compactionId}` |
| 单测 | T-SXPADP5 | notice 归一 | severity 三态 + 未知取值保留；title/description 截断 200/2,000 |
| 单测 | T-SXPADP6 | `session/fork`/`session/set_title` wire | v1（unstable 入口）与 v2 wire 形态；`cursorId` 不发送；回执归一化截断 |
| 单测 | T-SXPADP7 | `systemPrompt` 透传门控 | 仅 `append` 纯文本单块；未声明不携带 + debug；`IGNORED_PHASE2_UPDATES` 收缩后其余变体仍静默 |
| 单测（集成 fake-agent） | T-SXPADPI1~3 | 多计划/压缩/通知字节流全链路 | v1 单计划与 v2 多计划落库一致；高频 plan_update 不闪烁（upsert 原位）；notice 追加式一条一文档 |
| 单测 | T-SXPADPI4~6 | fork/set-title 应答变体 | ok（新 bridge 常驻）/ reject / timeout（超时归一）/ Agent 归一化 title 回执 |
| 单测（socketio-client） | T-SXPSIO1~2 | `acp:fork`/`acp:set-title` 处理器 | requestId 回显、result 载荷全字段、bridge 复用/新建正确 |
| 单测（controller-api） | T-SXPSM1~3 | SessionPlan upsert/删除 | `{sessionId,planId}` 唯一、entries/content 截断防御、`plan:upsert/remove` 广播、未知 planId 静默 |
| 单测 | T-SXPSM4~5 | compaction/notice 持久化 | 稳定键 upsert、终态定格仍允许更新、summary 20 blocks/16 KiB 截断保尾部 |
| 单测 | T-SXPSM6~8 | fork 编排 | 源 `externalSessionId` 解析（Redis→Mongo 回落）；成功收敛写库；失败 `cleanupFailedSession` 删 Session+AcpMessage+SessionPlan + `removed` 事件 |
| 单测 | T-SXPSM9 | set-title 收敛 | 归一化值 ≠ 当前值才写库/推送（防环幂等）；失败 warn+err 不回滚 |
| 单测（session-command） | T-SXPCMD1~2 | 白名单 +2 | `acp:fork`/`acp:set-title` 分发；离线 controller 失败口径 |
| 单测（agent-api） | T-SXPSESS1~3 | systemPrompt 入参 | trim/空串视为未填/32,000 截断校验；快照落 `Session.systemPrompt`；acp:start 装配 |
| 单测 | T-SXPSESS4~6 | fork 服务 | 归属/可写校验（他人会话 `Session not found`）、门控错误码逐字、继承字段与标题「分叉自 …」 |
| 单测 | T-SXPSESS7~8 | updateSessionTitle | `title must be 1-200 characters` 逐字；`syncedToAgent` 两态；下发失败仅 warn |
| 单测 | T-SXPSESS9 | 级联清理 | delete 会话同步删 SessionPlan |
| 契约双写 | T-SXPSCH1 | 新枚举/类型/Mutation 双写 | 契约↔`schemas/session.ts` 双向同现（先红） |
| 单测（check-run 迁移） | T-SXPCK1~3 | 消费源等价 | `plan:upsert` entries 投影与旧 `parseTodoEntries` 截断/白名单语义一致；`plan:remove` 收敛；旧 plan 消息分支退役 |
| 前端（unit） | T-SXPW1~3 | 多计划卡片 | 并存/移除收敛/三态渲染/摘要切换；历史 plan 消息不渲染 |
| 前端 | T-SXPW-CMP/NOT | 压缩/通知卡片 | 状态/摘要/严重级别呈现、未知降级、不落原始 JSON |
| 前端 | T-SXPW-SSE | SSE 增量 | `plan:changed` 原位替换、`plan:removed` 幂等收敛、fork 跳转、改名收敛 |
| 前端 | T-SXPW-TTL/SPT/SPD | 改名/fork 门控/systemPrompt/speed | 校验内联提示、入口门控（缺快照放行）、speed 分组词面、失败回读 |
| 前端（L2 browser） | T-SXPW-OVF | 溢出守卫 | 新卡片/多计划/改名输入在窄视口 `expectNoHorizontalOverflow`（字号 ≥12px 红线） |
| API 集成 | API-SXP\* | 见独立 spec | [[20261205-feat-acp-session-experience-api-spec.md]] §4 |
| E2E | E2E-SXP1 | 黄金路径（@smoke） | 多计划展示 + 刷新直读 + 压缩/通知卡片（isolated） |
| E2E | E2E-SXP2 | 黄金路径 | 顶栏改名双向同步 + 分叉跳转可续聊、原会话不受影响（isolated） |
| 回归 | 既有全量 | 零回归 | ACP v1 / 不支持 Agent 行为逐字一致（`acp-websocket.test.ts`、`session-capabilities.test.ts`、`dual-stack.integration.test.ts`、`pr-check-run-sync` 套件、`ConfigOptionsPanel` 既有断言全绿） |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261205-feat-acp-session-experience-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准（1 个新集合 `sessionplans`、`sessions`/`acpmessages` 扩展字段）；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `sessionplans`（新集合） | controller-api（独占写）+ agent-api（只读） | 不存在 | `sessionId`/`planId`/`planType`/`entries`/`content`/`path`/`raw`；唯一索引 `{sessionId:1, planId:1}`（unique，schema 声明 autoIndex） | 无（新集合即建即用） |
| `sessions.forkedFromSessionId` | agent-api | 不存在 | 新增 ObjectId 可空；稀疏索引 `partialFilterExpression: { forkedFromSessionId: { $type: 'objectId' } }`（`forkedFromStorageId` 先例，D16） | 无（纯增量） |
| `sessions.systemPrompt` | agent-api | 不存在 | 新增 String 可空（≤32,000 快照）；无索引 | 无（纯增量） |
| `acpmessages.type` | controller-api + agent-api（同构 schema） | enum 6 值 | + `compaction`/`notice`（`plan` 仅历史保留、**不再新增写入**）；`messageId` 稳定键 `compaction:{compactionId}` 复用 `{sessionId, messageId}` upsert | 无（枚举放宽向后兼容） |

**迁移执行顺序**：**无迁移脚本、零步骤、零回滚脚本**——`sessionplans` 为新集合（唯一索引随 schema autoIndex 创建）、其余三项均为可空纯增量或枚举放宽，无唯一性冲突与存量回填需求（历史 `plan` 消息零迁移零处理）。若后续需 TTL（如计划随会话生命周期清理改为定时兜底）或复合索引切换，再按 agent-api 迁移规范新增 `027-*`（`NNN-kebab.ts` + co-located 测试 + `src/index.ts` 注册数组追加）。级联清理走既有会话删除路径（agent-api `delete`、controller-api `cleanupFailedSession`）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 四文件与实现双写全等，T-SXPSCH1 先红后绿）；`contracts/observability.md` 脱敏扩展落地 + `sync-observability.mjs --check` 通过；全量单测 + `pnpm run build` + `pnpm run lint` 全绿；「21 项」断言回填 23 项（F1 清单核对完毕）。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-gear**（能力 23 项、变体归一上行、`session/fork`/`session/set_title` RPC、`systemPrompt` 透传；新增处理器对旧 controller-api 静默无害）；
   2. **controller-api + agent-api**（同批连续发布：归一持久化 + `session:plan` 通道 + check-run 消费源迁移 + fork/标题编排 + GraphQL 面；两服务同批避免「计划不入消息流」与消费方迁移之间的窗口期）；
   3. **agent-web**（多计划区/压缩/通知卡片/Fork 入口/改名/systemPrompt/speed；依赖新 GraphQL 字段，必须最后）。
3. **灰度放量**：无开关（新能力均为增量呈现、按能力快照门控）；发布即生效，观察 §7.3 指标。
4. **验证冒烟**：① v2 多计划会话增/改/移除后刷新页面计划直显（不等历史加载），历史 plan 消息不再渲染；② 压缩进行中/完成卡片与通知三态卡片正确呈现且不落入原始 JSON；③ 顶栏改名即时生效，支持 Agent 标题收敛一致、失败仅告警；④ 分叉生成新会话可续聊、显示「分叉自 …」，失败无残留；⑤ 填 systemPrompt 创建会话对支持 Agent 生效、不支持 Agent 无输入项；⑥ speed 配置项独立分组可切换；⑦ ACP v1 会话全部行为与现状一致；⑧ 工作流 PR check-run 计划面板在 v1/v2 会话均正常同步。

### 7.2 回滚方案

- **版本回退顺序**：agent-web →（agent-api + controller-api 同批）→ agent-gear（与发布相反）。
- **数据兼容**：`sessionplans` 留库无害（旧代码不读不写该集合）；`sessions.forkedFromSessionId/.systemPrompt` 旧 schema 不识别即不读；`acpmessages` 中 `type='compaction'/'notice'` 文档在旧前端渲染为 `unknown` 分组（原样展示，不崩溃）；历史 `plan` 消息未被删除（回滚后旧口径可继续渲染）。
- **回滚副作用**：① 计划展示回退为消息流口径（旧行为）；② agent-api 回滚后 check-run 消费源回到 `session:message`，但新 controller-api 不再发布 plan 消息 → **agent-api 与 controller-api 必须同批回滚**（否则工作流计划面板停止更新，属可接受降级，恢复发布即收敛）；③ `session:set_title` 回写中断仅影响标题同步，平台改名不受影响。
- **会话级降级**：能力门控天然降级——Agent 不声明即无入口；fork 中断的会话按启动失败口径清理，无残留。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'acp-fork' / 'acp:set-title' / 'session-plan'`；关键事件 `fork.created/started/failed`、`set-title.synced/failed`、`plan.upserted/removed`、`compaction.upserted`、`notice.recorded`；字段 `sessionId/sourceSessionId/controllerId/planId/compactionId/systemPromptLength/durationMs`；错误进 `err`；`systemPrompt` 内容经 REDACT 兜底 + 仅记长度。
- **指标口径**（提案 §7.3）：fork 成功率/失败原因分布、set-title 同步成功率（`syncedToAgent` 口径）、计划 upsert/remove 计数、compaction upsert 计数、notice 按 severity 分布。
- **告警口径**：① `fork.failed` 突增（`session/fork` UNSTABLE 面或源会话存储异常）；② `set-title.failed` 频发（Agent RPC 异常——**不阻断业务，仅此一个告警面**）；③ SessionPlan 写入错误/唯一键冲突突增（归一持久化异常）；④ `compaction` 稳定键 upsert 失败（消息量膨胀前兆）。
- **不变量看护**：`systemPrompt` 内容不出现在任何日志/WS/GraphQL 回读（仅 `Session.systemPrompt` 快照出参）；历史 `plan` 消息数量不增长；每 `planId` 恰一条 SessionPlan。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| —（无新增） | — | — | — | 本期无灰度/开关类变量（能力门控由 `initialize` 快照承载） |
| `MONGODB_URI` / `REDIS_URL` | 全部 | 复用 | — | `sessionplans`/`acpmessages` 存储；`session:command`/`session:message`/`session:status`/**`session:plan`（新通道）** |
| `OTEL_*` / `OTEL_SERVICE_NAME` | 全部 | 复用 | — | 可观测性（fork 生命周期单 span、高频通道不开逐条 span） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准，事实优先级 代码 > 契约 > 领域模型）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | 能力矩阵改点齐备：`CLIENT_CAPABILITIES`（:34-37，现仅 `session.configOptions.boolean` + elicitation）、`PLATFORM_SUPPORT`（:42-64，`'session.fork': 'none'` 在 :48）、`FEATURE_IDS`（:67-89，21 项）、`SOURCE_FIELD`（:92-114，fork 映射在 :98）、`PLATFORM_LIMITATION`（:116-124，fork 条目 :117）、`declaredMapV1`（:189）/`declaredMapV2`（:232）、「21 项」注释 :321/:328/:338。**「21 项」断言/措辞回填清单**：`capabilities.providers.test.ts:22/26-27/48`、`tests/api/src/controller-api/acp-real-capabilities.test.ts:215`、`tests/api/src/agent-api/acp-providers-sync.test.ts:153/497-503`、`tests/e2e/src/session-capabilities.spec.ts:165/175`、`apps/agent-web/src/components/session/__tests__/AgentCapabilityPanel.test.tsx`（21 行断言）、`contracts/agent-session-websocket.md:208-209`、`contracts/agent-session.graphql:464`、`acp-session-manager.ts:32/165`、`agentFeatures.ts:1` 注释 | `packages/agent-controller/src/acp/capabilities.ts` 等 |
| F2 | v2 变体丢弃点：`IGNORED_PHASE2_UPDATES`（`v2-adapter.ts:51-64`，12 变体含 `plan_update/plan_removed/compaction_update/compaction_summary_chunk/notice`），消费点 `handleSessionUpdate:331-337`；v1 无丢弃清单（`v1-adapter.ts:35-44` 全量透传），v1 `plan` 落 `bridge.ts:1160-1166` → `sendUpdate:1392-1397`（`acp:message` 原样上行）；`acp:load-session` 重放映射 `case 'plan'`（`socketio-client.ts:1302-1305`）现状保留 | `packages/agent-controller/src/acp/` |
| F3 | SDK 2.12.0（`packages/agent-controller/package.json:27`）：`session/fork`/`session/set_title` **仅 unstable 面**（`methods.session.fork/setTitle`、`unstable_forkSession`/`unstable_setSessionTitle`，stable 入口无）——v1-adapter 现用 `import * as acp from '@agentclientprotocol/sdk'`（stable）拿不到，须引 `@agentclientprotocol/sdk/unstable`（v2 同理 `experimental/v2/unstable`，`v2-adapter.ts:1-4` 已有 unstable 引入先例）；`systemPrompt` stable 即有（`NewSession/Resume/ForkSessionRequest.systemPrompt`，`SystemPromptMode='append'\|'override'`）；`plan_update/plan_removed/compaction_*/notice` stable 双版本；**v1 收 `plan_update/plan_removed` 需客户端 `plan` 能力、compaction 需 `session.compaction`、notice 需 `session.notices`**（当前 `CLIENT_CAPABILITIES` 均未声明）；`speed` category 仅 unstable schema；v2 无 plan/notices/compaction 客户端能力字段（v2 不需声明） | `@agentclientprotocol/sdk@2.12.0`（worktree 未装 node_modules，事实取自 lockfile + SDK 类型定义核对） |
| F4 | plan 现状落库：`processControllerMessage`（`acp-session-manager.ts:420-551`）switch `case 'plan' → type='plan'`（:497-499）→ 非快照消息 `AcpMessage.create`（:533-539，**无截断无白名单**）→ `publish('session:message')`（:542-550）；`acp-message.ts` type 枚举（:6）6 值无 compaction/notice；索引 `{sessionId:1,createdAt:1}`、`{sessionId:1,messageId:1}`（**非 unique**，upsert 语义靠 findOneAndUpdate filter :516-532，含 `direction:'output'` + `content.sessionUpdate`） | `servers/controller-api/src/` |
| F5 | 工作流 check-run 计划消费源：`pr-check-run-subscriber.ts:60-73`（`message.type !== 'plan'` return :65 → `parseTodoEntries(message.content)` :67，**直读 Redis `session:message` 载荷不查库**）；白名单/截断 `pr-check-run-sync.ts:482-514`（`TODO_MAX_ENTRIES=100` :39、`TODO_MAX_CONTENT_LENGTH=500` :40）；启动登记 `agent-api/src/index.ts:343-345` | `servers/agent-api/src/services/workflow/` |
| F6 | Session 模型无 `forkedFromSessionId`/`systemPrompt`；稀疏索引先例：`cloud-storage.ts:142-146/188-194`（`forkedFromStorageId` + `partialFilterExpression`）、`session-interaction.ts:88-90`（sparse）；注释警示「unique+sparse+显式 null 会 E11000」（`admin-api/models/cloud-workload.ts:42`）；级联删除点：agent-api `session.ts:1480-1483`、controller-api `acp-session-manager.ts:356` | `servers/agent-api/src/models/` |
| F7 | 标题链路现状：**无平台改名 mutation**（`generated/schema.ts` Mutation 仅 rename* 控制器/知识库/租户/工作流）；`session-title.ts` 仅 `enrichSessionTitles`（:11-43，非改名）；现状写链路 = `session_info_update`（`acp-session-manager.ts:463-476`，截 200（`SESSION_INFO_TITLE_MAX_LENGTH` :31）、同值幂等 :469-471、写库 :472、`publishStatus({title})` :474，extra 白名单 `title` :1408）→ `session-sse.ts` `broadcastTitleChanged`（:318-325）；另有首条消息自动命名（`session.ts:1568-1591`） | `servers/agent-api/src/services/` |
| F8 | `create`（`session.ts:477-921`）入参为**方法内联类型**（:477-512）→ `Session.create`（:812）→ mcpEndpoint 装配（:852-880）→ `publish('session:command',{type:'acp:start'})`（:905-918）；`resumeLocked`（:1126-1222，publish :1194-1211）；`mapSession`（:1756-1803）；config 布尔开关先例 `config/index.ts:70`（`providersSyncEnabled`） | `servers/agent-api/src/services/session.ts` |
| F9 | controller-api 编排机制：`startSession`（:199-348，emit :247、`registerPendingRequest` 30s :253、写库 :272-292、`cleanupFailedSession` :350-363 删 AcpMessage+Session+`removed`）；`SessionCommandPayload`（`session-command.ts:25-73`）+ `dispatchCommand` 白名单（:163-246）；`socketio.ts` onEvent 注册（`acp:message` :512-519、`acp:start:result` stub :490-499、`acp:set-config-option:result` :535-547）；per-socket dispatcher（:1422-1464）、`CONFIG_OPTION_ACK_TIMEOUT_MS=15s`（:24） | `servers/controller-api/src/services/` |
| F10 | agent-gear 接入点：`socketio-client.ts` 事件面（`acp:start` :841-1021、`acp:resume` :1023-1163、`acp:set-config-option` :1454、`acp:delete-history-session` :1493-1542 的「requestId + 专属 result」先例、`buildAcpInitResult` :82-100）；bridge `start` :348-381 / `resume` :383-434 / `sessionUpdate` :1134-1184；adapters `types.ts` `AcpNewSessionParams` :124-128 无 systemPrompt、`AcpProtocolAdapter` :160-186 无 fork/setTitle；v1-adapter `newSession` :99-122 | `packages/agent-controller/src/` |
| F11 | fake agent 基建：`__fixtures__/fake-v2-agent.mjs`（310 行，`--mode=v1\|v2\|mismatch\|hang-resume\|exit-resume`、`FAKE_PROVIDERS_MODE` 先例、prompt 文本触发分支含 `unknown-updates` :283-295 已发 `plan_removed`、**fallthrough `result: {}` :307-309** 会把未实现方法误判成功）；v1 fixture `tests/fixtures/fake-acp-agent.mjs`；fake-v2 `--mode=v1` 可扮 v1 | `packages/agent-controller/` |
| F12 | 前端落点：计划双份解析（`PlanCard.tsx:33-52` / `PlanFloatingCard.tsx:34-53`）、`MessageList.tsx` `lastPlanMessages` :315-322 + `case 'plan'` :406-412 + 吸顶 :498-501；`group-messages.ts` type union :14-19 + 分派链 :64-122（plan :94-95）；`SessionView.tsx` SSE 分派 :448-632（history :460、message :464、status :505、`title:changed` :588-596、toast 去重先例 :636-653）；`SessionHeader.tsx` 标题 :140-142、overflow 菜单 :267-388、桌面更多菜单 :524-573；`ConfigOptionsPanel.tsx` 分组 :24-33/裸 category 标题 :64-70、`UNCATEGORIZED` :14、过滤 mode/model :19-20；**create 链三处签名**：`NewSessionDialog.tsx` onCreate 10 参 :68-87、`useCreateSession.ts` :20-31、`SessionPage.tsx` :21-62；`useAgentCapabilities.isBlocked`（:36，「有快照 + 明确 unsupported 才拦截」）；`agentFeatures.ts:3-5` 引 `FEATURE_IDS`；改名先例 `WorkflowTopBar.tsx:38/79-80` | `apps/agent-web/src/` |
| F13 | GraphQL 面：`schemas/session.ts` Session :210-258 / CreateSessionInput :442-460 / Mutation :485-523；`resolvers/session.ts` `Session` 字段 resolver **必须落 `sessionResolvers.Session`**（登记陷阱注释 :140，`readOnlyReason` :142-150 先例）+ `createSession` :336-379（内联 args :338）；双写守卫范式 `schemas/session.test.ts:15-80`（契约正则 ↔ `parse(sessionTypeDefs)` ↔ Mongoose enumValues 三方对齐） | `servers/agent-api/src/graphql/` |
| F14 | SSE：`session-sse.ts` history 最近 25 条（:92/:106，`getMessages` 默认 25/上限 100）、message 按连接订阅扇出 :118-133、全局 status 订阅 :181-252、`broadcastTitleChanged` :318-325；openapi `history` 25 条口径（`agent-session.openapi.yaml:20`） | `servers/agent-api/src/services/session-sse.ts` |
| F15 | 契约现状：`agent-session-websocket.md` §2.7 type 枚举 :339（5 值含 `plan`）、前向容忍清单 :348（含五项目标变体）、configOptions category :226（开放枚举 `mode/model/model_config/thought_level/其他`，**无 speed**）、`AgentCapabilitySnapshot`「21 项」:208-209；`agent-session.graphql` AcpMessageType :37-45（7 值含 `permission_request`）、Session :438-488、CreateSessionInput :594-617、Mutation :660-716（无 forkSession/updateSessionTitle）；`agent-session.openapi.yaml` AcpMessage type :205（6 值）；`observability.md` REDACT_PATHS :133-148 **无 systemPrompt 口径**（提案 §3.6 的「仅记长度」尚非契约事实，须先补契约） | `contracts/` |
| F16 | 零触点证据：admin-api `models/session.ts:1-26` 仅最小只读镜像（userId/tenantId/status/endedAt）且无 Session GraphQL 面；cloud-controller `acp` 字面零命中（`workloadPlan` 为云工作负载概念）；admin-web 无会话页面/无 Session GraphQL 操作 | `servers/admin-api`、`servers/cloud-controller`、`apps/admin-web` |
| F17 | 测试基建：tests/api fake controller 先例 `acp-websocket.test.ts`（`createFreshController` :115-128、`gqlRequest`、`createFrontUser`、`fileParallelism:false`、禁与 e2e 并行）；单测 co-located（`src/**/*.test.ts`）；E2E `isolated`/`serial`/`@smoke` 与 `SERIAL_SPECS` 登记（`playwright.config.ts:15-37`）；**命名空间 `T-SXP*`/`API-SXP*`/`E2E-SXP*` 已检索无冲突**（`T-SESS*`、`T-PR1~18` 已被占用） | `tests/` |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 计划归一层落 **controller-api 持久化层**（wire 保持原始 SessionUpdate 保真透传），`SessionPlan` 状态构造为纯函数（canonical 三态 + `raw` 保底） | 提案决策 3（A）；F2/F4：消费方迁移面收敛在服务端，`acp:message` wire 形状不变约束满足 |
| D2 | 新 Redis 通道 `session:plan` 载荷 = `{type:'plan:upsert', sessionId, plan}` / `{type:'plan:remove', sessionId, planId}`；agent-api SSE 扇出 `plan:changed`/`plan:removed`；**工作流 PR check-run 消费源同步迁移**至 `session:plan`（`plan:upsert` → `SessionPlan.entries` 投影，`parseTodoEntries` 白名单/截断口径保留为消费侧防御） | 提案 §3.2/§5.1 消费方迁移口径；F5 显示现消费直读 `session:message` plan 载荷，计划不入消息流后必须同批迁移（旧会话无 SessionPlan 无计划输入属预期） |
| D3 | 计划/压缩/通知截断防御前移至 controller-api 归一层：entries ≤100、entry content ≤500（**现状 check-run 口径**）、markdown content ≤64 KiB、path ≤1,024；`summary` 20 blocks/16 KiB 截断保尾部、`error` 2,000；notice title/description 200/2,000 | 提案 §7.1 上限防御一览 + §6.2「payload 不可信」；markdown content 提案未定上限，按「白名单 + 截断」约束补齐（防御性，不改语义） |
| D4 | fork 编排复用 `acp:start` 编排（提案决策 1 A）：`session:command acp:fork`（acp:start 同构 + `sourceSessionId`）→ controller-api 解析源 `externalSessionId`（Redis `session:{id}:acpSessionId` → Mongo 回落）→ `emit('acp:fork', + forkFromExternalSessionId)` → agent-gear **新会话专属 bridge** 上调 `adapter.forkSession` 替代 `session/new`（与 `acp:resume` 同构）→ `acp:fork:result` 同形状收敛 | 提案 §5.4；F9/F10 编排与组包先例全齐；失败口径直接复用 `cleanupFailedSession` |
| D5 | fork 命令 ack 复用 `registerPendingRequest` per-socket requestId 30s（start/resume 同机制），**不新增 pending map**；超时/失败一律 `cleanupFailedSession`（删 Session + AcpMessage + SessionPlan + `removed` 事件） | F9 机制现成；提案 §3.5 启动失败口径；无残留会话为验收红线 |
| D6 | 标题回写 best-effort：`updateSessionTitle` 写库即时生效 → 能力门控（`session.setTitle` 非 unsupported）才下发 `acp:set-title`（`syncedToAgent` 出参）→ agent-gear `session/set_title`（unstable）→ 回执归一化值 ≠ 当前值才写库 + `publishStatus({title})`（复用 `title:changed` 防环幂等）；失败 `warn`+`err` 不阻断不弹窗；校验 trim 后 1..200、错误文案逐字 `title must be 1-200 characters` | 提案 §3.5/§5.5/决策 8；F7 现状收敛链路（session_info_update 幂等）可直接复用，双向不会互触发 |
| D7 | systemPrompt **双门控**：① agent-api 创建入参 trim 后 ≤32,000、空串视为未填，按服务探测能力快照隐藏前端输入（F8 探测链路）；② agent-gear 在 `initialize` 协商后、`session/new` 前判定 `session.systemPrompt` 声明，未声明则不携带 + `debug` 记录；归一 `{mode:'append', content:[{type:'text',text}]}`；Agent 拒绝 → 启动失败口径 + 原因透出（无半初始化会话） | 提案 §5.6；创建期 agent-api 不掌握真实协商结果，双保险避免「携带即被拒」风险（§3.1.6） |
| D8 | fork **默认不透传** systemPrompt | 提案决策 9（A）：分叉继承 Agent 侧上下文，避免双重注入 |
| D9 | `Session.plans` 读模型 = GraphQL `Session` **async 字段 resolver**（落 `sessionResolvers.Session` 登记），不改 `mapSession`（同步纯投影）；批量查询按 sessionId `$in` 收敛 N+1（仿 `availableModels`） | F13 登记陷阱与 `readOnlyReason` 先例；plans 为子集合读模型，字段 resolver 是既定模式 |
| D10 | `SessionPlan` 写方唯一 controller-api；agent-api 仅只读镜像 + 级联删除（agent-api `delete` :1482、controller-api `cleanupFailedSession` :356 两处补 `SessionPlan.deleteMany`） | 提案 §4.1 单一写方；F6 级联删除点清单；防孤儿文档 |
| D11 | 能力矩阵 21→23：`FEATURE_IDS` 追加 `session.setTitle`/`session.systemPrompt`（第 22/23 位）；`session.fork` `PLATFORM_SUPPORT` `'none'`→`'full'` + 删 `PLATFORM_LIMITATION` 条目；`CLIENT_CAPABILITIES` v1 宣告扩展 `plan:{}`/`session.notices:{}`/`session.compaction:{}`（v2 不需要）；若 SDK v2 对多余字段严格校验，则拆分 v1/v2 宣告常量（`negotiator.ts:165-178` 按协议版本选择）作为兜底方案 | 提案 §3.1.8/§5.7；F3（v1 收 plan_update/compaction/notice 依赖客户端宣告，未宣告 Agent 不发送）；F3 显示现状 `session.configOptions` 已跨栈透传 v2（容错已验证），优先单常量扩展 |
| D12 | 计划**不入消息流**：`processControllerMessage` 对 `plan`/`plan_update`/`plan_removed` 不再写 `AcpMessage`（现状 `AcpMessage.create` :533-539 分支退役）；历史 `type='plan'` 文档零迁移零处理（前端不解析不渲染）；`acp:load-session` 重放 `case 'plan'` 映射保留（历史回放不破坏） | 提案决策 2（A，独立 SessionPlan 聚合）+ 返工裁决「历史数据不用处理」；F4 现状为逐条 create，消息量无界 |
| D13 | compaction 稳定键 `messageId='compaction:'+compactionId` 复用 `{sessionId, messageId}` findOneAndUpdate upsert（filter 含 `content.sessionUpdate='compaction_update'`）；patch 三态（缺省保留 / `null` 清空且 status 归位 `in_progress` / 值替换）；chunk 按接收序追加进 `summary`；首见 `compactionId`（仅 chunk）隐式创建 in_progress 快照；终态定格后仍允许 upsert（协议为 upsert 语义） | 提案 §3.1.2/§5.2；F4 upsert 机制现成（扩展语义而非新索引） |
| D14 | notice 追加式 `AcpMessage.create` + `metadata.severity`，不设稳定键；未知 severity 原样保留、前端降级 `info` 样式 | 提案 §3.1.3/决策 5（A 持久化，刷新可回看） |
| D15 | systemPrompt 脱敏走**先契约后实现**：`contracts/observability.md` §6 增 `systemPrompt`/`*.systemPrompt` → `packages/observability/src/logger.ts` `REDACT_PATHS` + `node scripts/sync-observability.mjs` 同步 5 副本一起提交；日志仅记 `systemPromptLength` | common-rules「观测契约唯一裁决面」；F15 显示「仅记长度」尚非契约事实（与 20261204 F12 同型缺口） |
| D16 | **零迁移脚本**：`sessionplans` 唯一索引 `{sessionId:1, planId:1}` schema 声明（autoIndex，新集合）；`sessions.forkedFromSessionId` 用 `partialFilterExpression`（`forkedFromStorageId` 先例，避免显式 null 入索引）替代裸 `sparse`；`systemPrompt` 无索引；如后续需 TTL/复合索引再走 agent-api `027-*` 迁移 | 提案 §4.1「稀疏索引按既有迁移口径」；F6 先例与 E11000 警示 |
| D17 | 测试命名空间 **SXP**：`T-SXPCAP/ADP/ADPI/SIO/SM/CMD/SESS/SCH/CK/W*`、`API-SXPP/C/N/F/T/S*`、`E2E-SXP1/2`；能力断言统一 23 项（F1 清单回填） | F17 已检索无冲突；按子域分段便于定位 |
| D18 | 发布顺序 agent-gear → controller-api + agent-api（同批连续）→ agent-web；**无灰度开关、零新增环境变量**（能力门控由 `initialize` 快照承载，降级=入口隐藏）；controller-api 与 agent-api 同批为硬约束（计划不入消息流 + check-run 消费源迁移必须同窗生效，§7.2 回滚同理） | 新能力全部增量呈现；F3/F12 依赖方向决定顺序；避免「计划双轨」窗口期 |

## 9. 命令参考

```bash
# 单测（先红后绿）
cd packages/agent-controller && pnpm test -- src/acp/capabilities.test.ts src/acp/capabilities.providers.test.ts src/acp/adapters/adapters.test.ts
cd packages/agent-controller && pnpm test -- src/acp/dual-stack.integration.test.ts src/socketio-client.test.ts
cd servers/controller-api && pnpm test -- src/services/acp-session-manager.test.ts src/services/session-command.test.ts
cd servers/agent-api && pnpm test -- src/services/session.test.ts src/graphql/schemas/session.test.ts src/services/workflow/pr-check-run-sync.test.ts
cd apps/agent-web && pnpm test -- src/components/session

# 全量单测 / 构建 / lint
cd servers/controller-api && pnpm test && pnpm run build && pnpm run lint   # 各包同理
cd apps/agent-web && pnpm run graphql:codegen && pnpm run graphql:check && pnpm run build && pnpm run lint

# 共享观测模块（vendor 流程：单源 + 5 份副本一起提交）
node scripts/sync-observability.mjs          # 校验用 --check

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api controller-api
cd tests/api && API_URL=<agent-api>/graphql ADMIN_API_URL=<admin-api>/graphql \
  CONTROLLER_API_URL=<controller-api> INTERNAL_API_TOKEN=<token> \
  MONGODB_URI=<mongodb-uri> REDIS_URL=<redis-uri> \
  pnpm test -- src/agent-api/session-plan-events.test.ts src/agent-api/session-compaction-notice.test.ts \
    src/agent-api/session-fork-title-system-prompt.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/acp-session-experience.spec.ts src/session-fork-title.spec.ts --workers=1
```

## 10. 风险与缓解

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | `session/fork`/`session/set_title`/`speed` 为 SDK UNSTABLE 面，升级漂移 | canonical 载荷在平台边界冻结，wire 转换收口适配器（D1）；SDK 升级跑 T-SXPADP\*/T-SXPADPI\* 回归 |
| R2 | fake-agent fallthrough `result: {}` 造成假绿（F11） | fixture 显式实现五类变体与 fork/set-title 应答（reject/timeout/归一化）；T-SXPADPI\* 锁定 |
| R3 | 计划双轨窗口（controller-api 停写 plan 消息 vs 消费方迁移未上） | D18 同批发布/回滚硬约束；迁移完成前旧会话无计划输入属预期（提案 §3.1.1） |
| R4 | 历史 plan 消息断言基线腐化（现渲染断言期望「渲染」） | D12 + §4.1 回填：全局检索 `case 'plan'`/`type='plan'` 断言改写为「不解析不渲染」 |
| R5 | fork 失败残留会话/孤儿计划文档 | 失败统一 `cleanupFailedSession`（删 Session+AcpMessage+SessionPlan + `removed`）；API-SXPF2 红线断言「零残留」 |
| R6 | 标题同步双向循环（session_info_update ↔ set_title 回执） | 两链路均「同值幂等不写库」（D6/F7）；T-SXPSM9 防环断言 |
| R7 | 21→23 断言/措辞基线腐化（F1 清单） | D17 统一回填；T-SXPCAP1 + `FEATURE_IDS.length` 自适应断言 |
| R8 | systemPrompt 泄露进日志 | D15 先契约后实现 + REDACT 兜底 + 仅记长度；API-SXPS3 断言日志/回读不含内容（红线） |
| R9 | 高频 plan_update/compaction chunk 消息量膨胀 | D3 截断防御 + upsert 原位替换（每计划/每压缩恰一条）+ 50ms chunk debounce 沿用 |
| R10 | `CLIENT_CAPABILITIES` 扩展被 v2 严格校验拒绝 | D11 兜底：拆分 v1/v2 宣告常量（negotiator 按协议版本选择）；T-SXPCAP4 覆盖 |

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 四文件落地：WS 五类变体归一口径/`acp:fork*`/`acp:set-title*`/`session:plan`/23 项/speed、GraphQL `SessionPlan`/`forkSession`/`updateSessionTitle`/`systemPrompt`、OpenAPI `plan:changed`/`plan:removed`、observability systemPrompt 脱敏；双写守卫 T-SXPSCH1 先红后绿）。
- [ ] 功能点 1（多计划管理）逐条过：多计划并存互不覆盖；增删改实时流与刷新一致（刷新经 `Session.plans` 直读不依赖历史加载）；移除平滑收敛；v1 单计划映射 `default` 口径统一；历史 plan 消息零迁移零处理。
- [ ] 功能点 2（上下文压缩可视）逐条过：进行中/完成/失败取消三态清晰；摘要可展开；不混入助手消息、不显示原始 JSON；刷新后仍在原时间位置。
- [ ] 功能点 3（系统通知）逐条过：三级别样式区分 + 未知降级「提示」；不污染助手消息；刷新后可见。
- [ ] 功能点 4（会话分叉）逐条过：新会话可续聊、原会话不受影响；展示「分叉自 \<原标题\>」；不支持 Agent 无入口；失败明确提示且无残留会话。
- [ ] 功能点 5（标题双向同步）逐条过：平台改名即时生效（列表+顶栏）；支持 Agent 收敛一致（以 Agent 存储值展示）；失败/不支持仅告警不阻断。
- [ ] 功能点 6（systemPrompt）逐条过：支持 Agent 按提示词工作；不支持 Agent 无输入项；Agent 拒绝时创建失败明确原因、无半初始化会话。
- [ ] 功能点 7（speed 分类）逐条过：独立分组 + 图标 + 中文说明；切换即时生效、失败内联提示并回读；其他类别与「其他」分组零影响。
- [ ] 功能点 8（能力门控）逐条过：入口呈现与能力声明严格一致（23 项）；ACP v1 与不支持 Agent 零报错零回归；能力清单可见各能力状态。
- [ ] TDD 覆盖（§5 矩阵）：事件解析、GraphQL Mutation/鉴权、前端组件均有单测；状态语义演进断言已回填（21→23、plan 不渲染）。
- [ ] API 测试通过（API-SXP\*，细则见 api-spec，含「零残留」「systemPrompt 不入日志」红线用例）；E2E 通过（E2E-SXP1/2）；既有套件全绿为零回归证明（含工作流 check-run 计划同步语义不变）。
- [ ] 领域模型同步完成（§4.2 按代码事实回写「目标口径」标注）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #683 验收标准 4）。
- [ ] 上线单就绪（§7 发布顺序/回滚/监控告警/环境变量核对；controller-api 与 agent-api 同批约束确认）；REDACT 扩展经 `sync-observability.mjs --check`；全量单测 + build + lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261205-feat-acp-session-experience.md]]（技术方案：契约 §3 冻结口径、数据模型 §4、核心机制 §5、决策 §6、非功能 §7）
- 关联 PRD：[[../../product/draft/20261205-acp-session-experience.md]]（功能点 1~8、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261205-feat-acp-session-experience-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#683](https://github.com/Deliay/z-agent-gear/issues/683)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）；主 PR：[Deliay/z-agent-gear#709](https://github.com/Deliay/z-agent-gear/pull/709)（`feature/20261205-acp-session-experience` → `main`）
- 关联 Contract：`contracts/agent-session-websocket.md`（修改）、`contracts/agent-session.graphql`（修改）、`contracts/agent-session.openapi.yaml`（修改）、`contracts/observability.md`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/frontend-testing-architecture.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261204-feat-acp-providers-gateway.md`（同路线 Phase 2 计划格式与裁决先例）、`docs/engineering/proposals/20261021-feat-acp-protocol-enhancement.md`（能力快照/门控）、双栈 Phase 1（Issue #644）
