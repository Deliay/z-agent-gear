---
description: Workgroup 优化（#648）契约方案——冻结 GraphQL 契约增量、平台 MCP 工具契约、事件与错误码、鉴权与多租户边界，作为后端与前端实现的共同输入
type: Permanent
---

# Workgroup 优化 - 技术提案（contract：API 契约冻结）

**功能名称**: Workgroup 优化（workgroup 优化二期，Issue #648：编排检索 · 成员配置 · 归档折叠 · Worktree 管理）
**关联 PRD**: `docs/product/draft/20261130-workgroup-optimization.md`
**技术提案版本**: v1.0
**创建日期**: 2026-11-30
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261130-workgroup-optimization`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（成员配置快照、worktree 生命周期与清理状态机、编排能力面扩展、错误码已随产品方案同步；本方案落地时以代码为准回写精确口径）

> 本文档是五个角色方案（contract / backend / frontend / infra / qa）的**共同输入**，负责冻结本次需求的 API 契约。
> 契约唯一裁决面是 `contracts/workgroup.graphql`（GraphQL）与 `contracts/mcp-server.graphql`（平台 MCP 能力面注释），
> 本文档与契约文件双写；实现期发现不一致时**先改契约再改实现**。
> 后端实现见 [[proposal-workgroup-optimization-backend.md]]（引用集成测试 spec [[spec-workgroup-optimization-api.md]]）。

## 1. 概述

### 1.1 背景

Workgroup 一期（#608）与优化一期（#614）上线后，`contracts/workgroup.graphql` 已承载：只读查询
（`workgroups` / `workgroup` / `workgroupMessageBody`）+ 用户侧写入口（`createWorkgroup` / `sendWorkgroupMessage`）
+ 生命周期变更（`archiveWorkgroup` / `deleteWorkgroup`），角色级写入口收敛在三组平台 MCP
（`agent-workgroup-tools` / `agent-workgroup-member-tools` / `agent-workgroup-orchestrator-tools`）。

本期（Issue #648）四个功能点全部涉及契约面：

| 功能点 | 契约面 | 变更类型 |
|---|---|---|
| 1 编排者检索 harness 与模式/模型 | `agent-workgroup-orchestrator-tools` 新增 `harness_list` / `harness_options` | MCP 工具新增 |
| 2 成员级 harness/模式/模型配置 | `role_create` 三项参数扩展 + `WorkgroupMember.agentConfig` 只读透出 | MCP 工具扩展 + GraphQL 字段新增 |
| 3 已归档工作组折叠展示 | `workgroups(archived: Boolean)` 状态过滤 | GraphQL 参数新增 |
| 4 Worktree 集中管理 | `WorkgroupWorktree` 读模型 + `workgroupWorktrees` 查询 + `destroyWorkgroupWorktree(s)` 变更 + `archiveWorkgroup` / `deleteWorkgroup` 可选参数 | GraphQL 新增/扩展 |

### 1.2 目标

1. 冻结 GraphQL schema 增量（类型、查询、变更、错误文案白名单），前后端并行开发零口径争议。
2. 冻结平台 MCP 工具契约（工具名、入参、返回 JSON 形态、错误 code），编排者 Agent 提示词与实现同源。
3. 明确鉴权与多租户边界（WorkgroupScope、actorFilter / workspace scope、路径守卫），杜绝越权销毁目录。
4. 明确兼容性口径：存量零迁移、既有查询行为不变、旧前端零回归。

### 1.3 范围

- **本期冻结**：`contracts/workgroup.graphql` 增量；`agent-workgroup-orchestrator-tools` 工具契约；错误码与错误文案白名单；鉴权边界。
- **不在本期**：成员配置的运行期修改（需重启会话，超出范围）；工作组「取消归档」；销毁前自动 commit/push；SSE 实时推送（维持 5s 轮询）；`role_destroy` 删除 worktree（统一由 Worktrees 列表或归档/删除清理）。

## 2. 技术架构

### 2.1 系统架构图（契约面）

```mermaid
graph TD
    subgraph 前端 agent-web
        SB[侧边栏工作组面板<br/>活跃列表 + 已归档折叠]
        WT[Worktrees 页签]
        DB[Dashboard 成员行<br/>配置只读展示]
    end
    subgraph agent-api GraphQL
        Q1["workgroups(archived)"]
        Q2["workgroupWorktrees(id)"]
        M1["destroyWorkgroupWorktree(s)"]
        M2["archiveWorkgroup(id, destroyWorktrees)"]
        M3["deleteWorkgroup(id, destroyWorktrees)"]
        G1["WorkgroupMember.agentConfig"]
    end
    subgraph 平台 MCP（编排者会话内）
        T1[harness_list]
        T2[harness_options]
        T3["role_create(+acp_server_type/mode_id/model_id)"]
    end
    subgraph 控制器能力面（既有，零新增）
        CAP["acp:capability 缓存（acp:check）"]
        OPT["acp:options 缓存（acp:probe-options）"]
        WTRE["git:worktree:remove(force) → fs:remove-dir"]
    end
    SB --> Q1
    WT --> Q2
    WT --> M1
    SB --> M2
    SB --> M3
    DB --> G1
    T1 --> CAP
    T2 --> OPT
    T3 --> T1
    T3 --> T2
    M1 --> WTRE
    M2 --> WTRE
    M3 --> WTRE
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 契约 | GraphQL SDL（`contracts/workgroup.graphql`） | 与 `graphql/schemas/workgroup.ts` 手写 schema 双写（T-WGSCHEMA1 守卫） |
| 工具契约 | MCP tools/list inputSchema（`platform-servers.ts` 常量） | 与 `contracts/mcp-server.graphql` 平台服务注释双写 |
| 传输 | 既有 Redis 命令/缓存通道 | `acp:check` / `acp:probe-options` / `git:worktree:remove` / `fs:remove-dir` 全部复用，零新增通道 |

