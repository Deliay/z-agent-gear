# Agent Session WebSocket Protocol v1

## 1. 概述

定义 Agent Session 相关的 WebSocket 通信契约，扩展 `agent-controller-websocket.md` 中的基础协议。

### 1.1 角色

| 角色 | 说明 |
|------|------|
| Controller | 运行在用户机器上的守护进程（Socket.IO 客户端） |
| controller-api | 中央服务器的 Socket.IO 服务端 |

### 1.2 依赖

- 基于 `agent-controller-websocket.md` v1 协议
- 控制器必须先完成 `register` 认证后才能使用 ACP 事件

---

## 2. ACP 事件协议

### 2.1 事件总览

| 方向 | 事件名 | 说明 |
|------|--------|------|
| Server → Controller | `acp:check` | 请求检测 ACP 能力 |
| Controller → Server | `acp:check:result` | 返回检测结果 |
| Server → Controller | `acp:start` | 启动 ACP Session |
| Controller → Server | `acp:start:result` | 启动结果 |
| Server → Controller | `acp:resume` | 恢复已有 ACP Session |
| Controller → Server | `acp:resume:result` | 恢复结果 |
| Server → Controller | `acp:fork` | 从源 ACP Session 分叉出新会话（能力门控 `session.fork`） |
| Controller → Server | `acp:fork:result` | 分叉结果（与 `acp:start:result` 同形状） |
| Server → Controller | `acp:set-title` | 请求 Agent 落库会话标题（能力门控 `session.set_title`） |
| Controller → Server | `acp:set-title:result` | 标题回执（`title` 为 Agent 存储值） |
| Server → Controller | `acp:message` | 转发前端输入 |
| Controller → Server | `acp:message` | 转发 ACP 输出 |
| Server → Controller | `acp:cancel` | 取消当前生成（不结束 session） |
| Server → Controller | `acp:stop` | 停止 ACP Session |
| Controller → Server | `acp:stopped` | ACP Session 已停止 |
| Server → Controller | `acp:suspend` | 轨道 A 接管专用：优雅终止该会话 ACP 子进程但不结束会话（§2.48.1） |
| Controller → Server | `acp:suspend:result` | 挂起回执；写结果键 `acp:suspend:{requestId}` EX 60（§2.48.1） |
| Server → Controller | `cli:start` | 轨道 B：在会话级持久 PTY 中启动受控 CLI（§2.48.2） |
| Controller → Server | `cli:start:result` | CLI 启动回执；写结果键 `cli:start:{requestId}` EX 60（§2.48.2） |
| Server → Controller | `cli:stop` | 轨道 B：终止会话级 PTY 进程组并失效 Hook 令牌（§2.48.3） |
| Controller → Server | `cli:stopped` | CLI 停止回执（§2.48.3） |
| Controller → Server | `cli:hook:status` | 本地 Hook 状态上报（running/idle/needs_attention，§2.48.4） |
| controller-api → agent-api（Redis `session:takeover`） | `session:takeover` | 轨道 A 接管生命周期事件（`pty_started` / `pty_exit` / `pty_error`，§2.48.5） |
| Server → Controller | `acp:list-sessions` | 请求拉取工作目录历史会话列表 |
| Controller → Server | `acp:list-sessions:result` | 返回历史会话列表 |
| Server → Controller | `acp:load-session` | 请求加载单个历史会话全量消息 |
| Controller → Server | `acp:load-session:result` | 返回历史会话全量消息 |
| Controller → Server | `acp:load-session:terminal-update` | 历史回放终端状态 patch（不落 acpmessages） |
| Controller → Server | `acp:load-session:terminal-output` | 历史回放终端输出 chunk（服务端合并进快照） |
| Server → Controller | `acp:set-mode` | 请求切换 Agent 工作模式 |
| Server → Controller | `acp:set-model` | 请求切换 LLM 模型 |
| Server → Controller | `acp:set-config-option` | 请求设置会话配置项（含模式/模型 category） |
| Server → Controller | `acp:providers:sync` | 向支持 `providers/*` 的 ACP v2 Agent 全量注入/更新平台模型网关 Provider |
| Controller → Server | `acp:providers:sync:result` | Provider 注入结果回执 |
| Controller → Server | `acp:set-config-option:result` | 设置配置项结果（成功/失败回执） |
| Controller → Server | `acp:config-options` | 上报会话配置项全量快照（初始化与变更后） |
| Controller → Server | `acp:initial-config:result` | 初始模式/模型应用确认结果（请求了 modeId/modelId 时收敛后恰好一次） |
| Server → Controller | `acp:delete-history-session` | 请求删除 Agent 侧历史会话 |
| Controller → Server | `acp:delete-history-session:result` | 删除结果 |
| Server → Controller | `acp:authenticate` | 请求执行 Agent 认证 |
| Controller → Server | `acp:authenticate:result` | 认证结果 |
| Controller → Server | `acp:terminal:update` | 终端状态 patch upsert（低频） |
| Controller → Server | `acp:terminal:output` | 终端增量输出批次（base64 块 + per-terminal seq） |
| Server → Controller | `acp:terminal:cancel` | 中止指定终端进程（带 requestId 回执关联） |
| Controller → Server | `acp:terminal:cancel:result` | 终端取消接受/拒绝回执 |
| Controller → Server | `acp:auth:required` | Agent 要求认证（initialize 返回 authMethods） |
| Server → Controller | `acp:logout` | 请求登出 |
| Controller → Server | `acp:logout:result` | 登出结果 |
| Controller → Server | `acp:protocol-version-mismatch` | Agent 协议版本不兼容告警（仅在返回非 `1`/`2` 等不支持版本时上报） |
| Controller → Server | `acp:session:state` | v1/v2 统一会话运行时状态通知（`idle` / `running` / `requires_action`） |
| Controller → Server | `acp:prompt:start` | 会话进入 `running` 态（边沿触发 `idle → running`） |
| Controller → Server | `acp:prompt:complete` | 当前轮次结束（边沿触发 `running \| requires_action → idle`，携带 `stopReason`） |
| Controller → Server | `acp:permission` | Agent请求用户权限审批 |
| Server → Controller | `acp:permission:response` | 返回用户权限审批结果 |
| Controller → Server | `acp:elicitation` | Agent请求用户结构化输入（Elicitation） |
| Server → Controller | `acp:elicitation:response` | 返回用户 Elicitation 响应 |
| Controller → Server | `acp:elicitation:complete` | 转发 Agent 的 URL 模式 Elicitation 完成通知 |
| Server → Controller | `git:check` | 请求检测 Git 仓库状态 |
| Controller → Server | `git:check:result` | 返回 Git 检测结果 |
| Server → Controller | `git:init` | 请求初始化 Git 仓库 |
| Controller → Server | `git:init:result` | 返回初始化结果 |

### 2.2 `acp:check`（Server → Controller）

请求检测控制器支持的 ACP Server。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |

**客户端行为：**

1. 检测本地支持的 ACP Server
2. 缓存检测结果（TTL 1小时）
3. 回复 `acp:check:result`

### 2.3 `acp:check:result`（Controller → Server）

返回 ACP 能力检测结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `servers` | `AcpServerInfo[]` | 是 | 可用的 ACP Server 列表 |

**AcpServerInfo 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | `string` | 是 | ACP Server 类型（`opencode`） |
| `available` | `boolean` | 是 | 是否可用 |
| `version` | `string` | 否 | 版本号（可用时返回） |

**OpenCode 检测方式：** 执行 `opencode -v`，解析版本号。

### 2.4 `acp:start`（Server → Controller）

请求启动 ACP Session。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID |
| `sessionId` | `string` | 是 | Session ID（服务端分配） |
| `serverType` | `string` | 是 | ACP Server 类型（`opencode`） |
| `cwd` | `string` | 是 | 工作目录（绝对路径） |
| `mcpServers` | `McpServerConfig[]` | 否 | MCP Server 配置（预留） |
| `mcpEndpoint` | `McpEndpoint` | 否 | MCP 转发端点信息（仅用户勾选装配 MCP 时携带） |
| `additionalDirectories` | `string[]` | 否 | 附加工作目录（绝对路径，Agent 支持 `session.additionalDirectories` 时使用） |
| `modeId` | `string` | 否 | 初始工作模式 ID（工作流节点配置；不提供则使用 harness 默认） |
| `modelId` | `string` | 否 | 初始 LLM 模型 ID（工作流节点配置；不提供则使用 harness 默认） |
| `systemPrompt` | `SystemPrompt` | 否 | 系统提示词（canonical `{ mode: 'append', content: [{ type: 'text', text }] }`；仅 Agent 声明 `session.systemPrompt` 时携带） |
| `providersSync` | `ProvidersSyncPayload` | 否 | 平台模型网关 Provider 注入载荷（能力命中且灰度与门开启时携带，见 §2.42） |
| `context` | `{ handoffPack?: string; botContext?: string }` | 否 | 上下文注入载荷：`handoffPack` 为跨 Harness 会话接力交接包（Issue #726）；`botContext` 为常驻 Bot 人设与长期记忆摘要（Issue #889，单通道下发，不再重复塞入 `systemPrompt`）。agent-gear 在 `initialize` 后按 `session.systemPrompt` 实际能力裁决注入形态（`system_prompt` / `first_message` / `failed`），并经 `acp:start:result.contextDelivery` 回执 |
| `resourceScopeId` | `string` | 否 | 资源进程域 ID（双重门控：仅 `ResourceScope.status === 'ACTIVE'` 且 `session.controllerId === scope.controllerId` 时下发；旧控制器忽略；已声明但本地无元数据时返回 `SPAWN_FAILED` 不静默脱离） |

**ProvidersSyncPayload 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `enabled` | `boolean` | 是 | 是否启用 `providers/*` 注入（平台开关 ∧ 装配成功） |
| `spec` | `GatewayProviderSpec` | 否 | 注入载荷（`enabled=true` 时可携带；Token 只经此通道下发，不进其他事件，见 §2.42） |

**McpEndpoint 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `token` | `string` | 是 | Bearer Token（会话级 JWT，会话关闭即吊销） |
| `serverNames` | `string[]` | 是 | MCP Server 名称列表（签发时快照） |

**SystemPrompt 结构（canonical，本期仅 `append`）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `mode` | `"append"` | 是 | 本期唯一取值；`override` 不在范围内 |
| `content` | `{ type: "text"; text: string }[]` | 是 | 纯文本单块（非空） |

> **注**：MCP 转发不再携带 `url` 字段。回环地址由 agent-controller 本机生成，为每个装配的 server 生成独立端点 `http://127.0.0.1:{port}/mcp/{sessionId}/{serverName}`（`{port}` 为 agent-controller 守护进程共享的回环端口，仅监听 `127.0.0.1`）。

**McpServerConfig 结构（预留）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `name` | `string` | 是 | Server 名称 |
| `command` | `string` | 是 | 启动命令 |
| `args` | `string[]` | 否 | 命令参数 |

**客户端行为：**

1. 拉起 `opencode acp` 进程
2. 建立单流双栈 stdio JSON-RPC 通信（基于 `@agentclientprotocol/sdk` `2.12.0`，同时支持 v1 默认与 `/experimental/v2`）
3. 协议协商 `initialize`：默认发起 `protocolVersion: 2`（可通过环境变量 `ACP_MAX_PROTOCOL_VERSION=1` 降级为 `1`）；`1` 与 `2` 均视为兼容，仅返回不支持版本时上报 `acp:protocol-version-mismatch`
4. 调用 `session/new` 建立会话
5. 若 payload 携带 `modeId`/`modelId`：在首条 prompt 前应用初始模式/模型，并完成「初始模式/模型应用确认」（见下）
6. 回复 `acp:start:result`
7. 开始转发 ACP 消息与状态事件（`acp:session:state`）

**初始模式/模型应用确认（`acp:start`/`acp:resume` 携带 `modeId`/`modelId` 时适用）：**

1. 应用通道：Agent 暴露对应 category（`mode`/`model`）的 config-option 时走 `session/set_config_option`；
   mode 在无 config-option 时可回退旧 `session/setMode`；model 无 config-option 时无可用通道。
2. **回读确认**：config-option 通道以 `set_config_option` 响应携带的全量快照回读，要求对应 category 的
   `currentValue === 请求值`；应用成功后须以响应快照刷新本地 configOptions 并回发 `acp:config-options`
   （行为同 `acp:set-config-option`）。旧 `session/setMode` 通道无协议级回读手段，不抛错即视为生效。
3. **失败重试**：应用抛错或回读不一致时重试一次；仍失败记 `failed`。
4. **挂起补应用**：`session/new`（或 `session/resume`）响应未携带 configOptions 且缺少可用应用通道时，
   不立即判失败——挂起等待，首个 `config_option_update` 通知到达后补应用并回读确认；等待上限
   `INITIAL_CONFIG_PENDING_TIMEOUT_MS`（默认 10000ms），超时按 `failed` 收敛。
5. **结果上报**：确认收敛（全部确认完 / 挂起超时）时恰好发送一次 `acp:initial-config:result`（见 §2.39）。
   未携带 `modeId`/`modelId` 时不发送该事件。

### 2.5 `acp:start:result`（Controller → Server）

返回 ACP Session 启动结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `sessionId` | `string` | 是 | Session ID |
| `success` | `boolean` | 是 | 是否成功 |
| `error` | `string` | 否 | 失败原因 |
| `externalSessionId` | `string` | 否 | ACP 返回的 Session ID（ACP agent 侧会话标识） |
| `modes` | `AgentMode[]` | 否 | Agent 支持的可用工作模式列表 |
| `currentModeId` | `string` | 否 | 当前使用的工作模式 ID |
| `currentModel` | `AgentModelInfo` | 否 | 当前使用的 LLM 模型信息 |
| `availableModels` | `AgentModel[]` | 否 | Agent 支持的可用 LLM 模型列表 |
| `currentModelId` | `string` | 否 | 当前使用的 LLM 模型 ID |
| `configOptions` | `SessionConfigOption[]` | 否 | 会话配置项全量快照（Agent 提供时以配置项为准） |
| `promptCapabilities` | `PromptCapabilities` | 否 | Prompt 多模态能力（image/audio/embeddedContext） |
| `agentInfo` | `AgentInfo` | 否 | Agent 名称与版本 |
| `authMethods` | `AuthMethodInfo[]` | 否 | Agent 支持的认证方式（非空表示要求认证） |
| `supportsAdditionalDirectories` | `boolean` | 否 | Agent 是否支持附加工作目录 |
| `capabilities` | `AgentCapabilitySnapshot` | 否 | 能力快照（缺省 = 该 controller 版本未上报，服务端按旧行为处理） |
| `providersInjected` | `boolean` | 否 | 是否经 `providers/*` 注入成功（缺省 = 未注入） |
| `providerAccessMode` | `"protocol" \| "file-sync" \| "fallback"` | 否 | 会话模型接入方式终值 |
| `contextDelivery` | `"system_prompt" \| "first_message" \| "failed"` | 否 | 交接上下文注入形态（additive；仅携带 `acp:start.context.handoffPack` 的交接启动返回，非交接启动不携带）。`system_prompt`=随 `session/new` 注入；`first_message`=降级为首条 prompt；`failed`=两种通道均失败（agent-api 回退待发队列补发） |

> **结果键 `acp:start:{requestId}`（Issue #726，内部中转键）**：agent-api 在 `session:command.acp:start` 中携带 `requestId`，controller-api 在成功/失败/异常三路径写 Redis 结果键 `acp:start:{requestId}`（`EX 60`，JSON `{requestId,sessionId,success,contextDelivery,error}`，`contextDelivery` 缺省 `null`）。agent-api 轮询该键 **35×1s** 消费 `contextDelivery`；结果键缺失或 `success:false` 按启动失败清理，`success:true` 且 `contextDelivery` 为 `null`/`failed` 走待发队列补发。该键复用既有结果键模式（同 `git:*:{requestId}`），不新增 pub/sub 频道。

**AgentCapabilitySnapshot 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `protocolVersion` | `number \| null` | Agent 协商的协议版本 |
| `agentInfo` | `AgentInfo \| null` | Agent 名称与版本 |
| `features` | `AgentFeatureSupport[]` | 归一化后的能力清单（26 项：原 21 项 + `session.setTitle` + `session.systemPrompt` + `providers.manage` + `subagents.native` + `terminal.stream` + `prompt.midRunInject`（Issue #720 预留位，一期恒 `none`/未声明）；`session.fork` 平台支持由 `none` 翻转为 `full`） |
| `raw` | `object` | 对端声明原文：`agentCapabilities` / `authMethods`（`initialize` 返回值原样，不做 `type→kind` 等转换）/ `clientCapabilities`。单份原文上限 **16 KiB（UTF-8 字节口径，`TextEncoder` 计数）**，超限替换为 `{ truncated: true, originalBytes, preview }`（`preview` 最长 512 字符），避免 Agent 可控 `_meta` 放大 WS/Mongo 写入。controller-api 落库前另有 64 KiB 总快照上限：超限保留 26 项 `features`，把 `raw` 替换为同形态截断摘要 |

**AgentFeatureSupport 结构：**
| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 能力 ID（如 `config.model`、`elicitation.form`） |
| `status` | `"supported" \| "partial" \| "unsupported"` | Agent 声明 × 平台支持三档合并结果 |
| `detail` | `string \| null` | 可读说明（未声明字段 / 平台侧限制） |

> **客户端能力宣告（v1）**：`initialize` 的 `clientCapabilities` 扩展 `plan: {}`、`session.notices: {}`、`session.compaction: {}`（v1 Agent 未获宣告不会发送 `plan_update`/`notice`/`compaction_*`）；v2 无需声明。`session.setTitle` / `session.systemPrompt` / `session.fork` 的声明判定：v1 取 `agentCapabilities.sessionCapabilities.{title,systemPrompt,fork}`，v2 取 `agentCapabilities.session.{title,systemPrompt,fork}`，`{}` 即已声明。

**SessionConfigOption 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 配置项 ID |
| `name` | `string` | 显示名称 |
| `description` | `string \| null` | 描述 |
| `category` | `string \| null` | 语义分类（`mode`/`model`/`model_config`/`speed`/`thought_level`/其他；`speed` 为速度档位 UNSTABLE 面，未知类别归「其他」容错不变） |
| `type` | `"select" \| "boolean"` | 配置项类型 |
| `currentValue` | `string` | 当前值（boolean 序列化为 `"true"`/`"false"`） |
| `options` | `SessionConfigOptionValue[]` | select 类型的可选值 |

**PromptCapabilities 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `image` | `boolean` | 支持图片输入 |
| `audio` | `boolean` | 支持音频输入 |
| `embeddedContext` | `boolean` | 支持嵌入资源上下文 |

**AgentInfo 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | Agent 名称 |
| `version` | `string \| null` | Agent 版本 |

**AuthMethodInfo 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `id` | `string` | 认证方式 ID |
| `kind` | `"env_var" \| "terminal" \| "agent" \| null` | 认证方式类型 |
| `description` | `string \| null` | 说明 |
| `url` | `string \| null` | 跳转链接（agent 类型时） |

**AgentMode 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | 是 | 模式唯一标识（如 `code`、`architect`、`ask`、`debug`） |
| `name` | `string` | 是 | 模式显示名称（如 `Code`、`Architect`） |
| `description` | `string` | 否 | 模式描述 |

**AgentModelInfo 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | 是 | 模型 ID |
| `name` | `string` | 是 | 模型显示名称 |
| `provider` | `string` | 否 | 模型供应商（如 `anthropic`、`openai`） |

**AgentModel 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | 是 | 模型 ID |
| `name` | `string` | 是 | 模型显示名称 |
| `provider` | `string` | 否 | 模型供应商（如 `anthropic`、`openai`） |

**服务端行为：**

成功时（`success: true`）：
1. 将 `externalSessionId` 持久化到 MongoDB Session 文档
2. 缓存 `modes`、`currentModeId`、`currentModel` 到 Redis `session:{sessionId}:*`（Session 活跃期）
3. 在 Redis 中缓存映射关系 `session:{sessionId}:acpSessionId = externalSessionId`（TTL 24h）
4. 注册 session WebSocket 映射
5. 发布 `session:status`（含 `modes`、`currentModeId`、`currentModel`）
6. 初始模式/模型的应用确认结果由 §2.39 `acp:initial-config:result` 独立上报处理（可能迟于本事件）

### 2.6 `acp:message`（Server → Controller）

转发前端输入到 Controller。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `message` | `AcpMessage` | 是 | 消息内容 |

**AcpMessage 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | `string` | 是 | 消息类型（`text`） |
| `content` | `string` | 是 | 消息内容 |
| `parts` | `AcpPromptPart[]` | 否 | 有序提示词块（新版多片段输入）；非空时 Controller 按序组装 `session/prompt` 的 ContentBlock，`content` 保留合并文本兼容旧消费者 |
| `checkpointTurnId` | `string` | 否 | 该 input 消息平台 id（agent-api 下发时附带）；控制器捕获轮次快照时回带 `turnMessageId`。手动发送与 #720 队列派发同链路；旧控制器忽略即降级 `turnMessageId=null` |

**`AcpPromptPart` 结构（有序，保序传递）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | `string` | 是 | `text` / `image` / `audio` / `resource` / `resource_link` |
| `text` | `string` | type=text 时必填 | 文本内容 |
| `data` | `string` | type=image/audio 时必填；type=resource 可选（二进制 blob） | base64（不含 `data:` 前缀） |
| `mimeType` | `string` | type=image/audio 时必填 | 如 `image/png`、`audio/mpeg` |
| `uri` | `string` | type=resource/resource_link 时必填 | 资源 URI |
| `name` / `title` / `description` | `string` | 否 | 资源展示元信息（resource_link） |
| `size` | `number` | 否 | 资源字节数（resource_link） |

**客户端行为：** 将消息写入 OpenCode 的 stdin（JSON-RPC 格式）；`parts` 非空时按序映射为 ContentBlock（`text`→`{type:'text',text}`、`image`→`{type:'image',data,mimeType}`、`audio`→`{type:'audio',data,mimeType}`、`resource_link`→`{type:'resource_link',uri,name?,title?,description?,mimeType?,size?}`、`resource`→`{type:'resource',resource:{uri,mimeType?,...(text?{text}:{blob:data})}}`），为空时沿用旧形态（`[...attachments, {type:'text', text: content}]`）。

> 输入链路（agent-api）：`sendSessionMessage.attachments`（`image/audio/resource/resource_link`）与 `parts` 归一进同一有序数组——`parts` 在前、`attachments` 追加；`type` 非法抛 `BAD_USER_INPUT`，体积沿用 12MB 上限。
>
> **派发语义澄清（Issue #946）**：`acp:message` 到达 Controller bridge 后一律进入进程内 FIFO 输入队列，由唯一消费者（单派发所有权令牌）按序派发到 `adapter.prompt`；同一会话任意时刻至多一个在途 `adapter.prompt`，不承诺压缩指令与后续提示词在 Harness 侧并行处理。配置应用门（#762）5s 超时仅豁免 `configApplyInFlight === 0` 检查，仍经同一派发所有权与队列约束，不绕过未停止/就绪/`lastRunState === 'idle'`/无活跃令牌条件。

### 2.7 `acp:message`（Controller → Server）

Controller 转发 ACP 输出。

**Payload:**

| 字段 | 类段 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | 平台 Session ID（路由键，不变） |
| `message` | `AcpMessage`（归一化 SessionUpdate） | 是 | 消息内容；可为 `subagent_update` / `session_message` / `session_message_chunk` 等变体 |
| `scopeSessionId` | `string` | 否 | 该更新归属的 ACP 子会话 id（= `SubagentNode.subagentId`）；缺省 = 主会话流。**主 ACP 会话的通知必须缺省**；若携带且等于 `Session.externalSessionId`，服务端按主会话流归一化（不得创建子会话节点或标注交互归属） |

