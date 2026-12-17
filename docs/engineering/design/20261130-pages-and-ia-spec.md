---
description: ZeroAsh's Agent Gear (apps/agent-web) v2 信息架构、三层主工作区外壳与全部 12 个页面及全局弹层/抽屉的零功能遗漏交互规范
type: Permanent
---

# Agent Web v2 — 信息架构、主工作区外壳与全页面规范（Pages & IA Spec）

**适用范围**：`apps/agent-web` 桌面端（`≥ 768px`，零功能遗漏）  
**版本**：v2.0（Atelier Console）  
**创建日期**：2026-11-30  
**关联文档**：
- [[20261130-design-system-spec]] — 设计语言、色彩 Token、Markdown 与组件规范
- [[20261130-mobile-minimal-core-spec]] — 移动端极简核心规范（`< 768px`）
- [Phase B 实现蓝图](../../proposals/20261130-refactor-agent-web-redesign-v2.md)

---

## 1. 信息架构全景（Information Architecture）

保留全部既有路由与业务能力（**桌面端零功能遗漏**），同时修复旧版痛点（如 `HomePage` 死链 `/workflows`、`SettingsPage` 13 分区长滚动墙、`ActivityRail` 40px 拥挤图文块、移动端三重导航冲突）。

```mermaid
flowchart TD
    Auth["认证入口<br/>/login · /login/callback · /login/identity-choice"] --> Shell["MainLayout 三层工作区外壳<br/>56px ActivityRail + ContextPanel + MainStage"]

    Shell --> Home["概览首页 /"]
    Shell --> Sessions["会话工作区 /sessions · /sessions/:id<br/>对话流 + 分屏 Preview/Review"]
    Shell --> Workflows["工作流实例 /workflows/:id<br/>DAG 画布 / 列表 + 节点与资源抽屉"]
    Shell --> Workgroups["多 Agent 工作组 /workgroups/:id<br/>会话 + 概览/消息/拓扑图"]
    Shell --> KB["知识库 /knowledge-bases/:kbId/*<br/>平台知识库编辑 + 仓库只读视图"]
    Shell --> Infra["主机与网关 (HostsPanel)<br/>本地控制器 / 云容器 / 工作目录 / Worktree / 端口网关"]
    Shell --> Billing["费用中心 /billing<br/>余额 · 账单 · 调用明细 · API Keys"]
    Shell --> Settings["设置工作室 /settings<br/>7 类主从视图 + ?controllerId= 控制器配置"]
    Shell --> Team["团队管理<br/>/workspaces · /tenants/:tenantId/members"]

    Shell -.全局弹层.-> Global["⌘K 快速新建 · TodoListPanel · HarnessLoginDialog · Permission/Elicitation Dialog"]
```

---

## 2. 认证流程页面（Auth Flows）

### 2.1 登录页（`/login` — `LoginPage`）

- **桌面端分栏工作室布局（`lg:grid-cols-12`）**：
  - **左侧品牌画布（7 列）**：柔和的表面纹理背景 + `AgentGearLogo` 几何徽标 + 版本胶囊 + `MESH READY` 状态胶囊 + 产品名称「ZeroAsh's Agent Gear」+ 一句话定位与 3 条精炼能力锚点（多端 Agent 会话、工作流 DAG 编排、云容器与本地控制器协同）；中段展示品牌化「节点实时拓扑（ACTIVE TOPOLOGY）」装饰控制台卡（三节点 + DAG 调度状态），底部展示版本号/主题快捷切换。
  - **右侧登录卡片（5 列）**：居中 `max-w-md` 浮起卡片（`Surface-3`，`rounded-xl border p-8`）：
    - 标题「欢迎回来」与副标题。
    - 用户名 + 密码表单（`LOGIN_MUTATION`），校验错误以语义化 `destructive-text` 内联横幅呈现。
    - 若 `AUTH_PROVIDERS_QUERY` 返回外部 OIDC / GitHub OAuth 提供商，在分割线「或使用第三方账号登录」下方渲染统一的 `outline` 按钮组；映射 `?error=` 参数为可读中文错误提示。
    - **无公开注册入口**（严格保持业务口径）。
- **移动端**：隐藏左侧品牌画布，顶部展示紧凑 `AgentGearLogo` + 居中登录卡片。

### 2.2 OAuth 回调页（`/login/callback` — `LoginCallbackPage`）

