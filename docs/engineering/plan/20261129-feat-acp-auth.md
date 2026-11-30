---
description: ACP Auth 认证交互全链路实现计划：契约口径增补（openapi SSE auth:changed + schema 双写守卫先红）→ agent-gear 2.25.0 对齐契约补 requestId/input（凭据仅内存透传）→ controller-api 上行接线（acp:auth:required 落库 + session:auth 通道）与下行中继（acp-auth-service dispatch 白名单 acp:authenticate/acp:logout、结果键 EX 120、旧版无 requestId 按 sessionId 兜底、离线写失败结果键不悬挂）→ agent-api session-auth-service（归属校验 + 命令发布 + 500ms×120 轮询）+ GraphQL 双写 authenticateAcpSession/logoutAcpSession + session-auth-subscriber SSE auth:required/auth:changed → agent-web SessionAuthCard 三 kind 形态认证引导卡片 + SessionHeader 登出入口二次确认；含 F1~F16 代码事实核对、D1~D14 计划期裁决与 T-AGC/T-CAU/T-CAD/T-AGS/T-AGG/T-SSE/T-WEB/T-REG/API-ACPAUTH/E2E-ACPAUTH 测试矩阵
type: Permanent
---

# 打通 ACP Auth 认证交互全链路实现计划

**功能名称**: ACP Auth 认证交互全链路（authenticate / logout / acp:auth:required）
**关联提案**: [[../proposals/20261129-feat-acp-auth.md]]
**关联 PRD**: [[../../product/draft/20261129-acp-auth.md]]
**计划版本**: v1.0
**创建日期**: 2026-11-29
**feat-branch**: `feat/acp-auth`

## 1. 目标与范围

### 1.1 目标

按提案拆解为可执行任务，打通「提示 → 认证 → 登出 → 状态同步」全链路：

1. **agent-gear 对齐契约**（`packages/agent-controller`）：`acp:authenticate` / `acp:logout` payload 补 `requestId`（必填）/ `input`（可选），`*:result` 回带 `requestId`；`connection.authenticate({methodId, input})` 透传 `input`（凭据仅内存透传，不落库、不进日志）；版本 `2.24.0 → 2.25.0`。
2. **controller-api 接线**：`onEvent` 白名单新增 `acp:auth:required` / `acp:authenticate:result` / `acp:logout:result` 三监听（落库 + 发布新通道 `session:auth`）；`dispatchCommand` 白名单新增 `acp:authenticate` / `acp:logout` 分支；新增 `acp-auth-service` 中继（下行 `socket.emit` 转发 + 结果键回写 EX 120 + 旧版无 `requestId` 按 sessionId 兜底 + 控制器离线写失败结果键不悬挂）；认证状态落库抽公共 `applySessionAuthState`（start/resume/上行三处同源，controller-api 单一写方）。
3. **agent-api 接线**：新增 `session-auth-service`（会话归属校验 + `session:command` 命令发布 + 结果键轮询 500ms × 120）；GraphQL 双写 `AuthenticateSessionPayload` + `authenticateAcpSession` / `logoutAcpSession`（对齐契约 535-539 / 619-620）；新增 `session-auth-subscriber` 订阅 `session:auth` → SSE 推送 `auth:required` / `auth:changed`。
4. **agent-web 交互**：新增 `SessionAuthCard` 认证引导卡片（按 `authMethods[].kind` 三形态 + 未知降级：填写信息表单 / 终端操作指引 / 跳转授权链接），`SessionHeader` 溢出菜单「登出」入口（二次确认），认证状态实时出现/收起/同步。
5. **前向兼容与零回归**：协议方法名收敛于 agent-gear wire 适配与 controller-api 中继适配两个适配层（ACP v2 `auth/login` 升级仅改适配映射）；`kimi_code` `AcpAuthGate` / `harness:login` 链路零触碰；无认证能力会话零新增展示。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准（**提案与代码事实冲突处以 §3 F 表为准，按 §6 D 表裁决落地**）。

### 1.2 不在范围

- 不做 ACP v2 `auth/login` / `auth/logout` 新协议对接（Phase 1，仅预留适配层收敛点）。
- 不改 `AcpAuthGate` / `harness:login`（kimi_code 工具登录门控）任何语义与触发时机。
- 不做认证凭据存储（契约红线：`input` 仅内存透传，不落库、不进日志、不进消息记录）。
- 零新增数据集合、零 MongoDB 迁移（复用 `sessions.authRequired` / `authMethods`）。
- 不新增配置项 / 环境变量（结果键 TTL 120s 与轮询 500ms×120 为模块常量）。
- 不做认证方式的管理/编辑能力（`authMethods` 完全由 Agent 声明）。
- 不改 `GET /api/session/:id/stream` 路由与 SSE 连接初态协议（初态由 GraphQL `Session.authRequired/authMethods` 兜底）。

## 2. 实现顺序

