---
description: Review 核心状态管理与草稿持久化（Issue #757）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：零契约与零数据库变更（仅新增前端评审记录双查询 operation）、按 reviewId 的模块级草稿 store + 本地持久化（前缀键 / 300ms 去抖 / 7 天 TTL / 256 KiB / 读取即清洗）、三类内容组件受控批注接口与 review 模式（去批注开关 / 确认回传 / 单文件总体意见）、评审面板本文件批注列表与三类锚点定位回执、终态只读回看与未提交草稿保护态、会话内「评审记录」入口与懒加载双分区弹层、登出与鉴权失效批量清理；含 F1~F34 代码事实核对、D1~D22 计划期裁决、T-RVDP* / T-RVDP-WEB-B* / API-RVDP* 测试矩阵与上线单
type: Permanent
---

# Review 核心状态管理与草稿持久化 - 实现计划

**功能名称**：Review 核心状态管理与草稿持久化（批注即保存 · 终态只读回看 · 会话内评审记录，Issue #757）
**关联提案**：[[../proposals/20261214-feat-review-draft-persistence.md]]
**关联 PRD**：[[../../product/draft/20261214-review-draft-persistence.md]]
**关联契约**：[[../../../contracts/agent-session.graphql]]（**零 schema 变更**；仅前端 operation 新增）
**关联 Issue**：[Deliay/z-agent-gear#757](https://github.com/Deliay/z-agent-gear/issues/757)（父 [#756](https://github.com/Deliay/z-agent-gear/issues/756)，P0）
**计划版本**：v1.0
**创建日期**：2026-12-14
**feat-branch**：`feature/20261214-review-draft-persistence`
**主 PR**：[Deliay/z-agent-gear#813](https://github.com/Deliay/z-agent-gear/pull/813)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：**无**。本计划不新增/修改任何领域概念、聚合、持久化字段、索引、状态机、领域事件、错误码与权限模型；草稿是纯浏览器本地临时状态（与知识库文档草稿同口径）。上游已在 PRD §六 与提案 §5.4 给出「无影响」结论，本计划**不回写** `docs/knowledges/domain/**`，实现期核对结论记录于 §4.2。

> 本计划是 [[../proposals/20261214-feat-review-draft-persistence.md]]（技术方案，已审核通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、状态机以提案为准并引用其路径）。本计划只做：目标与范围、子项目（contract / backend / frontend / infra / qa）任务与精确文件改动、实现顺序与依赖、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对（F）与计划期裁决（D）、验收 checklist。
>
> **上游审核 5 项待确认事项的落地裁决**（详见 §8.2）：① 终态非空草稿「保护态」**采纳**（D1）；②「文件树可收起」**交由 #759 统一实现**、本需求仅保留内部滚动（D2）；③ 鉴权失效/切号清理落点**明确三处**（`AuthProvider.login` / `AuthProvider.logout` / `apollo.ts` 的 `Not authenticated` 拦截，D3）；④ 锚点定位失败回执与只读 HTML/Markdown 定位协议**在本计划补齐**（D4/D5/D6）；⑤ 文案与工程细节：弹层待审分区改用 `statuses: [PENDING]`（D7）、轮询补 `notifyOnNetworkStatusChange: false`（D8）、状态词收敛到 `review-status.ts`（D9）。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地六组改动（全部在 `apps/agent-web`，服务端零改动）：

1. **草稿状态层（frontend）**：新增按 `reviewId` 隔离的模块级 store（`useSyncExternalStore`）与本地持久化适配（前缀键、JSON 信封、300ms 去抖、强制 flush、读取即清洗、7 天 TTL、256 KiB 上限、存储不可用降级）。草稿在组件卸载后存活，覆盖切文件 / 切标签 / 刷新 / 离开会话。
2. **受控批注接口（frontend）**：代码 / Markdown / HTML 三类内容组件统一 `mode: 'preview' | 'review'` + 受控批注 props；review 模式恒可批注、无「批注模式」开关与「确认回传」、无单文件总体意见，增删改即时上抛；preview 模式（文件预览）行为零变化。
3. **批注管理与定位（frontend）**：评审面板新增「本文件批注」列表（查看 / 就地编辑 / 删除 / 点击定位），文件树角标取当前视图模型计数；锚点无法定位时回传「位置已变化」，不阻断编辑与提交。
4. **终态只读与保护态（frontend）**：终态统一视图模型（`source: draft | server`、`editable: false`），服务端 `fileReviews` 只读回看、取消原因可读；终态且草稿非空时进入保护态（复制批注 / 丢弃草稿，不自动提交）。
5. **会话内「评审记录」入口（frontend）**：会话顶部工具栏入口（含待审计数）+ 窄屏「更多操作」收纳 + 弹层（待审 / 历史双分区、懒加载、失败可重试）；复用既有会话级评审查询，待审清零后仍可打开历史。
6. **草稿生命周期接线（frontend）**：提交成功 / 用户丢弃 / TTL 过期 / 登出 / 鉴权失效清理，且清理时取消在途写入防复活；存储不可用时一次性提示。

### 1.2 在范围

- `apps/agent-web` 全部代码改动（graphql operation、lib、stores、components、pages 接线、测试）；`apps/admin-web` **零改动**（管理后台无评审界面）。
- 前端 GraphQL operation 新增：`GET_SESSION_REVIEW_RECORDS`（别名 `pending` / `history` 双查询，`skip: !open` 懒加载）；**不改契约文件、不改既有 operation 的 selection 语义**。
- 既有测试的断言回填（`ReviewPanel.test.tsx` 重写、三类内容组件测试扩写、`SessionHeader` / `SessionView` 相关测试扩写）。
- `tests/api` 新增**独立回归 spec**（本需求消费面：详情 / 列表过滤与排序 / 提交载荷 / 归属隔离 / 终态只读数据 / SSE 载荷 / 零契约变更），见 [[20261214-feat-review-draft-persistence-api-spec.md]]。
- `tests/e2e` 新增 1 条黄金路径（草稿恢复 → 提交 → 终态回看 → 入口历史可达）。

### 1.3 不在范围

（承接 PRD §1.4 / §5.2、提案 §1.3，并落实上游审核待确认项）

- **评审触发触达**（引导条 / 自动打开 / 侧边栏待审徽标 / 移动端评审视图 / 空反馈拦截 / 标签命名 / 终态轮询收敛 / 评审背景说明 / 取消原因中文值域扩展）——由 **#759** 负责；本需求只做「评审记录」入口、终态回看与桌面端面板状态。**文件树折叠由 #759 实现（其 PRD/提案在并行分支 `origin/feature/20261214-review-experience-polish`）；本需求保留内部滚动与完整路径 `title` 悬浮（D2）**。
- **评审生命周期后端加固**（超时兜底扫描、中断联动取消、逐条 CAS、提交载荷服务端校验、`cancelReason` 值域扩展、前端状态单条权威回写）——由 **#764** 负责；本需求按「未知原因降级 + `BAD_USER_INPUT` 文案透出 + 保留草稿」消费。
- 新增/修改 GraphQL schema、Mongoose 模型、索引、迁移、SSE 事件类型、通知行为；服务端草稿、跨设备/跨浏览器同步、多人协作、历史检索与导出、分页。
- `servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动（理由见 §3.2）。
- 草稿加密、跨标签实时合并（明确 last-write-wins，D17）、批注撤销/重做。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 基座<br/>GraphQL operation + codegen（零契约变更）<br/>草稿持久化纯函数（T-RVDP1~12 先红）"]
    P1["Phase 1 草稿 store<br/>按 reviewId 隔离 + useSyncExternalStore + 全局清空<br/>T-RVDP13~18、45 先红"]
    P2["Phase 2 受控批注接口<br/>三类内容组件 + 定位协议 + 锚点摘要<br/>T-RVDP19~26 先红"]
    P3["Phase 3 评审面板<br/>草稿视图模型 / 批注列表 / 提交 / 终态 / 保护态<br/>T-RVDP27~35 先红"]
    P4["Phase 4 入口与弹层<br/>SessionHeader + ReviewRecordsDialog + SessionView 接线<br/>T-RVDP36~39 先红"]
    P5["Phase 5 生命周期接线<br/>AuthProvider / apollo / bootstrap / visibility<br/>T-RVDP40~44 先红"]
    P6["Phase 6 QA 收口<br/>L2 browser + API-RVDP* + E2E-RVDP1 + 全量回归"]

    P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> P6
    P0 -.-> P4
```

**依赖与并行约束**：

- P2 依赖 P1 的 store 快照类型与 `patch` 语义；P3 依赖 P1 + P2；P4 只用既有轻量投影查询，可与 P3 并行开发但**验收必须晚于 P3**（入口打开的是新面板）。
- 与 **#759**（`feature/20261214-review-experience-polish`，当前仅方案文档）并行：本计划**不触碰**评审背景、标签命名、取消原因映射扩展、文件树折叠、移动端视图；两者若同改 `ReviewPanel.tsx` / `review-status.ts`，以本计划 D2/D8/D9 的边界合并。
- 与 **#764** 并行：本计划只消费 `BAD_USER_INPUT` 与既有终态错误文案，不新增错误码。
- 前端代码改动全部在 `apps/agent-web`；`tests/api` 仅新增测试文件，不改服务端代码。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 contract

| 项 | 结论 | 说明 |
|---|---|---|
| `contracts/agent-session.graphql` | **零改动** | `SessionReview` 字段、`sessionReviews(status, statuses, sessionId)`、`submitSessionReview` 已满足终态回看、记录弹层与提交（F24）。 |
| `contracts/agent-session.openapi.yaml` / 其他契约 | **零改动** | 文件内容读取沿用 `sessionFileContent`。 |
| 前端 operation | **新增 1 个** | `apps/agent-web/src/graphql/preview.ts` 增 `GET_SESSION_REVIEW_RECORDS`：同一文档内 `pending: sessionReviews(statuses: [PENDING], sessionId: $sessionId)` 与 `history: sessionReviews(statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED], sessionId: $sessionId)`，各取 `id sessionId sessionTitle files status createdAt resolvedAt cancelReason`（D7）。 |
| Codegen | **执行** | `pnpm --dir apps/agent-web run graphql:codegen` 生成 `src/graphql/generated/operations.ts`（同提交）；`graphql:check` + `tsc -b` 门禁。 |

### 3.2 backend

**结论：零代码改动。** 本需求不新增查询入口、不放宽可见性、不新增字段与错误码；服务端只需保证既有行为不变。逐服务说明：

| 服务 | 改动 | 理由 / 事实 |
|---|---|---|
| `servers/agent-api` | **无** | `SessionReview` 模型、resolver（`sessionReview` / `sessionReviews` / `submitSessionReview`）、service（`listByUser` / `findById` / 提交 CAS）与契约均不变（F23/F24）。终态回看数据（`fileReviews` / `comment` / `cancelReason` / `resolvedAt`）已在库；`PENDING`/`CANCELLED` 的 `fileReviews` 为 null 属既有事实。 |
| `servers/admin-api` | **无** | 不承载评审域。 |
| `servers/controller-api` | **无** | 评审是 agent-api ↔ 前端直连 GraphQL；控制器只参与文件读取 relay（`fs:read-file`），本需求不改 relay。 |
| `servers/cloud-controller` | **无** | 与评审无关。 |
| `packages/agent-controller`（agent-gear） | **无** | 评审发起 MCP 工具（`agent-session-preview-tools.review`）不变；文件读取协议不变。 |
| `apps/admin-web` | **无** | 管理后台无评审界面。 |

### 3.3 frontend（`apps/agent-web`；`apps/admin-web` 零改动）

> `apps/admin-web` 无评审界面，本需求不触碰其任何文件（与 §3.2 结论一致）。

#### 3.3.1 新增文件

| # | 文件 | 职责 | 关键约束 |
|---|---|---|---|
| FE-01 | `src/lib/review-draft.ts` | 本地持久化适配：`reviewDraftKey` / `readReviewDraft` / `writeReviewDraft` / `scheduleReviewDraft` / `flushReviewDraft` / `cancelScheduledReviewDraft` / `removeReviewDraft` / `pruneExpiredReviewDrafts` / `clearAllReviewDraftStorage`（仅存储层：枚举前缀键删除 + 取消全部在途计时器）/ `sanitizeReviewDraft` / `resetReviewDraftScheduler` | 前缀 `zag:review-draft:v1:`；`DEBOUNCE_MS=300`；`TTL_MS=7*86400_000`；`MAX_BYTES=262144`；读取容错（解析失败 / 版本不符 / 形状非法 / `reviewId` 不匹配 → 无草稿）；清理先取消在途计时器；**复用 `lib/knowledge-base-draft.ts` 的范式（F22）** |
| FE-02 | `src/lib/review-draft.test.ts` | T-RVDP1~12 | 见 §5 |
| FE-03 | `src/stores/review-draft.ts` | 模块级 `Map<reviewId, DraftEntry>`；`subscribe` / `getSnapshot`（**引用稳定**）/ `addComment` / `updateComment` / `removeComment` / `setSummary` / `setActiveFile` / `hydrate(files)` / `clear(reviewId)` / `enterProtection` / **`clearAllReviewDrafts()`（清空内存 `Map` + 通知全部订阅者 + 调 `clearAllReviewDraftStorage()` 清本地键与在途计时器）** / `resetReviewDraftStore()`（测试隔离）/ `useReviewDraft(reviewId, files)` | 不随组件卸载销毁；仅在 `clear` / `clearAllReviewDrafts` 移除；首次访问按 `files` 清洗后 hydrate；变更即 `scheduleReviewDraft`；`visibilitychange`/`pagehide` flush 由 hook 统一挂载 |
| FE-04 | `src/stores/__tests__/review-draft.test.ts` | T-RVDP13~18、T-RVDP45 | 含快照引用稳定、订阅通知与全局清空入口（内存 + 本地） |
| FE-05 | `src/lib/review-submission.ts` | `buildReviewSubmission(fileReviews, summary, files)`：键域过滤 / `body.trim()` / 空正文丢弃 / 无批注文件不产生键 / `comment = summary.trim() \|\| null`；`classifyReviewSubmitError(error)`：`already-resolved` / `validation` / `auth` / `retryable`；`formatReviewDraftAsText(draft, files)`：保护态复制用纯文本清单 | 纯函数、无 React / Apollo |
| FE-06 | `src/lib/__tests__/review-submission.test.ts` | T-RVDP19~21 | 断言逐字错误映射 |
| FE-07 | `src/lib/preview/annotation-label.ts` | `annotationAnchorLabel(anchor)` / `annotationAnchorTitle(anchor)`：三类锚点摘要（行号范围 / 文本片段 / selector），长值截断 + 完整值 tooltip | 由 `AnnotationList` 与 `ReviewCommentList` 共用，删除两处重复实现 |
| FE-08 | `src/lib/preview/__tests__/annotation-label.test.ts` | T-RVDP22 | 截断边界 |
| FE-09 | `src/lib/preview/__tests__/html-inject.test.ts` | T-RVDP25（注入侧） | locate 命令 / token 校验 / annotate=false 不绑点击 |
| FE-10 | `src/components/session/preview/ReviewCommentList.tsx` | 「本文件批注」列表：锚点摘要 + 正文 + 就地编辑（保存/取消）+ 删除 + 点击定位；`readOnly` 时只读；`locateFailedIds` 展示「位置已变化」；空态「本文件暂无批注」；**列表可折叠**（默认展开，PRD §3.4.1 第 4 点）且限高内部滚动 | 纯文本渲染（禁 `dangerouslySetInnerHTML`）；字号 `text-xs`；`min-w-0` + `break-words`；内部滚动 `max-h-*`；折叠为本地视图状态、不持久化 |
| FE-11 | `src/components/session/preview/__tests__/ReviewCommentList.test.tsx` | T-RVDP27（列表部分） | 编辑保存/取消、删除、定位回执、只读 |
| FE-12 | `src/components/session/ReviewRecordsDialog.tsx` | 「评审记录」弹层：`Dialog` + 双分区（待审 / 历史）+ 每条状态色+状态词+文件数+发起/结束时间+取消原因；`skip: !open` 懒加载，`fetchPolicy: 'cache-and-network'`、`notifyOnNetworkStatusChange: false`；`open === true` 时订阅 `subscribeSessionReviewRefresh`（`components/sidebar/review-refresh.ts`）触发 `refetch`（对齐 `ReviewCollapseGroup.tsx:50-63` 现网范式）；空态 / 加载态 / 失败重试；点击记录回传 `onOpenReview(reviewId)` 并关闭 | 状态渲染复用 `review-status.ts`；不新增轮询；打开时才请求；提交/SSE 后重开或打开中均展示最新数据（PRD §3.4.4） |
| FE-13 | `src/components/session/__tests__/ReviewRecordsDialog.test.tsx` | T-RVDP36~37 | 懒加载 skip、双分区、空/错、点击打开 |
| FE-14 | `src/components/session/__tests__/ReviewRecordsDialog.browser.test.tsx` | T-RVDP-WEB-B3 | 375px 无横向溢出、长路径截断、内部滚动 |
| FE-14b | `src/components/session/preview/__tests__/ReviewPanel.a11y.browser.test.tsx` | T-RVDP-WEB-B4 | 键盘可达文件树 / 批注列表 / 提交区；`text-xs` 下限；状态颜色 + 中文词双通道 |
| FE-15 | `src/components/session/__tests__/SessionView.review-records.test.tsx` | T-RVDP39 | 入口可见性、待审计数与 SSE 同步、从弹层打开评审并临时分屏 |
| FE-16 | `src/components/session/preview/__tests__/ReviewPanel.draft.test.tsx` | T-RVDP28~34 | 草稿批注、提交载荷、保护态、错误分流、空态 |
| FE-17 | `src/components/session/preview/__tests__/ReviewPanel.draft.browser.test.tsx` | T-RVDP-WEB-B1/B2 | 刷新恢复（真实 localStorage）、轮询期间焦点不丢 |
| FE-18 | `src/components/session/__tests__/SessionHeader.review-records.test.tsx` | T-RVDP38 | 桌面按钮 + 窄屏收纳 + 计数徽标 |

#### 3.3.2 修改文件

| # | 文件 | 改动 | 关键点 |
|---|---|---|---|
| FE-19 | `src/graphql/preview.ts` | 新增 `GET_SESSION_REVIEW_RECORDS` 与 `SidebarSessionReviewItem` 同型复用；`SessionReviewData` 不变 | 零字段新增（D7） |
| FE-20 | `src/graphql/generated/operations.ts` | codegen 生成 | 不手改 |
| FE-21 | `src/lib/preview/types.ts` | 新增 `ReviewMode`、`ReviewCommentPatch`、`LocateResult = { status: 'located' \| 'not-found' }`、`ReviewAnnotationBinding`（`mode/comments/editable/activeCommentId/onAddComment/onUpdateComment/onRemoveComment/onActivateComment/onLocateResult`） | 单一契约，供三类组件实现 |
| FE-22 | `src/components/session/preview/CodePreview.tsx` | 受控双模：提供 `comments` 即受控；review 模式隐藏批注开关/确认回传/单文件 summary；`onAddComment(body)` 带 `anchor.code`；`activeCommentId` → `revealLineInCenter` + `deltaDecorations` 高亮，切换批注时清理上一批注的高亮装饰（不触发定位回执）；保留 model 复用与 `focusLine` | 定位失败（行号超出总行数）→ `onLocateResult('not-found')` |
| FE-23 | `src/components/session/preview/MarkdownPreview.tsx` | 受控双模：review 模式恒注入 `data-sourcepos`（含 `editable=false`）；`editable` 才绑定 mouseup 选择；`activeCommentId` → 按 `startOffset/endOffset` 定位段落 + 临时 `mark` 高亮；定位失败回执 | 不再直接 `toast`（预览模式的无法映射提示保留） |
| FE-24 | `src/components/session/preview/HtmlPreview.tsx` | 受控双模：review 模式（含终态）注入 locate 脚本；`annotate=false` 时屏蔽点击选择；`activeCommentId` → `postMessage({type:'zag:locate', selector})`，监听 `locate-result` 回执；`sandbox="allow-scripts"` 不变（D5） | `event.source` + token 双校验保留（F11） |
| FE-25 | `src/lib/preview/html-inject.ts` | `HtmlInjectOptions` 增 `locate: boolean`；`injectSelectionScript` 在 `annotate=false && locate=true` 时仍注入脚本（仅定位能力）；新增 `zag:locate` 消息处理、`[data-zag-highlight]` 样式、`locate-result` 回执；`annotate=false` 不绑定 `mouseover/click` 选择 | 无 `allow-same-origin`，一律 `postMessage` |
| FE-26 | `src/components/session/preview/AnnotationList.tsx` | 锚点摘要改用 `annotationAnchorLabel` | 预览模式行为不变 |
| FE-27 | `src/components/session/preview/ReviewPanel.tsx` | **重写核心**：`useReviewDraft` 驱动 `fileReviews/summary/activeFile`；视图模型 `source = PENDING ? draft : server`、`editable = PENDING && !protection`；文件树角标取视图模型计数、文件项 `title` 暴露完整路径（D2）；挂载 `ReviewCommentList`；提交用 `buildReviewSubmission`，提交中禁用、单次在途；`useQuery` 增 `notifyOnNetworkStatusChange: false`（D8）；订阅 `subscribeSessionReviewRefresh` 触发 `GET_SESSION_REVIEW` refetch（超时取消/会话结束即时转只读或保护态，不必等 15s 轮询）；错误按 `classifyReviewSubmitError` 分流（已结束 → 保护态 + 只读快照）；终态渲染服务端历史批注 + 结论 + 取消原因；保护态提示条 + 复制 + 丢弃；成功提交 `clear(reviewId)` 后以 mutation 返回值为终态 | 终态不在本组件停轮询（#759）；删除本地 `STATUS_BADGES`（D9）；`loading && !data` 才骨架（轮询零卸载） |
| FE-28 | `src/components/session/preview/PreviewPane.tsx` | Review tab 不再传 `onAnnotation`；`renderReview` / `ReviewPanelLazy` 类型收敛为 `{ reviewId, sessionId }`；文件 Tab 的 `onAnnotation` 保持不变 | 避免评审批注误入提示词片段（D14） |
| FE-29 | `src/components/session/SessionHeader.tsx` | 新增 props `reviewRecords?: { pending: number; hasAny: boolean }`、`onOpenReviewRecords?: () => void`；桌面工具栏在 Git 变更后插入「评审记录」按钮（`MessageSquare` 复用已导入图标，D20）；窄屏 `session-header-overflow-menu` 插入同入口；`hasAny=false` 不渲染 | 待审计数徽标 `tabular-nums`；`aria-label` 完整 |
| FE-30 | `src/components/session/SessionView.tsx` | **移除** `GET_SESSION_REVIEWS` 的 `onCompleted` 与 `as never` 强转（Apollo Client v4 的 `useQuery` 已不支持 `onCompleted`，F31）；改为直接读取 `data?.sessionReviews` 并用 `useMemo` 派生 `reviewStatuses`、`{ pending, hasAny }`（`notifyOnNetworkStatusChange: false`）；SSE `onSessionReview` 仅在 `review.sessionId === id` 时更新增量并 `refetchReviewStatuses`（F32）；`reviewRecordsOpen` 状态；`handleOpenReviewFromRecords(reviewId)` 复用深链分屏逻辑（`openReview` + 必要时临时分屏，D13）；渲染 `ReviewRecordsDialog` | 不新增轮询源；跨会话 SSE 不得污染当前会话入口/计数；派生口径与轻量投影一致 |
| FE-31 | `src/stores/AuthProvider.tsx` | `login`（切号）与 `logout` 调 **`clearAllReviewDrafts()`（store 入口，内存 + 本地双清）**（D3） | 与 `resetWorkspaceStore` 同段落；SPA 登出/切号不刷新页面，必须清内存 store，否则重登后草稿复活 |
| FE-32 | `src/lib/apollo.ts` | `Not authenticated` 拦截中追加 **`clearAllReviewDrafts()`（store 入口，内存 + 本地双清）**（D3） | 在清 `auth_token`/`auth_user` 旁；`window.location.href` 跳转前同步清内存，避免返回后复活 |
| FE-33 | `src/main.tsx` | `bootstrap()` 内（渲染前）调用 `pruneExpiredReviewDrafts()`（D15） | 异常吞掉并 `logger.warn`，不阻塞启动 |
| FE-34 | `src/components/session/preview/__tests__/ReviewPanel.test.tsx` | **重写**为受控模型：提交三态、只读化、跨文件聚合、同文件多轮聚合按草稿语义回填；状态徽标与取消原因单一来源（T-RVDP35） | 存量 A1/A2/B4 断言必须随模型演进更新 |
| FE-35 | `src/components/session/preview/__tests__/CodePreview.test.tsx` | 追加受控/review-mode 用例；保留预览模式断言 | T-RVDP23/26 |
| FE-36 | `src/components/session/preview/__tests__/MarkdownPreview.test.tsx` | 追加 sourcepos 恒注入、只读不响应选择、定位用例 | T-RVDP24/26 |
| FE-37 | `src/components/session/preview/__tests__/HtmlPreview.test.tsx` | 追加只读定位协议、annotate=false 不选择用例 | T-RVDP25/26 |
| FE-38 | `src/components/session/__tests__/SessionHeader*.test.tsx` | 工具栏快照/入口用例回填（不破坏既有能力清单/Git/分屏断言） | T-RVDP38 |
| FE-39 | `src/components/session/preview/review-status.ts` | 新增 `REVIEW_STATUS_BADGE_CLASSES`（徽标底色 + 文字色，语义 token）供面板/弹层共用；`reviewCancelReasonLabel` 未命中映射时返回 **「其他原因」**（不再回显英文原值），并新增 `reviewCancelReasonTitle(reason)` 供 `title` 展示原值 | 单一来源（D9）；**兼容性影响**：`ReviewCollapseGroup.tsx:194` 同样走该函数，未知原因由「英文原值」变为「其他原因」（`title` 未使用，无破坏）；`ReviewCollapseGroup.test.tsx` 需补一条未映射原因断言 |
| FE-40 | `src/components/sidebar/__tests__/ReviewCollapseGroup.test.tsx` | 回填未映射 `cancelReason` → 「其他原因」断言；其余用例不变 | 仅追加，不删除既有断言 |

> **样式**：`src/index.css` 仅按需补充定位高亮类（如 `.md-annotation-locate`），复用既有 `.zag-focus-highlight` / `.md-annotation-highlight`（F29）；禁止新增运行时依赖与微字号。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 结论 |
|---|---|
| 数据库迁移 / 索引 | **无**（`sessionreviews` 零结构变更，F24）。本地草稿无迁移。 |
| 部署产物 | 仅 `apps/agent-web` 前端构建产物；沿用既有发布通道（Aspire `AddViteApp("agent-web")` / 前端产物发布），无新镜像、无 K8s manifest 变更。 |
| 可观测性 | 前端统一 `logger`（`src/lib/logger.ts`，F30）记录固定事件：`review-draft-restore`（`reviewId`、`fileCount`、`commentCount`、`expired`、`reason`）、`review-draft-persist-degraded`（仅一次）、`review-draft-prune`（`removed`）、`review-submit-failed`（`reason`、`status`、`code`）。**禁止记录批注正文、锚点文本、总体意见**。 |
| 环境变量 | **无新增**。见 §7.4 清单（仅既有 `VITE_LOG_LEVEL` 影响可观测性）。 |
| 缓存 / CDN | 无新增；草稿在 `localStorage`，不参与服务端缓存。 |

### 3.5 qa（测试）

| 项 | 内容 |
|---|---|
| 新增 API spec | `tests/api/src/agent-api/review-draft-persistence.test.ts`（`API-RVDP1~15`），helper 收敛到 `review-draft-persistence-support.ts`；独立 spec 文档见 [[20261214-feat-review-draft-persistence-api-spec.md]] |
| 前端 L1 | `graphql:codegen` + `graphql:check` + `tsc -b` |
| 前端 L2 unit | 新增/回填：`lib/review-draft.test.ts`、`stores/__tests__/review-draft.test.ts`、`lib/__tests__/review-submission.test.ts`、`lib/preview/__tests__/{annotation-label,html-inject}.test.ts`、`ReviewCommentList.test.tsx`、`ReviewPanel.test.tsx`、`ReviewPanel.draft.test.tsx`、`ReviewRecordsDialog.test.tsx`、`SessionHeader.review-records.test.tsx`、`SessionView.review-records.test.tsx`、三类内容组件测试 |
| 前端 L2 browser | `ReviewPanel.draft.browser.test.tsx`、`ReviewPanel.a11y.browser.test.tsx`、`ReviewRecordsDialog.browser.test.tsx` |
| L4 E2E | `tests/e2e/src/session-preview.spec.ts` 追加 `E2E-RVDP1`（1 条黄金路径，`isolated`，纳入 `@smoke` 与否由执行成本决定） |
| 全量回归 | `tests/api` 串行全量（含既有 `T-API-SR1~16`）、`pnpm --dir apps/agent-web test`、`tests/e2e` 串行 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 持久化纯函数（T-RVDP1~12）：键规则、读取容错、清洗、去抖合并、flush、清理取消在途、TTL、256 KiB、存储不可用、前缀批量清理、测试隔离。
  - 草稿 store（T-RVDP13~18、45）：按 `reviewId` 隔离、快照引用稳定、增删改通知、hydrate 清洗、clear、保护态投影、全局清空（内存 + 本地）。
  - 提交/错误纯函数（T-RVDP19~22）：载荷键域与空正文、错误分类逐字、纯文本清单、锚点摘要截断。
  - 内容组件（T-RVDP23~26）：受控上抛、review 模式去开关、定位/回执、预览模式零回归。
  - 面板与入口（T-RVDP27~39）：批注列表、提交、终态、保护态、错误分流、弹层懒加载、入口计数。
  - 生命周期（T-RVDP40~44）：登出/切号（SPA 不刷新，内存 + 本地双清）、鉴权失效清理、启动 TTL、页面隐藏 flush、提交成功清理。
- **绿（最小实现）**：先让「单条批注写入 → store 通知 → 去抖落盘」通过，再补清洗与 TTL；先让 review 模式隐藏开关通过，再补定位协议；先让弹层待审分区通过，再补历史分区与错误态。
- **重构**：全绿后收敛单一来源——草稿键与信封集中 `lib/review-draft.ts`；批注锚点摘要集中 `lib/preview/annotation-label.ts`；提交载荷与错误分流集中 `lib/review-submission.ts`；状态词与取消原因集中 `review-status.ts`；三类组件共享受控 props 类型于 `lib/preview/types.ts`。**RED 状态不重构。**
- **存量断言回填**（common-rules「状态机语义演进要回填测试断言」）：
  - `ReviewPanel.test.tsx` 的 `mock-annotate` seam 由 `onConfirm(AnnotationBatch)` 改为受控 `onAddComment(comment)`；A1「确认后清空 + 合并追加」改为「草稿累积」，B4 三态提交断言改为 `buildReviewSubmission` 产物。
  - `PreviewPane.test.tsx` 中断言 ReviewPanel 收到 `onAnnotation` 的用例删除/改为「ReviewPanel 只收 reviewId/sessionId」。
  - `SessionHeader` 既有工具栏用例补充「无评审记录时不渲染入口」，避免默认 fixture 触发新 DOM。
  - 三类内容组件既有「批注模式 + 确认回传」用例保留为**预览模式**回归（T-RVDP26），不删除。
  - `SessionView` 既有 `sessionReviews` 投影用例若断言 selection 字段，需与新增入口计数口径对齐（仅 `id/status`）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划**不新增/不修改** `docs/knowledges/domain` 领域事实（PRD §六、提案 §5.4 已定「无影响」）。实现期以代码为准核对以下 5 条，发现不一致则在本分支回写：

1. `50-会话与交互/00-上下文概览.md`「评审状态机（SessionReview）」：`PENDING → APPROVED/REJECTED/COMMENTED/CANCELLED`、30 分钟超时、会话结束批量取消、文件上限 50 —— 对应 `servers/agent-api/src/services/session-review-service.ts` 与前端终态渲染（F23/F26）。
2. `50-会话与交互/01-聚合与实体.md` `SessionReview` 字段表：`files` 子文档、`status`、`fileReviews: Mixed`、`comment`、`cancelReason`、`resolvedAt` —— 对应契约与 `graphql/preview.ts` 类型（F24）。
3. 同文档「查询口径（Review 收纳）」：`status`/`statuses` 互斥、`statuses` 上限 50、其余 20、PENDING 在前按 `createdAt` 倒序、终态按 `resolvedAt` 倒序、`sessionTitle` 派生、归属 `userId` + `tenantId` 隔离、无 `workspaceId` —— 对应 `listByUser`（F23）与弹层双查询（D7）。
4. `50-会话与交互/00-上下文概览.md` 口径陷阱 9：Review 列表按需获取与可见性判定 —— 本需求入口计数复用同一轻量投影，不新增第二事实源（D13）。
5. 草稿**不入领域模型**：本地 `zag:review-draft:v1:*` 是浏览器派生状态，与知识库文档草稿同口径（F22）；代码事实核对无偏差则 `docs/knowledges/domain/**` 保持零 diff，PR 描述标注「已核对，无回写」。

## 5. 测试矩阵

> 命名空间 **RVDP**（Review Draft Persistence）：`T-RVDP*` 前端 unit、`T-RVDP-WEB-B*` 真实浏览器、`API-RVDP*` API 集成、`E2E-RVDP*` 全栈黄金路径；全仓检索 `RVDP` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit 纯函数 | T-RVDP1 | 键规则 | `reviewDraftKey('r1') === 'zag:review-draft:v1:r1'`；不同 `reviewId` 不互相覆盖 |
| unit 纯函数 | T-RVDP2 | 读取容错 | 坏 JSON / `v!==1` / 缺字段 / `reviewId` 不匹配 → `null`；不抛错 |
| unit 纯函数 | T-RVDP3 | 读取清洗 | 非法 anchor `kind`、空 `body`、非声明文件键丢弃；`activeFile` 不在 `files` → 回退首个 |
| unit 纯函数 | T-RVDP4 | 去抖合并 | 300ms 内连续 3 次只落最后一次；`unref` 不阻塞测试进程 |
| unit 纯函数 | T-RVDP5 | 强制 flush | 立即落盘并清空 pending |
| unit 纯函数 | T-RVDP6 | 清理防复活 | `clear` 取消在途计时器后不再写入；再次 schedule 可正常落盘 |
| unit 纯函数 | T-RVDP7 | TTL | `updatedAt` 早于 7 天 → 删除；`prune` 仅枚举前缀键，不动其他键 |
| unit 纯函数 | T-RVDP8 | 体积上限 | 序列化 >256 KiB → 不写存储、返回 `oversize` 信号（面板提示一次） |
| unit 纯函数 | T-RVDP9 | 存储不可用 | `localStorage` 取值抛错/`setItem` 抛 QuotaExceeded → 仅内存、返回 `unavailable` |
| unit 纯函数 | T-RVDP10 | 批量清理（存储层） | `clearAllReviewDraftStorage` 删除全部 `zag:review-draft:v1:*`，保留 `auth_token`/`kb-doc-draft:*`；store 级全局清空见 T-RVDP45 |
| unit 纯函数 | T-RVDP11 | `reviewId` 信封一致性 | 信封内 `reviewId` 与键不匹配 → 丢弃（防跨评审串稿） |
| unit 纯函数 | T-RVDP12 | 测试隔离 | `resetReviewDraftScheduler` 清计时器与 pending，不清 localStorage |
| unit store | T-RVDP13 | 按 `reviewId` 隔离 | 两个评审各自批注/总体意见互不影响；卸载组件后快照保留 |
| unit store | T-RVDP14 | 快照稳定与通知 | 无写入时 `getSnapshot()` 引用不变；写入后引用变化且订阅触发 |
| unit store | T-RVDP15 | 增删改与当前文件 | `addComment/updateComment/removeComment/setSummary/setActiveFile` 均调度持久化 |
| unit store | T-RVDP16 | hydrate | 首次访问读存储并按 `files` 清洗；过期/损坏按空草稿 |
| unit store | T-RVDP17 | clear 单条 | 清内存单条 + 删键 + 通知 + 取消在途；其他 `reviewId` 不受影响 |
| unit store | T-RVDP18 | 保护态 | `enterProtection` 后 `editable=false`，草稿内容仍可读、不可提交 |
| unit 纯函数 | T-RVDP19 | 提交载荷 | 仅 `files` 内键；`body.trim()`；空正文丢弃；空文件不产生键；全空 → `{}`；`comment=null` |
| unit 纯函数 | T-RVDP20 | 错误分类 | `Review not found or already resolved` → `already-resolved`；`BAD_USER_INPUT` → `validation`；`Not authenticated` → `auth`；网络/未知 → `retryable` |
| unit 纯函数 | T-RVDP21 | 复制清单 | 纯文本格式含文件、锚点摘要、正文；空草稿返回空串 |
| unit 纯函数 | T-RVDP22 | 锚点摘要 | code 行范围 / html selector / markdown 文本截断；长值附完整 title |
| unit 组件 | T-RVDP23 | CodePreview 受控 | `comments` 注入即受控；review 模式无 `code-annotate-toggle`/`code-confirm`/`code-summary`；`onAddComment` 带 `anchor.code`；`activeCommentId` 触发定位；行号越界 → `onLocateResult('not-found')` |
| unit 组件 | T-RVDP24 | Markdown 受控 | review 模式恒有 `[data-sourcepos]`；`editable=false` 选择不弹批注框；定位高亮；预览模式原行为 |
| unit 组件 | T-RVDP25 | Html 受控 | `annotate=false` 点击不发 `select`；`zag:locate` 命中 → `locate-result located`，未命中 → `not-found`；token/source 不匹配丢弃 |
| unit 组件 | T-RVDP26 | 预览模式零回归 | 三类组件在无 `comments` 时保留开关、确认回传、单文件 summary、`AnnotationList` |
| unit 组件 | T-RVDP27 | 批注列表 | 查看正文、就地编辑保存/取消、删除、点击定位、只读态无编辑删除、`位置已变化` 徽标、空态、折叠开关默认展开且可收起 |
| unit 组件 | T-RVDP28 | 面板提交 | 全文件批注一并提交；空正文过滤；提交中三按钮禁用；提交成功清草稿并切终态 |
| unit 组件 | T-RVDP29 | 终态只读 | 渲染服务端 `fileReviews`、结论、解决时间、取消原因；无编辑/删除/提交入口；角标来自服务端快照 |
| unit 组件 | T-RVDP30 | 保护态 | 终态 + 草稿非空 → 提示条 + 复制 + 丢弃；不自动提交；丢弃后键移除 |
| unit 组件 | T-RVDP31 | 轮询与 SSE 刷新 | hook 参数含 `notifyOnNetworkStatusChange:false`；`loading && !data` 才骨架；轮询中编辑框不卸载；`subscribeSessionReviewRefresh` 到达时触发详情 `refetch` 并即时转终态/保护态 |
| unit 组件 | T-RVDP32 | 错误分流 | `already-resolved` → 保护态 + 可读提示；`validation` → 服务端文案 + 保留输入；网络 → 可重试 |
| unit 组件 | T-RVDP33 | 空态 | 无文件 / 本文件无批注 / `sessionReview=null`（评审不存在）三态文案 |
| unit 组件 | T-RVDP34 | 文件清单变化 | 草稿含已移除文件键时不渲染且不提交 |
| unit 组件 | T-RVDP35 | 状态单一来源 | 徽标底色/文字色与取消原因均来自 `review-status.ts`；未映射 `cancelReason` → 「其他原因」且 `title` 保留原值；Sidebar 收纳行同口径 |
| unit 组件 | T-RVDP36 | 弹层懒加载与刷新 | 关闭 / 首次打开前不发请求（`skip`）；打开后别名双查询且 `fetchPolicy:'cache-and-network'`、`notifyOnNetworkStatusChange:false`；打开态 SSE 触发 `refetch`；待审用 `statuses:[PENDING]`；历史四终态 |
| unit 组件 | T-RVDP37 | 弹层交互 | 点击记录回调 `reviewId` 并关闭；空分区文案；加载失败就地重试 |
| unit 组件 | T-RVDP38 | 顶栏入口 | `hasAny=false` 不渲染；`pending>0` 徽标；窄屏收纳进 `overflow`；`aria-label` 可读 |
| unit 组件 | T-RVDP39 | 会话接线 | `reviewStatuses`/`{pending,hasAny}` 由 `data?.sessionReviews` 派生（无 `onCompleted`）；仅 `review.sessionId === id` 的 SSE 更新当前会话，其他会话事件不改变入口与计数；入口计数随轮询投影刷新；打开记录后评审标签出现并临时分屏 |
| unit 生命周期 | T-RVDP40 | 登出/切号清理 | `logout()` 与 `login()` 清 `zag:review-draft:v1:*` **且清空 store 内存 Map**，不动其他键；同标签页重登后重挂载不恢复旧草稿（SPA 无刷新） |
| unit 生命周期 | T-RVDP41 | 鉴权失效清理 | `Not authenticated` 拦截清草稿（内存 + 本地）+ 清凭据 + 跳登录；跳转前内存已清空 |
| unit 生命周期 | T-RVDP42 | 启动 TTL | bootstrap 调 `pruneExpiredReviewDrafts`，过期键移除且不阻塞渲染 |
| unit 生命周期 | T-RVDP43 | 页面隐藏 flush | `visibilitychange(hidden)` / `pagehide` 立即落盘 |
| unit 生命周期 | T-RVDP44 | 提交成功清理 | mutation 成功 → `clear(reviewId)`；重新打开不恢复旧草稿 |
| unit store | T-RVDP45 | 全局清空入口 | `clearAllReviewDrafts()`：清空内存 Map、通知全部订阅者、删本地前缀键、取消在途计时器；`resetReviewDraftStore()` 为测试隔离且不触碰 localStorage |
| browser（L2） | T-RVDP-WEB-B1 | 刷新恢复 | 真实 localStorage：写批注 + 总体意见 + 切文件 → `reload()` → 恢复当前文件与内容 |
| browser（L2） | T-RVDP-WEB-B2 | 轮询焦点 | 15s 轮询触发后编辑 textarea 不卸载、`document.activeElement` 保持、值不丢 |
| browser（L2） | T-RVDP-WEB-B3 | 溢出防御 | 375/768/1024 三视口：批注列表长正文、长路径、弹层分区 `scrollWidth - clientWidth <= 1` |
| browser（L2） | T-RVDP-WEB-B4 | 无障碍基线 | 键盘可达文件树/批注列表/提交区；`text-xs` 下限；状态双通道（颜色+中文词） |
| API 集成 | API-RVDP1~15 | 见独立 spec | [[20261214-feat-review-draft-persistence-api-spec.md]] §4 |
| E2E | E2E-RVDP1 | 黄金路径 | 发起评审 → 写批注 → 刷新恢复 → 提交 → 终态只读回看 → 待审清零后入口打开历史 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给落点与执行顺序。

| 数据面 | 归属 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `sessionreviews`（`SessionReview`） | agent-api | 既有：`files` / `status` / `fileReviews` / `comment` / `cancelReason` / `resolvedAt` | **零变更**；`PENDING`/`CANCELLED` 的 `fileReviews` 为 null | **无** |
| `fileReviews` JSON 形状 | 前后端共同约定 | 既有 `{file: ReviewComment[]}`，anchor 三型 | 前端读取即校验，未知 anchor 丢弃；提交按提案 §3.3 构造 | **无** |
| 本地草稿 `zag:review-draft:v1:<reviewId>` | 浏览器 `localStorage` | 不存在 | `{v:1, reviewId, fileReviews, summary, activeFile, updatedAt}`；300ms 去抖 / 7 天 TTL / 256 KiB | **无服务端迁移**（本地信封版本化） |
| Apollo 缓存 | 浏览器内存 | 既有 | 详情/列表沿用；提交以 mutation 返回值 + 既有 `refetchQueries` 收敛 | **无** |

**执行顺序**：

1. Phase 0：新增 `GET_SESSION_REVIEW_RECORDS` → `pnpm --dir apps/agent-web run graphql:codegen`（生成物同提交）→ `graphql:check` + `tsc -b`；随后写 `lib/review-draft.ts` 测试（红）。
2. Phase 1：草稿 store + hook（无持久化迁移）。
3. Phase 2：受控接口与定位协议（先改 `lib/preview/*`，再改三类组件）。
4. Phase 3：`ReviewPanel` 重写（依赖 1+2）。
5. Phase 4：入口与弹层（`SessionHeader` / `SessionView` / `ReviewRecordsDialog`）。
6. Phase 5：生命周期接线（`AuthProvider` / `apollo` / `main` / visibility flush）。
7. Phase 6：新增 `tests/api` 回归 spec、L2 browser、E2E 黄金路径、全量回归。

**兼容性说明**：

- 本地键带 `v1` 版本：后续信封演进可升 `v2` 并让旧键按 TTL 自然淘汰；旧 bundle 不认识该前缀，回滚后新键成为无害脏键（不参与任何渲染）。
- 无 DB 迁移、无索引增删，回滚不涉及数据修复。
- 草稿只在对应评审可读时加载：评审不可见/已删除时无 UI 入口，不存在越权展示。

## 7. 上线单

### 7.1 发布步骤

1. **前置门禁**：
   - `pnpm --dir apps/agent-web run graphql:check` + `pnpm --dir apps/agent-web run build`（`tsc -b`）。
   - `pnpm --dir apps/agent-web run test`（unit + browser）全绿；`tests/api` 串行全量全绿；`tests/e2e` 相关 spec 串行全绿。
   - `pnpm --dir apps/agent-web run lint`；`rg "console\." apps/agent-web/src` 无新增（`logger` 唯一出口）。
   - UI/UX 静态守卫 `src/__tests__/ui-ux-standards.test.ts` 通过（无 `<12px`、无硬编码色值）。
2. **合并**：本 PR（#813）合并至 `main`（主 PR 自动更新）。
3. **构建与发布**：按既有 `agent-web` 发布通道构建静态产物并替换部署（`aspire publish -o aspire/manifest` 或现有 CI 产物发布）；**无后端镜像、无 K8s manifest、无数据库操作**。
4. **发布后 5 分钟观察**：评审面板可打开、新增批注即时出现在列表与角标、刷新后草稿恢复、提交后进入终态、会话顶部「评审记录」入口出现且可打开历史。

### 7.2 回滚方案

- **纯前端回滚**：将 `agent-web` 产物回退到上一版本（N-1）。服务端与数据库无需回滚。
- **草稿兼容**：N-1 版本不读取 `zag:review-draft:v1:*`，键变为无害残留，按 7 天 TTL 或登出清理自然淘汰；如需立即清理，可在浏览器控制台执行 `Object.keys(localStorage).filter(k=>k.startsWith('zag:review-draft:v1:')).forEach(k=>localStorage.removeItem(k))`（仅运维手册使用，不进入产品）。
- **回滚判定**：出现「评审面板白屏 / 提交恒失败 / 草稿串评审」任一即回滚；单点视觉问题不回滚。

### 7.3 监控告警

前端无服务端指标，采用**结构化日志 + 用户可见降级**双通道（`src/lib/logger.ts`，生产默认静默，需 `VITE_LOG_LEVEL` 或 DEV 才输出）：

| 事件 | 级别 | 字段（禁止正文） | 告警口径 |
|---|---|---|---|
| `review-draft-restore`（失败/过期） | `warn` | `reviewId`、`fileCount`、`commentCount`、`expired`、`reason` | 失败率异常升高（灰度期人工抽样） |
| `review-draft-persist-degraded` | `warn`（每会话一次） | `reason: unavailable \| quota \| oversize` | 任意出现即记录；不阻断评审 |
| `review-draft-prune` | `info` | `removed` | 仅观测 |
| `review-submit-failed` | `error` | `reason`、`status`、`code` | 显著升高（尤其 `validation`）需排查与 #764 的校验口径 |
| 服务端 | — | 无新增 | 沿用既有 agent-api 评审相关日志 |

**降级与用户提示**：草稿不可用 → 一次性 toast「本地草稿保存不可用，刷新后无法恢复」；提交失败 → 保留草稿 + 可读原因；评审已结束 → 保护态只读。

### 7.4 环境变量清单

| 变量 | 新增 | 作用 |
|---|---|---|
| `VITE_LOG_LEVEL` | 否 | 控制前端 `logger` 输出级别（`debug/info/warn/error`），用于灰度期观测草稿事件 |
| `VITE_API_URL` | 否 | 既有 API 基址（bootstrap 降级用） |
| 其他 | 无 | 本需求不引入任何新环境变量、密钥或开关 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

> 口径：**代码 > 契约 > 领域模型文档**。行号对应当前分支 `869b5b23`。

| ID | 事实 | 证据 | 对本计划的影响 |
|---|---|---|---|
| F1 | 评审面板的批注/总体意见/当前文件是组件内 `useState` | `ReviewPanel.tsx:58-60` | 必须迁出到模块级草稿 store（FE-03/FE-27） |
| F2 | 详情查询 15s 轮询但未设 `notifyOnNetworkStatusChange` | `ReviewPanel.tsx:62-66` | 补守卫（D8）；`loading && !data` 已满足 |
| F3 | 面板本地 `STATUS_BADGES` 与 `review-status.ts` 重复，且用「待评审」 | `ReviewPanel.tsx:49-55` vs `review-status.ts:27-33` | 收敛单一来源「待审查」（D9） |
| F4 | 文件树角标只统计本地 `fileReviews`；终态 `resolved` 时该值为空 | `ReviewPanel.tsx:85,159-163` | 终态角标改取服务端 `fileReviews`（FE-27） |
| F5 | 三类组件以 `onConfirm(AnnotationBatch)` 一次性回传 | `CodePreview.tsx:241-251`、`MarkdownPreview.tsx:84-93`、`HtmlPreview.tsx:85-95` | 新增受控接口（FE-21~24），保留预览回传（D10） |
| F6 | 三类组件各自持有本地批注/总体意见并在确认后清空 | `CodePreview.tsx:93`、`MarkdownPreview.tsx:29`、`HtmlPreview.tsx:36` | review 模式改受控；预览模式保留 |
| F7 | review 场景仍渲染「批注模式 / 确认回传 / 单文件总体意见」 | `CodePreview.tsx:262-307`、`MarkdownPreview.tsx:103-147`、`HtmlPreview.tsx:104-164` | review 模式隐藏（PRD 功能点 1） |
| F8 | `MarkdownPreview` / `HtmlPreview` 未使用 `readOnly`；`CodePreview.readOnly` 仅控制 Monaco | 组件签名与 `CodePreview.tsx:171` | 只读语义改由 `editable` 统一表达 |
| F9 | `data-sourcepos` 仅在 `annotate=true` 注入 | `components/session/MarkdownContent.tsx:170-178` | review 模式恒注入（D6） |
| F10 | HTML 注入在 `annotate=false` 时原样返回 | `html-inject.ts:88-90` | 增 `locate` 选项（D5） |
| F11 | HTML 选择回传已做 `event.source` + token 双校验 | `HtmlPreview.tsx:47-69`、`html-inject.ts:73-78` | 定位回执复用同协议 |
| F12 | HTML iframe `sandbox="allow-scripts"`（无 `allow-same-origin`） | `HtmlPreview.tsx:139` | 定位只能 `postMessage`，不得改 sandbox |
| F13 | `AnnotationList` 仅「摘要 + 删除」，无编辑/定位 | `AnnotationList.tsx:24-51` | 新增 `ReviewCommentList`（FE-10） |
| F14 | 面板终态只有一行结论，不渲染历史批注 | `ReviewPanel.tsx:244-249` | 终态只读回看（FE-27） |
| F15 | Review 标签按激活条件渲染，不保活 | `PreviewPane.tsx:138-142`、`stores/preview.ts:148-157` | 恢复责任归草稿层（提案 D8） |
| F16 | `PreviewPane` 将 `onAnnotation` 传给 ReviewPanel | `PreviewPane.tsx:140,263-285` | 移除（D14） |
| F17 | 会话已有 15s 评审轻量投影（仅 `id/status`） | `SessionView.tsx:401-422` | 入口计数复用，不新增轮询（D13） |
| F18 | SSE `onSessionReview` 仅更新状态色并触发投影 refetch | `SessionView.tsx:448-454` | 入口计数随投影自然刷新（FE-30） |
| F19 | 顶栏工具栏与窄屏收纳插入点明确 | `SessionHeader.tsx:576-644`、`421-470` | 入口落点（FE-29） |
| F20 | Apollo 鉴权失效仅清 `auth_token`/`auth_user` 与 cookie | `lib/apollo.ts:10-24` | 追加草稿清理（D3/FE-32） |
| F21 | `AuthProvider.login/logout` 清理范围为工作区与凭据 | `stores/AuthProvider.tsx:76-97` | 追加 `clearAllReviewDrafts()`（FE-31） |
| F22 | 知识库草稿已有「前缀键 / 300ms 去抖 / 读取容错 / 清理取消在途」范式 | `lib/knowledge-base-draft.ts:9-170` | 评审草稿同口径复用，不造第二套语义 |
| F23 | 服务端 `sessionReviews` 互斥、上限与排序在 service 固化 | `session-review-service.ts:137-172`、`resolvers/session.ts:571-590` | 弹层分区不加分页（D7） |
| F24 | 契约字段与参数已满足全部消费 | `contracts/agent-session.graphql:314-362,1125-1126` | 零契约变更 |
| F25 | 既有 API 测试已覆盖 `T-API-SR1~16`（创建/提交/取消/过滤/上限/隔离/SSE） | `tests/api/src/agent-api/session-review.test.ts` | 新 spec 定位为**独立可执行的消费面回归契约**：与既有用例存在交叉，但只断言本需求新依赖的语义（三锚点原样回读、空载荷、会话维度双分区、终态快照形状、SSE 字段、零契约漂移），不删除既有断言（§3.5） |
| F26 | 领域模型评审状态机与查询口径与代码一致 | `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` §评审、`01-聚合与实体.md:191-206` | 无需回写（§4.2） |
| F27 | UI/UX 硬约束：≥12px、状态双通道、轮询零卸载 | `ui-ux-standards.md:13,154`、`frontend-rules.md:71` | 组件与测试矩阵显式覆盖 |
| F28 | 前端已具备 `Dialog` / `DropdownMenu` / `Popover` / `useSyncExternalStore` 基建，无需新依赖 | `components/ui/*`、`stores/preview.ts` | 弹层与 store 零新增依赖 |
| F29 | 既有高亮样式类可复用 | `index.css:236,239,252` | 只补定位类，不新建视觉体系 |
| F30 | 前端日志唯一出口为 `src/lib/logger.ts`（生产默认静默） | `lib/logger.ts:1-43` | 可观测性口径（§7.3） |
| F31 | Apollo Client v4 的 `useQuery` 已移除 `onCompleted`；现网 `GET_SESSION_REVIEWS` 仍在查询上使用它并整体 `as never`，真实运行时不执行 | `apps/agent-web/package.json:22`（`@apollo/client ^4.1.9`）、`SessionView.tsx:404-416` | 入口/状态派生必须改为读取 `data`（FE-30），不得沿用回调（B2） |
| F32 | 用户级 SSE `onSessionReview` 未判断 `review.sessionId === 当前会话` 即写入状态映射 | `SessionView.tsx:448-454` | 入口计数与状态色必须按会话过滤（FE-30/T-RVDP39），否则他会话事件污染当前会话（B2） |
| F33 | `review-status.ts` 仅有文字色/圆点色，无徽标底色；`reviewCancelReasonLabel` 未命中时回显原值 | `review-status.ts:11-48`、`ReviewCollapseGroup.tsx:194` | 需扩 `REVIEW_STATUS_BADGE_CLASSES` 并统一「其他原因」降级（FE-39，B3） |
| F34 | `sessionFileContent` 不是 agent-api 直接读盘，而是 `session:command` → controller-api `fs:read-file` → 控制器回 `fs:read-file:result` → Redis 轮询（500ms × 30，超时文案固定） | `resolvers/session.ts:76-141`、`controller-api/src/services/fs-read-file-service.ts:24-51`、`socketio.ts:936-937` | API-RVDP12 必须在 fake controller 上挂 `fs:read-file` 应答器（B4） |

### 8.2 计划期裁决（D）

| ID | 议题 | 裁决 | 理由 |
|---|---|---|---|
| D1 | 终态非空草稿处置 | **采纳保护态**：终态且草稿非空 → 只读展示未提交批注 + 复制 + 丢弃，不自动提交 | 超时取消/跨端处理会静默丢稿；与 PRD 功能点 6 一致 |
| D2 | 「文件树可收起」归属 | **折叠由 #759 实现**；本需求不实现折叠，但保留文件树内部滚动、`truncate` 与「完整路径 `title` 悬浮」（满足本 PRD §3.4.6 的可查看完整值要求） | #759 PRD/提案已把「文件树折叠 + 路径 tooltip」列为验收项（其 PRD 功能点 4 / 提案 §7），双实现会冲突；本 PRD 功能点 3 的验收清单不含折叠，故不构成验收缺口。`title` 是最低成本满足 §3.4.6 的方式，且不与 #759 的折叠实现冲突 |
| D3 | 鉴权失效 / 切号清理落点 | `AuthProvider.login`（切号）、`AuthProvider.logout`、`apollo.ts` 的 `Not authenticated` 拦截**三处**统一调 store 的 `clearAllReviewDrafts()`（**内存 Map + localStorage 前缀键 + 在途计时器一并清**） | 现网三处均不清草稿（F20/F21）；且 `login`/`logout` 是纯 SPA 状态切换、不刷新页面，只清 `localStorage` 会让模块级草稿在重登后从内存复活（B1） |
| D4 | 锚点定位回执 | 内容组件新增 `onLocateResult(commentId, 'located' \| 'not-found')`；面板在列表项显示「位置已变化」 | 提案 D1 未列回执，PRD §3.4.2 要求该提示 |
| D5 | HTML 只读定位协议 | `injectSelectionScript(html, { annotate, locate, token })`；`zag:locate` 命令 + `locate-result` 回执；`annotate=false` 时只注入定位能力、不绑选择；`sandbox` 不变 | iframe 无 same-origin，只能用 `postMessage`；终态回看需点击定位 |
| D6 | Markdown 终态 sourcepos | review 模式（含 `editable=false`）恒注入 `data-sourcepos`；仅 `editable` 绑定选择 | 否则终态无法按 offset 定位 |
| D7 | 弹层待审分区查询口径 | 待审用 `statuses: [PENDING]`（上限 50），历史用 `statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED]`；零契约改动 | 与侧边栏收纳行同口径，避免与提案 §3.2 的 20 上限差异 |
| D8 | 轮询守卫范围 | 仅补 `notifyOnNetworkStatusChange: false` 与 `loading && !data`；**终态停轮询归 #759** | #759 明确承接「终态轮询收敛」，避免并行改同一行 |
| D9 | 状态词 / 取消原因来源 | 删除面板本地 `STATUS_BADGES`，统一 `review-status.ts`：新增 `REVIEW_STATUS_BADGE_CLASSES`（徽标底色+文字色）；未映射 `cancelReason` 展示「其他原因」并在 `title` 保留原值；值域扩展与中文映射增量由 #759/#764 在该文件续写；侧边栏收纳行共用同一函数（未知原因展示同步变化） | 单一来源 + 未知原因可降级，不越界定义 #764 的值域；`ReviewCollapseGroup` 仅字符串展示，无结构破坏 |
| D10 | 受控 / 非受控双模 | 提供 `comments` 即受控；不提供则保留内部状态与确认回传；preview 模式零变化 | 独立文件预览仍依赖旧回传链路（提案 D1） |
| D11 | 草稿 store 形态 | 模块级 `Map` + `useSyncExternalStore`；快照引用稳定；不引入 zustand | 与既有预览 store 同型，零新依赖 |
| D12 | 提交载荷与错误分流 | 抽纯函数 `buildReviewSubmission` / `classifyReviewSubmitError`；客户端不重复实现服务端全量校验 | 与 #764 双端规则以服务端为权威（提案 D9） |
| D13 | 入口数据源 | 入口可见性与待审计数复用既有 15s 轻量投影（直接读 `data?.sessionReviews`，不再依赖 Apollo v4 已移除的 `onCompleted`），叠加按 `sessionId` 过滤的 SSE 增量；弹层用新增 operation 懒加载；不新增第二事实源 | 与侧边栏收纳同口径（提案 D7）；避免跨会话事件污染（B2） |
| D14 | ReviewPanel 批注去向前端 | 移除 `PreviewPane` → `ReviewPanel` 的 `onAnnotation`；文件 Tab 仍可回传 | 评审批注不再进提示词片段（PRD 功能点 1） |
| D15 | TTL 扫描时机 | 应用启动（`main.tsx` bootstrap）+ 每次读取草稿前 | 提案 §4.2 要求；异步/异常不阻塞启动 |
| D16 | 写入去抖与 flush | 300ms 去抖；`visibilitychange(hidden)` / `pagehide` / 提交前 flush；清理先取消在途 | 与知识库草稿一致（F22） |
| D17 | 多标签并发 | last-write-wins；不监听 `storage` 事件 | 提案 §4.2 明确非目标 |
| D18 | 批注删除交互 | 即时删除，无二次确认、无撤销 | PRD 功能点 3 要求即时生效；减少交互成本 |
| D19 | 日志脱敏 | 仅记录 `reviewId`/数量/体积/错误类型；禁止正文、锚点文本、总体意见 | PRD §4.3 / 提案 §6.2 |
| D20 | 图标与入口形态 | 复用 `SessionHeader` 已导入的 `MessageSquare`；文案「评审记录」；计数徽标 `tabular-nums` | 避免依赖未安装的图标包；文案与 PRD 一致 |
| D21 | API spec 交付形态 | 独立文件 `20261214-feat-review-draft-persistence-api-spec.md` + `tests/api` 新 spec 文件（`API-RVDP1~15`） | 本需求零后端改动，spec 定位为「消费面回归契约」 |
| D22 | 存量测试回填边界 | 重写 `ReviewPanel.test.tsx`；扩写三类组件、`PreviewPane`、`SessionHeader`、`SessionView` 测试；保留预览模式既有用例 | 模型演进必须回填断言（common-rules Test Pitfalls） |

## 9. 验收 checklist

### Phase 0 基座

- [ ] `GET_SESSION_REVIEW_RECORDS` 双查询在弹层打开时发出、关闭时不发（`skip`）。
- [ ] `graphql:check` 与 `tsc -b` 通过；生成物无手改。
- [ ] 草稿纯函数 T-RVDP1~12 全绿（含 TTL、256 KiB、存储不可用、清理防复活）。

### Phase 1 草稿 store

- [ ] T-RVDP13~18、T-RVDP45 全绿；切换文件/标签后快照仍在；快照引用稳定。
- [ ] 组件卸载不销毁 store；`clear(reviewId)` / `clearAllReviewDrafts()` 移除条目并通知订阅者。

### Phase 2 受控批注

- [ ] review 模式三类组件均无「批注模式 / 确认回传 / 单文件总体意见」。
- [ ] 添加批注即时上抛，正文为空不产生批注。
- [ ] 三类锚点点击可定位高亮；无法定位回执「位置已变化」。
- [ ] HTML 终态可只读定位；Markdown 终态保留 `data-sourcepos`。
- [ ] preview 模式既有行为零回归（T-RVDP26）。

### Phase 3 评审面板

- [ ] 批注列表支持查看/编辑/删除/定位；编辑取消不改原文；删除同步角标与提交载荷。
- [ ] 文件树角标计数正确（待审取草稿、终态取服务端），0 不展示；长路径 `truncate` + `title` 可查看完整值。
- [ ] 提交一次携带全部文件批注；空正文与未声明文件键被剔除；提交中按钮禁用。
- [ ] 终态渲染服务端历史批注、结论、解决时间、取消原因；无编辑/删除/提交入口。
- [ ] 终态且草稿非空 → 保护态（提示 + 复制 + 丢弃），不自动提交。
- [ ] `already-resolved` / `BAD_USER_INPUT` / 网络错误分别保留草稿并给可读提示。
- [ ] 15s 轮询期间输入框不卸载、不丢焦点。

### Phase 4 入口与弹层

- [ ] 存在任意评审时入口出现；`PENDING` 计数准确并随评审结束实时减少；无评审不出现。
- [ ] 待审清零后入口仍在，可打开历史。
- [ ] 弹层双分区、懒加载、空态、失败重试；点击记录打开评审并临时分屏，关闭评审回到原布局。
- [ ] 窄屏入口收纳进「更多操作」，375px 无横向溢出。

### Phase 5 生命周期

- [ ] 提交成功 / 用户丢弃 / 7 天过期 / 登出 / 鉴权失效均清理草稿（**内存 store 与 localStorage 双清**）；清理后在途写入不复活。
- [ ] SPA 内登出再登录（不刷新页面）不恢复旧草稿。
- [ ] 存储不可用时评审与提交不受阻，提示一次。
- [ ] 刷新恢复批注、总体意见与当前文件。

### Phase 6 QA 与发布

- [ ] `T-RVDP1~45`、`T-RVDP-WEB-B1~4`、`API-RVDP1~15`、`E2E-RVDP1` 全绿。
- [ ] `tests/api` 串行全量无回归（含 `T-API-SR1~16`）；前端 unit + browser 全量通过。
- [ ] 领域模型零 diff（PR 描述标注「已核对，无回写」）。
- [ ] 发布后 5 分钟观察项全部通过（§7.1 步骤 4）。

## 10. 命令参考

```bash
# 前端契约与类型
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 前端测试与静态检查
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web test
pnpm --dir apps/agent-web run lint

# 服务编排（仅 API / E2E 需要）
aspire start
aspire wait agent-api controller-api

# API 集成（串行，勿与 e2e 并行）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<aspire 连接串，tlsAllowInvalidCertificates=true> \
pnpm --dir tests/api test

# E2E 黄金路径
pnpm --dir tests/e2e test -- session-preview
```

## 11. 相关文档

- 产品方案：[[../../product/draft/20261214-review-draft-persistence.md]]
- 技术方案：[[../proposals/20261214-feat-review-draft-persistence.md]]
- API 集成测试 Spec：[[20261214-feat-review-draft-persistence-api-spec.md]]
- 契约：[[../../../contracts/agent-session.graphql]]
- 既有基线：[[20261105-feat-session-interaction-content-preview.md]]、[[../proposals/20261130-feat-review-module-optimization/proposal-review-module-optimization-frontend.md]]
- 并行需求：#759（触发体验与背景）、#764（后端生命周期加固）
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../frontend-rules.md]]、[[../frontend-testing-architecture.md]]、[[../ui-ux-standards.md]]
