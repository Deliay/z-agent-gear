---
description: Markdown / HTML 批注精度与通用批注体验优化（#767）后端 API 集成测试 spec——零后端变更下的消费面回归契约：范围、Aspire 环境、fake controller + MCP review 夹具、精确 Markdown 锚点与特殊字符 HTML selector/innerHtml 原样回读、新旧锚点混排、详情/列表/SSE 一致性、100/500 条与 256 KiB/10,000 字符边界、归属与未认证隔离、GraphQL 零契约漂移、sessionFileContent 内容版本连续性、空载荷合法；含失败判定与执行纪律
type: Permanent
---

# Markdown / HTML 批注精度与通用批注体验优化 - API 集成测试 Spec（spec-markdown-html-annotation-precision-api）

**功能名称**：Markdown / HTML 批注组件精度、状态同步与通用批注列表体验优化（Issue #767）
**关联 PRD**：[[../../product/draft/20261214-markdown-html-annotation-precision.md]]
**关联实现计划**：[[20261214-feat-markdown-html-annotation-precision.md]]
**关联技术提案**：[[../proposals/20261214-feat-markdown-html-annotation-precision.md]]
**关联契约**：[[../../../contracts/agent-session.graphql]]（**本 spec 断言零契约变更**）
**Spec 版本**：v1.0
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
pnpm test -- markdown-html-annotation-precision
```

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
| `createPendingReview(files, summary)` | `mcp:request` 调 `review` 工具创建 PENDING；用 `sessionReviews(status:PENDING, sessionId)` 轮询确认，不等待工具返回 |
| `submitReview(reviewId, input)` | `submitSessionReview` mutation，返回 `{ data, errors }` |
| `fetchReviewDetail(reviewId, token)` | `sessionReview(id)`（字段：`id/sessionId/files/status/fileReviews/comment/cancelReason/resolvedAt`） |
| `fetchSessionReviews(sessionId, statuses?)` | `sessionReviews(status/statuses, sessionId)` |
| `openReviewStream(token)` | 复用 `openUserStream`，收集 SSE 事件并支持 `waitFor(type, timeoutMs=8000)` |
| `expectBadUserInput(errors, pattern?)` | 断言 `extensions.code === 'BAD_USER_INPUT'` 且文案匹配 |

## 3. 数据准备（fixtures）

### 3.1 基础夹具

- 用户：`mha-<timestamp>`。
- Controller：`type: 'local'`，fake socket 注册 `version: '2.0.0'`。
- 工作区：`/tmp/mha-ws-<timestamp>`。
- 会话：`acpServerType: 'opencode'`，`mcpServerIds: []`；`acp:start` 后保存 `mcpEndpoint.token`。
- 评审文件集合（一次创建，覆盖三种锚点与多文件）：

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

**Markdown 源文样本**（`README.md`，用于校验区间自洽）：

```text
# Title

