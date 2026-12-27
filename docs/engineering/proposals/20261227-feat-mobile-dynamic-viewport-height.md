---
description: 移动端页面高度按浏览器动态可用区计算的技术提案（Issue #924）：统一动态视口高度契约、软键盘 visualViewport 高度与偏移校正、安全区、全部弹窗/抽屉/手写浮层与静态比例 vh 收敛、前端规范校验与分层验证策略
type: Permanent
---

# 移动端页面高度按浏览器动态可用区计算 - 技术提案

**功能名称**: 移动端页面高度按浏览器动态可用区计算
**关联 PRD**: [[../../product/draft/20261227-mobile-dynamic-viewport-height.md]]
**技术提案版本**: v1.1
**创建日期**: 2026-12-27
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261227-mobile-dynamic-viewport-height`
**领域模型影响**: 无影响（仅前端布局与视口呈现策略，不涉及领域概念、上下文边界、聚合、状态机、权限或持久化数据；不修改 `docs/knowledges/domain/**`）

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

---

## 1. 概述

### 1.1 背景

`agent-web` 与 `admin-web` 的全屏外壳、全屏加载/错误态、导航容器、弹窗/抽屉/浮层与大量内容分区仍使用静态完整屏幕高度或静态屏幕比例高度（`h-screen`、`100vh`、`90vh`、`85vh`、`80vh`、`70vh`、`65vh`、`50vh`、`45vh` 等），在移动端浏览器与 iOS 软键盘覆盖模式下引发系统性布局问题：

1. **移动端视口语义错配**：移动浏览器（iOS Safari、Android Chrome）的地址栏与底部工具栏属于动态 UI，`100vh` 在传统语义下对应「大视口」而非当前可见区域；`h-screen` 使移动端主外壳高度大于可见高度，导致底部导航、会话输入区、页面底部操作区落入浏览器工具栏遮挡区，或产生文档级纵向滚动。
2. **桌面全屏容器与状态页同样静态**：桌面三栏外壳、一级导航轨、二级侧栏与全屏加载/错误态均使用 `h-screen`，缺少统一的可用区高度口径；`admin-web` 主布局同样使用 `h-screen`。
3. **弹窗与浮层高度口径分裂且覆盖不全**：
   - `agent-web` 基础弹窗原语已使用 `100dvh`，但部分业务弹窗仍以 `max-h-[calc(100vh-2rem)]` 覆盖；同时大量基于 `DialogContent` 的业务弹窗覆盖 `max-h-[85vh]` / `max-h-[90vh]` / `max-h-[80vh]`，部分既有单测还断言了这些旧值。
   - `agent-web` 仍有大量**手写 `fixed inset-0` 浮层**，移动端高频入口如新建会话（`NewSessionDialog`）、会话交接、创建工作组、Issue 会话确认、模式/模型选择、网关、目录选择、工作目录/设置内手写弹窗、全局命令面板、图片放大预览等，分别使用 `max-h-[90vh]` / `max-h-[80vh]` / `max-h-[70vh]` / 无动态上限或无有效最大高度约束。
   - `admin-web` 基础弹窗原语当前**没有** `max-h` 与 `overflow-y-auto` 约束；其 4 个业务弹窗（启动容器、工作负载日志、云容器规格表单、工作负载表单）硬编码 `max-h-[85vh]`。
   - 移动端浏览器工具栏展开时可用高度常仅约完整屏高的 `80%–85%`，静态 `90vh` / `85vh` 仍会超出可用区并裁切底部按钮。
   - 除浮层外层高度外，还存在一批**基于静态比例 `vh` 的内部滚动区/分区/预览**（如 `max-h-[65vh]`、`max-h-[50vh]`、`max-h-[min(45vh,320px)]`、`min-h-[50vh]`、`max-h-[90vh]` 图片预览、命令面板 `pt-[8vh]` 等），需与固定像素上限的局部小块内容区分处理。
4. **`fixed` 定位浮层在 iOS 软键盘覆盖模式下无法仅靠根级高度生效**：`DialogContent` 使用 `fixed top-1/2 -translate-y-1/2`，`SheetContent`（两侧应用）使用 `fixed inset-y-0 h-full`。iOS Safari 软键盘以覆盖方式弹出时 Layout Viewport 不收缩，`fixed` 的 `bottom: 0`、`h-full` 与 `top: 50%` 仍相对未收缩的 Layout Viewport 计算；即使设置 `--app-viewport-height`，抽屉底部审批按钮与居中弹窗下半部仍会被软键盘遮挡。同时 iOS 聚焦输入框会产生非零 `visualViewport.offsetTop`，若不锁定根级滚动并补偿偏移，外壳/浮层会出现位置偏移。
5. **安全区与软键盘组合未闭环**：底部导航与会话输入区虽使用 `env(safe-area-inset-bottom)`，但入口 HTML 未声明 `viewport-fit=cover`，安全区取值无法稳定生效；同时缺少防回归红线，新增代码容易再次引入 `h-screen` 或任意静态 `<n>vh`。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 统一动态可用区高度口径 | `agent-web` 与 `admin-web` 的所有全屏外壳、全屏状态页、导航容器、弹窗/抽屉/浮层均以「浏览器实际可用区高度」为唯一高度基准；业务代码与样式中不再存在静态 `100vh` / `h-screen` 或任意静态比例 `vh`（唯一保留的是视口基础层面向旧浏览器的单一 `100vh` 默认回退声明） |
| G2 | 地址栏/工具栏动态变化自动适配 | 移动端地址栏与底部工具栏展开/收起、旋屏时，外壳高度自动跟随可见区变化；底部导航、输入区、底部操作区无裁切，文档级无多余纵向滚动 |
| G3 | 全部浮层高度收敛 | `agent-web` 与 `admin-web` 的基础弹窗/抽屉原语、全部业务弹窗、手写 `fixed inset-0` 浮层、命令面板与图片预览统一按有效可用区高度收敛与定位；超长内容仅浮层内部滚动，底部操作区与关闭入口可触达；底部弹层/抽屉贴合可用区底部 |
| G4 | 软键盘与安全区闭环（含 `offsetTop`） | `interactive-widget=resizes-content` + 根级 `visualViewport` 覆盖校正（同时写入有效高度与顶部偏移）在 iOS/Android 键盘弹出时闭环；移动端外壳与 `fixed` 浮层内容层锚定「有效视口帧」，输入区、抽屉底部审批按钮与弹窗操作区保持可见；`viewport-fit=cover` 使底部/顶部安全区生效，触控高度不低于 `44px` |
| G5 | 桌面/平板/管理后台一致性 | 桌面端三栏布局、一级导航轨、二级侧栏与全屏状态页零回归；平板窄屏抽屉正常；`admin-web` 主布局、弹窗原语、业务弹窗与抽屉同样切换到统一可用区口径 |
| G6 | 规范校验与验证闭环 | 前端规范明确动态可用区约束；静态守卫全局拦截 `h-screen` 家族与所有静态 `<n>vh`（含 `100vh`），仅对视口基础层单一回退声明做受控白名单；单元测试、真实浏览器布局测试与移动端真机验证覆盖关键场景 |

### 1.3 范围

**在范围**

- `agent-web` 的全屏布局与呈现层：
  - 移动端主外壳、桌面端三栏外壳、全屏首屏加载态、登录态校验加载态、首页数据加载失败错误态；
  - 一级导航轨、二级侧栏（桌面固定高度与移动端 `h-full` 语义统一）；
  - 统一动态视口高度契约（CSS 自定义属性、`@supports` 条件默认值、全屏/浮层/比例高度 utility）与移动端软键盘 `visualViewport` 校正（高度 + `offsetTop` + 根级滚动锁定）；
  - 入口 HTML viewport 元信息补齐 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；
  - 安全区适配：底部导航栏、会话底部输入区、底部弹层/抽屉操作区、独立应用/全屏模式下的顶部安全区避让；底部导航触控高度不被安全区占位压缩；
  - **浮层全量收敛**：
    - 基础弹窗/抽屉原语（`DialogContent` / `SheetContent`）统一拥有有效视口帧定位、最大高度上限、内部滚动与安全边距；修复 `fixed` 定位浮层在软键盘覆盖模式下的定位契约（居中弹窗、侧边/全屏抽屉、底部弹层分别定义消费方式）；
    - 基于原语但覆盖静态 `max-h` 的业务弹窗（工作流配置/模板/续跑/节点编辑/仓库配置/实例化、Agent 能力面板、自定义工具、云容器/云存储等）移除静态覆盖并复用原语约束；
    - 手写 `fixed inset-0` 浮层（新建会话、会话交接、创建工作组、Issue 会话、模式/模型选择、网关、目录选择、工作目录/设置手写弹窗、全局命令面板、图片放大预览等）迁移到统一浮层原语或实现同一有效视口帧与动态上限契约；
    - 浮层内部的静态比例 `vh` 分区/滚动区/预览（如 `65vh`、`50vh`、`min(45vh,320px)`、`min-h-[50vh]`、图片 `90vh`、命令面板 `80vh` / `pt-[8vh]` 等）统一换算为基于有效视口高度的表达式（保留必要的固定像素上限）；
    - 固定像素上限的局部小块（如 `max-h-32/40/48/64` 的日志块、标签区、短代码块）不属视口高度，保持不变；
  - 移动端主要页面（概览、待办、会话列表、会话详情、工作流列表/详情、设置、Bots 列表/Bot 会话等）在动态可用区下的布局与滚动边界校验。
- `admin-web` 的统一收敛（与 PRD §3.2 功能点 5、§3.6 一致性口径一致）：
  - 主布局外壳切换统一有效视口高度；
  - 基础弹窗原语 `DialogContent` 补齐可用区最大高度、内部滚动与有效视口帧定位契约；基础抽屉 `SheetContent` 改用有效视口帧（`top` + `height` 消费）而非 `inset-y-0` + `h-full`；
  - 4 个业务弹窗（启动容器、工作负载日志、规格表单、工作负载表单）移除 `max-h-[85vh]`，统一由原语约束；
  - 移动端顶部栏、抽屉导航与主内容区滚动边界复核；已使用动态视口的登录/改密/回调页保持现状。
- 前端规范与静态守卫：
  - 在 UI/UX 或前端布局规范中明确「全屏容器、全部浮层、内部视口比例分区使用动态可用区」约束，并同步更新 `docs/engineering/ui-ux-standards.md` §4.1 架构图中历史 `(100vw × 100vh)` 图示口径为动态可用区表述；
  - 增加静态守卫拦截 `h-screen` / `min-h-screen` / `max-h-screen` 与**所有静态比例 `vh`（`100vh` 及 `90vh` / `85vh` / `80vh` / `70vh` / `65vh` / `50vh` 等任意 `<n>vh`）**，明确唯一白名单边界（见 §3.2 与 §8），并同步更新既有断言旧 `max-h` 的测试与布局测试夹具。
- 前端分层测试与真机验证口径（详见 §8，不展开具体测试矩阵）。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与具体文件级改动清单（由下游「实现方案」节点负责）。
- 静态横向视口单位 `vw` 的高度无关用法（如图片 `max-w-[90vw]`、横向比例），本次仅收敛纵向高度与垂直定位。
- 固定像素/rem 上限的局部小块内容（如 `max-h-40`、`max-h-64`、`max-h-[320px]` 中的固定像素部分）以及纯内容字号/行高。
- 任何后端服务、GraphQL schema、OpenAPI、异步事件、权限模型、计费、工作流状态机与数据库/缓存变更。
- 页面信息架构、导航结构、视觉样式体系与业务交互逻辑的重构。
- 应用预览（`AppPreview`）内部模拟手机/平板视口的仿真框架逻辑（`390px` / `768px` 目标应用画布不属于本应用外壳，保持不变）。
- 原生 App / 桌面壳的视口实现。
- 针对旧版不支持 `dvh` / `visualViewport` 浏览器的增强适配（仅要求可优雅退化到 `100vh` 默认值）。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Browser["浏览器视口层"]
        LV["Layout Viewport<br/>window.innerWidth / innerHeight"]
        VV["Visual Viewport<br/>height / offsetTop / scale"]
        SA["Safe Area Insets<br/>env(safe-area-inset-*)"]
        META["HTML viewport 元信息<br/>viewport-fit=cover<br/>interactive-widget=resizes-content<br/>根级滚动锁定"]
    end

    subgraph Foundation["视口基础层（单一事实源）"]
        SYNC["ViewportHeightSync<br/>移动端软键盘覆盖校正<br/>写入高度 + offsetTop · rAF 合并<br/>直接写 CSS 变量 · 零 React 重渲染"]
        TOKEN["CSS 高度契约<br/>:root 默认 100vh<br/>@supports (height:100dvh) 升级 100dvh<br/>--app-viewport-height / --app-viewport-offset-top"]
        FRAME["有效视口帧契约<br/>position: fixed<br/>top: offset-top · height: viewport-height<br/>left/right: 0"]
        UTIL["统一布局 utility<br/>h/min-h/max-h-app-viewport<br/>比例高度 calc(var * ratio)<br/>max-h 扣除上下安全边距"]
    end

    subgraph Shell["外壳层"]
        AShell["agent-web 外壳<br/>移动端单列外壳 · 桌面三栏外壳 · 全屏加载/错误态"]
        Nav["导航容器<br/>ActivityRail · Sidebar · 底部导航栏"]
        Admin["admin-web 外壳<br/>AdminLayout · 移动端抽屉"]
    end

    subgraph Surface["浮层与内容层"]
        Frame["浮层内容层（Portal）<br/>锚定有效视口帧<br/>居中弹窗 / 侧边全屏抽屉 / 底部弹层"]
        BaseOverlay["基础弹窗/抽屉原语<br/>DialogContent · SheetContent（两应用）<br/>统一最大高度 + 内部滚动 + 安全边距"]
        Dialogs["业务弹窗（两应用）<br/>移除静态 max-h 覆盖"]
        Manual["手写 fixed inset-0 浮层<br/>迁移原语或对齐有效视口帧契约<br/>新建会话 · 交接 · 工作组 · 模式/模型<br/>目录选择 · 命令面板 · 图片预览"]
        Inner["浮层内部比例分区/滚动区<br/>calc(var * ratio) + 固定像素上限"]
        Pages["移动端页面内容区<br/>概览 · 会话 · 工作流 · 设置 · Bots · 待办"]
        Composer["会话底部输入区<br/>避让安全区 · 键盘弹出自适应"]
    end

    LV --> TOKEN
    VV -->|"height + offsetTop"| SYNC
    SYNC -->|"仅键盘覆盖激活时写入 px<br/>监听 resize/scroll 更新 offsetTop<br/>键盘收起/旋屏/卸载时清除内联覆盖"| TOKEN
    TOKEN --> FRAME
    TOKEN --> UTIL
    SA --> Nav
    SA --> Composer
    SA --> Frame
    META --> SA
    META --> VV
    UTIL --> AShell
    UTIL --> Nav
    UTIL --> Admin
    FRAME --> Frame
    FRAME --> AShell
    Frame --> BaseOverlay
    BaseOverlay --> Dialogs
    BaseOverlay --> Inner
    Frame --> Manual
    Manual --> Inner
    AShell --> Pages
    AShell --> Composer
    Pages -->|"内容区内部滚动<br/>min-h-0 + overflow"| AShell
    Nav -->|"flex 尾部固定带<br/>避让底部安全区"| AShell
```

### 2.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 前端框架 | React 19 + TypeScript strict | 沿用现有应用架构，不引入新状态库或依赖 |
| 样式体系 | Tailwind CSS v4 + 少量全局 CSS 基础层 | 使用 `100dvh`/`100vh` 回退链、`@supports` 条件默认值、CSS 自定义属性、统一 utility/语义类；不在业务组件内直接拼静态 `vh` |
| 构建 | Vite | 沿用现有构建与 `tsc -b` 校验 |
| 测试 | Vitest（`unit` jsdom + `browser` Vitest Browser Mode / Chromium） | 单元测试覆盖高度/偏移计算与监听生命周期；真实浏览器覆盖布局、`fixed` 浮层定位与滚动边界 |
| 平台能力 | CSS Viewport Units、`@supports`、`visualViewport`（`height`/`offsetTop`/`scale`）、`env(safe-area-inset-*)`、`interactive-widget` | 纯浏览器标准能力，无第三方依赖 |

### 2.3 模块划分

| 模块 | 职责 | 边界与不变量 |
|---|---|---|
| 视口基础层（Viewport Foundation） | 定义 `--app-viewport-height` / `--app-viewport-offset-top` 单一契约、`@supports` 升级与旧浏览器默认回退、全屏/浮层/比例高度 utility 与有效视口帧；承载移动端软键盘 `visualViewport` 高度与偏移同步 | 是有效视口高度与顶部偏移的**唯一写方**；业务组件与页面不得各自读取 `window.visualViewport`、不得自行计算键盘高度或偏移 |
| 布局外壳层（App Shell） | `agent-web` 移动端单列外壳、桌面三栏外壳、全屏加载/错误态、导航轨、侧栏与 `admin-web` 主布局消费统一有效视口高度 | 仅最外层全屏容器声明视口高度；内部区域以 `h-full` / `min-h-0` / `flex-1` 填充父容器，不再重复声明视口单位；移动端键盘覆盖时外壳对齐有效视口帧不偏移 |
| 浮层原语层（Overlay Primitive，两应用） | 基础弹窗 `DialogContent`、抽屉 `SheetContent` 与底部弹层统一拥有有效视口帧定位、最大高度上限、内部滚动槽位与安全边距；`admin-web` 原语补齐缺失的上限与滚动约束 | 浮层**外层**高度与垂直定位只由原语/有效视口帧决定；业务弹窗只声明业务宽度与内容布局，不得覆盖或重新引入静态 `vh` 最大高度；弹窗滚动不穿透到背景页面 |
| 手写浮层收敛层（Manual Overlay Convergence） | 将手写 `fixed inset-0` 浮层迁移到统一原语/有效视口帧，或按同一契约实现；移除静态 `max-h-[90vh]` / `[80vh]` / `[70vh]` 等上限 | 与基础原语共享同一有效视口帧与动态上限语义；不允许各浮层自行写居中/底部定位公式或继续依赖未收缩 Layout Viewport 的 `inset-y-0 h-full` |
| 比例分区层（Viewport Fraction Regions） | 浮层内部滚动区/分区/预览的静态比例 `vh` 统一换算为基于有效视口高度的 `calc(var * ratio)`，必要时叠加固定像素上下限 | 仅用于**内层**高度比例；固定像素上限的局部小块不受影响；比例换算与有效视口高度同源 |
| 安全区与输入带（Safe Area & Composer） | 底部导航栏、会话输入区、底部弹层操作区、侧边/全屏抽屉底部避让底部安全区；全屏模式顶部避让状态栏；触控区保持最小高度 | 安全区与动态可用区高度**叠加生效**：有效视口高度已扣除键盘/工具栏占用，安全区只负责留出系统手势/状态栏呼吸带 |
| 页面内容滚动区（Page Scroll Region） | 各移动端页面在主外壳内容区内部独立纵向滚动；桌面端主舞台沿用独立滚动；根级文档不滚动 | 文档级不出现纵向滚动；滚动容器必须具有有限高度与 `min-h-0` 约束，避免嵌套滚动冲突 |
| 规范守卫与验证层（Guards & Tests） | 静态守卫（`h-screen` 家族 + 全部静态 `<n>vh` + 浮动白名单）、单元测试、真实浏览器布局测试与真机验证口径 | 守卫对所有静态 `vh` 默认全局禁用，仅视口基础层单一路由白名单保留旧浏览器回退声明 |

---

## 3. API 契约设计

### 3.1 后端接口契约

**无变更。** 本需求不新增或修改 GraphQL schema、OpenAPI、异步事件、错误码、鉴权与多租户边界；不涉及服务端接口调用、权限校验、数据写入或网络请求。

### 3.2 前端内部契约：有效视口高度与偏移

#### 3.2.1 CSS 自定义属性与默认值契约

| 契约对象 | 定义 | 约束 |
|---|---|---|
| `--app-viewport-height` | 当前应用有效可用区高度（CSS length，根级 `:root` 变量） | 默认值必须通过 `@supports` 条件声明：基础规则 `:root { --app-viewport-height: 100vh; }`，再以 `@supports (height: 100dvh) { :root { --app-viewport-height: 100dvh; } }` 覆盖为 `100dvh`。**禁止**在同一 `:root` 规则里连续写两行同名声明（后者会覆盖前者，旧浏览器不会回退）。该默认回退声明是全仓唯一允许出现静态 `100vh` 的位置，纳入静态守卫的路径级白名单。移动端键盘覆盖激活时由同步器写入内联 px 覆盖；清除后恢复样式表默认值。仅允许视口基础层写入，其它模块只读 |
| `--app-viewport-offset-top` | 有效可视区顶部相对 Layout Viewport 顶部的偏移（CSS length，根级变量） | 默认 `0px`（`:root` 声明）；仅在移动端键盘覆盖激活且 `visualViewport.offsetTop` 有效/变化时由同步器写入内联 px 值；清除后恢复 `0px`。仅允许视口基础层写入；桌面端与其非激活态恒为 `0px` |
| 有效视口帧（Effective Viewport Frame） | 以 `position: fixed; top: var(--app-viewport-offset-top, 0px); left: 0; right: 0; height: var(--app-viewport-height);` 定义的浮层内容层/外壳定位帧 | 所有需要相对可见区域定位的 `fixed` 元素（移动端外壳、`DialogContent`、`SheetContent`、底部弹层、手写浮层内容层）必须消费该帧；仅全屏遮罩（backdrop）可继续 `fixed inset-0` 覆盖整个 Layout Viewport 用于背景变暗。禁止相对未收缩 Layout Viewport 使用 `fixed inset-y-0 h-full`、`fixed top-1/2 h-screen` 等内容层定位 |
| 全屏高度 utility（语义：`h-app-viewport` / `min-h-app-viewport`） | 高度/最小高度绑定 `var(--app-viewport-height)` | 仅用于最外层全屏容器与全屏状态页；旧浏览器自动取基础层 `100vh` 默认值，现代浏览器取 `100dvh` 或键盘覆盖 px 值；内部填充层禁止使用 |
| 浮层最大高度 utility（语义：`max-h-app-viewport-inset` 或等价计算） | 最大高度按 `calc(var(--app-viewport-height) - <上下安全边距合计>)` 计算 | 基础弹窗/抽屉原语为唯一消费方；业务弹窗不得自行声明视口高度或覆盖最大高度 |
| 比例高度 utility/表达式（语义：`viewport-fraction(ratio)`） | `calc(var(--app-viewport-height) * <ratio>)`，必要时与固定像素上下限组合（如 `min(calc(var(--app-viewport-height) * 0.45), 320px)`） | 仅用于浮层内部滚动区/分区/预览等**内层**高度比例；禁止再写静态 `<n>vh`；固定像素上限的局部小块（`max-h-40`/`max-h-64` 等）保持原样 |
| 内部填充约定 | 外壳与浮层内部子区域使用 `h-full` / `flex-1` / `min-h-0` 填充父容器；滚动区使用 `min-h-0` + `overflow-y-auto` | 避免嵌套视口单位导致父子高度口径漂移；滚动仅发生在限高容器内部 |

#### 3.2.2 浮层外层与定位契约（两应用统一）

| 浮层形态 | 外层高度上限 | 垂直定位/消费方式 | 内部滚动与安全区 |
|---|---|---|---|
| 居中弹窗（`DialogContent`：`agent-web` / `admin-web`） | `max-height: calc(var(--app-viewport-height) - 上下安全边距)`（如 `2rem` 合计，纳入比例/安全区表达）；宽度约束由业务声明 | **不使用** `fixed top-1/2 -translate-y-1/2` 相对 Layout Viewport 居中；改为将弹窗渲染到「浮层内容层（有效视口帧）」内，由帧内 flex 居中或等效帧内垂直定位；`admin-web` 基础原语同时补齐 `max-h` 与 `overflow-y-auto`（业务侧长内容使用 primitive 的头部/内容/底部滚动槽位） | 超长内容仅弹窗内部滚动；底部操作区与关闭按钮可达；`showCloseButton` 位于弹窗内不随内容滚出；移动端安全边距叠加 `env(safe-area-inset-bottom)` |
| 侧边/全屏抽屉（`SheetContent`：`agent-web` / `admin-web`） | 高度固定为有效视口帧高度（`100%` 帧高，即 `var(--app-viewport-height)`），不设超出帧的 `max-h` | **不使用** `fixed inset-y-0 h-full`；改为在有效视口帧内贴边（左侧/右侧），或直接以 `top: var(--app-viewport-offset-top)` + `height: var(--app-viewport-height)` 定位；`side="left"/"right"` 宽度与 `sm:max-w-*` 规则保持不变 | 抽屉内部纵向滚动（`min-h-0` 槽位）；底部审批/操作区与页脚避让底部安全区且随帧底部对齐，键盘弹出时整体位于可视区帧内 |
| 底部弹层/抽屉 | `max-height: min(内容高度, calc(var(--app-viewport-height) - 顶部安全边距))` | 在有效视口帧内底部对齐（帧内 flex-end 或等效帧底定位），不使用相对 Layout Viewport 的 `fixed bottom-0` | 底部操作区避让 `env(safe-area-inset-bottom)`；内部内容滚动不穿透背景 |
| 全屏手写浮层（`NewSessionDialog` / `HandoffSessionDialog` / `CreateWorkgroupDialog` / `IssueSessionDialog` / `ModeSelectDialog` / `ModelSelectDialog` / `GatewayDialog` / `DirectoryPicker` / `WorkingDirectorySection` 手写弹窗 / `GlobalCommandPalette` / 图片放大预览等） | 外层最大高度按有效视口帧收敛（弹窗类 `max-h` 扣除上下安全边距；命令面板/图片预览按动态比例或帧内约束：如 `80%` / `90%` 帧高）；**禁止**继续使用 `max-h-[90vh]` / `max-h-[80vh]` / `max-h-[70vh]` 或无动态上限 | 必须二选一：① 迁移到基础弹窗/抽屉原语（首选，统一获得帧定位、最大高度、关闭入口与无障碍语义）；② 若因特殊交互保留手写实现，内容层必须放入同一有效视口帧容器内居中/底部对齐，遮罩仍可 `fixed inset-0`，且外层高度与内层比例分区遵守本节所有契约 | 滚动限制在内容层内部；命令面板顶部偏移 `pt-[8vh]` 换算为有效视口比例；图片预览 `max-h-[90vh]` 换算为有效视口高度的 90%，`max-w-[90vw]` 属横向单位保持不变；手写浮层需补齐关闭/ESC/焦点处理以不回归既有交互 |
| 业务弹窗（基于 `DialogContent` 但覆盖 `max-h-[85vh]/[90vh]/[80vh]/[calc(100vh-2rem)]` 等） | 交由基础原语统一约束 | 移除外层静态 `max-h-*` 覆盖；若需固定头尾 + 内容滚动，使用原语提供的 flex 槽位（头部/内容/页脚 `min-h-0 overflow-y-auto`），不自行声明视口高度 | 内部比例分区按 `viewport-fraction(ratio)` 换算；既有断言旧 `max-h-[85vh]` / `[70vh]` 等类名的单测同步更新为动态契约断言 |

#### 3.2.3 内层比例分区与豁免边界

| 类别 | 处理规则 | 示例口径 |
|---|---|---|
| 浮层内部滚动区/说明区/日志区/列表分区/底部操作区之上的内容区 | 静态比例 `vh` 一律换算为 `calc(var(--app-viewport-height) * ratio)`，保留固定像素下限/上限时使用 `min()`/`max()` 组合 | `max-h-[65vh]` → `calc(var(--app-viewport-height) * 0.65)`；`max-h-[min(45vh,320px)]` → `min(calc(var(--app-viewport-height) * 0.45), 320px)`；`max-h-[50vh] min-h-32` → `max-h: calc(var(--app-viewport-height) * 0.5); min-h: 8rem` |
| 页面/分栏布局中的视口比例最小高度（如工作组页移动端上下分栏） | 移动端以有效视口高度比例换算；桌面端维持既有 `lg:min-h-0` 断点语义 | `min-h-[50vh]` → `calc(var(--app-viewport-height) * 0.5)`（仅移动断点生效） |
| 图片放大预览、命令面板等特殊全屏浮层 | 最大高度/顶部偏移基于有效视口高度换算 | 图片 `max-h-[90vh]` → `calc(var(--app-viewport-height) * 0.9)`；面板 `max-h-[80vh]` → `calc(var(--app-viewport-height) * 0.8)`，`pt-[8vh]` → `calc(var(--app-viewport-height) * 0.08)`（或统一帧内约束） |
| 固定像素/rem 上限的局部小块 | **豁免，不按视口比例处理** | `max-h-32`/`max-h-40`/`max-h-48`/`max-h-64`（日志块、短代码块、标签列表等）；`min-h-32` 等固定下限仍可保留 |
| 横向视口单位 `vw` | **不在本次纵向高度收敛范围** | 图片 `max-w-[90vw]`、横向分栏比例保持不变 |
| 静态 `vh`（全部 `<n>vh`，含 `100vh`） | **全局禁用**：任何业务/组件/页面/测试夹具/样式中不得出现静态 `<n>vh` 表达（包括 Tailwind 任意值、内联 style、手写 CSS、`calc(...vh)`）；唯一白名单是视口基础层 CSS 中面向旧浏览器的 `--app-viewport-height: 100vh` 默认回退声明（路径级 + 规则级白名单，禁止扩散） | 见 §8 L1 守卫口径 |

### 3.3 前端内部契约：软键盘 `visualViewport` 校正（高度 + `offsetTop`）

**事件与输入**

- 监听 `window` 的 `resize`、`orientationchange` 与 `window.visualViewport` 的 `resize`、`scroll`（仅在平台支持 `visualViewport` 时绑定）。
- 读取布局视口高度与可视视口高度/顶部偏移/缩放比：`visualViewport.height`、`visualViewport.offsetTop`、`visualViewport.scale`、`window.innerHeight`。

**状态与输出（与 §2.1 架构图一致）**

```mermaid
stateDiagram-v2
    [*] --> DefaultDvh: 初始化（CSS 默认 100dvh 或旧浏览器 100vh；offsetTop=0）
    DefaultDvh --> KeyboardOverride: 移动端环境 && scale≈1 && visualViewport.height < 布局高度 - 阈值（判定为键盘覆盖可视区）
    KeyboardOverride --> KeyboardOverride: visualViewport resize/scroll（rAF 合并写入最新 height 与 offsetTop）
    KeyboardOverride --> DefaultDvh: visualViewport.height 恢复至布局高度附近 / 旋转屏幕 / 销毁（移除内联 height 与 offsetTop 覆盖）
    DefaultDvh --> DefaultDvh: 地址栏/工具栏变化（dvh 原生跟随，无需写入）
    DefaultDvh --> DefaultDvh: 桌面端窗口缩放 / 浏览器双指缩放（不写入覆盖）
```

| 条件 | 高度输出 `--app-viewport-height` | 偏移输出 `--app-viewport-offset-top` | 前提与约束 |
|---|---|---|---|
| 桌面端 / 无触控环境 / 浏览器双指缩放（`scale` 明显偏离 1） | 不写入内联覆盖，使用样式表默认 `100dvh`（旧浏览器 `100vh`） | 保持 `0px` | 桌面窗口缩放由 `dvh` 响应；双指缩放不缩小应用外壳 |
| 地址栏或底部工具栏展开/收起 | 不写入内联覆盖，由 `dvh` 原生跟随 | 保持 `0px` | 避免与 CSS 动态视口单位重复计算 |
| 移动端检测到软键盘以覆盖方式压缩可视区（典型为 iOS Safari；判定为可视高度比布局高度小超过安全阈值） | 写为最新 `visualViewport.height` px 值（rAF 帧内写入） | 写为最新 `visualViewport.offsetTop` px 值（可为 `0`），监听 `visualViewport` `scroll`/`resize` 持续更新 | **根级滚动锁定为前提**：`html`/`body` 不产生纵向滚动，页面滚动仅发生在应用内部内容区；聚焦输入时 iOS 若产生 `offsetTop` 非零，则有效视口帧与移动端外壳随 `offsetTop` 下移/对齐，保证外壳顶部与浮层内容层不偏离可视区；如系统自动将根滚动归零，则 `offsetTop` 同步归零 |
| 键盘收起 / 可视区恢复 / 旋屏 / 应用卸载 | 移除内联覆盖，恢复 `100dvh` 默认 | 移除内联覆盖，恢复 `0px` | 卸载时解绑全部监听 |
| 浏览器不支持 `visualViewport` | 不绑定相关监听，保持默认 `100dvh` / `100vh` | `0px` | 功能优雅退化 |

**刷新与降级策略**

- 同步器直接写入根级 CSS 变量，**不驱动 React 状态更新**，避免视口变化引发整棵应用树重渲染。
- 事件以 rAF 合并（一帧内多次触发只写一次）；写入前比较目标值，值未变化不触发 DOM 写入；`offsetTop` 与 `height` 同批次写入。
- 同步器异常不得阻断应用渲染；任何能力缺失时静默回退到默认高度与 `0px` 偏移。
- `fixed` 浮层内容层、移动端外壳必须消费有效视口帧（`top` 取 `--app-viewport-offset-top`、高度取 `--app-viewport-height`），禁止继续使用相对未收缩 Layout Viewport 的 `inset-y-0` / `top-1/2` 定位；全屏 backdrop 可保持 `fixed inset-0`。

### 3.4 前端内部契约：HTML viewport 元信息与安全区

| 契约项 | 取值/规则 | 说明 |
|---|---|---|
| `viewport-fit` | `cover` | 让 `env(safe-area-inset-*)` 在刘海屏/手势条设备与独立应用模式下返回真实安全区；配合安全区避让使用 |
| `interactive-widget` | `resizes-content` | 在支持的浏览器（Chromium 系）上使软键盘弹出时收缩布局视口，使 `dvh` 与布局自然跟随；不支持的浏览器忽略该提示，由 `visualViewport` 高度 + `offsetTop` 校正兜底 |
| 安全区消费边界 | 底部导航栏、会话底部输入区、底部弹层/抽屉操作区、侧边/全屏抽屉页脚预留 `env(safe-area-inset-bottom)`；全屏/独立应用模式下顶部容器与浮层内容层预留 `env(safe-area-inset-top)`；浮层最大高度扣除上下安全边距 | 安全区在桌面端取值为 `0` 时不产生额外空白；底部导航采用「最小高度 + 安全区 padding」而非固定高度，保证触控区 ≥ `44px` |
| 滚动边界 | 根级文档不产生纵向滚动（滚动锁定）；移动端外壳与浮层内容层对齐有效视口帧；页面内容区为唯一纵向滚动容器 | 防止移动端整页被工具栏顶出、出现双层滚动、滚动穿透或 `visualViewport.offsetTop` 累积偏移 |

### 3.5 错误码与可观测契约

**无新增错误码、事件类型或鉴权边界。** 前端不新增遥测事件与网络请求；不记录任何用户输入、会话内容或敏感信息。若视口能力缺失或同步器异常，静默降级，不影响业务功能。

---

## 4. 数据模型

**无数据库、缓存、消息队列或持久化模型变更。**

| 数据项 | 类型 | 生命周期 | 说明 |
|---|---|---|---|
| `--app-viewport-height` | 根级 CSS 自定义属性（运行时内存态） | 页面会话期；样式表默认 `@supports` 升级，键盘覆盖激活时内联写入、清除时移除 | 不写入 `localStorage`/`sessionStorage`/Cookie，不跨设备同步 |
| `--app-viewport-offset-top` | 根级 CSS 自定义属性（运行时内存态） | 页面会话期；默认 `0px`，仅在键盘覆盖激活时内联写入与清除 | 同上；不持久化 |
| 底部/顶部安全区取值 | 浏览器环境变量 `env(safe-area-inset-*)`（只读） | 系统运行时提供 | 本应用不持久化、不上报 |

**领域模型影响**：无影响。该需求不改变任何业务领域概念、术语、上下文边界、聚合/实体字段、状态机、领域事件或权限规则，因此 `docs/knowledges/domain/**` 全部文档保持现状。

---

## 5. 技术决策与依赖约束

### 5.1 关键技术决策

| 编号 | 决策点 | 选定方案 | 放弃方案与理由 |
|---|---|---|---|
| TD1 | 动态可用区高度基线 | **CSS 自定义属性 `--app-viewport-height`：基础 `100vh` 默认 + `@supports (height: 100dvh)` 升级为 `100dvh`**；现代浏览器使用动态视口单位，旧浏览器用 `@supports` 未命中自然回退 `100vh` | 放弃「在 `:root` 连写 `--x: 100vh; --x: 100dvh;`」：CSS 自定义属性解析阶段接受任意 token，后者直接覆盖前者，旧浏览器不会回退；放弃「继续用 `100vh` / `h-screen` 靠滚动兜底」：无法消除底部遮挡与文档级多余滚动；放弃「纯 JavaScript 计算高度作为唯一基线」：首屏闪烁、桌面缩放/双指缩放易误判、所有页面复杂度上升 |
| TD2 | 软键盘适配策略（含 `offsetTop`） | **`interactive-widget=resizes-content` + 根级 `visualViewport` 覆盖校正兜底**：同步器同时写 `--app-viewport-height` 与 `--app-viewport-offset-top`，配合根级滚动锁定与有效视口帧；支持内容缩放的浏览器由布局视口自然收缩 | 放弃「只用 `interactive-widget`」：iOS Safari 不支持，键盘仍会遮挡输入区与 `fixed` 浮层；放弃「只用 `100dvh`」：覆盖式键盘不改变布局视口与 `dvh`，`fixed` 的 `bottom:0`/`h-full` 仍相对 Layout Viewport；放弃「只写 height 不处理 offsetTop」：iOS 聚焦输入产生非零 `offsetTop` 时外壳顶部位移/浮层位置偏移，架构图与实现契约分裂；放弃「每页各自监听键盘」：重复监听、状态分裂、易抖动且触发 React 重渲染 |
| TD3 | 高度契约组织方式 | **单一根级 CSS 变量（高度 + 偏移）+ 统一 utility / 有效视口帧**；同步器直接操作 CSS 变量；内层比例分区使用同源 `calc(var * ratio)` | 放弃「各组件直接写 `h-dvh` 或任意 `100dvh` / `vh` 表达式」：软键盘覆盖与浮层定位无法统一生效，维护成本高；放弃「用 React Context 下发高度/偏移 state」：视口变化触发大范围重渲染，并可能与轮询/输入焦点产生抖动 |
| TD4 | 外壳与内部区域高度关系 | **仅最外层全屏容器声明有效视口高度，内部区域以 `h-full` / `flex-1` / `min-h-0` 填充**；移动端键盘覆盖时外壳对齐有效视口帧；页面内容区独自承担纵向滚动；根级文档滚动锁定 | 放弃「每一层都写视口单位」：父子口径不同步会产生溢出/嵌套滚动；放弃「依赖窗口滚动」：移动工具栏收起展开会移动外壳、底部导航不稳定，且 iOS 聚焦滚动会累积 `offsetTop` 偏移 |
| TD5 | 浮层外层与定位契约（两应用统一） | **基础浮层原语 + 有效视口帧统一拥有外层最大高度与垂直定位；`agent-web` / `admin-web` 的 `DialogContent`（帧内居中、动态 `max-h`、内部滚动）与 `SheetContent`（帧内贴边、帧高）统一改造；`admin-web` 原语补齐缺失的上限与滚动；业务弹窗移除 `85vh`/`90vh`/`80vh`/`calc(100vh-2rem)` 覆盖；手写 `fixed inset-0` 浮层迁移原语或对齐同一有效视口帧契约** | 放弃「逐个业务弹窗维护各自最大高度」：契约分散且当前已存在大量静态覆盖与遗漏（`admin-web` 原语无上限、业务弹窗 4 处 `85vh`、`agent-web` 7+ 处 `85vh`/`90vh`/`80vh`、大量手写浮层 `90vh`/`80vh`/`70vh`）；放弃「仅替换 `100vh` 为 `100dvh`」：`85vh`/`90vh` 在移动工具栏展开时仍超出可用区，手写浮层仍用未收缩 Layout Viewport 定位；放弃「弹窗超出则整页滚动」：背景页面会被滚走且底部按钮仍可能不可达 |
| TD6 | 静态比例 `vh` 的收敛与豁免边界 | **浮层外层与内层比例分区一律禁止静态 `<n>vh`（`100vh`、`90vh`、`85vh`、`80vh`、`70vh`、`65vh`、`50vh`、`45vh` 等）**，内层换算为 `calc(var(--app-viewport-height) * ratio)`（可叠加固定像素 `min()/max()`）；固定像素上限的局部小块（`max-h-40`/`max-h-64` 等）与横向 `vw` 不在范围 | 放弃「只收敛 `100vh`、保留 `85vh`/`90vh`」：移动工具栏展开时可用区常仅完整屏高 80%–85%，静态 `90vh`/`85vh` 依然裁切底部按钮；放弃「全局禁用所有 `vh` 但逐个豁免业务弹窗」：豁免清单会持续腐化，统一由原语与比例 utility 收口；放弃「连固定像素小块也改比例」：小日志块/标签区与视口无关，改动无收益且可能破坏既有视觉 |
| TD7 | 静态守卫与防回归 | **L1 静态守卫全局拦截 `h-screen` / `min-h-screen` / `max-h-screen` 与任意静态 `<n>vh`**（含 Tailwind 任意值、内联 style、手写 CSS、`calc(...vh)` 与测试夹具），唯一白名单为视口基础层 CSS 中 `--app-viewport-height: 100vh` 默认回退单条声明（路径级 + 规则级白名单）；同时校验两应用 `DialogContent` / `SheetContent` 具备帧定位与动态最大高度契约 | 放弃「仅靠 Code Review」：类名/比例回归成本低、隐蔽性强；放弃「只靠 E2E」：移动端浏览器工具栏与键盘场景难以在 CI 稳定复现，需静态守卫 + 真实浏览器 + 真机验证组合；放弃「给旧断言留白名单」：既有单测断言 `max-h-[85vh]` 等旧值必须随契约更新而非豁免 |
| TD8 | 安全区适配方案 | **声明 `viewport-fit=cover` 并消费 `env(safe-area-inset-*)`；底部导航用最小高度 + 安全区 padding；独立/全屏模式顶部避让；浮层安全边距叠加** | 放弃「不声明 `viewport-fit=cover`」：安全区变量在刘海屏上可能恒为 `0`，现有 `env()` 写法形同虚设；放弃「固定高度并内加 padding」：安全区会压缩导航项触控高度，违反 ≥ `44px` 标准 |
| TD9 | 管理后台纳入范围 | **`admin-web` 主布局外壳 + 基础弹窗/抽屉原语 + 全部业务弹窗纳入统一口径**，保持桌面两栏与既有弹窗宽度不变 | 放弃「只改前台工作台」：与 PRD §3.2 功能点 5 / §3.6 一致性矛盾，且管理后台原语缺失真实存在（无 `max-h`/滚动、4 个业务弹窗 `85vh`） |

### 5.2 依赖约束

| 约束类别 | 约束说明 |
|---|---|
| 样式能力基线 | 依赖 Tailwind CSS v4、CSS 自定义属性与 `@supports (height: 100dvh)`；目标移动浏览器（iOS Safari 15.4+、Android Chrome 108+）原生支持 `dvh`，旧浏览器通过基础层 `100vh` 默认值退化；不得引入新的 polyfill 或第三方视口库 |
| 旧浏览器回退写法约束 | **禁止**在同一 `:root` 规则连续声明同名 `--app-viewport-height`（后者会覆盖前者）；默认值必须以 `@supports (height: 100dvh)` 条件升级，或消费侧以基础层 utility 统一回退；唯一 `100vh` 默认声明只存在于视口基础层并纳入守卫路径白名单 |
| 浏览器能力差异 | `interactive-widget=resizes-content` 仅 Chromium 系生效，Safari/Firefox 忽略且无副作用；`visualViewport`（`height`/`offsetTop`/`scale`）在目标移动浏览器可用，缺失时静默回退；`env(safe-area-inset-*)` 依赖 `viewport-fit=cover` |
| 现有 UI/UX 规范 | 遵守 `docs/engineering/ui-ux-standards.md`：移动端 `< 768px` 4 项底部导航唯一性、触控高度 ≥ `44px`、零横向溢出、禁止 `< 12px` 字号；**实现期需同步把该文档 §4.1 Mermaid 架构图中的 `(100vw × 100vh)` 历史口径更新为动态可用区表述**；遵守 `docs/engineering/frontend-rules.md`：Tailwind v4、轮询零卸载、布局与溢出防御 |
| 现有业务逻辑约束 | 不改变 `HOME_OVERVIEW` 单一轮询、`WorkspaceContextSyncBridge` 包裹加载/错误 early-return 分支、设置页聚合加载等既有约束；只调整外壳与高度呈现，不改动数据流 |
| 浮层原语现状约束 | `admin-web` `DialogContent` 当前无 `max-h`/`overflow-y-auto`，需补齐；两应用 `SheetContent` 当前使用 `fixed inset-y-0 h-full`，需切换为有效视口帧（`top` 用偏移变量 + `height` 用有效高度）；任何直接写 `fixed` 浮层内容层的实现都必须消费帧变量，backdrop 可保留 `fixed inset-0` |
| 根级滚动锁定约束 | 移动端键盘覆盖模式下 `offsetTop` 补偿依赖根级不滚动；需约束 `html`/`body` 纵向滚动与内容区滚动容器（`min-h-0`、独立 `overflow-y-auto`），防止重聚焦输入时窗口滚动导致外壳/浮层偏移 |
| 测试夹具与断言一致性 | 静态守卫扫描测试夹具，布局模拟容器须同步改用动态视口高度写法；既有断言 `max-h-[85vh]` / `max-h-[70vh]` 等静态类名的单元测试必须更新为动态契约断言，不得为旧值开豁免 |
| 预览仿真边界 | `AppPreview` 的「桌面 / 平板 / 手机」视口仿真作用于被预览目标应用，不属于本应用外壳；不得因动态视口改造改变预览框尺寸语义 |
| 文档规范同步 | 实现期同步更新 `docs/engineering/frontend-rules.md` 或 `docs/engineering/ui-ux-standards.md` 中关于全屏容器、浮层与视口比例分区高度约束的规范条目，并更新 §4.1 历史 `100vh` 图示；领域模型文档**不修改** |
| 构建与契约校验 | 必须保持 `graphql:check`、`tsc -b`、lint 与前端测试通过；本需求不触碰 GraphQL/OpenAPI 契约文件 |

---

## 6. 非功能需求

### 6.1 性能与渲染稳定性

| 维度 | 要求 | 设计保障 |
|---|---|---|
| 视口变化开销 | 工具栏展开/收起、旋屏、键盘动画期间无明显掉帧或布局抖动 | 根级单一监听入口；事件通过 rAF 合并；`height` 与 `offsetTop` 同帧批次写入，仅数值变化时写 CSS 变量；不触发 React 状态更新与整树重渲染 |
| 监听数量 | 全局监听器 O(1)，不随页面/组件数量增长 | 效果层统一在应用根提供，业务页面与手写浮层不得自行注册 `resize` / `visualViewport` 监听 |
| 首屏稳定性 | 首屏渲染即使用 `100dvh`（旧浏览器 `100vh`）默认值，不因等待 JS 高度同步而出现高度闪烁 | 样式表默认值 + `@supports` 先行；JS 仅在键盘覆盖场景补充高度与偏移覆盖值 |
| 滚动性能 | 移动端主页面文档级无纵向滚动，滚动仅发生在内容区/浮层内部 | 有效视口帧外壳与浮层定位；内容区独立滚动容器；根级滚动锁定；避免 `offsetTop` 累积偏移 |
| 浮层数量影响 | 多个浮层/手写浮层并存或切换时性能无可见退化 | 浮层统一消费 CSS 变量与有效视口帧，无逐浮层监听器与额外状态更新 |

### 6.2 安全与隐私

- 无鉴权、权限、多租户隔离或接口变更；不新增网络请求与第三方脚本。
- 不采集、不存储、不上报视口尺寸、设备安全区、键盘状态、`offsetTop` 或用户输入信息；不新增 Cookie / 本地存储。
- 不弱化既有 CSP/安全头；`viewport-fit=cover` 与 `interactive-widget` 仅影响视口呈现，不引入脚本注入或跨域能力。

### 6.3 可观测性

- 本需求不新增服务端日志、指标、追踪 span 或前端遥测；不改变既有日志规范（`contracts/observability.md`）。
- 前端不引入 `console.*` 调试输出；若同步器需要在开发态诊断，沿用既有前端日志出口并遵循脱敏与静默生产口径。
- 验收以自动化布局断言与真机人工验证为准，不依赖线上埋点。

### 6.4 可访问性与兼容性

- 底部导航项、输入区发送/停止、弹窗底部操作、抽屉底部审批触控高度不低于 `44px`；安全区不压缩触控区域。
- 键盘弹出时焦点输入框与输入区保持可见，不因收缩被遮挡；弹窗/抽屉内容不被裁切；手写浮层迁移原语后获得一致的关闭入口、焦点与 ESC 可访问性。
- 兼容范围：iOS Safari、Android Chrome 等主流移动浏览器（含地址栏展开/收起、刘海屏/手势条设备、独立应用模式）以及桌面 Chrome/Safari/Firefox/Edge；旧浏览器优雅退化，无脚本错误。
- 无障碍语义与现有 `aria-label`、`role` 不变；仅调整容器高度、浮层层级结构与溢出边界。

---

## 7. 项目结构

> 本节只描述受影响的模块边界与依赖方向，不展开文件级改动清单。

```mermaid
flowchart LR
    subgraph Entry["HTML 入口层"]
        HTML["agent-web / admin-web 入口<br/>viewport 元信息 + 根级滚动锁定"]
    end

    subgraph Foundation["视口基础层"]
        CSS["全局样式<br/>@supports 默认值 + 高度/偏移/比例/帧 utility"]
        SYNC["ViewportHeightSync 根级同步<br/>height + offsetTop"]
    end

    subgraph Apps["应用外壳（两应用）"]
        AgentLayout["agent-web MainLayout<br/>移动单列 / 桌面三栏 / 加载与错误态"]
        Nav["导航轨 / 侧栏 / 底部导航"]
        AdminLayout["admin-web AdminLayout"]
    end

    subgraph Surfaces["浮层与输入带（两应用）"]
        Frame["有效视口帧（Portal 内容层）"]
        BaseOverlay["基础弹窗 / 抽屉 / 底部弹层原语<br/>DialogContent · SheetContent"]
        BizDialogs["业务弹窗<br/>移除静态 max-h 覆盖"]
        Manual["手写 fixed inset-0 浮层<br/>迁移原语或对齐帧契约"]
        Fractions["内层比例分区 / 滚动区<br/>calc(var * ratio)"]
        BottomBands["会话输入区 · 底部导航安全区 · 底部操作区"]
    end

    subgraph Guards["规范与测试"]
        Rule["前端规范 + UI/UX §4.1 口径更新"]
        Guard["静态守卫<br/>screen 家族 + 全部静态 vh"]
        LayoutTests["单元 + 浏览器布局测试<br/>含 fixed 浮层与视觉视口变量注入"]
    end

    HTML --> CSS
    CSS --> SYNC
    CSS --> AgentLayout
    CSS --> AdminLayout
    CSS --> Frame
    Frame --> BaseOverlay
    BaseOverlay --> BizDialogs
    BaseOverlay --> Fractions
    Frame --> Manual
    Manual --> Fractions
    AgentLayout --> Nav
    AgentLayout --> BottomBands
    BaseOverlay --> BottomBands
    Rule --> Guard
    LayoutTests --> AgentLayout
    LayoutTests --> BaseOverlay
    LayoutTests --> Manual
```

**模块依赖方向**

- 应用外壳、基础浮层、手写浮层、底部输入带、比例分区与安全区带**只消费**视口基础层的高度/偏移契约与 utility，不反向依赖具体业务页面。
- 业务弹窗只依赖基础浮层原语，不直接关心视口高度计算、`offsetTop` 与键盘校正细节；手写浮层迁移优先复用原语，确需保留时也只消费有效视口帧与比例 utility。
- 视口同步器位于根级，不依赖任何业务 Store、GraphQL 或路由状态。
- `agent-web` 与 `admin-web` 各自独立打包，遵循同一高度/浮层/守卫口径；不跨应用共享运行时代码之外的新增依赖。

---

## 8. 测试策略

> 本节只定义分层验证口径，不展开测试矩阵、用例清单或文件级落点（由下游「实现方案」节点负责）。

| 防线 | 关注点 |
|---|---|
| L1 静态守卫 | **全局禁止**：`h-screen` / `min-h-screen` / `max-h-screen` 与**任意静态 `<n>vh`**（正则覆盖 `100vh` 及 `90vh`/`85vh`/`80vh`/`70vh`/`65vh`/`50vh`/`45vh` 等，含 Tailwind 任意值、内联 style、手写 CSS、`calc(...vh)` 与测试夹具）；**唯一白名单**为视口基础层 CSS 中面向旧浏览器的 `--app-viewport-height: 100vh` 默认回退声明（路径级 + 规则级白名单，新增豁免需显式登记理由并评审）。同时校验：`:root` 默认值使用 `@supports (height: 100dvh)` 升级、两应用 `DialogContent`/`SheetContent` 具备有效视口帧与动态最大高度契约、`viewport` 元信息包含 `viewport-fit=cover` 与 `interactive-widget=resizes-content`；既有断言旧 `max-h` 类名的测试须同步改为动态契约断言 |
| L2 单元测试（jsdom） | 软键盘校正判定与输出逻辑：桌面环境不覆盖、双指缩放不覆盖、移动端可视高度显著收缩时同时写入 height 与 offsetTop、`visualViewport` `scroll`/`resize` 更新 offsetTop、键盘收起/旋屏/卸载清除两项覆盖并恢复默认；监听仅注册一处且正确解绑；数值未变化不重复写入 CSS 变量；默认 `@supports` 回退语义可在样式层校验 |
| L2 真实浏览器布局测试（Vitest Browser Mode） | 真实 Chromium 下覆盖两应用：移动视口（含窄屏/矮屏）外壳高度等于当前视口高度、底部导航/输入区/底部操作按钮落于视口内、无横向溢出、文档级无多余纵向滚动；**所有浮层类别**（基础弹窗、业务弹窗、侧边/全屏抽屉、底部弹层、手写 `fixed inset-0` 浮层、命令面板、图片预览）在可用区内完整呈现、超长内容仅内部滚动、底部与关闭按钮可点击；`admin-web` 弹窗/抽屉同样验证；通过根级注入 `--app-viewport-height` / `--app-viewport-offset-top` 模拟软键盘覆盖与偏移场景，断言 `fixed` 弹窗居中、抽屉底部审批按钮与外壳顶部/底部对齐有效视口帧；改变视口高度（模拟工具栏展开/收起与旋屏）后布局即时跟随；内层比例分区随有效高度等比变化；桌面与平板视口回归 |
| L3 后端 API 集成测试 | 不适用（无后端接口、权限与数据变更） |
| L4 全栈 E2E | 原则上不新增；核心路径已由 L2 真实浏览器布局测试覆盖，避免为静态布局问题引入重型全栈用例 |
| 真机 / 人工验收 | 在 iOS Safari 与 Android Chrome 真机验证地址栏/底部工具栏展开收起、软键盘弹出/收起（含 iOS 覆盖模式产生 `offsetTop` 时外壳、居中弹窗、侧边抽屉与底部弹层位置）、刘海屏/手势条安全区、横竖屏旋转与两应用弹窗底部可达性 |

---

## 9. 验收标准

- [ ] **统一动态高度口径**：`agent-web` 与 `admin-web` 全屏外壳、全屏加载/错误态、一级导航轨、二级侧栏、主布局，以及所有弹窗/抽屉/浮层不再使用静态 `100vh` / `h-screen` 类全屏高度；统一使用 `--app-viewport-height` 动态契约与有效视口帧，旧浏览器通过视口基础层 `@supports` 回退到 `100vh`。
- [ ] **静态比例 `vh` 全局收敛**：业务代码、样式、内联样式与测试夹具中不再存在静态 `<n>vh`（含 `85vh`、`90vh`、`80vh`、`70vh`、`65vh`、`50vh`、`45vh` 等）；浮层内层比例分区/滚动区统一换算为基于有效视口高度的表达式并保留必要固定像素上下限；固定像素上限的局部小块与横向 `vw` 用法不受影响；唯一允许的静态 `100vh` 为视口基础层旧浏览器回退声明（路径级白名单）。
- [ ] **浮层外层高度与定位契约全量落地（两应用）**：基础弹窗原语在两应用均具备动态最大高度、内部滚动与有效视口帧定位（`admin-web` 补齐缺失约束）；侧边/全屏抽屉使用有效视口帧高度与顶部偏移而非 `inset-y-0 h-full`；全部业务弹窗移除 `85vh`/`90vh`/`80vh`/`calc(100vh-2rem)` 覆盖；手写 `fixed inset-0` 浮层（新建会话、会话交接、创建工作组、Issue 会话、模式/模型选择、网关、目录选择、设置手写弹窗、命令面板、图片预览等）迁移到原语或对齐有效视口帧与动态上限契约；超长内容仅浮层内部滚动，底部操作区与关闭/审批按钮可滚动到达、可点击。
- [ ] **移动端主要页面完整可见**：在地址栏与底部工具栏展开时，概览、待办、会话列表、会话详情、工作流列表/详情、设置、Bots 列表/Bot 会话页面的底部导航、会话输入区、节点抽屉底部操作区与页面底部操作按钮完整可见、可操作，不被浏览器工具栏裁切。
- [ ] **动态切换与旋屏**：工具栏展开/收起与横竖屏旋转后，外壳与内容区高度自动重新适配，不出现空白带、内容截断、横向溢出或文档级多余纵向滚动。
- [ ] **安全区闭环**：入口 HTML 声明 `viewport-fit=cover`，底部导航、会话输入区、底部弹层/抽屉与侧边抽屉页脚在带手势条设备上避让底部安全区；底部导航触控高度不低于 `44px`；独立应用模式下顶部内容避让状态栏安全区；浮层安全边距叠加生效。
- [ ] **软键盘与 `offsetTop` 闭环**：iOS Safari 与 Android Chrome 上软键盘弹出后，会话输入区完整可见且可输入、发送与停止生成；iOS 覆盖模式下根级滚动锁定、同步器同时输出 `--app-viewport-height` 与 `--app-viewport-offset-top`，居中弹窗、侧边/全屏抽屉与底部弹层内容层及移动端外壳对齐有效视口帧，抽屉底部审批按钮与弹窗操作区不被键盘遮挡；键盘收起后布局与偏移恢复；键盘弹出不引发页面明显跳动、横向溢出或整树重渲染抖动。
- [ ] **桌面 / 平板 / 管理后台零回归**：桌面端三栏外壳、一级导航轨、二级侧栏、加载态、错误态与既有弹窗视觉/交互无回归；平板窄屏抽屉正常；`admin-web` 桌面两栏布局、移动端顶部栏/抽屉导航、全部业务弹窗与抽屉正常。
- [ ] **规范与校验通过**：前端布局/UI-UX 规范补充动态可用区高度与浮层约束并更新 §4.1 历史 `100vh` 图示；静态守卫覆盖 `h-screen` 家族与全部静态 `vh`（白名单限定视口基础层单一回退声明）；单元测试、真实浏览器布局测试（含两应用浮层与软键盘变量/偏移注入）、类型检查、lint 与构建全部通过；既有断言旧 `max-h` 的测试已同步更新；领域模型无变更说明已记录。
- [ ] **无业务副作用**：不改变任何 GraphQL/OpenAPI 契约、权限、租户隔离、计费、工作流状态机、页面信息架构与既有数据轮询策略。

---

## 10. 相关文档

- [[../../product/draft/20261227-mobile-dynamic-viewport-height.md]] — 产品需求文档（PRD）
- [[../frontend-rules.md]] — 前端开发规范（布局与溢出、测试分层）
- [[../frontend-testing-architecture.md]] — 前端分级测试架构
- [[../ui-ux-standards.md]] — UI/UX 设计规范（响应式与移动端极简核心；实现期同步 §4.1 历史 `100vh` 图示口径）
- [[../design/20261130-mobile-minimal-core-spec.md]] — 移动端极简核心规范
- [Deliay/z-agent-gear#924](https://github.com/Deliay/z-agent-gear/issues/924) — 需求来源 Issue
