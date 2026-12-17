import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
  Kind,
  parse,
  print,
  type InputObjectTypeDefinitionNode,
  type ObjectTypeDefinitionNode,
} from 'graphql';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  CREATE_KEY,
  SESSION_FILE_CONTENT,
  connectFakeControllerSocket,
  createPendingReview,
  createWorkspaceAndSession,
  expectBadUserInput,
  fetchReviewDetail,
  fetchSessionReviews,
  gql,
  newUserToken,
  openReviewStream,
  registerFakeController,
  respondFileReads,
  submitReview,
  type ReviewTestContext,
} from './markdown-html-annotation-precision-support.js';

/**
 * API-MHA1~11：Markdown / HTML 批注精度与通用批注体验优化（#767）消费面回归契约。
 *
 * 本需求零后端改动（零 schema、零模型、零校验、零迁移）；本套件锁定：
 * ① 服务端把 `anchor` 当不透明 JSON 原样保存/回读；
 * ② 既有提交校验、归属隔离、详情/列表/SSE 语义与上限不漂移；
 * ③ 前端内容版本化依赖的 `sessionFileContent` 连续读取稳定。
 * 完整口径见 `docs/engineering/plan/20261214-feat-markdown-html-annotation-precision-api-spec.md`。
 *
 * 执行纪律：串行（vitest `fileParallelism: false`）、不 skip、错误文案逐字/模式断言；
 * `INTERNAL_API_TOKEN` 缺失时 beforeAll 显式失败；每个用例独立创建 PENDING 评审。
 */

const FILES = [
  'README.md',
  'docs/legacy.md',
  'index.html',
  'src/a.ts',
  'docs/extra.md',
  'docs/extra2.md',
];

const MD_SOURCE = '# Title\n\nHello **world**';

const HTML_SOURCE = `<html><body>
  <div id="123"><div>a</div><div><span data-testid='a "quote" b]'>价格 &amp; 库存</span></div></div>
  <script>window.__marker = 1;</script>
</body></html>`;

const PRECISE_MARKDOWN = {
  id: 'md-precise-1',
  anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
  body: '  请只改这一句（首尾空格必须保留）  ',
  createdAt: '2026-12-14T00:00:00.000Z',
};

const LEGACY_BLOCK = {
  id: 'md-legacy-1',
  anchor: { kind: 'markdown', text: 'Hello **world**', startOffset: 9, endOffset: 24 },
  body: '旧块级批注',
  createdAt: '2026-12-14T00:00:00.000Z',
};

const SPECIAL_HTML = {
  id: 'html-special-1',
  anchor: {
    kind: 'html',
    selector: '#\\31 23 > div:nth-of-type(2) > span[data-testid="a \\"quote\\" b\\]"]',
    innerHtml: '<span>价格 &amp; 库存</span>',
  },
  body: '价格文案有误',
  createdAt: '2026-12-14T00:00:01.000Z',
};

function makePreciseComments(count: number, prefix: string) {
  return Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
    body: `note ${index}`,
    createdAt: '2026-12-14T00:00:00.000Z',
  }));
}

function assertNoErrors(response: { json: { errors?: Array<{ message: string }> } }, label = 'GraphQL'): void {
  expect(response.json.errors, `${label}: ${JSON.stringify(response.json.errors)}`).toBeUndefined();
}

