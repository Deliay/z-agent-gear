# controller-api

## Tech Stack

- **Runtime**: Node.js 24+ with TypeScript (strict mode, ESM)
- **Framework**: Express v5 + Socket.IO
- **ODM**: Mongoose (MongoDB, shared with agent-api)
- **Cache**: Redis (via ioredis, session + heartbeat)
- **Dev Runner**: tsx (watch mode)
- **Testing**: Vitest

## Architecture

```
src/
├── config/           # Environment configuration
├── services/
│   ├── socketio.ts   # Socket.IO server + event handling
│   ├── session.ts    # Session management (single key per session)
│   ├── heartbeat.ts  # Heartbeat detection + timeout scanner
│   └── command.ts    # Redis Pub/Sub command subscription
├── models/           # Mongoose models (shared schemas with agent-api)
├── middleware/
│   └── redis.ts      # Redis client initialization
└── index.ts          # Entry point
```

## 能力快照与 Elicitation resolved

- `acp:start:result` / `acp:resume:result` 可携带 `capabilities`：**仅在 payload 携带时**写入 `sessions.agentCapabilities`（旧 controller 不上报不覆盖历史快照）。
- 能力快照唯一持久化位置 = Mongo `sessions.agentCapabilities`；不为能力新增 Redis 键（`cacheCapabilities` 保持原语义）。
- 新增 `acp:elicitation:resolved`（controller → server）：透传 Redis `elicitation:resolved`（附 `userId`/`controllerId`），reason ∈ `unsupported_mode|timeout|cancelled`。
  `ElicitationManager.handleElicitationResolved` 做运行时校验：缺失/空 `sessionId` 或契约外 `reason` 直接丢弃并 `console.warn`；
  `requestId`/`detail` 截断到 200 字符后才入 Redis（controller payload 不可信）；payload 按白名单重建，
  非字符串 `detail`/未知字段直接丢弃（不能靠 `{...data}` 绕过截断）；`sessionId` 也有 200 上限。
- `acp:initial-config:result`（controller → server，契约 §2.39）：初始 mode/model 应用确认结果，仅当 acp:start/acp:resume 携带 modeId/modelId 时收敛后恰好一次。
  `ACPSessionManager.handleInitialConfigResult` 白名单校验（sessionId 非空、status ∈ applied|failed、error 截断 200，非法丢弃 + console.warn）；
  任一 failed 写 `Session.initialConfigError = { modeId?, modelId?, error, at }` 并经 publishStatus extra 下发（session-sse 透传见 agent-api）；
  全部 applied 时 `$unset` 该字段。
- `handleElicitationRequest` 校验 requestId/sessionId/mode/message/`requestedSchema`（≤64 KiB）/`url`（url 模式仅 http(s)、≤2048）/`toolCallId`/`elicitationId`；
  重复 requestId 先清旧 timer；controller `disconnect` 调 `clearForSocket` 清理该 socket 的 pending 与 timer。
- `acp:start:result.capabilities` 落库前有 64 KiB 体积防护：超限时保留 20 项 `features`，仅把 `raw` 替换为
  `{ truncated: true, originalBytes, preview }`（Agent 可控 `_meta` 不得放大 Mongo 文档）。
- `acp:set-config-option:result`（controller → server，契约 §2.21.1）：`socketio.ts` 注册监听 →
  `ACPSessionManager.handleSetConfigOptionResult` 白名单校验（sessionId/configId 非空、success 布尔，error 截断 200，非法丢弃 + warn）。
  `setConfigOption` 下发时登记 pending + 超时计时器（默认 15s，模型构造参数可注入短超时供测试）；成功仅清 pending（快照走 `acp:config-options`），
  失败/超时经 `session:status` 载荷 `configOptionError:{configId,error}` 下发（agent-api 转 SSE `session_error`）。
- 实时 `session_info_update`（契约 §2.7.1）：`processControllerMessage` 早返回分支——**不落 `AcpMessage`**；
  `title` 非空且变更才更新 `Session.title` 并经 `session:status` 附加 `title`（agent-api SSE `title:changed`）；
  同值幂等、无 title 忽略；历史导入 `loadSession` 路径不变。
