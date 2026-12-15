---
description: 代码编辑器内联批注体验升级（#766）后端 API 集成测试 spec——在后端零改动前提下，验证内联批注消费面依赖的既有契约与约束：sessionFileContent 内容/截断/路径守卫、submitSessionReview 对单行/多行/同起点/重叠代码锚点的原样回读、删除后的快照替换、10,000 字符与 100/500/256KiB 上限、混合锚点语义、归属隔离与契约零漂移；含范围、环境、数据准备、API-MIA1~10 用例与逐字断言、失败判定
type: Permanent
---

# 代码编辑器内联批注体验升级 - API 集成测试 Spec（spec-monaco-inline-annotation-api）

**功能名称**：代码编辑器内联批注体验升级（Issue #766）
**关联 PRD**：[[../../product/draft/20261214-monaco-inline-annotation.md]]
**关联实现计划**：[[20261214-feat-monaco-inline-annotation.md]]
**关联技术提案**：[[../proposals/20261214-feat-monaco-inline-annotation.md]]
**关联契约**：[[../../../contracts/agent-session.graphql]]（**本 spec 不引入契约变更**）
**Spec 版本**：v1.1（返工修订：`sizeBytes` 夹具、`inputFields` introspection、DB `null/undefined` 口径、独立 PENDING 顺序）
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-monaco-inline-annotation`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`「评审状态机」与 `01-聚合与实体.md`「SessionReview（sessionreviews）」。

> 本 spec 是 [[20261214-feat-monaco-inline-annotation.md]] §3.2 / §3.5 / §5 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/monaco-inline-annotation.test.ts` 落地 `API-MIA1~10`，夹具与 helper 收敛在 `monaco-inline-annotation-support.ts`。
>
> **定位说明**：本需求**零后端改动**（零 schema、零模型、零迁移、零 resolver）。本 spec 不是「新功能测试」，而是**行内批注前端新消费面的回归契约**：锁定 `sessionFileContent` 的内容/截断/路径守卫、`submitSessionReview` 对代码锚点的原样回读与上限语义，保证后续重构不会在无感知中破坏内联批注的读写链路；同时以一条「契约零漂移」用例守住「不需要改后端」这一结论。
>
> **复用与交叉说明**：既有 `tests/api/src/agent-api/session-review.test.ts` 已覆盖 `T-API-SR*`（MCP 创建/提交/取消/过滤/上限/隔离/SSE），`session-content-preview.test.ts` 覆盖 `sessionFileContent` 的 `T-API-FC1~3`。本 spec **复用其 fake controller / MCP relay / `fs:read-file` 应答 / SSE helper 范式**，与既有用例存在有意交叉，但不删除、不改写既有断言；只补充本需求新依赖的语义（代码锚点多形态、删除后快照、内联长度边界、契约字段集合）。
>
> **实现期校准**：如发现某错误文案、上限口径或路径守卫与代码事实不符，以代码为准修订本文件，并在实现计划 §8.1 追加 F 条目。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖功能点 |
|---|---|---|
| 文件内容读取（行内面板上下文来源） | `sessionFileContent(sessionId, path)` | PRD 功能点 1/2；提案 §3.2 |
| 截断标记（只允许展示行内新增） | `SessionFileContent.truncated/sizeBytes` | PRD §3.5「文件被截断展示」 |
| 路径守卫（工作区边界） | `sessionFileContent` 的 `path` | PRD §4.2；提案 §3.5 |
| 代码锚点提交（单行/多行/同起点/重叠） | `submitSessionReview(id, input)` | PRD 功能点 3；提案 §3.4 |
| 删除后提交（快照替换） | `submitSessionReview` | PRD 功能点 3「删除后其余保持」 |
| 长度上限（客户端与服务端一致） | `submitSessionReview` 的 `fileReviews[*].body` | PRD §3.5；提案 §3.4 |
| 数量/总载荷上限 | `submitSessionReview` | 既有 `validateReviewSubmission`；提案 §4.1 |
| 混合锚点不受影响 | `submitSessionReview` 的 code/markdown/html | 既有 `ReviewAnchor` 语义 |
| 归属/鉴权隔离 | `sessionFileContent` / `submitSessionReview` | PRD §4.2；提案 §3.5 |
| 契约零漂移 | GraphQL introspection | 提案 §3.1；实现计划 §3.1 |

### 1.2 不在本 spec 范围

- 行内面板几何、Gutter 选择、装饰、快捷键、主题、草稿确认——由实现计划 §5 的 `T-MIA-WEB*` / `T-MIA-WEB-B*` 覆盖。
- Monaco model/viewState LRU、范围归一化/相交/并集、长度校验前端 UI——由 `T-MIA1~6` 与 `T-MIA-WEB*` 覆盖。
- MCP `review` 工具的创建/超时/取消细节——既有 `T-API-SR*` 覆盖；本 spec 仅借用其构造 PENDING。
- 评审生命周期加固（超时扫描、逐条 CAS、中断联动取消）——#764 既有测试覆盖，本 spec 不重复。
- 真实 LLM 决策与真实 agent 进程——用 fake controller + MCP relay 显式驱动。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web`——本期零改动，不在范围。

