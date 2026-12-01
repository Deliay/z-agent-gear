---
description: Harness 认证优化前端实现方案——认证提示框由内容区默认自动弹出改为悬停「未登录」状态标识弹出的浮层（触屏点按、键盘聚焦同效），「需要认证」文案改「未登录」，提示框内容与认证能力零退化；含 UI 设计与交互说明，严格遵守 ui-ux-standards.md
type: Permanent
---

# Harness 认证优化 - 技术提案（frontend）

**功能名称**: Harness 认证优化（认证提示悬停弹出与「未登录」文案）
**关联 PRD**: `docs/product/draft/20261201-harness-auth-optimization.md`
**关联契约**: `proposal-harness-auth-optimization-contract.md`（唯一裁决面）
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-harness-auth-optimization`
**领域模型影响**: 无（纯展示层改造：不涉及领域概念、聚合、状态机、权限；认证状态口径已随产品方案节点同步于 `docs/knowledges/domain/50-会话与交互/`，本方案仅消费）

## 1. 概述

### 1.1 背景

现状（#628）：Agent 工具声明需要认证时，`SessionView` 在会话内容区顶部**默认自动挂载** `SessionAuthCard`（`{authRequired && <SessionAuthCard …/>}`），遮挡对话内容并打断浏览；状态标识与提示框标题文案为「需要认证」（Issue #664）。

### 1.2 目标

1. 认证提示框**不再默认自动弹出**：改为悬停（触屏点按、键盘聚焦）「未登录」状态标识时以**浮层**弹出，移开收起；
2. 「需要认证」文案统一改「**未登录**」（状态标识 + 提示框标题 + aria-label），「已认证」不变；
3. 提示框内容与认证操作能力**零退化**：状态说明、全部可用认证方式（指引/表单/授权链接）、认证按钮、进行中状态、失败原因与重试入口完整保留（复用 `SessionAuthCard` 渲染体）。

### 1.3 范围

`apps/agent-web` 纯前端改造（组件、少量 GraphQL 消费口径不变、测试改写）。零契约、零后端、零数据模型变更（contract/backend 方案）；`apps/admin-web` 不涉及。

## 2. 技术架构

### 2.1 UI 结构图

```mermaid
flowchart TD
    subgraph Header["SessionHeader（会话顶栏单行）"]
        Title["标题 + 状态圆点 + 已归档徽标"]
        Badge["认证状态徽标 session-auth-status-badge<br/>「未登录」警示色（触发器 button）/「已认证」成功色（纯展示 span）"]
        Env["环境信息胶囊 + 工具栏"]
    end
    subgraph Pop["认证提示浮层（悬停/点按/聚焦弹出）"]
        Card["SessionAuthCard 渲染体（复用）<br/>标题「未登录」+ 状态说明 + 认证方式列表<br/>+ 认证按钮 + 进行中 + 失败原因与重试"]
    end
    Badge -->|"pointerenter / click/tap / focus"| Pop
    Pop -->|"pointerleave（浮层与徽标皆离开）/ blur / Esc / 外部点按"| Closed["收起（状态与草稿保留在 SessionView）"]
    Content["会话内容区<br/>（原 SessionAuthCard 自动横幅已移除）"]
```

### 2.2 模块划分

| 模块（文件） | 职责 | 变更 |
|---|---|---|
| `components/session/SessionAuthPopover.tsx`（新） | 「未登录」徽标触发器 + 悬停桥 + 受控浮层（Popover）+ 承载 `SessionAuthCard` | 新增 |
| `components/session/SessionAuthCard.tsx` | 认证引导渲染体（三 kind 形态 + 未知降级 + 进行中 + 失败重试） | 小改：标题/aria-label「未登录」、浮层内样式适配（`border-b` 横幅样式→浮层内边距），功能零变化 |
| `components/session/SessionHeader.tsx` | 徽标渲染位替换为 `SessionAuthPopover`（「已认证」保持纯展示徽标）；透传认证操作 props | 改造 |
| `components/session/SessionView.tsx` | **移除**内容区 `{authRequired && <SessionAuthCard/>}` 自动横幅；认证状态与 handler 继续收敛于本组件（D7 口径不变），经 props 下发 | 改造 |
| `components/ui/popover.tsx` | 既有 Popover 原语（Radix） | 不动（受控用法） |
| `components/ui/env-capsule-popover.tsx` | 顶栏浮层既有先例（形态参考） | 不动 |

### 2.3 状态与数据流（零变化）

认证状态（`authRequired` / `authMethods` / `authSubmittingMethodId` / `authError`）与 handler（`handleAuthenticate` / `handleLogout`）**继续收敛在 `SessionView`**（#628 D7 口径）：初态取 `GET_SESSION` 一次性同步（`authInitializedRef`），之后仅由 mutation 结果与 SSE `auth:required`/`auth:changed` 增量更新。本次只改「呈现位置与触发方式」，不改状态机：

```mermaid
sequenceDiagram
    participant U as 用户
    participant SP as SessionAuthPopover
    participant SV as SessionView（状态收敛）
    participant SSE as SSE auth:*
    participant GQL as agent-api

    SSE-->>SV: auth:required{authMethods}
    Note over SV,SP: 仅徽标变「未登录」，不自动弹出（本次变更点）
    U->>SP: 悬停 / 点按 / 聚焦「未登录」徽标
    SP-->>U: 弹出提示框（SessionAuthCard 渲染体）
    U->>SP: 按 kind 完成认证（表单/指引/授权链接）
    SP->>SV: onSubmit(methodId, input?)（原回调不动）
    SV->>GQL: authenticateAcpSession
    GQL-->>SV: {success, authRequired, error?}
    SV-->>SP: 状态更新：成功 → 徽标「已认证」+ 浮层收起（不自动重开）
    Note over U,SP: 认证进行中移开 → 浮层可收起，mutation 继续，结果实时同步