```mermaid
flowchart TD
    P0[Phase 0 契约与口径增补<br/>openapi SSE auth:changed 样例<br/>T-AGG1 双写守卫先红] --> P1[Phase 1 agent-gear 2.25.0<br/>payload 补 requestId/input<br/>result 回带 requestId<br/>T-AGC1~4 先红]
    P1 --> P2[Phase 2 controller-api<br/>三监听 + dispatch 两分支<br/>+ acp-auth-service 中继<br/>+ applySessionAuthState<br/>T-CAU1~4 / T-CAD1~5 先红]
    P2 --> P3[Phase 3 agent-api<br/>session-auth-service + GraphQL 双写<br/>+ session-auth-subscriber + SSE<br/>T-AGS/T-AGG/T-SSE 先红]
    P3 --> P4[Phase 4 agent-web<br/>SessionAuthCard + 登出入口<br/>T-WEB1~5 先红]
    P4 --> P5[Phase 5 测试收口<br/>API-ACPAUTH / E2E-ACPAUTH / T-REG<br/>全量回归]
    P5 --> P6[Phase 6 文档与领域模型收口]
```

- 依赖关系：契约口径先行（Phase 0）→ agent-gear（Phase 1，独立可并行）→ controller-api（Phase 2，中继语义定型）→ agent-api（Phase 3，依赖命令/结果键/通道语义）→ agent-web（Phase 4，依赖 GraphQL 与 SSE）→ 测试/文档收口（Phase 5/6）。
- **发布顺序**（提案 §9.1）：agent-gear `2.25.0` 发布（npm）→ controller-api → agent-api → agent-web。旧版 agent-gear（≤2.24.x）经 sessionId 兜底全链路可用，无强制门禁，可灰度升级。
- 回滚 = 按序回退四组件版本；零迁移零新集合，数据无副作用（结果键自动过期）。
- 全部改动随 `feat/acp-auth` 同 PR（需求总 PR #630）落地；改动集中在 `packages/agent-controller`、`servers/controller-api/src/services/`、`servers/agent-api/src/` 与 `apps/agent-web/src/components/session/`。

## 3. 代码事实核对（F）

以下为本计划核对的代码事实（以主干 5bca49a9 + 提案提交 c71444e0 为基线，与提案表述冲突处以本表为准）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | `authenticate(methodId: string)` 调 `connection.authenticate({ methodId })`（**缺 `input`**）；`logout()` 调 `connection.logout({})`；`toAuthMethods`（`AcpAuthMethodData` 归一化，kind 白名单）不动；initialize 能力落位后 `authMethods.length > 0` 时 emit `acp:auth:required {sessionId, authMethods}` | `packages/agent-controller/src/acp/bridge.ts` L68-73、L214-232、L700-713、L843-848 |
| F2 | `AcpAuthenticatePayload {sessionId, methodId}`、`AcpLogoutPayload {sessionId}` **均无 `requestId`/`input`**；`acp:authenticate` / `acp:logout` 监听器回执 `*:result` 仅 `{sessionId, success, error?}` 无 `requestId`；日志只记 `sessionId/methodId`（`input` 加入后保持不进日志） | `packages/agent-controller/src/socketio-client.ts` L249-256、L1455-1493 |
| F3 | controller-api `onEvent` 白名单**未监听** `acp:auth:required` / `acp:authenticate:result` / `acp:logout:result`（事件现被静默丢弃）；`acp:start:result`（L470）/ `acp:resume:result`（L481）已注册且 payload 含 `authMethods`；`acp:protocol-version-mismatch`（L531-548）为「上行事件落库+发布」新增监听模式先例 | `servers/controller-api/src/services/socketio.ts` L68、L470-499、L531-548 |
| F4 | `dispatchCommand`（L153-213 if/else 白名单）无 `acp:authenticate` / `acp:logout` 分支；`SESSION_COMMAND_CHANNEL = 'session:command'`（L21）；`fs:read-file` 分支（L192，`requestId`/`controllerId`/`path` 必填）为新增分支模板；同一 session 生命周期命令按到达顺序串行（L68） | `servers/controller-api/src/services/session-command.ts` |
| F5 | `fs-read-file-service.ts` 形态：`handleReadFile`（`Controller.findById` → `sessionService.getSocketId(keyId)` → `io.sockets.sockets.get` → `socket.emit(withTraceMeta(...))`）**失败仅 log 即返回、不写结果键**；`handleReadFileResult` 写 `fs:read-file:{requestId}` EX 60。acp-auth 为用户发起的写操作，失败路径**必须写失败结果键**（有意差异 → D1） | `servers/controller-api/src/services/fs-read-file-service.ts` L23-52 |
| F6 | 认证状态写口径已存在但散落：start result（`updateData.authMethods = payload.authMethods`、`authRequired = Boolean(payload.authMethods?.length)`）、resume result 同口径；能力缓存 `session:{sessionId}:authMethods` / `:authRequired` EX 86400 复用不动；**无** `applySessionAuthState` 公共函数（本次抽取） | `servers/controller-api/src/services/acp-session-manager.ts` L192-209、L657-665、L855-859 |
| F7 | `sessions.authMethods`（`[{id,kind,name,description,url}]` 默认 []）/ `authRequired`（Boolean 默认 false）两镜像模型已声明；`mapSession` 已透出两字段，`mapAuthMethods` kind 白名单 `env_var/terminal/agent` 非法置 null（前向兼容预留） | `servers/agent-api/src/models/session.ts` L38-39、`services/session.ts` L1500-1501、L1527-1538 |
| F8 | 手写 schema 已有 `AuthMethodKind` / `AuthMethodInfo` / `Session.authRequired`+`authMethods`；**无** `AuthenticateSessionPayload` 与两 mutation（仅契约已声明）——双写缺口即本次补齐 | `servers/agent-api/src/graphql/schemas/session.ts` L107、L115、L231-232；`contracts/agent-session.graphql` L535-539、L619-620 |
| F9 | resolver 模板：`archiveSession`（`Not authenticated` → service → 错误透传）；`sessionFileContent` 在 resolver 内「publish `session:command` + 轮询 `fs:read-file:{requestId}` 500ms×30」（L22 注释口径）——session-auth-service 轮询同型但按提案落服务层（→ D2） | `servers/agent-api/src/graphql/resolvers/session.ts` L22、L60、L269、L369-384 |
| F10 | `SessionSSEService` 会话级推送为 `broadcastXxx(sessionId, ...)` 命名族（`broadcastMessage` / `broadcastStatus` / `broadcastModeChanged` 等，按 `connections` Map `${sessionId}:${userId}` 逐连接写 `data:` 行）；无通用 `pushToSession`，新增沿同族命名（→ D3） | `servers/agent-api/src/services/session-sse.ts` L24、L193-242 |
| F11 | `harness-login-subscriber.ts` 为「Redis duplicate 订阅专用通道 → sessionSSEService 推送」订阅器模板（通道常量 + `start()`）；`index.ts` subscriber 启动注册先例（`harnessLoginSubscriberService.start()` L297） | `servers/agent-api/src/services/harness-login-subscriber.ts`、`src/index.ts` L289-298 |
| F12 | 前端现状：`SessionView.tsx` EventSource `onmessage` 单 switch 按 `type` 分发（L388-390 起）；`SessionHeader.tsx` 溢出菜单 `DropdownMenuItem` + `data-testid="overflow-*"` 先例（overflow-archive 等，L240-342） | `apps/agent-web/src/components/session/` |
| F13 | 契约现状：`agent-session.graphql` `AuthMethodKind`（kind 可空）L149-162 / `Session` 两字段 L424-425 / `AuthenticateSessionPayload` L535-539 / 两 mutation L619-620 均已声明；`agent-session-websocket.md` §2.25-2.29（L788-847）已定义含 `requestId` 的四事件 payload；`agent-session.openapi.yaml` L69 已有 `auth:required` SSE 样例、**无** `auth:changed`（唯一契约改动点） | `contracts/` |
| F14 | 测试基建：agent-gear `tests/`（`acp-bridge.test.ts` / `socketio-client.test.ts` vitest）；tests/api `harness-login.test.ts` 为「socket.io-client 连 controller-api 注入 fake controller 事件」全链先例；tests/e2e `harness-login.spec.ts` / `session-*.spec.ts` 先例；agent-web 组件 vitest | `packages/agent-controller/tests/`、`tests/api`、`tests/e2e` |
| F15 | 版本现状：`package.json` `2.24.0`；`packages/agent-controller/AGENTS.md` 版本文案写 `2.23.0`（漂移），随 2.25.0 同修 | `packages/agent-controller/package.json`、`AGENTS.md` L60 |
| F16 | 非 ACP 登录门控现状：`harness:login:required/succeeded/failed` 三监听（L416-449）与 kimi_code `AcpAuthGate` 链路正交——本次零触碰，回归口径 T-REG | `servers/controller-api/src/services/socketio.ts` |

