---
description: 会话底部编辑器默认折叠为单行输入框并聚焦展开（Issue #922）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：agent-web 呈现状态机与交互守卫、折叠态紧凑单行/草稿只读摘要/运行状态与停止、展开态完整编辑区与显式收起、模态弹窗/原生选择器/内联命令建议/IME/语音防误收起、复用既有 ViewportHeightSync 派生只读软键盘信号（含 scale 缩放守卫、orientation 不误报 dismissed、稳定 dismissed/transitionSeq 语义）、5 个既有 E2E spec 默认折叠基线同步（含 connecting 禁用态语义演进）、L1/L2 测试矩阵、零后端/契约/数据/领域模型变更、上线单、代码事实核对与计划期裁决、验收 checklist
type: Permanent
---

# 会话底部编辑器默认折叠为单行输入框、聚焦展开完整编辑区 - 实现方案

**功能名称**：会话底部编辑器默认折叠为单行输入框、点击聚焦时再展开（Issue #922）
**关联 PRD**：[[../../product/draft/20261228-collapsible-session-composer.md]]
**关联技术提案**：[[../proposals/20261228-feat-collapsible-session-composer.md]]
**实现计划版本**：v1.0
**创建日期**：2026-12-28
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261228-collapsible-session-composer`
**主 PR**：[Deliay/z-agent-gear#932](https://github.com/Deliay/z-agent-gear/pull/932)（base: `main`；本实现方案与独立 API 集成测试 spec 随本 PR 追加提交）
**领域模型影响**：无影响。本次仅为 `agent-web` 会话输入区的本地运行态呈现与交互策略，不新增/修改领域概念、术语、限界上下文、聚合、实体字段、状态机、持久化字段、领域事件或权限/多租户规则；`docs/knowledges/domain/**` 不更新（理由沿用 PRD §六与提案头部说明）。

> 本计划是 [[../proposals/20261228-feat-collapsible-session-composer.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、内部契约、数据模型以技术方案 §2~§5 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游审核状态**：方案审核通过，问题清单为空；5 项非阻断待确认事项已在本计划 §8.2 D1~D5 逐项固化裁决。**本节点仅新增实现方案与独立 API 集成测试 spec，不修改上游 PRD / 提案 / 领域模型文档**；提案 §11 相对链接修正列为后续实现分支的纯文档任务（见 D5）。

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G6 拆解为可执行任务，全部生产改动限定在 `apps/agent-web` 会话输入区及其既有动态视口基础层：

1. **默认紧凑折叠（G1）**：`InputBox` 呈现状态机初始 `collapsed`；无草稿折叠态保留紧凑单行 `textarea`，不展示配置项/片段区/语音状态条/完整工具栏；有草稿或恢复草稿的折叠态展示单行只读摘要触发条，不裁切多行输入框；所有使用 `SessionView` 的共享入口统一继承。
2. **聚焦平滑展开（G2）**：点击/轻触/键盘聚焦或外部回填/批注注入触发 `expanded`；完整保留配置项、片段区、语音状态条、多行输入、模式/模型、语音/图片/斜杠命令、快捷键提示与发送/加入队列/立即纠偏/停止；焦点、光标、选区与草稿不丢失；过渡约 `160–200ms` 并尊重 `prefers-reduced-motion`。
3. **运行中状态与停止可达（G3）**：`isWorking || sending` 时折叠态展示可感知状态与独立「停止」按钮，直连既有 `onStop`，不触发展开/收起、不重复触发；停止后无草稿维持折叠。
4. **草稿与内部交互保护（G4）**：草稿、片段、语音转写、IME 组合、模态弹窗（Portal + 遮罩）、配置项原生选择器、文件选择器、内联命令建议打开期间不自动收起；显式收起在禁止锁存续期间被拒绝并说明；带草稿显式收起展示只读摘要，重新展开完整恢复。
5. **移动端软键盘与视口复用（G5）**：复用既有 `ViewportHeightSync` 唯一 `visualViewport` 消费者、`--app-viewport-height` / `--app-viewport-offset-top` / `.app-viewport-frame` 契约，不新增监听或 CSS 变量；在既有 rAF 批次内派生并发布只读软键盘信号（iOS `visual-overlay` 与 Chromium `resizes-content` 两种判定及不可靠场景降级）；由信号驱动安全条件下自动折叠，旋转/地址栏伸缩不误报 `dismissed`。
6. **零回归与口径一致（G6）**：发送/入队/纠偏/停止、附件/片段、语音、斜杠命令、配置项、模式/模型、回填/批注注入、草稿持久化、移动评审/Workbench 分屏行为不回归；服务端只读会话不渲染输入区、非只读禁用态固定折叠不可展开、只读工作区既有行为不变；无新增后端/API/数据依赖。

### 1.2 在范围

- **`apps/agent-web` 呈现逻辑与适配层（新增）**：`src/lib/composer-presentation.ts`、`src/lib/viewport-keyboard-signal.ts`、`src/hooks/useComposerPresentation.ts`、`src/hooks/useSoftKeyboardSignal.ts`、`src/components/session/ComposerDraftSummary.tsx`。
- **`apps/agent-web` 既有代码改动**：`src/lib/viewport-height.ts`、`src/components/ViewportHeightSync.tsx`、`src/components/session/InputBox.tsx`、`src/components/session/CommandSuggest.tsx`、`src/components/session/ModeSwitcher.tsx`、`src/components/session/ModelSwitcher.tsx`、`src/components/session/ConfigOptionsPanel.tsx`。
- **`apps/agent-web` 测试**：新增/修改 L1 静态守卫、L2 unit 与 L2 real-browser tests，覆盖状态机、交互守卫、视口信号派生、折叠/展开布局、内部控件、共享入口、只读/禁用与软键盘帧注入。
- **文档**：本实现方案 [[20261228-feat-collapsible-session-composer.md]] 与独立 API 集成测试 spec [[20261228-feat-collapsible-session-composer-api-spec.md]]；后续实现分支顺带修正技术提案 §11 的 `contracts/observability.md` 相对链接（仅路径，无语义变化）。
- **`tests/api` 回归口径**：零新增后端 API 用例文件；按独立 API spec 执行契约/后端零 diff 守卫与既有会话表面 `tests/api` 套件串行回归。

### 1.3 不在范围

- 后端五子项目生产代码（`servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`）、`contracts/**`、GraphQL/OpenAPI/AsyncAPI/事件/错误码、数据库集合/字段/索引/迁移、Redis key、权限/多租户/计费/工作流/会话写语义变更。
- 动态视口基础层重写：不新增 `visualViewport` 监听器或第二个消费者，不新增/改名 CSS 变量，不在输入区/`SessionView` 自算高度、`offsetTop` 或键盘高度，不改 `interactive-widget=resizes-content`、根滚动锁定、`DialogContent`/`SheetContent` 既有有效视口帧原语。
- 持久化「展开/收起」用户偏好、跨会话/跨设备同步、服务端感知折叠状态；既有 `session_input_<sessionId>` / `session_input_parts_<sessionId>` 草稿键结构与恢复语义不变。
- 服务端只读会话改为渲染输入区、只读工作区整体禁用/隐藏输入区、非只读禁用态允许展开无效工具区；不新增绕过权限/禁用入口。
- 发送/入队/立即纠偏/停止/附件/语音/命令/配置项业务语义变更；`SessionView` 顶栏、消息流、预览分栏、移动评审、Workbench、Bot/工作组/工作流页面业务布局调整。
- 管理后台 `admin-web` 任何变更；应用预览、其他输入组件、其他页面输入区改造；新增第三方依赖/状态库/全局事件总线；新增全栈 E2E 用例或扩大 `@smoke`。
- 在「实现方案」节点修改上游 PRD/提案/领域模型文档语义；若实现期发现实质方案问题，按工作流规则打回上游评审。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 基线与 RED<br/>contracts/后端零 diff + graphql:check/build<br/>旧 InputBox/语音断言改为展开前置 + 新状态机/信号测试先红]
    P1[Phase 1 纯逻辑与视口信号<br/>composer-presentation.ts + 摘要派生<br/>viewport-height.ts 信号派生 + viewport-keyboard-signal.ts<br/>ViewportHeightSync 同批发布/旋转不误报]
    P2[Phase 2 交互守卫与子控件适配<br/>useComposerPresentation + useSoftKeyboardSignal<br/>CommandSuggest 宽度/外部关闭 + Mode/Model 打开态上报 + Config 原生选择器锁]
    P3[Phase 3 InputBox 双呈现壳<br/>折叠单行/草稿摘要/运行状态与停止<br/>展开完整区/显式收起/保持挂载/inert/过渡<br/>提交/失败/回填/会话切换/禁用收敛]
    P4[Phase 4 共享入口与真实浏览器验证<br/>SessionPage/BotChatPage/Workgroup/SessionSidePanel 继承<br/>只读/禁用/只读工作区 + 360px/44px/键盘信号注入]
    P5[Phase 5 文档/QA/上线收口<br/>L1 守卫 + L1/L2 全量 + lint/build/graphql:check<br/>5 个既有 E2E spec 默认折叠基线断言同步（含 connecting 禁用态语义演进）<br/>独立 API spec 守卫与既有 tests/api 回归<br/>提案链接修正 + 上线单核对]

    P0 --> P1
    P1 --> P2
    P2 --> P3
    P3 --> P4
    P4 --> P5
```

- **Phase 0 先行**：`contracts/**`、`apps/agent-web/src/graphql/generated/**` 与后端五子项目保持零 diff；执行 `pnpm --dir apps/agent-web run graphql:check`、`build` 与现有 unit/browser 基线。将受「默认折叠」影响的旧断言（`InputBox.test.tsx` 默认找 footer/发送按钮、`InputBox.dictation*` 直接点击麦克风与默认可见发送）改为先展开再交互并先确认 RED，不允许删除断言式假绿。
- **Phase 1 是唯一纯逻辑与信号事实源**：状态机 reducer、草稿摘要派生、软键盘信号派生/store 先以 unit 测试固定不变量；`ViewportHeightSync` 仅在同批 rAF compute 中派生并发布信号，不新增监听、不触发 React state。
- **Phase 2 依赖 Phase 1**：交互守卫/订阅 hook 消费纯逻辑与信号；子控件只增可选生命周期回调/宽度约束，保持既有 props 与行为兼容。`useComposerPresentation` 在纯 reducer 之上只做 DOM 事件与副作用编排，不把守卫条件散落到组件事件处理器。
- **Phase 3 依赖 Phase 2**：`InputBox` 只消费 `mode`、`draftSummary` 与守卫动作，渲染双呈现壳；保持表单/语音/片段/提交快照/草稿持久化逻辑不重写。
- **Phase 4 依赖 Phase 3**：四个共享入口均由 `SessionView` 渲染同一 `InputBox`，无独立分支；真实浏览器测试覆盖继承、只读/禁用/只读工作区与软键盘帧。
- **Phase 5 收口**：`agent-web` lint/build/graphql:check、L1/L2 全量、受默认折叠影响的 5 个既有 E2E spec 基线断言同步（含 `session-mode-switch.spec.ts` connecting 禁用态语义演进，不新增 E2E spec/不扩大 `@smoke`）、独立 API spec 守卫与既有 `tests/api` 串行回归；发布顺序见 §7.1。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动；`零改动` = 明确不改并给理由。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/*.graphql`（含 `agent-session.graphql`、`agent-controller.graphql`、`home.graphql` 等） | **零改动** | 不新增/修改/废弃 query、mutation、subscription、字段、入参、枚举或错误码；既有 `sendSessionMessage`、`enqueueSessionPrompt`、`steerSession`、`cancelGeneration`、`setSessionMode`、`setSessionModel`、`setSessionConfigOption`、`Session.readOnlyReason` 等供 `InputBox` 消费的契约保持原样 | 提案 §3.1 / §3.4；PRD §五/§六；独立 API spec §4 |
| `contracts/observability.md` 及其他 REST/AsyncAPI/WS 契约 | **零改动** | 不新增事件/日志字段/错误码/鉴权入口；`InputBox` 可选低敏 debug 日志仅走既有 `lib/logger.ts` 签名 | 提案 §3.1 / §7.4 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts`、`apps/admin-web/src/graphql/generated/*` | **零改动** | 不新增/修改 operation/fragment；`graphql:check` 作为契约零漂移守卫 | 提案 §3.1；`frontend-testing-architecture.md` §3 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **零改动** | 不改变会话查询/SSE/只读六场景判定、消息发送/待发队列/纠偏/停止、模式/模型/配置项 resolver/service/model/缓存/迁移；折叠/展开纯前端运行态，服务端不感知。既有会话、只读、队列测试作为回归。 | 提案 §1.3 / §3.1 / §4.1 / §6.1 D8；PRD §五 |
| `servers/admin-api` | **零改动** | 不涉及管理员接口、云容器/工作负载/模型/基础镜像等；无集合/字段/迁移/env 变更。 | 提案 §1.3 / §3.1 |
| `servers/controller-api` | **零改动** | 不涉及 Socket.IO 会话/ACP/终端命令与控制器能力；既有发送/取消/配置项协议保持原样。 | 提案 §1.3 / §3.1 / §6.2 |
| `servers/cloud-controller` | **零改动** | 不涉及云容器生命周期、K8s Job、日志采集或部署配置；无镜像/环境变量变更。 | 提案 §1.3 / §3.1 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/Docker 代理、ACP 协议或控制器版本要求。 | 提案 §1.3 / §3.1 |

> 后端回归：执行五子项目既有单测/构建；`tests/api` 不新增用例文件，按独立 API spec 执行零 diff 守卫与既有会话相关套件串行回归；不修改 `contracts/**`、`servers/**`、`packages/**` 生产代码。

### 3.3 frontend

#### 3.3.1 agent-web 呈现状态机、交互守卫与视口信号

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/composer-presentation.ts` | **新增** | 纯逻辑（无 DOM/React 依赖）：定义 `ComposerPresentationMode`、`ComposerDraftSummary`、`ComposerInteractionLocks`、`ComposerPresentationInput` 与事件联合（`MOUNT`、`INPUT_FOCUS_OR_TAP`、`OUTSIDE_POINTER_DOWN`、`FOCUS_LEFT_COMPOSER`、`SOFT_KEYBOARD_DISMISSED`、`EXPLICIT_COLLAPSE`、`SUBMIT_SETTLED`、`REFILL_OR_PART_INJECTED`、`SESSION_CHANGED`、`DISABLED_CHANGED`、`KEY_ESCAPE`）；`createInitialComposerPresentation`/`reduceComposerPresentation` 输出 `{ mode, effect }`（`effect` 仅枚举 `dismissOverlay`/`releaseFocus`/`noop` 等意图，由 hook 执行 DOM 副作用）；`deriveComposerDraftSummary(text, parts)` 生成 `hasText/textPreview(首行截断)/textLength/partCount/hasAttachments`。不变量：① `disabled=true` 固定 `collapsed` 并拒绝展开，`DISABLED_CHANGED(disabled=true)` 从 `expanded` 收敛到 `collapsed` 且保留草稿摘要，`disabled=false` 不自动展开；② `MOUNT/SESSION_CHANGED` 初始 `collapsed`，恢复草稿只展示摘要不自动展开；③ `INPUT_FOCUS_OR_TAP`/`REFILL_OR_PART_INJECTED`（非禁用）转 `expanded`，禁用时仅更新摘要；④ `OUTSIDE_POINTER_DOWN` 在 `registeredOverlayOpenCount>0` 时返回 `dismissOverlay` 并消费手势、状态不变，落点在交互域内不变；真正外部落点且 `!hasDraft && !dictationActive && !isComposing && !nativePickerActive && !pointerInsideComposer && overlay===0` 时转 `collapsed` 并 `releaseFocus`，存在草稿/片段/任一锁保持 `expanded`（不以 `focusWithinComposer` 阻止）；⑤ `FOCUS_LEFT_COMPOSER`/`SOFT_KEYBOARD_DISMISSED` 无草稿且无活动锁转 `collapsed`，有草稿/片段/锁保持 `expanded`；⑥ `EXPLICIT_COLLAPSE` 在语音/IME/原生选择器/弹窗/命令建议打开时拒绝，否则可收起且带草稿保留摘要；⑦ `SUBMIT_SETTLED` 仅 `clearedSubmittedContent && !hasNewDraft && !dictationActive && !nativePickerActive && overlay===0` 收敛 `collapsed`（禁用优先固定折叠），否则保持/转 `expanded`；⑧ `KEY_ESCAPE` 有浮层时消费不收起，否则无草稿/锁才收起，有草稿保持展开。 | 提案 §3.2 不变量 1~11、"§5.1 状态机"；D1~D4；上游待确认 D1~D3 |
| `apps/agent-web/src/lib/viewport-height.ts` | 修改 | 保留既有 `ViewportOverrideInput`/`ViewportOverride`/`resolveViewportOverride`/`isMobileViewportEnvironment`/`applyViewportOverride`/`clearViewportOverride`/阈值与缩放常量不变；新增 `ViewportKeyboardPhase`（`'inactive'|'open'|'dismissed'`）、`ViewportKeyboardSource`（`'visual-overlay'|'resizes-content'|'none'`）、`ViewportKeyboardSnapshot`（`phase/source/transitionSeq`）与纯派生 `deriveSoftKeyboardSignal(prev, input): { snapshot, baselineHeight }`：输入含 `isMobile`、`hasVisualViewport`、`scale`（由 `ViewportHeightSync` 同批透传 `visualViewport.scale`，沿用 `VIEWPORT_SCALE_EPSILON`）、`override`、`effectiveHeight`、`layoutHeight`、`orientationReset`、`thresholdPx`；**缩放守卫优先于 `open → dismissed` 边沿判定**：当 `Math.abs(scale - 1) > VIEWPORT_SCALE_EPSILON` 时复位基线并将相位重置为 `inactive/source:none`（不产生 `dismissed`、不递增 `transitionSeq`），即使前一状态为 `open/visual-overlay` 且 `resolveViewportOverride` 因缩放返回 `null` 也不得误判键盘收起；iOS 覆盖：override 生效时 `open/visual-overlay`，override 清除且前一状态为 open（非缩放复位路径）时产生 `dismissed` 并 `transitionSeq+1`，否则 `inactive/none`；`resizes-content`：维护会话/方向内有效高度最大值基线（`override?.height ?? layoutHeight`），低于基线超过阈值判 `open/resizes-content`，恢复阈值内且前一状态为 open 时产生 `dismissed` 并 `transitionSeq+1`；`orientationReset` 或不可用/桌面/无 `visualViewport` 时复位基线并将相位重置为 `inactive/source:none`，**不产生 `dismissed`、不递增 `transitionSeq`**；`phase='dismissed'` 保持稳定直到下一次真实 `open` 或显式复位（不写回 `inactive`），避免 `useSyncExternalStore` 同帧双翻转漏报；`transitionSeq` 仅在真实 `open→dismissed` 边沿递增，重复同态不变。 | 提案 §3.3；上游待确认 D1/D2 与本轮修订 D2；§8.2 D1/D2 |
| `apps/agent-web/src/lib/viewport-keyboard-signal.ts` | **新增** | 模块级外部 store（无 React Context、不触发根级重渲染）：`getViewportKeyboardSnapshot(): ViewportKeyboardSnapshot`、`subscribeViewportKeyboard(listener): () => void`、`publishViewportKeyboardSnapshot(snapshot)`（仅 `phase/source/transitionSeq` 变化时替换缓存引用并通知，未变化不通知）、`resetViewportKeyboardSignal({ baselineOnly? })` 供同步器复位/测试清理；缓存快照引用稳定满足 `useSyncExternalStore`；不读写 `window.visualViewport`、不写 CSS 变量、无 `console.*`。 | 提案 §3.3 只读契约与发布/清理；D6；上游待确认 D2 |
| `apps/agent-web/src/components/ViewportHeightSync.tsx` | 修改 | 仍是唯一 `visualViewport` 消费者与唯一 CSS 变量写方：在既有 rAF `compute` 中先 `resolveViewportOverride`，继续 `applyViewportOverride`/`clearViewportOverride`，同批调用 `deriveSoftKeyboardSignal` + `publishViewportKeyboardSnapshot`；维护方向/挂载基线 ref；`handleOrientationChange` 立即清除覆盖、复位基线与信号为 `inactive/none`（保留 `transitionSeq`，不产 `dismissed`）再重新建立新方向基线；卸载解绑监听、取消 rAF、清除覆盖并复位信号（不产 `dismissed`）；异常捕获保持静默降级，不 `console.*`、不 setState/不驱动 React 重渲染；不新增事件监听。 | 提案 §3.3、§6.1 D6、§7.4；上游待确认 D1/D2；§8.2 D1/D2/D3 |
| `apps/agent-web/src/hooks/useSoftKeyboardSignal.ts` | **新增** | `useSyncExternalStore` 按需订阅封装：仅在 `active` 且 `isMobileViewportEnvironment()` 时真正 `subscribeViewportKeyboard`，卸载/`active=false` 解绑；`active` 激活或首次挂载时把 `lastSeenSeq` 初始化为当前 `transitionSeq`，避免把陈旧 `dismissed` 重放；仅当观察到 `transitionSeq` 新递增时回调 `onDismissed(snapshot)`；`phase` 因旋转/复位从 `open`→`inactive`（seq 不变）不触发回调；不读取 `visualViewport`。 | 提案 §3.3 发布清理、§5.5；D6；上游待确认 D1/D2 |
| `apps/agent-web/src/hooks/useComposerPresentation.ts` | **新增** | React/DOM 适配边界（不写状态机判断）：连接 reducer 与 `InputBox` 输入（`disabled/hasDraft/draftSummary/locks`）、`useSoftKeyboardSignal`、会话切换 `SESSION_CHANGED`、禁用变化 `DISABLED_CHANGED`、提交 `SUBMIT_SETTLED`、回填/外部片段注入 `REFILL_OR_PART_INJECTED`；收集 `registeredOverlayOpenCount`、`nativePickerActive`、`dictationActive`、`isComposing`、`pointerInsideComposer`、`focusWithinComposer`；DOM 监听仅作用于组件挂载期：document `pointerdown` capture、island `focusout`/内部 `focusin`、`keydown` capture（Esc 浮层优先）、textarea `compositionstart/end`；实现单次手势消费与 `releaseFocus`（`blur`/失焦）、光标恢复辅助；模态弹窗/命令建议/原生选择器/文件选择器按§5.1 顺序处理；日志仅低频 debug 走 `lib/logger.ts`（不记录草稿/片段/语音正文/标签文本），无直接 `console.*`。 | 提案 §3.2、§5.1、§5.4、§7.4；D2/D4；§8.2 D2/D4 |
| `apps/agent-web/src/components/session/ComposerDraftSummary.tsx` | **新增** | 折叠态只读草稿摘要触发条（`data-testid="composer-draft-summary"`）：仅展示 `draftSummary.textPreview` 截断首行、`textLength`（`tabular-nums`）与 `partCount`/附件类型标识，不展示多行输入框裁切、不复制片段内容、不使用 `dangerouslySetInnerHTML`；可键盘聚焦（`role="button"` 或原生 button、Enter/Space 展开）、有可访问名称；`disabled` 时不触发展开并展示原因；移动端触控高度 ≥ `44px`；`truncate`+`min-w-0` 防 360px 溢出；视觉遵循语义 Token，无微字号/硬编码色值。 | 提案 §5.1 第 9 点、§5.2、§5.6、§7.2/§7.3；PRD G4/功能点 4；§8.2 D6 |

#### 3.3.2 agent-web InputBox 双呈现壳与既有子控件集成

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/session/InputBox.tsx` | 修改 | 接入 `useComposerPresentation`，以 `mode` 决定呈现壳但**不卸载**输入核心与状态：① 折叠无草稿：单行紧凑栏（`textarea` 固定单行 `rows=1`、不自动增高/不换行扩张；配置项/片段区/语音条/完整工具栏不进入可访问树与 Tab 顺序，用 `inert`/`aria-hidden` 语义；仍保持挂载与状态）；占位文案沿用既有 `disabled`/`isWorking`/`sending`/空闲中文口径；容器保留安全区 `pb-[max(0.75rem,env(safe-area-inset-bottom))]`；② 折叠有草稿：渲染 `ComposerDraftSummary`（来自持久化草稿或显式收起后的草稿/片段），原 `textarea`/片段区仍挂载但视觉隐藏且 `inert`，点击/键盘激活摘要触发 `INPUT_FOCUS_OR_TAP` 展开并恢复焦点与光标/选区；③ 运行中/发送中折叠态：显示 `role="status"` 状态提示（沿用处理中/运行中中文口径）与独立「停止」按钮（≥44px、防重复/既有禁用语义），按钮 `pointerdown`/click 阻止冒泡，不聚焦/展开输入区，调用既有 `handleStop`；无草稿停止后保持/回到折叠；**运行中/发送中与 `hasDraft` 为正交组合**：运行中显式收起草稿或带持久化草稿进入运行中会话时，折叠栏**同时**呈现 `ComposerDraftSummary`、`role="status"` 状态提示与独立「停止」按钮，点击停止仍阻止冒泡/不触发展开；④ 展开态：完整保留既有 `ConfigOptionsPanel`、`DictationStatusBar`、片段区、多行自适应高度 `textarea`（`maxHeight:10rem` 内部滚动）、模式/模型、语音/图片/斜杠命令、快捷键提示与发送/加入队列/立即纠偏/停止按钮；新增显式「收起」控件（`data-testid="composer-collapse"`，语音/IME/原生选择器/弹窗/建议打开时禁用并给出可读原因）；⑤ 过渡：仅高度/透明度/布局过渡约 `160–200ms`，使用 `motion-safe` 或既有 `prefers-reduced-motion` 降级为即时；不重挂消息流、不主动滚动整页；⑥ 提交：保留提交快照/回填/新草稿不覆盖逻辑，仅成功后 dispatch `SUBMIT_SETTLED`（`clearedSubmittedContent`/`hasNewDraft` 取自当前 `inputRef` 与 `composer.getSnapshot()`），失败/异常不收起并保持既有回填/toast；⑦ 回填/批注注入与本地恢复必须区分来源：**挂载/会话切换的持久化草稿与片段恢复**（`InputBox.tsx:129-139` 的 `composer.appendPart` 恢复路径）标记为 `restoringDraft` 抑制窗口，只更新 `draftSummary`、保持/重置 `collapsed`，**不得派发 `REFILL_OR_PART_INJECTED`**；恢复完成后由外部 `setText` refill 或批注注入/用户粘贴上传等新增片段/文本才 dispatch `REFILL_OR_PART_INJECTED`（禁用时仅更新内容/摘要）；未传 `key={sessionId}` 导致 `sessionId` prop 变化时不在本次改变既有 `input` 文本初始化口径（`InputBox.tsx:70-75` 仅在挂载初始化），呈现层重置 `SESSION_CHANGED` 为 `collapsed` 并按当前挂载状态派生摘要；四个共享入口均以 `key={sessionId}` 重挂载，文本/片段恢复沿用既有按 `sessionId` 键隔离口径，禁止恢复路径误触发展开；⑧ 文件选择器：点击添加图片设置 `nativePickerActive` 锁，覆盖 `file input` 打开/取消/返回，`change` 或窗口重新聚焦返回后释放，不误收起；⑨ `CommandSuggest` 打开计入 overlay，外部 pointerdown 先关闭建议并消费该手势，Esc 先关闭建议；`config`/`mode`/`model`/`dictation`/`IME` 锁与子控件回调接入；⑩ 保持既有 `data-testid`（`input-box`、`input-island`、`input-island-footer`、`input-send`、`input-enqueue`、`input-steer`、`input-stop`、`dictation-start`、`prompt-image-add`、`prompt-image-input`、`prompt-slash-trigger`、`prompt-parts`、`prompt-part`、`config-*` 等）与表单语义；新增 `data-testid="composer-collapsed"`/`composer-expanded`/`composer-status`/`composer-draft-summary`/`composer-collapse`。 | 提案 §5.1~§5.6、§7.2/§7.4；PRD G1~G6/功能点 1~6；§8.2 D3/D4/D6/D7 |
| `apps/agent-web/src/components/session/CommandSuggest.tsx` | 修改 | 根容器保留 `w-80` 宽度上限并补 `max-w-full`（父级相对定位容器内不超宽，满足 `360px` 无横向溢出）；增加稳定 `data-testid="command-suggest"` 便于交互域识别；保持内部列表滚动、选中高亮、外部 `onClose`/选中回调与 Esc 既有行为；外部点击关闭与手势消费由 `useComposerPresentation`/`InputBox` 统一编排，组件不自行二次收起编辑器。 | 提案 §5.1 第 4 点；上游待确认 D4；§8.2 D4 |
| `apps/agent-web/src/components/session/ModeSwitcher.tsx`、`ModelSwitcher.tsx` | 修改 | 新增可选 `onDialogOpenChange?: (open: boolean) => void`：`dialogOpen`/`open` 变化时上报（真实打开时 +1、关闭/卸载清理 -1）；既有按钮禁用/文案/授权/切换逻辑、`ModeSelectDialog`/`ModelSelectDialog` 调用与 DOM 结构保持不变；不传回调时行为完全兼容。 | 提案 §5.1 第 2 点、§5.1 第 10 点；D4；§8.2 D4 |
| `apps/agent-web/src/components/session/ConfigOptionsPanel.tsx` | 修改 | 新增可选 `onPickerActiveChange?: (active: boolean) => void`：原生 `<select>` 的 `pointerdown`/`focus` 进入时上报活动，`change`/`blur` 或窗口重新聚焦返回后释放（覆盖取消/返回）；`role="switch"` 与内联控件点击仍属编辑器交互域；既有配置分组/保存中/错误提示/禁用/能力门控逻辑不改；不传回调时兼容既有独立测试。 | 提案 §5.1 第 3 点；D4；§8.2 D4 |
| `apps/agent-web/src/components/session/ModeSelectDialog.tsx`、`ModelSelectDialog.tsx`、`DictationStatusBar.tsx`、`src/hooks/useDictation.ts`、`src/stores/prompt-composer.ts` | **零改动（回归验证）** | 模态弹窗已走 `Dialog`/`app-overlay-frame`；配置项和语音状态组件不改变业务状态；`useDictation` 已暴露 `idle/requesting/recording` 供锁派生，语音写回/取消/会话切换/禁用停止逻辑不变；`prompt-composer` 已按 `sessionId` 隔离并提供 `refill/parts/clearRefill`，不作为折叠偏好存储。 | 提案 §2.3、§5.1、§4.2；PRD 功能点 4/5 |
| `apps/agent-web/src/components/session/SessionView.tsx` | **零改动（回归验证）** | 既有 `h-full min-h-0 min-w-0 flex-col`、`MessageList` `flex-1 min-h-0` 内部滚动、`{!readOnly && <InputBox/>}`、`disabled={status !== 'idling' && status !== 'running'}`、`workspaceReadOnly` 不传给 `InputBox` 的只读/禁用/只读工作区分支已与提案一致；不新增高度/偏移/键盘监听；折叠态扩展消息可视区由 flex 自然承接。 | 提案 §2.3、§5.5、§5.6；F9~F12；§8.2 D9 |
| `apps/agent-web/src/components/session/__tests__/...`（共享入口） | **零改动（回归验证）** | `SessionPage`、`BotChatPage`、`WorkgroupPage`、`SessionSidePanel` 均复用 `SessionView`，默认折叠与展开行为统一继承；不在入口页重复实现状态机/高度/监听。 | 提案 §2.1/§5.6；PRD 功能点 1/6；§8.2 D9 |

#### 3.3.3 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/**` | **零改动** | 本需求仅 `agent-web` 会话输入区呈现与交互；`admin-web` 无会话编辑器、不共享 `InputBox`，不改布局/视口基础层/测试。 | 提案 §1.3；PRD §五 |

#### 3.3.4 文档同步（后续实现分支）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `docs/engineering/proposals/20261228-feat-collapsible-session-composer.md` | 修改（实现分支顺带） | 仅修正 §11 相关文档相对路径：`[contracts/observability.md](../../contracts/observability.md)` → `[contracts/observability.md](../../../contracts/observability.md)`；不改方案语义/契约/章节。 | 上游待确认 D5；§8.2 D5 |
| `docs/engineering/plan/20261228-feat-collapsible-session-composer.md`、`docs/engineering/plan/20261228-feat-collapsible-session-composer-api-spec.md` | 新增/修订（本节点） | 本实现方案与独立 API 集成测试 spec；不维护历史文档手工索引；领域模型无影响说明随文档交付；返工修订纳入 5 个既有 E2E 基线同步任务、合法 PRD/提案/计划/ E2E 允许 diff 清单与 `deriveSoftKeyboardSignal` 的 `scale` 守卫。 | 节点要求；`docs/engineering/plan/AGENTS.md`；`common-rules.md`；本轮返工阻断 1~3 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无后端服务、镜像、端口、Secrets、K8s 或 Aspire 参数变更；仅发布 `agent-web` 静态产物 | 提案 §1.3 / §3.1 / §6.2；PRD §五 |
| 环境变量 / 测试开关 / 依赖 | **零改动** | 不新增 `VITE_*`、服务端 env、Secret、端口、频道或测试开关；不新增第三方包/polyfill/状态库；既有 `tests/api` 回归复用既有 env | 提案 §5.2、§6.2；§8.2 D10 |
| 构建产物与缓存 | 按既有流程 | `pnpm --dir apps/agent-web run build` 生成新静态产物；沿用既有静态资源缓存/版本刷新策略；回滚见 §7.2；不新增 Service Worker/PWA 逻辑 | 提案 §5.2 / §7.1；§8.2 D10 |
| 可观测性 | **零改动（实现口径约束）** | 不新增服务端日志字段/指标/trace、前端遥测或 `console.*`；仅允许通过 `apps/agent-web/src/lib/logger.ts` 低频低敏 debug（无草稿/片段/语音/附件正文、无 DOM 文本、无 headers/token）；不新增高频 resize/scroll/输入日志；不新增生产埋点 | 提案 §7.4；`common-rules.md` 日志与可观测性；`contracts/observability.md` |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：纯逻辑/组件逻辑为 L2 unit，真实布局/交互/焦点/溢出为 L2 browser，后端零改动走 L3 守卫与既有回归，L4 不新增用例但需同步 5 个既有 E2E spec 的默认折叠基线断言。完整矩阵见 §5。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/lib/__tests__/composer-presentation.test.ts` | **新增** | L2 unit（T-CSC-PSM1~14）：状态机表驱动覆盖 `MOUNT`/`SESSION_CHANGED` 默认折叠与恢复草稿摘要、禁用不可展开、`DISABLED_CHANGED(true)` 从 expanded 收敛及保留摘要、聚焦/回填展开、`OUTSIDE_POINTER_DOWN` 在 `focusWithinComposer=true` 时仍按安全条件收起并 `releaseFocus`、浮层/命令建议优先 `dismissOverlay` 消费手势不二次收起、`FOCUS_LEFT_COMPOSER`/`SOFT_KEYBOARD_DISMISSED`/`EXPLICIT_COLLAPSE`/`SUBMIT_SETTLED`/`KEY_ESCAPE` 有/无草稿与各锁组合、`REFILL_OR_PART_INJECTED` 禁用分支、草稿摘要仅首行/计数不复制片段内容 | 提案 §3.2、§5.1、§9 L2；PRD 功能点 4/5 |
| `apps/agent-web/src/lib/__tests__/viewport-height.test.ts` | 修改 | L2 unit（T-CSC-VHS1~10）：保留既有 `resolveViewportOverride`/apply/clear/isMobile 用例；新增 `deriveSoftKeyboardSignal`：iOS override 生效→`open/visual-overlay`、清除→`dismissed` 且 `transitionSeq+1`；Chromium `resizes-content` 基线收缩→`open`、恢复→`dismissed`；小幅地址栏变化不误报；桌面/不支持 vv/无有效高度不误报；`dismissed` 保持稳定直到新 `open` 或复位；`transitionSeq` 仅真实收起递增；`orientationReset` 复位 `inactive/none` 且**不产生 dismissed、不递增 transitionSeq**；**反向用例：`prev.phase='open'`（visual-overlay/resizes-content）下双指缩放 `Math.abs(scale-1) > VIEWPORT_SCALE_EPSILON` 时复位 `inactive/none`、不产 `dismissed`、不递增 `transitionSeq`**；阈值可注入/非法输入防御 | 提案 §3.3、§9 L2；上游待确认 D1/D2；§8.2 D1/D2 |
| `apps/agent-web/src/components/__tests__/ViewportHeightSync.test.tsx` | 修改 | L2 unit（T-CSC-VHS11~17）：保留既有监听/解绑/rAF 合并/offsetTop/桌面缩放/旋屏/无 vv/异常静默用例；新增断言同批 compute 写 CSS 与发布信号；仅变化时通知订阅者且快照引用稳定；`orientationchange` 复位覆盖+基线+信号为 inactive，反向断言未产生 dismissed 边沿/seq 未递增；卸载复位信号且不产 dismissed；不新增第二组监听、不触发 React 重渲染、不调用 console | 提案 §3.3、§6.1、§9 L2；上游待确认 D1/D2 |
| `apps/agent-web/src/hooks/__tests__/useComposerPresentation.test.tsx`、`apps/agent-web/src/hooks/__tests__/useSoftKeyboardSignal.test.tsx` | **新增** | L2 unit（T-CSC-HOOK1~8）：按需订阅仅在 active+mobile 生效、折叠/卸载解绑；激活时初始化 lastSeenSeq 不重放陈旧 dismissed；旋转复位不触发回调；`pointerdown` capture 单次手势消费（浮层关闭/下一手势收起、草稿不收起）；focusout 微任务稳定判定与内部按钮之间焦点迁移不收起；IME/语音/原生选择器锁；提交成功/失败与回填事件映射基于 reducer 不重复规则 | 提案 §3.2/§5.1/§5.4；D2/D4；上游待确认 D2 |
| `apps/agent-web/src/components/session/InputBox.test.tsx` | 修改 | 更新旧断言：默认折叠不显示 footer/发送按钮/配置项/片段区；需交互按钮时先聚焦/点击输入框展开；**`disabled=true` 用例（`T-SESS-IN4`、`should not call onSend when disabled`）不可按「先展开」改写**：改为断言禁用态固定折叠（`composer-collapsed` 保持）、点击/聚焦 textarea 不展开、完整底栏 `inert`/`aria-hidden` 不可访问/不可交互、占位说明不可发送原因、`onSend` 不被调用；保留 T-SESS-IN1~6、T-PQW2/3、T-CKW3、P1/P3 返工语义（展开后发送/入队/纠偏/停止/失败回填/新草稿不覆盖/外部回填）；新增默认折叠、摘要、运行中/发送中与草稿摘要正交组合、显式收起与恢复、提交收敛、会话切换/禁用收敛断言 | 提案 §5.1~§5.4、§9 L2；F11/F13；§8.2 D3/D6 |
| `apps/agent-web/src/components/session/__tests__/InputBox.dictation.test.tsx`、`InputBox.dictation.browser.test.tsx` | 修改 | 先展开再点击麦克风/发送；保留 T-DICT11~18 全部语音语义；**`disabled 时麦克风入口禁用`（第 174 行附近）同样改为断言禁用态固定折叠、点击/聚焦不展开、底栏/麦克风（若在隐藏工具区）不可访问且不启动录音，不得按「先展开」改写**；新增 dictation 期间自动收起被拒、显式收起禁用并可读原因、状态条保持可见、转写完写回后仍展开、语音取消/停止后可显式收起；browser 断言 360px 无横向溢出、字号 ≥12px | 提案 §5.1 第 6 点、§7.2、§9 L2；F11/F13；§8.2 D6 |
| `apps/agent-web/src/__tests__/viewport-standards.test.ts`、`apps/agent-web/src/__tests__/ui-ux-standards.test.ts` | 修改（守卫扩展） | L1 守卫（T-CSC-L1-1~6）：`ViewportHeightSync` 保持唯一 `window.visualViewport` 消费者（扫描 `apps/agent-web/src` 除既有同步器外新增/修改业务代码不得直接读写/监听 `visualViewport`）；不新增 `h-screen`/静态 `<n>vh`/第二套 CSS 变量写入；新文件无直接 `console.*`（仅 `lib/logger.ts` 唯一出口）；无 `<12px` 微字号、无硬编码色值、无原生 Emoji/嵌套卡片；`CommandSuggest` 含 `max-w-full`；`InputBox` 非展开工具区使用 `inert`/可访问性隔离且无 `dangerouslySetInnerHTML` | 提案 §8 L1、§9 L1、§7.2/§7.3/§7.4；`frontend-rules.md`；`ui-ux-standards.md` |
| `apps/agent-web/src/components/session/__tests__/InputBox.presentation.browser.test.tsx` | **新增** | L2 browser：390×844/360px 折叠态高度显著小于展开态、消息区域获得空间、无横向溢出；聚焦/点击/键盘展开后焦点仍在 textarea 可立即键入不丢首字符；`prefers-reduced-motion` 下降级即时；折叠运行中/发送中状态可见、停止可点击不展开且防重复；显式收起带草稿显示摘要条、展开完整恢复文本/片段/光标；折叠态隐藏工具区不进入 Tab 顺序/可访问树；44px 触控热区/安全区 | 提案 §5.2/§5.3/§7.2/§9 L2；PRD G1~G4 |
| `apps/agent-web/src/components/session/__tests__/InputBox.interactions.browser.test.tsx` | **新增** | L2 browser：模式/模型 Dialog 打开/选项/取消/确认/遮罩点击仅关闭弹窗不连带收起（无草稿也不在同手势收起）；配置项 switch 与原生 select（模拟选择器返回不误收起）；内联命令建议浮层外部首次 pointerdown 仅关闭建议且不丢 `/` 文本、第二次独立外部点击按草稿规则收起、Esc 先关建议；文件选择器取消/返回不误收起；IME 组合输入期间不收起；语音锁；草稿/附件存在时外部点击不收起 | 提案 §5.1 各守卫点、§9 L2；PRD 功能点 4/5；上游待确认 D4 |
| `apps/agent-web/src/components/session/__tests__/SessionView.composerShared.browser.test.tsx` | **新增** | L2 browser：通过 `SessionPage`/`BotChatPage`/`WorkgroupPage`/`SessionSidePanel`（或对应路由/共享外壳夹具）验证四处入口均默认折叠与聚焦展开；服务端只读 `readOnlyReason` 各场景不渲染底部输入区且顶部只读提示保持；非只读禁用态折叠展示原因不可展开；`workspaceReadOnly` 不隐藏/禁用输入区；通过根级注入 `--app-viewport-height`/`--app-viewport-offset-top` 模拟键盘覆盖/offsetTop+只读信号 `open`/`dismissed`：输入行落于有效视口帧、消息流收缩可滚动、安全条件自动折叠、有草稿保持展开；`360px` 无溢出、热区 ≥44px、安全区；桌面点击外部/键盘 Tab/内部控件不误收起 | 提案 §5.5/§5.6/§9 L2；PRD 功能点 1/6；§8.2 D1/D9 |
| 既有 `SessionView.*`、`MessageList.*`、`QueuedPromptBar.*`、`ModeSwitcher.test.tsx`、`ModelSwitcher.test.tsx`、`ConfigOptionsPanel` 双测试文件、`ui-ux-standards.test.ts` 等 | 修改/回归验证 | 保留原有行为断言；若因默认折叠/子控件新增可选回调/`CommandSuggest` 宽度受影响，仅更新为展开前置或兼容断言，不删除有效断言；ModeSwitcher/ModelSwitcher 增补 `onDialogOpenChange` 回调生命周期单测；**`ConfigOptionsPanel` 的 `onPickerActiveChange` 增量单测明确落在 `apps/agent-web/src/components/session/__tests__/ConfigOptionsPanel.test.tsx`**（已有 `selectOption`/`renderPanel` helper），同时保留 `src/components/session/ConfigOptionsPanel.test.tsx` 的 T-CFG8~9 布尔断言不迁移不删除；**未 mock `InputBox` 的 3 个 SessionView 测试兼容性核对**：`SessionView.revert.test.tsx` T-CKW7 现有 `fireEvent.change` 后直接点 `input-send` 未聚焦展开，需先 `fireEvent.focus`/click 展开输入框（或断言默认折叠后展开）再发送，保留回填/片段断言；`SessionView.queue.browser.test.tsx` 的 `textarea.fill` + `.focus` 自动触发聚焦展开，验证 T-PQWB3 焦点/草稿保持并补默认折叠前置断言；`SessionView.review.browser.test.tsx` 仅断言 textbox 可见，验证默认折叠单行 textarea 仍可见且评审引导条不遮挡输入；`ui-ux-standards.test.ts` 微字号/硬编码色/嵌套卡片守卫全绿 | 提案 §8 L2、§9 L2；`frontend-testing-architecture.md` §7；本轮返工待确认事项 2/5 |
| `tests/e2e/src/session.spec.ts` | 修改（既有基线同步） | `should show session detail page structure`（约第 248 行）：进入会话先断言默认折叠紧凑单行（`textarea` 可见、发送按钮不进入可访问/可见区域），再聚焦/点击 textarea 展开后断言 `page.getByRole('button', { name: /发送/ }).toBeVisible()`；`should disable input when session is not running` 保持禁用 textarea/占位断言并补充禁用态不展开；不新增用例/不改数据流 | 本轮返工阻断 1；`common-rules.md` Test Pitfalls；§8.1 F16/§8.2 D13 |
| `tests/e2e/src/session-mode-switch.spec.ts` | 修改（既有基线同步 + 语义演进） | 模型/模式可用场景（约第 35、111、173、259 行）：先聚焦/点击输入框展开，再断言 `GPT-4`/`button[title="切换模式"]` 可见可点击/打开弹窗/切换成功；**`should show mode switcher disabled while session is connecting`（约第 40–60 行）与 PRD 功能点 1/提案 §3.2 不变量 1/D3 的 `disabled=true` 固定折叠语义冲突，不得用「先展开」硬套也不得静默删除/跳过**：按语义演进改写为断言 connecting 禁用态保持折叠（`textarea` 禁用、占位「会话未激活，暂不可发送」、`composer-collapsed` 为折叠态、点击/聚焦不展开）、隐藏底栏/模式按钮不可见/不可交互（原 `button[title="暂无可用模式"]` 不再可见或不可访问），保留测试名/意图并加注释说明默认折叠语义演进；恢复 idling 后按上一场景展开断言模式按钮启用 | 本轮返工阻断 1；提案 §5.6、D3；`common-rules.md` Test Pitfalls |
| `tests/e2e/src/acp-baseline-fix.spec.ts` | 修改（既有基线同步） | `E2E-ACPB1`（约第 141–142 行）：打开会话后先聚焦/点击输入框展开完整编辑区，再断言/操作 `page.getByRole('switch').first()` 配置项与失败/成功快照提示；保留全部配置项错误与值修正断言 | 本轮返工阻断 1；§8.1 F16/§8.2 D13 |
| `tests/e2e/src/session-acp-server.spec.ts` | 修改（既有基线同步） | 配置项/模型切换场景（约第 486–498 行）：先聚焦/点击输入框展开，再断言并点击 `getByRole('switch', { name: 'Autosave' })` 与模型按钮 `Default`，继续完成开关与 `acp:set-model` 断言；操作内部控件期间保持展开不误收起 | 本轮返工阻断 1；§8.1 F16/§8.2 D13 |
| `tests/e2e/src/session-preview.spec.ts` | 修改（既有基线同步） | `E2E-IB1`（约第 216–223 行）：先聚焦/点击输入框展开（并保留已输入草稿的草稿保护语义），点击 `split-mode-horizontal` 后断言 `prompt-image-add` 可见与空内容发送按钮禁用；保留预览分屏与片段语义 | 本轮返工阻断 1；§8.1 F16/§8.2 D13 |
| `docs/engineering/plan/20261228-feat-collapsible-session-composer-api-spec.md` | **新增（本节点）** | 独立 API 集成测试 spec（零后端/契约变更下的契约零 diff 守卫 + 既有会话表面 `tests/api` 串行回归 + 构建/前端门禁），不新增 `tests/api` 文件；允许 diff 清单纳入合法 PRD/提案/计划与 5 个既有 E2E 基线同步，保持契约/生成物/后端/部署/领域模型零 diff 负向守卫 | 节点要求；提案 §3.1/§9 L3；§8.2 D10/D13；本轮返工阻断 1/2 |
| L4 全栈 E2E | **不新增用例，但同步 5 个既有 spec 基线** | 纯前端布局/交互/溢出仍由 L2 unit+browser 覆盖，不新增 E2E spec、不扩大 `@smoke`；但默认折叠会破坏上述 5 个既有 spec 中未展开即断言/点击底栏控件的步骤，必须按 §3.5 逐文件同步（其中 `session-mode-switch.spec.ts` connecting 用例按禁用态语义演进改写）；不得删除/跳过用例，不得在其它未受影响 spec 做无关改动 | 提案 §9 L3/L4；`frontend-testing-architecture.md` §6；`common-rules.md` Test Pitfalls；本轮返工阻断 1 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 草稿摘要与纯状态机 | `composer-presentation.test.ts` 先写默认折叠、禁用收敛、聚焦/回填展开、外部 pointerdown 安全条件与释放焦点、浮层手势消费、显式收起/提交/键盘/焦点/软键盘不变量、摘要首行/计数 | 新增 `lib/composer-presentation.ts`：类型 + 纯 reducer + `deriveComposerDraftSummary`；实现只用最少分支满足逐条测试 | reducer 返回纯 `mode` + 意图 effect，不含 DOM/React；表驱动扩展锁组合，避免条件散落组件 |
| S2 视口信号派生与同步器 | 先扩展 `lib/viewport-height.test.ts` 与 `ViewportHeightSync.test.tsx`：iOS 覆盖 open/dismissed、Chromium 基线 open/dismissed、稳定 dismissed/seq、旋转复位 inactive 且无 dismissed/seq 不增、卸载复位、同批写 CSS+发布、仅变化通知 | 扩展 `lib/viewport-height.ts` 纯派生、新增 `lib/viewport-keyboard-signal.ts` store、改造 `ViewportHeightSync.tsx` 同批 compute/复位 | 提取派生纯函数与外部 store，`ViewportHeightSync` 只做监听/rAF/读写边界；fakes 驱动 rAF/visualViewport，无墙钟等待 |
| S3 交互守卫 hook 与订阅 | `useSoftKeyboardSignal.test.tsx`、`useComposerPresentation.test.tsx` 先写按需订阅/初始 seq 不重放/单手势消费/焦点微任务稳定/IME/原生选择器/文件选择/语音锁/提交与回填事件 | 新增两个 hook 适配器；DOM 监听只在挂载期，pointer capture 与 suppression token 保证同手势单层；执行 `releaseFocus` | 不把守卫条件复制进 `InputBox`；微任务/事件稳定判定不用固定 setTimeout；日志走 `logger` debug |
| S4 子控件生命周期与宽度 | 先改/增 `ModeSwitcher`/`ModelSwitcher`/`ConfigOptionsPanel`/`CommandSuggest` 相关断言：打开态回调计数、原生 select 活动/返回释放、`max-w-full`；先改 `InputBox.test.tsx` 旧「默认可见 footer」断言为默认折叠 RED | 增可选回调、`CommandSuggest` `max-w-full`/testid；暂不重构 InputBox 核心业务 | 回调缺省完全兼容既有独立行为；原生选择器返回后先释放锁再按焦点/草稿，不连带收起 |
| S5 InputBox 双呈现壳 | `InputBox.test.tsx`/`InputBox.dictation.test.tsx` 先写默认折叠、草稿摘要、禁用不可展开、运行中折叠停止、提交成功/失败、显式收起恢复、语音锁；browser 先写折叠/展开布局/焦点/减少动效 | 改造 `InputBox.tsx` 接入 hook 与 `ComposerDraftSummary.tsx`，保持挂载/`inert`、状态与停止、显式收起、提交/回填/会话切换、文件选择锁、保留既有 testid | 仅改呈现与呈现事件，不重写提交快照/回填/持久化/语音/片段；过渡用 CSS/Tailwind `motion-safe`，不复用消息流重挂 |
| S6 真实浏览器交互与共享入口 | 先写 `InputBox.presentation.browser`、`InputBox.interactions.browser`、`SessionView.composerShared.browser`：390/360px、弹窗/遮罩/命令建议/原生选择/文件/IME/语音、共享入口、只读/禁用/只读工作区、注入视口帧与信号 | 修复真实 Chromium 布局/焦点/溢出/手势顺序问题；只在必要时调整 CSS/ARIA/事件顺序 | 真实浏览器验证不用 jsdom 伪造；注入 CSS 变量与信号 store 在 afterEach 清理；不新增 E2E |
| S7 QA/API/上线 | 独立 API spec 的零 diff/回归/门禁在现有基线预期 GREEN；若 RED 先排查环境/夹具与越界改动；5 个既有 E2E spec 先按默认折叠基线同步 RED（含 connecting 禁用态语义演进断言） | 运行全量 L1/L2、lint/build/graphql:check、既有后端单测/构建与指定 `tests/api` 串行回归；必要时在独立服务环境按 `tests/e2e` 脚本回归 5 个既有 spec；核对上线单 | 不放宽守卫/断言、不跳过失败用例；真机 iOS/Android 键盘与安全区按 §5 人工边界验收；不新增 E2E 用例/@smoke |

### 4.2 DDD 与领域模型同步落点

- **领域模型无影响**：本次仅前端会话输入区本地运行态呈现，不新增/修改领域概念、术语、上下文边界、聚合、实体字段、状态机、领域事件、持久化字段或权限/多租户规则；不修改 `docs/knowledges/domain/**`（`00-领域模型库-索引.md`、`02-上下文地图.md`、`50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md` 等均保持现状）。
- **Domain Model Sync 记录**：PRD §六、技术提案头部、本计划与独立 API spec 均声明无影响并给出理由；若实现期发现代码事实与领域模型文档不一致（如只读六场景、托管 Bot 会话口径），以代码为准回写并在 PR 说明，不借此扩展业务语义。
- **DDD 模块边界落点**：
  - 纯逻辑深模块 `composer-presentation` 集中呈现状态与草稿摘要，接口只接收 `ComposerPresentationInput` 与事件、输出 `mode/effect`，隐藏全部守卫组合；`InputBox` 只作为呈现壳，不重复实现规则。
  - `viewport-height` 纯派生 + `viewport-keyboard-signal` 只读外部 store 构成视口信号的唯一出口；`ViewportHeightSync` 继续作为唯一 `visualViewport` 消费者与 CSS 变量写方，输入区只按需订阅，不形成第二套高度/键盘领域来源。
  - `useComposerPresentation` 是 DOM/Portal/原生选择器/IME 与纯状态机之间的适配防腐层；Modal Dialog、ConfigOptionsPanel、CommandSuggest、useDictation 各自保有本地职责，不把弹窗/选择器实现细节泄漏进状态机。
  - 业务领域仍通过既有 `SessionView` props 回调与 GraphQL 完成发送/队列/纠偏/停止/配置项，无新增跨上下文依赖或服务端状态；共享入口消费同一 `SessionView`/`InputBox`，无重复实现。

## 5. 测试矩阵

| 层级 | 范围与测试文件/用例 | 断言要点 | 命令与准入 |
|---|---|---|---|
| **L1 静态契约/守卫** | `apps/agent-web` `graphql:check`；`src/__tests__/viewport-standards.test.ts`（T-CSC-L1-1~6 扩展）、`src/__tests__/ui-ux-standards.test.ts`（回归 + 新组件守卫） | GraphQL 契约/生成物零 diff；仅 `ViewportHeightSync.tsx` 可引用 `window.visualViewport`（新增/修改业务文件不得读取/监听 `visualViewport`）；不新增 `h-screen`/静态 `<n>vh`/第二套高度变量；业务代码无直接 `console.*`（仅 `lib/logger.ts` 白名单）；新组件无 `<12px` 微字号/硬编码色/裸语义文字色/原生 Emoji/嵌套卡片；`CommandSuggest` 含 `max-w-full`；`InputBox` 保留 `inert`/可访问性隔离且无 `dangerouslySetInnerHTML` | `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run build`；L1 守卫随 `test:unit` 执行；零后端/契约 diff 另见 API spec |
| **L2 单元（jsdom）** | `lib/__tests__/composer-presentation.test.ts`（T-CSC-PSM1~14）、`lib/__tests__/viewport-height.test.ts`（T-CSC-VHS1~10）、`components/__tests__/ViewportHeightSync.test.tsx`（T-CSC-VHS11~17）、`hooks/__tests__/useComposerPresentation.test.tsx`/`useSoftKeyboardSignal.test.tsx`（T-CSC-HOOK1~8）、修改后的 `InputBox.test.tsx`/`InputBox.dictation.test.tsx`/`ModeSwitcher.test.tsx`/`ModelSwitcher.test.tsx`/`ConfigOptionsPanel` 双测试文件/`SessionView.revert.test.tsx` 与既有 SessionView/MessageList/QueuedPromptBar 测试 | 状态机全事件/草稿与锁组合/禁用从 expanded 收敛并保留摘要/浮层优先消费手势/真正外部点击不受 `focusWithinComposer` 阻止/摘要不复制片段；信号派生含 iOS override 与 Chromium 基线、稳定 `dismissed` 与单调 `transitionSeq`、**旋转/卸载复位 inactive 且不产 dismissed/seq 不增**、**open 态双指缩放不产 dismissed/seq 不增**；同步器同批写 CSS+发布、仅变化通知、快照引用稳定、不重渲染/不 console；hook 按需订阅与首帧不重放旧 seq；InputBox 旧业务语义在展开后零回归，默认折叠/禁用不可展开/语音锁/提交失败保持展开/回填展开/恢复片段不自动展开；`ConfigOptionsPanel` `onPickerActiveChange` 落点在 `__tests__/ConfigOptionsPanel.test.tsx`；`SessionView.revert` 展开前置后回填断言零回归 | `pnpm --dir apps/agent-web run test:unit`；`pnpm --dir apps/agent-web run lint`；测试使用受控 fake rAF/visualViewport/Recognition，不以墙钟 sleep 同步 |
| **L2 真实浏览器（Vitest Browser Mode/Chromium）** | `components/session/__tests__/InputBox.presentation.browser.test.tsx`（T-CSC-B1~8）、`InputBox.interactions.browser.test.tsx`（T-CSC-B9~16）、`SessionView.composerShared.browser.test.tsx`（T-CSC-B17~24）、修改后的 `InputBox.dictation.browser.test.tsx` 及既有会话/共享入口 browser 回归 | 390×844 与 360px：折叠态明显矮于展开态、消息可视区增大、`expectNoHorizontalOverflow` 通过；展开焦点保持/立即键入不丢首字符/光标与选区；`prefers-reduced-motion` 即时；运行中/发送中状态与停止（不展开、防重复）；草稿显式收起摘要与恢复；模式/模型 Dialog（Portal+遮罩）打开/选项/取消/确认/遮罩关闭不连带收起；配置项 switch/原生 `<select>` 锁与模拟返回；内联命令建议首次外部关闭仅关建议、第二次按草稿规则；文件选择器取消/返回；IME 与语音锁；隐藏工具区 Tab/可访问树不可达；44px 热区与安全区；注入 `--app-viewport-height`/`--app-viewport-offset-top` + 信号 `open`/`dismissed`/旋转复位：输入行落于 `.app-viewport-frame`、消息流收缩可滚动、安全自动折叠/有草稿保持；四处共享入口继承；服务端只读不渲染输入区/非只读禁用态固定折叠/只读工作区不隐藏禁用 | `pnpm --dir apps/agent-web run test:browser`（或 `test` 全量）；Mock 对齐 L1 生成类型；不使用 `waitForTimeout`，用 `expect.element`/`expect.poll`/RAF；注入变量与信号 store 在 `afterEach` 清理；动画期间尺寸用布局尺寸（`clientWidth`/`getBoundingClientRect` 稳定后） |
| **L3 后端 API 集成** | **不新增 `tests/api` 文件**；按 [[20261228-feat-collapsible-session-composer-api-spec.md]] 执行 API-CSC-G1~G4：契约/后端/部署零 diff 守卫、会话表面契约守卫、既有会话相关 `tests/api` 套件串行回归、构建门禁 | `contracts/**`、`apps/agent-web/src/graphql/generated/**`、五子项目生产代码、`deploy/**`、`aspire/**` 零 diff；既有发送/入队/纠偏/停止/配置项/只读语义回归全绿；若失败先查 Aspire/环境/夹具/既有基线，不修改后端/契约迎合测试 | 五子项目 `test`/`build`；仅 Aspire 编排启动服务；`tests/api` 串行且禁止与 `tests/e2e` 并行；不新增 skip/放宽断言 |
| **L4 全栈 E2E** | **不新增 spec/用例、不扩大 `@smoke`**（`frontend-testing-architecture.md` §6 红线：纯布局/焦点/溢出/前端交互由 L2 覆盖）；**必须同步 5 个受默认折叠影响的既有 spec 基线**：`session.spec.ts`、`session-mode-switch.spec.ts`、`acp-baseline-fix.spec.ts`、`session-acp-server.spec.ts`、`session-preview.spec.ts` | 前 4 类可用场景先聚焦/点击输入框展开再断言/操作底栏/配置项/模式模型；`session-mode-switch.spec.ts` connecting 禁用态按语义演进断言固定折叠、禁用占位、点击不展开、模式按钮不可见/不可访问（不静默删除/跳过用例）；`session.spec.ts` 详情结构先断言默认折叠再展开断言发送按钮；`session-preview.spec.ts` E2E-IB1 展开后点击分屏且保留草稿保护、断言图片入口/发送禁用；未涉及 spec 不改；既有行为断言与数据流保持 | 在独立服务环境按 `tests/e2e` 脚本回归这 5 个 spec（与 `tests/api`/服务不并行冲突时）；新增用例数 0；不得 `waitForTimeout` 同步 |
| **真机/人工验收** | iOS Safari、Android Chrome（含刘海屏/手势条、软键盘覆盖与 `resizes-content`、横竖屏与地址栏伸缩） | 折叠态单行可读/触控 ≥44px/安全区不遮挡；点击展开后输入行在键盘上方且可输入/发送/停止；键盘收起无草稿自动折叠释放空间、有草稿保持/摘要态；旋转与地址栏伸缩不误折叠不误报 dismissed；360px 无横向溢出；桌面 Chrome/Safari/Firefox 点击外部/内部控件/浮层/快捷键/分屏窗口缩放零回归；语音/图片/命令/配置项/模式/模型/回填/批注注入/草稿恢复一致 | 发布前人工核对记录附 PR；不依赖新增生产埋点 |

> 测试纪律：既有 `InputBox.test.tsx` 默认 footer/按钮断言、`InputBox.dictation*.test.tsx` 默认可见麦克风/发送断言，以及任何因默认折叠隐藏工具区而失效的旧断言必须同步更新为「默认折叠断言 + 先展开后交互」，**禁止为旧断言留白名单/跳过**；Browser Mock 数据符合 L1 生成类型；`CommandSuggest` 宽度约束、`ModeSwitcher`/`ModelSwitcher` 弹窗关闭状态 clean-up、`ConfigOptionsPanel` 原生选择器返回清理均测到；不新增直接 `visualViewport` mock 在业务组件测试中作为实现依赖（只通过既有同步器/信号 store 与根级 CSS 变量注入验证）。

## 6. 数据模型与迁移执行顺序

### 6.1 数据/契约/运行态映射

| 对象 | 本次改动 | 说明 |
|---|---|---|
| MongoDB 集合/字段/索引/迁移脚本 | **无** | 无新增/修改集合、字段、枚举、索引、迁移编号或数据回填；`servers/**` 零改动。 |
| GraphQL/OpenAPI/AsyncAPI/内部接口/错误码/事件 | **无** | `contracts/**` 与前端生成物零 diff；`graphql:check` 仅守卫；`InputBox` 继续消费既有发送/入队/纠偏/停止/配置项/只读字段。 |
| Redis/Apollo 规范化缓存/轮询/SSE | **无** | 不改缓存键/失效/轮询节奏、不新增请求或事件；折叠状态不写入缓存/不跨端同步；会话消息列表不因展开/收起重挂或重新订阅 SSE。 |
| `localStorage` 草稿键（`session_input_<sessionId>`、`session_input_parts_<sessionId>`） | **无结构与语义变更** | 继续按既有口径恢复文本/片段；不存储折叠/展开偏好（每次进入会话默认 `collapsed`）；服务端只读不渲染输入区时不清空既有草稿键；草稿摘要仅在内存派生、不复制全文/片段数据到呈现状态。 |
| 呈现状态（内存） | 新增运行态概念，不持久化 | `mode`、交互锁计数、`draftSummary`、手势消费标记；组件卸载/会话切换/刷新重置为默认 `collapsed`；不跨用户/会话共享、不写 URL/服务端。 |
| 软键盘只读信号（内存） | 新增只读运行态，不持久化 | `ViewportKeyboardSnapshot`（`phase/source/transitionSeq`）与有效高度基线仅在同步器/外部 store 内存；不写日志正文/不跨设备同步；`--app-viewport-height`/`--app-viewport-offset-top` 语义不变。 |
| 领域模型文档 | **无改动** | 无影响；不更新 `docs/knowledges/domain/**`。 |

### 6.2 迁移与执行顺序

```mermaid
flowchart LR
    A["1. Phase 0 基线<br/>contracts/servers/generated 零 diff<br/>graphql:check/build + 受影响的旧断言改目标行为"] --> B["2. Phase 1 纯逻辑与信号<br/>composer-presentation.ts + viewport-height.ts + viewport-keyboard-signal.ts<br/>ViewportHeightSync 同批发布/旋转复位"]
    B --> C["3. Phase 2 hook 与子控件<br/>useComposerPresentation/useSoftKeyboardSignal<br/>CommandSuggest + Mode/Model/Config 生命周期"]
    C --> D["4. Phase 3~4 InputBox 双呈现壳与共享入口<br/>不一致断言修复 + 360px/键盘/只读禁用/共享入口真实浏览器验证"]
    D --> E["5. Phase 5 门禁与 API 守卫<br/>L1/L2 全绿 + lint/build/graphql:check<br/>独立 API spec 守卫 + 既有 tests/api 串行回归"]
    E --> F["6. 发布 agent-web 静态产物（无 migration/后端发布）<br/>按 §7.1 冒烟"]
    F --> G["7. 回滚（如需要）<br/>切回上一版 agent-web 静态产物，无数据/迁移/配置回退"]
```

1. **无 migration 新增/执行**：无数据库/缓存/索引/数据回填；不执行任何迁移脚本或 `syncIndexes`。
2. **无契约发布顺序**：`contracts/**` 零 diff，无 codegen 变更；先合入前端实现、L1/L2 测试与文档，再按既有静态产物流程发布 `agent-web`。
3. **运行态初始化顺序**：`App` 根挂载既有 `ViewportHeightSync` 先建立/发布基础视口信号与基线；`InputBox` 挂载时 reducer 初始 `collapsed`，从既有 localStorage/prompt-composer 恢复草稿后只更新摘要；会话切换/卸载清理呈现状态与订阅，不残留上一会话锁/展开态。
4. **缓存刷新与回滚**：沿用既有静态资源版本/缓存失效策略；若发布后出现折叠/展开/焦点/手势/键盘信号异常，切回上一版 `agent-web` 静态产物即可，运行态内存状态与 CSS 变量随刷新重置，无服务端残留。

## 7. 上线单

### 7.1 发布步骤（仅 `agent-web` 静态产物；无后端/数据发布）

1. **发布前准备**：
   - 确认 diff 范围仅含 `apps/agent-web/**`、受默认折叠影响的既有 `tests/e2e/src/{session,session-mode-switch,acp-baseline-fix,session-acp-server,session-preview}.spec.ts`（仅基线断言同步）、`docs/product/draft/20261228-collapsible-session-composer.md`、`docs/engineering/proposals/20261228-feat-collapsible-session-composer.md`（完整方案及 §11 链接修正）、`docs/engineering/plan/20261228-feat-collapsible-session-composer*.md`；确认 `contracts/**`、`servers/**`、`packages/agent-controller/**`、`deploy/**`、`aspire/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/src/graphql/generated/**`、`docs/knowledges/domain/**` 零 diff，且未新增 E2E spec 文件/未扩大 `@smoke`。
   - CI/本地硬门禁：`pnpm --dir apps/agent-web run graphql:check`、`lint`、`build`（`tsc -b && vite build`）、`test:unit`、`test:browser` 全绿；后端五子项目既有单测/构建回归；按独立 API spec 执行零 diff 守卫与既有相关 `tests/api` 套件串行回归；5 个既有 E2E spec 基线同步完成并在独立环境回归（不新增用例/@smoke）。
   - 人工核对：默认折叠断言与 `inert`/可访问性隔离生效；运行中/发送中折叠态状态与「停止」可见可达且不展开；`CommandSuggest` 含 `max-w-full`；`ViewportHeightSync` 仍唯一消费 `visualViewport`，旋转/卸载不产生 `dismissed`；`InputBox` 无直接 `console.*`、无 `<12px` 字号/硬编码色值；旧测试断言已更新且无跳过/白名单。
2. **发布 `agent-web` 静态产物**：
   - 按既有前端构建发布流程部署 `agent-web` 新产物（如使用前端镜像，按既有镜像构建流程更新）；不重启/重建后端服务、控制器、cloud-controller、worker/archiver，不涉及数据库/缓存/迁移/环境变量。
   - 上线冒烟矩阵（桌面 Chrome + iOS Safari/Android Chrome 真机或设备模拟 + 真机 iOS Safari 与 Android Chrome 各至少一次）：
     - **默认折叠与展开**：普通会话页、Bot 对话页、工作组成员会话、工作流节点侧边抽屉进入会话默认紧凑单行输入，不展示配置项/片段区/完整工具栏；消息可视空间明显提升；点击/轻触/键盘聚焦平滑展开完整编辑区且焦点留在输入框、可立即键入不丢字符/草稿/选区；减少动效即时切换。
     - **运行中/发送中**：折叠态状态提示清晰，停止按钮可直接点击且不展开编辑器，不重复触发；无草稿停止后保持折叠；有草稿按保护规则保留。
     - **草稿/内部控件**：带草稿/图片/片段点击消息流不自动收起；显式收起带草稿显示只读摘要条，重新展开文本/片段/光标完整恢复；语音转写中禁止收起并提示原因；模式/模型弹窗、配置项开关/原生下拉、命令建议、图片文件选择器打开/取消/返回/遮罩关闭不误收起且不连带二次收起；IME 中文组合不断字；提交成功无新草稿自动折叠、失败保持展开回填、外部回填/批注注入展开。
     - **移动端/软键盘**：390×844 与 360px 宽折叠/展开无横向溢出，触控目标 ≥44px，底部安全区正常；软键盘弹出输入行在键盘上方、消息列表收缩可滚动，收起且无草稿/附件/转写自动折叠并释放空间，有草稿保持或摘要态；横竖屏旋转与地址栏伸缩不误折叠、不误报 keyboard dismissed；iOS 覆盖模式 `offsetTop` 下输入区落于有效视口帧内。
     - **边界**：服务端只读六场景沿用顶部只读提示且不渲染底部输入区、历史草稿本地保留；非只读禁用态（连接中/断连/已结束等）保持折叠展示原因且不可展开；只读工作区不隐藏/不禁用输入区，个人托管 Bot 会话仍可对话；移动评审/Workbench 分屏/Bot/工作组/工作流详情布局与交互零回归。
     - **回归/可观测**：既有单测/浏览器测试/UI-UX 守卫通过；无新增 `console.*` 输出或含草稿正文/语音/附件的日志；GraphQL 请求/轮询节奏与发布前一致；无前端白屏/崩溃。
3. **观察与归档**：发布后 24h 关注 §7.3；更新 PR 与验收记录；无需后端变更单/迁移执行单。

### 7.2 回滚方案

| 场景 | 回滚动作 | 前提/风险 |
|---|---|---|
| 发布后默认折叠/展开布局、焦点、草稿摘要、停止、内部弹窗/命令建议/选择器手势或软键盘信号出现异常，或消息流/共享入口布局回归 | 立即切回上一版 `agent-web` 静态产物（或前端镜像/静态资源版本回退），刷新用户浏览器缓存/强制刷新验证；无需后端、数据库、缓存或配置操作 | 无契约/数据/环境变量/迁移变更，回滚即时；浏览器仅保留运行态内存状态与既有 CSS 变量，刷新即重置；既有已发送消息/队列/停止结果由既有后端持久化/状态机保留，不依赖前端回滚；本地草稿键结构未变不丢失 |
| 仅移动端软键盘信号/自动折叠异常（如旋转误收起） | 先切回上一版 `agent-web` 静态产物；若需快速缓解但无法立即回滚，可仅回滚 `ViewportHeightSync.tsx`/`viewport-height.ts`/`viewport-keyboard-signal.ts` 信号派生与订阅（保留折叠/展开基本交互），再按修复版本发布 | 回滚后自动折叠降级依赖焦点/外部点击/显式收起，不影响手动折叠/展开、发送/停止/草稿；需记录浏览器版本与复现步骤 |
| 旧浏览器或 `visualViewport` 缺失/浮空键盘场景表现差异 | 先确认信号保持 `inactive/none` 且基本折叠/展开可用；若影响核心页面先切回上一版静态产物并记录环境，修复后再发 | 无数据风险；不因降级而为旧浏览器改后端/契约 |
| L1 静态守卫或 L2 unit/browser 红灯 | 不发布；在分支修复实现/更新断言与夹具，禁止放宽守卫白名单或跳过失败用例；若发现方案实质问题按工作流规则打回上游评审 | 发布前门禁问题不进入生产；不修改后端生产代码或契约掩盖前端问题 |

### 7.3 监控告警

- **无新增后端日志字段/指标/告警规则，无前端生产遥测/埋点**；沿用既有观测（`contracts/observability.md`、`apps/agent-web/src/lib/logger.ts` 开发期/显式级别输出、生产默认静默）与发布后人工冒烟：
  - **后端/接口指标零变化**：GraphQL 请求量、错误率、延迟与发布前基线一致；不新增请求/轮询/缓存键/SSE 订阅；`agent-api` 会话发送/队列/纠偏/停止/配置项/只读查询无异常波动（因前端改动不触发新调用）。
  - **前端错误反馈**：不新增 `console.*`；状态机/交互守卫/信号派生出现异常应静默降级或仅开发态 `logger.debug` 低敏诊断，不得抛出白屏；上线后无新增前端崩溃/白屏/错误上报（如有）。
  - **体验指标（人工/验收）**：进入会话默认折叠率 100%（无输入交互）；折叠态运行中「停止」可见/可点击；有草稿未被自动收起/内容可恢复；360px 无横向溢出；软键盘弹出输入行可见、收起安全自动折叠；共享入口与只读/禁用边界符合口径。
  - **隐私口径**：任何诊断日志不得包含草稿正文、片段内容、图片数据、语音转写文本、令牌或 headers；不得记录输入/DOM 文本或高频 resize/scroll/输入事件日志。
  - **告警阈值**：本需求不新增告警；沿用既有 5xx/GraphQL 错误率/接口延迟/会话与云资源既有告警；发布窗口内如后端错误率/延迟出现异常，先确认是否与前端发布相关（预期零相关），必要时按 §7.2 回滚 `agent-web` 产物。

### 7.4 环境变量清单

| 变量 | 所属 | 改动 | 说明 |
|---|---|---|---|
| 无新增/修改/删除环境变量 | `agent-web` / 全部后端与控制器 / 部署 | — | 不新增 `VITE_*`、服务端 env、Secret、端口、频道或测试开关；测试仅复用既有 `pnpm` 脚本与 `tests/api` 环境变量（`API_URL`/`ADMIN_API_URL`/`CONTROLLER_API_URL`/`INTERNAL_API_TOKEN`/`MONGODB_URI`/`REDIS_URL` 等按既有套件需要）；无新依赖包/manifest/Aspire 参数变更 |
| 无异步/服务端配置发布项 | — | — | 折叠/展开与软键盘信号均为前端运行态，不改 `index.html` viewport meta、根级 CSS 变量、`interactive-widget` 或 PWA 配置 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（与提案/领域模型对齐）

| 编号 | 代码事实（核对结果） | 与方案/领域模型差异及处理 |
|---|---|---|
| F1 | `apps/agent-web/src/components/session/InputBox.tsx:358-363` 当前始终渲染 `input-box` 外层（含安全区 `pb-[max(0.75rem,env(safe-area-inset-bottom))]`）与完整 `input-island`（配置/语音/片段/textarea/完整底栏同时可见）；`:374-380` DictationStatusBar 仅在 `status !== 'idle'` 渲染；`:382-426` 片段区条件渲染；`:427-469` textarea 与内联 `CommandSuggest`；`:470-626` 完整底栏与发送/入队/纠偏/停止条件。 | 按 §3.3.2 改造成双呈现壳；保留现有表单结构、testid、安全区、配置/片段/语音/命令/按钮条件与业务回调；新增折叠单行/草稿摘要/运行状态停止/显式收起/`inert`。 |
| F2 | `InputBox.tsx:69-75` 草稿 `input` 初始化仅在挂载时读 `localStorage.getItem(STORAGE_PREFIX + sessionId)`；`:129-154` 片段从 `session_input_parts_<sessionId>` 恢复/持久化；`:196-203` 文本持久化；`:238-290` 提交快照/失败回填/新草稿不覆盖；`useDictation` 状态 `idle/requesting/recording`。 | 保留草稿持久化/片段/提交快照与语音语义；`MOUNT/SESSION_CHANGED` 默认折叠；**严格区分本地恢复与外部注入**：挂载/会话切换 `composer.appendPart` 的持久化片段恢复置 `restoringDraft` 抑制只更新 `draftSummary` 且保持 `collapsed`，不得派发 `REFILL_OR_PART_INJECTED`；恢复完成后外部 refill/批注注入/用户粘贴上传才派发 `REFILL_OR_PART_INJECTED`（禁用时仅更新摘要）；未传 `key={sessionId}` 时 `sessionId` 变更保持既有 `input` 挂载初始化口径（四个共享入口均用 key 重挂载），仅呈现层复位 `collapsed` 并派生当前摘要；输入变化仅影响 `hasDraft/draftSummary`，不额外写 localStorage；提交成功 dispatch `SUBMIT_SETTLED`，失败不收起；dictationActive 由既有 `status !== 'idle'` 派生。 |
| F3 | `InputBox.tsx:357-357` 返回根 `containerRef` 为 `div.relative`，适合作为交互域根节点；`CommandSuggest.tsx:72-95` 根 `div` 使用 `absolute z-50 max-h-60 w-80 overflow-auto ...`，无 `max-w-full`、无 `data-testid`、无内置外部点击关闭；`InputBox.tsx:330-334` 仅在 textarea keydown 内处理建议 Esc。 | 按 §3.3/§8.2 D4 补 `max-w-full` 与 testid；外部 pointerdown 由 hook 的 document capture 先关闭建议并消费手势，Esc 顺序由 hook/InputBox keydown 统一；不把多行裁剪用于草稿摘要。 |
| F4 | `ModeSwitcher.tsx:22-70` 本地 `dialogOpen` 状态打开 `ModeSelectDialog`；`ModelSwitcher.tsx:17-66` 本地 `open` 打开 `ModelSelectDialog`；`ModeSelectDialog.tsx`/`ModelSelectDialog.tsx` 均基于 `@/components/ui/dialog`（`Dialog`/`DialogContent`，Portal + 遮罩，已有 `app-overlay-frame`/`data-slot=dialog-overlay`/`dialog-content`）；当前无打开态上报回调。 | 按 §3.3.2 加可选 `onDialogOpenChange` 并统计打开计数；不修改 Dialog 原语与弹窗业务选择/取消/确认逻辑；遮罩点击由 Dialog 关闭时由守卫消费该次手势不二次收起。 |
| F5 | `ConfigOptionsPanel.tsx:93-149` 布尔配置用 `role="switch"` 内联按钮，select 配置用原生 `<select>`，当前无 picker 生命周期回调；`:36` 无可见配置项返回 null；`:51` `disabled = status !== 'idling'`。 | 按 §3.3.2 加可选 `onPickerActiveChange`；`switch` 在浮岛 DOM 内属交互域；原生 `select` 打开/返回锁期间不误收起，返回后按焦点/草稿判定；不改变配置分组/保存/错误/禁用逻辑。 |
| F6 | `DictationStatusBar.tsx:14-46` 录音/请求权限状态条含「停止/取消」按钮 `min-h-11`；`useDictation.ts:317-338` 会话切换/disabled 会停止识别器并保留转写文字；`:390-399` 返回 `supported/status/start/stop/cancel/reset/handleManualChange/handleSelectionChange`。 | 键盘/语音进行中锁由 `dictation.status !== 'idle'` 派生；展开态语音条保留；语音期间拒绝自动/显式收起并展示原因；不修改 `useDictation` 业务实现。 |
| F7 | `apps/agent-web/src/components/ViewportHeightSync.tsx:13-94` 当前为唯一 `visualViewport` 消费者：rAF 合并 `resize/scroll`，`compute` 调 `resolveViewportOverride` 并 `apply/clearViewportOverride`，`orientationchange` 仅 `clearViewportOverride()`（无基线/信号），卸载清除覆盖；不 setState、不输出 console。 | 按 §3.3.1 扩展同批纯派生+外部 store 发布（同批透传 `visualViewport.scale`）；新增基线；`orientationchange`/卸载复位信号为 inactive/none 不产 dismissed、不递增 transitionSeq；不新增监听、不改 CSS 变量语义与阈值。 |
| F8 | `apps/agent-web/src/lib/viewport-height.ts:1-81` 当前仅有 `ViewportOverrideInput/Override`、常量 `VIEWPORT_KEYBOARD_THRESHOLD_PX=120`/`VIEWPORT_SCALE_EPSILON=0.05`、`resolveViewportOverride`、`isMobileViewportEnvironment`、`apply/clearViewportOverride`；无软键盘 phase/基线/过渡序号。 | 按 §3.3.1 仅新增纯派生类型/函数与 store，保留既有函数签名/常量/写入比较逻辑；**`deriveSoftKeyboardSignal` 入参必须含 `scale` 且缩放守卫优先于 `open→dismissed` 判定**（open 态缩放复位 inactive 不产 dismissed/seq 不增）；单测扩展至 §5 矩阵，现有 `viewport-height.test.ts` 断言保持通过。 |
| F9 | `apps/agent-web/src/components/session/SessionView.tsx:2451` 根容器 `flex h-full min-h-0 min-w-0 flex-col`；`:2563-2575` 只读提示条；`:2652-2664` QueuedPromptBar；`:2665-2688` `{!readOnly && <InputBox .../>}` 且 `disabled={status !== 'idling' && status !== 'running'}`，不传 `workspaceReadOnly`；`MessageList.tsx:682` 根 `relative flex min-h-0 flex-1 flex-col`、`:690` 滚动列表 `flex-1 overflow-y-auto`。 | 与提案 §5.5/§5.6 完全一致，`SessionView`/`MessageList` 零改动；只读会话不渲染输入区、非只读禁用态固定折叠、只读工作区不隐藏禁用；折叠仅由既有 flex 重排释放消息空间，不重挂消息流/不自行写高度偏移。 |
| F10 | 共享入口：`pages/SessionPage.tsx:90`、`pages/BotChatPage.tsx:211`、`pages/WorkgroupPage.tsx:351`、`components/workflow/SessionSidePanel.tsx:59` 均直接渲染 `SessionView`（各自 key/sessionId 隔离；`SessionSidePanel` 位于既有 `SheetContent` 有效视口帧内）；无单独输入区实现。 | 按 §3.3.2/§3.3.3 全部继承同一 `InputBox` 默认折叠/展开与守卫；入口页零改动；真实浏览器测试覆盖四处入口与只读/禁用/窄屏/键盘帧。 |
| F11 | 既有测试：`InputBox.test.tsx` 默认直接断言 `input-island-footer` 与发送按钮/点击操作；其中 `T-SESS-IN4`（约第 106 行）、`should not call onSend when disabled`（约第 207 行）为 `disabled=true` 下直接找发送按钮；`InputBox.dictation.test.tsx` 默认直接点击 `dictation-start`/`input-send`，其中 `disabled 时麦克风入口禁用`（约第 174 行）为禁用态直接找麦克风；`InputBox.dictation.browser.test.tsx` 默认期望 `dictation-start`/`input-send` 可见；多数 `SessionView.*` mock `InputBox` 为 `<textarea data-testid="input-box" />`，但 `SessionView.revert.test.tsx`、`SessionView.queue.browser.test.tsx`、`SessionView.review.browser.test.tsx` 使用真实 `InputBox`（revert 的 T-CKW7 `fireEvent.change` 后直接点 `input-send` 未聚焦展开）。 | 按 §3.5/§5 修改直接测试：默认折叠断言 + 需交互时先展开；**禁用态用例（`T-SESS-IN4`、`should not call onSend when disabled`、`disabled 时麦克风入口禁用`）不可「先展开」**，改为断言固定折叠、不可展开、底栏/麦克风不可访问不可交互、占位原因与 `onSend` 不调用；`SessionView.revert.test.tsx` T-CKW7 先聚焦/点击展开再发送，保留回填/片段断言；`SessionView.queue.browser.test.tsx` 验证 `fill`+`focus` 自动展开与焦点/草稿保持；`SessionView.review.browser.test.tsx` 验证折叠单行 textarea 仍可见且评审引导条不遮挡；其它 SessionView mock 测试无需改结构；`ModeSwitcher`/`ModelSwitcher`/`ConfigOptionsPanel` 单独测试保留并增补可选回调断言，Config 增量落点 `session/__tests__/ConfigOptionsPanel.test.tsx`。 |
| F12 | 日志与静态守卫：`apps/agent-web/src/lib/logger.ts` 是唯一 `console.*` 调用点（生产默认静默、签名对象/固定 msg）；**当前 `apps/agent-web` 并无独立 `no-console.test.ts`，`eslint.config.js` 也未启用 `no-console` 规则**；`src/__tests__/viewport-standards.test.ts` 当前断言 `ViewportHeightSync.tsx` 含 `visualViewport`/`requestAnimationFrame`、`useRootScrollLock` 含 `app-shell-scroll-locked`、全局无 `h-screen`/静态 `<n>vh`、`DialogContent`/`SheetContent` 契约；`ui-ux-standards.test.ts` 拦截 `<12px` 字号/硬编码色/裸语义文字色等。 | 新代码遵守既有守卫；**本次在 `viewport-standards.test.ts` / `ui-ux-standards.test.ts` 新增扫描守卫**（白名单仅 `lib/logger.ts`），确保新文件无直接 `console.*`、`visualViewport` 仅同步器引用、无微字号/硬编码色/嵌套卡片；守卫不放宽；不误称既有前端 no-console 测试文件。 |
| F13 | 既有视口测试：`lib/__tests__/viewport-height.test.ts` 覆盖 `resolveViewportOverride` 桌面/缩放/移动收缩/阈值/非法输入与 apply/clear/静默；`components/__tests__/ViewportHeightSync.test.tsx` 覆盖监听注册/解绑/rAF 合并/offsetTop/桌面缩放/旋屏清覆盖/无 vv/异常静默；当前 `orientationchange` 测试只断言 CSS 变量清除。 | 按 §3.5/§5 保留全部既有断言；新增信号派生/同步器断言；旋屏测试增加反向断言「信号不产生 dismissed、transitionSeq 不递增、订阅不收到 dismissed 回调」；**viewport-height 测试增加 open 态双指缩放不产 dismissed/seq 不增反向用例**；对应上游待确认 D1/D2 与本轮阻断 3。 |
| F14 | 领域模型：`docs/knowledges/domain/50-会话与交互/00-上下文概览.md:55` 记录只读六场景与 `WORKGROUP_MEMBER_FAILED` 例外；`docs/knowledges/domain/F0-常驻Bot/` 记录个人托管 Bot 会话仍可对话与写类操作拦截；本次不改任何领域文档，只沿用既有口径。 | PRD/提案/计划/API spec 均保持「无领域模型影响」；`SessionView` 分支与领域文档一致，不新增权限/只读规则；若实现发现不一致回写领域文档并在 PR 说明。 |
| F15 | 提案 §11 链接：`docs/engineering/proposals/20261228-feat-collapsible-session-composer.md:505` 当前 `[contracts/observability.md](../../contracts/observability.md)` 相对 `docs/engineering/proposals/` 少一层 `../`，应为 `../../../contracts/observability.md`；`contracts/observability.md` 实际存在。 | 纯文档路径问题、不影响实现语义；本节点不修改上游文档，按 D5 列为后续实现分支顺带修正并复核链接可达；不构成打回原因（上游审核确认非阻断）。 |
| F16 | 5 个既有 E2E spec 默认折叠必红事实核对：① `tests/e2e/src/session.spec.ts:248`（`should show session detail page structure`）未聚焦即断言 `发送` 可见；② `tests/e2e/src/session-mode-switch.spec.ts:35,55-57,111-113,173,259` 未展开即断言/点击 `GPT-4`、`button[title="切换模式"]`，其中 `:40-60` connecting 禁用态断言 `button[title="暂无可用模式"]` 可见且禁用，与 `disabled=true` 固定折叠/拒绝展开语义冲突；③ `tests/e2e/src/acp-baseline-fix.spec.ts:141-142`（E2E-ACPB1）未展开即断言/点击 `getByRole('switch').first()`；④ `tests/e2e/src/session-acp-server.spec.ts:486-498` 未展开即断言/点击 `Autosave` 开关与 `Default` 模型按钮；⑤ `tests/e2e/src/session-preview.spec.ts:216-223`（E2E-IB1）点击外部 `split-mode-horizontal` 后未展开即断言 `prompt-image-add` 与发送禁用。 | 按 §3.5/§5 L4/§8.2 D13 同步这 5 个既有 spec：可用场景先聚焦/点击输入框展开再操作底栏/配置项/模式/模型/图片/发送；`session-mode-switch.spec.ts` connecting 禁用态改为断言固定折叠、禁用占位、点击不展开、隐藏模式按钮不可见/不可访问（语义演进，不静默删除/跳过）；不新增 E2E spec/不扩大 `@smoke`；`API-CSC-G1`/§7.1 允许清单纳入仅这 5 个文件的基线同步。 |

### 8.2 计划期裁决（含上游审核 5 项待确认事项）

| 编号 | 事项 / 问题 | 裁决 | 理由与落点 |
|---|---|---|---|
| D1 | **`orientationchange` 与 `dismissed` 口径统一**（上游待确认 1）：提案 §3.3 第 247 行/§9 第 478 行与 §3.3 第 248/250 行、§5.5 第 367 行、PRD §3.2/§3.5 存在表述张力 | **以 PRD §3.2 功能点 6 / §3.5 与提案 §5.5 为准：旋转屏幕（`orientationchange`）只复位基线与信号到 `inactive/none`，不产生 `dismissed` 边沿、不递增 `transitionSeq`、不通知 dismissed 消费者，也不导致展开态错误折叠。** `ViewportHeightSync` 的 `handleOrientationChange` 立即清除覆盖并复位，重新建立新方向基线；L2 unit 反向断言「旋转不触发折叠、transitionSeq 不变、订阅不收到 dismissed」，真实浏览器/真机验收横竖屏不误折叠。 | 直接满足 PRD G5/功能点 6 与 §3.5 边界；`dismissed` 仅用于真实软键盘 open→收起的单次边沿；落点 §3.3.1、F7/F13、§5 T-CSC-VHS1~17、§9 checklist。 |
| D2 | **只读软键盘信号与 `useSyncExternalStore` 边沿消费语义 + 缩放守卫**（上游待确认 2 与本轮阻断 3）：同帧 `dismissed→inactive` 双翻转可能漏报；open 态双指缩放会令 `resolveViewportOverride` 返回 null 而误判 dismissed | **采用稳定快照语义：`phase` 为 `inactive|open|dismissed`，`dismissed` 保持稳定直到下一次真实 `open` 或显式复位；`transitionSeq` 为单调递增的「真实 dismissed 边沿计数」，仅 `open→dismissed` 时 +1；`dismissed` 不自动写回 `inactive`。** 订阅者只在观察到 `transitionSeq` 新递增时消费 `SOFT_KEYBOARD_DISMISSED`；旋转/卸载/不可用复位到 `inactive/none` 时保留 `transitionSeq`，不产生 dismissed 事件。**`deriveSoftKeyboardSignal(prev, input)` 入参必须包含 `scale`，缩放守卫（`Math.abs(scale-1) > VIEWPORT_SCALE_EPSILON`）优先级高于 `open→dismissed` 边沿判定：open 态双指缩放仅复位 `inactive/none`、保留 `transitionSeq`、不产 dismissed。** 外部 store 仅在 `phase/source/transitionSeq` 变化时替换快照引用并通知；`useSoftKeyboardSignal` 激活时以当前 seq 初始化 `lastSeenSeq`，不重放陈旧边沿。 | 保持提案 §3.3 契约并消除同帧漏报与缩放误报；非键盘收起复位不误触发自动折叠；落点 §3.3.1、F8/F13、§5 T-CSC-VHS1~17/T-CSC-HOOK1~8；本轮返工阻断 3。 |
| D3 | **`DISABLED_CHANGED(disabled=true)` 由 `expanded` 收敛到 `collapsed`**（上游待确认 3）：提案 §3.2 不变量 1 与 §5.1 状态图仅画 `collapsed→collapsed` 自环 | **明确添加转移：任何状态下 `DISABLED_CHANGED(disabled=true)` 都固定收敛到 `collapsed`（包括 `expanded→collapsed`），并按 §5.6 保留历史草稿摘要（不丢失、不展开无效工具区）；`disabled=false` 不自动展开，等待下一次聚焦/回填（非禁用时）。** reducer 与单测覆盖「活跃→断连/结束（disabled false→true）」收敛、草稿摘要保留、disabled 下 `INPUT_FOCUS_OR_TAP`/`REFILL_OR_PART_INJECTED` 拒绝展开；UI 折叠态展示禁用占位/原因与草稿存在提示。 | 与不变量 1 及只读/禁用/只读工作区口径一致；落点 §3.3.1、§3.3.2、F9、§5 T-CSC-PSM1~14/InputBox.test.tsx。 |
| D4 | **内联 `CommandSuggest` `360px` 窄视口宽度防溢出与外部关闭**（上游待确认 4）：现有 `CommandSuggest.tsx:74` 固定 `w-80`（320px）叠加内边距可能超宽；外部关闭会连带收起需防御 | **`CommandSuggest` 保留 `w-80` 并补 `max-w-full`（限制在输入区容器可用宽度内），补 `data-testid="command-suggest"`；外部 pointerdown 捕获时若命令建议打开，先关闭建议并消费该次手势（含后续同手势 blur/focusout 抑制），不丢失 `/` 文本、不在同手势连带收起；下一次独立外部 pointerdown 才进入 `OUTSIDE_POINTER_DOWN` 判定；有草稿始终不自动收起；Esc 先关建议后按无浮层规则。** L2 browser 覆盖 360px `expectNoHorizontalOverflow`、首次/二次外部点击与草稿场景。 | 满足 PRD 成功标准 `360px` 无横向溢出与功能点 5 交互不误收起；落点 §3.3.2、F3、§5 T-CSC-B9~16/T-CSC-L1。 |
| D5 | **技术方案 §11 相对链接修正**（上游待确认 5）：`docs/engineering/proposals/...:505` 相对路径少一层 `../` | **纯文档路径修正列为后续实现分支顺带任务（§3.3.4）：`../../contracts/observability.md` → `../../../contracts/observability.md`，不改任何语义/契约；本「实现方案」节点不修改上游提案。** 注意本 PR 已包含完整新增技术提案与 PRD 文档（非仅链接修正），§7.1 与 API spec 的允许 diff 清单已纳入 `docs/engineering/proposals/20261228-feat-collapsible-session-composer.md`、`docs/product/draft/20261228-collapsible-session-composer.md` 与计划文档；实现 PR 复核链接可达且提案仅路径微调。 | 不影响评审与实现；遵守节点只产出计划/API spec 的职责边界；落点 §3.3.4、§7.1、F15；本轮返工阻断 2。 |
| D6 | **默认折叠与既有测试基线更新边界** | **旧断言同步更新为目标行为，禁止删除/跳过/白名单**：`InputBox.test.tsx` 默认 footer/按钮断言改为默认折叠断言 + 展开后交互；**禁用态用例（`T-SESS-IN4`、`should not call onSend when disabled`、`disabled 时麦克风入口禁用`）不可按「先展开」改写，统一改为断言 `disabled=true` 固定折叠、点击/聚焦不展开、底栏/麦克风不可访问不可交互、占位原因与无副作用**；`InputBox.dictation*` 可用场景先展开再点击麦克风/发送；`SessionView.revert.test.tsx` T-CKW7 先聚焦/点击展开；`SessionView.queue.browser.test.tsx`/`SessionView.review.browser.test.tsx` 核对真实 InputBox 兼容性；`SessionView.*` 中 mock `InputBox` 的回归测试保持不动；`ConfigOptionsPanel` `onPickerActiveChange` 增量落点 `session/__tests__/ConfigOptionsPanel.test.tsx`。保留所有发送/队列/纠偏/停止/草稿/语音/只读业务断言。 | 提案 §6.2 明确既有测试对默认渲染断言需随新基线更新；落点 §2 Phase 0、§3.5、F11、§5 测试纪律；本轮返工待确认 2/5。 |
| D7 | **折叠态保留输入核挂载与草稿摘要呈现方式** | **采用「保持挂载 + 交互隔离」而非条件卸载**：无草稿折叠保留单行 `textarea`；有草稿折叠用单行只读摘要触发条，`textarea` 仍挂载但视觉隐藏/`inert`，展开时恢复焦点/光标/选区；隐藏工具区用 `inert`/`aria-hidden` 退出 Tab/可访问树但不卸载状态；不通过条件渲染切换形态。 | 避免丢光标/IME/语音/片段状态与首字符；满足 PRD G2/G4 与提案 D1/D3；落点 §3.3.1/§3.3.2、§5 browser 焦点/可访问性断言。 |
| D8 | **移动端键盘折叠信号订阅策略** | **仅 `InputBox` 展开态且移动环境需要响应键盘收起时订阅；折叠/卸载解绑；订阅不 passthrough 到根级或消息列表；激活时初始化 `lastSeenSeq`；消费 `transitionSeq` 新递增才 dispatch。** Chromium `resizes-content` 使用有效高度最大值基线 + 既有阈值判定；iOS 覆盖用 override；桌面/不支持/浮空键盘/初始即开键盘按提案降级不误报 dismissed。 | 遵守 `frontend-rules.md` 单一 `visualViewport` 消费者与零根级重渲染；解决 Chromium 无 override 与初始偏小基线问题；落点 §3.3.1、F7/F8/F13、§5 L2。 |
| D9 | **共享入口/只读/禁用/只读工作区口径不改 `SessionView`** | **`SessionView` 零改动**：只读 `readOnlyReason != null` 不渲染 `InputBox`；非只读禁用态渲染 `InputBox(disabled=true)` 固定折叠不可展开；`workspaceReadOnly` 不传给 `InputBox`、不隐藏/不禁用输入区；四个共享入口零改动统一继承。若真实浏览器发现 `SessionSidePanel`/`WorkgroupPage` flex 布局导致输入区高度问题，仅按提案允许做布局配合并同步回归，不改业务语义。 | 提案 §5.6 与代码事实 F9/F10 完全一致；避免引入隐藏/权限副作用；落点 §3.3.2、§5 browser 共享入口用例。 |
| D10 | **零后端改动下的独立 API 集成测试 spec 定位** | **产出 `docs/engineering/plan/20261228-feat-collapsible-session-composer-api-spec.md`，定位为无新增 API 语义/零契约变更的守卫与既有回归 spec**：API-CSC-G1 契约/生成物/后端/部署/领域模型零 diff 守卫（允许 diff 清单明确纳入 `apps/agent-web/**`、受影响的 5 个既有 E2E spec 基线同步、PRD/提案/计划文档，避免当前分支假红）；API-CSC-G2 会话表面契约守卫；API-CSC-G3 既有会话相关 `tests/api` 串行回归；API-CSC-G4 构建/前端门禁与后端五子项目零改动回归。不新增 `tests/api` 文件；在现有后端基线上预期直接 GREEN，若 RED 先查 Aspire/环境/夹具/既有基线，确认真实契约或业务语义漂移则停止实现并回退上游评审，不得修改后端生产代码迎合测试。 | 提案 §3.1/§9 L3 与节点独立 spec 交付物对齐；遵守 `tests/api/AGENTS.md` 串行/禁止与 E2E 并行；落点 §3.2、§3.5、独立 API spec；本轮返工阻断 1/2。 |
| D11 | **日志可观测性与敏感信息边界** | **状态机/守卫/信号实现不直接 `console.*`；若需生命周期诊断，仅经 `apps/agent-web/src/lib/logger.ts` 以低频 `debug` 调用（对象字段+固定 msg，错误入 `err`）；禁止记录草稿/片段/图片/语音转写正文、DOM 文本、令牌、headers；禁止 resize/scroll/输入/快捷键逐条日志；不新增服务端 span/trace/指标/生产埋点。** 当前 `apps/agent-web` 无独立 `no-console.test.ts`、ESLint 也未启用 `no-console`，本次在 `viewport-standards.test.ts`/`ui-ux-standards.test.ts` 新增业务源码直接 `console.*` 扫描守卫（白名单仅 `lib/logger.ts`），避免实现期误以为存在现成前端 `no-console` 测试文件。 | 提案 §7.4、`common-rules.md` 日志与可观测性、`contracts/observability.md`；落点 §3.4、§3.5、§5 L1、F12；本轮返工待确认 4。 |
| D12 | **文档/领域模型/上游方案边界** | **本节点仅新增计划与 API spec，不修改上游 PRD/提案/领域模型；领域模型无影响理由记录完整；后续实现分支按 D5 修正提案链接；不维护历史文档手工索引；若实现期发现方案实质问题按工作流规则 `rejectCurrentNode` 打回并说明原因（可指定 `targetNodeId`）。** | 工作流节点职责与上游审核结论；`docs/engineering/AGENTS.md`/`plan/AGENTS.md`；落点文档头部、§3.3.4、§4.2、§9 checklist。 |
| D13 | **既有 5 个 E2E spec 默认折叠基线同步与 connecting 禁用态语义演进**（本轮阻断 1） | **不新增 E2E spec/用例、不扩大 `@smoke`，但必须同步更新 5 个既有 spec**：`session.spec.ts`/`acp-baseline-fix.spec.ts`/`session-acp-server.spec.ts`/`session-preview.spec.ts` 与 `session-mode-switch.spec.ts` 可用场景改为先聚焦/点击输入框展开再断言或操作底栏/配置项/模式模型/图片/发送，保留原有用例意图与行为断言；**`session-mode-switch.spec.ts` connecting 禁用态按 PRD 功能点 1/提案 §3.2 不变量 1/D3 演进**：断言 `disabled=true` 固定折叠、禁用占位与不可发送原因、点击/聚焦不展开无效工具区、原模式按钮不可见/不可访问，不静默删除/跳过测试。同步放开 §7.1 与 API spec `API-CSC-G1` 允许 diff 清单仅纳入这 5 个既有 spec 基线同步（不得新增 E2E spec/用例、不得改其它 spec）。 | 遵守 `common-rules.md` Test Pitfalls「状态机语义演进要回填测试断言」与 `frontend-testing-architecture.md` §6；本计划 §3.5、F16、§5 L4、§7.1、API spec §2.1/§4.1；解决阻断 1 与 §7.1/API-CSC-G1 白名单矛盾。 |

## 9. 验收 checklist

- [ ] **契约与后端零改动**：`contracts/**`、`apps/agent-web/src/graphql/generated/**`、`apps/admin-web/src/graphql/generated/**`、五子项目（agent-api/admin-api/controller-api/cloud-controller/agent-controller）生产代码、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**` 零 diff；后端五子项目既有单测/构建回归通过；`apps/agent-web` `graphql:check`/`build` 通过；独立 API spec API-CSC-G1~G4 执行并记录；允许 diff 仅限本 PR 合法路径（`apps/agent-web/**`、受影响的 5 个既有 E2E spec 基线同步、PRD/提案/计划文档）。
- [ ] **默认折叠与共享入口**：普通会话页、Bot 对话页、工作组成员会话、工作流节点侧边抽屉进入会话默认 `collapsed` 紧凑单行输入，不渲染配置项/片段区/完整工具栏；消息可视空间显著提升；切换会话默认折叠；服务端只读六场景沿用顶部只读提示且不渲染底部输入区（历史草稿本地保留）；非只读禁用态保持折叠展示原因不可展开（点击/聚焦不展开无效工具区，禁用占位/原因正确）；只读工作区不隐藏/禁用输入区，个人托管 Bot 会话仍可对话。
- [ ] **聚焦展开与焦点/草稿/过渡**：点击/轻触/键盘聚焦折叠输入平滑展开完整编辑区（配置项、片段区、语音状态条、模式/模型、语音/图片/斜杠命令、快捷键提示、发送/加入队列/立即纠偏/停止）；焦点留在 textarea 可立即键入不丢首字符/光标/选区/草稿；过渡约 `160–200ms` 且 `prefers-reduced-motion` 即时；360px 无横向溢出、触控热区 ≥44px、安全区适配。
- [ ] **运行中/发送中折叠态**：折叠态展示可感知状态 `role="status"` 与「停止」按钮；停止可点击、防重复、不触发展开/收起；无草稿停止后保持折叠；**运行中/发送中与有草稿时折叠栏同时呈现只读草稿摘要、状态与停止（正交组合，停止仍阻止冒泡不展开）**；展开态操作语义与现状一致；发送中（首个回包前）与运行中切换不闪烁/不丢停止按钮。
- [ ] **草稿/语音/内部控件保护**：有文本/图片/片段时外部点击/失焦不自动收起；显式收起入口可用（语音/IME/原生选择器/弹窗/建议锁存续期间禁用并说明原因）；带草稿显式收起显示只读摘要触发条（截断首行/文本长度/附件片段计数），重新展开文本/片段/光标完整恢复；语音转写中禁止自动/显式收起且状态条保持可见、转写写回不丢；图片选择器打开/取消/返回不误收起；粘贴/拖拽添加图片不误收起。
- [ ] **内部选择交互单手势层级**：模式/模型 `Dialog` 模态弹窗打开/选项/确认/取消/遮罩关闭/关闭按钮仅结束弹窗交互，不连带收起编辑器（无草稿也不在同手势收起）；配置项 `switch` 与原生 `<select>` 锁覆盖系统选择器打开/取消/返回不误收起；内联命令建议外部首次 pointerdown 仅关闭建议且不丢 `/` 文本、第二次独立外部点击按草稿规则、Esc 优先关建议；焦点在 textarea 与内部按钮间迁移不收起；Tab/Shift+Tab 焦点离开无草稿/锁收起、有草稿保持展开并保留草稿。
- [ ] **提交/回填/会话切换**：发送/加入队列/立即纠偏成功且本次内容清空、无新草稿/片段/锁时自动折叠；pending 期间新增文本/片段不被清空且保持展开；提交失败/异常保持展开并回填内容与错误反馈；外部回填长文本或批注注入/粘贴上传片段展开并聚焦可见（禁用态仅更新摘要不无效展开）；**挂载/会话切换的持久化草稿与片段恢复只更新摘要、保持 `collapsed`、不误派发 `REFILL_OR_PART_INJECTED`**；未传 `key={sessionId}` 时 `sessionId` 变更保持既有文本挂载初始化口径、呈现层复位折叠不串会话/不丢草稿。
- [ ] **视口基础层复用与软键盘信号**：`ViewportHeightSync` 仍唯一 `visualViewport` 消费者与唯一 CSS 变量写方，不新增监听/静态 `vh`/`h-screen`/第二套高度变量；同批 rAF 写 `--app-viewport-height`/`--app-viewport-offset-top` 并透传 `scale`；iOS `visual-overlay`、Chromium `resizes-content` 有效高度基线判定/降级符合提案；`dismissed` 快照稳定、`transitionSeq` 仅真实 open→dismissed 递增、重复无变化不通知；**旋转/卸载/不可用复位 inactive 不产 dismissed、seq 不增**；**`open` 态双指缩放（`Math.abs(scale-1) > VIEWPORT_SCALE_EPSILON`）复位 inactive/none、不产 dismissed、seq 不增**；输入区按需订阅不触发根级/消息列表重渲染、折叠/卸载解绑、激活不重放旧边沿。
- [ ] **移动端布局与真机**：390×844/360px 折叠/展开高度差明显、消息列伸缩且可滚动、无横向溢出/文档纵向多余滚动；注入 `--app-viewport-height`/`--app-viewport-offset-top` 与信号 `open`/`dismissed`/旋转复位：输入行落于 `.app-viewport-frame`、键盘上方可见、消息流收缩可滚动、安全条件下自动折叠/有草稿保持或摘要态；iOS Safari/Android Chrome 真机安全区/触控/旋转/地址栏伸缩/键盘无跳变不误折叠。
- [ ] **可访问性与减少动效**：折叠态隐藏工具区不进入 Tab 顺序与可访问树但保持挂载；展开后完整可达、浮层关闭焦点回输入框/触发控件；只读摘要条可键盘 Enter/Space 展开、读屏可感知草稿/附件存在；运行状态 `role="status"`/计数 `tabular-nums`；中文输入法组合不中断；减少动效即时切换；无微字号/硬编码色/裸语义色/原生 Emoji/嵌套卡片。
- [ ] **L1/L2 测试全绿**：`apps/agent-web` `test:unit`（新增纯逻辑/hook/扩展 viewport 同步器 + 修改旧断言，含禁用态固定折叠不可展开、`SessionView.revert` 展开前置、Config `onPickerActiveChange` 落点 `session/__tests__/ConfigOptionsPanel.test.tsx`、open 态缩放反向用例）与 `test:browser`（折叠/展开/焦点/减少动效/内部交互/草稿摘要/共享入口/只读禁用/键盘帧/360px/44px）全绿；`lint`/`build`/`graphql:check` 通过；browser 无 `waitForTimeout`、Mock 对齐 L1 类型、注入变量/store 在 afterEach 清理；旧断言无跳过/白名单；新增前端无直接 `console.*` 扫描守卫（白名单仅 `lib/logger.ts`）生效。
- [ ] **L3/L4 边界**：独立 API spec 已产出并执行 API-CSC-G1 零 diff（允许清单含 PRD/提案/计划与 5 个既有 E2E 基线同步；负向守卫保持 contracts/generated/servers/packages/deploy/aspire/domain 零 diff）、API-CSC-G2 会话契约守卫、API-CSC-G3 既有相关 `tests/api` 串行回归、API-CSC-G4 构建门禁；未新增 `tests/api` 文件/未改后端生产代码/未改契约；**未新增全栈 E2E spec/用例、未扩大 `@smoke`，但 5 个既有 E2E spec 已同步默认折叠基线（含 `session-mode-switch.spec.ts` connecting 禁用态固定折叠语义演进，不删除/不跳过）并在独立环境回归**；未与 `tests/e2e` 并行同一套服务。
- [ ] **文档/领域模型/上线单**：本计划与 API spec 写入 `docs/engineering/plan/`、front matter 完整、领域模型无影响说明齐全且 `docs/knowledges/domain/**` 零改动；不追加历史文档索引；提案 §11 链接修正列入后续实现任务（D5），允许 diff 清单已纳入当前分支已提交的 PRD 与完整技术提案文档；上线单（仅发布 `agent-web` 静态产物、发布前门禁/冒烟矩阵、回滚方案、监控告警零新增/人工体验项、环境变量零变化）评审确认；产物提交到 `feature/20261228-collapsible-session-composer` 分支并更新主 PR #932；所有产物写入黑板后完成当前返工节点。

## 10. 相关文档与命令参考

- 关联 PRD：[[../../product/draft/20261228-collapsible-session-composer.md]]
- 关联技术提案：[[../proposals/20261228-feat-collapsible-session-composer.md]]
- 独立 API 集成测试 spec：[[20261228-feat-collapsible-session-composer-api-spec.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 领域模型：`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（无变更）；PRD §六/提案头部无影响说明
- 相关产品/设计：[[../design/20261130-mobile-minimal-core-spec.md]]、`docs/engineering/design/20261130-design-system-spec.md`、[Deliay/z-agent-gear#922](https://github.com/Deliay/z-agent-gear/issues/922)
- 既有动态视口基线：[[20261227-feat-mobile-dynamic-viewport-height.md]]、[[../proposals/20261227-feat-mobile-dynamic-viewport-height.md]]

### 10.1 命令参考

```bash
# 前端（apps/agent-web）
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser
pnpm --dir apps/agent-web run test            # unit + browser
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run build           # tsc -b && vite build

# 后端五子项目零改动回归（按各包实际脚本）
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# L3：仅 Aspire 编排 + 既有 tests/api 串行回归（端口/凭据按 tests/api/AGENTS.md 与 aspire describe）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
pnpm --dir tests/api test
# 按仓库实际文件名检索运行与本次会话表面相关的既有套件；禁止与 tests/e2e 并行同一套服务
```