### 2.3 模块划分（契约视角）

| 契约模块 | 载体 | 变更 |
|------|------|------|
| Workgroup 读模型 | `contracts/workgroup.graphql` | `workgroups(archived)`、`WorkgroupMember.agentConfig`、`WorkgroupWorktree` 族 |
| Workgroup 写入口 | `contracts/workgroup.graphql` | `destroyWorkgroupWorktree(s)`、`archiveWorkgroup`/`deleteWorkgroup` 扩参 |
| 编排能力面 | `agent-workgroup-orchestrator-tools` | `harness_list` / `harness_options` 新增、`role_create` 扩参 |
| 错误码 | 契约错误表 + C0 领域模型错误文案表 | 新增 5 个 code + 1 条 GraphQL 文案 |

## 3. API 契约（冻结）

### 3.1 GraphQL 契约增量（`contracts/workgroup.graphql`）

#### 3.1.1 新增枚举与类型

```graphql
# 成员 worktree 清理状态机（Issue #648）
# NONE（无 worktree 或未发起清理）→ PENDING（发起销毁）→ REMOVED（成功，目录不存在亦视为成功）
#                                     ↘ FAILED（失败，记录 cleanupError，可重试）
# NONE / FAILED 可再次发起；REMOVED 为终态（幂等跳过）；HUMAN 恒 NONE
enum WorkgroupWorktreeCleanupState {
  NONE
  PENDING
  FAILED
  REMOVED
}

# 成员级 harness/模式/模型快照（创建时冻结，三项全有或全无；整体缺失 = 完整继承 Workgroup 组默认）
type WorkgroupMemberAgentConfig {
  # Harness / ACP 类型（快照）
  acpServerType: String!
  # 模式快照；'' = 沿用该 harness 默认模式（不覆盖）；null 仅出现在整体缺失回退时的展示归一
  modeId: String
  # 模型快照；'' = 沿用该 harness 默认模型（不覆盖）
  modelId: String
}

# 工作组成员 Worktree 读模型（一行 = 一个登记了 worktree 的非 HUMAN 成员，含已销毁成员）
type WorkgroupWorktree {
  # 成员 id
  id: ID!
  memberSlug: String!
  # 角色主题
  subject: String!
  kind: WorkgroupMemberKind!
  # 成员状态（WorkgroupMemberState）
  memberState: WorkgroupMemberState!
  # 成员会话（销毁后保留只读回看；无会话/已结束为 null）
  sessionId: ID
  # 会话状态（running/idling/ended/…；无会话或会话缺失为 null）
  sessionStatus: String
  # 生效 harness（成员快照 ?? 组默认）
  acpServerType: String!
  # worktree 分支快照
  worktreeBranch: String
  # worktree 目录快照
  worktreePath: String
  cleanupState: WorkgroupWorktreeCleanupState!
  # 清理失败原因（FAILED 时非空）
  cleanupError: String
  # 最近一次清理尝试时间
  cleanupAttemptedAt: String
  # 目录移除成功时间（REMOVED 时非空）
  removedAt: String
}

# 单项销毁结果
type WorkgroupWorktreeItemResult {
  id: ID!
  memberSlug: String!
  # 本次是否完成目录移除（REMOVED）
  success: Boolean!
  # 幂等跳过（REMOVED 终态 / PENDING 在飞 / 无 worktree），不计 success 也不计失败
  skipped: Boolean!
  # 越界拒绝（WORKTREE_PATH_INVALID）：success=false、skipped=false、状态不变、不可重试
  rejected: Boolean!
  # 失败原因（success=false 且 skipped=false 时非空；rejected 时为越界文案）
  error: String
}

# 批量销毁统计（逐项独立，单项失败不影响其他项与归档结果）
type WorkgroupWorktreeDestroyResult {
  # 成功移除数量
  destroyed: Int!
  # 失败数量（标记「待清理」FAILED，可重试；不含越界拒绝）
  failed: Int!
  # 幂等跳过数量
  skipped: Int!
  # 越界拒绝数量（拒绝而非清理失败：状态不变、不可重试，需人工核对登记路径）
  rejected: Int!
  results: [WorkgroupWorktreeItemResult!]!
}
```

