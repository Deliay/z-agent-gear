---
description: Review 核心状态管理与草稿持久化（#757）后端 API 集成测试 spec——范围、环境、数据准备、用例清单与断言、失败判定（可独立执行）；覆盖评审详情字段与三锚点批注原样回读、PENDING/CANCELLED 的 fileReviews=null、三动作提交与幂等 CAS、空载荷合法性、会话维度 statuses 双分区查询与排序、status/statuses 互斥、50/20 上限与 PENDING 优先、跨用户与未认证隔离、终态只读快照、SSE 载荷与零契约变更回归
type: Permanent
---

# Review 核心状态管理与草稿持久化 - API 集成测试 Spec（spec-review-draft-persistence-api）

**功能名称**：Review 核心状态管理与草稿持久化（Issue #757）
**关联 PRD**：[[../../product/draft/20261214-review-draft-persistence.md]]
**关联实现计划**：[[20261214-feat-review-draft-persistence.md]]
**关联技术提案**：[[../proposals/20261214-feat-review-draft-persistence.md]]
**关联契约**：[[../../../contracts/agent-session.graphql]]（**本 spec 不引入契约变更**）
**Spec 版本**：v1.0
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-review-draft-persistence`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`「评审状态机」与 `01-聚合与实体.md` `SessionReview` 字段/查询口径。

> 本 spec 是 [[20261214-feat-review-draft-persistence.md]] §3.5/§5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/review-draft-persistence.test.ts` 落地 `API-RVDP1~15`，夹具与 helper 收敛在 `review-draft-persistence-support.ts`。
>
> **定位说明**：本需求**零后端改动**（零 schema、零模型、零迁移）。本 spec 不是「新功能测试」，而是**前端新消费面的回归契约**——保证新面板/新入口依赖的读取、过滤、排序、提交与隔离语义在任何后续改动中不被破坏；同时以一条「零契约变更」用例守住「不需要改后端」这一结论。
>
> **复用与交叉说明**：既有 `tests/api/src/agent-api/session-review.test.ts` 已覆盖 `T-API-SR1~16`（MCP 创建、提交、取消、过滤、上限、隔离、SSE），`session-content-preview.test.ts` 覆盖 `sessionFileContent`。本 spec **复用其协议 mock 与 helper 范式**，定位为**独立可执行的消费面回归契约**：与既有用例存在有意交叉，但不删除、不改写既有断言，只补充本需求新依赖的语义（三锚点原样回读且 `comment` 不 trim、空载荷提交、`PENDING` 的 `fileReviews=null`、会话维度双分区与精确计数隔离、终态快照形状、SSE 载荷字段、契约字段集合零漂移）。若团队后续合并两套文件，以 `T-API-SR*` 既有断言为基线、以本 spec 的消费面断言为增量。
>
> **返工修订占位**：如本 spec 在实现期发现与代码事实不符（例如某错误文案或上限口径变化），以代码为准修订本文件并在实现计划 §8.1 追加 F 条目。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 评审详情（终态回看数据源） | `sessionReview(id)` | PRD 功能点 4；提案 §3.2 |
| 评审列表（会话维度双分区） | `sessionReviews(statuses, sessionId)` | PRD 功能点 5；提案 §3.2 / D7 |
| 提交（全文件批注一次提交） | `submitSessionReview(id, input)` | PRD 功能点 1；提案 §3.3 |
| 终态错误 | 重复提交 / 已取消提交 | PRD 功能点 6；提案 §3.5 |
| 取消态快照 | `CANCELLED` 的 `cancelReason` / `resolvedAt` / `fileReviews=null` | PRD 功能点 4 |
| 鉴权与归属 | 无 token / 他人评审 | 提案 §3.6 |
| 文件内容读取（终态回看定位） | `sessionFileContent(sessionId, path)` | PRD 功能点 4 / 提案 §3.6 |
| 实时事件载荷（入口计数与终态切换） | SSE `session_review_requested` / `session_review_updated` | PRD 功能点 5；提案 §3.4 |
| 契约零变更 | `contracts/agent-session.graphql` + codegen | 提案 §3.1 |

### 1.2 不在本 spec 范围

- 前端草稿持久化、store、受控组件、定位协议、弹层与入口 UI——由 `T-RVDP*` / `T-RVDP-WEB*` / `T-RVDP-WEB-B*` 覆盖（实现计划 §5）。
- MCP `review` 工具的创建链路与超时/取消细节——既有 `T-API-SR1/SR4/SR6` 覆盖；本 spec 仅借用其构造 PENDING 的手段。
- 评审生命周期加固（逐条 CAS、超时兜底扫描、中断联动取消、载荷服务端校验、`cancelReason` 值域扩展）——#764 负责，本 spec 不新增断言。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web`——零改动，不在范围。
- 真实 LLM 决策与真实 agent 进程——用 fake controller + MCP relay 显式驱动。

