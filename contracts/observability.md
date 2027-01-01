# 规范化日志与全链路可观测性契约 v1

## 1. 概述

定义全平台（`agent-api` / `controller-api` / `admin-api` / `cloud-controller` / `agent-gear`）统一的结构化日志契约、OpenTelemetry 环境变量契约、W3C Trace Context 传播规则、脱敏名单与降级语义。前端（`agent-web` / `admin-web`）日志为开发期排障输出，不适用本契约的字段要求。

本契约是日志字段字典 / env 名 / 传播位的**唯一裁决面**：5 个运行时、共享模块 `packages/observability` 与测试全部对齐本文件；变更须先改本文件再改实现。

### 1.1 术语

| 术语 | 说明 |
|------|------|
| 共享观测模块 | `packages/observability/src/`（唯一写方），经 `scripts/sync-observability.mjs` 生成 5 份逐字节全等副本 `src/observability/` |
| 结构化日志 | pino 单行 JSON 输出至 stdout（fd 1），容器运行时按行采集 |
| traceparent | W3C Trace Context `traceparent` 头（`00-<trace-id>-<span-id>-<flags>`） |

---

## 2. 日志记录契约

每条日志为**单行 JSON**，字段如下：

| 字段 | 类型 | 必填 | 来源 / 说明 |
|---|---|---|---|
| `level` | string | ✅ | pino `formatters.level`（字符串：`debug`\|`info`\|`warn`\|`error`\|`fatal`） |
| `time` | string | ✅ | `pino.stdTimeFunctions.isoTime`（ISO 8601，可 `Date.parse`） |
| `service` | string | ✅ | `OTEL_SERVICE_NAME` ?? `package.json.name`（`admin-api`/`agent-api`/`controller-api`/`cloud-controller`/`agent-gear`） |
| `serviceVersion` | string | ✅ | `package.json.version` |
| `env` | string | ✅ | `NODE_ENV`（缺省 `development`） |
| `hostname` | string | ✅ | pino 默认（K8s 下即 Pod 名） |
| `pid` | number | ✅ | pino 默认 |
| `msg` | string | ✅ | `messageKey: 'msg'`；描述「发生了什么」，变量一律进字段而非拼接 |
| `component` | string | ⬜ | `logger.child({ component })`（如 `socketio`、`session-command`、`migration/015`、`im-webhook`、`im-gateway`、`im-inbound-worker`、`im-binding`、`im-notification-adapter`、`im-action`） |
| `trace_id` / `span_id` | string | ⬜ | `mixin()` 从活跃 span 自动注入；无活跃 span 时缺省 |
| `requestId` | string | ⬜ | `httpContext` → `runWithLogContext`（见 §5.2） |
| `userId` / `tenantId` / `workspaceId` / `sessionId` / `controllerId` / `cloudHostId` / `containerId` / `workflowInstanceId` / `nodeId` / `subagentId` | string | ⬜ | `runWithLogContext` 上下文字段（见 §5.3）；`subagentId` 与 `sessionId` 同组，标识子会话作用域 |
| `err` | object | ⬜ | 错误对象（`pino.stdSerializers.err`：`{ type, message, stack, code? }`）；错误一律进 `err` 字段 |
| `durationMs` | number | ⬜ | 访问日志与耗时事件 |

**调用签名**：统一 pino 原生签名 `logger.<level>(objOrMsg, msg?)`。禁止 variadic 兼容形态（如 `logger.warn('msg', err)`，第二参会当插值参数被静默丢弃）；禁止字符串拼接（`logger.info('a' + b)`），变量进 `obj` 字段。

**级别口径**：

| 原 console | 迁移目标 | 适用 |
|---|---|---|
| `console.log` | `info` | 生命周期 / 结果（一次操作至多一次） |
| `console.log` | `debug` | 高频细节（一次正常业务操作会打印多次：按消息 / 按分片 / 按轮询） |
| `console.error` | `error` | 错误对象一律进 `err` 字段 |
| `console.warn` | `warn` | — |
| `console.info` | `info` | — |

