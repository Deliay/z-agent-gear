---
description: Markdown / HTML 批注精度与通用批注体验优化（#767）后端 API 集成测试 spec——零后端变更下的消费面回归契约：范围、Aspire 环境、fake controller + MCP review 夹具与 fs:read-file 应答、精确 Markdown 锚点与特殊字符 HTML selector/innerHtml 原样回读、新旧锚点混排、详情/列表/SSE 一致（先建流后创建）、独立 PENDING 评审的归属与无 token 读写隔离、100/500 条与 256 KiB/10,000 字符边界、live introspection 零契约漂移、sessionFileContent 内容版本连续性、空载荷合法；含失败判定与执行纪律
type: Permanent
---

# Markdown / HTML 批注精度与通用批注体验优化 - API 集成测试 Spec（spec-markdown-html-annotation-precision-api）

**功能名称**：Markdown / HTML 批注组件精度、状态同步与通用批注列表体验优化（Issue #767）
**关联 PRD**：[[../../product/draft/20261214-markdown-html-annotation-precision.md]]
**关联实现计划**：[[20261214-feat-markdown-html-annotation-precision.md]]
**关联技术提案**：[[../proposals/20261214-feat-markdown-html-annotation-precision.md]]
**关联契约**：[[../../../contracts/agent-session.graphql]]（**本 spec 断言零契约变更**）
**Spec 版本**：v1.1（返工修订）
**创建日期**：2026-12-14
**作者**：ZeroAsh Agent
**feat-branch**：`feature/20261214-markdown-html-annotation-precision`
**领域模型影响**：无（测试规格）；被测口径见 `docs/knowledges/domain/50-会话与交互/00-上下文概览.md`「批注锚点口径」与 `01-聚合与实体.md` `SessionReview.fileReviews`。

> 本 spec 是 [[20261214-feat-markdown-html-annotation-precision.md]] §3.5 / §5.8 引用的**可独立执行交付物**：实现完成后在 `tests/api/src/agent-api/markdown-html-annotation-precision.test.ts` 落地 `API-MHA1~11`，夹具与 helper 收敛在 `markdown-html-annotation-precision-support.ts`。
>
> **定位说明**：本需求**零后端改动**（零 schema、零模型、零校验、零迁移）。本 spec 不是「新功能后端测试」，而是**前端新锚点语义的消费面回归契约**：锁定三件事——① 服务端把 `anchor` 当不透明 JSON 原样保存/回读，不因精确 offset、特殊字符 selector 或净化后的 innerHtml 做任何改写；② 既有提交校验、归属隔离、详情/列表/SSE 语义与上限不因本需求漂移；③ 前端「内容版本化」所依赖的文件读取链路稳定。
>
> **复用与交叉说明**：既有 `tests/api/src/agent-api/session-review.test.ts` 覆盖 `T-API-SR1~16`（MCP 创建、提交、取消、过滤、上限、隔离、SSE），`session-content-preview.test.ts` 覆盖 `sessionFileContent`。本 spec **复用其 fake controller + MCP token + `mcp:request` 范式**，不复制/不删除既有断言；交叉部分（如提交、隔离）以「本需求消费的载荷形态」为增量重新表述。
>
> **实现期偏差处理**：若发现代码事实与本 spec 不一致（错误文案、上限、字段形态），以代码为准修订本文件，并在实现计划 §8.1 追加 F 条目，不得为了「让 spec 变绿」修改服务端行为。
>
> **v1.1 返工修订**：`API-MHA8` 改为独立 PENDING 评审并补无 token 读/写隔离；`API-MHA10` 补齐 fake controller `fs:read-file` 应答夹具；`API-MHA6` 改为先建 SSE 流后创建并统一按 `data.review.id` 过滤；`API-MHA9` 改为 live introspection 与契约字段集合对比（CI 用 `origin/main...HEAD`）；`API-MHA2` 措辞改为「未改写 `anchor.kind`」。

## 1. 范围

### 1.1 被测面

