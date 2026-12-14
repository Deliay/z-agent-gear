---
description: Markdown / HTML 预览批注精度与状态同步优化（Issue #767）技术方案——Markdown 选区到源文精确映射与无污染高亮（CSS Custom Highlight API）、HTML 预览 iframe 双向消息协议与内容版本化（切换模式不重载）、回传 innerHtml 属性净化与选择器转义、锚定弹层与批注列表编辑/定位能力
type: Permanent
---

# Markdown / HTML 批注精度与通用批注体验优化 - 技术提案

**功能名称**: Markdown / HTML 批注组件精度、状态同步与通用批注列表体验优化（Issue #767）
**关联 PRD**: [[../../product/draft/20261214-markdown-html-annotation-precision.md]]
**技术提案版本**: v1.1
**创建日期**: 2026-12-14
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261214-markdown-html-annotation-precision`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（批注锚点口径）、`docs/knowledges/domain/50-会话与交互/01-聚合与实体.md`（`SessionReview.fileReviews` 单条结构引用）；无新增限界上下文、无集成事件变化、无数据库迁移

> 本文只写技术设计，不展开任务拆解、测试矩阵、上线单与代码级实现细节；这些由下游「实现方案」节点负责。本方案承接 [[20261105-feat-session-interaction-content-preview.md]] 的预览批注基线，以及 [[20261214-feat-review-draft-persistence.md]]、[[20261214-feat-review-experience-polish.md]] 的受控批注绑定与评审复用设计，属于增量打磨。

## 1. 概述

### 1.1 背景

预览批注（`AnnotationBatch` → 会话提示词片段）已覆盖代码 / Markdown / HTML 三类内容，但 Markdown 与 HTML 两类文本型内容的实现存在结构性缺陷，代码事实如下：

1. **Markdown 选区只到块级**。选区映射仅取 `anchor/focus` 最近的 `[data-sourcepos]` 元素并取并集（`mapSelectionToSource` → `unionOffsets`），因此段落内划选几个字必然回传整段原文；`MarkdownContent` 的 `pre` / `code` 覆写丢弃了 `...rest`，围栏代码块没有 `data-sourcepos`（`mapSelectionToSource` 直接返回 `null` → 提示「该选择无法映射到原文」）；`handleMouseUp` 未校验选区是否落在 `md-content` 容器内。
2. **Markdown 高亮直接篡改 React 托管 DOM**。确认批注时执行 `range.surroundContents(<mark>)`，把 `<mark>` 插入 `react-markdown` 管理的树；删除批注、确认回传清空 `localComments` 都不会移除该节点，后续重渲染可能触发 `removeChild` 崩溃。同时 `AnnotationPopup` 挂载即 `focus()`，浏览器原生选区被清除，用户输入时看不到刚选中的文本。
3. **HTML 预览状态单向失步**。`srcDoc` 由 `injectSelectionScript(html, {annotate, locate, token})` 计算，而 iframe `key` 取 `srcDoc.length + ':' + token`；切换批注模式改变 `annotate` → `srcDoc` 长度变化 → `key` 变化 → iframe 重建，页面重载并丢失滚动与交互态。`selection` 在确认/清空后被父级清空，但从未通知 iframe，子侧 `[data-zag-selected]` 残留且 `selected` 映射表未清，重复点击同一元素触发反向 toggle，父子状态彻底反向。
4. **回传内容夹带内部属性、选择器不可靠**。脚本直接读取 `el.innerHTML`，子元素上的 `data-zag-hover` / `data-zag-selected` 会一并回传给 Agent；`esc()` 的字符类漏掉 `]`，且未处理数字开头 ID（`#123` 为非法 CSS ident）；`injectSelectionScript` 用 `html.search(/<\/body\s*>/i)` 命中**首个** `</body>`，页面脚本字符串中的 `</body>` 会导致脚本误插入。
5. **通用批注交互短板**。`AnnotationPopup` 无 `Cmd/Ctrl+Enter` / `Esc`；两个预览组件把弹层放在底部 footer 内（`absolute z-20` 且无 `top`/`bottom`），向下溢出被容器裁切；`AnnotationList` 无 `max-h-* overflow-y-auto`，批注增多挤压正文，且只支持删除，不支持编辑与点击定位。

上述实现缺陷的共性是「批注状态由多层局部状态各自维护、高亮通过改 DOM 表达」，本方案以「单一权威状态 + 无侵入表达」重构这两条链路。

### 1.2 目标

| 编号 | 技术目标 | 可验证结果 |
|---|---|---|
| G1 | Markdown 选区精确映射 | 块内划选输出源文精确区间（含跨块、跨行内格式）；不可精确时按「字符串检索 → 块级」逐级降级，永不因代码块而整类不可批注 |
| G2 | 无侵入高亮与状态同步 | 高亮不再修改 React 托管 DOM；新增/删除/清空批注与高亮严格一致；能力缺失时降级为无内联高亮而非报错 |
| G3 | HTML 预览不重载 | 切换批注模式 0 次文档重载；`srcDoc` 仅随内容变化重建，模式经消息通道切换 |
| G4 | iframe 状态双向一致 | 父级为「本次选择 + 已批注」两组集合的唯一权威；子级 click 仅上报意图，父级 `syncHighlights` 收敛，重复点击不产生反向错乱 |
| G5 | 回传内容净化与锚点可靠 | innerHtml 剔除全部 `data-zag-*`；选择器用 `CSS.escape` + 属性选择器兜底并经 round-trip 校验；`</body>` 取最后出现 |
| G6 | 批注书写与列表体验 | 弹层键盘可提交/取消且视口内完整可见；列表限高滚动、可折叠、可编辑、可定位且定位失败可继续工作 |

