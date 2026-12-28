# 交互式 PTY 终端 WebSocket 契约（pty-websocket）

## 1. 概述

定义会话内嵌交互式 PTY 终端（Web Terminal，Issue #725）及原生 TUI 双轨接入（Issue #893）的两段通信契约：

- **浏览器 ↔ controller-api**：独立 Socket.IO 命名空间 `/pty`，由 agent-api 签发的一次性令牌握手准入；
- **controller-api ↔ agent-gear**：复用既有默认命名空间，按 `controllerId` 定向中继 `pty:*` 事件。

**三种启动模式（`launchMode`）**：`SHELL`（既有登录 Shell 交互终端）、`TUI_ATTACH`（轨道 A：受控原生 TUI 接管进程）、`PTY_CLI`（轨道 B：PTY_CLI 会话级持久受控 CLI 进程）。旧令牌缺失 `launchMode` 时按 `SHELL` 兼容。

**严格解耦**：`pty:*` 为平台托管的临时交互通道，**不写入 `sessionterminals`、不写入 `acpmessages`、不走 ACP 协议**，与只读终端流（Issue #682）零冲突；大流量字节流不经过 GraphQL / MongoDB / Redis。

### 1.1 传输基线

- 协议：Socket.IO v4+；
- 传输：WebSocket 强制（`transports: ['websocket']`），不使用 HTTP 长轮询；
- 浏览器连接：`reconnection: false`（一次性令牌不可复用，断线即提示重新开启）；
- 握手凭据：`handshake.auth.token`，**禁止放入 URL / query**（防中间层访问日志泄露）；
- 单块 `pty:data` ≤ 64 KiB；命名空间内 `maxHttpBufferSize` 继承服务端 16 MB 上限。

## 2. 浏览器 ↔ controller-api（`/pty` 命名空间）

### 2.1 握手与令牌

1. 浏览器先调用 agent-api GraphQL：
   - `createSessionPtyToken(sessionId)`（`SHELL` / `PTY_CLI`），或
   - `beginSessionTerminalTakeover(sessionId)`（`TUI_ATTACH`，令牌只随接管结果一次性签发）；
2. 以 `io(endpoint + '/pty', { auth: { token }, transports: ['websocket'], reconnection: false })` 连接；
3. controller-api 在 `nsp.use` 中间件中 `GETDEL pty:token:{token}` 一次性消费令牌（TTL 60s）：
   - 无 `auth.token` → 拒绝 `TOKEN_INVALID`；
   - `GETDEL` 返回 `null`（不存在/已过期/已消费/伪造）→ **统一拒绝 `TOKEN_INVALID`**（不区分三态，不泄露令牌存在性；服务端结构化日志以 `reason: 'missing' | 'not_found_or_consumed'` 保留监控口径）；
   - claims 非法/缺字段 → 拒绝 `TOKEN_INVALID`；
   - 失败统一通过 `connect_error` 返回，`message` 即错误码。
4. **claims 结构（Redis `pty:token:{token}`，不下发浏览器）**：

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `userId` / `tenantId` / `workspaceId` | `string` | 是 | 归属与多租户绑定 |
| `sessionId` / `controllerId` | `string` | 是 | 会话与控制器绑定 |
| `cwd` | `string` | 是 | 服务端锁定目录（`worktreePath ?? cwd`），浏览器不可指定 |
| `ptyId` | `string` | 是 | `{sessionId}:{uuid}`；一连接一令牌一 `ptyId` |
| `launchMode` | `'SHELL' \| 'TUI_ATTACH' \| 'PTY_CLI'` | 否 | 缺失按 `SHELL` 兼容；旧令牌兼容 |
| `takeoverPtyId` | `string` | 否 | 仅 `TUI_ATTACH`，与 `ptyId` 同值（防旧令牌复用）；非 `TUI_ATTACH` 不得出现 |
| `command` | `string[]` | 否 | 仅 `TUI_ATTACH`：agent-api 已解析并复核的 `tuiAttachCommand` argv（占位符已替换）；**不下发浏览器、不写 `pty:bind`，仅内部透传 agent-gear**；`SHELL` / `PTY_CLI` 恒缺省（PTY_CLI 启动命令只经 `cli:start` 下发） |
| `resourceScopeId` | `string` | 否 | 仅当 `ResourceScope.status === 'ACTIVE'` 且 `session.controllerId === scope.controllerId` 时签发/下发；缺失或旧令牌按非域 PTY 兼容 |

