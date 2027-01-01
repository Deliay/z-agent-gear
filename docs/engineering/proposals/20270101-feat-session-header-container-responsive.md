---
description: 工作流对话小窗口与窄容器下的会话标题栏自适应技术提案（Issue #945）：以容器实际可用宽度驱动离散布局档位，按优先级收纳会话标题栏与工作流顶部栏的操作和元信息，分屏/布局预设按容器宽度门控并保护偏好；无后端与契约变更
type: Permanent
---

# 工作流对话小窗口下的会话标题栏自适应 - 技术提案

**功能名称**：会话标题栏与工作流顶部栏按可用宽度自适应收纳
**关联 PRD**：[[../../product/draft/20270101-session-header-container-responsive.md]]
**关联 Issue**：[Deliay/z-agent-gear#945](https://github.com/Deliay/z-agent-gear/issues/945)
**技术提案版本**：v1.2（补充环境胶囊内层截断约束、1680px 满载空间核对与 Emoji/宽字形关注摘要保守估算）
**创建日期**：2027-01-01
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270101-session-header-container-responsive`
**领域模型影响**：无。本次仅为 `agent-web` 会话标题栏与工作流顶部栏的容器自适应呈现与操作收纳设计，不新增/修改领域概念、术语、上下文边界、聚合、状态机、权限、持久化字段、领域事件或对外契约；不修改 `docs/knowledges/domain/**`（理由见 PRD §六）。

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约结论是下游确认无需更新 `contracts/` 与契约测试的唯一输入口径。

## 1. 概述

### 1.1 背景

`agent-web` 中 `SessionHeader` 是会话页、Bot 对话、工作组成员会话与工作流节点会话抽屉共用的顶部标题栏，`WorkflowTopBar` 是工作流实例详情页顶部上下文栏。当前二者存在以下结构和交互事实，导致工作流节点对话抽屉与小窗口模式下出现拥挤、压缩和裁切：

- **布局档位完全依赖视口宽度**：`SessionHeader` 通过 `useIsMobile()`（视口 `< 768px`）与 Tailwind `md:hidden` / `md:flex` 切换移动端溢出菜单与桌面完整工具栏；`SessionView` 的 `wideEnoughForHorizontal` 使用 `window.matchMedia('(min-width: 1024px)')` 判断是否展示「左右分栏」与布局预设。当桌面视口 `≥ 1024px` 时，即使 `SessionSidePanel` 嵌入在最大宽度 `896px` 的右侧 `SheetContent` 中，或浏览器为 `768px–1200px` 的窄窗口，仍按完整桌面宽度渲染工具栏。
- **单行刚性占位叠加**：`SessionHeader` 根容器单行 `flex` 不换行；左侧标题在桌面宽度被强制 `md:min-w-[10rem]`，叠加 `shrink-0` 的状态徽标、分支胶囊（`max-w-36`）、环境胶囊（`max-w-60`）以及分叉/接力/认证等附加标识；右侧 `session-header-toolbar` 整体 `shrink-0`，平铺终端接管、终端、能力、应用预览、轮次快照、Git 变更、评审记录、分屏三态、实况跟随、四项布局预设、导出、分叉、交接、归档、继续、更多等十余个控件，整体最小宽度可超过 1000px。在 `≤ 896px` 的 drawers/窄窗口下必然挤压或被 `SheetContent` 的 `overflow-hidden` 裁切。
- **已有可复用的两套收纳形态但切换口径错误**：`SessionHeader` 已有移动端溢出菜单（`session-header-overflow`）与桌面完整工具栏（`session-header-toolbar`）两套 DOM，移动端菜单已承载大部分操作项（含角标、禁用、加载态）；但它们绑定在视口断点上，而非组件实际可用宽度。
- **工作流顶部栏同源问题**：`WorkflowTopBar` 同样为单行 `h-12 shrink-0` + 多个 `shrink-0` 状态胶囊（进度、待审批、最近节点状态、资源未释放、环境胶囊）与分段视图切换，窄桌面窗口下标题与状态胶囊偏挤。
- **既有契约与能力事实**：`SessionHeader` 的操作可见性全部由 props/会话状态/能力快照推导（`showFork`、`showHandoff`、`showContinue`、`showGitChanges`、`showReviewRecords`、`showAppPreview`、`showTerminal`、`showTakeover`、`readOnly`、`controllerOnline`、`hosted`、`isPtyCli` 等）；`SessionView` 持有 `splitMode` 偏好（localStorage 持久化）与 `effectiveSplitMode` 回落逻辑；环境信息已通过 `Popover` 展示控制器、Harness、cwd、worktreePath、创建时间（尚未展示 `worktreeBranch`）。
- **认证入口与来源标识的既有语义（必须保持）**：`SessionAuthPopover` 在 `authMethods` 非空且 `authRequired=true` 时是承载 `SessionAuthCard` 认证表单的唯一可交互触发器（现状移动端亦常驻顶栏），不能在菜单元数据或普通 `DropdownMenuItem` 中重建；`authRequired=false` 时为纯展示「已认证」徽标。「分叉自」（`forkedFromSessionId`）是只读 `<span>`（`session-forked-from`），不存在跳转回调，源会话不可读时展示「分叉自 会话」；仅「接力自」（`handedOffFromSessionId`）是可点击按钮并具备既有 `onOpenHandedOffFrom` 跳转回调。

本次修复不需要新增后端接口、GraphQL 字段、持久化数据或跨上下文协议，只需在 `agent-web` 呈现层建立「容器宽度 → 离散布局档位」的统一模型并调整标题栏/顶部栏的渲染与入口编排。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 容器宽度驱动的离散档位 | 会话标题栏根据其所在容器（`SessionView` 根容器）实际宽度解析 `wide` / `compact` / `narrow` 三档（阈值 `1024px` / `640px`）；主舞台宽度 ≥1024px 的会话页与 `≤896px` 侧边抽屉呈现不同档位（标准 1280px 视口展开 56px Rail + 280px Context Panel 时主舞台约 944px，按容器口径归入 compact 属预期） |
| G2 | 标题与核心操作优先 | 所有档位标题均 `min-w-0 flex-1 truncate`（移除 `md:min-w-[10rem]` 刚性最小宽度）；始终保留标题、主状态徽标、「未登录」交互认证入口与「更多操作」入口；「继续」在中档常驻顶栏、窄档作为菜单顶部独立置顶主操作；不产生横向溢出或重叠 |
| G3 | 次要操作与元信息不丢失 | 中/窄档将次要工具按既有移动端溢出菜单语义收纳进分组菜单，保留角标、禁用原因、加载态与中文名称；分屏（仅会话/上下分栏/实况跟随）在 compact/narrow 均唯一落在菜单；环境信息中档用顶栏紧凑图标、窄档用菜单打开独立受控面板，并补齐分支信息展示；「接力自」保持可跳转，「分叉自」保持只读来源信息 |
| G4 | 分屏与预设按容器宽度门控 | `wideEnoughForHorizontal` 改由容器宽度 `≥1024px` 派生；容器不足时隐藏左右分栏与布局预设，`effectiveSplitMode` 自动回落 `vertical` 且不写回偏好；容器恢复后自动还原 |
| G5 | 工作流顶部栏同口径适配 | `WorkflowTopBar` 复用同一容器档位模型：核心名称/进度/待审批保留，「实例资源」入口与计数角标全档可达，次要状态与环境入口图标化或收纳，桌面窄容器保留视图切换、移动端维持仅列表视图，窄档无溢出且警示仍可达 |
| G6 | 零后端与零契约变更 | 不修改 GraphQL/OpenAPI/事件/错误码/鉴权/数据库/缓存；不新增请求、轮询或依赖；既有宽屏桌面与移动端行为、能力门控与只读规则零回归 |

### 1.3 范围

**在范围**

- `agent-web` 呈现与交互层：
  - 通用「容器宽度 → 离散布局档位」派生能力（基于 `ResizeObserver` 的容器测量与纯函数档位解析，含无 `ResizeObserver` 环境与测试环境的稳定回退）。
  - `SessionView` 容器测量与档位向下传递；`wideEnoughForHorizontal` 来源从视口媒体查询切换为容器宽度；`SessionHeader` 三档布局、标题弹性截断、右侧工具栏收纳与既有溢出菜单分组扩展。
  - 会话标题栏元信息收纳：中档环境信息收敛为顶栏紧凑图标入口（复用既有 Popover）；窄档通过菜单打开独立受控环境信息面板；两处均补齐分支展示。分叉自只读来源信息与接力自跳转入口在窄空间下进入菜单；「未登录」交互认证入口三档常驻顶栏；认证状态、归档、终端接管中、需要关注等状态标识的优先级收敛。
  - `WorkflowTopBar` 的容器档位适配与次要信息/操作收纳（保持实例名称、进度、待审批优先；「实例资源」入口与计数角标全档可达；桌面窄容器保留视图切换、移动端仅列表视图；资源未释放警示可达）。
  - `SessionSidePanel` 外层抽屉头在窄档下对「独立页面打开」入口做图标化/紧凑化，避免挤压节点标题（保持可访问名称）。
  - 会话共享入口（普通会话页、Bot 对话页、工作组成员会话、工作流节点抽屉）统一继承容器档位行为；移动端既有 `useIsMobile()` 语义保留。
- 前端 L1/L2 静态守卫、单元测试与真实浏览器布局测试边界界定（测试矩阵由下游实现方案展开）。
- 明确 `docs/knowledges/domain` 无影响的结论并随 PR 说明。

**不在范围**

- 任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动清单（下游「实现方案」节点负责）。
- `agent-api` / `controller-api` / `cloud-controller` / `admin-api` 与 `contracts/` 任何变更；不新增 GraphQL/OpenAPI 字段、Socket.IO/SSE 事件、错误码、持久化集合、Redis key 或通知类型。
- 会话业务语义、状态机、权限/只读判定、能力门控、分屏持久化格式与默认值、终端/接管/评审/Git 变更/应用预览等能力本身的行为变更。
- 工作流实例详情页其他区域（画布、节点树、实例资源抽屉、节点详情抽屉）与工作组成员/工作流详情业务布局重构。
- 新建独立的响应式偏好设置、跨设备偏好同步或用户可配置的断点。
- 全局设计 Token、字体尺度、颜色主题改造；不修改 UI/UX 规范既有口径。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["agent-web 呈现层（本次唯一变更域）"]
        ROOT["SessionView 根容器<br/>containerType: inline-size 语义宿主<br/>实际可用宽度测量"]
        WFROOT["Workflow 实例详情容器<br/>（复用同一容器测量原语）"]
        HRES["useContainerLayout 离散档位解析<br/>纯函数 resolveLayoutTier(width)<br/>wide ≥1024 / compact ≥640 / narrow <640<br/>allowHorizontal = width ≥1024"]
        HOOK["useElementWidth / ResizeObserver 适配器<br/>rAF 合批 · 仅跨阈值时 setState<br/>卸载清理 · 无 RO 时视口回退"]
        SH["SessionHeader<br/>layout: wide | compact | narrow<br/>标题弹性截断 + 按档位渲染工具栏/菜单"]
        SM["SessionHeader 操作模型<br/>既有 props/能力/状态门控保持不变<br/>派生可见操作 + 优先级分组"]
        OV["更多操作菜单<br/>置顶继续（仅窄档）/ 元信息与来源 / 辅助操作 / 分屏与实况 / 会话级操作<br/>沿用 DropdownMenu 与中文文案"]
        ENV["环境信息入口<br/>既有字段 + 分支<br/>compact 顶栏图标 Popover / narrow 菜单触发受控面板"]
        AUTH["认证入口<br/>SessionAuthPopover 受控交互<br/>宽/中/窄三档常驻顶栏"]
        SV["SessionView 布局决策<br/>effectiveSplitMode<br/>containerAllowHorizontal<br/>split 偏好不写回"]
        WT["WorkflowTopBar<br/>复用容器档位<br/>名称/进度/待审批优先<br/>次要信息图标化/入菜单"]
        SP["SessionSidePanel 抽屉头<br/>窄档独立页面入口图标化"]
        MOBILE["既有 useIsMobile()<br/>仅保留设备形态/导航语义<br/>返回、移动评审全屏、移动精简分屏"]
    end

    subgraph Backend["既有后端与契约（不改动）"]
        GQL["agent-api GraphQL<br/>contracts/*.graphql"]
        DB[("MongoDB / Redis")]
    end

    ROOT --> HOOK --> HRES
    WFROOT --> HOOK
    HRES -->|"layout"| SH
    HRES -->|"allowHorizontal"| SV
    HRES -->|"layout"| WT
    HRES -->|"compact"| SP
    SM --> SH
    SH --> OV
    SH --> ENV
    SM --> AUTH
    SH --> AUTH
    SH -.->|"既有会话查询/SSE/缓存"| GQL
    SV --> SH
    MOBILE --> SH
    GQL --> DB
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端框架 | React 19 + TypeScript（strict）+ Vite | 既有技术栈，不新增依赖 |
| 样式 | Tailwind CSS v4 + 既有 OKLCH 语义 Token | 沿用既有样式体系；容器宽度档位以离散类/属性切换，不引入新设计 Token |
| 宽度观测 | 浏览器 `ResizeObserver` + `requestAnimationFrame` 合批 | 无新增第三方库；不可用环境回退到既有视口断点，保证测试/旧环境可用 |
| 组件基座 | 既有 `DropdownMenu`、`Popover`、`Button`、`Tooltip` 语义 | 复用既有移动端溢出菜单与桌面更多菜单实现模式，不新建菜单体系 |
| 状态与数据 | Apollo Client v4、既有会话/工作流查询与本地布局偏好 | 不新增查询、字段、缓存键或持久化项 |
| 后端 | Node.js + Express + GraphQL Yoga + Mongoose | 不改动 |
| 测试 | Vitest `unit`（jsdom）+ `browser`（Vitest Browser Mode / Chromium） | 档位纯函数用 unit；真实容器宽度与溢出用 browser；分层见 §8 |

### 2.3 模块划分

```mermaid
flowchart LR
    MEASURE["容器测量适配器<br/>ResizeObserver 合批与回退"] --> RESOLVE["档位解析纯函数<br/>解析 layout / allowHorizontal"]
    RESOLVE --> HEADER["会话标题栏模块<br/>三档呈现与截断"]
    RESOLVE --> SPLIT["会话布局决策模块<br/>左右分屏回落与恢复"]
    RESOLVE --> TOPBAR["工作流顶部栏模块<br/>核心信息与次要收纳"]
    RESOLVE --> PANEL["节点抽屉头模块<br/>窄档入口紧凑化"]
    HEADER --> ACTIONS["操作可见性与优先级模型<br/>复用既有门控"]
    ACTIONS --> MENU["分组溢出菜单<br/>中文名称/角标/禁用/加载态"]
    HEADER --> ENV["环境信息入口<br/>compact 顶栏图标 / narrow 受控面板 + 分支展示"]
    SPLIT --> HDRPROP["标题栏宽度门控<br/>allowHorizontal"]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 容器测量适配器 | 观测 `SessionView` 根容器 / 工作流详情容器的实际布局宽度，向订阅者提供当前宽度或档位 | `ResizeObserver` 只读宽高；rAF 合批；组件卸载断开观察；`ResizeObserver` 缺失时回退既有视口断点；不读取 `visualViewport`、不写根级视口变量 |
| 档位解析纯函数 | 将宽度解析为 `wide` / `compact` / `narrow` 与 `allowHorizontal` 布尔值 | 常量阈值 `1024` / `640`；边界值属于更高档（`>=1024` 为 wide；`&lt;640` 为 narrow）；纯函数便于 jsdom 单测与边界断言 |
| 会话标题栏模块 | 按档位渲染标题左侧信息簇与右侧操作区；标题单行截断 | 移除标题 `md:min-w-[10rem]`；左簇 `min-w-0 flex-1`，标题 `min-w-0 flex-1 truncate`；右簇仅保留当前档位必要控件且 `shrink-0`；不产生横向溢出 |
| 操作可见性与优先级模型 | 保持既有 props/能力/状态门控不变，按优先级把操作分配到常驻区、图标入口或溢出菜单 | 复用现有 `showFork` / `showHandoff` / `showContinue` / `showGitChanges` / `showReviewRecords` / `showTerminal` / `showTakeover` / `readOnly` / `controllerOnline` 等派生结果；不为收纳新增或放宽门控 |
| 分组溢出菜单 | 承载中/窄档的次要操作与元信息，保持与宽档工具栏一致的文案、角标、禁用原因与加载态 | 复用既有 `DropdownMenu` 结构与现有移动端菜单项语义；按「置顶继续（仅窄档）/ 元信息与来源 / 辅助操作 / 分屏与实况 / 会话级操作」分组；破坏性操作置底并用分隔线隔离；无可见项时不渲染空菜单 |
| 环境信息入口 | 宽档保留既有胶囊；中档收敛为顶栏紧凑图标；窄档由菜单触发独立受控信息面板；两处均补充分支信息 | 中档复用既有 `Popover` 与字段展示，图标入口带 `aria-label` 与 `title`；窄档由 `SessionHeader` 受控状态驱动独立可访问弹层/对话框（脱离 `DropdownMenu` 生命周期）；分支胶囊收起后信息仍可读取 |
| 认证入口 | 宽/中/窄三档保留「未登录」可交互认证触发器；「已认证」纯展示按档位收纳 | 复用既有 `SessionAuthPopover` 受控 Popover 与 `SessionAuthCard`；不放入 `DropdownMenu` 子节点，避免菜单关闭卸载触发器/浮层；菜单中不重复认证入口 |
| 会话布局决策模块 | 用容器宽度决定 `allowHorizontal` 与 `effectiveSplitMode`，保护既有分屏偏好 | `splitMode === 'horizontal' && !allowHorizontal` 时呈现 `vertical`；不调用偏好写入；宽度恢复后自动回到原偏好；不改变 `splitMode` 持久化 schema |
| 工作流顶部栏模块 | 工作流详情顶部栏按同一档位收敛次要状态与操作 | 名称 `min-w-0 flex-1 truncate`；进度与待审批始终保留；最近节点状态/环境/资源未释放等按档位图标化或入菜单；「实例资源」图标+计数角标全档可达；桌面窄容器保留紧凑视图切换，移动端继续由 `isMobile` 仅列表视图 |
| 节点抽屉头模块 | `SessionSidePanel` 外层抽屉头在窄档下压缩「独立页面打开」入口 | 节点标题 `min-w-0 truncate`；窄档入口图标化但保留可访问名称与跳转行为 |

## 3. API 契约设计

### 3.1 GraphQL schema

**结论：无增删改。** 本次仅在前端消费既有会话/工作流查询数据并调整呈现，不新增字段、类型、输入、枚举或前端 operation 选择集。

| 契约文件 | 既有类型 / 字段 | 本次消费口径 |
|---|---|---|
| `contracts/agent-session.graphql`（及会话相关契约） | 既有 `Session`（`title`、`status`、`controllerName`、`acpServerType`、`cwd`、`worktreePath`、`worktreeBranch`、`archived`、`runtimeKind`、`protocolMode`、`terminalTakeoverActive`、`tuiAttachAvailable`、`cliAttentionActive` 等）、`authMethods`、布局相关客户端状态 | 仅展示与门控，不新增字段、不修改查询；`worktreeBranch` 复用既有字段填入环境信息浮层/受控面板 |
| `contracts/workflow.graphql`（及工作流相关契约） | 既有 `WorkflowInstance` 名称、`nodes` 进度、`lastNodeStatus`、`resourceUnreleased`、控制器/工作目录、`workflowWorktreeBranch` 等 | 复用既有查询结果做顶部栏档位呈现与收纳，不新增字段 |
| `contracts/home.graphql` 等聚合读模型 | 既有字段 | 不涉及变更 |

**契约测试影响**：下游无需执行 GraphQL codegen 变更；只需确保既有 `graphql:check` 与 `build` 不因组件 props/类型调整而漂移。

### 3.2 OpenAPI / 内部接口

**结论：无增删改。** 不新增 REST 端点、内部服务接口或前后端参数；不修改控制器/工作流/会话服务端逻辑。

### 3.3 事件与错误码

**结论：无增删改。** 不新增或修改 Socket.IO / SSE 事件、事件载荷、通知类别、错误码与错误提示契约。标题栏档位切换是纯本地呈现状态，不触发任何事件广播或写操作。

### 3.4 鉴权与多租户边界

**结论：无变化。** 不修改认证、工作区可见性、只读判定与操作权限校验：

- 收纳后的每个操作入口继续使用原有可见性与禁用门控（如 `hosted` 隐藏控制器专属入口、`readOnly` 禁用/隐藏写操作、`controllerOnline === false` 禁用继续/应用预览等）；隐藏/展示只影响呈现位置，不放宽任何操作准入。
- 服务端仍为权限与只读的最终裁决面；本次不新增客户端信任边界或跨租户数据读取。
- 环境信息浮层/受控面板仅展示当前会话已授权的既有字段与分支字段，不扩大数据范围；认证入口复用既有 `SessionAuthPopover` 与权限口径，不新增或放宽认证流程。

## 4. 数据模型

### 4.1 数据库

无变更。不新增/修改 MongoDB 集合、字段、索引、迁移或种子数据。

### 4.2 缓存与本地状态

| 存储 | 现状 | 本次口径 |
|---|---|---|
| Redis / 服务端缓存 | 与本需求无关 | 不涉及 |
| Apollo Client 缓存 | 既有会话/工作流查询缓存 | 不新增查询/字段/缓存键；档位切换不触发额外请求 |
| 浏览器本地偏好（如 `split-prefs` / `workbench-layout`） | 持久化用户分屏与布局预设偏好 | 读取方式与 schema 不变；容器宽度不足时仅派生呈现回落，**不写回**偏好；空间恢复后自动按原偏好展示 |
| 组件本地呈现状态 | 现有菜单/浮层开关等 | 新增的仅为容器宽度/档位等临时呈现状态，不持久化、不跨设备同步 |

## 5. 技术实现方案

### 5.1 核心流程

```mermaid
sequenceDiagram
    participant U as 用户/浏览器
    participant R as SessionView 容器
    participant H as 容器测量与档位解析
    participant SH as SessionHeader
    participant SV as SessionView 布局决策
    participant WT as WorkflowTopBar

    U->>R: 打开节点抽屉 / 缩放窗口 / 拖动分屏
    R->>H: ResizeObserver 上报容器宽度
    H->>H: rAF 合批 + resolveLayoutTier(width)
    alt 档位或 allowHorizontal 未变化
        H-->>H: 不触发状态更新（避免逐像素重渲染）
    else 跨阈值
        H-->>SH: layout=wide|compact|narrow
        H-->>SV: allowHorizontal = width ≥ 1024
        H-->>WT: layout=wide|compact|narrow
        SV->>SV: effectiveSplitMode 回落 vertical（不写偏好）
        SH->>SH: 按档位渲染标题/核心操作/菜单入口
        U->>SH: 打开「更多操作」并选择操作
        SH-->>U: 执行既有回调/弹层，行为与宽档一致
        U->>SH: 拉宽容器跨过 1024px
        H-->>SV: allowHorizontal=true
        SV-->>U: 恢复既有 horizontal 偏好与布局预设入口
    end
```

### 5.2 关键设计点

#### 设计点 1：共享容器测量与离散档位模型

- **描述**：在 `SessionView` 根容器与工作流详情容器上建立统一的容器宽度观测，输出离散档位与 `allowHorizontal`，作为 `SessionHeader`、会话布局决策与 `WorkflowTopBar` 的单一事实来源。
- **技术细节**：
  - 档位解析为纯函数：`wide`（`width ≥ 1024`）、`compact`（`640 ≤ width < 1024`）、`narrow`（`width < 640`）；`allowHorizontal` 与 `wide` 同阈值。
  - 观测层以 `ResizeObserver` 读取实际布局宽度，使用 `requestAnimationFrame` 合批；仅当派生档位或布尔值发生变化时才更新状态/通知订阅者，避免窗口拖动时逐像素触发 React 重渲染。
  - 初始值优先取容器实测宽度；在 `ResizeObserver` 不可用或 SSR/测试环境回退到现有视口媒体查询断点（或组件直接传入 `layout` prop），保证既有测试与不支持环境行为稳定。
  - `SessionHeader` 接受可选 `layout` prop：由上层容器测量传入时以 prop 为准；未传入时保持向后兼容（视口断点推导），便于独立组件测试与组合使用。
  - `useIsMobile()` 仅继续承担设备形态与导航语义（移动端返回按钮、移动端评审全屏接管、移动端精简分屏等），不再作为标题栏宽窄或左右分屏能力的权威判断。
- **风险点**：若容器宽度在抽屉动画/布局过渡期间短暂为 0，需保持上一次有效档位或使用回退值，避免标题栏闪烁或短暂显示错误档位。

#### 设计点 2：标题栏档位与元素优先级矩阵

- **描述**：将 `SessionHeader` 的左侧信息簇与右侧操作区按「必须常驻 → 主操作 → 图标入口 → 溢出菜单」优先级分配，确保任何宽度下核心信息不被压缩。
- **技术细节**：
  - 根容器维持单行固定高度（既有 `h-[52px] / md:h-12`），不换行；左侧容器 `min-w-0 flex-1`，标题 `min-w-0 flex-1 truncate` 且移除桌面强制最小宽度；右侧操作区 `shrink-0` 且只包含当前档位允许的有限控件。
  - 元素优先级口径：

    | 元素 | wide | compact（640–1023） | narrow（<640） |
    |---|---|---|---|
    | 返回按钮（移动端） | 按移动端规则 | 按移动端规则 | 按移动端规则（保留） |
    | 会话标题 / 标题改名 | 常驻（弹性截断） | 常驻（弹性截断） | 常驻（弹性截断） |
    | 主状态徽标（含需要关注） | 常驻 | 常驻 | 常驻 |
    | 「未登录」交互认证入口（`authRequired=true`） | 常驻顶栏可交互 | 常驻顶栏可交互（不纳入菜单） | 常驻顶栏可交互（不纳入菜单） |
    | 已认证纯展示徽标（`authRequired=false`） | 常驻 | 收入「更多操作」元信息区 | 收入「更多操作」元信息区 |
    | 终端接管中徽标 | ≥1440px 完整徽标；<1440px 收入「更多操作」元信息区 | 紧凑图标（可访问名称 + 提示） | 紧凑图标（可访问名称 + 提示） |
    | 需要关注摘要文本（`cliAttentionMessage`） | 可完整单行展示时内联；超长时不截断、完整收入「更多操作」元信息区 | 展示截断 | 收入「更多操作」元信息区（主状态已显示「需要关注」） |
    | 已归档徽标 | ≥1440px 展示；<1440px 收入「更多操作」元信息区 | 收入「更多操作」元信息区 | 收入「更多操作」元信息区 |
    | 分支胶囊 | 展示（可收缩截断） | 收起（信息并入环境浮层） | 收起（信息并入受控环境信息面板） |
    | 环境信息 | 完整胶囊 + Popover | 顶栏紧凑图标 + Popover | 「更多操作」菜单入口 → 独立受控信息面板（顶栏不保留图标） |
    | 分叉自来源（`forkedFromSessionId`） | 只读徽标 | 「更多操作」元信息区只读文本 | 「更多操作」元信息区只读文本 |
    | 接力自来源（`handedOffFromSessionId`） | 可点击徽标 | 「更多操作」元信息区可点击跳转 | 「更多操作」元信息区可点击跳转 |
    | 托管模型徽标 / `botHeader` | 按现状展示 | 托管模型徽标收入元信息区；`botHeader` 保留左簇并允许截断 | 同左 |
    | 「继续」主操作（存在时） | 常驻顶栏 | 常驻顶栏（不入菜单） | 「更多操作」顶部独立置顶主操作（仅出现一次） |
    | 「更多操作」入口 | 常驻 | 常驻 | 常驻 |
    | 终端接管/终端/能力/应用预览/轮次快照/Git 变更/评审记录/分叉/交接/导出/归档 | 完整工具栏 | 收入「更多操作」 | 收入「更多操作」 |
    | 分屏三态（仅会话/上下分栏/实况跟随）与左右分栏 | 完整顶栏展示 | 仅会话、上下分栏、实况跟随收入「更多操作」；顶栏不保留分屏控件；左右分栏隐藏 | 仅「更多操作」菜单提供仅会话、上下分栏、实况跟随；左右分栏隐藏 |
    | 布局预设 | 完整顶栏展示 | 隐藏（菜单亦不出现） | 隐藏（菜单亦不出现） |
    | 登出/关闭/删除 | 既有更多菜单 | 「更多操作」分组底部 | 「更多操作」分组底部 |

  - 所有收纳项由同一份操作描述/可见性模型生成，避免宽档工具栏与菜单项出现条件、文案、角标、禁用原因不一致；同一档位下同一操作只渲染一个入口，不重复放入顶栏与菜单。
  - 宽档（容器 ≥ 1024px）承载全部左侧元信息与完整右侧工具栏时仍可能逼近边界：`1024–1103px` 使用 `density='dense'` 的图标-only 工具栏（次要文本按钮保留 `aria-label`/`title`，操作仍直接位于顶栏）；`≥1104px` 使用完整文本标签工具栏（收紧间距/内边距、接管按钮可见文本为「终端接管」且完整名称保留在 `aria-label`/`title`），不靠裁切关键胶囊换取 `scrollWidth - clientWidth <= 1`。标题保留可读最小宽度（`min-w-16` 且弹性截断），主状态与「未登录」认证入口单行且 `shrink-0`，分支胶囊保留最小可见宽度（`min-w-7`），环境胶囊外层不得 `overflow-hidden` 裁切按钮并保留最小可点击宽度（`w-24`/`min-w-24`，空间充足时展示控制器与 Harness），full 宽档包装层保持 `max-w-56`，按钮自身 `min-w-0 max-w-full`（非 full 档 `w-24`）、内部控制器/Harness 文本 `min-w-0 truncate` 约束在包装层宽度内，任意长度控制器名/Harness 均不溢出包装层；1680px full 档来源胶囊最大宽度收紧为 `max-w-32`（仍以 `title` 提供完整文本），保证长环境/长来源/长分支/已归档/终端接管中/最大可内联摘要同时满载时总宽度不超过 `main`；点击始终可打开含 `worktreeBranch` 及完整控制器/Harness 的环境信息浮层。
  - 宽档低优先级元信息采用离散 `wideMeta` 级别随容器宽度按阈值收纳（不新增档位/用户偏好）：`minimal`（`<1240px`）不内联需要关注摘要与分叉/接力来源，`attention`（`1240–1679px`）仅内联需要关注摘要、来源仍收纳，`full`（`≥1680px`）全部完整内联；被收纳项完整进入宽档桌面「更多操作」菜单（只读文本/可跳转来源/关注摘要保持原语义与可达性），避免把元信息压成 1–36px 碎片。
  - 宽档附加状态徽标（已归档、终端接管中等会加入左簇的徽标）采用离散 `wideStatus` 展示方式随容器宽度按阈值收纳：`menu`（`<1440px`）不内联、完整进入桌面「更多操作」元信息区（只读状态项，保留原语义），`inline`（`≥1440px`）在左簇内联展示；避免与主状态/认证/分支/环境胶囊争抢左簇宽度而越出 `main` 覆盖工具栏。该规则不改变档位/权限/操作入口，仅在宽档内部按空间分配状态徽标位置。
  - 宽档需要关注摘要必须完整可读：使用保守文本宽度估算判断是否可在单行内联宽度内完整展示，估算对 Emoji、变体选择符/ZWJ 组合与非 BMP 宽字形按 16px 保守放大（CJK 等宽字符 12px、窄字符 8.4px、空白 4.2px），超过阈值（估算宽度 > 108px）时不渲染内联节点（不使用 `truncate` 截断），而是把完整摘要放入桌面「更多操作」菜单（菜单项允许换行展示完整文本），确保不丢信息且可读；内联节点受 `max-w-36` 约束且必须满足 `scrollWidth <= clientWidth` 且不与相邻认证入口重叠。
  - 宽档真实浏览器验收除 `scrollWidth === clientWidth` 与 `main`/`toolbar` 容器矩形不相交外，还必须逐个子元素（含 `main` 全部后代元素）断言右边界不超过工具栏左边界，并对关键工具栏按钮做 `elementFromPoint` 中心命中与回调触发断言，防止左簇子元素不可见溢出覆盖操作区造成假通过；同时需覆盖 1680px full 档长 controllerName/harness、长分支/长来源、已归档/终端接管中与最大内联摘要的满载组合，以及 Emoji 关注摘要的超阈值入菜单与可内联不溢出。
  - 标准 1280px 视口展开 56px Activity Rail + 280px Context Panel 后主舞台约 944px，按容器口径落入 compact 属设计预期；宽档验收以侧栏收起或视口 ≥ 1440px（主舞台约 1104px）为准。
- **风险点**：若收纳后某操作缺少 `aria-label` 或提示文案，图标入口可访问性会退化；需对图标化入口统一补齐可访问名称与提示。

#### 设计点 3：「更多操作」菜单分组与信息可达

- **描述**：扩展现有移动端溢出菜单/桌面器更多菜单的内容模型，使其在 compact/narrow 档位成为统一操作入口，并保证元信息不丢失。
- **技术细节**：
  - 菜单内容顺序：
    - 顶部置顶主操作（仅 narrow 且 `showContinue` 时展示「继续」一次；compact 时「继续」留顶栏，不在菜单出现）。
    - ① 元信息与来源：仅 narrow 提供「环境信息」入口（compact 由顶栏紧凑图标承载，不在菜单重复）；「分叉自」只读来源文本；「接力自」可点击来源跳转；已认证/已归档等只读状态信息；需要关注摘要（按档位收纳时）；托管模型徽标（按档位收纳时）。
    - ② 辅助操作：终端接管、终端、能力清单、应用预览、轮次快照、Git 变更、评审记录、分叉、交接、导出、归档/取消归档。
    - ③ 分屏与实况：仅会话、上下分栏、已有分屏时的实况跟随切换；compact/narrow 均只在此处提供（中档顶栏不保留分屏控件）；左右分栏与布局预设仅在 wide 顶栏提供，不进入菜单。
    - ④ 会话级操作：登出、关闭、删除；破坏性操作与普通操作之间用分隔线隔离；不含「继续」。
  - 既有移动端菜单项与桌面工具栏项的 `data-testid` 命名模式分别保留，便于既有测试与新增浏览器测试稳定定位；同一档位下不重复渲染同名操作入口（避免交互歧义与重复触发）。
  - 菜单触发的元信息面板（仅窄档环境信息）不嵌套在 `DropdownMenu` 子树内：由 `SessionHeader` 的受控状态（如 `envInfoOpen`）在菜单关闭后渲染独立受控弹层/对话框（沿用既有可访问 Dialog 语义与同一环境字段集合），确保菜单卸载不影响面板存续与关闭；焦点管理与关闭后回焦遵循既有浮层模式。
  - 环境信息浮层/受控面板在既有字段（控制器、Harness、运行目录、Worktree、创建时间）基础上补充展示当前工作区分支（`worktreeBranch`）并可空值隐藏；compact 顶栏图标入口展开既有 `Popover`，narrow 菜单入口打开独立受控面板，二者字段集合一致。
  - 「接力自」收起时保留菜单元信息区入口并可触发既有 `onOpenHandedOffFrom` 跳转回调；「分叉自」仅为只读来源信息，无跳转回调，菜单中仅展示来源文本（源会话不可读时降级「分叉自 会话」），不新增任何跳转或权限行为。
  - 认证交互不进入菜单：`authRequired=true` 时 `SessionAuthPopover` 始终保留在顶栏（三档均可交互），复用其既有受控 Popover/键盘操作/认证表单生命周期；「已认证」纯展示徽标按档位收入元信息区时不承担任何交互。
- **风险点**：不同档位切换时若菜单处于展开状态，应确保菜单按既有行为关闭或平滑保留，不误触发菜单项回调；若窄档环境信息面板打开期间容器拉宽至 compact，应保持面板可关闭或平滑切换到顶栏图标 Popover 而不丢失当前查看内容。

#### 设计点 4：分屏与布局预设的容器门控及偏好保护

- **描述**：将 `SessionView` 的 `wideEnoughForHorizontal` 与布局预设展示条件由视口宽度切换为容器宽度，并保持偏好只读。
- **技术细节**：
  - `allowHorizontal` 由「会话容器宽度 ≥ 1024px」派生；`SessionHeader` 宽档顶栏的左右分栏入口与布局预设入口消费该值；compact/narrow 档的「更多操作」菜单只提供仅会话、上下分栏、实况跟随，不渲染左右分栏与布局预设（避免同档重复与不可用入口）。
  - 当既有偏好为 `horizontal` 且 `allowHorizontal=false` 时，`effectiveSplitMode` 派生为 `vertical`；用户仍可从「更多操作」菜单切换 `chat` / `vertical`、实况跟随；窗口拉宽跨过阈值时 `allowHorizontal=true` 自动恢复 `horizontal`，全程不调用偏好写入。
  - 容器变窄时布局预设入口隐藏，但已应用预设对应的布局结果保持既有偏好的呈现与回落逻辑，不重置预设。
- **风险点**：分屏区与标题栏共用容器宽度；需确保测量的是会话根容器实际内容宽度而非整屏宽度，且分屏拖动时不会引发档位抖动。

#### 设计点 5：工作流顶部栏与节点抽屉头同口径适配

- **描述**：`WorkflowTopBar` 与 `SessionSidePanel` 外层抽屉头复用同一档位模型，避免只修会话标题栏而残留窄窗口拥挤。
- **技术细节**：
  - `WorkflowTopBar`：实例名称改为 `min-w-0 flex-1 truncate`；重命名入口、完成进度、待人工审批胶囊始终优先；最近节点状态、环境胶囊、资源未释放提示在 compact/narrow 档位图标化或收入「更多操作」菜单，但资源未释放警示与待审批必须保持可识别、可触发（待审批永不收起；资源未释放以紧凑警示图标或菜单项保留且可打开实例资源抽屉）。
  - 「实例资源」按钮：wide 保留图标 + 文字 + 计数角标；compact/narrow 降级为图标按钮 + 计数角标（`aria-label` / `title` 体现「实例资源」及资源数量），点击仍打开实例资源抽屉，角标保留 `tabular-nums`，不因窄档丢失入口或计数。
  - 画布/列表视图切换：宽/中档保留分段控件；桌面窄容器保留紧凑图标切换或收入「更多操作」菜单，确保桌面窄窗口可切换；移动端继续由 `isMobile` 隐藏画布切换（`WorkflowInstancePage` 仅渲染列表视图），容器档位不改变移动端设备行为。
  - `SessionSidePanel` 外层抽屉头：节点名与状态徽标保留截断优先级；在窄档位将「独立页面打开」入口降级为带 `aria-label` / `title` 的图标按钮，宽档仍保留文字按钮。
- **风险点**：资源未释放警示与待审批属于风险/介入信号，收起时不能只显示无含义图标，需保留明确的警示语义和可达的详情入口；桌面窄容器与移动端必须区分 `isMobile` 与容器档位，避免移动端误开画布入口。

#### 设计点 6：溢出防御与可访问性

- **描述**：从布局纪律上消除同类「单行 flex 挤压/溢出」隐患。
- **技术细节**：
  - 行内文本节点统一 `min-w-0` + `truncate`；左侧信息簇允许收缩、右侧操作区按档位保持有限宽度；不依赖 `overflow-hidden` 掩盖布局溢出，容器自身在断言中应满足 `scrollWidth - clientWidth <= 1`。
  - 图标化入口保留 `aria-label`、`title`/提示浮层与键盘焦点可见性；菜单项使用既有 `DropdownMenu` 语义支持键盘导航、Esc 关闭与焦点返回；加载/禁用状态通过既有属性表达。
  - 严格遵循 `ui-ux-standards.md`：不使用 `<12px` 字号、不硬编码色值、数值角标使用 `tabular-nums`、交互文案使用简体中文。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 容器响应式实现 | JS 容器测量 + 离散档位（ResizeObserver + 纯函数解析） | 纯 CSS Container Queries（`@container`） | **A（JS 离散档位）**，样式层按档位渲染 | 标题栏需要按档位条件渲染不同菜单内容与操作分组、`SessionView` 需要 JS 布尔值处理左右分屏偏好回落；纯 CSS 需维护双份 DOM 与两套断点口径，且无法单独驱动偏好回落逻辑。离散档位只在跨阈值时更新，性能可控、测试可确定性注入 |
| 断点阈值 | 复用 `1024px` 左右分屏阈值 + 新增 `640px` 收纳阈值 | 新设一套标题栏专用阈值 | **复用/收敛为 `1024 / 640`** | `1024px` 已是左右分栏能力既有门禁，保持口径一致；`640px` 作为中/窄档分界与既有移动端精简宽度区隔；不引入更多阈值降低心智负担 |
| 设备形态判断 | 保留 `useIsMobile()` 判断导航/移动评审语义 + 独立容器档位 | 用容器档位替代 `useIsMobile()` | **保留并解耦两者** | 返回按钮、移动评审全屏、底部安全区等属于设备形态/交互模式，不应因桌面窄窗口误判为移动端；标题栏宽度只由容器档位决定 |
| 元信息收纳 | compact 环境信息收敛为顶栏图标 Popover + narrow 菜单触发独立受控面板；来源信息区分只读/可跳转 | 直接隐藏分支/环境信息 | **保留可达且区分语义** | 满足「信息不丢失」；分支与来源信息对工作流会话有排查价值；「分叉自」代码为只读展示不虚构跳转，「接力自」保持既有跳转 |
| 菜单触发浮层/认证承载 | 顶栏常驻受控 `SessionAuthPopover`（不可收入菜单）+ 窄档环境信息由受控状态驱动独立 Dialog/受控弹层 | 在 `DropdownMenu` 子节点内嵌 Popover/认证表单 | **脱离菜单生命周期的受控承载** | `DropdownMenu` 关闭会卸载菜单子树，导致认证表单/环境信息无法交互或内容丢失；受控承载保证焦点、存续与零回归 |
| 分屏偏好回落 | 仅派生 `effectiveSplitMode=vertical`，不改写持久化偏好 | 容器不足时把偏好改为 `vertical` 并持久化 | **仅派生回落** | 保护用户宽屏偏好，拉宽后自动恢复；避免窗口临时缩放造成偏好静默破坏 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `ResizeObserver` API | 现代浏览器均支持；缺失/测试环境回退视口断点，不阻断渲染 |
| 依赖 | 既有 `DropdownMenu` / `Popover` / 布局偏好存储 | 复用既有组件与状态，不新增 UI 库与持久化 schema |
| 依赖 | 既有会话/工作流查询数据 | 不新增字段/请求；分支信息复用既有 `worktreeBranch` 等字段 |
| 约束 | 零契约变更 | 不修改 `contracts/`、`agent-api`、数据库或 Redis；下游无需更新契约 |
| 约束 | 权限与只读口径不变 | 收纳不得改变任何入口的可见/禁用条件；服务端仍是权限最终裁决面 |
| 约束 | 遵循 `frontend-rules.md` / `ui-ux-standards.md` | 溢出防御三件套、字号底线、语义 Token、中文文案、动态视口契约不被破坏 |
| 约束 | 禁止在测试/实现中伪造布局 | 横向溢出与容器宽度断言使用 L2 Vitest Browser Mode 真实 Chromium；jsdom 只测纯函数/门控 |

## 7. 项目结构

仅涉及 `apps/agent-web` 既有呈现层内的共享容器测量能力、会话标题栏/会话视图/节点抽屉头与工作流顶部栏模块；不新增包、应用、后端服务或契约目录，不调整 pnpm workspace 结构。具体文件级改动与改动清单由下游「实现方案」节点负责。

## 8. 测试策略

> 本节仅界定测试层级与验证目标，不展开测试用例矩阵（由下游实现方案负责）。

- **L1 静态契约**：无 GraphQL/OpenAPI 变更，不新增契约测试；要求既有 `graphql:check`、`build` 通过。
- **L2 单元测试（jsdom）**：覆盖档位解析纯函数边界（`1024`/`640` 临界值、宽度变化派生）、操作可见性与优先级分组映射、`ResizeObserver` 缺失回退与观察器卸载清理。
- **L2 真实浏览器测试（Vitest Browser Mode / Chromium）**：在桌面宽视口下把会话标题栏/工作流详情放入受限宽度容器（模拟 `SessionSidePanel` 的 `896px` 或更窄窗口），断言标题截断、核心操作可见、菜单收纳项可执行、无横向溢出（`scrollWidth - clientWidth <= 1`）；覆盖超长标题、多状态标识、分屏偏好回落与恢复、`<640px` 窄容器与移动端回归。
- **L3 API 集成 / L4 全栈 E2E**：无后端行为变更、无跨服务链路变更，不新增 L3/L4 测试；若既有 E2E 断言了旧工具栏位置，由下游按实际影响增量更新，不新增纯 UI 全栈用例。

## 9. 非功能需求

### 9.1 性能

- 无新增网络请求、轮询、查询字段或缓存写入。
- 容器宽度观测使用 `ResizeObserver` + rAF 合批，只在跨档位阈值（`1024`/`640`）或 `allowHorizontal` 布尔变化时触发状态更新；窗口缩放与分屏拖动过程不逐像素重渲染标题栏。
- 观察器在组件卸载时清理；不新增全局监听器泄漏。

### 9.2 安全

- 不改变鉴权、租户/工作区隔离、只读与能力门控；收纳入口继承原有门控结果。
- 不新增敏感数据展示；环境信息浮层/受控面板仅展示当前会话已返回字段，分支信息缺失时按既有空值隐藏逻辑处理。
- 不引入 `dangerouslySetInnerHTML`、新外部资源或新依赖。

### 9.3 可观测性

- 本次为纯呈现层调整，不新增后端日志、指标、追踪或审计事件；不改变 `contracts/observability.md` 口径。
- 如需前端调试信息仅复用既有 `lib/logger.ts` 且不输出会话敏感内容；不新增生产环境日志噪音。

## 10. 验收标准

- [ ] 技术方案评审通过
- [ ] 契约确认：无 GraphQL/OpenAPI/事件/错误码/鉴权变更，无需更新 `contracts/`
- [ ] 领域模型已确认无影响并记录于 PRD 与本提案
- [ ] 容器宽度驱动的三档布局与左右分屏门控在真实浏览器中验证通过（侧边抽屉/窄窗口/宽屏对照；含 1024px 满载无横向溢出校核）
- [ ] 中/窄档操作收纳后全部既有操作可达、门控与反馈一致，无同档重复入口；继续在中档顶栏、窄档菜单顶部置顶且不重复；分屏控件仅位于中/窄档菜单，宽档仍完整展示
- [ ] 元信息（含中档顶栏环境图标、窄档菜单触发的独立受控环境信息面板、分支、来源）不丢失；「接力自」可跳转、「分叉自」保持只读且源不可读时降级正确
- [ ] 「未登录」认证入口三档常驻顶栏可交互，在 896px 抽屉与 <640px 容器中均可完成认证；菜单关闭/切档不卸载认证表单
- [ ] 工作流顶部栏与节点抽屉头窄空间无溢出、核心信息（名称/进度/待审批/警示）清晰可达；实例资源入口与计数角标全档可达；桌面窄容器可切换画布/列表，移动端仍仅列表视图
- [ ] 宽屏桌面端与移动端既有交互无回归；既有相关单元测试与浏览器测试通过
- [ ] 无新增后端、契约、数据库与缓存改动

## 11. 相关文档

- 关联 PRD：[[../../product/draft/20270101-session-header-container-responsive.md]]
- UI/UX 规范：[[../../engineering/ui-ux-standards.md]]
- 页面与信息架构规范：[[../../engineering/design/20261130-pages-and-ia-spec.md]]
- 移动端极简核心规范：[[../../engineering/design/20261130-mobile-minimal-core-spec.md]]
- 前端开发规范：[[../../engineering/frontend-rules.md]]
- 前端测试架构：[[../../engineering/frontend-testing-architecture.md]]
- 通用开发规范与领域模型同步：[[../../engineering/common-rules.md]]
- 领域模型库索引：[[../../knowledges/domain/00-领域模型库-索引.md]]
- 关联 Issue：[Deliay/z-agent-gear#945](https://github.com/Deliay/z-agent-gear/issues/945)
