---
description: 工作台多窗格自由分屏、全局快速跳转（Cmd+K）与移动端 Web「Needs You」聚合收件箱实现方案（Issue #894 / 父方案 #888 P1-6）：按 contract / backend / frontend / infra / qa 拆解可执行任务与精确文件改动、实现顺序、TDD/DDD 落点、四层测试矩阵、053 索引迁移、上线单与计划期裁决
type: Permanent
tags: [工作台, 多窗格分屏, 快速跳转, Needs You, 实现方案]
---

# 工作台多窗格自由分屏、全局快速跳转与移动端「Needs You」打磨 - 实现方案

- **关联 PRD**：[[../../product/draft/20261225-workbench-split-quick-jump.md]]（v1.0）
- **关联技术提案**：[[../proposals/20261225-feat-workbench-split-quick-jump.md]]（v1.0；架构、GraphQL 契约全文、数据模型、排序/派生口径与安全/性能决策以此为准，本文不重复抄写）
- **配套 API 集成测试 Spec**：[[20261225-feat-workbench-split-quick-jump-api-spec.md]]
- **关联 Issue / PR**：[Deliay/z-agent-gear#894](https://github.com/Deliay/z-agent-gear/issues/894)（父方案 #888 P1-6）/ 分支 `feature/20261225-workbench-split-quick-jump`（PR #913）
- **计划版本**：v1.0
- **创建日期**：2026-12-25
- **作者**：ZeroAsh Agent
- **feat-branch**：`feature/20261225-workbench-split-quick-jump`
- **领域模型影响**：上游方案已随同一分支/PR 同步更新 12 份领域模型文档（`00-领域模型库-索引.md`、`01-通用语言-术语表.md`、`02-上下文地图.md`、`30-控制器/00-上下文概览.md`、`50-会话与交互/00-上下文概览.md`、`50-会话与交互/01-聚合与实体.md`、`60-工作流/00-上下文概览.md`、`C0-工作群组/00-上下文概览.md`、`B0-知识库/00-上下文概览.md`、`D0-渠道集成/00-上下文概览.md`、`D0-渠道集成/01-聚合与实体.md`、`F0-常驻Bot/00-上下文概览.md`）。本计划**不新增持久化聚合、集合、字段或状态机**；实现阶段若发现代码事实与领域模型不一致，以代码为准同 PR 回写修正（规范见 `docs/engineering/common-rules.md`「Domain Model Sync」）。

> 本文只做从已评审技术提案到可执行工程任务的拆解；契约完整 SDL 注释、架构图、排序/派生公式与安全边界请直接查阅 [[../proposals/20261225-feat-workbench-split-quick-jump.md]] §2–§6。

---

## 1. 目标与范围

### 1.1 目标

将技术提案拆解为按阶段可执行、按子项目可并行、按 TDD 可验证的实现蓝图，交付五条闭环：

1. **契约先行**：冻结 `contracts/home.graphql` 增量（`quickJumpSearch`、`needsYouInbox`、`HomeOverview.needsYouCount` 及配套类型/枚举），无新增 mutation、无破坏性字段变更；后端手写 SDL 双写守卫与前端 `graphql:codegen` / `graphql:check` / `build` 同步。
2. **后端只读聚合（`servers/agent-api`）**：落地 `QuickJumpSearchService`（7 源并行只读检索、NFKC/小写/token 匹配评分、稳定排序、单源 150ms 预算降级）、`NeedsYouInboxService`（5 源并行只读聚合、派生截止时间、统一排序、`countOnly` 轻量投影、Mongo `Mixed` 清洗与单条容错）、`home` resolver/schema 增量与 `HomeOverview.needsYouCount` `degrade` 接入；`sessioninteractions` 新增读路径复合索引（幂等迁移 `053`，模型声明同源）。
3. **通知与深链增量**：Outbox `payload.data` 仅对既有待办类事件追加可选 `needsYouKey`；Web Push 适配器统一构造同源 `/needs-you?focus=<key>&workspaceId=<id>` URL 并写入载荷；Webhook 出站白名单、`contracts/notification-webhook.md`、通知类别/事件/偏好保持零变化。
4. **前端工作台体验（`apps/agent-web`）**：会话级多窗格工作台（对话 + 最多 2 个预览窗格、拖拽/右键移动与拆分、分隔条、编码/前端调试/Review/专注对话预设、`localStorage` 版本化持久化、响应式无损折叠、单实例内容宿主 Portal 保活）；全局 `CommandPalette`（替代 `QuickCreatePanel`，`Cmd/Ctrl+K` 捕获优先、IME 安全、焦点恢复、最近访问、6 个快捷动作、工作区切换清空）；移动端 Needs You 聚合页与五类卡片（倒计时、语音听写、简化 Diff 摘要、卡片内处理、连续消解、5s 可见性轮询 + SSE 失效）、首页置顶卡与概览徽标、Web Push 同源深链解析。
5. **全分层验证与上线收口（infra / qa）**：补齐 L1 静态契约、L2 后端单元与前端 `unit`/真实 Chromium `browser`、L3 `tests/api` 独立 API Spec 套件、L4 精简 2 条全栈 E2E 黄金路径；交付上线单、回滚方案、监控告警与环境变量清单。

### 1.2 在范围

- **contract**：`contracts/home.graphql` 增量；`servers/agent-api/src/graphql/schemas/home.ts` 与契约双写守卫。
- **backend**：`servers/agent-api`（models / migrations / services / graphql / notification 更新与单测）；`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 纳入零业务改动审计。
- **frontend**：`apps/agent-web`（GraphQL Codegen、多窗格 store/组件、命令面板、Needs You 页与卡片、首页/导航/路由、Service Worker、L1/L2 测试）；`apps/admin-web` 纳入零改动审计。
- **infra**：确认既有 `FRONTEND_URL`、`PUBLIC_BASE_URL`、`VAPID_*` 在 Aspire dev/publish 模式透传；`public/sw.js` 静态发布与缓存头校验；无新增依赖、无新增环境变量、无 AppHost 代码改动（核验项见 §3.4）。
- **qa**：`tests/api` 新增独立套件与回归；`tests/e2e` 2 条 `isolated` 黄金路径；四层测试矩阵与上线 checklist。

### 1.3 不在范围

- 不新增 GraphQL mutation、不新增待办集合/状态机/第二套事实源；卡片动作全部复用既有 mutation。
- 不新增通知类别、事件类型、通知偏好项、Outbox 集合字段/索引、Webhook 契约字段或 Redis 通道/缓存键。
- 不实现移动端多窗格编排或移动端 `Cmd/Ctrl+K` 命令面板（`<768px` 保持既有 4 Tab 极简核心）。
- 不纳入仓库只读知识库文档到 `quickJumpSearch`（仅平台托管知识库文档，口径以提案 §3.1.1 为准）。
- 不实现跨设备同步布局/最近访问、终端 PTY 令牌持久化恢复、拖拽撤销栈、团队级默认布局分享。
- 不实现原生 TUI 双轨接入本身（P1-5 负责）；仅保证未知 `kind` 可扩展与标签/窗格接入点兼容。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 无业务代码改动。

### 1.4 领域模型同步核对

上游已同步 12 份领域模型文档；本计划不新增概念，但实现阶段须核对并处理以下事实一致性（差异须同 PR 回写）：

1. `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`：`sessioninteractions` 新增索引键与迁移 `053`、Mongoose `schema.index` 声明（含名称）逐字一致。
2. `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`：`SESSION_REVIEW` 直查口径（不经 `listByUser` 20/50 截断）实现与文档一致；`SessionInteraction` 所属会话过滤为纯工作区可见性（不额外排除工作流/工作组节点会话；不加 `archivedAt` 过滤，归档会话有效项仍可见，硬删除会话无文档自然排除）；Review 原始 `files` 为 `{path,absPath}[]` 子文档数组，输出映射为 `string[]`。
3. `docs/knowledges/domain/D0-渠道集成/00-上下文概览.md` 与 `01-聚合与实体.md`：`needsYouKey` 仅写 Outbox `payload.data` 且仅由 `WEB_PUSH` 适配器消费；Webhook 出站 `data` 不携带该键；Web Push URL 由服务端统一构造并由 `sw.js` 做同源校验。
4. `docs/knowledges/domain/60-工作流/00-上下文概览.md`、`C0-工作群组/00-上下文概览.md`、`B0-知识库/00-上下文概览.md`、`F0-常驻Bot/00-上下文概览.md`、`30-控制器/00-上下文概览.md`：`needsYouInbox`/`quickJumpSearch` 各来源过滤与动作复用语义与代码一致。
5. 如实现期间发现 `sessionService.findAllByUser`、`loader`、`webhook-adapter` 白名单等代码事实与上述文档不一致，以代码为准同 PR 修正文档或实现，不新增第二口径。

---

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 · 契约与双写守卫<br/>contracts/home.graphql + schemas/home.ts + home.test.ts"]
    P1["Phase 1 · agent-api 基础读模型<br/>053 迁移 + 模型索引 + QuickJump Service + NeedsYou Service"]
    P2["Phase 2 · agent-api 入口与通知<br/>home resolver 增量 + needsYouCount + event-publisher + web-push-adapter"]
    P3["Phase 3 · agent-web L1 与纯逻辑<br/>graphql:codegen + types + apollo-cache<br/>workbench-layout / preview store / recents / needs-you lib"]
    P4["Phase 4 · agent-web 工作台与命令面板<br/>Workbench 视图/Portal 保活 + CommandPalette + MainLayout 替换"]
    P5["Phase 5 · agent-web Needs You 与 PWA<br/>/needs-you 五类卡片 + 首页卡/徽标 + sw.js 深链 + 目录筛选"]
    P6["Phase 6 · QA 分层与上线收口<br/>L2 unit/browser + L3 tests/api + L4 E2E + 上线单"]

    P0 --> P1
    P0 --> P3
    P1 --> P2
    P3 --> P4
    P4 --> P5
    P2 --> P6
    P5 --> P6
```

| 阶段 | 前置依赖 | 并行策略 | 阶段出口标准 |
|---|---|---|---|
| **Phase 0** | 无 | 顺序（先契约后双写守卫） | `contracts/home.graphql` 增量落地；`servers/agent-api` `home.test.ts` 契约双写守卫红→绿；`apps/agent-web` `graphql:codegen` 可生成 |
| **Phase 1**（agent-api 读模型） | Phase 0 | QuickJump/NeedsYou/迁移 可并行（先写测试） | `pnpm --dir servers/agent-api test -- src/services/quick-jump src/services/needs-you src/migrations/053*` 全绿 |
| **Phase 2**（agent-api 入口与通知） | Phase 1 | resolver / notification 可并行 | `pnpm --dir servers/agent-api run build`、`test`、`lint` 全绿；`no-console` 守卫覆盖新文件 |
| **Phase 3**（agent-web 纯逻辑） | Phase 0 | 工作台/命令面板/NeedsYou 纯逻辑可并行 | `pnpm --dir apps/agent-web run graphql:check`；`test:unit` 新增纯函数/store 测试全绿 |
| **Phase 4**（agent-web 工作台与命令面板） | Phase 3 | Workbench 视图、CommandPalette 可并行 | `Workbench`/`GlobalCommandPalette` 相关 `unit` + `browser` 全绿；旧 `QuickCreatePanel` 测试迁移完成 |
| **Phase 5**（agent-web Needs You 与 PWA） | Phase 3（页面依赖 Phase 4 的 `MainLayout` 挂载） | 卡片、首页卡、PWA、目录筛选 可并行 | `/needs-you` 五类卡片与深链、`MainLayout` 徽标、`HomePage` 卡、`sw.js` 测试全绿 |
| **Phase 6**（QA） | Phase 2 + Phase 5 | L3 API 与 L4 E2E **禁止并行跑在同一 Aspire 实例**（串行执行） | `tests/api` 新增 + 回归全绿；2 条 E2E 黄金路径稳定；`playwright test --list` 校验归属 `isolated` |

> 契约改动完成前不得进入后端 schema/前端 codegen 实现；所有核心模块遵循 TDD「红→绿→重构」（见 §4）。

---

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 `contract`（唯一接口事实源）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| C1 | `contracts/home.graphql` | 修改 | 按提案 §3.1 追加 `QuickJumpKind` / `QuickJumpItem` / `QuickJumpResult`、`NeedsYouKind` / 5 类 payload / `NeedsYouItem` / `NeedsYouInbox`；在**既有 `type HomeOverview` 体内追加** `needsYouCount: Int!`（不写 `extend`）；追加 `extend type Query { quickJumpSearch(query: String!, limit: Int = 20): QuickJumpResult! needsYouInbox(limit: Int = 50): NeedsYouInbox! }`；保留全部契约注释（limit 边界、无 `WorkspaceContext` 回退、`workspaceId` 可空、Mixed 清洗、无新增 mutation）。 |
| C2 | `contracts/notification-webhook.md` | 核对（预期不改） | 确认 `data` 仍仅列既有引用字段（含 automation 字段）；本轮 `needsYouKey` 仅写 Outbox 并由 Web Push 消费，不改 Webhook 契约字段白名单。 |
| C3 | `contracts/observability.md` | 核对（预期不改） | 无新增密钥/签名头/敏感字段；新增日志只记低基数字段（禁止 query 原文、Diff、转写、令牌、Schema 值、待办正文）。 |

### 3.2 `backend`

#### 3.2.1 `servers/agent-api`（核心实现落点）

**A. 索引模型与迁移**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B1 | `servers/agent-api/src/models/session-interaction.ts` | 修改 | 仅在 Schema 增加 `sessionInteractionSchema.index({ tenantId: 1, userId: 1, status: 1, expiresAt: 1 }, { name: 'session_interaction_user_status_expires' })`；字段/状态机/既有索引不变；与迁移 `053` 同名同键（dev `autoIndex` 与生产迁移一致）。 |
| B2 | `servers/agent-api/src/migrations/053-session-interaction-inbox-index.ts` + `.test.ts` | 新增 | 导出 `SESSION_INTERACTION_INBOX_INDEX`（`collection: 'sessioninteractions'`，keys `{ tenantId: 1, userId: 1, status: 1, expiresAt: 1 }`，name `session_interaction_user_status_expires`）与 `run()`；复用 `ensureIndex` 幂等创建（零数据改写、不 drop 既有索引）；`!mongoose.connection.db` 时 `log.warn` 并跳过返回；真实 `ensureIndex` 异常按 `051`/`052` 实际风格上抛给 `runMigrations` 外层统一 `try/catch` 兜底（不在迁移内吞异常）；`logger.child({ component: 'migration/053-session-interaction-inbox-index' })`，无 `console.*`；单测断言缺 DB 告警跳过、幂等重复 run、索引异常上抛由 runner 兜底。 |
| B3 | `servers/agent-api/src/index.ts` | 修改 | import `053-session-interaction-inbox-index` 并注册到启动迁移数组 `migration052BotIndexes` 之后（迁移号 `053`；注意仓库已存在两个 `052-*`，不可复用 052）；迁移执行顺序仍先于请求服务与后台调度器启动；不新增启动后任务。 |

**B. QuickJump 只读检索（`services/quick-jump/`）**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B4 | `servers/agent-api/src/services/quick-jump/types.ts` | 新增 | 定义 `QuickJumpKind`（7 类固定顺序常量）、`QuickJumpItem`、`QuickJumpResult`、`QuickJumpSourceResult`、候选上限公式 `min(max(limit * 3, 30), 60)` 与总预算常量（单源 150ms、总 150ms）；仅供服务与 resolver 映射使用。 |
| B5 | `servers/agent-api/src/services/quick-jump/match.ts` + `match.test.ts` | 新增 | 纯函数：query `trim` + Unicode NFKC + `toLocaleLowerCase` + 空白切分 tokens（AND）；regex 特殊字符转义；字段匹配评分（全字段精确 > 前缀 > token 边界 > 子串，多 token/多字段组合）；稳定排序比较器（score desc → kind 固定顺序 → `updatedAt` desc（空值末）→ `id` asc）；route 构造 helper（`/sessions/:id`、`/bots/:id`、`/settings?controllerId=`、`/sessions?workingDirectoryId=`、`/workflows/:id`、`/workgroups/:id`、`/knowledge-bases/:kbId/:encodedPath` 与 `knowledge-base-path` 同口径）；`highlight` 不在服务端做（仅返回纯文本）。单测覆盖空 query、特殊字符、多 token、稳定 tie-break、KB 路由编码。 |
| B6 | `servers/agent-api/src/services/quick-jump/quick-jump-search-service.ts` + `.test.ts`；协同修改 `servers/agent-api/src/services/bot/bot-service.ts`、`services/knowledge-base-service.ts`、`services/workflow/instance.ts` 及各自 `.test.ts` | 新增 / 修改 | `QuickJumpSearchService.search(userId, query, limit)`：`getWorkspaceContext()`；7 源并行（`Promise.allSettled` + 单源 150ms 超时包装，异常/超时 `warn` 结构化日志并 `partial=true`，不返回内部错误细节）；每源**严格轻量投影**、复用既有可见性入口（不调用会加载重字段的通用 list）：<br/>· `SESSION` 直接复用 `sessionService.findAllByUser(userId, { includeWorkflowSessions: false, archived: false })`，不另写查询条件（天然含 workflow/workgroup 排除与 Bot 个人归属 `$and`）；匹配 `title/cwd/worktreePath/worktreeBranch`；<br/>· `BOT` 仅 `ws` 存在时调用新增 `botService.listForQuickJump(userId)`（无上下文安全跳过 + `partial=true`）：同源 `requireContext`/workspace-scope 与硬删除可见性（无 `deletedAt`），仅 `.select('_id name slug description scope runtimeMode updatedAt')`.sort({updatedAt:-1,_id:1})、不加载 `soulMarkdown`/`soulMarkdownCache`/`memoryMarkdownCache`、不触发 `deriveBindingsMap`；匹配 `name/slug/description`，不读人设/记忆正文；<br/>· `CONTROLLER` 复用 `controllerService.findAllByUser(userId)` 过滤 `status === 'online'`；<br/>· `WORKING_DIRECTORY` 复用 `workingDirectoryService.findAllByUser(userId)`（已含在线未删控制器口径）；<br/>· `WORKFLOW_INSTANCE` 调用新增 `workflowInstanceService.listLight(userId, { archived: false })`（同源 `actorFilter` + `deletedAt:null` + `archivedAt` + workspace-scope，仅 `.select('_id name controllerId workingDirectoryId resourceWorkspaceId nodes.nodeId nodes.name nodes.type nodes.status nodes.description nodes.dependsOn nodes.startedAt nodes.createdAt nodes.sessionId finishedAt deletedAt archivedAt lastNodeName currentNodeNames createdAt updatedAt')`，不加载 `blackboard`/`blackboardTrash`/`blackboardUpdatedAt`/`additionalPrompts`/`nodes[].prompts`/`nodes[].agentConfig`），过滤 `finishedAt == null`，匹配 `name` + 当前/最后节点名；<br/>· `WORKGROUP` 调用 B7 新增 `listActiveGroupsForQuickJump(userId)` 过滤 `status === 'ACTIVE'` 且 `deletedAt === null`，匹配 `name/goal`，`subtitle` 用一次轻量成员计数（`memberCount`）+ 状态，不装配消息/未读；<br/>· `KNOWLEDGE_BASE_DOCUMENT` 仅 `ws` 存在时调用新增 `knowledgeBaseService.listTreeForQuickJump(userId)`（内部复用 `list` 的可见库集与 `resolveKnowledgeBaseAccess().visible && canRead`，`KnowledgeBaseDocument` 显式 `.select('_id knowledgeBaseId path title tags description createdAt updatedAt')` 不加载 `content`；仅平台托管库），匹配 `title/path/tags/description`，不读正文；<br/>· 每源候选上限 `min(max(limit*3,30),60)`、内存合并评分取前 `limit`、`truncated = 任一来源达到候选上限 \|\| 合并命中数 > limit`、`workspaceId = ws?.id ?? null`；<br/>· 日志 `component: 'quick-jump'`，span `quickjump.search` 记分支计数与耗时，不记录 query 原文与正文。单测用 service/model mock 验证 7 源注入、各轻方法 `.select()` 最小字段断言、降级/partial、无上下文跳过 Bot/KB、排序截断与预算。 |
| B7 | `servers/agent-api/src/services/workgroup/summary.ts` + `summary.test.ts` | 修改 | 新增**两个分离的轻量投影**（同一过滤源：`actorFilter(userId)` + `deletedAt: null` + `status: 'ACTIVE'`，由 workspace-scope 插件注入当前工作区；避免误用 `listViews` 装配消息/未读明细）：<br/>· `listActiveGroupsForInbox(userId): Promise<Array<{ id: string; name: string; status: 'ACTIVE' }>>`：仅 `.select('_id name status').sort({ createdAt: -1, _id: 1 })`，**不读取 32KB `goal`/`updatedAt`/成员**，供 Needs You（含 `countOnly`）使用；<br/>· `listActiveGroupsForQuickJump(userId): Promise<Array<{ id: string; name: string; goal: string; status: 'ACTIVE'; updatedAt: string; memberCount: number }>>`：`.select('_id name goal status updatedAt').sort({ createdAt: -1, _id: 1 })`，再以**一次** `WorkgroupMember.aggregate`（match `tenantId:{$in: tenantIds}` + `workgroupId:{$in: groupIds}` + `kind:{$ne:'HUMAN'}`，group count）计算非 HUMAN 成员数（不查未读/消息），`updatedAt` 取组文档 `updatedAt` 的 ISO，供 QuickJump `name/goal` 匹配、`updatedAt` 稳定 tie-break 与 `subtitle`（成员规模/状态）拼装。单测断言两者 select 字段集、goal 仅在 QuickJump 投影读取、聚合仅 1 次且无消息查询。 |

**C. Needs You 只读聚合（`services/needs-you/`）**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B8 | `servers/agent-api/src/services/needs-you/keys.ts` + `keys.test.ts` | 新增 | 稳定键纯函数：`permissionKey(interactionId)`、`elicitationKey(interactionId)`、`reviewKey(reviewId)`、`workflowHumanNodeKey(instanceId,nodeId)`、`workgroupStalledKey(workgroupId,memberSlug)`；与 `NeedsYouItem.key`、Web Push `needsYouKey` 单一来源。 |
| B9 | `servers/agent-api/src/services/needs-you/sanitize.ts` + `sanitize.test.ts` | 新增 | 纯映射清洗：`sanitizePermissionPayload`（`toolCall` 仅当对象且 `toolCallId` 非空字符串时按白名单字段构造，`title/kind` 仅字符串、`rawInput/locations` 仅 JSON-safe 值否则 `null`，否则 `toolCall=null`；`options` 仅保留 `optionId/name` 非空字符串且 `kind ∈ {allow_once,allow_always,reject_once,reject_always}`，按 `optionId` 去重、兜底 `[]`）；`sanitizeElicitationPayload`（`mode` 仅 `form/url` 否则 `null`；`message/url` 非字符串→`null`；`requestedSchema` 非 plain JSON→`null`）；`sanitizeReviewPayload`（`SessionReview.files` 在 MongoDB 原始文档中为 `{ path: string, absPath: string }[]` 子文档数组（`models/session-review.ts#sessionReviewFileSchema`）：必须从每个子文档提取非空字符串 `entry.path`（同时兼容历史/畸形纯非空字符串项直接取值），丢弃 `null`/数字/缺 `path`/空串/非法对象；`files` 输出 `string[]`；`summary` 非字符串→`null`）；`isPlainJson`/字符串截断 helper。单测覆盖缺失/畸形/重复项/数组/对象及 `{path,absPath}` 混合形态。 |
| B10 | `servers/agent-api/src/services/needs-you/sort.ts` + `sort.test.ts` | 新增 | 纯过滤与排序：过滤 `expiresAt <= now` 等无效项由来源层完成；排序规则严格按提案 §3.1.2：有 `expiresAt` 组在前按升序，无截止组按紧迫度 `WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE > SESSION_REVIEW`，再按 `createdAt` 升序 → `key` 升序；`compareNeedsYouItems`、`urgencyRank`、`isExpired` 导出；单测覆盖混合组、同紧迫度、空/非法时间。 |
| B11 | `servers/agent-api/src/services/needs-you/needs-you-inbox-service.ts` + `.test.ts` | 新增 | `NeedsYouInboxService.list(userId, limit)` 与 `count(userId)`（`countOnly`）：5 源并行 `Promise.allSettled` + 超时包装；**每源只投影最小字段**（`countOnly` 只取归属/状态/超时/会话主键等，不拉取 `requestedSchema`/`toolCall`/`summary`/`files` 等载荷；列表路径仅在最终装配项时读取展示字段）：<br/>1. `PERMISSION`/`ELICITATION`：复用 `SessionInteraction` 模型；按请求上下文显式 `tenantId`（无上下文由 `applyTenantScope` 注入）+ `userId` + `status:'PENDING'` + `expiresAt:{$gt:now}` 走新索引；仅投影最小字段（列表路径 `.select('_id interactionId kind mode message requestedSchema url toolCall options expiresAt createdAt sessionId')`，`countOnly` 仅 `_id sessionId expiresAt status`）；批量加载所属 `Session`：`Session.find({ _id: { $in: sessionIds }, ...actorFilter(userId) }).select('_id title').lean()`（有上下文由 Session 的 workspace-scope 插件注入当前工作区，无上下文按 `actorFilter(userId)` 回退；**不额外加 `archivedAt` 过滤**——归档仅分组、不终止会话，归档会话中的有效 PENDING 交互仍返回；`Session` 为硬删除无 `deletedAt` 字段，已删除会话因 Session 文档不存在自然过滤；**不排除 `workflowInstanceId`/`workgroupInstanceId` 节点会话**）过滤当前工作区并补标题；按 B9 清洗 + 每条独立 `try/catch`（异常 `warn` 跳过）；`sourceId=String(_id)`，`key`/`requestId` 用 `interactionId`。<br/>2. `SESSION_REVIEW`：**不调用 `listByUser`**；直接 `SessionReview.find({ ...userOwnedFilter(userId), status:'PENDING', createdAt: { $gt: new Date(now - getMcpReviewTimeoutMs()) } })`（走既有 `{userId,status,createdAt}`/tenant 索引与 `getMcpReviewTimeoutMs` 同源），不设 20/50 展示上限（列表 `.select('_id sessionId files summary createdAt status tenantId userId')`，`countOnly` 仅 `_id sessionId createdAt`）；批量加载所属会话按当前工作区可见性过滤：与交互来源同口径的 `Session.find({ _id: { $in: sessionIds }, ...actorFilter(userId) }).select('_id title').lean()`（有上下文 workspace-scope 注入当前工作区、无上下文 `actorFilter(userId)` 回退；**不加 `archivedAt` 过滤**，归档会话 PENDING Review 仍可见；硬删除会话无文档自然排除）；派生 `expiresAt = createdAt + getMcpReviewTimeoutMs()`；`sourceId=String(_id)`；原始文档 `files` 为 `{path,absPath}[]` 子文档数组，必须经 B9 `sanitizeReviewPayload` 提取非空 `path` 为 `string[]`、`summary` 清洗。<br/>3. `WORKFLOW_HUMAN_NODE`：调用 B6 新增的 `workflowInstanceService.listLight(userId, { archived:false })`（同源 `actorFilter`/`deletedAt:null`/`archivedAt`/workspace 可见性；仅 `.select('_id name controllerId workingDirectoryId resourceWorkspaceId nodes.nodeId nodes.name nodes.type nodes.status nodes.description nodes.dependsOn nodes.startedAt nodes.createdAt nodes.sessionId finishedAt archivedAt deletedAt lastNodeName createdAt updatedAt')`，不加载 `blackboard`/`blackboardTrash`/`additionalPrompts`/`nodes[].prompts`，`countOnly` 复用同轻查询不装配 payload），筛实例 `finishedAt == null`；取 `nodes` 中 `type==='HUMAN' && status ∈ {READY,RUNNING,REWORK}`；批量解析 `resolveInstanceUnavailableReason(instance, loadControllerStatus)`（一次 `Controller.find({_id:{$in}}).select('status').lean()` 批量，避免 N+1）；`canReject=(node.dependsOn??[]).length>0`；`createdAt=node.startedAt ?? node.createdAt`；`sourceId=node.nodeId`、`sessionId=node.sessionId`；缺失必填字符串跳过该条并 `warn`。<br/>4. `WORKGROUP_STALLED`：复用 B7 `listActiveGroupsForInbox(userId)` 得活跃未软删组；`WorkgroupMember.find({ workgroupId:{$in}, kind:{$ne:'HUMAN'}, state:'ACTIVE', idleActionCount:{$gte:MEMBER_RUNTIME_MAX_IDLE_ACTIONS} }).select('_id workgroupId slug subject statusSubject statusDescription sessionId idleActionCount idleActionAt').lean()`（`countOnly` 路径仅 `_id workgroupId slug sessionId idleActionAt` 并复用同过滤判定）；复用 `loadMemberRuntime(sessionIds)`（固定 2 次批量查询）取 `sessionStatus/lastSessionActivityAt`，仅保留 `sessionStatus==='idling'`（与 `idleStalled` 同源）；`sourceId=String(member._id)`、`createdAt=member.idleActionAt`（空则跳过/`warn`）、`expiresAt=null`；`lastSessionActivityAt` 复用 runtime 口径。<br/>统一排序（B10）、`totalCount` 全量有效数、`items` 截前 `limit`、`truncated = totalCount > items.length`；单条装配异常跳过不拖垮整表；`count()` 复用同一来源过滤但不再装配 payload（各源轻量投影：交互 `_id sessionId expiresAt status`、Review `_id sessionId createdAt`、Workflow `listLight` 最小节点字段、Workgroup 仅活跃组与成员计数；不拉取 `requestedSchema`/`toolCall`/`summary`/`files`/`message` 等载荷）；日志 `component: 'needs-you-inbox'`、span `needsyou.inbox`（`branchCounts` 属性，不逐条高基数），禁止记录待办正文/表单值/Schema。单测用 model/service mock 验证 5 源过滤、Review >20 不截断、Mixed 清洗、排序/计数/partial 降级、无上下文回退、所有查询 select 最小字段。 |

**D. GraphQL schema / resolver**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B12 | `servers/agent-api/src/graphql/schemas/home.ts` | 修改 | 按 C1 同步手写 `homeTypeDefs`：新增 2 个 enum、7 个 type（含 5 payload）与 Query 字段，在既有 `type HomeOverview { ... }` 体内追加 `needsYouCount: Int!`（字段顺序与契约一致）；复用既有 `PermissionToolCall`/`PermissionOption`/`PermissionOptionKind`/`WorkflowNodeStatus`/`WorkflowInstanceUnavailableReason` 与 `JSON` scalar；不新增 mutation/type resolver；`schemas/index.ts` 与 `resolvers/index.ts` 已登记 `homeTypeDefs`/`homeResolvers`，无需新增登记。 |
| B13 | `servers/agent-api/src/graphql/schemas/home.test.ts` | 修改 | 双写守卫扩展：新增 enum 值集合、每个新 type 字段名/可空/标量逐项与 `contracts/home.graphql` 对比（`print` 或结构化解析）；断言 `HomeOverview` 字段集/顺序包含 `needsYouCount` 且契约中不存在重复 `type HomeOverview`/`extend type HomeOverview`；断言无新增 Mutation 字段。 |
| B14 | `servers/agent-api/src/graphql/resolvers/home.ts` | 修改 | 1) `Query.quickJumpSearch`：`currentUser` 缺失 → `GraphQLError('Not authenticated')`；`query.trim()` 空直接返回 `{items:[],truncated:false,partial:false}`（不扫全量）；长度 >100 → `GraphQLError(...,{extensions:{code:'BAD_USER_INPUT'}})`；`limit` 缺省 20、越界 1..50 → `BAD_USER_INPUT`；委托 `quickJumpSearchService.search(userId, query, limit)`，异常按契约仅返回空/降级（服务内已降级）；不记录 query 原文。<br/>2) `Query.needsYouInbox`：登录校验同上；`limit` 缺省 50、越界 1..100 → `BAD_USER_INPUT`；委托 `needsYouInboxService.list(userId, limit)`；若 `limit` 字符串/非整数由 GraphQL 校验兜底。<br/>3) `homeOverview`：`Promise.all` 增加 `degrade<number>(() => needsYouInboxService.count(userId), 0, 'needsYouCount')` 分支并返回 `needsYouCount`；`degrade` 失败记 `homeOverview branch degraded` 日志，不拖垮其他字段；不新增 mutation resolver。 |
| B15 | `servers/agent-api/src/graphql/resolvers/home.test.ts` | 修改 | 单测覆盖：未登录拒绝、query 空短路、长度/limit 边界 `BAD_USER_INPUT`、`needsYouCount` 成功与 `degrade` 0 回退、服务调用参数、不泄露内部错误细节；同步 `homeOverview` 响应新字段断言。 |

