---
description: ZeroAsh's Agent Gear (apps/agent-web) v2 全新设计语言、设计哲学、双主题色彩 Token、排版、图标、Markdown/代码块/工具调用渲染与原子-复合组件完整规范
type: Permanent
---

# Agent Web v2 — 设计语言与设计系统规范（Design System Spec）

**适用范围**：`apps/agent-web`（多端 Agent 协作工作台）  
**版本**：v2.0（Atelier Console / 精密工作室）  
**创建日期**：2026-11-30  
**Stitch 项目 ID**：`projects/8717029909767956803`（`Agent Web Redesign v2`）  
**关联文档**：
- [[20261130-pages-and-ia-spec]] — 信息架构、主工作区外壳与全页面交互规范
- [[20261130-mobile-minimal-core-spec]] — 移动端极简核心规范（`< 768px`）
- [Phase B 实现蓝图与并行模块分工](../../proposals/20261130-refactor-agent-web-redesign-v2.md)
- [产品需求文档（PRD）](../../../product/draft/20261130-agent-web-redesign-v2.md)

---

## 1. 设计哲学与视觉方向（Design Philosophy）

### 1.1 美学定位：Atelier Console（精密工作室）

ZeroAsh's Agent Gear 面向高强度、长时间并行操作多个 AI Agent 会话、工作流编排、代码审阅与云端工作容器的工程师。v2 彻底告别旧版通用的靛蓝冷灰（`hue 264`）与默认 shadcn 卡片堆叠感，确立 **Atelier Console（精密工作室）** 视觉语言——将 **瑞士编辑出版级的阅读克制感** 与 **精密仪器级的操作清晰度** 结合：

1. **温润纸感 × 深邃黑曜（Atelier Alabaster × Carbon Obsidian）**：
   - **亮色模式**采用微暖雪花石膏纸面（`hue 85°`，无刺眼冷白反光），让长对话、代码 Diff 与知识库阅读如同在优质纸张上审阅。
   - **暗色模式**采用校准级碳黑黑曜石（`hue 255°`，极低色度），通过四级明度阶梯而非厚重黑影建立空间纵深。
2. **清晰胜于堆叠（Clarity over Density）**：
   - 信息按「聚焦领域 + 渐进披露」呈现：一级 56px 图标轨 + 二级领域聚焦列表 + 三级主舞台，设置页彻底终结 13 分区长滚动墙，改为分类聚焦主从视图。
3. **语义色专属化与人机介入高辨识（Signal Precision）**：
   - 品牌主色采用高辨识、克制的 **信号蔚蓝青（Signal Cerulean / Petrol Teal）**，与 **信号琥珀（Signal Amber）** 彻底分离；琥珀色专属于「人类介入（Permission 审批 / Elicitation 问询 / 人类节点 / Review 待审）」，确保工程师余光即可捕捉阻塞点。
4. **阅读与代码双主题自适应（Editorial & Adaptive Code）**：
   - 彻底修复旧版 `MarkdownContent` 缺失排版层级与 `oneDark` 代码块/Diff 在亮色下刺眼失真的痛点，建立完整的编辑级 Markdown 排版与亮/暗自适应语法高亮体系。
5. **零微字号与 100% 中文工程术语规范**：
   - 全站最小合法字号严格为 `12px`（`text-xs`），严禁 `9px/10px/11px`。
   - 操作文案 100% 简体中文（专有技术名词 `Session`、`Worktree`、`MCP`、`Harness`、`Valut`、`ACP`、`Credits`、`PR`、`GitHub` 保持标准写法），**零原生 Emoji** 充当界面图标。

---

## 2. 色彩与双主题 Token 体系（Color & Surface System）

所有颜色以 OKLCH 感知均匀空间为单一事实来源，定义于 `apps/agent-web/src/index.css`。业务组件**严禁**硬编码 Tailwind 色板（如 `bg-blue-500`、`text-gray-400`）或十六进制色值，所有文字对比度须满足 **WCAG AA（≥ 4.5:1）**。

### 2.1 四级表面层级与中性色（Surface Hierarchy & Neutrals）

