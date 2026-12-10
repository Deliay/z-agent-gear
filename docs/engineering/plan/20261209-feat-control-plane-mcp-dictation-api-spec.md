---
description: 平台控制面 MCP 开放（PAT 认证）与会话语音输入（#728）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖 PAT GraphQL 创建/列表/撤销/过期/原文零外泄（API-PAT1~12）、/mcp/control-plane 协议/鉴权/限流/会话（API-MCP1~10）、6 查询工具（API-MCP11~20）、4 调度工具（API-MCP21~30）、跨租户/allowlist/scope/撤销即时失效/删除联动/脱敏回归（API-MCP31~36）
type: Permanent
---

# 平台控制面 MCP 开放（PAT 认证）与会话语音输入 - API 集成测试 Spec

**功能名称**: 平台控制面 MCP 开放（PAT 认证）与会话语音输入（Issue #728）
**关联 PRD**: [[../../product/draft/20261209-control-plane-mcp-dictation.md]]
**关联实现计划**: [[20261209-feat-control-plane-mcp-dictation.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-10
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261209-control-plane-mcp-dictation`
**领域模型影响**: 无（测试规格；被测聚合与字段口径见 `docs/knowledges/domain/10-身份与租户/01-聚合与实体.md` 的 `PersonalAccessToken`、`02-上下文地图.md` §3.9）

> 本 spec 是 [[20261209-feat-control-plane-mcp-dictation.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/control-plane-{pat,mcp-protocol,mcp-tools,mcp-isolation}.test.ts` 落地全部用例（测试基建见实现计划 §3.5 / 本文 §3）。
> 契约口径以 [[../proposals/20261209-feat-control-plane-mcp-dictation.md]] §3、`contracts/pat.graphql`、`contracts/control-plane-mcp.md` 为准（HTTP 状态、错误码、工具错误 `{code,message}`、枚举取值与文案**逐字**断言）。
> 语音输入（8b）无后端面，不在本 spec；由 `apps/agent-web` L2 unit/browser（T-DICT*）覆盖。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| PAT 管理 GraphQL | `personalAccessTokens` / `createPersonalAccessToken` / `revokePersonalAccessToken` / `settingsOverview.personalAccessTokens` | PRD 功能点 1（创建/列表/撤销/一次性原文/过期/上限） |
| MCP 传输与协议 | `POST/GET/DELETE /mcp/control-plane`（Streamable HTTP） | PRD 功能点 2/3 的接入前提：initialize、`tools/list`、`tools/call`、`ping`、会话头 |
| PAT 鉴权与限流 | `Authorization: Bearer zag_pat_…`；Redis 固定窗口 | PRD §4.2 安全、功能点 3 越权拒绝 |
| 6 查询工具 | `list_workspaces` / `list_controllers` / `list_sessions` / `get_session_summary` / `list_workflows` / `get_workflow_run` | PRD 功能点 3 查询类 |
| 4 调度工具 | `create_session` / `send_session_message` / `trigger_workflow` / `dispatch_workgroup_task` | PRD 功能点 3 调度类 |
| 授权裁决 | scopes ∩ workspaceIds allowlist ∩ 用户实时权限；全局限工作区只读 | PRD §4.2、提案 §3.3 |
| 隔离与删除联动 | 跨租户/跨用户、allowlist 越界、撤销即时失效、工作区删除惰性失效 | PRD §3.5、提案 D9/D18 |
| 既有回归面 | `settings-overview.test.ts`、`session.test.ts`、`workflow.test.ts`、`workgroup.test.ts` 全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（设置页 PAT 卡片/弹窗/复制/状态徽标、InputBox 语音条）——由 `T-WEBPAT*` / `T-DICT*` 与 browser 测试覆盖。
- MCP SDK 内部实现（transport 分帧、SSE 心跳）——只断言真实 HTTP 往返的可观察行为；协议细节由 SDK 保证。
- 语音识别（浏览器 Web Speech API）——无后端面。
- 真实第三方 MCP 客户端（Claude Code / Cursor / Codex）自动化——上线冒烟人工执行。
- 持久化审计查询（本期无审计集合/UI）；审计脱敏由 `T-CPMCP6` 单测 + 本文 API-MCP36 的响应面断言共同覆盖。
- OAuth-style PAT 授权、组织级令牌、服务端 STT、admin-web。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

# MCP 端点 = API_URL 去掉 /graphql 后拼 /mcp/control-plane
export API_URL=http://localhost:10001/graphql
export CONTROLLER_API_URL=http://localhost:35273
export INTERNAL_API_TOKEN=<internal-api-token>
export MONGODB_URI=<mongodb-uri>
export REDIS_URL=<redis-uri>

pnpm --dir tests/api test -- \
  src/agent-api/control-plane-pat.test.ts \
  src/agent-api/control-plane-mcp-protocol.test.ts \
  src/agent-api/control-plane-mcp-tools.test.ts \
  src/agent-api/control-plane-mcp-isolation.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL（PAT 管理） |
| `CONTROLLER_API_URL` | 调度类用例必需 | fake controller 注册与 `session:command`/`acp:start` 应答 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户、团队租户构造 |
| `MONGODB_URI` | 核心用例必需 | PAT 哈希/状态/`lastUsedAt`/session/workflow/workgroup 直写与断言（Aspire 自签 TLS 需 `tlsAllowInvalidCertificates=true`）；缺省时依赖 DB 的断言显式 skip 并标注 |
| `REDIS_URL` | 限流/删除联动可选 | 限流键预置（`ratelimit:control-plane-mcp:*`）与结果键观测；缺省时限流用例改为真实发送 61 次或 skip |
| `CONTROL_PLANE_MCP_RATE_LIMIT_PER_MIN` | 可选 | 被测服务缺省 60；测试**不设置**该变量，限流用 Redis 预置计数而非降低全局额度 |
| — | — | 无 admin-api / K8s / HARNESS_ENABLED 依赖；无新增运行时开关 |

### 2.3 测试基建（`tests/api/src/agent-api/support/control-plane.ts`）

| 能力 | 说明 |
|---|---|
| `createPat(token, input)` | GraphQL `createPersonalAccessToken`，返回 `{ id, rawToken, tokenPrefix, scopes, workspaceIds, expiresAt }`；断言无 GraphQL error |
| `listPats(token)` / `revokePat(token,id)` | GraphQL 列表/撤销；错误读取 `errors[0].message` |
| `mcpUrl()` | `API_URL.replace(/\/graphql\/?$/, '') + '/mcp/control-plane'` |
| `McpTestClient` | `initialize()` 保存 `Mcp-Session-Id` 与协商版本；后续请求带 `MCP-Protocol-Version`、`Accept: application/json, text/event-stream`；`request(method,params)` 兼容 JSON 与 SSE `data:` 响应；`callTool(name,args)` 解析 `content[0].text` 为 JSON，返回 `{isError, code, message, data}` |
| `createFakeController()` | 复用 `controller.test.ts` / `session-queue.test.ts` 样板：`createControllerKey` → Socket.IO `register {key,hostname,version:'2.0.0'}` → 等待 `registered` → 自动应答 `acp:start` / `session:command`（含 `startDelayMs` 变体） |
| `createControllerWorkspace(token,controllerId,path)` | GraphQL `createWorkspace`；返回项目工作区 id |
| `createSessionFixture()` | 通过 GraphQL `createSession`（或直插 `sessions`）构造 `creating/running/ended` 三态；fake controller 维持心跳 |
| `seedRateLimit(patId,count)` | Redis 预置当前分钟键为 `count`，`EXPIRE 120` |
| `mongoDb()` / `redis()` | 复用 `mongoose`/`ioredis` 连接；用例结束清理 |
| `waitFor(fn, timeout, label)` | 轮询等待 DB/Redis/会话状态；超时输出 fixture 快照 |

> 所有用例独立用户（`createFrontUser`），避免 PAT 上限、限流键、会话/工作区互相污染；共享团队租户用例显式清理成员/工作区。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 个人租户全局工作区 | `createFrontUser()`；`personalGlobalWorkspaceId(db,userId)` 取全局工作区 id | 全部 PAT/查询/调度用例 |
| F2 | PAT 三态 | GraphQL 创建 ACTIVE；Mongo 直写 `expiresAt=过去` 造 EXPIRED；GraphQL 撤销造 REVOKED | API-PAT5/7、API-MCP5/34 |
| F3 | 工作区矩阵 | 个人全局 `WS_PERSONAL`；通过 `POST /internal/tenants` 建团队租户 + `globalWorkspace` + `POST /internal/tenants/:id/workspaces`/GraphQL `createTenantWorkspace` 建 `WS_TEAM_NORMAL`；再建租户 B 的 `WS_OTHER_TENANT` | API-PAT3、API-MCP11/18/31/32/35 |
| F4 | 控制器 + 项目工作区 + 会话 | `createControllerKey`（type=local）→ fake controller register → 心跳；`createWorkspace` 建 `PW_MAIN`；GraphQL `createSession`（`controllerId`/`workspaceId:PW_MAIN`/`acpServerType:opencode`）→ fake 自动 ack `acp:start` | API-MCP12/13/14/21~25/34 |
| F5 | 已配置工作流 + 实例 | GraphQL `createWorkflowTemplate`（首 HUMAN + 一个 AI 节点）→ `configureWorkflow` → `instantiateWorkflow`；或 Mongo 直插 `configuredworkflows`/`workflowinstances`（显式 `tenantId`/`resourceWorkspaceId`/`workspaceId`） | API-MCP15/16/26/27 |
| F6 | 工作组 | GraphQL `createWorkgroup`（controllerId/PW_MAIN/acpServerType/initNewWorktree:false）→ fake 拉起 orchestrator/成员；或复用 `workgroup.test.ts` 的直插夹具（Workgroup + WorkgroupMember + HUMAN） | API-MCP28/29 |
| F7 | 限流预置 | `seedRateLimit(patId, 60)` 或 `61`；`patId` 取自创建响应 `token.id` | API-MCP10；其他用例先 DELETE/EXPIRE 键 |
| F8 | 跨用户/跨租户 | 用户 B + 其个人全局工作区/会话/工作流/PAT | API-PAT5/6/11、API-MCP19/31 |
| F9 | 只读上下文 | 团队租户全局工作区 + `developer` 角色（`x-workspace-id` 指向 `WS_TEAM_GLOBAL`） | API-PAT3、API-MCP23/30/32 |
| F10 | 工作区删除 | `deleteTenantWorkspace` 删除 `WS_TEAM_NORMAL`（先清空资源或用空工作区） | API-MCP35 |

> 通用约定：PAT 原文只在创建响应出现，fixture 保存于测试进程内存；DB 断言只读写 `tokenHash`/`tokenPrefix`。所有写操作用例结束清理 PAT、session、workflow、workgroup；限流 Redis 键显式删除。

## 4. 用例清单与断言

> 断言口径：HTTP 状态、错误码、枚举取值、文案**逐字**比对；工具错误统一 `isError:true` + JSON `{code,message}`。不变量（任一命中即失败）：**任何响应/DB/日志字段不含 `zag_pat_1_` 原文**、**allowlist 之外的工作区/资源永不出现**、**scope 之外的工具必拒**、**撤销后下一次请求必 401**、**项目工作区不参与 PAT allowlist 裁决**。

### 4.1 PAT 管理 GraphQL（API-PAT1~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-PAT1 | 创建黄金路径 | F1 + F3 → `createPersonalAccessToken({name:'CI',workspaceIds:[WS_PERSONAL],scopes:['SESSIONS_READ','SESSIONS_WRITE'],expiresAt:+30d})` | 响应**顶层** `rawToken` 匹配 `^zag_pat_1_[0-9a-f]{48}$`（payload = `{token,rawToken}`；`PersonalAccessToken` 类型**不含** rawToken）；`token.tokenPrefix === 'zag_pat_1_'+raw.slice(10,18)+'…'`；`token.status:'ACTIVE'`；`token.workspaceIds/scopes` 去重后逐字；`token.expiresAt/createdAt` 为 ISO 8601 字符串；`token.revokedAt/lastUsedAt:null`；HTTP `cache-control` 含 `no-store` |
| API-PAT2 | 创建校验矩阵 | 逐发：name 空/65 字、`workspaceIds:[]`、非法 workspaceId、`scopes:[]`、非法 scope、`expiresAt` 过去 | 错误文案逐字：`at least one workspace is required` / `at least one scope is required` / `expiry must be in the future`；非法 id/不可见统一 `workspace not found`；DB 零新增 |
| API-PAT3 | 工作区 allowlist 租户/可见性 | ① `WS_TEAM_NORMAL` 未被当前用户加入；② `WS_OTHER_TENANT`；③ 当前团队租户正常 workspace；④ 只读团队全局工作区 | ①② `workspace not found`；③ 成功；④ 成功但令牌后续写入类工具会被 `READ_ONLY_WORKSPACE` 拒绝（API-MCP30） |
| API-PAT4 | 每用户上限 | 循环创建 20 个未撤销 PAT → 第 21 个 | 第 21 个 `personal access token limit reached`；前 20 个成功；撤销 1 个后可再创建 1 个 |
| API-PAT5 | 列表口径 | 用户 A 创建 2 个（1 个撤销/1 个过期，F2）+ 用户 B 创建 1 个 → `personalAccessTokens` | 仅返回 A 当前租户令牌，`createdAt` 倒序；出参无 `rawToken`；状态 `ACTIVE/EXPIRED/REVOKED` 正确；B 的令牌不可见 |
| API-PAT6 | 撤销幂等/归属 | ① 撤销 ACTIVE；② 再次撤销同一 id；③ 撤销 B 的 id；④ 撤销不存在 id | ① `status:'REVOKED'` + `revokedAt` 非空；② 返回同一 `revokedAt`、无错误、不重复写；③④ `personal access token not found` |
| API-PAT7 | 过期语义 | Mongo 直写 `expiresAt=now-1m`（F2）→ 列表 + MCP initialize | 列表 `status:'EXPIRED'`；MCP 401 `PAT_EXPIRED`；撤销后仍为 REVOKED（状态派生优先级） |
| API-PAT8 | `lastUsedAt` 节流 | 创建 PAT → 连续 3 次 `ping`（<60s）→ Mongo 读 | 首次后 `lastUsedAt` 非空；后续 60s 内时间戳不变（至多一次写库）；失败鉴权（错误 token）不更新 |
| API-PAT9 | 原文零外泄 | 创建后直查 Mongo 文档与所有 GraphQL 出参 | 文档仅有 `tokenHash === sha256(rawToken)` / `tokenPrefix`；**不存在** `rawToken`/原文子串；列表/撤销/设置聚合均无原文 |
| API-PAT10 | settingsOverview 分支 | 创建 1 个 PAT → `settingsOverview { personalAccessTokens { ... } }` | 字段与直查 `personalAccessTokens` 逐字段一致；其他分支（providers/models/controllerKeys/...）不因新增分支变化；只读上下文仍可返回 PAT 列表 |
| API-PAT11 | 鉴权/跨用户 | ① 无 token 调三个 PAT 操作；② 用户 B 调 `revokePersonalAccessToken(A 的 id)` | ① `Not authenticated`；② `personal access token not found`（不泄露存在性） |
| API-PAT12 | 一次性原文/`no-store` 不可绕过 | ① 创建响应保存 rawToken；② 关闭/重查 `settingsOverview`/`personalAccessTokens`；③ 分别以**匿名 mutation**（`mutation { createPersonalAccessToken(...) { rawToken } }`）、**自定义 operationName**（`mutation CreatePat { ... }`）、**字段别名**（`mutation { x: createPersonalAccessToken(...) { rawToken } }`）创建 | ①顶层 `rawToken` 仅此一次；②直查不再返回 rawToken、`tokenPrefix` 仅为预览；③三种形态**均** `cache-control:no-store`（不依赖 operationName/别名）；同一 rawToken 不再出现于任何响应 |

### 4.2 MCP 协议、鉴权与限流（API-MCP1~10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MCP1 | initialize 握手 | F2 ACTIVE PAT → POST `initialize`（`protocolVersion:'2025-06-18'`，`capabilities:{}`，`clientInfo`） | HTTP 200；JSON-RPC `result.serverInfo.name` 非空；`capabilities.tools` 存在；响应头 `Mcp-Session-Id` 非空；记录协商 `protocolVersion` |
| API-MCP2 | initialized + ping | 带会话头发 `notifications/initialized` → `ping` | `notifications/initialized` 202/无 JSON-RPC error；`ping` 返回空结果 `{}` |
| API-MCP3 | tools/list | 带会话头 `tools/list` | 恰 10 个工具，名称与 `contracts/control-plane-mcp.md` 逐字：`list_workspaces/list_controllers/list_sessions/get_session_summary/list_workflows/get_workflow_run/create_session/send_session_message/trigger_workflow/dispatch_workgroup_task`；每个 `inputSchema.type==='object'`；必填字段与契约一致 |
| API-MCP4 | 缺失/非法 Bearer | ① 无 Authorization；② `Bearer not-a-pat`；③ `?token=`/Cookie 传 PAT | 三者均 401；body `{code:'PAT_INVALID'}`；query/cookie 不生效；无数据泄漏 |
| API-MCP5 | 撤销/过期 | F2 撤销 PAT → initialize；F2 过期 PAT → initialize | 撤销 401 `PAT_REVOKED`；过期 401 `PAT_EXPIRED`；错误体不含 tokenHash/原文 |
| API-MCP6 | 凭据隔离 | 使用登录 JWT（`createFrontUser().token`）调 initialize | 401 `PAT_INVALID`；登录 JWT 不能访问控制面 |
| API-MCP7 | 协议层错误 | ① 未知 method；② 非法 JSON；③ 无会话头调用 `tools/list` | ① JSON-RPC error（-32601 或契约约定）；② HTTP 400；③ HTTP 400/404（不入工具层）；均无栈/内部路径 |
| API-MCP8 | 未知工具 | `tools/call {name:'not_exists',arguments:{}}` | `isError:true`；`{code:'RESOURCE_NOT_FOUND',message:'resource not found'}`；审计只记工具名/结果 |
| API-MCP9 | 会话生命周期/归属 | initialize（PAT A）→ `GET`（Accept text/event-stream）→ 用 PAT B 带 A 的 `Mcp-Session-Id` 调 `tools/list` → PAT A `DELETE` → 再用旧会话头 POST | GET 200/SSE 或被 SDK 接受；PAT B 复用 A 的会话头 404（patId 不匹配）；DELETE 200/204；旧会话 404；DELETE 后 Map 不残留（再次 initialize 新会话可用） |
| API-MCP10 | per-PAT 限流 | F7 `seedRateLimit(patId,60)` → 同 PAT `ping`；另建 PAT 同分钟 `ping` | 第一个 429 + `Retry-After`（秒，>0）+ body `{code:'RATE_LIMITED'}`；第二个 PAT 200；限流键 TTL 120s；Redis 故障时放行（单测 T-CPMCP2 覆盖） |

### 4.3 6 个查询工具（API-MCP11~20）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MCP11 | `list_workspaces` | PAT allowlist=[`WS_PERSONAL`,`WS_TEAM_NORMAL`]；另有可见但未授权 `WS_EXTRA` 与租户 B 工作区 | 仅返回 2 个；字段 `id/name/type/myRole/readOnly` 与 `myWorkspaces` 直查逐字；`WS_EXTRA`/租户 B 不出现；**仅 `WORKFLOWS_READ` scope 也能调用**（无 scope 门控） |
| API-MCP12 | `list_controllers` | F4 控制器 A（online）+ 控制器 B（offline，另一工作区）；PAT allowlist 仅 A 工作区 | 不传 `workspaceId` 只返回 A；`online:true`；带 `workspaceId:'A'` 同结果；带未授权工作区 → `WORKSPACE_NOT_FOUND`；B 不出现 |
| API-MCP13 | `list_sessions` | F4 构造 25 个会话（不同创建时间/状态）；`limit:5`、`cursor` 翻页、`status:'running'` | 每页 5；两页 id 不重复且按 `createdAt` 倒序；不传 limit 默认 20；`limit:101` → `VALIDATION_ERROR`；`status` 非法 → `VALIDATION_ERROR`；他人/他工作区会话不出现 |
| API-MCP14 | `get_session_summary` | F4 running 会话，写入 12 条消息（含 image part/base64/长文本） | 返回元数据 `id/title/status/controllerId/workspaceId/projectWorkspaceId/createdAt`；最近 10 条；每条 text ≤500；**不含 base64/附件正文**；不含 systemPrompt；越界会话 → `SESSION_NOT_FOUND` |
| API-MCP15 | `list_workflows` | F5 两个已配置工作流（allowlist 内/外各一）+ `limit:1` | 仅内者；字段 `id/name/controllerId/workspaceId/sourceKind`；`limit` 生效；`cursor` 翻页稳定；外者不出现 |
| API-MCP16 | `get_workflow_run` | F5 实例（含 READY/RUNNING/DONE/FAILED 节点与 reject/fail 信息） | 返回实例 `id/name/status/controllerId/workspaceId/projectWorkspaceId/createdAt`；节点 `id/nodeKey/type/name/status/stage/dependsOn/sessionId/startedAt/reworkedAt/reworkCount/rejectInfo/failInfo` 逐字；**无独立事件数组**；越界 → `RESOURCE_NOT_FOUND` |
| API-MCP17 | scope 拒绝 | PAT 仅 `SESSIONS_READ` → 依次 `list_workflows`/`get_workflow_run`/`create_session`/`trigger_workflow`/`dispatch_workgroup_task` | 每个 `isError:true` `{code:'SCOPE_DENIED',message:'scope not granted'}`；`list_controllers/list_sessions/get_session_summary` 正常；服务层零写 |
| API-MCP18 | workspace 越权 | ① PAT allowlist 不含 `WS_EXTRA`，传 `workspaceId:'WS_EXTRA'`；② 传租户 B 工作区；③ 传不存在 id | ①②③ 均 `WORKSPACE_NOT_FOUND` `workspace not found`；不返回任何工作区数据；不泄露存在性 |
| API-MCP19 | 资源归属 | 用户 B 的 session/workflow instance/workgroup id 分别调用对应工具 | 分别 `SESSION_NOT_FOUND` / `RESOURCE_NOT_FOUND` / `RESOURCE_NOT_FOUND`；不泄露标题/节点/消息 |
| API-MCP20 | 参数校验 | `list_sessions limit:0/101/负`、非法 status/cursor；`get_session_summary` 空 id；`list_workflows limit:101` | `isError:true` `{code:'VALIDATION_ERROR',message:'invalid parameters'}`；服务层零调用；无 GraphQL 栈 |

### 4.4 4 个调度工具（API-MCP21~30）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MCP21 | `create_session` 黄金路径 | F4；PAT scopes 含 `SESSIONS_WRITE`；传 `workspaceId:WS_PERSONAL`、`controllerId`、`projectWorkspaceId:PW_MAIN`、`acpServerType:'opencode'`、`initialPrompt:'hello'` | 返回 `{sessionId,status:'creating',queuedPromptId,initialPromptAccepted:true}`；Mongo `sessions` 新行 `workspaceId=WS_PERSONAL`、`controllerWorkspaceId=PW_MAIN`、`cwd` 来自 PW_MAIN；`sessionqueuedprompts` 一行 `status:'PENDING'`、`content:'hello'`、`mode:'QUEUE'`；fake controller 收到 `acp:start` |
| API-MCP22 | 无 initialPrompt | 同上不传 `initialPrompt` | 会话创建成功；`queuedPromptId:null`；`initialPromptAccepted:null`（无队列动作）；**无** `sessionqueuedprompts` 行 |
| API-MCP23 | 创建边界 | ① `projectWorkspaceId` 属于另一 controller；② PAT allowlist 不含 `WS_PERSONAL`；③ 团队全局只读工作区 + developer；④ `initialPrompt` 非字符串/空 | ① `WORKSPACE_NOT_FOUND`；② `WORKSPACE_NOT_FOUND`；③ `READ_ONLY_WORKSPACE` `global workspace is read-only`；④ `VALIDATION_ERROR`；失败时零会话/零队列残留 |
| API-MCP24 | `send_session_message` 黄金路径 | F4 running 会话；`text:'hi'` | 返回 `{messageId,sessionId,createdAt}`；`acpmessages` 一行 `direction:'input'`、`type:'text'`、内容含 `hi`；fake controller 链路收到消息（与 GraphQL 同链路） |
| API-MCP25 | 消息边界 | ① 他人/未授权会话；② ended/只读会话；③ 回滚在途（Redis/checkpoint 预置） | ① `SESSION_NOT_FOUND`；② `SESSION_NOT_FOUND`（不泄露具体只读原因）；③ `SESSION_NOT_FOUND`；均零 `acpmessages` 新增 |
| API-MCP26 | `trigger_workflow` 黄金路径 | F5 configured workflow；传 `workspaceId:WS_PERSONAL`、`configuredWorkflowId`、`controllerId`、`projectWorkspaceId:PW_MAIN`、`name:'run-1'` | 返回 `{instanceId,name:'run-1',firstNodeStatus:'READY'}`；Mongo `workflowinstances` 一行，节点快照与 configured.nodes 一致；`resourceWorkspaceId=WS_PERSONAL`、`workspaceId=PW_MAIN` |
| API-MCP27 | 工作流边界 | ① 缺 `controllerId`/`projectWorkspaceId`；② configured 不在 allowlist/不存在；③ `projectWorkspaceId` 不属于 controller；④ name 缺省 | ① `VALIDATION_ERROR`；② `RESOURCE_NOT_FOUND`；③ `WORKSPACE_NOT_FOUND`；④ 实例名 = configured.name；均零实例残留 |
| API-MCP28 | `dispatch_workgroup_task` 黄金路径 | F6 ACTIVE 工作组；`task:'继续'` | 返回 `{messageId,slug,subject,sender}`；`workgroupmessages` 一行 `sender:'human'`、`body:'继续'`、默认 `receivers:['@orchestrator']` 语义；fake/成员收到调度 |
| API-MCP29 | 工作组边界 | ① 他人/不存在工作组；② 归档工作组（`status:ARCHIVED`）；③ 全局限工作区只读 | ① `RESOURCE_NOT_FOUND` `resource not found`；② 同 `RESOURCE_NOT_FOUND`（D22 收敛，不返回 READ_ONLY_WORKSPACE）；③ `READ_ONLY_WORKSPACE` `global workspace is read-only`；零消息残留 |
| API-MCP30 | 调度 scope/只读 | 仅 `SESSIONS_READ` PAT 调 `create_session`/`send_session_message`/`trigger_workflow`/`dispatch_workgroup_task`；只读全局工作区 + 有 `SESSIONS_WRITE` 调 `create_session` | 缺 scope → `SCOPE_DENIED`；只读 → `READ_ONLY_WORKSPACE`；均零写 |

### 4.5 隔离、撤销与回归（API-MCP31~36）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MCP31 | 跨租户隔离 | 用户 A（租户 A）PAT 调 `list_sessions`/`list_workflows`/`get_session_summary`/`get_workflow_run`，分别指向用户 B（租户 B）资源 | 全部 not found（`SESSION_NOT_FOUND`/`RESOURCE_NOT_FOUND`）；结果集不含 B 的任何 id/标题；DB 查询带 `tenantId` 证据（Mongo 慢日志/直查） |
| API-MCP32 | allowlist 反例矩阵 | PAT allowlist 仅 `WS_A`；对所有 10 工具逐一带 `workspaceId:WS_B` 或资源属于 `WS_B` | 查询类 `WORKSPACE_NOT_FOUND`/not found；调度类 `WORKSPACE_NOT_FOUND`；`list_workspaces` 只回 `WS_A`；零副作用 |
| API-MCP33 | scope 全矩阵 | 5 个 scope 分别单独授权（含只授予 `WORKFLOWS_*` / `WORKGROUPS_DISPATCH`）× 10 工具 | 工具→scope 映射与契约表逐字；仅授予 `WORKFLOWS_READ` 时 `list_workspaces` 仍可用；缺 scope 一律 `SCOPE_DENIED`；无越权成功 |
| API-MCP34 | 撤销即时失效 | initialize 建会话 → 同一 PAT `tools/list` 成功 → GraphQL 撤销 → 同会话头 `tools/list`/`callTool` | 撤销后下一次请求 401 `PAT_REVOKED`；旧 `Mcp-Session-Id` 不再可用；无缓存延迟；重新 initialize 也 401 |
| API-MCP35 | 工作区删除惰性失效 | PAT allowlist 含 `WS_TEAM_NORMAL` → 删除该工作区（F10）→ `list_workspaces`/`list_sessions`/`create_session` | `list_workspaces` 不再返回该 id；`create_session(workspaceId=已删除)` → `WORKSPACE_NOT_FOUND`；PAT 本身仍 ACTIVE、不被级联删除；不阻塞删除 |
| API-MCP36 | 响应/回归脱敏 | 全部工具返回、`settingsOverview`、PAT 列表；再跑既有 `settings-overview.test.ts`/`session.test.ts`/`workflow.test.ts`/`workgroup.test.ts` | 工具结果不含 `rawToken`/`tokenHash`/`keyHash`/`controllerKey`/`Authorization`；`get_session_summary` 不含附件/base64；既有 settings 15 个原分支字段逐字不变；既有 API 全绿 |

> 实现期追加用例（同文件内）：`API-MCP13b` `cursor` 指向不存在 id（稳定返回空/从头，按契约）；`API-MCP21b` `create_session` 入队失败（mock `SessionQueuedPrompt.create` 抛错）返回 `initialPromptAccepted:false` 且会话保留；`API-MCP26b` `trigger_workflow` 使用 AI 节点 `requiresWorktree:true` 的配置（fake `git:worktree:add` 成功）；`API-MCP35b` 删除工作区后重新创建同名/同路径工作区（allowlist 旧 id 不复活）。

## 5. 失败判定

1. **断言失败即用例失败**：HTTP 状态、错误码、文案、枚举取值逐字不匹配；工具结果 `isError` 形态不符；`rawToken` 格式/前缀/时间字段类型不符均判红。
2. **不变量红线即失败**：任何响应/DB/日志字段出现 `zag_pat_1_` 原文；`createPersonalAccessToken` 的匿名 mutation/自定义 operationName/字段别名任一形态缺少 `cache-control:no-store`；allowlist 之外的工作区/资源出现在结果；缺 scope 的工具成功；撤销后仍有请求成功；项目工作区被用于 PAT allowlist 裁决；全局只读写操作被放行；跨租户数据可见 → 立即判红并输出请求/响应、Mongo 文档快照、Redis 键。
3. **副作用红线即失败**：`create_session` 投影错误（`workspaceId`/`controllerWorkspaceId` 混用）、`send_session_message` 顺序/文案漂移、`trigger_workflow` 未用配置快照、`dispatch_workgroup_task` 未走 `sendMessageByHuman` → 判红。
4. **超时即失败**：fake controller 应答/事件超过用例上限未到达 → 失败并输出 fake 事件序列；`acp:start` 慢启动用 `startDelayMs` 变体复跑，防假绿。
5. **禁止静默跳过**：核心用例（API-PAT1/5/9、API-MCP1/3/4/10/11/13/14/17/18/21/23/24/26/30/31/32/34）不允许 skip；仅依赖 `MONGODB_URI`/`REDIS_URL` 的断言在缺省时 `skipIf` 且标题标注「(需 MONGODB_URI/REDIS_URL)」，套件汇总输出跳过清单。
6. **假失败甄别**：限流/时序/慢启动用例用 Redis 预置与 `startDelayMs` 复跑；E2E 与 API 串行执行（禁并行，`tests/api/vitest.config.ts` 已 `fileParallelism:false`）。
7. **幂等类用例**（API-PAT6 二次撤销、API-MCP35 删除后重复查询）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
8. **失败留证**：输出 GraphQL 响应全文、MCP 请求/响应（脱敏 rawToken）、fake 事件序列、Mongo 文档快照（`personalaccesstokens`/`sessions`/`sessionqueuedprompts`/`workflowinstances`/`workgroupmessages`）、Redis 键值。
9. **跨用例隔离**：F1 每用例独立用户；F2/F4/F5/F6 每用例独立资源；限流键/会话 Map 显式清理；PAT 上限用例单独用户，避免影响其他用例。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2.2（PAT service/GraphQL）/ D5~D11 / 提案 §3.1、§4.1、§5.1 |
| §4.2 | 实现计划 §3.2.3（transport/auth/rate-limit/audit）/ D12~D15 / 提案 §3.2.1、§3.2.3、§4.2 |
| §4.3 | 实现计划 §3.2.4（查询工具）/ D16/D17 / 提案 §3.2.2、§5.2 |
| §4.4 | 实现计划 §3.2.4（调度工具）/ D18~D22 / 提案 §3.2.2、D21、D22 |
| §4.5 | 实现计划 §3.2.3/§3.2.4 / D5/D16/D29 / 提案 §3.3、D9/D18、PRD §4.3 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R1~R12 |
| §3 | 实现计划 §3.5 测试基建 / `tests/api/AGENTS.md` |

## 7. 相关文档

- 关联实现计划：[[20261209-feat-control-plane-mcp-dictation.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261209-feat-control-plane-mcp-dictation.md]]（契约 §3、鉴权与多租户 §3.3、数据模型 §4、核心机制 §5）
- 关联 PRD：[[../../product/draft/20261209-control-plane-mcp-dictation.md]]（功能点 1~4、异常与边界 §3.5、非功能 §4）
- 关联 Contract：`contracts/pat.graphql`、`contracts/control-plane-mcp.md`、`contracts/settings.graphql`、`contracts/observability.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/agent-api/session-queue.test.ts`（fake controller + 队列）、`tests/api/src/agent-api/workflow.test.ts`、`tests/api/src/agent-api/workgroup.test.ts`、`tests/api/src/agent-api/settings-overview.test.ts`、`tests/api/src/support/front-users.ts`
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