#### 3.1.2 类型扩展

```graphql
extend type WorkgroupMember {
  # 成员级 harness/模式/模型快照；null = 完整继承工作组组默认（前端标注「继承」）
  agentConfig: WorkgroupMemberAgentConfig
}
```

> **兼容口径**：`agentConfig` 可空；存量成员恒 null（不强制迁移，读取时回退组配置展示）。
> 展示口径「继承 / 覆盖」由前端按 `agentConfig == null` 判定，服务端不派生徽标字段。

#### 3.1.3 查询增量

```graphql
extend type Query {
  # 当前用户可见的工作组（不含已删除）。
  # archived 省略 = 返回全部（兼容现状，不带过滤条件的既有查询行为不变）；
  # archived: true = 仅已归档；archived: false = 仅活跃。
  workgroups(archived: Boolean): [Workgroup!]!

  # 工作组成员 Worktree 列表（含已销毁成员）。
  # 行集合 = 非 HUMAN 成员且（worktreePath 非空 或 cleanupState ≠ NONE）；
  # 存量成员 worktreePath 为空时按 sessionId 从 Session 回填登记（自动补全，幂等）。
  # 不可见 / 不存在 / 已删除统一返回 []（不泄露存在性）。
  workgroupWorktrees(id: ID!): [WorkgroupWorktree!]!
}
```

> `workgroups` 由无参改为带可选参数，GraphQL 向后兼容（旧调用形态不变）；手写 schema 同步。

#### 3.1.4 变更增量

```graphql
extend type Mutation {
  # 归档（Issue #648 扩参）：先走既有归档语义（结束全部成员会话、成员收敛 DESTROYED、组 ARCHIVED，幂等），
  # 再按 destroyWorktrees 决定是否 best-effort 强制销毁成员 Worktree——
  # 清理失败仅标记「待清理」（FAILED + cleanupError），不阻塞、不回滚归档。
  # destroyWorktrees 缺省 false（前端弹窗默认勾选时显式传 true）。
  archiveWorkgroup(id: ID!, destroyWorktrees: Boolean = false): Workgroup!

  # 软删（Issue #648 扩参）：先幂等走归档语义，再按 destroyWorktrees 清理后标记 deletedAt。
  # destroyWorktrees 缺省 true（软删前清理，避免磁盘孤儿）。
  deleteWorkgroup(id: ID!, destroyWorktrees: Boolean = true): Boolean!

  # 单个成员 Worktree 强制销毁：活跃成员先结束其会话（会话记录保留只读回看）再强制移除目录；
  # 未提交改动直接丢弃（不自动 commit/push）；REMOVED 终态幂等跳过（skipped=true，不报错）。
  # 允许在工作组 ACTIVE 与 ARCHIVED 状态下执行（归档后仍可清理）；已删除组拒绝。
  destroyWorkgroupWorktree(id: ID!, memberId: ID!): WorkgroupWorktreeDestroyResult!

  # 批量强制销毁（「全部强制销毁」/ 归档·删除联动的底层能力）：
  # 只处理 NONE / FAILED 项，逐项独立、并发 ≤2，返回 destroyed/failed/skipped/rejected 统计
  # （越界项计入 rejected、不计 failed；状态不变且不可重试）。
  destroyWorkgroupWorktrees(id: ID!): WorkgroupWorktreeDestroyResult!
}
```