```mermaid
flowchart LR
    S0["Surface-0: ActivityRail<br/>Light #EFECE6 / Dark #0A0B0E"] --> S1["Surface-1: ContextPanel<br/>Light #F4F2ED / Dark #101217"]
    S1 --> S2["Surface-2: MainStage<br/>Light #FAF9F6 / Dark #15181F"]
    S2 --> S3["Surface-3: Card / Island<br/>Light #FFFFFF / Dark #1C2029"]
    S3 --> S4["Surface-4: Popover / Dialog<br/>Light #FFFFFF / Dark #232834"]
```

| 语义 Token | Light (Atelier Alabaster) | Light Hex | Dark (Carbon Obsidian) | Dark Hex | 用途 |
| --- | --- | --- | --- | --- | --- |
| `--rail` | `oklch(0.948 0.006 85)` | `#EFECE6` | `oklch(0.115 0.006 255)` | `#0A0B0E` | **Surface-0** 一级 56px 导航轨 |
| `--sidebar` | `oklch(0.966 0.005 85)` | `#F4F2ED` | `oklch(0.145 0.007 255)` | `#101217` | **Surface-1** 二级上下文面板、设置分类轨 |
| `--background` | `oklch(0.985 0.004 85)` | `#FAF9F6` | `oklch(0.170 0.007 255)` | `#15181F` | **Surface-2** 主舞台画布、对话流底色 |
| `--card` | `oklch(1 0 0)` | `#FFFFFF` | `oklch(0.205 0.009 255)` | `#1C2029` | **Surface-3** 信息卡片、输入浮岛、工作流节点 |
| `--popover` | `oklch(1 0 0)` | `#FFFFFF` | `oklch(0.235 0.011 255)` | `#232834` | **Surface-4** Popover、Dropdown、Dialog、⌘K 面板 |
| `--muted` | `oklch(0.945 0.006 85)` | `#ECEAE3` | `oklch(0.245 0.009 255)` | `#222631` | 次级胶囊底色、用户气泡底色、表头、禁用底色 |
| `--secondary` | `oklch(0.952 0.005 85)` | `#F0EEE8` | `oklch(0.245 0.009 255)` | `#222631` | 次要按钮底色 |
| `--accent` | `oklch(0.938 0.007 85)` | `#EAE7DF` | `oklch(0.255 0.010 255)` | `#252A36` | 列表悬停与选中底色 |
| `--foreground` | `oklch(0.165 0.008 85)` | `#181715` | `oklch(0.965 0.004 85)` | `#F5F4F0` | 主标题、正文主文本 |
| `--muted-foreground` | `oklch(0.495 0.009 85)` | `#635F59` | `oklch(0.685 0.009 255)` | `#989DA8` | 副标题、时间戳、占位符、辅助图标 |
| `--border` | `oklch(0.890 0.007 85)` | `#E4E0D8` | `oklch(1 0 0 / 10%)` | `rgba(255,255,255,0.10)` | 全局 1px 细分割线与卡片描边 |
| `--input` | `oklch(0.865 0.008 85)` | `#DDD8CE` | `oklch(1 0 0 / 14%)` | `rgba(255,255,255,0.14)` | 表单控件描边 |
| `--overlay` | `oklch(0.12 0.005 255)` | `#0C0D11` | `oklch(0 0 0)` | `#000000` | 模态遮罩底色（配 `/40`~`/60` 透明度） |

### 2.2 品牌主色与语义状态色（Brand & Semantic Tokens）

> **强制规则**：在浅底或 `/10` 浅色胶囊上渲染彩色正文/徽标文字时，必须使用 `*-text` 专用深/亮阶 Token（`text-success-text`、`text-warning-text`、`text-destructive-text`、`text-info-text`），禁止裸用 `text-success` / `text-warning` / `text-destructive` / `text-info`（由静态守卫自动拦截）。

