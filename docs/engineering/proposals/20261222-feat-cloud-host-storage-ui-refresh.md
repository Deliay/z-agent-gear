---
description: 修复 agent-web 云容器新建/GitHub 设置进度弹窗返回与轮询泄漏、云存储异步状态条件刷新、升级轮询重入及弹窗表单边界状态的技术设计（Issue #851）
type: Permanent
tags: [agent-web, 云容器, 云存储, 轮询, 弹窗交互, 前端稳定性]
---

# 云容器新建、GitHub 设置弹窗与云存储异步状态自动刷新 - 技术提案

**功能名称**：云容器新建、GitHub 设置弹窗与云存储异步状态体验修复
**关联 PRD**：[20261222-cloud-host-storage-ui-refresh.md](../../product/draft/20261222-cloud-host-storage-ui-refresh.md)
**技术提案版本**：v1.0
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
2. **云容器启动状态轮询泄漏**：`GithubSetupProgressDialog` 对 `CLOUD_HOST` 的 1.5s 轮询仅受操作终态 `pollStopped` 控制，启动失败后或已进入项目设置阶段（已拿到 `operationId`）后仍继续请求云容器状态。
3. **云存储异步状态不会自动收敛**：`CloudStorageSection`、`CloudStorageDetailDialog` 在归档/复原/重试/刷新用量后只做一次 `refetch`；当状态为 `CREATING` / `ATTACHING` / `ARCHIVING` / `RESTORING` / `DESTROYING` 等瞬态且尚未收敛时，后续不再拉取，用户需手动刷新页面。
4. **升级轮询重入**：`ControllerConfigPage` 用 `setInterval` 发起 `CLOUD_HOST` 查询，单次请求超过间隔时多个请求并发；多个响应可能同时判定版本收敛，导致重复 `toast.success`。
5. **云容器中间态页面不刷新**：云容器处于 `STARTING` / `STOPPING` 时，`ControllerConfigPage` 的 `GET_CONTROLLERS` 不会自动刷新，页面停留在中间态。
6. **弹窗表单与异常边界残留状态**：`useCloudHostProvisioning.start` 在 `createCloudHost` 抛错时未重置 `submitting`；`StopCloudHostDialog` 在影响范围 `refetch()` 期间仍可点击「继续停止」并以旧的 `activeSessionCount` 提交 `force=false`；`NewCloudHostDialog` 把 `CLOUD_HOST_SPECS` 加载错误误报为「暂无可用规格」，且重新打开时未重置 `setupError` 与 `runningHostRef`。

### 1.2 目标

- **弹窗交互与轮询收敛**：启动失败点击「返回新建」仅回到新建表单并保留外层弹窗；启动失败或进入后续阶段后立即停止 `CLOUD_HOST` 轮询；重开弹窗重置运行态引用与错误。
- **云存储异步状态自动收敛**：列表与详情中仅当存在进行中的瞬态云存储时开启条件轮询（3–5s），全部收敛或进入等待用户处理的失败态后自动停止；无额外 SSE / 后端接口变更。
- **升级与生命周期刷新正确**：升级结果查询改为串行调度，保证同一时刻最多一个在途请求且成功提示唯一；控制器配置页在云容器 `STARTING` / `STOPPING` 时按需刷新，稳定后停止。
- **表单异常边界健壮**：创建抛错后 `submitting` 复位并记录错误；停止确认在影响范围刷新期间禁用；规格加载失败可重试且区别于空列表；弹窗重开重置上一轮状态。
- **零契约与零数据影响**：不改 GraphQL / REST / OpenAPI / WebSocket / 内部接口，不改状态机、权限、租户与工作区隔离、计费与存量数据。

### 1.3 范围

**在范围内**

- `GithubSetupProgressDialog`：启动失败「返回新建」行为、云容器启动状态轮询独立停止条件、成功后一次回调与重试恢复语义保持。
- `NewCloudHostDialog`：规格查询的加载中/失败/空态区分与重试入口；重新打开时重置 `setupError`、`runningHostRef` 与既有编排状态。
- `useCloudHostProvisioning`：`createCloudHost` 失败时状态复位与错误记录；成功/失败状态机清晰。
- `CloudStorageSection` 与 `SettingsPage` 的设置聚合查询：按存在瞬态云存储条件启用/停止列表自动刷新；已销毁折叠区无需轮询。
- `CloudStorageDetailDialog`：详情存在瞬态云存储时条件轮询；收敛后同步列表；关闭/收敛停止。
- `ControllerConfigPage`：升级查询串行调度、单次结算与清理；`STARTING` / `STOPPING` 云容器条件下刷新控制器数据。
- `StopCloudHostDialog`：影响范围重拉期间确认按钮禁用及刷新前的竞态防护。
- 云存储瞬态判定纯函数与相关前端单元/组件测试。

**不在范围内**