### 1.3 范围

**在范围内**

- `apps/agent-web` 预览批注链路：Markdown 选区映射与 `data-sourcepos` 覆写补全、Markdown 高亮注册表、HTML iframe 消息协议与注入脚本、回传内容净化与选择器算法、批注弹层锚定与快捷键、批注列表编辑/折叠/定位，以及预览模式与评审模式共用同一套能力。
- 前端内部契约：iframe 消息信封与命令/事件集合、批注锚点语义与降级等级、前端错误与降级事件口径。
- 代码预览复用共享批注弹层（快捷键/视口锚定）与批注列表能力（折叠/编辑/删除/按行号定位），不改变其逐行选择模型与批注语义。
- 领域模型：`50-会话与交互` 上下文补充批注锚点口径（`00-上下文概览.md`、`01-聚合与实体.md`）。

**不在范围内**

- GraphQL / OpenAPI / SSE 对外契约变更；服务端 `SessionReview` 校验规则与状态机（本需求不改后端）。
- 数据库字段、索引与迁移。
- Agent 侧如何解析与执行批注提示词。
- 代码预览（Monaco）的逐行批注体验（除共享弹层与列表能力外不改其选择模型）。
- 评审生命周期的后端健壮性、通知出站、移动端逐行批注能力扩展。
- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph UI[预览与评审批注 UI 层]
        MDP[MarkdownPreview<br/>选择编排 / 预览-评审双模式]
        HTP[HtmlPreview<br/>消息编排 / 内容版本]
        POP[AnnotationPopup<br/>快捷键 / 视口锚定]
        LST[AnnotationList<br/>折叠 / 限高 / 编辑 / 定位]
        RCL[ReviewCommentList<br/>评审受控列表（复用能力）]
    end

    subgraph LIB[lib/preview 纯函数与基础设施]
        MDMAP[markdown 映射<br/>DOM↔源文偏移 / 降级等级]
        SPOS[sourcepos 换算<br/>行偏移表 / 区间并集]
        HL[高亮注册表<br/>pending / comment / locate]
        PROTO[消息协议<br/>信封 / 守卫 / 能力协商]
        INJ[注入脚本<br/>选择器 / 净化 / 消息处理]
        ANCHOR[锚点语义<br/>selector / innerHtml 规则]
    end

    subgraph CHILD[HTML 预览沙箱文档]
        SCRIPT[注入脚本实例<br/>hover / click / 高亮 / 定位]
    end

    MDP --> MDMAP
    MDMAP --> SPOS
    MDP --> HL
    MDP --> POP
    MDP --> LST
    HTP --> PROTO
    HTP --> INJ
    HTP --> POP
    HTP --> LST
    INJ --> SCRIPT
    PROTO <-->|postMessage| SCRIPT
    HTP -->|syncHighlights| SCRIPT
    LST -->|定位请求| MDP
    LST -->|定位请求| HTP
    RCL --> LST
    ANCHOR -.-> INJ
    ANCHOR -.-> MDMAP
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端框架 | React 19 + TypeScript strict + Vite | 既有 agent-web 运行时 |
| Markdown 渲染 | `react-markdown` + `remark-gfm` | 复用既有 `position`（hast）产生 `data-sourcepos` |
| 高亮表达 | CSS Custom Highlight API（`CSS.highlights` + `Highlight` + `Range`） | 不修改 DOM；不支持时降级 |
| 沙箱 | `iframe sandbox="allow-scripts"` + `srcDoc` | 既有不透明源模型，新增消息协议 |
| 样式 | Tailwind CSS v4 + 语义 token（`::highlight()` 样式） | 遵守 `ui-ux-standards.md` |
| 状态 | React 本地状态 + 既有预览 store | 不引入新全局状态库 |
| 契约 | 前端内部消息协议（版本化）+ 既有 `ReviewAnchor` 类型 | 无 GraphQL/OpenAPI 变更 |
| 观测 | `src/lib/logger.ts` | 生产默认静默，不上报正文 |

### 2.3 模块划分