| 语义 | Token | Light (OKLCH / Hex) | Dark (OKLCH / Hex) | 适用场景 |
| --- | --- | --- | --- | --- |
| **品牌主色** | `--primary` | `oklch(0.50 0.16 232)` (`#006D9C`) | `oklch(0.72 0.14 222)` (`#38BDF8`) | 主操作按钮、Rail 激活指示条、AI 运行中信号、链接 |
| **主色前景** | `--primary-foreground` | `oklch(0.99 0 0)` (`#FFFFFF`) | `oklch(0.14 0.01 255)` (`#0B0E14`) | 主按钮内文字 |
| **成功 / 在线** | `--success` / `--success-text` | `oklch(0.54 0.16 155)` / `oklch(0.42 0.13 155)` | `oklch(0.70 0.15 155)` / `oklch(0.82 0.13 155)` | 控制器在线、云电脑运行、节点完成、Review 通过 |
| **警告 / 人机介入** | `--warning` / `--warning-text` | `oklch(0.70 0.16 68)` / `oklch(0.45 0.13 64)` | `oklch(0.78 0.15 72)` / `oklch(0.86 0.12 75)` | **Permission 审批、Elicitation 问询、人类节点待办、返工/待审** |
| **危险 / 失败** | `--destructive` / `--destructive-text` | `oklch(0.55 0.21 25)` / `oklch(0.45 0.18 25)` | `oklch(0.68 0.19 24)` / `oklch(0.82 0.14 24)` | 节点失败、离线阻断、欠费告警、删除确认 |
| **信息 / 排队** | `--info` / `--info-text` | `oklch(0.55 0.14 248)` / `oklch(0.43 0.12 248)` | `oklch(0.70 0.13 245)` / `oklch(0.82 0.11 245)` | 队列等待、能力提示、只读/归档提示 |
| **焦点环** | `--ring` | `oklch(0.50 0.16 232)` | `oklch(0.72 0.14 222)` | 键盘 `focus-visible:ring-2 ring-ring/50` |

### 2.3 代码块、Diff 与终端自适应表面 Token（Adaptive Code Tokens）

| Token | Light 模式 | Dark 模式 | 用途 |
| --- | --- | --- | --- |
| `--code` | `oklch(0.952 0.005 85)` (`#F2F0EB`) | `oklch(0.128 0.008 255)` (`#0D1017`) | 代码块正文底色、Diff 容器底色 |
| `--code-header` | `oklch(0.930 0.006 85)` (`#EAE7DF`) | `oklch(0.160 0.008 255)` (`#131720`) | 代码块顶部工具栏底色 |
| `--code-foreground` | `oklch(0.20 0.008 85)` (`#23211E`) | `oklch(0.93 0.005 255)` (`#E6E9EF`) | 代码正文默认前景色 |
| `--code-muted-foreground` | `oklch(0.50 0.008 85)` (`#6A655E`) | `oklch(0.65 0.010 255)` (`#8B92A2`) | 行号、语言标签、辅助图标 |
| `--code-border` | `oklch(0.880 0.007 85)` (`#E0DCD3`) | `oklch(1 0 0 / 10%)` | 代码块外框与头部底边 |
| `--diff-add-bg` | `oklch(0.54 0.16 155 / 12%)` | `oklch(0.70 0.15 155 / 14%)` | Diff 新增行背景 |
| `--diff-del-bg` | `oklch(0.55 0.21 25 / 12%)` | `oklch(0.68 0.19 24 / 15%)` | Diff 删除行背景 |
| `--terminal-bg` | `oklch(0.140 0.007 255)` (`#0F1117`) | `oklch(0.115 0.007 255)` (`#0A0C10`) | 终端输出始终为深色 ANSI 控制台框架，保证 16 色 ANSI 序列可读 |

### 2.4 跨领域状态色唯一映射矩阵（Unified Status Matrix）

收敛于 `src/lib/status-tokens.ts` 单一模块，全站禁止各自散写状态色：

