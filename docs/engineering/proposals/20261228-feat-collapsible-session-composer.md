---
description: 会话底部编辑器默认折叠为紧凑单行输入框、聚焦展开完整编辑区的技术提案（Issue #922）：前端呈现状态机、模态选择弹窗/原生选择器/内联命令建议/语音/IME 防误收起交互守卫、草稿保护与摘要呈现、复用既有 ViewportHeightSync 唯一 visualViewport 消费者与动态视口契约；无后端与 API 变更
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

现有代码与架构事实（本方案必须遵循的基线）：

- `InputBox` 通过 props 接收 `isWorking` / `sending` / `disabled` / `status` 与发送、入队、纠偏、停止回调；会话状态语义与按钮可见性规则已经齐备。
- 草稿、片段与语音转写具备独立状态来源：文本草稿与片段按 `sessionId` 恢复/持久化，`prompt-composer` store 持有片段，`useDictation` 持有转写状态；`InputBox` 挂载在 `SessionView` 对话列底部，消息流为 `flex-1 min-h-0` 可伸缩区域。
- **动态视口基线（已合入）**：`ViewportHeightSync` 是 `agent-web` 唯一消费 `window.visualViewport` 的组件，负责在移动端软键盘覆盖时同批写入 `--app-viewport-height` 与 `--app-viewport-offset-top`（`lib/viewport-height.ts` 纯逻辑，rAF 合并、直接写 CSS 变量、零根级 React 重渲染）；移动端 `MainLayout` 使用 `.app-viewport-frame` 有效视口帧，`SessionView` 以 `h-full min-h-0 min-w-0 flex-col` 继承；`index.html` 已声明 `viewport-fit=cover, interactive-widget=resizes-content`；`frontend-rules.md` 与 `viewport-standards.test.ts` 禁止业务代码自行读取 `visualViewport`、禁止 `h-screen` 与任意静态 `<n>vh`。**本方案不得新增第二个 `visualViewport` 消费者，也不得自行计算/写入会话外壳高度或偏移。**
- **实际输入子控件形态**：
  - `ModeSwitcher` / `ModelSwitcher` 打开基于 `Dialog` Portal 的模态选择弹窗（`ModeSelectDialog` / `ModelSelectDialog`，带全屏遮罩，内容层走 `app-overlay-frame`）；
  - `ConfigOptionsPanel` 使用原生 `<select>` 与 `role="switch"` 控件（内联于浮岛）；
  - `CommandSuggest` 是浮岛内 `absolute` 内联浮层（非 Portal，当前无内置点击外部关闭逻辑）；
  - 图片上传通过隐藏 `file input` 触发系统文件选择器。
- **共享入口**：`SessionView`（含 `InputBox`）同时用于普通会话页（`SessionPage`）、Bot 对话页（`BotChatPage`）、工作组左栏成员会话（`WorkgroupPage`）与工作流节点侧边抽屉（`SessionSidePanel`，位于 `app-viewport-frame` 的 `SheetContent` 内）；默认折叠行为由共享组件统一继承。
- **只读与禁用现状**：`SessionView` 中服务端 `readOnlyReason != null` 时渲染顶部只读提示条且 `{!readOnly && <InputBox ... />}` 不渲染底部输入区；非只读但 `status !== 'idling' && status !== 'running'` 时渲染 `InputBox(disabled=true)`；`workspaceReadOnly` 不隐藏也不禁用 `InputBox`（个人托管 Bot 会话仍可对话，写类操作按既有权限拦截）。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 默认紧凑折叠 | 输入区呈现状态机默认 `collapsed`；仅渲染单行输入与紧凑辅助信息；折叠态高度显著低于展开态，消息列通过既有 flex 布局自然获得更多可视空间；共享入口统一继承 |
| G2 | 聚焦平滑展开 | 点击/轻触/键盘聚焦紧凑输入后进入 `expanded`，完整工具区展开且焦点保持在文本输入框；不卸载输入控件、不丢光标与草稿；过渡尊重 `prefers-reduced-motion` |
| G3 | 运行中状态与停止可达 | 折叠态在运行中/发送中渲染运行状态与独立「停止」触控目标，无需展开即可触发既有 `onStop`，且不因点击停止误触发展开/收起 |
| G4 | 草稿/内部交互保护 | 呈现状态机以草稿、片段、语音转写、内联命令建议、模式/模型模态弹窗、原生选择控件/文件选择器、IME 组合等作为交互锁与自动收起守卫；显式收起带草稿时折叠态展示只读摘要，重新展开完整恢复 |
| G5 | 移动端软键盘适配（复用既有视口基线） | 复用既有 `ViewportHeightSync` + `--app-viewport-height`/`--app-viewport-offset-top` + `.app-viewport-frame`（不新增 `visualViewport` 消费者、不自行计算外壳高度/偏移），使会话输入区随根级有效可见高度收缩、当前输入行保持可见；由唯一消费者派生只读软键盘收起信号，按安全条件自动折叠释放空间，并对 iOS 覆盖模式与 Chromium `resizes-content` 模式明确判定与降级 |
| G6 | 零回归与口径一致 | 发送/入队/纠偏/停止、附件与片段、语音听写、斜杠命令、配置项、模式/模型切换、回填/批注注入、草稿持久化、移动评审与 Workbench 分屏行为不回归；只读会话/禁用态/只读工作区口径与现有 `SessionView` 完全一致；无新增后端/API/数据依赖 |

### 1.3 范围

**在范围**

