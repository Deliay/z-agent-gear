---
description: 云容器基础镜像展示与工作负载依赖体验修复（Issue #974）后端 API 集成测试 spec——范围、Aspire 测试环境与串行纪律、管理员构建可见/隐藏/租户专属/已删除依赖与借宿夹具、API-CHD-1~API-CHD-7 用例清单与逐项断言、失败判定；覆盖创建期目录与运行期列表的 dependsOnWorkloads 顺序/展示名/容器剔除/隐藏与删除不泄露、dependsOnWorkloadIds 兼容保留、多租户与未登录隔离、createCloudHost/myCloudHosts/controllers.cloudHost 的基础镜像快照字段与历史回退 Ubuntu、管理员改名不影响既有快照
type: Permanent
tags: [云容器, 基础镜像, 工作负载, 依赖读模型, 可见性, API, 契约回归, 测试Spec]
---

# 云容器基础镜像展示与工作负载依赖体验修复 - API 集成测试 Spec（spec-cloud-host-image-display-and-dependency-api）

**功能名称**：云容器基础镜像展示与工作负载依赖体验修复（Issue #974）
**关联 PRD**：[[../../product/draft/20270102-cloud-host-image-display-and-dependency.md]]
**关联实现计划**：[[20270102-feat-cloud-host-image-display-and-dependency.md]]
**关联技术提案**：[[../proposals/20270102-feat-cloud-host-image-display-and-dependency.md]]
**关联 Issue**：[Deliay/z-agent-gear#974](https://github.com/Deliay/z-agent-gear/issues/974)
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-cloud-host-image-display-and-dependency`
**领域模型影响**：无新增领域模型变更；本 spec 验证的 `CloudHostWorkloadItem.dependsOnWorkloads` 派生读模型（`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`）与 `CloudHost` 基础镜像展示/快照口径（同文件及 `00-上下文概览.md`）均已由技术提案同步。

> 本 spec 是 [[20270102-feat-cloud-host-image-display-and-dependency.md]] §3.5/§5 引用的**可独立执行交付物**。用例在 `tests/api/src/agent-api/cloud-host-workload-dependency.test.ts` 落地（新增文件），夹具与 helper 收敛在 `tests/api/src/agent-api/cloud-host-workload-dependency-support.ts`。
>
> **被测产品范围**：仅 `servers/agent-api` 的 `cloudHostWorkloadCatalog` / `cloudHostWorkloads` / `createCloudHost` / `myCloudHosts` / `controllers.cloudHost` 读取链路与 `cloudhosts`/`cloudworkloads` 既有数据口径；不包含前端依赖行/弹窗切换提示/基础镜像徽标渲染（由 `agent-web` L2 unit/browser 覆盖）、不包含 admin-api 工作负载 CRUD 自身规则（仅使用既有 admin GraphQL 构造夹具）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 |
|---|---|---|
| 创建期工作负载目录依赖可读名称：`cloudHostWorkloadCatalog(containerKey)` 返回 `CloudHostWorkloadItem.dependsOnWorkloads`（元素 `{workloadId,name,displayName,workloadKind}`），按 `dependsOnWorkloadIds` 顺序，剔除 `CONTAINER`，可见 STANDARD/HARNESS 名称可读，`dependsOnWorkloadIds` 兼容原样 | GraphQL `cloudHostWorkloadCatalog`；MongoDB `cloudworkloads` | API-CHD-1、API-CHD-2、API-CHD-3、API-CHD-5 |
| 依赖可见性/删除不泄露：隐藏依赖、仅对某租户可见的隐藏依赖、已删除依赖不出现在 `dependsOnWorkloads`；隐藏/删除名称与 ID 不通过该派生字段泄露；不可见父工作负载本身不出现在其他租户目录；`dependsOnWorkloadIds` 兼容字段保留原始 ID | GraphQL `cloudHostWorkloadCatalog`；MongoDB `cloudworkloads`；admin GraphQL `adminCreateCloudWorkload`/`adminUpdateCloudWorkload`/`adminDeleteCloudWorkload` | API-CHD-2、API-CHD-3、API-CHD-5 |
| 运行期云容器工作负载列表依赖可读名称：`cloudHostWorkloads(controllerId)` 返回与当前宿主基础镜像兼容的可见目录 ∪ 已安装项，`dependsOnWorkloads` 与目录派生同口径（剔除容器/隐藏/删除依赖），不返回容器镜像类工作负载项 | GraphQL `cloudHostWorkloads` / `createCloudHost`；MongoDB `cloudhosts`、`cloudworkloads` | API-CHD-4 |
| 鉴权与多租户隔离：未登录查询 `cloudHostWorkloadCatalog`/`cloudHostWorkloads` 返回 `Not authenticated`；跨用户访问他人 `controllerId` 返回 `Cloud host not found`；隐藏/租户专属依赖与父项不泄露给名单外租户 | GraphQL `cloudHostWorkloadCatalog` / `cloudHostWorkloads` | API-CHD-5 |
| 云容器基础镜像快照字段：`createCloudHost` 响应、`myCloudHosts`、`controllers.cloudHost` 返回 `containerKey`/`containerDisplayName`；历史无快照行读侧回退 `ubuntu-container`/`Ubuntu`；管理员后续修改基础镜像展示名不影响已创建云容器快照展示名 | GraphQL `createCloudHost` / `myCloudHosts` / `controllers`；MongoDB `cloudhosts`；受控历史行夹具 | API-CHD-6、API-CHD-7 |
| 契约与静态守卫：`CloudHostWorkloadDependency`、`CloudHostWorkloadItem.dependsOnWorkloads` 契约/运行时 schema 一致，`dependsOnWorkloadIds` 保留，`CloudHost.containerKey/containerDisplayName` 定义不变；前端操作字段与生成物静态核对 | 单测 `T-AG-SC1/SC2` + 本文档 §5.1 静态核查 | 静态守卫项（见 §5.1） |

### 1.2 不在本 spec 范围

- **前端界面与交互**：新建云容器弹窗过滤/显式切换清理/被移除名称提示/快速切换元数据缓存、工作负载设置依赖行与基础镜像徽标渲染、侧边栏卡片布局与溢出由 `agent-web` unit/browser 覆盖（T-WEB-DEP*/CS*/BADGE*），本 spec 不通过浏览器测试 UI。
- **纯函数/单测边界**：派生 helper 顺序/displayName 空值回落/隐藏与已安装项映射/`listCatalog` 过滤前集合/合成已删除项 `dependsOnWorkloads: []`/目录查询次数/MCP `workload_list` JSON 透传由 `agent-api` 单元测试（T-AG-DEP*）直接覆盖；本 spec 只验证真实 API/DB 可观察结果，不 mock 服务内部依赖。
- **新增数据模型/迁移/索引/缓存/环境变量**：本需求零 schema/索引/迁移/缓存/日志契约/env 变更，不测试不存在的迁移或新 env；不验证真实 K8s 镜像拉起（Aspire 通常 `K8S_ENABLED=false`，仅验证到 `STARTING` 快照与响应字段）。
- **既有 #970 完整矩阵**：镜像可见性校验、未播种历史兼容、不兼容组合拒绝等完整矩阵已由 `cloud-host-container-selection.test.ts` 覆盖并回归执行；本 spec 只验证与 Issue #974 直接相关的创建响应/历史快照字段，不重复扩写 #970 全矩阵。
- **管理员后台规则**：不验证 `adminCreateCloudWorkload`/`adminUpdateCloudWorkload` 自身校验规则，仅使用其构造夹具。
- **全栈 E2E / 人工验收**：不新增 `tests/e2e`；恢复内置镜像配置与真实管理员改名后的线上冒烟属上线单人工步骤（见实现方案 §7）。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

```bash
# 1) 静态契约/范围守卫（无需服务）
grep -n -A12 "type CloudHostWorkloadDependency" contracts/cloud-host.graphql servers/agent-api/src/graphql/schemas/cloud-host.ts
grep -n -A15 "type CloudHostWorkloadItem" contracts/cloud-host.graphql servers/agent-api/src/graphql/schemas/cloud-host.ts
grep -n "dependsOnWorkloads\|dependsOnWorkloads {" apps/agent-web/src/graphql/queries.ts apps/agent-web/src/graphql/generated/operations.ts
grep -n -A14 "mutation CreateCloudHost" apps/agent-web/src/graphql/mutations.ts
# 期望：契约与 schema 均含 CloudHostWorkloadDependency 四字段与 dependsOnWorkloads: [CloudHostWorkloadDependency!]!；
#       dependsOnWorkloadIds 保留；queries 两个工作负载查询选 dependsOnWorkloads 子字段；
#       CREATE_CLOUD_HOST 选 containerKey / containerDisplayName

# 2) 仅 Aspire 编排服务（默认配置；端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe admin-api
aspire describe controller-api

# 3) 注入 tests/api 环境变量后串行执行（示例端口按 aspire describe 替换）
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongo uri with tlsAllowInvalidCertificates=true> \
HARNESS_ENABLED=true \
ADMIN_INITIAL_PASSWORD=<admin initial password> \
pnpm --dir tests/api test
# 或按 vitest 文件过滤仅跑 cloud-host-workload-dependency.test.ts（仍须串行且服务已就绪）
```

- **门控口径**：套件使用 `describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)`；缺少 `HARNESS_ENABLED=true` 或 `MONGODB_URI` 时整套显式跳过并在标题标注原因，环境齐全时必须执行全部核心用例，不得以 skip 规避断言。
- **服务配置不变**：不新增测试开关、不修改 Aspire/agent-api 启动参数、不新增生产 env；`HARNESS_ENABLED=true` 为既有云容器测试套件约定。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | `agent-api` GraphQL 地址（默认 `http://localhost:10001/graphql`），用于工作负载目录/运行期列表/创建/读取断言 |
| `ADMIN_API_URL` | 必需 | `admin-api` GraphQL 地址（默认 `http://localhost:10003/graphql`），用于构建可见/隐藏/租户专属自定义负载与修改/删除夹具 |
| `ADMIN_INITIAL_PASSWORD` | 首次运行必需 | 既有 `ensureAdminLogin` 归一化管理员密码所需；与既有 `tests/api` admin 套件同源 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 经内部开户端点创建测试用户/租户；`fundFrontUser` 真实充值链路使用 |
| `MONGODB_URI` | **核心用例必需** | DB 断言（`cloudhosts`/`cloudworkloads`/`cloudcontainers`）与受控历史云容器行夹具；Aspire 自签 TLS 按既有指引追加 `tlsAllowInvalidCertificates=true` |
| `HARNESS_ENABLED` | **必需（置 `true`）** | 启用云容器目录与创建套件；未置 true 时套件显式跳过 |
| `REDIS_URL` | 可选（Aspire 默认） | 创建互斥锁/既有缓存；`rediss://` 按既有指引注入 CA 或 `NODE_TLS_REJECT_UNAUTHORIZED=0`；本 spec 不直接断言 Redis |
| `CLOUD_CONTROLLER_URL` | 由 service 内部使用，测试进程无需直连 | 创建编排内部调用 `cloud-controller`；由 agent-api 运行配置指向 Aspire 服务 |
| 新增/修改/删除环境变量 | **无** | 不新增任何 env/Secret/端口/镜像配置；与实现方案 §7.4 一致 |

