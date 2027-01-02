---
description: 管理后台容器镜像工作负载表单、GraphQL 字段与启动容器对话框适配技术方案（Issue #975）：对齐既有契约字段、表单纯净化、基础镜像依赖单选与冲突预检、错误中文化、启动容器基础镜像选择与兼容过滤、执行计划预览排除容器镜像节点及容器列表基础镜像展示
type: Permanent
---

# 管理后台容器镜像工作负载与启动容器适配 - 技术方案

**功能名称**: 管理后台容器镜像工作负载与启动容器适配  
**关联 PRD**: [[../../product/draft/20270102-admin-web-container-image-adaptation.md]]  
**关联 Issue**: [Deliay/z-agent-gear#975](https://github.com/Deliay/z-agent-gear/issues/975)  
**技术提案版本**: v1.0  
**创建日期**: 2027-01-02  
**作者**: ZeroAsh Agent  
**feat-branch**: `feature/20270102-admin-web-container-image-adaptation`  
**领域模型影响**: 无影响（不修改 `docs/knowledges/domain/**`；本次仅修复管理后台前端对既有容器镜像工作负载领域规则的表单呈现、错误提示、启动选择与列表展示适配，不涉及领域概念、术语、上下文边界、聚合、状态机、领域事件、权限或持久化数据变化）

> **节点边界**：本提案只写技术设计（背景、架构、契约、数据、技术决策、非功能与分层测试策略），不写实现步骤、任务拆解、测试矩阵、上线单与代码级文件改动清单；这些由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

平台在 `20261230` 方案中引入 `cloudworkloads.workloadKind='container'` 表达云容器基础镜像，并在 Issue #973 中已在 `admin-api` / `cloud-controller` 完成后端规则收敛：

- 容器镜像工作负载必须有 `containerKey` 与 `containerImage`，无脚本、无依赖；
- 标准/Harness 工作负载直接或传递最多关联 1 个容器镜像；
- `adminStartCloudContainer` 支持可选 `containerKey`，缺省按 `ubuntu-container` 解析，并校验所选负载与目标镜像兼容；
- 容器镜像节点不进入执行计划、不占 10 条配额；
- `CloudContainer.containerKey` / `image` 与 `adminStartCloudContainer(containerKey)` 已在契约及 `admin-api` schema 中就绪。

但 `apps/admin-web` 尚未完整适配该能力，当前存在以下技术问题：

1. **工作负载 GraphQL 操作字段漂移**：创建/更新工作负载使用的返回片段缺少 `containerKey` 与 `containerImage`，与 `adminCloudWorkloads` 查询字段不一致；`adminStartCloudContainer` 与 `adminCloudContainers` 操作未声明/返回 `containerKey`（及 `image`），前端手写类型也缺少容器基础镜像字段。
2. **工作负载表单与规则不一致**：`CONTAINER` 类型仍渲染初始化/清理脚本、参数与依赖工作负载区块，并展示「两个脚本至少填写一个」等不适用提示；标准/Harness 的依赖候选项未按容器镜像分组，且没有「至多一个基础镜像」的单选/冲突预检；容器镜像相关服务端错误未进入中文错误映射。
3. **启动容器对话框未适配多基础镜像**：缺少基础镜像选择器；可执行工作负载未按所选基础镜像过滤，Ubuntu 与 NixOS 负载混排；依赖中的容器镜像节点仍可能出现在提示或预览中（当前前端计划预览已部分排除 `CONTAINER`，但选择与兼容性过滤尚未实现）；提交未携带 `containerKey`。
4. **容器列表信息缺失**：列表页与查询未展示容器实际使用的 `containerKey` 与 `image`，管理员无法核对容器镜像环境。

本提案定义上述前端适配的架构边界、契约对齐、交互不变量与技术决策；服务端已有的校验与业务规则作为权威口径直接复用，不在本提案中修改。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 前端 GraphQL 操作与既有契约对齐 | 工作负载创建/更新返回、容器启动入参与返回、容器列表查询包含容器基础镜像字段；生成物与手写类型一致；`graphql:check` 与 `tsc -b` 通过 |
| G2 | 容器镜像工作负载表单只保留相关配置 | `CONTAINER` 不展示脚本/参数/依赖区块与「至少一个脚本」提示；提交归一化为 `initScript=null`、`postScript=null`、`paramSchema=[]`、`dependsOnWorkloadIds=[]`；历史无效配置有提示且保存时清空 |
| G3 | 基础镜像依赖分组、单选与冲突预检 | 标准/Harness 依赖区将容器镜像独立分组并限制最多 1 个；候选图受影响集合出现多容器冲突时提示「工作负载不能同时依赖多个容器镜像」并禁用保存 |
| G4 | 容器镜像错误中文映射 | 工作负载保存与启动容器场景的容器镜像错误均由共享映射转为中文可读提示，动态后缀（镜像标识/工作负载名）保留；未知错误原样透出 |
| G5 | 启动容器支持基础镜像选择与兼容过滤 | 对话框展示基础镜像选择器，默认 Ubuntu（缺失时首个可用镜像）；可选工作负载按所选镜像兼容性过滤；切换镜像清理不兼容已选项并提示，保留兼容项与参数 |
| G6 | 执行计划预览与配额口径正确 | 容器镜像节点不出现在工作负载可选项、隐式依赖提示与初始化顺序预览中，不占 10 条配额；环/缺失依赖检查仍覆盖全部依赖边 |
| G7 | 容器列表展示基础镜像 | 列表展示 `containerKey` 徽标与 `image` 地址；历史 `containerKey=null` 按 `ubuntu-container` 语义展示，`image=null` 显示占位；窄视口无横向溢出 |
| G8 | 无后端/契约结构/数据/权限与领域模型变更 | 不修改 `servers/**`、`contracts/**`、数据库、Redis、鉴权与多租户边界、`docs/knowledges/domain/**`；仅修改 `apps/admin-web` 前端实现与测试 |

### 1.3 范围

**在范围内**

- `apps/admin-web`：
  - GraphQL 操作/片段与前端类型镜像对齐既有契约字段，并按前端规范重新生成类型产物；
  - 工作负载新建/编辑对话框：`CONTAINER` 表单裁剪与提交归一化、历史无效配置提示；标准/Harness 容器镜像依赖分组、单选与传递冲突预检；
  - 容器镜像相关错误消息映射（工作负载表单、启动容器对话框、列表刷新错误等既有错误展示入口）；
  - 启动容器运行时实例对话框：基础镜像选择器、兼容工作负载过滤与切换清理、隐式依赖提示与初始化顺序预览排除容器镜像节点、提交携带 `containerKey`；
  - 容器运行时实例列表页：基础镜像列/徽标与镜像地址展示、历史数据回退语义；
  - 前端单元测试与真实浏览器测试（分层策略见 §9）。
- 文档：本提案与对应 PRD；领域模型无影响说明。

**不在范围**

- `servers/admin-api`、`servers/agent-api`、`servers/cloud-controller`、`packages/agent-controller` 及 `contracts/**` 的任何修改（契约与后端接口已在前置方案中就绪）；
- GraphQL schema 结构、OpenAPI、内部 REST、Socket.IO/SSE 事件、错误码枚举与校验语义变更；
- 数据库集合/字段/索引/迁移、Redis 缓存键与 TTL；
- 鉴权、管理员权限、租户可见性与容器管理范围调整；
- 前台 `apps/agent-web` 的基础镜像选择、云容器创建、休眠唤醒、GitHub 项目设置与运行期安装流程；
- 修改工作负载类型、Harness 配置、参数 schema、必须项、容器销毁/日志等既有能力；
- 任务拆解、测试矩阵、上线单、实现步骤与文件级改动清单（由下游「实现方案」节点负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph AdminWeb["apps/admin-web（本次适配范围）"]
        QO["GraphQL 操作与类型层<br/>工作负载片段 / 容器列表查询 / 启动容器 mutation<br/>手写类型镜像 + codegen 生成物"]
        WF["工作负载表单模块<br/>按类型裁剪区块 / 基础镜像依赖分组<br/>单选与候选图受影响集合冲突预检"]
        SD["启动容器对话框模块<br/>基础镜像选择 / 兼容工作负载过滤<br/>隐式依赖提示与计划预览 / 提交 containerKey"]
        CP["容器运行时实例列表模块<br/>基础镜像徽标 + 镜像地址展示"]
        LIB["共享纯函数模块<br/>错误中文映射 / 依赖闭包与容器兼容判定<br/>计划预览排除 CONTAINER"]
        QO --> WF
        QO --> SD
        QO --> CP
        WF --> LIB
        SD --> LIB
    end

    subgraph AdminAPI["servers/admin-api（不改动，既有能力）"]
        GQL["GraphQL Yoga<br/>adminCloudWorkloads / create / update<br/>adminCloudContainers / adminStartCloudContainer"]
        WLS["CloudWorkloadService<br/>容器镜像字段与依赖校验<br/>错误文案事实源"]
        WLP["计划展开与兼容校验<br/>容器镜像不占 10 条配额"]
        GQL --> WLS
        GQL --> WLP
    end

    subgraph Control["cloud-controller（不改动）"]
        CC["容器启动与执行<br/>落库 containerKey / image"]
    end

    WF -->|"create/update mutation<br/>返回 containerKey/containerImage"| GQL
    SD -->|"adminStartCloudContainer<br/>(purpose, workloads, containerKey)"| GQL
    CP -->|"adminCloudContainers<br/>返回 containerKey/image"| GQL
    GQL --> CC
```

### 2.2 技术栈

| 层 | 技术 | 说明 |
|---|---|---|
| 前端框架 | React 19 + TypeScript strict | 沿用现有函数组件与本地 state，不引入新状态库 |
| 数据访问 | Apollo Client v4 + GraphQL 操作 | 复用既有查询/轮询；仅补齐字段与 `containerKey` 入参 |
| 样式 | Tailwind CSS v4 + 既有设计 token | 遵循 `ui-ux-standards.md`：≥12px 字号、语义色徽标、窄视口无横向溢出 |
| 类型与契约防线 | GraphQL Code Generator（契约 → schema/operations 生成物） | 以 `contracts/admin-*.graphql` 为唯一事实源；不手改 `src/graphql/generated/`；通过 `graphql:check` 与 `tsc -b` |
| 纯函数与校验 | 既有工作负载参数/依赖/计划纯函数模块扩展 | 容器兼容性判定与错误映射保持无 React 依赖，便于单测复用 |
| 测试 | Vitest（unit: jsdom + browser: 真实 Chromium） | 遵循 `frontend-testing-architecture.md`；不新增 L3 API 或 L4 全栈 E2E |

### 2.3 模块划分

```mermaid
flowchart LR
    subgraph Data["数据与契约适配层"]
        Ops["GraphQL 操作/片段<br/>补齐 containerKey / containerImage / image<br/>启动 mutation 增加 containerKey 变量"]
        Types["类型镜像<br/>CloudContainer / 工作负载输入输出 / mutation variables"]
        Ops --> Types
    end

    subgraph Pure["共享纯函数层"]
        Err["错误消息映射<br/>静态 token + 动态前缀映射"]
        Plan["依赖与计划纯函数<br/>容器镜像跳过 / 兼容闭包 / 受影响集合多容器检测"]
        Err --> WF
        Plan --> WF
        Plan --> SD
    end

    subgraph UI["界面模块层"]
        WF["工作负载表单<br/>CONTAINER 裁剪 / 基础镜像分组单选<br/>冲突提示 / 历史无效配置说明"]
        SD["启动容器对话框<br/>基础镜像选择 / 兼容过滤 / 清理提示<br/>预览与配额 / 提交 containerKey"]
        CP["容器列表页<br/>基础镜像列 + 历史回退展示"]
    end
```

| 模块 | 职责 | 关键设计点 |
|---|---|---|
| GraphQL 操作与类型层 | 让管理后台读取/写入字段与既有契约一致 | 不新增 schema；仅补齐既有字段与入参；重新生成类型产物并同步手写类型镜像 |
| 工作负载表单模块 | 按工作负载类型呈现与校验表单 | `CONTAINER` 仅展示镜像属性与可见性；标准/Harness 依赖分区、基础镜像单选、候选图受影响集合多容器冲突预检 |
| 启动容器对话框模块 | 选择基础镜像并按镜像组合工作负载 | 基础镜像目录来自已加载工作负载列表中的 `CONTAINER` 行；兼容过滤与清理；容器节点不进入预览与配额；提交携带 `containerKey` |
| 容器列表模块 | 展示容器实际镜像快照 | 查询补齐 `containerKey`/`image`；徽标 + 镜像地址；历史 `null` 回退 Ubuntu 语义 |
| 共享纯函数层 | 提供可测试的规则镜像与错误翻译 | 错误映射静态/动态前缀；依赖闭包与容器兼容判定与后端语义一致；计划预览保留环/缺失检测但排除容器镜像输出 |
| 既有服务端能力（不改） | 最终校验与执行边界 | 校验失败返回既有错误文案；前端过滤与约束仅为交互引导，不是安全边界 |

## 3. API 契约设计

### 3.1 GraphQL Schema 与前端操作

**Schema 结构无变更**：`contracts/admin-cloud-workload.graphql` 已定义 `CloudWorkload.containerKey`、`CloudWorkload.containerImage`、`CloudWorkloadKind.CONTAINER` 及创建/更新输入的对应字段；`contracts/admin-cloud-container.graphql` 已定义 `CloudContainer.containerKey`、`CloudContainer.image` 与 `adminStartCloudContainer(containerKey: String)`。本次仅对齐 `apps/admin-web` 的 GraphQL 操作与类型镜像。

| 操作/片段 | 现状问题 | 目标契约对齐 |
|---|---|---|
| 工作负载字段片段（创建/更新共用） | 缺少 `containerKey`、`containerImage`，与 `adminCloudWorkloads` 查询不一致 | 补齐 `containerKey`、`containerImage`，使创建/更新返回值与列表字段一致 |
| 工作负载列表查询 | 已包含 `containerKey`、`containerImage` | 保持不变；作为基础镜像目录数据源 |
| 容器字段片段与容器列表查询 | 缺少 `containerKey`、`image` | 补齐 `containerKey`、`image`；容器列表直接展示实际镜像快照 |
| 启动容器 mutation | 缺少 `$containerKey: String` 入参，未传入 `adminStartCloudContainer(containerKey:)`，返回片段缺少镜像字段 | 增加可选 `$containerKey: String` 并透传；返回片段经容器字段片段带出 `containerKey`/`image` |
| 手写类型镜像（`CloudContainerData` 等） | `CloudContainerData` 缺少 `containerKey`/`image`；启动 mutation 变量缺少 `containerKey` | 补齐可空字段与可选入参类型，与生成物保持一致 |
| Codegen 生成物 | 契约新增字段/枚举后生成物未同步，与 `contracts/**` 漂移 | 以 `contracts/admin-*.graphql` 为唯一事实源重新生成 schema/operations；禁止手改生成目录 |

**校验与语义**：

- `adminStartCloudContainer` 未传或传空白 `containerKey` 时，服务端按 `ubuntu-container` 解析并落库；前端在无可用镜像目录或未选择时省略该变量，保持旧调用语义。
- 显式传入 `containerKey` 时服务端校验镜像可用性及所选负载兼容性；前端提交的 `workloads` 仅包含可执行工作负载（`STANDARD`/`HARNESS`），不提交 `CONTAINER` 节点。
- 工作负载创建/更新入参保持不变：`CONTAINER` 前端归一化为无脚本、空参数、空依赖；标准/Harness 的 `dependsOnWorkloadIds` 可含至多 1 个 `CONTAINER` 节点。

### 3.2 事件与错误码

- **无新增或修改事件**：不涉及 SSE / WebSocket / Socket.IO 频道、命令与结果键。
- **无新增错误码枚举**：服务端错误文案保持既有契约，本次在前端补齐中文映射。错误映射采用「静态 token 精确/包含匹配 + 动态前缀匹配并保留后缀」策略，未命中映射时原样透出错误消息。

| 服务端错误文案（输入） | 前端中文提示（输出） |
|---|---|
| `container key is required` | 镜像标识必填 |
| `invalid container key` | 镜像标识格式无效：需以小写字母开头，仅含小写字母、数字、下划线与连字符，长度 1~32 |
| `container key already exists` | 镜像标识已存在 |
| `container key is immutable` | 镜像标识创建后不可修改 |
| `container image is required` | 容器镜像地址必填 |
| `invalid container image` | 容器镜像地址格式无效：长度 1~512 且不能包含空白或控制字符 |
| `container config is only allowed for container workload` | 仅容器镜像类型工作负载允许配置容器镜像字段 |
| `container workload cannot have dependencies` | 容器镜像工作负载不能依赖其他工作负载 |
| `container workload cannot have scripts` | 容器镜像工作负载不能配置脚本 |
| `workload cannot depend on multiple containers` | 工作负载不能同时依赖多个容器镜像 |
| `container image is not available: <key>` | 容器镜像不可用：`<key>`（保留原 key） |
| `workload is incompatible with selected container: <name>` | 工作负载与所选基础镜像不兼容：`<name>`（保留原名称） |
| 其他未映射错误 | 原样透出服务端消息 |

- 映射函数保持纯函数、可单测；工作负载表单保存失败、启动容器失败、工作负载列表刷新/删除失败等既有错误展示路径统一复用，避免多处维护第二套文案。

### 3.3 鉴权与多租户边界

- **无变更**：
  - 管理后台 GraphQL 继续使用管理员 JWT；未认证/无权限行为不变；
  - 工作负载可见性（`visibility` / `visibleTenantIds`）继续由服务端强制，管理后台读取的 `adminCloudWorkloads` 为管理面目录，不改变可见性判定；
  - 启动容器权限、管理员账户计费归属与 `purpose=IDLE` 限制不变；
  - 前端按基础镜像过滤工作负载、隐藏容器镜像区块、限制单选均只是交互引导，不构成安全边界；直接调用接口绕过界面仍由服务端兼容性、依赖与脚本校验拒绝；
  - 错误映射只展示工作负载名称、镜像标识等管理面可见信息，不新增敏感数据暴露面。

## 4. 数据模型

### 4.1 数据库

- **无变更**：不修改 `cloudworkloads`、`cloudcontainers`、`cloudhosts` 等集合字段、索引与迁移。
- 本次仅消费既有字段与快照语义：
  - `cloudworkloads.workloadKind='container'` 的 `containerKey` / `containerImage` 作为管理后台基础镜像目录；
  - `cloudworkloads.dependsOnWorkloadIds` 作为前端兼容性与依赖闭包计算输入；
  - `cloudcontainers.containerKey` / `image` 作为容器列表展示来源；历史行 `containerKey=null` 按 `ubuntu-container` 语义展示，`image=null` 显示占位。

### 4.2 缓存与客户端状态

- **服务端 Redis 缓存无变更**：不新增/修改缓存键、TTL 与失效策略。
- **Apollo 缓存**：
  - 因查询/片段补齐 `containerKey`、`containerImage`、`image`，规范化缓存中对应实体新增这些字段；不改变查询缓存键、轮询频率（容器列表仍按既有 10s 与隐藏暂停策略）与 `refetchQueries` 口径；
  - 加载分支继续遵循 Apollo v4 约束（`loading && !data`），轮询刷新不卸载页面与对话框。
- **客户端本地状态**：
  - 工作负载表单状态：名称、容器镜像配置、可见性、脚本/参数/依赖等仍由对话框本地 state 管理；`CONTAINER` 切换不持久化隐藏字段；保存时归一化为空值；
  - 启动对话框状态：所选基础镜像、已选工作负载、参数、必须项标记为对话框生命周期内本地 state；打开时重置为默认镜像与空选择；切换镜像时过滤并清理不兼容选中项，保留兼容项参数；不新增 localStorage 或跨刷新持久化；
  - 不新增 Zustand Store 或全局 Context。
- **领域模型**：无影响，不修改 `docs/knowledges/domain/**`。

## 5. 技术实现方案（设计约束与不变量）

> 本节定义必须满足的界面规则、判定算法语义与边界，不规定具体代码写法与文件级改动。

### 5.1 工作负载表单按类型裁剪与归一化

| 工作负载类型 | 展示区块 | 前端校验与提交口径 |
|---|---|---|
| `CONTAINER`（容器镜像） | 类型（编辑只读）、名称、容器镜像配置（镜像标识、容器镜像地址、显示名称）、可见性 | 不展示初始化脚本、清理脚本、参数、依赖工作负载及「两个脚本至少填写一个」提示；不展示 Harness 配置；提交时 `initScript=null`、`postScript=null`、`paramSchema=[]`、`dependsOnWorkloadIds=[]`，创建时提交 `workloadKind=CONTAINER`、`containerKey`、`containerImage`，编辑时不提交不可变 `containerKey` |
| `STANDARD`（标准） | 类型、名称、可见性、初始化/清理脚本、参数、依赖工作负载（含基础镜像分组） | 保持既有脚本至少一个、16 KiB 上限、参数默认值、依赖上限/自依赖/环校验；新增基础镜像单选与多容器冲突预检 |
| `HARNESS`（Harness） | 在 `STANDARD` 基础上增加 Harness 配置区；不展示容器镜像配置区 | 保持既有 Harness 字段、协议形态、命令模板校验与内置只读约束；依赖规则与 `STANDARD` 一致 |

**不变量**：

- 容器镜像工作负载的「不允许脚本」双保险：前端不展示输入区且提交归一化为空；若历史数据预填了非空脚本/参数/依赖，界面给出「容器镜像工作负载不支持脚本、参数与依赖，保存时将清空」的说明，避免静默丢弃；服务端仍以 `container workload cannot have scripts` 等规则拒绝绕过界面的非空提交。
- 切换新建类型时，隐藏区块不参与当前类型的校验与提交；切回标准/Harness 时恢复对应区块与校验。编辑类型只读，不提供跨类型切换。
- 提交载荷由既有表单转换逻辑统一生成，确保无脚本/参数/依赖泄漏到 `CONTAINER` 请求中。

### 5.2 依赖工作负载分组、单选与多容器冲突预检

```mermaid
flowchart TD
    A[收到标准/Harness 表单依赖配置] --> B[候选工作负载排除自身]
    B --> C[按 workloadKind 分组<br/>CONTAINER → 基础镜像组<br/>其他 → 其他依赖组]
    C --> D[基础镜像组单选控件<br/>不指定 / 至多一个容器镜像]
    D --> E[构造候选依赖图<br/>现有全图 + 当前节点候选依赖]
    E --> F[计算受影响集合<br/>当前节点 + 反向可达上游节点]
    F --> G{任一受影响节点直接/传递<br/>可达容器镜像数 > 1?}
    G -->|是| H[提示工作负载不能同时依赖多个容器镜像<br/>禁用保存]
    G -->|否| I[通过，允许保存]
```

- **候选分组**：排除自身后，`workloadKind=CONTAINER` 的候选项进入「基础镜像」分组，展示展示名与镜像标识（可附镜像地址）；其余候选进入「其他依赖」分组保持多选。容器镜像工作负载自身的依赖区不渲染。
- **单选语义**：基础镜像组采用单选控件（含「不指定」选项），任意时刻最多选中 1 个容器镜像候选；替换选择即覆盖旧值。依赖总数上限 5 按 `dependsOnWorkloadIds` 总长度计算（含基础镜像项），达到上限时禁用未选项；已选项仍可取消。
- **受影响集合冲突预检**：构造「现有全部定义 + 当前节点候选 `dependsOnWorkloadIds` 覆盖旧边」的候选图；从当前节点出发计算直接/传递可达的 `CONTAINER` 节点集合，并对候选图中所有反向可达当前节点的上游节点做同样计算（与 `admin-api` Issue #973 口径一致）。任一节点可达 `CONTAINER` 集合大小 > 1 时，画布内展示 `role="alert"` 提示「工作负载不能同时依赖多个容器镜像：…」并禁用保存；无关历史脏节点不阻断当前编辑。
- **既有规则保持**：依赖环检测仍从当前节点出发并覆盖候选边；自依赖排除、依赖缺失、5 个上限与按勾选顺序初始化的展示不变；容器镜像节点无脚本，不参与初始化顺序语义。

### 5.3 启动容器基础镜像选择与兼容工作负载过滤

```mermaid
flowchart TD
    A[打开启动容器对话框] --> B[从已加载工作负载中提取可用基础镜像<br/>workloadKind=CONTAINER 且 containerKey/containerImage 非空]
    B --> C{可用基础镜像列表为空?}
    C -->|是| D[不展示基础镜像选择器<br/>展示全部可执行工作负载<br/>提交不携带 containerKey]
    C -->|否| E[默认选择 ubuntu-container<br/>不存在则选首个可用镜像]
    E --> F[计算可执行工作负载的基础镜像归属<br/>直接/传递依赖闭包]
    F --> G{兼容所选基础镜像?<br/>无绑定通用负载 或 绑定同一 key}
    G -->|否| H[从可选列表隐藏]
    G -->|是| I[展示为可选工作负载]
    I --> J[选择/切换基础镜像]
    J --> K[取消与目标镜像不兼容的已选项<br/>保留兼容项与参数并提示]
    K --> F
```

- **基础镜像目录**：复用 `adminCloudWorkloads` 查询结果中的 `CONTAINER` 行，不新增 GraphQL 查询或轮询；仅纳入 `containerKey` 与 `containerImage` 均非空白的项，按展示名（`displayName` 回退 `name`）、标识与镜像地址展示；默认键优先 `ubuntu-container`，否则取首个可用项。
- **可执行工作负载集合**：仅 `STANDARD` / `HARNESS` 进入勾选列表；`CONTAINER` 节点不进入工作负载分组、不可勾选、不进入提交 `workloads`。无可用基础镜像目录时（历史环境或加载/夹具场景）不展示选择器、不做兼容过滤、展示全部可执行工作负载并省略 `containerKey`，保持向后兼容。
- **兼容性判定**：对每个可执行工作负载，沿 `dependsOnWorkloadIds` 计算直接/传递可达的 `CONTAINER` 节点：(a) 0 个 → 通用负载，兼容任意所选镜像；(b) 1 个 → 其 `containerKey` 与所选一致才兼容，否则隐藏；(c) >1 个 → 视为非法配置，不展示为可选（与服务端 `workload cannot depend on multiple containers` 一致）。判定逻辑为纯函数，输入定义快照（含 `workloadKind`、`containerKey`、`dependsOnWorkloadIds`）。
- **镜像切换清理**：切换基础镜像后，从已选工作负载中移除与目标镜像不兼容项及其参数与必须项标记，保留兼容已选项的参数与顺序，并展示非阻塞提示（如「已取消与所选基础镜像不兼容的工作负载：…」）；仅在对话框已存在选择时触发，首次打开初始化不提示。兼容列表计算依赖已加载的工作负载数据；数据未就绪时不误清理。
- **提交**：`onStart` 携带所选基础镜像标识与已选可执行工作负载（仅含可执行项及参数/必须项）；容器列表页 mutation 变量在选定基础镜像时携带 `containerKey`，未选/无目录时省略，由服务端按 `ubuntu-container` 默认解析。提交错误经共享错误映射展示在对话框内。

### 5.4 执行计划预览、隐式依赖与配额

- **工作负载定义快照**必须包含 `workloadKind`，供计划纯函数识别 `CONTAINER` 节点。
- **容器镜像节点行为**：依赖遍历仍访问 `CONTAINER` 节点以完成存在性、依赖缺失与环检测，但：
  - 不推入初始化顺序预览 `items` 与 `implicitIds`，不渲染「隐式」镜像步骤；
  - 不出现在「将自动初始化 …（默认参数）」提示中；
  - 不计入 10 条执行计划配额；10 条真实可执行工作负载（依赖基础镜像）预览长度为 10，可通过；
  - 容器镜像节点自身若存在缺失依赖等异常，仍按既有规则报告，不因跳过输出而漏检。
- **配额口径**：显式选择上限按可执行工作负载计数；预览展开后仅统计可执行条目，超过 10 条时提示「展开依赖后超过单次挂载上限（10 个），无法启动」并禁用确认；依赖环与依赖不存在提示保持既有文案与阻断行为。
- **必须项标记**：仅含初始化脚本的可执行工作负载可标记「必须」；容器镜像无脚本且不可选，不出现「必须」控件。

### 5.5 容器列表基础镜像展示

- `adminCloudContainers` 查询补齐 `containerKey`、`image`，页面按容器行展示：
  - **基础镜像标识**：`container.containerKey ?? 'ubuntu-container'`（历史缺失快照回退 Ubuntu 语义）；若已加载工作负载目录中存在对应 `CONTAINER` 行，优先展示其展示名并保留标识信息，否则直接展示标识；
  - **镜像地址**：`container.image` 非空时展示为次要文本（等宽字体风格、可截断/换行并可通过 title/悬浮查看完整地址）；为空时显示 `-`；
  - 历史行 `containerKey=null` 时标识展示 `ubuntu-container`（或对应默认展示名），不误显示为未知/空。
- 列表列布局遵循响应式表格与溢出防御：单元格 `min-w-0`，长镜像地址不撑破表格，窄视口下无横向溢出；控制面离线降级数据同样展示查询返回的镜像字段。
- 轮询刷新继续保留已打开对话框与用户输入，查询字段新增不改变轮询周期与暂停策略。

### 5.6 错误映射共享设计

- 错误映射模块导出纯函数，工作负载表单、启动对话框与列表页既有错误展示路径复用同一映射表；匹配顺序先静态完整文案再动态前缀，动态项保留服务端返回的标识/名称后缀。
- 容器镜像工作负载表单对本地规则（镜像标识格式、镜像地址非空/无空白、名称长度）继续做前置预校验与行内提示；服务端校验仍为最终边界，服务端返回错误统一经映射函数转换。
- 错误提示区域保持 `role="alert"`、`break-words` 防溢出，不改变既有错误展示位置与交互。

## 6. 技术决策与依赖约束

### 6.1 技术决策

| 编号 | 决策 | 备选方案 | 最终选择 | 理由 |
|---|---|---|---|---|
| D1 | 契约与后端边界 | A：扩展 GraphQL schema/后端；B：仅对齐管理后台前端操作与既有契约 | **B** | `contracts/**` 与 `admin-api` 已具备全部字段与校验（Issue #973），无需后端改动；最小爆炸半径，避免重复定义业务规则 |
| D2 | 容器镜像工作负载表单呈现 | A：保留字段但禁用并提示；B：隐藏脚本/参数/依赖区块并归一化提交 | **B** | 字段对容器镜像无业务意义，保留会持续误导；隐藏并归一化保证提交纯净；历史无效数据以说明告知清空避免静默丢弃 |
| D3 | 基础镜像依赖控件 | A：多选框 + 选第二个时自动替换或报错；B：独立分组单选控件（含不指定） | **B** | 单选控件从交互上杜绝同时直接选择多个基础镜像，语义与「最多 1 个」一致；传递冲突仍用候选图受影响集合预检提示 |
| D4 | 冲突预检范围 | A：只校验当前节点子树；B：当前节点 + 反向可达上游节点（候选图受影响集合） | **B** | 与 `admin-api` 全图受影响集合校验口径一致；可提前提示「上游会同时依赖多个镜像」；无关历史脏节点不阻塞当前编辑 |
| D5 | 启动对话框基础镜像数据源 | A：新增专用查询；B：复用 `adminCloudWorkloads` 中的 `CONTAINER` 行 | **B** | 启动对话框已加载工作负载列表，无需新增查询/轮询或后端接口；与页面已有数据同源，兼容管理面目录 |
| D6 | 兼容性过滤方式 | A：仅保留不兼容项并禁用；B：过滤隐藏不兼容项，切换镜像清理已选项并提示 | **B** | 与前台云容器选择体验一致，列表更聚焦；清理提示避免用户困惑；兼容项参数保留减少重填 |
| D7 | 无基础镜像目录时的行为 | A：阻断启动；B：不展示选择器，沿用旧行为并省略 `containerKey` | **B** | 兼容历史/异常环境与旧调用；服务端缺省按 `ubuntu-container` 解析，不阻断管理端启动 |
| D8 | 容器节点在预览与配额中的处理 | A：保留节点但标记为非执行；B：遍历依赖但跳过输出，仅统计可执行条目 | **B** | 与服务端执行计划口径一致；避免虚假「隐式」步骤与 10 条上限误判；仍保留环/缺失检查 |
| D9 | 错误映射位置 | A：各对话框各自维护文案；B：共享纯函数映射表 | **B** | 避免多处漂移；动态错误保留后缀；未知错误原样透出便于排障 |
| D10 | 容器列表历史空值展示 | A：显示 `-`；B：按领域口径回退 `ubuntu-container` 语义，镜像地址缺失显示 `-` | **B** | 与「历史无镜像快照按 Ubuntu 语义解释」领域口径一致；管理员不会误以为容器无镜像 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 既有 `contracts/admin-cloud-workload.graphql` 与 `contracts/admin-cloud-container.graphql` 字段 | 契约已包含所需字段与入参，本次不改契约结构 |
| 依赖 | `admin-api` Issue #973 校验语义与错误文案 | 前端错误映射与兼容性判定以此为事实源；服务端仍为最终裁决方 |
| 依赖 | 既有管理后台工作负载列表查询数据 | 作为基础镜像目录与兼容性计算输入，不新增查询 |
| 约束 | 契约先行与 L1 静态防线 | 先对齐前端 GraphQL 操作，再重新生成类型产物；`graphql:check`、`tsc -b` 必须通过；禁止手改生成目录 |
| 约束 | 前端规范 | 遵循 `docs/engineering/frontend-rules.md` 与 `ui-ux-standards.md`：无 `<12px` 字号、无中英混杂操作文案、无 `h-screen`/静态 `vh`、窄视口无横向溢出、Apollo v4 轮询不卸载表单 |
| 约束 | 独立演进 | `apps/admin-web` 禁止跨项目 import `apps/agent-web`；兼容性/过滤逻辑在管理后台内以纯函数实现 |
| 约束 | 无破坏性变更 | 不改变后端接口、数据库、缓存、鉴权与租户边界；旧调用（未传 `containerKey`）与无基础镜像目录场景保持可用 |
| 约束 | 日志规范 | 前端业务代码沿用 `src/lib/logger.ts` 唯一日志出口，不新增 `console.*`，不打印脚本、凭据或完整请求体 |

## 7. 项目结构影响（模块级）

| 层级 | 影响 | 说明 |
|---|---|---|
| `apps/admin-web` GraphQL 操作与类型 | **修改** | 补齐工作负载返回、容器列表与启动入参字段；重新生成类型产物并同步手写类型镜像 |
| `apps/admin-web` 工作负载表单与依赖/计划/错误纯函数 | **修改** | 容器镜像表单裁剪与归一化、基础镜像依赖分组单选与受影响集合冲突预检、错误中文映射扩展 |
| `apps/admin-web` 启动容器对话框与容器列表页 | **修改** | 基础镜像选择器、兼容过滤与切换清理、预览/配额口径、提交 `containerKey`、列表基础镜像列与历史回退展示 |
| `apps/admin-web` 既有测试与浏览器测试 | **增量验证/调整** | 按新交互更新既有容器脚本/表单相关断言，补充基础镜像选择、过滤、错误映射、列表展示与窄视口溢出验证 |
| `servers/**`、`contracts/**`、数据库/缓存、`docs/knowledges/domain/**` | **不改** | 后端能力、契约结构、数据模型与领域模型均无变更 |

> 精确到文件路径的改动清单由下游「实现方案」节点根据本设计展开。

## 8. 非功能需求

### 8.1 性能

- 基础镜像目录与兼容性过滤直接基于启动对话框已加载的 `adminCloudWorkloads` 数据在内存中计算，不新增查询与轮询；工作负载目录规模为数十至上百节点，依赖闭包计算复杂度与节点数和边数线性相关，交互无明显延迟。
- 容器列表新增两个标量字段随既有查询返回，不增加请求次数与数据库查询次数；10s 轮询与隐藏暂停策略不变。
- 表单/对话框切换与校验为同步计算，不引入额外网络请求或重型渲染。

### 8.2 安全

- 所有服务端约束（容器镜像字段合法性、无脚本、依赖至多一个基础镜像、启动镜像可用性与兼容性、配额）继续由 `admin-api` 强制执行；管理后台隐藏/禁用与过滤不是安全边界。
- 不改变管理员鉴权、权限校验与租户可见性；不新增跨租户数据读取或写入。
- 错误提示仅展示工作负载名称、镜像标识等管理面可见信息；日志与错误不包含脚本内容、凭据或完整请求体。

### 8.3 可观测性与运维

- 本次为前端交互与展示适配，不新增后端日志、指标、追踪或审计集合；前端不新增 `console.*` 或敏感日志。
- 沿用既有 GraphQL 请求错误链路与前端日志出口；服务端校验拒绝沿用既有请求日志记录。
- 无配置开关、数据库迁移与运维变更。

### 8.4 可访问性、兼容性与 UI 规范

- 表单类型、基础镜像依赖、启动对话框基础镜像选择器使用语义化单选/多选控件与可访问名称；错误提示使用 `role="alert"`；禁用状态有原因说明。
- 遵循 `ui-ux-standards.md`：文案全简体中文（专有名词 `Harness` 等保持标准写法）、字号不低于 12px、徽标使用语义色 token、亮/暗主题与移动窄屏适配一致。
- 长镜像地址、长工作负载名与长错误信息在卡片/表格/对话框中折行或截断，不产生横向溢出；弹窗沿用既有有效视口帧与内部滚动。
- 兼容历史数据：历史容器镜像工作负载无效配置可识别并在保存时清空；历史容器 `containerKey=null` 按 Ubuntu 语义展示；无基础镜像目录时保持旧行为。
- 兼容既有测试夹具/旧服务端响应字段缺失场景（可空字段缺省按空处理），避免因新增字段导致渲染崩溃。

## 9. 测试策略（分层落点，不展开用例矩阵）

| 层级 | 策略 |
|---|---|
| L1 静态契约防线 | 以 `contracts/admin-*.graphql` 重新生成类型产物，`graphql:check` 与 `pnpm --dir apps/admin-web run build`（`tsc -b`）通过；类型镜像与生成物一致 |
| L2 unit（jsdom） | 覆盖纯函数与组件交互：错误映射静态/动态后缀与未知错误透出；依赖闭包/兼容判定/受影响集合多容器冲突检测；计划预览排除容器节点但保留环/缺失检测；工作负载表单按类型裁剪、历史无效配置提示、提交归一化、基础镜像单选与冲突禁用；启动对话框基础镜像默认选择/切换清理/兼容过滤/提交 `containerKey`/无目录回退；容器列表基础镜像徽标与历史回退展示 |
| L2 browser（真实 Chromium） | 覆盖真实布局与交互：工作负载表单容器镜像/基础镜像分组在窄视口无横向溢出、错误提示折行；启动对话框基础镜像选择与工作负载列表中长镜像地址/长工作负载名不溢出、轮询刷新期间不卸载对话框且保留输入与焦点；容器列表新增基础镜像列在桌面与窄视口无横向溢出；沿用 `expectNoHorizontalOverflow` 与既有弹窗视口测试 |
| L3 API 集成测试 | 不新增：服务端校验、兼容性、配额与错误文案已由 Issue #973 的 `tests/api` 与 `admin-api` 单元测试覆盖；本次不改后端行为 |
| L4 全栈 E2E | 不新增：无跨服务新链路，按前端测试架构用 L1 + L2 承接纯前端适配 |

**验证关注点**：

- 契约字段补齐后检查新建/编辑工作负载返回对象具备 `containerKey`、`containerImage`，启动容器 mutation 变量包含 `containerKey`，容器列表查询字段与契约一致。
- 既有依赖环、依赖上限、自依赖、参数表单、必须项、Harness 协议形态与内置只读等回归测试保持通过；受本次 UI 裁剪影响的既有测试断言同步更新。
- 兼容性过滤需覆盖“绑定同镜像”“通用负载”“绑定其他镜像”“多容器非法配置”四类及切换镜像后的已选清理与参数保留。
- 计划预览需覆盖 10 条可执行工作负载 + 基础镜像依赖不超限，以及依赖环/缺失依赖仍可检出。

## 10. 验收标准

- [ ] 工作负载创建/更新返回包含 `containerKey`、`containerImage`；启动容器 mutation 支持并提交 `containerKey`；容器列表查询返回并展示 `containerKey`、`image`；`graphql:check` 与 `tsc -b` 通过。
- [ ] 选择「容器镜像」类型时表单不展示初始化脚本、清理脚本、参数、依赖工作负载区块及「两个脚本至少填写一个」提示；保存提交内容中脚本为空、参数为空数组、依赖为空数组；历史无效配置有清空说明。
- [ ] 标准/Harness 依赖区容器镜像项独立分组且最多选 1 个；候选图受影响集合形成多基础镜像时提示「工作负载不能同时依赖多个容器镜像」并禁用保存；既有依赖环/上限/自依赖规则不变。
- [ ] 容器镜像相关错误（镜像标识、镜像地址、类型限制、脚本/依赖限制、多容器冲突、镜像不可用、负载不兼容）均以中文提示展示，动态后缀保留，未知错误原样透出。
- [ ] 启动对话框提供基础镜像选择器，默认 Ubuntu（缺失时首个可用镜像）；仅展示与所选镜像兼容的可执行工作负载；切换镜像清理不兼容已选项并提示，保留兼容项与参数；无镜像目录时回退旧行为并省略 `containerKey`。
- [ ] 容器镜像节点不出现在工作负载选择、隐式依赖提示与初始化顺序预览中，不占 10 条配额；10 条真实工作负载 + 基础镜像依赖可正常提交，超过 10 条可执行条目仍被拦截。
- [ ] 容器列表展示基础镜像标识与镜像地址；历史 `containerKey=null` 按 `ubuntu-container` 语义展示，`image=null` 显示占位；窄视口无横向溢出。
- [ ] 不修改 `servers/**`、`contracts/**`、数据库、缓存、鉴权与领域模型文档；L1 静态校验与 L2 单元/浏览器测试通过，既有功能零回归。

## 11. 相关文档

- 产品方案：[[../../product/draft/20270102-admin-web-container-image-adaptation.md]]
- 前置产品方案（容器镜像工作负载与镜像选择）：[[../../product/draft/20261230-worker-image-selection.md]]
- 前置产品方案（容器镜像依赖校验与执行计划配额）：[[../../product/draft/20270102-workload-container-validation-quota.md]]
- 前置技术方案：[[20270102-fix-workload-container-validation-quota.md]]
- 契约：[admin-cloud-workload.graphql](../../../contracts/admin-cloud-workload.graphql)、[admin-cloud-container.graphql](../../../contracts/admin-cloud-container.graphql)
- 领域模型：
  - [40-云资源与Harness/00-上下文概览.md](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)
  - [40-云资源与Harness/01-聚合与实体.md](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
  - [01-通用语言-术语表.md](../../knowledges/domain/01-通用语言-术语表.md)
- 开发规范：[common-rules.md](../common-rules.md)、[frontend-rules.md](../frontend-rules.md)、[frontend-testing-architecture.md](../frontend-testing-architecture.md)、[ui-ux-standards.md](../ui-ux-standards.md)
- 关联 Issue：[Deliay/z-agent-gear#975](https://github.com/Deliay/z-agent-gear/issues/975)