## 2. 环境

### 2.1 编排与执行

```bash
# 仅允许 Aspire 编排（tests/api/AGENTS.md 口径）
aspire start && aspire wait agent-api && aspire wait controller-api
aspire describe agent-api
aspire describe controller-api

API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<aspire 连接串，需 tlsAllowInvalidCertificates=true> \
pnpm --dir tests/api test review-draft-persistence
```

- **过滤命令不要带 `--`**：`pnpm --dir tests/api test review-draft-persistence` 直接跟过滤串；写成 `test -- review-draft-persistence` 时 pnpm 12 会把 `--` 透传给 vitest，导致按全量套件执行（实现期已踩坑并修正）。
- **串行执行**：`tests/api` 已 `fileParallelism: false`；禁止与本 spec 之外的 API 套件或 `tests/e2e` 并行（共用 Mongo/Redis/服务进程）。
- **服务就绪判据**：`aspire wait` 成功且 `GET ${CONTROLLER_API_URL}/health`（或既有健康探测）返回 ok。

### 2.2 环境变量

| 变量 | 必填 | 用途 |
|---|---|---|
| `API_URL` | 是 | agent-api GraphQL |
| `CONTROLLER_API_URL` | 是 | controller-api 基础地址（不带 `/graphql`），fake controller WebSocket 连接 |
| `INTERNAL_API_TOKEN` | 是 | `createFrontUser` 开户；缺失即显式失败，不跳过 |
| `MONGODB_URI` | 是（`API-RVDP7` 取消态直插、`API-RVDP9` 造量、`API-RVDP13` 取消态） | 直接 seed `sessionreviews`；Aspire 自签 TLS 需 `tlsAllowInvalidCertificates=true` |
| `REDIS_URL` | 否 | 本 spec 不直接断言 Redis |

### 2.3 helpers（置于 `review-draft-persistence-support.ts`）

| helper | 职责 |
|---|---|
| `gql(query, variables, token?, workspaceId?)` | POST `${API_URL}`，返回 `{ status, json }`；保留逐字 `errors[0].message` |
| `createFrontUser(prefix)` | 复用 `../support/front-users.js`；返回 `{ token, userId, tenantId }` |
| `seedSessionWithReviews(db, { userId, tenantId, sessionId, controllerId, specs })` | 批量插入 `sessionreviews`（`API-RVDP9` 造量、`API-RVDP13` 造取消态）；**仅插入本用例新建用户的数据，不清理他人数据** |
| `openFakeController(rawKey)` | 复用 `session-review.test.ts` 模式：Socket.IO `register` → `registered.controllerId` |
| `startSessionWithRelay(socket, controllerId, workspaceId, token)` | 等待 `acp:start`、记录 `mcpEndpoint.token`、回 `acp:start:result` |
| `triggerReview(socket, sessionId, files, summary)` | 发起 MCP `review` 调用但不等结果（同步长等待），用于制造 PENDING |
| `waitForPendingReview(token, sessionId, file, deadlineMs = 15_000)` | 轮询 `statuses:[PENDING]` 直到出现指定文件（400ms 步进），超时抛错 |
| `submitReview(token, id, input)` | `submitSessionReview` 包装，返回 `{ data, errors }` |
| `respondFileReads(socket, files)` | fake controller 挂载 `fs:read-file` 监听并按路径回 `fs:read-file:result`：本路径下发字段为 `{ requestId, path }`（`maxBytes` 在本链路恒为 undefined，兼容处理即可），回执 `{ requestId, success:true, content, truncated:false, sizeBytes }`；未命中路径回 `{ success:false, error:'not found' }`（对齐 `tests/e2e/src/helpers.ts` 的 `respondFileReads`）。**`API-RVDP12` 必须挂该应答器** |
| `closeSession(token, sessionId)` | `closeSession` mutation，用于构造已结束（只读）会话 |
| `internalApi(path, method, body)` | 复用 `tests/api/src/support/control-plane.ts` 的内部接口，用于 `API-RVDP10b` 建团队租户与加成员 |
| `openUserStream(apiBase, token)` | 复用 `../support/user-stream.js`，用于 SSE 断言 |