## 3. 数据准备（fixtures）

| # | 项 | 内容 | 约束/清理 |
|---|---|---|---|
| F1 | 独立用户/租户 | 每用例通过 `createFrontUser()` 创建独立个人租户；需要创建云容器的用例通过 `createFundedFrontUser()`（`fundFrontUser` 真实充值，默认 100 credits，足够多次创建）；tracker 记录 hostIds | 不跨用例共享需要创建的主机用户；创建成功的云容器在用例 `finally` 中 `stopCloudHost(id, force:true)` + `deleteCloudHost(id)`；失败场景断言零新增。必要时按受控 DB 清理残留 `cloudhosts`/`controllers`/`controllerkeys`/`billinginvoices` 并注释原因 |
| F2 | 内置基础镜像基线 | `beforeAll` 从 MongoDB `cloudworkloads` 按 `containerKey` 读取 `ubuntu-container`、`nixos-container` 文档（断言存在），捕获原始 `visibility`/`visibleTenantIds`/`containerKey`/`displayName`/`containerImage`；通过 `adminUpdateCloudWorkload` 归一为 `visibility:'PUBLIC', visibleTenantIds:[]` 以确保目录/创建基线确定；`afterAll` 按捕获值恢复（即使中途失败也恢复） | 套件内串行；任何临时隐藏/更新内置镜像只在 `try/finally` 内进行并恢复；本 spec 仅使用两内置镜像的 `_id`/`displayName`/`containerImage` 与 `containerKey`，不改其 `containerKey` |
| F3 | 自定义工作负载夹具 | 通过 admin GraphQL `adminCreateCloudWorkload` 创建：① `STANDARD`（`initScript:'echo ok'`，不得带 harness config/displayName；依赖按用例设置），可见性 `PUBLIC`/`HIDDEN` + `visibleTenantIds`；② `HARNESS`（`harnessKey` 唯一小写合法 slug，`displayName` 可设与 `name` 不同，`acpCommand:'qa-acp'`,`acpArgs:[]`,`initScript:'echo ok'`，`dependsOnWorkloadIds` 按需绑定，可见性同上）；③ `CONTAINER`（`containerKey` 唯一小写 slug，`containerImage` 唯一地址，`displayName` 可自定义，`visibility:'PUBLIC'`/`HIDDEN`）；统一用小写字母+短唯一后缀（`uniqueSuffix()` 取前若干字符）避免 name/key 超过约束 | 记录 id 并在 `afterAll` 逆序 `adminDeleteCloudWorkload` 删除；依赖图管理遵循 admin 约束（≤5、禁自依赖/环、最多 1 个 `container`）；不直写 `cloudworkloads` 正常业务行（除 F7 历史行） |
| F4 | 依赖关系夹具 | 按用例组合：父 `STANDARD` 依赖 `[可见 STANDARD, ubuntu 容器 id, 可见 HARNESS]` 验证顺序/容器剔除/displayName/kind；父 `STANDARD` 依赖隐藏 `STANDARD`（`visibility:'HIDDEN', visibleTenantIds:[]`）与租户专属隐藏 `STANDARD`（`visibleTenantIds:[userA.tenantId]`）；父 `STANDARD` 依赖临时 `STANDARD` 后由管理员 `adminDeleteCloudWorkload` 删除临时项验证已删除依赖省略；父 `STANDARD` 自身设 `HIDDEN` + `visibleTenantIds:[userA.tenantId]` 验证父项跨租户不泄露 | 全部经 admin GraphQL 建立，记录 id 统一清理；不手动修改 `dependsOnWorkloadIds` 业务字段（删除场景由 admin 删除后保留父行引用） |
| F5 | 运行期宿主与控制器 | 用 `createFundedFrontUser` 创建带可用 `cloudHostSpecs` 的用户；调用 `createCloudHost(containerKey:'nixos-container' 或 'ubuntu-container', harnessKeys:[], createDefaultSession:false)` 获取 `id`/`controllerId`；以该 `controllerId` 调 `cloudHostWorkloads`；需要运行期依赖时创建与宿主镜像兼容的可见 `STANDARD` 及依赖链 | 宿主机在 `finally` 中 `stopAndDeleteHost`；`K8S_ENABLED=false` 下只验证 `STARTING`/快照/列表读取，不等待 Running；若 `createCloudHost` 失败不得继续列表断言 |
| F6 | 受控历史云容器行（仅 API-CHD-6） | 复用/实现 `seedHistoricCloudHost(db, user, overrides)` 向 `cloudhosts` 插入一条历史无镜像快照行：含 `userId`/`tenantId` ObjectId、`name`、`harnessKeys:[]`、`harnessTypes:[]`、`status:'STOPPED'`、`controllerId`/`keyId` ObjectId、`resourceWorkspaceId: personalGlobalWorkspaceId(db,userId)`、`deletedAt:null`、`createDefaultSession:false`，且 `containerWorkloadId/containerKey/containerDisplayName/containerImage` 为 `null` 或缺失 | 仅回归读取回退；`finally` 按 `_id` 删除；不触发任何写业务路径；代码注释原因 |
| F7 | 受控自定义镜像快照/改名（仅 API-CHD-7） | 通过 F3 创建 `CONTAINER`（`containerKey:'cs-snap-<suffix>'`，`displayName:'Snapshot Image <suffix>'`，`containerImage` 唯一，`visibility:'PUBLIC'`）；创建云容器使用该 `containerKey`；随后通过 `adminUpdateCloudWorkload` 将该容器 `displayName` 改为 `'Renamed Image <suffix>'`（其余字段不变）并读取确认更新 | 仅验证既有快照口径；云容器在 `finally` 中 `stopAndDeleteHost`，自定义容器由 F3 统一在 `afterAll` 删除；不改内置镜像 |
| F8 | 断言用 DB 集合 | `cloudhosts`（`userId`/`tenantId` ObjectId；`containerKey`/`containerDisplayName`/`containerWorkloadId`/`containerImage`/`name`/`status`/`deletedAt`）、`cloudworkloads`（夹具与内置镜像行）；`billingaccounts`/`billinginvoices` 仅在需要零副作用断言时按既有 `cloud-host-container-selection-support.ts` 口径经 `billingaccounts._id` 关联，禁止 `{ownerType,ownerId}` 直查 `billinginvoices` | 只读断言既有集合；不新增集合/索引/迁移；受控修改仅 F2、F6、F7 并注释原因与恢复 |