```mermaid
graph LR
    A[选择映射模块] --> B[高亮渲染模块]
    A --> C[锚点生成与净化模块]
    C --> D[沙箱消息协议模块]
    B --> E[弹层锚定模块]
    B --> F[列表交互模块]
    D --> F
    G[降级与观测模块] -.-> A
    G -.-> B
    G -.-> D
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 选择映射模块 | Markdown 选区 → 源文偏移；产出精确区间或降级等级 | 块内「渲染文本 ↔ 源文偏移」映射、字符串检索消歧、块级兜底；跨块取首尾；反向选区取 min/max；纯空白视为无效 |
| 高亮渲染模块 | 将 pending / 已批注 / 临时定位三类区间投影为高亮，并与批注集合对账 | 3 个固定静态高亮名（`zag-md-*`）+ 注册表按实例/批注分桶、按 comment id 增量对账、卸载/内容变更只清本实例 Range、能力探测降级 |
| 锚点生成与净化模块 | 生成稳定元素选择器、净化回传内容、维护锚点语义 | `CSS.escape` 优先 + 属性选择器兜底；`id`/`testid` 仅在文档内唯一时短路，否则继续结构路径；round-trip 唯一命中校验；失败上报 `selector-invalid`；`data-zag-*` 递归剥离、长度截断 |
| 沙箱消息协议模块 | 父↔子消息信封、能力协商、内容版本化、命令排队 | token + `event.source` 双校验、`v` 版本字段、未知类型忽略、ready 前命令排队、选择器校验失败上报、超时提示与迟到就绪自动恢复 |
| 弹层锚定模块 | 依据锚点矩形放置弹层并做视口避让 | 锚定优先级：触发按钮矩形 → 最近一次有效选中元素矩形（子侧上报并换算，超出 iframe 视口即弃用）→ 预览容器；上下翻转 + 水平钳制 + 最大高度内部滚动；未提供矩形的场景（代码预览）锚定触发按钮并同样钳制视口 |
| 列表交互模块 | 批注列表展示、折叠、限高滚动、就地编辑、点击定位 | 三类预览统一接入（编辑/删除/定位）；Markdown/HTML 按锚点定位，代码预览按行号滚动；与评审受控列表共享锚点摘要与定位形态，定位回执驱动临时高亮与「位置已变化」 |
| 降级与观测模块 | 映射降级、协议异常、能力缺失的统一出口 | 用户提示与日志事件分离；不打印正文；能力缺失仅提示一次 |

## 3. API 契约设计

### 3.1 对外 API 与持久化契约：无变更

本需求不新增/修改 GraphQL、OpenAPI、SSE 与数据库契约，理由与边界如下：

- 批注仍通过既有 `submitSessionReview` 的 `fileReviews`（JSON）提交，服务层校验（键域、条数、字符数、体积）不变。
- 锚点与批注正文在服务端是**不透明 JSON**：`fileReviews` 为 `Mixed`，服务端只做结构与体积校验，不解析锚点内部结构。因此「Markdown 精确 offset」「HTML selector / innerHtml」属于**前端锚点语义与提示词文本形态**，不构成服务端契约变更。
- 预览模式的「确认回传」仍产出 `AnnotationBatch`，经既有转换链路进入提示词片段，契约不变。
- 既存评审草稿中已按块级粒度记录的 Markdown 锚点无需迁移：`startOffset/endOffset` 语义不变（仍是源文区间），只是新产生的区间更窄；旧记录按原区间定位与展示。

### 3.2 内部契约 A：HTML 预览消息协议 v1

`srcDoc` 内注入脚本与父页之间新增版本化消息协议。信封：

```ts
interface ZagPreviewEnvelope<T = unknown> {
  zagPreview: true;
  /** 协议版本；不匹配的消息一律忽略（前向兼容） */
  v: 1;
  /** 与当前 srcDoc 实例绑定的随机令牌，内容变更即换新 */
  token: string;
  type: ZagPreviewMessageType;
  requestId?: string;
  payload?: T;
}
```

**父 → 子（命令）**

| type | payload | 语义 | 回执 |
|---|---|---|---|
| `zag:setMode` | `{ annotate: boolean; locate: boolean }` | 运行时切换交互能力（替代 `srcDoc` 重建） | 无（幂等） |
| `zag:clearSelection` | `{}` | 清空子侧「本次选择」集合与内部选择表；已批注高亮不动 | 无 |
| `zag:syncHighlights` | `{ selected: string[]; annotated: string[] }` | 父级权威同步两组集合：`selected`=本次待批注选择，`annotated`=已有批注元素；子侧按差集校正 `data-zag-selected` / `data-zag-annotated` | 无（子侧 reconcile） |
| `zag:locate` | `{ selector: string; requestId: string }` | 滚动至元素并临时高亮 | `zag:locate-result` |
| `zag:ping` | `{}` | 就绪探测（`ready` 丢失时的兜底重试） | `zag:ready` |

**子 → 父（事件）**

| type | payload | 语义 |
|---|---|---|
| `zag:ready` | `{ capabilities: { annotate: boolean; locate: boolean; highlight: boolean } }` | 脚本实例就绪；父级据此下发 `setMode` 与 `syncHighlights` |
| `zag:select` | `{ selector: string; innerHtml: string; truncated: boolean; selected: boolean; rect: { x: number; y: number; width: number; height: number } }` | 元素点击（加入/移出本次选择）。`selected` 为子侧乐观值；`rect` 为相对 iframe 视口的元素矩形，供弹层锚定 |
| `zag:locate-result` | `{ requestId: string; status: 'located' \| 'not-found' }` | 定位回执；`not-found` 用于「位置已变化」提示 |
| `zag:selector-invalid` | `{ reason: 'round-trip-mismatch' \| 'syntax-error' \| 'too-long' }` | 子侧选择器生成/round-trip 校验失败；父级提示「该元素暂不支持批注」并记 `preview.html.selector-invalid`（warn），不产生选中项。仅上报原因码，不携带页面正文 |

口径：

- **权威单一**：子级点击只上报「意图」（`selected` 为本地乐观值），父级基于自身「本次选择集合 + 已批注集合」重算并回发 `syncHighlights`；子级不得自行成为状态源，从而消除反向 toggle 失步。已批注元素再次点击只影响「本次选择集合」，其批注高亮由 `annotated` 集合维持，避免「点一下批注高亮就消失」的语义分叉。
- **选择器校验链路**：选择器生成与 round-trip 校验必须在子文档内完成（隔离模型下只有子文档能访问自有 DOM）；失败经 `zag:selector-invalid` 上报，由父页负责用户提示与结构化日志，父页始终不直接接触 iframe DOM。父级收到 `zag:select` 时仍独立校验 `selector` 类型、长度（≤2 KB）与 `innerHtml` 长度，超限同样按 `selector-invalid` 语义处理（提示 + warn，不入选中集）。
- **生命周期**：`srcDoc` 只在 `html` 内容变化时重建；`token` 与内容版本同步更换，旧文档的迟到消息因 token 不匹配被丢弃。iframe `key` 仅由内容版本决定，模式切换不再影响 `key`。
- **命令排队与就绪**：父级维护 `childReady`；未就绪时命令入队，`zag:ready`（或 `load` 后的 `ping` 回执）后按序冲刷。就绪超时计时只在 `iframe` `load` 之后或用户尝试进入批注模式时启动（纯只读预览不启动、不提示），1.5s 未就绪则禁用批注模式并提示「预览未就绪，请重新打开」；超时后若收到 token 匹配的迟到 `zag:ready`，自动恢复批注能力、清除提示并冲刷排队命令，无需用户重新打开。
- **校验与裁剪**：父级只接受 `event.source === iframe.contentWindow`、`token` 匹配、`v === 1`、`type` 在白名单内的消息；`selector` 长度上限 2 KB，`innerHtml` 上限 4000 字符（沿用既有截断上限），`rect` 只取数值字段。
- **`targetOrigin`**：`sandbox="allow-scripts"`（无 `allow-same-origin`）下 iframe 为不透明源，父发子只能使用 `'*'`；安全性由 `token` + `event.source` + payload 白名单保证，子发父同样忽略非本协议消息。
- **多选弹层锚定**：HTML 元素选择是多次点击累积，弹层在点击「批注（已选 N）」时才打开。锚定优先级为「触发按钮矩形 → 最近一次有效选中元素矩形（父级按 iframe 位置换算，并校验仍在 iframe 视口内）→ 预览容器」，滚动或取消末次选中后过期矩形自动弃用，弹层始终钳制在视口内；`AnnotationPopup` 未收到 `anchorRect`（代码预览等场景）时锚定触发按钮与容器边界。
- 未知 `type`、字段缺失、`v` 不匹配一律静默忽略，保证后续版本可平滑扩展。

**时序（元素批注与高亮收敛）**

```mermaid
sequenceDiagram
    participant U as 用户
    participant P as HtmlPreview（父）
    participant F as 注入脚本（子）
    U->>P: 切换批注模式
    P->>F: zag:setMode{annotate:true}
    Note over F: 文档未重建，滚动与交互态保留
    U->>F: 点击元素 A
    F->>F: 本地标记 data-zag-selected（乐观）
    F-->>P: zag:select{A, selected:true, rect}
    P->>P: 更新本次选择集/生成批注
    P->>F: zag:syncHighlights{selected:[A], annotated:[]}
    F->>F: 按差集校正 data-zag-selected / data-zag-annotated
    U->>P: 确认追加
    P->>P: 生成批注并加入列表
    P->>F: zag:clearSelection{}
    P->>F: zag:syncHighlights{selected:[], annotated:[A]}
    Note over F: A 显示批注高亮，临时选中态清零
