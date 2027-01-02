---
description: 云容器基础镜像选择缺陷修复（Issue #970）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：GraphQL 契约与运行时 schema 新增 CloudHostHarnessOption.containerKey 可空派生字段、agent-api createCloudHost resolver 透传 containerKey、创建编排对解析后目标镜像统一执行可见性校验（区分记录存在但不可见与目录未播种的历史兼容）、能力目录复用依赖图解析 Harness 镜像归属、agent-web 新建云容器弹窗按基础镜像联动过滤并清理不兼容 Harness/工作负载并提示、异步能力加载默认选中校准；含实现顺序、TDD/DDD 落点、测试矩阵、零迁移与数据模型执行顺序、上线单（发布/回滚/监控/环境变量）、代码事实核对与计划期裁决、验收 checklist；含独立 API 集成测试 spec
type: Permanent
---

# 云容器基础镜像创建、可见性校验与 Harness 联动修复 - 实现方案

**功能名称**：云容器基础镜像创建、可见性校验与 Harness 联动修复（Issue #970）
**关联 PRD**：[[../../product/draft/20270102-cloud-host-container-selection.md]]
**关联技术提案**：[[../proposals/20270102-fix-cloud-host-container-selection.md]]
**关联 Issue**：[Deliay/z-agent-gear#970](https://github.com/Deliay/z-agent-gear/issues/970)
**实现计划版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-cloud-host-container-selection`
**领域模型影响**：技术提案已同步更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（核心不变量 #20、对外契约表、口径陷阱 #25）与 `docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（`CloudHostHarnessOption` 派生读模型与 `containerKey` 解析口径，均随上游提交 `4565d5eb` 同分支同 PR 提交）。本实现计划不新增/修改领域概念、聚合字段、状态机、权限或持久化结构；实现期仅做代码事实一致性核对，如发现不一致按 `common-rules.md`「代码 > 契约 > 领域模型文档」回写修正领域模型。

> 本计划是 [[../proposals/20270102-fix-cloud-host-container-selection.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约语义、错误文案、数据模型与设计取舍以技术提案 §2~§6 为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。独立后端 API 集成测试 spec 见 [[20270102-fix-cloud-host-container-selection-api-spec.md]]。
>
> **上游审核状态与待确认事项落点**：方案审核通过、问题清单为空；4 项非阻断建议已在本文 §8.2 统一裁决——① 显式/缺省「存在但不可见」拒绝均记录 `logVisibilityDenied` 并附带 `explicit` 字段（D3）；② 复用现有 `CloudWorkloadCatalog.findContainerByKey(..., { skipVisibility: true })` 不新增目录方法（D2/F3）；③ 前端 `containerOptions` 为空时 Harness 过滤与工作负载一致短路、异步加载后 `selectedContainerKey` 失效自动回落 `defaultContainerKey`（D6/D7）；④ 兼容错误中文文案补充 Harness 字样（D9）。

## 1. 目标与范围

### 1.1 目标

按技术提案 G1~G5 / 验收 A1~A8 拆解为可执行任务：

1. **创建端到端遵从 `containerKey`（G1 / A1 / A2）**：`agent-api` GraphQL resolver 将 `CreateCloudHostInput.containerKey` 原样透传至领域服务；选择 `nixos-container` 时创建编排以 NixOS 为基准完成镜像解析、工作负载/Harness 兼容校验、云容器快照落库与 `cloud-controller` 下发（含无工作负载的空白 NixOS 云容器），不再回落 Ubuntu。
2. **解析后目标镜像统一可见性校验（G2 / A3 / A4）**：显式传入与缺省（默认 `ubuntu-container`）统一校验；目标记录存在但对当前租户不可见时一律拒绝 `container image is not available: <key>`；仅「请求未显式指定 + 默认镜像记录完全不存在（目录未播种）」允许历史兼容回落；显式指定未播种镜像仍拒绝。错误语义不泄露隐藏镜像存在性，失败零副作用（不扣费、不建 CloudHost/Controller/ControllerKey/容器、不挂载存储）。
3. **能力目录透出 Harness 派生镜像归属（G3 / A5）**：`CloudHostHarnessOption` 契约与运行时 schema 新增可空 `containerKey: String`；`cloudHostCapabilities.harnessOptions` 复用 `resolveWorkloadContainerKeyMap` 从全量目录依赖图解析直接/传递容器 slug，通用 Harness 为 `null`；Harness 可见性过滤与既有字段不变；不产生 N+1 查询。
4. **前台按基础镜像联动过滤与清理（G4 / A6）**：`agent-web` 新建云容器弹窗按当前有效基础镜像过滤 Harness 与预装工作负载；切换基础镜像自动取消已选不兼容项并展示清理提示；通用 Harness 恒展示；清理不重置名称、规格、存储、GitHub 等输入；切回原镜像不自动恢复勾选；`containerOptions` 为空时保持短路且不提交 `containerKey`；异步能力加载/可见项变化时选中值自动回落可见默认项。
5. **服务端最终裁决与零回归（G4/G5 / A7 / A8）**：绕过界面提交的不兼容基础镜像/工作负载/Harness 组合仍被服务端拒绝并返回既有逐字文案；无数据库 schema/索引/迁移、无缓存键、无内部协议/事件变更；存量云容器（含历史无快照行）、休眠唤醒、GitHub 项目设置、运行期安装与会话无回归。
6. **文档与测试交付**：本实现方案 + 独立 API 集成测试 spec（`docs/engineering/plan/20270102-fix-cloud-host-container-selection-api-spec.md`）同分支提交；领域模型仅核对不回改语义。

### 1.2 在范围

- **contract**：`contracts/cloud-host.graphql` 的 `CloudHostHarnessOption` 新增可空 `containerKey: String` 及注释；`CreateCloudHostInput.containerKey` 既有定义与注释保留不改；`agent-api` 运行时 schema 逐字对齐；`agent-web` 通过 GraphQL Codegen 同步类型与 operation（生成物随分支提交）。
- **backend（仅 `servers/agent-api`）**：GraphQL resolver 透传 `containerKey`；创建编排目标镜像解析/统一可见性校验/历史兼容分支/结构化日志；能力目录为 Harness 选项组装派生 `containerKey`（复用 `resolveWorkloadContainerKeyMap` 与 `findContainerByKey(..., { skipVisibility: true })`）；对应单元测试与 schema 契约双写守卫。
- **frontend（仅 `apps/agent-web`）**：手写 GraphQL 类型与 capabilities 查询补充 `containerKey`；新建云容器弹窗 Harness 过滤、与工作负载一致的切换清理与清理提示、异步可见镜像默认选中校准、错误文案映射；unit/browser 测试。
- **infra**：无部署/镜像/环境变量/迁移/缓存变更；仅上线单（发布顺序、回滚、监控告警、环境变量清单）。
- **qa**：`agent-api` 单测、`agent-web` unit/browser 测试、`tests/api` 新增独立后端 API 集成测试（`cloud-host-container-selection`）与既有云容器/工作负载/可见性回归；独立 API spec 文档。
- **文档**：本实现方案与独立 API 集成测试 spec；上游 PRD、技术提案与领域模型不修改语义。

### 1.3 不在范围

- **其他子项目生产代码**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 零改动（无管理端契约/控制器协议/容器拉起载荷/CLI/后台页面变更）。
- **新增能力/数据模型变更**：不新增基础镜像类型、不修改 `cloudworkloads` 目录/依赖图模型、不新增/修改集合、字段、索引、迁移、回填、默认数据；不新增 Redis 缓存键或进程内缓存；不修改 `cloudhosts`/`cloudcontainers` 既有快照字段语义。
- **云容器生命周期/计费/存储/会话语义**：不改创建计费/退款逻辑、停止/删除/唤醒流程（仅验证镜像快照沿用）、规格、云存储挂载/归档/恢复、GitHub 项目设置路由、运行期工作负载安装兼容拦截、会话 Harness 可用性。
- **API 边界外扩展**：不新增 OpenAPI/REST 端点、`POST /internal/containers` 载荷字段、WebSocket/SSE/消息事件；不拆分内置 Harness 为 Ubuntu/NixOS 两份；不修改 Harness 注册表下发协议。
- **前端范围外页面**：不改 admin-web；不改云容器详情/列表展示组件（既有展示无变化）；不改 `useCloudHostProvisioning` 编排状态机（已透传 `containerKey`）；不重做 UI 视觉稿，仅遵循既有设计系统增量。
- **测试范围外**：不新增 `tests/e2e` 用例/不扩大 `@smoke`（UI 归 L2 unit/browser，后端分支归 L3 API）；不验证真实 K8s 镜像拉起或真实集群健康检查（K8S 关闭下 STARTING 快照与载荷验证即可）；不修改历史锁定提案/PRD 语义。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与守卫先行（RED）<br/>contracts/cloud-host.graphql 新增字段<br/>agent-api 运行时 schema 同步<br/>resolver/服务/前端/API 用例先红"]
    P1["Phase 1 agent-api 创建链路修复<br/>resolver 透传 containerKey<br/>lifecycle 统一目标镜像可见性校验 + 历史兼容"]
    P2["Phase 2 agent-api 能力目录派生<br/>shared 类型 + getCapabilities 依赖图解析 containerKey"]
    P3["Phase 3 agent-web 数据层与弹窗联动<br/>queries/types/codegen<br/>Harness 过滤/清理/提示/默认选中校准"]
    P4["Phase 4 tests/api 集成闭环与回归<br/>新增 cloud-host-container-selection.test.ts<br/>既有云容器/可见性/工作负载回归"]
    P5["Phase 5 文档/门禁/上线收口<br/>全量单测/build/graphql:check/API 串行<br/>独立 API spec 核对 + 上线单"]

    P0 --> P1
    P0 --> P2
    P0 --> P3
    P1 --> P4
    P2 --> P4
    P3 --> P4
    P4 --> P5
```

- **Phase 0 先行**：`contracts/cloud-host.graphql` 与 `servers/agent-api/src/graphql/schemas/cloud-host.ts` 的 `CloudHostHarnessOption.containerKey: String` 必须最先落盘，现有 `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` 的 `T-UPG-SC1` 双写守卫在仅改契约时应先 RED；同时把 resolver/服务/前端/API 新用例先改为失败断言，禁止删除断言式假绿。
- **Phase 1 依赖 Phase 0**：先修 resolver 透传（不补默认、不自行 trim/可见性判断），再重构 `createLocked` 目标镜像解析与统一可见性校验；所有校验位于计费/Controller/CloudHost 创建之前，保持既有错误优先级与回滚逻辑不变。
- **Phase 2 依赖 Phase 0**：`CloudHostHarnessOption` 类型新增 `containerKey` 后，`getCapabilities` 并行读取可见 Harness、可见容器与全量目录并复用 `resolveWorkloadContainerKeyMap`；不新增目录方法（代码事实 F3）。
- **Phase 3 依赖 Phase 0**：前端先更新 `CLOUD_HOST_CAPABILITIES` operation 与手写类型，执行 `graphql:codegen` 生成产物后再改弹窗；Harness 过滤、清理与提示需同时覆盖已选 Harness/工作负载且保证 `containerOptions` 为空短路与异步选中校准。
- **Phase 4 依赖 Phase 1/2/3**：API 集成通过真实 GraphQL/DB 路径验证 `cloudHostCapabilities.harnessOptions.containerKey`、显式/缺省创建矩阵、历史兼容与既有回归；新增测试文件与 support helper，受控内置镜像可见性/未播种夹具必须在 `finally` 恢复。
- **Phase 5 收口**：`agent-api`/`agent-web` 全量门禁与五子项目零改动构建回归、`tests/api` 串行全量通过；核对领域模型/契约/上线单及 API spec 一致。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 约定：`新增` = 新建文件；`修改` = 存量改动；`生成物` = codegen 产物，禁止手改；`零改动` = 明确不改并给理由。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/cloud-host.graphql` | 修改 | `CloudHostHarnessOption` 新增可空字段 `containerKey: String` 及注释：`派生：该 Harness 工作负载直接或传递依赖的容器基础镜像 slug；null 表示不限镜像的通用 Harness（内置 3 个及通用自定义 Harness）`；不修改 `CreateCloudHostInput.containerKey` 既有 SDL 定义（注释已覆盖语义），不新增/修改其他类型、字段、枚举、错误码 | 提案 §3.1.1 / §3.1.2；PRD G3/A5 |
| `servers/agent-api/src/graphql/schemas/cloud-host.ts` | 修改 | `CloudHostHarnessOption` 增加 `containerKey: String`，与契约逐字对齐；`CreateCloudHostInput.containerKey` 保持既有定义与注释 | 提案 §3.1.1；`T-UPG-SC1` 契约双写守卫 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物（修改） | 运行 `pnpm --dir apps/agent-web run graphql:codegen` 同步 `CloudHostHarnessOption.containerKey?: Maybe<Scalars['String']['output']>` 与 `CloudHostCapabilities` operation 类型；禁止手改生成物 | `frontend-rules.md` L1；提案 §6.2 |
| 其他契约（`admin-*.graphql`、`cloud-storage.graphql`、`cloud-controller-websocket.md`、观察性契约、事件契约） | **零改动** | 无管理端/存储/内部协议/事件/日志字段变更；`POST /internal/containers` 已支持 `image`/`containerKey`（20261230 方案），载荷结构不变 | 提案 §3.2 / §4 / §6.2 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/agent-api` | **修改** | 本需求唯一后端落点：GraphQL resolver 透传、创建编排统一可见性校验与历史兼容、能力目录 Harness 派生 `containerKey`、对应单测 |
| `servers/admin-api` | **零改动** | 基础镜像目录 `cloudworkloads(workloadKind='container')`、可见性、自定义 Harness 依赖绑定与迁移 028 已具备；无需新增/修改管理接口或校验 |
| `servers/controller-api` | **零改动** | 不涉及控制器会话/ACP/`session:command`；本次不改会话或能力缓存 |
| `servers/cloud-controller` | **零改动** | `POST /internal/containers` 与 `CloudContainer` 已支持 `image`/`containerKey` 透传落库（基线 T-CC-C1）；本次仅消费既有载荷，不新增字段或逻辑 |
| `packages/agent-controller` | **零改动** | 不涉及 CLI/daemon/PTY/工作负载执行/ACP 协议或镜像选择 |

#### 3.2.1 agent-api 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/resolvers/cloud-host.ts` | 修改 | `Mutation.createCloudHost` 入参 args 类型增加 `containerKey?: string \| null`；调用 `cloudHostService.create` 时仅在 `args.input.containerKey !== undefined` 时以 `containerKey: args.input.containerKey` 原样透传（`null` 与字符串均不 trim、不补默认、不做可见性校验，保持缺省时既有对象形状与存量精确断言零破坏） | 提案 §3.1.2 / §5.2.1；代码事实 F1/F9；裁决 D1 |
| `servers/agent-api/src/services/cloud-host/shared.ts` | 修改 | `CloudHostHarnessOption` 增加 `containerKey: string \| null` | 提案 §3.1.1 / §5.2.3 |
| `servers/agent-api/src/services/cloud-host/lifecycle.ts` | 修改 | ① `getCapabilities`：并行读取 `listHarnessWorkloads(tenantId)`、`listContainers(tenantId)` 与 `listAllUnfiltered()`；对全量目录调用 `resolveWorkloadContainerKeyMap` 得 `workloadId → containerKey \| null`；为每个可见 Harness 选项（`workload.id`）组装 `containerKey: map.get(workload.id) ?? null`（通用/无依赖/异常容错为 `null`），`supportedHarnesses` 仍由同一批选项投影、可见性过滤与既有字段不变；② `createLocked`：解析 `targetContainerKey = requestedContainerKey ?? DEFAULT_CONTAINER_KEY`（`requestedContainerKey` 已由 `validateInput` trim 且空串归一为 `null`）；先用 `catalog.findContainerByKey(targetContainerKey, ownerTenantId)` 取可见记录；未命中时用 `catalog.findContainerByKey(targetContainerKey, null, { skipVisibility: true })` 判断记录是否仅被隐藏/不存在；**拒绝分支**（显式指定但不存在、显式指定但不可见、未显式指定但默认记录存在却不可见）统一 `logVisibilityDenied('create_cloud_host', ownerTenantId, 'not_visible', { containerKey: targetContainerKey, explicit: Boolean(requestedContainerKey) })` 并抛 `container image is not available: ${targetContainerKey}`；**唯一历史兼容分支**（未显式指定 && 目标为默认 `ubuntu-container` && 无可见性记录不存在/未播种）不抛错，记录 `this.rt.logger.info({ event: 'container_catalog_not_seeded', entryPoint: 'create_cloud_host', containerKey: targetContainerKey }, 'container catalog not seeded, fallback to default image')` 并生成 `{ containerWorkloadId: null, containerKey: DEFAULT_CONTAINER_KEY, containerDisplayName: 'Ubuntu', containerImage: null }` 快照；可见记录快照仍取记录 `id/containerKey/displayName/containerImage`；校验整体保持在 Harness 查找、工作负载计划、计费、Controller/ControllerKey 创建、CloudHost 写入与 `startHarness` 之前；③ 不改 `resolveWorkloadPlan` 兼容校验、`startHarness` 载荷形状与后续编排/回滚 | 提案 §3.3 / §4.1 判定矩阵 / §5.2.2 / §8.3；PRD 功能点 1/2；代码事实 F2/F4/F6/F8；裁决 D2/D3/D4 |
| `servers/agent-api/src/services/cloud-workload-catalog.ts` | **零改动** | 现有 `findContainerByKey(containerKey, tenantId, { skipVisibility })` 已原生支持跳过可见性区分「未播种 vs 存在但隐藏」；现有 `resolveWorkloadContainerKeyMap` 已提供直接/传递容器 slug 解析且含环/缺失容错，禁止新增第二套映射或目录方法 | 代码事实 F3；上游审核待确认 #2；裁决 D2 |
| `servers/agent-api/src/services/cloud-workload-reader.ts`、`cloud-host-workload-plan.ts`、`cloud-host/presenter.ts`、`cloud-host/start-payload.ts`、`cloud-host-wake-service.ts`、`cloud-host-workload-service.ts`、`cloud-host-github-service.ts` | **零改动** | `HarnessWorkload` 已带 `id` 供能力目录解析；`resolveCreateWorkloadPlan` 已按 `selectedContainerKey` 校验兼容并剥离 `container` 节点；错误白名单前缀 `container image is not available:` / `workload is incompatible with selected container:` 已存在；快照映射/唤醒复用/GitHub 路由/运行期安装拦截既有口径不变 | 代码事实 F3/F8/F14；提案 §5.3 |

#### 3.2.2 agent-api 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/graphql/schemas/cloud-host.test.ts` | 修改（追加断言） | 现有 `COMPARED_DEFINITIONS` 已含 `CloudHostHarnessOption` / `CreateCloudHostInput`，契约与 schema 同步变更即可触发 RED→GREEN；追加显式断言 `CloudHostHarnessOption` 的 `containerKey` 为可空 `String`（非 `String!`），防止回退为非空或字段丢失 | 提案 §3.1.1；TDD S1 |
| `servers/agent-api/src/graphql/resolvers/cloud-host.test.ts` | 修改（追加用例） | ① `createCloudHost` 传入 `containerKey:'nixos-container'` 时 `cloudHostService.create` 收到同一值；② 传入 `containerKey:null` 时原样传 `null`；③ 未传 `containerKey` 时既有精确调用断言（无多余 `containerKey` 键）保持通过 | 提案 §3.1.2 / §5.2.1；代码事实 F1/F9；T-AG-R1 |
| `servers/agent-api/src/services/cloud-host-service.test.ts` | 修改（更新既有 + 追加） | ① 既有 `capabilities` 用例期望补 `containerKey: null`（默认 mock 返回无依赖）；新增 Harness 直接/传递绑定镜像解析用例：mock `listHarnessWorkloads` 带 `id`、`listAllUnfiltered` 含 `container` 与依赖链，断言绑定 Harness 返回对应 slug、通用 Harness 返回 `null`、隐藏依赖不导致归属丢失、`listAllUnfiltered` 仅调用一次、`harnessOptions` 可见集与 `supportedHarnesses` 不变；② 创建镜像矩阵：显式 `nixos-container` 可见 → 快照/`CloudHost.create`/`startHarness` 载荷 image+containerKey 为 NixOS；缺省默认可见 → Ubuntu 记录快照；显式隐藏/显式不存在/缺省默认存在但隐藏 → 统一 `container image is not available: <key>`、`logVisibilityDenied` 带 `{ containerKey, explicit }`、`billingClient.getAccount/createCharge`、`controllerKeyService.createForCloudHost`、`controllerService.createCloudHostController`、`CloudHost.create`、`startHarness` 均未调用且无残留；缺省默认记录不存在 → 历史兼容快照 `containerWorkloadId:null/containerKey:'ubuntu-container'/containerDisplayName:'Ubuntu'/containerImage:null`、记录 `container_catalog_not_seeded`、不透传 image、不记录越权拒绝；显式 `ubuntu-container` 但记录不存在 → 拒绝不回落；③ 兼容校验：选定 `nixos-container` 时 Ubuntu 绑定 Harness / 工作负载仍抛 `workload is incompatible with selected container: <name>`，通用 Harness + NixOS 工作负载通过；④ 既有创建/计费/回滚/唤醒测试回归不变 | 提案 §3.3 / §4.1 / §5.2.2；PRD 功能点 1/2；T-AG-CAP1/CAP2、T-AG-CR1~CR7 |
| `servers/agent-api/src/services/cloud-host-container-selection.test.ts` | 修改（追加） | 在现有纯函数用例中补充 Harness 绑定容器（直接依赖与经 standard 传递依赖）解析为对应 slug、通用 Harness/环/缺失节点容错返回 `null`；保留既有 T-AG-C1/C3/C4 断言 | 提案 §5.2.3；T-AG-CAP0 |

### 3.3 frontend

#### 3.3.1 agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | `CLOUD_HOST_CAPABILITIES` 的 `harnessOptions` 增加 `containerKey` 字段；其余字段与 operation 不变 | 提案 §3.1.1；`frontend-rules.md` L1 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | Handwritten `CloudHostHarnessOptionData` 增加 `containerKey?: string \| null`（可选兼容旧夹具/旧服务端响应，`null`/缺省均表示通用）；`CloudHostCapabilitiesData` / `CloudHostContainerOptionData` 结构不变 | 提案 §3.1.1；代码事实 F11 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物（修改） | `pnpm --dir apps/agent-web run graphql:codegen` 产出，禁止手改；`graphql:check` 作为零漂移门禁 | `frontend-testing-architecture.md` §3 |
| `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx` | 修改 | ① **有效镜像单一口径**：`effectiveContainerKey` 不再仅依赖 `selectedContainerKey \|\| defaultContainerKey`，需校验 `selectedContainerKey` 是否仍在当前可见 `containerOptions` 中，不在时自动回落 `defaultContainerKey`（`open` 时异步到达/可见项变化均成立；仅一个可见镜像时自动选中该项）；`containerOptions` 为空时仍回退 `ubuntu-container` 仅用于内部变量、不提交、不伪造镜像；② **Harness 过滤**：由 `capabilities.harnessOptions` 派生 `supportedHarnesses`，`containerOptions.length === 0` 时与既有工作负载逻辑一致短路返回全部可见 Harness；否则仅保留 `containerKey == null \|\| containerKey === '' \|\| containerKey === effectiveContainerKey` 的项（通用 Harness 恒展示，保留内置/自定义徽标与不可用禁用态）；③ **切换清理与提示**：监听有效镜像/兼容集合变化，对已选 `selectedHarnesses` 与 `selectedWorkloadIds` 过滤为当前兼容集合；若本次清理移除了任意已选项，在对应区域展示非阻断提示（Harness 区「已移除与当前基础镜像不兼容的 Harness 工具」、工作负载区「已移除与当前基础镜像不兼容的预装工作负载」，`role="status"`、`text-xs text-muted-foreground break-words`），提示随弹窗打开重置；清理后的集合是渲染与提交唯一来源，提交请求不含被移除项，切回原镜像不自动恢复勾选，且不重置名称/规格/存储/GitHub 项目表单；④ **错误文案**：保留 `container image is not available:` →「所选基础镜像不可用（可能未对当前租户开放），请刷新后重试」；将 `workload is incompatible with selected container:` 映射更新为「所选工作负载或 Harness 与当前基础镜像不兼容，请重新选择」；⑤ 提交仍仅在 `containerOptions.length > 0` 时携带 `containerKey: effectiveContainerKey`，其余输入与编排流程不变 | 提案 §5.2.4；PRD 功能点 3 / §3.4 / §3.5 / §3.6；上游审核待确认 #3/#4；代码事实 F10/F12；裁决 D6/D7/D8/D9 |
| `apps/agent-web/src/hooks/useCloudHostProvisioning.ts` | **零改动** | 已声明并在创建 payload 中按 `input.containerKey` 透传；本次不改编排状态机 | 代码事实 F10；提案 §1.3 |
| `apps/agent-web/src/pages/SettingsPage.tsx`、`src/components/Sidebar.tsx`、`src/graphql/mutations.ts` | **零改动** | 仅传递 capabilities/启停判断或使用 `$input` 变量，无字段/交互改动 | 提案 §1.3 / §7 |

#### 3.3.2 agent-web 测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx` | 修改（追加用例与夹具） | ① **T-WEB-CS1**：提供 `containerOptions`（Ubuntu 默认 + NixOS）与绑定/通用 Harness，断言 Ubuntu 下仅显示通用+Ubuntu 绑定 Harness、隐藏 NixOS 绑定；切 NixOS 后列表切换、通用恒展示；② **T-WEB-CS2**：先勾选 Ubuntu 绑定 Harness 与 Ubuntu 工作负载再切 NixOS，断言两者自动取消、出现对应清理提示、提交 payload 不含被移除项且含 `containerKey:'nixos-container'`；切回 Ubuntu 列表恢复展示但不再自动勾选；名称/规格/其他输入保持不变；③ **T-WEB-CS3**：`containerOptions` 初始空或能力异步到达后仅剩 `nixos-container` 时，默认选中自动回落到 NixOS（单选 checked、catalog 查询变量为 NixOS、提交 `containerKey:'nixos-container'`）；初始选中 Ubuntu 后能力变化隐藏 Ubuntu 时同理回落；④ **T-WEB-CS4**：`containerOptions` 为空时所有 Harness（含带 `containerKey` 的）与工作负载均短路展示，提交不携带 `containerKey`（兼容既有测试夹具）；⑤ **T-WEB-CS5**：服务端 `container image is not available: ubuntu-container` 与 `workload is incompatible with selected container: X` 分别映射为新文案；⑥ 保留既有 Harness/工作负载/规格/存储/GitHub 用例全部通过 | 提案 §5.2.4；PRD 功能点 3 / §3.4 / §3.6；代码事实 F10/F12；裁决 D6/D7/D8/D9 |
| `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.browser.test.tsx` | 修改（追加裸浏览器用例） | 在 320px 窄视口 / 暗色主题下渲染含基础镜像单选组、Harness/工作负载列表与切换清理提示的弹窗，断言提示可见、字号 ≥12px、`expectNoHorizontalOverflow`（`scrollWidth - clientWidth <= 1`）且切回原镜像无帧溢出；保留既有 T-NCH-B1/B2/B3、T-UIR-B1 用例 | `frontend-testing-architecture.md` §4；`frontend-rules.md` 布局与溢出；PRD §3.5 |

#### 3.3.3 admin-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/**` | **零改动** | 后台已支持容器基础镜像可见性、自定义 Harness 依赖绑定与工作负载编辑；本需求无管理端契约/页面变更 | 提案 §1.3 / §7 |

### 3.4 infra

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `deploy/**`、`aspire/**`、`servers/**` 启动配置/镜像/K8s manifest | **零改动** | 无服务/端口/镜像/Secret/K8s/Aspire 参数变更；按既有流程发布 `agent-api` 与 `agent-web` 产物 | 提案 §1.3 / §6.2 |
| 数据库/缓存/迁移 | **零改动** | 不新增/修改集合、字段、索引、迁移、回填或 Redis key；只读 `cloudworkloads`、复用 `cloudhosts` 快照字段；`cloudcontainers` 写方行为不变 | 提案 §4.1 / §4.2；PRD 功能点 4 |
| 可观测性 | **修改（仅日志调用口径，不改契约/字段/env）** | 复用 `logVisibilityDenied('create_cloud_host', tenantId, 'not_visible', { containerKey, explicit })` 结构化 warn 日志；历史兼容回落记录 `container_catalog_not_seeded` info 事件（`entryPoint:'create_cloud_host'`、`containerKey:'ubuntu-container'`）；不新增指标/告警/敏感字段/高基数标签，沿用 OTel span `cloudhost.create` 与日志上下文；禁止 `console.*` | 提案 §8.3；`common-rules.md` 日志规范；裁决 D3/D13 |
| 环境变量/依赖 | **零改动** | 不新增或修改任何 env/Secret；不新增 npm 依赖 | 提案 §6.2；§7.4 环境变量清单 |

### 3.5 qa

> 测试落点遵循 `frontend-testing-architecture.md` 四层防线：前端纯逻辑/弹窗交互归 `unit`，真实布局/溢出归 `browser`，后端业务分支/多租户/DB 断言归 L3 `tests/api`；本需求不新增全栈 E2E。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/agent-api/cloud-host-container-selection-support.ts` | **新增** | 测试 helper 与夹具：front/admin GraphQL 请求封装（复用 `createFrontUser`/`fundFrontUser`/`adminGql`/`ensureAdminLogin`）；读取内置 `ubuntu-container` / `nixos-container` 文档；创建自定义 `CONTAINER`/`HARNESS`/`STANDARD` 工作负载（含依赖绑定与可见性）；托管创建云容器后的 host 清理（`stopCloudHost(force:true)` + `deleteCloudHost` 或失败时受控 DB 清理）；受控修改/恢复内置镜像可见性与「未播种」模拟（仅测试兼容场景，注释原因，`finally` 必恢复）；可选 `waitFor` helper | 独立 API spec §3；对齐既有 `harness-workload-visibility.test.ts` / `cloud-host.test.ts` 夹具口径 |
| `tests/api/src/agent-api/cloud-host-container-selection.test.ts` | **新增** | 实现独立 API spec 的 `API-CH-CS1~CS10` 用例：能力目录派生 `containerKey` 与可见性、显式 NixOS 创建（含工作负载/空负载）、缺省 Ubuntu 兼容、隐藏默认镜像拒绝且零副作用与重试成功、显式隐藏/不存在统一错误（含隐藏 NixOS/自定义镜像/显式 Ubuntu）、未播种历史兼容与显式未播种拒绝、服务端 Harness/工作负载不兼容拒绝与通用 Harness 通过、多租户/未登录隔离、历史无快照读取回退；按 `HARNESS_ENABLED && MONGODB_URI` 门控或设置明确 skip 条件并对核心断言零跳过 | 独立 API spec；PRD 功能点 1~4；提案 §9 |
| `tests/api/src/agent-api/cloud-host.test.ts`、`cloud-host-workload.test.ts`、`harness-workload-visibility.test.ts`、`cloud-host-spec.test.ts`、`cloud-host-billing-quote.test.ts`、`cloud-host-callback.test.ts`、`cloud-storage*.test.ts` | **零改动（回归执行）** | 既有 capabilities 查询未选新字段不受 schema 增字段影响；既有创建（含 Docker 工作负载、可见性、规格、回调、存储）在默认 Ubuntu 可见时行为不变；全量串行回归作为 A8 证据 | 提案 §9；PRD 功能点 4 |
| `tests/e2e/**` | **零改动** | UI 交互与窄视口由 L2 unit/browser 覆盖，后端分支由 L3 API 覆盖；不新增 E2E/不扩大 `@smoke` | `frontend-testing-architecture.md` §6；提案 §9 |
| 五子项目回归 | 执行 | `agent-api` 全量单测/build；`agent-web` lint/graphql:check/build/test:unit/test:browser；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动 build/test 回归；`tests/api` 串行全量（仅 Aspire） | `common-rules.md`；`tests/api/AGENTS.md` |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

| 切片 | 先写的失败测试（RED） | 最小实现（GREEN） | 重构/边界 |
|---|---|---|---|
| S1 契约与 schema 双写 | 修改 `contracts/cloud-host.graphql` 新增字段后，`cloud-host.test.ts` 的 `T-UPG-SC1` 因运行时 schema 缺少字段 RED；追加 nullable 断言 | `schemas/cloud-host.ts` 同步 `containerKey: String` | 核对 `CreateCloudHostInput` 既有定义未变、旧客户端查询兼容 |
| S2 resolver 透传 | `resolvers/cloud-host.test.ts` 断言 `containerKey:'nixos-container'`/`null` 被原样传入 service、缺省不增键 RED | `resolvers/cloud-host.ts` 参数类型与条件展开透传 | 不加默认/trim/可见性判断；保持既有精确调用断言通过 |
| S3 创建编排统一可见性矩阵 | `cloud-host-service.test.ts` 对显式可见 NixOS、显式隐藏/不存在、缺省可见 Ubuntu、缺省存在但隐藏、缺省未播种、显式未播种先写断言（含日志、快照、无副作用、兼容校验）→ RED（当前缺省隐藏会放行、resolver 未透传导致 NixOS 回落） | 修改 `lifecycle.ts createLocked` 目标镜像解析/存在性判定/日志；复用 `findContainerByKey(..., {skipVisibility:true})` | 核对校验早于计费/Controller/CloudHost；显式与缺省拒绝统一文案；未播种 fallback 快照与 `startHarness` 载荷；不破坏既有回滚/幂等/锁测试 |
| S4 能力目录派生 `containerKey` | `cloud-host-service.test.ts` capabilities 用例（直接/传递绑定、通用 null、隐藏依赖、单次全量查询）先 RED；更新既有期望 | `shared.ts` 类型 + `lifecycle.ts getCapabilities` 并行读取全量目录并 `resolveWorkloadContainerKeyMap` 组装 | 核对可见性过滤顺序与 `supportedHarnesses` 不变；错误兜底路径仍返回空列表；无 N+1 |
| S5 前端类型与弹窗联动 | `NewCloudHostDialog.test.tsx` 先写 Harness 过滤、切换清理与提示、异步默认选中、空 `containerOptions` 短路、错误文案用例 RED；先改 queries/types 后生成 codegen | 修改 `queries.ts`/`types.ts`，执行 codegen；修改 `NewCloudHostDialog.tsx` 实现有效镜像口径、过滤、清理通知与文案映射 | 保持既有测试夹具/输入零回归；不重置其他表单；仅提交当前兼容项；清理提示 ≥12px/语义 token |
| S6 前端真实浏览器 | `NewCloudHostDialog.browser.test.tsx` 先写窄视口镜像单选+过滤+清理提示无溢出用例 RED | 调整样式使提示/标签可断行且不溢出（若需要） | 使用 `expectNoHorizontalOverflow`；不新增全栈 E2E |
| S7 API 集成闭环 | 新增 `cloud-host-container-selection.test.ts` 与 support，按独立 spec 写 `API-CH-CS1~CS10` 断言 RED（在服务实现未齐时关键路径失败） | 依赖 S1~S5 修复后通过真实 GraphQL/DB/data 路径转 GREEN | 受控内置镜像状态 `finally` 恢复；每个失败场景断言零扣费/零残留；既有 `tests/api` 回归 |

### 4.2 DDD 落点与领域模型同步

- **聚合与不变量**：`CloudHost` 聚合的创建不变量收敛在 `agent-api` 创建编排单点——解析后的目标基础镜像必须存在且对请求租户可见（唯一例外为未显式指定且默认目录未播种的历史兼容），并在计费/Controller/ControllerKey/CloudHost/容器下发等任何副作用之前完成；不新增实体、字段、状态或领域事件，快照复用既有 `cloudhosts.containerWorkloadId/containerKey/containerDisplayName/containerImage`。
- **派生读模型与单一事实源**：`CloudHostHarnessOption.containerKey` 属于 capability 查询的派生只读字段（非持久化、非缓存），由 `CloudWorkloadCatalog` 依赖图解析 `resolveWorkloadContainerKeyMap` 统一提供；不在数据库冗余镜像归属、不复制 Harness→镜像映射规则，与 `CloudHostWorkloadItem.containerKey` 同源。
- **领域服务/应用边界**：GraphQL resolver 仅鉴权/透传/错误转换；`LifecycleManager` 负责创建编排与可见性裁决；`CloudWorkloadCatalog.findContainerByKey` 负责存在性与可见性读取；`logVisibilityDenied` 负责结构化拒绝日志，日志不记录敏感信息。
- **前端边界**：`NewCloudHostDialog` 的过滤/清理/提示仅改善体验，不作为安全边界；服务端兼容性校验仍是最终裁决；前端有效镜像/兼容判定与工作负载既有口径一致。
- **领域模型同步核对**：上游提案已更新 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（核心不变量 #20、对外契约表、口径陷阱 #25）与 `01-聚合与实体.md`（`CloudHostHarnessOption` 派生读模型与 `containerKey` 解析口径）。本实现不新增/修改领域概念、边界、集合/字段/索引、状态机或权限；实现期若发现代码事实与领域模型不一致，以代码为准按 `common-rules.md` 回写修正领域模型并随同分支提交。

## 5. 测试矩阵

| 编号 | 层/文件 | 场景 | 关键断言 | 归属 |
|---|---|---|---|---|
| T-AG-SC1 | unit `graphql/schemas/cloud-host.test.ts` | 契约与运行时 schema 双写 | `CloudHostHarnessOption` 两处逐字段一致；`containerKey: String` 可空；`CreateCloudHostInput.containerKey` 既有定义不变 | agent-api |
| T-AG-R1 | unit `graphql/resolvers/cloud-host.test.ts` | resolver 透传 | `containerKey:'nixos-container'`/`null` 原样进 service；缺省不增键、旧精确断言不变；不补默认/不 trim | agent-api |
| T-AG-CAP0 | unit `services/cloud-host-container-selection.test.ts` | 纯函数依赖图解析 | Harness 直接/经 standard 传递依赖解析为对应容器 slug；通用/环/缺失节点返回 `null`；既有 standard/container 用例保持 | agent-api |
| T-AG-CAP1 | unit `services/cloud-host-service.test.ts` | 能力目录组装 | 可见 Harness 返回 `containerKey`（直接/传递绑定 slug、通用 null、隐藏依赖 slug 保留）；隐藏 Harness 不返回；`supportedHarnesses` 同批投影；全量目录仅读一次无 N+1 | agent-api |
| T-AG-CAP2 | unit `services/cloud-host-service.test.ts` | 能力目录异常/关闭回归 | `harnessEnabled=false` 或目录读取失败仍返回 `enabled:false`/空列表（带 `containerOptions:[]`），不崩 | agent-api |
| T-AG-CR1 | unit `services/cloud-host-service.test.ts` | 显式可见 NixOS 创建 | `nixos-container` 快照字段/`CloudHost.create`/`startHarness` payload（image、containerKey）均 NixOS；兼容工作负载通过；计费/回滚编排不变 | agent-api |
| T-AG-CR2 | unit `services/cloud-host-service.test.ts` | 缺省默认 Ubuntu 创建 | 未传/`null`/空白归一后解析 `ubuntu-container` 可见记录快照与下发 image | agent-api |
| T-AG-CR3 | unit `services/cloud-host-service.test.ts` | 显式隐藏/不存在拒绝 | 两种路径统一 `container image is not available: <key>`；`logVisibilityDenied` 收到 `{containerKey, explicit:true}`；无计费/无 Controller/无 CloudHost/无 startHarness | agent-api |
| T-AG-CR4 | unit `services/cloud-host-service.test.ts` | 缺省默认存在但隐藏拒绝 | 拒绝 `container image is not available: ubuntu-container`；日志 `explicit:false`；零副作用（修复缺省绕过） | agent-api |
| T-AG-CR5 | unit `services/cloud-host-service.test.ts` | 未播种历史兼容 vs 显式未播种 | 缺省+默认记录不存在 → 快照 `ubuntu-container`/`Ubuntu`/`containerImage:null`、`containerWorkloadId:null`、记录 `container_catalog_not_seeded`、不记拒绝日志、startHarness 不带 image；显式 `ubuntu-container` 不存在 → 拒绝不回落 | agent-api |
| T-AG-CR6 | unit `services/cloud-host-service.test.ts` / `cloud-host-container-selection.test.ts` | 兼容校验与通用 Harness | NixOS + Ubuntu 绑定 Harness/工作负载 → `workload is incompatible with selected container: <name>`；通用 Harness + NixOS 负载 → 通过 | agent-api |
| T-AG-CR7 | unit `services/cloud-host-service.test.ts` 既有用例 | 既有创建/计费/回滚/唤醒/存储回归 | 既有 T-CHS/T-CH-B/T-CH-C/T-CS/T-845 等全绿，无行为漂移 | agent-api |
| T-WEB-CS1 | unit `NewCloudHostDialog.test.tsx` | Harness 按基础镜像过滤 | Ubuntu 隐藏 NixOS 绑定 Harness；NixOS 隐藏 Ubuntu 绑定；通用 Harness 恒展示；source/不可用态保持 | agent-web |
| T-WEB-CS2 | unit `NewCloudHostDialog.test.tsx` | 切换清理/提示/不重置/提交 | 切镜像清理不兼容 Harness 与工作负载并显示提示；提交不含被移除项；切回不自动勾选；名称/规格/存储/GitHub 等输入保留 | agent-web |
| T-WEB-CS3 | unit `NewCloudHostDialog.test.tsx` | 异步能力加载默认选中校准 | 初始空或仅剩单个可见镜像时默认选中可见项；已选镜像被隐藏后自动回落；catalog 变量与提交 `containerKey` 一致 | agent-web |
| T-WEB-CS4 | unit `NewCloudHostDialog.test.tsx` | `containerOptions` 为空短路 | 所有 Harness/工作负载原样展示；提交不携带 `containerKey`；既有夹具零回归 | agent-web |
| T-WEB-CS5 | unit `NewCloudHostDialog.test.tsx` | 错误文案映射 | `container image is not available:` → 基础镜像不可用中文提示；`workload is incompatible with selected container:` →「所选工作负载或 Harness 与当前基础镜像不兼容，请重新选择」 | agent-web |
| T-WEB-CS6 | browser `NewCloudHostDialog.browser.test.tsx` | 窄视口/暗色布局 | 镜像单选组 + 过滤列表 + 清理提示无横向溢出（`scrollWidth - clientWidth <= 1`）、字号 ≥12px、提示可读 | agent-web |
| API-CH-CS1~10 | L3 `tests/api/src/agent-api/cloud-host-container-selection.test.ts` | 后端 API 集成（详见独立 API spec） | 覆盖能力目录派生字段与可见性、显式 NixOS（含负载/空负载）、缺省 Ubuntu、显式/缺省隐藏与不存在统一错误及零副作用、未播种历史兼容与显式拒绝、服务端兼容拒绝、多租户/未登录隔离、历史无快照读取回归 | tests/api |
| REG-1 | 全仓既有单测/build/graphql:check | 回归 | `agent-api` 全量；`agent-web` unit/browser/build/lint/graphql:check；`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动回归；`tests/api` 既有云容器/工作负载/可见性/存储/回调全量 | 全仓 |

## 6. 数据模型与迁移执行顺序

**结论：无新增/修改集合、字段、索引、迁移、回填或缓存。**

| 集合 | 本次读写语义（既有字段） | 变更 |
|---|---|---|
| `cloudworkloads`（admin-api 写，agent-api 只读） | 读取 `workloadKind='container'` 记录解析目标镜像（`containerKey`/`containerImage`/`displayName`）并按 `visibleFilter(tenantId)` 判定；用 `dependsOnWorkloadIds` + `workloadKind` 解析 Harness 派生 `containerKey`；判定默认镜像「存在但隐藏」与「未播种」 | 无 schema/索引/迁移变更 |
| `cloudhosts`（agent-api 写） | 创建时写入既有快照字段 `containerWorkloadId`/`containerKey`/`containerDisplayName`/`containerImage`；历史 null 行读侧继续回退 `ubuntu-container`/`Ubuntu` | 无字段/索引变更 |
| `cloudcontainers`（cloud-controller 写，agent-api 只读） | 既有 `image`/`containerKey` 随 `/internal/containers` 下发落库；唤醒复用既有快照逻辑不变 | 无字段/索引/写入语义变更 |
| Redis | 无新增 key/缓存；能力目录派生实时从只读目录计算；创建可见性直接读目录事实源，隐藏策略即时生效；既有创建互斥/模型下发锁不变 | 无变更 |

**迁移/执行顺序**：

| 顺序 | 动作 | 说明 |
|---|---|---|
| 0 | 发布前数据核对（只读） | 确认 `cloudworkloads` 已由既有迁移 028 播种 `ubuntu-container` 与 `nixos-container`（默认预期 public）；确认 `ubuntu-container.visibility` 与 `visibleTenantIds` 符合租户开放策略（若管理员已隐藏默认镜像，升级后未显式指定 `containerKey` 的创建将被拒绝，属预期行为，需提前知会或在发布窗口内调整策略） |
| 1 | 发布 `agent-api` | 进程启动不执行新迁移；无需 `syncIndexes`/回填/批处理；历史 `cloudhosts`/`cloudcontainers` 行原样可读，读侧回退不变 |
| 2 | 发布 `agent-web` | 前端消费新增可空字段并按基础镜像过滤/清理；无本地存储迁移；旧前端忽略新字段仍可创建，由服务端校验兜底 |
| 3 | 运行时数据语义 | 新建云容器写入解析后的真实镜像快照；历史行无迁移；验证失败不产生任何写入；`cloudworkloads` 目录变更由 admin-api 既有接口维护 |
| 4 | 回滚数据口径 | 无数据回滚步骤；新旧数据结构完全兼容，仅回滚应用版本（兼容注意见 §7.2） |

## 7. 上线单

### 7.1 发布步骤

1. **发布前门禁**：确认分支包含 `contracts/cloud-host.graphql`、`servers/agent-api/src/graphql/schemas/cloud-host.ts`、`agent-api` 实现与测试、`agent-web` 查询/类型/生成物/弹窗与测试、领域模型同步提交（上游 `4565d5eb`）、本实现方案与独立 API spec；执行：
   - `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`
   - `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build && pnpm --dir apps/agent-web run test:unit && pnpm --dir apps/agent-web run test:browser`
   - `pnpm --dir servers/admin-api run build`、`controller-api`、`cloud-controller`、`packages/agent-controller` 既有回归
   - `aspire start && aspire wait admin-api agent-api && aspire wait controller-api` 后按 `aspire describe` 与 `tests/api/AGENTS.md` 注入环境变量串行执行 `pnpm --dir tests/api test`（重点新增 `cloud-host-container-selection.test.ts` 与既有云容器/可见性/存储/回调回归；禁止与 `tests/e2e` 并行）
2. **数据库/环境准备**：无迁移、无新 env/Secret/缓存；发布前只读确认 `ubuntu-container`/`nixos-container` 已播种及可见性策略（预期 `ubuntu-container` public，`nixos-container` 按租户开放；若 NixOS 需灰度可仅对该租户 visible）。
3. **发布顺序（关键）**：**先替换 `agent-api` 全部副本**（确认滚动更新完成、GraphQL schema 已暴露 `CloudHostHarnessOption.containerKey`），**再发布 `agent-web`**。原因：新 `agent-web` 的 `CLOUD_HOST_CAPABILITIES` 查询会请求新字段，若先上旧 `agent-api` 会因 schema 无此字段导致能力查询整体失败；反向旧前端不查询新字段，可兼容新后端。具备原子切换能力时优先同批蓝绿缩短窗口。
4. **发布后冒烟**：
   - 前台「新建云容器」选择 NixOS + NixOS 兼容工作负载创建成功，详情展示基础镜像名称一致；选择 NixOS 不选工作负载仍创建 NixOS 容器；
   - 新建云容器弹窗中自定义 Harness 按所选基础镜像过滤，切换镜像后不兼容项被清理并出现提示，提交成功；
   - 未传 `containerKey` 且默认 Ubuntu 可见：创建仍按 Ubuntu 成功；
   - 管理员临时将 `ubuntu-container` 设为 HIDDEN 且名单不含冒烟租户：不传 `containerKey` 创建被拒 `container image is not available: ubuntu-container`、无扣费/无容器；恢复可见后重试成功（冒烟后恢复管理员配置）；
   - 历史无快照云容器详情仍展示 Ubuntu，既有 Ubuntu/NixOS 云容器停止/唤醒无异常；
   - 查看日志 `/workload visibility denied`（`entryPoint=create_cloud_host`）与 `container_catalog_not_seeded` 无异常激增、无敏感信息。

### 7.2 回滚方案

- **应用回滚**：无数据库迁移/字段/缓存变更，按**先 `agent-web` 后 `agent-api`** 回滚至上一版本静态产物/镜像，避免新前端查询 `CloudHostHarnessOption.containerKey` 时命中无新字段的旧后端导致能力查询失败。
- **回滚兼容边界（需知悉）**：
  - 回滚 `agent-api` 后恢复旧行为：缺省 `containerKey` 的请求再次跳过默认镜像可见性校验并可回落 Ubuntu，选择 NixOS 仍会丢失 `containerKey`（P0 缺陷回归）；因此仅在紧急故障时回滚，并应同步知会管理员临时开放默认镜像/避免 NixOS 创建。
  - 回滚 `agent-web` 后旧前端不读取 `containerKey`，Harness 按镜像过滤/清理体验降级，但服务端仍执行可见性与兼容性校验；新后端新增可空字段对旧前端无破坏。
  - 新建云容器已写入的 NixOS/Ubuntu 快照与历史数据双向可读，无需数据修复；回滚不会改写 `cloudhosts`/`cloudcontainers` 字段。
- **数据修复**：无需数据回滚/清理。

### 7.3 监控告警

- 沿用既有可观测契约与日志字段（不新增指标/告警规则，关注既有信号）：
  - 结构化 warn 日志 `workload visibility denied`（`entryPoint='create_cloud_host'`、`reason='not_visible'`、`containerKey`、`explicit`）：上线后按 `explicit`/`containerKey` 观察拒绝比例；若 `explicit:false` 且 `containerKey=ubuntu-container` 集中升高，检查管理员是否隐藏默认镜像或前端未按预期传 `containerKey`；若 `explicit:true` 升高，排查前端能力目录/可见性配置漂移；
  - GraphQL `container image is not available:` 与 `workload is incompatible with selected container:` 错误率：上线后突增时排查前端过滤/默认选中或可见性配置；`harness is not available:` 维持既有监控；
  - 日志事件 `container_catalog_not_seeded`（`entryPoint='create_cloud_host'`、`containerKey='ubuntu-container'`）：仅应出现在目录未初始化的过渡环境；若已播种环境出现，告警并排查迁移 028 / `cloudworkloads` 数据缺失；
  - OTel span `cloudhost.create` 延迟/失败率与 `billing service unavailable`/`control plane unavailable` 比例：确认新增一次目录存在性查询未引入明显延迟或失败放大；
  - 能力目录查询失败率（`cloudHostCapabilities` 返回空/错误）与前端 GraphQL 错误上报：若旧 `agent-api` 误接新 `agent-web` 会因未知字段导致查询失败，发布顺序与回滚顺序必须遵守 §7.1/§7.2；
  - 日志脱敏核对：拒绝日志仅包含 `containerKey`/`explicit`/`tenantId`/`entryPoint`/`reason`，不包含镜像地址、租户名单、凭据等敏感信息。
- 发布后观察至少一个前台创建/能力目录加载周期与一次镜像可见性变更窗口；阈值沿用既有云容器创建失败与 GraphQL 错误告警规则。

### 7.4 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `HARNESS_ENABLED` | **不变（既有）** | 云容器功能总开关；关闭时 `cloudHostCapabilities` 返回空列表（含 `containerOptions`/`harnessOptions`） |
| `DEFAULT_UBUNTU_WORKER_IMAGE` / `DEFAULT_NIXOS_WORKER_IMAGE` | **不变（既有）** | 仅 admin-api 迁移 028 播种默认 `containerImage` 使用；运行时 agent-api 读取 `cloudworkloads.containerImage` |
| `CLOUD_CONTROLLER_URL` / `INTERNAL_API_TOKEN` / `CLOUD_HOST_MODEL_BASE_URL` / `CONTROLLER_API_INTERNAL_ENDPOINT` | **不变（既有）** | 云容器创建编排与内部请求既有配置，本次不新增/修改 |
| `MONGODB_URI` / `REDIS_URL` | **不变（既有）** | 无 schema/索引/Redis key 变更；目录读取实时生效 |
| 测试专用 env（`API_URL` / `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `HARNESS_ENABLED=true`） | **不变（既有测试约定）** | `tests/api` 按 `tests/api/AGENTS.md` 注入，非生产新增配置 |
| 新增/修改/删除环境变量或 Secret | **无** | `deploy/**`、`aspire/**`、镜像 manifest 零 diff；前端无新增 `VITE_*` |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（基于当前 `feature/20270102-cloud-host-container-selection` 分支 `4565d5eb`）

| # | 事实 | 代码位置 | 对计划的影响 |
|---|---|---|---|
| F1 | `createCloudHost` resolver 的服务输入类型与透传列表均未包含 `containerKey`，导致 GraphQL 入参被丢弃；领域层 `CreateCloudHostInput` 已有 `containerKey?: string \| null`，`validateInput` 已 trim 并将空串归一为 `null` | `servers/agent-api/src/graphql/resolvers/cloud-host.ts:239-257`；`services/cloud-host/shared.ts:65-75`；`services/cloud-host/lifecycle.ts:183-197` | 仅需在 resolver args 类型加入字段并原样透传（D1）；服务层输入/校验不新增字段 |
| F2 | `createLocked` 仅在 `requestedContainerKey && !containerWorkload` 时拒绝并记日志；未显式传入时跳过拦截并构造 fallback 快照（`containerWorkloadId:null`、`containerKey:target`、`containerDisplayName: target===ubuntu?'Ubuntu':target`、`containerImage:null`） | `servers/agent-api/src/services/cloud-host/lifecycle.ts:257-276` | 重构为解析后目标镜像统一判定：未命中可见记录时再做无可见性存在性查询，区分「存在但隐藏（拒绝）」与「默认未显式 + 未播种（兼容）」（D2/D3/D4） |
| F3 | `CloudWorkloadCatalog.findContainerByKey(containerKey, tenantId, { skipVisibility?: boolean })` 已原生支持跳过 `visibleFilter`；`resolveWorkloadContainerKeyMap` 已按依赖图解析直接/传递容器 slug 并对环/缺失容错；`HarnessWorkload.id` 来自 `cloudworkloads._id` | `servers/agent-api/src/services/cloud-workload-catalog.ts:43-77, 115-126`；`services/cloud-workload-reader.ts:62-100` | 直接复用这两个既有能力，不新增目录方法/映射函数（上游待确认 #2；D2/D5） |
| F4 | `getCapabilities` 当前仅并行读取可见 Harness 与可见容器，Harness 选项仅组装 `harnessKey/displayName/source/available`，未读取全量目录也未组装 `containerKey`；`CloudHostHarnessOption` 类型无 `containerKey` | `servers/agent-api/src/services/cloud-host/lifecycle.ts:88-131`；`services/cloud-host/shared.ts:100-105` | 增加 `listAllUnfiltered()` 到同一 `Promise.all` 并调用 `resolveWorkloadContainerKeyMap`；更新 shared 类型与契约/schema（D5） |
| F5 | 契约 `CloudHostHarnessOption` 与运行时 schema 均无 `containerKey`；现有 `cloud-host.test.ts` 的 `COMPARED_DEFINITIONS` 已包含 `CloudHostHarnessOption`/`CreateCloudHostInput`/`CloudHostCapabilities` | `contracts/cloud-host.graphql:35-42`；`servers/agent-api/src/graphql/schemas/cloud-host.ts:14-19`；`schemas/cloud-host.test.ts:17-32` | 先改契约触发双写守卫 RED，再同步运行时 schema；无需新建契约守卫框架 |
| F6 | `visibleFilter(tenantId)` 对空/缺省 tenant 返回空集合；`findContainerByKey(target, null, {skipVisibility:true})` 可区分「记录存在但不可见」与「记录完全不存在」 | `servers/agent-api/src/services/workload-visibility.ts:41-57`；`cloud-workload-catalog.ts:115-126` | 拒绝路径复用日志 `logVisibilityDenied('create_cloud_host', ownerTenantId, 'not_visible', { containerKey, explicit })`；只在默认未显式且存在性查询为空时走兼容（D3） |
| F7 | 既有错误白名单前缀已包含 `container image is not available:`、`workload is incompatible with selected container:`、`harness is not available:`；未命中白名单收敛 `internal error` | `servers/agent-api/src/services/cloud-host/presenter.ts:124-159` | 不新增/修改错误白名单，不新增错误码；文案逐字遵循提案 §3.3 |
| F8 | 创建编排 `resolveWorkloadPlan` 已按 `selectedContainerKey` 校验 Harness/工作负载兼容并展开计划剥离 container 节点；快照写入 `CloudHost.create` 与 `startHarness` 透传逻辑已存在于 `...containerSnapshot` 与 `image`/`containerKey` 组装 | `lifecycle.ts:269-295, 371-391, 406-427, 588-625`；`cloud-host-workload-plan.ts` | 不改兼容校验/计划/载荷结构；仅确保 `containerSnapshot` 在可见 NixOS 时取 NixOS 记录、历史回落时 image 不下发 |
| F9 | 现有 resolver 单测对 `createCloudHost` 未传 `containerKey` 使用精确 `toHaveBeenCalledWith` 断言，若无条件添加 `containerKey: undefined` 会破坏既有断言 | `servers/agent-api/src/graphql/resolvers/cloud-host.test.ts:197-216` | resolver 采用条件展开仅在非 `undefined` 时传字段；新增透传测试（D1） |
| F10 | 弹窗已有 `containerOptions` 单选与预装工作负载按 `effectiveContainerKey` 过滤/清理逻辑，但 `effectiveContainerKey = selectedContainerKey \|\| defaultContainerKey` 且仅 `open` 变化时初始化选中，异步能力到达/可见项变化会残留失效选中；`supportedHarnesses = harnessOptions` 未按镜像过滤；工作负载清理无提示；错误文案映射已具备两个前缀 | `apps/agent-web/src/components/cloud-host/NewCloudHostDialog.tsx:148-169, 255-299, 306-309, 422-445, 522-558, 72-98`；`hooks/useCloudHostProvisioning.ts:45-80` | 需实现有效镜像派生回落、Harness 过滤、Harness/工作负载清理提示与文案更新；`useCloudHostProvisioning` 无需改（D6/D7/D8/D9） |
| F11 | 前端手写 `CloudHostHarnessOptionData` 无 `containerKey`，`CLOUD_HOST_CAPABILITIES` 未查询该字段；生成物 `schema.ts`/`operations.ts` 由 codegen 从契约生成且 `graphql:codegen`/`graphql:check` 可用 | `apps/agent-web/src/graphql/queries.ts:584-601`；`graphql/types.ts:120-127`；`apps/agent-web/codegen.ts` | 先改 queries/types，再运行 codegen 提交生成物；`graphql:check`/`build` 作为 L1 门禁 |
| F12 | 既有前端单测/浏览器测试夹具默认 `capabilities` 不含 `containerOptions`，`defaultCatalog` 项不含 `containerKey`，依赖 `containerOptions.length === 0` 的短路不过滤工作负载 | `apps/agent-web/src/components/cloud-host/__tests__/NewCloudHostDialog.test.tsx:130-170, 360-460`；`NewCloudHostDialog.browser.test.tsx:105-125` | Harness 过滤/清理必须与工作负载同样在 `containerOptions` 为空时短路，保留既有夹具与断言（上游待确认 #3；D6） |
| F13 | 既有契约错误文案已定义 `container image is not available: <key>` / `workload is incompatible with selected container: <name>`；前端现有映射 `workload...` 为「所选工作负载与当前基础镜像不兼容，请重新选择」，既有测试未断言该文案 | `NewCloudHostDialog.tsx:85-90`；测试检索无旧文案断言 | 更新映射为同时覆盖 Harness 的中文提示并新增测试（上游待确认 #4；D9） |
| F14 | `cloud-controller` `POST /internal/containers` 与 `CloudContainer` 已支持 `image`/`containerKey` 并落库；`cloud-host-wake-service` 复用 `host.containerImage`/`containerKey`；GitHub 预设路由/运行期安装兼容拦截均已按容器镜像工作（20261230 基线） | `servers/cloud-controller` 既有实现；`agents-api` `cloud-host-wake-service.ts`、`cloud-host-github-service.ts`、`cloud-host-workload-service.ts` | 以上子项目/文件零改动；仅回归验证 |
| F15 | 上游提案已同步领域模型：`40-云资源与Harness/00` 核心不变量 #20、对外契约表与口径陷阱 #25；`01-聚合与实体.md` `CloudHostHarnessOption` 派生读模型与 `containerKey` 解析口径 | `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md:235, 241, 290`；`01-聚合与实体.md:68` | 与实现口径一致，本节点不再修改领域模型语义；实现期若发现代码事实不符再回写 |
| F16 | 既有 admin-api 契约/服务支持创建自定义 `CONTAINER`/`HARNESS`/`STANDARD` 工作负载、设置依赖与可见性，内置容器允许管理员更新 `visibility/visibleTenantIds/displayName/containerImage`，因此 API 集成测试可经 admin GraphQL 构建真实依赖图夹具；`ubuntu-container`/`nixos-container` 由迁移 028 播种 | `contracts/admin-cloud-workload.graphql:24-34, 138-186`；`servers/admin-api/src/services/cloud-workload.ts:760-870` | `tests/api` 用 admin API 建自定义夹具；内置镜像可见性与未播种模拟用受控 DB/管理员接口并 `finally` 恢复（D11） |

### 8.2 计划期裁决

| # | 裁决 | 理由 |
|---|---|---|
| D1 | resolver 仅在 `args.input.containerKey !== undefined` 时以 `containerKey: args.input.containerKey` 透传；不 trim、不补默认、不做可见性判断；`null`/字符串原样进入服务层，服务层 `validateInput` 统一归一 | 提案 §5.2.1；保持既有精确断言零破坏（F9）且缺省/显式语义由编排单点裁决 |
| D2 | 存在性判断复用现有 `catalog.findContainerByKey(targetContainerKey, null, { skipVisibility: true })`，不新增 `CloudWorkloadCatalog` 方法或独立查询模型；`targetContainerKey` 统一为 `requestedContainerKey ?? DEFAULT_CONTAINER_KEY`（已在 `validateInput` trim/归一） | 上游待确认 #2；F3 已验证原生支持；保持目录单一查询口径 |
| D3 | 显式与缺省两种「存在但不可见」以及「显式指定但不存在」均统一记录 `logVisibilityDenied('create_cloud_host', ownerTenantId, 'not_visible', { containerKey: targetContainerKey, explicit: Boolean(requestedContainerKey) })` 并抛 `container image is not available: <target>`；未显式指定默认镜像且记录不存在时记录 info 事件 `container_catalog_not_seeded`（含 `entryPoint`/`containerKey`），不记安全拒绝日志，不抛错 | 上游待确认 #1；统一显式/隐式拒绝可观测口径与提案 §8.3；同时区分历史兼容（非越权） |
| D4 | 历史兼容回落快照固定 `{ containerWorkloadId: null, containerKey: 'ubuntu-container', containerDisplayName: 'Ubuntu', containerImage: null }`；`startHarness` 不传 `image`（沿用既有条件展开），由 `cloud-controller` 回落控制面默认镜像；显式 `ubuntu-container` 但记录不存在不享受回落 | 提案 §4.1 判定矩阵；保持既有历史无快照/旧控制面兼容语义 |
| D5 | 能力目录 `getCapabilities` 在一次 `Promise.all` 中并行读取可见 Harness、可见容器与全量目录；全量目录只读一次并用 `resolveWorkloadContainerKeyMap` 解析，可见 Harness 选项挂载 `containerKey: map.get(workload.id) ?? null`；不缓存派生映射、不改变异常兜底（目录读失败仍返回空能力列表） | 提案 §5.2.3 / §4.2；避免 N+1 与陈旧过滤；代码事实 F3/F4 |
| D6 | 前端 Harness 过滤与工作负载保持同一短路策略：`containerOptions.length === 0` 时不过滤（返回全部可见 Harness），且提交不携带 `containerKey`；非空时通用判定 `containerKey == null \|\| containerKey === ''` 恒兼容，否则仅匹配 `effectiveContainerKey` | 上游待确认 #3；兼容既有旧夹具/未播种环境（F12）与提案 §5.2.4 |
| D7 | 前端 `effectiveContainerKey` 必须由当前 `containerOptions` 校验后派生：若 `selectedContainerKey` 不在可见项内则回落 `defaultContainerKey`（`isDefault` 优先，否则第一个可见项，最后兜底 `ubuntu-container`）；异步能力到达或可见项变化同样成立，保证「仅一个可见则选中该项」与 catalog 变量/提交值一致 | 上游待确认 #3；修复 `open` 时初始化残留失效值；PRD §3.4 |
| D8 | 切换基础镜像导致已选 Harness/工作负载被移除时，在对应区域展示非阻断 `role="status"` 提示（Harness：「已移除与当前基础镜像不兼容的 Harness 工具」；工作负载：「已移除与当前基础镜像不兼容的预装工作负载」），`text-xs text-muted-foreground break-words`（≥12px）；提示随弹窗打开重置，不阻断提交、不重置其他表单字段；切回原镜像仅恢复列表不恢复勾选 | PRD 功能点 3 / §3.5；提案 §5.2.4；UI 规范 |
| D9 | 前端 `workload is incompatible with selected container:` 中文映射更新为「所选工作负载或 Harness 与当前基础镜像不兼容，请重新选择」；`container image is not available:` 保持既有中文提示；不新增前端预判拦截，最终以服务端错误为准 | 上游待确认 #4；Harness 兼容校验复用同一错误前缀，既有测试无旧文案断言（F13）；提案 §5.2.4 |
| D10 | 不修改 `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`；无数据库/缓存/迁移/事件/环境变量变更 | 提案 §1.3 / §4 / §6.2；最小修复边界 |
| D11 | 后端 API 集成新增独立文件 `tests/api/src/agent-api/cloud-host-container-selection.test.ts` + `cloud-host-container-selection-support.ts`，不修改既有 API 测试文件（除共享 helper 复用）；夹具通过 admin GraphQL 创建自定义容器/Harness/工作负载，内置 `ubuntu-container`/`nixos-container` 可见性与未播种状态通过受控 DB/admin 修改并在 `finally` 精确恢复，仅测试兼容场景且代码注释原因 | 对齐 `tests/api/AGENTS.md` 与既有 `harness-workload-visibility.test.ts` 模式；避免污染共享全局状态；独立 spec 可执行 |
| D12 | 发布顺序 `agent-api` → `agent-web`，回滚顺序反向；不做双版本前端字段兼容探测（新前端必须连新后端） | 新前端查询新增可空字段；旧后端无该字段会导致能力查询错误；旧前端不查新字段可兼容新后端（§7.1/§7.2） |
| D13 | 可观测仅新增结构化日志调用口径（拒绝 warn 带 `explicit`、兼容 info `container_catalog_not_seeded`），不新增指标/告警规则/日志字段契约/env；沿用 `cloudhost.create` span 与既有脱敏 | 提案 §8.3；`common-rules.md` 日志规范；§7.3 监控口径 |
| D14 | 不新增 `tests/e2e`/不扩大 `@smoke`；前端 UI 行为归 L2 unit/browser，后端分支/多租户/DB 归 L3 API；上游 PRD/提案/领域模型语义不被本节点改动，仅新增实现方案与 API spec | `frontend-testing-architecture.md` §6；提案 §9；本节点职责 |

## 9. 验收 checklist

- [ ] **A1 / G1 入参透传**：Resolver 单测证明 `containerKey`（字符串/`null`/缺省）原样进入 `cloudHostService.create`，未传不增键；`T-AG-R1`、`T-AG-SC1` 通过。
- [ ] **A2 / G1 端到端 NixOS 创建**：显式 `nixos-container` + NixOS 工作负载创建成功；显式 `nixos-container` 不选工作负载仍生成 NixOS 快照/容器镜像不回落 Ubuntu；`T-AG-CR1`、`API-CH-CS2/CS3` 通过。
- [ ] **A3 / G2 缺省可见性统一校验**：`ubuntu-container` 存在但隐藏时未传 `containerKey` 被拒 `container image is not available: ubuntu-container` 且零扣费/零残留；显式隐藏或不存在镜像统一同文案不泄露存在性；`T-AG-CR2/CR3/CR4`、`API-CH-CS4/CS5/CS6` 通过。
- [ ] **A4 / G2 未播种历史兼容**：默认记录不存在且未显式指定 → 按历史默认快照成功；显式指定未播种镜像仍拒绝；`T-AG-CR5`、`API-CH-CS7` 通过。
- [ ] **A5 / G3 能力目录派生字段**：`CloudHostHarnessOption.containerKey: String` 契约与运行时 schema 同步；通用 Harness 返回 `null`、绑定 Harness 返回直接/传递依赖容器 slug；隐藏 Harness 不返回、隐藏依赖 slug 仍透出、无 N+1；`T-AG-CAP0/CAP1/CAP2`、`API-CH-CS1` 通过。
- [ ] **A6 / G4 前台联动与清理**：弹窗按所选基础镜像过滤 Harness 与工作负载；通用 Harness 恒展示；切换镜像清理不兼容已选项并显示提示；提交不含被移除项；切回不自动勾选；不重置其他输入；空 `containerOptions` 短路与异步默认选中校准成立；`T-WEB-CS1~CS5`、`T-WEB-CS6` 通过。
- [ ] **A7 / G4 服务端最终裁决**：不兼容 Harness/工作负载组合返回既有 `workload is incompatible with selected container:` 文案并拒绝；隐藏/不存在 Harness 返回 `harness is not available:`；多租户可见性隔离与未登录 `Not authenticated` 保持；`T-AG-CR6`、`API-CH-CS8/CS9` 通过。
- [ ] **A8 / G5 零迁移与回归**：无新增/修改集合、字段、索引、迁移、缓存键、事件或环境变量；领域模型文档口径与实现一致；历史无快照读取回退 Ubuntu、历史 NixOS 快照保留、休眠唤醒/GitHub 设置/运行期安装无回归；`API-CH-CS10`、`REG-1` 通过。
- [ ] **构建与门禁**：`agent-api` test/build、`agent-web` `graphql:check`/`lint`/`build`/`test:unit`/`test:browser`、`admin-api`/`controller-api`/`cloud-controller`/`agent-controller` 零改动构建回归、`tests/api` 串行全量全绿；无 `console.*` 或日志脱敏违规；上线单 §7 核对完成。
- [ ] **范围纪律**：`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`deploy`、`aspire`、迁移目录、`tests/e2e` 零 diff；无新依赖；上游 PRD/提案/领域模型语义未被本节点改动；本实现方案与独立 API spec 已提交同一分支。

## 10. 相关文档与命令参考

- 产品方案：[[../../product/draft/20270102-cloud-host-container-selection.md]]
- 技术提案：[[../proposals/20270102-fix-cloud-host-container-selection.md]]
- 独立 API 集成测试 spec：[[20270102-fix-cloud-host-container-selection-api-spec.md]]
- 领域模型：[[../../knowledges/domain/40-云资源与Harness/00-上下文概览.md]]、[[../../knowledges/domain/40-云资源与Harness/01-聚合与实体.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]、[[../frontend-testing-architecture.md]]
- 基线实现方案：[[20261230-feat-worker-image-selection.md]]

```bash
# 单元与构建
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 后端零改动构建回归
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