**测试数据命名**：所有 username 前缀短且唯一（`rvdpu-<ts>` / `rvdpo-<ts>`），文件路径带 `rvdp-` 前缀，避免与既有套件冲突。

## 3. 数据准备（fixtures）

| 夹具 | 构造方式 | 生命周期 |
|---|---|---|
| 用户 A（归属人）、用户 B（隔离对照） | `createFrontUser('rvdpu-<ts>')` / `createFrontUser('rvdpo-<ts>')` | 套件级，`beforeAll` |
| 控制器 Key + fake controller socket | `createControllerKey(type:'local')` → rawKey → `openFakeController` | 套件级 |
| 工作区 `path=/tmp/rvdp-ws-<ts>` | `createWorkspace(controllerId, path)` | 套件级 |
| 会话 `S1`（用户 A） | `createSession({controllerId, workspaceId, acpServerType:'opencode', mcpServerIds:[]})` + fake `acp:start` 回执 | 套件级，仅供 `API-RVDP1~5` / `API-RVDP10~12` / `API-RVDP14` |
| 精确计数会话 `S6` / `S7`（用户 A） | 用例内新建（同工作区），分别供 `API-RVDP6` / `API-RVDP7` 独占 | 用例级；**不复用 S1**，避免前序用例残留破坏精确计数 |
| 造量会话 `S9`（用户 A） | `API-RVDP9` 独占；55 条终态 `createdAt` 取 `now - 1s/2s/...`，25 条混合（13 PENDING / 12 REJECTED）`createdAt` 取 `now + 1s/2s/...`（**必须晚于全部终态**，以适配 service 的 `limit * 2 = 40` 候选窗口） | 用例级 |
| 只读会话 `S12`（用户 A） | 用例内新建 → `closeSession(S12)`（`status:'ended'`）→ 在 fake controller 在线且已挂 `respondFileReads` 前提下调用 `sessionFileContent` | `API-RVDP12` 专用 |
| PENDING 评审 | `triggerReview` 后 `waitForPendingReview` | 用例级，按需创建 |
| 终态评审 | 对 PENDING 调 `submitReview`（approve/reject/comment） | 用例级 |
| 取消态评审 | `seedSessionWithReviews` 直插 `status:'CANCELLED', cancelReason:'session_closed', resolvedAt`（**不使用 `closeSession` 批量取消**：`cancelBySession` 为不等待的异步调用，结果时序不确定） | `API-RVDP7` / `API-RVDP13` |
| 批量评审（55 条终态 + 25 条混合） | `seedSessionWithReviews` 直插（含 `userId/tenantId/sessionId/controllerId`、`files:[{path,absPath}]`、`createdAt/resolvedAt`） | `API-RVDP9` 专用 |

约束：

- seed 文档必须带 `userId` + `tenantId` + `sessionId` + `controllerId`（归属与 workspace 隔离依赖），否则列表不可见。
- `files` 必须是 `{path, absPath}` 子文档（`absPath` 指向 `/tmp` 下不存在的路径也可，仅用于列表展示）。
- 每个用例创建的数据不得依赖前一用例的残留；造量数据置于独立用户/会话，避免污染其他断言。