```

### 3.3 内部契约 B：批注锚点与高亮

**锚点结构（不变）**

```ts
type ReviewAnchor =
  | { kind: 'code'; filePath: string; startLine: number; endLine: number }
  | { kind: 'html'; selector: string; innerHtml: string }
  | { kind: 'markdown'; text: string; startOffset: number; endOffset: number };
```

语义收紧（写入 `docs/knowledges/domain/50-会话与交互`）：

| 锚点 | 口径 |
|---|---|
| `markdown` | `startOffset/endOffset` 为源文 0-based 半开区间；`text` 恒等于 `source.slice(startOffset, endOffset)`（仍可能包含行内标记符号，与既有提示词格式一致）。精确映射不可用时按降级等级扩大到块区间，并在映射结果中标注等级以便观测。**高亮投影与点击定位前必须做锚点有效性校验**：`0 <= startOffset < endOffset <= source.length` 且 `source.slice(startOffset, endOffset) === anchor.text`；任一不满足即视为失效——跳过该条高亮、定位回执 `locate-not-found`（展示「位置已变化」），禁止仅凭「offset 落在某个块区间内」就静默高亮或滚动，避免内容变更后指向错误文本 |
| `html` | `selector` 为在预览文档内可 `querySelector` 命中且 round-trip **唯一命中目标元素**的 CSS 选择器；`id` / `data-testid` 仅在文档内唯一（`querySelectorAll(...).length === 1`）时短路终止，否则继续向上拼装 `tag:nth-of-type(n)` 结构路径，全路径仍不能唯一命中才判定失败。`innerHtml` 已剔除全部 `data-zag-*` 属性与注入节点，≤4000 字符 |
| `code` | 不变（按行） |

**高亮契约**

- **固定名称（3 个）**：`CSS.highlights` 只注册 `zag-md-pending`（当前选区）、`zag-md-comment`（已批注）、`zag-md-locate`（临时定位）三个静态名称，全局样式以 `::highlight(zag-md-pending)` / `::highlight(zag-md-comment)` / `::highlight(zag-md-locate)` 三条静态规则一一对应。高亮名必须是合法 `<custom-ident>`（仅字母、数字、连字符），**不得包含 `:`、实例 ID 或 comment ID**——`::highlight()` 不支持前缀/通配匹配，动态命名会导致静态规则永不命中（此前的动态命名方案作废）。
- **实例分桶**：多实例隔离与按 `commentId` 的增量对账由模块级高亮注册表管理器承担，内部按 `instanceId → commentId → Range` 分桶；每次变更只把本实例的 Range 集合投影（add/delete）到共享的 3 个 `Highlight` 实例。预览面板与评审面板同时挂载时互不覆盖；实例卸载、内容变更、关闭批注时只移除本实例名下的 Range，不清空其他实例。
- 三类高亮的数量与生命周期：`pending` 每实例至多一条；`comment` 与批注集合按 id 一一对应（`commentId` 仅用于注册表分桶，不进入高亮名）；`locate` 每实例至多一条且 2s 后自动移除。
- 对账规则：任一状态变化后以「期望集合」为输入做增量对账（新增 id 建 Range、删除 id 移除、区间变化重建），不做累加式写入；实例卸载、内容变更、模式关闭时清空本实例全部高亮。
- HTML 子文档内的表达：`data-zag-selected`（本次选择）与 `data-zag-annotated`（已有批注）两组属性，均由父级集合同步投影；子文档不自行推导、不持权威状态，`zag:clearSelection` 只清前者。
- 能力探测：`CSS.highlights` 与 `Highlight` 均存在才启用；否则 `highlightSupported=false`，仅在列表与定位层给出反馈。
- 样式通过上述三条全局静态 `::highlight()` 规则定义，使用语义 token（warning 语义），保持亮/暗主题可读。

### 3.4 错误与降级语义

本需求不新增对外错误码；统一为前端降级等级 + 用户提示 + 日志事件（事件名与级别固定，正文不入日志）。

| 代码 | 触发 | 用户可见行为 | 日志事件（级别） |
|---|---|---|---|
| `selection-unmappable` | 选区**位于预览正文容器内**，但锚点/焦点无可用 `data-sourcepos` 祖先，或 sourcepos 换算失败 | 提示「该选择无法映射到原文」，不产生批注 | `preview.markdown.unmappable`（debug） |
| `selection-outside` | 选区**不在预览正文容器内**（批注输入框、面板其他区域、页面外等） | 静默忽略：无提示、不产生批注、不影响已有输入 | 无 |
| `selection-coarse` | 只能降级到块级 / 字符串检索命中 | 无阻断提示；批注按降级区间生成 | `preview.markdown.fallback`（debug，带等级与块长度分级） |
| `highlight-unsupported` | 浏览器缺少高亮能力 | 不显示内联高亮；列表、编辑、删除、提交、定位（滚动）仍可用 | `preview.highlight.unsupported`（info，每实例一次） |
| `selector-invalid` | 子侧 `zag:selector-invalid` 上报（round-trip 不唯一命中 / 语法错误 / 超长），或父侧字段校验超限 | 该元素不可批注，提示「该元素暂不支持批注」，不进入选中集 | `preview.html.selector-invalid`（warn） |
| `iframe-not-ready` | `load` 后或进入批注模式时 1.5s 内未收到 `zag:ready`/`ping` 回执 | 批注模式开关不可用并提示重新打开预览；迟到就绪自动恢复 | `preview.html.not-ready`（warn） |
| `iframe-message-invalid` | 来源/token/版本/字段不合法 | 无用户提示（静默丢弃） | `preview.html.message-dropped`（debug，带原因码） |
| `locate-not-found` | 锚点失效：区间越界、`source.slice` 与 `anchor.text` 不一致、选择器不命中或内容已变化 | 列表项提示「位置已变化」，编辑/删除/提交不受阻 | `preview.locate.not-found`（debug） |
| `selection-empty` | 空选区/纯空白 | 无提示，不产生批注 | 无 |

### 3.5 鉴权、沙箱与多租户边界

- **无新增请求链路**：所有修改在前端内存完成；提交仍走既有 GraphQL 会话/评审接口，鉴权与租户隔离沿用 `userId` + 会话归属校验，不放宽任何可见性。
- **沙箱边界**：`sandbox="allow-scripts"`、无 `allow-same-origin`/`allow-forms`/`allow-popups`；父页不访问 iframe DOM，子页不访问父页数据；跨文档只传白名单字段。
- **不可信输入**：iframe 上报的 `innerHtml`、`selector` 一律视为不可信——不注入父页 DOM、不作为 HTML 渲染、只在子文档内以 `try/catch` 包裹 `querySelector`；长度截断防止内存与提示词膨胀。
- **内容外泄防护**：回传内容仅保留页面正文结构，剔除平台内部标记与注入节点；日志不打印文件正文、批注正文、`innerHtml`。
- **预览数据归属**：预览/评审组件只渲染已通过会话归属校验返回的文件内容，不在前端做跨会话缓存共享。

## 4. 数据模型

### 4.1 数据库

**无变更**：不新增集合、字段、索引与迁移；`SessionReview.fileReviews` 结构不变，仅在前端锚点语义上收紧。服务端既有校验（单文件 ≤100 条 / 总计 ≤500 条 / 正文 ≤10,000 字符 / 总载荷 ≤256 KiB）继续生效。

### 4.2 缓存与前端状态

| 状态 | 归属 | 生命周期 | 说明 |
|---|---|---|---|
| 批注集合（预览） | `MarkdownPreview` / `HtmlPreview` 本地状态 | 内容变更沿用既有行为；确认回传后清空 | 列表与高亮的唯一数据源 |
| 批注集合（评审） | 受控 `comments`（评审面板草稿） | 面板决定 | 组件只读，变更经既有受控回调上抛 |
| `pending` 区间 | 预览组件本地 | 划选 → 提交/取消/模式关闭 | Markdown 保存 `Range`（用于高亮与弹层锚定）；HTML 保存选择集 |
| 高亮注册表 | 模块级管理器 + 实例作用域 | 实例挂载期间 | 以期望集合增量对账；卸载清空 |
| 选区映射缓存 | 组件内 memo（按 `source` 与块元素） | `source` 变化即失效 | 避免重复 O(块长) 计算 |
| iframe 会话状态 | `HtmlPreview` 本地 | `html` 变化即换新（`contentVersion`/`token`） | 记录 `childReady`、当前模式、已同步选择集、命令队列 |
| 弹层位置 | 弹层组件本地 | 打开时计算 | 视口 resize 时重算；不做持续跟随 |

不引入 Redis / 全局事件总线 / 第二套持久化；批注正文与锚点不落浏览器持久化（评审草稿持久化属既有能力，本方案不扩展）。

## 5. 技术决策与依赖约束

### 5.1 技术决策

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| Markdown 高亮表达 | `range.surroundContents(<mark>)` 改 DOM | CSS Custom Highlight API 外部投影 | **B** | 零 DOM 污染，不干扰 React 托管树；删即消；避免重渲染崩溃 |
| 高亮命名 | 含实例/批注 ID 的动态命名空间 | 3 个固定静态名称 + 注册表按实例/批注分桶 | **B** | `::highlight()` 仅支持精确 `<custom-ident>` 匹配，动态名无法被静态规则命中；分桶后多实例互不覆盖 |
| 高亮能力缺失 | 放弃高亮并阻断批注 | 降级为无内联高亮，其余能力保留 | **B** | 批注可用性优先于视觉增强，避免浏览器差异阻断主链路 |
| 精确映射策略 | 仅 `selection.toString()` 在块内检索 | DOM 文本节点 → 源文偏移映射为主，字符串检索与块级兜底 | **B（三级）** | 行内加粗/链接/行内代码会打断原文连续性，纯字符串检索易失败或歧义；DOM 映射才真正精确，兜底保证不阻断 |
| 围栏代码块可批注 | 仅为段落注入 sourcepos | 为 `pre`/`code`（含高亮容器）外层透传 sourcepos | **B** | 代码块本身可映射到源文区间，无法逐字映射时仍可整块批注 |
| 选区归属校验 | 依赖 `mouseup` 事件位置 | 校验选区 `commonAncestorContainer` 位于正文容器内 | **B** | 事件位置无法可靠区分嵌套可编辑区域，容器校验更稳定 |
| HTML 模式切换 | 重建 `srcDoc`（改变 `key`） | 内容版本化 + `zag:setMode` 运行时切换 | **B** | 避免页面重载导致滚动与交互态丢失 |
| iframe 状态权威 | 子级自持选中集 | 父级权威 + 子级乐观上报 + `syncHighlights` 收敛 | **B** | 消除父子失步与反向 toggle；批注集合的唯一真相在父级；「本次选择」与「已批注」分组，避免点击已批注元素误清其高亮 |
| 回传内容净化 | 正则替换 innerHTML 字符串 | 克隆节点递归剥离 `data-zag-*` 后取 innerHTML | **B** | 字符串替换可能破坏正文内容；渲染器与选择器算法无关，更安全 |
| 选择器转义 | 继续手写正则转义 | `CSS.escape` 优先，属性选择器兜底，round-trip 校验 | **B** | 手写正则已漏 `]` 且不处理数字开头；以「能否命中」为验收标准而非字符白名单 |
| 选择器唯一性 | `#id` / `[data-testid]` 直接短路 | 唯一命中才短路，否则继续 `tag:nth-of-type` 结构路径 | **B** | 同 `id`/`testid` 重复时短路必然 round-trip 失败；结构路径可覆盖重复标识场景，全路径失败才上报 `selector-invalid` |
| `</body>` 插入点 | 首个匹配 | 最后一个匹配（大小写不敏感） | **B** | 规避脚本字符串中的 `</body>` 误导注入位置 |
| 弹层定位 | 底部容器内 `absolute` 向下展开 | 固定层 + 锚点矩形按优先级选择 + 视口翻转/钳制 | **B** | 彻底解决裁切；Markdown 有选区矩形，HTML 由子侧上报矩形；多选后矩形的时序问题用「触发按钮 → 最近有效选中元素 → 容器」优先级与视口钳制兜底 |
| 弹层自动聚焦 | 取消自动聚焦以保留原生选区 | 保留自动聚焦，使用高亮表达选区 | **B** | 键盘输入效率优先；选区可见性由高亮保证，不依赖浏览器原生选区 |
| 列表实现 | 另建一套（预览）与评审列表并存各写交互 | 保留两个组件，共享锚点摘要、定位与高亮能力 | **B** | 两者数据来源与提交语义不同，强行合并会引入受控/非受控分叉；共享能力即可 |