```

## 3. API 设计（消费口径）

以 contract 方案为准，**零变化**：`GET_SESSION`（`authRequired`/`authMethods` 初态）、`AUTHENTICATE_ACP_SESSION`（`authenticateAcpSession(methodId, input)`）、`LOGOUT_ACP_SESSION`（`logoutAcpSession`）、SSE `auth:required`/`auth:changed`。前端不新增任何查询/轮询/订阅（PRD §4.1）。

## 4. UI 设计与交互说明（严格遵守 `docs/engineering/ui-ux-standards.md`）

### 4.1 认证状态徽标（触发器）

复用现状视觉（warning / success 语义 Token），文案换「未登录」，「未登录」态升级为可交互触发器：

| 项 | 规格 | 规范依据 |
|---|---|---|
| 文案 | `authRequired ? '未登录' : '已认证'`（单一来源，`title` 同文案；全界面零「需要认证」） | PRD 功能点 1；§1.5 全中文一致性 |
| 色彩 | 未登录：`bg-warning/10 text-warning-text`（琥珀警示）；已认证：`bg-success/10 text-success-text` | §3.2 `--warning`/`--success` 语义 Token（现状保持） |
| 图标 | 未登录 `ShieldAlert` / 已认证 `ShieldCheck`（lucide，`aria-hidden`） | §6 禁原生 Emoji |
| 字号 | `text-xs`（12px）`font-medium` | §2.2 最小 12px 红线 |
| 形态 | 「未登录」为 `<button>`（`data-testid="session-auth-status-badge"`、`data-auth-required="true"`、`aria-haspopup="dialog"`、`aria-expanded`）；「已认证」保持纯 `<span>`（无浮层，仅 `title` 提示） | 仅「未登录」触发提示框（PRD 3.2 功能点 2） |
| 命中区 | 视觉胶囊不变，按钮经扩展命中区（伪元素 `after:-inset-2` 级别）保障触控目标 ≥ 40×40 | §4.2 响应式与触控可达 |
| 焦点 | `focus-visible:ring-3 focus-visible:ring-ring/50` | §5 焦点呈现（`T-UIUX-FOCUS` 口径） |

### 4.2 认证提示浮层（PopoverContent）

`components/ui/popover.tsx` 受控用法，承载 `SessionAuthCard` 渲染体（内容与能力零退化）：

| 项 | 规格 | 规范依据 |
|---|---|---|
| 容器 | `--popover` 表面（`bg-popover`）、`rounded-lg`、`border-border` 阴影、`p-0`（卡片自持内边距） | §3.1 Surface-4 浮动弹层；§5.1 圆角 |
| 尺寸 | `w-80 max-w-[calc(100vw-2rem)]`；`max-h-[70vh] overflow-y-auto`（认证方式多时内部滚动） | §5.3 溢出防御 |
| 定位 | `side="bottom"`、`align="start"`、`sideOffset`、`collisionPadding`（Radix `avoidCollisions` 默认开启：空间不足自动翻转 `top` / 水平 shift） | PRD 3.5「完整显示在可视区域内」 |
| 遮挡 | 浮层不遮挡状态标识本身（`sideOffset` + 翻转策略保证） | PRD 3.5 |
| 标题 | 「未登录」（`text-sm font-medium`）+ 状态说明（`text-xs text-muted-foreground`） | PRD 功能点 1（标题文案同步改） |
| 内容 | 逐项保留 `SessionAuthCard` 既有能力：`env_var` 密文输入（`type=password`、提交后清空不回显）/ `terminal` 指引+复制 / `agent` 授权链接+复制 / 未知 kind 通用降级；进行中禁用全部提交按钮；失败原因 `role="alert"` 原样展示可重试 | PRD 功能点 3（零退化）；§4.2 安全（敏感信息不回显） |
| 语义 | 浮层根节点 `role="dialog"` + `aria-label="未登录"`（或沿用卡片 `aria-label`）；内部全部交互控件可 Tab 到达 | 无障碍（键盘可达） |

### 4.3 触发与收起交互（核心行为矩阵）

| 触发/场景 | 行为 | 对应 PRD |
|---|---|---|
| 会话进入待认证状态（`auth:required` SSE / 初态 `authRequired=true`） | **不弹出**任何提示框，仅徽标显示「未登录」 | 3.2 功能点 2 / 3.5 |
| 鼠标悬停「未登录」徽标 | 弹出浮层（即时响应、无可感知延迟） | 3.2 功能点 2、§4.1 |
| 指针移入浮层内部 | 浮层保持打开，可正常填写、点击认证按钮 | 3.5 |
| 指针移出徽标与浮层（二者皆离开） | 收起（`pointerenter/pointerleave` 悬停桥：任一保持悬停即不收起） | 3.2 功能点 2 |
| 触屏点按徽标 | 弹出；再次点按徽标切换收起 | 3.5 |
| 点按浮层外部 / 滚动页面 / Esc | 收起（Popover dismissable 层 + Esc 关闭，Esc 后焦点回徽标） | 3.5 |
| 键盘聚焦徽标（Tab） | 等同悬停弹出；可在浮层内 Tab 完成全部认证操作 | 3.5 |
| 焦点离开徽标与浮层 | 收起（`focus-within` 判定，防误关：点击浮层内按钮/输入不触发收起） | 3.5 |
| 认证进行中移开 | 浮层可收起；mutation 继续（状态在 SessionView），结果按状态实时同步，重开可见最新状态 | 3.5 |
| 认证失败 | 失败原因保留在浮层内（`authError` 状态持久），重新悬停仍可见并可重试 | 3.5 |
| 认证成功 | 徽标实时变「已认证」（纯展示），浮层**自动收起**；此后不被任何事件自动重开（终态单调，#628 D7 不变量保持） | 3.5 |
| 登出成功 | 徽标回到「未登录」，**不自动弹出**（`authMethods` 保留，悬停可再认证） | 3.5 |
| 无认证方式会话（`authMethods` 空） | 无徽标、无浮层（`hasAuthMethods` 门控现状） | 3.5 |
| 已认证徽标 | 纯展示（`title` 提示），悬停不弹出 | 3.2 功能点 1「已认证」不变 |

### 4.4 主题、响应式与反模式守卫

- 颜色全部引用语义 Token（`--warning`/`--success`/`--popover`/`--border`），禁止硬编码色值；暗色模式禁止亮色硬编码背景（§3、§6）；
- 字号最小 `text-xs`（12px），正文 `text-sm`（§2.2 红线，`T-UIUX-FONT*` 守卫零回归）；
- 移动端（<768px`）：徽标位于顶栏左侧信息区（现状恒渲染），点按弹出、外部点按收起，浮层 `max-w-[calc(100vw-2rem)]` 无横向溢出（`scrollWidth - clientWidth ≤ 1` 口径）；
- Flex 子项 `min-w-0`，认证方式名/描述 `whitespace-pre-wrap break-words`（现状保持，§5.3）；
- 全中文交互文案（「未登录」「已认证」「提交认证」「已完成，发起认证」「已完成授权，发起认证」「认证中...」等现状文案不变，仅「需要认证」→「未登录」）；
- 守卫扩展：`ui-ux-standards.test.ts` / `ui-color-consistency.test.ts` 零回归；新增「全界面无『需要认证』字面量」静态断言（组件与测试基线）。