- `acp:list-sessions` 分页：`acpSessionSyncService.listSessions(socket, serverType, cwd, cursor?)` 透传 `cursor` 并回传 `nextCursor`；
  `session-command` 从命令载荷读取 `cursor`。`acp:start`/`acp:resume` 载荷的 `additionalDirectories` 透传到 `startSession`/`resumeSession`。
- Elicitation 超时：controller-api `TIMEOUT_MS=1_800_000（1800s）` 是提问的唯一用户可见超时，到点同时“回 Agent cancel + 发布 resolved(timeout) + 回前端 cancel”。
- **`permission:resolved`（Redis 频道，需求 #490）**：`PermissionManager.handleTimeout` 在 900s 超时回 Agent
  `cancelled` 的同时发布 `{requestId,sessionId,userId,controllerId,reason:'timeout',detail:'controller-api timeout (900s)'}`；
  新建 `PermissionManager.clearForSocket(socketId)`（`socketio.ts` disconnect 注册）：清该 socket 全部 pending +
  逐条发布 `{reason:'cancelled',detail:'socket disconnected'}`（socket 已断，不重复回 Agent）。
  agent-api 订阅后 `timeout→EXPIRED`、`cancelled→CANCELLED`，收敛会话交互卡片；pending 记录额外保存
  `controllerId` 供载荷使用。契约见 `contracts/agent-session-websocket.md` §2.34.1。

## Dev Commands

```bash
aspire start    # Start all services via Aspire orchestration
pnpm run build   # Compile TypeScript
pnpm run start   # Start production server
pnpm run test    # Run tests
```

本项目由 Aspire 编排启动，无需单独运行 `pnpm run dev`。使用 `aspire describe` 查看 controller-api 的 HTTP endpoint。

## 云电脑标准注册约定

- 云电脑 worker 同时连接 cloud-controller `/worker` 与 controller-api 标准连接；标准连接使用 `ControllerKey(type=cloud)`（env `ZAG_HOST_KEY`/`ZAG_HOST_ENDPOINT`），**不得**把 `ZAG_CONTROLLER_KEY` 当作控制器 Key。
- agent-api 在创建云电脑时预创建 `Controller(type=cloud,status=registering,name=用户命名,version='0.0.0')`；本服务 `register` 的 upsert 使用 `$setOnInsert: { name: hostname }`，不覆盖用户命名。
- worker 不发送 `unregister`；容器销毁由 agent-api 编排。断开/心跳超时只影响 `Controller.status`（offline），云电脑生命周期以 `CloudHost.status` 为准。
- 心跳超时/断线恢复沿用既有标准会话语义；普通本地/云主机行为不变。

## 重复登录接管（SESSION_REPLACED）

- **新登录优先**：`register` 通过 key / bcrypt / major 版本校验后调用 `SessionService.takeoverSession(keyId, socket.id)`，
  用 Lua 原子 `GET + SET EX 90` 覆盖 `session:<keyId>` 并返回旧 socketId；`resumeToken` 仅兼容下发，**不再作为抢占判据**
  （云电脑 `persistConfig=false` 的重启重连必须能直接接管）。
- **旧连接处理**：旧 socket 若仍在本进程，记录 `event: 'session_replaced'`，下发 `error { code: 'SESSION_REPLACED' }` 后
  `disconnect(true)`；若为重启后残留的已死 socketId（`io.sockets.sockets.get` 为空），仅覆盖 session 并继续注册。
  `KEY_ALREADY_ONLINE` 枚举保留在契约中（旧服务端兼容），本服务不再下发。
- **所有权收敛**：`disconnect` 调 `releaseSession(keyId, socket.id)`（Lua compare-and-delete），仅释放成功才把 Controller 置
  `offline`；`unregister` 先校验 `getSocketId(keyId)` 是否仍指向本 socket，旧连接无权注销新连接。
- **心跳巡检**：先捕获 `session:<keyId>` 的 socketId，再对候选执行 `findOneAndUpdate({ _id, status: 'online',
  lastHeartbeatAt: { $lt: threshold } })` CAS；未命中直接跳过。命中的只断开/释放捕获的 socketId，`releaseSession === true`
  才清 heartbeat/resume；捕获不到 socketId 时只清 heartbeat/resume，**不删 session**（避免误删并发写入的新会话）。
