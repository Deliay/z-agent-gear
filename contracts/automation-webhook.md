# 通用 Webhook 入站触发器 HTTP 契约（Issue #890）

> 唯一契约事实源：`servers/agent-api/src/routes/automation-webhook.ts` 与
> `services/automation/webhook-auth.ts` 以本文件为准。

## 1. 端点与原始字节约束

```http
POST /api/webhooks/inbound/:triggerId
Content-Type: application/json
```

- 路由必须挂载于全局 `express.json()` **之前**（`app.use('/api', automationWebhookRouter)`），
  使用 `express.raw({ type: () => true, limit: '256kb' })` 读取原始请求体 `Buffer`。
- 请求体上限 **256 KiB（262,144 字节）**；超限返回 `413` 与 `{"error":"payload_too_large"}`，
  不进入验签与业务逻辑、不写 `AutomationRun`。
- 验签通过且限流通过后才对原始字节执行 `JSON.parse`：
  - 空体（0 bytes）按空对象 `{}` 处理；
  - 非空非法 JSON 返回 `400` 与 `{"error":"invalid_json","runId":"..."}`，并记录
    `AutomationRun(status: "FAILED", errorCode: "WEBHOOK_INVALID_JSON")` 与失败通知。

## 2. 验签模式与兼容矩阵

| `authMode` | `signatureHeader`（缺省） | `signatureFormat`（缺省） | 规则 | 兼容外部系统 |
|---|---|---|---|---|
| `HMAC_SHA256` | `X-ZAG-Signature-256` | `SHA256_HEX_PREFIXED` | `expected = "sha256=" + hex(HMAC-SHA256(secret, rawBody))`，十六进制大小写不敏感归一后常量时间比较 | Agent Gear 默认、GitHub |
| `HMAC_SHA256` | 自定义（如 `Linear-Signature`） | `HEX` | `expected = hex(HMAC-SHA256(secret, rawBody))`，常量时间比较 | Linear、Sentry、Grafana |
| `HMAC_SHA256` | 自定义 | `BASE64` | `expected = base64(HMAC-SHA256(secret, rawBody))`，常量时间比较 | Jira / 云厂商 |
| `BEARER_TOKEN` | `Authorization` | `null`（忽略） | 头值严格匹配 `Bearer <secret>`（忽略前后空白，区分大小写），对 `<secret>` 常量时间比较 | Alertmanager、Grafana |
| `BEARER_TOKEN` | 自定义非 `Authorization`（如 `X-Gitlab-Token`） | `null`（忽略） | 头值原值直接与 `<secret>` 常量时间比较 | GitLab、自定义 API Key |

`signatureHeader` 必须匹配 `^[A-Za-z0-9-]{1,64}$` 且不得为保留头（`host`、`content-length`、
`transfer-encoding`、`connection` 等）。

### 防枚举红线

以下任一情形一律返回 **完全一致的 `HTTP 401` 与响应体 `{"error":"unauthorized"}`**，不写
`AutomationRun`：

- `:triggerId` 不是合法 ObjectId；
- 触发器不存在、已软删除、或 `kind !== "WEBHOOK"`；
- 触发器缺少有效密文密钥或解密失败；
- 请求头缺失、格式非法、签名或令牌常量时间比较失败。

## 3. 状态码与响应体

| HTTP | 场景 | 响应体 | 写 `AutomationRun` |
|---|---|---|---|
| `202` | 验签通过且派发成功 | `{"accepted":true,"status":"SUCCEEDED","runId":"...","createdResourceType":"...","createdResourceId":"..."}` | 是（`SUCCEEDED`） |
| `202` | 验签通过但目标派发失败 | `{"accepted":false,"status":"FAILED","runId":"...","errorCode":"..."}` | 是（`FAILED`）+ 失败通知 |
| `202` | 去重 / 冷却 / 停用跳过 | `{"accepted":false,"status":"SKIPPED_DEDUPE|SKIPPED_COOLDOWN|SKIPPED_DISABLED","runId":"..."}` | 是（对应 `SKIPPED_*`） |
| `400` | 验签通过但非空请求体非法 JSON | `{"error":"invalid_json","runId":"..."}` | 是（`FAILED`） |
| `401` | 不存在 / 类型不符 / 鉴权失败（统一防枚举） | `{"error":"unauthorized"}` | 否 |
| `413` | 请求体 > 256 KiB | `{"error":"payload_too_large"}` | 否 |
| `429` | 超过单触发器滑动窗口限流 | `{"error":"rate_limited","retryAfterSec":...}` + `Retry-After` 秒数头 | 60s 节流采样至多 1 条 `SKIPPED_RATE_LIMITED` |

## 4. 限流、去重与冷却

- 滑动窗口限流：`automation:webhook:rl:{triggerId}`，60 秒窗口内不超过 `rateLimitPerMinute`
  （默认 30，1..300）；Redis 故障时降级进程内有界窗口并记 `warn` 日志。
- 限流审计节流：`automation:webhook:rl-audit:{triggerId}`（`SET NX EX 60`），每触发器每
  60 秒至多落库 1 条 `SKIPPED_RATE_LIMITED`。
- 幂等去重（仅 `WEBHOOK`，`dedupeKeyExpr` 非空且 `dedupeWindowSec > 0`）：
  `automation:dedupe:{triggerId}:{sha256(dedupeKey)}`，`SET NX EX dedupeWindowSec`；
  派发失败（`FAILED`）立即 `DEL` 释放占位。
- 冷却防抖：`automation:cooldown:{triggerId}`，`SET NX EX cooldownSec`；派发失败时保留
  冷却占位；跳过类事件不刷新触发器的 `lastTriggeredAt`。

## 5. 安全与日志

- 所有 HMAC / 令牌比较使用 `crypto.timingSafeEqual`。
- 路由日志只允许 `{ triggerId, status, statusCode, durationMs, errorCode }` 等白名单字段，
  绝不记录请求体、请求头、签名值或明文密钥。