### 5.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `react-markdown` hast `position` 与 `data-sourcepos` 注入 | 精确映射的基础；仅批注/评审模式注入 |
| 依赖 | CSS Custom Highlight API | 主高亮能力；缺失时按 `highlight-unsupported` 降级 |
| 依赖 | `iframe sandbox` 既有不透明源模型 | 跨文档仅消息通道，不共享 DOM |
| 依赖 | 既有 `AnnotationBatch` / `ReviewAnchor` / 受控批注绑定 | 不新增对外结构，保持评审面板零回归 |
| 约束 | 不改 React 托管 DOM | 高亮、临时标记一律通过 highlight 投影或子文档内属性 |
| 约束 | 不改对外契约与数据库 | 无 GraphQL/OpenAPI/SSE/迁移变更；服务端校验不变 |
| 约束 | 协议与锚点向后兼容 | 旧草稿锚点照常展示与定位；未知消息静默忽略 |
| 约束 | 双模式一致 | 预览模式与评审模式共用映射、高亮、定位路径，禁止第二套实现 |
| 约束 | 前端日志出口 | 统一 `src/lib/logger.ts`，生产默认静默；禁止在业务代码中直接 `console` |
| 约束 | UI/UX | 遵守 `ui-ux-standards.md`：≥12px 字号、语义状态色、`tabular-nums`、中文文案、焦点可见、`prefers-reduced-motion` |
| 约束 | 相邻需求协同 | 与 #757（评审草稿持久化）共用受控批注接口；改动需保持其行为与测试基线不变 |