> **设计裁决 D-C1**：单个销毁也返回 `WorkgroupWorktreeDestroyResult!`（results 恒 1 条），
> 与批量同形，前端刷新逻辑统一；单个销毁对 REMOVED 项返回 `skipped=true`（幂等跳过，不报错），
> 与 PRD「重复销毁幂等（已清理项跳过）」一致。

#### 3.1.5 强制销毁语义（契约级口径，前后端共同遵守）

1. **仅限平台登记路径**：销毁目标必须是该成员登记的 `worktreePath`，且位于控制器 worktree 目录作用域内
   （`worktreeScopePrefix` 口径：`<worktreeDir>/<workspaceName>/…`）；越界 / 未登记 → 拒绝执行（见错误表）。
2. **先停后删**：成员 `state=ACTIVE` 且会话未结束时，先 `close(suppressFallback)` 结束会话（记录保留只读回看），
   再强制移除目录；重复销毁 / 已清理项幂等跳过。
3. **强制丢弃**：`git:worktree:remove {force: true}`，失败回退 `fs:remove-dir`；目录不存在视为成功。
   **不做**自动 commit / push。
4. **失败不阻塞**：单项失败标记 `cleanupState=FAILED + cleanupError`（「待清理」，可重试）；
   批量逐项独立；归档 / 删除结果不被清理失败回滚。越界拒绝**不是清理失败**：批量结果计入 `rejected`
   （`failed` 不含），状态不变、不可重试。
5. **状态机**：`NONE/FAILED → PENDING → REMOVED | FAILED`（CAS），`REMOVED` 终态；`HUMAN` 无 worktree 恒 `NONE`。
6. **只读工作区**：全局工作区 developer（`readOnly`）调用 `destroyWorkgroupWorktree(s)` /
   `archiveWorkgroup` / `deleteWorkgroup` 一律 `global workspace is read-only`，且**零副作用**（不删目录、不归档、不软删）。

### 3.2 平台 MCP 工具契约（`agent-workgroup-orchestrator-tools`，仅 @orchestrator 会话）

> 工具错误统一 `isError: true` + `content[0].text = JSON.stringify({code, message, ...payload})`（与既有工作群组工具同形）。
> 装配范围不变：仅 `@orchestrator` 会话签发（`WorkgroupScope.memberSlug === 'orchestrator'`）；其他成员调用 `FORBIDDEN`。

#### 3.2.1 新增工具 `harness_list`

- **入参**：无。
- **语义**：查询**本工作组所在控制器**当前可用的 harness 清单（只列实际可用项）；不允许探测其他控制器（范围由 `WorkgroupScope` 锁定工作组的 `controllerId`）。
- **返回**（成功）：

```json
{
  "harnesses": [
    { "id": "opencode", "label": "OpenCode" },
    { "id": "kimi_code", "label": "Kimi Code" }
  ]
}
```

- **失败**：
  - 控制器离线 / 探测超时 / 能力缓存不可用 → `isError` + `{ "code": "HARNESS_OPTIONS_UNAVAILABLE", "message": "…可重试…" }`（**不返回空列表**，PRD 验收口径）。
  - 无 WorkgroupScope → `SCOPE_REQUIRED`；非编排者 → `FORBIDDEN`。

#### 3.2.2 新增工具 `harness_options`

- **入参**：`harness`（string，必填，harness 标识，如 `opencode`）。
- **语义**：查询指定 harness 在本工作组所在控制器上的**模式与模型清单**及**默认模式 / 默认模型**。
- **返回**（成功）：

