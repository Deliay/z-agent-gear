---
description: 工作台多窗格自由分屏、全局快速跳转（Cmd+K）与移动端 Web「Needs You」聚合收件箱后端 API 集成测试规格（Issue #894）：范围、Aspire 环境、夹具、API-WB-01~33 用例与精确断言、执行纪律与失败判定
type: Permanent
tags: [工作台, 快速跳转, Needs You, API 测试, Spec]
---

# 工作台多窗格自由分屏、全局快速跳转与移动端「Needs You」打磨 - API 集成测试 Spec

- **关联实现方案**：[[20261225-feat-workbench-split-quick-jump.md]]
- **关联技术提案**：[[../proposals/20261225-feat-workbench-split-quick-jump.md]]
- **关联 PRD**：[[../../product/draft/20261225-workbench-split-quick-jump.md]]
- **关联 Issue**：[Deliay/z-agent-gear#894](https://github.com/Deliay/z-agent-gear/issues/894)
- **Spec 版本**：v1.0
- **创建日期**：2026-12-25
- **作者**：ZeroAsh Agent
- **feat-branch**：`feature/20261225-workbench-split-quick-jump`
- **领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`C0-工作群组/00-上下文概览.md`、`B0-知识库/00-上下文概览.md`、`D0-渠道集成/00-上下文概览.md`、`F0-常驻Bot/00-上下文概览.md`、`30-控制器/00-上下文概览.md` 与 `contracts/home.graphql`；逻辑权威以技术提案 §3–§5 为准。
- **测试落点**：
  - `tests/api/src/agent-api/workbench-support.ts`（公共夹具/直写 helper/等待与断言助手）
  - `tests/api/src/agent-api/workbench-quick-jump.test.ts`（`API-WB-01` ~ `API-WB-10`）
  - `tests/api/src/agent-api/workbench-needs-you.test.ts`（`API-WB-11` ~ `API-WB-20`、`API-WB-32`、`API-WB-33`）
  - `tests/api/src/agent-api/workbench-needs-you-actions.test.ts`（`API-WB-21` ~ `API-WB-27`）
  - `tests/api/src/agent-api/workbench-notifications.test.ts`（`API-WB-28` ~ `API-WB-31`）
  - `tests/api/src/agent-api/schema-index-invariants.test.ts`（补充索引不变量）

---

## 1. 范围

### 1.1 在范围（L3 真实服务栈集成测试）

面向真实启动的 `agent-api` + `controller-api` + `admin-api` + MongoDB + Redis（经 Aspire 编排），以契约与提案为唯一裁决面，覆盖：

1. **`quickJumpSearch` 只读检索**：未登录/入参边界（query trim/100 上限、limit 1..50 默认 20）；7 类来源（`SESSION/BOT/CONTROLLER/WORKING_DIRECTORY/WORKFLOW_INSTANCE/WORKGROUP/KNOWLEDGE_BASE_DOCUMENT`）可见性、归档/软删/离线/完成过滤、字段匹配与排除（Bot 不搜人设/记忆；仓库知识库不纳入）；`SESSION` 与 `sessionService.findAllByUser(userId,{includeWorkflowSessions:false,archived:false})` 同口径（排除工作流/工作组角色会话，Bot 会话仅本人）；评分/排序/稳定 tie-break/token 归一化/正则转义；候选上限与 `truncated`；`workspaceId` 当前值/无上下文 `null` 语义（无上下文/单源降级 `partial` 由 L2 服务单测注入覆盖，L3 覆盖真实健康路径 `partial=false` 与截断）；跨租户/跨工作区/角色零泄露；端到端 p95 ≤200ms（常规数据量）。
2. **`needsYouInbox` 只读五源聚合**：未登录/limit 边界（1..100 默认 50）；五类来源有效项过滤与 payload 精确映射（`PERMISSION`/`ELICITATION`/`SESSION_REVIEW`/`WORKFLOW_HUMAN_NODE`/`WORKGROUP_STALLED`）；交互/Review 个人归属 + 所属会话当前工作区可见（交互所属会话不排除工作流/工作组节点会话；不加 `archivedAt` 过滤故归档会话有效项保留；已删除会话因硬删除文档缺失自然排除）；Review 直查候选不受 `listByUser` 20/50 截断且派生 `expiresAt` 不落库；人类节点状态/`canReject`/`unavailableReason`/`createdAt`；停滞成员与 `idleStalled` 同源派生；统一排序（有截止优先升序，无截止按紧迫度 `WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE > SESSION_REVIEW`（`SESSION_REVIEW` 无截止兜底分支由 L2 `sort.test.ts` 覆盖，L3 正常夹具 Review 恒有派生截止）、等待更久、`key` 升序）；`totalCount`/`truncated`/`partial`；Mixed 畸形数据清洗与单条容错；跨租户/跨工作区 isolation；`HomeOverview.needsYouCount` 同口径与轻量投影延迟回归。
3. **卡片动作复用既有 mutation**：`respondPermission`/`respondElicitation`/`submitSessionReview`/`completeHumanNode`/`rejectNode`/`nudgeWorkgroupMember` 的成功、CAS 冲突/已消解、跨用户/跨工作区拒绝、离线实例拒绝、全局工作区 `developer` 对工作区资源写动作（人类节点完成/打回、工作组催促）只读拦截与零副作用、前三类个人归属项在 `G` 按个人归属/CAS 口径（他人不可见/拒绝、本人可响应）、从详情页处理后收件箱与 `needsYouCount` 收敛。
4. **通知与深链增量**：待办类四事件（权限 todo、问询 todo、`session.review.requested`、`workgroup.idle.escalated`）Outbox `payload.data.needsYouKey` 正确、`deepLink` 不变；Harness 登录与 `workflow_intervention` 不写键；Web Push 配置 VAPID 时经 Outbox→Worker→fake push 接收方投递且不破坏既有字段/TTL/urgency（精确 JSON `url/needsYouKey/workspaceId/4KB` 由 L2 `web-push-adapter.test.ts` 断言，因传输为加密载荷无法在 fake 接收方解密）；Webhook 出站白名单不含 `needsYouKey`、事件签名/字段不变；通知类别（10 类）/事件类型（5 类）/偏好零变化。
5. **索引迁移与存量回归**：`sessioninteractions` 新复合索引 `session_interaction_user_status_expires` 真实存在且键/名称/options 正确；既有 4 索引保持；`sessionreviews` 无新增索引；迁移 053 幂等重跑安全；`home`/`notification*`/`session-review`/`permission`/`elicitation`/`workgroup` 既有套件零回归。

### 1.2 不在范围

- 前端多窗格拖拽/布局/命令面板/Needs You 卡片/360px 溢出/Service Worker 行为：归 L2 `apps/agent-web` `unit`/`browser` 与 L4 2 条黄金路径。
- QuickJump/NeedsYou 服务层可注入的超时/异常降级与无 `WorkspaceContext` 分支（需要 mock 服务/无请求上下文的半迁移场景）：归 L2 `servers/agent-api/src/services/quick-jump/*.test.ts`、`services/needs-you/*.test.ts`；L3 通过真实 HTTP 路径断言健康 `partial=false`、截断与真实数据隔离。
- Web Push payload 明文 JSON、同源 URL/编码/4KB 截断/`sw.js` 导航：归 L2 `web-push-adapter.test.ts`、`sw-push-click.test.ts`（L3 无法解密加密载荷）。
- 纯函数评分/排序/清洗的穷举分支：归 L2 单测；L3 只覆盖端到端可观测结果与代表边界。

---

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `common-rules.md`：仅通过 Aspire 编排启动服务，**禁止**直接使用 `docker` 命令；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**。

```bash
# 1. 在项目根目录启动 Aspire 并等待核心服务就绪
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# 2. 获取各服务实际 endpoint 与凭据
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api
aspire describe mongodb
aspire describe redis

# 3. 串行执行本需求新增套件（按需注入 VAPID 以覆盖 Web Push 投递链路；
#    未注入时 API-WB-29 的 VAPID 子项显式 skip 并标注，其余断言仍执行）
API_URL=http://localhost:<agent-api-port>/graphql \
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
CONTROLLER_API_URL=http://localhost:<controller-api-port> \
INTERNAL_API_TOKEN=<token> \
CREDENTIAL_ENCRYPTION_KEY=<64-hex-key> \
PUBLIC_BASE_URL=http://localhost:<agent-api-port> \
FRONTEND_URL=http://localhost:<agent-web-port> \
MONGODB_URI="<mongodb-uri-with-tlsAllowInvalidCertificates=true>" \
REDIS_URL="<redis-url>" \
VAPID_PUBLIC_KEY=<optional> VAPID_PRIVATE_KEY=<optional> VAPID_SUBJECT=<optional> \
NODE_TLS_REJECT_UNAUTHORIZED=0 \
pnpm --dir tests/api test -- \
  src/agent-api/workbench-quick-jump.test.ts \
  src/agent-api/workbench-needs-you.test.ts \
  src/agent-api/workbench-needs-you-actions.test.ts \
  src/agent-api/workbench-notifications.test.ts \
  src/agent-api/schema-index-invariants.test.ts
```

> 重跑测试须按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例，避免前次进程/数据残留；每套件只清理本用例数据（不 `dropDatabase`）。

### 2.2 环境变量要求

| 变量名 | 必填 | 用途 |
|---|---|---|
| `API_URL` | 是 | `agent-api` GraphQL 地址（去掉 `/graphql` 即 REST 基址；`quickJumpSearch`/`needsYouInbox`/动作 mutation 入口） |
| `ADMIN_API_URL` | 是 | `admin-api` GraphQL 地址（团队租户/工作区/成员夹具开户与角色设置；复用既有 `createTeamTenantWorkspace`） |
| `CONTROLLER_API_URL` | 是 | `controller-api` Socket.IO 地址（fake controller 注册在线/离线控制器与工作流/会话派发） |
| `INTERNAL_API_TOKEN` | 是 | 前台开户 `POST /internal/users` Bearer Token |
| `MONGODB_URI` | 是 | 直连 MongoDB 校验 `sessioninteractions` 索引、Review >20 候选、Mixed 畸形夹具、Outbox `payload.data.needsYouKey`、`needsYouCount` 延迟夹具；Aspire 自签 TLS 需 `tlsAllowInvalidCertificates=true` |
| `REDIS_URL` | 是 | 清理/核验既有通知/SSE 使用；本需求无新增 key（不新增测试键断言） |
| `PUBLIC_BASE_URL` | 推荐 | 断言 `quickJumpItem.route` 为站内路径与 `notification` `deepLink` 基址；默认由服务配置决定 |
| `FRONTEND_URL` | 推荐 | 断言 Web Push 推送 URL 基址/同源由服务端构造（L2 覆盖明文）；Outbox 深链保持既有 `FRONTEND_URL` 语义 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | 可选 | `API-WB-29` Web Push 投递子项需要；未注入时按既有 `notification-channels.test.ts` 惯例显式 `skipIf` 并在用例名/断言说明标注 `(需 VAPID)`；Outbox 写入/Webhook 断言不受影响 |
| `CREDENTIAL_ENCRYPTION_KEY` | 推荐 | 校验既有加密链路；本次无新增加密字段（可复用既有夹具） |

### 2.3 夹具与 Helper 设计（`workbench-support.ts`）

| Helper | 职责 | 复用来源 / 说明 |
|---|---|---|
| `gql` / `gqlRequest` / `createFrontUser` / `connectDb` | 基础 GraphQL、开户、DB 连接 | 直接复用 `tests/api/src/agent-api/notification-support.ts` / `support/front-users.ts` |
| `createWorkbenchTeamFixture()` | 团队租户 T：`admin`、`developer`、`admin2`（均租户成员），全局工作区 `G`（`admin` 可写，`developer` 只读）、普通工作区 `W1`/`W2`；提供带/不带 `x-workspace-id` 的 `gqlAs(user, workspaceId)` | 复用 `createTeamTenantWorkspace` / 团队成员设置 helper；专属随机租户隔离 |
| `createFreshController()` / `createOfflineController()` / `createWorkingDirectory()` | 在线 fake controller 经真实 `controller-api` Socket.IO 注册 `acpServerType:'opencode'`（可控延迟避免秒回掩盖竞态）；离线控制器 by 不连接/断连；工作目录绑定 controller | 复用既有 `session-experience-support.ts` / `automation-support.ts` 的 fake controller 模式 |
| `createSessionOn(user, controllerId, workingDirectoryId, opts)` | 创建真实会话（可选 `botId` 直写、`workflowInstanceId`/`workgroupInstanceId` 直写构造节点会话、`archivedAt` 直写归档） | 通过 GraphQL 创建或用既有直写 helper；状态由 fake controller 回执 |
| `createReviewOn(user, sessionId, files)` / `createPendingReviews(...)` | 通过既有 MCP review 工具或直写 `SessionReview` 生成 PENDING Review（支持批量 25 条 > `listByUser` 20 上限、定制 `createdAt` 过期） | 复用 `notification-support.ts#seedReview` 或会话 MCP helper；优先真实创建路径，批量/过期可用直写并注释模拟语义 |
| `seedPermissionInteraction` / `seedElicitationInteraction` | 直写 `SessionInteraction` PENDING 记录（`expiresAt` 过期/有效、Mixed 畸形 `toolCall/options`、所属会话跨工作区/节点会话） | 复用 `notification-support.ts#seedSessionInteraction` 并扩展最小字段覆盖 |
| `createWorkflowHumanInstance(user, controllerId, opts)` | 创建满足 `validateTemplateGraph` 核心不变量（唯一入口 HUMAN + 下游 AI）的已配置工作流/实例；可置 HUMAN 状态 `READY/RUNNING/REWORK`、AI `DONE/RUNNING`、实例归档/删除/`finishedAt`、`dependsOn` 控制 `canReject` | 复用 `workflow-concurrency-queue-support.ts` / `home.test.ts` 模板配置 helper；不可用场景将控制器断连/删除 |
| `createStalledWorkgroup(user, controllerId, opts)` | 创建活跃工作组与成员，直写成员 `state:'ACTIVE'`, `idleActionCount:2`, `idleActionAt`, `sessionId` 指向 `idling`/`running` 会话；可选归档/软删/非停滞对照 | 复用 `workgroup-*support.ts`；`sessionStatus` 由 fake controller 回执或直写 `Session.status` |
| `createPlatformKnowledgeBases(user)` | 创建平台托管可见知识库 + 文档（含标签/路径/描述、特殊字符路径）、`NONE` 不可见库/文档、仓库只读知识库对照文档（不纳入检索） | GraphQL 创建平台 KB；仓库库对照用既有夹具/配置 |
| `startPushReceiver()` / `startWebhookReceiver()` / `seedOutbox()` / `listIndexes()` | 本地 fake Push/Webhook 接收方、Outbox 直写、Mongo index 查询 | 直接复用 `notification-support.ts` |
| `waitFor(predicate, opts)` | 轮询等待（如 Outbox 状态/工作流节点状态/worker 投递），使用短间隔 + 超时明确失败，禁止固定 sleep 掩盖竞态 | 复用既有 `waitFor`（`support/control-plane.ts` 或等价 helper） |
| `assertNoSideEffect(fn, { runs, tasks, outbox, redisKeys? })` | 记录操作前后的 `automation`/文档计数与 Redis/Outbox 计数，断言零变化；仅针对本用例专属查询条件 | 自定义 helper，避免全库计数受并发用例污染（套件串行） |
| `measureP95(fn, iterations)` | 预热 2 次后重复执行 N=20 次取 p95 耗时，输出 distribution 便于诊断 | 自定义纯计量 helper；不用固定 sleep/不虚增数据 |

---

## 3. 数据准备（Fixtures）

| 编号 | 夹具 | 构造方式 | 隔离与清理策略 |
|---|---|---|---|
| FX1 | 个人用户 A / B（各自个人租户全局工作区） | `createFrontUser()` 随机唯一用户名 | 每次运行独立用户；不共享状态 |
| FX2 | 团队租户 T（`admin`、`developer`、`admin2`）+ 全局 `G`/普通 `W1`/`W2` | `createWorkbenchTeamFixture()`；全局 `G` 下 `developer` 只读、`admin` 可写；`W1`/`W2` 为普通独占工作区 | 独立随机团队租户；权限/移出/降级测试专用，不污染主测试租户 |
| FX3 | 在线/离线控制器与工作目录 | `createFreshController()` 连接真实 `controller-api` Socket.IO（`acpServerType:'opencode'`，可控 `startDelayMs`/回执延迟）；离线控制器不连接或断连；分别创建 `W1` 下目录、离线控制器下目录 | `afterAll` 断开 Socket.IO 连接；每个用例独立 controller key/名称后缀；不干扰其他用例 |
| FX4 | 会话与节点会话 | `createSessionOn()` 创建普通会话、Bot 会话（直写 `botId` 为当前用户/另一同工作区成员）、工作流节点会话（`workflowInstanceId` 直写）、工作组角色会话（`workgroupInstanceId` 直写）、归档会话（`archivedAt` 直写） | 归属 FX2/FX1 工作区；仅本用例查询标题/路径唯一 token |
| FX5 | 平台知识库与文档 | `createPlatformKnowledgeBases()` 创建可见库/文档、`NONE` 不可见库/文档、带特殊字符路径文档；另放置仓库只读知识库对照文档（`repo-knowledge-base` 夹具或既有配置） | 独立工作区/随机库名；查询用唯一 token 避免污染 |
| FX6 | 交互/Review 夹具 | `seedPermissionInteraction`/`seedElicitationInteraction`（PENDING 有效、过期、各终态、Mixed 畸形、跨用户/跨工作区、节点会话、归档会话、已删除会话场景）；`createPendingReviews`（25 条 PENDING > `listByUser` 20、过期 `createdAt`、归档会话 1 条、已删除会话 1 条、其他用户/工作区对照；`files` 按真实 `{path,absPath}[]` 子文档形态写入，畸形夹具保留混合形态） | 单用例专属用户+会话；过期/批量/缺失会话直写 helper 注释模拟语义；不修改非本用例文档 |
| FX7 | 工作流人类节点实例 | `createWorkflowHumanInstance()` 标准已配置工作流（唯一入口 HUMAN → 下游 AI）实例；按用例直写/驱动状态 `READY/RUNNING/REWORK/DONE`、节点 `dependsOn`、实例归档/删除/`finishedAt`、控制器离线/删除；AI 节点也可设置为下游人类节点 | 独立工作区/实例；fake controller 在线场景按既有工作流并发测试回调完成节点 |
| FX8 | 工作表停滞夹具 | `createStalledWorkgroup()`：`ACTIVE` 未软删组 + `ACTIVE` 成员 `idleActionCount=2` + 会话 `idling`；对照 `idleActionCount=1`、会话 `running`、`ARCHIVED`/软删组、`HUMAN`/`DESTROYED` 成员、`idleActionAt=null` | 独立工作区/组；完成后断开 fake controller |
| FX9 | 通知夹具 | 复用 `notification-support.ts`：`seedOutbox`、`startWebhookReceiver()`（白名单 `127.0.0.1:18080` 或既有端口）、`startPushReceiver()`、`seedSubscription`；通过真实 todo 创建/Review 创建/工作组停滞检测触发事件，或用既有 `seedTodo` 触发 `TodoService`/发布入口 | `afterAll` 关闭 receiver；`eventId` 随机/确定性含运行后缀；清理本用例 outbox/webhook/pushsubscription |
| FX10 | 通知偏好/类别回归夹具 | 复用 `notification-settings.test.ts` 的 10 类种子；工作区/权限夹具复用 FX2 | 独立用户/租户 |

---

## 4. 用例清单与断言

> 通用断言纪律：GraphQL 正常路径先断言 `res.errors == null/undefined` 再读 `data`；预期错误断言 `errors[0].message`（逐字匹配服务端既有文案）、`extensions.code`（若契约/既有口径定义）与 HTTP 200 下 data 空；写操作冲突/拒绝用例必须同时断言**数据库/Outbox/Redis 零副作用**或指定终态；禁止在响应/日志断言中出现跨租户/跨工作区标题/ID/路径/正文，不得将明文密钥/令牌/原始报文写入断言失败信息。
> 时间类断言使用服务端返回的 ISO 字符串解析与比较，不对固定时钟做假设；等待 worker/调度使用 `waitFor` 轮询而非固定 `sleep`。

### 4.1 `quickJumpSearch`（`workbench-quick-jump.test.ts`，`API-WB-01` ~ `API-WB-10`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-WB-01** | 鉴权与入参边界（query/limit） | 1) 匿名调用 `quickJumpSearch(query:"x")`；<br/>2) 登录后 `query:""` / `query:"   "`；<br/>3) `query` 长度 101；<br/>4) `limit:0`、`limit:51`；<br/>5) `limit` 缺省、`limit:1`、`limit:50`；<br/>6) 不存在/无效 JWT | 1) 匿名/无效 JWT 返回既有 `Not authenticated`，不返回 items；<br/>2) 空/空白 query 返回 `{items:[],truncated:false,partial:false}`（不扫描全量，响应 < 100ms 供热验证）；<br/>3) query >100：`BAD_USER_INPUT`（`extensions.code`）且无数据；<br/>4) limit 0/51：`BAD_USER_INPUT`；<br/>5) 缺省 limit 等价 20，1/50 合法且 `items.length <= limit`；<br/>6) 其它错误不泄露内部堆栈/SQL/路径 |
| **API-WB-02** | `SESSION` 来源可见性、排除与 Bot 会话个人归属 | FX1/FX2/FX4：在 W1 创建普通会话（标题/cwd/worktreePath/worktreeBranch 含唯一 token）、当前用户 Bot 会话、同工作区另一成员 Bot 会话、归档会话、`workflowInstanceId` 节点会话、`workgroupInstanceId` 节点会话；用户 A/团队成员分别在 W1 查询 `quickJumpSearch(query:"<token>")`；用户 B（另一租户）查询 | 1) 当前用户可见其普通会话与**仅自己的** Bot 会话；同工作区他人 Bot 会话、归档、工作流/工作组节点会话均不出现；<br/>2) 匹配字段涵盖 `title`/`cwd`/`worktreePath`/`worktreeBranch`（逐字段唯一 token 能命中）；<br/>3) 返回项 `kind==='SESSION'`、`id===session.id`、`title` 为会话标题、`route==='/sessions/'+id`、`workspaceId===W1.id`、`updatedAt` 为 ISO；<br/>4) 普通会话在同工作区成员可见性依既有 `actorFilter`/workspace 口径（同工作区团队普通会话可见，但 Bot 仍仅本人）；<br/>5) 用户 B 零出现任何 FX2 标题/path/id |
| **API-WB-03** | `BOT` 来源可见性、匹配范围与硬删除 | 在 W1 创建工作区 Bot 与项目 Bot（`name/slug/description` 含唯一 token；`soulMarkdown`/`memoryMarkdown` 直写含另一唯一敏感 token）；查询敏感 token 与名称 token；删除一个 Bot（硬删除 `deleteOne`）后重查；对照其他工作区/租户 Bot | 1) 名称/slug/description token 命中；`soulMarkdown`/`memoryMarkdown` 敏感 token **零命中**；<br/>2) 返回项 `kind==='BOT'`、`id===bot.id`、`title===name`、`route==='/bots/'+id`、`subtitle` 含形态/slug 等可见副信息；<br/>3) 删除后该 Bot 不再出现（无 `deletedAt` 软删语义可用性证明）；<br/>4) 其他工作区/租户 Bot 零出现；其他工作区成员切换 `x-workspace-id` 后仅见当前工作区 Bot |
| **API-WB-04** | `CONTROLLER` 与 `WORKING_DIRECTORY` 在线可见性 | FX3/FX2：W1 下注册在线控制器（名称/hostname 唯一 token）、离线/registering/unbound 控制器（状态直写或断连）、在线控制器下工作目录（name/path 唯一 token）、离线控制器下工作目录、已删除控制器下目录；查询对应 token；切换 `W2`/其他租户查询 | 1) 仅 `status==='online'` 控制器返回，`kind==='CONTROLLER'`、`route==='/settings?controllerId='+id`、`subtitle` 含类型/在线；离线/registering/unbound 零出现；<br/>2) 仅在线且未删除控制器下的可见工作目录返回，`kind==='WORKING_DIRECTORY'`、`route==='/sessions?workingDirectoryId='+id`、`subtitle` 含控制器名 · path；离线控制器下目录与已删除控制器下目录零出现；<br/>3) 跨工作区/跨租户控制器与目录零出现；<br/>4) 目录匹配字段含目录名/路径/所属控制器名（逐字段唯一 token 命中） |
| **API-WB-05** | `WORKFLOW_INSTANCE` 运行中与 `WORKGROUP` 活跃筛选 | FX7/FX8：W1 下创建/直写运行中实例（`finishedAt:null`，名称与当前/最后节点名含唯一 token）、已完成实例（`finishedAt` 非空）、归档实例（`archivedAt` 非空）、软删实例（`deletedAt` 非空）；活跃未软删组（name/goal 含唯一 token）、归档组、软删组；查询对应 token；其他工作区对照 | 1) 仅未归档/未删除/未完成（`finishedAt==null`）实例返回，`kind==='WORKFLOW_INSTANCE'`、`title===name`、`route==='/workflows/'+id`、`subtitle` 为当前/最后节点；名称/当前/最后节点名 token 命中；<br/>2) 归档/已完成/软删实例零出现；<br/>3) 仅 `status==='ACTIVE' && deletedAt==null` 组返回，`kind==='WORKGROUP'`、`title===name`、`route==='/workgroups/'+id`、`subtitle` 轻量成员规模/状态；`name/goal` token 命中；归档/软删组零出现、不返回成员/消息正文；<br/>4) 跨工作区/跨租户零出现 |
| **API-WB-06** | `KNOWLEDGE_BASE_DOCUMENT` 可见集、仓库库排除与路由编码 | FX5：W1 可见平台库及文档（title/path/tags/description 唯一 token、含中文/空格/斜杠路径）；W1 普通工作区 `NONE` 不可见库/文档；另一普通工作区库/文档；全局工作区可见库（`READ_ONLY`/`admin`/`developer` 读权限场景）；仓库只读知识库对照文档（唯一 token `repo-only-token`）；查询各 token（`admin` 与 `developer` 均测） | 1) 当前工作区库 + 本租户全局工作区且 `resolveKnowledgeBaseAccess().visible && canRead` 的文档可见；`NONE` 且非 admin 的库/文档对 `developer` 零出现、admin 可见（按既有权限矩阵）；其他普通工作区库/文档零出现；<br/>2) 仓库只读知识库 `repo-only-token` 零命中、不触发控制器扫描（无 controller 往返/无异常）；<br/>3) 返回项 `kind==='KNOWLEDGE_BASE_DOCUMENT'`、`id===\`<knowledgeBaseId>:<path>\``、`title` 为文档标题或路径末段、`subtitle` 含知识库名 · path、`route==='/knowledge-bases/'+kbId+'/'+encodeDocumentPath(path)`（与前端 `knowledgeBaseDocHref` 编码一致，中文/空格/斜杠可还原）；<br/>4) 文档正文敏感 token 不参与匹配；已删除库/文档零出现 |
| **API-WB-07** | 模糊匹配、归一化、多 token 与稳定排序 | 在 W1 准备：能精确/前缀/token 边界/子串命中的多类实体（标题含目标词/目标词前缀/空格分隔边界/中间子串）、多 token 同时命中（同字段与跨字段）、大小写/全半角 NFKC/中文片段、正则特殊字符 `.*+?()[]{}^$|\\` 作为 query、时间相同的同分项；重复相同 query 2 次 | 1) 精确 > 前缀 > token 边界 > 子串评分顺序符合提案 §3.1.1；<br/>2) 多 token 为 AND（任缺一 token 不命中）；大小写/NFKC/中文片段命中；<br/>3) 特殊字符按字面处理不抛错、不匹配任意文本（如 query `.*` 仅命中包含字面 `.*` 的字段，否则空）；<br/>4) 排序严格 score 降序 → kind 固定顺序（`SESSION`,`BOT`,`CONTROLLER`,`WORKING_DIRECTORY`,`WORKFLOW_INSTANCE`,`WORKGROUP`,`KNOWLEDGE_BASE_DOCUMENT`）→ `updatedAt` 降序（空值末尾）→ `id` 升序；<br/>5) 同输入连续两次结果 id/kind 顺序完全一致 |
| **API-WB-08** | 候选上限、`limit` 截取与 `truncated` | 在 W1 创建 >10 个同 token 会话（或跨 kind 混合 20+ 项），分别以 `limit:2`、缺省 20、`limit:50` 查询；再创建某来源候选数达到 `min(max(limit*3,30),60)` 上限的场景（如 SESSION 40 项 + `limit:10` 且其他来源可命中） | 1) 各 limit 返回 `items.length <= limit`，按统一评分/排序取前 limit；<br/>2) 合并命中数 > limit → `truncated===true`；完全覆盖且未达任一来源候选上限 → `truncated===false`；<br/>3) 任一来源达到候选上限 → `truncated===true`（即使合并命中数未明显超 limit）；<br/>4) `partial===false`（健康路径）；无结果返回 `{items:[],truncated:false,partial:false}` 而非错误 |
| **API-WB-09** | 跨工作区/跨租户/角色零泄露与 `workspaceId` | FX1/FX2/FX10：用户 A 在 W1 创建各类型实体并使用唯一 token；团队普通用户带 `x-workspace-id: W2` 查询（W2 无该实体）；切回 W1 查询；另一租户 B 查询；全局工作区 G 的 `admin`/`developer` 查询（可见范围内实体）；无 `x-workspace-id` 的个人用户查询（默认个人全局工作区上下文） | 1) `W2`/跨租户对 W1 各类型实体零出现（标题/id/route/总数/truncated 不泄露存在性）；切回 `W1` 正常出现；<br/>2) 每次响应 `items[*].workspaceId` 等于当前请求上下文工作区 id（有上下文时）；<br/>3) `route` 全部以 `/` 开头且不含 `http://`/`https://`/`//`/`javascript:`；<br/>4) 全局工作区可见集（含全局工作区资源）按既有可见性，不出现其他普通工作区的独占实体；<br/>5) 所有返回项不含跨租户内部字段/他人信息 |
| **API-WB-10** | 端到端检索性能预算与稳定回归 | 在适度常规数据集（W1：≥20 会话、≥5 控制器/目录、≥10 工作流/工作组、≥20 KB 文档）下，预热 2 次后以相同 query 连续 POST `quickJumpSearch(query, limit:20)` 20 次，记录每次 HTTP 端到端耗时 | 1) 每次响应 `partial===false` 且 `errors` 为空；<br/>2) 20 次 p95 ≤ **200ms**（按 `measureP95` 计算，CI 若刚好抖动需先排除宿主机抖动并检查无额外 DB 查询/无 N+1，不允许调大阈值掩盖实现退化）；<br/>3) 各来源并行（通过 OTel/log 或耗时分布验证无顺序串行累加；单源 150ms 预算在 L2 单测确定性覆盖）；<br/>4) 结果正确非空且排序与 API-WB-07 一致 |