**E. 通知与 Web Push 增量**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| B16 | `servers/agent-api/src/services/notification/types.ts` | 修改 | `NotificationEventEnvelope.data` 追加可选 `needsYouKey?: string \| null`（注释标明仅 Outbox `payload.data` 并由 `WEB_PUSH` 消费）。 |
| B17 | `servers/agent-api/src/services/notification/event-publisher.ts` + `event-publisher.test.ts` | 修改 | 1) `enqueue()` 构造 `envelope.data` 时**显式透传** `needsYouKey: input.data?.needsYouKey ?? null`（现有写法逐字段拷贝，不加会静默丢失）；<br/>2) `enqueueTodoCreated`：仅 `PERMISSION_REQUEST` 写 `permissionKey(interactionId)`、`ELICITATION_REQUEST` 写 `elicitationKey(interactionId)`；`HARNESS_LOGIN_REQUEST` 与 `WORKFLOW_INTERVENTION` 为 `null`（不新增键）；`deepLink` 保持不变；<br/>3) `enqueueReviewRequested` 写 `reviewKey(reviewId)`；<br/>4) `enqueueWorkgroupIdleEscalated` 写 `workgroupStalledKey(workgroupId, memberSlug)`；<br/>5) `enqueueAutomationRunFailed` 与其他事件不写该键；Webhook 载荷不变。单测逐事件断言 `needsYouKey` 与 `deepLink` 原样。 |
| B18 | `servers/agent-api/src/services/notification/web-push-adapter.ts` + `web-push-adapter.test.ts` | 修改 | `buildPayload(event)`：`needsYouKey = event.data.needsYouKey ?? null`；当 `needsYouKey` 非空时**由服务端统一构造** `url = `${config.frontendUrl.replace(/\/+$/, '')}/needs-you?focus=${encodeURIComponent(needsYouKey)}` + (event.workspaceId ? `&workspaceId=${encodeURIComponent(event.workspaceId)}` : '')`；payload 追加 `needsYouKey`、`workspaceId`（非空时或 null）、保留 `eventId/category/title/body/todoId/reviewId`；无 `needsYouKey` 时 `url = event.deepLink` 完全沿用旧行为；超过 4096 字节时仅截断 `body` 并保留 `url/needsYouKey/workspaceId`；TTL/urgency 口径不变。单测断言同源 URL、编码、workspaceId 可选、无键回退、4KB 截断、无任意外链。 |
| B19 | `servers/agent-api/src/services/notification/webhook-adapter.ts` + `webhook-adapter.test.ts` | 不修改实现 / 修改测试 | 验证 `buildWebhookPayload` 显式字段白名单未变（不输出 `needsYouKey`/`workspaceId`）；单测新增回归：构造含 `needsYouKey` 的 envelope，断言 Webhook JSON 与既有字段逐字一致、不含该键。 |
| B20 | `servers/agent-api/src/services/notification/outbox-service.ts` + `outbox-service.test.ts` | 核对（预期不改） | `resolveReferenceState` 仍只按 `reviewId/todoId/interactionId` 判定；`payload.data` 是 JSON 对象自动持久化 `needsYouKey`；补充回归测试断言 Outbox 持久化保留该键且引用消解判定不变；无新增 Outbox 字段/索引。 |

