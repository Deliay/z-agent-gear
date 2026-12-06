---
description: ACP 能力演进 Phase 2（#682）Agent 自托管只读终端流实现计划：acp:terminal:* 事件与 SessionTerminal 聚合（patch upsert + 256KiB 尾窗截断 + per-terminal seq）+ terminal/cancel 取消链路闭环（CAS + 结果键）+ sessionTerminals/cancelSessionTerminal GraphQL + SSE terminal:* 与前端 xterm 增量流式渲染；含 F1~F16 代码事实核对、D1~D13 计划期裁决、T-TS*/API-TS*/E2E-TS* 测试矩阵与上线单
type: Permanent
---

# Agent 自托管只读终端流（Phase 2）实现计划

**功能名称**: Agent 自托管只读终端流（实时终端视图与交互式中止）
**关联提案**: [[../proposals/20261206-feat-acp-terminal-stream.md]]
**关联 PRD**: [[../../product/draft/20261206-acp-terminal-stream.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-06
**feat-branch**: `feature/20261206-acp-terminal-stream`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`（SessionTerminal 聚合、只读终端流口径）、`30-控制器/00-上下文概览.md`（能力快照 21→22 项 `terminal.stream`）、`01-通用语言-术语表.md`、`02-上下文地图.md`（提案节点已按「方案预对齐」同步并标注 Issue #682；本计划 §4.2 列实现期以代码为准的回写清单）

> 本计划是 [[../proposals/20261206-feat-acp-terminal-stream.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，在 ACP v1/v2 双栈协议适配层（#644，已合并）之上落地 Agent 自托管只读终端流四层全栈：

1. **协议归一化上报**：v2 适配层解析 `terminal_update`（patch 三态 upsert）与 `terminal_output_chunk`（base64 字节块），经 `acp:terminal:update` / `acp:terminal:output` 上报 controller-api；高频 chunk 在 agent-gear 出口按 50ms/16KiB 双阈值合并为批次（单批 ≤64KiB），有界缓冲 512KiB 丢最早 + `droppedBytes` 计数，per-terminal 单调 `seq`。
2. **终端实体与输出快照**：`SessionTerminal` 聚合（`sessionterminals`，controller-api 唯一写方）patch upsert；输出收敛为「快照基线 + 其后批次」尾部窗口（≤256KiB 原始字节截断保护），按 ≥64KiB / 2s / 状态事件即刷的粒度持久化。
3. **取消链路闭环**：`cancelSessionTerminal` GraphQL Mutation（归属 + 写权限 + 预检）→ `session:command acp:terminal:cancel`（requestId）→ WS 定向 → ACP `terminal/cancel` → `acp:terminal:cancel:result` 回执（`cancelState` CAS）→ Redis 结果键（EX 30）→ Mutation 同步回执（10s 超时 `CANCEL_TIMEOUT`）；终态由 `terminal_update.exitStatus` 幂等收敛。
4. **前端实时终端流**：`terminal-stream-buffer`（`@xterm/headless` 常驻实例增量写入，逐块 base64 解码保 parser 状态）+ 终端卡片（状态徽标/退出信息/停止按钮/滚动跟随/截断提示）+ 刷新与历史快照还原 + `seq` 水位续流；既有 `terminal-buffer.ts` 全量重放渲染零触碰。
5. **契约与测试收口**：`contracts/` 三文件增量更新（提案 §3 为冻结口径）、API 集成测试 spec 独立交付、TDD 全链路覆盖、领域模型按代码事实回写。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- **终端交互式输入**（键盘/resize 写回、伪终端交互）——只读边界，平台不托管终端进程。
- v1 客户端宿主 `terminal/*` 执行表面（`terminal/create` 等）——平台不声明 `terminal` client capability。
- 终端会话录制/回放导出、输出全文检索、跨会话终端面板。
- 「停止生成」（`session/cancel`）与关闭会话语义变更——本能力只中止单个终端进程。
- Subagent 树、多 Plan、Compaction 等其余 Phase 2 变体（`IGNORED_PHASE2_UPDATES` 其余 10 项维持静默容忍）。
- `AcpMessageType` / `acpmessages` 消息流扩展（终端不落消息流，D-2）。
- admin 管理面与计费口径变更（本能力零触达 billing / authproviders 等独占集合）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>WS / GraphQL / Redis 通道契约增量<br/>双写守卫先红] --> P1[Phase 1 agent-controller 协议面<br/>v2 终端解析归一化 + bridge 合并缓冲/seq<br/>+ terminal/cancel 封装 + 能力 22 项<br/>T-TSA* / T-TSB* / T-TSC* 先红]
    P1 --> P2[Phase 2 controller-api 持久化与路由<br/>SessionTerminal 模型 + patch upsert + 尾窗截断<br/>+ 取消路由/结果键 T-TSP* / T-TSM* / T-TSCMD* 先红]
    P2 --> P3[Phase 3 agent-api 查询/取消/SSE<br/>sessionTerminals + cancelSessionTerminal<br/>+ SSE terminal:* T-TSG* 先红]
    P3 --> P4[Phase 4 agent-web 前端<br/>terminal-stream-buffer + TerminalCard<br/>+ SSE 消费与状态归并 T-TSW* / T-TSWB* 先红]
    P4 --> P5[Phase 5 QA 收口<br/>tests/api API-TS* + tests/e2e E2E-TS1/TS2<br/>+ 全量回归]
    P5 --> P6[Phase 6 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；agent-controller 协议面（Phase 1）与 controller-api（Phase 2）联调依赖双方就绪（同一 `acp:terminal:*` 载荷口径）；agent-api（Phase 3）依赖 Phase 2 的 `session:terminal` 通道与结果键；前端（Phase 4）硬依赖 Phase 3 的 GraphQL/SSE 面。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：controller-api → agent-api → agent-gear → agent-web；各版本交叉兼容（旧 controller-api 静默忽略新事件、旧 agent-gear 不发事件即无卡片），无灰度开关依赖。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/{acp,socketio-client.ts}`、`servers/controller-api/src/{services,models}`、`servers/agent-api/src/{services,graphql,models}`、`apps/agent-web/src/{components/session,lib,hooks,graphql}`、`tests/{api,e2e}/src` 与 `docs/knowledges/domain/`，随 `feature/20261206-acp-terminal-stream` 同 PR（主 PR #711 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session-websocket.md` | 修改 | ① §2.1 事件总览 + 新章节 4 个事件：`acp:terminal:update`（Controller → Server：`sessionId` + `SessionTerminalPatch`，patch 三态表）、`acp:terminal:output`（Controller → Server：`sessionId/terminalId/seq/chunks[]/droppedBytes?`）、`acp:terminal:cancel`（Server → Controller：`sessionId/terminalId/requestId`，`terminalcancel_*` 前缀）、`acp:terminal:cancel:result`（Controller → Server：`requestId/sessionId/terminalId/success/error?{code,message≤200}`）；② §2.7「前向兼容静默容忍」口径修订（:344-348）：`terminal_update` / `terminal_output_chunk` 从「静默容忍」翻转为「解析上报」，其余 Phase 2 变体维持容忍；③ §4.1 SSE 增 `terminal:update`（归一化全量快照，首连不推）与 `terminal:output`（批次，100ms 合并）事件节；④ §5 增 `terminal/cancel` RPC 载荷与 `-32602` 失败映射（提案 §3.1.4）；⑤ Redis 载荷引用补 `session:terminal` 通道与结果键 | 提案 §3.1/§3.2/§3.5 |
| `contracts/agent-session.graphql` | 修改 | 提案 §3.4 全量增量：`enum SessionTerminalStatus { RUNNING EXITED }`、`enum SessionTerminalCancelState { NONE PENDING ACCEPTED FAILED }`、`enum SessionTerminalCancelErrorCode { TERMINAL_NOT_FOUND TERMINAL_ALREADY_EXITED TERMINAL_NOT_CANCELLABLE TERMINAL_CANCEL_REJECTED CANCEL_TIMEOUT CONTROLLER_UNAVAILABLE }`、`type SessionTerminal`（output 为尾窗 base64、`outputTruncated`/`outputBytes`/`seq`）、`type CancelSessionTerminalPayload`、`Query.sessionTerminals(sessionId: ID!): [SessionTerminal!]!`（注释形态对齐 `sessionMessages` :635）、`Mutation.cancelSessionTerminal(sessionId: ID!, terminalId: String!): CancelSessionTerminalPayload!`（注释对齐 `cancelGeneration` :677）；`AcpMessageType` 不扩展（D-2） | 提案 §3.4 |
| `contracts/mcp-forward-redis.md` | 修改 | 通道清单（:138 一带）新增 `session:terminal`（controller-api → agent-api，`type:'update'\|'output'\|'cancel-result'`）与结果键 `session:terminal:cancel:result:{requestId}`（EX 30）；`session:command` 载荷新增 `type:'acp:terminal:cancel'`（白名单字段 `{sessionId, terminalId, requestId}`） | 提案 §3.3 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展：`SessionTerminal` 类型、三枚举、`sessionTerminals` / `cancelSessionTerminal` 双向同现（**先红**，仿既有枚举/字段比对用例 :17-21/:224-254） | F10 |

### 3.2 backend

#### agent-controller / agent-gear（协议适配 + 合并缓冲 + 取消封装）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/adapters/types.ts` | 修改 | ① `AcpAdapterCallbacks`（:114-122）增可选 `onTerminalUpdate(patch: SessionTerminalPatch)` / `onTerminalOutputChunk({terminalId, data})` 回调；② `AcpProtocolAdapter`（:160-186）增 `cancelTerminal(sessionId, terminalId): Promise<{accepted: boolean; errorCode?: string}>` | 提案 §2.3/D1 |
| `packages/agent-controller/src/acp/adapters/v2-adapter.ts` | 修改 | ① `IGNORED_PHASE2_UPDATES`（:51-64）移出 `terminal_update`/`terminal_output_chunk` 两项；② `handleSessionUpdate`（:237 起）在忽略判定（:331-337）之前新增两变体解析归一化：patch 三态保留、`capabilities.cancel` → `cancelable`、`output` 快照、`exitStatus` 有无，经 `onTerminalUpdate`/`onTerminalOutputChunk` 回调上报；③ 新增 `cancelTerminal`：`conn.agent.request(acpV2.methods.agent.terminal.cancel, { sessionId, terminalId })`，`-32602`（未知/已退出/不可取消）映射失败错误码 | 提案 §3.1/F14 |
| `packages/agent-controller/src/acp/adapters/v1-adapter.ts` | 修改 | `cancelTerminal` 恒返回不支持语义；不触发终端回调（v1 无终端流，零回归） | 提案 §6.2 约束 |
| `packages/agent-controller/src/acp/capabilities.ts` | 修改 | `FEATURE_IDS`（:67-89）新增 `terminal.stream`（21→22 项）；`PLATFORM_SUPPORT`/`SOURCE_FIELD`/`AGENT_NOTE` 登记：声明 ⇔ `protocolVersion === 2`（v2 baseline），v1 恒 `unsupported`；单终端 `capabilities.cancel` 不进快照（D-10） | 提案 §6.1 D-7 |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | ① 新增 per-terminal 输出合并缓冲：50ms 时间窗 / 16KiB 字节窗先到先发、单批 ≤64KiB 超限拆批、硬上限 512KiB 丢**最早**字节 + `droppedBytes` 累计、per-terminal 单调 `seq` 分配（参照既有 `agent_message_chunk` 50ms debounce :1140-1158/:1367-1388 模式）；② 上行 `acp:terminal:update`（低频直发）与 `acp:terminal:output`（批次 + seq）；③ `terminal_update.output` 快照 / `exitStatus` / 取消结果到达即刻 flush；④ 处理 `acp:terminal:cancel`（校验本地 `cancelable` → `adapter.cancelTerminal` → `acp:terminal:cancel:result` 回执）；⑤ stop/进程退出/断连时 flush 并清理缓冲（仿 `settlePendingRequests` :470-490） | 提案 §5.1/F3 |
| `packages/agent-controller/src/socketio-client.ts` | 修改 | ① 上行事件 `acp:terminal:update` / `acp:terminal:output` / `acp:terminal:cancel:result`（bridge 经 socket 引用直发，同 `acp:message` 形态）；② 下行 `socket.on('acp:terminal:cancel')`：requestId → bridge 路由（仿 `permissionRequestBridge` :935-948/:1962-1983 模式），bridge 缺失时回失败回执 | 提案 §3.2/F4 |
| `packages/agent-controller/src/acp/__fixtures__/fake-v2-agent.mjs` | 修改 | 新增终端场景 prompt 关键字（`terminal-stream`）：`terminal_update` 创建/patch/`exitStatus` + `terminal_output_chunk` 连发（含切断 UTF-8/ANSI 块）；`terminal/cancel` accept / `-32602` reject 两个应答变体；既有 `unknown-updates` 场景（:283-294）保持向后兼容 | 提案 §9/F13 |
| `packages/agent-controller/src/acp/adapters/adapters.test.ts` | 修改 | 「静默忽略」断言翻转（:102/:148-175）：两终端变体从丢弃断言改为「解析上报」断言 + patch 三态归一化 + `-32602` 错误映射（T-TSA1~4） | F1 |
| `packages/agent-controller/src/acp/dual-stack.integration.test.ts` | 修改 | :215-227 断言翻转 + fake-v2-agent 终端流端到端（创建→chunk→exit / 取消 accept / reject）（T-TSI1~3） | F1/F13 |
| `packages/agent-controller/src/acp/bridge.test.ts` | 修改 | 终端缓冲 T-TSB1~6（合并窗/字节窗/拆批/丢弃与 droppedBytes/seq 单调/快照与退出即刷） | 提案 §5.1 |
| `packages/agent-controller/src/acp/capabilities.test.ts` | 修改 | 22 项断言回填（T-TSC1~2） | D10 |
| `packages/agent-controller/src/socketio-client.test.ts` | 修改 | 终端事件收发形态 + `acp:terminal:cancel` requestId 路由与回执（T-TSS1~2） | F4 |

#### controller-api（持久化 + 事件路由 + 取消链路）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/models/session-terminal.ts` | 新增 | `SessionTerminal` Mongoose 模型（提案 §4.1 全字段：`sessionId`(index)/`terminalId`/`toolCallId`/`command`≤2000/`cwd`≤2048/`size{cols,rows}`/`status` 默认 running/`exitCode`/`signal`≤64/`cancelState` 默认 none/`cancelable`/`outputSnapshot`/`outputTruncated`/`outputBytes`/`seq` + timestamps）；索引 `{sessionId:1, createdAt:1}`、`{sessionId:1, terminalId:1}` unique；**无 userId/tenantId，不挂租户插件**（同 `acpmessages`） | 提案 §4.1 |
| `servers/controller-api/src/services/acp-persistence.ts` | 修改 | 新增终端持久化面（唯一写方）：`upsertTerminalPatch`（patch 三态 upsert，仿消息快照 upsert 先例 acp-session-manager.ts:509-539）、`appendTerminalOutput`（批次追加 + 尾窗截断 256KiB + `outputBytes`/`seq` 累计 + `output` 快照全量替换分支）、per-terminal 刷写缓冲（≥64KiB / ≥2s / 状态事件即刷；`exitStatus` 与取消结果立即刷）、`publishTerminal(update/output/cancel-result)` → `session:terminal`（`publish` + `_meta.traceparent`）、`linkToolCall`（后到先补）；同 sessionId 写入 per-key 串行（落库序 = 推送序，backend-rules 并发口径） | 提案 §4.1/§5.2/F6 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | ① 终端事件入口 `handleControllerTerminalUpdate/Output`：`sessionId` 归属校验（`sessionBelongsToController` :780-786，同 `mcp:request` 先例，不属则拒绝并计数）+ ingress 钳制（单 chunk base64 ≤256KiB 超限丢弃计数、单批 ≤64KiB、`command/cwd/signal` 截断 2000/2048/64 后入库）；② 取消路由 `cancelSessionTerminal({requestId, sessionId, terminalId})`：`cancelState` 置 pending（upsert + 推送）→ 定向 emit `acp:terminal:cancel` 到该会话 `controllerSocket`；③ `handleTerminalCancelResult`：`pending → accepted/failed` CAS、写结果键 `session:terminal:cancel:result:{requestId}`（EX 30，仿 `fs:browse:{requestId}` 先例）、发布 `session:terminal`（update + cancel-result）；④ `processControllerMessage` 内 `tool_call`/`tool_call_update` 内容含 `{type:'terminal'}` 引用时 `linkToolCall` 回填 | 提案 §3.2/§3.7/F5 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | `acp:terminal:update` / `acp:terminal:output` 注册（高频豁免逐条 span，加入 :66-67 豁免清单，入口开 1 个 span 记 `messaging.batch.message_count`）；`acp:terminal:cancel:result` 走 `onEvent`（仿 `acp:set-config-option:result` :535） | 提案 §7.3 |
| `servers/controller-api/src/services/session-command.ts` | 修改 | ① `SessionCommandPayload`（:25-73）增 `acp:terminal:cancel` 白名单字段 `{sessionId, terminalId, requestId}`（逐字段 typeof/长度校验，仿 harness-login-manager :184-191）；② `dispatchCommand`（:163-246）新分支（仿 `handleAcpCancel` :468-474）→ `acpSessionManager.cancelSessionTerminal` | 提案 §3.3/F7 |
| `servers/controller-api/src/services/acp-session-sync.ts` | 修改 | `acp:load-session` 回放路径：回放流 `terminal_update` 落 `SessionTerminal`、`terminal_output_chunk` 不逐块落库直接并入快照（提案 §5.4 历史导入口径，D-11） | 提案 §5.4 |
| `servers/controller-api/src/services/session-terminal.test.ts`（+ `acp-persistence` 终端用例） | 新增/修改 | T-TSP1~4 / T-TSM1~3 单测（见 §5） | TDD |

#### agent-api（查询 + 取消 Mutation + SSE）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/session-terminal.ts` | 新增 | `sessionterminals` 只读镜像模型（与 controller-api 同形，双服务同 PR，同 `acp-message.ts` 双写先例） | 提案 §4.1 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | `sessionTypeDefs` 增提案 §3.4 全量（三枚举 + `SessionTerminal` + `CancelSessionTerminalPayload` + `extend type Query.sessionTerminals` + `extend type Mutation.cancelSessionTerminal`） | 提案 §3.4 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | ① `sessionTerminals` resolver（归属校验同 `sessionMessages` :194-207，只读留档会话允许）；② `cancelSessionTerminal` resolver（错误白名单 `SESSION_WRITE_ERROR_WHITELIST` 逐字透传口径同 `cancelGeneration` :604-626；业务失败一律走 payload `success:false + errorCode`，不抛 GraphQL error） | 提案 §3.6/F8 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `getSessionTerminals(sessionId, userId)`：`SessionTerminal.find({sessionId}).sort({createdAt:1})` + `mapTerminal` 投影归一化（`size` 空对象 → null，规避 Mongoose nested `{}` 物化陷阱，D-4）；② `cancelSessionTerminal(sessionId, terminalId, userId)`：归属校验 + `assertControllerWritable`（:340-353，只读六场景拒绝文案逐字）+ 预检（不存在/已退出/不可取消 → 对应 errorCode）→ requestId `terminalcancel_*` → `publish('session:command', {type:'acp:terminal:cancel', ...})` → 轮询结果键（200ms × 50 = 10s，仿 `fs:read-file` 轮询先例 resolvers/session.ts:31-96）→ 映射 `CancelSessionTerminalPayload`；③ `delete()`（:1480-1485）连带 `SessionTerminal.deleteMany({ sessionId })`（同 `acpmessages` 口径） | 提案 §3.6/§3.7/F8 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | 每连接订阅增订 `session:terminal`（sessionId 过滤，仿 :118-133）：`type:'update'` → SSE `terminal:update` 直发（首连不推，历史走查询）；`type:'output'` → **100ms 合并窗口**（per-connection per-terminalId 缓冲定时 flush）→ SSE `terminal:output`（seq/chunks 原样）；`type:'cancel-result'` 并入 update 语义 | 提案 §3.5/D5 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 双写守卫（见 §3.1，**先红**） | F10 |

#### admin-api（零改动）

无改动。理由：本能力不触达 admin-api 独占写集合（`billing`/`authproviders`/`harnessconfigs`/`cloudhostspecs`/`cloudworkloads`），无计费、无管理面诉求（提案 §1.3 范围外）。

#### cloud-controller（零改动）

无改动。理由：终端流经 controller-api 标准 Socket.IO 连接承载，与云电脑 `/worker` 工作负载/升级通道无关（提案 §2.1 架构图无 cloud-controller 参与）。

### 3.3 frontend

#### agent-web（增量渲染 + 终端卡片 + SSE 消费）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `GET_SESSION_TERMINALS`（`sessionTerminals(sessionId)` 全量快照，字段含 output/seq/outputBytes/outputTruncated/cancelState/cancelable/exitCode/signal） | 提案 §3.4 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | `CANCEL_SESSION_TERMINAL`（形态对齐 `CANCEL_GENERATION` :270-272 + payload 字段） | 提案 §3.4 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | `pnpm run graphql:codegen` 再生成（禁止手改） | frontend-rules |
| `apps/agent-web/src/lib/terminal-stream-buffer.ts` | 新增 | 增量流式缓冲（`@xterm/headless` 常驻实例）：`appendBytes(Uint8Array)` 逐块 base64 解码按序写入（保留 parser 状态，正确处理切断 UTF-8/ANSI）、`replaceSnapshot(bytes)` 全量替换（reset + write）、seq 水位去重与缺口标记、`droppedBytes`/截断提示行、异常降级 `stripTerminalSequences` 纯文本追加（不 reject 不崩溃）；**既有 `terminal-buffer.ts` 零触碰**（D-6） | 提案 §5.5/D3 |
| `apps/agent-web/src/lib/status-matrix.ts` | 修改 | 新增 `TERMINAL_STATUS_MATRIX` 单源词表：运行中=进行中（primary）/ 已完成=成功（success）/ 失败或退出码非 0=危险（destructive）/ 已取消=警告（warning，**UI 派生** `cancelState=accepted && status=exited`，D-8 口径）；组件禁止第二套映射 | ui-ux-standards §3.2/§3.3 |
| `apps/agent-web/src/components/session/TerminalCard.tsx` | 新增 | 终端卡片：标题行（命令文本、工作目录、状态徽标、退出码/信号，长命令/cwd `truncate`+`min-w-0` 溢出防御）；输出区（`--terminal-bg` 固定深色表面、自动滚动跟随、上滚暂停 + 「回到底部」、截断提示、`droppedBytes` 提示）；操作区（运行中且 `cancelable` 时「停止」按钮，请求中/失败重试态反馈，全中文文案） | PRD 3.4/功能点 1~3 |
| `apps/agent-web/src/components/session/ContentBlockRenderer.tsx` | 修改 | `{type:'terminal'}` 分支（:131-140）由占位升级为内嵌 `<TerminalCard>`（按 `terminalId` 关联终端数据；无数据时保留占位降级） | PRD 功能点 5 |
| `apps/agent-web/src/components/session/MessageList.tsx` + `group-messages.ts` | 修改 | 无 `toolCallId` 的终端按 `createdAt` 归并进消息时间线渲染独立 `<TerminalCard>`（仿 `InteractionCard` 归并区 :526 同刻规则）；`MessageGroup` 联合类型增 `terminal` 分组 | PRD 功能点 5 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① 挂载 `GET_SESSION_TERMINALS` 基线查询（刷新/历史还原）；② SSE 分支链（:458-623）增 `terminal:update`（全量替换卡片状态）/ `terminal:output`（按 seq 水位去重追加；缺口或 `droppedBytes>0` 触发快照重建 + 提示）；③ 终端状态归并与下发 | 提案 §5.4/§5.5 |
| `apps/agent-web/src/hooks/useSessionStream.ts` | 修改 | `switch (data.type)`（:52-67）增 `terminal:update` / `terminal:output` 分支（节点活动视图同口径） | 提案 §3.5 |
| `apps/agent-web/src/lib/__tests__/terminal-stream-buffer.test.ts` 等 | 新增/修改 | T-TSW1~5 单测 + TerminalCard 组件测试 + T-TSWB1~3 browser 测试（见 §5） | TDD |

#### admin-web（零改动）

无改动。理由：管理后台无会话终端场景（PRD 目标用户与页面均在 agent-web 会话详情页）。

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 迁移 | **零迁移脚本**：`sessionterminals` 为全新集合，索引走 schema 声明（Mongoose autoIndex，同 `acpmessages` 口径）；无存量回填（§6） |
| 部署 | 无新增服务/端口/入口；全部经既有 WS/Redis/SSE 鉴权链路；发布顺序见 §7.1 |
| Aspire | 编排零变更（无新容器、无新 env 注入） |
| 日志 | `component: 'terminal-stream'`（pino 契约口径）：chunk/批次细节 `debug`（`chunkCount`/`droppedBytes`）；终端生命周期（首见/退出/取消发起/取消结果）`info` 各至多一次；**终端输出/命令文本零日志**（脱敏红线）；`error.message` 脱敏截断 ≤200 |
| 链路 | 终端事件入口与取消链路入口各 1 个 span，批次记 `messaging.batch.message_count`；**不逐 chunk 开 span**（common-rules 高频禁令） |
| 指标 | 合并批次数、丢弃字节数、持久化刷写次数/字节、取消成功率与超时数、SSE 下发速率（埋点位置按提案 §7.3） |
| 环境变量 | **零新增**（D-12；合并窗/超时/上限取代码常量对齐提案 §4.2/§5） |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/session-terminal.test.ts` | 新增 | API-TS* 全量用例（范围/环境/数据准备/断言/失败判定见独立 spec [[20261206-feat-acp-terminal-stream-api-spec.md]]） | 提案 §9 |
| `tests/api/src/controller-api/` fake controller 终端扩展 | 修改/新增 | fake controller 终端事件发射 helper（`acp:terminal:update`/`output` 序列构造，含切断 UTF-8/ANSI 块）与 `acp:terminal:cancel` 应答变体（accept / `-32602` reject / 不应答 / `startDelayMs` 延迟）；对齐 `session.test.ts:2263-2369` fake controller 样板 | api-spec §2.3 |
| `tests/e2e/src/session-terminal.spec.ts` | 新增 | E2E-TS1 流式渲染黄金路径（终端卡片实时追加 + 滚动跟随）与 E2E-TS2 取消闭环（停止 → 已取消/退出信息）共 ≤2 条（`isolated` project） | frontend-testing-architecture L4 精简口径 |
| 既有套件 | 回归 | `tests/api` 全量 + `packages/agent-controller` 单测/集成 + `servers/*` 单测 + `tests/e2e` 相关 spec 全绿（§5 回归行） | PRD §4.3 零回归 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`graphql/schemas/session.test.ts` T-TSSEQ1）→ Phase 0 先红（schema 未改即红）。
  - 协议面（T-TSA\*/T-TSB\*/T-TSC\*/T-TSS\*）→ Phase 1 先红：`adapters.test.ts` 现有「静默忽略」断言翻转为「解析上报」红、合并缓冲/seq/丢弃策略红、22 项能力红。
  - 持久化与路由（T-TSP\*/T-TSM\*/T-TSCMD\*）→ Phase 2 先红：patch 三态 upsert、尾窗截断、刷写粒度、归属拒绝、cancelState CAS、结果键。
  - 查询/取消/SSE（T-TSG\*）→ Phase 3 先红：归属/只读拒绝、预检错误码、超时 `CANCEL_TIMEOUT`、SSE 100ms 合并。
  - 前端（T-TSW\*/T-TSWB\*）→ Phase 4 先红：增量保真写入、快照替换、滚动锁、按钮态机、溢出防御。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试（如 `terminal-stream-buffer` 先落单终端单流，多终端归并后置）。
- **重构**：全绿后收敛单一来源——wire→canonical 归一化收口 v2 适配器、尾窗截断纯函数单测锁定、状态徽标词表单源（`TERMINAL_STATUS_MATRIX`）、SSE 事件分发收口。**RED 状态不重构。**
- **状态语义演进回填断言**（common-rules Test Pitfalls）：能力快照 21→22 后全局检索「21 项」/`FEATURE_IDS` 长度断言与契约措辞逐一回填（F2 清单）；`adapters.test.ts`/`dual-stack.integration.test.ts` 的「静默容忍」断言全部翻转（F1）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐」同步领域模型（黑板产物「领域模型变更」所列 5 文件），实现期**以代码为准回写**（把预对齐标注核对为代码事实，字段/事件名与实现逐字核对）：

- **50-会话与交互**（`00-上下文概览.md` + `01-聚合与实体.md`）：`SessionTerminal` 字段级明细、patch 三态、输出双写入与尾窗截断、`status`/`cancelState` 双维、「已取消」UI 派生、领域事件 `acp:terminal:*` / `session:terminal` / SSE `terminal:*` → 按实现逐字核对回写。
- **30-控制器**（`00-上下文概览.md`）：能力快照 22 项 `terminal.stream`（声明 ⇔ `protocolVersion === 2`）、v2 适配器终端封装、单终端 `capabilities.cancel` 由 `SessionTerminal.cancelable` 运行期承载 → 按实现回写。
- **01-通用语言-术语表.md / 02-上下文地图.md**：`SessionTerminal` 术语、§3.7 只读终端流上报与取消链路时序、集成事件清单（`session:terminal`、SSE `terminal:*`）→ 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **TS**（terminal stream）：`T-TS*` 单测 / `API-TS*` API 集成 / `E2E-TS*` E2E；已检索与存量 `T-TB`（terminal-buffer）等编号空间无冲突（F16）。方法组合沿用「fake v2 agent 协议字节流 + fake controller 全链路 stub + 真实 Mongo/Redis」分层覆盖（Test Pitfalls）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 单测（adapters） | T-TSA1 | `terminal_update` patch 三态归一化 | 省略不变 / null 清除 / 值替换逐字；首见 terminalId 即创建；`capabilities.cancel`→`cancelable` |
| 单测 | T-TSA2 | `terminal_output_chunk` 字节保真 | 逐块 base64 解码按序拼接 == 原始字节；切断 UTF-8/ANSI 块不丢字节不乱码；禁止拼接 base64 整体解码 |
| 单测 | T-TSA3 | `terminal/cancel` 与 `-32602` 映射 | 未知/已退出/不可取消 → 失败错误码；接受 ≠ 进程已停语义 |
| 单测 | T-TSA4 | v1 与未知变体零回归 | v1 `cancelTerminal` 恒不支持；`plan_removed` 等其余 Phase 2 变体维持静默忽略 |
| 单测（bridge 缓冲） | T-TSB1~2 | 合并窗触发 | 50ms 时间窗 / 16KiB 字节窗先到先发；单批 ≤64KiB 超限拆批保序 |
| 单测 | T-TSB3 | 有界丢弃 | 512KiB 硬上限丢**最早** + `droppedBytes` 累计；不阻塞事件循环/消息流 |
| 单测 | T-TSB4 | seq 语义 | per-terminal 单调递增；快照/退出/取消结果即刻 flush |
| 单测 | T-TSB5 | 取消处理 | `cancelable=false` 本地拒；`acp:terminal:cancel:result` 回执形态 |
| 单测 | T-TSB6 | 生命周期清理 | stop/断连 flush + 缓冲清理（零泄漏） |
| 单测（capabilities） | T-TSC1~2 | 22 项能力 | `terminal.stream` v2 `supported` / v1 `unsupported`；快照顺序 == `FEATURE_IDS`；「21 项」断言全量回填 |
| 单测（socketio-client） | T-TSS1~2 | 事件收发 | 上行三事件载荷形态；`acp:terminal:cancel` requestId 路由到 bridge、bridge 缺失回失败 |
| 单测（fake-v2-agent 集成） | T-TSI1~3 | 端到端 wire | 创建→chunk 连发→exitStatus 全链路；取消 accept / `-32602` reject 两变体 |
| 单测（controller-api） | T-TSP1 | patch upsert 三态 | 省略/null/值逐字；unique `{sessionId, terminalId}` 不串会话 |
| 单测 | T-TSP2 | 双写入语义 | `output` 快照全量替换（重建尾窗）vs chunk 追加 |
| 单测 | T-TSP3 | 尾窗截断 | 256KiB 尾部保留 + `outputTruncated` + `outputBytes` 全量累计 |
| 单测 | T-TSP4 | 刷写粒度 | ≥64KiB / 2s / 状态事件先到先刷；退出与取消结果立即刷 |
| 单测 | T-TSM1 | 归属校验 | 伪造 sessionId（非本 controllerSocket）拒绝并计数 |
| 单测 | T-TSM2 | ingress 钳制 | chunk base64 >256KiB 丢弃计数；`command/cwd/signal` 截断 2000/2048/64 后入库 |
| 单测 | T-TSM3 | 取消收敛 | `cancelState` CAS（pending→accepted/failed 防回退）；结果键 EX 30 |
| 单测（session-command） | T-TSCMD1~2 | 白名单分支 | `acp:terminal:cancel` 分发；非法/超长载荷丢弃 |
| 单测（agent-api） | T-TSG1 | 归属与只读 | 他人会话拒绝；只读留档会话查询允许、取消拒绝（文案逐字） |
| 单测 | T-TSG2 | 预检错误码 | 不存在/已退出/不可取消 → 对应 errorCode（跨会话伪造 = `TERMINAL_NOT_FOUND`） |
| 单测 | T-TSG3 | 回执等待 | 10s 超时 `CANCEL_TIMEOUT`；迟到 result 幂等收敛不覆盖；重复取消零二次副作用 |
| 契约双写 | T-TSSEQ1 | schema 双写守卫 | 契约↔`schemas/session.ts` 双向同现（先红） |
| 前端（unit） | T-TSW1 | 增量写入保真 | `appendBytes` 切断 UTF-8/ANSI 不乱码；parser 状态跨块保留；多字节码点在 base64 批次内部切分仍完整还原 |
| 前端 | T-TSW2~3 | 快照替换 / seq 去重 | `replaceSnapshot` reset+write；重复 seq 去重、缺口标记；`skipIfAhead` 防止旧快照覆盖实时流 |
| 前端 | T-TSW4 | 降级渲染 | 初始化失败/非法序列 → `stripTerminalSequences` 纯文本，不 reject 不崩溃 |
| 前端 | T-TSW5 | 滚动锁 | 默认贴底跟随；上滚暂停 + 「回到底部」恢复；输出区可键盘聚焦 |
| 前端（hook） | T-TSW-H1~11 | 基线与取消状态机 | 快照水位/同 seq 纠错；重连基线（静默结束）覆盖；慢返回旧基线不回退；缺口节流 refetch；取消成功/失败/异常映射 |
| 前端（browser） | T-TSWB1 | 终端卡片交互 | 停止按钮态机（可用/请求中/失败重试/隐藏）；「已取消」派生态展示 |
| 前端 | T-TSWB2 | 溢出防御 | 长命令/cwd 窄视口 `expectNoHorizontalOverflow`；`grid-cols-1`+`min-w-0` 三件套 |
| 前端 | T-TSWB3 | 大输出流畅性 | 高频追加渲染不冻结；截断提示可见 |
| 前端 | T-TSWB4 | 持续大输出/滚动预算 | scrollback≈4500 行下读画面 <30ms（旧全量遍历 ≈130ms）；20 轮追加+重绘平均 <40ms；真实上滚暂停与恢复贴底 |
| API 集成 | API-TS\* | 见独立 spec | [[20261206-feat-acp-terminal-stream-api-spec.md]] §4 |
| E2E | E2E-TS1 | 流式渲染黄金路径 | 终端卡片实时追加 + 自动滚动/暂停跟随（`isolated`） |
| E2E | E2E-TS2 | 取消闭环 | 停止 → 请求中 → 已取消/退出信息展示（`isolated`） |
| 回归 | 既有全量 | 零回归 | ACP v1 会话 / 不支持终端流 Agent 无终端卡片、`terminal-buffer.ts` 工具调用静态渲染逐字不变、终端事件零 `acpmessages` 写入（`acp-websocket.test.ts`、`session.test.ts`、`dual-stack.integration.test.ts`、`TerminalOutput.test.tsx` 全绿） |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261206-feat-acp-terminal-stream-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与迁移执行顺序：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `sessionterminals`（全新） | controller-api 唯一写方 / agent-api 只读镜像 | 不存在 | 提案 §4.1 全字段（`sessionId`/`terminalId`/`toolCallId`/`command`/`cwd`/`size`/`status`/`exitCode`/`signal`/`cancelState`/`cancelable`/`outputSnapshot`/`outputTruncated`/`outputBytes`/`seq` + timestamps）；索引 `{sessionId, createdAt}`、`{sessionId, terminalId}` unique；无 userId/tenantId 不挂租户插件 | 无（新集合 autoIndex） |
| `acpmessages` | 不变 | 不变 | **零触达**：终端事件不写 `acpmessages`，`AcpMessageType` 不扩展（D-2） | 无 |
| `sessions` | 不变 | 不变 | 零触达（无新字段） | 无 |

**迁移执行顺序**：**无迁移脚本**。`sessionterminals` 为全新集合、唯一索引走 schema 声明（Mongoose autoIndex，同 `acpmessages` 先例），无存量回填 → 迁移阶段零步骤、零回滚脚本。实现内执行顺序：① 双服务模型同形落地（controller-api + agent-api 同 PR）→ ② controller-api 写路径（持久化 + 事件路由）→ ③ agent-api 读路径（查询/取消/SSE）→ ④ 会话删除连带清理接线（`SessionTerminal.deleteMany`，同 `acpmessages` 口径）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 三文件与实现双写全等，T-TSSEQ1 先红后绿）；全量单测 + `pnpm run build` + `pnpm run lint` + `pnpm run graphql:check` 全绿。
2. **发版顺序**（向后兼容，逐个发布）：
   1. **controller-api**（`sessionterminals` 写路径 + `acp:terminal:*` 事件路由 + 取消路由/结果键；旧 agent-gear 不发事件即零行为）；
   2. **agent-api**（`sessionTerminals` / `cancelSessionTerminal` / SSE `terminal:*`；无数据时返回空列表，零行为）；
   3. **agent-gear**（v2 终端解析上报 + 合并缓冲 + `terminal/cancel`；对旧 controller-api 的新事件被静默忽略，零报错）；
   4. **agent-web**（终端卡片 + 增量渲染 + SSE 消费；无终端数据时无卡片）。
3. **无灰度开关**：能力由 Agent 上报驱动（无上报即无卡片，天然惰性）；ACP v1 与不支持终端流的 Agent 路径零行为变化（PRD 零回归红线）。回滚止损即版本回退（§7.2）。
4. **验证冒烟**：① fake v2 agent 会话内终端卡片实时流式渲染（ANSI/进度条/退格覆盖正确）；② 点击「停止」数秒内状态更新为已取消/已退出并展示退出信息；③ 高频大输出下界面不冻结、超限截断提示可见；④ 刷新页面还原终端状态与输出快照；⑤ ACP v1 会话与既有工具调用终端输出展示逐字不变。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-gear → agent-api → controller-api（与发布相反）。
- **交叉兼容**：任意单版本回退均安全——旧 controller-api 忽略 `acp:terminal:*` 未注册事件；旧 agent-gear 不发终端事件（无卡片）；旧 agent-web 无消费分支（SSE 事件被 default 分支 warn 忽略）；旧 agent-api 无查询字段（前端不请求）。
- **数据兼容**：`sessionterminals` 集合回退后无人读写，留库无害（不删，保留回看现场）；无 schema 变更面（零触达存量集合）→ 无数据回滚负担。
- **运行期止损**：无独立开关（D-12）；如需紧急静默，回退 agent-gear 即切断上报（卡片停止增长，存量终端快照仍可查看）。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'terminal-stream'`；chunk/批次细节 `debug`（`chunkCount`/`droppedBytes`/`seq`）；终端生命周期（首见/退出/取消发起/取消结果）`info` 各至多一次；错误进 `err`；**终端输出、命令文本、`_meta` 一律不进日志**（脱敏红线），`error.message` 截断 ≤200。
- **指标口径**（提案 §7.3）：合并批次数、丢弃字节数、持久化刷写次数/字节、取消成功率与 `CANCEL_TIMEOUT` 数、SSE 下发速率。
- **告警口径**：① `droppedBytes` 突增（Agent 输出超过 512KiB 缓冲承载，核对是否有失控命令）；② `CANCEL_TIMEOUT` 频发（Agent `terminal/cancel` 实现异常或控制器链路拥塞）；③ 持久化刷写积压/失败（Mongo 写入异常）；④ 终端事件归属拒绝计数突增（伪造/串会话探测）。
- **不变量看护**：终端输出/命令零日志；`terminalId` 严格会话内生效（跨会话伪造 = `TERMINAL_NOT_FOUND` 不泄露存在性）；SSE/GraphQL 出参仅对会话归属用户可见。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 合并窗 50ms/16KiB、缓冲 512KiB、批次 64KiB、尾窗 256KiB、刷写 2s/64KiB、取消等待 10s、结果键 TTL 30s、SSE 合并 100ms 均取代码常量（提案 §4.2/§5 冻结值，D-12）；如后续需运行期调整再按 UPPER_SNAKE_CASE 补 env |
| `MONGODB_URI` / `REDIS_URL` | controller-api / agent-api | 复用 | — | `sessionterminals` 持久化 / `session:command`·`session:terminal`·结果键通道 |
| `OTEL_*` | 全部 | 复用 | — | 可观测性导出（未设 `OTEL_EXPORTER_OTLP_ENDPOINT` 零外发） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `IGNORED_PHASE2_UPDATES` 共 12 项（`v2-adapter.ts:51-64`），`terminal_update`/`terminal_output_chunk` 在 :55-56 被 :331-337 静默丢弃；翻转锚点：`adapters.test.ts:102/148-175`（「silently ignores」断言）与 `dual-stack.integration.test.ts:215-227` |
| F2 | `FEATURE_IDS` 现 21 项（`capabilities.ts:67-89`，尾项 `providers.manage`）→ +`terminal.stream` = 22；快照经 `bridge.buildInitializedPayload`（:1068-1124）→ `socketio-client.buildAcpInitResult`（:82-100）上行 |
| F3 | bridge 已有 `agent_message_chunk` 50ms debounce 合并（:1140-1158/:1367-1388）可作终端缓冲参照，但无大小上限、无 per-terminal 缓冲；per-session 串行仅覆盖 prompt 输入（`inputQueue` :254-258），出站事件无排队层 |
| F4 | socketio-client 无任何 `acp:terminal:*` 事件；`acp:cancel` 无回执（:1369-1374）；requestId→bridge 路由先例 = `permissionRequestBridge`/`elicitationRequestBridge`（:935-948/:1962-1983） |
| F5 | controller-api `acp:message` 直接 `socket.on` 且仅 `authenticated` 门禁（`socketio.ts:512-515`）；归属校验 helper `sessionBelongsToController`（`acp-session-manager.ts:780-786`，`mcp-relay.ts:72` 先例）；高频豁免 span 清单在 `socketio.ts:66-67` |
| F6 | `acp-persistence.ts` 单条 `AcpMessage.create`（:7-26），无批量落库先例；最贴近的分片累积形态是 `acp-session-sync.ts` `loadAccumulators`（:225-241）；`messageQueues` per-session Promise 串行链（`acp-session-manager.ts:146-149/:404-418`）保证「落库→推送」顺序 |
| F7 | `session-command.ts` `dispatchCommand` if/else-if 白名单分支（:163-246），`acp:cancel` 分支 :468-474；结果键 EX 30 先例 `fs:browse:{requestId}`（`folder-browser.ts:72,77`）；白名单/截断/结果键写法最佳先例 `harness-login-manager.ts`（:76-83/:184-191/:288-291） |
| F8 | agent-api `sessionMessages`/`cancelGeneration` resolver（`resolvers/session.ts:194-207/:604-626`，错误白名单 :28-29）；`assertControllerWritable`（`services/session.ts:340-353`）；轮询等待先例 `fs:read-file` 500ms×30（`resolvers/session.ts:31-96`）与 `waitForStopAck`（`session.ts:1490-1501`）；会话删除连带删（`session.ts:1480-1485`） |
| F9 | `session-sse.ts` 每连接 Redis 订阅 + sessionId 过滤（:118-133）；**无合并窗口先例**（100ms 合并为新增机制）；现有 SSE type：heartbeat/history/status/message/ready/mode:changed/model:changed/auth:required/title:changed/auth:changed/session_error/protocol-version-mismatch |
| F10 | 契约双写守卫 `graphql/schemas/session.test.ts` 直读 `contracts/agent-session.graphql` 比对（:17-21）；`agent-session-websocket.md` §2.7 :348 现行「静默容忍」条款列出两终端变体（需翻转）；`mcp-forward-redis.md:138` 通道清单需补 `session:terminal` 与结果键 |
| F11 | 前端 `terminal-buffer.ts`：`renderTerminalOutput` 全量重放（:260-303）、`TERMINAL_MAX_INPUT_CHARS=2M`（:12）、`TERMINAL_MAX_RENDER_LINES=2000`（:14）、`stripTerminalSequences` 降级（:89-101）；60ms 节流在 `TerminalOutput.tsx:15`；`@xterm/headless` 6.0.0 已是依赖；`ContentBlockRenderer.tsx:131-140` 已有 `terminalId` 占位 |
| F12 | `SessionView.tsx` 自建 EventSource 分支链（:458-623）；`useSessionStream.ts` switch（:52-67）；`MessageList.tsx` 滚动跟随机制（`BOTTOM_THRESHOLD=24`、`programmaticScroll`、`ScrollToBottomButton`）；browser 测试基建 `src/test/browser/`（`renderWithProviders`/`VIEWPORTS`/`expectNoHorizontalOverflow`） |
| F13 | tests/api SSE reader 模板 `acp-baseline-fix.test.ts:160-192`；高频连发先例 `session.test.ts:1123-1202`；fake controller 内联样板 `session.test.ts:2263-2369`；`fake-v2-agent.mjs:283-294` 现有 `terminal_update` 场景用非标准字段 `status:'running'`（需改写为标准 patch 形态并保留旧关键字兼容） |
| F14 | SDK `@agentclientprotocol/sdk` 2.12.0 可从 `experimental/v2` 导入 `TerminalUpdate`/`TerminalOutputChunk`/`CancelTerminalRequest`/`CancelTerminalResponse`（`types.gen.d.ts` 显式 re-export）；方法常量 `methods.agent.terminal.cancel`；低层写法 `conn.agent.request(...)` 与现 adapter 一致 |
| F15 | Mongoose nested subdocument 空对象 `{}` 物化陷阱（backend-rules）→ `SessionTerminal.size` 必须归一化；`resolvers/index.ts` 手工枚举合并键 = 类型级 resolver 登记陷阱 |
| F16 | 测试编号空间 `T-TS*`/`API-TS*`/`E2E-TS*` 全仓检索无冲突（存量 `T-TB` 为 terminal-buffer 套件） |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | 终端事件在 agent-gear 内走**专用回调通道**：v2-adapter 归一化后经 `AcpAdapterCallbacks.onTerminalUpdate/onTerminalOutputChunk` 直入 bridge 终端缓冲，**不进** `onUpdate`/`acp:message` 通道；v1 回调缺省不触发 | 落实提案 D-1「终端事件不走 acp:message」；bridge `sessionUpdate` switch（:1134-1184）保持对终端变体零感知，避免混入消息合并逻辑 |
| D2 | `toolCallId` 回填由 **controller-api 持久层**承担：`processControllerMessage` 处理 `tool_call`/`tool_call_update` 内容 `{type:'terminal'}` 引用时 `linkToolCall` 后到先补（terminal 先到 / tool_call 先到双向均收敛） | 提案 §3.1.5「平台侧关联补充」；关联是持久层事实，放 agent-gear 会让 bridge 跨事件关联复杂化且断线丢失 |
| D3 | 取消回执等待器 = **agent-api 轮询 Redis 结果键**（200ms × 50 = 10s，仿 `fs:read-file` 轮询先例）+ controller-api 写结果键 EX 30；不引入进程内事件 waiter | 提案 D-5 要求 10s 同步回执；轮询形态多副本安全、实现最简（`harness:login` 同为轮询等待）；超时 `CANCEL_TIMEOUT` 后终态仍由 `terminal_update` 幂等收敛 |
| D4 | `SessionTerminal.size` 空对象归一化放 **service 层 `mapTerminal` 投影**（返回 plain object `size→null`），不新增类型级 resolver | 规避 `resolvers/index.ts` 登记陷阱（backend-rules Mongoose 陷阱两条）；API 测试覆盖「混合列表 + 消费方真实查询字段」（api-spec §4.3） |
| D5 | SSE `terminal:output` **100ms 合并窗口在 session-sse 每连接处理器内实现**（per-connection per-terminalId 缓冲 + 定时 flush，断线即弃）；`terminal:update` 不合并直发 | 提案 §3.5 明示 100ms 合并；每连接订阅是既有分发机制（F9），合并放该层不动 controller-api 推送语义（Redis 通道无持久化，事件丢失由查询快照兜底） |
| D6 | 前端增量渲染**新建 `terminal-stream-buffer.ts`**（`@xterm/headless` 常驻实例）；`terminal-buffer.ts` 与 `TerminalOutput.tsx` **零触碰** | PRD 零回归红线「ACP v1 与既有工具调用终端输出展示逐字不变」；全量重放与增量流式是两套写入模型，混改风险大于复用收益 |
| D7 | 终端卡片挂载：有 `toolCallId` 的终端内嵌工具调用卡片（`ContentBlockRenderer` `{type:'terminal'}` 引用位升级）；无 `toolCallId` 终端按 `createdAt` 归并消息时间线独立成卡（仿 `InteractionCard` 归并规则）；「已取消」为 UI 派生（`cancelState=accepted && status=exited`） | PRD 功能点 5 + 提案 D-8（不入库第三状态）；时间线归并复用既有交互卡归并机制（`MessageList.tsx:276-283/:526`） |
| D8 | 持久化刷写与截断按提案 §5.2 冻结值落地：尾窗 256KiB（丢头保留尾 + `outputTruncated`）、`outputBytes` 全量累计、刷写 ≥64KiB/2s/状态事件先到先刷、退出与取消结果立即刷；`terminal_update.output` 快照替换重建尾窗并作废其后增量认知 | 提案 D-6 冻结口径；崩溃一致性「最多丢一个刷写粒度，快照自愈」依赖此语义 |
| D9 | ingress 钳制落 **controller-api 终端事件入口**（chunk base64 ≤256KiB 超限丢弃计数、单批 ≤64KiB 超限拆批接收、`command/cwd/signal` 截断 2000/2048/64 后入库） | controller-api「白名单校验 + 截断后入库」不可信载荷防护约束（AGENTS.md）；agent-gear 侧钳制是第一道（512KiB 缓冲），服务端钳制是兜底 |
| D10 | 能力快照 **22 项**：`terminal.stream` 声明 ⇔ `protocolVersion === 2`（v2 终端会话更新属 baseline），v1 恒 `unsupported`；单终端 `capabilities.cancel` **不进快照**（由 `SessionTerminal.cancelable` 运行期承载）；「21 项」断言/措辞全局回填 | 提案 D-7；领域模型 30-控制器已按 22 项预对齐；common-rules「状态语义演进要回填测试断言」 |
| D11 | 历史回放（`acp:load-session`）口径：回放流 `terminal_update` 落 `SessionTerminal`；回放中 `terminal_output_chunk` 不逐块落库、直接并入 `output` 快照（回放以快照语义优先） | 提案 §5.4；回放无实时性诉求，逐块落库徒增写放大 |
| D12 | **零迁移脚本、零新增环境变量**：合并窗/上限/超时取代码常量（提案 §4.2/§5 冻结值）；`sessionterminals` 新集合 autoIndex | 提案 §4 无存量回填需求；常量先于 env（避免配置面膨胀），需要运行期调整时再按规范补 env |
| D13 | 测试命名空间 **TS**：`T-TSA/B/C/S/I/SP/SM/SCMD/SG/SEQ/SW/SWB*`、`API-TS*`、`E2E-TS1/TS2` | F16 已检索无编号冲突；按子域分段便于定位 |

## 9. 命令参考

```bash
# 单测（先红后绿）
pnpm --dir packages/agent-controller test -- --run src/acp/adapters/adapters.test.ts
pnpm --dir packages/agent-controller test -- --run src/acp/bridge.test.ts
pnpm --dir servers/controller-api test
pnpm --dir servers/agent-api test

# 全量单测 / 构建 / lint
pnpm -r test && pnpm -r run build && pnpm -r run lint

# 前端契约与测试（apps/agent-web）
pnpm --dir apps/agent-web run graphql:codegen   # 契约变更后重新生成
pnpm --dir apps/agent-web run graphql:check     # 契约一致性门禁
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
| R1 | SDK v2 终端类型为实验面，升级漂移 | canonical 形态在平台边界冻结，wire→canonical 收口 v2-adapter（D1）；SDK 升级跑 T-TSA\*/T-TSI\* 回归 |
| R2 | 高频 chunk 队头阻塞对话消息 | 独立 `acp:terminal:*` 事件通道（提案 D-1）+ API-TS16 断言「终端高频连发期间消息按序送达」 |
| R3 | 大输出撑库 / UI 冻结 | 三段保护：agent-gear 512KiB 有界缓冲（丢最早 + droppedBytes）、持久化 256KiB 尾窗、前端 2M 字符/2000 行（D-8）；T-TSB3/T-TSP3/T-TSWB3 锁定 |
| R4 | 取消时序竞态（重复取消 / 迟到 `exitStatus` / 超时后结果到达） | `cancelState` CAS 防回退 + `terminal_update` 唯一终态收敛 + 迟到 result 幂等（T-TSG3/API-TS9/TS10） |
| R5 | base64 chunk 切断 UTF-8/ANSI 乱码 | 字节保真链路（D-3 口径：逐块解码按序写入、禁拼接解码）+ 前端 parser 状态保留 + 异常降级纯文本（T-TSA2/T-TSW1/T-TSW4） |
| R6 | 断线/刷新输出丢失被误解为丢数据 | `seq` 水位续流 + 缺口/`droppedBytes>0` 明确提示「输出可能缺失」+ 快照重建（不重传不猜测，API-TS13） |
| R7 | 21→22 能力断言基线腐化 | D10 统一回填（F2 清单）+ T-TSC1 自适应断言快照长度与顺序 |
| R8 | fake 秒回/延迟变体缺失掩盖竞态 | fake controller 提供 `startDelayMs` 与「不应答」变体（api-spec §2.3），时序类用例（API-TS2/TS9）复跑确认非假绿/假红（Test Pitfalls） |
| R9 | SSE 100ms 合并窗口引入事件丢失/乱序 | 合并仅对 `output` 且保 seq 原样、`update` 直发（D5）；API-TS13 断言去重与单调，缺口触发快照重建 |
| R10 | 终端事件不落 `acpmessages` 口径被破坏（消息流污染） | 回归行断言「终端事件零 acpmessages 写入」（§5 回归 + API-TS18）；`AcpMessageType` 不扩展双写守卫 |

回滚：版本回退与交叉兼容见 §7.2；零迁移（§6）无数据回滚负担。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 三文件落地：WS `acp:terminal:*` 4 事件 + §2.7 口径翻转 + SSE `terminal:*`、GraphQL `sessionTerminals`/`cancelSessionTerminal`、Redis `session:terminal`/结果键；双写守卫 T-TSSEQ1 先红后绿）。
- [ ] 功能点 1（实时终端输出流）验收逐条过：ANSI/进度条/退格覆盖平滑实时渲染、按到达顺序无缺行乱序、自动滚动跟随 + 上滚暂停 + 「回到底部」。
- [ ] 功能点 2（终端状态与退出信息）验收逐条过：状态实时更新（运行中→已退出/已取消）、退出码/信号正确展示、终态徽标样式。
- [ ] 功能点 3（交互式中止）验收逐条过：「停止」仅作用目标终端、请求中→已取消/失败反馈、失败原因可理解并可重试、未开放中止能力不展示入口。
- [ ] 功能点 4（大输出与刷新健壮）验收逐条过：高频大输出界面流畅、超限自动截断并提示、刷新/历史回看还原状态与快照、缺失输出不渲染乱码。
- [ ] 功能点 5（终端与工具调用关联）验收逐条过：关联终端内嵌工具调用卡片、无关联终端独立成卡、多终端并行互不串扰。
- [ ] 零回归红线：ACP v1 会话与既有工具调用终端输出展示逐字不变（`terminal-buffer.ts`/`TerminalOutput.tsx` 零触碰 + 既有测试全绿）；不支持终端流 Agent 无空卡片无错误提示；终端事件零 `acpmessages` 写入。
- [ ] TDD 全链路覆盖（§5 矩阵：协议适配/合并背压/取消链路/持久化/前端渲染均有红-绿记录）；API 测试通过（API-TS\*，细则见 api-spec）；E2E 通过（E2E-TS1/TS2）；既有套件全绿为零回归证明。
- [ ] 领域模型同步完成（§4.2 按代码事实核对回写）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #682 验收标准 5）。
- [ ] 上线单就绪（§7 发布顺序/回滚交叉兼容/监控告警/环境变量核对）；日志脱敏红线核对（终端输出/命令零日志）；全量单测 + build + lint + graphql:check 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261206-feat-acp-terminal-stream.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 §6、非功能 §7、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261206-acp-terminal-stream.md]]（功能点 1~5、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261206-feat-acp-terminal-stream-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#682](https://github.com/Deliay/z-agent-gear/issues/682)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）；主 PR：[Deliay/z-agent-gear#711](https://github.com/Deliay/z-agent-gear/pull/711)（`feature/20261206-acp-terminal-stream` → `main`）
- 关联 Contract：`contracts/agent-session-websocket.md`（修改）、`contracts/agent-session.graphql`（修改）、`contracts/mcp-forward-redis.md`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/plan/20261204-feat-acp-providers-gateway.md`（Phase 2 · providers/*，同期方案）、`20261104-feat-tool-call-terminal-rendering.md`（工具调用终端输出渲染）、`20260803-feat-acp-v1-completion.md`（ACP v1 能力面）