- **单实例约束**：`io.sockets.sockets.get(previousSocketId)` 仅能寻址本实例。当前 Aspire / deploy 均为单副本；扩容到多副本需
  引入 Redis adapter 或按实例路由（另立提案），否则跨实例旧连接无法通知/断开。

## TDD Workflow

本项目采用测试驱动开发（TDD）模式，遵循红-绿-重构循环：

1. **RED**: 编写一个失败测试
2. **GREEN**: 编写最少代码使测试通过
3. **REFACTOR**: 重构代码，保持测试通过

详细指南请参考：[TDD Skill](../../.agents/skills/tdd/SKILL.md)

## Worktree 提交人透传（committer）

- `session:command` 白名单中的 `git:worktree:add` 支持可选载荷
  `committer {name,email,coAuthorName?,coAuthorEmail?}`：
  `session-command.ts` 校验后原样透传给 `worktreeService.handleAdd(requestId, controllerId, repoPath, worktreePath, branch, committer?)`，
  `emitToController('git:worktree:add', {..., committer})` 仅在非空时携带；`coAuthor*` 成对出现时由 worker
  追加 `Co-authored-by` trailer。
- **已有 Worktree 共同作者同步**：`git:worktree:coauthor {requestId, controllerId, worktreePath, coAuthor?}`
  由 agent-api 在已有 Worktree 新建会话时下发，`session-command.ts` 透传给
  `worktreeService.handleCoAuthor`；`coAuthor` 缺省 = 关闭（worker 仅清理受管配置），结果写
  Redis `git:worktree:coauthor:{requestId}`（TTL 60s）。新建 Worktree 仍走 `git:worktree:add`。
- **白名单不扩张**：committer 只是既有事件的字段扩展，不引入任意 git 命令通道；缺省 = 不下发，
  worker 沿用容器级 bot 身份。
- 下游 agent-gear ≥2.12.0 在 worktree 初始化后写 worktree 级 `user.name/user.email`（见
  `packages/agent-controller/AGENTS.md`）；旧版本 worker 忽略未知字段优雅降级。
- 契约：`contracts/agent-session-websocket.md` §3.12 + Redis relay 附录。

## ACP Auth 认证中继（#628）

- **上行三监听**（`socketio.ts` `onEvent`，模式同 `acp:protocol-version-mismatch`）：
  `acp:auth:required` → `acpAuthService.handleAuthRequired`（落库 `authRequired=true` + `authMethods` 并发布
  `session:auth auth:required`）；`acp:authenticate:result` / `acp:logout:result` →
  `handleAuthenticateResult` / `handleLogoutResult`（落库状态 + 结果键 + 发布 `session:auth auth:changed|auth:required`）。
- **下行白名单**：`session:command` 新增 `acp:authenticate`（`requestId`/`controllerId`/`sessionId`/`methodId` 必填，
  `input` 可选）与 `acp:logout`（`requestId`/`controllerId`/`sessionId`），缺任一必填字段忽略不分发 →
  `acp-auth-service` `socket.emit` 转发（`withTraceMeta` 包络）。
- **结果键**：`acp:authenticate:{requestId}` / `acp:logout:{requestId}`，`EX 120`；控制器查不到/离线/socket 缺失
  **必写失败结果键** `{success:false, error:'controller offline'}`（与 `fs-read-file-service` 仅记日志不同，D1：
  发起方 GraphQL 不悬挂至 60s 超时）。
- **旧版兜底**：≤2.24.x agent-gear 回执无 `requestId`，按 `sessionId` 匹配 in-flight pending（单 in-flight，
  新请求覆盖旧值并 warn；60s 定时清理）。
- **状态写口径**：`acp-session-manager.ts` 导出 `applySessionAuthState`（start/resume result 与
  `acp:auth:required` 上行三处同源，D4）——`authRequired` 与 `authMethods` 只写显式传入字段，
  同时刷新能力缓存 `session:{sessionId}:authMethods`/`:authRequired`（EX 86400）。
  口径：认证成功 → `authRequired=false`（`authMethods` 保留）；认证失败 → 保持 `true` + `error`；
  登出成功 → `authRequired=true` 且重发 `auth:required`（`authMethods` 保留）；登出失败 → 状态不变。
