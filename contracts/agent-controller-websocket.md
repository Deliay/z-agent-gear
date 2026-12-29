# Agent Controller WebSocket Protocol v1

## 1. 概述

定义 Agent 控制器守护进程与 controller-api 之间的 WebSocket 通信契约。

### 1.1 角色

| 角色 | 说明 |
|------|------|
| Controller | 运行在用户机器上的守护进程（Socket.IO 客户端） |
| controller-api | 中央服务器的 Socket.IO 服务端 |

### 1.2 传输层

- 协议：Socket.IO v4+
- 传输：WebSocket（强制，不使用 HTTP 长轮询）
- 客户端自动重连：指数退避（初始 1s，最大 60s）

---

## 2. 事件协议

### 2.1 事件总览

| 方向 | 事件名 | 说明 |
|------|--------|------|
| Controller → Server | `register` | 连接后立即发送，用于身份认证 |
| Server → Controller | `registered` | 注册认证成功 |
| Server → Controller | `error` | 注册认证失败 |
| Controller → Server | `heartbeat` | 每 30s 发送一次，维持在线状态 |
| Controller → Server | `unregister` | 控制器主动注销 |
| Server → Controller | `unregistered` | 注销成功确认 |
| Server → Controller | `shutdown` | 服务器强制断开连接 |
| Server → Controller | `acp:reconcile` | 重连后下发权威存活 sessionId 列表 |
| 双向 | `pty:*` | 交互式 PTY 定向中继（`pty:open` / `pty:data` / `pty:resize` / `pty:close` / `pty:started` / `pty:exit` / `pty:error`；详见 `contracts/pty-websocket.md` §3） |
| Server → Controller | `harness:specs` | 本地控制器运行期 Harness 动态规格全量替换下发（§2.6.1） |
| Controller → Server | `harness:specs:result` | 本地控制器 Harness 规格应用回执（保持 `applied:boolean`，§2.6.1） |
| Server → Controller | `scope:init` | 初始化资源进程域（`session:command` 中继，payload `{ type, requestId, controllerId, scopeId, generation }`） |
| Server → Controller | `scope:release` | 释放资源进程域（payload `{ type, requestId, controllerId, scopeId, generation? }`，幂等） |
| Server → Controller | `scope:reconcile` | 对账存量域（payload `{ type, requestId, controllerId, desired: [{ scopeId, generation, action: 'KEEP' \| 'RELEASE' }] }`） |
| Controller → Server | `scope:adopted` | 启动/重连上报本地已接管域：`{ scopes: [{ scopeId, generation, active, dockerProxyEnabled }] }`（无存活域也必须发送 `{ scopes: [] }`） |
| Controller → Server | `scope:init:result` | 初始化回执：`{ requestId, scopeId, success, error?, runtime?: { cgroupV2, dockerProxy, tmpPath, proxySocket } }` |
| Controller → Server | `scope:release:result` | 释放回执：`{ requestId, scopeId, success, error?, details?: { cgroupKilled, containersRemoved, networksRemoved, volumesRemoved, proxyStopped, tmpRemoved } }` |
| Controller → Server | `scope:reconcile:result` | 对账回执：`{ requestId, scopes: [{ scopeId, generation, active, released }] }` |

**scope 协议语义**：`scopeId` 仅接受 MongoDB ObjectId hex（`^[a-f0-9]{24}$`），非法直接拒绝并写错误结果；controller-api 收到 `scope:*:result` 后写入 Redis 结果键 `scope:result:{requestId}`（JSON，`EX 60`）并向 `scope:status` 发布事件信封（`controllerId/scopeId/requestId/success/error/runtime/details` 及 `_meta.traceparent`）；`scope:release` 宿主找不到域（`SCOPE_NOT_FOUND`）视为幂等成功；同一 scopeId 的 init/release 串行执行，释放后拒绝迟到 init（`SCOPE_RELEASING`）。