> 数据准备纪律：不创建新的数据库集合/字段/索引/迁移；正常业务结果只经 GraphQL 产生；仅 F2/F6/F7 允许受控修改/直写并必须在代码注释说明原因与 `finally`/`afterAll` 恢复；不批量改历史数据、不执行 `syncIndexes`、不连接真实 K8s；失败断言不得留下隐藏/改名的内置镜像、临时工作负载或历史行。

## 4. 用例清单与断言

> 所有用例位于 `tests/api/src/agent-api/cloud-host-workload-dependency.test.ts`，helper 在 `cloud-host-workload-dependency-support.ts`。API 调用默认使用 `await` 逐条执行，避免并发修改共享夹具；用例建议 `30_000~60_000ms` 超时。所有自定义负载 `name`/`harnessKey`/`containerKey` 带唯一 suffix。GraphQL 查询均显式选择 `dependsOnWorkloads { workloadId name displayName workloadKind }` 与 `dependsOnWorkloadIds`（以及 `workloadKind`/`name`/`displayName`/`containerKey`）以便回归兼容字段。

### API-CHD-1：创建期目录返回可读依赖（顺序、displayName、kind、容器剔除、兼容字段原样）

- **前置**：F3 创建：
  - `depA`：STANDARD，`name:'cs-dep-a-<suffix>'`（展示名回退 name），`dependsOnWorkloadIds:[ubuntuId]` 可选或 `[]`；
  - `depB`：HARNESS，`harnessKey:'dpb<suffix>'`（合法小写 slug），`name:'cs-dep-b-name-<suffix>'`，`displayName:'Readable Dep B <suffix>'`，`dependsOnWorkloadIds:[]`；
  - `sharedDep`：STANDARD `name:'cs-shared-<suffix>'`，`dependsOnWorkloadIds:[]`；
  - `hiddenDep`：STANDARD `name:'cs-hidden-dep-<suffix>'`，`visibility:'HIDDEN', visibleTenantIds:[]`，`dependsOnWorkloadIds:[]`；
  - `parent`：STANDARD `name:'cs-parent-catalog-<suffix>'`，`dependsOnWorkloadIds:[depAId, ubuntuId, depBId, hiddenDepId, sharedDepId]`（5 项，仅 1 个 container；顺序即断言顺序）。
