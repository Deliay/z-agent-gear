---
description: ACP 原生 Subagent 子会话树（#681 Phase 2）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖树快照聚合与消息归属（API-SAG1~5）、查询与实时推送（API-SAG6~8）、防御上限与交互归属（API-SAG9~11）、零回归（API-SAG12）
type: Permanent
---

# ACP 原生 Subagent 子会话树 - API 集成测试 Spec（spec-native-subagent-tree-api）

**功能名称**: 原生 Subagent 子会话树（ACP 能力演进 Phase 2，Issue #681）
**关联 PRD**: [[../../product/draft/20261206-native-subagent-tree.md]]
**关联实现计划**: [[20261206-feat-native-subagent-tree.md]]
**Spec 版本**: v1.0
**创建日期**: 2026-12-06
**作者**: ZeroAsh Agent
**feat-branch**: `feature/20261206-native-subagent-tree`
**领域模型影响**: 无（测试规格；被测链路与字段口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`、`01-聚合与实体.md`、`30-控制器/00-上下文概览.md`）

> 本 spec 是 [[20261206-feat-native-subagent-tree.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/controller-api/acp-subagent-tree.test.ts` 与 `tests/api/src/agent-api/session-subagents.test.ts` 落地全部用例。
> 契约口径以 [[../proposals/20261206-feat-native-subagent-tree.md]] §3 与 `contracts/agent-session-websocket.md` / `contracts/agent-session.graphql` 为准（错误文案与错误码逐字断言）。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 子会话树快照聚合 | fake controller 上行 `acp:message`（`subagent_update` 变体 + `scopeSessionId`）→ `subagentnodes` 落库（announce/patch/终态收敛/乱序占位/上限） | 功能点 1/3/4（树结构与状态） |
| 消息归属 | fake controller 上行 `session_message*` / 子会话作用域 `agent_message*`/`tool_call*` → `acpmessages.subagentId`/`subagentPath` 落库 | 功能点 2（钻取消息流） |
| 树与消息查询 | agent-api GraphQL `sessionSubagents` / `sessionMessages(subagentId)`（归属校验、游标 clamp、未知 id 容忍） | 功能点 2/3/4 |
| 实时推送与还原 | SSE `GET /api/session/:id/stream`：初态 `subagents` 突发、运行期 `subagent` 增量、`message` 带归属；刷新经 GraphQL 兜底 | 功能点 4（刷新/重连还原） |
| 交互归属 | fake controller 上行 `acp:permission`/`acp:elicitation`（带/不带 `scopeSessionId`）→ `sessioninteractions.subagentId` | 功能点 6（审批/问询不遗漏） |
| 防御上限与截断 | 超限节点（>500）拒建；`title`/`description`/`cwd` 超长截断 | 非功能（提案 §5.1/§6.2） |
| 能力上报 | 会话 `features` 22 项含 `subagents.native`（v1 声明/未声明归一化） | 提案 §3.2 能力面 |
| 既有回归面 | `acp-websocket.test.ts`、`session.test.ts`、`session-capabilities.test.ts` 等既有套件全量 | PRD §4.3 零回归 |

### 1.2 不在本 spec 范围