5. 握手/打开期安全校验：
   - `pty:bind:{ptyId}` 已存在且 `sessionId` / `controllerId` / `launchMode` 与 claims 不一致 → 拒绝 `LAUNCH_MODE_MISMATCH` 并断开；
   - `TUI_ATTACH`：`Session.terminalTakeoverActive === true` 且 `Session.terminalTakeoverPtyId === claims.ptyId` 且 `controllerId` 匹配，否则拒绝 `TAKEOVER_NOT_ACTIVE`；
   - `PTY_CLI`：`Session.protocolMode === 'PTY_CLI'`、状态为 `connecting` / `idling` / `running`、`Session.activePtyId === claims.ptyId` 且 `controllerId` 匹配，否则拒绝 `CLI_SESSION_NOT_RUNNING`（`activePtyId` 已变化但会话仍在运行态时按旧令牌统一 `TOKEN_INVALID`）；
   - `SHELL`：保持既有口径（未接管 ACP 会话可用；接管中会话由 agent-api 拒绝签发）。
6. 握手成功后连接终身绑定令牌 claims。多终端 = 每 Tab 各自申请令牌并建立独立连接。

### 2.2 事件表（浏览器侧）

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| C→S | `pty:open` | `{ ptyId, cols, rows }` | 载荷不含 `launchMode` / `command`；模式由 token claims 决定；`ptyId` 必须 `=== token.ptyId`；`cwd` 使用令牌锁定值 |
| S→C | `pty:started` | `{ ptyId, shell, cwd, cols, rows, launchMode?, attached?, replayBytes? }` | `SHELL` 保持旧形状；`TUI_ATTACH` / `PTY_CLI` 追加 `launchMode`、`attached`（`TUI_ATTACH=false`；`PTY_CLI` 新启动 `false`、附着已有进程 `true`），附着回放时携带 `replayBytes`；`shell` 对受控命令为首项可执行文件名（不回传敏感 env / 完整 argv） |
| 双向 | `pty:data` | `{ ptyId, data }` | base64 字节块（UTF-8/ANSI 任意字节，块边界可切断）；`PTY_CLI` 附着时历史回放 `pty:data` 先于实时流发送；**零日志、零落库** |
| C→S | `pty:resize` | `{ ptyId, cols, rows }` | 终端尺寸（5..500 列 / 5..300 行，越界钳制） |
| C→S | `pty:close` | `{ ptyId }` | 载荷不变；语义按 `launchMode` 区分：`SHELL` 关闭即回收；`TUI_ATTACH` 关闭即回收并等待 `pty:exit` 退出确认；`PTY_CLI` 仅分离当前浏览器连接（不杀会话级进程） |
| S→C | `pty:exit` | `{ ptyId, exitCode, signal, reason?, launchMode? }` | `reason` 扩展为 `user_close \| client_disconnected \| session_ended \| controller_disconnected \| idle_timeout \| cli_exit \| takeover_cancelled`；`TUI_ATTACH` / `PTY_CLI` 追加 `launchMode`；**仅在 agent-gear 确认进程组完整退出后发出**（TUI_ATTACH 的退出确认信号；严禁 `killTree` 后同步提前 emit） |
| S→C | `pty:error` | `{ ptyId, code, message, launchMode? }` | 错误码见 §4；`TUI_ATTACH` / `PTY_CLI` 追加 `launchMode` |