| 统一语义键 | 映射业务状态 | 圆点 / 徽标底色 | 文字色 | 动效 |
| --- | --- | --- | --- | --- |
| `active` | Session `running`/`creating`、Node `running`、CloudHost `starting`/`upgrading` | `bg-primary` / `bg-primary/12` | `text-primary` | `animate-pulse` |
| `ready` | Session `idling`、Controller `online`、CloudHost `running`、Node `completed`、Review `approved` | `bg-success` / `bg-success/12` | `text-success-text` | 无 |
| `attention` | Permission/Elicitation pending、Human Node waiting、Node `rework`/`rejected`、Session `authRequired`、Review `pending` | `bg-warning` / `bg-warning/15` | `text-warning-text` | 待处理圆点微脉冲 |
| `error` | Node `failed`/`retry_failed`、Session `disconnected`、Controller `offline`、CloudHost `error`、欠费 | `bg-destructive` / `bg-destructive/12` | `text-destructive-text` | 无 |
| `neutral` | Session `ended`/`archived`、Node `pending`/`skipped`、CloudHost `stopped` | `bg-muted-foreground/50` / `bg-muted` | `text-muted-foreground` | 无 |
| `info` | Queue waiting、Repo KB 只读标签、连接中 `connecting` | `bg-info` / `bg-info/12` | `text-info-text` | `connecting` 用微脉冲 |

---

## 3. 排版与字号规范（Typography Scale）

### 3.1 字体栈

- **UI 与正文 (`--font-sans`)**：`'Geist Variable', 'Inter', -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif`
- **代码、路径、终端与数值 (`--font-mono`)**：`'Geist Mono Variable', 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`
- **等宽数字 (`tabular-nums`)**：强制用于所有 KPI 数值、Credits 金额、Token 计量、工作流节点进度（`4/6`）、倒计时、列表计数徽章及账单表格数字列。

### 3.2 字号阶梯（严格 ≥ 12px 底线）

| 层级 | 类名 | 字号 | 行高 | 字重 | 字距 | 场景 |
| --- | --- | --- | --- | --- | --- | --- |
| Display / 登录标题 | `text-2xl` | `24px` | `1.25` | `600` | `-0.02em` | 登录页主标语、首页欢迎标题 |
| 页面标题 (H1) | `text-xl` | `20px` | `1.30` | `600` | `-0.015em` | 设置分类主标题、知识库 H1、计费页标题 |
| 区块标题 (H2/H3) | `text-base` | `16px` | `1.40` | `600` | `-0.01em` | 卡片组标题、弹窗/抽屉主标题、Markdown H2 |
| 正文与主交互 (Body) | `text-sm` | `14px` | `1.50`（对话 `1.65`） | `400` / `500` | `0` | 对话正文、列表标题、表单控件、按钮、导航标签 |
| 元信息与徽标 (Meta) | `text-xs` | `12px` | `1.40` | `400` / `500` | `0.01em` | 状态徽标、工作区路径、时间戳、快捷键、分组标题 |

---

## 4. 间距、栅格、圆角与海拔（Spacing, Grid, Radius & Elevation）

- **空间基准**：`4px` 网格（`4 / 8 / 12 / 16 / 20 / 24 / 32 / 48px`）。
- **页面容器与阅读宽度**：
  - 桌面单栏对话阅读列：`max-w-3xl`（`768px`–`820px`）居中，左右安全留白 `px-6`。
  - 设置中心内容列：`max-w-4xl`（`896px`），卡片间距 `space-y-6`。
  - 概览首页 / 计费页：`max-w-6xl`（`1152px`），12 列响应式网格，卡片间隙 `gap-4` / `gap-6`。
- **圆角比例**（`--radius: 0.625rem` / `10px`）：
  - `rounded-sm` (`6px`)：行内代码、紧凑快捷键 `<kbd>`、复选框。
  - `rounded-md` (`8px`)：标准按钮、输入框、侧边栏列表项、工具栏图标按钮。
  - `rounded-lg` (`10px`)：卡片（`Card`）、工具调用块、代码块、Popover、工作流节点。
  - `rounded-xl` (`14px`)：模态框（`Dialog`）、浮动输入岛（`InputBox`）、交互审批卡片。
  - `rounded-full`：状态徽标（`Badge`）、状态圆点（`6px–8px`）、头像、分段切换胶囊。
