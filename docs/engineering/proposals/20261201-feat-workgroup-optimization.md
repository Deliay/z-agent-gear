---
description: Workgroup 优化（#686）技术方案——建组 Worktree 可选（initNewWorktree 勾选）与失效成员手动继续（FAILED 保留现场 + resume 例外放行）
type: Permanent
---

# Workgroup 优化（Worktree 可选 · 失效会话手动继续）- 技术提案

**功能名称**: Workgroup 优化（workgroup 优化三期）
**关联 PRD**: [[../../product/draft/20261201-workgroup-optimization.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-01
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261201-workgroup-optimization`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（随本文档同步更新）

> 本文档为 [Issue #686](https://github.com/Deliay/z-agent-gear/issues/686) 的技术方案，承接 [[../../product/draft/20261201-workgroup-optimization.md]]，是 [[20261128-feat-workgroup.md]]（一期）与 [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648 二期）设计的增量迭代。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

Workgroup 现有两个固化行为与诉求不符：

1. **成员 Worktree 恒开**：两条建组链路均硬编码 `Workgroup.agentConfig.initNewWorktree = true`，成员会话一律独立工作副本（`enableWorktree` 链路见 §5.1）。串行协作 / 少成员场景为此付出多余的分支、目录与收尾清理成本。
2. **失效即锁死**：会话意外失效后 `workgroup-member-status-sync` 将成员置 `FAILED`（现场保留），但**服务端只读权威把 `state !== 'ACTIVE'` 一律判为 `WORKGROUP_MEMBER_DESTROYED`**，resume / sendSessionMessage / cancelGeneration 全拒，前端只读回看并提示「需编排者重建角色」——用户没有任何自救入口。

```mermaid
flowchart LR
    subgraph 现状
        A1[建组] -->|initNewWorktree 硬编码 true| B1[成员恒独立 Worktree]
        A2[会话意外失效<br/>member-status-sync 置 FAILED] -->|只读权威判 DESTROYED| B2[resume 被拒<br/>只能重建角色]
    end
    B1 --> C1[副本/分支/清理成本]
    B2 --> C2[上下文丢失<br/>无自救入口]
```

### 1.2 目标

1. **Worktree 可选**：`createWorkgroup` 可勾选「每个成员独立 Worktree」（缺省 true）；false 时全部成员会话直接落项目工作区目录，无 worktree 快照与清理项，Worktrees 列表空态，协作约定提示词同步切换。
2. **失效不销毁、手动继续**：`FAILED` 成员保留现场（成员行 / 会话记录 / worktree）并透出 `failReason`；只读权威拆分 `WORKGROUP_MEMBER_FAILED`，**仅放行 resume**；恢复成功 CAS `FAILED → ACTIVE` 并补发「继续工作」提示与未读查收指引。全程手动触发，无自动重试 / 自动恢复。

### 1.3 范围

**在范围**：

- `contracts/workgroup.graphql`：`CreateWorkgroupInput.initNewWorktree`、`Workgroup.initNewWorktree`、`WorkgroupMember.failReason` 契约增量。
- `contracts/agent-session.graphql`：`SessionReadOnlyReason` 新增 `WORKGROUP_MEMBER_FAILED`（只读语义拆分）。
- agent-api：建组参数贯通、只读判定拆分、resume 例外放行、成员恢复钩子（CAS + 恢复提示）、提示词条件化。
- agent-web：新建工作组对话框勾选项、Dashboard 失效成员「继续」与失败原因、会话页失效继续入口、Worktrees 空态区分、提示文案。

**不在范围**：

- 自动重试 / 自动恢复失效成员（仅手动触发）；「继续」失败后的自动补偿。
- Worktree 选项的运行期切换与成员工作目录迁移（仅创建时生效）。
- Agent 代建链路（MCP `workgroup_create`）的关闭选项（恒默认启用独立 Worktree）。
- 创建时即失败（无 `sessionId`）成员的恢复（仍由编排者 `role_create` 同 slug 重试重建）。
- 消息不可变 / 未读判定 / 「先停后发」调度语义的任何变更（失效期间仅不投递合成通知，消息零丢失）。
- 归档 / 删除 / `role_destroy` 受控销毁语义与 worktree 清理状态机（#648）的变更。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph agent-web
        D1[CreateWorkgroupDialog<br/>Worktree 勾选项]
        D2[WorkgroupDashboardTab<br/>失效成员「继续」+ failReason]
        D3[SessionView / SessionHeader<br/>失效继续入口]
        D4[WorkgroupWorktreesTab<br/>空态区分]
    end
    subgraph agent-api
        GQL[GraphQL: workgroup.graphql<br/>agent-session.graphql]
        WS[WorkgroupService<br/>createGroupCore / startMemberSession<br/>恢复钩子 CAS + 恢复提示]
        SS[SessionService<br/>resume / resolveReadOnlyReason<br/>resume 串行 + 在途门槛]
        MS[workgroup-member-status-sync<br/>ACTIVE→FAILED]
        WP[workgroup-prompts<br/>协作约定条件化 + 恢复提示模板]
    end
    subgraph controller-api / agent-gear
        CMD[session:command<br/>acp:resume]
        EVT[session:status<br/>ended / removed]
    end
    D1 & D2 & D3 & D4 --> GQL
    GQL --> WS & SS
    SS -->|session:status connecting| WS
    WS --> WP
    SS --> CMD
    CMD --> EVT
    EVT --> MS
    MS -->|CAS ACTIVE→FAILED + failReason| WS
```

### 2.2 技术栈

- **契约**：GraphQL（`contracts/*.graphql` 单一事实来源，schema 与契约逐字段比对测试防漂移）。
- **后端**：Node.js + Express + GraphQL + Mongoose（MongoDB）+ Redis（`session:command` / `session:status` 事件通道）。
- **前端**：React + TypeScript + Vite（agent-web），Apollo Client。
- **进程内事件**：`SessionService.onSessionStatus` 多监听者通道；恢复钩子订阅 `session:status` 的 `connecting`（避免 session ↔ workgroup 服务循环依赖）。
- **观测**：pino 结构化日志（口径见 `contracts/observability.md`）。

### 2.3 模块划分

| 模块 | 职责 | 本次变更性质 |
|---|---|---|
| `contracts/workgroup.graphql` | 工作组读写契约 | 增量字段（3 处） |
| `contracts/agent-session.graphql` | 会话只读原因枚举 | 增量枚举值（1 处） |
| agent-api `services/workgroup/service.ts` | 建组 / 成员会话拉起 / 恢复钩子 | 参数贯通 + 恢复钩子 |
| agent-api `services/session.ts` | 只读判定、resume 门槛、回调注册 | 判定拆分 + resume 例外 |
| agent-api `services/workgroup/member-status-sync.ts` | 失效感知 | 语义不变（已保留现场） |
| agent-api `services/workgroup/workgroup-prompts.ts` | 提示词单一来源 | 协作约定条件化 + 恢复提示模板 |
| agent-web `components/workgroup/*`、`components/session/*` | 对话框 / Dashboard / 会话页 / Worktrees | 界面增量 |

## 3. API 设计

### 3.1 API 契约

#### 3.1.1 GraphQL schema 增量（`contracts/workgroup.graphql`）

```graphql
input CreateWorkgroupInput {
  # 既有字段不变
  # 是否每个成员独立 Worktree（缺省 true = 独立副本，与现状一致；
  # false = 全部成员共享项目工作区目录，不建 worktree）。仅创建时生效，创建后不可改。
  initNewWorktree: Boolean = true
}

type Workgroup {
  # 既有字段不变
  # 建组时冻结的 Worktree 选项（agentConfig.initNewWorktree !== false），
  # 供 Worktrees 空态与协作约定提示区分
  initNewWorktree: Boolean!
}

type WorkgroupMember {
  # 既有字段不变
  # 会话拉起失败 / 意外失效原因（FAILED 时非空；恢复成功后清空）
  failReason: String
}
```

#### 3.1.2 GraphQL schema 增量（`contracts/agent-session.graphql`）

```graphql
enum SessionReadOnlyReason {
  # 既有取值不变；WORKGROUP_MEMBER_DESTROYED 语义收窄为「成员 DESTROYED 或成员行缺失」
  # 新增：工作组成员会话失效（FAILED，保留现场）——仅放行 resume，
  # sendSessionMessage / cancelGeneration 仍拒绝
  WORKGROUP_MEMBER_FAILED
}
```

#### 3.1.3 变更语义

| 入口 | 现状 | 本方案 |
|---|---|---|
| `createWorkgroup` | `initNewWorktree` 硬编码 true | 接受入参（缺省 true）；MCP `workgroup_create` 链路恒 true 不变 |
| `resumeSession` | 只读一律拒（`session is ended`） | `WORKGROUP_MEMBER_FAILED` 例外放行；恢复成功后经回调 CAS 成员状态并补发恢复提示 |
| `sendSessionMessage` / `cancelGeneration` | 只读一律拒 | 不变（FAILED 仍拒） |
| `WorkgroupMember` | 不透出 `failReason` | 只读透出（FAILED 时非空，恢复后清空） |
| `workgroupWorktrees` | 行集合 = 登记 worktree 的非 HUMAN 成员 | 不变（`initNewWorktree=false` 组天然为空集） |

错误语义沿用契约头约定：resolver `wrap()` 逐字透传 `WorkgroupError` 文案与既有白名单文案，未命中 `internal error`；**零新增错误码**。`resumeSession` 以「命令发布成功」为受理口径返回 `success: true`（代码事实）；controller 侧失败经 `session:status ended` 回写成员 `FAILED`（`failReason` 非空、可重试），不依赖 `success: false`。

### 3.2 内部接口（事件与进程内回调）

| 通道 | 方向 | 说明 |
|---|---|---|
| `session:command {type:'acp:resume'}` | agent-api → controller-api | 复用既有恢复命令（`contracts/agent-session-websocket.md` §2.11），零协议变更 |
| `session:status`（ended / removed） | controller-api → agent-api | 复用既有失效感知（`workgroup-member-status-sync`），零变更 |
| `session:status`（connecting） | controller-api → agent-api | controller 实际受理 resume 后先写 `Session.status=connecting` 再 publish；workgroup 恢复钩子据此 CAS `FAILED→ACTIVE` + 恢复提示（离线/不应答早退只发 `ended`，天然不触发），避免 session ↔ workgroup 循环依赖 |

**鉴权与多租户边界**：`resumeSession` 沿用既有会话归属校验（actorFilter / 会话 userId）与工作区可见性（workgroups `applyWorkspaceScope`）；恢复钩子仅在会话带 `workgroupInstanceId/workgroupMemberId` 时生效，且校验会话存活（`connecting/idling/running`）、成员 `state === 'FAILED'`、`member.workgroupId === session.workgroupInstanceId`、`member.sessionId === 当前 sessionId`、工作组 `ACTIVE` 未软删——已销毁 / 已归档 / 已删除 / 旧会话一律维持 `WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_ARCHIVED` 拒绝，**恢复不绕过任何既有只读权威**（FAILED 仅对 resume 一个入口例外放行）。

## 4. 数据模型

### 4.1 数据库设计

**零新集合、零迁移、零存量回填**——两个功能点均落在既有字段上：

| 集合.字段 | 现状 | 本方案口径 |
|---|---|---|
| `workgroups.agentConfig.initNewWorktree` | 已存在，`default: true`，建组链路硬编码 true | 建组链路接受入参（缺省 true）；存量组缺省即 true，行为不变 |
| `workgroupmembers.failReason` | 已存在（拉起失败 / 意外失效写入） | 恢复成功清空；契约只读透出 |
| `workgroupmembers.state` | `CREATING/ACTIVE/DESTROYED/FAILED` | 新增迁移边 `FAILED → ACTIVE`（恢复钩子 CAS，清 `failReason`，`sessionId` 不换） |
| `workgroupmembers.worktreePath / worktreeBranch` | 会话创建后回写 | `initNewWorktree=false` 时恒 null（`enableWorktree` 链路天然不创建，无快照无清理项） |

状态机（成员）增量边：

```mermaid
stateDiagram-v2
    [*] --> CREATING: role_create / workgroup_create
    CREATING --> ACTIVE: 会话拉起成功
    CREATING --> FAILED: 拉起失败（无 sessionId，不适用恢复）
    ACTIVE --> FAILED: 会话意外失效（保留现场）
    FAILED --> ACTIVE: 手动「继续」恢复成功（CAS + 清 failReason）
    ACTIVE --> DESTROYED: role_destroy / 归档
    FAILED --> DESTROYED: role_destroy / 归档
```

### 4.2 缓存设计

无新增缓存。既有 Redis 通道（`session:command` / `session:status`）语义不变；恢复提示经 `sessionService.addMessage` 直写，无中间态存储。恢复钩子为进程内回调，不引入跨进程协调。

## 5. 技术实现方案（核心流程设计）

> 本节仅定义核心流程与关键设计点；任务拆解、文件级改动与实现步骤由下游「实现方案」节点展开。

### 5.1 核心流程

**流程 A：建组 Worktree 可选**

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as agent-api WorkgroupService
    participant S as SessionService
    U->>W: 新建工作组（勾选/取消「每个成员独立 Worktree」）
    W->>A: createWorkgroup(input.initNewWorktree)
    A->>A: createGroupCore 落 workgroups.agentConfig.initNewWorktree
    A->>S: startMemberSession（enableWorktree = initNewWorktree !== false）
    alt initNewWorktree = true
        S->>S: git:worktree:add（分支/目录命名不变）→ 回写 worktreePath/Branch
    else initNewWorktree = false
        S->>S: 会话直接落项目工作区目录，worktreePath/Branch 恒 null
    end
    A->>A: buildOrchestratorPrompt / buildMemberPrompt 按选项条件化协作约定
```

**流程 B：失效成员手动继续**

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as agent-api
    participant C as controller-api / agent-gear
    participant G as WorkgroupService 恢复钩子
    Note over A: member-status-sync：ACTIVE→FAILED + failReason（保留现场）
    U->>W: 点击「继续」（Dashboard 成员行 / 会话页）
    W->>A: resumeSession(member.sessionId)
    A->>A: 只读判定 = WORKGROUP_MEMBER_FAILED → resume 例外放行
    A->>C: session:command acp:resume（复用既有恢复命令）
    C-->>A: 受理成功（connecting）
    A->>G: session:status connecting（受理）＋存活校验
    G->>G: CAS FAILED→ACTIVE + 清 failReason（sessionId 不换）
    G->>A: addMessage 恢复提示（会话曾中断 + messages_unread 查收指引 + 继续原任务）
    A-->>W: ResumeSessionPayload{success:true}
    W->>W: 状态徽标转「工作中」，失败原因消失
    Note over G: 若后续再次失效，member-status-sync 回写 FAILED（自愈闭环，不自动重试）
```

### 5.2 关键设计点

1. **只读判定拆分**：`resolveReadOnlyReason` 对带 `workgroupInstanceId` 的会话按成员态细分——`DESTROYED` / 成员行缺失 / 组 ARCHIVED / 软删维持既有拒绝原因；`FAILED`（有 `sessionId` 且 `String(member.sessionId) === String(当前 session._id)`）返回 `WORKGROUP_MEMBER_FAILED`，`sessionId` 指向同成员旧会话时仍按 `WORKGROUP_MEMBER_DESTROYED` 拒绝（防旧会话恢复成员）。**resume 是唯一例外放行的写入口**，`sendSessionMessage` / `cancelGeneration` 对全部非空只读原因照旧拒绝（含 FAILED），保证「失效期间不打断、不投递」。
2. **恢复以 controller 实际受理为成功口径**：CAS 触发点是 controller-api 收到并开始 resume 后回写的 `session:status connecting`（先写 `Session.status` 再 publish），不要求等 `idling`——若恢复后再次异常结束，`member-status-sync` 会回写 `FAILED` + 新 `failReason`，形成「手动恢复 ⇄ 失效记录」闭环；控制器离线/不应答的早退路径只发 `ended`，不会把成员误置 `ACTIVE`。**不引入自动重试**（PRD 约束）。
3. **循环依赖规避**：workgroup 服务已依赖 session 服务；反向的恢复钩子经既有 `SessionService.onSessionStatus` 注册，session 层对 workgroup 保持无感。
4. **恢复提示单一来源**：`workgroup-prompts.ts` 新增恢复提示模板（「会话曾中断、经 messages_unread 查收失效期间群消息、继续原任务」），经 `sessionService.addMessage` fire-and-forget 注入；不重放失效期间的合成通知（调度链路对非 ACTIVE 成员跳过即天然满足，消息零丢失、未读零改动）。
5. **协作约定条件化**：`initNewWorktree=true` 沿用 `WORKTREE_RULES`（独立 Worktree / 产物提交推送 / 归档强制销毁约定）；`false` 替换为共享目录约定（直接在项目工作区工作、并行改动相互可见、不适用独立副本提交 / 销毁纪律）。`buildOrchestratorPrompt` / `buildMemberPrompt` 以建组选项为入参，单一来源不复制文案。
6. **并发与幂等**：恢复钩子以 `findOneAndUpdate({_id, workgroupId, sessionId, state:'FAILED'}, {state:'ACTIVE', failReason:null})` CAS 为唯一生效点（重复触发仅一次生效），CAS 前校验会话存活、工作组 ACTIVE 未软删、成员归属与 `sessionId` 指向当前会话；恢复钩子与 `member-status-sync` 共用 memberId 级 `KeyedMutex`（锁内重读 Session 状态）消除 connecting/ended 竞态；resume 路径按 sessionId 串行（进程内 `KeyedMutex`）+ 在途门槛（`acp:resume` 下发后至 `session:status` 到达前重复调用幂等返回、`acp:resume` 仅一次，事件到达/TTL 释放），前端 `resuming` 态拦截为第一道。
7. **worktree 零变化**：分支 / 目录命名、`worktreePath/Branch` 回写、清理状态机与路径守卫（#648）零改动；`initNewWorktree=false` 组不进入 worktree 链路，`workgroupWorktrees` 行集合天然为空。

## 6. 技术决策

### 6.1 决策列表

| # | 决策 | 备选 | 裁决理由 |
|---|---|---|---|
| D1 | Worktree 选项落 `Workgroup.agentConfig.initNewWorktree`（既有字段） | 新增组级字段 | 字段已在模型中（default true），两条链路与 `enableWorktree` 消费点已就位，仅需解除硬编码；零迁移零回填 |
| D2 | `Workgroup.initNewWorktree` 契约只读透出 | 前端推断（数 worktree） | Worktrees 空态需区分「未启用」与「暂无」，读模型显式字段最稳 |
| D3 | 失效恢复**复用 `resumeSession`** 单入口 + `session:status connecting` 恢复钩子 | 新增 `resumeWorkgroupMember` 专用 mutation | 复用普通会话既有「继续」体验（PRD 5.1 依赖）；会话页 / Dashboard 两入口同一链路，前端零新增 mutation；CAS 与恢复提示收口在钩子内。专用 mutation 会与 `resumeSession` 双入口并发，需额外互斥 |
| D4 | 只读原因拆分 `WORKGROUP_MEMBER_FAILED`（仅 resume 例外放行） | 维持 `WORKGROUP_MEMBER_DESTROYED` 内部特判 | 枚举显式化使前端可区分「可自救」与「只读回看」，服务端例外面可审计（仅 resume 一个入口） |
| D5 | CAS 成功口径 = controller 实际受理（`session:status connecting`） | 发布即 CAS（原方案）/等 `idling` 再 CAS | 发布即 CAS 在控制器离线早退（仅发 ended）时会与 ended 事件竞态、把成员永久留在 ACTIVE；connecting 由 controller 受理后先写 DB 再 publish，ended 先到可判别、后到由 status-sync 收敛；等 idling 需新增中间态与超时语义 |
| D6 | 恢复提示经 `workgroup-prompts` 模板 + `addMessage` | 重放失效期间合成通知 | PRD 明确不重放；未读机制已保证消息可查收，提示统一指引即可 |
| D7 | MCP `workgroup_create` 链路恒 `initNewWorktree=true` | 同步开放选项 | PRD 范围明确「Agent 代建保持默认」，避免工具参数面扩张 |
| D8 | 存量零迁移 | 迁移回填 | 存量组硬编码 true 与缺省 true 等价，读取口径 `!== false` 兼容缺省 |

### 6.2 依赖与约束

- **依赖**：既有 `acp:resume` 恢复命令与 `resumeSession` 链路（`contracts/agent-session-websocket.md` §2.11）；`session:status` 失效感知；#648 worktree 命名 / 清理状态机；`workgroup-prompts` 单一来源。
- **约束**：不改消息不可变、未读判定、「先停后发」调度语义；不改归档 / 删除 / `role_destroy` 销毁语义；Worktree 选项仅创建时生效；「继续」不新建会话、不换 `sessionId`；恢复不绕过会话归属与工作组状态校验。

## 7. 非功能需求

### 7.1 性能

- 「继续」为用户显式操作，单次 resume 往返与现状一致，不引入后台轮询 / 自动重试；恢复钩子为 O(1) CAS + 单条 addMessage。
- `initNewWorktree=false` 建组省去 `git:worktree:add` 往返与 Redis 结果轮询，拉起更快；`workgroupWorktrees` 查询零额外开销（天然空集）。

### 7.2 安全

- 权限面零扩张：`resumeSession` 沿用会话归属 + 工作区可见性校验；恢复钩子校验成员态 / 组态后才 CAS，已销毁 / 已归档 / 已删除维持拒绝。
- FAILED 例外面收敛为 resume 单入口；`sendSessionMessage` / `cancelGeneration` 仍拒，杜绝失效期间的越权写入与消息注入。
- 前端隐藏按钮不作为安全边界（服务端只读权威不变量保持）。

### 7.3 可观测性

- 结构化日志（pino，口径 `contracts/observability.md`）：恢复链路记录 resume 尝试 / 受理 / 钩子 CAS 结果 / 恢复提示注入，失败原因透传 `failReason` 与 `ResumeSessionPayload.error`；错误对象进 `err` 字段，禁 console。
- 沿用 `session:status` 既有事件字段，无新增指标埋点要求；排障锚点：成员 `state` 迁移 + `failReason` 生命周期（写入 → 清空）。

## 8. 项目结构

受影响模块（模块级，不含文件级改动清单）：

```
contracts/                          # workgroup.graphql、agent-session.graphql 契约增量
servers/agent-api/src/
├── graphql/{schemas,resolvers}/    # 契约字段透出与 mutation 入参
├── services/session.ts             # 只读判定拆分、resume 例外 / 串行门槛
└── services/workgroup/
    ├── service.ts                  # 建组参数贯通、恢复钩子（CAS + 恢复提示）
    ├── member-status-sync.ts       # 失效感知（语义不变）
    └── workgroup-prompts.ts        # 协作约定条件化 + 恢复提示模板
apps/agent-web/src/
├── components/workgroup/           # CreateWorkgroupDialog 勾选项、Dashboard 继续/失败原因、Worktrees 空态
└── components/session/             # 会话页失效继续入口与提示
docs/knowledges/domain/             # 领域模型同步（见头部「领域模型影响」）
```

## 9. 测试策略

按 TDD 红-绿-重构组织（行为清单与用例矩阵由下游「实现方案」展开），策略分层：

- **单测（Vitest，agent-api）**：只读判定矩阵（DESTROYED / FAILED / ARCHIVED / 缺失）、resume 例外面（仅 resume 放行、send/cancel 仍拒）、恢复钩子 CAS 幂等与 `failReason` 生命周期、建组参数贯通（缺省 true / 显式 false / MCP 链路恒 true）、提示词条件化分支。
- **API 集成（tests/api，沿用 workgroup 套件命名 `API-WG*`）**：建组勾选两态 → 成员会话 worktree 有无、失效 → 恢复 → 再失效闭环、已销毁 / 已归档拒绝恢复、恢复后未读查收。
- **E2E（tests/e2e，`workgroup.spec.ts` 扩展）**：对话框勾选建组、Worktrees 空态文案、失效成员「继续」全流程。
- **前端组件测试**：对话框勾选默认态、Dashboard 失效行操作、会话页继续入口与防重复点击。
- **防漂移**：`graphql/schemas/workgroup.test.ts` 契约逐字段比对扩展（新增 3 字段 + 1 枚举值）。

## 10. 验收标准

- [ ] `createWorkgroup` 接受 `initNewWorktree`（缺省 true）；false 建组后成员会话落项目工作区目录、`worktreePath/Branch` 恒 null、Worktrees 空态区分「未启用独立 Worktree」、协作约定提示词同步切换。
- [ ] MCP `workgroup_create` 链路行为零变化（恒独立 Worktree）。
- [ ] 会话失效后成员保留 `FAILED` 现场并透出 `failReason`；会话记录与 worktree 不被自动清理。
- [ ] `WORKGROUP_MEMBER_FAILED` 下 `resumeSession` 放行、`sendSessionMessage` / `cancelGeneration` 仍拒；`WORKGROUP_MEMBER_DESTROYED` / `WORKGROUP_ARCHIVED` 语义零回归。
- [ ] 恢复成功后成员转「工作中」、`failReason` 清空、收到含未读查收指引的恢复提示、群消息收发（含通知）恢复；再次失效可再恢复。
- [ ] 重复点击「继续」仅一次生效；已销毁 / 已归档 / 无 `sessionId` 成员无「继续」入口且服务端拒绝。
- [ ] 存量工作组（独立 Worktree 组）零迁移零行为变化。

## 11. 相关文档

- [Issue #686 — 工作组优化](https://github.com/Deliay/z-agent-gear/issues/686)
- [[../../product/draft/20261201-workgroup-optimization.md]] — 产品方案（PRD）
- [[20261128-feat-workgroup.md]] — Workgroup（工作组）一期技术提案
- [[20261129-feat-workgroup-optimization.md]] — Workgroup 优化（#614）技术提案
- [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]] — Workgroup 优化二期（#648）契约方案
- [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]] — 工作群组领域模型（随本文档同步更新）
- [[../../knowledges/domain/50-会话与交互/00-上下文概览.md]] — 会话与交互领域模型（只读场景拆分同步）