### 1.3 零变更声明

本 spec 预期**不产生任何后端源码改动**。若实现期发现必须修改 `servers/agent-api/**`、`servers/controller-api/**`、`servers/agent-controller/**` 才能让用例通过，视为**超出技术方案边界**：停止实现，回到技术方案评审（实现计划 §3.2 红线）。本 spec 的通过标准是「在未改后端的前提下全绿」。

## 2. 环境

### 2.1 编排与执行

> 仅允许使用 Aspire 编排（`tests/api/AGENTS.md` 口径），禁止直接使用 Docker 命令。

```bash
# 1) 启动并等待就绪（项目根目录）
aspire start
aspire wait agent-api controller-api
aspire describe agent-api
aspire describe controller-api

# 2) 执行本 spec（注意：过滤串不要带 `--`）
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<internal-api-token> \
MONGODB_URI=<aspire 连接串，需 tlsAllowInvalidCertificates=true> \
pnpm --dir tests/api test monaco-inline-annotation
```

- `tests/api` 已强制串行（`fileParallelism: false`）；**禁止**与 `tests/e2e` 并行跑在同一套服务上（common-rules Test Pitfalls）。
- 每个用例独立用户 + 独立 review；仅共享 fake controller/会话时，用**唯一文件名**隔离（`src/mia4.ts` 等），不依赖前序用例终态。
- 真实 agent 不参与：会话由 fake controller 的 `acp:start` 回执拉起；MCP `review` 经 `mcp:request` relay 调用，与线上同源。

### 2.2 环境变量

| 变量 | 必需性 | 说明 |
|---|---|---|
| `API_URL` | 必需 | agent-api GraphQL 地址 |
| `CONTROLLER_API_URL` | 必需 | controller-api 基础地址（不带 `/graphql`），fake controller 注册与 `fs:read-file` 应答 |
| `INTERNAL_API_TOKEN` | 必需 | `createFrontUser()` 开户；缺失整套显式失败，不静默 skip |
| `MONGODB_URI` | **DB 断言必需** | 直读 `sessionreviews`（锚点原样、终态、失败零写入）；缺省时相关断言显式 `skip` 并在标题标注「(需 MONGODB_URI)」 |
| `REDIS_URL` | 不需要 | 本 spec 不直接断言 Redis；`fs:read-file` 由 fake 回执驱动 |
| `MCP_REVIEW_TIMEOUT_MS` | 不需要 | 不等待 30 分钟 |
| `CREDENTIAL_ENCRYPTION_KEY` / `GITHUB_*` / `HARNESS_ENABLED` | 不需要 | 不涉及供应商凭据、Webhook 与云电脑 |

### 2.3 helpers（置于 `monaco-inline-annotation-support.ts`）

> 优先**直接 import** `tests/api/src/agent-api/review-draft-persistence-support.ts` 的既有 helper，避免第二套协议 mock；仅补充本 spec 专用的记录/查表函数。

