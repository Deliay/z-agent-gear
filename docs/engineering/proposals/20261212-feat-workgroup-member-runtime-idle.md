---
description: Workgroup 优化（#761）技术方案——成员运行态读模型、非预期空闲检测与三层催促闭环、编排者 members_list 观测工具与提示词纪律
type: Permanent
---

# Workgroup 优化（成员运行态 · 非预期空闲催促闭环）- 技术提案

**功能名称**: Workgroup 优化（workgroup 优化五期 · 运行态与催促闭环）
**关联 PRD**: [[../../product/draft/20261212-workgroup-member-runtime-idle.md]]
**技术提案版本**: v1.0
**创建日期**: 2026-12-12
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261212-workgroup-member-runtime-idle`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`、`docs/knowledges/domain/D0-渠道集成/01-聚合与实体.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本文档同步更新；会话上下文因「读时 join、零写路径」而无字段变更）

> 本文档为 [Issue #761](https://github.com/Deliay/z-agent-gear/issues/761) 的技术方案，承接 [[../../product/draft/20261212-workgroup-member-runtime-idle.md]]，是 [[20261128-feat-workgroup.md]]（一期）、[[20261129-feat-workgroup-optimization.md]]（#614）、[[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648）、[[20261201-feat-workgroup-optimization.md]]（#686）设计的增量迭代。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

## 1. 概述

### 1.1 背景

工作组当前的「成员可见性」只有成员状态（`CREATING / ACTIVE / FAILED / DESTROYED`），与成员会话的真实运行态（`running / idling / connecting / disconnected / ended`）**完全脱耦**：

1. **读模型缺运行态**：`WorkgroupMember` 只持久化 `state` 与成员自我申报的 `statusSubject / statusDescription / statusUpdatedAt`（后者连契约都未透出）。前端 `WORKGROUP_MEMBER_STATE_MATRIX` 把 `ACTIVE` 一律映射为「工作中」，成员会话 `idling` / `disconnected` 时界面依旧绿色。
2. **无停滞判定与推进**：`workgroup-member-status-sync` 只响应 `session:status` 的 `ended / removed`（→ `FAILED`），**`idling` 不产生任何处置**。成员回合结束未汇报即静默停摆，无人知晓。
3. **编排者无观测面也无唤醒源**：`agent-workgroup-orchestrator-tools` 仅有 `role_create / role_destroy / harness_list / harness_options`，**没有成员运行态查询**；成员静默停下不产生消息，编排者自身也在 `idling`，不会被任何事件唤醒。
4. **人类无快捷介入**：只能通过消息页手写消息或点开会话页操作，无法一键催促。

```mermaid
flowchart LR
    subgraph 现状
        E[session:status idling<br/>promptCompleted=true] -->|无监听处置| N[静默停摆]
        M[WorkgroupMember.state=ACTIVE] -->|前端恒映射| U[界面恒显示「工作中」]
        N --> O[编排者 idling<br/>无观测工具 → 无人唤醒]
        U --> H[人需逐个点开会话发现]
    end
