---
description: 会话评审生命周期健壮性加固（#764）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖空有效文件集合拒绝、提交载荷结构与体积校验（BAD_USER_INPUT 冻结文案）、MCP notifications/cancelled 请求号关联收敛、停止生成联动取消、会话结束逐条 CAS 并发不覆盖、后台扫描兜底（重启等价）、取消原因读取与 SSE 兼容、鉴权与跨会话隔离
type: Permanent
---

# 会话评审生命周期健壮性加固 - API 集成测试 Spec（spec-review-lifecycle-hardening-api）

**功能名称**：会话评审生命周期健壮性加固（空评审 · 重启僵尸 · 中断联动 · 并发安全 · 载荷校验 · 状态色，Issue #764）
**关联 PRD**：[[../../product/draft/20261214-review-lifecycle-hardening.md]]
**关联实现计划**：[[20261214-feat-review-lifecycle-hardening.md]]
**关联技术提案**：[[../proposals/20261214-feat-review-lifecycle-hardening.md]]
**Spec 版本**：v1.0
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-review-lifecycle-hardening`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`（评审状态机 / 不变量 #12）与 `01-聚合与实体.md`（`SessionReview` 字段、约束、迁移 044 索引）。

> 本 spec 是 [[20261214-feat-review-lifecycle-hardening.md]] §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/session-review-lifecycle-hardening.test.ts` 落地 API-RLH1~42，夹具与 helper 收敛在 `session-review-lifecycle-hardening-support.ts`。
> 契约口径以 `contracts/agent-session.graphql`（本期仅注释增量）、`contracts/agent-session-websocket.md`（Review 生命周期）、`contracts/agent-session.openapi.yaml`（`cancelReason` 值域）为准；**本 spec 不引入契约变更**，只验证既有契约在新生命周期语义下的输出与约束。
> 测试底座复用 `tests/api/src/agent-api/session-review.test.ts`（fake controller + `mcp:request`/`mcp:response` relay + 用户 SSE + `createFrontUser`）与 `tests/api/src/support/user-stream.ts`；**不要另写一套协议 mock**。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 空有效文件集合拒绝 | MCP `agent-session-preview-tools.review`（`files` 全部无效） | PRD 功能点 1；提案 §5.1 |
| 文件解析边界 | 部分无效 / 重复 / >50 / 非数组 | PRD §3.5；提案 §5.1 |
| 提交载荷结构与体积 | `submitSessionReview(input.fileReviews/comment)` | PRD 功能点 5；提案 §5.5 |
| MCP 取消联动 | `notifications/cancelled(params.requestId)` + 原 `tools/call` 回执 | PRD 功能点 3；提案 §5.3 |
| 停止生成联动 | `cancelGeneration(sessionId)` | PRD 功能点 3；提案 §5.3 |
| 会话结束 / 并发 | `closeSession` / `session:status ended` + `submitSessionReview` | PRD 功能点 4；提案 §5.4 |
| 重启兜底扫描 | 直写过期 `PENDING` + agent-api 周期扫描 | PRD 功能点 2；提案 §5.2 |
| 读取与 SSE 兼容 | `sessionReviews` / `sessionReview` / 用户 SSE | PRD 功能点 7；提案 §3.3 |
| 鉴权与隔离 | 无 token / 他人评审 / 跨会话取消 | 提案 §3.4 / §8.2 |

### 1.2 不在本 spec 范围

- 前端原因文案、标签状态合并、面板回调——由 `T-RLH-WEB1~10` 覆盖（实现计划 §5）。
- 纯函数边界（载荷校验、合并短路、终态单调）与 `cancelBySession`/扫描器 unit——分别由 `T-RLH1~18` / `T-RLH31~32` 覆盖；本 spec 只验证「经真实 HTTP/GraphQL/MCP/SSE/DB 的可观测结果」。
- 索引创建与幂等——由 `T-RLH33`（迁移）覆盖；本 spec 只在扫描用例前确认索引可用（可选 `getIndexes()` 断言，缺失不单独判失败）。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web`——本期零改动，不在范围。
- 真实 agent 的 LLM 决策与真实 controller 进程——由 fake controller 应答；`acp:cancel` 只断言命令到达，不断言真实进程退出。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api

# 常规轮次（不含扫描专属用例）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址，不带 /graphql> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/session-review-lifecycle-hardening.test.ts

