---
description: 云容器基础镜像创建、可见性校验与 Harness 联动修复（Issue #970）后端 API 集成测试 spec——范围、Aspire 测试环境与串行纪律、数据准备与内置镜像可见性/未播种受控夹具、API-CH-CS1~CS10 用例清单与逐项断言、失败判定；覆盖能力目录 Harness 派生 containerKey 与可见性、显式 NixOS 创建端到端、缺省 Ubuntu 兼容、隐藏默认镜像拒绝且零副作用、显式隐藏/不存在统一错误、未播种历史兼容、服务端 Harness/工作负载兼容拒绝、多租户/未登录隔离与历史无快照读取回归
type: Permanent
tags: [云容器, 基础镜像, Harness, 可见性, 兼容性, API, 契约回归, 测试Spec]
---

# 云容器基础镜像创建、可见性校验与 Harness 联动修复 - API 集成测试 Spec（spec-cloud-host-container-selection-api）

**功能名称**：云容器基础镜像创建、可见性校验与 Harness 联动修复（Issue #970）
**关联 PRD**：[[../../product/draft/20270102-cloud-host-container-selection.md]]
**关联实现计划**：[[20270102-fix-cloud-host-container-selection.md]]
**关联技术提案**：[[../proposals/20270102-fix-cloud-host-container-selection.md]]
**关联 Issue**：[Deliay/z-agent-gear#970](https://github.com/Deliay/z-agent-gear/issues/970)
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-cloud-host-container-selection`
**领域模型影响**：无新增领域模型变更；本 spec 验证的创建期目标镜像可见性统一校验、未播种历史兼容与 `CloudHostHarnessOption.containerKey` 派生字段口径均已由技术提案同步至 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（核心不变量 #20、对外契约表、口径陷阱 #25）与 `01-聚合与实体.md`（`CloudHostHarnessOption` 派生读模型）。

> 本 spec 是 [[20270102-fix-cloud-host-container-selection.md]] §3.5/§5 引用的**可独立执行交付物**。用例在 `tests/api/src/agent-api/cloud-host-container-selection.test.ts` 落地（新增文件），夹具与 helper 收敛在 `tests/api/src/agent-api/cloud-host-container-selection-support.ts`。
>
> **被测产品范围**：仅 `servers/agent-api` 的 `cloudHostCapabilities` / `createCloudHost` / 云容器读取链路与 `cloudhosts`/`cloudcontainers` 落库结果；不包含前端表单/弹窗交互（由 `agent-web` L2 unit/browser 覆盖）、不包含 admin-api `cloudworkloads` CRUD 自身规则（仅使用既有 admin GraphQL 构造夹具）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 |
|---|---|---|
| 能力目录 Harness 派生镜像归属：`cloudHostCapabilities.harnessOptions[].containerKey`（通用 `null`、直接/传递依赖绑定 slug、隐藏依赖 slug 保留）与既有 `harnessOptions` 可见性过滤、`supportedHarnesses` 投影、`containerOptions` 可见性 | GraphQL `cloudHostCapabilities`；MongoDB `cloudworkloads` | API-CH-CS1、API-CH-CS9 |
| 显式基础镜像创建：`createCloudHost(input.containerKey='nixos-container')` 端到端（含 NixOS 兼容工作负载与不选任何工作负载/空白 NixOS），响应/DB 快照/`cloudcontainers.image`+`containerKey`/workloadPlan 一致 | GraphQL `createCloudHost`；MongoDB `cloudhosts`、`cloudcontainers` | API-CH-CS2、API-CH-CS3 |
| 缺省基础镜像与旧客户端兼容：未传/`null`/空字符串按可见默认 `ubuntu-container` 创建；默认记录不存在（未播种）且未显式指定时历史兼容回落；显式未播种仍拒绝 | GraphQL `createCloudHost`；MongoDB `cloudhosts`、`cloudcontainers`；受控 DB 未播种模拟 | API-CH-CS4、API-CH-CS7 |
| 缺省绕过修复：`ubuntu-container` 存在但隐藏且当前租户不在可见名单时，未传 `containerKey` 被拒 `container image is not available: ubuntu-container`，零扣费/零容器/零 Controller/零 ControllerKey/零残留；显式指定隐藏镜像同样被拒且与不存在统一语义 | GraphQL `createCloudHost` / `myCloudHosts` / `myBillingInvoices` / `controllers` / `controllerKeys`；MongoDB `cloudhosts`、`billinginvoices`、`controllers`；受控管理员更新内置镜像可见性 | API-CH-CS5、API-CH-CS6 |
| 服务端兼容性最终裁决：目标基础镜像与所选 Harness/工作负载冲突时拒绝并返回既有逐字文案；通用 Harness + NixOS 工作负载/兼容绑定 Harness 成功创建 | GraphQL `createCloudHost`；MongoDB `cloudhosts`、`cloudcontainers` | API-CH-CS8 |
| 鉴权与多租户隔离：未登录 `Not authenticated`；隐藏容器仅对 `visibleTenantIds` 内租户可见可创建，名单外租户能力目录不可见、显式创建统一 `container image is not available:` 不泄露存在性；租户专属 Harness 隔离 | GraphQL `cloudHostCapabilities` / `createCloudHost`；MongoDB `cloudhosts`、`billinginvoices` | API-CH-CS9 |
| 存量读取回归：历史无镜像快照云容器读取回退 `ubuntu-container` / `Ubuntu`；历史有 NixOS 快照行保留原值 | GraphQL `myCloudHosts`；受控 DB 历史行夹具 | API-CH-CS10 |
| 契约/SDL 双写与静态守卫：`CloudHostHarnessOption.containerKey: String` 契约/运行时 schema 一致；GraphQL 生成物检查 | `servers/agent-api/src/graphql/schemas/cloud-host.test.ts`（单测层 `T-AG-SC1`）+ 本文档 §5 静态核查 | 静态守卫项（见 §5.1） |

### 1.2 不在本 spec 范围

- **前端弹窗/界面行为**：Harness 过滤与清理提示、异步能力加载默认选中校准、空 `containerOptions` 短路、窄视口无溢出、中文错误文案展示由 `agent-web` unit/browser 测试覆盖（T-WEB-CS1~CS6）；本 spec 不通过浏览器测试 UI。
- **纯函数/单测边界细节**：`resolveWorkloadContainerKeyMap` 环/缺失容错、`validateInput` trim、`logVisibilityDenied` 参数、`container_catalog_not_seeded` 调用、内部编排顺序等由 `agent-api` 单元测试（T-AG-*）直接覆盖；本 spec 只验证真实 API/DB 可观察结果，不 mock 服务内部依赖。
- **新增数据模型/迁移/索引/缓存/环境变量**：本需求零 schema/索引/迁移/缓存/env 变更，不测试不存在的迁移或新 env。
- **真实 K8s 镜像拉起/容器运行态**：Aspire 测试以 `HARNESS_ENABLED=true` 但通常 `K8S_ENABLED=false` 运行，只验证到 `STARTING` 快照、`cloudhosts` 字段、`cloudcontainers` 落库行与 `startHarness` 下发结果；不验证真实 NixOS 容器启动、Job 调度、镜像拉取与运行期安装。
- **休眠唤醒/GitHub 项目设置/运行期安装/会话 Harness 可用性**：本次不改其生产代码，由既有单元/API 回归套件覆盖；本 spec 只回归历史云容器读取回退（API-CH-CS10）。
- **全栈 E2E / 人工验收**：不新增 `tests/e2e` 用例；真实管理员配置与线上冒烟属上线单人工步骤（见实现方案 §7）。
- **上游文档修改**：不验证/不修改历史 PRD、提案与领域模型语义。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

```bash
# 1) 静态契约/范围守卫（无需服务）
grep -n -A8 "type CloudHostHarnessOption" contracts/cloud-host.graphql
grep -n -A8 "type CloudHostHarnessOption" servers/agent-api/src/graphql/schemas/cloud-host.ts
# 期望：两处均包含可空 `containerKey: String` 且逐字段一致；CreateCloudHostInput.containerKey 既有定义未变更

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
# 或按 vitest 文件过滤仅跑 cloud-host-container-selection.test.ts（仍须串行且服务已就绪）
```

- **门控口径**：套件使用 `describe.skipIf(!HARNESS_ENABLED || !HAS_MONGO)`；缺少 `HARNESS_ENABLED=true` 或 `MONGODB_URI` 时整套显式跳过并在标题标注原因，环境齐全时必须执行全部核心用例，不得以 skip 规避断言。
- **服务配置不变**：不新增测试开关、不修改 Aspire/agent-api 启动参数、不新增生产 env；`HARNESS_ENABLED=true` 为既有云容器测试套件约定。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | `agent-api` GraphQL 地址（默认 `http://localhost:10001/graphql`），用于能力查询、创建与读取断言 |
| `ADMIN_API_URL` | 必需 | `admin-api` GraphQL 地址（默认 `http://localhost:10003/graphql`），用于构建自定义容器/Harness/工作负载夹具及修改内置镜像可见性 |
| `ADMIN_INITIAL_PASSWORD` | 首次运行必需 | 既有 `ensureAdminLogin` 归一化管理员密码所需；与既有 `tests/api` admin 套件同源 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 经内部开户端点创建测试用户/租户；`fundFrontUser` 真实充值链路使用 |
| `MONGODB_URI` | **核心用例必需** | DB 断言（`cloudhosts`/`cloudcontainers`/`billinginvoices`/`cloudworkloads`）、受控内置镜像可见性与未播种夹具、历史行夹具；Aspire 自签 TLS 按既有指引追加 `tlsAllowInvalidCertificates=true` |
| `HARNESS_ENABLED` | **必需（置 `true`）** | 启用云容器创建与能力目录套件；未置 true 时套件显式跳过 |
| `REDIS_URL` | 可选（Aspire 默认） | 创建互斥锁/既有缓存；`rediss://` 按既有指引注入 CA 或 `NODE_TLS_REJECT_UNAUTHORIZED=0`；本 spec 不直接断言 Redis |
| `CLOUD_CONTROLLER_URL` | 由 service 内部使用，测试进程无需直连 | 创建编排内部调用 `cloud-controller`；由 agent-api 运行配置指向 Aspire 服务 |
| 新增/修改/删除环境变量 | **无** | 不新增任何 env/Secret/端口/镜像配置；与实现方案 §7.4 一致 |

## 3. 数据准备（fixtures）

| # | 项 | 内容 | 约束/清理 |
|---|---|---|---|
| F1 | 独立用户/租户 | 每用例通过 `createFrontUser()` 创建独立个人租户；需要创建成功或计费断言时通过 `fundFrontUser(userId, username)` 充值（默认 100 credits，足够 5 次创建）；tracker 记录 userIds/hostIds | 不跨用例共享用户；创建成功的云容器在用例 `finally` 中 `stopCloudHost(id, force:true)` + `deleteCloudHost(id)`；失败用例额外断言零新增。必要时测试结束按受控 DB 清理残留 `cloudhosts`/`controllers`/`controllerkeys`/`sessions`/`billinginvoices` 并注释原因 |
| F2 | 内置基础镜像基线 | `beforeAll` 从 MongoDB `cloudworkloads` 按 `containerKey` 读取 `ubuntu-container`、`nixos-container` 文档，断言均存在（迁移 028 已播种）；捕获原始 `visibility`/`visibleTenantIds`/`containerKey`/`displayName`/`containerImage`；通过 `adminUpdateCloudWorkload` 统一归一为 `visibility:'PUBLIC', visibleTenantIds:[]`，`afterAll` 按捕获值恢复 | 套件内串行；若自带环境默认隐藏内置镜像，恢复原始配置到捕获值；任何单测临时隐藏/未播种操作必须在 `try/finally` 内恢复并断言恢复成功 |
| F3 | 自定义容器基础镜像夹具 | 通过 admin GraphQL `adminCreateCloudWorkload` 创建 `workloadKind:'CONTAINER'`：`containerKey` 唯一小写 slug（如 `cs-hidden-<suffix>` / `cs-tenant-<suffix>`）、`containerImage` 唯一镜像地址（如 `registry.example.com/cs-hidden:<suffix>`）、`visibility:'HIDDEN'` + `visibleTenantIds:[]` 或 `[tenantId]`；记录返回 id | `afterAll` 逆序 `adminDeleteCloudWorkload` 删除；不覆盖内置容器；仅作夹具，不执行迁移 |
| F4 | 自定义 Harness 工作负载夹具 | 通过 `adminCreateCloudWorkload` 创建 `workloadKind:'HARNESS'`：合法 `harnessKey`（`^[a-z][a-z0-9_-]{0,31}$`）、`displayName`、`acpCommand:'qa-acp'`、`acpArgs:[]`、`initScript:'echo ok'`、`dependsOnWorkloadIds` 按需绑定 `ubuntu-container`/`nixos-container`/自定义容器或 `[]`（通用）；按用例设置 `visibility:'PUBLIC'` 或 `'HIDDEN'` + `visibleTenantIds` | 记录 id 并在 `afterAll` 删除；确保 key/name 带唯一 suffix 避免冲突；不直写 `cloudworkloads` 正常业务行（除 F6 未播种模拟外） |
| F5 | 自定义标准工作负载夹具 | 通过 `adminCreateCloudWorkload` 创建 `workloadKind:'STANDARD'`：`name`、`displayName`（可设不同以验证错误使用 `name`）、`initScript:'echo ok'`、`dependsOnWorkloadIds:[ubuntu容器id]` 或 `[nixos容器id]`、`visibility:'PUBLIC'` | 记录 id 并在 `afterAll` `adminDeleteCloudWorkload` 删除；依赖内置容器 id 取自 F2 文档 `_id` |
| F6 | 未播种默认镜像模拟夹具（仅 API-CH-CS7） | 捕获内置 `ubuntu-container` 文档原始 `containerKey`；在 `try` 中受控 DB `cloudworkloads.updateOne({_id: ubuntuDoc._id}, {$set:{containerKey: 'cs-tmp-ubuntu-<suffix>'}})`，断言 `findOne({workloadKind:'container', containerKey:'ubuntu-container'})` 为 null；`finally` 精确恢复原始 `containerKey` 并断言可查回；代码注释「仅模拟升级前目录未初始化态，非正常业务写入」 | 仅用于历史兼容用例；不改其他字段、不删文档、不执行迁移；失败也必须恢复 |
| F7 | 断言用 DB 集合 | `cloudhosts`（`containerWorkloadId`/`containerKey`/`containerDisplayName`/`containerImage`/`harnessKeys`/`status`/`deletedAt`；`userId`/`tenantId` 为 **ObjectId**，DB 查询需用 `new mongoose.Types.ObjectId(...)` 转换）、`cloudcontainers`（`hostId`/`image`/`containerKey`/`workloadPlan`）、`billingaccounts`（`ownerType:'tenant'`/`ownerId`/`_id`；个人租户 `ownerId === tenantId` 为 String，先按 `{ ownerType:'tenant', ownerId: tenantId }` 查得 `_id`）、`billinginvoices`（归属字段为 **`accountId: ObjectId`**，引用 `billingaccounts._id`，**不含 `ownerType`/`ownerId` 字段**；`type`/`amount`（**整数分**，例如创建费 DB 为 `-500`，GraphQL `myBillingInvoices.amount` 为 credits `-5`）/`refType`/`refId`）、`controllers`（`userId`/`tenantId` 为 **ObjectId**，`type`）、`controllerkeys`（`userId`/`tenantId` 为 **ObjectId**，`type`）、`cloudworkloads`（夹具与内置镜像行） | 只读断言既有集合；不新增集合/索引/迁移；受控修改仅 F2/F6 并注释。`billinginvoices` 必须经 `billingaccounts._id`（`accountId`）关联查询并按整数分口径断言，禁止以 `{ ownerType, ownerId }` 直查（否则恒返 0 形成假绿） |
| F8 | 受控 DB 历史云容器行（仅 API-CH-CS10） | 直接向 `cloudhosts` 插入两条历史行：每行均含必填字段 `name`（如 `host-legacy-<suffix>` / `host-nixos-<suffix>`）、`harnessKeys: []`、`status:'STOPPED'`、`deletedAt:null`、`tenantId`/`userId` ObjectId、`controllerId`/`keyId` ObjectId、`resourceWorkspaceId` 取 `personalGlobalWorkspaceId(db, userId)`；① 无镜像快照行另含缺省/`null` 的 `containerWorkloadId`/`containerKey`/`containerDisplayName`/`containerImage`；② 带 NixOS 快照行另含 `containerKey:'nixos-container'`、`containerDisplayName:'NixOS'`、`containerImage` 非空、`containerWorkloadId` 任意 ObjectId | 仅回归读取回退；`finally` 按 `_id` 删除；不触发任何写业务路径 |

> 数据准备纪律：不创建新的数据库集合/字段/索引/迁移；正常业务结果只经 GraphQL 产生；仅 F2/F6/F8 允许受控修改/直写并必须在代码注释说明原因与 `finally` 恢复；不批量改历史数据、不执行 `syncIndexes`、不连接真实 K8s；失败断言不得留下隐藏的内置镜像或临时改名记录。

## 4. 用例清单与断言

> 所有用例位于 `tests/api/src/agent-api/cloud-host-container-selection.test.ts`，helper 在 `cloud-host-container-selection-support.ts`。API 调用默认使用 `await` 逐条执行，避免并发创建/修改同一内置镜像；用例建议 `30_000~60_000ms` 超时。每个 `createCloudHost` 请求使用唯一名称（含 suffix/时间戳）。断言中的 `<suffix>` 为夹具唯一后缀。

### API-CH-CS1：能力目录 `harnessOptions[].containerKey` 按依赖图派生，且可见性过滤不变

- **前置**：按 F2 归一内置镜像可见；按 F3/F4/F5 创建：
  - `genericH`（HARNESS，`dependsOnWorkloadIds: []`，`displayName:'Generic ' + suffix`）；
  - `ubuntuH`（HARNESS，`dependsOnWorkloadIds:[ubuntuId]`）；
  - `nixosH`（HARNESS，`dependsOnWorkloadIds:[nixosId]`）；
  - `nixosStd`（STANDARD，`dependsOnWorkloadIds:[nixosId]`）；
  - `transitiveH`（HARNESS，`dependsOnWorkloadIds:[nixosStdId]`）；
  - `hiddenH`（HARNESS，`dependsOnWorkloadIds:[ubuntuId]`，`visibility:'HIDDEN'`，`visibleTenantIds:[]`）；
  - `tenantH`（HARNESS，`dependsOnWorkloadIds:[nixosId]`，`visibility:'HIDDEN'`，`visibleTenantIds:[userA.tenantId]`）；
  - `hiddenContainer`（F3，容器 `visibility:'HIDDEN'`，`visibleTenantIds:[]`，`containerKey:'cs-hidden-<suffix>'`）；
  - `hiddenDepH`（HARNESS，`dependsOnWorkloadIds:[hiddenContainerId]`，`visibility:'PUBLIC'`）。
- **步骤**：分别以 `userA`（独立用户/租户）、`userB`（不在任何隐藏名单）登录 token 查询：
  ```graphql
  query Caps {
    cloudHostCapabilities {
      enabled
      supportedHarnesses
      harnessOptions { harnessKey displayName source available containerKey }
      containerOptions { workloadId containerKey displayName isPreset isDefault }
    }
  }
  ```
- **断言**：
  - 两次查询均无 `errors`，`enabled === true`。
  - `userA` 的 `harnessOptions`：
    - `genericH.harnessKey` 存在且 `displayName`/`source==='CUSTOM'`/`available===true` 保持，`containerKey === null`；
    - `ubuntuH.containerKey === 'ubuntu-container'`；`nixosH.containerKey === 'nixos-container'`；`transitiveH.containerKey === 'nixos-container'`（经 standard 传递依赖解析）；
    - `hiddenDepH.containerKey === hiddenContainer.containerKey`（隐藏容器依赖仍透出派生 slug，与 `CloudHostWorkloadItem.containerKey` 口径一致）；
    - `hiddenH.harnessKey` **不在**返回列表；
    - `tenantH.harnessKey` 存在且 `containerKey === 'nixos-container'`；
    - 返回中若存在内置 `opencode`/`kimi_code`/`deepseek_harness`，其 `containerKey === null`。
  - `userB` 的 `harnessOptions`：`hiddenH` 与 `tenantH` 均不存在；`userA` 可见的 `genericH`/`ubuntuH`/`nixosH`/`transitiveH`/`hiddenDepH` 仍存在且 `containerKey` 同预期。
  - 两用户 `containerOptions` 均包含 `ubuntu-container`（`isDefault===true`）与 `nixos-container`，**不包含** `cs-hidden-<suffix>`（隐藏容器不泄露）；`supportedHarnesses` 严格等于同次响应 `harnessOptions.map(h => h.harnessKey)`。
  - 响应中不出现隐藏 Harness 的 `harnessKey`/`displayName` 或隐藏容器选项。
- **对应验收**：G3 / A5 / A8；PRD 功能点 3 验收 1/2、功能点 4、§3.6「自定义 Harness 绑定的基础镜像已对当前租户隐藏」；技术提案 §3.1.1 / §5.2.3。

### API-CH-CS2：显式 `containerKey='nixos-container'` + NixOS 兼容工作负载创建成功，端到端使用 NixOS

- **前置**：`fundedUser`（F1，余额充足）；按 F5 创建 `nixosStd`（绑定 `nixosId`，`name` 含唯一后缀）；读取/保留 F2 的 `nixos` 文档（`_id`、`displayName`、`containerImage`）。
- **步骤**：
  1. 用 `fundedUser` 调用：
     ```graphql
     mutation Create($input: CreateCloudHostInput!) {
       createCloudHost(input: $input) {
         id name status containerKey containerDisplayName harnessKeys
       }
     }
     ```
     `input`：`{ name:'cs-nixos-wl-<suffix>', specId, containerKey:'nixos-container', harnessKeys:['opencode'], workloadIds:[nixosStd.workloadId], createDefaultSession:false }`（`specId` 从 `cloudHostSpecs` 取当前租户可见规格）。
  2. 读取 MongoDB `cloudhosts`（按返回 `id`）与 `cloudcontainers`（按 `hostId: id`）。
- **断言**：
  - 无 GraphQL `errors`；响应 `status === 'STARTING'`、`containerKey === 'nixos-container'`、`containerDisplayName === nixosDoc.displayName`、`harnessKeys` 含 `'opencode'`。
  - `cloudhosts` 文档：`containerWorkloadId` 等于 `nixosDoc._id`（按 ObjectId 比较）、`containerKey === 'nixos-container'`、`containerDisplayName === nixosDoc.displayName`、`containerImage === nixosDoc.containerImage`（NixOS 镜像地址非空且不等于 Ubuntu 镜像）。
  - `cloudcontainers` 文档（存在且 `hostId === host.id`）：`containerKey === 'nixos-container'`、`image === nixosDoc.containerImage`。
  - `workloadPlan` 工作负载 id 集合包含 `opencode` 对应 Harness 工作负载 id 与 `nixosStd.workloadId`；**不包含** `nixosContainer._id` 或 `ubuntuContainer._id`（container 节点不进入执行计划）；不包含 `ubuntu` 专属工作负载。
  - 计费口径：GraphQL `myBillingInvoices` 中过滤 `type === 'charge' && refType === 'cloud_host' && refId === host.id` 恰好 1 条且 `amount === -5`（credits 口径）；若断言 DB `billinginvoices`，先按 `{ ownerType:'tenant', ownerId: fundedUser.tenantId }` 从 `billingaccounts` 取 `_id`，再按 `{ accountId: account._id, type: 'charge', refType: 'cloud_host', refId: host.id }` 查询并断言 `amount === -500`（整数分口径），无异常额外费用；注意 `fundFrontUser` 真实充值链路会产生既有 `type:'recharge'` 账单，不得用 `myBillingInvoices` 整体为空/总条数=1 作断言。
- **对应验收**：G1 / A1 / A2；PRD 功能点 1 验收 1/4；技术提案 §5.1.1 / §5.2.1 / §5.2.2。

### API-CH-CS3：显式 `containerKey='nixos-container'` 且不选任何工作负载/Harness，仍创建 NixOS 云容器不回落 Ubuntu

- **前置**：`fundedUser`；F2 的 `nixos` 文档与 `ubuntu` 文档镜像值已知且不同。
- **步骤**：调用 `createCloudHost`，`input`：`{ name:'cs-nixos-empty-<suffix>', specId, containerKey:'nixos-container', harnessKeys:[], createDefaultSession:false }`（不传 `workloadIds`、`storageId`、`githubAccountId`）；读取 `cloudhosts`/`cloudcontainers`。
- **断言**：
  - 无 `errors`；响应 `containerKey === 'nixos-container'`、`containerDisplayName === nixosDoc.displayName`、`status === 'STARTING'`。
  - `cloudhosts` 快照字段为 NixOS（`containerWorkloadId === nixosDoc._id`、`containerKey==='nixos-container'`、`containerImage===nixosDoc.containerImage`），不得回退为 Ubuntu。
  - `cloudcontainers` 文档 `image === nixosDoc.containerImage`、`containerKey === 'nixos-container'`；`workloadPlan` 为空数组或仅 0 项（无任何容器节点）。
  - 该 host 的 `containerImage` 不等于 `ubuntuDoc.containerImage`。
- **对应验收**：G1 / A2；PRD 功能点 1 验收 2；技术提案 §5.1.1。

### API-CH-CS4：未传 / `null` / 空字符串 `containerKey` 在默认 Ubuntu 可见时按 Ubuntu 创建（旧客户端兼容）

- **前置**：F2 已确保 `ubuntu-container` 可见；`fundedUser`（余额足够多次创建）。
- **步骤**：依次以三个唯一名称调用 `createCloudHost`（每次清空 `workloadIds`，`harnessKeys:['opencode']` 或 `[]`，`createDefaultSession:false`）：
  1. `input` 不含 `containerKey` 字段；
  2. `input.containerKey: null`；
  3. `input.containerKey: ''`。
  每次读取响应的 `cloudhosts`/`cloudcontainers` 行。
- **断言**：
  - 三次均无 `errors`；响应与 DB 快照均为默认 Ubuntu：`containerKey === 'ubuntu-container'`、`containerDisplayName === ubuntuDoc.displayName`、`cloudhosts.containerWorkloadId === ubuntuDoc._id`、`cloudhosts.containerImage === ubuntuDoc.containerImage`。
  - 对应 `cloudcontainers` 行 `containerKey === 'ubuntu-container'`、`image === ubuntuDoc.containerImage`。
  - 三次创建均正常扣费并成功返回 `STARTING`，未因缺省字段被误拒。
  - 结束时按 F1 清理 3 台 host。
- **对应验收**：G1 / G2 / A2；PRD 功能点 1 验收 5、功能点 4 验收 4；技术提案 §3.1.2 输入表格。

### API-CH-CS5：隐藏默认 `ubuntu-container` 时未传 `containerKey` 被拒且零副作用；显式隐藏同样被拒；恢复后重试成功

- **前置**：`fundedUser`（充值但暂未创建；`fundFrontUser` 真实充值链路会生成既有 `type:'recharge'` 账单，属正常基线）；记录操作前该用户的 `myCloudHosts`、`myBillingInvoices` 总条数及其中 `type === 'charge'`/`refType === 'cloud_host'` 条数、`controllers`、`controllerKeys`、`cloudHostBillingQuote.availableBalance`；按 F7 先查 `billingaccounts({ownerType:'tenant', ownerId: fundedUser.tenantId})` 得 `account._id`，记录 DB `cloudhosts`（`userId` 转 ObjectId）/`billinginvoices`（按 `accountId`）/`controllers`（`userId` 转 ObjectId）/`controllerkeys`（`userId` 转 ObjectId）计数。
- **步骤**：
  1. `try`：通过 `adminUpdateCloudWorkload` 将 `ubuntu-container` 设为 `visibility:'HIDDEN', visibleTenantIds:[]`（确认 `cloudHostCapabilities.containerOptions` 不再包含 `ubuntu-container`，可选断言）。
  2. 调用 `createCloudHost`，`input`：`{ name:'cs-hidden-default-<suffix>', specId, harnessKeys:['opencode'], createDefaultSession:false }`（不传 `containerKey`）。
  3. 再调用 `createCloudHost`，`input` 显式 `containerKey:'ubuntu-container'`（同样不传其他镜像）。
  4. 读取上述用户查询/DB 计数与余额。
  5. `finally`：恢复 `ubuntu-container` 原始可见性（F2 捕获的 `visibility`/`visibleTenantIds`）。
  6. 恢复后使用同一 `fundedUser` 调用 `createCloudHost`，`input`：`{ name:'cs-retry-visible-<suffix>', specId, containerKey:'nixos-container', harnessKeys:[], createDefaultSession:false }`（或 `ubuntu-container`），读取结果。
- **断言**：
  - 步骤 2 error message **逐字** `container image is not available: ubuntu-container`；步骤 3 error message 同样逐字 `container image is not available: ubuntu-container`；不得出现 `internal error`、`invalid workload`、余额不足或其他文案。
  - 步骤 4：`myCloudHosts` 为空数组；`myBillingInvoices` 中 `type === 'charge'` 或 `refType === 'cloud_host'` 的记录为空（0 条），且总账单条数与操作前基线一致（保留既有 recharge 记录，不得断言 `myBillingInvoices === []`）；`controllers` 无 `type:'cloud'` 项（无新增）；`controllerKeys` 无新增 `cloud` Key；`cloudHostBillingQuote.availableBalance` 与操作前相等；DB `cloudhosts` 该 `userId`（ObjectId）计数未增、`billinginvoices` 按 `accountId` 查询计数未增且无新增 charge/refund 记录、`controllers`/`controllerkeys` 该 `userId`（ObjectId）计数未增；无残留 `cloudcontainers` 新行；无扣费/退款/挂载残留。
  - 步骤 6 重试无 `errors`，成功返回 `STARTING`，`containerKey==='nixos-container'`（或 `ubuntu-container`），`cloudhosts` 快照与 `cloudcontainers` 镜像对应可见镜像；该用户 `type === 'charge'` 账单相对操作前基线仅新增本次 1 条 `refType === 'cloud_host'` 扣费（GraphQL `amount === -5` / DB `amount === -500`），总账单条数在基线（含既有 recharge）上仅 +1，无 refund/异常扣费，证明上次失败未残留未退款费用或占用。
- **对应验收**：G2 / A3；PRD 功能点 2 验收 1/5、§3.6「隐藏 ubuntu-container 且请求未传基础镜像」「校验失败可重试」；技术提案 §4.1 判定矩阵 / §3.3。

### API-CH-CS6：显式隐藏 NixOS / 隐藏自定义镜像 / 不存在镜像统一返回不可用且不泄露存在性、零副作用

- **前置**：`fundedUser`（未创建过云容器；已充值会存在既有 `type:'recharge'` 账单）；F3 的 `hiddenContainer`（`visibility:'HIDDEN', visibleTenantIds:[]`）；按 F7 查得该租户 `billingaccounts._id`，记录基线：`myCloudHosts`、`myBillingInvoices` 总条数及 `type==='charge'`/`refType==='cloud_host'` 条数、`controllers`/`controllerKeys`，以及 DB `cloudhosts`（`userId` ObjectId）/`billinginvoices`（按 `accountId`）/`controllers`（`userId` ObjectId）计数与 `cloudHostBillingQuote.availableBalance`。
- **步骤**：
  1. `try`：通过 `adminUpdateCloudWorkload` 将 `nixos-container` 设为 `visibility:'HIDDEN', visibleTenantIds:[]`。
  2. 依次调用 `createCloudHost`（每次唯一名称，`harnessKeys:[]`，`createDefaultSession:false`）：
     - `containerKey:'nixos-container'`（记录存在但不可见）；
     - `containerKey: hiddenContainer.containerKey`（自定义镜像记录存在但不可见）；
     - `containerKey: 'cs-missing-<suffix>'`（记录完全不存在）；
     - `containerKey:'ubuntu-container'`（可见对照，不在本步失败集合内，作为第 2 步正向对照可另调用）。
  3. 每次失败后查询用户 `myCloudHosts`/`myBillingInvoices`/`controllers`/`controllerKeys` 与上述 DB 计数。
  4. `finally`：恢复 `nixos-container` 原始可见性（F2）。
  5. 恢复后使用同一用户调用 `createCloudHost`，`input`：`{ name:'cs-visible-after-<suffix>', specId, containerKey:'ubuntu-container', harnessKeys:[], createDefaultSession:false }`，断言成功。
- **断言**：
  - 步骤 2 三个不可用请求的 error message 分别逐字为：
    - `container image is not available: nixos-container`
    - `container image is not available: ${hiddenContainer.containerKey}`
    - `container image is not available: cs-missing-<suffix>`
    - 三者错误结构与语义一致（仅 key 不同），不附加「隐藏/未找到/租户」等差异信息；不得返回 `internal error`。
  - 每个失败请求后 `myCloudHosts === []`；`myBillingInvoices` 中 `type === 'charge'` 或 `refType === 'cloud_host'` 的记录为空（0 条），且总账单条数与操作前基线一致（保留既有 recharge 账单，不得断言 `myBillingInvoices === []`）；无 `cloud` Controller/ControllerKey 新增；DB `cloudhosts`（`userId` ObjectId）/`billinginvoices`（按 `accountId` 查询）/`controllers`（`userId` ObjectId）计数与基线一致且无新增 charge/refund 记录；`cloudHostBillingQuote.availableBalance` 与基线相等；无扣费/退款；失败不占用唯一索引或资源。
  - 步骤 5 正向对照无 `errors`，创建成功为 Ubuntu 快照（证明拒绝仅因目标镜像不可用，而非环境/配额/其他配置错误）。
- **对应验收**：G2 / A3 / A7；PRD 功能点 2 验收 2/3、§4.2 安全性；技术提案 §3.3 / §3.4。

### API-CH-CS7：默认镜像记录未播种（目录未初始化）时未显式指定按历史兼容成功；显式未播种拒绝；显式 NixOS 不受影响

- **前置**：`fundedUser`；按 F6 捕获 `ubuntu-container` 原始 `containerKey`，并在 `try` 中受控 DB 将其临时改为 `cs-tmp-ubuntu-<suffix>`，确认 `cloudworkloads.findOne({workloadKind:'container', containerKey:'ubuntu-container'}) === null`；确认 `nixos-container` 可见且记录存在。
- **步骤**：
  1. 使用 `fundedUser` 调用 `createCloudHost`，`input`：`{ name:'cs-unseeded-fallback-<suffix>', specId, harnessKeys:[], createDefaultSession:false }`（不传 `containerKey`、不传 `workloadIds`）。读取响应与 `cloudhosts`/`cloudcontainers`。
  2. 显式指定 `containerKey:'ubuntu-container'` 调用 `createCloudHost`（`harnessKeys:[]`），记录错误与 DB 计数。
  3. 显式指定 `containerKey:'nixos-container'` 调用 `createCloudHost`（`harnessKeys:[]`），记录响应/快照/容器行。
  4. `finally`：受控 DB 将内置 Ubuntu 文档 `containerKey` 恢复为原始值，并断言 `findOne({workloadKind:'container', containerKey:'ubuntu-container'})` 命中且字段与捕获值一致。
  5. 清理步骤 1/3 创建的 host。
- **断言**：
  - 步骤 1 无 `errors`；响应 `status==='STARTING'`、`containerKey==='ubuntu-container'`、`containerDisplayName==='Ubuntu'`。
  - 步骤 1 `cloudhosts` 文档：`containerWorkloadId === null`、`containerKey==='ubuntu-container'`、`containerDisplayName==='Ubuntu'`、`containerImage === null`（历史兼容快照）；对应 `cloudcontainers` 行 `containerKey==='ubuntu-container'`，**不**下发 NixOS 镜像；不因目录未播种而抛错或记作越权拒绝（日志层由单测覆盖）。
  - 步骤 2 error message **逐字** `container image is not available: ubuntu-container`；不享受历史兼容回落；该用户无新增 host、`type==='charge'`/`refType==='cloud_host'` 账单（`myBillingInvoices` 总条数、charge 条数与 DB `billinginvoices` 按 `accountId` 的计数对比步骤 1 后均未增）、Controller/ControllerKey。
  - 步骤 3 无 `errors`；响应/DB 快照为 NixOS（`containerWorkloadId===nixosDoc._id`、`containerKey==='nixos-container'`、`containerImage===nixosDoc.containerImage`、`cloudcontainers.image===nixosDoc.containerImage`），证明未播种仅影响缺省未指定路径、不影响显式可见镜像。
  - 步骤 4 恢复成功，无临时 `containerKey` 残留（`cloudworkloads.countDocuments({containerKey: 'cs-tmp-ubuntu-<suffix>'}) === 0`）。
- **对应验收**：G2 / A4；PRD 功能点 2 验收 4、§3.6「基础镜像目录尚未初始化」「显式传入未初始化镜像」；技术提案 §4.1 判定矩阵 / §5.2.2。

### API-CH-CS8：服务端拒绝不兼容 Harness / 工作负载组合，通用 Harness 与兼容绑定 Harness 成功创建

- **前置**：F2 内置镜像可见；F5 创建 `ubuntuStd`（`dependsOnWorkloadIds:[ubuntuId]`，`displayName` 与 `name` 均唯一）与 `nixosStd`（`dependsOnWorkloadIds:[nixosId]`）；F4 创建 `ubuntuH`（依赖 ubuntu，`displayName:'CS Ubuntu Harness <suffix>'`）、`nixosH`（依赖 nixos）、`genericH`（无依赖）；`fundedUser`（已充值会存在既有 `type:'recharge'` 账单）；按 F7 查得 `billingaccounts._id`，记录基线：`myCloudHosts`、`myBillingInvoices` 总条数及 `type==='charge'`/`refType==='cloud_host'` 条数、DB `cloudhosts`（`userId` ObjectId）/`billinginvoices`（按 `accountId`）/`controllers`（`userId` ObjectId）计数与 `controllers`/`controllerKeys` 现状。
- **步骤**：
  1. `containerKey:'nixos-container'` + `harnessKeys:[ubuntuH.harnessKey]`（不传 workloadIds）调用创建。
  2. `containerKey:'nixos-container'` + `workloadIds:[ubuntuStd.workloadId]`（`harnessKeys:[]`）调用创建。
  3. 每次失败后断言 `myCloudHosts === []`；`myBillingInvoices` 中 `type === 'charge'` 或 `refType === 'cloud_host'` 记录为空（0 条）且总账单条数与基线一致（保留既有 recharge，不得断言 `myBillingInvoices === []`）；无 `cloud` Controller/ControllerKey；DB `cloudhosts`（`userId` ObjectId）/`billinginvoices`（按 `accountId`）/`controllers`（`userId` ObjectId）计数与基线一致且无新增 charge/refund 记录。
  4. `containerKey:'nixos-container'` + `harnessKeys:[genericH.harnessKey]` + `workloadIds:[nixosStd.workloadId]` + `createDefaultSession:false` 调用创建成功；读取 DB。
  5. `containerKey:'ubuntu-container'` + `harnessKeys:[ubuntuH.harnessKey]` + `workloadIds:[ubuntuStd.workloadId]` + `createDefaultSession:false` 调用创建成功；读取 DB。
  6. 清理步骤 4/5 host。
- **断言**：
  - 步骤 1 error message **逐字** `workload is incompatible with selected container: ${ubuntuH.displayName}`（Harness 使用 `displayName`）。
  - 步骤 2 error message **逐字** `workload is incompatible with selected container: ${ubuntuStd.name}`（standard 使用目录 `name`，非 `displayName`）。
  - 步骤 3 零副作用断言全部成立（不扣费、不落库、不启动容器）。
  - 步骤 4 成功：响应/DB `containerKey==='nixos-container'`、快照/镜像为 NixOS；`cloudcontainers.workloadPlan` 包含 `genericH` 对应工作负载 id 与 `nixosStd.workloadId`，不含任何 `container` 类 id，也不含 `ubuntuStd.workloadId`。
  - 步骤 5 成功：响应/DB `containerKey==='ubuntu-container'`、快照/镜像为 Ubuntu；`workloadPlan` 包含 `ubuntuH` 对应 id 与 `ubuntuStd.workloadId`；证明绑定镜像 Harness 与通用 Harness 均可正常创建。
  - 错误响应/中间状态不泄露隐藏镜像或其他租户信息；`harness is not available:` 等既有文案不因本次改动弱化（既有可见性回归套件覆盖）。
- **对应验收**：G4 / A7；PRD 功能点 3 验收 5/6；技术提案 §3.3 / §5.2.2；服务端最终裁决。

### API-CH-CS9：多租户可见性与未登录鉴权边界（隐藏基础镜像 + 租户专属 Harness）

- **前置**：F3 创建 `tenantContainer`（`containerKey:'cs-tenant-<suffix>'`、`containerImage` 唯一、`visibility:'HIDDEN'`、`visibleTenantIds:[userA.tenantId]`）；F4 创建 `tenantH`（`visibility:'HIDDEN'`、`visibleTenantIds:[userA.tenantId]`、`dependsOnWorkloadIds:[tenantContainerId]`）；`userA`、`userB` 均为独立租户，`fundedUser` 仅需为 userA 准备（B 的失败路径不扣费）；记录 userB/租户 B 的 host/账单计数。
- **步骤**：
  1. 未携带 token 调用 `cloudHostCapabilities`（含 `containerOptions`/`harnessOptions.containerKey` 查询）与 `createCloudHost`（合法输入含 `containerKey:'ubuntu-container'`），记录错误。
  2. 以 `userA.token` 查询 `cloudHostCapabilities`。
  3. 以 `userB.token` 查询 `cloudHostCapabilities`。
  4. 以 `userB.token` 调用 `createCloudHost`：`containerKey:'cs-tenant-<suffix>'`（`harnessKeys:[]`、`createDefaultSession:false`）；再以 `containerKey:'ubuntu-container'` + `harnessKeys:[tenantH.harnessKey]` 调用；记录错误与 userB/租户 B 副作用计数。
  5. 以 `userA.token` 调用 `createCloudHost`：`containerKey:'cs-tenant-<suffix>'` + `harnessKeys:[tenantH.harnessKey]` + `createDefaultSession:false`；读取响应与 `cloudhosts`/`cloudcontainers`。
  6. 清理 userA 创建的 host。
- **断言**：
  - 步骤 1 两次未认证调用 error message 逐字 `Not authenticated`，无任何写入。
  - 步骤 2：userA `containerOptions` 包含 `cs-tenant-<suffix>`（`isDefault===false`，`displayName`/`isPreset` 为对应值）；`harnessOptions` 包含 `tenantH.harnessKey` 且 `containerKey === 'cs-tenant-<suffix>'`。
  - 步骤 3：userB `containerOptions` **不包含** `cs-tenant-<suffix>`；`harnessOptions` 不包含 `tenantH.harnessKey`（也不出现其 displayName）。
  - 步骤 4：userB 显式指定隐藏容器错误逐字 `container image is not available: cs-tenant-<suffix>`（与不存在镜像统一，不泄露存在性）；显式使用不可见 Harness 错误逐字 `harness is not available: ${tenantH.harnessKey}`；两次均无 userB host 新增、无 `type==='charge'`/`refType==='cloud_host'` 账单新增（`myBillingInvoices` 总条数与 charge 条数、DB 计数对比基线未增；若 userB 已充值同样保留既有 recharge 基线）、无 Controller/ControllerKey 新增，DB userB/租户 B 计数未增。
  - 步骤 5：userA 创建成功；响应 `containerKey==='cs-tenant-<suffix>'`、`containerDisplayName===tenantContainer.displayName`；`cloudhosts` 快照 `containerWorkloadId===tenantContainer._id`、`containerImage===tenantContainer.containerImage`；`cloudcontainers.image===tenantContainer.containerImage`、`containerKey==='cs-tenant-<suffix>'`；成功证明租户名单内可见性生效而非一律拒绝。
  - 全程不泄露其他租户隐藏镜像/隐藏 Harness 的列表或错误差异。
- **对应验收**：G2 / G3 / G4；PRD 功能点 2/3、§4.2 安全性；技术提案 §3.4 鉴权与多租户边界。

### API-CH-CS10：存量云容器读取回归——历史无镜像快照回退 Ubuntu，历史 NixOS 快照保留

- **前置**：独立用户 `userHist`（无需充值，仅读取）；按 F8 通过受控 DB 插入两条历史 `cloudhosts` 行（无快照行 `hostLegacy`、NixOS 快照行 `hostNixos`），其中 `userId`/`tenantId` 为 `userHist.userId` 的 ObjectId、`resourceWorkspaceId` 取 `personalGlobalWorkspaceId(db, userHist.userId)`、`deletedAt:null`。
- **步骤**：以 `userHist.token` 调用：
  ```graphql
  query MyHosts { myCloudHosts { id name status containerKey containerDisplayName } }
  ```
  定位两条记录。
- **断言**：
  - 无 `errors`；返回中包含两条记录。
  - `hostLegacy`：`containerKey === 'ubuntu-container'`、`containerDisplayName === 'Ubuntu'`（历史无快照行读侧回退，不回查/不改写 DB 行；可补充断言 DB 行仍无快照字段）。
  - `hostNixos`：`containerKey === 'nixos-container'`、`containerDisplayName === 'NixOS'`（保持历史 NixOS 快照原值）；不被本次创建逻辑覆盖或降级。
  - 该测试不创建/修改任何 `cloudworkloads` 或计费数据；`finally` 按 `_id` 删除两条历史行。
- **对应验收**：G5 / A8；PRD 功能点 4 验收 1/2、§3.6「历史无镜像快照云容器」；技术提案 §4.1「历史 null 行读侧继续回退」。

### 4.1 用例—验收映射速查

| 用例 | 覆盖验收/PRD 条目 |
|---|---|
| API-CH-CS1 | G3 / A5 / A8；能力目录 Harness 派生 `containerKey`（直接/传递/通用/隐藏依赖）、可见性过滤不变、隐藏容器不泄露 |
| API-CH-CS2 | G1 / A1 / A2；显式 NixOS + NixOS 工作负载端到端创建、快照与容器镜像/计划一致 |
| API-CH-CS3 | G1 / A2；显式 NixOS 空白创建不回落 Ubuntu |
| API-CH-CS4 | G1 / G2 / A2；缺省/null/空字符串按可见默认 Ubuntu 创建、旧客户端兼容 |
| API-CH-CS5 | G2 / A3；隐藏默认 Ubuntu 未传 `containerKey` 被拒且零副作用、显式隐藏同拒、恢复后重试成功 |
| API-CH-CS6 | G2 / A3 / A7；隐藏 NixOS/自定义镜像/不存在错误统一不泄露存在性、零副作用、可见镜像正向对照 |
| API-CH-CS7 | G2 / A4；未播种默认镜像历史兼容、显式未播种拒绝、显式 NixOS 不受影响 |
| API-CH-CS8 | G4 / A7；服务端不兼容 Harness/工作负载拒绝、通用与绑定 Harness 兼容创建 |
| API-CH-CS9 | G2 / G3 / G4；未登录 `Not authenticated`、隐藏容器/租户 Harness 跨租户隔离与正向创建 |
| API-CH-CS10 | G5 / A8；历史无快照回退 Ubuntu、历史 NixOS 快照保留 |

## 5. 失败判定与执行纪律

### 5.1 通过判定

- 全部 `API-CH-CS1~CS10` 在 `HARNESS_ENABLED=true` 且 `MONGODB_URI` 就绪时执行且断言全部通过；受环境门控仅允许整套在缺少 `HARNESS_ENABLED`/`MONGODB_URI` 时显式跳过并标注原因，环境齐全时核心 GraphQL/DB 断言不得跳过。
- 既有 `tests/api` 云容器相关套件（`cloud-host.test.ts`、`cloud-host-workload.test.ts`、`harness-workload-visibility.test.ts`、`cloud-host-spec.test.ts`、`cloud-host-billing-quote.test.ts`、`cloud-host-callback.test.ts`、`cloud-storage*.test.ts` 等）全量通过；`agent-api` 单测（含 `T-AG-SC1/R1/CAP0/CAP1/CAP2/CR1~CR7`）与 `agent-web` `T-WEB-CS1~CS6`、`graphql:check`/`build`/`lint` 全绿。
- 静态守卫通过：`contracts/cloud-host.graphql` 与 `servers/agent-api/src/graphql/schemas/cloud-host.ts` 的 `CloudHostHarnessOption` 均含可空 `containerKey: String` 且逐字一致；`CreateCloudHostInput.containerKey` 定义未变；`apps/agent-web/src/graphql/generated/**` 由 codegen 生成并通过 `graphql:check`；无禁止路径（`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web`、`deploy`、`aspire`、迁移目录、`tests/e2e`）diff。
- 所有受控夹具（F2 内置镜像可见性、F6 未播种临时改名、F8 历史行、F3~F5 自定义工作负载、F1 创建 host）已精确清理/恢复，测试结束 DB 不残留临时 `containerKey`、临时工作负载或隐藏的内置镜像。

### 5.2 任一命中即失败（不变量）

1. 显式传入 `containerKey:'nixos-container'` 创建后，响应/`cloudhosts` 快照/`cloudcontainers.image` 或 `workloadPlan` 仍出现 Ubuntu 镜像/Ubuntu 工作负载，或被误报 `workload is incompatible with selected container`（P0 未修复或 resolver 丢参）。
2. 选择 NixOS 且不勾选工作负载时创建结果回落 Ubuntu，或未传 `containerKey` 且默认 Ubuntu 可见时创建失败/镜像非 Ubuntu。
3. `ubuntu-container` 存在但隐藏且当前租户不在名单时，未传 `containerKey` 仍创建成功、扣费或产生云容器/Controller/ControllerKey/容器残留（P1 缺省绕过未修复）。
4. 显式隐藏与显式不存在的基础镜像错误文案不一致、泄露「隐藏/存在」差异，或返回非 `container image is not available: <key>`。
5. 默认镜像记录不存在（未播种）且未显式指定时被拒绝，或显式指定未播种镜像时被错误放行/回落；显式 `ubuntu-container` 不存在时享受了历史兼容。
6. `cloudHostCapabilities.harnessOptions[].containerKey` 缺失/null 的语义错误：通用 Harness 返回非 null、绑定 Harness 返回错误 slug 或 `null`、隐藏 Harness 出现在响应、隐藏容器出现在 `containerOptions`、`supportedHarnesses` 与 `harnessOptions` 不一致。
7. 服务端未拒绝不兼容 Harness/工作负载组合、错误文案不是逐字 `workload is incompatible with selected container: <name>`，或兼容组合/通用 Harness 被误拒。
8. 校验失败产生任何扣费、退款异常、`cloudhosts`/`controllers`/`controllerkeys`/`cloudcontainers`/`billinginvoices` 残留，或失败后重试仍受残留影响。
9. 未登录调用返回非 `Not authenticated`；租户 B 看到租户 A 隐藏容器/专属 Harness，或跨租户显式创建返回非统一不可用/成功创建。
10. 历史无快照云容器读取未回退 `ubuntu-container`/`Ubuntu`，或历史 NixOS 快照行被改写/降级。
11. 既有 `tests/api` 云容器相关套件、`agent-api` 单测或 `agent-web` unit/browser/`graphql:check`/`build` 回归失败；通过删除/弱化既有断言或跳过核心用例规避失败。
12. 受控夹具未恢复（内置 `ubuntu-container` 仍被隐藏/改名、临时工作负载/云容器/历史行残留），或新增了不应有的迁移/字段/索引/缓存/env/`tests/e2e` 用例。

### 5.3 执行纪律

- **仅 Aspire 编排**，禁止直接 Docker 命令；`tests/api` 强制串行，禁止与 `tests/e2e` 并行跑在同一套服务上；重跑按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。
- **夹具边界**：正常容器/Harness/工作负载/云容器结果经 GraphQL 真实路径产生；仅内置镜像可见性、未播种模拟与历史云容器读取回归允许受控 DB/admin 修改并注释，所有临时状态必须 `try/finally` 恢复并断言恢复成功。
- **失败处理**：若出现 RED，先核对 Aspire 服务/env/夹具恢复/内置镜像初始状态；若确认是真实实现或契约问题，按 TDD 先保留失败断言再最小修复实现，不得修改测试期望迎合错误实现；不得为通过而放宽错误文案/可见性/零副作用断言。
- **可选静态守卫执行**：额外执行 `git diff --name-only origin/main` 核对改动范围仅限：`contracts/cloud-host.graphql`、`servers/agent-api` GraphQL schema/resolver/cloud-host 服务与测试、`apps/agent-web` GraphQL 查询/类型/生成物/`NewCloudHostDialog.tsx` 与测试、`tests/api/src/agent-api/cloud-host-container-selection*.ts`、本实现方案与 API spec（以及上游已提交的 PRD/提案/领域模型/既有基线文档）；负向守卫：`servers/admin-api`/`servers/controller-api`/`servers/cloud-controller`/`packages/agent-controller`/`apps/admin-web`/`deploy`/`aspire`/迁移/新增 `tests/e2e` 零 diff（若出现即越界失败）。
