---
description: ACP 能力演进 Phase 2（#681）原生 Subagent 子会话树实现计划：双栈适配层 subagent_update/session_message* 解析与 scope 保留 + capabilities 21→22（subagents.native）与 v1 subagents 客户端能力声明 + SubagentNode 树快照聚合（announce/patch/终态收敛/乱序占位/上限 500）+ AcpMessage subagentId/subagentPath 归属 + GraphQL sessionSubagents/sessionMessages(subagentId) + SSE subagents/subagent + agent-web 锚点卡片/钻取流/树导航/状态联动/启发式降级 + 子会话内审批归属标注；含 F1~F16 代码事实核对、D1~D14 计划期裁决、T-SAG*/API-SAG*/E2E-SAG* 测试矩阵与上线单
type: Permanent
---

# ACP 原生 Subagent 子会话树（Phase 2）实现计划

**功能名称**: 原生 Subagent 子会话树（子会话树展示与钻取）
**关联提案**: [[../proposals/20261206-feat-native-subagent-tree.md]]
**关联 PRD**: [[../../product/draft/20261206-native-subagent-tree.md]]
**计划版本**: v1.0
**创建日期**: 2026-12-06
**feat-branch**: `feature/20261206-native-subagent-tree`
**领域模型影响**: `docs/knowledges/domain/50-会话与交互/00-上下文概览.md` + `01-聚合与实体.md`（SubagentNode 聚合、AcpMessage `subagentId`/`subagentPath`、`SessionInteraction.subagentId` 交互归属【本计划 §4.2 预对齐补充】）、`30-控制器/00-上下文概览.md`（能力矩阵 21→22、`subagent_update` 归一化转发与 v1 `subagents` 客户端能力声明）、`01-通用语言-术语表.md`、`02-上下文地图.md`（提案节点已按「方案预对齐」同步；本计划 §4.2 列实现期以代码为准的回写清单）

> 本计划是 [[../proposals/20261206-feat-native-subagent-tree.md]]（技术方案，评审通过）到可执行任务的**拆解**，不重复撰写技术方案本身（架构、契约、数据模型以技术方案为准并引用其路径）。本计划只做：任务拆解（contract / backend / frontend / infra / qa）、精确文件改动、实现顺序、TDD/DDD 落点、测试矩阵、迁移执行顺序、上线单、代码事实核对与计划期裁决。**提案与代码事实冲突处以 §8 F 表为准，按 §8 D 表裁决落地**（含 PRD 功能点 6「子会话内审批/问询不遗漏」的归属建模缺口，见 D10）。

## 1. 目标与范围

### 1.1 目标

按技术方案拆解为可执行任务，在 ACP v1/v2 双栈协议适配层（#644，已合并）之上落地原生 Subagent 子会话树：

1. **协议归一化**：v1/v2 适配层完整解析 `subagent_update` / `session_message` / `session_message_chunk`（移出静默忽略清单），保留通知级 scope，经 `acp:message` 载荷 `scopeSessionId` 上报 `controller-api`。
2. **树持久化与还原**：`SubagentNode` 快照聚合（announce / patch / 终态收敛 / 乱序占位 / 上限 500）+ `AcpMessage.subagentId`/`subagentPath` 消息归属；刷新与回放幂等还原完整树形。
3. **查询与实时推送**：GraphQL `sessionSubagents` / `sessionMessages(subagentId)`，SSE `subagents`（初态全量树）/ `subagent`（增量）；会话删除级联 `SubagentNode.deleteMany`。
4. **前端原生树视图**：主对话流锚点卡片（名称兜底「子会话 #n」）+ 只读钻取流 + 多层嵌套树导航与状态联动；v1 会话启发式 `SubAgentCard` 降级零回归（逐字一致）。
5. **能力上报**：`capabilities.ts` 能力矩阵 21→22（`subagents.native`）+ v1 `subagents: {}` 客户端能力声明；既有「21 项」断言/措辞全量回填。
6. **子会话内审批/问询不遗漏**：统一交互区（session 级）呈现并标注所属子会话、可跳转钻取（PRD 功能点 6，裁决 D10 补齐提案缺口）。

全链路 TDD（红-绿-重构），实现顺序、文件清单与验收口径以本计划为准。

### 1.2 不在范围

（承接提案 §1.3「不在范围内」，本计划不拆解以下内容）

- 对子会话的直接操作：`session/cancel`（仅建模 `cancelSupported`）、子会话级 `session/resume|close|delete|list`（限制会话语义，平台不发起）。
- 历史导入链路（`acp:list-sessions` / `acp:load-session`）重建子会话树——导入消息维持扁平现状。
- `session_message` 作为「主会话 ↔ 子会话双向对话」的双侧展示（本期单归属，提案 D4）。
- 多 Plan 并行、只读 Terminal 流、上下文压缩等其余 Phase 2 变体（维持静默容忍）。
- 子会话独立计费/用量归因口径变更（用量仍按会话/容器/模型口径）。
- 前端路由化子会话页面、子会话内直接发消息/操作入口（本期只读）。

## 2. 实现顺序与依赖

```mermaid
flowchart TD
    P0[Phase 0 契约先行<br/>WS/GraphQL/observability 契约增量<br/>双写守卫先红] --> P1[Phase 1 agent-controller 协议面<br/>adapters scope 保留 + 三类变体解析<br/>+ capabilities 21→22 + fake-v2-agent<br/>T-SAGC* / T-SAGA* / T-SAGI* 先红]
    P1 --> P2[Phase 2 controller-api 树聚合与归属<br/>SubagentNode upsert + AcpMessage 归属<br/>+ session:subagent 发布 T-SAGSM* 先红]
    P2 --> P3[Phase 3 agent-api 查询/SSE/级联<br/>GraphQL + SSE subagents/subagent<br/>+ 交互归属落库 T-SAGQ* / T-SAGSSE* / T-SAGIN* 先红]
    P3 --> P4[Phase 4 agent-web 子会话树视图<br/>锚点卡片 / 钻取流 / 树导航 / 状态联动<br/>+ 启发式降级 T-SAGW* 先红]
    P4 --> P5[Phase 5 QA 收口<br/>tests/api API-SAG* + tests/e2e E2E-SAG1<br/>+ 「22 项」断言回填 + 全量回归]
    P5 --> P6[Phase 6 文档与领域模型回写收口]
```

- **依赖关系**：契约先行（Phase 0）是全量前置；agent-controller 协议面（Phase 1）产出 `scopeSessionId` 载荷，是 controller-api（Phase 2）联调前置；agent-api（Phase 3）依赖 Phase 2 的落库形态与 Redis 通道；agent-web（Phase 4）硬依赖 Phase 3 的 GraphQL/SSE 口径。
- **跨子项目依赖**：`contracts/`（§3.1）→ backend（§3.2）→ frontend（§3.3）；qa（§3.5）API 用例依赖 backend 就绪，E2E 依赖前端就绪。
- **发布顺序**（详见 §7.1）：**controller-api → agent-api → agent-gear → agent-web**（D14：新 controller-api 先于新 agent-gear 上报，防止 `subagent_update` 落 `default: type='text'` 污染主消息流）。
- **改动收敛**：改动集中在 `contracts/`、`packages/agent-controller/src/acp/`、`servers/controller-api/src/{models,services}`、`servers/agent-api/src/{models,graphql,services}`、`apps/agent-web/src/{components/session,graphql}` 与 `docs/knowledges/domain/`，随 `feature/20261206-native-subagent-tree` 同 PR（主 PR 自动更新）落地。

## 3. 子项目任务拆解（contract / backend / frontend / infra / qa）

> 精确文件改动：`新增` = 新建文件；`修改` = 存量文件改动。后端覆盖 agent-api / admin-api / controller-api / cloud-controller / agent-controller，前端覆盖 admin-web / agent-web；无改动的子项目显式标注「零改动」并给理由（不虚构任务）。