```json
{
  "harness": "opencode",
  "modes": [ { "id": "build", "name": "Build", "description": "…" } ],
  "models": [ { "id": "mimo-v2.6-pro", "name": "MiMo v2.6 Pro", "provider": "…" } ],
  "defaultModeId": "build",
  "defaultModelId": "mimo-v2.6-pro"
}
```

> `defaultModeId` / `defaultModelId` 取探测结果的当前模式 / 当前模型（可为 null = 该 harness 无默认可判定）。
> `modes` / `models` 各自可为空数组（该 harness 真实探测结果为空），但**探测失败 / 超时不得以空数组冒充成功**。

- **失败**：
  - `harness` 不在 `harness_list` 可用集合 → `{ "code": "HARNESS_NOT_AVAILABLE", "message": "…", "availableHarnesses": [...] }`。
  - 探测失败 / 超时（`probedAt` 为空）→ `{ "code": "HARNESS_OPTIONS_UNAVAILABLE", "message": "…可重试…" }`。
  - `harness` 缺失 / 非字符串 → `INVALID_PARAMS`。

#### 3.2.3 扩展工具 `role_create`

- **入参**（既有 `slug` / `subject` / `initial_prompt` 不变，新增三个**可选**参数）：
  - `acp_server_type`（string）：成员 harness 覆盖。
  - `mode_id`（string）：成员模式覆盖；`''` = 沿用该 harness 默认模式（不覆盖）。
  - `model_id`（string）：成员模型覆盖；`''` = 沿用该 harness 默认模型（不覆盖）。
- **配置快照规则（三项全有或全无）**：
  - 三项全传 = 成员覆盖快照（创建时冻结，启动成员会话时使用）；
  - 三项全不传 = 完整继承 `Workgroup.agentConfig` 组默认；
  - **只传部分 → `INVALID_PARAMS`**（message 明确「三项需一并指定或全部不指定」），不落成员行。
- **校验顺序（失败硬拒绝且不产生半成品成员）**：
  1. 三项全有/全无；
  2. `acp_server_type` ∈ `harness_list` 可用集合，否则 `HARNESS_NOT_AVAILABLE`（回带 `availableHarnesses`）；
  3. `mode_id` 非空且该 harness 的模式清单**非空**时必须命中，否则 `MODE_NOT_AVAILABLE`（回带 `availableModes`）；
  4. `model_id` 同理，否则 `MODEL_NOT_AVAILABLE`（回带 `availableModels`）；
  5. 清单为空（探测不到清单的 harness，`harness_options` 空态）时**跳过** mode/model 命中校验（PRD「兼容探测不到清单的 harness」）；`''` 恒合法（= 不覆盖）。
- **返回**：与既有 `role_create` 一致（成员视图），新增回显 `agent_config`（三项快照或 null）。
- **错误**：既有 `INVALID_PARAMS` / `SLUG_CONFLICT` / `FORBIDDEN` / `WORKGROUP_MEMBER_START_FAILED` 不变；
  新增 `HARNESS_NOT_AVAILABLE` / `MODE_NOT_AVAILABLE` / `MODEL_NOT_AVAILABLE` / `HARNESS_OPTIONS_UNAVAILABLE`（见 3.3）。
- **FAILED 重试口径不变**：同 slug 的 `FAILED` 行视为重试（复用成员行），重试时同样按上述规则校验快照。

### 3.3 错误码与错误文案（冻结）

#### 3.3.1 MCP 工具错误 code（增量，`content[0].text` JSON `code` 字段）

| code | 触发场景 | 附带字段 |
|---|---|---|
| `HARNESS_NOT_AVAILABLE` | 成员指定的 harness 不在控制器可用集合 | `availableHarnesses` |
| `MODE_NOT_AVAILABLE` | 指定模式不在该 harness 模式清单（清单非空时） | `availableModes` |
| `MODEL_NOT_AVAILABLE` | 指定模型不在该 harness 模型清单（清单非空时） | `availableModels` |
| `HARNESS_OPTIONS_UNAVAILABLE` | `harness_list` / `harness_options` 探测失败或超时（**可重试**，不返回空列表） | — |
| `WORKTREE_PATH_INVALID` | worktree 路径不在控制器 worktree 目录作用域内（未登记 / 越界），拒绝销毁 | — |

