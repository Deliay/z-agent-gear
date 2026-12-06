---
description: ACP 能力演进 Phase 2 提案——会话体验增强：多计划独立 SessionPlan 存储（plan_update/plan_removed 归一与收敛、刷新直读零历史依赖）、compaction/notice 事件链路与呈现口径、session/fork 会话编排、session/set_title 双向同步、systemPrompt 透传与 speed 配置分类的技术设计（不含实施步骤）
type: Permanent
---

# ACP 能力演进 Phase 2：会话体验增强 - 技术提案

**功能名称**: 会话体验增强（多计划、上下文压缩、通知、Fork 与标题/系统提示词）
**关联 PRD**: `docs/product/draft/20261205-acp-session-experience.md`
**关联 Issue**: Deliay/z-agent-gear#683
**技术提案版本**: v1.0
**创建日期**: 2026-12-05
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261205-acp-session-experience`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（**新增 SessionPlan 聚合**、多 Plan/Compaction/Notice 落地口径、标题双向同步、分叉与 systemPrompt、领域事件）、`50-会话与交互/01-聚合与实体.md`（**新增 SessionPlan**、Session +`forkedFromSessionId`/`systemPrompt`、AcpMessage type 与 upsert 键扩展、错误文案）、`30-控制器/00-上下文概览.md`（能力矩阵 21→23、`session.fork` 平台支持翻转）、`01-通用语言-术语表.md`（新术语）、`02-上下文地图.md`（systemPrompt 跨上下文复用口径）；`00-领域模型库-索引.md` 无文档增删不改。

> **本节点边界**：本提案只写技术设计（架构 / 契约 / 数据模型 / 机制 / 决策 / 非功能）。任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责；§3 契约设计为下游更新 `contracts/` 文件的唯一输入口径。

## 1. 概述

### 1.1 背景

Issue [#683](https://github.com/Deliay/z-agent-gear/issues/683)（Phase 2，总调研 #623，前置 #644 双栈协议适配层已合并）要求在四层全栈（`agent-controller` → `controller-api` → `agent-api` → `agent-web`）落地 ACP v2 七项会话体验能力：多计划（`plan_update` / `plan_removed`）、上下文压缩（`compaction_update` / `compaction_summary_chunk`）、系统通知（`notice`）、会话分叉（`session/fork`）、标题回写（`session/set_title`）、系统提示词（`session/new.systemPrompt`）与速度档位配置分类（`configOptions.category=speed`）。

现状（Phase 1 双栈一期）：v1 单一 `plan` 变体按「后到覆盖」渲染（`PlanCard` / `PlanFloatingCard` 各持一份解析，重复实现）；`plan_update` / `plan_removed` / `compaction_*` / `notice` 在 `AcpV2Adapter` 的 `IGNORED_PHASE2_UPDATES` 中**静默丢弃**，契约仅做前向容忍；`session/fork` 在能力矩阵中留位且平台支持为 `none`；`session/set_title`、`systemPrompt`、`speed` 零实现（SDK 2.12.0 均已有协议形态）。

### 1.2 目标

1. **计划状态独立存储**：v1 单计划与 v2 多计划折算为同一「按 `planId` 维护的计划集合」，以**独立 `SessionPlan` 聚合**持久化（`{sessionId, planId}` 唯一）；会话页刷新即直接显示当前计划，**不依赖历史会话数据加载**；历史 `plan` 消息数据**零迁移零处理**。
2. **系统事件链路落地**：`compaction_*` 与 `notice` 从静默丢弃升级为「解析 → 持久化 → 广播 → 专属呈现」，不落入原始 JSON、不污染助手消息。
3. **Fork 与标题双向同步全链路**：`session/fork` 复用会话启动编排生成独立可续聊的新会话（记录 `forkedFromSessionId`）；平台改名经 `session/set_title` best-effort 回写，失败不阻断。
4. **systemPrompt 与 speed 分类**：创建会话全链路支持可选 `systemPrompt`（能力门控透传，服务层可供工作流节点/工作组角色复用）；`speed` 分类配置项语义化呈现。
5. **冻结契约口径**：WS 事件 / GraphQL / OpenAPI / 错误码 / 鉴权边界一次性冻结，作为下游 `contracts/` 更新与实现的唯一输入；能力门控严格按 `initialize` 能力快照，ACP v1 与不支持的 Agent 零报错零回归。

### 1.3 范围

**在范围内**：
- ACP 载荷映射契约：`plan_update` / `plan_removed` / `compaction_update` / `compaction_summary_chunk` / `notice` / `session/fork` / `session/set_title` / `systemPrompt` / `configOptions.category=speed` 的 canonical 形态与能力声明口径（含 v1 客户端能力宣告）。
- `packages/agent-controller`：变体解析归一上行、`session/fork` / `session/set_title` RPC 封装、`systemPrompt` 透传、能力矩阵 21→23（`session.fork` 平台支持翻转）。
- `servers/controller-api`：计划状态独立存储（`SessionPlan` 按 `{sessionId, planId}` upsert / 移除删除，不入消息流）、压缩/通知归一持久化、`acp:fork` / `acp:set-title` 命令编排与结果收敛。
- `servers/agent-api`：`forkSession` / `updateSessionTitle` 能力、`CreateSessionInput.systemPrompt`、新会话记录（`forkedFromSessionId`）、`Session.plans` 读模型。
- `apps/agent-web`：多计划卡片与吸顶摘要（多计划切换、移除收敛）、压缩提示卡片、通知卡片、分叉入口、顶栏就地改名、新建会话「系统提示词」、`speed` 分组与图标文案。
- 领域模型同步与契约设计（`contracts/` 文件实际更新由下游实施）。

**不在范围内（本期不做）**：
- **游标分叉**（`ForkSessionRequest.cursorId` 按历史位置分叉）——仅整会话分叉，游标分叉待 Agent 侧游标能力稳定后另行立项。
- **`systemPrompt` 的 `override` 模式**——本期仅 `append`（`{}` 能力声明即支持 append；override 需 Agent 额外宣告与安全评估）。
- 原生 Subagent 树（`subagent_update`）、只读 Terminal 流（`terminal_*`）、`session_message*`、`prompt_suggestions_update`、`cursor_update` 等其余 Phase 2 变体——维持静默容忍。
- `usage_update` 用量卡片、计划历史版本/审计回看、通知免打扰设置。
- 工作流节点 / 工作组角色对 `systemPrompt` 的具体注入策略（本期仅打通字段与服务层入口，策略由各需求接入）。
- 任务拆解、测试矩阵、上线单、文件级改动清单（下游「实现方案」）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph 平台服务
        AAPI[agent-api<br/>forkSession / updateSessionTitle<br/>CreateSessionInput.systemPrompt]
        CAPI[controller-api<br/>acp-session-manager<br/>SessionPlan 存储 + 压缩/通知归一持久化<br/>acp:fork / acp:set-title 编排]
        MGDB[(MongoDB<br/>sessions / sessionplans / acpmessages)]
        RDS[(Redis<br/>session:command / session:message / session:status)]
    end
    subgraph 执行侧
        AG[agent-gear 控制器<br/>AcpSessionBridge + 双栈适配器]
        subgraph ACP[ACP Agent 进程]
            V1[AcpV1Adapter<br/>plan / compaction_* / notice<br/>session/fork · session/set_title]
            V2[AcpV2Adapter<br/>plan_update / plan_removed<br/>compaction_* / notice]
        end
    end
    WEB[agent-web<br/>多计划卡片·压缩卡片·通知卡片<br/>Fork 入口·改名·systemPrompt·speed 分组]
    WEB -->|GraphQL / SSE| AAPI
    AAPI -->|session:command acp:fork / acp:set-title| RDS
    RDS --> CAPI
    CAPI -->|Socket.IO acp:fork / acp:set-title| AG
    AG -->|stdio JSON-RPC| V1
    AG -->|stdio JSON-RPC| V2
    V2 -->|sessionUpdate 原始变体| AG
    AG -->|acp:message / acp:fork:result / acp:set-title:result| CAPI
    CAPI -->|upsert / delete| MGDB
    CAPI -->|session:message / session:status| RDS
    RDS -->|SSE plan:changed / plan:removed / message / title:changed| AAPI
```