- **海拔与边框策略**：
  - **Light 模式**：卡片使用 `border border-border bg-card shadow-[0_1px_2px_oklch(0.16_0.01_85/0.04)]`；浮岛输入与弹层使用 `shadow-md` / `shadow-lg`。
  - **Dark 模式**：主要通过四级明度阶梯 + `1px` `border-border` 区分层次；弹层叠加极克制 `shadow-[0_12px_32px_oklch(0_0_0/0.45)]`。

---

## 5. 图标体系与品牌标识（Iconography & Brand Mark）

- **唯一图标库**：`lucide-react`，全站统一描边宽度：
  - `14px–16px` 紧凑图标：`strokeWidth={1.75}`
  - `18px–20px` 导航轨图标：`strokeWidth={1.75}`（选中态 `2`）
  - `24px–32px` 空状态插画图标：`strokeWidth={1.5}`
- **严禁原生 Emoji**：全面替换旧版 `ToolCallCard` / `SessionView` 中的 `📄`、`🗑️`、`💭`、`⚠️`，分别对应 `FileText`、`Trash2`、`Sparkles`/`Brain`、`AlertTriangle`。
- **Agent Gear 几何品牌徽标（`AgentGearLogo`）**：
  - `24×24` viewBox 极简几何 SVG：外圈精密八齿/节点环 + 内嵌中心菱形核（使用 `currentColor` 随 `--primary` / `--foreground` 自适应），用于登录页品牌画布、ActivityRail 顶部与空状态水印。

---

## 6. 动效与过渡规范（Motion & Transitions）

- **函数式克制动效**：动效仅用于空间连续性与状态反馈，遵循 `prefers-reduced-motion: reduce` 自动降级。
- **时长与缓动**：
  - 微交互（悬停、选中、按钮微沉 `active:scale-[0.99]`）：`120ms ease-out`
  - 折叠展开（`AcpCard`、归档分组、侧栏折叠 `⌘B`）：`180ms cubic-bezier(0.2, 0, 0, 1)`
  - 抽屉与弹窗（`Dialog`、`Sheet`、`CommandPalette`）：`200ms cubic-bezier(0.16, 1, 0.3, 1)`
- **运行态脉冲**：仅用于运行中状态圆点与流式输出光标（`animate-pulse`），严禁大面积闪烁或弹性回弹动画。

---

## 7. Markdown、代码、Diff、终端与工具调用渲染规范

彻底解决旧版审计指出的 `prose` 失效、标题无样式、`oneDark` 亮色冲突与时间戳不可读问题。

### 7.1 编辑级 Markdown 排版（`MarkdownContent`）

不依赖未安装的 `@tailwindcss/typography`，在 `MarkdownContent.tsx` 中提供完整、自洽的语义覆写表：

| 元素 | 渲染规范 |
| --- | --- |
| `h1` / `h2` / `h3` / `h4–h6` | `h1`: `text-lg font-semibold mt-5 mb-2.5 tracking-tight`；`h2`: `text-base font-semibold mt-4 mb-2 pb-1 border-b border-border/70`；`h3`: `text-sm font-semibold mt-3.5 mb-1.5`；`h4–h6`: `text-sm font-medium mt-3 mb-1 text-foreground/90` |
| `p` / `ul` / `ol` / `li` | 正文 `text-sm leading-[1.65] text-foreground break-words`；段落间距 `my-2.5`；列表 `pl-5 space-y-1`，有序/无序标记色 `marker:text-muted-foreground` |
| GFM 任务列表 (`input[type=checkbox]`) | 自定义只读勾选框样式（`accent-primary mr-2 align-middle rounded-sm`），与文字基线对齐 |
| `blockquote` | `my-3 pl-3.5 pr-3 py-2 border-l-2 border-primary/60 bg-muted/50 rounded-r-md text-muted-foreground` |
| `hr` | `my-4 border-t border-border` |
| `a` | `text-primary underline underline-offset-3 decoration-primary/40 hover:decoration-primary break-all` |
| `code`（行内） | `px-1.5 py-0.5 rounded-sm bg-muted font-mono text-[13px] text-foreground border border-border/60 break-all` |
| `table` | 外层包裹 `overflow-x-auto my-3 rounded-lg border border-border`；表头 `bg-muted/60 text-xs font-medium text-muted-foreground`；行 `border-t border-border/70 hover:bg-accent/40`；单元格 `px-3 py-2 text-sm` |
| `img` | `max-w-full rounded-lg border border-border my-2 cursor-zoom-in`（点击触发灯箱预览） |
| `del` | `line-through text-muted-foreground` |

