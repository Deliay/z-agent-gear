---
description: Workgroup 优化（#762）技术方案——成员运行期更换模型的原子编排（停止并等待空闲 → 切换模型/模式 → 注入续跑提示）、成员级互斥、读模型扩展与编排者角色工具
type: Permanent
---

# Workgroup 优化（成员运行期更换模型）- 技术提案

**功能名称**: Workgroup 优化 · 成员运行期更换模型（Issue #762）
**关联 PRD**: [[../../product/draft/20261213-workgroup-member-switch-model.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-13
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261213-workgroup-member-switch-model`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（跨上下文口径）、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本文档同步更新）

> 本文档为 [Issue #762](https://github.com/Deliay/z-agent-gear/issues/762) 的技术方案，承接 [[../../product/draft/20261213-workgroup-member-switch-model.md]]，是 [[20261128-feat-workgroup.md]]（一期）、[[20261129-feat-workgroup-optimization.md]]（#614）、[[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648：成员配置快照）、[[20261201-feat-workgroup-optimization.md]]（#686）、[[20261212-feat-workgroup-worktree-modes.md]]（#760）、[[20261212-feat-workgroup-member-runtime-idle.md]]（#761：运行态读模型与成员级串行调度）的增量迭代。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

工作组成员的 harness / 模式 / 模型是创建角色时冻结的配置快照（`WorkgroupMember.agentConfig`），运行期没有任何写入口。与此同时，会话层的模型切换有一条硬约束：`sessionService.setModel` / `setMode` 仅当 `Session.status === 'idling'` 才受理，且**返回 `false` 而不抛错**。两者叠加导致：

1. **无工作组入口**：Dashboard 只有只读的配置胶囊，「更换模型」只能通过重建角色实现，代价是丢弃会话上下文与进度。
2. **执行中切换静默失效**：会话页模型切换器在执行中不可用；即使绕过 UI 调用，`setModel` 在 `running` 下静默返回 `false`，调用方无法区分「成功」与「状态不允许」。
3. **成员快照不同步**：即便在 `idling` 下切换成功，`Session.currentModelId` 变了、`WorkgroupMember.agentConfig.modelId` 仍是旧值，Dashboard 与会话实际模型脱节；成员会话失效后按快照恢复，会退回旧模型。
4. **切换不等于续跑**：换模型后没有任何提示注入，成员停在空闲，需要人再补一条消息。

```mermaid
flowchart LR
    subgraph 现状缺陷
        A[成员 running] -->|setModel 仅 idling| B[静默返回 false<br/>调用方无法感知失败]
        A -->|空闲时切换成功| C[Session.currentModelId 更新]
        C -->|无回写| D[WorkgroupMember.agentConfig 仍旧值<br/>Dashboard 脱节 / 恢复退回旧模型]
        C -->|无注入| E[成员停在空闲<br/>任务不续跑]
    end
```

### 1.2 目标

1. **原子编排**：在工作组成员级串行锁内严格按序执行「校验 → 停止 → 等待真正空闲 → 切换模型（可选模式）→ 回写成员快照 → 注入续跑提示」，任何一步失败都显式中止，不产生默认半成品状态。
2. **等待语义明确**：停止后显式等待 `session:status` 收敛为 `idling`，带超时与终态提前失败，禁止静默继续。
3. **两侧一致**：切换成功后 `Session.currentModelId/currentModeId` 与 `WorkgroupMember.agentConfig` 一致，读模型实时透出当前生效模型与该 Harness 可选模型。
4. **成员级互斥**：与既有「先停后发」消息调度共用同一把成员级 `KeyedMutex`，换模型与消息投递不交错；不同成员并行。
5. **双入口单实现**：GraphQL（人类）与编排者 MCP 工具共用同一个服务方法，规则、校验、错误文案单一来源。

### 1.3 范围

**在范围**：

- `contracts/workgroup.graphql`：`WorkgroupMember` 四个只读装配字段（`effectiveModelId` / `effectiveModeId` / `availableModels` / `availableModes`）+ 新类型 `WorkgroupMemberModelOption` / `WorkgroupMemberModeOption` + `switchWorkgroupMemberModel(...)` mutation + 错误 `extensions` 口径注释。
- agent-api：
  - `WorkgroupService.switchMemberModel`（原子编排单一实现）；
  - 停止等待能力（`awaitSessionIdle`：事件 + 轮询双通道、15s 超时、终态提前返回）；
  - 写前只读校验（`sessionService.assertSessionWritable`，`running` 与 `idling` 路径统一）；
  - 成员快照物化与回写（`agentConfig` 三项全有，`acpServerType` 冻结，运行期 `modeId` 不接受空串重置）；
  - 运行态读模型扩展（同一批 `sessions` 查询追加 `currentModelId/currentModeId/availableModels/modes`，查询次数不变）；
  - 成员级命令锁抽公共模块，供消息调度与换模型共用；
  - `agent-workgroup-orchestrator-tools` 新增 `role_switch_model`；`members_list` 增 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels`；
  - GraphQL 错误信封透传领域 `code` 与 `details`（`wrap()` 改造）；
  - 续跑提示文案收口 `workgroup-prompts.ts`；
  - 停滞周期复位挂钩（续跑成功后）。
- agent-web：Dashboard 成员行当前模型展示与「更换模型」入口、`WorkgroupSwitchModelDialog`（模型 / 模式 / 续跑指令 + 三阶段进度与失败步骤）、`graphql/workgroup.ts` 字段与 mutation、状态矩阵补充「可更换」判定。
- 领域模型：C0 / 50 / 02 / 索引同步。

**不在范围**：

- 跨 Harness 更换（`acpServerType` 变更）：仍由重建角色承担，本期不做运行期 Harness 迁移。
- 基于配额 / 成本 / 失败率的**自动**换模型策略与备用模型链（本期仅人工与编排者显式触发）。
- 失效（`FAILED`）/ 断连成员的自动恢复后再切换；此类成员仍走既有「继续」或重建。
- 工作流节点会话的模型切换（属工作流编排，不在本期）。
- 群消息 / 通知：不新增群消息、不新增通知类别与渠道。
- 修改 `sessionService.setModel/setMode` 的 idling 守卫（守卫是本方案的安全前提，不放宽）。
- 成员级锁的跨实例化（沿用仓库既有单实例部署约束，见 `keyed-mutex.ts`）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph agent-web
        DASH[WorkgroupDashboardTab<br/>当前模型 + 更换模型入口]
        DLG[WorkgroupSwitchModelDialog<br/>模型 / 模式 / 续跑指令 + 三阶段进度]
        GQLDOC[graphql/workgroup.ts<br/>运行态 fragment + switch mutation]
        SM[status-matrix.ts<br/>可更换判定与语义色]
    end
    subgraph agent-api
        GQL[GraphQL workgroup resolver<br/>switchWorkgroupMemberModel / 字段装配]
        SVC[WorkgroupService<br/>switchMemberModel 原子编排]
        LOCK[member-command-mutex<br/>成员级 KeyedMutex（与 dispatch 共用）]
        WAIT[SessionService.awaitSessionIdle<br/>session:status 事件 + DB 轮询]
        SESS[SessionService<br/>cancelGeneration / setModel / setMode / addMessage]
        PROMPT[workgroup-prompts<br/>续跑提示文案单一来源]
        RT[member-runtime<br/>运行态 + 模型读模型批量装配]
        TOOL[orchestrator-tools<br/>role_switch_model]
    end
    subgraph controller-api
        SC[session-command<br/>session:command / session:message 单连接按序消费]
        CM[acp-session-manager<br/>acp:cancel / acp:set-model / acp:set-mode]
    end
    REDIS[(Redis pub/sub<br/>session:command / session:message / session:status)]
    MDB[(MongoDB<br/>workgroups / workgroupmembers / sessions / acpmessages)]

    DLG --> GQLDOC --> GQL --> SVC
    DASH --> GQLDOC
    SM --> DASH
    SVC --> LOCK --> WAIT --> SESS
    SVC --> PROMPT
    SVC --> RT --> MDB
    SVC --> MDB
    TOOL --> SVC
    SESS --> REDIS --> SC --> CM
    CM --> REDIS --> WAIT
```

### 2.2 技术栈

- **契约**：GraphQL（`contracts/*.graphql` 单一事实来源，手写 schema 与契约逐字比对的防漂移测试）。
- **后端**：Node.js + Express + GraphQL-Yoga + Mongoose（MongoDB）；Redis pub/sub（`session:command` / `session:message` / `session:status`）；进程内 `KeyedMutex`。
- **前端**：React + TypeScript + Vite（agent-web）+ Apollo Client（详情页 5s 轮询，`notifyOnNetworkStatusChange: false`）。
- **工具面**：平台 MCP（`agent-workgroup-orchestrator-tools`，JSON-RPC over `handleWorkgroupMcpRequest`）。
- **观测**：pino 结构化日志（口径见 `contracts/observability.md`）。

### 2.3 模块划分与项目结构

| 模块 | 职责 | 本次变更性质 |
|---|---|---|
| `contracts/workgroup.graphql` | 工作组读写契约 | 增量：4 个只读字段 + 2 个类型 + 1 mutation + 错误信封注释 |
| agent-api `services/workgroup/member-command-mutex.ts` | 成员级命令串行锁（dispatch 与换模型共用） | 新增模块（从 `service.ts` 抽出既有锁） |
| agent-api `services/workgroup/service.ts` | `switchMemberModel` 原子编排、快照回写、停滞复位 | 增量 |
| agent-api `services/session.ts` | `awaitSessionIdle`（事件 + 轮询 + 超时）；写前只读校验复用 | 增量能力 |
| agent-api `services/workgroup/member-runtime.ts` | 运行态读模型扩展（模型 / 模式 / 可选模型 / 可选模式同批装配） | 增量 |
| agent-api `services/workgroup/workgroup-prompts.ts` | 续跑提示文案单一来源 | 增量 |
| agent-api `services/workgroup/orchestrator-tools.ts` + `platform-servers.ts` | `role_switch_model` 工具定义与处理；`members_list` 字段扩展 | 增量 |
| agent-api `graphql/{schemas,resolvers}/workgroup.ts` | 字段透出、选择集惰性装配、mutation 映射、错误 `extensions` 透传 | 增量 |
| agent-web `graphql/workgroup.ts` | fragment 与 mutation 文档、类型 | 增量 |
| agent-web `components/workgroup/WorkgroupDashboardTab.tsx` | 当前模型展示与入口 | 增量 |
| agent-web `components/workgroup/WorkgroupSwitchModelDialog.tsx` | 更换模型弹窗与三阶段进度 | 新增组件 |
| agent-web `lib/status-matrix.ts` | 可更换判定（唯一词表来源） | 增量 |

## 3. API 契约设计

> 本需求不新增 REST / OpenAPI 端点（对外仅 GraphQL 与既有平台 MCP 工具面）；事件通道全部复用既有 Redis 通道，不新增 AsyncAPI 定义。

### 3.1 GraphQL 契约增量（`contracts/workgroup.graphql`）

```graphql
# 成员当前 Harness 的可选模型（读时取自会话 ACP 协商快照，不落库）
type WorkgroupMemberModelOption {
  id: String!
  name: String!
  provider: String
}

# 成员当前 Harness 的可选模式（读时取成员会话 modes，不落库）
type WorkgroupMemberModeOption {
  id: String!
  name: String!
  description: String
}

type WorkgroupMember {
  # 既有字段不变

  # 当前生效模型 id（读时装配：Session.currentModelId
  # ?? 成员快照 modelId ?? 组默认 modelId ?? null）
  effectiveModelId: String
  # 当前生效模式 id（同口径；'' 仅表示「该 harness 默认模式」快照值，不是运行期可写值）
  effectiveModeId: String
  # 该成员当前 Harness 的可选模型清单（读时取成员会话 availableModels，不落库；
  # 无会话为 null，会话存在但清单为空返回空数组）
  availableModels: [WorkgroupMemberModelOption!]
  # 该成员当前 Harness 的可选模式清单（读时取成员会话 modes，不落库；
  # 无会话为 null，会话存在但清单为空返回空数组）
  availableModes: [WorkgroupMemberModeOption!]
}

extend type Mutation {
  # 工作组成员运行期更换模型（人类入口）。
  # 严格按序：只读校验 → 停止（running 时）→ 等待 idling（15s 上限）→ 切换模型（可选模式）
  # → 回写成员配置快照 → 注入续跑提示 → 续跑成功后复位停滞周期。任一硬失败即整体中止（不发送续跑提示）。
  # modeId：缺省 / null / '' 一律表示「保持当前模式」，不下发 set-mode；
  #         需要切换模式时必须传权威清单内的非空 modeId。
  # 无变更：目标模型等于当前生效模型且未指定有效不同模式 → INVALID_PARAMS，不停止、不续跑。
  # 错误：INVALID_PARAMS / NOT_FOUND / INVALID_STATE / MODEL_NOT_AVAILABLE /
  #      MODE_NOT_AVAILABLE / HARNESS_OPTIONS_UNAVAILABLE / SESSION_STOP_TIMEOUT /
  #      CONTINUE_PROMPT_FAILED（语义见 §3.3）。
  switchWorkgroupMemberModel(
    workgroupId: ID!
    memberId: ID!
    modelId: String!
    modeId: String
    continuePrompt: String
  ): WorkgroupMember!
}
```

**语义要点**

- 返回 `WorkgroupMember!`（与 `nudgeWorkgroupMember` 返回实体同风格）：前端据此刷新成员行；运行态字段按需装配，mutation resolver 返回的视图携带 `effectiveModelId/effectiveModeId/availableModels/availableModes`。
- `continuePrompt` 为可选**附加**指令（服务端单行化，≤500 字符）；缺省或空串使用服务端默认续跑文案，不把空串当「不续跑」。
- `modeId` 的运行期语义与创建期快照语义**必须区分**：创建期 `''` 表示「沿用该 harness 默认模式」；运行期 `''` / null / 缺省一律等价「保持当前模式」，**不调用 `setMode`**。原因是 `controller-api` 的 `acp:set-mode` 分支要求 `command.modeId` 为真值，空串会被静默丢弃，而 ACP `set_mode` / `set_config_option` 也不支持把活跃会话重置为默认模式；若仍写库就会出现「DB 已改、Agent 未改」的两侧分裂。要切模式必须传权威清单中的非空 `modeId`（见 D11）。
- **无变更拦截**：`modelId === effectiveModelId` 且未传有效不同 `modeId` → `INVALID_PARAMS`（避免为了「换到同一个模型」去停止正在执行的成员、白白消耗一个回合）。仅切模式（模型不变、模式不同）是允许的。
- 四个新字段是**读时计算字段**，唯一事实源为 `sessions`，不新增持久化字段（与 `sessionStatus` / `lastSessionActivityAt` 同源先例）。
- `availableModels` / `availableModes`：无会话或会话行缺失返回 `null`；会话存在但协商清单为空返回空数组（前端按「无清单」禁用对应选择并给出说明）。**读路径不做 harness 探测兜底**（详见 D4a）。
- `WorkgroupMember.agentConfig` 的契约注释同步修正：**快照可经运行期更换模型更新 `modeId/modelId`，`acpServerType` 创建后不变**（覆盖 #648「创建时冻结」的表述范围）。
- 复用 `AgentModelInfo` 会牵出「模型来源三档推断」（`modelService.listSourceLibrary`）且工作组成员并不需要该语义，故定义轻量 `WorkgroupMemberModelOption` / `WorkgroupMemberModeOption`，避免跨契约耦合与额外平台库查询。

### 3.2 MCP 工具契约增量（`agent-workgroup-orchestrator-tools`）

```jsonc
{
  "name": "role_switch_model",
  "description": "为组内成员更换模型并续跑：先停止当前回合，等待其空闲后切换模型（可选模式），再注入续跑提示。仅在同一 Harness 内更换；适用于成员模型配额耗尽或能力不足。",
  "inputSchema": {
    "type": "object",
    "properties": {
      "member": { "type": "string", "description": "成员 slug（由 members_list 获得）" },
      "model_id": { "type": "string", "description": "目标模型 id（须在成员当前 Harness 的可用模型清单内）" },
      "mode_id": { "type": "string", "description": "可选模式 id；缺省 / 空串 = 保持当前模式（要切模式须传成员当前 Harness 的模式清单中的非空 id）" },
      "continue_prompt": { "type": "string", "description": "可选续跑附加指令（≤500 字符）" }
    },
    "required": ["member", "model_id"]
  }
}
```

返回（`content[0].text` 为 JSON）：

```jsonc
{
  "member": { "slug": "reviewer", "state": "ACTIVE", "sessionStatus": "running", "acpServerType": "opencode" },
  "previousModelId": "claude-sonnet-4",
  "modelId": "claude-opus-4",
  "modeId": "default",
  "continued": true
}
```

- 仅 `@orchestrator`（沿用 `requireOrchestratorScope`）：无 scope → `SCOPE_REQUIRED`，非编排者 → `FORBIDDEN`。
- `members_list` 增补成员的 `acpServerType`（当前生效 Harness：`session.acpServerType ?? member.agentConfig?.acpServerType ?? group.agentConfig.acpServerType`）、`effectiveModelId`、`effectiveModeId` 与 `availableModels`（可选模式清单不重复下发，编排者需要时用 `harness_options(acpServerType)` 获取）。以上字段全部来自同一次运行态批量装配（同一 `sessions` 查询），**零额外查询**，使编排者无需盲猜 Harness 即可完成「查清 → 决定 → 切换」闭环。
- 入参使用 snake_case（MCP wire 既有约定），内部统一映射到 `switchMemberModel` 的参数；**不新增第二套执行链路**。

### 3.3 事件与错误码

**复用的事件通道（零新增通道）**

| 通道 | 方向 | 本次用法 |
|---|---|---|
| `session:command {acp:cancel}` | agent-api → controller-api | 成员 `running` 时停止当前回合 |
| `session:command {acp:set-model}` | agent-api → controller-api | 切换模型 |
| `session:command {acp:set-mode}` | agent-api → controller-api | 切换模式（可选） |
| `session:status` | controller-api → agent-api | 等待 `idling` 收敛；`ended` / `disconnected` 提前失败 |
| `session:message` | agent-api → controller-api | 注入续跑提示（`direction='input'`） |
| `session:status`（controller 侧 set-model 附带 `currentModelId`） | controller-api → 前端 SSE | 会话页模型展示实时同步（既有行为） |

**错误码（新增 2 个，其余复用 `WorkgroupError`）**

| 入口 | 场景 | code / 文案要点 |
|---|---|---|
| GraphQL / MCP | 参数缺失、空 `modelId`、`continuePrompt` > 500 字符、目标模型与当前生效模型相同且未改模式 | `INVALID_PARAMS` |
| GraphQL / MCP | 工作组不可见 / 已删除、成员不存在或跨组 | `NOT_FOUND`（不泄露存在性） |
| GraphQL / MCP | 工作组已归档、成员非 `ACTIVE`、无会话、`HUMAN` | `INVALID_STATE` |
| GraphQL / MCP | 会话 `connecting` / `disconnected` / `ended` / 行缺失 | `INVALID_STATE`（提示会话不可用及恢复方式） |
| GraphQL / MCP | 会话只读留档（控制器缺失 / 云电脑非 RUNNING / 工作区缺失 / 成员已销毁或失效 / 组归档） | `INVALID_STATE`（`assertSessionWritable` 拒绝；文案统一「会话不可写」） |
| GraphQL / MCP | 目标模型不在权威清单 | `MODEL_NOT_AVAILABLE`（`details.availableModels` 回带清单） |
| GraphQL / MCP | 目标模式不在权威清单 | `MODE_NOT_AVAILABLE`（`details.availableModes`） |
| GraphQL / MCP | 会话清单为空且 harness 探测失败/超时 | `HARNESS_OPTIONS_UNAVAILABLE`（硬失败，可重试；**不静默放行**） |
| GraphQL / MCP | 停止后 15s 未收敛 `idling` | `SESSION_STOP_TIMEOUT`（新增；提示可能原因与重试方式） |
| GraphQL / MCP | 模型已切换但续跑提示注入失败 | `CONTINUE_PROMPT_FAILED`（新增；文案必须说明「模型已切换」） |

**GraphQL 错误信封（本方案新增，MCP 不变）**

- `wrap()` 捕获 `WorkgroupError` 时改为：`throw new GraphQLError(err.message, { extensions: { code: err.code, ...(err.details ? { details: err.details } : {}) } })`——`message` 仍逐字透传，非业务错误仍收敛 `internal error`（不带 `code`）。
- 前端据此用 `graphQLErrors[0].extensions.code` 映射三阶段的失败步骤与专门文案，并读取 `extensions.details.availableModels / availableModes` 就地刷新候选清单；**不再依赖解析中文文案**。
- 该改造是**增量**：既有 `message` 与错误语义不变，既有调用方零回归；仅新增 `extensions` 字段。
- MCP 错误信封保持 `isError: true` + `content[0].text = JSON.stringify({ code, message })`，`details` 由 `message` 展开口径不变。
- 新增 code 仅 `SESSION_STOP_TIMEOUT` / `CONTINUE_PROMPT_FAILED` 两类；其余全部复用 #648 / #761 已有 code，避免错误词表膨胀。

### 3.4 变更语义

| 入口 | 现状 | 本方案 |
|---|---|---|
| `WorkgroupMember.agentConfig` | 创建时冻结、运行期只读 | `acpServerType` 冻结；`modeId/modelId` 可经换模型更新（三项全有，继承 → 物化为覆盖；`modeId` 不写运行期空串语义） |
| `sessionService.setModel/setMode` | 仅 `idling` 受理，`false` 静默 | 语义不变（作为最后一道并发防线）；调用方必须显式处理 `false` |
| `workgroup` 查询 | 成员展示旧配置快照 | 追加 4 个读时字段（`effectiveModelId/effectiveModeId/availableModels/availableModes`，按选择集惰性装配） |
| `members_list` | 运行态元数据 | 追加 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels` |
| GraphQL `wrap()` | 仅透传 `message` | 追加 `extensions.code` 与 `extensions.details`（`message` 逐字不变） |
| 消息投递（先停后发） | 成员级 `KeyedMutex` | 共用同一把锁（key 不变），与换模型互斥 |
| 停滞周期复位 | 4 个入口 | 增第 5 个入口：换模型并**续跑成功后**复位（`addMessage` 失败不复位） |

### 3.5 鉴权与多租户边界

- **GraphQL**：`switchWorkgroupMemberModel` 先 `assertWritable()`（全局只读工作区拒绝）+ `loadGroup(userId, id)`（`actorFilter` + `applyWorkspaceScope` 可见集，软删默认过滤），再按 `{_id: memberId, workgroupId}` 读成员；跨组 `memberId` 一律 `NOT_FOUND`。
- **会话归属三元校验**：`session.workgroupInstanceId === workgroupId`、`session.workgroupMemberId === member._id`（缺失时按既有 `nudgeMember` 口径容忍）、`member.sessionId === session._id`；任一不符即 `INVALID_STATE`，杜绝跨组/跨角色写入。
- **写前统一只读校验**：无论会话是 `running` 还是 `idling`，锁内执行任何写操作（停止 / `setMode` / `setModel` / 注入）之前必须先调用 `sessionService.assertSessionWritable(sessionId, userId)`，覆盖「控制器已解绑 / 云电脑非 RUNNING / 项目工作区缺失 / 成员已销毁或失效 / 组已归档」等只读留档场景；失败统一映射 `INVALID_STATE`（文案「会话不可写」），**零副作用**。`cancelGeneration` 内部虽有同类校验，但 `setModel/setMode` 没有，因此在 `idling` 路径跳过停止时尤其不能省略这一步。
- **MCP**：`workgroupId` 只来自平台签发的 scoped token（`WorkgroupScope`），不接受入参覆盖；`requireOrchestratorScope` + `assertMemberScope` 双重校验。
- **模型清单（写路径）**：以会话 ACP 协商得到的 `availableModels` / `modes` 为主（不受前端影响），缺失时回退 `getHarnessOptions(userId, group.controllerId, session.acpServerType)`——探测被锁定在本工作组所在控制器，不接受跨控制器查询；两者都不可用则硬失败。
- **模型清单（读路径，D4a）**：`availableModels` / `availableModes` 只读会话协商快照，**不做探测兜底**——详情页按 5s 轮询读取，不能为了补清单反复拉起 Harness 探测实例；写路径的一次性探测仍会兜底校验，因此读侧展示与写侧校验的口径差异不会导致越权或错误切换。
- **多租户**：成员行写入沿用 `workgroupmembers` 的 `userId/tenantId` 租户作用域插件；会话写入沿用 `sessions` 既有作用域，不新增旁路。

## 4. 数据模型

### 4.1 数据库设计

**零新增字段、零迁移、零回填。** 变更仅发生在既有字段的取值与读模型装配：

| 字段 | 位置 | 变化 |
|---|---|---|
| `agentConfig.acpServerType` | `workgroupmembers` | 不变（Harness 创建后冻结） |
| `agentConfig.modeId` | `workgroupmembers` | 仅在「请求了有效模式切换」时写入目标模式；未切模式时取当前生效模式（`session.currentModeId ?? 原快照 ?? 组默认 ?? ''`）。运行期**不接受**用空串表达「重置为 harness 默认」 |
| `agentConfig.modelId` | `workgroupmembers` | 换模型成功时写入目标模型；原为 `null`（继承）时与 `acpServerType` / 生效模式一并物化 |
| `idleActionCount` / `idleActionAt` | `workgroupmembers` | **续跑提示注入成功后**复位为 `0` / `null`（第 5 个复位入口）；注入失败不复位 |
| `currentModelId` / `currentModeId` | `sessions` | 由既有 `sessionService.setModel/setMode` 写入（agent-api）+ controller-api 乐观镜像 |

**读模型计算字段（非持久化）**

| 字段 | 来源 / 口径 |
|---|---|
| `effectiveModelId` | `sessions.currentModelId` ?? `workgroupmembers.agentConfig.modelId` ?? `workgroups.agentConfig.modelId` ?? `null` |
| `effectiveModeId` | 同口径（`currentModeId` ?? 成员快照 ?? 组默认） |
| `availableModels` | `sessions.availableModels`（`[{id,name,provider}]`，会话协商快照）；无会话 / 会话行缺失为 `null` |
| `availableModes` | `sessions.modes`（`[{id,name,description}]`，会话协商快照）；无会话 / 会话行缺失为 `null`；空数组按「无模式清单」处理 |
| `agentConfig`（既有） | 物化后恒为三项非空；读侧 `normalizeMemberAgentConfig` 语义不变 |

> `effectiveModelId` / `effectiveModeId` 必须由**已持有 group 的装配阶段**计算（`listViews` / `get` / mutation 返回值均已加载 group），避免 resolver 内再查一次组默认；`availableModels` / `availableModes` 与既有运行态字段共用同一次 `sessions` 批量查询（`select('status currentModelId currentModeId availableModels modes')`），批量查询次数恒为 2。
>
> `members_list` 的 `acpServerType` 同样由装配阶段回退计算（`session.acpServerType ?? 成员快照 ?? 组默认`），不新增查询。

### 4.2 缓存设计

**零新增缓存键。** 模型清单与当前模型全部读 `sessions` 文档（`availableModels` 在 `session/new` 时由 controller 回执落库）；controller-api 既有的 `session:{id}:currentModelId` 缓存（写于 set-model 的状态广播）语义不变，agent-api 不依赖该键做正确性判断。

## 5. 核心流程设计

> 本节只描述核心流程与关键设计点；任务拆解、用例矩阵与文件级改动由下游「实现方案」节点展开。

### 5.1 流程 A：原子编排（停止 → 等空闲 → 切换 → 续跑）

```mermaid
sequenceDiagram
    participant U as 用户 / 编排者
    participant A as WorkgroupService
    participant L as member-command-mutex
    participant DB as MongoDB
    participant S as SessionService
    participant R as Redis
    participant C as controller-api

    U->>A: switchWorkgroupMemberModel(workgroupId, memberId, modelId, modeId?, continuePrompt?)
    A->>DB: loadGroup（可见性 / ACTIVE）+ 成员行
    A->>DB: Session（归属三元校验 + status + availableModels + modes）+ 只读原因
    alt 目标模型 / 模式不在权威清单，或目标与当前生效值相同且未改模式
        A-->>U: MODEL_NOT_AVAILABLE / MODE_NOT_AVAILABLE / INVALID_PARAMS（无变更）
    else 校验通过
        A->>L: runExclusive(memberCommandKey)
        A->>S: assertSessionWritable(sessionId)（running / idling 统一）
        A->>DB: 锁内重读 Session.status
        alt status = running
            A->>S: cancelGeneration(sessionId)
            A->>S: awaitSessionIdle(sessionId, 15s)
            S->>DB: 初读 + 轮询（500ms）
            S->>R: 订阅 session:status
            C-->>R: idling / ended / disconnected
            R-->>S: 状态事件（idling 时二次核读 DB）
            alt 超时
                A-->>U: SESSION_STOP_TIMEOUT（原模型不变）
            else ended / disconnected
                A-->>U: INVALID_STATE（会话不可用）
            end
        else status = idling
            Note over A: 直接进入切换
        end
        A->>S: setMode(modeId)（仅当请求了有效非空模式）
        A->>S: setModel(modelId)
        alt setModel / setMode 返回 false
            A->>S: best-effort 回滚模式
            A-->>U: INVALID_STATE（状态已变化，未续跑）
        else 切换成功
            A->>DB: CAS 回写 agentConfig（三项物化）
            A->>S: addMessage(续跑提示, direction=input)
            alt 续跑注入失败
                A-->>U: CONTINUE_PROMPT_FAILED（模型已切换；不复位停滞周期）
            else 续跑注入成功
                A->>DB: 复位停滞计数（idleActionCount=0 / idleActionAt=null）
                A-->>U: WorkgroupMember（含 effectiveModelId / availableModels / availableModes）
            end
        end
        A->>L: 释放
    end
```

**阶段判定矩阵（锁内重读 `Session.status` 后）**

> 锁外只做「可见性 / 入参 / 成员与会话归属 / 模型清单 / 无变更」等无副作用校验（快速失败，不在锁内做探测类 IO）；所有涉及状态判定与写操作的步骤（只读校验、停止、等待、切换、落库、注入、复位）都在成员级锁内完成。
>
> **复位时机**：`agentConfig` 回写必须在 `setModel` 成功后、`addMessage` 之前完成（保证「续跑注入失败」这一部分成功态下 Dashboard 已展示新模型）；停滞周期复位必须在 `addMessage` **成功之后**执行——续跑失败时成员仍停在 `idling`，此时清零会把上一轮的停滞事实抹掉。

| 会话状态 | 动作 | 失败语义 |
|---|---|---|
| `idling` | 跳过停止，直接切换 | — |
| `running` | `cancelGeneration` → `awaitSessionIdle` | 15s 未收敛 → `SESSION_STOP_TIMEOUT`；`ended`/`disconnected` → `INVALID_STATE` |
| `connecting` | 拒绝 | `INVALID_STATE`（会话未就绪，请稍后重试） |
| `disconnected` | 拒绝 | `INVALID_STATE`（会话断连，需先恢复） |
| `ended` / 文档缺失 | 拒绝 | `INVALID_STATE`（会话不可用） |
| `HUMAN` / 无 `sessionId` | 拒绝 | `INVALID_STATE` |

### 5.2 流程 B：等待空闲（`awaitSessionIdle`）

```mermaid
flowchart TD
    A[进入等待] --> B[先订阅 session:status 多监听通道<br/>再读取 DB 当前状态]
    B --> C{DB 是否已 idling}
    C -->|是| Z[返回 idling]
    C -->|否| D{是否终态 ended / disconnected}
    D -->|是| Y[返回终态]
    D -->|否| E[启动 500ms 轮询兜底 + 等待状态事件]
    E --> F{收到 idling 事件}
    F -->|是| G[二次核读 DB 确认]
    G --> H{DB 为 idling}
    H -->|是| Z
    H -->|否| E
    F -->|否| I{轮询到 idling / 终态}
    I -->|是| Z
    I -->|否| J{达到 15s 上限}
    J -->|否| E
    J -->|是| X[返回 timeout]
```

**设计要点**

1. **先订阅后读取**：避免「事件在初次读取与订阅之间到达」的丢失窗口；即使漏掉事件，轮询兜底也能收敛。
2. **事件 + 轮询双通道**：`session:status` 是 Redis 广播，多实例都能收到；轮询是对订阅建立时序与进程重启的兜底，间隔 500ms、定时器 `unref`，不阻止进程退出。
3. **不使用单槽 `onSessionIdled`**：该槽位被工作流编排器独占（#761 已踩坑），必须走 `onSessionStatus` 多监听通道。
4. **终态提前失败**：`ended` / `disconnected` 立即返回，避免用户白等 15 秒。
5. **不做自动重试**：超时即失败并把决策权交回调用方（人 / 编排者），符合「失败必须显式」的项目教训。

### 5.3 流程 C：命令顺序与续跑注入

```mermaid
sequenceDiagram
    participant A as agent-api
    participant R as Redis
    participant C as controller-api
    participant W as agent(controller)

    A->>R: publish session:command acp:set-model
    R-->>C: session:command（订阅连接 M）
    C->>W: emit acp:set-model
    C->>C: Session.currentModelId 乐观写 + publish session:status(currentModelId)
    A->>R: publish session:message（续跑提示）
    R-->>C: session:message（同一订阅连接 M）
    C->>W: 转发 prompt（新回合）
```

**顺序保证（到 controller-api 为止）**：controller-api 的 `session-command` 用**同一个订阅连接**同时订阅 `session:command` 与 `session:message`，Redis 在单连接上按发布顺序投递；`acp:set-model` 的 socket emit 在 `dispatchCommand` 的首个 `await` 之前同步完成，因此「set-model 先于 prompt 到达控制器」在 controller-api 侧得到保证。agent-api 侧按「先 `setModel` 再 `addMessage`」的固定顺序发布，不依赖时间戳或重试。

> 若未来把 `session:command` 与 `session:message` 拆成不同订阅连接，本顺序保证即失效——该约束写入提案与契约注释，作为后续改动的显式红线。

**风险边界（到 agent-gear 为止，不在本方案的保证范围内）**：

1. `controller-api` 的 `acp:set-model` 只保证 **emit 顺序**；`agent-gear` 的 `socket.on('acp:set-model')` 是 fire-and-forget（`bridge.setModel(...).catch(log)`），不会阻塞随后到达的 `bridge.sendInput()`。因此极端情况下首个续跑提示可能在旧模型上被受理，从下一回合起才稳定使用新模型。
2. 无 model `configOption` 的旧 Agent 会在 `bridge.setModel` 抛错，但该错误只在 `agent-gear` 本地记 `acp_set_model_failed`，无回执上送；agent-api 无法在本层区分「已应用」与「静默失败」。
3. 上述两点是**既有会话页模型切换的同一限制**（用户在会话页切换后立刻输入也有同样风险），本方案不放大它（仍严格按序发布、且只注入一条续跑提示）。

**建议的下游硬化（由「实现方案」评估，不在本节点展开）**：在 `agent-gear` 的 `bridge` 内对 `setMode/setModel` 与 `sendInput` 做轻量串行排队（或为 `acp:set-model` 增加回执），使「模型生效」成为 prompt 的前置条件。若实现方案不采纳，需在验收中显式记录该限制，并保留「续跑首回合可能使用旧模型」的已知风险说明。

### 5.4 流程 D：读模型装配（模型 / 模式字段）

```mermaid
sequenceDiagram
    participant Q as GraphQL workgroup(id) / mutation 返回 / members_list
    participant S as WorkgroupService
    participant M as member-runtime
    participant DB as MongoDB

    Q->>S: get / listViews(withRuntime=true) / listMemberRuntime
    S->>DB: workgroupmembers + workgroups（组默认）
    S->>M: loadMemberRuntime(sessionIds)
    M->>DB: sessions.find({_id in …}).select('status currentModelId currentModeId availableModels modes acpServerType')
    M->>DB: acpmessages.aggregate(max createdAt)
    M-->>S: sessionStatus / lastActivity / currentModelId / currentModeId / availableModels / modes / acpServerType
    S->>S: effectiveModelId / effectiveModeId / acpServerType 回退计算
    S-->>Q: 成员视图（含模型与模式字段）
```

- 查询次数不变（仍为 `sessions` + `acpmessages` 两次批量）；侧边栏 `GET_WORKGROUPS` 不请求这些字段 → 零额外查询。
- `effectiveModelId` / `effectiveModeId` / `acpServerType` 需要组默认参与回退，因此在 service 装配阶段计算（group 已在内存）；`member-runtime` 只负责批量取会话侧事实，保持「单一职责 + 零逐成员查询」。
- `availableModels` / `availableModes` 不含探测兜底（D4a），只反映会话协商快照；为空时前端给出「暂未获得清单」提示。

### 5.5 并发、互斥与失败恢复

| 竞争方 | 保护手段 | 结果 |
|---|---|---|
| 群消息「先停后发」调度 | 与换模型共用成员级 `KeyedMutex`（同一 key） | 二者串行，不交错停/切/发 |
| 同一成员重复换模型 | 同一把成员级锁 | 串行执行；后一次基于前一次结果 |
| 不同成员 | 不同 key | 并行，互不阻塞 |
| 会话页手动发消息 / 停止（不经该锁） | `setModel/setMode` 的 `idling` 守卫 + 锁内重读 + `false` 显式失败 | 明确失败，不隐式覆盖 |
| 只读留档会话（控制器解绑 / 云电脑停止 / 工作区缺失 / 成员失效或销毁 / 组归档） | 锁内先 `assertSessionWritable`（`running`/`idling` 统一） | `INVALID_STATE` 拒绝，零副作用 |
| `role_destroy` / 归档 | 既有 `workgroupMemberStateMutex` + 成员状态 CAS 回写 | 若角色中途销毁：切换可能已发生，但会话随即关闭；返回 `INVALID_STATE`，不注入续跑 |
| 停止等待超时 | 有界等待 + 显式错误 | 原模型不变，可重试 |
| 目标与当前生效模型相同且未改模式 | 锁外无变更校验 | `INVALID_PARAMS`，不停止、不续跑 |

**半成品边界（显式定义）**

- 默认结果只有两种：**全部完成** 或 **明确失败且原模型不变**。
- 唯一允许的「部分成功」：模型已切换、续跑提示注入失败（`CONTINUE_PROMPT_FAILED`）——文案必须说明「模型已切换，请手动让成员继续」，Dashboard 已反映新模型。
- 模式先于模型应用；模型失败时 best-effort 回滚模式（失败仅 `warn` 记录），因为二者都是乐观命令，`false` 意味着会话已不再 `idling`，回滚成功率不作为正确性前提。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 备选 | 裁决理由 |
|---|---|---|---|
| D1 | 原子编排收敛为 `WorkgroupService.switchMemberModel` 单一方法，GraphQL 与 MCP 共用 | 前端串联「停止 + 等空闲 + 切换 + 发消息」多个入口 | 四步必须原子；拆到客户端会出现「停完没切」「切完没续」的半成品，且规则无法单一来源 |
| D2 | 与消息调度**共用同一把成员级 `KeyedMutex` 与同一 key** | 新增第二把锁 | 两把锁无法互斥，会交错「停止 / 切换 / 投递」；同一 key 是唯一能让「先停后发」与「换模型」串行的手段 |
| D3 | 停止等待采用「`onSessionStatus` 多监听 + 500ms DB 轮询 + 15s 上限」 | 仅轮询 / 仅事件 / 复用 `onSessionIdled` | 仅轮询浪费且抖动；仅事件可能丢（订阅时序、进程重启）；`onSessionIdled` 是单槽位且已被工作流占用 |
| D4 | **写路径**模型清单以 `Session.availableModels` / `modes` 为主、`harness_options` 探测为兜底；两者都不可用则**硬失败** | 与 `role_create` 一样「清单为空则跳过校验」 | 运行期换错模型的代价高于创建角色；角色创建可容忍「探测不到」，换模型必须证明目标可用，否则宁可不换 |
| D4a | **读路径** `availableModels` / `availableModes` 只读会话协商快照，**不做探测兜底** | 读模型也回退 harness 探测 | 详情页按 5s 轮询，探测需要拉起/复用 Harness 实例，属于重 IO；读侧为空时前端禁用选择并提示，写侧一次性探测仍会兜底校验，不会导致错误切换 |
| D5 | 成员快照物化：`acpServerType` 取自会话/组默认并冻结，`modeId/modelId` 写目标值；三项全有 | 只写 `modelId`、保留部分继承 | 违反 #648「三项全有或全无」不变量；部分快照会让 `resolveMemberAgentConfig` 的继承判定失效 |
| D6 | 命令顺序依赖 controller-api 单订阅连接，不新增 set-model 确认协议；**明确记录「到 agent-gear 为止不再保证顺序」的风险边界** | 新增 `acp:set-model:result` 回执 + 超时 | 现有链路保证 controller-api 侧 emit 顺序；但 agent-gear 的 set-model 是 fire-and-forget，回执需要跨服务协议改造，超出本节点范围。因此把风险显式登记，交由下游「实现方案」评估 bridge 侧串行排队或回执硬化 |
| D7 | 续跑**成功**后复位停滞周期（第 5 个复位入口） | 不复位，等成员自报 | 续跑提示开新回合，旧周期的「未汇报」判定已失效；不复位会把上一轮停顿的计数带到新回合，产生误报停滞。复位必须在 `addMessage` 成功后执行，续跑失败时成员仍 `idling`，不得清零 |
| D8 | 不落工作组群消息，续跑提示只进成员会话 | 以 `@人类` / 系统身份落群消息 | 换模型是成员私有动作，落群消息会污染未读与消息不可变语义；会话历史已提供足够追溯 |
| D9 | 模型 / 模式读模型复用运行态批量装配（同一 `sessions` 查询），按选择集惰性装配 | 为 Dashboard 单独查每个成员的会话 | 逐成员查询会把 5s 轮询放大为 N 次查询；同批装配保持「固定 2 次查询」的既有性能约束 |
| D10 | 失败按阶段给出专用 code（`SESSION_STOP_TIMEOUT` / `CONTINUE_PROMPT_FAILED` 等），并让 GraphQL `wrap()` 透传 `extensions.code` / `extensions.details` | 仅透传中文 `message`，前端解析文案 | 三阶段进度要求「失败落在哪一步」可读；解析中文文案脆弱且无法取回可用清单。`extensions` 是增量字段，既有 `message` 与调用方零回归 |
| D11 | 运行期 `modeId`：缺省 / null / `''` 一律「保持当前模式」且不下发 `set-mode`；要切模式必须传非空合法 id | 沿用创建期 `'' = harness 默认` 语义 | `controller-api` 的 `acp:set-mode` 分支要求 `modeId` 真值，空串被静默丢弃；ACP 也不支持把活跃会话重置为默认模式。若写库会导致「DB 已改、Agent 未改」的两侧分裂 |
| D12 | 新增轻量 `WorkgroupMemberModelOption` / `WorkgroupMemberModeOption` 而非复用 `AgentModelInfo` | 复用会话契约类型 | `AgentModelInfo` 触发平台模型库三档来源推断（额外查询 + 跨契约耦合），成员选择器只需要 id/name/provider/description |
| D13 | 新增 `availableModes` 读模型字段 | 前端另行探测模式清单 | 与 `availableModels` 同批同源（`sessions.modes`），零额外查询；否则继承态成员（`agentConfig = null`）在前端拿不到 `acpServerType`，无法自行探测模式清单 |
| D14 | 「目标 = 当前生效值且未改模式」直接 `INVALID_PARAMS` | 允许幂等执行 | 避免为了「切到同一个模型」而停止正在执行的成员、白白消耗一个回合；仅切模式仍允许 |
| D15 | 写前统一 `assertSessionWritable`，覆盖 `running` 与 `idling` 两条路径 | 依赖 `cancelGeneration` 内的只读校验 | `cancelGeneration` 有校验但 `setModel/setMode` 没有；`idling` 路径会跳过停止，若不显式校验会把只读留档会话的模型写坏 |
| D16 | 三阶段进度采用「单次原子请求 + 阶段叙事」而非服务端阶段推送 | 新增进度事件 / 轮询接口 | 一次更换通常数秒内完成，引入跨服务阶段推送成本远高于收益；失败阶段由 `extensions.code` 精确映射，成功即三步完成，语义可解释且无伪进度 |

### 6.2 依赖与约束

- **依赖**：
  - `SessionService.onSessionStatus / getSessionStatusRaw / cancelGeneration / setModel / setMode / addMessage`；
  - controller-api `session-command` 的「`session:command` 与 `session:message` 单订阅连接按序消费」与 `setModel/setMode` 的乐观状态广播；
  - `harness-capability.getHarnessOptions`（模型清单兜底探测，锁定本组控制器）；
  - `SessionService.assertSessionWritable`（写前只读校验，`running` / `idling` 统一）；
  - `KeyedMutex`（既有单实例部署约束）与 `workgroupMemberStateMutex`；
  - `workgroup-prompts`（续跑文案单一来源）。
- **约束**：
  - 不放宽 `setModel/setMode` 的 `idling` 守卫；它是外部并发写入的最后防线。
  - 不改变消息不可变、未读判定与「先停后发」调度语义；不新增群消息与通知类别。
  - 不改变成员失效（`ended/removed → FAILED`）与手动「继续」口径；不改变工作流 idle 中断重试。
  - 不引入新的持久化字段、迁移、缓存键或常驻定时任务。
  - 运行期 `modeId` 不承载「重置为 harness 默认」语义（空串只表示保持当前模式）。
  - 契约优先级：`contracts/*.graphql` 为唯一事实来源，手写 schema 逐字同步并由防漂移测试兜底。
  - **已知边界**：`agent-gear` 侧 `acp:set-model` 为 fire-and-forget，controller-api 之后不再保证「模型已应用」先于 prompt；该风险由下游「实现方案」决定是否硬化（见 §5.3）。

## 7. 非功能需求

### 7.1 性能

- **读路径**：详情页 / `members_list` 维持 **2 次批量查询**（`sessions` + `acpmessages`），与成员数无关；侧边栏默认路径 **0 次额外查询**（不请求模型 / 模式字段）。模型与模式清单随同一批 `sessions` 查询返回，不做探测。
- **写路径**：一次更换最多 1 次 `acp:cancel` + 1 次 `acp:set-mode`（仅在请求了有效非空模式时）+ 1 次 `acp:set-model` + 1 次成员 CAS + 1 次 `addMessage` + 1 次停滞复位；无全表扫描、无重试风暴。
- **等待成本**：只有停止等待期间存在 500ms 轮询，上限 15s，且仅作用于单个进行中的操作；不引入常驻扫描。
- **前端**：沿用详情页 5s 轮询与 `notifyOnNetworkStatusChange: false`；弹窗不新增独立轮询——单次原子请求期间仅维护本地三步状态（起始步骤由成员当时运行态决定，失败步骤由 `extensions.code` 映射），数据刷新复用父级 refetch。

### 7.2 安全

- 权限面零扩张：GraphQL 继承工作组可见性 + 全局只读工作区拦截；MCP 继承 `@orchestrator` 作用域。
- 每次写前做「会话 → 成员 → 工作组」三元一致性校验 + `assertSessionWritable` 只读留档拦截，无外部入参可绕过。
- 目标模型 / 模式由服务端权威清单裁决，前端传入仅作候选；清单不可用时硬失败，不静默放行。
- 续跑提示遵守既有会话消息内容规范（单行化、长度上限），日志不落会话正文、工具输出与密钥。
- GraphQL 错误信封只透出 `code` 与白名单化的 `details`（可用清单），不透出内部栈或跨租户信息。
- 失败响应不泄露跨租户/跨组资源存在性（统一 `NOT_FOUND`）。

### 7.3 可观测性

- pino 结构化日志（口径 `contracts/observability.md`），`event` 字段统一：
  - `workgroup-member-model-switch-start`（`workgroupId` / `memberSlug` / `previousModelId` / `modelId` / `modeId` / `fromStatus`）
  - `workgroup-member-model-switch-stopped`（`waitMs`）
  - `workgroup-member-model-switch-applied`（`modelSwitched` / `modeSwitched`）
  - `workgroup-member-model-switch-continued`（`durationMs`）
  - `workgroup-member-model-switch-failed`（`stage`：`validate / write-check / stop / wait-idle / set-mode / set-model / persist / continue / reset`，`code`，`durationMs`）
  - `workgroup-member-model-switch-stop-timeout`（`waitMs`）
- 所有失败分支 `warn`/`error` 且带 `err` 字段；模式回滚失败额外 `warn`，不抛给调用方。
- 不新增指标埋点；排障锚点：成员 `agentConfig` 变量、`Session.currentModelId` 时间线、`session:status` 的 `statusSeq` 序列。

## 8. 验收口径（测试矩阵由下游「实现方案」节点展开）

- [ ] 执行中 / 空闲成员均可一键完成「停止 → 换模型 → 续跑」，且在同一会话内继续任务。
- [ ] 停止 15s 未收敛 → `SESSION_STOP_TIMEOUT`，原模型不变，无续跑提示。
- [ ] 目标模型 / 模式不在权威清单 → `MODEL_NOT_AVAILABLE` / `MODE_NOT_AVAILABLE`，带可读清单；GraphQL 响应可通过 `extensions.code` / `extensions.details` 取到。
- [ ] 运行期传 `modeId = ''` / null / 缺省时不下发 `set-mode`，`effectiveModeId` 保持当前模式，不产生「DB 改了、Agent 没改」的分裂。
- [ ] 目标模型与当前生效模型相同且未改模式 → `INVALID_PARAMS`，不停止、不续跑；仅切模式可正常执行。
- [ ] 会话 `connecting/disconnected/ended`、成员非 `ACTIVE`、`HUMAN`、归档 / 删除、只读留档会话一律拒绝且无副作用（含 `idling` 路径）。
- [ ] 切换成功后 `Session.currentModelId/currentModeId` 与 `WorkgroupMember.agentConfig` 一致；继承成员被物化为三项快照，`acpServerType` 不变。
- [ ] 换模型与群消息投递在成员级串行；并发请求不产生交错或覆盖；不同成员互不阻塞。
- [ ] 模型已切换但续跑失败 → `CONTINUE_PROMPT_FAILED`，文案说明「模型已切换」，且停滞计数**未**被复位。
- [ ] 续跑成功后停滞计数与标记复位；会话历史出现续跑提示；不新增群消息。
- [ ] `WorkgroupMember` 返回 `availableModels` / `availableModes`；`members_list` 返回 `acpServerType` / `effectiveModelId` / `effectiveModeId` / `availableModels`，编排者可完成「查清 → 决定 → 切换」闭环。
- [ ] `@orchestrator` 可通过 `role_switch_model` 完成同一流程；普通成员被拒绝。
- [ ] 侧边栏不请求模型字段时零额外查询；详情页 / `members_list` 仍为 2 次批量查询。
- [ ] 三阶段进度的起始步骤与成员运行态一致，成功三步完成，失败按 `extensions.code` 标出失败步骤并保留前置完成态。
- [ ] 既有能力零回归：建组、角色创建 / 销毁、消息与未读、Worktree、失效继续、运行态与催促、归档 / 删除、工作流 idle 中断重试。
- [ ] 契约、领域模型与代码三处一致（防漂移测试 + 领域模型同步）。

## 9. 相关文档

- [Issue #762 — 工作组优化 3/5：支持工作组成员运行期更换模型](https://github.com/Deliay/z-agent-gear/issues/762)
- [[../../product/draft/20261213-workgroup-member-switch-model.md]] — 产品方案（PRD）
- [[20261128-feat-workgroup.md]] — Workgroup（工作组）一期技术提案
- [[20261129-feat-workgroup-optimization.md]] — Workgroup 优化（#614）技术提案
- [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]] — Workgroup 优化二期（#648）契约方案（成员配置快照）
- [[20261201-feat-workgroup-optimization.md]] — Workgroup 优化三期（#686）技术提案
- [[20261212-feat-workgroup-worktree-modes.md]] — 三态 Worktree 与成员级覆盖（#760）
- [[20261212-feat-workgroup-member-runtime-idle.md]] — 运行态读模型与停滞闭环（#761）
- [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]] — 工作群组领域模型（随本文档同步更新）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话上下文（模型切换与停止语义）
- [[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]] — 工程与 UI 规范