## 4. 用例清单与断言

> 断言全部针对 GraphQL 响应与 DB 可观测事实；错误文案逐字匹配。命名 `API-RVDP<n> <标题>`。

### 4.1 详情读取（终态回看数据源，API-RVDP1~2）

**API-RVDP1 三锚点批注原样回读**

- 准备：创建 PENDING 评审 → `submitSessionReview(approve)`，`fileReviews` 同时包含：
  - `code`：`{kind:'code', filePath, startLine:3, endLine:5}`
  - `markdown`：`{kind:'markdown', text:'选中的片段', startOffset:10, endOffset:16}`
  - `html`：`{kind:'html', selector:'#app > main:nth-of-type(1)', innerHtml:'<p>x</p>'}`
  - 另一文件为空数组 `[]`；总体意见 `'  整体 OK  '`（前后空格）
- 断言：
  - `sessionReview(id).status === 'APPROVED'`、`resolvedAt` 非空。
  - `fileReviews` 的键集合与提交完全一致（含空数组文件键）。
  - 三类 anchor 字段逐个 `toEqual`（不裁剪、不改名、不补默认值）。
  - `comment === '  整体 OK  '`（服务端不 trim，trim 属前端职责）。
  - `id` / `sessionId` / `files` 与创建时一致。

**API-RVDP2 PENDING 详情：`fileReviews` 与 `comment` 为空**

- 准备：制造 PENDING 评审。
- 断言：`fileReviews === null`、`comment === null`、`cancelReason === null`、`resolvedAt === null`、`status === 'PENDING'`、`files` 与发起时一致（顺序一致）。
- 意义：前端「待审以草稿为准」的数据前提。

### 4.2 提交与幂等（API-RVDP3~5）

**API-RVDP3 三动作提交与终态快照**

- 准备：三个新的 PENDING 评审，分别以 `approve` / `reject` / `comment` 提交（载荷含至少一个文件批注 + 总体意见）。
- 断言：
  - 返回值 `status` 分别为 `APPROVED` / `REJECTED` / `COMMENTED`，`resolvedAt` 非空。
  - 返回值 `fileReviews` / `comment` 与入参逐字一致（提交返回值即可作为前端终态快照，无需再查）。
  - 再次 `sessionReview(id)` 与返回值一致。

**API-RVDP4 空载荷与空总体意见合法**

- 准备：新 PENDING 评审，提交 `{ fileReviews: {}, comment: null, status: 'comment' }`。
- 断言：成功（无 `errors`），`fileReviews === {}`、`comment === null`、`status === 'COMMENTED'`。
- 意义：前端「无批注 + 无总体意见」的提交路径不被服务端拒绝（空反馈拦截属 #759）。

**API-RVDP5 重复提交逐字错误**

- 准备：已提交的评审。
- 断言：再次 `submitSessionReview` 返回 `errors[0].message === 'Review not found or already resolved'`；DB 中该评审 `status` / `fileReviews` / `resolvedAt` 未变化。
- 意义：前端「已结束 → 保护态 + 保留草稿」的错误判定依据。

### 4.3 会话维度列表（弹层双分区，API-RVDP6~9）

**API-RVDP6 待审分区：`statuses:[PENDING] + sessionId` 仅本会话**

- 准备：**独立会话 `S6`** 造 3 条 PENDING；另建会话 `S2`（同用户）造 1 条 PENDING。
- 断言：
  - `sessionReviews(statuses:[PENDING], sessionId:S6)` 长度 3，全部 `PENDING`，全部 `sessionId === S6`。
  - 不含 `S2` 的评审。
  - 排序：`createdAt` 倒序（逐条比较）。
- 意义：弹层「待审」分区与入口计数的查询口径。

**API-RVDP7 历史分区：四终态 + `sessionId` 与 `resolvedAt` 倒序**