### 2.2 技术栈

| 层级 | 技术选型 | 说明 |
|------|---------|------|
| 协议层 | `@agentclientprotocol/sdk@2.12.0`（v1 默认出口 + `unstable` + `experimental/v2`） | `plan_update`/`plan_removed`/`compaction_*`/`notice`/`session/fork`/`session/set_title`/`SystemPrompt`/`speed` 类别均已有 schema 形态；`fork`/`set_title` 属 UNSTABLE 面，适配器隔离 |
| 执行侧 | `packages/agent-controller`（Node.js / TypeScript） | 双栈适配器（#644）扩展：变体解析归一、RPC 封装、能力矩阵 |
| 平台服务 | `servers/controller-api` / `servers/agent-api`（Express + GraphQL + Mongoose） | 消息归一持久化与命令编排 / 会话服务与 GraphQL |
| 数据库 | MongoDB（`sessions` 扩展字段、`acpmessages` type 扩展） | 无新增集合 |
| 缓存/通道 | Redis Pub/Sub（`session:command` / `session:message` / `session:status`） | 复用既有通道，无新增常驻缓存 |
| 前端 | `apps/agent-web`（React 19 + TS + Vite + Tailwind v4） | 会话计划区（`Session.plans` 直读）、消息流分组渲染、能力门控 `useAgentCapabilities` |

### 2.3 模块划分

```mermaid
flowchart LR
    ADP[协议适配模块<br/>v1/v2 变体解析归一] -->|acp:message 原始变体| NORM[归一持久化模块<br/>controller-api<br/>SessionPlan / compaction / notice]
    NORM -->|upsert / delete| DB[(sessionplans / acpmessages)]
    NORM -->|session:message / session:plan| SSE[SSE 扇出模块<br/>agent-api]
    FORK[Fork 编排模块<br/>agent-api + controller-api] -->|acp:fork| ADP
    FORK -->|建档 forkedFromSessionId| DB
    TITLE[标题同步模块<br/>agent-api + controller-api] -->|acp:set-title| ADP
    SPT[systemPrompt 透传模块] -->|session/new / session/fork| ADP
    CAP[能力模块<br/>capabilities.ts 21→23] --> GATE{门控决策}
    GATE --> FORK
    GATE --> TITLE
    GATE --> SPT
    UI[前端呈现模块<br/>多计划/压缩/通知/速度分组] --> SSE
```

| 模块 | 职责 | 关键技术点 |
|------|------|-----------|
| 协议适配模块（agent-controller） | v1/v2 `sessionUpdate` 变体解析归一、`session/fork` / `session/set_title` RPC、`systemPrompt` 透传 | v1 `plan` 保真透传 + 归一元信息；`IGNORED_PHASE2_UPDATES` 收缩；UNSTABLE 面适配器隔离 |
| 归一持久化模块（controller-api） | 计划状态独立存储（`SessionPlan` upsert / 移除删除）、压缩快照 upsert、notice 追加落库 | `{sessionId, planId}` 唯一键、`compaction:{compactionId}` 稳定键、patch 语义合并、payload 白名单截断 |
| Fork 编排模块（agent-api + controller-api） | 分叉校验 → 新会话建档 → `acp:fork` 命令 → 启动收敛 | 复用 `acp:start` 编排与启动失败口径（删档 + `removed`） |
| 标题同步模块（agent-api + controller-api） | 平台改名 + best-effort 回写 + 归一化值收敛 | `session/set_title` 能力门控、失败 warn 不阻断、`title:changed` 防环幂等 |
| systemPrompt 透传模块 | 创建入参校验、能力门控、`session/new`（含 fork 入口）透传 | 仅 `append` 模式、纯文本单块、32K 字符上限 |
| 能力模块（agent-controller） | 能力矩阵 21→23（+`session.setTitle`、`session.systemPrompt`；`session.fork` 平台支持 `none`→`supported`） | v1 `sessionCapabilities.title/systemPrompt/fork` 与 v2 `capabilities.session.*` 声明归一 |
| 前端呈现模块（agent-web） | 多计划卡片/吸顶摘要、压缩卡片、通知卡片、Fork 入口、改名、systemPrompt 输入、speed 分组 | 消息分组器扩展、`useAgentCapabilities` 门控、语义状态色 |

## 3. API 契约设计

### 3.1 ACP 载荷映射契约（canonical 形态）