- **步骤**：以 `userA` token 查询：
  ```graphql
  query Catalog($containerKey: String) {
    cloudHostWorkloadCatalog(containerKey: $containerKey) {
      workloadId
      name
      displayName
      workloadKind
      containerKey
      dependsOnWorkloadIds
      dependsOnWorkloads { workloadId name displayName workloadKind }
    }
  }
  ```
  分别以 `containerKey:'ubuntu-container'` 查询（`parent` 通过 `ubuntuId` 直接依赖解析到 ubuntu 镜像，应出现在 Ubuntu 目录；`userA` 不显式传参也可但本用例指定过滤）。
- **断言**：
  - 无 GraphQL `errors`；结果中包含 `parent`；所有返回项的 `workloadKind` 均不为 `CONTAINER`（目录不返回容器镜像类负载）。
  - `parent.dependsOnWorkloadIds` **逐项等于** `[depAId, ubuntuId, depBId, hiddenDepId, sharedDepId]`（兼容字段原样保留含容器/隐藏 ID）。
  - `parent.dependsOnWorkloads` **逐项按顺序等于**：
    1. `{ workloadId: depAId, name: 'cs-dep-a-<suffix>', displayName: 'cs-dep-a-<suffix>', workloadKind: 'STANDARD' }`
    2. `{ workloadId: depBId, name: 'cs-dep-b-name-<suffix>', displayName: 'Readable Dep B <suffix>', workloadKind: 'HARNESS' }`
    3. `{ workloadId: sharedDepId, name: 'cs-shared-<suffix>', displayName: 'cs-shared-<suffix>', workloadKind: 'STANDARD' }`
    - 长度恰为 3；**不含** `ubuntuId`/container 节点，**不含** `hiddenDepId` 及隐藏名；不改变可见依赖原有相对顺序（`depA`、`depB`、`sharedDep`）。
  - `parent` 的 `containerKey` 为 `'ubuntu-container'`（依赖图派生不变）；`depB` 等任意项不会把 `CONTAINER` 作为 `dependsOnWorkloads` 元素泄露。
  - 对无依赖项（如 `depB`）`dependsOnWorkloads` 为 `[]`（非 null）。