级别不得随手升级：`log` 全升 `info` 会让 debug 级别失去收敛能力。

### 2.1 原生 TUI 双轨生命周期日志元数据（Issue #893）

以下事件均走 `logger.<level>(obj, msg)` 结构化字段，**禁止记录终端击键/输出原文、完整命令 argv、Hook token/route/body/message 明文、PTY 令牌原文**；`pty:data` **零日志、零落库**：

| 事件 | 级别 | 关键字段（脱敏后） | 说明 |
|---|---|---|---|
| 接管开始/成功/失败 | info / warn / error | `component:'terminal-takeover'`, `sessionId`, `controllerId`, `ptyId`, `launchMode:'TUI_ATTACH'`, `durationMs`, `reason?`, `err?` | 一次操作至多一条生命周期日志；失败带原因枚举 |
| 接管释放/自动兜底/扫描恢复 | info / warn | `component:'terminal-takeover'`, `sessionId`, `ptyId`, `trigger`（`manual` / `pty_exit` / `pty_error` / `client_disconnected` / `lease_timeout` / `controller_offline` / `session_ended`）, `resumed`, `success`, `err?` | 手动与事件并发只记赢家一次 |
| 接管恢复 | info / warn | `sessionId`, `resumed`, `durationMs`, `err?` | 失败错误对象进 `err` |
| PTY 启动/附着/退出/审计 | info / warn | `component:'pty'`, `event`（`pty_handshake` / `pty_open` / `pty_close` / `pty_probe_failed` / `pty_spawn_failed`）, `sessionId`, `controllerId`, `ptyId`, `launchMode`, `attached?`, `exitCode?`, `reason?`, `durationMs`；审计 `action:'pty.opened' \| 'pty.closed'` 仅元数据 | 沿用既有 `pty opened` / `pty closed`；不记录击键/输出、`command`、claims 原文 |
| PTY 令牌拒绝/握手错误 | warn / error | `component:'pty'`, `event:'token_rejected'`, `reason`（`missing` / `not_found_or_consumed` / `invalid_claims` / `bind_mismatch` / `takeover_not_active` / `stale_pty_token` / `cli_session_not_running`）, `sessionId?`, `controllerId?`, `ptyId?` | 不记录令牌值、headers |
| Hook 请求接受/拒绝 | info / warn | `component:'cli-hook-server' \| 'cli-hook-status'`, `sessionId`, `ptyId`, `status`, `seq`, `accepted`, `rejectReason?` | **不记录 body 原文、`message` 明文、token、route**；高频同态重复降 debug；拒绝日志仅 reason |
| Hook 状态边沿处理 | info / warn / debug | `sessionId`, `status`, `requiresAction`, `attentionSeq`, `promptStarted`, `promptCompleted`, `cliAttentionEdge?`, `todoCreated?`, `err?` | 仅边沿记 info；同态幂等无日志或 debug |
| 待办创建/收敛 | info / warn | `sessionId`, `todoId`, `attentionSeq`, `action:'created' \| 'resolved'`, `err?` | 旁路失败记 warn/error 不阻塞状态主链路 |
| 管理端配置变更 | info / warn | `harnessKey`, `protocolMode?`, `changeType`, `adminUserId?`（或既有 resolver 元数据） | **不记录完整命令原文**（或仅长度/哈希标识）；禁止 token/密钥 |
| 终端入口降级/能力同步 | info / warn | `controllerId`, `ptyAvailable`, `ptyFeatures`, `reason?`, `err?` | 能力归一化结果、`harness:specs` 同步跳过/失败 |

- 追踪（OTel）：仅在会话生命周期（接管 begin/end、恢复、PTY 启动/附着/退出、Hook 状态边沿批次、通知入站）开 span；`pty:data` 与 Hook 高频重复不逐条开 span；`session_id` / `controller_id` / `pty_id` 作 span 属性；traceparent 经既有 `_meta` 在 `session:status` / `session:takeover` 信封透传。
- 同步口径：`packages/observability/src/logger.ts` 为 `REDACT_PATHS` 单源，5 份运行时副本由 `node scripts/sync-observability.mjs` 生成；`--check` 必须通过。