### 7.2 自适应代码块（`CodeBlock`）

- **结构**：顶部工具栏（`h-8 px-3 bg-code-header border-b border-code-border`，左侧语言胶囊 `font-mono text-xs text-code-muted-foreground`，右侧「自动换行切换」+「复制」按钮）+ 代码体（`bg-code font-mono text-[13px] leading-[1.6] p-3.5 overflow-x-auto`）。
- **双主题语法高亮**：监听 `ThemeContext` 解析后主题：Light 模式使用 `oneLight`（底色透明承接 `--code`），Dark 模式使用 `oneDark`（底色透明承接 `--code`）。彻底消除亮色模式黑块割裂感。

### 7.3 自适应代码 Diff（`DiffView`）

- 顶部显示文件路径（`font-mono text-xs truncate`）+ 增删行数胶囊（`+12` `text-success-text` / `-4` `text-destructive-text`，`tabular-nums`）。
- 行背景使用 `--diff-add-bg` / `--diff-del-bg`，左侧 `2px` 语义竖条 + 双列行号槽（`tabular-nums text-code-muted-foreground`），语法着色同步随亮/暗主题切换，确保亮色下清晰可读。

### 7.4 终端输出（`TerminalOutput`）与 Mermaid 图表（`MermaidBlock`）

- **`TerminalOutput`**：使用 `@xterm/headless` 解析 ANSI 序列，包裹在深色终端框架（`bg-terminal-bg text-code-foreground rounded-lg border border-border`），顶栏展示命令摘要、退出码徽标（`exit 0` 绿 / 非 0 红）与复制按钮；超长输出默认限高 `320px` 可展开。
- **`MermaidBlock`**：懒加载渲染，同步亮/暗主题变量；顶栏提供 `50%–300%` 缩放控制、重置、`源码 / 图表` 切换与复制；解析失败时优雅降级为 `CodeBlock` + 友好错误条。

### 7.5 ACP 工具调用与人机介入卡片（`AcpCard` & `InteractionCard`）

- **统一 `AcpCard` 折叠容器**：`rounded-lg border border-border bg-card/70`；顶行单行紧凑（`h-9 px-3`）：`lucide` 语义图标 + 操作动词与目标摘要（`truncate min-w-0`）+ 状态徽标/耗时（`tabular-nums`）+ 展开箭头。最后一条可展开卡片自动展开，其余默认折叠。
  - `ThoughtBlock`：左细虚线/柔色轨 + `Sparkles` 图标 + 流式思考耗时；折叠态展示单行摘要。
  - `ToolCallCard`：按类型自动内嵌 `DiffView`（`edit`）、`TerminalOutput`（`execute`）或文件/搜索结果；底部折叠「原始输入/输出 JSON」。
  - `ReadCard` / `FetchCard` / `SubAgentCard` / `PlanCard` / `UsageCard`：统一遵守 `AcpCard` 边框与字号规格，零裸 Emoji。
- **人机介入高优先级卡片（`InteractionCard` — Permission & Elicitation）**：
  - 视觉签名：`rounded-xl border border-warning/45 bg-warning/8` + 左侧 `4px` `bg-warning` 竖条，确保在长对话流中一眼锁定。
  - 头部：`ShieldAlert` / `HelpCircle` 图标 + 中文标题（「需要权限确认」/「Agent 请求补充信息」）+ 倒计时胶囊（`tabular-nums`）。
  - 内容区：权限卡片展示工具名、命令/路径摘要与风险级别；问询卡片渲染结构化表单或高亮域名的 URL 确认块。
  - 操作区：明确主次按钮（允许一次 / 始终允许 / 拒绝），提交后转为静默已处理回显态（`border-border bg-muted/40`）。

---

## 8. 原子到复合组件规范（Atomic → Composite Components）