### 3.1 contract（契约先行，提案 §3 为冻结口径）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `contracts/agent-session-websocket.md` | 修改 | ① §2.1 事件总览（:23）措辞随增量同步；② **§2.7 `acp:message`（Controller→Server，:324-354）payload 增 `scopeSessionId?: string`**（= 通知级 `sessionId`，子会话作用域为子会话 id，缺省=主会话流）+ AcpMessage 可为 `subagent_update`/`session_message*` 变体说明；③ §2.7 前向兼容口径（:348）**收窄**：`subagent_update`/`session_message`/`session_message_chunk` 移出静默容忍清单，其余变体维持；④ 新增 §2.7.2「`subagent_update` 元事件」（对齐 §2.7.1 `session_info_update` 口径：不落消息流、upsert 子会话节点快照、截断 `title≤200`/`description≤2000`/`cwd≤1024`）；⑤ §2.19 `acp:permission`（:688）与 §2.31 `acp:elicitation`（:917）载荷增可选 `scopeSessionId`（裁决 D10）；⑥ `AgentCapabilitySnapshot`「21 项」措辞（:208-209）→ **22 项**（新增 `subagents.native`）；⑦ SSE（§4.x）事件表增 `subagents`（初态全量树快照）/ `subagent`（增量），`message` 载荷注明 `subagentId`/`subagentPath` | 提案 §3.2 / D10 |
| `contracts/agent-session.graphql` | 修改 | 新增 `enum SubagentState { running requires_action idle }`、`type SubagentNode`（提案 §3.3 字段表逐字段）；Query 增 `sessionSubagents(sessionId: ID!): [SubagentNode!]!`；`sessionMessages` 增 `subagentId: String` 参数（:635）；`AcpMessage` 增 `subagentId: String` / `subagentPath: [String!]!`（:513-521）；`SessionInteraction` 增 `subagentId: String`（裁决 D10）；「21 项」注释（:464）→ 22 项 | 提案 §3.3 / D10 |
| `contracts/observability.md` | 修改 | §2 字段字典上下文字段组（:36）增可选 **`subagentId`**（与 `sessionId` 同组，随 `runWithLogContext` 传播）；组件名 `acp-subagent` 事件口径注记（announce/终态/上限/乱序兜底 → `info`/`warn`，chunk 级 → `debug`）——**契约先行，改完契约再改实现** | 提案 §7.3 / §6.2 约束 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 契约↔手写 schema 双写守卫扩展（**先红**）：`SubagentState`/`SubagentNode`/`sessionSubagents`/`sessionMessages.subagentId`/`AcpMessage.subagentId`/`SessionInteraction.subagentId` 双向同现 | F10 |

### 3.2 backend

#### agent-controller / agent-gear（协议适配层 + 能力上报）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/adapters/types.ts` | 修改 | `AcpAdapterCallbacks.onUpdate`（:115）签名扩为 `onUpdate(update, scope?: { scopeSessionId?: string })`（D1，第一参不变）；permission/elicitation 请求回调同口径携带 scope | 提案 §3.1 / D1 |
| `packages/agent-controller/src/acp/adapters/v2-adapter.ts` | 修改 | ① `IGNORED_PHASE2_UPDATES`（:51-64）移出 `subagent_update`/`session_message`/`session_message_chunk` 三项（命中点 :331-337 改为解析透传）；② `handleSessionUpdate`（:237）把通知级 `sessionId` 作为 `scopeSessionId` 传入 `onUpdate`（:263-327 各调用点；:253 `onReplayComplete` 行为不变）；③ `session/request_permission`、elicitation 请求处理器透传请求级 `sessionId` 作 scope（D10） | 提案 §3.1/F2 |
| `packages/agent-controller/src/acp/adapters/v1-adapter.ts` | 修改 | `session/update` 通知（:35-44）保留 `params.sessionId` 作 scope 透传（三类变体 v1 下同口径；未知变体透传现状不变）；permission/elicitation 请求处理器同 v2 | 提案 §3.1/D6 |
| `packages/agent-controller/src/acp/bridge.ts` | 修改 | ① `onUpdate` 回调（:872）接收 scope；② `sendUpdate()` `acp:message` 载荷（:1392-1397）增 `scopeSessionId`；③ 三类变体在 `sessionUpdate` switch 走 `sendUpdate` 透传（元事件语义归 controller-api，D2）；④ `requestPermission`（:1183-1215）/`unstable_createElicitation`（:1246-1305）的 `acp:permission`/`acp:elicitation` 载荷增 `scopeSessionId`（D10） | 提案 §3.2/F3 |
| `packages/agent-controller/src/acp/capabilities.ts` | 修改 | 七结构 +1：`CLIENT_CAPABILITIES`（:34）增 v1 `subagents: {}`（negotiator.ts:170-177 / v2-adapter.ts:214 自动消费）；`PLATFORM_SUPPORT` 增 `'subagents.native': 'full'`；`FEATURE_IDS` 21→22（追加第 22 位 `subagents.native`）；`SOURCE_FIELD` 增 `agentCapabilities.subagents`；`declaredMapV1` 判定 `agentCapabilities.subagents` 非空 ⇔ supported；`declaredMapV2` baseline 恒 supported；「21 项」注释（:321/:328/:338）→ 22 项 | 提案 §3.2 |
| `packages/agent-controller/src/acp/sync-bridge.ts` | 不改（仅确认） | 历史导入链路维持扁平（范围外），`sessionId: ''` 现状不变 | 提案 §1.3 |
| `packages/agent-controller/src/acp/__fixtures__/fake-v2-agent.mjs` | 修改 | 增 `subagent_update` / `session_message` / `session_message_chunk` 字节流模式：prompt 关键词分支驱动（仿 `unknown-updates` :283-295），覆盖**嵌套子会话**（sub-1→sub-2→sub-3）、**乱序**（消息先于 announce）、patch 三态（缺省/null/替换）、终态（idle+stopReason）、超限/超长变体 | 提案 §9/F15 |

#### controller-api（树快照聚合 + 消息归属 + 通道）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/controller-api/src/models/subagent-node.ts` | 新增 | `SubagentNode` schema：提案 §4.1 字段表逐字段（sessionId/subagentId/parentSubagentId/path/title/description/state/stopReason/cancelSupported/toolCallId/cwd/startedAt/endedAt/stateChangedAt/history）；索引 `{sessionId,subagentId}` unique、`{sessionId,path}` multikey、`{sessionId,createdAt}`；无 `userId`/`tenantId`（仅会话归属鉴权） | 提案 §4.1 |
| `servers/controller-api/src/models/acp-message.ts` | 修改 | 增 `subagentId`（String，可空，index）/ `subagentPath`（[String]，默认 []）；索引追加 `{sessionId,subagentId,createdAt}` | 提案 §4.1 |
| `servers/controller-api/src/services/acp-session-manager.ts` | 修改 | ① `handleControllerMessage`（:404-418）签名增 `scopeSessionId`，per-session 串行队列（:146-149/:406-417）不动；② **`subagent_update` 元事件处理**（仿 `session_info_update` :461-476）：announce（新节点 `startedAt=now`，`path`=父 path+自身，父=scope 对应节点、scope 为主会话/未知→根+warn）/ patch（`$set` 仅提供字段，缺省不变/null 清除）/ 终态收敛（`state=idle` 写 `endedAt`+`stopReason`，同态幂等忽略）/ 乱序占位（scope 消息先于 announce 建占位节点）/ 上限 500 拒建新节点 + warn / `history` 滚动 50 条；`title≤200`/`description≤2000`/`cwd≤1024` 截断 + debug 日志；③ 消息类更新落库写 `subagentId`/`subagentPath`（归属优先级 5.2 四级，D4）；upsert 键扩展 `subagentId`（:509-539，键 `{sessionId, subagentId, messageId, direction, 'content.sessionUpdate'}`，触发面扩 `session_message`）；④ `publish('session:subagent', { sessionId, subagent })`（新增，仿 :1388-1393）+ `session:message` 载荷天然携带 `subagentId`/`subagentPath`；⑤ `cleanupFailedSession`（:350-363）级联增 `SubagentNode.deleteMany({sessionId})`；⑥ `logger.child({ component: 'acp-subagent' })`（announce/终态/上限/占位 → `info`/`warn`，chunk 级 → `debug`） | 提案 §5.1/§5.2/F5 |
| `servers/controller-api/src/services/socketio.ts` | 修改 | `acp:message`（:512-519）透传 `payload.scopeSessionId`；`acp:permission`（:345）/`acp:elicitation`（:369）载荷增 `scopeSessionId` 透传至 manager（D10） | F13 |
| `servers/controller-api/src/services/permission-manager.ts` / `elicitation-manager.ts` | 修改 | `permission:request`（`permission-manager.ts:37`）/`elicitation:request`（`elicitation-manager.ts:52`）发布载荷增 `scopeSessionId`（供 agent-api 归属落库） | D10 |

