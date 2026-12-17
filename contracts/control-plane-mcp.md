# 平台控制面 MCP 契约（Streamable HTTP + PAT）

**端点**：`/mcp/control-plane`（agent-api 进程内挂载；与 `/graphql` 同源）
**协议**：MCP Streamable HTTP（`POST` / `GET` / `DELETE`），由 `@modelcontextprotocol/sdk` 承载
**认证**：`Authorization: Bearer zag_pat_1_<48hex>`（个人访问令牌，见 `contracts/pat.graphql`）
**版本**：v1.0（Issue #728 / P2-8）

## 1. 传输与协议

| 方法 | 语义 | 说明 |
|---|---|---|
| `POST` | 客户端 JSON-RPC 消息 | `initialize` 创建会话并返回 `Mcp-Session-Id`；后续请求携带该头（及 `MCP-Protocol-Version`） |
| `GET` | 服务端 SSE 流 | 需携带 `Accept: text/event-stream`；复用 `Mcp-Session-Id` |
| `DELETE` | 会话终止 | 复用 `Mcp-Session-Id`；成功即移除进程内会话 |

- 服务器声明 `tools` 能力，不声明 `resources` / `prompts`。
- 会话状态存 agent-api **进程内存**（第一版单副本或入口粘性路由；无持久化）。
- `Mcp-Session-Id` 由 SDK 生成；GET/DELETE/POST 必须校验会话所属 `patId` 与当前 Bearer 一致，**不一致按 404（不泄露存在性）**。
- 会话空闲 30 分钟过期；每 60s `unref` 定时清扫；单进程上限 500 会话，超限淘汰最旧 `lastActiveAt`。
- 不接受 query / cookie 传递令牌（防日志与 Referer 泄漏）。

## 2. 鉴权与限流（HTTP 层，先于 JSON-RPC）

| 场景 | HTTP | 响应体 |
|---|---|---|
| 缺失/非法 Bearer、登录 JWT、query/cookie 传令牌 | 401 | `{ "error": "unauthorized", "code": "PAT_INVALID" }` |
| 令牌已过期（`expiresAt <= now`） | 401 | `{ "error": "unauthorized", "code": "PAT_EXPIRED" }` |
| 令牌已撤销（`revokedAt != null`） | 401 | `{ "error": "unauthorized", "code": "PAT_REVOKED" }` |
| 超过 per-PAT 限流（默认 60 次/分钟） | 429 | `{ "error": "rate limit exceeded", "code": "RATE_LIMITED" }` + `Retry-After`（秒） |
| 非法请求体 | 400 | 由 SDK 返回 |

- 限流：Redis 固定窗口 `ratelimit:control-plane-mcp:{patId}:{yyyyMMddHHmm}`，`INCR` + `EXPIRE 120`；读写工具同额度；Redis 故障 **fail-open** 并 `warn`。
- 错误体不包含 `tokenHash` / 令牌原文 / 内部路径。
- `lastUsedAt`：成功鉴权后进程内 60s 节流更新（至多一次写库）。

## 3. 工具清单（第一版 10 个）

> `workspaceId` 一律指**租户工作区（Workspace）**，即 PAT `workspaceIds` allowlist 裁决对象与请求作用域上下文（镜像 GraphQL `x-workspace-id`）。
> `workingDirectoryId` 指**工作目录（WorkingDirectory）**，映射 `CreateSessionInput.workingDirectoryId` / 会话 `workingDirectoryId`，随 `controllerId` 定位、由服务层校验归属，**不参与 PAT allowlist 裁决**。
> 兼容窗口：输入/输出保留旧别名 `projectWorkspaceId` 与 canonical 同值；输入同时暴露可选 `workingDirectoryId` / `projectWorkspaceId`（Zod raw shape 双可选字段 + 描述说明 anyOf 二选一，handler 入口按 Required 组归一：仅新 / 仅旧 / 同值幂等放行，冲突或都缺失 `VALIDATION_ERROR`）；输出窗口内同时包含 canonical `workingDirectoryId` 与 deprecated `projectWorkspaceId`（同值）。