## 4. 实现步骤

TDD 总口径：每 Phase 先写测试（红）→ 实现（绿）→ 重构收敛单一来源（common-rules TDD Workflow）。测试编号沿提案 §8.3 矩阵（T-AGC / T-CAU / T-CAD / T-AGS / T-AGG / T-SSE / T-WEB / T-REG / API-ACPAUTH / E2E-ACPAUTH），不另起编号空间（D11）。

### Phase 0：契约与口径增补（TDD：T-AGG1 双写守卫先红）

1. `contracts/agent-session.openapi.yaml`（修改，唯一契约改动 D12）：SSE 事件样例区在 `auth_required` 样例后追加 `auth_changed` 样例（成功 `{"type":"auth:changed","data":{"sessionId":"sess_1","authRequired":false}}` 与失败带 `error` 形态各一）+ `auth:required` / `auth:changed` 口径注记（时机表对齐提案 §3.1：认证结果状态变更 / 登出失败带 error）。
2. `contracts/agent-session.graphql` / `contracts/agent-session-websocket.md`：**零结构变更**（F13 已定义），复核注释口径与实现一致即可。
3. 测试先红：`graphql/schemas/session.test.ts` **T-AGG1** 扩展断言——`AuthenticateSessionPayload`（`success/authRequired/error` 三字段）与 `authenticateAcpSession(sessionId, methodId, input)` / `logoutAcpSession(sessionId)` 在契约与 `schemas/session.ts` 双向同现（先红：schema 未补）。

### Phase 1：agent-gear 对齐契约 `requestId` / `input`（TDD：T-AGC1~4 先红）

1. `src/acp/bridge.ts`（修改）：`authenticate(methodId: string, input?: Record<string, unknown>)` → `connection.authenticate({ methodId, input })`（F1 现状缺 `input`）；`toAuthMethods` / `AcpAuthMethodData` 不动。
2. `src/socketio-client.ts`（修改）：
   - `AcpAuthenticatePayload` 补 `requestId: string`（必填）+ `input?: Record<string, unknown>`；`AcpLogoutPayload` 补 `requestId: string`（F2）；
   - `acp:authenticate` 监听器：`bridge.authenticate(data.methodId, data.input)`，result 回带 `requestId: data.requestId`（成功/失败两路均回带）；
   - `acp:logout` 监听器同型回带 `requestId`；
   - 凭据红线：`log.info` / `log.error` 保持只记 `sessionId/methodId`，`input` 不进日志、不落任何持久面（D8）。