**协议形态基准**：SDK 2.12.0（v1 / v2 schema 同构，`fork`/`set_title`/`speed` 为 UNSTABLE 面）。

#### 3.1.1 计划（`plan` / `plan_update` / `plan_removed`）

| 协议变体 | 载荷要点 | 归一行为 |
|---|---|---|
| `plan`（v1 单计划） | `{ entries: PlanEntry[] }` | 映射为默认计划 `planId="default"` 的全量更新 |
| `plan_update` | `{ plan: PlanUpdateContent }`，`PlanUpdateContent = PlanItems{type:'items', planId, entries} \| PlanMarkdown{type:'markdown', planId, content, path?} \| 未知 type` | 按 `planId` 全量替换该计划状态 |
| `plan_removed` | `{ planId }` | 移除该计划；未知 `planId` 静默忽略 |

**计划归一状态（`SessionPlan` 文档，独立存储，不入消息流）**：

```json
{
  "sessionId": "会话 id",
  "planId": "default" | "<planId>",
  "planType": "items" | "markdown" | "unknown",
  "entries": [{ "content": "string", "priority": "high|medium|low", "status": "pending|in_progress|completed" }],
  "content": "markdown 全文",
  "path": "计划文件绝对路径（可空）",
  "raw": { "最近一次原始 SessionUpdate 保底（未知 type 必留）" }
}
```

- 唯一键：`{sessionId, planId}`（upsert）；`entries` 仅 `planType=items` 时存在，`content`/`path` 仅 `markdown` 时存在；`unknown` 型只留 `raw`。
- `plan_removed`：删除对应 `SessionPlan` 文档并广播 `plan:removed`（§3.4）；未知 `planId` 忽略。
- **历史数据零处理**：既有 `acpmessages` 中 `type='plan'` 的历史文档保持原样，**不迁移、不回填、不参与计划展示**；计划展示唯一来源为 `SessionPlan`。
- 既有消费方兼容：工作流 PR check-run 计划同步原经 `session:message` 中的 `plan` 消息取 `entries`，计划改走 `session:plan` 通道后由下游将消费源迁移到 `session:plan` / `SessionPlan` 读模型（v1/v2 语义不变），迁移完成前旧会话（无 `SessionPlan`）无计划输入属预期。

#### 3.1.2 上下文压缩（`compaction_update` / `compaction_summary_chunk`）

| 协议变体 | 载荷要点 | 归一行为 |
|---|---|---|
| `compaction_update` | `{ compactionId, status?, summary?, error? }`（v1 必带 `status`；v2 patch 语义） | 按 `compactionId` upsert 快照 |
| `compaction_summary_chunk` | `{ compactionId, content: ContentBlock }` | 首见创建 in_progress 快照；`content` 按序追加进 `summary` |

`AcpMessage`（type=`compaction`）canonical `content`：

```json
{
  "sessionUpdate": "compaction_update",
  "compactionId": "string",
  "status": "in_progress|completed|failed|cancelled|<unknown>",
  "summary": ["ContentBlock（已合并全部 chunk 的完整摘要）"],
  "error": "string（可空）",
  "raw": { "最近一次原始变体" }
}
```

- 稳定键：`messageId = "compaction:" + compactionId`；`metadata.compactionId`、`metadata.status`。
- **patch 语义**（v2 口径，v1 必带全量字段天然兼容）：字段缺省 = 保留原值；`null` = 清空（`status` 归位 `in_progress`）；具体值 = 替换。`summary` 替换为完整内容、`summary: []` 清空；chunk 追加按接收顺序合并。
- `status` 未知取值原样保留、前端降级展示为「未知状态」。

#### 3.1.3 系统通知（`notice`）

| 协议变体 | 载荷要点 | 归一行为 |
|---|---|---|
| `notice` | `{ severity, title, description? }`，`severity ∈ info\|warning\|error\|<unknown>` | 追加式落库 + 广播 |

`AcpMessage`（type=`notice`）canonical `content`：

```json
{
  "sessionUpdate": "notice",
  "severity": "info|warning|error|<unknown>",
  "title": "纯文本标题",
  "description": "纯文本说明（可空）",
  "raw": { "原始 SessionUpdate" }
}
```

- 追加式（每次通知独立一条）；`metadata.severity`；截断：`title` 200、`description` 2,000 字符（超限截断，防 payload 滥用）。
- 协议允许 Client 自行处置 notice（live event，不保证送达）；平台选择**持久化**以便刷新回看（不影响 Agent 侧契约）。

#### 3.1.4 会话分叉（`session/fork`，UNSTABLE）

- 请求：`{ sessionId: 源 ACP 会话 id, cwd, mcpServers, additionalDirectories?, systemPrompt? }`（`cursorId` 本期不发送）。
- 响应：`{ sessionId: 新 ACP 会话 id, modes?, configOptions? }`。
- 能力门控：v1 `sessionCapabilities.fork` / v2 `capabilities.session.fork`；Agent 不声明不得调用。
- 错误：`-32602` 参数非法、`-32002` 会话不存在等，映射为会话启动失败口径（§3.5）。

#### 3.1.5 标题回写（`session/set_title`，UNSTABLE）

- 请求：`{ sessionId, title }`；响应：`{ title: Agent 存储值 }`（Agent 可归一化：trim / 截断）。
- 能力门控：v1 `sessionCapabilities.title` / v2 `capabilities.session.title`。
- 错误：`-32602`（空/非法标题）、`-32002`（会话不存在）→ 仅记录告警，不回滚平台改名。

#### 3.1.6 系统提示词（`session/new.systemPrompt`）

- 形态：`{ mode: "append", content: [{ type: "text", text }] }`；仅 `append`、纯文本单块、非空。
- 能力门控：v1 `sessionCapabilities.systemPrompt` / v2 `capabilities.session.systemPrompt`（`{}` 即支持 append）；未声明不得携带，携带即有 Agent 拒绝创建风险。
- `session/fork` 载荷同形可选（本期默认不透传，见 §6 决策）。

#### 3.1.7 速度档位（`configOptions.category = "speed"`）

- `SessionConfigOptionCategory` 新增保留值 `speed`（UNSTABLE；`_` 前缀自定义类别规则不变）；`type` 可为 `select` 或 `boolean`。
- 平台类别白名单（契约 `agent-session-websocket.md` configOptions 口径）扩为 `mode / model / model_config / speed / thought_level / 其他`；未知类别归「其他」（现状容错不变）。