## 5. 技术实现方案

### 5.1 核心流程

```mermaid
flowchart LR
    A[SSE auth:required / 初态] --> B[徽标「未登录」<br/>（不弹出）]
    B --> C{用户交互}
    C -->|hover / tap / focus| D[打开浮层<br/>受控 open=true]
    D --> E{交互}
    E -->|leave / outside / Esc / blur| F[收起 open=false<br/>状态/草稿保留]
    E -->|发起认证| G[mutation → 状态更新]
    G -->|成功| H[徽标「已认证」+ 强制收起 + 禁止自动重开]
    G -->|失败| I[浮层内展示 error 可重试]
    F --> C
```

### 5.2 关键实现点

#### 实现点 1：`SessionAuthPopover`（受控浮层 + 悬停桥）

- 受控 `open`/`onOpenChange`；触发器 `onPointerEnter`（仅 pointerType 鼠/笔悬停打开，触屏走 `onClick` 切换）、浮层容器 `onPointerEnter/onPointerLeave` 与触发器 `onPointerLeave` 组成悬停桥（任一悬停即保持，皆离开延时一拍关闭防抖动）；
- `onFocus` 打开、`onBlur`（`relatedTarget` 不在触发器/浮层内）关闭；`Esc` 由 Popover 原语关闭并回焦触发器；
- **禁止自动打开**：任何 prop/SSE 变化不得置 `open=true`；`authRequired → false` 时 effect 强制 `setOpen(false)`（PRD 3.5 认证成功收起 + 终态单调）。