**输出背压**：controller-api 按绑定浏览器 socket 的真实写缓冲水位（engine.io 传输层 `writableLength` / `bufferedAmount`）计量，超过 256 KiB 高水位时丢弃当前块并只发送一次 `pty:error { code: 'OUTPUT_DROPPED' }`（不重传），回落至 128 KiB 低水位以下恢复转发；agent-gear 仅逐块 base64 透传，不做执行侧伪高水位。

### 2.3 强绑定、幂等与多标签最新赢家

- `pty:open` 的 `ptyId` 与 `token.ptyId` 不一致 → `pty:error { code: 'SESSION_MISMATCH' }` 并断开连接；
- `TUI_ATTACH` 的 `takeoverPtyId` 与 `ptyId` 不一致 → 打开期 `LAUNCH_MODE_MISMATCH` 并断开；会话接管已释放/过期 → `TAKEOVER_NOT_ACTIVE` 并断开；
- `PTY_CLI` 会话未运行/已结束/无活跃 `activePtyId` → `CLI_SESSION_NOT_RUNNING` 并断开；旧 `ptyId` 令牌统一按 `TOKEN_INVALID` 处理；
- 连接内其余事件（`pty:data` / `pty:resize` / `pty:close`）携带非绑定 `ptyId` → `pty:error { code: 'PTY_NOT_FOUND' }`，幂等容忍、不透传、不断连；
- 进程退出后的迟到事件同样按 `PTY_NOT_FOUND` 幂等处理。

**多标签/多连接并发附着（仅 `PTY_CLI`；单活跃查看者、最新赢家）**：

- controller-api 内存 `bindingsByPtyId` 对同一 `ptyId` 只保留一个当前浏览器绑定（最新 `pty:open` 赢家）；
- 新连接到达时，旧连接收到 `pty:error { ptyId, code: 'ATTACH_REPLACED', message }` 后由服务端断开（`socket.disconnect(true)`），旧连接前端提示「已在其他页面打开终端」；
- 旧 socket 的 `disconnect` / `pty:close` 处理器必须按 `bindingsBySocket.get(socketId)` 与 `bindingsByPtyId` 校验当前归属（**`socketId` 守卫**）：已被替换的旧连接断开时**不得**向 agent-gear 发 `pty:close`、不得删除新绑定、不得影响会话级进程/`activePtyId`；
- `TUI_ATTACH` 仍一连接一令牌；浏览器断开即向 agent-gear 发 `pty:close` → 回收进程 → 触发自动释放接管恢复（无多标签并发语义）。

### 2.4 PTY_CLI 持久附着与有界回放

- agent-gear 为每个 PTY_CLI 会话维护会话级持久进程 + **有界输出环形缓冲**（最近 64 KiB 原始字节，超出丢最旧；不落盘/不落库/不记日志）；
- 浏览器断开/关 Tab/`pty:close` 仅分离查看者，不回收进程；重连经 `createSessionPtyToken` 获取新一次性令牌（同一 `ptyId`、`attach=true`）后 `pty:open` 命中已存在进程：不重新 spawn，先发送 `pty:started { launchMode:'PTY_CLI', attached:true, replayBytes }`，随后以 `pty:data` 回放缓冲快照（回放起点回退至最近安全边界、上限 64 KiB），再接续实时输出；前端收到 `pty:started(attached:true)` 后重置终端并一次写入回放；
- 若进程已退出但缓冲仍存在（会话在 `ended` 前短暂窗口），`pty:open` 返回 `pty:exit` 快照或 `PTY_NOT_FOUND`（按 `Session.status` 已 `ended` 先拦截）；前端展示已结束；
- `SHELL` 与 `TUI_ATTACH` 维持「浏览器断开/`pty:close` 即回收进程」语义；`TUI_ATTACH` 回收后 agent-gear 上报 `pty:exit{reason:'client_disconnected'}` → controller-api 发布 `session:takeover`；**结束接管必须等待该 `pty:exit` 确认**。

### 2.5 并发配额