- 准备：**独立会话 `S7`** 各造 `APPROVED` / `REJECTED` / `COMMENTED` / `CANCELLED` 各 1 条（`CANCELLED` 经 `seedSessionWithReviews` 直插，**不用 `closeSession`**），构造错开的 `resolvedAt`。
- 断言：
  - `sessionReviews(statuses:[APPROVED,REJECTED,COMMENTED,CANCELLED], sessionId:S7)` 返回 4 条，状态集合完全命中，`PENDING` 不出现。
  - 顺序按 `resolvedAt` 倒序（逐条比较）。
  - `CANCELLED` 条目 `cancelReason === 'session_closed'`、`resolvedAt` 非空；其余 `cancelReason === null`。
- 意义：弹层「历史」分区、终态回看列表与取消原因展示。

**API-RVDP8 `status` 与 `statuses` 互斥逐字报错**

- 断言：`sessionReviews(status:'PENDING', statuses:['APPROVED'])` → `errors[0].message === 'Provide either status or statuses, not both'`、`extensions.code === 'BAD_USER_INPUT'`。
- 附加：**独立会话 `S8`** seed 25 条终态；`statuses: []` 与无过滤均返回**恰好 20 条**（默认上限）且结果 id 集合一致、无重复、`resolvedAt` 倒序，不报错。

**API-RVDP9 上限口径：`statuses` 50 / 无过滤 20，且 PENDING 在前**

- 准备：**独立会话 `S9`**，seed 55 条终态（`createdAt = now - 1s, -2s, …`）+ 25 条混合（13 PENDING / 12 REJECTED，`createdAt = now + 1s, +2s, …`，**必须晚于全部终态**）。`createdAt` 必须有序错开且混合数据晚于终态，否则 service 的 `limit * 2 = 40` 候选窗口会把 PENDING 挤掉。
- 断言：
  - `statuses:[四个终态]` → 恰好 50 条。
  - 无 `status/statuses` → 恰好 20 条，前段全部 `PENDING`，`PENDING` 段内 `createdAt` 倒序。
  - 结果中不存在同一 `id` 重复。
- 意义：弹层不做分页的已知边界（提案 §5.3）；前端不得假设「全量」。

### 4.4 鉴权、归属与文件读取（API-RVDP10~12）

**API-RVDP10 跨用户隔离**

**10a 独立个人租户**

- 准备：用例内新建一条 PENDING 评审（`rvdp-owner-guard.ts`），使「归属拦截」可独立于 CAS 终态命中，并保留归属人正控制。
- 断言（用户 B）：
  - `sessionReviews(sessionId:S1)` → `[]`（不因知道 sessionId 而可见）。
  - `sessionReview(id)` → `null`。
  - `submitSessionReview(id, …)` → `errors[0].message === 'Review not found or already resolved'`。
- 断言（用户 A）：越权提交后该评审仍为 `PENDING`（未被改写）；随后 A 提交成功转 `APPROVED`（未误伤归属人）。

**10b 同团队租户 + `x-workspace-id`（对齐 `T-API-SR16`）**

- 准备：`internalApi('POST /internal/tenants')` 建团队租户 → 把用户 A、B 的 username 加入为成员 → 直插一条 `tenantId=团队租户`、`userId=A` 的 PENDING 评审（`sessionId` 用 S1）。
- 断言：
  - 正控制：用户 A 携带团队 global workspace 头可读到该评审（证明租户上下文生效）。
  - 用户 B 携带同头：列表不含该 id、详情 `null`、提交返回 `Review not found or already resolved`。
  - 用户 A 随后提交成功（未误伤归属人）。
- 意义：`SessionReview` 按 `userId` 主键 + `tenantId` 辅助隔离，同租户其他成员不可读不可提交（提案 §3.6）。

**API-RVDP11 未认证**

- 断言（无 Authorization）：`sessionReview` / `sessionReviews` / `submitSessionReview` 均返回 `errors[0].message === 'Not authenticated'`。
- 意义：前端全局拦截与草稿清理（D3）的触发条件。