| 被测面 | 入口 | 覆盖前端功能点 |
|---|---|---|
| 精确 Markdown 锚点提交与回读 | `submitSessionReview(id, input)` → `sessionReview(id)` | 功能点 1 / 3 |
| 特殊字符 HTML selector + 净化 innerHtml 原样透传 | 同上 | 功能点 4 / 5 |
| 新旧锚点混排与顺序 | 同上 | 功能点 1 / 7（旧草稿兼容） |
| 详情 / 会话列表 / SSE 三处数据一致 | `sessionReview(id)`、`sessionReviews(sessionId)`、SSE `session_review_updated` | 功能点 3 / 4 |
| 既有提交上限与字符上限 | `SubmitSessionReviewInput.fileReviews` | 非功能约束（不改变既有规则） |
| 归属与未认证隔离 | 他人 token / 无 token | 安全边界 |
| GraphQL 契约零漂移 | introspection + `graphql:check` | 提案 §3.1 |
| 文件读取稳定性（前端内容版本依据） | `sessionFileContent(sessionId, path)` | 功能点 4「内容更新」 |
| 空载荷合法（清空全部批注） | `submitSessionReview` | 功能点 3 / 4 |

### 1.2 不在本 spec 范围

- Markdown 选区映射、CSS Custom Highlight、iframe 消息协议、弹层与列表交互——由实现计划 `T-MAP* / T-HL* / T-PROTO* / T-INJ* / T-POP* / T-LST* / T-MDP* / T-HTP*` 的前端 L2 用例覆盖。
- MCP `review` 工具创建细节、超时/取消、会话关闭批量取消——既有 `T-API-SR*` 覆盖；本 spec 仅借用其构造 PENDING。
- `sessionFileContent` 的文件系统读取/截断实现细节——既有 `session-content-preview.test.ts` 覆盖；本 spec 只断言「同一路径连续读取稳定」。
- `admin-api` / `controller-api` / `cloud-controller` / `agent-controller` / `admin-web`——零改动，不在范围。
- 真实 LLM 决策与真实 agent 进程——用 fake controller + MCP relay 显式驱动。

## 2. 环境

### 2.1 编排与执行

```bash
# 项目根目录：仅允许 Aspire 编排，禁止裸 docker
aspire start
aspire wait admin-api agent-api
aspire wait controller-api
aspire describe agent-api      # 取实际 GraphQL 端口
aspire describe controller-api # 取 controller-api 基础地址（不带 /graphql）

cd tests/api
API_URL=http://localhost:10001/graphql \
CONTROLLER_API_URL=http://localhost:35273 \
INTERNAL_API_TOKEN=<aspire internal-api-token> \
pnpm test markdown-html-annotation-precision
```

- **过滤命令不要带 `--`**：`pnpm test markdown-html-annotation-precision` 直接跟过滤串；写成 `test -- markdown-html-annotation-precision` 时 pnpm 12 会把 `--` 透传给 vitest，导致按全量套件执行（实现期已踩坑并修正）。
- 与 `tests/api` 既有套件同进程**串行**（`vitest.config.ts` 已 `fileParallelism: false`），不与 `tests/e2e` 并行跑同一套服务。
- 用例间不共享评审文档：每个用例自建 review 或使用独立文件键，避免顺序耦合。

### 2.2 环境变量

| 变量 | 必填 | 用途 / 缺失行为 |
|---|---|---|
| `API_URL` | 是 | `agent-api` GraphQL；缺省回落 `http://localhost:10001/graphql`，不可达即套件失败 |
| `CONTROLLER_API_URL` | 是 | fake controller WebSocket；缺省 `http://localhost:35273` |
| `INTERNAL_API_TOKEN` | 是 | `createFrontUser` 开户；缺失时 `beforeAll` 显式失败（不得静默跳过） |
| `MONGODB_URI` | 否 | 仅在需要直连断言时使用；未配置则跳过 DB 直查，不作为失败 |
| `OTEL_*` | 否 | 不设 `OTEL_EXPORTER_OTLP_ENDPOINT` 时零外发，不影响本 spec |

### 2.3 helpers（置于 `markdown-html-annotation-precision-support.ts`）