全部原子组件基于 `@base-ui/react` + `class-variance-authority` 构建于 `apps/agent-web/src/components/ui/`，并强制要求 `focus-visible:ring-2 focus-visible:ring-ring/50`。

### 8.1 原子组件（Atoms）

| 组件 | 变体（Variants） | 尺寸（Sizes） | 关键约束 |
| --- | --- | --- | --- |
| `Button` | `default` (Primary), `secondary`, `outline`, `ghost`, `destructive`, `warning`, `link` | `xs` (`h-7 text-xs`), `sm` (`h-8 text-xs`), `default` (`h-9 text-sm`), `lg` (`h-10 text-sm`), `icon` (`h-8 w-8`), `icon-sm` (`h-7 w-7`) | 禁用态 `opacity-50 pointer-events-none`；图标按钮必带 `aria-label` |
| `Badge` | `default`, `secondary`, `outline`, `primary`, `success`, `warning`, `destructive`, `info` | `sm` (`px-2 py-0.5 text-xs`), `default` (`px-2.5 py-0.5 text-xs`) | 彩色语义变体统一 `bg-<sem>/12 text-<sem>-text border border-<sem>/25` |
| `Input` / `Textarea` | `default`, `error` | `sm` (`h-8`), `default` (`h-9`) | `bg-card border-input text-sm placeholder:text-muted-foreground` |
| `Select` | 统一替代全站原生 `<select>`（修复 `HomePage` / `BillingPage` / `WorkspaceSwitcher` 混用） | `sm` (`h-8`), `default` (`h-9`) | 基于 `@base-ui/react` Select，支持键盘导航与暗色弹层 |
| `Switch` / `Checkbox` | `default` | `sm`, `default` | 激活态使用 `bg-primary` |
| `Card` | `default` (`bg-card border`), `subtle` (`bg-muted/40 border`), `interactive` (`hover:border-primary/40 transition-colors`) | 统一 `p-4` / `p-5` | 严禁暗色下白底 |
| `Tabs` / `SegmentedControl` | `underline`（页内二级导航）, `segmented`（视图切换如 列表/画布、对话/分屏） | `sm`, `default` | 激活滑块使用 `bg-card shadow-xs text-foreground` |
| `Tooltip` | `default` | — | 56px 图标轨必配，延迟 `200ms`，含快捷键 `<kbd>` |
| `Skeleton` | `text`, `card`, `list-row` | — | 用于归档懒加载与首次加载（遵守 `loading && !data`） |

### 8.2 复合与反馈组件（Molecules & Organisms）

| 组件 | 职责与视觉规范 |
| --- | --- |
| `Dialog` / `ConfirmDialog` | `Surface-4` (`bg-popover rounded-xl border`) + `bg-overlay/50 backdrop-blur-[2px]`；危险确认主按钮使用 `destructive` 变体，中文关闭按钮 `aria-label="关闭"` |
| `Sheet`（侧抽屉） | 右侧滑出（`NodeDetailDrawer`、`WorkflowInspectorDrawer`、`SessionSidePanel`、账单收据抽屉）；移动端自动全宽 `w-full` |
| `Popover` / `DropdownMenu` | `bg-popover border rounded-lg shadow-lg p-1`，菜单项 `h-8 px-2.5 text-sm rounded-md` |
| `EmptyState` | 统一居中结构：柔和圆形图标底托（`h-11 w-11 rounded-full bg-muted` + `lucide` `22px`）+ `text-sm font-medium` 标题 + `text-xs text-muted-foreground` 说明 + 明确主 CTA 按钮 |
| `StatusDot` / `StatusBadge` | 消费 `status-tokens.ts` 唯一映射；圆点 `h-2 w-2 rounded-full`，运行态附 `animate-pulse` |
| `EnvCapsulePopover` | 统一用于 `SessionHeader` 与 `WorkflowTopBar`：单行紧凑胶囊（主机图标 + 控制器/分支简名），点击展开完整 `cwd`、`worktreePath`、Harness 类型与创建时间 |
| `CommandPalette`（`⌘K`） | 居中浮层（`max-w-lg`），搜索框 + 分组动作（快速新建会话、实例化工作流、快速跳转会话/工作流/设置），完整键盘上下回车支持 |
| `Toast`（`sonner`） | 右上角（移动端顶部居中），绑定语义 Surface 与 `border-border` |