- `agent-web` 会话输入区呈现状态机：`collapsed | expanded`、交互锁守卫、自动收起/显式收起规则、默认折叠与提交后收敛、键盘焦点离开与软键盘收起事件。
- 会话输入浮岛布局与展示：折叠态紧凑单行输入、运行状态与停止、草稿/附件摘要；展开态完整承接既有全部输入能力、显式收起入口、平滑过渡与减少动效降级。
- 内部交互防误收起：与真实控件形态对齐——模式/模型 `Dialog` 模态选择弹窗（Portal + 遮罩）、配置项内联 `<select>`/`role="switch"` 与移动端系统选择器、内联 `CommandSuggest` 浮层、原生文件选择器、语音转写、IME 组合输入；点击外部与浮层关闭的判定顺序与单次指针手势消费。
- 草稿/片段/语音/回填/批注注入的保护与恢复；折叠态只读草稿摘要与附件标识。
- 复用既有动态视口基线：在既有唯一消费者 `ViewportHeightSync` / `lib/viewport-height.ts` 上扩展只读软键盘生命周期信号（不新增监听源、不新增根级 React 重渲染），供输入区状态机订阅；`SessionView` 对话列布局配合。
- 共享入口继承确认：普通会话页、Bot 对话页、工作组成员会话、工作流节点侧边抽屉统一默认折叠并覆盖回归；服务端只读会话不渲染输入区、非只读禁用态折叠不可展开、只读工作区既有规则不变。
- 前端 L1 静态守卫、L2（单元 + 真实浏览器）验证边界界定、非功能需求与既有测试回归。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动（下游「实现方案」节点负责）。
- 后端 `agent-api` / `controller-api` / `cloud-controller` / `admin-api` 与 `contracts/` 任何变更；不新增 GraphQL/OpenAPI 字段、事件、错误码、持久化集合、Redis key 或通知类型。
- 发送、待发队列（`QUEUE`）、立即纠偏（`STEER`）、停止、草稿持久化、片段大小/类型限制、语音转写与命令/配置项业务语义变更。
- **动态视口基础层重写**：不新增 `visualViewport` 监听器、不新增独立软键盘/hook 读取 `visualViewport`、不新增或修改根级高度/偏移变量；不绕开 `ViewportHeightSync` 与 `.app-viewport-frame`。
- 会话消息模型、待处理交互/评审领域模型、权限与多租户边界变更；服务端只读会话改为展示输入区、或只读工作区整体禁用输入区。
- 跨设备/跨会话持久化「展开/收起」用户偏好（默认折叠为每次进入会话的确定呈现初始态）。
- 应用预览、Workbench 多窗格、移动评审页、工作流/工作群组其他页面输入区改造（除非共享通用输入控件，需保持其既有行为）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web（本次唯一变更域）"]
        ML["MainLayout / 共享入口外壳<br/>.app-viewport-frame 有效视口帧<br/>SheetContent 亦走 app-overlay-frame / app-viewport-frame"]
        VHS["既有 ViewportHeightSync（根级）<br/>唯一 visualViewport 消费者<br/>同批写入 --app-viewport-height 与 --app-viewport-offset-top<br/>并发布只读软键盘生命周期信号（外部 store 订阅）"]
        VH["既有 lib/viewport-height.ts<br/>纯逻辑：override 判定 + 有效高度基线/软键盘信号派生"]
        VV["浏览器 visualViewport / window resize / orientationchange"]
        SV["SessionView<br/>h-full min-h-0 flex-col 继承有效视口帧<br/>消息流 flex-1 min-h-0 / QueuedPromptBar / InputBox"]
        IB["InputBox 呈现壳<br/>折叠态紧凑栏（无草稿: 单行 textarea / 有草稿显式收起: 只读摘要触发条）<br/>↔ 展开态完整浮岛"]
        PSM["ComposerPresentation<br/>呈现状态机（纯逻辑）<br/>collapsed / expanded + 交互锁守卫"]
        LOCK["ComposerInteractionGuard<br/>焦点域 / 已注册内部浮层（模态弹窗/命令建议）<br/>原生选择器锁 / 文件选择器锁 / 语音转写 / IME<br/>指针落点与单次手势消费"]
        SUB["既有子组件与输入能力<br/>textarea / 片段区 / ConfigOptionsPanel（原生 select/switch）<br/>ModeSwitcher/ModelSwitcher（Dialog 模态弹窗）<br/>CommandSuggest（内联 absolute）/ DictationStatusBar<br/>useDictation / prompt-composer"]
        DATA["既有会话状态与回调<br/>isWorking · sending · disabled · status<br/>onSend · onEnqueue · onSteer · onStop"]
        OBS["既有前端 logger（lib/logger.ts，无敏感正文）"]
        PSM --> IB
        LOCK --> PSM
        VV --> VHS --> VH
        VHS -->|"同一 rAF 批次写 CSS 变量"| ML
        VHS -.->|"只读信号（仅输入区按需订阅，无根级重渲染）"| PSM
        ML --> SV
        SV --> IB
        IB --> SUB
        IB --> DATA
        IB --> OBS
    end

    subgraph Existing["既有后端与数据（无变更）"]
        GQL["GraphQL contracts 既有<br/>sendSessionMessage / enqueue / steer / cancelGenerate"]
        BE["agent-api / controller-api"]
        DB[("MongoDB / Redis / SSE")]
        GQL --> BE --> DB
    end

    DATA -->|"既有回调（不新增字段/语义）"| GQL
```

说明：

- 折叠/展开完全是客户端呈现层的增量能力，所有业务动作仍经 `InputBox` 既有 props 回调和既有 GraphQL 链路完成；服务端无法感知也不感知输入区折叠状态。
- 会话外壳、弹窗/抽屉与输入区的有效可见高度统一来自既有根级 CSS 变量与 `.app-viewport-frame`；`InputBox` / `SessionView` 不读取 `window.visualViewport`、不计算键盘高度与 `offsetTop`、不写会话级高度样式，避免与根级有效视口帧产生双重高度/偏移冲突和多余 React 重渲染。
- `ComposerPresentation` 与 `ComposerInteractionGuard` 采用纯逻辑 + 事件输入设计，便于单元测试覆盖全部状态迁移；与 DOM、Dialog Portal、原生选择器、文件选择器、IME、语音的适配隔离在边界层。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端框架 | React 19 / TypeScript strict / Vite / Tailwind CSS v4 | 沿用既有体系，不引入新 UI 库或状态库 |
| 呈现状态 | 本地组件状态 + `useSyncExternalStore` / 纯 reducer 模式（与既有 `prompt-composer`、`preview` store 同风格） | 呈现状态仅运行态；纯状态迁移不依赖 React 渲染实现 |
| 既有弹窗/浮层 | Base UI `Dialog` / 既有 `ModeSelectDialog` / `ModelSelectDialog` / `CommandSuggest` / `ConfigOptionsPanel` | 对齐真实形态：模态弹窗走 `app-overlay-frame`；配置项为内联原生控件；命令建议为内联浮层；不新增浮层库 |
| 动态视口 | **复用既有** `ViewportHeightSync`（唯一 `visualViewport` 消费者）+ `lib/viewport-height.ts` + `--app-viewport-height` / `--app-viewport-offset-top` + `.app-viewport-frame` + `interactive-widget=resizes-content` + `env(safe-area-inset-bottom)` | 不新增 `visualViewport` 监听器、不新增视口 CSS 变量、不新增第三方依赖；尊重既有 L1 静态守卫（禁 `h-screen`/静态 `<n>vh`） |
| 前端测试 | Vitest `unit`（jsdom）+ `browser`（Vitest Browser Mode / Chromium + Tailwind v4） | 状态机/守卫/信号纯单测 + 真实布局/焦点/弹窗/原生控件模拟/移动有效视口帧注入浏览器测试 |
| 可观测 | `apps/agent-web/src/lib/logger.ts` 既有前端日志出口 | 仅低敏 UI 事件可观测；不记录草稿正文、语音转写内容或凭据；不直接 `console.*` |
| 后端/数据/API | **无变更** | 无 GraphQL/OpenAPI/事件/错误码/数据库/Redis/持久化变更 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 呈现状态机（纯逻辑） | 根据当前 `mode`、草稿摘要、交互锁、会话可用性、键盘焦点/软键盘事件计算下一呈现状态与是否允许收起/展开 | 输出确定性不变量；无 DOM 依赖；可对全部边界组合做表驱动单元测试 |
| 交互守卫（DOM 适配边界） | 收集焦点域、已注册内部浮层（模式/模型模态弹窗、内联命令建议）打开计数、配置项原生选择器锁、原生文件选择器锁、IME 组合、语音转写状态、指针落点与单次手势消费 | 模态弹窗 Portal 归属由 `open` 状态注册而非 DOM 节点包含；点击遮罩/关闭只结束弹窗交互并消费该次手势；原生 `<select>`/文件选择器锁覆盖系统选择器返回；焦点/指针离开判定不依赖单一 `blur` |
| `InputBox` 呈现壳 | 渲染折叠态紧凑栏或展开态完整浮岛；保持输入核心控件常驻；显式收起入口与草稿摘要；运行状态/停止入口 | 无草稿折叠态保留单行 `textarea`；有草稿显式收起态展示单行只读摘要触发条（`textarea` 保持挂载但视觉隐藏/`inert`）；折叠时非输入工具区不进入 Tab 顺序与可访问树但状态不卸载；过渡动画与减少动效 |
| 既有动态视口信号适配（扩展既有基础层） | 在既有 `ViewportHeightSync` / `lib/viewport-height.ts` 同一 rAF 批次中派生并发布只读软键盘生命周期信号（`inactive | open | dismissed`），供输入区按需订阅；CSS 变量写入职责与阈值判定保持既有单一来源 | 不新增 `visualViewport` 消费者；iOS 覆盖模式由既有 override 判定；Chromium `resizes-content` 由有效高度基线派生；不支持/浮空键盘不误报、降级依赖焦点与显式收起；信号更新不触发根级 React 重渲染 |
| 会话布局配合 | `SessionView` 继续以 `h-full min-h-0 min-w-0 flex-col` 继承父级有效视口帧；消息流 `flex-1 min-h-0`、队列条与输入区随可用高度重排；共享入口（SessionPage / BotChatPage / WorkgroupPage / SessionSidePanel）统一继承 | 不自行设置会话外壳高度/偏移；折叠后消息流即时扩展可视区；键盘弹出时消息流收缩且可滚动，不把整页滚动当输入区避让；只读会话不渲染 `InputBox` 的既有分支不变 |
| 既有输入子组件集成 | 为模式/模型选择弹窗提供逻辑打开态上报；为原生 `<select>` 配置项和文件选择器提供原生选择器锁；为内联 `CommandSuggest` 补齐点击外部关闭与手势消费语义；保留全部既有行为与 props 兼容 | 无业务字段变化；模态弹窗打开/交互/关闭期间锁定展开；命令建议点击外部先关闭建议且不二次收起；语音状态条进行中禁止收起 |
| 会话状态与提交链路 | 复用既有发送/入队/纠偏/停止回调与状态推导；处理提交成功清空、失败回填、外部回填、批注注入、会话切换的呈现事件；保持既有 `readOnlyReason` / `disabled` / `workspaceReadOnly` 分支 | 提交快照与回滚逻辑不变；仅新增「提交是否清空且无新草稿」的呈现结果消费；不新增只读/工作区权限规则 |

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
  textPreview: string;       // 仅首行截断摘要，用于折叠态只读摘要条
  textLength: number;
  partCount: number;
  hasAttachments: boolean;
}

interface ComposerInteractionLocks {
  focusWithinComposer: boolean;
  registeredOverlayOpenCount: number; // 模式/模型模态弹窗、内联命令建议等编辑器拥有的内部选择交互
  nativePickerActive: boolean;        // 原生 <select> 系统选择器、隐藏 file input 文件选择器打开中
  dictationActive: boolean;           // useDictation 状态非 idle
  isComposing: boolean;               // IME 组合输入
  pointerInsideComposer: boolean;
}

interface ComposerPresentationInput {
  disabled: boolean;
  // 服务端只读会话（readOnlyReason != null）不渲染 InputBox，不进入本状态机
  hasDraft: boolean;                  // 非空文本或任一片段
  draftSummary: ComposerDraftSummary;
  locks: ComposerInteractionLocks;
}

type ComposerPresentationEvent =
  | { type: 'MOUNT' }
  | { type: 'INPUT_FOCUS_OR_TAP' }
  | { type: 'OUTSIDE_POINTER_DOWN' }
  | { type: 'FOCUS_LEFT_COMPOSER' }
  | { type: 'SOFT_KEYBOARD_DISMISSED' }
  | { type: 'EXPLICIT_COLLAPSE' }
  | { type: 'SUBMIT_SETTLED'; clearedSubmittedContent: boolean; hasNewDraft: boolean }
  | { type: 'REFILL_OR_PART_INJECTED' }
  | { type: 'SESSION_CHANGED' }
  | { type: 'DISABLED_CHANGED'; disabled: boolean }
  | { type: 'KEY_ESCAPE' };
```

