---
description: Markdown / HTML 批注精度与通用批注体验优化（Issue #767）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：零对外契约与零数据库变更（仅前端内部 iframe 消息协议 v1 与锚点语义收紧）、Markdown 三级选区映射（DOM 文本节点索引 → 字符串检索 → 块级降级）与 3 个固定静态名称的 CSS Custom Highlight 注册表、HTML 预览内容版本化与运行时 setMode/syncHighlights 双向收敛、innerHtml 递归净化与 CSS.escape + round-trip 唯一性命中、批注弹层固定层视口避让与快捷键、批注列表限高/折叠/编辑/定位、代码预览共享弹层与列表能力；含 F1~F30 代码事实核对、D1~D20 计划期裁决（含上游 3 项待确认事项与返工 6 项阻断修复：双模式共用定位入口与预览态 locateFailedIds、两套列表编辑快捷键、MarkdownContent sourcepos 透传口径、预览态 tabIndex 焦点回落）、T-MAP/T-HL/T-SEL/T-PROTO/T-INJ/T-POP/T-LST/T-MDC/T-MDP/T-HTP/T-CODE/T-REV/T-LOC 测试矩阵、API-MHA1~11 独立 API spec 与上线单
type: Permanent
---

# Markdown / HTML 批注精度与通用批注体验优化 - 实现计划