> `servers/agent-api/src/services/notification/worker.ts` 仅检查不新增通知类别/渠道判断；`web-push-adapter` 的 `INTERACTIVE_CATEGORIES` 与窗口常量无需改动。`packages/observability` 无脱敏路径变更（无新增密钥/签名头字段），无需同步。

#### 3.2.2 其余后端与 CLI 子项目（零业务改动审计）

| 子项目 | 是否有业务改动 | 精确文件改动与说明 |
|---|---|---|
| `servers/admin-api` | 无 | 无代码改动；既有 `NotificationPreferences` 10 类（含自动化失败）不受影响；不改管理后台接口/集合。回归运行 `pnpm --dir servers/admin-api test` 可选项，至少 `build`。 |
| `servers/controller-api` | 无 | 无代码改动；会话/工作流/工作组/实时状态通道复用既有协议，不新增 Socket.IO 事件或校验。 |
| `servers/cloud-controller` | 无 | 无代码改动；云容器生命周期与文件索引无关。 |
| `packages/agent-controller` | 无 | 无代码改动；不提升 `agent-gear` 最低版本门禁（终端/预览标签复用既有能力）。 |
| `packages/observability` | 无 | 无代码改动；日志无新增敏感路径。 |

### 3.3 `frontend`

#### 3.3.1 `apps/agent-web`（核心前端落点）