```

### 1.2 目标

1. **运行态读模型**：`WorkgroupMember` 契约透出 `sessionStatus` / `lastSessionActivityAt` / `statusUpdatedAt` / `idleNudgedAt` / `idleStalled`，前端按运行态矩阵渲染「执行中 / 空闲中（时长）/ 连接中 / 断连 / 已结束 / 异常」，并在空闲 / 停滞行提供「催促继续」。
2. **非预期停滞检测与三层闭环**：事件驱动（`session:status` 的 `idling && promptCompleted` 边沿）→ 防抖 → 抑制判定 → 「未汇报」判定 → 原子计数 CAS → 分层动作（第 1 次自动催促成员 / 第 2 次唤醒编排者并升级到人 / 达上限后只标记不再自动动作）。次数上限跨实例、跨重启生效。
3. **编排者观测与纪律**：新增 `members_list` 工具（仅 `@orchestrator`）返回全班运行态；`workgroup-prompts.ts` 补齐成员汇报纪律、编排者告警处置纪律与两类系统通知文案模板。

### 1.3 范围

**在范围**：

- `contracts/workgroup.graphql`：`WorkgroupMember` 5 个只读字段 + `nudgeWorkgroupMember(id, memberId, note)` mutation。
- `contracts/notification.graphql`：`NotificationCategory.WORKGROUP_INTERVENTION`（升级到人的偏好类别）与 `workgroup.idle.escalated` 事件类型（信封 `data` 增 `workgroupId`）。
- agent-api：成员运行态读时 join、停滞检测器（含抑制 / 防抖 / 未汇报判定 / CAS 计数 / 分层动作）、人类催促 mutation、`members_list` 工具、提示词纪律与通知文案、通知事件投递。
- agent-web：状态矩阵运行态条目、Dashboard 成员行运行态与已空闲时长、催促继续入口与备注输入、Graph 拓扑节点运行态、通知偏好「工作组干预」文案。
- 领域模型：`C0-工作群组`、`D0-渠道集成`、`02-上下文地图`、索引描述同步。

**不在范围**：

- 断连（`disconnected`）自动恢复 / 自动重启 / 自动 resume（本期只透出与人工处置）。
- 会话页手动「停止」与「系统主动打断」的区分（受抑制窗口与次数上限约束，不做信号追溯）。
- 常驻定时扫描 / 停滞历史报表 / 跨工作组全局停滞看板。
- 新增通知渠道（只复用既有 Web Push / Webhook / 通知偏好机制）。
- 工作流节点会话的 idle 中断重试（`services/workflow/orchestrator.ts` 既有链路零改动）。
- 消息不可变、未读判定、「先停后发」调度语义与 `senderSlug` 身份模型的变更（系统提醒不落群消息）。

## 2. 技术架构

### 2.1 系统架构图

```mermaid
flowchart TB
    subgraph agent-web
        SM[status-matrix.ts<br/>运行态矩阵 + 停滞/断连/异常词表]
        DASH[WorkgroupDashboardTab<br/>成员行运行态 + 已空闲时长 + 催促]
        GRAPH[WorkgroupGraphTab<br/>节点运行态着色]
        PREF[通知偏好<br/>「工作组干预」开关]
    end
    subgraph agent-api
        GQL[GraphQL workgroup.graphql<br/>运行态字段 + nudgeWorkgroupMember]
        RUNTIME[member-runtime.ts<br/>运行态读时 join（Session.status + 最新消息）]
        SVC[WorkgroupService<br/>nudgeMember / listMemberRuntime]
        DET[member-idle-detector.ts<br/>防抖 + 抑制 + 未汇报判定 + CAS 分层动作]
        SYNC[member-status-sync.ts<br/>ended/removed → FAILED（不变）]
        TOOLS[orchestrator-tools.ts<br/>members_list]
        PROMPT[workgroup-prompts.ts<br/>汇报纪律 / 告警处置 / 通知文案]
        NOTI[NotificationEventPublisher<br/>workgroup.idle.escalated]
    end
    subgraph controller-api / agent-gear
        CM[acp-session-manager<br/>running→idling（promptCompleted）]
        CS[session:command<br/>acp:cancel / acp:start]
    end
    REDIS[(Redis pub/sub<br/>session:status / session:message)]

    DASH & GRAPH & PREF --> GQL
    GQL --> RUNTIME --> MDB[(MongoDB<br/>sessions / acpmessages / workgroupmembers)]
    GQL --> SVC
    CM --> REDIS --> DET
    DET --> SVC
    DET --> PROMPT
    DET --> NOTI
    SVC --> PROMPT
    SVC --> CS
    TOOLS --> SVC
    NOTI --> OUTBOX[(NotificationOutbox<br/>→ Web Push / Webhook)]