# 扫描兜底轮次（同一文件；用例以 skipIf 守卫）：先以固定周期重启 agent-api，
# 再以同一变量值运行测试（skip 守卫读取测试进程 env）
Parameters__session-review-sweep-interval-ms=1500 aspire start
SESSION_REVIEW_SWEEP_INTERVAL_MS=1500 \
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=<controller-api 基础地址> \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<mongodb-uri> \
REDIS_URL=<redis-uri> \
pnpm --dir tests/api test -- run src/agent-api/session-review-lifecycle-hardening.test.ts
```

- `tests/api` 已强制串行（`fileParallelism: false`），**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 扫描用例默认 `skipIf(!process.env.SESSION_REVIEW_SWEEP_INTERVAL_MS)`：未开启专用轮次时显式跳过并在标题标注「(需 SESSION_REVIEW_SWEEP_INTERVAL_MS)」，而不是静默通过。
- 常规轮次不设置 `MCP_REVIEW_TIMEOUT_MS`（保持默认 30 分钟），避免影响其它用例；扫描用例通过直写历史 `createdAt` 制造过期记录，**不依赖缩短超时**。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 必需 | fake controller 注册与 MCP relay |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser` 开户；缺省时整套显式失败 |
| `MONGODB_URI` | **核心用例必需** | 直读/直写 `sessionreviews`、`sessions`、`controllers`；缺省时依赖用例显式 skip |
| `REDIS_URL` | 必需 | MCP relay、`session:command`（`acp:cancel`）观测 |
| `SESSION_REVIEW_SWEEP_INTERVAL_MS` | 扫描用例必需 | 扫描轮次由 Aspire 参数 `Parameters__session-review-sweep-interval-ms=1500` 注入 agent-api；测试进程侧设同值用于 skip 守卫 |
| `SESSION_REVIEW_SWEEP_BATCH_SIZE` | 可选 | 默认 200；批量用例不需要改 |
| `MCP_REVIEW_TIMEOUT_MS` | 不需要 | 常规轮次保持默认；扫描窗口按默认阈值构造过期时间 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 本 spec 不涉及供应商凭据、Webhook 与云电脑 |

### 2.3 helpers（置于 `session-review-lifecycle-hardening-support.ts`）

| 组件 | 能力 | 断言用途 |
|---|---|---|
| `gql(query, variables, token)` | 带 token 的 GraphQL 请求，返回 `{ data, errors }` | 全部 |
| `createFakeController(tag)` | 注册 fake controller（socket.io）：回执 `acp:start`；记录 `acp:cancel`/`session:command`；维护 session → mcpEndpoint token | 全部 |
| `createWorkspace(token, controllerId, path)` / `createSession(token, input)` / `awaitAcpStart(socket, sessionId)` | 建工作区/会话并完成 `acp:start` 回执，缓存 MCP token | 全部 |
| `startPreviewTool(socket, sessionId, serverToken, args, opts?)` | 发起 `tools/call review`：**JSON-RPC `id` 可显式指定**（默认随机大整数，避免跨用例碰撞），返回 `{ relayRequestId, jsonRpcId, response }`；`response` 在评审终态/取消后 resolve | API-RLH1~28 |
| `sendMcpNotification(socket, sessionId, serverToken, method, params)` | 发送无 `id` 的 JSON-RPC 通知（`notifications/cancelled`），返回 relay `mcp:response`（期望 202） | API-RLH20~24 |
| `waitPendingReview(token, sessionId, marker, excludeIds)` | 轮询 `sessionReviews(status:PENDING,sessionId)`，取 id 不在 `excludeIds`（发起前已有 id 集合）中的新评审作为本次结果；`SessionReview` 契约不暴露 `summary`（仅 MCP 入参与落库字段），故不以 summary 匹配 | 全部创建类用例 |
| `submitReview(token, id, input)` / `closeSession(token, id)` / `cancelGeneration(token, id)` | 对应 GraphQL Mutation | 提交/关闭/停止 |
| `openUserStream(agentApiBase, token)` | 复用 `tests/api/src/support/user-stream.ts`，按谓词取 `session_review_requested/updated` | SSE 断言 |
| `readReviewDoc(id)` / `countReviews(filter)` / `seedPendingReview(overrides)` / `readSessionDoc(id)` / `deleteControllerWorkspaceDoc(sessionId)` | `mongoose.connection.db.collection(...)` 直读/直写（直写仅用于扫描、历史原因与只读工作区模拟） | API-RLH32~38 / API-RLH42 |
| `waitFor(fn, timeoutMs, label)` | 轮询收敛；**超时即失败**，不用固定 `sleep` 替代 | 全部 |