**A. GraphQL 契约消费与缓存**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F1 | `apps/agent-web/src/graphql/home.ts` | 修改 | `HOME_OVERVIEW` 选择集追加 `needsYouCount`，并在 `HOME_OVERVIEW.sessions` 选择集追加 `workingDirectoryId`（对齐 `contracts/agent-session.graphql` `Session.workingDirectoryId`，供 `/sessions?workingDirectoryId=` 精确筛选）；新增 `QUICK_JUMP_SEARCH`（`quickJumpSearch(query, limit) { items { id kind title subtitle route workspaceId updatedAt } truncated partial }`）与 `NEEDS_YOU_INBOX`（`needsYouInbox(limit) { items { key kind sourceId title subtitle route createdAt expiresAt sessionId permission { requestId toolCall { toolCallId title kind rawInput locations } options { optionId name kind } } elicitation { requestId mode message requestedSchema url } review { reviewId files summary } workflowHumanNode { instanceId nodeId instanceName nodeName nodeDescription nodeStatus canReject unavailableReason } workgroupStalled { workgroupId workgroupName memberId memberSlug memberSubject statusSubject statusDescription lastSessionActivityAt idleActionAt } } totalCount truncated partial }`）；使用标准 `gql` fragment（禁止 JS 拼接字段）。 |
| F2 | `apps/agent-web/src/graphql/types.ts` | 修改 | 手工补充 `QuickJumpKind` / `QuickJumpItemData` / `QuickJumpResultData` / `NeedsYouKind` / 5 类 payload 接口 / `NeedsYouItemData` / `NeedsYouInboxData`；`HomeOverviewData` 追加 `needsYouCount: number`；`SessionData` 同步声明 `workingDirectoryId?: string | null`（与契约/JSON 可空一致）；字段可空性与 L1 生成类型一致（`rawInput`/`locations` 等 JSON 用 `unknown`）。 |
| F3 | `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成（修改） | 运行 `pnpm --dir apps/agent-web run graphql:codegen` 生成，禁止手改；随后 `graphql:check` + `build` 通过。 |
| F4 | `apps/agent-web/src/lib/apollo-cache.ts` + `src/lib/__tests__/apollo-cache.test.ts` | 修改 | `typePolicies` 新增 `NeedsYouItem: { keyFields: ['key'] }`（保持列表 key 稳定引用与 `updateQuery` 本地消解）；保持既有 `automationRuns`/`workflowInstances` 策略不变；单测验证按 `key` 归一。 |

**B. 多窗格工作台纯状态机、持久化与折叠投影**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F5 | `apps/agent-web/src/lib/workbench-layout.ts` + `workbench-layout.test.ts` | 新增 | 定义并实现纯函数：`PreviewPaneState` / `WorkbenchLayoutState`（`version:1`、`rootDirection`、`chatRatio`、`previewSplit: null \| { direction, ratio, firstPaneId }`、`panes` 0..2、`activePaneId`、`presetId`、`nextReviewOrdinal`、`reviewOrdinals`、`live`）、`TabDescriptor`；动作 reducer（`moveTab`、`splitTab`、`closePane`、`applyPreset`、`resizeRoot`、`resizePreviewSplit`、`setActivePane`、`setPreset`、`setFocusMode`、`closeTab/recover` 等）；不变量：最多 2 预览窗格、`activeTabId ∈ pane.tabs`、`activePaneId ∈ panes`、`git/pr/app` 任意时刻全局单例、`review` 按 `reviewId` 幂等且序号会话级共享、`file` 跨工作台至多一个未固定共享预览标签、`terminal` 跨窗格合计 ≤ 2、空窗格自动回收（显式拆分空窗格保留）；预设映射（编码/前端调试/Review/专注对话，按提案 §5.1.3，不丢标签、不伪造 Review/终端）；比例钳制与最小尺寸约束；恢复校验（版本/类型/范围/去重/非法清理、`terminal` 不恢复、未知 kind 忽略并整体安全回退）；`projectEffectiveLayout(layout, viewportWidth)` 纯投影（≥1280 完整；1024–1279 单预览 + A/B 切换器；768–1023 单栏；<768 移动形态）且不写回持久化 layout；`localStorage` 序列化/解析：key `zag:workbench-layout:v1:<userId>:<sessionId>`，只存 `version/layout/TabDescriptor[][]`（不含终端连接/PTY 令牌/diff 正文/二进制），读写异常降级内存 + 诊断 `warn`。单测覆盖全动作、边界、预设、恢复校验、投影断点与持久化容错。 |
| F6 | `apps/agent-web/src/stores/preview.ts` + `src/stores/__tests__/preview.test.ts` | 修改 | 将既有会话级 `useSyncExternalStore` store 演进为多窗格工作台状态（内部调用 F5 reducer），**保留既有对外方法签名与语义**（`openFile/openReview/openGit/openPr/openTerminal/updateTerminalPtyId/openAppPreview/updateAppPreview/closeTab/setActive/setLive`）映射到活动窗格默认落点，单例已存在时激活其所在窗格；新增 `moveTab/splitTab/closePane/resizeRoot/resizePreviewSplit/applyPreset/setActivePane/setPreset/setFocusMode` 与按 `tabId` 取 pane 的 helper；`usePreviewStore(sessionId, userId?)`/`getPreviewStore` 接入用户维度持久化（100ms 合并写、恢复校验、非法清理）；保持 `nextReviewOrdinal`/`reviewOrdinals` 会话级共享；`destroy` 仅清理订阅与内存，不主动删除布局存储；兼容既有 `splitMode` 读取：无 v1 布局时以 `split-prefs.ts` 旧值映射初始 `rootDirection/focus`，之后以 v1 布局为唯一事实源（见裁决 D6）。单测迁移既有 T-TABS 语义矩阵并新增多窗格动作/持久化/恢复用例。 |

**C. 工作台视图、跨窗格保活与会话集成**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F7 | `apps/agent-web/src/components/session/workbench/TabContentHost.tsx` + `.test.tsx` | 新增 | 单实例内容宿主注册表：按 `tabId` 稳定 key 创建一次标签渲染节点，通过 React Portal 挂载到当前所属窗格内容槽；窗格移动/拆分/预设/折叠只更新 Portal 目标，不卸载实例；非活动标签/隐藏窗格以隐藏态保活（终端/应用预览连接不中断），关闭标签时才释放并触发既有终端回收；未知 `kind` 渲染占位（P1-5 兼容接入点）。 |
| F8 | `apps/agent-web/src/components/session/workbench/Workbench.tsx` + `.browser.test.tsx` | 新增 | 渲染对话 + 持久化布局投影出的 1~2 预览窗格（水平三列/右侧上下/对话上下），空窗格显式放置区、空态提示；按 `projectEffectiveLayout` 折叠（含「布局已保留，窗口变宽自动恢复」语义信息条，不覆盖内容）；管理拖拽会话（dragover 高亮、投放调用 `moveTab`、拒绝第 3 窗格并提示）、标签右键菜单（移动/向右/向下拆分/关闭，键盘可达）、预设菜单、`role="separator"` 分隔条（鼠标拖拽、方向键 ±5%、Home/End、Enter/双击重置）、`aria` 属性；内容由 `TabContentHost` Portal 承载；窗口尺寸变化防抖，不重建内容宿主。浏览器测试覆盖拖拽/右键拆分/分隔条键盘与拖拽/预设/刷新持久化/窄屏无损折叠（1024/1279 与 768 断点）/三列与上下布局无横向溢出/终端与应用预览跨窗格保活（mock 内容实例挂载计数保持 1）。 |
| F9 | `apps/agent-web/src/components/session/preview/PreviewTabBar.tsx` + `PreviewTabBar.test.tsx` | 修改 | 扩展为窗格标签栏：支持拖拽源（`dragstart` 数据 `tabId`）、标签激活/关闭回调接收 `paneId`、右键打开菜单回调、`data-pane-id`/`data-tab-id`；保留既有 `data-testid="preview-tab"` / `preview-tab-close` / `preview-new-terminal` 兼容断言；标签栏 `overflow-x-auto` 无页面横向溢出；不显示 `<12px` 字号。 |
| F10 | `apps/agent-web/src/components/session/preview/PreviewPane.tsx` + `components/session/preview/__tests__/PreviewPane*.test.tsx` | 修改 | 拆出/保留单标签内容渲染能力供 `TabContentHost` 调用：按 `tab` + `hidden` 渲染既有文件/Review/Git/PR/应用预览/终端内容（不自行创建 tab bar 或订阅整个 store 的 tab 列表）；保留既有 props（`onAnnotation`/`reviewStatuses`/`renderReview`/`terminalAccess`/`renderTerminal`/`controllerId`/`activeGateways` 等）兼容，既有单栏/托管/移动端路径走同一内容渲染；测试改为 `tab`+`pane` 适配并保留既有断言。 |
| F11 | `apps/agent-web/src/components/session/SessionView.tsx` + `components/session/__tests__/SessionView.split.test.tsx` | 修改 | 用 `Workbench` 替换固定「对话 + 单 PreviewPane」布局（桌面宽屏）；`splitMode`/`onSplitModeChange` 映射到布局 `rootDirection`/`focus` 兼容既有 `SessionHeader`/`split-prefs`；保留既有 `openFile/openReview/openGit/openPr/openAppPreview/openTerminal` 调用点与行为、自动打开新 Review、`useLiveFileTracking`、终端上限与 PTY 回收、移动端 `MobileReviewView` 直达、只读/托管边界；向当前会话命令注册表（F13）注册 `open-terminal`/`open-app-preview` 可用性与执行器；`usePreviewStore(id, userId)` 用户隔离。测试覆盖预设/拆分/保活/单例/窄屏折叠/既有回归（Review 自动打开、终端上限、只读）。 |
| F12 | `apps/agent-web/src/components/session/SessionHeader.tsx` + `SessionHeader.*.test.tsx` | 修改 | 将既有分屏按钮扩展为布局/预设入口：保留 `split-mode-chat/horizontal/vertical` 测试契约并接入布局预设菜单（编码/前端调试/Review/专注对话、拆分方向、关闭窗格）；移动端隐藏多窗格编排控件；`<12px` 不出现、按钮触控热区达标。单元/浏览器测试更新与新增预设切换/折叠态断言。 |

**D. 全局命令面板、最近访问、快捷动作与会话命令注册表**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F13 | `apps/agent-web/src/stores/sessionCommands.ts` + `.test.ts` | 新增 | 当前会话命令注册表（模块级内存 store + 订阅）：`registerSessionCommands(sessionId, { openTerminal, openAppPreview, capabilities })` / `clearSessionCommands` / `getSessionCommandState` / `executeSessionCommand`；仅 `/sessions/:id` 当前会话注册；给出 `disabledReason`（未在会话页/控制器离线/终端不可用/已达上限/会话只读）；不复制 PTY 令牌/网关选择逻辑，执行器直接复用 SessionView/SessionHeader 既有回调。 |
| F14 | `apps/agent-web/src/lib/quick-jump-recents.ts` + `quick-jump-recents.test.ts` | 新增 | 最近访问存储：key `zag:quick-jump-recents:v1:<userId>:<workspaceId>`；`Array<{kind,id,title,subtitle?,route,visitedAt}>` 最多 10 条按 `visitedAt` 降序、按 `kind:id` 去重；读取校验 kind/route（仅站内 `/` 开头、拒绝外链/协议）与工作区匹配，非法丢弃；按用户+工作区隔离，切换工作区不读旧键；不存正文/令牌。 |
| F15 | `apps/agent-web/src/lib/command-palette.ts` + `command-palette.test.ts` | 新增 | 纯函数：本地快捷动作注册表元数据（`new-session`/`instantiate-workflow`/`open-terminal`/`open-app-preview`/`switch-workspace`/`toggle-theme`，6 个动作）；动作 label/keywords 分 token 子串匹配与排序；结果标题命中片段纯文本分段高亮（按 query tokens，不解析 HTML）；`resolveQuickJumpItem`/`isSameOriginRoute`/`shouldAcceptWorkspaceResult`（`workspaceId` 匹配规则：非空必须等于当前工作区；`null` 仅在当前工作区未确定时接受，否则丢弃）；`RECENT_VISIT_ROUTES` 识别可补记路由。单测覆盖 6 动作匹配、中文/大小写、外链拒绝、陈旧工作区拒绝、高亮分段。 |
| F16 | `apps/agent-web/src/components/command-palette/GlobalCommandPalette.tsx` + `QuickJumpResultList.tsx` + `QuickJumpActionPanel.tsx` + 对应 `.test.tsx` / `.browser.test.tsx` | 新增 | 唯一全局 `Cmd/Ctrl+K` 面板（替代 `QuickCreatePanel`）：`window` 捕获阶段 `keydown` 判定 `(metaKey\|\|ctrlKey)` + `k` + `!event.isComposing && keyCode!==229`、`preventDefault()+stopPropagation()`，已有 `[data-command-palette-blocked]`/`aria-modal` 且非自身打开时忽略；记录 `document.activeElement`，Esc/遮罩/选择后恢复焦点（若仍存在）；移动端 `<768px` 不绑定快捷键/不渲染入口；兼容 `agent-web:open-quick-create` 自定义事件打开并聚焦动作区；`role="dialog" aria-modal` + `combobox/listbox/option/aria-activedescendant` + Tab 焦点陷阱；搜索状态机：受控 query ≤100、空查询不调用后端展示本地最近（F14）+ 全部动作，非空 `<80ms` 防抖调用 `QUICK_JUMP_SEARCH`（`fetchPolicy: 'no-cache'` 或 `network-only`），`requestSeq` + workspaceId 丢弃陈旧/跨工作区响应；展示 loading/empty/error 重试/`partial` 提示/`truncated` 继续输入提示；方向键跨分组循环、Enter 执行、Esc 关闭；动作复用 `NewSessionDialog`/`InstantiateWorkflowDialog`（多在线控制器选择流程保留）/会话命令注册表（F13，不在会话页或能力不可用置灰说明）/`useWorkspaceStore().select` 二级工作区列表（`myWorkspaces` 按租户/角色分组）/既有 `ThemeContext` 切换主题并保留 `theme` 键；选择实体跳转后写最近访问（F14）并关闭；工作区 id 变化清空 query/recent/在途响应并重读新工作区最近；不向 Monaco/xterm/输入框输入字符。浏览器测试覆盖 Monaco/xterm/输入框焦点下捕获、IME 组合不误触发、焦点恢复、陈旧响应丢弃、工作区切换清空、键盘/触控导航、空态/错误/截断、375px 不溢出。 |
| F17 | `apps/agent-web/src/pages/MainLayout.tsx` + `components/layout/ActivityRail.tsx` + `src/pages/__tests__/MainLayout.test.tsx` + `components/layout/__tests__/ActivityRail.test.tsx` | 修改 | `MainLayout` 卸载 `QuickCreatePanel` 改挂 `GlobalCommandPalette`（删除 `components/layout/QuickCreatePanel.tsx` 与旧 `QuickCreatePanel.test.tsx`，测试迁移到 F16）；`ActivityRail` 保留 `data-testid="rail-quick-create"` 兼容但文案改「全局快速跳转」并继续派发 `agent-web:open-quick-create`（F16 监听）；`MainLayout` 的 `HOME_OVERVIEW` 增加 `needsYouCount`；SSE `onSessionReview` 与 `onSessionInteraction` 均触发 `refetch()` 并派发前端 `needs-you-invalidate` 事件（见 F18）；移动端 4 Tab 不变，概览 Tab 展示 `needsYouCount` 徽标（0 隐藏、>99 显示 `99+`、`aria-label` 含数量、`tabular-nums`），`showBottomNav` 路径加入 `/needs-you`，`/needs-you` 进入移动端保持底部 4 Tab；路由（F19）新增顶层 `needs-you`。 |
| F18 | `apps/agent-web/src/lib/user-event-bus.ts` + `__tests__/user-event-bus.test.ts` | 修改 | `UserEventMap` 追加 `'needs-you-invalidate': { reason: 'interaction' \| 'review' \| 'local-resolve' \| 'action-conflict' }`；MainLayout 在 SSE 事件后 emit，`NeedsYouPage`/`NeedsYouHomeCard` 订阅触发 `refetch`（保持现有 `session-review`/`session-interaction` 消费者不变）。单测验证订阅/退订/异常隔离。 |

**E. Needs You 聚合页面、五类卡片、首页入口与动作**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F19 | `apps/agent-web/src/lib/needs-you.ts` + `needs-you.test.ts` | 新增 | 纯函数：`parseNeedsYouDeepLink(search)`（`focus`、`workspaceId` 安全解析）；`findFocusItem(items, key)` / `nextFocusKey`；`formatCountdown(expiresAt, now)`（mm:ss，归零禁用）；`formatWaitDuration(createdAt, now)`；`needsYouKindLabel`/`sourceContext` 展示辅助；`classifyNeedsYouActionError(error)` 仅将真实 CAS 冲突/已处理文案（`Todo item not found or already handled`、`Review not found or already resolved` 等）映射为 `already_resolved`；`工作流实例不可用（控制器离线或已删除）...` 与通用 `INVALID_STATE`/`NOT_FOUND` 映射为 `unavailable` 并保留卡片展示原因/可重试错误（以 PRD/提案为准，不假成功消解），另保留 `retryable`/`validation`/`auth`；`canSwitchWorkspaceForFocus(workspaceId, current, myWorkspaces)`（仅 `myWorkspaces` 命中且不同于当前才切换，不泄露不可见工作区）；`NEEDS_YOU_KIND_ORDER`/`MOBILE_COUNT_LABEL`（>99→`99+`）；不重复 15/30 分钟常量，仅按 ISO `expiresAt` 计算。单测覆盖深链/倒计时/错误映射/工作区决策。 |
| F20 | `apps/agent-web/src/hooks/useNeedsYouInbox.ts` + `useNeedsYouInbox.test.tsx` | 新增 | 封装 `NEEDS_YOU_INBOX` 查询与本地收敛：`network-only`（按当前工作区隔离并在工作区切换时清理/重查，`enabled=false` 时 skip）；`pollInterval` 5000ms 仅在页面可见（`document.visibilityState === 'visible'`）且启用时生效，隐藏暂停、恢复可见立即 `refetch`；监听 `needs-you-invalidate` 与 `session-review`/`session-interaction` 事件失效；卡片动作成功后 `updateQuery` 按 key 移除、`totalCount-1`、同步 `HOME_OVERVIEW` `needsYouCount`（`cache.modify`/受控 `refetchQueries` 不触发整页 loading）；`already_resolved` 同样本地移除 + toast；失败保留卡片和草稿可重试；`loading && !data` 才展示骨架，轮询刷新不卸载列表/输入；返回 `items/totalCount/truncated/partial/loading/error/refetch/removeItem`。 |
| F21 | `apps/agent-web/src/components/needs-you/NeedsYouCard.tsx` + `PermissionCard.tsx` + `ElicitationCard.tsx` + `SessionReviewCard.tsx` + `WorkflowHumanNodeCard.tsx` + `WorkgroupStalledCard.tsx` + `ReviewDiffSummary.tsx` + 各测试 | 新增 | 五类卡片与统一壳：来源标签/标题/副信息/等待或倒计时（`tabular-nums`，归零禁用并标已过期；无 `expiresAt` 不空转定时器）；卡片 key 稳定、轮询不卸载草稿；`idle→submitting（禁用防连点）→removed/error` 状态机；登录/能力/不可用原因提示（工作区只读前置禁用仅适用于工作区资源写动作：`WorkflowHumanNode` 与 `WorkgroupStalled`；`Permission`/`Elicitation`/`SessionReview` 按既有个人归属/CAS 口径，不叠加全局工作区只读拦截）；<br/>· **Permission**：复用既有选项收敛（`allow_once`/`allow_always` 仅存在时/`reject_*` 拒绝），调 `RESPOND_PERMISSION`（`outcome='selected'` + `optionId`，无选项引导前往会话/`cancelled` 口径），显示工具调用摘要；<br/>· **Elicitation**：复用 `ElicitationFields`（`components/session/elicitation-form.tsx`）+ `buildElicitationDefaults`/`collectElicitationValues`/`missingRequiredFields`（`lib/elicitation-form.ts`），调 `RESPOND_ELICITATION`；url 模式仅 http/https、`noopener,noreferrer` 打开并按既有 accept 语义；文本字段接入 `useDictation` + `DictationStatusBar`（识别结果可编辑确认，不自动提交；不支持/失败降级说明）；复杂/未知 schema 降级「前往会话处理」；<br/>· **SessionReview**：展示 `summary`/文件数、可展开 `ReviewDiffSummary`（按需懒加载既有 `SESSION_GIT_STATUS` 查询过滤评审 files 展示文件清单与增删概览，超长内部滚动，不加载 Monaco/逐行批注，失败回退文件清单）；意见输入（支持 `useDictation`）+「通过 / 驳回 / 仅评论」复用 `SUBMIT_SESSION_REVIEW`（`status` 取 `SessionReviewAction` 枚举 `approve`/`reject`/`comment`，响应/落库状态为 `APPROVED`/`REJECTED`/`COMMENTED`；`fileReviews:{}`；驳回/仅评论前端校验意见非空，与 `MobileReviewView` 一致，不改变服务端 `validateReviewSubmission`）；「查看完整评审」→ `/sessions/:sessionId?review=<reviewId>`；<br/>· **WorkflowHumanNode**：展示实例/节点名与描述、状态；产物可选输入后「通过」→ `COMPLETE_HUMAN_NODE`，打回需理由 → `REJECT_NODE`；`canReject=false` 禁用打回并说明首节点无上游；`unavailableReason` 非空/全局工作区只读（`useWorkspaceAccess().readOnly`）提前禁用并说明原因、提供 `/workflows/:id` 入口；<br/>· **WorkgroupStalled**：展示组名/成员角色/状态/最后活动与升级时间；「催促成员」调 `NUDGE_WORKGROUP_MEMBER`（默认或可选 note ≤500，复用 `WorkgroupNudgeDialog` 语义/长度约束），成功消解；全局工作区只读提前禁用并说明；「前往工作组」→ `/workgroups/:id`。<br/>浏览器/单元测试对齐 L1 类型 Mock 覆盖五类渲染、动作提交防重、冲突消解、失败重试不丢草稿、倒计时归零、`prefers-reduced-motion`、360px 无横向溢出与 ≥44px 热区。 |
| F22 | `apps/agent-web/src/pages/NeedsYouPage.tsx` + `pages/__tests__/NeedsYouPage.test.tsx` + `NeedsYouPage.browser.test.tsx` | 新增 | `/needs-you` 聚合页：标题/计数/刷新状态/返回、空态；使用 F20 列表与 F21 卡片；统一排序由服务端返回，前端只按 `expiresAt` 倒计时；连续消解：成功/`already_resolved` 本地移除后平滑切下一条（≤180ms 或 `prefers-reduced-motion` 即时），焦点移至下一条主操作/列表容器，`aria-live="polite"` 播报；深链：解析 `focus` + 可选 `workspaceId`，命中 `myWorkspaces` 且不同于当前经既有 `selectWorkspace` 切换并等待 `useWorkspaceContextSync`/工作区上下文同步后再查/定位；不在 `myWorkspaces`/无权限不切换、通用提示「当前工作区未找到该待办（可能已处理、已过期或位于其他工作区）」并聚焦首项；未命中提示已消解；`focus` 变化重定位；`truncated` 展示「仅显示前 N 条，请先处理高优项或稍后刷新」；360px 单列 `min-w-0`、`break-words`/长 Diff 内部 `overflow-x-auto`、底部安全区、触控 ≥44px；既有移动端底部 4 Tab 由 MainLayout 保留。测试覆盖五类同屏、排序/倒计时、连续消解焦点、深链命中/未命中/工作区切换/不可见不切换、轮询不卸载输入、空/加载/错误/部分降级、360px 溢出。 |
| F23 | `apps/agent-web/src/components/needs-you/NeedsYouHomeCard.tsx` + `pages/HomePage.tsx` + `pages/__tests__/HomePage.test.tsx` + `.browser.test.tsx` | 新增 / 修改 | 首页置顶 Needs You 聚合卡（移动端优先、桌面端同入口）：总数来自 `homeOverview.needsYouCount`；最紧急 2~3 条摘要由 `NEEDS_YOU_INBOX`（`limit:3`，仅在首页挂载/可见时拉取并订阅失效，失败降级仅展示总数）或现有缓存；展示「查看全部」→ `/needs-you`；空态「暂无待处理」；数字 `tabular-nums`；既有 KPI/区块不回归。HomePage 引入卡片并测试。 |
| F24 | `apps/agent-web/src/App.tsx` + `pages/__tests__/MainLayout.test.tsx` | 修改 | 在 `MainLayout` 子路由中新增 `<Route path="needs-you" element={<NeedsYouPage />} />`（位于 `workflows/:id` 等同级路由清晰位置，避免与 `sessions/:id` 冲突）；`/needs-you` 路径在 `MainLayout` 移动端 `showBottomNav` 显示底部 4 Tab 并保持概览 Tab 徽标；桌面端可进入同一页。更新路由/底部导航测试。 |
| F25 | `apps/agent-web/src/components/Sidebar.tsx` + `apps/agent-web/src/components/sidebar/SessionsPanel.tsx` + `SessionsPanel.test.tsx` + `Sidebar` 相关测试 | 修改 | 读取 `/sessions?workingDirectoryId=<id>`（`useSearchParams`/既有 `useUrlSearch`）：**优先按 `session.workingDirectoryId === id` 精确筛选**（F1 已选择该字段），仅对旧数据缺失 `workingDirectoryId` 时回退既有目录路径快照匹配口径；顶部展示筛选标签（目录名 + 清除入口）；参数指向不存在/不可见/已删除目录时清空参数并回退完整列表不报错；直接访问该路由同样生效；桌面与移动端 `/sessions` 共用同一 Sidebar 入口；测试覆盖筛选/清除/无效参数回退。 |

**F. Service Worker 深链与 PWA**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F26 | `apps/agent-web/public/sw.js` | 修改 | `push`：将 payload 的 `needsYouKey`、`workspaceId`、`url` 存入 `notification.data`（保留 `eventId/category`）；`notificationclick`：优先使用 `data.url`（服务端统一构造的 `/needs-you?focus=&workspaceId=`），校验 `new URL(candidate, self.location.origin).origin === self.location.origin` 后才导航，拒绝 `javascript:`/跨域；`data.url` 缺失/非法时若 `needsYouKey` 合法可用，则按 `needsYouKey`+可选 `workspaceId` 兜底构造同源 `/needs-you?...`；仍无效则安全回退既有 `url` 或 `/`；已有同源窗口 `focus()` 后 `navigate(url)`，无则 `openWindow(url)`；不新增离线缓存/`fetch` 劫持；URL 编码使用 `encodeURIComponent`。 |
| F27 | `apps/agent-web/src/lib/__tests__/pwa-assets.test.ts` + `sw-push-click.test.ts` | 修改 / 新增 | 扩展静态断言：`sw.js` 含 `needsYouKey`/`workspaceId`/同源校验与 `/needs-you?focus=` 处理；新增测试在受控 VM 中加载 `sw.js`（mock `self`/`clients`）验证 `push` 数据保存、`notificationclick` 同源导航、跨域/`javascript:` 拒绝、无 `url` 时兜底构造、存量窗口 focus/navigate 与无窗口 openWindow；不执行真实浏览器 Push。 |

**G. 前端静态守卫与测试**

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| F28 | `apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 修改 | `TABULAR_CHECKLIST` 登记 Needs You 倒计时（`NeedsYouCard.tsx` 数值容器）、首页 Needs You 计数（`NeedsYouHomeCard.tsx`）、移动端导航徽标（`MainLayout.tsx`）、Review 文件计数/时间等新数值容器；确保零微字号、零硬编码色值、无裸 `if (loading)`、焦点/溢出守卫全通过；`apps/admin-web/src/__tests__/ui-ux-standards.test.ts` 无改动。 |

#### 3.3.2 `apps/admin-web`

| 子项目 | 是否有业务改动 | 说明 |
|---|---|---|
| `apps/admin-web` | 无 | 无页面/操作/契约改动；不新增 `admin-*.graphql` 字段、不改管理后台通知/工作区视图；不运行 codegen。 |