3. `package.json` 版本 `2.24.0 → 2.25.0`；`AGENTS.md` 版本文案漂移同修（F15）：版本口径改 `2.25.0` 并增补「`acp:authenticate` / `acp:logout` 的 `requestId`/`input` 与 result 回带 `requestId` 自 2.25.0 起」。
4. 测试先红（`tests/acp-bridge.test.ts` / `tests/socketio-client.test.ts` 扩展）：
   - **T-AGC1** 收 `acp:authenticate`/`acp:logout` 带 `requestId`，result 回带同一 `requestId`（成功与失败两路）；
   - **T-AGC2** `input` 透传 `connection.authenticate({methodId, input})`（含缺省 undefined）；
   - **T-AGC3** `input` 不进日志（log spy 断言日志字段无 input 值）；
   - **T-AGC4** bridge 未初始化抛 `ACP bridge is not initialized` → result `success:false` 回带 `requestId`。

### Phase 2：controller-api 上行接线 + 中继服务（TDD：T-CAU1~4 / T-CAD1~5 先红）

1. `services/acp-auth-service.ts`（新增，形态同 `fs-read-file-service.ts`，单例导出 + `start(io)`）：
   - `handleAuthRequired({sessionId, authMethods})`：`applySessionAuthState`（`authRequired=true` + `authMethods` 落库）→ `publishJson('session:auth', {sessionId, event:'auth:required', authRequired:true, authMethods})`（D6，`_meta.traceparent` 注入）；
   - `handleAuthenticate(command)` / `handleLogout(command)`：`Controller.findById(controllerId)` → `sessionService.getSocketId(keyId)` → `io.sockets.sockets.get` → `socket.emit('acp:authenticate' | 'acp:logout', withTraceMeta({requestId, sessionId, methodId, input}))`；任一环节失败**写结果键** `{success:false, error:'controller offline'}`（D1，与 fs-read-file 有意差异）；
   - `handleAuthenticateResult({requestId, sessionId, success, error?})`：按提案 §4.1 状态写口径落库（success → `authRequired=false`；失败保持 true）→ 写 `acp:authenticate:{requestId}`（EX 120）→ publish `session:auth` `auth:changed {authRequired, error?}`；
   - `handleLogoutResult`：success → `authRequired=true`（`authMethods` 保留）→ 写 `acp:logout:{requestId}` → publish `auth:required`（引导重新认证）；失败 → 状态不变 → publish `auth:changed {authRequired, error}`；
   - 旧版兜底（D5）：内存 pending 表 `Map<sessionId, {requestId, kind, at}>` 单 in-flight；`*:result` 缺 `requestId` 时按 sessionId 匹配最近 pending 写键；60s 定时清理过期项。
2. `services/acp-session-manager.ts`（修改）：抽取 `applySessionAuthState` 公共写口径（start L192-209 / resume L657-665 两处改调，与 `acp:auth:required` 上行三处同源，D4），导出供 `acp-auth-service` 复用；能力缓存写入（L855-859）随口径合并。
3. `services/socketio.ts`（修改）：`onEvent` 新增三监听（模式同 `acp:protocol-version-mismatch` L531-548，try/catch + logger.error 兜底）：
   - `acp:auth:required` → `acpAuthService.handleAuthRequired`；
   - `acp:authenticate:result` / `acp:logout:result` → `acpAuthService.handleAuthenticateResult / handleLogoutResult`。
4. `services/session-command.ts`（修改）：`dispatchCommand` L153-213 新增两分支：
   - `acp:authenticate`（`requestId`/`controllerId`/`sessionId`/`methodId` 必填，`input` 可选）；
   - `acp:logout`（`requestId`/`controllerId`/`sessionId`）；
   - 缺任一必填字段 → warn + 忽略不分发（白名单口径与既有分支一致）。
5. 测试先红（controller-api 单测）：
   - **T-CAU1** `acp:auth:required` 上行落库 `authRequired/authMethods` + 发布 `session:auth auth:required`；
   - **T-CAU2** start/resume result 与上行同口径（`applySessionAuthState` 同源断言）；
   - **T-CAU3** `acp:authenticate:result` success → `authRequired=false` + `auth:changed`；失败保持 true + `auth:changed {authRequired:true, error}`；
   - **T-CAU4** `acp:logout:result` success → `authRequired=true`（`authMethods` 保留）+ `auth:required`；
   - **T-CAD1** dispatch 白名单必填校验（缺字段忽略不分发）；
   - **T-CAD2** `socket.emit` payload 含 `requestId`/`input`（`withTraceMeta` 包络）；
   - **T-CAD3** 结果键 `acp:authenticate:{requestId}` / `acp:logout:{requestId}` 写入 TTL 120；
   - **T-CAD4** 旧版 `*:result` 无 `requestId` 按 sessionId 兜底写键（pending 表单 in-flight 覆盖 warn）；
   - **T-CAD5** 控制器离线/查不到/socket 缺失 → 写失败结果键 `{success:false, error:'controller offline'}` 不悬挂。

### Phase 3：agent-api 会话认证域 + GraphQL 双写 + SSE（TDD：T-AGS1~4 / T-AGG 转绿 / T-SSE1~3 先红）