| helper | 职责 |
|---|---|
| `newUserToken(prefix)` | `createFrontUser` 开户，返回 token |
| `registerFakeController(socket, rawKey)` | 复用既有 `register` 握手，返回 `controllerId` |
| `createWorkspaceAndSession(...)` | 建工作区 + 会话，等待 `acp:start` 并记录 MCP token、回执成功 |
| `createPendingReview(files, summary)` | `mcp:request` 调 `review` 工具创建 PENDING；用 `sessionReviews(status:PENDING, sessionId)` 轮询确认，不等待工具返回；长等待 promise 以 `.catch(() => null)` 吸收（同 `T-API-SR1`） |
| `submitReview(reviewId, input)` | `submitSessionReview` mutation，返回 `{ data, errors }` |
| `fetchReviewDetail(reviewId, token)` | `sessionReview(id)`（字段：`id/sessionId/files/status/fileReviews/comment/cancelReason/resolvedAt`） |
| `fetchSessionReviews(sessionId, statuses?)` | `sessionReviews(status/statuses, sessionId)` |
| `openReviewStream(token)` | 封装 `openUserStream(AGENT_API_BASE, token)`（`AGENT_API_BASE = API_URL.replace(/\/graphql\/?$/,'')`）；`waitForEvent(type, predicate, timeoutMs=8000)` 基于 `stream.next(predicate, timeoutMs)` 实现，谓词必须同时匹配 `type` 与 `data.review.id`（避免误收前序事件）；返回 `{ stream, waitForEvent, close }` |
| `respondFileReads(socket, files)` | **新增**（复用 `review-draft-persistence-support.ts:289-316` 范式）：监听 `fs:read-file`，按绝对路径回发 `fs:read-file:result{success:true,content,truncated,sizeBytes:Buffer.byteLength(content)}`；未命中回 `{success:false,error:'not found'}` |
| `expectBadUserInput(errors, pattern?)` | 断言 `extensions.code === 'BAD_USER_INPUT'` 且文案匹配 |

## 3. 数据准备（fixtures）

### 3.1 基础夹具

- 用户：`mha-<timestamp>`。
- Controller：`type: 'local'`，fake socket 注册 `version: '2.0.0'`。
- 工作区：`/tmp/mha-ws-<timestamp>`。
- 会话：`acpServerType: 'opencode'`，`mcpServerIds: []`；`acp:start` 后保存 `mcpEndpoint.token`。
- **文件读取应答（`API-MHA10` 前置夹具）**：fake controller 注册后立即调用 `respondFileReads(socket, { "<workspacePath>/README.md": MD_SOURCE, "<workspacePath>/index.html": HTML_SOURCE })`。`sessionFileContent` 下发的是 `path.resolve(worktreePath ?? cwd, rawPath)` 的**绝对路径**，键必须用绝对路径（若不等于 `workspacePath`，以 `createSession` 落库的 `worktreePath ?? cwd` 为准）；响应必须带 `content/truncated/sizeBytes`，否则 15s 后返回 `Controller offline or file read timeout`。
- 评审文件集合（每个用例各自 `createPendingReview(FILES)`；`FILES` 为候选集合，覆盖三种锚点与多文件，不复用其他用例的评审文档）：

```ts
const FILES = [
  'README.md',
  'docs/legacy.md',
  'index.html',
  'src/a.ts',
  'docs/extra.md',
  'docs/extra2.md',
];
```

### 3.2 内容与锚点样本

**Markdown 源文样本**（`README.md`，用于校验区间自洽；同时作为 `MD_SOURCE` 常量与 `respondFileReads` 的 content）：

```text
# Title

Hello **world**
```

**HTML 源文样本**（`index.html`，`HTML_SOURCE`）：见下方 HTML 代码块。

- `"world"` 的源文区间为 `[17, 22)`；`source.slice(17, 22) === 'world'`。
- 旧块级锚点样本：`{ text: 'Hello **world**', startOffset: 9, endOffset: 24 }`（同一文件，用于新旧混排）。

**HTML 样本**（`index.html`）：

```html
<html><body>
  <div id="123"><div>a</div><div><span data-testid='a "quote" b]'>价格 &amp; 库存</span></div></div>
  <script>window.__marker = 1;</script>
</body></html>
```

- 目标 selector 样本（`CSS.escape('123')` 的运行时形态为 `#\31 23`；下例为 TS 夹具写法，服务端只透传）：
  `'#\\31 23 > div:nth-of-type(2) > span[data-testid="a \\"quote\\" b\\]"]'`
- 净化后的 innerHtml 样本：`<span>价格 &amp; 库存</span>`（不含 `data-zag-*`、不含注入 script/style）。
- 边界样本：`innerHtml = 'a'.repeat(4000)` 与 `'a'.repeat(4001)`（4000 为前端存储上限，服务端不拦截）。
- 特殊 selector 长度样本：2 KB（前端上限；服务端不解析）。

