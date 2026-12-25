---
description: 定时自动化（Cron）与通用 Webhook 入站触发器后端 API 集成测试规格（Issue #890）：范围、Aspire 运行环境、夹具、32 条端到端用例与精确断言、失败判定及覆盖映射
type: Permanent
---

# 定时自动化（Cron）与通用 Webhook 入站触发器 - API 集成测试 Spec

- **关联实现方案**：[[20261225-feat-cron-webhook-automation.md]]
- **关联技术提案**：[[../proposals/20261225-feat-cron-webhook-automation.md]]
- **关联 PRD**：[[../../product/draft/20261225-cron-webhook-automation.md]]
- **关联契约**：`contracts/automation.graphql`、`contracts/automation-webhook.md`、`contracts/notification.graphql`、`contracts/notification-webhook.md`、`contracts/observability.md`
- **测试落点**：
  - `tests/api/src/agent-api/automation-support.ts`（公共夹具、签名构造、Mongo/Redis 断言助手）
  - `tests/api/src/agent-api/automation-triggers.test.ts`（管理面 CRUD、预览、预设、隔离、只读、删除保护、索引与通知回归）
  - `tests/api/src/agent-api/automation-webhook-inbound.test.ts`（原始字节验签、防枚举、413/429/去重/冷却/停用、模板安全、四类目标派发）
  - `tests/api/src/agent-api/automation-cron-dispatch.test.ts`（Cron 调度触发、多副本 CAS 防重、Misfire 2 分钟宽限跳过、冷却降级防自锁、创建者失权回退通知）
  - `tests/api/src/agent-api/notification-settings.test.ts` 与 `tests/api/src/agent-api/workgroup-optimization.test.ts`（同步扩展 10 类通知偏好回归）
  - `tests/api/src/observability/vendor-consistency.test.ts`（5 包共享观测 `REDACT_PATHS` 同步一致性守卫）

---

## 1. 范围

### 1.1 在范围（L3 真实服务栈集成测试）

面向真实启动的 `agent-api` + `controller-api` + MongoDB + Redis（经 Aspire 编排），以契约为唯一裁决面，覆盖：

1. **GraphQL 管理面全量操作**：`automationTriggers`、`automationTrigger`、`automationRuns`（游标分页）、`automationWebhookPresets`、`previewCronSchedule`、`createAutomationTrigger`、`updateAutomationTrigger`、`deleteAutomationTrigger`、`rotateAutomationWebhookSecret`、`testAutomationTrigger`（`dryRun=true/false`）。
2. **Webhook 入站 HTTP 通道（`POST /api/webhooks/inbound/:triggerId`）**：原始字节 `HMAC_SHA256`（`SHA256_HEX_PREFIXED`/`HEX`/`BASE64` 与大小写不敏感 hex + 自定义 Header）与 `BEARER_TOKEN`（标准 `Authorization: Bearer` + 自定义头如 `X-Gitlab-Token`）、防枚举统一 `401`、256 KiB `413`、Redis 滑动窗口限流 `429` + `Retry-After` + 60s 审计节流、停用 `SKIPPED_DISABLED`、非法 JSON `400`、幂等去重 `SKIPPED_DEDUPE`（含失败释放去重锁与 D1 全空占位符跳过）、冷却 `SKIPPED_COOLDOWN`（含失败保留冷却锁）。
3. **无代码安全模板与外部预设**：嵌套点路径/数组下标提取、`headers.*` 鉴权头剥离、原型链污染拒绝、对象/数组 `{{json:...}}` 单次序列化、超 32,000 字符预预算截断（不抛 `fragment template too large`）、4 套外部预设样例 JSON 实测。
4. **四类触发目标真实派发与协同**：
   - `WORKFLOW`：`autoCompleteFirstHumanNode=true` 自动完成唯一入口 `HUMAN` 节点并纳入 #882 控制器并发队列（`maxConcurrentWorkflows=1` 时第 2 条进入 `QUEUED`）；`autoCompleteFirstHumanNode=false` 保留首 `HUMAN` 节点处于 `READY` 待人工确认且下游 `AI` 节点保持 `INITIALIZING`（注：无单一入口 `HUMAN` 节点时的 D2 防御性降级由 L2 `workflow-dispatcher.test.ts` mock 验证，L3 严格遵守 `validateTemplateGraph` 核心不变量 #8/#9）；
   - `SESSION`：预设标题落库且不被首条入队消息覆写、空模板仅建会话不入队空消息；
   - `WORKGROUP`：`receiverSlugs -> receivers` 与 `delivery` 映射、空模板兜底非空 `body`；
   - `BOT`：未启用/端口降级返回 `BOT_RUNTIME_UNAVAILABLE` 并留痕。
