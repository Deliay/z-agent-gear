---
description: 定时自动化（Cron）与通用 Webhook 入站触发器技术提案（Issue #890 / 父方案 #888 P0-2）：AutomationTrigger / AutomationRun 聚合与 GraphQL/Webhook 契约、多副本安全 MongoDB 原子抢占 Cron 调度器、挂载于 express.json() 之前的原始字节多格式验签入站路由、Redis 滑动窗口限流与幂等冷却防抖、基于 fragment-template 的零代码安全模板渲染与外部预设、四类目标（Workflow 接入 #882 并发排队 / Session / Workgroup / Bot 联动 #889）统一派发、后台 ALS 脱离与实时权限复核、NotificationOutbox 失败通知闭环与前端管理视图设计
type: Permanent
---

# 定时自动化（Cron）与通用 Webhook 入站触发器 - 技术提案

**功能名称**: 定时自动化（Cron）与通用 Webhook 入站触发器
**关联 PRD**: [[../../product/draft/20261225-cron-webhook-automation.md]]
**关联 Issue**: [Deliay/z-agent-gear#890](https://github.com/Deliay/z-agent-gear/issues/890)（父方案 #888 Phase 1 / P0-2；参考调研 #867 §4.1）
**技术提案版本**: v1.0
**创建日期**: 2026-12-25
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261225-cron-webhook-automation`
**领域模型影响**: 更新 `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`、`docs/knowledges/domain/D0-渠道集成/01-聚合与实体.md`、`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`（随本方案同一分支、同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

---

## 1. 概述

### 1.1 背景

当前平台已有四项成熟或并行演进的底层能力，但缺乏统一的外部事件与定时驱动入口：

- **仅支持 GitHub Issue 标签自动化**：`60-工作流` 现有 `CloudHostIssuesLinkage` / `IssueWorkflowTrigger` 强绑定 GitHub Issues，缺乏周期性 Cron 调度能力，也无法低成本承接 GitLab、Linear、Jira、Grafana / Alertmanager / Sentry 等外部研发与监控事件。
- **并发与隔离底座已就绪**：#882 已落地控制器维度并发槽位与持久化 FIFO 排队调度（`WorkflowInstance.queue*` / `WorkflowConcurrencyScheduler`）；`creationOrigin = 'AUTOMATION'` 已明确采用普通共享模式（`SHARED`，不建 `ResourceScope`）。
- **可复用安全底座已存在**：
  - `servers/agent-api/src/routes/github-webhook.ts` 与 `event-callback.ts` 已建立在全局 `express.json()` 之前读取原始字节做 HMAC-SHA256 常量时间验签的范式；
  - `services/crypto.ts` 已封装基于 `CREDENTIAL_ENCRYPTION_KEY` 的 AES-256-GCM 加密能力；
  - `contracts/fragment-template.md` 与 `services/fragment-render.ts` 已提供零 `eval`、有界长度的无代码片段渲染引擎；
  - `D0-渠道集成` 已提供 `NotificationEventPublisher.enqueue()` 异步可靠通知出站底座；
  - `services/control-plane-mcp/tools.ts` 已验证跨服务派发 `WORKFLOW` / `SESSION` / `WORKGROUP` 的标准服务调用与工作区上下文还原模式。
- **并行需求衔接**：#889（常驻 Bot，`feature/20261224-workspace-project-bot`）正并行演进 `Bot` 与 `openBotSession`，本方案需要通过清晰解耦的派发端口支持唤醒指定 Bot，避免强耦合或合并阻塞。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 一等公民自动化聚合与契约 | 新增 `contracts/automation.graphql` 与 `contracts/automation-webhook.md`，持久化 `AutomationTrigger`（`automationtriggers`）与 `AutomationRun`（`automationruns`）；挂载 `applyWorkspaceScope`（独占型工作区隔离）并由服务层显式写入与过滤 `tenantId` |
| G2 | 多副本安全 Cron 调度器 | 严格校验标准 5 段 Cron 与合法 IANA 时区，最小周期强制 ≥ 5 分钟；每 30s 扫描到期触发器并以 MongoDB 原子 `findOneAndUpdate` 抢占推进 `nextRunAt`（仅 2 分钟宽限窗口内执行，超时仅推进不补发），多副本下同一计划点仅执行一次 |
| G3 | 安全通用 Webhook 入站通道 | 挂载于全局 `express.json()` 之前的 `POST /api/webhooks/inbound/:triggerId`，支持 256 KiB 请求体上限、`HMAC_SHA256`（可配 Header 与 3 种签名格式）与 `BEARER_TOKEN`（含 `X-Gitlab-Token` 等自定义令牌头）、防枚举统一 `401`、Redis 滑动窗口限流（默认 30 次/分钟/触发器）、幂等窗口去重与冷却防抖 |
| G4 | 密钥全生命周期安全 | Webhook Secret 服务端高熵随机生成并以 `CREDENTIAL_ENCRYPTION_KEY` AES-256-GCM 密文落库；仅创建与轮换响应返回一次明文，查询接口、历史记录、通知与日志永不回读/打印明文 |
| G5 | 安全无代码模板引擎与预设 | 复用 `fragment-template`（`Plain` + `Parameter` + `Generic`/`Json`/`Uri`）结合白名单 JSON 点路径提取渲染任务文本，拦截原型链属性、零 `eval`、渲染结果硬上限 32,000 字符截断；预置 GitLab / Linear / Jira / 监控告警四类配置模板 |
| G6 | 四类目标统一派发与权限闭环 | 统一支持 `WORKFLOW`（沿用 `creationOrigin = 'AUTOMATION'`，接入 #882 控制器并发排队）、`SESSION`、`WORKGROUP`、`BOT`（通过端口联动 #889）；后台脱离 ALS 还原工作区上下文并复核创建者实时写权限；全局工作区 `developer` 只读角色全量写操作零副作用拒绝 |
| G7 | 测试预览、审计历史与失败通知 | 支持 `testAutomationTrigger`（干跑渲染预览 + 真实试跑）、分页执行历史与资源直达链接；执行失败/控制器离线记录 `AutomationRun(FAILED)` 并经 `NotificationEventPublisher.enqueue()` 推送 `automation.run.failed`（`AUTOMATION_FAILED`）脱敏提醒 |

### 1.3 范围

**在范围**

- 新增契约 `contracts/automation.graphql`、`contracts/automation-webhook.md`，增量扩展 `contracts/notification.graphql` 与 `contracts/notification-webhook.md`（新增 `AUTOMATION_FAILED` 类别与 `automation.run.failed` 事件）。
- `servers/agent-api`：新增 `AutomationTrigger` / `AutomationRun` 模型与索引迁移、Cron 解析与校验器、多副本安全 Cron 调度器、Webhook 入站原始字节路由、Redis 限流/去重/冷却组件、基于 `fragment-template` 的安全路径模板编译器、四类目标派发器（含 #889 Bot 派发端口）、GraphQL Schema/Resolver、失败通知入站集成。
- `apps/agent-web`：工作流/自动化导航下新增「自动化触发器」管理页、创建/编辑表单（含实时 Cron 未来 5 次预览与外部系统预设）、Webhook 一次性密钥展示/轮换弹窗、手动测试与样例报文渲染预览弹窗、执行历史与资源直达跳转，以及通知设置页新增 `AUTOMATION_FAILED` 偏好开关。
- 领域模型同步：`docs/knowledges/domain/**` 相关上下文文档、术语表、索引与上下文地图。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（由下游「实现方案」节点负责）。
- GitLab / Linear / Jira / 监控系统的原生 OAuth 绑定、双向状态同步或自动回评。
- 6 段秒级 Cron、Quartz 方言、任务依赖 DAG 串联或触发器链式编排。
- 在自动化模板中支持 `Valut` 密钥片段直接展开到提示词（防止外部入站报文经提示词注入窃取工作区密钥）。
- 修改 #882 并发调度算法、#889 常驻 Bot 核心架构、或控制器 Socket.IO / ACP 协议。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph External["外部系统"]
        EXT["GitLab / Linear / Jira /<br/>Grafana / Sentry / 自建 CI"]
    end

    subgraph Web["apps/agent-web (React 19 + Apollo v4)"]
        UI["自动化触发器管理页<br/>· Cron 编辑器 & 5次预览<br/>· Webhook 预设 & 密钥弹窗<br/>· 测试预览 & 执行历史"]
    end

    subgraph AgentAPI["servers/agent-api (多副本 Express v5 + GraphQL-Yoga)"]
        GQL["GraphQL Resolver<br/>(auth + workspace-scope + readOnly 门禁)"]
        INBOUND["REST 入站路由 (express.raw 256KiB)<br/>POST /api/webhooks/inbound/:triggerId<br/>挂于 express.json() 之前"]
        CRON["Cron 定时调度器 (30s tick)<br/>MongoDB 原子 CAS 抢占"]
        SVC["AutomationService<br/>CRUD / 密钥加密轮换 / 试运行"]
        TPL["AutomationTemplateEngine<br/>白名单点路径 + fragment-render"]
        EXEC["AutomationExecutor<br/>ALS 脱离 + 系统工作区还原 + 权限复核"]
        DISP["四类目标派发器<br/>Workflow / Session / Workgroup / Bot 端口"]
    end

    subgraph Infra["存储与协调"]
        MONGO[("MongoDB<br/>automationtriggers<br/>automationruns")]
        REDIS[("Redis<br/>滑动窗口限流 / 幂等去重 / 冷却")]
    end

    subgraph Downstream["平台下游域"]
        WF["60-工作流引擎 & #882 并发队列"]
        SE["50-会话与队列服务"]
        WG["C0-工作群组服务"]
        BOT["F0-常驻 Bot (#889 端口)"]
        NOTIF["D0-渠道集成<br/>NotificationEventPublisher"]
    end

    UI -->|GraphQL| GQL
    GQL --> SVC
    SVC --> MONGO
    SVC --> TPL
    SVC --> EXEC

    EXT -->|HTTPS POST raw bytes| INBOUND
    INBOUND -->|验签 & 查配置| MONGO
    INBOUND -->|限流 / 去重 / 冷却| REDIS
    INBOUND --> TPL
    INBOUND --> EXEC

    CRON -->|findOneAndUpdate 抢占| MONGO
    CRON --> TPL
    CRON --> EXEC

    EXEC --> DISP
    EXEC -->|落库执行审计| MONGO
    EXEC -->|失败/离线旁路提醒| NOTIF

    DISP --> WF
    DISP --> SE
    DISP --> WG
    DISP -.->|接口解耦| BOT
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 后端运行时 | Node.js 24+ / TypeScript (strict, ESM) / Express v5 / GraphQL-Yoga | 复用 `servers/agent-api` 现有栈 |
| Cron 解析与时区计算 | 严格 5 段 Cron 解析库（如 `cron-parser` v5）或自研轻量纯 TS 5 段解析器 + `Intl.DateTimeFormat` / 既有 `zonedWallTimeToUtc` | 仅接受标准 5 段，禁用秒段与非标扩展；时区合法性复用 `services/notification/quiet-hours.ts#isValidTimeZone` |
| 数据持久化 | Mongoose (MongoDB) | 新增 `automationtriggers`、`automationruns`（30 天 TTL）；对齐 `customtools`/`valutentries` 无 `userId` 工作区集合口径：挂载 `applyWorkspaceScope`（独占型）+ 服务层显式 `tenantId` 写入与过滤 |
| 限流与防抖缓存 | Redis (`ioredis`) | 原子 Lua 滑动窗口限流、`SET NX EX` 幂等去重与冷却防抖 |
| 密钥加解密与验签 | Node `node:crypto` + 既有 `services/crypto.ts` | AES-256-GCM（`CREDENTIAL_ENCRYPTION_KEY`）加密落库；`createHmac('sha256')` + `timingSafeEqual` 常量时间验签 |
| 模板渲染 | 复用 `services/fragment-render.ts`（`contracts/fragment-template.md`） | 零 `eval`；编译 `{{path}}` / `{{json:path}}` / `{{uri:path}}` 为 `Fragment[]` |
| 失败通知 | 复用 `services/notification/event-publisher.ts` | 经 `NotificationOutbox` + Redis Stream 可靠异步投递 |
| 前端 | React 19 / TypeScript / Tailwind v4 / Apollo Client v4 / React Router v7 / lucide-react | 遵循 `ui-ux-standards.md` 与四层测试防线（GraphQL Codegen L1 + Vitest Unit/Browser L2） |
| 可观测性 | pino 结构化日志 + OTel（`packages/observability`） | 遵守 `contracts/observability.md` 字段字典与 `REDACT_PATHS` 脱敏 |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph Ingress["入口层"]
        R1[GraphQL Resolver]
        R2[Webhook Inbound Router]
        R3[Cron Scheduler]
    end

    subgraph Core["自动化核心域"]
        S1[AutomationTriggerService]
        S2[CronScheduleEvaluator]
        S3[WebhookAuthGuard]
        S4[WebhookTrafficGuard]
        S5[AutomationTemplateEngine]
        S6[AutomationExecutor]
    end

    subgraph Adapters["目标派发适配层"]
        A1[WorkflowTargetDispatcher]
        A2[SessionTargetDispatcher]
        A3[WorkgroupTargetDispatcher]
        A4[BotTargetDispatcher Port]
    end

    R1 --> S1
    R1 --> S2
    R1 --> S5
    R1 --> S6
    R2 --> S3
    R2 --> S4
    R2 --> S5
    R2 --> S6
    R3 --> S2
    R3 --> S5
    R3 --> S6
    S1 --> S2
    S6 --> A1 & A2 & A3 & A4
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `CronScheduleEvaluator` | 5 段 Cron 解析、IANA 时区校验、最小周期 ≥ 5 分钟校验、计算未来 N 次运行时间（供后端调度与前端预览共用） | 检查连续 50 个相邻触发点间隔均 ≥ 300s；DST 边界确定性收敛；不回溯已错过历史时刻 |
| `AutomationTriggerService` | 触发器 CRUD、目标配置校验、Webhook 密钥生成/加密/轮换、外部预设清单查询、`AutomationRun` 分页查询 | 全部写路径先 `assertWorkspaceWritable`；Webhook 密钥 AES-256-GCM 加密，仅创建/轮换返回一次明文 |
| `WebhookAuthGuard` | 原始字节 `HMAC_SHA256`（3 种格式 + 自定义 Header）与 `BEARER_TOKEN`（含自定义令牌 Header）常量时间校验 | 挂于 `express.json()` 之前；不存在/已删/类型不符/密钥缺失/签名不符统一 `401` 防枚举 |
| `WebhookTrafficGuard` | 单触发器 Redis 滑动窗口限流（默认 30/min）、幂等去重窗口（`dedupeKeyExpr`）、冷却期（`cooldownSec`） | 限流使用单条原子 Lua 脚本；去重键先 SHA-256 归一化防超长键；限流拒绝对 DB 写放大做保护 |
| `AutomationTemplateEngine` | 安全点路径提取（`payload.*` / `headers.*` / `trigger.*` / `meta.*`）、模板编译为 `Fragment[]`、委托 `renderFragments` 渲染与截断 | 禁止 `eval`；显式拦截 `__proto__`/`constructor`/`prototype`；最大路径深度 12；输出硬截断 32,000 字符；禁用 `Valut` 片段 |
| `AutomationExecutor` | 统一执行管线：脱离 ALS → 还原系统工作区上下文 → 复核创建者实时写权限 → 冷却/去重判定 → 派发目标 → 写 `AutomationRun` → 失败通知 | 失败不抛异常阻断调度循环；`NotificationEventPublisher.enqueue` 旁路异常吞掉记日志 |
| 目标派发适配层（4 个 Dispatcher） | 封装 `WORKFLOW` / `SESSION` / `WORKGROUP` / `BOT` 校验与触发，归一化 `createdResourceType` / `createdResourceId` 与错误码 | `WORKFLOW` 固定 `creationOrigin: 'AUTOMATION'` 并可选自动完成首 HUMAN 节点接入 #882 排队；`BOT` 通过可注入端口对接 #889 |
| `AutomationCronScheduler` | 周期 30s 扫描到期 `CRON` 触发器，单条 MongoDB `findOneAndUpdate` 原子抢占推进 `nextRunAt` 后异步执行 | 多副本安全防重入；受控并发度（批大小与并发上限）；进程退出优雅停止定时器（`unref`） |
| 前端自动化模块（`agent-web`） | 触发器列表、表单（Cron 预览/Webhook 预设）、一次性密钥弹窗、测试预览弹窗、执行历史与资源跳转、通知偏好扩展 | 复用 `SegmentedControl` / `EmptyState` / `status-matrix`；只读角色禁用写操作；严格遵守字号与溢出规范 |

---

## 3. API 契约设计

### 3.1 新增 `contracts/automation.graphql`

```graphql
# 定时自动化（Cron）与通用 Webhook 入站触发器 GraphQL 契约（Issue #890）
# 唯一契约事实源；后端手写 schema 与前端 GraphQL Codegen 均以此文件为准。

scalar JSON

enum AutomationTriggerKind {
  CRON
  WEBHOOK
}

enum AutomationTargetKind {
  WORKFLOW
  SESSION
  WORKGROUP
  BOT
}

enum AutomationWebhookAuthMode {
  HMAC_SHA256
  BEARER_TOKEN
}

enum AutomationSignatureFormat {
  # sha256=<hex>（默认；兼容 GitHub / Agent Gear）
  SHA256_HEX_PREFIXED
  # <hex>（兼容 Linear / Jira / Sentry / Grafana）
  HEX
  # <base64>（兼容部分 HMAC Webhook 服务）
  BASE64
}

enum AutomationRunStatus {
  SUCCEEDED
  FAILED
  SKIPPED_DEDUPE
  SKIPPED_COOLDOWN
  SKIPPED_DISABLED
  SKIPPED_RATE_LIMITED
}

enum AutomationRunSource {
  CRON
  WEBHOOK
  MANUAL_TEST
}

enum AutomationCreatedResourceType {
  WORKFLOW_INSTANCE
  SESSION
  WORKGROUP
  BOT_SESSION
}

enum AutomationBotSessionStrategy {
  ALWAYS_NEW
  REUSE_LATEST
}

enum AutomationWorkgroupDelivery {
  QUEUE
  INTERRUPT
}

# ===== 目标配置读模型与输入 =====

type AutomationWorkflowTargetConfig {
  configuredWorkflowId: ID!
  workingDirectoryId: ID!
  # 只读派生展示名（目标被删时为 null）
  configuredWorkflowName: String
  workingDirectoryName: String
  instanceNameTemplate: String
  createWorkflowWorktree: Boolean!
  # 默认 true：自动以渲染后任务文本完成首 HUMAN 节点，推动 AI 节点执行并纳入 #882 并发排队
  autoCompleteFirstHumanNode: Boolean!
}

type AutomationSessionTargetConfig {
  controllerId: ID!
  workingDirectoryId: ID!
  controllerName: String
  workingDirectoryName: String
  acpServerType: String!
  modelId: String
  modeId: String
  titleTemplate: String
  initNewWorktree: Boolean!
  systemPrompt: String
}

type AutomationWorkgroupTargetConfig {
  workgroupId: ID!
  workgroupName: String
  subjectTemplate: String
  # 缺省由工作组按既定规则默认发给编排者 @orchestrator
  receiverSlugs: [String!]
  delivery: AutomationWorkgroupDelivery!
}

type AutomationBotTargetConfig {
  botId: ID!
  botName: String
  sessionStrategy: AutomationBotSessionStrategy!
}

type AutomationTargetConfig {
  workflow: AutomationWorkflowTargetConfig
  session: AutomationSessionTargetConfig
  workgroup: AutomationWorkgroupTargetConfig
  bot: AutomationBotTargetConfig
}

# ===== 核心实体 =====

type AutomationTrigger {
  id: ID!
  workspaceId: ID!
  name: String!
  description: String
  kind: AutomationTriggerKind!
  enabled: Boolean!
  targetKind: AutomationTargetKind!
  targetConfig: AutomationTargetConfig!

  # CRON 专属字段（WEBHOOK 时为 null）
  cronExpr: String
  timezone: String

  # WEBHOOK 专属字段（CRON 时为 null）
  authMode: AutomationWebhookAuthMode
  signatureHeader: String
  signatureFormat: AutomationSignatureFormat
  # 服务端拼接的完整入站端点 URL（基于 PUBLIC_BASE_URL，前端禁止自行拼接）
  webhookUrl: String
  # 密钥仅创建/轮换时返回一次明文，永不回读
  webhookSecretSet: Boolean!
  # 密钥前/后脱敏指纹（如最后 4 位或 null，便于核对是否已轮换；不含明文）
  webhookSecretHint: String
  rateLimitPerMinute: Int

  # 通用模板与防抖字段
  payloadTemplate: String
  dedupeKeyExpr: String
  dedupeWindowSec: Int!
  cooldownSec: Int!

  # 运行态摘要
  lastTriggeredAt: String
  lastRunStatus: AutomationRunStatus
  nextRunAt: String
  createdByUserId: ID!
  createdAt: String!
  updatedAt: String!
}

type AutomationRun {
  id: ID!
  triggerId: ID!
  workspaceId: ID!
  source: AutomationRunSource!
  status: AutomationRunStatus!
  # 脱敏来源摘要（例如 Cron 计划时刻、Webhook 事件头/摘要，不含密钥与原始全量载荷）
  sourceSummary: String!
  dedupeKey: String
  createdResourceType: AutomationCreatedResourceType
  createdResourceId: ID
  # 脱敏错误分类码与可读中文消息（成功/跳过时为 null）
  errorCode: String
  error: String
  durationMs: Int
  createdAt: String!
}

type AutomationRunConnection {
  items: [AutomationRun!]!
  nextCursor: String
  hasNextPage: Boolean!
}

type AutomationWebhookPreset {
  key: String!
  label: String!
  description: String!
  authMode: AutomationWebhookAuthMode!
  signatureHeader: String!
  signatureFormat: AutomationSignatureFormat
  dedupeKeyExpr: String
  dedupeWindowSec: Int!
  cooldownSec: Int!
  payloadTemplate: String!
  samplePayloadJson: String!
}

type CronSchedulePreview {
  valid: Boolean!
  error: String
  # 合法时返回目标时区下未来 count（默认 5）次带时区偏移的 ISO 8601 字符串（如 "2026-12-26T09:00:00+08:00" 或 UTC "Z"），前端按需本地化展示
  nextRuns: [String!]!
  minIntervalSeconds: Int
}

# ===== 变更载荷（密钥仅此处一次性返回） =====

type CreateAutomationTriggerPayload {
  trigger: AutomationTrigger!
  # 仅 kind=WEBHOOK 时返回一次性明文密钥；CRON 时为 null
  webhookSecret: String
}

type RotateAutomationWebhookSecretPayload {
  trigger: AutomationTrigger!
  # 轮换后的新明文密钥（仅返回一次，旧密钥立即失效）
  webhookSecret: String!
}

type TestAutomationTriggerPayload {
  # dryRun=true 时仅返回渲染预览，不产生真实资源与 AutomationRun
  dryRun: Boolean!
  renderedPrompt: String!
  truncated: Boolean!
  extractedDedupeKey: String
  # dryRun=false 时返回本次测试执行记录
  run: AutomationRun
}

# ===== 输入类型 =====

input AutomationWorkflowTargetConfigInput {
  configuredWorkflowId: ID!
  workingDirectoryId: ID!
  instanceNameTemplate: String
  createWorkflowWorktree: Boolean = false
  autoCompleteFirstHumanNode: Boolean = true
}

input AutomationSessionTargetConfigInput {
  controllerId: ID!
  workingDirectoryId: ID!
  acpServerType: String!
  modelId: String
  modeId: String
  titleTemplate: String
  initNewWorktree: Boolean = false
  systemPrompt: String
}

input AutomationWorkgroupTargetConfigInput {
  workgroupId: ID!
  subjectTemplate: String
  receiverSlugs: [String!]
  delivery: AutomationWorkgroupDelivery = QUEUE
}

input AutomationBotTargetConfigInput {
  botId: ID!
  sessionStrategy: AutomationBotSessionStrategy = ALWAYS_NEW
}

input AutomationTargetConfigInput {
  workflow: AutomationWorkflowTargetConfigInput
  session: AutomationSessionTargetConfigInput
  workgroup: AutomationWorkgroupTargetConfigInput
  bot: AutomationBotTargetConfigInput
}

input CreateAutomationTriggerInput {
  name: String!
  description: String
  kind: AutomationTriggerKind!
  enabled: Boolean = true
  targetKind: AutomationTargetKind!
  targetConfig: AutomationTargetConfigInput!

  # kind=CRON 必填
  cronExpr: String
  timezone: String

  # kind=WEBHOOK 可选：
  # - authMode=HMAC_SHA256（缺省）：signatureHeader 缺省 X-ZAG-Signature-256，signatureFormat 缺省 SHA256_HEX_PREFIXED
  # - authMode=BEARER_TOKEN：signatureHeader 缺省 Authorization，signatureFormat 忽略并置 null
  # - rateLimitPerMinute 缺省 30（1..300）
  authMode: AutomationWebhookAuthMode
  signatureHeader: String
  signatureFormat: AutomationSignatureFormat
  rateLimitPerMinute: Int

  # 通用模板与防抖（dedupeKeyExpr / dedupeWindowSec 仅 WEBHOOK 生效，CRON 写入时忽略并归一为 null / 0）
  payloadTemplate: String
  dedupeKeyExpr: String
  dedupeWindowSec: Int = 300
  cooldownSec: Int = 0
}

input UpdateAutomationTriggerInput {
  name: String
  description: String
  enabled: Boolean
  targetKind: AutomationTargetKind
  targetConfig: AutomationTargetConfigInput

  cronExpr: String
  timezone: String

  # 切换 authMode 且未显式传 signatureHeader / signatureFormat 时的自动归一规则：
  # - HMAC_SHA256 -> BEARER_TOKEN：若原 signatureHeader 为默认 X-ZAG-Signature-256 则自动切为 Authorization；signatureFormat 恒置 null
  # - BEARER_TOKEN -> HMAC_SHA256：若原 signatureHeader 为默认 Authorization 则自动切为 X-ZAG-Signature-256；signatureFormat 缺省置 SHA256_HEX_PREFIXED
  authMode: AutomationWebhookAuthMode
  signatureHeader: String
  signatureFormat: AutomationSignatureFormat
  rateLimitPerMinute: Int

  payloadTemplate: String
  dedupeKeyExpr: String
  dedupeWindowSec: Int
  cooldownSec: Int
}

input TestAutomationTriggerInput {
  # Webhook 测试样例 JSON（字符串形式，便于保留原始格式并校验 JSON 合法性）；Cron 可省略
  samplePayloadJson: String
  # 可选样例请求头（键自动转小写）
  sampleHeaders: JSON
  # true = 仅预览渲染结果与去重键，不实际触发；false = 真实执行一次测试触发
  dryRun: Boolean = true
}

# ===== 查询与变更 =====

extend type Query {
  "当前工作区自动化触发器列表（可按类型与启用态筛选）"
  automationTriggers(
    kind: AutomationTriggerKind
    enabled: Boolean
  ): [AutomationTrigger!]!

  "单条自动化触发器详情（仅当前工作区可见）"
  automationTrigger(id: ID!): AutomationTrigger

  "触发器执行历史（按 createdAt,_id 倒序稳定游标分页；first 缺省 20，最大 100）"
  automationRuns(
    triggerId: ID!
    first: Int = 20
    after: String
  ): AutomationRunConnection!

  "内置外部系统 Webhook 模板预设列表（GitLab / Linear / Jira / 监控告警）"
  automationWebhookPresets: [AutomationWebhookPreset!]!

  "实时校验 5 段 Cron 与 IANA 时区，并预览未来 count（1~10，默认 5）次运行时间"
  previewCronSchedule(
    cronExpr: String!
    timezone: String!
    count: Int = 5
  ): CronSchedulePreview!
}

extend type Mutation {
  "创建自动化触发器（工作区可写；WEBHOOK 类型一次性返回明文密钥）"
  createAutomationTrigger(input: CreateAutomationTriggerInput!): CreateAutomationTriggerPayload!

  "更新自动化触发器（工作区可写；kind 不可更改）"
  updateAutomationTrigger(id: ID!, input: UpdateAutomationTriggerInput!): AutomationTrigger!

  "软删除自动化触发器（工作区可写；立即停止调度与 Webhook 接收）"
  deleteAutomationTrigger(id: ID!): Boolean!

  "轮换 Webhook 触发器密钥（仅 kind=WEBHOOK；旧密钥即刻失效，新密钥仅返回一次）"
  rotateAutomationWebhookSecret(id: ID!): RotateAutomationWebhookSecretPayload!

  "测试自动化触发器：支持 dryRun 模板渲染预览或真实执行一次测试触发（工作区可写）"
  testAutomationTrigger(id: ID!, input: TestAutomationTriggerInput): TestAutomationTriggerPayload!
}
```

> **类型与命名对齐说明**：
> - `AutomationTrigger` 的核心字段严格涵盖 Issue #890 所列 `id, workspaceId, name, kind, enabled, targetKind, targetConfig, cronExpr, timezone, authMode, signatureHeader, payloadTemplate, dedupeKeyExpr, dedupeWindowSec, cooldownSec, lastTriggeredAt, nextRunAt, createdAt, updatedAt`，并补充 `signatureFormat`、`webhookUrl`、`webhookSecretSet`、`webhookSecretHint`、`rateLimitPerMinute`、`lastRunStatus`、`createdByUserId` 以满足完整前后端闭环。
> - `AutomationTrigger.webhookUrl` 由服务端基于 `PUBLIC_BASE_URL` 统一拼装返回，遵循 `apps/agent-web/AGENTS.md`「地址唯一来源为服务端返回，禁止前端自行拼接」约束。
> - `AutomationTrigger.targetConfig` 采用强类型四分支包装对象（`workflow` / `session` / `workgroup` / `bot`），避免无类型 `JSON` 逃逸导致 L1 GraphQL Codegen 失效；保存期服务端校验与 `targetKind` 一一对应，读取期对其余分支归一化为 `null`（防 Mongoose 空子文档物化）。

### 3.2 新增 `contracts/automation-webhook.md`（通用 Webhook 入站 HTTP 契约）

#### 3.2.1 端点与原始字节约束

```http
POST /api/webhooks/inbound/:triggerId
Content-Type: application/json
```

- **挂载顺序红线**：该路由必须在全局 `express.json()` **之前**挂载，使用 `express.raw({ type: () => true, limit: '256kb' })` 读取原始请求体 `Buffer`。
- **请求体大小上限**：**256 KiB**（`262,144` 字节）。超限直接返回 `413 Payload Too Large`（`{ "error": "payload_too_large" }`），不进入验签与业务逻辑。
- **JSON 解析时机**：必须在**验签通过且限流通过之后**再对原始字节 `JSON.parse`；若非合法 JSON（或空体需按空对象 `{}` 容错？明确规定：空体 `0 bytes` 允许按 `{}` 处理，非空但非法 JSON 返回 `400 { "error": "invalid_json" }` 并记录 `AutomationRun(FAILED, errorCode: "WEBHOOK_INVALID_JSON")`）。

#### 3.2.2 验签模式与兼容矩阵

| `authMode` | `signatureHeader`（缺省） | `signatureFormat`（缺省） | 计算与比对规则 | 典型兼容外部系统 |
|---|---|---|---|---|
| `HMAC_SHA256` | `X-ZAG-Signature-256`（可自定义 `^[A-Za-z0-9-]{1,64}$`） | `SHA256_HEX_PREFIXED`（默认） | `expected = "sha256=" + hmacSha256(secret, rawBody).digest("hex")`；十六进制大小写不敏感归一后常量时间比较 | Agent Gear 默认、GitHub (`X-Hub-Signature-256`) |
| `HMAC_SHA256` | 自定义（如 `Linear-Signature`、`X-Hub-Signature`） | `HEX` | `expected = hmacSha256(secret, rawBody).digest("hex")`；常量时间比较 | Linear (`Linear-Signature`)、Sentry、Grafana / 自定义 HMAC |
| `HMAC_SHA256` | 自定义 | `BASE64` | `expected = hmacSha256(secret, rawBody).digest("base64")`；常量时间比较 | 使用 Base64 HMAC 签名的外部系统（如部分 Jira/云厂商） |
| `BEARER_TOKEN` | `Authorization`（默认） | N/A（忽略） | 要求头值严格匹配 `Bearer <secret>`（忽略前后空白但区分大小写），对 `<secret>` 常量时间比较 | Alertmanager / Grafana Bearer / 自建脚本 |
| `BEARER_TOKEN` | 自定义非 `Authorization`（如 `X-Gitlab-Token`） | N/A（忽略） | 将该 Header 原值直接与 `<secret>` 进行常量时间比较 | **GitLab (`X-Gitlab-Token`)**、自定义 API Key Header |

> **防枚举红线**：以下任意情形**一律返回 `HTTP 401`** 且响应体恒为 `{"error":"unauthorized"}`（无额外 detail）：
> - `:triggerId` 不是合法 ObjectId；
> - 触发器不存在、已软删除、或 `kind !== 'WEBHOOK'`；
> - 触发器缺少有效密文密钥或解密失败；
> - 请求头缺失、格式非法、签名或令牌常量时间比较失败。

#### 3.2.3 响应状态码与响应体

| HTTP 状态码 | 场景 | 响应体 | 是否写 `AutomationRun` |
|---|---|---|---|
| `202 Accepted` | 验签通过且触发派发成功 | `{"accepted":true,"status":"SUCCEEDED","runId":"...","createdResourceType":"...","createdResourceId":"..."}` | 是（`SUCCEEDED`） |
| `202 Accepted` | 验签通过但目标派发失败（控制器离线/目标失效等） | `{"accepted":false,"status":"FAILED","runId":"...","errorCode":"..."}` | 是（`FAILED`）+ 触发失败通知 |
| `202 Accepted` | 命中幂等去重 / 冷却期 / 触发器已停用 | `{"accepted":false,"status":"SKIPPED_DEDUPE\|SKIPPED_COOLDOWN\|SKIPPED_DISABLED","runId":"..."}` | 是（对应 `SKIPPED_*`） |
| `400 Bad Request` | 验签通过但非空请求体不是合法 JSON | `{"error":"invalid_json","runId":"..."}` | 是（`FAILED`） |
| `401 Unauthorized` | 触发器不存在 / 类型不符 / 鉴权失败（统一防枚举） | `{"error":"unauthorized"}` | **否**（防未授权垃圾数据写库） |
| `413 Payload Too Large` | 请求体 > 256 KiB | `{"error":"payload_too_large"}` | **否** |
| `429 Too Many Requests` | 超过滑动窗口限流（附 `Retry-After` 秒数头） | `{"error":"rate_limited","retryAfterSec":...}` | **节流采样写入**（每触发器每 60s 窗口至多记录 1 条 `SKIPPED_RATE_LIMITED`，防攻击写放大） |

> **为什么业务派发失败返回 `202` 而非 `500`**：对齐 `routes/github-webhook.ts` 既有工程教训——向 GitLab / Linear / Jira 等外部平台返回 `5xx` 会触发指数退避重投风暴甚至导致外部平台自动禁用 Webhook；平台已在 `AutomationRun(FAILED)` 留痕并经 `NotificationEventPublisher` 推送故障通知。

### 3.3 通知契约增量（`contracts/notification.graphql` 与 `contracts/notification-webhook.md`）

- **`NotificationCategory`** 枚举由 9 值扩展为 **10 值**，新增 `AUTOMATION_FAILED`（中文名「自动化触发失败」，默认开启）。
- **`NotificationPreferencesInput.categories`** 注释更新为「必须恰好覆盖 10 类且不重复」；服务端读侧对存量 9 类文档自动补齐 `{ category: 'AUTOMATION_FAILED', enabled: true }`。
- **`services/notification/types.ts` 通知语义取值**：
  - `INTERACTION_WINDOWS_MS.AUTOMATION_FAILED = 5 * 60 * 1000`（5 分钟免打扰顺延时效窗口，与 `WORKFLOW_INTERVENTION` / `WORKGROUP_INTERVENTION` / `SESSION_FAILED` 一致）；
  - `INTERACTIVE_CATEGORIES`：**不纳入** `AUTOMATION_FAILED`（非待人工交互审批类事件，Web Push urgency 为 `normal`，与 `SESSION_FAILED` / `SESSION_DISCONNECTED` 一致）。
- **出站通知集成事件**新增 `eventType = "automation.run.failed"`（同步核对并更新 `contracts/notification-webhook.md` 遗留计数，明确对外事件共 **5 类**：`todo.created` / `session.status` / `session.review.requested` / `workgroup.idle.escalated` / `automation.run.failed`，通知类别共 **10 类**）：
  - 确定性幂等键：正常通知创建者时 `eventId = "automation-run:<runId>"`；创建者失效回退通知租户管理员时 `eventId = "automation-run:<runId>:admin:<adminUserId>"`；
  - 标题固定短语：`自动化触发失败`；
  - 脱敏摘要：`触发器「<name>」执行失败：<脱敏错误分类说明>`（≤ 200 字符，严禁包含 Webhook 原始报文、密钥、签名头、提示词全文或堆栈）；
  - 深链：`<FRONTEND_URL>/workflows/automations?triggerId=<triggerId>&runId=<runId>`；
  - `data` 扩展可选引用字段：`automationTriggerId?: string | null`、`automationRunId?: string | null`。

### 3.4 错误码总表

| 错误码 | 适用接口 | 说明 |
|---|---|---|
| `WORKSPACE_READ_ONLY`（文案 `global workspace is read-only`） | 所有写 Mutation | 全局工作区 `developer` 只读角色被拦截 |
| `AUTOMATION_TRIGGER_NOT_FOUND` | 查询/更新/删除/轮换/测试 | 触发器不存在、已软删或不在当前工作区 |
| `AUTOMATION_INVALID_CRON` | 创建/更新/预览 | 非标准 5 段 Cron 表达式或语法非法 |
| `AUTOMATION_INVALID_TIMEZONE` | 创建/更新/预览 | 非合法 IANA 时区名称 |
| `AUTOMATION_CRON_INTERVAL_TOO_SHORT` | 创建/更新/预览 | 相邻两次计划运行间隔小于 5 分钟 |
| `AUTOMATION_INVALID_HEADER_NAME` | 创建/更新 | `signatureHeader` 不符合 `^[A-Za-z0-9-]{1,64}$` 或为禁止保留头（如 `host`、`content-length`） |
| `AUTOMATION_INVALID_TEMPLATE` | 创建/更新/测试 | 模板占位符语法非法、引用受禁原型链属性、或超过片段/单值上限 |
| `AUTOMATION_INVALID_TARGET_CONFIG` | 创建/更新 | `targetConfig` 与 `targetKind` 不匹配或目标资源不存在/无权访问/归属错误 |
| `AUTOMATION_WEBHOOK_ONLY` | `rotateAutomationWebhookSecret` | 对 `CRON` 类型触发器调用密钥轮换 |
| `AUTOMATION_ACTOR_PERMISSION_DENIED` | 运行期执行 | 创建者已移出租户或降级为全局工作区只读角色，拒绝后台执行 |
| `TARGET_CONTROLLER_OFFLINE` | 运行期执行 | 目标控制器离线或已删除 |
| `TARGET_RESOURCE_NOT_FOUND` | 运行期执行 | 目标已配置工作流 / 工作目录 / 工作组 / Bot 已删除或工作组已归档 |
| `BOT_RUNTIME_UNAVAILABLE` | 运行期执行 | 目标为 `BOT` 但常驻 Bot 能力尚未启用或唤醒失败 |
| `WEBHOOK_INVALID_JSON` | 入站 Webhook | 鉴权通过但请求体 JSON 语法错误 |
| `AUTOMATION_DISPATCH_FAILED` | 运行期执行 | 下游目标创建/派发异常（脱敏归类后入库与通知） |

### 3.5 鉴权、多租户与工作区边界

1. **GraphQL 管理面**：
   - 所有 Query / Mutation 必须经过已认证用户（`currentUser`）与工作区解析（`workspaceAccess`）；
   - `AutomationTrigger` 与 `AutomationRun` 均为**无 `userId` 的独占型工作区级资源**（对齐 `customtools` / `valutentries` / `custommcpservers` 既有仓库口径：`applyTenantScope` 对无 `userId` 集合为静默 no-op，因此不挂 `applyTenantScope`、不登记 `TENANT_ID_COLLECTIONS`），统一挂载 `applyWorkspaceScope`（独占型 `workspaceId` 隔离，自动注入 `workspaceId` 过滤并拦截 `readOnly` 写入），并由服务层在全部读写路径显式写入与过滤 `tenantId`（管理面取 `WorkspaceContext.tenantId`，后台面取 `trigger.tenantId`），同步以独立多租户与工作区隔离测试强验证跨租户/跨工作区边界；
   - **全局工作区只读强拦截**：全部写 Mutation（`createAutomationTrigger`、`updateAutomationTrigger`、`deleteAutomationTrigger`、`rotateAutomationWebhookSecret`、`testAutomationTrigger`）在服务层首行调用 `assertWorkspaceWritable(getWorkspaceContext())`，加之 `workspace-scope` 插件写钩子双重防线，`global + developer` 一律以 `global workspace is read-only` 零副作用拒绝（包括 `testAutomationTrigger` 在 `dryRun=false` 时必拒；为统一只读口径，`testAutomationTrigger` 作为 Mutation 整体受 `assertWorkspaceWritable` 保护）。
2. **Webhook 入站面（无用户 JWT）**：
   - 不依赖用户 JWT，也不挂 `x-workspace-id` 请求头；
   - 入站路由在脱离请求 ALS（`runWithWorkspace(undefined)`）下按 `_id` 读取触发器文档，完成常量时间验签后，根据触发器持久化的 `{ tenantId, workspaceId, createdByUserId }` 还原受控工作区上下文并复核创建者实时权限，再执行派发。
3. **Cron 后台调度面（无 HTTP 请求）**：
   - 扫描与原子抢占全程运行在 `runWithWorkspace(undefined)`；
   - 单个抢占成功的触发器进入 `AutomationExecutor` 时，同样按持久化 `{ tenantId, workspaceId, createdByUserId }` 还原系统工作区上下文并复核创建者实时写权限。

---

## 4. 数据模型

### 4.1 数据库设计（MongoDB / Mongoose）

> **生产索引迁移与租户隔离口径约束**：
> - 生产环境 `autoIndex = false`，下述两个新集合的全部索引必须在实现阶段通过幂等迁移脚本显式创建。
> - **无 `userId` 工作区集合多租户口径**（对齐 `models/custom-tool.ts` / `valut-entry.ts` / `custom-mcp-server.ts`）：`servers/agent-api/src/services/tenant-scope.ts` 规定 `applyTenantScope` 对无 `userId` 字段的集合为静默 no-op，`tenant-isolation.test.ts` 与 `013-tenant-id-backfill.ts` 的 `TENANT_ID_COLLECTIONS` 仅面向同时含 `userId + tenantId` 的用户归属集合。`automationtriggers` 与 `automationruns` 属于工作区级无 `userId` 集合，因此**不挂载 `applyTenantScope`、不登记 `TENANT_ID_COLLECTIONS`**，而是采用「`applyWorkspaceScope`（独占型 `workspaceId` 隔离 + 只读写拦截）+ 服务层显式写入与过滤 `tenantId`」双重保障，并配套独立多租户/工作区隔离集成测试覆盖。

#### 集合 1：`automationtriggers`（`AutomationTrigger`）

| 字段 | 类型 | 必填/默认 | 约束与说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键（亦作为 Webhook 入站 URL `:triggerId`） |
| `tenantId` | ObjectId → Tenant | 必填 | 服务层显式写入与过滤，强隔离租户边界 |
| `workspaceId` | ObjectId → Workspace | 必填 | `applyWorkspaceScope` 独占型工作区归属 |
| `createdByUserId` | ObjectId → User | 必填 | 创建者（后台调度权限复核主体与失败通知优先接收人） |
| `updatedByUserId` | ObjectId → User | 可空 | 最近修改者 |
| `name` | String | 必填 | 1~64 字符（trim） |
| `description` | String | 默认 `null` | ≤ 500 字符 |
| `kind` | String | 必填，创建后不可变 | `CRON` \| `WEBHOOK` |
| `enabled` | Boolean | 默认 `true` | 启停开关；`CRON` 停用时 `nextRunAt` 置 `null` |
| `targetKind` | String | 必填 | `WORKFLOW` \| `SESSION` \| `WORKGROUP` \| `BOT` |
| `targetConfig` | Subdoc | 必填 | 结构化目标配置快照（见下子结构） |
| `cronExpr` | String | `CRON` 必填 | 标准 5 段 Cron；`WEBHOOK` 为 `null` |
| `timezone` | String | `CRON` 必填 | 合法 IANA 时区；`WEBHOOK` 为 `null` |
| `authMode` | String | `WEBHOOK` 必填 | `HMAC_SHA256` \| `BEARER_TOKEN`；`CRON` 为 `null` |
| `signatureHeader` | String | `WEBHOOK` 必填 | 合法 HTTP Header 名（`HMAC_SHA256` 默认 `X-ZAG-Signature-256`；`BEARER_TOKEN` 默认 `Authorization`） |
| `signatureFormat` | String | `HMAC_SHA256` 必填 | `SHA256_HEX_PREFIXED` \| `HEX` \| `BASE64`；其余为 `null` |
| `webhookSecretEncrypted` | `{ iv, ciphertext, tag }` | `WEBHOOK` 必填 | AES-256-GCM 密文（`services/crypto.ts`，`CREDENTIAL_ENCRYPTION_KEY`）；**永不回读、永不进 GraphQL 出参** |
| `webhookSecretHint` | String | `WEBHOOK` 可空 | 仅存末 4 位脱敏提示（如 `...a9f2`），不含完整密钥 |
| `rateLimitPerMinute` | Number | `WEBHOOK` 默认 `30` | 整数 `1..300`；`CRON` 为 `null` |
| `payloadTemplate` | String | 默认 `null` | ≤ 16,384 字符；保存时经自动分片（单段 ≤ 4,096）后预校验占位符语法与总片段数 ≤ 200 |
| `dedupeKeyExpr` | String | 默认 `null` | ≤ 512 字符（仅 `WEBHOOK` 生效，`CRON` 归一为 `null`）；保存时预校验安全点路径/模板语法 |
| `dedupeWindowSec` | Number | 默认 `300` | 整数 `0..86400`（仅 `WEBHOOK` 生效，`CRON` 归一为 `0`；0 表示不启用去重） |
| `cooldownSec` | Number | 默认 `0` | 整数 `0..86400`（0 表示不启用冷却；`WEBHOOK` 用于防告警抖动，`CRON` 可选防与手工测试/改配置重叠） |
| `lastTriggeredAt` | Date | 默认 `null` | 最近一次实际进入执行（通过冷却与去重后）的时间；Cron 仅推进 `nextRunAt` 时不提前覆写 |
| `lastRunStatus` | String | 默认 `null` | 最近一次执行状态快照（列表快速展示） |
| `nextRunAt` | Date | 默认 `null` | `CRON` 且 `enabled=true` 时存下一次 UTC 触发时刻；其余 `null` |
| `deletedAt` | Date | 默认 `null` | 软删除时间戳（查询与调度一律过滤 `deletedAt: null`） |
| `createdAt` / `updatedAt` | Date | timestamps | Mongoose 自动维护 |

**`targetConfig` 子结构（互斥保存，读侧按 `targetKind` 归一化，避免 Mongoose 空对象物化）**：
- `workflow`: `{ configuredWorkflowId, workingDirectoryId, instanceNameTemplate?, createWorkflowWorktree, autoCompleteFirstHumanNode }`
- `session`: `{ controllerId, workingDirectoryId, acpServerType, modelId?, modeId?, titleTemplate?, initNewWorktree, systemPrompt? }`
- `workgroup`: `{ workgroupId, subjectTemplate?, receiverSlugs?, delivery }`
- `bot`: `{ botId, sessionStrategy }`

**索引设计（`automationtriggers`）**：
1. `idx_automation_triggers_workspace_list`: `{ tenantId: 1, workspaceId: 1, deletedAt: 1, createdAt: -1 }` — 工作区列表与筛选查询。
2. `idx_automation_triggers_cron_due`: `{ kind: 1, enabled: 1, nextRunAt: 1 }`（partialFilterExpression: `{ kind: 'CRON', enabled: true, deletedAt: null }`）— Cron 调度器 30s 到期扫描精准覆盖索引，跳过所有停用、已删和 Webhook 记录。

#### 集合 2：`automationruns`（`AutomationRun`）

| 字段 | 类型 | 必填/默认 | 约束与说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键（亦用于稳定游标分页与失败通知幂等键） |
| `tenantId` | ObjectId → Tenant | 必填 | 服务层显式写入与过滤，强隔离租户边界 |
| `workspaceId` | ObjectId → Workspace | 必填 | `applyWorkspaceScope` 独占型隔离 |
| `triggerId` | ObjectId → AutomationTrigger | 必填 | 关联触发器 |
| `source` | String | 必填 | `CRON` \| `WEBHOOK` \| `MANUAL_TEST` |
| `status` | String | 必填 | `SUCCEEDED` \| `FAILED` \| `SKIPPED_DEDUPE` \| `SKIPPED_COOLDOWN` \| `SKIPPED_DISABLED` \| `SKIPPED_RATE_LIMITED` |
| `sourceSummary` | String | 必填 | ≤ 200 字符脱敏摘要（严禁含原始报文全文、密钥、Token） |
| `dedupeKey` | String | 默认 `null` | 提取并截断（≤ 128 字符）的去重键展示值 |
| `createdResourceType` | String | 默认 `null` | `WORKFLOW_INSTANCE` \| `SESSION` \| `WORKGROUP` \| `BOT_SESSION` |
| `createdResourceId` | ObjectId | 默认 `null` | 产出资源 ID（直达链接主键） |
| `errorCode` | String | 默认 `null` | 规范错误码（见 §3.4） |
| `error` | String | 默认 `null` | ≤ 500 字符脱敏中文错误说明 |
| `durationMs` | Number | 默认 `null` | 执行耗时（毫秒） |
| `createdAt` | Date | 必填 | 创建时间（TTL 索引锚点） |

**索引设计（`automationruns`）**：
1. `idx_automation_runs_trigger_page`: `{ tenantId: 1, workspaceId: 1, triggerId: 1, createdAt: -1, _id: -1 }` — 按触发器倒序稳定游标分页（含 `_id: -1` 尾部键，避免内存 SORT）。
2. `idx_automation_runs_ttl`: `{ createdAt: 1 }`（`expireAfterSeconds: 2_592_000`，即 **30 天 TTL** 自动清理，与 `notificationoutbox` 保持一致）。

#### 既有集合增量

- **`notificationpreferences`**：`NOTIFICATION_CATEGORIES` 常量追加 `'AUTOMATION_FAILED'`（9 → 10 类）；读侧兼容历史 9 类文档自动补齐 `{ category: 'AUTOMATION_FAILED', enabled: true }`。
- **`notificationoutbox`**：`eventType` 支持 `'automation.run.failed'`，`category` 支持 `'AUTOMATION_FAILED'`，`payload.data` 支持可选 `automationTriggerId` / `automationRunId`。

### 4.2 缓存与协调设计（Redis 键空间）

| Redis Key 模板 | 数据结构 | TTL | 用途与原子语义 | Redis 不可用降级策略 |
|---|---|---|---|---|
| `automation:webhook:rl:{triggerId}` | ZSET（score=时间戳 ms，member=`{ts}:{nonce}`） | 65s（`PEXPIRE` 刷新） | 单触发器滑动窗口限流（60s 内计数 ≤ `rateLimitPerMinute`）；单条原子 Lua 完成 `ZREMRANGEBYSCORE` + `ZCARD` + 条件 `ZADD` + `PEXPIRE`，返回 `{ allowed, retryAfterSec }` | 降级为进程内有界滑动窗口（每副本 `ceil(limit / 2)` 或原上限并打 warn 日志），保证安全护栏不完全失效 |
| `automation:webhook:rl-audit:{triggerId}` | String (`"1"`) | 60s（`SET NX EX 60`） | 限流触发审计节流阀：每个 60s 窗口至多落库 1 条 `AutomationRun(SKIPPED_RATE_LIMITED)`，防止恶意洪泛打爆 MongoDB 写入 | 同进程内 Map 60s 节流 |
| `automation:dedupe:{triggerId}:{sha256(dedupeKey)}` | String (`runId`) | `dedupeWindowSec`（1..86400s） | 仅 `WEBHOOK` 幂等去重锁：`SET key value NX EX dedupeWindowSec` 原子占位（仅 `dedupeKey` 非空且 `dedupeWindowSec > 0`）；**若下游派发失败（`FAILED`），立即 `DEL` 释放占位**（允许故障修复后重试，与回退口径一致） | 回退查询 `automationruns` 最近 `dedupeWindowSec` 秒内同 `{tenantId, triggerId, dedupeKey, status: 'SUCCEEDED'}` 记录 |
| `automation:cooldown:{triggerId}` | String (`"1"`) | `cooldownSec`（1..86400s） | 冷却期防抖：`SET key 1 NX EX cooldownSec`；仅通过去重后进入执行前占位（跳过类事件不刷新冷却）；**下游派发失败时保留冷却占位**（防故障告警高频抖动反复轰炸）；执行开始后才更新 `trigger.lastTriggeredAt` | 回退比较**本次执行前**的旧快照 `previousLastTriggeredAt + cooldownSec * 1000 > now`（Cron 抢占不覆写 `lastTriggeredAt`，避免自锁） |

---

## 5. 核心技术设计

### 5.1 多副本安全 Cron 调度与原子抢占

```mermaid
sequenceDiagram
    participant R1 as agent-api 副本 A
    participant R2 as agent-api 副本 B
    participant DB as MongoDB (automationtriggers)
    participant EX as AutomationExecutor

    Note over R1,R2: 每 30s tick（均在 runWithWorkspace(undefined) 下运行）
    par 两副本同时扫描到期触发器
        R1->>DB: find({kind:'CRON', enabled:true, deletedAt:null, nextRunAt:{$lte:now}}).limit(50)
        R2->>DB: find({kind:'CRON', enabled:true, deletedAt:null, nextRunAt:{$lte:now}}).limit(50)
    end
    DB-->>R1: 候选触发器 T (nextRunAt = T0)
    DB-->>R2: 候选触发器 T (nextRunAt = T0)

    R1->>R1: 计算 newNext = nextCronRun(T.cronExpr, T.timezone, now) > now
    R2->>R2: 计算 newNext = nextCronRun(T.cronExpr, T.timezone, now) > now

    par MongoDB 单文档条件 CAS 抢占（仅推进 nextRunAt，不提前覆写 lastTriggeredAt）
        R1->>DB: findOneAndUpdate({_id:T._id, enabled:true, deletedAt:null, nextRunAt:T0}, {$set:{nextRunAt:newNext}}, {returnDocument:'before'})
        R2->>DB: findOneAndUpdate({_id:T._id, enabled:true, deletedAt:null, nextRunAt:T0}, {$set:{nextRunAt:newNext}}, {returnDocument:'before'})
    end

    DB-->>R1: 返回原文档（含旧 lastTriggeredAt，抢占成功）
    DB-->>R2: 返回 null（已被其他副本推进，静默跳过）

    alt now - T0 <= 120s（宽限窗口内）
        R1->>EX: executeTrigger(T_before, {source:'CRON', scheduledAt:T0})
    else now - T0 > 120s（停机超时 misfire）
        R1->>R1: 跳过执行（0 次补发），记 warn 日志 automation.cron.misfire_skipped
    end
    Note over R1,EX: 单轮并发受控（如 concurrency=5），单条异常不影响同批其他触发器
```

**关键不变量与边界**：
1. **严格 5 段 Cron 校验**：仅接受由空白分隔的恰好 5 个字段（`minute hour dayOfMonth month dayOfWeek`）；拒绝 6 段（含秒）、`@reboot` 或未知宏（**决策：仅接受标准 5 段数字/通配/步长/范围/列表语法，前端预设直接填入对应 5 段表达式**，确保前后端与文档口径 100% 统一）。
2. **最小周期 ≥ 5 分钟检验**：保存或预览时，从基准时刻连续枚举前 **50** 次计划运行时刻 $t_1, t_2, \dots, t_{50}$，若存在任意 $t_{i+1} - t_i < 300\text{ s}$，立即拒绝并报 `AUTOMATION_CRON_INTERVAL_TOO_SHORT`。该算法能同时拦截步长过短（`*/2 * * * *`）与不均匀列表（`0,3 * * * *`）以及跨小时边界（`58 * * * *` 与 `1 * * * *` 并存）。
3. **停机恢复宽限窗口与 0 补发语义**：设定短暂宽限窗口 `AUTOMATION_CRON_MISFIRE_GRACE_MS`（默认 **120,000 ms = 2 分钟**，覆盖正常 30s 轮询抖动与瞬时 GC 延迟）。抢占推进 `nextRunAt` 时始终以当前时钟 `now` 为起点计算下一未来计划点（`newNext > now`）：
   - `now - scheduledAt <= 120s`：正常执行本次触发；
   - `now - scheduledAt > 120s`（如服务停机维护数小时后恢复）：仅推进 `nextRunAt` 至下一个未来时刻、**跳过执行（0 次补发）**且不更新 `lastTriggeredAt`，避免停机恢复产生补发风暴，与 PRD §3.2 / §3.5 严格一致。
4. **防冷却降级自锁**：原子 CAS 抢占阶段**只更新 `nextRunAt`，严禁提前覆写 `lastTriggeredAt`**，且 `findOneAndUpdate` 取 `returnDocument: 'before'` 携带旧 `lastTriggeredAt` 快照进入 `AutomationExecutor`；仅在冷却校验通过并真正进入执行后才写入 `lastTriggeredAt = now` 与 `lastRunStatus`，彻底消除 Redis 降级时冷却自锁。
5. **夏令时（DST）与时区口径**：基于目标 IANA 时区进行墙上时间计算并转存 UTC `Date`；修改 `cronExpr`、`timezone` 或从 `enabled: false → true` 时同步重算 `nextRunAt`；从 `enabled: true → false` 时置 `nextRunAt: null`。
6. **优雅启停**：调度器在 `agent-api` 启动且完成 MongoDB 迁移后启动，定时器调用 `.unref()`，支持配置 `AUTOMATION_CRON_POLL_INTERVAL_MS`（默认 `30000`，`0` 为禁用，方便特定测试或只读节点控制）。

### 5.2 Webhook 入站管线与原始字节验签

```mermaid
sequenceDiagram
    participant EXT as 外部系统
    participant RT as Inbound Webhook Router<br/>(express.raw ≤ 256KiB)
    participant DB as MongoDB
    participant RD as Redis
    participant EX as AutomationExecutor

    EXT->>RT: POST /api/webhooks/inbound/:triggerId (raw bytes)
    alt body > 256 KiB
        RT-->>EXT: 413 payload_too_large
    end
    RT->>DB: runWithWorkspace(undefined) 查 triggerId
    alt 非法 ID / 不存在 / 已删 / 非 WEBHOOK / 验签失败
        RT-->>EXT: 401 unauthorized（统一响应，不泄露存在性）
    end
    RT->>RD: Lua 滑动窗口限流 (default 30/min)
    alt 超限
        RT->>RD: rl-audit 60s 节流检查（至多记 1 条 SKIPPED_RATE_LIMITED）
        RT-->>EXT: 429 rate_limited + Retry-After
    end
    alt enabled === false
        RT->>DB: 写 AutomationRun(SKIPPED_DISABLED)
        RT-->>EXT: 202 {accepted:false, status:'SKIPPED_DISABLED'}
    end
    RT->>RT: JSON.parse(rawBody)（空体按 {}）
    alt 非法 JSON
        RT->>DB: 写 AutomationRun(FAILED, WEBHOOK_INVALID_JSON)
        RT-->>EXT: 400 invalid_json
    end
    RT->>EX: 模板提取 dedupeKey → 去重/冷却判定 → 渲染模板 → 派发目标
    EX-->>RT: AutomationRun (SUCCEEDED / FAILED / SKIPPED_*)
    RT-->>EXT: 202 {accepted, status, runId, ...}
```

**关键安全设计**：
- **挂载位置**：在 `servers/agent-api/src/index.ts` 中紧随 `eventCallbackRouter` 与 `githubWebhookRouter` 挂载于 `app.use('/api', automationWebhookRouter)`，严格位于全局 `express.json({ limit: '20mb' })` **之前**。
- **常量时间比对**：所有 HMAC 摘要和 Bearer/Header Token 比对一律使用 `crypto.timingSafeEqual`（先校验等长缓冲；HMAC 十六进制统一转小写后比较，兼容大小写十六进制输出）。
- **防日志泄露**：路由日志只记录 `{ triggerId, status, durationMs, errorCode }` 等白名单字段，**绝不记录** `req.body`、`req.headers`、签名值或明文密钥。

### 5.3 安全无代码模板引擎（复用 `fragment-template`）

为了复用 `contracts/fragment-template.md` 既有安全渲染契约同时支撑任意深层 JSON Webhook 报文，采用**「安全路径提取 + 编译为 `Fragment[]` + 委托 `renderFragments`」**两段式纯函数架构：

1. **占位符语法（零脚本、无表达式求值）**：
   - 仅识别 `{{ [format:]path }}` 形态：
     - `{{payload.object_attributes.title}}`（默认 `Generic`）
     - `{{json:payload.alerts[0].labels}}`（`Json` 格式）
     - `{{uri:payload.issue.identifier}}`（`Uri` 格式）
   - 允许的顶级命名空间仅 4 个白名单前缀：
     - `payload.*`：入站 JSON 报文（Cron 场景为 `{}`）；
     - `headers.*`：入站安全子集请求头（键统一小写，**强制剔除** `authorization`、`cookie`、`x-zag-signature-256`、`x-gitlab-token`、`signatureHeader` 等敏感鉴权头，防止恶意模板把密钥回显到任务提示词或对话中！）；
     - `trigger.*`：`{ id, name, kind }`；
     - `meta.*`：`{ triggeredAt, source, scheduledAt? }`。
2. **安全点路径提取器（`extractSafeJsonPath`）与单次序列化语义**：
   - 路径词法白名单：`^[a-zA-Z0-9_.-]+(\[[0-9]{1,3}\])*$`（逐段拆分）；
   - 最大深度 **12 层**，数组下标仅允许非负整数 `0..999`；
   - **原型污染硬拦截**：任一段命中 `__proto__`、`constructor`、`prototype`、`__defineGetter__`、`__defineSetter__` 均在保存校验期直接拒绝（`AUTOMATION_INVALID_TEMPLATE`），运行期亦仅使用 `Object.prototype.hasOwnProperty.call` 读取自有属性；
   - **单次序列化口径（严禁双重编码，遵循 `contracts/fragment-template.md` §2）**：
     - 原始类型（`string` / `number` / `boolean`）：转为字符串后保留占位符声明的 `format`（`Generic` 原样、`Json` 交由 `renderFragments` 执行单次 `JSON.stringify`、`Uri` 交由 `renderFragments` 执行单次 `encodeURIComponent`）；
     - 对象 / 数组：`Generic` 与 `Json` 模式均只执行**一次**紧凑 `JSON.stringify(val)`，其中 `Json` 模式以已序列化合法 JSON 字面量直接以 `format: 'Generic'` 传给 `renderFragments`（**不再二次 `JSON.stringify`**，避免产生带外层引号的双重转义串）；`Uri` 模式执行一次 `JSON.stringify(val)` 后再以 `format: 'Uri'` 交由 `renderFragments` 执行一次 URL 编码；
     - `null` / `undefined`：`Generic` 与 `Uri` 归一为空串 `""`，`Json` 归一为合法 JSON 字面量 `"null"`（以 `format: 'Generic'` 传入防二次加引号）。
3. **自动分片、预预算控制与委托 `renderFragments` 安全截断**：
   - **静态 `Plain` 自动分片**：`payloadTemplate` 上限 16,384 字符；编译器自动将连续静态文本按 **≤ 4,096 字符**分片为多个 `Plain` 片段（遵守 `FRAGMENT_VALUE_MAX_LENGTH = 4096`），禁止生成 `Valut` 片段（传入恒返回 `null` 的 noop resolver），并在保存期经 `validateFragments` 校验总片段数 **≤ 200**（`FRAGMENT_ELEMENT_MAX_COUNT`）；
   - **渲染前长度预算 Pass（杜绝 65,536 硬抛错阻断 32,000 截断）**：设定自动化输出硬上限 `AUTOMATION_RENDER_MAX_LENGTH = 32_000`（截断标记 `\n\n[... 内容已按自动化长度上限截断]` 计入上限内，有效内容预算 `32_000 - suffix.length`）。调用 `renderFragments` 前，逐片段估算格式化后的实际输出长度（单 `Parameter` 值亦不超过 `4,096` 且编码后计入预算）：当累计长度即将超过有效预算时，在边界片段按剩余预算安全截断（对 `Json` 对象/数组若因截断无法保持合法 JSON，则退化为已截断字符串字面量或截断摘要），丢弃后续片段并置 `truncated = true`；
   - **权威渲染出口**：将预算裁剪后的 `Fragment[]`（总渲染长度必严格 ≤ 32,000 < `FRAGMENT_RENDER_MAX_LENGTH = 65,536`）交由 `renderFragments(budgetedFragments, { userId, tenantId, workspaceId, params }, noopValutResolver)` 执行最终渲染，既 100% 复用 `fragment-template` 唯一事实源，又保证超大入站报文永不触发 `fragment template too large` 崩溃，确定性返回 `{ text, truncated }`。
4. **`dedupeKeyExpr` 复用同一安全提取器（仅 `WEBHOOK` 生效）**：
   - 若用户填写纯路径（如 `payload.issue.id`）或模板串（如 `gitlab:{{payload.project.id}}:{{payload.object_attributes.iid}}`），均走同一安全提取器（按 `Generic` 规则、结果上限 128 字符）；
   - 若最终渲染结果为全空白串，视作本次无有效去重键（**跳过幂等去重**，避免所有缺失字段的请求彼此误去重）；
   - `CRON` 触发器不启用 `dedupeKeyExpr`（`dedupeKeyExpr = null`、`dedupeWindowSec = 0`，防重由原子 `nextRunAt` CAS 保障）。
5. **内置 4 套外部系统预设（由服务端 `automationWebhookPresets` 统一提供，前后端单一真相源）**：
   - **`gitlab-mr-issue`**：`BEARER_TOKEN` + `X-Gitlab-Token`，去重键 `gitlab:{{payload.object_kind}}:{{payload.project.id}}:{{payload.object_attributes.iid}}:{{payload.object_attributes.action}}`，内置 MR/Issue 任务模板与样例 JSON；
   - **`linear-issue`**：`HMAC_SHA256` + `Linear-Signature` + `HEX`，去重键 `linear:{{payload.action}}:{{payload.data.id}}`，内置 Linear Issue 模板与样例 JSON；
   - **`jira-issue`**：`HMAC_SHA256` + `X-Hub-Signature` + `SHA256_HEX_PREFIXED`，去重键 `jira:{{payload.webhookEvent}}:{{payload.issue.id}}`，内置 Jira Issue 模板与样例 JSON；
   - **`monitoring-alert`**：`BEARER_TOKEN` + `Authorization`（兼容 Grafana / Alertmanager / Sentry），去重键 `alert:{{payload.alerts[0].fingerprint}}{{payload.ruleId}}{{payload.data.issue.id}}`，冷却建议 `60s`，内置告警排查任务模板与样例 JSON。

### 5.4 四类目标统一派发器与上下游协同

| `targetKind` | 校验与运行期依赖 | 派发动作与真实服务映射 | 空模板 / 名称边界口径 | 产出资源与深链 | 与既有域协同要点 |
|---|---|---|---|---|---|
| `WORKFLOW` | 保存期与运行期均校验 `configuredWorkflowId` 与 `workingDirectoryId` 可见且属于同一 `controllerId`；运行期校验控制器在线 | 1. 调用 `workflowInstanceService.instantiate(userId, { source: 'CONFIGURED', ..., creationOrigin: 'AUTOMATION' })`；<br/>2. 若 `autoCompleteFirstHumanNode=true` 且首节点为 `HUMAN`，以渲染后文本写入首节点产物并调用 `completeHumanNode` | `instanceNameTemplate` 渲染后 trim、换行折为空格并按 **1~64 字符**截断（对齐 `WORKFLOW_NAME_MAX_LENGTH = 64`），为空或省略时兜底 `${trigger.name} · ${YYYYMMDD-HHmm}`（≤64 字符）；`autoCompleteFirstHumanNode=true` 且渲染文本为空白时，兜底为 `由自动化触发器「${trigger.name}」触发（${sourceSummary}）` | `WORKFLOW_INSTANCE` → `/workflows/{id}` | `creationOrigin='AUTOMATION'` 自动走 `SHARED` 模式不建 `ResourceScope`；首节点完成后下游 AI 节点立即经 `WorkflowEngine` 进入 **#882 控制器并发队列**，超上限自动 `QUEUED` |
| `SESSION` | 校验 `controllerId`（在线）、`workingDirectoryId`（归属该控制器）与 `acpServerType`（控制器可用） | 1. 调用真实入口 **`sessionService.create(userId, { controllerId, workingDirectoryId, acpServerType, modelId, modeId, enableWorktree: initNewWorktree, systemPrompt, title })`**；<br/>2. 若渲染后文本非空，经 `sessionQueueService.enqueue(sessionId, userId, { content, mode: 'QUEUE' })` 投递首条指令 | `titleTemplate` 渲染后 trim 并按 **≤100 字符**截断，为空或省略时兜底 `${trigger.name}`；`payloadTemplate` 为空或渲染为空白时仅创建会话不入队空消息（与 `control-plane-mcp` `create_session` 一致） | `SESSION` → `/sessions/{id}` | **扩展既有 `sessionService.create` 支持可选 `title` 入参，并守卫 `sessionService.addMessage` 首条消息自动命名逻辑**：仅当 `session.title` 为空或等于默认值 `'New Session'` 时才用首条消息前 50 字符覆盖，保护自动化显式预设标题不被首条入队消息覆写 |
| `WORKGROUP` | 校验 `workgroupId` 在当前工作区存在且 `status === 'ACTIVE'` | 调用 **`workgroupService.sendMessageByHuman(userId, workgroupId, { body, subject, receivers: targetConfig.workgroup.receiverSlugs, delivery })`**（契约 `receiverSlugs` 显式映射至服务真实参数 `receivers`） | `sendMessageByHuman` 强校验 `body` 非空：`payloadTemplate` 为空或运行期渲染为空白时，兜底为 `由自动化触发器「${trigger.name}」派发任务（${sourceSummary}）`；`subjectTemplate` 渲染为空白时传 `undefined`，交由 `deriveHumanMessageDefaults(body)` 自动推导 | `WORKGROUP` → `/workgroups/{id}` | 复用 `C0-工作群组` 分级投递（默认 `QUEUE`、可选 `INTERRUPT`）与默认 `@orchestrator` 路由 |
| `BOT` | 校验 `botId` 在当前工作区存在（通过解耦端口 `AutomationBotDispatcher`） | 1. 调用 `botDispatcher.wakeAndSend({ userId, tenantId, workspaceId, botId, sessionStrategy, prompt })`；<br/>2. 对接 #889 `openBotSession(botId, { forceNew: sessionStrategy === 'ALWAYS_NEW' })` + 向返回会话发送用户消息（托管 Bot 触发 `HostedRunner`；项目 Bot 走 ACP 会话/云电脑自动唤醒） | 唤醒 Bot 必须携带非空提示词：`payloadTemplate` 为空或运行期渲染为空白时，兜底为 `由自动化触发器「${trigger.name}」唤醒（${sourceSummary}）` | `BOT_SESSION` → `/sessions/{sessionId}` | **端口解耦**：#889 尚未合并到 `main` 时提供清晰端口与默认降级实现（返回 `BOT_RUNTIME_UNAVAILABLE`），#889 合入后直接挂载真实适配器，零结构重构 |

### 5.5 脱离 ALS、系统工作区还原与实时权限复核

后台 Cron 调度与外部 Webhook 入站均没有登录态请求上下文，必须严格遵循 `60-工作流`（#882）与 `F0-常驻Bot`（#889）确立的双重上下文纪律：

1. **扫描与路由前置阶段**：一律运行在 `runWithWorkspace(undefined)`，避免 Mongoose 插件误读取残留 ALS 或注入错误工作区。
2. **执行前实时权限复核**：在派发目标之前，根据 `trigger.tenantId`、`trigger.workspaceId` 与 `trigger.createdByUserId` 查询当前真实 `Workspace` 与 `TenantMember`：
   - 若工作区已删除 → 失败（`TARGET_RESOURCE_NOT_FOUND`）；
   - 若创建者已非该租户成员，或工作区为 `global` 且创建者当前角色为 `developer`（只读） → 拒绝执行，记录 `AutomationRun(FAILED, errorCode: 'AUTOMATION_ACTOR_PERMISSION_DENIED')` 并触发通知，防止角色降权或离职后继续由自动化越权执行写操作。
3. **上下文重建**：校验通过后，构造与创建者真实身份一致的 `WorkspaceContext`（`{ id: workspace.id, tenantId: trigger.tenantId, type: workspace.type, role: member.role, readOnly: false, globalWorkspaceId }`）并包裹 `runWithWorkspace(ctx, ...)` 与 `runWithRequestAuth({ user: actor, workspace: ctx }, ...)` 执行目标派发——使下游 `WorkflowInstance`、`Session`、`Workgroup`、`Bot HostedRunner` 全部自然继承正确的租户/工作区隔离边界与审计归属。

### 5.6 失败通知闭环（联动 `D0-渠道集成`）

- 当 `source ∈ { CRON, WEBHOOK }` 的执行结果为 `FAILED`（含目标控制器离线、目标资源缺失、权限失效、派发异常、Webhook JSON 解析失败）时，`AutomationExecutor` 在落库 `AutomationRun` 之后调用 `notificationEventPublisher.enqueueAutomationRunFailed(...)`：
  - `eventType`: `'automation.run.failed'`；
  - `category`: `'AUTOMATION_FAILED'`；
  - **通知接收人安全回退策略（防离职/移出信息泄露，对齐 PRD §3.5）**：
    1. **正常态**（`createdByUserId` 仍为 `trigger.tenantId` 有效成员且本次非权限失效）：仅通知 `trigger.createdByUserId`，确定性幂等键 `eventId = "automation-run:<runId>"`；
    2. **创建者已移出租户或降权失权态**（`TenantMember` 不存在或错误码为 `AUTOMATION_ACTOR_PERMISSION_DENIED`）：**严禁向已移出租户的原创建者发送任何租户告警**；改为查询 `trigger.tenantId` 下当前活跃的租户 `admin` 成员（按 `createdAt` 升序上限 10 名），逐一入队告警，确定性幂等键 `eventId = "automation-run:<runId>:admin:<adminUserId>"`；若租户无有效管理员则仅记结构化 `warn` 日志；
  - `summary`：仅含触发器名称 + 脱敏中文错误分类（如 `触发器「每日巡检」执行失败：目标控制器离线`），**严禁**携带原始 Webhook 报文、请求头、密钥或渲染后提示词。
- `MANUAL_TEST` 手动测试失败在界面即时反馈，**不**发送异步失败通知，避免调试期刷屏打扰。
- 旁路不变量：通知入队任何异常只记结构化日志，绝不影响 `AutomationRun` 落库与 HTTP 响应。

### 5.7 前端架构与 UI/UX 规范对齐（`apps/agent-web`）

- **导航与路由**：
  - 在 `App.tsx` 的 `MainLayout` 嵌套路由下新增 `/workflows/automations`（列表/详情双视图或 `?triggerId=<id>` 定位），并在工作流索引页顶栏与侧边栏工作流上下文面板提供清晰的「自动化触发器」切换入口（保持 Activity Rail 极简，不破坏既有 6 项核心一级图标布局）。
- **数据流与轮询守则**：
  - 自动化管理页独立按需查询 `automationTriggers`、`automationRuns`、`automationWebhookPresets` 与 `previewCronSchedule`；**不**向 `HOME_OVERVIEW` 增加轮询负担；
  - 复用 `useHomeOverview()` 现有的控制器/工作目录在线态列表填充目标选择器（仅展示在线且未删除控制器下的可用工作目录，离线项显式标注）；
  - 表单编辑状态受控隔离，任何列表刷新遵循 `loading && !data` 与 `notifyOnNetworkStatusChange: false`，防止轮询/重拉卸载正在编辑的表单。
- **UI/UX 硬性红线合规**：
  - 全站最小字号 `text-xs`（12px），禁止 `< 12px`；所有时间、倒计时、周期、限流次数、执行耗时使用 `tabular-nums`；
  - 所有长文本（入站 URL、Cron 未来时间、Webhook 样例 JSON、渲染结果预览、错误信息）使用 `min-w-0` + `grid-cols-1` + `whitespace-pre-wrap break-all` 防止窄屏与弹窗横向溢出；
  - 执行状态徽标统一纳入语义状态配色矩阵（`SUCCEEDED` → `success`、`FAILED` → `destructive`、`SKIPPED_*` → `muted` / `warning`），禁止组件内硬编码 Tailwind 色值或暗色白底；
  - 全局工作区只读状态（`workspaceReadOnly`）下隐藏/禁用新建、编辑、启停开关、删除、测试与轮换密钥按钮，并展示统一只读提示胶囊。

---

## 6. 技术决策与依赖约束

### 6.1 关键技术决策

| 决策项 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| **Cron 多副本防重入机制** | Redis 分布式锁包裹整个扫描循环 | MongoDB 候选查询 + 单条 `findOneAndUpdate({_id, nextRunAt: snapshot})` 原子推进 `nextRunAt` | **选项 B（MongoDB 原子 CAS）** | Redis 不可用时仍保证强一致防重入；单条粒度互不阻塞，支持多副本分摊扫描负载；与平台「MongoDB 为事实源，Redis 仅协调/加速」架构口径一致 |
| **Webhook 路由挂载与验签方式** | 在 GraphQL 或 `express.json()` 之后用 `JSON.stringify(req.body)` 验签 | 独立 REST 路由 `POST /api/webhooks/inbound/:triggerId` 挂在全局 `express.json()` 之前，用 `express.raw({ limit: '256kb' })` 验签 | **选项 B（原始字节验签）** | 外部系统的 JSON 键序、空格、Unicode 转义与 `JSON.stringify` 不一致，必须在原始字节上计算 HMAC-SHA256；对齐 `github-webhook.ts` 已验证范例 |
| **GitLab 等非 Bearer 令牌头兼容方式** | 新增第三种枚举 `CUSTOM_HEADER_TOKEN` | 保持 Issue #890 的 `HMAC_SHA256` / `BEARER_TOKEN` 两枚举，`BEARER_TOKEN` 配合自定义 `signatureHeader`（非 `Authorization` 时直接常量时间比对头值） | **选项 B** | 既严格遵守 Issue #890 两枚举契约，又零门槛原生兼容 GitLab `X-Gitlab-Token` 与各类 `X-Api-Key` 头 |
| **停用触发器或业务派发失败时的 Webhook HTTP 状态码** | 返回 `403` / `500` | 鉴权通过后业务跳过或下游派发失败均返回 `202`（响应体明确 `accepted: false, status, runId`），仅未授权返回 `401`、非法 JSON 返回 `400`、超大返回 `413`、超限返回 `429` | **选项 B（`202` 受理模型）** | 防止外部系统因 `5xx` 触发重投风暴或因停用期间 `4xx` 自动注销 Webhook；错误已在平台 `AutomationRun` 与失败通知完整闭环 |
| **限流场景下的 `AutomationRun` 审计写入** | 每次 `429` 都写一条 MongoDB 文档 | Redis `rl-audit` 60s 节流阀：单触发器每分钟最多落库 1 条 `SKIPPED_RATE_LIMITED`，其余仅返回 `429` 并记结构化日志 | **选项 B（节流采样落库）** | 防止恶意洪泛把限流请求转化为 MongoDB 写放大攻击，同时仍能在历史中观测到限流事件 |
| **模板引擎复用与密钥安全边界** | 允许在 `payloadTemplate` 中引用 `Valut` 密钥或支持 JS 表达式 | 仅允许白名单安全点路径编译为 `Fragment(Plain \| Parameter)` 并委托 `renderFragments`；禁用 `Valut` 片段并从 `headers.*` 剥离鉴权头 | **选项 B** | 彻底消除脚本注入、原型污染以及外部不可信报文通过提示词注入诱导泄露工作区密钥的风险 |
| **与 #889 常驻 Bot 的耦合方式** | 直接硬 import 未合并分支的 Bot 模型与服务 | 定义清晰解耦的 `AutomationBotDispatcher` 端口；`BOT` 目标通过端口调用，未启用时优雅失败 `BOT_RUNTIME_UNAVAILABLE`，#889 合入后直接对接 `openBotSession` | **选项 B（端口解耦）** | 两个 P0 需求并行推进，不相互阻塞主干合并，也不留技术债 |
| **领域模型归属上下文** | 新建独立限界上下文 `G0-自动化` | 归入 `60-工作流` 既有「自动化」子域并扩展 `AutomationTrigger` / `AutomationRun`，同时在 `D0-渠道集成` 增量登记 `automation.run.failed` | **选项 B（归入 `60-工作流` + 增量 `D0`）** | 遵循 Issue #890 明确指引与平台现有自动化（Issue/PR 触发）聚合布局，降低上下文碎片化 |
| **多租户隔离实现方式** | 为 `AutomationTrigger` / `AutomationRun` 增加人工 `userId` 字段并挂 `applyTenantScope` | 对齐 `CustomTool` / `ValutEntry` 无 `userId` 工作区集合口径：`applyWorkspaceScope`（独占型）+ 服务层显式写入/过滤 `tenantId` + 独立隔离测试 | **选项 B** | `AutomationRun` 为系统/外部事件审计账本而非个人私有实体；`applyTenantScope` 对无 `userId` 集合为静默 no-op，显式 `tenantId` + `applyWorkspaceScope` 与仓库工作区资源范式完全一致 |
| **Cron 停机恢复（Misfire）策略** | 无论停机多久均合并补发一次 | 设定 2 分钟宽限窗口（`AUTOMATION_CRON_MISFIRE_GRACE_MS=120000`）：窗口内正常执行，超时仅原子推进 `nextRunAt` 跳过执行（0 补发） | **选项 B（宽限窗口 + 0 补发）** | 既容忍正常 30s 轮询与瞬时抖动，又完全兑现 PRD「停机恢复跳过历史计划、不补发风暴」的用户预期 |
| **派发失败时的去重与冷却占位** | 失败时同时保留去重与冷却占位 | 失败时释放 `automation:dedupe:*`（允许修复后重试），保留 `automation:cooldown:*`（防止告警抖动反复轰炸离线控制器） | **选项 B（分离策略）** | 兼顾「可重试性」与「故障防洪峰」，且与 Redis 降级查 `status: 'SUCCEEDED'` 的去重口径完全一致 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖（已合入 `main`） | #882 控制器工作流并发限制与 FIFO 排队调度 | `WORKFLOW` 目标通过既有 `workflowInstanceService.instantiate` + `completeHumanNode` 自动纳入控制器并发槽位与队列 |
| 依赖（已合入 `main`） | #723 统一通知出站底座（`NotificationEventPublisher`） | 失败通知复用 `NotificationOutbox` + Redis Stream + 偏好控制 |
| 依赖（已合入 `main`） | #449 安全片段渲染引擎（`contracts/fragment-template.md`） | 模板渲染直接委托 `renderFragments` 与 `validateFragments` |
| 依赖（并行演进） | #889 常驻 Bot（`feature/20261224-workspace-project-bot`） | `BOT` 目标经 `AutomationBotDispatcher` 端口对接 `Bot` 与 `openBotSession`；本特性不阻塞对方也不被对方阻塞 |
| 约束 | 全局工作区只读铁律 | `global` 工作区下 `developer` 角色对所有写 Mutation 与后台运行期均被拒绝 |
| 约束 | 环境变量依赖 | 生产环境需正确配置 `CREDENTIAL_ENCRYPTION_KEY`（用于 Webhook Secret 加解密）与 `PUBLIC_BASE_URL`（用于拼装入站 Webhook URL） |
| 约束 | 生产 `autoIndex = false` | 新增集合与复合/部分/TTL 索引均须在实现阶段通过幂等启动迁移脚本创建 |

---

## 7. 非功能需求

### 7.1 性能与容量

- **Cron 调度吞吐与延迟**：30s 扫描周期，单批最多拉取 50 条到期触发器，单副本批内受控并发（默认 5），到期扫描完全由部分索引 `idx_automation_triggers_cron_due` 覆盖，单次扫描毫秒级完成。
- **Webhook 入站延迟**：单次请求路径仅含 1 次 MongoDB 主键查询 + 1 次 Redis Lua 限流 + 最多 2 次 Redis `SET NX`（去重/冷却）+ 内存级模板渲染与异步派发调用；目标 P95 < 500ms（控制器离线或慢响应按目标派发自身超时收敛）。
- **存储有界**：`automationruns` 配置 30 天 TTL 自动过期，分页查询走复合覆盖索引 `{tenantId, workspaceId, triggerId, createdAt: -1, _id: -1}`，无全表扫描与内存排序。

### 7.2 安全性

- **加密存储与明文零外泄**：Webhook Secret 由 `crypto.randomBytes(32)` 生成（带可辨识前缀 `zag_whsec_`），AES-256-GCM 密文落库；GraphQL Schema 与出参白名单映射绝不包含密文或明文字段（仅创建/轮换响应单独回传一次）。
- **防探测与防时序侧信道**：签名与令牌校验一律常量时间比较；触发器不存在与验签失败返回完全一致的 `401` 响应体。
- **防 DoS 与写放大**：256 KiB 请求体硬限制 + 单触发器滑动窗口限流 + 限流审计 60s 节流 + Cron ≥ 5 分钟最小间隔。
- **防模板注入与信息泄露**：禁用 `eval` / `Function` / 表达式求值；拦截原型链关键字；`headers.*` 剥离全部鉴权与签名头；禁用 `Valut` 片段；渲染输出硬截断 32,000 字符。
- **防权限漂移**：后台调度与 Webhook 执行前实时复核创建者租户成员资格与非只读权限，防止降权或移出租户后继续通过存量触发器执行操作。

### 7.3 可观测性（遵循 `contracts/observability.md`）

- **结构化日志组件**：
  - `automation-cron`：Cron 扫描轮次（`debug`）、原子抢占与触发结果（`info`）、异常（`error` + `{ err }`）；
  - `automation-webhook`：入站受理结果（`info`，仅记 `triggerId`/`status`/`durationMs`）、鉴权失败/限流（`warn`，不记请求头与载荷）；
  - `automation-executor`：目标派发结果与权限校验失败（`info`/`warn`/`error`）。
- **日志脱敏红线**：
  - 严禁打印 `req.body`、`req.headers`、`webhookSecret`、`renderedPrompt`、原始外部 JSON；
  - 核对唯一裁决面 `contracts/observability.md` §6.1 与单一写方 `packages/observability/src/logger.ts` 中的 `REDACT_PATHS`，确保覆盖 `webhookSecret`、`*.webhookSecret`、`x-zag-signature-256`、`x-gitlab-token`、`linear-signature`、`authorization` 等字段（若需增补共享脱敏路径，须先更新 `contracts/observability.md` 与 `packages/observability/src/logger.ts`，再运行 `node scripts/sync-observability.mjs` 同步至 5 个运行时副本）。
- **链路追踪（OTel）**：
  - Webhook 入站复用 `httpContext()` 自动 SERVER span，并附加低基数属性 `automation.trigger_id`、`automation.kind`、`automation.target_kind`、`automation.run_status`；
  - Cron 调度器不在 30s 空轮询上开 span，仅在成功抢占某条到期触发器开始执行时创建单次执行根 span，经 `runWithLogContext({ tenantId, workspaceId, userId })` 注入日志上下文字段并与下游工作流/会话/通知 Outbox 串联 `traceparent`。

---

## 8. 项目结构

模块级结构（不展开文件级改动与代码步骤，文件级改动由下游「实现方案」节点负责）：

```
z-agent-gear/
├── contracts/
│   ├── automation.graphql                  # 自动化触发器 / 执行记录 / Cron 预览 / 外部预设 GraphQL 契约
│   ├── automation-webhook.md               # 通用 Webhook 入站原始字节 HTTP 契约
│   ├── notification.graphql                # 增量：NotificationCategory 追加 AUTOMATION_FAILED（10 类）
│   ├── notification-webhook.md             # 增量：automation.run.failed 事件与 5 事件/10 类别计数对齐
│   └── observability.md                    # 如增补 REDACT_PATHS 脱敏字段时先改契约
├── packages/observability/                 # 如增补 webhookSecret/签名头 REDACT_PATHS 时改单源并同步各运行时
├── servers/agent-api/                      # AutomationTrigger/AutomationRun 模型与幂等索引迁移；
│                                           # Cron 解析校验器与多副本安全调度器；Webhook 原始字节入站路由；
│                                           # Redis 滑动窗口限流/去重/冷却守卫；安全点路径 + fragment-template 引擎；
│                                           # 四类目标派发器（含 sessionService.create 标题支持与防首条消息覆写、Bot 端口）；
│                                           # GraphQL schema/resolver；NotificationEventPublisher 失败通知入站
├── apps/agent-web/                         # 工作流/自动化导航下的自动化触发器管理页、表单（Cron 5 次预览与外部预设）、
│                                           # 一次性密钥弹窗、测试渲染预览弹窗、执行历史与资源直达、通知偏好 10 类同步
├── docs/product/draft/                     # 本功能 PRD
├── docs/engineering/proposals/             # 本技术提案
└── docs/knowledges/domain/                 # 工作流、渠道集成、术语表、索引与上下文地图同步
```

---

## 9. 测试策略

仅描述质量验证维度，测试矩阵、具体用例清单与测试文件路径由下游「实现方案」节点负责：

- **L1 静态契约与结构防线**：GraphQL 契约与后端手写 schema 双写一致性守卫、前端 `graphql:check` 与 `tsc -b` 静态类型检查、`no-console` 与 `sync-observability.mjs --check` 守卫、UI/UX 静态守卫（零微字号/无硬编码色值）。
- **核心引擎与安全单元测试**：
  - Cron 解析与校验：合法 5 段 + IANA 时区、非法语法/6 段/非法时区拒绝、相邻最小周期 < 5 分钟拦截（含步长与不均匀列表）、DST 切换与未来 5 次带偏移 ISO 8601 计算、2 分钟宽限窗口内执行 vs 超时 0 补发跳过；
  - 模板引擎安全：白名单点路径提取、原型污染键（`__proto__`/`constructor`/`prototype`）拒绝、静态文本 ≤ 4,096 自动分片、`Valut` 片段禁止、`headers.*` 鉴权头剥离、对象/数组 `{{json:...}}` 单次序列化无双重引号、超大报文经预算控制在 32,000 字符安全截断不抛 `fragment template too large`、空模板对四类目标的兜底规则；
  - 验签与密钥安全：`HMAC_SHA256` 三种格式（`SHA256_HEX_PREFIXED`/`HEX`/`BASE64`）与大小写不敏感 hex、`BEARER_TOKEN` 标准头与自定义头（如 `X-Gitlab-Token`）常量时间比对、AES-256-GCM 密文落库与轮换旧密钥立即失效。
- **多副本并发、流量守卫与隔离集成测试（真实 MongoDB + Redis）**：
  - Cron 多副本并发抢占幂等（同一计划时刻仅 1 副本执行）；冷却降级（Redis 不可用）不因抢占自锁；
  - Webhook 入站全链路：原始字节验签（挂于 `express.json()` 前）、防枚举统一 `401`、> 256 KiB 返回 `413`、滑动窗口限流返回 `429` 且 60s 审计节流、幂等窗口去重命中 `SKIPPED_DEDUPE`（派发失败时释放去重键允许重试）、冷却期命中 `SKIPPED_COOLDOWN`（派发失败保留冷却占位）、停用跳过 `SKIPPED_DISABLED`；
  - 多租户与工作区隔离（无 `userId` 集合专属覆盖）：跨租户/跨工作区零可见与零可写、全局工作区 `developer` 只读角色拦截全部写 Mutation 与密钥轮换、后台创建者移出租户/降权后拒绝执行且严禁向已移出成员发送通知（回退通知租户管理员）；
  - 目标派发闭环：批量触发工作流进入 #882 控制器并发队列不超发、`SESSION` 预设标题不被首条入队消息覆写、`WORKGROUP` 正确映射 `receivers` 与 `delivery`、`BOT` 端口正常/降级分支、失败通知经 `NotificationOutbox` 脱敏入队（不含密钥与原始报文）；幂等索引迁移验证。
- **L2 前端单元与真实浏览器验证（Vitest Unit + Browser Mode）**：Cron 实时 5 次预览与错误提示、4 套外部系统预设自动填充、一次性密钥弹窗与轮换交互、测试触发样例报文渲染预览、执行历史与资源直达链接、全局工作区只读态按钮屏蔽、窄视口与超长 URL/JSON 无横向溢出断言。
- **L4 精简全栈 E2E 黄金路径**：按 `frontend-rules.md` 控制为 1~2 条核心闭环（新建 Webhook 触发器 → 获取一次性密钥 → 发送合法签名入站请求 → 查看执行历史并跳转产出工作流/会话）。

---

## 10. 验收标准

- [ ] 技术方案与 PRD 评审通过；
- [ ] 领域模型（`docs/knowledges/domain/**`）已随本方案同步更新；
- [ ] 契约文件（`contracts/automation.graphql`、`contracts/automation-webhook.md`、`contracts/notification.graphql`、`contracts/notification-webhook.md`）在下游实现阶段按本提案 §3 冻结落地；
- [ ] Cron 触发器支持标准 5 段表达式与 IANA 时区，拒绝 < 5 分钟周期，多副本并发扫描不重复触发，超出 2 分钟宽限窗口的停机错过时间点跳过不补发；
- [ ] Webhook 入站支持原始字节 `HMAC_SHA256` 与 `BEARER_TOKEN` 验签、防枚举 `401`、256 KiB 限制、Redis 滑动窗口限流、幂等去重、冷却防抖与安全模板渲染（无 65,536 崩溃、无 JSON 双重编码）；
- [ ] Webhook Secret 加密存库、接口与日志永不泄露明文，支持一次性展示与即时轮换；
- [ ] 四类触发目标（工作流进入 #882 并发排队、新建会话含预设标题防覆写、Workgroup 派发、唤醒 Bot 端口）均闭环验证，触发失败或控制器离线记录 `AutomationRun(FAILED)` 并发出 `AUTOMATION_FAILED` 脱敏通知（创建者失效时仅通知租户管理员）；
- [ ] 全局工作区 `developer` 只读角色无法创建/修改/删除/轮换/测试触发器，且创建者移出/降权后后台执行被拒绝；无 `userId` 工作区集合跨租户/跨工作区隔离验证通过；
- [ ] 前端自动化触发器管理页满足实时 Cron 5 次预览、外部预设、一次性密钥弹窗、测试渲染预览与执行历史直达，且通过 L1/L2 测试与 UI/UX 静态守卫。

---

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261225-cron-webhook-automation.md]]
- 领域模型文档：
  - [[../../knowledges/domain/60-工作流/00-上下文概览.md]]
  - [[../../knowledges/domain/60-工作流/01-聚合与实体.md]]
  - [[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]]
  - [[../../knowledges/domain/D0-渠道集成/01-聚合与实体.md]]
  - [[../../knowledges/domain/02-上下文地图.md]]
  - [[../../knowledges/domain/01-通用语言-术语表.md]]
  - [[../../knowledges/domain/00-领域模型库-索引.md]]
- 既有规范与契约参考：
  - [[../common-rules.md]] / [[../backend-rules.md]] / [[../frontend-rules.md]] / [[../ui-ux-standards.md]]
  - `contracts/fragment-template.md` / `contracts/notification.graphql` / `contracts/notification-webhook.md` / `contracts/observability.md`
  - 关联提案：`docs/engineering/proposals/20261223-feat-controller-workflow-concurrency-queue.md`（#882）
