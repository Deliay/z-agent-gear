---
description: Agent 自托管只读终端流（#682 Phase 2）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖终端流上报与持久化（API-TS1~5）、取消链路（API-TS6~11）、查询与 SSE（API-TS12~15）、大输出与健壮性（API-TS16~18）
type: Permanent
---

# Agent 自托管只读终端流 - API 集成测试 Spec（spec-acp-terminal-stream-api）

**功能名称**: Agent 自托管只读终端流（ACP 能力演进 Phase 2，Issue #682）
**关联 PRD**: [[../../product/draft/20261206-acp-terminal-stream.md]]
**关联实现计划**: [[20261206-feat-acp-terminal-stream.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-06
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261206-acp-terminal-stream`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`、`30-控制器/00-上下文概览.md`）

> 本 spec 是 [[20261206-feat-acp-terminal-stream.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/session-terminal.test.ts`（fake controller 终端扩展见实现计划 §3.5）落地全部用例。
> 契约口径以 [[../proposals/20261206-feat-acp-terminal-stream.md]] §3 与 `contracts/agent-session-websocket.md` / `contracts/agent-session.graphql` / `contracts/mcp-forward-redis.md` 为准（错误码、枚举取值与文案逐字断言）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 终端状态上报与持久化 | fake controller 上行 `acp:terminal:update`（patch upsert）→ Mongo `sessionterminals` 文档 + `session:terminal`（`type:'update'`）→ SSE `terminal:update` | 功能点 2（状态与退出信息） |
| 增量输出流 | fake controller 上行 `acp:terminal:output`（`chunks[]` + `seq`）→ 尾窗持久化 + `session:terminal`（`type:'output'`）→ SSE `terminal:output`（100ms 合并） | 功能点 1（实时输出流）、功能点 4（大输出保护） |
| 取消链路 | GraphQL `cancelSessionTerminal` → `session:command acp:terminal:cancel` → fake controller 收定向事件 → 回 `acp:terminal:cancel:result` → 结果键 + `cancelState` 收敛 → Mutation 回执 | 功能点 3（交互式中止） |
| 查询与鉴权 | GraphQL `sessionTerminals`（快照还原）+ 归属/只读权限矩阵 | 功能点 4（刷新还原）、PRD §4.2 安全 |
| 会话关联与并发 | `toolCallId` 后到先补回填、多终端并行隔离 | 功能点 5（终端与工具调用关联） |
| 既有回归面 | `acp-websocket.test.ts`、`session.test.ts`、`session-readonly.test.ts` 等既有套件全量；终端事件零 `acpmessages` 写入 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（终端卡片渲染、滚动跟随、「停止」按钮态机、截断提示）——由前端单测 `T-TSW*` / browser `T-TSWB*` 与 E2E `E2E-TS1/TS2` 覆盖（实现计划 §5）。
- ACP stdio JSON-RPC `terminal/cancel` 字节流与 fake v2 agent 行为——wire 级覆盖在 `packages/agent-controller/src/acp/dual-stack.integration.test.ts`（`T-TSI*`）与 `adapters.test.ts`（`T-TSA*`），本 spec 断言到 Socket.IO 事件层为止。
- agent-gear 合并缓冲/背压内部参数（50ms/16KiB/512KiB/seq 分配）——单测 `T-TSB*` 覆盖；本 spec 从「fake controller 发出的批次」起测。
- 终端交互式输入、录制回放导出、`session/cancel` 语义（提案 §1.3 范围外）。
- 真实 Agent（opencode 等）的终端流实现（依赖 Agent 侧能力）；真实环境验证列上线单冒烟（实现计划 §7.1）。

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
# 或定位执行：vitest run src/agent-api/session-terminal.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`sessionTerminals` / `cancelSessionTerminal`） |
| `CONTROLLER_API_URL` | 必需 | fake controller Socket.IO 注册与 `acp:terminal:*` 收发 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | `sessionterminals` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅纯 API 断言用例可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `session:terminal` 通道与 `session:terminal:cancel:result:{requestId}` 结果键断言（`rediss://` 需 `NODE_TLS_REJECT_UNAUTHORIZED=0` 或 CA） |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED/计费依赖；无新增运行时开关（实现计划 D-12） |

### 2.3 fake controller 应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `acp:terminal:update`（上行，由测试驱动发射） | —（服务端落库 + 转发） | patch upsert / 状态收敛（API-TS1/TS3/TS5） |
| `acp:terminal:output`（上行，高频连发 helper） | —（批次 + seq） | 合并/保真/截断（API-TS2/TS4） |
| `acp:terminal:cancel`（定向下行） | `acp:terminal:cancel:result {requestId, sessionId, terminalId, success:true}`（accept 变体） | 取消闭环（API-TS6） |
| （reject 变体） | `acp:terminal:cancel:result {success:false, error:{code:'TERMINAL_CANCEL_REJECTED', message}}` | `-32602` 映射（API-TS8） |
| （**不应答**变体） | — | 10s 回执超时（API-TS9） |
| （迟到应答变体，超时后补发） | result | 幂等收敛（API-TS9/TS10） |
| （`startDelayMs` 延迟变体） | 任意 | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`tests/api/src/controller-api/acp-websocket.test.ts`）；`session:command` 由 agent-api mutation 触发经 Redis 分发；断言以 fake 捕获的事件载荷 + Mongo 文档为准，GraphQL/SSE 回读为辅。终端事件发射 helper 构造**标准 patch 形态**（`exitStatus`/`capabilities.cancel`/`output.data` base64），不含非标准字段。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话 + fake controller | `createFrontUser` → 注册 fake controller（capture 事件）→ `createSession` | 每用例独立（防状态互污） |
| F2 | 终端事件序列构造器 | helper：`emitTerminalUpdate({terminalId, command?, cwd?, output?, exitStatus?, capabilities?})` / `emitTerminalOutput({terminalId, chunks, seq})`（含切断 UTF-8/ANSI 的块变体） | API-TS1~5、TS16~18 |
| F3 | 取消应答变体 fake | accept / reject / 不应答 / 迟到 / `startDelayMs`（§2.3） | API-TS6~11 |
| F4 | 只读/归档会话 | `archiveSession` 或只读六场景构造（对齐 `session-readonly.test.ts` 口径） | API-TS11/TS12 |
| F5 | 他人会话 | 用户 B 独立建会话（跨用户/跨租户） | API-TS7/TS11 |
| F6 | 大输出序列 | >256KiB 原始字节 chunk 流（构造器参数化） | API-TS4/TS17 |
| F7 | 多终端会话 | 单会话 ≥5 个 `terminalId` 并行事件流 | API-TS14 |
| F8 | Mongo/Redis 直连 | `MONGODB_URI`（mongoose 直写/断言 `sessionterminals`）、`REDIS_URL`（ioredis 直连，`websocket.test.ts:9-10` 先例） | 全部 DB/通道断言 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 code/文案**逐字**比对；状态与输出断言以 DB（`sessionterminals` 文档）为准；SSE 断言用会话级 reader（`acp-baseline-fix.test.ts:160-192` `openSse` 模板）。

## 4. 用例清单与断言

> 断言口径：错误码/枚举取值/文案**逐字**比对；base64 保真断言以「逐块解码按序拼接 == 原始字节」为判据；「终端事件零 `acpmessages` 写入」为不变量（任一命中即失败）。

### 4.1 终端流上报与持久化（API-TS1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-TS1 | 终端创建与 patch upsert（黄金路径） | F1 会话 → F2 发 `acp:terminal:update`（首见 `terminalId`，`command`/`cwd`/`capabilities.cancel`）→ 再发 patch（`cwd: null` 清除、`command` 值替换） | Mongo `sessionterminals` 文档：首见即创建（`status='running'`、`cancelable=true`、`cancelState='none'`、`seq=0`）；patch 三态逐字（省略字段不变 / `null` 清除为 null / 值替换）；SSE `terminal:update` 携归一化全量快照；`{sessionId, terminalId}` unique 不跨会话串扰 |
| API-TS2 | 高频 chunk 合并与保真顺序 | F2 高频连发 N 块（含切断 UTF-8 码点与 ANSI 序列的块边界）→ SSE `terminal:output` 收批次 | 各批次 `seq` 严格单调递增；`chunks[]` 逐块 base64 解码按序拼接 == 原始字节（保真红线）；批次顺序与到达序一致；快照尾窗与拼接结果尾部一致 |
| API-TS3 | 快照替换 vs 增量追加 | 发 chunk 流 → 发 `terminal_update.output`（全量替换快照）→ 再发 chunk | 替换后快照 == 新基线（旧增量被覆盖）；后续 chunk 追加到新基线之后；`seq` 仍单调（缺口语义由消费方处理） |
| API-TS4 | 尾窗截断保护 | F6 大输出流（>256KiB 原始字节） | `outputTruncated=true`；`outputSnapshot` == 尾部 ≤256KiB 原始字节（base64 存储解码后比对）；`outputBytes` == 全量累计（不受截断影响） |
| API-TS5 | toolCallId 后到先补 | ① 先发终端事件、后发 `tool_call_update` 内容 `{type:'terminal', terminalId}`；② 反序构造另一终端 | 两个方向均回填 `toolCallId`；无关工具调用不误关联；GraphQL `sessionTerminals` 回读 `toolCallId` 一致 |

### 4.2 取消链路（API-TS6~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-TS6 | 取消成功（黄金路径） | F1 终端（`capabilities.cancel`、running）→ `cancelSessionTerminal` → fake accept 变体 → 随后发 `terminal_update.exitStatus {signal:'SIGTERM'}` | fake 收 `acp:terminal:cancel`（`sessionId`/`terminalId`/`requestId` 为 `terminalcancel_*` 前缀）；Mutation 返回 `success:true` + `terminal` 回读；`cancelState='accepted'`（CAS）；结果键 `session:terminal:cancel:result:{requestId}` 写入（EX 30，Redis 断言）；exitStatus 到达后 `status='exited'`/`signal='SIGTERM'`（「已取消」UI 派生数据齐备：`cancelState=accepted && status=exited`） |
| API-TS7 | 预检失败三态 | ① 不存在 terminalId（含 F5 跨会话伪造他人 terminalId）；② 已退出终端；③ `cancelable=false` 终端 | ① `success:false + errorCode=TERMINAL_NOT_FOUND`（跨会话伪造同码，**不泄露存在性**）；② `TERMINAL_ALREADY_EXITED`；③ `TERMINAL_NOT_CANCELLABLE`；三者均不发出 `acp:terminal:cancel`（fake 零收到） |
| API-TS8 | `-32602` 拒绝映射 | F3 reject 变体（`error.code:'TERMINAL_CANCEL_REJECTED'`）→ 再次取消（fake accept） | 首次 `success:false + errorCode=TERMINAL_CANCEL_REJECTED`（message ≤200 脱敏）、`cancelState='failed'`；重试成功（`accepted`）——失败可重试语义（PRD 功能点 3） |
| API-TS9 | 回执超时与迟到幂等 | F3 不应答变体 → 等待 10s（±2s 容差）→ 超时后补发迟到 result | 超时返回 `success:false + errorCode=CANCEL_TIMEOUT`；`cancelState` 不因超时改写（仍 pending 或按实现收敛，但**不**置 accepted）；迟到 result 幂等收敛且不覆盖 `terminal_update` 终态事实 |
| API-TS10 | 重复取消与迟到 exitStatus 幂等 | 同一终端连续两次取消（fake accept ×2）；`exitStatus` 迟到 | `cancelState` CAS 不回退（accepted 后不回 pending/failed）；重复取消零二次副作用（结果键幂等、fake 重复收到允许但状态稳定）；终态以 `terminal_update` 为唯一收敛源 |
| API-TS11 | 权限与只读矩阵 | ① F5 他人会话取消；② F4 只读/归档会话查询与取消；③ 控制器离线会话取消 | ① 归属拒绝（文案逐字沿用既有口径）；② 查询**允许**、取消拒绝（`session is ended` 逐字，`assertControllerWritable` 口径）；③ `CONTROLLER_UNAVAILABLE`（或既有 `session is ended` 文案，按实现落点逐字断言） |

### 4.3 查询与 SSE（API-TS12~15）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-TS12 | `sessionTerminals` 快照查询 | F1 多终端事件后 → GraphQL `sessionTerminals` | 按 `createdAt` 升序；字段全量（`output` 尾窗 base64 / `outputTruncated` / `outputBytes` / `seq` / `status` / `exitCode` / `signal` / `cancelState` / `cancelable`）；`size` 未设时为 `null`（**非 `{}`**，Mongoose nested 陷阱回归）；只读留档会话（F4）允许查询 |
| API-TS13 | SSE 续流与 seq 去重 | 建立 SSE → 注入基线快照（查询）→ 发批次（seq 连续/重复/缺口变体） | `terminal:output` 批次 `seq` 与 fake 发出一致；重复 seq 消费方去重可实现（事件原样不丢）；缺口（seq 跳变）或 `droppedBytes>0` 时消费方触发快照重建的数据信号齐备；`terminal:update` 全量替换卡片状态 |
| API-TS14 | 多终端并行隔离 | F7 ≥5 终端并行事件流（各自 seq/状态/输出） | 各终端 `seq` 独立单调、输出互不串扰（按 terminalId 拼接各自 == 各自原始字节）；一个终端退出/取消不影响其余 running |
| API-TS15 | 首连不推历史 update | 有存量终端的会话新开 SSE 连接 | 连接建立后不主动重推 `terminal:update`（历史走 `sessionTerminals` 查询，提案 §3.5）；仅接收订阅建立后的新事件 |

### 4.4 大输出与健壮性（API-TS16~18）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-TS16 | 高频输出不阻塞消息流 | 终端高频 chunk 连发期间，fake 并行上行 `acp:message`（`agent_message_chunk`） | SSE `message` 事件按序完整送达（无队头阻塞/无丢失）；终端批次与消息流互不干扰（D-1 独立通道不变量） |
| API-TS17 | droppedBytes 上报 | 构造超 512KiB 缓冲的突发（或 fake 直发 `droppedBytes>0` 批次） | 批次携带 `droppedBytes>0`；SSE 透传；快照 `outputBytes` 全量累计口径不变；消费方「输出可能缺失」提示数据信号齐备 |
| API-TS18 | ingress 钳制与消息流零污染 | ① 发超限 chunk（单块 base64 >256KiB）；② 发超长 `command`/`cwd`/`signal` | ① 超限块被丢弃（不入库、不转发）并计数（日志 `debug` 计数字段可选断言）；② 落库字段截断至 2000/2048/64；全用例后核对 `acpmessages` 集合**零新增**终端相关文档（不变量红线） |

### 4.5 回归（既有套件全量）

`tests/api` 既有全量 + `packages/agent-controller` 单测/集成（`adapters.test.ts`/`dual-stack.integration.test.ts` 翻转后全绿）+ `servers/{agent-api,controller-api}` 单测 + 前端 `terminal-buffer.test.ts`/`TerminalOutput.test.tsx` 全绿——全绿为零回归证明（ACP v1 会话与不支持终端流 Agent 无终端数据、既有工具调用终端输出展示逐字不变）。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/枚举取值/文案逐字不匹配、patch 三态破坏、`seq` 非单调、尾窗截断口径破坏（`outputTruncated`/`outputBytes` 不符）均判红。
2. **保真红线即失败**：任何块序列「逐块 base64 解码按序拼接」≠ 原始字节（丢字节/乱序/拼接后整体解码）→ 立即判红并输出块边界样本（留证）。
3. **不变量红线即失败**：`acpmessages` 出现终端相关写入、`sessionTerminals` 回读出现跨会话 terminalId 泄露（伪造返回非 `TERMINAL_NOT_FOUND`）、SSE 日志出现输出/命令文本 → 立即判红并输出泄露路径（留证）。
4. **超时即失败**：fake 应答/事件超过用例上限未回执 → 失败并输出 fake 收到的事件序列与 `sessionterminals` 文档快照（留证）。
5. **禁止静默跳过**：核心用例（API-TS1 / TS2 / TS6 / TS7）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
6. **假失败甄别**：fake `startDelayMs` 变体复跑时序类用例（API-TS2/TS9/TS16）确认非竞态假绿/假红（Test Pitfalls）；E2E 与 API 串行执行（禁并行）；超时断言（10s 取消等待）留 ±2s 容差。
7. **幂等类用例**（API-TS9 迟到应答、API-TS10 重复取消）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
8. **失败留证**：输出 fake 事件序列、`sessionterminals` 文档快照（status/cancelState/seq/outputBytes/outputTruncated）、Redis 结果键内容与 SSE 收到的事件序列。
9. **顺序与并发守恒**：API-TS2 断言批次 seq 单调且拼接保真；API-TS14 断言 per-terminal 独立性（跨终端串扰即判红）。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（acp-persistence 持久化面）/ 提案 §3.1 patch 三态、§3.2.1/3.2.2 事件、§5.2 尾窗截断 |
| §4.2 | 实现计划 §3.2（agent-api cancelSessionTerminal + controller-api 取消路由）/ 提案 §3.1.4、§3.6 错误码、§5.3 取消时序、D-5 |
| §4.3 | 实现计划 §3.2（session-sse / getSessionTerminals）/ 提案 §3.4、§3.5、§5.4 历史/刷新口径 |
| §4.4 | 实现计划 §3.2 ingress 钳制（D-9）/ 提案 §5.1 背压、§7.2 安全、§7.3 可观测 |
| §4.2（API-TS9/TS10） | 提案 D-5（10s 超时 + 幂等收敛）/ 实现计划 D3 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R2~R6、R8~R10 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261206-feat-acp-terminal-stream.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261206-feat-acp-terminal-stream.md]]（契约 §3 冻结口径、错误码 §3.6、鉴权与多租户 §3.7）
- 关联 PRD：[[../../product/draft/20261206-acp-terminal-stream.md]]（功能点 1~5、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/mcp-forward-redis.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/acp-baseline-fix.test.ts`（SSE reader）、`tests/api/src/agent-api/session.test.ts`（fake controller 与高频连发样板）、`tests/api/src/controller-api/acp-websocket.test.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