5. **Cron 调度与多副本并发**：到点自动执行、多副本并发抢占幂等（单次计划点仅 1 条执行记录）、超过 2 分钟宽限窗口的 Misfire 仅推进 `nextRunAt` 跳过 0 补发、Redis 故障/无冷却键下冷却回退不自锁。
6. **权限隔离、失权回退与失败通知**：无 `userId` 工作区集合跨租户/跨工作区零可见与零可写、全局工作区 `developer` 只读角色全写拦截（含 `testAutomationTrigger(dryRun=true)`）、创建者移出租户或降权后后台执行拒绝且**严禁通知原创建者**（回退通知租户活跃 `admin`）、`NotificationOutbox` 脱敏摘要与出站 Webhook `automation.run.failed` 载荷校验（无密钥/原始报文）。
7. **数据库不变量与存量回归**：`052-automation-indexes` 4 个索引真实存在、工作区删除保护拦截未软删触发器、`notification-settings.test.ts` 10 类偏好零回归。

### 1.2 不在范围

- 前端表单交互、窄视口 375px 横向溢出与暗色主题 Token 断言（归 L2 `apps/agent-web` Vitest Browser Mode）。
- 跨浏览器 UI 黄金旅程（归 L4 `tests/e2e/src/automation-triggers.spec.ts`）。
- 5 段 Cron 穷举文法/全部 DST 历史年份与纯函数分支覆盖（归 L2 `servers/agent-api` 单元测试）。

---

## 2. 环境

### 2.1 编排与启动步骤

严格遵守 `tests/api/AGENTS.md`：仅通过 Aspire 编排启动服务，**禁止**直接使用 `docker` 命令，且**禁止**与 `tests/e2e` 并行跑在同一套服务上。

```bash
# 1. 启动 Aspire 并等待核心服务就绪（项目根目录）
# 注：为加速 Cron 到点端到端验证，可通过 Parameters__automation-cron-poll-interval-ms=2000 注入短轮询周期
Parameters__automation-cron-poll-interval-ms=2000 \
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 2. 获取各服务实际 endpoint 与凭据
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api
aspire describe mongodb
aspire describe redis

# 3. 串行执行 API 集成测试（tests/api/vitest.config.ts 已设 fileParallelism: false）
API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<token> \
CREDENTIAL_ENCRYPTION_KEY=<64-hex-key> \
MONGODB_URI="<mongodb-uri-with-tlsAllowInvalidCertificates=true>" \
REDIS_URL="<redis-url>" \
NODE_TLS_REJECT_UNAUTHORIZED=0 \
pnpm --dir tests/api test -- src/agent-api/automation-triggers.test.ts src/agent-api/automation-webhook-inbound.test.ts src/agent-api/automation-cron-dispatch.test.ts src/agent-api/notification-settings.test.ts src/agent-api/workgroup-optimization.test.ts src/observability/vendor-consistency.test.ts
```

### 2.2 环境变量要求

| 变量名 | 必填 | 用途 |
|---|---|---|
| `API_URL` | 是 | `agent-api` GraphQL 地址（去掉 `/graphql` 即入站 Webhook 基址 `POST /api/webhooks/inbound/:triggerId`） |
| `ADMIN_API_URL` | 是 | `admin-api` GraphQL 地址（用于开户/创建团队租户与工作区夹具） |
| `CONTROLLER_API_URL` | 是 | `controller-api` Socket.IO 地址（连接 fake controller 模拟在线控制器与工作流/会话派发） |
| `INTERNAL_API_TOKEN` | 是 | 前台开户 `POST /internal/users` Bearer Token |
| `MONGODB_URI` | 是 | 直连 MongoDB 校验 `automationtriggers`、`automationruns`、`notificationoutbox`、`sessions`、`workflowinstances` 与 `052` 索引，以及构造 Cron 到期/Misfire/多副本竞态夹具 |
| `REDIS_URL` | 是 | 校验限流/去重/冷却键 TTL、清理测试键及构造冷却/去重状态 |
| `CREDENTIAL_ENCRYPTION_KEY` | 可选 | 校验 `automationtriggers.webhookSecretEncrypted` 非明文存储且可用同源密钥解密 |

---

## 3. 数据准备（fixtures）

所有夹具封装在 `tests/api/src/agent-api/automation-support.ts`，复用既有 `tests/api/src/support/front-users.ts`、`notification-support.ts` 与 `workflow-concurrency-queue-support.ts`：