#### 实现点 2：内容区自动横幅移除

- `SessionView` 删除 `{authRequired && <SessionAuthCard …/>}` 块（含其在内容区顶部的布局位置）；`SessionAuthCard` 渲染体由浮层承载，props 与回调（`onSubmit`/`submittingMethodId`/`error`）原样透传（能力零退化）；
- `SessionHeader` 新增 props：`authSubmittingMethodId`、`authError`、`onAuthenticate`（即 `handleAuthenticate`），与既有 `onLogout`/`loggingOut` 并列；认证状态仍由 `SessionView` 持有（§2.3）。

#### 实现点 3：文案单一来源

- 徽标与浮层标题文案 `authRequired ? '未登录' : '已认证'` 统一（徽标 `title`、浮层 `aria-label`/标题同源）；`SessionAuthCard` 的 `aria-label="需要认证"` 与 `<h2>需要认证</h2>` 同步改「未登录」；全仓 `需要认证` 字面量在 `apps/agent-web/src` 清零（守卫断言）。

#### 实现点 4：测试基线回填（Test Pitfalls：状态语义演进回填断言）

- 既有断言「认证引导实时出现」属旧状态语义（基线腐化），逐条改写为悬停弹出口径（`SessionView.auth.test.ts`、`session-auth.spec.ts` E2E-ACPAUTH1/2）；
- `SessionHeader.test.tsx` 徽标文案断言改「未登录」；`SessionAuthCard.test.tsx` 标题/aria 断言同步。

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| D1 提示框载体 | 内容区横幅保留 + 悬停才渲染 | Popover 浮层（复用 `ui/popover`） | **B** | PRD 明确「弹出提示框/浮层」「不遮挡状态标识、靠边完整显示」，横幅形态无法承载悬停收起语义 |
| D2 触发器位置 | 会话内容区新挂入口 | 顶栏「未登录」徽标即触发器 | **B** | PRD「鼠标悬停到『未登录』状态标识时弹出」；徽标为唯一常驻状态位 |
| D3 状态归属 | 状态下沉进 Popover 组件 | 状态保持 `SessionView`（D7），Popover 受控 | **B** | 登出入口、SSE 增量、终态单调不变量已在 SessionView 收敛，下沉会拆散单一状态面 |
| D4 卡片处置 | 重写浮层专用组件 | 复用 `SessionAuthCard` 渲染体（小改） | **B** | PRD 功能点 3「零退化」：三 kind 形态 + 降级 + 失败重试完整保留，重写易漏能力 |
| D5 悬停收起判定 | leave 即关 | 悬停桥（徽标∪浮层任一悬停保持） | **B** | PRD 3.5「指针移入提示框内部保持打开，可正常填写与点击」 |
| D6 已认证徽标交互 | 也做成触发器（弹「已认证」说明） | 纯展示 | **B** | PRD 只定义「未登录」悬停弹出；「已认证」保持现状（功能点 1） |
| D7 键盘打开时机 | Enter/Space 打开 | focus 即弹出 | **B** | PRD 3.5「焦点移动到状态标识时等同悬停」 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|--------|------|
| 依赖 | `components/ui/popover.tsx`（Radix） | 既有原子组件，零新增依赖 |
| 约束 | `ui-ux-standards.md` 全量红线 | 字号/语义色/硬编码色禁令/焦点呈现 |
| 约束 | 性能不变量 | 零新增查询/轮询/订阅；浮层内容仅打开时挂载（`open &&` 渲染） |
| 约束 | 终态单调不变量 | 认证成功收起后不被后到 `auth:required`/缓存刷新自动拉起（#628 D7，改为「不自动弹出」后天然成立，仍以断言锁定） |