### 3.3 载荷形态

```ts
const preciseMarkdown = {
  id: 'md-precise-1',
  anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
  body: '  请只改这一句（首尾空格必须保留）  ',
  createdAt: '2026-12-14T00:00:00.000Z',
};

const specialHtml = {
  id: 'html-special-1',
  anchor: {
    kind: 'html',
    selector: '#\\31 23 > div:nth-of-type(2) > span[data-testid="a \\"quote\\" b\\]"]',
    innerHtml: '<span>价格 &amp; 库存</span>',
  },
  body: '价格文案有误',
  createdAt: '2026-12-14T00:00:01.000Z',
};
```

**断言基线**：提交成功后，`sessionReview.fileReviews` 与提交载荷**深度相等**（服务端不 trim、不排序、不重写 offset、不转义 selector、不剥离 HTML 实体）。

## 4. 用例清单与断言

> **通用前置**：除特别说明外，每个用例独立执行「`createPendingReview(FILES)` → 提交 → 读取」，不共享其他用例的评审文档；`API-MHA6` 需先建 SSE 流，`API-MHA8` 必须新建独立 PENDING 评审，`API-MHA10` 依赖 §3.1 的 `respondFileReads` 夹具。

### 4.1 精确锚点透传（API-MHA1~4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA1** | Markdown 精确区间与正文原样回读 | 1) `createPendingReview(['README.md',...])`；2) 提交 `{ 'README.md': [preciseMarkdown] }`，`status:'comment'`；3) `sessionReview(id)` | ① `status='COMMENTED'`；② `fileReviews['README.md'][0]` 与 `preciseMarkdown` 深度相等（含 `text/startOffset/endOffset`、body 首尾空格）；③ 未出现「扩展为整段」的 `endOffset=24`；④ `resolvedAt` 非空 |
| **API-MHA2** | HTML 特殊字符 selector + 净化 innerHtml | 提交 `{ 'index.html': [specialHtml] }` | ① `anchor.selector` 逐字一致；② `innerHtml` 逐字一致且不含 `data-zag-`；③ 服务端未改写 `anchor.kind`、未添加额外字段；④ `body` 原样 |
| **API-MHA3** | 前端上限内外的 innerHtml 均不被服务端改写 | 同文件提交两条：`innerHtml='a'.repeat(4000)` 与 `'a'.repeat(4001)`，selector 2 KB | ① 两条均被接受且回读长度分别为 4000/4001；② selector 长度不变；③ 说明「4000 截断」是前端职责，服务端只做 256 KiB 总载荷与结构校验 |
| **API-MHA4** | 新旧 Markdown 锚点同文件混排 | 同文件提交 `[legacyBlock, preciseMarkdown]` | ① 顺序与提交一致；② 两个 `anchor` 各自原样；③ 旧锚点 `text='Hello **world**'`、`start=9/end=24` 未被改写；④ 详情与列表读取一致 |

### 4.2 详情 / 列表 / SSE 一致性（API-MHA5~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA5** | 提交后详情与列表同源 | 提交含 `preciseMarkdown + specialHtml`（跨两文件）→ 分别 `sessionReview(id)` 与 `sessionReviews(sessionId, ['COMMENTED'])` | ① 两处 `fileReviews` 深度相等；② `id/status/resolvedAt` 一致；③ 列表按既有排序返回且能命中本评审 |
| **API-MHA6** | SSE `session_review_requested` 与 `session_review_updated` 载荷 | 1) 先 `openReviewStream(token)`；2) `createPendingReview` 并等待匹配本评审 `data.review.id` 的 `session_review_requested`；3) `submitReview` 并等待匹配同 id 的 `session_review_updated` | ① 创建事件在流建立之后被捕获（不得先创建后开流）；② `session_review_requested.data.review.fileReviews === null`；③ 更新事件 `data.review.fileReviews` 与 `sessionReview(id)` 详情深度相等；④ `status='COMMENTED'`、`resolvedAt` 非空 |