#### agent-api（查询 / SSE / 级联 / 交互归属）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `servers/agent-api/src/models/subagent-node.ts` | 新增 | `subagentnodes` 集合**只读镜像**（与 controller-api 同构字段，只读，写方唯一 controller-api） | 提案 §4.1 |
| `servers/agent-api/src/models/acp-message.ts` | 修改 | 与 controller-api **同步演进**增 `subagentId`/`subagentPath` + 索引（F6 双服务同构约束） | 提案 §4.1 |
| `servers/agent-api/src/models/session-interaction.ts` | 修改 | 增 `subagentId`（String，可空，index）——归属子会话 id，null = 主会话/不可归属（D10） | D10 |
| `servers/agent-api/src/graphql/schemas/session.ts` | 修改 | 手写 schema 双写 `SubagentState`/`SubagentNode`/`sessionSubagents`/`sessionMessages(subagentId)`/`AcpMessage.subagentId`/`subagentPath`/`SessionInteraction.subagentId`（视图默认 resolver，不新增类型级 resolver，规避 `resolvers/index.ts` 登记陷阱，F10） | 提案 §3.3 |
| `servers/agent-api/src/graphql/resolvers/session.ts` | 修改 | `sessionSubagents` resolver（归属校验同 `sessionMessages`：`actorFilter` + `Session not found` 逐字，只读会话允许）；`sessionMessages`（:194-207）透传 `subagentId` | 提案 §3.3 |
| `servers/agent-api/src/services/session.ts` | 修改 | ① `getMessages`（:1503-1523）增 `subagentId` 过滤：缺省 = 主会话流（`subagentId: null`），指定 = 该子会话流，未知 id → 空列表（回放容忍不报错）；`before`/`limit` clamp（1–100）口径不变；② 新增 `getSubagents(sessionId, userId)`（按 `path`/`createdAt` 升序，含占位节点）；③ `mapMessage`（:1817-1828）透出 `subagentId`/`subagentPath`；④ `delete()`（:1482-1483）级联增 `SubagentNode.deleteMany({sessionId})` | 提案 §3.3/§3.5 |
| `servers/agent-api/src/services/session-import.ts` | 修改 | 级联增 `SubagentNode.deleteMany`（:137-138）；导入重放维持扁平消息现状（范围外，不重建树） | 提案 §3.5 |
| `servers/agent-api/src/services/permission-subscriber.ts` / `elicitation-subscriber.ts` | 修改 | 消费 `permission:request`/`elicitation:request` 时写 `SessionInteraction.subagentId`（scope 命中→写入；无 scope 按 `toolCallId` 命中 `SubagentNode.toolCallId` 锚点回填；均无→null） | D10 |
| `servers/agent-api/src/services/session-sse.ts` | 修改 | ① 连接初态突发顺序：`history`（:106）→ `status`（:107）→ **`subagents`（新增，全量树快照，恒发，空数组=无原生子会话）** → title 补发（:109-115；两 write 间禁 await 口径不变）；② 订阅 Redis `session:subagent`（仿 `session:message` :117-133）按 sessionId 过滤转发 SSE `subagent` 事件；③ `message` 事件载荷天然携带 `subagentId`/`subagentPath` | 提案 §3.4 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | 双写守卫（**先红**，Phase 0） | F10 |

#### admin-api（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-api` | 零改动 | `subagentnodes`/子会话消息不设 `userId`/`tenantId`、不挂租户插件（提案 §3.5），访问控制完全依赖会话归属校验；无计费/凭证/模型面变更 |

#### cloud-controller（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `cloud-controller` | 零改动 | 无新工作负载/Secret/K8s 面；`harness:models`、会话消息链路均不经云电脑控制器；无部署面变更 |

### 3.3 frontend

#### agent-web（子会话树视图 + 降级 + 交互标注）

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `apps/agent-web/src/graphql/queries.ts` | 修改 | 新增 `GET_SESSION_SUBAGENTS`（`sessionSubagents` 全字段）；`GET_SESSION_MESSAGES`（:226-238）增 `subagentId` 变量；`GET_SESSION_INTERACTIONS`（:240-274）选择增 `subagentId`；`pnpm run graphql:codegen` 重生成 `src/graphql/generated/*` | F12 |
| `apps/agent-web/src/graphql/types.ts` | 修改 | 新增 `SubagentNodeData`；`AcpMessageData`（:739-747）增 `subagentId`/`subagentPath`；`SessionInteractionData`（:1100-1120）增 `subagentId` | F12 |
| `apps/agent-web/src/components/session/subagent-state.ts` | 新增 | 纯函数单源：状态五态词表映射（D8：执行中/需交互/已完成/已取消/失败，语义色 primary/warning/success/muted/destructive）、祖先链「执行中」脉络派生（按 `path`）、兜底命名「子会话 #n」、耗时计算 | PRD 功能点 1/3 |
| `apps/agent-web/src/components/session/subagent-anchor.ts` | 新增 | 纯函数：锚点关联（D7：`_meta.toolCallId` 优先 → 启发式回填（父流内最近未关联的 `kind=other` 且 `rawInput.subagent_type` 非空工具调用，title/description 匹配优先）→ 无锚点 null）；不改动 `group-messages.ts` 启发式判定（逐字保留） | 提案 §5.4 |
| `apps/agent-web/src/components/session/SubagentAnchorCard.tsx` | 新增 | 主对话流锚点卡片（复用 `AcpCard` 底座）：名称（兜底「子会话 #n」）、状态徽标五态、耗时（`tabular-nums`）、展开摘要、钻取入口；`data-testid="subagent-anchor-<subagentId>"` | PRD 功能点 1 |
| `apps/agent-web/src/components/session/SubagentDrilldownPanel.tsx` | 新增 | 子会话只读钻取视图（Sheet 右侧抽屉，`WorkflowInspectorDrawer` 先例）：面包屑层级路径 + `SubagentTreeNav` + 消息流（`GET_SESSION_MESSAGES(subagentId)` 游标滚动加载）+ 嵌套锚点卡片同构渲染 + 逐层钻取/返回 | PRD 功能点 2/3 |
| `apps/agent-web/src/components/session/SubagentTreeNav.tsx` | 新增 | 树形层级列表（按 `path` 排序）+ 各节点状态徽标 + 祖先链状态联动；点击钻取/返回任意层级 | PRD 功能点 3 |
| `apps/agent-web/src/components/session/MessageList.tsx` | 修改 | `renderGroup`（:354-467）`sub_agent` 组（:434-442）路由：**会话级互斥**（D7）——有原生节点且锚点命中 → `SubagentAnchorCard` 替换 `SubAgentCard`；有原生节点无锚点 → 树面板列表入口；无原生节点 → `SubAgentCard` 逐字降级；子会话流内嵌套锚点与主对话流同构 | PRD 功能点 5 |
| `apps/agent-web/src/components/session/SessionView.tsx` | 修改 | ① 初态增 `GET_SESSION_SUBAGENTS`；② SSE 增 `subagents`（树快照整组替换）/`subagent`（增量 upsert，按 `subagentId`）事件处理（仿 :458-504）；③ 钻取状态（打开/返回/层级导航，组件态不进 URL，D9）；④ 刷新/重连经 GraphQL 兜底完整还原 | PRD 功能点 4 |
| `apps/agent-web/src/components/session/InteractionCard.tsx` | 修改 | 「来自子会话：X」标注 + 点击跳转对应子会话钻取（`interaction.subagentId` 非空时）；折叠/钻取/刷新不影响可见性与可操作性（交互区为 session 级查询，现状零改动） | PRD 功能点 6/D10 |
| `apps/agent-web/src/components/session/AgentCapabilityPanel.tsx` | 修改 | `FEATURE_LABELS`（:11-33）增 `subagents.native` → 「原生 Subagent 子会话树」（随 `AGENT_FEATURE_ORDER` 自动第 22 行）；既有 21 行断言回填 22 | F1/D12 |
| `apps/agent-web/src/constants/agentFeatures.ts` | 修改（仅确认） | `AGENT_FEATURE_ORDER = FEATURE_IDS` 自动 22 项，零改动 | F1 |
| `apps/agent-web/src/components/session/SubAgentCard.tsx` / `group-messages.ts` | 零改动（逐字保留） | 启发式判定（`kind==='other' && rawInput.subagent_type`）与卡片文案（`提示词`/`执行结果`/`子 Agent：${subagentType}`）零回归红线 | F11/PRD 功能点 5 |

#### admin-web（零改动）

| 子项目 | 判定 | 理由 |
|---|---|---|
| `admin-web` | 零改动 | 子会话树、能力面板、交互区均为 agent-web 会话页运行面；管理后台无会话消息流视图 |

### 3.4 infra（部署 / 迁移 / 可观测性 / 环境变量）

| 项 | 改动 | 内容 | 依据 |
|---|---|---|---|
| 数据迁移 | **零迁移脚本** | 见 §6：`subagentnodes` 为新集合（autoIndex）；`acpmessages.subagentId/subagentPath`、`sessioninteractions.subagentId` 可空纯增量 + schema 索引 autoIndex；无存量回填 | §6/D13 |
| 结构化日志 | 修改 | `component: 'acp-subagent'`（controller-api）；事件 `subagent.announce`/`subagent.patch`/`subagent.terminal`/`subagent.placeholder`/`subagent.limit_exceeded`（生命周期至多一次 `info`，上限/乱序兜底 `warn`，chunk 级 `debug`）；字段 `sessionId`/`subagentId`/`state`/`durationMs`；错误进 `err`；`_meta` 仅约定键可读、不整体透出 | 提案 §7.3 |
| 可观测契约 | 修改 | `contracts/observability.md` §2 字段字典增 `subagentId`（先契约后实现，§3.1）；`session:subagent` 发布按批次 span + `messaging.batch.message_count`（沿用 `session:message` 口径，不逐条开 span） | 提案 §7.3 |
| 环境变量 | **零新增** | 复用 `MONGODB_URI` / `REDIS_URL` / `OTEL_*`；无灰度开关（能力协商 + v1 降级天然门控，不支持 Agent 忽略 `subagents: {}` 声明行为不变） | §7.4 |
| 部署 | 顺序发版 | controller-api → agent-api → agent-gear → agent-web（§7.1/D14）；无新服务/新 K8s manifest/新 workload | §7.1 |