- 居中极简状态卡片：加载中展示骨架/微动效与中文文案「正在验证登录凭证…」，调用 `EXCHANGE_LOGIN_TICKET` 后立即从 URL 剥离 `?ticket=`。
- 凭证过期或失败时展示 `AlertTriangle` 语义错误卡与「返回登录页」主按钮。

### 2.3 外部身份选择页（`/login/identity-choice` — `IdentityChoicePage`）

- 首次外部 OAuth 登录（`?pending=`）展示来源提供商图标与外部用户名（`GET_PENDING_EXTERNAL_LOGIN_INFO`）。
- 以清晰双路径分段卡呈现：
  1. **绑定已有账号**：内联用户名 + 密码表单，验证后完成绑定。
  2. **创建全新账号**：一键开通新用户身份并进入工作台。

---

## 3. 主工作区三层外壳与全局弹层（`MainLayout`）

保留 `#584` 性能不变量：`HOME_OVERVIEW` 单次聚合查询 15s 轮询、`useUserEventStream` SSE、云容器 `STARTING → RUNNING` 自动跳转 `defaultSessionId`、`WorkspaceContextSyncBridge`。

### 3.1 Tier 1：`ActivityRail`（56px 固定宽，`Surface-0 --rail`）

- **彻底告别 40px 拥挤图文块**：升级为 **56px 纯图标精密轨**，所有按钮 `h-10 w-10 rounded-lg`，配延迟 `200ms` 的 `Tooltip`（显示中文名称 + 快捷键）。
- **激活指示器**：单一派生激活态 `resolvedActiveRailKey`，任意时刻至多一个激活项，左侧渲染 `3px × 20px` `bg-primary rounded-r-full` 信号条 + `bg-accent text-foreground` 底色。
- **分区排列**：
  - **顶部**：`AgentGearLogo`（点击返回首页 `/`）。
  - **主领域区**：概览（`LayoutDashboard`）、会话（`MessageSquare`，存在未读待办或待审 Review 时右上角显示 `bg-warning` 脉冲圆点）、工作流（`GitBranch`）、工作组（`Users`）、知识库（`BookOpen`）、主机与网关（`Server`）。
  - **底部工具区**：在线主机数紧凑胶囊（`tabular-nums`，`bg-success/12 text-success-text`）、折叠侧栏（`PanelLeftClose`/`PanelLeftOpen`，`⌘B`）、费用中心（`CreditCard`）、设置中心（`Settings`）。

### 3.2 Tier 2：`ContextPanel`（默认 `280px`，`220px–440px` 可拖拽，`⌘B` 折叠，`Surface-1 --sidebar`）

- **顶部区（`ContextPanelHeader`）**：
  - 紧凑型 `WorkspaceSwitcher`（改用 `@base-ui/react` Select 替代原生 `<select>`，支持个人/团队工作区分组及管理员直达 `/workspaces`、`/tenants/:id/members`）。
  - 领域标题栏：领域名称 + 活跃数（`tabular-nums`）+ 领域主新建按钮（会话「+ 新建」、工作流「+ 实例化」、工作组「+ 新建」、知识库「+ 新建知识库」、主机「+ 新建云容器」）。
  - 搜索/筛选框（会话与工作流域）：内置本地实时筛选 + 右侧 `⌘K` 快捷键提示胶囊。
- **领域专属面板（一次仅渲染当前激活领域）**：
  1. **`SessionsPanel`**：置顶 `ReviewSection`（待审/已审）→ 活跃会话 2 行卡片（行 1：状态圆点 + 标题 + 待介入徽标；行 2：工作目录/控制器 + 相对时间）→ 底部常驻折叠 `ArchivedSessionGroup`（**严禁显示归档计数**，点击展开后按需懒加载 `GET_ARCHIVED_SESSIONS`）。
  2. **`WorkflowsPanel`**：活跃工作流实例 2 行卡片（状态圆点 + 名称 + 进度 `X/Y`；离线主机实例带「迁移继续」提示）→ 底部常驻折叠已归档分组（**严禁显示计数**，懒加载）。
  3. **`WorkgroupsPanel`**：工作组列表卡片（成员数 + 状态）+ `CreateWorkgroupDialog`。
  4. **`KnowledgeBasesPanel`**：平台知识库树（新建/设置/新建文档）+ 折叠式「仓库内建知识库」只读树（`RepoKnowledgeBaseSection`）。
  5. **`HostsPanel`**：主机树（`本地控制器 / 云容器 → 工作目录 → Worktree 分组 → 会话`，保留 `+` 新建会话、设置齿轮、GitHub 初始化、删除 Worktree 确认弹窗）+ 底部「端口转发网关」分区（`GatewayItem` + `GatewayDialog`）。