### 4.3 既有规则不漂移（API-MHA7~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA7** | 条数与字符/字节上限不变 | ① 单文件 100 条精确锚点 → 成功；② 单文件 101 条 → 失败；③ 5 文件 ×100 条 = 500 → 成功；④ 6 文件合计 501 条 → 失败；⑤ 单条 body 10,000 字符 → 成功；⑥ 10,001 字符 → 失败；⑦ 构造 >262,144 字节（100 条 × 2,700 字符）→ 失败 | ②④⑥⑦ 均 `BAD_USER_INPUT`，文案分别匹配 `too many comments for file` / `too many comments` / `comment body too long` / `payload too large`；①③⑤ 成功；失败用例**不改变**评审状态（仍 PENDING，`resolvedAt=null`） |
| **API-MHA8** | 归属与未认证隔离（独立 PENDING 评审，不复用其他用例终态） | 1) 用户 A 新建**独立** `PENDING` 评审；2) 用户 B 读取并提交该评审；3) 无 token 读取与提交；4) 用户 A 提交成功后用户 B 再读取 | ① B 读取 `sessionReview(id)` 返回 `null`；② B 对 **PENDING** 评审提交抛 `Review not found or already resolved`（无 `BAD_USER_INPUT`），复查 A 的评审仍为 `PENDING`（`fileReviews=null`、`resolvedAt=null`）；③ 无 token 的 `sessionReview` 与 `submitSessionReview` 均返回 `Not authenticated`；④ A 提交成功后 `status='COMMENTED'`，B 再次读取仍为 `null`；⑤ 同租户跨用户隔离显式复用既有 `T-API-SR16` 基线（本用例覆盖跨用户/跨租户与无 token 边界，不重复其团队工作区夹具） |
| **API-MHA9** | GraphQL 零契约漂移 | 1) live introspection 查询 `SessionReview.fileReviews` 与 `SubmitSessionReviewInput.fileReviews`；2) 用 `graphql.parse` 解析 `contracts/agent-session.graphql` 的 `SessionReview` / `SubmitSessionReviewInput` 字段集合并与 introspection 对比 | ① 类型分别为 `JSON` 与 `JSON!`（`SCALAR` / `NON_NULL`）；② introspection 字段集合（名称/类型/可空性）与契约文件解析结果完全一致，无 `anchor` 相关新增字段/枚举；③ CI 静态检查为 `git diff --exit-code origin/main...HEAD -- contracts/`（不使用仅探测工作区的 `git diff -- contracts/`） |

### 4.4 文件读取与空载荷（API-MHA10~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA10** | 同一路径连续读取稳定（前端内容版本依据） | 前置：fake controller 已注册 `${workspacePath}/README.md` 的 `fs:read-file` 应答（§3.1）；对 `README.md` 连续调用 `sessionFileContent(sessionId, 'README.md')` 两次 | ① `content` 逐字相等且 `source.slice(17,22)==='world'`；② `truncated/sizeBytes` 两次一致（`sizeBytes=Buffer.byteLength(MD_SOURCE)`）；③ `path` 与请求一致（`README.md`）；④ 前端可据此判定「内容未变 → 不重建预览、不换 token」；⑤ 无 15s 超时 |
| **API-MHA11** | 空 `fileReviews` 合法（清空全部批注） | 提交 `{ fileReviews: {}, status: 'comment' }` | ① 提交成功、`status='COMMENTED'`；② `fileReviews` 回读为 `{}`（非 `null`，区别于 PENDING/CANCELLED 的 `null`）；③ `comment` 可为空；④ 不因空载荷触发 `BAD_USER_INPUT` |

### 4.5 覆盖矩阵映射

| PRD / 提案条目 | 覆盖用例 |
|---|---|
| 功能点 1 精确 Markdown 批注 | API-MHA1、API-MHA4 |
| 功能点 4 HTML 状态同步（服务端数据形态） | API-MHA2、API-MHA5、API-MHA6 |
| 功能点 5 回传净化与锚点可靠（服务端不透传约束） | API-MHA2、API-MHA3 |
| 功能点 7 内容更新与旧批注可读 | API-MHA4、API-MHA10 |
| 提案 §3.1 无对外契约变更 | API-MHA9 |
| 提案 §4.1 无数据库变更 | API-MHA1（回读不依赖新集合）、API-MHA9 |
| 既有校验与隔离不回归 | API-MHA7、API-MHA8、API-MHA11 |

## 5. 失败判定与执行纪律

### 5.1 单用例失败判定（任一命中即失败）