- 单控制器全部 `launchMode` 并发 PTY 上限 **8**（`PTY_MAX_PER_CONTROLLER`，含 `PTY_CLI` 会话级进程与 `TUI_ATTACH` 接管进程）；
- 单会话分模式上限：`SHELL ≤ 2`、`TUI_ATTACH ≤ 1`、`PTY_CLI ≤ 1`；
- 超限拒绝：`PTY_LIMIT_SESSION` / `PTY_LIMIT_CONTROLLER`（`cli:start` 失败回执错误 `pty limit exceeded` 并清理会话启动，不静默排队/降级）；
- 配额释放：`SHELL`/`TUI_ATTACH` 关闭进程即释放；`PTY_CLI` 仅在进程退出 / 会话关闭 / 控制器断开时释放。

## 3. controller-api ↔ agent-gear（默认命名空间定向中继）

复用 agent-gear 既有出站 Socket.IO 连接，controller-api 按 `controllerId` 定向 emit；`ptyId` 为关联键。

| 方向 | 事件名 | 载荷 | 说明 |
|------|--------|------|------|
| S→C | `pty:open` | `{ ptyId, sessionId, cwd, cols, rows, resourceScopeId?, launchMode?, command?, hookEnvName?, attach? }` | `cwd` 为令牌锁定值；`SHELL` 可缺省新字段（旧行为）；`command` 仅由 controller-api 从令牌 claims 透传（仅 `TUI_ATTACH`），浏览器不可控；`PTY_CLI` 为附着 `attach:true` 且**不携带 `command`**；`hookEnvName` 在 `cli:start` 启动链路使用；`resourceScopeId` 仅双重门控满足时携带 |
| S→C | `pty:data` | `{ ptyId, data }` | 透明转发（输入限速在 controller-api 执行） |
| S→C | `pty:resize` | `{ ptyId, cols, rows }` | 钳制后值 |
| S→C | `pty:close` | `{ ptyId, launchMode?, reason?, ackIfMissing? }` | 主动关闭 / 会话结束 / 断连回收 / 服务端强制关闭（`session:command pty:close` 路由）。**`TUI_ATTACH` 退出确认语义**：若 agent-gear 无对应运行条目且 `launchMode:'TUI_ATTACH'` + `ackIfMissing:true`，立即回 `pty:exit { ptyId, launchMode:'TUI_ATTACH', exitCode:null, signal:null, reason:'takeover_cancelled' }`；若存在运行条目，异步终止进程组并**等待进程组完整退出后**才回执 `pty:exit`（严禁 killing 后同步提前 emit，也不得超时伪回执）；`PTY_CLI` 的 `pty:close` 仅 detach（agent-gear 忽略/不杀进程，清理走 `cli:stop`） |
| C→S | `pty:started` | `{ ptyId, shell, cwd, cols, rows, launchMode?, attached?, replayBytes? }` | 就绪回执；`PTY_CLI` 附着为 `attached:true` |
| C→S | `pty:data` | `{ ptyId, data }` | 输出 base64（回放先于实时流） |
| C→S | `pty:exit` | `{ ptyId, exitCode, signal, reason?, launchMode? }` | 进程组完整退出确认（reason 枚举见 §2.2） |
| C→S | `pty:error` | `{ ptyId, code, message, launchMode? }` | 错误码见 §4 |

**断连语义**：agent-gear 与 controller-api 的默认命名空间断开时，agent-gear **全量回收全部 PTY 进程组**（与 ACP 进程 `acp:reconcile` 恢复语义相反）；重连对账（`acp:reconcile`）同样触发全量回收。

### 3.1 `pty:bind:{ptyId}` 绑定（唯一写方：controller-api）