### 3.5 qa（测试）

> 命名空间 **SAG**（Subagent tree）：`T-SAG*` 单测 / `API-SAG*` API 集成 / `E2E-SAG*` E2E；`T-SUB*` 已被 20261112 交互卡片占用（`permission-subscriber.test.ts`），避让（D11）。

| 文件 | 改动 | 内容 | 依据 |
|---|---|---|---|
| `packages/agent-controller/src/acp/capabilities.test.ts` | 修改/扩展 | **T-SAGC1~N**：`subagents.native` v1 声明/未声明归一化、v2 恒 supported、22 项快照顺序 == `FEATURE_IDS`、`CLIENT_CAPABILITIES.subagents` 声明 | §5 |
| `packages/agent-controller/src/acp/adapters/adapters.test.ts` | 修改/扩展 | **T-SAGA1~N**：三类变体移出忽略清单、`scopeSessionId` 透传（通知级 `sessionId`）、v1/v2 等价、其余 Phase 2 变体维持静默容忍 | §5 |
| `packages/agent-controller/src/acp/dual-stack.integration.test.ts` | 修改/扩展 | **T-SAGI1~N**：fake-v2-agent 字节流（嵌套子会话/乱序/patch 三态/终态）经 bridge 上报载荷断言（`scopeSessionId` 齐全） | §5 |
| `packages/agent-controller/src/acp/bridge.test.ts` | 修改/扩展 | **T-SAGB1~N**：`acp:message` 载荷 `scopeSessionId`、`acp:permission`/`acp:elicitation` scope 透传、resume 不全量回放口径不变 | §5 |
| `servers/controller-api/src/services/acp-session-manager.test.ts` | 修改/扩展 | **T-SAGSM1~N**：announce/patch（缺省/null/替换）/终态收敛与复活/乱序占位/500 上限/截断、消息归属四级、upsert 幂等、`session:subagent` 发布、级联删除 | §5 |
| `servers/controller-api/src/models/*.test.ts`（如需） | 新增/扩展 | **T-SAGM1~N**：`{sessionId,subagentId}` unique、`history` 滚动 50 | §5 |
| `servers/agent-api/src/services/session.test.ts` | 修改/扩展 | **T-SAGQ1~N**：`getMessages(subagentId)`（缺省/指定/未知 id 空列表/clamp）、`getSubagents` 排序、`mapMessage` 增量字段、delete 级联 | §5 |
| `servers/agent-api/src/services/session-sse.test.ts`（或既有 SSE 测试） | 修改/扩展 | **T-SAGSSE1~N**：初态 `subagents` 顺序（history→status→subagents）、`subagent` 增量转发、空数组语义 | §5 |
| `servers/agent-api/src/services/permission-subscriber.test.ts` / `elicitation-subscriber.test.ts` | 修改/扩展 | **T-SAGIN1~N**：`SessionInteraction.subagentId` 写入（scope 命中/锚点回填/无归属 null） | §5 |
| `servers/agent-api/src/graphql/schemas/session.test.ts` | 修改 | **T-SAGSCHEMA1**：契约↔手写 schema 双写守卫（先红） | §3.1 |
| `apps/agent-web/src/components/session/__tests__/`（新增 `SubagentTree.test.tsx` / `subagent-state.test.ts` / `subagent-anchor.test.ts` 等） | 新增 | **T-SAGW1~N**：状态五态词表与祖先链联动、锚点关联三级、兜底命名「子会话 #n」、钻取/返回/树导航、刷新还原、嵌套同构渲染 | §5 |
| `apps/agent-web/src/components/session/__tests__/MessageList.*.test.tsx` | 修改/扩展 | **T-SAGW-R1~N**：降级路由三态（原生锚点/原生无锚点/启发式逐字）、`SubAgentCard` 文案零回归断言 | §5 |
| `apps/agent-web/src/components/session/__tests__/SessionView.*.test.tsx` | 修改/扩展 | **T-SAGW-S1~N**：SSE `subagents`/`subagent` 事件处理、滚动加载 `subagentId` 分页 | §5 |
| `apps/agent-web/src/components/session/__tests__/InteractionCard.test.tsx` | 修改/扩展 | **T-SAGW-I1~N**：「来自子会话」标注 + 跳转；无归属不标注 | §5 |
| `tests/api/src/controller-api/acp-subagent-tree.test.ts` | 新增 | API 集成 **API-SAG1~5/9/12**（树聚合/归属/上限/零回归） | api-spec |
| `tests/api/src/agent-api/session-subagents.test.ts` | 新增 | API 集成 **API-SAG6~8/10/11**（查询/SSE/交互归属/能力 22 项） | api-spec |
| 既有断言回填（F1 清单） | 修改 | 「21 项」→ 22 项：`tests/api/src/controller-api/acp-real-capabilities.test.ts:215-216`、`tests/e2e/src/session-capabilities.spec.ts:165/175-177`、`apps/agent-web/src/components/session/__tests__/AgentCapabilityPanel.test.tsx:54-55/67/193`、契约措辞（`agent-session-websocket.md:208-209`、`agent-session.graphql:464`） | D12 |
| `tests/e2e/src/session-subagent-tree.spec.ts` | 新增 | E2E **E2E-SAG1**（黄金路径：触发嵌套子会话→锚点卡片实时状态→钻取两层→刷新还原；单需求 ≤1~2 条，`@smoke`，`isolated`） | §5 |

## 4. TDD 与 DDD 落点

### 4.1 TDD 红-绿-重构落点

按 common-rules「TDD Workflow」红-绿-重构组织，每 Phase 先写测试（红）→ 最小实现（绿）→ 重构收敛单一来源：

- **红（先写测试）落点**：
  - 契约双写守卫（T-SAGSCHEMA1）→ Phase 0 先红（schema 未改即红）。
  - 协议面（T-SAGC\*/T-SAGA\*/T-SAGI\*/T-SAGB\*）→ Phase 1 先红（22 项归一化、scope 透传、fake 字节流）。
  - 树聚合与归属（T-SAGSM\*/T-SAGM\*）→ Phase 2 先红（announce/patch/终态/占位/上限/归属四级）。
  - 查询与推送（T-SAGQ\*/T-SAGSSE\*/T-SAGIN\*）→ Phase 3 先红。
  - 前端（T-SAGW\*）→ Phase 4 先红（状态词表、锚点三级、降级路由三态、刷新还原）。
- **绿（最小实现）**：仅写通过当前测试的代码，不预测未来测试。
- **重构**：全绿后收敛单一来源——树状态派生与词表单源（`subagent-state.ts`）、锚点关联纯函数（`subagent-anchor.ts`）、归属判定单源（controller-api `acp-session-manager`）、GraphQL 双写由守卫锁定。**RED 状态不重构。**
- **状态语义演进回填断言**（common-rules Test Pitfalls）：能力 21→22 后按 F1 清单全局检索「21 项」断言/措辞逐一回填；`subagent_update` 从「静默容忍」转一等处理后，检索既有静默容忍断言（`adapters.test.ts` Phase-2 变体用例）同步收窄。

### 4.2 DDD 领域模型落点（Domain Model Sync）

实现即领域模型落地（代码 > 契约 > 领域模型文档）。提案节点已按「方案预对齐 · Issue #681」同步 SubagentNode/AcpMessage/能力面；本计划 §8 D10 补充 **`SessionInteraction.subagentId` 交互归属**，已在本提交内同步领域模型（标注「方案预对齐」），实现期**以代码为准回写**：

- **50-会话与交互**（`00-上下文概览.md` + `01-聚合与实体.md`）：SubagentNode 聚合、AcpMessage 归属、`SessionInteraction.subagentId`（本计划补充，已预对齐）、`session:subagent` 领域事件 → 按实现回写字段/事件名逐字核对。
- **30-控制器**（`00-上下文概览.md`）：能力矩阵 21→22、三类变体归一化转发与 scope 保留、v1 `subagents` 客户端能力声明 → 按实现回写。
- **01-通用语言-术语表.md / 02-上下文地图.md**：原生 Subagent 子会话树术语、`session:subagent` 集成事件与 SSE `subagent`/`subagents` 增量 → 按实现回写。
- **00-领域模型库-索引.md**：无文档增删不改。
- **回写原则**：实现中发现代码事实与领域模型不一致，以代码为准回写修正；领域模型改动与本计划/实现同分支同 PR，PR 描述列出受影响文档。

