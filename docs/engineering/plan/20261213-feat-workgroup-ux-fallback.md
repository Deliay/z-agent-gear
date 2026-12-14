---
description: 工作组前端交互与兜底管理优化（Issue #765）实现方案——从已评审 PRD/技术提案拆解 contract / backend / frontend / infra / qa 任务：Workgroup 只读投影（goal/agentConfig/projectWorkspace + 选择集懒加载）、SessionView 不重挂载与只读态同步、群消息多选/快捷发送/全部已读/筛选排序、建组失败补偿清理、用户侧成员销毁/重试、32,000 字长文本与拓扑 rank 分层/点击联动；含精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、数据与迁移顺序、上线单、代码事实核对与计划期裁决
type: Permanent
---

# 工作组前端交互与兜底管理优化 - 实现方案

**功能名称**：工作组前端交互与兜底管理优化（Issue #765）
**关联 PRD**：[[../../product/draft/20261213-workgroup-ux-fallback.md]]（v1.1）
**关联技术提案**：[[../proposals/20261213-feat-workgroup-ux-fallback.md]]（v1.1，已评审通过）
**关联领域模型**：[[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]、[[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]]
**计划版本**：v1.1（返工修订）
**创建日期**：2026-12-13
**feat-branch**：`feature/20261213-workgroup-ux-fallback`
**主 PR**：[Deliay/z-agent-gear#803](https://github.com/Deliay/z-agent-gear/pull/803)
**领域模型影响**：上游节点已把 Issue #765 的全部领域事实写入 C0 上下文概览（不变量 22~25、状态机、错误码、口径陷阱 23~26）与聚合实体明细（字段投影、状态转移、长度口径）。**本实现方案不新增/不修改领域模型**；实现期以代码为准核对 §8 的 F/D 条目，若发现代码与领域模型不一致，在本分支回写 `docs/knowledges/domain/C0-工作群组/` 并随同一 PR 提交。

> 本文件是技术提案到可执行任务的**拆解**，不重复撰写架构、契约与数据模型（以 [[../proposals/20261213-feat-workgroup-ux-fallback.md]] §3~§5 为准并引用路径）。本文件只负责：子项目任务与精确文件改动、实现顺序与依赖、TDD/DDD 落点、测试矩阵、数据与迁移执行顺序、上线单、代码事实核对与计划期裁决、验收 checklist。
>
> **评审输入**：上游方案审核结论为「通过（v1.1 复审通过）」；4 条非阻断提醒的处理方式见 §8.3，其中「重试失败分支先条件回写再透传」与「`Workgroup` 类型级 resolver 必须登记」已吸收为强制实现口径。
>
> **v1.1 返工修订**：① 修正前端重试入口条件（历史无会话失败编排者可重试，仅销毁排除编排者/人类）；② `goal/agentConfig/projectWorkspace` 统一只进详情 fragment，基础 `WORKGROUP_FIELDS` 保持不变，避免 15s 列表轮询放大；③ 补齐 `createWorkgroup`/`archiveWorkgroup`/`destroyWorkgroupMember` 的 `GraphQLResolveInfo` 选择集透传；④ 修正 API spec 的夹具/只读全局工作区构造与 32,000 字边界口径；⑤ 移除不存在的 `agent-api lint` 脚本与错误的 `tests/api` 参数；⑥ 顺带修正 F* 交叉引用、`WorkgroupPage` 人类节点回调文案、浏览器测试文件名、SSE 边沿去重与历史缺 `agentConfig` 的 retry 校验。

## 1. 目标与范围

### 1.1 目标

按技术提案拆解为可执行任务，落地以下五组改动：

1. **只读投影与信息透明（contract + backend + frontend）**：`Workgroup.goal` / 组默认 `agentConfig` / 项目工作区摘要 `projectWorkspace`；按 GraphQL 选择集惰性装配（`projectWorkspace` 未请求时零额外查询，请求时固定 +2 次批量 join）；历史数据降级（`goal` → `''`、`agentConfig` → `null`、工作区/控制器缺失 → `null`）。
2. **会话查看连续性（frontend）**：`SessionView` 的 React `key` 收敛为 `sessionId`，以 `readOnlySyncToken` 与 SSE 终态/恢复边沿触发 `GET_SESSION` network 重拉，避免状态变化重挂载、草稿/滚动/SSE 连接重置。
3. **群消息面板（contract + backend + frontend）**：接收者多选（失效成员标注/默认收起）、`Ctrl/Cmd+Enter`、一键全部已读、仅看未读/按成员筛选、最新在前/最早在前；仅新增「全部已读」一个写能力。
4. **建组失败不残留与成员兜底（backend + frontend）**：`Workgroup.create` 之后任一步失败执行补偿清理（成员/消息/已读/组行 + 组级与本次编排者独立副本 best-effort 回滚）；新增用户侧 `destroyWorkgroupMember` / `retryWorkgroupMember` 受控变更与前端入口。
5. **长文本与拓扑可读性（backend + frontend）**：`goal` / `initial_prompt` 上限统一 32,000 字符；协作拓扑按「角色层级 + 主导消息方向」rank 分层，节点点击联动左侧会话/群消息。

### 1.2 在范围

- `contracts/workgroup.graphql` 与 agent-api 手写 schema 双写增量。
- agent-api：读模型装配、建组补偿清理、用户侧成员销毁/重试、全部已读、长度常量拆分与校验、MCP 工具描述上限说明。
- agent-web：详情页头部目标与环境折叠摘要、继承成员生效配置、`SessionView` key/只读同步、群消息面板、成员兜底入口与二次确认、长文本计数、拓扑分层与点击联动、GraphQL 文档/类型/codegen。
- 测试：agent-api 单测、agent-web unit + browser、`tests/api` 新增独立 spec、1 条精简 E2E 黄金路径。
- 领域模型核对（上游已同步；实现期发现偏差才回写）。

### 1.3 不在范围

（承接提案 §1.3 与 PRD §5.2）

- 工作组目标、组默认配置、Worktree 策略的运行期修改（仍创建时冻结）。
- 群消息 SSE 实时推送（仍 5s 轮询 + 变更后按需 refetch）。
- 成员运行期更换模型/模式（#762 独立需求）。
- 消息编辑/删除、消息全文搜索、服务端分页。
- 拓扑手动拖拽布局持久化、拓扑导出、跨工作组拓扑。
- 建组引入 MongoDB 事务（沿用补偿式清理；不假设副本集）。
- 用户侧「销毁编排者」：编排者缺失的收敛路径仍为归档/删除工作组。
- 新增 MCP 工具或改变角色级写权限面（用户侧兜底仅 GraphQL）。
- 新增数据库集合、字段、索引或数据迁移（本期只新增读投影与补偿删除路径）。
- `servers/admin-api`、`servers/controller-api`、`servers/cloud-controller`、`packages/agent-controller`、`apps/admin-web` 的代码改动（理由见 §3.2 / §3.3）。
- 归档组「取消归档/恢复可写」路径：归档为不可逆终态，PRD 中「恢复可写后还原草稿」只在成员 `FAILED → ACTIVE`（继续）场景验收，见 §8.3-①。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约与前端文档<br/>workgroup.graphql 增量 + 手写 schema<br/>agent-web GraphQL 文档 + codegen]
    P1[Phase 1 读模型与长度<br/>normalizeGroupAgentConfig · assembleViews 懒加载<br/>goal/initial_prompt 32000 常量 + T-WGFB1~3]
    P2[Phase 2 建组补偿清理<br/>createGroupCore 全段补偿 + 副本回滚<br/>T-WGFB4 先红]
    P3[Phase 3 成员兜底与全部已读<br/>destroy/retry/markAllRead<br/>T-WGFB5~7 先红]
    P4[Phase 4 GraphQL 暴露<br/>resolver + Workgroup 字段 resolver + 选择集<br/>T-WGFB8~10 先红]
    P5[Phase 5 agent-web 基础能力<br/>环境摘要 + 继承配置 + SessionView key/token<br/>T-WGFB-WEB1~3 / SESS* 先红]
    P6[Phase 6 agent-web 交互<br/>群消息面板 + 成员兜底 + 长文本计数<br/>T-WGFB-WEB4~6/9 先红]
    P7[Phase 7 拓扑分层/联动<br/>rank 纯函数 + 节点点击<br/>T-WGFB-WEB7~8 先红]
    P8[Phase 8 QA 收口<br/>API-WGFB* + E2E-WGFB1 + 领域模型核对 + 全量回归]

    P0 --> P1
    P0 --> P5
    P1 --> P2
    P1 --> P3
    P2 --> P4
    P3 --> P4
    P4 --> P5
    P5 --> P6
    P5 --> P7
    P6 --> P8
    P7 --> P8
```

- **契约先行（Phase 0）**：先改 `contracts/workgroup.graphql` 与 `servers/agent-api/src/graphql/schemas/workgroup.ts`，再跑 `pnpm --dir apps/agent-web run graphql:codegen`；`graphql:check` + `tsc -b` 为硬门禁。契约未落地前不写 resolver（避免双写漂移）。
- **Phase 1 是 Phase 2/3 的前置**：补偿清理与重试复用 `goal` 归一、`agentConfig` 归一与长度常量；读模型装配点 `assembleViews` 同时承载新字段。
- **Phase 4 依赖 Phase 1~3**：resolver 只做参数透传、选择集判定与视图映射。
- **Phase 5 依赖 Phase 0 + 4**：前端 codegen 依赖契约，运行依赖后端新字段。
- **Phase 6/7 可并行**：群消息/成员兜底与拓扑分层互不依赖；均只依赖 Phase 5 的页面骨架。
- **发布顺序**（§7.1）：**agent-api → agent-web**。新前端请求 `goal/agentConfig/projectWorkspace` 与三个新 mutation；旧前端在新后端下仍按既有字段工作（增量契约，无 Breaking Change）。
- **回滚顺序**：先回滚 agent-web（旧前端忽略新增字段），再视情况回滚 agent-api；新增字段/变更对旧前端无影响。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workgroup.graphql` | 修改 | ① 文件头追加 Issue #765 增量说明（只读投影、三个受控写入口、32,000 字口径、归档判定先于已销毁幂等）；② 新增 `type WorkgroupAgentConfig { acpServerType: String! modeId: String modelId: String }`、`type WorkgroupProjectWorkspace { id: ID! name: String! path: String! controllerName: String }`、`type WorkgroupMessagesReadResult { markedCount: Int! unreadForHuman: Int! }`；③ `Workgroup` 增 `goal: String!`、`agentConfig: WorkgroupAgentConfig`、`projectWorkspace: WorkgroupProjectWorkspace`；④ `Mutation` 增 `destroyWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!`、`retryWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!`、`markWorkgroupMessagesRead(id: ID!): WorkgroupMessagesReadResult!`；⑤ `CreateWorkgroupInput.goal` 注释由「≤2000」改为「≤32000」，类型不变 | 提案 §3.1 |
| `contracts/workgroup.graphql` | 修改（注释） | 明确 `destroyWorkgroupMember` 的归档判定先于「已销毁幂等」；`retryWorkgroupMember` 仅 `FAILED && sessionId == null`，`GROUP_SHARED` 副本不可用在 CAS 前拒绝；`markWorkgroupMessagesRead` 为查看语义、归档组可用、不写调度 | 提案 §3.1、§3.3、领域模型不变量 23/25 |
| `contracts/*.graphql`（除 workgroup） | **零改动** | 本需求不触达 session / workflow / home / workspace 等契约；`Session.workgroupInstanceId/workgroupMemberId` 仅被补偿清理读取，字段既有。 | 提案 §3.1 |
| `apps/agent-web/codegen.ts` | **零改动** | 自动加载全部非 `admin-*` 契约，新增类型自动纳入。 | frontend-rules L1 |

契约细则（实现期必须逐条满足）：

- `Workgroup.goal` 为非空但底层字段本就 `required`；历史缺失/null 在装配层归一 `''`，不在契约层放宽为可空。
- `Workgroup.agentConfig` 为**可空对象**；缺失、空对象或缺 `acpServerType` 归一 `null`，且必须在 `assembleViews` 映射与 `Workgroup.agentConfig` 字段 resolver 双重归一（Mongoose 嵌套子文档空对象物化防护）。
- `projectWorkspace` 为非持久化读投影；`controllerWorkspaceId` 对应行存在且属于同一 `controllerId` 才返回，`controllerName` 单独可空；组不可见时仍返回 `NOT_FOUND`/`null`，不做额外存在性探测。
- `destroyWorkgroupMember`：`memberId` 必须解析为**本组**成员，否则 `NOT_FOUND`（含误传组 id）；`HUMAN`/`ORCHESTRATOR` → `INVALID_PARAMS`；组 `ARCHIVED` → `INVALID_STATE`（**在已销毁幂等之前**）；非归档组内 `DESTROYED` → 幂等返回该行；正常路径 CAS `CREATING/ACTIVE/FAILED → DESTROYED`；不触碰 worktree。
- `retryWorkgroupMember`：`HUMAN` → `INVALID_PARAMS`；组 `ARCHIVED` → `INVALID_STATE`；`state !== 'FAILED'` → `INVALID_STATE`；`FAILED && sessionId != null` → `INVALID_PARAMS`；`GROUP_SHARED` 副本缺失/`REMOVED` → `INVALID_STATE` 且零副作用；CAS `FAILED → CREATING` 同时 `failReason: null`；成功 `CREATING → ACTIVE` 并写 `sessionId`；编排者成功后补齐 `Workgroup.orchestratorMemberId`。
- `markWorkgroupMessagesRead`：`markedCount` 取本次新写入 `(messageId,'human')` 条数（唯一索引幂等）；`unreadForHuman` 为标记后仍满足未读口径的条数；归档组允许，全局只读工作区不拦截。
- 三个新变更均为新增，既有字段/入参/非空性与返回类型不变，无 Breaking Change。

### 3.2 backend

#### agent-api（主体改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | ① 新增并导出 `WORKGROUP_GOAL_MAX_LENGTH = 32_000`、`MEMBER_INITIAL_PROMPT_MAX_LENGTH = 32_000`；`STATUS_DESCRIPTION_MAX_LENGTH` 保持 2,000；`create`/`createByUser` 的 `goal` 改用前者，`createMember` 的 `initial_prompt` 改用后者；② 新增导出 `normalizeGroupAgentConfig(value): { acpServerType, modeId, modelId } \| null`（缺失/空对象/缺 `acpServerType` → null；`modeId/modelId` 非字符串归一 `''`）；③ `WorkgroupView` 增 `goal: string`、`agentConfig: WorkgroupAgentConfigView \| null`、`projectWorkspace: WorkgroupProjectWorkspaceView \| null`；④ `assembleViews(groups, opts)` 扩 `{ withRuntime?, withEnvironment? }`：`goal` 归一 `''`、`agentConfig` 调 `normalizeGroupAgentConfig`；`withEnvironment` 时按本轮 `controllerWorkspaceId` 一次批量查 `controllerworkspaces`、按 `controllerId` 一次批量查 `controllers`，行缺失/控制器不匹配降级 `null`；⑤ `get` / `listViews` 透传 `withEnvironment`；`createByUser` 与 `archive` 增加 `opts?: { withRuntime?: boolean; withEnvironment?: boolean }` 并透传给 `this.get(...)`；⑥ `createGroupCore` 在 `Workgroup.create` 之后包一层 `try/catch`，任一步失败执行补偿清理（见下）；⑦ 新增 `destroyMemberForUser(userId, workgroupId, memberId, opts?: { withRuntime?: boolean })`、`retryMember(userId, workgroupId, memberId, opts?: { withRuntime?: boolean })`、`markAllMessagesReadForHuman(userId, workgroupId)`；`retryMember` 在 CAS 前用 `normalizeGroupAgentConfig(group.agentConfig)` 校验历史组默认配置，缺失且成员无 `agentConfig` 快照时返回可读 `INVALID_STATE`（不得在 `startMemberSession` 内部空指针）；⑧ `markRead` 返回 `{ upsertedCount, matchedCount }`（既有调用方忽略返回值）；新增 `markAllMessagesReadForHuman` 按候选消息 − 既有 `(messageId,'human')` 差集批量 upsert，再重算未读 | 提案 §3.1、§3.2、§5.1~§5.4；领域模型不变量 22~25 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改（建组补偿） | **保护范围**：`Workgroup.create` 之后的全部步骤（@orchestrator/@人类 成员行创建、`startMemberSession`、会话激活、`orchestratorMemberId` 回写失败除外）。失败时：① 记录本次编排者会话快照（`workgroupInstanceId + workgroupMemberId`，`startMemberSession` 已 best-effort 关闭半成品会话）；② 按 `workgroupId` 级联 `deleteMany`：`workgroupmessagereads → workgroupmessages → workgroupmembers → workgroups`；③ 组级副本（`GROUP_SHARED` 且已供给）与本次编排者独立副本（编排者会话 `worktreeBranch` 非空）均调 `rollbackProvisionedWorktree`（`git:worktree:remove` → `fs:remove-dir`，失败仅 `warn`）；④ `WorkgroupError` 逐字透传，非业务错误归一 `WORKGROUP_CREATE_FAILED`；⑤ 会话激活成功后的 `orchestratorMemberId` 回写失败**不回滚**，仅 `warn` | 提案 §5.2；上游审核提醒 4 |
| `servers/agent-api/src/services/workgroup/service.ts` | 修改（成员兜底） | ① 抽出私有 `destroyMemberCore(userId, group, member, { archivedBeforeIdempotent })`：`role_destroy` 保持既有顺序；用户侧传 `archivedBeforeIdempotent: true`（组 `ARCHIVED` 先于 `DESTROYED` 幂等判定）；CAS `CREATING/ACTIVE/FAILED → DESTROYED`，关闭会话 best-effort，不删 worktree；② `retryMember`：`assertWritable()` → `loadGroup` → `memberId` 双键定位本组成员 → `HUMAN`/归档/状态/`sessionId` 校验 → 解析 `worktreeScope` 并在 CAS 前校验 `GROUP_SHARED` 副本可用 → `FAILED → CREATING` CAS（`$set: { state:'CREATING', failReason:null }`）→ 按既有 `subject/initialPrompt/agentConfig/worktreeMode` 调 `buildOrchestratorPrompt`/`buildMemberPrompt` 重新拉起 → 成功返回成员视图，编排者且 `orchestratorMemberId` 为空时回写；失败**先**条件 `updateOne({ _id, state:'CREATING' }, { $set:{ state:'FAILED', failReason } })`（已并发销毁为 `DESTROYED` 时 0 命中不覆盖），再决定透传 `WorkgroupError` 或包装 `WORKGROUP_MEMBER_START_FAILED` | 提案 §5.3；上游审核提醒 2；领域模型不变量 23 |
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | 新增 T-WGFB1~7（先红后绿）：目标/初始任务 32,000 边界；`normalizeGroupAgentConfig` 空对象/缺字段；`assembleViews` 工作区/控制器 join 与缺失降级；建组补偿（成员行/会话/组级/独立副本失败路径）；用户销毁（归档优先、幂等、编排者/人类拒绝、关会话不删 worktree）；重试（仅无会话 FAILED、CAS 清 `failReason`、GROUP_SHARED 前置校验、失败回写、编排者回写）；全部已读（差集、`upsertedCount`、重复 0、其他成员不变）。既有建组/成员/归档/已读断言回填新字段零回归 | 提案 §5；TDD §4.1 |
| `servers/agent-api/src/graphql/schemas/workgroup.ts` | 修改 | 与 `contracts/workgroup.graphql` 逐字段双写：三个新类型、`Workgroup` 三字段、三个新 mutation、`CreateWorkgroupInput.goal` 注释（类型不变）。 | 提案 §3.1；F2 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | `COMPARED_DEFINITIONS` 增 `WorkgroupAgentConfig`、`WorkgroupProjectWorkspace`、`WorkgroupMessagesReadResult`；新增三字段/三 mutation 双写断言；`goal` 非空、`agentConfig` 可空、`projectWorkspace` 可空 | TDD §4.1；F2 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | ① 新增选择集工具 `wantsWorkgroupEnvironment(info): boolean`（含 inline fragment / fragment spread，判定 `projectWorkspace`）；② `workgroups`/`workgroup` 透传 `withEnvironment`；③ `createWorkgroup`、`archiveWorkgroup` 接收 `info: GraphQLResolveInfo` 并透传 `{ withRuntime: wantsMemberRuntime(info), withEnvironment: wantsWorkgroupEnvironment(info) }`；④ 新增 `destroyWorkgroupMember`、`retryWorkgroupMember`、`markWorkgroupMessagesRead` resolver，`destroy`/`retry` 均透传 `{ withRuntime: wantsMemberRuntimeOnObject(info) }`（根节点即成员对象时按字段名判定，未请求不装配）；⑤ 新增 `Workgroup: { agentConfig: normalizeGroupAgentConfig }` 字段 resolver；⑥ `wrap()` 保持 `WorkgroupError` 文案逐字透传 | 提案 §3.1、§5.1、§5.3；F10 |
| `servers/agent-api/src/graphql/resolvers/workgroup.test.ts` | 修改 | 新查询/变更参数透传与错误文案；选择集判定（请求/不请求 `projectWorkspace`）；`createWorkgroup`/`archiveWorkgroup` 的 `withRuntime/withEnvironment` 透传、`destroyWorkgroupMember`/`retryWorkgroupMember` 成员根对象运行态判定；`Workgroup.agentConfig` 归一；既有 resolver 用例零回归 | TDD §4.1 |
| `servers/agent-api/src/graphql/resolvers/index.ts` | 修改 | 新增 `Workgroup: { ...workgroupResolvers.Workgroup }`（当前仅登记 `WorkgroupMember`；backend-rules 明确类型级 resolver 必须手工登记） | backend-rules「resolver 合并清单是隐性陷阱」；上游审核提醒 3 |
| `servers/agent-api/src/services/workgroup/platform-servers.ts` | 修改 | `workgroup_create.goal` 与 `role_create.initial_prompt` 描述补充「上限 32,000 字符」；**不写 JSON Schema `maxLength`**（单一来源仍在服务层）；无新增参数 | 提案 §3.2、§5.10 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.ts` | **零改动（复用）** | 重试复用既有 `buildOrchestratorPrompt` / `buildMemberPrompt`；提示词单一来源，不在调用点复制文案。 | 提案 §5.3 |
| `servers/agent-api/src/services/workgroup/tool-handlers.ts`、`orchestrator-tools.ts`、`member-tools.ts` | **零改动** | `workgroup_create` / `role_create` 参数与回执不变；长度由服务层统一校验；用户侧兜底不新增 MCP 工具。 | 提案 §3.2、§3.3 |
| `servers/agent-api/src/models/workgroup.ts`、`workgroup-member.ts`、`workgroup-message-read.ts` | **零改动** | `goal` / `agentConfig` / `controllerWorkspaceId` / 已读唯一索引均已存在；本期只新增读投影、补偿删除与既有状态机转移，无字段/索引变更。 | 提案 §4.1；F1~F4 |
| `servers/agent-api/src/services/worktree-provisioner.ts`、`services/workgroup/worktree-cleanup.ts` | **零改动（复用）** | 补偿清理复用 `rollbackProvisionedWorktree`（git remove → fs remove，失败告警）；不新增控制器协议。 | 提案 §5.2；F19 |
| `servers/agent-api/src/services/workgroup/human-unread.ts` | 修改（新增候选过滤单一来源） | 新增导出 `humanUnreadMessageFilter`（Mongo 候选过滤）；全部已读复用既有 `isHumanUnread` / `countHumanUnread` 口径，不新增第二套未读来源。 | 提案 §5.4 |
| `servers/agent-api/src/services/workgroup/member-status-sync.ts`、`member-state-lock.ts`、`worktree-mode.ts` | **零改动** | 状态同步、成员状态锁与 Worktree 策略解析均复用既有实现；重试直接 `CREATING → ACTIVE`，不依赖恢复钩子。 | 提案 §6.2 |
| `servers/agent-api/src/migrations/**`、`index.ts` | **零改动** | 无集合/字段/索引变更；历史数据读取降级即可，无需回填迁移。 | 提案 §4.1；F23 |

**无需改动但需核对**：

- `servers/agent-api/src/services/workgroup/errors.ts`：不新增错误码，复用 `INVALID_PARAMS/INVALID_STATE/NOT_FOUND/WORKGROUP_CREATE_FAILED/WORKGROUP_MEMBER_START_FAILED`。
- `servers/agent-api/src/services/workgroup/harness-capability.ts`：重试沿成员既有 `agentConfig`，不重新探测 harness；编排者沿用组默认。
- `servers/agent-api/src/services/session.ts`：`startMemberSession` 仍复用 `create/addMessage/close`；补偿只读取会话快照，不改会话创建语义。

#### admin-api / controller-api / cloud-controller / agent-controller（零改动）

| 子项目 | 结论 | 理由 |
|---|---|---|
| `servers/admin-api` | 零改动 | 工作组为用户侧运行时数据，管理后台无读写面；不触达 admin-api 独占写集合。 |
| `servers/controller-api` | 零改动 | 仅透传既有 `session:command`（`acp:start/stop`、`git:worktree:remove`、`fs:remove-dir`），无新协议。 |
| `servers/cloud-controller` | 零改动 | 与云主机/工作负载生命周期无关。 |
| `packages/agent-controller` | 零改动 | 控制器已实现既有会话与 worktree 命令；本需求不新增 CLI 能力。 |

### 3.3 frontend

#### agent-web

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | ① 新增 `WorkgroupAgentConfigData`、`WorkgroupProjectWorkspaceData`、`WorkgroupMessagesReadResultData`；② `WorkgroupData` 增 `goal?: string`、`agentConfig?: WorkgroupAgentConfigData \| null`、`projectWorkspace?: WorkgroupProjectWorkspaceData \| null`（三字段仅详情请求，按既有运行态字段惯例声明为可选）；③ **`WORKGROUP_FIELDS` 保持不变**（侧边栏 15s 轮询不放大，尤其 `goal` 上限 32,000）；`goal`、`agentConfig`、`projectWorkspace` 统一只追加到详情 `WORKGROUP_DETAIL_FIELDS`（D3）；④ 新增 `MARK_WORKGROUP_MESSAGES_READ`、`DESTROY_WORKGROUP_MEMBER`、`RETRY_WORKGROUP_MEMBER` 及返回类型；⑤ 选择集不手工拼字符串，复用标准 fragment | 提案 §5.1、§5.7~§5.10；frontend-rules L1 |
| `apps/agent-web/src/graphql/generated/{schema,operations}.ts` | 生成物 | 契约变更后执行 `pnpm --dir apps/agent-web run graphql:codegen` 再生成（禁止手改）；`graphql:check` + `tsc -b` 必须零错误。 | frontend-rules L1 |
| `apps/agent-web/src/pages/WorkgroupPage.tsx` | 修改 | ① `SessionView` 的 `key` 收敛为 `selectedMember.sessionId`；传入 `readOnlySyncToken = \`${selectedMember.state}:${selectedMember.sessionStatus ?? ''}:${workgroup.status}\``；② 头部挂载 `<WorkgroupEnvironmentSummary workgroup={workgroup} />`（可折叠目标/组默认配置/项目工作区/控制器/工作目录策略）；③ `WorkgroupDashboardTab` 增 `groupAgentConfig={workgroup.agentConfig}`、`onRetryMember`/`onDestroyMember`；④ `WorkgroupMessagesTab` 增 `unreadForHuman={workgroup.unreadForHuman}`；⑤ `WorkgroupGraphTab` 增 `selectedSlug={selectedMember?.slug ?? null}` 与 `onSelectMember={handleSelectMember}`，人类节点复用既有 `handleSelectMember`（其内部按 `kind === 'HUMAN'` 切 `messages`，无独立 `handleSelectHuman`）；⑥ 新增 `handleRetryMember`/`handleDestroyMember` mutation → `refetch()`，失败文案就地/ toast 展示；⑦ 无会话 `FAILED` 成员的左栏空态文案改为「无会话失败成员可点击『重试拉起』恢复；有会话失败请使用『继续』」 | 提案 §5.5、§5.7~§5.9；PRD 功能点 1~7/9 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① `SessionViewProps` 增可选 `readOnlySyncToken?: string`；② 新增 `useEffect` 监听 token，跳过首次挂载，token 变化时 `refetchSessionRef.current()`（refetch 恒 network-only），不重建 `EventSource`；③ SSE `status` 处理补「进入 `ended/disconnected/error`」与「从终态回到 `connecting/running/idling`」两个边沿的 `GET_SESSION` 重拉；去重键为 `token ?? 'standalone'` + 边沿状态，独立会话（token undefined）仍按边沿重拉，不被抑制；④ 保持 SSE effect 依赖不含 token；⑤ `sessionLoading && !sessionData` 才展示骨架，refetch 期间保留已渲染数据 | 提案 §5.5；F12/F13 |
| `apps/agent-web/src/components/session/InputBox.tsx` | **零改动（复用）** | 草稿已按 `sessionId` 持久化到 `session_input_<sessionId>`；只读期间输入区按现有规则收起，恢复可写后挂载即还原。本期不改变其存储语义。 | 提案 §5.5；F18 |
| `apps/agent-web/src/components/workgroup/WorkgroupEnvironmentSummary.tsx` | 新增 | 可折叠头部摘要：默认折叠展示目标首行 + 关键环境胶囊；展开展示完整目标（`whitespace-pre-wrap break-words`、`min-w-0`）、组默认 Harness/模式/模型（空值显示「默认模式/默认模型」）、项目工作区名称/路径（等宽、`break-all`）、控制器名、现有工作目录策略；缺失降级 `未记录/环境不可用或已删除`；原生可聚焦按钮 + `aria-expanded`；字号 ≥12px | 提案 §5.8；ui-ux-standards |
| `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` | 修改 | ① 新增 `groupAgentConfig` 入参；`MemberConfigCapsule` 改为 `effective = member.agentConfig ?? groupAgentConfig`：继承 →「继承」+ 实际 `harnessLabel · 模式 · 模型`（`title` 注明继承自组默认），覆盖 → 自身快照；两者皆空 →「继承 · 组默认配置未记录」；② 新增 `onRetryMember`/`onDestroyMember` 与 `destroyingSlug`/`retryingSlug`，统一 `busyRef` 与「继续」「催促」共享互斥；③ 重试入口为 `!archived && kind !== 'HUMAN' && state === 'FAILED' && !sessionId`（**包含历史无会话失败编排者**；有 `sessionId` 的 FAILED 只显示「继续」）；④ 销毁入口仅 `!archived && kind === 'MEMBER'`（编排者/人类不提供），点击打开二次确认；⑤ 无会话 FAILED 提示文案区分「可重试拉起」与「继续」；操作失败就地展示原因 | PRD 功能点 2/7；提案 §5.3、§5.9 |
| `apps/agent-web/src/components/workgroup/WorkgroupMemberDestroyDialog.tsx` | 新增 | 销毁二次确认弹窗：说明「立即停止工作、会话转只读回看、不删除工作副本」；确认/取消；`loading` 禁用重复提交；复用现有 Dialog 视觉与语义 token | PRD 功能点 7；ui-ux-standards §5 |
| `apps/agent-web/src/components/workgroup/WorkgroupMessagesTab.tsx` | 修改 | ① 接收者改为多选复选面板：活跃区（`ACTIVE` 可选；`CREATING` 标注「创建中」不可选）→ 失效区（`DESTROYED/FAILED` 标注「已销毁/拉起失败」、默认折叠、不可选）；`@all` 与具体成员互斥、去重；默认接收者 `@orchestrator` 为 ACTIVE 时 `['orchestrator']`，否则首个 ACTIVE 成员；无 ACTIVE 成员时空选择、禁止发送并提示「暂无可用接收者」；全部取消且存在可选成员时回退默认；② textarea `onKeyDown`：`(ctrlKey||metaKey)&&Enter` 触发提交，`sending`/空正文/`archived` 短路；提示「发送 Ctrl/Cmd + Enter」；③ 顶部「全部标为已读」按钮，`unreadForHuman===0 || marking` 禁用，成功后 refetch 详情与列表；④ 筛选/排序：仅看未读、按成员（匹配 `sender` 或 `receivers`；广播 `receivers=[]` 视为命中任意成员）、最新在前（默认）/最早在前（本地 `useMemo` 派生，不改 props）；⑤ 正文缓存按消息 id 保留，切换排序/筛选不清空；发送框不卸载、草稿不丢 | PRD 功能点 4/5；提案 §5.7；F14 |
| `apps/agent-web/src/lib/workgroup-messages.ts` | 新增 | 纯函数：`resolveDefaultReceivers(members)`、`partitionReceivers(members)`、`filterAndSortMessages(messages, { unreadOnly, memberSlug, order })`；广播消息在成员筛选下命中任意成员；失效成员不可选；输入不变返回稳定结果（便于 `useMemo`） | 提案 §5.7；TDD §4.1 |
| `apps/agent-web/src/lib/workgroup-config.ts` | 新增 | 纯函数：`resolveEffectiveMemberAgentConfig(member, group)`（继承回退、空串/null → 默认模式/模型）、`memberConfigSource(member)`（继承/覆盖）；禁止组件内复制判定 | 提案 §5.9；TDD §4.1 |
| `apps/agent-web/src/lib/workgroup-graph.ts` | 修改 | 新增纯函数：`computeWorkgroupRanks(graph)`（初始 `human=0`、`orchestrator=1`、其余=2；按无序节点对聚合双向消息条数、取主导方向（条数多者；平手首次出现）；单趟松弛仅抬高非人类/非编排者目标；rank 压缩为连续 `0..n`）与 `buildWorkgroupLayoutEdges(graph, ranks)`（仅取 `rank[source] < rank[target]` 的主导边；无递增入边节点锚定「最近非空更低层」首个节点）；保持 `buildWorkgroupGraph` 输出不变 | 提案 §5.6；F16 |
| `apps/agent-web/src/components/workgroup/WorkgroupGraphTab.tsx` | 修改 | ① 新增 `selectedSlug?: string \| null`、`onSelectMember?: (member) => void` / `onSelectHuman?: () => void`；② `layoutGraphNodes` 的 `dependsOn` 改用 `buildWorkgroupLayoutEdges`，渲染边仍用完整 `graph.edges`；③ `onNodeClick` 按 slug 找成员并回调：成员 → 切左侧会话，`human` → 切群消息；④ 节点卡片 `cursor-pointer`、`aria-label`、选中描边；保留 `nodesDraggable=false`；⑤ 无消息时仍展示「人类 → 编排者 → 成员」层级与空关系说明 | PRD 功能点 9；提案 §5.6；F16 |
| `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 修改 | `GOAL_MAX_LENGTH = 32000`；textarea 保留 `maxLength`，新增字数计数（`text-xs tabular-nums`，接近上限用 `warning` 语义色）；提交前仍以服务端为准；超限错误就地展示 | PRD 功能点 8；提案 §5.10；F17 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupTabs.test.tsx` | 修改 | 新增 T-WGFB-WEB2/4/5/6/8：继承/覆盖生效配置、多选/失效分组/默认接收者、快捷发送/全部已读/筛选排序、重试/销毁入口与互斥、拓扑点击/选中高亮；**T-WGFB-WEB6 断言历史无会话失败编排者展示「重试拉起」且不展示「销毁」**；既有 #648/#760/#761 用例零回归 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupEnvironmentSummary.test.tsx` | 新增 | T-WGFB-WEB1：折叠/展开、完整目标换行、默认模式/模型、工作区/控制器缺失降级、无编辑入口 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupMemberDestroyDialog.test.tsx` | 新增 | T-WGFB-WEB6b：二次确认文案、取消不提交、loading 禁用重复提交 | TDD §4.1 |
| `apps/agent-web/src/components/workgroup/__tests__/CreateWorkgroupDialog.test.tsx` | 修改 | T-WGFB-WEB9：32,000 上限、字数计数、超限提示；既有三选一/提交用例零回归 | TDD §4.1 |
| `apps/agent-web/src/lib/__tests__/workgroup-messages.test.ts` | 新增 | T-WGFB-WEB4/5：默认接收者回退、失效不可选、广播筛选命中、排序稳定、未读筛选 | TDD §4.1 |
| `apps/agent-web/src/lib/__tests__/workgroup-config.test.ts` | 新增 | T-WGFB-WEB2：继承回退、空串/null 默认、覆盖来源 | TDD §4.1 |
| `apps/agent-web/src/lib/__tests__/workgroup-graph.test.ts` | 修改 | T-WGFB-WEB7：无消息三层、双向边主导方向、三节点环无反转、rank 压缩无空层、孤立成员锚定最近非空更低层、自环跳过 | TDD §4.1 |
| `apps/agent-web/src/pages/__tests__/WorkgroupPage.test.tsx` | 修改 | T-WGFB-WEB3/8：`SessionView` key 仅 sessionId、`readOnlySyncToken` 透传、环境摘要挂载、拓扑回调切换会话/群消息、成员兜底 mutation 后 refetch；既有归档/删除用例零回归 | TDD §4.1 |
| `apps/agent-web/src/components/session/__tests__/SessionView.readonly.test.tsx` | 修改 | T-WGFB-SESS1/2：token 变化触发一次 network 重拉且不重建 `EventSource`；SSE 终态/恢复边沿重拉；只读期间输入区收起、恢复后草稿还原（沿用 InputBox localStorage） | 提案 §5.5；F13/F18 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupUxFallback.browser.test.tsx` | 新增 | T-WGFB-WEB-B1：`VIEWPORTS.MOBILE_NARROW`（320px）与 375px 下环境摘要长目标/长路径、群消息多选面板、拓扑节点卡片、成员兜底按钮无横向溢出（`expectNoHorizontalOverflow`） | frontend-testing-architecture §2/§4 |

#### admin-web（零改动）

无改动。理由：本需求全部落在前台工作组操作面与 agent-api；`admin-web` 无工作组页面，codegen 仅加载 `contracts/admin-*.graphql`。

### 3.4 infra（部署 / 数据 / 可观测性 / 环境变量）

| 项 | 内容 |
|---|---|
| 数据迁移 | **无新增迁移**。`workgroups.goal/agentConfig/controllerWorkspaceId`、`workgroupmembers` 状态机、`workgroupmessagereads` 唯一索引均已存在；历史缺失值读取时降级。 |
| 契约/代码生成 | `contracts/workgroup.graphql` 变更 → agent-api 手写 schema 双写 → `apps/agent-web` 再生成 `generated/*.ts`（L1 门禁）。 |
| 依赖 | 无新增 npm 依赖（后端复用既有 Mongoose/Redis 命令通道；前端复用 dagre/ReactFlow）。 |
| Aspire / 部署产物 | `aspire/`、`deploy/k8s`、`deploy/images` 零变更；无新端口/新服务。 |
| 日志 | 新增/复用 `component: 'workgroup-lifecycle'` / `'workgroup-message-read'`；事件：`workgroup create rollback started/succeeded`、`workgroup create rollback worktree failed`（warn）、`workgroup member destroyed by user`、`workgroup member retry started/succeeded/failed`、`workgroup messages marked read`。字段：`workgroupId/memberId/memberSlug/memberKind/state/sessionId/markedCount/unreadForHuman/controllerId`；错误对象进 `err`。级别：一次操作至多一次 `info`；失败/回滚失败 `warn`/`error`；不打印消息正文与完整提示词。 |
| 链路 | 无新增 span/事件；详情页 5s 轮询与侧边栏 15s 轮询频率不变。 |
| 环境变量 | **无新增/无变更**（§7.4）。 |
| 发布顺序 | agent-api（含契约/读模型/新 mutation）→ agent-web。 |
| 回滚 | 见 §7.2；无迁移与集合变更，回滚代码即可；已执行的失败补偿删除不可恢复（符合「不残留残废组」语义）。 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改 | T-WGFB1~7（长度、归一、读模型、补偿、销毁、重试、全部已读） | 提案 §5 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | T-WGFB9（契约双写） | 提案 §3.1 |
| `servers/agent-api/src/graphql/resolvers/workgroup.test.ts` | 修改 | T-WGFB8（resolver/选择集/错误文案） | 提案 §3.1 |
| `servers/agent-api/src/services/workgroup/platform-servers.test.ts`（如存在则修改；否则在 `orchestrator-tools.test.ts`） | 修改 | T-WGFB10：工具描述包含 32,000 上限、无 `maxLength` JSON Schema | 提案 §3.2 |
| `apps/agent-web/src/components/workgroup/__tests__/WorkgroupUxFallback.browser.test.tsx` 及既有 `Workgroup*.test.tsx`、`SessionView.readonly.test.tsx` | 新增/修改 | T-WGFB-WEB1~9、T-WGFB-WEB-B1、T-WGFB-SESS1~2（见 §5） | frontend-testing-architecture |
| `tests/api/src/agent-api/workgroup-ux-fallback.test.ts` | 新增 | API-WGFB1~29，细则见独立 spec | 提案 §3/§5；F22 |
| `tests/api/src/agent-api/workgroup-ux-fallback-support.ts` | 新增 | 复用 `workgroup-optimization.test.ts` 的 fake controller 样板并补充 `failWorktreeAdd`/`respondStop` 等变体；不修改既有测试断言 | tests/api/AGENTS.md |
| `tests/e2e/src/workgroup-ux-fallback.spec.ts` | 新增 | E2E-WGFB1（`isolated`，1 条黄金路径）：建组（长目标）→ 详情头部展示目标/环境 → 群消息一键全部已读；不扩 `@smoke` | PRD 功能点 1/5；frontend-testing-architecture §6 |
| 既有套件 | 回归 | agent-api 全量单测、agent-web unit+browser、`tests/api` 串行全量；重点 `workgroup.test.ts`、`workgroup-optimization.test.ts`、`workgroup-worktree-modes.test.ts`、`WorkgroupPage.test.tsx`、`WorkgroupTabs.test.tsx`、`SessionView.readonly.test.tsx` 零回归。 | common-rules Test Pitfalls |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261213-feat-workgroup-ux-fallback-api-spec.md]]。

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」：一个行为 → 一个测试 → 最小实现 → 全绿后重构。

- **红（先写测试）落点**：
  - **长度与归一（T-WGFB1~2）**：`goal` / `initial_prompt` 等于 32,000 通过、超 1 字符拒绝；`status_update.description` 仍 2,000；`normalizeGroupAgentConfig` 对 `undefined/null/{}/缺 acpServerType/空串 mode` 的归一矩阵。
  - **读模型（T-WGFB3）**：`assembleViews` 无 `withEnvironment` 时零 join；有 `withEnvironment` 时批量 join；工作区行缺失 / 控制器行缺失 / 控制器不匹配 → `null`；`goal` 缺失 → `''`。
  - **建组补偿（T-WGFB4）**：`Workgroup.create` 后成员行创建失败、`startMemberSession` 失败、会话激活失败；级联删除顺序；`GROUP_SHARED` 组级副本回滚；`PER_MEMBER` 编排者独立副本回滚；回滚失败仅 warn；`orchestratorMemberId` 回写失败不回滚。
  - **成员兜底（T-WGFB5~6）**：用户销毁在归档组的判定先于幂等；HUMAN/ORCHESTRATOR 拒绝；CAS 并发失败；关会话失败不阻断；worktree 未删除。重试仅 `FAILED && !sessionId`；有会话 FAILED → `INVALID_PARAMS`；非 FAILED → `INVALID_STATE`；GROUP_SHARED 副本不可用 → CAS 前 `INVALID_STATE` 且零副作用；CAS 清 `failReason`；**历史缺 `agentConfig` 时用 `normalizeGroupAgentConfig` 校验，缺失且成员无快照 → 可读 `INVALID_STATE`**；失败先条件回写再透传；编排者成功后回写 `orchestratorMemberId`。
  - **全部已读（T-WGFB7）**：候选集合口径；差集批量 upsert；`markedCount=upsertedCount`；重复调用 0；`unreadForHuman` 准确；其他成员已读不变；归档组可调用。
  - **契约/resolver（T-WGFB8~9~10）**：三类型/三字段/三 mutation 双写；选择集判定；`createWorkgroup`/`archiveWorkgroup` 透传 `withRuntime/withEnvironment`、`destroyWorkgroupMember`/`retryWorkgroupMember` 透传成员根对象运行态；`Workgroup.agentConfig` 字段 resolver 生效（登记 `resolvers/index.ts`）；MCP 描述含 32,000 且无 `maxLength`。
  - **前端纯函数（T-WGFB-WEB2/4/5/7）**：生效配置回退；默认接收者/失效分组/广播筛选/排序；rank 主导方向/压缩/锚定。
  - **前端交互（T-WGFB-WEB1/3/6/8/9、SESS1~2、WEB-B1）**：环境摘要折叠/降级；`SessionView` key 与 token；成员兜底入口与确认；拓扑点击；字数计数；只读态重拉不重建 SSE；窄视口无溢出。
- **绿（最小实现）**：一次只满足当前测试（例如先让 `goal` 边界通过，再补 `initial_prompt`；先让销毁归档优先通过，再补 CAS；先让无消息三层通过，再补双向边主导方向）。
- **重构**：全绿后收敛单一来源——读模型装配集中 `assembleViews`；长度常量集中 `service.ts` 顶部；成员兜底状态机集中 `destroyMemberCore`/`retryMember`；全部已读集中 `markAllMessagesReadForHuman`；前端配置/消息/图分层分别集中 `lib/workgroup-config.ts`、`lib/workgroup-messages.ts`、`lib/workgroup-graph.ts`。**RED 状态不重构。**
- **状态语义回填断言**（common-rules Test Pitfalls）：
  - `WorkgroupView` 增字段后回填 `service.test.ts` 与 API 既有 `WORKGROUP_FIELDS` 查询（既有查询不请求新字段也应通过）。
  - `destroyMember` 拆分后回填 `role_destroy` 既有断言，确保编排者/人类保护与幂等语义零回归。
  - `markRead` 返回计数后回填既有 `message_body`/`messages_unread` 调用断言（忽略返回值不报错）。
  - `SessionView` key 收敛后回填 `WorkgroupPage.test.tsx` 的 mock 与 `SessionView.readonly.test.tsx` 的 SSE 用例（状态变化不再触发 mock 重挂载）。

### 4.2 DDD 领域模型落点（Domain Model Sync）

上游已同步以下领域事实，本计划**不新增/不修改**；实现期以代码为准核对，发现偏差在本分支回写：

1. `C0/00` 不变量 22：建组失败补偿覆盖 `Workgroup.create` 后全段、级联删除顺序、组级/编排者独立副本回滚、`orchestratorMemberId` 回写失败不回滚 → 对应 `createGroupCore` 补偿（F4/F5）。
2. `C0/00` 不变量 23：用户侧销毁/重试的双键定位、归档优先、CAS 清 `failReason`、GROUP_SHARED 前置校验、编排者回写、`WorkgroupError` 透传 → 对应 `destroyMemberCore`/`retryMember`（F6）。
3. `C0/00` 不变量 24：`goal` 非空归一 `''`、`agentConfig` 可空归一 `null`、`projectWorkspace` 读时 join 降级 → 对应 `normalizeGroupAgentConfig`/`assembleViews`/`Workgroup.agentConfig` resolver（F3/F7）。
4. `C0/00` 不变量 25：全部已读口径、幂等、归档可用、不改变他人未读、不触发调度 → 对应 `markAllMessagesReadForHuman`（F8）。
5. `C0/01` 字段明细：`goal`/`agentConfig`/`projectWorkspace` 投影、成员状态机 `FAILED → CREATING → ACTIVE`、错误码表 → 对应契约与 resolver（F1/F2/F21）。
6. `C0/00` 口径陷阱 23~26：建组失败不再保留组、「继续」≠「重试拉起」、销毁≠删工作副本、只读投影≠新增事实源 → 对应前端按钮条件与测试断言。

回写原则：领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档；若实现严格按上述口径落地且无偏差，则领域模型保持零 diff（在 PR 描述中说明「已核对，无回写」）。

## 5. 测试矩阵

> 命名空间 **WGFB**（Workgroup UX Fallback）：`T-WGFB*` 后端单测、`T-WGFB-WEB*` 前端 unit、`T-WGFB-WEB-B*` 真实浏览器、`T-WGFB-SESS*` SessionView、`API-WGFB*` API 集成、`E2E-WGFB1` E2E；全仓检索 `WGFB` 无冲突。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| unit（agent-api） | T-WGFB1 | 长文本边界 | `goal` / `initial_prompt` = 32,000 通过、32,001 拒绝且文案含上限；`status_update.description` 仍 2,000；MCP 工具描述含 32,000 且无 `maxLength` |
| unit（agent-api） | T-WGFB2 | 组配置归一 | `normalizeGroupAgentConfig(undefined/null/{})` → null；缺 `acpServerType` → null；`modeId/modelId` 非字符串 → `''`；`assembleViews` 与字段 resolver 双归一 |
| unit（agent-api） | T-WGFB3 | 读模型投影 | 无 `withEnvironment` 零 join；有则按 `_id in` 批量 join；工作区/控制器缺失或不匹配 → null；`goal` 缺失 → `''`；`projectWorkspace.controllerName` 可空 |
| unit（agent-api） | T-WGFB4 | 建组补偿 | `Workgroup.create` 后成员行失败/会话拉起失败/激活失败均级联删除 reads→messages→members→groups；组级与编排者独立副本回滚；回滚失败仅 warn；`orchestratorMemberId` 回写失败不回滚；`WorkgroupError` 透传、非业务归一 `WORKGROUP_CREATE_FAILED` |
| unit（agent-api） | T-WGFB5 | 用户销毁 | 归档判定先于 `DESTROYED` 幂等；HUMAN/ORCHESTRATOR → `INVALID_PARAMS`；跨组 memberId → `NOT_FOUND`；CAS 并发失败 → `INVALID_STATE`；关会话失败不阻断；不调用 worktree remove |
| unit（agent-api） | T-WGFB6 | 重试拉起 | 仅 `FAILED && !sessionId`；有会话 FAILED → `INVALID_PARAMS`；非 FAILED/归档 → `INVALID_STATE`；GROUP_SHARED 不可用 → CAS 前拒绝且零副作用；历史缺 `agentConfig` 且成员无快照 → 可读 `INVALID_STATE`；CAS 清 `failReason`；成功 ACTIVE + `sessionId`；失败先条件回写再透传；编排者回写 `orchestratorMemberId` |
| unit（agent-api） | T-WGFB7 | 全部已读 | 仅 `@人类` 未读候选；差集 upsert；`markedCount=upsertedCount`；重复 0；`unreadForHuman` 准确；其他成员未读不变；归档组可调用；不触发 `dispatchMessage` |
| unit（agent-api） | T-WGFB8 | resolver 选择集 | 请求 `projectWorkspace` 时 `withEnvironment=true`；未请求 false；`createWorkgroup`/`archiveWorkgroup` 透传 `withRuntime/withEnvironment`；`destroyWorkgroupMember`/`retryWorkgroupMember` 成员根对象运行态按字段名判定；`Workgroup.agentConfig` 归一；`wrap` 文案透传 |
| unit（agent-api） | T-WGFB9 | 契约双写 | 三类型/三字段/三 mutation 与手写 schema 逐字段一致；`goal: String!`、`agentConfig`/`projectWorkspace` 可空 |
| unit（agent-api） | T-WGFB10 | MCP 描述 | `workgroup_create.goal` / `role_create.initial_prompt` 描述含 32,000；无 JSON Schema `maxLength`；无新增参数 |
| 前端 unit | T-WGFB-WEB1 | 环境摘要 | 折叠/展开；目标首行与完整目标；组默认 Harness/模式/模型；工作区名称/路径/控制器；缺失降级；无编辑入口 |
| 前端 unit | T-WGFB-WEB2 | 继承配置 | `member.agentConfig == null` → 继承 + `groupAgentConfig` 生效值；空串/null → 默认模式/模型；覆盖 → 自身快照；两者皆空 → 未记录 |
| 前端 unit | T-WGFB-WEB3 | 页面 key/参数 | `SessionView` key 仅 `sessionId`；`readOnlySyncToken` 由 state/sessionStatus/group.status 组合；切换成员重新挂载目标会话；环境摘要/Dashboard/Messages/Graph 参数透传 |
| 前端 unit | T-WGFB-WEB4 | 接收者多选 | 默认 `orchestrator`（ACTIVE）；非 ACTIVE 回退首个 ACTIVE；无活跃禁用发送；`@all` 互斥；失效成员折叠/不可选；发送成功恢复默认 |
| 前端 unit | T-WGFB-WEB5 | 消息操作 | `Ctrl/Cmd+Enter` 发送、空正文/发送中/归档短路；全部已读按钮禁用条件与成功后收敛；仅看未读/按成员（广播命中）/排序；正文缓存与草稿不丢 |
| 前端 unit | T-WGFB-WEB6 | 成员兜底入口 | 无会话 FAILED（含历史失败编排者）显示重试；有会话 FAILED 只显示继续；HUMAN/ORCHESTRATOR/归档不显示销毁；busy 互斥；确认弹窗取消不提交 |
| 前端 unit | T-WGFB-WEB7 | 拓扑 rank 纯函数 | 无消息 `human 0 / orchestrator 1 / member 2`；双向边取主导方向；三节点环无反转；rank 压缩无空层；孤立成员锚定最近非空更低层；自环跳过 |
| 前端 unit | T-WGFB-WEB8 | 拓扑联动 | 点击成员切换左侧会话并高亮；点击人类切群消息；归档组仍可点击；选中态描边 |
| 前端 unit | T-WGFB-WEB9 | 长文本计数 | `GOAL_MAX_LENGTH=32000`；计数展示；接近上限 warning；超限错误保留对话框 |
| 前端 unit | T-WGFB-SESS1 | 只读 token | token 变化触发一次 `GET_SESSION` network 重拉；首次挂载不重复；不重建 `EventSource` |
| 前端 unit | T-WGFB-SESS2 | SSE 边沿 | 进入终态与从终态恢复均重拉；`readOnlySyncToken` 有值时按 token 去重，独立会话（undefined）仍按边沿重拉；只读期间输入区收起、恢复后草稿还原 |
| browser（L2） | T-WGFB-WEB-B1 | 窄视口 | 320px/375px 环境摘要长目标/长路径、群消息多选、拓扑节点、成员兜底按钮无横向溢出 |
| API 集成 | API-WGFB1~29 | 见独立 spec | [[20261213-feat-workgroup-ux-fallback-api-spec.md]] §4 |
| E2E | E2E-WGFB1 | 跨服务黄金路径 | 建组（长目标）→ 详情头部展示目标/环境 → 群消息一键全部已读（`isolated`；≤1 条，不扩 `@smoke`） |
| 回归 | 既有全量 | 零回归 | `tests/api` 串行全量；`workgroup.test.ts`/`workgroup-optimization.test.ts`/`workgroup-worktree-modes.test.ts`；前端 Workgroup 全套 + `SessionView.readonly.test.tsx` |

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本期**无集合/字段/索引变更**，本节只给数据事实与执行顺序。

| 集合/对象 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `workgroups.goal` | agent-api 唯一写方 | 既有 `String required` | 首次透出；上限 32,000；历史缺失/null 装配归一 `''` | 无 |
| `workgroups.agentConfig` | agent-api | 既有嵌套子文档 | 首次透出（不暴露 `initNewWorktree`）；缺失/空对象/缺 `acpServerType` → `null` | 无 |
| `workgroups.controllerWorkspaceId` + `controllerworkspaces` / `controllers` | agent-api | 既有字段/集合 | 读时 join 摘要；不落库、不缓存；缺失降级 null | 无 |
| `workgroupmembers.state` | agent-api | 既有四态 | 新增用户侧转移：`CREATING/ACTIVE/FAILED → DESTROYED`（销毁）、`FAILED → CREATING → ACTIVE`（重试） | 无 |
| `workgroupmessagereads` | agent-api | 既有唯一索引 `(messageId, memberSlug)` | 批量 upsert `(messageId,'human')`；唯一索引吸收并发 | 无 |
| 建组失败补偿 | agent-api | 无删除路径 | 按 `workgroupId` 级联删除 `workgroupmessagereads → workgroupmessages → workgroupmembers → workgroups`；副本 best-effort 回滚 | 无 |

**执行顺序**：

1. Phase 0：改契约与手写 schema → `pnpm --dir apps/agent-web run graphql:codegen`（生成物同提交）→ `graphql:check` + `tsc -b`。
2. Phase 1：长度常量/归一/读模型装配 + 单测；**无迁移**，历史数据直接降级读取。
3. Phase 2/3/4：补偿清理、成员兜底、全部已读、GraphQL 暴露（无额外迁移）。
4. Phase 5~7：前端基础能力、交互、拓扑（无迁移）。
5. Phase 8：API 集成/E2E；领域模型 6 条口径核对；无回写则在 PR 描述标注「已核对，无回写」。

**数据安全**：

- 失败补偿删除仅作用于「本次请求刚创建、且编排者从未成功激活」的工作组；删除前按 `workgroupId` 精确过滤，删除幂等。
- 会话激活成功后的 `orchestratorMemberId` 回写失败不触发删除（组已可用），仅告警。
- 不做物理删除会话记录（`startMemberSession` 已 `ended` 保留审计）；不删除 worktree 登记前/运行中的其他组数据。
- 无索引变更，不存在 `drop`/重建风险；回滚代码可忽略新增读投影。

## 7. 上线单

### 7.1 发布步骤

1. **前置门禁**：
   - `pnpm --dir apps/agent-web run graphql:codegen`
   - `pnpm --dir apps/agent-web run graphql:check`
   - `pnpm --dir apps/agent-web run build`（`tsc -b`）
   - `pnpm --dir apps/agent-web run lint`
   - `pnpm --dir apps/agent-web test`
   - `pnpm --dir servers/agent-api test`
   - `pnpm --dir servers/agent-api run build`
   - `tests/api` 串行全量通过（含新增 `workgroup-ux-fallback.test.ts`）
2. **发版顺序**（向后兼容，逐个发布）：
   1. **agent-api**：契约手写 schema、读模型、补偿清理、三个新 mutation、长度常量、MCP 描述。旧前端不请求新字段、不调用新 mutation，行为不变。
   2. **agent-web**：环境摘要、继承配置、SessionView key/只读同步、群消息面板、成员兜底、长文本计数、拓扑分层。依赖同版本 agent-api 返回新字段与新 mutation。
3. **无灰度开关**：本需求为增量契约与前端交互，无运行期开关；如前端异常按 §7.2 回退。
4. **验证冒烟**（真实环境，按 PRD 成功标准）：
   1. 新建工作组（目标 > 2,000 字）：详情头部可折叠展示目标首行；展开后完整目标、组默认 Harness/模式/模型、项目工作区名称/路径、控制器与工作目录策略均可见；无编辑入口。
   2. 继承成员行展示「继承」+ 实际生效 Harness/模式/模型；覆盖成员行展示「覆盖」+ 自身快照；组默认模式/模型为空时显示默认。
   3. 在成员会话输入草稿未发送，触发成员失败/空闲或工作组归档：会话不整块重建，草稿与滚动位置保留；归档后只读回看，输入区收起。
   4. 群消息：多选多个接收者发送成功；失效成员默认收起且不可选；`Ctrl/Cmd+Enter` 发送；一键全部已读后未读徽标收敛；仅看未读/按成员筛选/最新在前切换正常，草稿不丢。
   5. 建组失败（模拟控制器/会话拉起失败）：工作组列表不新增该组；可立即重新建组；失败原因为可读文案。
   6. 成员兜底：无会话失败成员「重试拉起」成功转 ACTIVE；有会话失败成员仅「继续」；活跃失控成员「销毁」二次确认后转只读回看；编排者/人类无销毁入口；归档组无重试/销毁。
   7. 拓扑：无消息时呈现「人类 → 编排者 → 成员」层级；有双向消息时按主导方向分层、连线不重叠成团；点击成员切换左侧会话、点击人类切群消息，选中高亮。

### 7.2 回滚方案

1. **agent-web 回滚**：先回滚前端镜像/静态资源。旧前端不请求新增字段与 mutation，服务端新增字段不影响旧查询。
2. **agent-api 回滚**：如新后端异常，回滚至上一版本。新增字段/每个 mutation 均为增量；旧前端可继续工作。补偿清理已删除的失败组不会恢复（符合「不残留残废组」语义，不需要回滚数据）。
3. **契约回滚**：`contracts/workgroup.graphql` 为增量，回滚代码时保留契约不会破坏旧前端；如必须回滚契约，需同时回滚手写 schema 与前端生成物，按同版本发布。
4. **数据回滚**：无迁移与字段变更，无需数据回滚；`workgroupmessagereads` 新增记录为幂等已读事实，可保留。
5. **回滚验证**：旧前端创建工作组、查看详情、发送消息、归档/删除、继续/催促/Worktree 清理均正常；不出现 `Cannot query field` 或 `internal error`。

### 7.3 监控与告警

| 指标/日志 | 关注点 | 告警建议 |
|---|---|---|
| `workgroup create rollback started/succeeded` | 建组失败补偿频率 | 短时间激增告警（可能控制器/环境异常） |
| `workgroup create rollback worktree failed`（warn） | 组级/编排者独立副本回滚失败 | 出现即排查控制器 worktree 目录与磁盘权限 |
| `workgroup member destroyed by user` | 用户销毁频率与成员类型 | 异常高频或 ORCHESTRATOR/HUMAN 误判告警 |
| `workgroup member retry started/succeeded/failed` | 重试成功率与失败原因 | 失败率突增告警；关注是否停在 CREATING |
| `workgroup messages marked read` | `markedCount/unreadForHuman` | 持续错误或 `markedCount` 异常大时排查 |
| GraphQL `errors`（agent-api） | 新 mutation 错误码分布 | `INVALID_STATE`/`NOT_FOUND` 突增时排查并发/越权 |
| 详情查询耗时 | `projectWorkspace` +2 次批量 join | P95 明显上升时检查是否在所有列表查询请求了该字段 |

- 日志字段遵循 `contracts/observability.md`；错误对象进 `err`，不打印消息正文/提示词全文。
- 不新增指标端点；沿用既有日志采集。

### 7.4 环境变量清单

**无新增/无变更。** 本需求不引入新配置项；现有运行/测试环境变量保持：

| 变量 | 用途 | 变更 |
|---|---|---|
| `MONGODB_URI` | agent-api 数据；`tests/api` 断言/直写夹具 | 不变 |
| `REDIS_URL` | 会话命令/MCP relay；`tests/api` | 不变 |
| `INTERNAL_API_TOKEN` | `tests/api` 开户 | 不变 |
| `API_URL` / `CONTROLLER_API_URL` | `tests/api` 端地址 | 不变 |
| `OTEL_SERVICE_NAME` / `OTEL_EXPORTER_OTLP_ENDPOINT` | 观测（可选） | 不变 |
| `NODE_ENV` | 运行环境 | 不变 |

## 8. 代码事实核对与计划期裁决

### 8.1 代码事实（实现基线）

| ID | 事实（代码为权威） | 文件/位置 | 对本计划的影响 |
|---|---|---|---|
| F1 | `Workgroup` 契约未暴露 `goal`、组默认 `agentConfig`、项目工作区摘要 | `contracts/workgroup.graphql` `type Workgroup` | 新增只读投影 |
| F2 | 手写 schema 与契约逐字段双写，当前无三字段 | `servers/agent-api/src/graphql/schemas/workgroup.ts` | 同步增量并补双写测试 |
| F3 | `assembleViews` 当前只装配成员/消息/已读与可选运行态，无环境 join | `servers/agent-api/src/services/workgroup/service.ts` `assembleViews` | 扩 `withEnvironment` 选择集 |
| F4 | `createGroupCore` 在编排者拉起失败时仅把成员 CAS 置 `FAILED`，保留组行与成员行 | 同上 `createGroupCore` catch | 改为全段补偿清理 |
| F5 | `startMemberSession` 失败只关闭已创建会话，不删除 worktree | 同上 `startMemberSession` catch | 补偿时按会话快照回滚独立副本 |
| F6 | `destroyMember` 先判 `DESTROYED` 幂等再判 `ARCHIVED` | 同上 `destroyMember` | 用户侧需归档优先；抽出 `destroyMemberCore` |
| F7 | `markRead` 返回 `void`，`bulkWrite` 结果被忽略 | 同上 `markRead` | 返回 `upsertedCount/matchedCount` |
| F8 | `createMember` 的 `initial_prompt` 使用 `STATUS_DESCRIPTION_MAX_LENGTH=2000` | 同上 `createMember` | 改用 `MEMBER_INITIAL_PROMPT_MAX_LENGTH` |
| F9 | `create`/`createByUser` 的 `goal` 使用 `STATUS_DESCRIPTION_MAX_LENGTH=2000` | 同上 | 改用 `WORKGROUP_GOAL_MAX_LENGTH` |
| F10 | `resolvers/index.ts` 仅登记 `WorkgroupMember`，未登记 `Workgroup` | `servers/agent-api/src/graphql/resolvers/index.ts` | 新增 `Workgroup` 字段 resolver 必须登记 |
| F11 | `WorkgroupPage` 的 `SessionView` key 含成员 state 与组 status | `apps/agent-web/src/pages/WorkgroupPage.tsx` | 收敛为 `sessionId` + token |
| F12 | `SessionView` 的 `GET_SESSION` 为 `cache-and-network` 且无 `pollInterval` | `apps/agent-web/src/components/session/SessionView.tsx` | 需 token/SSE 边沿显式重拉 |
| F13 | SSE `status` 处理仅在恢复链路重拉，无通用终态边沿重拉 | 同上 | 补终态/恢复边沿 |
| F14 | 群消息接收者为单选 `<select>`，无快捷发送/全部已读/筛选/排序 | `apps/agent-web/src/components/workgroup/WorkgroupMessagesTab.tsx` | 升级交互 |
| F15 | Dashboard 继承成员仅显示「继承组默认配置」文案 | `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` | 接组默认配置展示生效值 |
| F16 | GraphTab 给所有节点 `dependsOn: []`，节点无点击回调 | `apps/agent-web/src/components/workgroup/WorkgroupGraphTab.tsx` | rank 分层 + 点击联动 |
| F17 | `CreateWorkgroupDialog` 的 `GOAL_MAX_LENGTH=2000` | `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 改 32000 + 计数 |
| F18 | `InputBox` 已按 `sessionId` 持久化草稿 | `apps/agent-web/src/components/session/InputBox.tsx` | 不重挂载即可保留草稿 |
| F19 | `rollbackProvisionedWorktree` 已实现 git remove → fs remove best-effort | `servers/agent-api/src/services/worktree-provisioner.ts` | 补偿直接复用 |
| F20 | `human-unread` 已是人类未读口径单一来源 | `servers/agent-api/src/services/workgroup/human-unread.ts` | 全部已读复用，仅补候选过滤导出 |
| F21 | 领域模型已写入 Issue #765 不变量 22~25 与口径陷阱 23~26 | `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`01-聚合与实体.md` | 本计划零领域模型改动 |
| F22 | 现有 `tests/api` 已有 fake controller / MCP relay / 建组 helpers | `tests/api/src/agent-api/workgroup-optimization.test.ts` | 新 spec 复用样板并补失败注入 |
| F23 | 无集合/字段/索引变更需求；`goal/agentConfig` 等字段已存在 | `servers/agent-api/src/models/workgroup.ts` 等 | 无迁移 |

### 8.2 计划期裁决

| ID | 问题 | 裁决 | 理由 |
|---|---|---|---|
| D1 | 用户侧销毁与 `role_destroy` 的归档/幂等顺序不同 | 抽出 `destroyMemberCore`，用户侧 `archivedBeforeIdempotent=true`，`role_destroy` 保持既有顺序 | 用户侧契约明确「归档组一律 `INVALID_STATE`，即使成员已 DESTROYED」；MCP 侧已有 `requireActiveMember` 归档拦截，保持行为零回归 |
| D2 | 建组补偿如何覆盖 `Workgroup.create` 之后全段 | 以 `Workgroup.create` 成功为补偿起点，统一 `try/catch` 包住成员行、会话、激活；`Workgroup.create` 自身失败只回滚已供给组级副本 | 避免组行先消失导致级联目标不可定位；与领域模型不变量 22 一致 |
| D3 | `goal/agentConfig/projectWorkspace` 是否进入侧边栏基础 fragment | **不进入** `GET_WORKGROUPS` 使用的 `WORKGROUP_FIELDS`；三者统一只追加到详情 `WORKGROUP_DETAIL_FIELDS`。服务端 `workgroups` 查询仍可被任何调用方按需请求这些字段（选择集决定是否 join），但前端基础列表 fragment 保持不变 | 技术提案 §5.1 明确锁定「侧边栏基础 fragment 不变」；`goal` 上限 32,000，若进入 15s 轮询会放大 `N × 32,000` 载荷并扩大既有列表测试夹具改动面 |
| D4 | `markRead` 返回计数的兼容性 | 返回 `{ upsertedCount, matchedCount }`；既有调用方忽略返回值；重复键冲突 catch 优先读回 `MongoBulkWriteError.upsertedCount/matchedCount`（部分成功时不少计），异常无计数时回退 `{ upsertedCount: 0, matchedCount: 0 }` | 不改变既有已读语义，仅新增可观测计数；并发两次合计 `markedCount` 等于实际未读数 |
| D5 | 重试失败如何避免停在 `CREATING` | catch 内**先**执行 `updateOne({ _id, state:'CREATING' }, { $set:{ state:'FAILED', failReason } })`（0 命中不覆盖 `DESTROYED`），再决定 `WorkgroupError` 透传或包装 `WORKGROUP_MEMBER_START_FAILED` | 吸收上游审核提醒 2；与既有 `createMember` 一致 |
| D6 | 编排者重试成功后的组级引用 | 成功后若 `Workgroup.orchestratorMemberId` 为空则 `$set` 该成员 `_id`；失败仅告警不回滚 | 历史残废组恢复后 MCP 装配需要组级引用；领域模型不变量 23 |
| D7 | 历史 `agentConfig` 空对象 | `normalizeGroupAgentConfig` 在 `assembleViews` 与 `Workgroup.agentConfig` 字段 resolver 双归一；`goal` 单独归 `''` | backend-rules 嵌套子文档空对象物化陷阱；上游审核提醒 3 |
| D8 | 长文本常量放哪里 | 放 `service.ts` 顶部并导出 `WORKGROUP_GOAL_MAX_LENGTH`/`MEMBER_INITIAL_PROMPT_MAX_LENGTH`；`STATUS_DESCRIPTION_MAX_LENGTH` 保持私有 2,000 | 单一来源、改动最小；MCP 工具描述只写文案不写 `maxLength` |
| D9 | `SessionView` 只读同步如何避免重复请求 | token effect 跳过首次；SSE 终态/恢复边沿用去重键 `readOnlySyncToken ?? 'standalone'` + 边沿状态记录最近一次重拉；独立会话（token undefined）不参与 token 去重，仍按边沿重拉；不把 token 加入 SSE effect 依赖 | 不重建 EventSource；避免工作组页双请求/闪烁，同时不误抑制独立会话 `/sessions/:id` 的终态重拉 |
| D10 | 群消息「全部取消」语义 | 存在可选成员时回退默认接收者；无活跃成员时保持空选择并禁止发送 | 避免空数组被服务端解释为广播；PRD 异常边界 |
| D11 | 拓扑无消息时是否保留所有节点 | 保留全部节点，初始层级 human 0 / orchestrator 1 / members 2；无递增入边成员锚定最近非空更低层 | 满足 PRD「不再一字排开」；避免 dagre 把孤立成员当根节点 |
| D12 | 是否新增 MCP 工具 | **不新增**；用户侧销毁/重试/全部已读仅 GraphQL | 不扩散角色级写权限面；提案 §3.2 |
| D13 | 是否新增迁移 | **不新增**；历史数据读取降级 | 字段/index 已存在；避免无意义回填与部署风险 |
| D14 | API 测试如何确定性触发建组失败 | 通过 fake controller `git:worktree:add` 失败（`failWorktreeAdd`）在 `Workgroup.create` 之后/之前触发；成功后失败分支由 T-WGFB4 单测 mock 覆盖 | API 层不伪造会话内部异常；单测覆盖 `startMemberSession` 后失败 |
| D15 | 归档组「草稿恢复」验收口径 | 归档为不可逆终态，不实现取消归档；草稿保留/恢复只在成员 `FAILED → ACTIVE`（继续）验收；归档仅验收只读回看、草稿保留、滚动不重置 | 与领域模型「归档不可逆」一致；吸收上游审核提醒 1 |
| D16 | 历史组缺组默认 `agentConfig` 时重试拉起 | `retryMember` 在 CAS 前用 `normalizeGroupAgentConfig(group.agentConfig)` 校验；组默认与成员快照均缺失时返回可读 `INVALID_STATE`（引导归档/删除后重建），不进入 `startMemberSession` | 避免 `startMemberSession` 读取 `group.agentConfig.acpServerType` 时空指针异常；历史数据降级口径 |

### 8.3 上游非阻断提醒处理

1. **PRD 归档场景「恢复可写后还原草稿」措辞**：按 D15 执行，不改 PRD 文案；实现与测试只把「恢复可写后还原」用于失败成员继续场景，归档场景验收「只读回看 + 草稿保留 + 滚动位置不重置」。
2. **`retryWorkgroupMember` 失败分支 CAS 回写**：按 D5 强制「先条件回写、再透传/包装」，避免停在 `CREATING`。
3. **领域模型概览与明细对齐 + Resolver 合并清单**：本计划不修改领域模型（F21）；实现新增 `Workgroup.agentConfig` 字段 resolver 时按 F10 在 `resolvers/index.ts` 登记 `Workgroup`。若实现发现概览与明细仍有细节差异，按代码事实回写。
4. **建组补偿流程图可读性微调**：技术提案已评审锁定，本计划不修改提案 Mermaid；实现按 §3.2 补偿条目与领域模型不变量 22 落地，流程图非实现阻塞项。

## 9. 验收 checklist

### 9.1 契约与后端

- [ ] `contracts/workgroup.graphql` 与手写 schema 逐字段一致；新增字段/类型/变更均为增量，无既有非空字段放宽或返回类型变化。
- [ ] `workgroup(id)` 请求 `goal/agentConfig` 零额外查询；仅请求 `projectWorkspace` 时固定 +2 次批量查询；工作区/控制器缺失降级 `null` 不抛错。
- [ ] 历史空 `agentConfig` 经 `normalizeGroupAgentConfig` 与字段 resolver 归一 `null`，不出现非空崩溃；历史空 `goal` 返回 `''`。
- [ ] 建组时 `Workgroup.create` 之后任一步失败：级联删除 members/messages/reads/group；组级与编排者独立副本 best-effort 回滚；`orchestratorMemberId` 回写失败不回滚；`workgroups` 查询不出现该组。
- [ ] `destroyWorkgroupMember`：归档判定先于已销毁幂等、HUMAN/ORCHESTRATOR 拒绝、非归档组 DESTROYED 幂等、CAS 并发拒绝；会话关闭失败不阻断；worktree 未被删除。
- [ ] `retryWorkgroupMember`：仅 `FAILED && !sessionId`；有会话失败 `INVALID_PARAMS`；GROUP_SHARED 不可用 CAS 前 `INVALID_STATE` 且零副作用；CAS 清 `failReason`；成功 ACTIVE + `sessionId`；失败回写 FAILED + failReason；编排者成功后补齐 `orchestratorMemberId`。
- [ ] `markWorkgroupMessagesRead`：仅标记 `@人类` 未读；`markedCount` 取 `upsertedCount`；`unreadForHuman` 准确；归档组可调用；其他成员未读不变。
- [ ] `goal` / `initial_prompt` 32,000 边界（等于上限通过、超 1 字符拒绝）在 GraphQL 与 MCP 两条入口一致；短文本上限不变。

### 9.2 前端

- [ ] 详情页头部可折叠展示目标、组默认 Harness/模式/模型、项目工作区名称/路径、控制器与工作目录策略；缺失降级「未记录/环境不可用」；无编辑入口。
- [ ] 继承成员展示「继承」+ 实际生效配置；覆盖成员展示「覆盖」+ 自身快照；空模式/模型显示默认。
- [ ] `SessionView` key 仅 `sessionId`；成员状态变化/归档不卸载重建；`readOnlySyncToken` 变化与 SSE 终态边沿均触发 `GET_SESSION` network 重拉且不重建 EventSource。
- [ ] 只读期间输入区收起、草稿保留；恢复可写后草稿还原；滚动容器位置不重置。
- [ ] 群消息多选、`@all` 互斥、失效成员折叠不可选、`Ctrl/Cmd+Enter`、全部已读、仅看未读/成员筛选/倒序均可用；草稿不丢；`@orchestrator` 非 ACTIVE 时回退首个活跃成员，无活跃成员禁止发送。
- [ ] 成员兜底：无会话 FAILED 显示「重试拉起」；有会话 FAILED 仅「继续」；MEMBER 可销毁并二次确认；HUMAN/ORCHESTRATOR/归档组不提供；操作中入口禁用。
- [ ] 新建工作组目标 32,000 字符、字数计数、超限提示；长目标详情页/成员提示不横向溢出。
- [ ] 拓扑无消息三层；双向边主导方向、无布局环、无空层断锚；点击成员切换会话、点击人类切群消息、选中高亮；归档组仍可点击。

### 9.3 测试与交付

- [ ] `pnpm --dir apps/agent-web run graphql:check`、`build`、`test`（unit + browser）通过。
- [ ] `pnpm --dir servers/agent-api test`、`build` 通过（该包无 `lint` 脚本，以后端测试 + 构建为门禁）。
- [ ] `tests/api` 串行全量通过（含 API-WGFB1~29）；E2E-WGFB1 通过（`isolated`）。
- [ ] 既有 #648/#686/#760/#761 用例零回归（继续/催促/Worktree 清理/归档删除/消息调度/未读展开）。
- [ ] 领域模型核对完成；无回写时 PR 描述标注「已核对，无回写」。

## 10. 命令参考

```bash
# 契约与前端生成
pnpm --dir apps/agent-web run graphql:codegen
pnpm --dir apps/agent-web run graphql:check
pnpm --dir apps/agent-web run build
pnpm --dir apps/agent-web run lint
pnpm --dir apps/agent-web run test:unit
pnpm --dir apps/agent-web run test:browser

# 后端
pnpm --dir servers/agent-api test
pnpm --dir servers/agent-api run build

# API 集成（仅 Aspire 编排；串行，不与 E2E 并行）
aspire start && aspire wait agent-api && aspire wait controller-api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
npx vitest run src/agent-api/workgroup-ux-fallback.test.ts   # 在 tests/api 目录执行

# E2E（isolated）
pnpm --dir tests/e2e run typecheck
pnpm --dir tests/e2e run test:isolated -- workgroup-ux-fallback
```

## 11. 相关文档

- 关联 PRD：[`20261213-workgroup-ux-fallback.md`](../../product/draft/20261213-workgroup-ux-fallback.md)
- 关联技术提案：[`20261213-feat-workgroup-ux-fallback.md`](../proposals/20261213-feat-workgroup-ux-fallback.md)
- 独立 API spec：[`20261213-feat-workgroup-ux-fallback-api-spec.md`](20261213-feat-workgroup-ux-fallback-api-spec.md)
- 契约：[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)
- 领域模型：[`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`](../../knowledges/domain/C0-工作群组/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/C0-工作群组/01-聚合与实体.md)
- 规范：[`common-rules.md`](../common-rules.md)、[`backend-rules.md`](../backend-rules.md)、[`frontend-rules.md`](../frontend-rules.md)、[`frontend-testing-architecture.md`](../frontend-testing-architecture.md)、[`ui-ux-standards.md`](../ui-ux-standards.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`tests/e2e/AGENTS.md`](../../../tests/e2e/AGENTS.md)