### 3.4 `infra`（服务编排、运行配置与跨端静态资源）

| 任务 ID | 文件路径 | 操作 | 改动要点 / 核验结论 |
|---|---|---|---|
| I1 | `aspire/AgentGear.AppHost/AppHost.cs` | 核对（不改） | 代码核对：dev 模式 `agentApi.WithEnvironment("FRONTEND_URL", agentWeb.GetEndpoint("http"))` 与 `PUBLIC_BASE_URL`；publish 模式 `FRONTEND_URL` / `PUBLIC_BASE_URL` 从参数注入；`VAPID_*` 既有透传。Web Push 聚焦 URL 复用 `config.frontendUrl`，**无需新增或改动 AppHost 参数/环境变量**。 |
| I2 | `apps/agent-web/vite.config.ts` / 生产反向代理配置（部署侧核验） | 核对（不改代码） | `public/sw.js` 随静态资源发布；生产需确保 `/sw.js` 可被客户端重新获取（不长期强缓存/必要时 `Cache-Control: no-cache` 由部署侧既有策略校验），否则旧 Service Worker 不更新；`/needs-you` 为 SPA fallback 路由，既有 SPA rewrite 已覆盖，无需新增路由规则。 |
| I3 | 依赖与环境变量 | 核对（不改） | 不引入拖拽/状态库/搜索依赖；不新增 npm 包；无新增环境变量；无 Redis key/频道变更；无 AppHost/Docker/Nginx 代码改动。上线前核对 `FRONTEND_URL`（组成 `/needs-you` 同源地址）与 `PUBLIC_BASE_URL` 一致性。 |
| I4 | 数据库迁移发布 | 核对（自动） | 迁移 `053` 在 `agent-api` 启动时由既有迁移 runner 执行；`autoIndex=false` 生产依赖该迁移创建 `session_interaction_user_status_expires`；无需单独迁移脚本或数据回填；详见 §6。 |

### 3.5 `qa`（集成测试、回归同步与 E2E）

| 任务 ID | 文件路径 | 操作 | 改动要点 |
|---|---|---|---|
| Q1 | `tests/api/src/agent-api/workbench-support.ts` | 新增 | 公共夹具：复用 `tests/api/src/support/front-users.ts`、`tests/api/src/agent-api/notification-support.ts`（`gql`/`gqlRequest`/`createFrontUser`/`createTeamTenantWorkspace`/`seedSessionInteraction`/`seedReview`/`seedOutbox`/`startPushReceiver`/`startWebhookReceiver`/`listIndexes`/`connectDb`）、`session-experience-support.ts`/`workflow-concurrency-queue-support.ts` 既有 fake controller/工作流/工作组 helper；提供 `createWorkbenchTeamFixture()`（admin/developer/admin2、全局 G、普通 W1/W2）、`createActiveSession`、`createWorkflowWithHumanNode`（唯一入口 HUMAN + 下游 AI 满足 `validateTemplateGraph` 核心不变量）、`createStalledWorkgroupMember`（直写成员 `idleActionCount=2`、会话 `status=idling`）、`createPlatformKnowledgeBases`（可见/不可见/仓库只读对照）、`waitForInbox`/`assertNoSideEffect`；只清理本用例数据，禁止 `dropDatabase`。 |
| Q2 | `tests/api/src/agent-api/workbench-quick-jump.test.ts` | 新增 | 按 [[20261225-feat-workbench-split-quick-jump-api-spec.md]] §4.1 实现 `API-WB-01` ~ `API-WB-10`：鉴权与入参边界、SESSION/BOT/CONTROLLER/WORKING_DIRECTORY/WORKFLOW_INSTANCE/WORKGROUP/KB 七源可见性与过滤、跨工作区/租户/角色隔离、评分排序/截断/特殊字符、端到端 p95 ≤200ms 预算；断言 route/workspaceId/updatedAt/subtitle 与零泄露。 |
| Q3 | `tests/api/src/agent-api/workbench-needs-you.test.ts` | 新增 | 按 Spec §4.2 实现 `API-WB-11` ~ `API-WB-20`：五类聚合与 payload 映射、过期/终态/归属/工作区过滤、Review >20 条不截断与派生截止时间、`WORKFLOW_HUMAN_NODE` 状态/不可用原因/`canReject`、`WORKGROUP_STALLED` 派生与会话状态、统一排序、`totalCount/truncated/limit`、`needsYouCount` 同口径与轻量投影延迟回归、Mixed 清洗与单条容错、跨租户/跨工作区安全；含 `sessioninteractions` 索引与迁移 `053` 幂等断言（`API-WB-32`）。 |
| Q4 | `tests/api/src/agent-api/workbench-needs-you-actions.test.ts` | 新增 | 按 Spec §4.3 实现 `API-WB-21` ~ `API-WB-27`：五类卡片复用既有 mutation（`respondPermission`/`respondElicitation`/`submitSessionReview`/`completeHumanNode`/`rejectNode`/`nudgeWorkgroupMember`）的成功/冲突/已消解语义、跨用户/跨工作区拒绝、离线实例禁用、全局工作区 `developer` 对工作区资源写动作（`completeHumanNode`/`rejectNode`/`nudgeWorkgroupMember`）只读拦截与零副作用（前三类个人归属按既有归属/CAS 口径拆分验证）、从详情页 mutation 后收件箱与 `needsYouCount` 收敛。 |
| Q5 | `tests/api/src/agent-api/workbench-notifications.test.ts` | 新增 | 按 Spec §4.4 实现 `API-WB-28` ~ `API-WB-31`：待办类四事件 `payload.data.needsYouKey` 与 `deepLink` 不变、非待办事件无该键；Web Push 投递（配置 VAPID 时）与 4KB/同源 URL/无键回退（精确载荷由 L2 `web-push-adapter.test.ts` 断言，L3 覆盖 Outbox→Worker→fake Push 接收方链路）；Webhook 出站白名单不含 `needsYouKey`；通知类别/事件/偏好/契约字段零变化回归。 |
| Q6 | `tests/api/src/agent-api/schema-index-invariants.test.ts` | 修改 | 增加 `sessioninteractions` 索引不变量：新索引入存在、键为 `{tenantId:1,userId:1,status:1,expiresAt:1}`、名称 `session_interaction_user_status_expires`；既有四个索引仍在；无 `sessionreviews` 新增索引。 |
| Q7 | `tests/e2e/src/workbench-split-quick-jump-needs-you.spec.ts` | 新增 | 仅 2 条黄金路径（默认归属 `isolated`，不纳入 `@smoke`，禁止 `waitForTimeout`）：<br/>1. 桌面：登录 → 创建/进入会话 → 套用「前端调试 / Review」预设、右键拆分并移动标签、拖拽分隔线、刷新后布局恢复 → `Cmd/Ctrl+K` 搜索可见会话并执行快捷动作「打开终端/切换工作区」→ 关闭恢复焦点；<br/>2. 移动：首页 Needs You 置顶卡/概览徽标 → 进入 `/needs-you` → 处理权限/问询或 Review 卡片（既有 fake controller 夹具）→ 卡片消解并切下一条、计数收敛 → 模拟 `/needs-you?focus=<key>&workspaceId=<id>` 深链命中高亮/已消解回退提示；`pnpm --dir tests/e2e run typecheck` + `playwright test --list` 校验归属。 |
| Q8 | 既有回归套件 | 运行（预期通过） | `tests/api`：`home.test.ts`、`notification-settings.test.ts`、`notification-outbox.test.ts`、`notification-channels.test.ts`、`session-review.test.ts`、`workflow-concurrency-queue` 相关、`permission.test.ts`、`elicitation.test.ts`、`workgroup-optimization.test.ts`、`schema-index-invariants.test.ts`；`tests/e2e` 既有 `home.spec.ts`/`session-preview.spec.ts`/`permission.spec.ts`/`elicitation.spec.ts` 定向回归（不新增 E2E 覆盖纯 UI 断言）。 |

---

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构切入点

每个核心模块遵循「先写可观察行为测试（RED）→ 最少实现通过（GREEN）→ 深化模块重构（REFACTOR）」，且计划期裁决已固化为测试断言：

1. **示踪子弹 1（契约双写与布局纯 reducer）**：先在 `servers/agent-api/src/graphql/schemas/home.test.ts` 写 `contracts/home.graphql` ↔ 手写 SDL 每个类型/字段/枚举顺序断言（RED）；同时在 `apps/agent-web/src/lib/workbench-layout.test.ts` 写单例/2 窗格上限/空窗格回收/比例钳制/预设不丢标签/恢复校验/断点投影断言（RED）→ 实现 `workbench-layout.ts` 与 schema 增量（GREEN）→ 提取纯 helper/消除重复。
2. **示踪子弹 2（QuickJump 匹配与降级）**：先写 `match.test.ts`（NFKC/lower/token AND/regex 转义/评分/tie-break/KB route 编码）与 `quick-jump-search-service.test.ts`（7 源注入、无上下文 Bot/KB 跳过且 `partial=true`、单源异常/超时降级、候选上限与 `truncated`、`SESSION` 直接调用 `sessionService.findAllByUser` 参数断言）（RED）→ 实现 `types.ts`/`match.ts`/service（GREEN）。
3. **示踪子弹 3（NeedsYou 清洗、排序、五源与 countOnly）**：先写 `sanitize.test.ts`（Mixed 畸形 `toolCall/options`、elicitation、review）、`sort.test.ts`（有截止优先/紧迫度/等待/键）、`needs-you-inbox-service.test.ts`（SessionInteraction 状态/过期/归属/所属会话纯工作区可见性、Review 直查 `userOwnedFilter+status+createdAt>cutoff` 不受 `listByUser` 限制、Workflow states/`canReject`/`unavailableReason`、Workgroup `idleActionCount>=2 && sessionStatus=idling`、`count()` 字段 `.select` 最小投影断言、`Promise.allSettled` partial）（RED）→ 实现三文件 + B7 helper（GREEN）→ 合并重复过滤 helper、加深宿主接口。
4. **示踪子弹 4（通知载荷与 Web Push URL 单一构造）**：先写 `event-publisher.test.ts`（四类键/两类无键/`deepLink` 不变）、`web-push-adapter.test.ts`（同源 URL 编码/`workspaceId`/无键回退/4KB 截断）、`webhook-adapter.test.ts`（白名单不含 `needsYouKey`）（RED）→ 实现 `types.ts`/`event-publisher.ts`/`web-push-adapter.ts`（GREEN）→ `outbox-service.test.ts` 回归。
5. **示踪子弹 5（前端真实浏览器交互）**：先写 `Workbench.browser.test.tsx`（拖拽/右键拆分/分隔条键盘/预设/刷新持久化/窄屏折叠/保活不重建/无溢出）、`GlobalCommandPalette.browser.test.tsx`（捕获阶段/IME/焦点恢复/陈旧响应/工作区清空/6 动作）、`NeedsYouPage.browser.test.tsx`（五类卡片/360px/倒计时归零/连续消解/草稿不丢）与 `sw-push-click.test.ts`（RED）→ 实现组件与 store 集成（GREEN）。
6. **示踪子弹 6（L3 真实服务契约）**：先落 `workbench-support.ts` 与 Spec 用例骨架，针对真实 Aspire 服务 + Mongo/Redis 跑出 RED（如 Review >20 截断、跨用户 Bot 会话泄露、`needsYouCount` 不一致、索引缺失），再补服务实现并确认全绿。

### 4.2 DDD 战术设计落点

| DDD 构造块 | 归属上下文 | 代码落点 | 关键不变量 |
|---|---|---|---|
| **派生读模型 `QuickJumpItem` / `QuickJumpResult`**（不落库、无聚合新增） | 跨上下文投影（源码归属语义：`50-会话与交互` / `30-控制器` / `60-工作流` / `C0` / `B0` / `F0`） | `services/quick-jump/*` + `graphql/schemas/home.ts` / `resolvers/home.ts` | 只读、不缓存跨请求、无写入口；逐源复用既有可见性；无 `WorkspaceContext` 时 `workspaceId=null` 且 Bot/KB 安全跳过并 `partial=true`；同输入排序稳定可预测 |
| **派生读模型 `NeedsYouItem` / `NeedsYouInbox`**（不落库、无状态机新增） | `50-会话与交互`（编排读模型）汇总 `60-工作流` / `C0` / `50` | `services/needs-you/*` + `graphql/schemas/home.ts` / `resolvers/home.ts` | 权威来源仍是各原聚合；`TodoItem` 不是事实源；服务端完成过期/归属/工作区过滤与统一排序；Mixed 清洗单条容错；每项仅一个 payload 非空；`totalCount` 与 `HomeOverview.needsYouCount` 同口径 |
| **值对象 `WorkbenchLayout` / `TabDescriptor` / `QuickJumpKeyword`（查询归一化 tokens）** | 前端会话级界面偏好 / 只读查询值对象 | `apps/agent-web/src/lib/workbench-layout.ts`、`lib/command-palette.ts`、`lib/needs-you.ts` | 纯函数无副作用；布局 `version:1` 校验、折叠投影不写回、终端连接/令牌不入存储；桌面 `<768px` 不可编排；最近访问仅元信息 |
| **领域服务 `QuickJumpSearchService` / `NeedsYouInboxService`** | 跨上下文只读服务 | `services/quick-jump/quick-jump-search-service.ts`、`services/needs-you/needs-you-inbox-service.ts` | 并行 + 超时/降级（`partial`）；`countOnly` 最小 `.select()` 投影；日志/span 不记录查询原文/正文/Diff/转写/Schema；不越权枚举（过滤后才计数/截断） |
| **防腐层/适配器端口 `SessionCommandRegistry` / `TabContentHost` / `WebPushChannelAdapter` / `WebhookChannelAdapter`** | 前端会话命令与内容宿主；通知出站渠道 | `stores/sessionCommands.ts`、`components/session/workbench/TabContentHost.tsx`、`services/notification/web-*.ts` | 命令面板不复制 PTY/网关逻辑；Portal 迁移不重建实例；Web Push 统一构造同源 URL、Webhook 白名单不变；`needsYouKey` 仅 Web Push 消费 |
| **跨上下文集成事件增量 `data.needsYouKey`** | `D0-渠道集成` 消费既有待办事件 | `services/notification/event-publisher.ts`、`types.ts` | 不新增事件/类别/偏好/Outbox 字段；仅待办类四事件写入；`deepLink` 与 Webhook 兼容不变 |
| **索引迁移 `053`** | `50-会话与交互` `sessioninteractions` 读路径 | `models/session-interaction.ts`、`migrations/053-*` | 幂等、零数据改写；模型声明与迁移同名同键；不新增集合/字段/TTL |

---

## 5. 测试矩阵

按 `docs/engineering/frontend-testing-architecture.md` 四层质量防线分流：