## 5. 测试矩阵

> 命名空间 **SAG**（D11）。方法组合沿用「真实握手 + fake v2 agent 协议字节流 + 全链路 stub」三层覆盖（Test Pitfalls）。

| 层 | 用例 ID | 覆盖行为 | 断言要点 |
|---|---|---|---|
| 单测（capabilities） | T-SAGC1~2 | `subagents.native` 双栈归一化 | v1 `agentCapabilities.subagents` 非空→supported / 空→unsupported；v2 恒 supported；22 项顺序 == `FEATURE_IDS`；`CLIENT_CAPABILITIES.subagents` 出现在 initialize |
| 单测（adapters） | T-SAGA1~3 | 三类变体解析 + scope 保留 | v2 三类变体不再命中忽略清单；通知级 `sessionId` → `scopeSessionId`；v1 透传同口径；`plan_update` 等其余 Phase 2 变体仍静默 |
| 单测（fake 字节流） | T-SAGI1~4 | 端到端归一化 | 嵌套三子会话、乱序（消息先于 announce）、patch 三态（缺省/null/替换）、终态+复活；bridge 上报载荷 `scopeSessionId` 齐全 |
| 单测（bridge） | T-SAGB1~2 | 载荷与请求 scope | `acp:message`/`acp:permission`/`acp:elicitation` 带 `scopeSessionId`；v2 resume 不全量回放口径不变 |
| 单测（controller-api） | T-SAGSM1~6 | 树聚合全分支 | announce（父=scope、根兜底+warn）/patch 幂等/终态收敛（`endedAt`+`stopReason`，同态忽略）与复活/乱序占位补全/500 上限拒建 + warn/history 滚动 50/截断 200/2000/1024 |
| 单测 | T-SAGSM7~9 | 消息归属 | 四级优先级（scope > recipient > sender > 主会话流）、单归属不迁移、`subagentPath` 取归属节点 `path` |
| 单测 | T-SAGSM10~11 | upsert 与发布 | `messageId`+`subagentId` upsert 幂等（重复回放不重复）；`session:subagent` 载荷 DTO；`session:message` 带 `subagentId`/`subagentPath` |
| 单测（agent-api） | T-SAGQ1~4 | 查询 | `getMessages(subagentId)` 缺省=主会话流/未知 id 空列表/clamp 1–100；`getSubagents` 排序含占位；归属校验 `Session not found` 逐字；只读会话允许 |
| 单测 | T-SAGSSE1~3 | SSE | 初态顺序 history→status→subagents（恒发、空数组语义）；`subagent` 增量 upsert；两 write 间无 await |
| 单测 | T-SAGIN1~3 | 交互归属 | scope 命中→`subagentId`；无 scope 锚点回填；均无不标注 |
| 契约双写 | T-SAGSCHEMA1 | 契约↔手写 schema | 六组新增项双向同现（先红） |
| 前端（unit） | T-SAGW1~4 | 状态与树派生 | 五态词表逐字（PRD 3.4）；祖先链「执行中」脉络；兜底「子会话 #n」；耗时 `tabular-nums` |
| 前端 | T-SAGW5~7 | 锚点与降级 | 锚点三级（`_meta.toolCallId`/启发式回填/无锚点）；降级路由三态互斥；`SubAgentCard` 文案逐字零回归 |
| 前端 | T-SAGW8~10 | 钻取与导航 | 两层以上逐层钻取/面包屑返回；嵌套锚点同构；滚动加载 `subagentId` 分页 |
| 前端 | T-SAGW11~12 | 还原与交互 | 刷新/重连树+状态+消息一致、无重复卡片/消息；交互卡「来自子会话」标注+跳转 |
| API 集成 | API-SAG1~12 | 见独立 spec | [[20261206-feat-native-subagent-tree-api-spec.md]] §4 |
| E2E | E2E-SAG1 | 黄金路径 | 嵌套子会话→锚点实时状态→钻取两层→刷新还原（`@smoke`，`isolated`，≤1~2 条） |
| 回归 | 既有全量 | 零回归 | ACP v1 会话启发式 `SubAgentCard` 逐字一致；其余 Phase 2 变体静默容忍不变；`session-capabilities`/`session.test.ts`/`acp-websocket.test.ts` 全绿（22 项断言回填后） |

> API 集成用例的**可独立执行**细则（范围/环境/数据准备/断言/失败判定）见独立交付物 [[20261206-feat-native-subagent-tree-api-spec.md]]。

## 6. 数据模型与迁移执行顺序

数据模型口径以提案 §4 为准；本节只给字段落点与迁移执行顺序（`SessionInteraction.subagentId` 为本计划 D10 补充，已预对齐领域模型）：

| 集合.字段 | 归属服务 | 现状 | 本计划口径 | 迁移 |
|---|---|---|---|---|
| `subagentnodes`（新集合） | controller-api（独占写）/ agent-api（只读镜像） | 不存在 | 提案 §4.1 字段表全量；索引 `{sessionId,subagentId}` unique、`{sessionId,path}` multikey、`{sessionId,createdAt}` | 无（新集合 + autoIndex） |
| `acpmessages.subagentId` | controller-api（写）/ agent-api（读） | 不存在 | 可空，index；null = 主会话流 | 无 |
| `acpmessages.subagentPath` | 同上 | 不存在 | `[String]` 默认 [] | 无 |
| `acpmessages` 索引 | 同上 | `{sessionId,createdAt}`、`{sessionId,messageId}` | 追加 `{sessionId,subagentId,createdAt}` | 无（autoIndex） |
| `acpmessages` upsert 键 | controller-api | `{sessionId, messageId, direction, 'content.sessionUpdate'}`（触发面 `agent_message`/`agent_thought`/`user_message`） | 键扩展 `subagentId`；触发面扩 `session_message`（D3） | 无（逻辑键，非索引变更） |
| `sessioninteractions.subagentId` | agent-api（独占写） | 不存在 | 可空，index；归属子会话 id，null = 主会话/不可归属（D10） | 无 |

**迁移执行顺序**：**无迁移脚本**。新集合与三项可空纯增量字段、两项 schema `index: true`（Mongoose autoIndex）均无唯一性冲突与存量回填需求（`{sessionId,subagentId}` unique 作用于空集合）→ **迁移阶段零步骤、零回滚脚本**，发布即生效。若后续需复合索引切换/历史回填，再按 agent-api 迁移规范新增 `NNN-kebab.ts` + co-located 测试 + 注册数组追加（F16 口径）。

## 7. 上线单

### 7.1 发布步骤

1. **前置**：契约评审确认（§3.1 三文件与实现双写全等，T-SAGSCHEMA1 先红后绿）；`contracts/observability.md` `subagentId` 字段字典落地；全量单测 + `pnpm run build` + `pnpm run lint` 全绿。
2. **发版顺序**（向后兼容，逐个发布，D14）：
   1. **controller-api**（树聚合/消息归属/session:subagent；无 `scopeSessionId` 的旧载荷走主会话流现状，容忍混部）；
   2. **agent-api**（GraphQL/SSE/级联/交互归属；新字段旧数据 null）；
   3. **agent-gear**（scope 保留、三类变体上报、能力 22 项、v1 `subagents: {}` 声明）；
   4. **agent-web**（锚点卡片/钻取/树导航/降级/交互标注）。
3. **灰度放量**：无开关；能力协商天然门控（不支持 Agent 忽略 `subagents: {}` 行为不变，v2 无 `subagent_update` 事件即无节点 → 前端自动降级）。先在 1~2 台主机升级 agent-gear 用 fake v2 / 真实支持 Agent 验证后全量。
4. **验证冒烟**：① 触发嵌套子会话，主对话流锚点卡片实时状态/耗时正确；② 钻取两层查看消息/思考/工具调用，返回层级正确；③ 刷新/重连树与消息完整还原、无重复；④ ACP v1 会话启发式卡片与现状逐字一致；⑤ 子会话内触发审批出现在统一交互区且标注所属子会话、可跳转；⑥ 能力面板 22 项含 `subagents.native`。

### 7.2 回滚方案

- **版本回退顺序**：agent-web → agent-gear → controller-api → agent-api（与发布相反）。回退 agent-gear 后不再上报三类变体与 scope，链路自然回到「无原生子会话」现状（前端自动降级启发式卡片，无脏数据）。
- **数据兼容**：新集合/字段纯增量可空（§6），回退后旧 schema 不识别即不读，无脏数据；`subagentnodes` 留库不清理（无害，供再次升级后还原）。
- **回退副作用**：已写入的 `acpmessages.subagentId` 旧版前端忽略（渲染按主会话流现状展示，可接受的降级展示面）；`sessioninteractions.subagentId` 同理。
- **降级兜底**：任何原生数据缺失/异常（空树、锚点全 null）都走启发式 `SubAgentCard` 逐字降级（D7），不会出现空白卡片或双重渲染。