- **凭据红线**：`input` 仅内存透传，日志只记 `requestId/sessionId/methodId`，不落库、不进日志。
- **镜像模型字段对齐**：`models/session.ts` 的 `authMethods` 子文档为 `{id, kind, name, description, url}`（与 agent-api
  镜像模型/契约 `AuthMethodInfo` 一致，API-ACPAUTH 实测发现 name 曾被 Mongoose strict 丢弃）。
- 契约：`contracts/agent-session-websocket.md` §2.25-2.29（零结构变更）；回归：`acp-auth-service.test.ts`（T-CAU/T-CAD）、
  `session-command.test.ts`、`socketio.test.ts`、`acp-session-manager.test.ts`（T-CAU2）。

## Harness 登录中继（设置项主动发起，Issue #633）

- **三下行频道**（`harness-login-manager` 订阅，与 `harness:login:cancel` 并列不复用，D2）：
  `harness:login:start` / `harness:logout` / `harness:login:status`（payload `{requestId, controllerId, serverType}`，
  `serverType` 仅 `kimi_code`，非法丢弃并 warn）→ `Controller → sessionService.getSocketId → socket.emit`
  （`withTraceMeta` 包络）。
- **设置源请求表（返工修订）**：`harness:login:start` 下发成功即按 socket 记录
  `{requestId, socketId, controllerId, userId}`（`socket.data.userId`）。即使 `kimi login` 因已登录快速路径
  **未输出设备码**（无 `required` → 无 pending），上行 `succeeded`/`failed` 也按请求表归属**必 publish
  `harness:login:resolved`**，释放 agent-api 单飞行并驱动 SSE；socket 断线时逐条 publish `failed`
  （`controller disconnected`）。`harness:login:cancel` 在无 pending 时同样按请求表定向 emit。
  **断线去重**：设备码产生后同一 requestId 同时在 pending 与请求表，`clearForSocket` 以 `Set` 去重，
  同一 requestId 只 publish 一次（避免前端重复 toast）。
- **结果键**（`EX 120`，对齐 `acp:authenticate:{requestId}` 先例）：`harness:login:{requestId}`
  （下发成功即写 ack `{dispatched:true}`；上行 `succeeded`/`failed` 复写同键为终态
  `{success, status:'succeeded'|'failed'|'cancelled'|'expired', account?/error?}`）、
  `harness:logout:{requestId}`、`harness:login:status:{requestId}`；控制器/ socket 缺失**必写失败结果键**
  `{success:false, error:'controller offline'}`（`status` 为 `unknown`），发起方不悬挂。
- **两上行监听**（`socketio.ts` `onEvent`）：`harness:logout:result {requestId, success, error?}`、
  `harness:login:status:result {requestId, status}`（agent-gear 仅上行 `logged_in`/`logged_out`；契约外取值归一 `unknown`；链路失败写 `unknown`）。
- `harness:login:required` 的 `trigger` 枚举扩展 `settings`（设置源合法，仍发布 `harness:login:required`；
  是否建待办由 agent-api 按 trigger 分流）。
- 回归：`services/harness-login-manager.test.ts`（T-HLM/T-HLS/T-HLST 三命令与结果键 + 无 required 直接终态 / 取消 / 断线）。

## fs:read-file relay 与 parts 透传（#461，2.17.0 口径）

- **`fs:read-file` relay（契约 §3.25/§3.26）**：`session:command` 白名单新增 `fs:read-file`
  （`requestId && controllerId && path`，缺任一忽略不分发）→ `fs-read-file-service.handleReadFile`
  （对齐 `fs-mkdir-service` 形态：Controller → socketId → `socket.emit('fs:read-file', withTraceMeta({requestId, path, maxBytes}))`；
  离线/查不到仅记 error，不写 Redis 不崩溃）；`fs:read-file:result` 经 `socketio.ts` 注册监听 →
  `handleReadFileResult` 写 Redis `fs:read-file:{requestId}`（`EX 60`，裁决 4），agent-api 轮询消费。
- **`parts` 透传（契约 §2.6）**：`handleInputMessage` 载荷白名单追加 `parts`（有序提示词块，
  `{type:'text',text}` / `{type:'image',data,mimeType}`），经 `acpSessionManager.forwardToController`
  在 `acp:message` 携带；parts 为空不携带（旧报文形状不变）。
