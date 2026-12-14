import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  closeSession,
  createInlineAnnotationFixture,
  gql,
  introspectType,
  queryFileContent,
  readReviewDoc,
  recordFsReadRequests,
  respondFileReadsWithSize,
  sleep,
  submitReview,
  triggerReview,
  waitForPendingReview,
  withDb,
  type FsReadRecorder,
  type InlineAnnotationFixture,
} from './monaco-inline-annotation-support.js';

/**
 * API-MIA1~10：代码编辑器内联批注体验升级（#766）后端消费面回归契约。
 *
 * 本需求后端零改动（零 schema / 零模型 / 零迁移），本套件锁定前端内联批注新消费面依赖的
 * 既有 `sessionFileContent` / `submitSessionReview` 字段语义、上限、归属隔离与契约零漂移。
 * 见 `docs/engineering/plan/20261214-feat-monaco-inline-annotation-api-spec.md`。
 *
 * 执行纪律：串行（vitest `fileParallelism: false`）、错误文案逐字断言；
 * `MONGODB_URI` 缺省时仅跳过 DB 直读断言（GraphQL 断言仍必须执行）。
 */

const HAS_MONGO = Boolean(process.env.MONGODB_URI);
const MONGO_SUFFIX = HAS_MONGO ? '' : ' (需 MONGODB_URI)';

const SESSION_REVIEW_DETAIL = `
  query SessionReviewDetail($id: ID!) {
    sessionReview(id: $id) {
      id sessionId files status fileReviews comment cancelReason createdAt resolvedAt
    }
  }
`;

const SESSION_FILE_CONTENT_INLINE_ANNOTATIONS = `
  query SessionFileContentInlineAnnotations($sessionId: ID!, $path: String!) {
    sessionFileContent(sessionId: $sessionId, path: $path) {
      inlineAnnotations
    }
  }
`;

const INLINE_CODE = [
  '// 内联批注示例：保留换行与 Unicode 字符',
  'export interface InlineAnnotationSample {',
  '  id: string;',
  '  filePath: string;',
  '  startLine: number;',
  '  endLine: number;',
  '  body: string;',
  '}',
  '',
  'export function normalizeRange(anchorLine: number, focusLine: number) {',
  '  const start = Math.min(anchorLine, focusLine);',
  '  const end = Math.max(anchorLine, focusLine);',
  '  return { start, end };',
  '}',
  '',
  '// 中文：批注正文与代码内容不得被服务端归一或截断',
  '// Emoji：🧪 ✅',
  '',
  'export const READY = true;',
  '',
].join('\n');

function codeAnchor(startLine: number, endLine: number, filePath: string) {
  return { kind: 'code', filePath, startLine, endLine };
}

function reviewComment(
  id: string,
  anchor: Record<string, unknown>,
  body: string,
  createdAt = '2026-12-14T00:00:00.000Z',
) {
  return { id, anchor, body, createdAt };
}

function errorMessage(res: { json: { errors?: Array<{ message: string; extensions?: { code?: string } }> } }): {
  message: string;
  code?: string;
} {
  const first = res.json.errors?.[0];
  if (!first) throw new Error(`expected GraphQL error, got: ${JSON.stringify(res.json)}`);
  return { message: first.message, code: first.extensions?.code };
}

