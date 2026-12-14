---
description: CodePreview 改为编辑器原生行内批注技术方案（Issue #766）——ViewZone 垂直占位 + OverlayWidget 交互层、行号槽/Glyph Margin 选择状态机、装饰集合视觉标记、编辑器生命周期与主题解耦、会话级 LRU 模型缓存与运行期内容同步
type: Permanent
---

# 代码编辑器内联批注体验升级 - 技术提案

**功能名称**: 代码编辑器内联批注体验升级（Issue #766）
**关联 PRD**: [[../../product/draft/20261214-monaco-inline-annotation.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-14
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261214-monaco-inline-annotation`
**领域模型影响**: 无影响（`docs/knowledges/domain` 不新增/修改文档；理由见 §1.3）

> 本文只写技术设计，不展开任务拆解、测试矩阵、上线单与代码级实现细节；这些由下游「实现方案」节点负责。本方案承接 [[20261105-feat-session-interaction-content-preview.md]]、[[20261130-feat-review-module-optimization/proposal-review-module-optimization-frontend.md]] 与 [[20261214-feat-review-experience-polish.md]] 的既有设计，属于同一前端能力面的交互与运行时重构。

## 1. 概述

### 1.1 背景

`apps/agent-web/src/components/session/preview/CodePreview.tsx` 当前以「React 浮动弹窗 + 正文点击」实现代码批注，存在四类结构性缺陷：

1. **批注面板与代码行脱节**。`AnnotationPopup` 固定渲染在编辑器容器右上角（`absolute right-2 top-2 z-20`），打开即抢焦点并遮挡代码；容器高度与滚动均不受编辑器控制。
2. **触发面过大且缺少视觉反馈**。`onMouseDown` 绑定在编辑器正文任意位置，批注模式下点击任意字符都会触发面板，破坏文本选中/复制；选择范围只保存在 React state，编辑器内没有选区与已批注行的装饰；`AnnotationList` 无法定位回代码行。
3. **编辑器生命周期被交互状态污染**。`annotateEnabled` / `selectionEnabled` 进入创建/销毁 Monaco 的 `useEffect` 依赖数组，开关批注模式会销毁并重建编辑器（DiffEditor 还会丢失滚动位置并重跑 diff worker）；主题仅在挂载时读取一次 `document.documentElement.classList`，切换主题不跟随。
4. **全局缓存无隔离、无回收**。模块级 `modelCache` / `viewStates` 仅以 `filePath` 为键，多会话同名文件共用同一 model 与滚动状态；model 永不 `dispose()`，且每次重渲染无条件 `setValue`，会重置撤销栈与光标。

PRD 要求把批注升级为「贴在目标行下方的行内批注区」，并以行号槽为唯一新增触发点。本提案据此给出运行时架构、契约与数据设计。

### 1.2 目标

| 编号 | 技术目标 | 可验证结果 |
|---|---|---|
| G1 | 原生行内批注区 | 目标行下方以 ViewZone 撑开垂直留白，交互内容由编辑器内容视口上层的 OverlayWidget 宿主承载；高度自适应、随滚动联动、不改变预览容器尺寸、不随横向滚动漂移 |
| G2 | 行号槽触发与装饰联动 | 仅 Gutter/Glyph Margin 触发选择；支持点击、拖拽、Shift 连选；正文恢复文本交互；选区与已批注行有装饰标记 |
| G3 | 生命周期解耦 | `annotate` / `editable` / `comments` 变化不重建编辑器；`readOnly` 走 `updateOptions`；主题经 `setTheme` 即时生效 |
| G4 | 缓存隔离与回收 | model 与 viewState 以 `${sessionId}:${filePath}`（及视图模式）隔离，LRU 上限淘汰并 `dispose()`；内容相等跳过 `setValue` |
| G5 | 批注行内闭环 | 行内面板支持查看/编辑/删除已有批注，`Cmd/Ctrl+Enter` 提交、`Esc` 取消，复用既有 `ReviewAnnotationBinding` 契约 |

### 1.3 范围

**在范围内**

- `apps/agent-web/src/components/session/preview/`：`CodePreview` 运行时分拆与重写（编辑器生命周期、选择状态机、ViewZone/Overlay 图层、装饰集合、批注面板）、`AnnotationList` 定位能力、`PreviewPane` 与 `ReviewPanel` 的 `sessionId` 及受控回调接线。`AnnotationPopup` **保留**给仍在使用的 `MarkdownPreview` / `HtmlPreview`，仅 `CodePreview` 不再引用。
- `apps/agent-web/src/lib/preview/`：Monaco 模型/视图状态 LRU、主题同步、选择范围归一化与相交匹配、批注长度上限等纯逻辑模块，以及 `types.ts` 内部组件契约补充。
- `apps/agent-web/src/index.css`：选区、批注行、Glyph 标记与行内批注区的主题化样式类。
- 既有测试基线的适配（`CodePreview.test.tsx` 等）；详细测试矩阵由「实现方案」节点给出。

**不在范围内**

- 服务端（agent-api / controller-api / cloud-controller）、GraphQL / OpenAPI / SSE 契约与数据库：本需求无服务端行为变化。
- `ReviewComment` / `ReviewAnchor` / `AnnotationBatch` 数据结构与评审状态机。
- Markdown / HTML 预览的批注交互（由 #767 等后续需求承接）。
- 移动端逐行批注（维持现有桌面端专属口径）。
- Monaco 富语言服务（TypeScript/CSS/HTML worker）、自定义语法高亮与 LSP。
- **领域模型变更**：本次只改变前端呈现与缓存生命周期，`ReviewComment` 锚点仍是「文件路径 + 起止行」，`SessionReview` 状态机、提交载荷校验、归属与权限均不变，故 `docs/knowledges/domain/**` 无影响、无需同步更新。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph App["agent-web（浏览器）"]
        Pane["PreviewPane / ReviewPanel<br/>（会话、文件、评审数据与受控回调）"]
        CP["CodePreview<br/>（编排容器）"]
        Sel["useAnnotationSelection<br/>行选择状态机"]
        Layer["useAnnotationLayer<br/>ViewZone 占位 + OverlayWidget 宿主"]
        Dec["useAnnotationDecorations<br/>装饰集合"]
        Theme["monaco-theme<br/>主题同步"]
        Store["MonacoModelStore<br/>model/viewState LRU"]
        UI["InlineAnnotationZone<br/>React Portal 内容"]
        List["AnnotationList / 批注列表"]
    end
    Monaco["monaco-editor 0.57<br/>editor / DiffEditor"]
    Pane --> CP
    CP --> Sel
    CP --> Layer
    CP --> Dec
    CP --> Theme
    CP --> Store
    Layer --> UI
    Sel -->|range| Layer
    Dec -->|selection / comments| Monaco
    Layer -->|changeViewZones: 垂直占位| Monaco
    Layer -->|overlay 几何 / 滚动同步| Monaco
    Theme -->|setTheme| Monaco
    Store -->|createModel / setValue| Monaco
    List -->|locate| Sel
    Pane -->|sessionId / comments / callbacks| CP
```

关键约束：Monaco 仍是唯一渲染宿主。**ViewZone 只负责垂直留白**（参与文档流、把后续代码向下推），**可交互的 React 内容放在 OverlayWidget 宿主层**（位于 `.view-lines` 之上、内容视口坐标系内），两者由同一 zone 几何同步驱动。React 不直接写入 Monaco 的代码层 DOM，事件、焦点与尺寸均由 Overlay 宿主独立治理。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端框架 | React 19 + TypeScript strict | 函数组件 + Hooks；Portal 承载行内面板 |
| 编辑器 | monaco-editor 0.57（editor core + basic-languages） | 现有懒加载 seam 不变；仅使用 editor API，不引入语言 worker |
| 样式 | Tailwind CSS v4 + 语义 Token | 选区/标记/面板使用 `--warning`、`--primary`、`--card`、`--border` 等 OKLCH Token |
| 状态 | React 局部状态 + 现有 Zustand 预览 Store | 行选择、面板草稿为组件局部状态；文件标签生命周期沿用预览 Store |
| 数据 | 既有 Apollo 查询与 GraphQL Codegen | 本需求不新增查询/变更 |
| 测试 | Vitest unit（jsdom）+ browser（真实 Chromium） | 纯逻辑单测 + ViewZone/交互浏览器级验证 |

### 2.3 模块划分

```mermaid
graph LR
    CP[CodePreview 编排] --> Life[useMonacoEditor 生命周期]
    CP --> Sele[useAnnotationSelection]
    CP --> Layer[useAnnotationLayer]
    CP --> Deco[useAnnotationDecorations]
    CP --> Panel[InlineAnnotationZone]
    Life --> Store[MonacoModelStore]
    Life --> Theme[monaco-theme]
    Layer --> Panel
    Sele --> Layer
    Sele --> Deco
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| `CodePreview`（编排层） | 解析 `mode` / diff / `readOnly` / `editable`；组合生命周期、选择、ViewZone、装饰与面板；维持既有 `AnnotationBatch` 回传与定位回执 | 不把交互状态放入编辑器创建依赖；对外 props 仅新增 `sessionId` |
| `useMonacoEditor` | 创建/销毁普通编辑器或 DiffEditor，保存/恢复 viewState，响应 `readOnly` 与主题，暴露统一的 `EditorHandle` | 创建依赖仅为文件身份与 `hasDiff`；`updateOptions` 替代重建；diff 绑定 modified editor |
| `useAnnotationSelection` | 维护 `idle / selecting / open` 状态机与 `{anchorLine, focusLine}`，只接受 Gutter/Glyph Margin 与工具栏入口 | 拖拽期间 window 级鼠标监听、边缘自动滚动、Shift 锚点、范围归一化、正文不触发 |
| `useAnnotationLayer` | 以 ViewZone 撑开垂直占位，以 OverlayWidget 承载 Portal 宿主；同步面板几何、裁切、滚动与高度；同一时刻仅一个活动面板 | `changeViewZones` + `onDomNodeTop` / `onComputedHeight`；`addOverlayWidget`；`layoutInfo` 对齐内容区宽度；ResizeObserver 防抖 |
| `InlineAnnotationZone` | 行范围标签、相交批注线程列表、编辑/删除、新增输入、快捷键与长度校验 | 纯 React + Portal；根节点隔离 `mousedown` / `pointerdown` / `keydown`；不直接操作 Monaco；提交经回调上抛 |
| `useAnnotationDecorations` | 选区高亮、已批注行与 Glyph 标记、悬停「+」、激活批注强调 | `createDecorationsCollection`；按行聚合；主题化 CSS 类 |
| `MonacoModelStore` | 按会话隔离的 model / viewState 缓存，LRU 淘汰与 `dispose` | URI 会话级命名空间；引用中的 model 不淘汰；内容相等跳过 `setValue` |
| `monaco-theme` | 读取 `documentElement` 主题并同步 `editor.setTheme` | `MutationObserver` 监听 class 变化；进程内单例 |

## 3. API 契约设计

### 3.1 GraphQL Schema

**无变更。** 本次不新增/修改 Query、Mutation、Subscription 与字段；评审批注仍使用既有 `SubmitSessionReviewInput.fileReviews`（`{file: ReviewComment[]}`）。

### 3.2 OpenAPI / WebSocket

**无变更。** 文件内容读取（OpenAPI）与用户级 SSE（`session_review_requested` / `session_review_updated` / `session_review` 相关载荷）不新增字段；行内批注的增删改在评审草稿内本地生效，提交时仍走既有 `submitSessionReview`。

### 3.3 事件与错误码

**无服务端事件与错误码变更。** 交互层新增前端诊断事件（`src/lib/logger.ts`，`debug` 级，不含批注正文）：

| 事件 | 载荷（脱敏） | 用途 |
|---|---|---|
| `preview.annotation.zone.open` | `sessionId`、`filePath`、`lineCount`、`commentCount` | 观察行内面板打开频率与规模 |
| `preview.annotation.zone.commit` | `sessionId`、`filePath`、`mode`（new/edit）、`bodyLength` | 观察提交路径与长度分布 |
| `preview.annotation.zone.fallback` | `sessionId`、`filePath`、`reason` | ViewZone 不可用降级告警 |
| `preview.model.evict` | `sessionId`、`filePath`、`cacheSize` | 观察缓存压力 |

### 3.4 组件内部契约

`CodePreviewProps` 在既有 `ReviewAnnotationBinding` 上扩展：

```ts
export interface CodePreviewProps extends ReviewAnnotationBinding {
  /** 会话标识：用于 model/viewState 会话级隔离（缺省 anonymous，仅测试/独立预览） */
  sessionId?: string;
  filePath: string;
  content: string;
  /** 传入字符串进入差异模式；null = 新建文件（仅 modified）；缺省 = 普通查看 */
  oldText?: string | null;
  focusLine?: number;
  truncated?: boolean;
  readOnly?: boolean;
  onConfirm?: (batch: AnnotationBatch) => void;
}
```

语义约束：

- `mode='review'`：批注恒开、无「批注模式」开关/「确认回传」/单文件总体意见；`onAddComment` / `onUpdateComment` / `onRemoveComment` / `onActivateComment` / `onLocateResult` 全部生效。
- `mode='preview'`：内部维护 `localComments`；`onConfirm` 仍输出 `AnnotationBatch`。
- `editable=false`：只读回看，行号槽不提供新增入口，可打开已有批注的行内只读面板；定位能力保留。
- `activeCommentId` 变化：定位到锚点行、居中滚动、高亮并展开该行行内面板；越界回执 `onLocateResult(id,'not-found')`。反向地，点击行内面板中的某条批注时通过 `onActivateComment(id)` 通知父级（评审模式用于同步列表选中态）；预览模式可忽略。
- `AnnotationList` 增加 `onActivate(comment)`（可选），用于预览模式从列表定位并展开行内面板。
- **长度契约**：新增 `MAX_ANNOTATION_BODY_LENGTH = 10_000`（`src/lib/preview/annotation-limits.ts`，与 `SessionReview.fileReviews` 服务端校验一致），对预览/评审两种模式、新增/编辑两类操作统一生效。校验基于 `trim()` 后的字符数；超限时就地展示计数与上限、阻止提交、不截断用户输入，也不清空草稿。

**接线范围（现状缺口）**：`ReviewPanel.ReviewFileContent` 目前只向 `CodePreview` 传 `onAddComment` / `onLocateResult`，需补齐 `sessionId`、`onUpdateComment(patch: ReviewCommentPatch)`、`onRemoveComment(id: string)`、`onActivateComment(id: string | null)`（分别复用现有 `updateReviewComment` / `removeReviewComment` / `setActiveCommentId` 处理链），否则行内编辑、删除与列表联动在评审模式无写回路径。`PreviewPane.FileTabContent` 向 `CodePreview` 传入已有 `sessionId`；预览模式的行内编辑/删除仍写回组件内部 `localComments`。

`AnnotationPopup` 仍被 `MarkdownPreview` / `HtmlPreview` 引用，本次保留不动；`CodePreview` 移除其 import 与渲染。

### 3.5 鉴权与多租户边界

- 本需求不新增数据读写路径，不改变现有 `SessionReview` 的 `userId` 归属与 `tenantId` 隔离口径。
- `sessionId` 仅作为**前端缓存分区键**，不构成任何安全边界；跨会话不可见性仍由服务端查询与权限校验保证。
- 批注正文只存在于浏览器内存与提交载荷中，不落入日志、URL 或本地持久化。

## 4. 数据模型

### 4.1 数据库

**无变更。** `SessionReview.fileReviews` 结构、校验规则（键域 ⊆ 文件集合、单文件 ≤100 条、总计 ≤500 条、正文 ≤10,000 字符、总载荷 ≤256 KiB）与索引均不变。

### 4.2 前端缓存与运行时状态

| 存储 | Key | Value | 容量/回收 | 说明 |
|---|---|---|---|---|
| `MonacoModelStore.models` | `${sessionId}:${filePath}` | `{ model, lastAccess, refCount }` | LRU 20；淘汰非引用项并 `dispose()` | URI 采用 `file:///sessions/{sessionId}/{path}`，避免 Monaco 全局 model 注册表撞名 |
| `MonacoModelStore.viewStates` | `${sessionId}:${filePath}:${viewMode}` | `editor.saveViewState()` | LRU 50 | `viewMode = view \| diff`，避免普通/差异视图互相污染滚动位置 |
| diff 模型 | 匿名（`inmemory://diff/...`） | original / modified model | 随编辑器卸载 `dispose` | 差异内容随标签 nonce 重建，不进入 LRU |
| `AnnotationSelection` | 组件实例 | `{ phase, anchorLine, focusLine }` | 单实例 | 范围由 `[min,max]` 归一化 |
| 行内草稿 | 组件实例 | `{ range, body, editingCommentId }` | 单实例 | 目标行/文件切换且草稿非空时先确认丢弃 |
| `draft`（评审批注） | 既有 ReviewPanel 草稿 | `ReviewComment[]` | 既有机制 | 本需求不改动 |

缓存行为约束：

- 取用 model 时先比较 `model.getValue() === content`，相等则跳过 `setValue`，避免重置撤销栈与光标。
- 被编辑器引用的 model（`refCount > 0`）不参与淘汰；淘汰前确保无编辑器持有。
- `resetCodePreviewModels()` 保留为测试辅助，清空并 `dispose()` 全部 model 与 viewState。
- 内容更新走 `setValue` 时不保留撤销历史（只读预览语义）；差异模式由标签 nonce 触发重建，不共享 model。

## 5. 关键机制设计

### 5.1 编辑器生命周期、内容同步与主题

编辑器创建依赖收敛为：文件身份（`sessionId + filePath`）、是否差异视图（`hasDiff`，布尔）。`oldText` 的具体取值变化不进入创建依赖；交互状态（`annotateEnabled`、`selectionEnabled`、`editable`、`comments`、`activeCommentId`）通过独立 effect / ref 驱动，均不重建编辑器。

```mermaid
sequenceDiagram
    participant CP as CodePreview
    participant Life as useMonacoEditor
    participant M as Monaco
    participant Theme as monaco-theme

    CP->>Life: mount(sessionId, filePath, hasDiff)
    Life->>M: create / createDiffEditor(theme, glyphMargin: true)
    Life->>M: restoreViewState(viewStates[key])
    Note over CP,Life: 开关批注模式 / 更新批注 / 切换 editable
    CP->>Life: 仅更新交互状态（不重建）
    Note over CP,Life: content / oldText 更新
    CP->>Life: 独立同步 effect（setValue / setModel，不重建宿主）
    Theme-->>M: html.dark 变化 → editor.setTheme('vs-dark' | 'vs')
    CP->>Life: unmount
    Life->>M: saveViewState → dispose editor（model 按缓存策略处理）
```

- **`readOnly` 策略**：普通编辑器经 `editor.updateOptions({ readOnly })` 更新；**差异编辑器保持既有恒只读语义**（`readOnly: true`），预览模式 `readOnly=false` 也不会把 DiffEditor 的 modified 侧变为可编辑。批注能力与内容只读解耦，仍由 `annotation` / `editable` 控制。
- **运行期 `content` 同步**：`content` 变化触发独立 effect，经 `MonacoModelStore.updateContent(sessionId, filePath, content)` 仅更新 model（相等则跳过 `setValue`），不重建编辑器、不覆盖 viewState。内容更新后立即用 `model.getLineCount()` 复核当前活动目标范围与 `activeCommentId` 锚点：越界时收起行内面板（或回执 `not-found` 并展示「位置已变化」），装饰集合按新行数收敛，不删除批注。
- **运行期 `oldText` 同步**：`hasDiff` 不变而 `oldText` 内容变化时，先 `dispose` 旧 original/modified 模型，再创建新模型并 `diffEditor.setModel`（触发 diff 重算），编辑器容器、选择与批注状态保留；`hasDiff` 在「普通 ↔ 差异」之间翻转属于视图类型变化，按创建依赖重建。`PreviewPane` 现有 `key={filePath:nonce}` 已覆盖多数差异切换场景。
- **主题**：`MutationObserver` 监听 `<html class>`，回调统一调用 `monaco.editor.setTheme`（全局生效），现有实例立即更新。
- **差异宿主**：只把 modified editor 作为批注宿主：Gutter、装饰、ViewZone/Overlay、`revealLineInCenter` 均绑定 `diffEditor.getModifiedEditor()`；original 侧不注册任何批注交互。

### 5.2 行选择状态机（仅 Gutter / Glyph Margin）

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Selecting: 行号槽 mousedown（可编辑批注）
    Selecting --> Selecting: window mousemove（左键按住）
    Selecting --> Open: window mouseup（范围归一化）
    Idle --> Open: Shift+点击（有锚点）/ 工具栏入口
    Idle --> Open: 点击已有批注 Glyph（含只读回看）
    Open --> Open: 切换目标行（草稿为空 / 确认丢弃）
    Open --> Open: 新增/编辑/删除批注后保持展开
    Open --> Idle: Esc / 目标锚点失效
    Selecting --> Idle: Esc / window blur / 取消
    Idle --> Idle: annotateEnabled=false（不响应 Gutter）
    Open --> Idle: annotateEnabled=false（草稿非空先确认丢弃）
    Selecting --> Idle: annotateEnabled=false
```

- **批注模式开关迁移**：`annotateEnabled` 由 true 变 false 时，`Selecting` 立即取消并清理临时监听，`Open` 收起活动面板；面板内草稿非空时先弹确认，确认后丢弃（`Esc` 语义为主动取消，直接丢弃）。整个迁移只改交互状态，**不重建编辑器、不重置滚动与光标**。重新开启模式不自动恢复面板，用户需重新点击行号槽或批注标记。只读回看（`editable=false`）下仍允许 `Idle → Open`（仅查看），但不允许进入 `Selecting`。
- **触发判定**：`onMouseDown` 的 `target.type ∈ {GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS, GUTTER_LINE_DECORATIONS}`，且当前允许批注（新增需要可编辑；已有批注 Glyph 在只读态也可打开）。
- **正文区域不做任何批注拦截**：点击、划选、复制、双击选词全部交还 Monaco 默认行为。
- **`Shift+点击`**：以最近一次锚点（单选/拖拽起点）为基准；无锚点时按单行选择处理。
- **拖拽收敛（窗口级监听）**：进入 `Selecting` 后在 `window` 上注册 `mousemove` / `mouseup`（capture 阶段），编辑器内的 `onMouseMove` 只作为补充；指针移出编辑器容器后仍能继续选择。指针靠近或超出内容视口上下边缘时，用 `requestAnimationFrame` 循环调用 `revealLine` 自动滚动，并把 `focusLine` 收敛到 `[1, lineCount]`。在窗口任意位置松手都会结束选择并注销监听；`window.blur`、`Esc`、`annotateEnabled=false` 或组件卸载同样强制清理，避免卡在 `Selecting`。
- **草稿放弃确认形态**：复用现有全局 `ConfirmDialog`（非行内二次确认），由 `CodePreview` 持有 `pendingSwitch` 目标并暂停切换；确认后执行目标切换或收起，取消则保持当前面板与焦点。选择前先保存编辑器焦点状态，弹窗关闭后按「是否仍展开」决定把焦点还给面板输入框或编辑器，避免与 Overlay 浮层层级冲突。
- **Glyph Margin** 需显式开启 `glyphMargin: true`；悬停「+」由「当前悬停行」单条装饰驱动（行号变化才更新），避免为每行常驻装饰。

### 5.3 行内面板：ViewZone 占位 + OverlayWidget 交互层

Monaco 0.57 中 `.view-zones` 位于 `.view-lines` 之下，仅用于占位留白且随内容区一起横向滚动。把 `<textarea>` / `<button>` 直接放进 `IViewZone.domNode` 会出现三类问题：点击/聚焦被上层代码层拦截；`keydown`（`Esc`、`Enter`、`Cmd/Ctrl+A`）冒泡被 Monaco 快捷键劫持；长行横向滚动时面板滚出视口。因此采用与 VS Code `ZoneWidget` 同构的双层结构：

| 层 | 载体 | 职责 |
|---|---|---|
| 垂直占位层 | `editor.changeViewZones` 的 `IViewZone` | 只放惰性 `domNode`（无交互），高度 = 面板高度，把后续代码向下推；通过 `onDomNodeTop` / `onComputedHeight` 上报几何 |
| 交互层 | `editor.addOverlayWidget` 宿主（位于内容视口、`.view-lines` 之上） | 承载 React Portal，固定为内容区宽度、不随横向滚动位移；`overflow: hidden` 裁切视口外内容 |

```mermaid
sequenceDiagram
    participant U as 用户
    participant Sel as 选择状态机
    participant Layer as useAnnotationLayer
    participant M as Monaco
    participant P as React Portal

    U->>Sel: 点击行号槽 / 点击 Glyph / 列表定位
    Sel->>Layer: target={startLine,endLine}
    Layer->>M: changeViewZones(addZone{afterLineNumber:endLine, domNode:占位, suppressMouseDown:true})
    M-->>Layer: onDomNodeTop(contentTop) / onComputedHeight(h)
    Layer->>M: addOverlayWidget(host)
    Layer->>P: createPortal(<InlineAnnotationZone/>, hostPanel)
    P-->>Layer: ResizeObserver 面板高度
    Layer->>M: zone.heightInPx = 面板高度 → layoutZone(zoneId)
    M-->>Layer: onDidScrollChange / onDidLayoutChange
    Layer->>P: 更新 top = contentTop - scrollTop，裁切/隐藏
    U->>P: 输入 + Cmd/Ctrl+Enter
    P->>Layer: onCommit(body)
    Layer->>P: 保持展开，刷新线程列表并清空输入
    U->>P: Esc
    P->>Layer: onCancel → 卸载 Portal + removeOverlayWidget + removeZone
```

- **几何**：`afterLineNumber = clamp(endLine, 1, lineCount)`；占位高度与面板高度一致。OverlayWidget 以 `getPosition: () => null` 注册并按绝对坐标定位：`top = zoneContentTop - editor.getScrollTop()`，`left/width = layoutInfo.contentLeft / contentWidth`；`onDomNodeTop`、`onDidScrollChange`、`onDidLayoutChange` 与窗口 resize 时重算。宿主层 `pointer-events: none`、`overflow: hidden`，面板自身恢复 `pointer-events: auto`。目标区域完全滚出视口时面板 `visibility: hidden`，部分可见时由宿主裁切；横向滚动只移动代码，不移动面板。
- **尺寸**：初始高度取测量值；`minHeight = 96px`，`maxHeight = min(400px, 50% 编辑器高度)`；超上限由面板内部滚动。测量变化 > 1px 才更新 `heightInPx` + `layoutZone`，防止 ResizeObserver 抖动。
- **事件与焦点隔离**：Portal 根节点通过 React 合成事件拦截 `onMouseDown` / `onPointerDown` / `onKeyDown` / `onKeyUp` 的冒泡（不 `preventDefault`，保留输入、选择与浏览器默认行为），`Esc` / `Cmd/Ctrl+Enter` 在面板内先处理；点击面板不移动编辑器光标，点击正文仍由 Monaco 接管。
- **锚点匹配契约**：
  - 目标范围归一化为 `[S,E]`；行内面板展示**与目标范围相交**（`comment.start ≤ E && comment.end ≥ S`）的全部批注，按 `startLine` 升序、同起点按 `createdAt` 升序排列，每条批注展示各自范围标签，顶部展示目标范围标签。
  - 行号槽选择 → 目标为选中范围 `[S,E]`，面板位于 `E` 下方。
  - 点击某行 Glyph → 目标为**所有起点为该行的批注范围的并集**（`[min(start), max(end)]`，起点均为该行）；无对应批注时退化为单行。面板位于并集末行下方，列出与并集相交的批注。
  - 批注列表 / `activeCommentId` → 目标为该条批注的精确锚点 `[start,end]`，面板位于 `end` 下方，并高亮该条。
  - 新增批注的锚点即当前目标 `[S,E]`；提交后**保持面板展开**，刷新线程列表并清空输入，不改变选择与滚动位置。`Esc`、关闭批注模式、锚点失效是仅有的收起路径。
- **唯一性**：同一编辑器最多一个活动面板；切换目标时复用同一占位与 Overlay 宿主，仅更新 `afterLineNumber`、高度与内容，避免闪烁。
- **降级**：若 `changeViewZones` / `addOverlayWidget` 不可用或抛错，记录 `preview.annotation.zone.fallback`，在编辑器下方渲染同内容的普通区块，保留全部批注能力；不回退到右上角浮窗。
- **卸载顺序**：先卸载 Portal 内容 → 移除 OverlayWidget → `removeZone` → 销毁编辑器；避免 React 在已移除的 DOM 上继续更新。

### 5.4 装饰集合

| 集合 | 覆盖内容 | 装饰选项 | 更新时机 |
|---|---|---|---|
| 选区集合 | 当前 `[startLine,endLine]` | `isWholeLine` + `className: zag-annotation-selection` + `linesDecorationsClassName` | 选择状态变化 |
| 批注集合 | 每条批注的 `startLine..endLine` | `isWholeLine` + `className: zag-annotation-line`；每条批注起始行加 `glyphMarginClassName: zag-annotation-glyph`；激活项用 `-active` 变体 | 批注列表、`activeCommentId` 变化 |
| 悬停集合 | 当前悬停行（仅可批注时） | `glyphMarginClassName: zag-annotation-add-glyph` | 指针跨行时更新（比较行号去重） |

- 使用 `editor.createDecorationsCollection()`（替代已弃用的 `deltaDecorations` 字符串 id 管理）；集合 `set()` 时 Monaco 内部做差量更新。
- 按行聚合批注（`Map<line, {count, active}>`）后合并连续同状态行，装饰数量与「被批注行数」成正比而非批注条数。
- **同一起始行多条批注**共用一个 Glyph（按起始行聚合，角标/`aria-label` 展示条数）；点击该 Glyph 按 §5.3 的并集规则展开，不再区分具体批注。激活批注的强调只作用于其自身原始范围，避免覆盖同起点其他批注的行高亮。
- 行内列表的「相交匹配」与装饰的「原始范围」相互独立：装饰忠实反映每条批注的锚点，列表负责把与目标范围相关的线程集中呈现。
- 焦点定位沿用现有 `zag-focus-highlight` / `zag-focus-marker` 语义，3s 后收敛为常驻标记；与批注集合互不覆盖。
- 不把批注正文写入 `hoverMessage`（Monaco 以 Markdown/HTML 渲染悬浮内容，存在注入面）；正文只在行内面板中以 React 文本节点渲染。

### 5.5 模型缓存与内容同步

```mermaid
flowchart TD
    A[getOrCreate(sessionId, filePath, content)] --> B{LRU 命中?}
    B -- 是 --> C[更新 lastAccess]
    C --> D{model.getValue() === content?}
    D -- 是 --> E[直接复用，不 setValue]
    D -- 否 --> F[model.setValue(content)]
    B -- 否 --> G[创建会话级 URI model]
    G --> H{超过上限 20?}
    H -- 是 --> I[淘汰最久未用且 refCount=0 的 model 并 dispose]
    H -- 否 --> J[写入缓存]
```

- URI 命名空间：`file:///sessions/{encodeURIComponent(sessionId)}/{normalizedPath}`；缺省会话使用 `file:///preview/{normalizedPath}`。路径前导斜杠归一化保留现有 `Uri.parse` 防错逻辑。
- `sessionId` 由 `PreviewPane`（已有）与 `ReviewPanel`（已有）下传，`CodePreview` 不再从 `filePath` 推断身份。
- 差异模式使用匿名 URI（`inmemory://diff/{sessionId}/{counter}/original|modified`），随编辑器卸载 `dispose`，不进入 LRU。
- 视图状态按 `viewMode` 区分，避免同一文件在普通与差异视图之间切换时恢复错误滚动位置。
- **运行期内容同步**：`content` 变化只更新 model（相等跳过 `setValue`）；更新后重新读取 `getLineCount()`，对活动目标范围与 `activeCommentId` 做越界复核，越界则收起面板 / 回执 `not-found` 并提示「位置已变化」，其余批注与草稿不受影响。
- **引用计数**：编辑器挂载时对会话 model `refCount++`，卸载时 `refCount--`；只有 `refCount=0` 的条目可被 LRU 淘汰，避免活动编辑器持有的 model 被 `dispose`。
- **长度校验**：新增与编辑批注统一使用 `MAX_ANNOTATION_BODY_LENGTH = 10_000`（与服务端一致），在预览/评审两种模式、提交与保存两条路径上校验 `trim()` 后长度；超限阻止提交并保留输入，不依赖服务端兜底。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 行内面板承载方式 | ViewZone 垂直占位 + OverlayWidget 交互层 | ViewZone.domNode 直接承载交互组件 / 编辑器外区块 | **A** | `.view-zones` 位于代码层下方且横向滚动，直接承载会导致点击/键盘被劫持、长行滚出视口；双层结构同时满足「原地占位」与「交互可靠」 |
| 新增批注触发点 | 仅 Gutter / Glyph Margin + 工具栏 | 保留正文点击 | **A** | 正文点击必须归还文本交互；Gutter 语义与 GitHub/VS Code 一致 |
| 锚点匹配规则 | 目标范围与批注范围相交匹配，Glyph 取同起点并集 | 精确范围匹配 / 仅末行匹配 | **A** | 多行与重叠批注场景下相交匹配不漏线程；同起点多条批注以并集给出稳定、可预期的展开范围 |
| 提交后面板状态 | 保持展开并刷新线程 | 提交后收起 | **A** | 与 PRD「原地连续批注」一致；收起仅由 `Esc`、关闭批注模式、锚点失效触发 |
| 关闭批注模式 | 收起面板 + 确认丢弃草稿，编辑器不重建 | 保留面板 / 重建编辑器 | **A** | 回到正常阅读态且不打断阅读；滚动与光标完整保留 |
| 差异编辑器只读 | 恒 `readOnly: true` | 跟随 `readOnly` prop | **A** | 保持现有「差异对比只读」语义，避免预览模式 modified 侧意外可编辑；批注能力独立 |
| 活动面板数量 | 单活动面板 | 每个已批注行常驻面板 | **A** | 常驻面板会改变文件布局并增加测量成本；用 Glyph + 行高亮保留「可见性」 |
| 已有批注的呈现 | 在目标行面板内展示相交线程 | 每条批注各开面板 | **A** | 同一区域多条批注集中呈现，编辑/删除更直观，也避免面板堆叠 |
| 草稿生命周期 | 目标/文件切换时确认丢弃 | 跨文件持久化草稿 | **A** | 保持运行时状态简单；确认机制覆盖误丢，符合 PRD 边界口径 |
| 装饰 API | `createDecorationsCollection` | 旧 `deltaDecorations` | **A** | 0.57 下非弃用、天然差量、无需维护字符串 id 数组 |
| 主题实现 | 内置 `vs` / `vs-dark` + 即时 `setTheme` | 自定义 Token 主题 | **A** | 与现状一致、风险低；语义化自定义主题留待设计系统统一时再做 |
| 浮层正文注入 | 不写入 `hoverMessage` | 悬浮展示批注正文 | **A** | 避免 Markdown/HTML 渲染注入面；正文统一走 React 安全渲染 |
| model 缓存键 | `${sessionId}:${filePath}` + 会话级 URI | 仅 `filePath` | **A** | 同时修复键冲突与 Monaco 全局注册表撞名 |
| 内容同步 | 相等跳过 `setValue` | 每次无条件 `setValue` | **A** | 保留撤销栈与光标/滚动稳定 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | monaco-editor 0.57 `IViewZone` / `changeViewZones` / `layoutZone` / `addOverlayWidget` / `createDecorationsCollection` / `setTheme` | 现有懒加载 seam 与版本不变，不新增依赖包 |
| 依赖 | React 19 `createPortal` | 行内面板内容由 React 渲染，Monaco 仅提供 Overlay 宿主节点 |
| 依赖 | `--warning` / `--primary` / `--card` / `--border` 语义 Token | 深浅色主题一致；禁止硬编码颜色 |
| 约束 | 编辑器仅 editor core + basic-languages | 不引入富语言 worker；`CodePreview` 需保持可懒加载 |
| 约束 | 交互状态不得进入编辑器创建依赖 | 防止模式切换重建；`content` / `oldText` 走独立同步 effect；回归需覆盖 diff 场景 |
| 约束 | 行内面板与批注正文不得使用 `dangerouslySetInnerHTML` | 纯文本渲染 |
| 约束 | 移动端行为不变 | `PreviewPane` 现有移动端拦截逻辑保留 |
| 风险 | ViewZone 高度测量抖动 | 以 1px 阈值 + 高度上限 + 单面板约束收敛 |
| 风险 | DiffEditor 的面板在 original/modified 之间的归属 | 统一绑定 modified editor；original 只读、零交互 |
| 风险 | Portal 卸载晚于编辑器销毁 | 明确卸载顺序，并在销毁前置空 Overlay 宿主 |
| 风险 | Overlay 与代码层事件竞争 | 面板根节点阻断鼠标/键盘冒泡；`Esc`/快捷键在面板内优先处理 |
| 风险 | 拖拽指针移出容器导致状态卡死 | 选择期间使用 window 级 `mousemove`/`mouseup`，并覆盖 blur/卸载清理 |

## 7. 非功能需求

### 7.1 性能

- 开关批注模式、切换 `editable`、批注增删改：不触发编辑器重建，交互不产生 diff 重算。
- 行号槽触发到面板可见：常规文件 ≤ 100ms；高度更新按帧合并，避免连续 `layoutZone`。
- 滚动与布局变化只更新 Overlay 的 `top` / 裁切状态，不重建 Portal、不重新挂载编辑器。
- `content` 变化仅同步 model，不重建编辑器；大文件滚动不因批注数量线性劣化。
- 装饰更新仅在选区或批注集合变化时执行；按行聚合后复杂度为 O(被批注行数)。
- 缓存上限（model 20 / viewState 50）保证长时间多会话使用内存有界。

### 7.2 安全

- 批注正文、文件内容不写入日志；诊断事件仅记录长度与数量。
- 行内面板纯文本渲染；不使用 `hoverMessage` 承载用户正文。
- 不新增跨会话数据访问；`sessionId` 只作本地缓存分区，权限仍由服务端裁决。
- 不引入 `eval` / 动态 HTML / 外部资源加载。

### 7.3 可观测性

- 复用 `src/lib/logger.ts`（`DEV` 或 `VITE_LOG_LEVEL` 开启，生产默认静默），事件见 §3.3。
- ViewZone 降级、缓存淘汰以 `debug` / `warn` 级记录，便于定位浏览器差异与内存压力。
- 不新增服务端指标；评审提交成功率沿用现有服务端观测。

### 7.4 可访问性与兼容性

- 行内面板使用 `role="region"` + `aria-label`（含行范围），输入框有可读标签；聚焦只发生在用户显式触发（行号槽、工具栏、列表定位）时。
- `Esc` 收起后焦点回到编辑器；编辑已有批注时 `Esc` 先退出编辑态。
- 快捷键在输入法组合（`isComposing`）期间不触发提交。
- 支持 Chrome / Edge / Safari / Firefox 最近两个大版本；不支持时降级为编辑器下方区块。
- 窄屏与移动端维持既有降级口径。

## 8. 验收标准与验证口径

- [ ] PRD 与提案评审通过，`contracts/` 无变更结论被确认。
- [ ] 领域模型影响评估为「无影响」并经评审确认。
- [ ] 行内面板以 ViewZone 垂直占位 + OverlayWidget 交互层原地展开，容器不撑大、不遮挡代码、随滚动联动、不随横向滚动漂移，高度自适应且不抖动。
- [ ] 面板内输入、按钮、快捷键盘事件不被 Monaco 劫持；点击面板不移动代码光标，点击正文仍可正常选中/复制。
- [ ] 正文点击/划选/复制不触发批注；行号槽点击、拖拽（含移出容器后松手）、Shift 连选与键盘入口可用。
- [ ] 选区、已批注行、同起点多批注的 Glyph 聚合与激活批注装饰清晰且主题化；列表点击可定位并展开。
- [ ] 多行/重叠批注按「目标范围相交」展示各线程及其自身范围；点击起始行 Glyph 按同起点并集展开，行为可预期。
- [ ] 行内支持查看/编辑/删除批注，`Cmd/Ctrl+Enter` 提交、`Esc` 取消，输入法组合不误提交；提交后面板保持展开。
- [ ] 关闭批注模式收起面板（非空草稿先确认），不重建编辑器、不丢滚动与光标；只读回看与可编辑分支语义清晰。
- [ ] 运行期 `content` / `oldText` 更新不重建宿主；目标行失效时收起面板并提示「位置已变化」；DiffEditor 恒只读。
- [ ] 新增/编辑批注统一执行 10,000 字符上限校验，预览与评审一致，超限保留输入并阻止提交。
- [ ] `ReviewPanel` 已接通 `sessionId` 与 `onUpdateComment` / `onRemoveComment` / `onActivateComment`，评审模式行内编辑/删除可写回草稿。
- [ ] 开关批注模式不重建编辑器，diff 状态与滚动位置保留；主题切换即时生效。
- [ ] 多会话同名文件 model/viewState 隔离；LRU 淘汰可回收，长时间使用内存有界。
- [ ] 只读/终态评审仅可查看与定位，不提供新增入口。
- [ ] L2 浏览器测试覆盖 ViewZone/Overlay 几何、Gutter 选择、装饰、快捷键与主题；纯逻辑单测覆盖范围归一化、相交匹配与 LRU；E2E 仅保留 ≤1 条黄金路径（详细测试矩阵由「实现方案」节点给出）。

## 9. 相关文档

- 关联 PRD：[[../../product/draft/20261214-monaco-inline-annotation.md]]
- 需求 Issue：[#766](https://github.com/Deliay/z-agent-gear/issues/766) / 父 Issue [#756](https://github.com/Deliay/z-agent-gear/issues/756)
- 既有提案：[[20261105-feat-session-interaction-content-preview.md]]、[[20261214-feat-review-experience-polish.md]]
- 前端规范：[[../frontend-rules.md]]、[[../frontend-testing-architecture.md]]
- UI/UX 规范：[[../ui-ux-standards.md]]
- 领域模型：[[../../knowledges/domain/00-领域模型库-索引.md]]（本次无变更）