**API-RVDP12 文件内容读取：会话归属与只读会话**

- 准备：
  - fake controller 已注册且在线，`respondFileReads(socket, { '/tmp/rvdp-ws-<ts>/rvdp-file.ts': 'line1\nline2\n' })`（键为绝对路径；relay 下发的是 `path.resolve(worktreePath ?? cwd, 相对路径)`）。
  - 用例内新建只读会话 `S12`（同工作区）→ `closeSession(S12)`。
- 断言：
  - 用户 A：`sessionFileContent(S12, 'rvdp-file.ts')` 返回 `path === 'rvdp-file.ts'`、`content === 'line1\nline2\n'`（12 字节）、`truncated === false`、`sizeBytes === 12`；已结束（只读）会话仍允许读取。
  - 用户 B：`sessionFileContent(S12, 'rvdp-file.ts')` → `errors[0].message === 'Session not found'`（归属校验先于 relay）。
  - 越界路径 `../../etc/passwd`：`extensions.code === 'BAD_USER_INPUT'`（路径守卫）。
- 意义：终态回看的文件内容与定位依赖；确保 fake controller 显式应答，避免 15s 超时被误判为失败。

### 4.5 终态只读快照与实时载荷（API-RVDP13~15）

**API-RVDP13 取消态只读快照**

- 准备：seed `CANCELLED` 评审（`cancelReason:'session_closed'`, `resolvedAt` 有值, `fileReviews:null`）。
- 断言：
  - `sessionReview(id)`：`status === 'CANCELLED'`、`fileReviews === null`、`cancelReason === 'session_closed'`、`resolvedAt` 非空。
  - 详情可读；提交返回 `Review not found or already resolved`（终态不可提交）。
- 意义：PRD「已取消且从未提交过的评审展示『无批注内容』与取消原因」；前端据此渲染空态。

**API-RVDP14 SSE 载荷字段驱动入口计数与终态切换**

- 准备：用户 A 打开 `openUserStream`；制造 1 条 PENDING；随后提交。
- 断言：
  - `session_review_requested` 事件 `data.review` 至少包含 `{ id, status:'PENDING', files, sessionId }`（入口计数与打开评审需要 `id`；`sessionId` 用于会话内归属判定）。
  - `session_review_updated` 事件 `data.review.id` 与提交的评审一致，`status` 为终态。
  - 用户 B 的流不收到该评审事件。
- 说明：`mapReview`（`session-review-service.ts:55-68`）固定输出 `id` / `sessionId` / `files` / `status` / `fileReviews` / `comment` / `cancelReason` / `createdAt` / `resolvedAt`，SSE 载荷即其原样投影，因此 `sessionId` 必须存在且与会话一致；本断言为确定性要求，不接受字段缺失。

**API-RVDP15 零契约变更回归**

- 准备：测试内用 `readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf8')` 读取并做**正则/轻量解析**（不引入 GraphQL parser 依赖）。
- 断言：
  - `type SessionReview { ... }` 的字段集合 = {`id`,`sessionId`,`files`,`sessionTitle`,`status`,`fileReviews`,`comment`,`cancelReason`,`createdAt`,`resolvedAt`,`summary`}：其中 `summary` 由并行需求 #759 在 main 增加，本需求（#757）**未新增字段**；按当前契约全集钉住集合以防后续误增/误删。
  - `type Query` 中 `sessionReviews(` 的参数集合 = {`status`,`statuses`,`sessionId`}，未新增参数。
  - `input SubmitSessionReviewInput` 字段集合 = {`fileReviews`,`comment`,`status`}。
- 说明：`graphql:check` 属 L1 门禁（`apps/agent-web` 构建期），**不在本 API 套件内 `exec` 前端 CLI**，避免运行期与前端工具链耦合。
- 意义：守住「零契约变更」结论，避免后续误加字段破坏兼容。

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

