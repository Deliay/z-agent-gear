---
description: 工作组 Worktree 精细化控制（#760）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖三态建组与兼容入参冲突、MCP workgroup_create/role_create 策略参数与回执、成员 INHERIT/ISOLATED/WORKSPACE 生效矩阵与防孤儿重试、WorkgroupSharedWorktree/activeSessionCount 读模型、ACTIVE 禁止销毁与归档统一清理、组优先批量统计、路径越界/离线/2 分钟 PENDING 租约自愈、成员清理归属、鉴权与只读工作区、存量派生读取
type: Permanent
---

# 工作组 Worktree 精细化控制 - API 集成测试 Spec（spec-workgroup-worktree-modes-api）

**功能名称**：工作组 Worktree 精细化控制（三态模式 · 成员级覆盖，Issue #760）
**关联 PRD**：[[../../product/draft/20261212-workgroup-worktree-modes.md]]
**关联实现计划**：[[20261212-feat-workgroup-worktree-modes.md]]
**关联技术提案**：[[../proposals/20261212-feat-workgroup-worktree-modes.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-12
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261212-workgroup-worktree-modes`
**领域模型影响**：无（测试规格）；被测字段口径见 `docs/knowledges/domain/C0-工作群组/00-上下文概览.md` 不变量 14~16 与 `01-聚合与实体.md` 字段明细。

> 本 spec 是 [[20261212-feat-workgroup-worktree-modes.md]] §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workgroup-worktree-modes.test.ts` 落地 API-WGWTM1~29。
> 契约口径以 `contracts/workgroup.graphql`（本期增量）为准；**本 spec 不引入契约变更**，只验证新契约/既有契约的输出正确性、生命周期约束与兼容读取。
> 测试底座复用 `tests/api/src/agent-api/workgroup-optimization.test.ts` 的 fake controller（`git:worktree:add/remove`、`fs:remove-dir`、`acp:*`）与 MCP relay，以及 `workgroup.test.ts` 的 GraphQL/DB 夹具；不要另写一套协议 mock。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 三态建组与兼容入参 | `createWorkgroup(input)` | PRD 功能点 1/7；提案 §3.1、§5.1 |
| 组共享 Worktree 供给/复用 | `createWorkgroup` + fake controller `git:worktree:add` + `Session.worktreePath/worktreeBranch` | PRD 功能点 2；提案 §5.2 |
| MCP 建组策略 | `agent-workgroup-tools.workgroup_create(worktree_mode)` | PRD 功能点 4；提案 §3.2 |
| 成员级覆盖 | `agent-workgroup-orchestrator-tools.role_create(worktree_mode)` + 回执 `worktree_mode/worktree_scope` | PRD 功能点 3；提案 §3.2、§5.3 |
| 共享读模型 | `workgroupSharedWorktree(id)`、`workgroupWorktrees(id)`、`activeSessionCount` | PRD 功能点 5；提案 §3.1、§5.5 |
| 共享生命周期与清理 | `destroyWorkgroupSharedWorktree`、`destroyWorkgroupWorktrees`、`archiveWorkgroup(destroyWorktrees)` | PRD 功能点 5；提案 §5.4、§5.5 |
| 成员清理归属 | `destroyWorkgroupWorktree(id, memberId)` | PRD 功能点 5；提案 §3.1、§5.5 |
| 鉴权/只读/可见性 | 无 token、他人工作组、全局只读工作区 | 提案 §3.4 |
| 存量派生读取 | 直写旧文档（无 `worktreeMode`/`worktreeScope`）后查询 | PRD 功能点 7；提案 §4.1 |

### 1.2 不在本 spec 范围

- 前端三选一、页签分类、归档弹窗计数、成员卡标签——由 `T-WGWTM-WEB*` / `T-WGWTM-WEB-B1` 覆盖（实现计划 §5）。
- 040 迁移脚本本身的幂等/回填算法——由 `T-MIG40` 单测覆盖；本 spec 只验证「未迁移的存量文档读取派生正确」与「新字段写入后 API 可读」。
- 控制器命令实现（真实 git/fs）——由 fake controller 应答；本 spec 验证命令时序与结果映射，不验证控制器内部。
- 提示词文案逐字内容——由 `T-WGWTM19` 覆盖；本 spec 只抽检成员会话首条消息包含生效范围关键字（可选）。
- 真实磁盘外部手工删除探测——平台不探测，由 PRD 口径说明；本 spec 不构造真实磁盘。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` API——本期零改动，不在范围。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workgroup-worktree-modes.test.ts
```

- `tests/api` 已强制串行（`fileParallelism: false`），**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 每个用例使用独立用户（`createFrontUser`）与独立 fake controller；共享生命周期用例可按用例内子步骤承接，但不得跨用例依赖。
- 真实 agent 不参与：orchestrator/member 会话由 fake controller 的 `acp:start` 回执拉起；worktree 由 fake controller 即时应答。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 `acp:*` / worktree 命令中继 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺省时整套显式失败 |
| `MONGODB_URI` | **核心用例必需** | 直读/直写 `workgroups` / `workgroupmembers` / `sessions`；缺省时整套显式 skip 并打印「(需 MONGODB_URI)」 |
| `REDIS_URL` | 必需 | MCP relay / 命令回执 / 能力缓存清理 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 本 spec 不涉及凭据、Webhook 与云电脑 |

### 2.3 helpers（建议置于测试文件内或 `tests/api/src/agent-api/workgroup-worktree-modes-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag, opts)` | 复用 `workgroup-optimization.test.ts` 样板：注册控制器、应答 `acp:check`、`acp:start`/`acp:stop`、`git:worktree:add`（可展开 `~`）、`git:worktree:remove`、`fs:remove-dir`；记录命令时序 `events`；支持 `homeDir`、`failAdd`、`failRemove`、`offlineAfter` 等变体 | 全部用例 |
| `createWorkgroup(token, input)` | `CREATE_WORKGROUP` mutation，返回 `id/worktreeMode/worktreePath/worktreeBranch/worktreeCleanupState/initNewWorktree/members` | API-WGWTM1~6/22~29 |
| `queryWorkgroup(token, id)` | `workgroup(id)` 全字段（含成员 worktree 字段） | 全部 |
| `queryWorktrees(token, id)` | `workgroupWorktrees { ...activeSessionCount }` | API-WGWTM17/27 |
| `queryShared(token, id)` | `workgroupSharedWorktree { ... }` | API-WGWTM18~26 |
| `destroyShared(token, id)` | `destroyWorkgroupSharedWorktree(id)` | API-WGWTM20~26 |
| `destroyWorktrees(token, id)` | `destroyWorkgroupWorktrees(id)` | API-WGWTM21 |
| `destroyMember(token, groupId, memberId)` | `destroyWorkgroupWorktree(id, memberId)` | API-WGWTM27 |
| `archiveWorkgroup(token, id, destroyWorktrees)` | `archiveWorkgroup(id, destroyWorktrees)` | API-WGWTM22~23 |
| `mcpCall(sessionId, token, serverName, name, args)` | 经 Redis MCP relay 调用平台工具（复用 `workgroup-optimization.test.ts`） | API-WGWTM7~9/10~16 |
| `createSession(token, { controllerId, workspaceId })` | 创建普通会话（用于 MCP 调用与共享引用计数） | API-WGWTM7~9/18 |
| `readGroupDoc(id)` / `readMemberDoc(id)` | `mongoose.connection.db.collection(...).findOne` | 状态/字段核对 |
| `seedLegacyGroup(overrides)` / `seedLegacyMember(overrides)` | 直写旧文档（无 `worktreeMode`/`worktreeScope`） | API-WGWTM29 |
| `setCleanupState(id, { state, attemptedAt, error })` | 直写组/成员清理字段（模拟进程中断遗留） | API-WGWTM25~26 |
| `setPathOutOfScope(id)` | 直写组级 `worktreePath` 到 worktree scope 之外 | API-WGWTM24 |
| `sleep(ms)` / `waitFor(fn, timeoutMs)` | 轮询命令/状态收敛 | API-WGWTM20~26 |

> 通用约定：GraphQL 断言 `errors` 为空再取 `data`；错误用例断言 `errors[0].message` 包含契约文案；DB 为事实源，GraphQL 为被测输出；worktree 命令时序从 fake controller `events` 读取。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / 用户 B | `createFrontUser()` ×2（独立 token） | 全部用例；越权用 B 访问 A |
| F2 | fake controller + 能力 | `registerFakeController`；`acp:check` 返回 `opencode available`；`homeDir=/home/fake`；`git:worktree:add` 返回 `worktreePath = expand(data.worktreePath)`、`branch=data.branch` | 全部建组/成员/清理用例 |
| F3 | 项目工作区 | `createWorkspace`（非 git 或 fake git check 通过；`path=/home/fake/project`） | 全部 |
| F4 | 调用会话 | `createSession`（controllerId/workspaceId；普通个人会话） | MCP workgroup_create / role_create 的 caller |
| F5 | 三态工作组 | 分别以 `NONE` / `GROUP_SHARED` / `PER_MEMBER` 调用 `createWorkgroup` | API-WGWTM1~3 |
| F6 | 组共享组 + 成员 | `GROUP_SHARED` 建组 → 通过 MCP `role_create` 创建 `shared-inherit`（INHERIT）、`shared-isolated`（ISOLATED）、`shared-workspace`（WORKSPACE） | API-WGWTM10~12/17~18 |
| F7 | 清理变体 | 在 F6 基础上直写组/成员清理字段与越界路径；或让 fake controller 离线/失败 | API-WGWTM20~27 |
| F8 | 旧文档 | 直写两条 `workgroups`（`initNewWorktree=true/false`、无 `worktreeMode`）与三条 `workgroupmembers`（branch / path / none、无 `worktreeScope`） | API-WGWTM29 |

> 通用约定：**写工作目录策略必须走真实入口**（GraphQL `createWorkgroup` / MCP `workgroup_create` / `role_create`）；直写仅用于「旧文档、清理状态、越界路径」等无法用正常路径构造的变体，且必须在断言中说明「直写模拟的是同一字段语义」。每个用例独立用户/控制器，避免共享状态与顺序依赖。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**ACTIVE 组共享副本不得进入 `REMOVED`**、**`GROUP_SHARED` 成员 `worktreeBranch` 必须为 null**、**成员清理只作用于 `MEMBER_ISOLATED`**、**组共享副本只随归档/删除清理**、**路径越界不得改清理状态**、**同一副本不得重复创建**、**他人/不可见工作组不泄露存在性**。

### 4.1 三态建组与兼容入参（API-WGWTM1~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM1 | `NONE` 建组不建 Worktree | F1~F3：`createWorkgroup({ worktreeMode: 'NONE', ... })` | `worktreeMode='NONE'`、`initNewWorktree=false`、`worktreePath=null`、`worktreeBranch=null`、`worktreeCleanupState='NONE'`；fake `events` 不含 `git:worktree:add`；orchestrator `Session.worktreePath=null`；Worktrees 查询为空 |
| API-WGWTM2 | `GROUP_SHARED` 建组只建一份组级副本 | `createWorkgroup({ worktreeMode: 'GROUP_SHARED', ... })` | 组 `worktreeMode='GROUP_SHARED'`、`initNewWorktree=false`、`worktreePath/worktreeBranch` 非空、清理状态 `NONE`；fake `git:worktree:add` 恰 1 次且 `branch` 含组标识与 `group-shared`；orchestrator 会话 `worktreePath === 组路径` 且 `worktreeBranch === null`；成员行 `worktreeScope='GROUP_SHARED'`、`worktreeBranch=null` |
| API-WGWTM3 | `PER_MEMBER` 建组沿用独立副本 | `createWorkgroup({ worktreeMode: 'PER_MEMBER', ... })` | 组 `worktreeMode='PER_MEMBER'`、`initNewWorktree=true`、组级 `worktreePath=null`；orchestrator 会话有独立 `worktreePath` 与 `worktreeBranch`；fake `git:worktree:add` 恰 1 次（编排者） |
| API-WGWTM4 | 兼容入参 `initNewWorktree:false` | `createWorkgroup({ initNewWorktree: false, 不传 worktreeMode })` | 组 `worktreeMode='NONE'`、`initNewWorktree=false`；不建副本；与 API-WGWTM1 行为一致 |
| API-WGWTM5 | 冲突入参拒绝且零副作用 | `createWorkgroup({ worktreeMode: 'GROUP_SHARED', initNewWorktree: false })`；再查 `workgroups` | `errors[0].message` 含「worktreeMode 与 initNewWorktree 不能同时指定且语义冲突」；无新工作组落库；无 `git:worktree:add`；无成员/会话 |
| API-WGWTM6 | 都不传默认 `PER_MEMBER` | `createWorkgroup({ 不传 worktreeMode / initNewWorktree })` | 组 `worktreeMode='PER_MEMBER'`、`initNewWorktree=true`；行为与 API-WGWTM3 一致 |

### 4.2 MCP 建组参数（API-WGWTM7~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM7 | `workgroup_create` 指定 `GROUP_SHARED` | F4 调用会话 → `mcpCall(WORKGROUP_TOOLS,'workgroup_create',{ name, goal, worktree_mode:'GROUP_SHARED' })` → 查询新组 | 工具成功；组 `worktreeMode='GROUP_SHARED'`；恰 1 份组级副本；编排者复用；`initNewWorktree=false` |
| API-WGWTM8 | `worktree_mode` 非法值 | `mcpCall(..., { worktree_mode:'SHARED' })` | 工具 `isError=true`；`content[0].text` 解析后 `code='INVALID_PARAMS'`，message 含允许集合 `NONE / GROUP_SHARED / PER_MEMBER`；不建组、不发 `git:worktree:add` |
| API-WGWTM9 | 缺省 `worktree_mode` | `mcpCall(..., { name, goal })` | 组 `worktreeMode='PER_MEMBER'`、`initNewWorktree=true`；与升级前 MCP 行为一致 |

### 4.3 成员级覆盖矩阵与防孤儿（API-WGWTM10~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM10 | `GROUP_SHARED` + `INHERIT` 复用组副本 | F6：MCP `role_create({ slug:'shared-inherit', subject, initial_prompt, worktree_mode:'INHERIT' })` | 回执 `worktree_mode='INHERIT'`、`worktree_scope='GROUP_SHARED'`；成员行 `worktreeScope='GROUP_SHARED'`、`worktreePath=组路径`、`worktreeBranch=null`；fake `git:worktree:add` 次数不增加；成员会话 `worktreePath=组路径`、`worktreeBranch=null` |
| API-WGWTM11 | `GROUP_SHARED` + `ISOLATED` 建独立副本 | `role_create({ slug:'shared-isolated', ..., worktree_mode:'ISOLATED' })` | 回执 `worktree_scope='MEMBER_ISOLATED'`；成员行 `worktreePath` 非空且 ≠ 组路径、`worktreeBranch` 非空；fake 新增 1 次 `git:worktree:add`；组共享副本未被改动 |
| API-WGWTM12 | `GROUP_SHARED` + `WORKSPACE` 不建副本 | `role_create({ slug:'shared-workspace', ..., worktree_mode:'WORKSPACE' })` | 回执 `worktree_scope=null`；成员行 path/branch 均 null；fake 不新增 `git:worktree:add`；会话 `worktreePath=null`；`workgroupWorktrees` 不含该成员 |
| API-WGWTM13 | `NONE` + `ISOLATED` 允许建独立副本 | `NONE` 组建组 → `role_create({ worktree_mode:'ISOLATED' })` | 回执 `MEMBER_ISOLATED`；成员独立 path/branch；fake 新增 1 次 add |
| API-WGWTM14 | `PER_MEMBER` + `WORKSPACE` 不建副本 | `PER_MEMBER` 组建组 → `role_create({ worktree_mode:'WORKSPACE' })` | 回执 `worktree_scope=null`；成员 path/branch null；fake 不新增 add；`workgroupWorktrees` 不含该成员 |
| API-WGWTM15 | 非法 `worktree_mode` | `role_create({ worktree_mode:'SHARED' })` | 工具 `INVALID_PARAMS`，message 含 `INHERIT / ISOLATED / WORKSPACE`；成员行不落库（同 slug 不存在）；无 add/会话 |
| API-WGWTM16 | 跨模式重试防孤儿 | 构造成员 `FAILED` 且已有 `MEMBER_ISOLATED` + `worktreePath`（首次 ISOLATED 会话拉起失败）→ 同 slug `role_create({ worktree_mode:'WORKSPACE' })` | 工具 `INVALID_PARAMS`，message 含「请先销毁该成员的独立 Worktree 后再切换工作目录策略」；成员行 path/branch/scope 不变；fake 无 remove/add；同 slug 以 `ISOLATED` 重试允许 |

### 4.4 读模型（API-WGWTM17~19）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM17 | `workgroupWorktrees` 只含 `MEMBER_ISOLATED` 行 | F6 组 → `queryWorktrees` | 行集合含 `shared-isolated`、不含 `shared-inherit`/`shared-workspace`/`orchestrator`（GROUP_SHARED）；每行 `activeSessionCount` 为 0 或 1；`cleanupState` 初始 `NONE` |
| API-WGWTM18 | 共享行与活跃引用数 | F6 组 + 为 `shared-inherit` 创建会话（或续用编排者）→ `queryShared` | `workgroupSharedWorktree.worktreePath === 组路径`；`worktreeBranch === 组分支`；`activeSessionCount` 等于工作组内仍持有该路径且状态非 ended/removed 的会话数；`cleanupState='NONE'` |
| API-WGWTM19 | 非组共享组返回 null | `NONE` / `PER_MEMBER` 组 → `queryShared` | `workgroupSharedWorktree === null`；`destroyShared` → `skipped=true`、`success=false`、无命令 |

### 4.5 组共享生命周期与清理（API-WGWTM20~26）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM20 | ACTIVE 组单行销毁被拒 | `GROUP_SHARED` 组 ACTIVE → `destroyShared` | `errors[0].message` 含「工作组仍在协作中，组共享 Worktree 只能在归档或删除时清理」；`workgroupSharedWorktree.cleanupState` 仍 `NONE`；fake 无 `git:worktree:remove`/`fs:remove-dir` |
| API-WGWTM21 | ACTIVE 组批量销毁跳过共享、处理成员 | 组内存在 `shared-isolated` 成员 → `destroyWorktrees` | 返回 `shared.skipped=true`；成员行 `shared-isolated` 成功 `REMOVED`；统计 `destroyed/failed/skipped/rejected` 含共享 skipped；组共享状态仍 `NONE`；命令时序中共享 remove 不存在 |
| API-WGWTM22 | 归档并勾选清理：组优先、成员收敛 | `archiveWorkgroup(id, destroyWorktrees:true)` | 组 `status='ARCHIVED'`；全部非 HUMAN 成员 `DESTROYED`；成员会话关闭；fake `events` 中组共享 `git:worktree:remove` 先于成员 remove；组 `worktreeCleanupState='REMOVED'`、`worktreeRemovedAt` 非空；成员清理状态按各自结果 |
| API-WGWTM23 | 归档不清理后手动销毁且幂等 | `archiveWorkgroup(id, destroyWorktrees:false)` → `destroyShared` → 再 `destroyShared` | 第一次归档后共享状态 `NONE`；第一次手动销毁 `success=true`、状态 `REMOVED`；第二次 `skipped=true`、状态仍 `REMOVED`；无重复 remove 命令 |
| API-WGWTM24 | 路径越界拒绝且状态不变 | 直写组 `worktreePath` 到 scope 外 → 归档组 → `destroyShared` | `rejected=true`、`success=false`、`skipped=false`；`cleanupState` 保持归档前值；fake 无 remove 命令；日志含 `WORKTREE_PATH_INVALID`（可通过测试输出/DB 断言间接验证） |
| API-WGWTM25 | 控制器离线 → FAILED，恢复后可重试 | 归档组 → fake controller 断开/置离线 → `destroyShared` → 重连后重试 | 第一次 `success=false`、`cleanupState='FAILED'`、`cleanupError` 含 `controller offline`；第二次 `success=true`、`REMOVED`、`cleanupError=null` |
| API-WGWTM26 | `PENDING` 2 分钟租约自愈 | 直写组 `worktreeCleanupState='PENDING'`、`attemptedAt=now` → `destroyShared`；再直写 `attemptedAt=now-3min` → `destroyShared` | 租约内 `skipped=true`、状态仍 `PENDING`；超租约后允许 CAS 重新抢占并完成 `REMOVED`；若失败则 `FAILED`（不永久卡死） |

### 4.6 成员清理归属（API-WGWTM27）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM27 | 单行成员销毁口径 | 对 `shared-inherit`（GROUP_SHARED）、`human`、不存在的 memberId、`shared-isolated`（MEMBER_ISOLATED）分别调用 `destroyMember` | ① GROUP_SHARED 成员 → `INVALID_PARAMS`，零副作用（组共享 `worktreePath` 不变、无 remove）；② HUMAN → `INVALID_PARAMS`；③ 不存在 memberId / 误传组 id → `NOT_FOUND`；④ MEMBER_ISOLATED → 成功前先发 `acp:stop` 再 `git:worktree:remove`/`fs:remove-dir`，成员 `cleanupState='REMOVED'`，组共享副本不变 |

### 4.7 鉴权、只读与可见性（API-WGWTM28）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM28 | 未登录 / 越权 / 只读工作区 | ① 无 token `createWorkgroup`；② 用户 B 查询用户 A 的 `workgroup`/`workgroupSharedWorktree`/`destroyShared`；③ 全局只读工作区 developer 调用 `createWorkgroup`/`destroyShared` | ① `errors[0].message === 'Not authenticated'`；② 查询返回 null / 列表不含 A 组，销毁 `NOT_FOUND` 或不泄露存在性；③ `errors[0].message === 'global workspace is read-only'`；零副作用（无组/无命令） |

### 4.8 存量派生读取（API-WGWTM29）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGWTM29 | 旧文档无新字段仍按派生解释 | F8：直写 `workgroups`（`initNewWorktree=true/false`、无 `worktreeMode`）与 `workgroupmembers`（branch / path / none、无 `worktreeScope`）→ 分别 `queryWorkgroup` / `queryWorktrees` | 组 A `initNewWorktree=true` → `worktreeMode='PER_MEMBER'`；组 B `false` → `worktreeMode='NONE'`；成员有 branch → `worktreeScope='MEMBER_ISOLATED'`；仅有 path → `worktreeScope='GROUP_SHARED'`；两者皆无 → null；`workgroupWorktrees` 只返回 branch 成员（MEMBER_ISOLATED），不返回仅 path 成员；`workgroupSharedWorktree` 对组 B 返回 null |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. 三态建组结果与 `worktreeMode`/`initNewWorktree` 镜像不一致，或 `NONE` 发出 `git:worktree:add`。
2. `GROUP_SHARED` 建组产生多于一份组级副本，或编排者/INHERIT 成员会话记录 `worktreeBranch` 非空。
3. 冲突入参未返回 `INVALID_PARAMS`，或返回错误但已落库/已建副本（非零副作用）。
4. MCP `worktree_mode` 非法值未回带允许集合，或非法值仍建组/建成员。
5. 成员覆盖矩阵任一组合的 `worktreeScope`、path、branch 或命令次数与 §4.3 不符。
6. 已有 `MEMBER_ISOLATED` 副本的成员跨模式重试未被拒绝，或旧 path/scope 被改写。
7. `workgroupWorktrees` 包含 `GROUP_SHARED` 成员或 `activeSessionCount` 与工作组内引用会话数不一致。
8. ACTIVE 组单行销毁未返回 `INVALID_STATE`，或批量未将共享计入 `skipped`。
9. 归档后成员态未收敛 `DESTROYED`、组未 `ARCHIVED`，或清理顺序不是组优先。
10. `REMOVED` 后再次销毁非 `skipped`，或重复发出 remove 命令。
11. 路径越界未返回 `rejected=true`，或清理状态被修改。
12. 控制器离线未置 `FAILED`/未记录 `cleanupError`，或恢复后重试不能收敛 `REMOVED`。
13. `PENDING` 租约内被抢占，或超租约后仍永久 `skipped`。
14. `GROUP_SHARED` 成员/HUMAN/不存在 memberId 的成员销毁错误码或副作用不符。
15. 未登录返回数据、越权可见他人组、只读工作区未被拒绝。
16. 旧文档读取未按派生解释，或把 `GROUP_SHARED` 成员误判为可清理成员行。
17. 响应包含未显式断言的 GraphQL `errors`，或断言使用模糊匹配替代错误文案/字段值。

### 5.2 套件级失败判定

- **用例顺序依赖**：任一用例单独运行必须通过（禁止依赖前一用例创建的组/成员；需要时在 `beforeEach` 重新构造 F5/F6）。
- **共享状态污染**：用户/控制器/工作组未按用例隔离，导致重跑/串行执行失败。
- **直写越界**：除 `worktreeMode/worktreeScope/worktreeCleanup*`、`worktreePath`（仅越界用例）、`attemptedAt` 外，直写策略/会话字段视为越界。
- **命令时序不可判定**：fake controller 事件未记录 `git:worktree:add/remove`、`fs:remove-dir`、`acp:stop`，导致「先停后删」「组优先」无法断言。
- **前置缺失**：`MONGODB_URI` 缺失时核心用例必须显式 skip 并标注，而不是静默通过。

### 5.3 执行纪律

- 先跑 `tests/api/src/agent-api/workgroup-optimization.test.ts` 与 `workgroup.test.ts` 既有基线（同套服务），再跑本 spec；三者均须通过。
- 不与 `tests/e2e` 并行；不在同一 Mongo 库上并发跑多个测试进程。
- 失败时保留 `workgroups/workgroupmembers/sessions` 文档快照与 fake controller `events`，便于区分「策略解析 / 命令时序 / 状态机」问题。

## 6. 与实现计划的映射

| 实现计划条目 | 本 spec 覆盖 |
|---|---|
| §3.1 契约三枚举/组级字段/共享读模型/`shared` | API-WGWTM1~3/17~19/22~23 |
| §3.2 `worktree-mode.ts` 解析与派生 | API-WGWTM1~6/10~14/29 |
| §3.2 `worktree-provisioner.ts` 供给/绝对路径/提交人/回滚 | API-WGWTM2/7/11/13 |
| §3.2 `service.ts` 建组/成员覆盖/防孤儿/归档 | API-WGWTM1~3/10~16/22~23 |
| §3.2 `worktree-cleanup.ts` 共享/成员/批量/租约 | API-WGWTM17~27 |
| §3.2 MCP 工具参数与回执 | API-WGWTM7~9/10~16 |
| §3.2 resolver/schema | 全部 GraphQL 用例 |
| §3.2 040 迁移（派生读取） | API-WGWTM29（迁移算法由 T-MIG40 覆盖） |
| §7.3 不变量看护（ACTIVE 禁止/组优先/共享成员只读/越界不改状态） | API-WGWTM20~27 |

## 7. 相关文档

- 关联实现计划：[`20261212-feat-workgroup-worktree-modes.md`](20261212-feat-workgroup-worktree-modes.md)
- 关联技术提案：[`../proposals/20261212-feat-workgroup-worktree-modes.md`](../proposals/20261212-feat-workgroup-worktree-modes.md)
- 关联 PRD：[`../../product/draft/20261212-workgroup-worktree-modes.md`](../../product/draft/20261212-workgroup-worktree-modes.md)
- 契约：[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)
- 领域模型：[`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`](../../knowledges/domain/C0-工作群组/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/C0-工作群组/01-聚合与实体.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)
