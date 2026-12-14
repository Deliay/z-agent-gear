---
description: 工作组稳定性与耐用性加固（#763）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖 delivery 字段与默认、QUEUE/INTERRUPT × 会话 6 态投递矩阵、会话待发队列与纠偏复用、回滚持锁与队列容量、跨工作区归属与 MCP 参数、成员状态 sessionId 作用域 CAS 与激活存活校验、Worktree 销毁终态与编排者保护、cleanupRetryable 五态、workgroupSummaries 固定成本与未读一致性、鉴权与只读工作区
type: Permanent
---

# 工作组稳定性与耐用性加固 - API 集成测试 Spec（spec-workgroup-stability-hardening-api）

**功能名称**：工作组稳定性与耐用性加固（消息投递 · 成员状态 · Worktree 清理 · 列表性能，Issue #763）
**关联 PRD**：[[../../product/draft/20261213-workgroup-stability-hardening.md]]
**关联实现计划**：[[20261213-feat-workgroup-stability-hardening.md]]
**关联技术提案**：[[../proposals/20261213-feat-workgroup-stability-hardening.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-13
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261213-workgroup-stability-hardening`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/C0-工作群组/00-上下文概览.md` 不变量 9 / 23 / 24 与 `01-聚合与实体.md` 字段明细。

> 本 spec 是 [[20261213-feat-workgroup-stability-hardening.md]] §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/workgroup-stability-hardening.test.ts` 落地 API-WGSTB1~45，夹具与 helper 收敛在 `workgroup-stability-hardening-support.ts`。
> 契约口径以 `contracts/workgroup.graphql`（本期增量）为准；**本 spec 不引入契约变更**，只验证新契约/既有契约的输出正确性、生命周期约束、队列语义与兼容读取。
> 测试底座复用 `tests/api/src/agent-api/workgroup-optimization.test.ts`（fake controller：`acp:*`、`git:worktree:*`、`fs:remove-dir`、MCP relay）与 `tests/api/src/agent-api/session-queue.test.ts`（`acp:prompt:start/complete` 驱动会话状态、`session:message`/`session:queue` 观测）；**不要另写一套协议 mock**。
>
> **返工修订**：① `API-WGSTB8` 改为「成员发给成员」并移除错误的 `unreadForHuman` 断言（`human-unread.ts:38`，人类自发/成员定向均不计人类未读）；② `API-WGSTB22/23/25/27` 按 `sessionService.create` **异步**语义重写构造路径（同步失败用 `git:worktree:add` 失败；带旧 `sessionId` 的 `FAILED` 用异步 `ended` 制造；新 `sessionId` 经 `nextAcpStartSession` 获取）；③ `API-WGSTB14` 标注 ~90s 慢用例并移除不存在的超时常量注入假设（F45）；④ 新增 helper `nextAcpStartSession` / `waitMemberState`。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 投递方式字段 | `sendWorkgroupMessage(input.delivery)` + `WorkgroupMessage.delivery` | PRD 功能点 1；提案 §3.1.1 |
| QUEUE 投递矩阵 | 会话待发队列（`session { queuedPrompts }`）+ `session:queue` + fake `acp:message` | PRD 功能点 1；提案 §5.1 |
| INTERRUPT 投递矩阵 | 运行中纠偏（`acp:cancel` / `queue:error`）+ 队列项 | PRD 功能点 1；提案 §5.1 |
| 跨上下文归属 | 团队工作区下投递（`resolveSessionWorkspaceByDoc` + `runWithWorkspace` + 会话 `userId`） | 提案 §3.4 |
| MCP 参数 | `agent-workgroup-member-tools.message_send(delivery)` | PRD 功能点 1；提案 §3.2 |
| 成员状态一致性 | `role_create` 重试 / `session:status ended` / `workgroup` 成员态 | PRD 功能点 2；提案 §5.2 |
| Worktree 销毁终态 | `destroyWorkgroupWorktree` / `destroyWorkgroupWorktrees` / `archiveWorkgroup` | PRD 功能点 3；提案 §5.3 |
| 可销毁派生口径 | `workgroupWorktrees.cleanupRetryable` / `workgroupSharedWorktree.cleanupRetryable` | PRD 功能点 4/6；提案 §3.1.3 |
| 汇总读模型 | `workgroupSummaries(archived)` | PRD 功能点 5；提案 §5.4 |
| 鉴权/只读/兼容 | 无 token、他人工作组、全局只读工作区、历史消息 | 提案 §3.4 / §8.4 |

### 1.2 不在本 spec 范围

- 前端投递选择、侧边栏摘要渲染、轮询收敛、弹窗计数——由 `T-WGSTB-WEB*` / `T-WGSTB-WEB-B*` 覆盖（实现计划 §5）。
- 投递矩阵纯函数与编排单测、成员互斥单测、`cleanupRetryable` 纯函数、汇总聚合管道——分别由 `T-WGSTB1~21` 覆盖；本 spec 只验证「经真实 HTTP/GraphQL/MCP/Redis/DB 的可观测结果」。
- 控制器内部实现（真实 git/fs/ACP 进程）——由 fake controller 应答；本 spec 验证命令时序与结果映射。
- 提示词文案逐字内容——由 `T-WGSTB23` 覆盖；本 spec 最多抽检成员会话首条消息包含工具名（可选，不作为失败判定）。
- 真实 LLM 决策下的回合时机——由 `acp:prompt:start/complete` 显式驱动，不使用真实 agent。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web`——本期零改动，不在范围。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/workgroup-stability-hardening.test.ts
```

- `tests/api` 已强制串行（`fileParallelism: false`），**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 每个用例使用独立用户（`createFrontUser`）与独立 fake controller；共享生命周期用例可在用例内多步承接，但不得跨用例依赖。
- 真实 agent 不参与：orchestrator/member 会话由 fake controller 的 `acp:start` 回执拉起；会话 `running/idling` 由 fake controller 主动 `acp:prompt:start` / `acp:prompt:complete` 驱动。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 `acp:*` / worktree 命令中继 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺省时整套显式失败 |
| `MONGODB_URI` | **核心用例必需** | 直读/直写 `workgroups` / `workgroupmembers` / `workgroupmessages` / `sessionqueuedprompts` / `sessions`；缺省时依赖用例显式 skip 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 必需 | MCP relay、`session:queue` / `session:message` 观测、回滚锁构造 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 本 spec 不涉及供应商凭据、Webhook 与云电脑 |

### 2.3 helpers（置于 `workgroup-stability-hardening-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `registerFakeController(token, tag, opts)` | 复用 `workgroup-optimization.test.ts` 样板并扩展：应答 `acp:check` / `acp:start` / `acp:stop` / `acp:cancel`（记录 `events`）/ `git:worktree:add\|remove` / `fs:remove-dir`；记录 `acp:message`；提供 `runPrompt(sessionId)`（发 `acp:prompt:start`）、`completePrompt(sessionId)`（发 `acp:prompt:complete`）；变体 `failWorktreeAdd`（构造同步拉起失败）、`failRemove`、`gitRemoveSuccess`、`fsRemoveSuccess`、`startDelayMs`、`ignoreCancel` | 全部用例 |
| `nextAcpStartSession(fake, predicate?)` | 等待（或预注册）下一次 `acp:start` 事件并返回 `data.sessionId`（agent-api 侧会话 id）；用于「`role_create` 返回前拿不到新会话 id」的场景（API-WGSTB27） | API-WGSTB27 |
| `waitMemberState(token, groupId, slug, state, timeoutMs)` | 轮询 `workgroup(id)` 等待成员状态收敛 | API-WGSTB22~27 |
| `watchRedis(pattern)` | 订阅并收集 `session:message` / `session:queue` / `session:status` 载荷 | API-WGSTB5~16/22~27 |
| `createWorkgroup(token, input)` | `CREATE_WORKGROUP`（三态 Worktree） | 全部 |
| `queryWorkgroup(token, id)` | `workgroup(id)` 全字段（含成员 `state/sessionId/failReason/delivery`） | 全部 |
| `querySession(token, id)` | `session(id) { status queuedPrompts { mode status content } }` | API-WGSTB5~16 |
| `sendMessage(token, groupId, input)` | `sendWorkgroupMessage`（含 `delivery`） | API-WGSTB1~4/11~16 |
| `mcpCall(fake, token, sessionId, serverName, name, args)` | MCP relay（复用 `workgroup-optimization.test.ts`） | API-WGSTB18~21/22~27 |
| `queryWorktrees(token, id)` / `queryShared(token, id)` | Worktree 读模型（含 `cleanupRetryable`） | API-WGSTB28~37 |
| `destroyMember(token, groupId, memberId)` / `destroyWorktrees(token, groupId)` / `archiveWorkgroup(token, id, destroyWorktrees)` | 清理入口 | API-WGSTB28~33 |
| `querySummaries(token, archived?)` | `workgroupSummaries` | API-WGSTB38~43 |
| `readGroupDoc(id)` / `readMemberDoc(id)` / `readMessageDoc(id)` / `readSessionDoc(id)` / `readQueueDocs(sessionId)` | `mongoose.connection.db.collection(...)` 直读 | 全部 |
| `setMemberState(id, patch)` / `setCleanupState(id, { state, attemptedAt, error })` | 直写成员状态/清理字段（模拟中断遗留、历史行） | API-WGSTB24~27/34~37 |
| `setSessionStatus(id, status)` / `publishStatus({sessionId,status,…})` | 构造迟到 `ended` 与终态 | API-WGSTB22~27 |
| `acquireRevertLock(sessionId)` / `releaseRevertLock(sessionId)` | `SET session:revert-lock:{id}`（TTL 120s）模拟回滚持锁 | API-WGSTB15 |
| `seedLegacyMessage(overrides)` | 直写无 `delivery` 的历史消息 | API-WGSTB3 |
| `sleep(ms)` / `waitFor(fn, timeoutMs, label)` | 轮询状态/队列/事件收敛 | 全部 |

> 通用约定：GraphQL 断言 `errors` 为空再取 `data`；错误用例断言 `errors[0].message` 包含契约文案；DB 为事实源，GraphQL 为被测输出；命令时序与投递注入从 fake controller `events` / `acp:message` 与 Redis 订阅读取；**waitFor 超时即失败，不用固定 sleep 替代等待**。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / B | `createFrontUser()` ×2（独立 token） | 全部；越权用 B 访问 A |
| F2 | fake controller + 能力 | `registerFakeController`；`homeDir=/home/fake`；`acp:check` 返回 `opencode available`；`git:worktree:add` 返回 `worktreePath/branch`；按用例切换 `failWorktreeAdd` / `failRemove` / `ignoreCancel` 变体 | 全部 |
| F3 | 项目工作区 | `createWorkspace`（`path=/home/fake/project`） | 全部 |
| F4 | 单人工作区工作组 | `createWorkgroup`（`PER_MEMBER`，编排者 + @人类） | API-WGSTB1~16/22~27/38~43 |
| F5 | 三成员工作组 | F4 + MCP `role_create` ×2（`worker-a` / `worker-b`），各自有会话 | 队列矩阵与顺序、保序 |
| F6 | 团队工作区工作组 | 建团队工作区 + 成员，工作组归属创建人；成员会话 `userId` 为创建人 | API-WGSTB17 |
| F7 | Worktree 变体 | `PER_MEMBER` 组 + `GROUP_SHARED` 组；可通过 `setCleanupState` / `failRemove` / 归档构造 `NONE`/`PENDING`/`FAILED`/`REMOVED` | API-WGSTB28~37 |
| F8 | 汇总变体 | 20 个工作组、每组 200 条消息（直写批量种子，避免 4000 次 GraphQL） | API-WGSTB38/39/43 |
| F9 | 历史行 | 直写 `workgroupmessages` 无 `delivery`；直写成员 `PENDING` + 超租约 `attemptedAt` | API-WGSTB3/36 |

> 通用约定：**写业务状态必须走真实入口**（`createWorkgroup` / MCP `role_create` / `sendWorkgroupMessage`）；直写仅用于「历史行、清理状态、会话终态、回滚锁」等无法用正常路径构造的变体，且断言中注明「直写模拟的是同一字段语义」。每个用例独立用户/控制器/工作组，禁止顺序依赖。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**普通消息不得下发 `acp:cancel`**、**紧急消息不得在 `idling` 收敛前注入**、**已入队的消息不得丢失**、**`connecting`/`creating`/`disconnected`/`ended` 不得入队**、**旧会话事件不得改写重试后的新成员**、**不存在稳定「成员 `ACTIVE` + 会话 `ended`」**、**销毁目录后成员不得停留在 `FAILED`（可继续）**、**`ACTIVE` 组不得销毁 `@orchestrator` 独立副本**、**`cleanupRetryable` 是唯一可销毁口径**、**汇总响应不得含成员/消息明细**、**他人/不可见工作组不泄露存在性**。

### 4.1 投递方式字段与默认（API-WGSTB1~4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB1 | 人类省略 `delivery` | 以 @人类 调 `sendMessage({ body })` | 返回 `delivery='QUEUE'`；DB `workgroupmessages.delivery='QUEUE'`；`workgroup.messages` 该项 `delivery='QUEUE'` |
| API-WGSTB2 | 人类显式 `INTERRUPT` | `sendMessage({ body, delivery:'INTERRUPT' })`（接收者 `idling`） | 返回 `delivery='INTERRUPT'`；DB 持久化 `INTERRUPT`；通知即时送达（`acp:message`）；`events` 不含 `acp:cancel`（空闲不打断）；若捕获到 `session:queue` 事件，该项 `mode='STEER'`（允许在断言前已消费，不作为必选断言） |
| API-WGSTB3 | 历史消息无 `delivery` 字段 | F9 直写一条无 `delivery` 消息 → `workgroup(id)` 查询 | 该消息 `delivery='QUEUE'`；查询不报错（非空字段有兜底）；其它消息字段不变 |
| API-WGSTB4 | GraphQL 非法枚举值 | `sendMessage({ body, delivery:'STEER' })` | `errors[0].message` 为 GraphQL 枚举校验错误（实际文案 `Value "STEER" does not exist in "WorkgroupMessageDelivery" enum.`，与框架行为一致；不承诺列出允许值）；无新消息落库（按 slug 计数不变） |

### 4.2 QUEUE 投递矩阵（API-WGSTB5~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB5 | `idling` + `QUEUE`：入队后立即派发、不打断 | F4，等待成员会话 `status='idling'` → `sendMessage({ body, delivery:'QUEUE' })` | 队列项最终被消费（`queuedPrompts` 为空或该项 `DISPATCHING→消失`）；fake 收到 1 条含消息 `slug` 的 `acp:message`；`events` 不含 `acp:cancel`；成员 `state` 仍 `ACTIVE` |
| API-WGSTB6 | `running` + `QUEUE`：不打断、回合结束派发 | fake `runPrompt(memberSessionId)` → 等 `status='running'` → `sendMessage({ body, delivery:'QUEUE' })` | 1s 内无该通知的 `acp:message`；`events` 不含 `acp:cancel`；会话 `queuedPrompts` 含 1 条 `mode='QUEUE' status='PENDING'`；`completePrompt()` 后 `waitFor` 通知到达且队列清空 |
| API-WGSTB7 | 连续多条 QUEUE 保序 | `running` 态连续发送 3 条（不同 slug）→ `completePrompt()` | 3 条通知按**发送顺序**到达（fake `acp:message` 内容顺序 = 发送顺序）；无 `acp:cancel` |
| API-WGSTB8 | `creating` / `connecting` 跳过 | F5 成员 A 经 MCP `message_send` 发消息，B 的会话分别直写为 `creating` / `connecting` 后再各发一条（共 2 条定向消息） | 两种状态均：B 的会话 `queuedPrompts` 无 `PENDING` 项；无 `acp:message` 注入、无 `acp:cancel`；**消息已落库**（DB 按 slug 可查、`workgroup.messages` 可见）；随后把 B 会话置为 `idling`/`ACTIVE` 后，B 调 `messages_unread` 能查收到这两条（收件箱兜底）。**不**断言 `unreadForHuman`（接收者是成员 B，非 @人类；且人类自发消息恒不计未读） |
| API-WGSTB9 | `disconnected` 跳过 | 直写成员 B 会话 `status='disconnected'` → 人类 `sendMessage({ body, receivers:['<B slug>'] })` | 零入队、零注入、零 cancel；消息落库；把 B 会话恢复为 `idling` 后 B 调 `messages_unread` 能查收该消息（收件箱兜底） |
| API-WGSTB10 | `ended` 跳过且不 resume | `closeSession(B)` → 人类 `sendMessage({ body, receivers:['<B slug>'] })` | 零入队、零注入；无 `acp:resume` / `acp:start` 命令；B 会话仍 `ended`；消息落库（DB 可查，不自动恢复会话） |
| API-WGSTB11 | 待发队列满不叠加、不降级打断 | 直写会话已有 20 条 `PENDING` `QUEUE` 项 → `running` 态发第 21 条 | 队列仍 20 条（无新增）；消息落库；无 `acp:cancel`（**不得静默降级为硬打断**）；不抛错给发送方 |

### 4.3 INTERRUPT 投递矩阵（API-WGSTB12~16）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB12 | `idling` + `INTERRUPT`：不产生多余打断 | 成员 `idling` → `sendMessage({ delivery:'INTERRUPT' })` | 通知即时到达（`acp:message`）；**无** `acp:cancel`；队列项短暂存在后消费，最终 `PENDING` 为 0 |
| API-WGSTB13 | `running` + `INTERRUPT`：先停后发 | fake `runPrompt()` → `status='running'` → `sendMessage({ delivery:'INTERRUPT' })` → `completePrompt()` | `events` 含 1 次 `acp:cancel`；通知 `acp:message` 出现在 `acp:prompt:complete` **之后**（回归「先停后发」无竞态）；消息不丢失 |
| API-WGSTB14 | 打断超时兜底（**慢用例 ~90s，置于套件末尾**） | fake `ignoreCancel`，`running` 态发 `INTERRUPT`；按 `session-queue.test.ts` `API-PQ14`（`session-queue.test.ts:780`）先例等待 | 约 30s 出现第 2 次 `acp:cancel`；约 60s 收到 `session:queue` 的 `error(steer_timeout)`（SSE `queue:error` 或 Redis 订阅二者其一）；队列项仍为 `mode='STEER' status='PENDING'` 且位于队首；随后 `completePrompt()` 仍优先派发该通知（不丢内容）。**不依赖 env 注入缩短超时**（`STEER_TIMEOUT_MS`/`STEER_GIVEUP_MS` 硬编码，F45） |
| API-WGSTB15 | 回滚持锁：入队延迟派发 | `acquireRevertLock(memberSessionId)` → `idling` 态发 `QUEUE` 消息 | 队列项保留 `PENDING`；`events` 无 `acp:cancel`；无「dispatch failed」可观测副作用（消息未丢）；`releaseRevertLock` + `completePrompt/runPrompt` 后消息被正常消费 |
| API-WGSTB16 | 投递不写已读 | ① 人类在 `idling` 态分别发 `QUEUE` 与 `INTERRUPT` 各 1 条 → 查成员 `messages_unread`；② 成员 A 经 MCP 向 @人类 发 1 条 → 查 `workgroup.unreadForHuman` | ① 两条均在成员未读列表中出现（投递不消费未读）；@人类 自己的 `unreadForHuman` 不因自己发送而增加（排除自己发送）；② 人类未读 +1，与 `delivery` 取值无关；成员 A 自身未读不变 |

### 4.4 跨上下文归属与 MCP 参数（API-WGSTB17~21）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB17 | 团队工作区投递成功（上下文还原） | F6：团队工作区 + 工作组；成员 `idling` → 人类 `sendMessage` | 不报 `Session not found`；通知到达 `acp:message`；队列/消息写入归属为会话 `userId`（工作组创建人）；无 `internal error` |
| API-WGSTB18 | MCP `delivery='interrupt'` | 成员 A 调 `message_send({ ..., delivery:'interrupt' })` 发给 `idling` 成员 B | 工具成功；DB 消息 `delivery='INTERRUPT'`；行为同 API-WGSTB12（无 cancel、即时送达） |
| API-WGSTB19 | MCP 大小写归一 | `message_send({ ..., delivery:'QUEUE' })` | 工具成功；DB `delivery='QUEUE'`；与省略行为一致 |
| API-WGSTB20 | MCP 非法 `delivery` | `message_send({ ..., delivery:'steer' })` | 工具 `isError=true`；`content[0].text` 解析 `code='INVALID_PARAMS'`，`message` 含允许集合 `queue`/`interrupt`；无新消息落库、无入队 |
| API-WGSTB21 | 读工具不透出 `delivery` | `tools/list`（member 组）+ `messages_list` / `messages_unread` / `message_body` | 工具定义中仅 `message_send` 含 `delivery`；三个读工具输出 JSON **不含** `delivery` 字段 |

### 4.5 成员状态一致性（API-WGSTB22~27）

> **构造前提（会话创建是异步的）**：`sessionService.create()` 只写 `Session(status='creating')` 并 publish `acp:start` 后**立即返回，不等待** `acp:start:result`（F42 / `session.ts:954-991`）。因此：
> - **同步拉起失败**只能由 `git:worktree:add` 失败（`PER_MEMBER` 组）等 `create()` 内失败构造，此时 `sessionId` 为 `null`、不会 publish `acp:start`；
> - **带旧 `sessionId` 的 `FAILED`** 必须先生成成员（`perMember` 建出独立副本），再经 fake `acp:stopped` / publish `session:status ended` 让 `member-status-sync` 置 `FAILED`；
> - `role_create` 返回前拿不到新 `sessionId`，需用 `nextAcpStartSession(fake)` 从 `acp:start` 事件获取。

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB22 | 旧会话迟到 `ended` 不误杀新成员 | F5 成员首次成功建出（记 `oldSessionId`）→ fake 发 `acp:stopped` 或 publish `session:status ended(old)` → `waitMemberState=FAILED` 且成员 `sessionId===oldSessionId` → 同 slug `role_create` 重试成功（`newSessionId`）→ 再 publish `ended(old)` | 成员 `ACTIVE`；`sessionId===newSessionId`；`failReason=null`；未被置 `FAILED`（旧会话事件按 `sessionId` 失配） |
| API-WGSTB23 | 同步拉起失败收敛 `FAILED` | `PER_MEMBER` 组 + fake `failWorktreeAdd` → `role_create` | 调用返回失败（`WORKGROUP_MEMBER_START_FAILED` 或等价文案）；成员 `state='FAILED'`、`sessionId=null`、`failReason` 非空；不存在该成员的可写会话（`sessions` 中无可写/存活会话）；组内其它成员不受影响 |
| API-WGSTB24 | 重复结束通知幂等 | 对当前会话连续 publish `ended` 两次 | 成员 `FAILED`（或已由受控入口置 `DESTROYED`，见用例前置）；`failReason` 不重复追加、不变化；无异常日志升级为 error 的副作用（消息/状态未被二次改写） |
| API-WGSTB25 | `FAILED → CREATING` 清旧 `sessionId` | 复用 API-WGSTB22 的 `FAILED(oldSessionId)` 前置 → 同 slug 重试成功（`newSessionId`）→ 直读成员行 | 重试复位后旧值被清空、最终 `sessionId===newSessionId`（≠ 旧值）；重试过程中对 `oldSessionId` publish `ended` 无副作用；成员最终 `ACTIVE` |
| API-WGSTB26 | 归档与启动并发最终唯一态 | `role_create` 后立即 `archiveWorkgroup(id, destroyWorktrees:false)` | `waitFor` 收敛：组 `status='ARCHIVED'` 且该成员 `state='DESTROYED'`；**不存在**「组 `ARCHIVED` + 成员 `ACTIVE`」；归档后成员会话不可写（`readOnlyReason` 非空或 `status` 终态） |
| API-WGSTB27 | 不变量：无稳定「ACTIVE + ended」 | 先 `nextAcpStartSession(fake)` 预注册 → 调 `role_create`；拿到新 `sessionId` 后立即 `closeSession`（或 publish `ended`） | 5s 内收敛为：成员 `FAILED`（`failReason` 非空、`sessionId===该新会话 id`）**或** 成员 `ACTIVE` 且其 `sessionId` 对应会话状态非 `ended/removed`；**禁止**出现稳定 `ACTIVE` + `ended`（确定性单元覆盖见 `T-WGSTB9`） |

### 4.6 Worktree 销毁终态与编排者保护（API-WGSTB28~33）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB28 | 销毁运行中成员目录 → 成员 `DESTROYED` | `PER_MEMBER` 组，成员 `ACTIVE` + 会话 `idling/running` → `destroyMember` | 成员 `state='DESTROYED'`、`destroyedAt` 非空；清理 `REMOVED`；fake `events` 顺序为 `acp:stop` 先于 `git:worktree:remove`/`fs:remove-dir`；成员会话仍可只读回看（`sessionId` 保留、状态 `ended`）；`workgroup.members` 无「继续」前置态（`FAILED`） |
| API-WGSTB29 | 移除失败仍 `DESTROYED` 且可重试 | 同上但 `failRemove` → 首次 `destroyMember`；再恢复 fake 后重试 | 首次：成员 `DESTROYED`、清理 `FAILED` + `cleanupError` 非空；重试：`cleanupState='REMOVED'`、`cleanupError=null`；成员状态始终 `DESTROYED` |
| API-WGSTB30 | `ACTIVE` 组单行编排者副本被拒 | `PER_MEMBER` 组 `ACTIVE` → `destroyMember(groupId, orchestratorMemberId)` | `errors[0].message` 含「请先归档或删除工作组」；组级编排者成员 `state` 仍 `ACTIVE`；清理状态仍 `NONE`；fake 无 `acp:stop`/`git:worktree:remove`/`fs:remove-dir` |
| API-WGSTB31 | `ACTIVE` 组批量：编排者计 `skipped` | 同上组（编排者 + 另一成员均有副本）→ `destroyWorktrees` | 统计 `skipped` 含编排者项、`failed` 不含；`results` 中编排者项 `skipped=true`；另一成员正常 `destroyed`；编排者无 remove 命令、`cleanupState` 仍 `NONE` |
| API-WGSTB32 | 归档后可销毁编排者副本 | `archiveWorkgroup(id, destroyWorktrees:false)` → `destroyMember(编排者)` | 成功：成员 `DESTROYED`、清理 `REMOVED`；命令顺序先停后删 |
| API-WGSTB33 | 已清理幂等 | 对 `REMOVED` 行再次 `destroyMember` / `destroyWorktrees` | 单行 `skipped=true`；批量 `skipped` 计数 +1；无重复 remove 命令；状态不变 |

### 4.7 `cleanupRetryable` 派生口径（API-WGSTB34~37）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB34 | `NONE` / `FAILED` 可销毁 | 新成员副本（`NONE`）→ `queryWorktrees`；制造 `FAILED` 后再次查询 | 两态 `cleanupRetryable=true` |
| API-WGSTB35 | `REMOVED` 不可销毁 | 成功销毁后查询 | `cleanupRetryable=false`；`removedAt` 非空 |
| API-WGSTB36 | `PENDING` 租约边界 | 直写 `PENDING` + `attemptedAt=now` → 查询；再直写 `attemptedAt=now-3min` → 查询 | 租约内 `cleanupRetryable=false`（视为在飞）；超租约 `true`（中断遗留可重试）；**前端不需要时间比较**（服务端已判定） |
| API-WGSTB37 | 组共享副本同口径 | `GROUP_SHARED` 组分别置 `NONE`/`PENDING(now)`/`PENDING(-3min)`/`REMOVED` → `queryShared` | 依次 `true` / `false` / `true` / `false`；与成员级逐字同口径 |

### 4.8 汇总读模型（API-WGSTB38~43）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB38 | 最小响应形状 | F4 + `querySummaries()` | 每项仅 `id/name/status/createdAt/unreadForHuman/memberCount`；**不含**成员数组、消息数组、controllerId/workspaceId 等明细；`memberCount` 为整数 |
| API-WGSTB39 | `archived` 三态 | 建 1 活跃 + 1 归档 → `querySummaries()` / `(archived:true)` / `(archived:false)` | 省略 = 两者；`true` = 仅归档；`false` = 仅活跃；排序为 `createdAt desc` + `id asc` 稳定 |
| API-WGSTB40 | 未读与 `workgroup.unreadForHuman` 一致 | 构造：广播未读、定向含 human 未读、定向不含 human（不计）、自己发送（不计）、已读（不计）→ 对比两处 | `summary.unreadForHuman === workgroup.unreadForHuman`（逐组相等，含 0）；广播计 1；已读后两处同步减 1 |
| API-WGSTB41 | `memberCount` 与列表口径一致 | 含 @人类 + 2 Agent 成员（其中 1 个 `DESTROYED`）→ 对比 | `summary.memberCount === workgroup.members.filter(kind!=='HUMAN').length`（与侧边栏既有「N 名成员」口径一致，含已销毁成员） |
| API-WGSTB42 | 可见性与租户隔离 | 用户 B 调 `querySummaries()`（A 的组在该租户/工作区） | B 的列表不含 A 的组；B 直接 `workgroup(A组id)` 仍为 `null`；摘要无跨租户泄漏（构造第二租户用户验证） |
| API-WGSTB43 | 成本与数据量解耦 | F8：20 组 × 200 消息 → 连续两次 `querySummaries()`（第二次前直写新增 200 条消息） | 两次响应的 JSON 字节数差 < 5%（不随消息增长）；响应不含消息内容；20 组条目数正确；请求耗时 `< 2s`（宽阈值防 CI 抖动，不作为精确性能断言） |

### 4.9 鉴权、只读与兼容（API-WGSTB44~45）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-WGSTB44 | 未登录 / 越权 | ① 无 token `workgroupSummaries`、`sendWorkgroupMessage`；② 用户 B 调 `destroyWorkgroupWorktree` / `workgroupSummaries`（A 的组） | ① `errors[0].message === 'Not authenticated'`；② 查询返回空列表 / 销毁 `NOT_FOUND`（不泄露存在性）；零副作用（无命令、无消息、无状态变更） |
| API-WGSTB45 | 全局只读工作区拒绝且零副作用 | 只读工作区 developer 调 `sendWorkgroupMessage({ delivery:'INTERRUPT' })`、`archiveWorkgroup`、`destroyWorkgroupWorktree` | 三者均 `errors[0].message === 'global workspace is read-only'`；无新消息、无状态变更、无 `acp:cancel`/`acp:stop`/remove 命令 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. `delivery` 缺省未落 `QUEUE`，或历史行读取报错/为空，或非法值未被拒绝。
2. `idling` + `QUEUE` 未经队列直注（无队列项/无队列事件），或产生 `acp:cancel`。
3. `running` + `QUEUE` 在回合结束前送达，或产生 `acp:cancel`。
4. 连续多条 `QUEUE` 送达顺序 ≠ 发送顺序。
5. `creating`/`connecting`/`disconnected`/`ended` 任一状态产生队列项、注入或 resume。
6. 队列已满时叠加写入，或降级为硬打断（出现 `acp:cancel`），或向发送方抛错。
7. `running` + `INTERRUPT` 未下发 `acp:cancel`，或通知早于 `acp:prompt:complete` 到达。
8. 打断超时未重发 cancel / 未发 `queue:error(steer_timeout)` / 队列项丢失。
9. 回滚持锁期间派发绕过队列直注，或把「已入队延迟派发」误报为投递失败（仍可观测到消息丢失）。
10. 投递写已读（`unreadForHuman`/成员未读被消费）。
11. 团队工作区投递报 `Session not found`/`internal error`（上下文未还原）。
12. MCP `delivery` 未归一、非法值未回带允许集合，或读工具透出 `delivery`。
13. 旧会话迟到 `ended` 改写重试后新成员状态，或 `FAILED → CREATING` 未清旧 `sessionId`。
14. 存在稳定「成员 `ACTIVE` + 会话 `ended/removed`」。
15. 归档与启动并发后出现「组 `ARCHIVED` + 成员 `ACTIVE`」，或成员残留 `FAILED`（可继续）而目录已删。
16. Worktree 销毁未先收敛 `DESTROYED`，或移除失败把成员回滚成 `FAILED`，或命令顺序不是「先停后删」。
17. `ACTIVE` 组单行编排者副本未返回 `INVALID_STATE`，或批量把编排者计入 `failed`（误计），或产生 remove 命令。
18. `cleanupRetryable` 与租约口径不符（含把租约内 `PENDING` 判为可重试，或把超租约 `PENDING` 判为不可重试）。
19. 汇总响应含成员/消息明细，或未读数与 `Workgroup.unreadForHuman` 不一致，或 `memberCount` 含 `HUMAN`。
20. 汇总响应体随消息数量线性增长，或跨租户/越权可见他人工作组。
21. 未登录返回数据、越权可见他人数据、只读工作区未被拒绝或产生副作用。
22. 响应包含未显式断言的 GraphQL `errors`，或断言使用模糊匹配替代错误文案/字段值。

### 5.2 套件级失败判定

- **用例顺序依赖**：任一用例单独运行必须通过（禁止依赖前一用例创建的组/成员；需要时在 `beforeEach` 重建 F4/F5）。
- **共享状态污染**：用户/控制器/工作组未按用例隔离，导致重跑或串行执行失败。
- **直写越界**：除「历史消息 `delivery`、成员 `state/sessionId/failReason`、清理状态与 `attemptedAt`、会话 `status`、回滚锁」外，直写业务字段（消息正文/收发者/成员归属）视为越界。
- **命令时序不可判定**：fake controller 未记录 `acp:cancel`/`acp:stop`/`git:worktree:remove`/`fs:remove-dir`，导致「普通不打断」「先停后删」无法断言。
- **事件观测缺失**：未订阅 `session:queue` / `session:message`，导致超时兜底与「已入队」不可判定。
- **前置缺失**：`MONGODB_URI` 缺失时依赖 DB 的用例必须显式 skip 并标注，而不是静默通过。
- **时间阈值滥用**：用固定 `sleep` 替代 `waitFor`，或把 60s 超时用例的等待阈值设为恰好等于实现常量（应留 ≥5s 余量）。
- **假设超时常量可注入**：`STEER_TIMEOUT_MS=30s` / `STEER_GIVEUP_MS=60s` 为硬编码常量且本期零改动（F45）；`API-WGSTB14` 必须作为 ~90s 慢用例串行执行并置于套件末尾（参照 `session-queue.test.ts` `API-PQ14` 先例），不得依赖不存在的 env 注入。

### 5.3 执行纪律

- 先跑 `tests/api/src/agent-api/workgroup-optimization.test.ts`、`workgroup-worktree-modes.test.ts`、`session-queue.test.ts` 既有基线（同套服务），再跑本 spec；四者均须通过。
- 不与 `tests/e2e` 并行；不在同一 Mongo 库上并发跑多个测试进程。
- 失败时保留 `workgroups/workgroupmembers/workgroupmessages/sessionqueuedprompts/sessions` 文档快照、fake controller `events` 与 Redis 事件序列，便于区分「判决 / 队列语义 / 状态机 / 命令时序」问题。
- 超时类用例优先复用实现常量而非硬编码（若测试环境可通过 env/注入缩短 `STEER_TIMEOUT_MS`/`STEER_GIVEUP_MS`，优先使用），否则标注「慢用例」并集中放在套件末尾。

## 6. 与实现计划的映射

| 实现计划条目 | 本 spec 覆盖 |
|---|---|
| §3.1 契约 `delivery` / `WorkgroupSummary` / `cleanupRetryable` | API-WGSTB1~4/21/34~43 |
| §3.2 `message-delivery.ts` 归一与矩阵 | API-WGSTB1~15/18~20 |
| §3.2 `message-dispatch.ts`（队列/纠偏/上下文/回滚锁） | API-WGSTB5~17 |
| §3.2 `service.ts` `sendMessage`/`sendMessageByHuman`/`mapMessage` | API-WGSTB1~4/16/44~45 |
| §3.2 成员状态互斥 + 作用域 CAS + 激活存活校验 | API-WGSTB22~27 |
| §3.2 `member-status-sync.ts` | API-WGSTB22/24/27 |
| §3.2 `worktree-cleanup.ts`（终态先行/编排者保护/派生） | API-WGSTB28~37 |
| §3.2 `summary.ts` 固定 3 查询与未读口径 | API-WGSTB38~43 |
| §3.2 MCP `message_send.delivery` 与读工具投影（`includeDelivery:false`） | API-WGSTB18~21 |
| §3.2 `service.ts` 建会话即回写 `sessionId` 与 `D27` 持锁复核 | API-WGSTB22/25/27 |
| §3.2 GraphQL schema/resolver | 全部 GraphQL 用例 |
| §7.3 不变量看护 | API-WGSTB5~17/22~37/42 |

## 7. 相关文档

- 关联实现计划：[`20261213-feat-workgroup-stability-hardening.md`](20261213-feat-workgroup-stability-hardening.md)
- 关联技术提案：[`../proposals/20261213-feat-workgroup-stability-hardening.md`](../proposals/20261213-feat-workgroup-stability-hardening.md)
- 关联 PRD：[`../../product/draft/20261213-workgroup-stability-hardening.md`](../../product/draft/20261213-workgroup-stability-hardening.md)
- 契约：[`contracts/workgroup.graphql`](../../../contracts/workgroup.graphql)、[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)
- 领域模型：[`docs/knowledges/domain/C0-工作群组/00-上下文概览.md`](../../knowledges/domain/C0-工作群组/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/C0-工作群组/01-聚合与实体.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)