- 任何后端服务代码、GraphQL schema 与 resolver、REST/OpenAPI、SSE (`/api/user/stream`)、WebSocket / Socket.IO 协议、MQ 事件、错误码变更。
- 新增云存储或云容器状态、修改状态机、生命周期、权限规则、租户/工作区可见性、计费金额与退款口径。
- 云存储 SSE 事件通道建设（现有 `/api/user/stream` 无云存储状态事件，新增需后端事件发布与契约扩展，排除在本需求外）。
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
            SP[SettingsPage<br/>SETTINGS_OVERVIEW 唯一拥有者]
            CS[CloudStorageSection<br/>列表 / 已销毁折叠区]
            CD[CloudStorageDetailDialog<br/>详情 / 用量 / 归档 / 复原]
            SL[cloud-storage 纯判定<br/>isTransientCloudStorage]
        end

        subgraph Controller["控制器与云容器配置"]
            CP[ControllerConfigPage<br/>云容器面板 / 生命周期刷新]
            SD[StopCloudHostDialog<br/>影响范围与确认]
            UP[升级串行调度器<br/>single-flight / 单次结算 / 清理]
        end

        NH --> PH --> GP
        SP --> CS --> CD
        SP --> SL
        CD --> SL
        CP --> UP
        CP --> SD
    end

    subgraph API["agent-api（既有 GraphQL，不变更）"]
        GQL[GraphQL Yoga<br/>cloudHost / setupOperation / specs<br/>settingsOverview / cloudStorage<br/>controllers / stopImpact]
    end

    GP -->|CLOUD_HOST 条件轮询| GQL
    GP -->|CLOUD_HOST_SETUP_OPERATION 终态前 1.5s| GQL
    NH -->|CLOUD_HOST_SPECS| GQL
    PH -->|createCloudHost / setupCloudHostGithubProject| GQL
    SP -->|SETTINGS_OVERVIEW 瞬态时 4s| GQL
    CD -->|CLOUD_STORAGE 瞬态时 4s| GQL
    CP -->|GET_CONTROLLERS STARTING/STOPPING 时 3s| GQL
    UP -->|CLOUD_HOST 串行 2s| GQL
    SD -->|CLOUD_HOST_STOP_IMPACT + refetch| GQL