### 4.2 `needsYouInbox` 聚合与只读安全（`workbench-needs-you.test.ts`，`API-WB-11` ~ `API-WB-20`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-WB-11** | 鉴权与 limit 入参边界 | 1) 匿名 `needsYouInbox`；<br/>2) 登录后 `limit:0`、`limit:101`、`limit:-1`；<br/>3) 缺省 limit、`limit:1`、`limit:100` | 1) 匿名返回既有 `Not authenticated`；<br/>2) 越界/非法 limit 返回 `BAD_USER_INPUT`（`extensions.code`），零数据；<br/>3) 缺省等价 50；`limit:1` 返回 ≤1 项但 `totalCount` 仍为全量有效数；`limit:100` 合法；响应结构符合 `NeedsYouInbox`（items/totalCount/truncated/partial 均非空） |
| **API-WB-12** | 五类来源聚合与 payload 精确映射 | FX2/FX6/FX7/FX8：在 W1 为当前用户种入：有效 PERMISSION、有效 ELICITATION（form）、PENDING Review（未过期）、HUMAN 节点实例（READY/RUNNING/REWORK 各一，含 `canReject` true/false、在线/离线控制器）、停滞工作组成员（含 `idleActionAt`/`statusSubject/Description`）；调用 `needsYouInbox(limit:50)` | 1) 五类均出现，`key` 严格符合 `permission:<interactionId>` / `elicitation:<interactionId>` / `review:<reviewId>` / `workflow:<instanceId>:<nodeId>` / `workgroup:<workgroupId>:<memberSlug>`；<br/>2) `sourceId` 符合：交互=String(SessionInteraction._id)（非 interactionId）、Review=String(SessionReview._id)、人类节点=nodeId、成员=String(member._id)；<br/>3) 每项仅对应 kind 的 payload 非空，其余 4 个 payload 为 `null`（无空对象/串类）；<br/>4) 交互 `permission.requestId`/`elicitation.requestId`=interactionId；`permission.toolCall` 字段清洗后合法；`options` 为合法枚举数组；Review `reviewId/files/summary` 正确；人类节点 `instanceId/nodeId/instanceName/nodeName/nodeDescription/nodeStatus/canReject/unavailableReason` 正确；停滞成员 `workgroupId/workgroupName/memberId/memberSlug/memberSubject/statusSubject/statusDescription/lastSessionActivityAt/idleActionAt` 正确；<br/>5) `title/subtitle/route/createdAt/expiresAt/sessionId` 存在且类型正确（`route` 以 `/` 开头）；<br/>6) `partial===false`、`totalCount===items.length`、`truncated===false`（此时未超 limit） |
| **API-WB-13** | 交互有效项过滤、归属隔离、节点会话不排除与归档/已删除会话口径 | 在 W1 当前用户会话（含普通会话、`workflowInstanceId` 节点会话、`workgroupInstanceId` 节点会话、**归档会话 `archivedAt` 非空**）种入：PENDING 未过期、PENDING 已过期、`ACCEPTED`/`DECLINED`/`CANCELLED`/`EXPIRED`/`FAILED` 各一；另在同工作区另一用户、其他工作区/其他租户、**已删除会话（硬删除 `Session` 文档不存在，因 `Session` 无 `deletedAt` 字段）** 场景种入/构造 PENDING 未过期交互（或无会话孤儿交互）；调用 `needsYouInbox` | 1) 仅当前用户归属、`PENDING` 且 `expiresAt > now` 且所属会话当前工作区可见（`Session` 文档存在）的交互返回；过期与终态全部不出现；<br/>2) 工作流节点会话与工作组角色会话中触发的交互**必须返回**（纯工作区可见性，不额外排除 `workflowInstanceId`/`workgroupInstanceId`；对应裁决 D2）；<br/>3) 同工作区另一用户的交互、其他工作区/租户交互、**已删除会话/无对应 Session 文档的孤儿交互**零出现；<br/>4) **归档会话（`archivedAt` 非空但文档存在）的 PENDING 未过期交互仍返回**（归档仅分组、不终止会话；实现不额外加 `archivedAt: null` 过滤；`Session` 上不存在软删 `deletedAt` 字段）；<br/>5) 所属会话不在当前工作区则不出现；切换工作区后仅当前工作区交互；<br/>6) `PERMISSION` 与 `ELICITATION` 各自 `kind` 正确、`expiresAt` 等于持久化 `expiresAt`（ISO 格式一致）；零写操作副作用（交互状态/文档计数不变） |
| **API-WB-14** | Review 直查不受 20/50 截断、派生截止、个人隔离与归档/已删除会话口径 | 为当前用户在同一会话创建/直写 **25 条 PENDING Review**（`createdAt` 不同且全部未过期；原始 `files` 为 `{path,absPath}[]` 子文档，直写时按真实 Schema 形态或经真实创建路径生成）、另 2 条 `createdAt < now - getMcpReviewTimeoutMs()` 过期 PENDING、1 条 APPROVED/REJECTED/CANCELLED 终态；**在归档会话（`archivedAt` 非空）种入 1 条未过期 PENDING**；同工作区另一用户 3 条 PENDING；其他工作区会话 2 条 PENDING；**已删除会话（硬删除 `Session` 文档不存在）对应的 1 条 PENDING**；调用 `needsYouInbox(limit:50)`；直查 `sessionreviews` 文档确认无 `expiresAt` 字段 | 1) 25 条未过期 PENDING Review 全部返回（证明绕过 `listByUser` 20/50 截断），`totalCount` 计入全部；<br/>2) 过期（`createdAt + getMcpReviewTimeoutMs() <= now`）与终态 Review 不出现；<br/>3) 其他用户/其他工作区 Review 零出现（`userOwnedFilter` 不放宽为同工作区互见）；<br/>4) **归档会话中未过期 PENDING Review 仍返回**（不加 `archivedAt` 过滤，与交互来源同口径）；**已删除会话/无 Session 文档的 PENDING Review 零出现**（`Session` 硬删除无 `deletedAt` 字段）；<br/>5) 每条 `review.` payload 的 `reviewId/files/summary` 正确、`sourceId===String(review._id)`；`files` 从原始 `{path,absPath}` 子文档提取非空 `path` 为 `string[]`（不误清洗为 `[]`）；`summary` 按清洗口径；<br/>6) 每条 `expiresAt` 等于 `new Date(createdAt).toISOString() + getMcpReviewTimeoutMs()` 推导（ISO 误差 0；由契约配置同源，不落库：DB 文档无 `expiresAt`）；`route` 为站内既有评审/会话路径，`sessionId` 正确 |
| **API-WB-15** | `WORKFLOW_HUMAN_NODE` 状态、过滤与派生字段 | FX7/FX3：在 W1 创建多个实例：<br/>a) HUMAN `READY`（`dependsOn:[]` 首节点 `canReject=false`）、`RUNNING`（有上游 `dependsOn` 非空 `canReject=true`）、`REWORK`（有上游）；<br/>b) HUMAN `DONE`、AIR/FLAG 非 HUMAN、实例节点状态 `INITIALIZING`/`QUEUED`/`FAILED` 等对照；<br/>c) 实例归档（`archivedAt`）、软删（`deletedAt`）、完成（`finishedAt`）；<br/>d) 控制器离线 / 控制器删除的实例；<br/>e) 节点 `startedAt` 有值与无值（仅 `createdAt`）；<br/>f) 其他工作区/租户实例；<br/>调用 `needsYouInbox` | 1) 仅 `type==='HUMAN'` 且 `status ∈ {READY,RUNNING,REWORK}`、实例未删除/未归档/`finishedAt==null` 且当前工作区可见的节点返回；DONE/非 HUMAN/归档/软删/完成/跨工作区零出现；<br/>2) 每条 payload `nodeStatus` 为 `READY/RUNNING/REWORK`；`canReject === (dependsOn.length > 0)`；`nodeName/nodeDescription/instanceName/instanceId/nodeId` 正确；<br/>3) `unavailableReason`：控制器在线为 `null`，离线为 `CONTROLLER_OFFLINE`，控制器被删除为 `CONTROLLER_DELETED`；不可用实例仍返回但带原因（不静默隐藏）；<br/>4) `createdAt === (node.startedAt ?? node.createdAt)` ISO，`expiresAt === null`；`sourceId === node.nodeId`；`sessionId` 与节点会话一致（无会话为 null）；<br/>5) `key === 'workflow:'+instanceId+':'+nodeId`；`route === '/workflows/'+instanceId`；<br/>6) 无 N+1 异常/响应时间稳定（批量加载控制器状态） |
| **API-WB-16** | `WORKGROUP_STALLED` 同源派生与过滤 | FX8：在 W1 工作组（`ACTIVE`、未软删）创建：`ACTIVE` 成员 `idleActionCount=2` + 会话 `status='idling'`（含 `idleActionAt`/状态文本/最新消息活动时间）；对照 `idleActionCount=1`、`idleActionCount=2` 但会话 `running`、成员 `DESTROYED`/`HUMAN`、成员 `idleActionAt=null`；另建 `ARCHIVED` 组、软删组、其他工作区组含停滞成员；调用 `needsYouInbox` | 1) 仅当前工作区可见、`ACTIVE` 未软删组内 `state==='ACTIVE'`、`idleActionCount >= MEMBER_RUNTIME_MAX_IDLE_ACTIONS(2)` 且其会话 `sessionStatus==='idling'` 的成员返回（与 `idleStalled` 同口径，常量同源）；<br/>2) 对照项全部不出现（含归档/软删/其他工作区组）；<br/>3) 每条 `workgroupStalled`：`workgroupId/workgroupName/memberId/memberSlug/memberSubject/statusSubject/statusDescription/lastSessionActivityAt/idleActionAt` 正确；`lastSessionActivityAt` 为该成员会话最新消息时间近似（无消息为 null）；<br/>4) `key === 'workgroup:'+workgroupId+':'+memberSlug`；`sourceId === String(member._id)`；`createdAt === idleActionAt` ISO；`expiresAt === null`；`sessionId` 为成员会话 id 或 null；`route === '/workgroups/'+workgroupId`；<br/>5) `idleActionAt` 缺失的畸形成员按单条跳过 + 不拖垮整表（可由 B19 一并覆盖）；<br/>6) 读取不修改成员 `idleActionCount/idleActionAt` 与工作组文档（只读零副作用） |
| **API-WB-17** | 统一排序规则与过期过滤 | 种入组合：2 条有 `expiresAt` 的交互（到期早/晚）、1 条有 `expiresAt` 的 Review（派生到期介于两者/最晚或最早）、2 条无 `expiresAt` 项（`WORKGROUP_STALLED`、`WORKFLOW_HUMAN_NODE`）、同紧迫度两条等待时长不同/相同（key 排序）、一条已过期交互/一条过期 Review；调用 `needsYouInbox` 两次（注：正常夹具中 `SessionReview` 恒有 `createdAt` 且 `getMcpReviewTimeoutMs()` 恒正，故 `SESSION_REVIEW` 无截止兜底排序分支仅由 L2 `sort.test.ts` 覆盖，L3 无截止组以 `WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE` 为主，不伪造缺失 `createdAt` 坏数据） | 1) 排序严格：有截止项在前按 `expiresAt` 升序（越早越前）；无截止项在后按紧迫度 `WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE`；同紧迫度按 `createdAt` 升序（等待更久优先）→ `key` 升序；<br/>2) 已过期/已消解项不返回；<br/>3) 两次调用顺序完全一致；<br/>4) 返回项的 `expiresAt` 与排序键一致（无截止为 null 且位于末尾组）；<br/>5) Review 派生 `expiresAt` 参与有截止组排序；`SESSION_REVIEW` 无截止兜底排序由 L2 `sort.test.ts` 断言（本用例不要求） |
| **API-WB-18** | `totalCount`/`truncated`/limit 与 `HomeOverview.needsYouCount` 同口径 | 在 W1 种入 5 条有效项（混合类型）与 2 条无效/过期项；<br/>1) `needsYouInbox(limit:2)`；<br/>2) `needsYouInbox(limit:50)`；<br/>3) `homeOverview { needsYouCount }`（带 W1 工作区）；<br/>4) 另一工作区 `W2` `homeOverview.needsYouCount`；<br/>5) 删除/处理其中 1 项后重查前两者与 `homeOverview` | 1) `limit:2`：`items.length===2`、`totalCount===5`、`truncated===true`、`partial===false`；<br/>2) `limit:50`：`items.length===5`、`totalCount===5`、`truncated===false`；<br/>3) `homeOverview.needsYouCount === 5`（与 `needsYouInbox(limit:50).totalCount` 同口径）；<br/>4) `W2` 上下文 `homeOverview.needsYouCount===0`（不泄露 W1 存在性）；<br/>5) 处理后两处计数同步收敛为 4，且 `homeOverview` 其它字段（controllers/sessions/...）仍正常返回（`needsYouCount` 降级不拖垮首页：可在 L2 验证 degrade fallback，L3 验证健康路径） |
| **API-WB-19** | Mixed 畸形数据清洗与单条容错（含 Review `files` 子文档形态） | 直写畸形 `SessionInteraction`（当前用户、W1 会话、PENDING 未过期）：<br/>a) `toolCall` 为字符串/数组/缺 `toolCallId`/`toolCallId` 为空串；<br/>b) `options` 非数组/含缺 `optionId` 或 `name`/未知 `kind`/重复 `optionId`/合法项混合；<br/>c) elicitation `mode` 非 `form/url`（如 `'other'`）、`message` 数字/对象、`url` 数字、`requestedSchema` 为数组/字符串/循环不可存值；<br/>d) Review `files` **按真实子文档形态 `{ path, absPath }[]`** 混入合法项（如 `{path:'src/a.ts',absPath:'/w/a.ts'}`、`{path:'src/b.ts',absPath:'/w/b.ts'}`、兼容旧纯非空字符串 `'legacy.ts'`）与畸形项（`null`、数字、`{path:''}`、`{path:'   '}`、`{absPath:'/w/no-path'}`、`{path:123}`、空对象），`summary` 非字符串；<br/>另种入正常项 1 条 + 一个必填字符串缺失的工作组成员/人类节点（若可构造）作为坏行；调用 `needsYouInbox` | 1) 畸形交互项仍可被安全返回或按单条跳过（按提案：字段级清洗保留项；必填缺失项跳过并 warn），**整次查询不报错**，正常项全部正常返回；<br/>2) `toolCall` 缺失/畸形时为 `null`；合法 object 且 `toolCallId` 非空时字段按白名单清洗（`title/kind` 仅字符串，`rawInput/locations` 仅 JSON-safe 否则 null）；<br/>3) `options` 仅保留 `optionId/name` 非空字符串且 `kind ∈ PermissionOptionKind` 项，按 `optionId` 去重，畸形/未知项丢弃；全不合法兜底 `[]` 不伪造；<br/>4) elicitation `mode` 仅 `form/url` 否则 null；`message/url` 非字符串 null；`requestedSchema` 非 plain JSON null；<br/>5) Review `files` 从 `{path,absPath}` 子文档提取**非空字符串 `entry.path`**（兼容纯非空字符串旧项直接取值），丢弃上述畸形项；本夹具期望输出严格为 `['src/a.ts','src/b.ts','legacy.ts']`（正常子文档不被误清空）、`summary` 非字符串为 null；<br/>6) 响应无内部错误细节/堆栈/原始畸形对象泄露；服务端日志仅 warn 元数据（不含正文，可在测试中通过响应与日志抽检/规范审核） |
| **API-WB-20** | 跨工作区/跨租户隔离与全局工作区只读读权限 | FX2/FX10：用户 A 个人工作区种入五类项；团队 `admin` 在 G（全局工作区）种入可见待办；`developer` 携带 `x-workspace-id: G` 调 `needsYouInbox`/`homeOverview.needsYouCount`；`developer` 切 `x-workspace-id: W1`（非成员/成员可见性按既有）；其他租户 B 查询；同一用户切换 `W1`→`W2` | 1) A 在个人工作区/其他工作区/其他租户均零出现 A 的待办；仅当前工作区可见项返回；<br/>2) `developer` 在全局工作区 G 可正常读 `needsYouInbox` 与 `homeOverview.needsYouCount`（读取不被只读拦截），且项只来自 G/其可见范围，不泄露其他工作区；<br/>3) 跨工作区 `W1`/`W2` 结果不混入；切换后仅新工作区；<br/>4) 所有返回 `route` 站内 `/` 开头；无 `fileReviews`/`requestedSchema` 之外的内部字段（按契约字段选择集，不返回未声明字段）；<br/>5) `partial` 健康路径为 false，失败来源不泄露存在性（L2 降级验证） |

