---
description: Workgroup 优化（#761）后端 API 集成测试 spec——成员运行态读模型（API-WGRI1~3）、非预期停滞两层闭环与复位矩阵（API-WGRI4~10）、members_list 权限与通知类别（API-WGRI11~12）；含范围、环境、数据准备、用例步骤与断言、失败判定，可独立执行
type: Permanent
---

# Workgroup 优化（成员运行态 · 非预期空闲催促闭环）- API 集成测试 Spec

**功能名称**：Workgroup 优化 · 运行态与催促闭环（Issue #761）
**关联 PRD**：[[../../product/draft/20261212-workgroup-member-runtime-idle.md]]
**关联技术提案**：[[../proposals/20261212-feat-workgroup-member-runtime-idle.md]]（v1.2）
**关联实现计划**：[[20261212-feat-workgroup-member-runtime-idle.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-12
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261212-workgroup-member-runtime-idle`
**领域模型影响**：无（测试规格；被测字段/状态机/事件口径见 `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md` 与 `docs/knowledges/domain/D0-渠道集成/01-聚合与实体.md`）

> 本 spec 是 [[20261212-feat-workgroup-member-runtime-idle.md]] §5 引用的**可独立执行交付物**：实现完成后按本文档在 `tests/api/src/agent-api/workgroup-optimization.test.ts` 新增 `§4.5` 用例组（文件内已有 fake controller / `newWorkgroup` / MCP relay / `memberRows` 夹具，直接复用）。
> 契约口径以 `contracts/workgroup.graphql`、`contracts/notification.graphql` 与提案 §3 为准；错误文案、事件字段、通知类别**逐字断言**。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| GraphQL Query | `workgroup(id)` 的 `WorkgroupMember` 6 运行态字段（按选择集惰性装配） | 功能点 1（运行态可见） |
| GraphQL Query | `workgroups(archived)` 基础选择集（不请求运行态） | 功能点 1 / 非功能性能（侧边栏零额外聚合由单测 T-WGMR5 证明） |
| GraphQL Mutation | `nudgeWorkgroupMember(id, memberId, note)` 成功 / 拒绝矩阵 | 功能点 5（一键催促） |
| 事件闭环 | fake controller / Redis `session:status {status:'idling',promptCompleted:true,statusSeq}` → `member-idle-detector` 8s 防抖 → 第 1 层 / 第 2 层 | 功能点 2（两层闭环） |
| 成员行持久化 | `workgroupmembers.idleActionCount` / `idleActionAt` CAS；4 处复位、`dispatchMessage` 不复位 | 功能点 2/4 |
| 通知出站 | `NotificationOutbox` 行：`eventType=workgroup.idle.escalated`、`category=WORKGROUP_INTERVENTION`、`eventId` 幂等 | 功能点 4（升级到人） |
| MCP 工具 | `agent-workgroup-orchestrator-tools.members_list`（仅 `@orchestrator`） | 功能点 3（编排者观测） |
| 通知偏好 | `notificationSettings.preferences.categories` 9 类、`WORKGROUP_INTERVENTION` 默认开启 | 功能点 4 |
| 既有回归 | 既有 `workgroup.test.ts` / `workgroup-optimization.test.ts` / worktree / 消息未读 / resume / 归档删除 | PRD §4.3 零回归 |
| 既有通知回归 | `tests/api/src/agent-api/notification-settings.test.ts` 的 8 类断言同步为 9 类（API-NT20/28） | 通知类别增量零回归 |

### 1.2 不在本 spec 范围

- 前端渲染与交互（Dashboard 运行态词表、催促入口、备注弹窗、Graph 着色、通知偏好 UI）——由实现计划 §5 的 `T-WGWEB*` / `T-WGWEB-B*` 覆盖。
- 本需求之外的服务：`admin-api` / `cloud-controller` / `agent-controller` 零改动，不设用例。
- 真实 LLM 行为（成员是否真的“继续工作”）——用 fake controller 的 `acp:start` / `session:status` 注入断言状态收敛；真实链路仅在 E2E-WGRI1 冒烟。
- 跨物理副本并发（测试环境单 agent-api 实例）：跨副本 CAS 由 `T-WGID11` 单测 + 本文 API-WGRI10 的重复事件去重近似覆盖。
- 历史停滞报表 / 常驻扫描 / 断连自动恢复（提案 §1.3 明确不在范围）。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md），禁止直接 docker
aspire start && aspire wait agent-api controller-api
aspire describe agent-api
aspire describe controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI='<mongodb-uri>?tlsAllowInvalidCertificates=true' \
REDIS_URL='<redis-uri>' \
pnpm --dir tests/api test -- src/agent-api/workgroup-optimization.test.ts
```

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller Socket.IO 注册 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户 |
| `MONGODB_URI` | **核心用例必需** | 直写会话状态/成员计数/消息基线、读取 Outbox 与通知偏好；Aspire 自签 TLS 追加 `tlsAllowInvalidCertificates=true` |
| `REDIS_URL` | **核心用例必需** | 发布 `session:status`（模拟 controller-api 事件）与读取 MCP relay |
| — | — | 无 GitHub / K8s / Harness 依赖 |

### 2.3 fake controller 能力（在既有基础上扩展）

| 事件/命令 | 应答 | 用途 |
|---|---|---|
| `acp:start` | ack（返回 sessionId/externalSessionId） | 建组拉起编排者 / 成员会话 |
| `mcp:request` | 既有 MCP relay 回包 | `role_create` / `status_update` / `message_send` / `members_list` |
| `acp:cancel` | **新增：记录到 `fake.events`，不应答** | 断言 nudge 不下发 cancel（API-WGRI2） |
| `acp:stop` | ack | 既有归档/销毁回归 |
| `acp:resume` | ack / 失败变体 | 恢复复位用例（API-WGRI8） |

> 通用：fake controller 保留 `startDelayMs` 变体（common-rules Test Pitfalls）；`session:status` 由测试经 Redis `publish` 注入（与 `workflow-interrupt-retry.test.ts` 同法），事件到达前先直写 DB 状态，避免被测检测器读到旧状态。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 + 工作组 + `@orchestrator` + `@人类` + 至少 1 个 `MEMBER`（会话就绪） | `createFrontUser` → GraphQL `createWorkgroup`（fake `acp:start`）→ MCP `role_create` | 每用例独立组（防计数互污） |
| F2 | 空闲成员（`Session.status='idling'`、成员 `ACTIVE`、有 input 基线） | `MONGODB_URI` 直写 `sessions.status` + `acpmessages` 插入一条 `direction='input'`；或成员真实回合后注入 | API-WGRI4/5/6/7/9/10 |
| F3 | 已汇报成员（`statusUpdatedAt > 回合基线` 或成员发过群消息） | `MONGODB_URI` 直写 `statusUpdatedAt=now`；或 MCP `status_update` | API-WGRI9 |
| F4 | 无回合基线成员（该会话无任何 input 消息） | 删除该会话全部 `acpmessages` | API-WGRI9（`no-turn-baseline`） |
| F5 | 已归档工作组 | GraphQL `archiveWorkgroup` | API-WGRI3/9 |
| F6 | 编排者不可达（`orchestrator` 会话 `status='ended'` 或文档缺失） | `MONGODB_URI` 直写 | API-WGRI6 |
| F7 | 通知偏好文档（可选，8 类旧文档） | `MONGODB_URI` 直写 8 类偏好 | API-WGRI12（读时补第 9 类） |
| F8 | 成员计数预置（`idleActionCount=1/2`） | `MONGODB_URI` 直写 | API-WGRI7/8/9 |

> 通用约定：
> - 直写 DB 后等待 agent-api 下一次读（GraphQL 轮询/用例主动查询）再断言；发布 `session:status` 前必须保证 DB 已是 `idling`，事件 `statusSeq` 与 DB 一致。
> - 8s 防抖 + 异步注入：所有「第 1/2 层」断言使用 `waitFor` 轮询（上限 20s），禁止固定 `sleep(8000)` 后一次性断言。
> - Outbox 断言以 `MONGODB_URI` 查询 `notificationoutboxes` 为准（Redis Stream 只做唤醒，不保证即时落库）；`eventId` 逐字比较。

## 4. 用例清单与断言

> ID 前缀 `API-WGRI`（Workgroup Runtime Idle）。所有断言同时校验「副作用为零」的场景（拒绝/跳过用例必须证明成员计数、消息、Outbox 三处无新增）。

### 4.1 运行态读模型与催促入口（API-WGRI1~3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGRI1 | 运行态字段与 `sessions` 一致 | F1 组 → 直写成员会话 `running` → 查询 `workgroup(id)` 选择 6 字段 → 改为 `idling` 再查 → `@人类` 行同查 | `sessionStatus` 分别为 `running` / `idling`；`lastSessionActivityAt` 等于该会话最新消息 ISO；`statusUpdatedAt` 与 DB 一致；`idleActionCount=0`、`idleActionAt=null`、`idleStalled=false`；HUMAN 的 `sessionStatus/lastSessionActivityAt=null`、`idleActionCount=0`、`idleStalled=false`；会话行缺失时 `sessionStatus=null` |
| API-WGRI2 | 人工催促成功链路 | F2 + 成员 `idleActionCount=2`、`idleActionAt` 非空 → `nudgeWorkgroupMember(id, memberId, note='请继续补充测试')` → 查 Messages / 成员会话消息 / fake 命令 | 返回 `WorkgroupMessage`：`sender='human'`、`receivers=[member.slug]`、`subject/description/body` 含备注；`workgroup.messages` 可见该条且 `unreadForHuman=false`（C0 不变量 11：@人类 自己发送的消息排除在人类未读之外）；成员会话新增 `direction='input'` 消息（内容含备注/缺省文案）；**fake 未收到 `acp:cancel`**；成员 `idleActionCount=0`、`idleActionAt=null`；`idleStalled=false` |
| API-WGRI3 | 催促拒绝矩阵（零副作用） | 分别对：`running` 成员、`FAILED`、`DESTROYED`、HUMAN、已归档组（F5）、跨用户组、`memberId` 不属于该组、`note` 超 500 字调用 mutation | 对应 `INVALID_STATE` / `NOT_FOUND` / `INVALID_PARAMS`，文案逐字透传（提案 §3.2）；每次调用后成员计数、消息集合、Outbox 均无新增；跨组 `memberId` 返回 `NOT_FOUND`（不泄露存在性） |

### 4.2 非预期停滞两层闭环（API-WGRI4~7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGRI4 | 第 1 层：自动催成员 | F2（计数 0，未汇报，有 input 基线）→ 发布 `session:status {idling,promptCompleted:true,statusSeq}` → `waitFor` 成员计数 | 8s 观察窗口后 `idleActionCount=1`、`idleActionAt` 非空；成员会话新增 1 条温和催促 `input`；**编排者会话无新增告警**；Outbox 无 `workgroup.idle.escalated`；`idleStalled=false` |
| API-WGRI5 | 第 2 层：唤醒编排者 + 同步升级（<90s 短间隔回归 P0） | 紧接 API-WGRI4（**距上次催促不足 90s**），不汇报，把会话再置 `idling` 并发布新的 `promptCompleted` 边沿 → `waitFor` 计数 2 | `idleActionCount=2`、`idleActionAt` 前进；编排者会话新增 1 条停滞告警（含成员 slug / 最后活动时间 / 已处理次数 / 申报状态）；`notificationoutboxes` **恰好 1 条**：`eventType='workgroup.idle.escalated'`、`category='WORKGROUP_INTERVENTION'`、`eventId='workgroup-idle:<memberId>:<idleActionAt 毫秒>'`、`deepLink` 以 `/workgroups/<id>` 结尾、`data.workgroupId/memberSlug` 正确；`idleStalled=true`；成员**不再**新增催促消息 |
| API-WGRI6 | 编排者不可达仍升级 | F1 + F6（orchestrator 会话 `ended`）→ 新成员走完第 1 层后再次空闲（或直写计数 1 后触发） | 第 2 层完成：`idleActionCount=2`、`idleStalled=true`、Outbox 1 条升级事件；orchestrator 会话无新增告警（跳过注入）；日志可由测试侧 grep `workgroup-idle-alert-undeliverable`（可选） |
| API-WGRI7 | 编排者触达不复位、闭环无死循环（复审 P0） | 让成员达到计数 2 → 编排者经 MCP `message_send` 向该成员发消息 → 查计数 → 再置 `idling` 发布 `promptCompleted` → 等待 | `message_send` 后计数**仍为 2**（`dispatchMessage` 不复位）；再次空闲后仍为 2；成员无新增自动催促；Outbox **仍只有 1 条**（不重复通知）；`idleStalled` 持续 `true` |

### 4.3 复位入口与跳过矩阵（API-WGRI8~10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGRI8 | 复位仅 4 处 | 计数预置 1/2 后分别执行：① 成员 MCP `status_update`；② 成员 MCP `message_send`；③ `nudgeWorkgroupMember`；④ FAILED 成员 `resumeSession` + fake `acp:resume` 受理 → `connecting` | 每个入口成功后 `idleActionCount=0`、`idleActionAt=null`、`idleStalled=false`；`dispatchMessage`（编排者/其他成员发消息）路径**不出现**上述复位（由 API-WGRI7 + 单测 T-WGID13 双重覆盖） |
| API-WGRI9 | 跳过矩阵（不误报） | API 层覆盖：已汇报（F3）、无 input 基线（F4）、事件后 8s 内注入新 input（`_id` 变化）、非 ACTIVE（FAILED/DESTROYED）、已归档组；`statusSeq` 前进来晚事件、裸 idling、HUMAN、orchestrator、`disconnected` 由单测 `T-WGID1/T-WGID3/T-WGID7` 覆盖（同一判定函数，避免 API 侧重复 8s 窗口）。「零动作」场景必须等待 8s 防抖 + 2s 余量后断言，这是证明「不动作」的必要观察窗口，不用固定 sleep 断言「已动作」 | 每个场景 `idleActionCount` 不变、无新增催促/告警、无新增 Outbox；已汇报场景可将计数从 1/2 复位为 0（该项允许），其余严格零动作 |
| API-WGRI10 | 重复事件/防抖幂等 | 计数 0，对同一 `sessionId` 在 8s 内连续发布 3 次相同 `idling,promptCompleted` 事件（相同/递增 `statusSeq` 变体） | 防抖窗口内只处理一次：`idleActionCount=1`（非 3）；成员会话只有 1 条催促；Outbox 0；`idleActionAt` 唯一 |

### 4.4 编排者观测、通知类别与运行态查询（API-WGRI11~12）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGRI11 | `members_list` 权限与数据同源 | orchestrator 会话经 MCP relay 调 `members_list`；普通成员会话 / 无工作组作用域会话经 relay 调用；结果与 `workgroup(id)` 运行态字段比对 | orchestrator 返回 `{group:{id,name,status},members:[...]}`，字段含 `slug/kind/subject/state/sessionStatus/lastSessionActivityAt/statusSubject/statusDescription/statusUpdatedAt/idleActionCount/idleActionAt/idleStalled/failReason`；与 GraphQL 同成员同值；含已销毁/异常成员；不含消息正文。普通成员 / 无 scope 在 relay 层返回 `SERVER_NOT_FOUND`（编排者 MCP 只在 @orchestrator 会话装配）；handler 内的 `FORBIDDEN` / `SCOPE_REQUIRED` 由单测 `T-WGMCP1~3` 覆盖 |
| API-WGRI12 | 通知偏好 9 类与运行态基础查询 | 查询 `notificationSettings.preferences`（F7 旧 8 类文档）；`GET_WORKGROUPS` 基础选择集查询；更新偏好关闭 `WORKGROUP_INTERVENTION` 再查 | 偏好恒返回 9 类且 `WORKGROUP_INTERVENTION.enabled=true`（缺失补默认，不落库写放大）；`workgroups` 基础查询可正常返回（不因缺运行态字段报错）；关闭后保存成功、回读为 `false`；再开启恢复 `true` |

## 5. 失败判定

1. **断言失败即用例失败**：运行态字段与 `sessions` 不一致、计数不等于期望（含多增/未复位）、Outbox 数量/字段/`eventId` 不逐字匹配、拒绝却产生消息或计数变化、`nudge` 收到 `acp:cancel` 均判红。
2. **超时即失败**：事件发布后 `waitFor` 上限 20s 未达到期望计数/Outbox 行 → 失败；输出 fake 命令序列、成员行快照（`state/sessionId/idleActionCount/idleActionAt`）、会话状态、Outbox 快照。
3. **禁止静默跳过**：API-WGRI1/2/4/5/7/8/9/11 为核心用例，不允许 `skip`；缺 `MONGODB_URI`/`REDIS_URL` 时整组不执行并在标题标注，不得部分跳过造成假绿。
4. **假失败甄别**：8s 防抖 + 异步注入 + Outbox worker 有延迟，断言必须轮询；fake controller 引入 `startDelayMs` 变体复跑 API-WGRI4/5/10，确认非竞态；API 与 E2E 串行执行，禁止并行（共享 Mongo/Redis/服务）。
5. **幂等类通过条件**：API-WGRI7/10 以「第二次触发零二次副作用 + 状态稳定」为通过，不以返回值唯一判定。
6. **通知幂等**：同一停滞周期重复事件不得产生第二条 Outbox；计数复位后新周期必须产生新 `eventId`（由 `idleActionAt` 区分）。
7. **失败留证**：任一用例失败输出：`workgroupmembers` 行、`sessions` 行、`acpmessages` 最近 5 条、`notificationoutboxes` 最近 5 条、fake `events` / `starts` / `toolRequests`。

## 6. 与方案文档的映射

| 本文档章节 | 上游方案 |
|---|---|
| §4.1 API-WGRI1~3 | 提案 §3.1/§5.2/§5.3；PRD 功能点 1/5 |
| §4.2 API-WGRI4~7 | 提案 §5.1/§5.4；PRD 功能点 2/4；PR #790 复审 P0 |
| §4.3 API-WGRI8~10 | 提案 §5.1/§5.4-7；PRD §3.5；PR #790 复审 P0/P2 |
| §4.4 API-WGRI11~12 | 提案 §3.2/§3.3；PRD 功能点 3/4 |
| §3 fixtures | 实现计划 §5 测试矩阵；`tests/api/AGENTS.md`；common-rules Test Pitfalls |
| §5 失败判定 | common-rules「Test Pitfalls」；`tests/api/AGENTS.md` 串行约束 |

## 7. 相关文档

- [实现计划] [[20261212-feat-workgroup-member-runtime-idle.md]]（§5 测试矩阵、§8 F/D、§9 验收）
- [技术提案] [[../proposals/20261212-feat-workgroup-member-runtime-idle.md]]（§3 契约 / §5 核心流程 / §9 测试策略）
- [PRD] [[../../product/draft/20261212-workgroup-member-runtime-idle.md]]（功能点 1~6、§3.5 边界）
- [契约] `contracts/workgroup.graphql`、`contracts/notification.graphql`
- [测试规范] `tests/api/AGENTS.md`、`docs/engineering/common-rules.md`（Test Pitfalls）
- [领域模型] `docs/knowledges/domain/C0-工作群组/01-聚合与实体.md`、`docs/knowledges/domain/D0-渠道集成/01-聚合与实体.md`
- [格式先例] [[20261201-feat-workgroup-optimization-api-spec.md]]