1. `services/session-auth-service.ts`（新增，发起侧唯一读写口，D2）：
   - `authenticate({userId, sessionId, methodId, input})`：会话归属校验（`Session not found`，actorFilter 口径）→ `publish('session:command', {type:'acp:authenticate', requestId: randomUUID(), sessionId, controllerId, methodId, input})` → 轮询 `acp:authenticate:{requestId}`（`AUTH_POLL_INTERVAL_MS=500` × `AUTH_POLL_ATTEMPTS=120`，60s 上限）→ 映射 `AuthenticateSessionPayload`；超时 `{success:false, authRequired:true, error:'authentication timed out'}`（D13 文案常量）；
   - `logout({userId, sessionId})`：同型（`type:'acp:logout'`），成功返回 `true` / 失败抛 `GraphQLError(error)`（D10）。
2. `graphql/schemas/session.ts`（修改，契约双写 F8）：补 `AuthenticateSessionPayload`（对齐契约 535-539）、`authenticateAcpSession(sessionId: ID!, methodId: String!, input: JSON): AuthenticateSessionPayload!` / `logoutAcpSession(sessionId: ID!): Boolean!`（对齐 619-620）。
3. `graphql/resolvers/session.ts`（修改）：两 mutation resolver（模式同 `archiveSession` L369-384：`Not authenticated` → service → 错误透传）；`resolvers/index.ts` Mutation spread 登记核对。
4. `services/session-sse.ts`（修改）：新增 `broadcastAuthRequired(sessionId, authMethods)` / `broadcastAuthChanged(sessionId, authRequired, error?)`（D3，沿 `broadcastXxx` 命名族，只推该会话连接）。
5. `services/session-auth-subscriber.ts`（新增，模式同 `harness-login-subscriber.ts`）：订阅 `session:auth` 通道 → 按 `event` 分流 `broadcastAuthRequired` / `broadcastAuthChanged`；`src/index.ts` 启动注册（先例 L297）。
6. `routes/session-stream.ts`：**零改动**（连接初态由 GraphQL `Session.authRequired/authMethods` 兜底，D14）。
7. 测试先红：
   - **T-AGS1** 归属校验拒绝非本人（`Session not found`）；
   - **T-AGS2** 命令发布 payload 形态（`type/requestId/sessionId/controllerId/methodId/input`）；
   - **T-AGS3** 结果轮询成功/失败/超时三路映射 `AuthenticateSessionPayload`（超时文案逐字）；
   - **T-AGS4** `logout` 失败抛 `GraphQLError`（error 逐字透传）；
   - **T-AGG1** 双写守卫转绿（Phase 0 先红）；**T-AGG2** `resolvers/index.ts` Mutation 登记核对；
   - **T-SSE1** `broadcastAuthRequired`/`broadcastAuthChanged` 只推目标会话连接；
   - **T-SSE2** 事件形态（`auth:required {sessionId, authMethods}` / `auth:changed {sessionId, authRequired, error?}`）；
   - **T-SSE3** subscriber 分流正确 + 连接初态由 GraphQL 兜底（不重复推送）。

### Phase 4：agent-web 认证交互（TDD：T-WEB1~5 先红）

1. `graphql/mutations.ts`（修改）：新增 `AUTHENTICATE_ACP_SESSION`（含 `AuthenticateSessionPayload` 选择集）/ `LOGOUT_ACP_SESSION`；`graphql/types.ts` 补类型。
2. `components/session/SessionAuthCard.tsx`（新增，嵌入 `SessionView` 顶部，会话维度，D7）：
   - 出现/收起：`Session.authRequired` 初态或 SSE `auth:required` 驱动出现；认证成功收起；
   - 按 `authMethods[].kind` 渲染（F7 kind 白名单 + null 降级）：
     - `env_var`：信息输入表单（敏感值 `type="password"`，提交后清空不回显，D8）→ `authenticateAcpSession(methodId, input)`；
     - `terminal`：description / 命令信息展示 + 复制 → 「已完成，发起认证」→ `authenticateAcpSession(methodId)`；
     - `agent`：说明 + 授权链接（`url`，复制 / 新页打开）→ 「已完成授权，发起认证」；
     - `kind` 为 null / 未知：通用形态（description + 「发起认证」按钮，提案 D11）；
   - 进行中状态防抖（按钮 disabled、防重复提交）、失败原因展示 + 重试、成功 toast「已认证」。
3. `SessionView.tsx`（修改）：EventSource `onmessage` switch 新增 `auth:required` / `auth:changed` case（F12）；`SessionAuthCard` 挂载与状态收敛（mutation 结果与 SSE 双通道幂等，D7）。
4. `SessionHeader.tsx`（修改）：溢出菜单新增 `DropdownMenuItem`「登出」（`data-testid="overflow-logout"`，仅 `Session.authMethods` 非空时展示，D9）→ `ConfirmDialog` 二次确认 → `logoutAcpSession` → 成功 toast「已登出」+ 认证引导卡片重现 / 失败 toast 展示 error（D10）。
5. 无认证能力会话**零新增展示**（回归口径）。
6. 测试先红：
   - **T-WEB1** 卡片按 kind 渲染三形态 + 未知 kind 降级；
   - **T-WEB2** 认证成功收起 / 失败展示原因可重试 + 进行中防抖（防重复提交）；
   - **T-WEB3** 登出入口仅 `authMethods` 非空展示 + 二次确认（取消无变化）；
   - **T-WEB4** SSE `auth:required` 实时出现 / `auth:changed` 实时收起或更新；
   - **T-WEB5** 无认证会话零新增展示（界面快照/查询断言）。