### 4.3 卡片动作复用既有 mutation（`workbench-needs-you-actions.test.ts`，`API-WB-21` ~ `API-WB-27`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-WB-21** | 权限卡片动作 `respondPermission` 成功/冲突/消解 | 种入当前用户 PENDING 权限交互（含 `allow_once`/`allow_always`/`reject_*` 合法 options）：<br/>1) 调 `respondPermission(requestId, outcome:'selected', optionId:'allow_once')`；<br/>2) 重查 `needsYouInbox` 与 `homeOverview.needsYouCount`；<br/>3) 再用同一 requestId 调 `respondPermission` 第二次（重复提交）；<br/>4) 另一用例用不存在/他用户 requestId 调；<br/>5) 无合法 options 的交互核对只读入箱不伪造 option（卡片引导前往会话） | 1) 首次返回成功（既有 `respondPermission` 返回结构），交互相应字段状态转 `ACCEPTED`/响应记录 optionId；<br/>2) 收件箱该 `permission:<interactionId>` 项立即消失，`totalCount`/`needsYouCount` 减 1，无重复项；<br/>3) 第二次返回既有冲突/已处理错误（如 `Todo item not found or already handled` / 对应 CAS 文案），不产生第二次写入副作用，收件箱仍无该项；<br/>4) 他用户 requestId 返回既有不存在/无效名错误（同一文案不泄露存在性），零副作用；<br/>5) DB `sessioninteractions.status` 终态与既有 CAS 行为一致，历史事件正确 |
| **API-WB-22** | 问询卡片动作 `respondElicitation` 表单/链接/终态与冲突 | 种入当前用户 PENDING ELICITATION（form 模式含 requestedSchema 文本/单选/多选/布尔；url 模式含合法 http/https url）：<br/>1) form 调 `respondElicitation(requestId, action:'accept', values:{...})`；<br/>2) url 模式调 `respondElicitation(requestId, action:'accept', values:null)`；<br/>3) 另两条 PENDING 分别调 `action:'decline'` 与 `action:'cancel'`（values:null）；<br/>4) 每次成功后重查收件箱与 `needsYouCount`；<br/>5) 重复提交已处理 request（accept/decline/cancel 后再次提交）；<br/>6) 对已过期（`expiresAt < now` 但数据库仍 PENDING）或他用户 PENDING requestId 调 `accept`；<br/>7) GraphQL 传入非法 `action` 枚举值（如 `'approve'`）与 `values` 非法 JSON 类型（按契约 `values: JSON`） | 1) form 提交成功：`respondElicitation` 返回 `true`，DB `SessionInteraction.status==='ACCEPTED'`、`response.action==='accept'`、`response.values` 正确；收件箱 `elicitation:<interactionId>` 消失、计数减 1；<br/>2) url 模式 `action:'accept', values:null` 成功：状态 `ACCEPTED`、`response.action==='accept'` 无 values，收件箱消失（服务端不做 url 协议/表单必填校验，表单必填与 url `http/https` 校验归属 L2 前端 `ElicitationCard`；读侧清洗见 API-WB-19）；<br/>3) `decline` → 状态 `DECLINED`、`response.action==='decline'`；`cancel` → 状态 `CANCELLED`、`response.action==='cancel'`；两者收件箱均消失、计数同步收敛；<br/>4) 重复提交返回既有 `Todo item not found or already handled`（逐字），零第二次写入副作用，收件箱无该项；<br/>5) 已过期（CAS 含 `expiresAt:{$gt:now}` 未命中）或他用户 requestId 同样返回既有 `Todo item not found or already handled`（不泄露归属/存在性），零副作用，已过期项不出现、他用户项不影响当前用户收件箱；<br/>6) 非法 `action` 枚举由 GraphQL 校验拒绝（返回校验错误，无 resolver 副作用）；`needsYouCount` 与实际收件箱一致；<br/>7) 不改动既有 `respondElicitation` 服务层校验/发布/`markTodoAsResponded`/`markElicitationResolved` 语义 |
| **API-WB-23** | Review 卡片动作 `submitSessionReview`（入参 `SessionReviewAction`）与并发冲突 | 种入当前用户 PENDING Review（含 2 个文件，`files` 为真实 `{path,absPath}[]` 子文档）：<br/>1) 调 `submitSessionReview(id, {fileReviews:{}, comment:'通过意见', status:'approve'})`；<br/>2) 另两条分别以 `{fileReviews:{}, comment:'驳回意见', status:'reject'}` 与 `{fileReviews:{}, comment:'仅评论意见', status:'comment'}` 提交（验证 `fileReviews:{}` 合法、`SessionReviewAction` 枚举 `approve/reject/comment` 使用正确）；<br/>3) 提交后重查收件箱；<br/>4) 对已处理 Review 再提交；<br/>5) 提交非法载荷（键域不在 files、超长文本 >10000、非 plain object）；<br/>6) 错误使用枚举值对照（如 `status:'APPROVED'` 非 `SessionReviewAction`，仅验证 GraphQL 校验拒绝，不作为成功路径） | 1) `approve` 成功：返回 `submitSessionReview.status==='APPROVED'`，DB `status==='APPROVED'`、`comment` 正确、`resolvedAt` 非空，`fileReviews` 保持 `{}` 合法落库；<br/>2) `reject` → 返回/DB 状态 `REJECTED`，`comment` 落库；`comment` → 返回/DB 状态 `COMMENTED`，`comment` 落库（响应枚举为 `SessionReviewStatus` 的 `APPROVED/REJECTED/COMMENTED`）；<br/>3) 收件箱 `review:<id>` 消失、`totalCount`/`needsYouCount` 减 1；<br/>4) 重复提交返回既有 `Review not found or already resolved`（逐字），零第二次写入，收件箱无该项；<br/>5) 非法载荷返回既有 `BAD_USER_INPUT`/校验错误文案（服务端 `validateReviewSubmission` 结构/键域/数量/长度校验不变；不强制 `reject`/`comment` 的 `comment` 非空由前端校验，见 D5）；<br/>6) `status:'APPROVED'` 等错误入参由 GraphQL 枚举校验拒绝，无 resolver/DB 副作用；<br/>7) 与 `needsYouCount` 同步收敛；不改动其他用户/工作区 Review |
| **API-WB-24** | 工作流人类节点通过/打回与不可用实例 | FX7：<br/>1) READY 首节点（HUMAN，无上游）调 `completeHumanNode(instanceId,nodeId,input:'产物A')`；<br/>2) 有上游 RUNNING HUMAN 节点调 `rejectNode(instanceId,nodeId,reason:'需重做')`；<br/>3) REWORK 人类节点调 `completeHumanNode`；<br/>4) 重查收件箱；<br/>5) 对控制器离线/已删除实例调 `completeHumanNode`/`rejectNode`；<br/>6) 首节点调用 `rejectNode`；<br/>7) 非 HUMAN 节点调用 `completeHumanNode` | 1) 完成成功：节点转 `DONE`（或 REWORK→重新提交完成），产物写入黑板/节点符合既有引擎语义；收件箱中该节点项消失（DONE 不再符合 HUMAN 待办条件）；<br/>2) 打回成功：节点转 `REJECT`（下游/上游按既有状态机），收件箱不再返回该 `REJECT` 节点（若上游为 HUMAN 转 REWORK 则按新状态返回新 key/状态，符合契约）；<br/>3) 不可用实例：动作被拒（逐字既有「工作流实例不可用（控制器离线或已删除）...」），数据库状态不变，收件箱仍返回该项且 `unavailableReason` 非空；<br/>4) 首节点打回被拒（逐字既有首节点无上游文案），状态不变；非 HUMAN 完成被拒；<br/>5) 成功/冲突后计数同步；不跨用户/跨工作区越权操作 |
| **API-WB-25** | 工作群组停滞催促 `nudgeWorkgroupMember` 与状态变化 | FX8：<br/>1) 停滞成员调 `nudgeWorkgroupMember(workgroupId, memberId, note?)`（默认 note 与自定义 ≤500 各测）；<br/>2) 重查收件箱；<br/>3) 对已恢复成员（`idleActionCount=0` 或会话 `running`）再次催促；<br/>4) 对已归档/软删组催促；<br/>5) 已销毁/不存在成员催促 | 1) 首次催促成功（既有返回），成员 `idleActionCount` 复位/`idleActionAt` 更新、群消息/未读语义按既有服务不变；<br/>2) 收件箱对应 `workgroup:<id>:<slug>` 项消失、计数减 1；<br/>3) 不再停滞成员催促按既有 `INVALID_STATE`/`NOT_FOUND` 拒绝，收件箱本就不返回该项；<br/>4) 归档/软删组拒绝（既有错误文案），零副作用；<br/>5) 跨工作区/跨租户组/成员零存在性泄露；<br/>6) `note` >500 或格式非法按既有 schema 拒绝 |
| **API-WB-26** | `W1`/`W2`/跨用户越权动作拒绝、全局工作区 `developer` 只读作用域与个人归属拆分 | FX2/FX10：<br/>1) 用户 B（同工作区另一用户或另一租户）尝试对用户 A 的权限/问询/Review/人类节点/工作组成员执行对应 mutation；<br/>2) 团队 `developer` 在普通工作区 `W1`（可写）处理 `W1` 内合法工作区资源动作；<br/>3) 全局工作区 `G` 下：`admin` 建工作流人类节点实例（`G`）与工作组/停滞成员（`G`），`developer` 携带 `x-workspace-id: G` 调 `completeHumanNode`/`rejectNode`/`nudgeWorkgroupMember`；<br/>4) 全局工作区 `G` 下个人归属拆分：<br/>a) `admin` 托管会话的 PENDING PERMISSION/ELICITATION 与 PENDING Review；`developer` 查收件箱并调用 `respondPermission`/`respondElicitation`/`submitSessionReview`（使用 admin 的 requestId/reviewId）；<br/>b) `developer` **本人托管会话**的 PENDING PERMISSION/ELICITATION 与 PENDING Review；`developer` 查收件箱并调用对应 mutation；<br/>5) 只读/无权限下检查收件箱读取、文档/Outbox/Redis 计数，以及成功/拒绝后 `needsYouCount` 收敛 | 1) 跨用户/跨租户/跨工作区动作全部以既有归属/权限错误拒绝（`Todo item not found or already handled` / `Review not found or already resolved` / 既有工作流/工作组无权限文案），不泄露存在性，数据库状态零变化；<br/>2) 普通工作区 `developer` 对可见且允许的工作区资源动作按既有写权限成功消解（若既有规则限制则相应拒绝）；<br/>3) 全局工作区 `G` 的 `developer` 对**工作区资源写动作** `completeHumanNode`/`rejectNode`/`nudgeWorkgroupMember` 均被拒（逐字既有写服务拒绝文案：`global workspace is read-only` / `FORBIDDEN`），DB/Outbox/Redis 零副作用，收件箱仍可读（读取不被只读拦截）且对应项仍在；<br/>4) 全局工作区 `G` 的 `admin` 个人归属项对 `developer` 收件箱**不可见**，`developer` 用 admin 的 requestId/reviewId 调 mutation 返回既有 `Todo item not found or already handled` / `Review not found or already resolved`（逐字），零副作用（`SessionInteraction`/`SessionReview` 不挂 workspace-scope，不调用 `assertWorkspaceWritable`）；<br/>5) `developer` **本人**托管会话的 PERMISSION/ELICITATION/Review 在 `G` 中按既有个人归属与 CAS 口径**允许响应/提交成功**（不被只读拦截；与领域模型「全局工作区 developer 可对自己托管会话执行对话/队列/审批等操作」一致），成功后对应项从收件箱消失、`totalCount`/`needsYouCount` 减 1，且 `developer` 读取/动作权限不扩大到他人项；<br/>6) `needsYouInbox` 对 `developer` 只读读取在 `G` 正常；所有拒绝路径零写入副作用，成功路径计数与收件箱一致 |
| **API-WB-27** | 跨入口处理收敛（详情页 mutation → 收件箱/计数） | 在 `W1` 种入当前用户 PENDING 权限交互、PENDING Review、HUMAN 节点；<br/>1) 不经过 Needs You 逻辑，直接调用既有详情页同款 mutation（`respondPermission` / `submitSessionReview` / `completeHumanNode` / `nudgeWorkgroupMember`）处理；<br/>2) 重新查询 `needsYouInbox` 与 `homeOverview.needsYouCount`；<br/>3) 对已处理项再次从收件箱/接口提交 | 1) 已处理项从收件箱消失且不重复出现；<br/>2) `totalCount`/`needsYouCount` 减少对应数量，无悬浮旧计数；<br/>3) 相同 `key` 不再返回；重复提交返回既有冲突文案但不重复副作用；<br/>4) 未处理项保持原位排序（除被删除项外）且无整表异常/字段变化 |