### 2.2 `register`（Controller → Server）

连接建立后客户端发送的第一个事件。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `key` | `string` | 是 | 完整控制器 Key |
| `hostname` | `string` | 是 | 机器主机名 |
| `version` | `string` | 是 | 控制器 semver 版本号（如 `1.2.3`） |
| `homeDir` | `string` | 否 | 控制器本机 `os.homedir()`（用于 `~` 展开与路径归属校验；旧版本控制器可不上报） |
| `platform` | `string` | 否 | 控制器本机 `os.platform()`（`linux`/`darwin`/`win32`，用于路径归一化比较；旧版本控制器可不上报） |
| `ptyAvailable` | `boolean` | 否 | 交互式 PTY 终端能力（agent-gear 动态 import `node-pty` 探测结果；严格布尔归一化写入 `controllers.ptyAvailable`，未上报/旧版本缺省 false） |
| `ptyFeatures` | `object` | 否 | 交互式 PTY 高级能力：`{ tuiAttach: boolean, ptyCliHook: boolean }`。**不可信白名单归一**：两个布尔字段均严格 `=== true` 才为 true；`ptyAvailable !== true` 时强制归一 `{ tuiAttach: false, ptyCliHook: false }`；旧控制器缺失/非法同样缺省双 false，写入 `controllers.ptyFeatures`。`tuiAttach` 门控轨道 A 接管，`ptyCliHook` 门控轨道 B PTY_CLI 创建/启动/Hook；任一为 false 平台按不支持降级 |
| `resourceScopeCapabilities` | `object` | 否 | 资源进程域能力上报：`{ supported: boolean, cgroupV2: boolean, dockerProxy: boolean, platform?: 'linux' \| 'darwin' \| 'win32' }`；controller-api 白名单归一化（布尔严格 `=== true`、platform 仅枚举三值，非法/缺省/旧版归一 `null`）写入 `controllers.resourceScopeCapabilities`，不破坏既有握手 |
| `gatewayCapabilities` | `object` | 否 | 端口网关连接级能力协商：`{ concurrentHttp?: boolean, wsProxy?: boolean }`；controller-api 仅保存在进程内存 `controllerSockets`（不落库，断连/注销/接管即清理），缺省/非法归一 `{ concurrentHttp: false, wsProxy: false }`（旧版 `agent-gear` 向后兼容，由 controller-api 走按需补建隧道 + per-tunnel FIFO 串行路径并即时回 `501 WS_PROXY_UNSUPPORTED`） |

> 注：`homeDir`/`platform` 为可选字段，旧版本控制器不上报时服务端按字段缺失处理，不破坏既有握手。GraphQL 契约（`CreateSessionInput.existingWorktreePath`、错误码 `BAD_USER_INPUT`）不变。
>
> **接管语义**：服务端完成 key / bcrypt / major 版本校验后，新连接**原子接管**该 Key 的既有 session（`session:<keyId>` 覆盖为新 socketId），不再用 `resumeToken` 作为抢占判据。旧 socket 若仍存在，服务端下发 `SESSION_REPLACED` 后断开；若为重启后残留的已死 socketId，则仅覆盖并继续注册。注册流程随后照常返回 `registered`。

### 2.3 `registered`（Server → Controller）

注册成功响应。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `controllerId` | `string` | 是 | 服务端分配的控制器 ID |

**客户端行为：** 收到后开始每 30s 发送 `heartbeat`。`initializing` 仅由 cloud-controller `/worker` 的 `registered` 返回（见 `cloud-controller-websocket.md` §2.3），controller-api 标准连接不发送。

### 2.4 `error`（Server → Controller）

注册失败响应。服务端发送后立即断开连接。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `code` | `ErrorCode` | 是 | 错误码 |
| `message` | `string` | 是 | 错误描述 |

**ErrorCode 枚举：**