> 通用约定：GraphQL 先断言 `errors` 为空再取 `data`；错误用例断言 `errors[0].extensions.code` 与 `errors[0].message`；DB 为事实源，GraphQL 为被测输出；MCP 回执从 `body.result.content[0].text` 解析 JSON，错误从 `body.error.code/message` 读取。

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / B | `createFrontUser()` ×2（独立 token/tenant） | 全部；越权用 B 访问 A |
| F2 | fake controller + MCP token | `createFakeController`：`acp:check`/`acp:start` 成功；记录 `acp:cancel`；`acp:start` 回执带 `mcpEndpoint.token` | 全部 |
| F3 | 工作区 | `createWorkspace`（`path=/tmp/rlh-ws-<ts>`） | 全部 |
| F4 | 会话 A（主） | `createSession` + `awaitAcpStart` | 全部 |
| F5 | 会话 B（隔离） | 同 F4，第二会话 | API-RLH24/27 |
| F6 | PENDING 评审 | `startPreviewTool` 发起后 `waitPendingReview`；每个用例独立 Review（可共享会话） | 全部提交/取消用例 |
| F7 | 过期 PENDING（扫描） | 直写 `sessionreviews`：`createdAt = now - 2×MCP_REVIEW_TIMEOUT_MS`，`status:'PENDING'`，`files` 含 marker | API-RLH32~35 |
| F8 | 历史取消原因 | 直写 `status:'CANCELLED'` + `cancelReason:'timeout'/'session_closed'` | API-RLH38 |
| F9 | SSE 流 | `openUserStream(agentApiBase, tokenA/B)`，每个用例独立开启/关闭 | API-RLH20~31/37 |

> 通用约定：**写业务状态必须走真实入口**（MCP `review` / GraphQL `submitSessionReview` / `cancelGeneration` / `closeSession`）；直写仅用于「过期时间、历史取消原因」等无法用正常路径构造的变体，并在断言注明「直写模拟同一字段语义」。每个用例独立 Review / 独立 SSE；共享会话的用例不得依赖前一用例的评审状态。需要「无评审」或「已结束」会话的用例可在用例内新建会话（成本一次 `acp:start`）。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**空有效集合不得产生记录/SSE/通知**、**非法载荷不得改变评审状态**、**只有实际迁移成功的记录才推送/唤醒**、**已提交结论不得被取消覆盖**、**取消只作用于目标会话/目标评审**、**未知请求号不得取消任何评审**、**扫描不得重复推送**、**越权不得泄露存在性**、**错误响应必须带契约错误码与逐字文案**。

### 4.1 空有效集合与文件解析（API-RLH1~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH1 | 全部文件无效（越界 + 空串） | 记录当前 `sessionReviews(sessionId=A)` 条数与 SSE 流；`startPreviewTool({files:['../outside.ts','   ']})` | `body.error.code='INVALID_PARAMS'`；message 含 `no valid files` 与 `skipped 2`；DB 中该会话评审条数不变；1.5s 内无 `session_review_requested` SSE；`notifications` 无新增入站（可选直查） |
| API-RLH2 | 部分无效 | `startPreviewTool({files:['src/a.ts','../x']})` → `waitPendingReview` → `submitReview(approve)` → 等原调用 | 评审创建成功；`files=['src/a.ts']`；工具回执 JSON 含 `skipped:['../x']`；`status='Approve'` |
| API-RLH3 | 重复文件去重 | `startPreviewTool({files:['src/a.ts','./src/a.ts','src/a.ts']})` → `waitPendingReview` | 评审 `files` 仅一个 `src/a.ts`；无重复键 |
| API-RLH4 | 超过 50 个 | `files = Array.from({length:51},(_,i)=>'src/f'+i+'.ts')` | `body.error.code='INVALID_PARAMS'`；message 含 `too many files (max 50)`；零记录 |
| API-RLH5 | `files` 非数组 / 缺失 | `startPreviewTool({files:'src/a.ts'})`、`startPreviewTool({})` | 均 `INVALID_PARAMS`；message 含 `files 必填`；零记录 |

### 4.2 提交载荷结构与体积（API-RLH6~19）

