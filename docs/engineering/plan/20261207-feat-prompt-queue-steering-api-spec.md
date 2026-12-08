---
description: 会话消息队列（Prompt Queue）与运行中纠偏（Steering）（#720）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖队列入队与管理（API-PQ1~6）、轮次结束 FIFO 派发（API-PQ7~11）、Steering（API-PQ12~15）、崩溃恢复与并发（API-PQ16~18）、权限与边界（API-PQ19~21）、查询与 SSE（API-PQ22~25）、中断恢复与多租户上下文（API-PQ26~27）
type: Permanent
---

# 会话消息队列与运行中纠偏 - API 集成测试 Spec（spec-prompt-queue-steering-api）

**功能名称**: 会话消息队列（Prompt Queue）与运行中纠偏（Steering）（Issue #720）
**关联 PRD**: [[../../product/draft/20261207-prompt-queue-steering.md]]
**关联实现计划**: [[20261207-feat-prompt-queue-steering.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-07
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261207-prompt-queue-steering`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`）

> 本 spec 是 [[20261207-feat-prompt-queue-steering.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/session-queue.test.ts`（fake controller 队列扩展见实现计划 §3.5）落地全部用例。
> 契约口径以 [[../proposals/20261207-feat-prompt-queue-steering.md]] §3 与 `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md` 为准（错误码、枚举取值与文案**逐字**断言）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 队列入队与管理 | GraphQL `enqueueSessionPrompt` / `updateQueuedPrompt` / `removeQueuedPrompt` / `steerSession` → Mongo `sessionqueuedprompts` 文档 + `session:queue`（`event:'changed'`）→ SSE `queue:changed` | 功能点 1（运行中入队）、功能点 2（可视化管理） |
| 轮次结束 FIFO 派发 | fake controller 发 `acp:prompt:complete` / `acp:session:state(idle)` → `session:status {promptCompleted}` → 派发器 CAS 认领 → `session:message`（input）→ fake 收 `acp:message` | 功能点 4（自动顺序消费） |
| Steering 链路 | `steerSession` → `session:command acp:cancel`（fake 捕获）→ `idle` 边沿 → STEER 优先续发；超时兜底 `queue:error(steer_timeout)` | 功能点 3（运行中纠偏） |
| 崩溃恢复与并发 | 预置 `DISPATCHING` 滞留文档（± 幂等键）→ 派发器入口滞留自愈；`dispatchInFlight` 门控连点/并发 | 功能点 4（不重复、不乱序）、异常表「连点继续发送仅发一条」 |
| 恢复与显式派发 | `dispatchQueuedPrompt`（继续发送）幂等、`removeQueuedPrompt` 清空；**resume 恢复后仅 `DISPATCHING` 滞留复查、绝不自动派发 `PENDING`** | 功能点 5（中断与恢复） |
| 多租户后台上下文 | 无请求 ALS 的 `idle` 边沿派发/复查在团队工作区（共享 Controller/云电脑/工作组）下的可写判定（`runWithWorkspace` 还原） | 功能点 6（权限与边界）、多租户隔离 |
| 查询与鉴权 | GraphQL `Session.queuedPrompts` / `queuedPrompt` + 归属/只读/上限权限矩阵 + 会话删除级联 | 功能点 6（权限与边界） |
| 既有回归面 | `session.test.ts`（含 :427-482 启动前排队补发）、`session-readonly.test.ts`、`cancelGeneration` 相关既有套件全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（`QueuedPromptBar` 折叠/编辑弹窗/按钮态、`InputBox` 键位、toast 分流）——由前端单测 `T-PQW*` / browser `T-PQWB*` 与 E2E `E2E-PQ1/2` 覆盖（实现计划 §5）。
- agent-gear `bridge.inputQueue` 防重入内部行为与 `prompt.midRunInject` 能力协商 wire——单测 `T-PQC*` 与 `packages/agent-controller` 套件覆盖；本 spec 断言到 Socket.IO 事件层与 Mongo/Redis 为止。
- 派发器进程内参数（`DISPATCH_STALE_MS` 60s / `DISPATCH_IN_FLIGHT_TTL_MS` 10s / `STEER_TIMEOUT_MS` 30s / `STEER_GIVEUP_MS` 60s）的实现细节——单测 `T-PQD*`/`T-PQS*` 覆盖；本 spec 以行为断言为主（超时类留 ±2s 容差或用预置文档直测自愈）。
- 真实 Agent（opencode 等）的中断响应时延（依赖 Harness 侧实现）；真实环境验证列上线单冒烟（实现计划 §7.1）。
- 跨设备离线推送、队列历史回放（提案 §1.3 范围外）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test
# 或定位执行：vitest run src/agent-api/session-queue.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（队列 Query/Mutation） |
| `CONTROLLER_API_URL` | 必需 | fake controller Socket.IO 注册与 `acp:message`/`acp:cancel`/边沿事件收发 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错，`front-users.ts:69-74`） |
| `MONGODB_URI` | **核心用例必需** | `sessionqueuedprompts` / `acpmessages` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅纯 API 断言用例可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `session:queue` 信封与 `session:command`/`session:message` 通道断言（`rediss://` 需 `NODE_TLS_REJECT_UNAUTHORIZED=0` 或 CA） |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED/计费依赖；无新增运行时开关（实现计划 D5） |

### 2.3 fake controller 应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `acp:start`（定向下行） | `acp:start:result {requestId, sessionId, success:true}`（对齐 `acp-baseline-fix.test.ts:111-158` auto-ack 样板） | 会话激活基线（全部用例） |
| `acp:message`（`direction=input` 下发） | —（捕获载荷） | 派发断言：内容/parts（controller-api 只透传 `{type, content, parts}`，**metadata 不出 agent-api**；`queuedPromptId` 幂等键仅以 Mongo `acpmessages.metadata` 直查断言，见 API-PQ7/13/16） |
| `acp:prompt:complete` / `acp:session:state {state:'idle'}`（测试驱动发射） | —（触发 controller-api `Session.status` CAS + `session:status {promptCompleted:true}`） | `idle` 边沿模拟（API-PQ7~15） |
| `acp:prompt:start` / `acp:session:state {state:'running'}`（测试驱动发射） | —（`session:status running`，解除 `dispatchInFlight` 门控） | 门控解除与窗口构造（API-PQ9） |
| `acp:cancel`（Steering 下发） | 捕获后由测试按变体决定：正常「中断」= 发 `acp:prompt:complete`+`acp:session:state(idle)`；**不应答**变体 = 不发边沿；**迟到**变体 = 超过 60s 后补发 | Steering 全链与超时（API-PQ13/14/15） |
| （`startDelayMs` 延迟变体） | 任意应答延迟 N ms | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`tests/api/src/agent-api/session.test.ts:169-212`）；`session:command` 由 agent-api mutation 触发经 Redis 分发；断言以 fake 捕获的事件载荷 + Mongo 文档为准，GraphQL/SSE 回读为辅。断点模拟用例（API-PQ16/17）不经 fake 发射，直接预置 Mongo 文档构造崩溃现场。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话 + fake controller | `createFrontUser`（`support/front-users.ts:117-150`）→ 注册 fake controller（捕获事件）→ `createSession`（auto-ack `acp:start`） | 每用例独立（防状态互污） |
| F2 | 队列内容构造器 | helper：`makeTextParts(text)` / `makeImageParts(n, size)` / `makeMixedParts()`（含 audio/resource/resource_link attachments 归一化输入）/ `makeOversizeParts()`（>12MB）/ `make21Items()`（超上限） | API-PQ1~6、22 |
| F3 | 运行态与边沿驱动 | helper：`goRunning()`（发 `acp:prompt:start`）/ `goIdle()`（发 `acp:prompt:complete` + `acp:session:state(idle)`）/ `staySilent()`（不应答） | API-PQ7~15 |
| F4 | 只读/归档会话 | 只读六场景构造（对齐 `session-readonly.test.ts` 口径：`seedLocalSession` + 删除 controller/workspace、`seedCloudController` STOPPED 等） | API-PQ20 |
| F5 | 他人会话 | 用户 B 独立建会话（跨用户/跨租户） | API-PQ19 |
| F6 | 崩溃断点模拟 | 预置 `sessionqueuedprompts` 文档：`status:'DISPATCHING'`、`updatedAt` 超 60s；变体 A 预置 `acpmessages` input 消息 `metadata` 含同 `queuedPromptId`（已落库）、变体 B 不预置（未落库） | API-PQ16/17 |
| F7 | 并发连发 helper | 同会话并发 `Promise.all` 触发入队/编辑/删除/`dispatchQueuedPrompt` | API-PQ9/18 |
| F8 | Mongo/Redis 直连 | `MONGODB_URI`（mongoose 直写/断言 `sessionqueuedprompts`/`acpmessages`）、`REDIS_URL`（ioredis 直连订阅 `session:queue`，`websocket.test.ts:9-10` 先例） | 全部 DB/通道断言 |
| F9 | 团队工作区共享资源环境 | 多租户构造：租户成员 A（developer）建会话、会话引用管理员 B 创建的共享 `Controller`（`workspaceId` 同团队工作区、`userId=B`）；对齐 `session-stream`/多租户既有 API 用例的租户/工作区构造口径 | API-PQ27 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 `extensions.code`/文案**逐字**比对；队列状态断言以 DB（`sessionqueuedprompts` 文档）为准；SSE 断言用会话级 reader（`acp-baseline-fix.test.ts:160-192` `openSse` 模板）。

## 4. 用例清单与断言

> 断言口径：错误码/枚举取值/文案**逐字**比对；顺序断言以「认领序 = `createdAt` 序（STEER 优先）」为判据；「同一 `queuedPromptId` 至多下发一次」与「`queue:changed` 快照不含 base64 `data`」为不变量（任一命中即失败）。

### 4.1 队列入队与管理（API-PQ1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ1 | 运行态入队黄金路径（文本+图片） | F1 → `goRunning()` → `enqueueSessionPrompt`（文本+图片 parts）×3 → `openSse` 收 `queue:changed` → GraphQL `Session.queuedPrompts` 回读 | Mongo 文档字段逐字（`mode='QUEUE'`、`status='PENDING'`、`content` 合并文本、`attempts=0`、`error=null`）；三条 `createdAt` 序 = 提交序；SSE `queue:changed` 为全量快照（覆盖语义）且**摘要投影**（图片 `parts[].data === null`，保留 `mimeType/name/size`）；GraphQL 回读与快照一致（刷新恢复口径） |
| API-PQ2 | 内容校验逐字 | ① 空/纯空白 content 且无 parts；② `makeOversizeParts()`（>12MB）；③ attachments 全类型（image/audio/resource/resource_link）入队后读回 | ① `BAD_USER_INPUT` / `empty prompt`；② `BAD_USER_INPUT` / `prompt parts too large`；③ 归一化片段 `type` 为字符串全类型（audio/resource/resource_link 不炸 GraphQL 序列化——`PromptPart.type: String!`）且顺序 parts 前 attachments 后；④ 显式空数组 `parts: []` + 非空 content：等价未提供走纯文本（content trim 生效、落库 `parts=[]`），不误抛 `empty prompt` |
| API-PQ3 | 上限 20 | F2 `make21Items()` 连续入队 21 条 | 前 20 条成功；第 21 条 `QUEUE_FULL` / `queue is full`；已有 20 条内容与顺序不受影响 |
| API-PQ4 | 编辑语义 | ① 编辑 PENDING（缺省 parts 仅改 content）；② 显式传 `parts: []`（含空白 content 变体）；③ 显式传新 parts；④ 编辑他人已认领项（预置 DISPATCHING） | ① 非文本片段保留原序、文本原位重建、服务端重算 `content` 覆盖入参；② **`parts: []` 特例**（D15）：不走 parts 重算——`content` 非空时落库 `parts=[]` 且 `content=trim` 后文本，随后派发走纯文本路径（fake 收 `acp:message` 无 parts、`metadata` 不含 parts）；`content` 空白时 `BAD_USER_INPUT` / `empty prompt`（不落库）；③ 全量替换 + 重算 `content`（>12MB 报 `prompt parts too large`）；④ `QUEUED_PROMPT_NOT_FOUND` / `queued prompt not found or already dispatched` 逐字 |
| API-PQ5 | 删除软取消 | `removeQueuedPrompt`（PENDING）→ 再删一次 | 首次返回 `true` 且 `status='CANCELLED'`（留存审计，快照移除）；二次 `QUEUED_PROMPT_NOT_FOUND` 文案逐字 |
| API-PQ6 | 纠偏入口校验 | ① `enqueueSessionPrompt(mode: STEER)`；② `steerSession`（content 与 queuedPromptId 皆空）；③ `steerSession(queuedPromptId)` 提升两次；④ `steerSession(content)` 新建 | ① `BAD_USER_INPUT` / `use steerSession for steering`；② `BAD_USER_INPUT` / `provide either content or queuedPromptId`；③ 首次 `mode='STEER'`（队首语义位），二次幂等（不重复提升）；④ 新建 `mode='STEER'` PENDING 项 |

### 4.2 轮次结束 FIFO 派发（API-PQ7~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ7 | idle 边沿自动派发（黄金路径） | F1 → `goRunning()` → 入队 1 条（含图片）→ `goIdle()` | fake 收 `acp:message`（`direction=input`、内容与 parts 逐字；按唯一 content 关联被派发项）；`metadata.queuedPromptId` 经 `MONGODB_URI` 直查 `acpmessages` 断言；队列项文档删除（消息由 `acpmessages` 承载，自动标题行为同手动发送）；SSE `queue:changed` 快照随后为空 |
| API-PQ8 | 顺序与一轮一条 | `goRunning()` → 入队 [Q1(QUEUE), Q2(QUEUE), S1(STEER), S2(STEER)]（交叉 `createdAt`）→ 连续 4 轮 `goRunning()`→`goIdle()` | 每轮 `idle` 边沿**仅**派发一条；派发序 = S1 → S2 → Q1 → Q2（STEER 优先、同 mode `createdAt` 升序、最新不插队）；无重复、无乱序（按 fake 收到的唯一 content 序列断言；`queuedPromptId` 幂等键以 Mongo `acpmessages.metadata` 直查为辅证） |
| API-PQ9 | dispatchInFlight 门控（双发竞态） | `goRunning()` → 入队 2 条 → `goIdle()`（第一条派发）→ **立即** `dispatchQueuedPrompt` 连点 ×3 + 并发 `Promise.all` 双触发（`goRunning` 状态事件未回写窗口）→ 再发 `acp:session:state(running)` | 仅第一条下发；第二条保留 `PENDING` 不双发（fake 收到的 input 消息数 = 1）；门控期间 `dispatchQueuedPrompt` 返回 `null`（幂等不报错）；`running` 状态事件后门控解除，下一轮 `goIdle()` 正常派发第二条 |
| API-PQ10 | 派发失败回退与终态 | fake 不 ack/注入下发失败变体（或预置 `attempts=2` 滞留未落库）→ 连续触发派发至失败 3 次 | 失败回退 `status='PENDING'`、`attempts` 递增；第 3 次失败 `status='CANCELLED'` + `error`（≤500 截断）+ `queue:changed` + `queue:error {kind:'dispatch_failed', message}`（成对推送，不走 `session_error`）；其余队列项不受影响、顺序不乱 |
| API-PQ11 | `dispatchQueuedPrompt` 幂等 | ① 空队列；② 会话 `running` 中；③ 门控未解除；④ 正常 idling 有队首 | ①②③ 均返回 `null`（GraphQL 不报错）且队列零变化；④ 返回被派发项认领快照（`status='DISPATCHING'`）且**不改 `mode`**（QUEUE 项不被污染为 STEER） |

### 4.3 Steering（API-PQ12~15）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ12 | 空闲态直发（await 后置派发） | 会话 `idling` → `steerSession(content)`（Mutation 返回后短期 waitFor fake 事件） | fake **零**收到 `acp:cancel`；**后置派发在 Mutation 内 `await` 完成后返回**（D16）：返回值为认领快照（`status='DISPATCHING'`）；Mutation 返回时 `AcpMessage` 已落库且 `session:message` 已发布，但 fake 侧 `acp:message` 需经 Redis→controller-api→Socket.IO，断言用 `waitFor(≤10s)`（不得同步断言，spec R8 假绿/假红防护）；队列项删除 + `queue:changed`；同法断言空闲态 `enqueueSessionPrompt` 返回口径（本次项被认领 → `DISPATCHING`；后置派发认领了其它队首/门控中 → 本次项保持 `PENDING`） |
| API-PQ13 | 运行中纠偏全链 | `goRunning()` → `steerSession(content)` → fake 收 `acp:cancel` 后发 `acp:prompt:complete`+`acp:session:state(idle)` | fake 收 `acp:cancel`（sessionId 逐字，**恰一次**）；`idle` 边沿后 STEER 项优先续发（按唯一 content 关联；`metadata.queuedPromptId` 经 Mongo `acpmessages` 直查）；`queue:changed` 全程快照（新建 → DISPATCHING → 移除） |
| API-PQ14 | 超时兜底 | `goRunning()` → `steerSession(content)` → fake **不应答** `acp:cancel` | 30s（±2s）时 fake 第二次收到 `acp:cancel`（重试恰一次）；60s（±2s）后 `queue:error {kind:'steer_timeout'}` + `queue:changed`——STEER 项**保留** `PENDING` 于队首；随后 `goIdle()` 仍优先派发该 STEER 项（不卡死、不丢内容） |
| API-PQ15 | 在途复用与多条 STEER | `goRunning()` → `steerSession(contentA)` → 5s 内 `steerSession(contentB)` → fake 应答中断 → `goIdle()` 双轮 | `acp:cancel` 恰一次（第二次 steer 不重复下发）；A、B 均为 STEER PENDING；派发序 A → B（`createdAt` 升序，最新不插队）；无 timer 泄露（无多余 `queue:error`） |

### 4.4 崩溃恢复与并发（API-PQ16~18）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ16 | 滞留自愈——已落库补删 | F6 变体 A（DISPATCHING 滞留 + `acpmessages` metadata 命中同 `queuedPromptId`）→ 触发任意派发入口（入队/`dispatchQueuedPrompt`/`goIdle()`） | 滞留项被**补删**（视为已派发）；fake **零**收到该项重复下发（`acpmessages` 新增 input 消息数 = 0）；快照推送 |
| API-PQ17 | 滞留自愈——未落库回退 | F6 变体 B（DISPATCHING 滞留、无幂等键）→ 触发派发入口；再构造 `attempts=2` 变体 | 回退 `PENDING` 且 `attempts+1`（后续正常派发）；`attempts=2` 变体回退即达 ≥3 → `CANCELLED` + `queue:error(kind='dispatch_failed')`；覆盖进程重启（非断连）60s 自愈口径 |
| API-PQ18 | 并发竞态守恒 | F7 并发：预置 PENDING 队首后 `Promise.all([dispatchQueuedPrompt, removeQueuedPrompt(同项)])`；再预置队首并发 `Promise.all` 双触发派发 | 认领 CAS 与删除 CAS 互斥：同项「认领 vs 删除」恰一方成功，另一方 `QUEUED_PROMPT_NOT_FOUND` 或 `null`；并发双触发派发只出一条（fake 收到数按 content 稳定筛选 = 1，`waitFor` 后复跑 600ms 确认无二次投递）；落库序 = `createdAt` 序 = 消费序（顺序守恒） |

### 4.5 权限与边界（API-PQ19~21）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ19 | 非归属 | F5 他人会话执行入队/编辑/删除/steer/`Session.queuedPrompts`/`queuedPrompt` | 全部 `Session not found` 逐字（不泄露存在性）；他人队列零可见 |
| API-PQ20 | 只读六场景 | F4 各场景（WORKSPACE_MISSING / CONTROLLER_MISSING / CLOUD_HOST_DESTROYED / WORKGROUP_MEMBER_DESTROYED / WORKGROUP_MEMBER_FAILED / WORKGROUP_ARCHIVED）执行入队/编辑/删除/steer/`dispatchQueuedPrompt` | 全部拒绝且 `session is ended` 逐字（`assertControllerWritable` 口径；**`WORKGROUP_MEMBER_FAILED` 例外仅放行 resume，队列写照拒**）；`readOnlyReason` 透传正确；读路径（`Session.queuedPrompts`）随归属校验放行。**执行口径**：本用例以直插夹具覆盖 CONTROLLER_MISSING / WORKSPACE_MISSING 两场景并逐一断言五写入口；其余四场景（CLOUD_HOST_DESTROYED / WORKGROUP_*）的只读判定由既有 `session-readonly.test.ts` 矩阵用例覆盖，队列写入口与 `sendSessionMessage`/`cancelGeneration` 共享同一 `assertSessionWritable → assertControllerWritable`，不重复造云电脑/工作组夹具 |
| API-PQ21 | 上限与级联 | ① 超限入队后核对错误码（复用 API-PQ3）；② 删除会话后直查 Mongo | ① `QUEUE_FULL`；② `sessionqueuedprompts` 该会话文档**零残留**（级联 `deleteMany`） |

### 4.6 查询与 SSE（API-PQ22~25）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ22 | 查询投影 | 构造 [QUEUE PENDING ×2、STEER PENDING ×1、DISPATCHING ×1、CANCELLED ×1] → `Session.queuedPrompts` + `queuedPrompt`（单条，含图片） | 列表返回 PENDING+DISPATCHING（CANCELLED 不返回）、STEER 优先 + `createdAt` 升序；列表**摘要投影**（非文本块 `data === null`、元数据齐、文本块保留）；`parts` 空时为 `[]`（非 null/`{}`）；单条 `queuedPrompt` 全量携带 `data`（base64 逐字节相等） |
| API-PQ23 | SSE `queue:changed` 快照语义 | `openSse` → 连续入队/编辑/删除/提升/派发认领/移除 | 每次变更一事件、全量快照整体覆盖（消费方按最新一条收敛即一致）；摘要投影无 base64（快照序列化体积 KB 级，断言不含 `"data":"` 非空值）；触发点全覆盖（认领 `DISPATCHING`、失败回退、终态取消均推送） |
| API-PQ24 | `queue:error` 与 `session_error` 隔离 | ① 构造 `dispatch_failed`；② 构造 `steer_timeout`；③ 构造 `configOptionError`（`acp:set-config-option:result` 失败，既有链路） | ①② 收到 `queue:error`（`kind` 逐字），**不**产生 `session_error`；③ 收到 `session_error`（`configId` 专用），**不**产生 `queue:error`；两类事件互不串线（config 链路零回归） |
| API-PQ25 | 连接初态与刷新恢复 | 有存量队列的会话新开 SSE 连接 → 随后触发一次队列变更 | 连接初态**不**推送 `queue:changed`（维持 `history → status → subagents` 序列）；刷新恢复数据齐备于 `Session.queuedPrompts`（API-PQ22 口径）；仅订阅建立后的新事件可见 |

### 4.7 中断恢复与多租户上下文（API-PQ26~27）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PQ26 | resume 恢复后不自动派发 | 构造「队列含 PENDING + DISPATCHING 滞留项」的 `ended`/`disconnected` 会话（F6 变体 A/B 各一）→ `resumeSession`（fake 应答 `acp:resume:result`）→ 等待裸 `session:status idling`（无 `promptCompleted`）→ 观察 fake `acp:message` 与队列快照 → 再调 `dispatchQueuedPrompt` | resume 返回（`{success:true, status:'connecting'}`）至恢复完成全程 **fake 零收到队列项的 `acp:message`**（绝不自动派发，PRD 功能点 5）；`DISPATCHING` 滞留项经 `recoverStaleDispatching` 按幂等键补删/回退（仅复查不派发），`Session.queuedPrompts` 读路径立即可见回退后 `PENDING` 项；`dispatchQueuedPrompt` 后才派发队首一条（STEER 优先 + FIFO 不变） |
| API-PQ27 | 团队工作区共享控制器派发（多租户） | F9 环境：成员 A 会话（`workspaceId` 非空、引用管理员 B 创建的共享 `Controller`）入队 → fake 发 `idle` 边沿 → 再预置 DISPATCHING 滞留项触发复查 | `idle` 边沿派发**正常认领下发**（fake 收 `acp:message`、队列项移除、`queue:changed`）——不误判 `CONTROLLER_MISSING`、不报 `session is ended`（后台 `runWithWorkspace` 上下文还原，D13）；`recoverStaleDispatching` 同环境不误拒；对照组：无 `workspaceId` 存量会话行为逐字不变（`{userId}` 口径）——GraphQL 恒带工作区上下文且迁移 015 已回填 workspaceId，该场景在 API 层不可达，改由单测 T-PQG4c（dispatcher 直调 + `getWorkspaceContext()===undefined`）覆盖 |

### 4.8 回归（既有套件全量）

`tests/api` 既有全量（重点：`session.test.ts` 含 :427-482 启动前消息排队补发、`session-readonly.test.ts` 只读六场景、`cancelGeneration` 相关）+ `servers/{agent-api,controller-api}` 单测 + `packages/agent-controller` 单测/集成 + `apps/agent-web` unit/browser 全绿——全绿为零回归证明（`sendSessionMessage` / `cancelGeneration` 行为逐字不变、空闲态发送/停止零回归、`plan:changed`/`terminal:*`/`session_error` 链路零影响）。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/枚举取值逐字不匹配、`parts` 归一化口径破坏（audio/resource/resource_link 序列化失败）、`updateQueuedPrompt` 覆盖/保留语义破坏、上限口径破坏均判红。
2. **顺序与唯一性红线即失败**：派发序 ≠（STEER 优先 + `createdAt` 升序）、同一 `queuedPromptId` 出现两次下发、同轮派发 >1 条（门控失效）→ 立即判红并输出 fake 收到的 content/parts 序列 + `acpmessages.metadata` 近窗直查结果（留证）。
3. **不变量红线即失败**：`queue:changed` / `Session.queuedPrompts` 快照出现非空 `parts[].data`（摘要投影破坏）、`queue:error` 与 `session_error` 串线、只读场景队列写被放行、跨用户队列可见 → 立即判红并输出泄露路径（留证）。
4. **超时即失败**：fake 应答/边沿事件超过用例上限未到达 → 失败并输出 fake 事件序列与 `sessionqueuedprompts` 文档快照（留证）。
5. **禁止静默跳过**：核心用例（API-PQ1 / PQ7 / PQ8 / PQ9 / PQ13 / PQ16 / PQ26 / PQ27）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
6. **假失败甄别**：fake `startDelayMs` / 不应答 / 迟到变体复跑时序类用例（API-PQ9 / PQ14 / PQ16）确认非竞态假绿/假红（Test Pitfalls）；E2E 与 API 串行执行（禁并行）；超时断言（30s/60s steer 兜底）留 ±2s 容差。
7. **幂等类用例**（API-PQ11 `null` 返回、API-PQ15 不重复 cancel、API-PQ16/17 自愈、API-PQ26 恢复后零自动派发）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
8. **失败留证**：输出 fake 事件序列（含 content/parts）、`sessionqueuedprompts` 文档快照（status/mode/attempts/error/updatedAt）、`acpmessages` 近窗 input 消息 metadata、`session:queue` 信封序列与 SSE 收到的事件序列。
9. **顺序与并发守恒**：API-PQ8 断言派发序与一轮一条；API-PQ18 断言 CAS 互斥（同项认领/删除恰一方成功）与落库序 = 消费序；跨用例不共享会话（F1 每用例独立）。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（session-queue 队列服务）/ 提案 §3.1.1~3.1.3（类型与语义约定）、§3.4 错误码 |
| §4.2 | 实现计划 §3.2（session-queue-dispatcher）/ 提案 §5.2 派发规则 1~8、D11（dispatchInFlight） |
| §4.3 | 实现计划 §3.2（session-queue-steering）/ 提案 §5.3 分支口径（在途复用/多条 STEER/超时兜底） |
| §4.4 | 实现计划 D1（幂等键近窗解析）/ 提案 §4.1 滞留自愈、D15、§5.4 并发与幂等 |
| §4.5 | 实现计划 §3.2（鉴权复用）/ 提案 §3.5 鉴权与多租户边界 |
| §4.6 | 实现计划 §3.2（session-sse）/ 提案 §3.1.4 投影口径、§3.2 SSE 事件契约、D6/D13/D14 |
| §4.1（API-PQ4 `parts: []` 特例） | 提案 §3.1.3「updateQueuedPrompt 的 parts 覆盖/保留」（评审冻结特例）/ 实现计划 D15、F21 |
| §4.3（API-PQ12 await 与返回值口径） | 提案 §3.1.3「空闲态后置派发与返回值」/ 实现计划 D16 |
| §4.7 | 实现计划 D13（后台 `runWithWorkspace` 上下文还原）/ D14（恢复只复查不派发）、F19/F20 / 提案 §5.5 / PRD 功能点 5/6 |
| §4.7 | 提案 §9 既有基线 / PRD §4.3 零回归 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R2~R4、R8、R9 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261207-feat-prompt-queue-steering.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261207-feat-prompt-queue-steering.md]]（契约 §3 冻结口径、错误码 §3.4、鉴权与多租户 §3.5、核心机制 §5）
- 关联 PRD：[[../../product/draft/20261207-prompt-queue-steering.md]]（功能点 1~6、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session.graphql`、`contracts/agent-session-websocket.md`、`contracts/agent-session.openapi.yaml`、`contracts/mcp-forward-redis.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/acp-baseline-fix.test.ts`（SSE reader 与 fake controller 样板）、`tests/api/src/agent-api/session.test.ts`（:427-482 排队补发回归基线）、`tests/api/src/agent-api/session-readonly.test.ts`（只读六场景构造）、`tests/api/src/support/front-users.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
