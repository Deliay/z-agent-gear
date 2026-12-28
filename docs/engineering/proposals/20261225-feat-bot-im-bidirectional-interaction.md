---
description: Bot 绑定 IM 双向交互闭环技术提案（Issue #895 / 父方案 #888 P1-7）：租户级 IM 官方应用接入（Slack Events API/Socket Mode、飞书回调/长连接、QQ 官方机器人 Webhook/WebSocket、个人微信 iLink 扫码长轮询、企业微信智能机器人长连接/回调）、显式 ImUserBinding 账号绑定、BotImChannelBinding 频道路由与个人会话上下文映射、复用 D0 统一通知出站的 IM 渠道适配与原生卡片/短码降级审批闭环、多副本单活连接租约与持久化入站事件箱、Action Token + SessionInteraction CAS 安全不变量
type: Permanent
---

# Bot 绑定 IM 双向交互闭环（Slack / 飞书 / QQ / 微信） - 技术提案

**功能名称**: Bot 绑定 IM 双向交互闭环
**关联 PRD**: [[../../product/draft/20261225-bot-im-bidirectional-interaction.md]]
**关联 Issue**: [Deliay/z-agent-gear#895](https://github.com/Deliay/z-agent-gear/issues/895)（父方案 #888 Phase 2 / P1-7；前置依赖 #889；参考调研 #867 §4.1）
**技术提案版本**: v1.2（澄清：设置中心「IM 集成」管理员接入配置与成员「我的 IM 账号」不是按角色互斥，租户管理员同样可绑定本人 IM 账号）
**创建日期**: 2026-12-25
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261225-bot-im-bidirectional-interaction`
**领域模型影响**: 更新 `docs/knowledges/domain/F0-常驻Bot/00-上下文概览.md`、`docs/knowledges/domain/F0-常驻Bot/01-聚合与实体.md`、`docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`、`docs/knowledges/domain/D0-渠道集成/01-聚合与实体.md`、`docs/knowledges/domain/60-工作流/00-上下文概览.md`、`docs/knowledges/domain/60-工作流/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`、`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/02-上下文地图.md`（随本方案同一分支、同一 PR 提交）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

---

## 1. 概述

### 1.1 背景

#889 已落地平台一等公民常驻 `Bot`（`WORKSPACE` / `PROJECT`、`HOSTED` / `CONTROLLER` 双运行时）与统一会话路由：`openBotSession` 按当前用户个人归属打开/复用 Bot 会话，工具调用逐次以当前用户真实 `WorkspaceContext` 裁决，全局工作区只读拦截已统一到 `assertWorkspaceWritable` 与 `workspace-scope` 插件。

平台同时已具备可复用底座：

- `D0-渠道集成`（#723）：`NotificationOutbox` + `NotificationChannelAdapter` 扩展点（已预留 `SLACK` / `FEISHU`）、Redis Stream 唤醒 + MongoDB 事实源扫描、认领租约、退避重试/死信、`SKIPPED` 终态原因常量、通知偏好（事件开关 / 免打扰 / Web 活跃抑制）；
- `50-会话与交互`：`SessionInteraction` 的 `PENDING` 作答有效期（提问 30 分钟 / 权限审批 15 分钟）与 CAS 收敛 `{interactionId, userId, status:'PENDING', expiresAt>now}`；`SessionReview`、`TodoItem` 与工作流人工节点；
- 原始字节验签入站范式：`routes/github-webhook.ts`、`routes/event-callback.ts`、`routes/automation-webhook.ts` 均挂载于全局 `express.json()` 之前；
- 加密原语：`services/crypto.ts` 基于 `CREDENTIAL_ENCRYPTION_KEY` 的 AES-256-GCM；分布式协调：Redis `SET NX PX` + Lua 安全释放/续租已有范式（#853）；
- 平台现有安全不变量：`resolveWorkspaceContext`、`runWithRequestAuth`、`runWithWorkspace`、全局工作区只读拦截、`applyTenantScope` / `applyWorkspaceScope`。

但 Bot 与外部 IM 之间尚无通道：用户无法在 Slack / 飞书 / QQ / 微信中派任务、追踪进度与完成审批。历史旧方案 #579 / #724 将 IM 直接耦合到底层临时会话，已被关闭重构；本需求以 **「IM 频道 ↔ 常驻 Bot」为统一业务入口**：IM 接入、绑定与入站消息路由归 `F0-常驻Bot`（外部对话通道与 Bot 路由），出站通知与审批卡片复用 `D0-渠道集成`（通知出站与渠道适配器），审批状态机复用 `50-会话与交互`。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 租户级多 IM 官方应用接入 | 新增 `ImAppConnection` 聚合与 `contracts/im-integration.graphql` / `contracts/im-webhook.md`；支持 Slack（Events API / Socket Mode）、飞书（HTTP 回调 / 长连接）、QQ 官方机器人（Webhook / WebSocket Gateway）、个人微信 iLink（扫码授权 + 长轮询）、企业微信（智能机器人 WebSocket 长连接 / 自建应用与机器人回调）；所有凭据 AES-256-GCM 加密落库、永不回读/回显/入日志 |
| G2 | 显式个人账号绑定 | 新增 `ImUserBinding`：一次性绑定码（`/zag link <code>`）、平台 OAuth 回调或微信扫码授权显式绑定；按平台稳定用户标识（Slack `user_id` / 飞书 `open_id` / QQ `openid` / 企业微信 `userid` / 个人微信 `ilink_user_id`）建映射，**禁止**按邮箱、昵称、手机号隐式自动匹配；解绑、重新绑定与未绑定用户引导闭环 |
| G3 | IM 频道 ↔ Bot 路由与个人上下文映射 | 新增 `BotImChannelBinding`（私聊 / 群组 / 频道路由到工作区 Bot 或项目 Bot；公开频道/群聊强制脱敏不可关闭；个人微信一期仅 `DM`；支持应用级默认私聊路由 `channelId="*"`，入站按「启用精确绑定 > 默认 DM」匹配）与 `ImConversationMapping`（原生线程按 `(platform, connectionId, channelId, threadKey, userId)`、无原生线程按活动会话 `conversationKey`，并包含 `userId` 以维持 Bot 会话个人归属）；未绑定频道忽略、未绑定用户仅回引导、同租户无权访问工作区按脱敏无权限响应 |
| G4 | 双向对话与阶段进度回传 | 入站消息经持久化 `ImInboundEvent` 入站箱与 `ImInboundWorker` 异步处理；已绑定成员按真实身份构建工作区上下文，调用既有 `openBotSession` / 发送会话消息链路驱动 Bot；经 `ImConversationProjector` 监听会话事件，按阶段汇总/编辑消息回传进度、产物与最终链接（不逐 Token 刷屏）；个人微信长轮询按成员绑定 `ImUserBinding` 独立持有凭据与单活租约 |
| G5 | 复用 D0 出站实现原生卡片与短码降级审批 | 扩展 `NotificationOutbox.deliveries[].channel` 至 `SLACK` / `FEISHU` / `QQ` / `WECHAT` / `WECOM` 并实现 5 个适配器；权限审批 / Elicitation / 工作流 HUMAN 节点待审批按平台能力渲染 Block Kit、飞书交互式卡片、企业微信 `template_card`、QQ 互动按钮，个人微信及未开通按钮的 QQ 退化为结构化文本 + 短时效一次性短码 + Web 深链；按钮与短码统一使用短时效签名 Action Token / 一次性短码（含 `targetKind`），执行时再次校验绑定用户、工作区上下文并调用共享交互响应服务（`SessionInteraction` CAS → 发布唤醒 → TodoItem 消解 → SSE 推送）或工作流人工节点服务 |
| G6 | 平台投递约束与优雅降级 | QQ 遵循被动回复窗口（`msg_id` + `msg_seq`）与主动消息配额；个人微信出站依赖最近入站消息加密缓存的 `context_token`；缺失/过期/配额耗尽收敛为 `SKIPPED` 并写脱敏原因常量，不重试不刷屏；Web Push / 站内待办兜底保持不变 |
| G7 | 多副本单活与幂等 | 长连接/长轮询经 Redis 分布式租约保证每个接入单活连接；入站事件由 `ImInboundEvent` 唯一键 + Redis 去重保证多副本只处理一次；回调用原始字节验签/解密并在平台时限内快速 ACK（企业微信 5s）；Action Token/短码与 `SessionInteraction` CAS 保证过期与并发重复操作仅一条生效 |
| G8 | 管理界面与 Bot 详情入口 | `apps/agent-web` 设置中心新增「IM 集成」（管理员接入管理 + 成员绑定/扫码/解绑）；Bot 详情页新增「绑定 IM 频道」标签页；遵循三层外壳、字号底线、语义色、溢出防御、只读角色禁用写操作 |

### 1.3 范围

**在范围**

- 契约设计：新增 `contracts/im-integration.graphql`、`contracts/im-webhook.md`；增量扩展 `contracts/notification.graphql`（`NotificationChannelKind` 枚举）、`contracts/notification-webhook.md`（失败/跳过原因口径若涉及对外事件）。
- `servers/agent-api`：
  - 模型与索引：新增 `ImAppConnection`、`ImUserBinding`、`BotImChannelBinding`、`ImConversationMapping`、`ImInboundEvent`；扩展 `NotificationOutbox.deliveries[].channel`；新增 `ImInboundWorker` 与 `ImGatewaySupervisor`。
  - 入站：Slack / 飞书 / QQ / 企业微信 HTTP 回调路由（原始字节、验签/解密、防重放、快速 ACK、事件去重）与 Slack Socket Mode / 飞书长连接 / QQ WebSocket / 企业微信智能机器人 WebSocket / 个人微信 iLink 长轮询网关（Redis 单活租约）。
  - 路由与对话：`ImInboundService`（事件归一化与路由）、`ImUserBindingService`、`ImChannelBindingService`、`ImConversationService`（线程/活动会话映射、`/new`、`/help`、`/zag link <code>`）、`ImReplyService`（阶段进度/消息编辑/最终链接）、`ImConversationProjector`。
  - 出站与审批：`SlackNotificationAdapter` / `FeishuNotificationAdapter` / `QqNotificationAdapter` / `WechatNotificationAdapter` / `WecomNotificationAdapter`；`ImActionService`（Action Token / 短码解析、身份与上下文校验、按 `targetKind` 调用共享交互响应服务 `SessionInteractionResponseService` / 工作流人工节点服务、卡片状态更新/文本回执）；`ImActionTokenService`；`ImPlatformClient` 平台协议适配层。
  - 共享交互响应编排：将现有 GraphQL `todoResolvers` 中「CAS → Redis publish 唤醒 → TodoItem 消解 → 用户级 SSE 推送」下沉为 `SessionInteractionResponseService.respondPermission/respondElicitation`，GraphQL resolver 与 `ImActionService` 共同调用；不新增第二套交互状态机。
  - 工作流 HUMAN 节点待审批通知：`WorkflowEngine` 状态落库后的旁路钩子触发 `workflow.human.pending`（category `WORKFLOW_INTERVENTION`，确定性 `eventId=workflow-human:<instanceId>:<nodeId>:<reworkCount>:<rejectInfo.at ms|0>`），扩展 `NotificationEventEnvelope.data` 增加 `workflowInstanceId` / `nodeId` / `workflowNodeType`，与既有 AI 节点失败 `workflow_intervention`（仅摘要 + 深链，不渲染批准/打回按钮）区分；扩展 `resolveReferenceState` 对 HUMAN 节点待审批状态消解与独立时效窗口；IM 动作调用 `workflowInstanceService.completeHumanNode` / `rejectNode`。
  - OAuth/扫码绑定：平台 OAuth 回调路由（`/api/im/oauth/:connectionId/callback`）、个人微信扫码授权会话、一次性绑定码。
  - Redis 协调与缓存：单活租约、事件去重、入站 Stream 唤醒、短码/扫码/绑定码短时状态、个人微信加密 `context_token`、QQ 被动窗口与配额计数、健康状态。
- `apps/agent-web`：设置中心「IM 集成」（租户管理员「接入配置 / 我的 IM 账号」双页签；普通成员仅「我的 IM 账号」），Bot 详情页「绑定 IM 频道」标签页。
- 领域模型同步：`docs/knowledges/domain/F0-常驻Bot/**`、`D0-渠道集成/**`、索引/术语表/上下文地图。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（由下游「实现方案」节点负责）。
- 非官方逆向/Hook 协议接入；任何绕过各平台官方开放能力/回调/长连接协议的实现。
- 个人微信群聊/频道路由（本期仅私聊 `DM`）；个人微信富媒体/图片/文件发送；IM 内逐 Token 流式刷屏。
- 在 IM 内完成完整评审批注、复杂多字段 Elicitation 表单填写（仅摘要 + 深链至 Web）；Voice / 图片 / 文件等富模态消息处理（本期仅文本与平台交互卡片/按钮）。
- IM Bot 开放平台、Bot 间 IM 对话、跨租户 IM 共享、多租户共用一个 IM 应用凭据。
- 修改 #889 Bot 个人会话归属语义、修改 `SessionInteraction` 状态机字段、修改 D0 既有 Web Push / Webhook 投递语义与通知偏好模型。
- 修改工作流节点状态机、工作组停滞检测算法或 `NotificationOutbox` 既有重试/死信语义。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Platforms["外部 IM 平台（官方合规协议）"]
        SL["Slack<br/>Events API / Socket Mode / Block Kit"]
        FS["飞书 Lark<br/>HTTP 回调 / 长连接 / 交互式卡片"]
        QQ["QQ 官方机器人<br/>Webhook Ed25519 / WebSocket Gateway / 互动按钮"]
        WC["个人微信 iLink<br/>扫码授权 / getupdates 长轮询"]
        WECOM["企业微信<br/>智能机器人 WS / 自建应用与机器人回调 / template_card"]
    end

    subgraph Web["apps/agent-web（React 19 + Apollo v4）"]
        UI1["设置中心 · IM 集成<br/>管理员接入配置 / 成员绑定码 / 扫码 / 解绑"]
        UI2["Bot 详情页 · 绑定 IM 频道<br/>路由绑定 / 脱敏策略 / 连通测试"]
    end

    subgraph AgentAPI["servers/agent-api（多副本 Express v5 + GraphQL-Yoga）"]
        GQL["IM GraphQL Resolver<br/>鉴权 / 租户管理员 / 工作区只读门禁"]
        HOOK["IM 回调路由（express.raw，挂 express.json 之前）<br/>/:connectionId/{slack,feishu,qq,wecom}/events|interactions"]
        GW["ImGatewaySupervisor（长连接 / 长轮询）<br/>Redis 单活租约 + 心跳续租"]
        INBOX["ImInboundService / ImInboundWorker<br/>ImInboundEvent 入站箱（Redis Stream 唤醒 + Mongo 事实源）"]
        ROUTER["ImMessageRouter / ImConversationService<br/>频道绑定路由 / 线程与活动会话映射 / /new"]
        BIND["ImUserBindingService / ImChannelBindingService<br/>显式绑定 / 解绑 / 扫码 / OAuth / 频道绑定"]
        ACT["ImActionService<br/>Action Token / 短码 / 身份+上下文校验 / 卡片更新"]
        PROJ["ImConversationProjector<br/>阶段进度汇总 / 编辑消息 / 最终链接"]
        ADAPT["IM Notification Adapters（D0 扩展）<br/>Slack / Feishu / QQ / WECHAT / WECOM"]
        BOT["复用 F0：BotService / ProjectBotRuntime /<br/>HostedRunner / SessionService / SessionQueuedPrompt"]
        INTER["复用 50：SessionInteractionResponseService<br/>CAS → publish 唤醒 → TodoItem 消解 → SSE"]
        WF["复用 60：WorkflowEngine HUMAN 待审批通知 →<br/>workflowInstanceService.completeHumanNode / rejectNode"]
    end

    subgraph Data["存储与协调"]
        MONGO[("MongoDB<br/>imappconnections / imuserbindings /<br/>botimchannelbindings / imconversationmappings /<br/>iminboundevents / notificationoutbox")]
        REDIS[("Redis<br/>im:gateway:lease / im:dedupe / im:inbound<br/>im:action:code / im:binding-code /<br/>im:wechat:context-token / im:qq:*")]
        CRYPTO["crypto.ts AES-256-GCM<br/>CREDENTIAL_ENCRYPTION_KEY"]
    end

    UI1 -->|GraphQL| GQL
    UI2 -->|GraphQL| GQL
    GQL --> BIND
    GQL --> ADAPT
    GQL --> PROJ

    SL -->|HTTPS Webhook / WebSocket| HOOK
    FS -->|HTTPS Webhook / WebSocket| HOOK
    QQ -->|HTTPS Webhook / WebSocket| HOOK
    WECOM -->|HTTPS 回调 / WebSocket| HOOK
    WC -->|长轮询 getupdates| GW
    SL --> GW
    FS --> GW
    QQ --> GW
    WECOM --> GW

    HOOK -->|验签/解密 + 入站箱| INBOX
    GW -->|归一化事件 + 入站箱| INBOX
    INBOX --> ROUTER
    ROUTER --> BIND
    ROUTER --> BOT
    ROUTER -->|未绑定引导 / /help / /new 回复| PROJ
    PROJ -->|阶段进度/编辑消息| ADAPT
    ADAPT --> Platforms

    ACT --> INTER
    ACT --> WF
    ACT -->|更新原卡片 / 文本回执| ADAPT

    BOT --> MONGO
    BIND --> MONGO
    INBOX --> MONGO
    GW --> REDIS
    INBOX --> REDIS
    ACT --> REDIS
    ADAPT --> MONGO
    BIND --> CRYPTO
    ADAPT --> CRYPTO
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 契约 | GraphQL SDL（新增 `contracts/im-integration.graphql`）、`contracts/im-webhook.md`（入站 HTTP / 长连接 / 交互回调 / 出站约束）、`contracts/notification.graphql` 增量 | 契约文件作为前后端与测试唯一事实源；下游实现阶段按本提案 §3 冻结落地 |
| 后端运行时 | Node.js 24+ / TypeScript strict (ESM) / Express v5 / GraphQL-Yoga / Mongoose / Vitest | 全部在 `agent-api` 进程内实现；新增集合按 `applyTenantScope` + `applyWorkspaceScope` 口径按需挂载 |
| 平台协议 | Node `node:crypto` + `fetch` + WebSocket 客户端（复用已有 `ws` 能力或轻量官方协议实现）；各平台官方开放 API 协议（Slack Web API/Events API/Socket Mode、飞书开放平台、QQ 开放平台、iLink、企业微信） | 验签/解密使用 Node 原生密码学原语：HMAC-SHA256、Ed25519、AES-256-GCM、AES-256-CBC/PKCS7（按平台官方协议）；严禁非官方逆向/Hook |
| 数据持久化 | MongoDB (Mongoose) | 新增 5 集合；索引在实现阶段通过幂等启动迁移脚本创建（生产 `autoIndex=false`） |
| 限流/协调/缓存 | Redis (`ioredis`) | 单活连接租约（SET NX PX + Lua 续租/释放）、事件去重、Stream 入站唤醒、短码/绑定码/扫码短状态、个人微信加密 `context_token`、QQ 窗口与配额计数 |
| 密钥加解密 | 既有 `services/crypto.ts`（`CREDENTIAL_ENCRYPTION_KEY` AES-256-GCM） | 平台凭据集合整体加密字段、个人微信 `context_token` 加密缓存；明文仅调用平台 API 时在内存短暂解密 |
| 审批动作安全 | 短时效签名 Action Token（HMAC-SHA256，独立密钥 `IM_ACTION_TOKEN_SECRET`，缺省由 `CREDENTIAL_ENCRYPTION_KEY` 做域分离派生）+ Redis 短时效一次性短码 | Token 载荷不透明、防篡改；执行时不直接信任载荷，必须复核绑定身份/工作区并走 `SessionInteraction` CAS |
| 复用域能力 | #889 `BotService`/`ProjectBotRuntime`/`HostedRunner`、#723 `NotificationOutbox`/Worker、`SessionInteractionService` + 共享 `SessionInteractionResponseService`（后置编排）、`WorkflowEngine` / `WorkflowInstanceService`、`resolveWorkspaceContext` / `runWithWorkspace` / `runWithRequestAuth` | 不新增第二套会话/待办/审批/通知事实源 |
| 前端 | React 19 / TypeScript / Tailwind v4 / Apollo Client v4 / React Router v7 / lucide-react | 遵循 `ui-ux-standards.md`、四层测试防线（L1 GraphQL Codegen + L2 Vitest Unit/Browser） |
| 可观测性 | pino 结构化日志 + OTel（`packages/observability` 单源） | 遵守 `contracts/observability.md` 字段字典与 `REDACT_PATHS`；凭据/正文/令牌/原始报文禁入日志 |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph Ingress["入口层"]
        H["IM 回调路由<br/>(raw body)"]
        G["ImGatewaySupervisor<br/>(长连接/长轮询)"]
        R["IM GraphQL Resolver"]
    end
    subgraph Core["IM 集成核心（F0 扩展）"]
        S1[ImInboundService]
        S2[ImMessageRouter]
        S3[ImConversationService]
        S4[ImUserBindingService]
        S5[ImChannelBindingService]
        S6[ImReplyService]
        S7[ImConversationProjector]
        S8[ImActionService]
        S9[ImActionTokenService]
    end
    subgraph PlatformAbs["平台适配层"]
        P1[ImPlatformClient<br/>Slack / Feishu / QQ / WeChat / WeCom]
        P2[ImNotificationAdapters<br/>D0 渠道适配器]
        P3[ImVerifier<br/>各平台验签/解密]
    end
    subgraph Reuse["复用域服务"]
        B1[BotService / ProjectBotRuntime]
        B2[SessionService / SessionQueuedPrompt]
        B3[SessionInteractionResponseService<br/>CAS → publish → TodoItem 消解 → SSE]
        B4[NotificationOutbox / Worker]
        B5[WorkflowEngine / WorkflowInstanceService<br/>HUMAN completeHumanNode / rejectNode / Workgroup]
    end
    H --> P3 --> S1
    G --> S1
    R --> S4 & S5 & S6
    S1 --> S2 --> S3 --> B1 & B2
    S2 --> S4
    S2 --> S5
    S2 --> S6 --> P2
    B2 --> S7 --> S6
    S8 --> P1
    S8 --> S9
    S8 --> B3 & B5
    S8 --> P2
    B4 --> P2
    P2 --> P1
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `ImAppConnectionService` | 租户级应用配置 CRUD、凭据加密/轮换、启停、连通测试、健康状态读取、回调地址生成 | 写操作仅租户 `admin`；凭据整包 AES-256-GCM 加密为 `credentialsEncrypted`，出参仅 `configuredCredentials: [key]` 与脱敏状态；删除停用后拒绝新事件；**个人微信 `WECHAT(ILINK_POLLING)` 仅启用通道开关（无需管理员扫码/凭据，`credentials: []`），扫码凭据按成员 `ImUserBinding` 独立加密保存** |
| `ImVerifier` / 平台回调路由 | Slack / Feishu / QQ / WeCom 原始字节验签/解密、时间窗/防重放、URL 校验与 challenge/OpCode 13、快速 ACK | 路由必须挂在全局 `express.json()` 之前；`express.raw({ limit: '1mb' })`；企业微信 WXBizMsgCrypt 官方 SHA-1 签名 + AES-256-CBC、飞书 `X-Lark-Signature`（SHA-256(timestamp+nonce+encryptKey+rawBody)）；失败响应不泄露内部细节；请求体永不写入日志 |
| `ImGatewaySupervisor` | Slack Socket Mode / 飞书长连接 / QQ WebSocket Gateway / 企业微信智能机器人 WS / 个人微信 iLink 长轮询的租约单活、连接生命周期、断线重连与心跳 | 连接级模式用 `im:gateway:lease:{connectionId}`，**个人微信按成员绑定用 `im:gateway:lease:wechat:{bindingId}` 独立租约与游标**；Redis `SET NX PX` + 随机 token Lua 续租/安全释放；仅租约持有者建立连接；租约丢失停机重连；连接事件归一化写入入站箱 |
| `ImInboundService` / `ImInboundWorker` | 归一化入站事件落 `ImInboundEvent`（唯一键幂等）、Redis Stream 唤醒、多副本认领租约处理、失败重投与终态收敛 | Mongo 为事实源、Redis Stream 仅唤醒（对齐 D0 通知 Worker 范式）；事件去重；个人微信入站记录命中 `imUserBindingId` 并刷新其加密 `context_token`；未绑定/未路由只产生有限回复或静默忽略 |
| `ImMessageRouter` | 识别指令（`/zag link`、`/new`、`/help`、短码审批指令）、解析频道绑定、判定群聊 `@Bot`、路由到 Bot 会话或 Action 服务 | 私聊匹配优先级：启用的精确 `channelId` 绑定 > 应用级默认 DM（`channelId="*"`）；仅存在已停用精确绑定时不回落默认 DM；同租户已绑定发送者无权访问目标工作区时脱敏无权限回复；拒绝从入站旁路直写 `sessions` / `todoitems` / `sessioninteractions`；所有业务动作经既有服务入口 |
| `ImConversationService` | 维护 `ImConversationMapping`：原生线程线程键 / 无原生线程活动会话键、`/new` 关闭旧映射、按当前用户与 Bot 打开/复用个人会话；Bot 可用性校验（离线/只读/云电脑唤醒/工作区访问权） | 映射键必须包含 `userId`，严格保持 #889 的 Bot 会话个人归属；`/new` 仅关闭当前用户映射并强制 `forceNew`；不同成员绝不共享会话 |
| `ImUserBindingService` | 一次性绑定码生成/消费、OAuth 回调、微信扫码授权会话、绑定查询与解绑、未绑定引导 | 绑定码/扫码状态短时效存 Redis（一次性消费）；只认平台稳定标识 + 显式确认；拒绝邮箱/昵称/手机号匹配；扫码状态只能当前发起用户轮询；个人微信扫码确认后将 `bot_token`/`ilink_bot_id` 加密写入该成员 `ImUserBinding.wechatCredentialEncrypted`，不写租户级接入；同 `ilink_user_id` 已被他人绑定时返回 `IM_BINDING_CONFLICT` |
| `ImChannelBindingService` | Bot ↔ IM 私聊/群组/频道路由绑定 CRUD、唯一性冲突校验、公开频道强制脱敏校验、默认私聊路由、测试消息 | 挂 `assertWorkspaceWritable`；`applyTenantScope` + `applyWorkspaceScope`；个人微信仅 `DM`；`GROUP` / `CHANNEL` 的 `redactSensitiveContent` 强制 `true` 且 `channelId="*"` 仅允许 `DM`（每 `appConnectionId` 至多一个默认 DM）；硬删除（无 `deletedAt`），删除 Bot 时级联清理该 Bot 频道绑定并将映射置 `CLOSED` |
| `ImReplyService` | Bot 侧出站回复抽象：发送文本/卡片、编辑消息、阶段进度消息、最终链接；按平台能力与脱敏策略渲染 | 消息能力矩阵（编辑/交互/线程/长度/频控/配额）；公开频道/群组强制脱敏；编辑优先、不逐 Token；阶段节流与总次数上限 |
| `ImConversationProjector` | 监听映射内 `botSessionId` 的会话事件，归并为阶段进度（开始 / 关键工具执行 / 等待人工 / 完成或失败），驱动回复与最终链接回传 | 复用既有 Redis `session:message` / `session:status` 与 SSE 事件源，不新增会话事实源；仅按映射内会话过滤；低基数节流 |
| `ImActionService` / `ImActionTokenService` | 解析并校验卡片按钮 Action Token 与文本短码；按 `targetKind`（`PERMISSION` / `ELICITATION` / `WORKFLOW_HUMAN`）调用共享 `SessionInteractionResponseService`（CAS → publish → TodoItem 消解 → SSE）或工作流人工节点服务；更新原卡片或发文本回执；过期/重复操作给出明确结果 | Token 短时效签名（不晚于交互 `expiresAt` / 节点当前待审批状态）；短码原子一次性消费；再次校验 `ImUserBinding` 身份、`tenantId`/`workspaceId` 上下文（`SessionInteraction` 经 `Session.findById(interaction.sessionId)` 取 `workspaceId`，工作流取实例 `resourceWorkspaceId`）；工作流人工节点并发幂等由实例锁与节点状态机保证；不新增第二套交互状态机 |
| `ImNotificationAdapters`（D0 扩展） | 5 个 `NotificationChannelAdapter`：将 D0 事件信封按类别渲染为平台卡片/文本 + 深链，处理平台投递约束，返回 `DELIVERED` / `FAILED` / `SKIPPED(reason)` | 复用既有 Outbox 重试/死信/偏好门控；扩展 `DELIVERY_REASONS` 常量并修正 `findTarget` 重试缺目标时按 `im-binding-gone` / `im-connection-disabled` 区分（不误记 `endpoint-gone`）；IM 属人对渠道（受免打扰/在线抑制）；Webhook 恒投递口径不变 |
| 前端 IM 集成模块（`agent-web`） | 设置中心 IM 集成（租户管理员「接入配置 / 我的 IM 账号」双页签；普通成员仅「我的 IM 账号」）与 Bot 详情页「绑定 IM 频道」标签页 | Apollo 按需查询；扫码轮询零卸载；表单草稿保留；只读角色禁用写操作；默认私聊路由入口；UI/UX 规范与溢出防御 |

---

## 3. API 契约设计

### 3.1 新增 `contracts/im-integration.graphql`

```graphql
# IM 双向交互闭环（Issue #895）：租户级应用接入 / 显式账号绑定 / Bot 频道路由 / IM 出站测试
# 唯一契约事实源；后端手写 schema 与前端 GraphQL Codegen 均以此文件为准。
# 错误码与文案白名单（GraphQL 错误逐字透传，未命中收敛 internal error）：
#   Not authenticated / workspace not found / global workspace is read-only /
#   IM_ADMIN_REQUIRED / Im connection not found / IM_INVALID_CONNECTION_MODE /
#   IM_INVALID_CONFIGURATION / im credentials required / im credential key invalid / Im connection not enabled /
#   IM_CONNECTIVITY_TEST_FAILED / IM_LINK_CODE_INVALID / IM_BINDING_NOT_FOUND / IM_BINDING_CONFLICT /
#   BOT_IM_CHANNEL_CONFLICT / Bot not found / IM_WECHAT_DM_ONLY / IM_PUBLIC_CHANNEL_REDACTION_REQUIRED /
#   IM_CHANNEL_ID_INVALID / IM_WORKSPACE_ACCESS_DENIED /
#   im channel binding not found / IM_CHANNEL_TEST_FAILED / IM_QR_AUTH_NOT_FOUND / IM_QR_AUTH_EXPIRED /
#   IM_OAUTH_NOT_SUPPORTED / IM_PLATFORM_MISMATCH / IM_NOT_SUPPORTED

# 说明：JSON scalar 由 contracts/agent-session.graphql 全局声明，本契约复用，不得重复声明 scalar JSON。

enum ImPlatform {
  SLACK
  FEISHU
  QQ
  WECHAT
  WECOM
}

enum ImConnectionMode {
  # Slack
  EVENTS_API
  SOCKET_MODE
  # 飞书 / QQ / 企业微信共用语义按平台校验
  WEBHOOK
  LONG_CONNECTION
  # QQ WebSocket Gateway
  WEBSOCKET
  # 企业微信智能机器人长连接
  WECOM_WS
  # 个人微信 iLink 二维码授权 + getupdates 长轮询
  ILINK_POLLING
}

enum ImConnectionStatus {
  DISABLED
  CONNECTING
  CONNECTED
  DISCONNECTED
  ERROR
}

enum ImChannelRouteType {
  DM
  GROUP
  CHANNEL
}

enum ImBindingMethod {
  LINK_CODE
  OAUTH
  QR
}

enum ImUserBindingStatus {
  ACTIVE
  REVOKED
}

enum WechatQrAuthStatus {
  PENDING
  SCANNED
  CONFIRMED
  EXPIRED
  FAILED
}

# 服务端生成的回调端点（前端禁止自行拼接；purpose 例如 EVENTS / INTERACTIONS / CARD_CALLBACK / OAUTH_CALLBACK）
type ImCallbackEndpoint {
  purpose: String!
  url: String!
}

type ImAppConnection {
  id: ID!
  platform: ImPlatform!
  name: String!
  mode: ImConnectionMode!
  enabled: Boolean!
  # 非敏感公开配置（如 appId / clientId / corpId / agentId 等，按平台白名单校验）
  publicConfig: JSON
  # 已配置的凭据键名列表；仅返回键名，永不返回值/密文（WECHAT 接入为 []——扫码凭据按成员 ImUserBinding 独立保存）
  configuredCredentials: [String!]!
  # 服务端按模式生成的回调地址列表；长连接/长轮询模式为空
  callbackEndpoints: [ImCallbackEndpoint!]!
  # 运行期健康状态（来自共享健康状态存储）
  status: ImConnectionStatus!
  lastEventAt: String
  lastErrorCode: String
  healthUpdatedAt: String
  createdByUserId: ID!
  createdAt: String!
  updatedAt: String!
}

type ImBindableApp {
  appConnectionId: ID!
  platform: ImPlatform!
  name: String!
  mode: ImConnectionMode!
  bindMethods: [ImBindingMethod!]!
}

type ImUserBinding {
  id: ID!
  platform: ImPlatform!
  appConnectionId: ID!
  appName: String!
  # 平台稳定用户标识（Slack user_id / 飞书 open_id / QQ openid / 企业微信 userid / 个人微信 ilink_user_id）
  externalUserId: String!
  displayName: String
  bindMethod: ImBindingMethod!
  status: ImUserBindingStatus!
  # 该绑定是否已持有加密的成员级平台凭据（个人微信 WECHAT：iLink 扫码授权的 bot_token / ilink_bot_id，永不明文返回）
  credentialSet: Boolean!
  boundAt: String!
  lastUsedAt: String
  revokedAt: String
}

type ImLinkCodePayload {
  code: String!
  expiresAt: String!
  # 展示给用户的引导语，如「在对应 IM 机器人私聊中发送 /zag link <code>」
  instruction: String!
  platform: ImPlatform!
  appConnectionId: ID!
}

type WechatQrAuthPayload {
  qrId: ID!
  status: WechatQrAuthStatus!
  # 二维码内容与可直接展示的二维码图片（data URL）；仅 PENDING 阶段返回
  qrContent: String
  qrImageDataUrl: String
  expiresAt: String!
  errorCode: String
}

type ImOAuthStartPayload {
  authorizeUrl: String!
  expiresAt: String!
}

type ImConnectivityTestResult {
  success: Boolean!
  errorCode: String
  errorMessage: String
  durationMs: Int!
}

type ImChannelTestResult {
  success: Boolean!
  errorCode: String
  errorMessage: String
  durationMs: Int!
}

type BotImChannelBinding {
  id: ID!
  botId: ID!
  workspaceId: ID!
  appConnectionId: ID!
  platform: ImPlatform!
  appName: String!
  routeType: ImChannelRouteType!
  # 平台频道 / 群组 / 私聊对象标识（Slack channel id、飞书 chat_id、QQ group_openid/guild channel id、企业微信 chatid、个人微信私聊对象标识）；
  # 特殊值 "*" 表示应用级默认私聊路由（仅 routeType=DM 允许；同一 appConnection 至多一个默认 DM；个人微信推荐使用）
  channelId: String!
  channelName: String
  enabled: Boolean!
  # 脱敏策略：默认 true；GROUP / CHANNEL 强制 true 且服务端拒绝 false
  redactSensitiveContent: Boolean!
  lastMessageAt: String
  createdByUserId: ID!
  createdAt: String!
  updatedAt: String!
}

input ImCredentialInput {
  # 平台凭据键名（如 Slack: botToken / signingSecret / appToken；飞书: appSecret / encryptKey / verificationToken；
  # QQ: appSecret / botSecret；企业微信: corpSecret / token / encodingAesKey；个人微信无手工凭据）
  key: String!
  secret: String!
}

input CreateImAppConnectionInput {
  platform: ImPlatform!
  name: String!
  mode: ImConnectionMode!
  enabled: Boolean = true
  publicConfig: JSON
  # WECHAT(ILINK_POLLING) 仅启用通道开关，允许 credentials: []（禁止管理员写入成员扫码凭据）；其余平台必填
  credentials: [ImCredentialInput!]!
}

input UpdateImAppConnectionInput {
  name: String
  mode: ImConnectionMode
  enabled: Boolean
  publicConfig: JSON
  # 传入即新增/轮换对应键的凭据（旧值立即失效）；未传入的键保持不变
  credentials: [ImCredentialInput!]
}

input UpdateBotImChannelBindingInput {
  # 仅 DM/GROUP/CHANNEL 与频道标识不可通过更新迁移到其他 Bot；Bot 归属创建后不可变
  channelName: String
  enabled: Boolean
  redactSensitiveContent: Boolean
}

input CreateBotImChannelBindingInput {
  appConnectionId: ID!
  routeType: ImChannelRouteType!
  # 精确频道/群组/私聊对象标识；"*" 表示应用级默认私聊路由（仅 routeType=DM 允许，每 appConnection 至多一个）
  channelId: String!
  channelName: String
  enabled: Boolean = true
  redactSensitiveContent: Boolean = true
}

extend type Query {
  "租户级 IM 应用配置列表（仅租户管理员可见；凭据仅返回已配置键名）"
  imAppConnections: [ImAppConnection!]!

  "单条 IM 应用配置（仅租户管理员）"
  imAppConnection(id: ID!): ImAppConnection

  "当前用户可显式绑定的已启用 IM 平台接入（成员视图）"
  imBindableApps: [ImBindableApp!]!

  "本人已绑定与被解绑的 IM 账号（仅本人可见；不返回他人绑定）"
  imUserBindings(platform: ImPlatform): [ImUserBinding!]!

  "指定 Bot 的 IM 频道路由绑定（Bot 所属工作区可见）"
  botImChannelBindings(botId: ID!): [BotImChannelBinding!]!

  "查询本人发起的个人微信扫码授权会话状态（轮询用）"
  wechatQrAuthSession(qrId: ID!): WechatQrAuthPayload!
}

extend type Mutation {
  "创建租户级 IM 应用接入（仅租户管理员；凭据加密落库）"
  createImAppConnection(input: CreateImAppConnectionInput!): ImAppConnection!

  "更新接入配置/启停/轮换凭据（仅租户管理员；凭据永不回读）"
  updateImAppConnection(id: ID!, input: UpdateImAppConnectionInput!): ImAppConnection!

  "删除接入配置（仅租户管理员；删除即停用并入站拒绝，既有频道绑定标记不可用）"
  deleteImAppConnection(id: ID!): Boolean!

  "接入连通性测试（仅租户管理员；按平台验证订阅/握手/发送测试消息，结果脱敏）"
  testImAppConnection(id: ID!, testUserBindingId: ID): ImConnectivityTestResult!

  "生成一次性账号绑定码（当前用户；短时效，仅可用于目标接入平台）"
  generateImUserLinkCode(appConnectionId: ID!): ImLinkCodePayload!

  "解绑本人 IM 账号（仅本人绑定可解绑）"
  revokeImUserBinding(id: ID!): Boolean!

  "开始个人微信扫码授权绑定（仅当前用户；返回二维码与过期时间；确认后凭据加密写入该成员 ImUserBinding 并启动按 bindingId 的长轮询，不写租户级接入凭据）"
  startWechatQrAuth(appConnectionId: ID!): WechatQrAuthPayload!

  "开始平台 OAuth 绑定（平台支持时；返回授权地址，回调完成显式绑定）"
  startImOAuthBinding(appConnectionId: ID!): ImOAuthStartPayload!

  "为指定 Bot 创建 IM 频道路由绑定（Bot 所属工作区可写）"
  createBotImChannelBinding(botId: ID!, input: CreateBotImChannelBindingInput!): BotImChannelBinding!

  "更新频道绑定启停/名称/脱敏策略（公开频道脱敏不可关闭；Bot 归属不可变）"
  updateBotImChannelBinding(id: ID!, input: UpdateBotImChannelBindingInput!): BotImChannelBinding!

  "删除 IM 频道路由绑定（Bot 所属工作区可写）"
  deleteBotImChannelBinding(id: ID!): Boolean!

  "向指定频道绑定发送测试卡片/文本消息（Bot 所属工作区可写）"
  testBotImChannelBinding(id: ID!): ImChannelTestResult!
}
```

**契约口径补充**：

1. `ImAppConnection` 为**租户级**资源：`imAppConnections` / `imAppConnection` / 所有接入写 Mutation 与 `testImAppConnection` 仅允许 `TenantMember.role === 'admin'`；普通成员仅可读 `imBindableApps`（仅返回已启用接入的公开字段）。
2. `JSON` scalar 复用 `contracts/agent-session.graphql` 的全局声明，本契约不重复声明 `scalar JSON`（避免 schema stitching / GraphQL Codegen 冲突）。
3. `publicConfig` 仅存非敏感配置，按平台白名单校验并拒绝未知键；`credentials[].key` 按平台白名单校验，未知键 `im credential key invalid`；所有凭据写入 `credentialsEncrypted`，GraphQL 仅返回 `configuredCredentials` 键名，不返回密文也不返回明文。
4. Credential 键白名单（实现阶段以平台官方要求为准，最小集合）：
   - Slack：`botToken`、`signingSecret`、`appToken`（Socket Mode 必填）；
   - 飞书：`appId`（公开配置）、`appSecret`、`verificationToken`、`encryptKey`（启用加密回调时必填）；
   - QQ：`appId`（公开配置）、`appSecret`、`botSecret`；
   - 企业微信：`corpId` / `agentId`（公开配置）、`corpSecret`、`token`、`encodingAesKey`；
   - 个人微信 iLink：**租户级接入不保存任何手工/扫码凭据**，`createImAppConnection` 允许 `credentials: []`，该接入只作为通道启停与成员绑定入口；每位成员扫码后的 `bot_token` / `ilink_bot_id` / 游标加密保存在自己的 `ImUserBinding.wechatCredentialEncrypted` / `wechatCursor`（永不回显，仅 `ImUserBinding.credentialSet` 暴露是否已授权）。
5. 缓存型健康字段 `status` / `lastEventAt` / `lastErrorCode` / `healthUpdatedAt` 为派生读模型（来自 Redis 健康状态存储），不落权威业务字段；`lastErrorCode` 仅使用脱敏错误分类常量。`WECHAT` 健康状态由活跃成员绑定的轮询网关聚合派生（任一绑定 CONNECTED 即连接态）。
6. `ImAppConnection.delete` 采用软删/停用语义：`deletedAt` 标记并拒绝新入站/出站；唯一索引 `{ tenantId, platform, name }` 使用 `partialFilterExpression: { deletedAt: null }`，允许软删后以同名重建；已存在的 `BotImChannelBinding` 保留但前端显示不可用；用户绑定保留历史，重新创建接入后不会自动恢复绑定。
7. `BotImChannelBinding` 为硬删除（无 `deletedAt`，删除即物理删除）：入站与列表只过滤 `enabled=true`；删除 Bot 时由 `BotService.delete` 级联清理该 Bot 的 `BotImChannelBinding` 并将 `ImConversationMapping` 按 `botId` 置 `CLOSED`（历史会话仍按 #889 规则结束/只读保留）。
8. **默认私聊路由**：`createBotImChannelBinding` 的 `channelId` 允许 `"*"`（仅 `routeType=DM`；`GROUP` / `CHANNEL` 传 `"*"` 返回 `IM_CHANNEL_ID_INVALID`），同一 `(tenantId, appConnectionId, platform, routeType=DM, channelId="*")` 唯一保证至多一个默认 DM Bot；入站匹配规则见 §5.3。个人微信仅 `DM` 且推荐配置 `"*"` 默认私聊路由。
9. **同租户工作区访问权**：`ImUserBinding` 是租户级账号绑定，`BotImChannelBinding` 归属具体普通工作区；同租户已绑定用户无权访问目标 Bot 所属工作区时返回统一脱敏无权限回复（不泄露工作区/Bot 名称与存在性），入站事件记 `SKIPPED(IM_WORKSPACE_ACCESS_DENIED)`。

### 3.2 新增 `contracts/im-webhook.md`（IM 入站与交互回调契约）

#### 3.2.1 通用挂载与原始字节约束

- 所有 IM HTTP 入站路由必须挂载在全局 `express.json()` **之前**，使用 `express.raw({ type: () => true, limit: '1mb' })` 读取原始请求体 `Buffer`；验签/解密必须在原始字节上完成。
- 路径统一携带接入标识：`/api/im/:connectionId/<platform>/<action>`。`:connectionId` 非合法 ObjectId、不存在或已删除/平台不符时，返回统一未授权/未找到响应（不区分原因、不泄露内部信息）。
- 入站日志严禁打印请求体、签名头、验证令牌、加密密钥、明文凭据或消息正文；仅记录脱敏字段（connectionId、platform、eventType、eventId 的哈希/截断、statusCode、durationMs）。

#### 3.2.2 平台回调路由矩阵

| 平台 | 方法/路径（均在 `/api/im/:connectionId` 下） | 验签/解密与防重放 | 事件归一化与幂等键 | 响应语义 |
|---|---|---|---|---|
| Slack Events | `POST /slack/events` | `X-Slack-Signature`（`v0=` HMAC-SHA256 on `v0:timestamp:rawBody`，`signingSecret`）+ `X-Slack-Request-Timestamp` 5 分钟时间窗；URL verification 原样返回 `challenge` | `event_id` 或 `team_id + event_ts`；`retry_num` 不重复消费 | 验签通过后写入入站箱并快速返回 `200`（平台要求 3 秒内）；业务异常不回 5xx 触发重试风暴；验签失败 `401` |
| Slack Interactions | `POST /slack/interactions` | 同一个 `signingSecret` 验签 + 5 分钟时间窗；content-type 为 `application/x-www-form-urlencoded` 时从 `payload` JSON 提取动作 | 动作 token / `trigger_id` + CAS 幂等 | 同步返回原卡片更新（`replace_original` / `response_action` 或 `response_url` 更新）；过期/重复返回明确 toast/卡片更新 |
| 飞书 Events | `POST /feishu/events` | `Verification Token` 校验；配置 `Encrypt Key` 时 AES 解密（官方 `encrypt` 字段）；`url_verification` challenge 原样返回；校验 `X-Lark-Request-Timestamp` + `X-Lark-Request-Nonce` 防重放并验签 `X-Lark-Signature = SHA-256(timestamp + nonce + encryptKey + rawBody)`（含加密回调时按官方规范以原始字节计算） | `event_id` / `uuid` | 快速 `200` ACK；验签/解密/时间窗失败 `401`；业务异步处理 |
| 飞书卡片回调 | `POST /feishu/card-callback` | 同飞书事件验签/解密/时间戳规则（`X-Lark-Signature`） | 回调 `token` / 操作载荷内 Action Token + CAS | 返回更新后的交互式卡片 JSON（已处理/已过期）；非法/过期给 toast 与 Web 深链提示 |
| QQ 官方机器人 | `POST /qq/events` | `X-Signature-Ed25519` + `X-Signature-Timestamp` 对 `timestamp + rawBody` 验签（平台公钥）；支持 `OpCode 13` 回调地址校验并原样回传所需签名/challenge；时间窗防重放 | 事件 `id`；交互回调按 Action Token + CAS | OpCode 13 校验响应按官方协议返回；事件快速 `200/202` ACK；验签失败 `401`；按钮交互回调返回平台要求的更新/提示 |
| 企业微信（自建应用/机器人回调） | `GET /wecom/events`（URL 校验）、`POST /wecom/events` | 按官方 `WXBizMsgCrypt` 规则验签（`msg_signature = SHA-1(sort(token, timestamp, nonce, msg_encrypt))`，原 `dev_msg_signature` 即 SHA-1）+ 时间窗/随机数，AES-256-CBC + PKCS7 解密；`msg_signature`/`timestamp`/`nonce`/`echostr` URL 校验 | `msgid` / 事件唯一标识 | URL 校验按官方协议返回解密后 `echostr`；POST 在 **5 秒内**快速 ACK（官方要求的加密成功响应/空响应），业务异步处理；`template_card` 事件回调走同一路由并更新原卡片 |

> 企业微信与飞书/QQ/微信平台对回调响应体格式有差异（如加密 `success`、空包、JSON 卡片更新），统一由 `ImVerifier` 返回平台专属响应构造器结果，业务层不依赖平台响应格式。

#### 3.2.3 长连接 / 长轮询入站网关

| 平台/模式 | 官方协议要点 | 单活与重连 | 入站归一化 |
|---|---|---|---|
| Slack Socket Mode | `apps.connections.open`（`appToken`）→ WebSocket；`hello` / `events_api` / `interactive` 信封；`ack` 按 envelope id 回执 | Redis 租约独占；断线指数退避重连；收到 `disconnect` 立即重连 | 与 Events API 同型事件；去重键相同 |
| 飞书长连接 | 官方长连接协议（`appId`/`appSecret`）订阅事件与卡片回调 | 同上；心跳/断线重连 | 与 HTTP 回调同型事件；去重键相同 |
| QQ WebSocket Gateway | `Identify` + `Heartbeat`（含 `seq` 与心跳间隔）；`Ready` / 事件分发 / `OpCode 13` 校验 | 同上；鉴权失效时按平台要求重新 `Identify` | 私聊/群聊 `@Bot`/频道事件归一化；交互按钮回调事件同通道 |
| 企业微信智能机器人 WS | `aibot_subscribe` 订阅 + `ping`/`pong` 心跳 | 同上 | 与企业微信回调同型事件 |
| 个人微信 iLink 长轮询 | `ilink/bot/getupdates` 长轮询（**每位成员 `ImUserBinding.wechatCredentialEncrypted` 中的扫码授权凭据**）；按 `wechatCursor` 串行游标避免漏消息与重复消费 | **按 bindingId 独立租约 `im:gateway:lease:wechat:{bindingId}`**（`SET NX PX`，30s/10s 续租）；失败退避后从持久化游标恢复（按平台协议支持范围）；解绑清除凭据与游标并释放租约 | 仅私聊消息；入站事件记录 `imUserBindingId`，同时刷新该绑定的加密 `context_token` |

**网关租约口径**：连接级模式（Slack Socket Mode / 飞书长连接 / QQ WebSocket / 企业微信智能机器人 WS）使用 `im:gateway:lease:{connectionId}`；**个人微信 `WECHAT` 按每位成员绑定的 `bindingId` 独立使用 `im:gateway:lease:wechat:{bindingId}`（每位成员各自持有自己的 iLink 凭据与游标，互不覆盖、互不影响）**。统一以 `SET key token NX PX 30000` 获取；持有者每 10 秒用 Lua compare-and-pexpire 续租；停机时 Lua compare-and-del 释放；续租失败立即关闭本地连接并放弃消费；其他副本在旧租约过期后接管。除个人微信按 `bindingId` 外，连接实例携带 `connectionId`，保证连接与租户接入一一对应。

#### 3.2.4 出站/交互统一动作载荷与错误响应

- 卡片按钮的 `value` 与文本短码均不直接携带业务状态；卡片按钮嵌入短时效签名 **Action Token**（`at` = HMAC-SHA256 签名的 base64url 载荷，包含 `v` / `targetKind`（`PERMISSION` | `ELICITATION` | `WORKFLOW_HUMAN`）/ `interactionId?` / `workflowInstanceId?` / `nodeId?` / `action` / `optionId?` / `reason?`（打回原因仅随动作提交，不放按钮静态载荷）/ `userId` / `tenantId` / `workspaceId` / `bindingId` / `exp` / `nonce`），最大长度受平台按钮 `value` 限制（超出时自动降级为文本短码）。
- Action Token `exp` 不得晚于关联 `SessionInteraction.expiresAt`；对 `WORKFLOW_HUMAN` 不超过节点当前待审批周期对应的通知时效窗口（默认 30 分钟，可配，最长不超过 24h 窗口），默认上限 30 分钟；短码存 Redis `im:action:code:{code}`（响应 `EX` ≤ 剩余有效期），值绑定 `targetKind` / `interactionId?` / `workflowInstanceId?` / `nodeId?` / `userId` / `tenantId` / `workspaceId` / `bindingId` / `platform`；一次有效动作消费后删除；CAS/节点状态未命中（已处理/已过期）同样返回过期/已处理响应，不再改变状态。
- 动作语义按 `targetKind` 分流：
  - `PERMISSION` / `ELICITATION`：调用共享 `SessionInteractionResponseService.respondPermission/respondElicitation`（CAS → Redis `permission:response`/`elicitation:response` publish → `TodoItem` 消解 → 用户级 SSE `session_interaction` 推送）；成功返回已处理卡片/文本回执（含动作结果与后续链接）；
  - `WORKFLOW_HUMAN`：`/approve <code> [text]` / 卡片批准 → `workflowInstanceService.completeHumanNode(userId, workflowInstanceId, nodeId, text ?? null)`；`/reject <code> <reason>`（原因必填）或支持输入原因的平台卡片打回 → `rejectNode(userId, workflowInstanceId, nodeId, reason)`；首节点（`dependsOn` 为空）不渲染打回按钮/不接受打回，服务端按既有错误返回且提示与 Web 深链；节点已不处于待审批状态（已 `DONE`/`REJECT`/`REWORK`/`FAILED` 等）返回「已处理」；并发幂等由工作流实例锁与节点状态机保证，不依赖 `SessionInteraction` CAS。
- 回调/指令解析后的统一动作结果语义：
  - 成功：`SessionInteraction` 写入终态并唤醒 Agent，或工作流节点完成/打回成功；平台返回已处理卡片/文本回执（含动作结果与后续链接）；
  - 已过期：不改库；卡片更新/文本提示「已过期」并附 Web 深链；
  - 已处理（并发/重复/节点状态已变化）：不改库；卡片更新/文本提示「已处理」并附 Web 深链；
  - 非法/篡改/非本人/跨工作区/无工作区访问权：拒绝并给出无效或无权限提示，不泄露交互内容与工作区/Bot 存在性；`lastErrorCode` 仅记录脱敏分类。
- 错误码（入站内部脱敏原因，写日志/Outbox 跳过原因用）：`IM_SIGNATURE_INVALID`、`IM_TIMESTAMP_OUT_OF_WINDOW`、`IM_DECRYPT_FAILED`、`IM_CONNECTION_NOT_FOUND`、`IM_CONNECTION_DISABLED`、`IM_EVENT_DUPLICATE`、`IM_UNBOUND_USER`、`IM_CHANNEL_NOT_BOUND`、`IM_WORKSPACE_ACCESS_DENIED`、`IM_ACTION_TOKEN_INVALID`、`IM_ACTION_TOKEN_EXPIRED`、`IM_ACTION_BINDING_MISMATCH`、`IM_ACTION_WORKSPACE_MISMATCH`、`IM_ACTION_INTERACTION_EXPIRED`、`IM_ACTION_ALREADY_HANDLED`、`IM_WORKFLOW_NODE_NOT_PENDING`、`IM_WORKFLOW_FIRST_NODE_NO_REJECT`、`IM_ACTION_REJECT_REASON_REQUIRED`、`IM_BOT_UNAVAILABLE`、`IM_WORKSPACE_READ_ONLY`。

### 3.3 通知与出站契约增量（`contracts/notification.graphql` / `contracts/notification-webhook.md`）

- **`NotificationChannelKind`** 枚举由 `WEB_PUSH` / `WEBHOOK` 扩展为：
  ```graphql
  enum NotificationChannelKind {
    WEB_PUSH
    WEBHOOK
    SLACK
    FEISHU
    QQ
    WECHAT
    WECOM
  }
  ```
- **`NotificationOutbox.deliveries[].channel`** 同步扩展至上述 7 值（`models/notification-outbox.ts` 与 GraphQL 模板/契约双写守卫同步）。`targetId` 语义扩展：
  - `WEB_PUSH` → `PushSubscription._id`；
  - `WEBHOOK` → `WebhookEndpoint._id`；
  - `SLACK` / `FEISHU` / `QQ` / `WECHAT` / `WECOM` → `ImUserBinding._id`（通知接收用户在该平台上的显式绑定记录，DM 通道目标）。
- **出站扇出**：`NotificationWorker.buildDispatchDeps` 在现有 Push / Webhook 之外读取该 `tenantId + userId` 下 `status=ACTIVE` 的 `ImUserBinding`（且其 `ImAppConnection.enabled=true` 未被软删），为每个可用绑定生成一条 IM delivery；目标在投递/重试时不可用的原因按 `NotificationOutboxService.findTarget` 明确区分：绑定不存在/已解绑/已撤销 → `im-binding-gone`；接入停用/软删 → `im-connection-disabled`（IM 渠道不得落入既有 `endpoint-gone` 兜底），收敛 `SKIPPED`。IM 与 Web Push 同属**人对渠道**：受事件开关、免打扰、Web 活跃抑制与引用消解判定；Webhook 恒投递口径不变。
- **通知事件增量（`workflow.human.pending`）**：
  - 新增 `eventType = "workflow.human.pending"`（category `WORKFLOW_INTERVENTION`），触发源为 `WorkflowEngine` 状态落库后的 best-effort 旁路钩子：HUMAN 节点进入待人工处理状态（`READY`/`RUNNING`，即等待批准，且非 `DONE`/`REJECT`/`REWORK`/`FAILED`）时入队；确定性幂等键 `eventId = "workflow-human:<instanceId>:<nodeId>:<reworkCount>:<rejectInfo.at 毫秒值|0>"`（追加本轮打回时间以区分「打回 → 上游返工 → 人类节点复工再次待审批」的新审批周期，避免 `reworkCount` 未递增时撞旧 eventId）；
  - `NotificationEventEnvelope.data` 扩展可选字段：`workflowInstanceId?: string | null`、`nodeId?: string | null`、`workflowNodeType?: 'HUMAN' | 'AI' | 'FLAG' | null`；`deepLink` 指向 `/workflows/{instanceId}`；
  - **与既有 AI 节点失败介入区分**：现有 `todo.created`（`type=workflow_intervention`，来源 `orchestrator.ts` / `interrupt-retry.ts` 的 `createWorkflowInterventionTodo`）仅用于 AI 节点会话兜底/中断重试失败，IM 侧仅渲染摘要 + Web 深链，**不渲染批准/打回按钮与审批短码**；`workflow.human.pending` 才渲染 HUMAN 节点「批准 / 打回」动作；
  - `NotificationEventEnvelope.data` 扩展同时兼容既有 AI 介入事件：`createWorkflowInterventionTodo` 通过 `NotificationScopeInput`（扩展其可选字段 `workflowInstanceId` / `nodeId` / `workflowNodeType`） 透传可选 `workflowInstanceId` / `nodeId` / `workflowNodeType='AI'`（`enqueueTodoCreated` 写入信封 `data`），供既有 AI 失败提醒展示与深链；**`TodoItem` Mongo schema 不新增字段**（保持 50-会话与交互既有待办结构），AI 事件仍无动作；
  - **消解判定与时效窗口**：扩展 `resolveReferenceState` 处理 `data.workflowInstanceId + data.nodeId`：实例/节点不存在或已删除 → `reference-gone`；节点 `type !== 'HUMAN'` 或实例已归档/完成 → `not-pending`；节点状态不在待审批状态（非 `READY`/`RUNNING`）→ `not-pending`。`INTERACTION_WINDOWS_MS` 保持 `WORKFLOW_INTERVENTION` 的 AI 失败 5 分钟窗口；`workflow.human.pending` 使用独立的 `HUMAN_NODE_NOTIFICATION_WINDOW_MS`（默认 24 小时，可配），用于免打扰顺延后的过期判定；`INTERACTIVE_CATEGORIES` 仍包含 `WORKFLOW_INTERVENTION`（Web Push 高优先级）。相关字段与事件同时在 `contracts/notification.graphql` / `contracts/notification-webhook.md` 增量中声明（对外事件类型 5 → 6 类）。
- **新增 `DELIVERY_REASONS` 常量**（写入 `deliveries[].lastError`，面板不展示原文，日志/测试可读）：
  - `im-binding-gone`（绑定不存在/已解绑/已撤销）
  - `im-connection-disabled`（平台接入停用或删除）
  - `wechat-context-token-missing` / `wechat-context-token-expired`（个人微信无有效会话上下文）
  - `qq-passive-window-expired` / `qq-active-quota-exhausted`（QQ 被动窗口失效或主动配额耗尽）
  - `im-platform-rejected`（平台明确拒绝且不可重试，如消息格式/权限校验失败）
- **出站渲染矩阵**：

| NotificationCategory / 事件 | Slack | 飞书 | 企业微信 | QQ（已开通按钮） | 个人微信 iLink / QQ（无按钮） |
|---|---|---|---|---|---|
| 权限审批 `PERMISSION_REQUEST`（`interactionId`） | Block Kit 按钮：允许一次 / 始终允许 / 拒绝（按 `SessionInteraction.options` 映射） | 交互式卡片按钮（同上，按 options 映射） | `template_card` 按钮（同上） | 互动按钮（同上，按平台按钮上限） | 结构化文本 + `/approve <code>` / `/always <code>` / `/deny <code>` + Web 深链；超平台按钮上限/超长度时同样降级文本 |
| Elicitation `ELICITATION_REQUEST`（`interactionId`） | 交互式卡片：可选项按钮（如单选枚举）+ 接受/拒绝；复杂表单提供 Web 深链 | 同左 | 同左 | 按钮（可选项）或文本编号；无按钮时 `/pick <code> <n>` / `/accept <code>` / `/decline <code>` | 文本 + 选项编号指令 + Web 深链 |
| 工作流 HUMAN 节点待审批 `WORKFLOW_INTERVENTION`（`workflow.human.pending`，`workflowInstanceId`/`nodeId`/`workflowNodeType='HUMAN'`） | 卡片：批准 + 打回（平台支持原因输入时；否则打回走文本 `/reject <code> <原因>`）+ 深链；首节点不渲染打回 | 同左（卡片可带输入框收集原因） | 同左 | 按钮（批准；打回若平台无法收集原因则仅文本短码）/ 文本 + 短码 | 文本 + `/approve <code> [文本]` / `/reject <code> <原因>` + 深链 |
| 工作流 AI 节点失败介入 `WORKFLOW_INTERVENTION`（既有 `todo.created` / `workflow_intervention`） | 摘要 + Web 深链（**不渲染批准/打回按钮与短码**） | 同左 | 同左 | 摘要 + 深链 | 摘要 + 深链 |
| 评审请求 `SESSION_REVIEW_REQUESTED` | 摘要卡片 + 「打开评审」深链按钮（复杂批注仅 Web） | 同左 | 同左 | 摘要 + 深链 | 文本摘要 + Web 深链 |
| 会话状态 / 工作组停滞升级 / 自动化失败等通知 | 摘要文本/卡片 + 深链按钮 | 同左 | 同左 | 摘要 + 深链 | 文本摘要 + Web 深链 |

> 按钮渲染仅暴露该交互实际可选的选项（从 `SessionInteraction.options` / 工作流节点动作解析），不臆造能力；平台按钮数量/字段长度上限截断到编号快捷指令 + 深链。所有通知仍只携带脱敏摘要 + 深链 + 引用 id（保持 D0 隐私面最小化）。

### 3.4 鉴权、多租户与边界

1. **GraphQL 管理面**：
   - `ImAppConnection` 为**租户级**资源（非工作区级）：写路径首行校验当前用户在当前租户的 `TenantMember.role === 'admin'`，否则 `IM_ADMIN_REQUIRED`；读路径除 `imBindableApps` 外同样仅管理员可见完整配置；普通成员仅看到已启用接入的公开名称/平台/绑定方式。
   - `ImUserBinding` 为**用户自有**资源：读写均按 `userOwnedFilter` 口径（`userId + tenantId`），仅本人可见可解绑，不解绑他人；扫码会话绑定 `qrId` 与发起 `userId`，非发起用户轮询返回 `IM_QR_AUTH_NOT_FOUND`（不泄露存在性）；个人微信扫码确认只写当前用户的 `ImUserBinding.wechatCredentialEncrypted`（成员无权写租户级 `ImAppConnection.credentialsEncrypted`）。
   - `BotImChannelBinding` 为**工作区级独占型**资源：挂 `applyTenantScope` + `applyWorkspaceScope`，全部写 Mutation 先 `assertWorkspaceWritable`（全局工作区只读 `global workspace is read-only`）；校验 `bot` 属于当前工作区且可见；应用接入与 Bot 同租户；`GROUP` / `CHANNEL` 的 `redactSensitiveContent=false` 直接拒绝 `IM_PUBLIC_CHANNEL_REDACTION_REQUIRED`；`WECHAT` 仅 `DM`，否则 `IM_WECHAT_DM_ONLY`；`*` 仅 `DM` 允许，否则 `IM_CHANNEL_ID_INVALID`；同一 `(tenantId, appConnectionId, platform, routeType, channelId)` 仅允许一个绑定（因唯一键，`channelId="*"` 每个 `appConnection` 至多一个默认 DM），冲突 `BOT_IM_CHANNEL_CONFLICT`；**硬删除（无 `deletedAt`）**；`BotService.delete` 级联清理该 Bot 的频道绑定并将 `ImConversationMapping` 按 `botId` 置 `CLOSED`。
2. **IM 回调面（无用户 JWT）**：
   - 不依赖用户 JWT 与 `x-workspace-id`；路由在 `runWithWorkspace(undefined)` 下按 `:connectionId` 读取接入配置并解密凭据完成验签/解密；验证通过后以接入的持久化 `tenantId` 为租户边界继续处理。
   - URL 校验 / challenge / `OpCode 13` / `GET echostr` 必须先完成平台官方要求校验再返回，不查业务库；非法连接/验签失败统一拒绝。
   - 入站业务动作**不得直写** `sessions` / `todoitems` / `sessioninteractions`：必须经 `ImMessageRouter` → `ImUserBindingService` 解析真实发送者 `userId` → 同租户工作区访问权校验 → `resolveWorkspaceContext(user, bot.workspaceId)` → `runWithRequestAuth` + `runWithWorkspace` 包裹调用 `BotService` / `ProjectBotRuntime.openBotSession` / `SessionService` / `SessionQueuedPrompt` / `SessionInteractionResponseService` / `WorkflowService`；未绑定用户在任何业务查询前即分流为引导回复。
   - **同租户无权访问目标工作区**：`ImUserBinding` 为租户级，`BotImChannelBinding` 归属具体普通工作区；若发送者已绑定但并非目标 Bot 所属工作区的可见成员（`resolveWorkspaceContext` 解析失败或 `WorkspaceMember`/可见性校验不通过），不执行任务、不打开 Bot 会话、不返回工作区/Bot 名称、管理者或存在性信息，仅回复统一脱敏无权限提示（可引导至工作区切换/联系管理员）；入站事件标 `SKIPPED(IM_WORKSPACE_ACCESS_DENIED)`。
   - 全局工作区只读：`resolveWorkspaceContext` 自然得出 `readOnly=true`；托管 Bot 只读对话维持 #889 放行但写类工具被 `READ_ONLY_WORKSPACE` 拦截；项目 Bot / 控制器 Bot 会话入口返回 `WORKSPACE_READ_ONLY` 时 IM 回复清晰提示 + Web 深链，不落消息。
3. **IM Action 回调面（无用户 JWT）**：
   - 验签/解密通过后仍必须校验 Action Token 签名/时效、`ImUserBinding` 当前 `ACTIVE` 且绑定 `userId` 与 token 一致、token `tenantId` 与目标对象所属租户一致；随后以该 `userId` 还原工作区上下文调用既有响应服务，不得绕过归属/只读/状态机校验。
   - **交互类上下文校验**：`SessionInteraction` 模型无 `workspaceId` 字段（仅 `userId/tenantId/sessionId`）；`ImActionService` 必须按 `interaction.sessionId` 读取 `Session.findById(...)` 取得 `workspaceId`（并确认 `session.userId === interaction.userId` 与 `tenantId` 一致），校验 token `workspaceId` 与 `Session.workspaceId` 一致，再以真实 `userId` + 该 `workspaceId` 调 `resolveWorkspaceContext`（无访问权按脱敏无权限拒绝）；不修改 `SessionInteraction` schema。
   - **工作流人工节点上下文校验**：按 `workflowInstanceId` 读取 `WorkflowInstance` 的 `resourceWorkspaceId`（GraphQL 工作区归属字段；实例 `tenantId` 复核），校验 token `workspaceId` 一致并 `resolveWorkspaceContext(user, resourceWorkspaceId)`；调用 `completeHumanNode` / `rejectNode` 时携带真实用户与工作区上下文（`actorFilter` 生效）。首节点无上游不渲染/不接受打回；节点状态非待审批返回已处理。
   - `PERMISSION` / `ELICITATION` 的 CAS 唯一权威仍是 `SessionInteraction` 的 `{interactionId, userId, status:'PENDING', expiresAt>now}`；`WORKFLOW_HUMAN` 的并发幂等由工作流实例锁（`transitionMutex`/节点状态机）保证；超时/重复返回明确已过期/已处理；不新增第二套状态机或并行写入路径。
   - **交互响应后置编排统一入口**：新增共享 `SessionInteractionResponseService` 封装 `respondPermission/respondElicitation` 的完整链路：`SessionInteractionService` CAS（唯一权威）→ Redis `publish('permission:response' | 'elicitation:response')` 唤醒 Agent → `todoService.markTodoAsResponded`（Elicitation 追加 `markElicitationResolved`）→ `sessionSSEService.pushToUser` 推送 `session_interaction` 事件。现有 GraphQL `todoResolvers` 与 `ImActionService` 共同调用该服务（CAS 未命中保持既有 `Todo item not found or already handled` 语义），确保 IM 审批后 Agent 立即唤醒、站内待办消红、前端 SSE 同步刷新。
4. **多租户与隔离口径**：
   - 新增 5 集合均声明 `userId` + `tenantId`，按规范双注册：`tenant-isolation.test.ts` 断言清单 + `013-tenant-id-backfill.ts` 的 `TENANT_ID_COLLECTIONS`（`applyTenantScope` 注入 `tenantId`）；其中 `BotImChannelBinding` 与 `ImConversationMapping` 含 `workspaceId`，同步挂 `applyWorkspaceScope` 并纳入工作区隔离测试矩阵。
   - `ImAppConnection` / `ImInboundEvent` 的 `userId` 语义 = 接入创建者/所属用户（审计归属与租户隔离键），业务权限不按创建者提权；后台入站始终以真实发送者绑定用户执行。
   - 跨租户/跨工作区：所有查询显式带 `tenantId`（及 `workspaceId` / `botId`），IM 映射键包含 `appConnectionId` 防止不同接入串号；测试覆盖跨租户绑定/频道/入站事件不可见与不可写。

### 3.5 错误码总表（GraphQL 与平台入站）

| 错误码 | 适用接口 | 说明 |
|---|---|---|
| `IM_ADMIN_REQUIRED` | 管理类 Query/Mutation | 非租户管理员访问 IM 应用接入配置/测试 |
| `Im connection not found` | 管理/测试/绑定 | 接入不存在、已删除或跨租户不可见 |
| `IM_INVALID_CONNECTION_MODE` | 创建/更新接入 | 接入模式与平台不匹配（如 Slack 选 `WEBHOOK`） |
| `IM_INVALID_CONFIGURATION` / `im credentials required` / `im credential key invalid` | 创建/更新接入 | 平台必填凭据缺失/键名未知/公开配置非法 |
| `Im connection not enabled` | 生成绑定码/扫码/OAuth/测试 | 接入已停用 |
| `IM_CONNECTIVITY_TEST_FAILED` | `testImAppConnection` | 连通性测试失败（脱敏原因） |
| `IM_LINK_CODE_INVALID` / `IM_BINDING_NOT_FOUND` / `IM_BINDING_CONFLICT` | 绑定流程/解绑 | 绑定码无效/过期/已用；绑定不存在或非本人；同平台 `externalUserId`（如个人微信 `ilink_user_id`）已绑他人 |
| `IM_WECHAT_DM_ONLY` | 创建频道绑定 | 个人微信一期仅支持私聊 |
| `IM_CHANNEL_ID_INVALID` | 创建频道绑定 | `GROUP`/`CHANNEL` 使用 `channelId="*"` 或频道标识格式非法 |
| `IM_PUBLIC_CHANNEL_REDACTION_REQUIRED` | 创建/更新频道绑定 | 公开频道/群组脱敏不可关闭 |
| `BOT_IM_CHANNEL_CONFLICT` | 创建频道绑定 | 同一 IM 会话/默认 DM 已被绑定到其他 Bot 或重复绑定 |
| `IM_CHANNEL_TEST_FAILED` | `testBotImChannelBinding` | 测试消息发送失败（脱敏原因） |
| `IM_WORKSPACE_ACCESS_DENIED` | IM 入站/动作（内部原因码，脱敏回复） | 发送者已绑定但无权访问目标 Bot 所属工作区（不泄露工作区/Bot 存在性） |
| `IM_QR_AUTH_NOT_FOUND` / `IM_QR_AUTH_EXPIRED` | 微信扫码授权 | 扫码会话不存在/非本人/已过期 |
| `IM_OAUTH_NOT_SUPPORTED` / `IM_PLATFORM_MISMATCH` | OAuth 绑定 | 平台不支持 OAuth 或接入不匹配 |
| `WORKSPACE_READ_ONLY`（`global workspace is read-only`） | 频道绑定全部写操作、IM 触发的写类工具/项目 Bot 会话 | 全局工作区 developer 只读拦截 |
| `Bot not found` | 频道绑定 | Bot 不存在或当前工作区不可见（与既有 `contracts/bot.graphql` 文案一致） |
| 入站脱敏原因码（§3.2.4） | 回调/长连接/动作回调 | 只入日志/Outbox `lastError`，不回显给外部平台敏感细节 |

---

## 4. 数据模型

### 4.1 MongoDB 设计（Mongoose）

> 生产 `autoIndex=false`：新增集合全部索引必须在实现阶段通过幂等启动迁移脚本创建（沿用 `052-bot-indexes.ts` 范式）。新增 5 集合均以 `userId + tenantId` 双字段满足 `applyTenantScope` 租户隔离注入；含 `workspaceId` 的两个集合同步 `applyWorkspaceScope`。

#### 集合 1：`imappconnections`（`ImAppConnection`，租户级接入配置）

| 字段 | 类型 | 必填/默认 | 约束/说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键；同时作为回调路径 `:connectionId` |
| `userId` | ObjectId → User | 必填 | 创建者/租户隔离归属键（审计用；不用于提权） |
| `tenantId` | ObjectId → Tenant | 必填 | `applyTenantScope` 注入；租户级隔离 |
| `platform` | String enum `SLACK` / `FEISHU` / `QQ` / `WECHAT` / `WECOM` | 必填，创建后不可变 | 平台 |
| `name` | String | 必填 | trim 后 1~64；租户内同平台唯一 |
| `mode` | String enum `EVENTS_API` / `SOCKET_MODE` / `WEBHOOK` / `LONG_CONNECTION` / `WEBSOCKET` / `WECOM_WS` / `ILINK_POLLING` | 必填 | 按平台校验合法组合；更新模式时需重新验证凭据 |
| `enabled` | Boolean | 默认 `true` | 停用即拒绝新入站与出站投递、释放网关租约 |
| `publicConfig` | Mixed | 默认 `{}` | 非敏感公开配置（appId/clientId/corpId/agentId 等，白名单校验） |
| `credentialsEncrypted` | `{ iv, ciphertext, tag }` | 可空（WECHAT 恒为空；其他平台必填） | AES-256-GCM 密文（`services/crypto.ts`），明文为平台凭据键值 JSON；**永不回读/回显/入日志**；**个人微信凭据不存此处，存于成员 `ImUserBinding.wechatCredentialEncrypted`** |
| `credentialKeys` | `[String]` | 默认 `[]` | 已配置凭据键名（仅键名，供 UI 显示「已配置」；WECHAT 恒为 `[]`） |
| `credentialsUpdatedAt` | Date | 可空 | 最近凭据更新时间 |
| `deletedAt` | Date | 默认 `null` | 软删除时间；查询/入站/出站过滤 `deletedAt: null` |
| `createdAt` / `updatedAt` | Date | timestamps | — |

**索引**：`uniq_im_app_connection_tenant_platform_name` `{ tenantId: 1, platform: 1, name: 1 }` unique，**`partialFilterExpression: { deletedAt: null }`**（软删后允许同名重建）；`{ tenantId: 1, enabled: 1, deletedAt: 1 }`；`{ userId: 1, createdAt: -1 }`。
**WECHAT 接入口径**：`platform=WECHAT` 仅允许 `mode=ILINK_POLLING`，`CreateImAppConnectionInput.credentials` 允许 `[]`；管理员只配置/启停通道，不扫码、不写成员 iLink 凭据；`enabled=false` 时停用所有成员绑定轮询（释放各 `im:gateway:lease:wechat:{bindingId}` 租约）。

#### 集合 2：`imuserbindings`（`ImUserBinding`，显式账号绑定）

| 字段 | 类型 | 必填/默认 | 约束/说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键；同时作为 IM 通知 delivery 的 `targetId` |
| `userId` | ObjectId → User | 必填 | 被绑定的平台用户（业务执行身份，永不提权） |
| `tenantId` | ObjectId → Tenant | 必填 | 租户隔离 |
| `appConnectionId` | ObjectId → ImAppConnection | 必填 | 所属租户级接入 |
| `platform` | String enum 5 平台 | 必填 | 与接入一致（冗余便于查询） |
| `externalUserId` | String | 必填 | 平台稳定用户标识（Slack `user_id` / 飞书 `open_id` / QQ `openid` / 企业微信 `userid` / 个人微信 `ilink_user_id`）；≤256 |
| `displayName` | String | 默认 `null` | 平台展示名快照（仅展示；不用于匹配） |
| `bindMethod` | String enum `LINK_CODE` / `OAUTH` / `QR` | 必填 | 绑定方式 |
| `status` | String enum `ACTIVE` / `REVOKED` | 默认 `ACTIVE` | 解绑置 `REVOKED`；同平台标识重新绑定复用同文档并切回 `ACTIVE` |
| `boundAt` | Date | 必填 | 最近一次显式绑定确认时间 |
| `lastUsedAt` | Date | 默认 `null` | 最近一次通过该绑定的入站/出站活动 |
| `revokedAt` | Date | 默认 `null` | 解绑时间 |
| `wechatCredentialEncrypted` | `{ iv, ciphertext, tag }` | 默认 `null`，仅 `WECHAT` | 成员级 iLink 扫码授权凭据（`bot_token` / `ilink_bot_id` 等）AES-256-GCM 密文（`crypto.ts` / `CREDENTIAL_ENCRYPTION_KEY`）；**永不回读/回显/入日志**；解绑时清空并释放该绑定轮询租约 |
| `wechatCredentialUpdatedAt` | Date | 默认 `null` | 最近扫码/刷新凭据时间 |
| `wechatCursor` | String | 默认 `null` | 个人微信 `ilink/bot/getupdates` 持久化串行游标（按 `bindingId` 续拉，防漏消息与重复消费） |
| `createdAt` / `updatedAt` | Date | timestamps | — |

**索引**：`uniq_im_user_binding_external` `{ tenantId: 1, appConnectionId: 1, platform: 1, externalUserId: 1 }` unique（全局标识唯一映射；重新绑定更新 `userId` 归属与 `status`）；`{ tenantId: 1, userId: 1, status: 1, platform: 1 }`（出站扇出与用户绑定列表）；`{ appConnectionId: 1, status: 1, platform: 1 }`（WECHAT 轮询网关枚举 `status=ACTIVE && wechatCredentialEncrypted != null` 的绑定）。
**口径**：无任何按 email / name / phone 的字段或查询；`userId` 只能由显式绑定码/扫码/OAuth 流程写入；个人微信扫码仅能写当前发起 `userId` 的 `ImUserBinding.wechatCredentialEncrypted`，同 `externalUserId` 已为他人 `ACTIVE` 绑定时拒绝 `IM_BINDING_CONFLICT`（需先解绑）；GraphQL 仅暴露 `credentialSet`。

#### 集合 3：`botimchannelbindings`（`BotImChannelBinding`，Bot ↔ IM 路由绑定）

| 字段 | 类型 | 必填/默认 | 约束/说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键 |
| `userId` | ObjectId → User | 必填 | 创建者（审计与租户隔离键） |
| `tenantId` | ObjectId → Tenant | 必填 | 租户隔离 |
| `workspaceId` | ObjectId → Workspace | 必填 | `applyWorkspaceScope` 独占型工作区归属 |
| `botId` | ObjectId → Bot | 必填，创建后不可变 | 目标工作区 Bot / 项目 Bot（必须属于当前工作区） |
| `appConnectionId` | ObjectId → ImAppConnection | 必填 | 所属接入（同租户、已启用） |
| `platform` | String enum 5 平台 | 必填 | 与接入一致 |
| `routeType` | String enum `DM` / `GROUP` / `CHANNEL` | 必填 | 个人微信仅允许 `DM` |
| `channelId` | String | 必填（≤256） | 平台会话/频道/私聊对象标识；`"*"` 仅 `DM` 允许，表示应用级默认私聊路由（每个 `appConnectionId` 至多一个默认 DM，个人微信推荐使用）；`GROUP`/`CHANNEL` 传 `"*"` 拒绝 `IM_CHANNEL_ID_INVALID` |
| `channelName` | String | 默认 `null` | 展示名快照（编辑可改）；≤256 |
| `enabled` | Boolean | 默认 `true` | 停用后该频道消息不路由到 Bot |
| `redactSensitiveContent` | Boolean | 默认 `true` | 脱敏策略；`GROUP` / `CHANNEL` 强制 `true` 不可关闭；私聊可设 `false` |
| `lastMessageAt` | Date | 默认 `null` | 最近一次路由到该绑定的入站消息时间（只读展示） |
| `createdAt` / `updatedAt` | Date | timestamps | — |

**索引**：`uniq_bot_im_channel_binding_route` `{ tenantId: 1, appConnectionId: 1, platform: 1, routeType: 1, channelId: 1 }` unique（唯一路由，防歧义；同时约束每个 `appConnection` 至多一个默认 DM `channelId="*"`）；`{ workspaceId: 1, botId: 1 }`（Bot 详情页列表）；`{ appConnectionId: 1, enabled: 1 }`（入站路由查询）。
**删除与级联**：硬删除（无 `deletedAt`）；`BotService.delete` 删除 Bot 时级联 `deleteMany` 该 `botId` 的频道绑定，并将 `ImConversationMapping`（该 `botId`）置 `status='CLOSED'`（会话按 #889 删除语义结束并保留只读历史）。

#### 集合 4：`imconversationmappings`（`ImConversationMapping`，IM 会话 ↔ 个人 Bot 会话映射）

| 字段 | 类型 | 必填/默认 | 约束/说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键 |
| `userId` | ObjectId → User | 必填 | 发起成员（映射与 Bot 会话均按个人独立；群内不同成员各自独立映射） |
| `tenantId` | ObjectId → Tenant | 必填 | 租户隔离 |
| `workspaceId` | ObjectId → Workspace | 必填 | Bot 所属工作区（`applyWorkspaceScope`） |
| `appConnectionId` | ObjectId → ImAppConnection | 必填 | 接入 |
| `platform` | String enum 5 平台 | 必填 | 平台 |
| `channelBindingId` | ObjectId → BotImChannelBinding | 必填 | 命中的频道路由绑定 |
| `botId` | ObjectId → Bot | 必填 | 目标 Bot（与绑定一致） |
| `routeType` | String enum `DM` / `GROUP` / `CHANNEL` | 必填 | 路由类型 |
| `channelId` | String | 必填 | 平台会话/频道/私聊对象 |
| `threadKey` | String | 默认 `null` | 原生线程键（Slack `thread_ts`、飞书线程 id、QQ 频道线程键）；无原生线程为 `null` |
| `conversationKey` | String | 必填 | 会话隔离键：原生线程 = `threadKey`；无原生线程 = 平台活动会话键（如 `channelId + 用户/对端会话标识`） |
| `botSessionId` | ObjectId → Session | 必填 | 当前映射的个人 Bot 会话（`Session.userId === userId`、`Session.botId === botId`） |
| `status` | String enum `ACTIVE` / `CLOSED` | 默认 `ACTIVE` | `/new` 将旧映射置 `CLOSED`，下次消息新建映射/会话 |
| `lastInboundAt` / `lastOutboundAt` | Date | 默认 `null` | 最近活动时间 |
| `createdAt` / `updatedAt` | Date | timestamps | — |

**索引**：`idx_im_conversation_active` `{ tenantId: 1, appConnectionId: 1, platform: 1, channelId: 1, threadKey: 1, userId: 1, status: 1 }`（按最近 `updatedAt` 取当前 `ACTIVE` 映射）；`{ botSessionId: 1, status: 1 }`（`ImConversationProjector` 按会话过滤）；`{ workspaceId: 1, updatedAt: -1 }`。
**口径**：映射键必须包含 `userId`；禁止跨成员共享 `botSessionId`；`/new` 仅影响当前用户的当前会话；旧映射保留 `CLOSED` 用于审计/防复用。

#### 集合 5：`iminboundevents`（`ImInboundEvent`，入站事件箱 + 去重）

| 字段 | 类型 | 必填/默认 | 约束/说明 |
|---|---|---|---|
| `_id` | ObjectId | 自动 | 主键 |
| `userId` | ObjectId → User | 必填 | 接入创建者（租户隔离归属键；业务执行仍按发送者绑定身份） |
| `tenantId` | ObjectId → Tenant | 必填 | 租户隔离 |
| `appConnectionId` | ObjectId → ImAppConnection | 必填 | 接入 |
| `imUserBindingId` | ObjectId → ImUserBinding | 默认 `null` | 事件入箱时已确定的发送者绑定（个人微信长轮询按 `bindingId` 来源直接写入；其他平台可空，由 Worker 按 payload 外部标识查 `ImUserBinding` 解析） |
| `platform` | String enum 5 平台 | 必填 | 平台 |
| `externalEventId` | String | 必填 | 平台事件唯一标识（Slack event_id/retry 标识、飞书 event_id、QQ event id、企业微信 msgid、长连接/长轮询归一化事件 id）；≤256 |
| `eventKind` | String enum `MESSAGE` / `ACTION_CALLBACK` / `CHALLENGE` / `OTHER` | 必填 | 事件类别（challenge 通常同步返回不入箱） |
| `payload` | Mixed | 必填 | 归一化最小载荷：平台、发送者外部标识、channelId、threadKey、文本/动作 token 等；**≤64KB，永不入日志**；为非业务原始报文快照 |
| `status` | String enum `PENDING` / `PROCESSING` / `DONE` / `FAILED` / `SKIPPED` / `DEAD_LETTER` | 默认 `PENDING` | 处理状态（重试达上限收敛 `DEAD_LETTER`） |
| `attempts` | Number | 默认 `0` | 处理尝试次数 |
| `nextRetryAt` | Date | 必填 | 事实源调度游标 |
| `claimedAt` / `claimedBy` | Date / String | 可空 | 多副本认领租约（对齐 Outbox） |
| `lastErrorCode` | String | 默认 `null` | 脱敏原因码 |
| `processedAt` | Date | 默认 `null` | 终态时间 |
| `createdAt` | Date | timestamps | TTL 锚点 |

**索引**：`uniq_im_inbound_event_external` `{ tenantId: 1, appConnectionId: 1, platform: 1, externalEventId: 1 }` unique（幂等去重，E11000 回读视为重复）；`{ status: 1, nextRetryAt: 1 }`（Worker 扫描）；TTL 索引 `{ createdAt: 1 }` `expireAfterSeconds: 604800`（7 天，限制敏感载荷驻留）。事件 `payload` 不作为 GraphQL 查询面暴露。

#### 既有集合增量

- **`notificationoutbox`**：`deliveries[].channel` 枚举加入 `SLACK` / `FEISHU` / `QQ` / `WECHAT` / `WECOM`；IM delivery 的 `targetId` 指向 `ImUserBinding._id`（模型仅扩展 enum，不改既有字段/状态机/索引）。`payload`（`NotificationEventEnvelope`）的 `eventType` 新增 `workflow.human.pending`，`data` 增加可选 `workflowInstanceId` / `nodeId` / `workflowNodeType`；`resolveReferenceState` 扩展工作流 HUMAN 节点状态与实例删除/归档消解；`workflow.human.pending` 使用 `HUMAN_NODE_NOTIFICATION_WINDOW_MS`（默认 24h）而非 `WORKFLOW_INTERVENTION` 的 5min；`findTarget` 为 IM 渠道按 `im-binding-gone` / `im-connection-disabled` 区分原因。无需数据迁移（既有文档均不含新渠道/新事件）。
- 既有 `sessions` / `acpmessages` / `sessionqueuedprompts` / `sessioninteractions` / `sessionreviews` / `todoitems` / `workflowinstances` / `bots` 不改结构；`SessionInteraction` 无 `workspaceId` 字段（由 `Session.findById(interaction.sessionId).workspaceId` 关联读取）；IM 只通过服务层读写；`SessionInteractionResponseService` 复用既有 `publish` / `TodoItem` / `sessionSSEService`，不新增集合。

### 4.2 缓存与协调（Redis 键空间）

| Key 模板 | 数据结构 | TTL | 用途与原子语义 | 不可用降级 |
|---|---|---|---|---|
| `im:gateway:lease:{connectionId}` | String(token) | 30s（每 10s 续租） | Slack Socket Mode / 飞书长连接 / QQ WebSocket / 企业微信 WS 的连接级单活租约：`SET NX PX 30000` 获取；Lua compare-and-pexpire 续租、compare-and-del 释放 | 没有有效租约不得建立连接（fail-closed，避免重复消费）；Redis 恢复后自动竞选 |
| `im:gateway:lease:wechat:{bindingId}` | String(token) | 30s（每 10s 续租） | **个人微信按成员绑定独立租约**（每个持有自己 iLink 凭据与游标的 `ImUserBinding` 各自竞选单活）；同一 `bindingId` 仅一个副本长轮询；解绑/停用释放 | 同 fail-closed；不影响其他成员的个人微信绑定 |
| `im:dedupe:{platform}:{connectionId}:{sha256(eventId)}` | String(`"1"`) | 600s（可配） | 入站事件快速去重（`SET NX EX`）；`ImInboundEvent` 唯一索引为持久兜底 | 直接依赖 `ImInboundEvent` 唯一索引去重 |
| `im:inbound` | Stream（字段 `inboundEventId`） | — | 入站事件处理唤醒（at-least-once）；Worker 以 Mongo `ImInboundEvent` 到期扫描为事实源，30s tick 兜底 | Mongo 扫描兜底 |
| `im:action:code:{code}` | String(JSON) | ≤ 交互剩余有效期 / 节点通知窗口（≤30min） | 短时效一次性审批短码：值含 `targetKind`（`PERMISSION`/`ELICITATION`/`WORKFLOW_HUMAN`）/ `interactionId?` / `workflowInstanceId?` / `nodeId?` / `userId` / `tenantId` / `workspaceId` / `bindingId` / `platform` / `actionSet`；消费时原子校验/删除；过期自动失效 | Redis 不可用时短码不可用（卡片按钮仍可用）；不降级为无校验 |
| `im:binding-code:{code}` | String(JSON) | 300s | 一次性账号绑定码：`{userId,tenantId,appConnectionId,platform,expiresAt}`；`GETDEL` 一次性消费 | Redis 不可用时生成失败并提示重试 |
| `im:wechat:qr:{qrId}` | String(JSON) | 300s | 个人微信扫码授权会话：`{userId,tenantId,appConnectionId,status,qrContent,expiresAt,errorCode}`；确认后只在该 `userId` 的 `ImUserBinding` 写入加密凭据与游标并启动按 bindingId 轮询 | 扫码流程不可用；不影响其他绑定方式 |
| `im:oauth:state:{state}` | String(JSON) | 300s | OAuth 绑定 state：`{userId,tenantId,appConnectionId,nonce}`；回调一次性校验/消费 | OAuth 绑定失败并提示重试 |
| `im:wechat:context-token:{bindingId}` | String(密文 JSON) | 默认 7 天（可配；每次入站刷新） | 个人微信 iLink 出站所需 `context_token` 按绑定加密缓存（`crypto.ts` 加密）；解绑删除；缺失/过期映射为 `SKIPPED` 原因；永不入日志 | Redis 不可用即视为无有效上下文 → `SKIPPED` |
| `im:qq:passive:{connectionId}:{chatKey}` | String(JSON) | 按平台被动回复窗口（默认 5min，可配） | 最近入站消息的 `msg_id` 窗口与 `msg_seq` 计数，用于被动回复；窗口失效则尝试主动消息/否则跳过 | 视为窗口失效，不重试风暴 |
| `im:qq:quota:{connectionId}:{yyyyMMdd}` | String(number) | 到次日平台时区零点 | 主动消息每日配额计数（`INCR`，仅主动消息消耗）；超限返回 `SKIPPED(qq-active-quota-exhausted)` | 保守降级为跳过，避免超配额被平台风控 |
| `im:connection:health:{connectionId}` | String(JSON) | 120s（周期刷新） | 健康状态读模型 `{status,lastEventAt,lastErrorCode,updatedAt}`；GraphQL 读取；`WECHAT` 由活跃绑定轮询状态聚合；非权威业务数据 | 读取时回退 `DISABLED` / `DISCONNECTED` 推断并提示健康信息暂不可用 |

**状态与节流补充**：`ImConversationProjector` 的阶段节流计数可存 `im:progress:{botSessionId}:{contextKey}`（String，TTL 1h）控制单任务最小更新间隔与最大消息条数；仅作文档级约定，不改变会话事实源。

---

## 5. 核心技术设计

### 5.1 平台能力抽象与能力矩阵

所有平台统一经 `ImPlatformClient` + `ImVerifier` 适配，能力声明决定渲染与投递行为：

| 平台 | 接入模式 | 入站方式 | 原生线程 | 账号标识 | 原生交互能力 | 编辑/更新消息 | 平台约束与降级 |
|---|---|---|---|---|---|---|---|
| Slack | `EVENTS_API` / `SOCKET_MODE` | Events API / Socket Mode | 是（`thread_ts`） | `user_id` | Block Kit 按钮 + interactions | `chat.update` 编辑/更新原卡片与进度消息 | 3s ACK、事件重试按 `event_id` 去重；签名时间窗 5min；限流退避 |
| 飞书 | `WEBHOOK` / `LONG_CONNECTION` | HTTP 回调 / 长连接 | 是（线程键） | `open_id` | 交互式卡片 + card callback | 消息更新 / 卡片更新 | 支持加密回调（Encrypt Key）与 Verification Token；`X-Lark-Signature` + timestamp/nonce 防重放；快速 ACK |
| QQ 官方机器人 | `WEBHOOK` / `WEBSOCKET` | Webhook Ed25519 + `OpCode 13` / WebSocket Gateway | 频道支持线程；私聊/群聊无原生线程按活动会话 | `openid` | 互动按钮（仅已开通按钮白名单） | 被动回复窗口内可回复原消息（无通用编辑则按阶段有限条数） | 被动回复 `msg_id` + `msg_seq` 窗口、主动消息每日配额；超限跳过不重试；无按钮降级文本 + 短码 |
| 个人微信 iLink | `ILINK_POLLING` | 按成员 `ImUserBinding` 凭据 `ilink/bot/getupdates` 长轮询 + 成员扫码授权 | 否（仅私聊活动会话） | `ilink_user_id` | 无原生按钮（纯文本） | 无编辑能力，仅按阶段有限条数发送 | 租户连接仅通道开关；各成员扫码凭据独立加密存 `ImUserBinding`、按 `bindingId` 单活轮询/游标；出站依赖加密 `context_token`，缺失/过期 → `SKIPPED`；一期仅 `DM`（推荐默认私聊路由 `channelId="*"`）；免企业主体/公网域名 |
| 企业微信 | `WECOM_WS` / `WEBHOOK` | 智能机器人 WS 长连接 / 自建应用与机器人回调 | 否（活动会话映射） | `userid` | `template_card` 更新与按钮回调 | 模板卡片更新 | 回调 5s 内快速 ACK + `msgid` 幂等；`WXBizMsgCrypt` 官方 SHA-1 签名 + AES-256-CBC 解密；单聊/群聊 `@Bot` |

### 5.2 入站事件管线与多副本单活

```mermaid
sequenceDiagram
    participant P as IM 平台
    participant RT as 回调路由 / ImGatewaySupervisor
    participant V as ImVerifier
    participant IN as ImInboundService
    participant DB as iminboundevents
    participant RD as Redis
    participant W as ImInboundWorker
    participant M as ImMessageRouter
    participant B as Bot 服务 / Session 服务

    alt HTTP 回调（Slack/飞书/QQ/企业微信）
        P->>RT: POST /api/im/:connectionId/<platform>/events (raw body)
        RT->>V: 按 connectionId 取接入并解密凭据验签/解密/时间窗
        V-->>RT: 验证结果（URL 校验/challenge/OpCode 13 可直接同步响应）
        RT->>IN: 归一化事件（eventId/type/sender/channel/thread/text/action）
    else 长连接 / 长轮询
        RT->>RD: 竞选租约（连接级 im:gateway:lease:{connectionId}；个人微信按 bindingId 的 im:gateway:lease:wechat:{bindingId}）
        RT->>P: 持有租约建立官方连接 / 按 binding 长轮询
        P-->>RT: 官方事件帧
        RT->>IN: 归一化事件（个人微信附 imUserBindingId）
    end

    IN->>DB: 按 (tenantId, appConnectionId, platform, externalEventId) 唯一写入（E11000 即重复忽略）
    IN->>RD: XADD im:inbound 唤醒（best-effort）
    IN-->>P: 快速 ACK（HTTP 200/202；企业微信 ≤5s；平台专属响应）
    RD->>W: XREADGROUP / 30s 兜底扫描到期 PENDING
    W->>DB: 认领租约 claimDue（多副本安全）
    W->>M: route(event)
    M->>M: 指令识别 / 频道绑定路由 / 用户绑定解析
    alt 未绑定用户
        M->>M: 回复一次性绑定引导（不执行任务）
    else 未绑定频道或非 @Bot 群消息
        M->>M: 忽略（不产生回复/任务）
    else 已绑定有效路由
        M->>B: 构建真实发送者 WorkspaceContext；/new 或复用会话；发送消息/驱动 Bot
        B-->>M: sessionId / 会话状态
        M->>DB: 更新 ImConversationMapping.lastInboundAt；标记 DONE
    end
```

**关键不变量**：
1. **原始字节**：回调路由全部在 `express.json()` 之前，`express.raw` 读取原始体；验签失败/解密失败/连接不存在/已停用统一拒绝且不写业务数据。
2. **幂等**：Redis 去重为快路径，`ImInboundEvent` 唯一索引为持久权威；事件处理可重入（同一 eventId 仅首个成功插入的 Worker 处理）。
3. **快速 ACK**：HTTP 回调在验签通过并写入入站箱后即响应，不在请求线程内执行业务任务（尤其企业微信 5s 与 Slack/飞书/QQ ACK 窗口）；平台专属 challenge/URL 校验同步响应。
4. **单活**：租约不可用时不得连接；续租失败（Lua 校验 token 失败）立即断开连接并停止消费；租约自然过期后其他副本接管。
5. **不旁路写**：入站只调用服务层；不直接写 `sessions` / `todoitems` / `sessioninteractions` / `sessionreviews`。

### 5.3 消息路由、个人上下文映射与 Bot 驱动

```mermaid
flowchart TD
    A[归一化入站消息] --> B{指令? /zag link code / /help / /new / 审批短码}
    B -->|/zag link| C[ImUserBindingService 消费一次性绑定码并显式绑定]
    B -->|/help| D[返回指令说明（含 /new、/zag link、审批快捷指令）]
    B -->|审批短码| E[ImActionService 一次性消费短码 + 校验身份/上下文 + 按 targetKind 调共享交互响应服务 / 工作流人工节点]
    B -->|普通消息| F{路由类型}
    F -->|私聊 DM| G{按 channelId 匹配启用绑定}
    G -->|精确绑定存在且启用| G1[命中精确 Bot]
    G -->|无精确绑定| G2{存在启用的默认 DM 绑定 channelId='*'?}
    G2 -->|是| G3[命中默认 DM Bot]
    G2 -->|否| I[忽略]
    G -->|仅存在已停用精确绑定| I
    F -->|群组/频道| H{消息是否 @Bot?}
    H -->|否| I
    H -->|是| G4{按 channelId 匹配启用 GROUP/CHANNEL 绑定?}
    G4 -->|否| I
    G4 -->|是| G1
    G1 --> J[解析发送者 ImUserBinding（tenantId+appConnectionId+platform+externalUserId）]
    G3 --> J
    J -->|无 ACTIVE 绑定| K[回复一次性绑定引导 + Web 入口；不执行任务]
    J -->|已绑定| WA{有权访问 Bot 所属工作区?}
    WA -->|否| WD[脱敏无权限回复，不泄露工作区/Bot 存在性；事件 SKIPPED IM_WORKSPACE_ACCESS_DENIED]
    WA -->|是| L{指令是否为 /new?}
    L -->|是| M[将当前 userId 的 ACTIVE 映射置 CLOSED；下次新会话]
    L -->|否| N{存在当前 ACTIVE ImConversationMapping?}
    N -->|是| O[复用映射 botSessionId]
    N -->|否| P[以发送者 userId 调 openBotSession（个人归属）]
    P -->|Bot 不可用/只读/唤醒失败| Q[回复清晰提示 + Web 深链；不落消息]
    P -->|成功| R[写 ImConversationMapping ACTIVE]
    O --> S[经 SessionService / SessionQueuedPrompt / HostedRunner 发送消息]
    R --> S
    S --> T[ImConversationProjector 监听该会话事件并阶段化回传]
```

**路由与映射口径**：
- **显式绑定优先**：`ImUserBinding` 是唯一身份映射；不存在按 message sender 的 email/name/phone 匹配逻辑；未绑定用户仅返回引导（可提示在 Web 设置页生成绑定码），不查询 Bot / 会话 / 工作区内容。
- **频道路由唯一与默认私聊**：`(tenantId, appConnectionId, platform, routeType, channelId)` 唯一绑定一个 Bot；全部为硬删除，入站只查 `enabled=true` 绑定。匹配优先级：
  1. `routeType=DM`：先查启用的精确 `channelId` 绑定；若无精确绑定且存在启用的默认 DM 绑定（`channelId="*"`，每 `appConnectionId` 至多一个）则回落默认；若存在精确 `channelId` 绑定但已停用，则按忽略处理、**不回落**默认 DM；精确与默认均未命中则忽略。
  2. `routeType=GROUP` / `CHANNEL`：仅匹配启用的精确 `channelId` 绑定，无默认兜底；群聊/频道还必须 `@Bot`；否则忽略（不回复错误、不创建任务）。
  3. 个人微信 `WECHAT` 仅 `DM`：推荐/实际以默认 DM（`channelId="*"`）承接所有成员私聊；也可为已知 `ilink_user_id` 建精确 DM 覆盖默认路由。
- **同租户工作区访问权（不泄露存在性）**：命中 Bot 后以发送者 `ImUserBinding.userId` + Bot 所属 `workspaceId` 调用 `resolveWorkspaceContext`/成员可见性校验；若同租户已绑定用户并非目标普通工作区可见成员，不打开 Bot、不创建会话、不返回工作区或 Bot 名称/存在性，仅回复统一脱敏无权限提示（可引导切换工作区/联系管理员）；入站事件标 `SKIPPED(IM_WORKSPACE_ACCESS_DENIED)`。
- **个人会话映射**：由于 #889 的 Bot 会话按 `userId` 个人归属（`openBotSession({userId, workspaceId, botId})`），`ImConversationMapping` 的键包含 `userId`，保证同一群内不同成员各自复用自己与该 Bot 的会话，不共享会话、不泄漏彼此对话；映射写入 `botSessionId` 后仍需在每次使用前校验 `Session.userId === binding.userId`，防止污染。默认 DM 绑定的映射 `channelId` 记录实际入站私聊对象（sender/peer），`channelBindingId` 指向默认绑定。
- **线程与活动会话**：原生线程平台使用 `threadKey`（Slack `thread_ts`、飞书线程 id、QQ 频道线程键），同一线程内后续消息复用映射；无原生线程平台（QQ 群/私聊、个人微信、企业微信单聊/群聊）以 `conversationKey` 表示发送者的活动会话（例如 `channelId + senderScope`），默认复用最近 ACTIVE 映射；`/new` 仅关闭当前用户当前会话映射并返回确认提示，下次消息经 `openBotSession(forceNew=true)` 创建新会话。
- **指令**：`/zag link <code>`（任意平台私聊/群内均可识别，必须匹配当前接入与一次性码）、`/new`、`/help`、审批快捷指令 `/approve <code> [text]` / `/always <code>` / `/deny <code>` / `/accept <code>` / `/decline <code>` / `/pick <code> <n>` / `/cancel <code>` / `/reject <code> <reason>`（工作流 HUMAN 打回原因必填；`/approve` 可选文本作为人工节点 input）；未知 `/` 指令回复 `/help` 提示，不触发任务。
- **Bot 驱动**：托管工作区 Bot 走 `openBotSession` + `HostedRunner`（`enqueueTurn` / 既有消息发送入口）；项目 Bot/控制器 Bot 走 `ProjectBotRuntime.openBotSession` + `SessionService` 消息发送（含 `ensureControllerReady` 离线/云电脑唤醒语义）；只读工作区 developer 允许工作区托管 Bot 只读对话，但写类工具被工具注册表层 `READ_ONLY_WORKSPACE` 拦截；项目 Bot/控制器 Bot 会话入口返回 `WORKSPACE_READ_ONLY` 时 IM 回复只读提示 + Web 深链。所有调用包裹 `runWithRequestAuth` / `runWithWorkspace` 真实用户工作区上下文，脱离入站请求 ALS。
- **消息内容安全**：只取文本消息（一期不做富媒体）；入站文本长度按平台限制裁剪并保留最小业务指令；避免把 IM 用户文本当作可信平台指令直接拼接进工具参数以外的系统提示（保持 `SessionService` 已有提示词校验与大小限制）。

### 5.4 出站通知、原生卡片与短码降级审批

```mermaid
sequenceDiagram
    participant SRC as 事件源（Todo/SessionInteraction/Review/Workflow/Workgroup）
    participant NP as NotificationEventPublisher
    participant OB as NotificationOutbox / Worker
    participant BIND as ImUserBinding
    participant AD as IM Adapter（Slack/Feishu/QQ/WECHAT/WECOM）
    participant P as IM 平台
    participant U as 绑定用户
    participant ACT as ImActionService
    participant SI as 共享 SessionInteractionResponseService / 工作流人工节点服务

    SRC->>NP: enqueue(todo.created / workflow.human.pending / session.review.requested / ...)
    NP->>OB: 既有 Outbox（eventId 幂等；workflow-human 确定性键）
    OB->>BIND: 扇出时读取 ACTIVE 绑定 + 启用接入
    OB->>AD: 按 category/平台能力渲染卡片或结构化文本 + 深链（AI 介入仅摘要；HUMAN 待审批可批准/打回）
    AD->>P: 发送卡片（Action Token 嵌入按钮）或文本 + 一次性短码
    U->>P: 点击按钮 / 回复 /approve、/reject <原因> 等
    P->>ACT: 回调 / 入站指令（原始字节验签/解密）
    ACT->>ACT: 校验 Action Token 签名+时效 或 原子消费短码；按 targetKind 校验绑定用户与 tenant/workspace（交互经 Session 取 workspaceId）
    ACT->>SI: 按 targetKind：交互 → 共享响应服务 respondPermission/respondElicitation（CAS→publish→TodoItem→SSE）；HUMAN → completeHumanNode/rejectNode
    SI-->>ACT: 交互 CAS 命中唯一终态 / 工作流节点状态已流转 / 未命中（已过期/已处理）
    ALT 成功
        ACT->>AD: 更新原卡片为已处理 / 发送文本确认（含深链）
        SI-->>SRC: 唤醒 Agent / 推进工作流
    ELSE 过期或已处理
        ACT->>AD: 卡片更新/文本提示「已过期」或「已处理」+ Web 深链
    END
```

**关键设计**：
1. **复用 D0 状态机**：不新增通知状态机；IM adapter 实现 `send(event, recipientConfig) → DeliveryOutcome`，返回 `DELIVERED` / `FAILED`（可重试）/ `SKIPPED` + 原因。`NotificationWorker.planDeliveries` 新增 IM 绑定扇出；`evaluatePushGate` 对 IM 渠道执行与 Web Push 相同的事件开关/免打扰/Web 活跃抑制（IM 与 Web Push 同为「人对渠道」），Webhook 仍恒投递。`resolveReferenceState` 增加对 `workflowInstanceId + nodeId` 的 HUMAN 节点待审批状态消解；`findTarget` 在重试轮次找不到 IM target 时分别返回 `im-binding-gone` / `im-connection-disabled`（不误记 `endpoint-gone`）。
2. **工作流 HUMAN 节点待审批触发与动作边界**：
   - **触发点**：`WorkflowEngine` 在一次 transition/级联落库后的 best-effort 旁路钩子（复用 `onNodesTransitioned` 范式，不阻塞状态机、不抛错）检测到 HUMAN 节点处于待人工处理状态（`READY`/`RUNNING`，非 `DONE`/`REJECT`/`REWORK`/`FAILED`）时，经 `NotificationEventPublisher.enqueue` 入队 `eventType='workflow.human.pending'`（category `WORKFLOW_INTERVENTION`），不创建 `TodoItem`（不改 `todoitems` 既有类型）；确定性幂等键 `workflow-human:<instanceId>:<nodeId>:<reworkCount>:<rejectInfo.at ms|0>`，`data` 携带 `workflowInstanceId` / `nodeId` / `workflowNodeType='HUMAN'`；`deepLink=<FRONTEND_URL>/workflows/<instanceId>`。
   - **与 AI 节点失败介入区分**：既有 `todo.created`（`workflow_intervention`，`createWorkflowInterventionTodo` 来源 AI 节点会话兜底/中断重试失败）仅渲染摘要 + Web 深链，不渲染批准/打回按钮与审批短码；`workflow.human.pending` 才渲染 HUMAN 节点动作（并可在 `data` 携带 `workflowNodeType='AI'` / `workflowInstanceId` / `nodeId` 供既有 AI 事件展示与深链，但无动作）。
   - **消解与窗口**：`resolveReferenceState` 命中 `workflowInstanceId + nodeId` 时：实例不存在/软删/节点不存在 → `reference-gone`；`workflowNodeType`/节点 `type !== 'HUMAN'`、实例归档或已完成、节点状态不在待审批（`READY`/`RUNNING`）→ `not-pending`。`INTERACTION_WINDOWS_MS.WORKFLOW_INTERVENTION` 保持 AI 失败 5 分钟；`workflow.human.pending` 使用 `HUMAN_NODE_NOTIFICATION_WINDOW_MS`（默认 24h，可配）作为免打扰顺延后的过期判定；`INTERACTIVE_CATEGORIES` 仍含 `WORKFLOW_INTERVENTION`。
   - **动作边界**：`/approve <code> [text]` 或卡片批准 → `workflowInstanceService.completeHumanNode(userId, instanceId, nodeId, text ?? null)`；`/reject <code> <reason>`（原因必填，缺原因回使用提示且不落库）或支持输入原因的平台卡片打回 → `rejectNode(userId, instanceId, nodeId, reason)`（`reason` 必填；卡片按钮仅在平台支持卡片表单/弹窗输入原因时渲染，否则不渲染打回按钮、引导文本 `/reject <code> <原因>`）；首节点（`dependsOn` 为空）无上游，不渲染打回按钮/不接受打回，服务端按既有错误提示 + Web 深链；非 HUMAN 节点不渲染动作；节点状态已变化（非待审批）返回已处理；并发幂等由工作流实例锁与节点状态机保证（非 `SessionInteraction` CAS）。动作上下文校验：读取 `WorkflowInstance.resourceWorkspaceId`（GraphQL 工作区归属字段），校验 token `workspaceId` 并 `resolveWorkspaceContext(user, resourceWorkspaceId)`；无工作区访问权返回脱敏无权限提示。
3. **渲染分层**：`ImNotificationRenderer` 按 `category/eventType + platform capability + notification data` 产出统一消息模型；`ImNotificationAdapters` 负责平台协议渲染：
   - Slack：Block Kit（header/section/actions，按钮 `action_id` + `value` = Action Token；`url` 按钮用于深链；打回可经 modal 采集原因）；
   - 飞书：交互式卡片（按钮 `value` 含 Action Token，响应返回更新后的卡片；打回可经卡片输入表单）；
   - 企业微信：`template_card`（按钮 key/payload 含 Action Token；回调事件更新卡片；打回仅在支持输入原因时展示按钮）；
   - QQ：互动按钮（仅 `capabilities.interactiveButtons=true`；按钮载荷受平台长度限制；打回无原因输入则不用按钮，引导文本短码）；
   - 个人微信 iLink：纯文本结构化模板（标题、摘要、动作指令行、Web 深链；≤平台长度限制，多行分段）。
4. **Action Token 与短码**：
   - Token 使用独立 HMAC 密钥（`IM_ACTION_TOKEN_SECRET`；未配置时由 `CREDENTIAL_ENCRYPTION_KEY` 做域分离 HKDF 派生），载荷包含 `v/targetKind/interactionId?/workflowInstanceId?/nodeId?/action/optionId?/userId/tenantId/workspaceId/bindingId/exp/nonce`，base64url 编码；验签常量时间比较；交互 `exp` ≤ `SessionInteraction.expiresAt` 且 ≤30 分钟；`WORKFLOW_HUMAN` `exp` ≤ `HUMAN_NODE_NOTIFICATION_WINDOW_MS` 且默认 ≤30 分钟（不超过 24h）；不存库（无状态），回调后不直接信任 `workspaceId`：以 `interactionId` 读出真实交互并按其 `sessionId` 读取 `Session.workspaceId` 核对，或读取 `WorkflowInstance.resourceWorkspaceId` 核对。
   - 短码为高熵短随机码（如 8~10 位 base32，避免 Markdown 误解析），存 `im:action:code:{code}`；文本指令先校验发送者 `ImUserBinding` 与短码绑定 `userId`/平台/接入一致，再原子消费（一次有效动作后删除；CAS/节点状态未命中同样删除，返回过期/已处理）；`/pick <code> <n>` 校验选项编号在 `SessionInteraction.options` 范围内；`/reject <code> <reason>` 校验原因非空。
   - `ImActionService.execute(actionContext)` 按 `targetKind` 分流：
     - `PERMISSION`：确认 `SessionInteraction.userId === binding.userId`、`kind=PERMISSION`、`tenantId` 与 `Session.workspaceId` 上下文一致，映射到共享 `SessionInteractionResponseService.respondPermission({userId, interactionId, outcome, optionId})`（允许一次/始终允许/拒绝从 `options` 解析真实 `optionId`；无匹配选项时仅渲染可用选项）；
     - `ELICITATION`：同样校验后调共享 `respondElicitation({userId, interactionId, action, values})`（简单选项直接 `values`；复杂表单/`values` 缺失降级 Web 深链，不在 IM 内伪造提交）；
     - `WORKFLOW_HUMAN`：按上文调用工作流人工节点服务（`completeHumanNode` / `rejectNode`）；首节点打回前先拒绝并回提示。
5. **交互响应后置编排共享化**：新增共享服务 `SessionInteractionResponseService`（或等价命名）：
   - `respondPermission(userId, input)`：`SessionInteractionService.respondPermission` CAS（唯一权威）→ `publish('permission:response', {requestId, outcome: {outcome, optionId}})` → `todoService.markTodoAsResponded(requestId, userId)` → `sessionSSEService.pushToUser(userId, {type:'session_interaction', data:{sessionId, interactionId, kind:'PERMISSION', status}})`；
   - `respondElicitation(userId, input)`：CAS → `publish('elicitation:response', {requestId, action, content?: values})` → `markTodoAsResponded` → `markElicitationResolved(requestId, resolution, {userId})` → `pushToUser(kind:'ELICITATION')`；
   - 现有 GraphQL `todoResolvers` 改为委托该共享服务（CAS 未命中保持 `Todo item not found or already handled` 语义）；`ImActionService` 共用同一服务，确保 IM 审批后 Agent 立即唤醒、站内待办消红、Web 端 SSE 刷新；不新增第二套状态机或重复编排。
6. **过期与并发**：
   - 交互类：`SessionInteractionService.casRespond` 的 `{interactionId, userId, status:'PENDING', expiresAt>now}` 为唯一权威；CAS 未命中区分「已过期」（`status=PENDING && expiresAt<=now` 或已 `EXPIRED`）与「已处理」（非 `PENDING`），返回对应卡片更新/文本；同一交互并发操作仅一个 CAS 成功，另一侧收到已处理提示；不额外写 `history`（由既有 CAS 路径记录唯一终态 history）。
   - 工作流人工节点：并发与幂等由工作流实例锁（`transitionMutex` / 实例锁）与节点状态机保证；首个成功流转后其余调用因节点状态非待审批返回已处理（不修改状态）；节点已 `DONE`/`REJECT`/`REWORK`/`FAILED` 或实例归档/删除按已处理/过期提示。
7. **投递约束适配**：
   - QQ：adapter 先尝试在被动回复窗口内回复（依据 `im:qq:passive` 中最近入站 `msg_id` + `msg_seq`），窗口失效则尝试主动消息并原子消耗 `im:qq:quota`；两者都不可用则 `SKIPPED` 原因 `qq-passive-window-expired` / `qq-active-quota-exhausted`；平台明确拒绝格式/权限返回 `SKIPPED(im-platform-rejected)`；网络/5xx 返回 `FAILED` 走既有退避重试。
   - 个人微信 iLink：adapter 读取并解密 `im:wechat:context-token:{bindingId}`（由目标 `ImUserBinding._id` 定位）；不存在 → `SKIPPED(wechat-context-token-missing)`；存在但平台返回过期/失效 → 删除缓存并 `SKIPPED(wechat-context-token-expired)`；仅成功的入站会刷新该绑定加密 `context_token`（TTL 默认 7 天）；无有效上下文时不重试。
   - 绑定失效/目标缺失：`NotificationOutboxService.findTarget` 在找不到 IM target 时区分：`ImUserBinding` 不存在/已 `REVOKED` → `SKIPPED(im-binding-gone)`；接入 `enabled=false` 或 `deletedAt` 非空 → `SKIPPED(im-connection-disabled)`（不落入既有 `endpoint-gone`）；`findTarget` 自身仅负责按 `targetId` 查找绑定与接入，无法区分时仍返回明确 IM 原因。
8. **出站消息内容**：保持 D0 入站即脱敏信封（title/summary/deepLink/data 引用 id）；IM 卡片/文本只多渲染动作按钮/短码与链接，绝不下发代码正文、密钥、完整对话；公开频道/群组的 Bot 回传由 `ImReplyService` 强制摘要 + 链接。Action Token 与短码属于短时效凭证，不写入日志、不写入 Outbox payload（由 adapter 发送时即时生成/写入；若要追踪只记录 `nonce` 哈希或已脱敏 delivery 结果）。

### 5.5 阶段进度回传与消息编辑策略

```mermaid
flowchart LR
    SE["既有会话事件源<br/>session:message / session:status<br/>（Redis pub/sub + SSE）"] --> P["ImConversationProjector"]
    P --> F{"按 botSessionId 命中<br/>ACTIVE ImConversationMapping?"}
    F -->|否| I[忽略]
    F -->|是| A["阶段归并器<br/>开始执行 / 关键工具调用 / 等待人工 / 完成或失败"]
    A --> T{"节流：最小间隔 & 单任务最大消息数"}
    T -->|未到节流点| Q[丢弃中间态/仅更新内存快照]
    T -->|到点| R["ImReplyService.sendProgressSnapshot<br/>支持编辑则更新原消息，否则有限条数发送"]
    A --> D{"会话终态（idle/ended/failed）?"}
    D -->|是| E["回传产物摘要 + PR / 会话深链<br/>公开频道仅摘要 + 链接"]
```

**口径**：
- 一期**不逐 Token 推送**。`ImConversationProjector` 只消费阶段级信号：会话状态变化（`running` / `requires_action` / `idling` / `ended`）、任务完成/失败、工具调用关键完成（仅统计摘要，不下发代码正文/工具参数）；按 `im:progress:{botSessionId}:{contextKey}`（TTL 1h）限制最小更新间隔（如 ≥2s）与单任务最大主动消息数（如 ≤8~12 条，可配）；超出后合并为最终总结；平台无编辑能力时同样受上限约束。
- Slack / 飞书 / 企业微信支持编辑/更新时优先复用同一条进度消息（保留消息 id/平台消息标识，消息标识可按映射/任务存在 Redis 短时缓存或从平台响应保存，不落敏感内容）；QQ / 个人微信仅按阶段有限条数发送（遵守被动窗口/配额）。
- 最终输出始终包含 Web 深链（`<FRONTEND_URL>/sessions/<sessionId>` 或 PR 链接；工作流相关附实例链接）；公开频道/群组强制仅摘要 + 链接；私聊可按绑定脱敏开关决定是否允许完整摘要（仍不包含密钥/凭据/原始平台报文）。
- 只读/离线/唤醒失败/绑定失效等情况在 `ImMessageRouter` 阶段即回复明确提示与深链，不进入投影器，避免静默失败。

### 5.6 显式绑定、OAuth 与个人微信扫码授权

```mermaid
sequenceDiagram
    participant U as 用户（agent-web）
    participant G as GraphQL ImUserBindingService
    participant RD as Redis
    participant I as IM Bot
    participant P as IM 平台

    alt 一次性绑定码
        U->>G: generateImUserLinkCode(appConnectionId)
        G->>RD: SET im:binding-code:{code} (5min, 一次消费)
        G-->>U: code + instruction
        U->>I: /zag link <code>（私聊）
        I->>G: 入站 /zag link -> 原子消费 code，校验接入平台
        G->>G: upsert ImUserBinding(tenantId, appConnectionId, platform, externalUserId) status=ACTIVE
        G-->>I: 绑定成功引导（含解绑/帮助入口）
    else OAuth 绑定（平台支持）
        U->>G: startImOAuthBinding(appConnectionId)
        G->>RD: state（5min，一次消费）
        G-->>U: authorizeUrl
        U->>P: OAuth 授权确认
        P->>G: GET /api/im/oauth/:connectionId/callback?code&state
        G->>G: 校验 state、换取平台身份、upsert ACTIVE ImUserBinding
    else 个人微信扫码授权（按成员绑定，独立凭据）
        Note over U,G: 租户管理员仅创建/启用 WECHAT(ILINK_POLLING) 通道（credentials: []，不扫码、不持成员凭据）
        U->>G: startWechatQrAuth(appConnectionId)（当前成员本人）
        G->>P: 向 iLink/ClawBot 申请登录二维码
        G->>RD: im:wechat:qr:{qrId} status=PENDING（绑定 userId）
        G-->>U: qrImageDataUrl + expiresAt
        P-->>G: 扫码状态变化（平台长轮询/回调）
        G->>RD: status=SCANNED/CONFIRMED/EXPIRED
        U->>G: wechatQrAuthSession(qrId) 轮询（仅发起人）
        G-->>U: 状态；CONFIRMED 时 upsert 当前 userId 的 ImUserBinding（ilink_user_id），将 bot_token/ilink_bot_id 等加密写入该 binding.wechatCredentialEncrypted 并初始化 wechatCursor
        G->>RD: 竞选 im:gateway:lease:wechat:{bindingId} 并由持有副本启动该 binding 的长轮询（不覆盖其他成员凭据）
    end
```

- **禁止隐式匹配**：`ImUserBindingService` 仅接受上述显式流程写入的 `(appConnectionId, platform, externalUserId) → userId`；OAuth 回调验证 `state` 归属与平台返回身份；扫码状态只能由发起用户查询；任何管理接口不提供「按邮箱/手机号搜索绑定」入口。
- **个人微信凭据归属统一口径**：租户级 `ImAppConnection(WECHAT, ILINK_POLLING)` 仅作通道启停/公共配置，`credentialsEncrypted` 为空、`configuredCredentials=[]`；每位成员扫码确认后只在**自己的** `ImUserBinding.wechatCredentialEncrypted` 写入加密的 `bot_token` / `ilink_bot_id` 并维护独立的 `wechatCursor` 与 `im:gateway:lease:wechat:{bindingId}` 租约；成员接口无权写入租户级凭据；多成员扫码互不覆盖、互不中断；同一 `ilink_user_id` 已被他人 `ACTIVE` 绑定（或扫码账号与当前用户其他绑定冲突）返回 `IM_BINDING_CONFLICT`，需先解绑；同一用户重复扫码刷新自己的凭据/游标。解绑时清空该绑定的微信凭据与游标、删除 `im:wechat:context-token:{bindingId}` 并释放租约。
- **绑定码安全**：一次性、短时效（默认 5 分钟）、绑定发起用户与接入；消费失败返回统一无效提示；绑定对象必须处于目标平台接入范围，跨接入不可用；`/zag link` 在绑定频道处理消息之外优先识别，未绑定用户执行 `/zag link` 也要先消费绑定（这是唯一允许未绑定用户产生有效状态变更的指令）。
- **解绑**：`revokeImUserBinding` 校验本人，置 `REVOKED` + `revokedAt`；清空 WECHAT 绑定凭据/游标并释放对应轮询租约；解绑不删除历史会话（Bot 会话仍归原用户个人所有），不自动转绑；后续出站扇出不命中该绑定；同一平台标识再绑定需重新走显式流程并更新 `userId`/`status`/`boundAt`（若当前已绑定他人则需先由原用户解绑，不允许隐式转移）。

### 5.7 前端设计（`apps/agent-web`）

- **设置中心「IM 集成」**：新增 IM 集成分类/分区，**租户管理员以「接入配置 / 我的 IM 账号」两个页签并列承载接入管理与本人账号绑定，不按角色互斥（personal 租户唯一成员恒为 admin，同样可在「我的 IM 账号」绑定本人账号）；普通成员仅渲染「我的 IM 账号」**。接入配置页签按平台选择模式并在表单内提示平台模式与凭据键要求；凭据输入采用密码型控件、提交后只显示「已配置」与最近更新；回调地址由服务端返回并支持一键复制；健康状态用语义状态徽标；`testImAppConnection` 结果内联展示脱敏错误与耗时；删除/轮换需二次确认（尤其更新凭据）。**个人微信（WECHAT / ILINK_POLLING）管理员表单不要求凭据或扫码，仅展示「通道已启用，成员可在设置中心扫码绑定个人微信」说明**。
- **成员绑定**：生成绑定码弹窗展示倒计时与 `/zag link <code>` 引导（可一键复制）；个人微信扫码弹窗轮询状态（遵循 Apollo `loading && !data`、`notifyOnNetworkStatusChange:false`，不卸载弹窗、不丢焦点），绑定成功后展示「凭据已配置」状态；已绑定列表展示平台/应用/标识/绑定时间/最近使用/解绑按钮；解绑二次确认（并提示将停止个人微信轮询）。
- **Bot 详情页「绑定 IM 频道」标签页**：复用 Bot 详情页布局新增 tab；列表展示绑定、启用开关、脱敏徽标、最近活动；新增表单选择已启用接入（仅当前租户管理员启用的平台接入）、路由类型、频道/群组标识与名称、默认私聊选项（`routeType=DM` 时可勾选「默认私聊（所有未单独绑定的私聊）」→ `channelId="*"`；`GROUP`/`CHANNEL` 禁用且服务端拒绝 `*`；`WECHAT` 仅 `DM` 且默认提示勾选默认私聊）、脱敏开关（`GROUP`/`CHANNEL` 固定开启且置灰并提示强制脱敏；`DM` 可配置）；连通测试结果内联；全局只读工作区禁用全部写操作并展示只读胶囊。
- **数据流与 UI/UX 规范**：按需查询，不向 `HOME_OVERVIEW` / `SETTINGS_OVERVIEW` 增加 IM 轮询负担；复用既有组件与语义状态色矩阵；最小字号 12px、时间/耗时 `tabular-nums`、长文本 `min-w-0` + `grid-cols-1` + `whitespace-pre-wrap break-all` 防溢出；暗色模式遵循表面 Token，禁止硬编码白底/散乱色值/原生 Emoji 图标。

---

## 6. 技术决策与依赖约束

### 6.1 关键技术决策

| 决策项 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| **领域模型归属** | 新建独立限界上下文「IM 集成」 | 入站接入/绑定/会话映射归 `F0-常驻Bot`，出站渠道适配归 `D0-渠道集成`，审批状态机复用 `50-会话与交互` | **选项 B** | 对齐 Issue #895「同步更新 D0 与 F0」；IM 是 Bot 的外部对话通道（F0），出站通知属于 D0 渠道抽象；不新增碎片化上下文、不复制审批状态机 |
| **身份绑定方式** | 按邮箱/昵称/手机号自动匹配平台账号；允许任意消息隐式绑定 | 仅显式绑定码（`/zag link <code>`）/ OAuth / 个人微信扫码；未绑定只回引导 | **选项 B** | 杜绝身份误绑与越权；符合 Issue 安全红线；实现上以显式流程为唯一写路径 |
| **Bot 会话与 IM 上下文映射** | 群/频道线程共享一个 Bot 会话（忽略成员差异） | 映射键加入 `userId`，每个绑定成员各自复用/创建个人 Bot 会话 | **选项 B** | 严格遵守 #889 Bot 会话个人归属语义与 `HostedRunner` 二次校验；避免群内成员共享对话上下文与越权 |
| **入站处理方式** | 回调请求线程内同步执行 Bot 任务 | 验签通过即写 `ImInboundEvent` 入站箱并快速 ACK，`ImInboundWorker` 从 Mongo 事实源 + Redis Stream 唤醒异步处理 | **选项 B** | 满足企业微信 5s 与 Slack/飞书/QQ ACK 窗口、防平台重试风暴；Mongo 事实源保证崩溃恢复与多副本幂等；对齐 D0 / #890 工程范式 |
| **长连接多副本协调** | 每个副本都建立连接并依赖事件去重 | Redis 租约单活（仅持有者连接与消费） | **选项 B** | 避免重复拉取/重复事件流与平台限流；租约过期自动接管；Redis 不可用时 fail-closed 不重复消费 |
| **个人微信一期范围与凭据归属** | 同一租户可多成员扫码共用一条接入凭据（后扫码覆盖前者）或管理员扫码代管 | 推荐：租户级 `WECHAT(ILINK_POLLING)` 仅通道开关；每位成员扫码凭据（`bot_token` / `ilink_bot_id`）加密存自己的 `ImUserBinding`，各自游标与 `im:gateway:lease:wechat:{bindingId}` 单活轮询；同 `ilink_user_id` 已绑他人需先解绑 | **选项 B（成员级凭据）** | 消除「多人扫码覆盖租户级凭据导致前者轮询失效」与「成员接口写租户凭据越权」矛盾；成员可独立绑定/解绑/轮换，互不影响；仅私聊 `DM` + 默认私聊路由（`channelId="*"`）覆盖个人微信场景 |
| **私聊（DM）路由配置与匹配** | 每个成员 DM 手工录入 `channelId`（Web 无法获知、个人微信一期仅 DM 无法落地） | 支持应用级默认私聊路由 `channelId="*"`（仅 `DM`；每 `appConnectionId` 至多一个），入站优先级「启用精确 `channelId` > 默认 DM」；仅存在已停用精确绑定时不回落默认；个人微信默认建议 `*` | **选项 B（默认 DM + 精确覆盖）** | 无需管理员知道每个成员的平台私聊 id；满足「个人微信一期仅 DM」可实际配置落地；唯一索引约束避免默认路由歧义 |
| **工作流 HUMAN 节点 IM 审批闭环** | 复用既有 AI 失败介入 `todo.created`/`workflow_intervention` 并硬接按钮；或只发通知不闭环 | 新增 `workflow.human.pending` 事件（category 仍 `WORKFLOW_INTERVENTION`）+ HUMAN 待审批旁路触发源 + 确定性 eventId（含 reworkCount/rejectInfo.at）+ `data.workflowInstanceId/nodeId/workflowNodeType` + 独立 24h 窗口 + 动作经 `completeHumanNode`/`rejectNode`；AI 失败介入仅摘要 + 深链 | **选项 B** | AI 失败介入没有可批准的 HUMAN 节点状态且不能调用 `completeHumanNode`（非 HUMAN 节点会抛错）；区分触发源、载荷、消解判定与动作边界，兼容既有 AI 待办语义 |
| **交互响应后置编排共享化** | `ImActionService` 仅调用 `SessionInteractionService` CAS 落库；或 IM 侧复制 GraphQL resolver 逻辑 | 新增共享 `SessionInteractionResponseService`（CAS → Redis publish 唤醒 → TodoItem 消解 → 用户级 SSE），GraphQL `todoResolvers` 与 `ImActionService` 共用 | **选项 B** | 仅 CAS 落库不会唤醒 Agent/消红待办/同步前端 SSE；共享服务避免两份逻辑漂移，保持既有状态机与错误语义 |
| **审批动作并发与上下文权威** | 所有动作统一按 `SessionInteraction` CAS；或信任 token 中的 workspaceId | 按 `targetKind` 分流：`PERMISSION`/`ELICITATION` 用既有 CAS（经 `Session.findById(interaction.sessionId)` 取 `workspaceId` 复核）；`WORKFLOW_HUMAN` 用工作流实例锁 + 节点状态机（`WorkflowInstance.resourceWorkspaceId` 复核）；无工作区访问权脱敏拒绝 | **选项 B** | 与仓库实际模型一致（`SessionInteraction` 无 `workspaceId` 字段、工作流 HUMAN 节点非 `SessionInteraction`）；不泄露工作区/Bot 存在性 |
| **交互卡片与文本降级** | 仅原生卡片；或所有平台统一文本 | 平台能力矩阵驱动：原生卡片/按钮可用则原生，否则统一结构化文本 + 短码 + Web 深链；按钮超限也降级短码 | **选项 B** | 最大化体验同时覆盖个人微信 iLink、QQ 未开通按钮与平台长度/数量限制；避免维护两套业务逻辑 |
| **进度回传粒度** | 逐 Token 流式刷新（大量编辑/发送） | 阶段级摘要 + 消息编辑优先 + 单任务节流/上限 + 最终链接 | **选项 B** | 避免 IM 限流与 QQ/微信消息配额消耗；满足 PRD「不逐 Token 刷屏」；降低 Outbox/平台调用压力 |
| **QQ / 个人微信投递失败语义** | 无限重试或计入死信 | 明确不可投递（窗口失效/配额耗尽/无有效 `context_token`）→ `SKIPPED` + 脱敏原因，不重试；网络瞬时错误才 `FAILED` 重试 | **选项 B** | 防止重试风暴与配额浪费；保留 Web Push/站内待办兜底；与 D0「SKIPPED 是合法不投终态」口径一致 |
| **个人微信一期范围** | 同时支持私聊与群聊 | 仅私聊 `DM` 路由 + 扫码授权 + 长轮询 | **选项 B** | 对齐 Issue 明确口径与 iLink 官方能力边界；降低不可控群聊能力风险 |
| **公开频道脱敏策略** | 可配置关闭脱敏 | 公开频道/群组强制脱敏不可关闭；私聊可配置 | **选项 B** | 满足「公开频道/群聊强制默认脱敏」不变量，防止敏感代码/密钥在群内泄露 |
| **平台 SDK 依赖** | 引入各平台重量级 SDK | 轻量官方协议适配（`node:crypto` + `fetch` + WebSocket 客户端 + 少量必要协议封装） | **选项 B** | 减少供应链/版本漂移与打包体积；官方协议细节可控、可测试；密钥与验签逻辑集中可审计 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖（已合入 / 前置） | #889 常驻 Bot（`BotService`、`ProjectBotRuntime.openBotSession`、`HostedRunner`、个人会话归属与按用户鉴权的平台工具） | 本需求直接复用，不修改其个人会话归属与权限语义 |
| 依赖（已合入） | #723 统一通知出站底座（`NotificationOutbox`、`NotificationWorker`、`NotificationChannelAdapter`、`NotificationPreferences`、Web Push） | 出站 IM 适配器挂入既有 `planDeliveries` / 投递管线，扩展渠道枚举与跳过原因；不改既有重试/死信/偏好语义 |
| 依赖（已合入） | `50-会话与交互` `SessionInteractionService` CAS 与 `SessionReview`、`NotificationEventPublisher`、`SessionSSEService`、`TodoService` | 交互响应后置编排下沉共享 `SessionInteractionResponseService`（CAS → publish → TodoItem 消解 → SSE），GraphQL `todoResolvers` 与 `ImActionService` 共用；沿用提问 30 分钟 / 权限审批 15 分钟有效期 |
| 依赖（已合入） | `60-工作流` `WorkflowEngine` 状态机与 `onNodesTransitioned` 旁路钩子、`WorkflowInstanceService.completeHumanNode/rejectNode` | HUMAN 节点待审批旁路触发 `workflow.human.pending`；IM 动作调用既有流转服务（`resourceWorkspaceId` 上下文、实例锁/节点状态机并发幂等、首节点无上游拒绝打回、`reason` 必填）；不修改节点状态机 |
| 依赖（已合入） | `services/crypto.ts`（`CREDENTIAL_ENCRYPTION_KEY`）、`resolveWorkspaceContext` / `assertWorkspaceWritable`、`applyTenantScope` / `applyWorkspaceScope`、Redis 锁范式（#853）、原始字节入站范式（#890/GitHub） | 复用既有安全与协调基座；不引入新外部队列/消息中间件 |
| 依赖（外部） | Slack / 飞书 / QQ 官方开放平台 / 个人微信 iLink（ClawBot）/ 企业微信开放平台官方应用与回调/长连接凭据 | 租户管理员需在平台侧创建官方应用并配置回调地址或长连接权限；个人微信由成员各自扫码授权（租户连接无凭据）；平台官方协议以接入版本为准（企业微信 WXBizMsgCrypt SHA-1 签名 + AES-256-CBC；飞书 X-Lark-Signature） |
| 约束 | 运行时环境变量 | `CREDENTIAL_ENCRYPTION_KEY`（已有，用于凭据与 `context_token` 加密）、`PUBLIC_BASE_URL`（生成回调地址与 OAuth 回调）、`FRONTEND_URL`（Web 深链）；新增可选 `IM_ACTION_TOKEN_SECRET`（建议独立配置，缺省域分离派生）、`HUMAN_NODE_NOTIFICATION_WINDOW_MS`（默认 24h）、`IM_WECHAT_CONTEXT_TOKEN_TTL_SECONDS`、`IM_WECHAT_MAX_ACTIVE_POLLERS`（按租户/实例并发上限保护，可配）、`IM_HTTP_TIMEOUT_MS` 等 |
| 约束 | 生产 `autoIndex = false` | 新增 5 集合与 `notificationoutbox` 枚举/事件增量涉及的索引须通过幂等迁移脚本创建（含 `ImAppConnection` 唯一索引 `partialFilterExpression: { deletedAt: null }`；实现阶段完成） |
| 约束 | 多租户双注册 | 5 个新集合均声明 `userId + tenantId`，更新 `tenant-isolation.test.ts` 与 `013-tenant-id-backfill.ts` 的 `TENANT_ID_COLLECTIONS`；含 `workspaceId` 的集合同步工作区隔离测试与迁移口径 |
| 约束 | 权限铁律 | 全局工作区 `developer` 只读拦截（`global workspace is read-only`）；IM 入站不得绕过真实发送者身份/工作区上下文直接写会话/待办/审批；未绑定用户不执行平台动作；同租户无工作区访问权脱敏拒绝；成员不写租户级凭据（WECHAT 凭据归 `ImUserBinding`） |
| 约束 | 合规 | 仅官方合规协议；严禁非官方逆向/Hook；IM 租户接入凭据不得跨租户复用或共享 |
| 约束 | 可观测性 | 遵循 `contracts/observability.md` 与 `packages/observability` 单源；如新增需脱敏字段（签名头、IM token、`context_token` 等）先更新契约与单源并运行 `node scripts/sync-observability.mjs` 同步 5 个运行时副本 |

---

## 7. 非功能需求

### 7.1 性能与容量

- **回调响应**：未授权/验签失败快速返回；合法回调在完成验签/解密 + 入站箱写入（1 次 Mongo 写 + 1 次 Redis 去重/唤醒）后返回，目标 P95 < 500ms，确保企业微信 5s 内 ACK 与 Slack/飞书/QQ ACK 窗口；业务任务异步处理。
- **长连接/轮询接管**：连接级与个人微信按 `bindingId` 租约均 30s、10s 续租；实例故障后租约自然过期 ≤30s 由其余副本接管；连接断线指数退避（如 1s/5s/15s/60s，上限可配），不产生重连风暴；个人微信成员绑定每 `bindingId` 独立轮询，受 `IM_WECHAT_MAX_ACTIVE_POLLERS` 并发上限/公平调度保护，避免单租户大量绑定压垮事件循环。
- **工作流 HUMAN 节点通知入队旁路**：`onNodesTransitioned` 落库后 best-effort 触发，不阻塞状态机；同一节点/审批周期由确定性 `eventId` 唯一索引幂等去重。
- **入站处理吞吐**：`ImInboundEvent` 按 `{status, nextRetryAt}` 索引拉取，单批有界（如 50）、单 Worker 处理并发受控；失败最多有限次（如 4 次）后 `FAILED` 并告警；TTL 7 天自动清理。
- **出站节流**：阶段进度消息受 `im:progress` 节流与最大条数约束；IM 通知复用既有 Outbox 重试退避；QQ 配额与被动窗口计数原子操作。
- **界面流畅**：设置页/Bot 详情按需查询；轮询零卸载（扫码弹窗/绑定码倒计时/表单草稿不受刷新影响）；不增加全局概览查询负担。

### 7.2 安全性

- **凭据保护**：平台凭据集合整包 AES-256-GCM 加密落库（`credentialsEncrypted`）、个人微信 `context_token` 加密缓存，**个人微信成员扫码凭据（`bot_token` / `ilink_bot_id`）加密存各成员 `ImUserBinding.wechatCredentialEncrypted`（租户级 WECHAT 接入不存成员凭据）**；GraphQL 仅返回 `configuredCredentials` 键名与 `ImUserBinding.credentialSet`；任何日志/通知/错误原因不输出明文；更新凭据即时轮换旧值失效；凭据仅在需要调用平台 API 时内存短暂解密；解绑清除成员凭据/游标/`context_token` 缓存。
- **入站可信**：严格按平台官方验签/解密（Slack HMAC-SHA256 + 5min 时间窗；飞书 Verification Token + Encrypt Key AES 解密 + `X-Lark-Signature`(SHA-256(timestamp+nonce+encryptKey+rawBody)) + timestamp/nonce 防重放；QQ Ed25519 + 时间戳 + OpCode 13；企业微信 `WXBizMsgCrypt` 官方 SHA-1 签名（`sha1(sort(token,timestamp,nonce,encrypt))`）+ AES-256-CBC + 5s ACK；长连接/长轮询按官方鉴权）；防重放/去重；原始请求体不入日志。
- **身份与权限**：只认显式绑定的稳定平台标识；未绑定用户仅引导；入站按真实发送者 `resolveWorkspaceContext` 执行；同租户无工作区访问权脱敏拒绝（不泄露工作区/Bot 存在性）；全局工作区只读拦截；不直写会话/待办/审批集合；项目 Bot/控制器会话要求工作区可写；所有管理写操作租户管理员或工作区写权限校验；成员仅可写自己 `ImUserBinding.wechatCredentialEncrypted`，不可写租户级 `ImAppConnection` 凭据。
- **审批防伪与并发**：Action Token 短时效签名（含 `targetKind` + 工作流定位字段）+ 短码一次性原子消费 + 绑定身份/租户/工作区复核（交互经 `Session.findById(interaction.sessionId).workspaceId`；工作流经实例 `resourceWorkspaceId`）+ 交互类 `SessionInteraction` CAS / HUMAN 类实例锁与节点状态机；过期/重复/篡改/非本人/跨工作区/无访问权均有明确脱敏结果；`history` 唯一终态由既有服务写入。
- **审批后置编排**：共享 `SessionInteractionResponseService` 统一 CAS → publish 唤醒 → TodoItem 消解 → 用户级 SSE；IM 与 GraphQL 同一链路，避免「只落库不唤醒/不消红/不推送」。
- **隐私最小化**：D0 信封保持脱敏摘要 + 深链 + 引用 id；IM 卡片/文本不发送代码正文、密钥、完整对话、原始平台报文；公开频道/群组强制摘要 + 链接；`ImInboundEvent.payload` 最小归一化且 TTL 7 天、不暴露 GraphQL 查询，日志不打印正文。
- **SSRF/外部请求边界**：平台 API/长连接地址由平台官方固定域名与代码内适配器决定，不接受用户可控任意 URL 作为平台出站目标（与 D0 WebhookEndpoint 的 SSRF 防护区分）；OAuth/扫码 URL 由平台官方接口返回并校验协议为 https/http(s) 官方域名。

### 7.3 可观测性（遵循 `contracts/observability.md`）

- **结构化日志组件**（`logger.child({ component })`）：
  - `im-webhook`：回调受理结果（`connectionId`、`platform`、`eventType`、`statusCode`、`durationMs`；不记 body/headers）、验签失败（`warn`，仅脱敏原因码）；
  - `im-gateway`：租约竞选/获得/丢失/释放、连接建立/断开/重连（`info`/`warn`，不记 Token/帧内容）；
  - `im-inbound-worker`：事件认领、处理结果、重试/终态（`info`/`warn`/`error`，事件 id 截断/哈希，不记正文）；
  - `im-binding`：绑定码生成/消费、扫码状态变更、OAuth 绑定、解绑（不含凭据/二维码内容敏感值）；
  - `im-notification-adapter`：渠道渲染/投递结果与 `SKIPPED` 原因常量（`info`/`debug`；不记卡片完整载荷/按钮 token/短码）；
  - `im-action`：动作校验/CAS/工作流流转结果（成功/已过期/已处理/非法，附 `targetKind`；不记 token/短码原文）。
- **指标（若纳入 OTel 手工埋点）**：入站事件处理耗时/状态计数（低基数标签 platform/outcome）、网关连接数/租约竞选结果、IM delivery 各渠道 outcome（DELIVERED/FAILED/SKIPPED reason 低基数）、Action 结果（低基数）；禁止把 userId/sessionId/标题作为高基数 metric 标签，可放日志字段/span attribute。
- **链路追踪**：HTTP 回调入口复用 `httpContext()` 自动 SERVER span，附加 `im.platform`、`im.connection_id`（低基数/受控）、`im.event_kind`；异步 Worker 消费事件时以 `injectTraceparent` 经 Redis Stream 传递链路上`traceparent`，恢复日志上下文后再执行（遵守 backend-rules 的 ALS 跨界提醒）；高频长轮询空轮询与逐条消息不开 span，仅在连接生命周期/批次/动作回调开 span 并记条数。
- **脱敏守卫**：核对并更新 `contracts/observability.md` §6 脱敏路径覆盖 `authorization`、`x-slack-signature`、`x-signature-ed25519`、`x-signature-timestamp`、`verificationtoken`、`encryptkey`、`encodingaeskey`、`context_token`、`actionToken`、`shortCode` 等；共享模块唯一写方 `packages/observability/src`，同步脚本生成 5 份副本；`no-console` 守卫扫描全 `src/**/*.ts`。

---

## 8. 项目结构

模块级结构（不展开文件级改动与代码步骤，文件级改动由下游「实现方案」节点负责）：

```
z-agent-gear/
├── contracts/
│   ├── im-integration.graphql          # 新增：IM 应用接入 / 显式绑定 / 频道绑定 / 测试 GraphQL 契约
│   ├── im-webhook.md                   # 新增：IM 回调/交互/长连接/出站动作与错误码契约
│   ├── notification.graphql            # 增量：NotificationChannelKind 扩展 5 个 IM 渠道
│   └── notification-webhook.md         # 增量：失败/跳过原因与 IM 渠道说明（如涉及）
├── packages/observability/             # 如增补 IM 签名头/token/短码 REDACT_PATHS，改单源并同步副本
├── servers/agent-api/
│   ├── models/                         # ImAppConnection / ImUserBinding / BotImChannelBinding /
│   │                                   # ImConversationMapping / ImInboundEvent；NotificationOutbox 渠道枚举扩展
│   ├── migrations/                     # 新增集合与通知枚举相关幂等索引迁移
│   ├── routes/                         # IM 回调路由（raw body，挂 express.json 前）/ OAuth 回调
│   ├── services/im/                    # ImAppConnection / 绑定 / 频道路由 / 会话映射 / 入站箱与 Worker /
│   │                                   # 网关监督 / 平台客户端与验签 / Action Token 与动作服务 / 回复与进度投影
│   ├── services/session-interaction-response*  # 共享交互响应后置编排（CAS→publish→TodoItem 消解→SSE），GraphQL todoResolvers 与 ImActionService 共用
│   ├── services/workflow/              # WorkflowEngine onNodesTransitioned 旁路触发 workflow.human.pending（不改状态机）
│   └── services/notification/          # 5 个 IM NotificationAdapter、DELIVERY_REASONS 扩展、findTarget 原因区分、Worker 扇出、
│                                       # resolveReferenceState HUMAN 节点消解与 workflow.human.pending 窗口
├── apps/agent-web/                     # 设置中心 IM 集成（管理员双页签/普通成员仅我的 IM 账号）、Bot 详情页「绑定 IM 频道」标签页、GraphQL 查询与类型
├── docs/product/draft/                 # 本功能 PRD
├── docs/engineering/proposals/         # 本技术提案
└── docs/knowledges/domain/             # F0-常驻Bot、D0-渠道集成、索引、术语表、上下文地图同步
```

---

## 9. 测试策略

仅描述质量验证维度，任务拆解、测试矩阵、具体用例清单与测试文件路径由下游「实现方案」节点负责：

- **L1 静态契约与守卫**：`contracts/im-integration.graphql` 与后端手写 schema 双写一致性守卫、前端 GraphQL Codegen + `tsc -b`、`no-console` 与 `sync-observability.mjs --check`、UI/UX 静态守卫（零微字号/无硬编码色值）。
- **平台协议与安全单元测试**：Slack 签名/5min 时间窗、飞书 Verification Token/AES 解密 + `X-Lark-Signature`/timestamp/nonce、QQ Ed25519 + `OpCode 13`、企业微信 `WXBizMsgCrypt` SHA-1 验签 + AES-256-CBC + 5s ACK、防重放与去重；Action Token（含 `targetKind`/工作流定位字段）篡改/过期、短码一次性、过键入站拒绝；`ImAppConnection` 与 `ImUserBinding.wechatCredentialEncrypted` 凭据加密永不明文回显与日志；公开频道强制脱敏；`Bot not found` 等错误文案与契约一致。
- **多副本并发、隔离与链路集成测试（真实 MongoDB + Redis）**：多副本连接级租约与个人微信按 `bindingId` 租约单活互斥与交接、入站箱唯一去重、回调快速 ACK 与异步处理、个人微信 `context_token` 缺失/过期跳过、QQ 窗口/配额跳过不重试、未绑定用户引导、群内不同成员个人会话隔离、`/new` 新会话、`SessionInteraction` 过期与并发重复 CAS、**共享 `SessionInteractionResponseService` 在 IM 与 GraphQL 两条入口均触发 publish 唤醒 / TodoItem 消解 / SSE**、**默认私聊路由精确 > `*` 匹配与停用精确不回落**、**工作流 HUMAN 节点 `workflow.human.pending` 触发/确定性幂等/`completeHumanNode`/`rejectNode`/原因必填/首节点无上游不打回/节点已流转返回已处理/`resolveReferenceState` 消解**、**同租户无权访问工作区脱敏拒绝**、个人微信多成员扫码凭据互不覆盖与 `IM_BINDING_CONFLICT`、跨租户/跨工作区越权拦截、全局工作区只读拦截、Outbox IM delivery 扇出与 `findTarget` 原因区分、偏好门控、OAuth/扫码绑定流程。
- **L2 前端单元与真实浏览器验证（Vitest Unit + Browser Mode）**：管理员接入表单与凭据只显示已配置（WECHAT 无凭据/扫码表单）、成员绑定码弹窗/倒计时、扫码轮询不卸载弹窗、Bot 频道绑定表单（默认私聊 `*` 仅 DM、公开频道脱敏置灰、个人微信仅私聊）、全局只读禁用写操作、窄视口与长文本无横向溢出。
- **L4 精简全栈 E2E**：仅 1~2 条黄金路径（例如：管理员配置接入 → 成员显式绑定 → 绑定 IM 频道 → IM 发送消息驱动 Bot 回传进度链接；或 IM 内完成一次审批/短码降级审批），不扩展为全平台 E2E 矩阵。

---

## 10. 验收标准

- [ ] 技术方案与 PRD 评审通过；
- [ ] 领域模型（`docs/knowledges/domain/F0-常驻Bot/**`、`D0-渠道集成/**`、`60-工作流/**`、索引/术语表/上下文地图）已随本方案同步更新；
- [ ] 契约文件（`contracts/im-integration.graphql`、`contracts/im-webhook.md` 与 `contracts/notification.graphql` / `contracts/notification-webhook.md` 增量）在下游实现阶段按本提案 §3 冻结落地；`scalar JSON` 不重复声明、错误文案与既有 `Bot not found` 一致；
- [ ] 租户管理员可完成 Slack（Events API / Socket Mode）、飞书（回调 / 长连接）、QQ 官方机器人（Webhook / WebSocket）、企业微信（长连接 / 回调）与个人微信 iLink 通道接入（个人微信仅启用通道、无租户级凭据），凭据加密落库、永不回显、明文零日志；
- [ ] 成员可通过一次性绑定码、OAuth（平台支持时）或个人微信扫码完成显式绑定与解绑；个人微信每位成员扫码凭据加密存各自 `ImUserBinding`、按 `bindingId` 独立单活轮询互不覆盖；未绑定用户仅收到引导，系统无邮箱/昵称/手机号隐式匹配；
- [ ] 可在 Slack / 飞书 / QQ / 个人微信私聊与企业微信单聊/群聊 `@Bot` 驱动绑定 Bot 完成任务并在线程/会话中按阶段回传进度与最终链接；频道路由支持应用级默认私聊 `channelId="*"`（精确 > 默认，个人微信仅 DM 可落地）；群内不同成员会话上下文独立；公开频道/群组强制脱敏；同租户无工作区访问权脱敏拒绝；
- [ ] 权限审批、Elicitation 与工作流 HUMAN 节点功能通过原生卡片/按钮与短码快捷指令完成；`workflow.human.pending` 由 HUMAN 节点待审批旁路触发（确定性 eventId、`data.workflowInstanceId/nodeId/workflowNodeType`、24h 消解窗口），AI 失败介入仅摘要 + 深链；HUMAN 批准/打回经 `completeHumanNode`/`rejectNode`（首节点不打回、打回原因必填、并发由实例锁与节点状态机幂等）；交互类经共享 `SessionInteractionResponseService`（CAS → publish 唤醒 → TodoItem 消解 → SSE）完成；过期/重复/篡改/非本人/跨工作区/无访问权均有明确脱敏结果，原卡片状态正确更新；
- [ ] QQ 被动窗口/主动配额与个人微信 `context_token` 缺失/过期的投递明确收敛为 `SKIPPED` 并记录脱敏原因（`findTarget` 区分 `im-binding-gone` / `im-connection-disabled`），不触发重试风暴，站内待办/Web Push 兜底正常；
- [ ] 多副本长连接/轮询单活无重复消费；入站事件幂等；跨租户/跨工作区隔离与全局工作区只读拦截验证通过；`BotService.delete` 级联清理频道绑定并将会话映射置 `CLOSED`；
- [ ] 前端设置中心 IM 集成（租户管理员双页签/普通成员仅「我的 IM 账号」）与 Bot 详情页「绑定 IM 频道」标签页通过 L1/L2 测试与 UI/UX 静态守卫；L4 E2E 黄金路径 `tests/e2e/src/im-integration.spec.ts` 串行通过。

---

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261225-bot-im-bidirectional-interaction.md]]
- 关联需求：`Deliay/z-agent-gear#895`、`Deliay/z-agent-gear#889`（常驻 Bot）、`Deliay/z-agent-gear#723`（统一通知底座）、`Deliay/z-agent-gear#888`（父方案）
- 领域模型文档：
  - [[../../knowledges/domain/F0-常驻Bot/00-上下文概览.md]]
  - [[../../knowledges/domain/F0-常驻Bot/01-聚合与实体.md]]
  - [[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]]
  - [[../../knowledges/domain/D0-渠道集成/01-聚合与实体.md]]
  - [[../../knowledges/domain/60-工作流/00-上下文概览.md]]（HUMAN 节点待审批通知与人工流转边界）
  - [[../../knowledges/domain/60-工作流/01-聚合与实体.md]]
  - [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]（共享交互响应后置编排）
  - [[../../knowledges/domain/02-上下文地图.md]]
  - [[../../knowledges/domain/01-通用语言-术语表.md]]
  - [[../../knowledges/domain/00-领域模型库-索引.md]]
- 既有规范与契约参考：
  - [[../common-rules.md]] / [[../backend-rules.md]] / [[../frontend-rules.md]] / [[../ui-ux-standards.md]]
  - `contracts/notification.graphql` / `contracts/notification-webhook.md` / `contracts/bot.graphql` / `contracts/agent-session.graphql` / `contracts/observability.md`
  - 关联提案：`docs/engineering/proposals/20261224-feat-workspace-project-bot.md`（#889）、`docs/engineering/proposals/20261209-feat-notification-outbox.md`（#723）