#### 3.1.8 客户端能力声明（收口条件）

v1 Agent 受协议约束「Client 未宣告则不发送」：v1 适配器 `initialize` 客户端能力扩展为 `plan: {}`、`session: { configOptions: { boolean: {} }, notices: {}, compaction: {} }`（SDK 2.12.0 `ClientCapabilities` 形状）；v2 适配器按 v2 schema 声明对应客户端能力（`notice` 在 v2 无需声明）。未宣告时 Agent 不会发送对应事件，零风险；宣告后旧 Agent 不发送亦无影响。

### 3.2 会话 WebSocket / Redis 事件契约（`contracts/agent-session-websocket.md` 增量）

| 通道 | 方向 | 增量口径 |
|---|---|---|
| `acp:message`（Controller→Server） | 上行 | **wire 形状不变**（`message` 为原始 SessionUpdate）；前向兼容清单收缩：`plan_update` / `plan_removed` 归一为 `SessionPlan` 状态（**不入消息流**）、`compaction_update` / `compaction_summary_chunk` / `notice` 解析持久化；`subagent_update` / `terminal_*` / `session_message*` / `usage_update` 等维持静默容忍 |
| `acp:fork`（Server→Controller） | 下行 | 新事件：`AcpStartPayload` 同构 + `forkFromSessionId`（源会话平台 id）；agent-gear 解析源 `externalSessionId` 后执行 `session/fork`（替代 `session/new`） |
| `acp:fork:result`（Controller→Server） | 上行 | 新事件：与 `acp:start:result` 同形状（`externalSessionId` / modes / configOptions / capabilities 等），`success=false` 附 `error` |
| `acp:set-title`（Server→Controller） | 下行 | 新事件：`{ sessionId, title }`，能力不支持时 controller-api 直接短路不下发 |
| `acp:set-title:result`（Controller→Server） | 上行 | 新事件：`{ sessionId, success, title?, error? }`；`title` 为 Agent 存储值（可与请求不同） |
| `session:command`（Redis） | agent-api→controller-api | 新增 `type:'acp:fork'`（新 `sessionId` + `sourceSessionId` + `acp:start` 同构装配载荷）、`type:'acp:set-title'`（`{sessionId, controllerId, title}`） |
| `session:status`（Redis） | controller-api→agent-api | 口径不变；set-title 结果归一化差异经附带 `title` 收敛（复用 `title:changed` 链路） |
| `session:message`（Redis） | 双向 | 载荷 = `AcpMessage`（新增 type `compaction` / `notice`）；**计划不再入消息流**（历史 `type='plan'` 文档不动不处理） |
| `session:plan`（Redis） | controller-api→agent-api | **新增通道**：`plan:upsert {sessionId, plan}` / `plan:remove {sessionId, planId}`（`SessionPlan` 状态变更，供 SSE 扇出与工作流 PR check-run 消费） |

### 3.3 GraphQL 契约（`contracts/agent-session.graphql` 增量）

```graphql
enum AcpMessageType {
  TEXT IMAGE TOOL_CALL TOOL_RESULT PLAN ERROR COMPACTION NOTICE   # +COMPACTION / +NOTICE（PLAN 仅历史文档兼容保留）
}

enum SessionPlanType { ITEMS MARKDOWN UNKNOWN }

type SessionPlanEntry {
  content: String!
  priority: String!    # high | medium | low
  status: String!      # pending | in_progress | completed
}

type SessionPlan {
  planId: ID!
  planType: SessionPlanType!
  entries: [SessionPlanEntry!]!   # planType=ITEMS 时非空
  content: String                 # planType=MARKDOWN 时为全文
  path: String
  updatedAt: DateTime!
}

type Session {
  # …既有字段…
  plans: [SessionPlan!]!         # 当前计划集合（刷新直读，不依赖历史消息）
  forkedFromSessionId: ID        # 分叉来源会话（可空）
  systemPrompt: String           # 创建时系统提示词快照（可空）
}

input CreateSessionInput {
  # …既有字段…
  systemPrompt: String           # 可选，trim 后 ≤ 32,000 字符，空串视为未填
}

input ForkSessionInput { sessionId: ID! }
type ForkSessionPayload { session: Session! }

input UpdateSessionTitleInput { sessionId: ID!, title: String! }   # title trim 后 1..200 字符
type UpdateSessionTitlePayload {
  session: Session!
  syncedToAgent: Boolean!        # 是否已下发 session/set_title（不支持/短路为 false）
}

extend type Mutation {
  forkSession(input: ForkSessionInput!): ForkSessionPayload!
  updateSessionTitle(input: UpdateSessionTitleInput!): UpdateSessionTitlePayload!
}
```

- `forkSession`：校验源会话归属可写、能力快照 `session.fork` 非 `unsupported`、源会话 `externalSessionId` 可用 → 创建新 `Session`（`status=creating`、`forkedFromSessionId=源`、继承 `cwd`/worktree/`controllerWorkspaceId`/MCP 装配/`modeId`/`modelId`、标题「分叉自 <源标题>」）→ 下发 `acp:fork`，异步返回新会话（启动收敛同 createSession：成功 `idling`，失败删档 + `removed` 事件）。
- `updateSessionTitle`：归属校验 → 写库即时生效 → 能力支持时 best-effort 下发 `acp:set-title`（`syncedToAgent` 记录是否下发）；Agent 归一化值经 `title:changed` 收敛展示；下发失败仅 warn 告警。
- `Session.agentCapabilities` / `features` 投影随能力矩阵 21→23 自动扩展，无独立字段变更。

### 3.4 OpenAPI / SSE 增量（`contracts/agent-session.openapi.yaml`）

| 事件 | 载荷 | 说明 |
|---|---|---|
| `plan:changed` | `{ sessionId, plan: SessionPlan }` | **新增**：计划新增/更新（`SessionPlan` 全量状态，前端原位替换） |
| `plan:removed` | `{ sessionId, planId }` | **新增**：计划移除（幂等，未知 `planId` 忽略） |
| `message` | `AcpMessage`（type 含 `compaction` / `notice`） | 现状事件，载荷扩展；**计划不走消息流** |
| `title:changed` | `{ sessionId, title }` | 现状不变（Agent 侧更新与 set-title 归一化收敛共用） |
| `history` | 最近 25 条 `AcpMessage` | 现状不变（含新 type，前端按 `content.sessionUpdate` 分派）；历史 `type='plan'` 文档不解析不渲染 |