```

核心原则：

- **单一查询拥有者**：每个 Apollo 查询的轮询参数只由其拥有者组件决定，避免父子组件同时对同一查询开启轮询导致重复请求。
- **条件驱动，自动收敛**：刷新只在「瞬态/中间态」存在时开启，一旦数据进入稳定态或等待用户处理态即自动关闭；不依赖后端推送与新增事件。
- **状态可重置与可重入**：弹窗打开/关闭、失败返回与重新提交均通过显式状态机复位，过期异步结果不得影响新一轮流程。
- **最小改动面**：复用既有查询、mutation、UI 组件与错误映射；不改契约、不引入依赖、不改变服务端权威边界。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端框架 | React 19+、TypeScript（strict）、Vite | 沿用现有栈，无新增依赖 |
| 数据层 | Apollo Client v4（`useQuery` / `useMutation` / `pollInterval`） | 复用既有查询与缓存；条件设置 `pollInterval` |
| 路由 | React Router v7 | 仅沿用既有会话跳转行为 |
| 样式 / UI | Tailwind CSS v4、既有 UI 组件、sonner | 不改变视觉规范与字号/语义色约束 |
| 测试 | Vitest（jsdom）+ React Testing Library；必要时浏览器模式 | 覆盖纯函数、串行调度、Hook 状态机与弹窗组件交互 |
| 后端 | 既有 `agent-api` GraphQL | **零改动**，复用现有查询与错误语义 |

### 2.3 模块划分

| 模块 | 职责 | 关键设计点 |
|---|---|---|
| 新建云容器编排模块 | `NewCloudHostDialog`、`useCloudHostProvisioning`、`GithubSetupProgressDialog` 协作完成创建、等待启动、项目设置编排 | 启动状态轮询与操作进度轮询责任分离；`onStartupFailed` 仅重置编排回到表单；Hook 失败复位；规格加载错误独立展示 |
| 云存储瞬态判定模块 | 统一判定云存储是否处于「进行中且会自动收敛」状态 | 纯函数、无 IO；覆盖创建/挂载/归档/复原/销毁并排除已失败的归档/复原 |
| 设置中心云存储刷新模块 | 设置聚合查询与云存储详情查询的条件轮询；列表/详情同步 | `SETTINGS_OVERVIEW` 仅由 `SettingsPage` 开启条件轮询；详情由 `CloudStorageDetailDialog` 独立条件轮询；收敛即停 |
| 控制器配置刷新模块 | 控制器/云容器状态条件刷新；升级轮询串行调度；停止确认竞态防护 | 条件轮询按云容器 `STARTING`/`STOPPING`；升级串行调度与代际令牌；影响范围刷新中禁用确认 |
| 非功能与一致性约束 | 轮询清理、错误隔离、无布局/契约回归 | 所有定时器/异步回调在卸载或关闭后失效；后台刷新失败保留已展示数据 |

## 3. API 契约设计

### 3.1 GraphQL Schema 与既有查询

**无 schema 变更**：不修改 `contracts/cloud-host.graphql`、`contracts/cloud-storage.graphql` 及任何 resolver、字段、参数、可空性或返回类型。前端仅调整既有查询的调用时机（条件 `pollInterval`）与错误展示。涉及查询语义如下：

| 查询 / Mutation | 调用方 | 本次使用方式与语义约束 |
|---|---|---|
| `cloudHost(id)` (`CLOUD_HOST`) | `GithubSetupProgressDialog`、`ControllerConfigPage` 升级调度 | 字段与返回语义不变；进度弹窗仅在启动阶段按 1.5s 轮询，启动终态/`RUNNING`/已取得 `operationId` 后停止；升级调度串行按 2s 查询，不并发 |
| `cloudHostSetupOperation(id)` | `GithubSetupProgressDialog` | 不变：终态前 1.5s 轮询、终态后停止、重试后恢复；成功且有 `sessionId` 的刷新与跳转行为不变 |
| `cloudHostSpecs` (`CLOUD_HOST_SPECS`) | `NewCloudHostDialog` | 不变；新增客户端三态区分：加载中 / 查询错误（可重试） / 空列表 |
| `settingsOverview` (`SETTINGS_OVERVIEW`) | `SettingsPage`（注入 Context） | 不变；仅当设置页处于云存储分类且列表中存在瞬态云存储时开启 4s 条件轮询，否则 `pollInterval=0`；`controllerId` 子页仍 `skip` |
| `cloudStorage(id)` (`CLOUD_STORAGE`) | `CloudStorageDetailDialog` | 不变；仅当弹窗打开且详情为瞬态时开启 4s 条件轮询，收敛/关闭/卸载停止 |
| `cloudStorages(...)` (`CLOUD_STORAGES`) | `CloudStorageSection` 已销毁折叠区、`NewCloudHostDialog` 可挂载存储 | 不变；已销毁折叠区仅展示 `DESTROYED`/`CREATE_FAILED` 终态，无需轮询；新建弹窗不新增轮询 |
| `controllers` (`GET_CONTROLLERS`) | `ControllerConfigPage` | 不变；仅当云容器为 `STARTING`/`STOPPING` 且未删除时按 3s 条件轮询，稳定后停止 |
| `cloudHostStopImpact(id)` (`CLOUD_HOST_STOP_IMPACT`) | `StopCloudHostDialog` | 不变；重拉期间由客户端状态禁用确认，不依赖查询参数变化 |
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
  - 停止确认刷新期间：确认按钮禁用（可按需展示刷新中语义），刷新失败仍进入错误态并提供重试。
  - 升级成功/超时提示沿用既有文案，仅保证单次结算。
- 错误隔离：后台条件轮询失败不卸载当前已渲染内容、不清空已有数据；无数据时才进入既有加载/错误分支。

### 3.4 鉴权与多租户 / 工作区边界

- 所有查询与 mutation 继续沿用现有用户 JWT 与 `x-workspace-id` 上下文，不新增免鉴权入口、不改变请求头与缓存策略。
- 条件轮询只是对既有授权查询的重复调用，不缓存跨用户/跨租户数据，不绕过服务端归属、可见性与权限校验。
- 云存储列表来自 `SETTINGS_OVERVIEW` 当前工作区数据，详情查询与操作继续由服务端按当前工作区与操作人校验；`SettingsPage` 在控制器配置子页（`controllerId` 存在）继续跳过聚合查询，不产生额外请求。
- 新建云容器时的规格可见性、Github 账号锁定、创建权限等仍由服务端权威校验；前端对规格加载失败、按钮禁用只做交互引导。
- 前端不打印凭据、Token 或敏感数据；新增逻辑遵循 `apps/agent-web/AGENTS.md` 与 `docs/engineering/frontend-rules.md` 的日志与平台约束。

## 4. 数据模型

### 4.1 数据库与缓存

**无数据库、索引、迁移、Redis 键或后端缓存变更**。本次不新增/修改任何集合、字段、索引、TTL 与持久化配置；Apollo 客户端缓存字段结构不变，仅由轮询触发既有查询的网络刷新。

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

刷新间隔统一取 4 秒（位于 3–5 秒目标区间内），由前端常量表达；列表与详情共用同一判定函数，避免两处判定漂移。

#### 4.2.2 云容器新建编排状态

| 状态 | 关键字段 | 进入条件 | 退出/轮询约束 |
|---|---|---|---|
| 表单态（idle） | `hostId=null`、`operationId=null`、`submitting=false`、`setupError=null` | 初始 / 重开弹窗 / 启动失败返回新建 / 关闭重置 | 提交后进入提交中 |
| 提交中（submitting） | `submitting=true`，错误清空 | `start()` 开始 | 成功写入 `hostId`；失败必须复位 `submitting=false` 并记录错误 |
| 等待启动（starting） | `hostId!=null`、`operationId=null` | 创建成功 | `CLOUD_HOST` 以 1.5s 条件轮询；`RUNNING` 触发一次项目准备；启动失败或终态立即停止轮询 |
| 项目设置中（setup） | `hostId` 已存在且 `operationId!=null` | `setupCloudHostGithubProject` 返回操作单 | 云容器启动状态轮询停止；仅操作进度按既有 1.5s 轮询 |
| 操作终态（setup terminal） | 操作状态为 `SUCCEEDED` / `FAILED` | 操作单返回终态 | 操作进度轮询停止；失败可重试并恢复；成功按既有流程刷新并跳转 |
| 启动失败返回（back to form） | `reset()` 清空 `hostId`/`operationId`，重置编排一次性标记与 `setupError` | 点击「返回新建」 | 外层新建弹窗保持 `open`，不触发外层关闭；可重新提交 |

#### 4.2.3 升级与停止确认状态

| 状态 | 约束 |
|---|---|
| 升级调度空闲 | 无定时器、无在途请求 |
| 升级调度进行中 | 同一时刻至多一个在途 `CLOUD_HOST` 查询；下一次仅在上一次结束后调度；按代际令牌丢弃过期响应；成功/超时/卸载仅结算一次 |
| 停止影响范围最新 | 查询成功返回且无在途 `refetch`，确认按钮可用，按当前 `activeSessionCount` 决定 `force` |
| 停止影响范围刷新中 | `refetch()` 进行中，确认按钮禁用，禁止发起停止提交 |
| 停止影响范围错误 | 展示既有错误与重试，不启用确认提交错误参数 |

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
        alt 云容器启动失败
            GQL-->>GP: status=FAILED + failureReason
            Note over GP: 计算启动轮询停止条件=true<br/>立即停止 cloudHost 轮询
            U->>GP: 点击「返回新建」
            GP->>NH: onStartupFailed()（不调用 onClose）
            NH->>PH: reset()
            NH->>NH: 清空 setupError / runningHostRef / setupStartedRef
            Note over NH: 外层弹窗保持打开，返回表单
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

1. **轮询责任分离**：操作进度轮询保持现状（`pollStopped` 终态停止、重试恢复）；云容器启动轮询由独立条件 `hostPollStopped` 控制：当已取得云容器终态/启动失败证据、云容器进入 `RUNNING`（启动成功），或已取得 `operationId`（已进入项目设置）时停止，`CLOUD_HOST` 查询 `pollInterval` 置 0。即使操作查询仍在运行或尚未创建，也不会泄漏启动轮询。
2. **返回新建只做数据重置，不关闭外层弹窗**：「返回新建」仅触发父级 `onStartupFailed`，由父级重置编排状态、`setupError`、`setupStartedRef`、`runningHostRef` 并调用 `provisioning.reset()`，使 `hostId` 为空、`NewCloudHostDialog` 重新渲染表单；关闭行为仍只由关闭按钮/遮罩触发 `onClose`。
3. **一次性回调与代际隔离**：`onHostRunning` 以 `hostId` 为键保证同一云容器只触发一次项目准备；返回新建或重开弹窗清空运行引用与一次性标记，新 `hostId` 可重新触发。操作成功后的工作目录刷新、首页刷新、跳转会话与关闭逻辑保持现状。
4. **失败留痕与可重试**：启动失败时保留失败原因与提示；返回新建后可修改表单重新创建；不自动重建实例，避免产生意外计费。

### 5.2 云存储异步状态条件轮询

```mermaid
stateDiagram-v2
    [*] --> Idle: 无瞬态云存储 / 未展示云存储分类
    Idle --> Polling: 列表(云存储分类可见)或详情中存在 isTransientCloudStorage
    Polling --> Polling: 每次刷新完成后仍存在瞬态
    Polling --> Idle: 全部瞬态收敛, 或仅剩失败等待处理/稳定终态
    Polling --> Idle: 关闭详情 / 切换分类 / 页面卸载
    Idle --> Polling: 新操作后刷新出现瞬态（如重试归档/复原）