- **Redis key**：`pty:bind:{ptyId}`；**唯一写方 controller-api**；
- **值**：`{ ptyId, sessionId, controllerId, launchMode, attach, userId, tenantId, socketId, attachedAt, updatedAt }`（**不含 `command`、不含令牌**）；
- **TTL**：`EX 86400`（24h 上限），每次附着/续租刷新（`attachedAt` 保留首次附着时间，`updatedAt` 为最近刷新时间）；
- **写入/刷新时机**：`/pty` 握手成功时按令牌 claims 写入/校验（已存在且 `sessionId`/`controllerId`/`launchMode` 不一致 → 拒绝 `LAUNCH_MODE_MISMATCH`；一致则复用并更新 `socketId`/`updatedAt`，附加 `pty:open` 重写绑定），`TUI_ATTACH` 与 `PTY_CLI` 均写（`SHELL` 保持旧行为不强制写）；
- **清理时机**：`pty:exit` / `pty:error` 终止、`PTY_CLI` `cli:stopped` / 会话关闭删除 / `session:ended`、控制器离线断连全量清理、握手 `rejectOpen`；`pty:exit` 迟到幂等忽略（绑定不存在即忽略）；已被替换旧连接的 `disconnect` 因 `socketId` 守卫不得清理新绑定。

## 4. 错误码

| code | 触发 | 消费方处理 |
|------|------|-----------|
| `TOKEN_INVALID` | 握手期令牌缺失/伪造/过期/重复消费（统一拒绝码）；`PTY_CLI` 旧 `ptyId` 令牌 | 连接拒绝（`connect_error`），前端提示重新开启 |
| `SESSION_MISMATCH` | `pty:open` 的 `ptyId` 不属于令牌绑定连接 | 拒绝并断开（防跨会话/跨 Tab 操作） |
| `PTY_LIMIT_SESSION` | 单会话并发上限：`SHELL > 2`（或 `TUI_ATTACH > 1` / `PTY_CLI > 1`） | 拒绝新建，前端提示上限 |
| `PTY_LIMIT_CONTROLLER` | 单控制器并发 > 8 | 拒绝新建，前端提示上限 |
| `PTY_UNAVAILABLE` | `node-pty` 缺失 / 探测失败 | 拒绝新建，前端提示能力缺失 |
| `PTY_NOT_FOUND` | `resize`/`close`/`data` 目标不存在（含迟到事件） | 忽略并回错误（幂等容忍） |
| `SPAWN_FAILED` | Shell/受控命令启动失败（cwd 不存在/不可执行等） | 前端提示失败原因 |
| `RATE_LIMITED` | `pty:data` 输入超速 | 丢弃该块并提示 |
| `OUTPUT_DROPPED` | 输出背压溢出丢弃 | 提示「输出可能缺失」（不重传） |
| `IDLE_TIMEOUT` | 无输入 30 分钟回收 | `pty:exit { reason: 'idle_timeout' }`，前端提示可重开 |
| `LAUNCH_MODE_MISMATCH` | 令牌 claims 的 `launchMode` 与 `pty:bind`/事件/会话状态不符（如对非接管会话使用 `TUI_ATTACH`、对 ACP 会话使用 `PTY_CLI`、`takeoverPtyId` 不匹配） | 拒绝并断开；前端提示重新开启 |
| `COMMAND_INVALID` | 服务端下发或 agent-gear 复核 argv 失败（占位符残留、shell 元字符、长度越界） | `pty:error`；不启动进程 |
| `TAKEOVER_NOT_ACTIVE` | 接管已释放/过期后到达的 `pty:open` 或旧 TUI 令牌 | 拒绝连接，前端提示「接管已结束」并回到 Chat |
| `ATTACH_REPLACED` | 同一 `PTY_CLI` `activePtyId` 新连接附着成功替换旧连接（最新赢家） | 旧连接收到后由服务端断开；前端提示「已在其他页面打开终端」；旧 disconnect 受 `socketId` 守卫不发 `pty:close` |
| `CLI_SESSION_NOT_RUNNING` | PTY_CLI 会话级进程未启动或已退出时附着/打开 | `pty:error`/握手拒绝；前端提示会话未运行/已结束 |
| `HOOK_UNAVAILABLE` | 本地 Hook 监听器无法启动（端口/套接字不可用） | `cli:start` 失败并中止启动（不降级为无 Hook 运行，避免状态灯永久失真）；会话启动失败收敛 |