| 夹具 | 构造方式 | 隔离与清理策略 |
|---|---|---|
| **独立租户用户 A / B** | `createFrontUser()` 随机唯一用户名，各带专属个人租户与默认工作区 | 每次运行独立随机账号，零状态污染 |
| **团队租户（`admin` + `developer` + `admin2`）与工作区（全局 G + 普通 W1/W2）** | 复用 `createTeamTenantWorkspace()`（或经 `admin-api` 开户并加成员） | 独立随机团队租户；权限降级/移出测试在专属团队租户执行，避免污染主测试租户 |
| **在线 Fake Controller + WorkingDirectory** | 复用 `createFreshController()` 连接真实 `controller-api` Socket.IO，注册能力快照 `acpServerType: 'opencode'` 并创建绑定 `WorkingDirectory` | `afterAll` 断开 Socket.IO 连接；离线场景另建不连接的 `Controller` 或主动断连 |
| **已配置工作流夹具** | 标准已配置工作流（唯一入口 `HUMAN` 节点 `input` → 下游 `AI` 节点 `run`，严格满足 `validateTemplateGraph` 核心不变量 #8/#9），分别以 `autoCompleteFirstHumanNode: true`（`API-AUTO-21`）与 `false`（`API-AUTO-22`）配置触发器 | 归属测试工作区，测试结束随租户隔离 |
| **通知偏好夹具（9 类历史 / 10 类完整）** | 在 `automation-support.ts` 中显式构造 9 类历史数组或 10 类完整数组写入 `notificationpreferences`（**不隐式依赖** `notification-support.ts` L481-490 的旧 8 类默认列表） | 归属独立测试用户 |
| **并发排队夹具（#882）** | 将在线测试控制器的 `maxConcurrentWorkflows` 设为 `1`，通过 fake controller 延迟响应保持第 1 个工作流 `RUNNING` | 独立测试控制器，不干扰其他用例 |
| **工作组夹具（活跃 / 已归档）** | 经 GraphQL 创建工作组（含 `@orchestrator` 成员）；归档用例另建并归档 | 独立工作区 |
| **本地出站 Webhook 接收器** | 复用 `startWebhookReceiver()` 监听白名单端口 `127.0.0.1:18080`（匹配 `WEBHOOK_SSRF_ALLOWLIST`）并记录收到的 `X-ZAG-Event`、请求体与验签结果 | `afterAll` 关闭 HTTP Server |
| **Webhook 签名构造器** | 纯函数 `signRawBody(secret, rawBody, format)`（`SHA256_HEX_PREFIXED` / `HEX` / `BASE64`）与 `postInboundWebhook(triggerId, rawBody, headers)` | 严格以原始 `Buffer` 发送，禁止客户端二次序列化 |

---

## 4. 用例清单与断言

### 4.1 生命周期 CRUD、校验、Cron 预览与外部预设（`automation-triggers.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-01** | 创建 Webhook 触发器与一次性密钥安全 | 调用 `createAutomationTrigger(kind: WEBHOOK, targetKind: SESSION, authMode: HMAC_SHA256)`；随后查询 `automationTrigger(id)` 与 `automationTriggers`；直查 MongoDB `automationtriggers` | 1. 创建返回 `webhookSecret` 非空且以 `zag_whsec_` 开头，`trigger.webhookSecretSet === true`，`trigger.webhookSecretHint` 仅含末 4 位；<br/>2. `trigger.webhookUrl` 精确等于 `${PUBLIC_BASE_URL}/api/webhooks/inbound/${id}`；<br/>3. 默认 `signatureHeader === 'X-ZAG-Signature-256'`、`signatureFormat === 'SHA256_HEX_PREFIXED'`、`rateLimitPerMinute === 30`；<br/>4. 后续查询返回对象不含明文密钥字段，`targetConfig.workflow/workgroup/bot` 均为 `null`（无 Mongoose 空对象物化）；<br/>5. MongoDB 文档 `webhookSecretEncrypted` 含 `{ iv, ciphertext, tag }` 且原文不出现 `webhookSecret` 明文 |
| **API-AUTO-02** | 创建 Cron 触发器、停用/重启重算 `nextRunAt` 与软删除 | 创建 `kind: CRON, cronExpr: '*/15 * * * *', timezone: 'Asia/Shanghai', dedupeKeyExpr: 'payload.id', dedupeWindowSec: 300` → `updateAutomationTrigger(enabled: false)` → `updateAutomationTrigger(enabled: true)` → `deleteAutomationTrigger` | 1. 创建响应 `webhookSecret === null`，`webhookSecretSet === false`，`nextRunAt` 为合法未来 ISO UTC 时间；<br/>2. `CRON` 自动归一 `dedupeKeyExpr === null`、`dedupeWindowSec === 0`；<br/>3. 停用后 `nextRunAt === null`；重新启用后 `nextRunAt` 重新计算为未来时刻；<br/>4. 软删除返回 `true`，`automationTrigger(id)` 返回 `null`，DB 文档 `deletedAt != null && enabled === false && nextRunAt === null` |
| **API-AUTO-03** | `updateAutomationTrigger` 的 `authMode` 切换自动归一与 `kind` 不可变校验 | 1. 创建 `WEBHOOK(HMAC_SHA256)` 默认头，仅传 `{ authMode: 'BEARER_TOKEN' }` 更新；再仅传 `{ authMode: 'HMAC_SHA256' }` 更新；<br/>2. 对 `CRON` 触发器调用 `rotateAutomationWebhookSecret` | 1. `HMAC_SHA256 -> BEARER_TOKEN` 自动归一 `signatureHeader === 'Authorization'`、`signatureFormat === null`；<br/>2. `BEARER_TOKEN -> HMAC_SHA256` 自动归一 `signatureHeader === 'X-ZAG-Signature-256'`、`signatureFormat === 'SHA256_HEX_PREFIXED'`；<br/>3. `CRON` 调轮换拒绝，错误码 `AUTOMATION_WEBHOOK_ONLY` |
| **API-AUTO-04** | Cron 预览与非法表达式 / 非法时区 / 周期 `< 5` 分钟拦截 | 调用 `previewCronSchedule` 与 `createAutomationTrigger` 分别传入：<br/>a) 合法 `'0 9 * * 1-5'` + `'Asia/Shanghai'`；<br/>b) 6 段 `'*/5 * * * * *'`；<br/>c) 非法时区 `'Mars/Olympus'`；<br/>d) 短周期 `'*/2 * * * *'` 与不均匀列表 `'0,3 * * * *'` 及 `'58,1 * * * *'` | 1. 合法用例返回 `valid: true, error: null, nextRuns.length === 5`，每项匹配带时区偏移 ISO 8601（`+08:00`），且 `minIntervalSeconds >= 300`；<br/>2. 6 段/语法错：`previewCronSchedule` 返回 `valid: false`，`createAutomationTrigger` 抛 `AUTOMATION_INVALID_CRON`；<br/>3. 非法时区：抛 `AUTOMATION_INVALID_TIMEZONE`；<br/>4. `< 5` 分钟（含不均匀列表与跨小时边界）：抛 `AUTOMATION_CRON_INTERVAL_TOO_SHORT` |
| **API-AUTO-05** | `signatureHeader` 非法与 `targetConfig` 不匹配校验 | 传入 `signatureHeader: 'Host'` / `'Bad Header!'`；传入 `targetKind: WORKFLOW` 却只填 `targetConfig.session` 或引用不存在/他工作区的 `configuredWorkflowId` | 1. 非法/保留 Header 抛 `AUTOMATION_INVALID_HEADER_NAME`；<br/>2. 目标配置不匹配或越界引用抛 `AUTOMATION_INVALID_TARGET_CONFIG` |
| **API-AUTO-06** | `automationWebhookPresets` 4 套内置预设契约校验 | 查询 `automationWebhookPresets` | 返回至少包含 `gitlab-mr-issue`、`linear-issue`、`jira-issue`、`monitoring-alert` 4 项；每项 `samplePayloadJson` 均为合法 JSON，`gitlab-mr-issue` 为 `BEARER_TOKEN + X-Gitlab-Token`，`linear-issue` 为 `HMAC_SHA256 + Linear-Signature + HEX` |