> 公共前置：每个用例用 `startPreviewTool` 创建一个独立 PENDING 评审（声明文件 `src/a.ts`、`src/b.ts` 等），拿到 `reviewId` 后提交；拒绝类用例提交后断言状态仍 `PENDING`。

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH6 | 顶层为数组 | `fileReviews: []` | `errors[0].extensions.code='BAD_USER_INPUT'`；message=`fileReviews must be a plain object`；DB 仍 `PENDING`、`fileReviews` 为空 |
| API-RLH7 | 顶层为字符串 | `fileReviews: 'x'` | 同 RLH6 文案与状态 |
| API-RLH8 | 未知文件键 | `fileReviews:{'src/unknown.ts':[]}` | code `BAD_USER_INPUT`；message=`fileReviews contains unknown file path: src/unknown.ts`；状态不变 |
| API-RLH9 | 键归一与冲突 | ① 提交 `fileReviews:{'./src/a.ts':[]}` 并 `status:'comment'`；② 另建评审提交 `{'./src/a.ts':[],'src/a.ts':[]}` | ① 提交成功（不被误判未知键），落库键归一为 `src/a.ts`，`status='COMMENTED'`；② 拒绝且 `extensions.code='BAD_USER_INPUT'`、message=`duplicate file path after normalization: src/a.ts`，状态仍 `PENDING` |
| API-RLH10 | 值非数组 | `fileReviews:{'src/a.ts':'x'}` | code `BAD_USER_INPUT`；message=`fileReviews value must be an array: src/a.ts` |
| API-RLH11 | 元素非 plain object | `fileReviews:{'src/a.ts':['x']}` | message=`comment must be a plain object: src/a.ts` |
| API-RLH12 | `body` 非字符串 | `fileReviews:{'src/a.ts':[{id:'c1',body:1}]}` | message=`comment body must be a string: src/a.ts` |
| API-RLH13 | 单文件超量 | `{'src/a.ts': Array.from({length:101},(_,i)=>({id:'c'+i,body:'x'}))}` | message=`too many comments for file: src/a.ts (max 100)` |
| API-RLH14 | 总超量 | 6 个声明文件 × 84 条（单文件 ≤100、总数 504） | message=`too many comments (max 500)` |
| API-RLH15 | 单条正文超长 | `body:'x'.repeat(10_001)`（1 条） | message=`comment body too long (max 10000 characters)` |
| API-RLH16 | 总体意见超长 | `comment:'x'.repeat(10_001)` | message=`comment too long (max 10000 characters)` |
| API-RLH17 | 总载荷超字节 | 3 个声明文件 × 90 条 × `body:'x'.repeat(1100)`（总数 270 <500、单文件 <100，UTF-8 >256KiB） | message=`review payload too large (max 262144 bytes)`；状态不变 |
| API-RLH18 | 合法 `{}` + 总体意见 | `fileReviews:{}`, `comment:'仅总体意见'`, `status:'comment'` | 成功；`status='COMMENTED'`；`fileReviews={}`；`comment` 保留；`resolvedAt` 非空 |
| API-RLH19 | 白名单拷贝 + 拒绝后可重试 | ① 提交含 `extra:'drop'`、`secret:{...}` 的合法批注 → 断言落库元素仅 `id/anchor/body/createdAt`；② 另建评审先提交非法载荷（未知键）→ 再提交合法载荷 | ① `extra/secret` 不落库；② 第一次状态仍 `PENDING`，第二次成功转终态 |

> 说明：`fileReviews: null` 由 GraphQL `JSON!` 在框架层拒绝，不属于本契约的 `BAD_USER_INPUT` 文案，不单列用例。

### 4.3 MCP 取消联动（API-RLH20~25）