- **对应验收**：G1 / PRD 功能点 1 验收 1/2/3/4/5；技术提案 §3.1.2 / §5.2.1；契约兼容要求。

### API-CHD-2：隐藏与租户专属依赖在派生字段省略，且不泄露名称/存在性；兼容字段保持原样

- **前置**：`userA`、`userB` 为独立租户；F3/F4 创建：
  - `hiddenStd`：STANDARD `name:'cs-hidden-std-<suffix>'`，`visibility:'HIDDEN', visibleTenantIds:[]`；
  - `tenantOnlyStd`：STANDARD `name:'cs-tenant-only-<suffix>'`，`visibility:'HIDDEN', visibleTenantIds:[userA.tenantId]`；
  - `parentPublic`：STANDARD `name:'cs-parent-vis-<suffix>'`，`visibility:'PUBLIC'`，`dependsOnWorkloadIds:[hiddenStdId, tenantOnlyStdId, ubuntuId]`；
  - `parentTenantHidden`：STANDARD `name:'cs-parent-tenant-hidden-<suffix>'`，`visibility:'HIDDEN', visibleTenantIds:[userA.tenantId]`，`dependsOnWorkloadIds:[ubuntuId]`。
- **步骤**：分别以 `userA`/`userB` token 查询 `cloudHostWorkloadCatalog`（不传 containerKey，查询字段同 API-CHD-1）。
- **断言**：
  - `userA` 结果中 `parentPublic.dependsOnWorkloads` 只包含 `tenantOnlyStd`（`tenantOnlyStdId`、名称 `cs-tenant-only-<suffix>`、`displayName` 同 name、`workloadKind:'STANDARD'`）；**不包含** `hiddenStdId`/`cs-hidden-std-<suffix>`；`parentTenantHidden` 出现在 userA 结果且依赖为 `[]`（container 剔除）。
  - `userB` 结果中 `parentPublic.dependsOnWorkloads` 为 `[]`（两个隐藏依赖均不可见）；`parentTenantHidden` 本体不在目录中（隐藏父项不暴露）；`hiddenStd`/`tenantOnlyStd` 本体也均不在目录中。
  - `userB` 响应全文（含 `dependsOnWorkloads`）不含 `cs-hidden-std-<suffix>`、`cs-tenant-only-<suffix>`、`cs-parent-tenant-hidden-<suffix>` 及对应 ID（验证不会通过派生名称泄露隐藏项）；`parentPublic.dependsOnWorkloads` 序列化不包含 `hiddenStdId`/`tenantOnlyStdId`。
  - 兼容字段验证：`parentPublic.dependsOnWorkloadIds` 在 `userA`/`userB` 两视图均原样等于 `[hiddenStdId, tenantOnlyStdId, ubuntuId]`（不因可见性过滤改变语义），契约 `dependsOnWorkloads` 才是展示口径。
  - 两用户查询均无 `errors`。
- **对应验收**：G1 / PRD 功能点 1 验收 4、§4.2 安全性；技术提案 §3.1.2 / §3.3；裁决 D1/D2/D3。

### API-CHD-3：已删除/缺失依赖在派生字段省略且不泄露名称与 ID

- **前置**：F3/F4：
  - `tempDep`：STANDARD `name:'cs-temp-dep-<suffix>'`，`visibility:'PUBLIC'`；
  - `parentDeleted`：STANDARD `name:'cs-parent-deleted-<suffix>'`，`visibility:'PUBLIC'`，`dependsOnWorkloadIds:[tempDepId, ubuntuId]`；
  - `keepDep`：STANDARD `name:'cs-keep-dep-<suffix>'`，`visibility:'PUBLIC'`；
  - 通过 `adminCreateCloudWorkload` 创建 `parentDeleted2` 依赖 `[tempDepId, keepDepId]`（便于验证“删除一个仍保留另一个”）；随后 admin `adminDeleteCloudWorkload(tempDepId)` 删除 `tempDep`（父行引用保留）。
- **步骤**：以 `userA` token 查询 `cloudHostWorkloadCatalog`（字段同 API-CHD-1）；检查 `parentDeleted`/`parentDeleted2` 条目；另查询 `cloudHostWorkloads`（若用户无云容器可仅先验证目录；运行期已删除依赖由 API-CHD-4 与单元测试补充）。
- **断言**：
  - 无 GraphQL `errors`；`parentDeleted`/`parentDeleted2` 仍在目录中（父项未被级联删除）。
  - `parentDeleted.dependsOnWorkloadIds` 仍等于 `[tempDepId, ubuntuId]`；`parentDeleted.dependsOnWorkloads` 为 `[]`（已删除依赖与容器依赖均省略）。
  - `parentDeleted2.dependsOnWorkloads` 恰为 1 项，仅 `keepDep`（顺序保留），**不含** `tempDepId` 或 `cs-temp-dep-<suffix>`；`JSON.stringify(dependsOnWorkloads)` 不含已删除名称与 ID。
  - 目录中不存在被删除的 `tempDep` 条目。
- **对应验收**：G1 / PRD 功能点 1 验收 4、§3.5「依赖项隐藏/已删除」；技术提案 §3.1.2 / §5.2.1。

### API-CHD-4：运行期 `cloudHostWorkloads` 返回同口径可读依赖（宿主兼容过滤 + 容器/隐藏/删除剔除）