```

```mermaid
sequenceDiagram
    participant U as 用户
    participant SP as SettingsPage（SETTINGS_OVERVIEW 拥有者）
    participant CS as CloudStorageSection
    participant CD as CloudStorageDetailDialog
    participant P as isTransientCloudStorage
    participant GQL as GraphQL

    U->>CS: 触发归档/复原/重试/刷新用量
    CS->>GQL: 执行 mutation 并立即 refetchAll()
    GQL-->>CS: 返回最新存储列表
    CS->>SP: 通过 Context 数据更新
    SP->>P: 检查当前工作区列表是否存在瞬态
    alt 存在瞬态且处于云存储分类
        loop 每 4 秒，直至无瞬态
            SP->>GQL: SETTINGS_OVERVIEW 条件轮询
            GQL-->>SP: 更新 cloudStorages 等聚合数据
        end
    else 无瞬态或离开云存储分类/卸载
        Note over SP: pollInterval=0，不发起请求
    end

    U->>CD: 打开云存储详情
    CD->>P: 判定当前详情是否瞬态
    alt 瞬态
        loop 每 4 秒，直至收敛或关闭
            CD->>GQL: CLOUD_STORAGE 条件轮询
            GQL-->>CD: 更新状态/归档/复原/失败原因
        end
        CD->>CS: 瞬态 → 稳定时触发 onChanged 同步列表（幂等）
    else 稳定或关闭/卸载
        Note over CD: pollInterval=0
    end
