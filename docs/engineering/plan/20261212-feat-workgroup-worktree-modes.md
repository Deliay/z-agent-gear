---
description: 工作组 Worktree 精细化控制（Issue #760）实现计划——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：WorktreeMode 三态与兼容镜像、组共享 Worktree 供给（绝对路径 + 提交人透传 + 写库失败回滚）与归档/删除统一清理（ACTIVE 禁止销毁、REMOVED 终态不重建）、成员级 INHERIT/ISOLATED/WORKSPACE 覆盖与防孤儿重试、WorkgroupSharedWorktree/activeSessionCount 读模型、PENDING 2 分钟租约自愈、043 幂等回填迁移、三套提示词与 agent-web 三选一/分类页签/归档计数；含 F1~F32 代码事实核对、D1~D18 计划期裁决、T-WGWTM*/API-WGWTM*/E2E-WGWTM1 测试矩阵与上线单
type: Permanent
---

# 工作组 Worktree 精细化控制 - 实现计划

**功能名称**：工作组 Worktree 精细化控制（三态模式 · 成员级覆盖，Issue #760）
**关联提案**：[[../proposals/20261212-feat-workgroup-worktree-modes.md]]
**关联 PRD**：[[../../product/draft/20261212-workgroup-worktree-modes.md]]
**计划版本**：v1.0
**创建日期**：2026-12-12
**feat-branch**：`feature/20261212-workgroup-worktree-modes`
**主 PR**：[Deliay/z-agent-gear#789](https://github.com/Deliay/z-agent-gear/pull/789)（base: `main`；本计划与独立 API spec 随本 PR 追加提交）
**领域模型影响**：本计划**不再新增/修改** `docs/knowledges/domain` 领域事实。上游节点已同步 `C0-工作群组/00-上下文概览.md`（三态策略、组共享生命周期、成员覆盖、2 分钟租约、清理不变量 14~16 与口径陷阱 14~16）、`C0-工作群组/01-聚合与实体.md`（Workgroup/WorkgroupMember 增量字段与状态机）及索引/上下文地图。实现期以代码为准核对 §4.2 的 6 条口径，发现偏差在本分支回写。

> 本计划是 [[../proposals/20261212-feat-workgroup-worktree-modes.md]]（技术方案，PR #789 已 **Approved**）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。
>
> **评审状态**：PR #789 于 2026-12-12 **Approved（LGTM）**；无 inline comment。复审附带的非阻塞备注（`WorkgroupSharedWorktreeDestroyResult.rejected` 的注释写着「ACTIVE 组单行清理被拒」，与 §3.1「ACTIVE 单行直接 `INVALID_STATE`」冲突）在 §3.1 作为**契约注释修正项**落地：`rejected` 仅表示路径越界；ACTIVE 单行拒绝走异常，不进入 `rejected` 统计。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下六组改动：

1. **契约与读模型（contract）**：`WorktreeMode` / `WorkgroupMemberWorktreeMode` / `WorkgroupWorktreeScope` 三枚举、`Workgroup` 组级 Worktree 字段、`WorkgroupMember` 覆盖与生效范围、`WorkgroupWorktree.activeSessionCount`、新增 `WorkgroupSharedWorktree` 读模型与 `workgroupSharedWorktree` 查询、`destroyWorkgroupSharedWorktree` 变更、`CreateWorkgroupInput.worktreeMode`（与 `initNewWorktree` 兼容二选一）。既有 `WorkgroupWorktree` 非空字段保持不变（零 Breaking Change）。
2. **组共享 Worktree 供给（backend）**：从会话创建链路抽取「生成命名 → `git:worktree:add` → 回执轮询 → 失败归一」为共享供给模块；组级副本不依附编排者会话，路径绝对化（`~` 展开）、透传 `worktreeCommitter`、写库失败 best-effort 回滚；组级副本归 `Workgroup` 行所有。
3. **成员级覆盖（backend + MCP）**：`role_create` 新增 `worktree_mode`（`INHERIT` / `ISOLATED` / `WORKSPACE`），服务端按矩阵解析生效范围并物化 `worktreeScope`，回执回显 `worktree_mode` / `worktree_scope`；跨模式重试防孤儿。
4. **生命周期与清理（backend + frontend）**：组共享副本只随归档/删除统一清理（ACTIVE 组禁止单独销毁，`REMOVED` 终态不重建）；组优先、先停后删、路径守卫、四态 CAS、2 分钟 `PENDING` 租约自愈；批量结果新增 `shared` 明细且统计含共享项。
5. **提示词（backend）**：按生效范围输出三套协作约定（组共享 / 成员独立 / 项目工作区目录），成员级覆盖追加覆盖声明；恢复提示词强调按当前工作目录类型继续。
6. **前端与兼容（agent-web）**：建组三选一、详情右栏头部策略徽标与组级路径、Worktrees 页签两类行与 ACTIVE 禁用、归档/删除弹窗计数排除 `REMOVED`/`PENDING`、成员行卡片工作目录类型；存量数据零迁移成本读取 + 043 幂等回填迁移。

### 1.2 在范围

- `contracts/workgroup.graphql` 与 agent-api 手写 schema 双写同步。
- agent-api：模型字段、策略解析、组共享供给/复用/清理、成员覆盖、提示词、读模型、迁移、MCP 工具参数与回执。
- agent-web：建组对话框、详情页头部、Worktrees 页签、归档/删除弹窗、成员行卡片、GraphQL 文档/类型/codegen。
- 领域模型核对（无新增事实时在 PR 描述标注「已核对，无回写」）。
- 测试：agent-api 单测、agent-web unit + browser、`tests/api` 新增独立 spec、1 条精简 E2E 黄金路径。

### 1.3 不在范围

（承接提案 §1.3 与 PRD §5.2）

- 工作组策略的运行期修改与成员目录迁移（仅创建时冻结；变更策略 = 新建工作组）。
- Worktree 内自动合并/冲突消解、跨 Worktree 代码同步。
- 会话创建/删除语义变更（只复用既有 `existingWorktreePath` 与「`worktreeBranch` 才是所有权」口径）。
- 控制器侧协议新增（仅复用 `git:worktree:add` / `git:worktree:remove` / `fs:remove-dir`）。
- 工作流节点 Worktree、个人会话 Worktree 的策略变更。
- 运行期销毁组共享副本后的按需重建（已裁决为不做，见 D4）。
- 平台主动探测磁盘（外部手工删除按持久化状态展示，用户归档后执行一次幂等销毁收敛）。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动（理由见 §3.2 / §3.3）。
- 历史工作组数据的目录迁移或 worktree 重建（040 只补缺失字段）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与纯函数<br/>workgroup.graphql 增量 + 手写 schema<br/>worktree-mode 纯函数 T-WGWTM1~3 先红<br/>agent-web GraphQL 文档 + codegen]
    P1[Phase 1 数据模型与迁移<br/>Workgroup/Member 字段<br/>043 回填迁移 + T-MIG43 先红]
    P2[Phase 2 供给能力抽取<br/>worktree-provisioner + session.ts 接入<br/>T-WGWTM4~6 先红]
    P3[Phase 3 建组与成员覆盖<br/>createGroupCore / startMemberSession / createMember<br/>提示词三套 + T-WGWTM7~12 先红]
    P4[Phase 4 清理编排<br/>shared 读模型/销毁 + 批量 + 租约<br/>T-WGWTM13~18 先红]
    P5[Phase 5 GraphQL/MCP 暴露<br/>resolver/schema + tool definitions<br/>T-WGWTM19~21 先红]
    P6[Phase 6 agent-web<br/>三选一 + 页签 + 归档弹窗 + 成员卡片<br/>T-WGWTM-WEB* / *B 先红]
    P7[Phase 7 QA 收口<br/>API-WGWTM* + E2E-WGWTM1<br/>领域模型核对 + 全量回归]

    P0 --> P1
    P0 --> P2
    P1 --> P3
    P2 --> P3
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P6 --> P7
```

- **契约先行（Phase 0）**：先改 `contracts/workgroup.graphql` 与 `graphql/schemas/workgroup.ts`，再跑 `pnpm --dir apps/agent-web run graphql:codegen`；`graphql:check` + `tsc -b` 为硬门禁。契约未落地前不写后端 resolver（避免双写漂移）。
- **Phase 1 / Phase 2 可并行**：模型字段与迁移、供给抽取彼此无依赖。迁移必须在 agent-api 发布前完成（启动自检自动执行）。
- **Phase 3 依赖 Phase 1 + 2**：建组/成员覆盖需要模型字段与供给模块。
- **Phase 4 依赖 Phase 3**：清理需要组级快照与成员 `worktreeScope` 物化结果。
- **Phase 5 依赖 Phase 3 + 4**：resolver 只做薄的参数透传与视图映射。
- **Phase 6 依赖 Phase 0 + 5**：前端 codegen 依赖契约，运行依赖后端新字段。
- **发布顺序**（§7.1）：**agent-api → agent-web**。新前端依赖新查询 `workgroupSharedWorktree` 与 `worktreeMode` 字段；旧前端在新后端下仍按 `initNewWorktree` 兼容镜像工作。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workgroup.graphql` | 修改 | ① 新增枚举 `WorktreeMode`（`NONE`/`GROUP_SHARED`/`PER_MEMBER`）、`WorkgroupMemberWorktreeMode`（`INHERIT`/`ISOLATED`/`WORKSPACE`）、`WorkgroupWorktreeScope`（`GROUP_SHARED`/`MEMBER_ISOLATED`）；② `Workgroup` 增 `worktreeMode: WorktreeMode!`、`worktreePath: String`、`worktreeBranch: String`、`worktreeCleanupState: WorkgroupWorktreeCleanupState!`、`worktreeCleanupError: String`、`worktreeCleanupAttemptedAt: String`、`worktreeRemovedAt: String`；`initNewWorktree: Boolean!` 保留为兼容镜像（= `worktreeMode === PER_MEMBER`）；③ `WorkgroupMember` 增 `worktreeMode: WorkgroupMemberWorktreeMode!`、`worktreeScope: WorkgroupWorktreeScope`、`worktreePath: String`、`worktreeBranch: String`；④ `WorkgroupWorktree` 增 `activeSessionCount: Int!`（既有字段与可空性全不变）；⑤ 新增 `WorkgroupSharedWorktree`（路径/分支/activeSessionCount/四态清理字段）与 `WorkgroupSharedWorktreeDestroyResult`（`success/skipped/rejected/error`，**无 id/memberSlug**）；⑥ `WorkgroupWorktreeDestroyResult` 增 `shared: WorkgroupSharedWorktreeDestroyResult`（可空；null = 本次未涉及共享行）；⑦ `CreateWorkgroupInput` 增 `worktreeMode: WorktreeMode`，并把 `initNewWorktree` 由 `Boolean = true` 改为 `Boolean`（**移除 GraphQL 默认值**，由服务层解析缺省，见 D1）；⑧ Query 增 `workgroupSharedWorktree(id: ID!): WorkgroupSharedWorktree`；Mutation 增 `destroyWorkgroupSharedWorktree(id: ID!): WorkgroupSharedWorktreeDestroyResult!` | 提案 §3.1；PR 评审 P1-3 |
| `contracts/workgroup.graphql` | 修改（注释） | 修正 `WorkgroupSharedWorktreeDestroyResult.rejected` 注释：**仅表示路径越界**（`WORKTREE_PATH_INVALID`）；`ACTIVE` 组单行调用直接抛 `INVALID_STATE`（`success/skipped/rejected` 均不返回），批量入口则计入 `skipped`；不沿用旧注释「ACTIVE 组单行清理被拒」。 | PR #789 复审非阻塞备注 |
| `contracts/workgroup.graphql` | 修改 | 顶部变更说明追加 Issue #760 增量清单与错误口径；明确 `workgroupWorktrees` 行集合收敛为「非 HUMAN 且 `worktreeScope='MEMBER_ISOLATED'`（含已销毁成员）」，组共享成员与组级副本不混入该列表。 | 提案 §3.1、§5.5 |
| `contracts/*.graphql`（除 workgroup） | **零改动** | 本需求不触达 session / workflow / home / workspace 等契约；`Session.workgroupInstanceId/workgroupMemberId` 仅被清理查询使用，字段既有。 | 提案 §3.1 |
| `apps/agent-web/codegen.ts` | **零改动** | 自动加载全部非 `admin-*` 契约，新增类型自动纳入。 | frontend-rules L1 |