- **底部区（`ContextPanelFooter`）**：
  - 桌面端精简为单行：用户名胶囊 + `TodoListPanel`（铃铛未读角标 + Popover + `immediate` 优先级待办互斥自动弹窗 + 一键已读）+ `ThemeToggle`（浅色 / 深色 / 跟随系统三态切换）。

### 3.3 全局弹层（Global Overlays）

- **`QuickCreatePanel`（`⌘K` / `Ctrl+K`）**：居中命令面板，支持键盘上下选择「快速新建会话」「实例化工作流（含在线控制器选择器）」以及快速跳转至活跃会话、工作流、设置分类与费用中心。
- **`HarnessLoginDialog`**：全局单例设备码登录弹窗（SSE 或 Todo 触发），含等宽设备码复制块、外链跳转按钮与 `tabular-nums` 倒计时。
- **`PermissionDialog` & `ElicitationDialog`**：全局高优先级人机介入弹窗（当用户不在对应会话页时弹出），与会话内联 `InteractionCard` 共享互斥锁，避免重复弹窗。

---

## 4. 核心业务页面规范（Core Pages）

### 4.1 概览首页（`/` — `HomePage`）

- **布局**：`max-w-6xl mx-auto px-6 py-8 space-y-6`。
- **顶栏**：问候语 + 当前工作区胶囊 + 快捷新建按钮组（「新建会话」「实例化工作流」）。
- **3 列 KPI 卡片**（`grid-cols-1 md:grid-cols-3 gap-4`）：在线控制器、活跃会话数、控制器总数——全部使用 `tabular-nums` 大字号指标 + 语义状态图标。
- **双列主内容区**：
  - **工作流动态卡**：展示最近 4 条工作流实例及状态/进度；**修复旧版死链**：Phase B 在 `App.tsx` 正式注册 `/workflows` 列表空态路由（桌面端激活 `ActivityRail` 的 `workflows` 域并展开 `ContextPanel`、主舞台展示工作流空态/引导；移动端作为底部 Tab 3 列表视图），确保首页「查看全部」跳转完全有效。
  - **待办与待审协作卡**：汇总待处理 `Review` 与未读 `Todo`（琥珀色高亮计数），点击直达对应会话或弹出处理。
- **最近会话列表**：最近 5 条活跃会话 2 行卡片，空态展示规范 `EmptyState` +「新建第一个会话」CTA。

### 4.2 对话会话舞台（`/sessions` & `/sessions/:id` — `SessionPage` / `SessionView`）

`/sessions` 空状态展示统一 `EmptyState` 与「新建会话」主按钮（打开 `NewSessionDialog`）。`/sessions/:id` 为全站最高频核心舞台：

- **统一单行顶栏（`SessionHeader`，`h-12 border-b bg-card/70 backdrop-blur-xs px-4`）**：
  - **左侧**：标题（实时响应 `title:changed` SSE，支持截断悬停查看）+ `StatusBadge`（`connecting`/`creating`/`idling`/`running`/`disconnected`/`ended`）+ 已归档徽标 + ACP 认证状态徽标（`未登录` 琥珀，悬停/点按/聚焦弹出认证提示浮层；`已认证` 绿为纯展示）+ Git Worktree 分支胶囊 + **`EnvCapsulePopover`**（收敛控制器名、Harness 类型、完整 `cwd`、`worktreePath` 与创建时间，终结杂乱平铺）。
  - **右侧**：分屏分段切换器（`纯对话` / `左右分屏 ≥1024px` / `上下分屏`）+ 实时文件跟踪开关（`useLiveFileTracking`）+ Agent 能力面板按钮（`AgentCapabilityPanel`）+ 更多操作 `DropdownMenu`（导出 Markdown、归档/取消归档（工作流节点会话隐藏）、ACP 登出、关闭/继续会话（断连恢复走 `ResumeConfirmDialog` + 工作流自动继续提示）、删除会话）。