### Phase 5：测试收口

1. `tests/api/src/agent-api/session-auth.test.ts`（新增，fake controller relay 模式比照 `harness-login.test.ts`）：
   - **API-ACPAUTH1** `authenticateAcpSession` 成功（fake controller 回 `acp:authenticate:result {requestId, success:true}`）/ 失败（带 error）/ 超时（不回 result）三路；
   - **API-ACPAUTH2** `logoutAcpSession` 成功（true）/ 失败（GraphQL error 逐字）；
   - **API-ACPAUTH3** 非归属人拒绝（`Session not found`）。
2. `tests/e2e/src/session-auth.spec.ts`（新增）：
   - **E2E-ACPAUTH1** 认证引导实时出现（无刷新）→ 按 kind 完成认证闭环 → 卡片收起 + 状态已认证；
   - **E2E-ACPAUTH2** 登出闭环（入口 → 二次确认 → 成功 toast）→ 重新展示认证引导；
   - **E2E-ACPAUTH3** 无需认证会话零回归（无卡片、无登出入口）。
3. 回归（T-REG1~2）：`AcpAuthGate`（kimi_code）行为断言不触碰；`harness:login` 全链路既有测试全绿（controller-api / agent-api / agent-web / tests/api / tests/e2e）。
4. 全量回归：四组件单测 + build + lint 全绿。

### Phase 6：文档与领域模型收口

1. 领域模型同步复核（§5）：代码实现与领域文档一致（以代码为准回写修正）。
2. `docs/engineering/AGENTS.md`「实现计划」追加本计划条目（随本计划同 PR）。
3. AGENTS 口径收口：`servers/controller-api/AGENTS.md`（`acp:auth:required` / `*:result` 三监听、`session:auth` 通道、acp-auth-service 中继与结果键）、`servers/agent-api/AGENTS.md`（session-auth-service / GraphQL 双写 / SSE `auth:required`/`auth:changed`）、`apps/agent-web/AGENTS.md`（SessionAuthCard / 登出入口）、`packages/agent-controller/AGENTS.md` 版本文案（F15）。

## 5. 领域模型同步

50-会话与交互 两文件已随提案阶段同步（`00-上下文概览.md` ACP 认证状态小节 + `session:auth` 领域事件行、`01-聚合与实体.md` `Session.authRequired`/`authMethods` 字段级明细），本计划**复核 + 按需小修**（随本计划同 PR 落地）：

- `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`：复核「ACP 认证状态」小节状态口径与 §4 Phase 2 落库口径逐字一致（认证成功→false / 失败保持 true / 登出成功→true 且 authMethods 保留）；如实现中口径有出入以代码为准回写。
- `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`：复核两字段明细（含「凭据 input 仅内存透传不落库」红线表述）。
- `02-上下文地图.md`：上下文边界/依赖无变化（提案阶段已裁决不改，维持不动）。
- 实现中发现代码事实与领域模型不一致时，**以代码为准回写修正**对应上下文文档（common-rules「Domain Model Sync」）。

## 6. 计划期裁决（D）