| 防线层级 | 载体 / 目录 | 覆盖范围 | 执行命令 | 阻断判据 |
|---|---|---|---|---|
| **L1 静态契约与结构守卫** | `contracts/home.graphql`、`servers/agent-api/src/graphql/schemas/home.test.ts`、`apps/agent-web/src/graphql/`、`apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | GraphQL 契约 ↔ 手写 SDL 双写（类型/字段/枚举/`HomeOverview.needsYouCount` 在原类型体内）；前端 `graphql:codegen` 生成物一致与 `tsc -b`；`no-console` 守卫（含 `053` 迁移）；零微字号/无硬编码色值/focus/overflow/`tabular-nums` 静态守卫；`pwa-assets.test.ts` SW 静态约束 | `pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api test -- src/graphql/schemas/home.test.ts`<br/>`pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run lint`<br/>`pnpm --dir apps/agent-web run test:unit -- src/__tests__/ui-ux-standards.test.ts src/lib/__tests__/pwa-assets.test.ts src/lib/__tests__/sw-push-click.test.ts` | 任一命令非零退出即阻断合并 |
| **L2 后端单元测试** | `servers/agent-api/src/services/quick-jump/*.test.ts`、`services/needs-you/*.test.ts`、`services/workgroup/summary.test.ts`、`services/notification/*.test.ts`、`graphql/resolvers/home.test.ts`、`migrations/053-*.test.ts` | QuickJump 7 源注入/匹配评分/排序/截断/无上下文/降级；NeedsYou 5 源过滤/排序/派生/Mixed 清洗/单条容错/countOnly 最小 select；Review 直查不走 `listByUser`；Workgroup `idleStalled` 同源；`needsYouKey` 生成/透传与 Web Push 同源 URL/4KB/无键回退；Webhook 白名单不含键；resolver 入参边界/`needsYouCount` degrade；053 幂等迁移 | `pnpm --dir servers/agent-api test`<br/>`pnpm --dir servers/agent-api run build && pnpm --dir servers/agent-api run lint` | 全量单测 100% 通过；新增核心模块覆盖率 ≥ 80%；无 `console.*` |
| **L2 前端单元与真实 Browser** | `apps/agent-web/src/lib/{workbench-layout,quick-jump-recents,command-palette,needs-you}.test.ts`、`stores/__tests__/preview.test.ts`、`stores/sessionCommands.test.ts`、`lib/__tests__/{apollo-cache,user-event-bus,pwa-assets,sw-push-click}.test.ts`、`components/session/workbench/Workbench.browser.test.tsx`、`components/command-palette/GlobalCommandPalette*.test.tsx`、`pages/__tests__/NeedsYouPage.browser.test.tsx`、`pages/__tests__/HomePage.browser.test.tsx`、`components/needs-you/**/*.test.tsx` | 布局 reducer 全部动作/不变量/恢复校验/折叠投影与 `localStorage`；preview store 兼容；最近访问隔离/校验；动作匹配/高亮/工作区陈旧响应；命令面板键盘/IME/焦点/Monaco/xterm/输入框捕获与 6 动作；多窗格拖拽/右键拆分/分隔条键盘与拖拽/预设/刷新持久化/1024 与 768 无损折叠/Portal 保活不重建/375px 无溢出；Needs You 五类卡片/倒计时归零/连续消解/深链工作区切换与不可见不切换/360px 无溢出/44px 热区/减少动效；5s 可见性轮询不卸载输入与草稿；SW 同源导航与兜底 | `pnpm --dir apps/agent-web run test:unit`<br/>`pnpm --dir apps/agent-web run test:browser` | 单元与真实浏览器测试 100% 通过；`expectNoHorizontalOverflow` 差值 `<= 1px`；Mock 类型对齐 L1 生成类型 |
| **L3 后端 API 集成测试** | `tests/api/src/agent-api/workbench-*.test.ts`、`tests/api/src/agent-api/schema-index-invariants.test.ts` + 既有回归 | 独立 Spec [[20261225-feat-workbench-split-quick-jump-api-spec.md]] 的 `API-WB-01` ~ `API-WB-33`（在范围：七源检索与可见性/性能；五源聚合/排序/清洗/计数；五类动作复用与冲突/只读/隔离；Outbox/Web Push/Webhook 兼容；053 索引不变量） | 见 Spec §2；`pnpm --dir tests/api test -- src/agent-api/workbench-*.test.ts` + 回归命令（Aspire 就绪后串行执行） | 新增与回归用例 100% 通过；任何安全红线失败即整体 FAIL（Spec §5） |
| **L4 精简全栈 E2E** | `tests/e2e/src/workbench-split-quick-jump-needs-you.spec.ts` | 2 条黄金路径（归属 `isolated`，默认并行，不纳入 `@smoke`）：桌面多窗格布局/刷新/`Cmd+K`；移动 Needs You 置顶卡/收件箱处理/深链聚焦；禁止固定 `waitForTimeout` | `pnpm --dir tests/e2e run typecheck`<br/>`pnpm --dir tests/e2e run test:isolated -- workbench-split-quick-jump-needs-you.spec.ts` | 2 条黄金路径稳定通过；`playwright test --list` 确认归属 `isolated` 无遗漏；不与 `tests/api` 并行同一实例 |

> 命令参考：后端单测/构建/测试 `pnpm --dir servers/agent-api test`、`run build`、`run lint`；前端 `pnpm --dir apps/agent-web run graphql:codegen`、`graphql:check`、`build`、`lint`、`test:unit`、`test:browser`；集成 `tests/api` 与 `tests/e2e` 见各自 `AGENTS.md` 与 API Spec §2。Core test pitfalls 遵循 `common-rules.md`：API/E2E 不同时并行、假 controller 引入延迟变体、轮询不卸载表单、动画尺寸断言用 `clientWidth`。

---

## 6. 数据模型与迁移执行顺序

### 6.1 数据库集合与索引

数据模型与读模型字段以技术提案 [[../proposals/20261225-feat-workbench-split-quick-jump.md]] §4 为准。**无新增集合、无新增持久化字段、无新增状态机**；生产 `autoIndex = false`，唯一数据库变更为既有集合新增读路径索引，由幂等迁移显式创建：

| 集合 | 索引名 | 键定义 | 选项 | 写入位置 |
|---|---|---|---|---|
| `sessioninteractions` | `session_interaction_user_status_expires` | `{ tenantId: 1, userId: 1, status: 1, expiresAt: 1 }` | 非唯一、非部分/TTL；既有四个索引保持不变 | `models/session-interaction.ts` `schema.index(...)` 与 `migrations/053-session-interaction-inbox-index.ts` 同名同键 |

- 不新增 `sessionreviews` 索引（复用既有 `{userId,status,createdAt}` 与迁移 044 `{status,createdAt}` / tenant 插件注入）；`workflowinstances`/`workgroups`/`workgroupmembers`/`knowledgebase*` 复用既有索引与工作区作用域过滤。
- 不引入外部搜索索引/Redis 缓存/新集合；权限实时可变，无跨请求缓存。

### 6.2 本地界面存储（`localStorage`，非 DB 迁移）

| Key | 结构（版本化） | 约束 |
|---|---|---|
| `zag:workbench-layout:v1:<userId>:<sessionId>` | `{ version: 1, layout: LayoutSnapshot, tabs: TabDescriptor[][] }` | 按用户+会话隔离；仅可恢复字段；不存终端连接/PTY 令牌/临时 diff 正文/二进制；非法/旧版本读取回退默认布局并清理；升级不兼容时安全回退 |
| `zag:quick-jump-recents:v1:<userId>:<workspaceId>` | `Array<{ kind, id, title, subtitle?, route, visitedAt }>` 最多 10 条 | 按用户+工作区隔离；最近在前；仅展示元信息；不存正文/令牌；不合法丢弃；切换工作区不读旧键 |
| `theme`（既有） | 既有明暗/跟随系统 | 命令面板「切换深浅色」复用既有 `setTheme`，不新增键 |

> Needs You 卡片草稿仅组件状态按 `NeedsYouItem.key` 保留，不落 `localStorage`；布局写入 100ms 合并，配额/隐私模式异常降级为内存并诊断 `warn`。

### 6.3 迁移与启动执行顺序

1. **先部署 `apps/agent-web`**（含 `/needs-you` 路由、新 UI 与 `public/sw.js`，`graphql:check`/`build` 已通过）：此时旧后端通知仍发既有 `deepLink`，新前端兼容旧深链；避免服务端先发 `/needs-you?focus=` 而旧前端无该路由。
2. **再部署 `servers/agent-api`**（代码含新服务/resolver/notification 与迁移 `053`、模型声明）：`agent-api` 重启后 `mongoose.connect()` 成功 → 启动迁移链 `runMigrations(...)`，在 `migration052BotIndexes` 之后执行 `migration053SessionInteractionInboxIndex`（幂等 `ensureIndex`，零数据改写、无锁表停机风险）→ 迁移完成后服务正常处理请求（索引建立后 `needsYouInbox`/`needsYouCount` 命中新索引；无索引时功能可运行但性能退化）。
3. **既有集合兼容**：无任何字段/数据回填；`notificationoutbox.payload` 为既有 JSON 对象，`data.needsYouKey` 仅是 JSON 内可选键，旧 Outbox 记录读取/投递兼容；`notificationpreferences` 既有 10 类不变；`sessionreviews`/`sessions` 等零变更。
4. **Service Worker 更新**：客户端再次访问页面时浏览器检查 `/sw.js` 新版本，`skipWaiting` + `clients.claim` 生效后新推送点击走同源 `/needs-you?focus=&workspaceId=`；旧 SW 仍可打开服务端下发的 `url`（`/needs-you` 路由已先部署，兼容）。
5. **路由与迁移无硬耦合**：`/needs-you` 为前端 SPA 路由，无需后端路由/反向代理改配置；`quickJumpSearch`/`needsYouInbox` 契约与 schema 同期部署保证前端 codegen 类型匹配（先改契约、同 PR 部署）。

---

## 7. 上线单

### 7.1 发布步骤

1. **发布前检查**：确认分支/PR 合入 `main` 前 CI 全绿（L1/L2/L3/L4 与既有回归）；确认 `contracts/home.graphql` 与 `servers/agent-api/src/graphql/schemas/home.ts` 双写一致；确认 `pnpm --dir apps/agent-web run graphql:check`、`build`、`test:unit`、`test:browser` 通过；确认 `servers/agent-api` `build`/`test`/`lint`、`node scripts/sync-observability.mjs --check`（无 sens 变更但常规门禁）通过。
2. **部署前端（`agent-web`）**：构建并发布静态资源（含新 `public/sw.js` 与 SPA 路由 `/needs-you`）；抽检 `/needs-you` 可直接打开且有底部 4 Tab；确认 `/sw.js` 响应可更新（非强缓存）；旧版后端下首页/侧边栏/会话页零回归。
3. **部署后端（`agent-api`）**：滚动发布新镜像/进程，等待 `/health` 就绪；观察启动日志 `migration/053-session-interaction-inbox-index` 完成；确认 `runMigrations` 无阻断错误；后台无新增调度器。
4. **数据库不变量校验**：连接生产 Mongo 确认 `sessioninteractions` 索引 `session_interaction_user_status_expires` 存在且 keys/options 正确；确认无其他迁移异常（迁移账本记录 053）；无需手工数据回填。
5. **功能冒烟**：桌面登录 → 会话页多窗格预设/拖拽/刷新恢复 → `Cmd+K` 搜索会话/控制器并执行动作（含终端/应用预览在会话页可用、非会话页置灰）；移动 360px → 首页 Needs You 卡/概览徽标 → `/needs-you` 五类卡片加载/倒计时/处理与消解；如配置 VAPID，触发一条待办通知并点击确认进入 `/needs-you?focus=` 并聚焦；检查 `homeOverview.needsYouCount` 与收件箱总数一致；检查 Webhook 测试接收方未出现 `needsYouKey`。
6. **客户端收敛**：提醒用户刷新页面以启用新 Service Worker；观察旧客户端点击既有深链仍正常。

### 7.2 回滚方案

- **业务回滚顺序（反向部署）**：先回滚 `agent-api` 到上一版本（停止写入 `needsYouKey`/Web Push 新 URL；旧服务对未消费的 `data.needsYouKey` 忽略；`deepLink` 与旧行为恢复）→ 再按需回滚 `agent-web`（`/needs-you` 页面可保留或回退；若回退前端而服务端仍发新 URL 会导致推送点击落到不存在路由，故必须保证服务端先回滚或前后端同版本）。
- **数据库索引**：迁移 `053` 只增索引、幂等、零数据改写；回滚代码后保留该索引无害（旧代码不受影响，Mongo 可继续使用）。如确需移除：先确认无版本引用后由 DBA 执行 `db.sessioninteractions.dropIndex('session_interaction_user_status_expires')` 并记录变更，不自动 drop；不要回滚既有四个索引。
- **通知/Outbox**：已写入的 `payload.data.needsYouKey` 为兼容 JSON 扩展，无需清洗；Web Push 投递重试不受影响；Webhook 出站从未包含该键，无需回滚外部消费方。
- **前端本地存储**：`zag:workbench-layout:v1:*` / `zag:quick-jump-recents:v1:*` 为版本化键，回滚前端后旧代码忽略并保留原 `session-split-mode:*` 兼容读取，无需清理；如布局格式异常读取自动回退默认并清理。
- **Service Worker**：回滚前端后浏览器下次访问拉取旧 `sw.js` 覆盖；若需强制，可发布过渡 `sw.js` 触发 `skipWaiting`/清理或指导用户刷新；不新增离线缓存，无脏缓存需清。

### 7.3 监控告警

- **结构化日志/span（`contracts/observability.md`）**：`component: 'quick-jump'`（字段 `userId/workspaceId/branch/result/durationMs/partial/truncated/kind/err`）、`component: 'needs-you-inbox'`（含 `totalCount/partial/branchCounts`）、`home` 的 `needsYouCount` degrade 日志、`migration/053-*` 日志；前端诊断仅 `src/lib/logger.ts` 本地静默/级别控制；**严禁记录 query 原文、Diff 内容、语音转写文本、令牌、Schema 表单值、待办正文**。
- **建议告警**：
  1. `quickjump.search` p95 > 200ms 持续 5min（或服务端 durationMs > 200ms 比例 > 5%）；单源异常降级 `partial=true` 比例 > 1% 或突增；`warn` 日志按 branch 聚合。
  2. `needsyou.inbox` p95 > 1s、`partial=true` 突增、`homeOverview` `needsYouCount` branch degraded 出现量 > 阈值；Mongo `sessioninteractions` 慢查询/缺索引告警（确认 `session_interaction_user_status_expires` 存在）。
  3. Web Push 投递失败率/`DEAD_LETTER` 突增（既有通知 worker 指标），`needsYouKey` 仅 Web Push 消费（Webhook 投递无影响）；`/needs-you` 前端路由 404 或白屏监控/错误日志。
  4. 5xx 错误率、`BAD_USER_INPUT` 异常峰值（入参限制 100/20/50/100 与前端不一致时）；`collection` 连接/索引迁移失败告警。
  5. 用户反馈/前端错误事件中深链聚焦失败回退率（可选埋点仅本地/日志，不含待办正文）。
- **回归观测**：上线后 24h 内对比 `homeOverview` 延迟与 Mongo `sessioninteractions` 查询计划，确认新索引被使用；观察 `needsYouCount` 与收件箱列表口径一致性无上报异常。

### 7.4 环境变量清单

| 变量 | 状态 | 用途 / 说明 |
|---|---|---|
| `FRONTEND_URL` | 既有（**依赖，无新增**） | Web Push 适配器构造 `${FRONTEND_URL}/needs-you?focus=<key>&workspaceId=<id>` 的唯一基址（去除尾斜杠）；必须为前端同源对外地址，dev/publish 已由 AppHost 透传；配置错误会导致推送点击落到非同源地址 |
| `PUBLIC_BASE_URL` | 既有（不变） | 既有深链基址，本次 `deepLink` 语义不变 |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | 既有（不变） | Web Push 投递与载荷加密；未配置按既有 `web-push-not-configured` 降级 |
| `MONGODB_URI` | 既有（不变） | 迁移 053 与索引创建依赖 |
| `REDIS_URL` | 既有（不变） | 不新增 key/频道，仅既有通知/SSE 使用 |
| `CREDENTIAL_ENCRYPTION_KEY` | 既有（不变） | 与本次无关（无新增加密字段） |
| 新增环境变量 | **无** | 本需求不新增任何配置项；上线前核对部署模板与 AppHost 既有透传即可 |

---

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（基于 `feature/20261225-workbench-split-quick-jump` 当前提交）

| 事实 | 代码位置 / 核对结果 | 对实现的约束 |
|---|---|---|
| `HomeOverview` 已存在于 `contracts/home.graphql`，无单独 `home` schema 文件 | `contracts/home.graphql` L11-62；`servers/agent-api/src/graphql/schemas/home.ts`；`schemas/home.test.ts` 比较字段集与顺序 | 直接在既有 `type HomeOverview` 体内追加 `needsYouCount`，不写 `extend`；同步扩展双写守卫顺序断言；schema/resolver 已在 `index.ts` 登记，无需新文件注册 |
| `homeOverview` 使用 `Promise.all` + `degrade` 辅助 | `servers/agent-api/src/graphql/resolvers/home.ts` | `needsYouInboxService.count()` 作为并行分支接入 `degrade(..., 0, 'needsYouCount')`；失败仅告警并返回 0，不拖垮其他字段 |
| `Session.findAllByUser` 已含所有 SESSION 过滤 | `servers/agent-api/src/services/session.ts` L414-463：`actorFilter(userId)` +（默认）`workflowInstanceId:null` + `workgroupInstanceId:null` + `archivedAt` + `$and` Bot 归属 `{ $or: [{botId:null},{botId:{$exists:false}},{userId}] }` | `quickJumpSearch` SESSION 直接复用 `findAllByUser(userId, { includeWorkflowSessions:false, archived:false })`，不得另写更宽/更窄查询 |
| `SessionReviewService.listByUser` 存在展示上限（PENDING 20 / statuses 50）；`SessionReview.files` 为 `{path,absPath}` 子文档数组 | `servers/agent-api/src/services/session-review-service.ts` L160-195；`getMcpReviewTimeoutMs` L16-20 已导出；`validateReviewSubmission` 只校验结构/键域/数量/文本长度，不强制 `reject/comment` 意见非空；`models/session-review.ts` L7-13/L37 子文档 Schema | Needs You Review 候选必须直查 `SessionReview.find({...userOwnedFilter(userId), status:'PENDING', createdAt:{$gt: cutoff}})`（最小 `.select()`），不复用 `listByUser`；原始 `files` 子文档经 B9 提取非空 `path` 为 `string[]`（兼容纯字符串畸形项）；前端按既有 `MobileReviewView` 口径校验驳回/仅评论意见非空，不改服务端校验 |
| `SessionInteraction` 模型已有 tenant 插件、无 workspace 插件、无 inbox 复合索引 | `servers/agent-api/src/models/session-interaction.ts`（已有 `session_interaction_session_status_expires` 等；`applyTenantScope`）；`migrations/025-session-interactions.ts` | 新增 `session_interaction_user_status_expires` 索引；查询显式利用请求上下文 tenantId/userId/status/expiresAt 并最小 `.select()`；因无 workspace-scope 插件，所属会话须批量 `Session.find({_id:{$in}, ...actorFilter(userId)}).select('_id title')`（有上下文由 Session 的 workspace-scope 插件注入当前工作区；无上下文按 `actorFilter(userId)` 回退），**不加 `archivedAt` 过滤**（归档会话有效 PENDING 交互/评审仍可见；`Session` 硬删除无 `deletedAt` 字段，已删除会话因文档缺失自然排除），**不排除**工作流/工作组节点会话 |
| `HOME_OVERVIEW.sessions` 当前未选择 `workingDirectoryId` | `contracts/agent-session.graphql` L663 / `schemas/session.ts` L316 已声明 `Session.workingDirectoryId`；`apps/agent-web/src/graphql/home.ts` L89-109 未选 | F1 在 `HOME_OVERVIEW.sessions` 追加 `workingDirectoryId`、F2 `SessionData` 同步声明；F25 优先按 `session.workingDirectoryId === id` 精确筛选，仅旧数据回退路径匹配 |
| 重集合通用 list 会加载重字段：`botService.list` 带 `soulMarkdown`/`memoryMarkdownCache` + 2 次 `deriveBindingsMap`；`knowledgeBaseService.listTree` 加载全量 `content`；`workflowInstanceService.list` 加载 `blackboard`/`additionalPrompts`/`nodes[].prompts` | `services/bot/bot-service.ts#list` L346-364；`services/knowledge-base-service.ts#listTree` L370-388；`services/workflow/instance.ts#list` L150-177；对应 models | B6/B11 不得直接调用重 list：新增 `botService.listForQuickJump`（只选元信息，无绑定 join）、`knowledgeBaseService.listTreeForQuickJump`（文档 `.select()` 不含 `content`）、`workflowInstanceService.listLight`（节点展示/状态字段，排除黑板与 prompts 等）并复用同源可见性过滤；单测断言 `.select()` 字段与无额外查询 |
| 工作流实例列表与不可用判定 helper 已存在 | `services/workflow/instance.ts#list(userId,{archived:false})` 已含 `actorFilter`/`deletedAt:null`/`archivedAt`；`workflow/unavailable.ts` 导出 `resolveInstanceUnavailableReason`、`loadControllerStatus`；节点字段 `nodeId/type/status/dependsOn/startedAt/createdAt/sessionId/name/description` | NeedsYou WORKFLOW 使用 `listLight` 后过滤 `finishedAt == null` 与 HUMAN `READY/RUNNING/REWORK`；批量加载 Controller status 判定 `unavailableReason`；`canReject=(dependsOn??[]).length>0`；`createdAt=startedAt ?? createdAt` |
| 工作组运行态与活跃列表 helper 已存在，`listViews`/`listSummaries` 会装配成员/未读 | `services/workgroup/service.ts#listViews`、`summary.ts#listWorkgroupSummaries`；`member-runtime.ts` 导出 `MEMBER_RUNTIME_MAX_IDLE_ACTIONS=2` 与 `loadMemberRuntime(sessionIds)`（固定 2 次批量查询）；成员字段 `idleActionCount/idleActionAt/state/sessionId/slug/subject/statusSubject/statusDescription` | 新增同源过滤 `listActiveGroupsForInbox`（仅 `_id/name/status`，NeedsYou/countOnly）与 `listActiveGroupsForQuickJump`（`_id/name/goal/status/updatedAt` + 一次非 HUMAN 成员计数聚合，供匹配 `name/goal`、排序 `updatedAt` 与 `subtitle`）；NeedsYou/QuickJump 均不使用重装配；`sessionStatus==='idling'` 与 `idleStalled` 同源常量；`createdAt=idleActionAt` |
| 通知事件 `enqueue()` 逐字段拷贝 `data`；Web Push 当前仅输出 `url: event.deepLink` 与 `todoId/reviewId`；Webhook 白名单不含 `needsYouKey`；`resolveReferenceState` 按 `reviewId/todoId/interactionId` 判定 | `services/notification/event-publisher.ts` L128-156、L183-410；`web-push-adapter.ts` L53-66；`webhook-adapter.ts` L43-56；`outbox-service.ts#resolveReferenceState`；`contracts/notification-webhook.md` 字段表 | 必须在 `enqueue()` 显式透传 `needsYouKey`（否则丢失）；四事件派生键且 `deepLink` 不变；Web Push 由服务端统一构造同源 URL；Webhook 白名单零修改；`resolveReferenceState` 无字段依赖变化仅加回归 |
| `config.frontendUrl` / `publicBaseUrl` 已存在；AppHost dev/publish 均透传 `FRONTEND_URL`/`PUBLIC_BASE_URL`/`VAPID_*` | `servers/agent-api/src/config/index.ts` L81-92；`aspire/AgentGear.AppHost/AppHost.cs` L164-198、L329-330、L350-351 | 无需新增配置/AppHost 改动；Web Push URL 基址使用 `config.frontendUrl` 去尾斜杠 |
| `QuickCreatePanel` 当前为 `window` 冒泡阶段快捷键监听、仅 2 个动作、无 IME 判断；`ActivityRail` 派发 `agent-web:open-quick-create`；`MainLayout` 挂载它 | `components/layout/QuickCreatePanel.tsx`、`ActivityRail.tsx` L118/L189、`MainLayout.tsx` L389 | 新 `GlobalCommandPalette` 用捕获阶段 + `isComposing/keyCode!==229` + 模态栈检查；保留旧事件兼容；删除旧组件避免双 owner；测试迁移 |
| `MainLayout` 4 Tab 底部导航与 `showBottomNav` 白名单不含 `/needs-you`；`HOME_OVERVIEW` 15s 轮询；SSE 回调当前 `onSessionReview` refetch、`onSessionInteraction` 未 refetch | `MainLayout.tsx` L95-135、L283、L350；`stores/homeOverview.ts`；`lib/user-event-bus.ts` | 概览 Tab 加徽标与 `aria-label`；`showBottomNav` 加 `/needs-you`；两种 SSE 事件均 refetch 并派发 `needs-you-invalidate`；`HOME_OVERVIEW` 查询与 `HomeOverviewData` 加 `needsYouCount` |
| 既有预览 store 为平坦 `PreviewState { tabs, activeTabId, nextReviewOrdinal, reviewOrdinals }`；`session-split-mode:*` 为旧分屏偏好；PreviewPane 自带 tab bar/内容 | `stores/preview.ts`、`lib/split-prefs.ts`、`components/session/preview/{PreviewPane,PreviewTabBar}.tsx`、`SessionView.tsx` 多处 `getPreviewStore` | 保持旧方法/测试语义映射到活动窗格；新增多窗格动作；v1 layout 为唯一事实源、旧 split-prefs 仅首次 fallback；`TabContentHost` Portal 保活替代子树重挂载 |
| 前端复用件已存在 | `hooks/useDictation.ts`、`components/session/DictationStatusBar.tsx`、`lib/elicitation-form.ts`、`components/session/elicitation-form.tsx`、`hooks/useHumanNodeActions.ts`、`components/session/preview/MobileReviewView.tsx`（路由 `/sessions/:id?review=`）、`components/workgroup/WorkgroupNudgeDialog.tsx`、`lib/review-submission.ts`、`lib/knowledge-base-path.ts#knowledgeBaseDocHref`、`graphql/git-changes.ts#SESSION_GIT_STATUS_FIELDS` | 卡片直接复用这些 helper/hook/mutation 语义；Review 简化 Diff 摘要懒加载既有 `SESSION_GIT_STATUS` 过滤 `review.files`；不新建第二套听写/表单/提交逻辑 |
| 侧边栏会话列表由 `Sidebar.tsx` 装配 `SessionsPanel.tsx`，桌面/移动 `/sessions` 共用；尚无 `workingDirectoryId` URL 参数读取 | `components/Sidebar.tsx` L134/L323-370、`components/sidebar/SessionsPanel.tsx` | 在 Sidebar 读取 `useSearchParams` 过滤会话并展示筛选标签/清除；无效/不可见目录清参数回退完整列表 |
| `sw.js` 当前 `push` 仅保存 `{url,eventId,category}`，`notificationclick` 直接导航 `data.url` 无同源校验 | `apps/agent-web/public/sw.js`；`src/lib/__tests__/pwa-assets.test.ts` L78-82 | 修改 `sw.js` 保存 `needsYouKey/workspaceId` + 服务端 `url`；同源校验；兜底构造仅站内；更新静态守卫与 VM 行为测试 |
| 迁移编号现状：`052-automation-indexes.ts` 与 `052-bot-indexes.ts` 并存且均已注册 | `servers/agent-api/src/index.ts` L85-86、L312-313；`migrations/` | 本次新迁移使用 **`053`**，避免编号冲突；模型声明与迁移同名同键 |
| 既有测试/夹具可复用 | `tests/api/src/support/front-users.ts`、`tests/api/src/agent-api/notification-support.ts`（`seedSessionInteraction`/`seedReview`/`seedOutbox`/`startWebhookReceiver`/`startPushReceiver`/`createTeamTenantWorkspace`/`listIndexes`）、`session-experience-support.ts`、`workflow-concurrency-queue-support.ts`、`home.test.ts` | API Spec §3 只新增 `workbench-support.ts` 薄封装，不复制基础夹具 |