**状态与不变量**：

1. `mode` 仅允许 `collapsed | expanded`；`disabled=true` 时固定 `collapsed` 且拒绝 `INPUT_FOCUS_OR_TAP` 展开（仍保留不可发送占位提示）。服务端只读会话由 `SessionView` 既有分支不渲染 `InputBox`（见 §5.6），不进入本状态机。
2. `MOUNT` / `SESSION_CHANGED` 初始为 `collapsed`；若恢复草稿/片段，折叠态展示 `draftSummary` 只读摘要（点击即展开），不自动展开。
3. `INPUT_FOCUS_OR_TAP`、`REFILL_OR_PART_INJECTED` 转 `expanded`；不改变草稿内容与既有回调契约。
4. `OUTSIDE_POINTER_DOWN` 判定顺序与守卫：
   - **先关闭内部选择交互**：若指针按下时 `registeredOverlayOpenCount > 0` 或存在打开的模式/模型模态弹窗/内联命令建议，只触发对应浮层关闭并**消费本次指针手势**，呈现状态不变（即使无草稿也不在同一次手势中连带收起）；后续独立的外部指针手势才进入下面判定。
   - **交互域内不收起**：若落点在编辑器交互域（浮岛根 DOM 子树 ∪ 已注册内部浮层/模态弹窗内容）内，不触发收起。
   - **真正的外部指针**：落点在交互域外且 `!hasDraft`、`!dictationActive`、`!isComposing`、`!nativePickerActive`、`!pointerInsideComposer`、`registeredOverlayOpenCount === 0` 时转 `collapsed`，并**同步释放文本输入框焦点**（使移动端软键盘随之收起）；只要存在草稿/片段或任一活动锁则保持 `expanded`。
   - **不以 `focusWithinComposer === true` 作为外部收起的阻止条件**：用户聚焦输入框后点击消息流等非聚焦外部区域时，`pointerdown` 瞬间焦点仍在输入框内；收起由指针落点 + 安全守卫判定并主动释放焦点，不能等待 `blur` 或要求焦点已先离开。
5. `FOCUS_LEFT_COMPOSER`（键盘 Tab/Shift+Tab 把焦点移出编辑器交互域）：若 `!hasDraft` 且无任一活动锁转 `collapsed`；若 `hasDraft`（文本或片段）或存在活动锁则保持 `expanded`，避免键盘操作误丢草稿。
6. `SOFT_KEYBOARD_DISMISSED`（来自 §3.3 既有视口基础层派生的只读软键盘收起信号，移动端软键盘由开→收且焦点可能仍在输入框）：若 `!hasDraft`、`!dictationActive`、`!isComposing`、`!nativePickerActive`、`registeredOverlayOpenCount === 0` 转 `collapsed`；若存在草稿/片段或任一活动锁保持 `expanded`（不强制展开、不覆盖已显式收起的摘要态，也不与输入框焦点状态耦合）。
7. `EXPLICIT_COLLAPSE` 在 `dictationActive || isComposing || nativePickerActive || registeredOverlayOpenCount > 0` 时被拒绝，保持 `expanded`（显式收起控件在这些状态下不可用并说明原因）；其余情况可转 `collapsed`，且 `hasDraft` 时折叠态必须展示只读 `draftSummary` 摘要条，重新展开不丢文本/片段/光标。
8. `SUBMIT_SETTLED`：仅当 `clearedSubmittedContent && !hasNewDraft && !dictationActive && !nativePickerActive && registeredOverlayOpenCount === 0` 时转 `collapsed`；否则保持/转 `expanded`。提交失败回填路径不触发收起。
9. `KEY_ESCAPE`：若有打开的内部模态弹窗/命令建议，先由该交互消费关闭，呈现状态不变；若浮层已关闭且无锁：`!hasDraft` 时转 `collapsed`，`hasDraft` 时保持 `expanded`（防误丢草稿）。
10. 自动收起判定必须发生在事件完成后（离开目标/浮层关闭/焦点迁移稳定时），不得因点击内部控件、弹窗关闭或焦点瞬时迁移而提前收起；同一次指针手势最多触发一个层级（选择交互关闭或收起）的状态变化。
11. 折叠/展开不得卸载文本输入框、语音状态条、片段数据或命令/配置项子组件状态；仅控制呈现与非交互区域的 Tab/可访问性可见性。

### 3.3 复用既有动态视口契约与只读软键盘信号

**不变契约（来自既有动态视口基础层，禁止变更或绕开）**：

| 契约 | 既有定义 | 本次约束 |
|---|---|---|
| `ViewportHeightSync` | 根级唯一 `visualViewport` 消费者；监听 window resize/orientationchange 与 visualViewport resize/scroll，rAF 合并 | 继续作为唯一消费者与唯一写方；本次仅允许在同批 compute 中派生只读信号，不新增任何其他 `visualViewport` 监听/读取 |
| CSS 变量 | `--app-viewport-height`（默认 `100vh`，`@supports (height:100dvh)` 升级，移动键盘覆盖时 px 覆盖）与 `--app-viewport-offset-top` | 不改名、不新增变量、不重复计算；输入区与 `SessionView` 不直接写这两个变量 |
| 有效视口帧 | `.app-viewport-frame` / `.app-overlay-frame`：`position: fixed; top: var(--app-viewport-offset-top); height: var(--app-viewport-height)` | `MainLayout` 外壳、`DialogContent` 模态选择弹窗与 `SheetContent`（工作流节点侧边抽屉）继续消费；输入区仅作为内层 flex 区域自然继承 |
| 视口元信息 | `viewport-fit=cover`、`interactive-widget=resizes-content` | 不变；Chromium 系键盘弹出收缩布局视口时由 `100dvh`/布局自然跟随，不通过 JS 重复补偿 |
| 回退与守卫 | 旧浏览器回退 `100vh` 默认值；静态守卫禁 `h-screen` 家族与任意静态 `<n>vh`；缩放/桌面不覆盖 | 新增代码不得引入静态 `<n>vh`、新视口监听或第二套高度来源 |