> 前置：`startPreviewTool` 支持显式 JSON-RPC `id`（与 relay 的 `requestId` 不是同一概念，取消使用前者）。每个用例使用独立 `id`。

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH20 | 数字请求号取消 | 发起评审（`jsonRpcId=90001`）→ `waitPendingReview` → `sendMcpNotification('notifications/cancelled',{requestId:90001})` | 通知返回 202；原 `tools/call` 回执 `{cancelled:true,reason:'generation_cancelled'}`；DB `CANCELLED`、`cancelReason='generation_cancelled'`、`resolvedAt` 非空；SSE 恰一条 `session_review_updated(CANCELLED)` |
| API-RLH21 | 字符串请求号取消 | 同 RLH20，`requestId:'90002'`（原 `id` 为数字 90002） | 命中同一评审；回执与 DB 同 RLH20 |
| API-RLH22 | 未知请求号 | 发起评审（`90003`）→ 发送 `{requestId: 99999}` → 等 1s 再提交 | 通知 202；评审仍 `PENDING`；无该评审的 CANCELLED SSE；随后提交成功 |
| API-RLH23 | 缺 `requestId` | 发送 `notifications/cancelled` 无 `params` | 通知 202；零评审变化；无错误抛出/无 5xx |
| API-RLH24 | 跨会话隔离 | 会话 A 发起评审（`90004`）；从**会话 B** 发送 `{requestId:90004}` | 会话 A 评审仍 `PENDING`；B 的通知 202；无取消 SSE（关联键含 `sessionId`） |
| API-RLH25 | 取消后不可提交 | RLH20 后 `submitReview(approve)` | `errors[0].message='Review not found or already resolved'`；状态仍 `CANCELLED`；`cancelReason` 不被覆盖 |

### 4.4 停止生成联动（API-RLH26~28）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH26 | 停止生成收敛本会话 | 会话 A 创建 2 个 PENDING 评审；监听 fake controller `acp:cancel`；`cancelGeneration(sessionId=A)` | 返回 `true`；fake 收到 1 次 `acp:cancel`；2 个评审均 `CANCELLED(generation_cancelled)`；SSE 每个评审恰一条 CANCELLED |
| API-RLH27 | 不影响其它会话 | 会话 B 另创建 1 个 PENDING；执行 RLH26 的 `cancelGeneration(A)` | B 的评审仍 `PENDING`；B 无 CANCELLED SSE |
| API-RLH28 | 无可取消评审 | 新会话（或已全部终态）`cancelGeneration` | 返回 `true`；无 `acp:cancel` 错误、无评审写、无 CANCELLED SSE；后续仍可正常发起评审 |

### 4.5 会话结束与并发（API-RLH29~31）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH29 | 并发提交 + 关闭（多轮） | ① 同一评审上并行 `submitReview(approve)` 与 `closeSession`，重复 3 轮（每轮新评审）；② 另建评审先 `closeSession`、再 `submitReview`，确定性命中取消侧先赢 | ① 每轮不变量：若提交成功 → 最终 `APPROVED`、`cancelReason=null`、`resolvedAt` 非空，且**无**该评审的 CANCELLED SSE；若提交失败（`Review not found or already resolved`）→ 最终 `CANCELLED(session_closed)`；任一分支均不得出现「提交返回成功但最终 CANCELLED」；② 先关闭场景：提交返回 `Review not found or already resolved`，最终 `CANCELLED(session_closed)` |
| API-RLH30 | 关闭只取消未提交 | 3 个评审：1 个先提交为 `APPROVED`、2 个保持 PENDING → `closeSession` | 已提交仍 `APPROVED` 且无 CANCELLED SSE；2 个 PENDING 变 `CANCELLED(session_closed)`；SSE 仅这 2 条 CANCELLED；`sessionReviews` 终态可读 |
| API-RLH31 | 关闭幂等 | 重复 `closeSession`（或 publish 两次 `ended`） | 评审状态不二次变化；CANCELLED SSE 不重复；`cancelReason`/`resolvedAt` 保持首次值 |

### 4.6 后台扫描兜底（API-RLH32~35，需 `SESSION_REVIEW_SWEEP_INTERVAL_MS=1500`）

> 前置：`seedPendingReview` 直写过期 `PENDING`（`createdAt = now - 2×MCP_REVIEW_TIMEOUT_MS`），不经过 MCP 创建，因此**进程内没有等待器与定时器**，等价于「重启后遗留单」。

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH32 | 过期遗留单收敛 | seed 1 条过期 PENDING（marker `sweep-1`）；`waitFor(DB status==='CANCELLED', 10_000)` | `cancelReason='timeout'`；`resolvedAt` 非空；`sessionReviews` 可读；SSE 恰一条 `session_review_updated(CANCELLED)` |
| API-RLH33 | 新鲜 PENDING 不误伤 | 通过 MCP 创建 1 条 PENDING（`createdAt=now`）；等待 ≥2 个扫描周期 | 仍 `PENDING`；无 CANCELLED SSE；随后可正常提交 |
| API-RLH34 | 重复扫描幂等 | RLH32 收敛后，再等待 ≥2 个周期；记录 `resolvedAt` | 状态/`resolvedAt`/`cancelReason` 不变；无第二条 CANCELLED SSE；无 error 日志导致的重试写 |
| API-RLH35 | 小批量全部收敛 | seed 3 条过期 PENDING（不同会话 marker） | 每个均在 3 个周期内 `CANCELLED(timeout)`；无遗漏、无重复推送 |