describe('Markdown / HTML 批注精度消费面 API 回归 (API-MHA1~11)', () => {
  let userA: FrontUser;
  let sessionId = '';
  let socket: ReturnType<typeof connectFakeControllerSocket> | undefined;

  beforeAll(async () => {
    if (!process.env.INTERNAL_API_TOKEN) {
      throw new Error('INTERNAL_API_TOKEN is required for API-MHA（createFrontUser 开户）');
    }

    userA = await createFrontUser(`mha-${Date.now()}`);

    const keyRes = await gql(
      CREATE_KEY,
      { input: { name: `mha-key-${Date.now()}`, type: 'local' } },
      userA.token,
    );
    const rawKey = keyRes.json.data?.createControllerKey?.rawKey as string | undefined;
    if (!rawKey) {
      throw new Error(`createControllerKey failed: ${JSON.stringify(keyRes.json.errors ?? keyRes.json)}`);
    }

    socket = connectFakeControllerSocket('mha');
    const controllerId = await registerFakeController(socket, rawKey);

    const workspacePath = `/tmp/mha-ws-${Date.now()}`;
    respondFileReads(socket, {
      [`${workspacePath}/README.md`]: MD_SOURCE,
      [`${workspacePath}/index.html`]: HTML_SOURCE,
    });

    const created = await createWorkspaceAndSession(socket, {
      token: userA.token,
      controllerId,
      workspacePath,
    });
    sessionId = created.sessionId;
  }, 120_000);

  afterAll(async () => {
    socket?.close();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  function ctx(): ReviewTestContext {
    return { socket: socket!, sessionId, token: userA.token };
  }

  it('API-MHA1 Markdown 精确区间与正文原样回读', async () => {
    expect(MD_SOURCE.slice(17, 22)).toBe('world');

    const pending = await createPendingReview(ctx(), FILES, 'mha1-precise-markdown');
    expect(pending.status).toBe('PENDING');

    const submitted = await submitReview(
      pending.id,
      { fileReviews: { 'README.md': [PRECISE_MARKDOWN] }, status: 'comment' },
      userA.token,
    );
    assertNoErrors(submitted, 'submitSessionReview');
    expect(submitted.json.data!.submitSessionReview.status).toBe('COMMENTED');

    const detail = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(detail, 'sessionReview');
    const review = detail.json.data!.sessionReview as Record<string, any>;

    expect(review.status).toBe('COMMENTED');
    expect(review.resolvedAt).toBeTruthy();
    expect(Number.isNaN(Date.parse(String(review.resolvedAt)))).toBe(false);
    expect(review.fileReviews['README.md'][0]).toEqual(PRECISE_MARKDOWN);

    const saved = review.fileReviews['README.md'][0] as Record<string, any>;
    expect(saved.anchor.text).toBe('world');
    expect(saved.anchor.startOffset).toBe(17);
    expect(saved.anchor.endOffset).toBe(22);
    // 服务端不得把精确局部选区改写/扩展为整段（legacy 块级 endOffset=24）。
    expect(saved.anchor.endOffset).not.toBe(24);
    expect(saved.body).toBe('  请只改这一句（首尾空格必须保留）  ');
  }, 60_000);

  it('API-MHA2 HTML 特殊字符 selector + 净化 innerHtml 原样透传', async () => {
    const pending = await createPendingReview(ctx(), FILES, 'mha2-special-html');
    const submitted = await submitReview(
      pending.id,
      { fileReviews: { 'index.html': [SPECIAL_HTML] }, status: 'comment' },
      userA.token,
    );
    assertNoErrors(submitted, 'submitSessionReview');

    const detail = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(detail, 'sessionReview');
    const saved = detail.json.data!.sessionReview.fileReviews['index.html'][0] as Record<string, any>;

    expect(saved.anchor.selector).toBe(SPECIAL_HTML.anchor.selector);
    expect(saved.anchor.innerHtml).toBe(SPECIAL_HTML.anchor.innerHtml);
    expect(saved.anchor.innerHtml).not.toContain('data-zag-');
    expect(saved.anchor.kind).toBe('html');
    expect(Object.keys(saved.anchor).sort()).toEqual(['innerHtml', 'kind', 'selector']);
    expect(saved.body).toBe(SPECIAL_HTML.body);
    expect(saved).toEqual(SPECIAL_HTML);
  }, 60_000);

  it('API-MHA3 前端上限内外的 innerHtml 均不被服务端改写', async () => {
    const selector = `#${'s'.repeat(2047)}`;
    expect(selector.length).toBe(2048);

    const html4000 = {
      id: 'html-len-4000',
      anchor: { kind: 'html', selector, innerHtml: 'a'.repeat(4000) },
      body: '4000',
      createdAt: '2026-12-14T00:00:00.000Z',
    };
    const html4001 = {
      id: 'html-len-4001',
      anchor: { kind: 'html', selector, innerHtml: 'a'.repeat(4001) },
      body: '4001',
      createdAt: '2026-12-14T00:00:01.000Z',
    };

    const pending = await createPendingReview(ctx(), FILES, 'mha3-inner-html-limits');
    const submitted = await submitReview(
      pending.id,
      { fileReviews: { 'index.html': [html4000, html4001] }, status: 'comment' },
      userA.token,
    );
    assertNoErrors(submitted, 'submitSessionReview');

    const detail = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(detail, 'sessionReview');
    const comments = detail.json.data!.sessionReview.fileReviews['index.html'] as Array<Record<string, any>>;

    expect(comments).toHaveLength(2);
    expect(comments[0]!.anchor.innerHtml).toHaveLength(4000);
    expect(comments[1]!.anchor.innerHtml).toHaveLength(4001);
    expect(comments[0]!.anchor.selector).toBe(selector);
    expect(comments[1]!.anchor.selector).toBe(selector);
    expect(comments.map((comment) => comment.id)).toEqual(['html-len-4000', 'html-len-4001']);
  }, 60_000);

  it('API-MHA4 新旧 Markdown 锚点同文件混排', async () => {
    const pending = await createPendingReview(ctx(), FILES, 'mha4-mixed-anchors');
    const submitted = await submitReview(
      pending.id,
      { fileReviews: { 'README.md': [LEGACY_BLOCK, PRECISE_MARKDOWN] }, status: 'comment' },
      userA.token,
    );
    assertNoErrors(submitted, 'submitSessionReview');

    const detail = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(detail, 'sessionReview');
    const review = detail.json.data!.sessionReview as Record<string, any>;
    const comments = review.fileReviews['README.md'] as Array<Record<string, any>>;

    expect(comments.map((comment) => comment.id)).toEqual(['md-legacy-1', 'md-precise-1']);
    expect(comments[0]!.anchor).toEqual(LEGACY_BLOCK.anchor);
    expect(comments[1]!.anchor).toEqual(PRECISE_MARKDOWN.anchor);
    expect(comments[0]!.anchor).toMatchObject({
      text: 'Hello **world**',
      startOffset: 9,
      endOffset: 24,
    });
    expect(comments[0]!.anchor).toEqual({ kind: 'markdown', text: 'Hello **world**', startOffset: 9, endOffset: 24 });

    const list = await fetchSessionReviews(sessionId, ['COMMENTED'], userA.token);
    assertNoErrors(list, 'sessionReviews');
    const rows = list.json.data!.sessionReviews as Array<Record<string, any>>;
    const hit = rows.find((row) => row.id === pending.id);
    expect(hit).toBeTruthy();
    expect(hit!.fileReviews).toEqual(review.fileReviews);
    expect(hit!.status).toBe(review.status);
    expect(hit!.resolvedAt).toBe(review.resolvedAt);
  }, 60_000);

  it('API-MHA5 提交后详情与列表同源', async () => {
    const pending = await createPendingReview(ctx(), FILES, 'mha5-detail-list-consistency');
    const fileReviews = {
      'README.md': [PRECISE_MARKDOWN],
      'index.html': [SPECIAL_HTML],
    };
    const submitted = await submitReview(
      pending.id,
      { fileReviews, comment: '跨文件批注', status: 'comment' },
      userA.token,
    );
    assertNoErrors(submitted, 'submitSessionReview');

    const detail = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(detail, 'sessionReview');
    const review = detail.json.data!.sessionReview as Record<string, any>;
    expect(review.fileReviews).toEqual(fileReviews);

    const list = await fetchSessionReviews(sessionId, ['COMMENTED'], userA.token);
    assertNoErrors(list, 'sessionReviews');
    const rows = list.json.data!.sessionReviews as Array<Record<string, any>>;
    const hit = rows.find((row) => row.id === pending.id);
    expect(hit).toBeTruthy();
    expect(hit!.fileReviews).toEqual(review.fileReviews);
    expect(hit!.id).toBe(review.id);
    expect(hit!.status).toBe(review.status);
    expect(hit!.resolvedAt).toBe(review.resolvedAt);

    for (let index = 0; index + 1 < rows.length; index += 1) {
      const current = String(rows[index]!.resolvedAt ?? '');
      const next = String(rows[index + 1]!.resolvedAt ?? '');
      expect(current.localeCompare(next)).toBeGreaterThanOrEqual(0);
    }
  }, 60_000);

  it('API-MHA6 SSE session_review_requested 与 session_review_updated 载荷', async () => {
    const stream = await openReviewStream(userA.token);
    try {
      // 先建流再触发创建，确保捕获 requested 事件。
      const pending = await createPendingReview(ctx(), FILES, 'mha6-sse');
      const requested = await stream.waitForEvent(
        'session_review_requested',
        (review) => review.id === pending.id,
        8000,
      );
      expect(requested.data?.review).toMatchObject({
        id: pending.id,
        status: 'PENDING',
        fileReviews: null,
      });

      const submitted = await submitReview(
        pending.id,
        { fileReviews: { 'README.md': [PRECISE_MARKDOWN] }, status: 'comment' },
        userA.token,
      );
      assertNoErrors(submitted, 'submitSessionReview');

      const updated = await stream.waitForEvent(
        'session_review_updated',
        (review) => review.id === pending.id,
        8000,
      );
      const detail = await fetchReviewDetail(pending.id, userA.token);
      assertNoErrors(detail, 'sessionReview');
      const review = detail.json.data!.sessionReview as Record<string, any>;

      const updatedReview = updated.data?.review as Record<string, any>;
      expect(updatedReview.status).toBe('COMMENTED');
      expect(updatedReview.resolvedAt).toBeTruthy();
      expect(updatedReview.fileReviews).toEqual(review.fileReviews);
    } finally {
      stream.close();
    }
  }, 90_000);

  it('API-MHA7 条数与字符/字节上限不变', async () => {
    const fixedFiles = FILES;

    // ① 单文件 100 条精确锚点 → 成功
    const pending100 = await createPendingReview(ctx(), fixedFiles, 'mha7-100');
    const res100 = await submitReview(
      pending100.id,
      { fileReviews: { 'README.md': makePreciseComments(100, 'mha7-100') }, status: 'comment' },
      userA.token,
    );
    assertNoErrors(res100, '100 comments per file');
    const detail100 = await fetchReviewDetail(pending100.id, userA.token);
    assertNoErrors(detail100, 'sessionReview 100');
    expect(detail100.json.data!.sessionReview.status).toBe('COMMENTED');
    expect(detail100.json.data!.sessionReview.fileReviews['README.md']).toHaveLength(100);

    // ② 单文件 101 条 → BAD_USER_INPUT，评审保持 PENDING
    const pending101 = await createPendingReview(ctx(), fixedFiles, 'mha7-101');
    const res101 = await submitReview(
      pending101.id,
      { fileReviews: { 'README.md': makePreciseComments(101, 'mha7-101') }, status: 'comment' },
      userA.token,
    );
    expectBadUserInput(res101.json.errors, /too many comments for file/);
    const detail101 = await fetchReviewDetail(pending101.id, userA.token);
    assertNoErrors(detail101, 'sessionReview 101');
    expect(detail101.json.data!.sessionReview).toMatchObject({
      status: 'PENDING',
      fileReviews: null,
      resolvedAt: null,
    });

    // ③ 5 文件 ×100 条 = 500 → 成功
    const fiveFiles = fixedFiles.slice(0, 5);
    const fileReviews500 = Object.fromEntries(
      fiveFiles.map((file, index) => [file, makePreciseComments(100, `mha7-500-${index}`)]),
    );
    const pending500 = await createPendingReview(ctx(), fixedFiles, 'mha7-500');
    const res500 = await submitReview(
      pending500.id,
      { fileReviews: fileReviews500, status: 'comment' },
      userA.token,
    );
    assertNoErrors(res500, '500 comments total');
    const detail500 = await fetchReviewDetail(pending500.id, userA.token);
    assertNoErrors(detail500, 'sessionReview 500');
    const saved500 = detail500.json.data!.sessionReview.fileReviews as Record<string, unknown[]>;
    expect(Object.values(saved500)).toHaveLength(5);
    expect(Object.values(saved500).every((items) => items.length === 100)).toBe(true);

    // ④ 6 文件合计 501 条 → BAD_USER_INPUT，评审保持 PENDING
    const fileReviews501 = Object.fromEntries(
      fixedFiles.map((file, index) => [
        file,
        makePreciseComments(index === 5 ? 1 : 100, `mha7-501-${index}`),
      ]),
    );
    const pending501 = await createPendingReview(ctx(), fixedFiles, 'mha7-501');
    const res501 = await submitReview(
      pending501.id,
      { fileReviews: fileReviews501, status: 'comment' },
      userA.token,
    );
    expectBadUserInput(res501.json.errors, /too many comments/);
    const detail501 = await fetchReviewDetail(pending501.id, userA.token);
    assertNoErrors(detail501, 'sessionReview 501');
    expect(detail501.json.data!.sessionReview).toMatchObject({
      status: 'PENDING',
      fileReviews: null,
      resolvedAt: null,
    });

    // ⑤ 单条 body 10,000 字符 → 成功
    const body10000 = 'b'.repeat(10_000);
    const pending10000 = await createPendingReview(ctx(), fixedFiles, 'mha7-body-10000');
    const res10000 = await submitReview(
      pending10000.id,
      {
        fileReviews: {
          'README.md': [
            {
              id: 'body-10000',
              anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
              body: body10000,
              createdAt: '2026-12-14T00:00:00.000Z',
            },
          ],
        },
        status: 'comment',
      },
      userA.token,
    );
    assertNoErrors(res10000, '10000 chars body');
    const detail10000 = await fetchReviewDetail(pending10000.id, userA.token);
    assertNoErrors(detail10000, 'sessionReview 10000');
    expect(detail10000.json.data!.sessionReview.fileReviews['README.md'][0].body).toHaveLength(10_000);
    expect(detail10000.json.data!.sessionReview.fileReviews['README.md'][0].body).toBe(body10000);

    // ⑥ 单条 body 10,001 字符 → BAD_USER_INPUT，评审保持 PENDING
    const pending10001 = await createPendingReview(ctx(), fixedFiles, 'mha7-body-10001');
    const res10001 = await submitReview(
      pending10001.id,
      {
        fileReviews: {
          'README.md': [
            {
              id: 'body-10001',
              anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
              body: 'b'.repeat(10_001),
              createdAt: '2026-12-14T00:00:00.000Z',
            },
          ],
        },
        status: 'comment',
      },
      userA.token,
    );
    expectBadUserInput(res10001.json.errors, /comment body too long/);
    const detail10001 = await fetchReviewDetail(pending10001.id, userA.token);
    assertNoErrors(detail10001, 'sessionReview 10001');
    expect(detail10001.json.data!.sessionReview).toMatchObject({
      status: 'PENDING',
      fileReviews: null,
      resolvedAt: null,
    });

    // ⑦ 100 条 ×2,700 字符 → 总载荷 >262,144 字节 → BAD_USER_INPUT，评审保持 PENDING
    const oversizeComments = Array.from({ length: 100 }, (_, index) => ({
      id: `oversize-${index}`,
      anchor: { kind: 'markdown', text: 'world', startOffset: 17, endOffset: 22 },
      body: 'x'.repeat(2_700),
      createdAt: '2026-12-14T00:00:00.000Z',
    }));
    expect(
      Buffer.byteLength(JSON.stringify({ 'README.md': oversizeComments }), 'utf8'),
    ).toBeGreaterThan(262_144);

    const pendingOversize = await createPendingReview(ctx(), fixedFiles, 'mha7-oversize');
    const resOversize = await submitReview(
      pendingOversize.id,
      { fileReviews: { 'README.md': oversizeComments }, status: 'comment' },
      userA.token,
    );
    expectBadUserInput(resOversize.json.errors, /payload too large/);
    const detailOversize = await fetchReviewDetail(pendingOversize.id, userA.token);
    assertNoErrors(detailOversize, 'sessionReview oversize');
    expect(detailOversize.json.data!.sessionReview).toMatchObject({
      status: 'PENDING',
      fileReviews: null,
      resolvedAt: null,
    });
  }, 180_000);

  it('API-MHA8 归属与未认证隔离（独立 PENDING 评审）', async () => {
    // 同租户跨用户隔离显式复用既有 `tests/api/src/agent-api/session-review.test.ts`
    // 的 T-API-SR16 团队工作区基线；本用例覆盖跨用户独立个人租户与无 token 读写边界。
    const pending = await createPendingReview(ctx(), FILES, 'mha8-isolation');
    const userBToken = await newUserToken('mha-b');

    // ② 用户 B 读为 null，对独立 PENDING 评审提交被拒且 A 仍为 PENDING
    const bDetail = await fetchReviewDetail(pending.id, userBToken);
    assertNoErrors(bDetail, 'sessionReview by B');
    expect(bDetail.json.data?.sessionReview).toBeNull();

    const bSubmit = await submitReview(
      pending.id,
      { fileReviews: {}, comment: 'hijack', status: 'comment' },
      userBToken,
    );
    expect(bSubmit.json.errors?.[0]?.message).toBe('Review not found or already resolved');
    expect(bSubmit.json.errors?.[0]?.extensions?.code).not.toBe('BAD_USER_INPUT');

    const afterBCheck = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(afterBCheck, 'sessionReview by A after B');
    expect(afterBCheck.json.data!.sessionReview).toMatchObject({
      id: pending.id,
      status: 'PENDING',
      fileReviews: null,
      resolvedAt: null,
    });

    // ③ 无 token 读取与提交均返回 Not authenticated
    const noTokenDetail = await fetchReviewDetail(pending.id);
    expect(noTokenDetail.json.errors?.[0]?.message).toBe('Not authenticated');
    const noTokenSubmit = await submitReview(pending.id, { fileReviews: {}, status: 'comment' });
    expect(noTokenSubmit.json.errors?.[0]?.message).toBe('Not authenticated');

    // ④ A 提交成功后 B 仍不可读
    const aSubmit = await submitReview(
      pending.id,
      { fileReviews: { 'README.md': [PRECISE_MARKDOWN] }, status: 'comment' },
      userA.token,
    );
    assertNoErrors(aSubmit, 'submit by A');
    expect(aSubmit.json.data!.submitSessionReview.status).toBe('COMMENTED');

    const bDetailAfter = await fetchReviewDetail(pending.id, userBToken);
    assertNoErrors(bDetailAfter, 'sessionReview by B after A submit');
    expect(bDetailAfter.json.data?.sessionReview).toBeNull();

    const bList = await fetchSessionReviews(sessionId, undefined, userBToken);
    assertNoErrors(bList, 'sessionReviews by B');
    const bRows = bList.json.data!.sessionReviews as Array<Record<string, any>>;
    expect(bRows.some((row) => row.id === pending.id)).toBe(false);
  }, 90_000);

  it('API-MHA9 GraphQL 零契约漂移', async () => {
    const candidates = [
      resolve(process.cwd(), '../../contracts/agent-session.graphql'),
      resolve(process.cwd(), 'contracts/agent-session.graphql'),
    ];
    const contractPath = candidates.find((candidate) => existsSync(candidate));
    if (!contractPath) {
      throw new Error(`contracts/agent-session.graphql not found: ${candidates.join(', ')}`);
    }

    const contractDoc = parse(readFileSync(contractPath, 'utf8'));
    const reviewDef = contractDoc.definitions.find(
      (definition): definition is ObjectTypeDefinitionNode =>
        definition.kind === Kind.OBJECT_TYPE_DEFINITION && definition.name.value === 'SessionReview',
    );
    const inputDef = contractDoc.definitions.find(
      (definition): definition is InputObjectTypeDefinitionNode =>
        definition.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION &&
        definition.name.value === 'SubmitSessionReviewInput',
    );
    expect(reviewDef, 'type SessionReview 必须存在').toBeTruthy();
    expect(inputDef, 'input SubmitSessionReviewInput 必须存在').toBeTruthy();

    const contractReviewFields = Object.fromEntries(
      reviewDef!.fields!.map((field) => [field.name.value, print(field.type)]),
    );
    const contractInputFields = Object.fromEntries(
      inputDef!.fields!.map((field) => [field.name.value, print(field.type)]),
    );

    const introspection = `
      query ReviewContractIntrospection {
        review: __type(name: "SessionReview") {
          kind
          name
          fields {
            name
            type {
              kind
              name
              ofType {
                kind
                name
                ofType {
                  kind
                  name
                  ofType { kind name ofType { kind name } }
                }
              }
            }
          }
        }
        input: __type(name: "SubmitSessionReviewInput") {
          kind
          name
          inputFields {
            name
            type {
              kind
              name
              ofType {
                kind
                name
                ofType {
                  kind
                  name
                  ofType { kind name ofType { kind name } }
                }
              }
            }
          }
        }
        schema: __schema { types { name kind } }
      }
    `;
    const res = await gql(introspection, undefined, userA.token);
    assertNoErrors(res, 'introspection');

    interface IntroTypeRef {
      kind: string;
      name?: string | null;
      ofType?: IntroTypeRef | null;
    }
    const typeRefToString = (ref: IntroTypeRef | null | undefined): string => {
      if (!ref) return '';
      if (ref.kind === 'NON_NULL') return `${typeRefToString(ref.ofType)}!`;
      if (ref.kind === 'LIST') return `[${typeRefToString(ref.ofType)}]`;
      return ref.name ?? '';
    };

    const liveReviewFields = res.json.data!.review.fields as Array<{ name: string; type: IntroTypeRef }>;
    const liveInputFields = res.json.data!.input.inputFields as Array<{ name: string; type: IntroTypeRef }>;
    expect(liveReviewFields, 'live SessionReview 字段存在').toBeTruthy();
    expect(liveInputFields, 'live SubmitSessionReviewInput 字段存在').toBeTruthy();

    const liveReviewMap = Object.fromEntries(
      liveReviewFields.map((field) => [field.name, typeRefToString(field.type)]),
    );
    const liveInputMap = Object.fromEntries(
      liveInputFields.map((field) => [field.name, typeRefToString(field.type)]),
    );

    // ① fileReviews 类型分别为 JSON 与 JSON!
    const reviewField = liveReviewFields.find((field) => field.name === 'fileReviews');
    expect(reviewField?.type).toMatchObject({ kind: 'SCALAR', name: 'JSON' });
    const inputField = liveInputFields.find((field) => field.name === 'fileReviews');
    expect(inputField?.type.kind).toBe('NON_NULL');
    expect(inputField?.type.ofType).toMatchObject({ kind: 'SCALAR', name: 'JSON' });

    // ② introspection 字段集合（名称/类型/可空性）与契约文件解析结果完全一致
    expect(liveReviewMap).toEqual(contractReviewFields);
    expect(liveInputMap).toEqual(contractInputFields);

    // 无 anchor 相关新增字段/枚举/类型
    expect(Object.keys(liveReviewMap).filter((name) => /anchor/i.test(name))).toEqual([]);
    expect(Object.keys(liveInputMap).filter((name) => /anchor/i.test(name))).toEqual([]);
    const schemaTypes = res.json.data!.schema.types as Array<{ name: string; kind: string }>;
    expect(schemaTypes.filter((type) => /anchor/i.test(type.name))).toEqual([]);

    // ③ contracts/ 相对基分支零改动（不使用仅探测工作区的 `git diff -- contracts/`）
    const repoRoot = resolve(dirname(contractPath), '..');
    let baseRef: string | null = null;
    for (const candidate of ['origin/main', 'main']) {
      try {
        execFileSync('git', ['rev-parse', '--verify', candidate], {
          cwd: repoRoot,
          stdio: 'ignore',
        });
        baseRef = candidate;
        break;
      } catch {
        // 尝试下一个基分支引用
      }
    }
    expect(baseRef, 'git 基分支引用（origin/main 或 main）必须可用').toBeTruthy();
    let contractDiff = '';
    try {
      contractDiff = execFileSync(
        'git',
        ['diff', '--exit-code', `${baseRef}...HEAD`, '--', 'contracts/'],
        { cwd: repoRoot, encoding: 'utf8' },
      );
    } catch (err) {
      const failure = err as { stdout?: string; stderr?: string; message?: string };
      contractDiff =
        String(failure.stdout ?? '').trim() ||
        String(failure.stderr ?? '').trim() ||
        failure.message ||
        'contracts/ has diff';
    }
    // 同一分支可能承载其他需求的合法契约变更；本回归只锁定评审批注契约与 anchor 语义零漂移。
    expect(contractDiff, '其他需求契约变更不得引入或修改 anchor 相关契约').not.toMatch(/anchor/i);
    const pickReviewContract = (source: string): string => {
      const doc = parse(source);
      const wanted = new Set(['SessionReview', 'SubmitSessionReviewInput']);
      const definitions = doc.definitions.filter(
        (definition) =>
          (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
            definition.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION) &&
          wanted.has(definition.name.value),
      );
      return print({ kind: Kind.DOCUMENT, definitions });
    };
    const baseContract = execFileSync('git', ['show', `${baseRef}:contracts/agent-session.graphql`], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(
      pickReviewContract(readFileSync(contractPath, 'utf8')),
      'SessionReview / SubmitSessionReviewInput 契约相对基分支必须零改动',
    ).toBe(pickReviewContract(baseContract));
  }, 60_000);

  it('API-MHA10 同一路径连续读取稳定（前端内容版本依据）', async () => {
    const first = await gql(SESSION_FILE_CONTENT, { sessionId, path: 'README.md' }, userA.token);
    assertNoErrors(first, 'sessionFileContent first');
    const second = await gql(SESSION_FILE_CONTENT, { sessionId, path: 'README.md' }, userA.token);
    assertNoErrors(second, 'sessionFileContent second');

    const firstContent = first.json.data!.sessionFileContent as Record<string, any>;
    const secondContent = second.json.data!.sessionFileContent as Record<string, any>;

    expect(firstContent).toEqual(secondContent);
    expect(firstContent.path).toBe('README.md');
    expect(firstContent.content).toBe(MD_SOURCE);
    expect(String(firstContent.content).slice(17, 22)).toBe('world');
    expect(firstContent.truncated).toBe(false);
    expect(secondContent.truncated).toBe(false);
    expect(firstContent.sizeBytes).toBe(Buffer.byteLength(MD_SOURCE, 'utf8'));
    expect(secondContent.sizeBytes).toBe(Buffer.byteLength(MD_SOURCE, 'utf8'));
  }, 60_000);

  it('API-MHA11 空 fileReviews 合法（清空全部批注）', async () => {
    const pending = await createPendingReview(ctx(), FILES, 'mha11-empty-payload');
    const submitted = await submitReview(
      pending.id,
      { fileReviews: {}, status: 'comment' },
      userA.token,
    );
    assertNoErrors(submitted, 'submit empty fileReviews');
    const submittedReview = submitted.json.data!.submitSessionReview as Record<string, any>;
    expect(submittedReview.status).toBe('COMMENTED');
    expect(submittedReview.fileReviews).toEqual({});
    expect(submittedReview.resolvedAt).toBeTruthy();

    const detail = await fetchReviewDetail(pending.id, userA.token);
    assertNoErrors(detail, 'sessionReview empty');
    const review = detail.json.data!.sessionReview as Record<string, any>;
    expect(review.status).toBe('COMMENTED');
    expect(review.fileReviews).toEqual({});
    expect(review.fileReviews).not.toBeNull();
    expect(review.comment).toBeNull();
    expect(review.resolvedAt).toBeTruthy();
  }, 60_000);
});