- 会话页刷新时计划经 `Session.plans`（GraphQL，随 `GET_SESSION`）直读展示，**不依赖 `history` / `sessionMessages` 历史加载**。

### 3.5 错误码

| 错误码 / 文案 | 触发点 | 处理口径 |
|---|---|---|
| `FORK_UNSUPPORTED` | `forkSession` 时能力快照 `session.fork` 为 `unsupported` | GraphQL 错误，入口已隐藏，防御性拦截 |
| `FORK_SOURCE_UNAVAILABLE` | 源会话无 `externalSessionId`（从未成功启动/已删除） | GraphQL 错误，不建档 |
| `title must be 1-200 characters` | `updateSessionTitle` 空/超长（逐字文案） | GraphQL 校验错误 |
| `session/fork` Agent 侧失败（`-32602` / `-32002` / 超时） | agent-gear 上行 `acp:fork:result(success=false)` | 沿用启动失败口径：新会话文档删除 + `removed` 事件 + 前端提示；错误对象进 `err` 日志 |
| `session/set_title` Agent 侧失败（`-32602` / `-32002` / 超时） | `acp:set-title:result(success=false)` | **不阻断**平台改名；`warn` 告警（含 `err`），无用户弹窗 |
| `session/new` 拒绝 `systemPrompt`（Agent 侧错误） | 创建会话 | 沿用启动失败口径 + 明确原因透出，无半初始化残留 |
| `Session not found` | 一切会话写路径越权/缺失 | 现状逐字文案不变 |

### 3.6 鉴权与多租户边界

- `forkSession` / `updateSessionTitle`：`AuthContext.currentUser` 必填；读写一律 `actorFilter(userId)` + `applyTenantScope` + `applyWorkspaceScope`（全局只读工作区 `assertWritable` 拦截生效），他人会话统一 `Session not found`。
- fork 新会话归属继承源会话（`userId`/`tenantId`/`workspaceId`/`controllerWorkspaceId`），复用 createSession 装配约束（控制器在线、云电脑 RUNNING、MCP endpoint 签发，失败删会话）。
- `AcpMessage` 无租户字段不变：一切消息读写先做会话归属校验。
- `systemPrompt`、`title`、notice/摘要文本为用户/Agent 双向输入：纯文本呈现、长度截断、不进日志明文（`systemPrompt` 内容列入日志脱敏红线，仅记长度）。

## 4. 数据模型

### 4.1 数据库（MongoDB / Mongoose）

#### sessionplans（SessionPlan）— 新增聚合

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `sessionId` | ObjectId → Session | 必填 | 所属会话 |
| `planId` | String | 必填 | 计划标识（v1 单计划恒 `default`） |
| `planType` | String | 默认 items | items / markdown / unknown |
| `entries` | 子文档[] | 默认 [] | `{content, priority, status}`（planType=items） |
| `content` / `path` | String | 可空 | markdown 型计划全文 / 计划文件路径 |
| `raw` | Mixed | 可空 | 最近一次原始 SessionUpdate 保底（未知 type 必留） |

- 唯一索引：`{sessionId, planId}`；时间戳 `updatedAt` 供前端排序。
- **写方唯一 controller-api**（`plan_update` upsert / `plan_removed` 删除）；agent-api 只读（`Session.plans`）。
- **历史数据零处理**：既有 `acpmessages` 的 `type='plan'` 文档保持原样，不迁移不回填不展示（历史数据不用处理）。
- 无 TTL，随会话生命周期（会话删除时级联清理对齐既有会话删除口径）。

#### sessions（Session）— 扩展

| 字段 | 类型 | 必填/默认 | 说明 |
|---|---|---|---|
| `forkedFromSessionId` | ObjectId → Session | 可空，默认 null | 分叉来源会话；新稀疏索引 `{forkedFromSessionId: 1}` |
| `systemPrompt` | String | 可空 | 创建时系统提示词快照（≤32,000 字符）；服务层入参（工作流节点/工作组角色复用同一入口） |

- controller-api 镜像模型**不加**这两个字段（fork 编排经命令载荷传递，镜像无此读需）。
- 向后兼容：存量文档无需回填；稀疏索引按既有迁移口径新增（对齐云存储 `forkedFromStorageId` 先例）。

#### acpmessages（AcpMessage）— 扩展

| 变更 | 说明 |
|---|---|
| `type` 枚举 + `compaction` / `notice` | 现值 `text / image / tool_call / tool_result / plan / error` 不变（`plan` 仅历史文档兼容保留，**不再新增写入**）；契约枚举口径一并补 `permission_request` 缺口以对齐（口径陷阱消除） |
| `messageId` 稳定键语义扩展 | `compaction:{compactionId}` 复用既有 `{sessionId, messageId}` upsert 索引；notice 追加式不设稳定键；计划**不走** AcpMessage（见 SessionPlan） |
| `metadata` | `compactionId` / `status` / `severity` 便于查询与前端分派 |

- 索引不变（`{sessionId, createdAt}`、`{sessionId, messageId}`）；无迁移硬依赖（枚举放宽向后兼容，历史数据零处理）。

### 4.2 缓存（Redis）

| 键 / 通道 | 用途 | TTL |
|---|---|---|
| `session:command` | 新增 `acp:fork` / `acp:set-title` 命令类型 | —（Pub/Sub） |
| `session:plan` | 新增计划状态变更通道（`plan:upsert` / `plan:remove`），SSE 扇出与工作流 PR check-run 消费 | —（Pub/Sub） |
| `session:{id}:acpSessionId` | fork 时解析源 `externalSessionId`（未命中回落 Mongo） | 86400（现状不变） |
| `session:message` / `session:status` | 新增 type（compaction/notice）的分发载体 | —（Pub/Sub） |

无新增常驻缓存；set-title 结果经 `session:status` 收敛，不新增结果键。

## 5. 核心机制设计（技术实现方案 · 仅设计，不含实施步骤）

### 5.1 计划独立存储与收敛