## 6. 非功能需求

### 6.1 性能

- **映射成本**：选区映射仅在 `mouseup` 触发一次，复杂度 O(块文本长度)；块级映射缓存按 `source` 失效，滚动与悬停不触发计算。
- **高亮对账**：以期望集合增量更新，单次变更只处理变化项；全量重建上限与批注条数一致（≤200 条渲染区间），不做逐帧刷新。
- **消息开销**：模式切换与批注增删各只发常数条消息；`syncHighlights` 只传选择器数组（单条 ≤2 KB）。
- **文档不重建**：切换批注模式 0 次文档重载，滚动位置与交互态零丢失；`srcDoc` 仅在内容变化时重新生成。
- **弹层**：打开时一次测量 + 视口 resize 时重算，避免滚动监听引发的布局抖动；长内容内部滚动而非撑高页面。
- **长内容**：数千行 Markdown 与数百元素 HTML 下批注操作保持可交互，不出现整树重建或长任务阻塞。

### 6.2 安全

- 沙箱策略保持 `allow-scripts` 最小权限；不放开 `allow-same-origin`，父页不直接读取 iframe DOM。
- 跨文档消息以 `event.source` + `token` + 版本 + 白名单校验作为信任边界；`targetOrigin='*'` 的必要性由上述校验补偿。
- iframe 上报的 `innerHtml` / `selector` 视为不可信数据：不注入父页 DOM、不作为 HTML 渲染、仅在子文档内受控查询；长度上限防膨胀。
- 回传内容净化，避免平台内部状态标记进入提示词并误导 Agent。
- 日志与错误提示不包含文件正文、批注正文、`innerHtml`、token 或用户标识以外的新增字段。
- 不改动会话归属与租户隔离；预览内容仍来自已授权的文件读取链路。

