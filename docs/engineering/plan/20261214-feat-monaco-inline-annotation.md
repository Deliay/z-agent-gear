---
description: 代码编辑器内联批注体验升级（Issue #766）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：agent-web CodePreview 运行时分拆（Monaco 生命周期、Gutter 选择状态机、ViewZone 垂直占位 + OverlayWidget 交互层、装饰集合、InlineAnnotationZone）、会话级 model/viewState LRU 与主题同步、PreviewPane/ReviewPanel 的 sessionId 与受控回调接线、AnnotationList 定位能力、语义化样式；含 F1~F29 代码事实、D1~D18 计划期裁决、T-MIA*/API-MIA*/E2E-MIA1 测试矩阵、零迁移与单前端上线单
type: Permanent
---

# 代码编辑器内联批注体验升级 - 实现计划

**功能名称**：代码编辑器内联批注体验升级（Issue #766）
**关联提案**：[[../proposals/20261214-feat-monaco-inline-annotation.md]]
**关联 PRD**：[[../../product/draft/20261214-monaco-inline-annotation.md]]
**计划版本**：v1.1（返工修订：补齐 focusLine 3s 高亮、DiffEditor #481 首个差异块聚焦、预览模式总体意见三项既有能力；修正 D2 兜底公式与 DiffEditor 运行期 content 同步；统一缺省 sessionId URI 与上线零漂移白名单）
**创建日期**：2026-12-14
**feat-branch**：`feature/20261214-monaco-inline-annotation`
**主 PR**：[Deliay/z-agent-gear#822](https://github.com/Deliay/z-agent-gear/pull/822)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：无影响。本计划不新增/修改限界上下文、聚合、字段、状态机、权限与对外契约；上游结论见提案 §1.3 与 PRD §5.3。实现期按 §4.2 逐条核对 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`，无偏差则 PR 描述注明「已核对，无回写」。

> 本计划是 [[../proposals/20261214-feat-monaco-inline-annotation.md]]（技术方案，评审**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **审核待确认事项处置**：上轮审核的 4 项非阻断建议在本计划逐条裁决（详见 §8.2）——① 未提交草稿的确认范围收窄为「同文件内切换目标行 / 关闭批注模式」，切换文件/标签直接丢弃（D1；默认按①，若人类最终确认改选②则按备选任务补父级 `onDraftDirtyChange` 守卫）；② `onDomNodeTop` 入参已是视口相对坐标，直接用于 Overlay 定位、不再二次减 `scrollTop`（D2）；DiffEditor 先 `setModel(next)`/`setModel(null)` 解绑再 `dispose` 旧模型（D3）；③ `Esc`/关闭面板同步 `onActivateComment(null)`，避免同一批注重复展开失效（D4）；④ PRD 两处可选文案微调不在本计划代码范围，转人类最终确认节点决定是否执行。
>
> **本轮返工修订**：① API spec 修正 `respondFileReads` 的 `sizeBytes` 夹具、`INPUT_OBJECT` 的 `inputFields` 查询、DB `fileReviews` 的 `null/undefined` 口径与独立 PENDING 顺序（API-MIA2/6/7/10）；② 本计划补齐 `focusLine` 3s `zag-focus-highlight`→`zag-focus-marker` 独立装饰、DiffEditor `#481` `onDidUpdateDiff` 首个差异块与 `focusLine` 优先、预览模式 `code-summary` 总体意见与 `AnnotationBatch.summary` 回传；③ 修正 D2 兜底公式为 `getTopForLineNumber(afterLineNumber) + lineHeight - getScrollTop()`，并明确 `onDomNodeTop` 缓存值为唯一权威；④ 补齐 `hasDiff=true` 时运行期 `content` 直接同步 diff `modified` 模型（相等跳过）；⑤ 缺省 `sessionId` 由 store 统一生成 `file:///preview/{path}`；⑥ 上线零漂移白名单补 `tests/api` 与 `tests/e2e` 文件。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下四组改动：

1. **编辑器运行时解耦（frontend / agent-web）**：把 `CodePreview` 拆为编排层 + `useMonacoEditor` + 选择/图层/装饰 hooks；编辑器创建依赖收敛为 `sessionId + filePath + hasDiff`，`annotate` / `editable` / `comments` / `activeCommentId` / `content` / `oldText` 均不重建编辑器；`readOnly` 走 `updateOptions`，主题经 `setTheme` 即时生效，DiffEditor 恒只读且只绑定 modified 侧。
2. **原地行内批注（frontend / agent-web）**：Gutter/Glyph 唯一新增触发点、窗口级拖拽与 Shift 连选、ViewZone 垂直占位 + OverlayWidget 交互层、`InlineAnnotationZone` 行内查看/编辑/删除/新增、提交后保持展开、`Esc`/模式关闭/锚点失效收起、目标范围相交匹配与同起点 Glyph 并集。
3. **数据接线与缓存治理（frontend / agent-web）**：`PreviewPane` / `ReviewPanel` 补 `sessionId` 与 `onUpdateComment` / `onRemoveComment` / `onActivateComment`；`MonacoModelStore` 以 `${sessionId}:${filePath}`（model）与 `+viewMode`（viewState）隔离，LRU 20/50 + 引用计数 + `dispose`，内容相等跳过 `setValue`；`AnnotationList` 支持点击定位。
4. **质量防线与上线（qa / infra）**：纯逻辑单测、jsdom seam 组件测试、真实 Chromium 几何/交互测试、独立 API 集成回归 spec、1 条全栈黄金路径；零迁移、零环境变量、单前端发布与回滚。

### 1.2 在范围

- `apps/agent-web/src/components/session/preview/`：`CodePreview` 重写与运行时 hooks/组件拆分，`AnnotationList` 定位，`PreviewPane` / `ReviewPanel` 接线。
- `apps/agent-web/src/lib/preview/`：model/viewState LRU、主题同步、范围归一化/相交/并集、选择状态机、装饰聚合、长度上限等纯逻辑与内部契约。
- `apps/agent-web/src/index.css`：选区、已批注行、Glyph 标记、Overlay 宿主与行内面板的主题化样式。
- `apps/agent-web/src/**/__tests__/**`：新增/改写 unit 与 browser 测试。
- `tests/api/src/agent-api/monaco-inline-annotation*.ts`：后端零改动前提下的消费面回归契约（独立 spec 见 [[20261214-feat-monaco-inline-annotation-api-spec.md]]）。
- `tests/e2e/src/session-preview.spec.ts`：追加 1 条代码内联批注黄金路径。
- PRD §3.5 行 221 与提案 §4.2 行 207 / §6.1 行 374 的一处口径对齐（D1，仅文档措辞，不改变产品能力范围；默认按①，待人类最终确认节点确认，若改选②则补父级脏状态守卫）。

### 1.3 不在范围

（承接提案 §1.3 与 PRD §5.2）

- 服务端行为、GraphQL / OpenAPI / SSE 契约、数据库与迁移：本需求零变更（§3.1 / §3.2）。
- `ReviewComment` / `ReviewAnchor` / `AnnotationBatch` 数据结构与评审状态机、提交载荷校验、归属与租户隔离。
- `MarkdownPreview` / `HtmlPreview` 的批注交互；`AnnotationPopup` 保留给二者，仅 `CodePreview` 不再引用。
- 移动端逐行批注（维持桌面端专属口径）与 `PreviewPane` 移动端拦截文案之外的移动端布局。
- Monaco 富语言服务（TypeScript/CSS/HTML worker）、自定义语法高亮、LSP。
- 新增 npm 依赖、新服务、新端口、新 Redis 频道、新数据库索引。
- `servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动（理由见 §3.2）。
- 领域模型文档变更：本次仅前端呈现与缓存生命周期，无领域概念/契约变化（§4.2）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 基线核对<br/>主 PR #822 HEAD 2c178f2c<br/>零契约/零后端确认]
    P1[Phase 1 纯逻辑层先红<br/>annotation-range / limits / selection<br/>decorations / model-store / theme<br/>T-MIA1~6]
    P2[Phase 2 编辑器生命周期<br/>useMonacoEditor + MonacoModelStore<br/>content/oldText/readOnly/theme 独立同步<br/>T-MIA-WEB1/9/10/11/12]
    P3[Phase 3 选择与装饰<br/>useAnnotationSelection + useAnnotationDecorations<br/>Gutter/Glyph/拖拽/Shift<br/>T-MIA-WEB2/3/5]
    P4[Phase 4 行内图层<br/>useAnnotationLayer + InlineAnnotationZone<br/>ViewZone 占位 + OverlayWidget<br/>T-MIA-WEB4/13/14/20]
    P5[Phase 5 面板闭环与草稿<br/>提交/编辑/删除/快捷键/确认/焦点<br/>T-MIA-WEB6/7/8/15/19]
    P6[Phase 6 父级接线<br/>PreviewPane sessionId<br/>ReviewPanel callbacks<br/>AnnotationList onActivate<br/>T-MIA-WEB16~18]
    P7[Phase 7 真实浏览器与全栈<br/>T-MIA-WEB-B1~B4 + E2E-MIA1]
    P8[Phase 8 回归与文档收口<br/>API-MIA1~10 + PRD/提案口径 + 领域模型核对]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
    P7 --> P8
```

- **Phase 0 是硬前置**：确认主 PR #822 的 HEAD 与本计划代码事实基线一致；确认 `contracts/` 与五个后端/`admin-web` 零改动；不满足则先更新本计划 §8.1 再开发。
- **Phase 1 先行**：范围归一化/相交/并集、长度上限、选择状态机、装饰聚合、LRU、主题同步均为纯函数或可注入侧效应的模块，先写单测再实现；后续组件只接线，不内嵌规则。
- **Phase 2 / 3 可并行**：生命周期改造与选择/装饰互不依赖，但都依赖 Phase 1 的纯逻辑。
- **Phase 4 依赖 Phase 2 + 3**：ViewZone/Overlay 需要稳定 `EditorHandle` 与选择结果；**Phase 4 完成前不得删除旧 `AnnotationPopup` 渲染路径**，避免中间态不可用。
- **Phase 5 依赖 Phase 4**：行内面板闭环以图层宿主为容器；草稿确认复用全局 `ConfirmDialog`。
- **Phase 6 可与 Phase 5 并行**：父级接线只补 props 与回调，不改变面板行为；但 `ReviewPanel` 的编辑/删除写回必须在 Phase 5 的 `InlineAnnotationZone` 回调稳定后联调。
- **Phase 7 依赖 Phase 6**：真实 Chromium 与 E2E 必须跑在完整接线后；E2E 只加 1 条代码路径，不改既有用例语义。
- **Phase 8 收口**：API spec 为后端零改动回归；PRD/提案口径对齐与领域模型核对在同一 PR 完成。
- **发布顺序**：仅 `agent-web` 单端发布，无后端先后依赖；回滚见 §7.2。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 结论与依据 |
|---|---|---|
| `contracts/agent-session.graphql` | **零改动** | 评审批注仍使用既有 `SubmitSessionReviewInput.fileReviews`（`{file: ReviewComment[]}`），无新字段/新 mutation；`SessionFileContent` 与 `SessionReview` 选择集不变。提案 §3.1。 |
| `contracts/agent-session.openapi.yaml` | **零改动** | 文件内容读取与用户级 SSE 载荷不变；行内批注只在浏览器草稿内生效，提交仍走 `submitSessionReview`。提案 §3.2。 |
| `contracts/observability.md` | **零改动** | 新增诊断事件只走前端 `src/lib/logger.ts`，不进入服务端日志契约；不新增字段/频道。提案 §3.3。 |
| `apps/agent-web/codegen.ts` / `apps/admin-web/codegen.ts` | **零改动** | 无契约变更，`generated/*.ts` 不重新生成；仍执行 `graphql:check` 作为零漂移门禁。 |

> 实现期硬约束：**不允许为了让前端选择集通过而改契约或后端**。若发现必须改契约，停止实现并回到产品/技术方案评审（本需求明确零服务端行为变化）。

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 行内批注是前端草稿态；文件内容仍经 `sessionFileContent`（`fs:read-file` relay），提交仍经 `submitSessionReview` 与既有 `validateReviewSubmission`（`SESSION_REVIEW_MAX_TEXT_CHARS = 10_000`、单文件 100、总计 500、总载荷 256 KiB）。无需新 resolver/字段/校验。 |
| `servers/admin-api` | **零改动** | 管理后台无会话评审/代码预览写入面；本需求不触达 admin-only 集合。 |
| `servers/controller-api` | **零改动** | 复用既有 `session:command` / `fs:read-file` relay；无新命令、无协议字段、无版本判断。 |
| `servers/cloud-controller` | **零改动** | 与云主机/工作负载生命周期无关。 |
| `packages/agent-controller` | **零改动** | 文件读取与 MCP relay 协议不变；行内批注不新增 controller 侧能力。 |

> 后端「零改动」的**唯一新增交付物**是 `tests/api` 回归契约（§3.5），用于锁定前端新消费面依赖的既有字段/上限/隔离语义；不修改任何 `servers/**` 源码。

### 3.3 frontend

#### agent-web

**纯逻辑层（`apps/agent-web/src/lib/preview/`）**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `annotation-range.ts` | 新增 | `LineRange`；`normalizeLineRange(anchorLine, focusLine)`（正反拖拽归一化）；`clampLineRange(range, lineCount)`；`rangesIntersect(target, commentAnchor)`（`comment.start ≤ target.end && comment.end ≥ target.start`）；`sortIntersectingComments(comments, target)`（按 `startLine` 升序、同起点按 `createdAt` 升序）；`unionStartLineRange(comments, line)`（同起点 Glyph 并集，无批注退化为单行）。**禁止**组件内复制这些规则。 | 提案 §5.3 锚点匹配契约 |
| `annotation-selection.ts` | 新增 | 纯状态机：`idle / selecting / open`、`{ anchorLine, focusLine }`、动作（gutter-down / drag-move / drag-end / shift-click / glyph-open / locate / toolbar / esc / blur / annotate-off）；导出 reducer 与初始态，组件只负责事件采集。 | 提案 §5.2 状态机 |
| `annotation-decorations.ts` | 新增 | 按行聚合批注（`Map<line, {count, active}>`）、合并连续同状态行、同起点 Glyph 聚合、选区/激活项装饰描述；输出与 Monaco `IModelDeltaDecoration` 同构的普通对象，便于单测。 | 提案 §5.4 |
| `annotation-limits.ts` | 新增 | `MAX_ANNOTATION_BODY_LENGTH = 10_000`；`validateAnnotationBody(body)`：基于 `[...body.trim()].length`（码点）返回 `{ ok, length, limit }`，超限不截断、不清空；与 `session-review-validation.ts` 的 `SESSION_REVIEW_MAX_TEXT_CHARS` 对齐。 | 提案 §3.4 / §5.5；F21 |
| `monaco-model-store.ts` | 新增 | 会话级 model/viewState LRU：`getOrCreateModel(sessionId \| undefined, filePath, content, language)`、`updateContent(...)`（相等跳过 `setValue`）、`acquire/release` 引用计数、`getViewState/setViewState`（key 含 `viewMode`）、`evict`（仅 `refCount=0`）、`resetMonacoModelStore()`（清空并 `dispose`）；**缺省/空串 `sessionId` 统一生成 `file:///preview/{normalizedPath}`，非空生成 `file:///sessions/{encodeURIComponent(sessionId)}/{normalizedPath}`**；viewState key 缺省会话同理用 `preview` 前缀。 | 提案 §4.2 / §5.5；D18 |
| `monaco-theme.ts` | 新增 | `monacoThemeName()`（`html.dark` → `vs-dark` / `vs`）；`syncMonacoTheme(monaco)` 进程内单例 `MutationObserver`，class 变化调用 `monaco.editor.setTheme` 并通知订阅者；返回解除订阅函数，最后一个订阅者释放时 `disconnect`。 | 提案 §5.1 / §7.4 |
| `types.ts` | 修改 | 补内部契约：`LineRange` 复用、`AnnotationTargetSource = 'gutter' \| 'glyph' \| 'locate' \| 'toolbar'`、`AnnotationTarget`、`AnnotationDraft`；`ReviewAnnotationBinding` 保持不动。**不新增服务端字段**。 | 提案 §3.4 |

**组件与 hooks（`apps/agent-web/src/components/session/preview/`）**

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `useMonacoEditor.ts` | 新增 | 统一创建/销毁普通编辑器或 DiffEditor；创建依赖仅 `sessionId + filePath + hasDiff`（`hasDiff = oldText !== undefined`，`oldText=null` 表示新建文件：DiffEditor original 为空串）；`glyphMargin: true`；恢复/保存 viewState；`readOnly` 走 `updateOptions`；DiffEditor 恒只读且只暴露 modified editor；主题经 `syncMonacoTheme`；暴露 `EditorHandle { monaco, editor, diffEditor?, hasDiff, getLineCount, syncContent, replaceDiffModels, dispose }`。**运行期 `content` 同步**：普通编辑器走 `MonacoModelStore.updateContent`（相等跳过）；`hasDiff=true` 时直接比较 `modified.getValue() !== content` 后 `modified.setValue(content)`，不写 LRU、不重建宿主，并在更新后触发 `getLineCount()` 复核；**`oldText` 变化**走 `replaceDiffModels`（D3）且保留滚动/选择/批注。**不得把交互状态放入创建依赖**；DiffEditor 的 `onDidUpdateDiff` 订阅随宿主 dispose 解除。 | 提案 §5.1；F2/F7/F12；D16 |
| `useAnnotationSelection.ts` | 新增 | 消费 `annotation-selection` reducer；只绑定 Gutter/Glyph Margin 的 `onMouseDown`；进入 selecting 后在 `window` capture 阶段注册 `mousemove`/`mouseup`；用 `editor.getTargetAtClientPoint` 解析行并 clamp 到 `[1, lineCount]`；`rAF` 边缘自动滚动；`window.blur` / `Esc` / 批注模式关闭 / 卸载强制清理；`Shift+点击` 以最近锚点为基准。正文区域零拦截。 | 提案 §5.2；F3 |
| `useAnnotationDecorations.ts` | 新增 | 用 `editor.createDecorationsCollection()` 应用选区集合、批注集合、悬停「+」集合、激活强调与**焦点定位集合**；`focusLine` 定位后先以 `zag-focus-highlight` 高亮，3s 后收敛为 `zag-focus-marker` 常驻（沿用既有语义，见 F26）；焦点集合与批注集合**互不覆盖**，各自独立 collection；按行聚合后 `set()`；仅当选择/批注/激活/悬停行变化时更新；不写 `hoverMessage` 正文。 | 提案 §5.4；F26 |
| `useAnnotationLayer.ts` | 新增 | 同一编辑器最多一个活动面板：`changeViewZones` 添加 `afterLineNumber = clamp(endLine,1,lineCount)` 的惰性占位（`suppressMouseDown: true`，`onDomNodeTop` / `onComputedHeight` 上报几何）；`addOverlayWidget({ getId, getDomNode, getPosition: () => null })` 宿主承载 Portal，设置 `top/left/width` 后调用 `layoutOverlayWidget`；`top` 直接使用 `onDomNodeTop` 入参（D2），`left/width` 取 `layoutInfo.contentLeft/contentWidth`；滚动/布局变化重算，越界 `visibility:hidden`，部分可见由宿主 `overflow:hidden` 裁切；高度变化 >1px 才 `layoutZone`；`changeViewZones`/`addOverlayWidget` 抛错时返回 `fallback=true` 并记录 `preview.annotation.zone.fallback`；卸载顺序：Portal → `removeOverlayWidget` → `removeZone` → 编辑器。 | 提案 §5.3 / §5.5；D2 |
| `InlineAnnotationZone.tsx` | 新增 | 受控行内面板（草稿由 `CodePreview` 持有）：`role="region"` + `aria-label`（含行范围）；顶部范围标签与收起按钮；相交批注列表（各自范围、正文、时间、编辑/删除；只读态隐藏编辑/删除）；新增输入区（空内容禁用提交、`Cmd/Ctrl+Enter` 提交、`isComposing` 不提交、长度计数与超限提示、输入内容不丢）；编辑态第一次 `Esc` 退出编辑、第二次收起；提交/保存前统一 `body.trim()`（空则拒绝，草稿原文保留但计数按 trim 后）；根节点拦截 `mousedown`/`pointerdown`/`keydown`/`keyup` 冒泡但不 `preventDefault`；`ResizeObserver` 上报高度（无 `ResizeObserver` 时用 `offsetHeight` 兜底）。纯文本渲染，禁 `dangerouslySetInnerHTML`。 | 提案 §5.3 / §7.4；F21 |
| `CodePreview.tsx` | 修改（重写编排层，**逐项承接既有能力**） | 保留 `CodePreviewProps` 既有语义并新增 `sessionId?: string`（**不赋默认值，原样传 store，由 store 统一缺省 URI**，D18）；组合 `useMonacoEditor` / `useAnnotationSelection` / `useAnnotationLayer` / `useAnnotationDecorations` / `InlineAnnotationZone`；`content` 变化由独立 effect 调 `syncContent`（普通走 store、diff 直接改 modified），`oldText` 变化调 `replaceDiffModels`；**保留 `focusLine` 定位与 3s `zag-focus-highlight` → `zag-focus-marker`**（独立焦点集合，与批注集合互不覆盖）；**保留 DiffEditor `#481` 行为**：`setModel` 后若给定 `focusLine` 先 `revealLineInCenter(focusLine)`（无则等差异完成），`onDidUpdateDiff` 到达后用 `focusLine ?? changes[0]?.modifiedStartLineNumber` 定位，有 `focusLine` 时不回退到首块；**保留预览模式底部总体意见输入 `data-testid="code-summary"` 与 `AnnotationBatch.summary` 回传**（仅预览模式、`annotate` 开启时渲染）；预览模式保留「批注模式」开关与「确认回传」；评审模式批注恒开、无开关/无确认/无单文件总体意见；新增工具栏「为所选行添加批注」（可编辑时可用，选区取当前光标行或正文选区）；`editable=false` 只读回看：可打开已有行内面板、可定位、无新增入口；`activeCommentId` → 精确定位并展开、越界回执 `not-found`；行内点击批注 → `onActivateComment(id)`，`Esc`/收起 → `onActivateComment(null)`；草稿确认复用 `ConfirmDialog`（D1）；长度校验统一 `annotation-limits`；`resetCodePreviewModels()` 保留并委托 `resetMonacoModelStore()`。**移除 `AnnotationPopup` 的 import 与渲染**。 | 提案 §3.4 / §5.1~§5.5；F1/F4/F8/F9/F11/F26 |
| `AnnotationList.tsx` | 修改 | 新增可选 `onActivate?: (comment: ReviewComment) => void`；提供时正文/锚点可点击（`button` 语义）回调定位；`onRemove` 保持必填。预览模式底部列表点击后由 `CodePreview` 打开对应行内面板。 | 提案 §3.4 |
| `PreviewPane.tsx` | 修改 | `FileTabContent` 已有 `sessionId`，向 `CodePreview` 透传 `sessionId={sessionId}`；其余 props 不变；移动端拦截文案不动。 | F8；提案 §3.4 |
| `ReviewPanel.tsx` | 修改 | `ReviewFileContent` 增 `sessionId`、`onUpdateComment`、`onRemoveComment`、`onActivateComment` 并透传 `CodePreview`；`ReviewPanel` 传入 `sessionId={sessionId}`、`onUpdateComment={(patch)=>updateReviewComment(reviewId, files, activeFile, patch.id, patch.body)}`、`onRemoveComment={(id)=>removeReviewComment(...)}`、`onActivateComment={setActiveCommentId}`；文件切换处已有的 `setActiveCommentId(null)` 保留；Markdown/HTML 分支保持原 props。 | F9/F10；提案 §3.4 |
| `apps/agent-web/src/index.css` | 修改 | 新增 `.zag-annotation-selection`、`.zag-annotation-line`、`.zag-annotation-glyph`、`.zag-annotation-glyph-active`、`.zag-annotation-add-glyph`、`.zag-annotation-zone`、`.zag-annotation-overlay-host`；全部用 `--warning`/`--primary`/`--card`/`--border`/`--muted` 语义 Token 与 `color-mix`，深/浅色一致；不引入 `<12px` 字号、不改既有 `.zag-focus-*` 语义。 | 提案 §5.4；`ui-ux-standards.md` |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台会话代码预览与评审面板；`admin-web` 不加载 `contracts/agent-session.graphql` 的非 admin 契约，也无代码预览页面。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无新增迁移、无索引变更、无集合字段变更**（§6）。 |
| 契约/代码生成 | 无契约变更；`graphql:check` 仅作零漂移门禁，不重新生成。 |
| 依赖 | 无新增 npm 依赖（复用 `monaco-editor@0.57.0`、React 19 `createPortal`、`ConfirmDialog`、`formatDateTime`、`logger`）。 |
| 构建产物 | `manualChunks` 的 monaco 独立 chunk 不变；`CodePreview` 仍可随预览面板懒加载（`ReviewPanel` / `PreviewPane` 现有动态导入 seam 不变）。 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新端口/新服务/新 Redis 频道。 |
| 日志 | 前端 `src/lib/logger.ts`（`DEV` 或 `VITE_LOG_LEVEL` 开启）：`preview.annotation.zone.open`（debug：`sessionId/filePath/lineCount/commentCount`）、`preview.annotation.zone.commit`（debug：`sessionId/filePath/mode/bodyLength`）、`preview.annotation.zone.fallback`（warn：`sessionId/filePath/reason`）、`preview.model.evict`（debug：`sessionId/filePath/cacheSize`）。**不记录批注正文/文件内容**。 |
| 链路 | 不新增服务端 span；前端无 RUM 探针，沿用浏览器控制台与部署平台静态资源健康检查。 |
| 环境变量 | **无新增/无变更**；诊断时临时使用既有 `VITE_LOG_LEVEL=debug`，不写入部署清单。 |
| 发布顺序 | 仅 `agent-web`；无后端先后依赖。 |
| 回滚 | 回滚 `agent-web` 上一版本静态资源即可；无数据回滚（§7.2）。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/preview/__tests__/annotation-range.test.ts` | 新增 | T-MIA1：正反归一化、越界 clamp、相交边界（含端点相交/包含/不相交）、排序稳定、同起点并集与无批注退化。 | 提案 §5.3 |
| `.../annotation-limits.test.ts` | 新增 | T-MIA2：9,999/10,000/10,001 码点边界、`trim()` 后计数、中文/emoji 按码点计数、超限不截断。 | F21 |
| `.../annotation-selection.test.ts` | 新增 | T-MIA5：idle/selecting/open 迁移、Shift 锚点、拖拽 clamp、Esc/blur/annotate-off 清理、只读不进入 selecting。 | 提案 §5.2 |
| `.../annotation-decorations.test.ts` | 新增 | T-MIA6：按行聚合、连续行合并、同起点 Glyph 合并与条数、激活项只作用于自身范围、空批注零装饰。 | 提案 §5.4 |
| `.../monaco-model-store.test.ts` | 新增 | T-MIA3：会话隔离、viewMode 隔离、LRU 20/50、被引用 model 不淘汰、内容相等跳过 `setValue`、淘汰 `dispose`、reset 清空。 | 提案 §5.5 |
| `.../monaco-theme.test.ts` | 新增 | T-MIA4：初始主题、class 变化 `setTheme`、多订阅、最后订阅解除后 observer 断开。 | 提案 §5.1 |
| `apps/agent-web/src/components/session/preview/__tests__/CodePreview.test.tsx` | 修改（重写） | T-MIA-WEB1~15、19~23：jsdom + monaco seam mock（补 `changeViewZones` / `addOverlayWidget` / `layoutZone` / `layoutOverlayWidget` / `createDecorationsCollection` / `getTargetAtClientPoint` / `getLayoutInfo` / `getScrollTop` / `getTopForLineNumber` / `onDidScrollChange` / `onDidLayoutChange` / `onDidUpdateDiff`）；删除旧「正文点击即弹批注」断言，回填新 Gutter/行内语义；**保留并回填** `focusLine` 3s 高亮（T-MIA-WEB21）、DiffEditor `#481` 首个差异块与 `focusLine` 优先（T-MIA-WEB22）、预览模式 `code-summary` 与 `AnnotationBatch.summary`（T-MIA-WEB23）；**回填 URI 断言**：缺省 `sessionId` 生成 `file:///preview/...`、显式会话生成 `file:///sessions/{id}/...`（D18）。 | F16/F26；提案 §8 |
| `.../InlineAnnotationZone.test.tsx` | 新增 | T-MIA-WEB5/6/7/13：相交列表与各自范围/时间、同起点排序、提交保持展开并清空、编辑/删除回调、只读态无编辑删除与新增、`Cmd/Ctrl+Enter`、`isComposing`、`Esc` 两级、长度超限提示、根节点事件冒泡阻断。 | 提案 §5.3 / §7.4 |
| `.../AnnotationList.test.tsx` | 新增 | T-MIA-WEB18：提供 `onActivate` 时点击正文/锚点回调；不提供时保持只读文本 + 删除。 | 提案 §3.4 |
| `.../PreviewPane.test.tsx` | 修改 | T-MIA-WEB16：`CodePreview` 收到 `sessionId`（扩展 mock 记录 props）；既有分流/高度链用例零回归。 | F8 |
| `.../ReviewPanel.test.tsx` | 修改 | T-MIA-WEB17：mock `CodePreview` 记录并触发 `onUpdateComment` / `onRemoveComment` / `onActivateComment`；断言写回 `review-draft` store、`activeCommentId` 变化；Markdown/HTML 分支零回归。 | F9/F10 |
| `.../CodePreview.browser.test.tsx` | 新增 | T-MIA-WEB-B1~B4：真实 Chromium + 真实 monaco（普通编辑器路径）：行内面板在目标行下方、容器尺寸不变、滚动贴合、横向滚动不漂移；Gutter 点击/拖拽 vs 正文划选；主题 class 切换即时生效；面板输入/`⌘Enter`/`Esc` 不被 Monaco 劫持；375px 窄容器无横向溢出（`expectNoHorizontalOverflow`）。 | `frontend-testing-architecture.md` §4 |
| `tests/api/src/agent-api/monaco-inline-annotation.test.ts` | 新增 | API-MIA1~10，细则见独立 spec。 | 独立交付物 |
| `tests/api/src/agent-api/monaco-inline-annotation-support.ts` | 新增 | 复用 `session-review.test.ts` / `session-content-preview.test.ts` 的 fake controller、MCP relay、`fs:read-file` 应答与 SSE 样板；抽出 `createInlineAnnotationFixture`、`respondFileReadsWithSize`（支持自定义 `sizeBytes`）、`recordFsReadRequests`、`callReviewTool`、`submitReview`、`queryFileContent`、`readReviewDoc`、`introspectType`。 | API spec §2.3 |
| `tests/e2e/src/session-preview.spec.ts` | 修改（1 条黄金路径） | E2E-MIA1：代码文件预览 → 批注模式 → 点击行号槽 → 行内面板 → 输入并 `⌘/Ctrl+Enter` → 确认回传 → 片段区出现批注 → 发送。归入既有 `isolated`，不加 `@smoke`。 | `frontend-testing-architecture.md` §6 |
| 既有套件 | 回归 | `apps/agent-web` unit + browser 全量、`tests/api` 串行全量、`tests/e2e` 相关 spec；重点 `CodePreview.test.tsx`（旧正文点击断言）、`ReviewPanel.test.tsx`（新增回调）、`PreviewPane.test.tsx`（sessionId）、`session-review.test.ts`（提交/校验/隔离零回归）。 | common-rules Test Pitfalls |
| 文档口径对齐 | 修改 | PRD §3.5 行 221 与提案 §4.2 行 207 / §6.1 行 374：把「切换文件/标签」从「非空草稿确认」范围移出，明确同文件内切换目标行/关闭批注模式才确认，文件/标签切换直接丢弃（D1，默认①；若人类最终确认改选②则改为父级 `onDraftDirtyChange` 守卫任务）。仅措辞，不改变能力范围。 | 审核待确认事项 #1 |
| 领域模型收尾 | 核对 | 按 §4.2 八条核对；无偏差则 PR 描述注明「已核对，无回写」。 | common-rules Domain Model Sync |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261214-feat-monaco-inline-annotation-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 纯逻辑（T-MIA1~6）：范围规则、长度边界、状态机迁移、装饰聚合、LRU、主题订阅；当前无实现文件，直接红。
  - 生命周期（T-MIA-WEB1/9/10/11/12）：切换批注模式/`editable`/`comments` 后 `editor.create` 调用次数不变；`content` 相等不 `setValue`；**DiffEditor 的 `content` 直接同步 modified 且相等跳过**；`oldText` 变化按「setModel → dispose」顺序；`readOnly` 走 `updateOptions`；主题 class 变化调用 `setTheme`。
  - 既有能力承接（T-MIA-WEB21~23）：`focusLine` 3s `zag-focus-highlight`→`zag-focus-marker` 独立集合；DiffEditor `#481` 首个差异块与 `focusLine` 优先；预览模式 `code-summary` 与 `AnnotationBatch.summary`。
  - Gutter/行内（T-MIA-WEB2~8/13/14/19/20）：正文点击不打开；Gutter 点击/拖拽/Shift 打开；行内列表相交匹配与同起点并集；提交保持展开；Esc/关闭清理；确认弹窗；fallback；只读回看；卸载顺序。
  - 接线（T-MIA-WEB16~18）：`PreviewPane` 透传 `sessionId`；`ReviewPanel` 三个回调写回草稿；`AnnotationList` 定位。
  - 真实浏览器（T-MIA-WEB-B1~B4）与 E2E-MIA1：几何、真实交互、黄金路径。
  - API-MIA1~10：在**未改后端**前提下先写断言；若需改后端才能通过，视为越界（§3.2）。
- **绿（最小实现）**：一次只满足当前测试。先让单行 Gutter 打开通过，再补拖拽/Shift；先让单个 ViewZone 占位通过，再补 Overlay 裁切/滚动；先让新增提交通过，再补编辑/删除/确认/长度；先让 `PreviewPane` 透传通过，再补 `ReviewPanel` 三个回调。
- **重构（全绿后）**：
  - 范围/排序/并集集中在 `annotation-range.ts`；选择迁移集中在 `annotation-selection.ts`；装饰聚合集中在 `annotation-decorations.ts`；组件禁止第二套规则。
  - 编辑器创建/内容同步/主题集中在 `useMonacoEditor` + `MonacoModelStore` + `monaco-theme`；`CodePreview` 只编排。
  - 图层几何集中在 `useAnnotationLayer`；`InlineAnnotationZone` 不直接调用 Monaco。
  - 父子写回路径统一：预览模式写 `localComments`，评审模式经 `onAddComment/onUpdateComment/onRemoveComment/onActivateComment` 写 `review-draft`；禁止在 `CodePreview` 内直接改父级数据。
- **状态语义回填断言**（common-rules Test Pitfalls）：
  - `CodePreview` 旧测试中「正文点击 → `annotation-popup`」必须改写为「正文点击零反应 / Gutter 点击 → `inline-annotation-zone`」；否则新实现下必假红。
  - `CodePreview` 的 monaco seam mock 必须补新 API，否则 `changeViewZones is not a function` 会掩盖真实断言。
  - `ReviewPanel.test.tsx` 的 `MockContentProps` 必须补 `sessionId/onUpdateComment/onRemoveComment/onActivateComment`，否则接线用例假绿。
  - `PreviewPane.test.tsx` 的 `CodePreview` mock 必须记录 `sessionId`，否则透传缺失无法发现。
  - `AnnotationList` 新增可选 `onActivate` 后，既有 `HtmlPreview.test.tsx` 的 `AnnotationPopup / AnnotationList` 用例应保持零改动（可选 prop 向后兼容）。
  - `hasDiff` 语义从 `oldText !== undefined && oldText !== null` 改为 `oldText !== undefined` 后，必须回填 `oldText={null}` 的「新建文件差异」用例（当前无覆盖）。
  - `resetCodePreviewModels()` 仍由 `CodePreview` 导出，但内部改为 store reset；测试导入路径不变。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划不新增聚合/上下文；实现期以**代码 > 契约 > 领域模型文档**核对以下 8 条，发现偏差在本分支回写：

1. **批注锚点**：`ReviewAnchor` 的 code 分支仍是 `{ kind:'code', filePath, startLine, endLine }`；行内面板只改变触发与呈现，不新增锚点字段 → 对应 `lib/preview/types.ts`、`session-review-validation.ts`（F11/F21）。
2. **提交载荷与校验**：`SubmitSessionReviewInput.fileReviews` 仍为 `{file: ReviewComment[]}`；单文件 ≤100、总计 ≤500、正文/总体意见 ≤10,000 字符、总载荷 ≤256 KiB 不变 → 对应 `contracts/agent-session.graphql`、`session-review-validation.ts`（F21）。
3. **评审状态机**：行内新增/编辑/删除只改前端草稿，提交仍一次携带全部文件；`submitSessionReview` 的 `PENDING → 终态` CAS 与错误文案不变 → 对应 `session-review-service.ts`（零改动）。
4. **归属与租户**：`sessionFileContent` 按 `actorFilter(userId)` 校验归属；`SessionReview` 按 `userId(+tenantId)` 归属，行内批注不新增跨用户可见性 → 对应 resolver 与领域模型口径（F22）。
5. **文件内容来源**：仍经 `fs:read-file` relay；`path` 为工作区相对路径、越界拒绝（`path out of session workspace`），`truncated` 由服务端下发；前端不自行读取本地文件 → 对应 `fetchSessionFileContent`（F23）。
6. **前端缓存边界**：`sessionId` 仅是 model/viewState 的 LRU 分区键，不构成安全边界；批注正文只在浏览器内存与提交载荷中 → 对应 `monaco-model-store.ts` / 提案 §3.5。
7. **只读与终态**：评审终态（`editable=false`）只允许查看/定位，不提供新增/编辑/删除；预览 `readOnly` 与批注能力解耦；DiffEditor 恒只读 → 对应 `CodePreview` 分支（F12/F13）。
8. **无领域文档变更**：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md` 的 `SessionReview` 状态机/聚合清单与 `01-聚合与实体.md` 的 `SessionReview` 字段/索引均无需改；若实现发现代码事实与文档不一致，按「代码优先」回写并在 PR 描述列出。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若严格按上述口径落地且无偏差，注明「已核对，无回写」。

## 5. 测试矩阵

> 命名空间 **MIA**（Monaco Inline Annotation）：`T-MIA*` 纯逻辑、`T-MIA-WEB*` 前端 unit（jsdom）、`T-MIA-WEB-B*` 真实浏览器、`API-MIA*` API 集成、`E2E-MIA*` 全栈黄金路径；全仓检索 `MIA` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit（agent-web） | T-MIA1 | 范围规则 | 正反归一化；`clamp` 到 `[1,lineCount]`；端点相交/包含/不相交；排序稳定；同起点并集；无批注退化单行 |
| unit（agent-web） | T-MIA2 | 长度上限 | `9_999`/`10_000` 通过、`10_001` 失败；按 `trim()` 后码点计数；超限不截断、不清空 |
| unit（agent-web） | T-MIA3 | model/viewState LRU | `${sessionId}:${filePath}` 隔离；`viewMode` 隔离；上限 20/50；`refCount>0` 不淘汰；内容相等跳过 `setValue`；淘汰 `dispose`；reset 清空 |
| unit（agent-web） | T-MIA4 | 主题同步 | 初始 `vs`/`vs-dark`；`html` class 变化 → `setTheme`；多订阅互不影响；最后解除后 observer 断开 |
| unit（agent-web） | T-MIA5 | 选择状态机 | idle→selecting→open；Shift 锚点；拖拽 clamp；Esc/blur/annotate-off 回 idle；只读不 entering selecting |
| unit（agent-web） | T-MIA6 | 装饰聚合 | 按行聚合；连续同状态合并；同起点 Glyph 合并与条数；激活仅自身范围；空批注零装饰 |
| unit（agent-web） | T-MIA-WEB1 | 生命周期解耦 | 开关批注模式/切 `editable`/更新 `comments` 后 `editor.create` 次数不变；`viewState` 保留；光标不被重置 |
| unit（agent-web） | T-MIA-WEB2 | Gutter 触发 | 正文点击/划选/复制不打开；Gutter 行号/装饰/`+` 点击打开；`data-testid` 与坐标参数正确 |
| unit（agent-web） | T-MIA-WEB3 | 拖拽/Shift/清理 | window `mousemove`/`mouseup` 生效；移出容器仍继续；边缘 `rAF` 滚动；`blur`/`Esc`/卸载清理；Shift 正反选 |
| unit（agent-web） | T-MIA-WEB4 | ViewZone/Overlay | 添加占位 `afterLineNumber=end`、`suppressMouseDown`；Overlay `top` 直接取 `onDomNodeTop`；`layoutInfo` 宽度；切换目标复用同一 zone/宿主；卸载顺序 Portal→Overlay→Zone |
| unit（agent-web） | T-MIA-WEB5 | 相交匹配与并集 | 目标范围相交全部展示；每条自身范围；同起点按 `createdAt`；Glyph 点击按并集展开；排序稳定 |
| unit（agent-web） | T-MIA-WEB6 | 行内闭环 | 提交后保持展开、清空输入、新批注出现；编辑保存立即刷新；删除后其余与选择保持；回调参数正确 |
| unit（agent-web） | T-MIA-WEB7 | 快捷键/收起 | `Cmd/Ctrl+Enter` 提交；`isComposing` 不提交；编辑态第一次 Esc 退出、第二次收起；收起调用 `onActivateComment(null)`；焦点回编辑器 |
| unit（agent-web） | T-MIA-WEB8 | 草稿确认 | 同文件切换目标行/关闭模式且草稿非空 → `ConfirmDialog`；确认执行、取消保留；`Esc` 直接丢弃；文件/标签切换不弹窗（D1） |
| unit（agent-web） | T-MIA-WEB9 | 内容同步 | 普通编辑器：`content` 变化只 `updateContent`、相等跳过 `setValue`；**DiffEditor：直接比较 `modified.getValue() !== content` 后 `setValue(content)`，相等跳过，不写 LRU、不重建宿主**；行数缩短收起面板/回执 `not-found`；装饰按新行数收敛；不删除批注 |
| unit（agent-web） | T-MIA-WEB10 | oldText 同步 | `hasDiff` 不变时先 `setModel(next)` 再 `dispose` 旧模型（D3）；`hasDiff` 翻转重建；`oldText=null` 走 DiffEditor 空 original；替换后普通/差异 viewState 各自保留 |
| unit（agent-web） | T-MIA-WEB11 | 只读/差异 | `readOnly` 走 `updateOptions`；DiffEditor 恒只读；Gutter/装饰/ViewZone 只绑 modified；original 零交互 |
| unit（agent-web） | T-MIA-WEB12 | 主题即时 | class 切换调用 `setTheme`；已开面板、草稿、选择范围保持 |
| unit（agent-web） | T-MIA-WEB13 | 长度 UI | 超限就地提示、阻止提交、输入不丢；编辑路径同样校验；接近上限显示计数 |
| unit（agent-web） | T-MIA-WEB14 | 降级 | `changeViewZones`/`addOverlayWidget` 抛错 → 编辑器下方普通区块渲染同内容、能力保留、记录 fallback、不回退右上角浮窗 |
| unit（agent-web） | T-MIA-WEB15 | 工具栏入口 | 可编辑时出现「为所选行添加批注」；取光标行/正文选区；只读/不可编辑不出现；评审模式无批注开关 |
| unit（agent-web） | T-MIA-WEB16 | PreviewPane 透传 | `CodePreview` 收到 `sessionId`；既有渲染分流/高度链零回归 |
| unit（agent-web） | T-MIA-WEB17 | ReviewPanel 接线 | 传 `sessionId` 与三个回调；编辑/删除写回草稿；`onActivateComment` 改 `activeCommentId`；文件切换清空激活 |
| unit（agent-web） | T-MIA-WEB18 | AnnotationList 定位 | 有 `onActivate` 时点击回调；无则仅展示/删除；向后兼容 |
| unit（agent-web） | T-MIA-WEB19 | 只读回看 | `editable=false` 无新增入口；点击 Glyph/列表可打开只读面板；无编辑/删除/输入 |
| unit（agent-web） | T-MIA-WEB20 | 卸载顺序 | 先卸 Portal 内容，再 `removeOverlayWidget`，再 `removeZone`，最后 `dispose`；无 React 已移除 DOM 更新警告 |
| unit（agent-web） | T-MIA-WEB21 | focusLine 焦点高亮 | `focusLine` → `revealLineInCenter` + `zag-focus-highlight`（独立焦点集合）；3s 后收敛为 `zag-focus-marker`；批注集合/激活集合不被覆盖；DiffEditor 绑定 modified |
| unit（agent-web） | T-MIA-WEB22 | DiffEditor #481 | 给定 `focusLine` 时 `setModel` 后立即 `revealLineInCenter(focusLine)`；差异异步完成后用 `focusLine ?? 首个差异块起始行` 定位，有 `focusLine` 时**不**回退首块；无 `focusLine` 时聚焦首个差异块 |
| unit（agent-web） | T-MIA-WEB23 | 预览总体意见 | 预览模式 `annotate` 开启时渲染 `code-summary`；输入 → `onConfirm` 的 `AnnotationBatch.summary` 为 trim 后值；仅空白不携带 `summary`；评审模式不渲染该输入 |
| browser（agent-web） | T-MIA-WEB-B1 | 真实几何 | 目标行下方占位把代码下推；预览容器尺寸不变；滚动后贴合；横向滚动面板不位移；375px 无横向溢出 |
| browser（agent-web） | T-MIA-WEB-B2 | 真实选择 | Gutter 点击/拖拽选择；正文划选/复制不受影响；面板打开不抢正文焦点 |
| browser（agent-web） | T-MIA-WEB-B3 | 主题/焦点 | `html.dark` 切换后编辑器配色变化；面板输入、`⌘Enter`、`Esc` 不被 Monaco 劫持；点击面板不移动代码光标 |
| browser（agent-web） | T-MIA-WEB-B4 | 长文本/窄容器 | 超长无空格批注正文与长行代码在面板内换行/内部滚动，不撑破视口 |
| API 集成 | API-MIA1~10 | 文件内容与提交回归 | 见独立 spec §4（契约形状/路径守卫/上限/归属/零漂移） |
| E2E | E2E-MIA1 | 代码内联批注黄金路径 | Gutter → 行内面板 → 提交 → 确认回传 → 片段区出现批注；跨服务真实链路 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

**数据库零变更**（提案 §4.1）。复用既有 `sessionreviews` 集合：

| 字段 | 类型 | 本次变化 | 说明 |
|---|---|---|---|
| `userId` / `tenantId` / `sessionId` / `controllerId` | ObjectId | 不变 | 归属；`tenantId` 由 `applyTenantScope` 辅助 |
| `files` | 子文档[] | 不变 | `{path, absPath}` |
| `status` | String | 不变 | `PENDING/APPROVED/REJECTED/COMMENTED/CANCELLED` |
| `fileReviews` | Mixed | 不变 | `{file: ReviewComment[]}`；行内增删改只改提交内容 |
| `comment` / `summary` / `cancelReason` / `resolvedAt` | String/Date | 不变 | 沿用既有口径 |
| 索引 | — | 不变 | 迁移 023 / 034 / 044 均为既有；本需求不新增 |

### 6.2 迁移执行顺序

- **本需求零迁移**：不新增 `servers/agent-api/src/migrations/*`，不改 `index.ts` 注册。
- **既有迁移顺序保持不变**：`023-valut-foundations` → `023-session-reviews` → `034-session-review-tenant-backfill` → `044-*`（以 `index.ts` 实际注册为准）。本需求不手工执行迁移。
- **新环境**：由既有 runner 自动执行；验收只需确认迁移记录与 `sessionreviews` 索引存在。
- **存量数据**：无回填需求；行内批注锚点使用既有 `startLine/endLine`，不新增字段。

### 6.3 前端缓存与运行时状态

| 存储 | Key | 容量/回收 | 说明 |
|---|---|---|---|
| `MonacoModelStore.models` | `${sessionId}:${filePath}` | LRU 20；仅 `refCount=0` 淘汰并 `dispose` | 非空 `sessionId` → `file:///sessions/{encodeURIComponent(sessionId)}/{normalizedPath}`；缺省/空串 → `file:///preview/{normalizedPath}`（由 store 统一决定，`CodePreview` 不提前赋默认值，D18） |
| `MonacoModelStore.viewStates` | `${sessionId}:${filePath}:${viewMode}` | LRU 50 | `viewMode = view \| diff`；缺省会话 key 用 `preview` 前缀 |
| diff 模型 | 匿名 `inmemory://diff/...` | 随编辑器卸载 `dispose` | 不进入 LRU；运行期 `content` 变化直接同步 modified（相等跳过），`oldText` 变化先 `setModel(next)` 再 dispose 旧模型 |
| 选择状态/草稿 | 组件实例 | 单实例 | `CodePreview` 持有，切目标/关闭可确认丢弃 |
| 评审批注草稿 | 既有 `review-draft` store | 既有机制 | 本需求不改持久化语义 |

- **普通编辑器**：`content` 更新只走 `MonacoModelStore.updateContent`（相等跳过），不重建编辑器、不覆盖 viewState。
- **DiffEditor**：`hasDiff=true` 时 `content` 更新直接比较 `modified.getValue() !== content` 后 `modified.setValue(content)`（相等跳过），**不写 model LRU、不重建宿主**；`oldText` 变化走 `replaceDiffModels`（先 `setModel` 解绑再 dispose），保留容器/选择/批注/viewState。
- `resetCodePreviewModels()` 保留为测试辅助，内部清空并 `dispose` 全部 model/viewState。
- 预览模式批注列表仍为组件内 `localComments`；评审模式为受控 `comments`。

## 7. 上线单

### 7.1 发布步骤

1. **CI 门禁**：`pnpm --dir apps/agent-web run graphql:check`、`pnpm --dir apps/agent-web run build`、`pnpm --dir apps/agent-web run lint`、`pnpm --dir apps/agent-web test`；`pnpm --dir tests/api test`（串行）；`pnpm --dir tests/e2e run typecheck` 与相关 E2E。
2. **零漂移确认**：`git diff --stat` 仅包含 `apps/agent-web/**`、`tests/api/src/agent-api/monaco-inline-annotation*.ts`、`tests/e2e/src/session-preview.spec.ts`、`docs/engineering/plan/**`、D1 涉及的 `docs/product/draft/20261214-monaco-inline-annotation.md` 与 `docs/engineering/proposals/20261214-feat-monaco-inline-annotation.md`；`contracts/**`、`servers/**`、`packages/agent-controller/**`、`apps/admin-web/**` 零改动。
3. **构建与产物**：确认 monaco 仍为独立 chunk、`CodePreview` 仍懒加载；无新增 env。
4. **前端发布**：发布 `agent-web` 静态资源；无后端发布步骤。
5. **冒烟（桌面端）**：
   - 打开代码文件 → 批注模式 → 行号槽「+」→ 行内面板在原行下方展开、代码下推、容器不撑大；
   - 正文划选/复制/点击不被拦截；
   - 新增批注 `⌘/Ctrl+Enter` → 面板保持、列表出现；编辑/删除 → 内容即时刷新；
   - 关闭批注模式（草稿非空先确认）→ 面板收起、滚动/光标保留；再开启不自动恢复；
   - 深浅色切换 → 代码区即时跟随；
   - 两个会话同名文件分别滚动 → viewState 不串；
   - Review 模式：列表点击 → 定位并展开；行内编辑/删除写回草稿。
6. **观察窗口**：发布后 30 分钟观察前端错误率、`preview.annotation.zone.fallback`、`preview.model.evict` 频率与用户反馈；无服务端指标变化。

### 7.2 回滚方案

- **触发条件**：行内面板不可用/遮挡代码、Gutter 选择失效、批注无法提交、Monaco 崩溃、主题/滚动回归、评审草稿写回异常。
- **顺序**：直接回滚 `agent-web` 到上一版本静态资源；**无需**回滚后端/数据库/契约。
- **数据兼容**：无数据变更；已提交的批注仍是既有 `fileReviews` 结构，旧前端可正常回读。浏览器内存中的未提交草稿随回滚丢失（可接受，与刷新一致）。
- **验证**：回滚后复跑 `session-preview` E2E 冒烟与 `tests/api` 评审回归；确认 `sessionFileContent` / `submitSessionReview` 未受影响。

### 7.3 监控告警

- **前端诊断事件**（`logger`，生产默认静默，排障时以 `VITE_LOG_LEVEL=debug` 开启）：
  - `preview.annotation.zone.fallback`（warn）> 0：ViewZone/Overlay 不可用，需按浏览器/版本排查；
  - `preview.model.evict`（debug）频率异常升高：缓存压力，检查 LRU 上限与引用计数；
  - `preview.annotation.zone.open` / `.commit`：观察触发与提交规模（仅长度/数量）。
- **告警口径**：本需求无新增服务端指标/告警；沿用部署平台静态资源健康检查与浏览器错误监控（如有）。验收期将 fallback 事件与 Monaco 控制台错误列为阻断发布项。
- **不记录**：批注正文、文件内容、用户标识明文。

### 7.4 环境变量清单

| 变量 | 变化 | 用途 |
|---|---|---|
| `VITE_API_URL` / `VITE_BASE_URL` | 无变化 | 既有构建/代理 |
| `VITE_LOG_LEVEL` | 无变化（可选） | 排障时开启 `debug`，不写入部署清单 |
| 其他 | 无新增 | 本需求无服务端配置 |

## 8. 代码事实核对与计划期裁决

> 基线：主 PR #822 HEAD `2c178f2c`（本计划提交前）。行号可能随实现漂移，以文件/符号为准。

### 8.1 代码事实核对（F）

| # | 文件 / 位置 | 事实 | 对计划的影响 |
|---|---|---|---|
| F1 | `CodePreview.tsx` L52-L53 | 模块级 `viewStates` / `modelCache` 仅以 `filePath` 为键 | 需替换为 `MonacoModelStore` 会话级 key（§3.3） |
| F2 | `CodePreview.tsx` L141-L268 | 编辑器创建 `useEffect` 依赖含 `content`/`oldText`/`readOnly`/`annotateEnabled`/`selectionEnabled` | 需收敛为 `sessionId/filePath/hasDiff`，其余独立 effect |
| F3 | `CodePreview.tsx` L147-L163、L209-L217 | `onMouseDown` 绑定正文任意行，未区分 Gutter；未开启 `glyphMargin` | 需改为 Gutter/Glyph 判定 + `glyphMargin: true` |
| F4 | `CodePreview.tsx` L371-L381 | `AnnotationPopup` 绝对定位于右上角 `absolute right-2 top-2 z-20` | 移除 CodePreview 引用；保留给 Markdown/HTML |
| F5 | `CodePreview.tsx` L169 | 主题只在创建时读一次 `document.documentElement.classList` | 需 `monaco-theme` + `MutationObserver` |
| F6 | `CodePreview.tsx` L70-L72 | 缓存命中时无条件 `model.setValue(content)` | 需相等跳过，保留撤销栈/光标 |
| F7 | `CodePreview.tsx` L171-L204 | DiffEditor 恒 `readOnly: true`；卸载时直接 `original.dispose()` / `modified.dispose()` | 恒只读保留；运行期替换需先 `setModel` 解绑再 dispose（D3） |
| F8 | `PreviewPane.tsx` L223-L281 | `FileTabContent` 已有 `sessionId`，但 `<CodePreview>` 未传 `sessionId` | 补透传（§3.3） |
| F9 | `ReviewPanel.tsx` L544-L556、L662-L734 | `ReviewFileContent` 只传 `onAddComment`/`onLocateResult`；无 `sessionId`/`onUpdateComment`/`onRemoveComment`/`onActivateComment` | 补 props 与接线（§3.3） |
| F10 | `ReviewPanel.tsx` L131、L489、L563-L565 | 已有 `activeCommentId`、文件切换清空、`updateReviewComment`/`removeReviewComment`/`setActiveCommentId` | 直接复用，禁止新造写回路径 |
| F11 | `lib/preview/types.ts` L50-L60 | `ReviewAnnotationBinding` 已声明 `onUpdateComment`/`onRemoveComment`/`onActivateComment`，`CodePreview` 未消费 | 实现时按契约补齐 |
| F12 | `CodePreview.tsx` L129-L133 | 评审模式批注恒开；`editable=false` 时 `selectionEnabled=false` | 保留：只读可打开已有批注、不可新增 |
| F13 | `CodePreview.tsx` L133 | `isDiff = oldText !== undefined && oldText !== null` | 需改为 `oldText !== undefined`，`null` 表示新建文件差异（D5） |
| F14 | `apps/agent-web/package.json` L40 | `monaco-editor` 固定 `0.57.0` | 使用 0.57 API，不新增依赖 |
| F15 | `apps/agent-web/src/index.css` L236-L241 | 仅有 `.zag-focus-highlight` / `.zag-focus-marker` | 需新增批注/选区/面板样式（§3.3） |
| F16 | `CodePreview.test.tsx` L108-L233 | 旧断言：正文 `onMouseDown` → `annotation-popup`；受控模式同路径 | 必须重写为 Gutter/行内语义 |
| F17 | `ReviewPanel.test.tsx` L64-L110 | `MockContentProps` 仅含 `onAddComment`/`onLocateResult` | 补三回调并新增接线断言 |
| F18 | `PreviewPane.test.tsx` L25-L27 | `CodePreview` mock 只接收 `filePath` | 扩展记录 `sessionId` |
| F19 | `AnnotationList.tsx` L7-L13 | 仅 `comments` + `onRemove`，正文不可点击 | 加可选 `onActivate` |
| F20 | `components/ui/confirm-dialog.tsx` | `ConfirmDialog` 支持 `open/onOpenChange/title/description/confirmLabel/loading/onConfirm` | D1 直接复用，不自造二次确认 |
| F21 | `servers/agent-api/src/services/session-review-validation.ts` L9-L12 | `MAX_COMMENTS_PER_FILE=100`、`TOTAL=500`、`TEXT_CHARS=10_000`、`PAYLOAD=262_144` | 客户端上限与服务端逐字对齐，仅用 10,000 |
| F22 | `servers/agent-api/src/graphql/resolvers/session.ts` L596-L606 | `sessionFileContent` 归属校验失败抛 `Session not found`；越界抛 `path out of session workspace` | API spec 断言文案依据 |
| F23 | `session.ts` L99-L145 | `fs:read-file` relay：500ms × 30、错误白名单、路径守卫 | 后端零改动；API spec 复用 |
| F24 | `AnnotationPopup.tsx` 被 `MarkdownPreview.tsx` L216/L236、`HtmlPreview.tsx` L240 引用 | `AnnotationPopup` 仍有调用方 | 保留组件，仅 CodePreview 移除 |
| F25 | `ReviewPanel.tsx` L157-L165 | 切换 `reviewId` 时已重置 `activeCommentId` 等状态 | 无需新增重入清理 |
| F26 | `CodePreview.tsx` L239-L256、L185-L192、L383-L395 | 既有能力：①`focusLine` 高亮 3s 后 `zag-focus-marker`；②DiffEditor `#481` `onDidUpdateDiff` 首个差异块、`focusLine` 优先；③预览模式 `code-summary` 总体意见与 `onConfirm` 的 `summary` | 重写必须逐项承接并补 T-MIA-WEB21~23 |
| F27 | `servers/agent-api/src/models/session-review.ts` L45、`session-review-service.ts` L110-L119 | PENDING 创建不写 `fileReviews` 且 schema 无默认值；Mongo 直读为 `undefined`，GraphQL `mapReview` 才映射 `null` | API-MIA6 DB 断言用 `== null`，GraphQL 断言 `=== null` |
| F28 | `contracts/agent-session.graphql` L363 | `SubmitSessionReviewInput` 为 `input`（`INPUT_OBJECT`），字段在 `inputFields` 下；`fields` 对输入类型为 `null` | API-MIA10 必须用 `inputFields` |
| F29 | `tests/api/src/agent-api/review-draft-persistence-support.ts` L292-L316 | 既有 `respondFileReads` 回执固定 `sizeBytes = Buffer.byteLength(content,'utf8')`，不支持自定义 | API spec 新增 `respondFileReadsWithSize` 并显式配置 `large.ts` 的 `sizeBytes:1024` |

### 8.2 计划期裁决（D）

| # | 裁决 | 结论与理由 | 落点 |
|---|---|---|---|
| D1 | 未提交草稿确认范围 | **默认采用审核建议 ①**：仅**同文件内切换目标行 / 关闭批注模式**时对非空草稿弹 `ConfirmDialog`；**切换文件/标签直接丢弃**（`PreviewPane` 以 `key` 卸载 `CodePreview`，父级不引入 `onDraftDirtyChange` 守卫）。理由：改动聚焦、不侵入标签栏/文件树状态流，且与「运行时状态单实例」一致。**该项仍待人类最终确认节点裁决**：若改选 ②，按备选任务在 `PreviewPane` / `ReviewPanel` 增 `onDraftDirtyChange` 脏状态回调与父级确认守卫（不改行内面板状态机）。默认①同步修订 PRD §3.5 行 221 与提案 §4.2 行 207 / §6.1 行 374 的一句话口径（仅措辞，不改变能力范围）。 | `CodePreview` 草稿态、`PreviewPane` 既有 key、§3.5 文档行 |
| D2 | OverlayWidget 纵坐标 | `IViewZone.onDomNodeTop(top)` 入参已是计入滚动后的视口相对 top，**作为 OverlayWidget `top` 的唯一权威**；Monaco 在滚动/布局时重新回调。若需兜底，使用 **`editor.getTopForLineNumber(afterLineNumber) + lineHeight - editor.getScrollTop()`**（`afterLineNumber` 行的下一行顶部即 ViewZone 顶部，`lineCount` 时仍合法；`lineHeight` 取编辑器 option），**不得使用 `getTopForLineNumber(afterLineNumber + 1)`**（会定位到 ViewZone 下方、遮挡后续代码），也**不得对 `onDomNodeTop` 入参二次减 `scrollTop`**。 | `useAnnotationLayer.ts`；T-MIA-WEB4/B1 |
| D3 | DiffEditor 模型替换顺序 | 运行期 `oldText` 变化时，先 `diffEditor.setModel({ original: nextOriginal, modified: nextModified })`（或 `setModel(null)`）解绑，再 `dispose` 旧模型；禁止先 dispose，避免 `TextModel got disposed before DiffEditorWidget model got reset`。 | `useMonacoEditor.replaceDiffModels`；T-MIA-WEB10 |
| D4 | 收起时清空父级激活态 | `Esc`/关闭面板/目标失效时调用 `onActivateComment?.(null)`，与 `ReviewPanel.setActiveCommentId` 对齐；否则用户在列表再次点击同一批注时 `activeCommentId` 未变化、无法重新展开。 | `CodePreview` / `ReviewPanel`；T-MIA-WEB7/17 |
| D5 | `hasDiff` 语义 | `hasDiff = oldText !== undefined`；`oldText=null` 表示新建文件（DiffEditor original 为空串），`oldText` 缺省才是普通查看。修正现有 `null` 被当作非差异的行为，覆盖 PRD「新建文件仅 modified」。 | `useMonacoEditor`；T-MIA-WEB10 |
| D6 | 行内草稿归属 | 草稿由 `CodePreview` 持有（`{ range, body, editingCommentId }`），`InlineAnnotationZone` 受控渲染；这样目标切换/模式关闭的确认与焦点恢复都在编排层完成，面板卸载不丢判断依据。 | `CodePreview` / `InlineAnnotationZone` |
| D7 | 批注列表底部保留 | 预览模式保留底部 `AnnotationList`（PRD §3.4「批注列表（预览）」），但增加点击定位并展开行内面板；评审模式继续使用 `ReviewCommentList`。 | `AnnotationList` / `CodePreview` |
| D8 | 新增入口 | 预模式保留「批注模式」开关 + 「确认回传」；评审模式批注恒开、无开关/确认；两种模式在可编辑时都提供工具栏「为所选行添加批注」（键盘可达），只读回看不提供新增入口。 | `CodePreview`；T-MIA-WEB15/19 |
| D9 | 装饰生命周期 | 使用 `createDecorationsCollection()`；选区/批注/悬停/激活各自独立 collection，按行聚合后整体 `set()`；激活强调只作用于该批注自身原始范围。 | `useAnnotationDecorations`；T-MIA6 |
| D10 | Glyph 同起点并集 | 点击某行 Glyph 时目标为「所有起点为该行的批注范围并集（`[min(start), max(end)]`）」；无对应批注退化单行。列表按「目标范围相交」展示，不按精确范围。 | `annotation-range` / `useAnnotationLayer`；T-MIA1/WEB5 |
| D11 | 降级形态 | `changeViewZones`/`addOverlayWidget` 不可用或抛错时，在编辑器下方渲染同内容普通区块（`data-testid="code-annotation-fallback"`），保留全部批注能力，**不回退右上角浮窗**；记录 warn。 | `useAnnotationLayer`；T-MIA-WEB14 |
| D12 | 主题实现 | 使用内置 `vs` / `vs-dark` + 全局 `setTheme`；不引入自定义 Token 主题；`MutationObserver` 监听 `<html class>`，单例按订阅引用计数释放。 | `monaco-theme`；T-MIA4/WEB12 |
| D13 | 内容更新越界 | `content` 更新后以 `model.getLineCount()` 复核活动目标与 `activeCommentId`：越界收起面板（或回执 `not-found` 并提示「位置已变化」），装饰按新行数收敛，不删除批注。 | `CodePreview`；T-MIA-WEB9 |
| D14 | 测试分层 | 纯逻辑与组件行为用 jsdom + seam mock；真实几何/选择/快捷键/主题用 Vitest Browser Mode（真实 Chromium、普通编辑器路径，避免 diff worker 不稳定）；DiffEditor 运行期替换顺序与 E2E 跨服务链路分别由 jsdom 顺序断言与 1 条 E2E 覆盖。 | §5；`frontend-testing-architecture.md` |
| D15 | PRD 可选文案 | 审核建议的 PRD §3.3 行 159 / §5.2 行 259 两处文案微调**不在本计划代码范围**，转人类最终确认节点决定；D1 涉及的口径矛盾必须在本 PR 修正。 | §3.5 文档行 |
| D16 | DiffEditor 运行期 `content` 同步 | `hasDiff=true` 时 `content` 不进 `MonacoModelStore`；`useMonacoEditor.syncContent` 直接比较 `modified.getValue() !== content` 后 `modified.setValue(content)`（相等跳过），不重建宿主、不覆盖 viewState；更新后触发行数复核。 | `useMonacoEditor`；T-MIA-WEB9 |
| D17 | 既有能力逐项承接 | 重写 `CodePreview` 必须保留：①`focusLine` 3s `zag-focus-highlight`→`zag-focus-marker` 独立焦点集合；②DiffEditor `#481` `onDidUpdateDiff` 首个差异块与 `focusLine` 优先；③预览模式 `code-summary` 总体意见与 `AnnotationBatch.summary`。三者均补回归用例，禁止以「重写」为由删除。 | `CodePreview` / `useAnnotationDecorations`；T-MIA-WEB21~23 |
| D18 | 缺省 `sessionId` URI | `CodePreview` 不提前赋 `anonymous`；`sessionId` 可选原样传给 `MonacoModelStore`，由 store 在缺省/空串时生成 `file:///preview/{normalizedPath}`、非空生成会话命名空间。同步回填 `CodePreview.test.tsx` 的 URI 断言（缺省 vs 显式会话）。 | `monaco-model-store` / `CodePreview`；T-MIA3/WEB1 |

## 9. 验收 checklist

### 9.1 阶段性验证

- [ ] **Phase 0**：主 PR #822 HEAD 与 §8.1 基线一致；`contracts/**`、五个后端、`admin-web` 零改动。
- [ ] **Phase 1**：T-MIA1~6 全绿；纯逻辑模块无 React/Monaco 依赖。
- [ ] **Phase 2**：T-MIA-WEB1/9/10/11/12/21/22/23 全绿；开关批注模式/更新批注/切 `editable` 不重建编辑器；`readOnly` 走 `updateOptions`；DiffEditor 恒只读且 content 同步 modified；主题即时；`focusLine` 3s 高亮、`#481` 差异聚焦、预览总体意见均保留。
- [ ] **Phase 3**：T-MIA-WEB2/3/5 全绿；正文零拦截；Gutter 点击/拖拽/Shift/窗口级清理可用；装饰按行聚合。
- [ ] **Phase 4**：T-MIA-WEB4/13/14/20 全绿；ViewZone 占位 + Overlay 交互层；单面板复用；降级可用；卸载顺序正确。
- [ ] **Phase 5**：T-MIA-WEB6/7/8/15/19 全绿；提交保持展开、编辑/删除即时、Esc 两级、确认弹窗、只读回看、长度上限。
- [ ] **Phase 6**：T-MIA-WEB16~18 全绿；`PreviewPane` 透传 `sessionId`；`ReviewPanel` 三回调写回草稿；`AnnotationList` 可定位。
- [ ] **Phase 7**：T-MIA-WEB-B1~B4 与 E2E-MIA1 通过；375px 无横向溢出；面板输入/快捷键不被 Monaco 劫持。
- [ ] **Phase 8**：API-MIA1~10 全绿（未改后端）；PRD/提案 D1 口径已对齐；领域模型核对结论写入 PR。

### 9.2 产品验收映射（PRD §3.2 / §3.5）

- [ ] 功能点 1：悬停 Gutter「+」、点击/拖拽/Shift 选择、正文零误触、工具栏键盘入口 → T-MIA-WEB2/3/15。
- [ ] 功能点 2：目标行下方原地展开、容器不变、随滚动贴合、高度自适应/内部滚动、单面板 → T-MIA-WEB4/B1。
- [ ] 功能点 3：范围标签、相交批注全部展示、各自范围/时间、就地编辑/删除、空内容不可提交、`⌘/Ctrl+Enter`、IME 不误提交、提交保持、Esc 两级、10,000 上限 → T-MIA-WEB5/6/7/13。
- [ ] 功能点 4：选区/已批注行/Glyph 合并/激活强调、列表定位居中、Glyph 并集、越界「位置已变化」、深浅色 ≥12px → T-MIA1/6/WEB5/B1/B3。
- [ ] 功能点 5：开关不重建、关闭确认、重新开启不自动恢复、差异不重算、主题即时、草稿/选择保持 → T-MIA-WEB1/8/11/12。
- [ ] 功能点 6：同名文件会话隔离、内容未变不跳滚动、LRU 回收、重开会话正常 → T-MIA3/WEB1/WEB9。
- [ ] 边界：移动端口径不变、失败加载沿用既有提示、DiffEditor 仅 modified 可批注、只读终态仅查看/定位 → T-MIA-WEB11/19。
- [ ] 既有能力回归：`focusLine` 3s 高亮/常驻标记、DiffEditor `#481` 首个差异块与 `focusLine` 优先、预览模式总体意见输入与 `AnnotationBatch.summary` → T-MIA-WEB21~23。

### 9.3 工程质量

- [ ] `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build` 零错误。
- [ ] `pnpm --dir apps/agent-web run lint` 零错误；无 `<12px`、无硬编码色值、无原生 Emoji 图标、无 `dangerouslySetInnerHTML`。
- [ ] `pnpm --dir apps/agent-web test`（unit + browser）全绿；`pnpm --dir tests/api test` 串行全绿；`pnpm --dir tests/e2e run typecheck` 与相关 E2E 全绿。
- [ ] 新增诊断事件不含批注正文/文件内容；`no-console` 与 logger 规范不被破坏。
- [ ] PR 描述列出：零契约/零后端、D1 文档对齐、领域模型「已核对，无回写」、测试证据（unit/browser/API/E2E）。

## 10. 命令参考

```bash
# 启动与编排（仅 Aspire）
aspire start && aspire wait agent-api controller-api
aspire describe agent-api
aspire describe controller-api

# 前端
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web test

# 后端回归（本需求零源码改动）
pnpm --dir servers/agent-api test
pnpm --dir tests/api test

# E2E
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e run test:isolated
```

## 11. 相关文档

- 关联技术提案：[[../proposals/20261214-feat-monaco-inline-annotation.md]]
- 关联 PRD：[[../../product/draft/20261214-monaco-inline-annotation.md]]
- 独立 API spec：[[20261214-feat-monaco-inline-annotation-api-spec.md]]
- 前端测试架构：[[../frontend-testing-architecture.md]]
- 前端规范：[[../frontend-rules.md]]
- UI/UX 规范：[[../ui-ux-standards.md]]
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 既有提案：[[20261105-feat-session-interaction-content-preview.md]]、[[20261214-feat-review-experience-polish.md]]