```mermaid
flowchart TD
    IN[acp:message 原始 SessionUpdate] --> C{变体}
    C -- plan v1 --> N1[planId=default 全量更新]
    C -- plan_update --> N2{plan.type}
    N2 -- items --> U[upsert SessionPlan<br/>sessionId+planId 唯一<br/>entries 全量替换]
    N2 -- markdown --> U2[upsert SessionPlan<br/>content/path 替换]
    N2 -- 未知 type --> U3[upsert 仅留 raw<br/>planType=unknown]
    C -- plan_removed --> D{planId 已存在?}
    D -- 是 --> DEL[删除 SessionPlan 文档<br/>广播 plan:removed]
    D -- 否 --> IGN[静默忽略]
    U --> SSE2[session:plan 广播 plan:upsert]
    U2 --> SSE2
    U3 --> SSE2
    N1 --> SSE2
    SSE2 --> WEB[会话页计划区原位更新]
    DEL --> WEB2[计划卡片平滑收敛]
```

- **独立存储**：计划状态唯一存储为 `SessionPlan` 聚合（`{sessionId, planId}` 唯一），**不写入消息流**（`acpmessages` 不再新增 `plan` 文档）；会话页刷新经 `Session.plans` 直读展示当前计划集合，**不依赖 `history` / 历史消息分页加载**。
- **历史数据零处理**：既有 `type='plan'` 历史消息保持原样——不迁移、不回填、不解析、不渲染（历史数据不用处理）；计划展示唯一来源为 `SessionPlan`。
- **收敛语义**：每个 `planId` 恰一条 `SessionPlan`（upsert 原位替换，`updatedAt` 排序）；`plan_removed` 删文档 + `plan:removed` 广播，实时与刷新一致；前端计划卡片与吸顶摘要统一读 `SessionPlan`，消除双份解析。
- **消费方迁移**：工作流 PR check-run 计划同步的消费源由 `session:message` 中的 `plan` 消息迁移至 `session:plan` 通道 / `SessionPlan` 读模型（语义不变，迁移由下游实现承接）。

### 5.2 上下文压缩合并语义

| 输入 | 行为 |
|---|---|
| `compaction_update` 首见 `compactionId` | 创建快照（`status` 缺省 `in_progress`），定格时间位置 |
| 后续 `compaction_update` | patch：缺省保留 / `null` 清空（`status` 归位 `in_progress`）/ 值替换；`summary` 整体替换 |
| `compaction_summary_chunk` | `content` 按序追加进 `summary` 数组；首见 `compactionId` 隐式创建 in_progress 快照 |
| `status` 终态（completed / failed / cancelled） | 快照定格；后续同 id 更新仍允许（协议为 upsert 语义） |

- 上限防御：`summary` 累计超限（blocks ≤ 20 且总量 16 KiB，对齐能力快照截断风格）截断保尾部并标注；`error` 2,000 字符截断。
- 前端呈现：`in_progress` → 进行中提示卡片（可随 patch 更新）；终态 → 分割线式卡片定格于首次出现位置，展开读 `summary`。

### 5.3 系统通知呈现

- 追加式一条一卡；`severity` 语义色映射：`info`→信息蓝、`warning`→琥珀、`error`→危险红（语义 Token，禁止硬编码色值）；未知级别降级 `info` 样式。
- 不进入助手消息渲染分支（消息分组器独立 `notice` 类），刷新后随 `history` 回放。

### 5.4 会话分叉编排

```mermaid
sequenceDiagram
    actor U as 用户
    participant F as agent-web
    participant A as agent-api
    participant C as controller-api
    participant G as agent-gear（新会话 Bridge）
    participant AG as Agent

    U->>F: 点击「分叉会话」
    F->>A: forkSession(sessionId)
    A->>A: 归属/可写校验 + session.fork 门控 + 源 externalSessionId 可用性
    A->>A: 创建新 Session（creating，forkedFromSessionId，继承 cwd/worktree/MCP/模式/模型）
    A->>C: session:command acp:fork（新 sessionId + sourceSessionId）
    C->>C: 解析源 externalSessionId（Redis → Mongo 回落）
    C->>G: acp:fork（acp:start 同构 + forkFromExternalSessionId）
    G->>AG: initialize（能力快照 23 项）
    G->>AG: session/fork { sessionId: 源, cwd, mcpServers, additionalDirectories }
    AG-->>G: { sessionId: 新, modes?, configOptions? }
    G-->>C: acp:fork:result（acp:start:result 同形状）
    C->>C: 写库（externalSessionId/modes/configOptions/agentCapabilities）+ Redis 缓存
    C-->>A: session:status idling
    A-->>F: ForkSessionPayload { session }
    F->>F: 跳转新会话（展示「分叉自 <源标题>」）
```

- **桥接同构**：`session/fork` 在**新会话专属 bridge**（新拉起 ACP 进程）上执行，替代 `session/new`——与 `acp:resume`（同进程 `session/resume` 复活旧会话）完全同构，Agent 依其本地会话存储识别源会话，新会话随后常驻服务 prompt。
- **失败口径**：`session/fork` 报错/超时 → `acp:fork:result(success=false)` → 沿用启动失败语义（新会话文档删除 + `removed` 事件），前端 toast 明确原因，**无残留会话记录**。
- **隔离不变量**：分叉后两会话独立演进（消息、状态、归档互不影响）；源会话全程只读引用。

### 5.5 标题双向同步与防环

```mermaid
sequenceDiagram
    actor U as 用户
    participant F as agent-web
    participant A as agent-api
    participant C as controller-api
    participant AG as Agent

    U->>F: 顶栏改名保存
    F->>A: updateSessionTitle(sessionId, title)
    A->>A: trim/长度校验（1..200）+ 写库
    A->>C: session:command acp:set-title（best-effort）
    A-->>F: UpdateSessionTitlePayload { session, syncedToAgent }
    alt Agent 支持 session/set_title
        C->>AG: session/set_title { sessionId, title }
        AG-->>C: { title: Agent 存储值 }
        C->>C: 归一化值 ≠ 请求值 → 写库
        C-->>F: session:status(title) → SSE title:changed
    else 失败 / 超时 / 不支持
        C->>C: warn 告警（err 入日志），不回滚
    end
```

- **防环**：Agent 侧 `session_info_update` → `title:changed` 链路现状不变（同值幂等不写库）；`set_title` 回执收敛同样按「变更才写库/推送」幂等，两个方向不会互相触发循环。
- **权威口径**：改名成功后以 Agent 存储值为展示准绳（Agent 可 trim/截断）；Agent 不支持时平台值即准绳。
- **门控**：能力快照 `session.title` 缺失/`unsupported` 时 controller-api 短路不下发（`syncedToAgent=false`），无 RPC、无告警。