### 4.2 Webhook 原始字节验签、防枚举与流量守卫（`automation-webhook-inbound.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-07** | `HMAC_SHA256` 3 种签名格式（含原始字节空白保真与十六进制大写） | 构造带不规则缩进/换行的原始 JSON `Buffer`，分别测试 `SHA256_HEX_PREFIXED`（含大写 HEX）、`HEX`（自定义头 `Linear-Signature`）、`BASE64` | 1. 3 种格式验签均通过并返回 `HTTP 202`，`accepted: true, status: 'SUCCEEDED', runId` 非空；<br/>2. 篡改请求体任一空白字节后用旧签名重发 → `HTTP 401`（证明在 `express.json()` 前按原始字节验签） |
| **API-AUTO-08** | `BEARER_TOKEN` 标准头与自定义头（GitLab `X-Gitlab-Token`） | 1. `signatureHeader: 'Authorization'` 发 `Authorization: Bearer <secret>` 与缺失 `Bearer ` 前缀对比；<br/>2. `signatureHeader: 'X-Gitlab-Token'` 直接发 `X-Gitlab-Token: <secret>` | 1. 标准 `Bearer <secret>` 返回 `202`，缺失 `Bearer ` 前缀或大小写错误返回 `401`；<br/>2. `X-Gitlab-Token: <secret>` 返回 `202`，错误令牌返回 `401` |
| **API-AUTO-09** | 防探测统一 `401` 与零脏写 | 分别发送：a) 非 ObjectId 路径 `/api/webhooks/inbound/not-an-id`；b) 不存在 ObjectId；c) 已软删除触发器 ID；d) `CRON` 触发器 ID；e) 签名错误请求 | 5 种情形**全部返回完全一致的 `HTTP 401` 与响应体 `{"error":"unauthorized"}`**；MongoDB `automationruns` 不产生任何新记录 |
| **API-AUTO-10** | `rotateAutomationWebhookSecret` 即时轮换生效 | 对 Webhook 触发器执行密钥轮换得 `newSecret`，先后用 `oldSecret` 与 `newSecret` 发送签名请求 | `oldSecret` 立即返回 `HTTP 401`；`newSecret` 返回 `HTTP 202`；`trigger.webhookSecretHint` 已更新为新密钥末 4 位 |
| **API-AUTO-11** | 请求体超过 256 KiB 返回 `413` | 发送 `262,145` 字节（> 256 KiB）的合法签名载荷 | 返回 `HTTP 413`，响应体 `{"error":"payload_too_large"}`；不创建 `AutomationRun` |
| **API-AUTO-12** | 验签通过但非空请求体为非法 JSON（vs 空请求体容错） | 1. 发送合法签名的 `{not-json`；<br/>2. 发送合法签名的空体 `Buffer.alloc(0)` | 1. 非法 JSON 返回 `HTTP 400`，`error: 'invalid_json'` 且返回 `runId`，DB 记录 `AutomationRun(status: 'FAILED', errorCode: 'WEBHOOK_INVALID_JSON')` 并入队失败通知；<br/>2. 空请求体按 `{}` 正常受理返回 `202` |
| **API-AUTO-13** | Redis 滑动窗口限流 `429` 与 60s 审计节流阀 | 创建 `rateLimitPerMinute: 2` 的触发器，1 秒内连续发送 5 次合法签名请求 | 前 2 次返回 `202`；第 3~5 次均返回 `HTTP 429`、含正整数 `Retry-After` 响应头与 `{"error":"rate_limited","retryAfterSec":...}`；60s 内 DB 仅落库 **1 条** `AutomationRun(status: 'SKIPPED_RATE_LIMITED')`（防写放大） |
| **API-AUTO-14** | 停用触发器收到合法 Webhook | 将触发器置 `enabled: false`，发送合法签名请求 | 返回 `HTTP 202`，`{"accepted":false,"status":"SKIPPED_DISABLED","runId":"..."}`；不派发目标；DB 记录 `SKIPPED_DISABLED` |
| **API-AUTO-15** | 幂等去重窗口命中、派发失败释放去重锁、以及 D1 全空占位符跳过 | 1. `dedupeKeyExpr: 'gitlab:{{payload.id}}'`, `dedupeWindowSec: 300`：同 `payload.id=42` 发 2 次；<br/>2. 指向离线控制器发 `payload.id=99`（失败）后恢复在线再重发 `payload.id=99`；<br/>3. `dedupeKeyExpr: 'alert:{{payload.alerts[0].fingerprint}}'` 连续发两条均不含 `alerts` 字段的不同告警载荷 | 1. 第 1 次 `202 SUCCEEDED`，第 2 次 `202 SKIPPED_DEDUPE`（`dedupeKey: 'gitlab:42'`），不重复建资源；<br/>2. 首次失败返回 `202 FAILED` 并立即删除 Redis 去重键；恢复后重发 `payload.id=99` 返回 `202 SUCCEEDED`（允许修复后重试）；<br/>3. D1 验证：两条不含 `alerts` 字段的告警均视作无有效去重键，**均执行成功不被误去重** |
| **API-AUTO-16** | 冷却防抖窗口命中与派发失败保留冷却锁 | 创建 `cooldownSec: 60` 的触发器：<br/>1. 成功触发 1 次后立即发第 2 次（不同去重键）；<br/>2. 另一触发器指向离线控制器，失败 1 次后立即发第 2 次 | 1. 第 2 次返回 `202 SKIPPED_COOLDOWN`，不刷新 `lastTriggeredAt`；<br/>2. 首次 `202 FAILED` 后保留冷却占位，第 2 次返回 `202 SKIPPED_COOLDOWN`（防止离线故障告警反复轰炸） |