| helper | 职责 | 用途 |
|---|---|---|
| `createFrontUser(prefix)` | 复用 `../support/front-users.js` | 用户 A/B |
| `openFakeController(rawKey)` / `startSessionWithRelay(socket, controllerId, workspaceId, token)` | 复用 `review-draft-persistence-support.js`；等待 `acp:start`、记录 MCP token、回执成功 | 全部 |
| `respondFileReadsWithSize(socket, files)` | 复用既有语义并扩展：`files` 值支持 `{content, truncated?, sizeBytes?}`，缺省 `sizeBytes = Buffer.byteLength(content,'utf8')`；底层协议与既有 `respondFileReads` 一致 | API-MIA1/2/4/8/9 |
| `recordFsReadRequests(socket)` | 新增：监听 `fs:read-file` 并记录 `{requestId,path}`，不解包内容 | API-MIA3 负向断言 |
| `triggerReview(socket, sessionId, token, files, summary?)` | 复用；fire-and-forget 创建 PENDING | 全部提交用例 |
| `waitForPendingReview(token, sessionId, file, timeoutMs=15000)` | 复用；按文件命中 PENDING | 全部提交用例 |
| `submitReview(token, id, input)` | 复用；返回 `{status, json}`，保留逐字错误 | API-MIA4~9 |
| `queryFileContent(token, sessionId, path)` | 新增：`sessionFileContent` 包装，返回 `{status, json}` | API-MIA1~3/9 |
| `gql(query, variables, token?)` | 复用 `review-draft-persistence-support.js` | API-MIA10 |
| `readReviewDoc(id)` | 复用 `withDb` 读取 `sessionreviews` | API-MIA4~9 |
| `introspectType(name)` | 新增：`__type(name){ kind fields { name type { kind name ofType { name } } } inputFields { name type { kind name ofType { name } } } }`；对象类型读 `fields`，输入类型读 `inputFields` | API-MIA10 |
| `sleep(ms)` | 仅用于「不应发布命令」的短等待（≤1s），不用固定 sleep 替代事件等待 | API-MIA3 |
| `openUserStream` | 可选复用；本 spec 不断言 SSE（SSE 载荷不变由既有 `T-API-SR*` 覆盖） | — |

## 3. 数据准备（fixtures）

| # | 夹具 | 构造方式 | 复用 |
|---|---|---|---|
| F1 | 用户 A / B | `createFrontUser('miau-<ts>')` / `createFrontUser('miao-<ts>')`，独立 token | 全部；API-MIA9 越权对照 |
| F2 | fake controller + 工作区 + 会话 | `createControllerKey(type:'local')` → `openFakeController` → `createWorkspace(path=/tmp/mia-ws-<ts>)` → `startSessionWithRelay` | 全部 |
| F3 | 文件内容矩阵（绝对路径键） | `respondFileReadsWithSize(socket, { '/tmp/mia-ws-<ts>/src/inline.ts': {content: 20 行代码}, '/tmp/mia-ws-<ts>/src/large.ts': {content:'x', truncated:true, sizeBytes:1024}, '/tmp/mia-ws-<ts>/notes.md': '# notes', '/tmp/mia-ws-<ts>/page.html': '<p>x</p>', '/tmp/mia-ws-<ts>/src/empty.ts': '' })` | API-MIA1/2/4/8 |
| F4 | PENDING Review（每条用例独立） | `triggerReview(socket, sessionId, token, ['src/mia4.ts'], 'inline')` → `waitForPendingReview(token, sessionId, 'src/mia4.ts')`；文件内容由 F3 同型按需补充 | API-MIA4~9 |
| F5 | DB 直读 | `readReviewDoc(id)`（复用 `withDb`）；仅在 `MONGODB_URI` 存在时断言 | API-MIA4~9 |

> 构造纪律：**写业务状态必须走真实入口**（MCP `review` / `submitSessionReview`），本 spec **不需要任何直写 DB 的夹具**。`MONGODB_URI` 仅用于读取事实源；若缺失，DB 断言 skip，GraphQL 断言仍必须执行。

## 4. 用例清单与断言

> 不变量（任一命中即失败）：**文件内容与截断标记不得被改写**、**工作区外路径必须拒绝且不发布 `fs:read-file`**、**代码锚点必须原样回读（不裁剪/不改名/不补默认值）**、**删除后提交只保留剩余批注**、**10,000 字符边界与错误文案逐字一致**、**100/500/256KiB 上限不因内联交互升级而变化**、**他人不可读取文件/不可提交**、**契约字段集合零漂移**。