### 5.6 systemPrompt 门控与透传

- **入参**：`CreateSessionInput.systemPrompt`（纯文本，trim 后 ≤32,000 字符，空串视为未填）→ 归一 `{ mode: 'append', content: [{ type: 'text', text }] }`。
- **门控**：仅当会话目标 Agent 能力声明 `session.systemPrompt` 时随 `session/new` 下发；未声明则忽略并 `debug` 记录（前端按服务探测能力快照隐藏输入项，双保险）。
- **拒绝处理**：Agent 对 `systemPrompt` 返回错误（模式/内容不支持）→ 创建失败走启动失败口径，错误原因透出，无半初始化会话。
- **复用面**：`SessionService.create` 内部入参统一支持（工作流节点会话、工作组角色会话走同一入口），快照落 `Session.systemPrompt` 供回看；`session/fork` 默认不透传（分叉继承 Agent 侧上下文，避免双重注入）。

### 5.7 能力门控矩阵

| FeatureId（21→23 新增/变更） | v1 声明 | v2 声明 | 门控点 | 不支持行为 |
|---|---|---|---|---|
| `session.fork`（平台支持 `none`→`supported`） | `sessionCapabilities.fork` | `capabilities.session.fork` | 顶栏/菜单入口、`forkSession` 防御校验 | 入口隐藏/置灰 + tooltip |
| `session.setTitle`（新增） | `sessionCapabilities.title` | `capabilities.session.title` | `acp:set-title` 下发决策 | 仅平台改名（`syncedToAgent=false`） |
| `session.systemPrompt`（新增） | `sessionCapabilities.systemPrompt` | `capabilities.session.systemPrompt` | 新建表单输入项、`session/new` 透传 | 隐藏输入、不透传 |

- 前端沿用 `useAgentCapabilities.isBlocked()` 标准模式（「有快照 + 明确 unsupported 才拦截」）；缺快照旧会话不新增入口、不误禁存量功能。
- 多计划/压缩/通知为**接收面**，无 FeatureId；接收侧门控靠客户端能力宣告（§3.1.8），Agent 未声明发送即协议违规（无需平台侧防御）。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| 决策 | 选项 A | 选项 B | 最终选择 | 原因 |
|------|--------|--------|---------|------|
| Fork 编排 | 新会话专属 bridge 上执行 `session/fork`（同构 `acp:resume`） | 源会话连接同步 RPC + requestId 回执后建档 | **A** | 复用 start/resume 编排与启动失败口径；B 引入同步往返等待与 fork 产物进程归属问题 |
| 计划持久化 | **独立 `SessionPlan` 聚合**（`{sessionId, planId}` 唯一，不入消息流） | `AcpMessage` 稳定键 upsert / 追加式 + 前端 last-wins | **A** | 刷新直读计划不依赖历史消息加载、历史数据零迁移零处理、增删改一致且消息量有界 |
| 计划归一层 | controller-api 持久化层归一 | agent-controller 适配层重写变体 | **A** | wire 保持原始 SessionUpdate（前向兼容口径不变），消费方迁移面收敛在服务端 |
| 计划移除 | 删 `SessionPlan` + `plan:removed` 广播 | 墓碑消息留痕 | **A** | 平滑收敛、刷新一致；历史留痕由日志/审计承担 |
| notice 处置 | 持久化 AcpMessage | 仅实时广播不落库 | **A** | Issue 要求持久化/广播且刷新可回看；协议允许 Client 自行处置 |
| compaction 存储 | 快照 upsert + patch 合并 | 逐事件落库、前端合并 | **A** | 刷新一致、摘要直接可读、时间位置稳定 |
| systemPrompt 模式 | 仅 `append` | `append` + `override` | **A** | override 需 Agent 额外宣告与安全评估，本期不开放（PRD 约束一致） |
| 标题回写 | best-effort 异步 + 归一化收敛 | 同步阻塞改名 | **A** | 失败不阻断平台改名（Issue 要求） |
| fork 与 systemPrompt | fork 默认不透传 systemPrompt | fork 继承源会话 systemPrompt | **A** | 分叉继承 Agent 侧上下文，双重注入语义不明；留待后续按需开放 |

### 6.2 依赖与约束

| 类型 | 内容 | 说明 |
|------|------|------|
| 依赖 | Phase 1 双栈适配层（#644） | 协商器/适配器/能力矩阵扩展点已就绪 |
| 依赖 | `@agentclientprotocol/sdk@2.12.0` | `fork`/`set_title`/`speed` 为 UNSTABLE 面，随 SDK 升级需回归；版本钉死由版本测试锚定 |
| 约束 | `acp:message` wire 形状不变 | 归一仅发生在持久化层 |
| 约束 | ACP v1 零回归 | v1 `plan` 既有消费方（工作流 check-run）行为逐字不变 |
| 约束 | 契约先行 | `contracts/` 更新以 §3 为唯一输入；前端 GraphQL Codegen（L1）与 `tsc -b` 红线 |
| 约束 | payload 不可信 | title/notice/summary/systemPrompt 一律白名单 + 截断（对齐 controller-api 既有防护） |

## 7. 非功能需求

### 7.1 性能

- 计划独立存储按 `{sessionId, planId}` upsert、压缩按稳定键 upsert，长会话消息量有界（每计划/每压缩恰一条）；notice 为低频事件，追加式无膨胀风险。
- 会话页刷新计划经 `Session.plans` 单次直读，免去历史消息加载与扫描；实时链路复用既有 50ms chunk debounce 与 `messageId` upsert，不新增轮询；SSE 新增事件仅 `plan:changed` / `plan:removed`。
- 上限防御一览：`plan entries` 100 条 / content 500 字符（现状口径）、`summary` 20 blocks / 16 KiB、notice `title`/`description` 200/2,000、`systemPrompt` 32,000、标题 200。

### 7.2 安全

- fork/改名严格会话归属校验（`actorFilter` + 双作用域插件），越权统一 `Session not found`；fork 新会话归属继承源会话，杜绝跨租户上下文携带。
- `systemPrompt` 内容不入日志明文（仅记长度），标题/通知/摘要纯文本渲染 + 截断，防注入。
- `session/fork` / `session/set_title` 为 UNSTABLE RPC：调用面收敛在适配器模块，参数白名单构造，Agent 返回值不信任（长度/形状截断归一）。