- **MCP 按 serverName 超时（契约 §2.12.1，裁决 9）**：`mcp-relay.ts` `SERVER_TIMEOUT_OVERRIDES` 仅
  `agent-session-preview-tools` 放宽至 `MCP_REVIEW_TIMEOUT_MS`（默认 1_800_000，env 可调，与 agent-gear
  同常量同默认），其余 server 保持 60s 504 零回归。

## 项目工作流模板扫描中继（2.18.0）

- **`workflow-templates:scan` 中继（契约 §3.27/§3.28）**：`session:command` 白名单新增
  `workflow-templates:scan`（`requestId && controllerId && path` 齐备才分发，缺任一忽略）→
  `workflow-templates-service.handleScan`（Controller → socketId → `socket.emit('workflow-templates:scan', withTraceMeta({requestId, path}))`；
  离线/查不到仅记 error，不写 Redis）。
- **结果回写**：`socketio.ts` 监听 `workflow-templates:scan:result` → `handleScanResult` 写
  Redis `workflow-templates:scan:{requestId}`（`EX 60`）；`templates` 非数组时按
  `{success:false, templates:[], truncated:false, error:'not found'}` 兜底落键，防异常报文撑爆轮询端解析。
- 下游 agent-api 以 500ms × 30 轮询消费，超时/失败降级为空列表。

## 仓库内建知识库扫描中继

- **`knowledge-bases:scan` 中继（契约 §3.29/§3.30）**：`session:command` 白名单新增
  `knowledge-bases:scan`（`requestId && controllerId && path` 齐备才分发，缺任一忽略）→
  `knowledge-bases-service.handleScan`（Controller → socketId → `socket.emit('knowledge-bases:scan', withTraceMeta({requestId, path}))`；
  控制器不存在/离线/socket 缺失仅记 error，不写 Redis、不 crash）。
- **结果回写**：`socketio.ts` 监听 `knowledge-bases:scan:result` → `handleScanResult` 写
  Redis `knowledge-bases:scan:{requestId}`（`EX 60`）；`sources` 非数组时按
  `{success:false, sources:[], truncated:false, error:'not found'}` 兜底落键，防异常报文撑爆轮询端解析。
- 下游 agent-api 以 500ms × 60（约 30s）轮询消费（读后即删），并在工作区级 Redis 缓存解析结果 300s。
- 中继**无等待逻辑**（仅转发 + 结果回写）；轮询超时口径由 agent-api 单侧决定。

## 日志与可观测性

- **日志形态**：pino 单行 JSON（vendored `src/observability/`），字段字典与调用签名见 [`contracts/observability.md`](../../contracts/observability.md) §2 与 [`common-rules.md`](../../docs/engineering/common-rules.md)「日志与可观测性规范」。
- **span 清单**（另有 `httpContext()` 的 HTTP SERVER span、`socket.register` / `socket.disconnect` 连接生命周期 span）：
  - `messaging.process` — `session-command` 消费入口**每批/每命令一个 span**（属性 `sessionId`，`agent_message_chunk` 逐条只 `debug` 不开 span）；
  - `socket.handshake` — `/mcp-proxy` namespace 握手（`mcp-proxy-registry.ts`，提取 `auth.traceparent`）；
  - `heartbeat.tick` — 心跳扫描**每轮一个 span**，不逐事件；
  - `<channel> handle` — Redis 订阅回调入口一个 span（`command` / `gateway-relay` 的 `<COMMAND_CHANNEL> handle`、`permission-manager` / `elicitation-manager` / `harness-login-manager` / `mcp-forward-consumer` 各频道同型），父上下文取 `extractTraceparent(payload._meta)`。