### 6.3 可观测性

- 使用既有前端日志出口，事件名固定为 `preview.markdown.*` / `preview.html.*` / `preview.highlight.*` / `preview.locate.*`，级别按 §3.4 表；`debug` 用于高频细节（消息丢弃、降级等级），`info` 用于能力降级（每实例一次），`warn` 用于协议未就绪与选择器非法。
- 日志只记录结构化字段：`resolutionLevel`、`blockLengthBucket`、`commentCount`、`selectorLength`、`reason`；不记录正文字符串。
- 不新增后端指标、日志字段或契约；服务端观测口径不变。
- 降级等级作为可回归的观测信号：精确映射占比下降时可通过 `selection-coarse` 事件发现（开发环境开启）。

### 6.4 兼容性与可访问性

- 浏览器能力矩阵：高亮 API 可用时启用内联高亮；不可用时降级为「列表 + 滚动定位」，无阻断、无异常。
- 键盘可达：弹层 `Cmd/Ctrl+Enter` 提交、`Esc` 取消（`isComposing` 时忽略）；列表编辑同快捷键；所有操作按钮具备可读标签与 `focus-visible` 样式。
- 焦点管理：弹层关闭后焦点回到预览容器；打开时聚焦输入框且不丢失选区可见性。
- 窄屏与分屏：弹层水平钳制在视口内；列表限高、文本断行，不产生横向溢出。
- 动效遵循 `prefers-reduced-motion`；颜色使用语义 token，亮/暗主题均满足对比度。