### 7.3 可观测性

- 结构化日志（contracts/observability.md 口径）：fork 编排全链路 `sessionId`/`sourceSessionId`/`controllerId` 字段；`session/fork` 失败 `error` + `err` 字段；`acp:set-title` 失败 `warn` + `err`（不阻断的唯一告警面）。
- 高频通道不开逐条 span（压缩 chunk/计划高频更新按批次记条数）；连接生命周期（`acp:fork` 启动）单 span。
- `syncedToAgent` 入 GraphQL 出参，作为标题同步可观测口径。

## 8. 项目结构（模块落位）

```text
packages/agent-controller/src/
├── acp/
│   ├── adapters/            # v1/v2 变体解析归一、session/fork · session/set_title RPC、systemPrompt 透传
│   └── capabilities.ts      # 能力矩阵 21 → 23（session.setTitle / session.systemPrompt；session.fork 平台支持翻转）
└── socketio-client.ts       # acp:fork / acp:set-title 事件接线
servers/controller-api/src/
└── services/                # acp-session-manager：SessionPlan 状态存储（upsert/删除）、压缩/notice 归一持久化、acp:fork / acp:set-title 编排
servers/agent-api/src/
├── services/                # session：forkSession / updateSessionTitle / systemPrompt 入参、Session.plans 读模型
└── models/                  # session：forkedFromSessionId / systemPrompt；sessionplan 只读
apps/agent-web/src/
├── components/session/      # 多计划卡片与吸顶摘要、压缩卡片、通知卡片、Fork 入口、顶栏改名、systemPrompt 输入、speed 分组
└── graphql/                 # forkSession / updateSessionTitle / CREATE_SESSION.systemPrompt
contracts/                   # agent-session-websocket.md / agent-session.graphql / agent-session.openapi.yaml（下游按 §3 更新）
docs/knowledges/domain/      # 领域模型同步（本节点已改）
```

> 文件级改动清单与任务拆解由下游「实现方案」节点负责，此处仅模块落位。

## 9. 测试策略（设计维度）

采用 TDD 红-绿-重构（common-rules）；**详细测试矩阵与用例清单由下游「实现方案」（QA 角色）负责**，本节点冻结覆盖维度：

| 维度 | 覆盖要点 |
|---|---|
| 能力门控 | `session.fork/setTitle/systemPrompt` v1/v2 声明判定等价；23 项快照归一；缺快照放行；`session.fork` 平台支持翻转 |
| 多计划 | `SessionPlan` upsert/删除（v1 `plan`→`default` 映射、`plan_update` items/markdown/未知 type、`plan_removed` 与未知 `planId` 忽略）、高频更新一致性、`plan:changed`/`plan:removed` 幂等、刷新直读 `Session.plans`、历史 `plan` 消息零迁移零处理 |
| 压缩/通知 | patch 三态（缺省/null/值）、chunk 有序合并、首见隐式创建、终态定格；notice 三级别 + 未知级别降级、截断防御 |
| Fork | 编排全链路（门控→建档→`session/fork`→收敛）、失败删档无残留、越权源会话拒绝、分叉后两会话隔离、v1/不支持隐藏入口 |
| 标题同步 | 改名→回写→归一化收敛、失败不阻断（warn 唯一告警）、`session_info_update`/`set_title` 双向防环幂等 |
| systemPrompt | 门控透传、Agent 拒绝→启动失败、超长/空串校验、不支持静默忽略 |
| speed 分类 | 分组/图标/文案渲染、切换反馈与失败回读、未知类别归「其他」 |
| 零回归 | ACP v1 与不支持 Agent 行为逐字一致；工作流 check-run 计划同步消费源迁移后语义不变；SSE `history` 回放含新 type |

方法组合沿用「真实握手 + fake agent 协议字节流 + 全链路 stub」三层覆盖（Test Pitfalls）：fake v2 agent 扩展 `plan_update`/`plan_removed`/`compaction_*`/`notice` 字节流与 `session/fork`/`session/set_title` 应答变体（含失败/归一化/超时）。

## 10. 验收标准

- [ ] 多计划增删改在实时流与刷新后一致（计划经 `Session.plans` 刷新直读，不依赖历史消息加载；历史 `plan` 消息零迁移零处理），`plan_removed` 平滑收敛；v1 单计划会话展示口径统一。
- [ ] `compaction_*` 与 `notice` 在对话流准确呈现（状态/摘要/严重级别），不落入原始 JSON、不污染助手消息。
- [ ] `session/fork` 生成独立可续聊的新会话（记录 `forkedFromSessionId`），失败无残留；不支持的 Agent 入口隐藏。
- [ ] `updateSessionTitle` 全链路生效：平台即时改名、支持的 Agent 同步收敛、失败仅告警不阻断。
- [ ] `systemPrompt` 全链路生效（能力门控透传、拒绝明确报错）；`speed` 分类语义化呈现与切换生效。
- [ ] 能力门控严格按 `initialize` 能力快照；ACP v1 与不支持的 Agent 零报错、零回归（含工作流 check-run 计划同步消费源迁移语义不变）。
- [ ] 新增事件解析、GraphQL Mutation/鉴权、前端组件（多计划/压缩/通知/Fork/Speed）具备 TDD 单元与集成测试（矩阵由下游细化）。
- [ ] `contracts/` 与 `docs/knowledges/domain/` 同步更新（契约文件由下游按 §3 冻结口径落地，领域模型已在本节点同步）。
- [ ] 技术方案评审通过。

## 11. 相关文档

- 关联 PRD：`docs/product/draft/20261205-acp-session-experience.md`
- 关联 Issue：[#683](https://github.com/Deliay/z-agent-gear/issues/683)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）
- 关联 Contract（下游更新输入口径）：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/agent-session.openapi.yaml`
- 开发规范：`docs/engineering/common-rules.md`、`backend-rules.md`、`frontend-rules.md`、`ui-ux-standards.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/proposals/20261021-feat-acp-protocol-enhancement.md`（能力快照/门控）、双栈 Phase 1（Issue #644）、`docs/engineering/proposals/20261204-feat-acp-providers-gateway.md`（同路线 Phase 2）