### 4.3 安全模板渲染与手动测试试运行（`automation-webhook-inbound.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-17** | 原型污染拒绝、鉴权头剥离与对象 `{{json:...}}` 单次序列化 | 1. 保存含 `{{payload.__proto__.polluted}}` 或 `{{payload.constructor.name}}` 的模板；<br/>2. 合法模板含 `{{headers.x-custom-event}}`、`{{headers.authorization}}`、`{{headers.x-gitlab-token}}`、`{{json:payload.meta}}`、`{{uri:payload.title}}`，经 `testAutomationTrigger(dryRun: true)` 测试 | 1. 含原型链关键字保存直接拒绝，错误码 `AUTOMATION_INVALID_TEMPLATE`；<br/>2. `headers.x-custom-event` 正确渲染，`headers.authorization` 与 `headers.x-gitlab-token` 被强制剥离输出空串；<br/>3. `{{json:payload.meta}}` 产出合法单层 JSON（如 `{"env":"prod"}`，**无双重转义引号**）；`{{uri:payload.title}}` 仅做一次 URL 编码 |
| **API-AUTO-18** | 超长模板静态分片（> 4,096）与 32,000 字符预预算安全截断 | 1. 保存含 6,000 字符连续静态文本 + `{{payload.body}}` 的模板；<br/>2. 经 `testAutomationTrigger(dryRun: true)` 传入 50,000 字符的 `payload.body` | 1. 保存成功（编译器自动按 ≤ 4,096 分片，不触发 `FRAGMENT_VALUE_MAX_LENGTH` 报错）；<br/>2. 渲染成功且不触发 `fragment template too large` 抛错，`truncated === true`，`renderedPrompt.length <= 32_000` 且末尾含 `[... 内容已按自动化长度上限截断]` |
| **API-AUTO-19** | `testAutomationTrigger` 干跑与真实试跑语义 | 1. `dryRun: true` 调用 `testAutomationTrigger`；<br/>2. `dryRun: false` 调用 `testAutomationTrigger` | 1. `dryRun: true` 返回 `renderedPrompt`、`extractedDedupeKey`、`run: null`，**不创建目标资源、不写 `AutomationRun`**；<br/>2. `dryRun: false` 跳过外部验签真实派发目标，返回 `run.source === 'MANUAL_TEST'`、`run.status === 'SUCCEEDED'`、`run.createdResourceId` 非空；若目标失败仅返回 `run.status === 'FAILED'`，**不入队 `NotificationOutbox`** |
| **API-AUTO-20** | `automationRuns` 倒序稳定游标分页 | 连续触发产生 5 条 `AutomationRun`，依次以 `first: 2` + `after: nextCursor` 翻页 | 共翻 3 页（2 + 2 + 1），全局按 `(createdAt DESC, _id DESC)` 严格不重不漏，末页 `hasNextPage === false && nextCursor === null` |