```

设计要点：

1. **统一纯判定**：在云存储前端工具模块提供 `isTransientCloudStorage`（语义见 §4.2.1），以 `status` 结合 `hasFailedArchive` / `hasFailedRestore` 判定；`ARCHIVING` / `RESTORING` 失败态不纳入瞬态，避免用户离开页面期间产生无限轮询。重试归档/复原后服务端会进入进行中状态，下一次即时刷新后条件自动重新成立。
2. **列表复用设置聚合查询**：遵循设置中心「单次 `SETTINGS_OVERVIEW` 聚合查询、不拆分独立轮询」的约束，不在 `CloudStorageSection` 新增独立 `CLOUD_STORAGES` 轮询。由 `SettingsPage` 基于 `settingsData.settingsOverview.cloudStorages` 与当前分类计算是否开启条件轮询，`pollInterval` 取 `4000` 或 `0`；离开云存储分类、进入 `controllerId` 子页（`skip`）或组件卸载时不会轮询。
3. **详情独立条件轮询**：`CloudStorageDetailDialog` 自己拥有 `CLOUD_STORAGE` 查询，`pollInterval` 仅在 `open && storageId && isTransientCloudStorage(storage)` 时为 4000，否则 0；关闭、切换 `storageId`、组件卸载自动停止。详情状态由瞬态进入稳定时通过 `onChanged` 触发一次父级刷新，使列表、云容器配置页存储摘要等同步；列表自身若也在轮询则回调幂等。
4. **不卸载与不闪烁**：沿用既有 `loading && !data` 判定，轮询期间保留已渲染内容；错误分支仅在无已有数据时作为阻断态展示，后台轮询失败保留上次数据与既有错误反馈，不将页面替换为空态/加载态。
5. **已销毁折叠区不轮询**：`CLOUD_STORAGES(includeDestroyed: true)` 仅筛选 `DESTROYED` / `CREATE_FAILED` 终态展示；`DESTROYING` 处于进行中且不在折叠区，仍由主列表数据覆盖并参与瞬态判定。
6. **不采用 SSE**：复用现有条件轮询，避免修改后端事件流契约；4 秒间隔对归档/复原类耗时操作体验足够且流量受瞬态窗口限制。

### 5.3 升级轮询串行化与控制器配置页中间态刷新

```mermaid
sequenceDiagram
    participant U as 用户
    participant CP as ControllerConfigPage
    participant SCH as 升级串行调度器
    participant GQL as GraphQL

    U->>CP: 点击「立即升级」
    CP->>GQL: upgradeCloudHostAgentGear(controllerId)
    alt 请求失败
        GQL-->>CP: 错误
        CP->>CP: 提示错误，按钮恢复，不启动轮询
    else 请求成功
        GQL-->>CP: accepted
        CP->>SCH: startUpgradePolling(startedAt)
        SCH->>GQL: 立即查询 cloudHost(id)（在途=1）
        GQL-->>SCH: 返回版本信息
        alt 当前版本 === 最新版本
            SCH->>CP: 结算成功（仅一次）
            CP->>U: toast.success 一次
            Note over SCH: 清理调度与截止定时器
        else 未收敛
            SCH->>SCH: 上一次结束后再 setTimeout(2s)
            loop 串行直至收敛/超时/卸载
                SCH->>GQL: 查询 cloudHost(id)（在途始终≤1）
                GQL-->>SCH: 更新版本
            end
        end
        opt 3 分钟超时或页面卸载
            SCH->>SCH: 关闭调度标记/代际失效，清理定时器
            SCH->>CP: 超时仅结算一次并提示（卸载不提示）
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
2. **单次结算与代际令牌**：每次 upgrades 启动递增代际令牌（generation），查询返回、超时与卸载回调均校验代际；成功判定需 `currentVersion && latestVersion && 相等` 且未结算。使用一次性 `settled` 标记保证成功提示、超时提示、`setUpgrading(false)` 与 `onUpgraded` 只触发一次；独立截止定时器在 3 分钟到达时结算超时并使在途结果失效，避免慢查询阻塞超时提示。
3. **清理完整**：卸载、组件关闭、重新发起升级时清空待执行定时器与截止定时器，递增代际使旧请求结果被忽略；`mounted` 保护保留。
4. **配置页条件刷新**：`GET_CONTROLLERS` 查询仅当命中控制器且 `controller.type === 'cloud'`、`cloudHost` 存在未软删且状态为 `STARTING` / `STOPPING` 时设置 `pollInterval=3000`，其余情况为 0；状态数据更新后条件自动失效并停止轮询。保留 `loading && !data` 兜底，避免轮询时卸载页面。
5. **停止确认防竞态**：`StopCloudHostDialog` 在每次主动重拉影响范围（包括自动停止返回空值/抛错后的 `refetch`）期间维护本地 `impactRefreshing` 标志，`try/finally` 复位；「继续停止」按钮在 `stopping || impactRefreshing || 影响范围存在查询错误` 时禁用，刷新完成后按最新 `activeSessionCount` 计算 `force` 再提交。不依赖 Apollo 是否触发 `loading` 的时序差异，保证全链路禁用与可恢复。

