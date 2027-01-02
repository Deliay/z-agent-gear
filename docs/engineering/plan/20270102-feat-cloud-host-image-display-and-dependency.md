---
description: 云容器基础镜像展示与工作负载依赖体验修复实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：GraphQL 新增 CloudHostWorkloadDependency 与 CloudHostWorkloadItem.dependsOnWorkloads 可读依赖派生读模型（剔除 CONTAINER、隐藏/已删除依赖，保留 dependsOnWorkloadIds 兼容），agent-api 在 cloudHostWorkloads / cloudHostWorkloadCatalog 中复用现有目录结果零额外查询派生；agent-web 严格消费 dependsOnWorkloads 禁止原始 ID 回退，新建云容器切换基础镜像改为显式切换驱动并用已见目录元数据缓存列出被移除项展示名称的持久 inline 提示，详情区与侧边栏主机卡片展示 containerDisplayName 徽标，CREATE_CLOUD_HOST 补全 containerKey/containerDisplayName；含实现顺序、TDD/DDD 落点、测试矩阵、零迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist；含独立 API 集成测试 spec
type: Permanent
---

# 云容器基础镜像展示与工作负载依赖体验修复 - 实现方案

**功能名称**：云容器基础镜像展示与工作负载依赖体验修复（Issue #974）
**关联 PRD**：[[../../product/draft/20270102-cloud-host-image-display-and-dependency.md]]
**关联技术提案**：[[../proposals/20270102-feat-cloud-host-image-display-and-dependency.md]]
**关联 Issue**：[Deliay/z-agent-gear#974](https://github.com/Deliay/z-agent-gear/issues/974)
**实现计划版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-cloud-host-image-display-and-dependency`
**领域模型影响**：技术提案已同步更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（方案说明、对外契约表、核心不变量 #20 延伸口径）与 `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（`CloudHost` 基础镜像展示口径、`CloudHostWorkloadItem` 派生读模型 `dependsOnWorkloads`），随上游提交 `701d93a1` 同分支同 PR。本实现计划不新增/修改领域概念、聚合字段、状态机、权限或持久化结构；实现期仅做代码事实一致性核对，如发现不一致按 `common-rules.md`「代码 > 契约 > 领域模型文档」回写修正。

> 本计划是 [[../proposals/20270102-feat-cloud-host-image-display-and-dependency.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约语义、错误文案、数据模型与设计取舍以技术提案 §2~§6 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。独立后端 API 集成测试 spec 见 [[20270102-feat-cloud-host-image-display-and-dependency-api-spec.md]]。
>
> **上游审核状态与待确认事项落点**：方案审核通过、问题清单为空；5 项非阻断建议均已在本文 §8.2 统一裁决——① 快速切换基础镜像使用已见目录项元数据缓存（D4）；② 后端名称映射查找表口径与 MCP 检查（D2/D3）；③ 设置页 `ControllerListSection` 增强不纳入本次范围（D7）；④ `HostsPanel` 徽标布局约束与 `dependsOnWorkloads` 可选兼容（D3/D5）；⑤ PRD 用语优化不影响语义，不改动已评审上游 PRD（D8）。

## 1. 目标与范围

### 1.1 目标

按技术提案 §1.2 目标与 §8 验收标准拆解为可执行任务：

1. **工作负载依赖可读名称（G1）**：`contracts/cloud-host.graphql` 新增 `CloudHostWorkloadDependency` 与 `CloudHostWorkloadItem.dependsOnWorkloads: [CloudHostWorkloadDependency!]!`；`agent-api` 在 `cloudHostWorkloadCatalog`（创建期）与 `cloudHostWorkloads`（运行期）基于当前可见目录结果请求级派生，按 `dependsOnWorkloadIds` 原顺序返回可读依赖，剔除 `CONTAINER` 节点与隐藏/已删除/缺失依赖；`dependsOnWorkloadIds` 原样保留；`agent-web` 两处工作负载列表严格消费 `dependsOnWorkloads`，禁止 `dependsOnWorkloadIds` 回退渲染原始 ID。
2. **基础镜像名称展示（G2）**：云容器详情区（`ControllerConfigPage` 的 `CloudHostPanel`）与侧边栏主机卡片（`HostsPanel`）展示 `CloudHost.containerDisplayName` 徽标；历史 `null` 由服务端回退 `Ubuntu`，前台不反查 `containerOptions`；`CREATE_CLOUD_HOST` 操作补全 `containerKey` / `containerDisplayName` 字段选择并同步生成物。
3. **切换基础镜像联动清理与名称提示（G3）**：`apps/agent-web` 新建云容器弹窗将工作负载/Harness 清理从通用 `useEffect` 差异驱动改为**用户显式切换基础镜像事件驱动**；一次性清理不兼容的已选工作负载与 Harness，使用已见目录项元数据缓存保证快速连续切换/加载窗口也能识别通用项并输出完整被移除项展示名称；弹窗内持久 inline `role="status"` 提示（下次切换或关闭重置），初次打开/后台刷新/目录重载不清理不提示；切回原镜像不自动恢复；服务端兼容校验与错误文案保持不变。
4. **零迁移与回归（G4）**：无数据库 schema/索引/迁移/缓存键/事件/环境变量变更；复用既有 `CloudHostHarnessOption.containerKey`（Issue #970）与 `CloudHost.containerKey`/`containerDisplayName` 快照；仅做 `agent-api` + `agent-web` 改动，其余子项目零生产代码改动。
5. **文档与测试交付**：本实现方案 + 独立 API 集成测试 spec 同分支同 PR 提交；领域模型仅核对不改语义。

### 1.2 在范围

- **contract**：`contracts/cloud-host.graphql` 新增 `CloudHostWorkloadDependency`、`CloudHostWorkloadItem.dependsOnWorkloads` 及注释；`servers/agent-api/src/graphql/schemas/cloud-host.ts` 逐字段对齐；`apps/agent-web` GraphQL Codegen 同步生成物。
- **backend（仅 `servers/agent-api`）**：`CloudHostWorkloadService` 读模型新增 `dependsOnWorkloads`（`list` / `listCatalog` / 合成已删除已安装项），零额外 DB 查询、零泄漏隐藏依赖；相关单测；确认 MCP `workload_list` 复用 `list()` 无副作用。
- **frontend（仅 `apps/agent-web`）**：GraphQL 手写类型与查询/变更文档、codegen；`NewCloudHostDialog` 显式切换清理 + 元数据缓存 + 按名称持久提示 + 依赖可读名称；`CloudHostWorkloadsSection` 依赖可读名称；`ControllerConfigPage` 与 `HostsPanel` 基础镜像徽标；`CloudHostData` 手写类型补字段；unit/browser 测试。
- **infra**：无部署/镜像/环境变量/迁移/缓存变更；仅上线单（发布顺序、回滚、监控告警、环境变量清单）。
- **qa**：`agent-api` schema/service/MCP 单测；`agent-web` unit/browser；新增 `tests/api` 独立后端 API 集成套件（`cloud-host-workload-dependency`）与既有云容器/工作负载/可见性/历史读取回归；独立 API spec 文档。
- **文档**：本实现方案与独立 API 集成测试 spec；不修改上游 PRD/技术提案/领域模型语义。

### 1.3 不在范围

- **其他子项目生产代码**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 零改动（无管理端契约、控制器协议、容器拉起载荷、CLI、后台页面变更）。
- **新增能力/数据模型变更**：不新增/修改集合、字段、索引、迁移、回填、默认数据、Redis 缓存键或进程缓存；不修改 `cloudworkloads.dependsOnWorkloadIds`（Migration 028 结果不变）与 `cloudhosts` 快照字段语义。
- **既有服务端安全边界**：不修改 `createCloudHost` 镜像可见性/兼容性校验、错误白名单与逐字文案；不改 `getCapabilities`（既有 `CloudHostHarnessOption.containerKey`，Issue #970 已落地）；不改 `cloudHostCapabilities.containerOptions`；不改 `cloud-controller`/唤醒/GitHub 设置/运行期安装逻辑。
- **前端范围外页面**：不改 `ControllerListSection`（设置页「活跃计算实例」卡片，技术提案未要求）；不改 `useCloudHostProvisioning` 编排状态机；不改云容器生命周期/计费/存储/会话组件；不重做 UI 视觉稿。
- **测试范围外**：不新增 `tests/e2e` 用例/不扩大 `@smoke`（UI 归 L2 unit/browser，后端分支归 L3 API）；不验证真实 K8s 镜像拉起或真实集群健康检查；不修改历史锁定 PRD/提案语义。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与守卫先行（RED）<br/>contracts/cloud-host.graphql 新增 CloudHostWorkloadDependency<br/>+ CloudHostWorkloadItem.dependsOnWorkloads<br/>agent-api 运行时 schema 同步<br/>schema/service/前端/API 用例先红"]
    P1["Phase 1 agent-api 读模型派生（GREEN）<br/>CloudHostWorkloadService list/listCatalog/合成项<br/>可见映射剔除 container 与隐藏/删除依赖<br/>零额外查询；MCP 兼容检查"]
    P2["Phase 2 agent-web 数据层与生成物<br/>手写 types/queries/mutations<br/>CLOUD_HOST_WORKLOADS/CATALOG 选 dependsOnWorkloads<br/>CREATE_CLOUD_HOST 补 containerKey/containerDisplayName<br/>graphql:codegen"]
    P3["Phase 3 agent-web 消费与交互<br/>两处依赖行只读 dependsOnWorkloads<br/>NewCloudHostDialog 显式切换清理 + 元数据缓存 + 名称提示<br/>详情区与 HostsPanel 基础镜像徽标"]
    P4["Phase 4 tests/api 独立套件与回归<br/>新增 cloud-host-workload-dependency.test.ts<br/>既有云容器/工作负载/可见性/历史套件串行回归"]
    P5["Phase 5 文档/门禁/上线收口<br/>全量单测/build/graphql:check/API 串行<br/>独立 API spec 核对 + 上线单"]

    P0 --> P1
    P0 --> P2
    P2 --> P3
    P1 --> P4
    P3 --> P4
    P4 --> P5
```

- **Phase 0 先行**：`contracts/cloud-host.graphql` 与 `servers/agent-api/src/graphql/schemas/cloud-host.ts` 必须同时新增依赖类型与字段；现有 `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` 的 `COMPARED_DEFINITIONS` 需纳入 `CloudHostWorkloadDependency`，仅改契约即先 RED；前端/API 新用例同步先写失败断言，禁止删断言式假绿。
- **Phase 1 依赖 Phase 0**：先扩展 `CloudHostWorkloadItem` 返回类型与派生 helper，再接入 `list`/`listCatalog`/合成项；构建名称映射必须复用已有目录查询结果，不新增数据库查询、不泄露隐藏依赖。
- **Phase 2 依赖 Phase 0**：先补手写 `types.ts`/`queries.ts`/`mutations.ts`，执行 `graphql:codegen` 生成 `generated/{schema,operations}.ts`，再改组件；禁止手改生成物。
- **Phase 3 依赖 Phase 2**：依赖行先切 `dependsOnWorkloads` 并删除 ID 回退；`NewCloudHostDialog` 重构显式切换事件处理与元数据缓存/提示；详情区与 `HostsPanel` 徽标可并行；保持既有表单/规格/存储/GitHub 输入不重置。
- **Phase 4 依赖 Phase 1/2/3**：API 集成通过真实 GraphQL/DB 路径验证创建期与运行期 `dependsOnWorkloads`、隐藏/租户/删除过滤、创建响应与历史快照字段；新增测试文件与 support，受控内置镜像可见性在 `finally`/`afterAll` 恢复。
- **Phase 5 收口**：`agent-api`/`agent-web` 全量门禁与四个零改动子项目构建回归、`tests/api` 串行全量通过；核对领域模型/契约/上线单及 API spec 一致。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 约定：`新增` = 新建文件；`修改` = 存量改动；`生成物` = codegen 产物，禁止手改；`零改动` = 明确不改并给理由。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` | 修改 | ① 在 `CloudHostWorkloadItem` 前新增 `type CloudHostWorkloadDependency { workloadId: ID! name: String! displayName: String! workloadKind: CloudWorkloadKind! }` 及注释（面向展示的直接依赖项，已剔除容器基础镜像与不可见/缺失项）；② `CloudHostWorkloadItem` 在 `dependsOnWorkloadIds` 后新增 `dependsOnWorkloads: [CloudHostWorkloadDependency!]!` 及注释：存量 `dependsOnWorkloadIds` 仅兼容保留、展示必须使用 `dependsOnWorkloads`、禁止回退渲染原始 ID；③ 保留 `CloudHostHarnessOption.containerKey`、`CloudHost.containerKey/containerDisplayName`、`cloudHostWorkloads(controllerId)`、`cloudHostWorkloadCatalog(containerKey)` 定义与语义；不新增/修改其他类型、字段、枚举、错误码、输入参数 | 提案 §3.1.1 / §3.1.2；PRD 功能点 1/2 |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 修改 | 逐字段镜像新增 `CloudHostWorkloadDependency` 与 `CloudHostWorkloadItem.dependsOnWorkloads`（字段顺序与契约一致，确保 `print()` 双写守卫通过）；其余定义不变 | 提案 §3.1.2；`T-AG-SC1/SC2` 契约双写守卫 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物（修改） | 运行 `pnpm --dir apps/agent-web run graphql:codegen` 生成 `CloudHostWorkloadDependency`、`CloudHostWorkloadItem.dependsOnWorkloads` 及两个查询/创建变更的操作类型；禁止手改生成物 | `frontend-rules.md` L1；提案 §6.2 |
| 其他契约（`admin-*.graphql`、`cloud-storage.graphql`、`cloud-controller-websocket.md`、`observability.md`） | **零改动** | 无管理端/控制器内部协议/存储/事件/日志字段变更；`admin-cloud-workload` 无需新增字段 | 提案 §3.2 / §4 / §6.2 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **修改** | 唯一后端落点：工作负载读模型新增 `dependsOnWorkloads` 派生与单测；不改云容器创建/能力目录/生命周期既有逻辑 |
| `servers/admin-api` | **零改动** | 工作负载 CRUD/依赖图校验/可见性/迁移 028 已具备，本次只读复用 |
| `servers/controller-api` | **零改动** | 不涉及会话/ACP/控制器协议 |
| `servers/cloud-controller` | **零改动** | 不涉及容器拉起/镜像选择/工作负载执行 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/工作负载执行/ACP 协议 |

#### 3.2.1 agent-api 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/cloud-host-workload-service.ts` | 修改 | ① 导出/新增依赖读模型类型（`CloudHostWorkloadDependency`：`workloadId`/`name`/`displayName`/`workloadKind`）并在 `CloudHostWorkloadItem` 增加 `dependsOnWorkloads: CloudHostWorkloadDependency[]`；② 新增私有纯内存派生 helper（接收名称查找 `Map<id, {id,name,displayName,workloadKind}>`，显式剔除 `workloadKind.toLowerCase()==='container'`，按 `dependsOnWorkloadIds` 顺序映射，未找到（隐藏/已删除/缺失）直接跳过，`displayName` 空值回落 `name`，`workloadKind` 归一为大写 `STANDARD`/`HARNESS`；不查库）；③ `list(userId, controllerId)`：在现有 `visible`（`listAll(tenantId)`）与 `installedOnly`（`findByIds` 补全）结果上构建名称映射：**`visible ∪ installedOnly` 集合并显式剔除 container**，再映射每个条目；已安装但定义删除的合成项固定 `dependsOnWorkloads: []`；保持 `dependsOnWorkloadIds` 原值透出；④ `listCatalog(tenantId, containerKey?)`：将可见目录读取统一为 `catalog.listAll(tenantId)`（与既有 `listStandard(tenantId)` 同为单次可见目录查询），返回项过滤 `workloadKind==='standard'` 保持原 `listStandard` 输出语义；名称映射基于**按 `containerKey` 过滤前的可见目录集合**（剔除 container），再对返回项按既有规则过滤 `containerKey`（依赖镜像或无镜像通用项）；⑤ `toItem` 与新合成项接入派生结果；不新增 DB 查询/cache/事件；不改 `createInstallOperation`、`runInstall`、`assertWorkloadCompatibleWithContainer`、`installedMap` 行为 | 提案 §3.1.2 / §3.3 / §5.2.1；PRD 功能点 1；上游审核待确认 #2；代码事实 F1~F3；裁决 D1/D2/D3 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.ts` | **零改动** | `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 直接返回 `CloudHostWorkloadService` 新字段；无需 resolver 加字段映射 | 代码事实 F3；提案 §2.3 |
| `servers/agent-api/src/services/cloud-host/lifecycle.ts`、`shared.ts`、`presenter.ts`、`cloud-host/presenter.ts` | **零改动** | `CloudHostHarnessOption.containerKey`（Issue #970 已实现）、`CloudHost.containerKey/containerDisplayName` 快照与历史回退 `Ubuntu` 已存在；不改创建/能力目录逻辑 | 代码事实 F4/F5；提案 §1.3 |
| `servers/agent-api/src/services/cloud-host-service.ts`、`cloud-host-tools.ts` | **零改动（回归确认）** | `cloudHost-service` 门面透传既有服务；MCP `workload_list` 复用 `service.list()`，返回 JSON 自动包含新增字段，需在测试中确认无破坏 | 上游审核待确认 #2；代码事实 F6；提案 §3.2 |
| `servers/agent-api/src/services/cloud-workload-catalog.ts` | **零改动** | 复用既有 `listAll/listAllUnfiltered/findByIds` 与 `resolveWorkloadContainerKeyMap`，不新增第二套目录查询/映射方法 | 代码事实 F2；裁决 D2 |

#### 3.2.2 agent-api 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | 修改 | ① `COMPARED_DEFINITIONS` 增加 `CloudHostWorkloadDependency`，确保契约/运行时 schema 逐字段一致；② 追加显式守卫：`CloudHostWorkloadItem` 两处均声明非空列表 `dependsOnWorkloads: [CloudHostWorkloadDependency!]!`、`CloudHostWorkloadDependency` 含四个非空字段、`dependsOnWorkloadIds` 定义保留；不改变既有 `presetKey`/`containerKey` 守卫 | 提案 §3.1.2；TDD S1 |
| `servers/agent-api/src/services/cloud-host-workload-service.test.ts` | 修改（更新既有 + 追加） | ① 既有 `T-CHW1`/`T-CHW2`/`T-AG-NPF-WL1` 期望补 `dependsOnWorkloads`；`T-CHW2` 与 `T-AG-NPF-WL1` 的 `listStandard` mock 改为 `listAll` mock（含 standard/harness 可见项，输出仍仅 STANDARD）；② 新增派生用例：可见 STANDARD/HARNESS 依赖按 `dependsOnWorkloadIds` 顺序输出、`displayName` 使用展示名且空值回落 `name`、`CONTAINER` 依赖剔除；隐藏/已删除/缺失依赖被省略且不泄露名称/ID；`list` 使用 `visible ∪ installedOnly`（隐藏但已安装项入映射）；`listCatalog` 使用按 `containerKey` 过滤前的可见集合（跨镜像过滤/通用项场景仍能解析可见依赖）；合成已删除已安装项 `dependsOnWorkloads: []`；`dependsOnWorkloadIds` 原样保留；③ 断言 `list`/`listCatalog` 不新增目录查询次数（现有 mock 调用次数不增加） | 提案 §3.1.2 / §5.2.1；PRD 功能点 1；上游审核待确认 #2；裁决 D2/D3 |
| `servers/agent-api/src/services/cloud-host-tools.test.ts` | 修改（追加/核对） | MCP `workload_list` 返回 `service.list()` JSON，新增 `dependsOnWorkloads` 字段随结果透传且既有 `workloadKind`/`installed`/name 断言不变；不新增工具定义/协议字段 | 上游审核待确认 #2；代码事实 F6 |

### 3.3 frontend

#### 3.3.1 agent-web 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/types.ts` | 修改 | ① `CloudWorkloadKind` 如需与契约对齐可扩展为 `'STANDARD' \| 'HARNESS' \| 'CONTAINER'`（仅类型层；渲染已按既有分组过滤）；② 新增 `CloudHostWorkloadDependencyData { workloadId: string; name: string; displayName: string; workloadKind: CloudWorkloadKind }`；③ `CloudHostWorkloadItemData` 增加 `dependsOnWorkloads?: CloudHostWorkloadDependencyData[]`（**可选**，兼容未带该字段的既有测试夹具/旧服务端响应；业务渲染严格 `?? []`）；④ `CloudHostData` 增加可选 `containerKey?: string`、`containerDisplayName?: string`（兼容存量测试夹具；服务端真实响应必带，展示仅使用 `containerDisplayName` 兜底 `Ubuntu`，不反查 `containerOptions`） | 提案 §3.1 / §3.2；上游审核待确认 #4；代码事实 F7/F8；裁决 D3/D5 |
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `CLOUD_HOST_WORKLOADS` 与 `CLOUD_HOST_WORKLOAD_CATALOG` 的 item 选择集在 `dependsOnWorkloadIds` 后新增 `dependsOnWorkloads { workloadId name displayName workloadKind }`（保留 `dependsOnWorkloadIds` 兼容）；`CLOUD_HOST_CAPABILITIES` 与 `CLOUD_HOST_FIELDS` 已含 `containerKey`/`containerDisplayName`，不改 | 提案 §3.1；`frontend-rules.md` L1 |
| `apps/agent-web/src/graphql/mutations.ts` | 修改 | `CREATE_CLOUD_HOST` 选择集补全 `containerKey`、`containerDisplayName`（放在 `status` 后或既有字段顺序，保持 `id/name/controllerId/status/...` 既有字段）；不新增变量/输入 | 提案 §3.1.1 / §5.2.4；PRD 功能点 2；裁决 D6 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物（修改） | 由 `graphql:codegen` 生成更新；`graphql:check` 作为零漂移门禁 | `frontend-rules.md` L1 |
| `apps/agent-web/src/components/cloud-host/CloudHostWorkloadsSection.tsx` | 修改 | 依赖行改为仅消费 `workload.dependsOnWorkloads ?? []`，取 `displayName \|\| name` 以顿号分隔；删除按 `workloadNames`（`dependsOnWorkloadIds`）回退原始 ID 的逻辑；`dependsOnWorkloads` 为空或无字段时不渲染依赖行；分组/安装参数/进度/按钮行为不变 | 提案 §5.2.1；PRD 功能点 1；裁决 D3 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx` | 修改 | ① **依赖行**：`dependencyNames` 改为仅读 `workload.dependsOnWorkloads ?? []`，绝不回退 `dependsOnWorkloadIds`；② **显式切换清理**：删除现有两个「依赖 `useEffect` 差异清理」与 `previousContainerKeyRef`/布尔提示；新增 `handleContainerSelect(nextKey)` 绑定基础镜像 radio `onChange`，仅当 `nextKey !== effectiveContainerKey` 时执行：以已见工作负载元数据缓存 `workloadMetaRef: Map<workloadId,{name,displayName,containerKey}>`（弹窗 open 时清空，随 `catalogData` 持续累积）识别已选工作负载：`containerKey == null \|\| containerKey === '' \|\| containerKey === nextKey` 保留，否则移除并记录 `displayName \|\| name`；以 `harnessOptions`（及已见 Harness 展示名缓存）对照清理已选 Harness：缺失或 `containerKey` 非空且不等于 `nextKey` 则移除并记录 `displayName`；一次性更新 `selectedContainerKey`/`selectedHarnesses`/`selectedWorkloadIds`；`nextKey` 无冲突时清空旧提示；**元数据缺失的已选项不误删**（保留至目录到达，但已见缓存应覆盖用户可选项）；③ **持久名称提示**：以 `removedHarnessNames: string[]` / `removedWorkloadNames: string[]` 状态替代布尔值；有移除时在对应区域渲染 inline 提示（如 `已自动移除与 {nextDisplayName} 不兼容的 Harness 工具：{names.join('、')}` / `已自动移除与 {nextDisplayName} 不兼容的预装工作负载：{names.join('、')}`），`role="status"`、`text-xs`（≥12px）、语义 warning 表面（`border-warning/30 bg-warning/10 text-warning-text`，`break-words`/`min-w-0` 防溢出），保持至下次显式切换或关闭弹窗重置；无移除不渲染；④ **不触发场景**：初次打开、能力 props 更新、后台目录刷新/重载不调用清理、不清空已选兼容项、不显示提示（既有 `effectiveContainerKey` 对异步能力/可见项变化的回落逻辑保留但只更新选中值，不产生提示）；⑤ **表单保留与提交**：清理不重置名称/规格/存储/GitHub 等输入；切回原镜像只恢复列表不恢复勾选；提交使用清理后的 `selectedHarnesses` / `selectedWorkloadIds` 与 `containerKey: effectiveContainerKey`（仅 `containerOptions.length > 0` 时携带）；错误文案映射保持现状（已含 `container image is not available:` 与 `workload is incompatible with selected container:` 中文映射） | 提案 §5.1 流程 B / §5.2.3 / §5.2.4；PRD 功能点 3 / §3.4 / §3.5；上游审核待确认 #1；代码事实 F9/F10；裁决 D4 |
| `apps/agent-web/src/pages/ControllerConfigPage.tsx` | 修改 | `CloudHostPanel` 头部状态徽标旁新增基础镜像名称徽标：`Badge`（`variant="outline"`、`text-xs`、`shrink-0`、`data-testid="cloud-host-container-badge"`），文本 `cloudHost.containerDisplayName?.trim() \|\| 'Ubuntu'`（不查 `containerOptions`、不拼 slug）；布局沿用 `flex min-w-0 flex-wrap items-center gap-2`，长名截断/可断行不撑破；其余面板/按钮行为不变 | 提案 §5.2.4；PRD 功能点 2 / §3.4；裁决 D5 |
| `apps/agent-web/src/components/sidebar/HostsPanel.tsx` | 修改 | 云容器卡片第二行状态文案旁新增基础镜像名称徽标（`Badge`、`outline`、`text-xs`、`shrink-0 max-w-28 truncate`，`title` 为完整展示名、`data-testid="cloud-host-container-badge"`），文本 `cloudHost.containerDisplayName?.trim() \|\| 'Ubuntu'`；该行使用 `flex min-w-0 items-center gap-1.5`，状态文案 `min-w-0 truncate`，保持条目 ≤2 行主体与 `min-w-0`/`truncate`/`shrink-0` 溢出防御；非云容器卡片不渲染徽标；既有状态/失败原因/提示行逻辑不变 | 提案 §5.2.4；PRD 功能点 2 / §3.4；`ui-ux-standards.md` §4.2/§5.3；上游审核待确认 #4；裁决 D5 |
| `apps/agent-web/src/hooks/useCloudHostProvisioning.ts`、`src/pages/SettingsPage.tsx`、`src/components/settings/ControllerListSection.tsx`、`src/components/Sidebar.tsx` | **零改动** | 编排已透传 `containerKey`；设置页创建回调只导航/刷新；`ControllerListSection` 可选增强不在 PRD/提案范围（裁决 D7）；Home Overview 查询片段已选 `containerDisplayName` | 提案 §1.3；代码事实 F8/F11；裁决 D7 |

#### 3.3.2 agent-web 测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/__tests__/home.test.ts` | 修改（追加断言） | 断言 `CLOUD_HOST_WORKLOADS` 与 `CLOUD_HOST_WORKLOAD_CATALOG` 文档均含 `dependsOnWorkloads { workloadId name displayName workloadKind }` 且保留 `dependsOnWorkloadIds`；`CREATE_CLOUD_HOST` 文档含 `containerKey` / `containerDisplayName`；`CLOUD_HOST_FIELDS` 仍含两字段 | 提案 §3.1；裁决 D3/D6 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx` | 修改（更新夹具+追加） | ① `defaultCatalog` 中 `Aspire` 补 `dependsOnWorkloads` 可读项，保留既有 `T-WEB-N1` 依赖文案断言；新增 `T-WEB-DEP1`：仅 `dependsOnWorkloadIds` 含 24 位 ID 时依赖行为空/不出现原始 ID，容器依赖不出现在文案；② `T-WEB-CS1` 过滤断言保留；③ `T-WEB-CS2` 更新提示断言：包含被移除项展示名（`Ubuntu Agent`、`Ubuntu Tools`）与 `role="status"`、`text-xs`/warning 类；切换回 Ubuntu 列表恢复但勾选不恢复；提交不含被移除项；其他表单输入保留；④ 新增 `T-WEB-CS8`：连续切换提示按本次移除项更新、无冲突切换清空提示、关闭重开清空提示、后台 capabilities/catalog 刷新不清理兼容项也不新增提示；⑤ `T-WEB-CS7` 更新为元数据缓存场景：NixOS 目录加载中切换，立即用已见元数据清理 `Ubuntu Tools` 并保留 `Common Tools` 与完整移除名称，目录返回后不重复提示/不误删通用项；⑥ `T-WEB-CS3`/`CS4`/`CS5` 保留异步默认选中、空目录短路、错误文案断言；⑦ 追加 `T-WEB-CS9`：移除的长展示名在提示中完整出现，提示置于 warning 语义样式且字号 ≥`text-xs` | 提案 §5.2.3 / §5.2.4；PRD 功能点 3；上游审核待确认 #1；裁决 D3/D4 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.browser.test.tsx` | 修改（更新+追加） | 更新 `T-WEB-CS6` 断言提示文本含被移除的长名称（已是 `Ubuntu Agent uuu...`）且可见、字号 ≥12px、暗色主题 320px 无横向溢出（`expectNoHorizontalOverflow` dialog/documentElement），切回 Ubuntu 无溢出；保留既有 T-NCH-B1/B2/B3、T-UIR-B1 | `frontend-testing-architecture.md` §4；`ui-ux-standards.md`；PRD §3.5；裁决 D4 |
| `apps/agent-web/src/components/cloud-host/__tests__/CloudHostWorkloadsSection.test.tsx` | 修改（更新+追加） | `T-WEB-W1/W2` 夹具的 Aspire 反补 `dependsOnWorkloads`（Docker/.NET）并保持 `依赖：Docker、.NET` 断言；新增 `T-WEB-W3`：仅有 `dependsOnWorkloadIds`（含原始 ID）时依赖行不渲染/不泄露 ID，`dependsOnWorkloads` 为空不出现空「依赖：」；保留分组/安装/参数/Harness/隐藏错误断言 | 提案 §5.2.1；PRD 功能点 1；裁决 D3 |
| `apps/agent-web/src/components/cloud-host/__tests__/CloudHostWorkloadsSection.browser.test.tsx` | 修改（追加） | 现有长名称 Harness 用例夹具补 `dependsOnWorkloads: []`；新增/扩展断言 `dependsOnWorkloads` 长依赖名依赖行在窄视口 `text-xs`、无横向溢出；保留 T-WL-SECTION-B1 | `frontend-rules.md` 布局与溢出；PRD §4.2 |
| `apps/agent-web/src/pages/__tests__/ControllerConfigPage.test.tsx` | 修改（更新 helper+追加） | `makeCloudHost` 默认补 `containerKey: 'ubuntu-container'`、`containerDisplayName: 'Ubuntu'`；新增用例：云容器详情面板展示 `cloud-host-container-badge`（Ubuntu/NixOS 正确）、缺失 `containerDisplayName` 时展示 `Ubuntu`、普通主机不展示徽标；保留既有面板/升级/停止/删除用例 | 提案 §5.2.4；PRD 功能点 2；裁决 D5 |
| `apps/agent-web/src/components/sidebar/__tests__/HostsPanel.test.tsx` | 修改（追加） | 新增云容器控制器夹具（`type:'cloud'` + `cloudHost.containerKey/containerDisplayName`）：卡片渲染徽标（Ubuntu/NixOS/缺失字段回退 Ubuntu），本地控制器不渲染徽标；断言徽标/状态文本使用 `min-w-0`/`truncate`/`shrink-0` 约束类；保留 Issues & PRs/工作目录用例 | 提案 §5.2.4；PRD 功能点 2；`ui-ux-standards.md` §4.2；裁决 D5 |
| `apps/agent-web/src/components/sidebar/__tests__/HostsPanel.browser.test.tsx` | **新增** | 320px 窄视口与暗色主题渲染带超长云容器名/长基础镜像展示名的云容器卡片，断言徽标可见、字号 ≥12px、`expectNoHorizontalOverflow`（页面与侧栏容器），验证 `min-w-0`/`truncate`/`shrink-0` 防溢出 | `frontend-testing-architecture.md` §4；`ui-ux-standards.md` §5.3；PRD §4.2；裁决 D5 |

#### 3.3.3 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/**` | **零改动** | 无管理端契约/页面变更；基础镜像命名与可见性仍走既有管理页 | 提案 §1.3；裁决 D9 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无服务/端口/镜像/Secret/K8s/Aspire 参数变更；按既有流程发布 `agent-api` 与 `agent-web` 产物 | 提案 §1.3 / §6.2 |
| 数据库/缓存/迁移 | **零改动** | 不新增/修改集合、字段、索引、迁移、回填或 Redis key；只读 `cloudworkloads`，复用 `cloudhosts` 快照与读取回退；`cloudcontainers` 写方不变 | 提案 §4.1 / §4.2；PRD 功能点 4；裁决 D9 |
| 可观测性 | **零改动** | 不新增日志/指标/告警/span；读模型派生为纯内存计算，无额外日志字段；沿用既有 GraphQL 错误与 `cloudhost.create` span；禁止 `console.*` | 提案 §7.3；`common-rules.md` 日志规范 |
| 环境变量/依赖 | **零改动** | 不新增或修改任何 env/Secret；不新增 npm 依赖；前端无新增 `VITE_*` | 提案 §6.2；§7.4 |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：前端纯逻辑/弹窗/卡片交互归 `unit`，真实布局/溢出归 `browser`，后端读模型分支/多租户/DB 断言归 L3 `tests/api`；本需求不新增全栈 E2E。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/cloud-host-workload-dependency-support.ts` | **新增** | 复用既有 `cloud-host-container-selection-support.ts` 的 `createFrontUser`/`createFundedFrontUser`/`adminGql`/`ensureAdminLogin`/`createFundedFrontUser`/`getDb`/`stopAndDeleteHost`/`seedHistoricCloudHost` 等 helper；新增查询常量（`CLOUD_HOST_WORKLOADS_QUERY` 含 `dependsOnWorkloads { workloadId name displayName workloadKind }`、`CLOUD_HOST_WORKLOAD_CATALOG_QUERY`、创建/宿主/控制器查询含 `containerKey/containerDisplayName`）；新增 `createStandardWorkload`/`createHarnessWorkload`/`createContainerWorkload` 夹具与 `afterAll` 逆序清理；内置 `ubuntu-container`/`nixos-container` 可见性归一/恢复（复用已有函数，`finally` 恢复） | 独立 API spec §3；`tests/api/AGENTS.md`；对齐既有 support 口径 |
| `tests/api/src/agent-api/cloud-host-workload-dependency.test.ts` | **新增** | 实现独立 API spec 的 `API-CHD-1~API-CHD-7`：创建期目录可读依赖顺序/displayName/kind/剔除容器/保留原始 ID；隐藏/租户专属/已删除依赖在 `dependsOnWorkloads` 省略且不泄露名称/ID（兼容字段 `dependsOnWorkloadIds` 原样）；运行期 `cloudHostWorkloads` 可读依赖；未登录与跨租户隔离；`createCloudHost`/`myCloudHosts`/`controllers.cloudHost` 的 `containerKey/containerDisplayName` 快照与历史回退 Ubuntu；管理员改名不影响已创建云容器快照名；按 `HARNESS_ENABLED && MONGODB_URI` 门控，环境齐全时核心断言零跳过 | 独立 API spec；PRD 功能点 1/2；提案 §3.1/§3.3/§8 |
| 既有 `tests/api/src/agent-api/{cloud-host,cloud-host-workload,harness-workload-visibility,cloud-host-spec,cloud-host-billing-quote,cloud-host-callback,cloud-host-container-selection,cloud-storage*}.test.ts` | **零改动（回归执行）** | 既有查询未选新字段不受 schema 增字段影响；全量串行回归作为 A8 证据 | 提案 §8；PRD 功能点 4 |
| `tests/e2e/**` | **零改动** | UI 由 L2 unit/browser、后端由 L3 API 覆盖；不新增 E2E/不扩大 `@smoke` | `frontend-testing-architecture.md` §6 |
| 全子项目回归 | 执行 | `agent-api` 全量单测/build；`agent-web` lint/graphql:check/build/test:unit/test:browser；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动 build 回归；`tests/api` 串行全量 | `common-rules.md`；`tests/api/AGENTS.md` |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 契约与 schema 双写 | 契约新增依赖类型/字段后 `schemas/cloud-host.test.ts` 因运行时 schema 缺类型/字段 RED；追加非空列表与字段守卫 | `schemas/cloud-host.ts` 镜像定义 | 核对 `dependsOnWorkloadIds` 定义保留、旧客户端查询不选新字段仍可执行 |
| S2 后端依赖读模型 | `cloud-host-workload-service.test.ts` 先写顺序/displayName/container 剔除/隐藏删除依赖省略/installedOnly/listCatalog 过滤前映射/零新增查询断言 RED；更新既有精确期望 | 服务新增依赖派生 helper 并接入 `list`/`listCatalog`/合成项 | 不新增 DB 查询；隐藏依赖名称/ID 不出现在新字段；`dependsOnWorkloadIds` 原样；MCP 回归 |
| S3 前端数据层与依赖渲染 | `home.test.ts` 字段选择断言、`CloudHostWorkloadsSection.test.tsx` 依赖只读新字段用例、`NewCloudHostDialog.test.tsx` 无新字段不显示 ID 用例先 RED；先改手写类型/查询，再 codegen | `types.ts`/`queries.ts`/`mutations.ts` 更新并生成；两组件依赖行切 `dependsOnWorkloads` | 保持可选字段兼容旧夹具；旧 `dependsOnWorkloadIds` 仅供契约兼容 |
| S4 新建云容器显式切换清理与名称提示 | `NewCloudHostDialog.test.tsx` 先写名称提示/无冲突清空/后台刷新不清理/快速切换元数据缓存用例 RED；更新既有 CS 文本断言 | 事件驱动 `handleContainerSelect` + 元数据缓存 + 数组提示状态 | 不误删元数据缺失通用项；不重置其他表单；切回不恢复；提示 ≥`text-xs` warning 语义 |
| S5 基础镜像徽标与浏览器布局 | `ControllerConfigPage.test.tsx`/`HostsPanel.test.tsx` 徽标/回退用例、`HostsPanel.browser.test.tsx`/`NewCloudHostDialog.browser.test.tsx` 窄视口溢出用例先 RED | 详情头部与侧栏第二行徽标；提示样式与断行 | 保持条目 ≤2 行主体、`min-w-0`/`truncate`/`shrink-0`；不反查 `containerOptions` |
| S6 API 集成闭环 | 新增 `cloud-host-workload-dependency.test.ts` 按独立 spec 写断言（实现未齐时 RED）；受控夹具先建后清 | S1~S5 完成后经真实 GraphQL/DB 路径转 GREEN | 夹具 `finally`/`afterAll` 恢复；不污染内置镜像/临时工作负载；既有 API 回归 |

### 4.2 DDD 落点与领域模型同步

- **读模型与单一事实源**：`CloudHostWorkloadDependency` / `CloudHostWorkloadItem.dependsOnWorkloads` 是 `CloudWorkload` 目录的请求级派生读模型，不落库、不缓存；名称与类型来自可见目录集合，容器节点剔除与可见性过滤在 `agent-api` 读模型层单点完成，前台不再拼装名称或过滤隐藏依赖。
- **边界与安全**：`CloudHostWorkloadService` 负责读模型派生与租户可见性叠加；`CloudWorkloadCatalog` 只读集合仍是目录事实源；`CloudHostInstruction`/`createCloudHost` 的镜像可见性与工作负载兼容校验仍是唯一安全边界，前台切换清理与提示仅体验优化。
- **前端领域语义**：依赖展示以服务端派生为准，`dependsOnWorkloadIds` 仅为兼容字段；基础镜像展示使用创建时快照 `CloudHost.containerDisplayName`（历史回退 `Ubuntu`），不反查最新镜像目录；切换清理基于当前可见 Harness/工作负载项的 `containerKey`（`null` 为通用项）且用户显式切换驱动。
- **领域模型同步核对**：上游提案已更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（方案说明、对外契约表、核心不变量）与 `01-聚合与实体.md`（`CloudHost` 展示口径、`CloudHostWorkloadItem` 派生读模型）；本实现不新增/修改领域概念、聚合字段、集合/索引、状态机、权限或事件。实现期若发现代码事实与领域模型不一致，按 `common-rules.md` 以代码为准回写并随同分支提交。

## 5. 测试矩阵

| 编号 | 层/文件 | 场景 | 关键断言 | 归属 |
|---|---|---|---|---|
| T-AG-SC1/SC2 | unit `graphql/schemas/cloud-host.test.ts` | 契约与运行时 schema 双写 | `CloudHostWorkloadDependency` 与 `CloudHostWorkloadItem` 逐字段一致；`dependsOnWorkloads: [CloudHostWorkloadDependency!]!`；`dependsOnWorkloadIds` 保留；既有 `containerKey/presetKey` 守卫不变 | agent-api |
| T-AG-DEP1 | unit `services/cloud-host-workload-service.test.ts` | 依赖可读名称派生与顺序 | 按 `dependsOnWorkloadIds` 顺序输出可见 STANDARD/HARNESS；`displayName` 空值回落 `name`；CONTAINER 剔除；隐藏/删除/缺失省略且不泄露名称/ID；`dependsOnWorkloadIds` 原样 | agent-api |
| T-AG-DEP2 | unit `services/cloud-host-workload-service.test.ts` | 运行期 `list` 与创建期 `listCatalog` 映射口径 | `list` 使用 `visible ∪ installedOnly`（隐藏已安装项入映射）；`listCatalog` 使用按 containerKey 过滤前可见集合且输出仍仅 standard；合成已删除项 `dependsOnWorkloads: []`；不新增目录查询次数 | agent-api |
| T-AG-DEP3 | unit `services/cloud-host-tools.test.ts` | MCP `workload_list` 兼容 | `service.list()` 结果新增 `dependsOnWorkloads` 字段随 JSON 输出，既有工具定义/字段断言不变 | agent-api |
| T-WEB-DEP1 | unit `components/cloud-host/__tests__/CloudHostWorkloadsSection.test.tsx` | 运行期依赖只读新字段 | 依赖行仅渲染 `dependsOnWorkloads` 名称以顿号分隔；仅有旧 `dependsOnWorkloadIds` 时无依赖行/无原始 ID；空数组无「依赖：」；分组/安装不变 | agent-web |
| T-WEB-DEP2 | unit `NewCloudHostDialog.test.tsx` + `home.test.ts` | 创建期依赖只读新字段与操作字段 | 依赖行只用 `dependsOnWorkloads`；不出现 24 位 ID；查询选择含 `dependsOnWorkloads { workloadId name displayName workloadKind }`；`CREATE_CLOUD_HOST` 含 `containerKey/containerDisplayName` | agent-web |
| T-WEB-CS1 | unit `NewCloudHostDialog.test.tsx` | Harness/工作负载按基础镜像过滤 | Ubuntu 隐藏 NixOS 绑定 Harness/工作负载；通用项恒展示；catalog 变量/提交 `containerKey` 一致 | agent-web |
| T-WEB-CS2 | unit `NewCloudHostDialog.test.tsx` | 显式切换清理、名称提示、表单保留 | 切换自动取消不兼容 Harness/工作负载；提示含具体展示名（长名完整）、`role="status"`、`text-xs`/warning 样式；提交不含被移除项；切回不恢复勾选；名称/规格/存储/GitHub 输入保留 | agent-web |
| T-WEB-CS3 | unit `NewCloudHostDialog.test.tsx` | 异步能力/可见项变化 | 初始空或仅单可见镜像自动选中；已选镜像被隐藏后回落可见默认项；后台刷新不清理兼容项、不新增提示 | agent-web |
| T-WEB-CS4 | unit `NewCloudHostDialog.test.tsx` | `containerOptions` 为空短路 | Harness/工作负载全量展示；提交不携带 `containerKey`；旧夹具零回归 | agent-web |
| T-WEB-CS5 | unit `NewCloudHostDialog.test.tsx` | 错误文案映射 | `container image is not available:` 与 `workload is incompatible with selected container:` 映射既有中文文案（覆盖 Harness） | agent-web |
| T-WEB-CS7 | unit `NewCloudHostDialog.test.tsx` | 快速切换/目录加载窗口 | 已见目录元数据缓存保证加载中识别普通项（`containerKey=null`）保留、不兼容项移除并输出完整名称；目录返回后不重复清理/不误清 | agent-web |
| T-WEB-CS8 | unit `NewCloudHostDialog.test.tsx` | 提示生命周期 | 连续切换提示更新为本次移除项；无冲突切换清空旧提示；关闭重开清空；切回原镜像不恢复勾选 | agent-web |
| T-WEB-CS9 | unit `NewCloudHostDialog.test.tsx` | 提示样式/无障碍 | 提示容器 `role="status"`、字号最低 `text-xs`、warning 语义 token、长名称 `break-words`/`min-w-0` | agent-web |
| T-WEB-CS6 | browser `NewCloudHostDialog.browser.test.tsx` | 窄视口/暗色布局 | 基础镜像单选 + 过滤列表 + 含长移除名 inline 提示可见、字号 ≥12px、无横向溢出（`scrollWidth - clientWidth <= 1`）、切回原镜像无帧溢出 | agent-web |
| T-WEB-BADGE1 | unit `ControllerConfigPage.test.tsx` | 详情区基础镜像徽标 | 云容器面板展示 `containerDisplayName`（Ubuntu/NixOS）；缺失回退 Ubuntu；普通主机不展示；既有面板行为不变 | agent-web |
| T-WEB-BADGE2 | unit `HostsPanel.test.tsx` | 侧边栏云容器卡片徽标 | 云容器卡片展示徽标（Ubuntu/NixOS/缺失回退 Ubuntu）且带溢出防御类；本地控制器不展示；既有列表结构不变 | agent-web |
| T-WEB-BADGE3 | browser `HostsPanel.browser.test.tsx` | 侧栏窄视口溢出 | 320px/暗色长名称+长展示名徽标字号 ≥12px、无横向溢出 | agent-web |
| T-WEB-DEP3 | browser `CloudHostWorkloadsSection.browser.test.tsx` | 依赖行窄视口 | 长依赖可读名显示且无横向溢出；保留既有隐藏 Harness 用例 | agent-web |
| API-CHD-1~7 | L3 `tests/api/src/agent-api/cloud-host-workload-dependency.test.ts` | 后端 API 集成（详见独立 API spec） | 创建期/运行期依赖派生、可见性/删除/容器过滤、未登录与跨租户隔离、创建响应与历史快照字段、管理员改名快照保持 | tests/api |
| REG-1 | 全仓既有单测/build/graphql:check | 回归 | `agent-api` 全量；`agent-web` unit/browser/build/lint/graphql:check；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动回归；`tests/api` 既有云容器/工作负载/可见性/历史/存储/回调全量 | 全仓 |

## 6. 数据模型与迁移执行顺序

**结论：无新增/修改集合、字段、索引、迁移、回填或缓存。**

| 集合 | 本次读写语义（既有字段） | 变更 |
|---|---|---|
| `cloudworkloads`（admin-api 写，agent-api 只读） | 读取可见 `standard`/`harness` 目录（`listAll(tenantId)` / `listAllUnfiltered` / `findByIds`）；按 `dependsOnWorkloadIds` 顺序解析依赖名称与 `workloadKind`；`container` 记录仅用于 `containerKey` 解析与过滤，不作为依赖展示 | 无 schema/索引/迁移变更；不改 Migration 028 写入的 `dependsOnWorkloadIds` |
| `cloudhosts`（agent-api 写） | 创建时快照字段 `containerWorkloadId/containerKey/containerDisplayName/containerImage` 保持现状；历史空值读侧继续回退 `ubuntu-container`/`Ubuntu`；本次只在读取/创建响应中消费两字段 | 无字段/索引变更 |
| `cloudcontainers`（cloud-controller 写，agent-api 只读） | 本次不改写/不新增读取字段；运行期 `cloudHostWorkloads` 沿用既有 `installedWorkloads` 读取与本机已安装补全逻辑 | 无变更 |
| Redis / 缓存 | 无新增 key/TTL/失效逻辑；`dependsOnWorkloads` 请求级内存派生，不跨请求缓存 | 无变更 |

**迁移/执行顺序**：

| 顺序 | 动作 | 说明 |
|---|---|---|
| 0 | 发布前只读核对 | 确认 `cloudworkloads` 已由既有迁移 028 播种 `ubuntu-container`/`nixos-container` 且可见性符合预期（历史云容器展示 `Ubuntu` 不依赖新数据）；确认不存在依赖新字段的其它服务 |
| 1 | 发布 `agent-api` | 无迁移/无 `syncIndexes`/无回填；新 schema 暴露 `CloudHostWorkloadDependency` 与 `dependsOnWorkloads`，旧前端未选该字段可正常访问；新 `agent-web` 查询依赖此字段必须先于此步完成 |
| 2 | 发布 `agent-web` | 新查询选 `dependsOnWorkloads` 与 `CREATE_CLOUD_HOST.containerKey/containerDisplayName`；旧 `agent-api` 不返回新字段会导致 GraphQL 查询失败，故必须后发 |
| 3 | 运行时数据语义 | 无数据写入变化；新建云容器沿用既有快照；历史行原样可读；失败无残留 |
| 4 | 回滚数据口径 | 无数据迁移/回滚步骤；先回滚 `agent-web` 再回滚 `agent-api`（避免新前端查询字段命中旧后端）；已创建的 `cloudhosts`/`cloudcontainers` 双向兼容 |

## 7. 上线单

### 7.1 发布步骤

1. **发布前门禁**：确认分支包含 `contracts/cloud-host.graphql`、`servers/agent-api/src/graphql/schemas/cloud-host.ts`、`agent-api` 服务派生与单测、`agent-web` 手写类型/查询/变更/生成物/组件/测试、领域模型同步提交（上游 `701d93a1`）、本实现方案与独立 API spec；执行：
   - `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`
   - `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser`
   - `pnpm --dir servers/admin-api run build`、`pnpm --dir servers/controller-api run build`、`pnpm --dir servers/cloud-controller run build`、`pnpm --dir packages/agent-controller run build` 既有零改动回归
   - `aspire start && aspire wait admin-api agent-api && aspire wait controller-api` 后按 `aspire describe` 与 `tests/api/AGENTS.md` 注入环境变量串行执行 `pnpm --dir tests/api test`（重点 `cloud-host-workload-dependency.test.ts` 与既有云容器/工作负载/可见性回归；禁止与 `tests/e2e` 并行）
2. **数据库/环境准备**：无迁移、无新 env/Secret/缓存；发布前只读确认内置基础镜像与依赖图数据完整（迁移 028 已执行）。
3. **发布顺序（关键）**：**先替换 `agent-api` 全部副本**（确认 GraphQL schema 暴露 `CloudHostWorkloadDependency` / `CloudHostWorkloadItem.dependsOnWorkloads`，可用内省或冒烟查询验证），**再发布 `agent-web`**。原因：新 `agent-web` 的 `CLOUD_HOST_WORKLOADS` / `CLOUD_HOST_WORKLOAD_CATALOG` 查询会请求新字段，若命中旧 `agent-api` 会因未知字段导致查询失败；反向旧前端不请求新字段，可兼容新后端。具备原子切换能力时优先同批蓝绿缩短窗口。
4. **发布后冒烟**：
   - 打开设置-工作负载（云容器详情）与新建云容器弹窗：工作负载卡片依赖只显示可读名称（如 `依赖：Docker、.NET`），不出现 24 位原始 ID，基础镜像节点不列为依赖；多依赖顺序与名称正确；
   - 打开云容器详情区与侧边栏主机列表：Ubuntu/NixOS 云容器显示对应基础镜像名称徽标；历史无快照云容器显示 `Ubuntu`；
   - 新建云容器：先选 Ubuntu 并勾选 Ubuntu 绑定 Harness/工作负载与通用项，再切换 NixOS：不兼容项自动取消勾选，弹窗内出现含被移除项展示名称的持久提示；再次切到无冲突镜像提示清空/更新；切回 Ubuntu 不自动恢复勾选；提交成功且创建返回/详情/侧边栏立即展示 NixOS；
   - 后台刷新/能力重新加载不误清已选兼容项、不出现提示；自定义 Harness 仅绑定单镜像时过滤正确；服务端直接提交不兼容组合仍按既有文案拒绝；
   - 管理员修改某自定义基础镜像展示名后，既有云容器仍显示创建时快照名。

### 7.2 回滚方案

- **应用回滚**：无数据库迁移/字段/缓存变更，按**先 `agent-web` 后 `agent-api`** 回滚至上一版本静态产物/镜像，避免新前端查询 `dependsOnWorkloads` 命中无该字段的旧 `agent-api` 导致目录查询失败。
- **回滚兼容边界（需知悉）**：
  - 回滚 `agent-api` 后旧前端仍按 `dependsOnWorkloadIds` 渲染并在缺少名称映射时显示原始 ID（P0 问题回归），且新前端若未同步回滚会查询失败；因此必须成对按逆序回滚并知会用户。
  - 回滚 `agent-web` 后旧前端不展示基础镜像徽标/新清理提示，依赖行退回旧逻辑；服务端只读派生字段对旧客户端无破坏，已创建云容器数据双向可读。
  - 无数据修复：本次不写入新字段，无回滚脚本；`cloudhosts`/`cloudcontainers` 既有字段保持原样。

### 7.3 监控告警

- 沿用既有可观测契约与日志/告警规则（不新增指标/告警规则/日志字段）：
  - GraphQL 错误率：重点观察 `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 查询错误与 `dependsOnWorkloads` 非空解析异常（若新前端误连旧后端会出现未知字段错误，用于发现发布顺序问题）；
  - `createCloudHost` 既有错误（`container image is not available:` / `workload is incompatible with selected container:` / `harness is not available:`）保持不变；若突然升高排查前端切换过滤/可见性配置或发布顺序；
  - OTel span `cloudhost.create` 延迟/失败率及工作负载目录查询耗时：确认新增内存派生未引入延迟或 N+1 查询；
  - 日志事件/可见性拒绝日志：确认无新增 `console.*`、无敏感信息输出（不输出依赖名称到拒绝日志等）；
  - `cloudHostWorkloadCatalog` 返回空/全量异常时排查租户上下文与目录读取；
  - 发布后观察至少一个前台创建/目录加载周期及一次镜像/依赖修改窗口；阈值沿用既有云容器与 GraphQL 错误告警规则。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `HARNESS_ENABLED` | **不变（既有）** | 云容器功能总开关；关闭时 `cloudHostCapabilities` 返回空列表（`containerOptions`/`harnessOptions`），本次不改 |
| `DEFAULT_UBUNTU_WORKER_IMAGE` / `DEFAULT_NIXOS_WORKER_IMAGE` | **不变（既有）** | 仅 admin-api 迁移 028 播种默认 `containerImage` 使用；运行时读取 `cloudworkloads.containerImage`，本次不改 |
| `CLOUD_CONTROLLER_URL` / `INTERNAL_API_TOKEN` / `CLOUD_HOST_MODEL_BASE_URL` / `CONTROLLER_API_INTERNAL_ENDPOINT` | **不变（既有）** | 既有创建编排/内部请求配置，本次不改 |
| `MONGODB_URI` / `REDIS_URL` | **不变（既有）** | 无 schema/索引/Redis key 变更；目录读取实时生效 |
| 测试专用 env（`API_URL` / `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `MONGODB_URI` / `HARNESS_ENABLED=true` 等） | **不变（既有测试约定）** | `tests/api` 按 `tests/api/AGENTS.md` 注入，非生产新增配置 |
| 新增/修改/删除环境变量或 Secret | **无** | `deploy/**`、`aspire/**`、镜像 manifest 零 diff；前端无新增 `VITE_*` |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（基于当前 `feature/20270102-cloud-host-image-display-and-dependency` 分支 `701d93a1`）

| # | 事实 | 代码位置 | 对计划的影响 |
|---|---|---|---|
| F1 | 契约已有 `CloudWorkloadKind`（含 STANDARD/HARNESS/CONTAINER）、`CloudHostWorkloadItem.dependsOnWorkloadIds: [ID!]!`、`containerKey`、`presetKey`，但没有 `CloudHostWorkloadDependency` 类型与 `dependsOnWorkloads` 字段；运行时 schema 同形 | `contracts/cloud-host.graphql:74-78,230-250`；`servers/agent-api/src/graphql/schemas/cloud-host.ts:161-178` | 先改契约与 schema 并补 `COMPARED_DEFINITIONS` 双写守卫；字段顺序需一致 |
| F2 | `CloudHostWorkloadService.list` 已并行取 `catalog.listAll(tenantId)` 与 `listAllUnfiltered()` 并用 `findByIds` 补 installedOnly；`resolveWorkloadContainerKeyMap` 已提供容器 key 解析；但 `listCatalog` 当前用 `catalog.listStandard(tenantId)` | `servers/agent-api/src/services/cloud-host-workload-service.ts:187-303`；`cloud-workload-catalog.ts:93-178` | 复用现有查询结果构建名称映射；`listCatalog` 可改用 `listAll` 做可见全集（仍单次查询），返回项过滤 standard 保持输出一致；不新增查询 |
| F3 | `CloudHostWorkloadService` 返回项当前无 `dependsOnWorkloads`；合成已删除已安装项字段固定；resolver 直接返回服务对象；MCP `workload_list` 复用 `service.list()` 并 JSON.stringify | `cloud-host-workload-service.ts:31-45,215-258,289-300`；`graphql/resolvers/cloud-host.ts:162-186`；`cloud-host-tools.ts:140-143` | 只改服务读模型与类型；resolver 零改动；MCP 测试核对新增字段透传无破坏 |
| F4 | Issue #970 已实现 `CloudHostHarnessOption.containerKey` 派生与 `getCapabilities` 并行读取全量目录；`shared.ts` 已有 `cloudHostHarnessOption.containerKey` | `servers/agent-api/src/services/cloud-host/lifecycle.ts:88-131`；`shared.ts:100-106` | 本次不改能力目录/契约该字段，仅前端复用；禁止重复实现 |
| F5 | 创建快照/历史回退已实现：`presenter.mapCloudHost` 对 `containerKey/containerDisplayName` 空值回退 `ubuntu-container`/`Ubuntu`；`CREATE_CLOUD_HOST` 契约字段已存在于 `CloudHost` | `servers/agent-api/src/services/cloud-host/presenter.ts:55-62`；`contracts/cloud-host.graphql:195-198` | 后端零改动；前端徽标直接消费 `containerDisplayName`；手写 `CloudHostData` 缺两字段需补 |
| F6 | `cloudHostWorkloads` / `cloudHostWorkloadCatalog` 返回 `CloudHostWorkloadItem`；`cloudHostWorkloads` 的可见兼容过滤使用 `containerKeyMap` + `installed`；`listCatalog` 已按 `containerKey` 过滤；`cloudHostCapabilities` 与目录均走租户可见性 | `cloud-host-workload-service.ts:187-303`；`workload-visibility.ts`；`cloud-host/lifecycle.ts:88-131` | 依赖名称映射必须在过滤后的可见集合上构建；不能引入第二套容器/依赖解析 |
| F7 | 前端手写 `CloudHostWorkloadItemData` 无 `dependsOnWorkloads`，`CloudHostData` 无 `containerKey/containerDisplayName`；`queries.ts` 两个工作负载查询只选 `dependsOnWorkloadIds`；`mutations.ts` 的 `CREATE_CLOUD_HOST` 未选 `containerKey/containerDisplayName`（而 `CLOUD_HOST_FIELDS` 已选） | `apps/agent-web/src/graphql/types.ts:120-131,298-336,403-423`；`queries.ts:495-541,691-730`；`mutations.ts:810-827` | 先改手写类型与查询/变更并 codegen；`CloudHostWorkloadItemData.dependsOnWorkloads` 可选以兼容旧夹具；`CREATE_CLOUD_HOST` 补两字段 |
| F8 | 前端 `NewCloudHostDialog` 现有 `effectiveContainerKey`、Harness 过滤、`containerOptions` 为空短路、异步默认选中回落、错误文案映射已具备；但清理提示由两个 `useEffect` 监听 `selectedHarnesses/selectedWorkloadIds` 与目录/capabilities 变化驱动，提示仅布尔值无被移除名称，`previousContainerKeyRef` 仅用于防首次提示；依赖行使用 `dependsOnWorkloadIds` 回退原始 ID | `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx:149-176,223-245,268-319,327-365,420-422,510-530` | 改为显式 radio 事件驱动，删除通用清理 `useEffect`/`previousContainerKeyRef`/布尔提示；引入已见目录元数据缓存与名称数组提示；依赖行切新字段；保留既有过滤/短路/默认选中/错误文案 |
| F9 | `CloudHostWorkloadsSection` 依赖行用 `dependsOnWorkloadIds` + 列表 `workloadNames` 回退 ID；`workloadNames` 仅为此存在 | `apps/agent-web/src/components/cloud-host/CloudHostWorkloadsSection.tsx:199-217,301-306` | 切 `dependsOnWorkloads` 后可移除 `workloadNames`；无新字段时隐藏依赖行 |
| F10 | 云容器详情 `CloudHostPanel` 头部有生态状态徽标、活动会话、Harness、规格、agent-gear、存储，无基础镜像徽标；`HostsPanel` 云容器卡片有名称/状态/失败原因/提示，无基础镜像徽标；`ui-ux-standards.md` 要求侧栏条目主体 ≤2 行、最小 `text-xs`、溢出防御 | `apps/agent-web/src/pages/ControllerConfigPage.tsx:67-310`；`apps/agent-web/src/components/sidebar/HostsPanel.tsx:125-205`；`docs/engineering/ui-ux-standards.md` §4.2/§5.3 | 详情头部与侧栏第二行新增 `containerDisplayName` 徽标；保持文案截断与 `shrink-0`/`min-w-0`/`truncate` |
| F11 | 前端 `home.test.ts` 已断言 `CLOUD_HOST_CAPABILITIES` 的 `harnessOptions.containerKey`；`generated/**` 生成物可经 `graphql:codegen` 更新；`CloudHostFields` 已选 `containerKey/containerDisplayName` 并被 GET_CONTROLLERS/HOME_OVERVIEW/CLOUD_HOST/MY_CLOUD_HOSTS 复用 | `apps/agent-web/src/graphql/__tests__/home.test.ts:61-100`；`queries.ts:495-541`；`package.json` scripts | 只需补两个工作负载查询与 `CREATE_CLOUD_HOST` 选择，执行 codegen/check |
| F12 | 现有 `NewCloudHostDialog.test.tsx`/browser 测试已包含 #970 的 `T-WEB-CS1~CS7`；旧断言期待清理提示文案「已移除与当前基础镜像不兼容的 Harness 工具/预装工作负载」与目录加载中不立即提示；`defaultCatalog`/`containerCatalog` 夹具无 `dependsOnWorkloads`；`CloudHostWorkloadsSection` 夹具用旧 ID 构造依赖 | `NewCloudHostDialog.test.tsx:1039-1407`；`NewCloudHostDialog.browser.test.tsx:190-280`；`CloudHostWorkloadsSection.test.tsx:172-207` | 按新语义更新既有断言与夹具（提示含名称、立即清理/元数据缓存、依赖读新字段），保留过滤/短路/错误映射/布局用例；禁止弱化断言 |
| F13 | 现有 `cloud-host-container-selection` API 测试已覆盖 #970 创建/能力目录/历史读取，support 提供 `createFrontUser`/`createFundedFrontUser`/`adminGql`/`adminCreateWorkload`/`adminDeleteWorkload`/`stopAndDeleteHost`/`seedHistoricCloudHost` 等；`tests/api` 强制串行仅 Aspire | `tests/api/src/agent-api/cloud-host-container-selection.test.ts`；`cloud-host-container-selection-support.ts`；`tests/api/AGENTS.md` | 新增 support 复用既有 helper，不修改既有 API 测试；受控内置镜像/自定义工作负载清理 |
| F14 | 上游领域模型已同步：`40-云资源与Harness/00` 与 `01` 已记录 `CloudHostWorkloadItem.dependsOnWorkloads`、`CloudHost` 展示口径、Harness 兼容复用与切换提示；`contracts/cloud-host.graphql` 尚未落地新字段 | `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md:182-187,265-295`；`01-聚合与实体.md:67-70` | 实现口径与领域模型一致，无需改语义；代码落地后仅核对 |
| F15 | admin-api `adminCreateCloudWorkload` 校验依赖存在/最多 5/禁自依赖与环/最多 1 个 container，支持 HIDDEN+visibleTenantIds；删除工作负载不级联清理依赖引用；内置 `ubuntu-container`/`nixos-container` 由迁移 028 播种 | `servers/admin-api/src/services/cloud-workload.ts:640-686,760-840`；`contracts/admin-cloud-workload.graphql` | API 夹具可用 admin API 构造可见/隐藏/租户专属/已删除依赖与容器/Harness/STANDARD 负载 |

### 8.2 计划期裁决

| # | 裁决 | 理由 |
|---|---|---|
| D1 | 契约新增 `CloudHostWorkloadDependency` 与 `CloudHostWorkloadItem.dependsOnWorkloads: [CloudHostWorkloadDependency!]!`；`dependsOnWorkloadIds` 保持原样（含 container/隐藏 ID）仅作兼容，前台禁止读取用于展示 | 提案 §3.1.2；D2 决策；向后兼容旧客户端与既有断言，新字段承担展示口径 |
| D2 | 后端读模型派生全部在 `CloudHostWorkloadService` 内基于现有目录结果完成：`list` 用 `visible ∪ installedOnly`（剔除 container）；`listCatalog` 用 `catalog.listAll(tenantId)` 单次查询得到可见全集（剔除 container）作为名称映射来源，返回项过滤 `workloadKind==='standard'` 保持原输出；按 `dependsOnWorkloadIds` 顺序映射，未命中直接省略；不新增查询/缓存/目录方法；显式确认 MCP `workload_list` 仅多字段无破坏 | 提案 §3.1.2/§4.2/§5.2.1；上游审核待确认 #2；代码事实 F2/F3/F6；零 N+1 与不泄露隐藏依赖 |
| D3 | 前端两处依赖行只消费 `dependsOnWorkloads ?? []`，显示 `displayName \|\| name`，绝不回退 `dependsOnWorkloadIds` 或拼接原始 ID；`CloudHostWorkloadItemData.dependsOnWorkloads` 保持可选类型兼容存量夹具；无字段/空数组时不渲染依赖行 | 提案 §5.2.1；上游审核待确认 #4；PRD 功能点 1；避免旧夹具与旧服务端响应导致原始 ID 泄露 |
| D4 | 新建云容器切换清理仅在基础镜像 radio 显式 `onChange` 且 key 变化时触发：一次性计算并移除不兼容 Harness 与工作负载，以 `removedHarnessNames`/`removedWorkloadNames` 展示持久 inline 提示（`role="status"`、`text-xs`、warning 语义色、`break-words`），每次显式切换更新、无移除清空、关闭重开重置；删除清理 `useEffect`/`previousContainerKeyRef`；用已见 `workloadMetaRef`（open 重置、随 catalogData 累积）与 Harness 展示名缓存保证快速切换/目录加载时识别通用项（`containerKey==null`/空串）并输出完整展示名，元数据缺失不误删；初次打开/后台刷新/目录重载不清理不提示；切回原镜像不恢复勾选、不重置其他表单 | 提案 §5.1 流程 B/§5.2.3；PRD 功能点 3/§3.5；上游审核待确认 #1；替代差异 `useEffect` 避免时序误清空与错提示 |
| D5 | 基础镜像徽标：详情区 `CloudHostPanel` 头部状态旁、侧栏 `HostsPanel` 云容器第二行状态旁渲染 `cloudHost.containerDisplayName?.trim() \|\| 'Ubuntu'`；`CloudHostData` 两字段设为可选兼容存量夹具；不回查 `containerOptions`、不拼 slug；`HostsPanel` 遵守 ≤2 行主体、`text-xs`、`min-w-0/truncate/shrink-0`、长名截断 | 提案 §5.2.4；PRD 功能点 2/§3.4；上游审核待确认 #4；`ui-ux-standards.md` |
| D6 | `CREATE_CLOUD_HOST` 操作补选 `containerKey`、`containerDisplayName`，经 `graphql:codegen` 同步类型；`CLOUD_HOST_FIELDS`/其它查询已含两字段不改；契约/schema/生成物三者一致，`graphql:check` 门禁 | 提案 §3.1.1/§5.2.4；PRD 功能点 2；代码事实 F7/F11 |
| D7 | `ControllerListSection`（设置页活跃计算实例）不纳入本次实现；不修改 `SettingsPage`/`Sidebar`/`useCloudHostProvisioning` | 上游审核待确认 #3 为可选增强，PRD/提案明确覆盖详情区与侧边栏卡片；控制范围避免回归 |
| D8 | 不修改已评审上游 PRD、技术提案与领域模型语义（包括 PRD 用语优化建议）；若实现发现代码事实与领域模型冲突，按 `common-rules.md` 以代码为准回写并记录 | 方案审核通过、上游产物锁定；本节点只做拆解；领域模型已同步 |
| D9 | 不修改 `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`deploy`、`aspire`、迁移与 `tests/e2e`；无数据库/缓存/事件/环境变量变更 | 提案 §1.3/§4/§6.2；最小修复边界 |
| D10 | API 集成新增独立文件 `tests/api/src/agent-api/cloud-host-workload-dependency.test.ts` 与 support，不修改既有 API 测试文件；通过 admin GraphQL 构造自定义 STANDARD/HARNESS/CONTAINER 负载与可见性，内置镜像只读或受控临时可见性归一且 `finally/afterAll` 恢复 | `tests/api/AGENTS.md`；复用既有 support；避免污染共享状态与既有套件 |
| D11 | 发布顺序 `agent-api` → `agent-web`，回滚顺序反向；监控重点观察两个工作负载查询 GraphQL 错误率与 `cloudhost.create` 延迟；无新增指标/环境变量 | 新前端查询新增字段，旧后端不识别会整体失败；提案 §6.2/§7.3 延伸 |
| D12 | 前端 U/I 测试不新增全栈 E2E；弹窗/侧栏交互与依赖行归 `unit`/`browser`，后端读模型/多租户/快照归 L3 API；API spec 独立交付 | `frontend-testing-architecture.md` §3/§4/§6；本节点职责 |

## 9. 验收 checklist

- [ ] **A1 / 依赖读模型**：契约与运行时 schema 新增 `CloudHostWorkloadDependency` 与 `CloudHostWorkloadItem.dependsOnWorkloads` 且逐字段一致；`T-AG-SC1/SC2`、`T-AG-DEP1/DEP2/DEP3` 通过。
- [ ] **A2 / 创建期目录**：`cloudHostWorkloadCatalog` 返回 `dependsOnWorkloads`（顺序、展示名、类型正确；剔除 container/隐藏/删除/缺失；`dependsOnWorkloadIds` 原样）；`API-CHD-1/2/3/5` 通过。
- [ ] **A3 / 运行期设置**：`cloudHostWorkloads` 返回 `dependsOnWorkloads`，只含当前可见/兼容/已安装项且不泄露隐藏依赖；`API-CHD-4/5`、`T-WEB-DEP1` 通过。
- [ ] **A4 / 前台零 ID 回退**：新建云容器弹窗与设置-工作负载依赖行只显示可读名称（`displayName \|\| name`），不出现 24 位原始 ID，无依赖行时为空；`T-WEB-DEP1/DEP2`、`T-WEB-W3` 通过。
- [ ] **A5 / 基础镜像徽标**：云容器详情区与侧边栏主机卡片展示 `containerDisplayName`（Ubuntu/NixOS），历史 missing 回退 `Ubuntu`；不反查 `containerOptions`、管理员改名不影响既有快照；`T-WEB-BADGE1/2/3`、`API-CHD-6/7` 通过。
- [ ] **A6 / 创建返回字段**：`CREATE_CLOUD_HOST` 选择 `containerKey/containerDisplayName`，创建成功响应/详情/侧边栏立即展示；`T-WEB-DEP2`、`API-CHD-6/7` 通过。
- [ ] **A7 / 显式切换清理与提示**：切换基础镜像即时过滤工作负载/Harness；不兼容已选项自动取消；持久 inline 提示包含准确被移除项展示名、`role="status"`、≥`text-xs` warning 语义；无移除清空旧提示/不渲染；关闭重开重置；后台刷新不清理不提示；切回不恢复勾选；其他表单不重置；快速切换/目录加载使用元数据缓存不误删通用项；`T-WEB-CS1/2/3/4/5/6/7/8/9`、`T-WEB-DEP3` 通过。
- [ ] **A8 / 服务端最终裁决与零迁移**：服务端既有错误文案/可见性/兼容性校验不变；无数据库 schema/索引/迁移/缓存键/环境变量/事件变更；其余四个子项目与 admin-web 零生产代码 diff；`REG-1`（含全量 API 串行）通过。
- [ ] **构建与门禁**：`agent-api` test/build、`agent-web` `graphql:check`/`lint`/`build`/`test:unit`/`test:browser`、`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动构建回归、`tests/api` 串行全量全绿；无 `console.*` 或日志脱敏违规；上线单 §7 核对完成。
- [ ] **文档与领域模型**：本实现方案与独立 API spec 已提交同一分支；领域模型 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md` 描述与实现一致；未修改上游 PRD/提案语义。

## 10. 相关文档与命令参考

- 产品方案：[[../../product/draft/20270102-cloud-host-image-display-and-dependency.md]]
- 技术提案：[[../proposals/20270102-feat-cloud-host-image-display-and-dependency.md]]
- 独立 API 集成测试 spec：[[20270102-feat-cloud-host-image-display-and-dependency-api-spec.md]]
- 领域模型：[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 基线实现方案：[[20270102-fix-cloud-host-container-selection.md]]、[[20270102-fix-cloud-host-container-selection-api-spec.md]]

```bash
# 单元与构建
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 后端零改动及构建回归
pnpm --dir servers/admin-api run build
pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller run build

# API 集成（仅 Aspire 编排，禁止直接 Docker；强制串行，禁止与 tests/e2e 并行）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
# 按 aspire describe 与 tests/api/AGENTS.md 注入 API_URL/ADMIN_API_URL/INTERNAL_API_TOKEN/
# MONGODB_URI/REDIS_URL/HARNESS_ENABLED=true 等后：
pnpm --dir tests/api test
```