### 4.1 文件内容读取（API-MIA1~3）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MIA1 | 多行代码内容与路径归一 | `queryFileContent(A, sessionId, 'src/inline.ts')` | `data.sessionFileContent.path === 'src/inline.ts'`（工作区相对、正斜杠）；`content` 与 F3 逐字一致（含换行与 Unicode）；`truncated === false`；`sizeBytes === Buffer.byteLength(content,'utf8')` |
| API-MIA2 | 截断标记与原始大小透传 | `queryFileContent(A, sessionId, 'src/large.ts')` | `truncated === true`；`content === 'x'`；`sizeBytes === 1024`（fake 下发的原始文件大小原样保留，且大于截断后 `content` 的 UTF-8 字节数 1）；无 `file too large` 错误 |
| API-MIA3 | 工作区路径守卫 | 依次查询 `'../outside.ts'`、`'/etc/passwd'`、`'src/../../outside.ts'`；同时挂 `recordFsReadRequests` | 三次均 `errors[0].message === 'path out of session workspace'`、`extensions.code === 'BAD_USER_INPUT'`；等待 1s 后记录的 `fs:read-file` 请求数为 **0**（未下发命令）；无 DB 写入 |

### 4.2 代码锚点提交（API-MIA4~5）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MIA4 | 单行/多行/同起点/重叠原样回读 | F4 创建 PENDING（`files:['src/mia4.ts']`）→ 提交 `approve`，`fileReviews['src/mia4.ts']` 含：①单行 `{startLine:3,endLine:3}`；②多行 `{startLine:5,endLine:7}`；③同起点 `{startLine:10,endLine:10}` 与 `{startLine:10,endLine:12}`；④重叠 `{startLine:14,endLine:16}` 与 `{startLine:15,endLine:15}`；每条 `body` 唯一 | `data.submitSessionReview.status === 'APPROVED'`、`resolvedAt` 非空；`fileReviews` 键集合与提交完全一致；每条 `anchor` **逐个 `toEqual`**（含 `kind:'code'`、`filePath`、起止行），顺序不变；`comment` 原样；DB `sessionreviews` 同值 |
| API-MIA5 | 删除后仅剩余批注提交 | F4 创建 PENDING（`files:['src/mia5.ts']`）→ 提交 `comment`，`fileReviews['src/mia5.ts']` 只含 1 条（模拟用户行内删除其余 2 条后提交） | 响应 `fileReviews` 恰好 1 条且为剩余那条；不出现墓碑/空占位；DB 同步为 1 条；`status === 'COMMENTED'` |

### 4.3 长度与上限（API-MIA6~7）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MIA6 | 10,000 字符边界 | 两轮**独立** PENDING：①`body='字'.repeat(10_000)`；②`body='字'.repeat(10_001)` | ①提交成功，响应/DB 的 `body` 长度（码点）为 10,000，内容未被截断/归一；②`errors[0].message === 'comment body too long (max 10000 characters)'`、`extensions.code === 'BAD_USER_INPUT'`；DB 仍 `PENDING`，且 `doc.fileReviews == null`（Mongoose 未写入时直读为 `undefined`，不能做严格 `=== null`），GraphQL `sessionReview(id).fileReviews === null` |
| API-MIA7 | 单文件 100 / 总计 500 / 总载荷 256 KiB | 四轮**独立** PENDING：①单文件 101 条失败；②单文件 100 条成功；③6 文件共 501 条（5×100 + 1）失败；④27 条 × 10,000 个单字节 ASCII（`'a'.repeat(10_000)`，≈270 KB）失败 | ①错误逐字 `too many comments for file: src/mia7a.ts (max 100)`，DB 保持 `PENDING`；②提交成功且 100 条完整回读；③错误逐字 `too many comments (max 500)`，DB 保持 `PENDING`；④错误逐字 `review payload too large (max 262144 bytes)`，DB 保持 `PENDING`；四个 PENDING 互不复用，避免 ② 终态后 ① 误报 `Review not found or already resolved` |

### 4.4 混合锚点与归属（API-MIA8~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MIA8 | code/markdown/html 混合锚点不受影响 | F4 创建 PENDING（`files:['src/mia8.ts','notes.md','page.html','src/empty.ts']`）→ 提交 `approve`：code 多行、markdown `{text,startOffset,endOffset}`、html `{selector,innerHtml}`、`src/empty.ts: []`；`comment='  保留前后空格  '` | 响应 `fileReviews` 三键锚点逐个 `toEqual`（不裁剪、不改名、不补默认值）；`src/empty.ts` 键存在且为 `[]`；`comment === '  保留前后空格  '`（服务端不 trim）；DB 同值 |
| API-MIA9 | 他人不可读取/提交 | A 创建 PENDING（`src/mia9.ts`）；B：①`queryFileContent(B, sessionIdA, 'src/mia9.ts')`；②`submitReview(B, reviewIdA, {fileReviews:{'src/mia9.ts':[...]}, status:'approve'})`；③A 再提交同 review | ①`errors[0].message === 'Session not found'`；②`errors[0].message === 'Review not found or already resolved'`；DB 仍 `PENDING`（B 零写入）；③ A 提交成功（正控制），证明失败仅因归属 |

