# IM 入站与交互回调契约（Issue #895）

本文件是 `/api/im/*` 入站回调、长连接/长轮询网关、Action Token/短码与平台动作响应的唯一契约口径（提案 §3.2）。

## 1. 通用挂载与原始字节约束

- 所有 IM HTTP 入站路由挂载在全局 `express.json()` **之前**，使用 `express.raw({ type: () => true, limit: '1mb' })` 读取原始 `Buffer`；验签/解密必须基于原始字节。
- 路径统一携带接入标识：`/api/im/:connectionId/<platform>/<action>`。`:connectionId` 非法 ObjectId、不存在、已软删、已停用或平台不符统一返回 401/404 脱敏响应，不区分原因、不泄露内部信息。
- 入站日志严禁打印请求体、原始报文、签名头、验证令牌、加密密钥、明文凭据、消息正文、Action Token、短码、`context_token`；仅记录脱敏字段（`connectionId`、`platform`、`eventType`、`eventId` 哈希/截断、`statusCode`、`durationMs`、脱敏原因码）。

## 2. 平台回调路由矩阵

| 平台 | 路径（均在 `/api/im/:connectionId` 下） | 验签/解密与防重放 | 归一化与幂等键 | 响应语义 |
|---|---|---|---|---|
| Slack Events | `POST /slack/events` | `X-Slack-Signature: v0=HMAC-SHA256(v0:timestamp:rawBody)`（`signingSecret`）+ `X-Slack-Request-Timestamp` 5 分钟时间窗 | `event_id` 或 `team_id + event_ts`；`retry_num` 不重复消费 | URL verification 原样返回 `challenge`；合法事件写入入站箱并 `200` 快速 ACK；验签失败 `401` |
| Slack Interactions | `POST /slack/interactions` | 同一 `signingSecret` 验签 + 时间窗；`application/x-www-form-urlencoded` 从 `payload` JSON 提取动作 | Action Token + CAS；`trigger_id`/事件 id 去重 | 同步返回原卡片更新/toast；已过期/已处理/非法给出明确提示 |
| 飞书 Events | `POST /feishu/events` | `Verification Token` 校验；配置 `Encrypt Key` 时 AES-256-CBC 解密 `encrypt` 字段；`X-Lark-Signature = SHA-256(timestamp + nonce + encryptKey + rawBody)`；`X-Lark-Request-Timestamp`/`X-Lark-Request-Nonce` 防重放 | `event_id` / `uuid` | `url_verification` 原样返回 `challenge`；合法事件快速 `200` ACK；验签/解密/时间窗失败 `401` |
| 飞书卡片回调 | `POST /feishu/card-callback` | 同飞书验签/解密/时间戳规则 | Action Token + CAS | 返回更新后的交互式卡片 JSON（已处理/已过期/invalid） |
| QQ 官方机器人 | `POST /qq/events` | `X-Signature-Ed25519` + `X-Signature-Timestamp` 对 `timestamp + rawBody` 验签（`publicConfig.publicKey`）+ 时间窗 | 事件 `id`；交互按 Action Token + CAS | `OpCode 13` 校验响应按官方协议原样返回；合法事件快速 `200/202` ACK；验签失败 `401` |
| 企业微信 | `GET /wecom/events`（URL 校验）、`POST /wecom/events` | `WXBizMsgCrypt`：`msg_signature = SHA-1(sort(token, timestamp, nonce, msg_encrypt))` + 时间窗/随机数；AES-256-CBC + PKCS7 解密 | `msgid` / 事件唯一标识 | GET 原样返回解密后 `echostr`（密文响应用平台协议）；POST 在 5 秒内快速 ACK（加密成功响应），业务异步入箱；`template_card` 事件回调更新原卡片 |

## 3. 长连接 / 长轮询入站网关与租约

| 平台/模式 | 官方协议要点 | 单活与重连 | 入站归一化 |
|---|---|---|---|
| Slack Socket Mode | `apps.connections.open`（`appToken`）→ WebSocket；`hello`/`events_api`/`interactive` 信封；`ack` 按 envelope id 回执 | Redis 租约独占；断线指数退避重连；收到 `disconnect` 立即重连 | 与 Events API 同型事件、相同去重键 |
| 飞书长连接 | 官方长连接协议（`appId`/`appSecret`）订阅事件与卡片回调 | 同上；心跳/断线重连 | 与 HTTP 回调同型事件 |
| QQ WebSocket Gateway | `Identify` + `Heartbeat`（`seq`/心跳间隔）；`Ready`/事件分发/`OpCode 13` | 同上；鉴权失效重新 `Identify` | 私聊/群聊 `@Bot`/频道事件归一化 |
| 企业微信智能机器人 WS | `aibot_subscribe` 订阅 + `ping`/`pong` 心跳 | 同上 | 与企业微信回调同型事件 |
| 个人微信 iLink 长轮询 | `ilink/bot/getupdates`（成员 `ImUserBinding.wechatCredentialEncrypted` 扫码凭据）；按 `wechatCursor` 串行游标 | **按 `bindingId` 独立租约 `im:gateway:lease:wechat:{bindingId}`**；失败退避后从持久化游标恢复；解绑清凭据/游标并释放租约 | 仅私聊消息；入站事件写 `imUserBindingId` 并刷新该绑定加密 `context_token` |