既有 `INVALID_PARAMS` / `SCOPE_REQUIRED` / `FORBIDDEN` / `NOT_FOUND` / `INVALID_STATE` / `SLUG_CONFLICT` /
`WORKGROUP_CREATE_FAILED` / `WORKGROUP_MEMBER_START_FAILED` 的语义与文案不变（`INVALID_PARAMS` 场景追加「三项配置只传部分」，已列 C0 领域模型）。

#### 3.3.2 GraphQL 错误文案白名单（resolver `wrap()` 逐字透传，未命中收敛 `internal error`）

| 文案 | 触发场景 |
|---|---|
| `worktree path is not managed by this workspace` | 销毁目标未登记或越界（`WORKTREE_PATH_INVALID` 的 GraphQL 口径） |
| `Workgroup not found` / `成员不存在或无权限` 等既有 WorkgroupError 文案 | 归属校验失败（沿用现状逐字） |
| `global workspace is read-only` | 全局工作区 developer 写拦截（沿用现状） |
| `Not authenticated` | 未登录（沿用现状） |

> **设计裁决 D-C2**：`WORKTREE_PATH_INVALID` 在 GraphQL 侧复用 `WorktreeService` 既有文案
> `worktree path is not managed by this workspace`（单一来源，不新造第二条越界文案）；MCP 侧 code 仍为
> `WORKTREE_PATH_INVALID`（Agent 可判别），message 与 GraphQL 同文。

### 3.4 事件口径

**零新增事件通道**：Dashboard / Messages / Graph / Worktrees 维持前端 5s 轮询 `GET_WORKGROUP`
（`notifyOnNetworkStatusChange: false`）；Worktrees 页签按需查询 + 操作后 refetch。
归档清理为同步编排内 best-effort 段（不引入异步清理任务与回调事件），「待清理」项由用户在页签内显式重试。

### 3.5 鉴权与多租户边界（冻结）

| 边界 | 口径 |
|---|---|
| 查询归属 | `workgroups` / `workgroup` / `workgroupWorktrees` / `workgroupMessageBody` 一律 `actorFilter(userId)` + `applyWorkspaceScope`（workgroups）/ `applyTenantScope`（成员、消息、已读），与一期一致；不可见 / 不存在 / 已删除统一空值，不泄露存在性 |
| 写归属 | `archiveWorkgroup` / `deleteWorkgroup` / `destroyWorkgroupWorktree(s)` 与一期归档/删除同口径归属校验；仅创建人（工作区成员口径）可操作 |
| 工作组状态门 | `destroyWorkgroupWorktree(s)` 允许 `ACTIVE` 与 `ARCHIVED`（归档后仍可清理）；已删除（`deletedAt` 非空）拒绝；`sendWorkgroupMessage` 对 ARCHIVED 组维持现状拒绝（`INVALID_STATE`，前端同时禁用入口） |
| MCP 能力面 | `harness_list` / `harness_options` / `role_create` 仅 `@orchestrator`（`WorkgroupScope.memberSlug` 判定），且 scope 由 `mcp-endpoint` 按成员会话签发（会话关闭即 revoke）；探测范围**仅限本工作组所在控制器** |
| 路径守卫 | 销毁仅限成员登记的 `worktreePath` 且 ∈ `worktreeScopePrefix(controller.worktreeDir/…, workspace.name, controller.homeDir)` 作用域；`worktreePath` 为 null（含 `HUMAN`）→ 幂等跳过，不发起命令 |
| 多租户 | 四集合既有 `tenantId` 插件口径零变化；新读模型字段全部由既有集合派生，**不落新集合**；`sessionStatus` 经 `Session` 归属校验后只读 |

## 4. 数据模型（契约视角摘要）

**零新集合、零新索引、零强制存量迁移**（详见 [[proposal-workgroup-optimization-backend.md]] §4）：

- `workgroupmembers` 增量字段（全部可空/带默认）：`agentConfig {acpServerType, modeId, modelId}`、
  `worktreePath` / `worktreeBranch` / `worktreeCleanupState`(默认 `NONE`) / `worktreeCleanupError` /
  `worktreeCleanupAttemptedAt` / `worktreeRemovedAt`。
