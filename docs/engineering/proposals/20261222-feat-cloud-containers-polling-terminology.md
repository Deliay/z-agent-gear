---
description: 管理后台容器运行时实例页与工作负载日志弹窗的按需轮询、隐藏标签页暂停、刷新失败提示、终态操作禁用及云容器术语文案与部署资料清理的技术设计（Issue #852）
type: Permanent
tags: [admin-web, 云容器, 轮询, 交互, 术语, 部署文档]
---

# 云容器管理页轮询优化与术语一致性 - 技术提案

**功能名称**：云容器管理页轮询优化与术语一致性
**关联 PRD**：[20261222-cloud-containers-polling-terminology.md](../../product/draft/20261222-cloud-containers-polling-terminology.md)
**技术提案版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**关联 Issue**：[Deliay/z-agent-gear#852](https://github.com/Deliay/z-agent-gear/issues/852)（关联汇总 Issue：#843）
**feat-branch**：`feature/20261222-cloud-containers-polling-terminology`
**目标分支**：`main`
**领域模型影响**：无影响。`docs/knowledges/domain/01-通用语言-术语表.md` 已确立「云容器（CloudHost）/ 容器运行时实例（CloudContainer）/ 云存储（CloudStorage）/ Harness」术语与边界；本次仅做管理后台呈现与交互优化、文案对齐及部署注释/文档旧称清理，不新增或修改领域概念、聚合、状态机、权限、计费与上下文边界，领域模型文档无需变更。

> 本方案只写技术设计，不写实现步骤。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

管理后台（`apps/admin-web`）的容器运行时实例管理与工作负载执行日志弹窗存在三处可改进点：

1. **日志弹窗固定轮询不收敛**：`WorkloadLogsDialog` 通过 Apollo `useQuery` 的 `pollInterval: 5000` 持续轮询 `adminCloudContainerWorkloadLogs(containerId)`，未根据容器状态与执行记录状态（`PENDING` / `RUNNING` / `SUCCESS` / `FAILED` / `TIMEOUT`）判断是否仍需要刷新。终态容器或全部记录收敛后仍持续请求。
2. **列表页轮询与异常反馈不完整**：`CloudContainersPage` 固定以 `pollInterval: 10000` 轮询，不感知标签页可见性；已有缓存数据后刷新失败时既不整页报错也无任何提示，错误被静默忽略；列表对 `EXITED` / `FAILED` / `DESTROYING` 终态容器仍提供可点击的「强制销毁」按钮。
3. **术语文案不统一**：管理后台启动弹窗将 `HARNESS` 类工作负载分组标题写为「容器运行时实例（harness）」，与领域术语「云容器 / 容器运行时实例 / Harness」边界不符；工作区云存储说明写「销毁云容器时自动归档」，与云存储实际支持「停止云容器时可选归档」的规则不一致；`deploy/` 下 worker 入口脚本注释、K8s 部署配置注释与 worker/archiver 镜像构建说明文档仍残留旧称「云电脑」。

### 1.2 目标

- 工作负载日志弹窗仅在「容器非终态且仍存在 `PENDING`/`RUNNING` 记录」时启用 5s 轮询，其余情况停止自动轮询；保留手动刷新与选中项保持逻辑。
- 容器运行时实例列表在 `document.hidden` 时暂停 10s 轮询，标签页重新可见后恢复并可立即补拉；已有数据后刷新失败通过 toast 显式提示，与 `CloudHostSpecsPage` / `CloudWorkloadsPage` 的错误规范对齐，同时避免连续失败 toast 刷屏。
- 对 `EXITED` / `FAILED` / `DESTROYING` 终态容器禁用「强制销毁」按钮（展示层守卫，服务端幂等语义不变）。
- 统一管理后台与云存储说明的术语文案（云容器 / 容器运行时实例 / Harness），将云存储归档说明修正为「停止云容器时可选归档」；清理 `deploy/` 注释与文档中的「云电脑」旧称，运行逻辑零变化。
- 不修改任何 GraphQL/OpenAPI/WebSocket 契约、数据库/缓存模型、鉴权与多租户边界、状态机与计费口径。

### 1.3 范围

**在范围内**

- `apps/admin-web`：工作负载执行日志弹窗的轮询条件与生命周期治理；容器运行时实例列表页的可见性感知轮询、刷新失败 toast 与终态销毁按钮禁用；管理后台导航/启动弹窗/工作负载相关文案的术语对齐。
- `apps/agent-web`：设置中心云存储区块的说明文案对齐「停止云容器时可选归档」。
- `deploy/`：worker 入口脚本注释、cloud-controller K8s 配置注释、worker 与 archiver 镜像构建说明文档中的「云电脑」旧称清理（仅注释/文档，不改脚本逻辑与环境变量/配置值）。
- 前端单测断言同步（既有轮询、错误降级与文案断言需随行为更新）。

**不在范围内**

- 任何 GraphQL schema、OpenAPI、WebSocket 消息、内部 REST 契约与错误码变更；不新增后端接口或订阅。
- 后端服务（`servers/admin-api`、`servers/agent-api`、`servers/cloud-controller` 等）逻辑、权限、状态机、计费与数据库/缓存变更。
- 工作负载日志弹窗的页面布局、记录选择规则、脚本/参数/输出展示与手动刷新交互变更。
- 云存储归档规则本身与停止云容器对话框的归档勾选行为变更。
- 其他管理后台页面的轮询策略、错误提示或加载态改造（仅复用既有规范）。
- `servers/`、`packages/` 中与本次无关的历史旧称批量清理；历史已发布/已归档文档追溯改写。
- 任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
graph TD
    subgraph AdminWeb["admin-web（React 19 + Apollo Client v4）"]
        PAGE[CloudContainersPage<br/>容器运行时实例管理]
        VIS[文档可见性订阅<br/>document.hidden / visibilitychange]
        LOGS[WorkloadLogsDialog<br/>工作负载执行日志]
        PAGELOGIC[轮询与交互派生状态<br/>可见性暂停 / 刷新失败提示 / 终态守卫]
        TERMS[管理后台文案<br/>导航 / 启动弹窗 / 工作负载说明]
        PAGE --> VIS
        PAGE --> PAGELOGIC
        PAGE --> LOGS
        PAGE --> TERMS
        LOGS --> PAGELOGIC
    end

    subgraph AgentWeb["agent-web"]
        STORAGE[设置中心 · 云存储区块<br/>归档说明文案]
    end

    subgraph Contracts["既有契约（无变更）"]
        Q1[adminCloudContainers<br/>adminCloudContainerControlPlane]
        Q2[adminCloudContainerWorkloadLogs]
        M1[adminStartCloudContainer<br/>adminDestroyCloudContainer]
        ENUM[CloudContainerStatus<br/>CloudWorkloadLogStatus]
    end

    subgraph Backend["admin-api（无变更）"]
        GQL[GraphQL Resolver / admin JWT 鉴权]
        CTRL[cloud-controller 代理<br/>控制面降级只读落库]
    end

    subgraph Deploy["deploy/（仅注释与文档）"]
        DOC[worker 入口脚本注释<br/>K8s 配置注释<br/>worker / archiver BUILD.md]
    end

    PAGELOGIC --> Q1
    PAGELOGIC --> Q2
    PAGE --> M1
    Q1 --> GQL
    Q2 --> GQL
    M1 --> GQL
    GQL --> CTRL
    ENUM -.类型约束.-> PAGELOGIC
    DOC -.术语对齐.-> TERMS
```

核心原则：

- **服务端仍是正确性边界**：轮询收敛、按钮禁用、术语清理均为前端呈现/交互优化与部署资料整理，不改变服务端状态机、鉴权与幂等语义。
- **零契约变更**：复用既有 `adminCloudContainers` / `adminCloudContainerWorkloadLogs` 查询与状态枚举；不新增请求、事件或错误码。
- **零卸载刷新**：所有轮询条件变化只调整查询的 `pollInterval`，加载分支继续使用 `loading && !data`，不因轮询卸载页面、关闭弹窗或重置输入。

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 管理后台前端 | React 19、TypeScript（strict）、Apollo Client v4、Tailwind CSS v4、sonner toast | 沿用；新增文档可见性订阅与派生轮询条件 |
| 前台前端 | React 19、TypeScript（strict） | 仅设置中心云存储说明文案调整 |
| 测试 | Vitest + React Testing Library（jsdom） | 既有框架/套件；同步前端单测断言 |
| 后端 API | Node.js + Express + GraphQL Yoga | 无变更 |
| 数据库 / 缓存 | MongoDB / Redis | 无 Schema、索引、缓存键变更 |
| 部署资料 | Bash 注释、K8s YAML 注释、Markdown | 仅术语清理，不改运行行为与配置值 |

### 2.3 模块划分

```mermaid
graph LR
    subgraph AdminApplication["admin-web 应用层"]
        A[容器运行时实例管理页] --> B[可见性感知轮询]
        A --> C[刷新失败提示]
        A --> D[终态销毁按钮守卫]
        A --> E[工作负载日志弹窗]
        E --> F[日志轮询收敛判定]
        G[管理后台术语与分组文案]
    end

    subgraph Shared["共享派生规则"]
        B --> H[轮询间隔派生<br/>可见 ? 10s : 暂停]
        F --> I[日志轮询派生<br/>非终态 && 存在未收敛记录 ? 5s : 停止]
        D --> J[容器终态集合<br/>EXITED / FAILED / DESTROYING]
        C --> K[错误提示去重状态]
    end
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 容器运行时实例管理页 | 展示列表、控制面离线横幅、启动/销毁/日志入口；组合刷新与交互派生逻辑 | 查询保持 `loading && !data`；`pollInterval` 随可见性与挂载动态切换；已有缓存数据时刷新失败 toast |
| 文档可见性感知 | 订阅浏览器标签页可见性并响应 `visibilitychange` | 以 `document.hidden` 为快照，不依赖轮询定时器自行判断；重新可见时可触发一次补拉 |
| 刷新失败提示 | 首次加载失败走整页错误；已有数据后的刷新失败走 toast，并抑制连续相同失败刷屏 | 与 `CloudHostSpecsPage` / `CloudWorkloadsPage` 的 `error && data` 口径对齐；成功刷新后重置提示节流 |
| 终态销毁守卫 | 依据容器状态派生「强制销毁」按钮禁用态并阻断确认框打开 | 单纯前端守卫；`adminDestroyCloudContainer` 服务端幂等语义保持不变 |
| 工作负载日志弹窗 | 展示执行记录、保持选中项、按需轮询与手动刷新 | 弹窗接收容器状态（或由父级传入）与日志状态共同派生 `pollInterval`；无数据时首查正常执行 |
| 术语与部署资料 | 统一导航/启动弹窗/工作负载说明与云存储归档说明；清理部署注释与文档旧称 | 只替换展示文案与注释/文档文本，不改标识符、配置值、脚本逻辑 |

## 3. API 契约设计

### 3.1 对外契约

**无变更**：不修改 `contracts/` 下的任何 GraphQL schema、OpenAPI、WebSocket 协议或内部 REST 形态，不新增错误码。本次仅消费既有契约：

| 契约 / 能力 | 既有语义（保持不变） | 本次使用方式 |
|---|---|---|
| `adminCloudContainers` + `adminCloudContainerControlPlane` | 需要 admin JWT；控制面不可达时列表降级为只读落库数据并返回 `online=false` 标记 | 列表查询继续按既有节奏刷新，仅在标签页可见时启用 10s 轮询 |
| `CloudContainerStatus` | `CREATING` / `CONNECTING` / `INITIALIZING` / `ONLINE` / `EXITED` / `DESTROYING` / `FAILED` | 前端派生终态集合 `{ EXITED, FAILED, DESTROYING }` 用于销毁按钮禁用与日志轮询终止 |
| `CloudWorkloadLogStatus` | `PENDING` / `RUNNING` / `SUCCESS` / `FAILED` / `TIMEOUT` | 前端以 `PENDING` / `RUNNING` 判定记录未收敛；其余状态（或空记录）视为已收敛 |
| `adminCloudContainerWorkloadLogs(containerId)` | 需要 admin JWT；按执行顺序返回指定容器执行记录 | 弹窗继续使用既有查询；`pollInterval` 由「容器非终态且存在未收敛记录」动态派生 |
| `adminDestroyCloudContainer(id)` | 需要 admin JWT；强制销毁容器，终态容器重复调用幂等返回 `true` | 服务端行为不变；前端仅对非终态容器开放入口，禁用态不提交 mutation |
| `adminStartCloudContainer` | 需要 admin JWT；本期仅支持 `IDLE` 等既有规则 | 不变 |

**鉴权与多租户边界**：全部查询/变更仍走管理后台既有 admin JWT 鉴权与既有 resolver 数据边界；本次不新增查询、不改变可见范围、不引入跨租户访问。前端轮询与按钮禁用不是安全边界，服务端权限校验保持唯一权威。

### 3.2 轮询与刷新派生语义

| 场景 | 派生条件 | 行为 |
|---|---|---|
| 日志弹窗关闭或未选定容器 | `!open \|\| !containerId` | 不发起查询（沿用既有 `skip`），不轮询 |
| 日志弹窗打开，容器处于 `EXITED` / `FAILED` / `DESTROYING` | 容器终态 | 首查/手动刷新可用，自动轮询停止（`pollInterval` 取 0/不轮询） |
| 日志弹窗打开，容器非终态且日志含 `PENDING` 或 `RUNNING` | 未收敛 | 以 5000ms 轮询，状态收敛后自动停止 |
| 日志弹窗打开，容器非终态且所有日志为 `SUCCESS` / `FAILED` / `TIMEOUT` 或日志为空 | 已收敛 | 停止自动轮询；保留「刷新」按钮手动拉取 |
| 日志数据尚未返回（加载中）且容器非终态 | 暂不存在未收敛记录证据 | 首次查询照常执行；返回数据后按结果决定是否开启 5s 轮询 |
| 管理页所在标签页隐藏 | `document.hidden === true` | `pollInterval` 取 0 暂停列表轮询；已打开弹窗与表单不卸载 |
| 管理页所在标签页可见 | `document.hidden === false` | `pollInterval = 10000`；从隐藏切回可见时触发一次补拉以对齐最新状态 |
| 管理页首次加载失败且无缓存数据 | `error && !data` | 展示整页 `QueryError` + 重试入口 |
| 管理页已有缓存数据后刷新失败 | `error && data` | 保留当前列表与弹窗，展示 toast；连续相同失败不重复刷屏，刷新成功后重置 |

### 3.3 错误与提示语义

- **首次加载失败**：沿用 `QueryError` 展示实际错误信息与「重试」入口，不展示空状态。
- **刷新失败（有缓存数据）**：沿用 `CloudHostSpecsPage` / `CloudWorkloadsPage` 的 toast 文案口径，优先展示 `error.message`，缺省为通用刷新失败提示；列表、控制面离线横幅与已打开弹窗保持现状。针对 10s 轮询特性增加连续失败去重（同一失败态不逐轮刷屏），成功刷新后可再次提示。
- **销毁 mutation 失败**：沿用既有 `toast.error` 错误处理不变。
- **新增错误码**：无。不新增 GraphQL 错误码、不改变既有错误文案与状态码语义。

### 3.4 事件与错误码

- **无新增领域事件、MQ 事件、WebSocket 消息或 GraphQL 订阅**。浏览器 `visibilitychange` 只是客户端 DOM 事件，用于驱动前端轮询派生，不产生服务端事件。
- **无新增/变更错误码**；轮询停止与按钮禁用为纯展示派生，不改变服务端响应与错误语义。
- 管理后台不新增生产期 `console` 输出，遵循前端日志与 `no-console` 守卫约束；本需求无需新增后端结构化日志字段或指标契约。

## 4. 数据模型

### 4.1 数据库设计

**无变更**：不新增/修改集合、字段、索引、枚举、迁移或状态机。`cloudcontainers`、`cloudworkloadlogs` 等数据事实保持原样；前端仅依据既有字段（容器 `status`、日志 `status`）衍生展示与轮询策略。

### 4.2 缓存设计

**无变更**：不新增/修改 Redis 键、后端缓存或 Apollo 持久化缓存策略。仅存在组件内派生态与页面生命周期内的浏览器状态：

| 状态 | 存储位置 | 生命周期 | 说明 |
|---|---|---|---|
| 标签页可见性快照 | 浏览器 `document.hidden` + `visibilitychange` 订阅 | 页面挂载期间 | 驱动列表 `pollInterval`；不持久化、不跨标签页共享 |
| 日志轮询派生条件 | 组件渲染期派生 | 弹窗渲染期间 | 由容器终态与日志收敛状态派生，不写入存储 |
| 刷新失败提示节流记录 | 组件内存（引用/上次失败标识） | 页面挂载期间 | 防止连续失败 toast 刷屏；成功刷新后清除，不做持久化 |

## 5. 技术决策与依赖约束

### 5.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 日志轮询终止依据 | 仅按容器终态停止 | 容器终态 **或** 全部日志无 `PENDING`/`RUNNING` 停止 | B | 运行中容器也可能已无进行中工作负载；按记录收敛停止可覆盖更多无效轮询；容器终态则确保即使日志状态滞后也停止 |
| 日志弹窗输入容器状态 | 弹窗内再查询容器详情 | 列表页把当前容器的 `status` 作为 props 传给弹窗 | B | 列表页已有权威状态且随 10s 刷新更新，避免重复查询；缺省时退化为仅按日志收敛判断，保持兼容 |
| 隐藏标签页暂停实现 | 定时器回调内跳过请求 | 动态把 `pollInterval` 置 0 并结合可见性订阅派生 | B | 复用 Apollo 原生轮询控制，避免自建定时器；不卸载查询与页面，符合零卸载原则 |
| 切回可见后的数据新鲜度 | 等待下一轮 10s 周期 | 恢复轮询时立即补拉一次 | B | 用户回到页面即可看到最新状态，避免最长 10s 过期窗口 |
| 刷新失败提示策略 | 每轮失败都 toast | 有缓存数据时 toast，并对连续相同失败去重、成功后重置 | B | 对齐既有页面规范，同时适配 10s 轮询避免失败期间刷屏 |
| 销毁按钮禁用边界 | 仅禁用 `EXITED`/`FAILED` | 禁用 `EXITED`/`FAILED`/`DESTROYING` | B | 与 PRD 及既有终态集合一致，销毁中无需再次触发强制销毁 |
| 按钮禁用层级 | 服务端拒绝 + 前端禁用 | 仅前端禁用，服务端保持既有幂等 | B | 服务端契约与幂等语义不变；前端负责避免无效操作与误导确认框 |
| 管理后台术语口径 | 把底层实例改称「云容器」 | 严格沿用「云容器（CloudHost）/ 容器运行时实例（CloudContainer）/ Harness」 | B | 与领域通用语言及既有命名区分方案一致，避免产品实体与底层运行实例再次撞名 |
| Harness 工作负载分组标题 | 保持「容器运行时实例（harness）」 | 改为「Harness（harness）」 | B | `HARNESS` 类工作负载是 Harness 工具，不是容器运行时实例；与 standard 组「运行环境（standard）」并列且与领域术语一致 |
| 部署资料旧称清理 | 全仓库批量替换 | 仅清理本次范围 `deploy/` 注释与部署文档 | B | 控制变更面，避免误改历史文档或业务代码；本次验证聚焦部署资料 |
| 领域模型同步 | 修改术语表/上下文概览 | 不修改并说明理由 | B | 既有术语定义未变化，本需求不涉及概念、聚合、状态机或权限变化 |

### 5.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | Apollo Client v4 `useQuery` 的 `pollInterval` 能力（0/不轮询关闭） | 沿用现有依赖，不新增第三方库 |
| 依赖 | 浏览器 `document.hidden` / `visibilitychange` 可见性 API | 常规桌面与移动浏览器均支持；不可用/缺省按可见处理 |
| 依赖 | 既有 `CloudContainerStatus` / `CloudWorkloadLogStatus` 枚举与查询契约 | 契约零变更，前端类型来自既有生成物 |
| 依赖 | 既有 `sonner` toast 与 `QueryError` 组件规范 | 与 `CloudHostSpecsPage` / `CloudWorkloadsPage` 错误提示保持一致 |
| 约束 | 不得修改后端服务、契约、状态机、权限与计费 | 本次为管理后台交互优化与文案/部署资料清理 |
| 约束 | 轮询刷新不得卸载页面、关闭弹窗或重置表单/选中项 | 延续 `loading && !data` 与弹窗独立状态原则 |
| 约束 | 部署脚本注释/文档清理不得改变脚本逻辑、环境变量名与配置值 | 运行行为零变化 |
| 约束 | 不追溯改写历史已归档/已发布文档与用户自定义内容 | 术语替换仅限现行界面与部署资料 |
| 约束 | 不展开任务拆解、测试矩阵、上线单、代码级实现步骤与文件级改动清单 | 由下游「实现方案」节点负责 |

## 6. 非功能需求

### 6.1 性能

- 日志弹窗在记录全部收敛或容器终态后停止 5s 轮询，减少长时间打开的无效网络请求；有未收敛记录时维持原有实时刷新体验。
- 列表页在标签页不可见期间停止 10s 轮询；恢复可见时最多补拉一次，不引入额外轮询源或重复定时器。
- 轮询条件变化只更新 `pollInterval`，不触发页面重建或骨架闪烁；`loading && !data` 分支保持零卸载。
- 不增加服务端查询、数据库负载或缓存写入。

### 6.2 安全与多租户边界

- 全部接口继续走既有 admin JWT 鉴权与 resolver 权限/数据范围校验；不新增接口、不改变多租户边界。
- 前端终态按钮禁用仅优化交互，不替代服务端校验；服务端 `adminDestroyCloudContainer` 对终态的幂等与鉴权语义保持权威。
- 刷新失败 toast 仅展示错误消息文本，不输出令牌、cookie 或请求头等敏感信息；遵循前端日志脱敏与 `no-console` 守卫。
- 部署资料清理不触碰密钥、Secret 引用、镜像地址、环境变量值或 RBAC 配置。

### 6.3 可观测性

- 刷新失败通过既有 toast 机制显式反馈，不新增后端日志字段、指标或追踪契约。
- 前端业务代码不新增 `console.*`，如需调试信息走既有前端日志出口（生产默认静默）。
- 服务端现有日志与可观测性语义保持不变。

### 6.4 兼容性

- GraphQL/OpenAPI/WebSocket/内部 REST 契约零变更；存量数据、状态与历史执行记录无需迁移。
- 不改变其他管理后台页面与 agent-web 页面行为；仅云存储说明文案按统一口径更新。
- 标签页可见性 API 不可用或测试环境缺省时按页面可见处理，保证刷新能力不退化。
- 部署脚本与配置运行逻辑零变化，镜像无需因本次注释/文档调整而重建。

## 7. 验收标准

- [ ] 工作负载日志弹窗在容器进入终态或所有执行记录均无 `PENDING`/`RUNNING` 后停止自动轮询；有未收敛记录时继续按 5s 节奏刷新。
- [ ] 管理页面在 `document.hidden` 时暂停 10s 轮询，切回可见后恢复并补拉最新数据。
- [ ] 管理页面已有缓存数据后刷新失败会给出 toast 提示且保留缓存内容；首次加载失败仍展示整页错误与重试。
- [ ] 处于 `EXITED` / `FAILED` / `DESTROYING` 的容器禁用「强制销毁」按钮，不打开确认框、不提交销毁请求；其他状态行为不变。
- [ ] 管理后台菜单/启动弹窗/云存储说明术语统一，Harness 工作负载分组不再误称容器运行时实例，云存储说明明确「停止云容器时可选归档」。
- [ ] `deploy/` 注释与部署文档中「云电脑」旧称清理完成，脚本逻辑与配置值零变更。
- [ ] 技术方案评审通过，契约评审确认零变更，领域模型同步结论确认无影响。

## 8. 相关文档

- [关联 PRD：云容器管理页轮询优化与术语一致性](../../product/draft/20261222-cloud-containers-polling-terminology.md)
- [关联 Issue：Deliay/z-agent-gear#852](https://github.com/Deliay/z-agent-gear/issues/852)
- [管理后台容器契约：contracts/admin-cloud-container.graphql](../../../contracts/admin-cloud-container.graphql)
- [管理工作负载契约：contracts/admin-cloud-workload.graphql](../../../contracts/admin-cloud-workload.graphql)
- [领域模型通用语言 · 术语表](../../knowledges/domain/01-通用语言-术语表.md)
- [云资源与 Harness 上下文概览](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
- [Common Rules](../../engineering/common-rules.md) | [Frontend Rules](../../engineering/frontend-rules.md) | [UI/UX Standards](../../engineering/ui-ux-standards.md)
