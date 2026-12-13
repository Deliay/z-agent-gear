---
description: Workgroup 优化（#761）技术方案——成员运行态读模型、非预期空闲检测与两层闭合闭环（催成员 → 唤醒编排者并升级到人）、编排者 members_list 观测工具与提示词纪律
type: Permanent
---

# Workgroup 优化（成员运行态 · 非预期空闲催促闭环）- 技术提案

**功能名称**: Workgroup 优化 · 运行态与催促闭环（Issue #761）
**关联 PRD**: [[../../product/draft/20261212-workgroup-member-runtime-idle.md]]
**技术提案版本**: v1.2（PR #790 复审 P0 返工）
**创建日期**: 2026-12-12
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261212-workgroup-member-runtime-idle`
**领域模型影响**: `docs/knowledges/domain/C0-工作群组/00-上下文概览.md`、`docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/D0-渠道集成/00-上下文概览.md`、`docs/knowledges/domain/D0-渠道集成/01-聚合与实体.md`、`docs/knowledges/domain/02-上下文地图.md`、`docs/knowledges/domain/00-领域模型库-索引.md`（随本文档同步更新；会话上下文因「读时 join、零写路径」而无字段变更）

> 本文档为 [Issue #761](https://github.com/Deliay/z-agent-gear/issues/761) 的技术方案，承接 [[../../product/draft/20261212-workgroup-member-runtime-idle.md]]，是 [[20261128-feat-workgroup.md]]（一期）、[[20261129-feat-workgroup-optimization.md]]（#614）、[[20261130-feat-workgroup-optimization/proposal-workgroup-optimization-contract.md]]（#648）、[[20261201-feat-workgroup-optimization.md]]（#686）设计的增量迭代。**本方案只写技术设计**：任务拆解、测试矩阵、上线单、代码级实现细节与文件级改动由下游「实现方案」节点负责。

> **v1.2 复审 P0 修订**：三层递进的第 3 层在纯事件驱动下**数学不可达**——(A) 编排者发消息会复位计数形成 `0→1→2→0` 循环；(B) 编排者不发消息则成员不会再有 `promptCompleted` 边沿，永久停在 `idleActionCount=2`。本版收口为**两层闭合闭环**：第 1 层催成员、第 2 层唤醒编排者**并同步**标记停滞 + 升级到人；同时**收窄复位入口**（编排者/成员消息投递不复位，避免循环与重复告警）。附带修复新输入守卫的时钟偏差（改比 `input` 消息 `_id` 游标）。

> **v1.1 修订（已保留）**：
> 1. **P0（原）**：删除 `+90s` 盲抑制窗口（`idleSuppressedUntil`），改为「注入后新输入守卫 + 防抖二次核验（`statusSeq`）+ CAS」——新回合的 `promptCompleted` 边沿永不被吞。
> 2. **P1**：三层→（v1.2 已改为两层）递进口径在三处统一。
> 3. **P1**：运行态装配改为**按需惰性**（GraphQL 选择集判定 + `listViews` 跨组批量 + 前端拆分 fragment），侧边栏 `GET_WORKGROUPS` 零额外聚合查询。
> 4. **P1**：补齐「未汇报」边界——无 `input` 基线时跳过（宁漏勿误）、受阻声明仅当回合有效。
> 5. **P2**：人工催促在 `idling` 下直接注入（不再发 `acp:cancel`）；「已空闲时长」改为「最后活动于」近似口径并显式标注；PRD 相对链接修正；去掉期数编号，统一以 Issue #761 标识。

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

1. **运行态读模型**：`WorkgroupMember` 契约透出 `sessionStatus` / `lastSessionActivityAt` / `statusUpdatedAt` / `idleActionCount` / `idleActionAt` / `idleStalled`，前端按运行态矩阵渲染「执行中 / 空闲中（最后活动于）/ 连接中 / 断连 / 已结束 / 异常」，并在空闲 / 停滞行提供「催促继续」。
2. **非预期停滞检测与两层闭合闭环**：事件驱动（`session:status` 的 `idling && promptCompleted` 边沿）→ 8s 防抖 → 去重守卫 → 「未汇报」判定 → 原子 CAS 计数 → 分层动作：**第 1 层自动催成员；第 2 层唤醒编排者并同步标记停滞 + 升级到人**。自动推进上限恒 2 次，计数跨实例、跨重启生效；编排者不可达时第 2 层跳过唤醒但照常标记与升级，保证闭环零悬空。
3. **编排者观测与纪律**：新增 `members_list` 工具（仅 `@orchestrator`）返回全班运行态；`workgroup-prompts.ts` 补齐成员汇报纪律、编排者告警处置纪律与两类系统通知文案模板。

### 1.3 范围

**在范围**：

- `contracts/workgroup.graphql`：`WorkgroupMember` 6 个只读字段 + `nudgeWorkgroupMember(id, memberId, note)` mutation。
- `contracts/notification.graphql`：`NotificationCategory.WORKGROUP_INTERVENTION`（升级到人的偏好类别）与 `workgroup.idle.escalated` 事件类型（信封 `data` 增 `workgroupId` / `memberSlug`）。
- agent-api：成员运行态读时 join（按需装配）、停滞检测器（防抖 / 去重守卫 / 未汇报判定 / CAS 计数 / 两层闭合动作）、人类催促 mutation、`members_list` 工具、提示词纪律与通知文案、通知事件投递。
- agent-web：状态矩阵运行态条目、Dashboard 成员行运行态与最后活动时间、催促继续入口与备注输入、Graph 拓扑节点运行态、通知偏好「工作组干预」文案、`GET_WORKGROUPS` 与 `GET_WORKGROUP` 分片。
- 领域模型：`C0-工作群组`、`D0-渠道集成`、`02-上下文地图`、索引描述同步。

**不在范围**：

- 断连（`disconnected`）自动恢复 / 自动重启 / 自动 resume（本期只透出与人工处置）。
- 会话页手动「停止」与「系统主动打断」的区分（受守护条件与次数上限约束，不做信号追溯）。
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
        DASH[WorkgroupDashboardTab<br/>成员行运行态 + 最后活动时间 + 催促]
        GRAPH[WorkgroupGraphTab<br/>节点运行态着色]
        PREF[通知偏好<br/>「工作组干预」开关]
        FRAG[graphql/workgroup.ts<br/>基础 fragment / 运行态 fragment 分片]
    end
    subgraph agent-api
        GQL[GraphQL workgroup.graphql<br/>运行态字段（按需装配）+ nudgeWorkgroupMember]
        RUNTIME[member-runtime.ts<br/>运行态批量装配（Session.status + 最新消息）]
        SVC[WorkgroupService<br/>get / listViews / nudgeMember / listMemberRuntime]
        DET[member-idle-detector.ts<br/>防抖 + 去重守卫 + 未汇报判定 + CAS 两层动作]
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

    DASH & GRAPH & PREF --> FRAG --> GQL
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
| `contracts/workgroup.graphql` | 工作组读写契约 | 增量：成员 6 字段 + 1 mutation |
| `contracts/notification.graphql` | 通知类别枚举 | 增量：1 个类别 + 事件类型注释 |
| agent-api `services/workgroup/member-runtime.ts` | 成员运行态批量装配（惰性） | 新增模块 |
| agent-api `services/workgroup/member-idle-detector.ts` | 非预期停滞检测与两层闭合动作 | 新增模块 |
| agent-api `services/workgroup/service.ts` | 读模型装配、`nudgeMember`、`listMemberRuntime`、计数复位挂钩 | 增量 |
| agent-api `services/workgroup/orchestrator-tools.ts` | 编排者工具面 | 增量：`members_list` |
| agent-api `services/workgroup/workgroup-prompts.ts` | 提示词与系统文案单一来源 | 增量：纪律段 + 2 个文案模板 |
| agent-api `models/workgroup-member.ts` | 成员聚合 | 增量：2 个停滞字段（零迁移） |
| agent-api `services/notification/*` | 通知事件与类别 | 增量：事件类型 + 类别 + 时效窗口 |
| agent-api `graphql/{schemas,resolvers}/workgroup.ts` | 契约映射与按需装配判定 | 增量：字段透出 + mutation + 选择集判定 |
| agent-web `lib/status-matrix.ts` | 状态词表唯一来源 | 增量：运行态矩阵 |
| agent-web `graphql/workgroup.ts` | 查询文档 | 增量：运行态 fragment 分片 |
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
  # 成员会话最后活动时间（该会话最近一条消息时间；无会话/无消息为 null）。
  # 近似口径：不等于「进入空闲的时刻」，UI 文案按「最后活动于 X 分钟前」展示
  lastSessionActivityAt: String
  # 本停滞周期系统已自动处理次数（0..2：1=催成员、2=唤醒编排者并升级到人）
  idleActionCount: Int!
  # 本停滞周期最近一次自动处理时间；null = 未自动处理
  idleActionAt: String
  # 是否「停滞」：本周期自动推进已用尽（计数达 2），且会话仍为空闲
  idleStalled: Boolean!
}

extend type Mutation {
  # 人类一键催促：以 @人类 身份向目标成员发送催促消息并复位其停滞周期。
  # 目标须为本组成员且 state=ACTIVE、sessionStatus=idling；HUMAN / 已销毁 / 已归档 / 已删除拒绝。
  # 复用 sendWorkgroupMessage 的落库与未读语义；会话已空闲，注入不再下发 acp:cancel。
  nudgeWorkgroupMember(id: ID!, memberId: ID!, note: String): WorkgroupMessage!
}
```

**语义要点**

- `sessionStatus` 是**计算字段**（读时 join），不是持久化字段：唯一事实源仍是 `Session.status`，与 `WorkgroupWorktree.sessionStatus`（#648 已存在）同源同口径。
- `idleStalled` 由服务端按 `idleActionCount >= 2 && sessionStatus === 'idling'` 计算；`idleActionCount` 仅作审计与展示，上限语义不外泄。
- **运行态字段按需装配**：GraphQL resolver 检查本请求选择集（`wantsMemberRuntime(info)`），未请求时不发起任何聚合查询；侧边栏 `GET_WORKGROUPS` 不请求这些字段 → 零额外查询。
- **「最后活动时间」是近似口径**：取 `acpmessages` 最新 `createdAt`，不等于「进入 idling 的精确时刻」（长工具调用末尾可能无新消息）；UI 只能表述为「最后活动于 X 分钟前」，不得表述为「已空闲 X 分钟」。
- `nudgeWorkgroupMember` 返回落库后的 `WorkgroupMessage`（与 `sendWorkgroupMessage` 同形），前端据此刷新消息页签与未读。

### 3.2 事件与错误码

**内部事件（Redis / 进程内）**

| 通道 | 方向 | 本次用法 |
|---|---|---|
| `session:status`（`idling` + `promptCompleted === true`） | controller-api → agent-api | 停滞检测的触发边沿（经 `SessionService.onSessionStatus` 多监听通道） |
| `session:status`（`running` / `ended` / `removed` / `disconnected`） | controller-api → agent-api | 防抖后二次核验（`statusSeq` 是否前进）与计数复位边界 |
| `session:message` | agent-api → controller-api | 催促 / 告警文案经既有 `sessionService.addMessage` 注入 |
| `session:command {acp:cancel}` | agent-api → controller-api | 仅群消息「先停后发」链路使用；**系统告警与人工催促不 cancel** |
| `notification:dispatch` | agent-api → worker | 升级到人的通知事件（既有出站链路） |

**新增通知事件**

| 项 | 取值 |
|---|---|
| `eventType` | `workgroup.idle.escalated`（`NOTIFICATION_EVENT_TYPES` 增键） |
| `category` | `WORKGROUP_INTERVENTION` |
| `eventId` | `workgroup-idle:<memberId>:<idleActionAt 毫秒值>`（第 2 层 CAS 写入的时间戳；同一停滞周期幂等，重复入队被 Outbox 唯一索引去重） |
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
      "idleActionCount": 1,              // 0..2
      "idleActionAt": "2026-12-12T08:01:20.000Z",
      "idleStalled": false,
      "failReason": null
    }
  ]
}
```

- 仅 `@orchestrator` 可调（沿用 `requireOrchestratorScope`：`memberSlug !== 'orchestrator'` → `FORBIDDEN`，无 scope → `SCOPE_REQUIRED`）。
- 数据与单工作组详情页同源（同一读模型装配函数，强制装配运行态），不含消息正文 / 会话正文，只含运行态元数据。
- 编排者处置仍走既有 `message_send` / `role_destroy`，**不新增催促类工具**（避免工具面与人工入口重复）。

### 3.4 变更语义

| 入口 | 现状 | 本方案 |
|---|---|---|
| `workgroup` 查询 | 成员仅 `state` + 申报状态 | 追加 6 个只读运行态字段（**按请求字段惰性装配**） |
| `workgroups` 查询（侧边栏） | 成员仅 `state` + 申报状态 | 契约同形，但前端不请求运行态字段 → 服务端零聚合查询 |
| `nudgeWorkgroupMember` | 不存在 | 新增：人类一键催促（落消息 + 注入 + 复位停滞周期） |
| `agent-workgroup-orchestrator-tools` | 4 个工具 | + `members_list` |
| `member-status-sync` | `ended/removed → FAILED` | 零变更（`disconnected` 仍不升级 FAILED） |
| 工作流 idle 中断重试 | `onSessionIdled` 单槽位 | 零变更（工作组接入 `onSessionStatus` 多监听，不抢槽位） |

### 3.5 鉴权与多租户边界

- **GraphQL**：`nudgeWorkgroupMember` 经 `workgroupService.loadGroup(userId, id)` 收敛到 `applyWorkspaceScope` + `actorFilter` 可见集；目标成员按 `{workgroupId, _id}` 读取，跨组 `memberId` 一律 `NOT_FOUND`。全局只读工作区沿用既有 `global workspace is read-only` 拦截（`assertWritable`）。
- **MCP**：`members_list` 的 `workgroupId` 只来自**平台签发的 scoped token payload**（`WorkgroupScope`），不接受入参覆盖；仍走 `assertMemberScope` 二次校验成员归属。
- **检测器**：无外部调用方，但每步写入必须以三元一致性为前提——`session.workgroupInstanceId === member.workgroupId`、`member.sessionId === session._id`、`member.state === 'ACTIVE'`；不满足即跳过，杜绝跨组写入。
- **通知**：事件 `userId` 取工作组创建人（既有 `workgroups.userId` 口径），`tenantId / workspaceId` 取工作组快照；只携带成员标识与运行态摘要，不含会话正文。

## 4. 数据模型

### 4.1 数据库设计

**`workgroupmembers` 新增 2 个停滞字段（零迁移、零回填）**：

| 字段 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `idleActionCount` | Number | 0 | 本停滞周期系统已自动处理次数（0..2；CAS 条件 `$lt: 2`，达 2 后不再自增） |
| `idleActionAt` | Date | null | 本周期最近一次自动处理时间（催成员 / 唤醒编排者 / 升级到人）；升级事件幂等键取自该值 |

存量文档缺字段时读取按 `0` / `null` 处理（Mongoose 缺省值），无需迁移脚本；索引零变更（均按 `_id` / `workgroupId` 读写）。

> 与 v1.0 的差异：**删除 `idleSuppressedUntil`**。抑制新回合边沿正是 P0 缺陷的根因——本方案改用「注入后新输入守卫 + 防抖二次核验 + CAS」三重去重（见 §5.1），不引入任何时间窗。

**读模型计算字段（非持久化）**：

| 字段 | 来源 |
|---|---|
| `sessionStatus` | `sessions.status`（`_id in member.sessionId`） |
| `lastSessionActivityAt` | `acpmessages` 中该会话 `MAX(createdAt)`（`{sessionId:1, createdAt:1}` 既有索引） |
| `idleStalled` | `idleActionCount >= 2 && sessionStatus === 'idling'` |
| `statusUpdatedAt` / `idleActionCount` / `idleActionAt` | 成员文档既有 / 新增字段 |

**停滞周期（成员级派生状态，非持久化枚举）**：

```mermaid
stateDiagram-v2
    [*] --> NORMAL: idleActionCount = 0
    NORMAL --> NUDGED: 第 1 层：自动温和催促成员（CAS 0→1）
    NUDGED --> ESCALATED: 第 2 层：唤醒编排者 + 标记停滞 + 升级到人（CAS 1→2）
    NUDGED --> ESCALATED: 编排者不可达（跳过唤醒，仍标记 + 升级）
    ESCALATED --> ESCALATED: 编排者触达 / 成员仍不汇报（不复位、不重复提醒、不自动再催）
    ESCALATED --> NORMAL: 成员汇报 / 人工催促 / 会话恢复（复位）
    NUDGED --> NORMAL: 上述任一复位入口
    NORMAL --> NORMAL: 已汇报 / 刚注入新输入（不计数）
```

### 4.2 缓存设计

**零新增缓存键**。计数落在成员文档（而非 Redis / 进程内存）：

- 上限必须跨实例与跨重启生效，Redis TTL 过期会静默放行；
- 多副本下每个实例都会收到同一条 `session:status`，DB CAS 是唯一可依赖的跨实例仲裁点；
- 成本可接受：一次空闲边沿至多 1 次 CAS + 1 次注入，第 2 层额外 1 次通知入队。

既有 Redis 通道（`session:status` / `session:message` / `session:command` / `notification:dispatch`）语义零变更。

## 5. 核心流程设计

> 本节只描述核心流程与关键设计点；任务拆解、用例矩阵与文件级改动由下游「实现方案」节点展开。

### 5.1 流程 A：非预期停滞检测与两层闭合闭环

```mermaid
sequenceDiagram
    participant C as controller-api
    participant R as Redis session:status
    participant D as member-idle-detector
    participant DB as MongoDB
    participant S as SessionService
    participant P as workgroup-prompts
    participant N as NotificationEventPublisher

    C->>R: idling（promptCompleted=true, statusSeq）
    R-->>D: onSessionStatus(event)
    D->>DB: 记录本事件时刻的最新 input 消息 _id（inputCursor，防时钟偏差）
    D->>D: 过滤 idle 边沿 + 防抖 8s（同会话去重）
    D->>DB: 读取 Session / Member / Workgroup
    alt 基础条件不满足（非 ACTIVE / HUMAN / 编排者 / 已归档 / 非 idling）
        D->>D: 跳过并 debug 日志（含 skip 原因）
    else 基础条件满足
        D->>DB: 防抖二次核验：会话仍 idling 且 statusSeq 未前进
        D->>DB: 新输入守卫：重新读取最新 input 消息 _id，与 inputCursor 比对（变了 = 已注入新回合）
        alt input _id 已变化 / seq 已前进
            D->>D: 跳过（reason=new-input-pending，新回合即将开始）
        else 仍是同一空闲回合
            D->>DB: 未汇报判定：回合基线（最近一条 input）之后是否有 status_update / message_send
            alt 已汇报
                D->>DB: CAS 复位 idleActionCount=0 / idleActionAt=null
            else 未汇报（或无 input 基线 → 跳过）
                D->>DB: CAS findOneAndUpdate(idleActionCount < 2, $inc +1, $set idleActionAt=now)
                alt CAS 失败（另一实例已动作 / 已达上限 / 状态已变）
                    D->>D: 跳过（reason=capped）
                else 新计数 = 1
                    D->>P: buildContinueNudge
                    D->>S: addMessage(成员会话, 温和催促)（不 cancel）
                else 新计数 = 2
                    D->>P: buildIdleAlertNotice
                    D->>S: addMessage(编排者会话, 停滞告警)（不 cancel；不可达则跳过并 warn）
                    D->>P: buildIdleEscalation
                    D->>N: enqueue(workgroup.idle.escalated, WORKGROUP_INTERVENTION)
                    Note over D: idleStalled 由 idleActionCount>=2 && idling 派生，无需额外写入
                end
            end
        end
    end
```

**判定条件（全部满足才动作）**

1. 事件为 `status === 'idling' && promptCompleted === true`（真实回合结束；`bareIdling` 不参与）。
2. `member.kind !== 'HUMAN'`、`member.slug !== 'orchestrator'`、`member.state === 'ACTIVE'`、`member.sessionId === event.sessionId`。
3. 工作组 `status === 'ACTIVE' && archivedAt == null && deletedAt == null`。
4. 防抖后二次核验：会话仍为 `idling` 且 `statusSeq` 未前进（回合未重启）。
5. **新输入守卫（替代 v1.0 的时间窗抑制，按 `_id` 游标比较）**：`event` 到达时记录该会话最新 `direction='input'` 消息 `_id`（`inputCursor`）；8s 防抖后重新读取最新 input `_id`，**不一致即说明期间已注入新回合**，本次空闲跳过（`reason=new-input-pending`）。用 `_id` 比较而非时间戳，避免多节点毫秒级时钟偏差导致误判；守卫只作用于「已发生注入后的旧空闲」，**不会吞掉新回合的 `promptCompleted` 边沿**。
6. **回合基线**：回合开始 = 该会话最近一条 `direction='input'` 消息（含 `_id` 与写入时间）；**若不存在任何 input 消息则不判定**（`reason=no-turn-baseline`，宁漏勿误）。
7. **未汇报**：`member.statusUpdatedAt` 早于回合基线（或无申报）且无 `senderSlug = member.slug` 的群消息不早于回合基线（受阻声明只在当前回合内有效，新回合需重新声明）。

**两层动作（自动推进上限 2 次）**

| 新计数 | 层 | 动作 | 说明 |
|---|---|---|---|
| 1 | 第 1 层 | 向成员会话注入温和催促文案 | 不 `cancelGeneration`（会话本已空闲）；文案要求成员继续并向 `@orchestrator` 汇报，若受阻需再次声明 |
| 2 | 第 2 层 | ① 向编排者会话注入停滞告警（附成员摘要）；② 入队 `workgroup.idle.escalated` 升级到人；③ `idleStalled` 由计数派生为 `true` | 编排者不可达时跳过 ①，**②③ 照常执行**（升级不依赖编排者在线）；不 `cancelGeneration` |
| 已达 2 | — | 不再自动动作 | 只保留停滞标记；不重复提醒，等待成员汇报或人工介入 |

> 「自动推进上限 2 次」= 催成员 1 次 +（唤醒编排者 + 升级到人）1 次。**为什么第 2 次就升级**：成员已停在空闲、不会自发产生新的 `promptCompleted` 边沿；若把升级挂在「编排者处置后仍停滞」的第三次边沿上，编排者只要不回消息就永远不会触发（评审 P0 指出的数学不可达）。把升级并入第 2 层，既保住「编排者兜底」，又保证人一定收到提醒，且不需要定时器/扫描器。

### 5.2 流程 B：人工一键催促

```mermaid
sequenceDiagram
    participant U as 用户
    participant W as agent-web
    participant A as WorkgroupService
    participant DB as MongoDB
    participant S as SessionService

    U->>W: 成员行「催促继续」（可选备注）
    W->>A: nudgeWorkgroupMember(id, memberId, note)
    A->>DB: loadGroup（可见性）+ 成员 + Session 状态校验
    alt 非 ACTIVE / 非 idling / 已归档 / HUMAN
        A-->>W: WorkgroupError(INVALID_STATE / NOT_FOUND) → 逐字文案
    else 可催促
        A->>DB: WorkgroupMessage.create(senderSlug='human', receivers=[slug], 缺省 slug/subject/description)
        A->>S: addMessage(成员会话, 催促文案)（会话已 idling，不再 acp:cancel）
        A->>DB: 复位 idleActionCount=0、idleActionAt=null
        A-->>W: WorkgroupMessage（刷新消息页签 / 未读 / 成员行）
    end
```

> 与群消息「先停后发」的差异：`sendMessage` 面向可能正在执行的接收者，必须先 `cancelGeneration`；`nudgeWorkgroupMember` 已强校验 `sessionStatus === 'idling'`，再发 `acp:cancel` 只会产生多余命令与噪声事件，因此直接注入。

### 5.3 流程 C：运行态读模型（按需装配）

```mermaid
sequenceDiagram
    participant Q as GraphQL workgroup(id) / members_list
    participant S as WorkgroupService
    participant M as member-runtime
    participant DB as MongoDB

    Q->>Q: wantsMemberRuntime(info) 判定（members_list / 详情页 = true，侧边栏 = false）
    alt 未请求运行态字段
        Q->>S: get / listViews（withRuntime=false）
        S->>DB: workgroupmembers（一次）
        S-->>Q: 成员列表（运行态字段 null / false）
    else 请求运行态字段
        Q->>S: get / listViews（withRuntime=true）
        S->>DB: workgroupmembers（一次）
        S->>M: loadRuntime(sessionIds)
        M->>DB: sessions.find({_id in …}).select('status')（一次批量）
        M->>DB: acpmessages.aggregate(match sessionId in … group max(createdAt))（一次批量）
        M-->>S: sessionStatus / lastSessionActivityAt / idleStalled
        S-->>Q: 成员列表（含运行态）
    end
```

- **单工作组**：2 次批量查询。
- **多工作组（`listViews`，如侧边栏若请求）**：跨组收集全部 `sessionId` 后**一次性批量**，仍为 2 次查询/请求，与组数无关；不采用「逐组 `get`」放大。
- **侧边栏默认路径**：`GET_WORKGROUPS` 使用基础 fragment、不请求运行态字段 → 服务端 0 次额外查询。

### 5.4 关键设计点

1. **多监听通道而非单槽位**：停滞检测必须使用 `SessionService.onSessionStatus`（多订阅者 `Set`）。既有 `onSessionIdled` 是**单回调槽位**且已被工作流编排器占用，工作组若复用它会把工作流中断重试顶掉。
2. **无时间窗去重（P0 修订）**：不使用「抑制至 now+X」的盲时间窗。去重由三层协作完成——8s 防抖（同会话定时器去重）、`statusSeq` 二次核验（回合未重启）、CAS（跨实例唯一生效）；再加「input `_id` 游标」守卫专门过滤「刚注入引发的旧回合空闲」（按 `_id` 比较，避免多节点时钟偏差）。任何新回合结束的边沿都不会被抑制。
3. **「未汇报」用可观测时间戳组合判定**：回合基线 = 最近一条 input 消息（`_id` + 时间）；汇报 = `statusUpdatedAt` 或该成员发出的群消息时间。无 input 基线时直接跳过（宁漏勿误）。
4. **单调 CAS 保证唯一动作**：`findOneAndUpdate({_id, state:'ACTIVE', idleActionCount: {$lt: 2}}, {$inc:{idleActionCount:1}, $set:{idleActionAt:now}})` 是唯一生效点——多实例各跑防抖也只会有一次注入、一次升级。
5. **编排者告警只注入不打断**：告警注入使用 `addMessage`（不经 `cancelGeneration`），避免把编排者在途推理打断；成员催促同样不 cancel（目标本就 `idling`）；只有群消息「先停后发」保留 cancel 语义。
6. **升级不依赖编排者可用性**：编排者会话 `idling → 注入即唤醒`；`running → 仅注入排队`；`disconnected / ended / 会话缺失 → 跳过注入并 `warn` 记录`；**三种情况都在同一 CAS（1→2）内完成入队升级**——升级与停滞标记不等待编排者回执，故不存在「编排者不回消息则永久停在计数 2」的悬空。
7. **复位入口收窄（P0 修订）**：仅四处复位 `idleActionCount:0 / idleActionAt:null`——成员自报（`updateStatus`）、成员发出群消息（`sendMessage`）、人工催促（`nudgeWorkgroupMember`）、恢复钩子 CAS `FAILED→ACTIVE`。**`dispatchMessage`（编排者 / 其他成员发消息）不复位**：它只把成员重新叫起一次，若仍不汇报则停滞标记继续存在；不复位既避免 `0→1→2→0` 无限催促循环，也避免每个循环重复发送人类告警。副作用：编排者触达后成员若仍不汇报，`idleStalled` 会再次为 `true`（不重复通知），这是「事件仍在发生但无人汇报」的诚实表达。
8. **断连不催**：`disconnected` 的会话无法接收注入，自动催促必然失败——只透出 + 升级给人。
9. **提示词单一来源**：成员汇报纪律、编排者告警处置纪律与两类注入文案全部收口 `workgroup-prompts.ts`，由既有 `buildOrchestratorPrompt / buildMemberPrompt` 组装。
10. **读路径按需装配（P1 修订）**：`GET_WORKGROUPS` 与 `GET_WORKGROUP` fragment 分片；服务端按选择集惰性装配，并让 `listViews` 走跨组一次性批量，杜绝「逐组 get × 2 查询」的轮询放大。

## 6. 技术决策与依赖约束

### 6.1 决策列表

| # | 决策 | 备选 | 裁决理由 |
|---|---|---|---|
| D1 | `sessionStatus` / `lastSessionActivityAt` 为**读时 join 计算字段** | 在成员行持久化运行态快照 | 唯一事实源是 `Session.status`；持久化需新增写路径且会与 `statusSeq` 事件序漂移（重启丢事件即长期不一致）。读时 join 与 `WorkgroupWorktree.sessionStatus`（#648）同源先例，零迁移 |
| D2 | 停滞计数落 `workgroupmembers`（DB CAS） | Redis 计数 / 进程内 Map | 上限必须跨实例、跨重启有效；Redis TTL 过期会静默放行，进程内 Map 在多副本下各算一遍 |
| D3 | 检测挂 `onSessionStatus` 多监听 | 复用 `onSessionIdled` 单槽位 | 该槽位已被工作流编排器独占，复用会顶掉 `IDLED` 中断重试（既有能力回归） |
| D4 | 「未汇报」用 input 消息时间 + 汇报时间戳组合判定；无基线即跳过 | 新增轮次序号 / heartbeat 字段 | 零新写路径、零新字段即可判定；无基线宁漏勿误，避免把未知状态当异常 |
| D5 | **两层闭合闭环**：第 1 层催成员；第 2 层唤醒编排者 **+ 同步**标记停滞并升级到人 | 三层递进（等编排者处置后仍停滞再升级） | 三层递进的第 3 层在纯事件驱动下数学不可达：编排者发消息会（若复位）形成 `0→1→2→0` 循环，不发消息则成员不再产生 `promptCompleted` 边沿 → 永久停在计数 2、人类永不被告知（PR #790 复审 P0）。合并为第 2 层既保留编排者兜底，又保证升级必经之路可达，且无需定时器 |
| D6 | **无时间窗抑制**，改为「input `_id` 游标守卫 + 防抖 `statusSeq` 核验 + CAS」 | `idleSuppressedUntil = now + 90s` 盲窗口 | 盲窗口会吞掉窗口内新回合的 `promptCompleted` 边沿，事件驱动下再也不会有触发点 → 成员永久卡在计数 1（PR #790 P0）；`_id` 游标比较不受多节点时钟偏差影响 |
| D7 | 系统告警 / 人工催促均不 `cancelGeneration`；群消息「先停后发」保留 cancel | 统一 cancel | 告警目的是排队提醒而非抢占；催促目标已 `idling`，多余 cancel 只会产生噪声事件 |
| D8 | 人类催促新增薄 mutation，内部复用 `sendMessage` 的记录语义 + 直接 `addMessage` 注入 | 前端拼一条 `sendWorkgroupMessage` | 一键催促需要服务端权威校验（仅 `idling`、成员归属、复位计数）；复用消息落库保证不可变/未读/可追溯 |
| D9 | 升级到人走通知中心新类别 | 以系统身份发群消息给 `@人类` | `senderSlug` 只能是真实成员，系统冒充会污染身份模型；通知中心已有偏好/免打扰/深链能力 |
| D10 | 一键催促仅对 `idling` 开放 | 允许对 `running` 也催促 | 对运行中成员催促等价于「先停后发」打断，风险高于收益；需要打断时用户可在消息页显式发送 |
| D11 | `disconnected` 不进入自动催促 | 断连也催 / 断连自动 resume | 断连会话无法接收注入，催促必然无效；自动恢复属会话生命周期的独立议题 |
| D12 | 运行态字段**按选择集惰性装配** + `listViews` 跨组批量 + 前端 fragment 分片 | 在 `get` 里无条件装配（侧边栏按组放大） | 现有 `listViews` 逐组 `get`，无条件装配会让侧边栏每次轮询放大出 2×N 次聚合（PR #790 P1）；惰性装配使默认路径零额外查询 |
| D13 | 「最后活动时间」按近似口径展示（「最后活动于 X 分钟前」） | 声称精确「已空闲时长」 | `acpmessages` 最新时间 ≠ 进入 idling 的精确时刻；口径必须与数据精度一致，避免误导 |
| D14 | 编排者触达**不复位**停滞周期；仅成员自报 / 人类催促 / 会话恢复复位 | 任何消息投递都复位（v1.1） | 复位入口过宽会形成 `0→1→2→0` 催促循环与重复人类告警（PR #790 复审 P0）；「停滞周期」的终止条件应是成员恢复汇报或人介入，而不是「有人又给它发了条消息」 |
| D15 | 新输入守卫比对 `input` 消息 `_id` 游标 | 比对 `createdAt` 时间戳 | 事件时间取 agent-api 本机时间、消息时间可能来自写入端/Mongo，多节点毫秒级偏差会产生误判；`_id` 单调且与时钟无关 |

### 6.2 依赖与约束

- **依赖**：`session:status` 的 `idleEdge` 语义（controller-api `handlePromptComplete` / `handleSessionState('idle')` → `promptCompleted: true`）；`SessionService.onSessionStatus / addMessage / cancelGeneration`；`WorkgroupService.dispatchMessage` 的「先停后发」；`WorkgroupScope` 平台 MCP 装配；NotificationOutbox + 偏好/免打扰链路；`keyed-mutex`。
- **约束**：不改消息不可变、未读判定与调度语义；不改 `senderSlug` 身份模型；不改成员失效（`ended/removed → FAILED`）与手动「继续」口径；不改工作流 idle 中断重试；不新增常驻扫描器与时间窗抑制；自动推进上限恒为 2（常量单一来源）；升级必须在第 2 层同步完成，不允许依赖第三层事件或编排者回执。
- **契约优先级**：`contracts/*.graphql` 为唯一事实来源，手写 schema 必须逐字同步并由防漂移测试兜底；上限常量只存在于服务端。

## 7. 非功能需求

### 7.1 性能

- **读路径**：详情页 / `members_list` 固定 **2 次批量查询**（`sessions` + `acpmessages` 聚合），与成员数无关；侧边栏默认路径 **0 次额外查询**（未请求运行态字段）；`listViews` 若被要求运行态则跨组一次性批量，仍为 2 次/请求，与组数无关。
- **写路径**：一次非预期空闲至多 1 次 CAS + 1 次注入；第 2 层为 1 次 CAS + 1 次注入 + 1 次通知入队；复位为既有写入的附加 `$set`（不含 `dispatchMessage`）。
- **检测**：事件驱动 + 单次 8s 防抖定时器（`unref`），无轮询、无全表扫描。
- **前端**：最后活动时间本地计时（不额外请求）；沿用 5s 轮询且 `notifyOnNetworkStatusChange: false`。

### 7.2 安全

- 权限面零扩张：`nudgeWorkgroupMember` 继承工作组可见性 + 全局只读工作区拦截；`members_list` 继承 `@orchestrator` 作用域。
- 检测器每步写前做三元一致性校验（会话→成员→工作组），无外部入参，杜绝越权与跨组写入。
- 运行态字段只含元数据（slug / 状态 / 时间戳 / 申报文案），**不含会话正文、工具输出、密钥**；通知信封入站即脱敏。
- 前端隐藏入口不作为安全边界：服务端对已销毁 / 已归档 / 非空闲成员一律拒绝催促。

### 7.3 可观测性

- pino 结构化日志（口径 `contracts/observability.md`），事件字段统一 `event`：`workgroup-idle-detected`、`workgroup-idle-skipped`（带 `reason`：`new-input-pending / reported / no-turn-baseline / not-idling / seq-advanced / state / archived / capped`）、`workgroup-idle-nudged`、`workgroup-idle-alerted`、`workgroup-idle-escalated`、`workgroup-idle-alert-undeliverable`、`workgroup-member-nudge`、`workgroup-idle-counter-reset`。
- 注入失败 / 编排者不可用 / 通知入队失败均 `warn` + `err` 字段（best-effort 不抛）。
- 排障锚点：成员 `idleActionCount → idleActionAt` 生命周期 + 会话 `statusSeq` 时间线；复用既有 `session:status` 事件，不新增指标埋点。

## 8. 受影响模块（项目结构）

```
contracts/                          # workgroup.graphql / notification.graphql 契约增量
servers/agent-api/src/
├── models/workgroup-member.ts      # 2 个停滞字段（零迁移）
├── graphql/{schemas,resolvers}/    # 运行态字段透出 + 选择集判定 + nudgeWorkgroupMember
└── services/workgroup/
    ├── member-runtime.ts           # 新增：运行态批量装配（惰性）
    ├── member-idle-detector.ts     # 新增：检测 + 两层闭合动作 + 计数复位入口
    ├── service.ts                  # nudgeMember / listMemberRuntime / withRuntime 装配 / 复位挂钩
    ├── orchestrator-tools.ts       # members_list
    ├── workgroup-prompts.ts        # 汇报纪律 + 告警处置 + 注入文案
    └── member-status-sync.ts       # 语义不变
servers/agent-api/src/services/notification/   # 事件类型 + 类别 + 时效窗口
apps/agent-web/src/
├── lib/status-matrix.ts            # 运行态矩阵（唯一词表来源）
├── graphql/workgroup.ts            # 基础 fragment / 运行态 fragment 分片 + mutation 文档
├── components/workgroup/           # Dashboard 运行态 + 催促入口 + Graph 着色
└── components/sidebar/             # 侧边栏不请求运行态字段
docs/knowledges/domain/             # 领域模型同步（见头部「领域模型影响」）
```

## 9. 测试策略

按 TDD 红-绿-重构组织（行为清单与用例矩阵由下游「实现方案」展开），分层策略：

- **单测（Vitest，agent-api）**：判定矩阵（input `_id` 游标未变 / 已汇报 / 无回合基线 / 非 idling / `statusSeq` 前进 / 非 ACTIVE / HUMAN / 编排者 / 归档 / 已达上限）、CAS 幂等（并发仅一次动作）、两层动作选择（第 2 层必须同时入队升级，含编排者不可达仍升级）、**闭环可达性**（编排者发消息后成员再停滞 → 计数停在 2、`idleStalled=true`、不重复入队）、复位时机（4 个入口，`dispatchMessage` 不复位）、运行态装配（含 HUMAN / 无会话 / 会话缺失 / `withRuntime=false` 零查询）、`members_list` 作用域拒绝、催促入口状态校验矩阵、提示词纪律段包含性。
- **API 集成（`tests/api`，沿用 `API-WG*` 命名）**：`idling` → 第 1 层催促 → 计数 1；再次 `idling`（距上次催促 **< 90s** 的短间隔用例，回归 P0）→ 第 2 层：编排者收到告警 + `workgroup.idle.escalated` 入队 + `idleStalled=true`；编排者会话 `ended` 时第 2 层仍完成升级（跳过唤醒）；**编排者发消息后成员再次不汇报** → 计数保持 2、`idleStalled=true`、不产生第二条通知（回归本轮 P0 的 `0→1→2→0` 循环与悬空）；成员 `status_update` / 成员发消息 / 人工催促后计数复位为 0；`nudgeWorkgroupMember` 成功/拒绝两态；运行态字段与会话状态一致性；归档 / 已销毁拒绝。
- **E2E（`tests/e2e/workgroup-idle.spec.ts`，单条黄金路径）**：成员空闲 → Dashboard 展示「空闲中 / 最后活动于」→ 一键催促 → 成员恢复执行（编排者 MCP 链路用真实平台 MCP 断言 `members_list` 返回）。
- **前端（L1/L2）**：`status-matrix` 运行态矩阵单测；Dashboard 成员行运行态渲染与文案（`browser` 层断言无微字号 / 无横向溢出）；催促入口可见性矩阵；Graph 节点着色；侧边栏查询不包含运行态字段（fragment 断言）。
- **防漂移**：`graphql/schemas/workgroup.test.ts` 与 `notification.test.ts` 契约逐字段/逐枚举比对扩展（6 字段 + 1 mutation + 1 类别）；通知类别全量覆盖守卫（`INTERACTION_WINDOWS_MS` 等 `Record<NotificationCategory, …>` 编译期兜底）。

## 10. 验收标准

- [ ] `workgroup(id)` 返回成员 `sessionStatus` / `lastSessionActivityAt` / `statusUpdatedAt` / `idleActionCount` / `idleActionAt` / `idleStalled`，与 `sessions` 实时状态一致；HUMAN 与无会话成员为 `null`（`idleStalled` 为 `false`、`idleActionCount` 为 `0`）。
- [ ] `workgroups`（侧边栏）在不请求运行态字段时不产生额外聚合查询；`listViews` 被要求运行态时每请求固定 2 次批量查询（与组数无关）。
- [ ] Dashboard 成员行区分「执行中 / 空闲中（最后活动于 X 分钟前）/ 连接中 / 断连 / 已结束 / 异常」，不再把 `idling` 显示为「工作中」。
- [ ] 未汇报回合结束 → 8s 观察窗口后第 1 层自动催成员；**距上次催促不足 90s 再次未汇报** 仍能进入第 2 层（回归 P0）；第 2 层**同一次**完成「唤醒编排者 + 标记停滞 + 发送『工作组干预』通知」；编排者不可用时跳过唤醒但仍完成标记与通知。
- [ ] 编排者给成员发新消息后，成员若仍不汇报并再次停下：计数保持 2（不复位）、`idleStalled=true`、**不重复发送通知、不重复自动催促**（回归复审 P0 的循环与悬空）。
- [ ] 停滞周期只在成员自报、成员发群消息、用户催促、会话恢复四处复位。
- [ ] 已汇报成员、刚注入新输入后的旧空闲、非 ACTIVE / HUMAN / 编排者 / 已归档组均不触发自动动作；多实例部署下每层仅一次动作。
- [ ] 计数只在成员自报、成员发群消息、人工催促、会话恢复四处复位；编排者/其他成员消息投递**不复位**；重启后上限仍生效。
- [ ] `@orchestrator` 可调 `members_list` 取得全班运行态；普通成员调用返回 `FORBIDDEN` / `SCOPE_REQUIRED`。
- [ ] `nudgeWorkgroupMember` 成功落为一条 `@人类` 发送的消息并唤醒成员（不下发 `acp:cancel`）；非空闲 / 非 ACTIVE / HUMAN / 已归档 / 已删除一律拒绝且无副作用。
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