- 存量成员：`agentConfig` 恒缺省（读取回退组配置，前端标「继承」）；worktree 快照按 `sessionId` 从 `Session` 自动补全登记。
- `WorkgroupWorktree` / `WorkgroupWorktreeItemResult` / `WorkgroupWorktreeDestroyResult` 均为**读模型 / 结果模型**，不落库。

## 5. 核心流程（契约级时序）

### 5.1 编排者差异化建员

```mermaid
sequenceDiagram
    participant O as @orchestrator 会话
    participant MCP as agent-workgroup-orchestrator-tools
    participant API as agent-api
    participant C as 控制器（既有能力面）

    O->>MCP: harness_list
    MCP->>API: getAvailableServerTypes(controllerId)
    API->>C: acp:check（缓存缺失回源）
    C-->>API: 可用 harness 清单
    API-->>O: {harnesses:[…]}（失败 → HARNESS_OPTIONS_UNAVAILABLE 可重试）
    O->>MCP: harness_options(harness=opencode)
    MCP->>API: getAcpServerOptions(controllerId, opencode)
    API->>C: acp:probe-options（缓存缺失回源）
    C-->>API: modes/models/默认值
    API-->>O: {modes,models,defaultModeId,defaultModelId}
    O->>MCP: role_create(slug,subject,initial_prompt, acp_server_type/mode_id/model_id)
    MCP->>API: 校验三项全有/全无 + 命中清单 → 落成员快照
    API-->>O: 成员视图（agent_config 回显）
```

### 5.2 Worktree 强制销毁（归档联动）

```mermaid
sequenceDiagram
    participant U as 用户
    participant FE as agent-web
    participant API as agent-api
    participant C as 控制器

    U->>FE: 归档弹窗（展示 N 个 worktree，默认勾选强制销毁）
    FE->>API: archiveWorkgroup(id, destroyWorktrees=true)
    API->>API: 既有归档语义（关会话/成员 DESTROYED/组 ARCHIVED，幂等）
    loop 逐项（并发 ≤2，独立）
        API->>API: CAS NONE/FAILED→PENDING（REMOVED/PENDING 幂等跳过）
        alt 成员会话仍活跃
            API->>C: close(suppressFallback)（会话记录保留只读回看）
        end
        API->>C: git:worktree:remove {force:true}
        alt 失败
            API->>C: fs:remove-dir（回退）
        end
        alt 成功（目录不存在亦视为成功）
            API->>API: CAS → REMOVED
        else 失败
            API->>API: CAS → FAILED + cleanupError（待清理，可重试）
        end
    end
    API-->>FE: Workgroup（ARCHIVED）——清理失败不回滚归档
```