### 4.7 读取与 SSE 兼容（API-RLH36~38）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH36 | 新原因读取 | 触发一次 `generation_cancelled` 后查询 `sessionReviews(sessionId)` 与 `sessionReview(id)` | 两处 `cancelReason='generation_cancelled'`；`status='CANCELLED'`；`fileReviews=null` |
| API-RLH37 | SSE 载荷 | 打开用户 SSE → 触发停止生成 | `session_review_updated.data.review.cancelReason='generation_cancelled'`；`status='CANCELLED'`；无正文/批注内容 |
| API-RLH38 | 历史原因兼容 | 直写 `CANCELLED(timeout)` 与 `CANCELLED(session_closed)` 两条（F8）→ `sessionReviews` | 均可读、字段完整；旧值不报错、不被改写 |

### 4.8 鉴权与隔离（API-RLH39~42）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-RLH39 | 越权 + 畸形载荷不泄露存在性 | 用户 B 对 A 的评审提交 `fileReviews:[]` | `errors[0].message='Review not found or already resolved'`，**无** `BAD_USER_INPUT` 扩展码；A 的评审状态不变 |
| API-RLH40 | 越权停止生成 | 用户 B `cancelGeneration(sessionId=A)` | 返回 `false`；A 的 PENDING 评审不变；无 `acp:cancel` |
| API-RLH41 | 未登录 | 无 token 调 `submitSessionReview` / `cancelGeneration` | `errors[0].message='Not authenticated'`；零副作用 |
| API-RLH42 | 只读会话守卫 | 用例内新建专用工作区 + 会话（并创建一个 PENDING 评审）→ 直写删除该会话 `controllerWorkspaceId` 对应的 `controllerworkspaces` 文档（模拟工作区缺失）→ `cancelGeneration(sessionId)` | `errors[0].message='session is ended'`（逐字）；评审仍 `PENDING`、无 `acp:cancel`；用 `session.readOnlyReason` 复核为 `WORKSPACE_MISSING` |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. 全部文件无效仍创建评审、产生 SSE 或通知；或错误不是 `INVALID_PARAMS` / 缺少 `no valid files`。
2. 部分无效未回带 `skipped`，或重复路径未去重，或 >50 未拒绝。
3. 非法载荷返回 200/成功、或错误码不是 `BAD_USER_INPUT`、或文案不是冻结文案、或状态被改变。
4. 合法 `{}` + 总体意见不能提交，或白名单外字段落库。
5. 取消请求号未归一（字符串/数字不互通）、未知/缺失请求号误取消、跨会话误取消、`finally` 未注销导致后续同号误取消。
6. 原 `tools/call` 未在取消后返回 `{cancelled:true,reason:'generation_cancelled'}`，或评审未落 `CANCELLED(generation_cancelled)`。
7. `cancelGeneration` 未先下发 `acp:cancel`，或未收敛本会话评审，或误伤其它会话，或收敛失败向用户报错。
8. 并发「提交 + 关闭」出现「提交成功但最终 CANCELLED」，或对已提交评审推送 CANCELLED。
9. 重复关闭/重复扫描产生第二条 CANCELLED SSE 或改写 `resolvedAt`。
10. 过期遗留单未在约定周期内收敛，或新鲜 PENDING 被误取消，或批量遗漏。
11. 读取/SSE 的 `cancelReason` 不是 `generation_cancelled`，或历史 `timeout/session_closed` 读取报错。
12. 越权/未登录/只读或已结束会话未按契约文案拒绝，或泄露他评审存在性，或产生副作用。
13. 响应包含未显式断言的 GraphQL `errors`，或用模糊匹配替代错误码/逐字文案/字段值。

### 5.2 套件级失败判定