- **前置**：`fundedUser`（F1）；F2 内置镜像可见；F3/F4 创建：
  - `nixosStd`：STANDARD `name:'cs-rt-nixos-<suffix>'`，`dependsOnWorkloadIds:[nixosId]`；
  - `visibleDep`：STANDARD `name:'cs-rt-dep-<suffix>'`，`dependsOnWorkloadIds:[nixosId]`；
  - `runtimeParent`：STANDARD `name:'cs-rt-parent-<suffix>'`，`dependsOnWorkloadIds:[visibleDepId, nixosId]`（与 NixOS 宿主兼容）；
  - `runtimeParentWithHidden`：STANDARD `name:'cs-rt-parent-hidden-<suffix>'`，`dependsOnWorkloadIds:[visibleDepId, hiddenStdId]`（`hiddenStd` 见 API-CHD-2 或本用例自建 `visibility:'HIDDEN'`）；
  - `ubuntuOnlyStd`：STANDARD `name:'cs-rt-ubuntu-<suffix>'`，`dependsOnWorkloadIds:[ubuntuId]`（不应出现在 NixOS 宿主运行期列表，除非已安装；本用例不安装）。
- **步骤**：先用 `fundedUser` 调 `createCloudHost`（`containerKey:'nixos-container'`、`harnessKeys:[]`、`createDefaultSession:false`，名称唯一），读取返回的 `id`、`controllerId`；成功后查询：
  ```graphql
  query RuntimeWorkloads($controllerId: ID!) {
    cloudHostWorkloads(controllerId: $controllerId) {
      workloadId
      name
      displayName
      workloadKind
      containerKey
      dependsOnWorkloadIds
      dependsOnWorkloads { workloadId name displayName workloadKind }
    }
  }
  ```
- **断言**：
  - 创建无 `errors`、响应 `status==='STARTING'` 且 `containerKey==='nixos-container'`；`cloudHostWorkloads` 无 `errors`。
  - 返回结构中不含任何 `workloadKind === 'CONTAINER'` 的条目；包含 `runtimeParent`、`runtimeParentWithHidden`、`visibleDep`、`nixosStd`；不包含 `ubuntuOnlyStd`（跨镜像不兼容且未安装）。
  - `runtimeParent.dependsOnWorkloadIds` 等于 `[visibleDepId, nixosId]`；`runtimeParent.dependsOnWorkloads` 等于单项 `{ workloadId: visibleDepId, name:'cs-rt-dep-<suffix>', displayName:'cs-rt-dep-<suffix>', workloadKind:'STANDARD' }`，不含 `nixosId`（container 剔除）。
  - `runtimeParentWithHidden.dependsOnWorkloads` 仅含 `visibleDep`，不含隐藏依赖 ID/名称。
  - 隐藏父项（如某 HIDDEN 负载）不出现在运行期列表（除非本机已安装；本用例不安装）；响应 `dependsOnWorkloads` 字段对无依赖项均为 `[]`。
- **对应验收**：G1 / PRD 功能点 1 验收 2/3/4、功能点 2 展示口径；技术提案 §3.1.2 / §3.3；运行期路径覆盖。

### API-CHD-5：未登录鉴权与跨租户/跨用户隔离

- **前置**：`userA`（`fundedUserA`，F1）、`userB` 为独立租户；F3 创建 `tenantHiddenParent`：STANDARD `name:'cs-auth-parent-<suffix>'`，`visibility:'HIDDEN', visibleTenantIds:[userA.tenantId]`，`dependsOnWorkloadIds:[ubuntuId]`；用例内由 `fundedUserA` 调用 `createCloudHost`（`containerKey:'nixos-container'`、`harnessKeys:[]`、`createDefaultSession:false`）创建宿主 `hostA` 并记录 `controllerA`，`finally` 中 `stopAndDeleteHost` 清理。
- **步骤**：
  1. 不携带 Authorization 调用 `cloudHostWorkloadCatalog`（查询 `dependsOnWorkloads`）与 `cloudHostWorkloads(controllerId: controllerA)`，记录错误。
  2. 以 `userA` token 查询 `cloudHostWorkloadCatalog`，断言条目 `tenantHiddenParent` 存在且 `dependsOnWorkloads` 为空（container 剔除）。
  3. 以 `userB` token 查询 `cloudHostWorkloadCatalog`，断言 `tenantHiddenParent` 不存在、响应全文不含其名称/ID。
  4. 以 `userB` token 调用 `cloudHostWorkloads(controllerId: controllerA)`（他人宿主），记录错误。
- **断言**：
  - 步骤 1 两次未认证调用的 error message 逐字 `Not authenticated`；无数据写入。
  - 步骤 2 `userA` 结果包含 `tenantHiddenParent`，`dependsOnWorkloads` 为 `[]`；不泄露 ubuntu 容器节点。
  - 步骤 3 `userB` 目录不包含 `tenantHiddenParent`，响应不含其 `name`/`_id`。
  - 步骤 4 `userB` 访问他人宿主错误 message 逐字 `Cloud host not found`（不泄露宿主/工作目录/依赖信息）；无目录数据或写入泄露。
- **对应验收**：G1 / PRD §3.5 隐藏、§4.2 安全性；技术提案 §3.3；鉴权边界回归。

### API-CHD-6：云容器创建响应/读取接口含基础镜像字段，历史无快照行读侧回退 Ubuntu