```

### 2.2 技术栈

- **契约**：GraphQL（`contracts/*.graphql` 单一事实来源；手写 schema 与契约逐字比对的防漂移测试）。
- **后端**：Node.js + Express + GraphQL + Mongoose（MongoDB）；Redis pub/sub（`session:status` / `session:message` / `session:command`）；进程内 `KeyedMutex`。
- **前端**：React + TypeScript + Vite（agent-web）+ Apollo Client（5s 轮询，`notifyOnNetworkStatusChange: false`）。
- **工具面**：平台 MCP（`agent-workgroup-orchestrator-tools`，JSON-RPC over `handleWorkgroupMcpRequest`）。
- **通知**：既有 NotificationOutbox + worker + 偏好/免打扰/在线抑制，不新增通道。
- **观测**：pino 结构化日志（口径见 `contracts/observability.md`）。

### 2.3 模块划分

| 模块 | 职责 | 本次变更性质 |
|---|---|---|
| `contracts/workgroup.graphql` | 工作组读写契约 | 增量：成员 5 字段 + 1 mutation |
| `contracts/notification.graphql` | 通知类别枚举 | 增量：1 个类别 + 事件类型注释 |
| agent-api `services/workgroup/member-runtime.ts` | 成员运行态读时 join（批量） | 新增模块 |
| agent-api `services/workgroup/member-idle-detector.ts` | 非预期停滞检测与分层动作 | 新增模块 |
| agent-api `services/workgroup/service.ts` | 读模型装配、`nudgeMember`、`listMemberRuntime`、计数复位挂钩 | 增量 |
| agent-api `services/workgroup/orchestrator-tools.ts` | 编排者工具面 | 增量：`members_list` |
| agent-api `services/workgroup/workgroup-prompts.ts` | 提示词与系统文案单一来源 | 增量：纪律段 + 2 个文案模板 |
| agent-api `models/workgroup-member.ts` | 成员聚合 | 增量：3 个停滞字段（零迁移） |
| agent-api `services/notification/*` | 通知事件与类别 | 增量：事件类型 + 类别 + 时效窗口 |
| agent-api `graphql/{schemas,resolvers}/workgroup.ts` | 契约映射 | 增量：字段透出 + mutation |
| agent-web `lib/status-matrix.ts` | 状态词表唯一来源 | 增量：运行态矩阵 |
| agent-web `components/workgroup/*` | Dashboard / Graph | 增量：运行态渲染 + 催促入口 |

## 3. API 契约设计

### 3.1 GraphQL 契约增量（`contracts/workgroup.graphql`）

```graphql
type WorkgroupMember {
  # 既有字段不变
  # 自我申报状态更新时间（status_update 写入；null = 从未申报）
  statusUpdatedAt: String
  # 成员会话当前运行态 = Session.status 镜像：
  # running / idling / connecting / disconnected / ended；
  # 无会话（HUMAN）、会话行缺失为 null
  sessionStatus: String
  # 成员会话最后活动时间（该会话最近一条消息时间；无会话/无消息为 null）
  lastSessionActivityAt: String
  # 本停滞周期最近一次系统自动动作（催促成员 / 唤醒编排者）时间；null = 未自动动作
  idleNudgedAt: String
  # 是否「停滞」：本停滞周期自动动作已达上限，且会话仍为空闲
  idleStalled: Boolean!
}

extend type Mutation {
  # 人类一键催促：以 @人类 身份向目标成员发送催促消息并复位其停滞周期。
  # 目标须为本组成员且 state=ACTIVE、sessionStatus=idling；HUMAN / 已销毁 / 已归档 / 已删除拒绝。
  # 复用 sendWorkgroupMessage 的落库与「先停后发」调度（消息不可变、未读语义不变）。
  nudgeWorkgroupMember(id: ID!, memberId: ID!, note: String): WorkgroupMessage!
}
```

**语义要点**

- `sessionStatus` 是**计算字段**（读时 join），不是持久化字段：唯一事实源仍是 `Session.status`，与 `WorkgroupWorktree.sessionStatus`（#648 已存在）同源同口径。
- `idleStalled` 由服务端按 `idleNudgeCount >= IDLE_NUDGE_CAP && sessionStatus === 'idling'` 计算，**上限常量不下发前端**，避免前后端双口径。
- 已空闲时长由前端用 `now - lastSessionActivityAt` 就地推导（秒级本地计时），不新增服务端字段。
- `nudgeWorkgroupMember` 返回落库后的 `WorkgroupMessage`（与 `sendWorkgroupMessage` 同形），前端据此刷新消息页签与未读。

### 3.2 事件与错误码

**内部事件（Redis / 进程内）**

| 通道 | 方向 | 本次用法 |
|---|---|---|
| `session:status`（`idling` + `promptCompleted === true`） | controller-api → agent-api | 停滞检测的触发边沿（经 `SessionService.onSessionStatus` 多监听通道） |
| `session:status`（`running` / `ended` / `removed` / `disconnected`） | controller-api → agent-api | 状态快照收敛：用于防抖后的二次核验与计数复位边界 |
| `session:message` | agent-api → controller-api | 催促 / 告警文案经既有 `sessionService.addMessage` 注入 |
| `session:command {acp:cancel}` | agent-api → controller-api | 成员催促走既有「先停后发」（复用 `dispatchMessage`），**编排者告警不 cancel** |
| `notification:dispatch` | agent-api → worker | 升级到人的通知事件（既有出站链路） |

**新增通知事件**

| 项 | 取值 |
|---|---|
| `eventType` | `workgroup.idle.escalated`（`NOTIFICATION_EVENT_TYPES` 增键） |
| `category` | `WORKGROUP_INTERVENTION` |
| `eventId` | `workgroup-idle:<memberId>:<idleNudgedAt 毫秒值>`（同一停滞周期幂等，重复入队被 Outbox 唯一索引去重） |
| `deepLink` | `{frontendUrl}/workgroups/{workgroupId}` |
| `data` | 增可选 `workgroupId`、`memberSlug` |

**错误码（零新增 code，复用既有 `WorkgroupError`）**

| 入口 | 场景 | code / 文案 |
|---|---|---|
| `nudgeWorkgroupMember` | 入参缺失 / `note` 超长 | `INVALID_PARAMS` |
| `nudgeWorkgroupMember` | 工作组已归档 / 已删除 | `INVALID_STATE` |
| `nudgeWorkgroupMember` | 目标为 `HUMAN` / 已销毁 / 成员行不存在 | `INVALID_STATE` / `NOT_FOUND` |
| `nudgeWorkgroupMember` | 成员非 `ACTIVE` 或会话非 `idling` | `INVALID_STATE`（提示「成员不在空闲态」） |
| `nudgeWorkgroupMember` | 目标不属于该工作组 | `NOT_FOUND`（不泄露存在性） |
| `members_list` | 无 `WorkgroupScope` / 非 `@orchestrator` | `SCOPE_REQUIRED` / `FORBIDDEN` |

MCP 工具错误信封保持既有约定：`isError: true` + `content[0].text = JSON.stringify({code, message})`。GraphQL resolver 继续经 `wrap()` 逐字透传 `WorkgroupError` 文案。

### 3.3 MCP 工具契约增量（`agent-workgroup-orchestrator-tools`）

```jsonc
{
  "name": "members_list",
  "description": "查询全组成员运行态与进展（仅 @orchestrator）：成员状态、会话运行态、最后活动时间、自我申报状态与停滞标记",
  "inputSchema": { "type": "object", "properties": {}, "additionalProperties": false }
}
```

返回（`content[0].text` 为 JSON）：

```jsonc
{
  "group": { "id": "...", "name": "…", "status": "ACTIVE" },
  "members": [
    {
      "slug": "reviewer",
      "kind": "MEMBER",
      "subject": "代码评审",
      "state": "ACTIVE",                 // CREATING / ACTIVE / FAILED / DESTROYED
      "sessionStatus": "idling",         // running / idling / connecting / disconnected / ended / null
      "lastSessionActivityAt": "2026-12-12T08:00:00.000Z",
      "statusSubject": "已完成初评",
      "statusDescription": "等待补充测试用例",
      "statusUpdatedAt": "2026-12-12T07:58:00.000Z",
      "idleNudgedAt": null,
      "idleStalled": false,
      "failReason": null
    }
  ]
}
```

- 仅 `@orchestrator` 可调（沿用 `requireOrchestratorScope`：`memberSlug !== 'orchestrator'` → `FORBIDDEN`，无 scope → `SCOPE_REQUIRED`）。
- 数据与 Dashboard 同源（同一读模型装配函数），不含消息正文 / 会话正文，只含运行态元数据。
- 编排者处置仍走既有 `message_send` / `role_destroy`，**不新增催促类工具**（避免工具面与人工入口重复）。

### 3.4 变更语义

| 入口 | 现状 | 本方案 |
|---|---|---|
| `workgroup` / `workgroups` 查询 | 成员仅 `state` + 申报状态 | 追加 5 个只读运行态字段（`members` 已内嵌，不新增查询） |
| `nudgeWorkgroupMember` | 不存在 | 新增：人类一键催促（落消息 + 复位停滞周期） |
| `agent-workgroup-orchestrator-tools` | 4 个工具 | + `members_list` |
| `member-status-sync` | `ended/removed → FAILED` | 零变更（`disconnected` 仍不升级 FAILED） |
| 工作流 idle 中断重试 | `onSessionIdled` 单槽位 | 零变更（工作组接入 `onSessionStatus` 多监听，不抢槽位） |

### 3.5 鉴权与多租户边界

- **GraphQL**：`nudgeWorkgroupMember` 经 `workgroupService.loadGroup(userId, id)` 收敛到 `applyWorkspaceScope` + `actorFilter` 可见集；目标成员按 `{workgroupId, _id}` 读取，跨组 `memberId` 一律 `NOT_FOUND`。全局只读工作区沿用既有 `global workspace is read-only` 拦截（`assertWritable`）。
- **MCP**：`members_list` 的 `workgroupId` 只来自**平台签发的 scoped token payload**（`WorkgroupScope`），不接受入参覆盖；仍走 `assertMemberScope` 二次校验成员归属。
- **检测器**：无外部调用方，但每步写入必须以三元一致性为前提——`session.workgroupInstanceId === member.workgroupId`、`member.sessionId === session._id`、`member.state === 'ACTIVE'`；不满足即跳过，杜绝跨组写入。
- **通知**：事件 `userId` 取工作组创建人（既有 `workgroups.userId` 口径），`tenantId/workspaceId` 取工作组快照；只携带成员标识与运行态摘要，不含会话正文。

## 4. 数据模型

### 4.1 数据库设计

**`workgroupmembers` 新增 3 个停滞字段（零迁移、零回填）**：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `idleNudgeCount` | Number | 0 | 本停滞周期系统自动动作次数（0..`IDLE_NUDGE_CAP`，达上限不再自增） |
| `idleNudgedAt` | Date | null | 本周期最近一次自动动作时间（催促成员 / 唤醒编排者） |
| `idleSuppressedUntil` | Date | null | 预期空闲抑制截止：系统或人工主动注入后在该时刻前不判定停滞 |

存量文档缺字段时读取按 `0` / `null` 处理（Mongoose 缺省值），无需迁移脚本；索引零变更（均按 `_id` / `workgroupId` 读写）。

**读模型计算字段（非持久化）**：

| 字段 | 来源 |
|---|---|
| `sessionStatus` | `sessions.status`（`_id in member.sessionId`） |
| `lastSessionActivityAt` | `acpmessages` 中该会话 `MAX(createdAt)`（`{sessionId:1, createdAt:1}` 既有索引） |
| `idleStalled` | `idleNudgeCount >= 2 && sessionStatus === 'idling'` |
| `statusUpdatedAt` / `idleNudgedAt` | 成员文档既有 / 新增字段 |

**停滞周期（成员级状态机，非持久化枚举，由字段组合表达）**：

```mermaid
stateDiagram-v2
    [*] --> 正常: idleNudgeCount=0
    正常 --> 已催促一次: 第 1 次非预期空闲（CAS +1，注入温和催促）
    已催促一次 --> 已告警编排者: 第 2 次非预期空闲（CAS +1，唤醒编排者 + 升级到人）
    已告警编排者 --> 停滞上限: idleNudgeCount=CAP（不再自动动作）
    停滞上限 --> 正常: 成员汇报 / 人工催促 / 编排者介入 / 会话恢复（计数复位）
    已催促一次 --> 正常: 成员汇报 / 人工介入
```

### 4.2 缓存设计

**零新增缓存键**。计数与抑制标记落在成员文档（而非 Redis / 进程内存），原因见 §6 D2 / D6：

- 上限必须跨实例与跨重启生效，Redis TTL 过期会静默放行；
- 抑制标记由「发消息落库链路」写入、由「状态事件链路」读取，两条链路可能落在不同部署实例，进程内 Map 不可见；
- 成本可接受：一次空闲边沿至多 1 次 CAS + 1~2 次渲染注入，远低于消息调度频次。

既有 Redis 通道（`session:status` / `session:message` / `session:command` / `notification:dispatch`）语义零变更。

## 5. 核心流程设计

> 本节只描述核心流程与关键设计点；任务拆解、用例矩阵与文件级改动由下游「实现方案」节点展开。

### 5.1 流程 A：非预期停滞检测与分层动作

```mermaid
sequenceDiagram
    participant C as controller-api
    participant R as Redis session:status
    participant D as member-idle-detector
    participant DB as MongoDB
    participant S as SessionService
    participant W as WorkgroupService
    participant P as workgroup-prompts
    participant N as NotificationEventPublisher

    C->>R: idling（promptCompleted=true, statusSeq）
    R-->>D: onSessionStatus(event)
    D->>D: 过滤 idle 边沿 + 防抖 8s（同会话去重）
    D->>DB: 读取 Session / Member / Workgroup
    alt 不满足条件（非 ACTIVE / HUMAN / 已归档 / 抑制窗口内 / 已非 idling）
        D->>D: 跳过并 debug 日志（含 skip 原因）
    else 满足基础条件
        D->>DB: 未汇报判定：本回合开始后是否有 status_update / message_send
        alt 已汇报
            D->>DB: CAS 复位 idleNudgeCount=0
        else 未汇报
            D->>DB: CAS findOneAndUpdate(idleNudgeCount < CAP 且不在抑制窗口, $inc +1, $set idleNudgedAt / idleSuppressedUntil)
            alt CAS 失败（另一实例已动作 / 已达上限）
                D->>D: 跳过
            else 新计数 = 1
                D->>P: buildContinueNudge
                D->>S: addMessage(成员会话, 温和催促)
            else 新计数 = 2
                D->>P: buildIdleAlertNotice
                D->>S: addMessage(编排者会话, 停滞告警)（不 cancel）
                D->>N: enqueue(workgroup.idle.escalated, WORKGROUP_INTERVENTION)
            end
        end
    end
```

**判定条件（全部满足才动作）**

1. 事件为 `status === 'idling' && promptCompleted === true`（真实回合结束；`bareIdling` 不参与）。
2. `member.kind !== 'HUMAN'`、`member.slug !== 'orchestrator'`、`member.state === 'ACTIVE'`、`member.sessionId === event.sessionId`。
3. 工作组 `status === 'ACTIVE' && archivedAt == null && deletedAt == null`。
4. 未处于抑制窗口：`idleSuppressedUntil == null || idleSuppressedUntil <= now`。
5. 防抖后二次核验：会话仍为 `idling` 且 `statusSeq` 未前进（回合未重启）。
6. **未汇报**：`member.statusUpdatedAt < 回合开始时间` 且无 `senderSlug = member.slug` 的群消息晚于回合开始时间（回合开始 = 该会话最近一条 `direction='input'` 消息时间）。

**分层动作**

| 新计数 | 动作 | 抑制窗口 | 说明 |
|---|---|---|---|
| 1 | 向成员会话注入温和催促文案 | 写 `+90s` | 成员继续工作；若成员已声明受阻，文案本身要求其再次声明，避免「催促即误判」 |
| 2 | 向编排者会话注入停滞告警（附成员摘要）+ 入队升级到人的通知 | 写 `+90s` | 编排者据此 `members_list` 核对后处置；本周期不再自动动作 |
| 已满 | 无 | — | `idleStalled=true` 供界面标记；人工介入后复位 |

### 5.2 流程 B：人工一键催促

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as WorkgroupService
    participant DB as MongoDB
    participant S as SessionService
    participant C as controller-api

    U->>W: 成员行「催促继续」（可选备注）
    W->>A: nudgeWorkgroupMember(id, memberId, note)
    A->>DB: loadGroup（可见性）+ 成员 + Session 状态校验
    alt 非 ACTIVE / 非 idling / 已归档 / HUMAN
        A-->>W: WorkgroupError(INVALID_STATE / NOT_FOUND) → 逐字文案
    else 可催促
        A->>DB: WorkgroupMessage.create(senderSlug='human', receivers=[slug], 缺省 slug/subject/description)
        A->>A: dispatchMessage（先 cancelGeneration 再 addMessage）
        A->>DB: 复位 idleNudgeCount=0、idleNudgedAt=null、idleSuppressedUntil=now+90s
        A-->>W: WorkgroupMessage（刷新消息页签 / 未读 / 成员行）
    end
    C-->>S: 成员重新进入 running
```

### 5.3 流程 C：运行态读模型装配

```mermaid
sequenceDiagram
    participant Q as GraphQL workgroup / members_list
    participant S as WorkgroupService
    participant M as member-runtime
    participant DB as MongoDB

    Q->>S: get / listViews / listMemberRuntime
    S->>DB: workgroupmembers（一次）
    S->>M: mapRuntime(members)
    M->>DB: sessions.find({_id in sessionIds}).select(status)（一次批量）
    M->>DB: acpmessages.aggregate(match sessionId in … group max(createdAt))（一次批量）
    M-->>S: sessionStatus / lastSessionActivityAt / idleStalled
    S-->>Q: 成员列表（含运行态）
```

> 每请求固定 **2 次批量查询**（与成员数无关），不做逐成员 N+1。

### 5.4 关键设计点

1. **多监听通道而非单槽位**：停滞检测必须使用 `SessionService.onSessionStatus`（多订阅者 `Set`）。既有 `onSessionIdled` 是**单回调槽位**且已被工作流编排器占用，工作组若复用它会把工作流中断重试顶掉（D3）。
2. **抑制窗口写在成员行**：`dispatchMessage`（先停后发）、人工催促、会话恢复提示注入后统一写 `idleSuppressedUntil`，使「自己制造的空闲」不会立刻被自己判为停滞；该标记跨实例可见（D6）。
3. **「未汇报」用可观测时间戳组合判定**：回合开始 = 最近一条 input 消息时间；汇报 = `statusUpdatedAt` 或该成员发出的群消息时间。零新增写路径、零新增字段即可判定；边界口径写进领域模型「口径陷阱」。
4. **单调 CAS 保证唯一动作**：`findOneAndUpdate({_id, state:'ACTIVE', idleNudgeCount: {$lt: CAP}, $or:[{idleSuppressedUntil:null},{idleSuppressedUntil:{$lte:now}}]}, {$inc:{idleNudgeCount:1}, $set:{...}})` 是唯一生效点——多实例各跑防抖也只会有一次注入、一次通知。
5. **编排者告警只注入不打断**：告警注入使用 `addMessage`（不经 `cancelGeneration`），避免把编排者在途的推理打断；成员催促走既有「先停后发」语义，与会话页「停止」同源（D7）。
6. **告警可送达性分级**：编排者会话 `idling → 注入即唤醒`；`running → 仅注入排队`；`disconnected / ended / 会话缺失 → 跳过注入 + warn 日志`，但升级到人的通知照常入队（保证「编排者不可用」时人仍被通知）。
7. **复位时机收敛**：`updateStatus`（成员自报）、成员 `sendMessage`、人工催促、编排者消息投递（`dispatchMessage` 目标含该成员）、恢复钩子 CAS `FAILED→ACTIVE` 五处统一复位 `idleNudgeCount=0 / idleNudgedAt=null`，避免「一次即满」与「永不复位」两个极端。
8. **断连不催**：`disconnected` 的会话无法接收注入，自动催促必然失败——本方案只透出 + 升级给人（D11）。
9. **提示词单一来源**：成员汇报纪律、编排者告警处置纪律与两类注入文案全部收口 `workgroup-prompts.ts`，由既有 `buildOrchestratorPrompt / buildMemberPrompt` 组装，不复制到服务层。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 备选 | 裁决理由 |
|---|---|---|---|
| D1 | `sessionStatus` / `lastSessionActivityAt` 为**读时 join 计算字段** | 在成员行持久化运行态快照 | 唯一事实源是 `Session.status`；持久化需新增写路径且会与 `statusSeq` 事件序漂移（重启丢事件即长期不一致）。读时 join 与 `WorkgroupWorktree.sessionStatus`（#648）同源先例，零迁移 |
| D2 | 停滞计数落 `workgroupmembers`（DB CAS） | Redis 计数 / 进程内 Map | 上限必须跨实例、跨重启有效；Redis TTL 过期会静默放行形成无限催促，进程内 Map 在多副本下各算一遍 |
| D3 | 检测挂 `onSessionStatus` 多监听 | 复用 `onSessionIdled` 单槽位 | 该槽位已被工作流编排器独占，复用会顶掉 `IDLED` 中断重试（既有能力回归） |
| D4 | 「未汇报」用 input 消息时间 + 汇报时间戳组合判定 | 新增轮次序号 / 新增 heartbeat 字段 | 零新写路径、零新字段即可判定，语义可测；接口面最小 |
| D5 | 三层力度：1 次催成员、2 次催编排者并升级到人、之后只标记 | 每次都同时催成员与编排者 | 同时双写会互相打断（编排者催促又触发一次成员注入）；分层符合「兜底必须配升级路径」规范 |
| D6 | 抑制标记写成员行 | 进程内 Map / Redis 短键 | 派发链路与状态事件链路可能落在不同实例；成员行是唯一跨实例可靠载体 |
| D7 | 系统告警注入不 `cancelGeneration`；成员催促沿用「先停后发」 | 统一都 cancel / 都不 cancel | 告警的目的不是抢占编排者，而是排队提醒；成员催促需要立即脱离当前停滞回合，复用既有调度语义 |
| D8 | 人类催促新增薄 mutation，内部复用 `sendMessage` | 前端拼一条 `sendWorkgroupMessage` | 一键催促需要服务端权威校验（仅 `idling`、成员归属、复位计数）；复用落库链路保证消息不可变/未读/可追溯 |
| D9 | 升级到人走通知中心新类别 | 以系统身份发群消息给 `@人类` | `senderSlug` 只能是真实成员，系统冒充会污染身份模型；通知中心已有偏好/免打扰/深链能力 |
| D10 | 一键催促仅对 `idling` 开放 | 允许对 `running` 也催促 | 对运行中成员催促等价于「先停后发」打断，风险高于收益；需要打断时用户可显式去消息页发送 |
| D11 | `disconnected` 不进入自动催促 | 断连也催 / 断连自动 resume | 断连会话无法接收注入，催促必然无效；自动恢复属会话生命周期的独立议题（PRD 明确不在范围） |

### 6.2 依赖与约束

- **依赖**：`session:status` 的 `idleEdge` 语义（controller-api `handlePromptComplete` / `handleSessionState('idle')` → `promptCompleted: true`）；`SessionService.onSessionStatus / addMessage / cancelGeneration`；`WorkgroupService.dispatchMessage` 的「先停后发」；`WorkgroupScope` 平台 MCP 装配；NotificationOutbox + 偏好/免打扰链路；`keyed-mutex`。
- **约束**：不改消息不可变、未读判定与调度语义；不改 `senderSlug` 身份模型；不改成员失效（`ended/removed → FAILED`）与手动「继续」口径；不改工作流 idle 中断重试；不新增常驻扫描器；自动动作上限恒为 2（常量单一来源）。
- **契约优先级**：`contracts/*.graphql` 为唯一事实来源，手写 schema 必须逐字同步并由防漂移测试兜底；`idleStalled` 上限常量只存在于服务端。

## 7. 非功能需求

### 7.1 性能

- **读路径**：每次工作组读取固定 **2 次批量查询**（`sessions` + `acpmessages` 聚合），与成员数无关；`acpmessages` 复用既有 `{sessionId:1, createdAt:1}` 索引；`sessions` 按 `_id in` 命中主键。列表页（左侧）仅多 2 次批量查询，不做逐组放大。
- **写路径**：一次非预期空闲至多 1 次 CAS + 1~2 次 `addMessage`；`updateStatus` / `sendMessage` 的复位为既有写入的附加 `$set`，不增加往返。
- **检测**：事件驱动 + 单次 8s 防抖定时器（`unref`），无轮询、无全表扫描；空闲成员再多也只产生与其边沿次数成正比的写。
- **前端**：已空闲时长本地计时（不额外请求）；沿用 5s 轮询且 `notifyOnNetworkStatusChange: false`，不产生加载闪烁。

### 7.2 安全

- 权限面零扩张：`nudgeWorkgroupMember` 继承工作组可见性 + 全局只读工作区拦截；`members_list` 继承 `@orchestrator` 作用域。
- 检测器每步写前做三元一致性校验（会话→成员→工作组），无外部入参，杜绝越权与跨组写入。
- 运行态字段只含元数据（slug / 状态 / 时间戳 / 申报文案），**不含会话正文、工具输出、密钥**；通知信封入站即脱敏（既有规范）。
- 前端隐藏入口不作为安全边界：服务端对已销毁 / 已归档 / 非空闲成员一律拒绝催促。

### 7.3 可观测性

- pino 结构化日志（口径 `contracts/observability.md`），事件字段统一 `event`：`workgroup-idle-detected`、`workgroup-idle-skipped`（带 `reason`：`suppressed / reported / not-idling / state / archived / capped`）、`workgroup-idle-nudged`、`workgroup-idle-escalated`、`workgroup-idle-alert-undeliverable`、`workgroup-member-nudge`、`workgroup-idle-counter-reset`。
- 注入失败 / 编排者不可用 / 通知入队失败均 `warn` + `err` 字段（best-effort 不抛），保证「检测成功但推进失败」可排障。
- 排障锚点：成员 `idleNudgeCount → idleNudgedAt → idleSuppressedUntil` 生命周期 + 会话 `statusSeq` 时间线；复用既有 `session:status` 事件，不新增指标埋点。

## 8. 受影响模块（项目结构）

```
contracts/                          # workgroup.graphql / notification.graphql 契约增量
servers/agent-api/src/
├── models/workgroup-member.ts      # 3 个停滞字段（零迁移）
├── graphql/{schemas,resolvers}/    # 运行态字段透出 + nudgeWorkgroupMember
└── services/workgroup/
    ├── member-runtime.ts           # 新增：运行态读时 join
    ├── member-idle-detector.ts     # 新增：检测 + 分层动作 + 计数复位入口
    ├── service.ts                  # nudgeMember / listMemberRuntime / 读模型装配 / 复位挂钩
    ├── orchestrator-tools.ts       # members_list
    ├── workgroup-prompts.ts        # 汇报纪律 + 告警处置 + 注入文案
    └── member-status-sync.ts       # 语义不变
servers/agent-api/src/services/notification/   # 事件类型 + 类别 + 时效窗口
apps/agent-web/src/
├── lib/status-matrix.ts            # 运行态矩阵（唯一词表来源）
├── graphql/workgroup.ts            # 字段与 mutation 文档
└── components/workgroup/           # Dashboard 运行态 + 催促入口 + Graph 着色
docs/knowledges/domain/             # 领域模型同步（见头部「领域模型影响」）
```

## 9. 测试策略

按 TDD 红-绿-重构组织（行为清单与用例矩阵由下游「实现方案」展开），分层策略：

- **单测（Vitest，agent-api）**：停滞判定矩阵（抑制 / 已汇报 / 非 idling / 非 ACTIVE / HUMAN / 编排者 / 归档 / 已达上限）、CAS 幂等（并发仅一次动作）、分层动作选择、复位时机（5 个入口）、运行态装配（含 HUMAN / 无会话 / 会话缺失）、`members_list` 作用域拒绝、催促入口的状态校验矩阵、提示词纪律段包含性。
- **API 集成（`tests/api`，沿用 `API-WG*` 命名）**：`idling` → 自动催促 → 计数 1；再次 `idling` → 编排者收到告警 + 通知入队 → `idleStalled=true`；成员 `status_update` 后不触发；`nudgeWorkgroupMember` 成功/拒绝两态；运行态字段与会话状态一致性；归档 / 已销毁拒绝。
- **E2E（`tests/e2e/workgroup-idle.spec.ts`，单条黄金路径）**：成员空闲 → Dashboard 展示「空闲中」→ 一键催促 → 成员恢复执行（编排者 MCP 链路用真实平台 MCP 断言 `members_list` 返回）。
- **前端（L1/L2）**：`status-matrix` 运行态矩阵单测；Dashboard 成员行运行态渲染与时长文案（`browser` 层断言无微字号 / 无横向溢出）；催促入口可见性矩阵；Graph 节点着色。
- **防漂移**：`graphql/schemas/workgroup.test.ts` 与 `notification.test.ts` 契约逐字段/逐枚举比对扩展（5 字段 + 1 mutation + 1 类别）；通知类别全量覆盖守卫（`INTERACTION_WINDOWS_MS` 等 `Record<NotificationCategory, …>` 编译期兜底）。

## 10. 验收标准

- [ ] `workgroup` / `workgroups` 返回成员 `sessionStatus` / `lastSessionActivityAt` / `statusUpdatedAt` / `idleNudgedAt` / `idleStalled`，与 `sessions` 实时状态一致；HUMAN 与无会话成员为 `null`（`idleStalled` 为 `false`）。
- [ ] Dashboard 成员行区分「执行中 / 空闲中（已空闲时长）/ 连接中 / 断连 / 已结束 / 异常」，不再把 `idling` 显示为「工作中」。
- [ ] 成员回合结束未汇报 → 8s 观察窗口后自动催促一次；同一周期第二次仍停滞 → 编排者收到告警且人类收到「工作组干预」通知；上限后不再自动动作（`idleStalled=true`）。
- [ ] 已汇报成员、抑制窗口内的空闲、非 ACTIVE / HUMAN / 编排者 / 已归档组不触发任何自动动作；多实例部署下每周期仅一次催促、一次告警。
- [ ] 计数在成员自报、人工催促、编排者消息投递、会话恢复后复位；重启后上限仍生效。
- [ ] `@orchestrator` 可调 `members_list` 取得全班运行态；普通成员调用返回 `FORBIDDEN` / `SCOPE_REQUIRED`。
- [ ] `nudgeWorkgroupMember` 成功落为一条 `@人类` 发送的消息并触发「先停后发」；非空闲 / 非 ACTIVE / HUMAN / 已归档 / 已删除一律拒绝且无副作用。
- [ ] 通知偏好新增「工作组干预」类别（默认开启，可关闭），深链直达 `/workgroups/{id}`；同一停滞周期不重复通知。
- [ ] 既有能力零回归：建组、角色创建/销毁、消息与未读、Worktree 管理、失效成员手动「继续」、归档/删除、工作流 idle 中断重试。
- [ ] 契约、领域模型与代码三处一致（防漂移测试 + 领域模型文档同步）。

## 11. 相关文档

- [Issue #761 — 工作组优化 2/5：成员运行态可见性与非预期 Idle 检测/催促闭环](https://github.com/Deliay/z-agent-gear/issues/761)
- [[../../product/draft/20261212-workgroup-member-runtime-idle.md]] — 产品方案（PRD）
- [[20261128-feat-workgroup.md]] — Workgroup（工作组）一期技术提案
- [[20261129-feat-workgroup-optimization.md]] — Workgroup 优化（#614）技术提案
- [[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]] — Workgroup 优化二期（#648）契约方案
- [[20261201-feat-workgroup-optimization.md]] — Workgroup 优化三期（#686）技术提案（失效保留与手动继续）
- [[20261209-feat-notification-outbox.md]] — 统一通知底座技术提案（升级到人复用其出站链路）
- [[../../knowledges/domain/C0-工作群组/00-上下文概览.md]] — 工作群组领域模型（随本文档同步更新）
- [[../../knowledges/domain/D0-渠道集成/00-上下文概览.md]] — 通知领域模型（类别与事件类型增量同步）
- [[../backend-rules.md]]、[[../frontend-rules.md]]、[[../ui-ux-standards.md]] — 工程与 UI 规范