Hello **world**
```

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

### 4.1 精确锚点透传（API-MHA1~4）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA1** | Markdown 精确区间与正文原样回读 | 1) `createPendingReview(['README.md',...])`；2) 提交 `{ 'README.md': [preciseMarkdown] }`，`status:'comment'`；3) `sessionReview(id)` | ① `status='COMMENTED'`；② `fileReviews['README.md'][0]` 与 `preciseMarkdown` 深度相等（含 `text/startOffset/endOffset`、body 首尾空格）；③ 未出现「扩展为整段」的 `endOffset=24`；④ `resolvedAt` 非空 |
| **API-MHA2** | HTML 特殊字符 selector + 净化 innerHtml | 提交 `{ 'index.html': [specialHtml] }` | ① `anchor.selector` 逐字一致；② `innerHtml` 逐字一致且不含 `data-zag-`；③ 服务端未新增 `anchor.kind`、未添加额外字段；④ `body` 原样 |
| **API-MHA3** | 前端上限内外的 innerHtml 均不被服务端改写 | 同文件提交两条：`innerHtml='a'.repeat(4000)` 与 `'a'.repeat(4001)`，selector 2 KB | ① 两条均被接受且回读长度分别为 4000/4001；② selector 长度不变；③ 说明「4000 截断」是前端职责，服务端只做 256 KiB 总载荷与结构校验 |
| **API-MHA4** | 新旧 Markdown 锚点同文件混排 | 同文件提交 `[legacyBlock, preciseMarkdown]` | ① 顺序与提交一致；② 两个 `anchor` 各自原样；③ 旧锚点 `text='Hello **world**'`、`start=9/end=24` 未被改写；④ 详情与列表读取一致 |

### 4.2 详情 / 列表 / SSE 一致性（API-MHA5~6）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA5** | 提交后详情与列表同源 | 提交含 `preciseMarkdown + specialHtml`（跨两文件）→ 分别 `sessionReview(id)` 与 `sessionReviews(sessionId, ['COMMENTED'])` | ① 两处 `fileReviews` 深度相等；② `id/status/resolvedAt` 一致；③ 列表按既有排序返回且能命中本评审 |
| **API-MHA6** | SSE `session_review_updated` 载荷完整 | 先 `openReviewStream`，再提交 | ① 8s 内收到 `session_review_updated`；② `data.review.id` 匹配；③ `data.review.fileReviews` 与详情深度相等；④ `session_review_requested`（创建时）不携带已提交批注（`fileReviews` 为 null 或缺省） |

### 4.3 既有规则不漂移（API-MHA7~9）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA7** | 条数与字符/字节上限不变 | ① 单文件 100 条精确锚点 → 成功；② 单文件 101 条 → 失败；③ 5 文件 ×100 条 = 500 → 成功；④ 6 文件合计 501 条 → 失败；⑤ 单条 body 10,000 字符 → 成功；⑥ 10,001 字符 → 失败；⑦ 构造 >262,144 字节（100 条 × 2,700 字符）→ 失败 | ②④⑥⑦ 均 `BAD_USER_INPUT`，文案分别匹配 `too many comments for file` / `too many comments` / `comment body too long` / `payload too large`；①③⑤ 成功；失败用例**不改变**评审状态（仍 PENDING，`resolvedAt=null`） |
| **API-MHA8** | 归属与未认证隔离 | 用户 B 读取/提交用户 A 的 review；无 token 读取 | ① B 读取 `sessionReview(id)` 返回 `null`；② B 提交返回错误文案 `Review not found or already resolved`（无 `BAD_USER_INPUT` 扩展码），且不改变 A 的评审；③ 无 token 读取返回 `Not authenticated`；④ A 的 `fileReviews` 保持 API-MHA5 的结果 |
| **API-MHA9** | GraphQL 零契约漂移 | introspection 查询 `SessionReview.fileReviews` 与 `SubmitSessionReviewInput.fileReviews` | ① 类型分别为 `JSON` 与 `JSON!`（`SCALAR` / `NON_NULL`）；② `SessionReview` 字段集合与契约文件一致，无 `anchor` 相关新增字段/枚举；③ `git diff --exit-code contracts/` 为空（CI 静态断言） |

### 4.4 文件读取与空载荷（API-MHA10~11）

| ID | 场景 | 步骤 | 断言 |
|---|---|---|---|
| **API-MHA10** | 同一路径连续读取稳定（前端内容版本依据） | 对 `README.md` 连续调用 `sessionFileContent(sessionId, 'README.md')` 两次 | ① `content` 逐字相等且 `source.slice(17,22)==='world'`；② `truncated/sizeBytes` 两次一致；③ `path` 与请求一致；④ 前端可据此判定「内容未变 → 不重建预览、不换 token」 |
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
4. 详情、列表、SSE 三处任一数据不一致，或 8s 内未收到 `session_review_updated`。
5. 上限用例的错误文案不匹配，或本该通过的边界被拒绝（100/10,000/256 KiB 口径与代码不一致）。
6. 隔离用例越权成功（能读到/改动他人评审）。
7. introspection 出现 `anchor` 相关字段/枚举/标量变化，或 `contracts/` 出现非空 diff。
8. 同一路径两次 `sessionFileContent` 的 `content/truncated/sizeBytes` 不一致（无并发写入前提下）。
9. 出现未捕获异常、socket/stream 泄漏导致后续用例超时。

### 5.2 套件级失败判定

- `INTERNAL_API_TOKEN` 缺失、`agent-api` / `controller-api` 不可达：`beforeAll` 抛错，套件失败（**禁止 skip**）。
- 任一 `API-MHA*` 失败：套件失败；不做自动重试（重试会掩盖真实漂移）。
- 与 `tests/e2e` 并行导致端口/状态冲突时判为**环境失败**，需串行重跑；不得修改断言迁就环境。

### 5.3 执行纪律

- **串行**：`tests/api` 已强制 `fileParallelism: false`；本文件内用例顺序执行，不共享评审状态。
- **一个用例一个评审**（除明确的多文件/多状态用例外），避免 PENDING 文档互相干扰。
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
