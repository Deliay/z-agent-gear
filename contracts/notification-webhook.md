# 通知 Webhook 出站契约（Issue #723）

统一通知底座（`notificationoutbox` + `NotificationChannelAdapter`）向用户配置的 Webhook 地址投递**脱敏事件摘要**。本文件是 `servers/agent-api/src/services/notification/webhook-adapter.ts` 的唯一契约口径（提案 §3.2 冻结）。

## 1. 请求

```http
POST <用户配置 URL>
Content-Type: application/json
User-Agent: zag-notification/1
```

| 请求头 | 必填 | 说明 |
|---|---|---|
| `X-ZAG-Signature-256` | 是 | `sha256=<hex>`，`HMAC-SHA256(共享密钥, 原始请求体字节)`；接收方须以常量时间比较 |
| `X-ZAG-Event` | 是 | 事件类型（6 类）：`todo.created` / `workflow.human.pending` / `session.status` / `session.review.requested` / `workgroup.idle.escalated` / `automation.run.failed` |
| `X-ZAG-Delivery` | 是 | 投递标识 = `eventId`，接收方按此幂等去重 |

- 签名与发送使用**同一份 Buffer**（`JSON.stringify` 一次 → 签名 → body 原样发送），不得二次序列化。
- **SSRF 的 IPv6 判定**：`::ffff:0:0/96`（IPv4-mapped）、`::/96`（compatible）、`64:ff9b::/96`（NAT64）、`2002::/16`（6to4）、`2001::/32`（Teredo）先还原为 IPv4 再复用 IPv4 网段判定，禁止仅按首组或点分写法识别。
- 请求体与请求头不得写入任何应用日志（`Authorization` / 签名头 / secret 一律走 `contracts/observability.md` `REDACT_PATHS`）。

## 2. 请求体（默认脱敏摘要 + Web 跳转链接）

```json
{
  "eventId": "todo:665f...c21",
  "eventType": "todo.created",
  "category": "PERMISSION_REQUEST",
  "occurredAt": "2026-12-09T10:00:00.000Z",
  "tenantId": "...",
  "workspaceId": "...",
  "title": "权限审批待处理",
  "summary": "会话「修复登录缺陷」请求调用 Bash 工具的执行权限",
  "deepLink": "https://<前端地址>/sessions/<sessionId>#interaction-<requestId>",
  "data": {
    "sessionId": "...",
    "todoId": "...",
    "interactionId": "...",
    "reviewId": null
  }
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `eventId` | string | 是 | 确定性幂等键 |
| `eventType` | string | 是 | 六类集成事件之一（含 `workflow.human.pending`，category `WORKFLOW_INTERVENTION`） |
| `category` | string | 是 | `NotificationCategory` 10 值之一 |
| `occurredAt` | string | 是 | ISO 8601 |
| `tenantId` | string | 是 | 租户 |
| `workspaceId` | string \| null | 否 | 事件归属工作区 |
| `title` | string | 是 | 定长中文短语 |
| `summary` | string | 是 | 脱敏摘要（≤200 字符）；**不含工具入参原文** |
| `deepLink` | string | 是 | 前端深链（基址 `FRONTEND_URL`） |
| `data` | object | 是 | 仅引用 id（`sessionId` / `todoId` / `interactionId` / `reviewId`；自动化失败事件可选 `automationTriggerId` / `automationRunId`；工作流事件可选 `workflowInstanceId` / `nodeId` / `workflowNodeType`（`HUMAN`/`AI`/`FLAG`，可为 null）），可为 null |

**数据最小化红线**：载荷不得包含代码正文、diff、消息全文、密钥、`Authorization`、完整对话、工具入参原文、Action Token、短码、`context_token`。`workflow.human.pending` 表示工作流 HUMAN 节点进入待人工审批（`READY`/`RUNNING`），免打扰顺延使用 24h 独立窗口（`HUMAN_NODE_NOTIFICATION_WINDOW_MS`），首节点打回不适用；既有 AI 节点失败介入 `todo.created`（`workflowNodeType='AI'`）仍只摘要 + 深链、不渲染批准/打回动作、保持 5 分钟窗口。深链复用既有前端语义：
- 权限 / 提问 / Harness 登录：`/sessions/:id#interaction-<requestId>`
- 评审挂起：`/sessions/:id?review=<reviewId>`
- 工作流人工介入：`/workflows/<instanceId>`
- 会话状态：`/sessions/:id`
- 自动化触发失败：`/workflows/automations?triggerId=<triggerId>&runId=<runId>`

## 3. 响应与重试

| 接收方响应 | 语义 |
|---|---|
| `2xx` | 投递成功（`DELIVERED`） |
| `3xx` | **不跟随重定向**（`FAILED`，可重试；防 SSRF 经跳转绕过） |
| `410 Gone` | 接收方声明失效：自动**停用该 Webhook 配置**（`enabled=false`）并记 `SKIPPED`（不重试） |
| 其它 `4xx` / `5xx` / 429 / 网络错误 / 超时 | `FAILED`（可重试；不确定按可重试） |

- 单次请求超时 **10s**。
- 失败按指数退避重排：`1s / 5s / 30s / 2min`；达到最大尝试次数后进入 `DEAD_LETTER`（终态）。
- 同一 `eventId` 永不重复投递（Outbox `eventId` 唯一索引 + delivery 终态收敛）。

## 4. SSRF 防护

写入（create/update）与**每次发送前**双重校验：

1. 仅 `http:` / `https:`；URL 内嵌凭据（`user:pass@`）拒绝。
2. 主机名拒绝 `localhost` / `*.localhost` / `*.internal`。
3. DNS 解析后逐 IP 校验，拒绝环回、私有（RFC1918）、链路本地、云元数据、组播 / 保留段；解析结果与服务连接目标绑定（自定义 `lookup` 钩子，防 DNS rebinding）。
4. `redirect: 'manual'`，3xx 一律记失败。
5. 写入期命中 → `WEBHOOK_URL_FORBIDDEN`；发送期命中 → `FAILED`（可重试，配置修复后恢复）。

### 4.1 测试 / 开发期精确白名单

`WEBHOOK_SSRF_ALLOWLIST`（逗号分隔 **精确 `host:port`**，如 `127.0.0.1:18080`）：

- **仅当 `NODE_ENV !== 'production'` 时生效**；生产环境恒忽略。
- 命中仅跳过第 3 步 IP 段校验；第 1/2 步协议、凭据、主机名规则仍生效。
- 精确匹配 `host:port`：`127.0.0.1`（默认 80）、`127.0.0.1:其它端口`、`localhost` 仍拒绝。
- 仅用于本地 / CI fake 接收方联调（固定端口 18080 / 18081）。

## 5. 幂等与验签建议（接收方实现）

1. 先按 `X-ZAG-Delivery` 去重（建议保留 7 天）。
2. 用共享密钥对**原始请求体字节**计算 HMAC-SHA256 并与 `X-ZAG-Signature-256` 常量时间比较。
3. 验签通过后再解析 JSON 并信任载荷。


## CLI_ATTENTION_REQUEST

- `category` 取值新增 `CLI_ATTENTION_REQUEST`（共 11 值）。
- `CATEGORY_TITLES.CLI_ATTENTION_REQUEST = '终端 CLI 需要关注'`。
- 摘要 ≤200 字符，由 `cliAttentionMessage` 剥离控制字符后截断生成，不含终端原文/击键。
- 深链 `/sessions/<sessionId>`；`data` 仅 `{ sessionId, todoId }`；`eventType = 'todo.created'`。