- **会话状态与提醒横幅区**（按优先级紧凑堆叠）：
  - 协议版本不匹配告警条（`protocolMismatch`）
  - 只读原因横幅（`WORKSPACE_MISSING` / `CONTROLLER_MISSING` / `CLOUD_HOST_DESTROYED` / `WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_ARCHIVED`）
  - `SessionAuthCard`（内联 ACP 认证表单）
  - `PendingElicitationBanner`（吸顶待问询提示条）
  - `HarnessLoginNudge`（引导至 `/settings?category=account&section=harness-login`）
- **编辑级消息流（`MessageList` + `MessageItem`）**：
  - 单栏模式居中 `max-w-3xl mx-auto px-6 py-6`；分屏模式自适应左栏。
  - **用户消息**：右对齐紧凑圆角气泡（`bg-muted/80 border border-border/70 text-foreground rounded-2xl rounded-tr-sm px-4 py-2.5`），**修复旧版时间戳对比度 Bug**：时间戳与操作栏统一使用 `text-muted-foreground text-xs`。
  - **Agent 消息**：无外框编辑级文章流（左侧微标头像 + 完整 Markdown 排版 + `ContentBlockRenderer` 多模态块：文本、灯箱图片、音频、资源链接、Diff、终端）+ 悬停显示 `MessageActions`（复制 Markdown / 复制纯文本）。
  - **全量中文化**：彻底替换 `MessageList` 英文残留（「正在加载消息…」「消息加载失败，请检查网络连接」「暂无消息，开始一段对话吧」「加载更早的消息」「已加载全部历史」）。
  - **ACP 时间线卡片**：按设计系统 §7.5 渲染全部 12 类卡片（`ThoughtBlock`、`ToolCallCard`、`ReadCard`、`FetchCard`、`SubAgentCard`、`PlanCard` + 吸顶 `PlanFloatingCard`、琥珀色高辨识 `InteractionCard`、`AvailableCommandsCard`、`UsageCard`、`ConfigOptionCard`、`CurrentModeCard`），支持 `#interaction-<id>` 锚点定位、向上游标分页（25 条/页）与智能吸底 `ScrollToBottomButton`。
- **浮动输入岛（`InputBox`）**：
  - 底部悬浮卡片（`max-w-3xl mx-auto rounded-xl border border-border bg-card shadow-sm focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-ring/20`），草稿按会话持久化于 `localStorage`（含附件 ≤ 2MB）。
  - 顶部区域：Prompt Parts 芯片（来自 PreviewPane 的「批注」引用芯片 + 粘贴/上传图片缩略图 ≤5MB/张、≤10MB 总量，支持单项移除）+ 可折叠 `ConfigOptionsPanel`（动态 ACP 配置项）。
  - 输入区：自增高多行输入 + 模糊匹配 `/` 斜杠命令弹窗（`CommandSuggest`，`↑/↓/Enter/Tab/Esc`）。
  - 底部工具条：左为 `ModeSwitcher`、`ModelSwitcher`（含来源/分组/供应商徽标）、图片上传按钮（受 `prompt.image` 能力门控）；右为明确中文主按钮「发送 `⌘↵`」或运行态「停止生成」。
- **右侧分屏预览与评审面板（`PreviewPane`）**：
  - `PreviewTabBar`（文件 Tab + Review Tab，实时状态色）。
  - `CodePreview`（懒加载 Monaco + Diff 模式 + 行焦点高亮 + 行内批注回传至 Composer）、`MarkdownPreview`（`sourcepos` 批注高亮 + `AnnotationPopup`/`AnnotationList`）、`HtmlPreview`（沙箱 iframe + DOM 元素拾取器）、`ReviewPanel`（多文件代码评审 + 通过/要求修改 + 批注回传）。

### 4.3 工作流工作室与实例详情（`/workflows/:id` — `WorkflowInstancePage`）