### 4.4 四类目标派发、#882 并发排队与 `SESSION` 标题保护（`automation-webhook-inbound.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-21** | `WORKFLOW` 目标派发（`autoCompleteFirstHumanNode=true`）与 #882 控制器并发排队 | 控制器设 `maxConcurrentWorkflows = 1`，触发器绑定标准工作流（`autoCompleteFirstHumanNode: true`、`instanceNameTemplate` 超 80 字符）；短时间连续触发 2 次（不同去重键） | 1. 两次均返回 `202 SUCCEEDED`，`createdResourceType === 'WORKFLOW_INSTANCE'`；<br/>2. 实例名称被截断至 `1~64` 字符，且 `creationOrigin === 'AUTOMATION'`（不建 `ResourceScope`）；<br/>3. 首个 `HUMAN` 节点自动完成且产物等于渲染文本；<br/>4. 第 1 个实例的 AI 节点进入 `RUNNING`（占槽），第 2 个实例的 AI 节点进入 **`QUEUED`**（#882 排队生效，无并发超发） |
| **API-AUTO-22** | `WORKFLOW` 目标手动确认模式（`autoCompleteFirstHumanNode=false`） | 触发器绑定标准已配置工作流且设置 `autoCompleteFirstHumanNode: false`，触发执行 | 1. 返回 `202 SUCCEEDED`，`createdResourceType === 'WORKFLOW_INSTANCE'`，`createdResourceId` 非空；<br/>2. 回查 `WorkflowInstance`：首 `HUMAN` 节点保持 `status === 'READY'`（待人工确认，不自动完成），下游 `AI` 节点保持 `status === 'INITIALIZING'`（不自动启动也不占用控制器并发槽位） |
| **API-AUTO-23** | `SESSION` 目标预设标题防覆写与空模板行为 | 1. 触发器配 `titleTemplate: '告警-{{payload.id}}'` + 非空 `payloadTemplate: '请排查超长故障描述...'` 触发；<br/>2. 触发器 `payloadTemplate: null` 触发 | 1. 创建会话成功（`createdResourceType === 'SESSION'`），首条入队消息经 `sessionQueueService.enqueue` 派发写入 `AcpMessage` 后，回查 `Session.title` **仍严格等于 `'告警-101'`（未被首条消息前 50 字符覆写）**；<br/>2. 空模板仅建会话、不产生 `SessionQueuedPrompt` 空消息 |
| **API-AUTO-24** | `WORKGROUP` 目标参数映射与归档工作组失败 | 1. 指向活跃工作组（`receiverSlugs: ['orchestrator']`, `delivery: 'QUEUE'`, `payloadTemplate: null`）触发；<br/>2. 指向已归档工作组触发 | 1. 活跃工作组返回 `202 SUCCEEDED`（`createdResourceType === 'WORKGROUP'`），工作组消息写入成功且 `body` 含自动兜底文本、`receivers` 含 `orchestrator`；<br/>2. 已归档工作组返回 `202 FAILED`，`errorCode === 'TARGET_RESOURCE_NOT_FOUND'` 并触发失败通知 |
| **API-AUTO-25** | `BOT` 目标端口解耦降级 | 创建 `targetKind: BOT` 触发器（默认环境未挂载 #889 运行时）并触发 | 返回 `202 FAILED`，`errorCode === 'BOT_RUNTIME_UNAVAILABLE'`，记录脱敏中文错误并触发失败通知（不崩溃、不影响其他触发器） |

### 4.5 多副本 Cron 调度、Misfire 与冷却防自锁（`automation-cron-dispatch.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-26** | Cron 到点触发与多副本并发抢占幂等 | 1. 创建启用中 Cron 触发器，DB 将 `nextRunAt` 设为 `now - 5s`（2 分钟宽限内），等待后台调度器 tick 扫描；<br/>2. 模拟多副本并发：构造一条 `nextRunAt = T0` 的到期记录，在服务/DB 层同时并发发起 2 个抢占（或验证 CAS 条件 `{ _id, nextRunAt: T0 }` 仅 1 个成功） | 1. 宽限窗口内到点自动触发产生 **恰好 1 条** `AutomationRun(source: 'CRON', status: 'SUCCEEDED')`，`trigger.nextRunAt` 推进至未来计划时刻，`trigger.lastTriggeredAt` 更新；<br/>2. 并发抢占场景严格仅 1 个副本拿到旧文档并执行，另一副本返回 `null` 跳过，总执行记录数 === 1 |
| **API-AUTO-27** | Cron 超过 2 分钟宽限窗口 Misfire 跳过（0 补发）与冷却降级防自锁 | 1. 创建启用中 Cron 触发器，DB 将 `nextRunAt` 设为 `now - 300s`（超过默认 120s 宽限窗口），等待调度器 tick；<br/>2. 创建带 `cooldownSec: 60` 且 `lastTriggeredAt: null` 的 Cron 触发器，清理 Redis 冷却键并将 `nextRunAt` 设为 `now - 5s`，触发执行 | 1. Misfire 场景：`trigger.nextRunAt` 被推进至未来时刻，**产生 0 条 `AutomationRun`**，`lastTriggeredAt` 保持不变；<br/>2. 冷却场景：Cron 抢占不提前覆写 `lastTriggeredAt`，本次正常执行成功 `SUCCEEDED` 而非误判 `SKIPPED_COOLDOWN` |

