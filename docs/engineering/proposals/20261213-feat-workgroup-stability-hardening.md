---
description: 工作组稳定性与耐用性加固（Issue #763）技术方案——群消息分级投递（默认排队/紧急打断并等待收敛）、成员状态机并发竞态收敛（sessionId 作用域 CAS + 全迁移互斥 + 激活前存活校验）、Worktree 销毁直接收敛 DESTROYED 与清理租约可重试、侧边栏轻量汇总读模型
type: Permanent
---

# 工作组稳定性与耐用性加固 - 技术提案

**功能名称**: 工作组稳定性与耐用性加固（Issue #763）
**关联 PRD**: [[../../product/draft/20261213-workgroup-stability-hardening.md]]
**技术提案版本**: v1.1（返工修订）
**创建日期**: 2026-12-13
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261213-workgroup-stability-hardening`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`、`docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`（随本文档同一 PR 提交）

> 本文承接 [[20261129-feat-workgroup-optimization.md]]（消息「先停后发」调度原始设计）、[[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（Worktree 生命周期与归档清理）、[[20261212-feat-workgroup-worktree-modes.md]]（三态 Worktree）、[[20261212-feat-workgroup-member-runtime-idle.md]]（运行态与停滞闭环），是这些设计的增量加固。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

工作组当前把「群消息落库」与「通知接收成员」直接耦合为一次**无差别打断**：落库成功后对每个接收者先下发 `acp:cancel`、紧接着注入合成通知文本。这条链路在真实规模下暴露三类结构性问题：

1. **取消竞态**：`acp:cancel` 是异步命令，只 publish 即返回。若接收者回合恰好在取消命令到达前结束，新注入的输入会被同一条迟到的取消命令吃掉（`running → idling` 与新输入同批到达），表现为消息静默丢失。
2. **无差别腰斩**：普通补充信息与真正紧急的指令执行同一套硬打断策略，正在执行的工具调用（跑测试、批量改文件）被中止，留下半截修改且已消耗的 Token 无法回收。
3. **缺少耐用投递**：注入失败只记 warn，消息既不在待发队列也不重试，接收者只能靠未读机制偶然发现。

同时，审计确认成员状态机与 Worktree 清理链路存在并发竞态与终态口径缺陷（详见 1.4 现状核对）。

### 1.2 目标

| 编号 | 目标 | 可验证结果 |
|---|---|---|
| G1 | 群消息投递分级 | 默认排队（回合结束自动送达），显式紧急才打断；打断后必须等 `session:status` 收敛为 `idling` 再注入（带超时兜底），无消息丢失 |
| G2 | 成员状态机并发收敛 | 旧会话迟到 `ended/removed` 不影响重试后的新成员；`CREATING → ACTIVE` 前校验会话存活；成员全部状态迁移共用同一互斥 |
| G3 | Worktree 销毁终态一致 | 销毁成员工作目录时成员直接收敛 `DESTROYED`；`PENDING` 租约过期可重试，读侧暴露「可重试」派生字段 |
| G4 | 列表读模型与数据量解耦 | 侧边栏列表使用专用汇总读模型：数据库访问固定 3 次、响应不含成员/消息明细 |

### 1.3 范围

**在范围**：

- 群消息**投递策略**：`QUEUE`（默认）/ `INTERRUPT`（显式紧急）两类语义、按接收者会话状态分派、等待收敛与超时兜底；**所有实际投递（含 `idling` 即时送达）统一经会话域待发队列/运行中纠偏入口**，不新建队列实现、不旁路直注。
- 消息记录新增**投递方式**只读字段，人类发消息与 Agent `message_send` 均可声明（缺省普通）。
- 成员状态迁移**统一串行化**与 `sessionId` 作用域 CAS、激活前会话存活校验、销毁/归档/重试共用互斥。
- Worktree 销毁活跃成员时**先收敛成员 `DESTROYED`** 再关会话与移除目录；`ACTIVE` 工作组禁止单独销毁编排者独立副本；清理状态读模型新增 `cleanupRetryable` 派生字段，**可销毁统计/批量入口/弹窗统一按该字段**；前端「可重试」与轮询收敛。
- 工作组**汇总读模型**（新查询）与侧边栏迁移；**新建工作组、人类阅读未读消息（已读收敛）、归档/删除**三处侧边栏刷新目标全部迁移到新查询。
- 领域模型同步（C0-工作群组、50-会话与交互、上下文地图、索引、D0-渠道集成）。

**不在范围**：

- 多副本/多实例下的分布式互斥与分布式锁（沿用既有单实例部署约束）。
- 断连自动恢复、会话自动 resume、已清理 Worktree 的重建（维持现状口径）。
- 新增消息通道、第二套队列实现、跨工作组投递、消息投递重试次数策略（沿用会话队列的 3 次上限）。
- 群消息正文/已读/不可变语义、`@人类` 身份模型、`@all` 广播语义变更。
- 停滞检测与催促闭环（Issue #761 已交付）的判定逻辑变更。
- 前端整体信息架构重构、Dashboard/Graph 页签的其它交互。

### 1.4 现状核对（审计项与代码事实对齐）

审计需求中的 6 条问题并非全部仍成立。本方案按**代码事实**重定范围，避免重复交付：

| 审计项 | 代码事实（本方案基线） | 本期处置 |
|---|---|---|
| 1. 消息先停后发未等待收敛、无差别硬打断 | `dispatchMessage` 仍是「`cancelGeneration` → `addMessage`」两步紧邻、无收敛等待；`cancelGeneration` 仅 publish | **本期修复**（核心） |
| 2. 成员状态机并发竞态 | `member-status-sync` CAS 仅 `{_id, state:'ACTIVE'}`，缺 `sessionId`；`startMemberSession` 激活未持成员互斥、未重读会话状态；`destroyMember`/`archiveGroup`/`role_create` 重试（`FAILED → CREATING`）与拉起失败（`CREATING → FAILED`）均未持互斥；`FAILED → CREATING` 未清旧 `sessionId` | **本期修复**（核心） |
| 3a. 销毁活跃成员 Worktree 未收敛 `DESTROYED` | `destroyOne` 仅 `sessionService.close`，成员仍 `ACTIVE`，随后被状态同步置 `FAILED`（可「继续」，目录已删） | **本期修复**（核心） |
| 3b. `PENDING` 无超时自愈 | **已实现**：`CLEANUP_PENDING_LEASE_MS = 2 min`，租约过期允许 CAS 重新抢占；成员级与组级同口径 | 补读侧派生 `cleanupRetryable` + 前端「可重试」与停止无边界轮询（缺的是可见性与轮询收敛） |
| 4. 归档/删除弹窗未排除 `REMOVED` | **部分已实现**：`countDestroyableWorktrees(rows, shared)` 仅计 `NONE`/`FAILED`，**未计「超租约的 `PENDING`（中断遗留）」** | **本期修正口径**：可销毁统计/弹窗/批量入口统一改为 `cleanupRetryable === true`（`NONE` + `FAILED` + 超租约 `PENDING`），并保留「排除 `REMOVED`」的回归 |
| 5. `listViews` N+1 + 侧边栏全量拉取 | **部分已实现**：`assembleViews` 已批量化（成员/消息/已读各一次 `$in` 查询，Issue #761 交付），无逐组 N+1；**但侧边栏仍拉取全部成员与全部消息**，请求体随数据量放大 | 列表专用汇总读模型（3 次固定查询、无明细），并迁移全部侧边栏刷新入口 |

> 结论：本期实际改动集中在 **投递策略**、**成员状态机**、**Worktree 销毁终态与可销毁口径** 与 **列表读模型**；`PENDING` 租约本身已实现，本期补「读侧可见性 + 可销毁口径统一 + 轮询收敛」。

## 2. 技术架构

### 2.1 现状与问题定位

```mermaid
flowchart TB
    subgraph 现状问题
        PM[message_send / sendWorkgroupMessage] --> S1[落库 WorkgroupMessage]
        S1 --> S2[fire-and-forget dispatchMessage]
        S2 --> S3["cancelGeneration（publish acp:cancel 即返回）"]
        S3 --> S4[addMessage 注入合成通知]
        S3 -.迟到 cancel.-> S4
        S4 -.被吞.-> X[消息丢失]
        S2 -.无差别.-> Y[执行中工具调用被腰斩]

        MS[member-status-sync] -.CAS 无 sessionId.-> Z[旧会话迟到 ended 误杀新成员]
        ST[startMemberSession 激活] -.无互斥/不校验会话.-> Z2[ACTIVE + 会话 ended 僵尸]
        WT[destroyOne 销毁目录] -.未置 DESTROYED.-> Z3[FAILED 可继续 / 目录已删]

        LB[侧边栏 15s 轮询] --> LQ[workgroups 全量装配]
        LQ --> LM[拉取全部成员 + 全部消息]
        LM -.随数据量放大.-> LP[请求越来越重]
    end
```

### 2.2 目标架构

```mermaid
flowchart TB
    subgraph agent-web
        SB[侧边栏] -->|workgroupSummaries| GQ[GraphQL]
        MSG[消息页签/发送表单] -->|delivery: QUEUE/INTERRUPT| GQ
        WTT[Worktrees 页签] -->|cleanupRetryable| GQ
    end

    subgraph agent-api
        GQ --> WGS[WorkgroupService]
        WGS --> RM[汇总读模型<br/>3 次固定查询]
        WGS --> DS[投递策略模块<br/>状态 × 投递方式矩阵]
        DS -->|idling / running + QUEUE| EQ[会话待发队列<br/>持久化 + 即时/回合结束派发]
        DS -->|idling / running + INTERRUPT| ST2[运行中纠偏<br/>idling 直接派发 / cancel → idle 收敛 → 优先派发]
        WGS --> ML[成员状态迁移串行化<br/>KeyedMutex by memberId]
        ML --> CAS[带 sessionId 作用域的 CAS]
        WGS --> WC[Worktree 清理<br/>先 DESTROYED 再删目录]
    end

    subgraph 会话与交互上下文
        EQ --> SQ[(sessionqueuedprompts)]
        ST2 --> SQ
        SQ --> DISP[队列派发器<br/>idle 边沿消费 + 在途门控 + 滞留自愈]
        DISP --> AM[(acpmessages)]
    end

    CAS --> WGM[(workgroupmembers)]
    WC --> WGM
    RM --> WGM
    RM --> WGM2[(workgroupmessages / reads)]
```

**核心结构变化**：把「投递」从「命令 + 写消息」的一次性动作，改为**由接收者会话状态驱动的策略分派**，且**全部实际注入都经会话域待发队列/纠偏入口**（含 `idling` 即时送达），从而天然复用其 FIFO、在途门控、幂等键、滞留自愈与回滚锁拦截；成员状态变更从「散落的 CAS」改为**单一互斥 + 作用域 CAS** 的双层防线。

### 2.3 技术栈

| 层级 | 技术选型 | 说明 |
|---|---|---|
| 前端 | React + TypeScript + Apollo Client | 新增汇总查询与投递方式选择；沿用既有轮询与错误重试模式 |
| 后端 | Node.js + TypeScript + Express + GraphQL-Yoga | agent-api 为工作组聚合唯一写方 |
| 数据 | MongoDB（Mongoose） | 消息新增投递方式字段；成员/清理状态沿用既有字段 |
| 事件 | Redis Pub/Sub（`session:command` / `session:status` / `session:queue`） | 复用既有队列与纠偏通道，不新增频道 |
| 缓存 | 无新增 Redis 缓存 | Apollo 客户端缓存按 `id` 归一 |

### 2.4 模块划分

```mermaid
graph LR
    subgraph 契约层
        C1[contracts/workgroup.graphql]
        C2[MCP message_send schema]
    end
    subgraph 服务层
        M1[WorkgroupService<br/>写入口 + 读模型]
        M2[投递策略模块<br/>状态×投递方式矩阵]
        M3[成员状态迁移协调<br/>互斥 + 作用域 CAS]
        M4[Worktree 清理<br/>终态收敛 + 租约可重试]
        M5[汇总读模型<br/>固定 3 查询]
    end
    subgraph 复用能力
        S1[会话待发队列]
        S2[运行中纠偏]
        S3[会话状态事件]
    end
    C1 --> M1
    C2 --> M1
    M1 --> M2 --> S1
    M2 --> S2
    M1 --> M3
    M1 --> M4
    M1 --> M5
    S3 --> M3
    S3 --> S1
```

| 模块 | 职责 | 关键技术点 |
|---|---|---|
| 投递策略模块 | 单一判决点：给定接收者会话状态与投递方式，决定「入队即时派发 / 入队等待派发 / 纠偏 / 跳过」 | 纯决策矩阵 + 可注入副作用（便于表驱动验证）；所有注入经队列/纠偏入口，先按会话文档还原工作区上下文；不新增第三套投递 |
| 成员状态迁移协调 | 所有成员状态迁移的唯一串行化入口 | per-member 进程内互斥 + 每次 CAS 携带「状态源 + `sessionId` + 目标态」三重条件 |
| Worktree 清理 | 认领清理、收敛成员终态、关会话、移除目录、租约自愈 | 清理声明式状态机 + 成员终态先行；越界拒绝不改状态 |
| 汇总读模型 | 工作组列表的最小信息装配 | 固定 3 次查询（组 / 成员计数 / 未读计数），响应 O(组数) 而非 O(组数 × 明细) |

## 3. API 契约设计

### 3.1 GraphQL（`contracts/workgroup.graphql`）

#### 3.1.1 投递方式枚举与消息字段

```graphql
# 群消息投递方式：QUEUE = 排队（默认，回合结束后送达）；INTERRUPT = 紧急打断（等收敛后送达）
enum WorkgroupMessageDelivery {
  QUEUE
  INTERRUPT
}

type WorkgroupMessage {
  id: ID!
  slug: String!
  subject: String!
  description: String!
  sender: String!
  receivers: [String!]!
  unreadForHuman: Boolean!
  createdAt: String!
  # 投递方式（只读；历史消息缺省按 QUEUE 展示）
  delivery: WorkgroupMessageDelivery!
}

input WorkgroupMessageInput {
  slug: String
  subject: String
  description: String
  body: String!
  receivers: [String!]
  # 投递方式；缺省 QUEUE（普通：不打断接收者当前回合）
  delivery: WorkgroupMessageDelivery
}
```

- `delivery` 为**发送期意图**，不是投递结果：它记录「发送者是否要求打断」，不承诺接收者当时确实被中断。
- 缺省值规则：GraphQL 入参省略 = `QUEUE`；MCP 参数省略 = `queue`；非法值 → `INVALID_PARAMS`。

#### 3.1.2 汇总读模型（侧边栏专用）

```graphql
# 工作组列表最小信息（侧边栏/归档折叠区专用；不含成员与消息明细）
type WorkgroupSummary {
  id: ID!
  name: String!
  status: WorkgroupStatus!
  createdAt: String!
  # 发给 @人类（含广播）且未读的消息数（与 Workgroup.unreadForHuman 同口径）
  unreadForHuman: Int!
  # 非 HUMAN 的 Agent 成员数（与前端既有「N 名成员」口径一致）
  memberCount: Int!
}

extend type Query {
  # 当前用户可见的工作组汇总（不含已删除）。
  # archived 省略 = 全部；true = 仅已归档；false = 仅活跃（与 workgroups(archived) 同语义）
  workgroupSummaries(archived: Boolean): [WorkgroupSummary!]!
}
```

- `workgroups(archived)` 保留（详情/全量装配与旧客户端兼容），标记为「非列表推荐路径」；侧边栏活跃段/归档段与**三处主动刷新入口**（归档·删除、新建工作组、人类阅读未读消息后的已读收敛）全部迁出该查询。

#### 3.1.3 Worktree 清理可重试派生字段

```graphql
type WorkgroupWorktree {
  # ...既有字段不变
  # 派生（非持久化）：现在是否允许发起/重试销毁。
  # = cleanupState != REMOVED && !(cleanupState == PENDING && 租约未过期)
  cleanupRetryable: Boolean!
}

type WorkgroupSharedWorktree {
  # ...既有字段不变
  cleanupRetryable: Boolean!
}
```

- 租约时长常量**只在服务端**定义（2 分钟），前端不复制常量、不做时间比较。
- 语义：`NONE` / `FAILED` / 过期 `PENDING` → `true`；`REMOVED` 与租约内 `PENDING` → `false`。
- 该字段同时是 Worktrees 页签单行/批量入口、归档/删除弹窗计数与默认勾选的**单一口径**（取代前端既有的「仅 `NONE`/`FAILED`」统计）。

### 3.2 MCP 工具契约（`agent-workgroup-member-tools`）

```json
{
  "name": "message_send",
  "description": "发送工作组消息；receivers 省略、空数组或 @all 表示全员广播。delivery 控制投递方式：queue（默认，排队到对方当前回合结束后送达，不打断）或 interrupt（紧急，打断当前回合并在对方停下后送达）。",
  "inputSchema": {
    "type": "object",
    "properties": {
      "slug": { "type": "string" },
      "subject": { "type": "string" },
      "description": { "type": "string" },
      "body": { "type": "string" },
      "receivers": { "type": "array", "items": { "type": "string" } },
      "delivery": { "type": "string", "enum": ["queue", "interrupt"] }
    },
    "required": ["slug", "subject", "description", "body"]
  }
}
```

- 大小写归一（`QUEUE`/`Interrupt` 均可），非法值 → `INVALID_PARAMS` 并回带允许集合 `['queue','interrupt']`。
- `message_send` 是唯一新增投递方式入口；`status_update` / `messages_unread` / `message_body` 不变。
- **读工具不透出 `delivery`**（仅人类前端 GraphQL 展示）：投递方式对 Agent 决策无增益，本期不扩大 Agent 工具面；如需 Agent 感知可后续增量。
- 提示词纪律同步：成员默认用 `queue`；仅「阻塞性纠偏 / 紧急叫停」使用 `interrupt`（避免 Agent 习惯性打断）。

### 3.3 事件与错误码

- **不新增 Redis 频道与事件信封**：排队/纠偏复用 `session:queue`（`changed` / `error(steer_timeout|dispatch_failed)`）与 `session:command`（`acp:cancel`）；成员状态仍基于 `session:status`。
- **不新增业务错误码**（投递为 best-effort）：
  - 投递失败（入队失败、队列已满、会话不可写）→ 结构化 `warn` 日志 + 跳过，**不**回滚消息落库、**不**阻塞工具返回；消息仍在收件箱可查收。
  - 投递方式非法 → `INVALID_PARAMS`（回带允许集合）。
  - Worktree 越界仍为 `WORKTREE_PATH_INVALID`（文案不变，拒绝时不改清理状态）。
- **新增结构化日志事件**（字段口径遵循 `contracts/observability.md`）：

| 事件 | 级别 | 关键字段 | 用途 |
|---|---|---|---|
| `workgroup-message-dispatch-queued` | info | workgroupId, sessionId, messageId, delivery | 排队投递 |
| `workgroup-message-dispatch-interrupted` | info | workgroupId, sessionId, messageId | 紧急打断并等待收敛 |
| `workgroup-message-dispatch-skipped` | debug | workgroupId, sessionId, sessionStatus, reason | 跳过（终态/断连） |
| `workgroup-message-dispatch-failed` | warn | workgroupId, sessionId, err, code | 入队/注入失败（含 queue_full） |
| `workgroup-member-activation-session-dead` | warn | workgroupId, memberId, sessionId, sessionStatus | 激活前发现会话已终态 |
| `workgroup-member-state-cas-conflict` | warn | workgroupId, memberId, from, to, reason | CAS 未命中（并发/状态已变） |
| `workgroup-worktree-member-destroyed` | info | workgroupId, memberId, worktreePath | 销毁目录前成员收敛 DESTROYED |
| `workgroup-worktree-cleanup-lease-expired` | warn | workgroupId, memberId, attemptedAt | 租约过期视为中断遗留，允许重试 |
| `workgroup-summary-list` | debug | count, queryCount=3, durationMs | 列表读模型成本 |

### 3.4 鉴权与多租户边界

| 维度 | 规则（**不变**） |
|---|---|
| 归属 | 组/成员/消息查询一律 `actorFilter(userId)` + 租户/工作区作用域插件；新汇总查询同样经插件，不新增显式 `userId` 条件 |
| 租户隔离 | 未读聚合为跨 `groupIds` 的受权集合内聚合，不额外读取其它租户数据；聚合绕过 Mongoose 插件，必须以**已鉴权的 groupIds** 作为 `$match` 约束 |
| 只读工作区 | 只读工作区（全局工作区开发者）对归档/删除/销毁/投递方式写入仍拒绝且零副作用 |
| Worktree 路径 | 销毁仍经控制器工作目录作用域前缀校验，越界拒绝且不改变任何状态 |
| 投递越权 | 投递目标集合仍限制为「本组、非 HUMAN、`ACTIVE`、有会话」的成员；投递不写已读、不 resume 会话 |
| 跨上下文调用（队列/纠偏） | 工作群组**不直接写** `sessionqueuedprompts`，只调会话域服务入口。调用前必须按**会话文档**还原工作区上下文（`resolveSessionWorkspaceByDoc` + `runWithWorkspace`，与队列派发器同源），并以**会话文档的 `userId`（= 工作组创建人）**作为归属主体；否则 `actorFilter` 会退化为 `{ userId }` 或空过滤，团队工作区下误判 `Session not found` 造成静默丢投递 |
| 编排者保护 | `ACTIVE` 工作组禁止单独销毁编排者的独立 Worktree（`INVALID_STATE`），避免「组仍活跃但编排者永久终态、无法重建（`REMOVED` 不重建）」 |
| 人类入口 | `sendWorkgroupMessage` 仍以 `@人类` 身份发消息（`senderSlug` 恒 `human`），`delivery` 不改变身份与未读口径 |

## 4. 数据模型

### 4.1 数据库

#### 4.1.1 `workgroupmessages`（新增字段）

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| delivery | String | 默认 `QUEUE` | 投递方式：`QUEUE` / `INTERRUPT`；消息不可变（随消息一起冻结）；历史行缺字段按 `QUEUE` 读取 |

索引：**不新增**（`delivery` 不参与查询条件，仅展示与审计）。

#### 4.1.2 `workgroupmembers`（无新字段）

| 字段 | 变更 | 说明 |
|---|---|---|
| state | 语义收敛（无结构变更） | Worktree 销毁活跃成员时直接 `→ DESTROYED`；不再遗留 `FAILED`（可恢复）误导 |
| sessionId | 参与 CAS 条件 | `ACTIVE → FAILED` 同步必须命中当前 `sessionId`，旧会话终态事件自然失配 |
| worktreeCleanupState / worktreeCleanupAttemptedAt | 无变更 | 租约语义已存在；读侧派生 `cleanupRetryable` |

索引：**不新增**（`unique(workgroupId, slug)`、`(workgroupId, state)` 已覆盖；按 `_id` 的 CAS 走主键）。

#### 4.1.3 `workgroups`（无字段变更）

组级 `worktreeCleanupState` 语义与成员级同口径；`cleanupRetryable` 为读侧派生，不持久化。

#### 4.1.4 `sessionqueuedprompts`（复用，零结构变更）

工作组的排队通知以 `mode=QUEUE` 项写入；紧急消息以 `mode=STEER` 项写入。该集合的写方仍是会话域；工作群组上下文只经会话域服务调用，不直接写集合。

### 4.2 缓存

| 层 | 策略 |
|---|---|
| Redis | 不新增缓存键；不缓存汇总（避免未读数陈旧） |
| Apollo Client | `WorkgroupSummary` 按 `id` 归一；侧边栏 15s 轮询保持 `cache-and-network`；归档/删除、新建工作组、人类阅读未读消息（已读收敛）三处刷新均以 `workgroupSummaries` 为目标，避免退化为等待轮询 |
| 服务端口径 | 汇总读模型接受轻微陈旧（≤轮询间隔），不做逐请求强一致 |

## 5. 技术设计

> 本节只描述设计（判决规则、状态不变量、时序与失败语义），不含实现步骤与代码级细节。

### 5.1 投递策略：状态 × 投递方式矩阵

**判决输入**：接收者会话当前状态（`Session.status` 持久化枚举 6 态）、投递方式、接收者是否仍为 `ACTIVE` 且有会话。

> 口径澄清：`requires_action` **不是** `Session.status` 取值，而是 `session:status` 事件上的布尔属性（`requiresAction`）；对队列/纠偏而言它属于「会话正忙、不可直接注入」，因此归入 `running` 行处理（与 `session-queue-steering.ts` 仅判断 `status === 'running'` 一致）。`ended` 另含「会话文档已缺失（≙ `removed`）」情形。

| 会话状态 | `QUEUE`（默认） | `INTERRUPT`（紧急） |
|---|---|---|
| `creating` | 跳过（会话尚未就绪，无回合可投递；消息留收件箱） | 跳过（同左） |
| `connecting` | 跳过（无法保证产生真实回合；消息留收件箱，恢复后凭未读查收） | 跳过（同左，不做无效等待） |
| `idling` | 入**待发队列**（`QUEUE` 项）+ 立即尝试派发（不打断） | 入**纠偏项**（`STEER`，优先派发）+ 立即尝试派发（无在途回合，**不**下发 cancel） |
| `running`（含事件级 `requiresAction`） | 入**待发队列**（`QUEUE` 项），回合结束边沿自动派发；不打断 | 入**纠偏项**（`STEER`）：下发 cancel → 等待 `idling` 边沿 → 优先派发；在途 cancel 复用不重复下发 |
| `disconnected` | 跳过（记录 `skipped`），消息留在收件箱 | 跳过（同左） |
| `ended` / 文档缺失 | 跳过 | 跳过 |

```mermaid
sequenceDiagram
    participant S as 发送者
    participant W as WorkgroupService
    participant D as 投递策略
    participant Q as 会话待发队列 / 纠偏
    participant T as 目标会话

    S->>W: message_send(delivery)
    W->>W: 落库 WorkgroupMessage（含 delivery）
    W-->>S: 返回 messageId（不等投递）
    W->>D: 逐接收者判决（组内串行，接收者间并行）
    alt 目标 idling 且 delivery=QUEUE
        D->>Q: 入队 QUEUE（持久化）
        Q->>T: 立即派发（门控/回滚锁/居首项前置）
    else 目标 idling 且 delivery=INTERRUPT
        D->>Q: 入队/提升 STEER
        Q->>T: 立即优先派发（不 cancel）
    else 目标 running 且 delivery=QUEUE
        D->>Q: 入队 QUEUE（持久化）
        Note over Q: 本轮结束后 idle 边沿派发
        Q->>T: 注入（回合结束）
    else 目标 running 且 delivery=INTERRUPT
        D->>Q: 入队/提升 STEER
        D->>T: publish acp:cancel
        T-->>Q: session:status idling（收敛）
        Q->>T: 优先注入
    else creating / connecting / disconnected / ended
        D->>D: 跳过（消息留收件箱，凭未读查收）
    end
```

**为何 `idling` 也不绕过队列直注（评审修订）**：

单看「会话已空闲」似乎可以直接 `addMessage`，但会破坏队列语义的三条不变量：

1. **FIFO 顺序**：队列中可能已有未消费的 `PENDING` 项（如恢复后留存、上一轮门控未派发），直注会让新消息插队，与 PRD「连续多条消息按发送顺序送达」冲突。
2. **在途门控**：上一项刚派发、`Session.status` 尚未回写 `running` 的窗口内（派发器 `inFlight` 门控，10s TTL），连续群消息直注会与本轮注入并发，形成同轮双发。
3. **回滚锁**：会话处于「回滚执行中」（`checkpointService.isRevertInProgress`）时，队列派发器会拒绝派发，直注会绕过该拦截、在回滚改盘期间写入新提示词。

因此矩阵中 `idling` 的「立即派发」= **入队后立即调用一次派发收敛**（等价于队列服务在 Mutation 内的「后置派发」）：仅当无在途门控、无回滚锁、且本项成为队首时才立即下发；否则保持 `PENDING`，由下一回合结束边沿或用户「继续发送」消费（不丢）。

**失败与超时语义（设计约束）**：

1. **不丢消息**：任何一步失败都不影响 `WorkgroupMessage` 落库；接收者始终可通过收件箱/未读机制获知。
2. **不吞消息**：注入只发生在派发器「已确认 `idling` 且门控/回滚锁放行」之后，取消命令与新输入不存在「同批到达」的时序窗口。
3. **超时有界**：紧急打断沿用会话域的收敛兜底（30s 重发一次 cancel、60s 超时保留优先项于队首并推送超时提示），超时后消息仍是「待发送」而非丢失。
4. **顺序**：同一接收者由组内 per-成员串行段保证「入队顺序 = 发送顺序」；队列内 `STEER` 优先于 `QUEUE`，同优先级 FIFO。
5. **容量**：单会话待发上限（既有 20 条）耗尽时不再叠加，记录 `queue_full` 并跳过；不静默降级为「硬打断」。
6. **不自动恢复**：`ended`/`connecting`/`disconnected` 不触发 resume，避免把「已结束/未就绪的协作」复活。
7. **门控窗口不阻塞发送方**：投递仍是 fire-and-forget，发送方工具返回不等待派发结果。

**为何复用会话待发队列而非自建等待**：

- 队列已具备持久化、进程重启自愈（`DISPATCHING` 滞留复查）、幂等键、失败重试与终态取消、在途门控、回滚锁拦截、SSE 可见性（`queue:changed` / `queue:error`）。
- 自建「订阅 `session:status` 等 idle 再注入」的内存等待在进程重启时丢失，且会形成第二套队列事实源（违反「严禁双端同时排队」的既有口径）。

### 5.2 成员状态迁移：单一互斥 + 作用域 CAS

**设计模型**：成员状态迁移分两层防线，缺一不可。

1. **互斥层（进程内，per-member）**：`workgroupMemberStateMutex` 成为成员状态变更的**唯一**串行段，接入点统一为：启动激活、**`FAILED → CREATING` 重试复位**、**拉起失败 `CREATING → FAILED`**、销毁、归档、失效同步、恢复钩子、Worktree 销毁收敛。
2. **CAS 层（跨实例兜底）**：每次迁移携带三元条件 `{_id, state: from, …作用域条件}`，其中作用域条件对「会话驱动」的迁移必须包含 `sessionId`。

| 迁移 | 触发源 | CAS 条件（设计） | 说明 |
|---|---|---|---|
| `CREATING → ACTIVE` | 启动会话成功 | `{_id, state:'CREATING'}` + **前置会话存活校验** | 互斥内重读会话：`ended`/`removed`/文档缺失 → 关闭会话并抛错（同互斥内置 `FAILED`），不写 `ACTIVE` |
| `CREATING → FAILED` | 会话拉起失败 / 激活前发现会话已终态 | `{_id, state:'CREATING'}` | 互斥内执行；写 `failReason`；**不清 `sessionId`**（本次会话 id 保留供追溯；若本次无会话则保持 `null`） |
| `FAILED → CREATING` | `role_create` 对同 slug 重试 | `{_id, state:'FAILED', slug}` | 互斥内执行；**同步清空旧 `sessionId` 与 `failReason`**（避免「CREATING 期间 `sessionId` 仍指向旧会话」的歧义窗口，也让旧会话迟到事件必然失配）；`worktreeScope/worktreePath/worktreeBranch` 不动（已有独立副本时仍拒绝跨模式重试） |
| `ACTIVE → FAILED` | 会话意外 `ended`/`removed` | `{_id, state:'ACTIVE', sessionId: 事件sessionId}` | 旧会话迟到事件失配 → 幂等无操作 |
| `FAILED → ACTIVE` | 用户手动「继续」 | `{_id, state:'FAILED', sessionId}` + 会话非终态 | 既有口径不变（`sessionId` 不换） |
| `CREATING/ACTIVE/FAILED → DESTROYED` | `role_destroy` | `{_id, state: {$in:[...]}}` | 互斥内执行后再关会话 |
| `CREATING/ACTIVE/FAILED → DESTROYED` | 归档 / 删除 | 同上，逐成员在各自互斥内执行 | 与启动激活、重试复位互斥，杜绝「归档后又被激活」 |
| `CREATING/ACTIVE/FAILED → DESTROYED` | Worktree 销毁 | 同上（清理认领与路径校验通过之后） | 见 5.3；`@orchestrator` 在 `ACTIVE` 组被禁止 |

**激活语义（关键一致性约束）**：

- 顺序固定为「创建会话 → 回写工作目录快照 → 注入初始提示 → **互斥内重读会话状态** → CAS 激活」。
- 重读发现会话已终态：关闭会话、释放资源、同互斥内以 `CREATING → FAILED` 收尾（保留行，符合既有「拉起失败保留行」口径）。
- 与归档/重试并发：互斥保证所有落库顺序都收敛（先归档 → 激活 CAS 失败并清理会话；先激活 → 归档随后置 `DESTROYED`；重试复位后旧会话终态事件因 `sessionId` 失配或已清空而无副作用），**不存在**「组已归档 + 成员 ACTIVE」。
- 僵尸态判定口径：**不允许**出现「成员 `ACTIVE` 且其 `sessionId` 指向的会话为 `ended`/`removed`」的稳定态；只能是瞬态，最终由状态同步或激活失败收敛。

### 5.3 Worktree 销毁：终态先行的状态机

**语义决策**：销毁工作目录是「用户明确表示该成员不再使用」的强意图，因此成员终态必须与磁盘事实一致——目录不存在 ⇒ 成员不可继续。

```mermaid
stateDiagram-v2
    [*] --> NONE: 无副本/未发起清理
    NONE --> PENDING: 认领（CAS）
    PENDING --> PENDING: 租约内并发请求 → skipped
    PENDING --> PENDING: 租约过期 → 允许重新认领（自愈）
    PENDING --> REMOVED: 目录移除成功（含目录不存在）
    PENDING --> FAILED: 移除失败/控制器离线（记录原因）
    FAILED --> PENDING: 重试
    REMOVED --> [*]
```

**销毁执行序（设计）**：

0. **编排者保护**：`ACTIVE` 工作组内销毁 `@orchestrator` 的独立副本 → `INVALID_STATE` 拒绝（会话不关、清理状态不变）；与组共享副本「ACTIVE 组禁止销毁」同口径，避免「组仍活跃但编排者永久终态、`REMOVED` 不重建」。归档/删除后放行。
1. 路径校验（控制器工作目录作用域）；越界 → `WORKTREE_PATH_INVALID`，**不**改清理状态、**不**动成员状态。
2. 清理状态认领：`NONE`/`FAILED`/过期 `PENDING` → `PENDING` + `worktreeCleanupAttemptedAt=now`；认领失败（`REMOVED` 或租约内 `PENDING`）→ `skipped`。
3. **成员终态先行**（本期新增）：互斥内 CAS `CREATING/ACTIVE/FAILED → DESTROYED` + `destroyedAt`；已 `DESTROYED` 幂等跳过。
4. 停止会话（保留只读回看，等待停止回执以防命令倒序）。
5. 移除目录；成功 → `REMOVED`，失败 → `FAILED` + 原因。
6. 任一步失败不回滚成员终态（会话已停、目录意图已表达）；但 **0/1/2 步失败时成员状态保持不变**（未真正开始销毁）。

**可销毁口径（单一口径，评审修订）**：`cleanupRetryable = state != REMOVED && !(state == PENDING && 租约未过期)`，即 `NONE` + `FAILED` + **超租约 `PENDING`（中断遗留）** 均可销毁。该字段同时作为：

- Worktrees 页签「单个/批量销毁」按钮与确认数字的唯一依据；
- 归档/删除弹窗「待销毁数量」与默认勾选口径（`N == 0` 时不展示勾选）；
- 批量清理的候选过滤（租约内 `PENDING` 仍按 `skipped` 幂等跳过）。

租约常量服务端单一来源；前端不做时间比较。

**前端收敛（设计约束）**：仅当存在 `cleanupState=PENDING && cleanupRetryable=false` 的行时轮询；出现超时（`cleanupRetryable=true`）立即停止轮询并展示「可重试」。

### 5.4 汇总读模型：固定成本与最小响应

**查询形状**：

```mermaid
flowchart LR
    A[workgroupSummaries archived?] --> B[1. workgroups 查组<br/>actorFilter + 软删/状态过滤<br/>取得已鉴权 groupIds + tenantIds]
    B --> C[2. 成员计数聚合<br/>tenantId + groupIds + kind!=HUMAN]
    B --> D[3. 未读计数聚合<br/>tenantId + groupIds 内消息<br/>排除自己发送 + $lookup 已读]
    C --> E[组装 WorkgroupSummary]
    D --> E
```

**未读口径**（必须与 `Workgroup.unreadForHuman` 逐字一致）：`receiverSlugs` 含 `human` 或为空（广播）且 `senderSlug != 'human'` 且不存在 `(messageId, 'human')` 已读记录。

**多租户深度防御（评审补充）**：未读聚合绕过 `applyTenantScope` 插件，必须显式携带租户约束：

- 主 `$match`：`{ tenantId: { $in: 已鉴权组的 tenantId 集合 }, workgroupId: { $in: 已鉴权 groupIds }, $or: [ { receiverSlugs: 'human' }, { receiverSlugs: { $size: 0 } } ], senderSlug: { $ne: 'human' } }`；
- `$lookup`（`workgroupmessagereads`）子 pipeline：`$match: { $expr: { $and: [ { $eq: ['$messageId', '$$mid'] }, { $eq: ['$memberSlug', 'human'] } ] } }` + 显式 `tenantId` 等值约束 + `$limit 1`，命中既有 `unique(messageId, memberSlug)` 索引；
- 成员计数同理：`$match: { tenantId: { $in: tenantIds }, workgroupId: { $in: groupIds }, kind: { $ne: 'HUMAN' } }` + `$group: { _id: '$workgroupId', count: { $sum: 1 } }`，命中 `(workgroupId, state)` 之外的前缀 `workgroupId`。

**成本边界**：

- 数据库访问恒为 3 次，与组数无关；
- 响应大小为 `O(组数)`，不含成员数组与消息数组（对比现状的 `O(组数 × (成员 + 消息))`）；
- 空列表短路：无组时直接返回，不发起 2/3；
- 聚合查询的 `tenantId` 取自已鉴权组文档（不信任调用方输入）。

**前端迁移（全部刷新入口，评审补充）**：侧边栏活跃段与归档折叠段改用汇总查询，且以下**三处主动刷新**的目标一并迁移（否则会退化为等待 15s 轮询）：

| 刷新入口 | 现状 | 迁移后 |
|---|---|---|
| 归档 / 删除工作组成功 | 刷新全量列表查询 | 刷新 `workgroupSummaries`（活跃段 + 归档段） |
| 新建工作组成功 | 刷新全量列表查询（侧边栏立即出现新组） | 刷新 `workgroupSummaries` |
| 人类展开未读消息正文（记已读后收敛徽标） | 刷新全量列表查询 | 刷新 `workgroupSummaries`（或就地更新对应条目的 `unreadForHuman`） |

详情页继续使用单组查询（`workgroup(id)`）；`workgroups(archived)` 保留给旧客户端与全量装配场景。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|---|---|---|---|---|
| 投递耐用性归属 | 工作组自建「等 idle 再注入」内存等待 | 复用会话待发队列/纠偏 | **B** | A 重启即丢、形成第二套队列事实源；B 已有持久化、自愈、幂等与可见性 |
| `idling` 是否直注 | 绕过队列直接 `addMessage` | 统一入队后立即尝试派发 | **B** | 直注会破坏 FIFO、绕过在途门控与回滚锁；统一入队天然继承三条不变量（见 §5.1） |
| 默认投递方式 | 默认打断（现状） | 默认排队，显式打断 | **B** | 安全默认：补充信息不应腰斩工具调用；紧急语义需显式表达 |
| `connecting` 投递 | 入队等待（可能永无 `promptCompleted` 边沿） | 跳过、留收件箱 | **B** | 队列自动派发只挂 `idling && promptCompleted`；裸 `idling`（恢复完成）不自动派发，入队会停滞；与 PRD 一致 |
| 紧急打断的收敛实现 | 轮询 `Session.status` | 纠偏能力（cancel + idle 边沿 + 超时兜底） | **B** | 纠偏已把 cancel/超时/优先派发收敛为单一实现；轮询会引入时钟与频率问题 |
| 成员状态防线 | 仅进程内互斥 | 互斥 + 作用域 CAS | **B** | 单实例部署下互斥解决顺序，CAS 兜底跨实例与锁外残留；判定口径见上下文地图 §5.4 |
| 会话驱动迁移条件 | 仅 `{_id, state}` | 追加 `sessionId` | **B** | 会话是事实源，事件必须绑定其会话身份，否则重试场景必然误杀 |
| 重试复位是否清旧 `sessionId` | 保留旧 `sessionId` | 清空（激活时写入新值） | **B** | 消除「CREATING 期间 `sessionId` 指向旧会话」的歧义窗口，使旧会话迟到事件必然失配 |
| 销毁目录时成员终态 | 先删目录、失败再补偿 | 先收敛 `DESTROYED` | **B** | 终态先行保证「目录已删 ⇒ 不可继续」；补偿式无法覆盖进程中断 |
| `ACTIVE` 组销毁编排者副本 | 放行（强提示） | 拒绝（`INVALID_STATE`） | **B** | 编排者永久终态且 `REMOVED` 不重建，会让活跃组失去协调者；与组共享副本口径对齐 |
| 可销毁统计口径 | 仅 `NONE`/`FAILED` | `cleanupRetryable`（含超租约 `PENDING`） | **B** | 中断遗留的 `PENDING` 同样需要可清理入口，否则弹窗/批量入口会漏掉唯一剩余目录 |
| 列表读模型形态 | 既有 `workgroups` + 选择集裁剪 | 新 `workgroupSummaries` 类型 | **B** | 选择集裁剪把 DB 成本隐式绑定到查询形状；新类型由契约保证最小响应，codegen 静态可查 |
| 可重试判定位置 | 前端复制 2 分钟常量 | 服务端派生 `cleanupRetryable` | **B** | 常量单一来源；避免前端时钟与阈值漂移 |
| 投递结果是否回写消息 | 回写投递状态（新增状态机） | 仅记录发送期意图 `delivery` | **B** | 投递是 best-effort 且逐接收者不同，消息级状态机收益低、复杂度高 |
| MCP 是否透出 `delivery` | `messages_list`/`messages_unread` 同步透出 | 仅人类前端展示 | **B** | 不扩大 Agent 工具面；投递方式对 Agent 决策无增益，需要时再增量 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|---|---|---|
| 依赖 | 会话待发队列（持久化、idle 边沿派发、滞留自愈、在途门控、回滚锁、容量上限） | 只调服务入口，不直接写 `sessionqueuedprompts` |
| 依赖 | 工作区上下文还原（`resolveSessionWorkspaceByDoc` + `runWithWorkspace`） | 投递属后台/fire-and-forget，必须自还原上下文，避免 `actorFilter` 退化导致误判不可写 |
| 依赖 | 运行中纠偏（cancel 复用、30s/60s 超时、优先派发） | 紧急投递的唯一实现路径 |
| 依赖 | 会话状态事件 `session:status`（含 `statusSeq`） | 收敛判定与幂等依据 |
| 依赖 | 成员 renewed 恢复钩子（既有 `FAILED → ACTIVE`） | 必须与新互斥共用同一把锁 |
| 约束 | 单实例部署（进程内 `KeyedMutex`） | 多副本语义不在本期；CAS 仅作兜底 |
| 约束 | 消息不可变、未读口径、`@人类` 身份 | 零变更 |
| 约束 | 控制器命令顺序（`acp:stop` 先于 `git:worktree:remove`） | 沿用「等待停止回执」 |
| 约束 | 领域模型同步必须与方案同 PR | 见 `common-rules.md` Domain Model Sync |

## 7. 工程结构影响（模块级）

| 层 | 模块 | 影响类型 |
|---|---|---|
| 契约 | `contracts/workgroup.graphql` | 新增枚举/类型/查询/派生字段（3.1） |
| 契约 | MCP 工具定义（`agent-workgroup-member-tools`） | `message_send` 增 `delivery` |
| agent-api | 工作组服务（写入口、读模型） | 投递改为策略分派；新增汇总读模型 |
| agent-api | 投递策略模块（新增） | 状态 × 投递方式矩阵；按会话文档还原工作区上下文后统一调队列/纠偏入口 |
| agent-api | 成员状态迁移协调（互斥/作用域 CAS） | 全部迁移接入同一互斥与 `sessionId` 条件（含 `FAILED → CREATING`、`CREATING → FAILED`） |
| agent-api | Worktree 清理 | 成员终态先行；`cleanupRetryable` 派生与可销毁口径统一；编排者保护；租约过期日志 |
| agent-api | 提示词模板 | 成员投递方式纪律（默认排队、紧急才打断） |
| agent-web | 侧边栏工作组面板 | 迁移汇总查询；活跃段 + 归档段 |
| agent-web | 工作组 GraphQL 域文件/生成物 | 新增类型与查询（codegen） |
| agent-web | 三类列表刷新入口（归档/删除、新建工作组、已读收敛） | 刷新目标迁移到 `workgroupSummaries` |
| agent-web | 消息页签发送表单 | 投递方式选择与消息投递方式标记 |
| agent-web | Worktrees 页签 / 归档删除弹窗 | 「可重试」状态、停止无边界轮询、可销毁统计按 `cleanupRetryable` |
| 文档 | 领域模型（C0 / 50 / 02 / 索引 / D0） | 不变量、状态机、契约、跨上下文关系回写 |

## 8. 非功能需求

### 8.1 性能

| 场景 | 目标 |
|---|---|
| 侧边栏列表（20 组 / 每组 200 条消息） | 数据库访问 3 次；响应不含明细；p95 显著低于现状 |
| 消息投递 | 发送方返回不等待投递完成（保持 fire-and-forget）；单接收者入队为一次写 |
| 成员状态变更 | per-member 串行，不阻塞其它成员/其它组 |
| 汇总查询 | 空列表短路；成员计数与未读聚合均走索引前缀 `workgroupId` |

### 8.2 安全

- 不新增越权面：投递目标集合与列表查询沿用同一归属过滤与作用域插件。
- 聚合查询显式带租户/受权集合约束，避免绕过插件。
- 只读工作区写路径拦截、Worktree 路径作用域校验保持逐字不变。
- 日志不含消息正文、token、cookie；沿用 `REDACT_PATHS`。

### 8.3 可观测性

- 3.3 的事件表为最小集合；调度判决、跳过原因、CAS 冲突、租约过期、列表成本均可从结构化日志还原。
- 高频链路（逐消息投递）用 `info` 一次、高频细节用 `debug`；错误对象一律进 `err` 字段。
- 不新增 span 类型；投递判决可在既有请求/工具调用 span 下以属性记录（`workgroup.dispatch.mode`、`workgroup.dispatch.targets`）。

### 8.4 兼容与回滚

- 契约新增均为**追加式**：新枚举/新类型/新查询/新派生字段/可选入参；旧客户端不传 `delivery` 得到 `QUEUE`。
- 行为变更（默认不再打断）是本期核心目的；若需临时回退，可将投递策略矩阵的默认分支切回「直接注入 + cancel」，无需数据迁移。
- **行为收紧**：`ACTIVE` 组销毁编排者独立副本改为 `INVALID_STATE` 拒绝；属安全护栏，需在发布说明中明确（前置条件：先归档/删除）。
- 数据兼容：`workgroupmessages.delivery` 缺字段按 `QUEUE` 读取，无需回填迁移；`workgroupmembers` 无结构变更（`FAILED → CREATING` 清空旧 `sessionId` 仅影响中间态，不改变历史可追溯性口径——会话记录本身仍保留）。

## 9. 验收标准（评审门槛）

- [ ] PRD 已评审通过，且技术方案与 PRD 的行为口径逐条对齐（尤其 `connecting`/`disconnected`/`ended` 的「跳过」口径）。
- [ ] 契约评审通过：投递方式枚举/字段、汇总查询、`cleanupRetryable` 三处增量无歧义；MCP 仅 `message_send` 增参、读工具不变。
- [ ] 领域模型已同步（`C0-工作群组`、`50-会话与交互`、`02-上下文地图`、索引、`D0-渠道集成`），不变量与状态机与本文一致。
- [ ] 投递策略矩阵覆盖 `Session.status` **全部 6 态**（`creating` / `connecting` / `idling` / `running` / `disconnected` / `ended`），并明确 `requires_action` 为事件级标记而非状态。
- [ ] `idling` 路径确认「入队 + 立即尝试派发」，不与 FIFO、在途门控、回滚锁冲突。
- [ ] 跨上下文调用确认「按会话文档还原工作区上下文 + 以会话 `userId` 为归属主体」。
- [ ] 成员状态迁移表覆盖全部写入口（含 `FAILED → CREATING` 与 `CREATING → FAILED`），且不含「无 `sessionId` 的会话驱动迁移」。
- [ ] Worktree 销毁序确认「成员终态先行、越界不改状态、失败不回滚终态、`ACTIVE` 组编排者副本拒绝」。
- [ ] 可销毁统计/归档弹窗/批量入口统一以 `cleanupRetryable` 为单一口径（含超租约 `PENDING`）。
- [ ] 汇总读模型确认固定 3 次查询、租户深度防御（显式 `tenantId`）与未读口径逐字一致；三处列表刷新入口全部迁移。
- [ ] 非功能项（性能上界、安全边界、日志事件）获得确认。

## 10. 相关文档

- 关联 PRD：[[../../product/draft/20261213-workgroup-stability-hardening.md]]
- 关联契约：`contracts/workgroup.graphql`、`contracts/agent-session.graphql`、`contracts/observability.md`
- 领域模型：[[../../knowledges/domain/C0-工作群组/00-上下文概览.md]]、[[../../knowledges/domain/C0-工作群组/01-聚合与实体.md]]、[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]
- 前置方案：[[20261129-feat-workgroup-optimization.md]]、[[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]、[[20261212-feat-workgroup-worktree-modes.md]]、[[20261212-feat-workgroup-member-runtime-idle.md]]
- 规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]]
- Issue：[Deliay/z-agent-gear#763](https://github.com/Deliay/z-agent-gear/issues/763)