### 8.2 计划期裁决（含上游审核待确认事项闭环）

| 编号 | 上游待确认 / 发现的问题 | 最终裁决与理由 | 落地位置 |
|---|---|---|---|
| **D1** | Web Push 聚焦 URL 构造职责双写（服务端 adapter vs `sw.js`）且同源校验缺失 | **服务端单一构造职责**：`WebPushChannelAdapter` 统一以 `config.frontendUrl` 拼 `${frontend}/needs-you?focus=<encodeURIComponent(needsYouKey)>`（`event.workspaceId` 非空追加 `&workspaceId=...`），并将 `needsYouKey`、`workspaceId` 写入载荷；`sw.js` 优先使用载荷 `url`，但 `notificationclick` 必须校验 `new URL(url, self.location.origin).origin === self.location.origin`；仅当 `url` 缺失/非法且 `needsYouKey` 合法时按其 + `workspaceId` 兜底构造同源 `/needs-you?...`；均无效回退 `/`；拒绝 `javascript:`/跨域。理由：服务端是唯一知道 `workspaceId` 与 `FRONTEND_URL` 的地方；`sw.js` 仅做防御性同源校验与旧载荷兜底，不成为第二构造源。 | B18、F26、F27、`web-push-adapter.test.ts`、`sw-push-click.test.ts` |
| **D2** | `SessionInteraction` 所属会话过滤是否排除工作流/工作组节点会话 | **与 `SessionReview` 同口径：纯工作区可见性校验，不额外排除 `workflowInstanceId`/`workgroupInstanceId` 节点会话**。理由：工作流人工审批/问询执行中触发的交互若被排除，会在 Needs You 收件箱漏项；会话可见性由 Session 的 workspace-scope 插件（有上下文）或 `actorFilter(userId)`（无上下文）统一保证，不新增更宽/更窄条件；**不额外过滤 `archivedAt`**（归档仅分组、不终止会话，归档会话中的有效 PENDING 交互/评审仍保留并可处理；Session 为硬删除无 `deletedAt`，已删除会话因文档缺失自然排除）。 | B11、Q3（API-WB-13）、§1.4 |
| **D3** | `HomeOverview.needsYouCount` 15s 轮询的轻投影约束 | `count()` 走 `countOnly` 路径：5 个来源均只 `.select()` 归属/状态/超时/会话归属/节点状态等最小字段，不加载 `requestedSchema`/`toolCall`/`summary`/`files`/`message` 等载荷；QuickJump 同理不调用重 list，改用 `botService.listForQuickJump`（不含人设/记忆/绑定 join）、`knowledgeBaseService.listTreeForQuickJump`（文档不含 `content`）、`workflowInstanceService.listLight`（不含黑板/prompts）与分离的 `listActiveGroupsForQuickJump`（NeedsYou 仍用不含 `goal` 的 `listActiveGroupsForInbox`）；`SessionInteraction` 候选查询显式命中断言新索引 `{tenantId,userId,status,expiresAt}`；`homeOverview` resolver 经既有 `degrade(...,0,'needsYouCount')`；L3 在可控数据量下回归 `homeOverview` 延迟并断言索引存在。理由：首页 15s 轮询 + 移动端徽标高频读取，不得因聚合 payload 拖慢首页。 | B1/B2/B11/B14、Q3（API-WB-18/21/32） |
| **D4** | 迁移编号冲突风险 | 采用 **`053-session-interaction-inbox-index.ts`**（不是 052）；索引名 `session_interaction_user_status_expires` 与 Mongoose schema 声明一致；只建索引零数据改写；注册在 `migration052BotIndexes` 之后。 | B1/B2/B3、Q6 |
| **D5** | 是否新增 mutation / 服务端校验 Review 驳回意见 | **不新增 mutation/不改服务端 `validateReviewSubmission`**；卡片动作全部复用既有 mutation；Review 驳回/仅评论意见非空仅前端校验（与 `MobileReviewView`/`ReviewPanel` 一致），服务端错误码/文案原样透传；前端只对“已处理/已过期/状态已变化”集合映射本地消解，其余保留卡片可重试。 | F19、F21、Q4 |
| **D6** | 旧 `split-prefs.ts` 与新 `zag:workbench-layout:v1` 并存 | 新 v1 布局为唯一事实源；仅在无 v1 存储时读取旧 `session-split-mode:*` 作为首次初值映射（`chat`→focus、`horizontal/vertical`→rootDirection）；之后所有布局变更写 v1、`splitMode` 仅作为 `SessionHeader` 兼容视图派生，不再写旧键（新会话/刷新不丢失旧值读取能力）。折叠投影不写回 layout；`destroy` 不删除持久化。 | F5/F6/F11、`preview.test.ts`、`Workbench.browser.test.tsx` |
| **D7** | SW 深链安全回退 | `notificationclick` 只允许同源 URL；非法/非站内 URL 不导航；有合法 `needsYouKey` 时同源兜底 `/needs-you?focus=&workspaceId=`；否则既有合法同源 `url`；再否则 `/`；`/needs-you` 解析 `workspaceId` 只在 `myWorkspaces` 命中且不同于当前时经 `selectWorkspace` 切换，未命中不切换、不泄露存在性，提示通用文案并聚焦首项；`focus` 非法不报错。 | F19/F22/F26/F27 |
| **D8** | `needsYouKey` 与 Webhook/类别/字段边界 | `needsYouKey` 仅写入 Outbox `payload.data` 并由 `WEB_PUSH` 适配器消费；Webhook 白名单与 `contracts/notification-webhook.md` 完全不变；不新增 `NotificationCategory`/事件/偏好/Outbox 字段/索引/Redis 通道；`workflow_intervention` 与 Harness 登录不写该键；工作流人类节点无推送事件（预留键约定不虚构）。 | B16-B20、Q5 |
| **D9** | quickJump 200ms 与降级/陈旧响应边界 | 服务端并行 + 单源 150ms 超时 + 候选上限；单源异常/超时仅 `partial=true` 并记 `warn`（不含内部错误）；无 `WorkspaceContext` 时 `workspaceId=null`、Bot/KB 安全跳过不调服务且 `partial=true`；客户端 `<80ms` 防抖、`no-cache/network-only`、递增 `requestSeq` 且响应 `workspaceId` 不匹配/未确定即丢弃；切换工作区清空结果/最近/在途。 | B4-B6、F14-F16、Q2 |
| **D10** | `SessionInteraction`/`SessionReview`/Workflow/Workgroup 语义边界 | `SessionInteraction.sourceId=String(_id)`（`interactionId` 仅 key/payload.requestId）；`SessionReview.sourceId=String(_id)`、`expiresAt=createdAt+getMcpReviewTimeoutMs()` 不落库；`WorkflowHumanNode.sourceId=node.nodeId`、状态 `READY/RUNNING/REWORK`、无可证明开始时间取 `startedAt??createdAt`、不伪造 expiresAt；`WorkgroupStalled.sourceId=String(member._id)`、`createdAt=idleActionAt`、仅 `ACTIVE` 组未软删 + `ACTIVE` 成员 `idleActionCount>=2` + `sessionStatus=idling`；`key` 拼装规则按提案 §3.1/§3.4 单一来源。 | B8-B11、F19、Q3 |
| **D11** | 首页 Needs You 置顶卡的摘要来源 | `needsYouCount` 复用 `HOME_OVERVIEW`；摘要列表由 `NeedsYouHomeCard` 在首页挂载/可见时以 `NEEDS_YOU_INBOX(limit:3)` 拉取（失败仅展示总数，不阻塞首页）；动作/失效后与收件箱徽标同步收敛；不新增第二个计数口径或后台轮询。 | F20/F23、Q3 |
| **D12** | 知识库检索范围与仓库只读知识库 | 仅平台托管知识库文档经 `knowledgeBaseService.listTreeForQuickJump`（同源可见性 + 文档最小 `.select()` 不含 `content`）与 `resolveKnowledgeBaseAccess().visible && canRead` 过滤；仓库只读知识库（`ZAG/DOCS/DOCS_ROOT/ZAG_BOTS` 等）不纳入、不触发扫描；无上下文跳过并 `partial=true`；匹配 `title/path/tags/description` 不读正文；route 使用既有 `knowledgeBaseDocHref` 编码语义。 | B6、F15、Q2 |