### 7.3 监控告警

- **结构化日志**（pino，口径 `contracts/observability.md`）：`component: 'acp-subagent'`，事件 `subagent.announce`/`subagent.terminal`/`subagent.placeholder`/`subagent.limit_exceeded`；字段 `sessionId`/`subagentId`/`state`/`durationMs`；错误进 `err`；chunk 级仅 `debug`。
- **指标口径**（提案 §7.3）：子会话节点创建/终态计数、`session:subagent` 发布批次条数（`messaging.batch.message_count`）、SSE `subagent` 推送量、乱序占位发生率。
- **告警口径**：① `subagent.limit_exceeded`（500 上限）突增 → Agent 异常刷子会话，排查 Agent 侧；② `subagent.placeholder` 占位率突增 → 通道乱序/丢包排查；③ 归属不变量：`acpmessages.subagentId` 一经写入不得变更（出现迁移即 bug，测试 T-SAGSM8 锁定）；④ 消息流污染：主会话流出现 `sessionUpdate: 'subagent_update'` 的 `type='text'` 消息（混部窗口 D14 风险信号）。
- **不变量看护**：`_meta` 不整体透出（仅约定键 `toolCallId` 可读）；`title`/`description`/`cwd` 截断上限；子会话数据零越权可见面（仅会话归属鉴权）。

### 7.4 环境变量清单

| 变量 | 服务 | 新增/复用 | 缺省 | 说明 |
|---|---|---|---|---|
| — | — | **零新增** | — | 能力协商 + 降级路由天然门控，无需灰度开关 |
| `MONGODB_URI` | 全部 | 复用 | — | `subagentnodes`/`acpmessages`/`sessioninteractions` |
| `REDIS_URL` | controller-api / agent-api | 复用 | — | `session:subagent` / `session:message` / `permission:request` / `elicitation:request` 通道 |
| `OTEL_*` | 全部 | 复用 | — | 批次 span 与日志上下文（`subagentId` 随 `runWithLogContext` 传播） |

## 8. 代码事实核对（F）与计划期裁决（D）

### 8.1 代码事实核对（F）

以下为本计划核对的代码事实（与提案表述冲突处以本表为准，事实优先级 代码 > 契约 > 领域模型）：

| 编号 | 事实 | 位置 |
|---|---|---|
| F1 | `FEATURE_IDS` 现 21 项（`providers.manage` 为第 21 位）；`subagents.native` 需改七结构：`CLIENT_CAPABILITIES`（:34）、`PLATFORM_SUPPORT`（:42-64）、`FEATURE_IDS`（:67-89）、`SOURCE_FIELD`（:92-114）、`declaredMapV1`（:168-207）、`declaredMapV2`（:209-250）、「21 项」注释（:321/:328/:338）；「21 项」硬编码断言/措辞回填清单（D12）：`capabilities.ts:321/328/338`、`contracts/agent-session-websocket.md:208-209`、`contracts/agent-session.graphql:464`、`tests/api/src/controller-api/acp-real-capabilities.test.ts:215-216`（`toHaveLength(21)`）、`tests/e2e/src/session-capabilities.spec.ts:165/175-177`（`toHaveCount(21)`）、`apps/agent-web/src/components/session/__tests__/AgentCapabilityPanel.test.tsx:54-55/67/193`；`tests/api/src/agent-api/session-capabilities.test.ts:218` 用 `FEATURE_IDS.length` 自适应无需改 | `packages/agent-controller/src/acp/capabilities.ts` 等 |
| F2 | 三类变体现状：v2 `IGNORED_PHASE2_UPDATES`（`v2-adapter.ts:51-64`，12 项含 `subagent_update`/`session_message`/`session_message_chunk`）命中即 debug 静默忽略（:331-337）；v1 未知变体原样透传（`v1-adapter.ts:35-44` → `bridge.ts:1179-1182` `sendUpdate`）；**通知级 scope 被丢弃**：`v2-adapter.ts:237` `handleSessionUpdate(update, sessionId?)` 中 `sessionId` 仅用于 `onReplayComplete`（:253），全部 `onUpdate` 调用（:263-327）不带 scope；`AcpAdapterCallbacks.onUpdate` 签名无 scope（`types.ts:115`） | `packages/agent-controller/src/acp/` |
| F3 | `acp:message`（Controller→Server）载荷仅 `{ sessionId, message }`（`bridge.ts:1392-1397`）；controller-api 入口 `socketio.ts:512-519`（高频不开 span）→ `handleControllerMessage`（`acp-session-manager.ts:404-418`）；per-session 串行队列（:146-149 声明 / :406-417 实现）保「落库→推送」序 | `packages/agent-controller/src/acp/bridge.ts`、`servers/controller-api/src/services/` |
| F4 | `AcpMessage` upsert 键现状（`acp-session-manager.ts:509-539`）：仅 `agent_message`/`agent_thought`/`user_message` + 非空 `messageId` 触发 upsert（键 `{sessionId, messageId, direction:'output', 'content.sessionUpdate'}`，:517-523），其余（含 chunk）一律 `create`（:533-539）；chunk 行粒度落库、读侧（前端 `mergeMessageChunks`/`mergeToolCallMessages`）合并 | `servers/controller-api/src/services/acp-session-manager.ts` |
| F5 | `session_info_update` 元事件先例（`acp-session-manager.ts:461-476`）：不落 `AcpMessage`/不进消息流、截断（`SESSION_INFO_TITLE_MAX_LENGTH` :31）、同值幂等、`Session.findByIdAndUpdate` + `publishStatus` extra 白名单（:1395-1413，逐键判断）——`subagent_update` 元事件对齐此口径；契约 §2.7.1（`agent-session-websocket.md:356-368`） | 同上 |
| F6 | `models/acp-message.ts` 双服务**逐字节同构**（controller-api / agent-api 各 16 行）：字段 sessionId/direction/type/content/metadata/messageId；索引 `{sessionId,createdAt}`、`{sessionId,messageId}` **非唯一**（幂等靠 findOneAndUpdate 语义）——两服务改 schema 必须双侧同步 | `servers/*/src/models/acp-message.ts` |
| F7 | SSE 初态突发顺序与机制（`session-sse.ts`）：归属校验 404 `Session not found`（:27-31）→ 先注册连接（:80-85，防广播先于注册丢事件）→ `history`（:106，25 条）→ `status`（:107）→ title 补发（:109-115）；**write 间禁 await**（:90-91）；Redis `session:message` 订阅按 sessionId 过滤转发（:117-133）；事件行 `data: ${JSON.stringify({type,data})}\n\n`（:44） | `servers/agent-api/src/services/session-sse.ts` |
| F8 | `getMessages` 游标口径（`session.ts:1503-1523`）：归属校验 `actorFilter` + `GraphQLError('Session not found')`（:1506）；`limit` clamp 1–100 缺省 25（:1510）；`before` = `ObjectId $lt`（:1513-1515）；倒序取 + `reverse()`；`mapMessage`（:1817-1828）为出参装配点 | `servers/agent-api/src/services/session.ts` |
| F9 | 会话删除级联三路径：① agent-api `session.ts` `delete()`（:1482-1483 `AcpMessage.deleteMany` + `SessionInteraction.deleteMany`）；② `session-import.ts:137-138`（导入重放前清理）；③ controller-api `cleanupFailedSession`（`acp-session-manager.ts:350-363`，:356 `AcpMessage.deleteMany`）——`SubagentNode.deleteMany` 三路径同补（提案 §3.5 只列①②，F 表补③） | 见左 |
| F10 | 契约双写守卫与 resolver 登记陷阱：`graphql/schemas/session.test.ts` 直接解析契约 + 手写 schema + Mongoose schema 三方比对（describe 块 :28/:54/:84/:109/:173/:204/:251）；`resolvers/index.ts` 手工登记合并键——新增字段走视图默认 resolver 规避 | `servers/agent-api/src/graphql/` |
| F11 | 前端启发式基线（**逐字保留红线**）：`group-messages.ts` `sub_agent` 判定 = `kind==='other'` 且 `readRawInputObject(rawInput)?.subagent_type` 真值（:72-93/:104-122），按 `toolCallId` 归并且类型可由 `tool_call` 升级（:126-139）；`SubAgentCard.tsx` 文案：`title = description \|\| \`子 Agent：${subagentType}\``（缺省 `'sub-agent'`）、区块「提示词」/「执行结果」、原始区「输入」/「输出」（:14-53）；`MessageList.tsx` `renderGroup` 分发（:354-467，`sub_agent` :434-442）+ `mergedToolCalls`（:303-312）+ 滚动加载（:245-268） | `apps/agent-web/src/components/session/` |
| F12 | SessionView 数据与实时链路：`GET_SESSION`/`GET_SESSION_INTERACTIONS`（:341-351/:183-187）→ SSE `EventSource`（:448-504，`history` 整组替换 + `message` upsert + `status` 快照收敛）→ 滚动加载 `GET_SESSION_MESSAGES(before, limit 25)`（:839-878）；交互区渲染 = `MessageList` `interactions` prop（:1090-1099），实时刷新走 `useUserEventStream.onSessionInteraction` → refetch（:248-260）；toast 去重两式（签名 ref :634-653 / 状态转移 :662-670） | `apps/agent-web/src/components/session/SessionView.tsx` |
| F13 | 交互链路无 scope：`bridge.requestPermission`（:1183-1215）/`unstable_createElicitation`（:1246-1305）的 `acp:permission`/`acp:elicitation` 载荷仅 `sessionId: this.sessionId`（平台会话）+ `toolCall`/`options`/`toolCallId` 等；controller-api `socketio.ts:345/:369` → `permission-manager.ts:37` `permission:request` / `elicitation-manager.ts:52` `elicitation:request` → agent-api `permission-subscriber`/`elicitation-subscriber` 写 `SessionInteraction`（幂等 `interactionId`） | `packages/agent-controller/src/acp/bridge.ts`、`servers/controller-api/src/services/` |
| F14 | SDK `@agentclientprotocol/sdk` 2.12.0：`SessionMessageChunk = { messageId, content: ContentBlock }`，文档注释 **"A single content block appended to the message"（追加语义，非替换）**（`dist/v2/schema/types.gen.d.ts:4429-4437`）；`SubagentUpdate`/`SessionMessage`/`SessionMessageChunk` 双栈同构；`CLIENT_CAPABILITIES` 唯一出口 `capabilities.ts:34`（消费方 `negotiator.ts:170-177`/`v2-adapter.ts:214`） | `node_modules/@agentclientprotocol/sdk` |
| F15 | fake-v2-agent（310 行）：`--mode` 变体（v1/v2/mismatch/hang-resume/exit-resume）；prompt 关键词分支（`duplicate-idle` :238 / `permission` :250 / `slow` :269 / `unknown-updates` :283-295）；未知方法 fallthrough `result: {}`（:307-309）——新增变体须显式实现，防「空应答假绿」 | `packages/agent-controller/src/acp/__fixtures__/fake-v2-agent.mjs` |
| F16 | 测试落点：tests/api 按服务分目录（`src/controller-api/acp-websocket.test.ts:113-128` fake controller `register` 先例；`acp-real-*` 仅 `test:real` 跑）；tests/e2e Playwright `isolated`/`serial` 两 project（`playwright.config.ts:77-85`）；`T-SUB*` 已被 20261112 交互卡片占用（`permission-subscriber.test.ts:91-210`）→ 测试命名空间避让取 **SAG**（D11） | `tests/` |