- UI 交互（锚点卡片、钻取面板、树导航、状态联动、交互卡标注）——由前端单测 `T-SAGW*` 与 E2E `E2E-SAG1` 覆盖（实现计划 §5）。
- ACP stdio JSON-RPC 字节流与 fake v2 agent 行为——wire 级覆盖在 `packages/agent-controller/src/acp/dual-stack.integration.test.ts`（`T-SAGI*`），本 spec 断言到 Socket.IO 事件层为止（fake controller 直接 `emit('acp:message', …)`）。
- v1 启发式 `SubAgentCard` 渲染文案——前端单测 `T-SAGW5~7` 逐字断言 + E2E 回归。
- 子会话直接操作（cancel/resume/close/delete/list，限制会话语义，范围外）；历史导入链路重建子会话树（范围外）。
- 真实 Agent（opencode 等）的原生子会话上报（依赖 Agent 侧能力）；真实环境验证列 infra 冒烟（实现计划 §7.1）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait admin-api && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
ADMIN_API_URL=http://localhost:10003/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm test   # 或 vitest run src/controller-api/acp-subagent-tree.test.ts src/agent-api/session-subagents.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` / `CONTROLLER_API_URL` | 必需 | agent-api GraphQL、fake controller Socket.IO（`register {key, hostname, version:'2.0.0'}` 先例） |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户引导（缺省整套显式报错） |
| `MONGODB_URI` | **核心用例必需** | `subagentnodes`/`acpmessages`/`sessioninteractions` 直写与断言（Aspire 自签 TLS 须带 `tlsAllowInvalidCertificates=true`）；缺省时仅 API-SAG6 浅断言可运行，其余显式 skip 并在标题标注 |
| `REDIS_URL` | 可选 | `session:subagent`/`session:message` 通道断言（SSE 转发链路） |
| — | — | 无 `ADMIN_API_URL` 依赖（无计费/凭证面）；无 GitHub/K8s/HARNESS_ENABLED 依赖；无新增环境变量 |

### 2.3 fake controller 应答清单（新增/扩展）

| 上行事件 | 变体 | 断言用途 |
|---|---|---|
| `acp:message`（`sessionUpdate:'subagent_update'`，无 `scopeSessionId`） | announce 根节点：`{sessionId:'sub-1', title, description, capabilities:{cancel:true}, state:{state:'running'}, cwd}` | 树快照（API-SAG1） |
| `acp:message`（`subagent_update`，`scopeSessionId:'sub-1'`） | announce 嵌套节点 `sub-2`（`scopeSessionId:'sub-2'` 再嵌套 `sub-3`） | 嵌套 path/parent（API-SAG2） |
| `acp:message`（`subagent_update` patch 变体） | 三态：缺省字段（不变）/ `title:null`（清除）/ `state:{state:'idle', stopReason:'cancelled'}`（替换+终态）；同态重复快照；`state:'running'` 复活 | patch/终态幂等（API-SAG1） |
| `acp:message`（`sessionUpdate:'agent_message'` 等，`scopeSessionId:'sub-1'`，先于 announce） | 乱序变体 | 占位兜底（API-SAG3） |
| `acp:message`（`sessionUpdate:'session_message'`） | 四变体：`recipientSessionId:'sub-1'`（无 scope）/ `senderSessionId:'sub-1'`（无 scope）/ 带 `scopeSessionId:'sub-2'`（与 sender 冲突）/ 均不命中 | 归属优先级（API-SAG4） |
| `acp:message`（`sessionUpdate:'session_message_chunk'`） | 同 `messageId` 多 chunk + 重复回放 | upsert 幂等/合并（API-SAG5） |
| `acp:permission` / `acp:elicitation` | 带 `scopeSessionId:'sub-1'` / 不带 / 带 `toolCallId` 命中锚点 | 交互归属（API-SAG10） |
| 超限/超长变体 | 第 501 个 `subagent_update`；`title` 300 字符 / `description` 3000 字符 / `cwd` 2000 字符 | 防御上限（API-SAG9） |
| （`startDelayMs` 延迟变体） | 任意 | 慢应答时序复跑（Test Pitfalls，防竞态假绿/假红） |