### 4.5 契约零漂移（API-MIA10）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| API-MIA10 | 契约字段集合与未知字段 | `introspectType('SessionFileContent')`、`introspectType('SubmitSessionReviewInput')`、`introspectType('SessionReview')`；并查询 `sessionFileContent(...){ inlineAnnotations }` | `SessionFileContent.kind === 'OBJECT'` 且 `fields` 字段名集合恰为 `{path,content,truncated,sizeBytes}`；`SubmitSessionReviewInput.kind === 'INPUT_OBJECT'` 且 **`inputFields`** 字段名集合恰为 `{fileReviews,comment,status}`（`fields` 对输入类型为 `null`，不得据此断言）；`SessionReview.fields` 含 `files/fileReviews/status/comment/cancelReason/resolvedAt/summary` 且无行内批注字段；`inlineAnnotations` 查询返回 `Cannot query field "inlineAnnotations"`；证明契约无新增、无删除 |

## 5. 失败判定

任一条件成立即判失败：

1. GraphQL 返回非空 `errors`（错误用例除外），或 `data` 缺失/字段形状与契约不符。
2. 未截断文件的 `content` 与 fake controller 下发不一致、`truncated` 被改写，或未截断文件 `sizeBytes !== Buffer.byteLength(content,'utf8')`；截断文件未原样保留 fake 下发的 `sizeBytes`（允许大于截断后 `content` 字节数）。
3. 工作区外路径未被拒绝，或拒绝文案/错误码不是 `path out of session workspace` / `BAD_USER_INPUT`，或仍向控制器发布了 `fs:read-file`。
4. 代码锚点被裁剪、改名、补默认值、重排；多行/同起点/重叠用例任一锚点与提交不一致。
5. 删除后提交仍出现已删除批注（墓碑），或空数组文件键丢失。
6. 10,000 字符被拒绝、10,001 字符被接受，或超限错误文案不是 `comment body too long (max 10000 characters)`。
7. 100/500/256KiB 上限被放宽/收紧，或失败用例发生 DB 写入（应保持 `PENDING`）。
8. code/markdown/html 混合锚点任一被消费端改写；`comment` 被 trim。
9. 他人可读取文件内容或提交评审（越权），或正控制用户无法提交。
10. 契约字段集合出现任何漂移（新增/删除/改名），或 `inlineAnnotations` 可查询。
11. 直接写 DB 的夹具未标注原因，或用直写替代本可正常构造的业务状态（测试失真）。

## 6. 执行顺序与清理

1. `beforeAll`：创建用户 A/B；注册 fake controller；创建工作区与会话；挂载 F3 文件内容应答与 `recordFsReadRequests`；`MONGODB_URI` 存在时建立连接。
2. 按 §4 顺序执行：文件内容 → 代码锚点 → 长度/上限 → 混合/归属 → 契约；每条提交用例使用**唯一文件名**并独立创建 PENDING，禁止跨用例复用终态。
3. 每条用例结束：关闭本次未提交的 PENDING（`closeSession` 仅在套件结束时统一触发 `cancelBySession` 收敛）；`recordFsReadRequests` 仅清理本用例记录。
4. `afterAll`：关闭会话、`socket.disconnect()`、关闭 Mongo 连接；不删除用户/工作区（与其他 API 套件一致，依赖独立用户前缀隔离）。
5. 串行执行：`tests/api` 全量 `fileParallelism: false`；本 spec 单独运行时也应保持串行语义。

## 7. 相关文档

- 关联实现计划：[[20261214-feat-monaco-inline-annotation.md]]
- 关联技术提案：[[../proposals/20261214-feat-monaco-inline-annotation.md]]
- 关联 PRD：[[../../product/draft/20261214-monaco-inline-annotation.md]]
- 既有 API 套件：`tests/api/src/agent-api/session-review.test.ts`、`tests/api/src/agent-api/session-content-preview.test.ts`
- 复用 helper：`tests/api/src/agent-api/review-draft-persistence-support.ts`
- 测试底座：`tests/api/src/support/front-users.ts`、`tests/api/src/support/user-stream.ts`
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-testing-architecture.md]]