### 2.2 工作流压缩与 ACP 派发日志元数据（Issue #946）

工作流节点自动压缩上下文与控制器 ACP 输入串行派发的内部日志事件（仅用于检索与排障，不作为对外错误契约）。**所有事件统一使用 `workflowInstanceId` 字段（不使用 `instanceId` 变体）**；`err` 对象一律进 `err` 字段；不记录提示词正文、消息内容、凭据、Token 或敏感请求头：

| 事件字段 `event` | 级别 | 关键字段（脱敏后） | 说明 |
|---|---|---|---|
| `acp_v2_prompt_completed_without_state_transition` | info | `component:'acp-bridge'`, `sessionId`, `dispatchId`, `graceMs` | ACP v2 RPC 成功但宽限窗口内无状态跃迁，本地释放派发所有权并继续 drain（不合成外部事件） |
| `acp_dispatch_started` / `acp_dispatch_released` / `acp_dispatch_stale_completion_ignored` | debug | `sessionId`, `dispatchId`, `reason`, `queueLength?` | 派发所有权取得/释放与旧令牌迟到回调忽略审计 |
| `acp_config_apply_gate_timeout`（既有） | warn | `sessionId` | 配置应用门 5s 超时（仅置豁免标记，仍走单派发所有权） |
| `compact-flow-registered` | info | `component:'workflow-compact'`, `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `kind`, `commandLength?`, `followUpLength?` | 压缩流程登记且压缩指令发送成功（不含压缩指令/提示词正文） |
| `compact-followup-dispatched` | info | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `phase`, `viaIdleFallback`, `followUpDispatchedAt` | 后续提示词成功下发并转入活性观察 |
| `compact-idle-fallback` | info | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `sessionStatus?`, `action:'dispatched'\|'rescheduled'\|'cleaned'\|'error'`, `deferredReason?:'running'\|'not_ready'\|'resume_in_flight'`, `reason?` | 压缩等待短兜底裁决（`running`/未就绪/resume 在途延后重检，不提前下发） |
| `compact-followup-send-failed` | warn（重试触发失败 error） | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `executionEpoch`, `retryAction`, `err` | 后续提示词发送失败（释放闸门后触发既有重试的结果） |
| `compact-activity-observed` | info | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `source:'running'\|'requires_action'\|'assistant_output_proof'` | 观察到工作迹象，取消观察并清理流程 |
| `compact-watchdog-timeout` | warn / error | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `waitMs`, `proofQueryMs`, `retryAction`, `err?` | 活性观察超时（已做一次只读 `AcpMessage` 主会话输出补证且未命中），释放闸门后告警并复用 `scheduleInterruptionRetry(trigger='IDLED')` |
| `compact-flow-cancelled` / `compact-flow-superseded` / `compact-flow-expired` | info | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `reason` | 流程清理/被取代/TTL 到期审计 |
| `compact-suppression-expired` | warn | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `reason` | 流程安全 TTL 到期仍未收敛，记录告警并清理 |
| `compact-failed` | warn | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId?`, `kind`, `replacementFlowId?`, `err` | 压缩指令解析/发送失败并降级，不保留流程（等待发送期间已被取消/取代时不返回降级信号） |
| `compact-flow-stale-after-send` | warn | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `kind`, `replacementFlowId`, `outcome:'superseded'\|'cancelled'` | `startCompactFlow` 等待 `addMessage` 返回后复查发现流程已非当前活跃流程（被取消/取代）：记录并返回已接管，避免调用方误降级直发旧提示词 |
| `compact-followup-handle-failed` | error | `sessionId`, `workflowInstanceId`, `nodeId`, `flowId`, `err` | 压缩轮次空闲路由内部异常兜底清理（best-effort，不向事件循环抛未处理拒绝） |
| `compact-session-status-handle-failed` | warn | `workflowInstanceId`, `sessionId`, `status`, `err` | 编排层分发 `session:status` 到压缩协调器失败（best-effort） |
| `compact-controlled-stop-cleanup-failed` / `compact-session-removed-cleanup-failed` / `compact-session-ended-cleanup-failed` | warn | `workflowInstanceId`, `sessionId`, `err` | 编排层受控关闭/会话移除/会话结束清理压缩流程失败（best-effort） |
| `compact-node-restart-cleanup-failed` / `compact-node-done-cleanup-failed` | warn | `workflowInstanceId`, `nodeId`, `sessionId`, `err` | 编排层节点重启/完成清理压缩流程失败（best-effort） |
| `delete-instance-compact-cleanup-failed` | warn | `workflowInstanceId`, `err` | 实例软删后清理该实例进程内压缩流程失败（best-effort 不阻塞删除返回） |