**AcpMessage 结构：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | `string` | 是 | 消息类型（`text`/`tool_call`/`tool_result`/`plan`/`error`/`compaction`/`notice`；`plan` 仅历史文档兼容保留，**不再新增写入**） |
| `content` | `string` | 是 | 消息内容 |
| `metadata` | `object` | 否 | 额外数据（如 tool name、status、v2 `toolCallId` upsert 元信息、`compactionId`/`severity`） |
| `messageId` | `string` | 否 | ACP 消息 ID（Agent 提供时用于精确分组；v2 `user_message` / `agent_message` / `agent_thought` 稳定 `messageId` upsert 键；compaction 稳定键 `compaction:{compactionId}`） |

**v1/v2 `SessionUpdate` 归一化与前向兼容口径：**

- **消息与思考块**：v2 完整对象更新（`user_message` / `agent_message` / `agent_thought`）与流式分片（`*_chunk`）均携带稳定 `messageId`，按 `messageId` 做幂等 upsert 合并；v1 无 `messageId` 的 `agent_message_chunk` 维持 50ms debounce 缓冲合并兼容（主/子会话 scope 切换时先 flush，禁止跨流合并）。
- **工具调用块**：v2 `tool_call_update` / `tool_call_content_chunk` 携带稳定 `toolCallId` 执行 upsert 更新，并兼容 v1 `tool_call` / `tool_call_update`。
- **原生子会话（一等处理）**：`subagent_update` / `session_message` / `session_message_chunk` 移出静默容忍清单，按 §2.7.2 与子会话归属规则落库；`scopeSessionId` 标识归属子会话。
- **计划状态（不入消息流）**：`plan`（v1 单计划）归一为 `SessionPlan{planId:'default'}`；`plan_update` 按 `planId` 全量替换；`plan_removed` 删除并广播。计划状态唯一存储为 `sessionplans`（`{sessionId, planId}` 唯一），经 Redis `session:plan`（`plan:upsert`/`plan:remove`）下发 SSE `plan:changed`/`plan:removed`；**不写入 `acpmessages`**。历史 `type='plan'` 文档零迁移零处理（不解析不渲染）。
- **压缩快照**：`compaction_update` / `compaction_summary_chunk` 解析为稳定键 `messageId='compaction:'+compactionId` 的 `AcpMessage`（type=`compaction`）upsert：patch 三态（缺省保留 / `null` 清空且 `status` 归位 `in_progress` / 值替换），chunk 按接收序追加进 `summary`。
- **系统通知**：`notice` 归一为 `AcpMessage`（type=`notice`）追加式落库（`metadata.severity`），不设稳定键。
- **终端流解析上报**：`terminal_update` / `terminal_output_chunk` **不再静默丢弃**，由 v2 适配层归一化为 `SessionTerminalPatch` / 输出块，经独立 `acp:terminal:update` / `acp:terminal:output` 事件上报（不走 `acp:message`、不落 `acpmessages`，见 §2.46）。
- **前向兼容静默容忍**：对其余尚未在本期渲染的 Phase 2 变体（`prompt_suggestions_update`、`cursor_update`、`usage_update`）及 `_${string}` 扩展变体 / `UnknownVariant` 做**静默容忍**（不报错、不污染对话流、不阻塞状态机）。

**服务端行为：**

1. 持久化消息到 MongoDB（含 `messageId`，可选）；计划状态写 `sessionplans`、压缩/通知写 `acpmessages`
2. 通过 Redis Pub/Sub 通知 agent-api（`session:message` / `session:plan`）
3. agent-api 推送到 SSE 连接

#### 2.7.1 `session_info_update`（Controller → Server，经 `acp:message` 透传）

ACP `session_info_update` 为**元信息事件**，不是对话消息：

**Payload 示例：** `{ "sessionUpdate": "session_info_update", "title": "新标题" }`

**服务端行为（controller-api）：**

1. 不落 `AcpMessage`、不进 SSE `message` 流（避免消息污染与原始 JSON 渲染）
2. `title` 非空且与当前 `Session.title` 不同时更新 `Session.title`，并经 `session:status` 载荷附加 `title` 下发
3. agent-api `session-sse` 消费为 SSE `title:changed`（`{ sessionId, title }`），前端据此实时刷新顶栏/会话列表标题
4. `title` 缺失或为空仅忽略（不误改标题）；同值高频重复幂等（不重复写库/推送）
5. 历史导入 `loadSession` 的 title 提取路径保持不变

#### 2.7.2 `subagent_update` 元事件（Controller → Server，经 `acp:message` 透传）

ACP `subagent_update` 为**子会话元事件**，不是对话消息（对齐 §2.7.1 `session_info_update` 口径）：

**Payload 示例：** `{ "sessionUpdate": "subagent_update", "sessionId": "sub-1", "title": "子会话", "state": { "state": "running" }, "capabilities": { "cancel": true }, "_meta": { "toolCallId": "tc-1" } }`

其中 `update.sessionId` 为子会话 id；`acp:message.scopeSessionId` 为父会话作用域（主会话 / 父级子会话）。

**服务端行为（controller-api）：**

1. 不落 `AcpMessage`、不进 SSE `message` 流，upsert `subagentnodes` 快照并发布 `session:subagent`。
2. patch 语义：缺省 = 不变、`null` = 清除、具体值 = 替换；`title` ≤ 200、`description` ≤ 2000、`cwd` ≤ 1024（超长截断 + debug 日志）。
3. `state` 变更追加 `history`（滚动保留最近 50 条）并刷新 `stateChangedAt`；`state=idle` 写 `endedAt` + `stopReason`；同态重复快照幂等忽略；后续 `state=running` 复活（清 `endedAt`/`stopReason`）。
4. `_meta` 仅约定键 `toolCallId` 可读，不整体落库/透出。
5. 父节点 = `scopeSessionId` 对应节点；scope 为主会话或未知 → 挂根（未知父 + warn）。
6. 单会话节点上限 500：超限拒绝创建新节点（warn），既有节点更新不受限。
7. 乱序兜底：子会话 scope 消息先于 announce 到达时创建占位节点（`state`/`title` 空，`startedAt` = 首见时刻），announce 补全字段且不回写 `startedAt`。

**与 `session/set_title` 的双向同步与防环：**

- 平台 `updateSessionTitle` 写库即时生效 → 能力声明 `session.set_title` 时 best-effort 下发 `acp:set-title` → Agent 回执 `{ title }` 为**存储值**（可 trim/截断）。
- controller-api 仅在「回执归一化值 ≠ 当前 `Session.title`」时写库并经 `session:status.title` 收敛（SSE `title:changed`）；同值回执幂等零副作用，因此与 `session_info_update` 链路不会互触循环。
- 失败/超时不回滚平台改名，只 `warn` + `err` 记录（唯一告警面）。

### 2.8 `acp:stop`（Server → Controller）

请求停止 ACP Session。与 `acp:cancel` 不同，此操作结束整个 session。**与 `acp:suspend` 严格区分**：`acp:stop` 会调用 `session/close`、发送 `acp:stopped` 并由服务端收敛 `ended`；`acp:suspend` 仅用于轨道 A 接管准备，不结束会话、不发送 `acp:stopped`、不更新 `Session.status`、不吊销 MCP endpoint（见 §2.48.1）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `ackRequired` | `boolean` | 否 | 是否需要 ack 回执（默认 false）；`true` 时 Controller 处理完必须回复 `acp:stopped` |

**客户端行为：**

1. 调用 SDK `connection.cancel()` — 取消当前生成（如有）
2. 调用 SDK `connection.closeSession()` — ACP 协议关闭 session
3. 发送 SIGTERM 到 OpenCode 进程
4. 等待进程退出（最多 5s）
5. 如果未退出，发送 SIGKILL
6. 清理资源
7. 回复 `acp:stopped`（`ackRequired: true` 时必须回复；bridge 未命中时查注册表按 PID 强杀并回复 `acp:stopped { killed: true }`）

### 2.9 `acp:stopped`（Controller → Server）

通知 ACP Session 已停止。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `reason` | `string` | 是 | 停止原因（`user_close`/`agent_exit`/`error`） |
| `exitCode` | `number` | 否 | 进程退出码（agent_exit/error 时返回） |
| `killed` | `boolean` | 否 | 是否通过注册表 PID 强杀（bridge 未命中时的兜底路径） |

**服务端行为：**

1. 更新 Session status = ended
2. 通过 Redis Pub/Sub 通知 agent-api
3. 清理 WebSocket 映射

> `acp:suspend` 成功/失败均**不发送** `acp:stopped`、不触发上述 `ended` 收敛；挂起后会话仍保持 `idling` 且保留 `externalSessionId`/MCP endpoint/可恢复会话状态（见 §2.48.1）。

### 2.10 `acp:cancel`（Server → Controller）

请求取消当前生成。与 `acp:stop` 不同，此操作仅取消正在进行的 prompt，**不结束 session**。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |

**客户端行为：**

1. 调用 SDK `connection.cancel()` — 发送 `session/cancel` 通知
2. 拒绝当前正在进行的 `prompt()` promise
3. 保持 SIGTERM/SIGKILL，不关闭 session
4. **不回复任何事件**（cancel 是单向通知）

**服务端行为：**

1. 不修改 session 状态
2. 不清理 WebSocket 映射

### 2.11 `acp:resume`（Server → Controller）

请求恢复已有 ACP Session。用于断线重连后重新建立与已有 ACP session 的通信。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配结果 |
| `sessionId` | `string` | 是 | Session ID（服务端分配） |
| `externalSessionId` | `string` | 是 | ACP 返回的原始 Session ID |
| `controllerId` | `string` | 是 | 控制器 ID |
| `userId` | `string` | 是 | 用户 ID |
| `cwd` | `string` | 是 | 工作目录（绝对路径） |
| `mcpEndpoint` | `McpEndpoint` | 否 | MCP 转发端点信息（仅用户勾选装配 MCP 时携带；仅含 `token`/`serverNames`，无 `url`） |
| `additionalDirectories` | `string[]` | 否 | 附加工作目录（绝对路径） |
| `modeId` | `string` | 否 | 初始工作模式 ID（工作流节点配置；不提供则使用 harness 默认） |
| `modelId` | `string` | 否 | 初始模型 ID（工作流节点配置；不提供则使用 harness 默认） |
| `providersSync` | `ProvidersSyncPayload` | 否 | 平台模型网关 Provider 注入载荷（结构同 §2.4） |
| `resourceScopeId` | `string` | 否 | 资源进程域 ID（双重门控：仅 `ResourceScope.status === 'ACTIVE'` 且 `session.controllerId === scope.controllerId` 时下发；旧控制器忽略） |
| `context` | `{ botContext?: string }` | 否 | 可选 Bot 上下文（Issue #889）；与 `acp:start.context.botContext` 同语义，按 `system_prompt` / `first_message` / `failed` 注入 |

**客户端行为：**

1. 拉起 `opencode acp` 进程（如尚未运行）
2. 建立单流双栈 stdio JSON-RPC 通信并完成 `initialize` 协议协商（默认 `protocolVersion: 2`，支持 `ACP_MAX_PROTOCOL_VERSION=1` 降级）— 不声明 `fs`/`terminal` 能力
3. 按协商版本恢复会话：
   - **v1**：调用 `connection.resumeSession({ sessionId: externalSessionId })`，不支持 `session.resume` 时 fallback 到 `newSession`
   - **v2**：调用 `session/resume` 并通过 `replayFrom` 控制增量/跳过全量历史回放（`AcpSessionBridge.resume()` 避免重复回放全量历史消息），等待 `replay_complete` 边界及当前 `state_update` 后完成恢复
4. 若 payload 携带 `modeId`/`modelId`，在回复结果前应用初始工作模式/模型并完成回读确认（语义同 `acp:start` §2.4「初始模式/模型应用确认」：必须在 `acp:initialized`/`acp:resume:result` 之前完成应用，保证首条 prompt 以配置值执行；确认收敛后发送 `acp:initial-config:result`，见 §2.39）
5. 回复 `acp:resume:result`

### 2.12 `acp:resume:result`（Controller → Server）

返回 ACP Session 恢复结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `sessionId` | `string` | 是 | Session ID |
| `success` | `boolean` | 是 | 是否成功 |
| `error` | `string` | 否 | 失败原因（`session.resume` 不支持时 fallback 到 `newSession`） |
| `modes` | `AgentMode[]` | 否 | Agent 支持的可用工作模式列表 |
| `currentModeId` | `string` | 否 | 当前使用的工作模式 ID |
| `currentModel` | `AgentModelInfo` | 否 | 当前使用的 LLM 模型信息 |
| `availableModels` | `AgentModel[]` | 否 | Agent 支持的可用 LLM 模型列表 |
| `currentModelId` | `string` | 否 | 当前使用的 LLM 模型 ID |
| `capabilities` | `AgentCapabilitySnapshot` | 否 | 能力快照（结构同 §2.5；缺省 = 旧 controller，不覆盖已落库快照） |
| `providersInjected` | `boolean` | 否 | 是否经 `providers/*` 注入成功（缺省 = 未注入） |
| `providerAccessMode` | `"protocol" \| "file-sync" \| "fallback"` | 否 | 会话模型接入方式终值 |

**服务端行为：**

1. 成功时：
   - 注册 session mapping
   - 缓存 `modes`、`currentModeId`、`currentModel` 到 Redis
   - 更新 status = idling
   - 发布 `session:status`（含 `idling` + 模式信息）
2. 失败时：更新 status = ended，发布 `session:status`（含 `ended` + `error`）

### 2.12.1 `mcp:request`（Controller → Server）

转发 Agent 侧 MCP 调用请求到 controller-api，由其桥接至 agent-api 分发（MCP 传递重构一期：公网入口下线，MCP 访问改由 controller 本机回环端点经主 WebSocket 代理）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID（controller 侧 `mcpreq_*` 前缀，用于匹配响应） |
| `sessionId` | `string` | 是 | Session ID |
| `serverName` | `string` | 是 | MCP Server 名称 |
| `token` | `string` | 是 | Bearer Token（会话级 JWT） |
| `body` | `object` | 是 | JSON-RPC 请求体（`jsonrpc`/`method`/`id`/`params`） |

**约束：**

- sessionId 归属校验：若该 sessionId 不属于当前 Controller，直接回 404，不转发。
- 单次请求 60s 超时：无响应回 504。
- **按 serverName 放宽超时**：平台内建长时工具服务 `agent-session-preview-tools`（会话 Review）的请求超时时限在 controller-api 与 Controller 双侧按 serverName 放宽至 30 分钟（`MCP_REVIEW_TIMEOUT_MS` 可调），其余 server 保持 60s；旧版本 Controller 不放宽（60s 后 504，优雅降级）。
- Controller 断线：全部 pending 立即 503 快速失败，不挂起。
- Socket.IO 单帧体积上限：controller-api `maxHttpBufferSize` 调为 16MB，超限回 502。

**serverName 路由口径（MCP+Valut 功能迭代，agent-api `mcp-dispatch.dispatch()` 内部分流）：**

- `serverName` 先匹配会话端点 `mcp_session_endpoints.customMcpServers` 快照（`payload.serverNames`
  作用域校验通过后、既有 `mcpservers` 查询之前；custom 优先于同名个人 MCP）；
- 命中 → agent-api `custom-mcp-forwarder` 服务端直连真实 endpoint（注入 customHeaders 与
  bearer 凭据，均不出服务端）；自定义 MCP 已删除 → `410`（全端点同时失效，按 id 每次请求实时校验）；
- 未命中 → 既有 `mcpservers` 转发路径（platform / registered_proxy），行为零变化；
- 自定义 MCP 不经 `mcp:forward:*` Redis 频道（该频道仅 registered_proxy），见
  [mcp-forward-redis.md](./mcp-forward-redis.md)。

**平台内置 MCP 服务路由表（`transport=platform`，agent-api 本地 handler 直发）：**

| serverName | 装配范围 | 工具 | 路由与服务端语义 |
|------------|----------|------|------------------|
| `agent-workflow-tools` | 工作流节点会话 | 节点推进/产物/PR 联动等 14 个工具 | `payload.workflow` 节点作用域；本地 handler 直发 |
| `agent-workflow-admin-tools` | 工作流会话 | 管理类工具 | 仅需 `userId/sessionId`；本地 handler 直发 |
| `agent-cloud-host-tools` | 云会话 | `workload_list`/`workload_install` | 本地 handler 直发；复用 agent-api `cloudHostWorkloadService.list` / `createInstallOperation`，自动继承 `requireCloudHost` 与工作负载可见性过滤（不单独实现）；不可见负载统一 `Workload not found` |
| `agent-session-preview-tools` | 全部会话（恒装配） | `review` | 长时等待（30min 超时按 serverName 放宽） |
| `agent-valut-tools` | 全部会话（恒装配） | `valut_list` | **名单工具**：返回当前会话工作区 manual 密钥名称；**不提供任何获取密钥值的工具**（取值诉求一律 `METHOD_NOT_FOUND`） |
| `agent-custom-tools` | 全部会话（恒装配） | 动态目录（`tools/list` 实时枚举） | **动态目录**：`tools/list` 按会话工作区实时查询 `customtools`（无快照/缓存）；`tools/call` 参数齐全校验后 prompt 渲染返回 / http 服务端执行 |
| `agent-knowledge-base-tools` | 全部会话（恒装配） | `knowledge_base_create` / `knowledge_base_list` / `knowledge_base_document_list` / `knowledge_base_document_get` / `knowledge_base_document_update` / `knowledge_base_document_delete` | 本地 handler 直发；可见范围按「会话工作区 ∪ 本租户全局工作区」× 四档权限矩阵（与界面同口径）；`knowledge_base_create` 仅在会话创建人为租户管理员时出现在 tools/list；`knowledge_base_document_update` 可选参数 `newPath`（源文档存在时先移动再更新，口径同 `updateKnowledgeBaseDocument`；源文档不存在走创建分支时提供 `newPath` → `isError` 拒绝，文案 `knowledge base document not found`） |
| `agent-gateway-tools` | 全部会话（恒装配） | `gateway_list` / `gateway_create_endpoint` / `gateway_delete_endpoint` | 本地 handler 直发；操作对象为**会话所在控制器**（`caller.sessionId → Session.controllerId`，不接受外部 controllerId）；创建返回 `{name, port, status, endpoint, basePath}`，endpoint 由服务端单一来源派生（与 GraphQL `Gateway.endpoint` 同源）；含暴露指引资源（resources 通道，URI `zag://agent-gateway-tools/prompt/gateway-exposure-guidance`） |

- 平台服务均由 `sessionService.create` 公共路径**恒装配并去重**，用户不可选（默认 MCP 候选与
  `setControllerDefaultMcp` 校验的排除口径为 `$nin`，选平台服务报 `MCP_SERVER_NOT_SELECTABLE`）；
- 平台服务**不经 Redis、不经 `mcp:forward:*`**，`mcp-dispatch` 在
  `runWithWorkspace(buildSessionWorkspaceContext(...))` 内按 serverName 直发本地 handler；
  JSON-RPC 通知（无 `id`）形态立即 `202` fire-and-forget；
- `agent-valut-tools` / `agent-custom-tools` 的返回值**不含 Valut 明文**（`valut_list` 仅名称、
  不含 id/值/refs；custom-tools 的 prompt 渲染结果是唯一合法出口）。
- **Review 生命周期（Issue #764）**：`review` 工具的有效文件集合为空时返回 `INVALID_PARAMS`（不建单）；
  同步等待中的评审在收到 `notifications/cancelled`（`params.requestId` = 原 `tools/call.id`）时按请求号关联收敛为
  `CANCELLED(generation_cancelled)`，原调用返回 `{cancelled:true, reason:"generation_cancelled"}`；超时与会话结束分别收敛为
  `timeout` / `session_closed`。重启后遗留的过期 `PENDING` 由 agent-api 后台扫描 CAS 兜底收敛为 `timeout`，不依赖进程内定时器。

### 2.12.2 `mcp:response`（Server → Controller）

返回 MCP 调用结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `status` | `number` | 是 | HTTP 状态码（取值 `200`/`401`/`404`/`410`/`502`/`503`/`504`；`410` = 自定义 MCP 已删除，全端点同时失效） |
| `body` | `object` | 是 | JSON-RPC 响应体 |

**客户端行为：**

1. 按 `requestId` 匹配 pending 请求并 resolve 回环端点的 HTTP 响应
2. 未知 `requestId` 的 `mcp:response` 忽略不抛错

### 2.13 `acp:list-sessions`（Server → Controller）

请求获取指定工作目录下的历史会话列表。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配结果 |
| `serverType` | `string` | 是 | Agent 类型（如 `opencode`） |
| `cwd` | `string` | 是 | 工作目录绝对路径 |
| `cursor` | `string \| null` | 否 | 分页游标（透传 ACP `session/list` 的 cursor） |

**客户端行为：**

1. 实例化临时 `AcpSyncBridge`，以 `cwd` 为参数
2. 连接 ACP Server（spawn `opencode acp`）
3. 调用 `connection.initialize()`
4. 调用 `connection.listSessions({ cwd, cursor? })`
5. 返回会话列表 → 关闭 ACP 连接
6. 回复 `acp:list-sessions:result`

### 2.14 `acp:list-sessions:result`（Controller → Server）

返回历史会话列表。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `sessions` | `SessionInfo[]` | 否 | 会话列表（成功时） |
| `nextCursor` | `string \| null` | 否 | 下一页游标（ACP 返回时透传） |
| `error` | `string` | 否 | 失败原因 |

> 取舍说明：Server 端已消费 `nextCursor`：GraphQL `listHistorySessions(cursor)` 续拉分页，`nextCursor` 为空即末页。

**SessionInfo 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `sessionId` | `string` | ACP 侧唯一标识 |
| `title` | `string \| null` | 会话标题 |
| `cwd` | `string` | 工作目录 |
| `updatedAt` | `string \| null` | ISO 8601 最后活动时间 |

### 2.15 `acp:load-session`（Server → Controller）

请求加载指定历史会话的全量消息。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID |
| `sessionId` | `string` | 是 | ACP 侧 session ID |
| `cwd` | `string` | 是 | 工作目录 |
| `platformSessionId` | `string` | 否 | 平台侧会话 ID（历史导入时预生成）；提供时回放终端事件落该会话的 `sessionterminals` |

**客户端行为（`AcpSyncBridge` 双栈历史回放）：**

1. 实例化临时 `AcpSyncBridge`，以 `cwd` 为参数
2. 连接 ACP Server（spawn `opencode acp`）并完成 `initialize` 协议协商（v1/v2 双栈）
3. 按协商版本拉取历史消息：
   - **v1**：调用 `connection.loadSession({ cwd, sessionId, mcpServers: [] })`，通过 `session/update` 流式收集全量历史消息，RPC 返回即结束收集
   - **v2**：调用 `session/resume`（携带 `replayFrom` 从头回放），以 `session/update` 中的 `replay_complete` 通知作为历史回放结束边界（附超时与子进程退出守卫，防止 `replay_complete` 缺失导致挂起）
4. 关闭 ACP 连接并回复 `acp:load-session:result`（含收集到的历史消息）
5. 回放中的终端事件先通过 `acp:load-session:terminal-update`（全量 patch）与 `acp:load-session:terminal-output`（base64 chunk）上报；提供 `platformSessionId` 时 controller-api 在 `acp:load-session:complete` 后落 `SessionTerminal`，`terminal_output_chunk` 合并进 output 快照（不逐块落库、不写 `acpmessages`）。

### 2.16 `acp:load-session:result`（Controller → Server）

返回历史会话全量消息。

### 2.17 `acp:set-mode`（Server → Controller）

请求切换 Agent 工作模式。仅在 session 处于 idling 状态时发送。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `modeId` | `string` | 是 | 目标模式 ID（如 `code`、`architect`、`ask`、`debug`） |

**客户端行为：**