**只读软键盘生命周期信号（扩展既有基础层，供输入区按需订阅）**：

- 唯一写方：`ViewportHeightSync` 在其既有 rAF 合批 compute 中，基于既有 `resolveViewportOverride` 结果与当前布局/可视高度派生 `SoftKeyboardSignal`；纯派生逻辑位于既有 `lib/viewport-height.ts`，可直接单元测试。
- 只读契约：

```ts
interface ViewportKeyboardSnapshot {
  // inactive: 未判定键盘打开或信号不适用；open: 判定移动端软键盘/可视区收缩激活；dismissed: 由 open 恢复（单次边沿）
  phase: 'inactive' | 'open' | 'dismissed';
  // 判定来源：visual-overlay = iOS 覆盖模式（既有 override 生效）；resizes-content = Chromium 布局视口收缩；none = 无可靠信号
  source: 'visual-overlay' | 'resizes-content' | 'none';
  // 仅 open → 非 open 的边沿产生 dismissed；重复无变化不重复通知
  transitionSeq: number;
}

// 模块级外部 store：subscribe/getSnapshot，仅供输入区按需订阅；
// 不通过 React Context 下发、不触发根级/消息列表重渲染。
```

**两种模式的判定与降级**：

1. **iOS Safari 等覆盖模式（`visual-overlay`）**：复用既有 `resolveViewportOverride`（移动端环境、`scale ≈ 1`、`layoutHeight - visualHeight > 120px` 阈值）得到 override。override 生效期间信号为 `open`；override 被清除（可视高度恢复到布局高度附近、旋转屏幕或卸载）后，若之前为 `open` 则产生 `dismissed` 并回 `inactive`。`offsetTop` 仍只由既有逻辑写入 `--app-viewport-offset-top`，输入区不直接读取。
2. **Chromium 等 `interactive-widget=resizes-content` 模式（`resizes-content`）**：键盘弹出时布局视口与可视视口同步收缩，既有 override 通常为 `null`，仅靠 `layoutHeight - visualHeight` 无法识别键盘。派生逻辑维护当前会话/方向内的**有效高度基线**（在挂载与 `orientationchange` 后从有效高度重新建立，取已观测最大有效高度；有效高度 = override 生效时的 `override.height`，否则为 `window.innerHeight`）：有效高度相对基线收缩超过既有阈值（`120px`）时判定 `open`，恢复到基线附近时判定 `dismissed` 并回到 `inactive`。`resize` 事件（键盘弹出/收起驱动）进入既有 rAF 合批后统一派生，不新增监听源。普通浏览器地址栏伸缩的小幅高度变化通常小于阈值或被基线吸收，不误判；旋转屏幕重置基线避免旧方向高度造成假收起。
3. **无法可靠判定 / 降级**：桌面端（`isMobileViewportEnvironment() === false`）、浏览器不支持 `visualViewport`、浮空/分屏键盘未导致有效高度显著收缩、或键盘在页面初始即以打开态挂载（基线可能偏小）时，信号保持 `inactive`/`none`，**不产生错误的 `dismissed`**。此时自动收起降级依赖 `FOCUS_LEFT_COMPOSER`、`OUTSIDE_POINTER_DOWN` 与用户显式收起；已有输入可见性仍由既有有效视口帧与根滚动锁定保障。
4. **发布与清理**：信号与 CSS 变量在同一 rAF 批次更新；仅当 `phase/source` 实际变化时通知订阅者；`ViewportHeightSync` 卸载、`orientationchange` 或异常捕获时恢复基线并复位信号；订阅仅在输入区处于移动端且需要响应键盘收起时按需启用，卸载/折叠时解绑，不触发应用根级、消息列表或查询层重渲染。

### 3.4 鉴权与多租户边界

- 无服务端接口改动，因此无新增鉴权入口、无新增租户/工作区/用户参数、无新增权限判断。
- **只读/禁用/只读工作区口径与现有 `SessionView` 一致**：
  - 服务端判定只读会话（`readOnlyReason != null`，六类只读原因）：继续渲染顶部只读提示条且不渲染 `InputBox`；本次折叠/展开能力不改变该分支，历史草稿保留在既有本地存储中不丢失。
  - 非只读但暂不可发送（`status !== 'idling' && status !== 'running'`）：继续渲染 `InputBox(disabled=true)`；折叠态仅展示不可发送单行占位与原因，状态机拒绝展开工具区，不提供无效交互。
  - `workspaceReadOnly`：不隐藏/不禁用 `InputBox`；既有个人托管 Bot 会话可继续对话、其他写类操作按既有权限规则拦截，不新增全局禁用或隐藏输入区的行为。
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
| `localStorage` 既有草稿键（`session_input_<sessionId>` / `session_input_parts_<sessionId>`） | 无结构与语义变更 | 继续承担既有文本/片段草稿恢复；不存储折叠/展开偏好；服务端只读会话不渲染输入区时亦不清空这些草稿键 |
| 运行态呈现状态（内存） | 新增概念状态，不持久化 | `mode`、交互锁计数、`draftSummary`、`SoftKeyboardSignal` 订阅；组件卸载/会话切换/刷新后重置为默认 `collapsed`；不复制片段/正文内容 |
| 浏览器有效视口数据（既有 CSS 变量 + 新增只读信号内存态） | 复用既有变量；新增信号仅在内存 | 有效高度/偏移继续由 `ViewportHeightSync` 写入既有 `--app-viewport-height` / `--app-viewport-offset-top`；只读 `SoftKeyboardSignal` 不持久化、不写日志正文、不新增视口监听 |

### 4.3 派生摘要模型

| 派生字段 | 来源 | 约束 |
|---|---|---|
| `hasDraft` | 文本编辑器当前值 + `prompt-composer` 片段列表 | 文本 `trim()` 非空或片段数 `> 0`；不改变既有草稿持久化口径 |
| `textPreview` / `textLength` | 当前文本草稿 | 折叠态仅展示截断首行摘要（只读摘要条）；不存库、不写日志；空文本时为空 |
| `partCount` / `hasAttachments` | `prompt-composer` 片段列表 | 仅计数/类型指示；不复制片段内容到呈现状态，避免双份数据源 |

## 5. 核心机制设计（技术设计，不含实现步骤）

### 5.1 呈现状态机与交互守卫

```mermaid
stateDiagram-v2
    [*] --> collapsed: MOUNT / SESSION_CHANGED（有草稿则显示只读摘要）
    collapsed --> expanded: INPUT_FOCUS_OR_TAP / REFILL_OR_PART_INJECTED
    expanded --> collapsed: OUTSIDE_POINTER_DOWN（真正外部落点且无草稿/活动锁，同步失焦）
    expanded --> collapsed: FOCUS_LEFT_COMPOSER（无草稿/活动锁）
    expanded --> collapsed: SOFT_KEYBOARD_DISMISSED（无草稿/活动锁）
    expanded --> collapsed: EXPLICIT_COLLAPSE（无弹窗/命令建议/转写/IME/原生选择器锁）
    expanded --> collapsed: SUBMIT_SETTLED（已清空且无新草稿/锁）
    expanded --> collapsed: KEY_ESCAPE（无浮层且无草稿/锁）
    collapsed --> collapsed: DISABLED_CHANGED(disabled=true)（不可展开）
    expanded --> expanded: 带草稿/片段/语音/IME/弹窗/命令建议/原生选择器时离开或操作内部控件
    expanded --> expanded: 打开内部选择交互（先关闭浮层的手势不二次收起）
```

**守卫设计要点（对齐真实控件形态）**：

