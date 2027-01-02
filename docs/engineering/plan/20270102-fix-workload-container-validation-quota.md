---
description: 云容器基础镜像依赖校验与执行计划配额修复（Issue #973）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：admin-api 依赖图反向可达校验与 CONTAINER 禁脚本、adminStartCloudContainer 默认 Ubuntu 镜像解析/双路径镜像兼容/container 配额排除、cloud-controller WorkloadPlanDefinition 透传 workloadKind 与兜底/运行期/执行侧 container 跳过、运行期安装显式拒绝 container、契约语义同步、独立 API 集成测试 spec、测试矩阵与上线单
type: Permanent
---

# 云容器镜像依赖校验与执行计划配额修复 - 实现方案

**功能名称**：云容器镜像依赖校验与执行计划配额修复（Issue #973）
**关联 PRD**：[[../../product/draft/20270102-workload-container-validation-quota.md]]
**关联技术提案**：[[../proposals/20270102-fix-workload-container-validation-quota.md]]
**关联 Issue**：[Deliay/z-agent-gear#973](https://github.com/Deliay/z-agent-gear/issues/973)
**实现计划版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-workload-container-validation-quota`
**领域模型影响**：技术提案已同步更新 `docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`、`docs/knowledges/domain/40-云资源与Harness/01-聚合与实体.md`（上游提交 `3a1e9777`，与 PRD/提案同分支同 PR）。本实现计划不新增/修改领域概念、聚合字段、集合、索引、状态机、权限或缓存；实现期按 `common-rules.md`「代码 > 契约 > 领域模型文档」核对，如代码事实与领域模型表述（例如依赖图校验的受影响范围措辞、错误文案）存在偏差则同步回写上述三份文档并在 PR 描述列出受影响文件。

> 本计划是 [[../proposals/20270102-fix-workload-container-validation-quota.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复技术方案本身（架构、契约语义、数据模型与设计取舍以提案 §2~§6 为准并引用其路径）。本计划只做：contract / backend / frontend / infra / qa 任务拆解、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。独立后端 API 集成测试 spec 见 [[20270102-fix-workload-container-validation-quota-api-spec.md]]。
>
> **上游审核状态与待确认事项落点**：方案审核通过、问题清单为空；6 项非阻断待确认事项统一在本文 §8.2 裁决——① 依赖图校验采用「编辑节点自身子树 + 全部反向可达上游节点」受影响集合（D1，既阻断反向冲突又避免历史脏数据阻塞无关维护）；② admin-api 计划展开移除 `explicitById.size > max` 预检，统一跳过 `container` 后按可执行条目校验（D4）；③ cloud-controller 显式 `workloadPlan` 含 `container` 条目返回 `400 INVALID_WORKLOAD`（D6）；④ `WorkloadDispatcher` 四处（`startInitLocked`、`preparePostBatch`、`hasInitScripts`、`hasPostScripts`）同步跳过 `container`（D7）；⑤ 契约注释同步清理（含移除内置容器镜像允许修改脚本的旧口径）与既有 resolver 错误映射保持现状（D8/D10）；⑥ `adminStartCloudContainer` 的 `workloadIds` 路径输入校验顺序与既有 cloud-controller 400 行为对齐（D3）。

## 1. 目标与范围

### 1.1 目标

按技术提案 §1.2 目标 G1~G6 与 §8 验收标准拆解为可执行任务：

1. **依赖图反向可达校验**：admin-api 新建/更新工作负载时，按保存后的候选依赖图校验编辑节点自身及其全部反向可达上游节点的可达 `container` 集合 ≤1；反向冲突拒绝 `workload cannot depend on multiple containers` 且原配置不变；保留依赖数量、存在性、非自身、无环与 `CONTAINER` 禁依赖规则（提案 §5.1 / D1）。
2. **容器镜像脚本约束**：`CONTAINER` 的 `initScript`/`postScript` 空白归一 `null`，任一非空拒绝 `container workload cannot have scripts`；更新按合并后最终状态校验，历史误填脚本需清空后方可保存其他修改（提案 §5.2 / D2）。
3. **管理端启动默认镜像与兼容性**：`adminStartCloudContainer` 缺省/空白 `containerKey` 解析 `ubuntu-container` 当前 `containerImage` 并落库 `containerKey='ubuntu-container'`；缺失/无镜像时仅下发 `containerKey='ubuntu-container'`（由控制面回落 `WORKER_IMAGE`）并记录结构化 warn；显式 key 不可用报 `container image is not available: <key>`；`workloads` 与 `workloadIds` 两条路径均校验所选负载（含传递依赖）与目标镜像兼容；`container` 节点不占 10 条计划配额（提案 §5.3 / D3~D5）。
4. **执行计划与配额全链路统一**：admin-api 计划展开在 DFS 中跳过 `container` 节点后再校验条数；cloud-controller `WorkloadPlanDefinition` 透传 `workloadKind`，`resolveFallbackWorkloadPlan` 与 `resolveRuntimeWorkloadPlan` 跳过 `container` 且不计配额；兜底启动不把 `container` 写入 `cloudcontainers.workloadPlan`；显式 `workloadPlan` 含 `container` 直接拒绝；运行期安装显式拒绝 `container` 目标 `400 INVALID_WORKLOAD` / `container workload cannot be installed at runtime`；执行侧四处纵深跳过历史/异常计划中的 `container`（提案 §5.4 / D6~D9）。
5. **契约与文档同步**：更新三份契约的校验语义/错误文案/注释（无 schema 结构变更）；runtime SDL 注释同步；不新增数据库迁移、索引、缓存、事件或错误码枚举（提案 §3 / §4）。
6. **零回归与交付物**：不改 `agent-api` / `controller-api` / `agent-controller` 生产代码，不改 `agent-web`，`admin-web` 仅做最小修复（启动对话框计划预览/配额排除容器镜像节点、容器镜像表单脚本文案与预校验、提交脚本归一）并补组件/单测；不新增页面/字段/基础镜像选择器，不改部署 manifest/镜像/环境变量；产出本实现方案与独立 API 集成测试 spec 并同分支提交；全量相关单测/构建/API 回归通过。

### 1.2 在范围

- **contract**：`contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`、`contracts/cloud-controller-websocket.md` 的校验语义、错误文案与说明更新（无 schema 结构变更）；`servers/admin-api/src/graphql/schemas/{cloud-workload,cloud-container}.ts` 仅同步头部注释（SDL AST 与字段不变）。
- **backend（`servers/admin-api` + `servers/cloud-controller`）**：
  - `admin-api`：`CloudWorkloadService` 依赖图受影响集合校验与 `CONTAINER` 脚本约束；`workload-plan.ts` 的 `workloadKind` 感知跳过、配额口径与镜像兼容纯函数；`cloud-container` resolver 默认镜像解析、双路径兼容校验与计划过滤；对应单测更新/新增。
  - `cloud-controller`：`WorkloadPlanDefinition` 透传 `workloadKind`、`collectWorkloadDefinitions` 保留字段；兜底/运行期展开跳过 `container`；显式计划拒绝 `container`；运行期目标 `container` 拒绝；`WorkloadDispatcher` 四处纵深跳过；对应单测更新/新增。
- **frontend**：`apps/admin-web` **最小修改**（`workload-plan.ts` 计划预览跳过 `CONTAINER` 且不计配额；`StartContainerDialog` 透传 `workloadKind` 并在隐式依赖提示中排除容器镜像依赖；`WorkloadFormDialog` 容器镜像脚本文案/预校验阻止非空脚本提交；`workload-harness.ts` 容器提交脚本一律 `null`；补齐对应组件/单测）；`apps/agent-web` **零生产代码改动**（现有基础镜像选择/兼容过滤/镜像快照/GitHub 设置已消费 `containerKey`/`workloadKind`，本次契约无结构变化），执行既有 unit/browser/codegen 回归。仍不新增页面/字段/基础镜像选择器/交互流程，服务端校验是最终边界。
- **infra**：`deploy/`、`aspire/`、`packages/`、`servers/{agent-api,controller-api}` 零改动；无迁移、无缓存、无新环境变量；上线步骤与回滚/监控口径见 §7。
- **qa**：`admin-api`/`cloud-controller` 单元测试；新增独立 API 集成测试（admin 工作负载/容器启动 + cloud-controller 内部 REST），并最小更新既有 `T-IA8`（`cloud-container.test.ts`）与 `T-IA: rejects an unknown workloadId`（`cloud-workload.test.ts`）断言；全量回归；独立 API spec 文档。

### 1.3 不在范围

- **不改历史数据与迁移**：不新增/修改迁移（不新增编号、不清洗历史 `container` 脚本或历史 `cloudcontainers.workloadPlan`）；历史数据由执行侧/计划展开跳过，管理员编辑历史脏 `container` 时按最终状态校验（需清空脚本/修复依赖后方可保存），不做自动回填（提案 §4.1 / D7）。
- **不改其他服务与前端**：`servers/agent-api`（含 `resolveCreateWorkloadPlan`、镜像目录过滤、镜像快照、休眠唤醒、GitHub 项目设置）、`servers/controller-api`、`packages/agent-controller`、`apps/agent-web`、`deploy/images/**`、`deploy/k8s/**`、`aspire/**` 生产代码零改动；`apps/admin-web` 仅限上述启动对话框计划预览/配额与容器脚本表单校验的最小修复（不改页面结构/视觉/基础镜像选择器）；不新增页面/弹窗/基础镜像选择器/交互流程。
- **不改契约结构**：不新增或修改 GraphQL 字段/枚举/操作签名、内部 REST 请求/响应字段、Socket.IO 事件及载荷、错误码枚举；不新增 Redis key/TTL/缓存；不新增日志审计集合。
- **不新增 E2E / 真实 K8s 执行验证**：不新增 `tests/e2e` 或 `@smoke`；真实容器内脚本执行与镜像行为不在本需求范围（Aspire 测试以 `K8S_ENABLED=false` 运行）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约与静态基线先行<br/>更新 3 份 contract 注释/语义<br/>runtime SDL 注释同步<br/>新增 RED 单测/API 用例骨架"]
    P1["Phase 1 admin-api 服务层<br/>cloud-workload.ts 依赖图受影响校验 + CONTAINER 禁脚本<br/>workload-plan.ts 跳过 container + 兼容纯函数<br/>服务层单测"]
    P2["Phase 2 admin-api resolver<br/>cloud-container.ts 默认镜像/兼容/双路径/配额<br/>resolver 单测 + 既有测试适配"]
    P3["Phase 3 cloud-controller<br/>workload-plan.ts 透传 workloadKind/跳过 container<br/>internal-api.ts 显式计划拒绝/运行期拒绝<br/>workload-dispatcher.ts 四处纵深跳过 + 单测"]
    P4["Phase 4 API 集成测试<br/>admin/cloud-controller 新增 spec 文件<br/>更新既有 T-IA8/T-IA 断言 + 串行执行"]
    P4F["Phase 4.5 admin-web 最小修复<br/>workload-plan 跳过 CONTAINER + StartContainerDialog 透传<br/>WorkloadFormDialog/workload-harness 容器脚本校验 + 单测"]
    P5["Phase 5 门禁与文档收口<br/>全量单测/build/lint/graphql:check<br/>回归 + spec 核对 + 上线单"]

    P0 --> P1
    P1 --> P2
    P0 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P4F
    P4F --> P5
```

- **Phase 0 最先**：先改契约注释/语义（无 schema 变化，`cloud-workload.contract.test.ts` / `cloud-container.contract.test.ts` 保持绿色），同时按 §4 TDD 落点写出各层失败用例（RED）；核对既有测试受影响点（F12）。
- **Phase 1 与 Phase 3 可并行**：分别只动 `admin-api` 服务层与 `cloud-controller`；Phase 2 依赖 Phase 1 的 `workload-plan.ts` 纯函数；Phase 3 不依赖 `admin-api` 实现（只读定义兼容旧调用）。
- **Phase 4 依赖 P1~P3**：API 集成测试按独立 spec 先写断言并验证 RED（或针对已知现状逐条转 GREEN），按 `tests/api/AGENTS.md` 通过 Aspire 串行执行；不并行 `tests/e2e`。
- **Phase 4.5（admin-web）**：在后端/契约口径冻结后完成 admin-web 最小修复与组件/单测；只改 `apps/admin-web` 计划预览/配额与容器脚本表单相关文件，不改页面结构/视觉、不新增基础镜像选择器。
- **Phase 5 收口**：核对契约/领域模型/实现一致、全量相关测试与构建通过、零改动子项目 diff 边界（除允许的注释/单测适配与 `admin-web` 最小修复）。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/admin-cloud-workload.graphql` | 修改（注释/语义） | ① 第 14 行脚本约束改为：`STANDARD/HARNESS` 至少其一非空（trim 后）；`CONTAINER` 的 `initScript`/`postScript` 必须均为空（空白归一 `null`，任一非空报 `container workload cannot have scripts`）；② 第 22 行依赖契约补充：创建/更新均按候选依赖图校验（更新覆盖被其他节点依赖的反向上游），任一节点直接/传递可达 `CONTAINER` 数 ≤1，超限报 `workload cannot depend on multiple containers`；③ 第 26 行内置容器镜像允许修改字段移除「脚本」并补充容器镜像禁止配置脚本；④ 错误文案列表新增 `container workload cannot have scripts`。Schema 字段/枚举/入参零变化 | 提案 §3.1.1 / §5.1 / §5.2；待确认 #5；代码事实 F15 |
| `contracts/admin-cloud-container.graphql` | 修改（注释/语义） | 更新 `adminStartCloudContainer` 说明：① 缺省/空白 `containerKey` 按 `ubuntu-container` 解析当前 `containerImage` 并落库 `containerKey='ubuntu-container'`，缺失/无镜像回落 `WORKER_IMAGE`（记录 warn，不阻断）；显式 key 不可用报 `container image is not available: <key>`；② `workloads` / `workloadIds` 均校验所选工作负载（含传递依赖）与目标镜像兼容：通用负载兼容任意镜像，绑定其他镜像报 `workload is incompatible with selected container: <name>`，多容器冲突报 `workload cannot depend on multiple containers`；③ `container` 节点不进入执行计划、不占 10 条配额：`workloads` 显式包含与目标一致的容器节点视为镜像声明并跳过，计划/派生 `workloadIds` 仅含可执行条目，全选容器节点时计划为空；可执行条目 >10 才报 `expanded workloads exceed 10`；④ `workloadIds` 兼容旧调用：输入合法性校验（数组、非空字符串元素、去重前长度 ≤10、存在性）口径保持，额外校验镜像兼容；缺失目标 ID 报 `workload not found`。Schema 字段/枚举/入参零变化 | 提案 §3.1.2 / §5.3；待确认 #6；代码事实 F4/F17 |
| `contracts/cloud-controller-websocket.md` | 修改（契约说明） | ① A.2.2：`workloadPlan` 10 条上限语义明确为「可执行 `standard`/`harness` 条目数」，`container` 节点不得出现在 `workloadPlan`（显式传入含容器条目返回 `400 INVALID_WORKLOAD`，沿用既有 `workloadPlan 非法（须为已展开、去重且不超过 10 个条目的数组）` 文案）；`workloadIds` 输入的「去重前长度 ≤10」与存在性校验保持不变；仅 `workloadIds` 兜底展开跳过 `workloadKind='container'`（不推入 `effectivePlan`、不参与 10 条计数，全为容器时 `workloadPlan=[]`），`workloadIds` 落库按选择顺序语义不变；错误映射/文案保持不变；② A.2.5：目标 `workloadKind='container'` 显式返回 `400 INVALID_WORKLOAD` / `container workload cannot be installed at runtime`；目标为 `standard`/`harness` 时依赖中的 `container` 在计划展开跳过（不执行、不计配额、不计入 `entries`）。无事件/字段/错误码枚举变动 | 提案 §3.2.1 / §3.2.2 / §3.2.3 / §5.4；待确认 #3/#4；代码事实 F8/F16 |
| `servers/admin-api/src/graphql/schemas/cloud-workload.ts`、`cloud-container.ts` | 修改（仅注释） | 同步头部/字段注释口径（`CONTAINER` 禁脚本、依赖图校验、默认镜像/兼容/配额语义）；SDL 类型、字段、参数、枚举与契约保持逐字段一致，`cloud-workload.contract.test.ts` / `cloud-container.contract.test.ts` 零改动通过 | 提案 §3.1；代码事实 F11 |
| 其他契约（`contracts/observability.md`、`contracts/cloud-host.graphql` 等） | **零改动** | 无新增日志字段/指标/事件/GraphQL 结构变化 | 提案 §3.2.3 / §7.3 |

### 3.2 backend

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | **修改** | 唯一 `cloudworkloads` 写方；依赖图反向可达校验、CONTAINER 禁脚本、默认镜像解析、双路径兼容校验与计划展开跳过容器 |
| `servers/cloud-controller` | **修改** | 计划定义透传 `workloadKind`、兜底/运行期展开跳过容器与配额、显式计划/运行期目标拒绝、执行侧四处纵深跳过 |
| `servers/agent-api` | **零改动** | 前台创建云容器/镜像过滤/快照/休眠唤醒/GitHub 设置已按提案口径工作，本次仅以既有实现作为兼容语义参照；运行全量回归即可 |
| `servers/controller-api` | **零改动** | 不涉及控制器网关、会话、ACP、Redis 中继或上传载荷；错误文案/校验均在 admin-api/cloud-controller |
| `packages/agent-controller` | **零改动** | 工作容器 CLI 协议、`workload:run` 载荷与参数注入不变；容器节点不再进入计划后自然不被下发；运行既有测试回归 |

#### 3.2.1 admin-api 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/services/cloud-workload.ts` | 修改 | ① `assertScripts(initScript, postScript, kind)`：空白归一在调用前既有 `normalizeScript` 完成；`kind === 'container'` 时若 `initScript` 或 `postScript` 任一非空立即抛 `container workload cannot have scripts`（优先于 16 KiB 校验），均为空合法；`standard`/`harness` 至少一个非空与 16 KiB 校验保持既有顺序与文案。创建在 `assertScripts` 处生效；更新先合并现有脚本与入参覆盖（现有 `input.initScript === undefined ? current : normalizeScript(input)` 逻辑）再校验，历史按最终状态判定。② `validateDependencies(rawIds, selfId, kind)`：去重、`container` 禁依赖、≤5、自依赖、存在性查询与错误文案保持不变；当 `selfId !== null && ids.length === 0` 时**显式跳过存在性查询**（不执行 `CloudWorkload.find({ _id: { $in: [] } })`），并在代码注释说明取舍：清空依赖不会新增容器冲突，仅当历史脏上游自身另挂两个容器时才会因受影响校验被拦，属于可接受的保守拒绝；非容器且（`selfId !== null` 或 `ids.length > 0`）时调用 `assertDependencyGraphValid(selfId, ids)`（更新即使传 `dependsOnWorkloadIds: []` 也校验受影响上游；创建无依赖保持短路不查询）。③ `assertDependencyGraphValid(selfId, depIds)`：一次查询全量 `cloudworkloads` 投影 `dependsOnWorkloadIds`/`workloadKind` 构建图；候选图 = 现有图 + 当前节点边覆盖（创建以临时根 `'__new__'` 承载 `depIds`）；先从当前节点/临时根做 DFS 环检测，保留 `dependency cycle detected: a -> b -> ... -> a` 文案与路径；受影响集合：创建仅临时根；更新为 `selfId` + 现有图中所有可反向到达 `selfId` 的上游节点（反向邻接 BFS/DFS，含多跳，反向遍历自身也使用 visited 集合防重入）；对受影响每个节点在候选图计算可达 `container` 节点集合，**每个节点使用独立 `visited` 集合防重入**（避免某上游节点的其他历史分支存在环时死循环；候选图根环检测与可达容器收集互不替代），任一集合 >1 抛 `workload cannot depend on multiple containers`；不因无关历史脏节点阻塞编辑（D1）。`container` 节点自身可达集合为自身。 | 提案 §5.1 / §5.2；PRD 功能点 1/4；待确认 #1；代码事实 F1/F2；裁决 D1/D2 |
| `servers/admin-api/src/services/workload-plan.ts` | 修改 | ① `WorkloadDefinitionSnapshot` 增量扩展可选字段：`name?: string`、`workloadKind?: string \| null`、`containerKey?: string \| null`（旧夹具缺省按 `standard` 处理）；导出判定 `isContainerWorkloadKind(kind: unknown): boolean`（小写比较 `'container'`）。② 新增纯函数 `assertWorkloadsCompatibleWithContainer(workloadIds: readonly string[], definitions: readonly WorkloadDefinitionSnapshot[], targetContainerKey: string): void`：按入参顺序遍历显式 ID——显式 ID 不在定义集合抛 `workload not found`；DFS 依赖（包含隐式依赖）收集可达 `container` 节点集合（按节点 ID 去重），依赖缺失抛 `dependency workload not found: <id>`、环抛既有 `dependency cycle detected: <path>`；可达 `container` 数 >1 抛 `workload cannot depend on multiple containers`；恰为 1 且其 `containerKey !== targetContainerKey` 抛 `workload is incompatible with selected container: ${definition.name ?? definition.id}`（name 取显式被选负载名）；0 个（通用负载）或 1 个且 key 一致通过。③ `resolveWorkloadPlan`：保留重复显式选择校验 `duplicate workload selection` 与显式存在校验 `workload not found`；**移除** `if (explicitById.size > max)` 前置预检（D4）；DFS `visit` 校验环/依赖存在后，若定义 `isContainerWorkloadKind` 则标记完成并直接返回（不遍历其依赖、不归一参数、不推入 plan/不计数）；非容器节点保持后序、显式优先、required 语义；最终仅以 `plan.length > max` 抛 `expanded workloads exceed 10`。 | 提案 §5.1 / §5.3 / §5.4；PRD 功能点 2/3；待确认 #2；代码事实 F3；裁决 D4 |
| `servers/admin-api/src/graphql/resolvers/cloud-container.ts` | 修改 | ① 目标镜像解析（在 `try` 前/既有位置保持错误顺序）：`const targetContainerKey = (args.containerKey?.trim() || 'ubuntu-container')`；`const isExplicitKey = Boolean(args.containerKey?.trim())`；查询 `cloudWorkloadService.findContainerByKey(targetContainerKey)`。显式 key 缺失或无 `containerImage` 抛 `GraphQLError(\`container image is not available: ${targetContainerKey}\`)`；命中且镜像非空 → `containerOptions = { image, containerKey: containerWorkload.containerKey }`；缺省 key 缺失或无镜像 → 记录结构化 warn（`logger.warn({ event: 'admin-default-container-image-fallback', containerKey: 'ubuntu-container', reason: 'container_missing' \| 'image_missing' }, '...')`，不输出脚本/凭据/请求体），`containerOptions = { containerKey: 'ubuntu-container' }`（`image` 省略，交由控制面回落 `WORKER_IMAGE`），不阻断启动。② `workloads` 路径：重复显式选择校验后，一次 `cloudWorkloadService.list()` 获取定义；映射快照包含 `id/name/workloadKind/containerKey/paramSchema/dependsOnWorkloadIds`；先 `assertWorkloadsCompatibleWithContainer(selectedIds, snapshots, targetContainerKey)`，再 `resolveWorkloadPlan`（容器节点已在 DFS 跳过）；派生 `plan.map(id)` 仅可执行条目；`plan` 与 `derivedIds` 下发控制面。全选容器节点时 `plan=[]`/`derivedIds=[]`。③ `workloadIds` 路径（D3 校验顺序）：空数组直接走既有 `start(undefined, [], containerOptions)`；非空按以下顺序在调用控制面前完成校验——(a) 原始数组形状/元素校验：非数组、任一元素非字符串或 `length===0`、去重前 `raw.length > 10` → 抛错文案保持既有 GraphQL 表面 `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`（与旧 admin-api 经 `CloudControllerClient` `extractErrorMessage` 输出的一致）；(b) 去重保序；(c) `cloudWorkloadService.list()` 后校验每个去重 ID 存在，缺失抛 `workload not found`（提案 §5.3；既有 API 用例 `tests/api/src/admin-api/cloud-container.test.ts` `T-IA8` 与 `tests/api/src/admin-api/cloud-workload.test.ts` `T-IA: rejects an unknown workloadId` 同步更新断言）；(d) `assertWorkloadsCompatibleWithContainer(dedupedIds, snapshots, targetContainerKey)` 校验多容器冲突/不兼容/依赖缺失/环；(e) 仅下发去重后的 `workloadIds`（`workloadPlan` 仍为 `undefined`），由 cloud-controller 兜底展开。④ 校验失败不调用 `cloudControllerClient.start`、不创建容器/不计费。⑤ 保持 `toGraphQLError` 映射逻辑不变（D10）：校验错误在 `try` 内抛出非 `GraphQLError` 时仍由既有 `toGraphQLError` 包装并保留消息；显式镜像不可用仍为 `GraphQLError` 原形态；既有测试按既有错误形态断言。 | 提案 §5.3 / §3.2.3；PRD 功能点 2；待确认 #5/#6；代码事实 F4/F5/F17/F18；裁决 D3/D5/D10 |
| `servers/admin-api/src/graphql/schemas/cloud-workload.ts`、`cloud-container.ts` | 修改（仅注释，见 §3.1） | 与契约注释同步，不改 SDL 定义 | 提案 §3.1；代码事实 F11 |

#### 3.2.2 admin-api 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/admin-api/src/services/cloud-workload.container.test.ts` | 修改（追加用例；保留既有 T-ADM-C1~C3） | ① `CONTAINER` 脚本：创建传非空 `initScript`/`postScript`/两者 → 逐字 `container workload cannot have scripts` 且未写入；传 `'   '`/`''`/`null` → 归一 `null` 保存成功；② `update` 合并语义：已有 `container` 行传非空脚本拒绝且原文档字段不变；历史直写 DB 的脏 `container`（含非空脚本）仅改 `containerImage`/`displayName` 仍拒绝，显式传 `initScript: null` 或空白清空后可保存；正常改 `containerImage`/`displayName`/`visibility` 成功；③ 反向依赖冲突：B 依赖 A 与 `ubuntu-container`，编辑 A 使其依赖 `nixos-container` → 拒绝 `workload cannot depend on multiple containers` 且 `A.dependsOnWorkloadIds` 保持原值、B 不变；多跳反向（C→B→A，A 改到另一镜像）同样拒绝；④ 合法收敛：A 改为依赖同镜像下其他工作负载、删除不再使用依赖、通用依赖（无镜像）编辑成功；同一镜像多路径（A 经不同依赖链只达同一容器）允许；⑤ 历史脏数据容忍：直写一个与编辑对象无关的多容器冲突节点，编辑另一条无关工作负载仍可保存成功；若编辑该脏节点自身或其反向上游则拒绝；⑥ 依赖上限/自依赖/环/不存在/`container workload cannot have dependencies` 既有规则回归（若 `cloud-workload.test.ts` 已有则保持两处覆盖不冲突）。 | 提案 §5.1 / §5.2 / §8；PRD 功能点 1/4；裁决 D1/D2 |
| `servers/admin-api/src/services/cloud-workload.test.ts` | 修改（按需适配 mock/追加） | 保持 T-W10 依赖存在/去重/上限/自依赖/缺失/环（含环路径）断言；若受影响集合实现仍使用两次 `CloudWorkload.find`（存在性 + 全量图投影），适配 mock 返回值/投影；补充更新清空依赖（`dependsOnWorkloadIds: []`）调用图校验且不阻断正常清理；确保 `CONTAINER` 相关服务层断言与脚本合并无回归 | 提案 §5.1；代码事实 F12 |
| `servers/admin-api/src/services/workload-plan.test.ts` | 修改（追加用例；保留 T-WP1~T-WP7/REQ） | ① `container` 作为显式选择：不进入 plan、不计数（10 可执行 + 1 容器显式 → 10 条）；全选容器 → `[]`；容器作为隐式依赖不进入 plan、不归一参数；容器节点缺失依赖解析错误保持；② 现有 11 显式/隐式可执行仍抛 `expanded workloads exceed 10`；③ 兼容纯函数 `assertWorkloadsCompatibleWithContainer`：通用负载（0 容器）通过任意 key；匹配 key 通过；不匹配逐字 `workload is incompatible with selected container: <显式负载 name>`（含传递依赖场景，错误名取显式负载）；多容器冲突（直接/传递）抛 `workload cannot depend on multiple containers`；显式 ID 缺失 `workload not found`；依赖缺失 `dependency workload not found: <id>`；依赖环 `dependency cycle detected: ...`；显式容器节点 key 匹配通过、不匹配按容器名报不兼容；`WorkloadDefinitionSnapshot` 缺省 `workloadKind` 按 standard 兼容旧夹具。 | 提案 §5.3 / §5.4；PRD 功能点 2；待确认 #2；裁决 D3/D4 |
| `servers/admin-api/src/graphql/resolvers/cloud-container.test.ts` | 修改（更新 mock/既有期望 + 追加） | ① mock `cloudWorkloadService` 补 `findContainerByKey`；既有 `T-IA3`/`T-W7`/`T-W11` 按默认 key 解析适配：无容器定义时缺省 `ubuntu-container` 查询返回 null → `start` 收到 `containerOptions={ containerKey: 'ubuntu-container' }` 且 warn 记录；有定义时收到 `{ image, containerKey }`；既有 `T-W11` mock 定义补 `name`/`workloadKind:'STANDARD'`/`containerKey:null`（或依赖字段按需）；② 默认镜像：修改 `ubuntu-container` DTO 的 `containerImage` 后缺省启动使用最新 image 且 `containerKey='ubuntu-container'`；缺失记录/无镜像走 fallback 仅传 containerKey 并断言结构化 warn 字段 `component:'cloud-container'`、`event`/`containerKey`/`reason`，不泄露脚本；③ 显式 key：`nixos-container` 命中用其镜像；不存在/无镜像抛 `container image is not available: <key>` 且不调用 start；空白 key 按缺省；④ `workloads` 路径：不兼容逐字错误且不调用 start；多容器冲突；容器节点兼容跳过、不兼容拒绝；10 可执行 + 1 容器成功（不因显式数量误报）；11 可执行抛 `expanded workloads exceed 10`；重复/缺失/参数错误/required 既有行为不变；⑤ `workloadIds` 路径：形状/空串/去重前 >10 返回既有 `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`；未知 ID `workload not found`；去重保序下发；不兼容/多容器冲突拒绝且不调用 start；兼容仅下发 workloadIds（无 plan）；为空不查定义；⑥ 默认 key 的 `findContainerByKey` 调用发生在镜像前置校验，校验失败零副作用（`cloudControllerClient.start` 未调用）。 | 提案 §5.3；PRD 功能点 2；待确认 #5/#6；代码事实 F4/F12；裁决 D3/D5/D10 |
| `servers/admin-api/src/graphql/schemas/cloud-workload.contract.test.ts`、`cloud-container.contract.test.ts` | **零改动（回归）** | AST 逐字段一致与 `本期 purpose 仅支持 IDLE` 断言保持通过；注释更新不影响 AST | 提案 §3.1；代码事实 F11 |

#### 3.2.3 cloud-controller 生产代码

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/cloud-controller/src/services/workload-plan.ts` | 修改 | ① 导出 `isContainerWorkloadKind(kind: unknown): boolean`（字符串小写 === `'container'`）；`WorkloadPlanDefinition` 增可选 `workloadKind?: string \| null`；② `collectWorkloadDefinitions` 归一化时保留 `workloadKind: definition.workloadKind ?? 'standard'`；③ `resolveFallbackWorkloadPlan`：`visit` 取到定义后，若 `isContainerWorkloadKind(definition.workloadKind)` → `state.set(id,'done')` 后直接返回（不遍历依赖、不归一默认参数、不 push 到 `result`）；显式列表全为容器返回 `[]`；`result.length > MAX_WORKLOAD_PLAN_ENTRIES` 在跳过容器后校验；缺失/环/参数错误文案保持；④ `resolveRuntimeWorkloadPlan`：入口若显式 `input.workloadId` 定义为容器抛 `WorkloadPlanError('container workload cannot be installed at runtime')`（纵深防御，路由层前置同文案拒绝）；隐式依赖遇容器节点 `state.set('done')` 直接返回不 push；配额按跳过后的可执行 `result.length` 校验；依赖参数/环/缺失文案保持。 | 提案 §5.4；PRD 功能点 3；待确认 #4；代码事实 F7；裁决 D7/D9 |
| `servers/cloud-controller/src/routes/internal-api.ts` | 修改 | ① `resolveWorkloadPlan`（显式计划校验）：在获取 `found` 定义后建立 id→workload 映射，若任一条目对应 `isContainerWorkloadKind(workload.workloadKind)` 返回 `null`（调用方返回既有 `400 INVALID_WORKLOAD` / `workloadPlan 非法（须为已展开、去重且不超过 10 个条目的数组）`）；其余存在性/重复/类型/长度校验顺序与文案不变（D6）。② `POST /internal/containers/:containerId/workloads`：在 `collectWorkloadDefinitions` 之后、调用 `resolveRuntimeWorkloadPlan` 之前，查目标定义若为容器 → 返回 `400 { error:'INVALID_WORKLOAD', message:'container workload cannot be installed at runtime' }`；随后 `resolveRuntimeWorkloadPlan` 跳过隐式容器依赖；构建 `entries` 时对 `workloadKind` 为容器的定义防御性 `return null`（不生成执行项）。③ 启动路由兜底 `resolveFallbackWorkloadPlan` 已修复跳过容器，`effectivePlan` 不再含容器节点；`hadExplicitPlan`/`deriveWorkloadIdsFromPlan`/`workloadIds` 落库顺序语义与错误映射保持；`respondRuntimeError` 的 `WorkloadPlanError → 400 INVALID_WORKLOAD` 不变。 | 提案 §3.2.1 / §3.2.2 / §5.4；PRD 功能点 3；待确认 #3；代码事实 F8；裁决 D6/D7 |
| `servers/cloud-controller/src/services/workload-dispatcher.ts` | 修改 | 引入 `isContainerWorkloadKind`（来自 `./workload-plan.js`），四处同步纵深跳过历史/异常计划中的容器条目（D7）：① `startInitLocked` 的 plan 循环：定义缺失仍生成 DELETED 占位（既有语义）；定义存在且为容器 → `continue`，不生成 init 日志/不进入 `entries`、不触发 required 判断/不 emit；若跳过容器后无任何条目返回 `noInit`；② `hasInitScripts`：保留 `workloads.length < plan.length` 的已删除占位判定；脚本判定仅对非容器定义执行（`workloads.filter(w => !isContainerWorkloadKind(w.workloadKind)).some(...)`），容器历史脚本不触发 init；③ `preparePostBatch`：`runEntries` 过滤条件增加 `!isContainerWorkloadKind(workload.workloadKind)`（容器 postScript 不生成 post 日志/不 emit/不等待）；`deletedIds` 仍仅缺定义项；无条目返回 `null`；④ `hasPostScripts`：仅检查非容器定义的 `postScript`；不改变空脚本跳过、删除占位与 execution 状态机。 | 提案 §5.4；PRD 功能点 3/4；待确认 #4；代码事实 F9/F10；裁决 D7 |
| `servers/cloud-controller/src/repositories/workload-repository.ts`、`models/cloud-workload.ts`、`models/cloud-container.ts`、`services/container-service.ts` | **零改动** | 只读实体/模型已映射 `workloadKind`（`toEntity` 缺省 `standard`）；`container-service.start` 已支持按 plan 落库与 image/containerKey 缺省（`WORKER_IMAGE`/`null`），配额与过滤在路由/计划展开/执行侧完成；不改集合字段、索引或 plan 子文档结构 | 提案 §4.1 / §5.4；代码事实 F6/F10 |

#### 3.2.4 cloud-controller 单元测试

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/cloud-controller/src/services/workload-plan.test.ts` | 修改（追加；保留既有 T-WP*/T-RI*） | ① `def()` 支持 `workloadKind`/`containerKey`；`collectWorkloadDefinitions` 保留 `workloadKind`（缺省 standard）；② `resolveFallbackWorkloadPlan`：显式容器跳过、依赖容器跳过且不 push/不计配额、10 可执行 + 1 容器依赖成功、全容器返回 `[]`、11 可执行仍抛 `expanded workloads exceed 10`、参数/环/缺失错误不变；③ `resolveRuntimeWorkloadPlan`：隐式依赖容器跳过不产出、10 可执行 + 容器依赖成功、显式目标容器抛 `WorkloadPlanError` 文案 `container workload cannot be installed at runtime`、参数/环/缺失回归；④ 既有缺省 `workloadKind` 夹具按 standard 处理回归。 | 提案 §5.4；PRD 功能点 3；待确认 #4；代码事实 F7；裁决 D7/D9 |
| `servers/cloud-controller/src/routes/internal-api.test.ts` | 修改（追加夹具/用例；保留既有 T-R*/T-ICC*/T-CC*） | 在 `InMemoryWorkloadRepository` 增加 `container` 负载夹具（如 `wl-container-a`、`wl-container-b`，`workloadKind:'container'`，`containerKey`/`containerImage` 可选）及 `wl-std-dep-container`、`wl-std-dep-container-and-9` 等（使用既有合法 ID 或 ObjectId 形式；容器依赖链用例可新增）；用例：① 显式 `workloadPlan` 含容器条目 → 400 `INVALID_WORKLOAD` 且既有 generic message（不创建容器）；② 仅 `workloadIds` 含依赖容器的标准负载 → 201 `workloadPlan` 只含可执行项（无容器）、`workloadIds` 保持选择顺序；10 可执行 + 容器依赖成功；全显式容器（`workloadIds:['wl-container-a']`）→ 201 `workloadPlan: []`、`workloadIds:['wl-container-a']`；③ 兜底仍拒绝 11 可执行/环/缺失/非法默认值（既有 T-ICC10 回归，容器不计入但可执行超限仍报错）；④ runtime 路由目标容器 → 400 `INVALID_WORKLOAD` 且 `message` 逐字 `container workload cannot be installed at runtime`，`runtimeDispatcher.startRuntimeBatch` 未调用；⑤ runtime 目标标准负载依赖容器 → 200，`startRuntimeBatch` 入参 `entries` 不含容器且 10 可执行 + 容器依赖成功；⑥ 既有 harness runtime 门禁/参数/来源校验回归。 | 提案 §3.2 / §5.4；PRD 功能点 3；待确认 #3/#4；代码事实 F8/F13；裁决 D6/D7 |
| `servers/cloud-controller/src/services/workload-dispatcher.test.ts` | 修改（追加；保留既有 T-WD*） | 用 `mkWorkload(..., { workloadKind:'container', initScript:'echo bad', postScript:'echo bad' })` + `createContainer` 历史/异常 plan 用例（覆盖 D7 四处跳过）：① `startInitLocked`/`startInit`：计划含容器（带 initScript、甚至 `required:true`）与普通标准负载 → 只为标准负载创建 init 日志/emit，无容器日志、不触发容器必须失败；计划仅容器 → 不进入 initializing/无日志/不 emit；② `hasInitScripts`：仅容器且历史带 initScript（及有 deleted 占位）时返回 false/按既有删除占位规则（容器存在时不因脚本返回 true）；③ `hasPostScripts` 与 `runPostBatch`/`preparePostBatch`：容器带 postScript 不生成 post 日志、不 emit、不等待；与标准 post 共存时仅标准执行/记录；仅容器返回 `null`/不阻塞；④ 已完成/删除占位/空脚本/required 既有行为回归。 | 提案 §5.4；PRD 功能点 3/4；待确认 #4；代码事实 F9；裁决 D7 |
| `servers/cloud-controller/src/services/container-service.test.ts`、`container-service.image.test.ts`、`repositories/workload-repository.test.ts` | **零改动（回归）** | 落库 plan/image/containerKey 既有行为不变；新增跳过在计划/路由/执行侧完成 | 提案 §4.1 / §5.4；代码事实 F6/F10 |

#### 3.2.5 其他后端子项目（零改动回归）

| 子项目 | 结论 | 验证 |
|---|---|---|
| `servers/agent-api` | 零改动 | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`（含云容器创建/镜像兼容/可见性/GitHub 设置回归） |
| `servers/controller-api` | 零改动 | `pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build` |
| `packages/agent-controller` | 零改动 | `pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build` |

### 3.3 frontend

| 子项目/文件 | 结论 | 说明与验证 |
|---|---|---|
| `apps/admin-web/src/lib/workload-plan.ts`、`apps/admin-web/src/lib/__tests__/workload-plan.test.ts` | **修改（最小修复 + 单测）** | `WorkloadPlanDefinition` 扩展可选 `workloadKind`，新增大小写不敏感的 `isContainerWorkloadKind`；`previewWorkloadPlan` DFS 仍完成 `CONTAINER` 节点 visited/环/缺失依赖处理，但不推入 `items`/`implicitIds`、不计入 `MAX_PLAN_ITEMS`；补充单测：容器依赖不入计划/不占 10 条配额、10 可执行 + 同容器依赖不超限、容器节点缺失依赖与标准负载依赖缺失容器仍可报告 |
| `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx`、`apps/admin-web/src/components/__tests__/StartContainerDialog.test.tsx` | **修改（最小修复 + 单测）** | 从 `CloudWorkloadData.workloadKind` 透传定义快照；隐式依赖提示（`missingDeps`）排除容器镜像依赖，避免显示“将自动初始化 <镜像>”；保留显式选择列表不展示 `CONTAINER` 分组的现状；补充回归：10 条可执行负载均依赖同一容器节点时无超限提示且确认按钮可用、预览不出现容器节点、无自动初始化容器镜像提示；11 条可执行仍超限拦截 |
| `apps/admin-web/src/components/cloud-workloads/WorkloadFormDialog.tsx`、`apps/admin-web/src/components/cloud-workloads/__tests__/WorkloadFormDialog.test.tsx` | **修改（最小修复 + 单测）** | 容器镜像类型脚本文案改为“容器镜像工作负载不能配置脚本，请保持为空”；非空脚本行内提示“容器镜像工作负载不能配置脚本”并禁用保存；历史脏数据编辑预填脚本可清空/全空白后保存；补充新建/历史编辑用例 |
| `apps/admin-web/src/lib/workload-harness.ts`、`apps/admin-web/src/lib/__tests__/workload-harness.test.ts` | **修改（最小修复 + 单测）** | `toWorkloadInput` 对 `CONTAINER` 的 `initScript`/`postScript` 一律归一提交 `null`（与表单预校验一致，服务端仍为最终边界）；补充序列化用例 |
| `apps/agent-web` | **零改动** | 前台基础镜像选择、兼容过滤、镜像快照、休眠唤醒、GitHub 项目设置与工作负载设置交互均不变；无契约字段变更，GraphQL codegen 生成物零变化。执行 `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web test:unit && pnpm --dir apps/agent-web test:browser && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build` 回归 |
| `contracts/*` 生成物 | **零改动** | Schema 结构未变，`apps/*/src/graphql/generated/**` 无需重新生成；`graphql:check` 验证零漂移 |
| 回归门禁 | 既有 + 新增 | `pnpm --dir apps/admin-web test:unit && pnpm --dir apps/admin-web test:browser && pnpm --dir apps/admin-web run lint && pnpm --dir apps/admin-web run build`（含 `ui-ux-standards.test.ts`、新增/既有组件与纯函数用例） |

### 3.4 infra

| 项 | 结论 | 说明 |
|---|---|---|
| `deploy/**`、`aspire/**` | **零改动** | 无新镜像构建、无 K8s manifest/Job/PVC 变化、无 Aspire 服务拓扑/参数变化；不新增 env |
| 数据库迁移 | **零改动（无新迁移）** | 不新增集合/字段/索引/迁移脚本；不修改已有迁移；上线不执行迁移 |
| 缓存/事件 | **零改动** | 无 Redis key/TTL、Socket.IO 事件/载荷、错误码枚举变更 |
| 发布编排 | 见 §7 上线单 | 更新 `cloud-controller`、`admin-api` 与 `admin-web` 并按 §7.2 顺序发布 |

### 3.5 qa

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `tests/api/src/admin-api/workload-container-validation-quota.test.ts` | **新增** | 独立 admin GraphQL API 集成测试：`API-WCVQ-ADM1~ADM8`（见独立 spec §4）；覆盖依赖图反向冲突、同镜像/合法变更/历史脏数据容忍、容器脚本约束、默认/显式镜像解析、`workloads`/`workloadIds` 双路径兼容与配额、10 真实 + 容器显式、失败零副作用、权限回归 | 独立 API spec；提案 §3.1 / §5.1~§5.3 / §8 |
| `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts` | **新增** | 独立 cloud-controller 内部 REST API 集成测试：`API-WCVQ-CC1~CC5`（见独立 spec §4）；覆盖显式计划拒绝容器、兜底展开跳过容器与配额、全容器兜底、运行期目标容器拒绝、运行期依赖容器跳过与配额 | 独立 API spec；提案 §3.2 / §5.4 / §8 |
| `tests/api/src/admin-api/cloud-container.test.ts` | 修改（最小断言更新） | 既有 `T-IA8`（未知 `workloadId`）错误断言由 `toContain('INVALID_WORKLOAD')` 更新为 `toBe('workload not found')`（提案 §5.3 `workloadIds` 路径缺失目标 ID 口径）；其余既有用例（`T-IA*`/`T-WP*`/`T-IA10~18` 等）保持全绿 | 提案 §5.3；代码事实 F12；裁决 D3/D13 |
| `tests/api/src/admin-api/cloud-workload.test.ts` | 修改（最小断言更新） | 既有 `T-IA: rejects an unknown workloadId when starting a container`（L424~429）断言由 `expect(started.errors![0].message).toContain('INVALID_WORKLOAD')` 更新为 `expect(started.errors![0].message).toBe('workload not found')`（与 `cloud-container.test.ts` `T-IA8` 同口径）；其余既有工作负载 CRUD/依赖/可见性/日志用例保持全绿 | 提案 §5.3；代码事实 F12；裁决 D3/D13 |
| 既有 `tests/api/src/cloud-controller/internal-api.test.ts` 等其余 `tests/api` 文件 | **零改动（回归）** | 全量回归：既有工作负载 CRUD/依赖/可见性、云容器启动/销毁/日志、内部 API 认证/契约/参数/兜底/harness 等全部通过 | `tests/api/AGENTS.md`；提案 §8 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

按 `common-rules.md` 与 `tdd` skill 执行：每层先写行为断言（RED），再写最小实现（GREEN），全绿后重构；不先写实现再补断言。

| 阶段 | RED 用例（优先顺序） | GREEN 实现 | 重构机会 |
|---|---|---|---|
| P1 admin 服务层 | `cloud-workload.container.test.ts`：容器非空脚本拒绝/空白归一/历史脏行合并校验；反向依赖冲突（B 依赖 A+ubuntu，A 改 nixos）/多跳/同镜像/无关脏数据容忍 | `cloud-workload.ts` `assertScripts` 容器分支、`validateDependencies` 与 `assertDependencyGraphValid` 受影响集合 | 抽取 `collectReachableContainerIds`/`collectReverseReachableIds` 纯辅助；避免重复 DFS |
| P1 admin 计划纯函数 | `workload-plan.test.ts`：容器显式/隐式跳过、10+容器不超限、兼容纯函数各分支（通用/匹配/不匹配/多容器/缺失/环）、移除显式预检 | `workload-plan.ts` snapshot 扩展、`isContainerWorkloadKind`、`assertWorkloadsCompatibleWithContainer`、`resolveWorkloadPlan` DFS 跳过 | 复用同一 DFS/环路径构造逻辑；图访问封装为内部类/函数，接口小实现深 |
| P2 admin resolver | `cloud-container.test.ts`：默认/显式/fallback 镜像；`workloads` 兼容/容器跳过/配额；`workloadIds` 校验顺序/错误文案/去重/兼容；零副作用 | `cloud-container.ts` 目标镜像解析、双路径兼容与计划调用 | 抽取 resolver 局部纯辅助（目标 key 归一、快照映射、workloadIds 原始校验）便于单测 |
| P3 cloud-controller 计划/路由 | `workload-plan.test.ts` 与 `internal-api.test.ts`：透传 kind、兜底/运行期跳过、显式计划容器拒绝、运行期目标拒绝、配额 | `workload-plan.ts`、`internal-api.ts` | 复用 `isContainerWorkloadKind` 与 `collectWorkloadDefinitions` 归一逻辑；错误映射保持单点 |
| P3 cloud-controller 执行侧 | `workload-dispatcher.test.ts`：四处 skip（init/hasInit/post/hasPost）与历史脏脚本不产生日志/事件 | `workload-dispatcher.ts` 四处过滤与 skip | 抽取 `isExecutableWorkload`/`nonContainerDefinitions` 辅助，避免四处条件漂移 |
| P4 API 集成 | 先按独立 spec 写新测试文件并对当前实现运行确认 RED（尤其反向冲突、默认镜像、双路径兼容、配额、cloud-controller 跳过与运行期拒绝），再逐条转 GREEN；同步更新 `cloud-container.test.ts` `T-IA8` 与 `cloud-workload.test.ts` `T-IA` 未知 workloadId 断言 | 依赖 P1~P3 实现 | 仅测试 helper 抽取，不弱化断言 |
| P4.5 admin-web | `workload-plan.test.ts`：容器依赖不入 items/implicitIds、不占 10 条配额、缺失依赖仍报告；`StartContainerDialog.test.tsx`：10 可执行 + 同容器依赖不超限且预览无容器/无自动初始化容器镜像、11 可执行仍超限；`WorkloadFormDialog.test.tsx`/`workload-harness.test.ts`：容器非空脚本行内提示并阻止保存、空白可保存、提交脚本 `null` | `workload-plan.ts`、`StartContainerDialog.tsx`、`WorkloadFormDialog.tsx`、`workload-harness.ts` | 复用 `isContainerWorkloadKind`；保持 `previewWorkloadPlan` 纯函数与既有 DFS 语义 |

### 4.2 DDD 落点与领域模型同步

- **限界上下文**：`40-云资源与Harness`（`CloudWorkload`、`CloudContainer`、`CloudWorkloadLog`）。本次只收紧既有聚合不变量与执行计划语义，不新增领域概念/聚合/字段/状态机/权限。
- **写权与边界**：`admin-api` 是 `cloudworkloads` 唯一写方，依赖图与脚本约束落在 `CloudWorkloadService` 领域服务；`cloud-controller` 只读定义 + 执行计划展开不依赖 `admin-api` 已修复假设（双层防线）；`CloudContainer.workloadPlan` 语义只包含可执行条目（`standard`/`harness`），`container` 仅表达镜像归属。
- **深模块/纯函数**：`servers/admin-api/src/services/workload-plan.ts` 与 `servers/cloud-controller/src/services/workload-plan.ts` 的图遍历、兼容判定与配额均为无 Mongoose 依赖纯函数，接口小、实现深，便于 TDD 覆盖全分支；`WorkloadDispatcher` 以统一容器判定辅助函数保护执行侧。
- **历史数据口径**：不迁移、不清洗；执行侧纵深跳过；管理员编辑历史脏数据按保存后最终状态校验（需清空脚本/修复依赖）。
- **领域模型同步**：上游已更新 `docs/knowledges/domain/01-通用语言-术语表.md`、`40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md`；实现期只读核对，如代码事实（含本计划 D1 受影响范围、错误文案、默认 fallback 日志字段等）与文档不一致，按「代码 > 契约 > 领域模型文档」以代码为准回写修正并随本分支提交，PR 描述列出受影响领域模型文件。本计划不触及 `00-领域模型库-索引.md`、`02-上下文地图.md`（无限界上下文增删/边界变化）。

## 5. 测试矩阵

| 需求/规则 | 单元测试 | API 集成测试（独立 spec） | 验收口径 |
|---|---|---|---|
| 依赖图反向冲突（编辑被依赖节点；含直接/传递/多跳） | `servers/admin-api/src/services/cloud-workload.container.test.ts` | `API-WCVQ-ADM1` | 拒绝 `workload cannot depend on multiple containers`，原配置不变 |
| 同镜像多路径/合法依赖调整/无关历史脏数据容忍 | 同上 + `cloud-workload.test.ts` | `API-WCVQ-ADM2` | 合法保存成功；无关脏节点不阻塞其他编辑 |
| `CONTAINER` 脚本禁止（创建/更新合并/空白归一/历史脏行） | 同上 | `API-WCVQ-ADM3` | 非空报 `container workload cannot have scripts`；空白归一 `null`；历史行需清空 |
| `adminStartCloudContainer` 默认 Ubuntu 镜像/显式 key/fallback warn | `servers/admin-api/src/graphql/resolvers/cloud-container.test.ts` + `services/cloud-workload.test.ts`（`findContainerByKey`） | `API-WCVQ-ADM4` | 默认镜像最新、落库 `containerKey='ubuntu-container'`；显式不可用报错；缺配置 fallback 不阻断 + warn |
| `workloads` 路径镜像兼容 + 容器节点跳过/不占配额 | `workload-plan.test.ts` + `cloud-container.test.ts` | `API-WCVQ-ADM5`、`API-WCVQ-ADM7` | 不兼容报显式负载名；容器不入计划不计配额；10 真实 + 容器显式成功；11 可执行超限 |
| `workloadIds` 路径校验顺序/兼容/去重/兜底配额 | `cloud-container.test.ts` + `cloud-workload` 相关 | `API-WCVQ-ADM6`、`API-WCVQ-CC2`、`API-WCVQ-CC3` | 非法输入保持既有错误表面；缺失 `workload not found`；兼容拦截；10 真实 + 容器依赖成功；计划无容器 |
| cloud-controller 显式 `workloadPlan` 拒绝容器 | `servers/cloud-controller/src/services/workload-plan.test.ts`（若提取校验）/ `internal-api.test.ts` | `API-WCVQ-CC1` | 400 `INVALID_WORKLOAD`，不创建容器 |
| cloud-controller 兜底/运行期展开跳过容器与配额 | `servers/cloud-controller/src/services/workload-plan.test.ts` + `internal-api.test.ts` | `API-WCVQ-CC2`、`API-WCVQ-CC3`、`API-WCVQ-CC5` | 计划（含落库 `cloudcontainers.workloadPlan`）不含容器；配额只计可执行条目；运行期目标容器 400 指定文案 |
| 执行侧纵深跳过容器（四入口） | `servers/cloud-controller/src/services/workload-dispatcher.test.ts` | 不适用（由单测内存仓储覆盖；历史计划由 `internal-api` 拒绝新建，D7 口径） | 历史/异常计划容器不执行脚本、不写 `cloudworkloadlogs`、不触发 init/post/required |
| admin-web 启动对话框计划预览/配额与容器脚本表单 | `apps/admin-web/src/lib/__tests__/workload-plan.test.ts`、`components/__tests__/StartContainerDialog.test.tsx`、`components/cloud-workloads/__tests__/WorkloadFormDialog.test.tsx`、`lib/__tests__/workload-harness.test.ts` | 不适用（前端组件/纯函数单测；服务端边界由 API 集成覆盖） | 容器节点不进入预览/不占 10 条配额；10 可执行 + 同容器依赖可启动、11 可执行仍拦截；容器非空脚本前端提示并阻止提交，空白/清空后可保存且提交 `null` |
| 契约/静态守卫 | `cloud-workload.contract.test.ts`、`cloud-container.contract.test.ts`、`graphql:check` | 不适用 | SDL 与契约逐字段一致；无生成物漂移；注释口径同步 |
| 零回归（前台/其他服务/既有流程） | 既有全量单测（admin-api、agent-api、cloud-controller、controller-api、packages/agent-controller） | 既有 `tests/api` 全量（含 cloud-container/cloud-workload/internal-api 等） | 全量通过；零改动子项目构建/测试通过；`cloud-container.test.ts` `T-IA8` 与 `cloud-workload.test.ts` `T-IA` 按新口径更新 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

**无集合、字段、索引与迁移变更。** 复用既有字段并仅收紧写入/展开语义（与提案 §4.1 一致）：

| 集合 | 字段 | 本次语义 | 结构变更 |
|---|---|---|---|
| `cloudworkloads` | `workloadKind` | `standard`/`harness`/`container`；cloud-controller 只读实体与 `WorkloadPlanDefinition` 透传 | 无 |
| `cloudworkloads` | `containerKey`/`containerImage` | `container` 行；管理端缺省启动读取 `ubuntu-container.containerImage` 并落库 `containerKey` | 无 |
| `cloudworkloads` | `initScript`/`postScript` | `container` 必须均为空（空白归一 `null`），非空拒绝；标准/Harness 规则不变 | 无（服务层校验） |
| `cloudworkloads` | `dependsOnWorkloadIds` | 写入前候选图受影响集合校验（编辑节点自身 + 反向可达上游）可达 `container` ≤1 | 无 |
| `cloudcontainers` | `workloadPlan` | 新写入仅含可执行条目，不含 `container`；`container` 不占 10 条上限 | 无 |
| `cloudcontainers` | `image`/`containerKey` | 管理端缺省启动落库 `containerKey='ubuntu-container'` 与实际解析/回落后的镜像 | 无 |
| `cloudhosts` | `containerKey`/`containerImage`/`containerWorkloadId` | 不受影响（前台创建/唤醒不变） | 无 |

**历史数据口径**：不新增迁移脚本自动改写。历史 `container` 行已有非空脚本 → 新逻辑下游计划不放入执行计划、执行侧跳过；管理员后续编辑该行按保存后最终状态校验，需先清空脚本。历史 `cloudcontainers.workloadPlan` 含 `container` → 执行侧防御跳过，不执行、不写日志；新写入不再产生。

### 6.2 迁移执行顺序

| 顺序 | 动作 | 说明 |
|---|---|---|
| 0 | 无迁移/无回填 | 本次不新增迁移编号、不修改既有迁移、不执行 `syncIndexes`、不清理历史数据 |
| 1 | 部署验证数据边界 | 发布前只读核对现有 `ubuntu-container` / `nixos-container` 文档（`workloadKind='container'`、`containerKey`、`containerImage` 非空）与 `cloudworkloads` 索引/唯一约束；不修改数据 |
| 2 | 应用发布 | 见 §7.2：先 `cloud-controller` 后 `admin-api` 再 `admin-web`；无数据库写操作 |
| 3 | 回滚数据面 | 无 schema/数据迁移可回滚；仅应用版本回退；历史数据保持原样 |

## 7. 上线单

### 7.1 发布前门禁

1. **范围与 diff 核对**：分支包含 3 份契约语义/注释变更、`admin-api`（`services/cloud-workload.ts`、`services/workload-plan.ts`、`graphql/resolvers/cloud-container.ts`、schemas 注释、对应单测）、`cloud-controller`（`services/workload-plan.ts`、`routes/internal-api.ts`、`services/workload-dispatcher.ts`、对应单测）、`apps/admin-web` 最小修复（`lib/workload-plan.ts`、`components/cloud-containers/StartContainerDialog.tsx`、`components/cloud-workloads/WorkloadFormDialog.tsx`、`lib/workload-harness.ts` 及对应组件/单测）、`tests/api` 新增独立测试 + `cloud-container.test.ts` `T-IA8` 与 `cloud-workload.test.ts` `T-IA: rejects an unknown workloadId` 断言更新、本实现方案与独立 API spec；核对 `agent-api`/`controller-api`/`packages/agent-controller`/`apps/agent-web`/`deploy`/`aspire` 生产代码零 diff，`admin-web` 仅上述最小修复且不改页面结构/视觉/基础镜像选择器；核对无新增迁移/集合/索引/环境变量/事件/错误码枚举（除提案允许的 `container workload cannot have scripts` 文案）。
2. **测试命令**：
   - `pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build`
   - `pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build`
   - `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`
   - `pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build`
   - `pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build`
   - `pnpm --dir apps/admin-web test:unit && pnpm --dir apps/admin-web test:browser && pnpm --dir apps/admin-web run lint && pnpm --dir apps/admin-web run build`
   - `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web test:unit && pnpm --dir apps/agent-web test:browser && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build`
   - `aspire start && aspire wait admin-api agent-api cloud-controller && aspire wait controller-api`；按 `tests/api/AGENTS.md` 注入 `API_URL`、`ADMIN_API_URL`、`CONTROLLER_API_URL`、`CLOUD_CONTROLLER_URL`、`CLOUD_CONTROLLER_INTERNAL_TOKEN`、`INTERNAL_API_TOKEN`、`MONGODB_URI`（带 `tlsAllowInvalidCertificates=true`）、`ADMIN_INITIAL_PASSWORD` 等后串行执行 `pnpm --dir tests/api test`（禁止与 `tests/e2e` 并行；重点新增 `workload-container-validation-quota.test.ts` 两文件、更新后的 `tests/api/src/admin-api/cloud-container.test.ts` 与 `tests/api/src/admin-api/cloud-workload.test.ts` 及既有工作负载/内部 API 回归）。
3. **数据/配置预检**：只读确认 `cloudworkloads` 存在 `ubuntu-container`（有非空 `containerImage`）与 `nixos-container`；确认各环境 `WORKER_IMAGE` 已配置（默认兜底）；无需备份迁移账本或执行数据脚本。

### 7.2 发布步骤（关键顺序）

1. **发布 `cloud-controller`**：滚动部署新镜像并确认健康检查；验证内部 REST 兜底/运行期对 `container` 节点跳过、显式 `workloadPlan` 含容器返回 `400 INVALID_WORKLOAD`、运行期安装容器目标返回 `400 INVALID_WORKLOAD` / `container workload cannot be installed at runtime`；本步骤先于 `admin-api`，使仅 `workloadIds` 兼容旧的兜底配额修复立即生效，且与旧版 `admin-api` 完全兼容（旧版显式计划本就不含 `container`，`containerKey`/`image` 字段既有支持）。
2. **发布 `admin-api`**：滚动部署新镜像；确认工作负载管理依赖保存反向冲突拦截、`CONTAINER` 禁脚本校验生效；确认 `adminStartCloudContainer` 缺省启动按 `ubuntu-container` 最新镜像落库 `containerKey='ubuntu-container'`，显式 key/双路径兼容/配额校验生效；观察启动日志出现结构化 `event='admin-default-container-image-fallback'` 仅当预设缺失/无镜像时。
3. **发布 `admin-web`**：构建并发布包含前端最小修复的管理后台静态资源；确认启动对话框 10 条依赖同一基础镜像容器的可执行工作负载不再显示超限且可提交，预览不出现容器镜像节点；工作负载表单容器镜像类型非空脚本显示禁用提示；发布顺序不影响后端兼容（纯展示与前端预校验，服务端仍为最终边界）。
4. **无需发布项**：`agent-api`、`controller-api`、`packages/agent-controller`、`agent-web`、`deploy/**`、`aspire/**` 无需发布（可按常规批次验证既有服务回归）；无迁移步骤、无缓存清理、无索引重建。
5. **滚动升级兼容边界**：`admin-api` 与 `cloud-controller` 需同时包含本次变更才能完整覆盖「`workloadIds` 兼容旧调用兜底配额」；发布期间旧 controller + 新 admin 的 `workloads` 路径因新 admin 已过滤容器并按可执行计数，显式计划可被旧 controller 正确处理（旧 controller 对已展开且 ≤10 的 plan 只做长度 ≤10 校验与落库）；新 controller + 旧 admin 亦可兼容（旧 admin 显式计划已不含容器，旧 `workloadIds` 兜底由新 controller 跳过容器）。`admin-web` 旧前端仍可工作（服务端校验兜底，旧前端客户端预览可能仍把容器计入配额，发布后恢复）；回滚顺序见 §7.4。

### 7.3 发布后冒烟

- 管理员在工作负载管理新建/编辑 `CONTAINER` 工作负载提交非空 `initScript`/`postScript` → 明确报错 `container workload cannot have scripts`，原数据不变；提交空白脚本成功且保存为 `null`；编辑普通负载依赖，构造「B 依赖 A 与 Ubuntu，将 A 改为依赖 NixOS」→ 保存拒绝 `workload cannot depend on multiple containers`，A 原依赖不变。
- 在后台修改 `ubuntu-container.containerImage` 为测试地址（随后恢复），管理端不传 `containerKey` 启动容器 → 返回容器 `containerKey='ubuntu-container'`、`image` 为新地址，DB `cloudcontainers` 记录一致；显式传不存在 key → 报 `container image is not available: <key>` 且无新容器记录。
- 管理端 `workloads` 选择仅依赖 NixOS 的工作负载并指定 `ubuntu-container`（或不传 key）→ 拒绝并提示不兼容工作负载名；选择 10 条可执行工作负载（依赖同一基础镜像，含显式容器节点或不含）→ 启动成功；查看容器 `workloadPlan` 无 `container` 节点且计数 ≤10；11 条可执行超限仍报 `expanded workloads exceed 10`。
- 仅传 `workloadIds`（兼容旧调用）选 10 条工作负载（其依赖含 `container`）→ 启动成功，`cloudcontainers.workloadPlan` 仅可执行条目、无容器；仅选兼容容器节点 → 启动成功且计划为空。
- 在线容器运行期安装 `container` 类型工作负载 → 返回明确 `container workload cannot be installed at runtime`；运行期安装标准负载其依赖含容器 → 成功且执行记录/计划无容器节点。
- 管理后台启动对话框选择 10 条依赖同一基础镜像容器的可执行工作负载 → 无“展开依赖后超过单次挂载上限”提示、确认启动可用，初始化顺序预览不出现容器镜像节点与“将自动初始化 <镜像>”；选择 11 条可执行仍显示超限并禁用确认。
- 管理后台容器镜像表单填写非空初始化/清理脚本 → 行内提示“容器镜像工作负载不能配置脚本”并禁用保存；清空或仅空白后可保存，提交脚本为 `null`；历史脏数据编辑同样需清空脚本后保存。
- 查看日志：admin-api 仅出现结构化 warn 字段（无脚本/凭据）；cloud-controller 无容器节点执行日志/无异常 `500`。

### 7.4 回滚方案

- **应用回滚顺序**：先回滚 `admin-api`，再按需回滚 `cloud-controller`（二者无 schema/数据依赖；若需立即恢复旧行为先回 `admin-api` 即可停止新校验/默认镜像解析；回滚 `cloud-controller` 后仅 `workloadIds` 兜底旧配额缺陷复现，`workloads` 路径仍安全）；`admin-web` 可独立回退静态资源，回退后仅前端预览/表单预校验恢复旧行为（服务端校验仍生效）。
- **回滚兼容性**：
  - 回滚 `admin-web`：仅前端预览/表单提示回退，不影响契约或数据；后端校验仍为最终边界。
  - 回滚 `admin-api`：旧版仍读写同一 `cloudworkloads`/`cloudcontainers` 字段结构，无数据破坏；`container` 脚本/依赖约束回到旧口径（漏洞复现，仅紧急故障使用并知会）。
  - 回滚 `cloud-controller`：新版 `admin-api` 生成的显式计划不含容器且可执行 ≤10，旧 controller 可正常落库/执行；仅 `workloadIds` 兼容路径回到容器占配额/写入历史计划的旧行为（不产生新 schema 问题）。
  - 无数据库迁移/索引/缓存/环境变量回滚；历史数据未被本次写入改写（仅管理员正常 CRUD 产生的数据保留，无需回退）。
- **数据修复**：若因误操作在冒烟中修改了 `ubuntu-container` 镜像地址，使用后台工作负载编辑恢复原 `containerImage`；无其他数据回滚页。

### 7.5 监控告警

- 沿用既有 `contracts/observability.md` 与 pino/OTel 口径，不新增指标、span 或告警规则：
  - `admin-api` `component='cloud-container'`：观察 `event='admin-default-container-image-fallback'` 的结构化 warn（含 `containerKey='ubuntu-container'` 与 `reason='container_missing'|'image_missing'`），出现即排查基础镜像预置配置，不阻断启动；日志不得含脚本全文/凭据/完整请求体。
  - Admin GraphQL 错误率：关注 `container workload cannot have scripts`、`workload cannot depend on multiple containers`、`workload is incompatible with selected container:`、`container image is not available:`、`workload plan` 超限文案突增，确认是否为管理员正常校验/前端旧缓存；若出现非预期 `500`/`INTERNAL_SERVER_ERROR` 排查 resolver 异常。
  - `cloud-controller` 内部 API：关注 `400 INVALID_WORKLOAD` 中 `container workload cannot be installed at runtime`（运行期误装提示）与显式计划容器拒绝；正常业务中容器节点不应再出现在新建容器的 `cloudcontainers.workloadPlan` 或 `cloudworkloadlogs` 中，若监控/巡检发现新记录含容器节点立即排查来源并回滚。
  - 执行侧：历史/异常计划中的容器节点被跳过属于预期静默行为（不产生日志/记录）；如需审计可通过离线只读查询历史 `cloudcontainers.workloadPlan` 排查，不新增审计集合。
- 观察至少一个完整管理员编辑/启动/运行期安装链路及一次滚动发布窗口；无新增告警阈值。

### 7.6 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `WORKER_IMAGE` | **不变（既有）** | cloud-controller 缺省容器镜像；`adminStartCloudContainer` 缺省路径在 `ubuntu-container` 缺失/无镜像时通过不传 `image` 触发该值兜底 |
| `CLOUD_CONTROLLER_URL` / `INTERNAL_API_TOKEN` | **不变（既有）** | admin-api 调 cloud-controller 内部 REST；本次无新字段/端点/鉴权 |
| `MONGODB_URI` / `REDIS_URL` | **不变（既有）** | 共享 Mongo/Redis；无迁移、无 schema/索引/缓存键变更 |
| `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` / `ADMIN_TEST_PASSWORD` | **不变（既有）** | admin-api 与 tests/api 既有测试配置 |
| `API_URL` / `CONTROLLER_API_URL` / `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` | **不变（既有）** | 既有 tests/api 配置；cloud-controller 新 API 用例使用既有内部 token |
| `HARNESS_ENABLED` / `CREDENTIAL_ENCRYPTION_KEY` 等 | **不变（既有）** | 既有测试/服务配置，本需求不新增或修改必填项 |
| 新增/删除环境变量 | **无** | 无新 env/Secret/端口/镜像/CI 配置 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以本计划期仓库为准）

| 编号 | 代码事实 | 位置/证据 | 对计划的影响 |
|---|---|---|---|
| F1 | `CloudWorkloadService.assertDependencyGraphValid` 仅从 `selfId/__new__` 做 DFS，`reachableContainers` 只统计 root 子树；未检查反向上游；`update` 仅在 `input.dependsOnWorkloadIds !== undefined` 时调用 `validateDependencies`；`validateDependencies` 对空数组提前 return | `servers/admin-api/src/services/cloud-workload.ts:630-694, 766-772, 937-942` | 改为受影响集合（自身 + 反向可达上游）校验；更新传空依赖时也校验受影响上游；保留环路径与错误文案（D1） |
| F2 | `assertScripts` 仅对非 container 要求至少一个脚本；container 非空脚本未被拒绝；`normalizeScript` 空白归一 `null`；更新先合并现有脚本 | `cloud-workload.ts:198-233, 763-765, 923-931` | container 非空分支新增 `container workload cannot have scripts`；空白归一和合并语义保持（D2） |
| F3 | `WorkloadDefinitionSnapshot` 仅含 `id/paramSchema/dependsOnWorkloadIds`；`resolveWorkloadPlan` 有 `explicitById.size > max` 前置预检；DFS 对全部节点归一参数并 push；无兼容纯函数 | `servers/admin-api/src/services/workload-plan.ts:24-28, 111-170` | 扩展 snapshot 字段、移除预检、DFS 跳过容器、增加兼容纯函数（D3/D4） |
| F4 | `cloud-container` resolver 仅当 `args.containerKey` 非空白才查询镜像；未传时报 `undefined` 给控制面；`workloads` 路径先 `resolveWorkloadPlan` 再 `filter` 容器（配额误算）；`workloadIds` 路径直接转发原始数组；无兼容性校验；`toGraphQLError` 将非 `GraphQLError` 包为 `INTERNAL_SERVER_ERROR` 并保留消息 | `servers/admin-api/src/graphql/resolvers/cloud-container.ts:30-42, 173-246` | 默认 key 解析/fallback warn；双路径兼容；workloads 先兼容后计划（跳过容器）；workloadIds 本地校验顺序（D3/D5/D10） |
| F5 | `cloudWorkloadService.list()` 返回全部 DTO（含 `workloadKind` 大写、`name`、`containerKey`、`paramSchema`、`dependsOnWorkloadIds`）；`findContainerByKey` 按 `{workloadKind:'container', containerKey}` 查询并返回 DTO | `cloud-workload.ts:733-736, 1088-1091, 1118-1184` | resolver 一次 `list()` 取快照映射给纯函数；缺省镜像查询复用 `findContainerByKey` |
| F6 | cloud-controller `CloudWorkloadEntity` 已有 `workloadKind?: string|null`；`RawDoc` 与 `toEntity` 映射缺省 `'standard'`；只读模型 schema 已含 `workloadKind` 枚举与索引 | `servers/cloud-controller/src/repositories/workload-repository.ts:11-101`；`models/cloud-workload.ts:34-58` | repository/model 零改动；仅 `WorkloadPlanDefinition`/`collectWorkloadDefinitions` 补齐透传 |
| F7 | cloud-controller `WorkloadPlanDefinition` 无 `workloadKind`；`collectWorkloadDefinitions` 仅归一 `id/paramSchema/dependsOnWorkloadIds`；`resolveFallbackWorkloadPlan`/`resolveRuntimeWorkloadPlan` 访问全部定义 push 并统计 `result.length > 10` | `servers/cloud-controller/src/services/workload-plan.ts:34-39, 112-158, 216-293` | 透传 `workloadKind`、跳过容器、配额按可执行项、运行期根容器防御抛错（D7/D9） |
| F8 | cloud-controller `resolveWorkloadPlan`（显式计划校验）只校验条目类型/存在性/长度未校验 `workloadKind`；启动路由仅 `workloadIds` 时调用 `resolveFallbackWorkloadPlan`；运行期路由调用 `resolveRuntimeWorkloadPlan` 后按脚本构造 entries；`resolveWorkloadIds` 校验顺序：非数组→元素非空字符串→`raw.length > MAX_WORKLOAD_IDS(10)`（去重前）→去重保序→存在性；非法返回 400 `{error:'INVALID_WORKLOAD', message:'workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）'}`；admin client `extractErrorMessage` 拼接 `error: message` | `internal-api.ts:278-330, 932-984, 1108-1168`；`admin-api/src/services/cloud-controller-client.ts:180-192, 226-248` | 显式计划拒容器（D6）；运行期目标容器前置拒绝（D7）；admin workloadIds 原始校验顺序与错误表面保持旧客户端输出（D3） |
| F9 | `WorkloadDispatcher` 四处：`startInitLocked` 遍历 plan 按脚本建 init entries；`hasInitScripts` 按 `workloads.length < plan.length` 判删除占位并查 `initScript`；`preparePostBatch` 按 `postScript` 过滤 `runEntries`；`hasPostScripts` 查 `postScript`；均无容器跳过 | `servers/cloud-controller/src/services/workload-dispatcher.ts:307-400, 649-665, 884-950` | 四处同步跳过容器（D7）；缺失定义占位/空脚本/required 语义保持 |
| F10 | `ContainerService.start` 缺省 `image` 取 `cfg.image`，`containerKey` 缺省 `null`；`container-service.image.test.ts` 已覆盖自定义/缺省；`models/cloud-container.ts` 已有 `workloadPlan` 子文档 | `servers/cloud-controller/src/services/container-service.ts:371-415`；`models/cloud-container.ts:55, 125-126`；`container-service.image.test.ts` | 管理端缺省路径必须显式下发 `containerKey='ubuntu-container'`（即使不传 image）才能落库语义；控制面兜底 `WORKER_IMAGE` 依赖既有逻辑（D5） |
| F11 | 契约双写测试用 GraphQL `parse`/`print` 比较 AST 定义，注释不参与；`cloud-container.contract.test.ts` 额外断言契约含 `本期 purpose 仅支持 IDLE` | `servers/admin-api/src/graphql/schemas/cloud-workload.contract.test.ts`、`cloud-container.contract.test.ts` | 契约/运行时 SDL 只改注释不破坏测试；保留 `本期 purpose 仅支持 IDLE` 段落（D8） |
| F12 | 既有测试现状：`tests/api/src/admin-api/cloud-container.test.ts` `T-IA8` 与 `tests/api/src/admin-api/cloud-workload.test.ts` L424~429 `T-IA: rejects an unknown workloadId when starting a container` 均断言未知 workloadId 错误含 `INVALID_WORKLOAD`；`servers/admin-api/src/graphql/resolvers/cloud-container.test.ts` mock `cloudWorkloadService` 仅 `getByIds/list` 且断言 `start` 的 `containerOptions` 为 `undefined`；`cloud-workload.test.ts` 用 mock `CloudWorkload.find` 覆盖依赖存在/环；`workload-plan.test.ts` T-WP6 断言 11 显式超限；`cloud-controller/src/services/workload-dispatcher.test.ts` `mkWorkload` 已支持 `workloadKind` | `tests/api/src/admin-api/cloud-workload.test.ts:424-429` 等对应测试文件 | 适配 mock（补 `findContainerByKey`、更新默认 key 期望、定义快照补字段）并同步更新两处未知 workloadId 断言为 `workload not found`；不删除/弱化既有断言（D3/D13） |
| F13 | `tests/api/src/cloud-controller/internal-api.test.ts` 以 `insertWorkload` 直写 `cloudworkloads`（当前未写 `workloadKind`，实体读取缺省 standard）；内部 API 测试通过 `CLOUD_CONTROLLER_URL` + `CLOUD_CONTROLLER_INTERNAL_TOKEN`；runtime 路由单测使用 `/gate` 桩 dispatcher | `tests/api/src/cloud-controller/internal-api.test.ts`；`servers/cloud-controller/src/routes/internal-api.test.ts` | API 新增测试可直写带 `workloadKind:'container'` 的定义并清理；runtime 用例可结合真实内部 REST 与 DB 状态或独立文件（见 spec） |
| F14 | 领域模型三份文档已由上游提交 `3a1e9777` 更新（术语表、上下文概览、聚合实体），包含 Issue #973 的依赖图、容器脚本、管理端启动、执行计划配额口径 | `git show --stat 3a1e9777`；`docs/knowledges/domain/...` | 实现按此对齐；若代码事实（如 D1 受影响范围、D3 错误文案）与文档表述有差异则实现期回写修正（D14） |
| F15 | `contracts/admin-cloud-workload.graphql` 第 14 行仍允许 `CONTAINER` 两脚本均为空但未禁止非空；第 26 行仍写内置容器镜像允许修改 `脚本`；错误文案列表未含 `container workload cannot have scripts` | `contracts/admin-cloud-workload.graphql:12-53` | 按要求修改注释与错误列表（D8） |
| F16 | `contracts/cloud-controller-websocket.md` A.2.2 仍写 `workloadPlan` 长度 ≤10（未限定可执行条目/未禁止容器）；A.2.5 未列容器目标拒绝文案 | `contracts/cloud-controller-websocket.md:630-650, 688-748` | 契约语义同步（D8） |
| F17 | `admin-api` 的 `CloudControllerClient.start` 仅在 `containerOptions.image` 非空时写 `body.image`，仅在 `containerOptions.containerKey` 非空时写 `body.containerKey` | `servers/admin-api/src/services/cloud-controller-client.ts:226-248` | 缺省 fallback 传 `{ containerKey: 'ubuntu-container' }`（无 image）即可实现控制面回落且记录 key（D5） |
| F18 | `CloudWorkloadDTO` 的 `workloadKind` 为 GraphQL 大写字符串（`STANDARD/HARNESS/CONTAINER`），`mapWorkload` 负责映射；`workload-plan.ts` 纯函数需兼容大小写（小写比较） | `cloud-workload.ts:1129-1134`；`workload-plan.ts` | `isContainerWorkloadKind` 做大小写不敏感判断；snapshot 映射传大写 DTO 值也可用 |
| F19 | 前端现状：`apps/admin-web/src/lib/workload-plan.ts` 的 `WorkloadPlanDefinition` 无 `workloadKind`，`previewWorkloadPlan` 将全部依赖节点（含 `CONTAINER`）推入 `items`/`implicitIds` 并计入配额；`StartContainerDialog.tsx` 将 `preview.items.length > MAX_PLAN_ITEMS` 判超限、`missingDeps` 未排除容器镜像依赖；`WorkloadFormDialog.tsx` 容器类型未拦截非空脚本且沿用“两个脚本至少填写一个”文案；`workload-harness.ts` 的 `toWorkloadInput` 未对容器脚本归一 `null`；`apps/agent-web` 既有基础镜像选择/兼容过滤/镜像快照/GitHub 设置已消费 `containerKey`/`workloadKind` | `apps/admin-web/src/lib/workload-plan.ts:8-96`；`components/cloud-containers/StartContainerDialog.tsx:89-110,284-286,340-344`；`components/cloud-workloads/WorkloadFormDialog.tsx:115-122,575-604`；`lib/workload-harness.ts:246-255`；`apps/agent-web` | `admin-web` 需最小修改计划预览/配额与容器脚本表单预校验并补组件/单测；`agent-web` 零改动，执行既有回归（D11） |

### 8.2 计划期裁决

| 编号 | 裁决点 | 结论 | 依据/影响 |
|---|---|---|---|
| D1 | 依赖图校验范围（待确认 #1） | 采用「受影响集合」：创建校验新增节点子树；更新校验编辑节点自身 + 当前图中全部反向可达上游节点（多跳），对每个受影响节点在候选图上计算可达 `container` 集合 ≤1。反向遍历与每个受影响节点的可达容器收集均使用独立 `visited` 集合防重入（某上游节点其他历史分支存在环时不死循环）；`validateDependencies` 更新传空依赖 `[]` 时显式跳过空 `$in` 存在性查询，仍对受影响上游做图校验并在代码注释记录取舍（清空不新增冲突；仅历史脏上游另挂双容器时保守拒绝）。效果：100% 阻断本次编辑引入/保留在受影响链上的冲突；无关历史脏节点不会阻塞其他工作负载编辑。与提案 §5.1「全图或等价受影响范围」及 D1 全图语义在合法数据下等价；契约注释按此语义表述，领域模型仅回写必要措辞 | 提案 §5.1 / D1；待确认 #1；F1/F14；返工待确认 #1/#2 |
| D2 | `CONTAINER` 脚本判定顺序与合并语义 | 先 `normalizeScript` 归一空白为 `null`，再对 `container` 任一非空抛 `container workload cannot have scripts`（不先报 16 KiB）；更新先按「现有脚本 + 本次覆盖」合并得到最终状态再校验，历史脏行需显式清空（`null`/空白）后才能保存其他修改；`standard`/`harness` 至少一个非空与 16 KiB 上限保持既有顺序 | 提案 §5.2 / D2；PRD 功能点 4；待确认 #5 |
| D3 | `adminStartCloudContainer` `workloadIds` 路径校验顺序与文案（待确认 #6） | 顺序：两路互斥校验 → 目标镜像解析（既定顺序）→ `workloadIds` 原始数组校验（非数组/元素非字符串或空串/去重前长度 >10 统一抛既有前台可见文案 `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`）→ 去重保序 → 定义快照存在性校验（缺失抛 `workload not found`，提案 §5.3；同步更新 `tests/api` `cloud-container.test.ts` `T-IA8` 与 `cloud-workload.test.ts` `T-IA: rejects an unknown workloadId`）→ 镜像兼容/多容器/依赖缺失/环校验（`assertWorkloadsCompatibleWithContainer`）→ 调用控制面仅下发去重后 `workloadIds`、不带 `workloadPlan`。这样非法输入表面与既有 cloud-controller 400 行为一致，合法缺失目标按提案报 `workload not found`，校验失败零副作用。 | 提案 §5.3 / §3.1.2；待确认 #6；F4/F8/F12 |
| D4 | admin-api 计划展开预检与容器跳过（待确认 #2） | 移除 `explicitById.size > max` 前置预检；重复选择与显式存在校验保留；DFS 遇容器节点（按 `workloadKind` 大小写不敏感）标记完成、不推入、不归一参数、不计数；最终按 `plan.length > max` 校验；`workloads` 路径先做兼容校验再展开，全选容器时 `plan=[]`/`derivedIds=[]` | 提案 §5.3 / §5.4 / D3/D5；待确认 #2；F3 |
| D5 | 管理端默认镜像解析与 fallback 日志 | 目标 key = trim 显式 key || `'ubuntu-container'`；`findContainerByKey` 查询 `workloadKind='container'`；显式缺失/无镜像 → `GraphQLError('container image is not available: <key>')`；缺省缺失/无镜像 → 结构化 `logger.warn({ event:'admin-default-container-image-fallback', containerKey:'ubuntu-container', reason:'container_missing'\|'image_missing' }, ...)`（component 已绑定 `cloud-container`），`containerOptions={ containerKey:'ubuntu-container' }`（不传 `image`）由控制面回落 `WORKER_IMAGE`；命中则 `{ image, containerKey }`（用 DTO key，通常等于 targetKey）。不校验可见性（管理面全局操作） | 提案 §5.3 / D4；F5/F10/F17 |
| D6 | cloud-controller 显式 `workloadPlan` 含容器条目（待确认 #3） | `resolveWorkloadPlan` 校验条目对应定义 `workloadKind='container'` 时返回 `null`，路由沿用既有 `400 INVALID_WORKLOAD` 与既有 generic 文案 `workloadPlan 非法（须为已展开、去重且不超过 10 个条目的数组）`；不新增错误码或新错误文案；显式计划仍先做 `raw.length <=10` 等既有校验 | 提案 §3.2.1 / §5.4；待确认 #3；F8 |
| D7 | 运行期安装/目标容器拒绝与执行侧跳过（待确认 #4） | 运行期路由在 `collectWorkloadDefinitions` 后、解析计划前检查目标定义 `workloadKind='container'` → `400 INVALID_WORKLOAD` / `container workload cannot be installed at runtime`；`resolveRuntimeWorkloadPlan` 对直接调用根容器抛同义 `WorkloadPlanError` 纵深防御；隐式依赖容器跳过；`WorkloadDispatcher` 四处（`startInitLocked`、`preparePostBatch`、`hasInitScripts`、`hasPostScripts`）跳过容器（不生成执行项/日志、不 emit、不触发 required；缺失定义仍保留既有 DELETE 占位语义）；`container-service`/model/repository 不改 | 提案 §3.2.2 / §5.4 / D6/D7；待确认 #4；F6/F7/F8/F9 |
| D8 | 契约注释与错误映射（待确认 #5） | 更新三份契约（含删除 `contracts/admin-cloud-workload.graphql` 内置容器镜像允许修改 `脚本` 的旧注释、新增 `container workload cannot have scripts` 错误文案列表）；runtime SDL 仅同步注释，AST 零变化；`admin-api` 的 `toGraphQLError` 与 `cloud-workload` resolver 错误映射保持现状（前者非 `GraphQLError` 包 `INTERNAL_SERVER_ERROR` 保留消息；后者直接 `new GraphQLError`），新校验错误在既有 try 内按既有形态抛出，单测断言消息与既有错误形态，不新增错误码枚举 | 提案 §3.1 / §3.2.3；待确认 #5；F11/F15/F16 |
| D9 | cloud-controller 计划定义字段范围 | `WorkloadPlanDefinition` 仅扩展 `workloadKind?: string \| null`；不新增 `containerKey` 透传（计划展开/运行期拒绝不需要，兼容性由 admin-api 负责）；`collectWorkloadDefinitions` 保留仓库实体已有 `workloadKind`，缺省 `standard`；只读 repository/model 零改动 | 提案 §5.4 / §6.2；F6/F7 |
| D10 | 错误形态与日志/可观测性 | 新校验错误消息沿用提案白名单：`container workload cannot have scripts`、`workload cannot depend on multiple containers`、`workload is incompatible with selected container: <name>`、`container image is not available: <key>`、`container workload cannot be installed at runtime`、`expanded workloads exceed 10`、`workload not found`、`dependency workload not found: <id>`、`dependency cycle detected: <path>`、既有 `INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）`；不打印脚本/凭据/请求体；无新事件/指标/错误码枚举；`logger` 仅结构化字段 | 提案 §3.2.3 / §7；`common-rules.md` 日志规范；F4/F8 |
| D11 | 前端/其他服务/infra 范围 | `admin-web` 做最小修复：计划预览/配额跳过 `CONTAINER`（含隐式依赖提示排除容器、不占 10 条配额）与容器镜像脚本表单文案/预校验/提交归一，并补对应组件与纯函数单测；`agent-web`、`agent-api`/`controller-api`/`packages/agent-controller`、`deploy/**`/`aspire/**` 生产代码零改动；不改页面结构/视觉/基础镜像选择器/交互流程；执行各自测试/构建回归；无新 env/迁移/索引/缓存；管理端/agent-web 既有错误展示直接显示服务端校验文案 | 提案 §1.3 / §5.5 / §7.4；PRD 功能点 2/4/5；F19 |
| D12 | 历史数据策略与契约/领域模型回写 | 不迁移、不清洗、不自动改写历史 `container` 脚本或历史 `workloadPlan`；执行侧跳过保证不执行不写日志；管理员编辑历史脏 `container` 需清空脚本；领域模型已上游同步，如实现细节（D1 受影响集合、D3 错误文案、D5 warn 字段）与领域模型文档不一致则按代码事实回写三份文档并同分支提交，PR 列出受影响文件 | 提案 §4.1 / D7；F14；`common-rules.md` Domain Model Sync |
| D13 | 既有测试/夹具适配边界 | 仅允许最小适配：`tests/api/src/admin-api/cloud-container.test.ts` `T-IA8` 改为 `workload not found`；`tests/api/src/admin-api/cloud-workload.test.ts` L424~429 `T-IA: rejects an unknown workloadId` 改为 `workload not found`；`servers/admin-api/src/graphql/resolvers/cloud-container.test.ts` mock/期望补 `findContainerByKey`/默认 `containerKey` 与定义快照字段；`cloud-workload.test.ts` 按图查询 mock 适配；`workload-dispatcher.test.ts` 复用 `mkWorkload` 支持 `workloadKind`；不得删除或弱化其他既有断言；新增测试按独立 spec 文件与用例编号落地 | `common-rules.md` Test Pitfalls；待确认 #5/#6；F12/F13 |
| D14 | 发布顺序与回滚 | 发布先 `cloud-controller` 后 `admin-api`，无迁移/缓存/前端/环境变量步骤；回滚先 `admin-api` 后（按需）`cloud-controller`，无数据/schema 回滚；兼容旧版本 `admin-api`/`cloud-controller` 的滚动窗口按 §7.2 说明 | 提案 §6.2 依赖约束；§7 上线单 |

## 9. 验收 checklist

### 9.1 契约与数据

- [ ] `contracts/admin-cloud-workload.graphql` 脚本约束（`CONTAINER` 禁非空脚本）、依赖图反向校验、内置容器镜像可改字段（移除脚本）、错误文案列表已同步；schema 结构零变化。
- [ ] `contracts/admin-cloud-container.graphql` 已补充默认 `ubuntu-container` 解析/fallback、双路径兼容错误、容器不占配额、`workloadIds` 校验口径；schema 结构零变化。
- [ ] `contracts/cloud-controller-websocket.md` A.2.2/A.2.5 已同步可执行条目配额、显式计划拒绝容器、兜底/运行期跳过容器、运行期容器目标拒绝文案；无新增事件/字段/错误码枚举。
- [ ] runtime SDL 仅注释同步，双写契约测试与 `graphql:check` 通过；无数据库集合/字段/索引/迁移/缓存变更；无新增环境变量。

### 9.2 后端行为

- [ ] `admin-api` 创建/更新工作负载：反向依赖冲突（含多跳）拒绝 `workload cannot depend on multiple containers` 且原配置不变；同镜像多路径/合法调整/无关历史脏数据容忍通过；依赖上限/自依赖/环/存在性/`CONTAINER` 禁依赖既有规则不变。
- [ ] `admin-api` `CONTAINER` 脚本：创建/更新非空 `initScript`/`postScript` 拒绝 `container workload cannot have scripts`（空白归一 `null`）；历史脏行需清空脚本后可保存其他字段；正常容器镜像/展示名/可见性编辑成功。
- [ ] `adminStartCloudContainer`：缺省/空白 `containerKey` 使用 `ubuntu-container` 最新 `containerImage` 并落库 `containerKey='ubuntu-container'`；缺失/无镜像 fallback 仅传 `containerKey` 并结构化 warn、不阻断；显式 key 不可用报 `container image is not available: <key>`；失败零副作用。
- [ ] `admin-api` `workloads` 与 `workloadIds` 双路径均执行镜像兼容校验（通用兼容/绑定需匹配/不兼容显式负载名/多容器冲突），`workloadIds` 原始校验顺序与错误表面符合 D3；`container` 节点不进入计划、不占 10 条配额；10 真实 + 容器成功，11 可执行报 `expanded workloads exceed 10`。
- [ ] `cloud-controller` `WorkloadPlanDefinition`/`collectWorkloadDefinitions` 透传 `workloadKind`；兜底/运行期展开跳过 `container` 且不占配额；全容器兜底返回空计划且 `workloadIds` 选择顺序落库不变；显式 `workloadPlan` 含容器 400 `INVALID_WORKLOAD`；运行期目标容器 400 指定文案。
- [ ] `WorkloadDispatcher` 四处（`startInitLocked`/`preparePostBatch`/`hasInitScripts`/`hasPostScripts`）跳过历史/异常计划容器：不执行脚本、不写 `cloudworkloadlogs`、不 emit、不触发 required/不进入初始化/不阻塞 post。
- [ ] `apps/admin-web` 启动对话框计划预览/配额不把 `CONTAINER` 节点计入 `items`/`implicitIds` 与 10 条上限，隐式依赖提示不提示自动初始化容器镜像；10 条可执行负载均依赖同一容器节点时可确认启动，11 条可执行仍超限拦截；容器镜像表单非空脚本行内提示“容器镜像工作负载不能配置脚本”并阻止保存，空白/清空后可保存并提交 `null`。
- [ ] 零改动子项目 `agent-api`、`controller-api`、`packages/agent-controller`、`apps/agent-web`、`deploy/**`、`aspire/**` 生产代码无 diff；`admin-web` 仅最小修复文件有 diff；既有行为回归通过。

### 9.3 测试与文档

- [ ] `pnpm --dir servers/admin-api test`、`pnpm --dir servers/cloud-controller test` 全绿（含新增容器/反向依赖/计划/路由/调度器用例与既有 contract/no-console 守卫）。
- [ ] `pnpm --dir servers/agent-api test`、`pnpm --dir servers/controller-api test`、`pnpm --dir packages/agent-controller test` 及各 `build` 全绿。
- [ ] `pnpm --dir apps/admin-web test:unit && pnpm --dir apps/admin-web test:browser && pnpm --dir apps/admin-web run lint && pnpm --dir apps/admin-web run build` 全绿（含新增计划预览/容器脚本用例与既有 UI/UX 守卫）；`pnpm --dir apps/agent-web run graphql:check && test:unit && test:browser && lint && build` 全绿。
- [ ] Aspire 串行执行 `pnpm --dir tests/api test` 全绿：新增两个 `workload-container-validation-quota.test.ts`（`API-WCVQ-ADM1~ADM8`、`API-WCVQ-CC1~CC5`）与更新后的 `cloud-container.test.ts` `T-IA8`、`cloud-workload.test.ts` `T-IA: rejects an unknown workloadId` 及既有套件通过；不与 `tests/e2e` 并行。
- [ ] 本实现方案与独立 API spec 已提交同分支；领域模型三份文档已核对，若有实现期回写则同 PR 更新并在 PR 描述列出；上线单 §7 的发布步骤/回滚/监控/环境变量清单已确认执行。

### 9.4 上线收口

- [ ] 发布前门禁与命令全通过；无迁移/缓存/索引/环境变量动作。
- [ ] 按顺序先发布 `cloud-controller` 再 `admin-api` 再 `admin-web`；发布后冒烟（§7.3）完成，`cloudcontainers.workloadPlan`/`cloudworkloadlogs` 新记录无容器节点。
- [ ] 监控确认无异常 `admin-default-container-image-fallback` 持续告警、无异常 500；回滚方案（§7.4）已同步值班/发布人。
