---
description: Review 模块优化前端实现方案——会话侧边栏 Review 待办由常驻置顶区块改为「已归档」同款底部折叠收纳行（仅有待审查时展示、无数量徽标、展开懒加载、清零即隐藏），含 UI 设计与交互说明，严格遵守 ui-ux-standards.md
type: Permanent
---

# Review 模块优化 - 技术提案（frontend）

**功能名称**: Review 模块优化（会话侧边栏 Review 待办收纳）
**关联 PRD**: `docs/product/draft/20261130-review-module-optimization.md`
**关联契约**: `proposal-review-module-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.1（Review 返工修订：收纳行改为父级条件挂载，清零即卸载以复位展开态/查询/订阅）
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-review-module-optimization`
**领域模型影响**: 无（纯展示层改造：不涉及领域概念、聚合、状态机、权限；SessionReview 状态色仅为呈现映射）。领域模型查询口径事实随 contract/backend 方案同步于 `docs/knowledges/domain/50-会话与交互/`

## 1. 概述

### 1.1 背景

当前 Review 模块在 `apps/agent-web/src/components/sidebar/SessionsPanel.tsx` **顶部常驻**渲染 `ReviewSection`：只要存在任意 Review 记录（含已处理历史）就占据会话列表顶部，待审查为 0 时仍显示「暂无待审查」空占位。多会话并行时活跃会话被推离视野（Issue #649）。

### 1.2 目标

1. Review 入口收敛为会话列表**底部收纳行**（「已归档」上方），形态与交互与「已归档」分组完全一致；
2. **待审查数为 0 时整体不展示**（含仅有已审查历史的情形），清零即隐藏、来单即出现；
3. 展开后「待审查」列表 + 「已审查」内层折叠分组，条目点击直达会话评审界面；状态实时同步零回归。

### 1.3 范围

`apps/agent-web` 纯前端改造（组件、GraphQL 文档、少量测试改写）。零业务功能退化、零后端行为依赖新增（仅消费 contract 增量）。`apps/admin-web` 不涉及。

## 2. 技术架构

### 2.1 UI 结构图

```mermaid
flowchart TD
    subgraph ContextPanel["Context Panel（会话领域）"]
        List["活跃会话列表（滚动区）<br/>列表顶部仅「最近活动」+ 会话条目"]
        subgraph Footer["底部收纳区（ContextPanelFooter·shrink-0）"]
            Review["Review 收纳行（仅有待审查时渲染）<br/>图标 +「Review」+ 展开/收起箭头·无数量徽标"]
            Archive["「已归档」收纳行（现状不动）"]
        end
        List --- Footer
    end
    Review -->|点击展开| Panel["展开面板（限高滚动）"]
    Panel --> P1["「待审查」列表<br/>所属会话 / 文件数 / 等待状态"]
    Panel --> P2["「已审查」内层折叠分组<br/>状态色：通过/驳回/仅评论/已取消"]
    P1 & P2 -->|点击条目| Deep["navigate /sessions/:id?review=:reviewId"]
```

### 2.2 模块划分

| 模块（文件） | 职责 | 变更 |
|---|---|---|
| `components/sidebar/ReviewCollapseGroup.tsx`（新，取代 `ReviewSection.tsx`） | 收纳行 + 展开面板 + 两组列表 + 错误/加载态 | 新增；`ReviewSection.tsx` 删除（行为迁移） |
| `components/sidebar/ContextPanelFooter.tsx` | 挂载 `ReviewCollapseGroup` 于「已归档」行**上方** | 小改（条件渲染） |
| `components/sidebar/SessionsPanel.tsx` | 移除顶部 `<ReviewSection />` | 删除一行 |
| `graphql/preview.ts` | 新增 `GET_SIDEBAR_SESSION_REVIEWS`（单文档别名双查询） | 新增文档 |
| `components/session/preview/review-status.ts`（新，自 `PreviewTabBar.tsx` 抽取） | `REVIEW_STATUS_CLASSES` / 状态词表单一来源 | 抽取复用 |
| `pages/MainLayout.tsx` / `pages/HomePage.tsx` / `components/layout/ActivityRail.tsx` | 零改动（可见性判定数据源沿用 `homeOverview.sessionReviews`） | 不动 |

## 3. API 设计（消费口径）

以 contract 方案为准。前端查询：

```graphql
query GetSidebarSessionReviews {
  pending: sessionReviews(statuses: [PENDING]) {
    id sessionId sessionTitle files status createdAt
  }
  history: sessionReviews(statuses: [APPROVED, REJECTED, COMMENTED, CANCELLED]) {
    id sessionId sessionTitle files status cancelReason resolvedAt
  }
}
```