1. **焦点域与编辑器交互域**：编辑器交互域 = 浮岛根 DOM 子树 ∪ 已注册的内部选择交互（模式/模型模态弹窗内容 + 内联命令建议列表）。焦点在文本输入框与内部按钮/开关/选择控件之间迁移视为内部交互；焦点离开到编辑器外由 `FOCUS_LEFT_COMPOSER` 单独处理。
2. **模式/模型模态选择弹窗（`Dialog` Portal + 全屏遮罩）**：`ModeSwitcher` / `ModelSwitcher` 打开的是带遮罩的模态弹窗，而非轻量下拉。由打开生命周期向交互守卫上报 `overlayOpenCount`（打开锁定 `expanded`）；弹窗内容层位于 `app-overlay-frame`，由既有动态视口契约定位，输入区不干预其高度。点击遮罩、关闭按钮、取消或确认仅关闭该弹窗并**消费本次手势**，不在同一次交互中连带收起编辑器（即使无草稿也需下一次独立外部操作才收起）；弹窗关闭后若有草稿/焦点仍保持展开。
3. **配置项内联控件与原生选择器**：`ConfigOptionsPanel` 的 `role="switch"` 与 `<select>` 位于浮岛内部 DOM。开关操作属于内部交互；移动端原生 `<select>` 会弹出系统选择器并可能引发窗口失焦/页面挂起，进入 `nativePickerActive` 锁：由打开/焦点进入开始，至选择完成、取消（change/blur）或窗口重新聚焦返回后释放；期间与返回后不因窗口失焦触发收起。有草稿或片段时返回后保持展开可见。
4. **内联 `CommandSuggest`（`absolute` 非 Portal）**：`showSuggest` 为真时计入 `overlayOpenCount`；点击建议列表内部属于交互域内。当前组件没有内置点击外部关闭逻辑，本次交互设计补齐：在编辑器外部的指针按下时，若建议列表打开，**先调用既有 `onClose` 关闭建议并消费本次手势**，不丢失已输入 `/` 命令文本，也不在同一次手势中收起编辑器；后续再次点击外部且安全时才收起；有草稿时始终不自动收起。`Esc` 同样先由命令建议消费关闭，再按无浮层规则处理。
5. **原生文件选择器**：点击添加图片时开启 `nativePickerActive` 锁，覆盖系统文件选择器导致窗口失焦/页面挂起再返回的整个周期；在变更/取消返回后释放锁，再依据既有草稿/片段与焦点状态判定是否收起，避免移动端选择图片返回后编辑器被错误折叠。
6. **语音转写**：`dictation.status !== 'idle'` 期间 `dictationActive` 锁生效：禁止自动与显式收起，语音状态条与当前输入始终可见；转写完成写回或取消恢复后释放锁，再按草稿/焦点规则处理。语音进行中写回的中间/最终文本不会落入折叠不可见态。
7. **IME 组合输入**：监听组合输入开始/结束；组合期间不触发折叠，避免移动端/中文输入法候选词确认导致输入中断或首字符丢失。
8. **指针真正外部与焦点迁移**：外部指针判定不以当前焦点在不在输入框为前置（见 §3.2 不变量 4）；若满足安全条件则转 `collapsed` 并同步释放输入框焦点/收起软键盘；若点击的是会接管焦点的外部控件，由其随后获得焦点。键盘 Tab 离开由 `FOCUS_LEFT_COMPOSER` 判定，有草稿时不收起。
9. **输入保持挂载与草稿折叠呈现**：折叠仅对非当前可见区域做呈现隐藏与交互隔离（不可聚焦、不进入可访问树），文本输入框、片段数据、语音/命令/配置项状态保持挂载，不通过条件卸载切换形态。无草稿折叠态直接保留单行 `textarea`；**有草稿的显式收起/恢复草稿初始折叠态**显示单行只读摘要触发条（截断首行文本预览 + 片段/附件数量标识），`textarea` 仍挂载但视觉隐藏且 `inert`/不可聚焦；点击摘要条触发 `INPUT_FOCUS_OR_TAP` 展开并将焦点/光标恢复到原选区。避免把多行 `textarea` 裁切成一行造成内容误读或光标问题。
10. **同一次手势单一层级**：模态弹窗遮罩/关闭、命令建议外部关闭优先消费手势；下一次独立外部 pointerdown 才进入 `OUTSIDE_POINTER_DOWN` 收起判定，修复“关闭浮层时顺带收起或带草稿误收起”的双重触发。

### 5.2 折叠态与展开态布局机制

- **折叠态（无草稿）**：`textarea` 固定单行展示（不自动增高、不换行扩张），占位/禁用文案沿用既有语义；紧凑栏可包含运行状态提示与「停止」动作。整体垂直高度按最小可用单行（触控热区 ≥ `44px`）+ 容器内边距 + 底部安全区设计。
- **折叠态（有草稿）**：展示单行只读摘要触发条——截断草稿首行预览、文本长度或「草稿」标识、附件/片段数量标识，整体为可点击/可键盘聚焦的展开入口；不展示多行输入框裁切效果，也不丢失原草稿数据。
- **展开态**：完整沿用既有浮岛结构（配置项、片段区、语音状态条、多行输入、完整底栏、快捷提示）与既有自动增高上限（`10rem` 内部滚动）；新增显式收起控件并保证其不挤占既有中文主操作的可发现性。
- **过渡与性能**：呈现切换通过布局过渡实现；仅过渡高度/透明度，避免触发布局抖动的飞入/大幅位移；动画时长控制在约 `160–200ms` 并尊重 `prefers-reduced-motion`（减少动效时无损即时切换）。消息列因折叠/展开产生高度重排时，由 `flex-1 min-h-0` 消息流承接，不重挂消息组件、不重算消息列表数据、不重新订阅 SSE。
- **滚动与焦点**：展开后焦点保持输入框，不主动滚动整页；仅在移动端键盘弹出或输入行被压缩到不可见时，将当前输入行滚动到可视区域（最小必要滚动）。折叠后若有用户显式收起，不强制改变消息列表滚动位置。

### 5.3 运行中与发送中的折叠态控制

- `isWorking || sending` 时折叠态展示运行状态与「停止」；`onStop` 继续直连既有 `handleCancelGeneration` 语义与既有防重复/禁用口径，不新增请求与状态。
- 紧凑态「停止」为独立按钮交互：阻止其触发输入框聚焦/展开；停止成功后状态由会话实时状态回写驱动，若为空草稿则维持/回到 `collapsed`。
- 展开态操作按钮组保持既有条件渲染：运行中按能力展示「立即纠偏 / 加入队列 / 发送 / 停止」，空闲展示「发送」，发送中展示「停止」；折叠态不隐藏关键停止能力。

### 5.4 提交、失败、回填与会话切换的呈现收敛

- **提交链路零改动**：`InputBox` 既有提交快照、失败回填与「新草稿不覆盖」逻辑保留；呈现状态机仅消费提交结果后的判定事件（是否清空本次内容、是否有新草稿/新片段、是否有语音/原生选择器/弹窗/命令建议锁）。
- **提交成功**：本次内容清空且无新草稿/锁时自动转 `collapsed`（运行中折叠态继续显示状态与停止）；若提交期间已输入新文本/新增片段，则保持 `expanded` 保留新内容。
- **提交失败/异常**：内容按既有逻辑回填，呈现保持 `expanded`，不收起、不隐藏错误反馈。
- **外部回填/批注注入**：回填文本或注入片段事件触发 `expanded`，保证内容可见、光标恢复与语音写回逻辑不被折叠打断；若回填时处于非只读禁用态，仅更新内容与摘要，不强行展开无效输入区。
- **会话切换**：以当前 `sessionId` 为边界重置呈现状态为 `collapsed`，并按既有草稿恢复逻辑显示只读摘要；避免上一会话展开态/锁遗留影响新会话。

### 5.5 移动端软键盘与视口适配（复用既有有效视口帧）

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as 输入区呈现层
    participant V as ViewportHeightSync（唯一 visualViewport 消费者）
    participant F as MainLayout .app-viewport-frame / 有效视口帧
    participant L as 会话布局（消息流 / 输入区）
    U->>C: 轻触折叠输入框
    C->>C: expanded（焦点进入输入框）
    U->>F: 软键盘弹出（iOS 覆盖或 Chromium resizes-content）
    V->>V: 既有 rAF 合批计算 override 与有效高度基线
    V->>F: 写 --app-viewport-height / --app-viewport-offset-top（既有契约）
    V-->>C: 只读信号 phase=open（不触发根级重渲染）
    F->>L: 会话外壳可用高度变化；消息流 flex-1 收缩且可滚动
    L->>C: 当前输入行位于键盘上方（输入区不自行计算高度/偏移）
    U->>F: 软键盘收起
    V->>F: 恢复/清除既有视口覆盖
    V-->>C: 只读信号 open → dismissed
    C->>C: 无草稿/锁/转写 → collapsed；有草稿 → 保持 expanded 或摘要态