- **`WorkflowTopBar`（`h-12 border-b bg-card/70 px-4`）**：名称 + 重命名按钮 + 状态与节点完成进度胶囊（`4/6`，`tabular-nums`）+ `EnvCapsulePopover` + 关联 PR 芯片 + 待人工审批琥珀胶囊（有人类节点待办/会话待处理交互时显示）+ 分段视图切换器（`画布` / `列表`，**默认画布**，持久化 `localStorage`）+「实例资源」抽屉按钮（画布模式随时呼出）+ 更多操作菜单（归档 / 删除）。
- **`WorkflowAlertBanners`**：离线控制器/云容器保护横幅（含「迁移至在线环境继续」→ `ContinueWorkflowDialog`）+ 阻断/失败节点告警条（`AlertTriangle` 图标，点击直达对应节点抽屉或会话）。
- **画布视图（`WorkflowGraphView`）**：`@xyflow/react` + `@dagrejs/dagre` 纵向 DAG；`WorkflowNodeCard` 采用 `Surface-3` 卡片 + 左侧 `4px` 语义状态竖条 + 返工次数徽标 + 模型/Harness 标签 + 待人工介入琥珀 `!` 脉冲标 + 选中态 `ring-2 ring-primary/60`；Controls 与 MiniMap 完整适配亮/暗 Token。
- **列表视图（`WorkflowNodeTree` + 右侧 `BlackboardPanel` & `WorkflowContextPanel`）**：卡片化层级节点树 + 结构化黑板产物/垃圾桶/PR 链接/追加提示词面板。
- **抽屉与侧面板**：
  - `WorkflowInspectorDrawer`（`Sheet`）：画布模式下的黑板、垃圾桶、关联 PR 与追加提示词。
  - `NodeDetailDrawer`（`Sheet`）：信息按行动优先级排序——**① 状态与操作栏 → ② 人类节点审批操作（`HumanNodeActions` 前置）→ ③ 关联 PR（前置）→ ④ 元信息与错误条 → ⑤ 节点产物与重启/手动置失败操作**（`EditInstanceNodeDialog`、`useFailNodeAction`）。
  - `SessionSidePanel`（标准 `Sheet`）：展示节点名/状态顶栏 + 全屏跳转入口 + 内嵌 `SessionView`。

### 4.4 多 Agent 工作组（`/workgroups/:id` — `WorkgroupPage`）

- 桌面端双栏分屏：左侧为主 `SessionView`（默认加载 `orchestrator`，点击成员卡切换至对应成员会话）；右侧顶栏展示工作组名、状态徽标、成员数、创建时间与归档/删除确认弹窗，下方为 **全中文化** 3 个分段 Tab：
  - **成员概览**（原 `Dashboard`）：成员状态卡片网格（角色、状态圆点、未读消息、一键切换会话）。
  - **群消息**（原 `Messages`）：按时间轴展示成员间群聊消息 + 底部人类 `@` 回复输入条。
  - **协作拓扑**（原 `Graph`）：`@xyflow/react` + `@dagrejs/dagre` 成员通信拓扑图，复用工作流画布双主题 Token。

### 4.5 知识库（`/knowledge-bases/:kbId/*` — `KnowledgeBasePage`）

- 顶部面包屑路径栏 + 来源徽标（平台知识库 / 仓库内建只读）+ 操作区（平台库按权限展示「编辑」「历史版本」「删除」；仓库内建库展示温和的 `info` 只读提示条）。
- 阅读态复用设计系统 §7.1 编辑级 `MarkdownContent`，正文居中 `max-w-3xl` 舒适阅读。
- 编辑态（`?edit=1`）：`KnowledgeBaseEditor`（Markdown 编辑 + Front-matter 元数据 + `TagBadgeInput`），右侧 `KnowledgeBaseHistoryDrawer` 展示版本历史。

### 4.6 费用中心（`/billing` — `BillingPage`）

- `max-w-6xl mx-auto px-6 py-8 space-y-6`，所有金额与 Token 列强制 `tabular-nums`，原生 `<select>` 全面升级为设计系统 `Select`：
  - 账户概览条（可用余额、现金、冻结金额、状态徽标、欠费醒目告警条）。
  - 分段 Tab 或清晰卡片分区：**账单明细**（日期/类型/分类筛选 + 分页 + 右侧 `Sheet` 收据抽屉）、**模型调用记录**（输入/缓存/输出 Token、费用、状态 + 分页）、**用量趋势图**（`按小时` / `按天` 柱状图，绑定 `--chart-1..5`）、**个人 API Keys**（新建一次性密钥弹窗、列表与吊销确认）。

### 4.7 团队工作区与成员管理（`/workspaces` & `/tenants/:tenantId/members`）

- 仅团队租户管理员可见，顶部清晰租户面包屑：
  - **`WorkspacePage`**：全局工作区与普通工作区卡片/表格列表，支持新建、重命名、成员管理（`WorkspaceMembersDialog`）与删除确认。
  - **`TenantMembersPage`**：成员列表 + 角色徽标 + 行内角色切换（`admin`/`developer`，保留最后一位管理员防误删保护）+ 移除确认 + 顶部账号搜索（`SEARCH_ACCOUNTS`）与添加成员弹层。

