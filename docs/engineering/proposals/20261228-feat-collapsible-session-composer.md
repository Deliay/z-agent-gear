---
description: 会话底部编辑器默认折叠为紧凑单行输入框、聚焦展开完整编辑区的技术提案（Issue #922）：前端呈现状态机、内部浮层/原生选择器防误收起交互锁、草稿与语音保护、移动端 VisualViewport 软键盘适配；无后端与 API 变更
type: Permanent
---

# 会话底部编辑器默认折叠与聚焦展开 - 技术提案

**功能名称**: 会话底部编辑器默认折叠为单行输入框、聚焦展开完整编辑区
**关联 PRD**: [[../../product/draft/20261228-collapsible-session-composer.md]]
**关联 Issue**: [Deliay/z-agent-gear#922](https://github.com/Deliay/z-agent-gear/issues/922)
**技术提案版本**: v1.0
**创建日期**: 2026-12-28
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261228-collapsible-session-composer`
**领域模型影响**: 无。本次仅为 `agent-web` 会话输入区的运行态呈现与交互设计，不新增/修改聚合、实体、术语、上下文边界、状态机、持久化字段、领域事件或权限规则；不修改 `docs/knowledges/domain/**`（理由见 PRD §六）。

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/`（如有需要）与实现契约测试的唯一输入口径。

## 1. 概述

### 1.1 背景

`agent-web` 会话页底部输入区（`InputBox` 一体化浮岛）当前始终完全展开：配置项面板、片段区、语音状态条、文本输入区以及完整底栏（模式/模型切换、语音/图片/斜杠命令、快捷键提示、发送/加入队列/立即纠偏/停止）在所有会话状态下同时渲染，占据较高的固定垂直面积。在移动端（最低 `360px` 宽）以及对话阅读为主的场景下，消息列表可视高度被严重压缩；同时移动端软键盘与输入区叠加，使当前输入行与上下文浏览空间之间的平衡更紧张。

现有可复用基础：

- `InputBox` 已通过 props 接收 `isWorking` / `sending` / `disabled` / `status` 与发送、入队、纠偏、停止回调；会话状态语义与按钮可见性规则已经齐备。
- 草稿、片段与语音转写具备独立状态来源：文本草稿与片段按 `sessionId` 恢复/持久化，`prompt-composer` store 持有片段，`useDictation` 持有转写状态；`InputBox` 挂载在 `SessionView` 对话列底部，消息流为 `flex-1 min-h-0` 可伸缩区域。
- 模式/模型切换、配置项面板、命令建议、语音状态条等子组件已是独立 UI 单元；其中下拉类浮层可能通过 Portal 渲染到浮岛 DOM 之外。
- 移动端已有响应式断点（`< 768px`）与底部安全区 `env(safe-area-inset-bottom)` 适配，以及既有移动评审全屏接管、Workbench 分屏与底部导航布局。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 默认紧凑折叠 | 输入区呈现状态机默认 `collapsed`；仅渲染单行文本输入与紧凑辅助信息；折叠态高度显著低于展开态，消息列通过既有 flex 布局自然获得更多可视空间 |
| G2 | 聚焦平滑展开 | 点击/轻触/键盘聚焦紧凑输入后进入 `expanded`，完整工具区展开且焦点保持在文本输入框；不卸载输入控件、不丢光标与草稿；过渡尊重 `prefers-reduced-motion` |
| G3 | 运行中状态与停止可达 | 折叠态在 `isWorking || sending` 下渲染运行状态与独立「停止」触控目标，无需展开即可触发既有 `onStop`，且不因点击停止误触发展开/收起 |
| G4 | 草稿/内部交互保护 | 呈现状态机以草稿、片段、语音转写、命令建议、内部浮层/Portal、原生文件选择器、IME 组合等作为交互锁与自动收起守卫；显式收起带草稿时折叠态展示草稿摘要，重新展开完整恢复 |
| G5 | 移动端软键盘适配 | 基于 `visualViewport` 的可视高度/偏移模型使会话外壳与输入区随键盘收缩，当前输入行始终位于键盘上方；软键盘收起后按安全条件自动折叠释放空间 |
| G6 | 零回归 | 发送/入队/纠偏/停止、附件与片段、语音听写、斜杠命令、配置项、模式/模型切换、回填/批注注入、草稿持久化、移动评审与 Workbench 分屏行为不回归；无新增后端/API/数据依赖 |

### 1.3 范围

**在范围**

- `agent-web` 会话输入区呈现状态机：`collapsed | expanded`、交互锁守卫、自动收起/显式收起规则、默认折叠与提交后收敛。
- 会话输入浮岛布局与展示：折叠态紧凑单行输入、运行状态与停止、草稿/附件提示；展开态完整承接既有全部输入能力、显式收起入口、平滑过渡与减少动效降级。
- 内部交互防误收起：焦点在输入区内部、模式/模型/配置项下拉与命令建议（含 Portal 浮层）、原生文件选择器、语音转写、IME 组合输入期间的交互识别与延迟判定。
- 草稿/片段/语音/回填/批注注入的保护与恢复；折叠态草稿摘要展示。
- 移动端 `visualViewport` 软键盘适配与会话布局重排、横竖屏/地址栏伸缩、底部安全区与 `44px` 触控热区。
- `SessionView` 与输入区相邻布局（消息流/队列条/输入浮岛）的必要配合，保证折叠/展开、键盘弹出收起时消息列表稳定重排。
- 前端 L2（单元 + 真实浏览器）验证边界界定与既有测试回归。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 后端 `agent-api` / `controller-api` / `cloud-controller` / `admin-api` 与 `contracts/` 任何变更；不新增 GraphQL/OpenAPI 字段、事件、错误码、持久化集合、Redis key 或通知类型。
- 发送、待发队列（`QUEUE`）、立即纠偏（`STEER`）、停止、草稿持久化、片段大小/类型限制、语音转写与命令/配置项业务语义变更。
- 会话消息模型、待处理交互/评审领域模型、权限与多租户边界变更。
- 跨设备/跨会话持久化「展开/收起」用户偏好（默认折叠为每次进入会话的确定的呈现初始态）。
- 应用预览、Workbench 多窗格、移动评审页、工作流/工作群组等其他页面输入区改造（除非共享通用输入控件，需保持其既有行为）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web（本次唯一变更域）"]
        SV["SessionView<br/>对话列布局 / 消息流 flex-1 min-h-0<br/>QueuedPromptBar / InputBox / 移动评审接管"]
        IB["InputBox 呈现壳<br/>折叠态紧凑栏 ↔ 展开态完整浮岛"]
        PSM["ComposerPresentation<br/>呈现状态机（纯逻辑）<br/>collapsed / expanded + 交互锁守卫"]
        LOCK["ComposerInteractionGuard<br/>焦点域 / 内部浮层注册表 / 文件选择锁<br/>IME 组合 / 语音转写 / 点击外部判定"]
        VV["useVisualViewportInset<br/>可视高度与偏移 / 键盘弹出收起"]
        SUB["既有子组件与输入能力<br/>textarea / 片段区 / ConfigOptionsPanel<br/>ModeSwitcher / ModelSwitcher / CommandSuggest<br/>DictationStatusBar / useDictation / prompt-composer"]
        DATA["既有会话状态与回调<br/>isWorking · sending · disabled · status<br/>onSend · onEnqueue · onSteer · onStop"]
        OBS["既有前端 logger（无敏感正文）"]
        PSM --> IB
        LOCK --> PSM
        VV --> SV
        SV --> IB
        IB --> SUB
        IB --> DATA
        IB --> OBS
    end

    subgraph Existing["既有后端与数据（无变更）"]
        GQL["GraphQL contracts 既有<br/>sendSessionMessage / enqueue / steer / cancelGeneration"]
        BE["agent-api / controller-api"]
        DB[("MongoDB / Redis / SSE")]
        GQL --> BE --> DB
    end

    DATA -->|"既有回调（不新增字段/语义）"| GQL
```

说明：

- 折叠/展开完全是客户端呈现层的增量能力，所有业务动作仍经 `InputBox` 既有 props 回调和既有 GraphQL 链路完成；服务端无法感知也不感知输入区折叠状态。
- `ComposerPresentation` 与 `ComposerInteractionGuard` 采用纯逻辑 + 事件输入设计，便于单元测试覆盖全部状态迁移；与 DOM/Portal/文件选择器/`visualViewport` 的适配隔离在边界层。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端框架 | React 19 / TypeScript strict / Vite / Tailwind CSS v4 | 沿用既有体系，不引入新 UI 库或状态库 |
| 呈现状态 | 本地组件状态 + `useSyncExternalStore` / 纯 reducer 模式（与既有 `prompt-composer`、`preview` store 同风格） | 呈现状态仅运行态；纯状态迁移不依赖 React 渲染实现 |
| 浮层/下拉 | 既有 `ModeSwitcher` / `ModelSwitcher` / `ConfigOptionsPanel` / `CommandSuggest` + 既有 Portal 机制 | 通过打开态回调/注册表把 Portal 内交互纳入编辑器交互域 |
| 移动端视口 | 浏览器原生 `visualViewport` API + 既有 `100dvh` / `env(safe-area-inset-bottom)` CSS 能力 | 无新增第三方依赖；不支持 `visualViewport` 的环境回退 CSS 视口单位 |
| 前端测试 | Vitest `unit`（jsdom）+ `browser`（Vitest Browser Mode / Chromium + Tailwind v4） | 状态机/守卫纯单测 + 真实布局/焦点/移动视口/触控热区浏览器测试 |
| 可观测 | `apps/agent-web/src/lib/logger.ts` 既有前端日志出口 | 仅低敏 UI 事件可观测；不记录草稿正文、语音转写内容或凭据 |
| 后端/数据/API | **无变更** | 无 GraphQL/OpenAPI/事件/错误码/数据库/Redis/持久化变更 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 呈现状态机（纯逻辑） | 根据当前 `mode`、草稿摘要、交互锁、会话可用性、外部事件计算下一呈现状态与是否允许收起/展开 | 输出确定性不变量；无 DOM 依赖；可对全部边界组合做表驱动单元测试 |
| 交互守卫（DOM 适配边界） | 收集焦点域、内部浮层/Portal 打开计数、原生文件选择器锁、IME 组合、语音转写状态、指针落点与点击外部事件 | Portal 归属识别不依赖视觉 DOM 子树；延迟离开判定避免「目标先卸载再判定」误收起；选择器锁覆盖窗口失焦返回 |
| `InputBox` 呈现壳 | 渲染折叠态紧凑栏或展开态完整浮岛；保持输入核心控件常驻；显式收起入口与草稿摘要；运行状态/停止入口 | 折叠时非输入工具区不进入 Tab 顺序与可访问树但保持状态挂载；折叠态禁用多行自适应，展开态恢复；过渡动画与减少动效 |
| 移动视口适配 | 监听 `visualViewport` 高度/偏移变化，驱动会话外壳可用高度与输入区位置；软键盘收起触发安全条件折叠判定 | 仅监听必要视口事件并节流/合并；避免在键盘动画期间反复触发布局；无 API 环境优雅回退 |
| 会话布局配合 | `SessionView` 对话列中消息流 `flex-1 min-h-0`、队列条与输入区随可用高度重排；移动评审接管不回归 | 折叠后消息流即时扩展可视区；展开/键盘弹出时当前输入行可见、消息流可滚动，不把整页滚动当输入区避让 |
| 既有输入子组件集成 | 为模式/模型/配置项/命令建议等内部浮层提供逻辑归属声明或打开态上报；保留其既有行为与 props 兼容 | 无业务字段变化；Portal 浮层打开期间锁定展开；关闭后经统一离开判定收敛；语音状态条进行中禁止收起 |
| 会话状态与提交链路 | 复用既有发送/入队/纠偏/停止回调与状态推导；处理提交成功清空、失败回填、外部回填、批注注入、会话切换的呈现事件 | 提交快照与回滚逻辑不变；仅新增「提交是否清空且无新草稿」的呈现结果消费 |

## 3. API 契约设计

### 3.1 GraphQL / OpenAPI / 事件与错误码

- **GraphQL schema 与操作**：无任何新增、修改或废弃字段；不新增 query/mutation/subscription。既有 `sendSessionMessage`、队列/纠偏/停止、会话配置项等操作与错误语义保持完全一致。
- **OpenAPI / REST**：无变更。
- **事件与实时通道**：无新增或修改 SSE/Redis/WebSocket 事件；输入区折叠/展开不向服务端发送状态，也不依赖新增服务端事件驱动。
- **错误码**：无新增服务端错误码；沿用既有发送/队列/纠偏/配置项/语音失败的前端提示与 toast 口径。呈现状态机自身不产生服务端错误，也不因 UI 收起隐藏既有错误反馈（失败时保持展开并展示）。

### 3.2 前端内部组件契约（呈现状态机接口口径）

> 以下为模块级设计契约，不限定具体文件名与代码形态；用于保证状态转移、守卫与消费方语义一致。

```ts
type ComposerPresentationMode = 'collapsed' | 'expanded';

interface ComposerDraftSummary {
  hasText: boolean;
  textPreview: string;       // 仅首行截断摘要，用于折叠态提示
  textLength: number;
  partCount: number;
  hasAttachments: boolean;
}

interface ComposerInteractionLocks {
  focusWithinComposer: boolean;
  registeredOverlayOpenCount: number; // 下拉/配置面板/命令建议等（含 Portal）
  nativeFilePickerOpen: boolean;
  dictationActive: boolean;           // useDictation 状态非 idle
  isComposing: boolean;               // IME 组合输入
  pointerInsideComposer: boolean;
}

interface ComposerPresentationInput {
  disabled: boolean;
  hasDraft: boolean;                  // 非空文本或任一片段
  draftSummary: ComposerDraftSummary;
  locks: ComposerInteractionLocks;
  visualViewportKeyboardOpen?: boolean; // 移动端仅用于自动收起判定与可见性保障
}

type ComposerPresentationEvent =
  | { type: 'MOUNT' }
  | { type: 'INPUT_FOCUS_OR_TAP' }
  | { type: 'OUTSIDE_POINTER_DOWN' }
  | { type: 'EXPLICIT_COLLAPSE' }
  | { type: 'SUBMIT_SETTLED'; clearedSubmittedContent: boolean; hasNewDraft: boolean }
  | { type: 'REFILL_OR_PART_INJECTED' }
  | { type: 'SESSION_CHANGED' }
  | { type: 'DISABLED_CHANGED'; disabled: boolean }
  | { type: 'KEY_ESCAPE' };
```

**状态与不变量**：

1. `mode` 仅允许 `collapsed | expanded`；`disabled=true` 时固定 `collapsed` 且拒绝 `INPUT_FOCUS_OR_TAP` 展开（仍保留只读提示）。
2. `MOUNT` / `SESSION_CHANGED` 初始为 `collapsed`；若恢复草稿/片段，折叠态展示 `draftSummary` 摘要，不自动展开。
3. `INPUT_FOCUS_OR_TAP`、`REFILL_OR_PART_INJECTED` 转 `expanded`；不改变草稿内容与既有回调契约。
4. `OUTSIDE_POINTER_DOWN` 仅在 `!hasDraft && !dictationActive && !isComposing && !pointerInsideComposer && !nativeFilePickerOpen && registeredOverlayOpenCount === 0 && !focusWithinComposer` 时转 `collapsed`；否则保持 `expanded`。
5. `EXPLICIT_COLLAPSE` 在 `dictationActive || isComposing || nativeFilePickerOpen` 时被拒绝，保持 `expanded`（显式收起控件在这些状态下给出不可用原因）；其余情况可转 `collapsed`，且 `hasDraft` 时折叠态必须可见 `draftSummary` 指示，重新展开不丢文本/片段。
6. `SUBMIT_SETTLED`：仅当 `clearedSubmittedContent && !hasNewDraft && !dictationActive && registeredOverlayOpenCount === 0` 时转 `collapsed`；否则保持/转 `expanded`。提交失败回填路径不触发收起。
7. `KEY_ESCAPE`：若有打开的内部浮层/命令建议，由浮层自行消费关闭，呈现状态不变；若无浮层：`!hasDraft` 且无锁时转 `collapsed`，`hasDraft` 时保持 `expanded`（防误丢草稿）。
8. 自动收起判定必须发生在事件完成后（离开目标/浮层卸载/焦点迁移稳定时），不得因点击内部控件引起瞬时焦点丢失而提前收起。
9. 折叠/展开不得卸载文本输入框、语音状态条、片段数据或命令/配置项子组件状态；仅控制呈现与非交互区域的 Tab/可访问性可见性。

### 3.3 鉴权与多租户边界

- 无服务端接口改动，因此无新增鉴权入口、无新增租户/工作区/用户参数、无新增权限判断。
- 输入区是否可操作继续由既有会话状态、只读状态与工作区权限推导（`disabled` 与既有 `readOnly` 渲染分支完全沿用）；折叠态不提供绕过禁用/只读的交互入口。
- 呈现状态为当前标签页内当前用户当前会话实例的内存状态，不跨会话/跨用户共享，不写入服务端，不进入查询/订阅缓存。
- 草稿提示摘要仅从当前已挂载会话的既有草稿/片段派生，不引入跨会话读取；既有按 `sessionId` 隔离的草稿恢复路径不变。
- 既有 GraphQL 鉴权与多租户边界零变化。

## 4. 数据模型

### 4.1 数据库（MongoDB）

**无变更。** 不新增/修改任何集合、字段、索引、迁移或持久化状态机；会话、消息、队列、交互、评审、配置等模型与既有文档完全一致。

### 4.2 缓存与本地存储

| 类别 | 变更 | 说明 |
|---|---|---|
| Redis / 服务端缓存 | 无 | 不新增 key、TTL 或失效通道；折叠状态不跨端同步 |
| GraphQL/Apollo 缓存 | 无 | 不写入缓存；不影响既有查询/轮询/SSE 数据流 |
| `localStorage` 既有草稿键（文案中的 `session_input_<sessionId>` / `session_input_parts_<sessionId>`） | 无结构与语义变更 | 继续承担既有文本/片段草稿恢复；不存储折叠/展开偏好 |
| 运行态呈现状态（内存） | 新增概念状态，不持久化 | `mode`、交互锁计数、`draftSummary`、可视视口 inset；组件卸载/会话切换/刷新后重置为默认 `collapsed` |
| 浏览器视口测量值（内存） | 临时数据，不持久化 | `visualViewport` 高度/偏移仅在运行期消费；无日志正文、无敏感信息 |

### 4.3 派生摘要模型

| 派生字段 | 来源 | 约束 |
|---|---|---|
| `hasDraft` | 文本编辑器当前值 + `prompt-composer` 片段列表 | 文本 `trim()` 非空或片段数 `> 0`；不改变既有草稿持久化口径 |
| `textPreview` / `textLength` | 当前文本草稿 | 折叠态仅展示截断首行摘要；不存库、不写日志；空文本时为空 |
| `partCount` / `hasAttachments` | `prompt-composer` 片段列表 | 仅计数/类型指示；不复制片段内容到呈现状态，避免双份数据源 |

## 5. 核心机制设计（技术设计，不含实现步骤）

### 5.1 呈现状态机与交互守卫

```mermaid
stateDiagram-v2
    [*] --> collapsed: MOUNT / SESSION_CHANGED（有草稿则显示摘要）
    collapsed --> expanded: INPUT_FOCUS_OR_TAP / REFILL_OR_PART_INJECTED
    expanded --> collapsed: OUTSIDE_POINTER_DOWN（安全条件满足）
    expanded --> collapsed: EXPLICIT_COLLAPSE（无转写/IME/文件选择锁）
    expanded --> collapsed: SUBMIT_SETTLED（已清空且无新草稿/锁）
    expanded --> collapsed: KEY_ESCAPE（无浮层且无草稿/锁）
    collapsed --> collapsed: DISABLED_CHANGED(disabled=true)（不可展开）
    expanded --> expanded: 带草稿/附件/语音/浮层/IME/选择器时离开或操作内部控件
```

**守卫设计要点**：

1. **焦点域与内部交互**：编辑器交互域 = 浮岛根 DOM 子树 ∪ 已注册的内部浮层/Portal 节点集合。焦点在文本输入框与内部按钮之间迁移，以及在浮层内选择/操作，均视为内部交互，不触发离开判定。
2. **Portal 浮层归属**：模式切换、模型切换、配置项等若渲染在 Portal 中，由子组件在打开/关闭生命周期上报打开态（或注册其浮层 DOM 引用）；呈现守卫以「打开计数 > 0」锁定 `expanded`，避免因浮层位于浮岛 DOM 之外被误判为点击外部。浮层关闭后再进入统一的离开判定，且提供稳定的延迟判定窗口，使点击外部关闭浮层时不会在同一次指针事件里二次误收起（有草稿时保持展开）。
3. **指针与点击外部**：以指针按下事件的落点判断是否位于交互域内，而非仅依赖 `blur`（`blur` 可能因焦点先迁移到浮层/body 而提前触发）。点击外部且满足安全条件才折叠；点击停止按钮等紧凑态操作不进入文本输入框焦点路径，不触发 `expanded`。
4. **原生文件选择器**：点击添加图片时开启 `nativeFilePickerOpen` 锁，覆盖系统文件选择器导致窗口失焦/页面挂起再返回的整个周期；在变更/取消返回后释放锁，再依据既有草稿/片段与焦点状态判定是否收起，避免移动端选择图片返回后编辑器被错误折叠。
5. **语音转写**：`dictation.status !== 'idle'` 期间 `dictationActive` 锁生效：禁止自动与显式收起，语音状态条与当前输入始终可见；转写完成写回或取消恢复后释放锁，再按草稿/焦点规则处理。语音进行中写回的中间/最终文本不会落入折叠不可见态。
6. **IME 组合输入**：监听组合输入开始/结束；组合期间不触发折叠，避免移动端/中文输入法候选词确认导致输入中断或首字符丢失。
7. **输入保持挂载**：折叠仅对非输入区域做呈现隐藏与交互隔离（不可聚焦、不进入可访问树），文本输入框与关键状态保持挂载；不通过条件卸载输入区来切换形态，确保光标、IME 状态、语音/片段 store 与命令建议逻辑连续。
8. **草稿保护与显式收起**：`hasDraft`（文本或片段）时外部失焦永不自动收起；用户可通过显式收起控件主动折叠，折叠态展示截断草稿预览与片段/附件数量标识；重新展开时光标/选区与片段完整恢复。语音转写/IME/文件选择器中显式收起不可用并说明原因。

### 5.2 折叠态与展开态布局机制

- **折叠态**：输入框固定单行展示（不自动增高、不换行扩张），占位/禁用文案沿用既有语义；紧凑栏可包含运行状态提示与「停止」动作，以及有草稿时的截断摘要/附件标识。整体垂直高度按最小可用单行 + 容器内边距 + 底部安全区设计。
- **展开态**：完整沿用既有浮岛结构（配置项、片段区、语音状态条、多行输入、完整底栏、快捷提示）与既有自动增高上限（`10rem` 内部滚动）；新增显式收起控件并保证其不挤占既有中文主操作的可发现性。
- **过渡与性能**：呈现切换通过布局过渡实现；仅过渡高度/透明度，避免触发布局抖动的飞入/大幅位移；动画时长控制在约 `160–200ms` 并尊重 `prefers-reduced-motion`（减少动效时无损即时切换）。消息列因折叠/展开产生高度重排时，由 `flex-1 min-h-0` 消息流承接，不重挂消息组件、不重算消息列表数据。
- **滚动与焦点**：展开后焦点保持输入框，不主动滚动整页；仅在移动端键盘弹出或输入行被压缩到不可见时，将当前输入行滚动到可视区域（最小必要滚动）。折叠后若有用户显式收起，不强制改变消息列表滚动位置。

### 5.3 运行中与发送中的折叠态控制

- `isWorking || sending` 时折叠态展示运行状态与「停止」；`onStop` 继续直连既有 `handleCancelGeneration` 语义与既有防重复/禁用口径，不新增请求与状态。
- 紧凑态「停止」为独立按钮交互：阻止其触发输入框聚焦/展开；停止成功后状态由会话实时状态回写驱动，若为空草稿则维持/回到 `collapsed`。
- 展开态操作按钮组保持既有条件渲染：运行中按能力展示「立即纠偏 / 加入队列 / 发送 / 停止」，空闲展示「发送」，发送中展示「停止」；折叠态不隐藏关键停止能力。

### 5.4 提交、失败、回填与会话切换的呈现收敛

- **提交链路零改动**：`InputBox` 既有提交快照、失败回填与「新草稿不覆盖」逻辑保留；呈现状态机仅消费提交结果后的判定事件（是否清空本次内容、是否有新草稿/新片段、是否有语音/浮层锁）。
- **提交成功**：本次内容清空且无新草稿/锁时自动转 `collapsed`（运行中折叠态继续显示状态与停止）；若提交期间已输入新文本/新增片段，则保持 `expanded` 保留新内容。
- **提交失败/异常**：内容按既有逻辑回填，呈现保持 `expanded`，不收起、不隐藏错误反馈。
- **外部回填/批注注入**：回填文本或注入片段事件触发 `expanded`，保证内容可见、光标恢复与语音写回逻辑不被折叠打断；若回填时处于禁用只读态，仅更新内容与摘要，不强行展开无效输入区。
- **会话切换**：以当前 `sessionId` 为边界重置呈现状态为 `collapsed`，并按既有草稿恢复逻辑显示摘要；避免上一会话展开态/锁残留影响新会话。

### 5.5 移动端软键盘与视口适配

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as 输入区呈现层
    participant V as visualViewport
    participant L as 会话布局（消息流/输入区）
    U->>C: 轻触折叠输入框
    C->>C: expanded（焦点进入输入框）
    U->>V: 软键盘弹出
    V->>L: 可视高度/偏移变化
    L->>L: 会话外壳按可视高度收缩；消息流 flex-1 收缩且可滚动
    L->>C: 确保当前输入行位于键盘上方
    U->>V: 软键盘收起
    V->>L: 可视高度恢复
    V->>C: 视口恢复事件
    C->>C: 无草稿/锁/转写 -> collapsed；有草稿 -> 保持 expanded 或草稿提示
```

- **视口模型**：移动端会话外壳高度以 `visualViewport.height`（结合 `offsetTop`）驱动并裁剪在可视区域内；不支持该 API 时回退既有 `100dvh`/视口单位与安全区。键盘弹出/收起时优先重排会话外壳与消息流，不依靠页面级滚动「顶起」输入框。
- **输入行可见性**：展开态且键盘弹出期间，保证当前输入行与主操作栏不被键盘遮挡；当视口高度过低时先压缩/滚动消息区，再考虑输入区内部滚动，确保输入行最后才受挤压。
- **键盘收起折叠**：视口恢复且满足状态机安全条件（无草稿、无锁、无转写、无内部浮层）时自动折叠释放消息空间；带草稿保持展开，或维持用户显式收起后的紧凑草稿提示态。键盘动画过程中的连续 resize 事件需去抖/合并，避免中间态误触发折叠。
- **横竖屏与地址栏伸缩**：仅校验并维持展开态/输入行可见性，不因视口尺寸变化主动收起带草稿或正在编辑的编辑器；视口变化不丢失焦点与草稿。
- **触控与安全区**：折叠态输入/停止与展开态移除入口等触控目标热区 ≥ `44px`；底部继续使用 `env(safe-area-inset-bottom)` 适配，折叠态高度计算不忽略安全区。
- **桌面端**：不使用软键盘视口逻辑；点击外部、Portals、窗口缩放与 Workbench 分屏比例变化均按交互守卫与安全条件处理，不误折叠。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 理由与取舍 |
|---|---|---|
| D1 | 折叠是「呈现态切换」而非条件卸载输入区 | 卸载会丢失光标、IME 状态、语音/片段挂载逻辑并增加状态同步复杂度；保持挂载 + 交互隔离可实现零丢字与平滑展开 |
| D2 | 使用纯逻辑呈现状态机 + 独立交互守卫边界 | 将草稿/锁/浮层/IME/视口等复杂条件集中为可验证不变量，避免散落在事件处理器中的布尔判断导致漏收起/误收起 |
| D3 | 自动收起必须同时满足「无草稿 + 无活动锁」，带草稿仅允许显式收起且折叠态展示摘要 | 直接满足「不丢草稿/不误操作」，同时仍保留用户主动释放空间的选择；不把折叠作为草稿销毁或隐藏开关 |
| D4 | Portal 浮层通过打开态/节点归属纳入编辑器交互域，并以指针落点 + 稳定延迟判定替代单一 `blur` | `blur` 在浮层/Portal/选择器/移动端键盘切换下不可靠；逻辑归属 + 延迟判定能覆盖模式/模型下拉、配置面板、命令建议与系统选择器 |
| D5 | 不持久化折叠/展开偏好，每次进入会话默认 `collapsed` | 满足「默认单行输入」诉求且避免用户曾经展开导致后续会话永不折叠；草稿持久化口径不变，不影响既有恢复能力 |
| D6 | 移动端基于 `visualViewport` 重排会话外壳，不使用页面滚动/固定定位硬顶输入区 | 让消息流真实获得剩余空间、输入行不被遮挡，适配 iOS Safari 地址栏与软键盘；不支持环境可安全回退 |
| D7 | 运行中折叠态保留状态 + 停止，且停止不触发展开 | 不牺牲控制权；避免用户为停止必须先展开的额外动作，符合 PRD G3 |
| D8 | 无后端/API/数据模型变更 | 输入区呈现纯前端运行态能力；不引入服务端复杂度、权限面与持久化负担 |

### 6.2 依赖与约束

- 依赖既有 `InputBox` 的 props/回调与状态语义、`prompt-composer` store、`useDictation`、`SessionView` 对话列布局与移动端响应式外壳。
- 依赖既有模式/模型切换、配置项面板、命令建议组件能暴露/配合浮层打开态（若需小范围调整其打开态上报，保持外部 props 与业务行为兼容）。
- 依赖既有前端日志出口与 UI/UX 规范守卫（字号 ≥ `12px`、语义色 Token、无微字号/硬编码色值、减少动效）。
- 不引入新第三方依赖；不新增全局状态库或跨页面事件总线；不改变 `contracts/`、服务端与数据库。
- 移动端 `visualViewport` 行为在 iOS Safari / Android Chrome 上需真实浏览器验证；桌面端与不支持环境走 CSS 回退，不影响基本折叠/展开。
- 既有测试对 `InputBox` 的默认渲染行为断言需随「默认折叠」新基线更新（由下游实现方案落实），但发送/语音/草稿等行为语义不回退。

## 7. 项目结构

> 仅描述包/模块级职责边界；文件级改动清单由下游「实现方案」节点负责。

```
apps/agent-web/src/
├── components/session/
│   ├── InputBox 及其呈现子区域        # 折叠/展开双呈现壳、紧凑栏状态与停止、草稿摘要、显式收起
│   └── 既有输入子组件                  # ModeSwitcher / ModelSwitcher / ConfigOptionsPanel /
│                                       # CommandSuggest / DictationStatusBar 浮层归属与兼容
├── components/session/SessionView      # 对话列布局与输入区相邻配合；移动视口外壳适配入口
├── lib/ 或 hooks/                     # 呈现状态机纯逻辑、交互守卫适配、visualViewport inset hook
└── stores/                            # 既有 prompt-composer 不改语义（仅消费草稿/片段快照）

docs/
├── product/draft/20261228-collapsible-session-composer.md
└── engineering/proposals/20261228-feat-collapsible-session-composer.md
```

## 8. 验证策略（分层职责，测试矩阵由下游实现方案展开）

> 本节仅界定分层责任与必须覆盖的行为边界；具体用例矩阵、测试落点与执行计划由下游「实现方案」节点负责。

| 层级 | 对应防线 | 本方案必须验证的行为边界 |
|---|---|---|
| L2 纯逻辑单元（Vitest unit） | 呈现状态机与守卫 | `MOUNT`/会话切换默认折叠；禁用不可展开；聚焦/回填展开；带草稿/片段/语音/IME/浮层/文件选择锁时不自动收起；显式收起在转写/IME/选择器下被拒绝；提交成功清空+无新草稿才折叠；提交失败/新草稿保持展开；Esc 优先级；浮层打开计数与内部焦点域判定；草稿摘要派生不复制片段内容 |
| L2 真实浏览器（Vitest Browser Mode / Chromium） | 布局、焦点、浮层/Portal、移动视口 | 折叠/展开高度与平滑过渡；减少动效降级；展开后焦点保持与立即键入；运行中折叠态停止可点击且不展开；点击内部下拉/配置项/命令建议/片段删除不误收起；点击外部按草稿规则行为；显式收起带草稿后摘要与完整恢复；附件选择返回不误收起；语音转写中锁定展开；`360px` 无横向溢出、`44px` 触控热区、安全区；模拟 `visualViewport` 键盘弹出/收起时的输入行可见性与布局重排；读屏/键盘 Tab 顺序（隐藏工具区不可达） |
| L3 / L4 | 后端集成 / 全栈 E2E | 本方案无后端/契约变化，不新增 L3/L4 用例；由 L2 真实浏览器覆盖前端交互，下游仅按需确认既有会话黄金路径无回归 |

## 9. 验收标准

- [ ] 进入会话默认 `collapsed` 紧凑单行输入；不渲染完整配置项/片段区/工具栏；只读/未激活态保持折叠并说明原因；切换会话默认折叠，既有草稿恢复后以摘要提示存在。
- [ ] 点击/轻触/键盘聚焦可平滑展开完整编辑区（配置项、片段区、语音状态条、模式/模型、语音/图片/斜杠命令、快捷键提示、发送/加入队列/立即纠偏/停止），焦点与草稿不丢；减少动效即时切换。
- [ ] 运行中/发送中折叠态展示状态且「停止」可见可达、直接停止不展开、不重复触发；展开态操作语义与现状一致。
- [ ] 草稿/附件/片段/语音/IME/文件选择/内部浮层（含 Portal）期间不自动误收起；显式收起带草稿显示摘要且重新展开完整恢复；转写/IME/选择器期间禁止显式收起；发送成功且无新草稿时自动折叠，失败保持展开回填。
- [ ] 点击/操作模式、模型、配置项、语音、图片、斜杠命令、片段删除及浮层内部选项不意外收起；点击外部先关闭浮层再按安全条件收敛；内部焦点切换不收起。
- [ ] 移动端软键盘弹出时当前输入行不被遮挡、消息流随可视高度收缩且可滚动；键盘收起且无草稿/锁时自动折叠释放空间；横竖屏/地址栏伸缩不误折叠；`360px` 无横向溢出、热区 ≥ `44px`、安全区适配。
- [ ] 桌面端点击外部/内部控件/窗口缩放/分屏变化与快捷键行为符合规则；既有发送、队列、纠偏、停止、草稿、语音、命令、配置、回填/批注注入与移动评审/Workbench 行为零回归。
- [ ] 无 `contracts/`、后端、数据库、缓存、权限与领域模型变更；日志不含草稿/转写等敏感正文。
- [ ] L2 单元与真实浏览器验证边界全部覆盖并随同分支交付；既有测试基线按默认折叠更新通过。

## 10. 相关文档

- [[../../product/draft/20261228-collapsible-session-composer.md]] — 产品方案（PRD）
- [Issue #922](https://github.com/Deliay/z-agent-gear/issues/922) — 需求来源
- [[../../engineering/design/20261130-mobile-minimal-core-spec.md]] — 移动端极简核心规范（输入区、触控热区、安全区）
- [[../ui-ux-standards.md]] — UI/UX 设计规范（字号、语义色、交互与反模式）
- [[../frontend-rules.md]] — 前端开发规范（布局溢出、表单输入、测试分层）
- [[../frontend-testing-architecture.md]] — 前端分级测试架构（L2 真实浏览器职责）
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync、日志可观测性）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话与交互领域模型（本次无变更）
