---
description: 修复 agent-web 云容器新建/GitHub 设置进度弹窗返回与轮询泄漏、云存储异步状态条件刷新、升级轮询重入及弹窗表单边界状态的技术设计（Issue #851）
type: Permanent
tags: [agent-web, 云容器, 云存储, 条件轮询, 弹窗交互, 前端稳定性]
---

# 云容器新建、GitHub 设置弹窗与云存储异步状态自动刷新 - 技术提案

**功能名称**：云容器新建、GitHub 设置弹窗与云存储异步状态体验修复
**关联 PRD**：[20261222-cloud-host-storage-ui-refresh.md](../../product/draft/20261222-cloud-host-storage-ui-refresh.md)
**技术提案版本**：v1.1
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#851](https://github.com/Deliay/z-agent-gear/issues/851)（关联汇总 Issue：#843）
**feat-branch**：`feature/20261222-cloud-host-storage-ui-refresh`
**目标分支**：`main`
**领域模型影响**：无。本次仅修复 `agent-web` 前端弹窗交互、查询刷新时机与表单异常边界，不新增或修改领域概念、术语、限界上下文、聚合、字段、状态机、权限、租户/工作区边界或计费口径，因此不更新 `docs/knowledges/domain/**`。

> 本提案只描述技术设计，不包含任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

## 1. 概述

### 1.1 背景

`apps/agent-web` 在云容器新建、GitHub 设置进度、云存储管理、控制器配置页中存在六类前端状态问题：

1. **`GithubSetupProgressDialog` 返回新建误关整个新建弹窗**：启动失败时「返回新建」同时触发进度弹窗关闭与返回新建回调，外层 `NewCloudHostDialog` 因关闭回调被整体关闭，表单内容丢失。
2. **云容器启动状态轮询泄漏**：`GithubSetupProgressDialog` 对 `CLOUD_HOST` 的 1.5s 轮询仅受操作终态 `pollStopped` 控制，启动失败后、云容器不存在/已删除或已进入项目设置阶段（已拿到 `operationId`）后仍继续请求云容器状态。
3. **云存储异步状态不会自动收敛**：`CloudStorageSection`、`CloudStorageDetailDialog` 在归档/复原/重试/刷新用量后只做一次 `refetch`；当状态为 `CREATING` / `ATTACHING` / `ARCHIVING` / `RESTORING` / `DESTROYING` 等瞬态且尚未收敛时，后续不再拉取，用户需手动刷新页面。
4. **升级轮询重入**：`ControllerConfigPage` 用 `setInterval` 发起 `CLOUD_HOST` 查询，单次请求超过间隔时多个请求并发；多个响应可能同时判定版本收敛，导致重复 `toast.success`。
5. **云容器中间态页面不刷新**：云容器处于 `STARTING` / `STOPPING` 时，`ControllerConfigPage` 的 `GET_CONTROLLERS` 不会自动刷新，页面停留在中间态。
6. **弹窗表单与异常边界残留状态**：`useCloudHostProvisioning.start` 在 `createCloudHost` 抛错时未重置 `submitting`；`StopCloudHostDialog` 在影响范围 `loading`/`refetch()` 期间及重拉失败后仍可点击「继续停止」并以旧的 `activeSessionCount` 提交 `force=false`；`NewCloudHostDialog` 把 `CLOUD_HOST_SPECS` 加载错误误报为「暂无可用规格」，且重新打开时未重置 `setupError` 与 `runningHostRef`。

### 1.2 目标

- **弹窗交互与轮询收敛**：启动失败点击「返回新建」仅回到新建表单并保留外层弹窗与用户输入；启动失败、云容器不存在/已删除或进入后续阶段后立即停止 `CLOUD_HOST` 轮询；重开弹窗重置运行态引用与错误。
- **云存储异步状态自动收敛**：列表与详情中仅当存在进行中的瞬态云存储且云存储内容可见时开启条件轮询（3–5s），全部收敛或进入等待用户处理的失败态后自动停止；不轮询 `SETTINGS_OVERVIEW`，不新增 SSE / 后端接口变更；收敛后同步展示数据避免回退旧快照。
- **升级与生命周期刷新正确**：升级结果查询改为串行调度，保证同一时刻最多一个在途请求且成功提示唯一；升级请求返回前离开页面或切换云容器时不启动旧云容器的检查；控制器配置页在云容器 `STARTING` / `STOPPING` 时按需刷新，稳定后停止。
- **表单异常边界健壮**：创建抛错后 `submitting` 复位并记录错误；停止确认在影响范围 `loading` / 重拉 / 失败 / 错误态下禁用并展示重试，关闭重开时忽略过期刷新结果；规格加载失败可重试且区别于空列表；弹窗重开重置上一轮状态。
- **零契约与零数据影响**：不改 GraphQL / REST / OpenAPI / WebSocket / 内部接口，不改状态机、权限、租户与工作区隔离、计费与存量数据。

### 1.3 范围

**在范围内**

- `GithubSetupProgressDialog`：启动失败「返回新建」行为、云容器启动状态轮询独立停止条件（含 `hostId` 变化复位、云容器返回 `null` 时停止）、成功后一次回调与重试恢复语义保持。
- `NewCloudHostDialog`：规格查询的加载中/失败/空态区分与重试入口；重新打开时重置 `setupError`、`runningHostRef` 与既有编排状态。
- `useCloudHostProvisioning`：`createCloudHost` 失败时状态复位与错误记录；成功/失败状态机清晰。
- `CloudStorageSection`：在组件挂载且展示列表中存在瞬态云存储时，按需启用既有轻量查询 `CLOUD_STORAGES({ onlyAttachable: false, includeDestroyed: false })` 的条件轮询（4s）；无瞬态时 `skip: true`；收敛时同步 `/settingsOverview` 展示上下文并防止回退旧快照；移动端折叠、离开分类或卸载时自动停止。
- `CloudStorageDetailDialog`：详情存在瞬态云存储时条件轮询既有 `CLOUD_STORAGE`；收敛后同步列表并停止；关闭/收敛/卸载停止。
- `ControllerConfigPage`：升级查询串行调度、单次结算与清理、挂载与云容器身份代际守卫；`STARTING` / `STOPPING` 云容器条件下刷新控制器数据。
- `StopCloudHostDialog`：影响范围 `loading` / `refetch` / 失败错误态期间禁用确认并展示重试；关闭/重开时重置刷新状态并丢弃过期结果。
- 云存储瞬态判定纯函数与相关前端单元/组件测试。
- 领域模型影响说明：无影响，不修改 `docs/knowledges/domain/**`。

**不在范围内**