### 4.4 通知 `needsYouKey`、Web Push 与 Webhook 兼容（`workbench-notifications.test.ts`，`API-WB-28` ~ `API-WB-31`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-WB-28** | Outbox `data.needsYouKey` 生成与 `deepLink` 保持不变 | 通过真实入站路径/既有 helper 生成：<br/>1) `permission_request` todo（带 sessionId/requestId）；<br/>2) `elicitation_request` todo；<br/>3) `session.review.requested`（真实创建 Review 或 `enqueueReviewRequested` 触发路径）；<br/>4) `workgroup.idle.escalated`（成员停滞升级触发或既有检测器路径）；<br/>5) `harness_login_request` todo；<br/>6) `workflow_intervention` todo；<br/>7) `session.status` / `automation.run.failed` 对照；直查 `notificationoutbox` 文档 `payload` | 1) 1) `payload.data.needsYouKey === 'permission:<requestId>'`；2) `'elicitation:<requestId>'`；3) `'review:<reviewId>'`；4) `'workgroup:<workgroupId>:<memberSlug>'`；<br/>2) 5/6/7 `payload.data.needsYouKey` 为 `null`/缺失（不写键）；<br/>3) 四类待办事件的 `payload.deepLink` 与既有口径完全一致（权限/问询 `/sessions/:id#interaction-<requestId>`；Review `/sessions/:id?review=<reviewId>`；工作组 `/workgroups/:id`），未改为 `/needs-you`；<br/>4) `payload.category` 仍是既有 10 类、`eventType` 仍是既有 5 类（未新增）；`payload.data` 其余既有字段（sessionId/todoId/interactionId/reviewId/workgroupId/memberSlug）不变；<br/>5) `notificationoutbox` 无新增字段/索引（`listIndexes` 对照基线）；<br/>6) `workflow_intervention` 与 Harness 登录通知的 `deepLink` 与行为不变 |
| **API-WB-29** | Outbox→Worker→Web Push 投递链路与兼容（VAPID 配置时） | FX9：注册 fake push 接收方与订阅（`seedSubscription` 指向 `startPushReceiver().url`）、写入订阅用户偏好开启对应类别的推送；生成一条待办事件（如 `session.review.requested` 或权限 todo）；等待 Worker 投递（`waitFor` 轮询 outbox/delivery 状态）；再生成一条无 `needsYouKey` 的状态事件（`session.status`）作对照；检查 fake push 接收方收到请求与 outbox/deliveries 状态 | 1) 配置 VAPID 时：两条事件均实际向 fake push 接收方发出 HTTP 请求（接收方 `requests` 增长、`bodyBytes > 0`、状态码非 4xx/5xx）；delivery 状态按既有口径为 `DELIVERED`（或既有 web-active 抑制逻辑按在线状态可断言既有语义；需确保订阅/在线状态夹具满足投递条件）；<br/>2) Outbox 持久化记录保留 `payload.data.needsYouKey` 原值待办项、无键项保持无键；`deepLink` 不变；<br/>3) 未配置 VAPID 时：按既有 `web-push-not-configured` 跳过投递且不影响 Outbox 持久化/其他渠道（`skipIf(!HAS_VAPID)` 子项显式标注）；<br/>4) 精确推送 JSON `url=/needs-you?focus=<encoded>&workspaceId=<encoded>`、`needsYouKey`、`workspaceId`、无键回退 `deepLink`、4KB 截断保留键/URL 由 L2 `web-push-adapter.test.ts` 断言（本用例不重复加密解密）；<br/>5) 不改变既有 `TTL`/`urgency` 逻辑（通过既有通知渠道测试回归；本用例验证投递与持久化） |
| **API-WB-30** | Webhook 出站回归：不携带 `needsYouKey`、字段/签名不变 | FX9：配置本地 Webhook 接收方（`startWebhookReceiver`，订阅 `PERMISSION_REQUEST`/`SESSION_REVIEW_REQUESTED`/`WORKGROUP_INTERVENTION` 等）、触发对应待办事件（含带 `needsYouKey` 的四类之一与无键事件）；等待 worker 投递；检查接收方记录 `X-ZAG-Event`、`X-ZAG-Delivery`、`X-ZAG-Signature-256` 与 JSON 请求体（同时直查 Outbox `payload.data` 确认源事件确实带 `needsYouKey`） | 1) 接收方收到请求，`X-ZAG-Event` 为既有 5 类事件名之一；`X-ZAG-Delivery === payload.eventId`；`X-ZAG-Signature-256` 以 `sha256=` 开头并可经 `verifySignature(secret, rawBody, header)` 验证通过（同一原始字节）；<br/>2) 请求体字段严格为既有 Webhook 契约字段：`eventId/eventType/category/occurredAt/tenantId/workspaceId/title/summary/deepLink/data`；`data` 仅含既有白名单字段（`sessionId/todoId/interactionId/reviewId`，自动化失败可选 `automationTriggerId/automationRunId`），**不含 `needsYouKey`/`workspaceId` 以外的额外键**；<br/>3) `deepLink` 与 Outbox 原值一致（未被改为 `/needs-you`）；<br/>4) 摘要/title 不透传 Webhook 密钥/原始报文/待办正文；<br/>5) `contracts/notification-webhook.md` 字段表与实现一致（可在测试内静态核对契约或由 L1/L2 覆盖；本用例验证线上行为） |
| **API-WB-31** | 无新增通知类别/事件/偏好项与契约兼容 | 1) GraphQL introspection `NotificationCategory` 枚举值集合（仍为既有 10 类，不含新值）；<br/>2) `notificationPreferences` 查询/更新既有 10 类结构不变（不新增分类键）；<br/>3) 校验 `NotificationEventEnvelope.data` 允许有可选的 `needsYouKey`（通过 Outbox 文档验证）但 Outbox schema 无新增数据库字段；<br/>4) 既有 `workflow_intervention`、Harness 登录、会话状态等事件行为与深链回归（触发/既有种子，断言无 `needsYouKey` 且深链/类别/偏好语义不变）；<br/>5) 既有通知偏好/设置测试回归（`notification-settings.test.ts`） | 1) `NotificationCategory` 枚举与 `contracts/notification.graphql` 完全一致（10 类）；无新增 `eventType`（`todo.created`/`session.status`/`session.review.requested`/`workgroup.idle.escalated`/`automation.run.failed`）；<br/>2) `NotificationPreferences` 文档/接口无新类别键，默认/更新行为零变化；<br/>3) `notificationoutbox` schema 索引与字段清单无新增（对照 `listIndexes('notificationoutbox')` 基线）；`payload.data.needsYouKey` 仅作为 JSON 内可选键；<br/>4) 既有事件 `deepLink`/标题/摘要/类别/偏好口径不变；<br/>5) `notification-settings` 既有断言 10 类全绿 |