---

## 9. 验收 checklist

### 9.1 契约与后端

- [ ] `contracts/home.graphql` 冻结 `quickJumpSearch` / `needsYouInbox` / `HomeOverview.needsYouCount`（原类型体内，不写 `extend`）及全部类型/枚举；无新增 mutation、无破坏性变更；`servers/agent-api/src/graphql/schemas/home.ts` 与契约双写守卫 `home.test.ts` 通过（字段/顺序/枚举/可空性逐项一致）。
- [ ] `QuickJumpSearchService` 7 源并行只读：`SESSION` 直接复用 `findAllByUser(userId,{includeWorkflowSessions:false,archived:false})`；BOT/KB 无上下文安全跳过且 `partial=true`；`workspaceId` 有上下文为当前工作区、无上下文为 `null`；单源异常/超时降级 `partial=true` 不泄露内部错误；排序（score→kind→updatedAt→id）/截断稳定；p95 端到端 ≤200ms（常规数据量）。
- [ ] `NeedsYouInboxService` 5 源聚合：交互/Review 仅当前用户归属且所属会话当前工作区可见（不排除工作流/工作组节点会话；不加 `archivedAt` 过滤，归档会话有效项仍保留；硬删除已删除会话因文档缺失自然排除）；Review 直查 `userOwnedFilter+status:PENDING+createdAt>cutoff` 不受 `listByUser` 20/50 截断并派生 `expiresAt`；Workflow HUMAN `READY/RUNNING/REWORK` 未删除/未归档/未完成、`canReject`、`unavailableReason` 批量派生；Workgroup `ACTIVE` 未软删组 + `ACTIVE` 成员 `idleActionCount>=2` + `sessionStatus=idling`；统一排序/过期过滤、`totalCount/truncated/partial`、Mixed 清洗单条容错；`countOnly` 最小 `.select()` 投影。
- [ ] `home` resolver：未登录 `Not authenticated`；`query` trim 空返回空 items 不扫描、长度 >100 `BAD_USER_INPUT`；`limit` 边界 `quickJumpSearch` 1..50（默认 20）、`needsYouInbox` 1..100（默认 50）；`HomeOverview.needsYouCount` 经 `degrade(...,0,'needsYouCount')` 接入且与收件箱 `totalCount` 同口径；无新增写入口。
- [ ] `servers/agent-api/src/migrations/053-session-interaction-inbox-index.ts` 幂等创建 `sessioninteractions` 复合索引 `session_interaction_user_status_expires`（`{tenantId:1,userId:1,status:1,expiresAt:1}`），模型声明同名同键，启动迁移注册在 `052BotIndexes` 之后；既有索引不变、无数据回填。
- [ ] 通知增量：Outbox `payload.data` 对权限/问询 todo、Review requested、Workgroup idle escalated 写 `needsYouKey`（权限/问询用 `interactionId`），Harness/Workflow intervention 不写；`deepLink` 不变；`WebPushChannelAdapter` 统一构造同源 `/needs-you?focus=&workspaceId=`（无键回退 `deepLink`，≤4KB，保留 `needsYouKey/workspaceId`）；`WebhookChannelAdapter` 白名单/`contracts/notification-webhook.md`/通知类别事件偏好零变更；无新增 Outbox 字段/索引。
- [ ] `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `packages/observability` / `admin-web` 零业务改动审计完成；`no-console` 守卫（含迁移 053）通过；`sync-observability.mjs --check` 通过。

### 9.2 前端工作台

- [ ] 桌面宽屏会话页同时显示对话 + 最多 2 个预览窗格（水平三列/右侧上下/对话左右或上下）；超过 2 个时拒绝并明确提示。
- [ ] 标签跨窗格拖拽（拖放高亮/投放）、右键菜单（移动到/向右拆分/向下拆分/关闭）与键盘等价路径可用；拆分新建对应方向窗格并移动该标签；空窗格按规则回收（显式拆分空窗格保留）。
- [ ] 分隔线可拖拽并支持键盘调整（`role="separator"`、方向键、Home/End、Enter/双击重置），比例钳制不压扁/不溢出。
- [ ] 编码/前端调试/Review/专注对话预设可切换、不丢失已打开标签、不伪造 Review/终端、不重建终端/应用预览实例；单例标签（`git/pr/app` 全局单例、`review` 按 id 幂等、未固定 `file` 跨工作台唯一共享）与终端 ≤2 上限零回归。
- [ ] `zag:workbench-layout:v1:<userId>:<sessionId>` 版本化持久化刷新后恢复窗格结构/方向/比例/常规标签；终端不恢复旧连接且提示重新开启；恢复校验非法/旧版本安全回退默认并清理。
- [ ] 视口 ≥1280 完整、1024–1279 单预览 + A/B 切换、768–1023 单栏、<768 移动形态；折叠无损（不修改持久化布局、标签/归属/激活不丢、提示布局已保留），拉宽自动恢复；`<768px` 不显示多窗格编排控件。
- [ ] 有状态内容（终端/应用预览）经 Portal 单实例宿主跨窗格移动/预设切换/折叠保持连接与页面状态不重建；非激活标签保活、关闭才释放；未知 `kind` 占位兼容 TUI 预留。
- [ ] 既有 Review 自动打开/文件跟踪/终端上限/`splitMode` 测试契约/托管会话与移动端 `MobileReviewView` 不回归。

### 9.3 全局快速跳转

- [ ] 任意登录页按 `Cmd/Ctrl+K` 呼出统一 `GlobalCommandPalette`，再次按/Esc/遮罩/选择关闭；原 `QuickCreatePanel` 移除且旧 `agent-web:open-quick-create` 事件仍可打开并定位动作区。
- [ ] 捕获阶段拦截 Monaco/xterm/普通输入框，不向原控件输入字符；IME 组合（`isComposing`/`keyCode===229`）不误触发；存在阻塞模态（`aria-modal`/`data-command-palette-blocked`）时按规则忽略；打开记录焦点、关闭/取消恢复原焦点；移动端 `<768px` 不绑定快捷键/不渲染入口。
- [ ] 空 query 展示最近访问（最多 10 条，按用户+工作区隔离）+ 6 个快捷动作；非空 `<80ms` 防抖检索 7 类当前工作区可见实体（忽略大小写/NFKC/中文片段/多 token AND），结果含类型、标题、高亮命中片段、副信息、类型徽标；加载/空/错误重试/`partial`/`truncated` 提示完整；方向键跨组循环、Enter 执行、Tab 焦点陷阱、`aria-activedescendant` 无障碍语义。
- [ ] 6 个快捷动作：新建会话（既有 `NewSessionDialog`）、实例化工作流（保留多在线控制器选择流程）、打开终端/打开应用预览（注册表可用性与执行器同 `SessionHeader`，非会话页/不可用/达上限置灰并说明）、切换工作区（`myWorkspaces` 按租户/角色分组）、切换深浅色（复用 ThemeContext，保留 `theme` 键）。
- [ ] 陈旧响应丢弃（`requestSeq` + `workspaceId` 规则：非空必须等于当前工作区；`null` 仅在未确定工作区时接受）；输入/删除无旧结果闪回；工作区切换清空 query/结果/最近并从新工作区重读，在途旧响应丢弃。
- [ ] 结果直达路由正确（会话/Bot/控制器设置/工作目录筛选会话/运行中工作流/工作组/知识库文档编码）；在线控制器与在线未删控制器下工作目录才出现；运行中工作流/活跃工作区组/当前工作区可见会话（排除归档/工作流/工作组角色会话/他人 Bot 会话）口径正确；最近访问按成功导航及可识别详情路由补记、校验站内 route。
- [ ] 端到端 p95 ≤200ms（常规数据量）；不泄露跨工作区/无权限/已删除实体存在性；结果/计数/截断不暴露不可见项。

### 9.4 移动端 Needs You 与 Web Push

- [ ] `MainLayout` 移动端保持 4 项底部导航；概览 Tab 展示 `needsYouCount` 徽标（0 隐藏、>99 `99+`、`aria-label` 含数量、`tabular-nums`）；`/needs-you` 路径保留底部 4 Tab；`HomePage` 置顶 Needs You 聚合卡（总数、最紧急 2~3 条摘要、「查看全部」、空态），桌面同入口；既有待办通知面板/Harness 登录不回归。
- [ ] `/needs-you` 一屏展示五类待办且仅显示有效项：权限审批/问询/SessionReview/工作流人类节点/工作群组停滞升级；服务端统一排序（有截止优先升序；无截止紧迫度 `WORKGROUP_STALLED > WORKFLOW_HUMAN_NODE > SESSION_REVIEW` 且等待更久优先）+ 倒计时（`expiresAt` 权威/派生；`tabular-nums`；归零本地禁用并标已过期；无截止不空转定时器）+ 等待时长；`truncated` 提示；`partial` 轻提示；空态。
- [ ] 卡片动作：权限（允许一次/始终允许仅存在时/拒绝；无选项引导会话；提交禁用防重；成功消解）；问询（常用表单复用既有 helper；url 模式 http/https + `noopener,noreferrer`；文本字段语音听写复用 `useDictation`/`DictationStatusBar`，结果可编辑确认不自动提交，降级说明；复杂 schema 前往会话）；Review（汇总/文件数、按需展开简化 Diff 摘要、意见 + 通过/驳回/仅评论且驳回/仅评论前端校验意见非空、复用 `SUBMIT_SESSION_REVIEW`、`fileReviews:{}`、查看完整评审跳移动评审）；人类节点（通过/打回；`canReject=false` 禁用打回并说明；`unavailableReason`/全局只读提前禁用说明并给详情/接续入口）；停滞成员（催促复用 `NUDGE_WORKGROUP_MEMBER`/备注 ≤500 语义，只读提前禁用，前往工作组）。
- [ ] 成功/已处理/已过期/状态变化本地移除 + `totalCount-1` + 同步 `HOME_OVERVIEW.needsYouCount` + 平滑切下一条（≤180ms 或 `prefers-reduced-motion` 即时）+ 焦点管理 + `aria-live` 播报；失败保留卡片、行内错误、可重试且不丢草稿；轮询/SSE 刷新不卸载输入。
- [ ] 5s 轮询仅页面可见生效、隐藏暂停、恢复可见立即 refetch；用户 SSE `session_interaction`/`session_review_*` 触发 `HOME_OVERVIEW` refetch + `needs-you-invalidate` 失效刷新；切回页面/路由进入刷新；工作流/工作组无 SSE 覆盖项由轮询收敛。
- [ ] 深链 `/needs-you?focus=<key>&workspaceId=<id>`：命中滚动高亮；`workspaceId` 在 `myWorkspaces` 且不同于当前时经 `selectWorkspace` 切换并等待同步后定位；不在 `myWorkspaces`/无权限/不存在不切换不泄露，提示通用文案并聚焦首项；`focus` 未命中提示已消解；`focus` 变化重定位；无 `workspaceId` 当前工作区匹配。
- [ ] `sw.js`：`push` 保存 `url/needsYouKey/workspaceId`；`notificationclick` 优先服务端 `url`、同源校验、无/非法 url 时按 `needsYouKey`+`workspaceId` 兜底同源 `/needs-you`、均无效安全回退既有 url/`/`；同源窗口 focus 后 navigate、无窗口 openWindow；不做离线缓存；`pwa-assets.test.ts` 与 `sw-push-click.test.ts` 通过。
- [ ] 360px 宽度五类卡片/长标题/长 Diff/多行表单无横向溢出、触控热区 ≥44px、底部安全区适配、无 `<12px` 字号、无原生 Emoji 图标、暗色语义 Token；`prefers-reduced-motion` 适配；`ui-ux-standards.test.ts`（含新增 `TABULAR_CHECKLIST`）通过。

### 9.5 测试与上线

- [ ] L1：`servers/agent-api` `build`/双写守卫、`apps/agent-web` `graphql:codegen`/`graphql:check`/`build`/`lint`/`ui-ux-standards` 全部通过。
- [ ] L2：后端新增单测（quick-jump/needs-you/summary/notification/resolver/053）与既有单测全绿；前端 `test:unit` + `test:browser` 全绿（含 375/360 溢出断言 `<=1px`、Portal 保活、轮询不卸载表单、拖拽/右键/分隔条/预设/折叠、深链/倒计时/连续消解、SW VM 测试）。
- [ ] L3：按 [[20261225-feat-workbench-split-quick-jump-api-spec.md]] 全部 `API-WB-01` ~ `API-WB-33` 通过；既有 `home`/`notification*`/`session-review`/`permission`/`elicitation`/`workgroup`/`schema-index-invariants` 回归全绿；`needsYouCount` 与收件箱总数、索引 `session_interaction_user_status_expires` 存在、`homeOverview` 延迟回归达标。
- [ ] L4：`tests/e2e/src/workbench-split-quick-jump-needs-you.spec.ts` 2 条黄金路径 `isolated` 通过，`typecheck` 与 `playwright test --list` 归属无遗漏；与 `tests/api` 串行执行。
- [ ] 上线单执行顺序（前端 → 后端+迁移053 → 校验索引 → 冒烟 → SW 收敛）演练/记录完成；回滚顺序与索引保留策略确认；监控告警（quickjump p95、needsyou partial、homeOverview degrade、Web Push 投递失败、degrade/5xx）已配置；环境变量核对无新增且 `FRONTEND_URL` 同源正确。
- [ ] 领域模型 12 份文档与实现事实一致（`sessioninteractions` 索引名/键、SessionInteraction 会话可见性、needsYouKey 消费边界、Workflow/Workgroup/Bot/KB/Controller 过滤口径），无不一致遗留；PR 描述列出受影响领域模型文档。

---

## 10. 相关文档

- [[../../product/draft/20261225-workbench-split-quick-jump.md]] — 产品方案（PRD v1.0）
- [[../proposals/20261225-feat-workbench-split-quick-jump.md]] — 技术提案（v1.0；架构/契约/数据模型/排序口径权威）
- [[20261225-feat-workbench-split-quick-jump-api-spec.md]] — 后端 API 集成测试 Spec
- [[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../frontend-testing-architecture.md]]、[[../ui-ux-standards.md]]、[[../design/20261130-mobile-minimal-core-spec.md]]
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]、[[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]]、[[../../knowledges/domain/02-上下文地图.md]]
- [Issue #894](https://github.com/Deliay/z-agent-gear/issues/894)、[Issue #888](https://github.com/Deliay/z-agent-gear/issues/888)