### 4.6 隔离、只读门禁、创建者失权与失败通知闭环（`automation-triggers.test.ts` & `automation-cron-dispatch.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-28** | 无 `userId` 工作区集合跨租户与跨工作区硬隔离 | 用户 A 在工作区 W1 创建触发器 T1 并产生执行记录 R1：<br/>1. 用户 A 切换到同租户另一工作区 W2 查询 `automationTriggers`、`automationTrigger(T1)`、`automationRuns(T1)` 并尝试更新/删除 T1；<br/>2. 另一租户用户 B 执行相同读/写操作 | W2 与租户 B 均**完全不可见** T1 与 R1（列表为空、详情为 `null`），所有写/轮换/测试操作均以 `AUTOMATION_TRIGGER_NOT_FOUND` 拒绝且零 DB 副作用 |
| **API-AUTO-29** | 全局工作区只读开发者角色（`global + developer`）全写拦截 | 团队租户 `admin` 在全局工作区 G 创建触发器 TG；团队 `developer` 携带 `x-workspace-id: G` 依次调用：`automationTriggers`、`automationTrigger(TG)`、`automationRuns(TG)`、`createAutomationTrigger`、`updateAutomationTrigger`、`deleteAutomationTrigger`、`rotateAutomationWebhookSecret`、`testAutomationTrigger(dryRun: true)`、`testAutomationTrigger(dryRun: false)` | 1. 只读查询均成功（且不含密钥明文）；<br/>2. **全部 6 个写/测试调用**（含 `dryRun: true`，D3）一律拒绝并抛出 `WORKSPACE_READ_ONLY`（消息 `global workspace is read-only`），DB 与 Redis 零副作用 |
| **API-AUTO-30** | 目标离线失败通知与出站 Webhook 脱敏校验 | 用户 A 配置本地接收器 Webhook（订阅 `AUTOMATION_FAILED`），创建指向离线控制器的 Webhook 触发器并携带含敏感字段 `{"secret_token":"leaked_123"}` 的合法签名请求触发 | 1. 入站返回 `202 FAILED`（`errorCode: 'TARGET_CONTROLLER_OFFLINE'`）；<br/>2. `notificationoutbox` 写入 `eventId: "automation-run:<runId>"`、`eventType: "automation.run.failed"`、`category: "AUTOMATION_FAILED"`；<br/>3. 本地接收器收到 `X-ZAG-Event: automation.run.failed` 且 HMAC 验签通过；载荷 `deepLink` 含 `/workflows/automations?triggerId=...&runId=...`，`data.automationTriggerId` 与 `data.automationRunId` 正确；<br/>4. `title`/`summary`/整个载荷字符串**严禁出现 `leaked_123`、Webhook 密钥明文或签名头值** |
| **API-AUTO-31** | 创建者移出租户或降权为全局只读后的权限复核与管理员通知回退 | 1. 团队 `admin1` 在全局工作区 G 创建触发器后降权为 `developer`（租户保留另一活跃 `admin2`），外部触发 Webhook；<br/>2. 团队成员 M 在普通工作区 W1 创建触发器后被移出团队租户，外部触发 Webhook | 1. 两次触发均在执行前被实时复核拦截：`AutomationRun(status: 'FAILED', errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED')`，**不创建任何下游资源**；<br/>2. **两次场景均严禁向已失权/已移出的原创建者（`admin1` / `M`）写入 `notificationoutbox`**，均改为向团队当前活跃 `admin`（`admin2`）写入确定性幂等键 `automation-run:<runId>:admin:<adminUserId>` 的脱敏告警 |