1. HTTP 非 2xx，或 GraphQL 返回非预期 `errors`（负向用例只允许指定 `BAD_USER_INPUT`）。
2. `fileReviews` 任一字段与提交载荷不深度相等：`anchor` 被改写/补字段/丢字段、`body` 被 trim、offset 被字符串化、selector 被转义或反转义、innerHtml 实体被转换。
3. 状态机不符合预期：成功提交后非 `COMMENTED`、`resolvedAt` 为空；负向用例改变了状态。
4. 详情、列表、SSE 三处任一数据不一致；未在流建立后捕获匹配 `data.review.id` 的 `session_review_requested` / `session_review_updated`（8s 超时）。
5. 上限用例的错误文案不匹配，或本该通过的边界被拒绝（100/10,000/256 KiB 口径与代码不一致）。
6. 隔离用例越权成功（能读到/改动他人评审），或未使用独立 PENDING 评审导致「终态拦截」冒充「归属隔离」。
7. live introspection 的字段集合与 `contracts/agent-session.graphql` 解析结果不一致，或出现 `anchor` 相关字段/枚举/标量变化。
8. 同一路径两次 `sessionFileContent` 的 `content/truncated/sizeBytes` 不一致，或出现 `Controller offline or file read timeout`（说明 `respondFileReads` 未注册/键不是绝对路径）。
9. 出现未捕获异常、socket/stream 泄漏导致后续用例超时。
10. `API-MHA8` 复用了其他用例的评审文档，或未覆盖无 token 写路径。
11. `API-MHA6` 在 `createPendingReview` 之后才建立 SSE 流（必然漏收创建事件）。

### 5.2 套件级失败判定

- `INTERNAL_API_TOKEN` 缺失、`agent-api` / `controller-api` 不可达：`beforeAll` 抛错，套件失败（**禁止 skip**）。
- 任一 `API-MHA*` 失败：套件失败；不做自动重试（重试会掩盖真实漂移）。
- 与 `tests/e2e` 并行导致端口/状态冲突时判为**环境失败**，需串行重跑；不得修改断言迁就环境。

### 5.3 执行纪律

- **串行**：`tests/api` 已强制 `fileParallelism: false`；本文件内用例顺序执行，不共享评审状态。
- **一个用例一个评审**（除明确的多文件/多状态用例外），避免 PENDING 文档互相干扰；**隔离用例必须新建独立 PENDING 评审**，不得复用已终态文档。
- **SSE 先建流后触发**：需要断言创建/更新事件的用例，必须先 `openReviewStream`，再 `createPendingReview` / `submitReview`，谓词同时匹配 `type` 与 `data.review.id`。
- **文件读取先注册应答**：涉及 `sessionFileContent` 的用例，fake controller 必须已 `respondFileReads` 注册绝对路径，否则按超时直接失败而非降级。
- **时间断言**只用「非空 / ISO 可解析」，不断言具体时间。
- **不清理他人数据**：只关闭本套件 socket / SSE stream；测试用户与评审按既有套件惯例保留。
- **不修改既有 `T-API-SR*`**：若交叉断言冲突，以既有用例为基线、本 spec 调整载荷，不改服务端。

## 6. 与实现计划的映射

| 实现计划条目 | 本 spec 用例 |
|---|---|
| §3.5 QA-1 / QA-2 | 本文件全部用例与 helper |
| §6.1「无数据库变更 / 校验顺序不变」 | API-MHA7、API-MHA9 |
| §7.2「旧草稿兼容」 | API-MHA4、API-MHA10 |
| §7.3「不新增后端监控」 | API-MHA6（仅验证既有 SSE 载荷，不新增事件） |
| §9 Phase 6「API-MHA1~11 全绿」 | 本文件验收出口 |

## 7. 相关文档

- 关联 PRD：[[../../product/draft/20261214-markdown-html-annotation-precision.md]]
- 关联技术提案：[[../proposals/20261214-feat-markdown-html-annotation-precision.md]]
- 关联实现计划：[[20261214-feat-markdown-html-annotation-precision.md]]
- 既有 API 套件：`tests/api/src/agent-api/session-review.test.ts`、`tests/api/src/agent-api/session-content-preview.test.ts`
- 领域模型：[[../../knowledges/domain/50-会话与交互/00-上下文概览.md]]、[[../../knowledges/domain/50-会话与交互/01-聚合与实体.md]]
- 工程规范：[[../common-rules.md]]、[[../backend-rules.md]]、[[../frontend-testing-architecture.md]]、`tests/api/AGENTS.md`
