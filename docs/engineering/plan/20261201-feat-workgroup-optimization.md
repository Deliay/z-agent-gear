---
description: Workgroup 优化（#686）实现计划：建组 Worktree 可选（CreateWorkgroupInput.initNewWorktree 贯通 + 协作约定条件化 + Worktrees 空态区分）与失效会话手动继续（SessionReadOnlyReason.WORKGROUP_MEMBER_FAILED 拆分 + resume 例外放行 + controller 受理（session:status connecting）后 CAS FAILED→ACTIVE + 恢复提示、resume 在途门槛）；含 F1~F13 代码事实核对、D1~D12 计划期裁决、T-WGT*/T-WGR*/API-WGT*/API-WGR*/E2E-WGT*/E2E-WGR* 测试矩阵与上线单
type: Permanent
---

# Workgroup 优化（Worktree 可选 · 失效会话手动继续）实现计划

**功能名称**: Workgroup 优化（workgroup 优化三期）
**关联提案**: [[../proposals/20261201-feat-workgroup-optimization.md]]
**关联 PRD**: [[../../product/draft/20261201-workgroup-optimization.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-01
**feat-branch**: `feature/20261201-workgroup-optimization`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/01-通用语言-术语表.md`、`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/02-上下文地图.md`（随本计划复核 + 小修，见 §4.2）

> 本计划是 [[../proposals/20261201-feat-workgroup-optimization.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地。**

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，在 Workgroup 一期（[[../proposals/20261128-feat-workgroup.md]]）与二期（#648，[[../proposals/20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]）之上落地两个用户可控点：

1. **建组 Worktree 可选（`initNewWorktree`）**：`createWorkgroup` 接受 `CreateWorkgroupInput.initNewWorktree`（缺省 `true`），`false` 时全部成员会话直接落项目工作区目录（`worktreePath/Branch` 恒 null）、Worktrees 页签区分「未启用独立 Worktree」空态、协作约定提示词条件化切换；MCP `workgroup_create` 链路恒 `true` 不变；选项仅创建时生效。
2. **失效会话手动继续（FAILED 保留 + resume）**：成员会话失效后 `FAILED` 保留现场（成员行 / 会话记录 / worktree 不自动清理）并透出 `failReason`；只读权威拆分 `WORKGROUP_MEMBER_FAILED`，**仅放行 `resumeSession`**；恢复成功经 controller 回写的 `session:status connecting` 触发 CAS `FAILED → ACTIVE`（清 `failReason`，`sessionId` 不换）并补发「继续工作」提示（含 `messages_unread` 查收指引）；全程手动触发、无自动重试。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准。

### 1.2 不在范围

- 自动重试 / 自动恢复失效成员、以及「继续」失败后的自动补偿（仅手动触发）。
- Worktree 选项的运行期切换与成员工作目录迁移（仅创建时生效，创建后不可改）。
- Agent 代建链路（MCP `workgroup_create`）的关闭选项（恒默认独立 Worktree，见 D1/D7）。
- 创建时即失败（无 `sessionId`）成员的恢复（仍由编排者 `role_create` 同 slug 重建）。
- 消息不可变 / 未读判定 / 「先停后发」调度语义的任何变更（失效期间仅不投递合成通知，消息零丢失、未读零改动）。
- 归档 / 删除 / `role_destroy` 受控销毁语义与 worktree 清理状态机（#648）的变更。
- admin-api / admin-web / cloud-controller / agent-controller（agent-gear）/ controller-api 的任何功能改动（见 §3.2/§3.3 零改动判定）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>workgroup.graphql + agent-session.graphql 增量<br/>T-WGSCHEMA1 / session.test 双写守卫先红] --> P1[Phase 1 模型/视图 + 纯函数<br/>WorkgroupView.initNewWorktree / WorkgroupMemberView.failReason<br/>只读判定拆分纯函数 + 恢复提示/协作约定模板]
    P1 --> P2[Phase 2 服务层 核心<br/>createByUser 贯通 initNewWorktree<br/>resume 例外放行 + session:status connecting 钩子 CAS<br/>T-WGT* / T-WGR* 先红]
    P2 --> P3[Phase 3 GraphQL resolvers<br/>字段透出 + createWorkgroup 入参<br/>契约双写与登记守卫]
    P3 --> P4[Phase 4 agent-web<br/>对话框勾选项 / Dashboard 继续+failReason<br/>会话页继续入口 / Worktrees 空态 / 文案<br/>T-WGTW* / T-WGRW* 先红]
    P4 --> P5[Phase 5 测试收口<br/>tests/api + tests/e2e + 全量回归]
    P5 --> P6[Phase 6 文档与领域模型收口]
```

- **依赖关系**：契约先行（Phase 0）→ 模型/视图与纯函数（Phase 1）→ 服务层（Phase 2，核心，TDD 先红）→ GraphQL（Phase 3）→ 前端（Phase 4，依赖新字段与 `WORKGROUP_MEMBER_FAILED`）→ 测试/文档收口（Phase 5/6）。前端对 `Workgroup.initNewWorktree`、`WorkgroupMember.failReason`、`SessionReadOnlyReason.WORKGROUP_MEMBER_FAILED` 三个契约增量有硬依赖，必须在 Phase 3 之后。
- **跨子项目依赖**：contract（§3.1）是 backend（§3.2）与 frontend（§3.3）的前置；backend 的恢复钩子（session:status connecting）是 frontend「继续」入口的后端支撑；qa（§3.5）的 API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**：零迁移零新集合零回填（§6），新增 GraphQL 字段/枚举值纯增量、对旧客户端兼容 → **agent-api 与 agent-web 同批发版**（agent-api 先、agent-web 随后，或并行），controller-api / agent-gear 复用既有 `acp:resume` 与 `session:status`（零协议变更）无需发版。
- **改动收敛**：改动集中在 `contracts/`、`servers/agent-api/src/services/{session.ts,workgroup/}`、`servers/agent-api/src/graphql/`、`apps/agent-web/src/{components/workgroup,components/session,lib}` 与 `docs/knowledges/domain/`，以纯新增 + 少数判定/装配点修改为主；随 `feature/20261201-workgroup-optimization` 同 PR（主 PR 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/workgroup.graphql` | 修改 | ① `input CreateWorkgroupInput` 增 `initNewWorktree: Boolean = true`（注释：仅创建时生效）；② `type Workgroup` 增 `initNewWorktree: Boolean!`（注释：`agentConfig.initNewWorktree !== false` 冻结值）；③ `type WorkgroupMember` 增 `failReason: String`（注释：FAILED 时非空、恢复成功清空）。契头「GraphQL 以只读查询为主」注释随 `initNewWorktree` 入参微调 | 提案 §3.1.1 |
| `contracts/agent-session.graphql` | 修改 | `enum SessionReadOnlyReason` 增 `WORKGROUP_MEMBER_FAILED`（注释：FAILED 保留现场，仅放行 `resume`，`sendSessionMessage`/`cancelGeneration` 仍拒）；`WORKGROUP_MEMBER_DESTROYED` 注释收窄为「成员 DESTROYED 或成员行缺失」 | 提案 §3.1.2 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | **T-WGSCHEMA1** 扩展：三个新字段（`CreateWorkgroupInput.initNewWorktree` / `Workgroup.initNewWorktree` / `WorkgroupMember.failReason`）在契约与 `schemas/workgroup.ts` 双向同现（先红） | F12 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约/手写 schema 双写守卫扩展：`WORKGROUP_MEMBER_FAILED` 枚举值双向同现（先红） | F12 |

### 3.2 backend

#### agent-api（核心改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/service.ts` | 修改 | ① `WorkgroupView` 增 `initNewWorktree: boolean`、`WorkgroupMemberView` 增 `failReason: string \| null`；`get`/`listViews` 装配 `initNewWorktree`（`group.agentConfig.initNewWorktree !== false`）、`mapMember` 装配 `failReason`（D2）；② `createByUser(userId, input)` 接受 `initNewWorktree`（缺省 true）落 `agentConfig.initNewWorktree`（D1，替代 :458-463 硬编码）；`create()`（MCP）恒 `true` 不变（:404-409）；③ 新增恢复钩子 `onMemberSessionResumed`（注册 `sessionService.onSessionStatus`，仅处理 `connecting`）：校验会话存活 + 工作组 ACTIVE 未软删 + 成员归属与 `sessionId === 当前会话`，再 `findOneAndUpdate({_id, workgroupId, sessionId, state:'FAILED'}, {state:'ACTIVE', failReason:null})` CAS（D5，唯一生效点、幂等）+ 成功后 `sessionService.addMessage` 注入恢复提示（fire-and-forget） | F1/F2/F4/F5/D1/D2/D5 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `resolveReadOnlyReason`（:372-373）拆分：`member.state === 'FAILED'` 且 `sessionId` 非空且 `String(member.sessionId) === String(当前 session._id)` → `WORKGROUP_MEMBER_FAILED`；否则 `!member \|\| state !== 'ACTIVE'` → `WORKGROUP_MEMBER_DESTROYED`（D3）；② `resume`（:1040-1055）例外放行：仅当只读原因是 `WORKGROUP_MEMBER_FAILED` 时不以 `session is ended` 拒绝，其余只读原因照旧拒（D4）；③ resume 按 sessionId `KeyedMutex` 串行 + 在途门槛（`acp:resume` 下发后至 `session:status` 到达前重复调用幂等返回，`acp:resume` 仅一次），状态事件到达/TTL 释放（D5） | F3/F4/F5/D3/D4/D5 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.ts` | 修改 | ① 新增 `WORKTREE_RULES`（true 分支，沿用 :38-43）与共享目录约定 `SHARED_DIR_RULES`（false 分支）；`buildOrchestratorPrompt`/`buildMemberPrompt` 增 `initNewWorktree` 入参条件化拼接（D7）；② 新增恢复提示模板 `buildRecoveryPrompt()`（「会话曾中断 + messages_unread 查收失效期间群消息 + 继续原任务」，单一来源，D6） | F7/D6/D7 |
| `servers/agent-api/src/services/workgroup/member-status-sync.ts` | 修改（仅确认） | 失效感知 `ACTIVE→FAILED` + `failReason`（:42-45）**语义不变**；确认保留现场（不自动清理 worktree/会话）、失败原因文案继续写 `failReason` | F6 |
| `servers/agent-api/src/graphql/schemas/workgroup.ts` | 修改 | 手写 schema 双写：`CreateWorkgroupInput.initNewWorktree` / `Workgroup.initNewWorktree` / `WorkgroupMember.failReason`（与契约逐字同形） | F12 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 手写 schema 双写：`enum SessionReadOnlyReason` 增 `WORKGROUP_MEMBER_FAILED`（:253-263） | F12 |
| `servers/agent-api/src/graphql/resolvers/workgroup.ts` | 修改 | `createWorkgroup` 入参 `initNewWorktree` 透传 `createByUser`；`Workgroup.initNewWorktree` / `WorkgroupMember.failReason` 由视图默认 resolver 透出（**不新增类型级 resolver**，规避 `resolvers/index.ts` 登记陷阱，D2）；错误白名单零新增文案 | F12/D2 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改（仅确认） | `resumeSession`（:601-615）复用 `sessionService.resume`，例外放行在 service 层，resolver 零逻辑改动（确认 `ResumeSessionPayload{success,error}` 透传） | F5 |

#### 其余后端子项目（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-api` | 零改动 | 工作组无管理后台面；#686 两个功能点均落在 agent-api 运行面，admin-api 无相关 schema/resolver/service |
| `controller-api` | 零改动 | 复用既有 `session:command acp:resume`（下发）与 `session:status`（ended/removed 事件）通道，提案 §3.2 明确「零协议变更」；无新事件、无新命令 |
| `cloud-controller` | 零改动 | 工作组成员会话/Worktree 落在既有工作容器与 git 工作区，无新工作负载、无 K8s 面变更 |
| `agent-controller`（agent-gear） | 零改动 | `acp:resume` 恢复命令与 `session:status` 事件为既有能力，agent-gear 侧无需新实现；提案 §3.2「复用既有恢复命令，零协议变更」 |

### 3.3 frontend

#### agent-web（核心改动）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/workgroup.ts` | 修改 | `GET_WORKGROUP` / `GET_WORKGROUPS` 增 `initNewWorktree`（Workgroup）与 `failReason`（WorkgroupMember）；`CREATE_WORKGROUP` mutation 增 `initNewWorktree` 变量；类型随 codegen 更新（`pnpm run graphql:codegen`） | F2 |
| `apps/agent-web/src/components/workgroup/CreateWorkgroupDialog.tsx` | 修改 | 新增「每个成员独立 Worktree」勾选项（默认勾选）+ 共享目录干扰风险说明文案；提交时把勾选态作 `initNewWorktree` 传入 `CREATE_WORKGROUP`；选项仅创建时生效（无修改入口）；`@人类` 角色不受影响 | F11/D1 |
| `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` | 修改 | ① 失效（FAILED）成员行透出 `failReason`、新增「继续」按钮（仅 FAILED 且 `sessionId` 非空可见）；② 行结构改造避免 `<button>` 嵌套（整行现为 select `<button>`，「继续」需为兄弟动作按钮，D8）；③ FAILED 行文案由「需编排者重建角色」改为「失败原因 + 可继续」；④ `data-testid="workgroup-member-continue-${slug}"` | F8/D8 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | 只读提示文案表（:104-110）增 `WORKGROUP_MEMBER_FAILED` 条目（「会话已中断，可点『继续』恢复」）；失效态提供「继续」入口（复用既有 resume 链路），恢复成功后正常交互 | F10/D4 |
| `apps/agent-web/src/components/session/SessionHeader.tsx` | 修改 | `showContinue`（:118）对 `WORKGROUP_MEMBER_FAILED` 放行「继续」（当前 `readOnly` 一律隐藏）；`resuming` 防重复点击（「继续中...」） | F10/D4/D5 |
| `apps/agent-web/src/components/workgroup/WorkgroupWorktreesTab.tsx` | 修改 | 空态区分：`initNewWorktree=false` → 「该工作组未启用独立 Worktree」；`initNewWorktree=true` 但暂无 → 沿用「暂无 worktree」 | F11/D10 |
| `apps/agent-web/src/lib/status-matrix.ts` | 修改 | 成员状态词表对齐 PRD 词（D9）：`ACTIVE`→「工作中」、`FAILED`→「异常」（`CREATING`/`DESTROYED` 不变）；回填引用旧词的测试断言 | F9/D9 |
| `apps/agent-web/src/components/workgroup/WorkgroupArchiveDialog.tsx` | 修改（仅确认） | 归档/删除「数量为 0 不显示」口径天然满足「未启用独立 Worktree 组无副本清理勾选」（`initNewWorktree=false` 组 worktree 数为 0）→ **零逻辑改动，回归确认** | F11/D10 |

#### admin-web（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-web` | 零改动 | 工作组与会话恢复均为 agent-web 运行面；admin-web 无工作组 UI |

### 3.4 infra（部署 / 迁移 / 可观测性）

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| 数据迁移 | **零迁移** | 零新集合、零存量回填（§6）：`workgroups.agentConfig.initNewWorktree`（default true）与 `workgroupmembers.failReason` 已存在；存量组硬编码 `true` 与缺省 `true` 等价，读取口径 `!== false` 兼容（D8） | §6/D8 |
| 可观测性（pino） | 修改 | 恢复链路结构化日志（口径 `contracts/observability.md`）：resume 尝试/受理、钩子 CAS 结果、恢复提示注入；`failReason` 写入→清空为排障锚点；错误对象进 `err` 字段、禁 console（沿用 no-console 守卫） | 提案 §7.3 |
| 部署 | 无新增 | 无新服务、无新 K8s manifest、无新 workload；agent-api + agent-web 同批发版（§2） | §2 |
| 环境变量 | 零新增 | 见 §7.4 | §7.4 |

### 3.5 qa（测试）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/services/workgroup/service.test.ts` | 修改/扩展 | 单测 **T-WGT1~N**（建组参数贯通：缺省 true / 显式 false / MCP 恒 true、`initNewWorktree` 装配）、**T-WGR1~N**（恢复钩子 CAS 幂等、`failReason` 生命周期、恢复提示注入） | §5 |
| `servers/agent-api/src/services/session.test.ts` | 修改/扩展 | 单测 **T-WGR-RO**（只读判定矩阵：DESTROYED / FAILED / ARCHIVED / 缺失）、resume 例外面（仅 FAILED 放行、send/cancel 仍拒） | §5 |
| `servers/agent-api/src/services/workgroup/workgroup-prompts.test.ts` | 新增 | 单测 **T-WGT-PROMPT**（协作约定条件化两分支）、**T-WGR-PROMPT**（恢复提示模板含未读指引） | §5 |
| `servers/agent-api/src/graphql/schemas/workgroup.test.ts` | 修改 | **T-WGSCHEMA1** 扩展（3 字段双向同现） | §3.1 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | `WORKGROUP_MEMBER_FAILED` 双写守卫 | §3.1 |
| `apps/agent-web/src/components/workgroup/*.test.tsx` | 新增/扩展 | 前端 **T-WGTW1~N**（对话框勾选默认态/提交传参）、**T-WGRW1~N**（Dashboard 失效行继续/防重复点击、会话页继续入口） | §5 |
| `apps/agent-web/src/lib/status-matrix.test.ts` | 修改 | 状态词表变更回填断言（D9） | §5 |
| `tests/api/src/agent-api/workgroup-optimization.test.ts` | 修改/扩展 | API 集成 **API-WGT\***（建组勾选两态 → worktree 有无、空态）、**API-WGR\***（失效→恢复→再失效闭环、已销毁/已归档拒绝、恢复后未读查收） | §5 / api-spec |
| `tests/e2e/src/workgroup.spec.ts` | 修改/扩展 | E2E **E2E-WGT1**（对话框勾选建组）、**E2E-WGR1**（失效成员「继续」全流程） | §5 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（`workgroup.test.ts` T-WGSCHEMA1 扩展、`session.test.ts`）→ Phase 0 先红（schema 未改即红）。
  - 服务层行为（T-WGT* / T-WGR*）→ Phase 2 先红（只读判定矩阵、resume 例外面、恢复钩子 CAS 幂等、建组参数贯通、提示词条件化）。
  - 前端（T-WGTW* / T-WGRW*）→ Phase 4 先红（勾选默认态、Dashboard 失效行继续、防重复点击）。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试。
- **重构**：全绿后收敛单一来源——`initNewWorktree` 判定单点（`!== false`）、恢复提示模板单源（`workgroup-prompts.ts`）、协作约定条件化单源、`resolveReadOnlyReason` 判定表驱动。**RED 状态不重构。**
- **状态语义演进回填断言**（common-rules Test Pitfalls）：`resolveReadOnlyReason` 拆出 `WORKGROUP_MEMBER_FAILED` 后，全局检索引用旧值 `WORKGROUP_MEMBER_DESTROYED` 的测试断言同步更新；status-matrix 词表变更（D9）回填前端断言。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地，遵循 common-rules「Domain Model Sync」（代码 > 契约 > 领域模型文档）：

- **聚合/实体**：`Workgroup.agentConfig.initNewWorktree` 口径（建组可选、`!== false` 读取）、`WorkgroupMember.failReason`（FAILED 非空/恢复清空）、成员状态机新增迁移边 `FAILED → ACTIVE` → 同步 `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`。
- **上下文概览 / 不变量**：核心不变量（成员失效保留现场、恢复不绕过只读权威、FAILED 仅 resume 例外）→ 同步 `C0-工作群组/00-上下文概览.md`（含状态机文字版、三期契约冻结清单）。
- **只读场景拆分**：`SessionReadOnlyReason` 五场景→六场景（新增 `WORKGROUP_MEMBER_FAILED`，resume 例外放行）→ 同步 `50-会话与交互/00-上下文概览.md`。
- **通用语言**：「失效（FAILED）vs 销毁（DESTROYED）」术语 → 同步 `01-通用语言-术语表.md`。
- **索引 / 上下文地图**：工作群组条目描述同步 → `00-领域模型库-索引.md`、`02-上下文地图.md`。
- **回写原则**：实现中发现代码事实与领域模型不一致，**以代码为准回写修正**对应上下文文档；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间（与存量 `T-WG*`/`T-WGO*`/`T-WGMCP*`/`T-WGSCHEMA1`/`API-WG*`/`API-WGH*`/`API-WGC*`/`API-WGWT*`/`API-WGAR*` 隔离）：**WGT** = Worktree 可选；**WGR** = 失效恢复。契约双写守卫扩展既有 `T-WGSCHEMA1` + `session.test.ts`。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 单测（agent-api service） | T-WGT1 | `createByUser` 贯通 `initNewWorktree`（缺省 true / 显式 false） | 落库 `agentConfig.initNewWorktree`；`startMemberSession` 的 `enableWorktree = initNewWorktree !== false` 生效 |
| 单测 | T-WGT2 | MCP `create()` 恒 `initNewWorktree=true` | 零回归，不受入参影响 |
| 单测 | T-WGT3 | `WorkgroupView.initNewWorktree` 装配（`!== false`） | 存量组（缺省）= true；显式 false = false |
| 单测 | T-WGT-PROMPT | 协作约定条件化（true→WORKTREE_RULES / false→SHARED_DIR_RULES） | 两分支互斥、单一来源、`buildOrchestrator`/`buildMember` 同口径 |
| 单测 | T-WGR-RO | `resolveReadOnlyReason` 矩阵 | `FAILED`(有 sessionId)→`WORKGROUP_MEMBER_FAILED`；`DESTROYED`/缺失→`WORKGROUP_MEMBER_DESTROYED`；组 ARCHIVED/软删→`WORKGROUP_ARCHIVED` |
| 单测 | T-WGR1 | resume 例外放行 | `WORKGROUP_MEMBER_FAILED` 下 resume 放行；`sendSessionMessage`/`cancelGeneration` 对 FAILED 仍拒；DESTROYED/ARCHIVED 照旧拒 |
| 单测 | T-WGR2 | 恢复钩子 CAS 幂等 | `findOneAndUpdate({_id,state:'FAILED'},…)` 仅一次生效；重复触发零二次副作用；`sessionId` 不换 |
| 单测 | T-WGR3 | `failReason` 生命周期 | FAILED 写入 → 恢复清空；恢复提示注入（addMessage）含 `messages_unread` 指引 |
| 单测 | T-WGR4 | 恢复提示注入失败 fire-and-forget | 仅告警、失败不影响 resume 返回；T-WGR2a 覆盖并发 resume 仅一次 `acp:resume`；T-WGR2b~e 覆盖离线/终态/归档/归属不符 |
| 单测 | T-WGR-PROMPT | 恢复提示模板 | 含「会话曾中断 / messages_unread 查收 / 继续原任务」 |
| 契约双写 | T-WGSCHEMA1（扩展） | 3 新字段契约↔手写 schema 全等 | `CreateWorkgroupInput.initNewWorktree`/`Workgroup.initNewWorktree`/`WorkgroupMember.failReason` 双向同现 |
| 契约双写 | session.test（扩展） | `WORKGROUP_MEMBER_FAILED` 双写 | 契约↔`schemas/session.ts` 双向同现 |
| 前端（unit/browser） | T-WGTW1 | 对话框勾选默认态 + 共享目录风险说明 | 默认勾选、提交传 `initNewWorktree` |
| 前端 | T-WGRW1 | Dashboard 失效行「继续」+ `failReason` | 仅 FAILED 且有 `sessionId` 可见、`data-testid`、无 button 嵌套 |
| 前端 | T-WGRW2 | 会话页继续入口 + 防重复点击 | `WORKGROUP_MEMBER_FAILED` 放行、`resuming` 态 |
| 前端 | T-WGTW2 | Worktrees 空态区分 | `initNewWorktree=false`→「未启用」；true 且暂无→「暂无」 |
| API 集成 | API-WGT1/2 | 建组勾选两态 → 成员会话 worktree 有无、`worktreePath/Branch` null | DB + GraphQL 回读；`workgroupWorktrees` 空态 |
| API 集成 | API-WGR1/2 | 失效→恢复→再失效闭环、恢复后未读查收 | CAS `FAILED→ACTIVE`、`failReason` 清、恢复提示、再失效回写 |
| API 集成 | API-WGR3 | 已销毁/已归档/无 `sessionId`/旧会话（成员 sessionId 已换）拒绝恢复 | `WORKGROUP_MEMBER_DESTROYED`/`WORKGROUP_ARCHIVED` 拒绝、无「继续」入口；旧会话零 `acp:resume` |
| E2E | E2E-WGT1 | 对话框勾选建组 + Worktrees 空态文案 | 黄金路径 |
| E2E | E2E-WGR1 | 失效成员「继续」全流程 | Dashboard/会话页入口 → 恢复「工作中」→ 收到恢复提示 |
| 回归 | 既有全量 | `workgroup.test.ts`/`workgroup-optimization.test.ts`/`service.test.ts`/`handler.test.ts`/`worktree.test.ts`/E2E-WG* | 全绿为零回归证明 |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261201-feat-workgroup-optimization-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

**零新集合、零迁移、零存量回填**——两个功能点均落在既有字段（提案 §4.1）：

| 集合.字段 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|
| `workgroups.agentConfig.initNewWorktree` | 已存在，`default: true`，建组链路硬编码 `true` | `createByUser` 接受入参（缺省 true）；存量组缺省即 true，行为不变 | 无 |
| `workgroupmembers.failReason` | 已存在（拉起失败/意外失效写入） | 恢复成功清空；契约只读透出 | 无 |
| `workgroupmembers.state` | `CREATING/ACTIVE/DESTROYED/FAILED` | 新增迁移边 `FAILED → ACTIVE`（恢复钩子 CAS，清 `failReason`，`sessionId` 不换） | 无（代码级 `findOneAndUpdate` CAS，非 DB 迁移） |
| `workgroupmembers.worktreePath / worktreeBranch` | 会话创建后回写 | `initNewWorktree=false` 时恒 null（`enableWorktree` 链路天然不创建） | 无 |

**迁移执行顺序**：**无迁移脚本**。无需 `src/migrations/**` 新增；状态机 `FAILED → ACTIVE` 边为服务层幂等 CAS（D5），不产生迁移文件。存量兼容由读取口径 `initNewWorktree !== false` 保证（D8）——存量组字段值为 `true` 或缺省，均归一为「独立 Worktree」。因此**迁移阶段零步骤、零回滚脚本**，发布即生效、回退无数据副作用（§7.2）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（`contracts/workgroup.graphql` + `contracts/agent-session.graphql` 与手写 schema 双写全等，T-WGSCHEMA1 + session.test 全绿）；全量单测 + build + lint 全绿。
2. **发版顺序**：部署 **agent-api**（含契约增量、服务层、恢复钩子）→ 部署 **agent-web**（含对话框/继续入口/空态/文案）。二者可同批；GraphQL 字段/枚举纯增量、向后兼容，旧 agent-web 调新 agent-api 不受影响。
3. **零迁移**：无需执行任何迁移脚本（§6），发布即生效。
4. **验证**：冒烟——① 新建工作组勾选/取消「每个成员独立 Worktree」各建一组，核对 `worktreePath` 有无与 Worktrees 空态；② 手动使一会话失效，核对成员「异常」+ `failReason`；③ 点「继续」，核对转「工作中」、`failReason` 清、收到恢复提示、群消息恢复。
5. **controller-api / agent-gear**：复用既有 `acp:resume` 与 `session:status`，无需发版（§3.2）。

### 7.2 回滚方案

- **零迁移零新集合零回填** → 回退 **agent-api + agent-web** 版本即可，无数据迁移回滚负担。
- 新增 GraphQL 字段/枚举值（`initNewWorktree`/`failReason`/`WORKGROUP_MEMBER_FAILED`）纯增量，回退后旧 schema 不识别即不读，存量数据无副作用。
- 恢复钩子 CAS（`FAILED→ACTIVE`）为幂等 upsert，回退后不再触发；已恢复成员状态保留、未恢复成员维持 `FAILED`，无脏状态。
- 恢复提示 `addMessage` 为 fire-and-forget 追加式，回退后不再注入，已注入消息保留（消息不可变不变）。
- **数据保留**：全链路无删除/覆盖式写入，回滚不丢数据。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：恢复链路记录 resume 尝试/受理、钩子 CAS 结果、恢复提示注入；失败原因透传 `failReason` 与 `ResumeSessionPayload.error`；错误对象进 `err` 字段，禁 console（no-console 守卫）。
- **排障锚点**：成员 `state` 迁移（`FAILED→ACTIVE`）+ `failReason` 生命周期（写入→清空）；`session:status connecting` 触发与 CAS 命中/未命中。
- **告警口径**：沿用 `session:status` 既有事件字段，无新增指标埋点要求；恢复失败（resume `success:false`）不新增告警，由前端失败原因展示 + 用户重试承载（提案 §7.3）。
- **不变量看护**：`sendSessionMessage`/`cancelGeneration` 对 `WORKGROUP_MEMBER_FAILED` 仍拒（越权写入为安全红线，日志留证）。

### 7.4 环境变量清单

**零新增环境变量**。复用既有：agent-api 的 `MONGODB_URI`、`REDIS_URL`（`session:command`/`session:status` 通道）、`OTEL_*`（可观测性）、鉴权相关；agent-web 无新增。恢复钩子为进程内回调（订阅 `session:status`，仅处理 `connecting`），不引入跨进程协调配置（提案 §4.2）。

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准，事实优先级 代码 > 契约 > 领域模型）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | 建组两条入口硬编码 `initNewWorktree: true`：`create()`（MCP）:404-409、`createByUser()`（GraphQL）:458-463；而 `startMemberSession` **已非硬编码**，读 `enableWorktree: group.agentConfig.initNewWorktree !== false`（:248）→ 仅 `createByUser` 需解除硬编码，消费点零改动 | `services/workgroup/service.ts` L217-295/L389-471 |
| F2 | 契约/视图缺字段：`WorkgroupView`（L51-62）无 `initNewWorktree`、`WorkgroupMemberView`（L63-75）无 `failReason`；`mapMember`（L149-163）未装配 `failReason`；契约 `Workgroup`/`WorkgroupMember` 亦无此二字段；模型层 `workgroup.agentConfig.initNewWorktree`（default true，`models/workgroup.ts` L21）与 `workgroupmembers.failReason`（`models/workgroup-member.ts` L61）已存在 | `service.ts`、`contracts/workgroup.graphql`、`models/workgroup*.ts` |
| F3 | `resolveReadOnlyReason` 把 FAILED 折叠进 `WORKGROUP_MEMBER_DESTROYED`：`if (!member \|\| member.state !== 'ACTIVE') return 'WORKGROUP_MEMBER_DESTROYED'`（L372-373），`FAILED` 无独立只读原因 | `services/session.ts` L349-375 |
| F4 | `onSessionResumed` **不存在**；现仅 `onSessionStatus`（多监听者 Set，L225-230）+ 单槽 `onSessionEnded/Removed/Idled`；`notifySessionStatus` L233-241。controller-api `acp:resume` 受理路径**先写 Session.status='connecting' 再 publish**；控制器离线早退仅 publish `ended`（不写 Session） | `services/session.ts`、`controller-api/src/services/acp-session-manager.ts` L788-789、`session-command.ts` L375-391 |
| F5 | `resume`（L1040-1055）门槛 = `ended`/`disconnected`；只读拒绝返回 `session is ended`；`resumeSession` resolver 直调 `sessionService.resume`（`graphql/resolvers/session.ts` L601-615），返回 `ResumeSessionPayload{success,status,error}`（契约 `agent-session.graphql` L607-611） | `services/session.ts`、`graphql/resolvers/session.ts`、`contracts/agent-session.graphql` |
| F6 | `member-status-sync.ts` 在 `session:status` 的 `ended`/`removed` 时对 `state:'ACTIVE'` CAS 置 `FAILED` + `failReason`（L42-45）；注册于 `index.ts` L335；**已保留现场**（不清理 worktree/会话） | `services/workgroup/member-status-sync.ts`、`index.ts` |
| F7 | `workgroup-prompts.ts`：`WORKTREE_RULES`（L38-43）被 `buildOrchestratorPrompt`（L65）/`buildMemberPrompt`（L88）**无条件**拼接；无恢复提示模板、无共享目录分支 | `services/workgroup/workgroup-prompts.ts` |
| F8 | `WorkgroupDashboardTab` 成员行整行是 select `<button>`（L107-180，`data-testid="workgroup-member-row-${slug}"`），**无独立动作按钮**；FAILED 行文案「会话异常结束或拉起失败，需编排者重建角色。」（L171-172）→ 新增「继续」按钮需避免 `<button>` 嵌套 | `apps/agent-web/src/components/workgroup/WorkgroupDashboardTab.tsx` |
| F9 | `status-matrix.ts` `WORKGROUP_MEMBER_STATE_MATRIX`（L132-154）成员词 = 「创建中/活跃/失败/已销毁」，与 PRD 词「工作中/异常」不一致（「工作中」现为会话 `running` 的词） | `apps/agent-web/src/lib/status-matrix.ts` |
| F10 | `SessionView` 只读文案表（L104-110）仅 `WORKGROUP_MEMBER_DESTROYED`/`WORKGROUP_ARCHIVED`，需增 `WORKGROUP_MEMBER_FAILED`；「继续」入口 L665-690；`SessionHeader.showContinue`（L118）在 `readOnly` 时一律隐藏「继续」 | `apps/agent-web/src/components/session/SessionView.tsx`、`SessionHeader.tsx` |
| F11 | `CreateWorkgroupDialog.tsx`（表单 L45-52）无 worktree 勾选；`WorkgroupWorktreesTab.tsx` 空态「暂无 worktree」（L189-190）无「未启用」区分；`WorkgroupArchiveDialog.tsx` 已按「数量为 0 不显示」隐藏副本清理勾选（L25-27/L91-98）→ `initNewWorktree=false` 组天然满足 | `apps/agent-web/src/components/workgroup/*` |
| F12 | 契约双写守卫：`graphql/schemas/workgroup.test.ts`（T-WGSCHEMA1）比对 `CreateWorkgroupInput`/`Query`/`Mutation` 等 16 定义；`graphql/schemas/session.test.ts` 比对 `SessionReadOnlyReason`；`resolvers/index.ts` 手工登记合并键（新增类型级 resolver 必须登记）——本计划字段走视图默认 resolver 可规避 | `graphql/schemas/*.test.ts`、`graphql/resolvers/index.ts` |
| F13 | 测试落点：`tests/api/src/agent-api/workgroup.test.ts`（API-WG*）、`workgroup-optimization.test.ts`（API-WGH/WGC/WGWT/WGAR*）、`tests/e2e/src/workgroup.spec.ts`（E2E-WG*，路径为 `tests/e2e/src/`）；后端单测就地放 `src/**/*.test.ts`（`servers/agent-api/tests/` 不存在） | 各测试文件 |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | `initNewWorktree` 仅 `createByUser` 接受入参（缺省 true）贯通到 `agentConfig.initNewWorktree`；MCP `create()` 恒 `true` 不变；`startMemberSession` 零改动（已 `!== false`） | F1：消费点已就位，仅解除 `createByUser` 硬编码是最小改动；PRD/提案 D7 明确 Agent 代建保持默认 |
| D2 | `Workgroup.initNewWorktree` / `WorkgroupMember.failReason` 经 `WorkgroupView`/`mapMember` 装配、由 GraphQL **默认 resolver** 透出，**不新增类型级 resolver**（规避 `resolvers/index.ts` 登记陷阱）；`initNewWorktree` 计算口径 `agentConfig.initNewWorktree !== false`（兼容 Mongoose 空对象物化 `{}`） | F2/F12：字段名视图↔契约一致，走默认 resolver 改动最小且免登记；`!== false` 兼容存量缺省（D8） |
| D3 | `resolveReadOnlyReason` 拆分：`member.state === 'FAILED'` 且 `sessionId` 非空 → `WORKGROUP_MEMBER_FAILED`；否则 `!member \|\| state !== 'ACTIVE'` → `WORKGROUP_MEMBER_DESTROYED`（语义收窄为 DESTROYED/缺失） | F3/提案 D4：枚举显式化使前端区分「可自救」与「只读回看」，服务端例外面可审计 |
| D4 | resume 例外面收敛为**单入口**：仅 `WORKGROUP_MEMBER_FAILED` 时 resume 不以 `session is ended` 拒绝；`sendSessionMessage`/`cancelGeneration` 对全部非空只读原因照旧拒（含 FAILED）；DESTROYED/ARCHIVED 零回归 | 提案 §5.2-1/D4：保证「失效期间不打断、不投递」，杜绝越权写入；FAILED 例外面最小 |
| D5 | 恢复以 **controller 实际受理**为成功口径：恢复钩子订阅 `session:status` 且仅处理 `connecting`（controller-api 受理 resume 后先写 Session.status 再 publish；离线/不应答早退只发 `ended` 不触发）；CAS 前校验「会话存活 + 工作组 ACTIVE 未软删 + 成员归属 + `member.sessionId === 当前 sessionId`」，命中后 `findOneAndUpdate({_id, workgroupId, sessionId, state:'FAILED'},{state:'ACTIVE',failReason:null})` 为唯一生效点（幂等），成功后 `addMessage` 恢复提示（fire-and-forget）；`sessionId` 不换。恢复钩子与 `member-status-sync` 共用 memberId 级 `KeyedMutex`（锁内重读 Session 状态），彻底消除 connecting/ended 竞态。resume 侧按 sessionId `KeyedMutex` 串行 + 在途门槛去重 | 评审返工：原「发布即回调 CAS」在控制器离线早退时与 `ended` 事件竞态，会把成员永久留在 ACTIVE；改为以 connecting 为受理信号 + 成员级串行后，ended 先到则锁内读到终态跳过、后到则由 status-sync 回写 FAILED |
| D6 | 恢复提示模板收口 `workgroup-prompts.ts`（`buildRecoveryPrompt()`），含「会话曾中断 + messages_unread 查收失效期间群消息 + 继续原任务」，`addMessage` 注入；不重放失效期间合成通知 | 提案 D6/PRD 3.3：未读机制已保证消息可查收，提示统一指引即可，消息零丢失未读零改动 |
| D7 | 协作约定条件化：`buildOrchestratorPrompt`/`buildMemberPrompt` 增 `initNewWorktree` 入参，true→`WORKTREE_RULES`、false→`SHARED_DIR_RULES`（共享目录约定），单一来源不复制文案 | F7/提案 D5：`WORKTREE_RULES` 现无条件拼接，需按选项切换；单源便于测试锁定 |
| D8 | 存量零迁移：读取口径 `initNewWorktree !== false` 兼容存量组（硬编码 true / 缺省 true）；无回填脚本 | 提案 D8：存量与缺省等价，`!== false` 归一为「独立 Worktree」，行为零变化 |
| D9 | 成员状态词表对齐 PRD 词：`status-matrix.ts` `ACTIVE`→「工作中」、`FAILED`→「异常」（`CREATING`/`DESTROYED` 不变），回填引用旧词（「活跃」/「失败」）的测试断言 | F9：PRD 反复使用「工作中」/「异常」且验收以此为准；避免 UI 词与验收文案漂移（common-rules 状态语义演进回填断言） |
| D10 | Worktrees 空态区分：用 `Workgroup.initNewWorktree` 判定——false→「该工作组未启用独立 Worktree」，true 且暂无→沿用「暂无 worktree」；归档/删除弹窗零改动（数量为 0 不显示，`initNewWorktree=false` 组天然无清理项） | F11/提案 D2：读模型显式字段最稳，前端不推断（数 worktree 不可区分「未启用」与「暂无」） |
| D11 | Dashboard「继续」按钮结构：改造成员行避免 `<button>` 嵌套——行容器（`<li>`）内主选区与「继续」动作按钮为**兄弟**节点（或行改 `div`+键盘可达 + 动作区），「继续」按钮 `data-testid="workgroup-member-continue-${slug}"` + `stopPropagation` 防误触选中；仅 FAILED 且 `sessionId` 非空渲染 | F8/前端 a11y：button-in-button 非法 HTML；PRD 要求行内「继续」操作与防重复点击 |
| D12 | 测试命名空间 **WGT**（Worktree 可选）/ **WGR**（失效恢复）：`T-WGT*`/`T-WGR*`/`T-WGTW*`/`T-WGRW*`、`API-WGT*`/`API-WGR*`、`E2E-WGT*`/`E2E-WGR*`；契约双写扩展既有 `T-WGSCHEMA1` + `session.test.ts` | 与存量 `T-WG*`/`T-WGO*`/`T-WGMCP*`/`API-WG*`/`API-WGH*`/`API-WGC*`/`API-WGWT*`/`API-WGAR*` 编号空间隔离，避免冲突与误读 |

## 9. 命令参考

```bash
# 单测（先红后绿）
cd servers/agent-api && pnpm run test -- src/services/workgroup/service.test.ts \
  src/services/workgroup/workgroup-prompts.test.ts src/services/session.test.ts
cd servers/agent-api && pnpm run test -- src/graphql/schemas/workgroup.test.ts src/graphql/schemas/session.test.ts
cd servers/agent-api && pnpm run test
cd apps/agent-web && pnpm run test -- src/components/workgroup src/components/session src/lib
cd apps/agent-web && pnpm run test

# 契约 codegen / 类型 / 构建 / Lint
cd apps/agent-web && pnpm run graphql:codegen && pnpm run graphql:check && pnpm run build && pnpm run lint
cd servers/agent-api && pnpm run build

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait agent-api && aspire wait controller-api
cd tests/api && API_URL=<agent-api>/graphql CONTROLLER_API_URL=<controller-api> \
  INTERNAL_API_TOKEN=<token> MONGODB_URI=<mongodb-uri> REDIS_URL=<redis-uri> \
  pnpm test -- src/agent-api/workgroup-optimization.test.ts

# E2E（端口以 aspire describe 为准，见 tests/e2e/AGENTS.md；串行，禁与 API 并行）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/workgroup.spec.ts --workers=1
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | resume 例外面放行被滥用（失效期间越权写入） | D4 例外面收敛为 resume 单入口，`sendSessionMessage`/`cancelGeneration` 对 FAILED 仍拒；T-WGR1 锁定 |
| R2 | resume 重复/并发下发 `acp:resume` | `KeyedMutex` 按 sessionId 串行 + 在途门槛（状态事件到达前重复调用幂等返回）+ 前端 `resuming` 拦截；API-WGR6 断言 `acp:resume` 仅一次 |
| R2b | 恢复钩子与 ended 事件竞态（成员永久 ACTIVE） | 钩子仅由 `connecting` 触发且 CAS 前校验 Session 存活；controller-api 先写 DB 再 publish，ended 先到则读到终态跳过、ended 后到由 status-sync 回写 FAILED；T-WGR2b/c + API-WGR7/WGR7b 锁定 |
| R3 | `resolveReadOnlyReason` 拆分回归既有只读语义 | D3 DESTROYED/ARCHIVED/缺失维持既有原因；`session.test` 矩阵 + 既有会话用例零回归 |
| R4 | `Workgroup.initNewWorktree`/`failReason` 字段未登记 resolver 不生效 | D2 走默认 resolver（视图字段名一致）免登记；T-WGSCHEMA1 双向比对 + resolver 层装配测试锁定 |
| R5 | 前端「继续」button-in-button 非法嵌套 / 误触选中 | D11 行结构改造为兄弟动作按钮 + `stopPropagation`；T-WGRW1 覆盖 |
| R6 | 状态词表变更（D9）破坏存量前端断言 | 回填引用「活跃/失败」的断言（common-rules Test Pitfalls）；T-WGTW* 回归 |
| R7 | 恢复提示 fire-and-forget 失败影响 resume 返回 | D5/D6 恢复提示 try/catch 仅 warn，不影响 `ResumeSessionPayload`；T-WGR4 断言 |
| R8 | MCP 代建链路被误开 Worktree 关闭选项 | D1 `create()` 恒 `true`；T-WGT2 锁定零回归 |

回滚：零迁移零新集合零回填（§6/§7.2），回退 agent-api + agent-web 版本即可；新增字段/枚举值纯增量向后兼容；CAS 幂等、恢复提示追加式，数据保留无副作用。

## 11. 验收 checklist

- [ ] 契约评审通过（`workgroup.graphql` 3 字段 + `agent-session.graphql` 1 枚举值，与手写 schema 双写全等：T-WGSCHEMA1 + session.test 先红后绿）。
- [ ] 功能点 1（Worktree 可选）验收逐条过：对话框「每个成员独立 Worktree」默认勾选 + 干扰风险说明；勾选组行为与现状一致（各成员独立副本、Worktrees 表格与清理零变化）；取消组成员落项目工作区目录、`worktreePath/Branch` 恒 null、Worktrees 空态「未启用独立 Worktree」、归档/删除无副本清理勾选；选项仅创建时生效无修改入口；协作约定提示词随选项切换；`@人类` 不受影响。
- [ ] 功能点 2（失效保留）验收逐条过：会话失效后成员「异常」+ `failReason`、行/会话记录/worktree 保留不自动清理；失效期间不收新群消息通知但消息不丢失；受控销毁语义（role_destroy/归档/删除）零回归。
- [ ] 功能点 3（手动继续）验收逐条过：Dashboard 成员行 + 会话页均有「继续」；成功转「工作中」、`failReason` 清、群消息收发（含通知）恢复、收到含未读查收指引的恢复提示并继续原任务；失败明确提示、保持「异常」可重试；重复点击仅一次生效；已销毁/已归档/无 `sessionId` 无「继续」且服务端拒绝。
- [ ] `WORKGROUP_MEMBER_FAILED` 下 `resumeSession` 放行、`sendSessionMessage`/`cancelGeneration` 仍拒；`WORKGROUP_MEMBER_DESTROYED`/`WORKGROUP_ARCHIVED` 语义零回归。
- [ ] MCP `workgroup_create` 链路零变化（恒独立 Worktree）；存量独立 Worktree 组零迁移零行为变化。
- [ ] 单元测试覆盖达标（T-WGT*/T-WGR*/T-WGTW*/T-WGRW* + T-WGSCHEMA1/session.test 扩展先红后绿；workgroup 服务分支覆盖 ≥ 80%）。
- [ ] API 测试通过（API-WGT*/API-WGR*，细则见 api-spec）；E2E 测试通过（E2E-WGT1/E2E-WGR1 + E2E-WG* 零回归）。
- [ ] 领域模型同步完成（§4.2 六文件复核 + 实现期以代码为准回写）；`docs/engineering/AGENTS.md` 与相关 AGENTS 口径收口。
- [ ] 上线单就绪（§7 发布/回滚/监控/环境变量零新增核对）；全量单测 + build + lint 全绿，会话/工作流既有语义零回归。

## 12. 相关文档

- 关联提案：[[../proposals/20261201-feat-workgroup-optimization.md]]（技术方案：契约 §3、数据模型 §4、核心流程 §5、决策 D1~D8、测试策略 §9）
- 关联 PRD：[[../../product/draft/20261201-workgroup-optimization.md]]（功能点 1~3、验收标准、异常与边界）
- 独立测试 spec：[[20261201-feat-workgroup-optimization-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#686](https://github.com/Deliay/z-agent-gear/issues/686)；主 PR：[Deliay/z-agent-gear#687](https://github.com/Deliay/z-agent-gear/pull/687)（`feature/20261201-workgroup-optimization` → `main`）
- 一期/二期先例：[[../proposals/20261128-feat-workgroup.md]]、[[../proposals/20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648 契约）、[[20261129-feat-workgroup-optimization.md]]（#614 实现计划模板）、[[20261130-feat-workgroup-optimization/spec-workgroup-optimization-api.md]]（#648 API spec 格式先例）
- 关联 Contract：`contracts/workgroup.graphql`（修改）、`contracts/agent-session.graphql`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/01-通用语言-术语表.md`
