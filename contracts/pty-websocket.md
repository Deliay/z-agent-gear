# 交互式 PTY 终端 WebSocket 契约（pty-websocket）

## 1. 概述

定义会话内嵌交互式 PTY 终端（Web Terminal，Issue #725）的两段通信契约：

- **浏览器 ↔ controller-api**：独立 Socket.IO 命名空间 `/pty`，由 agent-api 签发的一次性令牌握手准入；
- **controller-api ↔ agent-gear**：复用既有默认命名空间，按 `controllerId` 定向中继 `pty:*` 事件。

**严格解耦**：`pty:*` 为平台托管的临时交互通道，**不写入 `sessionterminals`、不写入 `acpmessages`、不走 ACP 协议**，与只读终端流（Issue #682）零冲突；大流量字节流不经过 GraphQL / MongoDB / Redis。

### 1.1 传输基线

- 协议：Socket.IO v4+；
- 传输：WebSocket 强制（`transports: ['websocket']`），不使用 HTTP 长轮询；
- 浏览器连接：`reconnection: false`（一次性令牌不可复用，断线即提示重新开启）；
- 握手凭据：`handshake.auth.token`，**禁止放入 URL / query**（防中间层访问日志泄露）；
- 单块 `pty:data` ≤ 64 KiB；命名空间内 `maxHttpBufferSize` 继承服务端 16 MB 上限。

## 2. 浏览器 ↔ controller-api（`/pty` 命名空间）

### 2.1 握手与令牌

1. 浏览器先调用 agent-api GraphQL `createSessionPtyToken(sessionId)` 获取 `SessionPtyToken`；
2. 以 `io(endpoint + '/pty', { auth: { token }, transports: ['websocket'], reconnection: false })` 连接；
3. controller-api 在 `nsp.use` 中间件中 `GETDEL pty:token:{token}` 一次性消费令牌：
   - 无 `auth.token` → 拒绝 `TOKEN_INVALID`；
   - `GETDEL` 返回 `null`（不存在/已过期/已消费/伪造）→ **统一拒绝 `TOKEN_INVALID`**（不区分三态，不泄露令牌存在性；服务端结构化日志以 `reason: 'missing' | 'not_found_or_consumed'` 保留监控口径）；
   - claims 非法/缺字段 → 拒绝 `TOKEN_INVALID`；
   - 失败统一通过 `connect_error` 返回，`message` 即错误码。
4. 成功后连接终身绑定令牌 claims：`{userId, tenantId, workspaceId, sessionId, controllerId, cwd, ptyId, resourceScopeId?}`。**一连接一令牌一 `ptyId`**，令牌不可复用、不可多路复用；多终端 = 每 Tab 各自申请令牌并建立独立连接。`resourceScopeId` 可选：仅当 `ResourceScope.status === 'ACTIVE'` 且 `session.controllerId === scope.controllerId` 时签发/下发；缺失或旧令牌按非域 PTY 兼容。

### 2.2 事件表

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| C→S | `pty:open` | `{ ptyId, cols, rows }` | 拉起 Shell；`cwd` 使用令牌锁定值，**不接受客户端目录**；`ptyId` 必须 `=== token.ptyId` |
| S→C | `pty:started` | `{ ptyId, shell, cwd, cols, rows }` | Shell 就绪回执 |
| 双向 | `pty:data` | `{ ptyId, data }` | base64 字节块（UTF-8/ANSI 任意字节，块边界可切断） |
| C→S | `pty:resize` | `{ ptyId, cols, rows }` | 终端尺寸（5..500 列 / 5..300 行，越界钳制） |
| C→S | `pty:close` | `{ ptyId }` | 主动关闭（关 Tab） |
| S→C | `pty:exit` | `{ ptyId, exitCode, signal, reason? }` | 进程退出（`reason: 'idle_timeout' \| 'session_ended' \| 'controller_disconnected'`） |
| S→C | `pty:error` | `{ ptyId, code, message }` | 错误码见 §4 |

**输出背压**：controller-api 按绑定浏览器 socket 的真实写缓冲水位（engine.io 传输层 `writableLength` / `bufferedAmount`）计量，超过 256 KiB 高水位时丢弃当前块并只发送一次 `pty:error { code: 'OUTPUT_DROPPED' }`（不重传），回落至 128 KiB 低水位以下恢复转发；agent-gear 仅逐块 base64 透传，不做执行侧伪高水位。

### 2.3 强绑定与幂等

- `pty:open` 的 `ptyId` 与 `token.ptyId` 不一致 → `pty:error { code: 'SESSION_MISMATCH' }` 并断开连接；
- 连接内其余事件（`pty:data` / `pty:resize` / `pty:close`）携带非绑定 `ptyId` → `pty:error { code: 'PTY_NOT_FOUND' }`，幂等容忍、不透传、不断连；
- 进程退出后的迟到事件同样按 `PTY_NOT_FOUND` 幂等处理。