---

## 3. 环境变量契约

| 变量 | 默认 | 说明 |
|---|---|---|
| `LOG_LEVEL` | `info` | `debug\|info\|warn\|error`；非法值回落 `info` |
| `LOG_PRETTY` | 空 | `1` = 人类可读 pretty 输出（**仅 `NODE_ENV !== 'production'`**；生产忽略该值并 `warn` 一次，仍输出 JSON） |
| `OTEL_SDK_DISABLED` | 空 | `true` = 强制关闭 OTel SDK |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | 空 | **空 = 不启用导出**（SDK 完全不启动：不注册 exporter、不开线程、零外发） |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf` | 固定 HTTP（gRPC 不支持） |
| `OTEL_EXPORTER_OTLP_HEADERS` | 空 | 采集端鉴权头（`k=v` 逗号分隔）；**禁止出现在任何日志**，仅经 env 传递 |
| `OTEL_SERVICE_NAME` | 包名 | 覆盖 `service` 字段 |
| `OTEL_RESOURCE_ATTRIBUTES` | 空 | 追加资源属性（`k=v` 逗号分隔） |
| `OTEL_TRACES_SAMPLER` | `parentbased_traceidratio` | 采样器 |
| `OTEL_TRACES_SAMPLER_ARG` | `1.0` | 采样比例（`0`~`1`） |
| `OTEL_METRICS_ENABLED` | `true`（有 endpoint 时） | `false` = 关闭基础指标（只出 trace） |
| `OTEL_EXPORT_TIMEOUT_MS` | `5000` | 单次导出超时（毫秒），超时丢弃本批、不重试放大 |
| `ZAG_INIT_TRACEPARENT` | 空 | **非人工配置**：cloud-controller 创建云容器 Job 时生成并注入，容器内 `agent-gear` 用于把 `startup` span 以 link 关联创建链路 |

---

## 4. 传播规则（W3C Trace Context）

链路上下游通过 `traceparent`（可选 `tracestate`）传递 trace 上下文，共四条通道：

| 通道 | 承载位 | 注入方 | 提取方 |
|---|---|---|---|
| HTTP | 请求头 `traceparent` | HTTP 客户端 / fetch 埋点 | `httpContext` 中间件 |
| Socket.IO | 握手 `auth.traceparent`；事件报文顶层 `_meta: { traceparent?: string }` | Socket.IO 客户端（`io(url, { auth: { traceparent } })`）；`emit` 统一注入 `_meta` | 握手 middleware / 事件处理器入口 |
| Redis 封套 | 频道报文顶层 `_meta: { traceparent?: string }` | `publishJson(publish, channel, payload)` | 订阅回调 `extractTraceparent(payload._meta)` |
| Job env | `ZAG_INIT_TRACEPARENT` | cloud-controller `buildHarnessJobEnv`（仅在 `container.start` span 存在时注入） | 容器内 `agent-gear`（`startup` span 以 link 关联，不作 parent） |

**通用约束**：

- `_meta` 为平台自定义保留位，**不写入 ACP payload**（ACP 协议自身的 `_meta` 字段与本契约无关，见 `agent-session-websocket.md`）。
- 所有消费者**必须容忍 `_meta` 缺失**（旧客户端 / 历史报文无 `_meta` 时行为不变）。
- 旧 worker / 旧容器忽略未知字段与未知 env，互不影响（向后兼容）。
- 无效 / 非法 `traceparent` 一律忽略（视为缺失），不得报错。

**RabbitMQ 消费 span（既定口径，不是 bug）**：RabbitMQ 通道**不适用 `_meta` 封套**（发布/消费由 amqplib 自动埋点覆盖）。admin-api billing 消费循环（`servers/admin-api/src/services/billing/mq/consumers.ts` metering / settlement 两处 `channel.consume`）按「订阅回调入口一个 span」口径，**逐消息一个** `messaging.process` span（每次投递的 consume 回调一个）：属性 `messaging.system=rabbitmq`、`messaging.destination.name=<队列>`、`messaging.operation.type=process`、`messaging.batch.message_count` **固定 `1`**（每次投递自成一批）。批内（幂等接入 / 重试 / 结算链门控等多步骤处理）不逐步骤开 span。

---

## 5. 共享观测模块（`packages/observability`）

### 5.1 文件与写方纪律

| 文件 | 职责 |
|---|---|
| `logger.ts` | pino 工厂（`createLogger`）、`REDACT_PATHS`、`parseLogLevel`、单例 `logger`、`ObservationLogger` 类型 |
| `log-context.ts` | `AsyncLocalStorage<LogContext>`：`runWithLogContext`（合并而非覆盖）/ `readContext`（空对象兜底） |
| `trace.ts` | `withSpan`（支持 `links`）/ `injectTraceparent` / `extractTraceparent` / `currentTraceIds` / `publishJson` |
| `telemetry.ts` | `startTelemetry`（未配置 endpoint 完全不启动）/ `shutdownTelemetry`（幂等，2s 上限） |
| `register.ts` | 入口**首个 import** 的副作用：启动 SDK + `uncaughtException` / `unhandledRejection` 兜底（不加载 dotenv） |
| `http-context.ts` | `httpContext()` 中间件：requestId 归一化、traceparent 提取、SERVER span、访问日志 |
| `testing.ts` | `createTestLogger()`：内存 sink + `records` 逐行 JSON 解析（仅测试引用） |

- `packages/observability/src/**` 是**唯一写方**；5 个运行时的 `src/observability/**` 为生成物（文件头 `// GENERATED FROM ... — DO NOT EDIT`），禁止手改。
- 修改共享模块流程：改 `packages/observability/src` → `node scripts/sync-observability.mjs` → 提交全部副本。

### 5.2 requestId 归一化（`x-request-id`）

- 入站 `x-request-id` 合法（`/^[A-Za-z0-9._:-]{8,128}$/`）则沿用；缺失生成 UUID v4；非法生成 UUID v4 并在日志中标注 `requestIdReplaced: true`（不静默替换）。
- 响应头回写 `x-request-id`。

### 5.3 日志上下文（`LogContext`）

`runWithLogContext(ctx, fn)` 合并入当前上下文（不覆盖已有键）；`mixin()` 自动注入，业务代码不手工传 `requestId`/`trace_id`。

### 5.4 访问日志降噪

- `/health` 与 K8s 探针路径以 `debug` 记录（默认级别不可见）；其余请求 `info`。
- `/api/session-stream`（SSE）**只在连接建立与断开各记一条**，不按事件记。

---

## 6. 脱敏名单与审计例外

### 6.1 `REDACT_PATHS`（全量，`censor: '[REDACTED]'`）

```
req.headers.authorization        req.headers.cookie
headers.authorization            headers.cookie
authorization                    cookie
token  accessToken  refreshToken  idToken
password  passwordHash  secret  clientSecret  privateKey
apiKey  modelApiKey
auth  *.auth  entries[*].auth  *.entries[*].auth  *.entries[*].auth.value
                             # GatewayProviderSpec.entries[].auth.value（会话级 Token 嵌套形态）
*.token  *.password  *.secret  *.apiKey  *.authorization
*.newToken  *.input.value  *.input.newToken   # D4：Valut/自定义 MCP 契约入参嵌套形态（禁止裸 *.value）
systemPrompt  *.systemPrompt                   # 系统提示词内容禁入日志明文（仅记 systemPromptLength）
secrets  secrets.*
err.config.headers.authorization
key  controllerKey  resumeToken  *.key  *.controllerKey  *.resumeToken
                             # agent-gear 接入 Key / resumeToken（精确路径；禁止裸 *.value，避免误伤计费/计量日志）
rawToken  *.rawToken         # 个人访问令牌（PAT）创建响应一次性原文（token / *.token 已覆盖普通字段）
webhookSecret  *.webhookSecret   # 自动化入站 Webhook 密钥明文（一次性返回字段）
["x-zag-signature-256"]  headers["x-zag-signature-256"]  req.headers["x-zag-signature-256"]
["x-gitlab-token"]  headers["x-gitlab-token"]  req.headers["x-gitlab-token"]
["linear-signature"]  headers["linear-signature"]  req.headers["linear-signature"]
["x-hub-signature"]  headers["x-hub-signature"]  req.headers["x-hub-signature"]
["x-hub-signature-256"]  headers["x-hub-signature-256"]  req.headers["x-hub-signature-256"]
                             # 自动化入站签名/令牌头（fast-redact 方括号引号语法；严禁裸连字符点分路径）
hookToken  *.hookToken  ZAG_HOOK_TOKEN  *.ZAG_HOOK_TOKEN
["x-zag-hook-token"]  headers["x-zag-hook-token"]  req.headers["x-zag-hook-token"]
ptyToken  *.ptyToken
                             # 原生 TUI 双轨（Issue #893）：Hook 令牌 / PTY 令牌精确保密路径（含环境变量键与 x-zag-hook-token 头）
["x-slack-signature"]  headers["x-slack-signature"]  req.headers["x-slack-signature"]
["x-slack-request-timestamp"]  headers["x-slack-request-timestamp"]  req.headers["x-slack-request-timestamp"]
["x-lark-signature"]  headers["x-lark-signature"]  req.headers["x-lark-signature"]
["x-lark-request-timestamp"]  headers["x-lark-request-timestamp"]  req.headers["x-lark-request-timestamp"]
["x-lark-request-nonce"]  headers["x-lark-request-nonce"]  req.headers["x-lark-request-nonce"]
["x-signature-ed25519"]  headers["x-signature-ed25519"]  req.headers["x-signature-ed25519"]
["x-signature-timestamp"]  headers["x-signature-timestamp"]  req.headers["x-signature-timestamp"]
["msg_signature"]  headers["msg_signature"]  req.headers["msg_signature"]
query["msg_signature"]  req.query["msg_signature"]
headers["timestamp"]  req.headers["timestamp"]  # 仅 header 形态，避免误脱敏普通业务 timestamp
headers["nonce"]  req.headers["nonce"]          # 仅 header 形态
verificationToken  encryptKey  encodingAesKey  botToken  signingSecret  appToken
contextToken  actionToken  shortCode  credentials  wechatCredentialEncrypted  credentialsEncrypted
*.verificationToken  *.encryptKey  *.encodingAesKey  *.botToken  *.signingSecret  *.appToken
*.clientSecret  *.contextToken  *.actionToken  *.shortCode  *.credentials
*.wechatCredentialEncrypted  *.credentialsEncrypted
                             # IM 平台回调签名头/令牌/短码/成员凭据/上下文（禁止裸 *.value；clientSecret 裸字段已在上方）
```

> **PAT 原文防线**：令牌原文仅创建响应返回一次（`Cache-Control: no-store`），出参白名单 + 日志脱敏双防线；任何日志/响应/DB 均不得出现 `zag_pat_1_` 原文。

### 6.2 审计例外（唯一）

| 键 | 位置 | 语义 |
|---|---|---|
| `bootstrapAdminPassword` | `admin-api` 首次初始化管理员 | 首次 seed 时明文输出**一次**，`msg` 必须含「审计例外」标记；`bootstrapAdminPassword` 不进入 `REDACT_PATHS` |

防扩散约束：其余 `*Password` / `password` 键**必脱敏**（`T-OBS3b` 断言）；新增例外必须先改本契约。

### 6.3 其他

- 既有 `sanitizeVersionForLog`（cloud-controller）、`sanitizeOperationError`（agent-api）、`SECRET_ENV_KEYS`+`REDACTED`（agent-gear `workload-executor.ts`）保持不变，日志层再兜一层。
- `key` / `controllerKey` / `resumeToken` 系字段由 §6.1 名单纵深防御；`agent-gear` CLI 侧另有独立纪律：Key/resumeToken 原文永不进入日志字段（只记 `keyPrefix` 级别信息），名单不是唯一防线。
- 请求体（body）与 `OTEL_EXPORTER_OTLP_HEADERS` 的值**禁止**出现在日志中；本地 CLI Hook 请求体、Hook `message` 明文、`ZAG_HOOK_TOKEN`、Hook route、PTY 一次性令牌与终端击键/输出原文同样禁止进入日志。
- `pty:data` 与 Hook 高频重复通道不逐条记 info/开 span；PTY/Hook 日志仅记录状态、序号、耗时与脱敏错误码。

---

## 7. 采样与降级语义

| 场景 | 行为 |
|---|---|
| 未配置 `OTEL_EXPORTER_OTLP_ENDPOINT`（或 `OTEL_SDK_DISABLED=true`） | SDK 完全不启动：无 exporter、无线程、零外发、`currentTraceIds()` 为空；日志完全不受影响 |
| 采样丢弃 | `parentbased_traceidratio`（父已采样则子跟随）；被丢弃的请求**仍输出完整日志**，仅无 `trace_id` 字段（日志与采样解耦） |
| 导出超时 | 5s 超时丢弃本批，只 `debug` 记一条，不重试放大 |
| 高频通道 | `session:message` / ACP `agent_message_chunk` / 工作负载日志轮询 / 心跳与 watch **不开逐条 span**；在「连接生命周期」「批次」「订阅回调入口」开一个 span 并以属性记录条数（`messaging.batch.message_count`）。RabbitMQ 消费循环逐消息一个 `messaging.process` span、`messaging.batch.message_count` 固定 `1`，属该口径的既定形态（见 §4） |
| pretty 降级 | 非生产 `LOG_PRETTY=1` 且 `pino-pretty` 不可 `require` 时降级 JSON 并 `warn` 一次 |
| 进程崩溃 | `uncaughtException`：`logger.fatal` 后 `exit(1)`；`unhandledRejection`：`logger.error` |

---

## 8. 云容器 Job env 注入（摘要）

cloud-controller 创建 Job 时经 `buildHarnessJobEnv` 注入（详见 `cloud-controller-websocket.md` 附录 B）：

- 已配置采集端：`OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_PROTOCOL` / `OTEL_EXPORTER_OTLP_HEADERS`（如配置）/ `OTEL_SERVICE_NAME=agent-gear` / `OTEL_TRACES_SAMPLER` + `OTEL_TRACES_SAMPLER_ARG` / `OTEL_RESOURCE_ATTRIBUTES`（含 `zag.container.id`、`zag.cloud.host.id`、`zag.user.id`、`zag.tenant.id`、`zag.workspace.id`）/ `ZAG_INIT_TRACEPARENT`。
- 未配置采集端：仅注入 `OTEL_SDK_DISABLED=true`。

---

## 9. 兼容性

- 全部变更为可加性：`_meta` 缺失、env 缺失、旧容器均按旧行为工作。
- 不提升 worker / harness 版本门禁；旧容器仅日志为旧格式。
- 不新增 / 删除任何 GraphQL 字段（IM 契约见 `contracts/im-integration.graphql`，不新增 env 契约）