### 4.8 设置工作室与控制器配置（`/settings` & `/settings?controllerId=:id`）

**核心 IA 重构：终结旧版 13 分区超长滚动墙！**

- **数据层不变量**：仍由单次 `SETTINGS_OVERVIEW`（14 分支）聚合查询驱动，进入 `?controllerId=` 时 `skip: Boolean(controllerId)`；顶部保留多租户作用域/只读提示条 `WorkspaceContextBanner`。
- **桌面端主从分类视图（Master-Detail Studio）**：
  - **左侧分类轨（`220px`，`Surface-1`）** 固定 7 大分类，点击**仅渲染当前分类**（同步 `?category=` URL 参数，并向后兼容既有 `?section=` 深链自动映射——例如 `?section=harness-login` → `account`、`?section=valut` → `mcp`、`?section=github` → `git`、`?section=providers`/`models` → `models`、`?section=controllers` → `controllers`、`?section=workflows` → `workflows`、`?section=cloud-storage` → `storage`，保障 `HarnessLoginNudge` 与既有 E2E 深链零破坏）：
    1. **账号与安全**：个人资料与退出登录、`ExternalLoginBindingSection`（OIDC/GitHub 绑定）、`HarnessLoginSection`（条件展示，控制器 ≥2.26.0）。
    2. **Git 与 GitHub**：`GithubBindingSection`（账号导入/解绑/仓库列表）+ `GitSettingsSection`（提交者姓名/邮箱、Bot Co-Author 开关）。
    3. **模型与供应商**：`ProviderSection`（供应商增删改查与来源徽标）+ `ModelSection`（分组、自定义模型、批量操作栏）。
    4. **控制器与云容器**：`ControllerListSection`（生成/重置本地控制器密钥、在线状态、点击任一控制器无缝下钻至 `?controllerId=`）。
    5. **MCP 与自定义工具**：`McpRegistrySection`（内置注册表）、`ValutSection`（密钥库）、`CustomMcpSection`（自定义 stdio/HTTP MCP）、`CustomToolSection`（含 `FragmentEditor` / `ArgsListEditor` / `CommandTemplate`）。
    6. **工作流编排**：`WorkflowSection`（工作流模板与配置列表，打开 `TemplateEditorDialog` / `WorkflowGraphEditor` / `ConfigureWorkflowDialog`）。
    7. **云存储**（能力门控）：`CloudStorageSection`（新建、详情、Fork 云存储）。
- **控制器详情子页（`/settings?controllerId=:id` — `ControllerConfigPage`）**：
  - 顶部统一面包屑返回栏：`设置中心 / 控制器与云容器 / <主机名>`。
  - 顶部摘要卡：`CloudHostPanel`（状态、活跃会话、Harness、规格与小时计费、agent-gear 版本与一键远程升级 2s 轮询、挂载云存储、停机/删除弹窗）或 `LocalAgentGearVersionCard`（版本与可复制 npm/pnpm 升级命令）。
  - 下方 6 个水平 Underline Tab：**工作目录**（`WorkingDirectorySection` + `DirectoryPicker`）、**Harness 工具**、**默认 MCP**、**工作负载**（仅云容器）、**GitHub 联动**（项目初始化与 Issues 联动弹窗）、**仓库工作流**（`RepoWorkflowSection`）。

---

## 5. 核心页面 Stitch 视觉参考（Desktop）

- **登录分栏工作室**（`7b1885fa7b3d442c80e589555587a1d8`）：![登录分栏工作室](./assets/stitch-v2/01-login-desktop.png)
- **主工作区与对话分屏**（`f7f11d935a3b449ab36a63805dc12812`）：![主工作区与对话分屏](./assets/stitch-v2/02-workspace-chat-desktop.png)
- **工作流 DAG 与节点审批**（`3a902b3e4b4f4416a7bb4860be504453`）：![工作流 DAG 与节点审批](./assets/stitch-v2/03-workflow-studio-desktop.png)
- **设置工作室主从视图**（`37883defdd26483e80fa40d8d61e90fc`）：![设置工作室主从视图](./assets/stitch-v2/04-settings-infra-desktop.png)