**租约口径**：连接级模式使用 `im:gateway:lease:{connectionId}`；个人微信按 `bindingId` 使用 `im:gateway:lease:wechat:{bindingId}`。`SET key token NX PX 30000` 获取；持有者每 10 秒用 Lua compare-and-pexpire 续租；停机时 Lua compare-and-del 释放；续租失败立即关闭本地连接并放弃消费；Redis 不可用 fail-closed 不建立连接。其他副本在旧租约过期后接管。

## 4. 动作载荷、短码与统一结果

### 4.1 Action Token

卡片按钮 `value` 嵌入短时效签名 Action Token（`at` = HMAC-SHA256 签名的 base64url 载荷），字段：

```json
{
  "v": 1,
  "targetKind": "PERMISSION | ELICITATION | WORKFLOW_HUMAN",
  "interactionId": "<optional>",
  "workflowInstanceId": "<optional>",
  "nodeId": "<optional>",
  "action": "approve | reject | allow_once | always | deny | accept | decline | cancel | pick | ...",
  "optionId": "<optional>",
  "userId": "<binding user>",
  "tenantId": "<tenant>",
  "workspaceId": "<workspace>",
  "bindingId": "<ImUserBinding>",
  "exp": 1760000000,
  "nonce": "<random>"
}
```

- `exp` 不得晚于关联 `SessionInteraction.expiresAt`；`WORKFLOW_HUMAN` 不超过节点待审批周期通知窗口且默认 ≤30 分钟、最长不超过 24h。
- 按钮载荷受平台长度限制时自动降级为文本短码。`reason`（打回原因）仅随动作提交，不放按钮静态载荷。

### 4.2 一次性短码

短码为高熵 base32 8~10 位，Redis 值 `im:action:code:{code}`（JSON，TTL ≤剩余交互有效期/节点窗口）：

```json
{
  "targetKind": "PERMISSION | ELICITATION | WORKFLOW_HUMAN",
  "interactionId": "<optional>",
  "workflowInstanceId": "<optional>",
  "nodeId": "<optional>",
  "userId": "<user>",
  "tenantId": "<tenant>",
  "workspaceId": "<workspace>",
  "bindingId": "<ImUserBinding>",
  "platform": "SLACK | FEISHU | QQ | WECHAT | WECOM",
  "actionSet": ["approve", "reject"]
}
```

消费使用 Lua compare-and-del 原子一次性；绑定身份/平台/接入不匹配时拒绝且不误删他人码；过期自动失效；Redis 不可用短码不可用但不降级为无校验。

### 4.3 动作语义

- `PERMISSION` / `ELICITATION`：验签/短码消费 → 复核 `ImUserBinding` ACTIVE 且 userId/tenant 一致 → 读取 `SessionInteraction(interactionId, userId, tenantId)` 并校验 kind → `Session.findById(interaction.sessionId)` 复核 `userId`/`tenantId`/`workspaceId` 与 token 一致 → `resolveImWorkspaceContext` → 调用共享 `SessionInteractionResponseService.respondPermission/respondElicitation`（CAS → Redis publish → Todo 消解 → 用户级 SSE）。
- `WORKFLOW_HUMAN`：读取 `WorkflowInstance(workflowInstanceId, tenantId, deletedAt:null)` 取 `resourceWorkspaceId` 校验 token workspace 与 `resolveImWorkspaceContext` → 批准调用 `workflowInstanceService.completeHumanNode(userId, instanceId, nodeId, text ?? null)`；打回调用 `rejectNode(userId, instanceId, nodeId, reason)`；首节点（`dependsOn` 为空）不渲染/不接受打回 → `IM_WORKFLOW_FIRST_NODE_NO_REJECT`；`/reject` 缺原因 → `IM_ACTION_REJECT_REASON_REQUIRED`；已流转 → `IM_WORKFLOW_NODE_NOT_PENDING` / already_handled；不可用实例 → `IM_WORKFLOW_INSTANCE_UNAVAILABLE` + 中文提示 + `/workflows/{instanceId}` 深链。