| 值 | 含义 |
|----|------|
| `INVALID_KEY` | Key 无效（缓存中不存在或 bcrypt 验证失败） |
| `KEY_ALREADY_ONLINE` | **Deprecated**：旧服务端在 Key 已有活跃 session 时返回；新服务端不再下发（改为新连接接管） |
| `SESSION_REPLACED` | 当前连接已被同一 Key 的新登录接管；客户端应停止重连、不清除本地 Key，按服务端终止语义退出 |
| `VERSION_MISMATCH` | 控制器版本不兼容；客户端应输出明确升级指引后退出 |
| `RATE_LIMITED` | 注册频率超限 |

### 2.5 `heartbeat`（Controller → Server）

周期性心跳。

**Payload：** 空对象 `{}`

**服务端行为：** 刷新 session TTL。

### 2.6 `pty:*`（交互式 PTY 定向中继）

controller-api 复用本默认命名空间向 agent-gear 定向下发交互式 PTY 事件，`ptyId` 为关联键；完整事件表、错误码、配额与清理语义见 `contracts/pty-websocket.md`。

| 方向 | 事件名 | 载荷 |
|------|--------|------|
| Server → Controller | `pty:open` | `{ ptyId, sessionId, cwd, cols, rows, resourceScopeId?, launchMode?, command?, hookEnvName?, attach? }`（cwd 为令牌锁定值；`resourceScopeId` 仅 ACTIVE && controller 匹配时携带；`launchMode:'SHELL' \| 'TUI_ATTACH' \| 'PTY_CLI'`，`SHELL` 可缺省兼容旧版；`command` 仅 `TUI_ATTACH` 由令牌 claims 内部透传、浏览器不可控，`PTY_CLI` 不携带；`attach` 仅 `PTY_CLI` 附着已有进程时为 `true`） |
| Server → Controller | `pty:data` / `pty:resize` | 同浏览器侧（`pty:data` 为 base64 字节块） |
| Server → Controller | `pty:close` | `{ ptyId, launchMode?, reason?, ackIfMissing? }`。`TUI_ATTACH`：agent-gear 无对应运行条目且 `ackIfMissing:true` 时**立即**回 `pty:exit { ptyId, launchMode:'TUI_ATTACH', exitCode:null, signal:null, reason:'takeover_cancelled' }`；存在运行条目时异步终止进程组，**等待进程组完整退出后**才回执 `pty:exit`（严禁 kill 后同步提前 emit）；`PTY_CLI` 的 `pty:close` 仅 detach（清理走 `cli:stop`） |
| Controller → Server | `pty:started` | `{ ptyId, shell, cwd, cols, rows, launchMode?, attached?, replayBytes? }`（同浏览器侧；`PTY_CLI` 附着 `attached:true` 并先回放 64 KiB 有界缓冲再发实时 `pty:data`） |
| Controller → Server | `pty:data` | `{ ptyId, data }`（输出 base64；回放先于实时流） |
| Controller → Server | `pty:exit` | `{ ptyId, exitCode, signal, reason?, launchMode? }`（仅进程组完整退出后上报；reason 含 `cli_exit` / `takeover_cancelled` / `client_disconnected` 等） |
| Controller → Server | `pty:error` | `{ ptyId, code, message, launchMode? }`（新增错误码见 `pty-websocket.md` §4） |

**断连语义：** agent-gear 与 controller-api 连接断开或收到 `acp:reconcile` 时，**全量回收全部 PTY 进程组**（与 ACP 进程重连恢复语义相反）；`PTY_CLI` 会话级进程在其控制器连接断开时由 controller-api 清理绑定并把会话收敛 `ended`（`error:'CONTROLLER_OFFLINE'`）。

### 2.6.1 本地 Harness 规格同步

本地/非云控制器（`Controller.type !== 'cloud'`）的 Harness 动态规格通过 controller-api 默认命名空间同步（云容器走 `cloud-controller-websocket.md` §2.15，不经此通道）：