```

- **视口模型**：继续由既有 `ViewportHeightSync` 与 `.app-viewport-frame` 驱动整个移动端外壳的有效可用高度/偏移；`SessionView` 以 `h-full min-h-0 flex-col` 继承，消息流 `flex-1 min-h-0` 在软键盘弹出/收起时自然收缩/扩展；输入区作为底部 flex 子项跟随，不自行读取 `visualViewport`、不写高度、不依赖页面滚动顶起输入框。`MainLayout` 根级滚动锁定与 `interactive-widget=resizes-content` 保持既有行为。
- **输入行可见性**：展开态且键盘弹出期间，优先由有效视口帧与消息流收缩保证输入区位于可视区域；当视口高度过低时先压缩/滚动消息区，再考虑输入区内部滚动，确保当前输入行最后才受挤压。仅当输入行仍不可见时做最小必要的 `nearest` 滚动，不修改根级高度/偏移。
- **键盘收起折叠**：仅由既有视口同步器 `ViewportHeightSync` 派生并发布的 `SOFT_KEYBOARD_DISMISSED` 驱动（见 §3.3）；无草稿/锁/转写等安全条件满足时自动折叠释放消息空间；带草稿保持展开或维持用户显式收起后的只读摘要态。iOS 覆盖模式与 Chromium `resizes-content` 模式的判定与不可靠场景降级见 §3.3；不通过输入区自行监听或猜测键盘高度。
- **横竖屏与地址栏伸缩**：仅校验并维持展开态/输入行可见性，不因小幅视口尺寸变化主动收起带草稿或正在编辑的编辑器；旋转屏幕由既有 `orientationchange` 清理覆盖并重置基线，不丢失焦点与草稿、不误报 `dismissed`。
- **触控与安全区**：折叠态输入/摘要条/停止与展开态显式收起等触控目标热区 ≥ `44px`；底部继续消费既有 `env(safe-area-inset-bottom)` 安全区；折叠态高度计算不忽略安全区。
- **共享入口布局**：`SessionSidePanel` 位于 `SheetContent`（`app-viewport-frame`）内，`BotChatPage` / `WorkgroupPage` / `SessionPage` 均由主外壳有效视口帧继承；所有入口共享同一状态机与视口信号，不产生独立高度/监听。
- **桌面端**：不使用软键盘信号；点击外部、模态弹窗、内联命令建议、原生 `<select>` 选择器、窗口缩放与 Workbench 分屏比例变化均按交互守卫与安全条件处理，不误折叠。

### 5.6 只读、禁用态与共享入口边界（与现有 `SessionView` 对齐）

| 场景 | 现状与本次设计 | 呈现与草稿行为 |
|---|---|---|
| 服务端只读会话（`readOnlyReason != null` 六类只读原因） | 既有顶部只读提示条与 `{!readOnly && <InputBox/>}` 分支**完全沿用**；不渲染底部输入区，不在输入区状态机内 | 无折叠输入栏；历史草稿保留在既有本地键中不丢失；恢复为可写后按默认 `collapsed` + 摘要恢复 |
| 非只读但暂不可发送（`disabled=true`：`status` 非 `idling`/`running`，如连接中/断连/已结束） | `InputBox` 仍渲染；状态机初始 `collapsed`，`disabled` 时固定折叠并拒绝展开 | 展示既有禁用占位与不可发送原因，不展示无效工具区；有历史草稿时以只读摘要提示存在，不丢失 |
| 只读工作区（`workspaceReadOnly=true`，但服务端未判只读） | **不整体隐藏/禁用 `InputBox`**（与现有代码一致）；个人托管 Bot 会话仍可对话，其他写类操作继续按既有权限规则拦截 | 正常折叠/展开；写操作受限沿用既有服务端/前端提示，不新增绕过入口 |
| 共享入口：普通会话页 / Bot 对话页 / 工作组左栏 / 工作流节点侧边抽屉 | 均由 `SessionView` 统一渲染 `InputBox`，无单独分支；全部继承默认 `collapsed` 与聚焦展开 | 各入口既有布局、只读提示、移动评审接管、分屏与侧边面板行为零回归；下游验证需覆盖四处入口 |

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 理由与取舍 |
|---|---|---|
| D1 | 折叠是「呈现态切换」而非条件卸载输入区 | 卸载会丢失光标、IME 状态、语音/片段挂载逻辑并增加状态同步复杂度；保持挂载 + 交互隔离可实现零丢字与平滑展开 |
| D2 | 使用纯逻辑呈现状态机 + 独立交互守卫边界 | 将草稿/锁/弹窗/命令建议/原生选择器/IME/键盘事件等复杂条件集中为可验证不变量，避免散落在事件处理器中的布尔判断导致漏收起/误收起 |
| D3 | 自动收起必须同时满足「无草稿 + 无活动锁」，带草稿仅允许显式收起且折叠态展示只读摘要条（不裁切多行 textarea） | 直接满足「不丢草稿/不误操作」，同时仍保留用户主动释放空间的选择；避免多行草稿在紧凑态被裁切误导或焦点不可达 |
| D4 | 按真实控件形态建模：模式/模型模态 `Dialog` Portal 用打开态注册；原生 `<select>`/文件选择器用 `nativePickerActive` 锁；内联 `CommandSuggest` 补齐点击外部关闭与手势消费；以指针落点 + 稳定延迟判定 + 手势消费替代单一 `blur` | `blur` 在模态弹窗、Portal、原生系统选择器、移动端键盘切换下不可靠；真实形态 + 逻辑归属 + 单次手势消费覆盖所有内部交互，避免关闭弹窗时二次误收起 |
| D5 | 不持久化折叠/展开偏好，每次进入会话默认 `collapsed` | 满足「默认单行输入」诉求且避免用户曾经展开导致后续会话永不折叠；草稿持久化口径不变，不影响既有恢复能力 |
| D6 | **复用既有动态视口基础层**：`ViewportHeightSync` 保持唯一 `visualViewport` 消费者与唯一 CSS 变量写方，在其 rAF 合批中扩展只读软键盘生命周期信号；输入区不自行监听/计算高度/偏移；Chromium `resizes-content` 用有效高度基线派生，不可靠时降级到焦点/指针/显式收起 | 遵守 `frontend-rules.md` 单一消费者与 `.app-viewport-frame` 契约，避免双重高度/偏移和根级重渲染；同时解决 Chromium 键盘不产生 override 导致无法识别键盘收起的问题；不接受新增独立 `useVisualViewportInset` 或每个组件各自监听键盘的方案 |
| D7 | 运行中折叠态保留状态 + 停止，且停止不触发展开 | 不牺牲控制权；避免用户为停止必须先展开的额外动作，符合 PRD G3 |
| D8 | 无后端/API/数据模型变更 | 输入区呈现纯前端运行态能力；不引入服务端复杂度、权限面与持久化负担 |
| D9 | 只读/禁用/只读工作区与共享入口沿用现有 `SessionView` 分支与权限口径 | 只读会话本就不渲染输入区、只读工作区下个人托管 Bot 会话仍可对话；避免产品口径与现有代码/领域模型冲突，不新增隐藏或权限副作用 |

### 6.2 依赖与约束

- 依赖既有 `InputBox` 的 props/回调与状态语义、`prompt-composer` store、`useDictation`、`SessionView` 对话列布局与共享入口（SessionPage / BotChatPage / WorkgroupPage / SessionSidePanel）。
- 依赖既有动态视口基础层（`ViewportHeightSync` / `lib/viewport-height.ts` / `--app-viewport-height` / `--app-viewport-offset-top` / `.app-viewport-frame` / `interactive-widget=resizes-content` / 根级滚动锁定），仅做只读信号扩展；不得修改既有两个 CSS 变量的语义、既有阈值与静态守卫。
- 依赖既有模式/模型选择弹窗、`ConfigOptionsPanel` 与 `CommandSuggest` 能配合暴露打开态/原生选择器生命周期及点击外部关闭；保持外部 props 与业务行为兼容。
- 依赖既有前端日志出口 `lib/logger.ts`、`no-console` 守卫与 UI/UX 规范守卫（字号 ≥ `12px`、语义色 Token、无微字号/硬编码色值、减少动效）。
- 不引入新第三方依赖；不新增全局状态库或跨页面事件总线；不改变 `contracts/`、服务端与数据库。
- 移动端信号判定（iOS Safari 覆盖模式与 Android/Chromium `resizes-content` 模式、地址栏伸缩、旋转屏幕）需真实浏览器与真机验证；桌面端与不支持环境走既有 CSS 回退，不影响基本折叠/展开。
- 既有测试对 `InputBox` 的默认渲染行为断言需随「默认折叠」新基线更新（由下游实现方案落实），但发送/语音/草稿/只读分支等行为语义不回退。
- `ViewportHeightSync` 的既有 L2 单测与 `viewport-standards.test.ts` 静态守卫必须保持通过并扩展信号派生用例；不得以新增 `visualViewport` 监听绕过既有守卫。

## 7. 非功能需求

### 7.1 性能与渲染稳定性

- 默认 `collapsed` 首帧即呈现紧凑单行形态，不依赖额外异步请求/测量后切换，无首屏闪动或高度跳变。
- 展开/收起动画时长约 `160–200ms`，交互反馈及时；`prefers-reduced-motion` 下即时切换。呈现切换只影响输入区自身布局，不重挂消息列表、不重启 SSE、不触发 GraphQL 查询或 Apollo 缓存失效。
- 折叠/展开与输入不引发消息列表重排抖动或滚动位置跳变；消息流仅做既有 flex 伸缩。
- 不新增 `visualViewport` 监听器与全局 resize 监听；复用 `ViewportHeightSync` 既有 rAF 合批，信号仅在状态变化时通知按需订阅的输入区；输入区折叠/卸载时解绑订阅，不触发根级或消息列表 React 重渲染。
- 键盘弹出/收起过程只由既有有效视口帧驱动布局重排，不迫使输入区逐事件查询布局属性造成强制同步布局；不重复写 CSS 变量（沿用既有值相等跳过写入）。
- 派生摘要仅计算首行截断与计数，不复制全文/片段数据，不高频日志；长草稿/多片段时不造成明显输入延迟。

### 7.2 可访问性与减少动效

- 折叠态紧凑输入/只读摘要触发条/停止按钮与展开态内部控件均具备可访问名称与明确状态语义（展开/收起状态、运行状态 `role="status"` 等）；数值/计数使用 `tabular-nums`。
- 折叠态隐藏的完整工具区不进入 Tab 顺序与可访问树（`inert` / `aria-hidden` 语义），但保持状态挂载；展开后完整键盘可达、焦点留在输入框；模态弹窗关闭后焦点回到触发控件/输入框；`Esc` 按「浮层优先、其次无草稿收起」处理。
- 只读摘要条可被键盘聚焦并以 Enter/Space 展开，读屏可感知「草稿/附件存在」提示；中文输入法组合输入不受折叠/焦点变化打断。
- 遵循统一 UI/UX 规范：全站字号不低于 `12px`、语义色 Token、亮暗主题一致、无原生 Emoji 图标、无新增嵌套卡片滥用；移动端触控热区 ≥ `44px`，底部安全区适配，`360px` 及以上无横向溢出。
- 尊重 `prefers-reduced-motion`：展开/收起与任何状态过渡可降级为即时切换，焦点与草稿行为不变。

### 7.3 安全与隐私

- 不新增服务端接口、鉴权路径、租户/工作区/用户入参或权限判断；不弱化服务端只读、非只读禁用态与只读工作区既有边界，折叠态不提供绕过禁用/只读的入口。
- 呈现状态、草稿摘要与软键盘信号均为当前用户当前标签页内运行态，不跨用户/跨会话共享，不持久化、不写入 URL/查询缓存/服务端。
- 日志、错误提示、DOM 数据属性不得包含草稿正文、片段内容、图片数据、语音转写文本、令牌或鉴权头；折叠态仅渲染当前已挂载会话的截断首行摘要与附件数量/类型标识。
- 只读摘要文本按既有 React 文本节点渲染，不使用 `dangerouslySetInnerHTML`，避免草稿内容引发脚本注入；既有草稿按 `sessionId` 键隔离与损坏容错口径保持。
- 既有视口同步异常静默降级能力保持，不因新信号派生抛错阻断渲染或导致高度失效。

### 7.4 可观测性与日志规范

- 遵循 `docs/engineering/common-rules.md`「日志与可观测性规范」与 `contracts/observability.md`（前端日志为开发期排障输出、不适用后端字段契约，但调用签名与脱敏要求保持一致）：
  - 业务代码禁止直接调用 `console.*`，仅通过既有 `apps/agent-web/src/lib/logger.ts`（唯一 console 调用点，受 `no-console` 守卫约束）；保持构建期既有白名单不扩展。
  - 仅记录低敏、低频的呈现生命周期事件（如 `logger.debug({ component: 'composer-presentation', to: 'collapsed', reason: 'outside_pointer' }, 'composer presentation changed')`），变量进字段、`msg` 为固定短语，禁止字符串拼接、禁止 variadic 形态、错误对象入 `err` 字段。
  - 禁止记录草稿/片段/语音转写/附件内容、DOM 文本、令牌或 headers；禁止在 resize/scroll/输入/快捷键等高频道逐条输出 info/debug 日志，不新增服务端 span 或 trace 传播字段。
- 性能与交互指标以既有开发期日志/测试断言观测（如展开/收起耗时、折叠态高度、键盘信号状态迁移），不新增生产用户追踪或隐私埋点。

### 7.5 兼容性与降级

- 兼容既有桌面端主流浏览器与移动端 iOS Safari / Android Chrome；`visualViewport` 缺失、旧浏览器或浮空键盘场景按 §3.3 降级，不影响基本折叠/展开与发送/停止。
- 既有 `100vh` 回退由 `index.css` 单一白名单声明承担，业务组件不写静态 `<n>vh`/`h-screen`；`DialogContent`/`SheetContent` 继续消费既有有效视口帧，输入区不干预。
- 不破坏现有会话分屏、移动评审全屏接管、底部导航、通知跳转、共享入口（SessionPage / BotChatPage / WorkgroupPage / SessionSidePanel）布局。

## 8. 项目结构

> 仅描述包/模块级职责边界；文件级改动清单由下游「实现方案」节点负责。

```
apps/agent-web/src/
├── components/session/
│   ├── InputBox 及其呈现子区域        # 折叠/展开双呈现壳、紧凑栏状态与停止、只读草稿摘要条、显式收起
│   ├── 既有输入子组件                  # ModeSwitcher / ModelSwitcher（Dialog 打开态上报）、
│   │                                   # ConfigOptionsPanel（原生选择器锁）、CommandSuggest（点击外部关闭与手势消费）、
│   │                                   # DictationStatusBar 兼容
│   └── SessionView                     # 仅布局配合与共享入口回归；不改只读/禁用/workspaceReadOnly 分支
├── components/ViewportHeightSync        # 既有唯一 visualViewport 消费者：同批扩展只读软键盘信号（不新增监听）
├── lib/viewport-height                  # 既有纯逻辑：resolveViewportOverride + 基线/软键盘信号派生（补单元测试）
├── lib/ 或 hooks/                      # 呈现状态机纯逻辑、交互守卫适配、只读视口信号订阅（按需）
└── stores/                             # 既有 prompt-composer 不改语义（仅消费草稿/片段快照）