### 4.5 索引迁移、不变量与存量回归（`workbench-needs-you.test.ts` / `schema-index-invariants.test.ts`，`API-WB-32` ~ `API-WB-33`）

| 编号 | 场景 | 输入与操作 | 精确断言 |
|---|---|---|---|
| **API-WB-32** | 迁移 `053` 索引不变量与幂等、既有集合索引保持 | 1) `listIndexes('sessioninteractions')` 校验索引存在/键/名称/options；<br/>2) 校验既有索引：`uniq_session_interaction_id`（unique）、`session_interaction_session_created`、`session_interaction_session_status_expires`、`session_interaction_elicitation`（sparse）仍存在且键不变；<br/>3) 直连 DB 读取 `migrations` 账本/或重复调用迁移 `run()`（只读副本/测试进程）验证幂等（再次 run 不报错/不重复/不改数据）；<br/>4) `listIndexes('sessionreviews')` 校验无本次新增索引（既有 `session_review_status_created` 保持）；<br/>5) 校验 `needsYouInbox` 实际查询计划使用新索引（`explain` 或查询延迟/命中观察，至少确认索引存在与键匹配）；<br/>6) 校验文档 `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md` 中索引描述与实现名称/键一致 | 1) `sessioninteractions` 新索引：`name==='session_interaction_user_status_expires'`、`key` 规范化后严格为 `{tenantId:1,userId:1,status:1,expiresAt:1}`、非 unique/TTL/partial（或按声明无额外冲突选项）；<br/>2) 既有四个索引全部仍在且键/选项不变；<br/>3) 迁移重复执行无异常、无数据改写（集合文档数/样本不变）；<br/>4) `sessionreviews` 索引集合不含本次新增索引项（既有保持）；<br/>5) 新索引用 keys 与提案 §4.2 / 模型声明一致；<br/>6) 若发现模型/迁移/领域文档任意不一致，用例失败（同 PR 修正） |
| **API-WB-33** | 存量核心套件零回归 | 串行运行：<br/>`tests/api/src/agent-api/home.test.ts`（homeOverview 既有字段/嵌套惰性/降级）、`notification-settings.test.ts`、`notification-outbox.test.ts`、`notification-channels.test.ts`、`session-review.test.ts`、`session-review-lifecycle-hardening.test.ts`、`permission.test.ts`、`elicitation.test.ts`、`workgroup-optimization.test.ts`、`schema-index-invariants.test.ts`（含新增断言） | 1) 上述既有套件全部用例通过、无 skip 扩大（除既有环境依赖 skip 外不新增 skip）；<br/>2) `home.test.ts` 的 `HOME_OVERVIEW` 既有字段与嵌套惰性解析无回归（新增 `needsYouCount` 不影响既有选择集/响应时间）；<br/>3) 既有通知偏好 10 类/Outbox/Webhook/Web Push 行为无回归；<br/>4) 既有 Review/权限/问询/工作组状态机与错误文案无回归；<br/>5) 既有索引不变量测试（含本次新增 `sessioninteractions` 断言）全绿 |

