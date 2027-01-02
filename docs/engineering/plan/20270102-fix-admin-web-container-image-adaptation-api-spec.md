---
description: 管理后台容器镜像工作负载与启动容器适配（Issue #975）独立 API 集成测试 spec——后端行为零变更前提下的 admin GraphQL 契约回归验证：范围、Aspire 串行环境、数据准备夹具、API-AWCI-1~8 用例清单与逐项断言（工作负载保存字段、启动载体/列表字段、兼容性/多容器错误原文、容器脚本与配置错误原文、10 条配额与容器跳过、鉴权/参数互斥/用途守卫、旧调用与去重兼容）、失败判定与既有 tests/api 执行载体映射
type: Permanent
tags: [云容器, 工作负载, 容器镜像, 启动容器, 契约回归, API, 测试Spec]
---

# 管理后台容器镜像工作负载与启动容器适配 - API 集成测试 Spec（spec-admin-web-container-image-adaptation-api）

**功能名称**：管理后台容器镜像工作负载与启动容器适配（Issue #975）
**关联 PRD**：[[../../product/draft/20270102-admin-web-container-image-adaptation.md]]
**关联实现计划**：[[20270102-fix-admin-web-container-image-adaptation.md]]
**关联技术提案**：[[../proposals/20270102-fix-admin-web-container-image-adaptation.md]]
**关联 Issue**：[Deliay/z-agent-gear#975](https://github.com/Deliay/z-agent-gear/issues/975)
**Spec 版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-admin-web-container-image-adaptation`
**领域模型影响**：无影响（不修改 `docs/knowledges/domain/**`；本 spec 验证的 `CloudWorkload` 容器镜像字段/脚本与依赖规则、`CloudContainer.containerKey/image` 镜像快照、`adminStartCloudContainer(containerKey)` 默认镜像/兼容性/执行计划配额口径均已在既有契约与领域模型（`40-云资源与Harness/00-上下文概览.md`、`01-聚合与实体.md`、`01-通用语言-术语表.md`）中定义；本次仅管理后台前端适配）。

> **Spec 定位**：本次实现仅修改 `apps/admin-web`，`contracts/**`、`servers/**`、数据库/Redis/权限/领域模型零变更（技术提案 §1.3/§6/§8）。按技术提案 §9「L3 API 集成测试不新增」，本 spec **不新增/不修改 `tests/api` 测试代码**，而是作为前端适配所依赖的后端 GraphQL 契约的可独立执行的回归验证 spec：执行载体为既有 `tests/api` 套件（Issue #973 的 `workload-container-validation-quota.test.ts` 等）与必要的只读 GraphQL 核对。所有后端既有行为在提升后的基线上应直接通过；若任一断言失败，判定本次发布阻断（见 §5）。
>
> **被测产品范围**：`servers/admin-api` 的 admin GraphQL 工作负载 CRUD（容器镜像字段回显、脚本/依赖/多容器冲突/配置限制错误原文）、`adminCloudWorkloads` 基础镜像目录字段、`adminStartCloudContainer`（`containerKey` 默认/显式/不可用、`workloads`/`workloadIds` 兼容与配额、容器节点跳过）、`adminCloudContainers` 列表字段；以及 `servers/cloud-controller` 内部 REST 的计划/运行期容器跳过与目标的回归（支撑 `adminStartCloudContainer` 行为）。不包含前端页面交互/布局/纯函数单测、真实 K8s 容器启动与脚本执行、迁移/缓存/环境变量变化。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口/路径 | 覆盖用例 | 既有执行载体 |
|---|---|---|---|
| 工作负载保存/列表返回容器镜像字段：创建 `CONTAINER` 返回 `containerKey/containerImage/displayName/workloadKind=CONTAINER`，脚本 `null`、依赖 `[]`；更新镜像地址返回最新值；标准/Harness 容器字段为 `null`；`adminCloudWorkloads` 含目录字段 | admin GraphQL `adminCreateCloudWorkload` / `adminUpdateCloudWorkload` / `adminCloudWorkloads`；MongoDB `cloudworkloads` | API-AWCI-1 | `tests/api/src/admin-api/workload-container-validation-quota.test.ts` `API-WCVQ-ADM3`（`WORKLOAD_FIELDS` 查询含全部字段）、`API-WCVQ-ADM4`；`tests/api/src/admin-api/cloud-workload.test.ts` 既有 CRUD |
| `adminStartCloudContainer` 对目标 `containerKey` 的默认/显式/空白/不可用解析及容器返回/落库的 `containerKey`、`image`；`adminCloudContainers` 查询返回上述字段；历史空值仍以可空类型返回（前端回退展示） | admin GraphQL `adminStartCloudContainer` / `adminCloudContainers`；MongoDB `cloudcontainers` | API-AWCI-2 | `tests/api/src/admin-api/workload-container-validation-quota.test.ts` `API-WCVQ-ADM4`；`tests/api/src/admin-api/cloud-container.test.ts` 既有列表/启动用例 |
| 启动容器兼容性/多容器错误原文与零副作用：`workloads` 与 `workloadIds` 双路径不兼容负载报 `workload is incompatible with selected container: <显式负载名>`；多容器冲突报 `workload cannot depend on multiple containers`；缺失显式 ID 报 `workload not found`；兼容容器节点视为镜像声明跳过；通用负载兼容任意镜像；拒绝路径无新增容器/无计费副作用 | admin GraphQL `adminStartCloudContainer`；MongoDB `cloudcontainers` | API-AWCI-3 | `API-WCVQ-ADM5`、`API-WCVQ-ADM6` |
| 容器镜像工作负载字段/脚本/依赖/配置限制错误原文（前端中文映射的输入事实源）：`container key is required`、`invalid container key`、`container key already exists`、`container key is immutable`、`container image is required`、`invalid container image`、`container config is only allowed for container workload`、`container workload cannot have scripts`、`container workload cannot have dependencies`、`workload cannot depend on multiple containers`；历史脏脚本编辑需清空 | admin GraphQL `adminCreateCloudWorkload` / `adminUpdateCloudWorkload`；MongoDB `cloudworkloads` | API-AWCI-4 | `API-WCVQ-ADM3`（脚本/历史脏行）、`API-WCVQ-ADM1`（容器禁依赖/多容器）；其余容器字段错误由既有 `servers/admin-api/src/services/cloud-workload.container.test.ts` 覆盖（可辅以只读 GraphQL 核对） |
| 执行计划配额与容器节点跳过：10 条可执行工作负载（依赖基础镜像）可启动、计划仅含可执行条目不含 `CONTAINER`、派生 `workloadIds` 不含容器；11 条可执行报 `expanded workloads exceed 10` 且无容器创建；`workloadIds` 兼容路径 10 条依赖容器成功并去重保序；仅选容器节点计划为空；cloud-controller 运行期拒绝容器目标/跳过容器依赖回归 | admin GraphQL `adminStartCloudContainer`；cloud-controller `POST /internal/containers`、`POST /internal/containers/:containerId/workloads`；MongoDB `cloudcontainers`/`cloudworkloads`/`cloudworkloadlogs` | API-AWCI-5 | `API-WCVQ-ADM6`、`API-WCVQ-ADM7` 及 `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts` `API-WCVQ-CC1~CC5` |
| 鉴权、参数互斥、用途守卫回归：匿名调用 `Not authenticated`；非 `IDLE` 用途错误；`workloadIds` 与 `workloads` 同时非空错误；失败无副作用 | admin GraphQL | API-AWCI-6 | `API-WCVQ-ADM8`；既有 `cloud-container.test.ts` `T-IA5`/`T-IA6`/`T-IA15` 等 |
| 旧调用兼容与去重：`workloadIds` 缺省/空数组直接启动；重复 ID 去重保序；仅容器节点 `workloadPlan=[]` 且 `workloadIds` 保持选择顺序；`workloads` 每项 `params`/`required` 语义不变 | admin GraphQL `adminStartCloudContainer`；MongoDB `cloudcontainers` | API-AWCI-7 | `API-WCVQ-ADM6`、`cloud-container.test.ts` `T-IA7~T-IA11`、`cloud-workload.test.ts` 相关用例 |
| 既有全套件回归：`tests/api/src/admin-api/cloud-workload.test.ts`、`cloud-container.test.ts`、`cloud-container-polling-contract.test.ts`、`harness-workload-visibility.test.ts` 等既有工作负载/容器/内部 API 套件无回归；失败清理后无残留临时容器/工作负载/脏数据/被改镜像 | `tests/api` 既有套件 | API-AWCI-8 | 全量既有 `tests/api`（串行执行） |

### 1.2 不在本 spec 范围

- **前端界面/交互/布局/纯函数**：工作负载表单裁剪、基础镜像依赖单选/冲突预检、错误中文映射、启动对话框选择器/过滤/清理/空态、容器列表基础镜像列与窄视口溢出——由 `apps/admin-web` 的 L2 unit/browser 测试覆盖（实现计划 §3.3.5、§5），不在本 spec。
- **后端生产代码/契约/数据变更**：本次零变更；不新增 GraphQL 字段/操作/错误码枚举，不新增集合/字段/索引/迁移/缓存键/环境变量。
- **新增 `tests/api` 测试文件或用例代码**：遵循技术提案 §9，不新增；本 spec 用例通过既有套件执行与核对，若实施期发现某断言缺口，按实现计划 §8.2 D8 在 PR 记录只读核对结果，不改后端行为。
- **真实 K8s 容器启动/镜像拉取/脚本执行**：Aspire 以 `K8S_ENABLED=false` 运行，仅验证 GraphQL/内部 REST 响应、落库状态与 `cloudworkloadlogs` 记录集合；真实执行由既有单测/环境覆盖。
- **`tests/e2e`**：不新增 E2E；发布后人工冒烟见实现计划 §7.3。
- **历史数据迁移/清洗**：不迁移、不清洗；历史容器 `containerKey=null`/`image=null` 由前端展示回退，本 spec 仅确认 API 返回可空类型与既有历史数据可正常读取。

## 2. 环境

### 2.1 编排与执行命令

严格遵守 `tests/api/AGENTS.md` 与 `docs/engineering/common-rules.md`：**仅通过 Aspire 编排启动服务，禁止直接 Docker 命令**；`tests/api` 已配置 `fileParallelism: false` 强制串行；**禁止与 `tests/e2e` 并行跑在同一套服务上**；重跑测试按 `tests/api/AGENTS.md` 从步骤 1 重启 Aspire 实例。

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

# 仅跑本 spec 依赖的核心既有套件（仍须串行且服务已就绪）：
# pnpm --dir tests/api test -- admin-api/workload-container-validation-quota admin-api/cloud-container admin-api/cloud-workload cloud-controller/workload-container-validation-quota
```

- **门控口径**：
  - `tests/api/src/admin-api/workload-container-validation-quota.test.ts`：`describe.skipIf(!HAS_MONGO)`（`HAS_MONGO=Boolean(process.env.MONGODB_URI)`）；缺少 `MONGODB_URI` 时整套显式跳过并在标题标注原因；环境齐全时必须执行全部核心用例，不得以 skip 规避断言。
  - `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts`：`describe.skipIf(!TOKEN || !HAS_MONGO)`（`TOKEN=process.env.CLOUD_CONTROLLER_INTERNAL_TOKEN`）；缺参显式跳过而非静默假绿。
  - `ensureAdminLogin()` 需要 `ADMIN_API_URL` 与 `ADMIN_INITIAL_PASSWORD`（首次归一化管理员密码为 `AdminTestPass123`，之后可复用）；所有 admin 用例使用该管理员 token。
- **服务配置不变**：不新增测试开关、不修改 Aspire/admin-api/cloud-controller 启动参数、不新增生产 env；`K8S_ENABLED=false` 由 Aspire 既有配置注入。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `ADMIN_API_URL` | 必需（admin 套件） | `admin-api` GraphQL 地址（默认 `http://localhost:10003/graphql`） |
| `ADMIN_INITIAL_PASSWORD` | 首次运行必需（admin 套件） | 既有 `ensureAdminLogin()` 归一化管理员密码 |
| `MONGODB_URI` | 两套核心用例必需 | DB 断言/受控夹具（`cloudworkloads`、`cloudcontainers`、`cloudworkloadlogs`）；Aspire 自签 TLS 需追加 `tlsAllowInvalidCertificates=true` |
| `CLOUD_CONTROLLER_URL` | 必需（cloud-controller 套件） | `cloud-controller` 内部 REST 基础地址（默认 `http://localhost:10004`，不带 `/internal`） |
| `CLOUD_CONTROLLER_INTERNAL_TOKEN` | 必需（cloud-controller 套件） | 内部 REST Bearer token（与 Aspire `internal-api-token` 一致） |
| `API_URL` / `CONTROLLER_API_URL` / `INTERNAL_API_TOKEN` | 既有全量套件使用 | 按 `tests/api/AGENTS.md` 注入以支持全量回归；本 spec 核心 admin 用例不直接依赖 |
| `WORKER_IMAGE` | 由服务进程读取 | 缺省 `ubuntu-container` 无镜像时由 cloud-controller 回落；本 spec 不硬编码镜像值，仅断言 `image` 非空且与落库一致 |
| 新增/修改/删除环境变量 | **无** | 与实现计划 §7.6 一致；不新增任何 env/Secret/端口/镜像/CI 配置 |

## 3. 数据准备（fixtures）

> 本次不新增 fixture 文件/集合/字段/索引/迁移；复用既有 `tests/api/src/admin-api/workload-container-validation-quota.test.ts`、`tests/api/src/cloud-controller/workload-container-validation-quota.test.ts` 与 `tests/api/src/admin-api/cloud-container.test.ts` 内夹具（均由 `tests/api/src/admin-api/helpers.ts` 的 `adminGql`/`ensureAdminLogin` 驱动）。执行时需遵守以下数据约束。

| # | 项 | 内容 | 约束/清理 |
|---|---|---|---|
| F1 | 管理员登录与 GraphQL helper | `ensureAdminLogin()` 取得归一化管理员 token；`adminGql` 发起请求；所有 admin 用例 `beforeAll` 获取一次 token | 不改动管理员密码/账户以外的全局状态；套件串行 |
| F2 | 预置基础镜像工作负载基线 | 通过 `adminCloudWorkloads` 查询（选择 `id name displayName workloadKind containerKey containerImage initScript postScript dependsOnWorkloadIds isPreset`）定位 `containerKey='ubuntu-container'` 与 `nixos-container` 的 `CONTAINER` 预置文档；记录 `id/name/containerImage` 原值，直读 DB 校验 `workloadKind='container'`、`containerImage` 非空；若预置缺失/无镜像直接 FAIL，不跳过 | 不删除预置；仅 `API-WCVQ-ADM4` 内受控修改 `ubuntu-container.containerImage` 并 `try/finally` 恢复原值、回读验证；其他用例只读 |
| F3 | 自定义工作负载共享夹具 | 既有 `workload-container-validation-quota.test.ts` 的 `beforeAll` 通过 admin GraphQL 创建（唯一名称/镜像地址，`visibility:'PUBLIC'`，记录 id）：`ubuntuStd`（STANDARD 依赖 Ubuntu 预置）、`nixosStd`（STANDARD 依赖 NixOS 预置）、`genericStd`（STANDARD 无镜像依赖）、`tenUbuntuWorkloads`（10 条 STANDARD 均依赖 Ubuntu 预置）、`eleventhUbuntuWorkload`（第 11 条用于超限）等 | `afterAll` 逆序删除创建的临时工作负载；失败按 `_id` 受控 DB 清理并记录，清理失败使测试失败；不修改内置预置依赖/脚本（除 F2 受控恢复） |
| F4 | 受控预置镜像变更夹具 | `API-WCVQ-ADM4` 记录 `ubuntu-container` 原 `containerImage` 非空；① 经 admin GraphQL 更新为唯一合法镜像地址并回读；② fallback 子用例直接 DB `$set: { containerImage: null }` 临时制造无镜像；每次 `try/finally` 精确恢复原值并回读 DB 断言等于原值 | 仅在本 suite 串行环境生效，结束不残留；不修改其他字段 |
| F5 | 历史脏 `CONTAINER` 行与多容器冲突脏定义 | `API-WCVQ-ADM3` 直写 DB 插入 `workloadKind:'container'`、唯一 `containerKey/containerImage/name`、`initScript:'echo legacy-script'`、`postScript:null`、`isPreset:false`、`visibility:'public'`、`dependsOnWorkloadIds:[]` 的历史脏行；`API-WCVQ-ADM1/ADM2/ADM5/ADM6` 直写 DB 插入 `workloadKind:'standard'`、`initScript:'echo dirty'`、`dependsOnWorkloadIds:[ubuntuPresetObjectId, nixosPresetObjectId]` 的多容器冲突脏定义 | 每个用例 `finally` 按 `_id` 删除；不通过 admin CRUD 创建脏数据（会被校验拒绝）；断言不影响其他用例 |
| F6 | 容器创建/销毁与副作用基线 | 每个 `adminStartCloudContainer` 成功用例登记容器 id，`afterEach`/`finally` 用 `adminDestroyCloudContainer(id)` 清理，失败按 `_id` 受控 DB `deleteOne` 兜底并记录；每个拒绝用例记录 `cloudcontainers.countDocuments()`（及必要时 `cloudworkloadlogs.countDocuments({ containerId: new ObjectId(id) })`）基线，调用后断言未新增；运行期用例按既有 spec 受控将测试容器置 `status:'online'` 并在 `finally` 删除该容器及其 logs | 仅清理本用例创建的 `_id`；不得批量删除/修改其他容器/工作负载记录；清理失败使测试失败；无残留运行中容器/日志 |
| F7 | 只读字段核对（不写数据） | 对 `adminCloudWorkloads`、`adminCloudContainers`、`adminStartCloudContainer` 可选执行只读 GraphQL 查询核对字段名/可空性/返回值（见 §4 `API-AWCI-1/2` 断言）；不写入任何数据，不改变既有测试文件 | 只读；若实施期需固化断言，遵循实现计划 D8，不新增/修改后端生产代码，不破坏既有套件 |

> 数据准备纪律：不创建新集合/字段/索引/迁移；正常业务结果（工作负载 CRUD、容器启动、运行期安装）只经真实 GraphQL/内部 REST 产生；仅 F2/F4/F5/F6 的受控 DB 夹具、临时字段修改与清理允许直写，必须在代码注释说明原因并 `finally` 恢复/清理；不执行 `syncIndexes`、不连接真实 K8s、不删除内置预置；失败断言不得留下临时容器/工作负载/脏数据/被改镜像。

## 4. 用例清单与断言

> 用例执行载体为既有 `tests/api`（串行）；错误文案断言按本文逐字（GraphQL `errors[0].message`；内部 REST `body.error`/`body.message`）。`<suffix>` 为夹具唯一后缀。所有成功创建的容器在用例结束后销毁/清理。

### API-AWCI-1：工作负载保存/列表返回容器镜像字段（前端 G1 依赖）

- **前置**：F1/F2/F3；`ubuntuPreset`/`nixosPreset` 已读取。
- **步骤/断言**：
  1. `adminCreateCloudWorkload` 创建 `CONTAINER`（唯一 `name`/`containerKey`/`containerImage`、`displayName`、`visibility:'PUBLIC'`，脚本不传或空白）：无 GraphQL `errors`；返回对象 `workloadKind==='CONTAINER'`、`containerKey` 等于输入、`containerImage` 等于输入、`displayName` 等于输入、`initScript===null`、`postScript===null`、`dependsOnWorkloadIds===[]`；直读 DB `cloudworkloads` 字段一致。
  2. `adminUpdateCloudWorkload` 更新该记录 `containerImage` 为新唯一地址与 `displayName`：返回对象 `containerKey` 仍为原值（不可变）、`containerImage` 为新地址、`displayName` 为新值、脚本仍 `null`；DB 一致。
  3. `adminCloudWorkloads` 查询包含上述记录且字段 `containerKey/containerImage` 与 DB 一致；标准/Harness 工作负载（如 `ubuntuStd`/既有 Harness）返回 `containerKey===null`、`containerImage===null`。
  4. `adminUpdateCloudWorkload` 不传 `containerKey` 更新容器镜像地址成功；若尝试修改 `containerKey`（即使 schema 不允许则省略，或在允许入口）预期服务端拒绝 `container key is immutable`（以既有 admin-api 契约/单测为准；本步骤只做只读/既有行为核对，不新增后端逻辑）。
- **执行载体**：`API-WCVQ-ADM3` 的创建/更新流程与既有 `cloud-workload.test.ts` CRUD；`WORKLOAD_FIELDS` 已选择 `containerKey containerImage displayName workloadKind`。
- **对应验收**：PRD 功能点 1；技术提案 §3.1 / G1；实现计划 D6。

### API-AWCI-2：启动容器基础镜像、返回/列表镜像快照字段

- **前置**：F1/F2/F4/F6；`ADMIN_START_CLOUD_CONTAINER` 查询字段 `id name status purpose containerKey image workloads { id name }`。
- **步骤/断言**：
  1. 缺省/空白 `containerKey`（不传或 `'   '`）：`adminStartCloudContainer({ purpose:'IDLE' })` 成功；响应 `containerKey==='ubuntu-container'`、`image===ubuntuPreset.containerImage`（当前值）；直读 DB `cloudcontainers` 同值；销毁容器。
  2. 显式 `containerKey:'nixos-container'`：成功；响应 `containerKey==='nixos-container'`、`image===nixosPreset.containerImage`；DB 同值；销毁。
  3. 显式不存在/不可用 key（`ghost-<suffix>`）：返回 GraphQL error，`errors[0].message` 逐字 `container image is not available: ghost-<suffix>`；`cloudcontainers` 文档数调用前后相等（无容器/无计费/无副作用）。
  4. `ubuntu-container` 临时无镜像（受控 DB `$set:{containerImage:null}`）时缺省启动：成功，`containerKey==='ubuntu-container'`、`image` 为非空字符串且 DB 落库一致（由控制面回落 `WORKER_IMAGE`，不阻断）；`finally` 恢复原镜像并回读确认。
  5. 只读核对 `adminCloudContainers` 查询选择 `containerKey image`：返回字段存在且类型可空（新建容器返回所选 key/image；历史缺失值返回 `null` 而非报错/字段缺失），确保前端列表可消费；不修改历史数据。
- **执行载体**：`API-WCVQ-ADM4`（步骤 1~4）；`cloud-container.test.ts` 既有列表查询与 `API-WCVQ-ADM4` 响应；步骤 5 为只读字段核对（不改测试代码，不改后端）。
- **对应验收**：PRD 功能点 1/5/6；技术提案 §3.1 / §5.3 / §5.5；实现计划 D6/D7。

### API-AWCI-3：启动容器镜像兼容/多容器错误与零副作用（前端错误映射输入）

- **前置**：F1/F2/F3/F5/F6；`ubuntuStd`/`nixosStd`/`genericStd` 已存在；可选 `dirtyMultiStd`。
- **步骤/断言**：
  1. 目标默认 Ubuntu，`workloads:[{ workloadId: nixosStd.id }]`：拒绝，`errors[0].message` 逐字 `workload is incompatible with selected container: <nixosStd.name>`；`cloudcontainers` 计数/集合无新增。
  2. 目标显式 `nixos-container`，`workloads:[{ workloadId: ubuntuStd.id }]`：拒绝并逐字 `workload is incompatible with selected container: <ubuntuStd.name>`；无容器新增。
  3. 目标显式 `nixos-container`，`workloads:[{ workloadId: genericStd.id }]`：成功；`containerKey==='nixos-container'`、`image===nixosPreset.containerImage`；DB `workloadPlan` 含 `genericStd.id` 且不含容器节点；销毁。
  4. 兼容容器节点显式选择 `workloads:[{ workloadId: ubuntuPreset.id }]`（目标默认 Ubuntu）：成功；DB `workloadPlan===[]`、`workloadIds===[]`；销毁。
  5. 不兼容容器节点 `workloads:[{ workloadId: nixosPreset.id }]`（目标默认 Ubuntu）：拒绝逐字 `workload is incompatible with selected container: <nixosPreset.name>`；无容器新增。
  6. 显式不存在选择 `workloads:[{ workloadId:<随机 ObjectId> }]`：拒绝逐字 `workload not found`；无容器新增。
  7. 多容器脏定义 `dirtyMultiStd`（依赖 Ubuntu+NixOS）：`workloads:[{ workloadId: dirty.id }]` 拒绝逐字 `workload cannot depend on multiple containers`；`workloadIds` 路径同样拒绝同一文案；无容器新增；`finally` 删除脏定义。
  8. 传递依赖不兼容：创建 `transNixos`（STANDARD 依赖 `nixosStd.id`），目标默认 Ubuntu 选择它 → 拒绝逐字 `workload is incompatible with selected container: <transNixos.name>`；清理工作负载。
- **执行载体**：`API-WCVQ-ADM5`、`API-WCVQ-ADM6`。
- **对应验收**：PRD 功能点 4/5；技术提案 §3.2 / §5.3；实现计划 D5。

### API-AWCI-4：容器镜像工作负载错误原文（前端中文映射事实源）

- **前置**：F1/F2/F5。
- **步骤/断言**：
  1. 创建 `CONTAINER` 传非空 `initScript`/`postScript`：拒绝，`errors[0].message` 逐字 `container workload cannot have scripts`，无新增文档；传空白脚本成功且归一 `null`。
  2. 更新合法容器传非空脚本：拒绝逐字 `container workload cannot have scripts` 且 DB 不变；合法更新 `containerImage/displayName` 成功且脚本保持 `null`。
  3. 历史脏 `CONTAINER` 行（DB 直写含脚本）编辑其他字段未清空脚本：拒绝逐字 `container workload cannot have scripts` 且 DB 未变；显式清空（`null`/空白）后保存成功；`finally` 删除脏行。
  4. `CONTAINER` 传 `dependsOnWorkloadIds` 非空：拒绝逐字 `container workload cannot have dependencies`（ADM1 既有断言）。
  5. 容器镜像字段错误文案核对（既有 admin-api 单测/既有校验入口）：`container key is required`、`invalid container key`、`container key already exists`、`container key is immutable`、`container image is required`、`invalid container image`、`container config is only allowed for container workload`、`workload cannot depend on multiple containers`；服务端返回原文与 `contracts/admin-cloud-workload.graphql` 错误列表一致，且拒绝路径无新增/变更文档。
- **执行载体**：`API-WCVQ-ADM3`、`API-WCVQ-ADM1`；步骤 5 的其余字段错误由既有 `servers/admin-api/src/services/cloud-workload.container.test.ts` 锚定（前端映射单测输入同源），API 层只读核对不改后端。
- **对应验收**：PRD 功能点 2/4；技术提案 §3.2 / §5.1；实现计划 D2/D5。

### API-AWCI-5：执行计划 10 条配额、容器节点跳过与运行期回归

- **前置**：F1/F2/F3/F6；`tenUbuntuWorkloads`（10 条均依赖 Ubuntu 预置）、`eleventhUbuntuWorkload`；可选 cloud-controller 内部 token。
- **步骤/断言**：
  1. `workloads` 路径：提交 10 条可执行 + 1 个兼容容器节点 `ubuntuPreset.id`：成功；DB `workloadPlan` 恰为 10 条可执行、`workloadId` 集合等于 10 条可执行 id、不含容器；DB `workloadIds` 恰为 10 条派生可执行 id、不含容器；响应无 `errors`；销毁容器。
  2. `workloads` 路径：提交 11 条可执行（`tenUbuntuWorkloads` + `eleventhUbuntuWorkload`，可含容器节点）：拒绝逐字 `expanded workloads exceed 10`；`cloudcontainers` 计数/集合无新增。
  3. `workloadIds` 路径：提交 10 条依赖 Ubuntu 预置的可执行 id：成功；DB `workloadPlan` 长度 10、无容器；`workloadIds` 保持输入选择顺序 10 条；销毁。
  4. `workloadIds` 路径：重复 ID（如 `[ten[0], ten[1], ten[0]]`）：成功；DB `workloadIds` 去重保序 `[ten[0], ten[1]]`、`workloadPlan` 长度 2、无容器；销毁。
  5. `workloadIds` 路径仅兼容容器节点 `[ubuntuPreset.id]`：成功；DB `workloadPlan===[]`、`workloadIds===[ubuntuPreset.id]`（兼容旧调用落库语义不变）；销毁。
  6. `workloadIds` 原始非法输入：去重前长度 11 或空字符串元素 → GraphQL error 逐字 `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`；未知目标 ID → 逐字 `workload not found`；均无容器新增。
  7. cloud-controller 内部 REST 回归（既有 `API-WCVQ-CC1~CC5`）：显式 `workloadPlan` 含容器条目返回 400 `INVALID_WORKLOAD` 既有文案；仅 `workloadIds` 兜底展开跳过容器且 10 可执行成功、11 可执行 `expanded workloads exceed 10`、全容器返回空计划；运行期目标容器 400 `container workload cannot be installed at runtime`；运行期依赖容器跳过且 10 可执行成功、`cloudworkloadlogs` 无容器记录。
- **执行载体**：`API-WCVQ-ADM6`、`API-WCVQ-ADM7`、`tests/api/src/cloud-controller/workload-container-validation-quota.test.ts` `API-WCVQ-CC1~CC5`。
- **对应验收**：PRD 功能点 5 验收 4/5；技术提案 §5.4；实现计划 D8。

### API-AWCI-6：鉴权、参数互斥与用途守卫回归

- **前置**：F1/F2/F3。
- **步骤/断言**：
  1. 不带 Authorization 调用 `adminCreateCloudWorkload`、`adminUpdateCloudWorkload`、`adminStartCloudContainer`（合法或空入参）：均返回 GraphQL error 逐字 `Not authenticated`；未创建容器/工作负载。
  2. 管理员 token 调用 `adminStartCloudContainer({ purpose:'WORKFLOW' })`：逐字 `该任务类型暂未开放`；调用 `{ purpose:'IDLE', workloadIds:[ubuntuPreset.id], workloads:[{ workloadId: ubuntuPreset.id }] }`：逐字 `workloadIds and workloads cannot both be provided`；`cloudcontainers` 计数不变。
- **执行载体**：`API-WCVQ-ADM8`；既有 `cloud-container.test.ts` `T-IA5`/`T-IA6`/`T-IA15`。
- **对应验收**：PRD §2.3；技术提案 §3.3；实现计划 §1.3。

### API-AWCI-7：旧调用兼容与选择/参数语义回归

- **前置**：F1/F2/F3/F6。
- **步骤/断言**：
  1. `adminStartCloudContainer({ purpose:'IDLE' })` 不传工作负载/容器 key：成功（缺省 `containerKey='ubuntu-container'`、`image` 为当前 Ubuntu 镜像）；销毁。
  2. `workloadIds: []`：成功且计划为空；销毁。
  3. `workloads` 每项带 `params` 与 `required:true/false`：成功且 DB `workloadPlan` 保留对应参数快照与 required 标记（隐式依赖恒 false），无容器节点；销毁。
  4. 既有 `cloud-container.test.ts` 中 `T-IA7`（`workloadIds` 选择顺序）、`T-IA10~T-IA18`（隐式依赖/覆盖/required/超限/未知参数/重复/缺失/日志参数）断言保持通过。
- **执行载体**：`cloud-container.test.ts` 既有用例、`API-WCVQ-ADM4/ADM6`、`cloud-workload.test.ts` 既有工作负载日志/参数/依赖用例。
- **对应验收**：PRD §4.3 兼容性；技术提案 §3.1 / §5.3；实现计划 D6/D9。

### API-AWCI-8：既有 API 全量回归与数据清理判定

- **前置**：F1~F7。
- **步骤/断言**：
  1. 在 Aspire 串行环境执行 `pnpm --dir tests/api test` 全量常规套件（不含 `acp-real-*`/`agent-gear-*` 单独配置组；不与 `tests/e2e` 并行）；所有 admin/agent/cloud-controller/controller API 套件零失败。
  2. 所有受控夹具恢复/清理：`ubuntu-container.containerImage` 等于测试前原值；无本 spec 用例遗留的临时工作负载、容器、`cloudworkloadlogs`、脏定义；各套件计数/顺序与基线一致。
  3. 无新增 `tests/api` 文件/diff（`git diff --name-only tests/api` 为空）；后端/契约生产代码无 diff（`git diff --name-only servers contracts packages apps/agent-web` 为空）。
- **执行载体**：全量既有 `tests/api`；实现计划 §7.1 门禁。
- **对应验收**：技术提案 §9 / §10；实现计划 §9.3；D8/D9。

## 5. 失败判定

满足以下任一条件即判定本 spec / 本次发布失败，必须阻断合并或回滚并记录证据（请求/响应、GraphQL errors、DB 文档快照、测试输出）：

1. **断言失败**：`API-AWCI-1~8` 任一 GraphQL/内部 REST 响应字段缺失、类型不符、字段值与输入/DB 不一致，或错误文案与本文逐字断言不一致（包括动态后缀 `<key>`/`<name>` 丢失或截断）。
2. **零副作用破坏**：拒绝路径（不兼容、多容器、容器脚本、非法输入、未认证、用途错误、互斥参数）后 `cloudcontainers`/`cloudworkloads`/`cloudworkloadlogs` 出现新增/变更记录，或成功路径容器/日志未清理导致残留。
3. **配额/计划回归**：10 条可执行 + 兼容容器依赖被误报 `expanded workloads exceed 10`；11 条可执行未被拦截；DB `cloudcontainers.workloadPlan` 出现 `CONTAINER` 节点或长度超过 10；运行期容器目标未被拒绝或执行日志出现容器节点。
4. **字段/契约漂移**：前端依赖字段（`CloudWorkload.containerKey/containerImage`、`CloudContainer.containerKey/image`、`adminStartCloudContainer(containerKey)`）在 API 返回中缺失/不可空处理与生成物不一致；`adminCloudContainers`/`adminCloudWorkloads` 字段选择报 GraphQL 校验错误。
5. **环境/执行无效**：缺少必需环境变量时核心套件被静默跳过却被当作通过；`tests/api` 与 `tests/e2e` 并行导致超时/状态污染型失败；未按 `tests/api/AGENTS.md` 通过 Aspire 启动服务（直接 Docker 命令/连接错误服务）执行。
6. **清理失败**：受控预置镜像未恢复、临时容器/工作负载/脏定义未清理，或清理失败被静默忽略。
7. **范围越界**：出现 `contracts/**`、`servers/**`、`packages/**`、`apps/agent-web`、`docs/knowledges/domain/**` 的非预期 diff，或 `tests/api/**` 新增/修改（与实现计划 D8 不符），或新增迁移/缓存/环境变量/错误码枚举。

### 5.1 通过判定与记录

- 全部 `API-AWCI-1~8` 断言通过、全量既有 `tests/api` 通过、清理核对完成、diff 范围符合实现计划，方可判定本 spec 通过。
- 在 PR/验收记录中写明：执行日期、Aspire 服务版本/提交、执行命令、环境变量注入项（不记录 token/密码明文）、`API-WCVQ-*` 用例结果摘要、只读字段核对结果（`API-AWCI-1/2/4` 如使用）、是否发现既有断言缺口及处理方式。