> 既有 `TOKEN_INVALID` / `SESSION_MISMATCH` / `PTY_*` / `SPAWN_FAILED` / `RATE_LIMITED` / `OUTPUT_DROPPED` / `IDLE_TIMEOUT` 语义不变。

## 5. 生命周期与清理

触发点：

1. `pty:close`（浏览器主动关 Tab）；
2. 进程自然退出（含 `PTY_CLI` 正常/异常退出 `reason:'cli_exit'`）；
3. 会话 `ended`（`session:command pty:close` 服务端强制关闭）→ controller-api 下发 `pty:close` 给控制器、向绑定浏览器发送 `pty:exit` 并清理绑定；`TUI_ATTACH` 等待控制器 `pty:exit` 确认；`PTY_CLI` 同步下发 `cli:stop` 并清理；
4. 浏览器 Socket 断开：
   - `SHELL` / `TUI_ATTACH` → controller-api 向 agent-gear 发 `pty:close` 回收（`TUI_ATTACH` 登记 `serverCloseRequests` 等待 `pty:exit` 发布 `session:takeover`；`reason:'client_disconnected'`）；
   - `PTY_CLI` → 仅 detach/清理 viewer 绑定，**不杀会话级进程**；
5. controller-api 与 agent-gear 连接断开 → 触发 `handleControllerOffline`：发布 TUI 接管 `pty_error{code:'CONTROLLER_OFFLINE'}`、清理 PTY bind、`cliHookStatusService` 将 PTY_CLI 会话收敛 `ended`（`error:'CONTROLLER_OFFLINE'`）；agent-gear 本地全量回收；
6. 空闲 30 分钟无输入（仅 `SHELL` 适用）→ agent-gear 回收并上报 `pty:exit { reason: 'idle_timeout' }`；`PTY_CLI` 持久不按空闲回收。

清理口径：

- POSIX：`detached: true` 进程组 `SIGTERM` → 5s 存活探测 → `SIGKILL`；
- Windows：ConPTY 侧 `node-pty.kill()` 仅杀根进程，必须复用 `taskkill /PID <pid> /T /F` 进程树兜底，并以 `process.kill(pid)` 兜底；
- `pty:exit` 严格在进程组完整退出确认后发出；无僵尸进程。

## 6. 审计与可观测性

- 审计仅记录 `pty opened` / `pty closed` 元数据：`userId / tenantId / workspaceId / sessionId / controllerId / cwd / ptyId / durationMs`，双轨扩展记录 `launchMode`、`harnessKey`（可获取时）、退出码与触发方式；
- 握手/令牌拒绝日志仅记录 `component:'pty'`、`event:'token_rejected'`、`reason`、`sessionId/controllerId/ptyId`，**不记录令牌原文、claims.command、headers**；
- **严禁记录击键内容与输出明文**；`pty:data` 零日志、零落库；
- 令牌 / `ptyToken` / `ZAG_HOOK_TOKEN` / `hookToken` 等走 `contracts/observability.md` REDACT；
- 高频 `pty:data` 不逐条开 span（与 `acp:message` / `port-forward:data` 同口径），仅在连接生命周期与 `pty:open` / `pty:close` 批次开 span。

## 7. 相关契约

- `contracts/agent-session.graphql`：`SessionPtyToken`（含 `launchMode` / `attach`）/ `Session.ptyAvailable` / `createSessionPtyToken` / `beginSessionTerminalTakeover` / `endSessionTerminalTakeover`；
- `contracts/agent-controller.graphql`：`Controller.ptyAvailable` / `Controller.ptyFeatures`；
- `contracts/agent-controller-websocket.md`：基础 Socket.IO 协议、`register` 载荷（`ptyAvailable` / `ptyFeatures`）与本地 Harness 同步；
- `contracts/agent-session-websocket.md`：`session:command pty:close` 路由、`acp:suspend` / `cli:start` / `cli:stop` / `cli:hook:status` / `session:takeover`；
- `contracts/observability.md`：结构化日志、追踪与 REDACT 口径。