## 7. 项目结构

```
apps/agent-web/src/
├── components/session/
│   ├── SessionAuthPopover.tsx          # 新：徽标触发器 + 悬停桥 + 受控浮层
│   ├── SessionAuthCard.tsx             # 小改：标题/aria「未登录」+ 浮层内样式适配
│   ├── SessionHeader.tsx               # 徽标位替换为 SessionAuthPopover + 新 props
│   ├── SessionView.tsx                 # 移除内容区自动横幅；状态/回调下发
│   └── __tests__/
│       ├── SessionAuthPopover.test.tsx # 新（T-HAO-WEB1~8）
│       ├── SessionAuthCard.test.tsx    # 断言回填（标题/aria）
│       ├── SessionView.auth.test.tsx   # 断言回填（不自动弹出/收起）
│       └── ...
│   └── SessionHeader.test.tsx          # 徽标文案「未登录」断言回填
└── （无 graphql/ 变更：查询/mutation 文档零改动）
```

## 8. 测试策略

| 层 | 用例（编号） | 覆盖 |
|---|---|---|
| 组件单测 | T-HAO-WEB1 `auth:required` 到达后不自动弹出（DOM 无 `session-auth-card`），徽标「未登录」 | PRD 功能点 2 |
| 组件单测 | T-HAO-WEB2 悬停弹出 / 移出徽标与浮层收起；移入浮层保持打开 | 功能点 2、3.5 |
| 组件单测 | T-HAO-WEB3 点按切换弹出/收起；外部点按收起 | 3.5 触屏 |
| 组件单测 | T-HAO-WEB4 聚焦弹出、Esc 收起回焦、焦点离开收起；浮层内点击不误关 | 3.5 键盘 |
| 组件单测 | T-HAO-WEB5 文案矩阵：徽标/标题/aria「未登录」「已认证」，`apps/agent-web/src` 无「需要认证」字面量 | 功能点 1 |
| 组件单测 | T-HAO-WEB6 认证成功：徽标翻「已认证」+ 浮层收起 + 后到 `auth:required` 不自动弹出 | 3.5、D7 不变量 |
| 组件单测 | T-HAO-WEB7 登出成功回「未登录」不自动弹出；失败 `error` 持久、重开可见可重试、进行中移开不中断 | 功能点 3、3.5 |
| 组件单测 | T-HAO-WEB8 无 `authMethods` 零徽标零浮层；浮层 `collisionPadding/max-w` 属性断言（防遮挡/溢出回归） | 3.5 |
| 守卫单测 | `ui-ux-standards.test.ts` / `ui-color-consistency.test.ts` 零回归 | 规范红线 |
| E2E | E2E-ACPAUTH1'（悬停弹出→认证→徽标「已认证」+ 浮层收起）、E2E-ACPAUTH2'（登出→「未登录」不自动弹出→悬停重现）、E2E-ACPAUTH3（零回归不动）；E2E-HAO1（点按/外部收起/不自动弹出）、E2E-HAO2（键盘聚焦/Esc/失败重试） | 全链路 |

## 9. 验收标准

- [ ] 会话进入待认证状态不再自动弹出认证提示框（PRD 功能点 2）
- [ ] 悬停「未登录」弹出、移开收起；触屏点按弹出/外部收起；键盘聚焦同效（3.5）
- [ ] 界面零「需要认证」文案，对应位置为「未登录」；「已认证」不变（功能点 1）
- [ ] 提示框内容与认证能力零退化（三 kind 认证、失败重试、进行中、成功/登出状态同步）（功能点 3）
- [ ] 屏幕边缘完整显示且不遮挡状态标识；无认证方式会话零新增展示（3.5）
- [ ] 桌面/移动双形态可用；`ui-ux-standards` 守卫与 E2E 全绿

## 10. 相关文档

- PRD：`docs/product/draft/20261201-harness-auth-optimization.md`
- 契约：`proposal-harness-auth-optimization-contract.md`；QA：`proposal-harness-auth-optimization-qa.md`
- UI/UX 规范：`docs/engineering/ui-ux-standards.md`（§2.2 字号红线、§3 色彩、§5 组件与交互、§6 反模式）
- 前端规范：`docs/engineering/frontend-rules.md`（溢出防御、语义化配色）
- 既有实现口径：`apps/agent-web/AGENTS.md`「会话 ACP 认证交互（#628）」（实现后同步更新该节）
- 随实现同步的文档口径：`docs/engineering/design/20261130-pages-and-ia-spec.md`（顶栏认证徽标文案「需要认证」→「未登录」）
