---
description: 会话内嵌交互式 PTY 终端（#725）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖令牌签发与准入矩阵（API-PTY1~6）、/pty 握手消费与 ptyId 强绑定中继（API-PTY7~12）、生命周期清理与审计（API-PTY13~16）、配额/限速错误透传（API-PTY17~18）、零污染不变量（API-PTY19）与回归（API-PTY20）
type: Permanent
---

# 会话内嵌交互式 PTY 终端（Web Terminal）- API 集成测试 Spec（spec-web-terminal-api）

**功能名称**: 会话内嵌交互式 PTY 终端（Web Terminal）（Issue #725）
**关联 PRD**: [[../../product/draft/20261209-web-terminal.md]]
**关联实现计划**: [[20261209-feat-web-terminal.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-09
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-web-terminal`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`30-控制器/00-上下文概览.md`、`01-聚合与实体.md`）

> 本 spec 是 [[20261209-feat-web-terminal.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/pty-terminal.test.ts`（fake controller 扩展见实现计划 §3.5）落地全部用例。
> 契约口径以 [[../proposals/20261209-feat-web-terminal.md]] §3 与 `contracts/agent-session.graphql` / `contracts/pty-websocket.md` 为准（错误码、文案**逐字**断言；`pty:open` **`ptyId === token.ptyId` 强绑定**——PR #739 提醒 1；握手令牌失败**统一 `TOKEN_INVALID`**，不区分缺失/伪造/过期/重复消费——PR #739 第二轮复审收敛（实现计划 D22））。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 令牌签发与准入 | GraphQL `createSessionPtyToken`（归属 / `assertControllerWritable` / 全局工作区只读 / `ptyAvailable` 门控 / endpoint 配置 / cwd 锁定 / Redis 令牌键） | 功能点 5（安全）、多租户隔离 |
| `/pty` 握手与令牌消费 | 浏览器侧 Socket.IO 客户端携令牌连接 `controller-api` `/pty`（`GETDEL` 一次性消费、复用/过期/伪造拒绝） | 功能点 5（安全） |
| ptyId 强绑定与透明中继 | `pty:open`/`pty:data`/`pty:resize`/`pty:close` ↔ `pty:started`/`pty:data`/`pty:exit`/`pty:error`（fake agent-gear 应答） | 功能点 2（交互式终端）、3（多终端互不串扰） |
| 生命周期清理 | `pty:close` / 会话 ended（`acp:stopped`）/ 控制器断连 → 绑定连接关闭 + `pty:exit` + 审计 | 功能点 5（回收无残留） |
| 配额/限速错误透传 | fake agent-gear 发射 `PTY_LIMIT_*`/`PTY_UNAVAILABLE`/`SPAWN_FAILED`/`RATE_LIMITED`/`OUTPUT_DROPPED` → `/pty` 转发逐字 | 功能点 3/5（上限提示、降级提示） |
| `ptyAvailable` 上报与透出 | fake agent-gear `register` 增量载荷 → `controllers.ptyAvailable` 落库 → `Controller.ptyAvailable` / `Session.ptyAvailable` GraphQL 透出 | 功能点 1（入口门控）、兼容降级 |
| 实时性与不变量 | 令牌键 TTL/一次性、零落库污染（`sessionterminals`/`acpmessages` 零新写入）、审计零击键 | 功能点 5、隐私红线 |
| 既有回归面 | `session.test.ts`、`session-readonly.test.ts`、`history-terminal.test.ts`（#682 只读终端流）、`controller.test.ts` 全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（按钮置灰/Tooltip、多 Tab 管理、断线提示条、明暗主题、复制粘贴、fit 缩放）——由前端单测 `T-PTYW*` / browser `T-PTYWB*` 与 `E2E-PTY1` 覆盖（实现计划 §5）。
- `PtyManager` 内部行为（node-pty 探测、进程组清理、空闲回收定时器、输出缓冲高水位细节）——`packages/agent-controller` 单测 `T-PTYH*` 覆盖；本 spec 断言到 Socket.IO 事件载荷、Mongo/Redis 与 GraphQL 为止（fake agent-gear 模拟执行侧）。
- 真实 `node-pty` 编译与真实 Shell 行为（`vim`/ANSI/ConPTY）——worker 镜像冒烟与真实环境验证列上线单（实现计划 §7.1）。
- 输入限速/背压的精确阈值算法——单测 `T-PTYC4` 覆盖；本 spec 仅断言错误码透传与丢弃语义（API-PTY18）。
- 终端内容持久化、跨会话共享、文件上传下载（提案 §1.3 范围外）。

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
# 或定位执行：vitest run src/agent-api/pty-terminal.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（`createSessionPtyToken` / `Session.ptyAvailable` / `Controller.ptyAvailable`） |
| `CONTROLLER_API_URL` | 必需 | fake agent-gear Socket.IO 注册（`ptyAvailable` 上报）与 `/pty` 浏览器侧客户端连接、`pty:*` 收发 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错，`front-users.ts:69-74`） |
| `MONGODB_URI` | **核心用例必需** | `controllers.ptyAvailable` 直查与零污染断言（`sessionterminals`/`acpmessages` 计数；Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅纯 GraphQL 断言用例可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | **核心用例必需** | `pty:token:{jti}` 令牌键断言（TTL、claims、GETDEL 消费后消失）；`watchRedis` 先例（`session-experience-support.ts:402-445`） |
| `CONTROLLER_API_PUBLIC_WS_ENDPOINT` | 部署依赖 | agent-api 配置（Aspire 注入）；`SessionPtyToken.endpoint` 断言与缺失形态用例（API-PTY6 需可切换的缺省配置实例或 mock config） |
| — | — | 无 GitHub/K8s/HARNESS_ENABLED/计费依赖；无新增运行时开关（实现计划 §3.4） |

### 2.3 fake controller（agent-gear 侧）应答清单（新增/扩展）

| 命令/事件 | 应答 | 断言用途 |
|---|---|---|
| `register`（测试驱动发射） | 两形态：`ptyAvailable: true` / 省略该字段（旧版形态）；可选 `ptyAvailable: 'true'`（字符串注入形态） | `controllers.ptyAvailable` 归一化断言（API-PTY15/16） |
| `pty:open`（定向下行） | `pty:started {ptyId, shell, cwd, cols, rows}`；**载荷捕获断言**（`ptyId`/`sessionId`/`cwd` 逐字 = 令牌锁定值、`cols/rows`）；变体：不应答（超时）、回 `pty:error {code:'SPAWN_FAILED'}`、回 `pty:error {code:'PTY_LIMIT_SESSION'}`/`'PTY_LIMIT_CONTROLLER'`/`'PTY_UNAVAILABLE'` | 中继/配额/降级断言（API-PTY9~12、17） |
| `pty:data`（双向） | echo 变体（把输入 base64 原样回显）+ 主动推送大块输出变体（分块边界切断形态） | base64 保真与块边界断言（API-PTY10） |
| `pty:resize`（定向下行） | —（载荷捕获断言 `cols/rows` 钳制后值） | 钳制断言（API-PTY11） |
| `pty:close`（定向下行） | `pty:exit {ptyId, exitCode: 0, signal: null}`（可配 `exitCode: 130, signal: 'SIGINT'`） | 主动关闭断言（API-PTY13） |
| `pty:exit` / `pty:error`（测试驱动发射） | 上行透传（`reason: 'idle_timeout'` / `code: 'OUTPUT_DROPPED'` 等） | 透传逐字断言（API-PTY12/18） |
| `acp:start`（定向下行） | `acp:start:result` auto-ack（`session.test.ts:1357-1390` 样板） | 会话激活基线 |
| `acp:stopped`（测试驱动发射） | 上报（触发 controller-api 会话 ended 收敛） | 清理断言（API-PTY14） |
| （`startDelayMs` / 不应答变体） | 任意应答延迟 N ms / 无应答 | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

> 通用约定：fake agent-gear 经主 WebSocket 与 controller-api 交互（`register {key, hostname, version:'2.0.0'}` 先例，`session.test.ts:196-212`）；**`/pty` 浏览器侧为独立 Socket.IO 客户端**（`io(CONTROLLER_API_URL + '/pty', { auth: { token }, transports: ['websocket'], reconnection: false })`，`socket.io-client` 已是 tests/api 依赖）；断言以 fake 捕获的事件载荷 + Mongo/Redis 为准，GraphQL 回读为辅。握手拒绝（`connect_error`）错误 `message` 即错误码（`TOKEN_INVALID`/`RATE_LIMITED`），逐字断言；**握手令牌失败统一 `TOKEN_INVALID`**（缺失/伪造/过期/重复消费不可区分、不泄露令牌存在性，D22——`TOKEN_USED`/`TOKEN_EXPIRED` 区分码不得出现）。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话 + fake agent-gear | `createFrontUser`（`support/front-users.ts:117-150`）→ 注册 fake controller（`ptyAvailable: true` 形态，捕获事件）→ `createSession`（auto-ack `acp:start`；`worktreePath` 为空/非空两形态） | 每用例独立（防状态互污） |
| F2 | 令牌构造 helper | `issueToken(sessionId)`（调 `createSessionPtyToken`，返回 `{token, endpoint, ptyId, cwd, ...}`）；`connectPty(token)`（`/pty` 客户端 + 事件捕获 + `connect_error` 捕获）；`makeClaims()`（直写 Redis `pty:token:{jti}` canned claims，构造过期/篡改/异 ptyId 形态） | API-PTY1~12 |
| F3 | 只读/归档会话 | 只读六场景构造（对齐 `session-readonly.test.ts` 口径：`seedLocalSession`（:347-405）+ 删除 controller/workspace、`seedCloudController` STOPPED（:51-108）等；重点直插 CONTROLLER_MISSING / WORKSPACE_MISSING 两场景，其余四场景由既有矩阵共用判定链覆盖） | API-PTY4 |
| F4 | 他人会话 / 全局只读角色 | 用户 B 独立建会话（跨用户/跨租户）；全局工作区 developer 身份请求（`x-workspace-id` 全局 + role=developer 复合夹具，对齐 `session-readonly.test.ts` 工作区角色口径） | API-PTY4/5 |
| F5 | Mongo/Redis 直连 | `MONGODB_URI`（mongoose 直查 `controllers`/`sessionterminals`/`acpmessages` 计数）；`REDIS_URL`（`watchRedis` + `getdel`/`get`/`ttl` 令牌键断言） | 全部 DB/通道断言 |
| F6 | 多终端并发 helper | 同会话 `Promise.all` 双 `issueToken` + 双 `connectPty`（两 Tab 形态）；异会话交叉连接 | API-PTY8 |
| F7 | 清理变体 | 会话 ended（fake 发 `acp:stopped`）× 控制器断连（fake `disconnect()`）× 主动 `pty:close` 三触发组合 | API-PTY13/14 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 `extensions.code`/文案**逐字**比对；令牌断言以 Redis 键状态为准（TTL/消失/claims 逐字）；中继断言以 fake 捕获载荷 + `/pty` 客户端收包为准。

## 4. 用例清单与断言

> 断言口径：错误码/文案/取值**逐字**比对；不变量（任一命中即失败）：**cwd 恒为 `worktreePath ?? cwd`**（客户端无目录选择权）、**令牌一次性**（无二次消费成功）、**审计零击键/零输出内容**、**`sessionterminals`/`acpmessages` 零新写入**、**断连/会话结束必回收**（无残留绑定）。

### 4.1 令牌签发与准入（API-PTY1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PTY1 | 签发黄金路径（worktree 会话） | F1（`worktreePath` 非空）→ `createSessionPtyToken` → Redis 直查 | GraphQL `SessionPtyToken` 七字段逐字（`token` 64 hex、`endpoint` = `CONTROLLER_API_PUBLIC_WS_ENDPOINT`、`ptyId` = `{sessionId}:{uuid}` 形态、`sessionId`/`controllerId`、**`cwd` = `worktreePath`**、`expiresAt` ≈ now+60s ±2s）；Redis `pty:token:{token}` 存在、`ttl` ∈ (0,60]、claims JSON 七字段逐字（含 `userId`/`tenantId`/`workspaceId`） |
| API-PTY2 | 令牌一次性消费（GETDEL） | API-PTY1 后 `connectPty(token)` 成功 → 断开 → **同一 token 二次 `connectPty`** | 首连成功（握手即消费：`getdel` 后 Redis 键**消失**）；二次连接 `connect_error` message **`TOKEN_INVALID` 逐字**（统一拒绝码：不区分过期/复用/伪造，防令牌存在性泄露，D22；`TOKEN_USED`/`TOKEN_EXPIRED` 等区分码**不得出现**） |
| API-PTY3 | 令牌过期 / 伪造 | ① 直写 Redis canned claims 后 `ttl` 归零（或 `makeClaims` 后等待/删除 TTL）再连；② 随机 64 hex 伪造 token 连接；③ 篡改 claims（`sessionId` 换他人会话）直写再连 | ①②均 **`TOKEN_INVALID` 逐字**（统一码，D22；纯 `GETDEL` 下过期与伪造同为键不存在，服务端日志 `reason` 分区属实现细节不在客户端断言）；③ 握手成功但后续 `pty:open` 因 `ptyId` 不匹配被拒（API-PTY8 同口径）或 claims 校验拒绝——按实现口径逐字断言（`SESSION_MISMATCH`） |
| API-PTY4 | 只读六场景与归属 | ① F4 他人会话 `createSessionPtyToken`；② F3 直插 CONTROLLER_MISSING / WORKSPACE_MISSING 逐一签发；③ 其余四场景抽 1（WORKGROUP_MEMBER_FAILED **照拒**） | ① `Session not found` 逐字；②③ `session is ended` 逐字（与 `sendSessionMessage` 同口径，`WORKGROUP_MEMBER_FAILED` 非 resume 例外照拒）；**签发失败零 Redis 令牌键残留** |
| API-PTY5 | 全局工作区只读角色 | F4 全局工作区 developer 身份调 `createSessionPtyToken` | `session is ended` 逐字（提案冻结文案）；无令牌键 |
| API-PTY6 | 门控与 endpoint 配置 | ① fake register 省略 `ptyAvailable`（旧版）→ 签发；② `ptyAvailable` 透出（`session(id){ptyAvailable}` / `controllers{ptyAvailable}`）；③ 缺 `CONTROLLER_API_PUBLIC_WS_ENDPOINT` 的实例/mock config 签发 | ① `pty is not available` 逐字；② 旧版形态 `ptyAvailable: false`、上报 `true` 形态为 `true`（`Session.ptyAvailable` = controller 值 ∧ endpoint 配置）；③ `pty endpoint is not configured` 逐字 |

### 4.2 `/pty` 握手、ptyId 强绑定与中继（API-PTY7~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PTY7 | 握手黄金路径 | API-PTY1 → `connectPty(token)`（`auth: {token}`） | 连接建立；`socket.data` 绑定生效（后续事件仅此会话）；Redis 令牌键已消费消失（API-PTY2 同源断言）；**token 不进 URL**（`socket.io-client` 日志/handshake.query 无 token） |
| API-PTY8 | **ptyId 强绑定**（PR #739 提醒 1） | ① 同会话申请 token A/B（两 Tab）：连接 A 发 `pty:open {ptyId: B.ptyId}`；② 连接 A 发 `pty:data {ptyId: B.ptyId}`（未 open 先发异 ptyId 数据）；③ 篡改 claims 异 sessionId 的连接发 `pty:open` | ① `pty:error {code:'SESSION_MISMATCH'}` + 连接断开，fake **零**收到 `pty:open`；② `pty:error {code:'PTY_NOT_FOUND'}` 幂等（不透传、不断连）；③ 同 `SESSION_MISMATCH` 拒绝；**同 sessionId 异 ptyId 一律拒绝**（比 sessionId 校验更严的边界逐字验证） |
| API-PTY9 | open→started 全链 | `connectPty` → `pty:open {ptyId, cols: 120, rows: 40}` → fake 回 `pty:started` | fake 收 `pty:open` 载荷逐字（`ptyId`/`sessionId`/**`cwd` = 令牌锁定值（API-PTY1 的 cwd）**/`cols`/`rows`，**无客户端目录字段**）；`/pty` 客户端收 `pty:started {ptyId, shell, cwd, cols, rows}` 逐字透传 |
| API-PTY10 | data 双向保真 | `pty:data` 发多块（含多字节 UTF-8 从块中间切断形态、ANSI 序列、NUL 字节）→ fake echo 回显；fake 主动推大输出（分块） | 双向 base64 解码后**字节逐位一致**（块边界切断重组不乱码）；`ptyId` 逐包正确（多 Tab 零串扰） |
| API-PTY11 | resize 钳制 | `pty:resize {cols: 5000, rows: 0}` / `{cols: 3, rows: 400}` / 正常值 | fake 收钳制后值逐字（5..500 列 / 5..300 行）；正常值原样透传 |
| API-PTY12 | error/exit 透传 | fake 发 `pty:exit {exitCode: 130, signal: 'SIGINT', reason: 'idle_timeout'}` 与 `pty:error {code:'SPAWN_FAILED'}` | `/pty` 客户端逐字收到（`reason`/`code`/`message` 完整）；退出后同 ptyId 迟到 `pty:data` → `PTY_NOT_FOUND` 幂等容忍 |

### 4.3 生命周期清理与审计（API-PTY13~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PTY13 | 主动关闭 | open 成功 → 客户端发 `pty:close {ptyId}` | fake 收 `pty:close` 逐字；fake 回 `pty:exit` 后客户端收到；连接可正常断开；审计 `pty closed` 含 `durationMs`（元数据完整） |
| API-PTY14 | 会话 ended 批量清理 | 同会话双 Tab open → fake 发 `acp:stopped`（会话 ended） | 两个 `/pty` 连接均收 `pty:exit {reason: 'session_ended'}`（实现期 reason 取值按契约逐字）且被服务端断开；fake 收批量 `pty:close`（或按实现口径等价回收信号）；审计两条 `pty closed`；**零残留绑定**（再次 `pty:data` 拒绝） |
| API-PTY15 | 控制器断连清理 | open 成功 → fake agent-gear `disconnect()` | `/pty` 连接收 `pty:exit`/断开提示（按契约）；绑定全清；Mongo `controllers.status` 变化不影响本断言基线 |
| API-PTY16 | 审计红线 | API-PTY13/14 后检查日志采集面（测试 logger 注入或审计事件 helper 捕获） | 审计仅 `pty opened`/`pty closed` 两 action、元数据字段集（`userId/tenantId/workspaceId/sessionId/controllerId/cwd/ptyId/durationMs`）；**零击键内容、零输出明文字段、令牌值零出现**（REDACT）；`pty:data` 路径零日志 |

> **API-PTY16 显式豁免（API 层）**：controller-api 审计为进程 stdout 结构化日志，`tests/api` 无 logger 注入/日志采集 seam；审计红线由单测 `T-PTYC5` 覆盖（仅 `pty.opened`/`pty.closed` 两 action、元数据字段集、零击键/零输出明文、令牌值零出现、`pty:data` 零日志）。API 层不重复采集，避免为测试在生产代码加调试端点。

### 4.4 配额/限速错误透传与 ptyAvailable 上报（API-PTY17~18）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PTY17 | 错误码透传矩阵 | fake 依次回 `pty:error`：`PTY_LIMIT_SESSION` / `PTY_LIMIT_CONTROLLER` / `PTY_UNAVAILABLE`（对应 open 变体）；`RATE_LIMITED`（输入超速变体）；`OUTPUT_DROPPED`（输出溢出变体） | `/pty` 客户端逐字收到各错误码；`PTY_LIMIT_*`/`PTY_UNAVAILABLE` 后该 pty 无 `pty:started`；`RATE_LIMITED` 对应输入块被丢弃（fake echo 无该块）；`OUTPUT_DROPPED` 后连接不断（提示口径由前端 T-PTYW2 覆盖） |
| API-PTY18 | ptyAvailable 上报归一化 | fake register 三形态：`ptyAvailable: true` / 省略 / `ptyAvailable: 'true'`（字符串）→ Mongo `controllers` 直查 + GraphQL 回读 | 落库 `true` / `false` / `false`（严格 `=== true` 归一化，不可信载荷纪律）；`Controller.ptyAvailable` 与 `Session.ptyAvailable` 透出一致（endpoint 已配置时）；旧形态重连后 false 覆盖 true（以最后上报为准） |

### 4.5 零污染不变量与回归（API-PTY19~20）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PTY19 | 零落库污染 | 完整 PTY 生命周期（签发→open→data→close）后 Mongo 计数对比 | `sessionterminals` 零新增（#682 唯一写方口径不变）、`acpmessages` 零新增（不产生会话消息）、无任何 PTY 实体集合；Redis `pty:token:*` 零残留（TTL 自清或已消费） |
| API-PTY20 | 零回归聚焦 | ① `sessionTerminals`/`cancelSessionTerminal` 链路各一发（#682）；② 空闲态 `sendSessionMessage`/停止主链路各一发；③ `controllers` 其余字段零变化（register 加性扩展不破坏既有字段） | 行为与响应逐字不变；`register` 既有白名单断言（T-S1/T-S2 口径）不破坏；只读终端流终端卡片数据口径零变化 |

> 实现期追加用例（同一文件内）：`API-PTY2b` 令牌 TTL 边界（`expiresAt` 与 Redis `ttl` 一致性）；`API-PTY8b` 多 Tab 双连接并行 data 零串扰（交替收发计数）；`API-PTY14b` 会话 ended 时无 open PTY（零事件零报错幂等）；`API-PTY17b` fake 不应答 `pty:open`（超时形态，前端提示口径归 T-PTYW\*）。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/载荷字段逐字不匹配、cwd 非 `worktreePath ?? cwd`、claims 字段缺失/错位、钳制值越界均判红。
2. **不变量红线即失败**：令牌二次消费成功（GETDEL 失效）、**同 sessionId 异 `ptyId` 事件被接受**（强绑定破坏，PR #739 提醒 1）、客户端可自报 cwd、审计出现击键/输出明文/令牌值、`sessionterminals`/`acpmessages` 新增写入、会话 ended / 控制器断连后绑定残留 → 立即判红并输出事件序列与 Mongo/Redis 快照（留证）。
3. **载荷完整性红线即失败**：`pty:open` 下行缺 `sessionId`/`cwd`、`pty:started` 回执缺 `shell`/`cwd`、`pty:exit` 缺 `exitCode`/`signal`、握手 token 出现在 URL/日志、**握手返回 `TOKEN_USED`/`TOKEN_EXPIRED` 等区分码**（D22 统一 `TOKEN_INVALID` 收敛被破坏）→ 判红（契约漂移）。
4. **超时即失败**：fake 应答/事件超过用例上限未到达 → 失败并输出 fake 事件序列与 Redis/Mongo 快照（留证）；超时类断言（握手/事件到达）留 ±2s 容差。
5. **禁止静默跳过**：核心用例（API-PTY1 / 2 / 4 / 5 / 7 / 8 / 9 / 13 / 14 / 19）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI`/`REDIS_URL` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI/REDIS_URL)」，套件汇总输出跳过清单。
6. **假失败甄别**：fake `startDelayMs` / 不应答 / 迟到变体复跑时序类用例（API-PTY2 / 8 / 14 / 15）确认非竞态假绿/假红（Test Pitfalls）；E2E 与 API 串行执行（禁并行）。
7. **幂等类用例**（API-PTY2 二次连接、API-PTY8② 迟到事件、API-PTY14b 零 PTY 清理）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
8. **失败留证**：输出 `/pty` 客户端收发包序列（含 base64 解码摘要长度而非内容——留证也不落击键明文）、fake 事件序列、Redis 令牌键状态（`get`/`ttl`）、Mongo `controllers` 文档与 `sessionterminals`/`acpmessages` 计数、审计事件序列。
9. **跨用例隔离**：F1 每用例独立用户/会话/fake controller/令牌；多 Tab 用例（API-PTY8）显式关闭全部连接后进入下一用例，防绑定互污。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（agent-api `pty-token.ts` / `createSessionPtyToken`）/ D1/D2/D4/D5/D6 / 提案 §3.1 错误语义、§3.3 鉴权与多租户边界、§4.2 Redis 令牌 |
| §4.2 | 实现计划 §3.2（`pty-relay.ts`）/ D3（ptyId 强绑定，PR #739 提醒 1）/ D10/D11 / 提案 §3.2 事件契约与错误码、§5.1 开启终端时序 |
| §4.3 | 实现计划 §3.2（清理挂钩）/ D8/D13/D14 / 提案 §5.2 生命周期清理、§7.2 审计红线 |
| §4.4 | 实现计划 §3.2（register 归一化 / 错误透传）/ D4/D12 / 提案 §2.3 能力上报链路、§3.2 错误码 |
| §4.5 | 提案 §1.1 严格解耦原则 / PRD §4.3 零回归 / 实现计划 §5 回归行 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R1~R12 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261209-feat-web-terminal.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261209-feat-web-terminal.md]]（契约 §3 冻结口径、错误码 §3.2、鉴权边界 §3.3、核心流程 §5）
- 关联 PRD：[[../../product/draft/20261209-web-terminal.md]]（功能点 1~5、异常与边界 §3.5）
- 关联 Contract：`contracts/pty-websocket.md`（新增）、`contracts/agent-session.graphql`、`contracts/agent-controller.graphql`、`contracts/agent-controller-websocket.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/session.test.ts`（fake register auto-ack）、`tests/api/src/agent-api/session-queue.test.ts`（FakeController 变体样板）、`tests/api/src/agent-api/session-readonly.test.ts`（只读六场景构造）、`tests/api/src/agent-api/session-experience-support.ts`（`watchRedis`）、`tests/api/src/agent-api/acp-baseline-fix.test.ts`（SSE/事件 reader 样板）、`tests/api/src/support/front-users.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