- **可见性判定**：`useHomeOverview().sessionReviews.some(r => r.status === 'PENDING')`（既有聚合，零新增请求；PENDING 在前排序保证 20 条上限内存在性可靠）。判定结果用于 **`ContextPanelFooter` 条件渲染**：`{hasPending && <ReviewCollapseGroup … />}`，清零即卸载（展开态、内层「已审查」、查询与 SSE 订阅随之复位；再次出现必然默认收起）。
- **展开懒加载**：`useQuery(GET_SIDEBAR_SESSION_REVIEWS, { skip: !open || !hasPending, fetchPolicy: 'cache-and-network' })`——与 `GET_ARCHIVED_SESSIONS` 同口径（`skip: !archivedOpen`），并叠加 `!hasPending` 双保险（禁止隐藏期间仍有在飞查询）。
- **实时同步**：既有 `useUserEventStream` 的 `session_review_requested` / `session_review_updated` → MainLayout `refetch()`（HOME_OVERVIEW，驱动收纳行出现/消失）+ 「可见且展开」时 `refetch()` 懒查询（订阅 effect 同时判 `open` 与 `hasPending`）；不新增轮询（PRD §4.1）。

## 4. UI 设计与交互说明（严格遵守 `docs/engineering/ui-ux-standards.md`）

### 4.1 收纳行（与「已归档」同款形态）

```tsx
<button
  type="button"
  aria-expanded={open}
  data-testid="review-collapse-row"
  className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
>
  <span className="flex items-center gap-2">
    <ClipboardCheck className="size-3.5 shrink-0" strokeWidth={1.75} />
    <span>Review</span>
  </span>
  {open ? <ChevronDown className="size-3.5 shrink-0" strokeWidth={1.75} />
        : <ChevronRight className="size-3.5 shrink-0" strokeWidth={1.75} />}
</button>
```

设计规格（逐项对齐规范）：

| 项 | 规格 | 规范依据 |
|---|---|---|
| 位置 | `ContextPanelFooter` 内、「已归档」行上方；容器沿用 `shrink-0 border-t border-sidebar-border px-2 py-1.5` | §4.2「已归档」分组；PRD 3.4「底部收纳区自上而下」 |
| 图标 + 文案 + 箭头 | `ClipboardCheck`（lucide，size-3.5 / strokeWidth 1.75）+「Review」+ 右侧 `ChevronDown/ChevronRight` | §4.2 与「已归档」同款；「Review」为专有技术名词保留原文（§1.5） |
| 字号 | `text-xs`（12px）收纳行、条目主行 `text-xs font-medium`、副行 `text-xs text-muted-foreground` | §2.2 最小 12px 红线（严禁 `text-[9/10/11px]`） |
| 数量徽标 | **不展示**（折叠/展开均无括号计数；内层「已审查」组标题同样去计数，仅「已审查」） | PRD 5.2「无计数徽标」；§6 反模式「禁止归档计数」同口径 |
| 交互 | 点击整行展开/收起（`aria-expanded`），再次点击收起；默认收起 | 与「已归档」一致 |
| 展开面板 | `max-h-64 overflow-y-auto` 限高内滚动；两组纵向排布 | PRD 3.3「列表区域限高、超出滚动」；§5.3 溢出防御 |

### 4.2 可见性与状态流转

| 条件 | 行为 |
|---|---|
| 存在 PENDING | 渲染收纳行（默认收起） |
| 待审查 = 0（含仅有已审查历史） | **整体不渲染**（PRD 功能点 2；历史从对应会话评审界面回看） |
| 展开期间待审查全部处理/自动取消 | 列表实时清空 → 收纳行随之**卸载**（PRD 3.5）；展开态/内层折叠复位，隐藏期间查询 `skip:true`、SSE 不触发面板刷新 |
| 新 Review 请求到达 | SSE → HOME_OVERVIEW refetch → 收纳行**重新挂载**并以收起态出现，无需手动刷新 |

### 4.3 展开列表与条目

- **「待审查」组**：组标题 `text-xs font-medium text-muted-foreground`「待审查」（无计数）；条目两行紧凑卡片：
  - 第一行：状态圆点（`size-2 rounded-full`）+ 所属会话（`review.sessionTitle || review.sessionId.slice(-8)`，`truncate` + `min-w-0`）；
  - 第二行：等待状态 + 文件数（`等待审查 · {files.length} 个文件`，`text-xs text-muted-foreground`）。
- **「已审查」内层折叠组**：`ChevronDown/ChevronRight` + 「已审查」（无计数），默认折叠（与「已归档」同款交互）；条目以状态色 + 中文状态词双重区分：

