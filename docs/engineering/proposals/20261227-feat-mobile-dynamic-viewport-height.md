---
description: 移动端页面高度按浏览器动态可用区计算的技术提案（Issue #924）：统一动态视口高度契约、软键盘 visualViewport 校正、安全区与弹窗高度约束、前端规范校验与分层验证策略
type: Permanent
---

# 移动端页面高度按浏览器动态可用区计算 - 技术提案

**功能名称**: 移动端页面高度按浏览器动态可用区计算
**关联 PRD**: [[../../product/draft/20261227-mobile-dynamic-viewport-height.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-27
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261227-mobile-dynamic-viewport-height`
**领域模型影响**: 无影响（仅前端布局与视口呈现策略，不涉及领域概念、上下文边界、聚合、状态机、权限或持久化数据；不修改 `docs/knowledges/domain/**`）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

---

## 1. 概述

### 1.1 背景

`agent-web` 与 `admin-web` 的全屏外壳、全屏加载/错误态、导航容器与部分弹窗当前使用静态完整屏幕高度（`h-screen` / `100vh`），在移动端浏览器上引发结构性布局问题：

1. **移动端视口语义错配**：移动浏览器（iOS Safari、Android Chrome）的地址栏与底部工具栏属于动态 UI，`100vh` 在传统语义下对应「大视口」而非当前可见区域；`h-screen` 使移动端主外壳高度大于可见高度，导致底部导航、会话输入区、页面底部操作区落入浏览器工具栏遮挡区，或产生文档级纵向滚动。
2. **桌面全屏容器与状态页同样静态**：桌面三栏外壳、一级导航轨、二级侧栏与全屏加载/错误态均使用 `h-screen`，缺少统一的可用区高度口径。
3. **弹窗约束不一致**：基础弹窗原语已使用动态视口高度（`100dvh`），但 `NewCloudHostDialog`、`NewCloudStorageDialog`、`CloudStorageDetailDialog` 等仍以 `max-h-[calc(100vh-2rem)]` 覆盖，导致移动端弹窗底部操作区可能超出可用区。
4. **软键盘与安全区组合未闭环**：移动端底部导航与会话输入区虽使用 `env(safe-area-inset-bottom)`，但入口 HTML 未声明 `viewport-fit=cover`，导致安全区变量在刘海屏/手势条设备上无法稳定生效；同时软键盘以覆盖方式弹出时（典型为 iOS Safari），`100dvh` 不会随键盘收缩，输入区仍可能被键盘遮挡。
5. **缺少防回归红线**：前端已有 UI/UX 静态守卫机制，但尚无针对静态完整屏幕高度类名的强制校验，新增代码容易再次引入 `h-screen` / `100vh`。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 统一动态可用区高度口径 | 应用所有全屏外壳、全屏状态页、导航容器与弹窗均以「浏览器实际可用区高度」为唯一高度基准；源代码与样式中不再存在静态 `100vh` / `h-screen` 全屏容器 |
| G2 | 地址栏/工具栏动态变化自动适配 | 移动端地址栏与底部工具栏展开/收起、旋屏时，外壳高度自动跟随可见区变化；底部导航、输入区、底部操作区无裁切，文档级无多余纵向滚动 |
| G3 | 弹窗高度上限收敛 | 所有弹窗最大高度按可用区收敛并保留上下边距；超长内容仅弹窗内部滚动，底部操作区与关闭按钮可触达；底部弹层/抽屉贴合可用区底部 |
| G4 | 软键盘与安全区闭环 | 软键盘（含以覆盖方式弹出的 iOS Safari）弹出时有效高度收缩、输入区保持可见；`viewport-fit=cover` 使底部安全区生效，底部导航/输入区/弹层避让安全区且触控高度不低于 `44px` |
| G5 | 桌面/平板/管理后台一致性 | 桌面端三栏布局、一级导航轨、二级侧栏与全屏状态页零回归；平板窄屏抽屉正常；管理后台主布局同样切换到动态可用区高度 |
| G6 | 规范校验与验证闭环 | 前端静态守卫可拦截再次引入静态完整屏幕高度；单元测试、真实浏览器布局测试与移动端真机验证覆盖关键场景 |

### 1.3 范围

**在范围**

- `agent-web` 的全屏布局与呈现层：
  - 移动端主外壳、桌面端三栏外壳、全屏首屏加载态、登录态校验加载态、首页数据加载失败错误态；
  - 一级导航轨、二级侧栏（桌面固定高度与移动端 `h-full` 语义统一）；
  - 统一动态视口高度契约（CSS 自定义属性/utility 与默认 `100dvh` 回退）及移动端软键盘 `visualViewport` 校正；
  - 入口 HTML viewport 元信息补齐 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；
  - 安全区适配：底部导航栏、会话底部输入区、底部弹层/抽屉操作区、独立应用/全屏模式下的顶部安全区避让；底部导航触控高度不被安全区占位压缩；
  - 弹窗与底部浮层高度约束收敛：基础弹窗/抽屉原语拥有可用区上限，业务弹窗不再以静态 `100vh` 覆盖；排查并收敛其它形式的全屏/最大高度静态表达式；
  - 移动端主要页面（概览、待办、会话列表、会话详情、工作流列表/详情、设置、Bots 列表/Bot 会话等）在动态可用区下的布局与滚动边界校验。
- `admin-web` 的布局外壳：
  - 管理后台主布局外壳切换到统一动态可用区高度；移动端顶部栏、抽屉导航与主内容区滚动边界复核；已使用动态视口的登录/改密/回调页保持现状。
- 前端规范与静态守卫：
  - 在 UI/UX 或前端布局规范中明确「全屏容器与弹窗高度使用动态可用区」约束；
  - 增加静态守卫拦截 `h-screen`、`min-h-screen`、`max-h-screen`、`100vh` 等静态完整屏幕高度写法（含测试夹具的业务布局模拟），并同步更新相关校验与测试。
- 前端分层测试与真机验证口径（详见 §8，不展开具体测试矩阵）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与具体文件级改动清单（由下游「实现方案」节点负责）。
- 任何后端服务、GraphQL schema、OpenAPI、异步事件、权限模型、计费、工作流状态机与数据库/缓存变更。
- 页面信息架构、导航结构、视觉样式体系与业务交互逻辑的重构。
- 应用预览（`AppPreview`）内部模拟手机/平板视口的仿真框架逻辑（`390px` / `768px` 目标应用画布不属于本应用外壳，保持不变）。
- 原生 App / 桌面壳的视口实现。
- 针对旧版不支持 `dvh` / `visualViewport` 浏览器的增强适配（仅要求可优雅退化）。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Browser["浏览器视口层"]
        LV["Layout Viewport<br/>window.innerWidth / innerHeight"]
        VV["Visual Viewport<br/>window.visualViewport<br/>height / offsetTop / scale"]
        SA["Safe Area Insets<br/>env(safe-area-inset-*)"]
        META["HTML viewport 元信息<br/>viewport-fit=cover<br/>interactive-widget=resizes-content"]
    end

    subgraph Foundation["视口基础层（单一事实源）"]
        SYNC["ViewportHeightSync<br/>移动端软键盘覆盖校正<br/>rAF 合并 · 直接写 CSS 变量 · 零 React 重渲染"]
        TOKEN["CSS 高度契约<br/>--app-viewport-height<br/>默认 100dvh（旧浏览器回退 100vh）"]
        UTIL["统一布局 utility<br/>h-app-viewport / min-h / max-h 约束"]
    end

    subgraph Shell["外壳层"]
        AShell["agent-web 外壳<br/>移动端单列外壳 · 桌面三栏外壳 · 全屏加载/错误态"]
        Nav["导航容器<br/>ActivityRail · Sidebar · 底部导航栏"]
        Admin["admin-web 外壳<br/>AdminLayout · 移动端抽屉"]
    end

    subgraph Surface["浮层与内容层"]
        Overlay["基础弹窗/抽屉原语<br/>统一 max-height + 内部滚动 + 关闭入口"]
        Dialogs["业务弹窗<br/>云容器 / 云存储 / 云存储详情 / Harness 登录等"]
        Pages["移动端页面内容区<br/>概览 · 会话 · 工作流 · 设置 · Bots · 待办"]
        Composer["会话底部输入区<br/>避让安全区 · 键盘弹出自适应"]
    end

    LV --> TOKEN
    VV --> SYNC
    SYNC -->|"仅在键盘覆盖布局视口时写入 px<br/>键盘收起时清除覆盖"| TOKEN
    SA --> Nav
    SA --> Composer
    SA --> Overlay
    META --> SA
    META --> VV
    TOKEN --> UTIL
    UTIL --> AShell
    UTIL --> Nav
    UTIL --> Admin
    UTIL --> Overlay
    Overlay --> Dialogs
    AShell --> Pages
    AShell --> Composer
    Pages -->|"内容区内部滚动<br/>min-h-0 + overflow"| AShell
    Nav -->|"flex 尾部固定带<br/>避让底部安全区"| AShell
```

### 2.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 前端框架 | React 19 + TypeScript strict | 沿用现有应用架构，不引入新状态库或依赖 |
| 样式体系 | Tailwind CSS v4 | 使用内置动态视口单位能力与统一 utility/自定义属性；必要时用 CSS 变量声明回退链 |
| 构建 | Vite | 沿用现有构建与 `tsc -b` 校验 |
| 测试 | Vitest（`unit` jsdom + `browser` Vitest Browser Mode / Chromium） | 单元测试覆盖高度计算与监听生命周期；真实浏览器覆盖布局与滚动边界 |
| 平台能力 | CSS Viewport Units、`visualViewport`、`env(safe-area-inset-*)`、`interactive-widget` | 纯浏览器标准能力，无第三方依赖 |

### 2.3 模块划分

| 模块 | 职责 | 边界与不变量 |
|---|---|---|
| 视口基础层（Viewport Foundation） | 定义 `--app-viewport-height` 单一契约、默认回退链与全屏/浮层高度 utility；承载移动端软键盘 `visualViewport` 同步 | 是应用可用区高度的**唯一写方**；业务组件与页面不得各自读取 `window.visualViewport` 或自行计算键盘高度 |
| 布局外壳层（App Shell） | 移动端单列外壳、桌面三栏外壳、全屏加载/错误态、导航轨、侧栏与管理后台外壳消费统一高度契约 | 仅最外层全屏容器声明视口高度；内部区域以 `h-full` / `min-h-0` / `flex-1` 填充父容器，不再重复声明视口单位 |
| 浮层原语层（Overlay Primitive） | 基础弹窗、抽屉、底部弹层统一拥有最大高度上限、内部滚动与安全区边距 | 业务弹窗只声明业务宽度/内容布局，不得覆盖或重新引入静态 `100vh` 最大高度；弹窗滚动不穿透到背景页面 |
| 安全区与输入带（Safe Area & Composer） | 底部导航栏、会话输入区、底部弹层操作区避让底部安全区；全屏模式顶部避让状态栏；触控区保持最小高度 | 安全区与动态可用区高度**叠加生效**：外壳高度已扣除键盘/工具栏占用，底部安全区只负责留出系统手势/状态栏呼吸带 |
| 页面内容滚动区（Page Scroll Region） | 各移动端页面在主外壳内容区内部独立纵向滚动；桌面端主舞台沿用独立滚动 | 文档级不出现纵向滚动；滚动容器必须具有有限高度与 `min-h-0` 约束，避免嵌套滚动冲突 |
| 规范守卫与验证层（Guards & Tests） | 静态类名守卫、单元测试、真实浏览器布局测试与真机验证口径 | 守卫拦截静态 `100vh` / `h-screen` 系列全屏写法；验证覆盖高度跟随、底部可达、弹窗上限、安全区与键盘校正 |

---

## 3. API 契约设计

### 3.1 后端接口契约

**无变更。** 本需求不新增或修改 GraphQL schema、OpenAPI、异步事件、错误码、鉴权与多租户边界；不涉及服务端接口调用、权限校验、数据写入或网络请求。

### 3.2 前端内部契约：动态可用区高度

| 契约对象 | 定义 | 约束 |
|---|---|---|
| CSS 自定义属性 `--app-viewport-height` | 表示当前应用的有效可用区高度（CSS length，根级挂载） | 缺省/清除时为 `100dvh`（对旧浏览器以 `100vh` 先行回退、再声明 `100dvh`）；仅在移动端检测到软键盘以覆盖方式压缩可视区域时写入 `visualViewport.height` 像素值；退出键盘场景后恢复缺省值。只允许视口基础层写入，其它模块只读 |
| 全屏高度 utility（语义：`h-app-viewport` / `min-h-app-viewport`） | 外层全屏容器高度绑定 `var(--app-viewport-height, 100dvh)`，并保留旧浏览器回退声明 | 仅用于最外层全屏容器与全屏状态页；内部填充层禁止使用 |
| 浮层最大高度 utility（语义：`max-h-app-viewport` 或等价计算表达式） | 浮层最大高度按 `calc(var(--app-viewport-height, 100dvh) - 上下安全边距)` 计算 | 基础弹窗/抽屉原语为唯一消费方；业务弹窗不得自行声明视口高度或覆盖最大高度 |
| 内部填充约定 | 外壳内子区域使用 `h-full` / `flex-1` / `min-h-0` 填充父容器 | 避免嵌套视口单位导致父子高度口径漂移；滚动区必须有 `min-h-0` 与 `overflow-y-auto` |

### 3.3 前端内部契约：软键盘 `visualViewport` 校正

**事件与输入**

- 监听 `window` 的 `resize`、`orientationchange` 与 `window.visualViewport` 的 `resize`、`scroll`（仅在平台支持 `visualViewport` 时绑定）。
- 读取布局视口高度与可视视口高度/缩放比：`visualViewport.height`、`visualViewport.scale`、`window.innerHeight`。

**判定规则（契约语义）**

```mermaid
stateDiagram-v2
    [*] --> DefaultDvh: 初始化（CSS 默认 100dvh）
    DefaultDvh --> KeyboardOverride: 移动端环境 && scale≈1 && visualViewport.height < 布局高度 - 阈值（判定为键盘覆盖可视区）
    KeyboardOverride --> KeyboardOverride: 键盘动画/滚动（rAF 合并写入最新 height）
    KeyboardOverride --> DefaultDvh: visualViewport.height 恢复至布局高度附近 / 旋转屏幕 / 销毁
    DefaultDvh --> DefaultDvh: 地址栏/工具栏变化（dvh 原生跟随，无需写入）
    DefaultDvh --> DefaultDvh: 桌面端窗口缩放 / 浏览器双指缩放（不写入覆盖）
```

| 条件 | 行为 |
|---|---|
| 桌面端 / 无触控环境 / 浏览器双指缩放（`scale` 明显偏离 1） | 不写入覆盖值，完全交给 `100dvh` 原生处理 |
| 地址栏或底部工具栏展开/收起 | 由 `100dvh` 原生跟随，同步器不介入，避免与 CSS 动态视口单位重复计算 |
| 移动端检测到软键盘以覆盖方式压缩可视区（典型为 iOS Safari；典型判定为可视高度比布局高度小超过安全阈值） | 将 `--app-viewport-height` 写为最新 `visualViewport.height`，仅在 rAF 帧内写入，避免布局抖动 |
| 键盘收起 / 可视区恢复 / 旋屏 / 应用卸载 | 清除覆盖属性并解绑监听，恢复 `100dvh` 缺省 |
| 浏览器不支持 `visualViewport` | 不绑定相关监听，保持 `100dvh` 缺省，功能可优雅退化 |

**刷新与降级策略**

- 同步器直接写入根级 CSS 变量，**不驱动 React 状态更新**，避免视口变化引发整棵应用树重渲染。
- 事件以 rAF 合并（一帧内多次触发只写一次）；写入前比较目标值，值未变化不触发 DOM 写入。
- 同步器异常不得阻断应用渲染；任何能力缺失时静默回退到 `100dvh`。

### 3.4 前端内部契约：HTML viewport 元信息与安全区

| 契约项 | 取值/规则 | 说明 |
|---|---|---|
| `viewport-fit` | `cover` | 让 `env(safe-area-inset-*)` 在刘海屏/手势条设备与独立应用模式下返回真实安全区；配合安全区避让使用 |
| `interactive-widget` | `resizes-content` | 在支持的浏览器（Chromium 系）上使软键盘弹出时收缩布局视口，使 `dvh` 与布局自然跟随；不支持的浏览器忽略该提示，由 `visualViewport` 校正兜底 |
| 安全区消费边界 | 底部导航栏、会话底部输入区、底部弹层/抽屉操作区预留 `env(safe-area-inset-bottom)`；全屏/独立应用模式下顶部容器预留 `env(safe-area-inset-top)` | 安全区在桌面端取值为 `0` 时不产生额外空白；底部导航采用「最小高度 + 安全区 padding」而非固定高度，保证触控区 ≥ `44px` |
| 滚动边界 | 外壳为单屏容器，页面内容区为唯一纵向滚动容器；文档根节点不产生纵向滚动 | 防止移动端整页被工具栏顶出、出现双层滚动或滚动穿透 |

### 3.5 错误码与可观测契约

**无新增错误码、事件类型或鉴权边界。** 前端不新增遥测事件与网络请求；不记录任何用户输入、会话内容或敏感信息。若视口能力缺失或同步器异常，静默降级，不影响业务功能。

---

## 4. 数据模型

**无数据库、缓存、消息队列或持久化模型变更。**

| 数据项 | 类型 | 生命周期 | 说明 |
|---|---|---|---|
| `--app-viewport-height` | 根级 CSS 自定义属性（运行时内存态） | 页面会话期；随键盘覆盖写入、恢复时清除 | 不写入 `localStorage`/`sessionStorage`/Cookie，不跨设备同步 |
| 底部安全区取值 | 浏览器环境变量 `env(safe-area-inset-*)`（只读） | 系统运行时提供 | 本应用不持久化、不上报 |

**领域模型影响**：无影响。该需求不改变任何业务领域概念、术语、上下文边界、聚合/实体字段、状态机、领域事件或权限规则，因此 `docs/knowledges/domain/**` 全部文档保持现状。

---

## 5. 技术决策与依赖约束

### 5.1 关键技术决策

| 编号 | 决策点 | 选定方案 | 放弃方案与理由 |
|---|---|---|---|
| TD1 | 动态可用区高度基线 | **以 CSS 动态视口单位 `100dvh` 为基线，并保留 `100vh` 先行声明作为旧浏览器回退** | 放弃「继续使用 `100vh` / `h-screen` 靠滚动兜底」：无法消除底部遮挡与文档级多余滚动；放弃「纯 JavaScript 计算高度」：首屏渲染前闪烁、桌面窗口缩放与双指缩放易误判，且增大每个页面复杂度 |
| TD2 | 软键盘适配策略 | **`interactive-widget=resizes-content` + 移动端 `visualViewport` 覆盖校正兜底**：支持内容缩放的浏览器由布局视口自然收缩；以覆盖方式弹出键盘的浏览器（iOS Safari）由根级同步器写入有效高度 | 放弃「只用 `interactive-widget`」：iOS Safari 不支持，键盘仍会遮挡输入区；放弃「只用 `100dvh`」：覆盖式键盘不改变布局视口与 `dvh`；放弃「每页各自监听键盘」：重复监听、状态分裂、易抖动，且触发 React 重渲染 |
| TD3 | 高度契约组织方式 | **单一根级 CSS 变量 + 统一 utility**，默认值 `100dvh`，仅键盘覆盖时写入像素覆盖；同步器直接操作 CSS 变量 | 放弃「各组件直接写 `h-dvh` 或任意 `100dvh` 表达式拼接」：软键盘覆盖场景无法统一生效，维护成本高；放弃「用 React Context 下发高度 state」：视口变化会触发大范围重渲染，并可能与轮询/输入焦点产生抖动 |
| TD4 | 外壳与内部区域高度关系 | **仅最外层全屏容器声明有效视口高度，内部区域以 `h-full` / `flex-1` / `min-h-0` 填充**；页面内容区独自承担纵向滚动 | 放弃「每一层都写视口单位」：父子口径不同步会产生溢出/嵌套滚动；放弃「依赖窗口滚动」：移动工具栏收起展开会移动外壳、底部导航不稳定 |
| TD5 | 弹窗与底部浮层高度约束归属 | **基础弹窗/抽屉原语统一拥有最大高度上限、内部滚动与安全边距；业务弹窗只声明业务宽度与内容布局**，移除业务侧静态 `100vh` 覆盖 | 放弃「逐个业务弹窗维护各自最大高度」：契约分散、易遗漏（当前已有多个业务弹窗以 `100vh` 覆盖了原语的动态视口约束）；放弃「弹窗超出则整页滚动」：背景页面会被滚走且底部按钮仍可能不可达 |
| TD6 | 安全区适配方案 | **声明 `viewport-fit=cover` 并消费 `env(safe-area-inset-*)`；底部导航用最小高度 + 安全区 padding；独立/全屏模式顶部避让** | 放弃「不声明 `viewport-fit=cover`」：安全区变量在刘海屏上可能恒为 `0`，现有 `env()` 写法形同虚设；放弃「固定高度并内加 padding」：安全区会压缩导航项触控高度，违反 ≥ `44px` 标准 |
| TD7 | 防回归保障 | **静态守卫扫描源码（含样式任意值）中的 `h-screen` / `min-h-screen` / `max-h-screen` / `100vh` 等静态完整屏幕高度写法**，配合浏览器布局测试 | 放弃「仅靠 Code Review」：类名回归成本低、隐蔽性强，需自动化红线拦截；放弃「只靠 E2E」：移动端浏览器工具栏与键盘场景难以在 CI 中稳定复现，静态守卫 + 真实浏览器 + 真机验证组合更可靠 |
| TD8 | 管理后台范围 | **管理后台主布局外壳同步切换到动态可用区高度**，保持桌面端两栏布局不变 | 放弃「只改前台工作台」：管理后台同样存在移动浏览器/矮窗口访问，统一口径避免同一仓库出现两套高度语义 |

### 5.2 依赖约束

| 约束类别 | 约束说明 |
|---|---|
| 样式能力基线 | 依赖 Tailwind CSS v4 与动态视口单位；目标移动浏览器（iOS Safari 15.4+、Android Chrome 108+）原生支持 `dvh`，旧浏览器通过 `100vh` 先行声明退化；不得引入新的 polyfill 或第三方视口库 |
| 浏览器能力差异 | `interactive-widget=resizes-content` 仅 Chromium 系生效，Safari/Firefox 忽略且无副作用；`visualViewport` 在目标移动浏览器可用，缺失时静默回退；`env(safe-area-inset-*)` 依赖 `viewport-fit=cover` |
| 现有 UI/UX 规范 | 遵守 `docs/engineering/ui-ux-standards.md`：移动端 `< 768px` 4 项底部导航唯一性、触控高度 ≥ `44px`、零横向溢出、禁止 `< 12px` 字号；遵守 `docs/engineering/frontend-rules.md`：Tailwind v4、轮询零卸载、布局与溢出防御 |
| 现有业务逻辑约束 | 不改变 `HOME_OVERVIEW` 单一轮询、`WorkspaceContextSyncBridge` 包裹加载/错误 early-return 分支、设置页聚合加载等既有约束；只调整外壳与高度呈现，不改动数据流 |
| 预览仿真边界 | `AppPreview` 的「桌面 / 平板 / 手机」视口仿真作用于被预览目标应用，不属于本应用外壳；不得因动态视口改造改变预览框尺寸语义 |
| 测试夹具一致性 | 静态守卫若扫描测试夹具，布局模拟容器须同步改用动态视口高度写法，避免测试代码自身保留 `h-screen` 导致守卫误报或双口径 |
| 文档规范同步 | 实现期同步更新 `docs/engineering/frontend-rules.md` 或 `docs/engineering/ui-ux-standards.md` 中关于全屏容器与弹窗高度约束的规范条目；领域模型文档**不修改** |
| 构建与契约校验 | 必须保持 `graphql:check`、`tsc -b`、lint 与前端测试通过；本需求不触碰 GraphQL/OpenAPI 契约文件 |

---

## 6. 非功能需求

### 6.1 性能与渲染稳定性

| 维度 | 要求 | 设计保障 |
|---|---|---|
| 视口变化开销 | 工具栏展开/收起、旋屏、键盘动画期间无明显掉帧或布局抖动 | 根级单一监听入口；事件通过 rAF 合并；仅在数值变化时写 CSS 变量；不触发 React 状态更新与整树重渲染 |
| 监听数量 | 全局监听器 O(1)，不随页面/组件数量增长 | 效果层统一在应用根提供，业务页面不自行注册 `resize` / `visualViewport` 监听 |
| 首屏稳定性 | 首屏渲染即使用 `100dvh` 默认值，不因等待 JS 高度同步而出现高度闪烁 | CSS 默认值先行；JS 仅在键盘覆盖场景补充覆盖值 |
| 滚动性能 | 移动端主页面文档级无纵向滚动，滚动仅发生在内容区内部 | 外壳固定为可见区高度；内容区独立滚动容器；避免大面积 `position: sticky` 与多级滚动嵌套 |

### 6.2 安全与隐私

- 无鉴权、权限、多租户隔离或接口变更；不新增网络请求与第三方脚本。
- 不采集、不存储、不上报视口尺寸、设备安全区、键盘状态或用户输入信息；不新增 Cookie / 本地存储。
- 不弱化既有 CSP/安全头；`viewport-fit=cover` 与 `interactive-widget` 仅影响视口呈现，不引入脚本注入或跨域能力。

### 6.3 可观测性

- 本需求不新增服务端日志、指标、追踪 span 或前端遥测；不改变既有日志规范（`contracts/observability.md`）。
- 前端不引入 `console.*` 调试输出；若同步器需要在开发态诊断，沿用既有前端日志出口并遵循脱敏与静默生产口径。
- 验收以自动化布局断言与真机人工验证为准，不依赖线上埋点。

### 6.4 可访问性与兼容性

- 底部导航项、输入区发送/停止、弹窗底部操作触控高度不低于 `44px`；安全区不压缩触控区域。
- 键盘弹出时焦点输入框与输入区保持可见，不因收缩被遮挡；页面内容不被裁切。
- 兼容范围：iOS Safari、Android Chrome 等主流移动浏览器（含地址栏展开/收起、刘海屏/手势条设备、独立应用模式）以及桌面 Chrome/Safari/Firefox/Edge；旧浏览器优雅退化，无脚本错误。
- 无障碍语义与现有 `aria-label`、`role` 不变；仅调整容器高度与溢出边界。

---

## 7. 项目结构

> 本节只描述受影响的模块边界与依赖方向，不展开文件级改动清单。

```mermaid
flowchart LR
    subgraph Entry["HTML 入口层"]
        HTML["agent-web / admin-web 入口<br/>viewport 元信息"]
    end

    subgraph Foundation["视口基础层"]
        CSS["全局样式 / 高度契约与 utility"]
        SYNC["ViewportHeightSync 根级同步"]
    end

    subgraph Apps["应用外壳"]
        AgentLayout["agent-web MainLayout<br/>移动单列 / 桌面三栏 / 加载与错误态"]
        Nav["导航轨 / 侧栏 / 底部导航"]
        AdminLayout["admin-web AdminLayout"]
    end

    subgraph Surfaces["浮层与输入带"]
        BaseOverlay["基础弹窗 / 抽屉 / 底部弹层原语"]
        BizDialogs["业务弹窗<br/>云容器 · 云存储 · Harness 等"]
        BottomBands["会话输入区 · 底部导航安全区· 底部操作区"]
    end

    subgraph Guards["规范与测试"]
        Rule["前端规范条目"]
        Guard["静态守卫测试"]
        LayoutTests["单元 + 浏览器布局测试"]
    end

    HTML --> CSS
    CSS --> SYNC
    CSS --> AgentLayout
    CSS --> AdminLayout
    CSS --> BaseOverlay
    AgentLayout --> Nav
    AgentLayout --> BottomBands
    BaseOverlay --> BizDialogs
    BaseOverlay --> BottomBands
    Rule --> Guard
    LayoutTests --> AgentLayout
    LayoutTests --> BaseOverlay
```

**模块依赖方向**

- 应用外壳、基础浮层、底部输入带与安全区带**只消费**视口基础层的高度契约与 utility，不反向依赖具体业务页面。
- 业务弹窗只依赖基础浮层原语，不直接关心视口高度计算与键盘校正细节。
- 视口同步器位于根级，不依赖任何业务 Store、GraphQL 或路由状态。
- `agent-web` 与 `admin-web` 各自独立打包，遵循同一高度契约与静态守卫口径；不跨应用共享运行时代码之外的新增依赖。

---

## 8. 测试策略

> 本节只定义分层验证口径，不展开测试矩阵、用例清单或文件级落点（由下游「实现方案」节点负责）。

| 防线 | 关注点 |
|---|---|
| L1 静态契约 / 规范守卫 | 扫描源码与样式，禁止再次出现 `h-screen`、`min-h-screen`、`max-h-screen`、`100vh` 等静态完整屏幕高度写法；校验基础弹窗原语具备动态可用区最大高度约束与内部滚动；校验入口 HTML viewport 元信息包含 `viewport-fit=cover` 与 `interactive-widget=resizes-content` |
| L2 单元测试（jsdom） | 软键盘校正判定逻辑：桌面环境不覆盖、双指缩放不覆盖、移动端可视高度显著收缩时写入覆盖值、键盘收起/旋屏/卸载恢复缺省；监听仅注册一处且正确解绑；数值未变化不重复写入 CSS 变量 |
| L2 真实浏览器布局测试（Vitest Browser Mode） | 真实 Chromium 下移动视口（含窄屏与矮屏）验证：外壳高度等于当前视口高度、底部导航/输入区/底部操作按钮落在视口内、无横向溢出、文档级无多余纵向滚动；弹窗高度不超过可用区且长内容仅内部滚动；底部导航触控高度 ≥ `44px`；改变视口高度（模拟工具栏展开/收起与旋屏）后布局即时跟随；桌面与平板视口回归 |
| L3 后端 API 集成测试 | 不适用（无后端接口、权限与数据变更） |
| L4 全栈 E2E | 原则上不新增；核心路径已由 L2 真实浏览器布局测试覆盖，避免为静态布局问题引入重型全栈用例 |
| 真机 / 人工验收 | 在 iOS Safari 与 Android Chrome 真机验证地址栏与底部工具栏展开/收起、软键盘弹出/收起、刘海屏/手势条安全区与横竖屏旋转；确认底部导航、会话输入区与弹窗底部操作完整可见且无外层多余滚动 |

---

## 9. 验收标准

- [ ] **统一动态高度口径**：`agent-web` 全屏外壳、全屏加载/错误态、一级导航轨、二级侧栏、管理后台主布局外壳，以及所有弹窗/浮层不再使用静态 `100vh` / `h-screen` 类全屏高度；统一使用按浏览器动态可用区高度计算的契约与 utility，旧浏览器具备 `100vh` 回退声明。
- [ ] **弹窗高度收敛**：所有弹窗最大高度按动态可用区收敛并保留上下安全边距；超长内容仅在弹窗内部滚动，底部操作区与关闭按钮可滚动到达、可点击；业务弹窗不再以静态 `100vh` 覆盖基础弹窗原语的动态高度约束。
- [ ] **移动端主要页面完整可见**：在地址栏与底部工具栏展开时，概览、待办、会话列表、会话详情、工作流列表/详情、设置、Bots 列表/Bot 会话页面的底部导航、会话输入区、节点抽屉底部操作区与页面底部操作按钮完整可见、可操作，不被浏览器工具栏裁切。
- [ ] **动态切换与旋屏**：工具栏展开/收起与横竖屏旋转后，外壳与内容区高度自动重新适配，不出现空白带、内容截断、横向溢出或文档级多余纵向滚动。
- [ ] **安全区闭环**：入口 HTML 声明 `viewport-fit=cover`，底部导航、会话输入区与底部弹层/抽屉在带手势条设备上避让底部安全区；底部导航触控高度不低于 `44px`；独立应用模式下顶部内容避让状态栏安全区。
- [ ] **软键盘闭环**：iOS Safari 与 Android Chrome 上软键盘弹出后，会话输入区完整可见且可输入、发送与停止生成；键盘收起后布局恢复；键盘弹出不引发页面明显跳动、横向溢出或整页重渲染抖动。
- [ ] **桌面 / 平板 / 管理后台零回归**：桌面端三栏外壳、一级导航轨、二级侧栏、加载态与错误态视觉与交互无回归；平板窄屏抽屉正常；管理后台桌面两栏与移动端顶部栏/抽屉导航正常。
- [ ] **规范与校验通过**：前端布局/UI-UX 规范补充动态可用区高度约束；静态守卫、单元测试、真实浏览器布局测试、类型检查、lint 与构建全部通过；领域模型无变更说明已记录。
- [ ] **无业务副作用**：不改变任何 GraphQL/OpenAPI 契约、权限、租户隔离、计费、工作流状态机、页面信息架构与既有数据轮询策略。

---

## 10. 相关文档

- [[../../product/draft/20261227-mobile-dynamic-viewport-height.md]] — 产品需求文档（PRD）
- [[../frontend-rules.md]] — 前端开发规范（布局与溢出、测试分层）
- [[../frontend-testing-architecture.md]] — 前端分级测试架构
- [[../ui-ux-standards.md]] — UI/UX 设计规范（响应式与移动端极简核心）
- [[../design/20261130-mobile-minimal-core-spec.md]] — 移动端极简核心规范
- [Deliay/z-agent-gear#924](https://github.com/Deliay/z-agent-gear/issues/924) — 需求来源 Issue