### 4.7 索引迁移、工作区删除保护与存量通知回归（`automation-triggers.test.ts`、`notification-settings.test.ts` & `workgroup-optimization.test.ts`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-AUTO-32** | `052` 索引不变量、工作区删除保护（D8）与 10 类通知偏好回归 | 1. 直查 MongoDB `automationtriggers` 与 `automationruns` 索引列表；<br/>2. 创建全新空普通工作区 `W_del`（确保无控制器/会话/工作流等其他 `hasResources` 检查资源），仅在 `W_del` 内创建一条 `targetKind: BOT` 占位触发器（或直插一条归属 `W_del` 的 `AutomationTrigger` 文档），调用 `deleteTenantWorkspace(id: W_del)` → 软删除该触发器后再次调用 `deleteTenantWorkspace(id: W_del)`；<br/>3. 运行更新后的 `notification-settings.test.ts`（显式写入 9 类历史偏好夹具验证自动补齐 `AUTOMATION_FAILED: true`、传入 9 类更新拒绝、传入 10 类更新成功）及 `workgroup-optimization.test.ts`（`API-WGRI12` 10 类断言） | 1. 4 个命名索引全部存在，且 `idx_automation_triggers_cron_due` 带正确 `partialFilterExpression`，`idx_automation_runs_ttl` 的 `expireAfterSeconds === 2_592_000`；<br/>2. 存在活跃触发器时 `deleteTenantWorkspace(id: W_del)` 拒绝并抛出 `'workspace is not empty'`；软删该触发器后二次调用 `deleteTenantWorkspace(id: W_del)` 返回 `true`；<br/>3. 存量 9 类偏好文档读侧自动返回 10 类且 `AUTOMATION_FAILED.enabled === true`；传入 9 类更新被 `BAD_USER_INPUT` 拒绝；传入 10 类更新成功；`workgroup-optimization.test.ts` `API-WGRI12` 与 `vendor-consistency.test.ts` 全绿 |

---

## 5. 失败判定与执行纪律

### 5.1 阻断性失败判定（命中任一条即整体 FAIL）

1. **任何安全红线违背**：
   - GraphQL 查询响应、DB 密文字段外、出站通知载荷或 `agent-api` 日志中出现 `zag_whsec_` 明文密钥或入站签名/原始敏感报文；
   - 不存在的触发器 ID 与验签失败返回不同的 HTTP 状态码或不同的错误体字段（泄露存在性）；
   - 全局工作区 `developer` 任意写 Mutation 未被拦截或产生了 DB/Redis 副作用；
   - 跨租户或跨工作区可读取、修改、轮换或删除他工作区触发器与历史；
   - 创建者移出租户后后台仍派发任务，或仍向已移出的原创建者写入 `NotificationOutbox`。
2. **核心可靠性违背**：
   - Cron 同一计划时间点出现 > 1 条执行记录，或超 2 分钟宽限窗口的 Misfire 发生补发；
   - `WORKFLOW` 批量触发突破控制器 `maxConcurrentWorkflows` 并发上限未进入 `QUEUED`；
   - `SESSION` 自动化预设标题被首条入队消息覆盖；
   - 超 32,000 字符模板渲染抛出异常而非安全截断。
3. **契约与回归违背**：
   - 任意错误码、HTTP 状态码、GraphQL 字段与 `contracts/automation.graphql` / `contracts/automation-webhook.md` / `contracts/notification*.{graphql,md}` 不一致；
   - 既有 `tests/api/src/agent-api/notification-settings.test.ts`、`workgroup-optimization.test.ts`、`tests/api/src/observability/vendor-consistency.test.ts` 或全量 `tests/api` 出现回归失败。

### 5.2 编写与执行纪律

- **禁止射箭画靶**：编写测试时以本 Spec 与 `contracts/` 为唯一输入，不得对照 `servers/agent-api` 实现细节弱化断言。
- **禁止固定 `sleep` 充当异步同步**：等待 Cron 触发、并发排队收敛或 `NotificationOutbox` 投递必须使用 `waitFor(predicate, { timeoutMs, intervalMs })` 轮询状态收敛。
- **严禁跳过测试环境守卫**：CI 与验收执行时 `MONGODB_URI`、`REDIS_URL`、`INTERNAL_API_TOKEN` 必须齐全，禁止因缺环境变量整套 `describe.skipIf` 假绿通过。

---

## 6. 覆盖映射（计划验收对照）

| 需求 / 提案目标 / 计划裁决 | 对应 API 用例编号 |
|---|---|
| G1 一等公民聚合、契约与无 `userId` 工作区隔离 | API-AUTO-01, 02, 03, 05, 20, 28, 32 |
| G2 多副本安全 Cron（5 段 / 时区 / ≥5min / CAS / 2min 宽限 0 补发 / 冷却防自锁） | API-AUTO-02, 04, 26, 27 |
| G3 通用 Webhook 入站（原始字节 / 5 鉴权模式 / 防枚举 401 / 256 KiB / 429 + 60s 审计节流 / 去重 / 冷却 / 停用） | API-AUTO-07 ~ 16 |
| G4 密钥 AES-256-GCM 密文、一次性展示与即时轮换 | API-AUTO-01, 03, 10, 30 |
| G5 安全无代码模板（原型拦截 / 鉴权头剥离 / 单次 JSON / 32k 预算截断 / 4 套预设 / D1 全空去重跳过） | API-AUTO-06, 15, 17, 18 |
| G6 四类目标派发（#882 并发排队 / `autoCompleteFirstHumanNode=false` 手动确认 / `SESSION` 标题防覆写 / `WORKGROUP` 映射 / `BOT` 端口 / 实时权限复核 / D3 全局只读；注：D2 防御性降级由 L2 单测覆盖） | API-AUTO-21 ~ 25, 29, 31 |
| G7 测试预览、审计分页与 `AUTOMATION_FAILED` 脱敏失败通知（含管理员回退与 10 类回归） | API-AUTO-19, 20, 30, 31, 32 |
| D8 工作区删除保护 & 052 索引不变量 | API-AUTO-32 |