| 状态 | 中文状态词 | 圆点/文字色（复用 `REVIEW_STATUS_CLASSES` 单一来源） |
|---|---|---|
| APPROVED | 已通过 | `--success`（`bg-success` / `text-success-text`） |
| REJECTED | 已驳回 | `--destructive`（`bg-destructive` / `text-destructive-text`） |
| COMMENTED | 仅评论 | `text-muted-foreground` |
| CANCELLED | 已取消 | `text-muted-foreground` + `italic`（附 `cancelReason`：超时/会话关闭） |

  状态词与色并用，**不依赖颜色单一通道**表达状态（无障碍）；不使用原生 Emoji 图标（§6）。
- **点击条目**：`navigate('/sessions/${sessionId}?review=${id}')`（既有深链，零改动）；已审查条目同样直达评审界面回看结论（PRD 功能点 4）。
- **加载态**：`加载中…`（`loading && !data`，防轮询卸载——§5.2 轮询零卸载）；**错误态**：`加载失败` + 「重试」（`refetch`）内联展示，不阻塞其余区块（§5.2 局部错误隔离）。

### 4.4 主题、响应式与反模式守卫

- 全部颜色引用语义 Token（`--warning`/`--success`/`--destructive`/`--muted`/`--border`/`--sidebar`），禁止硬编码色值；暗色模式禁止 `bg-white` 类残留（§3、§6）。
- 数字（文件数）加 `tabular-nums`（§2.1）。
- Flex 子项 `min-w-0` + `truncate`，防长会话标题溢出（§5.3）。
- 移动端（`<768px`）复用同一收纳组件，形态与桌面一致、不占列表顶部（PRD 3.5）；触控目标 ≥ 40px 由整行按钮高度（`py-1.5` 行高 + 行内点击区）保障。
- 全中文交互文案（「加载中…」「加载失败」「重试」「待审查」「已审查」「已通过/已驳回/仅评论/已取消」），「Review」为专有名词保留（§1.5）。

## 5. 技术实现方案

### 5.1 核心流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant FB as ReviewCollapseGroup
    participant OV as useHomeOverview（既有聚合）
    participant GQL as agent-api
    participant SSE as useUserEventStream

    OV->>FB: sessionReviews（可见性：存在 PENDING）
    FB-->>U: 渲染收纳行（默认收起，零额外请求）
    U->>FB: 点击收纳行展开
    FB->>GQL: GetSidebarSessionReviews（skip 解除，懒加载）
    GQL-->>FB: pending[] + history[]（sessionTitle 已补齐）
    FB-->>U: 待审查列表 + 已审查折叠组
    U->>FB: 点击条目
    FB->>U: navigate /sessions/:id?review=:id（评审界面）
    SSE-->>FB: session_review_*（MainLayout refetch 聚合 + 面板 refetch）
