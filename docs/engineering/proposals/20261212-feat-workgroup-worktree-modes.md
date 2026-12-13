---
description: 工作组 Worktree 精细化控制（Issue #760）技术方案 —— 组级三态 worktreeMode、组共享 Worktree 生命周期、成员级 worktree_mode 覆盖、Worktrees 读模型与清理编排、存量二值兼容
type: Permanent
---

# 工作组 Worktree 精细化控制 - 技术提案

**功能名称**: 工作组 Worktree 精细化控制（三态模式 · 成员级覆盖）
**关联 PRD**: [[../../product/draft/20261212-workgroup-worktree-modes.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-12
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261212-workgroup-worktree-modes`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本文档同步更新）

> 本文档为 [Issue #760](https://github.com/Deliay/z-agent-gear/issues/760) 的技术方案，承接 [[../../product/draft/20261212-workgroup-worktree-modes.md]]，是 [[20261128-feat-workgroup.md]]（一期）、[[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648 二期）、[[20261201-feat-workgroup-optimization.md]]（#686 三期）设计的增量迭代。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

现有工作目录策略只有两个极端取值，且由布尔字段 `Workgroup.agentConfig.initNewWorktree` 承载：

```mermaid
flowchart LR
    subgraph 现状
        B1[initNewWorktree=true] --> C1[每成员 enableWorktree<br/>各自副本 + 各自分支]
        B2[initNewWorktree=false] --> C2[每成员 enableWorktree=false<br/>全部落项目工作区目录]
        B3[MCP workgroup_create] --> C3[硬编码 true<br/>无策略选择]
    end
    C1 --> D1[分支/目录膨胀<br/>串行接力收尾成本高]
    C2 --> D2[直接占用主仓库<br/>未提交改动被踩]
```

技术侧的关键事实：

- `sessionService.create` 已原生支持 `existingWorktreePath`：复用已有 Worktree 时只记录 `worktreePath`、**不写 `worktreeBranch`**；会话删除时仅当 `worktreePath && worktreeBranch` 同时存在才移除目录，因此共享目录不会被单会话删除误删。
- Worktree 创建能力目前内嵌在会话创建链路中（`git:worktree:add` + 结果轮询），**没有「不依附任何会话」的 Worktree 供给能力**，这是实现组共享副本的主要技术缺口。
- Worktree 清理已有成员级状态机（`worktreeCleanupState`）、路径作用域守卫、先停后删与控制器命令回退链，可复用为组级清理。
- Worktrees 读模型只认识「成员行」，无法表达组级共享副本。

### 1.2 目标

1. 以 `worktreeMode` 三态（`NONE` / `GROUP_SHARED` / `PER_MEMBER`）作为组级权威策略，存量布尔字段降级为兼容镜像（可推导、可回写）。
2. 提供工作组级的共享 Worktree 创建/复用/清理生命周期，组级生命周期归工作组管理，不依附编排者会话。
3. `role_create` 支持成员级覆盖（`INHERIT` / `ISOLATED` / `WORKSPACE`），并按「解析后的生效范围」驱动会话工作目录、清理归属与提示词。
4. Worktrees 读模型统一表达两类行（组共享 / 成员独立），清理编排按「组优先、先停后删、路径守卫、幂等」执行。
5. 存量数据零迁移成本读取（派生解释），并提供幂等回填迁移。

### 1.3 范围

**在范围**：

- 契约：`contracts/workgroup.graphql`（`worktreeMode` 三态、组级 Worktree 字段、成员覆盖与生效范围、限制增量（新增 `WorkgroupSharedWorktree` 读模型与查询）、`CreateWorkgroupInput` 兼容入参、共享副本清理变更）。
- 平台 MCP：`workgroup_create` 开放 `worktree_mode`；`role_create` 开放 `worktree_mode` 并在回执中回显生效范围。
- agent-api：策略解析与冻结、组级 Worktree 供给/复用/清理、成员级覆盖解析、共享副本清理编排与生命周期约束、提示词单一来源扩展、幂等回填迁移。
- agent-web：新建工作组三选一、工作组详情右栏头部策略展示、Worktrees 页签两类行与清理交互、归档/删除弹窗口径、成员行卡片工作目录类型。
- 领域模型：C0 上下文概览/聚合与实体、上下文地图与索引描述同步。

**不在范围**：

- 工作组策略的运行期修改与成员目录迁移（仅创建时冻结）。
- Worktree 内的自动合并/冲突消解；跨 Worktree 的代码同步。
- 会话创建/删除语义变更（复用既有 `existingWorktreePath` 与「`worktreeBranch` 才是所有权」口径）。
- 控制器侧协议新增（仅复用 `git:worktree:add` / `git:worktree:remove` / `fs:remove-dir`）。
- 工作流节点 Worktree、个人会话 Worktree 的策略变更。
- 任务拆解、测试矩阵、上线单与文件级改动（下游「实现方案」负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph agent-web
        W1[CreateWorkgroupDialog<br/>三态单选 + 场景/风险说明]
        W2[WorkgroupPage 概览<br/>策略与组级副本徽标]
        W3[WorkgroupWorktreesTab<br/>共享行 + 成员行 + 清理]
        W4[WorkgroupDashboardTab 成员行卡片<br/>工作目录类型]
    end
    subgraph agent-api
        GQL[GraphQL workgroup schema/resolver<br/>worktreeMode / shared worktree / cleanup]
        WS[WorkgroupService<br/>策略解析 · 建组编排 · 成员覆盖 · 生命周期约束]
        WP[WorktreeProvisioner<br/>不依附会话的 Worktree 供给]
        WC[WorktreeCleanup<br/>组优先 + 先停后删 + 路径守卫]
        PR[workgroup-prompts<br/>按生效范围选择协作约定]
        SS[SessionService<br/>existingWorktreePath 复用 / 所有权口径]
        MS[Migration<br/>幂等回填 worktreeMode / scope]
    end
    subgraph controller
        CMD[session:command<br/>git:worktree:add / remove / fs:remove-dir]
    end
    subgraph data
        M[(MongoDB workgroups / workgroupmembers)]
        R[(Redis 命令回执)]
    end
    W1 --> GQL
    W2 --> GQL
    W3 --> GQL
    W4 --> GQL
    GQL --> WS
    WS --> WP
    WS --> WC
    WS --> PR
    WS --> SS
    WP --> CMD
    WC --> CMD
    SS --> CMD
    WP --> R
    WC --> R
    WS --> M
    WC --> M
    MS --> M
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript strict + Apollo Client v4 + Tailwind v4 | 沿用 agent-web；状态徽标走 `lib/status-matrix.ts` 语义 token |
| 后端 | Node.js 24 + Express v5 + GraphQL-Yoga + Mongoose | 沿用 agent-api；写入口沿用 workspace 只读拦截与租户作用域插件 |
| 数据库 | MongoDB（`workgroups` / `workgroupmembers`，兼容读取 + 幂等迁移） | 新增字段可空，存量派生解释 |
| 缓存 | Redis（控制器命令回执键） | 不新增业务缓存，不缓存策略/清理状态 |
| 控制器协议 | `session:command`：`git:worktree:add` / `git:worktree:remove` / `fs:remove-dir` | 无协议新增，复用既有回执键 |

### 2.3 模块划分

```mermaid
flowchart LR
    A[契约层<br/>workgroup.graphql + schema 双写] --> B[编排层<br/>WorkgroupService]
    B --> C[Worktree 供给<br/>WorktreeProvisioner]
    B --> D[清理编排<br/>WorktreeCleanup]
    B --> E[提示词<br/>workgroup-prompts]
    B --> F[会话创建<br/>SessionService]
    C --> G[控制器命令通道]
    D --> G
    F --> G
    B --> H[平台 MCP<br/>workgroup_create / role_create]
    A --> I[前端<br/>建组 / 详情头部 / Worktrees / 成员卡片]
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 契约层 | GraphQL 单一契约与手写 schema 双写一致 | 枚举、可空读模型字段、兼容入参 |
| Worktree 供给（新） | 不依附会话地创建 Worktree，返回绝对路径与分支 | 从会话创建链路抽取共享能力；路径展开 `~`；透传提交人；命名口径与会话一致 |
| 会话创建（既有） | 复用已有 Worktree（`existingWorktreePath`） | 仅写 `worktreePath` 不写 `worktreeBranch`；路径校验统一 `expandTildeWith` |
| Workgroup 编排 | 策略解析、建组、成员创建、成员覆盖、生命周期约束 | 解析矩阵；失败 CAS；跨模式重试防孤儿 |
| 清理编排 | 组共享与成员独立两类清理 | 组优先、先停后删、路径守卫、四态 CAS、并发 ≤2 |
| 提示词 | 三套协作约定 + 覆盖声明 | 单一来源、按生效范围选择 |
| 前端 | 策略选择、分类展示、清理交互 | 状态词表、空态区分、二次确认 |

## 3. API 契约设计

### 3.1 GraphQL schema 增量（`contracts/workgroup.graphql`）

```graphql
# 组级策略（创建时冻结）
enum WorktreeMode {
  NONE          # 不建 Worktree，全部成员直接使用项目工作区目录
  GROUP_SHARED  # 工作组创建一份共享 Worktree，成员默认复用
  PER_MEMBER    # 每个成员独立 Worktree（存量 true 语义）
}

# 成员级覆盖请求（创建角色时冻结）
enum WorkgroupMemberWorktreeMode {
  INHERIT   # 跟随组级策略（缺省）
  ISOLATED  # 强制独立 Worktree
  WORKSPACE # 强制直接使用项目工作区目录
}

# 生效范围（物化口径，决定清理归属）
enum WorkgroupWorktreeScope {
  GROUP_SHARED
  MEMBER_ISOLATED
}

type Workgroup {
  # ...既有字段...
  worktreeMode: WorktreeMode!
  # 兼容字段，恒等于 worktreeMode === PER_MEMBER；保留供旧客户端读取
  initNewWorktree: Boolean!
  # 组级共享 Worktree（仅 GROUP_SHARED 非空；清理后仍保留快照供追溯）
  worktreePath: String
  worktreeBranch: String
  worktreeCleanupState: WorkgroupWorktreeCleanupState!
  worktreeCleanupError: String
  worktreeCleanupAttemptedAt: String
  worktreeRemovedAt: String
}

type WorkgroupMember {
  # ...既有字段...
  # 成员覆盖请求（缺省 INHERIT）
  worktreeMode: WorkgroupMemberWorktreeMode!
  # 生效范围；null = 不持有 Worktree（直接使用项目工作区目录）
  worktreeScope: WorkgroupWorktreeScope
  # 实际工作目录快照（GROUP_SHARED 时等于组级路径）
  worktreePath: String
  worktreeBranch: String
}

# 成员独立副本读模型（既有类型；字段口径与可空性均不变，仅新增 activeSessionCount）
type WorkgroupWorktree {
  # 成员 id
  id: ID!
  memberSlug: String!
  subject: String!
  kind: WorkgroupMemberKind!
  memberState: WorkgroupMemberState!
  sessionId: ID
  sessionStatus: String
  acpServerType: String!
  worktreeBranch: String
  worktreePath: String
  # 新增：引用该目录的活跃会话数（成员行恒 0 或 1）
  activeSessionCount: Int!
  cleanupState: WorkgroupWorktreeCleanupState!
  cleanupError: String
  cleanupAttemptedAt: String
  removedAt: String
}

# 组级共享副本读模型（新增；仅 GROUP_SHARED 的组有值，无记录返回 null）
type WorkgroupSharedWorktree {
  # 组级副本目录/分支快照（清理后保留供追溯）
  worktreePath: String
  worktreeBranch: String
  # 引用该目录的活跃会话数
  activeSessionCount: Int!
  cleanupState: WorkgroupWorktreeCleanupState!
  cleanupError: String
  cleanupAttemptedAt: String
  removedAt: String
}

# 组共享副本销毁结果（单行语义，结构对齐既有 ItemResult 的三态）
type WorkgroupSharedWorktreeDestroyResult {
  # 本次是否完成目录移除（REMOVED）
  success: Boolean!
  # 幂等跳过（无副本 / REMOVED 终态 / PENDING 在飞 / ACTIVE 组不允许清理时由批量入口跳过）
  skipped: Boolean!
  # 拒绝（路径越界 / ACTIVE 组单行清理被拒）
  rejected: Boolean!
  error: String
}

# 批量销毁结果（既有类型增量：新增 shared 明细，统计含共享行）
type WorkgroupWorktreeDestroyResult {
  destroyed: Int!
  failed: Int!
  skipped: Int!
  rejected: Int!
  results: [WorkgroupWorktreeItemResult!]!
  # 组共享副本处理结果；null = 本次未涉及共享行（无组级副本或非批量路径）
  shared: WorkgroupSharedWorktreeDestroyResult
}

input CreateWorkgroupInput {
  # ...既有字段...
  # 三态策略；与 initNewWorktree 二选一（同时给出且互斥冲突 → INVALID_PARAMS）
  worktreeMode: WorktreeMode
  # 兼容入参：true → PER_MEMBER，false → NONE；缺省且未给 worktreeMode 时按 PER_MEMBER
  initNewWorktree: Boolean
}

extend type Query {
  # 组级共享副本（仅 GROUP_SHARED；不可见/不存在/无记录统一返回 null）
  workgroupSharedWorktree(id: ID!): WorkgroupSharedWorktree
}

extend type Mutation {
  # 组共享副本强制销毁：仅允许组已归档/软删流程中调用（ACTIVE → INVALID_STATE）；
  # 执行前防御性关闭任何仍引用该目录的残余会话（正常归档流程已全部关闭）
  destroyWorkgroupSharedWorktree(id: ID!): WorkgroupSharedWorktreeDestroyResult!
}
```

契约细则：

- `CreateWorkgroupInput`：`worktreeMode` 优先；仅给 `initNewWorktree` 时按兼容映射；两者同时给出且映射结果不一致 → `INVALID_PARAMS`（`worktreeMode 与 initNewWorktree 不能同时指定且语义冲突`）；都不给 → `PER_MEMBER`（与现状一致）。
- `Workgroup.initNewWorktree` 不再是独立事实源，恒由 `worktreeMode` 派生，保留只读以兼容旧客户端。
- **读模型保持两个类型、两个入口，不改既有 `WorkgroupWorktree` 的非空契约**：`workgroupWorktrees(id)` 行集合收敛为「非 HUMAN 且 `worktreeScope='MEMBER_ISOLATED'` 的成员（含已销毁成员）」；`GROUP_SHARED` 成员与组级副本**不**逐行混入成员列表，组级副本单独由 `workgroupSharedWorktree(id)` 提供。前端页签用同一次 GraphQL 请求同时取两者组合展示，避免把输出字段由非空放宽为可空造成的 Breaking Change。
- `destroyWorkgroupWorktree(id, memberId)`：错误口径统一为两级——`memberId` 无法解析为本组成员（含误传组 id / 共享行 id）→ `NOT_FOUND`；解析到成员但为 `HUMAN` 或 `worktreeScope !== 'MEMBER_ISOLATED'`（含 `GROUP_SHARED` 成员的共享路径）→ `INVALID_PARAMS`，零副作用。
- `destroyWorkgroupSharedWorktree(id)`：组 `status='ACTIVE'` → `INVALID_STATE`（`工作组仍在协作中，组共享 Worktree 只能在归档或删除时清理`，零副作用）；`ARCHIVED`/软删流程中允许；无组级副本、`REMOVED`、`PENDING` → `skipped=true`；路径越界 → `rejected=true` 且状态不变。
- `destroyWorkgroupWorktrees(id)`：批量口径 = 组共享行优先（仅当组非 `ACTIVE` 时参与，否则计入 `skipped`）+ 成员独立行；`results` 仍只承载成员逐项结果（类型不变），共享结果写 `shared`，统计四数包含共享项。
- `archiveWorkgroup(destroyWorktrees)` / `deleteWorkgroup(destroyWorktrees)`：先完成状态收敛（归档置 `ARCHIVED`、成员置 `DESTROYED`、会话关闭），再 best-effort 清理「组共享（优先）+ 成员独立」；因此共享清理前置条件在归档/删除流程中天然满足。
- 本增量的输出变更均为**新增可空字段/新类型**（`WorkgroupSharedWorktree`、`WorkgroupWorktree.activeSessionCount`、`WorkgroupWorktreeDestroyResult.shared`），不改既有非空字段，无 Breaking Change；前端只需对新可空字段判空（`shared` 缺省 null）。

### 3.2 平台 MCP 工具契约

| 工具 | 变更 | 参数 | 语义 |
|---|---|---|---|
| `agent-workgroup-tools.workgroup_create` | 新增可选参数 | `worktree_mode?: 'NONE' \| 'GROUP_SHARED' \| 'PER_MEMBER'` | 缺省 `PER_MEMBER`（与现状零行为变更）；非法值 → `INVALID_PARAMS`（回带允许值） |
| `agent-workgroup-orchestrator-tools.role_create` | 新增可选参数 + 回执字段 | `worktree_mode?: 'INHERIT' \| 'ISOLATED' \| 'WORKSPACE'` | 缺省 `INHERIT`；非法值 → `INVALID_PARAMS`；回执新增 `worktree_mode` 与 `worktree_scope`（`GROUP_SHARED` / `MEMBER_ISOLATED` / `null`） |

成员级覆盖解析矩阵（服务端权威）：

| 组 `worktreeMode` | 成员 `worktree_mode` | 生效范围 | 会话工作目录 | 成员可被成员级清理 |
|---|---|---|---|---|
| `NONE` | `INHERIT` / `WORKSPACE` | 无（`null`） | 项目工作区目录 | 否 |
| `NONE` | `ISOLATED` | `MEMBER_ISOLATED` | 新建独立副本 | 是 |
| `GROUP_SHARED` | `INHERIT` | `GROUP_SHARED` | 组级共享副本（复用） | 否（归组） |
| `GROUP_SHARED` | `ISOLATED` | `MEMBER_ISOLATED` | 新建独立副本 | 是 |
| `GROUP_SHARED` | `WORKSPACE` | 无（`null`） | 项目工作区目录 | 否 |
| `PER_MEMBER` | `INHERIT` / `ISOLATED` | `MEMBER_ISOLATED` | 新建独立副本 | 是 |
| `PER_MEMBER` | `WORKSPACE` | 无（`null`） | 项目工作区目录 | 否 |

编排者（`@orchestrator`）不参与成员级覆盖，恒按组策略解析。

### 3.3 事件与错误码

不新增事件通道（沿用前端 5s 轮询）。错误码复用既有 `WorkgroupError` 口径，不新增码值：

| code | 本增量触发场景 |
|---|---|
| `INVALID_PARAMS` | `worktree_mode` 非法值（回带允许集合）/ `worktreeMode` 与 `initNewWorktree` 同时指定且语义冲突 / 成员级销毁传入 HUMAN 或 `worktreeScope !== 'MEMBER_ISOLATED'` 的成员 / 成员重试跨模式变更且旧独立副本仍存在 |
| `WORKGROUP_CREATE_FAILED` | 组共享副本供给失败（控制器离线、超时、命令失败），建组未产生半成品，且已对已建副本做 best-effort 回滚 |
| `WORKGROUP_MEMBER_START_FAILED` | 成员会话拉起失败（含独立副本创建失败），成员行置 FAILED 保留 |
| `INVALID_STATE` | 工作组已归档/软删后的写操作；**工作组 ACTIVE 时销毁组共享副本**；组级/成员级副本处于 `PENDING` 且租约未过期时的并发操作 |
| `WORKTREE_PATH_INVALID` | 清理登记路径越出项目工作区 worktree 目录作用域 |
| `NOT_FOUND` | 工作组/成员不可见、不存在、已删除；成员级销毁的 `memberId` 无法解析为本组成员（含误传工作组 id / 共享行 id） |

批量入口的「非候选 / 不可处理」不计错误码，统一计入逐项 `skipped`（成员：`worktreeScope !== 'MEMBER_ISOLATED'`、无路径、`REMOVED`、`PENDING` 租约内；共享：组 `ACTIVE`、无副本、`REMOVED`、`PENDING` 租约内）；单行入口对应场景直接返回上表错误，零副作用。

`WORKTREE_MODE` 相关错误文案要求：回带允许取值集合，便于 Agent 自纠（例如 `worktree_mode 仅支持 INHERIT / ISOLATED / WORKSPACE`）。

### 3.4 鉴权与多租户边界

| 边界 | 规则 |
|---|---|
| 用户建组/清理 | 工作区上下文 `getWorkspaceContext()` + `assertWorkspaceWritable`（全局工作区只读拒绝）；控制器与项目工作区必须同属且可见（`actorFilter`） |
| 工作组可见性 | 沿用 `actorFilter(userId)` + `applyTenantScope` / `applyWorkspaceScope`；不可见一律 `NOT_FOUND`，不泄露存在性 |
| MCP 建组 | 从调用会话推导 `controllerId / controllerWorkspaceId / workspaceId`；`worktree_mode` 只影响策略，不改变归属 |
| MCP 成员覆盖 | 仅 `WorkgroupScope.memberSlug === orchestrator` 可调用 `role_create`；覆盖不得跨越组 `controllerId / controllerWorkspaceId` |
| 路径守卫 | 组级与成员级清理均校验登记路径位于 `worktreeScopePrefix`（按控制器平台归一、`~` 展开）之内 |
| 共享目录关闭会话 | 仅关闭本工作组内、且 `worktreePath` 归一化等于组级路径的会话；不触碰其他工作组/个人会话 |

## 4. 数据模型

### 4.1 数据库设计

#### 集合：`workgroups`（增量字段）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| worktreeMode | String | 新写入必填；存量 null | `NONE` / `GROUP_SHARED` / `PER_MEMBER`；权威策略，创建时冻结 |
| agentConfig.initNewWorktree | Boolean | 默认 true | 兼容镜像，恒 `worktreeMode === 'PER_MEMBER'`；旧客户端/旧代码读取用 |
| worktreePath | String | null | 组级共享副本目录（仅 `GROUP_SHARED`；清理后保留快照） |
| worktreeBranch | String | null | 组级共享副本分支（仅 `GROUP_SHARED`） |
| worktreeCleanupState | String | `NONE` | `NONE` / `PENDING` / `FAILED` / `REMOVED`（复用成员级状态机语义） |
| worktreeCleanupError | String | null | 清理失败原因（`FAILED` 时写入） |
| worktreeCleanupAttemptedAt | Date | null | 最近一次清理尝试时间 |
| worktreeRemovedAt | Date | null | 目录移除成功时间 |

索引：沿用 `(tenantId, createdAt)`，不新增索引（策略字段不做服务端过滤）。

#### 集合：`workgroupmembers`（增量字段）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| worktreeMode | String | 缺省 `INHERIT` | 成员级覆盖请求快照：`INHERIT` / `ISOLATED` / `WORKSPACE`；HUMAN 不适用 |
| worktreeScope | String | null | 生效范围物化：`GROUP_SHARED` / `MEMBER_ISOLATED` / null（不持 Worktree）；启动会话时冻结 |
| worktreePath | String | null | 独立副本目录；`GROUP_SHARED` 时为组级共享目录（仅展示，不参与成员级清理） |
| worktreeBranch | String | null | 独立副本分支；`GROUP_SHARED` 恒 null（复用不签分支） |

既有 `worktreeCleanupState / worktreeCleanupError / worktreeCleanupAttemptedAt / worktreeRemovedAt` 语义不变；成员级清理候选口径收敛为 `worktreeScope === 'MEMBER_ISOLATED' && worktreePath 非空`。

#### 派生与兼容（读取时，权威优先级：代码 > 契约 > 文档）

```text
groupMode(wg)  = wg.worktreeMode ?? (wg.agentConfig?.initNewWorktree === false ? 'NONE' : 'PER_MEMBER')
memberScope(m) = m.worktreeScope
              ?? (m.worktreeBranch ? 'MEMBER_ISOLATED'
                 : m.worktreePath ? 'GROUP_SHARED'
                 : null)
```

新增幂等回填迁移（启动自检，编号由实现方案确定）：

1. `workgroups`：`worktreeMode` 缺失 → 按上式回填；同时把 `agentConfig.initNewWorktree` 置为派生镜像。
2. `workgroupmembers`：`worktreeScope` 缺失 → 按上式回填（HUMAN 跳过）；`worktreeMode` 缺失 → 置 `INHERIT`。
3. 全部操作幂等（按缺失字段过滤），失败仅告警不阻塞启动。

### 4.2 缓存设计

| Key | 类型 / TTL | 用途 |
|---|---|---|
| `git:worktree:add:<requestId>` | String / 命令回执，读取即删 | 沿用控制器回执通道（组级与成员级供给共用） |
| `git:worktree:remove:<requestId>` / `fs:remove-dir:<requestId>` | String / 读取即删 | 清理命令回执（沿用） |

不缓存策略与清理状态（以 MongoDB 为准，避免多副本下状态漂移）；不引入组级供给单飞锁（无运行期重建路径）。

## 5. 技术方案

### 5.1 策略解析与解析顺序

```mermaid
flowchart TD
    A[入参 worktreeMode / initNewWorktree] --> B{两者都给?}
    B -->|是且映射一致| C[采用该模式]
    B -->|是且映射冲突| E1[INVALID_PARAMS]
    B -->|否| D{给了哪个}
    D -->|worktreeMode| C
    D -->|initNewWorktree| C2[true→PER_MEMBER<br/>false→NONE]
    D -->|都没给| C3[PER_MEMBER 默认]
    C --> F[创建时冻结写入 Workgroup]
    C2 --> F
    C3 --> F
    F --> G[同步写兼容镜像 agentConfig.initNewWorktree]
```

- 解析集中在服务层单一函数，供 GraphQL 建组、MCP 建组、迁移回填三处复用，禁止调用点各自判断。
- 冻结后任何入口读取策略一律走派生函数，不直接读布尔。

### 5.2 组共享 Worktree 的供给与复用

```mermaid
sequenceDiagram
    participant U as 用户/Agent
    participant S as WorkgroupService
    participant P as WorktreeProvisioner
    participant C as controller
    participant D as MongoDB

    U->>S: 建组(worktreeMode=GROUP_SHARED)
    S->>S: 解析策略 + 校验控制器/项目工作区
    S->>P: createWorktree(controller, workspace, suffix=组标识/group-shared)
    P->>C: session:command git:worktree:add
    C-->>P: 回执 worktreePath/branch
    P-->>S: {worktreePath, worktreeBranch}
    S->>D: 写入 Workgroup(worktreeMode, worktreePath, worktreeBranch, cleanup=NONE)
    S->>D: 创建 @orchestrator / @人类 行
    S->>S: orchestrator 会话走 existingWorktreePath
    S-->>U: 建组成功（组级副本 1 份）
```

设计要点：

- **抽取供给能力**：把会话创建链路中的「生成命名 → 发布 `git:worktree:add` → 轮询回执 → 失败归一」抽为共享供给模块，会话创建（`enableWorktree`）与组级供给共同调用，保证路径/分支命名口径一致（`<worktreeDir>/<workspaceName>/<组标识>/group-shared-<唯一后缀>`，分支 `<workspaceName>/<组标识>/group-shared-<唯一后缀>`），不新增控制器协议。
- **路径一律绝对化**：供给模块返回的 `worktreePath` 必须已展开 `~`（控制器上报 `homeDir` 时展开；未上报且目录含 `~` 时直接报错引导配置绝对路径），与 `sessionService.create(existingWorktreePath)` 的归属校验同源。同时将 `session.ts` 的 `existingWorktreePath` 校验统一改用 `expandTildeWith` 归一（与 `worktree-cleanup.ts` 一致）作为防御层，避免任一调用方回退到 `~` 形态路径时被误判 `existingWorktreePath does not belong to this workspace`。
- **提交人透传**：组级供给与会话创建同口径解析并透传 `worktreeCommitter`（显式入参优先，否则按建组用户实时解析，失败降级 null 沿用容器级 bot），保证组共享副本的首个提交身份与独立副本一致。
- **归组不归会话**：组级副本不通过「编排者会话 `enableWorktree=true`」间接创建——否则删除编排者会话会连带删除共享目录，且语义上把组级资产挂在单会话所有权上。组级副本的所有权只存在于 `Workgroup` 行。
- **复用不签分支**：编排者与 `INHERIT` 成员一律经 `sessionService.create(existingWorktreePath=group.worktreePath)`，会话只记录 `worktreePath`（`worktreeBranch` 为空），删除会话不会触发目录移除。
- **失败原子性**：供给失败发生在写入工作组行之前 → 直接返回 `WORKGROUP_CREATE_FAILED`，不产生半成品组；若磁盘副本已创建、后续写库失败 → 对该副本执行 best-effort 回滚（`git:worktree:remove` → `fs:remove-dir`），回滚失败仅 `warn` 记录（含路径与组标识）不留 DB 行；供给成功且写库成功、但编排者会话拉起失败 → 沿用现状（组保留、编排者 `FAILED`、组级副本由组行追踪，归档后可清理）。
- **名称净化**：组标识沿用现有 `worktreeSuffix` 净化规则（长度截断、非法字符归一、中文保留），保证分支与目录可读。

### 5.3 成员级覆盖的落地

```mermaid
flowchart TD
    A[role_create(worktree_mode)] --> B{校验取值}
    B -->|非法| E[INVALID_PARAMS]
    B -->|合法| C[解析生效范围 = resolve 组模式 × 成员覆盖]
    C --> D{生效范围}
    D -->|GROUP_SHARED| D1{组级副本可用?}
    D1 -->|否| D5[INVALID_STATE<br/>引导先归档/删除并新建工作组]
    D1 -->|是| D2[existingWorktreePath 复用]
    D -->|MEMBER_ISOLATED| D3[新建独立副本<br/>enableWorktree + suffix=组标识/slug]
    D -->|无| D4[不建副本<br/>直接项目工作区目录]
    D2 --> F[回写成员 worktreeScope / worktreePath]
    D3 --> F
    D4 --> F
    F --> G[按生效范围生成提示词]
```

- 成员覆盖快照与 `agentConfig` 快照正交：`worktree_mode` 单独校验、单独冻结，互不影响。
- 重试（同 slug `FAILED`）时若携带新 `worktree_mode` 则更新快照并重新解析；未携带则沿用成员行既有快照。
- **跨模式重试防孤儿**：若成员行已有 `worktreeScope='MEMBER_ISOLATED'` 且 `worktreePath` 非空（例如首次以 `ISOLATED` 建出了副本但会话拉起失败），重试解析结果必须仍为 `MEMBER_ISOLATED`；要求切换到 `WORKSPACE` / `GROUP_SHARED` 一律 `INVALID_PARAMS`（提示「请先销毁该成员的独立 Worktree 后再切换工作目录策略」），避免旧副本失去引用成为孤儿。反向（共享/无副本 → 独立）允许。
- 生效范围在建会话成功前冻结写入成员行；若拉起失败，成员行保留 `FAILED` + 已解析 scope（便于失败原因展示），重试会重新计算。
- 组级共享副本不可用（`REMOVED` 或缺失）时，`GROUP_SHARED` 成员创建直接 `INVALID_STATE`，不建「指向已删除目录」的会话；生命周期收敛规则见 §5.4。
- 独立副本分支后缀沿用 `<组标识>/<memberSlug>`，与会话创建既有权径一致。

### 5.4 组共享副本的生命周期约束（ACTIVE 禁止清理 + 成员态收敛）

采用「归档/删除统一清理」的收敛方案（评审推荐方案 A），**不提供运行期销毁后的按需重建**：

1. **ACTIVE 组禁止销毁组共享副本**：单行 `destroyWorkgroupSharedWorktree` 返回 `INVALID_STATE`；批量 `destroyWorkgroupWorktrees` 在 `ACTIVE` 组跳过共享行并计入 `skipped`（前端共享行销毁按钮在 ACTIVE 时禁用，提示「归档或删除工作组后可清理」）。组共享副本只在工作组归档（`ARCHIVED`）或软删流程中清理；归档流程本身已把所有成员会话关闭、成员置 `DESTROYED`，天然满足「先停后删」。
2. **不重建、不分裂**：`REMOVED` 为组级副本终态。ACTIVE 组出现「共享副本已 REMOVED」（仅可能来自历史数据/人工改动）时，`role_create` 解析到 `GROUP_SHARED` 直接 `INVALID_STATE`，引导先归档/删除再新建工作组；不会产生「新随机后缀副本 + 旧成员指向旧路径」的目录分裂。
3. **成员态收敛**：归档/删除流程的成员态由归档语义先行收敛（`DESTROYED`、`sessionId` 保留只读回看，`HUMAN` 跳过）；清理阶段对残余活跃会话的防御性 `close` 只改变 `session:status`，因成员已 `DESTROYED`、组已 `ARCHIVED`，`workgroup-member-status-sync` 不会回写 `FAILED`，不会出现「FAILED 可继续但目录已删除」的假恢复入口。`@orchestrator` 同理随归档收敛 `DESTROYED`，不再接受 `role_create`，无需运行期重建闭环。
4. **外部手工删除**：平台不实时探测磁盘。若用户在平台外删除共享目录，页签仍展示持久化状态（未清理），成员会话自身报错；用户归档该组后在 Worktrees 页签点一次「销毁」，目录不存在按幂等成功置 `REMOVED`，随后按需新建工作组。
5. **闭环约束**：清理组共享副本后，该工作组不再可协作（无活跃编排者、无可用共享目录），语义上等价于「该组已收尾」，与归档/删除的产品心智一致。

### 5.5 清理编排（组优先 + 先停后删 + 路径守卫）

```mermaid
flowchart TD
    A[清理请求: 单行 / 批量 / 归档删除联动] --> B{行类型}
    B -->|组共享行| G0{组 ACTIVE?}
    G0 -->|是| R0[单行 INVALID_STATE<br/>批量 skipped]
    G0 -->|否| C1[组级 CAS NONE/FAILED/租约过期PENDING → PENDING]
    C1 --> C2{路径在作用域内?}
    C2 -->|否| R1[WORKTREE_PATH_INVALID<br/>状态不变 计入 rejected]
    C2 -->|是| C3[防御性关闭仍引用该目录的会话]
    C3 --> C4[git:worktree:remove → fs:remove-dir]
    C4 --> C5[REMOVED / FAILED + 错误]
    B -->|成员独立行| D0{worktreeScope=MEMBER_ISOLATED?}
    D0 -->|否| R2[单行 INVALID_PARAMS<br/>批量 skipped]
    D0 -->|是| D1[成员级 CAS NONE/FAILED/租约过期PENDING]
    D1 --> D2[先关本成员会话]
    D2 --> D3[git:worktree:remove → fs:remove-dir]
    D3 --> D4[REMOVED / FAILED + 错误]
```

- **组优先**：批量清理与归档/删除联动时组共享行先于成员行；共享目录移除失败不回滚已成功的成员行，反之亦然。
- **前置条件（P0 收敛）**：`ACTIVE` 组不参与组共享清理（单行 `INVALID_STATE`、批量 `skipped`）；归档/删除流程在状态收敛后再清理，因此共享清理总在「无活跃编排者、成员已 DESTROYED」的上下文中执行。
- **共享目录引用会话的识别**：以工作组内会话为作用域（`workgroupInstanceId` 或成员 `sessionId` 集合），按 `worktreePath` 归一化比较（`~` 展开 + 平台归一），状态不为 `ended/removed` 的全部先 `close(suppressFallback)`；这是归档后的防御性动作，关闭失败仅告警，不阻断目录移除（与成员级一致）。
- **路径守卫**：组级路径与会话创建时的作用域前缀同源；越界拒绝不改状态、计入 `rejected`（不可重试），并记录安全告警日志。
- **幂等与租约自愈**：`REMOVED` 终态跳过；`PENDING` 仅在 `worktreeCleanupAttemptedAt` 距今 < 2 分钟时跳过，超过租约视为进程中断（如 agent-api 重启）遗留，允许重新抢占（CAS 重置 `PENDING` + 新尝试时间），并按正常重试计数；目录不存在视为成功。组级与成员级共用同一租约口径。
- **单行 vs 批量错误口径**：单行入口严格返回错误（`INVALID_STATE` / `INVALID_PARAMS` / `NOT_FOUND` / `WORKTREE_PATH_INVALID`），零副作用；批量入口按候选过滤，不可处理项计 `skipped`、越界计 `rejected`，不中断其他项。
- **读模型**：共享行 `activeSessionCount` 按归一化路径实时统计（限制在工作组内，避免全表扫描）；成员行取 0/1。
- **清理归属**：成员行只在 `MEMBER_ISOLATED` 时可清理；`GROUP_SHARED` 成员的 `worktreePath` 仅为展示快照，不生成可清理行，杜绝「成员清理误删组级副本」。

### 5.6 提示词单一来源扩展

```mermaid
flowchart LR
    A[生效范围] --> B{scope}
    B -->|MEMBER_ISOLATED| C1[独立副本约定]
    B -->|GROUP_SHARED| C2[组共享副本约定]
    B -->|null| C3[项目工作区目录约定]
    D[成员覆盖≠INHERIT] --> E[追加覆盖声明]
    C1 --> F[prompt]
    C2 --> F
    C3 --> F
    E --> F
```

- 用「生效范围」替换现有布尔入参作为提示词选择依据；三套文案集中在单一来源模块，编排者/成员/覆盖声明复用同一构造器。
- 覆盖声明必须包含实际工作目录类型与风险提示（如共享组内独立副本 → 改动默认别人看不到，需要主动推送；独立组内直接工作区 → 改动与他人未提交内容互相影响）。
- 恢复提示词（手动继续）沿用既有文案，新增强调「按当前工作目录类型继续」。

### 5.7 前端交互要点

| 区域 | 设计要点 |
|---|---|
| 新建工作组（`CreateWorkgroupDialog`） | 三态单选（`radiogroup`）替代原勾选框；每项含标题 + 场景/风险说明；默认 `PER_MEMBER`；提交时传 `worktreeMode`，不再依赖布尔 |
| 工作组详情右栏头部（`WorkgroupPage`） | 策略徽标（不建 / 组共享 / 每成员独立）；`GROUP_SHARED` 展示组级分支与路径，已清理时给空态说明 |
| 成员行卡片（`WorkgroupDashboardTab`） | 展示工作目录类型（跟随组默认 / 独立副本 / 直接工作区）与生效范围；未持有副本时说明原因 |
| Worktrees 页签（`WorkgroupWorktreesTab`） | 同一次查询取 `workgroupWorktrees`（成员独立行）与 `workgroupSharedWorktree`（组共享行）组合展示；共享行展示「组共享 · 引用 N 个活跃会话」；共享行销毁走 `destroyWorkgroupSharedWorktree`，**ACTIVE 组按钮禁用并提示先归档**；成员行沿用成员级 mutation；`PENDING` 轮询与失败重试逻辑不变；新可空字段（`shared`）判空兜底 |
| 归档/删除弹窗（`WorkgroupArchiveDialog`） | 保持勾选项与「待清理」口径；**待销毁数量 = `cleanupState ∈ {NONE, FAILED}` 的成员副本 + 组共享副本（同口径）**，显式排除 `REMOVED`/`PENDING`（修正现有把已清理项计入的缺陷）；`ACTIVE` 组的「单独销毁共享副本」入口不提供 |
| 状态词表 | 新增 scope/工作目录类型标签复用语义 token；字号 ≥12px、数值 `tabular-nums`、无硬编码色值 |

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 组级策略载体 | 继续用两个布尔组合 | 三态枚举 + 布尔兼容镜像 | **B** | 二值无法表达中间态；镜像字段保证旧客户端与旧数据读取零回归 |
| 组共享副本所有权 | 挂在编排者会话（`enableWorktree` 间接创建） | 工作组行持有、独立供给能力创建 | **B** | 避免删除编排者会话连带删除共享目录；生命周期语义正确；复用会话既有能力 |
| 清理归属判定 | 从 `worktreePath/Branch` 推断 | 显式物化 `worktreeScope` | **B** | 共享成员也有 `worktreePath`，推断会把组级副本误判成成员资产 |
| 读模型形态 | 统一列表 + `scope` 字段（输出字段放宽可空） | 成员读模型不变 + 新增组共享读模型与查询 | **B** | 避免把既有非空输出字段改可空造成 Breaking Change；前端一次查询可同时取两类数据 |
| 共享副本清理顺序 | 组与成员并行 | 组优先串行、成员内部并发 ≤2 | **B** | 组目录被成员会话引用最多，先关会话再移除可降低失败率与竞态 |
| ACTIVE 组清理共享副本 | 允许销毁 + 运行期按需重建 | 禁止，归档/删除统一清理 | **B** | 避免成员态收敛断裂（FAILED 指向已删目录）、编排者缺失无法触发重建、新旧路径分裂与单飞锁复杂度 |
| PENDING 卡死 | 永久跳过 | 基于 `worktreeCleanupAttemptedAt` 的 2 分钟租约自愈 | **B** | 进程重启会遗留 PENDING；租约超时可重新抢占，避免副本永久不可清理 |
| 默认策略 | 改为组共享 | 保持每成员独立 | **B** | 零行为变更，避免存量 Agent 并行协作突然共享目录而互踩 |
| 提示词选择依据 | 继续传布尔 | 传生效范围 | **B** | 成员级覆盖下布尔无法表达真实工作目录 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 控制器 `git:worktree:add/remove`、`fs:remove-dir` | 沿用现有命令与回执键，无新协议 |
| 依赖 | `sessionService.create(existingWorktreePath)` | 复用既有能力；仅写 `worktreePath` 不写分支；路径校验统一 `expandTildeWith` 归一（防御 `~` 形态） |
| 依赖 | workspace 上下文 / 只读拦截 / 租户作用域 | 写入口全部复用，不绕过 |
| 约束 | GraphQL 契约与手写 schema 双写 | 必须逐字段同步，否则运行时 `Cannot query field` |
| 约束 | 策略仅创建时冻结 | 运行期修改需另立需求（含成员目录迁移） |
| 约束 | 共享目录内并发改动不自动合并 | 冲突由 Agent/用户处理，提示词显式声明 |
| 约束 | 组共享副本仅归档/删除清理 | ACTIVE 组不可销毁；清理后该组视为已收尾，不再支持运行期重建 |
| 约束 | 成员跨模式重试 | 已有 `MEMBER_ISOLATED` 副本时禁止切换到其他工作目录策略（防孤儿） |
| 约束 | 清理为强制移除（丢弃未提交改动） | 不做自动 commit/push，二次确认口径不变 |
| 约束 | 领域模型与方案同分支同 PR | 遵守 `common-rules.md` Domain Model Sync |

## 7. 非功能需求

### 7.1 性能

- `PER_MEMBER` / `NONE` 建组路径不新增控制器命令，性能与现状一致；`GROUP_SHARED` 仅增加一次 `git:worktree:add`（与首个成员会话创建同量级），后续成员复用为纯读路径。
- `workgroupWorktrees` / `workgroupSharedWorktree` 查询的活跃会话计数限定在工作组内成员与会话集合，避免跨租户扫描；常见规模（≤20 成员）保持单次查询可接受延迟。
- 批量清理保持逐项独立、并发 ≤2；组级清理只执行一次目录移除；归档/删除联动 best-effort 不延长主流程失败路径。
- `PENDING` 租约判定为单字段比较（`worktreeCleanupAttemptedAt`），无额外查询与锁。

### 7.2 安全

- 清理登记路径必须位于项目工作区 worktree 作用域内（`~` 展开 + 平台归一 + 前缀校验），越界拒绝且状态不变。
- 破坏性入口统一 `assertWorkspaceWritable`；全局工作区只读用户不可建组/清理。
- 多租户与可见性沿用 `actorFilter` + 租户/工作区作用域插件；不可见统一 `NOT_FOUND`。
- 关闭会话限定在工作组作用域内且路径匹配，不触碰个人会话或其他工作组。
- 强制移除不提供「保留未提交改动」选项（与 #648 一致），风险在 UI 二次确认与提示词中明示。

### 7.3 可观测性

- 复用结构化日志口径（pino `logger.<level>(obj, msg)`），`component: 'workgroup-worktree-cleanup'` / `'workgroup-worktree-provision'`。
- 关键事件日志字段：`workgroupId`、`worktreeScope`、`worktreePath`、`worktreeBranch`、`sessionCount`（共享清理）、`controllerId`、`durationMs`；错误对象进 `err` 字段。
- 日志事件：`shared worktree provision started/succeeded/failed`、`shared worktree cleanup rollback`（建组写库失败回滚）、`shared worktree destroy started/succeeded/failed`、`shared worktree destroy rejected`、`worktree cleanup lease reclaimed`。
- 越界拒绝、清理失败、回滚失败为需关注的异常信号（`warn`）；一次操作至多一次 `info` 结果日志；高频查询（页签轮询）不逐条打 `info`。
- 不打印路径以外的敏感信息；不新增指标端点，沿用既有日志采集。

## 8. 验收标准（技术侧）

- [ ] `contracts/workgroup.graphql` 与 agent-api 手写 schema 逐字段一致，契约增量评审通过
- [ ] 组级三态解析矩阵 100% 覆盖，`worktreeMode` 与 `initNewWorktree` 冲突语义明确返回 `INVALID_PARAMS`
- [ ] 存量数据（两类历史取值）读取派生结果与升级前行为一致，回填迁移幂等可重入
- [ ] `GROUP_SHARED` 建组仅产生一份组级副本，成员会话不写 `worktreeBranch`，删除单个会话不删除共享目录
- [ ] 成员级三种覆盖在三种组模式组合下行为符合矩阵，回执与读模型一致
- [ ] 组级/成员级清理路径守卫、先停后删、四态 CAS、`PENDING` 租约自愈、`rejected`/`skipped` 统计与既有口径一致
- [ ] ACTIVE 组销毁组共享副本被拒绝（单行 `INVALID_STATE`、批量 `skipped`），归档/删除流程可清理且成员态收敛为 `DESTROYED`
- [ ] 组共享副本建组写库失败时完成 best-effort 目录回滚，无 DB 孤儿行/孤儿目录
- [ ] 既有 `WorkgroupWorktree` 非空字段不变；新增可空字段/类型有前端判空
- [ ] Worktrees 页签共享行与成员行分类正确，混合组不重复登记、不误删组级副本
- [ ] 提示词按生效范围生成且覆盖声明准确
- [ ] 领域模型（`docs/knowledges/domain`）已同步并随本分支提交

> 测试矩阵、任务拆解、上线单与文件级改动由下游「实现方案」节点展开，本文档不重复。

## 9. 相关文档

- [[../../product/draft/20261212-workgroup-worktree-modes.md]]（PRD）
- [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648 成员 Worktree 与清理状态机）
- [[20261201-feat-workgroup-optimization.md]]（#686 Worktree 可选与失效成员继续）
- `contracts/workgroup.graphql`（契约本体）
- [[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 领域模型：[[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]、[[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]]