- 响应 `errors` 非空但用例期望成功；或期望报错但 `errors[0].message` 与逐字文案不一致。
- 字段缺失、`null`/非 `null` 与预期不符、枚举值不符。
- 数组顺序、长度、键集合与断言不一致（排序与上限用例必须逐条断言，不得只断言首尾）。
- 跨用户用例出现任何越权可见（列表非空、详情非 `null`、提交成功）。
- 归属性字段（`userId`/`tenantId`/`sessionId`）与夹具不一致导致列表命中他人数据。
- 时间预算内未达到期望状态（如 PENDING 未在 15s 内出现）——视为**失败**，不允许 `skip` 或 `soft` 通过。
- 文件读取用例出现 `Controller offline or file read timeout`——视为**失败**（说明 fake controller 未挂 `respondFileReads` 或路径键不匹配绝对路径），不接受「环境问题」解释。
- 出现 `5xx`、连接重置、SSE 连接未建立即超时。

### 5.2 套件级失败判定

- `beforeAll` 任一夹具构造失败（开户、控制器注册、建工作区、建会话、`acp:start` 回执）→ 整个文件失败并输出具体步骤与响应体，禁止降级为空跑。
- 必填 env 缺失（`INTERNAL_API_TOKEN` / `MONGODB_URI`）→ 启动即失败并提示变量名。
- 用例间出现数据串扰（前一用例残留导致后一用例断言失败）→ 视为套件设计缺陷，必须修夹具隔离，不得放宽断言。
- 总时长超过 10 分钟（不含服务启动）→ 视为异常，需定位慢用例（本 spec 目标 ≤ 6 分钟）。

### 5.3 执行纪律

- **串行**：`fileParallelism: false`；不与 `tests/e2e` 或其它 API 套件并行。
- **协议 mock 保真**：fake controller 必须真实回执 `acp:start:result`，否则会话不进入可评审态；MCP relay 的 `token` 必须用 `acp:start` 下发值（不能用用户 JWT）。
- **数据隔离**：造量/取消态 seed 使用本 spec 新建用户与会话；不 `deleteMany` 全局集合；如需清理仅清理本套件创建的 id 集合。
- **无真实 agent**：全部评审由 MCP relay 显式发起，不依赖 LLM 决策。
- **可重跑**：重复执行套件不得因残留数据改变断言（唯一用户名 + 独立会话 + 按 id 清理）。

## 6. 与实现计划的映射

| 本 spec 用例 | 实现计划章节 | 前端消费点 |
|---|---|---|
| API-RVDP1 | §3.3 FE-27 / FE-19 | 终态只读回看（服务端 `fileReviews` 投影 + 详情 operation） |
| API-RVDP2 | §3.3 FE-27 | 待审以草稿为准（服务端为空） |
| API-RVDP3~5 | §3.3 FE-27 / FE-05 | 提交编排、错误分流、保护态触发 |
| API-RVDP6~8 | §3.3 FE-12 / D7 | 弹层双分区与查询口径 |
| API-RVDP9 | §3.2 / 提案 §5.3 | 已知边界（无分页）与入口计数可靠性 |
| API-RVDP10~12 | §3.3 FE-27 / 提案 §3.6 | 归属校验、鉴权清理、错误文案 |
| API-RVDP13 | §3.3 FE-27 | 取消态空态与原因展示 |
| API-RVDP14 | §3.3 FE-29 / FE-30 | 入口计数、终态切换 |
| API-RVDP15 | §3.1 | 零契约变更结论 |

## 7. 相关文档

- 实现计划：[[20261214-feat-review-draft-persistence.md]]
- 技术方案：[[../proposals/20261214-feat-review-draft-persistence.md]]
- 产品方案：[[../../product/draft/20261214-review-draft-persistence.md]]
- 契约：[[../../../contracts/agent-session.graphql]]
- 既有 API 套件：`tests/api/src/agent-api/session-review.test.ts`（`T-API-SR1~16`）
- 测试规范：[[../frontend-testing-architecture.md]]、[[../../../tests/api/AGENTS.md]]
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