### 8.2 计划期裁决（D）

| 编号 | 裁决 | 原因 |
|---|---|---|
| D1 | scope 传递形态：`onUpdate(update, scope?: { scopeSessionId?: string })`（第二参可选对象，第一参类型不变）；permission/elicitation 请求回调同口径；`sync-bridge`（历史导入）不传 scope 维持扁平（范围外） | F2；提案 §3.1「`onUpdate` 扩展携带 `scopeSessionId`」未定形态，取最小破坏签名 |
| D2 | 三类变体在 bridge **一律 `sendUpdate` 透传**，`subagent_update` 元事件语义完全由 controller-api 承担（announce/patch/占位/上限）；bridge 不维护本地树状态 | 提案 D5（元事件）+ D1（复用 `acp:message` 保序）；树状态单一写方，避免 bridge/controller-api 双状态漂移 |
| D3 | `session_message` 走既有快照 upsert 机制并扩键 `subagentId`（`{sessionId, subagentId, messageId, direction, 'content.sessionUpdate'}`，触发面 + `session_message`）；`session_message_chunk` 按 SDK **追加语义**（F14）沿用「行粒度 `create` + 读侧按 `messageId` 合并」现状口径（与 `agent_message_chunk` 一致），逻辑消息合并落在读侧；回放幂等由 v2 `resume()` 跳过全量回放保障（提案 §5.3 协同） | F4/F14；「追加语义 + upsert $set」会丢块、「upsert $push」回放即重复，行粒度 + 读侧合并与既有 chunk 口径一致、零新机制 |
| D4 | 消息归属优先级四级照提案 §5.2（scope > recipient 子会话 > sender 子会话 > 主会话流），**单归属一经写入不迁移**；`subagentPath` 取归属节点 `path`（占位节点 path 为其自身链，announce 补全时同步修正同 `subagentId` 消息的 `subagentPath`） | 提案 §5.2；不变量「归属不迁移」为测试红线（T-SAGSM8） |
| D5 | 乱序占位：占位节点 `startedAt` = 占位创建时间（首见 scope 消息时刻），announce 仅补全字段**不回写** `startedAt`（幂等）；上限 500 拒建新节点 + `warn`（既有节点更新不受限）；`history` 滚动 50 条 | 提案 §5.1；时间戳稳定避免前端耗时跳动 |
| D6 | SSE `subagents` 初态**恒发**（空数组 = 无原生子会话 → 前端启发式降级依据）；顺序 `history` → `status` → `subagents`；运行期 `subagent` 为增量 upsert 不全量重推 | 提案 §3.4「初态突发（history/status 之后）」；空数组语义使降级判定无需额外查询 |
| D7 | 前端降级路由**会话级互斥**（PRD 功能点 5「不混用」）：有 `SubagentNode` → 原生渲染（锚点命中替换 `SubAgentCard` / 无锚点走树面板入口）；无节点 → `SubAgentCard` 逐字降级；锚点优先级 `_meta.toolCallId` → 启发式回填（父流内最近未关联的 `kind=other` 且 `rawInput.subagent_type` 非空，title/description 匹配优先）→ 无锚点 null | 提案 §5.4；`group-messages.ts`/`SubAgentCard.tsx` 零改动（F11 逐字红线） |
| D8 | 状态词表五态映射单源 `subagent-state.ts`：`running`→执行中（primary）、`requires_action`→需交互（warning）、`idle`+`stopReason∈{cancelled,canceled}`→已取消（muted）、`idle`+`stopReason∈{error,failed,…}`→失败（destructive）、`idle` 其他→已完成（success）；祖先链「执行中」脉络由前端按 `path` 派生（提案 5.5，不落库）；stopReason 判别词表实现期按 SDK `ErrorStopReason` 枚举核对回写 | PRD 3.4 五态词面；提案 `SubagentState` 仅三态，失败/取消由 `stopReason` 派生 |
| D9 | 钻取载体 = **Sheet 右侧抽屉**（`WorkflowInspectorDrawer` 先例）+ 面包屑/树导航；钻取态存组件状态不进 URL（刷新后回主对话流，树/状态/消息完整还原后可重新钻取） | PRD 功能点 4 还原口径 = 树/状态/消息，不含面板开合态；避免路由化改造面 |
| D10 | **子会话内审批/问询归属（提案缺口补齐，PRD 功能点 6）**：请求级 scope 透传链（bridge `requestPermission`/`unstable_createElicitation` + `acp:permission`/`acp:elicitation` + `permission:request`/`elicitation:request` 增 `scopeSessionId`）→ agent-api 订阅方写 **`SessionInteraction.subagentId`**（可空纯增量，不引入 `subagentPath`，层级由 `SubagentNode.path` 提供）；无 scope 时按 `toolCallId` 命中 `SubagentNode.toolCallId` 锚点回填；均无 → null 不标注；统一交互区渲染、超时权威源（controller-api）与响应链路**零改动**（交互为 session 级，天然不因折叠/钻取遗漏）；领域模型随本计划 §4.2 预对齐 | PRD 功能点 6 两条验收需「可识别所属子会话 + 跳转」，提案 §3/§4 未建模交互归属（唯一提及为 §3.5 级联删除）；沿提案 scope 机制最小扩展，不改架构；方案预对齐模式与提案节点一致 |
| D11 | 测试命名空间 **SAG**：`T-SAGC/A/I/B/SM/M/Q/SSE/IN/SCHEMA/W*`、`API-SAG1~12`、`E2E-SAG1`；`T-SUB*`/`API-SI*` 等既有编号避让（F16 已检索） | 20261112 已占用 `T-SUB*` |
| D12 | 「21 项」→「22 项」断言/措辞按 F1 清单全量回填（含契约、单测、API、E2E、前端）；`session-capabilities.test.ts:218` 的 `FEATURE_IDS.length` 自适应断言保留 | common-rules「状态语义演进要回填测试断言」 |
| D13 | **零迁移脚本**：`subagentnodes` 新集合 + autoIndex；`acpmessages.subagentId/subagentPath`、`sessioninteractions.subagentId` 可空纯增量 + schema 索引 autoIndex；`{sessionId,subagentId}` unique 作用于空集合无冲突；无存量回填 | §6；F16 迁移先例 |
| D14 | 发布顺序 **controller-api → agent-api → agent-gear → agent-web**；混部窗口口径：旧 agent-gear 无 `scopeSessionId`/三类变体 → 新 controller-api 走主会话流现状；**新 agent-gear 先于新 controller-api 上报会污染主消息流**（`subagent_update` 落 `default: type='text'`，F5 现状缺口）→ 发布与回滚均保证 controller-api ⊇ agent-gear 版本序 | F5；§7.1/§7.2 |