---

## 9. Stitch 视觉资产与设计稿索引（Stitch MCP Outputs）

- **Stitch 项目 ID**：`projects/8717029909767956803`（`Agent Web Redesign v2`）
- **Stitch Design System Asset ID**：`assets/eb533f25d3e544c18bb4658ce6510d0f`（由本规范同步生成的 `DESIGN.md` 创建）

| 序号 | 视觉稿名称 | 主题 / 设备 | Stitch Screen ID | 仓库内嵌预览图 |
| --- | --- | --- | --- | --- |
| 01 | 登录分栏工作室 | Light / Desktop (`2560×2048`) | `projects/8717029909767956803/screens/7b1885fa7b3d442c80e589555587a1d8` | [01-login-desktop.png](./assets/stitch-v2/01-login-desktop.png) |
| 02 | 主工作区与对话分屏 | Dark / Desktop (`2560×2048`) | `projects/8717029909767956803/screens/f7f11d935a3b449ab36a63805dc12812` | [02-workspace-chat-desktop.png](./assets/stitch-v2/02-workspace-chat-desktop.png) |
| 03 | 工作流 DAG 与节点审批 | Dark / Desktop (`2560×2048`) | `projects/8717029909767956803/screens/3a902b3e4b4f4416a7bb4860be504453` | [03-workflow-studio-desktop.png](./assets/stitch-v2/03-workflow-studio-desktop.png) |
| 04 | 设置工作室主从视图 | Light / Desktop (`2560×2048`) | `projects/8717029909767956803/screens/37883defdd26483e80fa40d8d61e90fc` | [04-settings-infra-desktop.png](./assets/stitch-v2/04-settings-infra-desktop.png) |
| 05 | 移动端会话列表（极简核心） | Light / Mobile (`780×1912`) | `projects/8717029909767956803/screens/67feb298f3774f468298844506190385` | [05-mobile-sessions-list.png](./assets/stitch-v2/05-mobile-sessions-list.png) |
| 06 | 移动端对话与内联权限审批 | Light / Mobile (`780×1890`) | `projects/8717029909767956803/screens/1f49de35d36a40e496ea75feaa081ff3` | [06-mobile-chat-session.png](./assets/stitch-v2/06-mobile-chat-session.png) |

### Phase B 实现对齐提示（切勿照搬的 Stitch 装饰性渲染伪影）

- **`01-login-desktop`**：忽略视觉稿中的装饰性模拟遥测文字（如 `PACKETS`、`SESSION IP`）与「忘记密码?」链接（后端无找回密码契约）；第三方登录按钮严格由 `AUTH_PROVIDERS_QUERY` 动态渲染。
- **`02-workspace-chat-desktop`**：确保 `MessageList` 底部留足滚动内边距，避免浮动输入岛 `InputBox` 遮挡底部 `InteractionCard` 操作按钮。
- **`03-workflow-studio-desktop`**：严格保持单行 `48px` `WorkflowTopBar`（忽略视觉稿顶栏上方多出的辅助文字行）。
- **`06-mobile-chat-session`**：严格保持单行紧凑中文移动端会话顶栏（忽略视觉稿上方重复堆叠的英文状态条）。

### 视觉稿内嵌预览

![登录分栏工作室（Light Desktop）](./assets/stitch-v2/01-login-desktop.png)
![主工作区与对话分屏（Dark Desktop）](./assets/stitch-v2/02-workspace-chat-desktop.png)
![工作流 DAG 与节点审批（Dark Desktop）](./assets/stitch-v2/03-workflow-studio-desktop.png)
![设置工作室主从视图（Light Desktop）](./assets/stitch-v2/04-settings-infra-desktop.png)
![移动端会话列表（Light Mobile）](./assets/stitch-v2/05-mobile-sessions-list.png)
![移动端对话与内联权限审批（Light Mobile）](./assets/stitch-v2/06-mobile-chat-session.png)