```

### 5.2 关键实现点

1. **挂载点迁移与条件挂载**：`SessionsPanel` 删除顶部 `<ReviewSection sessionReviews={…} />`；`ContextPanelFooter` 在「已归档」按钮前插入 `{hasPending && <ReviewCollapseGroup sessionReviews={sessionReviews} />}`（`hasPending` 由 props/`useHomeOverview` 派生）。**条件挂载是复位手段**：清零即卸载，展开态与内层折叠不会带到下一次出现；组件内 `hasPending` 判定与复位 effect 仅作防御。
2. **懒加载**：`useQuery(GET_SIDEBAR_SESSION_REVIEWS, { skip: !open || !hasPending, fetchPolicy: 'cache-and-network', notifyOnNetworkStatusChange: false })`；加载分支写 `loading && !data`（Apollo v4 轮询陷阱，`frontend-rules.md`）。
3. **SSE 到达面板保鲜**：`useUserEventStream` 的 `onSessionReview` 既有回调链上追加面板 `refetch()`（仅「可见且 `open`」时，订阅 effect 依赖 `[open, hasPending, refetch]`），保持「状态实时同步」验收且不新增轮询；隐藏期间不订阅、不刷新。
4. **状态色单一来源**：`REVIEW_STATUS_CLASSES` 从 `components/session/preview/PreviewTabBar.tsx` 抽到 `components/session/preview/review-status.ts`，PreviewTabBar 与侧边栏共用（`frontend-rules.md`：配色映射语义化、禁第二套映射）。
5. **深链回归**：`?review=` 打开评审 Tab（`SessionView` 既有逻辑）零改动；收纳行不渲染时深链照常可用（PRD 3.5）。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| D1 收纳行位置 | 滚动区底部（列表最后一项） | `ContextPanelFooter`「已归档」上方 | **B** | PRD 3.4「底部收纳区」与「已归档」同层同款；滚动区底部会被长列表推离视野 |
| D2 组件处置 | 改造 `ReviewSection` 原地 | 新建 `ReviewCollapseGroup`、删除旧组件 | **B** | 形态/交互/数据流全变，保留旧名易误导；测试按新 testid 重建 |
| D3 展开限高 | `max-h-48`（与已归档逐字一致） | `max-h-64` | **B** | Review 展开含两组（待审查 + 已审查折叠），48 过挤；交互口径（限高滚动）一致即可 |
| D4 可见性数据源 | 独立 pendingCount 查询 | 复用 `homeOverview.sessionReviews` | **B** | 既有单次聚合 + SSE 刷新已覆盖；零新增请求（contract D3） |
| D5 已审查组计数 | 保留「已审查（N）」 | 去计数 | **B** | PRD 5.2 约束「无计数徽标」覆盖收纳交互全域 |
| D6 状态表达 | 仅颜色 | 颜色 + 中文状态词 | **B** | 无障碍（不依赖颜色单一通道）；PRD 3.2 状态色四态要求 |

## 7. 项目结构

```
apps/agent-web/src/
├── components/sidebar/
│   ├── ReviewCollapseGroup.tsx        # 新：收纳行 + 展开面板
│   ├── ContextPanelFooter.tsx         # 挂载点（Review 行在「已归档」上方）
│   ├── SessionsPanel.tsx              # 移除顶部 ReviewSection
│   └── __tests__/ReviewCollapseGroup.test.tsx   # 新（取代 ReviewSection.test.tsx）
├── components/session/preview/
│   ├── review-status.ts               # 新：状态色/状态词单一来源
│   ├── PreviewTabBar.tsx              # 改用共享来源
│   └── ReviewPanel.tsx                # 不动
├── graphql/preview.ts                 # 新增 GET_SIDEBAR_SESSION_REVIEWS
└── graphql/home.ts                    # 不动（HOME_OVERVIEW）
```

## 8. 测试策略

| 层 | 用例（编号） | 覆盖 |
|---|---|---|
| 组件单测 | T-RSEC1' 待审查存在时收纳行渲染且默认收起、无数量徽标 | 功能点 1 |
| 组件单测 | T-RSEC2' 待审查 = 0（含仅历史）整体不渲染；清零即消失、来单即出现 | 功能点 2 |
| 组件单测 | T-RSEC3' 展开懒加载（`skip: true→false` 断言）+ 两组列表 + 已审查折叠默认收起 + 状态词/状态色映射 | 功能点 1/3 |
| 组件单测 | T-RSEC4' 点击条目深链 `?review=`（待审查/已审查两态） | 功能点 4 |
| 组件单测 | T-RSEC5' 加载失败 + 「重试」内联错误态；`loading && !data` 不卸载 | 异常边界 |
| 组件单测 | T-RSEC6' SSE `session_review_*` → 聚合与面板刷新（mock 回调） | 功能点 5 |
| 组件单测 | T-RSEC7' 待审查清零复位：行消失、隐藏期间 `skip:true` 且 SSE 不刷新、再现时 `aria-expanded=false`（展开后 `skip` 才转 false）、内层「已审查」仍默认折叠 | 功能点 1/2、PRD 4.1 |
| 守卫单测 | `ui-ux-standards.test.ts` 零回归（无微字号/硬编码色） | 规范红线 |
| E2E | E2E-RV1'（改造：展开收纳行后断言条目→评审→通过）、E2E-RV3（待审查清零收纳行消失）、E2E-RV2（深链零回归，不动） | 全链路 |

## 9. 验收标准

- [ ] 会话列表顶部不再出现 Review 区块，活跃会话紧跟「最近活动」标题（PRD 功能点 1）
- [ ] 收纳行位于「已归档」上方、同款形态、默认收起、无数量徽标
- [ ] 待审查 = 0 不展示；最后一条处理/自动取消后消失；新请求自动出现（无需刷新）
- [ ] 展开含全部待审查 + 已审查折叠组（状态色/状态词四态），限高滚动
- [ ] 条目点击直达评审界面（含已审查回看）；深链与评审闭环零回归
- [ ] 桌面/移动双形态可用；`ui-ux-standards` 守卫与 E2E 全绿

## 10. 相关文档

- PRD：`docs/product/draft/20261130-review-module-optimization.md`
- 契约：`proposal-review-module-optimization-contract.md`；QA：`proposal-review-module-optimization-qa.md`
- UI/UX 规范：`docs/engineering/ui-ux-standards.md`（§2.2 字号红线、§3 色彩、§4.2 已归档分组、§6 反模式）
- 前端规范：`docs/engineering/frontend-rules.md`（轮询零卸载、溢出防御、语义化配色）
- 按需加载先例：`docs/product/draft/20261126-api-performance-optimization.md`
