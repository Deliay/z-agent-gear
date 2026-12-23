---
description: 管理后台云容器轮询优化与术语一致性（Issue #852）后端 API 集成测试 spec——零后端改动下的契约回归套件：范围（仅验证既有 admin GraphQL 契约与终态/日志语义）、Aspire 环境与测试纪律、Mongo 夹具数据准备、API-CCT1~7 用例清单与断言（鉴权、列表+控制面健康、终态强制销毁幂等、日志状态枚举与收敛轮询、空日志只读幂等、枚举与操作字段契约守卫、真实启动→销毁链路）、失败判定与执行纪律；不引入契约变更
type: Permanent
tags: [admin-web, 云容器, 轮询, API 测试, 契约回归]
---

# 云容器管理页轮询优化与术语一致性 - API 集成测试 Spec（spec-cloud-containers-polling-contract-api）

**功能名称**：云容器管理页轮询优化与术语一致性（Issue #852）
**关联 PRD**：[[../../product/draft/20261222-cloud-containers-polling-terminology.md]]
**关联实现计划**：[[20261222-feat-cloud-containers-polling-terminology.md]]
**关联技术提案**：[[../proposals/20261222-feat-cloud-containers-polling-terminology.md]]
**关联 Issue**：[Deliay/z-agent-gear#852](https://github.com/Deliay/z-agent-gear/issues/852)（关联汇总 Issue：#843）
**Spec 版本**：v1.0
**创建日期**：2026-12-22
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261222-cloud-containers-polling-terminology`
**主 PR**：[Deliay/z-agent-gear#870](https://github.com/Deliay/z-agent-gear/pull/870)
**领域模型影响**：无新增（测试规格）；被测口径见 `docs/knowledges/domain/01-通用语言-术语表.md`（云容器 CloudHost / 容器运行时实例 CloudContainer / 云存储 CloudStorage / Harness）与 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`（容器终态 `exited` / `destroying` / `failed`、日志收敛状态）。

> 本 spec 是 [[20261222-feat-cloud-containers-polling-terminology.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/admin-api/cloud-container-polling-contract.test.ts` 落地 `API-CCT1~7`，夹具/helper 默认收敛在同文件（复用 `tests/api/src/admin-api/helpers.ts`）。
> 本需求**零契约变更、零后端生产代码变更**：本 spec 是**契约回归/表征测试**，用于锁定前端轮询派生、终态守卫与日志收敛所依赖的既有 admin GraphQL 语义不被破坏；在当前后端基线上预期直接通过，不要求先出现 RED。若出现 RED，应先核对夹具/环境，确认真实契约漂移则停止实现并回退评审（不得反向修改后端生产行为冒充通过）。
> 契约口径以提案 §3（API 契约设计）/ §4（数据模型）与 PRD §3.2 验收标准为准；**本 spec 不引入契约变更**。
> **不重复 mock 协议**：复用既有 `tests/api/src/admin-api/helpers.ts`（`adminGql`、`adminGqlRequest`、`ensureAdminLogin`、`createFrontUserToken`）与既有 `cloud-container.test.ts` / `cloud-workload.test.ts` 的 GraphQL 文档与夹具写法；仅在本套件新增本需求所需的最小夹具 helper，不新增第二套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖用例 |
|---|---|---|
| admin GraphQL 鉴权边界（缺失/非法 Bearer 拒绝；既有错误文案 `Not authenticated`） | `POST /graphql`（admin-api）：`adminCloudContainers`、`adminCloudContainerControlPlane`、`adminCloudContainerWorkloadLogs`、`adminStartCloudContainer`、`adminDestroyCloudContainer` | API-CCT1 |
| 容器列表与同查询控制面健康硬耦合、全状态不过滤（含终态与中间态） | `adminCloudContainers` + `adminCloudContainerControlPlane`（同一 GraphQL 请求）；MongoDB `cloudcontainers` 夹具 | API-CCT2 |
| 终态容器 `adminDestroyCloudContainer` 幂等语义（服务端仍返回 `true`，不因前端禁用而改变）；终态容器日志仍可读 | `adminDestroyCloudContainer(id)`；`adminCloudContainerWorkloadLogs(containerId)`；MongoDB `cloudcontainers`/`cloudworkloadlogs` | API-CCT3 |
| 工作负载日志状态枚举、执行顺序、字段快照与「轮询再次查询可观察到状态收敛」 | `adminCloudContainerWorkloadLogs(containerId)`（经 admin-api 代理 cloud-controller 内部 API / Mongo 备路径）；MongoDB `cloudworkloadlogs` | API-CCT4 |
| 空日志、重复只读查询无副作用（轮询安全） | `adminCloudContainers` + `adminCloudContainerWorkloadLogs` 连续多次调用；MongoDB `cloudcontainers`/`cloudworkloadlogs` 文档前后对比 | API-CCT5 |
| 枚举与前端实际使用 operation 字段的契约守卫（无字段/枚举漂移） | GraphQL introspection：`CloudContainerStatus`、`CloudWorkloadLogStatus`；admin-web 实际查询字段集合 | API-CCT6 |
| 真实「启动 idle 容器 → 强制销毁 → 列表终态 → 日志空数组可读」链路（无直插状态） | `adminStartCloudContainer(purpose: IDLE)` → `adminDestroyCloudContainer(id)` → `adminCloudContainers` → `adminCloudContainerWorkloadLogs` | API-CCT7 |

### 1.2 不在本 spec 范围

- **控制面离线降级与 `online=false` 硬耦合精确分支**：需要在运行期摘掉 cloud-controller 或注入不可达配置，不适合共享 Aspire 服务；由既有 `servers/admin-api/src/graphql/resolvers/cloud-container.test.ts`（T-IA2、online/降级硬耦合用例）与 `servers/admin-api/src/graphql/resolvers/cloud-workload.test.ts`（日志离线降级直读 Mongo）单元测试锚定，本 spec 只验证健康路径 `online=true` 与契约形态。
- **后端生产行为修改**：本需求不改 `servers/agent-api`、`servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`；若本 spec 失败而既有单测通过，优先检查测试环境/夹具，不得为通过而改生产代码；确需契约变更须回退方案评审。
- **前端轮询/交互/文案实现**：由 L2 单测与 L2 browser 用例（`cloud-container-polling.test.ts`、`useDocumentHidden.test.tsx`、`WorkloadLogsDialog.test.tsx`、`CloudContainersPage.test.tsx`、`CloudContainersPage.browser.test.tsx`、`StartContainerDialog.test.tsx`、`CloudStorageSection.test.tsx`）覆盖；本 spec 只验证后端契约与语义基线。
- **`deploy/` 注释/文档旧称清理**：纯静态仓库校验（`grep -rn "云电脑" deploy/`、`bash -n`、diff 审计），无需服务环境。
- **真实 K8s / worker 回连 / 真实 harness 日志生成**：Aspire 以 `K8S_ENABLED=false`（InMemoryK8sClient）运行，start 后容器停留 `CREATING`/`CONNECTING`；日志与终态由直插 Mongo 夹具覆盖（本 spec §3 白名单），销毁收敛由真实 `adminDestroyCloudContainer` 链路覆盖。
- **性能墙钟 SLA / 压测 / 长轮询时长测量**：不设慢用例；前端 10s/5s 轮询节奏由 L2 断言 `pollInterval` 参数，不在 L3 等待真实时间窗口。
- **既有 `tests/api` 已经覆盖的权限矩阵与参数校验**：如 `T-IA5` 匿名拒绝、`T-IA6` 非 idle 拒绝、工作负载 CRUD/参数/依赖校验、日志参数快照等继续由既有 `admin-api/cloud-container.test.ts`、`cloud-workload.test.ts` 回归，不在本 spec 重复枚举。
- **数据迁移 / 索引 / 配置变更**：无新增/修改集合、字段、索引、迁移、环境变量、Secret；不测试迁移。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅 Aspire 编排（tests/api/AGENTS.md 口径；禁止直接 docker 命令）
aspire start && aspire wait admin-api agent-api && aspire wait controller-api

# ports 以 aspire describe admin-api / agent-api / cloud-controller 为准
ADMIN_API_URL=http://localhost:<admin-api-port>/graphql \
API_URL=http://localhost:<agent-api-port>/graphql \
INTERNAL_API_TOKEN=<internal-api-token> \
ADMIN_INITIAL_PASSWORD=<admin-initial-password> \
MONGODB_URI=<mongodb-uri> \
pnpm --dir tests/api test -- run src/admin-api/cloud-container-polling-contract.test.ts
```

- `tests/api` 强制串行（`fileParallelism: false`）；**禁止与 `tests/e2e` 并行跑在同一套服务上**。
- **服务配置**：沿用默认 Aspire 配置即可（cloud-controller `K8S_ENABLED=false`；admin-api 默认超时；无需新增测试开关/环境变量）。
- **测试隔离**：本用例使用管理员共享登录态 `ensureAdminLogin()`（归一化密码），但每个会写数据的用例使用唯一后缀名/ObjectId 构造夹具，并在 `afterEach`/`finally` 清理本用例创建的 `cloudcontainers`/`cloudworkloadlogs` 文档及通过 GraphQL 启动的容器；禁止跨用例共享可变状态；不修改全局管理员密码以外状态（`ensureAdminLogin` 已有幂等逻辑）。
- **清理顺序**：先删除本用例 `cloudworkloadlogs`（按 `containerId`）→ 再通过 `adminDestroyCloudContainer` 清理经 API 启动的容器（如仍活跃）→ 最后删除本用例直插的 `cloudcontainers` 文档（按 `_id` 列表）；清理失败输出可读上下文但不掩盖断言失败；不删除非本用例创建的数据。
- **重跑**：用例可独立单独运行通过；重跑前确认共享服务与 Mongo 可用，不要求重启 Aspire（与既有 `admin-api/cloud-container.test.ts` 一致）。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `ADMIN_API_URL` | 必需 | admin-api GraphQL 地址（默认 `http://localhost:10003/graphql`） |
| `ADMIN_INITIAL_PASSWORD` | `ensureAdminLogin()` 首次归一化需要；已归一化后可缺省 | admin-api 种子管理员初始密码（Aspire 注入；`helpers.ts` 既有口径） |
| `MONGODB_URI` | API-CCT2/3/4/5 必需（直插容器/日志夹具、生命周期与只读断言、清理）；API-CCT1/6/7 不需要 | 共享 Mongo 连接串；缺失时相关用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」 |
| `API_URL` / `INTERNAL_API_TOKEN` | 本 spec 不直接使用（复用 `ensureAdminLogin`/`adminGql` 即可）；如后续增加非管理员 token 拒绝子断言再需要 | 不强制；不因缺失而静默假绿 |
| `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` | 不需要（不直调 cloud-controller；admin-api 服务端已配置内部地址） | — |
| `REDIS_URL` / `CREDENTIAL_ENCRYPTION_KEY` / `HARNESS_ENABLED` / `CLOUD_HOST_MODEL_BASE_URL` | 不需要 | 本需求不涉及 Redis、模型/供应商、云容器创建或 harness |
| 新增环境变量（测试套件自身） | **无** | 被测功能无新增环境变量；本 spec 不新增测试专用开关 |

### 2.3 helpers（置于 `cloud-container-polling-contract.test.ts`，复用既有）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `adminGql` / `adminGqlRequest` / `ensureAdminLogin`（复用 `tests/api/src/admin-api/helpers.ts`） | 统一触发 admin GraphQL、带回 `{ data?, errors? }`、归一化管理员登录并返回 token | 全部 |
| `hasMongo` / `ensureMongo()` | 读取 `MONGODB_URI`，惰性连接共享 Mongo 并返回 `mongoose.mongo.Db` | API-CCT2~5、清理 |
| `uniqueSuffix()` | 时间戳 + 随机串，构造唯一容器 `name`/`namespace`；避免跨用例/跨次运行重名冲突 | 全部直插夹具 |
| `seedCloudContainer(db, overrides)` | 直插 `cloudcontainers` 文档：`name`（唯一，`contract-polling-<suffix>`）、`namespace`（`zag-test`）、`image`（`test-image`）、`status`（小写 `creating`/`connecting`/`initializing`/`online`/`exited`/`destroying`/`failed`）、`purpose`（`idle`）、`refId:null`、`connectedAt`（可按场景）、`exitedAt`、`exitReason`、`createdAt`/`updatedAt` 等模型必填/默认字段；返回 `_id`（字符串）并登记到清理列表 | API-CCT2/3/4/5 |
| `deleteCloudContainersByIds(db, ids)` | 按 `_id` 删除本次直插的 `cloudcontainers` 文档 | 全部直插夹具清理 |
| `forceContainerStatus(db, id, status)` | 将已存在容器文档 `status` 改为指定小写状态（仅用于 API-CCT3/7 构造终态或收敛证据，不改接口待验证的写后状态） | API-CCT3/7 |
| `seedWorkloadLogs(db, containerId, records)` | 按给定顺序直插 `cloudworkloadlogs`：`containerId`（ObjectId）、`workloadId`（ObjectId）、`workloadName`、`phase`（小写 `init`/`post`）、`status`（小写 `pending`/`running`/`success`/`failed`/`timeout`）、`script`、`params`、`required`、`exitCode`、`log`、`startedAt`/`finishedAt`、`createdAt`/`updatedAt`（显式递增保证顺序稳定） | API-CCT3/4/5 |
| `deleteWorkloadLogsByContainer(db, containerIds)` | 按 `containerId` 删除 `cloudworkloadlogs` | API-CCT3/4/5 清理 |
| `readCloudContainer(db, id)` / `readWorkloadLogs(db, containerId)` | 直读文档用于只读无副作用断言与清理核对 | API-CCT5 |
| `GRAPHQL_DOCS` | 本套件复用的 GraphQL 查询/变更文档（列表+控制面同查询、日志全字段、启动、销毁、introspection），字段与 `contracts/admin-cloud-container.graphql` / `contracts/admin-cloud-workload.graphql` 及 admin-web 实际 operation 一致 | 全部 |

> 通用约定：GraphQL 断言先确认 `errors` 为空再取 `data`；预期错误断言 `errors[0].message`；MongoDB 为夹具与只读事实源；所有直写仅限本 spec §3 明确列出的夹具；`waitFor` 如使用则不得以固定 `sleep` 代替条件等待（本 spec 接口均为同步读/写，无需等待周期任务）；不打印完整 token/请求体。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用/备注 |
|---|---|---|---|
| F1 | 管理员登录态 | `beforeAll`: `token = await ensureAdminLogin()` | 全部；不重复改密 |
| F2 | 直插容器夹具（全状态/终态） | `seedCloudContainer(db, { status })`：`status` 支持 `online`/`exited`/`destroying`/`failed`（以及 `creating`/`connecting`/`initializing` 如需要）；`exited` 记录带 `exitedAt`/`exitReason`；`online` 带 `connectedAt`；`destroying` 为终态边界；`name` 全局唯一（含 `uniqueSuffix()`） | API-CCT2、3、4、5；仅直插只读/生命周期夹具，不替代待测 GraphQL 写入 |
| F3 | 直插工作负载日志夹具 | `seedWorkloadLogs(db, containerId, [..])`：5 条不同 `status`（`pending`/`running`/`success`/`failed`/`timeout`）按 `createdAt` 递增；每条带 `workloadName`（如 `poll-init-1`）、`phase`（`init`/`post`）、`script`、`params`、`required`、`exitCode`、`log`；也可只插 1 条活跃记录用于收敛更新 | API-CCT3、4、5；写入字段与既有 `cloud-workload.test.ts` 同口径（小写入 → GraphQL 大写读出） |
| F4 | 真实启动容器夹具 | `GRAPHQL_DOCS.START`（`adminStartCloudContainer(purpose: IDLE)`）返回 `id`、`status`（`CREATING`/`CONNECTING` 之一），并将 id 加入清理列表 | API-CCT5、7；清理时调用 `DESTROY` 并忽略已终态错误 |
| F5 | 收敛更新夹具 | `db.collection('cloudworkloadlogs').updateOne({ _id }, { $set: { status: 'success', exitCode: 0, finishedAt: new Date(), updatedAt: new Date() } })`（以及批量把剩余活跃记录改为终态） | API-CCT4：模拟执行推进后轮询再次查询可观察到收敛 |

> **直写白名单**：仅允许 `cloudcontainers`（本 spec 直插的夹具记录）与 `cloudworkloadlogs`（本 spec 直插的夹具记录及收敛更新）；不直写 `cloudworkloads`、`cloudstorages`、`cloudhosts`、admin 账户/权限数据；不直插改变 GraphQL 写接口待验证的目标行为（API-CCT7 的启动/销毁通过真实 GraphQL mutation 完成）。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**既有契约零变更——admin GraphQL 鉴权仍为 admin JWT（缺失/非法一律 `Not authenticated`）；`adminCloudContainers` 与 `adminCloudContainerControlPlane` 同查询返回且健康路径 `online=true/message=null`，列表不得过滤终态容器；`CloudContainerStatus` 7 枚举与 `CloudWorkloadLogStatus` 5 枚举无增删改；`adminDestroyCloudContainer` 对终态容器保持幂等返回 `true` 且不产生错误/异常状态；`adminCloudContainerWorkloadLogs` 按执行顺序返回、字段快照完整、重复轮询可观察到 `PENDING`/`RUNNING` → 终态收敛且空日志返回 `[]`；只读轮询不产生数据库副作用；业务代码无后端改动**。

### 4.1 契约、鉴权与生命周期回归（API-CCT1~3、7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CCT1 | admin GraphQL 未认证/非法 token 拒绝回归 | 不带 `Authorization` 与带 `Authorization: Bearer invalid-admin-token` 分别调用：① `adminCloudContainers`（含 `adminCloudContainerControlPlane` 同查询）；② `adminCloudContainerWorkloadLogs(containerId: <任意合法 ObjectId>)`；③ `adminStartCloudContainer(purpose: IDLE)`；④ `adminDestroyCloudContainer(id: <任意合法 ObjectId>)` | ① 每个请求 `errors` 非空，`errors[0].message === 'Not authenticated'`（与既有契约 `contracts/admin-cloud-container.graphql` / `admin-cloud-workload.graphql` 一致）；② 返回无有效业务 `data`（缺失或为 null），不泄露内部字段；③ 无 500/内部错误文本；④ 鉴权失败不新增任何 `cloudcontainers`/`cloudworkloadlogs` 文档 |
| API-CCT2 | 列表 + 控制面健康硬耦合与全状态返回（需 MONGODB_URI） | 直插 4 条 `cloudcontainers` 夹具：`online`、`exited`、`failed`、`destroying`（各自唯一 `name`）；管理员 token 执行同一次 GraphQL 请求：`adminCloudContainers { id name status purpose refId createdAt connectedAt exitedAt exitReason workloads { id name } currentWorkloadName } adminCloudContainerControlPlane { online message }`；随后重复调用该查询一次 | ① 无 `errors`；② `data.adminCloudContainerControlPlane` 为 `{ online: true, message: null }`（健康路径）；③ `data.adminCloudContainers` 同时包含 4 条夹具且 `status` 精确映射为大写 `ONLINE`/`EXITED`/`FAILED`/`DESTROYING`（服务端未按终态/中间态过滤列表；前端需要看到终态行以展示禁用按钮与日志入口）；④ 每条记录包含选择的全部字段且关键类型正确：`id`/`name` 为字符串、`purpose`: `'IDLE'`、`workloads` 为数组、`createdAt` 为字符串；终态条目的 `exitedAt`/`exitReason` 与夹具对应或为 null；⑤ 两次查询的非夹具字段与夹具状态一致，无字段缺失/`Cannot query field`/非空字段错误 |
| API-CCT3 | 终态容器 `adminDestroyCloudContainer` 服务端幂等与日志可读（需 MONGODB_URI） | 直插 3 条终态夹具：`exited`（记 `C_exited`）、`failed`（`C_failed`）、`destroying`（`C_destroying`）；为 `C_exited` 直插 1 条 `cloudworkloadlogs` 记录（`success`）；依次调用 `adminDestroyCloudContainer(id)` 两次（每次对同一容器）；随后查询 `adminCloudContainerWorkloadLogs(containerId: C_exited)` 与列表 | ① 3 条销毁 mutation 均无 `errors` 且 `data.adminDestroyCloudContainer === true`（前端禁用仅为展示守卫，服务端终态幂等语义不变）；② 对 `C_exited`/`C_failed` 重复销毁后，直读 `cloudcontainers` 状态保持 `exited`/`failed`（不产生新错误状态/不删除容器记录，`exitedAt` 保留）；③ `C_destroying` 在 `K8S_ENABLED=false` 下经真实销毁路径收敛为 `exited`（`destroying → exited` 幂等兑现；若响应已返回 `true` 则以最终直读状态属于 `exited`/`destroying` 且无异常错误为准，不出现非终态/ 500）；④ 第二次调用仍返回 `true` 且不产生错误；⑤ `C_exited` 的日志查询无 `errors`，返回 1 条记录且 `status === 'SUCCESS'`（终态容器日志查看能力不受影响） |
| API-CCT7 | 真实「启动 → 销毁 → 终态可读」链路（无直插状态） | 管理员 token 调 `adminStartCloudContainer(purpose: IDLE)` 创建容器 C_idle；记录返回的 `id`/`status`；立即查询列表确认该 id 存在；调用 `adminDestroyCloudContainer(id: C_idle)`；再查询列表与 `adminCloudContainerWorkloadLogs(containerId: C_idle)` | ① 启动无 `errors`，返回 `id` 非空、`purpose === 'IDLE'`、`status` 属于 `CREATING`/`CONNECTING`；② 列表含该 id 且状态与返回一致；③ 销毁无 `errors` 且返回 `true`；④ 销毁后列表该行 `status === 'EXITED'`（前端终态守卫依据的枚举值来自真实链路）；⑤ 此时该容器日志查询无 `errors`，返回 `[]`（无日志空态，前端据此停止自动轮询）；⑥ `finally` 兜底再调用一次销毁清理（幂等忽略错误）并确认无本用例遗留活跃容器 |

### 4.2 日志状态、收敛轮询与只读语义（API-CCT4~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CCT4 | 日志状态枚举、执行顺序与「再次轮询可观察到收敛」（需 MONGODB_URI） | 直插 1 条 `online` 容器夹具（或使用任何存在的容器 id）与 5 条 `cloudworkloadlogs`（按 `createdAt` 递增）：依次 `pending` / `running` / `success` / `failed` / `timeout`，命名 `poll-log-1..5`，带不同 `phase`/`required`/`params`/`exitCode`/`log` 快照；调 `adminCloudContainerWorkloadLogs(containerId)` 查询全字段（`id containerId workloadId workloadName phase status script params required exitCode log startedAt finishedAt`）；再将 `poll-log-1` 通过 Mongo 更新为 `status: 'success'`, `exitCode: 0`, `finishedAt` 非空；再次调用同一日志查询 | ① 首次查询无 `errors`，返回 5 条且顺序为 `poll-log-1..5`（按执行顺序升序）；② `status` 为大写枚举依次 `PENDING`、`RUNNING`、`SUCCESS`、`FAILED`、`TIMEOUT`（前端据此识别未收敛集合 `{PENDING,RUNNING}`）；③ `phase` 大写 `INIT`/`POST`，`containerId === 容器 id`、`workloadId` 为字符串、`workloadName`/`script`/`log` 与夹具一致、`params` 为对象快照、`required` 布尔值、`exitCode` 数字或 null、`startedAt`/`finishedAt` 字符串或 null；④ 第二次查询返回 5 条且 `poll-log-1.status === 'SUCCESS'`（其余不变），证明前端重复轮询可观察收敛；⑤ 将剩余 `running` 更新为 `timeout` 后再查：`PENDING`/`RUNNING` 均不再出现（全部收敛）；⑥ 无 `Cannot query field`/类型错误 |
| API-CCT5 | 空日志与重复只读查询无副作用（轮询安全；需 MONGODB_URI） | 用 `adminStartCloudContainer(IDLE)` 创建容器 C_empty（或直插 `online` 容器夹具，不插任何日志）；记录 `cloudcontainers` 目标文档与 `cloudworkloadlogs` 总数；连续 3 次调用日志查询（`adminCloudContainerWorkloadLogs(C_empty)`）并穿插 3 次列表+控制面查询；最后直读 Mongo 对比 | ① 每次日志查询无 `errors` 且 `data.adminCloudContainerWorkloadLogs` 为 `[]`；② 每次列表+控制面查询无 `errors`，控制面 `online: true`；③ `cloudcontainers` 目标文档在 3 次只读轮询前后关键字段（`status`/`updatedAt`/`connectedAt`/`exitedAt`/`exitReason`）完全不变；④ `cloudworkloadlogs` 中该 `containerId` 文档数始终为 0（只读不写入）；⑤ 容器总数无增长，无 5xx/错误响应；⑥ `finally` 清理启动容器与夹具 |

### 4.3 契约守卫（API-CCT6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-CCT6 | 枚举值与前端实际 operation 字段契约守卫（无需 MONGODB_URI） | ① 通过 GraphQL introspection 分别查询 `__type(name: "CloudContainerStatus") { enumValues { name } }` 与 `__type(name: "CloudWorkloadLogStatus") { enumValues { name } }`；② 执行 admin-web 实际使用的列表+控制面查询（字段集合同 `apps/admin-web/src/graphql/queries.ts` 的 `ADMIN_CLOUD_CONTAINERS`）与日志查询（字段集合同 `ADMIN_CLOUD_WORKLOAD_LOGS`）；③ 对 `adminDestroyCloudContainer` 使用合法但仅用于验证 schema 的字段选择（可只选 `adminDestroyCloudContainer`，不对不存在 id 断言结果） | ① `CloudContainerStatus` 枚举值集合严格等于 `{CREATING, CONNECTING, INITIALIZING, ONLINE, EXITED, DESTROYING, FAILED}`（无新增/缺失/改名）；② `CloudWorkloadLogStatus` 枚举值集合严格等于 `{PENDING, RUNNING, SUCCESS, FAILED, TIMEOUT}`；③ 两项 admin-web 实际查询均无 `errors`（字段名/类型/可空性未漂移；若环境无数据，列表/日志可为空数组但不得有 schema 校验错误）；④ 前端 `TERMINAL_CONTAINER_STATUSES` 所依赖的 `EXITED`/`DESTROYING`/`FAILED` 与日志未收敛集合 `PENDING`/`RUNNING` 均在枚举中且拼写一致；⑤ 不出现契约外新增字段/枚举值（若失败说明契约发生未授权变更，须阻塞发布并回退评审） |

> 覆盖映射：API-CCT1 → 计划 §3.1 契约零改动与 §3.2 admin-api 鉴权回归；API-CCT2 → 计划 §3.3.1 `CloudContainersPage` 终态守卫与日志入口、§6 数据模型既有状态映射；API-CCT3 → 计划 §3.3.1 终态禁用（服务端幂等不变）与裁决 C7；API-CCT4 → 计划 §3.3.1 `WorkloadLogsDialog` 派生轮询与 `cloud-container-polling.ts` 未收敛集合、裁决 C4/C5；API-CCT5 → 计划 §3.3.1 轮询只读安全与页面刷新/日志查询回归；API-CCT6 → 计划 §3.1 契约零改动、§5 L3 契约守卫；API-CCT7 → 计划 §3.3.1 启停链路与终态列表/空日志口径、§6 状态映射。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. **鉴权失败**：任意未携带/非法 Bearer 调用未返回 `Not authenticated`，返回了业务数据，或泄漏内部错误/堆栈/数据库信息。
2. **列表/控制面契约失败**：`adminCloudContainerControlPlane` 在健康路径不为 `{online:true,message:null}`；`adminCloudContainers` 过滤掉 `EXITED`/`FAILED`/`DESTROYING` 任一状态，或状态枚举大小写/值映射不符，或字段缺失/新增契约外字段/GraphQL 校验报错。
3. **销毁幂等失败**：`adminDestroyCloudContainer` 对终态容器返回错误/`false`/500，重复调用产生异常状态、删除记录或错误字段；`destroying` 容器经真实销毁路径停留在非终态或抛错（排除环境不可用的 5xx 泄漏）；失败请求不应产生的数据被修改。
4. **日志契约失败**：日志查询未按执行顺序返回；状态枚举未映射为契约大写值或与夹具不一致；字段快照（`workloadName`/`script`/`params`/`required`/`exitCode`/`log`/`startedAt`/`finishedAt`）缺失或类型不符；更新日志记录为终态后再次查询未观察到新状态（轮询不可见）；空日志未返回 `[]` 或报错。
5. **只读无副作用失败**：连续只读轮询改变了 `cloudcontainers`/`cloudworkloadlogs` 文档（字段/数量/更新时间变化）或产生新文档；出现 5xx/超时。
6. **契约守卫失败**：枚举值集合与期望不一致（新增/删除/改名）；admin-web 实际查询字段报 `Cannot query field` 或非空字段错误。
7. **测试自身失败**：未使用唯一后缀导致跨用例/跨次运行重名污染；未在 `finally`/`afterEach` 清理本用例直插的 `cloudcontainers`/`cloudworkloadlogs` 或启动容器；缺 `MONGODB_URI` 却未显式 `it.skipIf(!HAS_MONGO)` 并标注；把既有测试失败归因于环境而不排查；放宽断言/删除断言/跳过失败用例冒充通过；与 `tests/e2e` 并行运行造成共享服务假失败；修改生产代码以迎合测试而非按方案范围处理。

### 5.2 执行纪律

- **环境**：仅用 Aspire 编排（`aspire start && aspire wait admin-api agent-api && aspire wait controller-api`），禁止直接 Docker 命令；`tests/api` 强制串行（`fileParallelism: false`），禁止与 `tests/e2e` 并行同一套服务；重跑前确认服务/Mongo 可用。
- **隔离**：每个写数据用例独立唯一后缀夹具，结束后在 `finally`/`afterEach` 清理 `cloudworkloadlogs` → 销毁启动容器 → 删除直插 `cloudcontainers`；清理失败输出可读上下文但不掩盖主断言失败；不删除非本用例数据。
- **事实源**：GraphQL 响应为接口事实，MongoDB 为夹具/只读侧面事实；缺失 `MONGODB_URI` 时相关用例显式 `it.skipIf(!HAS_MONGO)` 并在标题标注「(需 MONGODB_URI)」，不静默假绿；API-CCT1/6 不依赖 Mongo。
- **零后端改动原则**：本 spec 是回归/表征测试；在现有基线上运行必须全部通过。若失败先确认是否夹具字段/连接字符串/服务未就绪导致，修复测试夹具或环境；若确认为真实契约/业务语义漂移（例如枚举被改动、终态被过滤、日志不可收敛），**停止实现并打回上游方案评审**，不得修改后端生产行为掩盖差异。
- **执行顺序**：按 `API-CCT1~7` 顺序执行便于定位，但每个用例可独立单独运行通过；通过标准 = 本 spec 全部非 skip 用例通过 + 既有 `tests/api/src/admin-api/cloud-container.test.ts`、`cloud-workload.test.ts`、`tests/api/src/cloud-controller/internal-api.test.ts` 等 `tests/api` 全量串行回归通过 + 前端 L1/L2 回归通过。