1. 控制器 `register` 成功后，controller-api 向 Redis 发布内部事件 `controller:registered`（`{ controllerId, type }`）；agent-api 订阅该事件并（去抖 1s）触发 `session:command` `harness:specs:sync { requestId, controllerId, specs }`。
2. controller-api 收到 `harness:specs:sync` 后校验目标控制器在线/非云，向该控制器默认命名空间 emit：

| 方向 | 事件名 | 载荷 |
|------|--------|------|
| Server → Controller | `harness:specs` | `{ requestId, harnessTypes: string[], specs: HarnessSpec[] }`；`specs` 元素字段见 `cloud-controller-websocket.md` §2.15（含 `protocolMode` / `tuiAttachCommand` / `ptyCliCommand` / `hookEnvName`），全量替换语义；装配范围为全部 `cloudworkloads(workloadKind='harness')` 行（内置 3 预设 + 自定义 harness；**不含 5 个保留内置 ACP key**），不按租户过滤；`harnessTypes` 与 `specs[].key` 集合一一对应 |
| Controller → Server | `harness:specs:result` | `{ requestId, applied: boolean, count: number, skipped?: Array<{ key, reason }>, error?: string }`；**保持 `applied:boolean`（不得改为 `success`）**；顶层非法整包 `applied:false,error:'invalid harness:specs payload'`，单项非法跳过并计入 `skipped`、其余合法项原子替换后 `applied:true,count=合法项数` |

3. controller-api 将结果写入 Redis 结果键 `harness:specs:{requestId}`（`EX 60`，JSON `{ requestId, success: applied, count, skipped?, error? }`——**Redis 结果键映射为 `success`**，供 agent-api 轮询消费）；`applied === true` 时顺带清除 `acp:capability:{controllerId}` 缓存。
4. 触发点：控制器上线 `controller:registered`、`harnessconfigs`/Harness 工作负载保存或删除（admin-api → agent-api `/internal/harness-registry/refresh` 同步本地控制器并失效能力）、`refreshAcpCapabilities` 前同步；失败/超时仅告警不阻断（下次 register/刷新收敛）。

### 2.7 `unregister`（Controller → Server）

控制器主动通知服务端即将断开。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `reason` | `string` | 是 | `user_detach` 或 `process_exit` |

**服务端行为：**

1. 校验会话所有权（`session:<keyId>` 仍指向本 socket）；已被接管的旧连接直接断开，不执行后续删除
2. 删除 Controller 记录
3. 删除 Key 记录
4. 清理 session
5. 回复 `unregistered`

### 2.8 `unregistered`（Server → Controller）

注销成功确认。

**Payload：** 空对象 `{}`

**客户端行为：** 清除本地配置中的 Key，**以退出码 `42` 退出进程**（服务端终止语义：容器入口不保活重启；详见 §3.7）。

### 2.9 `shutdown`（Server → Controller）

服务端强制断开。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `reason` | `string` | 是 | `key_revoked` |

**客户端行为：** 清除本地配置中的 Key，按 `reason` 分类**以退出码 `42`（服务端终止）或 `1`（失败类）退出进程**；详见 §3.7。云容器双连接模式下不直接退出，由 supervisor 统一关闭两端后按同一分类退出。

---

## 3. 连接生命周期

```
Controller                 controller-api
    │                            │
    │──Socket.IO connect─────────│
    │                            │
    │──emit("register")─────────│
    │                            ├──验证 Key
    │                            ├──检查 session 独占
    │                            │
    │  ←──emit("registered")────│  成功
    │                            │
    │  ──emit("heartbeat")────→ │  每 30s
    │                            │
    │  ──emit("unregister")────→│  主动注销
    │  ←──emit("unregistered")──│
    │                            │
    │  ←──emit("shutdown")──────│  服务端强制
```

### 3.1 心跳超时检测