---

## 5. 失败判定与执行纪律

### 5.1 阻断性失败判定（命中任一条即整体 FAIL）

1. **契约与权限隔离红线**：
   - `quickJumpSearch`/`needsYouInbox`/`HomeOverview.needsYouCount` 返回任何跨租户/跨工作区/无权限实体，或以标题/ID/路径/`totalCount`/`truncated` 隐式泄露不可见项存在性；
   - `SESSION` 返回归档/工作流节点/工作组角色会话或同工作区他人 Bot 会话；`BOT`/KB 检索越过 `WorkspaceContext`/`resolveKnowledgeBaseAccess` 口径或返回人设/记忆/正文；仓库只读知识库命中；离线/未删控制器目录/离线控制器出现；
   - `needsYouInbox` 返回他人私有交互/Review、跨工作区/已删除会话（`Session` 文档不存在）孤儿项、过期/终态项；归档会话（`archivedAt` 非空但文档存在）的有效 PENDING 项被误过滤（归档仅分组不应排除）或已删除会话被误返回；Review 因 `listByUser` 20/50 截断漏项或原始 `{path,absPath}` 子文档 `files` 被误清洗为空；`WORKGROUP_STALLED` 与 `idleStalled` 常量/口径不一致；`WORKFLOW_HUMAN_NODE` 过滤/`canReject`/`unavailableReason` 与既有状态机不符；
   - 任意卡片动作绕过既有归属/只读/离线实例校验；跨用户/跨工作区动作可成功；全局工作区 `developer` 对工作区资源写动作（`completeHumanNode`/`rejectNode`/`nudgeWorkgroupMember`）未被拒或产生 DB/Outbox/Redis 副作用；`developer` 对 `G` 中他人个人归属的 PERMISSION/ELICITATION/SESSION_REVIEW 可见或可提交，或对本人归属项被错误只读拦截（应按既有个人归属/CAS 口径允许）；创建者/用户被移出后仍可操作或收件箱泄露；
   - 响应/错误信息/日志包含待办正文、Diff 内容、语音转写、Schema 表单值、令牌/密钥或内部堆栈。