| 工具 | 所需 scope | 输入（要点） | 输出（要点） |
|---|---|---|---|
| `list_workspaces` | 无（任意有效 PAT） | — | `id, name, type, myRole, readOnly`；范围 = allowlist ∩ 用户可见集 |
| `list_controllers` | `SESSIONS_READ` | `workspaceId?` | `id, name, type, status, online, workspaceId, lastHeartbeatAt` |
| `list_sessions` | `SESSIONS_READ` | `workspaceId?`, `status?`, `limit?`(默认 20/上限 100), `cursor?` | `id, title, status, controllerId, acpServerType, workspaceId, workingDirectoryId, projectWorkspaceId (deprecated alias), createdAt, updatedAt, endedAt` |
| `get_session_summary` | `SESSIONS_READ` | `sessionId` | 元数据 + 最近 10 条消息摘录（每条 text ≤500，不含附件/base64） |
| `list_workflows` | `WORKFLOWS_READ` | `workspaceId?`, `limit?`(默认 20/上限 100), `cursor?` | `id, name, controllerId, workspaceId, sourceKind, createdAt` |
| `get_workflow_run` | `WORKFLOWS_READ` | `workflowInstanceId` | 实例元数据 + 节点 `id,nodeKey,type,name,status,stage,dependsOn,sessionId,startedAt,reworkedAt,reworkCount,rejectInfo,failInfo`（节点字段即事件面） |
| `create_session` | `SESSIONS_WRITE` | `workspaceId`（必填，租户）, `controllerId`（必填）, `workingDirectoryId` / 旧 `projectWorkspaceId`（Required 组二选一）, `acpServerType?`（缺省 `opencode`）, `enableWorktree?`, `worktreeBranchSuffix?`, `existingWorktreePath?`, `modeId?`, `modelId?`, `systemPrompt?`, `additionalDirectories?`, `mcpServerIds?`, `customMcpServerIds?`, `initialPrompt?` | `sessionId, status, queuedPromptId, initialPromptAccepted` |
| `send_session_message` | `SESSIONS_WRITE` | `sessionId`, `text` | `messageId, sessionId, createdAt` |
| `trigger_workflow` | `WORKFLOWS_TRIGGER` | `workspaceId`（必填，租户）, `configuredWorkflowId`, `controllerId`, `workingDirectoryId` / 旧 `projectWorkspaceId`（Required 组二选一）, `name?`, `createWorkflowWorktree?` | `instanceId, name, firstNodeStatus` |
| `dispatch_workgroup_task` | `WORKGROUPS_DISPATCH` | `workgroupId`, `task` | `messageId, slug, subject, sender` |

### 3.1 `create_session` 语义

- 忠实投影 `CreateSessionInput`：`workingDirectoryId`（旧 `projectWorkspaceId`）落会话 `workingDirectoryId`（双写旧字段）；租户 `workspaceId` 落会话 `workspaceId`。
- `initialPrompt` **不直接 addMessage**：会话创建成功后经 `SessionQueuedPrompt` 入队（`mode='QUEUE'`, `status='PENDING'`），就绪后按既有派发链执行。
- 返回 `queuedPromptId` 与 `initialPromptAccepted`：提供 prompt 成功 `true` / 失败 `false`（会话不回滚，附错误码）/ 未提供 `null`。
- `acpServerType` 缺省 `opencode`。

### 3.2 `trigger_workflow` 语义

- 以 `ConfiguredWorkflow.nodes` 快照投影 `InstantiateWorkflowInput.nodes`；`source='CONFIGURED'`。
- `name` 缺省取配置名；`firstNodeStatus` 为实例首个节点状态。

### 3.3 `dispatch_workgroup_task` 语义

- 复用 `WorkgroupService.sendMessageByHuman(userId, workgroupId, { body: task })`，默认 `receivers=['@orchestrator']`。
- 工作组不存在 / 已归档 / 已删除统一 `RESOURCE_NOT_FOUND`；全局限工作区只读 → `READ_ONLY_WORKSPACE`。

## 4. 工具层错误模型

授权/校验失败**不抛 JSON-RPC error**，返回 `isError: true` + JSON `{ "code": "...", "message": "..." }`（`content[0].text`）：

| code | 触发场景 | message（逐字） |
|---|---|---|
| `SCOPE_DENIED` | 工具所需 scope 未授予 | `scope not granted` |
| `WORKSPACE_NOT_FOUND` | 租户 workspace 越界/不可见/不存在（含 PAT allowlist 越界） | `workspace not found` |
| `WORKING_DIRECTORY_NOT_FOUND` | 工作目录不存在/不可见/归属失败（`Working directory not found`） | `working directory not found` |
| `VALIDATION_ERROR` | 参数缺失/类型错误/越界（如 limit 超限、id 非法格式、`initialPrompt` 非字符串） | `invalid parameters` |
| `SESSION_NOT_FOUND` | 会话越界/不可见/不存在/只读/回滚在途 | `session not found` |
| `RESOURCE_NOT_FOUND` | 工作流实例/工作组/未知工具等资源越界或不存在 | `resource not found` |
| `READ_ONLY_WORKSPACE` | 全局工作区写入被只读策略拦截 | `global workspace is read-only` |
| `INTERNAL_ERROR` | 服务层异常 | `internal error` |

## 5. 审计与脱敏

每次工具调用 / 鉴权失败至多一条结构化日志：

- `component: 'control-plane-mcp'`；字段仅 `patId / userId / tenantId / toolName / workspaceId? / result / durationMs`。
- PAT 创建 / 撤销各一条 `info`，`component: 'pat'`，含 `patId / userId`。
- **禁止**记录 `rawToken / Authorization / text / prompt / task / 响应正文`；错误对象进 `err` 字段。
- 成功 `info`；限流 / 越权 `warn`；异常 `error({ err })`。

## 6. 不变量

1. 任何响应 / DB / 日志字段不含 `zag_pat_1_` 原文；DB 仅 `tokenHash`（SHA-256）与 `tokenPrefix`。
2. allowlist 之外的工作区 / 资源永不出现。
3. 缺 scope 的工具必拒；撤销后下一次请求必 401。
4. 工作目录（`workingDirectoryId`）不参与 PAT allowlist 裁决；`workingDirectoryId` 与租户 `workspaceId` 不可互换传参。
5. 全局工作区只读策略对外部接入同样生效。