- 控制器每 30s 发送 `heartbeat`
- 服务端每 15s 扫描：超过 60s 未收到心跳的 online 控制器标记为 offline
- 60s = 2 次心跳间隔 + 缓冲

### 3.2 速率限制

| 事件 | 限制 | 依据 |
|------|------|------|
| `register` | 每分钟最多 10 次 | 按 IP |
| `heartbeat` | 每 15s 最多 1 次 | 按 keyId |

### 3.3 单 session 控制

- 每个 Key 同一时间只有一个在线 session（新连接接管，旧连接退出）
- 注册校验通过后由新连接原子接管既有 session
- 旧 socket 若仍存活：服务端下发 `SESSION_REPLACED` 后断开连接
- 旧 socket 已不存在（如服务端重启后的残留 session）：直接覆盖，不影响新连接
- 断开 / 注销 / 心跳巡检均校验会话所有权（`session:<keyId>` 是否仍指向该 socket），被接管的旧连接不得删除新 session 或把 Controller 置为 offline
- 心跳巡检使用条件状态迁移（CAS），避免过期快照把刚接管的新连接再次下线

### 3.4 版本兼容

- 服务端校验 `version` major 字段
- major 不匹配时返回 `VERSION_MISMATCH`
- **一期 Break Change**：要求 major 为 `2`（旧版 major `1` 被拒绝）。原因：MCP 公网入口下线，旧版控制器无法提供 MCP 能力。

### 3.5 Key 生命周期

- 每个帐号仅允许一个未绑定的 Key
- 生成新 Key 时自动替换旧的未绑定 Key
- Key 绑定到控制器后永久生效（无过期/撤销）
- 解绑或注销时，Key 和 Controller 记录均被永久删除

### 3.6 重连对账

Controller 重连注册后，Server 下发 `acp:reconcile` 事件，Controller 据此清理孤儿进程和待清理会话。

#### `acp:reconcile`（Server → Controller）

Controller 重连注册成功后，Server 立即下发此事件。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `activeSessionIds` | `string[]` | 是 | 当前该 Controller 下所有活跃 Session ID 列表（权威来源） |
| `pendingKillSessionIds` | `string[]` | 是 | 需要强制终止的 Session ID 列表（待清理） |

**客户端行为：**

1. 遍历本地进程注册表（`~/.zag/processes.json`）中的每个进程
2. 对 `pendingKillSessionIds` 中的每个 sessionId：按注册表 PID 强制 kill 进程组，然后注销
3. 对注册表中存在但不在 `activeSessionIds` 中的条目（孤儿进程）：kill 进程组并注销
4. 对注册表中存在且在 `activeSessionIds` 中的条目：保留（正常运行）

### 3.7 进程退出码约定

客户端进程退出码与容器入口的保活策略绑定（云容器 / worker 容器）：

| 退出码 | 语义 | 容器入口行为 |
|--------|------|--------------|
| `42` | **服务端终止**：`unregistered`、`shutdown`（非失败类）、`connect_error(INVALID_TOKEN)`（token 已失效 = 已被服务端注销）、`error(SESSION_REPLACED)`（已被新登录接管） | 正常结束容器，**不重启** |
| `0` | **自发 / 信号退出**：`SIGINT` / `SIGTERM`、服务端主动 shutdown 收尾外的正常收尾 | 保活重启（被 `SIGTERM` 命中时与 K8s 删除 Pod 的入口信号并发，入口自身置位后不再重启） |
| `1` | **失败类**：`version_mismatch:*`、`error:*`（除 `INVALID_TOKEN`）、必须工作负载初始化失败 | 退避后自更新并重启 |

判定口径：信号前置 → 服务端终止覆盖失败（`INVALID_TOKEN` 虽匹配 `error:` 前缀仍归 `42`）→ 失败 `1` → 其余 `42`。分类实现为共享模块 `packages/agent-controller/src/exit-codes.ts`（`EXIT_SERVER_SHUTDOWN = 42`；`isFailureShutdownReason` 语义逐字不变）。