- **用例顺序依赖**：任一用例单独运行必须通过（共享会话时每用例自建 Review；扫描用例自建 seed）。
- **共享状态污染**：用户/控制器/会话未按用例隔离，或 SSE 流未在用例结束关闭导致串事件。
- **直写越界**：除「过期 `createdAt`、历史 `cancelReason`、会话终态、`controllerworkspaces` 文档删除（模拟工作区缺失）」外，直写业务字段（文件、批注、归属、状态机中间态）视为越界。
- **事件观测缺失**：未订阅用户 SSE 或未记录 fake controller `acp:cancel`，导致「只对迁移推送」「命令先发」不可判定。
- **前置缺失**：`MONGODB_URI` 缺失时依赖 DB 的用例必须显式 skip 并标注；`SESSION_REVIEW_SWEEP_INTERVAL_MS` 缺失时扫描用例必须显式 skip。
- **时间阈值滥用**：用固定 `sleep` 替代 `waitFor`；或把扫描等待阈值设为恰好一个周期（应留 ≥2 个周期余量）。
- **依赖不存在的能力**：不得假设扫描可手动触发、不得假设 `MCP_REVIEW_TIMEOUT_MS` 可注入到已启动实例、不得直接调用未暴露的内部函数。

### 5.3 执行纪律

- 先跑既有基线 `tests/api/src/agent-api/session-review.test.ts`（`T-API-SR1~16`），再跑本 spec；两者均须通过。
- **常规轮次**与**扫描轮次**分开执行：扫描轮次需以 `SESSION_REVIEW_SWEEP_INTERVAL_MS=1500` 重启 agent-api；不得在同一实例上先跑常规再跑扫描（避免历史遗留单干扰）。
- 不与 `tests/e2e` 并行；不在同一 Mongo 库上并发跑多个测试进程。
- 失败时保留 `sessionreviews` / `sessions` 快照、用户 SSE 事件序列、fake controller `acp:cancel` 记录与 agent-api 日志（`review.*`），便于区分「判决 / CAS / 扫描 / 命令时序」问题。
- 扫描用例结束前清理直写 seed（按 marker 删除），避免污染后续套件。

## 6. 与实现计划的映射

| 实现计划条目 | 本 spec 覆盖 |
|---|---|
| §3.2 `session-preview-tools.ts` 空集合拒绝与文件解析 | API-RLH1~5 |
| §3.2 `session-review-validation.ts` + `submit` 校验前置于 CAS | API-RLH6~19 |
| §3.2 `session-review-request-registry.ts` + MCP 取消 | API-RLH20~25 |
| §3.2 `session.ts cancelGeneration` 联动（best-effort） | API-RLH26~28 |
| §3.2 `session-review-service.ts` 逐条 CAS / `cancelBySession` | API-RLH29~31 |
| §3.2 `session-review-sweeper.ts` + 迁移 044 索引 | API-RLH32~35 |
| §3.2 `mapReview` / SSE / `cancelReason` 值域 | API-RLH36~38 |
| §3.2 归属与多租户边界 | API-RLH39~42 |
| §3.1 契约注释（错误码/副作用） | API-RLH6~19 / API-RLH26~28 |
| §4.2 领域模型 8 条口径 | 全部（实现期核对用） |

## 7. 相关文档

- 关联实现计划：[`20261214-feat-review-lifecycle-hardening.md`](20261214-feat-review-lifecycle-hardening.md)
- 关联技术提案：[`../proposals/20261214-feat-review-lifecycle-hardening.md`](../proposals/20261214-feat-review-lifecycle-hardening.md)
- 关联 PRD：[`../../product/draft/20261214-review-lifecycle-hardening.md`](../../product/draft/20261214-review-lifecycle-hardening.md)
- 契约：[`contracts/agent-session.graphql`](../../../contracts/agent-session.graphql)、[`contracts/agent-session-websocket.md`](../../../contracts/agent-session-websocket.md)、[`contracts/agent-session.openapi.yaml`](../../../contracts/agent-session.openapi.yaml)
- 领域模型：[`docs/knowledges/domain/50-会话与交互/00-上下文概览.md`](../../knowledges/domain/50-会话与交互/00-上下文概览.md)、[`01-聚合与实体.md`](../../knowledges/domain/50-会话与交互/01-聚合与实体.md)
- 测试规范：[`tests/api/AGENTS.md`](../../../tests/api/AGENTS.md)、[`docs/engineering/common-rules.md`](../common-rules.md)
- 既有基线：[`tests/api/src/agent-api/session-review.test.ts`](../../../tests/api/src/agent-api/session-review.test.ts)