describe('代码编辑器内联批注消费面回归 (API-MIA1~10)', () => {
  let fixture: InlineAnnotationFixture;
  let socket: ClientSocket;
  let recorder: FsReadRecorder;

  beforeAll(async () => {
    fixture = await createInlineAnnotationFixture();
    socket = fixture.socket;

    const ws = fixture.workspacePath;
    respondFileReadsWithSize(socket, {
      [`${ws}/src/inline.ts`]: { content: INLINE_CODE },
      [`${ws}/src/large.ts`]: { content: 'x', truncated: true, sizeBytes: 1024 },
      [`${ws}/notes.md`]: { content: '# notes' },
      [`${ws}/page.html`]: { content: '<p>x</p>' },
      [`${ws}/src/empty.ts`]: { content: '' },
    });
    recorder = recordFsReadRequests(socket);
  }, 180_000);

  afterAll(async () => {
    try {
      if (fixture?.sessionId) await closeSession(fixture.userA.token, fixture.sessionId);
    } catch {
      // 清理失败不掩盖用例结果
    }
    socket?.close();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  async function createPending(file: string, files: string[] = [file]) {
    triggerReview(socket, fixture.sessionId, fixture.userA.token, files, `mia ${file}`);
    return waitForPendingReview(fixture.userA.token, fixture.sessionId, file);
  }

  // ---------------------------------------------------------------- 文件内容读取

  it('API-MIA1 多行代码内容与路径归一', async () => {
    const res = await queryFileContent(fixture.userA.token, fixture.sessionId, 'src/inline.ts');
    expect(res.json.errors, JSON.stringify(res.json.errors)).toBeUndefined();
    const file = res.json.data!.sessionFileContent as Record<string, any>;
    expect(file.path).toBe('src/inline.ts');
    expect(file.content).toBe(INLINE_CODE);
    expect(file.truncated).toBe(false);
    expect(file.sizeBytes).toBe(Buffer.byteLength(INLINE_CODE, 'utf8'));
  }, 30_000);

  it('API-MIA2 截断标记与原始大小透传', async () => {
    recorder.clear();
    const res = await queryFileContent(fixture.userA.token, fixture.sessionId, 'src/large.ts');
    expect(res.json.errors, JSON.stringify(res.json.errors)).toBeUndefined();
    const file = res.json.data!.sessionFileContent as Record<string, any>;
    expect(file.truncated).toBe(true);
    expect(file.content).toBe('x');
    expect(file.sizeBytes).toBe(1024);
    expect(file.sizeBytes).toBeGreaterThan(Buffer.byteLength(file.content, 'utf8'));
    expect(res.json.errors?.[0]?.message ?? '').not.toContain('file too large');
  }, 30_000);

  it(`API-MIA3 工作区路径守卫：拒绝越界且不下发 fs:read-file${MONGO_SUFFIX}`, async () => {
    recorder.clear();
    const paths = ['../outside.ts', '/etc/passwd', 'src/../../outside.ts'];

    for (const path of paths) {
      const res = await queryFileContent(fixture.userA.token, fixture.sessionId, path);
      const err = errorMessage(res);
      expect(err.message, path).toBe('path out of session workspace');
      expect(err.code, path).toBe('BAD_USER_INPUT');
    }

    await sleep(1000);
    expect(recorder.requests).toEqual([]);

    if (HAS_MONGO) {
      const count = await withDb((db) =>
        db.collection('sessionreviews').countDocuments({
          sessionId: new mongoose.Types.ObjectId(fixture.sessionId),
        }),
      );
      expect(count).toBe(0);
    }
  }, 30_000);

  // ---------------------------------------------------------------- 代码锚点提交

  it(`API-MIA4 单行/多行/同起点/重叠代码锚点原样回读${MONGO_SUFFIX}`, async () => {
    const file = 'src/mia4.ts';
    const pending = await createPending(file);

    const comments = [
      reviewComment('mia4-single', codeAnchor(3, 3, file), 'single line note'),
      reviewComment('mia4-multi', codeAnchor(5, 7, file), 'multi line note'),
      reviewComment('mia4-same-start-a', codeAnchor(10, 10, file), 'same start single'),
      reviewComment('mia4-same-start-b', codeAnchor(10, 12, file), 'same start multi'),
      reviewComment('mia4-overlap-a', codeAnchor(14, 16, file), 'overlap outer'),
      reviewComment('mia4-overlap-b', codeAnchor(15, 15, file), 'overlap inner'),
    ];
    const fileReviews = { [file]: comments };

    const res = await submitReview(fixture.userA.token, pending.id, {
      fileReviews,
      comment: 'MIA4 总体意见',
      status: 'approve',
    });
    expect(res.json.errors, JSON.stringify(res.json.errors)).toBeUndefined();
    const review = res.json.data!.submitSessionReview as Record<string, any>;
    expect(review.status).toBe('APPROVED');
    expect(review.resolvedAt).toBeTruthy();
    expect(Object.keys(review.fileReviews)).toEqual([file]);
    expect(review.fileReviews[file]).toHaveLength(comments.length);
    for (let index = 0; index < comments.length; index += 1) {
      expect(review.fileReviews[file][index].anchor, `anchor #${index}`).toEqual(comments[index].anchor);
      expect(review.fileReviews[file][index].body).toBe(comments[index].body);
    }
    expect(review.fileReviews).toEqual(fileReviews);
    expect(review.comment).toBe('MIA4 总体意见');

    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending.id);
      expect(doc).toBeTruthy();
      expect(doc!.status).toBe('APPROVED');
      expect(doc!.fileReviews).toEqual(fileReviews);
      expect(doc!.comment).toBe('MIA4 总体意见');
      expect(new Date(doc!.resolvedAt).toISOString()).toBe(review.resolvedAt);
    }
  }, 60_000);

  it(`API-MIA5 删除后仅剩余批注提交（快照替换无墓碑）${MONGO_SUFFIX}`, async () => {
    const file = 'src/mia5.ts';
    const pending = await createPending(file);

    const remaining = reviewComment('mia5-keep', codeAnchor(8, 9, file), 'remaining note');
    const fileReviews = { [file]: [remaining] };

    const res = await submitReview(fixture.userA.token, pending.id, {
      fileReviews,
      comment: '只保留一条',
      status: 'comment',
    });
    expect(res.json.errors, JSON.stringify(res.json.errors)).toBeUndefined();
    const review = res.json.data!.submitSessionReview as Record<string, any>;
    expect(review.status).toBe('COMMENTED');
    expect(Object.keys(review.fileReviews)).toEqual([file]);
    expect(review.fileReviews[file]).toHaveLength(1);
    expect(review.fileReviews[file][0]).toEqual(remaining);
    expect(review.fileReviews).toEqual(fileReviews);
    expect(review.fileReviews[file].some((comment: any) => comment.body === '')).toBe(false);
    expect(review.fileReviews[file].some((comment: any) => comment.anchor === undefined)).toBe(false);

    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending.id);
      expect(doc).toBeTruthy();
      expect(doc!.status).toBe('COMMENTED');
      expect(doc!.fileReviews).toEqual(fileReviews);
    }
  }, 60_000);

  // ---------------------------------------------------------------- 长度与上限

  it(`API-MIA6 10,000 字符边界：通过、超限逐字报错且零写入${MONGO_SUFFIX}`, async () => {
    const okFile = 'src/mia6a.ts';
    const okPending = await createPending(okFile);
    const okBody = '字'.repeat(10_000);
    const okFileReviews = {
      [okFile]: [reviewComment('mia6-ok', codeAnchor(1, 1, okFile), okBody)],
    };

    const okRes = await submitReview(fixture.userA.token, okPending.id, {
      fileReviews: okFileReviews,
      comment: '10,000 合法',
      status: 'comment',
    });
    expect(okRes.json.errors, JSON.stringify(okRes.json.errors)).toBeUndefined();
    const okReview = okRes.json.data!.submitSessionReview as Record<string, any>;
    expect(okReview.status).toBe('COMMENTED');
    expect([...okReview.fileReviews[okFile][0].body].length).toBe(10_000);
    expect(okReview.fileReviews[okFile][0].body).toBe(okBody);

    if (HAS_MONGO) {
      const okDoc = await readReviewDoc(okPending.id);
      expect(okDoc).toBeTruthy();
      expect([...okDoc!.fileReviews[okFile][0].body].length).toBe(10_000);
      expect(okDoc!.fileReviews[okFile][0].body).toBe(okBody);
    }

    const failFile = 'src/mia6b.ts';
    const failPending = await createPending(failFile);
    const failFileReviews = {
      [failFile]: [
        reviewComment('mia6-fail', codeAnchor(2, 2, failFile), '字'.repeat(10_001)),
      ],
    };

    const failRes = await submitReview(fixture.userA.token, failPending.id, {
      fileReviews: failFileReviews,
      comment: '10,001 超限',
      status: 'approve',
    });
    const err = errorMessage(failRes);
    expect(err.message).toBe('comment body too long (max 10000 characters)');
    expect(err.code).toBe('BAD_USER_INPUT');

    const detail = await gql(SESSION_REVIEW_DETAIL, { id: failPending.id }, fixture.userA.token);
    expect(detail.json.errors).toBeUndefined();
    const snapshot = detail.json.data!.sessionReview as Record<string, any>;
    expect(snapshot.status).toBe('PENDING');
    expect(snapshot.fileReviews).toBeNull();

    if (HAS_MONGO) {
      const doc = await readReviewDoc(failPending.id);
      expect(doc).toBeTruthy();
      expect(doc!.status).toBe('PENDING');
      // Mongoose 未写入时直读为 undefined，不能做严格 === null
      expect(doc!.fileReviews == null).toBe(true);
    }
  }, 120_000);

  it(`API-MIA7 单文件 100 / 总计 500 / 总载荷 256KiB 上限${MONGO_SUFFIX}`, async () => {
    // ① 单文件 101 条失败
    const failPerFile = 'src/mia7a.ts';
    const pending101 = await createPending(failPerFile);
    const res101 = await submitReview(fixture.userA.token, pending101.id, {
      fileReviews: {
        [failPerFile]: Array.from({ length: 101 }, (_, index) =>
          reviewComment(`mia7a-${index}`, codeAnchor(1, 1, failPerFile), `note ${index}`),
        ),
      },
      status: 'approve',
    });
    expect(errorMessage(res101)).toEqual({
      message: 'too many comments for file: src/mia7a.ts (max 100)',
      code: 'BAD_USER_INPUT',
    });
    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending101.id);
      expect(doc!.status).toBe('PENDING');
    }

    // ② 单文件 100 条成功且完整回读
    const okFile = 'src/mia7b.ts';
    const pending100 = await createPending(okFile);
    const comments100 = Array.from({ length: 100 }, (_, index) =>
      reviewComment(`mia7b-${index}`, codeAnchor(index + 1, index + 1, okFile), `note ${index}`),
    );
    const fileReviews100 = { [okFile]: comments100 };
    const res100 = await submitReview(fixture.userA.token, pending100.id, {
      fileReviews: fileReviews100,
      status: 'approve',
    });
    expect(res100.json.errors, JSON.stringify(res100.json.errors)).toBeUndefined();
    const review100 = res100.json.data!.submitSessionReview as Record<string, any>;
    expect(review100.status).toBe('APPROVED');
    expect(review100.fileReviews[okFile]).toHaveLength(100);
    expect(review100.fileReviews).toEqual(fileReviews100);
    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending100.id);
      expect(doc!.status).toBe('APPROVED');
      expect(doc!.fileReviews).toEqual(fileReviews100);
    }

    // ③ 6 文件共 501 条（5×100 + 1）失败
    const totalFiles = Array.from({ length: 6 }, (_, index) => `src/mia7c-${index + 1}.ts`);
    const pending501 = await createPending(totalFiles[0], totalFiles);
    const fileReviews501 = Object.fromEntries(
      totalFiles.map((file, fileIndex) => [
        file,
        Array.from({ length: fileIndex === 5 ? 1 : 100 }, (_, index) =>
          reviewComment(`mia7c-${fileIndex}-${index}`, codeAnchor(1, 1, file), `note ${index}`),
        ),
      ]),
    );
    const res501 = await submitReview(fixture.userA.token, pending501.id, {
      fileReviews: fileReviews501,
      status: 'approve',
    });
    expect(errorMessage(res501)).toEqual({
      message: 'too many comments (max 500)',
      code: 'BAD_USER_INPUT',
    });
    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending501.id);
      expect(doc!.status).toBe('PENDING');
    }

    // ④ 27 条 × 10,000 单字节 ASCII ≈ 270KB，超过 256KiB 失败
    const failSizeFile = 'src/mia7d.ts';
    const pendingSize = await createPending(failSizeFile);
    const bigBody = 'a'.repeat(10_000);
    const resSize = await submitReview(fixture.userA.token, pendingSize.id, {
      fileReviews: {
        [failSizeFile]: Array.from({ length: 27 }, (_, index) =>
          reviewComment(`mia7d-${index}`, codeAnchor(1, 1, failSizeFile), bigBody),
        ),
      },
      status: 'approve',
    });
    expect(errorMessage(resSize)).toEqual({
      message: 'review payload too large (max 262144 bytes)',
      code: 'BAD_USER_INPUT',
    });
    if (HAS_MONGO) {
      const doc = await readReviewDoc(pendingSize.id);
      expect(doc!.status).toBe('PENDING');
    }
  }, 240_000);

  // ---------------------------------------------------------------- 混合锚点与归属

  it(`API-MIA8 code/markdown/html 混合锚点不受影响且不 trim comment${MONGO_SUFFIX}`, async () => {
    const files = ['src/mia8.ts', 'notes.md', 'page.html', 'src/empty.ts'];
    const pending = await createPending(files[0], files);

    const code = reviewComment('mia8-code', codeAnchor(2, 4, 'src/mia8.ts'), 'code note');
    const markdown = reviewComment(
      'mia8-md',
      { kind: 'markdown', text: '选中的片段', startOffset: 3, endOffset: 9 },
      'markdown note',
    );
    const html = reviewComment(
      'mia8-html',
      { kind: 'html', selector: '#app > main:nth-of-type(1)', innerHtml: '<p>x</p>' },
      'html note',
    );
    const fileReviews = {
      'src/mia8.ts': [code],
      'notes.md': [markdown],
      'page.html': [html],
      'src/empty.ts': [],
    };

    const res = await submitReview(fixture.userA.token, pending.id, {
      fileReviews,
      comment: '  保留前后空格  ',
      status: 'approve',
    });
    expect(res.json.errors, JSON.stringify(res.json.errors)).toBeUndefined();
    const review = res.json.data!.submitSessionReview as Record<string, any>;
    expect(review.status).toBe('APPROVED');
    expect(Object.keys(review.fileReviews).sort()).toEqual([...files].sort());
    expect(review.fileReviews['src/mia8.ts'][0].anchor).toEqual(code.anchor);
    expect(review.fileReviews['notes.md'][0].anchor).toEqual(markdown.anchor);
    expect(review.fileReviews['page.html'][0].anchor).toEqual(html.anchor);
    expect(review.fileReviews['src/empty.ts']).toEqual([]);
    expect(review.fileReviews).toEqual(fileReviews);
    expect(review.comment).toBe('  保留前后空格  ');

    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending.id);
      expect(doc!.fileReviews).toEqual(fileReviews);
      expect(doc!.comment).toBe('  保留前后空格  ');
    }
  }, 60_000);

  it(`API-MIA9 他人不可读取文件/提交，归属人仍可提交${MONGO_SUFFIX}`, async () => {
    const file = 'src/mia9.ts';
    const pending = await createPending(file);

    const readByB = await queryFileContent(fixture.userB.token, fixture.sessionId, file);
    expect(errorMessage(readByB).message).toBe('Session not found');

    const hijack = await submitReview(fixture.userB.token, pending.id, {
      fileReviews: {
        [file]: [reviewComment('mia9-hijack', codeAnchor(1, 1, file), 'hijack')],
      },
      status: 'approve',
    });
    expect(errorMessage(hijack).message).toBe('Review not found or already resolved');

    const detail = await gql(SESSION_REVIEW_DETAIL, { id: pending.id }, fixture.userA.token);
    expect(detail.json.errors).toBeUndefined();
    expect(detail.json.data!.sessionReview.status).toBe('PENDING');
    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending.id);
      expect(doc!.status).toBe('PENDING');
      expect(doc!.fileReviews == null).toBe(true);
    }

    const ownerFileReviews = {
      [file]: [reviewComment('mia9-owner', codeAnchor(1, 1, file), 'owner note')],
    };
    const ownerSubmit = await submitReview(fixture.userA.token, pending.id, {
      fileReviews: ownerFileReviews,
      comment: 'owner ok',
      status: 'approve',
    });
    expect(ownerSubmit.json.errors, JSON.stringify(ownerSubmit.json.errors)).toBeUndefined();
    expect(ownerSubmit.json.data!.submitSessionReview.status).toBe('APPROVED');
    if (HAS_MONGO) {
      const doc = await readReviewDoc(pending.id);
      expect(doc!.status).toBe('APPROVED');
      expect(doc!.fileReviews).toEqual(ownerFileReviews);
    }
  }, 60_000);

  // ---------------------------------------------------------------- 契约零漂移

  it('API-MIA10 契约字段集合与未知字段（零漂移）', async () => {
    const fileContentRes = await introspectType('SessionFileContent');
    expect(fileContentRes.json.errors).toBeUndefined();
    const fileContentType = fileContentRes.json.data!.__type as Record<string, any>;
    expect(fileContentType.kind).toBe('OBJECT');
    expect(fileContentType.fields.map((field: any) => field.name).sort()).toEqual([
      'content',
      'path',
      'sizeBytes',
      'truncated',
    ]);

    const submitInputRes = await introspectType('SubmitSessionReviewInput');
    expect(submitInputRes.json.errors).toBeUndefined();
    const submitInputType = submitInputRes.json.data!.__type as Record<string, any>;
    expect(submitInputType.kind).toBe('INPUT_OBJECT');
    expect(submitInputType.fields).toBeNull();
    expect(submitInputType.inputFields.map((field: any) => field.name).sort()).toEqual([
      'comment',
      'fileReviews',
      'status',
    ]);

    const reviewRes = await introspectType('SessionReview');
    expect(reviewRes.json.errors).toBeUndefined();
    const reviewType = reviewRes.json.data!.__type as Record<string, any>;
    expect(reviewType.kind).toBe('OBJECT');
    const reviewFields = reviewType.fields.map((field: any) => field.name) as string[];
    for (const required of ['files', 'fileReviews', 'status', 'comment', 'cancelReason', 'resolvedAt', 'summary']) {
      expect(reviewFields).toContain(required);
    }
    expect(reviewFields.some((name) => /inline|annotation/i.test(name))).toBe(false);

    const unknownField = await gql(
      SESSION_FILE_CONTENT_INLINE_ANNOTATIONS,
      { sessionId: fixture.sessionId, path: 'src/inline.ts' },
      fixture.userA.token,
    );
    expect(unknownField.json.errors?.length).toBeGreaterThan(0);
    expect(unknownField.json.errors?.[0]?.message ?? '').toContain('Cannot query field "inlineAnnotations"');
  }, 30_000);
});