## 3. controller-api ↔ agent-gear（默认命名空间定向中继）

复用 agent-gear 既有出站 Socket.IO 连接，controller-api 按 `controllerId` 定向 emit；`ptyId` 为关联键。

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| S→C | `pty:open` | `{ ptyId, sessionId, cwd, cols, rows, resourceScopeId? }` | cwd 为令牌锁定值（平台口径下发）；`resourceScopeId` 仅双重门控满足时携带 |
| S→C | `pty:data` | `{ ptyId, data }` | 透明转发（输入限速在 controller-api 执行） |
| S→C | `pty:resize` | `{ ptyId, cols, rows }` | 钳制后值 |
| S→C | `pty:close` | `{ ptyId }` | 主动关闭 / 会话结束 / 断连回收 |
| C→S | `pty:started` | `{ ptyId, shell, cwd, cols, rows }` | Shell 就绪 |
| C→S | `pty:data` | `{ ptyId, data }` | 输出 base64 |
| C→S | `pty:exit` | `{ ptyId, exitCode, signal, reason? }` | 进程退出 |
| C→S | `pty:error` | `{ ptyId, code, message }` | 错误码见 §4 |

**断连语义**：agent-gear 与 controller-api 的默认命名空间断开时，agent-gear **全量回收全部 PTY 进程组**（与 ACP 进程 `acp:reconcile` 恢复语义相反）；重连对账（`acp:reconcile`）同样触发全量回收。

## 4. 错误码

| code | 触发 | 消费方处理 |
|------|------|-----------|
| `TOKEN_INVALID` | 握手期令牌缺失/伪造/过期/重复消费（统一拒绝码） | 连接拒绝（`connect_error`），前端提示重新开启 |
| `SESSION_MISMATCH` | `ptyId` 不属于令牌绑定连接 | 拒绝并断开（防跨会话/跨 Tab 操作） |
| `PTY_LIMIT_SESSION` | 单会话并发 > 2 | 拒绝新建，前端提示上限 |
| `PTY_LIMIT_CONTROLLER` | 单控制器并发 > 8 | 拒绝新建，前端提示上限 |
| `PTY_UNAVAILABLE` | `node-pty` 缺失 / 探测失败 | 拒绝新建，前端提示能力缺失 |
| `PTY_NOT_FOUND` | `resize`/`close`/`data` 目标不存在（含迟到事件） | 忽略并回错误（幂等容忍） |
| `SPAWN_FAILED` | Shell 启动失败（cwd 不存在/不可执行等） | 前端提示失败原因 |
| `RATE_LIMITED` | `pty:data` 输入超速 | 丢弃该块并提示 |
| `OUTPUT_DROPPED` | 输出背压溢出丢弃 | 提示「输出可能缺失」（不重传） |
| `IDLE_TIMEOUT` | 无输入 30 分钟回收 | `pty:exit { reason: 'idle_timeout' }`，前端提示可重开 |

## 5. 生命周期与清理

触发点：

1. `pty:close`（关 Tab）；
2. 进程自然退出；
3. 会话 `ended`（同 `sessionId` 的 `acp:stopped` 收敛）→ controller-api 批量关闭该会话全部绑定连接并发 `pty:close`；
4. 浏览器 Socket 断开 → controller-api 向 agent-gear 发 `pty:close` 回收；
5. controller-api 与 agent-gear 连接断开 → agent-gear 全量回收；
6. 空闲 30 分钟无输入 → agent-gear 回收并上报 `pty:exit { reason: 'idle_timeout' }`。

清理口径：

- POSIX：`detached: true` 进程组 `SIGTERM` → 5s 存活探测 → `SIGKILL`；
- Windows：ConPTY 侧 `node-pty.kill()` 仅杀根进程，必须复用 `taskkill /PID <pid> /T /F` 进程树兜底，并以 `process.kill(pid)` 兜底；
- 无僵尸进程。

## 6. 审计与可观测性

- 审计仅记录 `pty opened` / `pty closed` 元数据：`userId / tenantId / workspaceId / sessionId / controllerId / cwd / ptyId / durationMs`；
- **严禁记录击键内容与输出明文**；`pty:data` 零日志；
- 令牌不入日志（REDACT）；
- 高频 `pty:data` 不逐条开 span（与 `acp:message` / `port-forward:data` 同口径），仅在连接生命周期与 `pty:open` / `pty:close` 批次开 span。

## 7. 相关契约

- `contracts/agent-session.graphql`：`SessionPtyToken` / `Session.ptyAvailable` / `createSessionPtyToken`；
- `contracts/agent-controller.graphql`：`Controller.ptyAvailable`；
- `contracts/agent-controller-websocket.md`：基础 Socket.IO 协议与 `register` 载荷；
- `contracts/observability.md`：结构化日志、追踪与 REDACT 口径。