1. 查找对应 session 的 AcpSessionBridge
2. 调用 ACP `session/set_mode` JSON-RPC 方法
3. 切换结果通过 `session/update`（`current_mode_update`）异步通知
4. 不主动回复事件

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `sessionId` | `string` | 是 | ACP 侧 session ID |
| `title` | `string \| null` | 否 | 会话标题 |
| `messages` | `HistoryMessage[]` | 否 | 历史消息列表（成功时） |
| `error` | `string` | 否 | 失败原因 |

**HistoryMessage 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `direction` | `"input" \| "output"` | 消息方向 |
| `type` | `string` | 消息类型（同 AcpMessage.type） |
| `content` | `string` | JSON 序列化的消息内容 |

### 2.18 `acp:set-model`

请求切换 LLM 模型。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `modelId` | `string` | 是 | 模型配置 ID |

**客户端行为：**

1. 查找 `sessionId` 对应的 ACP Session Bridge
2. 调用 `bridge.setModel(modelId)`
3. 不等待结果（切换结果通过 `session/update` 的 `current_model_update` 通知）

### 2.19 `acp:permission`（Controller → Server）

当Agent发送`session/request_permission`时，Controller将权限请求转发给Server。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求ID，用于匹配响应 |
| `sessionId` | `string` | 是 | 当前Session ID |
| `toolCall` | `object` | 是 | 工具调用信息（ACP `ToolCall` 对象透传） |
| `toolCall.toolCallId` | `string` | 是 | 工具调用ID |
| `toolCall.title` | `string` | 否 | 工具调用标题（人类可读，如 `Bash: npm test`） |
| `toolCall.kind` | `string` | 否 | 工具类型（`read`/`edit`/`delete`/`move`/`search`/`execute`/`think`/`fetch`/`switch_mode`/`other`） |
| `toolCall.rawInput` | `object` | 否 | 工具原始输入参数（如命令行、文件路径等） |
| `toolCall.locations` | `object[]` | 否 | 涉及的文件位置（`[{ path, line? }]`） |
| `options` | `PermissionOption[]` | 是 | 可选审批选项 |
| `scopeSessionId` | `string` | 否 | 请求级子会话作用域（= ACP 请求 `sessionId`；子会话审批时携带，用于交互归属） |

**PermissionOption 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `optionId` | `string` | 选项ID |
| `name` | `string` | 显示名称 |
| `kind` | `PermissionOptionKind` | 选项类型 |

**PermissionOptionKind 枚举：**

| 值 | 说明 |
|------|------|
| `allow_once` | 允许一次 |
| `allow_always` | 始终允许 |
| `reject_once` | 拒绝一次 |
| `reject_always` | 始终拒绝 |

**客户端行为：**

1. AcpSessionBridge暂停等待用户响应（Promise）
2. 通过Socket.IO发送权限请求到Server
3. 等待`acp:permission:response`响应
4. 超时（权限审批 905 秒 = controller-api 权威 900 秒 + 5 秒余量）自动返回`cancelled`

### 2.20 `acp:permission:response`（Server → Controller）

Server将用户审批结果返回给Controller。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求ID |
| `outcome` | `RequestPermissionOutcome` | 是 | 审批结果 |

**RequestPermissionOutcome 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `outcome` | `'selected' \| 'cancelled'` | 结果类型 |
| `optionId` | `string?` | 选择的选项ID（outcome=selected时） |

**客户端行为：**

1. 查找对应的pending permission Promise
2. resolve Promise，返回结果给Agent
3. Agent继续执行或取消

### 2.21 `acp:set-config-option`（Server → Controller）

请求设置会话配置项。Agent 提供 `configOptions` 时用于模式/模型/推理档位/开关等所有配置项。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 否 | 请求 ID（当前 Server 端未发送，保留用于匹配响应） |
| `sessionId` | `string` | 是 | Session ID |
| `configId` | `string` | 是 | 配置项 ID |
| `value` | `string \| boolean` | 是 | 配置值。agent-api 已按 `configOption.type` 转换：boolean 配置项发布尔，其余类型发字符串（兼容旧 agent-api 的字符串形态，bridge 按本地快照二次归一） |

**客户端行为：**

1. 查找对应 session 的 AcpSessionBridge
2. 调用 ACP `session/set_config_option` JSON-RPC 方法
3. 以响应中的全量快照更新内部 `configOptions`，回复 `acp:config-options`（全量配置项快照，唯一事实源，与 `config_option_update` 通知路径同源）
4. 同时回复 `acp:set-config-option:result` 回执（见 §2.21.1）；bridge 不存在时直接回复 `success: false`

### 2.21.1 `acp:set-config-option:result`（Controller → Server）

设置配置项的成功/失败回执。新值以 `acp:config-options` 快照为准，本事件仅表示调用结果。

**服务端（controller-api）消费口径：**

- 成功：清除 pending 等待（配置项快照已由 `acp:config-options` 链路落库并推送，不重复写）
- 失败：清除 pending，`session:status` 载荷附加 `configOptionError: { configId, error }` → agent-api SSE `session_error`（含 configId 与文案）；前端提示并把配置项展示修正为真实值（回读快照）
- 超时：下发后登记 pending + 超时计时器，超时未回执按失败处理（旧版 agent-gear 不回传时防悬挂）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `success` | `boolean` | 是 | 是否成功 |
| `configId` | `string` | 是 | 配置项 ID |
| `error` | `string` | 否 | 失败原因 |

### 2.22 `acp:config-options`（Controller → Server）

上报会话配置项全量快照。在会话初始化（`acp:start:result`/`acp:resume:result`）与配置变更（`set_config_option` 响应、`config_option_update` 通知）后推送。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `configOptions` | `SessionConfigOption[]` | 是 | 配置项全量快照 |

### 2.23 `acp:delete-history-session`（Server → Controller）

请求删除 Agent 侧历史会话（Agent 声明 `session.delete` capability 时）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `sessionId` | `string` | 是 | Session ID（服务端） |
| `externalSessionId` | `string` | 是 | ACP 侧 session ID |
| `cwd` | `string` | 是 | 工作目录（绝对路径） |
| `serverType` | `string` | 否 | Agent 类型（缺省 `opencode`） |

**客户端行为：**

1. 实例化临时 `AcpSyncBridge` 并连接 ACP Server
2. 检查 `session.delete` capability，不支持时直接回复 `supported: false`
3. 调用 SDK `connection.deleteSession({ sessionId: externalSessionId })`
4. 回复 `acp:delete-history-session:result`

### 2.24 `acp:delete-history-session:result`（Controller → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `sessionId` | `string` | 是 | Session ID（服务端） |
| `supported` | `boolean` | 否 | Agent 是否支持删除会话（`false` 表示 Agent 无 `session.delete` capability） |
| `error` | `string` | 否 | 失败原因 |

### 2.25 `acp:auth:required`（Controller → Server）

Agent 在 `initialize` 响应中返回非空 `authMethods` 时上报，表示该 Agent 要求认证。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `authMethods` | `AuthMethodInfo[]` | 是 | 支持的认证方式列表 |

### 2.26 `acp:authenticate`（Server → Controller）

请求执行 Agent 认证。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `sessionId` | `string` | 是 | Session ID |
| `methodId` | `string` | 是 | 认证方式 ID |
| `input` | `object` | 否 | 认证输入（如环境变量名/值） |

**客户端行为：**

1. 调用 SDK `connection.authenticate({ methodId, input })`
2. 回复 `acp:authenticate:result`
3. 凭据仅内存透传，不落库、不进日志

### 2.27 `acp:authenticate:result`（Controller → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `sessionId` | `string` | 是 | Session ID |
| `error` | `string` | 否 | 失败原因 |

### 2.28 `acp:logout`（Server → Controller）

请求登出 Agent 认证。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `sessionId` | `string` | 是 | Session ID |

**客户端行为：**

1. 调用 SDK `connection.logout({})`
2. 回复 `acp:logout:result`

### 2.29 `acp:logout:result`（Controller → Server）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `sessionId` | `string` | 是 | Session ID |
| `error` | `string` | 否 | 失败原因 |

### 2.30 `acp:protocol-version-mismatch`（Controller → Server）

Agent 在 `initialize` 响应中返回的协议版本不被双栈适配器支持时上报（**v1 与 v2 均为兼容版本，不触发本事件**；仅当返回非 `1`/`2` 等不支持版本时触发）。**不断连**，由上层提示用户。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `expectedVersion` | `number` | 是 | 客户端协商上限版本（默认 `2`；配置 `ACP_MAX_PROTOCOL_VERSION=1` 时为 `1`） |
| `agentVersion` | `number` | 是 | Agent 返回的协议版本 |

### 2.31 `acp:elicitation`（Controller → Server）

当 Agent 发送 `elicitation/create`（ACP Elicitation，UNSTABLE）时，Controller 将请求转发给 Server。Elicitation 用于 Agent 向用户请求结构化输入，支持两种模式：

- **form**：表单模式，按 `requestedSchema`（受限 JSON Schema，仅原始类型与枚举）收集非敏感数据
- **url**：URL 模式，引导用户打开外部链接完成敏感/外部交互（如 OAuth）

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求ID（Controller 生成，`elic_` 前缀），用于匹配响应 |
| `sessionId` | `string` | 是 | 当前Session ID |
| `mode` | `'form' \| 'url'` | 是 | Elicitation 模式 |
| `message` | `string` | 是 | 向用户展示的请求说明 |
| `toolCallId` | `string` | 否 | 关联的工具调用ID（session 范围内可关联 tool call） |
| `requestedSchema` | `object` | form 必填 | 表单 Schema：`{ type: 'object', properties: {...}, required?: string[], title?, description? }` |
| `elicitationId` | `string` | url 必填 | Agent 侧 Elicitation ID（URL 模式，用于匹配完成通知） |
| `url` | `string` | url 必填 | 引导用户打开的 URL |
| `scopeSessionId` | `string` | 否 | 请求级子会话作用域（= 请求 `sessionId`；子会话问询时携带，用于交互归属） |

> 多选字段（`type: 'array'` + `items.anyOf`）的响应值形态见 §2.32（客户端以逗号拼接字符串回传）。

**客户端行为：**

1. AcpSessionBridge 暂停等待用户响应（Promise）
2. 通过 Socket.IO 发送 Elicitation 请求到 Server
3. 等待 `acp:elicitation:response` 响应
4. 超时（提问 1805 秒 = controller-api 权威 1800 秒 + 5 秒余量）自动返回 `{ action: 'cancel' }`

### 2.32 `acp:elicitation:response`（Server → Controller）

Server 将用户的 Elicitation 响应返回给 Controller。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求ID |
| `action` | `'accept' \| 'decline' \| 'cancel'` | 是 | 用户动作：提交 / 明确拒绝 / 取消 |
| `content` | `object` | 否 | 表单数据（`action=accept` 且 form 模式时），键值符合 `requestedSchema` |

> `type: 'array'` 且 `items.anyOf` 的字段（ACP question 工具多选题）由客户端将所选值以逗号拼接为字符串回传（如 `"A,B"`，顺序同勾选顺序）；其余 array 字段（`items.enum` / `items.oneOf`）仍按数组回传。

**客户端行为：**

1. 查找对应的 pending elicitation Promise
2. resolve Promise，按 ACP `CreateElicitationResponse` 返回给 Agent
3. Agent 根据 `action` 继续执行、回退或取消

### 2.33 `acp:elicitation:complete`（Controller → Server）

当 Agent 发送 `elicitation/complete` 通知（URL 模式外部交互完成后）时，Controller 透传给 Server，用于关闭/更新用户侧的 Elicitation 待办。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | 当前Session ID |
| `elicitationId` | `string` | 是 | Agent 侧 Elicitation ID（与 `acp:elicitation` 中的 `elicitationId` 对应） |

**客户端行为：** 无需响应，收到后忽略未知或已完成的 `elicitationId`。
controller 侧对匹配的 pending 问询就地收敛（`clearTimeout` + 回 Agent `cancel`），并补发
`acp:elicitation:resolved{reason:'cancelled', detail:'agent completed elicitation'}`，
避免待办悬挂到 1805s 被误标 `expired`。

`cancelled` 的产生条件（全部在 controller 侧）：
1. Agent 自发 `elicitation/complete`（**用户主动取消不走本事件**：走 `acp:elicitation:response`，由服务端直接写终态，避免重复收敛）；
2. `stop()`（会话关闭）、`handleError()`（初始化失败）、`spawner.closed`（进程退出）；
3. socket `disconnect`（`settlePendingOnDisconnect`）与 `acp:reconcile` 对账杀会话（走 `stop()`）。

以上路径均 `clearTimeout` + resolve(cancel) + delete pending，并在会话仍连接时发 `resolved{cancelled}`；
因此**任何会话关闭/进程退出/断线/对账之后都不应再出现 1805s 迟到的 `resolved{timeout}`**。

### 2.34 `acp:elicitation:resolved`（Controller → Server）

Agent 侧问询在到达用户之前已结束（模式不支持 / 超时 / 被 Agent 取消）。
仅用于可观测与待办状态收敛；用户已响应的情况走 `acp:elicitation:response`。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 否 | 平台侧请求 ID。新 controller 在所有路径（含 `unsupported_mode`）都会携带；仅旧版本可能缺省，服务端按 `sessionId` 会话级兜底收敛 |
| `sessionId` | `string` | 是 | 会话 ID |
| `reason` | `"unsupported_mode" \| "timeout" \| "cancelled"` | 是 | 结束原因。controller-api 运行时校验，契约外取值丢弃并告警 |
| `detail` | `string` | 否 | 可读原因（如未知模式名，或超时 `controller-api timeout (1800s)` / 桥兜底 `bridge timeout (1805s)`）。bridge 侧截断 100 字符、controller-api/Redis 侧截断 200 字符 |

**服务端行为：**

1. 发布 Redis `elicitation:resolved`（附 `userId`/`controllerId`）。
2. agent-api 写入待办终态时强制两个不变量：
   - **租户隔离**：`filter.userId` 必须与会话归属一致；事件缺 `userId` 时拒绝写入并告警（防止持有他人 `requestId` 越权改写）。
   - **终态单调**：`filter.resolution = null`，只允许「待处理 → 终态」；迟到的 `timeout` 不得覆盖 `accepted` / `declined` / `cancelled`。
3. `reason` 映射：`unsupported_mode → failed`、`timeout → expired`、`cancelled → cancelled`；契约外取值收敛为 `failed` 并告警。
4. `requestId` 缺省且 `sessionId` 存在时，按 `sessionId + userId + resolution:null` 兜底收敛。

### 2.34.1 `permission:resolved`（Controller → Redis）

权限请求在到达用户前已结束（超时未作答 / 控制器断连清理）时发布，供 agent-api 收敛会话交互卡片。
仅用于状态收敛；用户已响应的情况走 `acp:permission:response`（由服务端 CAS 直接写终态）。

**Payload（Redis 频道 `permission:resolved`，与 `elicitation:resolved` 同构）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 否 | 平台侧请求 ID。缺省时 agent-api 按 `sessionId` 会话级兜底收敛 |
| `sessionId` | `string` | 是 | 会话 ID |
| `reason` | `"timeout" \| "cancelled"` | 是 | 结束原因（reason 子集：超时 / 断连清理） |
| `detail` | `string` | 否 | 可读原因（`controller-api timeout (900s)` / `socket disconnected`） |
| `controllerId` | `string` | 是 | 控制器 ID |
| `userId` | `string` | 是 | 会话归属用户（租户隔离维度；缺失时 agent-api 拒绝写入并告警） |
| `_meta` | `object` | 否 | 链路传播保留位（见 §7） |

**触发点：**

1. `PermissionManager.handleTimeout`：15 分钟未响应 → 回 Agent `cancelled` + 发布 `permission:resolved{reason:'timeout'}`。
2. `PermissionManager.clearForSocket`：控制器断连 → 清理该 socket 全部 pending + 逐条发布
   `permission:resolved{reason:'cancelled', detail:'socket disconnected'}`（Agent 侧 Promise 不再可能收到回答）。

**agent-api 行为：** `reason: timeout → EXPIRED`、`cancelled → CANCELLED`；契约外 reason 收敛为 `FAILED` 并告警；
单调收敛（仅 `PENDING → 终态`），同时将对应 TodoItem 标记已读，并推送用户级 SSE `session_interaction` 终态事件。

**作答时限拆分口径：** 提问（Elicitation）用户可作答时限为 **30 分钟**（controller-api `ElicitationManager.TIMEOUT_MS` = 1_800_000ms）、
权限审批（Permission）为 **15 分钟**（controller-api `PermissionManager.TIMEOUT_MS` = 900_000ms）；
`sessioninteractions.expiresAt` 按 kind 写入（提问 = 事件到达 agent-api 时刻 + 30 分钟、权限审批 = + 15 分钟），卡片倒计时以该字段为唯一依据；
TodoItem 的 5 分钟 `expiresAt` 仅为通知保留窗口（TTL 清理），不再作为作答有效性依据——**通知先于作答窗口过期属预期，不影响作答有效性**。

### 2.35 `harness:login:required`（Controller → Server）

> **版本分界（agent-gear ≥ 2.26.0，Issue #633）**：以下 2.35–2.37 描述**两条链路**——
> ① **旧自动闸门链路（agent-gear < 2.26.0）**：使用动作前自动拉起 `kimi login`，`trigger` 为 probe-options / acp:start / acp:resume，
> 登录态以进程内 TTL（5 分钟）缓存，失败时原使用动作以 `Kimi Code 未登录` 失败结算；
> ② **设置项主动链路（agent-gear ≥ 2.26.0）**：使用动作**不再自动登录**（只做登录态探测 + 日志提示），
> 登录由 §2.38.1 `harness:login:start` 触发，`trigger` 为 `settings`；无进程内 TTL，
> 登录态 = `~/.kimi-code/credentials/*.json` 存在性（只 stat，不读取不解析；登出可删目录）。

Controller 在（旧链路）执行使用动作（探测/拉起/恢复）前或（新链路）收到 `harness:login:start` 时拉起
`kimi login` 设备码流程，把 stdio 原文中的登录链接与验证码上抛。服务端据此推送引导弹窗；
`trigger=settings` 时**不创建待办**（仅 SSE），其余来源创建 `harness_login_request` 待办。

**Payload（Controller 上行，字段不可信，由 controller-api 校验）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID（旧链路由 Controller 生成；设置源回带服务端 `harness:login:start` 的 requestId，single-flight 归并键，≤200） |
| `serverType` | `'kimi_code'` | 是 | 本期仅 Kimi Code |
| `trigger` | `'probe-options' \| 'acp:start' \| 'acp:resume' \| 'settings'` | 是 | 触发来源；`settings` 为设置页主动发起（≥2.26.0） |
| `url` | `string` | 是 | `kimi login` stdio 原文链接（`http(s)`，≤2048） |
| `userCode` | `string` | 是 | `kimi login` stdio 原文验证码（≤64） |
| `expiresInSeconds` | `number` | 否 | stdio 解析的有效期秒数（60~3600，缺省 1800） |
| `account` | `string` | 否 | provider 名（≤200，仅日志；前端不展示） |

**服务端行为：**

1. controller-api 用 `socket.data.controllerId` / `socket.data.userId` 注入归属（不信任上行值），
   校验通过后发布 Redis `harness:login:required`
   `{requestId, controllerId, userId, serverType, trigger, url, userCode, expiresInSeconds, receivedAt}`。
2. 非法字段直接丢弃并告警，不建待办、不冻结既有超时。
3. 同一 `controllerId` 已有进行中的 `requestId` 时，新 `required` 仅告警并忽略（single-flight 防御）。
4. agent-api 按 `trigger` 分流：
   - `probe-options` / `acp:start` / `acp:resume`（会话源）：创建 `harness_login_request` 待办（priority `immediate`，
     `requestId + userId` 幂等，**完整落库并可回放** `trigger/url/userCode/expiresAt`，供待办列表重开弹窗）；
   - `settings`（设置源，≥2.26.0）：**不创建待办**，仅推送用户级 SSE `harness_login_required`（`expiresAt` 按 `expiresInSeconds` 计算）。
   两条路径都推送/复用 `harness_login_required`。

**语义：**

- **旧链路（<2.26.0）**：登录进行中时，原有探测（30s）与 `acp:start` / `acp:resume`（30s）超时不结算，重新挂起；
  登录结束（succeeded/failed）后由真实结果事件结算，绝对上限为登录等待上限 + 60s。
  初始化脚本不做登录，凭据只在容器 `~/.kimi-code/`，平台不读写。
- **新链路（≥2.26.0）**：不存在「挂起的使用动作」——使用动作只探测并记录提示，不因未登录失败；
  设置页由 `startHarnessLogin` 发起并等待 SSE 终态，平台对凭据目录**只 stat / 可删除**（不读取不解析）。

### 2.36 `harness:login:succeeded`（Controller → Server）

`kimi login` 退出码 0（含已登录快速路径）。

> 版本分界：**<2.26.0** 时 Controller 同时写入进程内登录缓存（TTL 5 分钟），挂起的使用动作自动继续；
> **≥2.26.0** 时无进程内 TTL（登录态由凭据目录存在性判定），使用动作在入参时已结束探测，不存在自动继续的使用动作。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应 `harness:login:required` / `harness:login:start` 的请求 ID |
| `account` | `string` | 否 | provider 名（≤200，不展示） |

**服务端行为：**

1. controller-api 发布 Redis `harness:login:resolved {requestId, controllerId, userId, result:'succeeded', account}`，
   清除进行中注册表，并失效 `acp:options:<controllerId>:kimi_code` 缓存（探测失败写入的 60s 空结果缓存）；
   设置源命令按请求表归属发布（即使无 required 也发布，见 §2.38.6）。
2. agent-api 收敛待办 `resolution=accepted`、`isRead=true`（设置源无待办则跳过），并推送用户级 SSE `harness_login_resolved`。
3. 旧链路（<2.26.0）原使用动作由 Controller 自动继续，用户无需重试；新链路（≥2.26.0）由用户在设置页看到状态更新。

### 2.37 `harness:login:failed`（Controller → Server）

登录流程未成功（用户取消 / 设备码过期 / 其它错误）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应 `harness:login:required` 的请求 ID |
| `reason` | `'cancelled' \| 'timeout' \| 'error'` | 是 | 结束原因（契约外取值丢弃并告警） |
| `error` | `string` | 否 | 脱敏摘要（≤200，不含 `kimi login` 原始输出与凭证） |

**服务端行为：**

1. controller-api 发布 Redis `harness:login:resolved`，`result` 按 `reason` 映射：
   `cancelled → cancelled`、`timeout → expired`、`error → failed`；清除注册表。
2. agent-api 收敛待办（`cancelled → cancelled`、`expired → expired`、其它 `failed`），`isRead=true`（设置源无待办则跳过）。
3. **旧链路（<2.26.0）**：原使用动作失败，错误文案统一 `Kimi Code 未登录`（`acp:start:result.error` / 探测失败 error）。
   **新链路（≥2.26.0）**：使用动作从未被挂起或拦截，不产生该失败；仅 `startHarnessLogin` 的调用方按终态结果键抛
   `harness login cancelled / expired / failed`（见 §2.38.6）。

### 2.38 `harness:login:cancel`（Server → Controller）

用户关闭引导弹窗或点击「取消」时，服务端要求 Controller 终止进行中的 `kimi login`。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 要取消的登录请求 ID |

**客户端行为：**

1. `AcpAuthGate.cancel(requestId)`：`requestId` 不匹配时忽略；匹配时终止 `kimi login` 子进程并标记 `cancelled`。
2. 随后上行 `harness:login:failed {requestId, reason:'cancelled'}`：
   **旧链路（<2.26.0）** 原使用动作按失败结算（`Kimi Code 未登录`）；
   **设置源（≥2.26.0，trigger=settings）** 不存在挂起的「使用动作」，仅以 `failed(cancelled)` 收敛引导弹窗、
   写入终态结果键并释放发起方单飞行（见 §2.38.6）。