> 通用约定：fake controller 经主 WebSocket 与 controller-api 交互（`register` 先例，`tests/api/src/controller-api/acp-websocket.test.ts:113-128`）；`acp:start` 由 agent-api `createSession` 触发，fake 回 `acp:start:result` 后再注入上行 `acp:message`；断言以 **DB 文档（`MONGODB_URI`）为准**，GraphQL 回读与 SSE 接收为辅。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 会话 + fake controller（会话 running） | `createFrontUser` → `createControllerKey` + `register` → GraphQL `createSession` → fake 回 `acp:start:result` | 每用例独立（防树/消息互污） |
| F2 | 三层嵌套子会话树（`sub-1`→`sub-2`→`sub-3`，含 patch/终态序列） | fake 上行 `acp:message` 序列（§2.3） | API-SAG1/2/6/8 |
| F3 | 乱序序列（scope 消息先于 announce） | fake 上行顺序颠倒 | API-SAG3 |
| F4 | 归属四变体消息集（主会话流 2 条 + 子会话流各 2 条） | `session_message`/`session_message_chunk`/子会话作用域 `agent_message` | API-SAG4/5/7 |
| F5 | 交互（permission/elicitation × 带 scope / 无 scope 带锚点 `toolCallId` / 无 scope 无锚点） | fake 上行 `acp:permission`/`acp:elicitation` | API-SAG10 |
| F6 | 他人会话 / 只读会话 | 用户 B 建会话；`readOnlyReason` 会话（既有 fixture 先例） | API-SAG6/7 |
| F7 | 超限与超长输入 | 上行第 501 节点 + 超长字段变体 | API-SAG9 |
| F8 | 回归基线 | 既有套件运行 | API-SAG12 |

> 通用约定：GraphQL 用例经 `API_URL` 断言错误 code/文案**逐字**比对；树/消息/交互断言以 DB（`MONGODB_URI`）为准；`subagent_update._meta` 仅约定键可读，任何 GraphQL/SSE 回读**不得**整体透出 `_meta`（红线）。

## 4. 用例清单与断言

> 断言口径：错误码/文案/`SubagentState` 取值**逐字**比对；树构建不变量（path 计算、归属不迁移、幂等）逐条；「`_meta` 不整体透出」为安全红线（任一命中即用例失败）。

### 4.1 树快照聚合（API-SAG1~3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SAG1 | announce/patch/终态（黄金路径） | F1 → 上行 announce `sub-1`（title/description/capabilities/state=running/cwd）→ patch 三态（缺省字段不变、`title:null` 清除、`state:requires_action`）→ 同态重复 → `state:idle + stopReason:'cancelled'` → `state:running` 复活 | `subagentnodes` 单节点：announce 后 `startedAt` 非空、`path=['sub-1']`、`parentSubagentId=null`、`cancelSupported=true`、截断前字段逐字；patch 缺省字段不变、null 清除、替换生效；同态重复 `history` 不增、`stateChangedAt` 不变（幂等）；idle 写 `endedAt`+`stopReason`，`history` 滚动记录；复活清 `endedAt` 口径按实现（`endedAt` 保留/清除以提案 §5.1 状态机为准，实现期核对回写）；GraphQL `sessionSubagents` 字段逐字（`SubagentState` 枚举值） |
| API-SAG2 | 嵌套树与排序 | F2 三层 announce（各带正确 `scopeSessionId`） | `sub-2`：`parentSubagentId='sub-1'`、`path=['sub-1','sub-2']`；`sub-3`：`path=['sub-1','sub-2','sub-3']`；`sessionSubagents` 按 `path`/`createdAt` 升序；scope 未知父 → 挂根 + warn 日志（`component:'acp-subagent'`） |
| API-SAG3 | 乱序占位 | F3：先上行 `scopeSessionId:'sub-1'` 的 `agent_message`，后 announce `sub-1` | 占位节点先建（`state`/`title` 空、`startedAt`=占位时刻）；消息**不丢**（归属 `sub-1`）；announce 补全字段且 **`startedAt` 不回写**；终态后树/消息一致 |

