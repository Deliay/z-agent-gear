---
description: 管理后台容器镜像工作负载表单、GraphQL 字段与启动容器对话框适配（Issue #975）实现方案——从已评审 PRD/技术方案拆解 contract / backend / frontend / infra / qa 任务：admin-web GraphQL 操作与生成物对齐、容器镜像表单纯净化与历史脏配置清空说明、基础镜像依赖分组单选与候选图受影响集合冲突预检、容器镜像错误中文化、启动容器基础镜像选择与兼容过滤/清理/空态、容器列表基础镜像展示，以及独立 API 契约回归 spec、测试矩阵、上线单与验收 checklist；后端与契约结构零改动
type: Permanent
---

# 管理后台容器镜像工作负载与启动容器适配 - 实现方案

**功能名称**：管理后台容器镜像工作负载与启动容器适配（Issue #975）
**关联 PRD**：[[../../product/draft/20270102-admin-web-container-image-adaptation.md]]
**关联技术提案**：[[../proposals/20270102-fix-admin-web-container-image-adaptation.md]]
**关联 Issue**：[Deliay/z-agent-gear#975](https://github.com/Deliay/z-agent-gear/issues/975)
**实现计划版本**：v1.0
**创建日期**：2027-01-02
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20270102-admin-web-container-image-adaptation`
**领域模型影响**：无影响（不修改 `docs/knowledges/domain/**`）。技术方案 §1.3/§4.2/§7 已确认本次仅修复 `apps/admin-web` 对既有容器镜像工作负载规则的表单呈现、错误提示、启动选择与列表展示适配；领域概念、术语、上下文边界、聚合、状态机、领域事件、权限与持久化数据均无变化。`docs/knowledges/domain/01-通用语言-术语表.md`、`40-云资源与Harness/00-上下文概览.md`、`40-云资源与Harness/01-聚合与实体.md` 已包含 Issue #973/容器镜像工作负载既有口径，实施期只读核对，如发现代码事实与领域模型表述不一致则按「代码 > 契约 > 领域模型文档」回写并在 PR 描述列出。

> 本计划是 [[../proposals/20270102-fix-admin-web-container-image-adaptation.md]]（技术提案 v1.0，方案审核**通过**）到可执行任务的**拆解**，不重复技术方案本身（架构、GraphQL 契约语义、数据模型与设计取舍以提案 §2~§6 为准并引用其路径）。本计划只做 contract / backend / frontend / infra / qa 任务拆解、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据模型与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **上游审核待确认事项落点**：方案审核通过、问题清单为空；4 项非阻断建议统一在 §8.2 裁决——① 基础镜像依赖上限 5 时替换不误锁、历史多容器 ID 替换/清空、已选依赖与基础镜像摘要分开；② `CONTAINER` 本地预校验补齐镜像地址 ≤512 与控制字符、显示名称 ≤64，隐藏区块跳过校验且提交归一；③ 启动对话框异步数据就绪自动初始化默认镜像且不提示、兼容分组为空展示空态；④ PRD 数据结构措辞不作阻断修改，实现按「保存后不包含脚本、参数与依赖」口径并以界面文案区分「容器镜像配置」与「基础镜像」。
>
> **独立后端 API 集成测试 spec**：[[20270102-fix-admin-web-container-image-adaptation-api-spec.md]]。本次后端行为与契约结构零变更，spec 定位为前端适配所依赖的后端 GraphQL 契约回归验证文档（执行载体现有 `tests/api` 套件，不新增后端/测试代码；详见 §3.5 与 spec §1）。

## 1. 目标与范围

### 1.1 目标

按技术提案 §1.2 目标 G1~G8 与 §10 验收标准拆解为可执行任务：

1. **G1 契约对齐与静态防线**：补齐管理后台 GraphQL 操作/片段中 `containerKey`、`containerImage`、`image` 与 `adminStartCloudContainer(containerKey:)`；以 `contracts/admin-*.graphql` 重新生成 `src/graphql/generated/**` 并同步手写类型；`graphql:check` 与 `tsc -b` 通过。
2. **G2 容器镜像表单纯净化**：`CONTAINER` 仅展示类型、名称、容器镜像配置与可见性；隐藏脚本、参数、依赖区块及「两个脚本至少填写一个」提示；提交归一为 `initScript=null`、`postScript=null`、`paramSchema=[]`、`dependsOnWorkloadIds=[]`；历史无效配置给出保存时清空说明且不阻塞保存。
3. **G3 基础镜像依赖分组、单选与冲突预检**：标准/Harness 依赖区将容器镜像独立为「基础镜像」单选（含「不指定」），其他依赖多选；总数上限 5 含基础镜像；候选图受影响集合（当前节点 + 反向可达上游）出现多容器冲突时提示「工作负载不能同时依赖多个容器镜像」并禁用保存，无关历史脏节点不阻塞。
4. **G4 错误中文化**：共享映射覆盖提案 §3.2 的 12 条服务端错误，动态后缀（镜像标识/工作负载名）保留，未知错误原样透出；工作负载保存/删除/刷新与启动容器/容器列表刷新既有错误展示路径统一复用。
5. **G5 启动容器基础镜像选择与兼容过滤**：启动对话框从已加载 `CONTAINER` 工作负载提取基础镜像目录（展示名 + 镜像地址），默认 `ubuntu-container`（缺失取首个可用）；只展示兼容的可执行工作负载；切换镜像清理不兼容已选项及其参数/必须标记并提示，保留兼容项参数；无可用目录时回退旧行为并省略 `containerKey`；异步数据就绪自动初始化不误提示。
6. **G6 预览与配额**：维持并回归现有 `CONTAINER` 节点不进入工作负载选择、隐式依赖提示与初始化顺序预览、不占 10 条配额的行为；10 条真实可执行工作负载 + 基础镜像依赖可启动，11 条可执行仍拦截；环/缺失依赖检查保持。
7. **G7 容器列表基础镜像展示**：容器列表查询与表格展示 `containerKey` 徽标与 `image` 地址；历史 `containerKey=null` 按 `ubuntu-container` 语义展示，`image=null` 显示 `-`；长地址/窄视口无横向溢出，离线降级数据同样展示。
8. **G8 零后端/契约结构/数据/权限/领域模型变更与交付物**：不修改 `servers/**`、`contracts/**`、`packages/**`、`apps/agent-web` 生产代码、数据库/Redis/鉴权/领域模型；产出本实现方案、独立 API spec 与完整 L1/L2 测试，提交当前 feature 分支。

### 1.2 在范围

- **contract**：零结构/语义改动；核对 `contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql` 已具备全部字段/入参与错误文案；仅以契约为唯一事实源重新生成 `apps/admin-web/src/graphql/generated/**`。
- **backend（零生产代码改动）**：`servers/admin-api`、`servers/agent-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller` 均零改动；既有服务端校验/错误文案作为前端映射与交互引导的权威事实源，执行回归验证。
- **frontend（`apps/admin-web`）**：
  - GraphQL 操作/片段、手写类型镜像与 codegen 生成物；
  - 共享纯函数：容器镜像字段校验、基础镜像目录/默认选择、依赖闭包与兼容判定、候选图受影响集合多容器冲突检测、共享错误中文映射；
  - `WorkloadFormDialog`：`CONTAINER` 裁剪/归一化/历史无效配置说明、容器字段本地预校验、基础镜像依赖分组单选、多容器冲突预检禁用保存、摘要分离；
  - `StartContainerDialog` + `CloudContainersPage`：基础镜像选择器、兼容过滤、切换清理提示、空态、异步初始化、提交 `containerKey`、错误映射、容器列表基础镜像列与历史回退；
  - `CloudWorkloadsPage` 错误映射统一与回归；
  - L2 单元/真实浏览器测试与既有断言适配。
- **frontend（`apps/agent-web`）**：零生产代码改动，执行既有回归（不涉及前台行为变化）。
- **infra**：`deploy/**`、`aspire/**` 等零改动；无迁移/缓存/环境变量；上线仅发布 `admin-web` 静态资源（见 §7）。
- **qa**：新增/更新 `apps/admin-web` 单测与浏览器测试；产出独立 API 契约回归 spec；既有 `tests/api` 全量回归（不新增测试文件/不改后端）；无新增 E2E。

### 1.3 不在范围

- 不修改 `contracts/**` 的 GraphQL schema 字段/枚举/入参或错误文案；不新增 GraphQL/OpenAPI/REST/SSE/Socket.IO 事件、错误码枚举。
- 不修改任何 `servers/**`、`packages/agent-controller`、`packages/observability` 生产代码；不新增/修改 `tests/api` 用例代码（既有覆盖见 API spec）。
- 不修改数据库集合/字段/索引、Redis key/TTL/缓存策略、鉴权/管理员权限/租户可见性/容器管理范围。
- 不修改 `docs/knowledges/domain/**`（无影响，理由见头部）。
- 不新增独立页面、导航入口、路由或跨项目 import；不修改 `apps/agent-web` 基础镜像/云容器/工作负载设置流程。
- 不修改既有工作负载类型、Harness 配置/协议形态、参数 schema、必须项、容器日志/强制销毁等能力。
- 不新增 L4 全栈 E2E；不验证真实 K8s 容器启动与脚本执行；不对历史数据做迁移/自动清洗（历史容器镜像脏配置在管理员保存时由前端归一清空，服务端仍为最终边界）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0["Phase 0 契约对齐与静态基线<br/>补齐 GraphQL operations/类型镜像<br/>graphql:codegen 重新生成<br/>graphql:check 转绿 + 写纯函数 RED 测试"]
    P1["Phase 1 共享纯函数<br/>workload-container.ts / workload-errors.ts<br/>workload-harness.ts paramSchema 归一<br/>单测 RED→GREEN"]
    P2["Phase 2 工作负载表单<br/>WorkloadFormDialog 裁剪/归一/历史说明<br/>容器字段预校验 / 基础镜像单选 / 冲突预检<br/>组件单测 + 浏览器测试"]
    P3["Phase 3 启动与容器列表<br/>StartContainerDialog 基础镜像选择/兼容过滤/清理/空态/异步初始化<br/>CloudContainersPage containerKey 提交 + 基础镜像列<br/>CloudWorkloadsPage 错误映射"]
    P4["Phase 4 L2 真实浏览器与回归<br/>窄视口/超长地址/轮询保输入<br/>更新既有容器/表单断言与页面夹具"]
    P5["Phase 5 门禁与文档收口<br/>graphql:check/build/lint/unit/browser<br/>tests/api 既有套件回归<br/>独立 API spec / 领域模型核对 / 上线单"]

    P0 --> P1
    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P5
```

- **Phase 0 最先**：先补齐 operations 与手写类型镜像，运行 `graphql:codegen` 生成并提交 `schema.ts`/`operations.ts`；确认 `graphql:check` 从当前失败变为通过。同时写纯函数与关键组件行为失败用例（RED）。
- **Phase 1 依赖 Phase 0**：共享纯函数是表单与启动对话框的共同底座；先完成 `workload-container.ts`、`workload-errors.ts`、`toWorkloadInput` 归一与单测，再进入组件实现。
- **Phase 2 与 Phase 3 可并行**：两者只共享 Phase 1 纯函数与已生成的 GraphQL 操作；`WorkloadFormDialog` 与 `StartContainerDialog`/`CloudContainersPage` 互不依赖。
- **Phase 4 依赖 P2/P3**：更新受影响既有测试断言（尤其 `T-WCVQ-FORM1/2`、`T-WCVQ-DLG1`）并补齐浏览器溢出/轮询测试。
- **Phase 5 收口**：全量门禁、既有 `tests/api` 回归、核对 `servers/**`/`contracts/**`/`apps/agent-web` 零 diff、文档与领域模型核对、上线单确认。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/admin-cloud-workload.graphql` | **零改动** | 已定义 `CloudWorkload.containerKey/containerImage`、`CloudWorkloadKind.CONTAINER` 与输入字段；错误文案已包含 `container workload cannot have scripts`、`workload cannot depend on multiple containers` 等 | 技术提案 §3.1 / §5；评审结论；代码事实 F11 |
| `contracts/admin-cloud-container.graphql` | **零改动** | 已定义 `CloudContainer.containerKey/image` 与 `adminStartCloudContainer(containerKey: String)` 及默认/兼容/配额说明 | 技术提案 §3.1 / §5.3；代码事实 F11 |
| 其他 `contracts/**` | **零改动** | 无新增事件/错误码/字段/端点 | 技术提案 §3.2 / §4 |
| `apps/admin-web/src/graphql/generated/**` | **重新生成（禁止手改）** | 由 Phase 0 `pnpm --dir apps/admin-web run graphql:codegen` 以 `contracts/admin-*.graphql` 与 operations 重新生成 `schema.ts`/`operations.ts`；归入 §3.3 前端交付 | 技术提案 §2.2 / §3.1；`frontend-testing-architecture.md` §3.2 |

### 3.2 backend

| 子项目 | 结论 | 理由 | 回归验证 |
|---|---|---|---|
| `servers/admin-api` | **零改动** | 容器镜像字段校验、脚本/依赖约束、依赖图受影响集合校验、`adminStartCloudContainer` 默认镜像/兼容/配额、错误文案均已由 Issue #973 收敛；本次前端直接消费既有 GraphQL 能力 | `pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build` |
| `servers/agent-api` | **零改动** | 前台云容器创建/基础镜像选择/镜像快照/休眠唤醒/GitHub 设置均不在本次范围；无契约结构变化 | `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build` |
| `servers/controller-api` | **零改动** | 不涉及控制器网关、会话/ACP、Redis 中继或上传载荷 | `pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build` |
| `servers/cloud-controller` | **零改动** | 容器启动与执行计划/配额跳过/落库 `containerKey`/`image` 已就绪；本次仅前端展示与提交 | `pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build` |
| `packages/agent-controller`（agent-controller） | **零改动** | CLI 协议、`workload:run` 载荷与参数注入不变 | `pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build` |

> 后端权威错误文案（供 §3.3.2 前端映射核对，来源代码事实 F11）：`container key is required`、`invalid container key`、`container key already exists`、`container key is immutable`、`container image is required`、`invalid container image`、`container config is only allowed for container workload`、`container workload cannot have scripts`、`container workload cannot have dependencies`、`workload cannot depend on multiple containers`、`container image is not available: <key>`、`workload is incompatible with selected container: <name>`。

### 3.3 frontend

#### 3.3.1 admin-web GraphQL 操作与类型

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/graphql/mutations.ts` | 修改 | ① `CLOUD_CONTAINER_FIELDS` 增加 `containerKey`、`image`；② `ADMIN_START_CLOUD_CONTAINER` 增加可选变量 `$containerKey: String` 并透传 `containerKey: $containerKey`；③ `CLOUD_WORKLOAD_FIELDS` 增加 `containerKey`、`containerImage`（创建/更新返回与列表一致） | 技术提案 §3.1；代码事实 F1 |
| `apps/admin-web/src/graphql/queries.ts` | 修改 | `ADMIN_CLOUD_CONTAINERS` 增加 `containerKey`、`image`；`ADMIN_CLOUD_WORKLOADS` 已含 `containerKey`/`containerImage`，保持不变 | 技术提案 §3.1；代码事实 F2 |
| `apps/admin-web/src/graphql/types.ts` | 修改 | ① `CloudContainerData` 增加可空字段 `containerKey?: string \| null`、`image?: string \| null`；② 新增/补齐启动 mutation 变量类型 `AdminStartCloudContainerMutationVariables`（`purpose`、可选 `workloadIds`/`workloads`、可选 `containerKey?: string \| null`），与生成物可空性一致；`CloudWorkloadData`/`CloudWorkloadInputData` 已具备容器字段无需重复改动 | 技术提案 §3.1；代码事实 F3 |
| `apps/admin-web/src/graphql/generated/schema.ts`、`operations.ts` | 重新生成（禁止手改） | 运行 `pnpm --dir apps/admin-web run graphql:codegen`；生成物补齐 `CloudWorkloadKind.CONTAINER`、`CloudWorkload.containerKey/containerImage`、`CloudContainer.containerKey/image`、`AdminStartCloudContainer` 的 `containerKey` 变量与返回字段，并纳入 `AdminCloudWorkloadFields`/容器片段 | 技术提案 §3.1；代码事实 F3 |

#### 3.3.2 admin-web 共享纯函数

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/lib/workload-container.ts` | **新增** | 无 React 依赖的容器镜像纯函数：① 常量 `CONTAINER_KEY_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/`、`CONTAINER_IMAGE_MAX_LENGTH = 512`、`DISPLAY_NAME_MAX_LENGTH = 64`；② `validateContainerKey(raw)`（必填/格式）、`validateContainerImage(raw)`（trim 后 1~512 且 `!/[\s\0-\x1f]/`，与 `admin-api` `assertContainerImage` 同口径）、`validateContainerDisplayName(raw)`（trim 后 ≤64，可空）；③ `extractBaseImageCatalog(workloads)`：筛选 `workloadKind=CONTAINER` 且 `containerKey`/`containerImage` trim 非空的项，映射 `displayName \|\| name`、key、image，保持加载顺序；④ `resolveDefaultContainerKey(catalog)`：优先 `ubuntu-container`，否则首个可用项，空目录返回 `null`；⑤ 依赖图纯函数（输入定义含 `id/name/workloadKind/containerKey/dependsOnWorkloadIds`）：`collectReachableContainerNodes(workloadId, definitions)`（DFS + visited 防环）、`isWorkloadCompatibleWithContainer(workload, definitions, selectedKey)`（0 个容器=通用兼容；1 个=key 匹配；>1 个=非法不兼容）、`filterExecutableWorkloads(workloads, selectedKey)`（仅 `STANDARD`/`HARNESS`，目录为空时返回全部可执行项）、`findAffectedMultiContainerConflicts(workloadId, candidateDepIds, definitions)`（候选图覆盖当前节点边，受影响集合=当前节点 + 候选图反向可达上游节点，每个节点独立 visited 计算可达 `CONTAINER` 集合，任一 >1 返回冲突节点与容器名列表） | 技术提案 §5.2 / §5.3 / §5.5；评审建议 #1/#2/#3；代码事实 F10 |
| `apps/admin-web/src/lib/workload-errors.ts` | **新增** | `mapWorkloadError(message)` 共享中文映射：先匹配两条动态前缀并保留服务端后缀（`container image is not available: ` → `容器镜像不可用：<key>`；`workload is incompatible with selected container: ` → `工作负载与所选基础镜像不兼容：<name>`）；再匹配提案 §3.2 的静态错误（含 `container key is required`→`镜像标识必填`、`invalid container key`→格式规则提示、`container key already exists`→`镜像标识已存在`、`container key is immutable`→`镜像标识创建后不可修改`、`container image is required`→`容器镜像地址必填`、`invalid container image`→地址格式规则提示、`container config is only allowed for container workload`→`仅容器镜像类型工作负载允许配置容器镜像字段`、`container workload cannot have dependencies`→`容器镜像工作负载不能依赖其他工作负载`、`container workload cannot have scripts`→`容器镜像工作负载不能配置脚本`、`workload cannot depend on multiple containers`→`工作负载不能同时依赖多个容器镜像`）；未命中容器映射时回退 `mapHarnessConfigError(message)`，仍未命中则原样返回 | 技术提案 §3.2 / §5.6；评审结论；代码事实 F8/F11 |
| `apps/admin-web/src/lib/workload-harness.ts` | 修改 | `toWorkloadInput` 对 `CONTAINER` 补齐 `paramSchema: []`（当前仍提交 `base.paramSchema`），确保脚本 `null`、参数空数组、依赖空数组同时归一；容器编辑不提交 `containerKey`、创建提交 `workloadKind=CONTAINER`/`containerKey`/`containerImage`/`displayName` 保持不变 | 技术提案 §5.1；评审建议 #2；代码事实 F5 |
| `apps/admin-web/src/lib/workload-plan.ts` | **零改动（回归）** | 已有 `isContainerWorkloadKind` 与 `previewWorkloadPlan` 跳过 `CONTAINER` 输出/配额逻辑（Issue #973 已实现），并已有单测覆盖容器依赖不入 `items`/`implicitIds`、不占 10 条、缺失依赖仍报告；本次仅复用与回归，不改语义 | 技术提案 §5.4；代码事实 F10 |
| `apps/admin-web/src/lib/harness-config.ts` | **零改动（回归）** | 保留 `mapHarnessConfigError` 供 Harness 配置页使用，并作为 `mapWorkloadError` 回退层；避免破坏既有 Harness 错误映射 | 技术提案 §3.2 / §5.6；代码事实 F8 |
| `apps/admin-web/src/lib/cloud-container-polling.ts` | **零改动（回归）** | 轮询周期与暂停策略不变；错误映射在调用页面包装 | 技术提案 §4.2 / §5.5 |

#### 3.3.3 admin-web 工作负载表单

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/components/cloud-workloads/WorkloadFormDialog.tsx` | 修改 | ① **`CONTAINER` 裁剪**：仅在 `!isContainer` 时渲染初始化脚本、清理脚本、参数、依赖工作负载区块及「两个脚本至少填写一个」提示；`CONTAINER` 保留类型、名称、容器镜像配置（镜像标识、容器镜像地址、显示名称）、可见性。② **历史无效配置说明**：当 `isContainer` 且存在非空脚本 / 非空 `paramSchema` / 非空 `dependsOnWorkloadIds`（来自历史回填或新建切换残留）时展示非阻断说明「容器镜像工作负载不支持脚本、参数与依赖，保存时将清空。」；点击保存仍可成功，提交由 `toWorkloadInput` 归一为空。③ **跳过隐藏校验**：`CONTAINER` 跳过脚本必填/16 KiB 上限校验、`validateParamSchema` 与 `detectDependencyCycle`，避免历史隐藏脏数据锁死保存；标准/Harness 既有校验保持不变。④ **容器字段本地预校验**：经 `workload-container.ts` 校验镜像标识（创建必填且格式合法；编辑只读不校验）、容器镜像地址（必填、≤512、无空白/控制字符）、显示名称（≤64）；行内错误提示与 `aria-invalid`，任一失败禁用保存；名称 1~64 校验共用。⑤ **依赖分组与单选**：候选排除自身；`CONTAINER` 候选进入「基础镜像」组（展示 `displayName \|\| name`、镜像标识，可附镜像地址），采用单选（含「不指定」）；其余候选项进入「其他依赖」组保持多选；依赖总数上限 5（含基础镜像）。基础镜像选中/替换逻辑：任意时刻只保留 1 个 `CONTAINER` 依赖；历史 `dependsOnWorkloadIds` 含多个容器 ID 时，选择某镜像或「不指定」一次性移除全部已有容器 ID 再按选择追加/清空；已有容器依赖时在上限 5 下仍允许替换（先移除旧容器 ID 再追加，总数不增），仅当无容器依赖且总数已满时禁用新增基础镜像与其他未选项；已选项可取消。⑥ **摘要分离**：基础镜像在基础镜像组内展示当前选择；「已选依赖（按初始化顺序）」仅汇总非容器依赖，避免与「容器镜像不参与初始化顺序」冲突；提示文案标明上限含基础镜像。⑦ **候选图冲突预检**：`definitions` 透传 `workloadKind`、`containerKey` 与依赖；用 `findAffectedMultiContainerConflicts(initialData?.id ?? null, dependsOnWorkloadIds, definitions)` 检测当前节点与反向可达上游；冲突时渲染 `role="alert"` 提示「工作负载不能同时依赖多个容器镜像：…」并禁用保存；无关历史脏节点不影响当前编辑；循环检测/自依赖/上限行为保持。⑧ 保存失败错误改走 `mapWorkloadError` | 技术提案 §5.1 / §5.2 / §5.6；评审建议 #1/#2；PRD 功能点 2/3/4；代码事实 F4 |
| `apps/admin-web/src/components/cloud-workloads/WorkloadTable.tsx` | **零改动（回归）** | 已展示 `CONTAINER` 类型与 `containerKey/containerImage`，本次不改列结构 | 技术提案 §7；代码事实 F9 |

#### 3.3.4 admin-web 启动容器对话框与容器列表

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/admin-web/src/components/cloud-containers/StartContainerDialog.tsx` | 修改 | ① **Props 扩展**：`onStart(purpose, workloads, containerKey?: string)`；仅在选定可用基础镜像时传第三参，无目录/未选时保持两参调用兼容旧测试与旧调用。② **基础镜像目录**：`useMemo` 从 `workloads` 提取 `extractBaseImageCatalog`；目录为空时不展示选择器、不做兼容过滤、展示全部可执行工作负载、提交省略 `containerKey`。③ **默认与异步初始化**：可用目录非空时默认 `ubuntu-container`，否则首个可用项；打开对话框重置本地状态后，使用 effect 在数据就绪（含打开时 `workloadsLoading`、后续 `workloads` 到达）时自动写入默认 key，**不触发取消提示、不清理任何已选**；数据未就绪（loading）时不误清理；刷新目录若当前选择不存在则回退默认且不误提示（仅在目录非空时）。④ **选择器 UI**：展示「基础镜像」选择器，选项含展示名（`displayName \|\| name`）、镜像标识与镜像地址；选中项信息可截断但完整可查（title）；`aria-label="基础镜像"`；长地址不撑破弹窗。⑤ **兼容过滤**：仅 `STANDARD`/`HARNESS` 进入「运行环境（standard）」「Harness（harness）」分组；目录非空时经 `filterExecutableWorkloads(workloads, effectiveContainerKey)` 过滤：绑定同镜像及无镜像通用负载可见，绑定其他镜像隐藏，多容器非法配置不展示；`CONTAINER` 行永不进入勾选列表。⑥ **切换清理**：用户切换基础镜像时计算不兼容已选项，从 `selectedIds`、`paramsByWorkload`、`requiredByWorkload` 中移除，保留兼容已选项的参数与顺序，并展示非阻塞提示「已取消与所选基础镜像不兼容的工作负载：…」；首次初始化/数据就绪不提示；未移除不显示空提示。⑦ **空态**：`workloads` 非空（含只有容器镜像行）但过滤后两个分组均为空时，展示「当前基础镜像暂无兼容的工作负载」空态而非空白滚动区；`workloadsLoading`/`workloadsError`/`workloads.length===0` 保留既有展示。⑧ **提交与错误**：确认启动提交所选可执行工作负载（仅 `STANDARD`/`HARNESS`）与参数/必须项，并在 `effectiveContainerKey` 非空时作为第三参传给 `onStart`；`onStart` 失败错误经 `mapWorkloadError` 映射展示。⑨ **预览/配额回归**：保留 `previewWorkloadPlan` 使用含 `workloadKind` 的定义快照、容器节点不进入 `items`/`implicitIds` 与 10 条配额；隐式依赖提示排除容器镜像依赖；`required` 仅对含初始化脚本的可执行负载生效 | 技术提案 §5.3 / §5.4 / §5.6；评审建议 #3；PRD 功能点 5；代码事实 F6 |
| `apps/admin-web/src/components/cloud-containers/ContainerBaseImageCell.tsx` | **新增** | 容器列表基础镜像单元格：`effectiveKey = containerKey?.trim() \|\| 'ubuntu-container'`；优先按已加载基础镜像目录匹配并展示 `displayName`（徽标），同时保留标识信息（`effectiveKey` 等宽次要文本，与展示名不同或为空目录时展示）；`image` 非空展示等宽地址并 `title` 完整地址、`min-w-0 truncate`（或可断行）防御溢出，缺失显示 `-`；组件不依赖业务全局状态，便于单测/浏览器测试 | 技术提案 §5.5；PRD 功能点 6；代码事实 F7 |
| `apps/admin-web/src/pages/CloudContainersPage.tsx` | 修改 | ① `handleStart(purpose, workloadsSelection, containerKey?)`：构造 mutation variables 时仅在 `containerKey` 非空时携带 `containerKey`（无目录/未选省略）；透传给 `StartContainerDialog` 的 `workloads` 仍来自既有 `ADMIN_CLOUD_WORKLOADS` 查询（已含容器字段），不新增查询/轮询。② 表格新增「基础镜像」列（使用 `table-styles` 常量与 `TABLE_HEAD_CELL_CLASS`），行内渲染 `ContainerBaseImageCell`，传入 `containerKey`/`image` 与基础镜像目录（`workloads` 查询结果提取）；离线降级数据同口径展示。③ 刷新失败 toast 与初始 `QueryError` 文案经 `mapWorkloadError(getRefreshErrorMessage(error))`/`mapWorkloadError(error.message)` 映射；销毁失败提示亦可统一映射，保持未知错误透出。④ 保持 `loading && !data` 加载分支与 10s 轮询/隐藏暂停，不因新增列或选择器卸载页面/对话框 | 技术提案 §5.3 / §5.5 / §5.6；PRD 功能点 5/6；代码事实 F7 |
| `apps/admin-web/src/pages/CloudWorkloadsPage.tsx` | 修改 | 列表刷新失败 toast 与删除失败 toast 由 `mapHarnessConfigError` 改为 `mapWorkloadError`（内部回退保持 Harness 既有映射）；保存失败仍由 `WorkloadFormDialog` 内映射；页面结构/查询不变 | 技术提案 §3.2 / §5.6；PRD 功能点 4；代码事实 F8 |

#### 3.3.5 admin-web 测试文件（与 §5 矩阵对应）

| 文件 | 改动 | 内容 |
|---|---|---|
| `apps/admin-web/src/lib/__tests__/workload-container.test.ts` | **新增** | 容器字段校验边界（key/镜像地址 512、空白、制表/换行/NUL、displayName 64）；基础镜像目录提取（过滤空 key/image、displayName 回退、默认 Ubuntu/首个/空目录）；兼容判定四类（同镜像/通用/其他镜像/多容器非法）与传递依赖；候选图冲突检测（直接、传递、多容器同镜像多路径允许、反向可达上游、多跳上游、无关脏节点不阻断、环不崩）；`filterExecutableWorkloads` 排除 `CONTAINER` |
| `apps/admin-web/src/lib/__tests__/workload-errors.test.ts` | **新增** | 12 条服务端错误逐条中文断言；两条动态前缀保留 `<key>`/`<name>`；未知错误原样透出；Harness 错误经 `mapWorkloadError` 回退等同 `mapHarnessConfigError` |
| `apps/admin-web/src/lib/__tests__/workload-harness.test.ts` | 修改 | 既有 `T-WL-FORM-INPUT8` 增补 `paramSchema: []`；补充容器创建/更新序列化：脚本 `null`、参数空数组、依赖空数组、更新不提交 `containerKey`；非容器既有断言保持 |
| `apps/admin-web/src/components/cloud-workloads/__tests__/WorkloadFormDialog.test.tsx` | 修改 | 更新既有 `T-WCVQ-FORM1/2` 为「隐藏区块 + 历史无效配置说明 + 仍可保存/归一清空」，保留验收覆盖；新增容器本地校验（镜像地址超长/控制字符、显示名称超长、编辑只读 key）；新增基础镜像分组单选、不指定、替换不误锁上限、历史多容器 ID 替换/清空、已选依赖摘要不含容器；新增多容器冲突（直接/传递/上游）`role="alert"`+禁用保存、同镜像多路径允许、无关脏节点不阻断；新增隐藏 16 KiB 脚本/非法 paramSchema/隐藏依赖环不阻塞容器保存；保存错误经 `mapWorkloadError` |
| `apps/admin-web/src/components/cloud-workloads/__tests__/WorkloadFormDialog.browser.test.tsx` | 修改 | 新增 `CONTAINER` 表单在 `MOBILE_NARROW` 下无脚本/参数/依赖区块、超长镜像地址/错误提示折行且无横向溢出；基础镜像分组长名称/地址无横向溢出 |
| `apps/admin-web/src/components/__tests__/StartContainerDialog.test.tsx` | 修改 | 无容器目录既有测试保持两参 `onStart('IDLE', [...])`；新增默认 Ubuntu/ Ubuntu 缺失取首项/无镜像地址项不入目录；兼容过滤（绑定同镜像、通用、绑定其他镜像、多容器非法不展示）；切换镜像清理不兼容已选/参数/必须项并提示且保留兼容参数；首次初始化/异步到达不提示；无目录回退不展示选择器且省略 `containerKey`；兼容分组为空空态；有目录时提交第三参 `containerKey`；错误映射；保留既有 10 条配额/预览/必须项/依赖环/缺失回归 |
| `apps/admin-web/src/components/__tests__/StartContainerDialog.browser.test.tsx` | **新增** | 真实 Chromium 下基础镜像选择器/长镜像地址/长工作负载名在 `MOBILE_NARROW` 与弹窗有效视口帧内不横向溢出、长文本截断/折行、确认按钮可达；切换镜像后空态/提示可见 |
| `apps/admin-web/src/pages/__tests__/CloudContainersPage.test.tsx` | 修改 | 夹具补 `containerKey`/`image`；新增表格基础镜像徽标+镜像地址展示、历史 `null` 回退 `ubuntu-container`、缺失地址 `-`；有目录时 `adminStartCloudContainer` variables 携带所选 `containerKey`、无目录时不携带；刷新错误经中文映射；既有轮询/销毁/日志断言保持 |
| `apps/admin-web/src/pages/__tests__/CloudContainersPage.browser.test.tsx` | 修改 | 夹具补容器镜像字段；新增带超长镜像地址/多容器行的桌面与 `MOBILE_NARROW` 无横向溢出断言；轮询刷新期间保留打开对话框所选基础镜像/输入/焦点（配合基础镜像目录夹具） |
| `apps/admin-web/src/pages/__tests__/CloudWorkloadsPage.test.tsx` | 修改 | 新增容器镜像列表刷新/删除失败经 `mapWorkloadError` 中文提示；容器镜像表单新建/编辑保存流程（隐藏区块/历史说明/归一提交）与基础镜像依赖提交的页面级回归 |
| `apps/admin-web/src/components/__tests__/admin-overlay-viewport.browser.test.tsx`、`WorkloadTable.browser.test.tsx` | 修改（回归） | 夹具与断言适配新增基础镜像选择器/字段；确认既有弹窗有效视口帧与表格无溢出守卫仍通过 |
| `apps/admin-web/src/__tests__/ui-ux-standards.test.ts` | **零改动（回归）** | 新组件/class 须满足 `≥12px`、语义色 Token、table-styles 常量守卫 |

#### 3.3.6 agent-web

| 子项目 | 结论 | 说明与验证 |
|---|---|---|
| `apps/agent-web` | **零改动** | 前台基础镜像选择/兼容过滤/云容器创建/镜像快照/GitHub 设置均不在本次范围；无契约结构变更与生成物变化。执行 `pnpm --dir apps/agent-web run graphql:check && pnpm --dir apps/agent-web test:unit && pnpm --dir apps/agent-web test:browser && pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build` 回归 |

### 3.4 infra

| 项 | 结论 | 说明 |
|---|---|---|
| `deploy/**`、`aspire/**` | **零改动** | 无镜像/入口/K8s manifest/Job/PVC/Aspire 服务拓扑与参数变化；`admin-web` 沿用既有静态构建与部署流水线 |
| 数据库与迁移 | **零改动（无新迁移）** | 不新增/修改集合、字段、索引、迁移脚本；上线不执行迁移、不执行 `syncIndexes`、不清理历史数据 |
| 缓存/事件 | **零改动** | 无 Redis key/TTL、Socket.IO/SSE 事件、错误码枚举变更；Apollo 缓存仅随查询新增字段规范化 |
| 环境变量/密钥/端口/CI | **零改动** | 无新增/修改/删除；沿用既有 `VITE_ADMIN_API_URL` 开发代理与既有 CI 门禁 |
| 发布编排 | 见 §7 上线单 | 仅发布 `apps/admin-web` 静态资源；无需发布 `servers/**`/`packages/**`/`apps/agent-web` |

### 3.5 qa

| 文件/产物 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `docs/engineering/plan/20270102-fix-admin-web-container-image-adaptation-api-spec.md` | **新增** | 独立后端 API 契约回归 spec：范围、Aspire 串行环境、数据准备、用例清单与断言（映射既有 `tests/api` 用例 + 前端依赖字段/错误文案核对）、失败判定；明确本次不新增 `tests/api` 代码、不改后端行为 | 节点要求；技术提案 §9；代码事实 F12 |
| `tests/api/src/admin-api/workload-container-validation-quota.test.ts`、`tests/api/src/admin-api/cloud-container.test.ts`、`tests/api/src/admin-api/cloud-workload.test.ts` 等既有 `tests/api` | **零改动（回归执行）** | 不新增/修改测试代码；按 spec §2/§3 环境执行既有套件回归，覆盖 `API-WCVQ-ADM1~ADM8`、`API-WCVQ-CC1~CC5`、`cloud-container.test.ts`、`cloud-workload.test.ts` 及既有工作负载/容器/内部 API 套件 | 技术提案 §9；`tests/api/AGENTS.md`；代码事实 F12 |
| `apps/admin-web` 测试 | 修改/新增 | 见 §3.3.5 与 §5 测试矩阵；新增/更新单测与浏览器测试；既有 T-WCVQ-FORM1/2、T-WCVQ-DLG1 断言同步新交互且不弱化其他断言 | `frontend-testing-architecture.md`；技术提案 §9 |
| L4 E2E | **零改动** | 本次为纯前端适配，不新增 `tests/e2e`；发布后人工冒烟见 §7.3 | 技术提案 §9；`frontend-testing-architecture.md` §6 准入红线 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 落点（红-绿-重构）

按 `common-rules.md` 与 `tdd` skill 执行：每层先写行为断言（RED），再写最小实现（GREEN），全绿后重构；不先写实现再补断言。

| 阶段 | RED 用例（优先顺序） | GREEN 实现 | 重构机会 |
|---|---|---|---|
| P0 契约基线 | 运行 `graphql:check` 确认当前失败；补 operations 后 `/graphql` 文档静态校验通过；手写类型编译失败（`CloudContainerData` 缺字段） | 修改 `queries.ts`/`mutations.ts`/`types.ts`，运行 `graphql:codegen` 生成物并提交 | 复用 `CLOUD_CONTAINER_FIELDS`/`CLOUD_WORKLOAD_FIELDS` 片段，避免重复字段列表漂移 |
| P1 共享纯函数 | `workload-container.test.ts`：校验规则边界、目录提取、默认 key、兼容四类、传递依赖、冲突受影响集合/无关脏节点、环保护；`workload-errors.test.ts`：12 条静态映射、动态后缀、未知透出；`workload-harness.test.ts`：容器 `paramSchema=[]` | 新增 `workload-container.ts`、`workload-errors.ts`，修改 `workload-harness.ts` `toWorkloadInput` | 统一 DFS/反向可达辅助函数；校验正则/常量集中导出；错误映射表数据结构单一 |
| P2 工作负载表单 | `WorkloadFormDialog.test.tsx`：`CONTAINER` 隐藏区块/历史说明/保存归一；隐藏脏数据不阻塞；本地预校验；基础镜像单选/替换/上限/脏多容器；冲突 alert+禁用保存；既有依赖环/多选/参数/脚本/Harness 回归 | 修改 `WorkloadFormDialog.tsx`（裁剪、说明、校验、分组单选、冲突预检、摘要分离、错误映射） | 把基础镜像选择/依赖列表渲染抽为局部纯辅助/子组件，保持主组件状态流清晰；复用 `workload-container.ts` 校验与图函数 |
| P3 启动对话框 | `StartContainerDialog.test.tsx`：目录/默认/首项、异步初始化不提示、兼容过滤四类、切换清理与参数保留、无目录回退、空态、提交 `containerKey`、错误映射、10 条配额回归 | 修改 `StartContainerDialog.tsx`（目录/有效 key/选择器/过滤/清理/空态/提交/错误映射） | 将默认 key 解析、过滤、清理计算复用纯函数/局部 helper；区分「首次初始化」与「用户切换」路径 |
| P3 页面与列表 | `CloudContainersPage.test.tsx`：列表基础镜像徽标/地址/历史回退/缺地址占位；mutation variables 条件携带 `containerKey`；刷新错误映射；`CloudWorkloadsPage.test.tsx`：删除/刷新错误映射 | 新增 `ContainerBaseImageCell.tsx`，修改 `CloudContainersPage.tsx`、`CloudWorkloadsPage.tsx` | 表格单元格独立组件；基础镜像目录提取复用 `extractBaseImageCatalog` |
| P4 真实浏览器 | `WorkloadFormDialog.browser.test.tsx`、`StartContainerDialog.browser.test.tsx`、`CloudContainersPage.browser.test.tsx`：窄视口/超长文本/弹窗有效视口/轮询保输入；更新既有 `admin-overlay-viewport`/`WorkloadTable` 夹具回归 | 组件溢出防御 class（`min-w-0`/`truncate`/`break-all`/`title`）与布局调整 | 复用 `expectNoHorizontalOverflow`/`expectElementWithinAppViewport`，不引入脆弱全页截图 |
| P5 收口 | 更新既有受交互变化影响的断言（T-WCVQ-FORM1/2 等）；全量门禁与 `tests/api` 回归核验 | 文档/上线单/API spec 与实现一致 | 无功能重构；仅清理重复测试夹具/helper |

### 4.2 DDD 落点与领域模型同步

- **限界上下文**：`40-云资源与Harness`（`CloudWorkload`、`CloudContainer`、`CloudWorkloadLog`）。本次只修复管理后台前端对既有聚合规则与契约字段的消费，不新增/修改领域概念、聚合字段、状态机、领域事件或权限。
- **读写边界与服务端权威**：`admin-api` 仍是 `cloudworkloads` 唯一写方与容器镜像字段/依赖图/脚本校验的最终裁决方；`cloud-controller` 落库/返回 `CloudContainer.containerKey/image`；前端隐藏区块、限制单选、过滤工作负载与本地预校验只是交互引导，不构成安全边界。
- **深模块/纯函数**：`workload-container.ts` 与 `workload-errors.ts` 为无 React/无 Apollo 依赖的共享模块，小接口承载镜像目录、立体兼容与候选图冲突判定，便于 L2 单测覆盖全分支并与后端语义对齐。
- **历史数据口径**：不迁移、不清洗；历史 `CONTAINER` 脏脚本/参数/依赖在表单中提示并在保存时归一清空（服务端仍拒绝绕过界面的非空脚本）；历史容器 `containerKey=null`/`image=null` 在列表按 Ubuntu 语义与 `-` 占位展示。
- **领域模型同步**：无影响，不修改 `docs/knowledges/domain/**`。实现期按「代码 > 契约 > 领域模型文档」核对：若前端消费到的实际字段/错误文案与领域模型既有表述不一致（理论上不应发生），以代码为准回写对应文档并在 PR 描述列出；本计划不触及领域模型索引/上下文地图/上下文概览/聚合实体任何文件。

## 5. 测试矩阵

| 需求/规则 | 单元测试（Vitest unit / jsdom） | 浏览器测试（Vitest browser） | 后端 API 回归（API spec） | 验收口径 |
|---|---|---|---|---|
| G1 GraphQL 字段/类型/生成物 | `graphql:check` + `tsc -b`（L1）；`CloudContainersPage.test.tsx` mutation variables 携带/省略 `containerKey` | — | `API-WCVQ-ADM3/ADM4` 字段回显核对 | 新建/更新工作负载返回 `containerKey/containerImage`；列表查询含 `containerKey/image`；启动 mutation 支持 `containerKey`；生成物无漂移 |
| G2 容器镜像表单裁剪/归一/历史说明 | `WorkloadFormDialog.test.tsx`、`workload-harness.test.ts`、`CloudWorkloadsPage.test.tsx` | `WorkloadFormDialog.browser.test.tsx`（隐藏区块、窄视口无溢出、长错误折行） | `API-WCVQ-ADM3`（服务端拒绝非空脚本作为最终边界） | 选择容器镜像无脚本/参数/依赖区块与「至少一个脚本」提示；保存提交脚本 `null`、参数 `[]`、依赖 `[]`；历史无效配置有说明且保存后清空；隐藏脏数据不锁死保存 |
| G3 基础镜像依赖分组/单选/冲突预检 | `workload-container.test.ts`、`WorkloadFormDialog.test.tsx`、`CloudWorkloadsPage.test.tsx` | `WorkloadFormDialog.browser.test.tsx`（分组长文本无溢出） | `API-WCVQ-ADM1/ADM2`（反向冲突与合法依赖回归） | 容器项独立「基础镜像」单选含不指定；其他依赖多选；上限 5 含基础镜像且替换不误锁；历史多容器 ID 可替换/清空；受影响集合冲突提示「工作负载不能同时依赖多个容器镜像」并禁用保存；无关脏节点不阻断；既有环/自依赖/上限不变 |
| G4 错误中文化 | `workload-errors.test.ts`、`WorkloadFormDialog.test.tsx`、`StartContainerDialog.test.tsx`、`CloudContainersPage.test.tsx`、`CloudWorkloadsPage.test.tsx` | `StartContainerDialog.browser.test.tsx`/`WorkloadFormDialog.browser.test.tsx` 错误文本折行 | `API-WCVQ-ADM3/ADM4/ADM5/ADM6` 原始错误文案逐字核对 | 12 条错误均有中文提示；动态后缀保留镜像标识/工作负载名；未知错误原样透出；保存/启动/列表刷新/删除路径统一复用 |
| G5 启动容器基础镜像选择与兼容过滤 | `workload-container.test.ts`、`StartContainerDialog.test.tsx`、`CloudContainersPage.test.tsx` | `StartContainerDialog.browser.test.tsx`（选择器/长地址/空态/弹窗视口）；`admin-overlay-viewport.browser.test.tsx` 回归 | `API-WCVQ-ADM4/ADM5/ADM6`（默认/显式 key、兼容/不兼容错误、提交语义） | 选择器展示名+镜像地址；默认 Ubuntu 缺失取首项；仅兼容可执行负载可见；切换清理不兼容已选+参数+必须项并提示，保留兼容参数；异步就绪自动初始化不提示；无目录回退省略 `containerKey`；过滤后无兼容项显示空态 |
| G6 预览/配额/隐式依赖 | `workload-plan.test.ts`（回归）、`StartContainerDialog.test.tsx` | `StartContainerDialog.browser.test.tsx`/`CloudContainersPage.browser.test.tsx` | `API-WCVQ-ADM7/ADM6`（10+容器/11 可执行） | 容器节点不入选择/隐式提示/预览、不占 10 条；10 可执行+容器依赖可提交，11 可执行仍拦截；环/缺失依赖仍阻断 |
| G7 容器列表基础镜像展示 | `CloudContainersPage.test.tsx` | `CloudContainersPage.browser.test.tsx`（桌面/窄视口长镜像地址无溢出） | `API-WCVQ-ADM4`（响应 `containerKey/image` 对应列表字段协议；列表读取由既有测试/只读核对） | 徽标标识（目录展示名优先并保留标识）+ 镜像地址；历史 `null` 按 `ubuntu-container`、地址缺失 `-`；离线降级同口径；窄视口无横向溢出 |
| 回归：工作负载类型/Harness/参数/依赖/必须项/轮询 | 既有 `WorkloadFormDialog.test.tsx`、`workload-harness.test.ts`、`StartContainerDialog.test.tsx`、`CloudContainersPage.test.tsx`、`CloudWorkloadsPage.test.tsx` | 既有浏览器测试（含 `admin-overlay-viewport`、`WorkloadTable.browser`） | 既有 `tests/api` 全量（`cloud-workload.test.ts`、`cloud-container.test.ts`、`internal-api.test.ts`、`workload-container-validation-quota.test.ts`） | 既有功能零回归；轮询刷新不卸载页面/对话框且保留输入焦点；UI/UX 守卫全通过 |
| 零改动边界/领域模型 | diff 核对；`graphql:check` | — | 不改后端故 API 行为应零变化 | `servers/**`/`contracts/**`/`apps/agent-web`/`deploy`/`aspire`/`packages/**`/`docs/knowledges/domain/**` 生产与文档零 diff；领域模型核对无影响 |

## 6. 数据模型与迁移执行顺序

### 6.1 数据模型

**无集合、字段、索引与迁移变更**（与提案 §4.1 一致）：

| 存储/层 | 字段/状态 | 本次消费语义 | 结构变更 |
|---|---|---|---|
| MongoDB `cloudworkloads` | `workloadKind='container'`、`containerKey`、`containerImage`、`dependsOnWorkloadIds`、`displayName` | 前端读取作为基础镜像目录、依赖闭包与表单回填；提交归一空脚本/空参数/空依赖 | 无 |
| MongoDB `cloudcontainers` | `containerKey`、`image` | 容器列表查询与展示；历史 `containerKey=null` 按 Ubuntu 语义展示、`image=null` 显示 `-` | 无 |
| Redis 缓存 | 无 | 不新增/修改 key、TTL、失效策略 | 无 |
| Apollo 客户端缓存 | 查询/片段新增 `containerKey`/`containerImage`/`image` | 规范化缓存新增标量字段；查询键、轮询频率（容器 10s、隐藏暂停）、`refetchQueries` 不变；加载分支保持 `loading && !data` | 无服务端变更 |
| 客户端本地状态 | 表单与启动对话框本地 state | `CONTAINER` 隐藏字段不持久化、保存归一为空；启动对话框所选基础镜像/已选工作负载/参数/必须项仅对话框生命周期内保存，不加 localStorage/全局 Store | 无 |
| GraphQL 契约/生成物 | 既有字段与 `containerKey` 入参 | 重新生成前端 schema/operations 类型 | 无 Schema 结构变更 |

**历史数据口径**：不迁移、不清洗、不自动改写。历史容器镜像工作负载无效配置在编辑表单给出说明并在保存时由前端归一清空；历史容器列表 `containerKey=null`/`image=null` 按展示回退规则处理。

### 6.2 迁移执行顺序

| 顺序 | 动作 | 说明 |
|---|---|---|
| 0 | 无迁移/无回填 | 本次不新增迁移编号、不修改既有迁移、不执行 `syncIndexes`、不清理历史集合数据 |
| 1 | 发布前只读预检 | 只读确认 `cloudworkloads` 中 `ubuntu-container`/`nixos-container` 的 `workloadKind='container'` 且 `containerImage` 非空（前端基础镜像目录与默认选择依赖）；确认无需改动 `cloudcontainers` 数据；无写操作 |
| 2 | 应用发布 | 仅构建并发布 `apps/admin-web` 静态资源（见 §7.2）；后端/cloud-controller/数据库无部署或数据步骤 |
| 3 | 回滚数据面 | 无 schema/数据迁移可回滚；仅回退前端静态资源；既有业务数据保持原样 |

## 7. 上线单

### 7.1 发布前门禁

1. **范围与 diff 核对**：分支仅包含 `apps/admin-web` 前端实现与测试、`docs/engineering/plan/20270102-fix-admin-web-container-image-adaptation.md`、`docs/engineering/plan/20270102-fix-admin-web-container-image-adaptation-api-spec.md`；核对 `contracts/**`、`servers/**`、`packages/**`、`apps/agent-web`、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**`、`tests/api/**` 零 diff；核对未新增数据库迁移/集合/索引/缓存键/环境变量/GraphQL schema 字段/错误码枚举。
2. **静态与类型门禁（L1）**：
   - `pnpm --dir apps/admin-web run graphql:check`（必须从当前失败转为通过，生成物无漂移）
   - `pnpm --dir apps/admin-web run build`（`tsc -b && vite build` 零错误）
3. **前端测试门禁（L2）**：
   - `pnpm --dir apps/admin-web test:unit`
   - `pnpm --dir apps/admin-web test:browser`
   - `pnpm --dir apps/admin-web run lint`
   - 确认 `src/__tests__/ui-ux-standards.test.ts`、`viewport-standards.test.ts` 及既有表单/对话框/表格浏览器测试全部通过。
4. **后端零改动回归（按需/全量）**：
   - `pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build`
   - `pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build`
   - `pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build`
   - `pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build`
   - `pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build`
5. **既有 API 集成回归（L3，按独立 spec 执行）**：
   - `aspire start && aspire wait admin-api agent-api cloud-controller && aspire wait controller-api`（仅 Aspire 编排，禁止直接 Docker 命令）
   - 按 `tests/api/AGENTS.md` 注入 `API_URL`、`ADMIN_API_URL`、`CONTROLLER_API_URL`、`CLOUD_CONTROLLER_URL`、`CLOUD_CONTROLLER_INTERNAL_TOKEN`、`INTERNAL_API_TOKEN`、`MONGODB_URI`（带 `tlsAllowInvalidCertificates=true`）、`ADMIN_INITIAL_PASSWORD` 后串行执行 `pnpm --dir tests/api test`（禁止与 `tests/e2e` 并行）；重点回归 `tests/api/src/admin-api/workload-container-validation-quota.test.ts`、`cloud-container.test.ts`、`cloud-workload.test.ts` 及 `tests/api/src/cloud-controller/workload-container-validation-quota.test.ts`（详见 API spec §4）。
6. **文档核对**：PRD/技术提案/本实现方案/API spec 一致；领域模型无影响结论成立；无新增 env/迁移说明已确认。

### 7.2 发布步骤（关键顺序）

1. **构建 `admin-web` 静态资源**：在目标提交运行 `pnpm --dir apps/admin-web run graphql:codegen`（如生成物已与提交一致可跳过）→ `graphql:check` → `build`，产出既有静态资源包。
2. **发布 `admin-web`**：滚动替换管理后台静态资源（沿用既有发布通道/缓存刷新策略）；本步骤不涉及后端、数据库、Redis、K8s/Aspire 配置，无顺序依赖其他服务。由于服务端字段与校验已在当前 main 就绪（Issue #973），发布仅切换前端资源。
3. **无需发布项**：`admin-api`、`agent-api`、`controller-api`、`cloud-controller`、`packages/agent-controller`、`apps/agent-web`、`deploy/**`、`aspire/**` 无需发布；无迁移、无缓存清理、无索引重建、无环境变量变更。
4. **滚动/缓存兼容**：旧前端静态资源与新前端静态资源均依赖既有后端契约，可平滑切换；若浏览器缓存旧 JS，`graphql:check` 门禁保证新资源字段与契约一致；发布后若发现旧缓存导致 UI 旧交互，按既有静态资源缓存策略刷新即可，不影响服务端数据。

### 7.3 发布后冒烟

- **工作负载表单（容器镜像）**：新建选择「容器镜像」→ 不出现初始化脚本、清理脚本、参数、依赖工作负载与「两个脚本至少填写一个」；填写名称/镜像标识/容器镜像地址保存成功，保存返回含 `containerKey/containerImage`；编辑历史带无效脚本/参数/依赖的容器镜像 → 出现「保存时将清空」说明，保存成功并清空对应字段；镜像地址/显示名称非法时行内提示并禁用保存。
- **工作负载表单（标准/Harness）**：依赖区显示独立「基础镜像」单选（不指定 / Ubuntu / NixOS / 自定义）、其他依赖多选；已选 1 个基础镜像 + 4 个其他依赖时切换基础镜像仍可保存；构造传递依赖导致当前节点或上游同时关联两个基础镜像 → 显示「工作负载不能同时依赖多个容器镜像」并禁用保存；既有依赖环/上限 5/自依赖提示正常。
- **错误提示**：保存容器镜像触发 `container key already exists`/`invalid container image` 等错误显示中文；启动容器触发不可用/不兼容错误显示含镜像标识/工作负载名的中文提示；未知错误原样展示。
- **启动容器**：打开对话框展示「基础镜像」选择器（展示名 + 镜像地址），默认选中 Ubuntu（缺失时首个可用）；切换镜像后不兼容工作负载隐藏/已选项取消并提示，兼容已选及其参数保留；选择 10 条依赖基础镜像的真实工作负载可确认启动，预览无容器镜像节点与「将自动初始化」容器提示，11 条可执行仍提示超限；无可用基础镜像目录时不展示选择器并可正常启动（提交省略 `containerKey`）。
- **容器列表**：展示基础镜像徽标与镜像地址；新启动容器显示所选镜像标识/地址；历史 `containerKey` 为空按 `ubuntu-container` 显示、镜像地址为空显示 `-`；窄视口与长镜像地址无横向溢出；控制面离线降级时基础镜像列仍展示；轮询刷新不关闭启动对话框、不丢已选与输入。
- **回归**：工作负载类型选择、Harness 配置/PTY_CLI、参数表单、必须项、依赖环/自依赖/上限、容器启动/强制销毁/日志/轮询、登录/权限拒绝均保持正常。

### 7.4 回滚方案

- **应用回滚**：仅回退 `apps/admin-web` 静态资源到上一版本构建产物即可；后端/数据库无对应版本可回退。
- **回滚兼容性**：旧版 `admin-web` 与现有后端契约兼容（其 GraphQL 操作虽缺少新增选择字段，但旧查询仍可正常工作；旧表单不会隐藏容器脚本区块，服务端仍拒绝非空脚本；旧启动对话框不传 `containerKey`，服务端按默认 Ubuntu 解析）。回滚后仅前端交互/展示回归旧行为，不产生数据损坏。
- **数据面**：无数据库迁移/schema/索引/缓存/环境变量回滚；本次不新增写入逻辑，管理员在新版 UI 产生的合法工作负载/容器数据对旧版后端完全兼容；无自动回填或清洗动作。
- **回滚触发条件**：发布后冒烟发现阻断性 UI 缺陷或前端运行错误（如页面白屏、无法保存/启动）时立即回退静态资源，并保留前端构建产物与错误信息用于排查；无需回退后端。

### 7.5 监控告警

- **无新增指标/日志/审计集合/告警规则**：沿用既有 `contracts/observability.md` 与前端 `src/lib/logger.ts` 唯一日志出口（生产默认静默，禁止 `console.*`，不打印脚本/凭据/完整请求体）；本次不新增埋点。
- **发布后观察**：
  - 管理后台静态资源加载与前端运行时错误（沿用既有前端监控/浏览器控制台检查；无新增上报字段）。
  - `admin-api` GraphQL 既有请求错误率与 5xx：关注 `container key ...`、`invalid container image`、`container workload cannot have scripts`、`workload cannot depend on multiple containers`、`container image is not available:`、`workload is incompatible with selected container:`、`expanded workloads exceed 10` 等既有校验错误是否出现异常突增（可能来自管理员误操作或旧前端缓存）；若出现非预期 `INTERNAL_SERVER_ERROR`/500 排查前端请求载荷或静默回归。
  - 现有默认基础镜像 fallback warn（`admin-default-container-image-fallback`）仅作既有观察，本次不改后端逻辑。
- 观察至少一个完整管理员“新建/编辑容器镜像工作负载 → 启动容器 → 查看列表”链路及一次滚动发布窗口；无新增告警阈值。

### 7.6 环境变量清单

| 变量 | 变更 | 说明 |
|---|---|---|
| `VITE_ADMIN_API_URL` | **不变（既有）** | 管理后台 Vite 开发代理目标（默认 `http://localhost:10003`）；本次无构建期新变量 |
| `ADMIN_API_URL` / `ADMIN_INITIAL_PASSWORD` | **不变（既有）** | `admin-api` 与 `tests/api` 既有测试配置（回归 spec 使用） |
| `MONGODB_URI` / `REDIS_URL` | **不变（既有）** | 既有测试/服务配置；无迁移/缓存键变化 |
| `API_URL` / `CONTROLLER_API_URL` / `CLOUD_CONTROLLER_URL` / `CLOUD_CONTROLLER_INTERNAL_TOKEN` / `INTERNAL_API_TOKEN` | **不变（既有）** | 既有 `tests/api` 回归配置 |
| `WORKER_IMAGE` | **不变（既有）** | `cloud-controller` 缺省镜像回落；本次前端无新增使用 |
| `ADMIN_TEST_PASSWORD` / `HARNESS_ENABLED` 等 | **不变（既有）** | 既有测试/运行配置 |
| 新增/修改/删除环境变量 | **无** | 无新 env/Secret/端口/镜像/CI 配置 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实核对（以本计划期仓库为准）

| 编号 | 代码事实 | 位置/证据 | 对计划的影响 |
|---|---|---|---|
| F1 | `CLOUD_CONTAINER_FIELDS` 无 `containerKey/image`；`ADMIN_START_CLOUD_CONTAINER` 无 `$containerKey` 且未传参；`CLOUD_WORKLOAD_FIELDS` 无 `containerKey/containerImage` | `apps/admin-web/src/graphql/mutations.ts:211-291` | 补齐片段与 mutation 变量/入参，返回字段与列表一致（G1） |
| F2 | `ADMIN_CLOUD_CONTAINERS` 查询无 `containerKey/image`；`ADMIN_CLOUD_WORKLOADS` 已含 `containerKey/containerImage` | `apps/admin-web/src/graphql/queries.ts:136-188` | 仅补容器列表查询字段；工作负载列表查询作为基础镜像目录数据源保持不变 |
| F3 | `CloudContainerData` 无 `containerKey/image`；`AdminStartCloudContainer` 手写变量类型缺失；`src/graphql/generated/schema.ts` 无 `CloudWorkloadKind.CONTAINER`/容器字段，`operations.ts` 无新增字段；当前 `pnpm --dir apps/admin-web run graphql:check` 因生成物陈旧失败 | `apps/admin-web/src/graphql/types.ts:367-397`；`generated/schema.ts:330-352`；`generated/operations.ts:438-454,641-644`；本计划期实测 `graphql:check` 退出失败 | Phase 0 补齐 operations/类型并重新生成，`graphql:check` 作为硬门禁（D6） |
| F4 | `WorkloadFormDialog` 对 `CONTAINER` 仍无条件渲染脚本/参数/依赖区块（第 582~677 行）；脚本非空被阻断且沿用「保持为空」提示；`paramErrors`/`cycle` 未跳过容器；`definitions` 未透传 `workloadKind`；依赖列表为扁平多选 Checkbox，无基础镜像分组、单选、冲突预检；错误用 `mapHarnessConfigError` | `WorkloadFormDialog.tsx:108-172, 582-694` | 重构为按类型裁剪、隐藏校验跳过、基础镜像单选与冲突预检、摘要分离、错误映射（G2/G3/G4） |
| F5 | `toWorkloadInput` 对 `CONTAINER` 已归一 `initScript/postScript=null`、`dependsOnWorkloadIds=[]`，但 `paramSchema` 仍提交 `base.paramSchema`；`toHarnessFormValues` 已回填 `containerKey/containerImage/displayName` | `apps/admin-web/src/lib/workload-harness.ts:238-270, 307-354`；`workload-harness.test.ts` 既有输入8 | 补齐 `paramSchema=[]` 归一，更新单测（G2/D2） |
| F6 | `StartContainerDialog` 无基础镜像选择器/兼容过滤/切换清理；`onStart(purpose, selections)` 两参且未传 `containerKey`；`workloadGroups` 只按 STANDARD/HARNESS 分组；`previewWorkloadPlan` 已传 `workloadKind` 并跳过 `CONTAINER` 输出/配额；隐式提示已排除容器镜像直接依赖；错误直接 `err.message` | `StartContainerDialog.tsx:45-56, 70-195, 225-283, 285-356`；`workload-plan.ts:16-19, 89-92` | 新增目录/选择器/兼容过滤/切换清理/空态/异步初始化/提交第三参/错误映射；保留既有预览/配额/必须项行为（G5/G6/D3） |
| F7 | `CloudContainersPage` 启动 mutation variables 仅 `{ purpose, workloads }`；表格列无基础镜像；刷新错误直接 `getRefreshErrorMessage`；`ADMIN_CLOUD_WORKLOADS` 结果已可用于目录但未用于容器行展示 | `CloudContainersPage.tsx:5-48, 97-105, 166-250, 252-260` | 条件提交 `containerKey`；新增基础镜像列（`ContainerBaseImageCell`）与错误映射；不新增查询/轮询（G5/G7/D7） |
| F8 | `CloudWorkloadsPage` 刷新/删除使用 `mapHarnessConfigError`；`harness-config.ts` 的 `ERROR_MESSAGE_MAP` 只含 Harness/压缩指令等文案，无容器镜像错误；`StartContainerDialog` 不映射错误 | `CloudWorkloadsPage.tsx:19-47, 74-90`；`harness-config.ts:160-204`；`StartContainerDialog.tsx:190-191` | 新增 `workload-errors.ts` 并统一接入，保留 `mapHarnessConfigError` 回退（G4/D5） |
| F9 | `WorkloadTable` 已展示 `containerKey`/`containerImage`（名称列次要文本）与 `CONTAINER` 类型徽标；`WorkloadTable.browser.test.tsx` 覆盖长文本无溢出 | `WorkloadTable.tsx:77-133`；`WorkloadTable.browser.test.tsx` | 本次不改工作负载列表，仅回归 |
| F10 | `workload-plan.ts` 已有 `isContainerWorkloadKind` 与 `previewWorkloadPlan` 跳过 `CONTAINER` 的 `items`/配额逻辑；既有 `workload-plan.test.ts` 覆盖 10 条可执行 + 容器依赖、缺失依赖报错；`StartContainerDialog.test.tsx` 已有 `T-WCVQ-DLG1` 回归 | `workload-plan.ts:16-19, 89-92`；`workload-plan.test.ts:90-150`；`StartContainerDialog.test.tsx` | 不改计划语义，仅复用与回归；新兼容/冲突函数放入 `workload-container.ts` 避免破坏既有纯函数接口 |
| F11 | 契约已含 `CloudWorkload.containerKey/containerImage`、`CloudWorkloadKind.CONTAINER`、`CloudContainer.containerKey/image`、`adminStartCloudContainer(containerKey: String)`；`admin-api` 实际抛出提案 §3.2 列出的 12 条错误文案（含动态后缀） | `contracts/admin-cloud-workload.graphql`、`contracts/admin-cloud-container.graphql`；`servers/admin-api/src/services/cloud-workload.ts:227,398-416,644,746,848,950`；`servers/admin-api/src/graphql/resolvers/cloud-container.ts:201`；`services/workload-plan.ts:122-171` | 契约与后端零改动；前端错误映射以这些原文为事实源（D5） |
| F12 | 既有 `tests/api/src/admin-api/workload-container-validation-quota.test.ts` 已覆盖 `API-WCVQ-ADM1~ADM8`（包含返回/启动字段、默认/显式镜像、兼容/配额与错误文案）；`cloud-controller/workload-container-validation-quota.test.ts` 覆盖 `CC1~CC5`；既有 `cloud-container.test.ts`/`cloud-workload.test.ts` 查询当前未显式选择新增容器列表字段 | `tests/api/src/admin-api/workload-container-validation-quota.test.ts`；`tests/api/src/admin-api/cloud-container.test.ts:1-50`；`tests/api/src/admin-api/cloud-workload.test.ts:30-58` | 本次不新增/修改 `tests/api` 代码；独立 API spec 映射既有用例并补充只读字段核对口径（D8） |
| F13 | `apps/admin-web/src/test/browser/` 提供 `renderWithProviders`/`setViewport`/`expectNoHorizontalOverflow`/`expectElementWithinAppViewport`；已有 `WorkloadFormDialog.browser.test.tsx`、`CloudContainersPage.browser.test.tsx`、`admin-overlay-viewport.browser.test.tsx` | `src/test/browser/{render.tsx,layout.ts,index.ts}`；既有 browser 测试文件 | 复用底座新增/扩展浏览器用例，不引入截图基线（G7/测试策略） |
| F14 | 领域模型 `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md:138-144` 等已记录 Issue #973 的依赖图/脚本/管理端启动/配额口径；无本次新增领域概念 | `docs/knowledges/domain/40-云资源与Harness/00-上下文概览.md`；`01-聚合与实体.md`；`01-通用语言-术语表.md` | 领域模型零改动；实施期只读核对（领域模型影响说明） |
| F15 | 既有 `WorkloadFormDialog.test.tsx` 的 `T-WCVQ-FORM1/2` 针对上一轮最小修复断言“展示脚本并阻断”，与本次“隐藏区块+归一清空+历史说明”新交互冲突；`StartContainerDialog.test.tsx` 多数用例无 `CONTAINER` 行且断言两参 `onStart('IDLE', [...])` | `WorkloadFormDialog.test.tsx:230-370`；`StartContainerDialog.test.tsx`；`CloudContainersPage.test.tsx` 夹具 `container()` | 按新交互更新断言并保持既有其他验收点不弱化；无目录场景保持两参调用以最小影响既有测试（D1/D2/D3） |

### 8.2 计划期裁决

| 编号 | 裁决点 | 结论 | 依据/影响 |
|---|---|---|---|
| D1 | 基础镜像依赖上限 5 与历史多容器脏数据（评审建议 #1） | 基础镜像与其他依赖合计上限 5。替换基础镜像时先移除全部既有 `CONTAINER` 依赖再追加目标项，因此已有基础镜像时即使总数已达 5 仍允许替换；仅「当前无任何基础镜像依赖且总数已满 5」时禁用新增基础镜像。历史 `dependsOnWorkloadIds` 含多个 `CONTAINER` ID 时，选择任一镜像或「不指定」一次性替换/清空全部容器 ID。「已选依赖（按初始化顺序）」摘要仅列非容器依赖，基础镜像单独在基础镜像组展示（不再把容器节点放入初始化顺序语义摘要） | 评审建议 #1；技术提案 §5.2；PRD 功能点 3；F4 |
| D2 | 容器镜像本地预校验与隐藏脏数据解锁（评审建议 #2） | 本地预校验与 `admin-api` 同口径：镜像标识创建必填/格式 `/^[a-z][a-z0-9_-]{0,31}$/`（编辑只读不校验）、容器镜像地址 trim 后 1~512 且 `!/[\s\0-\x1f]/`、显示名称 trim 后 ≤64（可空）。`CONTAINER` 跳过隐藏区块的脚本必填/16 KiB、`validateParamSchema` 与依赖环校验，确保历史脏数据可保存；提交一律归一 `initScript=null`、`postScript=null`、`paramSchema=[]`、`dependsOnWorkloadIds=[]`（补 `toWorkloadInput` 的 `paramSchema` 归一）。服务端仍拒绝绕过界面的非空脚本/依赖 | 评审建议 #2；技术提案 §5.1 / §5.6；PRD 功能点 2；F4/F5 |
| D3 | 启动对话框异步加载初始化与空兼容列表（评审建议 #3） | 打开对话框时重置本地状态；使用 effect 在可用基础镜像目录非空且当前未选/选中 key 不在目录时自动写入默认 key（`ubuntu-container` 或首个可用项），**首次初始化与数据就绪不触发清理/提示**；`workloadsLoading` 期间不做清理、不误判。当 `workloads` 非空（含仅有 `CONTAINER` 行）但按所选镜像过滤后可执行分组为空时展示空态「当前基础镜像暂无兼容的工作负载」，不保留空白滚动区。过滤/默认计算使用有效 key（`selectedContainerKey ?? defaultKey`）避免首帧闪烁，仅用户切换走清理与提示路径 | 评审建议 #3；技术提案 §5.3；PRD 功能点 5；F6 |
| D4 | PRD 措辞与界面术语（评审建议 #4） | 不阻断修改已评审 PRD；实现按「保存后不包含脚本、参数与依赖」口径（`initScript=null`、`postScript=null`、`paramSchema=[]`、`dependsOnWorkloadIds=[]`）。管理后台界面以「容器镜像配置」区表示 `CONTAINER` 工作负载自身字段，以「基础镜像」表示依赖选择/启动选择器，并在容器列表列头标注「基础镜像」，避免与后台既有「基础镜像（BaseImage Dockerfile 模板）」混淆（不改路由/导航） | 评审建议 #4；PRD §3.3/§3.5；`apps/admin-web` 既有术语 |
| D5 | 共享模块与错误映射边界 | 新建 `lib/workload-container.ts` 承载容器字段校验、目录/默认、兼容闭包与候选图冲突（复用 `workload-plan.ts` 的 `isContainerWorkloadKind`）；新建 `lib/workload-errors.ts` 导出 `mapWorkloadError`，容器动态/静态映射优先，未命中回退 `mapHarnessConfigError` 保持 Harness 既有译文；组件/页面统一接入；不修改 `harness-config.ts` 现有导出语义 | 技术提案 §3.2 / §5.6；F4/F8/F11；避免多处文案漂移 |
| D6 | GraphQL 契约对齐与生成物 | 不手改 `src/graphql/generated/**`；只改 `queries.ts`/`mutations.ts`/`types.ts` 后运行 codegen；提交生成物并确保 `graphql:check` 与 `tsc -b` 通过。手写类型用可选/nullable 字段与生成物一致，兼容旧夹具/旧响应字段缺失 | 技术提案 §3.1 / §6.2；`frontend-testing-architecture.md` §3.2；F1/F2/F3 |
| D7 | 容器列表基础镜像展示与历史回退 | 基础镜像列以 `ContainerBaseImageCell` 展示：`containerKey?.trim() || 'ubuntu-container'`；若已加载目录匹配对应 `CONTAINER` 行，优先展示其 `displayName` 徽标并保留标识信息（不同则显示等宽 key），否则展示标识；镜像地址非空等宽次要文本（`title` 完整地址、`min-w-0 truncate`/可折行），为空显示 `-`。离线降级数据沿用同一组件与回退；不新增查询/轮询 | 技术提案 §5.5 / D10；PRD 功能点 6；F7 |
| D8 | 测试分层与 API spec 定位 | L1：codegen/check/build；L2：unit + browser（新增/更新见 §3.3.5）；L3：本次后端零改动，按技术提案 §9 不新增 `tests/api` 测试代码，独立 API spec 定义为既有 GraphQL 契约回归验证文档（执行载体现有 `tests/api`；核对字段/错误/副作用，失败即阻断发布）；L4：不新增 E2E。若实施期发现既有 `tests/api` 对列表/返回字段断言不足以验证前端消费，可在 PR 中只读人工 GraphQL 核对并记录于 API spec 执行结果，不修改后端代码 | 节点要求；技术提案 §9；`frontend-testing-architecture.md` §2/§6；F12 |
| D9 | 发布与回滚范围 | 仅发布 `apps/admin-web` 静态资源；其他服务/数据库/缓存/配置零发布；回滚仅回退静态资源；无迁移/数据回滚；发布前执行 §7.1 全量门禁与既有 `tests/api` 回归 | 技术提案 §6.2 / §7.3；F11/F12；本需求纯前端适配 |
| D10 | 既有测试断言适配边界 | 仅按新交互更新 `T-WCVQ-FORM1/2`（容器表单隐藏/说明/归一）与无目录场景两参调用期望；保留并扩展其他既有断言（Harness、参数、必须项、环/上限、轮询、UI/UX 守卫）；不删除既有能力覆盖，不用弱断言替代精确文案断言 | `common-rules.md` Test Pitfalls；`frontend-testing-architecture.md` §4；F6/F15 |

## 9. 验收 checklist

### 9.1 契约与数据

- [ ] `contracts/**`、`servers/**`、`packages/**`、`apps/agent-web`、`deploy/**`、`aspire/**`、`docs/knowledges/domain/**` 零 diff；无数据库集合/字段/索引/迁移、Redis 缓存/键/TTL、事件/错误码枚举、环境变量变更。
- [ ] `apps/admin-web/src/graphql/queries.ts`/`mutations.ts`/`types.ts` 已补齐 `containerKey`/`containerImage`/`image` 与 `adminStartCloudContainer(containerKey)` 类型；`src/graphql/generated/schema.ts`/`operations.ts` 由 `graphql:codegen` 重新生成并提交，无手改生成物。
- [ ] 领域模型无影响核对完成；如上文 §4.2 发现代码事实与领域模型表述偏差，已按规则回写并在 PR 描述列出（默认无改动）。

### 9.2 前端行为

- [ ] 工作负载新建/编辑 `CONTAINER`：不展示初始化脚本、清理脚本、参数、依赖工作负载与「两个脚本至少填写一个」；保留镜像标识、容器镜像地址、显示名称、可见性；镜像地址/显示名称/镜像标识本地校验同服务端口径，非法时行内提示并禁用保存。
- [ ] `CONTAINER` 保存提交 `initScript=null`、`postScript=null`、`paramSchema=[]`、`dependsOnWorkloadIds=[]`，创建提交 `containerKey`、编辑不提交 `containerKey`；历史带无效脚本/参数/依赖时展示保存时清空说明且仍可保存；隐藏脏数据（16 KiB 超限脚本、非法参数、依赖环）不阻塞保存；保存返回/列表可见 `containerKey/containerImage`。
- [ ] 标准/Harness 依赖区：容器镜像项独立「基础镜像」分组、单选含「不指定」，其他依赖多选；上限 5 含基础镜像；已有基础镜像时替换不被上限误锁；历史多容器 ID 选择/不指定一次性替换/清空；摘要「已选依赖（按初始化顺序）」不含容器项。
- [ ] 候选图受影响集合冲突（当前节点直接/传递、反向可达上游多跳）显示 `role="alert"` 含「工作负载不能同时依赖多个容器镜像」并禁用保存；同镜像多路径允许；无关历史脏节点不阻断；既有依赖环/自依赖/上限校验、Harness 配置与参数表单不回归。
- [ ] 错误映射：提案 §3.2 的 12 条服务端错误全部输出中文可读提示；`container image is not available: <key>` 与 `workload is incompatible with selected container: <name>` 保留动态后缀；未知错误原样透出；工作负载保存/列表刷新/删除、启动容器、容器列表刷新路径统一复用。
- [ ] 启动对话框：有可用目录时展示「基础镜像」选择器（展示名+镜像地址），默认 `ubuntu-container` 缺失取首个可用；仅展示兼容的可执行工作负载（同镜像/无绑定通用可见，其他镜像/多容器非法隐藏）；切换镜像清理不兼容已选及其参数/必须标记并提示，保留兼容参数；首次打开/数据异步就绪不误提示且自动初始化；过滤后无兼容项展示空态；无可用目录不展示选择器、按既有方式展示可执行负载、提交省略 `containerKey`；有目录时提交携带所选 `containerKey`。
- [ ] 预览/配额：`CONTAINER` 节点不出现在可执行勾选列表、隐式依赖提示、初始化顺序预览与「将自动初始化」提示中，不占 10 条配额；10 条可执行负载依赖基础镜像可启动，11 条可执行仍超限拦截；依赖环/缺失依赖仍阻断；「必须」仅对含初始化脚本的可执行负载可选；既有 `previewWorkloadPlan` 行为与测试保持。
- [ ] 容器列表：新增基础镜像列展示基础镜像标识徽标（目录展示名优先并保留标识信息）与镜像地址；新启动容器显示所选镜像；历史 `containerKey=null` 按 `ubuntu-container` 语义展示、`image=null` 显示 `-`；离线降级同口径；窄视口/长地址无横向溢出；轮询刷新不卸载页面/对话框、不丢已选基础镜像与输入焦点。

### 9.3 测试与文档

- [ ] `pnpm --dir apps/admin-web run graphql:check`、`pnpm --dir apps/admin-web run build`（`tsc -b`）、`pnpm --dir apps/admin-web run lint` 全绿。
- [ ] `pnpm --dir apps/admin-web test:unit` 全绿：新增 `workload-container.test.ts`、`workload-errors.test.ts`，更新 `workload-harness.test.ts`、`WorkloadFormDialog.test.tsx`、`StartContainerDialog.test.tsx`、`CloudContainersPage.test.tsx`、`CloudWorkloadsPage.test.tsx`，既有依赖/参数/Harness/UI 守卫全绿。
- [ ] `pnpm --dir apps/admin-web test:browser` 全绿：新增 `StartContainerDialog.browser.test.tsx`，更新 `WorkloadFormDialog.browser.test.tsx`、`CloudContainersPage.browser.test.tsx`、`admin-overlay-viewport.browser.test.tsx`/`WorkloadTable.browser.test.tsx` 夹具回归；真实 Chromium 无横向溢出/有效视口/轮询保留断言通过。
- [ ] 后端零改动回归：`admin-api`/`agent-api`/`controller-api`/`cloud-controller`/`packages/agent-controller` 各 `test` + `build` 通过；`apps/agent-web` 的 `graphql:check`/`test:unit`/`test:browser`/`lint`/`build` 通过。
- [ ] 既有 `tests/api` 按独立 spec 在 Aspire 串行环境回归通过（`API-WCVQ-ADM1~ADM8`、`API-WCVQ-CC1~CC5` 及 `cloud-container.test.ts`/`cloud-workload.test.ts` 等既有套件），不与 `tests/e2e` 并行。
- [ ] 本实现方案与独立 API spec `docs/engineering/plan/20270102-fix-admin-web-container-image-adaptation-api-spec.md` 已提交当前 feature 分支；文档 front matter、命名、领域模型影响说明齐全；PR 描述列出交付物与领域模型无影响结论。

### 9.4 上线收口

- [ ] 发布前门禁 §7.1 全通过；无迁移/缓存/索引/环境变量动作；diff 仅 `apps/admin-web` 与两份 plan 文档（允许必要的现有测试断言适配）。
- [ ] 仅发布 `apps/admin-web` 静态资源；发布后按 §7.3 冒烟全部通过，容器列表与启动对话框展示符合 PRD。
- [ ] 回滚方案（§7.4）与监控观察（§7.5）已同步发布/值班人员；静态资源回滚演练确认无需后端/数据回滚依赖。

## 10. 命令参考

```bash
# 前端静态契约与生成物（L1）
pnpm --dir apps/admin-web run graphql:codegen
pnpm --dir apps/admin-web run graphql:check
pnpm --dir apps/admin-web run build
pnpm --dir apps/admin-web run lint

# 前端单元与真实浏览器测试（L2）
pnpm --dir apps/admin-web test:unit
pnpm --dir apps/admin-web test:browser
pnpm --dir apps/admin-web test -- --run src/components/cloud-workloads/__tests__/WorkloadFormDialog.test.tsx

# 后端零改动回归
pnpm --dir servers/admin-api test && pnpm --dir servers/admin-api run build
pnpm --dir servers/agent-api test && pnpm --dir servers/agent-api run build
pnpm --dir servers/controller-api test && pnpm --dir servers/controller-api run build
pnpm --dir servers/cloud-controller test && pnpm --dir servers/cloud-controller run build
pnpm --dir packages/agent-controller test && pnpm --dir packages/agent-controller run build

# 前台回归
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web test:unit && pnpm --dir apps/agent-web test:browser
pnpm --dir apps/agent-web run lint && pnpm --dir apps/agent-web run build

# 既有后端 API 集成回归（Aspire 串行；环境变量按 tests/api/AGENTS.md 注入）
aspire start && aspire wait admin-api agent-api cloud-controller && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
CLOUD_CONTROLLER_URL=http://localhost:10004 \
CLOUD_CONTROLLER_INTERNAL_TOKEN=<token> \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongo uri with tlsAllowInvalidCertificates=true> \
ADMIN_INITIAL_PASSWORD=<admin initial password> \
pnpm --dir tests/api test

# 单文件回归示例（仍须串行且服务已就绪）
# pnpm --dir tests/api test -- workload-container-validation-quota
```