### 5.4 新建云容器弹窗与编排异常边界

```mermaid
flowchart TD
    A[打开新建云容器弹窗] --> B[重置表单/编排状态<br/>setupError、runningHostRef、setupStartedRef、provisioning]
    B --> C[查询规格 CLOUD_HOST_SPECS]
    C --> D{规格数据状态}
    D -->|加载中且无数据| E[展示正在加载规格]
    D -->|查询错误且无可用数据| F[展示规格加载失败 + 重试按钮<br/>禁止创建]
    F -->|点击重试| C
    D -->|无错误且列表为空| G[展示暂无可用规格, 请联系管理员<br/>禁止创建]
    D -->|有规格| H[展示规格列表并允许选择]
    H --> I[提交创建]
    I --> J{createCloudHost 结果}
    J -->|成功| K[进入启动与项目设置进度]
    J -->|抛错| L[hook 复位 submitting=false 并记录 error<br/>表单展示错误, 按钮恢复可用]
    L --> I
    K -->|启动失败返回新建| B
```

设计要点：

1. **Hook 失败状态复位**：`useCloudHostProvisioning.start` 进入时写 `submitting=true, error=null, hostId=null, operationId=null`；成功写 `hostId` 并复位 `submitting=false`；`createCloudHost` 抛出异常时在 `catch` 中写 `submitting=false` 与错误信息后**继续抛出**，由 `NewCloudHostDialog` 复用既有 `handleCreateError` 做错误文案映射、报价与存储列表刷新。这样既保证 Hook 状态一致，又不改变调用方错误映射契约；再次提交会清除上一轮错误。
2. **规格三态**：`NewCloudHostDialog` 读取规格查询的 `loading`、`error`、`refetch`，按「有数据优先展示 → 加载中且无数据 → 错误且无数据 → 无错误且空列表」顺序渲染；加载失败展示明确错误与重试（调用 `refetch`），无可用规格沿用既有文案。`specsUnavailable` 仍覆盖加载中/错误/空列表，确保无法创建。
3. **重开重置**：打开弹窗的重置副作用补充清空 `setupError` 与 `runningHostRef.current = null`，并保留 `setupStartedRef=false`、`provisioning.reset()` 与既有表单重置；确保关闭时残留的错误提示或运行引用不会影响下一次打开。
4. **返回新建联动**：`GithubSetupProgressDialog` 的「返回新建」只调用 `onStartupFailed`，父级清空 `setupError`、重置编排与运行引用后回到表单；不再调用关闭外层弹窗的 `onClose`。

### 5.5 风险与应对