### 4.2 消息归属与合并（API-SAG4~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SAG4 | 归属优先级四级 | F4 四变体上行 | scope 子会话 > `recipientSessionId` 子会话（`direction='input'`）> `senderSessionId` 子会话（`direction='output'`）> 主会话流（`subagentId=null`）；冲突变体（scope `sub-2` + sender `sub-1`）归属 `sub-2`；`subagentPath` = 归属节点 `path`；**归属一经写入不迁移**（后续同 `messageId` 更新不改 `subagentId`） |
| API-SAG5 | upsert 幂等与 chunk 合并 | 同 `messageId` 重复上行 `session_message` + 多 `session_message_chunk` + 整段回放 | `session_message` 按 `{sessionId, subagentId, messageId, direction, 'content.sessionUpdate'}` upsert 不重复；chunk 行粒度落库、同 `messageId` 读侧合并为一条逻辑消息（GraphQL `sessionMessages(subagentId)` 返回后按 `messageId` 合并口径核对）；回放收敛不重复不丢失 |

### 4.3 查询与实时推送（API-SAG6~8）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SAG6 | `sessionSubagents` 查询 | F2/F6 | 本会话全量节点（含占位）按 `path`/`createdAt` 升序；无子会话 → 空列表；他人会话 → `Session not found`（**逐字**，不泄露存在性）；只读会话允许读取 |
| API-SAG7 | `sessionMessages(subagentId)` | F4/F6 | `subagentId` 缺省 = 主会话流（仅 `subagentId:null` 行）；指定 = 该子会话流（不混流）；未知 id → 空列表（不报错）；`before`/`limit` 游标与 clamp（1–100，缺省 25）不变；`subagentId` 格式非法 → `BAD_USER_INPUT`；他人会话 → `Session not found` 逐字 |
| API-SAG8 | SSE 初态与增量 | F2 运行期建立 SSE 连接 + 继续上行 | 初态顺序 **`history` → `status` → `subagents`**（全量树快照，恒发；无子会话时为空数组）；运行期上行 → SSE `subagent` 事件（单节点 DTO upsert）；`message` 事件载荷携带 `subagentId`/`subagentPath`；刷新重连（新连接）后树/消息与断线前一致、无重复 |

### 4.4 防御上限与交互归属（API-SAG9~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SAG9 | 上限与截断 | F7 | 第 501 个节点**拒建** + `warn` 日志（`subagent.limit_exceeded`）；既有 500 节点 patch 更新不受限；`title` 截断 200、`description` 截断 2000、`cwd` 截断 1024（DB 实测长度）；`_meta` 不落库不透出 |
| API-SAG10 | 交互归属（PRD 功能点 6） | F5 三变体 | 带 `scopeSessionId:'sub-1'` → `sessioninteractions.subagentId='sub-1'`；无 scope 带锚点 `toolCallId`（命中 `SubagentNode.toolCallId`）→ 回填对应子会话；均无 → `subagentId=null` 不标注；GraphQL `sessionInteractions` 透出 `subagentId`；交互状态/超时/响应链路与现状一致（统一交互区可见性不因子会话折叠/钻取受影响——session 级查询口径） |
| API-SAG11 | 能力 22 项 | F1（fake initialize 声明 `agentCapabilities.subagents` 非空 / 空两变体）+ v2 baseline 变体 | `session.features` **22 项**含 `subagents.native`，顺序 == `FEATURE_IDS`；v1 声明非空 → `supported`、空/未声明 → `unsupported`；v2 恒 `supported`；`AgentCapabilitySnapshot.raw.clientCapabilities` 含 `subagents: {}` 声明 |

### 4.5 零回归（API-SAG12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-SAG12 | 零回归 | 既有套件全量（`acp-websocket.test.ts`、`session.test.ts`、`session-capabilities.test.ts`、`elicitation.test.ts`、`permission.test.ts` 等） | 全绿；**无 `scopeSessionId` 的旧载荷行为与现状逐字一致**（主会话流、无子会话节点、SSE 无 `subagents` 之外的行为变化）；其余 Phase 2 变体（`plan_update`/`terminal_*`/`compaction_*`/`notice` 等）维持静默容忍不变 |

### 4.6 回归（既有套件全量）

`tests/api` 既有全量 + `packages/agent-controller` 单测/集成 + `servers/*` 单测 + `tests/e2e/src/session-capabilities.spec.ts`（22 项断言回填后）—— 全绿为零回归证明。