- **Socket.IO / Redis `_meta` 封套位置**：Socket.IO 事件报文顶层 `_meta: { traceparent? }` 与握手 `auth.traceparent` 见 [`contracts/agent-session-websocket.md`](../../contracts/agent-session-websocket.md) §7；Redis 频道报文顶层 `_meta` 见 [`contracts/mcp-forward-redis.md`](../../contracts/mcp-forward-redis.md) §7。发布一律经 `publishJson(publish, channel, payload)`（`src/middleware/publish.ts`）注入 `_meta.traceparent`；所有消费者必须容忍 `_meta` 缺失（旧客户端/历史报文行为不变）。
- **env 变量**：`LOG_LEVEL` / `LOG_PRETTY`（仅非生产）/ `OTEL_SDK_DISABLED` / `OTEL_EXPORTER_OTLP_ENDPOINT`（**空 = 零外发**）/ `OTEL_EXPORTER_OTLP_HEADERS`（**禁止出现在任何日志**）/ `OTEL_SERVICE_NAME` / `OTEL_TRACES_SAMPLER(+_ARG)` 等，完整契约见 [`contracts/observability.md`](../../contracts/observability.md) §3。
- **排障**：`LOG_LEVEL=debug` 看逐事件日志；`OTEL_SDK_DISABLED=true` 关追踪导出（日志不受影响）；JSON 单行日志可直接 `grep`（`grep '"level":"error"'`、`grep '"trace_id":"<trace-id>"'` 串全链路、`grep '"component":"session-command"'` 按组件）。

## Related Rules

- [Common Rules](../../docs/engineering/common-rules.md)
- [Backend Rules](../../docs/engineering/backend-rules.md)

## Lessons Learned

### 跨服务协议必须有双向集成测试

本次 Proxy timeout bug 的根因是 controller-api 与 agent-controller 之间的 HTTP 代理协议实现不一致。测试未覆盖的原因：

| 测试层 | 为什么没发现问题 |
|--------|----------------|
| `gateway-relay.test.ts`（controller-api 单元测试） | `handleTunnelData` 测试构造的 `http-response` JSON 数据格式（含 `statusCode`/`headers`/`body`）与真实 agent-controller 返回的格式不一致，但测试只验证 JSON 被正确处理，未验证真实 agent-controller 的输出格式 |
| `gateway.test.ts`（agent-controller 单元测试） | 从未测试 `http-request` JSON 输入和 `http-response` JSON 输出，只测了纯 TCP 数据通道 |
| `gateway-proxy.test.ts`（agent-api 单元测试） | Mock 了整个 Redis 层，无法发现下游协议不匹配 |
| E2E 测试 | Fake controller 与真实 agent-controller 的协议处理不同，掩盖了问题 |

**教训**：
1. **协议响应格式的测试数据必须来源于真实对端的输出** — `handleTunnelData` 的 `http-response` 测试数据与 agent-controller 实际发送的格式不符，导致解析逻辑错误地通过了测试
2. **跨服务边界的数据格式应在文档中精确定义，且测试数据必须严格遵循该定义** — `statusCode`/`headers` 分离格式 vs 原始 HTTP 响应字节格式的差异未被及时同步
3. **Mock 测试无法替代端到端协议一致性检查** — 关键数据通道需要集成测试来验证双向格式匹配

**改进措施**：
- 修改协议时，两端测试必须使用同一份 fixture 数据（避免 controller-api 用格式 A 测试，agent-controller 用格式 B 发送）
- `handleTunnelData` 的测试数据应直接来源于 agent-controller 的输出格式定义，而不是凭空构造
- 跨服务的数据格式变更需要两端的 AGENTS.md 同步更新协议说明

## 多租户一期（共写集合 tenantId）

- `controllers`/`sessions`/`controllerkeys`/`mcpservers`/`mcpsessionendpoints` 由本服务与 agent-api **共写**：两侧都必须 `userId + tenantId` 双写、查询 `tenantId + userId` 双条件（personal 期 tenantId==userId）。
- `mcp_session_endpoints.customMcpServers`（`[{id,name}]`，`_id:false` 子文档，缺省 `[]`）为 **只读镜像字段**（MCP+Valut 功能迭代 Phase 3）：agent-api 签发/重签时随 tokenHash 写入，本服务不读不写、无新端点；**不得**借镜像改动 `expiresAt` / TTL 索引语义（两侧模型差异现状保留，计划 F4）。
- 复用/移植 agent-api `services/tenant-scope.ts` 插件（Mongoose v9 同步钩子；查询/更新/upsert/insertMany 自动补齐）；新增带 userId 的模型必须声明 `tenantId` 并 `applyTenantScope(schema)`。
- 注册 upsert 是「顶层 userId + $set（timestamps）」形态，插件需同时识别顶层与 `$set`/`$setOnInsert` 的 userId。
- 历史行由 agent-api 迁移 `014-tenant-id-rebackfill` 补齐（013 已在旧环境执行过，不会重跑）。