### 4.4 统一动作结果

| 结果语义 | 说明 |
|---|---|
| `handled` | 成功：交互写入终态并唤醒 Agent，或工作流节点完成/打回 |
| `expired` | 已过期：不改库，提示「已过期」+ Web 深链 |
| `already_handled` | 已处理（并发/重复/节点状态已变化）：不改库，提示「已处理」+ Web 深链 |
| `invalid` | 篡改/非本人/绑定不匹配/非法载荷 |
| `denied` | 无工作区访问权（统一脱敏，不泄露工作区/Bot/交互存在性） |
| `needs_reason` | 打回原因必填 |
| `unavailable` | 目标工作流实例不可用（控制器离线/已删除），给出接续深链 |

### 4.5 同步响应边界

- `MESSAGE` / 普通事件：验签后归一化写 `ImInboundEvent` 并快速 ACK，由 `ImInboundWorker` 异步处理。
- `ACTION_CALLBACK`（Slack Interactions、飞书 card-callback、QQ 按钮交互、企业微信 template_card 事件）：验签/解密后同步调用 `ImActionService` 并返回平台要求的卡片更新/toast/回执；可 best-effort 记录 `ImInboundEvent(eventKind='ACTION_CALLBACK', status='DONE')` 供审计/去重。
- challenge / URL 校验 / `OpCode 13` / `GET echostr` 同步按平台协议响应。

## 5. 错误码总表

GraphQL 错误白名单（逐字透传，未命中收敛 `internal error`）：

`Not authenticated`、`workspace not found`、`global workspace is read-only`、`IM_ADMIN_REQUIRED`、`Im connection not found`、`IM_INVALID_CONNECTION_MODE`、`IM_INVALID_CONFIGURATION`、`im credentials required`、`im credential key invalid`、`Im connection not enabled`、`IM_CONNECTIVITY_TEST_FAILED`、`IM_LINK_CODE_INVALID`、`IM_BINDING_NOT_FOUND`、`IM_BINDING_CONFLICT`、`BOT_IM_CHANNEL_CONFLICT`、`Bot not found`、`IM_WECHAT_DM_ONLY`、`IM_PUBLIC_CHANNEL_REDACTION_REQUIRED`、`IM_CHANNEL_ID_INVALID`、`IM_WORKSPACE_ACCESS_DENIED`、`im channel binding not found`、`IM_CHANNEL_TEST_FAILED`、`IM_QR_AUTH_NOT_FOUND`、`IM_QR_AUTH_EXPIRED`、`IM_OAUTH_NOT_SUPPORTED`、`IM_PLATFORM_MISMATCH`、`IM_NOT_SUPPORTED`

入站内部脱敏原因码（日志/Outbox `lastError`/事件 `lastErrorCode`）：

`IM_SIGNATURE_INVALID`、`IM_TIMESTAMP_OUT_OF_WINDOW`、`IM_DECRYPT_FAILED`、`IM_CONNECTION_NOT_FOUND`、`IM_CONNECTION_DISABLED`、`IM_EVENT_DUPLICATE`、`IM_UNBOUND_USER`、`IM_CHANNEL_NOT_BOUND`、`IM_WORKSPACE_ACCESS_DENIED`、`IM_ACTION_TOKEN_INVALID`、`IM_ACTION_TOKEN_EXPIRED`、`IM_ACTION_BINDING_MISMATCH`、`IM_ACTION_WORKSPACE_MISMATCH`、`IM_ACTION_INTERACTION_EXPIRED`、`IM_ACTION_ALREADY_HANDLED`、`IM_WORKFLOW_NODE_NOT_PENDING`、`IM_WORKFLOW_FIRST_NODE_NO_REJECT`、`IM_ACTION_REJECT_REASON_REQUIRED`、`IM_BOT_UNAVAILABLE`、`IM_WORKSPACE_READ_ONLY`、`IM_WORKFLOW_INSTANCE_UNAVAILABLE`、`IM_INBOUND_SENSITIVE_UNAVAILABLE`、`IM_NEW_SESSION_MARKER_FAILED`、`IM_CONVERSATION_LOCK_BUSY`

## 6. 安全与脱敏

- 平台原始报文、请求头、签名、验证令牌、AES key、明文凭据、`context_token`、Action Token、短码、消息正文不得进入日志、Outbox payload、错误消息或事件 `payload`。
- 入站事件 `payload` 为归一化最小载荷（≤64KB），不含 `context_token`、原始报文敏感字段。
- 验签/解密失败统一脱敏 401/403，不泄露内部细节。