| 风险 | 影响 | 应对 |
|---|---|---|
| 云存储列表 4s 轮询使设置聚合查询整体变重 | 其他设置分支数据被附带刷新 | 仅云存储分类激活且存在瞬态时开启，离开/收敛即停；详情只轮询单条存储查询 |
| 归档/复原失败态被误判为瞬态 | 失败后持续无限轮询 | 判定显式排除 `hasFailedArchive` / `hasFailedRestore`；重试后重新进入进行中才恢复 |
| 返回新建后误关闭外层弹窗或残留上一轮运行引用 | 用户需重填或无法重新发起项目设置 | 返回仅调 `onStartupFailed`；父级清空 `setupError` / `runningHostRef` / `setupStartedRef` / 编排状态；以新 `hostId` 重新触发 |
| 升级查询重叠或慢请求导致重复成功提示 / 超时不触发 | 重复 toast、状态卡住 | 串行调度保证在途≤1；代际令牌 + 一次性结算 + 独立截止定时器；卸载清理 |
| 详情收敛后列表摘要未同步 | 列表与详情状态不一致 | 详情瞬态→稳定回调 `onChanged`；列表自身轮询也会收敛，回调幂等 |
| 后台轮询失败把页面替换成错误/空态 | 用户丢失当前内容 | 仅有数据缺失时展示阻断态；后台失败保留已有数据与反馈，不卸载内容 |
| 停止确认在刷新期间提交旧 `force=false` | 服务端拒绝或误触发强制语义 | 刷新中/查询错误时禁用确认，完成后按最新活动会话数提交 |
| 规格查询失败误报为空 | 用户误以为平台无可用规格 | 显式区分错误与空列表，错误提供重试；无数据时均禁止创建 |
| 修改引入契约/权限/状态机回归 | 越权或业务口径变化 | 全部复用既有鉴权查询与 mutation，不改 schema/服务端；测试覆盖既有成功路径与隔离边界 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 云存储异步状态刷新方式 | 条件轮询既有查询 | 新增 SSE 事件推送 | 条件轮询 | 不改后端契约与鉴权边界；3–5s 收敛满足体验；瞬态窗口外零请求 |
| 云存储列表轮询归属 | `CloudStorageSection` 新增独立 `CLOUD_STORAGES` 轮询 | 在 `SettingsPage` 的 `SETTINGS_OVERVIEW` 上条件开启 | 复用设置聚合查询 | 保持设置中心单次聚合与当前工作区数据一致性，避免同一列表出现双查询与双轮询 |
| 瞬态判定范围 | 仅按 status 判定（含归档/复原失败） | status + 失败子状态排除 | 排除失败等待处理态 | 失败态不会自动收敛，继续轮询无意义且产生常驻流量 |
| 详情与列表同步 | 仅详情自身刷新 | 详情收敛回调父级刷新 | 详情收敛回调 `onChanged` | 保证列表/摘要一致，幂等且无额外轮询通道 |
| 升级轮询机制 | 保留 `setInterval` + 请求去重 | 串行 `setTimeout` + 代际令牌 + 截止定时器 | 串行调度 + 单次结算 | 从根因消除并发重叠、重复 toast 与慢请求阻塞超时 |
| 配置页中间态刷新方式 | 页面级固定轮询 | 按 `STARTING`/`STOPPING` 条件刷新 | 条件刷新 | 稳定态零额外请求，进入终态自动停止 |
| 「返回新建」行为 | 关闭进度弹窗再重开新建 | 仅重置编排并回到表单 | 仅重置编排 | 保留外层弹窗与用户输入，符合 PRD 目标 |
| 停止确认防竞态依据 | 依赖查询 `loading` 标志 | 本地刷新中标志 + 错误态 | 本地刷新中标志 | 对 Apollo refetch/缓存时序不敏感，禁用与恢复确定 |
| 创建异常时 Hook 行为 | 吞掉异常 | 记录错误并继续抛出 | 记录并抛出 | 保持调用方既有错误映射与报价/存储刷新逻辑，同时复位内部状态 |
| 规格加载失败展示 | 与空列表合并提示 | 独立错误 + 重试 | 独立错误 + 重试 | 明确区分故障与业务空态，避免误导用户 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `agent-api` GraphQL 查询与 mutation | 全部复用，不改 schema / resolver |
| 依赖 | Apollo Client v4 `pollInterval` / `refetch` / `useQuery` 既有行为 | 不新增数据层依赖 |
| 依赖 | 既有云存储状态值、归档/复原失败判定工具与错误文案映射 | 复用 `hasFailedArchive` / `hasFailedRestore` 等口径，不新增领域枚举 |
| 约束 | 不改 GraphQL/REST/OpenAPI/SSE/WebSocket 契约 | 无后端改动与发布顺序要求 |
| 约束 | 不改变云容器/云存储状态机、权限、租户与工作区隔离、计费口径 | 前端仅展示与刷新既有服务端事实 |
| 约束 | 设置中心聚合查询单一拥有者 | 不对 `SETTINGS_OVERVIEW` 增加第二处独立轮询 |
| 约束 | 轮询必须有停止条件与清理 | 支持 `loading && !data` 兜底，避免轮询卸载内容与定时器泄漏 |
| 约束 | 遵循 UI/UX 规范与前端日志约束 | 不新增微字号/硬编码色值/`console.*`；错误通过既有 UI 反馈 |
| 约束 | 领域模型零同步 | 无领域概念、聚合、状态机、权限变化，不更新 `docs/knowledges/domain` |

## 7. 项目结构

本次不新增业务目录或依赖包，模块落位如下（具体文件级改动清单由下游「实现方案」节点给出）：

```text
apps/agent-web/src/
├── components/cloud-host/      # 新建云容器弹窗、GitHub 设置进度弹窗、停止云容器弹窗交互与边界状态
├── components/settings/        # 云存储列表与详情弹窗的条件刷新与收敛同步
├── hooks/                      # 云容器创建编排状态机（失败复位/重置）
├── lib/                        # 云存储瞬态判定纯函数与刷新间隔常量
├── pages/                      # 设置聚合查询条件轮询、控制器配置页升级串行调度与中间态刷新
└── graphql/                    # 不修改契约与生成物；沿用既有查询与类型
docs/product/draft/             # 关联 PRD（本节点产物）
docs/engineering/proposals/     # 本技术提案（本节点产物）
docs/knowledges/domain/         # 无变更（无领域模型影响）
```

## 8. 测试策略