docs/
├── product/draft/20261228-collapsible-session-composer.md
└── engineering/proposals/20261228-feat-collapsible-session-composer.md
```

## 9. 验证策略（分层职责，测试矩阵由下游实现方案展开）

> 本节仅界定分层责任与必须覆盖的行为边界；具体用例矩阵、测试落点与执行计划由下游「实现方案」节点负责。

| 层级 | 对应防线 | 本方案必须验证的行为边界 |
|---|---|---|
| L1 静态守卫 | `viewport-standards.test.ts` / `no-console` / `ui-ux-standards` | 保持 `ViewportHeightSync` 唯一 `visualViewport` 消费者（新增代码不出现 `window.visualViewport` 读取/监听）；无新增 `h-screen` 家族或静态 `<n>vh`；`--app-viewport-height` / 应用帧契约未被旁路；新增组件无直接 `console.*`、无 `<12px` 微字号/硬编码色值 |
| L2 纯逻辑单元（Vitest unit） | 呈现状态机、交互守卫、视口信号派生 | 状态机：`MOUNT`/会话切换默认折叠；禁用不可展开；聚焦/回填展开；外部 pointerdown 在焦点仍在输入框时仍能按安全条件收起并释放焦点；弹窗/命令建议优先消费手势不二次收起；`FOCUS_LEFT_COMPOSER`、`SOFT_KEYBOARD_DISMISSED`、`EXPLICIT_COLLAPSE`、`SUBMIT_SETTLED`、`KEY_ESCAPE` 全部守卫（有/无草稿、有/无片段、各活动锁组合）；草稿摘要派生不复制片段内容。信号派生：iOS 覆盖模式 override 生效→open、清除/旋转→dismissed；Chromium `resizes-content` 有效高度基线收缩→open、恢复→dismissed；小幅地址栏变化/桌面/双指缩放/不支持环境不误报；基线与 `transitionSeq` 只在变化时更新；`ViewportHeightSync` 既有单测保持通过 |
| L2 真实浏览器（Vitest Browser Mode / Chromium） | 布局、焦点、真实控件交互、既有有效视口帧注入、共享入口 | 折叠/展开高度与平滑过渡；减少动效降级；展开后焦点保持与立即键入；运行中折叠态停止可点击且不展开；点击内部控件不收起；模式/模型模态弹窗打开/选项/遮罩关闭/取消仅关闭弹窗不连带收起；配置项 `switch`/原生 `<select>` 交互锁（含模拟系统选择器返回）；内联命令建议：外部首次点击仅关闭建议、再次点击按草稿规则收起；文件选择器取消/返回不误收起；显式收起带草稿后只读摘要条显示、点击展开内容/片段完整恢复；语音转写中锁定展开；`360px` 无横向溢出、`44px` 触控热区、安全区；通过根级注入 `--app-viewport-height` / `--app-viewport-offset-top` 模拟软键盘覆盖/偏移与只读信号 `open`/`dismissed`，断言 `.app-viewport-frame` 下会话输入行可见、消息流收缩可滚动、安全条件下自动折叠（不直接依赖/监听 `visualViewport`）；读屏/键盘 Tab 顺序（隐藏工具区不可达）；普通会话页 / Bot 对话页 / 工作组成员会话 / 工作流节点侧边抽屉共享入口默认折叠与展开回归；服务端只读会话不渲染输入区、非只读禁用态折叠不可展开、只读工作区既有行为不变 |
| L3 / L4 | 后端集成 / 全栈 E2E | 本方案无后端/契约变化，不新增 L3/L4 用例；由 L2 真实浏览器覆盖前端交互，下游仅按需确认既有会话黄金路径与共享入口无回归 |
| 真机/人工验证边界 | iOS Safari / Android Chrome | 软键盘弹出覆盖模式产生 `offsetTop` 时输入行仍位于有效视口帧上方、键盘收起触发安全折叠；`resizes-content` 模式键盘弹出/收起信号判定；地址栏伸缩与横竖屏不误折叠；安全区与触控热区 |

## 10. 验收标准

- [ ] 进入任意共享入口会话默认 `collapsed` 紧凑单行输入；不渲染完整配置项/片段区/工具栏；切换会话默认折叠，既有草稿恢复后以只读摘要提示存在；服务端只读会话沿用顶部只读提示条且不渲染输入区（历史草稿不丢失）；非只读禁用态固定折叠并说明原因；只读工作区既有行为不变。
- [ ] 点击/轻触/键盘聚焦可平滑展开完整编辑区（配置项、片段区、语音状态条、模式/模型、语音/图片/斜杠命令、快捷键提示、发送/加入队列/立即纠偏/停止），焦点与草稿不丢；减少动效即时切换。
- [ ] 运行中/发送中折叠态展示状态且「停止」可见可达、直接停止不展开、不重复触发；展开态操作语义与现状一致。
- [ ] 草稿/附件/片段/语音/IME/原生选择器/模式模型模态弹窗/内联命令建议期间不自动误收起；弹窗遮罩/取消/关闭仅关闭弹窗不连带收起；命令建议点击外部先关闭建议且不二次收起；显式收起带草稿显示只读摘要条且重新展开完整恢复；转写/IME/原生选择器期间禁止显式收起；发送成功且无新草稿时自动折叠，失败保持展开回填。
- [ ] 真正外部点击（包括焦点仍在输入框内时点击消息流）无草稿/活动锁时折叠并释放焦点使软键盘收起，有草稿保持展开；键盘 Tab 焦点离开按草稿规则处理；桌面端窗口缩放/分屏比例变化与快捷键行为符合规则、不误折叠。
- [ ] 复用既有动态视口基线：不新增 `visualViewport` 消费者/监听与静态 `vh`/`h-screen`；移动端通过既有 `--app-viewport-height`/`--app-viewport-offset-top`/`.app-viewport-frame` 保证软键盘弹出时输入行可见、消息流收缩可滚动；软键盘收起由唯一消费者派生的只读信号驱动，iOS 覆盖模式与 Chromium `resizes-content` 判定及不可靠场景降级符合 §3.3；横竖屏/地址栏伸缩不误折叠；`360px` 无横向溢出、热区 ≥ `44px`、安全区适配。
- [ ] 共享入口（普通会话页、Bot 对话页、工作组成员会话、工作流节点侧边抽屉）均继承默认折叠并零回归；既有发送、队列、纠偏、停止、草稿、语音、命令、配置、回填/批注注入与移动评审/Workbench 行为零回归。
- [ ] 非功能需求满足：默认首帧无抖动、展开/收起 ≤ 约 `200ms`、不重挂消息流/不新增视口监听或根级重渲染；可访问性/键盘/减少动效/触控热区达标；日志仅走 `lib/logger.ts`、无草稿/转写等敏感正文、无新增 `console`；`contracts/observability.md` 与 `no-console` 守卫通过。
- [ ] 无 `contracts/`、后端、数据库、缓存、权限与领域模型变更；L1 静态守卫与 L2 单元/真实浏览器验证边界全部覆盖并随同分支交付；既有测试基线按默认折叠更新通过。

## 11. 相关文档

- [[../../product/draft/20261228-collapsible-session-composer.md]] — 产品方案（PRD）
- [Issue #922](https://github.com/Deliay/z-agent-gear/issues/922) — 需求来源
- [[20261227-feat-mobile-dynamic-viewport-height.md]] — 既有移动端动态视口高度技术提案（`ViewportHeightSync` / `--app-viewport-height` / `.app-viewport-frame` 契约来源，本次直接复用）
- [[../../engineering/design/20261130-mobile-minimal-core-spec.md]] — 移动端极简核心规范（输入区、触控热区、安全区）
- [[../ui-ux-standards.md]] — UI/UX 设计规范（字号、语义色、交互与反模式）
- [[../frontend-rules.md]] — 前端开发规范（动态可用区高度契约、单一 `visualViewport` 消费者、布局溢出、表单输入、测试分层）
- [[../frontend-testing-architecture.md]] — 前端分级测试架构（L2 真实浏览器职责）
- [[../common-rules.md]] — 通用开发规范（Domain Model Sync、日志可观测性、Test Pitfalls）
- [../../contracts/observability.md](../../contracts/observability.md) — 规范化日志与全链路可观测性契约（前端日志边界对齐）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话与交互领域模型（只读六场景与 Bot 托管会话口径；本次无变更）