- 任何后端服务代码、GraphQL schema 与 resolver、REST/OpenAPI、SSE (`/api/user/stream`)、WebSocket / Socket.IO 协议、MQ 事件、错误码变更。
- **禁止对 `SETTINGS_OVERVIEW` 开启任何 `pollInterval`/轮询**：保持 `SettingsPage` 单次聚合加载与显式 refetch 语义，避免重复执行 16 个分支与每次求值签发一次性 GitHub OAuth `state`（写 Redis TTL 600s）；本提案仅允许显式操作后的单次 `refetchSettings()` 同步。
- 新增云存储或云容器状态、修改状态机、生命周期、权限规则、租户/工作区可见性、计费金额与退款口径。
- 云存储 SSE 事件通道建设（现有 `/api/user/stream` 无云存储状态事件，新增需后端事件发布与契约扩展，排除在本需求外）。
- 为「刷新用量」新增 `ATTACHED` 状态短窗轮询：`refreshCloudStorageUsage` 仅在 `ATTACHED` 状态异步触发用量采集，云存储状态保持 `ATTACHED` 不进入瞬态枚举；本需求验收范围为 `CREATING` / `ARCHIVING` / `RESTORING` / `DESTROYING` 等瞬态收敛，保留操作后即时刷新与手动再次刷新能力。
- 页面布局、信息架构、视觉样式、文案体系重构；不新增第三方依赖。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单（下游负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph Web["apps/agent-web（React 19 + Apollo Client v4）"]
        subgraph Provision["云容器新建与 GitHub 设置编排"]
            NH[NewCloudHostDialog<br/>表单 / 规格三态 / 重开重置]
            PH[useCloudHostProvisioning<br/>start / beginProjectSetup / reset]
            GP[GithubSetupProgressDialog<br/>启动阶段与操作阶段进度]
        end

        subgraph Storage["设置中心 · 云存储"]
            SP[SettingsPage<br/>SETTINGS_OVERVIEW 唯一拥有者<br/>仅首次加载/显式 refetch，绝不轮询]
            CTX[SettingsOverviewContext<br/>只读聚合数据与 refetch]
            CS[CloudStorageSection<br/>展示与瞬态条件刷新]
            CQ[CLOUD_STORAGES 条件查询<br/>仅存在瞬态时开启 4s / 无瞬态 skip]
            CD[CloudStorageDetailDialog<br/>详情 / 用量 / 归档 / 复原]
            DQ[CLOUD_STORAGE 条件轮询<br/>仅详情瞬态时 4s]
            SL[cloud-storage 纯判定<br/>isTransientCloudStorage]
        end

        subgraph Controller["控制器与云容器配置"]
            CP[ControllerConfigPage<br/>云容器面板 / 生命周期刷新]
            SD[StopCloudHostDialog<br/>影响范围与确认]
            UP[升级串行调度器<br/>single-flight / 单次结算 / 身份守卫]
        end

        SP --> CTX --> CS
        CS --> CQ
        CS --> CD
        CS --> SL
        CQ --> SL
        CD --> DQ
        CD --> SL
        CD -->|收敛后 onChanged 同步| CS
        CQ -->|收敛后单次 refetchSettings / 回写| CTX
        NH --> PH --> GP
        CP --> UP
        CP --> SD
    end

    subgraph API["agent-api（既有 GraphQL，不变更）"]
        GQL[GraphQL Yoga<br/>cloudHost / setupOperation / specs<br/>settingsOverview / cloudStorages / cloudStorage<br/>controllers / stopImpact]
    end

    GP -->|CLOUD_HOST 条件轮询| GQL
    GP -->|CLOUD_HOST_SETUP_OPERATION 终态前 1.5s| GQL
    NH -->|CLOUD_HOST_SPECS| GQL
    PH -->|createCloudHost / setupCloudHostGithubProject| GQL
    SP -->|SETTINGS_OVERVIEW 仅显式加载/refetch，永不 poll| GQL
    CQ -->|瞬态时 CLOUD_STORAGES 4s / 无瞬态 skip| GQL
    DQ -->|瞬态时 CLOUD_STORAGE 4s / 稳定 0| GQL
    CP -->|GET_CONTROLLERS STARTING/STOPPING 时 3s| GQL
    UP -->|CLOUD_HOST 串行 2s| GQL
    SD -->|CLOUD_HOST_STOP_IMPACT + 受控 refetch| GQL
