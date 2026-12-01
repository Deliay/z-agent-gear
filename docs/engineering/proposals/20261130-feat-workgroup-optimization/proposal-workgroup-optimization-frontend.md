---
description: Workgroup 优化（#648）前端实现方案——侧边栏归档折叠、Worktrees 页签、成员配置只读展示与归档/删除联动弹窗的 UI 设计与交互说明（严格遵循 ui-ux-standards）
type: Permanent
---

# Workgroup 优化 - 技术提案（frontend：前端实现方案）

**功能名称**: Workgroup 优化（workgroup 优化二期，Issue #648）
**关联 PRD**: `docs/product/draft/20261130-workgroup-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-workgroup-optimization`
**领域模型影响**: 无新增领域概念（呈现层消费既有 Workgroup/WorkgroupMember/worktree 清理状态机读模型；
`WorkgroupWorktreeCleanupState` 词表展示见 §5.2，口径来源 `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`，不在此重复定义）

> 契约输入：[[proposal-workgroup-optimization-contract.md]]（GraphQL 读模型与变更已冻结）。
> UI/UX 唯一验收基准：`docs/engineering/ui-ux-standards.md`（下称「规范」）；冲突时以规范为准。

## 1. 概述

### 1.1 背景

本期前端改动**集中在 `apps/agent-web`**（工作组侧边栏与详情页）；`apps/admin-web` **零改动**
（后台无工作组管理面）。四个功能点的前端承载：

| 功能点 | 前端承载 | 页面/组件 |
|---|---|---|
| 1 编排检索 | 无直接 UI（编排者 Agent 经 MCP 查询）；Dashboard 只读回显 | — |
| 2 成员级配置 | Dashboard 成员行只读展示 harness + 模式/模型 + 「继承/覆盖」 | `WorkgroupDashboardTab` |
| 3 归档折叠 | 侧边栏工作组面板两段式（活跃 + 已归档折叠区） | `WorkgroupsPanel` |
| 4 Worktree 管理 | Worktrees 页签 + 归档/删除联动弹窗 | `WorkgroupWorktreesTab`（新）、`WorkgroupPage` |

### 1.2 目标

1. 侧边栏「已归档」折叠区与「工作流」归档体验**完全一致**（默认收起、无计数、首次展开才加载、三态反馈）。
2. Worktrees 页签全貌可见、单个/批量强制销毁、失败「待清理」可重试；危险操作二次确认 + 明确警示。
3. 归档/删除弹窗展示 Worktree 数量并默认勾选「同时强制销毁」（N=0 不显示勾选项）。
4. 严格满足规范：≥12px 字号底线、OKLCH 语义 Token、全中文文案、溢出防御、轮询零卸载、无障碍。

### 1.3 范围

- **本期**：`apps/agent-web` 侧边栏工作组面板、`WorkgroupPage`（四 tab）、Dashboard 成员行展示、
  归档/删除确认弹窗、GraphQL hooks 扩展。
- **不做**：成员配置编辑入口（创建后只读）；「取消归档」；移动端 Worktrees 表格的复杂操作降级之外的特殊适配。

## 2. 技术架构

### 2.1 系统架构图（前端数据流）