## 5. 失败判定

1. **断言失败即用例失败**：错误码/文案/`SubagentState`/`subagentId` 逐字不匹配、树构建不变量破坏（path 计算错误、占位未补全、同态重复产生新 `history`、归属发生迁移）均判红。
2. **安全红线即失败**：任何 GraphQL / SSE / DB 回读出现 `_meta` 整体透出、`subagentnodes`/`sessioninteractions` 出现越权可见（他人会话可读）→ 立即判红并输出泄露路径（留证）。
3. **超时即失败**：fake 上行/SSE 事件超过用例上限未到达 → 失败并输出 fake 发送序列与 `subagentnodes`/`acpmessages` 文档快照（留证）。
4. **禁止静默跳过**：核心用例（API-SAG1 / API-SAG4 / API-SAG6 / API-SAG8）不允许 skip；其余 DB 依赖用例缺 `MONGODB_URI` 时显式 `skipIf` 且标题标注「(需 MONGODB_URI)」，套件汇总输出跳过清单。
5. **假失败甄别**：fake `startDelayMs` 变体复跑时序类用例（API-SAG3/5/8）确认非竞态假绿/假红；E2E 与 API 串行执行（禁并行）；SSE 事件断言留 ±2s 容差。
6. **幂等类用例**（API-SAG1 同态重复、API-SAG5 回放、API-SAG8 重连）以「第二次触发零二次副作用 + 状态稳定」为通过条件，不以返回值唯一判定。
7. **失败留证**：输出 fake 事件序列、`subagentnodes`（state/path/startedAt/endedAt/history）、`acpmessages`（subagentId/subagentPath/messageId）、`sessioninteractions`（subagentId/status）快照与 SSE 事件序列。
8. **归属不迁移守恒**：API-SAG4 断言同 `messageId` 后续更新不改 `subagentId`（出现迁移即红）；API-SAG10 断言已写入的 `subagentId` 不被后续交互事件改写。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 | 实现计划 §3.2（controller-api 树聚合）/ 提案 §5.1 状态机、§3.1 归一化规则 |
| §4.2 | 实现计划 §3.2（acp-message 归属）/ 提案 §5.2、§4.1 upsert 键 |
| §4.3 | 实现计划 §3.2（agent-api 查询/SSE）/ 提案 §3.3、§3.4、§5.3 |
| §4.4（API-SAG9） | 提案 §5.1 防御上限 / §6.2 截断约束 |
| §4.4（API-SAG10） | 实现计划 D10（PRD 功能点 6 归属补齐）/ PRD 功能点 6 |
| §4.4（API-SAG11） | 提案 §3.2 能力上报 / 实现计划 F1·D12 |
| §5 | common-rules「Test Pitfalls」/ 实现计划 §10 风险 R3/R10 |
| §3 | 实现计划 §5 测试矩阵 fixtures 口径 |

## 7. 相关文档

- 关联实现计划：[[20261206-feat-native-subagent-tree.md]]（任务拆解 §3、测试矩阵 §5、裁决 §8）
- 关联提案：[[../proposals/20261206-feat-native-subagent-tree.md]]（契约 §3 冻结口径、错误码 §3.4、鉴权与多租户 §3.5）
- 关联 PRD：[[../../product/draft/20261206-native-subagent-tree.md]]（功能点 1~6、异常与边界 §3.5）
- 关联 Contract：`contracts/agent-session-websocket.md`、`contracts/agent-session.graphql`、`contracts/observability.md`
- 测试基建先例：`tests/api/AGENTS.md`、`tests/api/src/controller-api/acp-websocket.test.ts`（fake controller）、`tests/api/src/agent-api/session.test.ts`（GraphQL 断言）、`tests/api/src/support/front-users.ts`（`createFrontUser`）
- 开发规范：`docs/engineering/common-rules.md`（Test Pitfalls）、`docs/engineering/plan/AGENTS.md`