**功能名称**：Markdown / HTML 批注组件精度、状态同步与通用批注列表体验优化（Issue #767）
**关联提案**：[[../proposals/20261214-feat-markdown-html-annotation-precision.md]]（v1.1，评审通过）
**关联 PRD**：[[../../product/draft/20261214-markdown-html-annotation-precision.md]]（v1.1，评审通过）
**关联契约**：[[../../../contracts/agent-session.graphql]]（**零 schema 变更**）、[[../../../contracts/observability.md]]（仅复用字段字典，无新增字段）
**关联 Issue**：[Deliay/z-agent-gear#767](https://github.com/Deliay/z-agent-gear/issues/767)（父 [#756](https://github.com/Deliay/z-agent-gear/issues/756)，P1）
**计划版本**：v1.1（返工修订）
**创建日期**：2026-12-14
**feat-branch**：`feature/20261214-markdown-html-annotation-precision`
**主 PR**：[Deliay/z-agent-gear#823](https://github.com/Deliay/z-agent-gear/pull/823)（base: `main`；本计划与独立 API spec 随该 PR 追加提交）
**领域模型影响**：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md` 追加一条「锚点高亮/选区映射/iframe 消息协议为纯前端呈现与传输实现，不属于领域契约」的口径澄清；锚点语义本身已由上游提案同步（`00-上下文概览.md` 批注锚点口径、`01-聚合与实体.md` `SessionReview.fileReviews`），本计划不新增实体、字段、索引、状态机、领域事件与权限变化。
**独立 API spec**：[[20261214-feat-markdown-html-annotation-precision-api-spec.md]]

> 本计划是 [[../proposals/20261214-feat-markdown-html-annotation-precision.md]]（技术方案，已审核通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型、状态机以提案为准并引用其路径）。本计划只做：目标与范围、contract / backend / frontend / infra / qa 任务与精确文件改动、实现顺序与依赖、TDD 与 DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对（F）与计划期裁决（D）、验收 checklist。
>
> **上游审核 3 项待确认事项的落地裁决**（详见 §8.2）：① 两份上游文档头版本递增为 `v1.1`，与黑板返工摘要对齐（D1，属文档元数据，不改内容）；② `CodePreview` 不新增触发按钮，无 `anchorRect` 时锚定编辑器容器右上安全区并做视口钳制（D2）；③ HTML 1.5s 就绪超时仅在「需要交互能力」时启动（评审模式或开启批注模式；终态定位属交互，纯只读预览不启动）（D3）。
>
> **v1.1 返工修订（针对实现方案审核 6 项阻断）**：① FE-12/13/14 补齐预览态与受控态共用的 `locateComment` 入口、本地 `locateFailedIds`（FE-19）与 HTML `locateEnabled = controlled || annotate` + `requestId` 映射（§3.3.3、D19）；② FE-11/FE-15 补齐两套列表编辑快捷键与「删除正在编辑的批注」边界（T-LST7/8、T-REV3/4）；③ FE-9 改为只消费 `withSourcepos` 注入的 `data-sourcepos`、透传前剥离 `node`，并补 `annotate=false` 无 sourcepos 断言（T-MDC5）；④ API spec `API-MHA8` 改为独立 PENDING 评审并补无 token 写隔离；⑤ 补 `respondFileReads` 与 `fs:read-file` 应答夹具（API-MHA10）；⑥ `API-MHA6` 改为「先建流后创建」并统一 `next(predicate, timeout)` 过滤；同时落实 `tabIndex` 焦点回落（D20）与 `git diff origin/main...HEAD` 零漂移校验方式。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为六组可执行改动，**全部在 `apps/agent-web`**（服务端零改动）：

1. **Markdown 精确选区（frontend）**：以「块内 DOM 文本节点索引」为主路径，把任意局部选区映射为源文 0-based 半开区间；跨行内格式按索引连续；索引不可用时字符串检索消歧；仍失败时降级为所在块区间。围栏代码块（有/无语言、mermaid 源码）可批注。纯空白/空选区与容器外选区不产生批注。
2. **无侵入高亮（frontend）**：删除 `range.surroundContents(<mark>)`；改用 CSS Custom Highlight API 的 3 个固定静态名称（`zag-md-pending` / `zag-md-comment` / `zag-md-locate`），模块级注册表按 `instanceId → commentId → Range` 分桶投影，增删改与内容变更只清理本实例 Range；能力缺失降级。
3. **HTML 状态双向同步（frontend）**：`srcDoc` 只随内容版本重建；批注模式经 `zag:setMode` 运行时切换（0 次重载）；父级为「本次选择 + 已批注」唯一权威，子级 click 只上报意图，父级 `syncHighlights` 收敛；父级 `clearSelection` 清理临时选中；重复点击不反向错乱。
4. **锚点净化与可靠定位（frontend）**：回传 `innerHtml` 克隆节点递归剥离全部 `data-zag-*` 与注入节点；`CSS.escape` + 属性选择器兜底 + 唯一性短路 + round-trip 校验；`</body>` 取最后一个匹配；Markdown 定位前强制区间与 `slice===text` 校验，失效回执 `locate-not-found`。
5. **弹层与列表体验（frontend）**：`AnnotationPopup` 固定层定位 + 上下翻转 + 水平钳制 + 内部滚动 + `Cmd/Ctrl+Enter`/`Esc`（IME 不误提交）；`AnnotationList` 限高滚动、折叠计数、就地编辑、点击定位、定位失败提示；`CodePreview` 复用共享弹层与列表能力。
6. **质量与交付（qa / infra）**：L2 单测与真实浏览器用例覆盖映射、高亮、协议、弹层、列表与溢出；L3 产出独立 API spec 作为「零后端变更」的消费面回归契约；发布与回滚仅涉及 `agent-web` 静态构建。

### 1.2 在范围

- `apps/agent-web` 的 `src/lib/preview/**`、`src/components/session/**`（预览与评审共用链路）、`src/index.css` 与对应测试。
- 前端内部契约：iframe 消息协议 v1（`zag:` 命令/事件）、Markdown 映射降级等级、锚点有效性校验、预览日志事件名。
- 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md` 的口径澄清（见 §4.2）。
- 上游文档元数据：PRD 与提案版本号 `v1.0 → v1.1`（D1）。
- `tests/api/src/agent-api/` 新增独立消费面回归 spec（见 [[20261214-feat-markdown-html-annotation-precision-api-spec.md]]）。
- 既有测试的断言回填（`MarkdownPreview.test.tsx` 的 `<mark>` 断言、`html-inject.test.ts` 的「零注入」断言等）。

### 1.3 不在范围

- **任何服务端代码改动**：`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller` 与 `packages/agent-controller` 全部零改动（理由与证据见 §3.2）。
- **`apps/admin-web` 零改动**（管理后台无预览批注界面）。
- GraphQL / OpenAPI / SSE / 数据库 schema、字段、索引、迁移、服务端校验规则与评审状态机。
- Agent 侧如何解析/执行批注提示词；提示词格式（`annotations-to-part.ts`）保持不变。
- 代码预览的逐行选择模型（点击/Shift 连选、按行锚点）与 Monaco 本体改造；仅共享弹层/列表能力。
- 评审生命周期加固（#764）、评审触发体验（#759）与移动端逐元素批注能力扩展。
- 新增全栈 E2E（本需求纯前端，按 `frontend-testing-architecture.md` 下沉到 L2 browser；仅执行既有 E2E 回归）。
- 引入第三方高亮/富文本/Markdown 解析库；引入新的全局状态库。
- 产品方案与技术方案的重写。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与文档<br/>内部协议 v1 类型/守卫（无外部契约）<br/>上游版本号 v1.1 + 领域模型口径澄清"]
    P1["Phase 1 lib 纯函数<br/>markdown-selection / markdown-highlight<br/>html-selector+净化 / html-protocol / html-inject<br/>preview-events 日志常量"]
    P2["Phase 2 共享交互组件<br/>AnnotationPopup 固定层+快捷键<br/>AnnotationList 限高/折叠/编辑/定位"]
    P3["Phase 3 Markdown 链路<br/>MarkdownContent sourcepos 透传<br/>MarkdownPreview 精确映射+高亮对账+定位校验"]
    P4["Phase 4 HTML 链路<br/>HtmlPreview 内容版本化 + 消息编排<br/>选择集合父级权威 + selector-invalid"]
    P5["Phase 5 代码与评审回归<br/>CodePreview 共享弹层/列表<br/>ReviewPanel/ReviewCommentList 零回归验证"]
    P6["Phase 6 QA 收口<br/>L2 browser + API-MHA1~11 + 全量回归 + 上线单核对"]

    P0 --> P1 --> P2
    P1 --> P3
    P1 --> P4
    P2 --> P3
    P2 --> P4
    P3 --> P5
    P4 --> P5
    P5 --> P6
```

**依赖与并行约束**：

- **P0 先落内部协议类型与文档**：协议信封/类型/守卫是 P1 `html-inject`、P4 `HtmlPreview` 的共同输入；外部 GraphQL/OpenAPI 零变更，无需等待服务端。
- **P1 全部为纯函数/纯模块**：可 100% 单测，先红后绿。`markdown-selection` 与 `markdown-highlight` 并行；`html-selector`（含运行时代码片段）先于 `html-inject`。
- **P2 独立于 P3/P4**：弹层与列表是共享组件，先完成可被三类预览同时消费。
- **P3 / P4 可并行但必须共用 P1 的映射/协议**：禁止第二套实现（提案 §5.2 约束）。
- **P5 最后接线**：`CodePreview` 仅替换弹层/列表，不改行选与定位语义；`ReviewPanel` 不改受控接口，只做回归。
- **P6**：`tests/api` 与 `tests/e2e` 不与前端 L2 并行跑在同一套服务上；API 套件串行。

### 2.1 关键约束（提案 §5.2，实现期不得回退）

- **不改 React 托管 DOM**：高亮只用 highlight 投影；HTML 临时态只在 iframe 子文档设置 `data-zag-*`。
- **单一权威**：Markdown/HTML 批注集合与 HTML 选择集合均以父级状态为真相；子文档不推导、不持权威。
- **零外部契约**：不新增/修改 GraphQL、OpenAPI、SSE 与数据库；不新增后端 env。
- **日志唯一出口**：只用 `src/lib/logger.ts`；事件名固定、正文/`innerHtml`/token 不入日志；生产默认静默。
- **UI/UX**：≥12px 字号、语义 token、中文文案、`focus-visible`、`prefers-reduced-motion`、窄屏无横向溢出。
- **向后兼容**：旧评审草稿的块级 Markdown 锚点与既有 HTML selector 照常展示/定位；未知 `zag:` 消息静默忽略。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 contract

**结论：无对外契约变更**（提案 §3.1），仅新增前端内部协议 v1 的 TypeScript 契约与两份文档元数据修订。

| ID | 文件 | 改动 |
|---|---|---|
| C-1 | `apps/agent-web/src/lib/preview/html-protocol.ts`（新增） | 定义 `ZagPreviewEnvelope<T>`、命令/事件联合类型（`zag:setMode` / `zag:clearSelection` / `zag:syncHighlights` / `zag:locate` / `zag:ping` / `zag:ready` / `zag:select` / `zag:locate-result` / `zag:selector-invalid`）、字段上限常量（selector ≤2 KB、innerHtml ≤4000）、`isZagEnvelope` / `isZagCommand` / `isZagEvent` / `normalizeRect` 守卫；未知 `type`/版本不匹配返回 false |
| C-2 | `apps/agent-web/src/lib/preview/types.ts` | 仅新增前端内部类型：`MarkdownResolutionLevel = 'dom-exact' \| 'search' \| 'block'`、`MarkdownSelectionResolution`、`HtmlSelectionEntry`；`ReviewAnchor` / `ReviewComment` / `AnnotationBatch` **不改**；导出位置保持单一来源 |
| C-3 | `docs/product/draft/20261214-markdown-html-annotation-precision.md`（L9） | `PRD 版本: v1.0 → v1.1`（D1，仅元数据；**已在 `d785d4a5` 完成**，实现阶段只需核对不回退） |
| C-4 | `docs/engineering/proposals/20261214-feat-markdown-html-annotation-precision.md`（L10） | `技术提案版本: v1.0 → v1.1`（D1，仅元数据；**已在 `d785d4a5` 完成**） |
| C-5 | `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` | 「评审状态机」小节追加一条口径：锚点高亮投影、Markdown 选区映射与 HTML iframe `zag:` 消息协议均为纯前端呈现/传输实现，服务端不解析锚点内部结构，无对应字段与迁移（**已在 `d785d4a5` 完成**；§4.2） |
| C-6 | `contracts/agent-session.graphql` / `contracts/agent-session.openapi.yaml` / `contracts/observability.md` | **零改动**；P6 用 introspection + codegen 断言「零漂移」 |

**不做**：新增 `ReviewAnchor` 子类型、GraphQL `JSON` 标量替换、SSE 事件类型、OpenAPI 端点或字段、`contracts/` 下的任何编辑。

### 3.2 backend

**结论：零改动。** 逐服务核对（代码事实见 §8.1）：

| 服务 | 精确范围 | 结论与依据 |
|---|---|---|
| `servers/agent-api` | `src/models/session-review.ts`、`src/services/session-review-service.ts`、`src/services/session-review-validation.ts`、`src/graphql/schemas/session.ts`、`src/graphql/resolvers/session.ts` | **零改动**。`fileReviews` 为 `Mixed`，服务端只做「普通对象 → 总字节 → 键域/归一 → 值/元素/正文 → 条数」校验并白名单拷贝 `id/anchor/body/createdAt`，`anchor` 原样透传；新锚点语义不进入服务端判定（F12/F13） |
| `servers/admin-api` | 全部 | **零改动**；管理后台无预览批注读写面 |
| `servers/controller-api` | `src/services/session-command.ts`、`fs-*`、`mcp-relay.ts` | **零改动**；本需求不新增文件读取/消息/协议事件，全部在浏览器内存完成 |
| `servers/cloud-controller` | 全部 | **零改动**；不涉及云端工作容器、harness 或镜像 |
| `packages/agent-controller` | `src/**` | **零改动**；不涉及 `fs:read-file`、bridge、MCP relay |
| 迁移 | `servers/agent-api/src/migrations/**` | **零新增**；不新增集合/字段/索引（§6） |

**禁止**：以「便于校验锚点」为由在服务端解析 `anchor`、扩大 `ReviewAnchor` 校验或新增错误码——这会破坏「服务端视为不透明 JSON」的既有契约与旧草稿兼容。

### 3.3 frontend（`apps/agent-web`；`apps/admin-web` 零改动）

#### 3.3.1 纯函数与模块层（`src/lib/preview/`）

| ID | 文件 | 精确改动 |
|---|---|---|
| FE-1 | `lib/preview/markdown-sourcepos.ts` | 保留 `buildLineOffsets` / `parseSourcePos` / `sourcePosToOffsets` / `unionOffsets`；新增 `blockRangeAtOffset(source, lineOffsets, offsets)`（按包含关系返回最小块区间）；把 `mapSelectionToSource` 标注 `@deprecated` 仅保留给兼容测试，生产路径改走 FE-2 |
| FE-2 | `lib/preview/markdown-selection.ts`（新增） | 核心映射模块：`buildRenderedIndex(blockEl, blockSource)`（DOM 文本节点 → 源文偏移；跳过行内标记语法的固定字符类：`* _ ~ \``、`[`/`](...)` 链接目标、HTML 标签、反斜杠转义）；`resolveMarkdownSelection({ range, container, source, lineOffsets })` 返回 `{ anchor, level }`，依次尝试 `dom-exact` → `search`（`text` 在块源文中的唯一命中）→ `block`（所在块区间）；`selectionInsideContainer(range, container)`；`buildRangeFromOffsets(root, source, lineOffsets, start, end)`（源文区间 → DOM `Range`，供高亮/定位）；`isMarkdownAnchorValid(anchor, source)` 强制 `0 <= start < end <= source.length` 且 `source.slice(start,end) === anchor.text`；纯空白/空选区返回 `null`；反向选区取 `min/max` |
| FE-3 | `lib/preview/markdown-highlight.ts`（新增） | 3 个固定名常量 `zag-md-pending` / `zag-md-comment` / `zag-md-locate`；能力探测 `isHighlightSupported()`（`CSS.highlights` + `Highlight` 均存在）；模块级注册表 `Map<instanceId, Map<commentId, Range>>` 与 `pending/locate` 单条槽位；`registerInstance` / `setPending` / `syncComments(instanceId, entries)`（按 id 增量 add/delete/重建）/ `setLocate`（2s 自动清除）/ `clearInstance` / `destroyInstance`；每次变更只投影本实例 Range 到共享 3 个 `Highlight` 实例；卸载/内容变更只清本实例 |
| FE-4 | `lib/preview/html-selector.ts` | 重写选择器与净化：`cssEscapeIdent` 优先 `CSS.escape`，无该 API 时用覆盖 `]`、数字开头、空格、引号等字符的确定性转义；`computeSelector(element, root?)` 的 `id`/`data-testid` 仅在 `querySelectorAll(...).length === 1` 时短路，否则继续 `tag:nth-of-type(n)` 结构路径；`isSelectorRoundTripUnique(doc, selector, target)`；`stripZagAttributes(root)`（克隆节点递归删除 `data-zag-hover/selected/annotated/highlight` 与 `[data-zag-preview-style]` / `script[data-zag-preview]`）；`sanitizeInnerHtml(element, limit=4000)` 按码点截断并返回 `{ innerHtml, truncated }`；导出 `SELECTOR_RUNTIME_SOURCE`（供注入脚本同源嵌入，禁止两份算法漂移） |
| FE-5 | `lib/preview/html-protocol.ts` | 见 C-1；额外提供 `buildEnvelope(token, type, payload, requestId?)` 与 `isAllowedRect(rect)`（仅数值且有限） |
| FE-6 | `lib/preview/html-inject.ts` | 重写注入模板为协议 v1：**始终注入**样式与运行时（空闲态不加 hover/click 监听），`initial` 由调用方传入（`HtmlPreview` 固定 `{annotate:false,locate:false}`，就绪后统一 `setMode`）；`SELECTION_STYLE` 新增 `[data-zag-annotated]` 规则（与 `data-zag-selected` 区分：前者为已批注、后者为本次选择，对齐提案 §3.3）；处理 `zag:setMode` / `zag:clearSelection` / `zag:syncHighlights` / `zag:locate` / `zag:ping`；启动时回发 `zag:ready{capabilities}`；子侧 click 只上报 `zag:select{selector,innerHtml,truncated,selected,rect}`（乐观值），失败上报 `zag:selector-invalid{reason}`；`zag:locate` 回执带 `requestId`；`</body>` 用 `lastIndexOf` 大小写不敏感取**最后**匹配；token 逐字 JSON 编码；未知消息静默忽略；删除 `esc` 手写正则与 `buildSelectionScript(token, annotate)` 旧签名 |
| FE-7 | `lib/preview/preview-events.ts`（新增） | 固定事件常量与轻量封装：`preview.markdown.unmappable/fallback`、`preview.highlight.unsupported`、`preview.html.selector-invalid/not-ready/message-dropped`、`preview.locate.not-found`；只允许结构化字段（`resolutionLevel` / `blockLengthBucket` / `commentCount` / `selectorLength` / `reason`），不透传正文 |
| FE-8 | `lib/preview/annotation-label.ts` / `annotations-to-part.ts` | **行为零改动**；仅为 FE-9/FE-10 提供锚点摘要与 `title`（已存在）；新增单测锁定「innerHtml 摘要截断」与「markdown 引文块」不回归 |

#### 3.3.2 组件层（`src/components/session/`）

| ID | 文件 | 精确改动 |
|---|---|---|
| FE-9 | `components/session/MarkdownContent.tsx` | `pre(props)` 与 `code(props)` **不直接读取 `node.position`**，只消费 `withSourcepos` 注入的 `data-sourcepos`；两者在透传 `...rest` 前显式解构剥离 `node`（避免 hast 节点落到 DOM 触发 React 警告）；`pre` 仅在 `rest['data-sourcepos']` 存在时用 `<div data-sourcepos=…>` 包裹 `MermaidBlock` / `CodeBlock`，普通 `<pre>` 直接透传；`annotate=false` 仍走 `BASE_COMPONENTS`，不输出任何 `data-sourcepos`（零开销约束不变） |
| FE-10 | `components/session/preview/AnnotationPopup.tsx` | 新增 `anchorRect?: DOMRect-like`、`containerRect?`、`shortcutHint?`；`createPortal` 到 `document.body` + `position: fixed`；按「下方空间 < 弹层高度 → 向上翻转」「水平钳制到 `[8, innerWidth-width-8]`」「`max-height` + 内部 `overflow-y-auto`」布局；`keydown` 处理 `Cmd/Ctrl+Enter`（非空提交）与 `Esc`（取消），`event.isComposing \|\| keyCode === 229` 时忽略；打开聚焦输入框（保留焦点，选区可见性由高亮保证）；关闭后焦点回到预览容器（由父级 `focus()` 兜底） |
| FE-11 | `components/session/preview/AnnotationList.tsx` | 新增 `onUpdate?(id, body)`、`onLocate?(id)`、`locateFailedIds?: ReadonlySet<string>`、`collapsible?: boolean`、`emptyText?`；折叠头显示条数（`tabular-nums`）；列表 `max-h-48 overflow-y-auto`；就地编辑（`保存/取消`，空内容禁用保存）；编辑 `<textarea>` 支持 `Cmd/Ctrl+Enter` 保存（非空）与 `Esc` 取消，`isComposing \|\| keyCode === 229` 时忽略；删除正在编辑的条目时退出编辑态并清空 draft（`useEffect` 监听 `comments`）；每条显示锚点摘要（`title` 完整值，`truncate` 展示）与 `位置已变化`；点击整行定位；删除保留；长文本 `break-words` + `min-w-0` |
| FE-12 | `components/session/preview/MarkdownPreview.tsx` | 用 FE-2 替换块级并集映射；`mouseup` 先 `selectionInsideContainer` 判定：容器外静默（`selection-outside`），容器内失败提示（`selection-unmappable`）；确认/取消清理 `pending` Range 与 `zag-md-pending`；`effectiveComments` 变化时调用 FE-3 `syncComments`（预览与评审模式共用）；删除/确认回传/内容变更/卸载清本实例高亮与定位；**抽出 `locateComment(commentId)` 受控/预览共用入口（删除 `if (!controlled)` 门控）**：受控态由 `activeCommentId` effect 调用并回传 `onLocateResult`，预览态由 `AnnotationList.onLocate` 调用；定位前 `isMarkdownAnchorValid`，失败统一走 FE-19 写本地 `locateFailedIds`；成功 `buildRangeFromOffsets` + `zag-md-locate`（能力缺失时降级到块 `scrollIntoView` + 临时 class）；弹层传 `anchorRect`（`range.getBoundingClientRect()`）与 `containerRect`；`md-content` 补 `tabIndex={-1}` 以支持弹层关闭后焦点回落（D20）；列表接 FE-11 的 `onUpdate/onLocate`；`logger` 走 FE-7 |
| FE-13 | `components/session/preview/HtmlPreview.tsx` | 内容版本化：`contentVersion` 状态仅在 `html` 变化时 +1，`token` 随之更换，iframe `key={contentVersion}`；`srcDoc` 只依赖 `{html, token}`，`injectSelectionScript` 的 `initial` 固定为 `{ annotate: false, locate: false }`，当前模式统一在 `zag:ready` 后经 `zag:setMode` 冲刷（模式切换不重建）；维护 `childReady`、命令队列、`selection`（父级权威）/`annotatedSelectors`（来自 `effectiveComments` 的 html 锚点）；`setAnnotate`/受控 `selectEnabled` 变化只发 `zag:setMode`，就绪前入队；收到 `zag:ready` 冲刷队列并下发 `syncHighlights`；`zag:select` 仅作为意图 → 父级基于集合增删后回发 `syncHighlights`（忽略子侧 `selected` 作为真相）；`zag:selector-invalid` → toast「该元素暂不支持批注」+ `warn`；`addComment`/删除/确认回传后发 `clearSelection` 与 `syncHighlights`；**`locateEnabled = controlled \|\| annotate`**（预览开启批注模式即启用子侧定位）；**抽出 `locateComment(commentId)` 受控/预览共用入口（删除 `if (!controlled)` 门控）**，内部按 `requestId → { commentId, timer }` 映射发送 `zag:locate` 并等待 `zag:locate-result`（3s 超时回执 `not-found`），不依赖 `activeCommentId` 闭包；受控态由 `activeCommentId` effect 调用并回传 `onLocateResult`，预览态由 `AnnotationList.onLocate` 调用并走 FE-19 写本地 `locateFailedIds`；删除/清空/内容变更时清理映射与定时器；就绪超时（D3）仅在 `selectEnabled \|\| locateEnabled` 时启动 1.5s，迟到 ready 自动恢复；弹层锚定优先级「触发按钮矩形 → 最近有效选中元素矩形（换算并校验仍在 iframe 视口） → 容器」；列表接 FE-11 |
| FE-14 | `components/session/preview/CodePreview.tsx` | 弹层改传 `anchorRect`：优先 Monaco `getScrolledVisiblePosition({lineNumber,column:1})` + 宿主 `getBoundingClientRect()`；无该 API 时锚定宿主右上安全区（D2）；**抽出 `locateComment(commentId)` 受控/预览共用入口（删除 `if (!controlled)` 门控）**：受控态由 `activeCommentId` effect 调用并回传 `onLocateResult`，预览态由 `AnnotationList.onLocate` 调用并走 FE-19 写本地 `locateFailedIds`；定位仍按行号（`revealLineInCenter` + 装饰），越界回执 `not-found`；列表接 FE-11（编辑/定位/限高/折叠）；**不改**行选/Shift 连选与 `AnnotationBatch{source:'code'}` |
| FE-15 | `components/session/preview/ReviewCommentList.tsx` | **补齐编辑快捷键**（不再「行为零改动」）：编辑 `<textarea>` 支持 `Cmd/Ctrl+Enter`（非空保存）/ `Esc`（取消）与 `isComposing \|\| keyCode === 229` 忽略，与 FE-11 同口径；删除正在编辑的批注时退出编辑态与清空 draft **复用既有 `useEffect`（`comments` 不含 `editingId` 即退出）并补断言**；折叠/限高/删除/定位/`locateFailedIds` 不变；补 `T-REV3/T-REV4` |
| FE-16 | `components/session/preview/ReviewPanel.tsx` | **零改动**：受控 props（`mode/comments/editable/activeCommentId/onAddComment/onLocateResult`）签名不变；仅验证 Markdown/HTML 评审态高亮与定位走 FE-12/FE-13 同一路径 |
| FE-17 | `components/session/preview/PreviewPane.tsx` | **零改动**：继续传 `source/html/filePath/truncated/onConfirm`；内容版本由 FE-13 内部派生 |
| FE-18 | `src/index.css` | 新增 3 条全局静态规则 `::highlight(zag-md-pending)` / `::highlight(zag-md-comment)` / `::highlight(zag-md-locate)`（warning 语义 `color-mix(in oklch, var(--warning) …)`，亮/暗可读）；删除 `.md-annotation-highlight`（不再注入 `<mark>`）；保留 `.md-annotation-locate` 作为高亮能力缺失时的定位降级样式；`prefers-reduced-motion` 下不加过渡 |
| FE-19 | `components/session/preview/useLocateFeedback.ts`（新增） | 共享定位失败反馈 hook：`locateFailedIds` 集合 + `markLocated(id)` / `markFailed(id)` / `reset()`；在批注被删除、`source`/`html`/`contentVersion` 变化、确认回传/清空时自动清理；供 FE-12 / FE-13 / FE-14 预览态复用，避免三份重复状态 |

#### 3.3.3 双模式定位入口（FE-12 / FE-13 / FE-14 共用契约）

```ts
// 三类组件内部统一签名（实现细节各自不同，语义一致）
type LocateOutcome = 'located' | 'not-found';
type LocateComment = (commentId: string) => LocateOutcome | Promise<LocateOutcome>;
```

- **入口统一**：组件内以 `locateComment` 为唯一入口，不再写 `if (!controlled || !activeCommentId) return`。受控态由 `activeCommentId` effect 调用并把结果回传 `onLocateResult`；预览态由 `AnnotationList.onLocate` 调用，结果写入 FE-19 的本地 `locateFailedIds`。
- **预览态失败反馈**：`not-found`/超时 → 该条显示「位置已变化」；批注删除、`source`/`html`/`contentVersion` 变化、确认回传/清空时 `reset()`；不阻断编辑、删除与提交。
- **HTML 异步定位**：`locateComment` 返回 Promise，内部 `requestId → { commentId, timer }` 映射；`zag:locate-result` 按 `requestId` 结算（3s 超时判 `not-found`），组件卸载/内容变更清理全部 timer 与映射。
- **Markdown / Code 同步定位**：锚点校验/行号校验失败直接返回 `not-found`；成功滚动并高亮，返回 `located`。

#### 3.3.4 前端测试文件（新增/回填）

| ID | 文件 | 改动 |
|---|---|---|
| FE-T1 | `lib/preview/__tests__/markdown-selection.test.ts`（新增） | 见 §5 `T-MAP*` |
| FE-T2 | `lib/preview/__tests__/markdown-highlight.test.ts`（新增） | 见 §5 `T-HL*` |
| FE-T3 | `lib/preview/__tests__/html-selector.test.ts` | 扩写 `T-SEL*`（保留既有用例并回填新签名） |
| FE-T4 | `lib/preview/__tests__/html-selector-runtime.test.ts`（新增） | 用 `new Function('document', SELECTOR_RUNTIME_SOURCE)` 在 jsdom 执行，与 TS 版 `computeSelector` 对同一批 fixture 输出逐字一致（`T-SEL9`） |
| FE-T5 | `lib/preview/__tests__/html-protocol.test.ts`（新增） | 见 §5 `T-PROTO*` |
| FE-T6 | `lib/preview/__tests__/html-inject.test.ts` | 重写为协议 v1；删除「annotate=false && locate=false 原样返回」断言，改为「始终注入空闲运行时 + 模式由 setMode 切换」 |
| FE-T7 | `lib/preview/__tests__/preview-events.test.ts`（新增） | 事件名/级别/字段白名单与「不打印正文」守卫 |
| FE-T8 | `components/session/preview/__tests__/AnnotationPopup.test.tsx`（新增） | 见 §5 `T-POP*` |
| FE-T9 | `components/session/preview/__tests__/AnnotationList.test.tsx`（新增） | 见 §5 `T-LST*` |
| FE-T10 | `components/session/preview/__tests__/MarkdownPreview.test.tsx` | 删除 `<mark>`/`surroundContents` 断言；回填精确区间、容器外静默、高亮注册表、锚点失效定位 |
| FE-T11 | `components/session/preview/__tests__/HtmlPreview.test.tsx` | 回填协议消息（setMode/ready/sync/clear/locate/selector-invalid）、内容版本与 key、父级集合收敛、超时与迟到 ready |
| FE-T12 | `components/session/preview/__tests__/CodePreview.test.tsx` | 回填共享弹层锚定与列表编辑/定位；行选语义不变 |
| FE-T13 | `components/session/MarkdownContent.test.tsx` | 新增围栏代码块（有/无语言/mermaid）`data-sourcepos` 透传断言 |
| FE-T14 | `components/session/preview/__tests__/AnnotationPopup.browser.test.tsx`（新增） | 真实 Chromium 视口避让/内部滚动/快捷键（§5 `T-POP-B*`） |
| FE-T15 | `components/session/preview/__tests__/AnnotationList.browser.test.tsx`（新增） | 限高、无横向溢出、窄视口（§5 `T-LST-B*`） |
| FE-T16 | `components/session/preview/__tests__/MarkdownPreview.browser.test.tsx`（新增） | 真实高亮注册（`CSS.highlights`）、选区高亮、无 `<mark>` |
| FE-T17 | `components/session/preview/__tests__/HtmlPreview.browser.test.tsx`（新增） | 真实 iframe：模式切换 0 重载（文档内标记保留）、父子高亮收敛 |
| FE-T18 | `components/session/preview/__tests__/ReviewPanel.browser.test.tsx` / `ReviewPanel.test.tsx` | 仅回归：评审受控接口零变化、定位失败提示与只读终态；补编辑快捷键与删除编辑项断言（T-REV3/T-REV4） |
| FE-T19 | `components/session/preview/__tests__/useLocateFeedback.test.ts`（新增） | 失败标记增删、删除批注/内容变化/确认清空自动清理（T-LOC1~3） |

### 3.4 infra

**结论：无新增基础设施、无部署拓扑变更、无数据库迁移。**

| 项 | 结论 |
|---|---|
| 构建与发布 | 仅重建 `apps/agent-web`（Vite → 静态产物），沿用既有静态托管/网关链路；`aspire/AgentGear.AppHost` 与 `aspire/manifest/docker-compose.yaml` 不改 |
| 服务端 | `agent-api` / `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` 不发布、不重启 |
| 数据 | 无 MongoDB 集合/字段/索引/迁移；无 Redis key 变化 |
| 环境变量 | **无新增**；可选验证用 `VITE_LOG_LEVEL=debug`（只影响前端控制台，构建期注入） |
| 监控 | 不新增后端指标/告警；前端降级事件仅在 DEV 或显式 `VITE_LOG_LEVEL` 输出（§7.3） |
| 特性开关 | 无。默认行为即新行为；旧客户端/旧草稿按 §7.2 兼容 |

### 3.5 qa

| ID | 文件 | 改动 |
|---|---|---|
| QA-1 | `tests/api/src/agent-api/markdown-html-annotation-precision.test.ts`（新增） | 落地 API spec 的 `API-MHA1~11`（独立可执行，见 [[20261214-feat-markdown-html-annotation-precision-api-spec.md]]） |
| QA-2 | `tests/api/src/agent-api/markdown-html-annotation-precision-support.ts`（新增） | 夹具与 helper：fake controller、MCP token、创建会话、提交/读取/SSE 断言（复用 `session-review.test.ts` 范式，不复制其断言） |
| QA-3 | `tests/api/AGENTS.md` | **零改动**（不维护手工用例清单） |
| QA-4 | `tests/e2e/src/session-preview.spec.ts` | **零新增用例**；仅作为 P6 回归执行（纯前端下沉 L2，遵循 E2E 准入红线） |
| QA-5 | `apps/agent-web` 测试 | 见 FE-T1 ~ FE-T18；`pnpm test:unit` / `pnpm test:browser` 全绿 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

| 阶段 | 第一个红灯用例（示踪子弹） | 绿的最小实现 | 重构候选 |
|---|---|---|---|
| P0 | `T-PROTO1`：未知 `type` / 版本不匹配 / 缺 `token` 必须被守卫拒绝 | `html-protocol.ts` 白名单 + 类型守卫 | 抽取 `isPlainObject` / `normalizeRect` 复用 |
| P1a 映射 | `T-MAP1`：段落内「world」选区 → `dom-exact` 且 `slice===text` | `buildRenderedIndex` + 双向边界换算 | 提取块内文本节点遍历器；缓存按 `source` 失效 |
| P1b 高亮 | `T-HL1`：注册两个实例各自 comment，`CSS.highlights` 只出现 3 个固定名且互不覆盖 | 注册表 + 投影器 | 用「期望集合」统一 pending/comment/locate 投影 |
| P1c 选择器 | `T-SEL1`：`id="123"` 生成合法 selector 并 round-trip 命中 | `CSS.escape` + 兜底 + 唯一性短路 | 运行时代码片段与 TS 实现共用同一算法源 |
| P1d 注入 | `T-INJ1`：`</body>` 出现在脚本字符串中时仍插入最后一个 `</body>` 前 | `lastIndexOf` 大小写不敏感 | 抽出 `injectAtBodyEnd` 纯函数 |
| P2 | `T-POP1`：`Cmd+Enter` 非空提交、空内容不提交；`Esc` 取消 | 键盘处理 + 固定层布局 | 抽 `computePopupPosition(anchor, viewport, size)` 纯函数 |
| P3 | `T-MDP1`：划选「world」→ 批注 `anchor.text === 'world'`、`start/end` 精确 | FE-2 + FE-12 接线 | 选区解析与高亮投影解耦 |
| P4 | `T-HTP1`：切换批注模式不改 `contentVersion`/iframe key，仅发 `zag:setMode` | 内容版本化 + 队列 | 抽 `useHtmlProtocol` hook 收敛消息状态机 |
| P5 | `T-CODE1`：代码预览弹层有 `anchorRect` 时按视口翻转，无按钮也能定位 | 锚定优先级 | 抽共享 `useAnchorRect` |
| P6 | `API-MHA1`：精确 Markdown 锚点提交后回读逐字一致 | 无后端改动，固化为回归契约 | 与既有 `T-API-SR*` 互补而非合并 |

**纪律**：一次只加一个行为测试；红灯状态不重构；每个重构步骤后跑对应 `pnpm test:unit`；组件测试先写「可观察行为」（DOM/回调/消息），不断言内部字段。

### 4.2 DDD 领域模型落点（Domain Model Sync）

- **领域对象**：`SessionReview.fileReviews[*].anchor` 为既有值对象三形态，**不新增实体/聚合/限界上下文**；本次只收紧前端锚点语义（精确 Markdown 区间、HTML round-trip 唯一 selector、净化 innerHtml）。
- **领域模型同步**：
  - `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`：上游已写入「批注锚点口径」（Issue #767）；本计划追加一条「高亮投影、选区映射与 `zag:` 消息协议为纯前端呈现/传输实现，不属于领域契约；服务端不解析锚点」的口径澄清，防止后续把前端实现误升级为领域契约。
  - `docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`：上游已补充 `fileReviews` 单条结构与锚点形态引用，本计划不改（字段、索引、校验口径零变化）。
  - `02-上下文地图.md` 与 `00-领域模型库-索引.md`：不变（无上下文/文档增删）。
- **实现期回写规则**：若发现代码事实与领域模型不一致（如服务端新增/删除锚点字段、校验上限变化），以代码为准回写领域模型并在 §8.1 追加 F 条目；本计划预期无此类偏差。

## 5. 测试矩阵

> 层级按 `docs/engineering/frontend-testing-architecture.md`：unit = jsdom，browser = Vitest Browser Mode/Chromium，API = `tests/api`。ID 前缀 `T-MAP/T-HL/T-SEL/T-PROTO/T-INJ/T-POP/T-LST/T-MDC/T-MDP/T-HTP/T-CODE/T-REV/T-LOC`，API 用例见独立 spec。

### 5.1 Markdown 映射与锚点（unit）

| ID | 用例 | 断言 |
|---|---|---|
| T-MAP1 | 段落内局部选区 | `level='dom-exact'`；`source.slice(start,end) === text`；只含选中文字（行内符号除外） |
| T-MAP2 | 跨行内加粗/链接/行内代码 | 连续片段；`dom-exact`；不扩展到整段 |
| T-MAP3 | 跨块选区 | 首尾块取 `min/max`；`level` 为可用等级；`slice===text` |
| T-MAP4 | 反向选区（focus 在 anchor 前） | 归一为 `min/max`，不产生负区间 |
| T-MAP5 | 块内文本重复（同一单词出现两次） | `dom-exact` 仍命中正确位置（不依赖字符串检索） |
| T-MAP6 | DOM 索引失败、`selection.toString()` 在块源文唯一 | `level='search'`，命中唯一位置 |
| T-MAP7 | 字符串在块内多次出现 | 保守降级 `block`，不猜测 |
| T-MAP8 | 围栏代码块（有/无语言/mermaid） | 可解析出块区间；至少 `block` 可提交 |
| T-MAP9 | 纯空白/空选区 | 返回 `null`（无提示、不产生批注） |
| T-MAP10 | 容器外选区 | `selectionInsideContainer=false`，静默 |
| T-MAP11 | 锚点有效性：越界/负区间/`slice!==text` | `isMarkdownAnchorValid=false` |
| T-MAP12 | `buildRangeFromOffsets` 往返 | 源文区间 → Range → 反向解析回同一区间 |

### 5.2 高亮注册表（unit / browser）

| ID | 用例 | 断言 |
|---|---|---|
| T-HL1 | 两个实例各自 comment/pending | `CSS.highlights` 键集合严格为 3 个固定名；两实例 Range 不互相覆盖 |
| T-HL2 | 增量对账 | 新增/删除/区间变化只改变对应 Range；不重建整个 `Highlight` |
| T-HL3 | 卸载/内容变更 | 仅清本实例；他实例仍在 |
| T-HL4 | 能力缺失（删 `CSS.highlights`） | `highlightSupported=false`；不抛错；事件 `preview.highlight.unsupported` 每实例一次 |
| T-HL5 | pending 生命周期 | 至多一条；提交/取消即移除 |
| T-HL6 | locate 生命周期 | 至多一条；2s 自动移除 |
| T-HL7 | 目标 Range 越界/为空 | 跳过该条，不抛错 |

### 5.3 HTML 选择器与净化（unit）

| ID | 用例 | 断言 |
|---|---|---|
| T-SEL1 | 数字开头 `id`、含空格/引号/`]` | 生成合法 selector；`querySelector` round-trip 命中 |
| T-SEL2 | 唯一 `id` / `data-testid` | 短路为 `#id` / `[data-testid="…"]` |
| T-SEL3 | 重复 `id` / 重复 `data-testid` | 不短路，走 `tag:nth-of-type` 结构路径且唯一命中 |
| T-SEL4 | 全路径仍不唯一 | 返回失败；子侧上报 `selector-invalid` |
| T-SEL5 | `CSS.escape` 不存在 | 兜底转义仍 round-trip 命中 |
| T-SEL6 | 嵌套 `data-zag-*` | 递归全部剥离；注入的 script/style 不进入 innerHtml |
| T-SEL7 | innerHtml 4000/4001 字符（含代理对） | 按码点截断；`truncated` 正确；不切断代理对 |
| T-SEL8 | selector 长度 2 KB 边界 | 父级守卫接受/拒绝一致 |
| T-SEL9 | 运行时代码片段 vs TS 实现 | 同一 fixture 输出逐字一致（防算法漂移） |

### 5.4 协议与注入（unit）

| ID | 用例 | 断言 |
|---|---|---|
| T-PROTO1 | 未知 `type`/`v!==1`/无 `zagPreview`/token 不匹配 | 守卫返回 false（静默忽略） |
| T-PROTO2 | `rect` 非数值/NaN/Infinity | 丢弃矩形，不进入布局计算 |
| T-PROTO3 | selector/innerHtml 超限 | 拒绝并映射 `selector-invalid` 语义 |
| T-INJ1 | `</body>` 在脚本字符串中出现 | 注入到最后一个 `</body>` 前 |
| T-INJ2 | 文档无 `</body>` | 尾部追加 |
| T-INJ3 | 初始 `annotate=false` | 注入空闲运行时；不含 hover/click 监听 |
| T-INJ4 | `zag:setMode{annotate:true}` | 使用事件委托动态开启；不重建文档 |
| T-INJ5 | `zag:ping` | 回 `zag:ready{capabilities}` |
| T-INJ6 | `zag:clearSelection` | 仅清 `data-zag-selected`；`data-zag-annotated` 不动 |
| T-INJ7 | `zag:locate` 找不到 | 回执 `locate-result{status:'not-found'}` 且带 `requestId` |
| T-INJ8 | 选择器生成失败 | 回执 `zag:selector-invalid{reason}`，不上报正文 |

### 5.5 共享弹层与列表（unit）

| ID | 用例 | 断言 |
|---|---|---|
| T-POP1 | `Cmd/Ctrl+Enter` 非空 | 提交一次；空内容不提交 |
| T-POP2 | `Esc` | 取消一次；不提交 |
| T-POP3 | `isComposing`/keyCode 229 | 不提交、不丢字 |
| T-POP4 | 底部空间不足 | 向上翻转；最终矩形在视口内 |
| T-POP5 | 左右越界 | 水平钳制；不超出 `[8, innerWidth-8]` |
| T-POP6 | 超长内容 | 弹层 `max-height` + 内部滚动；按钮仍可达 |
| T-POP7 | 打开/关闭焦点 | 打开聚焦输入框；关闭回调后父级可恢复焦点 |
| T-LST1 | 空列表 | 显示 `emptyText` / 暂无批注 |
| T-LST2 | 折叠/展开 | 计数 `tabular-nums`；折叠后不渲染条目 |
| T-LST3 | 就地编辑 | 保存上抛 `(id, body)`；空白禁用；取消不改动 |
| T-LST4 | 点击定位 | 上行 `onLocate(id)`；失败 id 显示「位置已变化」 |
| T-LST5 | 长锚点/长正文 | `title` 完整；展示截断；无横向溢出（布局断言见 T-LST-B1） |
| T-LST6 | 删除 | 只删目标 id；其余不变 |
| T-LST7 | 编辑快捷键 | `Cmd/Ctrl+Enter` 非空保存；`Esc` 取消；`isComposing`/`keyCode 229` 忽略 |
| T-LST8 | 删除正在编辑的批注 | 编辑态退出、draft 清空、列表同步移除，无残留输入框 |

### 5.6 组件行为（unit）

| ID | 用例 | 断言 |
|---|---|---|
| T-MDC1 | 段落 `data-sourcepos` | 与既有行为一致 |
| T-MDC2 | 围栏代码块有语言 | 外层包装带 `data-sourcepos`，`CodeBlock` 正常渲染 |
| T-MDC3 | 围栏代码块无语言 | 同上 |
| T-MDC4 | mermaid 源码块 | `MermaidBlock` 外层带 `data-sourcepos` |
| T-MDC5 | `annotate=false` 纯预览 | 段落/代码块均**不输出** `data-sourcepos`；且 `<code>`/`<pre>` 无 `node` 属性泄漏 |
| T-MDP1 | 精确选区 → 提交 | `anchor.text` 为选中片段；`AnnotationBatch{source:'markdown'}` |
| T-MDP2 | 容器外选区 | 不弹层、不 toast、不影响已有输入 |
| T-MDP3 | 容器内不可映射 | 提示「该选择无法映射到原文」，不产生批注 |
| T-MDP4 | 新增批注 | 注册表出现 `zag-md-comment`；无 `<mark>` 注入 |
| T-MDP5 | 删除/确认回传/卸载 | 本实例高亮清空；他实例不受影响 |
| T-MDP6 | 评审态评论高亮 | 挂载即按 `comments` 投影；新增/删除同步 |
| T-MDP7 | 定位成功/失效 | 成功滚动 + `zag-md-locate`；失效 `not-found` |
| T-MDP8 | 高亮能力缺失 | 批注/编辑/删除/提交仍可用；仅无内联高亮 |
| T-MDP9 | **预览态点击列表定位成功** | `AnnotationList.onLocate(id)` → 滚动 + `zag-md-locate`；不调用受控 `onLocateResult` 也不被 `if (!controlled)` 拦截 |
| T-MDP10 | **预览态点击列表定位失败** | 失效锚点 → 该条显示「位置已变化」；删除该条/内容变更后失败标记清理 |
| T-HTP1 | 切换批注模式 | `contentVersion` 不变、iframe 不重建、仅 `zag:setMode` |
| T-HTP2 | `html` 变化 | 版本+token 换新；旧 token 消息丢弃 |
| T-HTP3 | ready 前点击/开模式 | 命令入队；ready 后按序冲刷 |
| T-HTP4 | 子侧 click | 父级集合权威；重复点击切换本次选择；已批注高亮不清 |
| T-HTP5 | `zag:selector-invalid` | toast + warn；不入选中集 |
| T-HTP6 | 确认/取消/删除/清空 | 发送 `clearSelection` + `syncHighlights`，两组集合一致 |
| T-HTP7 | `zag:locate` 回执超时 | 3s `not-found`；不阻断编辑 |
| T-HTP8 | 就绪超时 | 仅交互需求启动；纯只读不提示；迟到 ready 恢复 |
| T-HTP9 | **预览批注模式定位成功** | `locateEnabled = controlled \|\| annotate` 为真；点击列表发 `zag:locate`（带 `requestId`），收到同 id 回执 `located` 后滚动/高亮 |
| T-HTP10 | **预览批注模式定位失败/超时** | 回执 `not-found` 或 3s 超时 → 条目标记「位置已变化」；删除/清空/内容变更后清理映射、定时器与失败标记 |
| T-CODE1 | 弹层锚定 | 有行位置用行矩形；无 API 用容器右上；视口钳制 |
| T-CODE2 | 列表编辑/定位 | 编辑上抛；定位到行；越界 `not-found` |
| T-CODE3 | 行选/Shift 连选 | 与既有行为一致（零回归） |
| T-CODE4 | **预览态点击列表定位** | 不受 `if (!controlled)` 拦截；成功 `revealLineInCenter` + 高亮；越界时该条显示「位置已变化」 |
| T-REV1 | 评审受控接口 | `onAddComment` / `activeCommentId` / `editable` 语义零变化 |
| T-REV2 | 终态只读 | 可定位、不可新增/编辑/删除；「位置已变化」可显示 |
| T-REV3 | 评审列表编辑快捷键 | 编辑 `<textarea>`：`Cmd/Ctrl+Enter` 非空保存、`Esc` 取消、IME 组合中忽略 |
| T-REV4 | 删除正在编辑的评审批注 | 编辑态退出、draft 清空、列表与高亮同步移除 |

### 5.6.1 定位失败反馈（unit）

| ID | 用例 | 断言 |
|---|---|---|
| T-LOC1 | `markFailed` / `markLocated` | 集合按 id 增删；不误伤其他 id |
| T-LOC2 | 批注被删除/内容变更/确认清空 | 自动 `reset`，无残留「位置已变化」 |
| T-LOC3 | 卸载 | 不抛错、不跨实例串状态 |

### 5.7 真实浏览器（L2 browser）

| ID | 用例 | 断言 |
|---|---|---|
| T-POP-B1 | 视口 390×844，锚点贴近底部 | 弹层完整可见（`expectElementWithinViewport`） |
| T-POP-B2 | 长内容 + 窄视口 | 内部滚动；按钮可见；无横向溢出 |
| T-LST-B1 | 30 条批注 + 超长锚点 | 列表限高内部滚动；`expectNoHorizontalOverflow` |
| T-LST-B2 | 折叠/展开 | 正文区高度不被挤压（前后对比） |
| T-MDP-B1 | 真实 Chromium 划选 | `CSS.highlights` 含 3 个固定名；pending/comment 命中；DOM 中无 `mark.md-annotation-highlight` |
| T-HTP-B1 | 真实 iframe 模式切换 | 子文档内 `window.__marker`/滚动位置保持；文档不重建 |
| T-HTP-B2 | 父子收敛 | 点击 → 选中态；确认/删除 → `data-zag-annotated` 与列表一致 |

### 5.8 API（L3，独立 spec）

见 [[20261214-feat-markdown-html-annotation-precision-api-spec.md]] 的 `API-MHA1~11`；本计划只锁定：**零后端改动 + 锚点不透明透传 + 既有校验/隔离/SSE 不变**。

## 6. 数据模型与迁移执行顺序

### 6.1 数据库

| 对象 | 结论 |
|---|---|
| MongoDB 集合/字段/索引 | **无变更**。`SessionReview.fileReviews` 仍为 `Mixed`，`anchor` 为不透明 JSON |
| 迁移 | **无新增、无执行顺序**。不新增 `servers/agent-api/src/migrations/**`；发布前后均无需跑迁移 |
| Redis | 无新增 key / TTL / 频道 |
| 服务端校验顺序 | 不变：顶层 plain object → 总字节 ≤256 KiB → 键域/归一 → 值/元素/正文 ≤10,000 字符 → 单文件 ≤100 / 总计 ≤500（`session-review-validation.ts`） |

### 6.2 前端状态模型（实现顺序）

| 状态 | 归属 | 生命周期 / 失效条件 | 实现顺序 |
|---|---|---|---|
| 批注集合（预览） | `MarkdownPreview` / `HtmlPreview` / `CodePreview` 本地状态 | 确认回传后清空；卸载销毁 | P3/P4/P5 |
| 批注集合（评审） | `ReviewPanel` 草稿（#757 受控） | 面板决定；组件只读 | P5 回归 |
| pending（Markdown） | `MarkdownPreview`：`Range` + 解析结果 | 划选 → 提交/取消/模式关闭 | P3 |
| HTML 选择集 | `HtmlPreview` 父级数组（selector 去重） | 点击增删、确认、取消、清空、内容变更 | P4 |
| HTML 已批注集 | `HtmlPreview` 从 `effectiveComments` 的 html 锚点派生 | 批注增删、内容变更 | P4 |
| 高亮注册表 | `markdown-highlight` 模块级 + `instanceId` 作用域 | 实例卸载/内容变更/模式关闭清本实例 | P1 |
| iframe 会话状态 | `HtmlPreview`：`contentVersion` / `token` / `childReady` / 队列 / 当前模式 | `html` 变化换新 | P4 |
| 弹层位置 | `AnnotationPopup` 本地 | 打开时计算；`resize` 重算；不做滚动跟随 | P2 |

**执行顺序**：先落地 P1 的纯状态/纯函数，再接 P2 共享组件，最后 P3/P4/P5 组件接线；禁止先写组件再补纯函数（会把映射/协议语义埋进 JSX，无法回归）。

## 7. 上线单

### 7.1 发布步骤

1. **合入与构建**：主 PR #823 合并到 `main` 后，构建 `apps/agent-web`：`cd apps/agent-web && pnpm install --frozen-lockfile && pnpm run build`；产物 `dist/`。
2. **静态发布**：按既有 `agent-web` 发布链路替换静态产物（网关/静态托管不变）；无需发布任何后端服务。
3. **构建校验**：`pnpm run graphql:check`（零契约漂移）、`pnpm run lint`、`pnpm test`（unit + browser）全绿后才发布。
4. **冒烟（人工/自动化）**：
   - Markdown：长段落划选一句话 → 批注条目与回传均为该句；围栏代码块可批注；删除后高亮消失。
   - HTML：切换批注模式页面不重载、滚动保持；确认/取消/删除后选中态与列表一致；重复点击不反向。
   - 弹层：贴近底部向上避让；`Cmd/Ctrl+Enter` 提交、`Esc` 取消。
   - 列表：>10 条限高滚动、折叠计数、编辑、点击定位与「位置已变化」。
5. **发布顺序**：无服务端依赖，可独立发布；建议先于/独立于其他前端需求，避免与 #759/#764 同窗口叠加排查困难。

### 7.2 回滚方案

- **回滚动作**：重新部署上一个 `agent-web` 构建产物（按发布记录的上一个 commit/artifact）；无数据库、无迁移、无后端需要回滚。
- **数据兼容**：批注仅存在与会话/评审请求内存和既有 `fileReviews` JSON 中；新客户端产生的精确 Markdown 区间与 HTML selector 对旧客户端**可读**（旧 Markdown 定位按块包含关系仍能滚动；旧 HTML `querySelector` 仍能命中）。无脏数据需清理。
- **旧草稿**：块级 Markdown 锚点在新客户端按 `slice===text` 校验；内容未变则正常高亮/定位，内容已变则提示「位置已变化」，不指向错误文本。
- **回滚触发条件**：发布后出现白屏/渲染异常、批注主链路不可提交、iframe 消息风暴或明显卡顿；回滚后保留现场日志与用户会话 ID 供排查。

### 7.3 监控告警

本需求**不新增后端指标与告警**；前端事件仅在 `import.meta.env.DEV` 或显式 `VITE_LOG_LEVEL` 时输出（生产默认静默），用于发布前验证与开发期回归：

| 事件 | 级别 | 观测点 |
|---|---|---|
| `preview.markdown.unmappable` | debug | 容器内不可映射比例（应为 0，除特殊块） |
| `preview.markdown.fallback` | debug | `resolutionLevel` / `blockLengthBucket`；精确映射占比（回退升高需排查 `MarkdownContent` sourcepos） |
| `preview.highlight.unsupported` | info | 每实例一次；浏览器能力分布 |
| `preview.html.selector-invalid` | warn | 特殊 id/重复结构页面的失败率 |
| `preview.html.not-ready` | warn | iframe 运行时就绪失败（应为 0） |
| `preview.html.message-dropped` | debug | 来源/token/版本/字段非法（正常应为旧文档迟到消息） |
| `preview.locate.not-found` | debug | 内容变更后的陈旧锚点比例 |

**告警策略**：无新增后端告警；若发布后 `selector-invalid` 或 `not-ready` 在开发环境显著升高，按 §7.2 回滚并附日志。既有 `review.submit.rejected.*` 服务端日志与评审提交失败率继续沿用，不因本需求改变。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `VITE_LOG_LEVEL` | 无变更（既有可选） | 验证期可设 `debug`；生产不设（默认静默） |
| `VITE_API_URL` / `VITE_CONTROLLER_API_URL` | 无变更 | 既有构建期注入 |
| 服务端 env（`MCP_REVIEW_TIMEOUT_MS` 等） | 无变更 | 本需求不读取 |

**无新增环境变量、无 Secret、无配置项。**

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F，2026-12-14 于 `6b8e7cbf` 核对）

| ID | 事实 | 证据 |
|---|---|---|
| F1 | Markdown 选区当前只到块级 | `MarkdownPreview.tsx:87` 调 `mapSelectionToSource(anchorPos, focusPos…)`；`markdown-sourcepos.ts:67` 仅对两块 sourcepos 取并集 |
| F2 | 当前确认批注直接改 React 托管 DOM | `MarkdownPreview.tsx:115-116` 创建 `<mark class="md-annotation-highlight">` 并 `surroundContents`；`index.css:252` 对应样式 |
| F3 | `MarkdownContent` 的 `pre`/`code` 覆写丢弃 `rest` | `MarkdownContent.tsx:30-52` 仅解构 `children/className`，无 `...rest`；`withSourcepos` 在 :153 仅包装 `BASE_COMPONENTS`，但 pre/code 未透传属性 |
| F4 | HTML 现状按模式重建 `srcDoc` | `HtmlPreview.tsx:70` 的 `useMemo` 依赖 `selectEnabled/locateEnabled`；:231 `key={srcDoc.length + ':' + token}` |
| F5 | 注入脚本手写转义且取首个 `</body>` | `html-inject.ts:71` 的 `esc` 字符类；:121 `html.search(/<\/body\s*>/i)` |
| F6 | 选择器 `id`/`data-testid` 直接短路 | `html-selector.ts:18-24`；未做唯一性命中校验 |
| F7 | 弹层为 footer 内 `absolute` 且挂载即聚焦 | `AnnotationPopup.tsx:19` `focus()`；:24 `absolute z-20`；`MarkdownPreview.tsx:214/235`、`CodePreview.tsx:374` 均为相对定位容器内 |
| F8 | `AnnotationList` 无高度上限、无编辑/定位 | `AnnotationList.tsx` 全量 42 行，仅渲染 + `onRemove` |
| F9 | 评审列表已具备折叠/限高/编辑/删除/定位/失败提示 | `ReviewCommentList.tsx` 已实现 `expanded` / `max-h-48` / `editingId` / `locateFailedIds` |
| F10 | 锚点三形态与受控绑定已存在 | `types.ts:13-44` `ReviewAnchor` / `ReviewComment` / `ReviewAnnotationBinding` |
| F11 | 前端日志唯一出口可用 | `src/lib/logger.ts` 导出 `logger.<level>(objOrMsg,msg?)`，生产默认静默 |
| F12 | 服务端视 `anchor` 为不透明 JSON | `session-review-validation.ts` 仅校验 `element.body`，`copy.anchor = element.anchor`；校验顺序与上限见 §6.1 |
| F13 | `fileReviews` 为 `Mixed` | `servers/agent-api/src/models/session-review.ts`（`fileReviews: { type: mongoose.Schema.Types.Mixed }`） |
| F14 | 评审面板已按受控 props 接三类内容 | `ReviewPanel.tsx:690-720` 传 `mode="review"` / `comments` / `editable` / `activeCommentId` / `onAddComment` / `onLocateResult` |
| F15 | 代码预览已有行选与按行定位 | `CodePreview.tsx` `bindLineSelection` / `activeCommentId` 定位段（行号越界 `not-found`） |
| F16 | 当前无 `::highlight()` 全局规则 | `src/index.css` 仅 `.md-annotation-highlight`(:252) 与 `.md-annotation-locate`(:257) |
| F17 | 既有测试锁定旧行为，必须回填 | `MarkdownPreview.test.tsx`「B1 确认批注后包裹高亮覆盖层」；`html-inject.test.ts`「annotate=false && locate=false：原样返回」 |
| F18 | `PreviewPane` 直接按内容渲染 | `PreviewPane.tsx:267/270` 传 `renderedContent`，无内容版本概念 |
| F19 | 前端测试分 unit/browser 两 project | `apps/agent-web/vite.config.ts:42-69`；browser 需 `*.browser.test.*` |
| F20 | browser 助手齐备 | `src/test/browser/index.ts` 导出 `renderWithProviders` / `setViewport` / `expectNoHorizontalOverflow` / `expectElementWithinViewport` |
| F21 | API 测试已有 review 夹具范式可复用 | `tests/api/src/agent-api/session-review.test.ts`：fake controller + `acp:start` MCP token + `mcp:request` + `submitSessionReview` |
| F22 | E2E 已有 preview 回归 | `tests/e2e/src/session-preview.spec.ts`（`E2E-ANN*` 等） |
| F23 | 领域模型已写锚点口径 | `docs/knowledges/domain/50-会话与交互/00-上下文概览.md:105`、`01-聚合与实体.md:199` |
| F24 | 依赖版本满足能力 | `react-markdown` + `remark-gfm` 已在 `MarkdownContent.tsx` 使用；无高亮/解析新依赖 |
| F25 | 三类预览定位均被受控态门控 | `MarkdownPreview.tsx:127`、`HtmlPreview.tsx:128`、`CodePreview.tsx:292` 均为 `if (!controlled \|\| !activeCommentId) return;`；`HtmlPreview.tsx:66` `locateEnabled = controlled`；`HtmlPreview.tsx:103` 回执读取 `activeCommentId` 闭包 |
| F26 | 评审列表编辑无快捷键，但删除即退出已具备 | `ReviewCommentList.tsx:113-119` 编辑 `<textarea>` 无 `onKeyDown`；`ReviewCommentList.tsx:44-52` 已在 `comments` 不含 `editingId` 时退出编辑——快捷键需新增，删除退出只需补断言 |
| F27 | `withSourcepos` 仅在 `annotate=true` 时注入 | `MarkdownContent.tsx:153-168` 计算 `data-sourcepos` 并以 prop 传给包装组件；`annotate=false` 走 `BASE_COMPONENTS`；`pre`/`code` 覆写未接 `...rest` 导致该 prop 被丢弃 |
| F28 | `sessionFileContent` 依赖 fake controller 应答 | `resolvers/session.ts:92-142` 发布 `session:command{type:'fs:read-file'}` 并轮询 Redis；夹具先例 `review-draft-persistence-support.ts:289-316` 的 `respondFileReads` 回发 `fs:read-file:result{success,content,truncated,sizeBytes}` |
| F29 | `session_review_requested` 在创建时立即推送 | `session-review-service.ts:121` `notify(...'session_review_requested')`；若 SSE 在创建后建立必然漏收，事件流须先于 `createPendingReview` 打开 |
| F30 | `contracts/` 零漂移不能靠工作区 `git diff` | `git diff --exit-code contracts/` 只探测未暂存改动；应使用 live introspection 字段集合 + CI `git diff --exit-code origin/main...HEAD -- contracts/` |

### 8.2 计划期裁决（D）

| ID | 议题 | 裁决 | 理由 |
|---|---|---|---|
| D1 | 上游文档头 `v1.0` vs 黑板 `v1.1` | **递增为 `v1.1`**（C-3/C-4），只改版本行 | 关闭审核待确认事项；内容与黑板返工摘要一致，便于归档检索 |
| D2 | `CodePreview` 无 `anchorRect` 的兜底 | **不新增触发按钮**；优先用 Monaco 行位置矩形，取不到时锚定编辑器容器右上安全区并视口钳制 | 既有交互是「点行即弹层」，加按钮会改变行选模型；容器兜底已满足「不被裁切」 |
| D3 | HTML 1.5s 就绪超时启动条件 | **仅在需要交互能力时启动**：`selectEnabled \|\| locateEnabled`（含评审模式与终态定位）；纯只读预览不启动、不提示；点击开启批注模式时即时启动；迟到 `zag:ready` 自动恢复并冲刷队列 | 与审核口径一致，避免只读预览误报 |
| D4 | 纯预览是否注入 iframe 运行时 | **始终注入空闲运行时**（无监听），模式经 `setMode` 切换 | 若首次切批注才注入，必然重建文档，违反「0 次重载」；空闲运行时成本可控且无视觉副作用 |
| D5 | 高亮命名 | **固定 3 个静态名** + 注册表分桶（拒绝动态名） | `::highlight()` 不支持通配，动态名静态规则永不命中（提案 §3.3） |
| D6 | Markdown 精确映射算法 | **块内渲染文本索引**为主 → 字符串唯一检索 → 块级；行内语法按固定字符类跳过；`text` 仍可为源文含标记切片 | 唯一能同时满足「精确」「跨行内格式」「可回归」；与提案三级降级一致 |
| D7 | 输入期间选区可见性 | 保留弹层自动聚焦，选区可见性由 `zag-md-pending` 高亮保证；提交/取消移除 | 键盘效率优先；不依赖浏览器原生选区（提案 §5.1） |
| D8 | HTML 选择权威 | 父级集合为唯一真相；子侧 `selected` 仅乐观展示；已批注元素再点只影响本次选择 | 消除反向 toggle 与「点掉批注高亮」 |
| D9 | 选择器唯一性 | 唯一命中才短路 `id`/`data-testid`；否则结构路径；全路径失败上报 `selector-invalid` | 同 id/testid 重复时短路必然 round-trip 失败 |
| D10 | innerHtml 净化 | 克隆节点递归删 `data-zag-*` 与注入节点后取 `innerHTML`；按码点截断 4000 | 字符串正则可能破坏正文；码点截断避免半代理对 |
| D11 | 锚点失效判据 | Markdown：区间合法且 `slice===text`；HTML：`locate-result`；Code：行号在 `[1,lineCount]` | 禁止「offset 落在块内」就静默高亮/滚动 |
| D12 | 两个列表是否合并 | **保留 `AnnotationList` 与 `ReviewCommentList`**，共享锚点摘要/定位/高亮能力 | 数据来源与提交语义不同，合并会引入受控/非受控分叉 |
| D13 | 弹层定位实现 | `createPortal` + `position: fixed` + 纯函数 `computePopupPosition` | 彻底摆脱 footer `overflow` 裁切；位置可单测 |
| D14 | 快捷键判定 | `Cmd/Ctrl+Enter` 提交、`Esc` 取消；`isComposing \|\| keyCode===229` 忽略 | 满足 IME 不误提交 |
| D15 | 日志边界 | 固定事件名；只记录等级/长度/原因码；不打印正文、innerHtml、token | 复用 `logger.ts` 与 `contracts/observability.md` 字段纪律 |
| D16 | 内容版本 | `contentVersion` 仅在 `html` 变化时递增；`token` 随之更换；iframe `key` 只用版本 | 同内容重渲染不重建；旧文档迟到消息按 token 丢弃 |
| D17 | 是否新增 E2E | **不新增**；用 L2 browser 覆盖，P6 只跑既有 `session-preview.spec.ts` 回归 | 纯前端布局/交互，遵循 E2E 准入红线 |
| D18 | 是否引入全局状态库/新依赖 | **否**；全部组件本地状态 + 模块级注册表 | 提案约束；避免跨会话缓存与额外包体 |
| D19 | 预览态与受控态定位入口 | **抽 `locateComment(commentId)` 共用入口**，删除 `if (!controlled)` 门控；受控由 `activeCommentId` effect 驱动，预览由列表点击驱动；HTML 用 `requestId → {commentId,timer}` 映射，不依赖 `activeCommentId` 闭包 | 技术方案 §2.3/§7 要求预览列表可定位；共用入口避免三份实现与「预览不可定位」缺口 |
| D20 | 弹层关闭后焦点回落 | `md-content` 增加 `tabIndex={-1}`（`focus-visible:outline-none`，避免意外焦点环），弹层关闭/取消后 `containerRef.current?.focus()` | 当前容器不可聚焦，直接 `focus()` 无效；满足 PRD 功能点 6 |

## 9. 验收 checklist

### Phase 0 契约与文档

- [ ] `html-protocol.ts` 类型/守卫单测全绿；未知消息静默忽略
- [ ] PRD/提案版本号 `v1.1` 且未被回退（`d785d4a5` 已完成）；领域模型口径追加且与代码一致
- [ ] `contracts/**` 零 diff；`graphql:check` 通过

### Phase 1 纯函数

- [ ] `T-MAP1~12` 全绿；精确/检索/块级三级降级可解释
- [ ] `T-HL1~7` 全绿；`CSS.highlights` 只有 3 个固定名；多实例互不覆盖
- [ ] `T-SEL1~9`、`T-PROTO1~3`、`T-INJ1~8` 全绿；运行时与 TS 算法逐字一致

### Phase 2 共享组件

- [ ] `T-POP1~7`、`T-LST1~8` 全绿；IME 不误提交；删除编辑中条目退出编辑态
- [ ] `T-POP-B1~2`、`T-LST-B1~2` 真实浏览器视口/溢出断言通过

### Phase 3 Markdown

- [ ] 段落局部划选回传精确片段；跨行内格式连续；不可精确时降级可提交
- [ ] 围栏代码块（有/无语言/mermaid）可批注
- [ ] 容器外静默、容器内不可映射提示；纯空白不产生批注
- [ ] 新增/删除/确认回传/内容变更/卸载后高亮一致；无 `<mark>` 注入
- [ ] 锚点失效 `slice!==text`/越界 → `not-found` + 「位置已变化」
- [ ] **预览态点击批注列表可定位**（成功/失败两路）；失败标记在删除/内容变更后清理（T-MDP9/T-MDP10/T-LOC*）
- [ ] 评审态评论高亮与定位走同一路径（`locateComment` 共用入口）

### Phase 4 HTML

- [ ] 切换批注模式 0 次文档重载；滚动与页面交互态保持
- [ ] 确认/取消/清空/删除后「本次选择 + 已批注」与父级一致；重复点击不反向
- [ ] 已批注元素可再次选中追加；已有批注高亮不被误清
- [ ] **预览批注模式下 `locateEnabled = controlled || annotate`；点击列表经 `requestId` 映射定位成功，失败/超时显示「位置已变化」**（T-HTP9/T-HTP10）
- [ ] `innerHtml` 无 `data-zag-*`；特殊/重复 id 选择器可 round-trip；失败提示「该元素暂不支持批注」
- [ ] 就绪超时/迟到 ready 行为符合 D3；`</body>` 取最后匹配
- [ ] 内容更新后版本/token 换新，批注状态不串用

### Phase 5 代码预览与评审回归

- [ ] 代码预览共享弹层（快捷键/视口）/列表（限高/折叠/编辑/按行定位）
- [ ] **预览态点击列表定位成功/越界「位置已变化」**（T-CODE4）；受控态定位零回归
- [ ] 行选与 Shift 连选零变化；`AnnotationBatch{source:'code'}` 不变
- [ ] `ReviewPanel` 受控接口零回归；终态只读定位与「位置已变化」正常
- [ ] 两套列表编辑快捷键同口径（`Cmd/Ctrl+Enter` / `Esc` / IME）与删除编辑项退出（T-REV3/T-REV4）

### Phase 6 QA 与发布

- [ ] `pnpm test:unit` / `pnpm test:browser` 全绿；`pnpm run build` / `lint` 通过
- [ ] `API-MHA1~11` 在 Aspire 环境串行全绿（见 API spec）
- [ ] 既有 `tests/e2e/src/session-preview.spec.ts` 回归通过（不新增用例）
- [ ] 上线单（§7）冒烟四项完成；无新增 env/迁移/后端发布
- [ ] 回滚演练：回退 `agent-web` 构建后旧草稿仍可打开、可定位或明确提示「位置已变化」

## 10. 命令参考

```bash
# 前端（apps/agent-web）
cd apps/agent-web
pnpm install --frozen-lockfile
pnpm run graphql:codegen          # 契约变更时；本需求预期零 diff
pnpm run graphql:check            # L1 静态契约
pnpm run lint
pnpm run test:unit                # jsdom
pnpm run test:browser             # Chromium（首次需 playwright 浏览器）
pnpm run build                    # tsc -b + vite build
pnpm test                         # unit + browser 全量

# API 集成测试（tests/api，仅 Aspire 编排，禁止裸 docker）
cd tests/api
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<token> \
pnpm test -- markdown-html-annotation-precision

# E2E 回归（仅既有用例）
cd tests/e2e
pnpm exec playwright test session-preview.spec.ts
```

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20261214-markdown-html-annotation-precision.md]]
- 关联技术提案：[[../proposals/20261214-feat-markdown-html-annotation-precision.md]]
- 独立 API spec：[[20261214-feat-markdown-html-annotation-precision-api-spec.md]]
- 关联 Issue：[Deliay/z-agent-gear#767](https://github.com/Deliay/z-agent-gear/issues/767)
- 既有能力：[[20261105-feat-session-interaction-content-preview.md]]、[[20261214-feat-review-draft-persistence.md]]、[[20261214-feat-review-experience-polish.md]]
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