- **前置**：`fundedUser`（F1）；F2 内置镜像可见；F6 历史无快照行 `legacyHostId` 由 `seedHistoricCloudHost` 插入（归属 `fedUser` 本人，`deletedAt:null`）。
- **步骤**：
  1. 调用 `createCloudHost`，`input`：`{ name:'cs-snap-nixos-<suffix>', specId, containerKey:'nixos-container', harnessKeys:[], createDefaultSession:false }`，选择 `id controllerId status containerKey containerDisplayName`；读取 DB `cloudhosts` 行（按返回 id）。
  2. 调 `myCloudHosts` 查询 `{ id name status containerKey containerDisplayName }`，定位新宿主与历史 `legacyHostId`。
  3. 调 `controllers` 查询 `{ id type cloudHost { id containerKey containerDisplayName } }`，定位宿主对应云控制器。
  4. 清理新宿主（`finally` `stopAndDeleteHost`）；清理历史行（`finally` 按 `_id` 删除）。
- **断言**：
  - 步骤 1 无 `errors`；响应 `status==='STARTING'`、`containerKey==='nixos-container'`、`containerDisplayName === nixosDoc.displayName`；DB 行 `containerKey==='nixos-container'`、`containerDisplayName===nixosDoc.displayName`、`containerImage===nixosDoc.containerImage`、`containerWorkloadId===nixosDoc._id`（ObjectId 比较）。
  - 步骤 2 `myCloudHosts` 新宿主同字段一致；历史 `legacyHostId` 返回 `containerKey==='ubuntu-container'`、`containerDisplayName==='Ubuntu'`（读侧回退，不要求 DB 行被改写；可补充断言 DB 行仍为 null/缺失）。
  - 步骤 3 `controllers` 对应 `type==='cloud'` 项存在且 `cloudHost.containerKey/containerDisplayName` 与 `myCloudHosts` 一致（含历史若控制器不存在则仅验证历史行在 myCloudHosts 回退）。
  - 全程无 `errors`；响应不包含技术 slug 作为展示名（历史回退文案为 `Ubuntu`）。
- **对应验收**：G2 / PRD 功能点 2 验收 1/2/3/4；技术提案 §5.2.4 / §3.1；裁决 D5/D6。

### API-CHD-7：基础镜像展示名快照口径——管理员改名不影响已创建云容器

- **前置**：`fundedUser`；F2 内置镜像可见；F7 创建自定义容器 `customContainer`（`containerKey:'cs-snap-<suffix>'`，`displayName:'Snapshot Image <suffix>'`，`containerImage:'registry.example.com/cs-snap:<suffix>'`，`visibility:'PUBLIC'`）；获取 `specId`。
- **步骤**：
  1. 用 `fundedUser` 调用 `createCloudHost`，`input`：`{ name:'cs-snap-custom-<suffix>', specId, containerKey: customContainer.containerKey, harnessKeys:[], createDefaultSession:false }`；断言创建成功并记录 `id`/`controllerId`、`containerKey`、`containerDisplayName`。
  2. 管理员调用 `adminUpdateCloudWorkload` 将 `customContainer` 的 `displayName` 改为 `'Renamed Image <suffix>'`（保持 `containerKey`/`containerImage`/可见性等不变），读取管理端响应/DB 确认已改名。
  3. 以 `fundedUser` 调用 `myCloudHosts` 与 `controllers`（`cloudHost { id containerKey containerDisplayName }`），定位创建的宿主。
  4. `finally` 中 `stopAndDeleteHost` 清理宿主；自定义容器由 F3/F7 在 `afterAll` 删除。
- **断言**：
  - 步骤 1 响应及 DB 快照 `containerKey===customContainer.containerKey`、`containerDisplayName==='Snapshot Image <suffix>'`、`containerImage===customContainer.containerImage`。
  - 步骤 2 管理员改名成功（管理端返回/DB `displayName==='Renamed Image <suffix>'`）。
  - 步骤 3 `myCloudHosts` 与 `controllers.cloudHost` 中该宿主仍返回 `containerDisplayName==='Snapshot Image <suffix>'`（创建时快照，不随管理端最新展示名变化）；`containerKey` 仍为自定义 key；不出现 `Renamed Image <suffix>` 作为该宿主展示名。
- **对应验收**：G2 / PRD 功能点 2 验收 5；技术提案 §4.1 / §5.2.4；快照口径回归。

### 4.1 用例—验收映射速查

| 用例 | 覆盖验收/PRD 条目 |
|---|---|
| API-CHD-1 | `dependsOnWorkloads` 顺序/展示名/kind、容器剔除、兼容字段原样；PRD 功能点 1 验收 1~5 |
| API-CHD-2 | 隐藏/租户专属依赖省略与不泄露、隐藏父项不暴露、兼容字段原样；PRD §4.2 |
| API-CHD-3 | 已删除依赖省略且不泄露名称/ID、父项保留；PRD §3.5 |
| API-CHD-4 | 运行期 `cloudHostWorkloads` 派生、宿主兼容过滤、容器/隐藏剔除；PRD 功能点 1/2 |
| API-CHD-5 | 未登录 `Not authenticated`、跨租户目录隔离、跨用户 `Cloud host not found`；PRD §4.2 |
| API-CHD-6 | 创建响应/myCloudHosts/controllers 基础镜像字段、历史回退 Ubuntu；PRD 功能点 2 验收 1~4 |
| API-CHD-7 | 创建时展示名快照不随管理员改名变化；PRD 功能点 2 验收 5 |

## 5. 失败判定与执行纪律

### 5.1 通过判定