2. **通知与深链契约红线**：
   - 四类待办事件缺失 `needsYouKey` 或键格式错误；非待办事件（Harness 登录、`workflow_intervention`）错误写入键；`deepLink` 被改为 `/needs-you`；
   - Webhook 出站载荷出现 `needsYouKey`/额外字段/签名变化/白名单字段丢失；Web Push 投递破坏既有 TTL/urgency/4KB 约束或推送 URL 非同源（L2 精确断言，L3 投递回归）；
   - 新增 NotificationCategory/事件/偏好/Outbox 字段/索引或改动通知契约。
3. **索引与迁移红线**：
   - `sessioninteractions` 新索引缺失、键/名称与模型/迁移/领域模型不一致；既有索引被 drop/改写；迁移 053 非幂等或改写业务数据；启动迁移失败阻断服务。
4. **测试与回归红线**：
   - 任一 API-WB 用例失败/超时，尤其是 `API-WB-10` p95 > 200ms（排除环境抖动前不得放宽阈值）、`API-WB-14` 25 条 Review 未全部返回、`API-WB-18` `needsYouCount` 与 `totalCount` 不一致、`API-WB-32` 索引缺失；
   - 既有 `API-WB-33` 套件回归失败或新增 skip 掩盖失败；与 `tests/e2e` 并行导致假失败（执行纪律违规需重跑）。