> 被 `SIGTERM` 命中后客户端正常收尾退出 `0`，容器内保活将其重新拉起（被误杀恢复）；K8s 删除 Pod 时入口自身同时收到 `SIGTERM` 并置位 `shutting_down`，不再重启。

---

## 4. cloud-controller 接入场景（向后兼容说明）

`agent-gear` 同时被用作 K8s 云端工作容器（详见 [`cloud-controller-websocket.md`](./cloud-controller-websocket.md)）。为支持该场景，客户端对 **controller endpoint** 的解析扩展为可携带 path/query，但**对本文档上文的 controller-api 旧行为零变化**。

### 4.1 endpoint 形态

| 场景 | endpoint 示例 | 解析结果 |
|------|--------------|----------|
| controller-api（既有） | `http://host:4001` | Socket.IO 默认 namespace `/`，无握手 query |
| cloud-controller（新增） | `wss://<cloud-controller-host>/worker?token=<one-time-token>` | namespace `/worker`，握手 query 携带 `token` |

- URL pathname 映射为 Socket.IO namespace（如 `/worker`）；URL search 映射为握手 query。
- 该解析由 `socket.io-client` v4 原生完成，客户端对两种 endpoint 透传同一连接逻辑；客户端另提供纯函数 `parseEndpoint(endpoint)` 用于测试锚定该口径。

### 4.2 兼容性约定

- **握手鉴权**：cloud-controller 场景下，鉴权 token 由握手 query（`?token=`）承载并在连接建立阶段校验，失败时服务端在握手阶段返回 `connect_error`（`INVALID_TOKEN`），不会进入 `register`；客户端**以退出码 `42` 退出**（token 已失效 = 已被服务端注销，容器入口不保活重启；详见 §3.7）。
- **`key` 字段被服务端忽略**：本文档 §2.2 的 `register.key` 为 controller-api 场景的必填项；cloud-controller 侧不读取、不校验该字段（token 由握手 query 替代）。`agent-gear` 现有参数体系仍照常发送 `key`，**不破坏既有握手**。
- `register`/`heartbeat`/`unregister`/`shutdown` 事件面与上文字段完全一致，无需为 cloud-controller 场景新增事件。
- 断线自动重连使用同一 endpoint（含同一 token）；token 在容器存活期内可重复握手，容器进入终态即作废。

### 4.3 云容器注册约定（controller-api 标准连接）

云容器容器同时建立两条连接：

| 连接 | endpoint env | 凭据 env | 用途 |
|------|--------------|----------|------|
| `/worker`（cloud-controller） | `ZAG_SERVER_ENDPOINT` | `ZAG_CONTROLLER_KEY`（一次性容器 token） | 生命周期、初始化脚本 |
| controller-api（标准连接） | `ZAG_HOST_ENDPOINT` | `ZAG_HOST_KEY`（`ControllerKey.type=cloud`，`zag_k_1_...`） | 会话 / ACP / 工作区 / 心跳 |

- 标准连接必须使用 `ZAG_HOST_KEY`，**不得**把 `ZAG_CONTROLLER_KEY` 当作控制器 Key，也**不得**把 `ZAG_HOST_KEY` 放入 URL/query（仅经握手 `auth.token`）。
- `register.version` 上报 `package.json` 版本（本期 `2.10.0`，单一事实源）；`register.hostname` 使用 `ZAG_HOST_NAME`（用户命名）。agent-api 已预创建同 `controllerId` 的 Controller 行（`status=registering`），controller-api 的 register upsert 不得覆盖用户命名。
- **不发送 `unregister`**：容器销毁由 agent-api 编排（`stopCloudHost` / TTL / 失败回调），worker 退出仅断开 socket。
- Controller 状态口径：register 成功 → `online`；心跳超时/断线 → `offline`；`CloudHost.status` 才是云容器生命周期的唯一事实源。