- 全部 `API-CHD-1~API-CHD-7` 在 `HARNESS_ENABLED=true` 且 `MONGODB_URI` 就绪时执行且断言全部通过；受环境门控仅允许整套在缺少 `HARNESS_ENABLED`/`MONGODB_URI` 时显式跳过并标注原因，环境齐全时核心 GraphQL/DB 断言不得跳过。
- 既有 `tests/api` 云容器相关套件（`cloud-host.test.ts`、`cloud-host-workload.test.ts`、`harness-workload-visibility.test.ts`、`cloud-host-container-selection.test.ts`、`cloud-host-spec.test.ts`、`cloud-host-billing-quote.test.ts`、`cloud-host-callback.test.ts`、`cloud-storage*.test.ts` 等）全量通过；`agent-api` 单测（含 `T-AG-SC1/SC2`、`T-AG-DEP1/2/3`）与 `agent-web` `T-WEB-DEP*/CS*/BADGE*`、`graphql:check`/`build`/`lint` 全绿。
- 静态守卫通过：`contracts/cloud-host.graphql` 与 `servers/agent-api/src/graphql/schemas/cloud-host.ts` 的 `CloudHostWorkloadDependency`（四字段非空）与 `CloudHostWorkloadItem.dependsOnWorkloads: [CloudHostWorkloadDependency!]!` 逐字一致，`dependsOnWorkloadIds` 保留；`CloudHost.containerKey`/`containerDisplayName` 既有定义不变；`apps/agent-web/src/graphql/queries.ts` 两个工作负载查询选择 `dependsOnWorkloads` 子字段、`mutations.ts` 的 `CREATE_CLOUD_HOST` 选择 `containerKey`/`containerDisplayName`；`generated/**` 由 codegen 生成并通过 `graphql:check`；无禁止路径（`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`deploy`、`aspire`、迁移目录、`tests/e2e`）diff。
- 所有受控夹具（F2 内置镜像可见性、F3/F4 自定义工作负载、F6 历史行、F7 自定义快照容器、F1 云容器）已精确清理/恢复，测试结束 DB 不残留临时工作负载、临时 `containerKey`、隐藏的内置镜像或历史行。

### 5.2 任一命中即失败（不变量）

1. `cloudHostWorkloadCatalog` 或 `cloudHostWorkloads` 返回的 `dependsOnWorkloads` 中出现 `workloadKind==='CONTAINER'` 的容器镜像依赖节点，或出现 `dependsOnWorkloadIds` 中原始 ID 作为名称/展示名。
2. `dependsOnWorkloads` 未按 `dependsOnWorkloadIds` 相对顺序返回，或 `displayName` 未使用目录展示名/空值未回落 `name`（如 HARNESS 自定义展示名丢失）。
3. 隐藏依赖、仅对其他租户可见的依赖或已删除/缺失依赖出现在 `dependsOnWorkloads`，或通过该字段泄露其名称/ID；隐藏父项泄露给名单外租户。
4. 兼容字段 `dependsOnWorkloadIds` 被过滤/改写，导致旧客户端兼容口径破坏。
5. `cloudHostWorkloads` 返回跨镜像不兼容项（未安装的 Ubuntu-only 项出现在 NixOS 宿主列表）或容器类 item；运行期与创建期派生口径不一致。
6. 未登录调用返回非 `Not authenticated`；用户 B 访问用户 A 宿主返回非 `Cloud host not found` 或泄露任何目录/宿主信息。
7. `createCloudHost` / `myCloudHosts` / `controllers.cloudHost` 缺失 `containerKey`/`containerDisplayName`，或历史无快照行未回退 `ubuntu-container`/`Ubuntu`，或管理员改名后已创建云容器的 `containerDisplayName` 被改写。
8. 既有 `tests/api` 云容器相关套件、`agent-api` 单测或 `agent-web` unit/browser/`graphql:check`/`build` 回归失败；通过删除/弱化既有断言或跳过核心用例规避失败。
9. 受控夹具未恢复（内置镜像可见性被改、临时工作负载/容器/历史行/云容器残留），或新增了不应有的迁移/字段/索引/缓存/env/`tests/e2e` 用例。
10. 前端代码仍回退渲染 `dependsOnWorkloadIds` 原始 ID、仍以通用 `useEffect` 差异驱动切换清理，或依赖/提示未按实现方案落点（由对应 unit/browser 测试拦截）。

### 5.3 执行纪律

- **仅 Aspire 编排**，禁止直接 Docker 命令；`tests/api` 强制串行，禁止与 `tests/e2e` 并行跑在同一套服务上；重跑按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。
- **夹具边界**：正常容器/Harness/工作负载/云容器结果经 GraphQL 真实路径产生；仅内置镜像可见性归一、历史无快照行、自定义镜像改名允许受控 DB/admin 修改并注释原因，所有临时状态必须 `try/finally`/`afterAll` 恢复并断言恢复成功。
- **失败处理**：若出现 RED，先核对 Aspire 服务/env/夹具恢复/内置镜像初始状态；若确认是真实实现或契约问题，按 TDD 先保留失败断言再最小修复实现，不得修改测试期望迎合错误实现；不得为通过而放宽可见性/不泄露/顺序/展示名断言。
- **可选静态守卫执行**：额外执行 `git diff --name-only origin/main` 核对改动范围仅限：`contracts/cloud-host.graphql`、`servers/agent-api` GraphQL schema/`cloud-host-workload-service` 与单测、`apps/agent-web` GraphQL 手写类型/查询/变更/生成物/相关组件与测试、`tests/api/src/agent-api/cloud-host-workload-dependency*.ts`、本实现方案与 API spec（以及上游已提交的 PRD/提案/领域模型/既有基线文档）；负向守卫：`servers/admin-api`/`servers/controller-api`/`servers/cloud-controller`/`packages/agent-controller`/`apps/admin-web`/`deploy`/`aspire`/迁移/新增 `tests/e2e` 零 diff（若出现即越界失败）。