契约细则（实现期必须逐条满足）：

- `worktreeMode` 优先；仅给 `initNewWorktree` 时 `true → PER_MEMBER`、`false → NONE`；两者同时给出且映射冲突 → `INVALID_PARAMS`（文案含「worktreeMode 与 initNewWorktree 不能同时指定且语义冲突」）；都不给 → `PER_MEMBER`（与现状一致）。
- `Workgroup.initNewWorktree` 只读派生，不成为独立事实源。
- `destroyWorkgroupWorktree(id, memberId)` 单行口径：`memberId` 无法解析为本组成员（含误传组 id / 共享行 id）→ `NOT_FOUND`；解析到成员但为 `HUMAN` 或 `worktreeScope !== 'MEMBER_ISOLATED'` → `INVALID_PARAMS`，零副作用。
- `destroyWorkgroupSharedWorktree(id)`：组 `ACTIVE` → `INVALID_STATE`；`ARCHIVED`/软删流程允许；无组级副本 / `REMOVED` / `PENDING` 租约内 → `skipped`；路径越界 → `rejected=true` 且状态不变。
- `destroyWorkgroupWorktrees(id)`：组共享行优先（仅组非 `ACTIVE` 时参与，否则 `skipped`）+ 成员独立行；`results` 仍只承载成员逐项结果，共享结果写 `shared`；四个统计数包含共享项。
- 输出变更均为新增可空字段/新类型，不改既有非空字段，无 Breaking Change。

### 3.2 backend

#### agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/workgroup.ts` | 修改 | ① 导出 `WORKTREE_MODES = ['NONE','GROUP_SHARED','PER_MEMBER']` 与类型；② `workgroupSchema` 增 `worktreeMode`（String，enum，新写入必填；存量 null）、`worktreePath`、`worktreeBranch`、`worktreeCleanupState`（enum 复用四态，默认 `NONE`）、`worktreeCleanupError`、`worktreeCleanupAttemptedAt`、`worktreeRemovedAt`；③ 保留 `agentConfig.initNewWorktree` 作为兼容镜像并补注释「恒等于 worktreeMode === PER_MEMBER」；④ 不新增索引。 | 提案 §4.1；F1/F2 |
| `servers/agent-api/src/models/workgroup-member.ts` | 修改 | ① 导出 `WORKGROUP_MEMBER_WORKTREE_MODES = ['INHERIT','ISOLATED','WORKSPACE']` 与 `WORKGROUP_WORKTREE_SCOPES = ['GROUP_SHARED','MEMBER_ISOLATED']`；② 增 `worktreeMode`（默认 `INHERIT`）与 `worktreeScope`（默认 null）；③ 既有 `worktreePath/worktreeBranch/worktreeCleanup*` 保留；④ 不新增索引（沿用 `unique(workgroupId, slug)`、`(workgroupId, state)`）。 | 提案 §4.1；F3/F4 |
| `servers/agent-api/src/services/workgroup/worktree-mode.ts` | 新增 | 策略解析单一来源（纯函数）：`resolveGroupWorktreeMode({ worktreeMode, initNewWorktree })`（冲突抛 `WorkgroupError('INVALID_PARAMS', ...)`，缺省 `PER_MEMBER`）、`deriveGroupWorktreeMode(doc)`（存量按 `agentConfig.initNewWorktree === false ? NONE : PER_MEMBER`）、`mirrorInitNewWorktree(mode)`、`resolveMemberWorktreeScope(groupMode, memberMode)`（返回 `GROUP_SHARED` / `MEMBER_ISOLATED` / null）、`deriveMemberWorktreeScope(member)`（缺失时按 `worktreeBranch ? MEMBER_ISOLATED : worktreePath ? GROUP_SHARED : null`）。所有调用点只准调用此模块，禁止各自判断。 | 提案 §3.2、§4.1、§5.1；D2/D3 |
| `servers/agent-api/src/services/workgroup/worktree-mode.test.ts` | 新增 | T-WGWTM1~3（先红）：三态解析矩阵、冲突/缺省/兼容映射、成员范围矩阵、存量派生、非法值错误文案包含允许集合。 | TDD §4.1 |
| `servers/agent-api/src/services/worktree-provisioner.ts` | 新增 | 抽取不依附会话的 Worktree 供给能力：`provisionWorktree({ controllerId, controller, workspace, branchSuffix, worktreeCommitter })` 发布 `git:worktree:add`（命令字段与现状一致）→ 轮询回执（500ms × 20）→ 返回 `{ worktreePath, worktreeBranch }`；返回前 `expandTildeWith(path, controller.homeDir)` 绝对化，若仍含 `~/` 则抛错引导配置绝对路径；`rollbackProvisionedWorktree(...)` 按 `git:worktree:remove{force:true}` → `fs:remove-dir` 做 best-effort 回滚（失败仅告警）。命名口径复用 `sanitizeWorkspaceName` + `generateWorktreeSuffix`。 | 提案 §5.2；PR 评审 P1-4；F5/F6 |
| `servers/agent-api/src/services/worktree-provisioner.test.ts` | 新增 | T-WGWTM4~6（先红）：成功回执路径/分支、`~` 展开与未上报 `homeDir` 的明确报错、命令失败/超时归一、提交人透传、回滚命令链（git 失败回退 fs）。 | TDD §4.1 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `existingWorktreePath` 校验（当前 F7）统一 `expandTildeWith(input.existingWorktreePath, controller.homeDir)` 后再 `normalizeForCompare`，与 `worktree-cleanup.ts` 同源；② 新建 Worktree 分支改用 `worktreeProvisioner.provisionWorktree(...)`（保留 `enableWorktree` 语义、`worktreeCommitter` 解析与 `syncWorktreeCoAuthor`）；③ **不改变**会话记录口径：复用只写 `worktreePath`、不写 `worktreeBranch`；新建同时写两者；删除会话仍仅当两者同时存在才移除。 | 提案 §5.2；PR 评审 P1-4；F7/F8 |
| `servers/agent-api/src/services/session.test.ts` | 修改 | 回填既有 worktree 用例：`existingWorktreePath` 为 `~` 形态时可通过校验；新供给模块 mock 下 `git:worktree:add` 命令与回执行为逐字不变；复用不写 `worktreeBranch`、删除不删共享目录的既有断言零回归。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | ① `WorkgroupView` / `WorkgroupMemberView` 增 `worktreeMode/worktreeScope/worktreePath/worktreeBranch` 与组级 Worktree 快照/清理字段；`mapMember` / `get` 按派生函数映射（存量兼容）；② `createGroupCore` 入参扩 `worktreeMode`：`GROUP_SHARED` 在建 `Workgroup` 行**之前**调用供给模块（suffix = `<组名净化>/group-shared`；`worktreeCommitter` 经 `commitSettingsService.resolveWorktreeCommitter(userId)` 解析，失败降级 null，与会话创建同口径），成功后写入组行 `worktreePath/worktreeBranch/worktreeCleanupState=NONE`；`Workgroup.create` 失败时 best-effort 回滚已建副本（`WORKGROUP_CREATE_FAILED`，不留 DB 行）；③ `create`（MCP）解析 `worktree_mode`，缺省 `PER_MEMBER`；`createByUser` 用 `resolveGroupWorktreeMode` 解析 `worktreeMode/initNewWorktree`，写 `agentConfig.initNewWorktree = mirror`；④ `startMemberSession` 按成员生效范围驱动：`GROUP_SHARED` → 校验组副本非 `REMOVED` 且路径存在（否则 `INVALID_STATE`）→ `existingWorktreePath` 复用并回写 `worktreeScope/worktreePath`、`worktreeBranch=null`；`MEMBER_ISOLATED` → `enableWorktree=true` + 既有 suffix，回写 scope/path/branch；null → 不建副本并清空三者；⑤ `createMember` 增 `worktreeMode` 入参：校验取值 → 取组模式 → 解析 scope → 跨模式重试防孤儿（已有 `MEMBER_ISOLATED` 且 `worktreePath` 非空时禁止切到 `WORKSPACE`/`GROUP_SHARED`，抛 `INVALID_PARAMS`）→ 冻结成员 `worktreeMode` → 按 scope 生成提示词；⑥ 恢复钩子（F9）查询成员时带 `worktreeScope` 并传给 `buildRecoveryPrompt`；⑦ `archiveGroup` 先收敛成员/组状态，再调用新的组优先清理；`get` 对 `initNewWorktree` 继续输出兼容镜像。 | 提案 §5.2~§5.5；F9~F13 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | 新增 T-WGWTM7~12（先红后绿）：三态建组、组共享只建一份且编排者复用、成员覆盖矩阵、跨模式重试拒绝、组副本不再可建时的错误、归档后成员态收敛。既有建组/成员/归档用例回填新增字段断言零回归。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.ts` | 修改 | ① `WorkgroupWorktreeView` 增 `activeSessionCount`（成员行 = `sessionId` 对应会话状态非 `ended/removed` 时 1，否则 0）；`listWorkgroupWorktrees` 候选收敛为 `worktreeScope === MEMBER_ISOLATED && worktreePath 非空`（存量按派生函数），`GROUP_SHARED` 成员不生成可清理行；② 新增 `WorkgroupSharedWorktreeView`、`getSharedWorktree(userId, workgroupId)`（仅 `GROUP_SHARED` 有值；清理后保留 `REMOVED` 快照，非组共享/无记录返回 null）、`destroySharedWorktree(userId, workgroupId)`（ACTIVE 抛 `INVALID_STATE`；无副本/`REMOVED`/`PENDING` 租约内 `skipped`；路径越界 `rejected`；组级 CAS + 先关引用会话后删目录）；③ `destroyMemberWorktree` 增 `worktreeScope !== MEMBER_ISOLATED` → `INVALID_PARAMS`（零副作用）；④ `destroyGroupWorktrees` 组共享优先、再成员并发 ≤2；`results` 仅成员，`shared` 单独返回；统计含共享项；单成员入口 `shared=null`；无成员候选但存在共享行时也必须处理；⑤ 成员级与组级共用 2 分钟 `PENDING` 租约：`attemptedAt` 超时允许 CAS 重新抢占，未超时 `skipped`；⑥ 共享 `activeSessionCount` 限定工作组内、按归一化路径匹配、状态非 `ended/removed`。 | 提案 §3.1、§5.5；PR 评审 P1-5；F14~F17 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.test.ts` | 修改 | 新增 T-WGWTM13~18（先红）：组共享读模型/ACTIVE 拒绝/归档后销毁/路径越界/离线 FAILED 重试/租约自愈/批量统计与顺序/成员共享行拒绝/`activeSessionCount`。既有成员清理断言回填 `activeSessionCount` 与 scope 过滤。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.ts` | 修改 | 用「生效范围」替换 `initNewWorktree` 布尔：`GROUP_SHARED` / `MEMBER_ISOLATED` / `null` 三套协作约定；`buildOrchestratorPrompt` 按组模式选择；`buildMemberPrompt` 按成员 scope 选择，并在 `worktreeMode !== INHERIT` 时追加覆盖声明（实际工作目录类型 + 风险提示）；`buildRecoveryPrompt(scope?)` 增加「按当前工作目录类型继续」。 | 提案 §5.6；F18 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.test.ts` | 修改 | 三套文案互斥、覆盖声明、恢复提示、共享模式不再出现「每个角色有自己的 Worktree」等错误描述。 | TDD §4.1 |
| `servers/agent-api/src/services/workgroup/platform-servers.ts` | 修改 | `workgroup_create` 增可选 `worktree_mode`（enum 三值，缺省 `PER_MEMBER`，非法值由服务层返回 `INVALID_PARAMS` 并回带允许集合）；`role_create` 增可选 `worktree_mode`（`INHERIT`/`ISOLATED`/`WORKSPACE`）。工具描述同步。 | 提案 §3.2；F19 |
| `servers/agent-api/src/services/workgroup/tool-handlers.ts` | 修改 | `workgroup_create` 透传 `args.worktree_mode`；非法值由 `service.create` 抛出带允许集合的 `INVALID_PARAMS`。 | 提案 §3.2 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.ts` | 修改 | `role_create` 透传 `args.worktree_mode`；回执增 `worktree_mode` 与 `worktree_scope`（MCP wire snake_case；`GROUP_SHARED` / `MEMBER_ISOLATED` / null）。 | 提案 §3.2、§3.3；F20 |
| `servers/agent-api/src/services/workgroup/orchestrator-tools.test.ts` | 修改 | 新参数缺省/透传/非法值/回执字段；既有 `agent_config` 回显零回归。 | TDD §4.1 |
| `servers/agent-api/src/graphql/schemas/workgroup.ts` | 修改 | 与 `contracts/workgroup.graphql` 逐字段双写：三枚举、Workgroup/Member 增量字段、`activeSessionCount`、`WorkgroupSharedWorktree`、`WorkgroupSharedWorktreeDestroyResult`、`shared`、`CreateWorkgroupInput.worktreeMode`（`initNewWorktree` 去掉默认值）、新 Query/Mutation。 | 提案 §3.1；F21 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | `COMPARED_DEFINITIONS` 增三个新枚举、`WorkgroupSharedWorktree`、`WorkgroupSharedWorktreeDestroyResult`；`CreateWorkgroupInput` 断言改为 `worktreeMode` 存在且 `initNewWorktree: Boolean` **无默认值**；新增 `workgroupSharedWorktree` / `destroyWorkgroupSharedWorktree` 双写断言。 | TDD §4.1；F22 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | ① `createWorkgroup` 解析并透传 `worktreeMode`（`initNewWorktree` 保持 `null` 语义）；② Query 增 `workgroupSharedWorktree` → `getSharedWorktree`；③ Mutation 增 `destroyWorkgroupSharedWorktree` → `destroySharedWorktree`；④ 既有成员销毁/批量继续透传。 | 提案 §3.1；F23 |
| `servers/agent-api/src/graphql/resolvers/workgroup.test.ts` | 修改 | 新查询/变更的参数透传、错误文案、`workspace 只读` 拦截；既有 resolver 用例零回归。 | TDD §4.1 |
| `servers/agent-api/src/migrations/043-workgroup-worktree-modes.ts` | 新增 | 幂等回填：① `workgroups` 中 `worktreeMode` 缺失 → 按 `agentConfig.initNewWorktree === false ? NONE : PER_MEMBER` 回填，并把 `agentConfig.initNewWorktree` 置为镜像；② `workgroupmembers` 中 `worktreeMode` 缺失 → `INHERIT`，`worktreeScope` 缺失（非 HUMAN）→ 按 `worktreeBranch ? MEMBER_ISOLATED : worktreePath ? GROUP_SHARED : null` 回填；③ 只补缺失字段，按缺失过滤，重复执行零变化；失败仅告警不阻塞启动。 | 提案 §4.1；F24 |
| `servers/agent-api/src/migrations/043-workgroup-worktree-modes.test.ts` | 新增 | T-MIG43：两类存量组合（true/false）、成员三形态（branch/path/none）、HUMAN 跳过、重复执行幂等、失败不抛出。 | TDD §4.1 |
| `servers/agent-api/src/index.ts` | 修改 | import `migration043WorkgroupWorktreeModes` 并追加到 `runMigrations` 列表（`migration039` 之后）。 | F25 |

**无需改动但需核对**：

- `servers/agent-api/src/services/workgroup/errors.ts`：不新增错误码，复用既有 `INVALID_PARAMS/INVALID_STATE/NOT_FOUND/WORKTREE_PATH_INVALID/WORKGROUP_CREATE_FAILED`。
- `servers/agent-api/src/services/workgroup/member-status-sync.ts`：归档后成员已 `DESTROYED`，不会回写 `FAILED`；清理关闭会话只改 `session:status`，保持既有逻辑（§3.2 `service.ts` 归档顺序保证）。
- `servers/agent-api/src/services/workgroup/harness-capability.ts`：成员 harness 快照与 worktree 覆盖正交，保持现有校验顺序（先快照后 worktree）。

#### admin-api / controller-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 工作组为用户侧运行时数据，管理后台无读写面；不触达 admin-api 独占写集合。 |
| `servers/controller-api` | 零改动 | 仅透传既有 `session:command`（`git:worktree:add/remove`、`fs:remove-dir`），无新协议；本需求不修改控制器命令面。 |
| `servers/cloud-controller` | 零改动 | 与云主机/工作负载生命周期无关。 |
| `packages/agent-controller` | 零改动 | 控制器已实现既有 worktree 命令；本需求不新增 CLI 能力。 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | ① 类型增 `WorktreeMode`、`WorkgroupMemberWorktreeMode`、`WorkgroupWorktreeScope`；② `WorkgroupData` 增组级 Worktree 字段，`WorkgroupMemberData` 增覆盖/生效范围/路径/分支；③ `WorkgroupWorktreeData` 增 `activeSessionCount`；④ 新增 `WorkgroupSharedWorktreeData`、`WorkgroupSharedWorktreeDestroyResultData`，`WorkgroupWorktreeDestroyResultData` 增 `shared`；⑤ `CreateWorkgroupInputData` 增 `worktreeMode`（`initNewWorktree` 保留可选以兼容旧调用）；⑥ 新增 `GET_WORKGROUP_SHARED_WORKTREE`、`DESTROY_WORKGROUP_SHARED_WORKTREE`；Worktrees 页签在同一 operation 中同时查询两个根字段；⑦ 选择集补 `activeSessionCount`、`shared`。 | 提案 §5.7；F26/F27 |
| `apps/agent-web/src/graphql/__tests__/workgroup.test.ts` | 修改 | 新字段/新查询/新 mutation 选择集；既有字段零回归。 | TDD §4.1 |
| `apps/agent-web/src/lib/workgroup-worktree.ts` | 修改 | 新增纯函数：`worktreeModeLabel`（不建 / 组共享 / 每成员独立）、`memberWorktreeModeLabel`（跟随组默认 / 独立副本 / 直接工作区）、`worktreeScopeLabel`（组共享 / 成员独立 / 直接工作区）、`countDestroyableWorktrees(members, shared)`（仅 `NONE|FAILED`，排除 `REMOVED|PENDING`）；`worktreeDestroySummary` 增共享项合并（仍输出 destroyed/failed/skipped/rejected 总数）。 | 提案 §5.7；PR 评审 P1-5；D13 |
| `apps/agent-web/src/lib/__tests__/workgroup-worktree.test.ts` | 修改 | T-WGWTM-WEB1：三套标签、计数排除 `REMOVED/PENDING`、含共享行、空态计数 0、summary 合并。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 修改 | 删除 `initNewWorktree` 状态与复选框；新增 `worktreeMode` 状态（默认 `PER_MEMBER`）与 `radiogroup` 三选一；每项含标题 + 场景/风险说明；提交只传 `worktreeMode`（不传 `initNewWorktree`，避免与默认值冲突）；保留表单其余字段与错误展示。 | PRD 功能点 1；提案 §5.7；F28 |
| `apps/agent-web/src/components/workgroup/__tests__/CreateWorkgroupDialog.test.tsx` | 修改 | T-WGWTM-WEB2：三选项默认值/互斥、提交变量只含 `worktreeMode`、切换不影响其他字段、错误保留。 | TDD §4.1 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | 头部增策略徽标（`worktreeModeLabel`）；`GROUP_SHARED` 展示组级分支/路径（已清理给空态说明），`NONE`/`PER_MEMBER` 不展示组级路径；向 Worktrees 页签传 `worktreeMode` 与组状态。 | PRD 功能点 1/6；提案 §5.7；F29 |
| `apps/agent-web/src/components/workgroup/WorkgroupWorktreesTab.tsx` | 修改 | ① 同一查询同时取 `workgroupWorktrees` 与 `workgroupSharedWorktree`；② 顶部共享行（仅 `GROUP_SHARED`）：展示「组共享 · 引用 N 个活跃会话」、分支/路径、清理状态；ACTIVE 时销毁按钮禁用并提示「请先归档或删除工作组后清理共享副本」；ARCHIVED 时允许 `destroyWorkgroupSharedWorktree`；③ 成员行只来自后端 `MEMBER_ISOLATED` 行；④ 销毁共享行二次确认（未提交改动丢失）；⑤ 共享结果 `shared` 并入 toast；⑥ 空态按 `worktreeMode` 区分三种说明；⑦ 轮询条件含共享 `PENDING`。 | PRD 功能点 5；提案 §5.7；F30 |
| `apps/agent-web/src/components/workgroup/WorkgroupArchiveDialog.tsx` | 修改 | 同一查询同时取成员行与共享行；待销毁数量 = 成员 `cleanupState ∈ {NONE, FAILED}` + 共享行同口径；显式排除 `REMOVED`/`PENDING`；勾选文案「同时强制销毁 N 个 worktree」包含共享项；统计失败仍按 0 降级并保留警示。 | PRD 功能点 5；PR 评审 P1-5；F31 |
| `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` | 修改 | 成员卡增工作目录类型：`worktreeMode` 标签（跟随组默认/独立副本/直接工作区）+ 实际 scope 说明；`GROUP_SHARED` 且 `INHERIT` 显示「复用组共享副本」；无副本显示「直接使用项目工作区目录」；覆盖声明用 `text-xs` 语义 token。 | PRD 功能点 3；PR 评审 P2-2；F32 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupWorktreesTab.test.tsx` | 修改 | T-WGWTM-WEB3~5：共享行渲染/ACTIVE 禁用/归档后销毁/结果 `shared` 提示/空态三态/轮询含共享/成员行不重复。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupTabs.test.tsx` | 修改 | T-WGWTM-WEB6：成员卡工作目录类型与覆盖说明；归档提示不回归。 | TDD §4.1 |
| `apps/agent-web/src/pages/__tests__/WorkgroupPage.test.tsx` | 修改 | T-WGWTM-WEB7：头部策略徽标、组共享路径/空态、传给页签参数；既有 tab/归档/删除用例零回归。 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupArchiveDialog.test.tsx` | 新增/修改 | T-WGWTM-WEB8：计数排除 `REMOVED/PENDING`、含共享行、默认勾选、取消保留。 | TDD §4.1 |
| `apps/agent-web/src/**/__tests__/*.browser.test.tsx` | 新增/修改 | T-WGWTM-WEB-B1：375px 下三选一单选、共享行长路径/分支 `truncate` + `title`、页签/弹窗无横向溢出（`expectNoHorizontalOverflow`）、成员卡标签不溢出。 | frontend-testing-architecture §2 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 必须零错误。 | frontend-rules L1 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台工作组操作面与 agent-api；`admin-web` 无工作组页面，codegen 仅加载 `contracts/admin-*.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | 新增 `043-workgroup-worktree-modes`（agent-api 启动自检执行；只补字段、幂等、无索引变更）。 |
| 契约/代码生成 | `contracts/workgroup.graphql` 变更 → agent-api 手写 schema 双写 → `apps/agent-web` 再生成 `generated/*.ts`（L1 门禁）。 |
| 依赖 | 无新增 npm 依赖（纯函数、供给模块复用现有 Redis 命令通道）。 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新端口/新服务。 |
| 日志 | 供给模块使用 `component: 'workgroup-worktree-provision'`；清理沿用 `component: 'workgroup-worktree-cleanup'`。事件：`shared worktree provision started/succeeded/failed`、`shared worktree cleanup rollback`、`shared worktree destroy started/succeeded/failed/rejected`、`worktree cleanup lease reclaimed`。字段口径遵循 `contracts/observability.md`，错误进 `err`。 |
| 链路 | 无新增 span/事件；页签 5s 轮询与既有查询频率不变。 |
| 环境变量 | **无新增/无变更**（§7.4）。 |
| 发布顺序 | agent-api（含迁移）→ agent-web。 |
| 回滚 | 见 §7.2；迁移无破坏性，回滚代码可忽略新增字段。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/worktree-mode.test.ts` | 新增 | T-WGWTM1~3（纯函数解析矩阵/派生/错误） | 提案 §5.1 |
| `servers/agent-api/src/services/worktree-provisioner.test.ts` | 新增 | T-WGWTM4~6（供给/绝对路径/提交人/回滚） | 提案 §5.2 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | T-WGWTM7~12（三态建组/成员覆盖/防孤儿/归档收敛） | 提案 §5.3~§5.4 |
| `servers/agent-api/src/services/workgroup/worktree-cleanup.test.ts` | 修改 | T-WGWTM13~18（共享/成员清理、租约、批量、计数） | 提案 §5.5 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.test.ts` | 修改 | T-WGWTM19（三套提示词与覆盖声明） | 提案 §5.6 |
| `servers/agent-api/src/migrations/043-workgroup-worktree-modes.test.ts` | 新增 | T-MIG43（回填幂等/派生/跳过 HUMAN） | 提案 §4.1 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts`、`graphql/resolvers/workgroup.test.ts` | 修改 | T-WGWTM20~21（双写/resolver 透传） | 提案 §3.1 |
| `apps/agent-web/src/**/__tests__/*` | 新增/修改 | T-WGWTM-WEB1~8 与 T-WGWTM-WEB-B1（见 §5） | frontend-testing-architecture |
| `tests/api/src/agent-api/workgroup-worktree-modes.test.ts` | 新增 | API-WGWTM1~29，细则见独立 spec | 提案 §3/§5；F33 |
| `tests/e2e/src/workgroup-worktree-modes.spec.ts` | 新增 | E2E-WGWTM1（`isolated`，1 条黄金路径）：建组选组共享 → 编排者/成员复用共享目录 → 归档并销毁 → 页签收敛「已清理」；不扩 `@smoke`。 | PRD 功能点 1/2/5；frontend-testing-architecture §6 |
| 既有套件 | 回归 | `servers/agent-api` 全量单测、`apps/agent-web` unit+browser、`tests/api` 串行全量；重点 `workgroup-optimization.test.ts`、`workgroup.test.ts`、`worktree.test.ts`、`WorkgroupWorktreesTab.test.tsx`、`WorkgroupPage.test.tsx`、`CreateWorkgroupDialog.test.tsx` 零回归。 | common-rules Test Pitfalls |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261212-feat-workgroup-worktree-modes-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - 纯函数（T-WGWTM1~3）：组三态解析（给 `worktreeMode`、只给 `initNewWorktree`、都不给、冲突）；成员范围矩阵（3×3）；存量派生（组 true/false、成员 branch/path/none）；非法值回带允许集合。
  - 供给（T-WGWTM4~6）：成功回执、`worktreePath` 为 `~` 形态时展开、未上报 `homeDir` 时明确报错、命令失败/超时、`committer` 出现在 `git:worktree:add`、回滚先 git 后 fs。
  - 建组/成员（T-WGWTM7~12）：`GROUP_SHARED` 只发一次 `git:worktree:add`、编排者与 `INHERIT` 成员路径等于组路径且分支为空；`NONE` 不发命令；`PER_MEMBER` 沿用旧行为；成员 `ISOLATED/WORKSPACE/INHERIT` 组合；已有独立副本时切换策略被拒。
  - 清理（T-WGWTM13~18）：ACTIVE 单行抛错/批量 skipped；归档后组优先清理；路径越界 `rejected` 且状态不变；离线 FAILED 可重试；`PENDING` 超租约可抢占；批量统计含共享项；`GROUP_SHARED` 成员单行销毁 `INVALID_PARAMS`；`activeSessionCount` 实时统计。
  - 提示词（T-WGWTM19）：三套文案互斥、覆盖声明、恢复提示。
  - 迁移（T-MIG43）：两类存量组、三类成员、HUMAN 跳过、重复执行零变化。
  - 契约（T-WGWTM20）：三枚举/新类型/新查询/新 mutation 与手写 schema 逐字段一致；`initNewWorktree` 无默认值。
  - 前端（T-WGWTM-WEB1~8/B1）：标签/计数纯函数、三选一提交、共享行禁用/销毁、归档计数、成员卡类型、窄视口无溢出。
- **绿（最小实现）**：一次只满足当前测试（例如先让 `GROUP_SHARED` 建组通过，再补 `NONE`；先让 ACTIVE 拒绝通过，再补租约抢占）。
- **重构**：全绿后收敛单一来源——策略解析集中 `worktree-mode.ts`；供给/回滚集中 `worktree-provisioner.ts`；清理候选与租约集中 `worktree-cleanup.ts`；前端标签与计数集中 `lib/workgroup-worktree.ts`；提示词集中 `workgroup-prompts.ts`。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：
  - `WorkgroupView` / `WorkgroupMemberView` 增字段后回填 `service.test.ts` 与 API 既有 `WORKGROUP_FIELDS` 查询；
  - `session.ts` 改用供给模块后回填 `session.test.ts` 的 `git:worktree:add` 命令/回执断言；
  - `WorkgroupWorktree` 增 `activeSessionCount` 后回填前端 fixture 与既有 API worktree 查询；
  - 契约 `initNewWorktree` 去默认值后回填 `graphql/schemas/workgroup.test.ts` 的旧断言与 `tests/api` 中所有 `createWorkgroup` 入参（显式传 `initNewWorktree` 的存量用例仍有效）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

本计划**不新增/不修改** `docs/knowledges/domain`：上游节点已写入本次全部领域事实（C0 不变量 14~16、状态机、字段级明细）。实现期需**以代码为准**核对以下 6 条，发现不一致则在本分支回写：

1. `C0/00` 不变量 14：`worktreeMode` 为权威策略，`initNewWorktree` 仅兼容镜像；`NONE` / `GROUP_SHARED` / `PER_MEMBER` 的会话落点与成员覆盖矩阵 → 对应 `worktree-mode.ts` 与 `startMemberSession`（F10/F11）。
2. `C0/00` 不变量 14 + 15：组共享副本只随归档/删除清理，ACTIVE 禁止销毁，`REMOVED` 终态不重建 → 对应 `destroySharedWorktree` / `archiveGroup`（F14/F15）。
3. `C0/00` 不变量 15：清理顺序组优先、先停后删、路径守卫、2 分钟租约、`rejected` 仅越界 → 对应 `worktree-cleanup.ts`（F16/F17）。
4. `C0/00` 不变量 16：存量派生 `worktreeMode = initNewWorktree === false ? NONE : PER_MEMBER`、成员 scope 派生、只补缺失字段 → 对应 `040` 迁移（F24）。
5. `C0/01` Workgroup/WorkgroupMember 字段口径：组级四态清理字段、成员 `worktreeMode/worktreeScope`、`GROUP_SHARED` 成员分支恒 null → 对应模型与 `mapMember/get`（F1~F4/F12）。
6. `C0/01` 错误码表：`INVALID_PARAMS`（非法 `worktree_mode`/冲突/成员非 MEMBER_ISOLATED/跨模式重试）、`INVALID_STATE`（ACTIVE 销毁共享/组副本 REMOVED 后建成员）、`NOT_FOUND`（memberId 不可解析）→ 对应 `errors.ts` 与 resolver/tool 错误文案（F21/F23）。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若实现严格按上述口径落地且无偏差，则领域模型保持零 diff（在 PR 描述中说明「已核对，无回写」）。

## 5. 测试矩阵

> 命名空间 **WGWTM**（Workgroup Worktree Modes）：`T-WGWTM*` 单测/组件测试、`T-WGWTM-WEB*` 前端、`T-WGWTM-WEB-B*` 真实浏览器、`API-WGWTM*` API 集成、`T-MIG43` 迁移、`E2E-WGWTM1` E2E；全仓检索 `WGWTM` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit 纯函数 | T-WGWTM1 | 组三态解析 | `worktreeMode` 优先；`initNewWorktree true/false` 映射；都不给 → `PER_MEMBER`；冲突 → `INVALID_PARAMS` 且文案含允许值；非法值 → 回带三值 |
| unit 纯函数 | T-WGWTM2 | 成员范围矩阵（3×3） | `NONE`：INHERIT/WORKSPACE → null、ISOLATED → MEMBER_ISOLATED；`GROUP_SHARED`：INHERIT → GROUP_SHARED、ISOLATED → MEMBER_ISOLATED、WORKSPACE → null；`PER_MEMBER`：INHERIT/ISOLATED → MEMBER_ISOLATED、WORKSPACE → null |
| unit 纯函数 | T-WGWTM3 | 存量派生 | 组 `initNewWorktree` true/false/null；成员 branch/path/none；`initNewWorktree` 镜像恒等于 `mode === PER_MEMBER` |
| unit（agent-api） | T-WGWTM4 | 供给成功 | `git:worktree:add` 命令含 repoPath/worktreePath/branch/committer；回执路径/分支返回；分支命名 `<ws>/<suffix>-<unique>` |
| unit（agent-api） | T-WGWTM5 | 路径绝对化 | `~` + homeDir → 绝对路径；无 homeDir 且含 `~` → 明确报错；`..` 穿越归一后不得绕过 scope |
| unit（agent-api） | T-WGWTM6 | 失败与回滚 | 回执 `success:false` / 超时 → 错误归一；回滚先 `git:worktree:remove{force}` 后 `fs:remove-dir`；回滚失败仅 warn |
| unit（agent-api） | T-WGWTM7 | 三态建组 | `NONE` 无 `git:worktree:add`、组 `initNewWorktree=false`；`GROUP_SHARED` 恰一次、组字段写入、编排者复用；`PER_MEMBER` 沿用旧行为 |
| unit（agent-api） | T-WGWTM8 | 组共享复用 | 编排者/INHERIT 成员 `existingWorktreePath=组路径`；会话 `worktreeBranch=null`；成员行 scope/path 回写、branch null |
| unit（agent-api） | T-WGWTM9 | 成员覆盖 | `GROUP_SHARED` + ISOLATED 额外建副本；WORKSPACE 不建；`NONE` + ISOLATED 建；`PER_MEMBER` + WORKSPACE 不建；非法值 `INVALID_PARAMS` 不落行 |
| unit（agent-api） | T-WGWTM10 | 防孤儿重试 | 已有 `MEMBER_ISOLATED` 且路径非空 → 切 `WORKSPACE`/`GROUP_SHARED` 抛 `INVALID_PARAMS`；原路径/状态不变；同 scope 重试允许 |
| unit（agent-api） | T-WGWTM11 | 组副本终态 | 组副本 `REMOVED` 后 `GROUP_SHARED` 成员创建 → `INVALID_STATE`；不建指向已删目录的会话 |
| unit（agent-api） | T-WGWTM12 | 归档收敛 | 归档先关会话/成员 DESTROYED/组 ARCHIVED，再组优先清理；清理失败不回滚归档 |
| unit（agent-api） | T-WGWTM13 | 共享读模型 | 仅 `GROUP_SHARED` 返回行；`REMOVED` 后保留快照；`NONE/PER_MEMBER` 返回 null；无记录 null |
| unit（agent-api） | T-WGWTM14 | ACTIVE 拒绝 | 单行 `INVALID_STATE`、状态不变；批量 `skipped`、`shared.skipped=true`；成员行不受影响 |
| unit（agent-api） | T-WGWTM15 | 共享销毁 | 路径越界 → `rejected=true` 状态不变；离线 → FAILED + error；重试成功 → REMOVED；第二次 skipped |
| unit（agent-api） | T-WGWTM16 | 租约自愈 | `PENDING` 且 attemptedAt 现在 → skipped；attemptedAt 3 分钟前 → CAS 抢占并按正常流程；成员级同口径 |
| unit（agent-api） | T-WGWTM17 | 批量统计/顺序 | 共享先于成员；`results` 仅成员；`shared` 单独；四统计含共享；无成员但有共享也执行 |
| unit（agent-api） | T-WGWTM18 | 成员清理归属 | `GROUP_SHARED` 成员单行 → `INVALID_PARAMS` 零副作用；HUMAN → `INVALID_PARAMS`；不存在的 memberId → `NOT_FOUND`；`MEMBER_ISOLATED` 正常先停后删 |
| unit（agent-api） | T-WGWTM19 | 提示词 | 三套文案互斥；共享组不出现「每个角色有独立 Worktree」；覆盖声明；恢复提示按 scope |
| unit（agent-api） | T-WGWTM20 | 契约双写 | 三枚举/新类型/新查询/新 mutation；`initNewWorktree` 无默认值；`shared` 可空 |
| unit（agent-api） | T-WGWTM21 | resolver 透传 | `createWorkgroup` 传 `worktreeMode`；`workgroupSharedWorktree`/`destroyWorkgroupSharedWorktree` 映射；只读工作区拒绝 |
| unit 迁移 | T-MIG43 | 043 回填 | 组 true→PER_MEMBER/false→NONE + 镜像；成员 branch→MEMBER_ISOLATED/path→GROUP_SHARED/none→null；HUMAN 跳过；重复执行零变化 |
| 前端 unit | T-WGWTM-WEB1 | 标签/计数纯函数 | 三套标签；计数只含 NONE/FAILED；共享行计入；summary 合并 |
| 前端 unit | T-WGWTM-WEB2 | CreateWorkgroupDialog | 默认 PER_MEMBER；三选一互斥；提交仅 `worktreeMode`；风险说明；错误保留 |
| 前端 unit | T-WGWTM-WEB3 | Worktrees 共享行 | 仅 GROUP_SHARED 渲染；活跃会话数；ACTIVE 禁用 + 提示；归档后可销毁 |
| 前端 unit | T-WGWTM-WEB4 | Worktrees 结果/轮询 | `shared` 结果提示；共享 PENDING 触发轮询；成员行不重复；三态空态 |
| 前端 unit | T-WGWTM-WEB5 | Worktrees 确认 | 共享行二次确认；成员行沿用；取消不提交 |
| 前端 unit | T-WGWTM-WEB6 | Dashboard 成员卡 | 跟随/独立/直接工作区标签；共享复用说明；无副本说明 |
| 前端 unit | T-WGWTM-WEB7 | WorkgroupPage 头部 | 策略徽标；共享分支/路径；已清理空态；页签参数 |
| 前端 unit | T-WGWTM-WEB8 | ArchiveDialog 计数 | 排除 REMOVED/PENDING；含共享行；默认勾选；统计失败降级 |
| browser（L2） | T-WGWTM-WEB-B1 | 窄视口 | 375px 三选一、长路径/分支、页签/弹窗/成员卡无横向溢出 |
| API 集成 | API-WGWTM1~29 | 见独立 spec | [[20261212-feat-workgroup-worktree-modes-api-spec.md]] §4 |
| E2E | E2E-WGWTM1 | 跨服务黄金路径 | 选组共享建组 → 共享目录 → 成员复用 → 归档并销毁 → REMOVED（`isolated`；≤1 条，不扩 `@smoke`） |
| 回归 | 既有全量 | 零回归 | `tests/api` 串行全量；`workgroup.test.ts`/`workgroup-optimization.test.ts`/`worktree.test.ts` 既有断言；前端 Workgroup 全套；`session.test.ts` worktree 用例 |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与执行顺序。

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `workgroups.worktreeMode` | agent-api 唯一写方 | 不存在 | `NONE`/`GROUP_SHARED`/`PER_MEMBER`；新写入必填，存量 null 派生 | 043 回填 |
| `workgroups.agentConfig.initNewWorktree` | agent-api | 既有 Boolean（默认 true） | 兼容镜像，恒 `worktreeMode === PER_MEMBER` | 043 回填为镜像 |
| `workgroups.worktreePath/worktreeBranch` | agent-api | 不存在 | 仅 `GROUP_SHARED`；清理后保留快照 | 无（新字段） |
| `workgroups.worktreeCleanupState/Error/AttemptedAt/RemovedAt` | agent-api | 不存在 | 组级四态清理；与成员级同语义 | 无（新字段，默认 NONE） |
| `workgroupmembers.worktreeMode` | agent-api | 不存在 | `INHERIT`/`ISOLATED`/`WORKSPACE`；默认 `INHERIT`；HUMAN 不适用 | 043 回填 `INHERIT` |
| `workgroupmembers.worktreeScope` | agent-api | 不存在 | `GROUP_SHARED`/`MEMBER_ISOLATED`/null；启动会话时冻结 | 040 按派生回填 |
| `workgroupmembers.worktreePath/worktreeBranch` | agent-api | 既有 | `GROUP_SHARED` 时 path=组路径、branch=null；`MEMBER_ISOLATED` 时两者均有；不持副本时 null | 无（语义扩展） |
| `workgroupmembers.worktreeCleanup*` | agent-api | 既有 | 候选口径收敛为 `MEMBER_ISOLATED && path` | 无（语义收敛） |

**执行顺序**：

1. Phase 0：改契约与手写 schema → `pnpm --dir apps/agent-web run graphql:codegen`（生成物同提交）→ `graphql:check` + `tsc -b`。
2. Phase 1：模型字段 → 043 迁移 + 单测 → `index.ts` 注册。迁移在 agent-api 启动时自动执行；**必须先于新代码读取派生字段上线**（同一次发布内完成）。
3. Phase 2/3/4/5：供给、编排、清理、GraphQL/MCP 依次落地（无额外迁移）。
4. Phase 6：前端 codegen 后实现页面（无迁移）。
5. Phase 7：API 集成/E2E；领域模型 6 条口径核对；无回写则在 PR 描述标注「已核对，无回写」。

**迁移安全**：

- 040 只 `$set` 缺失字段，不覆盖已存在值；按缺失过滤，重复执行零变化。
- 不新增/删除索引，不存在索引冲突或 `drop` 风险。
- 迁移失败只 `logger.error` 并继续启动（沿用 runner 口径），旧数据仍可按派生函数读取（不依赖迁移成功）。
- 回滚代码可忽略新增字段；`worktreeMode` 缺失时派生逻辑仍按 `initNewWorktree` 解释，保证向后兼容。

## 7. 上线单

### 7.1 发布步骤

1. **前置门禁**：
   - `pnpm --dir apps/agent-web run graphql:check`
   - `pnpm --dir apps/agent-web run build`（`tsc -b`）
   - `pnpm --dir apps/agent-web run lint`
   - `pnpm --dir apps/agent-web test`
   - `pnpm --dir servers/agent-api test`
   - `pnpm --dir servers/agent-api run build`
   - `tests/api` 串行全量通过（含新增 `workgroup-worktree-modes.test.ts`）
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-api**：模型字段 + 043 迁移 + 供给/编排/清理/GraphQL/MCP。旧前端只读 `initNewWorktree`，由兼容镜像保持旧行为；旧前端不会发送 `worktreeMode`，因此不会创建 `GROUP_SHARED` 组。
   2. **agent-web**：三选一与分类页签。依赖同版本 agent-api 返回 `worktreeMode` 与 `workgroupSharedWorktree`；前端后发。
3. **无灰度开关**：策略为创建时冻结，无运行期开关；如前端异常按 §7.2 回退。
4. **验证冒烟**（真实环境）：
   1. 新建工作组：三选一出现，默认「每个成员独立 Worktree」；分别以三种模式建组。
   2. `NONE`：组详情头部显示「不建 Worktree」，Worktrees 页签空态；成员会话工作目录为项目工作区。
   3. `GROUP_SHARED`：仅新增一份组级副本；编排者与默认成员会话路径等于组级路径；Worktrees 页签一行「工作组共享 · 引用 N 个活跃会话」。
   4. 编排者 `role_create` 指定「独立副本」→ 新成员拥有独立分支/目录；指定「直接工作区」→ 不建副本且页签无该成员行；提示词声明生效范围。
   5. ACTIVE 组共享行销毁按钮禁用；归档并勾选清理 → 成员 DESTROYED、组 ARCHIVED、共享目录删除、状态 REMOVED；再次销毁幂等 skipped。
   6. 归档弹窗计数不含已清理项；成员行与共享行数量合计正确。
   7. 存量工作组：原独立模式仍每成员独立；原共享主目录模式仍不建 Worktree；清理入口与归档行为不变。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-api（与发布相反；前端先退即可恢复旧交互）。
- **交叉兼容**：
  - 旧 agent-web + 新 agent-api：旧前端只传 `initNewWorktree`，映射为 `PER_MEMBER`/`NONE`，不会创建 `GROUP_SHARED`；旧前端忽略新字段，功能零回退。
  - 新 agent-web + 旧 agent-api：旧服务端不返回 `worktreeMode`/`workgroupSharedWorktree`，新前端查询会因字段不存在失败 → **不允许此组合**；回滚时先回退前端。
- **数据兼容**：040 只补字段；回滚旧代码后新增字段被忽略，存量 `initNewWorktree` 镜像仍可解释策略。已创建的 `GROUP_SHARED` 组在旧代码下按 `initNewWorktree=false` 视为「不建 Worktree」，共享目录可能残留但不会影响主仓库；需要时由运维按登记路径人工清理（平台不做自动删除）。
- **运行期止损**：前端问题回退 agent-web；后端问题回退 agent-api（迁移不回滚；新字段保留但无副作用）。

### 7.3 监控告警

- **结构化日志**：
  - `component: 'workgroup-worktree-provision'`：`shared worktree provision started/succeeded/failed`、`shared worktree cleanup rollback`。
  - `component: 'workgroup-worktree-cleanup'`：`shared worktree destroy started/succeeded/failed/rejected`、`worktree cleanup lease reclaimed`。
  - 字段：`workgroupId`、`worktreeScope`、`worktreePath`、`worktreeBranch`、`sessionCount`、`controllerId`、`durationMs`；错误进 `err`；不打印敏感信息。
- **指标口径**：
  - `createWorkgroup` / `destroyWorkgroupSharedWorktree` / `destroyWorkgroupWorktrees` 的 GraphQL 错误率与 P95 延迟。
  - `git:worktree:add` / `git:worktree:remove` 回执失败率（复用既有命令通道观测）。
- **告警口径**：
  - ① 组共享供给失败率上升（`WORKGROUP_CREATE_FAILED`）→ 排查控制器在线/磁盘/权限；
  - ② 共享销毁 `rejected` 激增 → 安全信号，人工核对登记路径；
  - ③ `PENDING` 长时间不收敛 → 检查租约自愈日志与 agent-api 重启；
  - ④ 归档后仍残留共享目录（`FAILED`）→ 控制器离线或权限问题，恢复后重试。
- **不变量看护**：ACTIVE 组共享状态不得进入 `REMOVED`；`GROUP_SHARED` 成员 `worktreeBranch` 恒 null；`MEMBER_ISOLATED` 才生成可清理成员行；存量组读取派生与升级前一致。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **无新增** | — | 本需求不引入任何新环境变量、开关或密钥 |
| `MONGODB_URI` / `REDIS_URL` 等 | 既有 | 复用 | 见各服务配置 | 数据与命令回执链路零变更 |
| `LOG_LEVEL` / `OTEL_*` | 全部 | 复用 | — | 可观测性口径不变 |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

| 编号 | 事实 |
|---|---|
| F1 | `Workgroup` 模型（`models/workgroup.ts:17-56`）只有 `agentConfig`（含 `initNewWorktree` 默认 true）、状态、归档/软删字段；无 `worktreeMode`、组级 Worktree 快照与清理字段。 |
| F2 | `workgroupAgentConfigSchema.initNewWorktree`（`models/workgroup.ts:22`）是当前唯一策略事实源；注释仍写「MCP 恒 true」（:14-15）。 |
| F3 | `WorkgroupMember` 模型（`models/workgroup-member.ts:37-77`）已有 `worktreePath/worktreeBranch/worktreeCleanup*`，但无 `worktreeMode/worktreeScope`。 |
| F4 | 成员唯一索引与状态索引（`models/workgroup-member.ts:80-81`）不变；新增字段不需索引。 |
| F5 | `session.ts` 新建 Worktree（:770-820）内联生成 `safeName/uniqueSuffix/branch/wtPath`、发布 `git:worktree:add`、轮询 30×1s；无独立供给模块。 |
| F6 | `session.ts` 的 `existingWorktreePath` 校验（:734-758）直接用 `normalizeForCompare(input.existingWorktreePath)`，**未** `expandTildeWith`；而 `worktree-cleanup.ts:171` 已展开 `~`，存在口径差异。 |
| F7 | `session.ts` 复用分支只写 `worktreePath`、不写 `worktreeBranch`（:734-758），删除会话仅当两者同时存在才清理（:1818）——共享目录不会被单会话删除。 |
| F8 | `sessionService.create` 的 `existingWorktreePath` 与 `enableWorktree` 互斥（:723-727），因此共享复用与独立新建必须二选一，不能同时传。 |
| F9 | 恢复钩子（`service.ts:1340-1408`）只 CAS `FAILED→ACTIVE` 并注入 `buildRecoveryPrompt()`；未读成员 `worktreeScope`，提示词无法按工作目录类型说明。 |
| F10 | `startMemberSession`（`service.ts:223-302`）只按 `group.agentConfig.initNewWorktree !== false` 决定 `enableWorktree`（:255），无成员级覆盖与 `existingWorktreePath` 分支。 |
| F11 | `createGroupCore`（`service.ts:319-397`）先 `Workgroup.create`（:336-345）再建成员并拉起编排者；`GROUP_SHARED` 的供给目前无处安放。 |
| F12 | `createByUser`（`service.ts:425-485`）只解析 `initNewWorktree`（:443）并写入 `agentConfig`（:472-477）；`create`（MCP，:400-422）硬编码 `initNewWorktree: true`（:419）。 |
| F13 | `createMember`（`service.ts:562-678`）无 `worktreeMode` 入参；失败重试复用同一成员行（:605-651）；提示词按组布尔选择（:658-664）。 |
| F14 | `worktree-cleanup.ts` 的 `destroyOne`（:360-462）对任何 `PENDING` 直接 skipped（:371-373），无租约判定；`destroyMemberWorktree`（:475-497）只校验 HUMAN，未校验 `worktreeScope`。 |
| F15 | `destroyGroupWorktrees`（:517-564）只处理成员候选；无共享行、无 `shared` 结果；无候选直接 `emptyResult()`（:532）。 |
| F16 | `listWorkgroupWorktrees`（:220-277）行集合 = 非 HUMAN 且（path 或 cleanupState 非 NONE），**没有**按 `worktreeScope` 过滤；`WorkgroupWorktreeView`（:49-64）无 `activeSessionCount`。 |
| F17 | `worktree-cleanup.ts` 已有 `isWorktreePathInScope`（:165-174）、`removeWorktreeDirectory`（:313-346）、`markCleanupState`（:348-357）可复用；共享销毁应沿用同口径。 |
| F18 | `workgroup-prompts.ts` 只有 `WORKTREE_RULES` 与 `SHARED_DIR_RULES` 两套（:42-63），按 `initNewWorktree` 布尔选择（:61-63）；`buildRecoveryPrompt()` 无 scope 参数（:120-125）。 |
| F19 | `platform-servers.ts` 的 `workgroup_create` 入参只有 `name/goal`（:39-52）；`role_create` 只有 slug/subject/initial_prompt + 三项 harness 配置（:114-140）。 |
| F20 | `orchestrator-tools.ts` 的 `role_create`（:42-61）只回显 `slug` 与 `agent_config`；未透传/回显 worktree 覆盖。 |
| F21 | `graphql/schemas/workgroup.ts` 与 `contracts/workgroup.graphql` 逐字双写；当前无三枚举、组级 Worktree 字段与共享读模型（见两文件全文）。 |
| F22 | `schemas/workgroup.test.ts` 的 `COMPARED_DEFINITIONS`（:18-35）未包含新类型；:71/:77 硬编码断言 `initNewWorktree: Boolean = true`，改为无默认值后需同步。 |
| F23 | `resolvers/workgroup.ts` 的 `createWorkgroup`（:80-105）只透传 `initNewWorktree`；Query/Mutation 无共享副本入口（:43-78/:131-170）。 |
| F24 | 迁移 033（`migrations/033-workgroup-worktree-backfill.ts`）已做成员 worktree 补登记与 `worktreeCleanupState=NONE`；本次 040 需在其后新增，避免复用已执行编号。 |
| F25 | `index.ts` 迁移列表（:228-270）以 import + 数组注册；040 需同时改 import（:63 附近）与数组末尾。 |
| F26 | 前端 `graphql/workgroup.ts` 目前无 `worktreeMode`/共享类型；`WorkgroupWorktreeData`（:89-107）无 `activeSessionCount`；`WorkgroupWorktreeDestroyResultData`（:120-126）无 `shared`。 |
| F27 | `GET_WORKGROUP_WORKTREES`（:250-257）只查成员行；`DESTROY_*`（:274-290）无共享 mutation。 |
| F28 | `CreateWorkgroupDialog.tsx` 仍是单个复选框 `initNewWorktree`（:52、:329-345），提交传布尔（:142）。 |
| F29 | `WorkgroupPage.tsx` 头部（:207-249）只有状态/成员数/创建时间，无策略徽标与组级路径；Worktrees tab 只传 `initNewWorktree`（:300-306）。 |
| F30 | `WorkgroupWorktreesTab.tsx` 只查 `workgroupWorktrees`（:89-104），无共享行；空态只按 `initNewWorktree` 区分（:192-195）；`destroyableCount` 只算成员（:106-109）。 |
| F31 | `WorkgroupArchiveDialog.tsx` 计数 = `rows.length`（:50-52），会把 `REMOVED` 也算入；无共享行。 |
| F32 | `WorkgroupDashboardTab.tsx` 成员卡只展示 harness/模式/模型（`MemberConfigCapsule` :44-78），无工作目录类型。 |
| F33 | API 测试底座：`tests/api/src/agent-api/workgroup-optimization.test.ts` 已有 fake controller（`git:worktree:add/remove`、`fs:remove-dir`、`acp:*`）与 MCP relay；`workgroup.test.ts` 有 GraphQL/DB 夹具；新增 spec 可直接复用。 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `CreateWorkgroupInput.initNewWorktree` **移除 GraphQL 默认值 `= true`**；缺省由服务层解析。 | GraphQL 输入字段默认值会在客户端只传 `worktreeMode` 时也注入 `true`，导致 `GROUP_SHARED`/`NONE` 被误判为「同时指定且冲突」。服务层解析可准确区分「未提供」。 |
| D2 | 组策略解析唯一入口 `resolveGroupWorktreeMode`；读取一律走 `deriveGroupWorktreeMode`。 | 提案 §5.1 要求禁止调用点各自判断；冲突/缺省/存量派生集中可测。 |
| D3 | 成员生效范围优先读物化 `worktreeScope`，缺失时按 `worktreeBranch ? MEMBER_ISOLATED : worktreePath ? GROUP_SHARED : null` 派生；**不从 path 推断清理归属**。 | 共享成员也记录 path；只有 scope 能区分组级资产与成员资产（提案 §6.1）。 |
| D4 | 组共享副本 `REMOVED` 为终态，**不做运行期重建**；ACTIVE 组单行销毁抛 `INVALID_STATE`、批量 `skipped`。 | PR #789 P0 裁决；避免成员态收敛断裂与目录分裂。 |
| D5 | 组共享供给在 `Workgroup.create` **之前**执行；写库失败 best-effort 回滚（git remove → fs remove），失败仅 warn，不留 DB 行。 | PR #789 P1-4；避免孤儿目录/孤儿行。 |
| D6 | 供给模块返回路径必须绝对化；`session.ts` 的 `existingWorktreePath` 校验补 `expandTildeWith` 作为防御层。 | PR #789 P1-4；两条链路同源。 |
| D7 | `workgroupWorktrees` 只返回 `MEMBER_ISOLATED` 行；组共享行由 `workgroupSharedWorktree` 单独提供。 | 保持既有 `WorkgroupWorktree` 非空字段契约不变，避免 Breaking Change（PR #789 P1-3）。 |
| D8 | `WorkgroupSharedWorktreeDestroyResult` 无 id/memberSlug；`rejected` 仅路径越界；ACTIVE 单行走异常、批量计入 skipped。 | 契约语义单一；修正 U 复审非阻塞备注的注释冲突。 |
| D9 | 批量统计 `destroyed/failed/skipped/rejected` 含共享项；`results` 仍只承载成员；`shared` 单独。 | 提案 §3.1；前端汇总与既有字段兼容。 |
| D10 | 组级与成员级共用 2 分钟 `PENDING` 租约（`worktreeCleanupAttemptedAt`）；超时可 CAS 重新抢占。 | PR #789 P1-5；进程重启自愈。 |
| D11 | 归档/删除弹窗计数 = 成员 `NONE|FAILED` + 共享 `NONE|FAILED`，排除 `REMOVED|PENDING`。 | PR #789 P1-5；修正现有 `rows.length` 缺陷。 |
| D12 | Worktrees 页签一次 GraphQL operation 同时取 `workgroupWorktrees` 与 `workgroupSharedWorktree`。 | 提案 §3.1；避免两次请求造成展示不一致。 |
| D13 | 前端标签/计数纯函数集中 `lib/workgroup-worktree.ts`；不新增状态色，复用 `lib/status-matrix.ts` 语义 token。 | frontend-rules / ui-ux-standards；可测试、单一来源。 |
| D14 | 建组对话框只提交 `worktreeMode`，不再传 `initNewWorktree`。 | 新入口以三态为唯一策略，避免双字段冲突。 |
| D15 | 成员工作目录类型展示以 `worktreeMode`（请求）+ `worktreeScope`（生效）双字段表达：INHERIT + GROUP_SHARED = 跟随组默认/复用组共享；ISOLATED = 独立副本；WORKSPACE = 直接工作区。 | PRD 功能点 3；成员行无组模式上下文时也能表达实际范围。 |
| D16 | 恢复提示词按成员 `worktreeScope` 说明「按当前工作目录类型继续」；scope 缺失时不追加类型描述。 | 提案 §5.6；避免与旧数据冲突。 |
| D17 | 迁移编号 040；不复用/修改 033；不新增索引。 | F24/F25；历史迁移已执行。 |
| D18 | `admin-web`、`admin-api`、`controller-api`、`cloud-controller`、`agent-controller` 零改动。 | 本需求只触达 agent-api + agent-web + 契约；无新控制器协议。 |

## 9. 验收 checklist

### Phase 0 contract

- [ ] `contracts/workgroup.graphql` 三枚举/新字段/新类型/新查询/新 mutation 完整；`initNewWorktree` 无默认值；`rejected` 注释仅路径越界。
- [ ] `graphql/schemas/workgroup.ts` 与契约逐字段一致；`graphql/schemas/workgroup.test.ts` 新定义全部纳入。
- [ ] `pnpm --dir apps/agent-web run graphql:check` 与 `pnpm --dir apps/agent-web run build` 零错误。

### Phase 1 data

- [ ] 模型字段与提案 §4.1 一致；无新增索引。
- [ ] 043 迁移幂等、只补缺失、失败不阻塞；`T-MIG43` 全绿。
- [ ] 存量两类组/三类成员读取派生与升级前一致。

### Phase 2 provisioning

- [ ] 供给模块复用现有命令，路径绝对化；提交人透传；回滚链 git→fs。
- [ ] `session.ts` 接入后既有 worktree 会话行为零回归；`existingWorktreePath` 支持 `~` 形态。
- [ ] `T-WGWTM4~6` 全绿。

### Phase 3 orchestration

- [ ] `GROUP_SHARED` 建组恰一份组级副本；编排者/INHERIT 成员复用且不写 `worktreeBranch`。
- [ ] 成员覆盖矩阵 3×3 全通过；非法值/跨模式重试拒绝且零副作用。
- [ ] 组副本 `REMOVED` 后创建共享成员 `INVALID_STATE`。
- [ ] 三套提示词与覆盖声明准确；恢复提示按 scope。
- [ ] `T-WGWTM7~12`、`T-WGWTM19` 全绿。

### Phase 4 cleanup

- [ ] ACTIVE 单行 `INVALID_STATE`、批量 skipped；归档后可清理。
- [ ] 路径越界 `rejected` 状态不变；离线 FAILED 可重试；2 分钟租约可抢占。
- [ ] 批量统计含共享、`results` 仅成员、`shared` 单独；组优先顺序正确。
- [ ] `GROUP_SHARED` 成员单行销毁 `INVALID_PARAMS`；`MEMBER_ISOLATED` 先停后删。
- [ ] `activeSessionCount` 正确；`REMOVED` 快照可追溯。
- [ ] `T-WGWTM13~18` 全绿。

### Phase 5 GraphQL/MCP

- [ ] `workgroupSharedWorktree`/`destroyWorkgroupSharedWorktree` 可用；错误文案符合 §3.1。
- [ ] MCP `workgroup_create.worktree_mode`、`role_create.worktree_mode` 与回执字段可用。
- [ ] `T-WGWTM20~21` 全绿。

### Phase 6 frontend

- [ ] 建组三选一、默认每成员独立、提交只含 `worktreeMode`。
- [ ] 详情头部策略徽标/组共享路径/已清理空态。
- [ ] Worktrees 两类行、ACTIVE 禁用、归档后销毁、`shared` 提示、三态空态。
- [ ] 归档/删除弹窗计数排除 `REMOVED/PENDING` 且含共享。
- [ ] 成员卡显示工作目录类型与覆盖说明。
- [ ] 375px 无横向溢出；`T-WGWTM-WEB1~8/B1` 全绿。

### Phase 7 QA & release

- [ ] `API-WGWTM1~29` 全绿（串行、独立用户/实例）。
- [ ] `E2E-WGWTM1` 黄金路径通过（`isolated`）。
- [ ] `tests/api` 全量串行通过；agent-api 单测、agent-web unit+browser 全绿。
- [ ] 领域模型 6 条口径核对完成；无回写则在 PR 描述标注「已核对，无回写」。
- [ ] 上线单 §7 冒烟项全部通过；无新增环境变量。

## 10. 命令参考

```bash
# 契约与前端生成
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build

# 后端
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build
pnpm --dir servers/agent-api run lint

# 前端
pnpm --dir apps/agent-web test
pnpm --dir apps/agent-web run lint

# 编排与集成测试（仅 Aspire）
aspire start && aspire wait agent-api controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 地址> \
INTERNAL_API_TOKEN=<token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workgroup-worktree-modes.test.ts

# E2E（与 API 测试串行，不并行）
pnpm --dir tests/e2e test -- src/workgroup-worktree-modes.spec.ts
```

## 11. 相关文档

- 关联技术提案：[`../proposals/20261212-feat-workgroup-worktree-modes.md`](../proposals/20261212-feat-workgroup-worktree-modes.md)
- 关联 PRD：[`../../product/draft/20261212-workgroup-worktree-modes.md`](../../product/draft/20261212-workgroup-worktree-modes.md)
- 独立 API spec：[`20261212-feat-workgroup-worktree-modes-api-spec.md`](20261212-feat-workgroup-worktree-modes-api-spec.md)
- 契约：[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)
- 领域模型：[`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`](../../knowledges/domain/C0-工作群组/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/C0-工作群组/01-聚合与实体.md)
- 规范：[`common-rules.md`](../common-rules.md)、[`backend-rules.md`](../backend-rules.md)、[`frontend-rules.md`](../frontend-rules.md)、[`ui-ux-standards.md`](../ui-ux-standards.md)、[`frontend-testing-architecture.md`](../frontend-testing-architecture.md)