## 9. 命令参考

```bash
# 单测（先红后绿）
cd packages/agent-controller && pnpm test -- src/acp/capabilities.test.ts src/acp/adapters/adapters.test.ts
cd packages/agent-controller && pnpm test -- src/acp/dual-stack.integration.test.ts src/acp/bridge.test.ts
cd servers/controller-api && pnpm test -- src/services/acp-session-manager.test.ts
cd servers/agent-api && pnpm test -- src/services/session.test.ts src/services/session-sse.test.ts \
  src/services/permission-subscriber.test.ts src/services/elicitation-subscriber.test.ts src/graphql/schemas/session.test.ts
cd apps/agent-web && pnpm test -- src/components/session

# 全量单测 / 构建 / lint
cd packages/agent-controller && pnpm test && pnpm run build && pnpm run lint   # 各包同理
cd apps/agent-web && pnpm run graphql:codegen && pnpm run graphql:check && pnpm run build && pnpm run lint

# API 集成测试（Aspire 编排，见 tests/api/AGENTS.md；细则见 api-spec）
aspire start && aspire wait admin-api agent-api controller-api
cd tests/api && API_URL=<agent-api>/graphql ADMIN_API_URL=<admin-api>/graphql \
  CONTROLLER_API_URL=<controller-api> INTERNAL_API_TOKEN=<token> \
  MONGODB_URI=<mongodb-uri> REDIS_URL=<redis-uri> \
  pnpm test -- src/controller-api/acp-subagent-tree.test.ts src/agent-api/session-subagents.test.ts

# E2E（串行，禁与 API 并行，见 tests/e2e/AGENTS.md）
cd tests/e2e && BASE_URL=<agent-web> API_URL=<agent-api>/graphql \
  CONTROLLER_API_URL=<controller-api> pnpm exec playwright test src/session-subagent-tree.spec.ts --workers=1
```

## 10. 风险与回滚

| 编号 | 风险 | 缓解 |
|---|---|---|
| R1 | SDK `subagent_update`/`session_message*` wire 形态为实验面，升级漂移 | 归一化收口 v2 适配器（D1/D2）；SDK 升级跑 T-SAGA\*/T-SAGI\* 回归 |
| R2 | fake-v2-agent fallthrough 空应答造成假绿（F15） | fixture 显式实现三类变体（嵌套/乱序/patch/终态）；T-SAGI1~4 锁定 |
| R3 | 消息归属竞态（announce 与消息先后、同 messageId 跨子会话） | per-session 串行队列（F3）+ 占位兜底（D5）+ 单归属不迁移（D4）；T-SAGSM7~11 + API-SAG3~5 |
| R4 | 消息流污染（`subagent_update` 落 `type='text'`） | 元事件不落消息流（D2/提案 D5）+ 发布顺序 D14 + 监控 §7.3 ④ |
| R5 | v1 启发式回归（降级路由误吞/双重渲染） | `group-messages.ts`/`SubAgentCard.tsx` 零改动红线（F11）+ 会话级互斥（D7）+ T-SAGW5~7 逐字断言 |
| R6 | 交互归属缺 scope（Agent 未带请求级 sessionId） | 锚点回填兜底 + 不标注降级（D10）；统一交互区可见性不受影响（PRD 功能点 6 核心诉求） |
| R7 | 22 项断言基线腐化（F1 清单漏改） | D12 统一回填 + `FEATURE_IDS.length` 自适应断言 + T-SAGC2 |
| R8 | 混部窗口（agent-gear 与 controller-api 版本错配） | D14 版本序约束 + 回滚反序；§7.3 ④ 污染监控 |
| R9 | 500 上限/截断被恶意放大（Agent 可控输入） | 防御性上限 + 截断 + warn 日志（提案 §5.1/§6.2）；API-SAG9 锁定 |
| R10 | SSE 初态/增量与 GraphQL 兜底不一致（刷新重复卡片/消息） | `subagents` 恒发（D6）+ 前端按 `subagentId`/消息 id upsert 去重；T-SAGW11 + API-SAG8 |

回滚：版本回退与数据兼容见 §7.2；零迁移（§6）无数据回滚负担；降级兜底（D7）保证任何异常回退启发式展示。

## 11. 验收 checklist

- [ ] 契约评审通过（§3.1 三文件落地：WS `scopeSessionId`/元事件/静默容忍收窄/`acp:permission`·`acp:elicitation` scope/22 项、GraphQL `SubagentNode`/`sessionSubagents`/`sessionMessages(subagentId)`/`SessionInteraction.subagentId`、observability `subagentId` 字段字典；双写守卫 T-SAGSCHEMA1 先红后绿）。
- [ ] 功能点 1（主对话流锚点卡片）逐条过：名称（兜底「子会话 #n」）/状态/耗时实时更新；展开摘要；钻取入口。
- [ ] 功能点 2（子会话消息流钻取）逐条过：消息/思考/工具调用完整、不混流；滚动加载历史；只读无操作入口。
- [ ] 功能点 3（嵌套树导航与状态联动）逐条过：两层以上逐层钻取/返回任意层级；树导航完整状态；下级状态变化上级「执行中」脉络联动。
- [ ] 功能点 4（刷新与重连还原）逐条过：树/节点状态/子会话消息一致；进行中实时续接；无重复卡片/消息。
- [ ] 功能点 5（旧协议降级）逐条过：v1 会话启发式卡片与现状逐字一致；原生数据可用时以原生为准不混用。
- [ ] 功能点 6（子会话内审批/问询）逐条过：统一交互区呈现 + 所属子会话标注 + 跳转；折叠/钻取/刷新不影响可见性与可操作性。
- [ ] 树聚合全分支 TDD 覆盖（announce/patch/终态收敛与复活/乱序占位/500 上限/截断），消息归属四级与「归属不迁移」不变量锁定。
- [ ] API 测试通过（API-SAG1~12，细则见 api-spec）；E2E 通过（E2E-SAG1）；既有套件全绿为零回归证明（含「22 项」断言回填）。
- [ ] 领域模型同步完成（§4.2 含 D10 `SessionInteraction.subagentId` 预对齐与实现期回写）；`contracts/` 与 `docs/knowledges/domain/` 同步更新（Issue #681 验收标准 5）。
- [ ] 上线单就绪（§7 发布顺序/回滚/监控告警/环境变量核对）；全量单测 + build + lint 全绿。

## 12. 相关文档

- 关联提案：[[../proposals/20261206-feat-native-subagent-tree.md]]（技术方案：契约 §3、数据模型 §4、核心机制 §5、决策 §6、非功能 §7、测试维度 §9）
- 关联 PRD：[[../../product/draft/20261206-native-subagent-tree.md]]（功能点 1~6、验收标准、异常与边界 §3.5）
- 独立测试 spec：[[20261206-feat-native-subagent-tree-api-spec.md]]（后端 API 集成测试：范围/环境/数据准备/用例断言/失败判定）
- 需求来源：[Deliay/z-agent-gear#681](https://github.com/Deliay/z-agent-gear/issues/681)（上游调研 [#623](https://github.com/Deliay/z-agent-gear/issues/623)、前置 [#644](https://github.com/Deliay/z-agent-gear/issues/644)）；主 PR：[Deliay/z-agent-gear#710](https://github.com/Deliay/z-agent-gear/pull/710)（`feature/20261206-native-subagent-tree` → `main`）
- 关联 Contract：`contracts/agent-session-websocket.md`（修改）、`contracts/agent-session.graphql`（修改）、`contracts/observability.md`（修改）
- 开发规范：`docs/engineering/common-rules.md`（TDD Workflow / Domain Model Sync / Test Pitfalls）、`docs/engineering/backend-rules.md`、`docs/engineering/frontend-rules.md`、`docs/engineering/ui-ux-standards.md`、`docs/engineering/plan/AGENTS.md`
- 领域模型文档：`docs/knowledges/domain/50-会话与交互/`、`30-控制器/`、`01-通用语言-术语表.md`、`02-上下文地图.md`
- 既有先例：`docs/engineering/proposals/20261201-feat-acp-dual-stack/`（双栈 Phase 1）、`docs/engineering/plan/20261112-feat-session-interaction-cards.md`（交互卡片链路）、`20261021-feat-acp-protocol-enhancement.md`（能力快照/门控）