（提案 §6.1 D1~D12 继续有效，以下为计划期新增裁决，编号 D1~D14 为本计划独立编号空间）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `acp-auth-service` 失败路径（控制器离线/查不到/socket 缺失）统一写失败结果键 `{success:false, error:'controller offline'}`（错误文案模块常量表），**有意偏离** `fs-read-file-service`「仅 log 不写键」形态 | F5；认证/登出是用户发起的写操作，发起方 GraphQL 必须快速拿到明确失败返回，不悬挂至 60s 超时（提案实现点 2 明确要求） |
| D2 | 轮询落 `services/session-auth-service.ts` 服务层（不在 resolver 内联，与 `sessionFileContent` 先例有意差异）；`AUTH_POLL_INTERVAL_MS=500` / `AUTH_POLL_ATTEMPTS=120` / `AUTH_RESULT_TTL_SECONDS=120` 为该模块单一来源常量 | 提案实现点 3 指定服务形态；发起侧唯一读写口便于 T-AGS 依赖注入与超时测试 |
| D3 | SSE 推送沿 `broadcastXxx` 命名族新增 `broadcastAuthRequired` / `broadcastAuthChanged`，不引入通用 `pushToSession` | F10 既有命名一致；认证事件形态固定，避免与 `broadcastStatus` 语义混淆 |
| D4 | `applySessionAuthState` 抽取落点 = `acp-session-manager.ts` 导出（start / resume / `acp:auth:required` 上行三处同源调用）；`acp-auth-service` 经该函数落库，不直写 Session 模型 | F6 写口径散落；提案 D4「controller-api 单一写方」要求口径唯一，避免三处漂移 |
| D5 | 旧版兜底 pending 表 = `acp-auth-service` 内存 `Map<sessionId, {requestId, kind, at}>` 单 in-flight（新请求覆盖旧值并 warn）；`*:result` 缺 `requestId` 时按 sessionId 匹配写键；60s 定时清理过期项防泄漏 | F2/提案 D5；旧版 agent-gear（≤2.24.x）回执无 `requestId`，兜底保证可用（提案 D12 不设能力门禁） |
| D6 | `session:auth` 通道消息形态：controller-api 发布侧与 agent-api 订阅侧各自声明同形 TS 接口 + 注释互指锚点（不建跨服务共享包）；`publishJson` 注入 `_meta.traceparent` | 跨服务 Redis JSON 无共享类型先例（`harness:login:*` 同型）；observability 契约要求 W3C 传播 |
| D7 | 前端状态收敛落 `SessionView` 会话级 state（初态 GraphQL `Session.authRequired/authMethods`，SSE 增量更新）；mutation 结果与 SSE 双通道幂等（mutation 成功即收起，后到 SSE 幂等不抖动）；不做全站单例 | 提案 D10；多会话可同时各自待认证，单例弹窗互相抢占；F12 现状即 SessionView 内聚状态 |
| D8 | 凭据不回显：`env_var` 敏感值 `type="password"` + 提交后清空本地受控 state；`input` 仅作为 mutation 变量内存传递，不进 query 缓存、不进日志（agent-gear 侧同步） | PRD 4.2 / 契约红线（`input` 仅内存透传，F2）；T-AGC3 / T-WEB 断言锁定 |
| D9 | 登出入口条件 = `Session.authMethods` 非空（而非 `authRequired`）：已认证但声明过认证方式的会话也展示登出入口；无认证能力会话（`authMethods` 空）零新增展示 | PRD 功能点 3「仅对支持认证的 Agent 工具展示」；认证成功后 `authMethods` 保留（提案 D7），`authRequired=false` 时仍需可登出 |
| D10 | GraphQL 失败表达沿提案 D8：`authenticateAcpSession` 走 `{success:false, error}`；`logoutAcpSession` 失败抛 `GraphQLError`（service error 逐字透传，白名单零新增文案）；前端 logout 失败 toast 展示 error message | 契约 `Boolean!` 无 error 位；`respondElicitation` 口径先例 |
| D11 | 测试编号沿提案 §8.3 矩阵原编号（T-AGC1~4 / T-CAU1~4 / T-CAD1~5 / T-AGS1~4 / T-AGG1~2 / T-SSE1~3 / T-WEB1~5 / T-REG1~2 / API-ACPAUTH1~3 / E2E-ACPAUTH1~3），不另起编号空间；双写守卫扩展既有 `graphql/schemas/session.test.ts` | 与提案测试矩阵一一对应，验收可追溯；避免编号漂移 |
| D12 | 契约唯一改动 = `contracts/agent-session.openapi.yaml` 增补 `auth:changed` 样例与两事件口径注记；`agent-session.graphql` / `agent-session-websocket.md` 零结构变更（实现对齐契约） | 提案实现点 5 与提案 D5「以契约为准修实现」；F13 契约已声明完毕 |
| D13 | 超时/失败错误文案单一来源模块常量：`authentication timed out`（authenticate 超时）、`logout timed out`（logout 超时）、`controller offline`（中继失败）；前端不拼接文案、原样展示 error | 提案 §3.1 语义口径表；错误文案跨层可逐字断言（T-AGS3 / T-CAD5 / API-ACPAUTH） |
| D14 | `GET /api/session/:id/stream` 路由与连接初态零改动：`auth:required` / `auth:changed` 仅作增量事件，连接建立时认证状态由 GraphQL 兜底（不发初态认证事件） | 提案实现点 3；避免 SSE 协议扩展与重复推送（T-SSE3 锁定） |

## 7. 命令参考

```bash
# 单测（先红后绿）
cd packages/agent-controller && pnpm run test -- tests/acp-bridge.test.ts tests/socketio-client.test.ts
cd packages/agent-controller && pnpm run test
cd servers/controller-api && pnpm run test -- src/services/acp-auth-service.test.ts src/services/socketio.test.ts src/services/session-command.test.ts
cd servers/agent-api && pnpm run test -- src/services/session-auth-service.test.ts src/services/session-auth-subscriber.test.ts src/services/session-sse.test.ts
cd servers/agent-api && pnpm run test -- src/graphql/schemas/session.test.ts src/graphql/resolvers/session.test.ts
cd servers/agent-api && pnpm run test
cd apps/agent-web && pnpm run test -- src/components/session
cd apps/agent-web && pnpm run test

# 类型 / 构建 / Lint
cd packages/agent-controller && pnpm run build
cd servers/controller-api && pnpm run build
cd servers/agent-api && pnpm run build
cd apps/agent-web && pnpm run build && pnpm run lint

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md）
aspire start && aspire wait agent-api && aspire wait controller-api
cd tests/api && API_URL=<agent-api>/graphql CONTROLLER_API_URL=<controller-api> \
  INTERNAL_API_TOKEN=<token> pnpm test -- src/agent-api/session-auth.test.ts

# E2E（端口以 aspire describe 为准，见 tests/e2e/AGENTS.md）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/session-auth.spec.ts --workers=1
```

