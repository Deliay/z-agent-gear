---
description: 定时自动化（Cron）与通用 Webhook 入站触发器实现方案（Issue #890 / 父方案 #888 P0-2）：按 contract / backend / frontend / infra / qa 拆解可执行任务与精确文件改动、实现顺序、TDD/DDD 落点、四层测试矩阵、052 索引迁移、上线单与计划期裁决
type: Permanent
---

# 定时自动化（Cron）与通用 Webhook 入站触发器 - 实现方案

- **关联 PRD**：[[../../product/draft/20261225-cron-webhook-automation.md]]（v1.0）
- **关联技术提案**：[[../proposals/20261225-feat-cron-webhook-automation.md]]（v1.0，架构、契约全文与数据模型定义以此为准，本文不重复抄写）
- **配套 API 集成测试 Spec**：[[20261225-feat-cron-webhook-automation-api-spec.md]]
- **关联 Issue / PR**：[Deliay/z-agent-gear#890](https://github.com/Deliay/z-agent-gear/issues/890) / PR #903（分支 `feature/20261225-cron-webhook-automation`）
- **领域模型同步**：上游方案阶段已随本分支同步更新 7 份领域模型文档（`60-工作流`、`D0-渠道集成`、`00-领域模型库-索引`、`01-通用语言-术语表`、`02-上下文地图`）；实现阶段若发现任何代码事实与领域模型不一致，必须以代码为准回写修正（见 `docs/engineering/common-rules.md`「Domain Model Sync」）。

> 本文只做从已评审技术提案到可执行工程任务的拆解；契约完整 SDL/HTTP 规范、数据模型字段表与架构图请直接查阅 [[../proposals/20261225-feat-cron-webhook-automation.md]]。

---

## 1. 目标与范围

### 1.1 目标

将技术提案 [[../proposals/20261225-feat-cron-webhook-automation.md]] 拆解为按阶段可执行、按子项目可并行、按 TDD 可验证的实现蓝图，确保交付以下闭环：

1. **契约先行**：冻结 `contracts/automation.graphql`、`contracts/automation-webhook.md`，增量更新 `contracts/notification.graphql`（9 → 10 类）、`contracts/notification-webhook.md`（5 类事件 / 10 类通知）与 `contracts/observability.md`（增补 Webhook 密钥/签名头脱敏路径）。
2. **后端核心能力（`servers/agent-api`）**：落地 `AutomationTrigger` / `AutomationRun` 模型与 `052-automation-indexes.ts` 幂等迁移、零依赖 5 段 Cron 解析与多副本安全调度器、挂载于 `express.json()` 之前的原始字节多格式验签 Webhook 入站路由、Redis 滑动窗口限流/幂等去重/冷却防抖守卫、安全点路径 + `fragment-template` 渲染引擎、四类目标派发器（`WORKFLOW` 接入 #882 并发排队、`SESSION` 支持预设标题且防首条消息覆写、`WORKGROUP` 显式映射 `receivers`、`BOT` 端口解耦 #889）、后台 ALS 脱离与实时权限复核、`NotificationOutbox` 脱敏失败通知（含创建者失权回退租户管理员）。
3. **共享可观测性同步（`packages/observability`）**：在单源 `packages/observability/src/logger.ts` 增补自动化脱敏路径并运行 `node scripts/sync-observability.mjs` 同步至全部 5 个运行时。
4. **前端工作台体验（`apps/agent-web`）**：新增 `/workflows/automations` 自动化触发器管理页、新建/编辑表单（实时 Cron 5 次预览与 4 套外部预设）、Webhook 一次性密钥展示与轮换弹窗、手动测试与样例报文渲染预览弹窗、分页执行历史与产出资源直达、通知偏好 10 类同步。
5. **编排与全分层验证（`infra` / `qa`）**：补齐 Aspire 编排参数与四层测试防线（L1 静态契约 → L2 后端单测 & 前端 unit/browser → L3 `tests/api` → L4 精简全栈 E2E）。

### 1.2 不在范围

- 不实现 GitLab / Linear / Jira / 监控平台的原生 OAuth 绑定、双向状态同步或自动回评。
- 不支持 6 段秒级 Cron、Quartz 方言、宏（`@daily` 等）、触发器链式编排或 DAG 依赖。
- 不允许自动化模板引用 `Valut` 片段或执行任意脚本/JS 表达式。
- 不修改 #882 控制器并发排队核心算法、#889 常驻 Bot 内部架构，不改动控制器 Socket.IO / ACP 协议。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 不承担任何新业务接口或页面改动（前 4 者仅通过 `sync-observability.mjs` 接收共享 `REDACT_PATHS` 生成物同步）。

### 1.3 领域模型同步核对

上游已同步 7 份文档；实现阶段须重点核对以下 3 项计划期裁决是否与领域模型一致（若存在措辞差异须同 PR 回写）：
- `docs/knowledges/domain/60-工作流/00-上下文概览.md`：核对既有核心不变量 #8/#9（`validateTemplateGraph` 强制入度为 0 的首节点有且仅有一个且为 `HUMAN`）保持不变（`workflow-dispatcher.ts` 中的无单一入口 `HUMAN` 节点降级仅为防御性保护，不放宽图不变量）；同时核对工作区删除保护涵盖未软删 `AutomationTrigger`。
- `docs/knowledges/domain/60-工作流/01-聚合与实体.md`：核对 `052-automation-indexes.ts` 索引名与 Mongoose Schema 声明一致。
- `docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`：核对 `automation.run.failed` 出站载荷 `data` 可选引用字段 `automationTriggerId` / `automationRunId` 及 5 事件 / 10 类别计数。

---

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0: Contract & Observability 单源<br/>contracts/* + packages/observability + sync"]
    P1["Phase 1: 数据模型、迁移与核心纯引擎 (agent-api)<br/>Model / 052迁移 / Cron / Template / Crypto / AuthGuard"]
    P2["Phase 2: 基础设施守卫与目标派发 (agent-api)<br/>TrafficGuard / Session标题守卫 / 4类Dispatcher / Executor / Notification"]
    P3["Phase 3: 入口集成与运行时 (agent-api + infra)<br/>GraphQL Schema&Resolver / Inbound Router / Cron Scheduler / AppHost"]
    P4["Phase 4: 前端契约生成与工作台 UI (agent-web)<br/>graphql:codegen / Automations页 / 弹窗 / 通知偏好10类"]
    P5["Phase 5: 分层集成与端到端验证 (qa)<br/>L1 守卫 / L2 单元&Browser / L3 tests/api / L4 E2E黄金路径"]

    P0 --> P1
    P0 --> P4
    P1 --> P2
    P2 --> P3
    P3 --> P5
    P4 --> P5
```

| 阶段 | 前置依赖 | 可并行度 | 阶段出口标准 |
|---|---|---|---|
| **Phase 0（Contract + Observability）** | 无 | 顺序（先契约后同步） | 4 份契约落地；`node scripts/sync-observability.mjs --check` 通过；`apps/agent-web` `graphql:codegen` 可生成类型 |
| **Phase 1（数据层与纯函数引擎）** | Phase 0 | 内部模块可并行 | Mongoose 模型 + `052` 迁移 + Cron/模板/验签纯函数单测全绿 |
| **Phase 2（守卫、派发器与通知扩展）** | Phase 1 | 4 个 Dispatcher 与 Notification 增量可并行 | Redis 守卫、4 类目标派发、`Session` 标题防覆写、`NotificationOutbox` 10 类扩展全部单测全绿 |
| **Phase 3（入口挂载与编排）** | Phase 2 | GraphQL / Webhook Router / Cron Scheduler / AppHost 可并行 | `servers/agent-api` `build`、`test`、双写契约守卫、`no-console` 守卫全绿 |
| **Phase 4（前端工作台）** | Phase 0（契约生成后即可与 Phase 1~3 并行开发） | 列表/表单/弹窗/通知偏好可并行 | `apps/agent-web` `graphql:check`、`build`、`lint`、`test:unit`、`test:browser`、`ui-ux-standards.test.ts` 全绿 |
| **Phase 5（QA 全栈集成与 E2E）** | Phase 3 + Phase 4 | L3 API 与 L4 E2E **严禁并行跑在同一 Aspire 实例**（串行执行） | `tests/api` 新增用例 + 存量通知回归全绿；`tests/e2e` 黄金路径全绿 |

---

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 `contract`（唯一接口事实源）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| C1 | `contracts/automation.graphql` | 新增 | 按技术提案 §3.1 冻结全部枚举、类型、输入、Query 与 Mutation；**遵循 D5 不重复声明 `scalar JSON`**（复用 `contracts/agent-session.graphql` 声明） |
| C2 | `contracts/automation-webhook.md` | 新增 | 按技术提案 §3.2 冻结 `POST /api/webhooks/inbound/:triggerId` 原始字节验签、256 KiB 上限、5 种鉴权兼容矩阵、状态码与防枚举 `401` 规范 |
| C3 | `contracts/notification.graphql` | 修改 | `NotificationCategory` 追加 `AUTOMATION_FAILED`（9 → 10 类）；同步更新头部注释（5 类事件）、`NotificationPreferences.categories` 注释（L73 全部 9 类 → 10 类恒返回）与 `NotificationPreferencesInput.categories` 注释（覆盖 10 类且不重复） |
| C4 | `contracts/notification-webhook.md` | 修改 | 更新事件类型为 5 类（追加 `automation.run.failed`）、通知类别为 10 类（追加 `AUTOMATION_FAILED`）；`data` 补充可选 `automationTriggerId` / `automationRunId`；深链规则补充 `/workflows/automations?triggerId=<triggerId>&runId=<runId>` |
| C5 | `contracts/observability.md` | 修改 | §6.1 `REDACT_PATHS` 增补普通标识符路径 `webhookSecret`、`*.webhookSecret`，以及采用 pino `fast-redact` 合法方括号引号语法的含连字符 Header 路径：`["x-zag-signature-256"]`、`headers["x-zag-signature-256"]`、`req.headers["x-zag-signature-256"]`（`x-gitlab-token`、`linear-signature`、`x-hub-signature`、`x-hub-signature-256` 同理，各配顶层 / `headers[...]` / `req.headers[...]` 三态；**严禁裸连字符点分写法**） |

### 3.2 `backend`（覆盖全部 5 个后端/CLI 子项目 + `packages/observability`）

#### 3.2.1 `packages/observability`（共享观测单源，唯一写方）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B-OBS1 | `packages/observability/src/logger.ts` | 修改 | 在 `REDACT_PATHS` 中按 C5 增补 `webhookSecret`、`*.webhookSecret` 及方括号引号形式的含连字符签名/令牌头路径（如 `["x-zag-signature-256"]`、`headers["x-zag-signature-256"]`、`req.headers["x-zag-signature-256"]` 等，确保 `fast-redact` 解析合法） |
| B-OBS2 | `servers/cloud-controller/src/observability/logger.test.ts`（及 `servers/agent-api/src/routes/automation-webhook.test.ts`） | 修改 | 在既有 `REDACT_PATHS` 脱敏单测（T-OBS3，位于 `servers/cloud-controller/src/observability/logger.test.ts`）中新增断言：`createLogger()` 正常初始化不抛 `Invalid path`，且 `webhookSecret` 与各含连字符入站签名/令牌头均脱敏为 `[REDACTED]`；`tests/api/src/observability/vendor-consistency.test.ts` 负责跨 5 包逐字节一致性守卫 |
| B-OBS3 | 5 个运行时 `src/observability/logger.ts` | 自动同步 | 运行 `node scripts/sync-observability.mjs` 生成逐字节全等副本（**禁止手改副本**）并校验 `--check` |

#### 3.2.2 `servers/agent-api`（核心实现落点）

**A. 配置、模型与迁移**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B1 | `servers/agent-api/src/config/index.ts` | 修改 | 新增 `automationCronPollIntervalMs`（`AUTOMATION_CRON_POLL_INTERVAL_MS`，默认 `30_000`，`toNonNegativeInt` 允许 `0` 关闭）、`automationCronMisfireGraceMs`（`AUTOMATION_CRON_MISFIRE_GRACE_MS`，默认 `120_000`，`toPositiveIntStrict`）、`automationCronBatchSize`（默认 `50`）、`automationCronConcurrency`（默认 `5`） |
| B2 | `servers/agent-api/src/models/automation-trigger.ts` | 新增 | `AutomationTrigger` Mongoose Schema（集合 `automationtriggers`）：完整字段、4 分支 `targetConfig` 子文档（`_id: false`）、声明 `idx_automation_triggers_workspace_list` 与部分索引 `idx_automation_triggers_cron_due`；**仅挂 `applyWorkspaceScope(schema)`（独占型），不挂 `applyTenantScope`**（对齐提案 §4.1 无 `userId` 集合口径） |
| B3 | `servers/agent-api/src/models/automation-run.ts` | 新增 | `AutomationRun` Mongoose Schema（集合 `automationruns`）：完整字段、声明 `idx_automation_runs_trigger_page` 与 30 天 TTL 索引 `idx_automation_runs_ttl`；**仅挂 `applyWorkspaceScope(schema)`（独占型），不挂 `applyTenantScope`** |
| B4 | `servers/agent-api/src/migrations/052-automation-indexes.ts` + `052-automation-indexes.test.ts` | 新增 | 幂等创建 `automationtriggers` 与 `automationruns` 全部 4 个索引（复用 `ensureIndex` + `logger.child({ component: 'migration/052-automation-indexes' })`，无 `console.*`） |
| B5 | `servers/agent-api/src/index.ts` | 修改 | 注册 `migration052AutomationIndexes`；在全局 `express.json()` **之前**挂载 `app.use('/api', automationWebhookRouter)`；迁移完成后启动 `automationCronScheduler.start()`；在 `SIGTERM`/`SIGINT` 优雅停止调度器 |

**B. 自动化核心领域服务（`servers/agent-api/src/services/automation/`）**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B6 | `servers/agent-api/src/services/automation/errors.ts` | 新增 | 定义技术提案 §3.4 全部 15 个规范错误码常量、`AutomationError` 类与 `toGraphQLError` 映射（含 `WORKSPACE_READ_ONLY`、`AUTOMATION_*`、`TARGET_*`、`BOT_RUNTIME_UNAVAILABLE`、`WEBHOOK_INVALID_JSON`）；**显式识别 `assertWorkspaceWritable` / `workspace-scope` 抛出的普通 `Error('global workspace is read-only')`（`WORKSPACE_READ_ONLY_MESSAGE`）并转换为 `new GraphQLError(WORKSPACE_READ_ONLY_MESSAGE, { extensions: { code: 'WORKSPACE_READ_ONLY' } })`**，防止 GraphQL-Yoga 默认掩蔽为 `Unexpected error.` |
| B7 | `servers/agent-api/src/services/automation/cron-schedule.ts` + `.test.ts` | 新增 | 零外部依赖 5 段 Cron 解析器（D9）：严格 5 段校验（拒绝 6 段/宏/越界）、复用 `isValidTimeZone`/`localDateTimeParts`/`zonedWallTimeToUtc`、连续 50 次相邻间隔 ≥ 300s 校验、计算未来 N 次 UTC `Date` 与带时区偏移 ISO 8601 字符串（`CronSchedulePreview.nextRuns`）、DST 边界确定性收敛 |
| B8 | `servers/agent-api/src/services/automation/template-engine.ts` + `.test.ts` | 新增 | 安全点路径提取（`payload.*`/`headers.*`/`trigger.*`/`meta.*`、深度 ≤ 12、下标 `0..999`、硬拦截 `__proto__`/`constructor`/`prototype`/`__defineGetter__`/`__defineSetter__`、`headers.*` 剥离鉴权/签名头）、静态 `Plain` 按 ≤ 4,096 自动分片、对象/数组 `{{json:...}}` 单次序列化防双重引号、32,000 字符预预算裁剪（杜绝 `renderFragments` 65,536 硬抛错）、委托 `renderFragments` + noop `ValutResolver`、`dedupeKeyExpr` 提取（**D1：含占位符但全空值时返回 `null` 跳过幂等去重**） |
| B9 | `servers/agent-api/src/services/automation/webhook-presets.ts` + `.test.ts` | 新增 | 单一真相源导出 4 套内置外部预设：`gitlab-mr-issue`、`linear-issue`、`jira-issue`、`monitoring-alert`（含各自鉴权模式、Header、格式、去重键、冷却期、模板与合法样例 JSON；单测验证每套预设的样例 JSON 通过模板引擎渲染无报错） |
| B10 | `servers/agent-api/src/services/automation/webhook-auth.ts` + `.test.ts` | 新增 | Webhook 密钥生成（`zag_whsec_` + `randomBytes(32).toString('base64url')`）、AES-256-GCM 加解密（复用 `services/crypto.ts`）、末 4 位 `webhookSecretHint` 生成、`signatureHeader` 白名单校验（`^[A-Za-z0-9-]{1,64}$` 且非保留头如 `host`/`content-length`/`transfer-encoding`/`connection`）、原始字节 `HMAC_SHA256`（`SHA256_HEX_PREFIXED`/`HEX`/`BASE64`，十六进制大小写不敏感归一）与 `BEARER_TOKEN`（`Authorization: Bearer <secret>` 或自定义头原值）常量时间比对（`timingSafeEqual`） |
| B11 | `servers/agent-api/src/services/automation/traffic-guard.ts` + `.test.ts` | 新增 | Redis 原子 Lua 滑动窗口限流（`automation:webhook:rl:{triggerId}`，60s 窗口返回 `{ allowed, retryAfterSec }`，Redis 故障降级进程内有界滑动窗口 + `warn`）、60s 限流审计节流阀（`automation:webhook:rl-audit:{triggerId}`）、幂等去重占位与失败释放（`automation:dedupe:{triggerId}:{sha256}`，降级查 MongoDB `status:'SUCCEEDED'`）、冷却期占位与失败保留（`automation:cooldown:{triggerId}`，降级比较旧快照 `previousLastTriggeredAt` 防自锁） |
| B12 | `servers/agent-api/src/services/automation/dispatchers/types.ts` & `workflow-dispatcher.ts` & `session-dispatcher.ts` & `workgroup-dispatcher.ts` & `bot-dispatcher.ts` + 各自 `.test.ts` | 新增 | 统一 `AutomationTargetDispatcher` 端口与 4 类实现：<br/>- `workflow-dispatcher.ts`：读取 `ConfiguredWorkflow` 快照并复用 `mapConfiguredNodes` 映射 `nodes`（**同时补齐透传 AI 节点的 4 个会话行为字段**：`reworkSessionBehavior`、`reworkCompactOriginalContext`、`resumeSessionBehavior`、`resumeCompactOriginalContext`，D2），校验同控制器且在线，名称 1~64 截断/兜底，调用 `workflowInstanceService.instantiate(..., { creationOrigin: 'AUTOMATION' })`；`autoCompleteFirstHumanNode=true` 时校验存在唯一入口 `HUMAN` 节点后调用 `completeHumanNode`（否则作为防御性保护降级记 `automation.workflow.auto_complete_skipped`，该防御性分支在 L2 `workflow-dispatcher.test.ts` 中通过 mock 验证）；`autoCompleteFirstHumanNode=false` 时保留首 `HUMAN` 节点为 `READY` 待人工确认；<br/>- `session-dispatcher.ts`：校验控制器在线/目录归属/harness，标题 ≤ 100 截断/兜底，调用 `sessionService.create(..., { title })`；渲染非空时先 `sessionQueueService.enqueue(sessionId, userId, { content, mode: 'QUEUE' })`，再等待 `sessionService.awaitSessionIdle(sessionId)` 返回 `idling` 后调用 `sessionQueueDispatcher.tryDispatch(sessionId, 'explicit')` 真正下发首条指令（`ended`/`disconnected`/`timeout` 或派发返回 null 映射为 `AUTOMATION_DISPATCH_FAILED`，不静默成功）；<br/>- `workgroup-dispatcher.ts`：校验工作组 `ACTIVE`，空模板兜底非空 `body`，映射 `receiverSlugs -> receivers` 调用 `workgroupService.sendMessageByHuman`；<br/>- `bot-dispatcher.ts`：定义解耦端口 `AutomationBotRuntimePort` 与默认降级适配器（返回 `BOT_RUNTIME_UNAVAILABLE`），支持依赖注入真实 #889 `openBotSession` 适配器 |
| B13 | `servers/agent-api/src/services/automation/executor.ts` + `.test.ts` | 新增 | 统一执行管线 `AutomationExecutor`：强制 `runWithWorkspace(undefined)` 起步 → 校验工作区存在与 `TenantMember` 实时写权限（移出或 `global + developer` → `AUTOMATION_ACTOR_PERMISSION_DENIED`）→ 构造 `WorkspaceContext` 包裹 `runWithWorkspace` + `runWithRequestAuth` + `runWithLogContext` → 去重（仅 `WEBHOOK`）→ 冷却 → 渲染 → 派发 → 落库 `AutomationRun` + 更新 `trigger.lastTriggeredAt`/`lastRunStatus`（仅实际执行时写 `lastTriggeredAt`；派发失败释放去重锁、保留冷却锁）→ 非 `MANUAL_TEST` 失败旁路调用 `notificationEventPublisher.enqueueAutomationRunFailed`（创建者失权/移出时严禁通知原创建者，回退查租户活跃 `admin` 上限 10 名逐一入队） |
| B14 | `servers/agent-api/src/services/automation/trigger-service.ts` + `.test.ts` | 新增 | `AutomationTriggerService`：触发器 CRUD（全部写路径首行 `assertWorkspaceWritable`、显式写入与过滤 `tenantId`、`authMode` 缺省与切换自动归一、`CRON` 自动清零 `dedupe*` 并重算 `nextRunAt`）、软删除（`deletedAt: new Date()`, `enabled: false`, `nextRunAt: null`）、密钥轮换（仅 `WEBHOOK`，新密钥即时生效）、`testAutomationTrigger`（`dryRun=true` 纯内存预览 / `dryRun=false` 真实试跑 `source='MANUAL_TEST'`）、`automationRuns` 稳定游标分页（`base64(createdAtISO\|_id)`，`first` 1..100 默认 20）、读侧派生展示名与 `webhookUrl`（`${config.publicBaseUrl}/api/webhooks/inbound/${id}`）及 `targetConfig` 单分支归一化（防 Mongoose 空对象物化） |
| B15 | `servers/agent-api/src/services/automation/cron-scheduler.ts` + `.test.ts` | 新增 | `AutomationCronScheduler`：30s 周期（`AUTOMATION_CRON_POLL_INTERVAL_MS=0` 禁用）在 `runWithWorkspace(undefined)` 下按部分索引扫描到期候选（limit 50），逐条计算 `newNext > now` 并执行单文档原子 CAS `findOneAndUpdate({ _id, kind: 'CRON', enabled: true, deletedAt: null, nextRunAt: snapshot }, { $set: { nextRunAt: newNext } }, { returnDocument: 'before' })`；判定 `now - snapshot <= graceMs`（120s）则按受控并发（默认 5）开单次 OTel 根 span 调用 `executor.execute`，超时则记 `warn` `automation.cron.misfire_skipped` 跳过不补发；定时器 `.unref()` |

**C. 既有领域增量改动与入口层（`servers/agent-api`）**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B16 | `servers/agent-api/src/services/session.ts` + `session.test.ts` | 修改 | 1. `create` 入参新增可选 `title?: string`（trim 后 1..200 截断落库）；<br/>2. `addMessage` 第 2426~2448 行首条消息自动标题改为原子条件更新：`Session.findOneAndUpdate({ _id: sessionId, $or: [{ title: { $exists: false } }, { title: null }, { title: '' }, { title: 'New Session' }] }, { $set: { title } })`，保护自动化预设标题不被首条入队消息覆写 |
| B17 | `servers/agent-api/src/services/workspace-service.ts` + `workspace-service.test.ts` | 修改 | `hasResources(workspaceId)` 增加 `AutomationTrigger.countDocuments({ workspaceId: objectId, deletedAt: null })`（D8） |
| B18 | `servers/agent-api/src/models/notification-preferences.ts`、`src/services/notification/types.ts`、`event-publisher.ts`、`webhook-adapter.ts` + `event-publisher.test.ts`、`webhook-adapter.test.ts`、`preferences-service.real.test.ts`、`settings-service.test.ts` | 修改 | 1. `NOTIFICATION_CATEGORIES` 追加 `'AUTOMATION_FAILED'`（10 类）；<br/>2. `INTERACTION_WINDOWS_MS.AUTOMATION_FAILED = 5 * 60 * 1000`；**不纳入** `INTERACTIVE_CATEGORIES`；`NOTIFICATION_EVENT_TYPES.automationRunFailed = 'automation.run.failed'`；`NotificationEventEnvelope.data` 追加可选 `automationTriggerId` / `automationRunId`；<br/>3. `event-publisher.ts`：① 穷尽映射 `CATEGORY_TITLES` 追加 `AUTOMATION_FAILED: '自动化触发失败'`；② `enqueue()` 构造 `envelope.data` 时**显式透传 `automationTriggerId: input.data?.automationTriggerId ?? null` 与 `automationRunId: input.data?.automationRunId ?? null`**；③ 新增 `enqueueAutomationRunFailed(...)`（含正常/管理员回退确定性幂等键、脱敏 ≤ 200 字符摘要、深链 `/workflows/automations?triggerId=...&runId=...`）；<br/>4. `webhook-adapter.ts#buildWebhookPayload` 按 D7 在 `automationTriggerId`/`automationRunId` 存在时附带输出；<br/>5. 同步更新存量硬编码 9 类断言单测：`preferences-service.real.test.ts`（L42）与 `settings-service.test.ts`（L60）改为 `toHaveLength(10)` |
| B19 | `servers/agent-api/src/graphql/schemas/notification.ts` + `notification.test.ts` | 修改 | `NotificationCategory` 同步追加 `AUTOMATION_FAILED`；更新 `notification.test.ts` 断言 `size === 10` 并包含 `AUTOMATION_FAILED` |
| B20 | `servers/agent-api/src/graphql/schemas/automation.ts` + `automation.test.ts` | 新增 | 手写 GraphQL typeDefs（逐字对齐 `contracts/automation.graphql`）；新增双写契约守卫单测 `automation.test.ts`（逐定义 `print` 比对，确保零漂移） |
| B21 | `servers/agent-api/src/graphql/resolvers/automation.ts` + `automation.test.ts` | 新增 | 薄 Resolver 层（校验 `currentUser`，委托 `automationTriggerService` / `cronScheduleEvaluator` / `webhookPresets`，经 `toGraphQLError` 统一透传 `AutomationError` 与 `WORKSPACE_READ_ONLY_MESSAGE -> GraphQLError(code: 'WORKSPACE_READ_ONLY')`，严禁暴露密文或内部堆栈） |
| B22 | `servers/agent-api/src/graphql/schemas/index.ts` & `src/graphql/resolvers/index.ts` | 修改 | 登记 `automationTypeDefs` 与 `automationResolvers`（`Query` + `Mutation`；类型派生在服务层完成） |
| B23 | `servers/agent-api/src/routes/automation-webhook.ts` + `automation-webhook.test.ts` | 新增 | `POST /webhooks/inbound/:triggerId`（挂载在 `/api` 下）：`express.raw({ type: () => true, limit: '256kb' })` + body-parser `entity.too.large` 错误处理转 `413 { error: 'payload_too_large' }`；按提案 §5.2 执行查文档 → 验签（统一 `401`）→ 限流（`429` + `Retry-After` + 60s 审计节流）→ 停用判定（`202 SKIPPED_DISABLED`）→ JSON 解析（空体 `{}`，非法 `400` + 写 `FAILED`）→ `executor.execute` → `202`；OTel span 属性与白名单结构化日志（绝不打印 `req.body`/`req.headers`/密钥） |

#### 3.2.3 其余后端与 CLI 子项目（显式核对与影响说明）

| 子项目 | 是否有业务改动 | 精确文件改动与说明 |
|---|---|---|
| `servers/admin-api` | 无业务改动 | 仅随 B-OBS3 自动同步 `servers/admin-api/src/observability/logger.ts`；不新增后台接口或集合 |
| `servers/controller-api` | 无业务改动 | 仅随 B-OBS3 自动同步 `servers/controller-api/src/observability/logger.ts`；现有会话/工作流/工作组中继链路无缝复用 |
| `servers/cloud-controller` | 无业务改动 | 仅随 B-OBS3 自动同步 `servers/cloud-controller/src/observability/logger.ts`；容器编排协议不变 |
| `packages/agent-controller` | 无业务改动 | 仅随 B-OBS3 自动同步 `packages/agent-controller/src/observability/logger.ts`；不提升 `agent-gear` 最低版本门禁 |

### 3.3 `frontend`（覆盖 `agent-web` 与 `admin-web`）

#### 3.3.1 `apps/agent-web`（核心前端落点）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F1 | `apps/agent-web/src/graphql/automation.ts` | 新增 | 定义全部 GraphQL Fragment / Query / Mutation（`AUTOMATION_TRIGGER_FIELDS`、`GET_AUTOMATION_TRIGGERS`、`GET_AUTOMATION_TRIGGER`、`GET_AUTOMATION_RUNS`、`GET_AUTOMATION_WEBHOOK_PRESETS`、`PREVIEW_CRON_SCHEDULE`、`CREATE_AUTOMATION_TRIGGER`、`UPDATE_AUTOMATION_TRIGGER`、`DELETE_AUTOMATION_TRIGGER`、`ROTATE_AUTOMATION_WEBHOOK_SECRET`、`TEST_AUTOMATION_TRIGGER`），遵守标准 GraphQL `fragment`（禁止 JS 字符串拼接） |
| F2 | `apps/agent-web/src/graphql/generated/{schema,operations}.ts` + `src/graphql/types.ts` | 生成/修改 | 运行 `pnpm --dir apps/agent-web run graphql:codegen` 生成最新类型；同步 `src/graphql/types.ts` 中 `NotificationCategoryValue` 枚举补齐 `'AUTOMATION_FAILED'` |
| F2b | `apps/agent-web/src/lib/apollo-cache.ts` + `src/lib/__tests__/apollo-cache.test.ts` | 修改 | 在 `createAgentGearCache()` 的 `typePolicies.Query.fields` 中，参照 `workflowInstancesFieldPolicy` 新增 `automationRuns` 游标分页 `FieldPolicy`（`keyArgs: ['triggerId']`，首页替换、`after` 追加页按 `__ref`/`id` 去重合并），支撑 `AutomationRunHistoryList.tsx` `fetchMore` 稳定累积历史页，并补充对应单测 |
| F3 | `apps/agent-web/src/lib/status-matrix.ts` + `status-matrix.test.ts` | 修改 | 新增 `AUTOMATION_RUN_STATUS_MATRIX`（6 态：`SUCCEEDED`→`success`「成功」、`FAILED`→`destructive`「失败」、`SKIPPED_DEDUPE`→`muted`「已去重」、`SKIPPED_COOLDOWN`→`muted`「冷却跳过」、`SKIPPED_DISABLED`→`muted`「停用跳过」、`SKIPPED_RATE_LIMITED`→`warning`「已限流」）及 `automationRunStatusVisual()` 唯一出口，全量使用语义 Token（禁止硬编码色值） |
| F4 | `apps/agent-web/src/lib/notification-labels.ts` + 通知设置相关单测（`NotificationPreferencesCard.test.tsx` / `.browser.test.tsx` / `NotificationWebhookCard.test.tsx`） | 修改 | `NOTIFICATION_CATEGORY_ORDER` 追加 `'AUTOMATION_FAILED'`；`LABELS` 映射「自动化触发失败」；`HINTS` 映射「定时或 Webhook 自动化执行失败时提醒」；更新存量 9 类测试夹具为 10 类 |
| F5 | `apps/agent-web/src/lib/automation-utils.ts` + `.test.ts` | 新增 | 纯函数工具：Cron 常用 5 段快捷预设（每 15 分钟 / 每小时 / 每日 09:00 / 工作日 09:00 / 每周一 09:00）、产出资源深链映射（`WORKFLOW_INSTANCE`→`/workflows/:id`、`SESSION`/`BOT_SESSION`→`/sessions/:id`、`WORKGROUP`→`/workgroups/:id`）、错误码中文友好文案映射、IANA 时区默认探测与常用列表 |
| F6 | `apps/agent-web/src/components/automation/AutomationTriggerFormDialog.tsx` | 新增 | 新建/编辑触发器表单抽屉/弹窗：基础信息、触发方式切换（创建态可选，编辑态 `kind` 只读锁定）；Cron 分区（快捷预设胶囊、5 段输入、时区选择、防抖调用 `previewCronSchedule` 实时展示未来 5 次运行时间与 `tabular-nums`）；Webhook 分区（4 套外部预设一键填充、鉴权模式/签名格式/自定义 Header、去重键/窗口、冷却、限流）；4 类目标选择器（复用 `useHomeOverview()` 在线控制器与工作目录，离线项显式标注）；模板编辑器（占位符快捷插入、16,384 上限提示）；受控表单隔离防轮询卸载 |
| F7 | `apps/agent-web/src/components/automation/WebhookSecretOnceDialog.tsx` | 新增 | 仅创建 Webhook 或轮换密钥成功后弹出的明文密钥一次性展示弹窗：入站 URL 一键复制、`webhookSecret` 一键复制、醒目安全提示（关闭后不可再查）、对应鉴权模式的 `curl` 调用示例、`whitespace-pre-wrap break-all` 防溢出 |
| F8 | `apps/agent-web/src/components/automation/TestAutomationTriggerDialog.tsx` | 新增 | 手动测试弹窗：Webhook 样例 JSON 编辑器（支持一键载入预设样例 JSON）、可选请求头编辑；「预览渲染（干跑）」展示 `renderedPrompt`、`truncated` 标识与 `extractedDedupeKey`；「执行测试触发（真实试跑）」展示本次 `AutomationRun` 状态与直达产出资源链接 |
| F9 | `apps/agent-web/src/components/automation/AutomationTriggerDetailPanel.tsx` + `AutomationRunHistoryList.tsx` | 新增 | 详情与执行历史面板：配置摘要卡（Cron 表达式/时区/未来 5 次预览或 Webhook 入站 URL 复制 + 鉴权摘要 + `webhookSecretHint` + 轮换密钥入口）、启停/编辑/测试/删除（二次确认）操作栏；分页执行历史表/卡片（时间 `tabular-nums`、来源标签、状态语义徽标、去重键、耗时 `tabular-nums`、失败原因、直达产出资源按钮、`fetchMore` 加载更多，支持 `?runId=` 高亮定位） |
| F10 | `apps/agent-web/src/pages/AutomationsPage.tsx` + `AutomationsPage.browser.test.tsx` | 新增 | `/workflows/automations` 主从管理页（支持 `?triggerId=&runId=` 深链定位）：类型筛选 `SegmentedControl`（全部 / 定时 / Webhook）+ 状态筛选、触发器列表、空态/加载态（`loading && !data`）/错误重试态、全局工作区只读态横幅与全写操作隐藏/禁用、桌面双栏与窄视口（375px）单栏响应式布局 |
| F11 | `apps/agent-web/src/App.tsx`、`src/pages/WorkflowsIndexPage.tsx`、`src/components/sidebar/WorkflowsPanel.tsx` | 修改 | 1. `App.tsx` 新增 `<Route path="workflows/automations" element={<AutomationsPage />} />`（位于 `workflows/:id` 之前防路径参数误匹配！）；<br/>2. `WorkflowsIndexPage.tsx` 顶栏新增「自动化触发器」跳转入口；<br/>3. `WorkflowsPanel.tsx` 顶部新增「自动化触发器」导航条目（匹配 `/workflows/automations` 高亮） |
| F12 | `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 修改 | 按需在 `TABULAR_CHECKLIST` 登记自动化页关键数值容器（执行耗时 / 未来运行时间），确保静态守卫全通过 |

#### 3.3.2 `apps/admin-web`

| 子项目 | 是否有业务改动 | 说明 |
|---|---|---|
| `apps/admin-web` | 无改动 | 自动化触发器属于前台工作区级能力，不涉及管理后台页面与 `admin-*.graphql` 契约 |

### 3.4 `infra`（服务编排与运行配置）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| I1 | `aspire/AgentGear.AppHost/AppHost.cs` | 修改 | 新增可配置参数 `automation-cron-poll-interval-ms`（读取 `Parameters:automation-cron-poll-interval-ms`，缺省 `"30000"`）与 `automation-cron-misfire-grace-ms`（缺省 `"120000"`），注入至 `agentApi` 环境变量 `AUTOMATION_CRON_POLL_INTERVAL_MS` 与 `AUTOMATION_CRON_MISFIRE_GRACE_MS`；确认 `PUBLIC_BASE_URL`、`FRONTEND_URL`、`CREDENTIAL_ENCRYPTION_KEY` 在 dev 与 publish 模式均已正确透传（代码核对已透传） |

### 3.5 `qa`（集成测试、回归同步与 E2E）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| Q1 | `tests/api/src/agent-api/notification-settings.test.ts` + `tests/api/src/agent-api/workgroup-optimization.test.ts` | 修改 | 1. `notification-settings.test.ts`：`ALL_CATEGORIES` 同步追加 `'AUTOMATION_FAILED'`（9 → 10 类）且更新 L150 `toHaveLength(10)`；<br/>2. `workgroup-optimization.test.ts`（L2654 `API-WGRI12`）：`expect(categories).toHaveLength(9)` 同步更新为 `10`，确保既有套件零回归 |
| Q2 | `tests/api/src/agent-api/automation-support.ts` + `automation-triggers.test.ts` + `automation-webhook-inbound.test.ts` + `automation-cron-dispatch.test.ts` | 新增 | 按配套 [[20261225-feat-cron-webhook-automation-api-spec.md]] 全量实现 API-AUTO-01 ~ API-AUTO-32（CRUD、Cron 校验与多副本抢占/Misfire、Webhook 原始字节多模式验签/防枚举 401/413/429/去重/冷却/停用、模板安全与预算截断、四类目标派发与 #882 并发排队、`SESSION` 标题防覆写、无 `userId` 跨租户/跨工作区隔离、全局工作区只读拒绝、创建者失权回退通知管理员、052 索引迁移断言） |
| Q3 | `tests/e2e/src/automation-triggers.spec.ts` | 新增 | 按 `frontend-testing-architecture.md` 准入红线控制在 **2 条黄金路径**（归属 `isolated` 默认并行，不纳入 `@smoke`）：<br/>1. 创建 Webhook 触发器（选择 GitLab 预设、绑定会话/工作流目标）→ 弹窗复制一次性密钥并确认关闭不再回显 → 发起合法签名入站 HTTP 请求 → 刷新执行历史看到 `成功` 记录并点击直达产出资源；<br/>2. 创建 Cron 触发器并验证实时未来 5 次时间预览 → 手动干跑预览与启停/删除闭环 |

---

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构切入点（遵循 `tdd` skill）

每个核心模块遵循「先写可观察行为测试（RED）→ 最少实现通过（GREEN）→ 深化模块重构（REFACTOR）」：

1. **示踪子弹 1（Cron 纯引擎）**：先为 `cron-schedule.test.ts` 写 5 段文法、`< 5 min` 步长与不均匀列表（`0,3 * * * *` / `58,1 * * * *`）、非法时区、DST 跳变与带偏移 ISO 8601 测试 → 实现 `cron-schedule.ts`。
2. **示踪子弹 2（模板安全引擎）**：先为 `template-engine.test.ts` 写原型链攻击拒絶、`headers.*` 鉴权头剥离、超 4,096 静态分片、对象/数组 `{{json:...}}` 单次序列化、超 32,000 预预算裁剪（不抛 65,536）、以及 D1 空占位符去重键跳过测试 → 实现 `template-engine.ts`。
3. **示踪子弹 3（验签与流量守卫）**：先为 `webhook-auth.test.ts` 与 `traffic-guard.test.ts` 写 3 种 HMAC 格式、自定义令牌头、常量时间防伪造、Lua 滑动窗口 429、`rl-audit` 60s 节流、失败释放去重/保留冷却及 Redis 降级测试 → 实现 `webhook-auth.ts` 与 `traffic-guard.ts`。
4. **示踪子弹 4（多副本 Cron CAS + Misfire + 冷却防自锁）**：用 `mongodb-memory-server` 并发执行双调度器 tick 断言仅 1 次执行、超 120s 宽限窗口跳过 0 补发、Redis 降级冷却不自锁 → 实现 `cron-scheduler.ts` 与 `executor.ts`。
5. **示踪子弹 5（契约双写与前端 Browser 布局防线）**：先写 `schemas/automation.test.ts` 双写守卫与 `AutomationsPage.browser.test.tsx`（含 375px 窄视口 + 超长 Webhook URL/JSON 的 `expectNoHorizontalOverflow`）→ 实现 Schema/Resolver 与前端页面。

### 4.2 DDD 战术设计落点

| DDD 构造块 | 归属上下文 | 代码落点 | 关键不变量 |
|---|---|---|---|
| **聚合根 `AutomationTrigger`** | `60-工作流` | `models/automation-trigger.ts` + `services/automation/trigger-service.ts` | 独占工作区归属（`tenantId` + `workspaceId`）；`kind` 创建后不可变；`CRON` 最小间隔 ≥ 5 分钟且停用时 `nextRunAt=null`；`WEBHOOK` 密钥密文存库永不回读；全局工作区 `developer` 零写入 |
| **审计账本实体 `AutomationRun`** | `60-工作流` | `models/automation-run.ts` | 仅追加不可变记录；30 天 TTL 自动过期；`sourceSummary` / `error` 严禁含原始报文与密钥 |
| **值对象（CronSchedule / TemplateCompilation / TargetConfig）** | `60-工作流` | `cron-schedule.ts` / `template-engine.ts` | 纯值校验，无副作用；`TargetConfig` 四分支互斥归一化 |
| **领域服务（`AutomationExecutor` / `AutomationCronScheduler`）** | `60-工作流` | `executor.ts` / `cron-scheduler.ts` | 后台脱离 ALS → 实时复核创建者写权限 → 还原受控 `WorkspaceContext`；多副本单文档 CAS 抢占 |
| **防腐层端口（`AutomationTargetDispatcher` & `AutomationBotRuntimePort`）** | `60-工作流` → `50/C0/F0` | `services/automation/dispatchers/*` | 隔离工作流、会话、工作组与并行演进的 #889 常驻 Bot，统一返回 `{ createdResourceType, createdResourceId }` 与规范错误码 |
| **跨上下文集成事件（`automation.run.failed`）** | `60-工作流` → `D0-渠道集成` | `services/notification/event-publisher.ts` | 旁路失败隔离；脱敏摘要 + 确定性幂等键；创建者失权/移出租户时仅回退通知活跃租户管理员 |

---

## 5. 测试矩阵

按 `docs/engineering/frontend-testing-architecture.md` 四层质量防线分层分流：

| 防线层级 | 载体 / 目录 | 覆盖范围 | 执行命令 | 阻断判据 |
|---|---|---|---|---|
| **L1 静态契约与结构守卫** | `contracts/*.graphql`、`packages/observability`、`servers/agent-api`、`apps/agent-web`、`tests/api/src/observability/` | GraphQL 契约 ↔ 后端手写 Schema 双写守卫；前端 Codegen 与 `tsc -b`；`no-console` 守卫（含迁移 052）；`sync-observability.mjs --check` 与 `vendor-consistency.test.ts`；`ui-ux-standards.test.ts`（零微字号/无硬编码色值/`tabular-nums`/无裸 `if (loading)`） | `node scripts/sync-observability.mjs --check`<br/>`pnpm --dir servers/agent-api run build`<br/>`pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint` | 任一命令非零退出即阻断合并 |
| **L2 后端单元测试** | `servers/agent-api/src/services/automation/*.test.ts`、`src/routes/automation-webhook.test.ts`、`src/migrations/052-*.test.ts`、`src/graphql/schemas/{automation,notification}.test.ts`、`src/services/notification/*.test.ts`、`servers/cloud-controller/src/observability/logger.test.ts` | Cron 5 段文法/最小周期/DST/ISO8601；模板路径/原型污染/鉴权头剥离/单次 JSON/32k 预算截断/D1 全空占位符去重；3 种 HMAC & Bearer & 自定义头常量时间验签；Lua 限流与降级；4 类目标 Dispatcher（含 D2 无单一入口 `HUMAN` 节点防御性降级 mock 验证、4 个 AI 会话行为字段透传、`Session` 预设标题防覆写）；权限复核与管理员通知回退；`REDACT_PATHS` 方括号引号语法初始化与脱敏（T-OBS3）；052 幂等索引迁移 | `pnpm --dir servers/agent-api test`<br/>`pnpm --dir servers/cloud-controller test -- src/observability/logger.test.ts` | 全量单测 100% 通过，新增核心模块覆盖率 ≥ 80% |
| **L2 前端单元与真实 Browser** | `apps/agent-web/src/lib/automation-utils.test.ts`、`status-matrix.test.ts`、`lib/__tests__/apollo-cache.test.ts`、`components/settings/__tests__/Notification*.test.tsx`、`pages/AutomationsPage.browser.test.tsx` | 纯函数/状态矩阵/`automationRuns` Apollo 分页缓存合并/10 类通知偏好；真实 Chromium + Tailwind v4：列表筛选/空态/加载态不卸载表单/错误重试、Cron 实时 5 次预览与报错提示、4 套外部预设填充、一次性密钥弹窗与轮换、测试预览渲染与截断提示、全局工作区只读态按钮屏蔽、375px 窄视口 + 超长 URL/JSON `expectNoHorizontalOverflow` | `pnpm --dir apps/agent-web run test:unit`<br/>`pnpm --dir apps/agent-web run test:browser` | 单元与真实浏览器测试 100% 通过，横向溢出差值 `<= 1px` |
| **L3 后端 API 集成测试** | `tests/api/src/agent-api/automation-*.test.ts` + `notification-settings.test.ts` | 真实 Aspire 服务 + MongoDB + Redis：32 条端到端 API 用例（详细断言见 [[20261225-feat-cron-webhook-automation-api-spec.md]]）+ 存量通知 10 类零回归 | `pnpm --dir tests/api test`（在 Aspire 就绪后串行执行） | 全部新增与存量回归用例 100% 通过 |
| **L4 精简全栈 E2E** | `tests/e2e/src/automation-triggers.spec.ts` | 2 条黄金路径（归属 `isolated` 并行，不加 `@smoke`）：Webhook 创建→复制一次性密钥→外部签名触发→历史直达产出；Cron 创建预览→干跑→启停/删除 | `pnpm --dir tests/e2e run typecheck`<br/>`pnpm --dir tests/e2e run test:isolated -- automation-triggers.spec.ts` | 2 条黄金路径稳定通过；`playwright test --list` 确认归属 `isolated` 无遗漏 |

---

## 6. 数据模型与迁移执行顺序

### 6.1 集合与索引清单

数据模型字段定义以技术提案 [[../proposals/20261225-feat-cron-webhook-automation.md]] §4.1 为准。生产环境 `autoIndex = false`，全部索引由幂等迁移 `052-automation-indexes.ts` 显式创建：

| 集合 | 索引名 | 键定义 | 选项 |
|---|---|---|---|
| `automationtriggers` | `idx_automation_triggers_workspace_list` | `{ tenantId: 1, workspaceId: 1, deletedAt: 1, createdAt: -1 }` | — |
| `automationtriggers` | `idx_automation_triggers_cron_due` | `{ kind: 1, enabled: 1, nextRunAt: 1 }` | `partialFilterExpression: { kind: 'CRON', enabled: true, deletedAt: null }` |
| `automationruns` | `idx_automation_runs_trigger_page` | `{ tenantId: 1, workspaceId: 1, triggerId: 1, createdAt: -1, _id: -1 }` | — |
| `automationruns` | `idx_automation_runs_ttl` | `{ createdAt: 1 }` | `expireAfterSeconds: 2_592_000`（30 天） |

### 6.2 迁移与启动执行顺序

1. **代码部署与重启 `agent-api`** → `mongoose.connect()` 成功。
2. **启动迁移链 `runMigrations(...)`**：紧随 `migration051WorkflowConcurrencyIndexes` 执行 `migration052AutomationIndexes`（幂等 `ensureIndex`，零数据改写、无锁表停机风险）。
3. **既有集合兼容**：
   - `notificationpreferences`：无需数据回填迁移；`normalizePreferences` 读侧自动为存量 9 类文档补齐 `{ category: 'AUTOMATION_FAILED', enabled: true }`。
   - `notificationoutbox`：可加性新增 `eventType = 'automation.run.failed'` 与 `category = 'AUTOMATION_FAILED'`，零迁移成本。
4. **后台调度器启动**：必须在 `runMigrations` 完成后才执行 `automationCronScheduler.start()`，确保首次扫描即命中 `idx_automation_triggers_cron_due` 部分索引。
5. **路由挂载顺序硬约束**：`app.use('/api', automationWebhookRouter)` 必须位于 `app.use(httpContext())` 之后、全局 `app.use(express.json({ limit: '20mb' }))` **之前**。

---

## 7. 上线单

### 7.1 环境变量清单

| 变量名 | 所属服务 | 是否必填 | 默认值 | 说明 |
|---|---|---|---|---|
| `CREDENTIAL_ENCRYPTION_KEY` | `agent-api` | **生产必填**（64 位 hex / 32 字节） | dev 占位全 0（非生产） | AES-256-GCM 加密 Webhook Secret；**生产不可为全 0 占位符，且多副本须保持一致** |
| `PUBLIC_BASE_URL` | `agent-api` | **生产必填** | `http://localhost:10001` | 拼装 `AutomationTrigger.webhookUrl` 的对外基址（不含尾斜杠）；确保公网/外部系统可达 `POST {PUBLIC_BASE_URL}/api/webhooks/inbound/:triggerId` |
| `FRONTEND_URL` | `agent-api` | 生产必填（已有） | `http://localhost:5173` | 拼装 `automation.run.failed` 通知深链 |
| `AUTOMATION_CRON_POLL_INTERVAL_MS` | `agent-api` | 可选 | `30000` | Cron 扫描间隔（ms）；`0` 为禁用本副本 Cron 调度（紧急止损/灰度开关） |
| `AUTOMATION_CRON_MISFIRE_GRACE_MS` | `agent-api` | 可选 | `120000` | 停机恢复宽限窗口（ms）；超出则跳过不补发 |
| `AUTOMATION_CRON_BATCH_SIZE` | `agent-api` | 可选 | `50` | 单轮扫描最大拉取到期触发器数 |
| `AUTOMATION_CRON_CONCURRENCY` | `agent-api` | 可选 | `5` | 单副本单轮执行并发上限 |

### 7.2 发布步骤

1. **发布前核查**：
   - 确认目标环境 `agent-api` 已配置非默认 `CREDENTIAL_ENCRYPTION_KEY`、外网可达的 `PUBLIC_BASE_URL` 与正确 `FRONTEND_URL`。
   - 确认入口网关 / Ingress 允许 `POST /api/webhooks/inbound/*` 透传自定义签名头（如 `X-ZAG-Signature-256`、`X-Gitlab-Token`、`Linear-Signature`、`X-Hub-Signature`）且请求体上限 ≥ 256 KiB。
   - 确认 L1 / L2 / L3 / L4 全部质量门禁通过。
2. **后端滚动发布（先于前端）**：
   - 滚动部署 `servers/agent-api`（其余 4 个后端/CLI 服务仅同步 `REDACT_PATHS`，可按常规节奏随发）。
   - 观察启动日志确认 `component: "migration/052-automation-indexes"` 4 条 `automation index ensured` 成功且无报错、`component: "automation-cron"` 已启动。
3. **前端发布**：
   - 部署 `apps/agent-web` 静态产物，确认 `/workflows/automations` 与设置页通知偏好 10 类开关渲染正常。
4. **线上冒烟验证**：
   - 使用测试工作区创建一条 Webhook 触发器，复制一次性密钥，发送非法签名确认 `401`、发送合法签名确认 `202` 并落地 `AutomationRun`，随后删除测试触发器。

### 7.3 回滚方案

- **紧急止损（零停机，秒级）**：
  - 若 Cron 调度异常：将环境变量 `AUTOMATION_CRON_POLL_INTERVAL_MS=0` 并重启 `agent-api`，立即停止全部定时扫描，不影响 Webhook 与既有功能。
  - 若需临时阻断入站 Webhook：在入口网关/Ingress 屏蔽 `/api/webhooks/inbound/*` 返回 `503`。
- **完整版本回滚**：
  - 先回滚 `apps/agent-web` 至上一版本，再回滚 `servers/agent-api` 至上一版本。
  - **数据兼容性**：新增集合 `automationtriggers` / `automationruns` 与既有集合解耦，无需删表；`notificationpreferences` 若已保存含 `AUTOMATION_FAILED` 的 10 类文档，旧版 `normalizePreferences` 读侧按 9 类白名单映射安全忽略未知项，但若旧版用户在回滚窗口内提交保存会写回 9 类（重新发布后读侧自动再补回 `AUTOMATION_FAILED: true`），**无数据破坏风险**。

### 7.4 监控与告警

| 监控项 | 日志 / 指标采集点 | 告警阈值与处置 |
|---|---|---|
| Cron 调度执行失败率 | `component="automation-executor"` + `source="CRON"` + `status="FAILED"` | 5 分钟内失败率 > 20% 或连续失败 ≥ 5 次告警，排查目标控制器在线态或权限漂移 |
| Cron 停机 Misfire 跳过 | `component="automation-cron"` + `msg="automation.cron.misfire_skipped"` | 任意非计划维护期间出现即 `warn` 告警，排查副本存活或 Event Loop 阻塞 |
| Webhook 鉴权暴增（探测/密钥泄露） | `component="automation-webhook"` + `statusCode=401` | 单触发器 1 分钟 `401` ≥ 30 次告警，提示排查外部配置或遭受扫描 |
| Webhook 限流触发与降级 | `component="automation-webhook"` + `statusCode=429`；Redis 降级 `warn` 日志 | 持续 `429` 检查外部告警风暴；出现 Redis 降级 `warn` 检查 Redis 连接健康 |
| 密钥解密失败 | `component="automation-webhook"` + `err` 解密异常 | 任意出现立即高优告警，核查多副本 `CREDENTIAL_ENCRYPTION_KEY` 是否一致 |
| 失败通知入队异常 | `component="notification-outbox"` + `eventType="automation.run.failed"` + `level="error"` | 检查 MongoDB/Redis Stream 健康 |

---

## 8. 代码事实核对与计划期裁决

以下为实现方案编制前逐文件核查仓库真实代码所得事实及计划期裁决，实施阶段严格按此执行：

| 编号 | 核查对象 / 上游待确认事项 | 仓库代码事实 | 计划期裁决 |
|---|---|---|---|
| **D1** | 评审待确认 #1：`monitoring-alert` 跨平台去重键退化边界 | 预设 `alert:{{payload.alerts[0].fingerprint}}{{payload.ruleId}}{{payload.data.issue.id}}` 对其他不含这三字段的平台会渲染为常量 `"alert:"` | **`dedupeKeyExpr` 含占位符时记录是否至少有一个占位符解析出非空白值**；若全部占位符均为空（即使有静态前缀），直接返回 `null`（跳过本次去重），根治误去重；同时表单提示按目标平台保留对应字段 |
| **D2** | 评审待确认 #2：`WORKFLOW` 目标装配 `workflowInstanceService.instantiate` 与首节点语义 | 1. `servers/agent-api/src/services/workflow/template.ts`（L138-151）`validateTemplateGraph` 强制「入度为 0 的首节点有且仅有一个且 `type === 'HUMAN'`」，`configured.ts` 与 `instance.ts#instantiate`（L271）均无条件校验，领域模型核心不变量 #8/#9 已锁定；<br/>2. `issues-event-handler.ts#mapConfiguredNodes`（L729-744）当前未透传 AI 节点的 4 个会话行为字段（`reworkSessionBehavior`、`reworkCompactOriginalContext`、`resumeSessionBehavior`、`resumeCompactOriginalContext`） | `workflow-dispatcher.ts` 读取 `ConfiguredWorkflow` 快照并复用 `mapConfiguredNodes`（**同时补齐透传上述 4 个 AI 会话行为字段**）传入 `controllerId`/`nodes`/`creationOrigin: 'AUTOMATION'`；`autoCompleteFirstHumanNode=true` 仅在存在唯一入口 `HUMAN` 节点时调用 `completeHumanNode`，无单一入口 `HUMAN` 节点的优雅降级（记 `automation.workflow.auto_complete_skipped`）定位为**防御性保护**，在 L2 `workflow-dispatcher.test.ts` 中通过 mock 验证，**不在 L3 真实服务栈构造违背 `validateTemplateGraph` 不变量的非法工作流**；L3 `API-AUTO-22` 覆盖 `autoCompleteFirstHumanNode=false`（首 `HUMAN` 节点保持 `READY` 待人工确认） |
| **D3** | 评审待确认 #3：全局工作区只读角色调用 `testAutomationTrigger(dryRun=true)` | PRD §3.2/§3.5 与技术提案 §3.5 已统一按全写 Mutation 拦截 | 保持现行一致保守口径：`testAutomationTrigger` 首行 `assertWorkspaceWritable`，`global + developer` 无论 `dryRun` 取值一律返回 `WORKSPACE_READ_ONLY`（`global workspace is read-only`） |
| **D4** | 评审待确认 #4：PRD 版本号流转 | `docs/product/draft/20261225-cron-webhook-automation.md` 当前为 v1.0 | 保持现状不修改上游已审 PRD 文件；后续目录流转（`draft/` → `reviewed/` → `shipping/`）由发布/人工确认流程统一操作 |
| **D5** | GraphQL `scalar JSON` 声明冲突风险 | `contracts/agent-session.graphql:1` 与 `servers/agent-api/src/graphql/schemas/session.ts:2` 已全局声明 `scalar JSON`；`contracts/cloud-host.graphql` 直接使用 `JSON` 不重复声明 | `contracts/automation.graphql` 与 `servers/agent-api/src/graphql/schemas/automation.ts` **不重复声明 `scalar JSON`**，直接引用全局已声明标量，避免 schema 合并冲突 |
| **D6** | `REDACT_PATHS` 单源覆盖与 `fast-redact` 语法核对 | `packages/observability/src/logger.ts` 当前未包含 `webhookSecret` 及入站签名/令牌头；pino 底层 `fast-redact` **不支持裸连字符点分路径**（含 `-` 键名会直接抛 `Invalid path` 导致启动崩溃）；且 `packages/observability/` 无本地 Vitest 入口，既有脱敏单测位于 `servers/cloud-controller/src/observability/logger.test.ts` | 先改 `contracts/observability.md` §6.1，再改单源 `packages/observability/src/logger.ts`：普通标识符用 `webhookSecret`、`*.webhookSecret`，全部含连字符 HTTP Header 一律采用 `fast-redact` 方括号引号语法（`["x-zag-signature-256"]`、`headers["x-zag-signature-256"]`、`req.headers["x-zag-signature-256"]` 等），执行 `node scripts/sync-observability.mjs` 同步 5 份副本，并在 `servers/cloud-controller/src/observability/logger.test.ts` 与 `tests/api/src/observability/vendor-consistency.test.ts` 回归验证 |
| **D7** | `webhook-adapter.ts#buildWebhookPayload` 字段白名单截断 | `servers/agent-api/src/services/notification/webhook-adapter.ts:47-52` 硬编码只输出 `sessionId`/`todoId`/`interactionId`/`reviewId` | 保留上述 4 个既有固定键（兼容存量单测精确断言），当 `event.data.automationTriggerId` 或 `event.data.automationRunId` 非空时追加输出到 `data` |
| **D8** | 工作区删除保护清单 | `servers/agent-api/src/services/workspace-service.ts#hasResources` 检查 11 个工作区集合 | 补充 `AutomationTrigger.countDocuments({ workspaceId: objectId, deletedAt: null })`，阻止误删仍持有活跃触发器的普通工作区 |
| **D9** | Cron 解析库选型 | `servers/agent-api/package.json` 无 `cron-parser` 依赖；`services/notification/quiet-hours.ts` 已有 `isValidTimeZone`/`localDateTimeParts`/`zonedWallTimeToUtc` | 自研零外部依赖 5 段纯 TS Cron 解析与推演器 `cron-schedule.ts`，精确控制 5 段严格文法、DST 跳变语义与带时区偏移 ISO 8601 输出 |
| **D10** | `Session` 预设标题与首条消息自动命名冲突 | `servers/agent-api/src/services/session.ts:626` `create` 仅 `handoff` 支持标题；第 2446 行 `addMessage` 在首条 input 消息时无条件覆写 `title` | `create` 新增可选 `title?: string`（trim + 截断 ≤ 200）；`addMessage` 改为仅当 `title` 为空或 `'New Session'` 时才执行首条消息自动标题覆盖（原子条件更新） |
| **D11** | `App.tsx` 路由匹配顺序 | `apps/agent-web/src/App.tsx:48-49` 现有 `workflows` 与 `workflows/:id` | `workflows/automations` 静态路由优先语义明确，显式写在 `workflows/:id` 之前，确保不会落入 `WorkflowInstancePage` |
| **D12** | 迁移编号与存量通知测试基线 | `servers/agent-api/src/index.ts` 最新迁移为 `051-workflow-concurrency-indexes`；硬编码 9 类通知断言分布在 5 处：`schemas/notification.test.ts:82`、`preferences-service.real.test.ts:42`、`settings-service.test.ts:60`、`tests/api/src/agent-api/notification-settings.test.ts:86-96,150` 与 `tests/api/src/agent-api/workgroup-optimization.test.ts:2654` | 新迁移定名 `052-automation-indexes.ts`；上述 5 处后端与 API 存量测试以及前端通知单测夹具全部同步更新至 10 类 |

---

## 9. 验收 checklist

### 9.1 阶段验证清单

- [ ] **Phase 0（契约与观测）**：`contracts/automation.graphql`、`contracts/automation-webhook.md`、`contracts/notification.graphql`、`contracts/notification-webhook.md`、`contracts/observability.md` 均已更新；`node scripts/sync-observability.mjs --check` 通过。
- [ ] **Phase 1~3（后端与编排）**：
  - [ ] `pnpm --dir servers/agent-api run build` 与 `pnpm --dir servers/agent-api test` 100% 通过（含双写契约守卫、`no-console` 守卫、`052` 迁移单测、`preferences-service.real.test.ts` / `settings-service.test.ts` 10 类同步与全部新核心单测）；
  - [ ] `pnpm --dir servers/cloud-controller test -- src/observability/logger.test.ts`（验证 `fast-redact` 方括号引号路径无 `Invalid path` 且全量脱敏）以及 `tests/api/src/observability/vendor-consistency.test.ts` 通过；
  - [ ] `aspire start` 可正常拉起全部服务，`052-automation-indexes` 启动日志无错误。
- [ ] **Phase 4（前端）**：
  - [ ] `pnpm --dir apps/agent-web run graphql:check`、`build`、`lint` 零错误；
  - [ ] `pnpm --dir apps/agent-web run test:unit`（含 `apollo-cache.test.ts`）与 `pnpm --dir apps/agent-web run test:browser` 全绿（含 `ui-ux-standards.test.ts` 与 375px 无横向溢出断言）。
- [ ] **Phase 5（QA 集成与 E2E）**：
  - [ ] `tests/api` 全量套件通过（含 API-AUTO-01 ~ API-AUTO-32、`notification-settings.test.ts`、`workgroup-optimization.test.ts` 10 类回归与 `vendor-consistency.test.ts`）；
  - [ ] `tests/e2e` `typecheck` 通过，`automation-triggers.spec.ts` 2 条黄金路径在 `isolated` project 下通过。
- [ ] **领域模型回写核对**：确认实现代码与 `docs/knowledges/domain/**` 7 份文档无事实漂移；若实施中有微调已同 PR 回写。

### 9.2 常用命令参考

```bash
# 1. 观测同步与一致性校验
node scripts/sync-observability.mjs
node scripts/sync-observability.mjs --check

# 2. 后端编译与单测（含 cloud-controller T-OBS3 REDACT_PATHS 脱敏校验）
pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test
pnpm --dir servers/cloud-controller test -- src/observability/logger.test.ts

# 3. 前端契约生成、静态检查、构建与单元/浏览器测试
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser

# 4. Aspire 编排与 L3 / L4 串行验证（严禁并行跑在同一套服务上）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e run test:isolated -- automation-triggers.spec.ts
```

---

## 10. 相关文档

- 产品方案（PRD）：[[../../product/draft/20261225-cron-webhook-automation.md]]
- 技术提案：[[../proposals/20261225-feat-cron-webhook-automation.md]]
- 配套 API 集成测试 Spec：[[20261225-feat-cron-webhook-automation-api-spec.md]]
- 开发与测试规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../frontend-testing-architecture.md]]、[[../ui-ux-standards.md]]
- 领域模型知识库：[[../../knowledges/domain/60-工作流/00-上下文概览.md]]、[[../../knowledges/domain/60-工作流/01-聚合与实体.md]]、[[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]]、[[../../knowledges/domain/02-上下文地图.md]]