### 2.38.1 `harness:login:start`（Server → Controller）

设置页「立即登录」主动发起登录（agent-gear ≥ 2.26.0）。与 2.35 的自动使用前登录闸门解耦：
`AcpAuthGate` 不再在使用动作前自动发起登录，仅做登录态探测与温和提示。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 服务端生成的请求 ID（结果键 `harness:login:{requestId}`，≤200） |
| `serverType` | `'kimi_code'` | 是 | 本期仅 Kimi Code |

**客户端行为：**

1. 拉起 `kimi login`（stdio 无 TTY），设备码命中时上行 `harness:login:required {requestId, serverType, trigger:'settings', url, userCode, expiresInSeconds}`。
2. 结束（退出码 0 判成功）后上行 `harness:login:succeeded` / `harness:login:failed`，`requestId` 原样回带。
3. 同时进行中的登录（单飞行）由服务端 `startHarnessLogin` 拒绝（`login already in progress`），Controller 侧不额外拦截。

### 2.38.2 `harness:logout`（Server → Controller）

设置页「登出」主动登出（agent-gear ≥ 2.26.0）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 服务端生成的请求 ID（结果键 `harness:logout:{requestId}`） |
| `serverType` | `'kimi_code'` | 是 | 本期仅 Kimi Code |

**客户端行为：**

1. 优先执行 `kimi logout` 子命令；子命令不可用/失败时回退删除 `~/.kimi-code/credentials`（**只删不读**）。
2. 退出码 0（或回退删除成功）→ 清内存登录态；上行 `harness:logout:result {requestId, success:true}`。
3. 失败 → 上行 `harness:logout:result {requestId, success:false, error}`（脱敏摘要 ≤200）。

### 2.38.3 `harness:login:status`（Server → Controller）

登录态探测（设置页聚合与会话温和提示）。**只 `stat` 凭证目录，不读取不解析凭证内容**。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 服务端生成的请求 ID（结果键 `harness:login:status:{requestId}`） |
| `serverType` | `'kimi_code'` | 是 | 本期仅 Kimi Code |

**客户端行为：** 探测 `~/.kimi-code/credentials/*.json` 是否存在，上行
`harness:login:status:result {requestId, status:'logged_in'|'logged_out'}`。
**探测异常按未登录（`logged_out`）保守处理**（agent-gear `AcpAuthGate.isLoggedIn` / `detectKimiLoggedIn` 内部全 catch，不会 reject）；
`unknown` 仅为 controller-api / agent-api 对**契约外取值或链路失败**的归一值（agent-gear 侧不可达）。

### 2.38.4 `harness:logout:result`（Controller → Server）

`harness:logout` 的结果回执。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应下行 `harness:logout` 的请求 ID |
| `success` | `boolean` | 是 | 是否登出成功 |
| `error` | `string` | 否 | 脱敏摘要（≤200，不含凭证原文） |

controller-api 写结果键 `harness:logout:{requestId}`（`EX 120`）；控制器离线/查不到 socket 时不悬挂，
由 controller-api 直接写失败结果键 `{success:false, error:'controller offline'}`。

### 2.38.5 `harness:login:status:result`（Controller → Server）

`harness:login:status` 的结果回执。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应下行 `harness:login:status` 的请求 ID |
| `status` | `'logged_in' \| 'logged_out' \| 'unknown'` | 是 | 登录态（契约外取值按 `unknown` 处理） |

controller-api 写结果键 `harness:login:status:{requestId}`（`EX 120`）。

### 2.38.6 设置项主动发起的登录结果键

| 结果键 | 写入时机 | 载荷 |
|--------|----------|------|
| `harness:login:{requestId}` | 命令下发成功（ack）与终态复写同一键 | ack `{dispatched:true}`；终态 `{success:true, status:'succeeded'}` / `{success:false, status:'failed'\|'cancelled'\|'expired', error?}` |
| `harness:logout:{requestId}` | 登出结果 | `{success:boolean, error?}` |
| `harness:login:status:{requestId}` | 状态探测结果 | `{success:boolean, status:'logged_in'\|'logged_out'\|'unknown', error?}` |

三者 TTL 均为 120s（对齐 `acp:authenticate:{requestId}` 先例）。

**设置源请求归属（返工修订）**：controller-api 在下发 `harness:login:start` 时按 socket 记录
`{requestId, socketId, controllerId, userId}`。因此设置源登录**即使未输出设备码**（`kimi login` 已登录快速路径，
无 `harness:login:required`）也必定发布 `harness:login:resolved`（succeeded/failed），发起方据此释放单飞行；
socket 断线时按该表发布 `resolved {result:'failed', error:'controller disconnected'}`。
`harness:login:cancel` 在无 pending 时同样按该表定向下发。
agent-api 侧以 Redis `harness:login:owner:{requestId}`（`{userId,controllerId,serverType}`，EX 1860）
承载设置源归属，`respondHarnessLogin` 对无待办的 requestId 走该键校验后发布 cancel。

### 2.39 `acp:initial-config:result`（Controller → Server）

上报初始模式/模型的应用确认结果。仅当 `acp:start`/`acp:resume` 携带了 `modeId`/`modelId` 时发送；
确认收敛（同步确认完 / 挂起补确认完 / 挂起超时）时恰好发送一次，可能迟于 `acp:start:result`/`acp:resume:result`。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `modeId` | `string` | 否 | 请求的初始模式 ID（请求过才携带） |
| `modelId` | `string` | 否 | 请求的初始模型 ID（请求过才携带） |
| `modeStatus` | `"applied" \| "failed"` | 否 | 模式确认结果（请求过才携带） |
| `modelStatus` | `"applied" \| "failed"` | 否 | 模型确认结果（请求过才携带） |
| `error` | `string` | 否 | 失败原因（脱敏摘要，≤200 字符） |

**服务端行为：**

1. controller-api 白名单校验：`sessionId` 缺失/为空、status 为契约外取值时丢弃并 `console.warn`；
   `error` 截断到 200 字符（controller payload 不可信）。
2. 任一 status 为 `failed`：写 Session 文档 `initialConfigError = { modeId?, modelId?, error, at }`，
   并随 `session:status` extra 下发 `initialConfigError`（沿用既有 statusExtra 机制透传至 SSE）。
3. 全部 `applied`：清除 Session 文档 `initialConfigError` 字段（`$unset`）。

### 2.40 `acp:session:state`（Controller → Server）

v1/v2 双栈统一的会话运行时状态通知。v2 由 Agent 的 `session/update` (`state_update`) 驱动；v1 由 `processPrompt` / 权限或问询挂起状态合成。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `state` | `"idle" \| "running" \| "requires_action"` | 是 | 当前运行时状态；`requires_action` 表示存在未决权限审批或问询等用户阻塞动作 |
| `stopReason` | `string` | 否 | `state === "idle"` 时可选携带（如 `end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`、`error` 或 `_${string}`） |
| `protocolVersion` | `1 \| 2` | 是 | 当前连接协商的 ACP 协议版本 |

**边沿触发与幂等语义：**

1. **边沿触发**：
   - `idle → running`：触发 `acp:prompt:start`，并驱动 `controller-api` 将 `Session.status` 更新为 `running`、发布 `session:status`（`requiresAction: false`）。
   - `running | requires_action → idle`：触发 `acp:prompt:complete`（携带 `stopReason`），并驱动 `controller-api` 将 `Session.status` 更新为 `idling`、发布 `session:status`（`promptCompleted: true`、`requiresAction: false`）。
   - `running → requires_action`：保持 `Session.status = running`（GraphQL `SessionStatus` 向后兼容不新增枚举值），发布 `session:status`（`requiresAction: true`、`protocolVersion`）。
2. **幂等忽略**：重复到达的同态快照（`idle → idle`、`running → running`、`requires_action → requires_action`）幂等忽略，不重复触发 `acp:prompt:start` / `acp:prompt:complete` 或写库推送。
3. **队列调度（`inputQueue`）**：仅当状态收敛回 `idle` 且非 `requires_action` 时，Controller 才从 `inputQueue` 弹出下一条待发送提示词。
4. **ACP v2 无状态跃迁宽限（Issue #946）**：v2 `session/prompt` RPC 成功返回后，若宽限窗口（默认 1.5s，可由 `ACP_V2_NO_STATE_GRACE_MS` 配置）内无任何状态跃迁，bridge 仅本地释放派发所有权并继续消费 `inputQueue`，**不合成** `acp:session:state` / `acp:prompt:*` 外部事件；已观察到 `running` 的长任务不受宽限限制，仍等待真实 `idle` 边沿或错误；事件顺序保持「先 `acp:session:state` + `acp:prompt:complete`，再派发下一条」。同态快照仍幂等忽略；`running`/`requires_action` 边沿不释放派发所有权。

### 2.41 `acp:prompt:start` 与 `acp:prompt:complete`（Controller → Server）

由 `acp:session:state` 边沿触发或 v1 同步 `session/prompt` 生命周期发出的轮次边界事件：

- **`acp:prompt:start`**：`{ sessionId }`（`idle → running` 边沿触发）。
- **`acp:prompt:complete`**：`{ sessionId, stopReason? }`（`running | requires_action → idle` 边沿触发；v1 同步 RPC 返回时亦触发）。

> `controller-api` 消费 `acp:prompt:complete`（或 `acp:session:state` 的 `→ idle` 边沿）后，在 `session:status` 中附带 `promptCompleted: true` 通知下游（工作流节点/前端）。

> **输入队列调度补充（Issue #946）**：`acp:prompt:start` / `acp:prompt:complete` 事件名与载荷字段形状不变；v2 无状态宽限本地释放派发所有权时不补发上述事件，下一次派发的 `acp:prompt:start` 仍仅由 Agent 真实上报的 `idle → running` 边沿驱动。

---

### 2.42 `acp:providers:sync` / `acp:providers:sync:result`（Server → Controller / Controller → Server）

向支持 ACP v2 `providers/*` 的 Agent 全量注入平台模型网关 Provider（会话启动/恢复注入 + 运行期配置变更推送）。
仅 `controller-api` 定向下发；载荷经 `session:command`（agent-api → controller-api）与 Socket.IO 定向传递给同一会话的 controller。

**`acp:providers:sync` Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 应答关联（per-socket requestId dispatcher，15s 超时） |
| `sessionId` | `string` | 是 | 目标会话 |
| `mode` | `"replace"` | 是 | 本期唯一取值：全量替换（缺失 Provider 走 `providers/disable`） |
| `spec` | `GatewayProviderSpec` | 是 | 注入载荷；**Token 只经此通道下发**，不进其他事件 |

**`GatewayProviderSpec`（平台 canonical 载荷，WS 下发与 stdio 注入共用）：**

```jsonc
{
  "version": 1,
  "issuedAt": "2026-12-04T06:00:00Z",
  "expiresAt": "2026-12-05T06:00:00Z",
  "gateway": { "baseUrl": "https://llm.example.com/v1", "dialect": "openai-completions" },
  "token": { "type": "api_key", "value": "zag_sk_<session-token>" },
  "entries": [
    {
      "id": "zag",
      "name": "Agent Gear",
      "api": "openai-completions",
      "url": "https://llm.example.com/v1",
      "auth": { "type": "api_key", "value": "zag_sk_<session-token>" },
      "models": [{ "id": "kimi-k2", "contextLength": 262144 }, { "id": "gpt-5.1" }],
      "enabled": true
    }
  ]
}
```

映射规则：`entries` 与平台 `ModelProvision` 同口径（`zag` 组恒首位、用户组 `id=providerId`/`name=provider.name`、仅启用模型、global 同名优先、`contextLength` 仅正整数携带）；本期各 entry 的 `api` 恒 `openai-completions`、`url` 同 `gateway.baseUrl`（模型网关 OpenAI 兼容入口），上游协议族由网关归一化。

**`acp:providers:sync:result` Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 关联同步请求 |
| `sessionId` | `string` | 是 | 目标会话 |
| `success` | `boolean` | 是 | 本次同步整体结果 |
| `injected` | `boolean` | 是 | 是否经 `providers/*` 注入成功 |
| `providerAccessMode` | `"protocol" \| "file-sync" \| "fallback"` | 是 | 会话模型接入方式终值 |
| `appliedProviderIds` | `string[]` | 否 | 实际生效的 entry id |
| `error` | `{ code: string; message: string }` | 否 | 失败时携带（message 脱敏） |

错误码：`PROVIDERS_UNSUPPORTED`（Agent 未声明/未实现）、`INJECT_TIMEOUT`（15s 无应答）、`INJECT_REJECTED`（Agent 拒绝/参数错误）、`TOKEN_MINT_FAILED`（会话级 Token 签发失败）、`AGENT_UNAVAILABLE`（ACP 进程不可用）。失败按会话级回退，不阻断会话可用性。

### 2.43 `acp:fork` / `acp:fork:result`（Server → Controller / Controller → Server）

从源 ACP 会话分叉出新会话（整会话分叉；`cursorId` 本期不发送）。仅当能力快照 `session.fork` 非 `unsupported` 时由 controller-api 下发。

**`acp:fork` Payload（与 `acp:start` 同构）：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 应答关联（per-socket requestId dispatcher，30s 超时） |
| `sessionId` | `string` | 是 | **新** Session ID（服务端分配） |
| `sourceSessionId` | `string` | 是 | 源会话平台 ID |
| `forkFromExternalSessionId` | `string` | 是 | 源 ACP Session ID（controller-api 经 Redis `session:{id}:acpSessionId` → Mongo 回落解析） |
| `serverType` | `string` | 是 | ACP Server 类型 |
| `cwd` | `string` | 是 | 工作目录 |
| `mcpEndpoint` | `McpEndpoint` | 否 | MCP 转发端点 |
| `additionalDirectories` | `string[]` | 否 | 附加工作目录 |
| `modeId` / `modelId` | `string` | 否 | 初始模式/模型 |
| `resourceScopeId` | `string` | 否 | 资源进程域 ID（双重门控：仅 ACTIVE 且 controller 匹配时下发；fork 会话不继承源会话作用域） |

**客户端行为：** 为新会话拉起专属 ACP 进程 → `initialize` → `session/fork { sessionId: forkFromExternalSessionId, cwd, mcpServers }`（替代 `session/new`）→ 以 fork 返回的 `sessionId` 作为新会话 `externalSessionId` → 回复 `acp:fork:result`（与 `acp:start:result` 同形状）。本期 fork **默认不透传** `systemPrompt`。

**`acp:fork:result` Payload：** 与 `acp:start:result` 同形状（`requestId`/`sessionId`/`success`/`externalSessionId`/`modes`/`configOptions`/`capabilities` 等）；`success=false` 时附 `error`。失败按启动失败口径：controller-api 删除新会话文档（含 `sessionplans`）并发布 `session:status removed`，无残留。

### 2.44 `acp:set-title` / `acp:set-title:result`（Server → Controller / Controller → Server）

平台改名 best-effort 回写（能力门控 `session.set_title`；不支持时 controller-api 直接短路不下发）。

**`acp:set-title` Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `title` | `string` | 是 | 平台侧新标题（trim 后 1..200） |

**`acp:set-title:result` Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `success` | `boolean` | 是 | 是否成功 |
| `title` | `string` | 否 | Agent 存储值（Agent 可归一化，可与请求值不同） |
| `error` | `string` | 否 | 失败原因 |

**客户端行为：** 从会话专属 bridge 调用 ACP `session/set_title { sessionId, title }`；回执不信任 Agent 返回值，按长度/形状归一（≤200 字符 trim）后上报。

### 2.45 Redis `session:plan` 通道（controller-api → agent-api）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `type` | `"plan:upsert" \| "plan:remove"` | 是 | 计划状态变更类型 |
| `sessionId` | `string` | 是 | Session ID |
| `plan` | `SessionPlan` | `plan:upsert` 必填 | 全量计划状态（`{planId, planType, entries, content, path, updatedAt}`） |
| `planId` | `string` | `plan:remove` 必填 | 被移除的计划 ID |

消费口径：agent-api 扇出 SSE `plan:changed`（`{sessionId, plan}`）/ `plan:removed`（`{sessionId, planId}`）；工作流 PR check-run 计划同步改由本通道消费（`plan:upsert` → `SessionPlan.entries` 投影，白名单/截断语义不变；`plan:remove` → 面板收敛）。未知 `planId` 的 `plan:remove` 由写方静默忽略。

### 2.45b Redis `session:queue` 通道（agent-api → agent-api SSE 回环）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `event` | `"changed" \| "error"` | 是 | 队列事件类型 |
| `queuedPrompts` | `QueuedPrompt[]` | `event='changed'` 必填 | 当前 `PENDING + DISPATCHING` 全量快照（**摘要投影**，非文本块 `data` 恒为 `null`，不含 base64） |
| `error` | `{ queuedPromptId?, kind, message }` | `event='error'` 必填 | `kind: dispatch_failed \| steer_timeout`；`queuedPromptId` 可空 |

消费口径：agent-api `session-sse` 每连接订阅本频道并按 `sessionId` 过滤回环——`event='changed'` → SSE `queue:changed`（全量快照，前端整体覆盖）；`event='error'` → SSE `queue:error`。由队列服务在每次变更/错误时**先落库后发布**（per-session 串行），载荷经 `publishJson` 注入 `_meta.traceparent`；队列快照同样走摘要投影，避免 Redis Pub/Sub 输出缓冲放大。派发下发复用既有 `session:message`（`direction=input`），Steering 安全中断复用既有 `session:command`（`type=acp:cancel`），均不新增频道。

### 2.46 `acp:terminal:*`（只读终端流，Issue #682）

> 终端由 Agent 自托管，平台只读消费；终端事件**不走 `acp:message`**、不落 `acpmessages`。canonical patch 语义：省略字段不变 / `null` 清除 / 具体值替换。

#### `acp:terminal:update`（Controller → Server）


| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `terminal` | `SessionTerminalPatch` | 是 | 终端状态 upsert |

`SessionTerminalPatch`：`terminalId`（必填）+ `command` / `cwd` / `size{cols,rows}` / `exitStatus{exitCode?,signal?}` / `capabilities{cancel?}`→`cancelable` / `output{data}`（base64 全量替换快照） / `toolCallId`（平台侧关联补充）。

#### `acp:terminal:output`（Controller → Server）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `terminalId` | `string` | 是 | 终端 ID |
| `seq` | `number` | 是 | per-terminal 单调递增批次序号（缺口检测用） |
| `chunks` | `string[]` | 是 | 独立 base64 字节块（按序追加；单批 ≤64KiB 原始字节） |
| `droppedBytes` | `number` | 否 | 缓冲有界丢弃的原始字节数（>0 时消费方提示输出可能缺失） |

#### `acp:terminal:cancel`（Server → Controller）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `terminalId` | `string` | 是 | 目标终端 |
| `requestId` | `string` | 是 | 回执关联 ID（`terminalcancel_*` 前缀） |

客户端校验本地终端存在且 `cancelable` 后调用 ACP `terminal/cancel`；`-32602`（未知/已退出/不可取消）映射为失败回执。

#### `acp:terminal:cancel:result`（Controller → Server）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应请求 |
| `sessionId` / `terminalId` | `string` | 是 | 定位 |
| `success` | `boolean` | 是 | Agent 是否接受取消（不等于进程已停） |
| `error` | `{code,message}` | 否 | 失败错误码与脱敏摘要（≤200） |

服务端将 `cancelState` 以 CAS 从 `pending` 收敛为 `accepted` / `failed`，写结果键 `session:terminal:cancel:result:{requestId}`（EX 30）并发布 `session:terminal`。回执必须匹配本服务发出的在途 `requestId` 且 controller 归属与会话一致（requestId 一次性，30s 超时清理）；不匹配一律丢弃并计数告警，禁止跨租户写入终端取消状态。


### 2.47 `acp:rebuild` / `acp:rebuild:result`（Server → Controller / Controller → Server）

同会话热重建 ACP 运行时（`CODE_AND_CONVERSATION` 回滚专用）。**不写 `ended`、不广播终止态、不吊销 MCP endpoint**；重建期间会话置瞬态 `running`，成功收敛 `idling`。载荷与 `acp:start` / `acp:resume` 同构全量运行时配置（评审阻塞项 1）。

**`acp:rebuild` Payload：**（字段同 `acp:start`，含可选 `resourceScopeId?: string`，双重门控同 §2.4）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 应答关联（per-socket requestId dispatcher，30s 超时） |
| `sessionId` | `string` | 是 | Session ID |
| `serverType` | `string` | 是 | ACP Server 类型（`runAcpBridgeStart` 必需） |
| `cwd` | `string` | 是 | 工作目录 |
| `mcpEndpoint` | `McpEndpoint` | 否 | MCP 转发端点（重签发） |
| `mcpServers` | `McpServer[]` | 否 | 直连 MCP server 配置 |
| `additionalDirectories` | `string[]` | 否 | 附加工作目录 |
| `modeId` / `modelId` | `string` | 否 | 会话当前模式/模型 |
| `providersSync` | `ProvidersSyncPayload` | 否 | Provider 注入载荷（重下发） |
| `resourceScopeId` | `string` | 否 | 资源进程域 ID（双重门控同 §2.4；`acp:rebuild` 前按需 `ensureProvisioned`） |
| `systemPrompt` | `AcpSystemPrompt` | 否 | 会话**原始**系统提示词（与 `context.systemPrompt` 拼接而非覆盖，原在前） |
| `context` | `{ systemPrompt?: AcpSystemPrompt; prependBlocks?: AcpPromptPart[] }` | 否 | 回滚点前上下文（双路径：能力位命中走 `systemPrompt`，未命中走首轮 prompt 前置注入） |

**客户端行为：** 静默停旧 bridge（不 emit `acp:stopped`）→ 以全量配置拉新 `AcpSessionBridge` → `systemPrompt` = 原 `systemPrompt` 与 `context.systemPrompt` 拼接（原在前）→ `context.prependBlocks` 交 bridge 首轮 prompt 前置（不落消息流）→ 回执 `acp:rebuild:result`。

**`acp:rebuild:result` Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID |
| `sessionId` | `string` | 是 | Session ID |
| `success` | `boolean` | 是 | 是否成功 |
| `acpSessionId` | `string` | 否 | 新 ACP Session ID（成功时；controller-api 写回 `Session.externalSessionId` 并刷新 Redis 缓存） |
| `error` | `string` | 否 | 失败原因（失败不覆盖旧 `externalSessionId`） |

### 2.48 原生 TUI 双轨协议事件（Issue #893）

以下事件均经既有 `session:command`（agent-api → controller-api → 控制器 Socket.IO 定向）或控制器上行 Socket.IO 进入 controller-api；`requestId` 关联的 Redis 结果键统一 `EX 60`。

#### 2.48.1 `acp:suspend` / `acp:suspend:result`（轨道 A 接管准备）

**`acp:suspend`（Server → Controller）Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求关联 ID |
| `sessionId` | `string` | 是 | 会话 ID |

`session:command` 形式：`{ type: 'acp:suspend', requestId, sessionId }`（白名单字段，controller-api 按 `Session.controllerId` 定向到在线控制器；会话不存在/控制器离线时直接写失败结果键 `acp:suspend:{requestId}`：`{ requestId, sessionId, success:false, error:'Session not found' \| 'Controller offline' }`）。

**`acp:suspend:result`（Controller → Server）Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应请求 ID |
| `sessionId` | `string` | 是 | 会话 ID |
| `success` | `boolean` | 是 | 是否成功挂起（bridge 不存在视为幂等成功 `success:true`） |
| `error` | `string` | 否 | 失败原因（脱敏，controller-api 截断 ≤200 字符） |