```mermaid
graph LR
    subgraph ContextPanel 二级面板
        WP[WorkgroupsPanel<br/>活跃列表 15s 轮询]
        AG["已归档折叠区<br/>首次展开才加载 GET_WORKGROUPS(archived:true)"]
    end
    subgraph MainStage 主舞台
        P[WorkgroupPage 两栏]
        DB[Dashboard 成员行<br/>agentConfig 继承/覆盖]
        MS[Messages 归档后禁用]
        GR[Graph 不变]
        WT[Worktrees 页签<br/>GET_WORKGROUP_WORKTREES 按需]
    end
    subgraph GraphQL agent-api
        Q1["workgroups(archived)"]
        Q2["workgroupWorktrees(id)"]
        M1["destroyWorkgroupWorktree(s)"]
        M2["archiveWorkgroup(id, destroyWorktrees)"]
        M3["deleteWorkgroup(id, destroyWorktrees)"]
    end
    WP --> Q1
    AG --> Q1
    P --> Q1
    WT --> Q2
    WT --> M1
    P --> M2
    P --> M3
    DB --> P
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 框架 | React 19 + TypeScript strict + Vite | frontend-rules 口径 |
| 样式 | Tailwind CSS v4（OKLCH 语义 Token） | 规范 §3；禁止硬编码色值 |
| 数据 | Apollo Client（`useQuery` / `useMutation` / `useLazyQuery`） | 轮询零卸载（规范 §5.2） |
| 组件 | 既有 `ui/*` 原子组件（Button/Badge/Dialog/ConfirmDialog/Sheet/Table 等） | 不新造第二套组件 |
| 测试 | Vitest + React Testing Library + Playwright | 组件守卫 + E2E |

### 2.3 模块划分

| 模块 | 文件 | 改动 |
|---|---|---|
| GraphQL hooks | `src/graphql/workgroup.ts` | `GET_WORKGROUPS` 增 `archived` 变量、新增 `GET_WORKGROUP_WORKTREES` / `DESTROY_WORKGROUP_WORKTREE(S)`、`ARCHIVE_WORKGROUP` / `DELETE_WORKGROUP` 增 `destroyWorktrees` 变量 |
| 侧边栏 | `src/components/sidebar/WorkgroupsPanel.tsx` | 两段式：活跃列表 + 底部「已归档」折叠区（对齐 `WorkflowsPanel` 内 `ArchivedWorkflowGroup` 先例） |
| 详情页 | `src/pages/WorkgroupPage.tsx` | tab 顺序 Dashboard / Messages / Graph / **Worktrees**；归档/删除弹窗扩参 |
| Dashboard | `src/components/workgroup/WorkgroupDashboardTab.tsx` | 成员行 harness + 模式/模型只读 + 「继承」徽标 |
| Worktrees | `src/components/workgroup/WorkgroupWorktreesTab.tsx`（新增） | 表格 + 批量/单个销毁 + 清理状态徽标 + 重试 + 空态 |
| 弹窗 | `src/components/workgroup/WorkgroupArchiveDialog.tsx`（新增或并入 ConfirmDialog 扩展） | 归档/删除联动确认（数量 + 默认勾选 + 警示） |
| 状态词表 | `src/lib/status-matrix.ts` | `WORKGROUP_WORKTREE_CLEANUP_MATRIX` 新增（单一来源） |

## 3. UI 设计与交互说明（严格遵循 `docs/engineering/ui-ux-standards.md`）

### 3.1 侧边栏 · 工作组面板（功能点 3）

**布局**（对齐规范 §4.2「已归档」分组与 #584/PR #585 口径）：

```
┌ Context Panel（280px，可拖拽 220–440px）────────────┐
│ [+ 新建工作组]（既有）                                │
│ ┌ 活跃工作组列表（保持现有 15s 刷新节奏）───────────┐ │
│ │ ● 调研协作组            [2]                       │ │
│ │   控制器A · 3 分钟前                              │ │
│ │ ● 文档组                                          │ │
│ └──────────────────────────────────────────────────┘ │
│ > 已归档                          ← 常驻折叠行（无计数）│
│   └（首次点击展开才发起加载）                          │
│      加载中… / 加载失败 [重试] / 暂无归档 / 归档列表    │
└──────────────────────────────────────────────────────┘
```

**交互细则**：

1. **默认收起、无计数**：折叠行展示 `> 已归档`（ChevronRight + 「已归档」`text-xs text-muted-foreground`），
   **严禁任何括号计数**（规范 §6 反模式）；应用启动与 15s 轮询**不请求**归档数据。
2. **首次展开才加载**：`useQuery(GET_WORKGROUPS, { variables: { archived: true }, skip: !archivedOpen })`；
   展开后收起再展开**不重复请求**（Apollo 缓存 + 显式 refetch 仅在操作后）；展开/收起**不丢失当前选中**的工作组
   （选中态来自路由，折叠区不参与选中管理）。
3. **三态反馈**（规范 §5.2 就地呈现，不闪烁、不卸载列表）：
   - 加载中：折叠区内 1 行骨架/「加载中…」（`text-xs`，不使用全屏 Spinner）；
   - 加载失败：内联「加载失败」+「重试」按钮（局部错误隔离，不阻塞活跃列表）；
   - 空态：「暂无归档」。
4. **归档条目形态**：复用活跃条目两行卡片结构（规范 §4.2 列表卡片：第一行状态圆点 + 标题 + 徽标，
   第二行控制器/工作区 + 相对时间），**置灰**（`opacity-60` + `text-muted-foreground`）且**不显示未读徽标**；
   点击进入 `/workgroups/:id`（只读回看）。
5. **归档即时迁移**：详情页归档成功 → toast「工作组已归档」→ `refetchQueries` 同时刷新活跃与已归档
   （若折叠区已展开）；活跃列表条目消失。
6. **响应式**：移动端（<768px）行为一致（折叠区在底部，无数量）；触控目标 ≥40px（规范 §5.1）。

### 3.2 工作组详情页 · tab 结构（功能点 4）

**tab 顺序**：`成员概览（Dashboard） / 群消息（Messages） / 协作拓扑（Graph） / Worktrees`
（PRD 3.4 口径；移动端隐藏 Graph 的既有行为不变，**Worktrees 移动端保留**，表格降级为卡片列表）。

**两栏结构不变**：左栏 `SessionView`（成员会话；归档后经 `readOnlyReason` 只读），右栏头部 + 四 tab。

### 3.3 Worktrees 页签（核心新增）

**表格列**（规范 §2.1：数字/时间戳加 `tabular-nums`；路径用 `--font-mono`）：

| 列 | 内容 | 样式 |
|---|---|---|
| 成员 | `memberSlug` + 角色主题（两行内，`truncate` + `min-w-0`） | `text-sm` 主行 |
| Harness | `acpServerType` 展示名 | 徽标（`text-xs`） |
| 成员状态 | `memberState` 词表（既有 `WORKGROUP_*_MATRIX`） | 状态徽标 |
| 会话状态 | `sessionStatus`（无会话 → 「—」） | 状态徽标 |
| 分支 | `worktreeBranch` | `font-mono text-xs truncate` |
| 路径 | `worktreePath` | `font-mono text-xs truncate`（title 展示全路径 Popover） |
| 清理状态 | `cleanupState` 四态（§5.2 词表） | 状态徽标 |
| 操作 | 「销毁」/「重试」 | 行内按钮 |

**交互细则**：

1. **头部操作**：「全部强制销毁」（destructive 按钮，`text-sm`）→ 二次确认弹窗：
   「将强制销毁 N 个 worktree，**未提交的改动将丢失且不可恢复**，是否继续？」（数量 + 警示 + destructive 确认键）。
2. **行内销毁**：单行「销毁」→ 同款确认（单数文案「该 worktree 的未提交改动将丢失且不可恢复」）；
   「重试」仅在 `cleanupState=FAILED`（「待清理」）展示。
3. **失败呈现**：`FAILED` 行徽标「待清理」（`--warning`，规范 §3.2）+ 行内副行展示 `cleanupError`
   （`text-xs text-destructive`，`break-all` 防溢出）；「重试」点击后该行进入「清理中」（`PENDING`，禁用按钮）。
4. **状态反馈**：操作后 refetch `GET_WORKGROUP_WORKTREES`（轮询零卸载：`loading && !data` 判定）；
   批量销毁结果 toast「已清理 X 个，失败 Y 个」（`tabular-nums`）。
5. **空态**：无行时居中「暂无 worktree」（`text-sm text-muted-foreground`，无插画无 Emoji）。
6. **归档后**：页签保留可继续清理；顶部提示条「工作组已归档，仅支持查看与清理 worktree」（`--info` 浅底提示条）。
7. **溢出防御**（规范 §5.3）：表格容器 `grid-cols-1` 基准轨 + `min-w-0`；窄视口列裁剪（分支/路径列优先隐藏，
   详情进 Popover）；E2E 断言 `scrollWidth - clientWidth ≤ 1`。

### 3.4 Dashboard 成员行 · 配置只读展示（功能点 2）

- 成员行第二行追加配置胶囊（`text-xs`）：`harness 展示名 · 模式名 · 模型名`；
  - `agentConfig == null` → 徽标「继承」（`--muted` 次级徽标）+ 展示**工作组组默认**；
  - 有快照 → 徽标「覆盖」（`--primary` 浅底）+ 展示快照值；`modeId/modelId == ''` 显示「默认」
    （即该 harness 默认模式/模型）。
- **只读**：无任何编辑入口（PRD 约束「不提供创建后的修改入口」）。
- 溢出：配置胶囊 `truncate` + `min-w-0`，完整值进 `title`/Popover。

### 3.5 归档 / 删除确认弹窗（功能点 4 联动）

- 打开时先取 `workgroupWorktrees` 数量（`N = 行数`；查询失败按 `N=0` 降级但警示文案仍展示）。
- `N > 0`：展示勾选项「同时强制销毁 N 个 worktree（未提交改动将丢失）」——**默认勾选**；
  确认主文案强调「不可恢复」；destructive 确认键。
- `N = 0`：不显示勾选项，直接展示既有归档/删除确认文案。
- 提交值：`archiveWorkgroup(id, destroyWorktrees: checked)` / `deleteWorkgroup(id, destroyWorktrees: checked)`
  （**显式传值**，不依赖服务端缺省；取消勾选 = 保留「未清理」，可后续在 Worktrees 页签清理）。
- 弹窗组件复用 `ConfirmDialog` 扩展（checkbox 槽位），保持规范 §5.1 圆角/间距（`rounded-lg`、`p-4`）。

### 3.6 Messages 页签（功能点 3 只读）

- 归档组：发送表单整块禁用（输入框 `disabled` + 提交按钮禁用 + 提示「工作组已归档，无法发送消息」）；
  历史消息只读回看不变。活跃组行为零变化。

### 3.7 全局规范自查清单（规范逐条对照）

| 规范条目 | 本方案落点 |
|---|---|
| §2.2 零微字号（≥12px） | 新增组件全部 `text-sm`/`text-xs`；`T-UIUX-FONT2` 守卫继续覆盖 |
| §2.1 `tabular-nums` | 数量（N 个 worktree）、时间戳、统计（X 成功 Y 失败） |
| §3.2 语义状态 Token | 清理状态四态映射 `--muted/--primary/--success/--warning`（§5.2 词表，`lib/status-matrix.ts` 单一来源） |
| §4.2 已归档分组 | 无计数、懒加载、三态（§3.1） |
| §5.2 轮询零卸载 | `loading && !data` + `notifyOnNetworkStatusChange: false`；表单不被轮询卸载 |
| §5.3 溢出防御 | `min-w-0`/`truncate`/`break-all` 三件套 + E2E 溢出断言 |
| §6 反模式 | 无 Emoji 图标（用 lucide 图标）、无中英混杂按钮（「销毁」「重试」「已归档」）、暗色无 `bg-white` 残留、无 Card-in-Card |

### 3.8 无障碍与键盘

- tablist 既有 `role="tab"` / `aria-selected` 模式延伸到 Worktrees tab；折叠区按钮 `aria-expanded`。
- 危险操作按钮可聚焦、弹窗 Esc 关闭、确认键 Enter；破坏性操作均有 `aria-label`（「强制销毁全部 worktree」等）。
- 状态徽标不单靠颜色传达（附文字：未清理/清理中/待清理/已清理）。

## 4. 数据获取与状态

| 数据 | 查询 | 刷新策略 |
|---|---|---|
| 活跃工作组列表 | `GET_WORKGROUPS`（`archived` 省略/`false`） | 既有 15s 轮询 |
| 已归档列表 | `GET_WORKGROUPS(archived: true)` | 首次展开才请求；操作后 refetch |
| 详情 | `GET_WORKGROUP`（含 `members.agentConfig`） | 既有 5s 轮询（`notifyOnNetworkStatusChange: false`） |
| Worktrees | `GET_WORKGROUP_WORKTREES(id)` | 进入页签首次加载 + 操作后 refetch（不常驻轮询；「清理中」行存在时 5s 轮询收敛终态） |
| 销毁 | `DESTROY_WORKGROUP_WORKTREE` / `DESTROY_WORKGROUP_WORKTREES` | 成功/失败均 refetch 列表 |
| 归档/删除 | `ARCHIVE_WORKGROUP` / `DELETE_WORKGROUP`（`destroyWorktrees`） | 成功后 refetch 两段列表 + 导航 |

**输入防丢**（frontend-rules）：本页无长驻表单；弹窗勾选态为组件内 state，不受轮询影响。

## 5. 词表与映射（单一来源）

### 5.1 成员状态 / 会话状态

复用既有 `lib/status-matrix.ts` 的 `WORKGROUP_*_MATRIX` 与会话状态词表，禁止第二套映射。

### 5.2 Worktree 清理状态词表（新增 `WORKGROUP_WORKTREE_CLEANUP_MATRIX`）

| 状态值 | 中文词 | 语义色（规范 §3.2） | 说明 |
|---|---|---|---|
| `NONE` | 未清理 | `muted` | 无 worktree 或未发起清理 |
| `PENDING` | 清理中 | `primary`（进行中） | 已发起销毁 |
| `FAILED` | 待清理 | `warning` | 失败可重试（行内展示原因） |
| `REMOVED` | 已清理 | `success` | 终态（幂等跳过） |

## 6. 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D-F1 归档折叠实现 | 新写折叠组件 | 对齐 `ArchivedWorkflowGroup` 先例结构 | **B** | 体验一致性（PRD「与工作流一致」）；复用三态/懒加载口径 |
| D-F2 Worktrees 数据 | 并入 `GET_WORKGROUP` | 独立查询按需拉 | **B** | 页签非首屏；避免 5s 轮询携带重查询（规范 §1.4 首屏透明） |
| D-F3 弹窗勾选值 | 依赖服务端缺省 | 显式传 `destroyWorktrees` | **显式** | 契约缺省（archive=false/delete=true）与 UI 默认勾选解耦，行为可预测 |
| D-F4 清理中行刷新 | 全表 5s 常驻轮询 | 仅存在 PENDING 行时轮询 | **B** | 减少无谓请求；终态即停 |
| D-F5 移动端 Worktrees | 隐藏（同 Graph） | 保留（表格降级卡片） | **B** | PRD「桌面与移动端行为一致」；清理是收尾刚需 |
| D-F6 错误文案 | 前端意译 | 服务端白名单逐字透传 | **透传** | 与既有 `wrap()` 口径一致，避免双语文案漂移 |

## 7. 项目结构

```
apps/agent-web/src/
├── graphql/workgroup.ts                    # 查询/变更扩展
├── lib/status-matrix.ts                    # +WORKGROUP_WORKTREE_CLEANUP_MATRIX
├── pages/WorkgroupPage.tsx                 # 四 tab + 弹窗扩参
├── components/sidebar/WorkgroupsPanel.tsx  # 两段式 + 已归档折叠区
└── components/workgroup/
    ├── WorkgroupDashboardTab.tsx           # 成员配置只读展示
    ├── WorkgroupWorktreesTab.tsx           # 新增：Worktrees 表格与操作
    ├── WorkgroupArchiveDialog.tsx          # 新增（或 ConfirmDialog 扩展）：归档/删除联动
    └── __tests__/…                         # 组件测试
```

## 8. 测试策略

| 类型 | 文件 | 用例前缀 | 覆盖 |
|---|---|---|---|
| 组件单测 | `components/sidebar/__tests__/WorkgroupsPanel.test.tsx` | T-WGAR-WEB1~3 | 折叠默认收起无计数、首次展开才请求（skip 断言）、三态反馈与不丢选中 |
| 组件单测 | `components/workgroup/__tests__/WorkgroupWorktreesTab.test.tsx` | T-WGWT-WEB1~5 | 表格装配、批量/单个确认文案与默认勾选、FAILED 重试、空态、归档提示条 |
| 组件单测 | `components/workgroup/__tests__/WorkgroupTabs.test.tsx`（扩展） | T-WGC-WEB1~2 | Dashboard「继承/覆盖」徽标与「默认」展示、归档后发送禁用 |
| 守卫 | `ui-ux-standards.test.ts` / `ui-color-consistency.test.ts` | 既有守卫扩展 | 字号/色值/焦点守卫零回归 |
| E2E | `tests/e2e/src/workgroup.spec.ts`（扩展） | E2E-WGAR1~3 / E2E-WGWT1~4 | 归档折叠全流程、Worktrees 销毁/重试/越界提示、归档弹窗联动（详见 qa 方案） |

## 9. 验收标准

- [ ] 归档后移入「已归档」折叠区：默认收起、无计数、首次展开才加载、展开/收起不丢选中。
- [ ] 已归档详情页只读回看：消息发送禁用；Worktrees 页签可继续清理。
- [ ] Worktrees 表格列齐全（成员/harness/成员状态/会话状态/分支/路径/清理状态/操作），含已销毁成员。
- [ ] 批量/单个销毁二次确认含「未提交改动将丢失」警示；默认勾选联动（N=0 无勾选项）。
- [ ] 「待清理」徽标 + 原因 + 重试可用；批量结果统计正确。
- [ ] 规范自查清单（§3.7）全部通过；守卫测试绿；无横向溢出（E2E 断言）。
- [ ] 既有工作组 UI 零回归（E2E-WG* / E2E-WGO* 全绿）。

## 10. 相关文档

- [契约] [[proposal-workgroup-optimization-contract.md]]
- [UI/UX 规范] `docs/engineering/ui-ux-standards.md`、`docs/engineering/design/20261130-design-system-spec.md`
- [PRD] `docs/product/draft/20261130-workgroup-optimization.md`
- [规范] `docs/engineering/frontend-rules.md`、`apps/agent-web/AGENTS.md`
- [同目录方案] proposal-workgroup-optimization-{contract,backend,infra,qa}.md