## 7. 验收标准

- [ ] Markdown 段落内局部划选产出的锚点与回传内容为精确片段；跨行内格式、跨块选区按设计合并；不可精确时降级为块区间且可提交。
- [ ] 围栏代码块（含语言标注与无标注）可批注；内容映射失败时至少可整块批注，不出现「无法映射」阻断。
- [ ] 划选后弹层打开期间选区高亮可见；提交/取消后临时高亮消失。
- [ ] 删除批注、确认回传、内容变更、组件卸载后高亮均被清理；无 `<mark>` 注入 React 托管 DOM；无重渲染异常。
- [ ] `CSS.highlights` 仅注册 3 个固定静态名称，全局 `::highlight()` 规则可命中；预览面板与评审面板同时挂载时高亮互不覆盖，卸载只清理本实例 Range。
- [ ] 正文容器外的选区静默忽略（无提示、不产生批注）；容器内但无法映射时提示且不产生批注。
- [ ] Markdown 内容变更后，`source.slice(startOffset, endOffset) !== anchor.text` 或区间越界的锚点不再高亮，定位回执 `locate-not-found` 并提示「位置已变化」，不静默指向错误文本。
- [ ] HTML 预览切换批注模式不重建文档，滚动与页面内交互态保持；`srcDoc` 仅随内容变化重建。
- [ ] 确认追加、取消选择、删除批注、清空后，iframe 的「本次选择」与「已批注」两组状态与父级集合一致；重复点击同一元素不产生反向状态，已批注高亮不被误清。
- [ ] 回传 `innerHtml` 不含任何 `data-zag-*` 属性与注入节点；数字开头、含特殊字符的 ID 生成选择器可 round-trip 命中；同 `id` / 同 `data-testid` 重复时走结构路径且唯一命中；全路径失败经 `zag:selector-invalid` 上报并提示「该元素暂不支持批注」，不产生错误锚点。
- [ ] 就绪超时只在 `load` 后或尝试进入批注模式时提示；迟到 `zag:ready` 自动恢复批注能力并冲刷排队命令。
- [ ] `</body>` 注入点取最后一个匹配；脚本字符串中的 `</body>` 不影响注入位置。
- [ ] `AnnotationPopup` 支持 `Cmd/Ctrl+Enter` 与 `Esc`，输入法组合输入不误提交；弹层在视口底部向上避让、内容过长内部滚动。
- [ ] `AnnotationList` 限高滚动、可折叠并显示条数，支持就地编辑（空内容不可保存）与点击定位；定位失败提示「位置已变化」且不阻断后续操作。
- [ ] 代码预览接入共享弹层与列表能力（快捷键、限高、折叠、编辑、按行号定位），不改变逐行选择模型。
- [ ] 预览模式与评审模式行为一致；评审受控接口（增/改/删/定位）零回归。
- [ ] 无 GraphQL/OpenAPI/SSE/数据库变更；领域模型（`docs/knowledges/domain/50-会话与交互/**`）已同步。
- [ ] 技术方案与契约（内部协议）评审通过；实现、测试矩阵与上线单由下游节点完成。

## 8. 相关文档

- 关联 PRD：[[../../product/draft/20261214-markdown-html-annotation-precision.md]]
- 关联 Issue：[Deliay/z-agent-gear#767](https://github.com/Deliay/z-agent-gear/issues/767)
- 既有设计：[[20261105-feat-session-interaction-content-preview.md]]、[[20261214-feat-review-draft-persistence.md]]、[[20261214-feat-review-experience-polish.md]]
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 既有契约：`contracts/agent-session.graphql`（`SessionReview.fileReviews`）、`contracts/observability.md`（日志字段字典）
