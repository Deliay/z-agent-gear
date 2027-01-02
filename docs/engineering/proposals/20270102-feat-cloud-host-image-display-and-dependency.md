---
description: 云容器前台基础镜像展示、工作负载依赖读模型与镜像切换联动提示的技术方案
type: Permanent
---

# 云容器基础镜像展示与工作负载依赖体验修复 - 技术提案

**功能名称**: 云容器基础镜像展示与工作负载依赖体验修复  
**关联 PRD**: [20270102-cloud-host-image-display-and-dependency.md](../../product/draft/20270102-cloud-host-image-display-and-dependency.md)  
**技术提案版本**: v1.0  
**创建日期**: 2027-01-02  
**作者**: ZeroAsh Team  
**feat-branch**: `feature/20270102-cloud-host-image-display-and-dependency`  
**领域模型影响**: `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（补全派生读模型与展示口径，无聚合/状态机/迁移变更）

---

## 1. 概述

### 1.1 背景

`20261230` 基础镜像方案上线后，`apps/agent-web` 云容器界面存在三处与 PRD 不一致的缺陷：

1. Migration 028 将全部标准工作负载的 `dependsOnWorkloadIds` 追加了 `ubuntu-container` / `nixos-container` 的 `_id`，但前台仅用当前列表中的 `STANDARD`/`HARNESS` 工作负载构造名称映射，`CONTAINER` 节点不在列表中，导致 `workloadNames.get(id) ?? id` 回退渲染原始 24 位 ObjectId；隐藏依赖同样会以原始 ID 泄露。
2. `CloudHost.containerKey` / `containerDisplayName` 已在查询字段中返回，但云容器详情区与侧边栏主机卡片未消费渲染；`CREATE_CLOUD_HOST` 操作也未选择这两个字段，创建成功后无法立即展示所选镜像。
3. Issue #970 / 相关前端修复已提供 `CloudHostHarnessOption.containerKey`，并实现基础镜像切换时对 Harness 选项过滤与工作负载/Harness 的泛化清理提示；但仍存在两处不足：提示只说明「已移除与当前基础镜像不兼容的 X」，未列出具体被移除项名称；清理与提示由 `useEffect` 差异驱动，容易受目录加载/刷新时序影响且与「用户显式切换」语义不完全一致。

### 1.2 目标

1. 在契约与 `agent-api` 读模型层提供**依赖可读名称**派生字段，隐藏容器镜像节点与不可见依赖，前台彻底禁止回退渲染原始 ID。
2. 复用既有 `CloudHostHarnessOption.containerKey`（Issue #970 方案）与前端按镜像过滤能力，将基础镜像切换清理统一为显式用户切换驱动，并在弹窗内持久提示中明确列出被移除的工作负载与 Harness 展示名称。
3. 云容器详情区与侧边栏主机卡片统一展示基础镜像展示名徽标；创建云容器操作补全 `containerKey` / `containerDisplayName` 字段选择，保证创建后立即一致。

### 1.3 范围与非目标

- **本次范围**：
  - 契约：`contracts/cloud-host.graphql`（新增 `CloudHostWorkloadDependency` 与 `CloudHostWorkloadItem.dependsOnWorkloads` 派生字段及语义注释；确认收敛既有字段口径）；
  - 后端：`servers/agent-api` 工作负载目录/设置读模型的依赖可读名称解析（不含 Harness 能力目录改动，复用既有 `CloudHostHarnessOption.containerKey`）；
  - 前端：`apps/agent-web` 新建云容器弹窗（移除项名称提示与显式切换语义）、云容器设置-工作负载（依赖可读名称）、云容器详情区与侧边栏主机卡片（基础镜像徽标）、GraphQL 操作与生成类型；
  - 领域模型同步：`docs/knowledges/domain/40-云资源与Harness/` 展示口径与读模型说明。
- **不在范围**：
  - 不新增或改造 `CloudHostHarnessOption.containerKey`（Issue #970 已落地，本次仅复用）；
  - 不修改 `cloudworkloads` / `cloudhosts` / `cloudcontainers` 集合结构、索引与迁移；
  - 不修改 createCloudHost 的镜像可见性/兼容性服务端校验逻辑与错误文案；
  - 不修改云容器生命周期、计费、存储、休眠唤醒、GitHub 项目设置路由；
  - 不改造管理后台工作负载维护界面；
  - 需求实现任务拆解、测试矩阵、上线单与代码级文件改动由下游「实现方案」节点负责。

---

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph Web["apps/agent-web（Apollo Client）"]
        Dlg[新建云容器弹窗]
        Wls[云容器设置 - 工作负载]
        Detail[云容器详情区]
        Side[侧边栏主机卡片]
    end

    subgraph Contract["contracts/cloud-host.graphql"]
        Schema["新增 CloudHostWorkloadItem.dependsOnWorkloads\n复用 CloudHostHarnessOption.containerKey（已存在）\n复用 CloudHost.containerKey/containerDisplayName\nCREATE_CLOUD_HOST 补全字段选择"]
    end

    subgraph API["servers/agent-api"]
        Life[LifecycleManager.getCapabilities\n既有 Harness 兼容镜像字段复用]
        WlsSvc[CloudHostWorkloadService\n依赖可读名称派生]
        Cat[CloudWorkloadCatalog\n依赖图解析 resolveWorkloadContainerKeyMap]
    end

    subgraph DB["MongoDB（只读查询，无结构变更）"]
        CW[(cloudworkloads)]
        CH[(cloudhosts)]
    end

    Dlg -->|cloudHostCapabilities / cloudHostWorkloadCatalog / createCloudHost| API
    Wls -->|cloudHostWorkloads| API
    Detail --> Side
    Side -->|controllers.cloudHost / cloudHost| API
    API --> Cat
    Cat --> CW
    API --> CH
    Contract -.->|graphql:codegen| Web
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React 19 + TypeScript strict、Tailwind CSS v4、Apollo Client v4 | 复用现有弹窗、徽标与列表组件；遵循 `ui-ux-standards.md` |
| 契约 | GraphQL SDL（`contracts/*.graphql`）+ GraphQL Code Generator | 契约先行，生成类型与操作类型；禁止手改生成文件 |
| 后端 | Node.js 24 + TypeScript strict、GraphQL-Yoga、Mongoose | 解析层保持薄，派生逻辑复用现有目录服务 |
| 数据库 | MongoDB（`cloudworkloads`、`cloudhosts`） | 仅只读查询，无 schema / 索引 / migration 变更 |
| 缓存 | 无新增缓存 | 复用既有请求内计算，不引入 Redis 或进程缓存 |

### 2.3 模块划分

```mermaid
graph LR
    A[契约 contracts/cloud-host.graphql] --> B[agent-api 云容器能力目录]
    A --> C[agent-api 工作负载目录/设置服务]
    A --> D[agent-web GraphQL 操作与生成类型]
    B --> E[agent-web 新建云容器弹窗]
    C --> E
    C --> F[agent-web 工作负载设置区]
    D --> G[agent-web 详情区与侧边栏卡片]
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| `contracts/cloud-host.graphql` | 新增工作负载依赖可读名称读模型与注释口径；既有 `CloudHostHarnessOption.containerKey` 保持不变 | 纯新增字段与派生类型，保持存量字段兼容 |
| `servers/agent-api` 云容器能力目录 | 继续返回既有派生 `CloudHostHarnessOption.containerKey` | 不改动（Issue #970 已实现），仅作为前台兼容判定来源 |
| `servers/agent-api` 工作负载目录/设置服务 | 为 `cloudHostWorkloadCatalog` 与 `cloudHostWorkloads` 派生 `dependsOnWorkloads` | 在已有目录结果内解析名称；过滤 `CONTAINER` 与不可见/缺失依赖；不增加额外查询 |
| `apps/agent-web` 新建云容器弹窗 | 基础镜像联动过滤工作负载与 Harness；显式切换时清理不兼容已选项并在提示中列出被移除项名称 | 仅用户显式切换触发清理；提示用语义状态色与 `role="status"`，记录实际被移除项展示名 |
| `apps/agent-web` 工作负载设置区 | 依赖行改为消费 `dependsOnWorkloads`，不再回退原始 ID | 保持分组、安装参数与进度交互不变 |
| `apps/agent-web` 详情区与侧边栏卡片 | 展示 `containerDisplayName` 徽标 | 复用既有徽标视觉规范，历史值由服务端回退 `Ubuntu` |
| `apps/agent-web` GraphQL 操作 | 补全 `CREATE_CLOUD_HOST` 返回 `containerKey` / `containerDisplayName`，并选择 `dependsOnWorkloads` | 通过 `graphql:codegen` 更新生成类型，不手改生成文件 |

---

## 3. API 契约设计

### 3.1 GraphQL Schema 变更（`contracts/cloud-host.graphql`）

#### 1) 既有字段确认（无需改 schema）

- `CloudHostHarnessOption.containerKey: String` 已由 Issue #970 落地并经 `graphql:codegen` 生成，本次直接复用；语义沿用「派生：Harness 工作负载直接/传递依赖的容器基础镜像 slug，`null` 表示不限镜像通用项」，租户可见性过滤口径不变；
- `CloudHost.containerKey: String!`、`CloudHost.containerDisplayName: String!` 已在契约中，历史无快照由服务端回退 `ubuntu-container` / `Ubuntu`；
- `cloudHostCapabilities.containerOptions` 与 `cloudHostWorkloadCatalog(containerKey)` 保持既有签名与过滤口径；
- `apps/agent-web` 的 `CREATE_CLOUD_HOST` 操作补充选择 `containerKey`、`containerDisplayName`（以及既有 `CloudHostFields` 片段中对应字段），确保创建成功返回值可直接驱动界面展示；
- 当前 `CloudHostWorkloadItem` 已有 `containerKey` / `presetKey` 派生字段，本次在其基础上仅新增下述 `dependsOnWorkloads`。

#### 2) `CloudHostWorkloadItem` 新增依赖可读名称派生字段

```graphql
type CloudHostWorkloadDependency {
  workloadId: ID!
  name: String!
  displayName: String!
  workloadKind: CloudWorkloadKind!
}

type CloudHostWorkloadItem {
  # 存量兼容字段：原始直接依赖 ID 列表（内容口径不变，不用于前台展示）
  dependsOnWorkloadIds: [ID!]!
  # 新增派生字段：面向展示的直接依赖项（已剔除 CONTAINER 与不可见/缺失依赖）
  dependsOnWorkloads: [CloudHostWorkloadDependency!]!
}
```

- **派生规则**：
  - 顺序与 `dependsOnWorkloadIds` 保持一致，按 ID 映射；
  - `workloadKind === CONTAINER` 的依赖节点不进入 `dependsOnWorkloads`（基础镜像归属不属于应用层依赖展示）；
  - 仅当依赖工作负载对当前租户可见、且存在于可解析目录（运行时列表含本机已安装项）时返回；隐藏、已删除或缺失的依赖直接省略，避免通过名称/ID 泄露存在性；
  - `displayName` 使用目录既有回退口径（空值回退 `name`）；
  - `cloudHostWorkloadCatalog`（创建期）与 `cloudHostWorkloads`（运行期）都返回该字段。
- `dependsOnWorkloadIds` 保留以兼容旧客户端与既有断言；契约注释明确「仅兼容保留，展示必须使用 `dependsOnWorkloads`，禁止回退渲染原始 ID」。

### 3.2 错误码与提示

- 不新增服务端错误码；既有公开错误文案保持逐字不变：
  - `container image is not available: <key>`
  - `workload is incompatible with selected container: <name>`
  - `harness is not available: <key>`
  - `invalid harness key: <key>`
- 前台将上述错误映射为既有中文提示；本次切换清理提示为纯客户端交互文案，不涉及服务端错误。
- 事件通道：无新增或变更的领域事件 / WebSocket 消息 / 内部 REST 契约。

### 3.3 鉴权与多租户边界

- 所有查询/变更沿用前台用户 JWT 鉴权（`Authorization: Bearer <token>`）；
- `cloudHostCapabilities.harnessOptions` 与 `containerOptions` 继续经 `visibleFilter(tenantId)` 过滤；
- `dependsOnWorkloads` 的解析必须叠加当前租户可见性：不可见依赖不返回名称（不得因派生字段绕过「隐式隐藏依赖不单独暴露」口径）；隐式隐藏依赖仍照常进入服务端工作负载执行计划，只是不用于前台展示；
- `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 仍按当前用户/租户上下文鉴权，无新增权限点；
- 服务端创建/安装时的基础镜像可见性与兼容性校验仍是唯一安全边界，前台过滤与提示不作为安全控制。

---

## 4. 数据模型

### 4.1 数据库

无集合结构、字段、索引或迁移变更。涉及既有集合的读模型口径：

| 集合 | 既有字段 | 本次口径 |
|---|---|---|
| `cloudhosts` | `containerWorkloadId` / `containerKey` / `containerDisplayName` / `containerImage` | 创建时快照保持现状；读侧历史 `null` 回退 `ubuntu-container` / `Ubuntu`；详情与卡片展示名称来自 `containerDisplayName`，创建成功响应同样返回这两个字段 |
| `cloudworkloads` | `workloadKind` / `containerKey` / `dependsOnWorkloadIds` / `displayName` / `harnessKey` | 只读用于派生依赖可读名称、Harness 兼容镜像 slug 与工作负载兼容镜像 slug；不写回、不改动 Migration 028 结果 |

**派生读模型（不落库）**：

- `CloudHostWorkloadItem.dependsOnWorkloads`（本次新增）：请求级基于当前目录结果与依赖图解析，随响应返回；
- `CloudHostHarnessOption.containerKey`（Issue #970 已有，本次复用）：请求级基于依赖图解析 `resolveWorkloadContainerKeyMap` 结果返回；
- 无新增持久化字段，无历史数据修复脚本。

### 4.2 缓存

- 不新增缓存键、TTL 或失效逻辑；
- 依赖解析复用现有目录查询结果，在单次请求内完成，保持请求级批量读取，不产生逐项 N+1 查询；
- 不引入跨请求缓存，避免管理员调整工作负载依赖/可见性后出现展示陈旧。

---

## 5. 技术设计

### 5.1 核心流程

#### 流程 A：创建云容器并展示基础镜像

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as agent-api
    participant M as MongoDB

    U->>W: 打开新建云容器
    W->>A: cloudHostCapabilities + cloudHostWorkloadCatalog(containerKey)
    A->>M: 查询可见容器镜像 / Harness / 标准负载与依赖图
    A-->>W: containerOptions / harnessOptions(含 containerKey) / 工作负载(含 dependsOnWorkloads)
    U->>W: 提交创建（所选 containerKey / harnessKeys / workloadIds）
    W->>A: createCloudHost
    A->>M: 校验可见性/兼容性并落库快照
    A-->>W: CloudHost（含 containerKey / containerDisplayName）
    W-->>U: 详情与侧边栏立即展示基础镜像名称徽标
```

#### 流程 B：切换基础镜像联动清理与提示

```mermaid
stateDiagram-v2
    [*] --> 已加载: 弹窗打开 / 默认镜像
    已加载 --> 已加载: 后台刷新目录（不清理、不提示）
    已加载 --> 计算差异: 用户显式切换基础镜像
    计算差异 --> 清理并提示: 存在不兼容的已选工作负载/Harness
    计算差异 --> 保持选择: 无已选项冲突
    清理并提示 --> 已加载: 更新移除提示并隐藏不兼容选项
    保持选择 --> 已加载: 清空旧移除提示
```

### 5.2 关键设计点

#### 设计点 1：依赖展示由服务端派生，前台零 ID 回退

- 依赖名称解析放在 `agent-api` 读模型层：在已有目录数据上构造可读映射，输出 `dependsOnWorkloads`；
- 前台两处列表统一消费 `dependsOnWorkloads`：非空时渲染「依赖：名称1、名称2」，为空时不渲染依赖行；**移除** `workloadNames.get(id) ?? id` 形式的原始 ID 回退；
- 服务端解析时排除 `CONTAINER` 依赖与当前不可解析/不可见的依赖，既解决基础镜像节点泄露，也解决隐藏依赖泄露；
- `dependsOnWorkloadIds` 保持原样输出，避免破坏旧客户端与既有契约测试；新展示逻辑不读取它。

#### 设计点 2：复用既有 Harness 镜像兼容字段

- `agent-api` 的 `getCapabilities` 已（Issue #970）按含 `container` 节点的全量目录依赖图，为 `CloudHostHarnessOption` 派生 `containerKey`：内置 Harness 与通用自定义 Harness 为 `null`，绑定特定镜像的自定义 Harness 返回对应 slug；租户可见性过滤口径不变；本次不重复实现、不改变其语义；
- 前台已有按 `harnessOptions[].containerKey` 过滤 `supportedHarnesses` 的逻辑，本次保留并把它纳入显式切换清理的统一计算，确保移除项可归因并展示名称。

#### 设计点 3：Switch 清理语义与提示

- **触发条件**：改为用户点击基础镜像选项、基础镜像 key 实际变化时执行清理与提示；不再依赖通用 `useEffect` 监听选项列表差异（现有实现已用 `previousContainerKeyRef` + 目录就绪守卫缓解误清空，但仍会在能力/目录异步变化时产生隐式联动）；初次打开、后台刷新、目录重载不触发清理与提示；
- **清理口径**：以当前已选 `workloadIds` / `harnessKeys` 对照当前选项目录（工作负载取目录项的 `containerKey`，Harness 取 `harnessOptions[].containerKey`）；`null` 视为通用兼容，非空且不等于新 key 视为不兼容；
- **同时清理**：按同一规则计算不兼容的工作负载与 Harness，一次性更新两处勾选状态与兼容列表；已被清理的项不因切回原镜像自动恢复；
- **提示展示**：若本次清理移除了至少一项，在弹窗内展示 inline 提示区，列出被移除项的展示名称（按「预装工作负载 / Harness 工具」分组或串联，例如「已自动移除与 NixOS 不兼容的选项：Docker、My Harness」）；使用语义 warning/info 样式与 `role="status"`，字号不低于 `text-xs`；提示保持到下一次切换或弹窗关闭重置；无移除时清空旧提示且不渲染提示区；
- **选项过滤**：工作负载继续按所选 `containerKey` 过滤（服务端查询参数 + 目录项 `containerKey` 双重过滤），Harness 在前台按 `harnessOptions[].containerKey` 过滤，保证列表只展示当前镜像兼容项；
- **竞态与加载**：目录查询加载中不根据空列表清理已选状态；服务端仍对最终提交做完整兼容校验，前台不承担安全边界。

#### 设计点 4：基础镜像展示复用快照口径

- 详情区与侧边栏卡片统一使用 `cloudHost.containerDisplayName` 渲染基础镜像徽标，不查询 `containerOptions` 反查名称，保证已创建云容器沿用创建时快照名、管理员改名不影响存量展示；
- 服务端已对历史空快照回退 `Ubuntu`，前台不额外拼接技术 slug 作为展示文案；
- 创建云容器操作补齐 `containerKey` / `containerDisplayName` 字段选择，使创建成功返回对象与列表查询结构一致，避免创建后详情短暂缺失镜像信息。

---

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 编号 | 决策项 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|---|
| D1 | 工作负载依赖名称解析位置 | A：前台用可见目录 + `containerOptions.workloadId` 集合过滤容器节点 | B：服务端新增 `dependsOnWorkloads` 可读名称派生字段 | **选项 B** | 前台无法获知隐藏依赖类型与名称，仅过滤容器节点仍会泄露隐藏依赖 ID；服务端在既有目录内解析无额外查询，且可统一覆盖创建期与运行期两条路径 |
| D2 | 存量 `dependsOnWorkloadIds` 处理 | A：直接过滤容器节点改变原字段语义 | B：保持原样，新增展示字段，前台禁止回退 ID | **选项 B** | 保持契约向后兼容与旧客户端行为，同时以新字段明确展示口径，避免两个语义混用 |
| D3 | Harness 镜像兼容信息来源 | A：新增独立查询获取 Harness 镜像绑定 | B：复用既有 `CloudHostHarnessOption.containerKey`（Issue #970） | **选项 B** | 该派生字段已随能力目录返回并经租户可见性过滤，与工作负载 `containerKey` 口径一致；本次无需后端与契约改动 |
| D4 | 切换镜像清理触发方式 | A：通用 `useEffect` 监听选项列表变化后过滤 | B：用户显式切换基础镜像事件驱动清理与提示 | **选项 B** | 避免后台刷新、目录重载、初次数据到达时误清空已选项或误提示；移除项可精确归因到本次切换 |
| D5 | 清理提示呈现形式 | A：短暂 toast | B：弹窗内 inline 持久提示（至下次切换/关闭） | **选项 B** | 用户切换后可能继续勾选，toast 易错过且不利于无障碍阅读；inline 提示可列出完整被移除项名称并保持可见 |
| D6 | 是否引入数据迁移 | A：清洗 `dependsOnWorkloadIds` 去掉容器节点 | B：不迁移，读模型派生剔除展示 | **选项 B** | 依赖图执行计划仍依赖容器节点进行兼容校验；迁移会破坏服务端展开与执行语义，且无必要 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `contracts/cloud-host.graphql` 先行更新并执行 `graphql:codegen` | 前端操作与生成类型必须与契约同步，`graphql:check` 与类型检查通过 |
| 依赖 | `20261230` 基础镜像能力与 Issue #970 既有实现（均已合入主干） | 复用 `containerOptions`、`CloudHostHarnessOption.containerKey`、`CloudHostWorkloadItem.containerKey` 派生映射与 `cloudHostWorkloadCatalog` 过滤；不重复实现既有能力 |
| 依赖 | createCloudHost 返回字段契约 | 需保证创建结果包含 `containerKey` / `containerDisplayName`（如存在 resolver 丢字段回归，由契约与生成类型提前拦截） |
| 约束 | 不改数据库结构与迁移 | 无 schema / 索引 / migration 变更 |
| 约束 | 不改服务端兼容校验与错误文案 | 前台仅做体验优化，安全边界保持不变 |
| 约束 | 遵守 UI/UX 规范 | 最小字号 `text-xs`，语义色 token，非仅颜色传达状态，长文本 `break-words`/`min-w-0` 防溢出 |
| 约束 | 领域模型同步 | 更新 `docs/knowledges/domain/40-云资源与Harness/` 展示口径与读模型说明 |

---

## 7. 非功能需求

### 7.1 性能

- `dependsOnWorkloads` 与 Harness `containerKey` 均在已有目录查询结果上做内存映射/图解析，不新增数据库查询，保持单次 GraphQL 请求开销为线性；
- 切换基础镜像的兼容过滤与移除项计算为纯内存操作，交互反馈应在毫秒级完成；
- 前端保持 Apollo 查询缓存复用，不新增轮询。

### 7.2 安全

- 依赖可读名称必须叠加租户可见性过滤，禁止通过派生字段泄露隐藏或已删除工作负载的名称与存在性；
- 界面不得回退展示原始 ObjectId；服务端公开错误文案不得夹带内部堆栈或不可见资源信息；
- 服务端继续强制校验基础镜像可见性与工作负载兼容性，前台隐藏不作为安全边界；
- 无新增密钥、日志敏感字段或跨租户读取路径。

### 7.3 可观测性

- 复用既有结构化日志与可见性拒绝日志（`logVisibilityDenied`），不新增 `console` 调用与变参日志；
- 不新增领域事件或追踪 span；派生字段计算为纯读路径，不引入额外告警；
- 错误展示沿用既有前台错误映射，不记录用户输入详情或凭据。

### 7.4 可用性与无障碍

- 基础镜像名称为文本徽标，不依赖颜色单独传达，亮/暗主题使用语义 token；
- 移除提示使用 `role="status"`（或等效可被读屏识别的区域）并保持足够视觉对比；
- 窄视口下徽标与依赖文本换行/截断不产生横向溢出，遵循 `ui-ux-standards.md` 字号底线。

---

## 8. 验收标准

- [ ] `contracts/cloud-host.graphql` 更新完成，`CloudHostWorkloadDependency`、`CloudHostWorkloadItem.dependsOnWorkloads` 定义与注释清晰；既有 `CloudHostHarnessOption.containerKey` 口径保持不变；`graphql:codegen` / `graphql:check` 通过；
- [ ] 创建期与运行期工作负载列表不再返回或展示容器镜像节点依赖，前台不存在原始 ID 回退展示；
- [ ] 依赖项不可见/已删除时不泄露名称或 ID；
- [ ] 复用既有 `cloudHostCapabilities.harnessOptions.containerKey` 完成自定义 Harness 镜像兼容过滤（无后端契约改动）；
- [ ] 新建云容器切换基础镜像时联动过滤工作负载与 Harness，自动取消不兼容已选项并展示包含名称的 inline 提示；无冲突时不提示；后台刷新不误触发；
- [ ] 云容器详情区与侧边栏卡片展示基础镜像名称徽标，历史云容器展示 `Ubuntu`；
- [ ] 创建云容器返回对象包含 `containerKey` / `containerDisplayName`，创建成功后无需刷新即可展示；
- [ ] 服务端不可见镜像与不兼容工作负载的拒绝行为、错误文案保持不变；
- [ ] 无数据库 schema / 索引 / 迁移变更；
- [ ] 领域模型文档已同步更新。

---

## 9. 相关文档

- 产品文档：[20270102-cloud-host-image-display-and-dependency.md](../../product/draft/20270102-cloud-host-image-display-and-dependency.md)
- 基础能力产品文档：[20261230-worker-image-selection.md](../../product/draft/20261230-worker-image-selection.md)
- 基础能力技术提案：[20261230-feat-worker-image-selection.md](./20261230-feat-worker-image-selection.md)
- 契约：[contracts/cloud-host.graphql](../../../contracts/cloud-host.graphql)
- 开发规范：[common-rules.md](../common-rules.md)、[backend-rules.md](../backend-rules.md)、[frontend-rules.md](../frontend-rules.md)、[ui-ux-standards.md](../ui-ux-standards.md)
- 领域模型：[40-云资源与Harness/00-上下文概览.md](../../knowledges/domain/40-云资源与Harness/00-上下文概览.md)、[40-云资源与Harness/01-聚合与实体.md](../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md)