- **结果键**：`acp:suspend:{requestId}`（JSON `{ requestId, sessionId, success, error? }`，`EX 60`）；controller-api 校验 pending 请求（`requestId`/`controllerId`/`sessionId` 匹配且未超过 90s）后写入，不匹配丢弃并 `warn`。
- **语义（与 `acp:stop` 严格区分）**：
  1. 仅用于轨道 A 接管准备：关闭该会话 ACP bridge 的 stdio 连接与 SDK 资源，**不调用 ACP `session/close`**（保留 CLI 侧可恢复会话状态）、不发送任何 ACP 会话终止通知、**不发送 `acp:stopped`**、不更新 `Session.status`、不吊销 MCP endpoint、不写 `ended`；
  2. 先尝试 `connection.cancel()`（仅当存在未完成 prompt），随后对子进程发 `SIGTERM`，5s 存活探测后 `SIGKILL`，复用进程组清理（Windows `taskkill /PID <pid> /T /F`），从进程注册表与 bridge 映射移除；**确保进程完整退出后**才回复 `success:true`；
  3. bridge 未命中（进程可能已自行退出/不存在）仍视为 `success:true`（幂等），保证接管可继续；
  4. 失败（无法在约定时限内退出）回复 `success:false` + 脱敏 `error`；agent-api 回滚接管锁并返回错误，不启动 TUI、不签发令牌；
  5. `acp:reconcile` 语义：被挂起会话仍保留在 `activeSessionIds`（会话活跃但无 ACP 进程），不会被当作待杀进程；重连/重启后若存在残留 ACP bridge，由既有 reconcile 清理，接管状态由 agent-api 扫描兜底释放。

#### 2.48.2 `cli:start` / `cli:start:result`（轨道 B 启动受控 CLI）

**`cli:start`（Server → Controller）Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求关联 ID（`session:command` 白名单字段；必须非空） |
| `sessionId` | `string` | 是 | 会话 ID |
| `controllerId` | `string` | 是 | 目标控制器 ID（`session:command` 路由字段；不下发 controller payload） |
| `cwd` | `string` | 是 | 服务端锁定目录（`worktreePath ?? cwd`） |
| `command` | `string[]` | 是 | agent-api 按 Harness 定义替换占位符后的受控 argv（非空；`{{cwd}}` 等已解析；无 shell 解释器/元字符） |
| `hookEnvName` | `string \| null` | 否 | 可选 Hook 环境变量别名（非空时注入为同一 endpoint；`ZAG_HOOK_TOKEN` 固定名不变） |
| `resourceScopeId` | `string` | 否 | 资源进程域 ID（双重门控满足时携带） |
| `cols` / `rows` | `number` | 否 | 初始终端尺寸（正整数，agent-gear 钳制 5..500 / 5..300；缺省 120×30） |

**`cli:start:result`（Controller → Server）Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应请求 ID |
| `sessionId` | `string` | 是 | 会话 ID |
| `success` | `boolean` | 是 | 是否启动成功 |
| `ptyId` | `string` | 否 | 成功时返回，格式严格 `{sessionId}:{uuid}`（uuid v4 小写/大写十六进制） |
| `cwd` | `string` | 否 | 实际会话目录 |
| `error` | `string` | 否 | 失败原因（如 `COMMAND_INVALID` / `PTY_UNAVAILABLE` / `HOOK_UNAVAILABLE` / `pty limit exceeded` / `PTY_CLI_START_FAILED`，截断 ≤200） |

- **结果键**：`cli:start:{requestId}`（JSON `{ requestId, sessionId, success, ptyId?, cwd?, error? }`，`EX 60`）；controller-api 校验 pending 请求（`requestId`/`controllerId`/`sessionId` 匹配 ≤90s），非法 `ptyId` 视为失败（`error:'invalid ptyId'`）；控制器离线/无会话时直接写失败结果键。
- **事件语义**：`cli:start` 仅发往在线且 `ptyAvailable && ptyFeatures.ptyCliHook` 的控制器；agent-gear 再次校验 argv（同 Harness 校验规则）、`cwd` 存在且为目录、资源进程域双重门控；以 `node-pty.spawn(file, args, { cwd, env, cols, rows })` 启动（无 shell、无字符串拼接）；`env` 剔除 `SECRET_ENV_KEYS`，设 `TERM=xterm-256color`，注入 `ZAG_HOOK_ENDPOINT`、`ZAG_HOOK_TOKEN` 与可选 `hookEnvName` 别名；启动本地 Hook 会话绑定（随机 256-bit token，仅存 agent-gear 内存）。
- **启动收敛**：controller-api 收到成功回执后原子更新 `Session`：`status='idling'`、`activePtyId=ptyId`、`cliAttentionActive=false`、`cliAttentionMessage=null`、`cliAttentionSeq=0`、`statusSeq++`，并发布 `session:status`（含 `protocolMode:'PTY_CLI'`、`requiresAction:false`）；失败则 `status='ended'`、`endedAt`、`activePtyId=null`、清关注字段、`statusSeq++` 并发布 `session:status`（含 `error`、`protocolMode:'PTY_CLI'`）。
- **幂等/配额**：同一会话重复 `cli:start` 幂等返回既有 `ptyId`（`success:true`）不双进程；单会话 `PTY_CLI ≤1`、`TUI_ATTACH≤1`、`SHELL≤2`，单控制器总并发 ≤8，超限回 `success:false,error:'pty limit exceeded'` 并收敛启动失败（不静默排队）；`PTY_CLI` 进程持久不按空闲回收。
- **浏览器附着**：成功后由 `createSessionPtyToken` 签发 `launchMode='PTY_CLI'`、`attach=true` 令牌；`/pty` `pty:open` 由 controller-api 转发 `{ ...openFields, launchMode:'PTY_CLI', attach:true }`（**不携带 `command`**）；agent-gear 命中已有 PTY 不重新 spawn，先 `pty:started(attached:true, replayBytes)` + 64 KiB 有界回放 `pty:data` 再接实时流；多标签最新赢家 `ATTACH_REPLACED` + `socketId` 守卫见 `pty-websocket.md` §2.3/§2.4。

#### 2.48.3 `cli:stop` / `cli:stopped`（轨道 B 停止 CLI）

**`cli:stop`（Server → Controller）Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | controller-api 生成/透传的请求 ID（`cli:stop_{ts}_{rand}` 或调用方提供） |
| `sessionId` | `string` | 是 | 会话 ID |
| `ptyId` | `string \| null` | 否 | 会话当前 `activePtyId`（无则 `null`） |
| `ackRequired` | `boolean` | 否 | 是否等待 `cli:stopped` ack（默认 false；`true` 时控制器必须回复） |
| `reason` | `string` | 否 | 停止原因（如 `user_close` / `session_ended` / `controller_disconnected`） |

`session:command` 形式：`{ type:'cli:stop', requestId?, sessionId, controllerId?, ptyId?, ackRequired?, reason? }`；controller-api 按会话 `controllerId` 定位并登记 pending（同一控制器校验），离线/无控制器时忽略（会话侧由既有生命周期收敛）。

**`cli:stopped`（Controller → Server）Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | 会话 ID |
| `requestId` | `string` | 否 | 对应 `cli:stop.requestId`（有 pending 时必须匹配，否则丢弃） |
| `ptyId` | `string \| null` | 否 | 被停止的 `ptyId`（必须与 pending 记录的 `activePtyId` 一致，否则丢弃） |
| `killed` | `boolean` | 是 | 是否实际终止存活进程（进程已退出返回 `false`，幂等） |
| `exitCode` | `number \| null` | 否 | 退出码 |
| `signal` | `string \| null` | 否 | 终止信号/原因（如 `SIGTERM`） |
| `reason` | `string` | 否 | 停止原因 |
| `error` | `string` | 否 | 失败原因（脱敏，截断 ≤200） |

- **语义**：终止进程组（`SIGTERM`→5s→`SIGKILL` / Windows 进程树兜底）、删除 Hook 会话与令牌、清理 `ptyId` 绑定并回 `cli:stopped`；幂等（进程已退出返回 `killed:false`）；会话关闭/删除/控制器离线回收均发 `cli:stop`；`cli:stopped` 触发 controller-api 将会话收敛 `ended`（`activePtyId=null`、清关注字段、`statusSeq++`、发布 `session:status { status:'ended', protocolMode:'PTY_CLI', error?, requiresAction:false }`）。
- **会话级 PTY 退出**：`pty:exit` 必须无条件上报 controller-api（即使无浏览器连接），用于更新 `Session.status='ended'`、发布 `session:status` 与释放 Hook 会话；`pty:error` 同样按失败收敛（含 `error` 错误码）。

#### 2.48.4 `cli:hook:status`（Controller → Server，Hook 状态边沿）

本地 CLI Hook 通过 loopback HTTP/UDS 接收 `POST /cli-hook/{opaqueRouteId}`（`Authorization: Bearer <ZAG_HOOK_TOKEN>` 或 `X-ZAG-HOOK-Token`；body `{ status: 'running'|'idle'|'needs_attention', message?, seq?, observedAt? }`）后由 agent-gear 上抛：

**Payload：**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | 会话 ID |
| `ptyId` | `string` | 是 | 当前 `activePtyId` |
| `status` | `'running' \| 'idle' \| 'needs_attention'` | 是 | Hook 状态 |
| `message` | `string \| null` | 否 | 摘要文案（agent-gear/controller-api 清洗控制字符、trim、截断 ≤500） |
| `seq` | `number` | 是 | 会话内单调递增序号（非负整数；`> cliAttentionSeq` 才接受） |
| `observedAt` | `string` | 否 | ISO 8601 采集时间 |

**controller-api 入站校验（唯一写方，失败仅丢弃 + `warn`/`debug`，不改变状态、不写待办/通知/SSE）：**

| 校验项 | 规则 | 失败 reason（日志） |
|---|---|---|
| 载荷 | 对象、`sessionId`/`ptyId` 非空字符串、三个状态枚举之一、`seq` 为整数且 `>=0` | `invalid_payload` / `invalid_status` / `invalid_seq` |
| 会话/归属 | `Session` 存在且 `controllerId` 等于上行 socket 控制器 | `session_not_found` / `controller_mismatch` |
| 形态/终态 | `Session.protocolMode === 'PTY_CLI'` 且 `status !== 'ended'` 且 `activePtyId === payload.ptyId` | `protocol_not_pty_cli` / `ended` / `pty_mismatch` |
| 能力 | 控制器 `ptyAvailable === true && ptyFeatures.ptyCliHook === true` | `capability_missing` |
| 序号 | `seq > Session.cliAttentionSeq`（缺省 0）；历史 seq 丢弃；同态重复仅推进 seq 不写状态/不发事件（`accepted:true, reason:'duplicate_noop'`） | `stale_seq` / `duplicate_noop` |
| 状态迁移 | `connecting` 仅接受 `idle`（收敛 `idling`，对应 `cli:start:result` 直接收敛）；`connecting` 上报 `running`/`needs_attention` 忽略；`ended`/`creating` 拒绝；`running`/`idling` 互转与转 `needs_attention` 合法 | `illegal_transition_connecting` / `illegal_transition` |
| 文案清洗 | 非字符串→`null`；`[\u0000-\u001f\u007f]` 替换为空格、trim、截断 500；空串→`null`；不因非法 `message` 拒绝状态本身 | — |
| 并发 | `findOneAndUpdate`/`updateOne` CAS 以旧 `status`/`cliAttentionActive`/`cliAttentionMessage` + `cliAttentionSeq < seq` 为条件；冲突重读重试 ≤2 次，仍失败丢弃 `cas_conflict` | `cas_conflict` |

**状态映射（controller-api 在 `Session` 同一原子写入口更新 `status` + `statusSeq++` + `cliAttentionActive/Seq/Message` + `activePtyId` 并发布 `session:status`；agent-api 仅只读投影 + 消费边沿）：**

| Hook 上报 | Session.status 目标 | `session:status` 附加字段 | 边沿效果 |
|---|---|---|---|
| `running` | `running` | `requiresAction:false`、`protocolMode:'PTY_CLI'`、`cliAttention:null`；从非 `running` 转入时 `promptStarted:true`；此前 `cliAttentionActive=true` 时 `cliAttentionEdge:'left'` | 清关注字段；agent-api 订阅者收敛关注待办 |
| `idle` | `idling` | `promptCompleted:true`（仅当由 `running` 或关注态转入）、`requiresAction:false`、`protocolMode:'PTY_CLI'`、`cliAttention:null`；此前关注态时 `cliAttentionEdge:'left'` | 清关注字段；收敛关注待办；既有队列派发器对 PTY_CLI 会话不派发（输入走终端） |
| `needs_attention` | `running`（保持/置为） | `requiresAction:true`、`protocolMode:'PTY_CLI'`、`cliAttention:{ seq, message }`、`cliAttentionEdge:'entered'`（仅 `cliAttentionActive` false→true 首次进入携带；同态重复不带） | 置 `cliAttentionActive=true`、`cliAttentionSeq=seq`、`cliAttentionMessage=message`；agent-api 订阅者据 `cliAttentionEdge='entered'` 幂等创建 `cli_attention_request` 待办 → `todo.created` → 第 11 类离席通知；同一关注周期重复上报不新建/不重复通知 |

**`session:status` 信封新增可选字段（additive，旧消费者忽略）：**

| 字段 | 类型 | 说明 |
|---|---|---|
| `protocolMode` | `'PTY_CLI'` | PTY_CLI 会话状态事件携带（PTY_CLI 创建/启动/停止/结束时用于投影） |
| `cliAttention` | `{ seq: number; message: string \| null } \| null` | 当前关注态快照（`needs_attention` 时非空，否则 `null`） |
| `cliAttentionEdge` | `'entered' \| 'left'` | 关注态边沿（`entered` 仅首次进入携带；`left` 离开关注携带） |
| `promptStarted` | `boolean` | 进入 `running` 边沿（非 `running` → `running`）携带 `true` |
| `requiresAction` | `boolean` | 关注态（`needs_attention`）为 `true`，其余 `false` |
| `promptCompleted` | `boolean` | 既有字段；PTY_CLI 由 `running`/关注态转入 `idling` 边沿携带 `true` |

> **`cli_attention_request` 待办与收敛**：agent-api 订阅 `session:status` 后，`cliAttentionEdge='entered'` 时按 `(sessionId, attentionSeq)` 幂等创建待办（`type='cli_attention_request'`、`priority='urgent'`、`title='终端 CLI 需要关注'`、`description` 清洗摘要、`cliAttentionData { sessionId, attentionSeq, message }`、**不设 `expiresAt`**、唯一索引防重）；`left` 或会话结束/关闭时收敛待办（`resolution='accepted'`、`resolvedAt`）；待办创建旁路失败仅告警不阻塞状态主链路。Hook 高频同态重复不逐条记 info/开 span。

#### 2.48.5 Redis `session:takeover` 频道（controller-api → agent-api）

controller-api 在 `TUI_ATTACH` 令牌绑定的 `/pty` 连接生命周期事件（`pty:started` / `pty:exit` / `pty:error`）及服务端强制关闭 `pty:close` 等待确认时发布；agent-api 订阅并按 `sessionId + ptyId` 匹配当前接管租约处理。

**Payload：**

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `sessionId` | `string` | 是 | 会话 ID |
| `ptyId` | `string` | 是 | 接管 PTY 标识（`{sessionId}:{uuid}`） |
| `launchMode` | `'TUI_ATTACH'` | 是 | 本频道仅针对轨道 A 接管 PTY |
| `event` | `'pty_started' \| 'pty_exit' \| 'pty_error'` | 是 | 生命周期事件 |
| `exitCode` / `signal` | `number \| string \| null` | 否 | `pty_exit` 退出信息 |
| `reason` | `string` | 否 | `pty_exit` 退出原因（`user_close` / `client_disconnected` / `cli_exit` / `takeover_cancelled` 等） |
| `code` / `message` | `string` | 否 | `pty_error` 错误码与脱敏消息（白名单，不泄露终端内容/token） |
| `at` | `string` | 是 | 事件时间（ISO 8601） |

- controller-api 在 `pty:started` 时发布 `pty_started`（agent-api 更新租约 `ptyStartedAt` 缩短未连接判定）；`pty:exit` / `pty:error` 触发 agent-api 自动释放接管并恢复 ACP（`acp:resume`），写入至多一条 canonical Notice（标题「已结束终端接管」，不含终端原文/击键），重复/迟到/错 `ptyId` 事件幂等忽略。
- `PTY_CLI` 的启动/退出走 `cli:start:result` / `cli:stopped` / `pty:exit` 更新 Session，**不发布** `session:takeover`。
- 服务端强制关闭（`session:command pty:close` 且 `launchMode:'TUI_ATTACH'`）由 controller-api 向控制器发 `pty:close` 并登记 `serverCloseRequests`（30s 过期），等待控制器 `pty:exit` 确认后发布 `session:takeover`；`pty:close` 无运行条目且 `ackIfMissing:true` 时控制器立即回 `pty:exit{reason:'takeover_cancelled'}`（同样经该链路确认）；语义详见 `pty-websocket.md` §3。

#### 2.48.6 `session:command`：`pty:close` 与 `harness:specs:sync`

除 `acp:suspend` / `cli:start` / `cli:stop` 外，`session:command` 新增两类服务端命令（controller-api 严格字段白名单，非法字段/类型丢弃并 `warn`）：

- **`pty:close`**（agent-api → controller-api）：`{ type:'pty:close', sessionId, controllerId, ptyId, launchMode?, reason?, ackIfMissing? }`（`sessionId`/`controllerId`/`ptyId` 必填；`launchMode` 仅 `SHELL|TUI_ATTACH|PTY_CLI`；`ackIfMissing` 布尔）。controller-api 向目标控制器定向 emit `pty:close { ptyId, launchMode?, reason?, ackIfMissing? }`，同时终止/关闭关联浏览器 `/pty` 绑定并向浏览器发送 `pty:exit`；`TUI_ATTACH` 登记 `serverCloseRequests` 等待控制器 `pty:exit` 确认（无运行条目 `ackIfMissing:true` 立即回 `takeover_cancelled`；有运行条目异步等待进程组完整退出后才回执），确认后发布 `session:takeover`；`PTY_CLI` 路径仅 detach/清理绑定，进程停止由 `cli:stop` 负责。
- **`harness:specs:sync`**（agent-api → controller-api）：`{ type:'harness:specs:sync', requestId, controllerId, specs: HarnessSpec[] }`（`requestId`/`controllerId` 必填，`specs` 必须为对象数组）。controller-api 校验控制器归属/在线/非云后向该控制器默认命名空间 emit `harness:specs { requestId, harnessTypes, specs }`；agent-gear 回 `harness:specs:result { requestId, applied:boolean, count, skipped?, error? }`，controller-api 写结果键 `harness:specs:{requestId}`（`EX 60`，Redis 映射 `{ requestId, success: applied, count, skipped?, error? }`）；**Socket.IO `harness:specs:result` 保持 `applied` 字段不变**（不得改为 `success`）；`applied===true` 时 `DEL acp:capability:{controllerId}`。控制器不可用/云控制器走标准通道时直接写失败结果键；`specs` 字段 schema 与 `cloud-controller-websocket.md` §2.15 一致。

## 3. 文件系统与 Git 事件协议

### 3.1 事件总览

| 方向 | 事件名 | 说明 |
|------|--------|------|
| Server → Controller | `fs:browse` | 请求浏览目录 |
| Controller → Server | `fs:browse:result` | 返回目录列表 |
| Server → Controller | `fs:home` | 请求获取用户主目录 |
| Controller → Server | `fs:home:result` | 返回主目录路径 |
| Server → Controller | `fs:mkdir` | 请求创建文件夹 |
| Controller → Server | `fs:mkdir:result` | 返回创建结果 |
| Server → Controller | `git:check` | 请求检测 Git 仓库状态 |
| Controller → Server | `git:check:result` | 返回 Git 检测结果 |
| Server → Controller | `git:init` | 请求初始化 Git 仓库 |
| Controller → Server | `git:init:result` | 返回初始化结果 |
| Server → Controller | `git:worktree:add` | 请求创建 Git Worktree |
| Controller → Server | `git:worktree:add:result` | 返回创建结果 |
| Server → Controller | `git:worktree:coauthor` | 同步已有 Worktree 的共同作者配置（不改变作者） |
| Controller → Server | `git:worktree:coauthor:result` | 返回共同作者配置同步结果 |
| Server → Controller | `git:worktree:remove` | 请求移除 Git Worktree |
| Controller → Server | `git:worktree:remove:result` | 返回移除结果 |
| Server → Controller | `git:worktree:list` | 请求列出 Git Worktree |
| Controller → Server | `git:worktree:list:result` | 返回 Worktree 列表 |
| Server → Controller | `fs:remove-dir` | 请求递归删除目录 |
| Controller → Server | `fs:remove-dir:result` | 返回删除结果 |
| Server → Controller | `git:status` | 请求检测 Git 工作区状态（clean/dirty） |
| Controller → Server | `git:status:result` | 返回工作区状态 |
| Server → Controller | `git:commit` | 请求在指定路径执行 Git 提交 |
| Controller → Server | `git:commit:result` | 返回提交结果 |
| Server → Controller | `git:diff` | 请求三维度（WORKING_TREE / VS_BASE / CHECKPOINT_RANGE）Git 差异 |
| Controller → Server | `git:diff:result` | 返回差异汇总与单文件 patch |
| Server → Controller | `git:stage` | 请求暂存 / 取消暂存文件 |
| Controller → Server | `git:stage:result` | 返回暂存结果 |
| Server → Controller | `git:push` | 请求推送当前分支（无 force 面） |
| Controller → Server | `git:push:result` | 返回推送结果 |
| Server → Controller | `git:pr` | 请求经 `gh` 回退创建 / 查看 PR |
| Controller → Server | `git:pr:result` | 返回 PR 事实 |
| Server → Controller | `fs:read-file` | 请求读取文件内容（文本，限量截断） |
| Controller → Server | `fs:read-file:result` | 返回文件内容 |
| Server → Controller | `workflow-templates:scan` | 请求扫描项目工作流模板目录（`.zag/workflow/templates/`） |
| Controller → Server | `workflow-templates:scan:result` | 返回模板文件列表与内容 |
| Server → Controller | `knowledge-bases:scan` | 请求扫描项目仓库内建知识库目录（`.zag/knowledges/`、`docs/knowledges/` 与 `docs/` 一层文件夹） |
| Controller → Server | `knowledge-bases:scan:result` | 返回仓库知识库列表与文档内容 |
| Server → Controller | `github:tracker` | 只读 GitHub Tracker 命令族（Issue/PR 列表详情、仓库标签列表 label_list、check_log；载荷白名单、cwd 与仓库一致校验、禁止写 GitHub/落盘） |
| Controller → Server | `github:tracker:result` | 返回只读 Tracker 结果（`success/data/code/error/retryAfterSeconds`） |

### 3.2 `fs:browse`（Server → Controller）

请求浏览指定目录下的文件和文件夹。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string \| null` | 是 | 待浏览的目录绝对路径，null 时使用默认路径 |

**客户端行为：**

1. 读取指定目录内容
2. 过滤隐藏文件（`.` 开头）
3. 按目录优先、名称字母序排列
4. 回复 `fs:browse:result`

### 3.3 `fs:browse:result`（Controller → Server）

返回目录浏览结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `entries` | `FsEntry[]` | 是 | 目录条目列表 |

**`FsEntry` 结构:**

| 字段 | 类型 | 说明 |
|------|------|------|
| `name` | `string` | 文件名 |
| `path` | `string` | 完整路径 |
| `isDirectory` | `boolean` | 是否为目录 |

### 3.4 `fs:home`（Server → Controller）

请求获取用户主目录路径。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID |

**客户端行为：** 返回当前用户的主目录绝对路径。

### 3.5 `fs:home:result`（Controller → Server）

返回主目录路径。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `path` | `string` | 是 | 主目录绝对路径 |

### 3.6 `git:check`（Server → Controller）

请求检测指定路径是否为合法 Git 仓库，并获取分支信息。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string` | 是 | 待检测的目录绝对路径 |

**客户端行为：**