5. **执行纪律**：
   - 仅用 Aspire 编排启动服务，禁止直接 `docker` 命令；`tests/api` 串行且不与 `tests/e2e` 并行同一套服务；重跑前重启 Aspire 实例；
   - 等待异步使用 `waitFor`/明确响应，禁止固定 `sleep`/无条件重试掩盖竞态；fake controller 引入延迟变体避免秒回掩盖竞态；
   - 用例失败信息不得输出敏感业务正文/令牌/原始请求体；只清理本用例数据，禁止 `dropDatabase`；
   - 所有用例与断言必须与 `contracts/home.graphql`、`contracts/notification*.{graphql,md}` 及技术提案 §3–§5 保持唯一口径；实现阶段如发现契约/领域文档与代码事实不符，须同 PR 修正并同步更新本 Spec 对应断言，而非放宽断言绕过。

### 5.2 通过准则

- `API-WB-01` ~ `API-WB-33` 全部用例通过（VAPID 子项在未注入环境按既有约定显式 skip 并标注 `(需 VAPID)`，其余断言不得跳过）；
- `tests/api/src/agent-api/workbench-*.test.ts` 与 `schema-index-invariants.test.ts` 全绿且无新增未处理 error；
- 既有回归（`API-WB-33` 所列套件）全绿；
- 安全红线零命中、响应/日志零敏感内容泄露、索引与迁移不变量满足；
- 本 Spec 与实现方案 [[20261225-feat-workbench-split-quick-jump.md]] 验收 checklist 对应项勾选一致。

---

## 6. 相关文档

- [[20261225-feat-workbench-split-quick-jump.md]] — 实现方案（任务、计划期裁决、上线单）
- [[../proposals/20261225-feat-workbench-split-quick-jump.md]] — 技术提案（契约/排序/数据模型权威）
- [[../../product/draft/20261225-workbench-split-quick-jump.md]] — 产品方案（PRD v1.0）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]]、[[../../knowledges/domain/02-上下文地图.md]]
- `.agents/skills/z-test/integrate-test-api.md` — API 集成测试编写与执行规范
- `tests/api/AGENTS.md` — 测试环境、变量与执行纪律