## 8. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | 旧版 agent-gear（≤2.24.x）混部导致 `*:result` 无 `requestId`，结果键悬挂 | D5 pending 表按 sessionId 兜底匹配 + T-CAD4 锁定；发布顺序 agent-gear 先行（提案 §9.1）但不设强制门禁 |
| R2 | 认证含人工操作（终端登录/第三方授权），轮询窗口内未完成即超时误报 | D2 60s 上限（提案 D2 裁决）；超时仅返回 `authentication timed out` 允许重试，会话不被破坏；T-AGS3 锁定超时映射 |
| R3 | `input` 凭据泄漏（日志/落库/消息记录） | D8 红线 + T-AGC3 log spy 断言；`input` 仅内存透传不进任何持久面；review checklist 专项检查 |
| R4 | controller-api 失败路径不写结果键导致发起方悬挂 60s | D1 与 fs-read-file 有意差异 + T-CAD5 显式断言「离线写失败结果键」 |
| R5 | `applySessionAuthState` 抽取回归 start/resume 既有落库口径 | D4 三处同源 + T-CAU2 断言 start/resume/上行三口径一致；acp-session-manager 既有测试全绿 |
| R6 | SSE 双通道（mutation 结果 + `auth:changed`）竞态导致卡片抖动 | D7 幂等收敛（终态单调：成功收起不被后到事件拉起）；T-WEB4 断言 |
| R7 | `AcpAuthGate` / `harness:login` 回归 | F16 零触碰约束 + T-REG1~2 专项回归；改动文件清单与登录门控无交集 |
| R8 | 多会话同时待认证时状态串扰 | D7 会话维度状态（`SessionView` 内部），`broadcastXxx` 只推目标会话连接（T-SSE1） |
| R9 | 结果键/内存 pending 泄漏 | 结果键 EX 120 自动过期；pending 表 60s 定时清理（D5）；T-CAD3/4 断言 TTL 与清理 |

回滚：零迁移零新集合，按发布顺序逆序回退 agent-web / agent-api / controller-api / agent-gear 版本即可；新增 GraphQL 字段为纯增量（旧客户端兼容）；Redis 结果键自动过期无残留；`session:auth` 通道回退后无人订阅无副作用。

## 9. 验收 checklist

- [ ] 契约评审通过（`agent-session.openapi.yaml` 增补 `auth:changed` 样例与口径注记，与提案 §3.1 语义表逐字一致；其余契约零结构变更）。
- [ ] AC1 逐条过：ACP Server `initialize` 返回 `authMethods` 或触发认证需求时，前端实时收到提示（无刷新）并可完成 `authenticate` 流程；卡片列出全部可用认证方式（名称+说明）；三 kind 形态 + 未知降级正确；认证成功收起、失败展示原因可重试；敏感输入不回显。
- [ ] AC2 逐条过：前端触发 `logout`（入口仅 `authMethods` 非空展示 + 二次确认），请求经 agent-api → controller-api → agent-controller 完整下发至 ACP Server 并返回明确结果；登出成功后重新展示认证引导（`authMethods` 保留）。
- [ ] AC3 逐条过：T-AGC/T-CAU/T-CAD/T-AGS/T-AGG/T-SSE/T-WEB 全数先红后绿；`kimi_code` `AcpAuthGate` 与 `harness:login` 链路零回归（T-REG1~2 + 既有全量测试）；无认证能力会话零新增展示。
- [ ] AC4：契约与领域模型有调整处已同步（openapi 增补 + `docs/knowledges/domain/50-会话与交互` 复核回写）。
- [ ] 契约 ↔ 手写 schema 双写守卫全等（T-AGG1）；`resolvers/index.ts` 登记核对（T-AGG2）。
- [ ] 凭据红线专项：`input` 不落库、不进日志、不进消息记录（T-AGC3 + 代码 review checklist）。
- [ ] 旧版兼容验证：agent-gear ≤2.24.x 模拟（result 无 `requestId`）下认证/登出全链路可用（T-CAD4 / API-ACPAUTH 兜底路径）。
- [ ] API 测试通过（API-ACPAUTH1~3）；E2E 测试通过（E2E-ACPAUTH1~3）。
- [ ] 领域模型同步完成（§5 复核 + 实现期以代码为准回写）；`docs/engineering/AGENTS.md` 索引与四份 AGENTS 口径收口（含 agent-gear 版本文案漂移同修）。
- [ ] 回归清单全勾：四组件全量单测 + build + lint 全绿；会话/工作流/登录门控既有语义零回归。

## 10. 相关文档

- 关联提案：[[../proposals/20261129-feat-acp-auth.md]]（§3 契约与内部接口、§5 核心流程与实现点 1~5、§6 决策 D1~D12）
- 关联 PRD：[[../../product/draft/20261129-acp-auth.md]]（功能点 1~5、验收标准、异常与边界）
- 需求来源：[Deliay/z-agent-gear#628](https://github.com/Deliay/z-agent-gear/issues/628)；需求总 PR：[PR #630](https://github.com/Deliay/z-agent-gear/pull/630)（feat/acp-auth → main）；上游调研报告 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、Phase 0 [#626](https://github.com/Deliay/z-agent-gear/issues/626)
- 关联 Contract：`contracts/agent-session.graphql`（535-539、619-620，零结构变更）、`contracts/agent-session-websocket.md`（§2.25-2.29，零结构变更）、`contracts/agent-session.openapi.yaml`（**修改**：SSE `auth:changed` 增补）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync）、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`
- 先例参考：[[20261105-feat-session-interaction-content-preview.md]]（fs:read-file 中继与结果键轮询先例）、[[20261025-feat-kimi-code-harness.md]]（harness:login 专用通道族与 SSE 即时弹窗先例）、[[20261112-feat-session-interaction-cards.md]]（会话交互卡片与 SSE 事件先例）