> 本节只定义验证维度；测试矩阵、用例清单、任务拆解与执行编排由下游「实现方案」节点展开。

- **云存储瞬态判定纯函数**：覆盖 10 个状态、归档/复原失败子状态、空值/缺失；验证仅进行中状态返回瞬态、失败等待处理与终态返回非瞬态。
- **条件轮询生命周期**：覆盖列表/详情有瞬态时 `pollInterval` 开启、收敛后归 0、离开分类/关闭详情/卸载后停止；无瞬态时不开启；后台轮询不触发内容卸载。
- **弹窗交互与重试**：启动失败点击「返回新建」保留外层弹窗并回到表单、停止云容器启动轮询；重新提交新 `hostId` 正常进入新流程；项目设置终态/重试恢复行为零回归。
- **升级串行调度**：慢查询不并发、成功/超时/卸载仅结算一次、成功 toast 唯一、失败恢复可重试、清理定时器无泄漏。
- **控制器配置页中间态**：`STARTING` / `STOPPING` 时开启条件刷新，进入稳定状态后归 0；稳定态不轮询。
- **表单与异常边界**：`createCloudHost` 抛错后 `submitting` 复位且错误可见；`StopCloudHostDialog` 影响范围刷新中确认禁用、完成后按最新会话数提交 `force`；`CLOUD_HOST_SPECS` 错误显示重试而非空态；重开新建弹窗重置 `setupError` 与运行引用。
- **回归与契约**：既有云容器/云存储成功路径、错误映射、刷新与跳转行为保持；GraphQL 契约生成物与类型检查无漂移；不新增后端 API 测试。

## 9. 非功能需求

### 9.1 性能

| 指标 | 目标 |
|---|---|
| 云存储自动刷新间隔 | 4 秒（3–5 秒区间），仅瞬态窗口内开启 |
| 稳定态额外请求 | 0（列表与详情均无瞬态时 `pollInterval=0`） |
| 列表轮询作用域 | 仅设置中心云存储分类且存在瞬态时触发 `SETTINGS_OVERVIEW`；详情仅单条 `CLOUD_STORAGE` |
| 升级查询并发 | 同一时刻至多 1 个在途查询；下一次在上一次结束后调度 |
| 配置页中间态轮询 | 仅 `STARTING` / `STOPPING` 期间每 3 秒，稳定后 0 |
| 定时器与回调清理 | 关闭/返回/切换/卸载后不再发起请求、不再更新已卸载组件状态 |

### 9.2 安全

- 不新增免鉴权路径、不改请求头与工作区上下文；所有轮询继续走既有用户 JWT 与工作区隔离查询。
- 前端不缓存或输出凭据、Token、敏感请求内容；错误展示沿用服务端脱敏后的错误与既有映射。
- 按钮禁用与错误提示不作为授权边界，规格可见性、操作权限与归属校验仍由服务端权威判定。

### 9.3 可观测性与可用性

- 不新增高频日志或 OpenTelemetry span；严格遵循前端日志出口规范（禁止 `console.*`，不打印敏感值）。
- 用户可见反馈完整：规格加载失败有重试入口；停止确认刷新中有禁用反馈；后台轮询失败保留数据并可再次操作；升级成功/超时提示唯一。
- 保持现有 UI 规范：不新增 `<12px` 字号、硬编码色值或布局溢出风险；移动端与桌面端一致可用。
- 错误隔离：任一后台轮询失败不阻塞其他区块展示与操作；无数据时才进入既有错误/空态。

## 10. 验收标准

- [ ] 启动失败点击「返回新建」保留新建弹窗并回到表单，已填内容保留；不再继续轮询 `CLOUD_HOST`，且重新提交可正常进入新流程。
- [ ] 云容器进入 `RUNNING` 或已取得 `operationId` 后停止 `CLOUD_HOST` 启动轮询；项目设置操作终态停止、重试恢复、成功刷新跳转零回归。
- [ ] 云存储处于 `CREATING` / `ATTACHING` / `ARCHIVING`（未失败）/ `RESTORING`（未失败）/ `DESTROYING` 时，列表与详情自动更新至终态；全部收敛或归档/复原失败等待处理时停止自动刷新；详情收敛同步列表。
- [ ] 无瞬态云存储时不开启自动刷新；关闭详情/离开云存储分类/卸载后停止；轮询期间不卸载内容。
- [ ] 升级轮询串行无并发，成功提示最多一次，超时与卸载清理正确；云容器 `STARTING` / `STOPPING` 时配置页自动刷新，稳定后停止，稳定态不轮询。
- [ ] `createCloudHost` 抛错后 `submitting` 复位并展示错误，可再次提交。
- [ ] 停止确认在影响范围 `refetch()` 期间禁用，完成后按最新活动会话数以正确 `force` 提交。
- [ ] `CLOUD_HOST_SPECS` 加载失败展示失败与重试，不误报「暂无可用规格」，失败/无数据时禁止创建；重开新建弹窗重置 `setupError` 与运行引用。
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