1. 执行 `git rev-parse --git-dir` 检测是否为合法仓库
2. 若是合法仓库，执行 `git branch --format="%(refname:short)"` 获取所有本地分支
3. 执行 `git rev-parse --abbrev-ref HEAD` 获取当前分支
4. 确定默认分支：优先 `main` > `master` > 按字母排序第一个
5. 回复 `git:check:result`

### 3.7 `git:check:result`（Controller → Server）

返回 Git 仓库检测结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `isGitRepo` | `boolean` | 是 | 是否为合法 Git 仓库 |
| `currentBranch` | `string \| null` | 否 | 当前分支名（合法仓库时） |
| `branches` | `string[] \| null` | 否 | 所有本地分支列表（合法仓库时） |
| `defaultBranch` | `string \| null` | 否 | 默认分支名（合法仓库时） |
| `topLevel` | `string \| null` | 否 | Git 仓库根绝对路径（`git rev-parse --show-toplevel`；加性字段，用于共享仓库判定 G4） |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.8 `git:init`（Server → Controller）

请求在指定目录初始化 Git 仓库，并设置默认分支为 `main`。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID |
| `path` | `string` | 是 | 待初始化目录绝对路径 |

**客户端行为：**

1. 执行 `git init`
2. 执行 `git branch -m main`
3. 回复 `git:init:result`

### 3.9 `git:init:result`（Controller → Server）

返回 Git 初始化结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.10 `fs:mkdir`（Server → Controller）

请求在指定父目录下创建文件夹。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `parentPath` | `string` | 是 | 父目录绝对路径 |
| `folderName` | `string` | 是 | 待创建的文件夹名称 |

**客户端行为：**

1. 在 `parentPath/folderName` 路径创建目录
2. 回复 `fs:mkdir:result`

### 3.11 `fs:mkdir:result`（Controller → Server）

返回文件夹创建结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `name` | `string` | 否 | 创建的文件夹名称（成功时） |
| `path` | `string` | 否 | 创建的文件夹完整路径（成功时） |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.12 `git:worktree:add`（Server → Controller）

请求为指定 Git 仓库创建 Worktree。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `repoPath` | `string` | 是 | 原始 Git 仓库绝对路径 |
| `worktreePath` | `string` | 是 | Worktree 目标目录绝对路径 |
| `branch` | `string` | 是 | 分支名称（如 `example-repo/test-branch`） |
| `committer` | `{ name: string; email: string; coAuthorName?: string; coAuthorEmail?: string }` | 否 | Worktree 级提交人（可选）。缺省 = 不写 Worktree 身份，沿用容器级 bot。`coAuthorName/coAuthorEmail` 成对出现时，后续提交自动追加 `Co-authored-by` trailer |

**客户端行为：**

1. 创建 Worktree 目标目录（如目标目录不存在）
2. 执行 `git worktree add -b <branch> <worktreePath> <repoPath>`
3. 若 `committer` 存在：依次执行 `git config extensions.worktreeConfig true`、`git config --worktree user.name <name>`、`git config --worktree user.email <email>`（值做 shell 转义；单条失败告警不阻断，仅作用于该 Worktree）
4. 若 `coAuthorName/coAuthorEmail` 成对存在：在 `<git-common-dir>/zag-hooks/` 写受管 `prepare-commit-msg` hook，并 `git config --worktree core.hooksPath <hookDir>`、`--worktree zag.coAuthorName/Email <bot 身份>`；hook 从 worktree 配置读取 trailer，已存在则跳过（幂等），失败仅告警
5. 回复 `git:worktree:add:result`

> 降级说明：旧版本控制器（< 2.12.0）忽略未知字段 `committer`，Worktree 身份静默缺失并沿用容器级 bot，不返回错误；< 2.13.0 忽略 `coAuthor*`，仅缺失共同作者 trailer。

### 3.13 `git:worktree:add:result`（Controller → Server）

返回 Worktree 创建结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `worktreePath` | `string` | 否 | Worktree 目标目录路径（成功时） |
| `branch` | `string` | 否 | 实际创建的分支名（成功时） |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.14 `git:worktree:remove`（Server → Controller）

请求移除指定 Worktree。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `repoPath` | `string` | 是 | 原始 Git 仓库绝对路径 |
| `worktreePath` | `string` | 是 | Worktree 目录绝对路径 |
| `force` | `boolean` | 否 | 是否强制移除（默认 false）；`force: true` 时执行 `git worktree remove --force`，不做 commit 暂存 |

**客户端行为：**

1. 执行 `git worktree remove [--force] <worktreePath>`
2. 删除 Worktree 目录（如移除后目录仍存在）
3. 回复 `git:worktree:remove:result`

### 3.15 `git:worktree:remove:result`（Controller → Server）

返回 Worktree 移除结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.16 `git:worktree:list`（Server → Controller）

请求列出指定 Git 仓库的全部 Worktree。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配结果 |
| `workspacePath` | `string` | 是 | Git 仓库根目录绝对路径 |

**客户端行为：**

1. 执行 `git worktree list --porcelain`
2. 解析输出为 `[{ path, branch, head }]` 数组
3. 回复 `git:worktree:list:result`

### 3.17 `git:worktree:list:result`（Controller → Server）

返回 Worktree 列表。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `worktrees` | `WorktreeInfo[]` | 否 | Worktree 列表（成功时） |
| `error` | `string \| null` | 否 | 失败原因 |

**WorktreeInfo 结构：**

| 字段 | 类型 | 说明 |
|------|------|------|
| `path` | `string` | Worktree 目录绝对路径 |
| `branch` | `string \| null` | 分支名（HEAD detached 时为 null） |
| `head` | `string` | HEAD commit hash |

### 3.18 `fs:remove-dir`（Server → Controller）

请求递归删除目录。

**安全模型**：Controller 端使用白名单校验路径——仅允许该 Controller 已注册/活跃会话持有的 worktree 路径及其子路径；显式拒绝 `/`、用户主目录、进程 cwd 及 Windows 系统关键路径（如 `C:\Windows`、`C:\Program Files`）。Agent-api 端（`worktreeService.deleteWorktree`）仅发送已知工作区下的 worktree 路径，通过上游控制进一步保证路径合法性。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配结果 |
| `path` | `string` | 是 | 待删除目录绝对路径 |

**客户端行为：**

1. 校验路径白名单（仅允许已注册/活跃会话持有的 worktree 路径及其子路径；显式拒绝 `/`、用户主目录、进程 cwd 及 Windows 系统关键路径）
2. 执行 `fs.rm(path, { recursive: true, force: true })`
3. 回复 `fs:remove-dir:result`

### 3.19 `fs:remove-dir:result`（Controller → Server）

返回目录删除结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.20 `git:status`（Server → Controller）

请求检测指定路径的 Git 工作区状态（**additive 增强**，兼容存量只读 `isClean` 的会话删除清理链路）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string` | 是 | 待检测的工作区绝对路径（`worktreePath ?? cwd`） |
| `baseBranch` | `string` | 否 | 基准分支；缺省由服务层解析工作区默认分支 |

**客户端行为（全部 `execFile` 参数数组，严禁 `shell: true`）：**

1. `git rev-parse --show-toplevel` 校验仓库并取 `gitTopLevel`；失败回复非 Git 变体（`isGitRepo:false` + 空清单）
2. `git status --porcelain -z` 解析 `staged` / `unstaged` / `untracked` 三清单（MM 双分组、rename `oldPath`）
3. `git rev-parse --abbrev-ref HEAD` 取 `currentBranch`（detached HEAD 为 `HEAD` → `null`）
4. `git rev-list --left-right --count <baseRef>...HEAD` 取 ahead/behind；`git remote get-url origin` 取 `originUrl`（失败 null）
5. 回复 `git:status:result`

### 3.21 `git:status:result`（Controller → Server）

返回 Git 工作区状态检测结果（**additive**：在既有 `isClean` 之上新增字段，存量消费方仅读 `isClean`，语义零变化）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `isClean` | `boolean` | 是 | 工作区是否为 clean（= staged/unstaged/untracked 三清单均为空） |
| `isGitRepo` | `boolean` | 否 | 是否 Git 仓库（非 Git 变体为 false；缺省按 `gitTopLevel` 判定） |
| `currentBranch` | `string \| null` | 否 | 当前分支；detached HEAD 为 null |
| `baseBranch` | `string \| null` | 否 | 基准分支解析值 |
| `ahead` | `number` | 否 | 相对 baseRef 领先提交数 |
| `behind` | `number` | 否 | 相对 baseRef 落后提交数 |
| `gitTopLevel` | `string \| null` | 否 | Git 仓库根绝对路径 |
| `originUrl` | `string \| null` | 否 | `origin` 远端 URL（无 origin 为 null） |
| `hasUpstream` | `boolean` | 否 | 当前分支是否已配置 upstream |
| `hasRemoteBranch` | `boolean \| null` | 否 | 远端是否已有当前分支（仅无 upstream 时探测；探测失败为 null = 未知，放行） |
| `staged` | `array` | 否 | 已暂存条目 `{path, oldPath?, changeType, binary, additions?, deletions?}` |
| `unstaged` | `array` | 否 | 未暂存条目（同形状） |
| `untracked` | `array` | 否 | 未跟踪条目（`changeType:'untracked'`） |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.22 `git:commit`（Server → Controller）

请求在指定路径执行 Git 提交（**additive 扩展**；存量 `git:worktree` 清理链路行为不变）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string` | 是 | 工作区绝对路径 |
| `message` | `string` | 是 | 提交信息（仅作为单个 argv 传递，永不进 shell） |
| `stageAll` | `boolean` | 否 | 缺省 `true` = 存量「全量暂存后提交」；`false` 仅提交已暂存内容 |
| `committer` | `object` | 否 | `{name, email, coAuthorName?, coAuthorEmail?}`（复用 `SessionCommandPayload.committer` 白名单）；缺省 = 不注入身份 |

**客户端行为：**

1. `stageAll` 缺省时执行 `git add -A --`
2. 子进程 env 注入 `GIT_AUTHOR_*` / `GIT_COMMITTER_*`；`Co-authored-by` trailer 由 `GitHandler` 格式化并按 `grep -qF` 同口径去重追加
3. 以 `git -c zag.coAuthorName=… -c zag.coAuthorEmail=…` 显式覆盖 worktree hook config（载荷缺省即置空，保证 trailer 单一来源）
4. `git commit -m <message>`；空提交归一 `NOTHING_TO_COMMIT`
5. 回复 `git:commit:result`

### 3.23 `git:commit:result`（Controller → Server）

返回 Git 提交结果。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否成功 |
| `commitHash` | `string \| null` | 否 | 提交的 SHA（有实际提交时；GraphQL 映射为 `commitSha`） |
| `code` | `string \| null` | 否 | 失败码（如 `NOTHING_TO_COMMIT`） |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.23.1 `git:diff`（Server → Controller）

请求三维度 Git 差异。`files` 为目录 stat 汇总（恒返回）；`filePath` 给定时附单文件 unified diff patch（>512KB 截断）。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID |
| `path` | `string` | 是 | 工作区绝对路径 |
| `scope` | `string` | 是 | `WORKING_TREE` / `VS_BASE` / `CHECKPOINT_RANGE` |
| `filePath` | `string` | 否 | 单文件相对路径（附 patch） |
| `staged` | `boolean` | 否 | 仅 WORKING_TREE + filePath：`true`=`--cached` / `false`=未暂存 / 缺省=HEAD 合并视图 |
| `baseBranch` | `string` | 否 | VS_BASE 基准分支 |
| `fromRef` | `string` | 否 | CHECKPOINT_RANGE 起点快照（checkpoint `commitSha`） |
| `toRef` | `string \| null` | 否 | CHECKPOINT_RANGE 终点快照；缺省 = 当前磁盘树 |

**回执 `git:diff:result`：** `{requestId, files[], filePath?, patch?, truncated, sizeBytes, code?, error?}`。

### 3.23.2 `git:stage`（Server → Controller）

请求暂存 / 取消暂存文件。

**Payload：** `{requestId, path, paths: string[], staged: boolean}`（paths 相对工作区根，逐路径 `realpath` 边界校验，越界 `PATH_OUT_OF_BOUNDS`）。

**回执 `git:stage:result`：** `{requestId, success, code?, error?}`。

### 3.23.3 `git:push`（Server → Controller）

请求推送当前分支（**接口无 force 面**；默认分支硬禁 `--force`；无 upstream 自动 `--set-upstream`）。

**Payload：** `{requestId, path, remote?, branch?, setUpstream?}`。

**回执 `git:push:result`：** `{requestId, success, branch?, remote?, ahead?, behind?, code?, error?}`（前置失败态字段可空，不造兜底值）。

### 3.23.4 `git:pr`（Server → Controller）

请求经 `gh` 回退创建 / 查看 PR（无 GitHub App 绑定时使用；token 仅进单次子进程 env，不进 argv/日志）。

**Payload：** `{requestId, path, action: 'create'|'view', title?, body?, baseBranch?, draft?}`。

**回执 `git:pr:result`：** `{requestId, success, number?, url?, title?, state?, draft?, baseBranch?, headBranch?, existed, code?, error?}`。`view` 逐字回传 gh 事实（`state` 小写 open/closed/merged）；`create` 成功时尽可能回传创建事实，缺省由服务层用入参回填。

### 3.24 `git:worktree:coauthor`（Server → Controller）

同步**已有 Worktree** 的共同作者配置（不改变作者身份）。设置页勾选/取消「与 bot 共同提交」后，
成员在旧 Worktree 上新建会话时由 agent-api 下发；新建 Worktree 仍由 `git:worktree:add` 的
`committer.coAuthor*` 一次性完成，无需额外同步。

**Payload:**

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `worktreePath` | `string` | 是 | Worktree 目录绝对路径 |
| `coAuthor` | `{ name: string; email: string }` | 否 | 共同作者；缺省 = 关闭共同作者（仅清理本平台写入的受管配置） |

**客户端行为：**

1. 定位 `<git-common-dir>/zag-hooks/`，写入受管 `prepare-commit-msg` hook（内容固定、幂等，失败仅告警）
2. `git config extensions.worktreeConfig true`；`--worktree core.hooksPath <hookDir>`、`--worktree zag.coAuthorName/Email <bot 身份>`
3. 关闭共同作者（无 `coAuthor`）时：仅当该 Worktree 的 `core.hooksPath` 恰为受管 hook 目录才 unset，
   并 unset `zag.coAuthorName/Email`；共享 hook 文件与用户自建 hooks 均不触碰
4. 回复 `git:worktree:coauthor:result`

> 降级说明：旧 worker（< 2.17.0）忽略该事件 → 已有 Worktree 保持创建时的配置，不报错；共同作者同步失败不阻断建会话。

### 3.25 `git:worktree:coauthor:result`（Controller → Server）

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否已处理（配置失败按 best-effort 记录，不影响会话） |
| `error` | `string \| null` | 否 | 失败原因 |

### 3.26 服务端处理流程

agent-api 收到前端 GraphQL 请求后，按下述流程将事件转发给 Controller 并处理结果。

#### `acp:load-session`

加载单个历史会话的全量消息。

**Payload:**

