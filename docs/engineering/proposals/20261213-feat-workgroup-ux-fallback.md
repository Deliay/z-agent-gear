---
description: 工作组前端交互与兜底管理优化（Issue #765）技术方案 —— 目标/组默认配置/项目工作区只读投影、会话视图不重挂载、群消息多选与全部已读、建组失败补偿清理、用户侧成员销毁/重试、长文本上限与拓扑分层布局
type: Permanent
---

# 工作组前端交互与兜底管理优化 - 技术提案

**功能名称**: 工作组前端交互与兜底管理优化
**关联 PRD**: [[../../product/draft/20261213-workgroup-ux-fallback.md]]
**技术提案版本**: v1.1
**创建日期**: 2026-12-13
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261213-workgroup-ux-fallback`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`（随本文档同步更新）；`02-上下文地图.md` 与 `00-领域模型库-索引.md` 无边界/清单变化，不修改

> 本文档为 [Issue #765](https://github.com/Deliay/z-agent-gear/issues/765) 的技术方案，承接 [[../../product/draft/20261213-workgroup-ux-fallback.md]]，是 [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648）、[[20261201-feat-workgroup-optimization.md]]（#686）、[[20261212-feat-workgroup-worktree-modes.md]]（#760）、[[20261212-feat-workgroup-member-runtime-idle.md]]（#761）设计的体验与兜底增量。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。
>
> **v1.1 返工修订**：① 补齐「不重挂载前提下的只读态同步」（`readOnlySyncToken` + SSE 终态边沿重拉），纠正原稿「SSE 已刷新只读态」与代码事实不符的问题，并按 `InputBox` 既有 `localStorage` 草稿口径对齐 PRD；② `Workgroup.agentConfig` 改为可空并补 `normalizeGroupAgentConfig` 双归一，`goal` 明确缺失归一空串；③ `retryWorkgroupMember` 补 `GROUP_SHARED` 前置校验、`failReason` 清空、编排者 `orchestratorMemberId` 回写与 `WorkgroupError` 透传；④ 拓扑改为「双向边主导方向 + rank 压缩 + 最近非空更低层锚定」；⑤ 建组补偿覆盖 `Workgroup.create` 后全段并补 `PER_MEMBER` 独立副本回滚，修正流程图多余连线。

## 1. 概述

### 1.1 背景

工作组契约与前端当前事实（代码为权威）：

- `Workgroup` 契约只暴露 `name/status/controllerId/workspaceId`、Worktree 策略与 `members/messages`，**不暴露 `goal`、组默认 `agentConfig` 与项目工作区摘要**；`WorkgroupMember.agentConfig === null` 仅表达「继承」，前端只能展示「继承组默认配置」文案，无法取到实际生效值（`WorkgroupDashboardTab` 注释亦明确「契约未暴露组默认快照」）。
- `WorkgroupPage` 的 `SessionView` 以 `${sessionId}:${member.state}:${workgroup.status}` 作为 React `key`：成员状态切换 / 归档时强制卸载重建，导致未发送草稿、滚动位置与 SSE 连接全部重置。**但当前「重挂载」同时承担了只读态刷新职责**：`SessionView` 的 `GET_SESSION` 为 `cache-and-network` 且**没有 `pollInterval`**；SSE `status` 事件只更新本地状态与缓存局部字段，收到 `ended/disconnected/error` 或外部（归档、Dashboard「继续」）触发的只读原因变化时**不会**重新拉取 `GET_SESSION`，`refetchSessionRef` 仅在 `SessionView` 自身发起恢复链路时调用。因此只收敛 `key` 会导致 `WORKGROUP_ARCHIVED` / `WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_MEMBER_FAILED` 停在过期 `readOnlyReason`——必须补一层**不重挂载的只读态显式同步**（见 §5.5）。
- 只读态下 `SessionView` 按现有规则收起 `InputBox`（`{!readOnly && <InputBox/>}`），而 `InputBox` 已按 `sessionId` 把草稿持久化到 `localStorage`（`session_input_<sessionId>`），因此「不重挂载」后草稿可在恢复可写时自动还原；PRD 按「只读期间隐藏输入区、草稿保留、恢复后还原」口径描述。
- 群消息面板接收者使用单选 `<select>`（契约 `WorkgroupMessageInput.receivers` 本就是数组，服务端支持多选与 `@all` 广播归一）；成员下拉把 `DESTROYED/FAILED` 与活跃成员混排且无标注；无 `Ctrl/Cmd+Enter`、无「全部标为已读」、无筛选/倒序。消息由服务端 `createdAt asc` 返回，发送框固定在顶部，最新消息在最底部。
- `createGroupCore` 在建组顺序上为「建组行 → 创建 @orchestrator / @人类 → 拉起编排者会话」；拉起失败仅把编排者行 CAS 置 `FAILED` 并抛错，**工作组行与两行成员仍保留**，形成无可用编排者会话、也无用户侧恢复入口的「残废组」。用户侧唯一相关入口是 `resumeSession`（需要有 `sessionId`），对 `CREATING → FAILED`（无 `sessionId`）成员无效；`destroyMember` 只存在于编排者 MCP（`role_destroy`），用户侧无销毁入口。
- `goal` 与 `role_create.initial_prompt` 统一复用 `STATUS_DESCRIPTION_MAX_LENGTH = 2000`；`CreateWorkgroupDialog` 同步 `GOAL_MAX_LENGTH = 2000`。
- 协作拓扑 `buildWorkgroupGraph` 正确推导节点/边，但 `WorkgroupGraphTab` 给所有节点传 `dependsOn: []`，dagre 只能把它们放在同一 rank 水平排开；节点卡片无点击回调。

```mermaid
flowchart LR
    subgraph 现状技术缺口
        G1[契约未暴露 goal / 组 agentConfig / 项目工作区] --> U1[继承成员无法展示生效配置]
        G2[SessionView key 含运行态] --> U2[状态变化卸载重建<br/>草稿/滚动/SSE 重置]
        G3[消息面板单选 + 无已读入口] --> U3[多接收者需重复发送<br/>未读收敛慢]
        G4[建组失败保留组行 + 无用户侧兜底] --> U4[残废组 / 失控成员无法止损]
        G5[2000 字上限 + 全根节点布局] --> U5[长任务写不下<br/>拓扑无层级且不可点]
    end
```

### 1.2 目标

1. 通过**只读投影**补齐 `Workgroup.goal`、组默认 `agentConfig` 与项目工作区摘要；按请求字段惰性装配，不放大列表查询成本。
2. 收敛 `SessionView` 的 `key` 为 `sessionId`；以非 key 的同步信号（成员状态/归档状态 token）与 SSE 终态边沿重拉服务端 `readOnlyReason`，实现「状态变化不重挂载且只读态不过期」。
3. 群消息面板升级为多接收者选择（含失效成员标注/默认收起）、快捷键发送、一键全部已读、未读/成员筛选与倒序；仅新增「全部已读」一个写能力，其余复用既有数组接收者契约。
4. 建组首次拉起编排者失败时执行**补偿清理**（成员/消息/已读/组专属工作副本/组行），保证不残留半成品组；提供用户侧 `destroyWorkgroupMember` 与 `retryWorkgroupMember` 两个受控兜底变更。
5. 将 `goal` / `initial_prompt` 上限统一放宽至 32,000 字符；拓扑按「角色层级 + 消息方向」建立 rank 分层，并以只增 rank 的 layout 依赖边保证无环，节点点击联动左侧会话。

### 1.3 范围

**在范围**：

- 契约：`contracts/workgroup.graphql` 与 agent-api 手写 schema 双写增量（`Workgroup.goal/agentConfig/projectWorkspace`、`WorkgroupAgentConfig`、`WorkgroupProjectWorkspace`、`WorkgroupMessagesReadResult`、`destroyWorkgroupMember` / `retryWorkgroupMember` / `markWorkgroupMessagesRead`、长度口径注释）。
- agent-api：读模型装配（选择集懒加载）、建组失败补偿清理、用户侧成员销毁/重试、全部已读、长度常量拆分与校验。
- agent-web：详情页头部目标与环境折叠摘要、继承成员生效配置、`SessionView` key 收敛、群消息面板（多选/快捷键/全部已读/筛选/倒序）、成员兜底操作入口与二次确认、长文本计数、拓扑分层与点击联动。
- 领域模型：C0 上下文概览与聚合实体（状态机、不变量、读模型、错误口径、长度口径）。

**不在范围**：

- 工作组目标、组默认配置、Worktree 策略的运行期修改（仍创建时冻结）。
- 群消息 SSE 实时推送（仍 5s 轮询 + 变更后按需 refetch）。
- 成员运行期更换模型/模式（#762 独立需求）。
- 消息编辑/删除、消息搜索全文索引、服务端分页（消息规模仍按全量元数据返回）。
- 拓扑图手动拖拽布局持久化、拓扑导出、跨工作组拓扑。
- 建组引入 MongoDB 事务（沿用既有补偿式清理；部署形态不假设副本集）。
- 用户侧「销毁编排者」：编排者缺失时的收敛路径仍为归档/删除工作组。
- 任务拆解、测试矩阵、上线单与文件级改动（下游「实现方案」负责）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph agent-web
        W1[WorkgroupPage<br/>头部目标/环境折叠摘要 + SessionView key=sessionId + 只读同步 token]
        W2[WorkgroupDashboardTab<br/>继承/覆盖生效配置 + 重试/销毁入口]
        W3[WorkgroupMessagesTab<br/>多选接收者 + 快捷键 + 全部已读 + 筛选/倒序]
        W4[WorkgroupGraphTab<br/>分层布局 + 节点点击联动]
        W5[lib/workgroup-graph<br/>rank 分层纯函数]
    end
    subgraph agent-api
        GQL[GraphQL schema/resolver<br/>Workgroup 只读投影 / 3 个新 mutation]
        WS[WorkgroupService<br/>建组补偿清理 · 成员销毁/重试 · 全部已读]
        AS[assembleViews<br/>按选择集惰性 join 项目工作区/控制器]
        PR[workgroup-prompts<br/>重试时复用既有提示词构造器]
        SS[SessionService<br/>create/close/addMessage + readOnlyReason]
        MD[成员状态同步 / 恢复钩子<br/>既有 CAS 与 FAILED→ACTIVE]
    end
    subgraph data
        M[(MongoDB<br/>workgroups / workgroupmembers / workgroupmessages / workgroupmessagereads)]
        C[(controllerworkspaces / controllers 只读 join)]
    end
    W1 --> GQL
    W2 --> GQL
    W3 --> GQL
    W4 --> W5
    GQL --> WS
    GQL --> AS
    WS --> PR
    WS --> SS
    WS --> MD
    WS --> M
    AS --> M
    AS --> C
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 前端 | React 19 + TypeScript strict + Apollo Client v4 + Tailwind v4 + `@xyflow/react` + dagre | 沿用 agent-web；状态视觉走 `lib/status-matrix.ts`，布局复用 `layoutGraphNodes` |
| 后端 | Node.js 24 + Express v5 + GraphQL-Yoga + Mongoose | 沿用 agent-api；写入口复用 workspace 只读拦截、`actorFilter` 与租户/工作区作用域插件 |
| 数据库 | MongoDB（无 schema 变更） | 仅新增读投影与补偿删除；已读记录沿用 `workgroupmessagereads` 唯一索引 |
| 缓存 | 无新增业务缓存 | 读模型不缓存（避免多副本漂移）；前端 Apollo 缓存由既有 refetch 收敛 |
| 实时 | 既有 5s 轮询 + 会话 SSE | 群消息面板不新增通道 |

### 2.3 模块划分

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 契约层 | GraphQL 单一契约与手写 schema 双写 | 仅新增字段/类型/变更，无 Breaking Change |
| 读模型装配 | 组目标/默认配置/项目工作区摘要 | 选择集判定 + 批量 join；缺失行降级 null，不抛错 |
| 建组编排 | 建组 + 首拉编排者 + 失败补偿清理 | 补偿删除顺序；工作副本 best-effort 回滚；沿用 `WORKGROUP_CREATE_FAILED` |
| 成员兜底 | 用户侧销毁 / 无会话失败重试 | 成员 id 解析、CAS 串行化、提示词单一来源重建、`resume` 与 `retry` 互补 |
| 消息已读 | 一键全部已读 | 复用 `markRead` 批量 upsert；按 `@人类` 未读口径；幂等 |
| 前端页面 | 头部摘要、成员兜底入口、群消息交互、拓扑联动 | 不重挂载、受控 busy 锁、键盘可达、语义 token |
| 图模型 | rank 分层 + 无环 layout 依赖 | 纯函数推导，布局仅消费 `dependsOn`，渲染仍用真实消息边 |

## 3. API 契约设计

### 3.1 GraphQL schema 增量（`contracts/workgroup.graphql`）

```graphql
# 组默认 Agent 配置（创建时冻结；只读投影，成员无快照时回退此值）
type WorkgroupAgentConfig {
  acpServerType: String!
  # '' 或 null = 沿用该 harness 默认模式（不覆盖）
  modeId: String
  # '' 或 null = 沿用该 harness 默认模型（不覆盖）
  modelId: String
}

# 项目工作区摘要（非持久化读投影；controllerWorkspaceId 关联行缺失时为 null）
type WorkgroupProjectWorkspace {
  id: ID!
  name: String!
  path: String!
  # 控制器展示名；控制器行缺失/不可见时为 null
  controllerName: String
}

# 一键全部已读结果
type WorkgroupMessagesReadResult {
  # 本次新标记为已读的消息数（幂等；重复调用为 0）
  markedCount: Int!
  # 标记后 @人类 剩余未读（正常为 0；并发新增消息时可能 > 0）
  unreadForHuman: Int!
}

type Workgroup {
  # ...既有字段...
  # 工作组目标（创建时写入，只读）。
  # 历史行缺失/空值由服务端归一为空串 ''（保持非空契约），前端空串展示「未记录」。
  goal: String!
  # 组默认 Agent 配置快照（只读）。历史行缺失或缺 acpServerType 时归一为 null
  # （Mongoose 嵌套子文档空对象物化，按 backend-rules 用字段 resolver 归一，避免非空崩溃）。
  agentConfig: WorkgroupAgentConfig
  # 项目工作区摘要（按请求字段惰性装配；关联行缺失为 null，不泄露存在性）
  projectWorkspace: WorkgroupProjectWorkspace
}

extend type Mutation {
  # 用户侧销毁成员：立即停止工作并关闭会话（记录保留只读回看），不删除工作副本。
  # 幂等：已 DESTROYED 直接返回该行。HUMAN / ORCHESTRATOR → INVALID_PARAMS。
  destroyWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!
  # 用户侧重试拉起：仅 state=FAILED 且 sessionId=null（创建阶段失败，无可恢复会话）。
  # 有 sessionId 的 FAILED 走既有 resumeSession（「继续」）。含历史无会话失败编排者兜底。
  retryWorkgroupMember(id: ID!, memberId: ID!): WorkgroupMember!
  # 一键全部已读：把当前对 @人类 未读的消息批量标为已读（幂等）。
  # ACTIVE / ARCHIVED 均可；不改变其他成员未读；不触发消息调度。
  markWorkgroupMessagesRead(id: ID!): WorkgroupMessagesReadResult!
}
```

契约细则：

- `Workgroup.goal` / `agentConfig` 是持久化字段的只读投影，无入参变化；`CreateWorkgroupInput.goal` 类型不变，仅长度口径注释从「≤2000」更新为「≤32000」。
- **可空性与历史数据归一**（对齐 backend-rules 嵌套子文档口径）：
  - `agentConfig` 为**可空对象**（`WorkgroupAgentConfig`），`acpServerType` 仅在对象非空时非空；服务层新增 `normalizeGroupAgentConfig(doc.agentConfig)`：缺失、空对象或缺 `acpServerType` → `null`，在 `assembleViews` 映射与 `Workgroup.agentConfig` 字段 resolver 双重归一（与 `WorkgroupMember.agentConfig` 同口径，防 Mongoose 空对象物化导致非空崩查询）。
  - `goal` 保持 `String!`：`assembleViews` 对缺失/null 归一为 `''`（不抛错）；前端以 `goal.trim() === ''` 展示「未记录」。不在契约层放宽为可空，避免前端到处判空。
- 三个新变更的返回对象同样复用 `assembleViews` / 成员视图映射：`createWorkgroup` / `archiveWorkgroup` 返回的 `Workgroup!` 中 `projectWorkspace` 与成员运行态字段按 `GraphQLResolveInfo` 选择集判定（未请求不装配）；`destroyWorkgroupMember` / `retryWorkgroupMember` 返回的 `WorkgroupMember!` 运行态字段按同一判定工具在根节点即成员对象时按字段名判定（未请求不装配，避免每次兜底操作多 2 次查询）。
- `projectWorkspace` 为**非持久化**读投影：`controllerWorkspaceId` 对应行存在且属同一控制器时返回 `{id,name,path,controllerName}`；行缺失返回 `null`。`controllerName` 单独可空（控制器行缺失）。该字段**不改变工作组可见性判定**：组本身不可见时仍返回 `NOT_FOUND`/`null`，不做额外存在性探测。
- `destroyWorkgroupMember`：`memberId` 必须解析为**本组**成员，否则 `NOT_FOUND`（含误传工作组 id）；`kind=HUMAN` 或 `kind=ORCHESTRATOR` → `INVALID_PARAMS`（文案引导归档/删除工作组）；组 `ARCHIVED` → `INVALID_STATE`（**在「已销毁幂等」之前判定**，即使成员已 `DESTROYED`，归档后不再开放任何写入口）；非归档组内 `state=DESTROYED` → 幂等返回该行（不报错）；正常路径 CAS `CREATING/ACTIVE/FAILED → DESTROYED`，CAS 失败 → `INVALID_STATE`（状态已变化，请刷新后重试）。关闭会话为 best-effort（失败不阻断状态收敛，沿用既有口径）。**不触碰 worktree**（清理仍归 Worktrees 页签/归档删除）。
- `retryWorkgroupMember`：`memberId` 解析同上（`NOT_FOUND`）；`HUMAN` → `INVALID_PARAMS`；组 `ARCHIVED` → `INVALID_STATE`；`state !== 'FAILED'` → `INVALID_STATE`；`FAILED && sessionId != null` → `INVALID_PARAMS`（文案引导使用「继续」恢复会话）。
  - **前置可用性校验（CAS 之前，与 `createMember` 同口径）**：按组派生策略 × 成员 `worktreeMode` 解析 `worktreeScope`；若为 `GROUP_SHARED` 且组级副本缺失或 `worktreeCleanupState === 'REMOVED'` → 直接 `INVALID_STATE`，**不改变成员状态与 `failReason`**。
  - `FAILED && !sessionId` → CAS `FAILED → CREATING`（`$set: { state: 'CREATING', failReason: null }`；并发第二次调用 CAS 失败 → `INVALID_STATE`），以成员既有 `subject/initialPrompt/agentConfig/worktreeMode` 重建提示词并重新拉起会话；成功 CAS `CREATING → ACTIVE` 并写 `sessionId`，返回成员行。
  - 失败处理：`WorkgroupError` 逐字透传（如 `INVALID_STATE`），非业务异常回写 `FAILED + failReason` 并归一到 `WORKGROUP_MEMBER_START_FAILED`（编排者重试同一错误码，文案说明编排者会话拉起失败）。
  - **编排者关联回写**：重试目标为 `ORCHESTRATOR` 且成功后，若 `Workgroup.orchestratorMemberId` 为空/缺失则回写该成员 `_id`（历史残废组在恢复可用后补齐组级编排者引用）。
- `markWorkgroupMessagesRead`：组可见且未软删即可（`ARCHIVED` 允许，属查看行为，**不**调用 `assertWorkspaceWritable`，与既有「展开正文即已读」一致）；标记集合 = `senderSlug != 'human'` 且（`receiverSlugs` 为空 或含 `'human'`）且尚无 `(messageId, 'human')` 记录的消息；`markedCount` = 本次新写入条数，`unreadForHuman` = 标记后仍满足未读口径的条数（并发新增时可能 > 0）。重复调用返回 `markedCount=0`，不报错。
- 三个新变更均为**新增**，既有字段/入参/非空性与返回类型不变，无 Breaking Change；`Workgroup` 新增的 `goal` 为非空但底层字段本就 `required`，历史行均具备。
- 长度口径：`CreateWorkgroupInput.goal` 与 `role_create.initial_prompt` 服务端上限统一 32,000 字符（`requireText` 校验）；`status_update.description`、消息 `subject/description` 上限不变。MCP 工具 JSON Schema 不写 `maxLength`（单一来源仍在服务层），工具描述补充「上限 32000 字符」。

### 3.2 平台 MCP 工具契约

| 工具 | 变更 | 语义 |
|---|---|---|
| `agent-workgroup-tools.workgroup_create` | `goal` 长度上限 2,000 → 32,000；无新增参数 | 超限 → `INVALID_PARAMS`（文案含上限与允许值）；失败（含编排者拉起失败）→ 不留下工作组行，错误码 `WORKGROUP_CREATE_FAILED` 或原业务码 |
| `agent-workgroup-orchestrator-tools.role_create` | `initial_prompt` 长度上限 2,000 → 32,000；无新增参数 | 同 slug `FAILED` 重试语义不变（agent 侧兜底仍走 `role_create`） |

用户侧兜底（销毁/重试/全部已读）**不新增 MCP 工具**：成员生命周期仍以编排者为 agent 侧入口，用户侧入口仅经 GraphQL，避免出现第二套角色级写权限面。

### 3.3 事件与错误码

不新增事件通道与码值（仅复用既有 `WorkgroupError`）：

| code | 本增量触发场景 |
|---|---|
| `INVALID_PARAMS` | `goal` / `initial_prompt` 超过 32,000 字符；`destroyWorkgroupMember` 目标为 HUMAN/ORCHESTRATOR；`retryWorkgroupMember` 目标为 HUMAN 或 `FAILED` 但仍有 `sessionId`；`receivers` 含非本组成员 |
| `INVALID_STATE` | 组已归档/软删下的销毁/重试（归档判定优先于「已销毁幂等」）；`retry` 目标非 `FAILED`；销毁或重试 CAS 失败（并发状态变化）；`retry` 解析为 `GROUP_SHARED` 且组级副本不可用（CAS 前校验，不改成员状态与 `failReason`） |
| `NOT_FOUND` | 组不可见/不存在/已删除；`memberId` 无法解析为本组成员（含误传组 id） |
| `WORKGROUP_CREATE_FAILED` | 建组（含组共享工作副本供给）失败；补齐语义：**失败后不残留工作组行**（原「保留 FAILED 编排者行」口径废止） |
| `WORKGROUP_MEMBER_START_FAILED` | 用户侧 `retryWorkgroupMember` 拉起失败（成员/编排者均同码，文案区分） |
| `SLUG_CONFLICT` / `FORBIDDEN` / `WORKSPACE_READ_ONLY_MESSAGE` | 既有口径不变；销毁/重试写入口同样受全局工作区只读拦截 |

`markWorkgroupMessagesRead` 无业务错误码分支：组不可见/不存在 → `NOT_FOUND`；并发重复标记由唯一索引幂等吸收。

### 3.4 鉴权与多租户边界

| 边界 | 规则 |
|---|---|
| 组可见性（全部新增读/写） | `actorFilter(userId)` + `deletedAt: null` + 租户/工作区作用域插件；不可见统一 `NOT_FOUND`/`null`，不泄露存在性 |
| 销毁 / 重试 | 先 `assertWritable()`（`assertWorkspaceWritable`，全局工作区只读拒绝），再 `loadGroup`；写操作不接受跨组 `memberId` |
| 全部已读 | 仅组可见性校验，不做写权限拦截（与 `workgroupMessageBody` 记已读一致）；写入的 `userId/tenantId/workgroupId/messageId/memberSlug` 由服务层显式派生，`memberSlug` 恒 `human` |
| 项目工作区摘要 | join 仅以组自身 `controllerWorkspaceId/controllerId` 为键，不按用户输入探测其他工作区；行缺失只降级 null |
| 会话关闭 | 销毁成员只关闭该成员 `sessionId`（沿用 `closeMemberSession`，`suppressFallback: true`），不触碰其他会话/工作组 |
| 编排者保护 | 用户侧不可销毁编排者；组必须有编排者会话，缺失收敛路径为归档/删除 |

## 4. 数据模型

### 4.1 数据库设计

无集合、字段、索引变更；本增量的数据事实如下：

| 对象 | 变更性质 | 说明 |
|---|---|---|
| `workgroups.goal` | 既有字段首次透出 | 长度上限提升至 32,000；仍创建时写入、不可变；历史缺失/null 归一 `''` |
| `workgroups.agentConfig` | 既有子文档首次透出 | 组默认快照；`acpServerType` 必填、`modeId/modelId` 可空/空串（沿用 harness 默认）；**投影类型可空**，缺失/空对象归一 `null`；`initNewWorktree` 兼容镜像不暴露 |
| `controllerworkspaces` / `controllers` | 只读 join（无写入） | 仅取 `name/path` 与控制器 `name`；按一次批量查询装配 |
| `workgroupmembers` | 无字段变更 | 新增两类**用户侧状态转移**：`ACTIVE/FAILED → DESTROYED`（用户销毁）、`FAILED → CREATING → ACTIVE`（无会话重试） |
| `workgroupmessagereads` | 无字段变更 | 新变更按 `(messageId, 'human')` 批量 upsert；唯一索引吸收并发重复 |
| 建组失败补偿 | 新增删除路径 | 按 `workgroupId` 级联 `deleteMany`：`workgroupmessagereads` → `workgroupmessages` → `workgroupmembers` → `workgroups`；组级共享 worktree best-effort 回滚（沿用既有回滚助手） |

派生/只读口径（GraphQL 投影，不落库）：

```text
Workgroup.goal                = group.goal?.trim() ?? ''            # 非空契约，缺失归一为空串
Workgroup.agentConfig         = group.agentConfig?.acpServerType
                                ? { acpServerType, modeId, modelId } : null
Workgroup.projectWorkspace    = controllerWorkspace(_id=workgroup.controllerWorkspaceId) 存在
                                ? { id, name, path, controllerName: controller?.name ?? null }
                                : null
WorkgroupMember 生效配置（前端） = member.agentConfig ?? workgroup.agentConfig
WorkgroupMember 可重试（前端）   = state === 'FAILED' && sessionId == null && group.status === 'ACTIVE'
```

长度常量拆分（服务端单一来源）：

| 常量 | 值 | 作用域 |
|---|---|---|
| `WORKGROUP_GOAL_MAX_LENGTH` | 32,000 | `workgroup_create` / `createWorkgroup` 的 `goal` |
| `MEMBER_INITIAL_PROMPT_MAX_LENGTH` | 32,000 | `role_create` 的 `initial_prompt` |
| `STATUS_DESCRIPTION_MAX_LENGTH` | 2,000（不变） | `status_update.description` 等短文本 |

### 4.2 缓存设计

| Key | 类型 / TTL | 用途 |
|---|---|---|
| 无新增业务缓存 | — | 组目标/默认配置/工作区摘要直接读 MongoDB；已读状态以 `workgroupmessagereads` 为准 |
| 前端 Apollo 缓存 | 进程内 | 详情查询 `GET_WORKGROUP` 新增字段随 fragment 缓存；三个新 mutation 成功后按需 `refetch` 详情与列表（未读徽标） |
| dagre 布局结果 | 前端 `useMemo` | 仅在成员/消息/rank 变化时重算；不持久化 |

约束：不缓存 `projectWorkspace` 快照（工作区改名/换路径后必须即时反映）；不以缓存替代服务端 `readOnlyReason`。

## 5. 技术方案

### 5.1 读模型投影与按请求字段懒加载

```mermaid
sequenceDiagram
    participant UI as WorkgroupPage(详情)
    participant R as workgroup Resolver
    participant S as WorkgroupService
    participant DB as MongoDB

    UI->>R: workgroup(id) { goal agentConfig projectWorkspace {...} members{...} }
    R->>R: wantsWorkgroupEnvironment(info) 判定是否选了 projectWorkspace
    R->>S: get(userId, id, { withRuntime, withEnvironment })
    S->>DB: workgroups.findOne(actorFilter)
    S->>DB: members / messages / reads（既有批量装配）
    alt 请求了 projectWorkspace
        S->>DB: controllerworkspaces.find(_id in [...]) + controllers.find(_id in [...])
        S->>S: 组装 projectWorkspace（缺失 → null）
    end
    S-->>R: WorkgroupView（含只读投影）
    R-->>UI: 响应
```

设计要点：

- 目标与组默认配置随 `workgroups` 文档一次读取返回，零额外查询；`goal` 缺失归一 `''`、`agentConfig` 缺失/空对象归一 `null`（装配 + 字段 resolver 双归一，防 Mongoose 空对象物化崩非空字段）。
- `projectWorkspace` 采用**选择集判定**（与既有 `wantsMemberRuntime` 同形态）：未请求时零额外查询（侧边栏列表保持现状成本）；请求时固定 +2 次批量查询（`controllerworkspaces` + `controllers`），按 `_id in` 批量、无 N+1。
- join 缺失只降级 `null`，不抛错、不影响组其余字段；不因摘要查询改变组可见性语义。
- 前端只在详情 fragment 追加 `goal/agentConfig/projectWorkspace`；侧边栏基础 fragment 不变，避免 15s 轮询放大。

### 5.2 建组失败的补偿清理

```mermaid
flowchart TD
    A[建组请求] --> B{GROUP_SHARED?}
    B -->|是| C[供给组级 worktree]
    B -->|否| D[无组级副本]
    C --> E[创建 Workgroup 行]
    D --> E
    E --> F[创建 @orchestrator + @人类 行]
    F --> G[startMemberSession 拉起编排者]
    G -->|失败| I[读取本次编排者会话快照<br/>startMemberSession 已关闭半成品会话]
    I --> J[补偿清理：reads → messages → members → workgroups]
    J --> K{存在组级 worktree?}
    K -->|是| L[best-effort 回滚组级副本]
    K -->|否| M[跳过]
    L --> N{本次编排者独立 worktree?}
    M --> N
    N -->|是| O[best-effort 移除独立副本<br/>失败仅告警]
    N -->|否| P[跳过]
    O --> Q[抛出原错误码/文案，不留工作组行]
    P --> Q
    G -->|成功| H[回写 orchestratorMemberId]
    H -->|成功| H1[返回成功]
    H -->|失败| H2[仅告警，不回滚<br/>组与会话已可用，后续按成员行补齐]
```

- **保护范围**：`Workgroup.create` 之后的**全部步骤**（@orchestrator / @人类 成员行创建、`startMemberSession`、会话激活）任一步失败都进入补偿清理；组级副本供给失败发生在写库之前，直接返回错误、不产生任何行。
- **补偿顺序**：先删从属数据再删组行（避免组行先消失导致级联目标不可定位），全部按 `workgroupId` 精确过滤；删除幂等。
- **所有权边界**：仅清理「本次请求刚创建、且编排者从未成功激活」的工作组；会话激活成功后的 `orchestratorMemberId` 回写失败**不触发回滚**（否则会删掉已可用组），仅 `warn` 并由后续读取（按 `kind=ORCHESTRATOR` 成员行）或启动自检补齐。
- **组级副本回滚**：仅当本次为 `GROUP_SHARED` 且已成功供给时执行；复用既有 `rollbackProvisionedWorktree`；回滚失败仅 `warn`（含 `workgroupId/worktreePath`），不改变向用户返回的失败结果，也不重建 DB 行。
- **独立副本回滚（PER_MEMBER 边界）**：`startMemberSession` 的失败分支只关闭会话、**不删除 worktree**；创建失败补偿时按 `workgroupInstanceId + workgroupMemberId(orchestrator)` 查本次会话，若其 `worktreeBranch` 非空（孤立独立副本）则 best-effort 执行 `git:worktree:remove` → `fs:remove-dir`；失败仅 `warn` 并记录 `sessionId/worktreePath`。会话记录保留 `ended` 供审计（不物理删除），不进入工作组视图。
- **错误口径**：`WorkgroupError` 逐字透传（如 `INVALID_STATE` / `WORKGROUP_CREATE_FAILED`），非业务错误归一 `WORKGROUP_CREATE_FAILED`；前端据失败提示重试建组，不再有 `FAILED` 编排者行残留。
- 该路径不引入事务、不新增集合；并发重复提交由用户侧提交按钮与 slug/建组各自独立（每次建组独立文档）自然隔离。

### 5.3 用户侧成员兜底：销毁与重试

```mermaid
flowchart TD
    A[成员兜底操作] --> B{operation}
    B -->|destroy| C[解析 memberId 为本组成员]
    C --> D{HUMAN / ORCHESTRATOR?}
    D -->|是| E[INVALID_PARAMS]
    D -->|否| F{组 ARCHIVED?}
    F -->|是| G[INVALID_STATE]
    F -->|否| H{state=DESTROYED?}
    H -->|是| I[幂等返回该行]
    H -->|否| J[CAS CREATING/ACTIVE/FAILED → DESTROYED]
    J --> K[best-effort 关闭成员会话<br/>保留只读回看，不删工作副本]
    B -->|retry| L[解析 memberId 为本组成员]
    L --> M{state=FAILED?}
    M -->|否| N[INVALID_STATE]
    M -->|是| O{sessionId 为空?}
    O -->|否| P[INVALID_PARAMS<br/>引导使用「继续」]
    O -->|是| Q[解析 worktreeScope<br/>按组策略 × 成员 worktreeMode]
    Q --> Q1{scope=GROUP_SHARED 且副本不可用?}
    Q1 -->|是| G
    Q1 -->|否| R[CAS FAILED → CREATING<br/>$set failReason=null]
    R -->|成功| S[startMemberSession]
    R -->|CAS 失败| N
    S -->|成功| T[CREATING → ACTIVE，返回成员行<br/>编排者则补齐 orchestratorMemberId]
    S -->|失败| U[WorkgroupError 透传<br/>否则回写 FAILED + failReason<br/>WORKGROUP_MEMBER_START_FAILED]
```

设计要点：

- **入口与权限**：仅 GraphQL 用户入口；`assertWritable` 后加载组；`memberId` 与 `workgroupId` 双键定位，杜绝跨组操作。
- **销毁语义**：与编排者 `role_destroy` 完全同源（复用 slug 解析后的既有销毁逻辑），只关会话、不删 worktree；编排者/人类保护；归档判定前置于「已销毁幂等」（归档后不开放任何写入口）。
- **重试与「继续」互补**：`retry` 只处理「创建阶段失败、无可恢复会话」；有 `sessionId` 的 `FAILED` 必须走 `resumeSession`（服务端已有 `WORKGROUP_MEMBER_FAILED` 放行 resume 的唯一例外），避免把旧会话「重开」成双会话。
- **前置可用性**：`GROUP_SHARED` 副本不可用（缺失/`REMOVED`）在 CAS 之前返回 `INVALID_STATE`，零副作用（与 `createMember` 同口径），避免把成员推进到 `CREATING` 后才发现无法拉起。
- **提示词单一来源**：编排者复用 `buildOrchestratorPrompt({ workgroupName, goal, worktreeScope })`；成员复用 `buildMemberPrompt({ workgroupName, slug, subject, initialPrompt, worktreeScope, memberWorktreeMode })`；`goal` 取组装后的非空投影（历史空目标不阻断重试）。
- **CAS 串行化与状态收敛**：`retry` 先 `FAILED → CREATING` 并同时清空 `failReason`，第二个并发请求拿不到 CAS → `INVALID_STATE`；`startMemberSession` 自身完成 `CREATING → ACTIVE` 与 `sessionId` 回写；失败回写 `FAILED + failReason`，不会停在 `CREATING`；`WorkgroupError`（含 `INVALID_STATE`）逐字透传。
- **编排者兜底**：允许 `FAILED && !sessionId` 的编排者重试（历史残废组恢复路径）；成功后若 `Workgroup.orchestratorMemberId` 为空则回写该成员 `_id`（否则编排者 MCP 装配与组级引用仍缺失），成功后可继续 `role_create`。该能力不改变「组必须有编排者」的不变量，也不改变归档语义。
- **前端交互**：沿用既有 `busyRef` 互斥锁（与「继续」「催促」共享），新增销毁二次确认弹窗；操作成功后父级 `refetch`，失败文案就地展示。

### 5.4 一键全部已读

- 服务层新增 `markAllMessagesReadForHuman(userId, workgroupId)`：`loadGroup`（不过滤归档）→ 一次查询候选消息（`senderSlug != human` 且广播/定向 human）→ 一次查询既有 `(messageId,'human')` 已读 → 差集批量 `markRead`（`bulkWrite` upsert，唯一索引幂等）→ 一次重算剩余未读数量。
- **计数口径**：`markRead` 增加可选返回值 `{ upsertedCount, matchedCount }`（既有调用方忽略返回值，零行为变更）；`markedCount` 取 `upsertedCount`——多端并发/重复标记时被唯一索引命中的项不计入，保证不重复统计；`unreadForHuman` 为标记后重新按未读口径统计的条数（并发新增消息时可能 > 0）。
- 复用既有 `buildHumanUnreadFlags` 口径，不新增第二套未读来源；不改变其他成员未读、不写消息调度、不触发 `dispatchMessage`。
- 归档组允许调用（只读回看场景）；全局工作区只读**不拦截**（与展开正文记已读一致）。
- 前端按钮在 `unreadForHuman === 0` 或请求在飞时禁用；成功后同时 refetch 详情与列表（侧边栏徽标收敛）；重复点击安全。

### 5.5 会话连续性（不重挂载）

- `WorkgroupPage` 中 `SessionView` 的 `key` 收敛为 `selectedMember.sessionId`；`member.state` / `workgroup.status` 不再参与 key。
- **只读态显式同步（不重挂载前提）**：`SessionView` 新增可选 `readOnlySyncToken`（由页面以 `selectedMember.state` + `selectedMember.sessionStatus` + `workgroup.status` 组合的稳定字符串传入）。`SessionView` 内用 `useEffect` 监听 token，跳过首次挂载，token 变化时调用既有 `refetchSessionRef.current()`（`cache-and-network`，refetch 恒为 network-only）刷新服务端 `readOnlyReason`；**不重建 EventSource**（SSE effect 依赖仍只有会话 id 与鉴权 token，不引入新的重连触发源），不触发整块 loading（`sessionLoading && !sessionData` 才展示骨架，refetch 期间保留已渲染数据）。
- **SSE 终态边沿兜底**：`SessionView` 在既有 SSE `status` 处理中补充「进入 `ended/disconnected/error`」与「从终态回到 `connecting/running/idling`」两个边沿的 `GET_SESSION` 重拉（对同一 token 去重，避免与上一条重复请求）。覆盖外部归档、成员销毁/失效，以及 Dashboard 侧「继续」恢复成功后的只读解除；不新增轮询、不改变 SSE 订阅生命周期。
- 只读期间按现有规则收起 `InputBox`；草稿由 `InputBox` 既有 `sessionId` 级 `localStorage` 持久化保留，恢复可写后挂载即还原，会话消息滚动容器始终挂载、滚动位置不重置。PRD 的「输入与发送入口禁用」按「只读期间隐藏输入区、草稿保留、恢复后还原」口径实现，不改为常驻禁用输入框。
- 选中成员无 `sessionId`（`CREATING` 失败、`DESTROYED`、`HUMAN`）时仍渲染既有空态，不挂载 `SessionView`；成员被销毁但 `sessionId` 保留时继续只读回看。

### 5.6 协作拓扑分层布局与点击联动

```mermaid
flowchart LR
    A[buildWorkgroupGraph<br/>节点/边] --> B[rank 分层<br/>人类=0 · 编排者=1 · 成员=2]
    B --> C[双向边主导方向 + 单趟松弛<br/>仅抬高非人类/非编排者目标层]
    C --> C1[rank 压缩为连续层<br/>消除空层]
    C1 --> D[生成 layout dependsOn<br/>仅 rank 递增边 + 最近非空低层锚点]
    D --> E[layoutGraphNodes(dagre)]
    E --> F[ReactFlow 渲染<br/>真实消息边 + 节点选中态]
    F --> G{节点点击}
    G -->|成员| H[页面切换左侧会话]
    G -->|人类| I[切换群消息页签]
```

设计要点：

- **rank 模型（纯函数，可单测）**：初始 `@人类=0`、`@orchestrator=1`、其余成员=2（`HUMAN`/`ORCHESTRATOR` 固定不参与抬高）。
- **双向边定向（先定主导流向）**：对每一对无序节点 `(a,b)` 聚合 `a→b` 与 `b→a` 的消息条数 `count`；仅保留**主导方向**（条数多者；平手取首次出现方向）参与分层，回向边只渲染不计入 rank/布局依赖。这样 `dev-a ↔ dev-b` 这类双向消息不会因后出现回向边把先出现方向的层级反转。
- **单趟松弛**：按主导边首次出现顺序单趟执行——仅当 `u` 已有 rank、`v` 不是人类/编排者且 `rank[u]+1 > rank[v]` 时抬高 `v`（只增、单趟，天然有界无环）。松弛后做 **rank 压缩**：取实际出现的 rank 去重升序映射为连续 `0..n`，保证不存在空层。
- **layout 依赖边**：`dependsOn` 只取「`rank[source] < rank[target]`」的主导消息边（渲染仍用完整 `graph.edges`）；无递增入边的节点锚定到「**最近非空更低层**（`max { r < rank[v] }`）的首个节点」而非固定 `rank-1`，即使压缩前置存在空层也不会断锚。dagre 因此不会把孤立成员当顶层根节点横排；无消息关系的成员统一落在成员层（编排者之下），与 PRD「不再与人类/编排者同层挤在一行」的表述一致。
- **回向边与自环**：回向边保留渲染与聚合计数（`×N`），自环本就跳过；布局图只含递增边，避免 dagre 因环失败或抖动。
- **交互**：`WorkgroupGraphTab` 新增 `selectedSlug` 与 `onSelectMember`；`ReactFlow` 的 `onNodeClick` 按节点 slug 找到成员并回调；人类节点回调页面既有 `handleSelectHuman`（切群消息）。节点卡片加 `cursor-pointer`、`aria-label`、选中描边；保留 `nodesDraggable=false`（不提供手动布局持久化）。移动端仍隐藏拓扑页签（既有策略）。
- **性能**：rank 与 `dependsOn` 在 `useMemo` 内与 `buildWorkgroupGraph` 同批计算；布局仅依赖图结构，轮询刷新且成员/消息未变时结果复用。回退：dagre 异常时沿用既有 `fallbackLayout`。

### 5.7 群消息面板交互设计

| 能力 | 设计 |
|---|---|
| 接收者多选 | 以 `receivers: string[]` 为唯一状态；弹出复选面板：活跃区（ACTIVE 可投递；CREATING 标注「创建中」且不可选）→ 失效区（DESTROYED/FAILED，默认折叠并标注，不可选）；`@all` 与具体成员互斥；去重；**默认接收者** = `@orchestrator` 为 ACTIVE 时 `['orchestrator']`，否则回退到首个 ACTIVE 成员；无任何 ACTIVE 成员时保持空选择、禁止发送并提示「暂无可用接收者」；全部取消且存在可选成员时回退默认接收者（避免空数组被解释为广播的歧义）；排除 `HUMAN` 自身与失效成员 |
| 失效成员标注 | 行内「已销毁 / 拉起失败」标签 + 折叠计数；展开仅用于查看，复选框 `disabled`（服务端调度本就会跳过非 ACTIVE/无会话成员，前端不制造可发送的错觉） |
| 快捷发送 | textarea `onKeyDown`：`(ctrlKey || metaKey) && Enter` 触发提交；`sending`、空正文、`archived` 时短路；提示文案「发送 Ctrl/Cmd + Enter」；不劫持普通 Enter 换行 |
| 全部已读 | 顶部操作区按钮，`unreadForHuman===0 || marking` 禁用；调用新 mutation 后 refetch 详情与列表；失败就地提示可重试 |
| 筛选 | `仅看未读`（`unreadForHuman`）、`按成员`（匹配 `sender`、`receivers` 含该 slug，广播 `receivers=[]` 视为命中任意成员筛选）、`最新在前/最早在前`（本地排序，默认最新在前，服务端顺序不变） |
| 状态保持 | 筛选/排序为本地派生（`useMemo`）；展开正文的本地缓存按消息 id 保存，切换排序/筛选不清空；发送框在筛选变化时不卸载（草稿不丢） |
| 归档 | 发送区与全部已读以外的写入口禁用提示不变；查看、展开正文（记已读）、筛选、排序仍可用 |

### 5.8 详情页目标与环境摘要

- 头部新增可折叠区块（默认折叠，显示目标首行与关键胶囊）：展开内容 = 完整目标（`whitespace-pre-wrap break-words`，容器 `min-w-0`）、组默认 Harness + 模式/模型（空值显示「默认模式/默认模型」）、项目工作区名称与路径（等宽字体、`break-all`）、控制器名称、现有工作目录策略徽标。
- 数据缺失降级：`projectWorkspace=null` → 「项目工作区不可用或已删除」；`controllerName=null` → 仅显示工作区；`agentConfig=null`（历史行缺失/空对象）→ 「组默认配置未记录」；`goal === ''` → 「未记录」。
- 无障碍与规范：折叠控件使用原生可聚焦按钮 + `aria-expanded`，字号 ≥12px，长文本不横向溢出，环境信息数值沿用 `tabular-nums`。
- 不新增轮询：复用 `GET_WORKGROUP` 的 5s 查询；折叠状态为本地 UI 状态，不落库。

### 5.9 继承成员生效配置展示

- `WorkgroupDashboardTab` 新增 `groupAgentConfig` 入参（来自详情查询）；胶囊逻辑改为 `effective = member.agentConfig ?? groupAgentConfig`：
  - `member.agentConfig == null` → 徽标「继承」+ `harnessLabel(effective.acpServerType) · 模式 · 模型`，`title` 补充「继承自组默认配置」；
  - 有快照 → 徽标「覆盖」+ 自身快照（既有逻辑不变）；
  - 两者都缺失（`groupAgentConfig === null`）→ 「继承 · 组默认配置未记录」。
- 模式/模型空串与 null 统一按「默认模式/默认模型」展示；不使用固定色值，沿用语义 token 与既有胶囊尺寸。

### 5.10 长文本上限落地

- 服务端拆分为两个常量（`WORKGROUP_GOAL_MAX_LENGTH` / `MEMBER_INITIAL_PROMPT_MAX_LENGTH`，均 32,000），`create` / `createByUser` / `createMember` 分别引用；`STATUS_DESCRIPTION_MAX_LENGTH` 保持 2,000 不改语义。
- MCP `workgroup_create` / `role_create` 复用服务层校验（工具描述补充上限），错误文案回带上限与当前长度。
- 前端 `GOAL_MAX_LENGTH = 32000`，textarea 保留 `maxLength` 并新增字数计数（`text-xs tabular-nums`，接近上限时用 `warning` 语义色提示）；提交前仍以服务端为准，超限错误就地展示。
- 长目标进入编排者 `initialPrompt` 与提示词模板时不做截断；`SessionService.addMessage` 的正文上限（`MESSAGE_BODY_MAX_LENGTH`）远高于 32,000，无额外约束。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 目标/组默认配置透出方式 | 前端多查一次组配置接口 | `Workgroup` 只读投影 | **B** | 契约一次请求完整表达；组配置本就在文档内，零额外查询 |
| 项目工作区摘要 | 持久化快照到工作组行 | 读时批量 join + 选择集懒加载 | **B** | 避免工作区改名/换路径后快照腐化；详情页才付出 join 成本 |
| 建组失败处理 | 保留组行 + FAILED 编排者（现状） | 补偿清理，不留组行 | **B** | 残废组无用户恢复入口；清理比「假失败组」语义更准确 |
| 失败清理实现 | 引入 MongoDB 事务 | 补偿删除 + 工作副本 best-effort 回滚 | **B** | 不假设副本集；与既有「先建后补」链路一致；失败仅告警 |
| 无会话失败成员恢复 | 扩展 `resumeSession` 兼容空会话 | 新增用户侧 `retryWorkgroupMember` | **B** | `resume` 语义是「恢复既有会话」，对空会话会诱导伪造会话；重试语义独立、CAS 清晰 |
| 失控成员止损 | 只保留编排者 `role_destroy` | 新增用户侧 `destroyWorkgroupMember` | **B** | 编排者可能本身失控/不可达；用户需要直接控制力；与 `role_destroy` 同源实现 |
| 是否支持销毁编排者 | 允许 | 禁止，收敛路径为归档/删除 | **B** | 组必须有编排者会话；允许销毁会产生无编排者且不可恢复的组 |
| 全部已读实现 | 自动在打开面板时已读 | 显式 mutation | **B** | 自动已读会吞掉未读信号；显式操作幂等、可观测 |
| 已读是否受只读工作区拦截 | 拦截 | 不拦截（查看行为） | **B** | 与既有「展开正文即已读」保持一致；不改变只读业务写入边界 |
| 群消息多选 | 契约改为新类型 | 沿用 `receivers: [String!]` | **B** | 服务端本已支持数组；仅前端交互升级，零契约破坏 |
| 消息排序 | 服务端改为倒序 | 前端本地排序 | **B** | 服务端顺序被 Graph 推导等复用；前端展示诉求不应改变读契约 |
| `SessionView` 状态同步 | 父级通过 key 传递状态（现状，触发重挂载） | key 仅 sessionId + 非 key 的 `readOnlySyncToken` 就地 refetch + SSE 终态边沿重拉 | **B** | 避免卸载重建；读取侧仍以服务端 `readOnlyReason` 为唯一判定，重挂载不再承担刷新职责 |
| 拓扑分层依据 | 直接用消息边做 layout 依赖 | rank 分层 + 只取递增边 | **B** | 双向消息会形成环，dagre 布局抖动/退化；只增 rank 天然无环 |
| 长文本上限 | 16,000 | 32,000 | **B** | PRD 允许区间上限；消息正文上限 200k，链路无额外瓶颈；前端配计数 |
| 重试错误码 | 新增专用码 | 复用 `WORKGROUP_MEMBER_START_FAILED` | **B** | 不扩张错误码面；文案区分成员/编排者 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | `SessionService.create/close/addMessage` 与 `readOnlyReason` | 重试复用同一创建链路；销毁只关会话；只读判定服务端唯一 |
| 依赖 | `workgroup-prompts` 构造器 | 重试提示词单一来源，禁止调用点复制文案 |
| 依赖 | `sessionService.onSessionStatus` 恢复钩子与成员状态同步 | `retry` 成功后由 `CREATING→ACTIVE` 直接收敛，无需依赖恢复钩子；`resume` 语义不变 |
| 依赖 | `workgroupmessagereads` 唯一索引与 `markRead` | 全部已读复用既有 upsert 与幂等语义 |
| 依赖 | `layoutGraphNodes`（dagre） | 拓扑继续复用工作流布局实现，不引入第二套布局库 |
| 依赖 | 既有 Worktree 清理/回滚助手 | 建组失败回滚组级副本复用，不新增控制器协议 |
| 约束 | 契约与手写 schema 双写 | 逐字段同步，`schemas/workgroup.test.ts` 比对 |
| 约束 | 目标/配置/策略创建后冻结 | 运行期修改需另立需求（含成员目录迁移） |
| 约束 | 重试仅限 `FAILED && !sessionId` | 有会话失败必须走 `resume`，避免双会话/旧会话借尸还魂 |
| 约束 | 归档组不开放销毁/重试 | 归档判定先于「已销毁幂等」，即使成员已 DESTROYED 也返回 `INVALID_STATE` |
| 约束 | 建组补偿只覆盖「编排者激活前」 | 激活后 `orchestratorMemberId` 回写失败不回滚（组已可用），仅告警并后续补齐 |
| 约束 | 只读态刷新不得依赖重挂载 | `readOnlySyncToken` 与 SSE 终态边沿就地 refetch，`readOnlyReason` 仍为服务端唯一判定 |
| 约束 | 不新增 MCP 工具 | 用户侧兜底不入 agent 能力面，权限面不扩散 |
| 约束 | 不新增/不改动草稿持久化能力 | 草稿沿用 `InputBox` 既有 `sessionId` 级 `localStorage`；本期只保证状态变化不重挂载，不改变其存储语义 |
| 约束 | 领域模型与方案同分支同 PR | 遵守 `common-rules.md` Domain Model Sync |

## 7. 非功能需求

### 7.1 性能

- 详情页新增 `projectWorkspace` 为**选择集驱动**的固定 +2 次批量查询；未请求时不产生额外查询。侧边栏列表（15s 轮询）不请求该字段，成本与现状一致。
- 补偿清理只在建组失败路径执行（低频），一次级联删除 + 一次 best-effort 工作副本回滚，不进入成功路径。
- 全部已读为 3 次批量查询/写入（候选、已读、批量 upsert + 计数），消息规模数百级下为单次往返，无逐条请求。
- 拓扑 rank 与布局在同一 `useMemo` 内完成，布局仅依赖成员/边结构；轮询数据未变化时复用结果；节点数 ≤20、边数百级仍保持交互流畅。
- 会话 `key` 收敛后，状态变化不再触发会话重连与整块加载，减少无效请求与渲染抖动。

### 7.2 安全

- 全部新增写入口（销毁/重试）统一 `assertWorkspaceWritable`，全局工作区只读拒绝；`markWorkgroupMessagesRead` 属查看语义，不做写权限拦截但仅能标记当前用户 `@人类` 的已读。
- 组与成员定位一律 `actorFilter + workgroupId + _id` 双键，跨组/跨租户一律 `NOT_FOUND`，不泄露存在性。
- 销毁保留只读回看、不删除 worktree，避免误删磁盘数据；不提供「保留未提交改动」以外的破坏性选项。
- `projectWorkspace` join 仅基于组自身键，不接受客户端传入的工作区 id；行缺失降级 null。
- 目标/配置/工作区摘要不包含密钥、令牌、账号等敏感信息；日志不打印消息正文与提示词全文。

### 7.3 可观测性

- 复用结构化日志口径（pino `logger.<level>(obj, msg)`），`component` 取 `workgroup-lifecycle` / `workgroup-message-read`。
- 关键事件：`workgroup create rollback started/succeeded`、`workgroup create rollback worktree failed`（`warn`）、`workgroup member destroyed by user`、`workgroup member retry started/succeeded/failed`、`workgroup messages marked read`。
- 字段：`workgroupId`、`memberId`、`memberSlug`、`memberKind`、`state`、`sessionId`、`markedCount`、`unreadForHuman`、`controllerId`；错误对象进 `err` 字段。
- 级别口径：一次操作至多一次 `info` 结果日志；失败与回滚失败 `warn`/`error`；5s 轮询读路径不打 `info`；不打印消息正文与完整提示词。
- 不新增指标端点，沿用既有日志采集；前端不新增 `console.*`（统一 `src/lib/logger.ts`，生产静默）。

### 7.4 可访问性与 UI 规范

- 折叠摘要、接收者多选、节点点击均提供键盘可达与 `aria-*` 语义；发送快捷键有可见提示。
- 字号 ≥12px、语义状态 token、`tabular-nums`、长文本 `min-w-0`/`break-words`/`break-all` 防溢出，遵循 `ui-ux-standards.md`。
- 归档/失败/销毁状态复用既有 `lib/status-matrix.ts` 词表，不新增第二套状态文案。

## 8. 验收标准（技术侧）

- [ ] `contracts/workgroup.graphql` 与 agent-api 手写 schema 逐字段一致；新增字段/类型/变更均为增量，无既有非空字段放宽或返回类型变化；`Workgroup.agentConfig` 为可空对象，`goal` 缺失归一 `''`
- [ ] `workgroup(id)` 请求 `goal/agentConfig` 时零额外查询；仅请求 `projectWorkspace` 时固定 +2 次批量查询，缺失工作区/控制器降级 `null` 不抛错；历史空 `agentConfig` 经 `normalizeGroupAgentConfig` 与字段 resolver 归一 `null`，不出现非空崩溃
- [ ] 建组时 `Workgroup.create` 之后任一步失败（成员行创建/会话拉起）：级联删除成员/消息/已读/组行；组级副本与本次编排者独立副本均 best-effort 回滚；`orchestratorMemberId` 回写失败不回滚；接口返回可读失败原因，`workgroups` 查询不出现该组
- [ ] `destroyWorkgroupMember`：归档判定先于「已销毁幂等」（归档组一律 `INVALID_STATE`）、HUMAN/ORCHESTRATOR 拒绝、非归档组 `DESTROYED` 幂等、CAS 并发拒绝；会话关闭失败不阻断状态收敛；worktree 未被删除
- [ ] `retryWorkgroupMember`：仅 `FAILED && !sessionId` 可用；有会话失败返回 `INVALID_PARAMS`；`GROUP_SHARED` 副本不可用在 CAS 前返回 `INVALID_STATE` 且零副作用；CAS 清空 `failReason`；并发第二次调用 `INVALID_STATE`；成功 `ACTIVE` 且 `sessionId` 写入；失败回写 `FAILED + failReason`；编排者重试成功后补齐 `orchestratorMemberId`
- [ ] `markWorkgroupMessagesRead`：仅标记 `@人类` 当前未读；`markedCount` 取 `upsertedCount`（首次 >0、重复/并发不重复统计）；`unreadForHuman` 准确；归档组可调用；其他成员未读不变
- [ ] `goal` / `initial_prompt` 32,000 字符边界（等于上限通过、超 1 字符拒绝）在 GraphQL 与 MCP 两条入口一致；短文本上限不变
- [ ] `SessionView` key 仅含 `sessionId`；状态变化与归档不触发卸载重建；`readOnlySyncToken` 变化与 SSE 终态边沿均触发 `GET_SESSION` network 重拉，`readOnlyReason` 不过期且不重建 SSE；只读期间输入区收起、草稿经 `sessionId` 级 localStorage 在恢复后还原，滚动容器位置不重置（L2 浏览器层可断言）
- [ ] 群消息多选接收者、`@all` 互斥、失效成员不可选、`Ctrl/Cmd+Enter`、全部已读、仅看未读/成员筛选/倒序均可用且不丢失草稿；`@orchestrator` 非 ACTIVE 时默认接收者回退首个活跃成员，无活跃成员时禁止发送
- [ ] 拓扑 rank 分层：无消息时按「人类 → 编排者 → 成员」分层；双向边按主导方向分层且无布局环；rank 压缩后无空层、孤立成员锚定最近非空更低层；点击成员切换会话、点击人类切群消息、选中态高亮
- [ ] 领域模型（`docs/knowledges/domain/C0-工作群组`）已同步并随本分支提交
- [ ] 既有功能零回归：继续/催促/Worktree 清理/归档删除/消息调度/未读展开语义不变

> 测试矩阵、任务拆解、上线单与文件级改动由下游「实现方案」节点展开，本文档不重复。

## 9. 相关文档

- [[../../product/draft/20261213-workgroup-ux-fallback.md]]（PRD）
- [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648 成员配置快照与 Worktree 清理）
- [[20261201-feat-workgroup-optimization.md]]（#686 Worktree 可选与失效成员继续）
- [[20261212-feat-workgroup-worktree-modes.md]]（#760 三态 Worktree 与成员级覆盖）
- [[20261212-feat-workgroup-member-runtime-idle.md]]（#761 运行态与非预期空闲催促）
- `contracts/workgroup.graphql`（契约本体）
- [[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- 领域模型：[[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]、[[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]]