## 6. 技术决策

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| D-C1 单个销毁返回形态 | 返回单行 `WorkgroupWorktree` | 返回 `WorkgroupWorktreeDestroyResult` | **B** | 与批量同形，前端统一刷新；幂等跳过（`skipped`）有承载位 |
| D-C2 越界错误文案 | 新造 `worktree path invalid` | 复用 `worktree path is not managed by this workspace` | **B** | 单一来源，避免第二套越界文案漂移；MCP 侧用 code 区分 |
| D-C3 检索能力落点 | GraphQL 查询（人类 UI 用） | 仅 MCP 工具（编排者用） | **B** | PRD「仅编排者可用」；建组对话框沿用既有 `acpCapabilities`/`acpServerOptions` 查询，不重复暴露 |
| D-C4 探测失败口径 | 空列表降级 | 错误 + 可重试 | **B** | PRD 明确「不静默返回空列表误导编排者」；`harness_options` 以 `probedAt` 判定探测成败 |
| D-C5 清单为空时的校验 | 一律拒绝 | 跳过 mode/model 命中校验 | **B** | PRD「兼容探测不到清单的 harness」；`''` = 不覆盖恒合法 |
| D-C6 `workgroups(archived)` 缺省 | 缺省仅活跃 | 缺省全部 | **缺省全部** | PRD「不带过滤条件的既有查询行为不变（兼容现状）」 |
| D-C7 `deleteWorkgroup` 清理缺省 | 缺省 false | 缺省 true | **true** | 软删前清理避免磁盘孤儿（C0 不变量 15）；`archiveWorkgroup` 缺省 false（前端显式传勾选态） |
| D-C8 Worktrees 行集合 | 全部非 HUMAN 成员 | 仅登记了 worktree 的成员 | **B** | 「暂无 worktree」空态自然成立；HUMAN 恒无 worktree 不出行 |
| D-C9 存量 worktree 登记 | 读取时惰性回填 | 迁移一次性补全 | **迁移 + 创建时回写**（读取仅兜底） | 「自动补全登记」确定性优先；迁移幂等可重复执行 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 工作组一期/优化一期契约（`contracts/workgroup.graphql` 现状） | 增量扩展，不改既有字段语义 |
| 依赖 | 控制器能力面（`acp:check` / `acp:probe-options` / `git:worktree:remove(force)` / `fs:remove-dir`） | 全部既有，controller-api / agent-gear **零改动** |
| 约束 | 契约与 `graphql/schemas/workgroup.ts` 手写 schema 双写 | T-WGSCHEMA1 守卫扩展，漏改即红 |
| 约束 | 三项配置全有或全无 | 校验失败不落成员行（不产生半成品） |
| 约束 | 销毁不做自动 commit/push | 未提交改动直接丢弃，警示文案必须到位 |
| 约束 | 不做成员配置运行期修改 / 取消归档 | 超出本期范围 |

## 7. 项目结构（契约落点）

```
contracts/
├── workgroup.graphql            # 本方案 §3.1 全部增量（唯一裁决面）
└── mcp-server.graphql           # 平台服务注释同步（能力面增补 harness_list/harness_options）
docs/engineering/proposals/20261130-feat-workgroup-optimization/
├── proposal-workgroup-optimization-contract.md   # 本文档
├── proposal-workgroup-optimization-backend.md
├── proposal-workgroup-optimization-frontend.md
├── proposal-workgroup-optimization-infra.md
├── proposal-workgroup-optimization-qa.md
└── spec-workgroup-optimization-api.md            # 后端 API 集成测试 spec
```

## 8. 测试策略（契约面）

- **契约双写守卫**：`graphql/schemas/workgroup.test.ts`（T-WGSCHEMA1 扩展）逐类型/逐字段比对契约与手写 schema（`parse`/`print` 归一）。
- **MCP 工具面守卫**：`platform-servers.ts` 工具定义与本文档 §3.2 参数名/必填性一致（T-WGMCP 系列扩展）。
- **错误白名单**：resolver `wrap()` 透传断言（逐字）。
- 完整用例矩阵见 [[proposal-workgroup-optimization-qa.md]] 与 [[spec-workgroup-optimization-api.md]]。

## 9. 验收标准

- [ ] `contracts/workgroup.graphql` 与 `graphql/schemas/workgroup.ts` 双写一致（守卫测试绿）。
- [ ] `harness_list` / `harness_options` 仅编排者可调；探测失败返回 `HARNESS_OPTIONS_UNAVAILABLE`（非空列表）。
- [ ] `role_create` 三项全有或全无；不可用项硬拒绝且回带可用清单；不产生半成品成员。
- [ ] `workgroups(archived)` 省略 = 全部（现状零回归）。
- [ ] `workgroupWorktrees` 列出含已销毁成员的登记 worktree；越界销毁被拒。
- [ ] `archiveWorkgroup`/`deleteWorkgroup` 的 `destroyWorktrees` 缺省值符合 D-C7；清理失败不阻塞归档。
- [ ] 错误码与文案与 C0 领域模型错误表逐字一致。

## 10. 相关文档

- [PRD] `docs/product/draft/20261130-workgroup-optimization.md`
- [契约] `contracts/workgroup.graphql`、`contracts/mcp-server.graphql`
- [领域模型] `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`01-聚合与实体.md`
- [同目录方案] proposal-workgroup-optimization-{backend,frontend,infra,qa}.md、spec-workgroup-optimization-api.md
- [既有提案] `docs/engineering/proposals/20261128-feat-workgroup.md`、`20261129-feat-workgroup-optimization.md`
- [规范] `docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`
