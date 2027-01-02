---
description: 云容器基础镜像依赖校验与执行计划配额修复（Issue #973）独立 API 集成测试 spec——范围、Aspire 串行环境、管理员/自定义工作负载/遗留脏数据与 cloud-controller 定义夹具、API-WCVQ-ADM1~ADM8（反向依赖冲突、合法/历史脏数据容忍、CONTAINER 禁脚本、默认/显式镜像与 fallback、workloads/workloadIds 双路径兼容与配额、零副作用、鉴权）与 API-WCVQ-CC1~CC5（显式计划拒绝容器、兜底跳过容器与配额、全容器兜底、运行期目标拒绝、运行期依赖跳过与配额）用例清单与逐项断言、失败判定
type: Permanent
tags: [云容器, 工作负载, 容器镜像, 执行计划, 配额, 依赖图, API, 契约回归, 测试Spec]
---

# 云容器镜像依赖校验与执行计划配额修复 - API 集成测试 Spec（spec-workload-container-validation-quota-api）

**功能名称**：云容器基础镜像依赖校验与执行计划配额修复（Issue #973）
**关联 PRD**：[[../../product/draft/20270102-workload-container-validation-quota.md]]
**关联实现计划**：[[20270102-fix-workload-container-validation-quota.md]]
**关联技术提案**：[[../proposals/20270102-fix-workload-container-validation-quota.md]]
**关联 Issue**：[Deliay/z-agent-gear#973](https://github.com/Deliay/z-agent-gear/issues/973)
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-workload-container-validation-quota`
**领域模型影响**：无新增领域模型变更；本 spec 验证的 `CloudWorkload` 依赖图/脚本不变量、`CloudContainer.workloadPlan` 仅可执行条目与 `container` 配额口径、`CloudWorkloadLog` 不产生容器节点记录均已由技术提案同步至 `docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（上游提交 `3a1e9777`，与 PRD/提案同分支同 PR）。

> 本 spec 是 [[20270102-fix-workload-container-validation-quota.md]] §3.5/§5 引用的**可独立执行交付物**。用例落点：
> - `tests/api/src/admin-api/workload-container-validation-quota.test.ts`（新增）：`API-WCVQ-ADM1~ADM8`；
> - `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts`（新增）：`API-WCVQ-CC1~CC5`；
> - `tests/api/src/admin-api/cloud-container.test.ts`（既有文件最小更新）：`T-IA8` 错误断言同步为 `workload not found`（实现方案 D3/D13）；
> - `tests/api/src/admin-api/cloud-workload.test.ts`（既有文件最小更新）：L424~429 `T-IA: rejects an unknown workloadId when starting a container` 错误断言同步为 `workload not found`（实现方案 D3/D13）。
>
> **被测产品范围**：`admin-api` GraphQL 工作负载 CRUD（依赖图校验、`CONTAINER` 脚本约束）与 `adminStartCloudContainer`（默认/显式基础镜像解析、`workloads`/`workloadIds` 双路径兼容与配额、容器节点跳过）；`cloud-controller` 内部 REST `POST /internal/containers`（显式 `workloadPlan` 容器拒绝、仅 `workloadIds` 兜底展开跳过容器与配额）与 `POST /internal/containers/:containerId/workloads`（运行期目标容器拒绝、依赖容器跳过与配额）。不包含前端页面交互、纯函数/内存仓储单测细节、真实 K8s 容器启动/脚本执行、迁移/缓存/环境变量变化。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 |
|---|---|---|
| 工作负载依赖全图/反向冲突校验：新建直接/间接多容器拒绝；`B` 依赖 `A`+`ubuntu` 时编辑 `A` 依赖 `nixos` 被拒且原配置不变；多跳反向上游；同镜像多路径/合法调整通过；无关历史多容器脏节点不阻塞其他编辑；依赖上限/自依赖/环/不存在/`CONTAINER` 禁依赖既有规则保持 | admin GraphQL `adminCreateCloudWorkload` / `adminUpdateCloudWorkload` / `adminCloudWorkloads`；MongoDB `cloudworkloads` | API-WCVQ-ADM1、API-WCVQ-ADM2 |
| `CONTAINER` 脚本约束：创建/更新非空 `initScript`/`postScript` 拒绝逐字 `container workload cannot have scripts`；空白归一 `null` 保存成功；历史直写脏 `CONTAINER` 行编辑其他字段被拒、清空脚本后可保存；正常镜像/展示名/可见性编辑成功 | admin GraphQL CRUD；MongoDB `cloudworkloads` | API-WCVQ-ADM3 |
| `adminStartCloudContainer` 默认/显式基础镜像：缺省/空白 `containerKey` 使用 `ubuntu-container` 最新 `containerImage` 并落库 `containerKey='ubuntu-container'`；显式 `nixos-container` 使用其当前镜像；未知/不可用 key 报 `container image is not available: <key>` 且无容器创建；`ubuntu-container` 缺失/无镜像时回落 `WORKER_IMAGE` 不阻断、仍记录 `containerKey='ubuntu-container'` | admin GraphQL `adminStartCloudContainer`；cloud-controller 实际落库 `cloudcontainers` | API-WCVQ-ADM4 |
| `workloads` 路径镜像兼容：不兼容（直接/传递依赖）逐字 `workload is incompatible with selected container: <显式负载名>` 且无容器创建；显式 `container` 节点兼容时跳过/不兼容时拒绝；全选容器节点时计划为空；多容器脏定义拒绝 `workload cannot depend on multiple containers`；显式缺失 `workload not found`；通用负载兼容任意镜像 | admin GraphQL `adminStartCloudContainer(workloads)`；MongoDB `cloudcontainers` | API-WCVQ-ADM5 |
| `workloadIds` 兼容路径：原始输入校验/错误表面（非数组/空串/去重前 >10 → `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`）；去重保序；缺失目标 ID `workload not found`；不兼容/多容器冲突拒绝；10 可执行负载（均依赖容器）成功且落库 `workloadPlan` 无容器；重复 ID 去重成功；仅兼容容器节点时 `workloadPlan=[]`、`workloadIds` 保持选择顺序 | admin GraphQL `adminStartCloudContainer(workloadIds)`；MongoDB `cloudcontainers` | API-WCVQ-ADM6 |
| `workloads` 路径配额：10 条可执行工作负载 + 显式兼容容器节点（11 个选择项）成功，落库计划仅 10 条可执行且无容器、派生 `workloadIds` 无容器；11 条可执行报 `expanded workloads exceed 10` 且无容器创建 | admin GraphQL `adminStartCloudContainer(workloads)`；MongoDB `cloudcontainers` | API-WCVQ-ADM7 |
| 鉴权/参数互斥/用途守卫回归：匿名调用工作负载 CRUD 与启动容器 `Not authenticated`；`purpose` 非 `IDLE` 拒绝；`workloadIds` 与 `workloads` 同时非空报 `workloadIds and workloads cannot both be provided` | admin GraphQL | API-WCVQ-ADM8 |
| 显式 `workloadPlan` 含 `container` 条目：`400 INVALID_WORKLOAD`（既有 generic 文案）且不创建容器 | cloud-controller `POST /internal/containers`；MongoDB `cloudcontainers` | API-WCVQ-CC1 |
| 仅 `workloadIds` 兜底展开跳过 `container` 与配额：10 可执行（均依赖容器）成功、返回/落库 `workloadPlan` 仅可执行条目无容器、`workloadIds` 选择顺序落库；11 可执行（即使依赖含容器）仍 `400 INVALID_WORKLOAD` / `expanded workloads exceed 10`；全显式容器时返回/落库 `workloadPlan=[]`、`workloadIds` 保持选择顺序 | cloud-controller `POST /internal/containers`；MongoDB `cloudworkloads`、`cloudcontainers` | API-WCVQ-CC2、API-WCVQ-CC3 |
| 运行期安装：目标 `container` 返回 `400 INVALID_WORKLOAD` / 逐字 `container workload cannot be installed at runtime`，不调用执行批次、无执行日志；标准目标依赖含容器时成功，`items`/执行日志不含容器，10 可执行（9 叶 + 根，均依赖/关联容器）成功且无容器条目 | cloud-controller `POST /internal/containers/:containerId/workloads`；MongoDB `cloudworkloads`、`cloudcontainers`、`cloudworkloadlogs` | API-WCVQ-CC4、API-WCVQ-CC5 |
| 既有 API 回归：`cloud-container.test.ts` `T-IA8` 与 `cloud-workload.test.ts` L424~429 `T-IA: rejects an unknown workloadId` 断言更新为 `workload not found`；既有 `tests/api` 工作负载/容器/内部 API 套件全绿；契约/SDL 静态守卫（由单测与 `graphql:check` 覆盖，见实现方案 §5） | `tests/api/src/admin-api/cloud-container.test.ts`、`tests/api/src/admin-api/cloud-workload.test.ts`、既有 `tests/api` 文件 | 两处既有断言更新 + 既有全量回归 |

### 1.2 不在本 spec 范围

- **前端界面/交互**：管理后台工作负载表单错误展示、启动云容器对话框、agent-web 工作负载设置/新建云容器弹窗均无生产代码改动；由既有前端 unit/browser 与非本 spec 的既有 API 回归覆盖。
- **服务层纯函数与内存仓储细节**：`assertDependencyGraphValid` 的受影响集合算法、`assertWorkloadsCompatibleWithContainer` 全分支、admin `resolveWorkloadPlan` 容器跳过/配额边界、cloud-controller `resolveFallbackWorkloadPlan`/`resolveRuntimeWorkloadPlan` 纯函数、`WorkloadDispatcher` 四处纵深跳过（history/excess plan）由 `servers/admin-api` 与 `servers/cloud-controller` 单测覆盖（实现方案 §3.2.2 / §3.2.4、§4.1）；本 spec 通过真实 GraphQL/内部 REST + Mongo 可观察结果验证。
- **历史脏数据在真实执行中的跳过结果**：Aspire 测试以 `K8S_ENABLED=false` 运行且无真实 worker 回连；`WorkloadDispatcher` 对历史计划的跳过由单测（含内存日志/emit 断言）覆盖；本 spec 验证新写入不产生容器条目与运行期拒绝/过滤。
- **真实 K8s 容器启动、脚本执行与镜像拉取**：本 spec 只断言 `cloudcontainers` 落库状态/响应与 `cloudworkloadlogs` 记录集合；不验证容器内脚本执行与真实 worker `workload:run` 回执。
- **数据库迁移/索引/缓存/环境变量**：本需求零 schema/索引/迁移/缓存/新 env；不测试不存在的新字段/迁移记录/错误码枚举。
- **`tests/e2e`**：不新增 E2E；上线后人工冒烟见实现方案 §7.3。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接使用 Docker 命令**；`tests/api` 强制串行（`fileParallelism: false`），**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

```bash
# 1) 仅 Aspire 编排服务（端口以 aspire describe 为准）
aspire start && aspire wait admin-api agent-api cloud-controller && aspire wait controller-api
aspire describe admin-api
aspire describe cloud-controller

# 2) 注入 tests/api 环境变量后串行执行（示例端口按 aspire describe 替换）
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
CLOUD_CONTROLLER_URL=http://localhost:10004 \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<cloud-controller internal token> \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongo uri with tlsAllowInvalidCertificates=true> \
ADMIN_INITIAL_PASSWORD=<admin initial password> \
pnpm --dir tests/api test
# 仅跑本 spec（仍须串行且服务已就绪）：
# pnpm --dir tests/api test -- workload-container-validation-quota
```

- **门控口径**：
  - `tests/api/src/admin-api/workload-container-validation-quota.test.ts`：`describe.skipIf(!HAS_MONGO)`（核心用例依赖 `MONGODB_URI` 读取预设/落库 `cloudcontainers`/`cloudworkloads` 与受控恢复）；`ensureAdminLogin()` 需要 `ADMIN_API_URL` 与 `ADMIN_INITIAL_PASSWORD`（首次）或已归一化的 `AdminTestPass123`；缺少 `MONGODB_URI` 时整套显式跳过并在标题标注原因；环境齐全时必须执行全部核心用例，不得以 skip 规避断言。
  - `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts`：`describe.skipIf(!TOKEN || !HAS_MONGO)`（`TOKEN=process.env.CLOUD_CONTROLLER_INTERNAL_TOKEN`、`HAS_MONGO=Boolean(process.env.MONGODB_URI)`），与服务内部 API 既有套件同口径；缺参时显式跳过而非静默假绿。
- **服务配置不变**：不新增测试开关、不修改 Aspire/admin-api/cloud-controller 启动参数、不新增生产 env；`K8S_ENABLED=false` 由 Aspire 既有配置注入。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `ADMIN_API_URL` | 必需（admin suite） | `admin-api` GraphQL 地址（默认 `http://localhost:10003/graphql`） |
| `ADMIN_INITIAL_PASSWORD` | 首次运行必需（admin suite） | 既有 `ensureAdminLogin()` 归一化管理员密码；管理员 token 用于全部 admin API 用例 |
| `MONGODB_URI` | **两套核心用例必需** | DB 断言/受控夹具（`cloudworkloads`、`cloudcontainers`、`cloudworkloadlogs`）；Aspire 自签 TLS 需按 `tests/api/AGENTS.md` 追加 `tlsAllowInvalidCertificates=true` |
| `CLOUD_CONTROLLER_URL` | 必需（cloud-controller suite） | `cloud-controller` 内部 REST 基础地址（默认 `http://localhost:10004`，不带 `/internal`） |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | 必需（cloud-controller suite） | 内部 REST Bearer token（与 Aspire `internal-api-token` 一致）；缺省时套件显式 skip |
| `INTERNAL_API_TOKEN` / `API_URL` / `CONTROLLER_API_URL` | 可选（本 spec 不直接使用，既有全套件使用） | 按 `tests/api/AGENTS.md` 注入以支持全量回归 |
| `WORKER_IMAGE` | 由服务进程读取（测试进程无需） | `adminStartCloudContainer` 缺省 fallback 由 cloud-controller 使用其配置的 `WORKER_IMAGE`；本 spec 断言 `image` 非空且与落库一致，不硬编码镜像值 |
| 新增/修改/删除环境变量 | **无** | 与实现方案 §7.6 一致；不新增任何 env/Secret/端口/镜像/CI 配置 |

## 3. 数据准备（fixtures）

| # | 项 | 内容 | 约束/清理 |
|---|---|---|---|
| F1 | 管理员登录与 GraphQL helper | `tests/api/src/admin-api/helpers.ts` 的 `ensureAdminLogin()` 取得归一化管理员 token；`adminGql` 发起 GraphQL 请求；所有 admin 用例 `beforeAll` 获取一次 token | 不改动管理员密码/账户以外的全局状态；套件串行 |
| F2 | 预置基础镜像工作负载基线 | 通过 admin GraphQL `adminCloudWorkloads` 查询（选择 `id name displayName workloadKind containerKey containerImage initScript postScript dependsOnWorkloadIds isPreset`）定位 `containerKey='ubuntu-container'` 与 `containerKey='nixos-container'` 的 `CONTAINER` 预置文档；记录 `id`/`name`/`containerImage` 原值；并直读 DB 校验 `workloadKind='container'`、非空 `containerImage`（若预置缺失/无镜像直接 FAIL，不跳过） | 不删除预置；仅在 `API-WCVQ-ADM4` 中受控修改 `ubuntu-container.containerImage`（通过 admin GraphQL 或直接 DB），`try/finally` 恢复原值并回读验证；其他用例只读 |
| F3 | 自定义工作负载共享夹具（admin suite） | 通过 admin GraphQL `adminCreateCloudWorkload` 创建（名称/`containerKey`/`clone 参数`按 `<suffix>` 唯一，均 `visibility:'PUBLIC'`；记录返回 `.id`）：<br>• `ubuntuStd`：`STANDARD`，`initScript:'echo ubuntu-bound'`，`dependsOnWorkloadIds:[ubuntuPreset.id]`<br>• `nixosStd`：`STANDARD`，`initScript:'echo nixos-bound'`，`dependsOnWorkloadIds:[nixosPreset.id]`<br>• `genericStd`：`STANDARD`，`initScript:'echo generic'`，`dependsOnWorkloadIds:[]`（无镜像依赖）<br>• `tenUbuntuWorkloads`：10 条 `STANDARD`（`initScript:'echo w<i>'`，均 `dependsOnWorkloadIds:[ubuntuPreset.id]`）<br>• `eleventhUbuntuWorkload`：1 条 `STANDARD` 同样依赖 `ubuntuPreset.id`（用于超限负例）<br>• `dirtyMultiStd`：直接 DB 插入（见 F7）仅用于多容器冲突拒绝用例，避免被 admin 写入校验拦截 | `beforeAll`/测试内创建并登记 id；`afterAll` 通过 `adminDeleteCloudWorkload` 逆序删除（若删除失败按 `_id` 受控 DB 清理并记录，清理失败使测试失败）；不修改内置预置依赖/脚本（除 F2/F4 受控临时字段恢复） |
| F4 | 受控预置镜像变更夹具 | 在 `API-WCVQ-ADM4` 中：记录 `ubuntu-container` 原 `containerImage`（非空）；① 通过 `adminUpdateCloudWorkload(ubuntuPreset.id, { containerImage: 'registry.example.test/ubuntu-worker:<suffix>' })` 更新为唯一合法镜像地址并查询确认；② fallback 子用例中直接 DB `$set: { containerImage: null }` 临时制造缺失镜像（`findContainerByKey` DTO `containerImage:null`），不改其他字段 | 每个子用例 `try/finally` 精确恢复原 `containerImage`（GraphQL 更新或 DB `$set` 原值），恢复后回读 DB 断言等于原值；恢复失败使测试失败；临时修改仅在本 suite 串行环境生效，结束不残留 |
| F5 | 创建/销毁容器追踪 | admin suite 每次 `adminStartCloudContainer` 成功后登记容器 id；`afterEach`/`finally` 用 `adminDestroyCloudContainer(id)` 清理，失败按 `_id` 受控 DB `deleteOne` 兜底并记录；`afterEach` 中任何失败断言不得留下容器或动态工作负载 | 失败用例（校验拒绝）调用前记录 `cloudcontainers` 文档数/相关 id 集合，调用后断言未新增；销毁失败不静默 |
| F6 | 历史脏 `CONTAINER` 行 | `API-WCVQ-ADM3` 中直写 DB 插入 `workloadKind:'container'`、唯一 `containerKey`/`containerImage`/`name`、`initScript:'echo legacy-script'`、`postScript:null`、`isPreset:false`、`visibility:'public'`、`dependsOnWorkloadIds:[]`、时间戳；记录 `_id` | `finally` 按 `_id` 删除；同时验证通过 GraphQL 编辑需显式清空脚本后成功 |
| F7 | 多容器冲突历史脏定义 | 直写 DB 插入 `workloadKind:'standard'`、`initScript:'echo dirty'`、`dependsOnWorkloadIds:[ubuntuPresetObjectId, nixosPresetObjectId]`、唯一 `name`；分别用于：① `API-WCVQ-ADM2` 无关脏节点容忍（编辑另一条干净工作负载）；② `API-WCVQ-ADM5`/`ADM6` 被选中负载冲突拒绝；③ cloud-controller suite 另由 F8 自建定义，不共享本夹具 | 按 `_id` 在 `finally` 删除；断言不影响其它用例；不通过 admin CRUD 创建（会被新校验拒绝） |
| F8 | cloud-controller 工作负载定义夹具（cloud-controller suite） | 直接向共享 Mongo `cloudworkloads` 插入（字段含 `_id: new ObjectId()`、唯一 `name`、`workloadKind:'container'|'standard'`、`initScript`/`postScript`、`paramSchema:[]`、`dependsOnWorkloadIds: ObjectId[]`、`containerKey`/`containerImage`（容器行）、`createdAt`/`updatedAt`）并记录所有 id：<br>• `containerA`：`workloadKind:'container'`，`initScript:null`、`postScript:null`，唯一 `containerKey:'qa-container-<suffix>'`、`containerImage:'registry.example.test/qa-worker:<suffix>'`<br>• `stdDepA`、`stdDepB`：`workloadKind:'standard'`，`initScript:'echo dep'`，依赖 `[containerA]`<br>• `tenExec`：10 条 `STANDARD`，各 `initScript:'echo exec-<i>'`，均依赖 `[containerA]`<br>• `rootTooMany`：`STANDARD`，`initScript:'echo too-many'`，依赖 10 条 `STANDARD` 叶子（`dep-0..dep-9`）+ `containerA`（展开为 11 可执行 + 1 容器 → 超限）<br>• `dep-0..dep-9`：10 条 `STANDARD` 叶子，`initScript:'echo leaf-<i>'`，依赖 `[]`<br>• `rootQuotaRuntime`：`STANDARD`，`initScript:'echo root'`，依赖 `dep-0..dep-8`（共 9 条叶子，不含 `dep-9`）与 `containerA`（展开为 9 叶 + 根 = 10 条可执行 + 1 容器 → 运行期应成功）<br>（可复用同一组夹具；所有 ID 为合法 24 hex ObjectId，供 `workloadIds`/`workloadId`/`workloadPlan` 使用） | 套件 `afterAll`/每用例 `finally` 对 `cloudworkloads` 按 `_id` `deleteMany`；创建容器后在 `finally` 清理 `cloudcontainers`/`cloudworkloadlogs`（见 F9）；不触碰 F2 预置与其它套件定义 |
| F9 | cloud-controller 容器记录与清理 | 通过真实 `POST /internal/containers` 创建的容器记录 id；正常用例结束时 `DELETE /internal/containers/:id`；`API-WCVQ-CC4`/`CC5` 运行期用例需在线状态与可能进入 `initializing`（无真实 worker 回连），测试前后可用受控 DB 直写 `cloudcontainers` 将测试容器置 `status:'online'`/`connectedAt` 并在 `finally` 删除该测试容器及其 `cloudworkloadlogs`（按 `containerId: new ObjectId(containerId)` 查询/删除）以隔离环境；记录所有清理动作 | 仅清理本用例创建的 `_id`；不得批量删除/修改其它容器记录；清理失败使测试失败；无残留运行中容器/日志 |
| F10 | 跳过/拒绝用例副作用基线 | 每个拒绝用例记录：`cloudcontainers.countDocuments()`（admin suite 全局计数；cloud-controller suite 可按 `name`/记录 id 集合/集合计数）；对 admin 启动拒绝还可记录 `cloudworkloads` 对应文档（依赖用例）未变化；运行期容器拒绝用例记录该容器 `cloudworkloadlogs.countDocuments({ containerId: new ObjectId(containerId) })` 基线（0）与容器状态（`cloudworkloadlogs.containerId` 为 Mongo `ObjectId`，统一转 ObjectId 查询） | 调用后逐项比对未改变；若出现新容器/新日志/数据变更即失败；测试结束所有 fixtures 清理完毕 |

> 数据准备纪律：不创建新集合/字段/索引/迁移；正常业务结果（工作负载 CRUD、容器启动、运行期安装）只经真实 GraphQL/内部 REST 产生；仅 F2/F4/F6/F7/F8/F9 的受控 DB 夹具、临时字段修改与清理允许直写，必须在代码注释说明原因并 `finally` 恢复/清理；不执行 `syncIndexes`、不连接真实 K8s、不删除内置预置；失败断言不得留下临时容器/工作负载/脏数据/被改镜像。

## 4. 用例清单与断言

> 所有 admin 用例位于 `tests/api/src/admin-api/workload-container-validation-quota.test.ts`，cloud-controller 用例位于 `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts`。API 调用 `await` 串行执行；用例建议 `30_000~60_000ms` 超时；`<suffix>` 为夹具唯一后缀。错误文案断言按本文逐字（GraphQL `errors[0].message`；内部 REST `body.error`/`body.message`）。

### API-WCVQ-ADM1：依赖图直接/间接多容器拒绝与反向冲突拦截

- **前置**：F1/F2/F3；创建容器工作负载 `A`（`STANDARD`，`initScript:'echo A'`，`dependsOnWorkloadIds:[]`，唯一名）与 `B`（`STANDARD`，`initScript:'echo B'`，`dependsOnWorkloadIds:[A.id, ubuntuPreset.id]`）；创建 `C`（`STANDARD`，`initScript:'echo C'`，`dependsOnWorkloadIds:[B.id]`）；记录 `A.dependsOnWorkloadIds` 初始 `[]` 与 `B`/`C` 文档；F10 基线。
- **步骤**：
  1. `adminCreateCloudWorkload` 创建 `D`：`STANDARD`、`initScript:'echo D'`、`dependsOnWorkloadIds:[ubuntuPreset.id, nixosPreset.id]`（直接双容器）。
  2. `adminCreateCloudWorkload` 创建 `E`：`STANDARD`、`initScript:'echo E'`、`dependsOnWorkloadIds:[ubuntuStd.id, nixosStd.id]` 或经 `A`/中间节点传递到两个容器（使用 F3 `ubuntuStd`/`nixosStd` 已存在依赖）→ 传递双容器。
  3. `adminUpdateCloudWorkload(A.id, { dependsOnWorkloadIds:[nixosPreset.id] })`（反向冲突：B 仍依赖 A+ubuntu，A 改为依赖 nixos 会让 B 同时传递依赖 ubuntu+nixos）。
  4. 查询 `adminCloudWorkloads` 与 DB `cloudworkloads.findById(A.id)` 核对 A/B 状态；尝试更新 `A` 为依赖同镜像 `ubuntuStd.id`（或依赖 `ubuntuPreset.id` 加同镜像节点）验证合法修改可保存？本用例聚焦反向拒绝，合法修改见 ADM2。
- **断言**：
  - 步骤 1/2 均返回 GraphQL error，`errors[0].message` 逐字 `workload cannot depend on multiple containers`；`adminCloudWorkloads` 不含 `D`/`E` 对应 name（未落库）；`cloudworkloads` 无新增文档。
  - 步骤 3 返回 GraphQL error，`errors[0].message` 逐字 `workload cannot depend on multiple containers`；DB 中 `A.dependsOnWorkloadIds` 仍为空数组（`[]`），`A.initScript`/`name` 不变；`B.dependsOnWorkloadIds` 仍为 `[A.id, ubuntuPreset.id]`（顺序一致）；`C.dependsOnWorkloadIds` 仍为 `[B.id]`。
  - 多跳反向：`C`（依赖 `B`，`B` 依赖 `A`）存在时步骤 3 同样拒绝，且 `C`/`B` 均未改变。
  - 既有规则：本用例不改变 `CONTAINER` 禁依赖（创建 `CONTAINER` 传 `dependsOnWorkloadIds:[ubuntuPreset.id]` 仍返回 `container workload cannot have dependencies`，无新增文档）；依赖 ≤5/自依赖/不存在/环仍由既有套件与 ADM2 回归。
- **对应验收**：PRD 功能点 1 验收 1/2/4；技术提案 §5.1 / §8；实现方案 D1。

### API-WCVQ-ADM2：同镜像多路径/合法调整与无关历史脏数据容忍

- **前置**：F1/F2/F3/F7；F7 插入无关历史脏节点 `dirtyMultiStd`（依赖 ubuntu+nixos）并记录 `_id`；创建干净 `CleanA`（`STANDARD`，`initScript:'echo clean-a'`，无依赖）、`CleanB`（依赖 `CleanA`）、`CleanC`（依赖 `CleanB`）与 `Same1`（依赖 ubuntuPreset）、`Same2`（依赖 `[Same1.id, ubuntuPreset.id]`，同镜像多路径）。
- **步骤**：
  1. `adminUpdateCloudWorkload(CleanA.id, { dependsOnWorkloadIds:[ubuntuPreset.id] })`（无关脏节点存在时编辑干净节点）。
  2. `adminUpdateCloudWorkload(CleanA.id, { dependsOnWorkloadIds:[] })`（清除依赖）。
  3. 创建 `Same2`（已依赖 `Same1` + ubuntu；若前置创建失败则在此创建断言成功）验证多路径同一镜像允许；再 `adminUpdateCloudWorkload(Same2.id, { dependsOnWorkloadIds:[Same1.id] })` 保留同镜像依赖成功。
  4. 创建通用负载 `Generic`（无依赖）后 `adminUpdateCloudWorkload(Generic.id,{dependsOnWorkloadIds:[ubuntuPreset.id]})` 成功；反向创建/更新超过 5 个依赖（6 个已存在 id）返回 `too many dependencies`；自依赖返回 `workload cannot depend on itself`；不存在的依赖返回 `dependency workload not found`；构造 `X`→`Y` 后更新 `Y` 依赖 `X` 形成环返回 `dependency cycle detected`（环路径使用工作负载 **ID** 而非名称，期望 `dependency cycle detected: <Y.id> -> <X.id> -> <Y.id>` 或等价含 `X.id`/`Y.id` 的环路径，与既有口径一致）。
- **断言**：
  - 步骤 1/2 成功（无 GraphQL `errors`）；回读 `CleanA.dependsOnWorkloadIds` 分别为 `[ubuntuPreset.id]`、`[]`；`CleanB`/`CleanC` 未变；`dirtyMultiStd` 文档未被修改（仍为 `[ubuntuPreset.id, nixosPreset.id]`）。
  - 步骤 3 `Same2` 创建/更新成功，回读依赖正确；同一容器多路径不误报冲突。
  - 步骤 4 合法更新成功；超限/自依赖/缺失/环各返回逐字既有错误文案且对应文档未改变（超限/自依赖/缺失不落库/不更新；环更新后 `Y.dependsOnWorkloadIds` 保持原值）；无 GraphQL `internal error`/CastError。
  - 所有先前创建的临时工作负载/Clean 系列在 `afterAll` 清理；`dirtyMultiStd` 在 `finally` 删除且删除后计数确认。
- **对应验收**：PRD 功能点 1 验收 3/4、异常边界「通过多条依赖链最终指向同一个容器镜像」；技术提案 §5.1；待确认 #1；实现方案 D1。

### API-WCVQ-ADM3：容器镜像工作负载禁止脚本（创建/更新/历史脏行）

- **前置**：F1；F5/F10；F6 直写历史脏 `container` 行（`initScript:'echo legacy-script'`）并记录 `_id`；准备一个合法自定义容器（唯一 `containerKey:<key>`、`containerImage:registry.example.test/custom:<suffix>`）用于更新成功路径（可于步骤内创建，记录 id 清理）。
- **步骤**：
  1. `adminCreateCloudWorkload` 创建 `CONTAINER`（唯一 key/image）带 `initScript:'echo bad'` → 断言拒绝；另创建带 `postScript:'echo bad'` → 断言拒绝；两者均唯一 name/key，失败后确认无文档。
  2. `adminCreateCloudWorkload` 创建 `CONTAINER`（唯一 key/image）带 `initScript:'   \n\t'`、`postScript:'  '` → 应成功且返回 `initScript===null`、`postScript===null`；该合法容器用于步骤 3 更新。
  3. `adminUpdateCloudWorkload(validContainer.id, { initScript:'echo bad' })` → 拒绝且 `initScript` 保持 `null`、`containerImage`/`displayName` 不变；`adminUpdateCloudWorkload(validContainer.id, { postScript:'echo bad' })` → 拒绝；`adminUpdateCloudWorkload(validContainer.id, { containerImage:'registry.example.test/custom:<suffix>-v2', displayName:'<suffix>-updated' })` → 成功且读回新值、脚本仍 null。
  4. 历史脏行：`adminUpdateCloudWorkload(dirtyContainerId, { displayName:'<suffix>-edited' })`（不传脚本）→ 拒绝逐字 `container workload cannot have scripts`，DB 该行 `displayName`/`initScript` 未变；随后 `adminUpdateCloudWorkload(dirtyContainerId, { displayName:'<suffix>-edited', initScript: null })` → 成功，读回 `displayName` 更新、`initScript===null`；再验证传空白 `initScript:'  '` 也可归一清空/保存（如另建脏行或在同一行设置回脚本后测试，按实现构造）。
- **断言**：
  - 步骤 1 两次创建均 GraphQL error，`errors[0].message` 逐字 `container workload cannot have scripts`；`cloudworkloads` 无对应文档（按唯一 name/key 查询）；未产生任何容器。
  - 步骤 2 成功无 `errors`，返回 `workloadKind==='CONTAINER'`、`initScript===null`、`postScript===null`；DB 字段同为 null（空白已被归一）。
  - 步骤 3 每次非法更新返回逐字 `container workload cannot have scripts` 且 DB 文档保持调用前快照；合法更新成功并读回新 `containerImage`/`displayName`，`initScript`/`postScript` 仍 null。
  - 步骤 4 未清空脚本的编辑被拒绝且 DB 未变；显式 `null`/空白清空脚本的编辑成功且读回清除后的状态；历史脏行最终清理删除。
  - 无 GraphQL `500`/`internal error`；错误消息不含脚本内容/堆栈。
- **对应验收**：PRD 功能点 4 验收 1~4；技术提案 §5.2 / §8；实现方案 D2。

### API-WCVQ-ADM4：`adminStartCloudContainer` 默认 Ubuntu 镜像、显式 key 与 fallback warn

- **前置**：F1/F2/F4/F5/F10；`ubuntuPreset`/`nixosPreset` 原始 `containerImage` 已捕获（非空）；GraphQL mutation 选择 `id name status purpose containerKey image workloads { id name }`。
- **步骤**：
  1. **默认最新镜像**：`try` 通过 `adminUpdateCloudWorkload(ubuntuPreset.id,{ containerImage:newUbuntuImage })` 更新并查询回读；调用 `adminStartCloudContainer({ purpose:'IDLE' })`（不传 `containerKey`、不传工作负载）；读回容器响应与 DB `cloudcontainers.findOne({_id: containerId})`；销毁容器；`finally` 恢复 `ubuntuPreset.containerImage` 为原值并回读确认。
  2. **显式 NixOS key**：调用 `adminStartCloudContainer({ purpose:'IDLE', containerKey:'nixos-container' })`；断言响应 `containerKey==='nixos-container'` 且 `image===nixosPreset.containerImage`；DB 落库一致；销毁。
  3. **显式空白 key 按缺省**：调用 `adminStartCloudContainer({ purpose:'IDLE', containerKey:'   ' })`（在步骤 1 恢复原 Ubuntu 镜像后）；断言与步骤 1 默认语义一致，`containerKey==='ubuntu-container'`、`image` 等于当前 `ubuntuPreset.containerImage`；销毁。
  4. **显式不存在/不可用 key**：记录 `cloudcontainers.countDocuments()` 基线；调用 `adminStartCloudContainer({ purpose:'IDLE', containerKey:'ghost-<suffix>' })`（唯一 key，确保不存在）；断言拒绝；再次计数。
  5. **缺省 fallback**：`try` 直读 `ubuntu-container` DB 文档记录原 `containerImage`（应非空），受控 `$set:{containerImage:null}`；调用 `adminStartCloudContainer({ purpose:'IDLE' })`；断言成功、`containerKey==='ubuntu-container'`、`typeof image==='string' && image.length>0`；直读 DB 断言 `containerKey==='ubuntu-container'` 且 `image` 等于响应 image 非空；销毁；`finally` 恢复原 `containerImage` 并回读确认。
- **断言**：
  - 步骤 1 成功，响应与 DB `containerKey==='ubuntu-container'`、`image===newUbuntuImage`（管理员改镜像后缺省入口使用最新地址）；容器 `purpose==='IDLE'`；无 GraphQL `errors`。
  - 步骤 2 成功，`containerKey==='nixos-container'`、`image===nixosPreset.containerImage`；与 Ubuntu 镜像互不串用。
  - 步骤 3 成功，空白 key 归一缺省，`containerKey==='ubuntu-container'`、`image` 等于当前 Ubuntu 配置；不报错。
  - 步骤 4 返回 GraphQL error，`errors[0].message` 逐字 `container image is not available: ghost-<suffix>`；`cloudcontainers` 文档数调用前后相等（未创建容器/无计费/无生命周期副作用）。
  - 步骤 5 成功，容器以控制面 `WORKER_IMAGE` 兜底启动：`containerKey==='ubuntu-container'`、`image` 非空且 DB 落库一致；不因预置镜像缺失阻断（fallback 结构化 warn 字段由 admin resolver 单测断言，API 层仅验证行为不中断；本用例不读取服务日志）。
  - 所有临时修改镜像字段均恢复为原值；无残留容器；每次成功启动容器均已销毁。
- **对应验收**：PRD 功能点 2 验收 1/2、异常边界「默认基础镜像缺失/无镜像兜底」；技术提案 §5.3 / §8；实现方案 D5/F2/F4/F17。

### API-WCVQ-ADM5：`workloads` 路径镜像兼容、容器节点跳过与冲突拒绝

- **前置**：F1/F2/F3/F5/F7/F10；共享夹具 `ubuntuStd`/`nixosStd`/`genericStd` 已创建；`ubuntuPreset`/`nixosPreset` 镜像为原值；可选构造多容器脏 `dirtyMultiStd` 并登记清理。
- **步骤**：
  1. 目标默认（不传 `containerKey`，目标 `ubuntu-container`）：调用 `adminStartCloudContainer({ purpose:'IDLE', workloads:[{ workloadId: nixosStd.id }] })` → 断言拒绝；记录容器计数未变。
  2. 目标显式 `nixos-container`：调用 `workloads:[{ workloadId: ubuntuStd.id }]` → 断言拒绝；调用 `workloads:[{ workloadId: genericStd.id }]` → 应成功（通用负载兼容任意镜像），断言 `containerKey==='nixos-container'`、`image===nixosPreset.containerImage`、DB `workloadPlan` 含 `genericStd.id` 且无容器节点；销毁。
  3. 显式兼容容器节点：目标默认，调用 `workloads:[{ workloadId: ubuntuPreset.id }]` → 应成功；断言 DB `cloudcontainers.workloadPlan` 为 `[]`、`workloadIds` 为 `[]`（派生仅可执行条目，容器节点不进入计划）；响应无 `errors`；销毁。
  4. 显式不兼容容器节点：目标默认，调用 `workloads:[{ workloadId: nixosPreset.id }]` → 拒绝逐字 `workload is incompatible with selected container: ${nixosPreset.name}`；容器计数不变。
  5. 显式不存在选择：调用 `workloads:[{ workloadId: new ObjectId().toString() }]` → 拒绝逐字 `workload not found`；容器计数不变。
  6. 多容器脏定义：直写 DB 插入 `dirtyMultiStd`（`STANDARD` 依赖 ubuntu+nixos，`initScript:'echo dirty'`），调用 `workloads:[{ workloadId: dirty.id }]` → 拒绝逐字 `workload cannot depend on multiple containers`；容器计数不变；`finally` 删除 dirty。
  7. 传递依赖不兼容：创建 `transNixos`（`STANDARD` 依赖 `nixosStd.id`，`initScript:'echo trans'`），目标默认调用 `workloads:[{ workloadId: transNixos.id }]` → 拒绝逐字 `workload is incompatible with selected container: ${transNixos.name}`；清理该工作负载。
- **断言**：
  - 所有拒绝场景返回 GraphQL error 且文案逐字匹配；调用前后 `cloudcontainers` 计数/文档集合无新增；未调用控制面创建容器（无 `id` 返回/无新记录）；相关工作组工作负载依赖/脚本未变化。
  - 步骤 2 通用负载成功：`containerKey`/`image` 正确；DB `workloadPlan` 仅含 `genericStd.id`（`implicit:false`、`required:false`）；`workloadIds` 仅可执行条目。
  - 步骤 3 容器节点兼容视为镜像声明跳过：成功且 DB `workloadPlan===[]`、`workloadIds===[]`；响应 `workloads` 为空数组（按计划派生）。
  - 步骤 6 多容器冲突优先于不兼容返回冲突文案；`dirtyMultiStd` 文档清理完成。
  - 步骤 7 传递依赖场景错误名为显式被选负载 `transNixos.name`；无容器创建。
  - 成功创建容器均销毁；无残留临时工作负载。
- **对应验收**：PRD 功能点 2 验收 3/5、异常边界「工作负载未绑定容器镜像」「所选负载不兼容」；技术提案 §5.3 / §8；实现方案 D3/D4/D5。

### API-WCVQ-ADM6：`workloadIds` 兼容路径校验顺序、镜像兼容与兜底配额

- **前置**：F1/F2/F3/F5/F7/F10；`tenUbuntuWorkloads` 10 条均依赖 `ubuntuPreset.id`；`nixosStd` 依赖 nixos；`ubuntuPreset.id`；均记录原始顺序。
- **步骤**：
  1. **10 可执行 + 容器依赖兜底配额**：调用 `adminStartCloudContainer({ purpose:'IDLE', workloadIds:[...tenUbuntuWorkloads.map(w=>w.id)] })`；断言成功、`containerKey==='ubuntu-container'`、`image===ubuntuPreset.containerImage`；直读 DB 该容器 `workloadPlan` 长度 10、所有 `workloadId` ∈ 10 条可执行 id、不含 `ubuntuPreset.id`；`workloadIds` 等于输入选择顺序（10 条，不含容器）；销毁。
  2. **去重保序**：调用 `workloadIds:[ten[0].id, ten[1].id, ten[0].id]`；断言成功；DB 落库 `workloadIds` 等于 `[ten[0].id, ten[1].id]`，`workloadPlan` 长度 2 且无容器；销毁。
  3. **仅兼容容器节点**：调用 `workloadIds:[ubuntuPreset.id]`；断言成功；DB `workloadPlan===[]`，`workloadIds` 保持选择顺序 `[ubuntuPreset.id]`（兼容旧调用落库语义不变）；容器正常创建；销毁。
  4. **非法原始输入**（每次前后记录 `cloudcontainers` 计数并断言不变）：(a) 去重前长度 11：`workloadIds:[ten[0].id, ...ten[0].id]` 共 11 项（可用同 id 重复 11 次，确保 `raw.length=11 > 10`）；(b) 空字符串元素 `['']`；(c) 可选：非数组无法经 GraphQL 传入，由单测/内部 API 既有测试覆盖。断言均返回 GraphQL error 且 `errors[0].message` 逐字 `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`，无容器创建。
  5. **未知目标 ID**：`workloadIds:[new ObjectId().toString()]`；断言 GraphQL error 逐字 `workload not found`；`cloudcontainers` 计数不变。
  6. **镜像不兼容**：目标默认，`workloadIds:[nixosStd.id]`；断言拒绝逐字 `workload is incompatible with selected container: ${nixosStd.name}`；计数不变。
  7. **多容器冲突脏定义**：直写 DB 插入 `dirtyMultiStd`（依赖 ubuntu+nixos）；`workloadIds:[dirty.id]`；断言拒绝逐字 `workload cannot depend on multiple containers`；计数不变；`finally` 删除 dirty。
- **断言**：
  - 步骤 1 成功且 DB 计划只含 10 条可执行、无容器节点；`workloadIds` 选择顺序落库与契约 A.2.2 兼容语义一致；响应无 `errors`。
  - 步骤 2 成功且落库/计划均去重保序（不重复执行同一负载）。
  - 步骤 3 成功且 `workloadPlan===[]`；`workloadIds` 选择顺序包含容器是兼容旧调用既有语义（不要求计划含容器）；不产生初始化工作负载记录；容器可正常启动。
  - 步骤 4 两项非法输入均返回逐字错误文案且无容器创建（顺序校验先于存在性/兼容性；不触达控制面创建路径/无副作用）；步骤 5~7 分别逐字返回 `workload not found`、不兼容（显式负载名）、多容器冲突；均无容器新增。
  - 所有成功创建的容器销毁；`dirtyMultiStd` 清理完成；无遗留工作负载。
- **对应验收**：PRD 功能点 2 验收 5、功能点 3 验收 2、异常边界「旧调用/仅工作负载列表」；技术提案 §3.1.2 / §5.3 / §5.4 / §8；待确认 #6；实现方案 D3。

### API-WCVQ-ADM7：`workloads` 路径 10 真实负载 + 容器显式不占配额

- **前置**：F1/F2/F3/F5/F10；`tenUbuntuWorkloads`（10 条均可执行且依赖 `ubuntuPreset.id`）与 `eleventhUbuntuWorkload`；`ubuntuPreset` 镜像为原值。
- **步骤**：
  1. 调用 `adminStartCloudContainer({ purpose:'IDLE', workloads:[...tenUbuntuWorkloads.map(w=>({ workloadId:w.id })), { workloadId: ubuntuPreset.id }] })`（11 个 `workloads` 选择项：10 可执行 + 1 兼容容器节点，目标默认 Ubuntu）；断言成功后读 DB `cloudcontainers` 该容器 `workloadPlan`/`workloadIds`；销毁。
  2. 调用 `adminStartCloudContainer({ purpose:'IDLE', workloads:[...tenUbuntuWorkloads.map(w=>({ workloadId:w.id })), { workloadId: eleventhUbuntuWorkload.id }] })`（11 条可执行；也可含 `ubuntuPreset.id` 继续含容器，确保仍超限）→ 断言拒绝；记录 `cloudcontainers` 计数不变。
- **断言**：
  - 步骤 1 成功无 `errors`，`containerKey==='ubuntu-container'`；DB `workloadPlan` 恰好 10 条、workloadId 集合等于 10 条可执行 id、不含 `ubuntuPreset.id`；DB `workloadIds` 恰好 10 条派生可执行 id、不含 `ubuntuPreset.id`；响应 `workloads` 不含容器项（按可执行计划派生）。
  - 步骤 2 返回 GraphQL error，`errors[0].message` 逐字 `expanded workloads exceed 10`；`cloudcontainers` 无新增记录（未创建容器/无计费副作用）。
  - 成功容器销毁；无临时工作负载残留。
- **对应验收**：PRD 功能点 2 验收 4、功能点 3 验收 1、异常边界「10 条真实工作负载 + 容器镜像依赖」；技术提案 §5.3 / §5.4 / §8；待确认 #2；实现方案 D4。

### API-WCVQ-ADM8：鉴权、参数互斥与用途守卫回归

- **前置**：F1。
- **步骤**：
  1. 不带 Authorization：`adminCreateCloudWorkload`、`adminUpdateCloudWorkload`、`adminStartCloudContainer`（可带合法/空入参）各调用一次。
  2. 带管理员 token：`adminStartCloudContainer({ purpose:'WORKFLOW' })`；`adminStartCloudContainer({ purpose:'IDLE', workloadIds:[ubuntuPreset.id], workloads:[{ workloadId: ubuntuPreset.id }] })`。
- **断言**：
  - 步骤 1 均返回 GraphQL error 逐字 `Not authenticated`；未创建容器/工作负载。
  - 步骤 2 首次逐字 `该任务类型暂未开放`（`WORKFLOW` 拒绝）；第二次逐字 `workloadIds and workloads cannot both be provided`；均无容器创建（`cloudcontainers` 计数不变）。
- **对应验收**：PRD §2.3 权限口径、功能点 5 兼容；技术提案 §3.3；实现方案 §1.3。

### API-WCVQ-CC1：cloud-controller 显式 `workloadPlan` 含容器条目拒绝

- **前置**：F8（`containerA`）、F9；内部 REST Bearer token 有效；记录 `cloudcontainers` 文档数基线。
- **步骤**：
  1. `POST ${BASE}/internal/containers`，body `{ purpose:'idle', workloadPlan:[{ workloadId: containerA.id, params:{}, implicit:false, required:false }] }`。
  2. 可选对照：同 body 再带 `workloadIds:[containerA.id]`（仍含容器条目，验证显式计划优先校验且拒绝）；或 `workloadPlan:[{ workloadId: stdDepA.id, ... }, { workloadId: containerA.id, ... }]`（混合计划含容器）同样拒绝。
- **断言**：
  - 返回状态 400；JSON `error==='INVALID_WORKLOAD'`、`message==='workloadPlan 非法（须为已展开、去重且不超过 10 个条目的数组）'`（实现方案 D6 既有 generic 文案）；未创建容器（`cloudcontainers` 计数/按 name 前缀无新增，无 K8s Job）。
  - 不返回 500/未捕获异常；无 `cloudworkloadlogs` 记录新增。
- **对应验收**：PRD 功能点 3、异常边界；技术提案 §3.2.1 / §5.4；待确认 #3；实现方案 D6。

### API-WCVQ-CC2：仅 `workloadIds` 兜底展开跳过容器与配额

- **前置**：F8：`containerA`、`tenExec`（10 条均依赖 `containerA`）、`rootTooMany`（依赖 10 条叶子 + `containerA`）；F9；F10 基线。
- **步骤**：
  1. `POST ${BASE}/internal/containers`，body `{ purpose:'idle', workloadIds:[...tenExec.map(w=>w.id)] }`（原始长度 10）。
  2. 读取响应 `body.id`，直读 DB `cloudcontainers.findOne({_id: new ObjectId(body.id)})`；销毁容器（DELETE internal）；`finally` 若未销毁按 DB 清理。
  3. 负例：`POST ${BASE}/internal/containers`，body `{ purpose:'idle', workloadIds:[rootTooMany.id] }`（展开 10 叶子 + root = 11 可执行 + 容器，应超限）。
- **断言**：
  - 步骤 1 返回 201；响应 `workloadPlan` 数组长度 10，`workloadId` 集合等于 `tenExec` 10 个 id，且不含 `containerA.id`；每个条目存在 `params` 对象、`implicit` 布尔、`required===false`（兜底默认）；响应 `workloadIds` 等于输入选择顺序 10 个 id（不含隐式依赖/容器）；响应 `containerKey` 为 null（未传）。
  - 步骤 2 DB 文档 `workloadPlan` 与响应一致（长度 10、无容器、无 `containerA.id`）；`workloadIds` 保持选择顺序 10 个（不含容器/隐式）；`status` 为 `connecting`/`creating` 合法值；销毁成功。
  - 步骤 3 返回 400；JSON `error==='INVALID_WORKLOAD'`、`message==='expanded workloads exceed 10'`；`cloudcontainers` 无新增记录；证明容器不计配额但可执行超限仍拒绝。
- **对应验收**：PRD 功能点 3 验收 1/2/4、异常边界「10 条真实 + 容器依赖」；技术提案 §3.2.1 / §5.4 / §8；实现方案 D7/D9。

### API-WCVQ-CC3：仅 `workloadIds` 全为容器节点兜底返回空计划

- **前置**：F8 `containerA`；F9；记录 `cloudcontainers` 计数基线。
- **步骤**：
  1. `POST ${BASE}/internal/containers`，body `{ purpose:'idle', workloadIds:[containerA.id] }`。
  2. 读取响应 `body.id` 与 DB 文档；销毁容器。
- **断言**：
  - 返回 201；响应 `workloadPlan` 为 `[]`；响应 `workloadIds` 为 `[containerA.id]`（兼容旧调用按选择顺序落库，不因容器跳过而改写选择顺序）；响应 `containerKey` 为 null；`status` 合法（无初始化工作负载正常启动路径）。
  - DB 文档 `workloadPlan===[]`、`workloadIds===[containerA.id]`；无任何 `cloudworkloadlogs` 记录关联该容器；销毁成功且计数恢复。
  - 不出现 `expanded workloads exceed 10` 或 `INVALID_WORKLOAD` 错误（容器节点不产生可执行计划）。
- **对应验收**：PRD 功能点 3 验收 2、异常边界「仅兼容容器节点/无真实工作负载」；技术提案 §3.2.1 / §5.4；实现方案 D7/D9。

### API-WCVQ-CC4：运行期安装显式拒绝容器镜像目标

- **前置**：F8 `containerA`（有非空 `containerImage`/`containerKey` 且即使历史带脚本也应拒绝）；F9：通过真实内部 REST 创建 `idle` 容器后受控 DB 将其置 `status:'online'`、`connectedAt`（确保若误放行会执行批次而非因离线报错）；记录 `cloudworkloadlogs.countDocuments({ containerId: new ObjectId(containerId) })` 基线 0；F10。
- **步骤**：
  1. `POST ${BASE}/internal/containers/${containerId}/workloads`，body `{ workloadId: containerA.id, source:'user' }`。
  2. 直读 `cloudworkloadlogs`（按容器 id）与 `cloudcontainers` 状态。
  3. `finally` 删除该容器及关联 logs（受控 DB）并确认无残留。
- **断言**：
  - 返回 400；JSON `error==='INVALID_WORKLOAD'`、`message==='container workload cannot be installed at runtime'`（逐字）。
  - 无 `cloudworkloadlogs` 新增记录（计数仍为基线 0，证明未调用执行批次/未生成执行项）；容器状态未被改为 `initializing`（保持 online）；无 `200`/`500` 响应。
  - 不因容器自身历史脚本或依赖而放行；清理后无残留容器/日志。
- **对应验收**：PRD 功能点 3 验收 3、异常边界「运行期安装容器镜像工作负载」；技术提案 §3.2.2 / §5.4 / §8；待确认 #4；实现方案 D7。

### API-WCVQ-CC5：运行期安装标准负载跳过容器依赖与配额

- **前置**：F8：`containerA`、`stdDepA`（标准依赖 `containerA`）、`rootQuotaRuntime`（标准依赖 `dep-0..dep-8` 共 9 条叶子 + `containerA`，展开 9 叶 + 根 = 10 可执行 + 1 容器）；F9：为每个子用例通过内部 REST 创建 `idle` 容器并受控 DB 置 `status:'online'`/`connectedAt`；记录各容器 `cloudworkloadlogs` 基线 0（计数查询用 `containerId: new ObjectId(C1.id)`/`new ObjectId(C2.id)`）；若容器启动批次进入 `initializing`，清理按 F9 直连 DB 删除该容器及其 logs（无真实 worker 完成初始化，避免影响其他套件）。
- **步骤**：
  1. 简单依赖：对在线容器 `C1` 调用 `POST /internal/containers/${C1.id}/workloads` body `{ workloadId: stdDepA.id, source:'user' }`；读取响应与 DB `cloudworkloadlogs.find({ containerId: new ObjectId(C1.id) })`。
  2. 配额边界：对在线容器 `C2` 调用同一端点 body `{ workloadId: rootQuotaRuntime.id, source:'user', params:{} }`；读取响应与 DB `cloudworkloadlogs.find({ containerId: new ObjectId(C2.id) })`。
  3. 分别检查执行日志中 `workloadId` 集合无 `containerA.id`、无容器节点日志（`script`/`workloadName` 不含容器镜像定义）、响应 `items` 数量与集合符合预期；`finally` 清理 C1/C2 的 logs/容器（直读 DB 按 `containerId: new ObjectId(C1.id)`/`new ObjectId(C2.id)` `deleteMany`）与 F8 定义。
- **断言**：
  - 步骤 1 返回 200；响应 `batchId` 为字符串；`items` 长度为 1，`workloadId===stdDepA.id`，无容器 id；DB logs 中只有标准依赖负载记录（无 `containerA.id` 日志、无容器脚本执行记录）。
  - 步骤 2 返回 200；响应 `items` 长度为 10（9 条叶子 + `rootQuotaRuntime`），无 `containerA.id`；DB logs 数量 10 且无容器 id；证明运行期展开跳过容器且不占 10 条配额（10 可执行 + 容器依赖成功）。
  - 两用例均无 `400 INVALID_WORKLOAD`（容器依赖不触发失败）、无 `500`；不产生任何容器节点 `cloudworkloadlogs` 行；清理后 DB 无 C1/C2 日志/容器残留。
  - 注：若容器进入 `initializing` 导致后续内部销毁等待，按 F9 约定直接删除测试容器/logs；不视为实现失败；但若 200 响应缺失对应 `items`/日志则应失败。
- **对应验收**：PRD 功能点 3 验收 1/2/4、异常边界「运行期安装普通负载依赖链含容器镜像」；技术提案 §3.2.1 / §3.2.2 / §5.4 / §8；实现方案 D7/D9。

### 4.6 既有测试更新（非新增用例）

- `tests/api/src/admin-api/cloud-container.test.ts` 的 `T-IA8`（未知 `workloadId`）：
  断言由 `expect(body.errors![0].message).toContain('INVALID_WORKLOAD')` 改为 `expect(body.errors![0].message).toBe('workload not found')`。
- `tests/api/src/admin-api/cloud-workload.test.ts` L424~429 的 `T-IA: rejects an unknown workloadId when starting a container`：
  断言由 `expect(started.errors![0].message).toContain('INVALID_WORKLOAD')` 改为 `expect(started.errors![0].message).toBe('workload not found')`。
- 依据：实现方案 D3 按提案 §5.3 明确 `workloadIds` 路径缺失目标 ID 返回 `workload not found`；原始输入格式/长度非法仍保持既有 `INVALID_WORKLOAD: workloadIds 非法（...）` 表面（由 ADM6/单测覆盖）。除上述两处最小断言更新外，其余既有 `tests/api` 用例零修改回归（`cloud-workload.test.ts` 其余工作负载 CRUD/依赖/可见性/日志用例保持全绿）。

## 5. 失败判定

满足任一条件即判定本次 API 集成测试失败（不允许用重试/放宽断言掩盖）：

1. **环境与门控**：环境变量齐全（`MONGODB_URI`、`ADMIN_API_URL`/`ADMIN_INITIAL_PASSWORD` 或归一化管理员口令、`CLOUD_CONTROLLER_URL`、`CLOUD_CONTROLLER_INTERNAL_TOKEN`）时仍有核心用例被 skip/未执行；或因缺少环境变量导致 suite 被静默通过（必须显式显示 skipped 且失败报告中注明）；未按 `tests/api/AGENTS.md` 通过 Aspire 编排（如直接 docker/外部服务）或与 `tests/e2e` 并行执行导致环境冲突。
2. **错误形态与文案**：预期失败的 GraphQL mutation 未返回 `errors`、返回了意外的 `data`、错误消息与本文逐字不符（或出现 `INTERNAL_SERVER_ERROR`/`internal error`/`CastError`/`Cast to ObjectId` 等非预期错误）；预期成功的 GraphQL/内部 REST 返回 `errors` 或非 2xx（201/200 预期外）状态。
3. **状态与副作用断言**：
   - 依赖拒绝后 `cloudworkloads` 文档（`dependsOnWorkloadIds`/`initScript`/`postScript`/`containerImage`/`displayName`）与调用前快照不一致，或出现应被拒绝的新文档。
   - 启动校验拒绝后 `cloudcontainers` 出现任何新增文档/计数变化、或出现计费/生命周期副作用痕迹；成功启动后响应 `containerKey`/`image`/`workloadPlan`/`workloadIds` 与 `cloudcontainers` 落库不一致。
   - 成功/失败场景中 `cloudcontainers.workloadPlan` 出现 `container` 节点 id（或 `workloadPlan` 条数超过 10 可执行、或应保留的 `workloadIds` 选择顺序被篡改）。
   - `cloudworkloadlogs` 出现容器节点执行记录（`workloadId` 为容器 id、或出现容器脚本记录）；运行期拒绝用例产生任何日志；`container` 脚本未被拒绝/空白未归一为 `null`。
   - `API-WCVQ-ADM4` 临时修改的 `ubuntu-container.containerImage` 在 `finally` 后未恢复原值，或 fallback 后 DB 未记录 `containerKey='ubuntu-container'`/`image` 为空；`API-WCVQ-ADM5`/`ADM6` 容器节点兼容场景失败或错误按不兼容处理；`ADM7` 10 可执行 + 容器显式被误判超限或 11 可执行未报 `expanded workloads exceed 10`。
4. **夹具与清理纪律**：测试结束后仍残留本 spec 创建的 `cloudworkloads`（自定义/脏数据）、`cloudcontainers`（容器）、`cloudworkloadlogs`（日志）或临时预置镜像修改；或受控 DB 清理失败被忽略；或跨用例污染导致后续断言失败。
5. **串行/超时**：用例超过建议超时（30s~60s，长启动/销毁可放宽至 60s~90s）；串行执行中出现并发写冲突/环境共享导致的非确定性失败；不通过增加 sleep 掩盖。
6. **回归**：`cloud-container.test.ts` `T-IA8` 或 `cloud-workload.test.ts` L424~429 `T-IA: rejects an unknown workloadId` 未按 §4.6 更新导致旧断言失败；既有 `tests/api/src/admin-api/cloud-workload.test.ts`（除该断言更新）、`cloud-container.test.ts`（除 `T-IA8` 断言更新）、`tests/api/src/cloud-controller/internal-api.test.ts` 及其他既有套件出现新失败；`admin-api`/`cloud-controller` 单测或构建失败、契约双写测试失败或 `graphql:check` 漂移。

## 6. 相关文档

- 实现方案：[[20270102-fix-workload-container-validation-quota.md]]
- 产品方案：[[../../product/draft/20270102-workload-container-validation-quota.md]]
- 技术提案：[[../proposals/20270102-fix-workload-container-validation-quota.md]]
- 领域模型：`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`
- 契约：[[../../../contracts/admin-cloud-workload.graphql]]、[[../../../contracts/admin-cloud-container.graphql]]、[[../../../contracts/cloud-controller-websocket.md]]
- 测试规范：`tests/api/AGENTS.md`、`docs/engineering/common-rules.md`