```json
{
  "type": "acp:load-session",
  "requestId": "string",
  "controllerId": "string",
  "sessionId": "string",
  "cwd": "string",
  "platformSessionId": "string"
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `acp:load-session` Socket.IO 事件（含 `requestId`, `sessionId`, `cwd`, 可选 `platformSessionId`）
3. 等待 `acp:load-session:result`（300s 超时）
4. 回放终端事件经 `acp:load-session:terminal-update/output` 上报；`acp:load-session:complete` 后按 `platformSessionId` 持久化到 `sessionterminals`
5. 成功时：缓存结果到 Redis `acp:load-session:{requestId}`（TTL 300s）
6. 失败时：缓存空结果

#### `git:check`

检测指定路径是否为合法 Git 仓库并获取分支信息。

**Payload:**

```json
{
  "type": "git:check",
  "requestId": "string",
  "controllerId": "string",
  "path": "string"
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:check` Socket.IO 事件（含 `requestId`, `path`）
3. 等待 `git:check:result`（30s 超时）
4. 成功时：缓存结果到 Redis `git:check:{requestId}`（TTL 60s）
5. 同时缓存分支列表到 `git:branches:{controllerId}:{pathMd5}`（TTL 60s）
6. 失败时：缓存空结果

#### `git:init`

在指定目录初始化 Git 仓库，并设置默认分支为 `main`。

**Payload:**

```json
{
  "type": "git:init",
  "requestId": "string",
  "controllerId": "string",
  "path": "string"
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:init` Socket.IO 事件（含 `requestId`, `path`）
3. 等待 `git:init:result`（30s 超时）
4. 成功时：清理 `git:branches:{controllerId}:{pathMd5}` 缓存
5. 失败时：缓存空结果到 Redis `git:init:{requestId}`（TTL 30s）

#### `fs:mkdir`

在指定父目录下创建文件夹。

**Payload:**

```json
{
  "type": "fs:mkdir",
  "requestId": "string",
  "controllerId": "string",
  "parentPath": "string",
  "folderName": "string"
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `fs:mkdir` Socket.IO 事件（含 `requestId`, `parentPath`, `folderName`）
3. 等待 `fs:mkdir:result`（30s 超时）
4. 成功时：返回 `name` + `path`
5. 失败时：缓存空结果到 Redis `fs:mkdir:{requestId}`（TTL 30s）

#### `git:worktree:add`

为指定 Git 仓库创建 Worktree。

**Payload:**

```json
{
  "type": "git:worktree:add",
  "requestId": "string",
  "controllerId": "string",
  "repoPath": "string",
  "worktreePath": "string",
  "branch": "string",
  "committer": {
    "name": "string",
    "email": "string",
    "coAuthorName": "string?",
    "coAuthorEmail": "string?"
  }
}
```

> `committer` 为可选字段（缺省 = 不写 Worktree 身份、沿用容器级 bot）；`coAuthor*` 成对出现时启用共同作者 trailer。旧版本控制器忽略未知字段 `committer`/`coAuthor*` → 优雅降级，不报错。

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:worktree:add` Socket.IO 事件（含 `requestId`, `repoPath`, `worktreePath`, `branch`, 可选 `committer`）
3. 等待 `git:worktree:add:result`（30s 超时）
4. 成功时：缓存结果到 Redis `git:worktree:add:{requestId}`（TTL 60s）
5. 失败时：缓存空结果

#### `git:worktree:coauthor`

同步已有 Worktree 的共同作者配置（不改变作者身份）。

**Payload:**

```json
{
  "type": "git:worktree:coauthor",
  "requestId": "string",
  "controllerId": "string",
  "worktreePath": "string",
  "coAuthor": {
    "name": "string",
    "email": "string"
  }
}
```

> `coAuthor` 缺省 = 关闭共同作者（仅清理本平台写入的受管配置）。旧版本控制器忽略该事件 → 已有 Worktree 保持创建时配置。

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:worktree:coauthor` Socket.IO 事件（含 `requestId`, `worktreePath`, 可选 `coAuthor`）
3. 启用共同作者时 agent-api 等待结果（2s 超时，best-effort）后再下发 `acp:start`；关闭时只尽力下发清理，不等待
4. 成功/失败均缓存结果到 Redis `git:worktree:coauthor:{requestId}`（TTL 60s）

#### `git:worktree:remove`

移除指定 Worktree。

**Payload:**

```json
{
  "type": "git:worktree:remove",
  "requestId": "string",
  "controllerId": "string",
  "repoPath": "string",
  "worktreePath": "string"
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:worktree:remove` Socket.IO 事件（含 `requestId`, `repoPath`, `worktreePath`）
3. 等待 `git:worktree:remove:result`（30s 超时）
4. 成功时：缓存结果
5. 失败时：缓存空结果

#### `git:status`

检测指定路径的 Git 工作区状态（additive 增强；存量清理链路只读 `isClean`）。

**Payload:**

```json
{
  "type": "git:status",
  "requestId": "string",
  "controllerId": "string",
  "path": "string",
  "baseBranch": "string?"
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:status` Socket.IO 事件（含 `requestId`, `path`, 可选 `baseBranch`）
3. 等待 `git:status:result`（30s 超时）
4. 成功时：缓存结果到 Redis `git:status:{requestId}`（TTL 60s）
5. 失败时：缓存空结果

#### `git:commit`

在指定路径执行 Git 提交（additive 扩展；`stageAll` 缺省 `true` 保持存量全量暂存语义）。

**Payload:**

```json
{
  "type": "git:commit",
  "requestId": "string",
  "controllerId": "string",
  "path": "string",
  "message": "string",
  "stageAll": true,
  "committer": {
    "name": "string",
    "email": "string",
    "coAuthorName": "string?",
    "coAuthorEmail": "string?"
  }
}
```

**服务端行为：**

1. 查找 controller socket
2. 发送 `git:commit` Socket.IO 事件（含 `requestId`, `path`, `message`, 可选 `stageAll` / `committer`）
3. 等待 `git:commit:result`（30s 超时）
4. 成功时：缓存结果到 Redis `git:commit:{requestId}`（TTL 60s）
5. 失败时：缓存空结果

#### `git:diff`

三维度差异取数。

**Payload:**

```json
{
  "type": "git:diff",
  "requestId": "string",
  "controllerId": "string",
  "path": "string",
  "scope": "WORKING_TREE | VS_BASE | CHECKPOINT_RANGE",
  "filePath": "string?",
  "staged": "boolean?",
  "baseBranch": "string?",
  "fromRef": "string?",
  "toRef": "string|null?"
}
```

**服务端行为：** 查找 controller socket → 发送 `git:diff` → 等待 `git:diff:result`（30s 超时）→ 缓存结果到 Redis `git:diff:{requestId}`（TTL 60s）。

#### `git:stage`

暂存 / 取消暂存文件。

**Payload:** `{type:'git:stage', requestId, controllerId, path, paths: string[], staged: boolean}`

**服务端行为：** 发送 `git:stage` → 等待 `git:stage:result`（30s 超时）→ 缓存 `git:stage:{requestId}`（TTL 60s）。

#### `git:push`

推送当前分支（无 force 面）。

**Payload:** `{type:'git:push', requestId, controllerId, path, remote?, branch?, setUpstream?}`

**服务端行为：** 发送 `git:push` → 等待 `git:push:result`（30s 超时）→ 缓存 `git:push:{requestId}`（TTL 60s）。

#### `git:pr`

`gh` 回退创建 / 查看 PR。

**Payload:** `{type:'git:pr', requestId, controllerId, path, action:'create'|'view', title?, body?, baseBranch?, draft?}`

**服务端行为：** 发送 `git:pr` → 等待 `git:pr:result`（30s 超时）→ 缓存 `git:pr:{requestId}`（TTL 60s）。

### 3.25 `fs:read-file`（Server → Controller）

请求读取文件内容（文本，限量截断）。用于会话内容预览与 Review 的文件内容拉取。

**Payload:**

```json
{
  "requestId": "string",
  "path": "string",
  "maxBytes": 524288
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string` | 是 | 文件绝对路径 |
| `maxBytes` | `number` | 否 | 读取上限；缺省 512 KiB、硬上限 2 MiB（超出钳制为 2 MiB） |

**约束：**

- 路径白名单与 `fs:remove-dir`（§3.18）同口径：仅允许该 Controller 已注册/活跃会话持有的工作区（cwd / worktree）范围内路径及其子路径，拒绝越界（`..` 逃逸、绝对路径出域）；符号链接经 `realpath` 解析后再校验。
- 前 8 KiB 内检出 NUL 字节判为二进制：`success: false, error: 'binary file'`。
- 超过 `maxBytes` 截断返回 `truncated: true`，`sizeBytes` 为文件原始大小。
- 错误文案白名单：`file too large` / `binary file` / `not found` / `permission denied`。

### 3.26 `fs:read-file:result`（Controller → Server）

返回文件内容。

**Payload:**

```json
{
  "requestId": "string",
  "success": true,
  "content": "string",
  "truncated": false,
  "sizeBytes": 1234,
  "error": "string"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 是否读取成功 |
| `content` | `string` | 成功时必填 | 文件内容（UTF-8） |
| `truncated` | `boolean` | 成功时必填 | 是否因 `maxBytes` 截断 |
| `sizeBytes` | `number` | 成功时必填 | 文件原始字节数 |
| `error` | `string` | 失败时必填 | 错误文案（白名单见 §3.25） |

**服务端行为：**

1. 查找 controller socket，发送 `fs:read-file` Socket.IO 事件（含 `requestId`, `path`, `maxBytes`）
2. 等待 `fs:read-file:result`（约 15s 超时）
3. 结果写入 Redis `fs:read-file:{requestId}`（TTL 60s），agent-api 轮询消费（与 `fs:browse` 同型）

### 3.27 `workflow-templates:scan`（Server → Controller）

请求扫描工作目录内固定子目录 `.zag/workflow/templates/` 下的工作流模板文件。用于「工作流模板项目持久化」：仓库为模板唯一事实源，平台侧不做持久化。

**Payload:**

```json
{
  "requestId": "string",
  "path": "string"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string` | 是 | 工作目录绝对路径；扫描固定子目录 `<path>/.zag/workflow/templates/` |

**约束：**

- 仅直读约定子目录，**不递归**，仅收集文件名以 `.json` 结尾的常规文件（符号链接按 `stat` 为常规文件才读取；指向目录/设备的条目跳过）。
- 目录不存在视为空列表（`success: true`）；目录读取权限失败返回 `success: false, error: 'permission denied'`。
- 数量与体积上限：最多 20 个文件（按文件名 `localeCompare` 排序后取前 20，超出 `truncated: true`）；单文件 >128 KiB 该文件标记 `error: 'file too large'`（不读内容）；累计读取 >1 MiB 停止读取并 `truncated: true`。
- 错误文案白名单：`file too large` / `not found` / `permission denied`。
- 扫描事件**不**使用 `fs:browse`/`fs:read-file` 的会话路径白名单（检测发生在会话启动前），路径由服务端按已登记工作区下发；仅读不写、不执行。

### 3.28 `workflow-templates:scan:result`（Controller → Server）

返回模板文件列表与内容。

**Payload:**

```json
{
  "requestId": "string",
  "success": true,
  "templates": [
    { "fileName": "dev-flow.json", "content": "{}" },
    { "fileName": "broken.json", "error": "file too large" }
  ],
  "truncated": false,
  "error": "string"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 目录读取整体是否成功 |
| `templates` | `Array<{ fileName: string; content?: string; error?: string }>` | 成功时必填 | 逐文件结果；`error` 白名单见 §3.27 |
| `truncated` | `boolean` | 成功时必填 | 是否因数量/总量上限截断 |
| `error` | `string` | 失败时必填 | 整体失败原因（白名单见 §3.27） |

**服务端行为：**

1. 查找 controller socket，发送 `workflow-templates:scan` Socket.IO 事件（含 `requestId`, `path`）
2. 等待 `workflow-templates:scan:result`（约 15s 超时）
3. 结果写入 Redis `workflow-templates:scan:{requestId}`（TTL 60s），agent-api 轮询消费（500ms × 30 ≈ 15s 上限）；`templates` 非数组时按 `{ success: false }` 兜底落键

### 3.29 `knowledge-bases:scan`（Server → Controller）

请求扫描工作目录内三个来源的内建知识库：`.zag/knowledges/`、`docs/knowledges/` 与 `docs/` 的一层文件夹（来源 `docs-root`，跳过 `docs/knowledges` 容器目录）。用于「知识库支持在代码仓库中内建」：仓库为知识库唯一事实源，平台侧不落库、只读展示。

**Payload:**

```json
{
  "requestId": "string",
  "path": "string"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 请求 ID，用于匹配响应 |
| `path` | `string` | 是 | 工作目录绝对路径；扫描 `<path>/.zag/knowledges/`、`<path>/docs/knowledges/` 与 `<path>/docs/` 的一层文件夹 |

**约束：**

- 仅直读三个约定来源；知识库发现**不递归**（仅来源目录的直接子文件夹），子文件夹内存在常规文件 `knowledge-base.json` 才识别为一个知识库（`knowledge-base.json` 为目录或符号链接指向目录时不识别）。`docs-root` 来源扫描 `<path>/docs/` 的直接子文件夹，跳过 `knowledges` 目录（该目录是 `docs` 来源的容器）；三个来源的同名知识库文件夹互不覆盖。
- 库内文档**递归**收集 `.md` 常规文件（扩展名按小写比较）；符号链接按 `stat` 判定为常规文件才读取，指向目录/设备或悬空的链接跳过；文档 `path` 为库内相对 POSIX 路径。
- 目录不存在（ENOENT / ENOTDIR）视为空列表（`success: true`，对应来源空列表）；读取权限失败返回 `success: false, error: 'permission denied'`。
- 数量与体积上限：每个文件夹的直接子项（目录与文件合计，来源目录层与库内每一目录层同样生效）按名称 `localeCompare` 排序取前 1000，超出部分不遍历并置位截断（库内截断上浮到知识库 `truncated:true`，来源目录层截断置来源 `truncated:true`，整体 `truncated` 为任一来源截断）；`knowledge-base.json` >1 MiB 该库标记 `error: 'file too large'`（不解析 schema、不读库内文档）；单文档 >1 MiB 该文档标记 `error: 'file too large'`（不读内容，仍返回该文档条目）；**无**每库文档数、每来源知识库数与内容累计总量限制。
- 错误文案白名单：`file too large` / `not found` / `permission denied`。
- 扫描事件**不**使用 `fs:browse`/`fs:read-file` 的会话路径白名单（检测可发生在会话启动前），路径由服务端按已登记工作区下发；仅读不写、不执行。

### 3.30 `knowledge-bases:scan:result`（Controller → Server）

返回三个来源目录下的知识库列表与文档内容。旧版控制器可能只返回 `zag` / `docs` 两项；消费方对缺失来源按空列表处理。

**Payload:**

```json
{
  "requestId": "string",
  "success": true,
  "sources": [
    {
      "source": "zag",
      "knowledgeBases": [
        {
          "folder": "team-rules",
          "schema": "{ \"name\": \"团队规范\" }",
          "documents": [
            { "path": "guides/git.md", "content": "---\ntitle: Git 规范\n---\n# ..." }
          ],
          "truncated": false
        },
        { "folder": "broken", "error": "file too large" }
      ],
      "truncated": false
    },
    { "source": "docs", "knowledgeBases": [], "truncated": false },
    { "source": "docs-root", "knowledgeBases": [], "truncated": false }
  ],
  "truncated": false,
  "error": "string"
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `requestId` | `string` | 是 | 对应的请求 ID |
| `success` | `boolean` | 是 | 三个来源目录读取整体是否成功 |
| `sources` | `Array<{ source: 'zag' \| 'docs' \| 'docs-root'; knowledgeBases: Array<KnowledgeBaseEntry>; truncated: boolean }>` | 成功时必填 | 逐来源结果；`source` 标识来源（`zag`=`.zag/knowledges/`、`docs`=`docs/knowledges/`、`docs-root`=`docs/` 一层文件夹）；旧版控制器可只返回前两项 |
| `sources[].knowledgeBases[].folder` | `string` | 是 | 知识库文件夹名（来源目录的直接子目录；`docs-root` 为 `docs/` 的直接子目录，不含 `knowledges`） |
| `sources[].knowledgeBases[].schema` | `string` | 否 | `knowledge-base.json` 原文（≤1 MiB） |
| `sources[].knowledgeBases[].documents` | `Array<{ path: string; content?: string; error?: string }>` | 否 | 库内 `.md` 文件（递归）；`path` 为库内相对 POSIX 路径；读取失败或超限该文档附 `error` 并保留条目（不读内容） |
| `sources[].knowledgeBases[].truncated` | `boolean` | 否 | 该库是否因单文件夹直接子项超 1000 截断 |
| `sources[].knowledgeBases[].error` | `string` | 否 | 该库整体失败原因（白名单见 §3.29） |
| `sources[].truncated` | `boolean` | 是 | 该来源是否因单文件夹直接子项超 1000 截断 |
| `truncated` | `boolean` | 是 | 是否有任一来源被截断 |
| `error` | `string` | 失败时必填 | 整体失败原因（白名单见 §3.29） |

**服务端行为：**

1. 查找 controller socket，发送 `knowledge-bases:scan` Socket.IO 事件（含 `requestId`, `path`）
2. 等待 `knowledge-bases:scan:result`（约 30s 超时）
3. 结果写入 Redis `knowledge-bases:scan:{requestId}`（TTL 60s），agent-api 轮询消费（500ms × 60 ≈ 30s 上限）；`sources` 非数组时按 `{ success: false, sources: [], truncated: false, error: 'not found' }` 兜底落键

---

### 3.27 `git:checkpoint:*`（轮次快照与回滚）

#### `git:checkpoint:created`（Controller → Server，自动上报）

每轮 prompt 执行前捕获成功后上报（非 Git / 超时 / 异常静默不上报）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `path` | `string` | 是 | 捕获工作目录（`worktreePath ?? cwd`） |
| `turnSeq` | `number` | 是 | 会话内单调递增轮次序号 |
| `commitSha` | `string` | 是 | 快照提交 sha |
| `treeSha` | `string` | 是 | 快照树 sha |
| `baseHeadSha` | `string \| null` | 是 | 捕获时 HEAD |
| `changedFilesCount` | `number` | 是 | 快照相对 base 的变更文件数 |
| `partial` | `boolean` | 是 | 是否存在超限跳过文件 |
| `skippedPaths` | `string[]` | 否 | 被跳过文件路径（平台仅展示；完整清单在 commit trailer） |
| `turnMessageId` | `string` | 否 | 对应 input 消息平台 id（来自 `checkpointTurnId`） |

服务端行为：controller-api 校验会话存在 → Redis **`session:checkpoint:ingest`** `{ sessionId, event:'created', checkpoint:{...} }`（**不经 session-sse**）→ agent-api `checkpoint-subscriber` 幂等落库（`{sessionId, turnSeq}` unique，仅首插者生效）→ 按 `turnMessageId` 回写 `AcpMessage.checkpointId` → **仅首插者**二次发布含 `checkpoint.id` 的 `created` 信封至 Redis `session:checkpoint` → session-sse 转发 SSE `checkpoint:changed`。

#### `git:checkpoint:preview` / `git:checkpoint:preview:result`

| 方向 | 载荷 |
|---|---|
| Server → Controller | `{ requestId, sessionId, path, treeSha, commitSha, baseHeadSha }` |
| Controller → Server | `{ requestId, success, files:[{path, changeType}], modifiedCount, addedCount, deletedCount, partial, skippedPaths, headAdvanced, commitsSince, error? }` |

控制器以临时索引构建「当前磁盘树（含 untracked，遵循 `.gitignore`）」并与目标 `treeSha` 做 `diff-tree`；`skippedPaths` 从目标快照 commit trailer `zag-skipped:` 读取；`headAdvanced` / `commitsSince` 由 `baseHeadSha` 与当前 HEAD 求得。结果键 `git:checkpoint:preview:{requestId}`（EX 60）。

#### `git:checkpoint:revert` / `git:checkpoint:revert:result`

| 方向 | 载荷 |
|---|---|
| Server → Controller | `{ requestId, sessionId, path, treeSha, commitSha, baseHeadSha, skippedPaths?, skipPreRevert? }` |
| Controller → Server | `{ requestId, success, preRevert?: { turnSeq, commitSha, treeSha, baseHeadSha, changedFilesCount, partial }, revertedFileCount?, error? }` |

五步还原：① pre-revert 保护快照（`skipPreRevert: true` 跳过——失败兜底/undo 复用不再生多余 ref）→ ② 临时索引 `read-tree <treeSha>` + `checkout-index` 写出目标文件 → ③ 显式删除清单（tracked 且不在目标树）→ ④ 清理目标树不存在的 untracked（②③④ 全程排除 `skippedPaths`，逐路径 `realpath` 边界校验）→ ⑤ 真实索引 `reset --mixed` 回当前 HEAD。全程不移动 HEAD/不产生提交；失败回执 `success=false` 并恢复至还原起点。结果键 `git:checkpoint:revert:{requestId}`（EX 60）。

#### `git:checkpoint:prune` / `git:checkpoint:prune:result`

| 方向 | 载荷 |
|---|---|
| Server → Controller | `{ requestId, sessionId, path, keep: number, preserveTurnSeqs?: number[] }` |
| Controller → Server | `{ requestId, success, prunedCount, error? }` |

`keep=0` 全清；`preserveTurnSeqs` 为撤销窗口内 pre-revert 的 `turnSeq`，控制器跳过。结果键 `git:checkpoint:prune:{requestId}`（EX 60）。

#### Redis 频道（双频道隔离）

| 通道 | 载荷 | 语义 |
|---|---|---|
| `session:checkpoint:ingest` | `{ sessionId, event:'created', checkpoint:{...} }` | controller-api → agent-api 上报落库专用；**不经 session-sse** |
| `session:checkpoint` | `{ sessionId, event:'created'\|'reverted'\|'undone'\|'rebuild-failed', checkpoint?, preRevertCheckpointId?, revertedMessageIds?, error? }` | **仅 agent-api 发布**、session-sse 订阅回环；`created` 仅转发含 `checkpoint.id` 的已落库信封 |

---

### 3.31 `github:tracker` / `github:tracker:result`（Server → Controller / Controller → Server，只读 GitHub Tracker 命令族）

应用内 GitHub Issue / PR 面板在平台 GitHub App 未授权目标仓库且具备工作目录/会话上下文时，
经既有 `session:command` → controller-api → 控制器 Socket.IO → Redis 结果键模式执行**只读**查询，
不新增 SSE 通道、不落库、不写入本地仓库/磁盘、不向 GitHub 发起任何写请求。

#### 3.31.1 请求载荷（`session:command` / `github:tracker`）

`session:command` 消息与转发到控制器的 Socket.IO 事件名 `github:tracker` 的载荷严格白名单：

| 字段 | 类型 | 必填 | 形态/范围与语义 |
|---|---|---|---|
| `type` | string | 是（session:command / 事件载荷） | 固定 `github:tracker`（控制器 handler 允许并忽略该信封字段） |
| `requestId` | string | 是 | 每次请求唯一；关联结果键 `github:tracker:{requestId}` 与回执 |
| `controllerId` | string | 是 | 目标控制器 id（controller-api 解析 `Controller.findById` 与在线 socket） |
| `path` | string | 是 | 服务端已校验的工作目录/会话路径；非空、长度 ≤4096；控制器侧用作 `cwd` 并校验仓库一致 |
| `action` | string | 是 | `issue_list` \| `issue_detail` \| `pr_list` \| `pr_detail` \| `check_log` \| `label_list` |
| `repoFullName` | string | 是 | `owner/repo`（正则 `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$`）；与 `path` 的 origin 归一仓库一致（大小写不敏感） |
| `number` | number | 视 action | Issue/PR 编号；正整数；`issue_detail` / `pr_detail` 必填 |
| `state` | string | 否 | `open` \| `closed` \| `all`（小写；列表 action 有效） |
| `labels` | string[] | 否 | Issue 标签筛选（AND 语义）；最多 10 项，每项 trim 后非空且长度 ≤50 字符 |
| `page` | number | 否 | 整数 `1..1000`（controller-api / handler 校验此范围） |
| `perPage` | number | 否 | 整数 `1..50` |
| `checkRunId` | string | `check_log` 条件必填 | Check Run id 字符串；trim 后非空、长度 ≤128、字符集 `[A-Za-z0-9_.:-]+` |
| `jobId` | string \| number | `check_log` 条件必填 | Actions Job id；1~30 位纯数字字符串或正整数值（转发时归一为字符串） |
| `runId` | string \| number | 否 | Actions Run id；同 `jobId` 形态（转发时归一为字符串） |
| `_meta` | object | 否 | 平台 W3C Trace Context 保留位（§7.1），消费者必须容忍缺失 |

- `action=check_log` 必须至少提供 `checkRunId` 或 `jobId` 之一，否则拒绝。
- `action=label_list` 不新增任何载荷字段（仅使用 `type`/`requestId`/`controllerId`/`path`/`action`/`repoFullName`/`_meta`），
  不要求也不消费 `number`/`state`/`labels`/`page`/`perPage`/`checkRunId`/`jobId`/`runId`；若携带上述白名单字段由执行侧忽略不消费。
- 控制器/中继必须拒绝未知字段或非法/越界值：controller-api 不抛未处理异常，直接写结果键
  `{success:false, code:'INVALID_PAYLOAD', error:'invalid payload'}`；agent-controller 返回同码。
- controller-api 在 `start(io)` 未注入、控制器不存在/离线或 socket 不存在时，不转发并即时写
  `{success:false, code:'GH_UNAVAILABLE', error:'github cli unavailable'}` 到结果键。

#### 3.31.2 只读与安全约束

- 控制器 handler 仅执行固定只读 `gh` 子命令/API（`issue list/view`、`pr list/view`、`api graphql` 只读 reviewThreads、
  `api repos/.../check-runs/...`、`api repos/.../actions/jobs/.../logs`、`label list`）；全部通过 `execFile('gh', argv)` 参数数组调用，
  **禁止 `shell:true`、字符串拼接命令或执行任意用户输入命令**。
- `label_list` 固定只读 argv：`gh label list --repo <repoFullName> --limit 501 --json name,color,description --sort name --order asc`；
  解析 stdout JSON 数组后过滤非法项（非对象/空名/名称超 50 Unicode 字符）、颜色归一（6 位十六进制小写，否则 `null`）、
  描述 trim 并 UTF-8 安全截断至 ≤200 字符（带 `…（已截断）` 标注）、按名称大小写不敏感去重保留首次、按名称升序稳定排序，
  仅保留前 500 项，`truncated = 解析数组长度 > 500`；返回 `{ items, truncated }`。解析失败/非数组 → `GH_UNAVAILABLE`。
- 单次 `gh` 调用超时 10,000 ms、stdout 上限 1 MiB；不写 GitHub、不创建/修改 PR/Issue/Check Run、
  不写磁盘/不改本地仓库/不基于 `path` 之外仓库读取。
- 每次请求先执行 `git remote get-url origin`（`cwd=path`，同样超时/上限约束）并归一为仅 `github.com` 的
  `owner/repo`（大小写不敏感）与请求 `repoFullName` 比较；origin 缺失、非 `github.com` 或仓库不一致 → `INVALID_PAYLOAD`，
  绝不读取其他仓库。
- 结果、Redis 值、日志与错误文案均不得包含 token/Authorization/环境变量/原始 `gh` stdout·stderr/完整日志正文/
  内部本地路径；错误统一映射为固定安全短语（见 3.31.3）。handler/relay 日志仅含 `requestId`、`controllerId`、`action`、
  `code`、`success`、`durationMs` 等安全字段。
- `check_log` 仅保留 UTF-8 安全尾部窗口 ≤8192 字节，前缀加 `…（日志前部已截断）\n`，并返回
  `truncated:boolean` 与 `source:'job_logs'|'check_run'`；日志不可得/404/无 job 日志时成功返回 `{text:null, truncated:false, source:'check_run'}`，
  由 agent-api 降级为 Check output 摘要，不阻塞回传。

#### 3.31.3 结果事件与 Redis 结果键（`github:tracker:result`）

控制器回执 Socket.IO 事件 `github:tracker:result`，载荷：

```json
{
  "requestId": "ght_...",
  "success": true,
  "data": { "items": [], "page": 1, "perPage": 20, "hasMore": false }
}
```

失败载荷：

```json
{
  "requestId": "ght_...",
  "success": false,
  "code": "GH_SCOPE_INSUFFICIENT",
  "error": "github scope insufficient"
}
```

- `code` 枚举固定为：`GH_UNAVAILABLE` \| `GH_SCOPE_INSUFFICIENT` \| `GH_RATE_LIMITED` \| `GH_NOT_FOUND` \| `INVALID_PAYLOAD`。
  仅有 `GH_RATE_LIMITED` 可携带非负整数 `retryAfterSeconds`（来源 `Retry-After`）。
- controller-api `handleTrackerResult` 仅保留 `{success, data?, code?, error?, retryAfterSeconds?}`：忽略控制字段/未知字段；
  `success:true` 的 `data` 必须为 object/array（或省略），序列化后 >1 MiB 或非法形态归一为 `INVALID_PAYLOAD`；
  失败时未知 `code` 归一为 `GH_UNAVAILABLE`，`error` 不透传原始文本，由 code 映射固定安全文案：
  `GH_UNAVAILABLE→github cli unavailable`、`GH_SCOPE_INSUFFICIENT→github scope insufficient`、
  `GH_RATE_LIMITED→github rate limited`、`GH_NOT_FOUND→github not found`、`INVALID_PAYLOAD→invalid payload`。
- controller-api 将净化后的 JSON 写入 Redis 键 `github:tracker:{requestId}`，固定 `EX 60`；不写库、不记正文。
- agent-api 轮询读取该键并在读取后 `DEL`；等待上限约 12s，超时归一 `GITHUB_GH_UNAVAILABLE`；
  非法 JSON/结构按 `GITHUB_UPSTREAM_ERROR`，失败结果不写缓存。
- `gh` 错误分类：可执行文件缺失/未登录/超时/被终止/非零退出 → `GH_UNAVAILABLE`；401/认证失败按未登录归
  `GH_UNAVAILABLE`；403/权限/scope → `GH_SCOPE_INSUFFICIENT`；429/rate limit → `GH_RATE_LIMITED`；
  404/不存在 → `GH_NOT_FOUND`；若失败=GH_NOT_FOUND 在 agent-api 按 action 映射为 `GITHUB_ISSUE_NOT_FOUND` /
  `GITHUB_PR_NOT_FOUND` / `GITHUB_REPO_NOT_AUTHORIZED`（列表/仓库上下文）。

各 action 的 `data` 形态（与 `contracts/github.graphql` 读模型字段一致，省略 `source/fetchedAt`，由 agent-api 补齐）：

| action | `data` 形态 |
|---|---|
| `issue_list` | `{items: RepoIssueSummary[], page, perPage, hasMore}` |
| `issue_detail` | `{repoFullName, issue: RepoIssueSummary, body, comments: RepoIssueComment[], commentsTruncated}` |
| `pr_list` | `{items: RepoPullRequestSummary[], page, perPage, hasMore}` |
| `pr_detail` | `{repoFullName, pullRequest, body, additions, deletions, changedFiles, commits, comments, reviewThreads, checkRuns, reviewThreadsTruncated, checkRunsTruncated}`（无 `commentsTruncated`） |
| `check_log` | `{text: string \| null, truncated: boolean, source: 'job_logs' \| 'check_run'}` |
| `label_list` | `{items: RepoIssueLabel[], truncated: boolean}`（`source` / `fetchedAt` 由 agent-api 补齐） |

- `pr_detail` 的 `comments` 按时间升序、最多 100 条；`reviewThreads` 最多 100 条、`comments` 升序、`body` 取首条评论正文；
  `checkRuns` 最多 100 条，失败类结论（`FAILURE/CANCELLED/TIMED_OUT/ACTION_REQUIRED/STARTUP_FAILURE`）优先、
  同组按 `completedAt` 降序再按名称升序，`failureExcerpt` 为 output summary/text 的 UTF-8 ≤2048 字节有界摘录并带截断标注。

#### 3.31.4 双向协议测试与共享 fixture

`contracts/fixtures/github-tracker-protocol.json` 为跨端唯一协议夹具：controller-api 中继单测、
agent-controller handler 单测、tests/api 集成套件均直接读取同一份 `requests` / `results` / `errors` /
`handlerExpectations` / `largeLogTail` 口径（含 `label_list` 请求/结果/固定 argv 样例），禁止各自复制 mock 载荷；任何字段、范围、错误码、安全文案或
日志尾部约定变更必须同步更新本详节与 fixture。


## 4. SSE 协议（agent-api → 前端）

SSE 端点定义见 `agent-session.openapi.yaml`。

### 4.1 事件格式

#### `status` 事件

Session 状态变更时推送。恢复操作失败时携带 `error` 字段。Session 创建/恢复成功时携带 `modes`、`currentModeId`、`currentModel` 信息。

**Payload:**

```json
{
  "type": "status",
  "data": {
    "sessionId": "string",
    "status": "creating | connecting | idling | running | disconnected | ended",
    "error": "string | null",
    "modes": [
      {
        "id": "code",
        "name": "Code",
        "description": "Write and edit code"
      }
    ] | null,
    "currentModeId": "string | null",
    "currentModel": {
      "id": "string",
      "name": "string",
      "provider": "string | null"
    } | null,
    "availableModels": [
      {
        "id": "string",
        "name": "string",
        "provider": "string | null"
      }
    ] | null,
    "currentModelId": "string | null",
    "providerAccessMode": "protocol | file-sync | fallback | null"
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `status` | `string` | 是 | 当前状态 |
| `error` | `string` | 否 | 仅在 resume 失败时携带 |
| `modes` | `AgentMode[]` | 否 | 可用工作模式列表，Session 创建/恢复成功后携带 |
| `currentModeId` | `string` | 否 | 当前工作模式 ID |
| `currentModel` | `AgentModelInfo` | 否 | 当前 LLM 模型信息 |
| `availableModels` | `AgentModel[]` | 否 | 可用 LLM 模型列表，Session 创建/恢复成功后携带 |
| `currentModelId` | `string` | 否 | 当前 LLM 模型 ID |
| `initialConfigError` | `object` | 否 | 初始模式/模型确认失败信息（`{ modeId?, modelId?, error, at }`；确认全部生效时缺省，见 §2.39） |
| `requiresAction` | `boolean` | 否 | 运行时是否处于等待用户交互阻塞态（对应 ACP v2 `state_update` 的 `requires_action`；`Session.status` 仍保持 `running` 以向后兼容；PTY_CLI 关注态为 `true`） |
| `protocolVersion` | `1 \| 2` | 否 | 当前会话协商的 ACP 协议版本 |
| `promptCompleted` | `boolean` | 否 | 仅在 `running \| requires_action → idle` 边沿触发完成当前轮次时为 `true`（PTY_CLI Hook `idle` 由 running/关注态转入同样携带） |
| `protocolMode` | `'ACP' \| 'PTY_CLI'` | 否 | 会话运行形态（PTY_CLI 状态事件携带 `PTY_CLI`，旧消费者忽略） |
| `cliAttention` | `{ seq: number; message: string \| null } \| null` | 否 | PTY_CLI 终端 CLI 关注态快照（`needs_attention` 非空，其余 `null`） |
| `cliAttentionEdge` | `'entered' \| 'left'` | 否 | 关注态边沿（首次进入 `entered`，离开 `left`；同态重复缺省） |
| `promptStarted` | `boolean` | 否 | 进入 `running` 边沿（非 running → running）时为 `true` |

#### `message` 事件

实时消息推送；子会话消息与主会话消息共用本事件，通过 `subagentId` / `subagentPath` 区分归属。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | 是 | 消息 ID |
| `sessionId` | `string` | 是 | Session ID |
| `direction` | `string` | 是 | `input` / `output` |
| `type` | `string` | 是 | 消息类型 |
| `content` | `JSON` | 是 | 消息内容 |
| `messageId` | `string` | 否 | ACP 消息 ID |
| `subagentId` | `string` | 否 | 归属子会话 id；缺省/null = 主会话流 |
| `subagentPath` | `string[]` | 否 | 归属节点层级路径（根→自身） |
| `createdAt` | `string` | 是 | 创建时间（ISO 8601） |

#### `checkpoint:changed` 事件

轮次快照落库与回滚结果（仅 `session:checkpoint` 回环频道；`created` 仅转发含 `checkpoint.id` 的已落库信封，原始 ingest 事件不透传前端）。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `event` | `created \| reverted \| undone \| rebuild-failed` | 是 | 事件形态 |
| `checkpoint` | `SessionCheckpoint` | `created` 必填 | 已落库全量信封（含 `id`） |
| `preRevertCheckpointId` | `string` | `reverted` / `rebuild-failed` | 回滚前保护快照 id |
| `revertedMessageIds` | `string[]` | `reverted` | 受影响消息 id（含目标轮次 input；前端局部 patch） |
| `error` | `string` | `rebuild-failed` | 重建失败原因 |

#### `subagents` 事件

连接初态全量子会话树快照（顺序：`history` → `status` → `subagents`）。**恒发**；`data: []` 表示无原生子会话，前端据此降级启发式 `SubAgentCard`。

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `id` | `string` | 是 | 节点 ID |
| `sessionId` | `string` | 是 | Session ID |
| `subagentId` | `string` | 是 | ACP 子会话 id |
| `parentSubagentId` | `string` | 否 | 父节点（null = 主会话直接子节点） |
| `path` | `string[]` | 是 | 根→自身 subagentId 链（含自身） |
| `title` / `description` | `string` | 否 | patch 语义，可空 |
| `state` | `string` | 否 | `running` / `requires_action` / `idle`；可空（占位节点） |
| `stopReason` | `string` | 否 | 终态原因 |
| `cancelSupported` | `boolean` | 是 | 是否允许 `session/cancel` |
| `toolCallId` | `string` | 否 | 父会话流锚点 |
| `startedAt` / `endedAt` / `updatedAt` | `string` | 是/否/是 | ISO 8601 |

#### `subagent` 事件

运行期子会话节点快照增量 upsert（按 `subagentId` 去重）；`data` 结构同 `subagents` 单节点。

#### `mode:changed` 事件

工作模式切换成功后推送。

**Payload:**

```json
{
  "type": "mode:changed",
  "data": {
    "sessionId": "string",
    "modeId": "string"
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `modeId` | `string` | 是 | 切换后的新模式 ID |

#### `model:changed` 事件

LLM 模型切换成功后推送。

**Payload:**

```json
{
  "type": "model:changed",
  "data": {
    "sessionId": "string",
    "modelId": "string"
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | Session ID |
| `modelId` | `string` | 是 | 切换后的新模型 ID |

#### `session_interaction` 事件

会话交互（Elicitation / Permission）创建或收敛为终态时推送（用户级 SSE，`GET /api/user/stream`）。
前端按 `sessionId` 命中当前打开会话则 refetch `sessionInteractions`；工作流实例页收到任意事件触发实例查询 refetch。

**Payload:**

```json
{
  "type": "session_interaction",
  "data": {
    "sessionId": "string",
    "interactionId": "string",
    "kind": "ELICITATION | PERMISSION",
    "status": "PENDING | ACCEPTED | DECLINED | CANCELLED | EXPIRED | FAILED"
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `sessionId` | `string` | 是 | 会话 ID |
| `interactionId` | `string` | 是 | 平台交互 ID（= requestId；会话级兜底收敛时可能为空串） |
| `kind` | `string` | 是 | `ELICITATION` / `PERMISSION` |
| `status` | `string` | 是 | 变更后的状态；事件为提示，权威状态以 `sessionInteractions` 查询为准 |

#### `terminal:update` 事件

终端状态 patch upsert 后的归一化全量快照。首连不推（历史走 `sessionTerminals` 查询），仅订阅建立后的新事件。

**Payload:** `{ "type": "terminal:update", "data": { "sessionId": "string", "terminal": { "id": "string", "sessionId": "string", "terminalId": "string", "toolCallId": "string | null", "command": "string | null", "cwd": "string | null", "cols": 120, "rows": 40, "status": "RUNNING | EXITED", "exitCode": 0, "signal": "string | null", "cancelState": "NONE | PENDING | ACCEPTED | FAILED", "cancelable": true, "output": "<base64>", "outputTruncated": false, "outputBytes": 1234, "seq": 3, "createdAt": "ISO", "updatedAt": "ISO" } } }`

#### `terminal:output` 事件

终端增量输出批次（agent-api 侧 100ms 合并窗口后下发；`chunks` 为独立 base64 字节块，按到达序逐块解码拼接，禁止拼接后整体解码）。

**Payload:** `{ "type": "terminal:output", "data": { "sessionId": "string", "terminalId": "string", "seq": 3, "chunks": ["<base64>"], "droppedBytes": 0 } }`

断线重连/刷新：以 `sessionTerminals` 快照为基线，SSE 续流按 `seq` 水位衔接；缺口（`seq` 跳变或 `droppedBytes > 0`）时以最近一次快照重建并提示输出可能缺失。

#### `queue:changed` 事件

会话待发队列变更时推送。**全量快照语义**（非增量）：每次队列变更推送当前 `PENDING + DISPATCHING` 快照（≤20 条、KB 级摘要投影），消费方整体覆盖本地状态，天然抗乱序/丢事件（对齐 `plan:changed` 口径）。

**Payload:**

```json
{
  "type": "queue:changed",
  "data": {
    "sessionId": "string",
    "queuedPrompts": [
      {
        "id": "string",
        "sessionId": "string",
        "content": "string",
        "parts": [
          { "type": "text", "text": "补充说明" },
          { "type": "image", "data": null, "mimeType": "image/png", "name": "shot.png", "size": 482133 }
        ],
        "mode": "QUEUE",
        "status": "PENDING",
        "error": null,
        "createdAt": "ISO",
        "updatedAt": "ISO"
      }
    ]
  }
}
```

- **摘要投影**：非文本块（image/audio/resource/resource_link）的 `data` 恒为 `null`，仅保留 `type/mimeType/name/uri/description/size/title` 元数据；文本块 `text` 原样保留。完整 `data` 仅经 `queuedPrompt` 单条 Query 按需拉取。
- **触发点**：入队 / 编辑 / 删除 / 提升为 STEER / 派发认领（`DISPATCHING`）/ 派发成功移除 / 派发失败回退 / 派发终态取消 / Steering 超时。
- **连接初态**：不进 SSE 连接快照序列（维持 `history → status → subagents` 不变）；前端刷新恢复经 GraphQL `Session.queuedPrompts` 直读（同为摘要投影）。

#### `queue:error` 事件

队列内部链路错误（独立事件，**不复用** `session_error`——后者载荷固定 `{sessionId, configId, error}` 且前端按配置项设置失败渲染）。

**Payload:** `{ "type": "queue:error", "data": { "sessionId": "string", "queuedPromptId": "string | null", "kind": "dispatch_failed | steer_timeout", "message": "string" } }`

- **触发点**：派发连续失败终态（`dispatch_failed`，对应 `CANCELLED` + `error`）、Steering 二次超时放弃（`steer_timeout`，STEER 项保留在队首）。与 `queue:changed` 成对推送（错误事件 + 快照）。
- **前端消费口径**：按 `kind` 分流 toast（不写入 `configOptionError`）；`dispatch_failed` 项随快照移除/标记，`steer_timeout` 项保留展示「将随本轮结束优先发送」。

---

## 5. ACP JSON-RPC 协议（Controller ↔ OpenCode / Agent）

基于 `@agentclientprotocol/sdk` `2.12.0`（默认出口为 v1，`@agentclientprotocol/sdk/experimental/v2` 为 v2）。Controller 采用**单流双栈协商**：启动进程后首先以 `protocolVersion: 2` 发起 `initialize`（可通过环境变量 `ACP_MAX_PROTOCOL_VERSION=1` 强制降级为 `1`），根据对端返回的 `protocolVersion` 选择 `AcpV2Adapter` 或 `AcpV1Adapter`（两者均兼容；仅当返回非 `1`/`2` 等不支持版本时上报 `acp:protocol-version-mismatch`）。

### 5.1 传输层

- 传输方式：stdio
- 消息格式：JSON-RPC 2.0
- 消息分隔：换行符 `\n`
- 编码：UTF-8

### 5.2 核心方法

| 方法 | 方向 | 协议版本 | 说明 |
|------|------|----------|------|
| `initialize` | Client → Agent | v1 / v2 | 建立连接，协商版本和能力；v1 使用 `clientInfo`/`clientCapabilities`，v2 使用 `info`/`capabilities` |
| `session/new` | Client → Agent | v1 / v2 | 创建新会话（v2 默认进入 `idle`，除非后续收到 `state_update`） |
| `session/resume` | Client → Agent | v1 / v2 | 恢复已有会话；v2 原生支持 `replayFrom`（`AcpSessionBridge.resume()` 跳过全量回放避免重复；`AcpSyncBridge` 从头回放并以 `replay_complete` 为结束边界） |
| `session/load` | Client → Agent | v1 | 加载历史会话全量消息（v2 统一由 `session/resume(replayFrom)` 替代） |
| `session/prompt` | Client → Agent | v1 / v2 | 发送用户消息；v1 阻塞至 turn 结束返回 `stopReason`，v2 异步返回 `{ messageId }` 并由 `state_update` (`idle`) 通知 turn 结束 |
| `session/update` | Agent → Client | v1 / v2 | 通知进度更新（流式输出、v2 `state_update`、`replay_complete`、及 Phase 2 扩展变体） |
| `session/cancel` | Client → Agent | v1 / v2 | 取消当前前台操作（v2 下 Agent 同步发送 `$/cancel_request` 取消悬停审批/问询后发射 `state_update(idle, cancelled)`） |
| `terminal/cancel` | Client → Agent | v2 | 中止指定终端进程；仅当终端宣告 `capabilities.cancel` 时可发送；Agent 接受 ≠ 进程已停，终态由后续 `terminal_update.exitStatus` 确认；`-32602` 表示未知/已退出/不可取消 |
| `session/close` | Client → Agent | v1 / v2 | 关闭会话 |
| `providers/list` | Client → Agent | v2 | 查询 Agent 当前 Provider 清单（`experimental/v2` 不稳定面，适配器隔离） |
| `providers/set` | Client → Agent | v2 | 按 entry upsert Provider 路由配置（apiType/baseUrl/headers；模型清单与显示名经 `_meta` 透传） |
| `providers/disable` | Client → Agent | v2 | 禁用本次全量替换中缺失的 Provider |
| `session/set_mode` | Client → Agent | v1 | 切换工作模式（仅在 idling 时有效，旧 Agent 回退通道） |
| `session/set_config_option` | Client → Agent | v1 / v2 | 设置会话配置项（v2 参数为 `{ sessionId, configId, type: "id" \| "boolean" \| _ext, value }`） |
| `session/delete` | Client → Agent | v1 / v2 | 删除历史会话（需 agent 支持 `session.delete`） |
| `authenticate` | Client → Agent | v1 | 执行 Agent 认证（需 agent 返回 `authMethods`） |
| `logout` | Client → Agent | v1 | 登出 Agent 认证 |
| `auth/login` / `auth/logout` | Client → Agent | v2 | v2 认证登录与登出方法 |
| `session/list` | Client → Agent | v1 / v2 | 列出历史会话（cursor 分页） |
| `session/request_permission` | Agent → Client | v1 / v2 | 请求用户权限审批（v2 以 `subject: { type: "tool_call" \| "command" \| _ext }` 替代 v1 `toolCall`） |
| `tool_call/cancel` / `terminal/cancel` | Client → Agent | v2 | v2 取消单个工具调用或终端操作 |
| `elicitation/create` | Agent → Client | v1 / v2 | 请求用户结构化输入（form/url 模式） |
| `elicitation/complete` | Agent → Client | v1 / v2 | URL 模式 Elicitation 完成通知 |

### 5.3 消息示例

**initialize（v2 默认请求 / v1 降级参考）：**

Controller 代理不声明 `fs`/`terminal` 能力，文件系统和终端由 Agent 自身处理；v1 声明 `session.configOptions.boolean`（扩展字段）与 `elicitation.form`/`elicitation.url`；v2 使用 `info` 与 `capabilities` 字段，传入 `protocolVersion: 2`。

> 历史同步链路 `sync-bridge` 使用同一套能力声明；因同步进程无用户交互通道，其 `requestPermission` 与 `elicitation/create` 一律返回 `cancel` 并记录告警（声明 + 立即取消是合法降级）。

```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "initialize",
  "params": {
    "protocolVersion": 2,
    "info": {
      "name": "z-agent-gear",
      "version": "1.0.0"
    },
    "capabilities": {
      "elicitation": {
        "form": {},
        "url": {}
      },
      "session": {
        "configOptions": {
          "boolean": {}
        }
      }
    }
  }
}
```

**session/new:**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "method": "session/new",
  "params": {
    "cwd": "/home/user/project"
  }
}
```

**session/prompt:**

```json
{
  "jsonrpc": "2.0",
  "id": 3,
  "method": "session/prompt",
  "params": {
    "sessionId": "sess_abc123",
    "prompt": [
      {
        "type": "text",
        "text": "Hello, how are you?"
      }
    ]
  }
}
```

**session/set_mode:**

```json
{
  "jsonrpc": "2.0",
  "id": 5,
  "method": "session/set_mode",
  "params": {
    "sessionId": "sess_abc123",
    "modeId": "architect"
  }
}
```

**session/new 返回（扩展）:**

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "sessionId": "sess_abc123",
    "modes": [
      { "id": "code", "name": "Code", "description": "Write and edit code" },
      { "id": "architect", "name": "Architect", "description": "Design architecture" },
      { "id": "ask", "name": "Ask", "description": "Ask questions" },
      { "id": "debug", "name": "Debug", "description": "Debug issues" }
    ],
    "currentModeId": "code",
    "currentModel": {
      "id": "claude-sonnet-4-20250514",
      "name": "Claude Sonnet 4",
      "provider": "anthropic"
    }
  }
}
```

**current_mode_update（模式变更通知）:**

```json
{
  "jsonrpc": "2.0",
  "method": "session/update",
  "params": {
    "sessionId": "sess_abc123",
    "update": {
      "sessionUpdate": "current_mode_update",
      "modeId": "architect"
    }
  }
}
```

**session/update（流式输出）:**

```json
{
  "jsonrpc": "2.0",
  "method": "session/update",
  "params": {
    "sessionId": "sess_abc123",
    "update": {
      "sessionUpdate": "agent_message_chunk",
      "content": {
        "type": "text",
        "text": "I'm doing well, thanks!"
      }
    }
  }
}
```

---

## 6. 错误处理

### 6.1 ACP 事件错误码

| 错误码 | 说明 | 处理方式 |
|--------|------|---------|
| `ACP_NOT_AVAILABLE` | 控制器不支持 ACP | 前端提示升级控制器 |
| `ACP_SERVER_NOT_FOUND` | 指定的 ACP Server 不存在 | 前端提示选择其他 Server |
| `ACP_START_FAILED` | ACP 进程启动失败 | 前端提示检查 OpenCode 安装 |
| `ACP_TIMEOUT` | ACP 操作超时 | 前端提示重试 |
| `ACP_SESSION_NOT_FOUND` | Session 不存在 | 前端提示刷新页面 |
| `ACP_PROCESS_CRASHED` | ACP 进程异常退出 | Session 状态更新为 ended |
| `CONTROLLER_OFFLINE` | 控制器不在线，无法发送 acp:resume | 前端提示检查控制器连接 |
| `ACP_SESSION_EXPIRED` | ACP Session ID 已过期，无法恢复 | 前端提示创建新会话 |
| `WORKSPACE_PATH_INVALID` | 工作目录在控制器上已不存在 | 前端提示检查工作目录 |
| `WORKTREE_ADD_FAILED` | Git Worktree 创建失败 | 前端提示检查分支名是否冲突或名称是否合法 |
| `WORKTREE_REMOVE_FAILED` | Git Worktree 移除失败 | 前端提示手动检查 Worktree 状态 |
| `WORKTREE_COMMIT_FAILED` | 自动提交失败（如缺少 Git 用户配置） | 前端提示配置 Git user.name/user.email |
| `WORKTREE_NOT_CLEAN` | Worktree 不是 clean 状态 | 自动触发提交后重试移除 |
| `FOLDER_CREATE_FAILED` | 文件夹创建失败 | 前端提示检查权限或路径合法性 |

### 6.2 重连策略

- WebSocket 断开：Socket.IO 自动重连（指数退避）
- SSE 断开：浏览器 EventSource 自动重连
- ACP 进程崩溃：通知前端，用户可手动重建 Session

---

## 7. 链路传播（`_meta` 保留位）

本节为 W3C Trace Context 传播约定（详见 [`observability.md`](./observability.md) §4）。

### 7.1 `_meta` 保留位声明

- 事件报文顶层 `_meta` 字段为平台 W3C Trace Context 保留位，**本期不写入 ACP payload**：ACP 协议自身的 `_meta` 字段（如 §2.5 中 raw 快照上限所指的 ACP 字段）与本保留位无关，互不影响。
- 平台侧事件（`acp:*`、`session:*` 等）如需传播链路，仅使用顶层 `_meta: { traceparent?: string }`，消费者**必须容忍 `_meta` 缺失**；无效 `traceparent` 忽略（视为缺失），不得报错。

### 7.2 握手 `auth.traceparent`（可选）

controller-api Socket.IO 服务端接受握手 `auth.traceparent`（W3C `traceparent`，可选）：

- 控制器（`agent-gear`）在 `io(url, { auth: { token, traceparent } })` 中携带当前活跃 span 的 `traceparent`；重连时重新注入。
- 服务端在握手 middleware 提取并作为服务端连接 span 的父上下文；缺失 / 非法时按无父上下文处理，不影响鉴权与连接建立。

---

## 8. 常驻 Bot 文件命令协议（Issue #889）

### 8.1 事件总览

| 方向 | 事件名 | 说明 |
|------|--------|------|
| Server → Controller | `bot:memory:read` | 读取 `<workingDirectoryPath>/.zag/bots/<slug>/<file>` |
| Controller → Server | `bot:memory:read:result` | 读取回执 |
| Server → Controller | `bot:memory:write` | 原子写入 `<workingDirectoryPath>/.zag/bots/<slug>/<file>`（支持 `expectedSha256`） |
| Controller → Server | `bot:memory:write:result` | 写入回执 |

### 8.2 载荷与回执

- **`bot:memory:read`**：`{ requestId, controllerId, workingDirectoryId, workingDirectoryPath, slug, file: 'SOUL.md' | 'MEMORY.md' }`
- **`bot:memory:read:result`**：`{ requestId, success, content?, sha256?, path, error? }`
- **`bot:memory:write`**：`{ requestId, controllerId, workingDirectoryId, workingDirectoryPath, slug, file: 'SOUL.md' | 'MEMORY.md', content, expectedSha256? }`
- **`bot:memory:write:result`**：`{ requestId, success, sha256?, path, error? }`

### 8.3 结果键与执行侧不变量

- `controller-api` 收到 `bot:memory:read:result` / `bot:memory:write:result` 后写入 Redis `bot:memory:{requestId}`（`EX 60`），`agent-api` 轮询 500ms × 30 消费（与 `fs:read-file` 同型）；控制器离线/不存在时 `controller-api` 直接写失败结果避免空等。
- `agent-gear` 路径锁定：`slug` 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`、`file` 仅允许 `SOUL.md` / `MEMORY.md`，目标固定 `<workingDirectoryPath>/.zag/bots/<slug>/<file>`；逐级 `realpath` 校验防符号链接逃逸；原子写（同目录临时文件 + rename）；单文件 ≤ 1 MiB（UTF-8）；提供 `expectedSha256` 且文件存在时先校验不匹配返回 `sha256_mismatch`。
- 失败文案白名单：`invalid slug` / `invalid file` / `path out of bounds` / `file too large` / `sha256_mismatch` / `permission denied` / `not found`。
- 托管会话隔离：`controller-api` 的 `session:message` input 订阅对 `runtimeKind === 'HOSTED_TOOL_LOOP'` 或无 `controllerId` 的会话直接忽略，不转发至控制器。