```

核心原则：

- **`SETTINGS_OVERVIEW` 绝不轮询**：`SettingsPage` 的聚合查询仅用于首次加载与显式操作后单次 `refetch`；云存储异步收敛使用独立的轻量 `CLOUD_STORAGES` 条件查询，避免重复执行设置聚合的 16 个分支与重复签发一次性 GitHub OAuth `state`。
- **单一查询拥有者与条件激活**：`CLOUD_STORAGES` 条件查询仅在 `CloudStorageSection` 已挂载（桌面端云存储分类，或移动端展开云存储内容后）且展示数据存在瞬态云存储时激活，无瞬态时 `skip: true` 保持零额外请求。
- **收敛回写、无旧快照回退**：条件轮询期间以最新 `CLOUD_STORAGES` 结果渲染；当列表收敛为无瞬态时，保留最新展示结果并执行一次 `refetchSettings()`（或等价 Apollo 缓存回写）同步聚合上下文，之后条件查询回到 `skip: true`，界面不回退到收敛前旧数据。
- **状态可重置与可重入**：弹窗打开/关闭、返回新建与重新提交均通过显式状态机复位，过期异步结果被代际/关闭守卫丢弃。
- **最小改动面**：复用既有查询、mutation、UI 组件与错误映射；不改契约、不引入依赖、不改变服务端权威边界。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端框架 | React 19+、TypeScript（strict）、Vite | 沿用现有栈，无新增依赖 |
| 数据层 | Apollo Client v4（`useQuery` / `useMutation` / `pollInterval` / `refetch`） | 复用既有查询与缓存；条件设置 `pollInterval` 与 `skip` |
| 路由 | React Router v7 | 仅沿用既有会话跳转行为 |
| 样式 / UI | Tailwind CSS v4、既有 UI 组件、sonner | 不改变视觉规范与字号/语义色约束 |
| 测试 | Vitest（jsdom）+ React Testing Library；必要时浏览器模式 | 覆盖纯函数、串行调度、Hook 状态机与弹窗组件交互 |
| 后端 | 既有 `agent-api` GraphQL | **零改动**，复用现有查询与错误语义 |

### 2.3 模块划分

| 模块 | 职责 | 关键设计点 |
|---|---|---|
| 新建云容器编排模块 | `NewCloudHostDialog`、`useCloudHostProvisioning`、`GithubSetupProgressDialog` 协作完成创建、等待启动、项目设置编排 | 启动状态轮询与操作进度轮询责任分离；`onStartupFailed` 仅重置编排回到表单并保留表单；`hostId` 变化复位停止态、云容器 `null` 停止轮询；Hook 失败复位；规格加载错误独立展示 |
| 云存储瞬态判定模块 | 统一判定云存储是否处于「进行中且会自动收敛」状态 | 纯函数、无 IO；覆盖创建/挂载/归档/复原/销毁并排除已失败的归档/复原 |
| 设置中心云存储刷新模块 | 云存储列表/详情各自条件轮询既有轻量查询；收敛后与设置聚合上下文同步 | `SETTINGS_OVERVIEW` 永不轮询；`CLOUD_STORAGES` 仅在 `CloudStorageSection` 挂载且存在瞬态时激活、无瞬态 `skip`；详情轮询 `CLOUD_STORAGE`；收敛后单次同步上下文并保持最新结果 |
| 控制器配置刷新模块 | 控制器/云容器状态条件刷新；升级轮询串行调度；停止确认竞态防护 | 条件轮询按云容器 `STARTING`/`STOPPING`；升级串行调度、代际令牌与云容器身份守卫；影响范围 `loading`/重拉/失败期间禁用确认并支持重试 |
| 非功能与一致性约束 | 轮询清理、错误隔离、无布局/契约回归、设置聚合不变量 | 所有定时器/异步回调在卸载或关闭后失效；后台刷新失败保留已展示数据；禁止对聚合查询开启轮询 |

## 3. API 契约设计

### 3.1 GraphQL Schema 与既有查询

**无 schema 变更**：不修改 `contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql` 及任何 resolver、字段、参数、可空性或返回类型。前端仅调整既有查询的调用时机（条件 `pollInterval` / `skip`）与错误展示。涉及查询语义如下：

| 查询 / Mutation | 调用方 | 本次使用方式与语义约束 |
|---|---|---|
| `cloudHost(id)` (`CLOUD_HOST`) | `GithubSetupProgressDialog`、`ControllerConfigPage` 升级调度 | 字段与返回语义不变；进度弹窗仅在启动阶段按 1.5s 轮询，启动终态/`RUNNING`/已取得 `operationId`/云容器查询返回 `null`/`hostId` 变化或查询不可用时停止；升级调度串行按 2s 查询，不并发 |
| `cloudHostSetupOperation(id)` | `GithubSetupProgressDialog` | 不变：终态前 1.5s 轮询、终态后停止、重试后恢复；成功且有 `sessionId` 的刷新与跳转行为不变 |
| `cloudHostSpecs` (`CLOUD_HOST_SPECS`) | `NewCloudHostDialog` | 不变；新增客户端三态区分：加载中 / 查询错误（可重试） / 空列表 |
| `settingsOverview` (`SETTINGS_OVERVIEW`) | `SettingsPage`（注入 Context） | 不变；**永不设置 `pollInterval`**，仅首次加载与显式操作/收敛后的单次 `refetch`；`controllerId` 子页仍 `skip`；不在 `CloudStorageSection` 内单独轮询该聚合 |
| `cloudStorages(onlyAttachable, includeDestroyed)` (`CLOUD_STORAGES`) | `CloudStorageSection`（含已销毁折叠区）、`NewCloudHostDialog`（可挂载存储） | 不变；`CloudStorageSection` 在主列表展示且存在瞬态云存储时以 `{onlyAttachable: false, includeDestroyed: false}` 开启 4s 条件轮询；无瞬态或组件未挂载时 `skip: true`；已销毁折叠区仅展示 `DESTROYED`/`CREATE_FAILED` 终态，无需轮询；新建弹窗不新增轮询 |
| `cloudStorage(id)` (`CLOUD_STORAGE`) | `CloudStorageDetailDialog` | 不变；仅当弹窗打开且详情为瞬态时开启 4s 条件轮询，收敛/关闭/卸载停止；无已有数据的加载与错误兜底语义不变 |
| `controllers` (`GET_CONTROLLERS`) | `ControllerConfigPage` | 不变；仅当云容器为 `STARTING`/`STOPPING` 且未删除时按 3s 条件轮询，稳定后停止 |
| `cloudHostStopImpact(id)` (`CLOUD_HOST_STOP_IMPACT`) | `StopCloudHostDialog` | 不变；首次加载与重拉由本地状态约束确认按钮，不依赖查询参数变化 |
| `createCloudHost`、`setupCloudHostGithubProject`、`upgradeCloudHostAgentGear`、`stopCloudHost`、归档/复原/销毁/刷新用量/重试归档 mutation | 对应弹窗/面板 | 请求与错误语义不变；客户端仅在异常时复位本地状态并映射既有错误文案 |

### 3.2 REST / OpenAPI / 内部接口

- **无新增或变更的 REST / OpenAPI 接口**。
- **无新增或变更的 `/internal/*` 接口、SSE `/api/user/stream` 消息类型、WebSocket / Socket.IO 协议事件**。
- 不采用 SSE 推送云存储状态的方案：现有用户事件流仅覆盖登录、Review、交互等事件，新增云存储事件需要后端发布、契约与鉴权边界扩展，超出本次前端修复范围与收益；条件轮询复用既有查询即可满足 3–5 秒级自动收敛。

### 3.3 事件与错误码

- **无新增领域事件、MQ 事件、WebSocket/SSE 消息与契约错误码**。
- 服务端错误映射保持现状（`SERVER_ERROR_MESSAGES`、`cloudStorageErrorMessage`、`agentGearUpgradeErrorMessage` 等不改变既有映射语义）。
- 新增/调整的仅限客户端交互提示与展示状态：
  - 规格加载失败：展示加载失败提示与重试操作（区别于「暂无可用规格」），不新增服务端错误码。
  - 停止确认刷新失败：本地记录重拉错误态并展示错误与重试入口，保持「继续停止」禁用，不回落到旧影响范围提交。
  - 升级成功/超时提示沿用既有文案，仅保证单次结算。
- 错误隔离：后台条件轮询失败不卸载当前已渲染内容、不清空已有数据；无数据时才进入既有加载/错误分支。

### 3.4 鉴权与多租户 / 工作区边界

- 所有查询与 mutation 继续沿用现有用户 JWT 与 `x-workspace-id` 上下文，不新增免鉴权入口、不改变请求头与缓存策略。
- 条件轮询只是对既有授权查询的重复调用，不缓存跨用户/跨租户数据，不绕过服务端归属、可见性与权限校验。
- 云存储首屏列表来自 `SETTINGS_OVERVIEW` 当前工作区数据，条件轮询的 `CLOUD_STORAGES({onlyAttachable:false, includeDestroyed:false})` 同样携带当前工作区上下文；详情查询与操作继续由服务端按当前工作区与操作人校验；`SettingsPage` 在控制器配置子页（`controllerId` 存在）继续跳过聚合查询，不产生额外请求。
- `SETTINGS_OVERVIEW` 的 `githubAppUrl` 分支每次求值会签发一次性 OAuth `state` 并写入 Redis（TTL 600s），因此该聚合查询严禁进入轮询；收敛同步仅允许单次显式 `refetchSettings()` 或缓存回写，不得形成周期请求。
- 新建云容器时的规格可见性、Github 账号锁定、创建权限等仍由服务端权威校验；前端对规格加载失败、按钮禁用只做交互引导。
- 前端不打印凭据、Token 或敏感数据；新增逻辑遵循 `apps/agent-web/AGENTS.md` 与 `docs/engineering/frontend-rules.md` 的日志与平台约束。

## 4. 数据模型

### 4.1 数据库与缓存

**无数据库、索引、迁移、Redis 键或后端缓存变更**。本次不新增/修改任何集合、字段、索引、TTL 与持久化配置；Apollo 客户端缓存字段结构不变，仅由条件轮询触发既有查询的网络刷新，并在收敛时同步设置聚合上下文或回写缓存。

### 4.2 前端瞬时状态模型（不持久化）

#### 4.2.1 云存储瞬态判定

| 云存储状态 | 子状态条件 | 是否瞬态（自动刷新） | 说明 |
|---|---|---|---|
| `CREATING` | — | 是 | 创建中，等待进入 `IDLE` / `CREATE_FAILED` |
| `ATTACHING` | — | 是 | 挂载中，等待进入 `ATTACHED` 或回滚 `IDLE` |
| `ARCHIVING` | 归档未失败（`hasFailedArchive=false`） | 是 | 归档进行中，等待 `ARCHIVED` 或失败 |
| `ARCHIVING` | 归档失败（`currentArchive.status='FAILED'`） | 否 | 等待用户重试或销毁；重试进入进行中后恢复自动刷新 |
| `RESTORING` | 复原未失败（`hasFailedRestore=false`） | 是 | 复原进行中，等待回到 `IDLE` 或失败 |
| `RESTORING` | 复原失败（`currentRestore.status='FAILED'`） | 否 | 等待用户重试复原或销毁；重试后恢复自动刷新 |
| `DESTROYING` | — | 是 | 销毁中，等待进入 `DESTROYED` |
| `IDLE` / `ATTACHED` / `ARCHIVED` / `DESTROYED` / `CREATE_FAILED` | — | 否 | 稳定/终态，无需自动刷新 |
| 空值或缺失 | — | 否 | 保守按非瞬态处理 |

刷新间隔统一取 4 秒（位于 3–5 秒目标区间内），由前端常量表达；列表与详情共用同一判定函数，避免两处判定漂移。`refreshCloudStorageUsage` 不改变云存储状态（保持 `ATTACHED`），不纳入瞬态判定。

#### 4.2.2 条件轮询所有权与生命周期

| 查询 | 唯一拥有者 | 激活条件 | 停止条件 | 间隔 | 收敛/同步 |
|---|---|---|---|---|---|
| `SETTINGS_OVERVIEW` | `SettingsPage` | 首次加载、显式操作后 `refetch`、云存储条件列表收敛后单次同步 | **永不轮询** | 无 | 仅更新 `SettingsOverviewContext` 快照 |
| `CLOUD_STORAGES`（主列表） | `CloudStorageSection` | 组件已挂载（桌面或移动端已展开）且展示数据中存在瞬态云存储 | 无瞬态、组件卸载、移动端折叠、离开分类 | 4000ms | 收敛为无瞬态时保留最新数据并触发一次 `refetchSettings()` / 缓存回写，随后 `skip:true` |
| `CLOUD_STORAGE`（详情） | `CloudStorageDetailDialog` | 弹窗打开且详情存储为瞬态 | 详情收敛、关闭、切换 `storageId`、卸载 | 4000ms | 瞬态→稳定时调用一次 `onChanged` 同步列表/设置聚合 |
| `GET_CONTROLLERS` | `ControllerConfigPage` | 云容器 `STARTING` / `STOPPING` 且未软删 | 进入稳定状态、切换控制器、卸载 | 3000ms | 状态更新后条件自动失效 |
| `CLOUD_HOST`（进度启动阶段） | `GithubSetupProgressDialog` | `open && hostId` 且未停止 | 启动失败/终态/`RUNNING`/已取得 `operationId`/查询返回 `null`/`hostId` 变化/关闭 | 1500ms | 与操作进度轮询独立 |
| `CLOUD_HOST`（升级结果） | `ControllerConfigPage` 升级调度器 | 升级 mutation 成功且页面/云容器身份未变 | 版本收敛、超时、卸载、切换控制器/云容器、重新升级 | 上一次结束后 2000ms | 串行，在途 ≤1 |

#### 4.2.3 云容器新建编排状态

| 状态 | 关键字段 | 进入条件 | 退出/轮询约束 |
|---|---|---|---|
| 表单态（idle） | `hostId=null`、`operationId=null`、`submitting=false`、`setupError=null` | 初始 / 重开弹窗（重置表单）/ 关闭重置 | 提交后进入提交中 |
| 提交中（submitting） | `submitting=true`，错误清空 | `start()` 开始 | 成功写入 `hostId`；失败必须复位 `submitting=false` 并记录错误 |
| 等待启动（starting） | `hostId!=null`、`operationId=null` | 创建成功 | `CLOUD_HOST` 以 1.5s 条件轮询；`RUNNING` 触发一次项目准备；启动失败/终态/云容器 `null` 立即停止轮询 |
| 项目设置中（setup） | `hostId` 已存在且 `operationId!=null` | `setupCloudHostGithubProject` 返回操作单 | 云容器启动状态轮询停止；仅操作进度按既有 1.5s 轮询 |
| 操作终态（setup terminal） | 操作状态为 `SUCCEEDED` / `FAILED` | 操作单返回终态 | 操作进度轮询停止；失败可重试并恢复；成功按既有流程刷新并跳转 |
| 启动失败返回（back to form） | `provisioning.reset()` 清空 `hostId`/`operationId`，清空 `setupError` / `runningHostRef` / `setupStartedRef`；**保留用户已填写表单字段** | 点击「返回新建」 | 外层新建弹窗保持 `open`，不触发外层关闭；可修改表单后重新提交 |

#### 4.2.4 升级与停止确认状态

| 状态 | 约束 |
|---|---|
| 升级调度空闲 | 无定时器、无在途请求 |
| 升级调度进行中 | 同一时刻至多一个在途 `CLOUD_HOST` 查询；下一次仅在上一次结束后调度；按代际令牌丢弃过期响应；成功/超时/卸载仅结算一次；升级请求返回前需校验挂载状态与 `(controllerId, cloudHost.id)` 身份未变化 |
| 停止影响范围加载中 | 查询 `loading=true`（首次加载或重拉），「继续停止」禁用，不展示可提交入口 |
| 停止影响范围刷新中 | 本地 `impactRefreshing=true`（主动 `refetch()` 进行中），「继续停止」禁用，禁止发起停止提交 |
| 停止影响范围刷新失败 | 本地 `impactRefreshError` 记录错误并展示错误与重试入口，保持「继续停止」禁用，不得回落到旧 `activeSessionCount` 提交 `force=false` |
| 停止影响范围就绪 | 最新影响范围加载成功、`stopping=false`、`loading=false`、`impactRefreshing=false`、无查询/本地错误，确认按钮可用并按当前 `activeSessionCount` 计算 `force` |
| 停止弹窗关闭/重开 | 关闭时递增代际（generation）并清理刷新状态；重开时重置 `impactRefreshing` / `impactRefreshError` / 错误提示，过期 `refetch()` 结算不得影响新弹窗 |

## 5. 技术设计（设计层）

### 5.1 GitHub 设置进度弹窗返回新建与轮询收敛

```mermaid
sequenceDiagram
    participant U as 用户
    participant NH as NewCloudHostDialog
    participant PH as useCloudHostProvisioning
    participant GP as GithubSetupProgressDialog
    participant GQL as GraphQL

    U->>NH: 填写表单并提交（勾选 GitHub 项目）
    NH->>PH: start(input)
    PH->>GQL: createCloudHost(createDefaultSession=false)
    alt 创建成功
        PH-->>NH: hostId
        NH->>GP: 渲染进度弹窗（hostId，operationId=null）
        loop 启动阶段，每 1.5s
            GP->>GQL: cloudHost(hostId)
        end
        alt 云容器启动失败 / 查询返回 null / 不可继续
            GQL-->>GP: status=FAILED + failureReason 或 cloudHost=null
            Note over GP: 启动轮询停止条件=true<br/>立即停止 cloudHost 轮询
            U->>GP: 点击「返回新建」
            GP->>NH: onStartupFailed()（不调用 onClose）
            NH->>PH: reset()
            NH->>NH: 清空 setupError / runningHostRef / setupStartedRef<br/>保留用户已填写表单字段
            Note over NH: 外层弹窗保持打开，回到表单态
        else 云容器 RUNNING
            GQL-->>GP: status=RUNNING
            GP->>NH: onHostRunning(host)（每 hostId 一次）
            NH->>PH: beginProjectSetup(...)
            PH-->>NH: operationId
            Note over GP: 启动轮询停止（RUNNING 且已进入项目阶段）
            NH->>GP: 渲染进度弹窗（hostId + operationId）
            loop 项目设置阶段，每 1.5s（直至操作终态）
                GP->>GQL: cloudHostSetupOperation(operationId)
            end
        end
    else 创建失败
        PH-->>NH: 抛出错误；PH 复位 submitting=false 并记录 error
        NH->>NH: 展示映射后的错误，按钮恢复可用
    end
```

设计要点：

1. **轮询责任分离**：操作进度轮询保持现状（`pollStopped` 终态停止、重试恢复）；云容器启动轮询由独立条件控制，满足任一时立即停止：已取得云容器启动失败/终态证据、云容器进入 `RUNNING`、已取得 `operationId`、云容器查询完成并返回 `null`（不存在/已删除）、查询错误不可继续、`hostId` 变化。`CLOUD_HOST` 查询 `pollInterval` 置 0；即使操作查询仍在运行或尚未创建，也不会泄漏启动轮询。
2. **`hostId` 变化与空结果处理**：弹窗未关闭但 `hostId` 变化（新一轮创建/复用）时重置启动轮询停止态与一次性回调键，避免沿用上一条云容器的停止状态；`CLOUD_HOST` 查询成功返回空时视为云容器不可用并停止轮询，展示可结束/返回新建的提示；查询失败时停止自动轮询并允许重试，不无限请求。
3. **返回新建只重置编排，保留已填表单**：「返回新建」仅触发父级 `onStartupFailed`，由父级重置编排状态、`setupError`、`setupStartedRef`、`runningHostRef` 并调用 `provisioning.reset()`，使 `hostId` 为空、`NewCloudHostDialog` 重新渲染表单并**保留当前表单字段值**（不执行重开弹窗的表单清空重置）；关闭行为仍只由关闭按钮/遮罩触发 `onClose`。
4. **一次性回调与代际隔离**：`onHostRunning` 以 `hostId` 为键保证同一云容器只触发一次项目准备；返回新建或重开弹窗清空运行引用与一次性标记，新 `hostId` 可重新触发。操作成功后的工作目录刷新、首页刷新、跳转会话与关闭逻辑保持现状。
5. **失败留痕与可重试**：启动失败时保留失败原因与提示；返回新建后可修改表单重新创建；不自动重建实例，避免产生意外计费。

### 5.2 云存储异步状态条件轮询

```mermaid
stateDiagram-v2
    [*] --> Idle: CloudStorageSection 未挂载(移动端折叠/离开分类) 或无瞬态
    Idle --> Polling: 组件已挂载且展示列表存在 isTransientCloudStorage
    Polling --> Polling: CLOUD_STORAGES 每 4s 刷新仍存在瞬态
    Polling --> Syncing: 列表收敛为无瞬态
    Syncing --> Idle: 保留最新收敛结果 + 单次 refetchSettings/回写完成, 查询 skip:true
    Polling --> Idle: 组件卸载 / 移动端折叠 / 离开分类 (请求停止)
    Idle --> Polling: 显式操作或重开详情后刷新出现瞬态
```

```mermaid
sequenceDiagram
    participant U as 用户
    participant SP as SettingsPage（SETTINGS_OVERVIEW 拥有者）
    participant CS as CloudStorageSection
    participant CQ as CLOUD_STORAGES 条件查询
    participant CD as CloudStorageDetailDialog
    participant DQ as CLOUD_STORAGE 详情查询
    participant P as isTransientCloudStorage
    participant GQL as GraphQL

    U->>CS: 打开云存储分类（桌面 / 移动端展开）
    Note over SP: SETTINGS_OVERVIEW 仅首次加载，不轮询
    CS->>P: 检查当前展示列表（来自 Context）是否存在瞬态
    alt 存在瞬态
        CS->>CQ: 激活 CLOUD_STORAGES({onlyAttachable:false, includeDestroyed:false})
        loop 每 4 秒，直至无瞬态或组件不可见
            CQ->>GQL: cloudStorages(...)
            GQL-->>CQ: 最新云存储列表
            CS->>CS: 以最新列表结果渲染（优先于旧 Context 快照）
            CS->>P: 重新判定是否仍存在瞬态
        end
        CS->>SP: 收敛为无瞬态时立即停止轮询并执行一次 refetchSettings()（或缓存回写）
        Note over CS: 保留已收敛结果作为本地展示覆盖，不重新激活轮询<br/>Context 同步成功后回到 skip:true，不回退旧快照
    else 无瞬态或未挂载
        Note over CQ: skip:true，零额外请求
    end

    U->>CD: 打开云存储详情
    CD->>P: 判定详情存储是否瞬态
    alt 瞬态
        loop 每 4 秒，直至收敛或关闭
            DQ->>GQL: cloudStorage(id)
            GQL-->>DQ: 更新状态/归档/复原/失败原因
        end
        CD->>CS: 瞬态 → 稳定时触发 onChanged（单次，幂等）
        CS->>SP: 显式刷新同步列表/摘要（单次，不轮询）
    else 稳定 / 关闭 / 卸载
        Note over DQ: pollInterval=0
    end
```

设计要点：

1. **统一纯判定**：在云存储前端工具模块提供 `isTransientCloudStorage`（语义见 §4.2.1），以 `status` 结合 `hasFailedArchive` / `hasFailedRestore` 判定；`ARCHIVING` / `RESTORING` 失败态不纳入瞬态，避免用户离开页面期间产生无限轮询。重试归档/复原后服务端会进入进行中状态，下一次即时刷新后条件自动重新成立。
2. **列表使用轻量既有查询条件轮询，绝不轮询聚合**：不在 `SettingsPage` 的 `SETTINGS_OVERVIEW` 上设置 `pollInterval`；由 `CloudStorageSection` 在已挂载且当前展示列表存在瞬态云存储时，启用既有 `CLOUD_STORAGES({ onlyAttachable: false, includeDestroyed: false })` 条件查询并设置 `pollInterval=4000`；无瞬态、首屏无瞬态或组件未挂载（移动端折叠在引导卡后、离开分类、卸载）时 `skip: true`，保持零额外请求，延续 `#584` 设置页单次聚合约束与既有单测断言。
3. **轮询数据与聚合上下文衔接**：首屏列表来自 `SettingsOverviewContext`；一旦条件轮询返回数据，列表以 `CLOUD_STORAGES` 最新结果作为展示优先级（按 `id` 对齐，保留已销毁折叠区独立查询）。当列表从「存在瞬态」收敛为「无瞬态」时，立即停止条件轮询（`pollInterval` 不再生效，条件查询回到 `skip: true`），同时保留最后一份已收敛结果作为本地展示覆盖，并执行一次 `refetchSettings()`（或等价更新 Apollo `SETTINGS_OVERVIEW` 缓存中的 `cloudStorages`）回写聚合快照；待聚合数据同步成功后再清除本地覆盖。若单次同步失败，保留已收敛覆盖与失败提示，不因陈旧 Context 快照重新激活轮询或回退旧状态；后续显式操作/重新进入时再同步。
4. **详情独立条件轮询**：`CloudStorageDetailDialog` 自己拥有 `CLOUD_STORAGE` 查询，`pollInterval` 仅在 `open && storageId && isTransientCloudStorage(storage)` 时为 4000，否则 0；关闭、切换 `storageId`、组件卸载自动停止。详情状态由瞬态进入稳定时通过 `onChanged` 触发一次父级刷新，使列表、设置聚合快照与云容器配置页存储摘要同步；列表自身若也在轮询，回调幂等且只触发单次显式刷新。
5. **不卸载与不闪烁**：沿用既有 `loading && !data` 判定，轮询期间保留已渲染内容；错误分支仅在无已有数据时作为阻断态展示，后台轮询失败保留上次数据与既有错误反馈，不将页面替换为空态/加载态。
6. **已销毁折叠区不轮询**：`CLOUD_STORAGES(includeDestroyed: true)` 仅筛选 `DESTROYED` / `CREATE_FAILED` 终态展示；`DESTROYING` 处于进行中且不在折叠区，仍由主列表数据覆盖并参与瞬态判定。
7. **「刷新用量」边界**：`refreshCloudStorageUsage` 仅在 `ATTACHED` 状态触发异步用量采集且不改变云存储状态，不纳入瞬态条件；保留操作后即时 `refetch` 与手动再次刷新能力，不新增 `ATTACHED` 短窗轮询。
8. **不采用 SSE**：复用现有条件轮询，避免修改后端事件流契约；4 秒间隔对归档/复原类耗时操作体验足够且流量受瞬态窗口限制。

### 5.3 升级轮询串行化、控制器配置页中间态刷新与停止确认防竞态

```mermaid
sequenceDiagram
    participant U as 用户
    participant CP as ControllerConfigPage / CloudHostPanel
    participant SCH as 升级串行调度器
    participant GQL as GraphQL

    U->>CP: 点击「立即升级」（记录 controllerId + cloudHost.id + generation）
    CP->>GQL: upgradeCloudHostAgentGear(controllerId)
    alt 请求返回前已卸载或身份/generation 变化
        GQL-->>CP: 返回结果但守卫不通过
        Note over CP: 不启动升级轮询、不弹过期提示
    else 请求失败
        GQL-->>CP: 错误
        CP->>CP: 提示错误，按钮恢复，不启动轮询
    else 请求成功且身份未变
        GQL-->>CP: accepted
        CP->>SCH: startUpgradePolling(startedAt, generation)
        SCH->>GQL: 立即查询 cloudHost(id)（在途=1）
        GQL-->>SCH: 返回版本信息
        alt 当前版本 === 最新版本
            SCH->>CP: 结算成功（仅一次，generation 当前）
            CP->>U: toast.success 一次
            Note over SCH: 清理调度与截止定时器
        else 未收敛
            SCH->>SCH: 上一次结束后再 setTimeout(2s)
            loop 串行直至收敛/超时/卸载/身份变化
                SCH->>GQL: 查询 cloudHost(id)（在途始终≤1）
                GQL-->>SCH: 更新版本
            end
        end
        opt 3 分钟超时、页面卸载或身份变化
            SCH->>SCH: 关闭调度标记/代际失效，清理定时器
            SCH->>CP: 仅超时且未卸载时结算一次并提示
        end
    end

    U->>CP: 进入控制器配置页（云容器 STARTING 或 STOPPING）
    loop 每 3 秒，直至云容器稳定
        CP->>GQL: GET_CONTROLLERS 条件轮询
        GQL-->>CP: 更新云容器状态/失败原因/版本
    end
    Note over CP: 进入 RUNNING/STOPPED/FAILED 或离开页面后 pollInterval=0
```

设计要点：

1. **串行调度替代 `setInterval`**：升级轮询使用「执行一次查询 → 结束后再安排下一次 `setTimeout`」的串行模式，保证同一时刻最多一个在途请求，避免耗时查询重叠；查询失败按重试处理，仍串行推进。
2. **单次结算与代际令牌**：每次升级启动递增代际令牌（generation），查询返回、超时与卸载回调均校验代际；成功判定需 `currentVersion && latestVersion && 相等` 且未结算。使用一次性 `settled` 标记保证成功提示、超时提示、`setUpgrading(false)` 与 `onUpgraded` 只触发一次；独立截止定时器在 3 分钟到达时结算超时并使在途结果失效，避免慢查询阻塞超时提示。
3. **身份守卫与清理**：`CloudHostPanel` 在发起 `upgradeCloudHostAgentGear` 前记录当前 `(controllerId, cloudHost.id, generation)`；mutation 返回后若组件已卸载或 `controllerId`/`cloudHost.id` 已变化（或面板因切换重建）则不启动升级轮询、不写旧状态、不弹提示。`controllerId`/`cloudHost.id` 变化时同步递增代际并清理调度/截止定时器、复位升级状态；卸载时清空定时器并保护状态更新。
4. **配置页条件刷新**：`GET_CONTROLLERS` 查询仅当命中控制器且 `controller.type === 'cloud'`、`cloudHost` 存在未软删且状态为 `STARTING` / `STOPPING` 时设置 `pollInterval=3000`，其余情况为 0；状态数据更新后条件自动失效并停止轮询。保留 `loading && !data` 兜底，避免轮询时卸载页面。
5. **停止确认完整防竞态**：
   - 维护本地 `impactRefreshing` 与 `impactRefreshError` 状态，覆盖所有主动重拉路径（自动停止返回空值/抛错后的 `refetch()`，以及错误态点击重试），以 `try/catch/finally` 结算：失败写入 `impactRefreshError` 并停止 `impactRefreshing`，成功清空本地错误并复位。
   - 「继续停止」按钮禁用条件完整为：`stopping || loading || impactRefreshing || Boolean(impactError || impactRefreshError)`；底部按钮仅在最新影响范围成功加载且无上述禁用条件时可用，并在点击时按最新 `activeSessionCount` 计算 `force` 提交。
   - 影响范围获取中/重拉中/失败态展示错误与重试入口（失败时展示本地错误文案与「重试」；`loading` 期间保持加载提示且不展示可提交按钮），不依赖 Apollo `impactError` 是否同步更新。
   - 弹窗关闭/重开生命周期：关闭时递增弹窗代际（generation）并清空 `impactRefreshing` / `impactRefreshError` / 错误提示；重开时重置本地刷新状态并开启新一轮查询。所有异步 `refetch()` 的 `then/catch/finally` 均校验「仍打开、闭包代际等于当前代际」后才写状态与错误，过期结果被丢弃；自动停止 effect 同样受打开状态与代际约束。

```mermaid
sequenceDiagram
    participant U as 用户
    participant SD as StopCloudHostDialog
    participant Q as CLOUD_HOST_STOP_IMPACT
    participant GQL as GraphQL

    U->>SD: 打开停止弹窗
    SD->>SD: 重置 impactRefreshing / impactRefreshError，提升 generation
    SD->>Q: 查询影响范围（network-only）
    alt 自动停止失败/返回空值
        SD->>SD: 展示错误，impactRefreshing=true
        SD->>GQL: refetch() 最新影响范围
        alt refetch 成功
            GQL-->>SD: 最新 activeSessionCount / storage
            SD->>SD: 清空本地错误，impactRefreshing=false
            Note over SD: 按最新会话数决定是否强制停止；确认按钮可用
        else refetch 失败或 loading
            GQL-->>SD: 抛错 / 仍在加载
            SD->>SD: impactRefreshError=错误，impactRefreshing=false
            Note over SD: 确认按钮保持禁用，展示错误与重试
        end
    end
    opt 弹窗关闭后重开
        SD->>SD: 关闭时提升 generation；旧 refetch 结算被忽略
    end
```

### 5.4 新建云容器弹窗与编排异常边界

```mermaid
flowchart TD
    A[打开/重开新建云容器弹窗] --> B[重置表单与编排状态<br/>清空输入/规格/错误/setupError<br/>runningHostRef/setupStartedRef/provisioning]
    B --> C[加载规格 CLOUD_HOST_SPECS]
    C --> D{规格数据状态}
    D -->|加载中且无数据| E[展示正在加载规格]
    D -->|查询错误且无可用数据| F[展示规格加载失败 + 重试按钮<br/>禁止创建]
    F -->|点击重试| C
    D -->|无错误且列表为空| G[展示暂无可用规格, 请联系管理员<br/>禁止创建]
    D -->|有规格| H[展示规格列表并允许填写/选择表单]
    H --> I[提交创建]
    I --> J{createCloudHost 结果}
    J -->|成功| K[进入启动与项目设置进度]
    J -->|抛错| L[hook 复位 submitting=false 并记录 error<br/>表单展示错误, 按钮恢复可用]
    L --> H
    K -->|启动失败点击「返回新建」| M[仅重置编排状态:<br/>setupError/runningHostRef/setupStartedRef/provisioning<br/>不重置已填写表单, 不关闭弹窗]
    M --> H
    K -->|关闭弹窗后重开| A
```

设计要点：

1. **Hook 失败状态复位**：`useCloudHostProvisioning.start` 进入时写 `submitting=true, error=null, hostId=null, operationId=null`；成功写 `hostId` 并复位 `submitting=false`；`createCloudHost` 抛出异常时在 `catch` 中写 `submitting=false` 与错误信息后**继续抛出**，由 `NewCloudHostDialog` 复用既有 `handleCreateError` 做错误文案映射、报价与存储列表刷新。这样既保证 Hook 状态一致，又不改变调用方错误映射契约；再次提交会清除上一轮错误。
2. **规格三态**：`NewCloudHostDialog` 读取规格查询的 `loading`、`error`、`refetch`，按「有数据优先展示 → 加载中且无数据 → 错误且无数据 → 无错误且空列表」顺序渲染；加载失败展示明确错误与重试（调用 `refetch`），无可用规格沿用既有文案。`specsUnavailable` 仍覆盖加载中/错误/空列表，确保无法创建。
3. **重开弹窗全面重置**：打开弹窗的重置副作用补充清空 `setupError` 与 `runningHostRef.current = null`，并保留 `setupStartedRef=false`、`provisioning.reset()`、表单字段与既有编排状态重置；确保关闭时残留的错误提示或运行引用不会影响下一次打开。
4. **返回新建与重开弹窗区分**：`GithubSetupProgressDialog` 的「返回新建」只调用 `onStartupFailed`，父级仅清空 `setupError`、`runningHostRef`、`setupStartedRef` 与编排状态并按需重置 `provisioning`，**不触发重开弹窗的表单重置，也不调用关闭外层弹窗的 `onClose`**，保留用户已填写的表单内容并回到表单态；只有关闭后重新打开（`open` 由 false→true）才执行完整表单清空与规格重查。

### 5.5 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| 误对 `SETTINGS_OVERVIEW` 开启轮询 | 每次轮询签发一次性 GitHub OAuth state 写 Redis、重复执行 16 个分支与写检，放大外部与缓存副作用 | 明确禁止 `SETTINGS_OVERVIEW` 设置 `pollInterval`；云存储列表改由 `CloudStorageSection` 对轻量 `CLOUD_STORAGES` 条件轮询；收敛同步仅单次显式 `refetchSettings` 或缓存回写 |
| 移动端云存储折叠时仍轮询 | 移动端未展开云存储即产生无效请求 | 条件查询由 `CloudStorageSection` 自身拥有，未挂载（折叠）时不发起任何查询；离开分类/卸载立即停止 |
| 条件查询收敛后 `skip:true` 导致界面回退旧聚合快照 | 用户看到状态倒退为瞬态/旧状态 | 轮询期间展示优先使用最新 `CLOUD_STORAGES` 数据；收敛时保留已收敛结果并单次 `refetchSettings`/回写 `SETTINGS_OVERVIEW` 缓存，同步完成后再停用条件查询；同步失败保留最新结果并提示 |
| 归档/复原失败态被误判为瞬态 | 失败后持续无限轮询 | 判定显式排除 `hasFailedArchive` / `hasFailedRestore`；重试后重新进入进行中才恢复 |
| 返回新建被误实现为重置表单或关闭弹窗 | 用户已填内容丢失或无法重试 | 返回新建仅调 `onStartupFailed`，只重置编排状态与 `setupError`/`runningHostRef`/`setupStartedRef`，保留表单字段；完整表单重置仅由关闭后重开触发 |
| 启动轮询在失败/空结果/切换 hostId 后泄漏 | 无效请求持续、状态干扰 | 停止条件覆盖启动终态、`RUNNING`、`operationId`、`cloudHost=null`、查询错误、`hostId` 变化与关闭；`hostId` 变化同时复位停止态 |
| 升级查询重叠、慢请求或切换主机 | 重复 toast、超时不触发、过期主机提示 | 串行调度保证在途≤1；代际令牌 + 一次性结算 + 独立截止定时器；升级请求返回后校验挂载与 `(controllerId, cloudHost.id)` 身份 |
| 停止确认在加载/重拉/失败期间提交旧 `force=false` | 服务端拒绝或误触发非预期停止语义 | 禁用条件覆盖 `stopping || loading || impactRefreshing || impactError || impactRefreshError`；本地记录重拉错误与重试；关闭重开提升代际丢弃过期 `refetch` 结算 |
| 详情收敛后列表摘要未同步 | 列表与详情状态不一致 | 详情瞬态→稳定回调 `onChanged` 单次刷新上下文；列表自身条件轮询也会收敛，回调幂等 |
| 后台轮询失败把页面替换成错误/空态 | 用户丢失当前内容 | 仅有数据缺失时展示阻断态；后台失败保留已有数据与反馈，不卸载内容 |
| 规格查询失败误报为空 | 用户误以为平台无可用规格 | 显式区分错误与空列表，错误提供重试；无数据时均禁止创建 |
| 修改引入契约/权限/状态机回归 | 越权或业务口径变化 | 全部复用既有鉴权查询与 mutation，不改 schema/服务端；测试覆盖既有成功路径、设置聚合不轮询与隔离边界 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 云存储列表自动刷新方式 | 对 `SETTINGS_OVERVIEW` 条件轮询 | `CloudStorageSection` 对轻量 `CLOUD_STORAGES` 条件轮询 | `CLOUD_STORAGES` 条件轮询 | 避免聚合 16 分支重复执行与重复签发一次性 OAuth state；移动端折叠时组件未挂载天然零请求；延续 `#584` 单次聚合不变量 |
| 云存储异步状态刷新方式 | 条件轮询既有查询 | 新增 SSE 事件推送 | 条件轮询 | 不改后端契约与鉴权边界；3–5s 收敛满足体验；瞬态窗口外零请求 |
| 列表收敛与聚合快照同步 | 收敛后直接 `skip` 依赖旧快照 | 保留最新结果 + 单次 `refetchSettings`/缓存回写 | 单次显式同步 + 保留最新结果 | 防止 `skip:true` 后回退旧数据；只同步一次，不形成聚合轮询 |
| 瞬态判定范围 | 仅按 status 判定（含归档/复原失败） | status + 失败子状态排除 | 排除失败等待处理态 | 失败态不会自动收敛，继续轮询无意义且产生常驻流量 |
| 详情与列表同步 | 仅详情自身刷新 | 详情收敛回调父级单次刷新 | 详情收敛回调 `onChanged` | 保证列表/摘要一致，幂等且无额外轮询通道 |
| 升级轮询机制 | 保留 `setInterval` + 请求去重 | 串行 `setTimeout` + 代际令牌 + 截止定时器 + 身份守卫 | 串行调度 + 单次结算 + 身份守卫 | 从根因消除并发重叠、重复 toast、慢请求阻塞超时与过期主机提示 |
| 配置页中间态刷新方式 | 页面级固定轮询 | 按 `STARTING`/`STOPPING` 条件刷新 | 条件刷新 | 稳定态零额外请求，进入终态自动停止 |
| 「返回新建」行为 | 关闭进度弹窗再重开新建 | 仅重置编排并回到表单、保留已填字段 | 仅重置编排 | 保留外层弹窗与用户输入，符合 PRD 目标；与完整重开重置区分 |
| 停止确认防竞态依据 | 依赖查询 `loading` 标志 | `stopping/loading/impactRefreshing/查询与本地错误` 完整禁用 + 重试 + 关闭代际守卫 | 完整禁用与代际守卫 | 对 Apollo `refetch` 失败/缓存时序/重开竞态不敏感，禁用与恢复确定 |
| 创建异常时 Hook 行为 | 吞掉异常 | 记录错误并继续抛出 | 记录并抛出 | 保持调用方既有错误映射与报价/存储刷新逻辑，同时复位内部状态 |
| 规格加载失败展示 | 与空列表合并提示 | 独立错误 + 重试 | 独立错误 + 重试 | 明确区分故障与业务空态，避免误导用户 |
| 「刷新用量」是否新增 `ATTACHED` 短窗轮询 | 新增短窗轮询 | 保持现有即时刷新 + 手动再次刷新 | 保持现状 | 后端用量采集不改变云存储状态，不在瞬态枚举与本次验收范围；避免为无状态变化的操作引入常驻/短窗流量，人类确认阶段可再评估 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `agent-api` GraphQL 查询与 mutation | 全部复用，不改 schema / resolver；不改 `githubAppUrl` OAuth state 签发语义 |
| 依赖 | Apollo Client v4 `pollInterval` / `skip` / `refetch` 既有行为 | 不新增数据层依赖；`SETTINGS_OVERVIEW` 永不传 `pollInterval` |
| 依赖 | 既有云存储状态值、归档/复原失败判定工具与错误文案映射 | 复用 `hasFailedArchive` / `hasFailedRestore` 等口径，不新增领域枚举 |
| 约束 | 不改 GraphQL/REST/OpenAPI/SSE/WebSocket 契约 | 无后端改动与发布顺序要求 |
| 约束 | `SETTINGS_OVERVIEW` 绝不轮询 | 仅首次加载与显式/收敛后单次 `refetch`；核心不变量与 `ui-ux-standards.md` 一致 |
| 约束 | 条件轮询必须有明确激活/停止条件与清理 | 无瞬态 `skip:true`；移动端折叠/关闭/卸载停止；支持 `loading && !data` 兜底 |
| 约束 | 不改变云容器/云存储状态机、权限、租户与工作区隔离、计费口径 | 前端仅展示与刷新既有服务端事实 |
| 约束 | 遵循 UI/UX 规范与前端日志约束 | 不新增微字号/硬编码色值/`console.*`；错误通过既有 UI 反馈 |
| 约束 | 领域模型零同步 | 无领域概念、聚合、状态机、权限变化，不更新 `docs/knowledges/domain` |

## 7. 项目结构

本次不新增业务目录或依赖包，模块落位如下（具体文件级改动清单由下游「实现方案」节点给出）：

```text
apps/agent-web/src/
├── components/cloud-host/      # 新建云容器弹窗、GitHub 设置进度弹窗、停止云容器弹窗交互与边界状态
├── components/settings/        # 云存储列表条件轮询（CLOUD_STORAGES）/ 详情条件轮询（CLOUD_STORAGE）/ 收敛同步
├── hooks/                      # 云容器创建编排状态机（失败复位/重置）
├── lib/                        # 云存储瞬态判定纯函数与刷新间隔常量
├── pages/                      # 设置聚合查询（仅首次/显式 refetch，绝不轮询）；控制器配置页升级串行调度、身份守卫与中间态刷新
└── graphql/                    # 不修改契约与生成物；沿用既有查询与类型
docs/product/draft/             # 关联 PRD（本节点产物）
docs/engineering/proposals/     # 本技术提案（本节点产物）
docs/knowledges/domain/         # 无变更（无领域模型影响）
```

## 8. 测试策略

> 本节只定义验证维度；测试矩阵、用例清单、任务拆解与执行编排由下游「实现方案」节点展开。

- **云存储瞬态判定纯函数**：覆盖 10 个状态、归档/复原失败子状态、空值/缺失；验证仅进行中状态返回瞬态、失败等待处理与终态返回非瞬态。
- **条件轮询生命周期**：列表有瞬态时 `CLOUD_STORAGES` 开启、无瞬态/未挂载（移动端折叠）`skip:true`、收敛后保留最新结果并仅触发一次 `refetchSettings`、离开/卸载停止；详情有瞬态时 `CLOUD_STORAGE` 开启、收敛/关闭停止；后台轮询不触发内容卸载。
- **设置聚合不轮询不变量**：验证 `SETTINGS_OVERVIEW` 查询选项从未传入非零 `pollInterval`；收敛同步只产生一次显式 `refetchSettings`，不产生周期聚合请求。
- **弹窗交互与重试**：启动失败点击「返回新建」保留外层弹窗、已填表单字段与停止云容器启动轮询；云容器 `null`、`hostId` 变化、查询错误时停止启动轮询；重新提交新 `hostId` 正常进入新流程；项目设置终态/重试恢复行为零回归。
- **升级串行调度**：慢查询不并发、成功/超时/卸载仅结算一次、成功 toast 唯一、失败恢复可重试、清理定时器无泄漏；升级请求返回前卸载或切换云容器不启动旧主机轮询/提示。
- **控制器配置页中间态**：`STARTING` / `STOPPING` 时开启条件刷新，进入稳定状态后归 0；稳定态不轮询。
- **表单与异常边界**：`createCloudHost` 抛错后 `submitting` 复位且错误可见；`StopCloudHostDialog` 初始 `loading`、重拉中、`refetch` 失败、查询错误期间确认禁用并展示重试，刷新成功后按最新会话数提交 `force`，关闭重开丢弃过期 `refetch` 结算；`CLOUD_HOST_SPECS` 错误显示重试而非空态；重开新建弹窗重置 `setupError` 与运行引用。
- **回归与契约**：既有云容器/云存储成功路径、错误映射、刷新与跳转行为保持；GraphQL 契约生成物与类型检查无漂移；不新增后端 API 测试。

## 9. 非功能需求

### 9.1 性能

| 指标 | 目标 |
|---|---|
| 云存储自动刷新间隔 | 4 秒（3–5 秒区间），仅瞬态窗口内开启 |
| 稳定态 / 无瞬态额外请求 | 0（列表 `CLOUD_STORAGES` 无瞬态 `skip:true`；详情无瞬态 `pollInterval=0`） |
| `SETTINGS_OVERVIEW` 请求次数 | 仅首次加载、显式操作后单次 `refetch`、列表收敛后单次同步；**0 次轮询** |
| 列表轮询作用域 | 仅 `CloudStorageSection` 已挂载且存在瞬态时触发轻量 `CLOUD_STORAGES`；移动端折叠/离开分类不触发 |
| 详情轮询作用域 | 仅打开且瞬态时单条 `CLOUD_STORAGE` |
| 升级查询并发 | 同一时刻至多 1 个在途查询；下一次在上一次结束后调度 |
| 配置页中间态轮询 | 仅 `STARTING` / `STOPPING` 期间每 3 秒，稳定后 0 |
| 定时器与回调清理 | 关闭/返回/切换/卸载后不再发起请求、不再更新已卸载组件状态；关闭重开丢弃过期异步结果 |

### 9.2 安全

- 不新增免鉴权路径、不改请求头与工作区上下文；所有轮询继续走既有用户 JWT 与工作区隔离查询。
- 不对 `SETTINGS_OVERVIEW` 开启轮询，避免重复签发一次性 GitHub OAuth state 写入 Redis 放大认证侧暴露面与无效状态。
- 前端不缓存或输出凭据、Token、敏感请求内容；错误展示沿用服务端脱敏后的错误与既有映射。
- 按钮禁用与错误提示不作为授权边界，规格可见性、操作权限与归属校验仍由服务端权威判定。

### 9.3 可观测性与可用性

- 不新增高频日志或 OpenTelemetry span；严格遵循前端日志出口规范（禁止 `console.*`，不打印敏感值）。
- 用户可见反馈完整：规格加载失败有重试入口；停止确认加载/刷新中有禁用反馈、刷新失败有错误与重试；后台轮询失败保留数据并可再次操作；升级成功/超时提示唯一。
- 保持现有 UI 规范：不新增 `<12px` 字号、硬编码色值或布局溢出风险；移动端云存储折叠态零额外查询且界面一致可用。
- 错误隔离：任一后台轮询失败不阻塞其他区块展示与操作；无数据时才进入既有错误/空态。

## 10. 验收标准

- [ ] 启动失败点击「返回新建」保留新建弹窗与已填表单内容并回到表单；不再继续轮询 `CLOUD_HOST`；`hostId` 变化或云容器返回 `null`/不可用时停止轮询；重新提交可正常进入新流程。
- [ ] 云容器进入 `RUNNING` 或已取得 `operationId` 后停止 `CLOUD_HOST` 启动轮询；项目设置操作终态停止、重试恢复、成功刷新跳转零回归。
- [ ] 云存储处于 `CREATING` / `ATTACHING` / `ARCHIVING`（未失败）/ `RESTORING`（未失败）/ `DESTROYING` 时，列表与详情自动更新至终态；全部收敛或归档/复原失败等待处理时停止自动刷新；详情收敛同步列表。
- [ ] 云存储列表使用既有轻量 `CLOUD_STORAGES` 条件轮询；无瞬态/移动端折叠/离开分类/卸载时不发起请求；收敛后同步设置聚合上下文且不回退旧快照；`SETTINGS_OVERVIEW` 全程零轮询。
- [ ] 升级轮询串行无并发，成功提示最多一次，超时与卸载清理正确；升级请求返回前卸载或切换云容器不启动旧主机检查；云容器 `STARTING` / `STOPPING` 时配置页自动刷新，稳定后停止，稳定态不轮询。
- [ ] `createCloudHost` 抛错后 `submitting` 复位并展示错误，可再次提交。
- [ ] 停止确认在首次 `loading`、影响范围 `refetch()`、查询错误或本地重拉失败期间禁用并展示错误/重试，刷新成功后按最新活动会话数以正确 `force` 提交；关闭重开忽略过期刷新结果。
- [ ] `CLOUD_HOST_SPECS` 加载失败展示失败与重试，不误报「暂无可用规格」，加载中/失败/无数据时禁止创建；重开新建弹窗重置 `setupError` 与运行引用。
- [ ] 无 API 契约、状态机、权限、租户/工作区隔离、计费与领域模型变更；既有成功路径与错误映射零回归。
- [ ] 测试矩阵、任务拆解与上线单由下游「实现方案」节点补齐。

## 11. 相关文档

- [关联 PRD：云容器新建、GitHub 设置弹窗与云存储异步状态体验修复](../../product/draft/20261222-cloud-host-storage-ui-refresh.md)
- [关联 Issue：Deliay/z-agent-gear#851](https://github.com/Deliay/z-agent-gear/issues/851)（关联汇总 Issue：#843）
- [前端开发规范](../frontend-rules.md)
- [前端测试架构](../frontend-testing-architecture.md)
- [UI/UX 设计规范](../ui-ux-standards.md)
- [通用开发规范](../common-rules.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [云资源与 Harness 聚合与实体](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
- [工程文档规范](../AGENTS.md)
