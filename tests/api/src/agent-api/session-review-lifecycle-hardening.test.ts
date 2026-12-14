import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import {
  AGENT_API_BASE,
  cancelGeneration,
  closeSession,
  countReviews,
  createFakeController,
  createSession,
  createWorkspace,
  deleteControllerWorkspaceDoc,
  deleteReviewsByMarker,
  gqlJson,
  listReviewIds,
  openUserStream,
  parseToolResult,
  readReview,
  readReviewDoc,
  readSessionDoc,
  seedPendingReview,
  sendMcpNotification,
  sleep,
  startPreviewTool,
  submitReview,
  waitFor,
  waitPendingReview,
  type FakeController,
} from './session-review-lifecycle-hardening-support.js';
import { createFrontUser } from '../support/front-users.js';

/**
 * API-RLH1~42：会话评审生命周期健壮性加固（Issue #764）。
 * 常规轮次覆盖 1~31、36~42；扫描轮次（SESSION_REVIEW_SWEEP_INTERVAL_MS）覆盖 32~35。
 * 直写 Mongo 仅用于过期 createdAt / 历史 cancelReason / 终态 / 工作区缺失模拟。
 */
const HAS_DB = Boolean(process.env.MONGODB_URI);
const SWEEP_INTERVAL_MS = Number(process.env.SESSION_REVIEW_SWEEP_INTERVAL_MS || 0);
const SWEEP_ENABLED = SWEEP_INTERVAL_MS > 0;
const MCP_TIMEOUT_MS = Number(process.env.MCP_REVIEW_TIMEOUT_MS || 1_800_000);

let tokenA = '';
let tokenB = '';
let userAId = '';
let userBId = '';
let tenantAId = '';
let controller: FakeController;
let workspaceId = '';
let sessionA = '';
let sessionB = '';

const MARKERS: string[] = [];

function marker(label: string): string {
  const value = `rlh-${label}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  MARKERS.push(value);
  return value;
}

async function newPending(
  label: string,
  options: {
    files?: string[];
    sessionId?: string;
    jsonRpcId?: number;
  } = {},
): Promise<{
  marker: string;
  review: Record<string, any>;
  handle: ReturnType<typeof startPreviewTool>;
}> {
  const value = marker(label);
  const sessionId = options.sessionId ?? sessionA;
  // SessionReview 契约不暴露 summary，用「发起前已有 id」差集定位本次新建评审。
  const knownIds = await listReviewIds(tokenA, sessionId);
  const handle = startPreviewTool(
    controller.socket,
    sessionId,
    tokenA,
    { files: options.files ?? ['src/a.ts'], summary: value },
    { jsonRpcId: options.jsonRpcId },
  );
  handle.response.catch(() => undefined);
  const review = await waitPendingReview(tokenA, sessionId, value, knownIds);
  return { marker: value, review, handle };
}

async function statusOf(id: string): Promise<string | undefined> {
  const detail = await readReview(tokenA, id);
  expect(detail.errors).toBeUndefined();
  return detail.data.sessionReview?.status;
}

async function submitRaw(id: string, input: Record<string, unknown>, token = tokenA): Promise<any> {
  return submitReview(token, id, input);
}

function expectBadUserInput(json: any, message: string): void {
  expect(json.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  expect(json.errors?.[0]?.message).toBe(message);
}

async function waitTerminal(id: string, timeoutMs = 15_000): Promise<Record<string, any>> {
  return waitFor(async () => {
    const detail = await readReview(tokenA, id);
    const row = detail.data?.sessionReview;
    return row && row.status !== 'PENDING' ? row : null;
  }, timeoutMs, `review ${id} terminal`);
}

beforeAll(async () => {
  const userA = await createFrontUser(`rlha-${Date.now()}`);
  const userB = await createFrontUser(`rlhb-${Date.now()}`);
  tokenA = userA.token;
  tokenB = userB.token;
  userAId = userA.userId;
  userBId = userB.userId;
  tenantAId = userA.tenantId;

  controller = await createFakeController(tokenA, 'rlh');
  workspaceId = await createWorkspace(tokenA, controller.controllerId, 'main');
  sessionA = await createSession(controller.socket, tokenA, controller.controllerId, workspaceId);
  sessionB = await createSession(controller.socket, tokenA, controller.controllerId, workspaceId);
}, 120_000);

afterAll(async () => {
  if (HAS_DB) {
    for (const value of MARKERS) {
      await deleteReviewsByMarker(value).catch(() => undefined);
    }
  }
  controller?.socket?.close();
  if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
});

describe('API-RLH1~5 空有效集合与文件解析', () => {
  it('API-RLH1 全部文件无效 → INVALID_PARAMS，不产生记录/SSE', async () => {
    const before = HAS_DB
      ? await countReviews({ sessionId: new mongoose.Types.ObjectId(sessionA) })
      : 0;
    const stream = await openUserStream(AGENT_API_BASE, tokenA);
    try {
      const handle = startPreviewTool(controller.socket, sessionA, tokenA, {
        files: ['../outside.ts', '   '],
        summary: marker('invalid-all'),
      });
      const { body } = await handle.response;
      expect(body.error?.code).toBe('INVALID_PARAMS');
      expect(body.error?.message).toContain('no valid files');
      expect(body.error?.message).toContain('skipped 2');

      if (HAS_DB) {
        const after = await countReviews({ sessionId: new mongoose.Types.ObjectId(sessionA) });
        expect(after).toBe(before);
      }
      await expect(
        stream.next((event) => event.type === 'session_review_requested', 1_500),
      ).rejects.toThrow();
    } finally {
      stream.close();
    }
  });

  it('API-RLH2 部分无效 → 正常创建并回带 skipped', async () => {
    const { marker: value, review, handle } = await newPending('partial', {
      files: ['src/a.ts', '../x'],
    });
    expect(review.files).toEqual(['src/a.ts']);

    const submitted = await submitRaw(review.id, {
      fileReviews: { 'src/a.ts': [] },
      status: 'approve',
    });
    expect(submitted.errors).toBeUndefined();
    const { body } = await handle.response;
    const data = parseToolResult(body);
    expect(data.skipped).toEqual(['../x']);
    expect(data.status).toBe('Approve');
    expect(value).toBeTruthy();
  }, 30_000);

  it('API-RLH3 重复文件去重', async () => {
    const { review } = await newPending('dedupe', {
      files: ['src/a.ts', './src/a.ts', 'src/a.ts'],
    });
    expect(review.files).toEqual(['src/a.ts']);
  });

  it('API-RLH4 超过 50 个文件拒绝', async () => {
    const handle = startPreviewTool(controller.socket, sessionA, tokenA, {
      files: Array.from({ length: 51 }, (_, index) => `src/f${index}.ts`),
      summary: marker('too-many'),
    });
    const { body } = await handle.response;
    expect(body.error?.code).toBe('INVALID_PARAMS');
    expect(body.error?.message).toBe('too many files (max 50)');
  });

  it('API-RLH5 files 非数组 / 缺失均 INVALID_PARAMS', async () => {
    const nonArray = startPreviewTool(controller.socket, sessionA, tokenA, {
      files: 'src/a.ts',
      summary: marker('non-array'),
    });
    const nonArrayBody = (await nonArray.response).body;
    expect(nonArrayBody.error?.code).toBe('INVALID_PARAMS');
    expect(nonArrayBody.error?.message).toContain('files 必填');

    const missing = startPreviewTool(controller.socket, sessionA, tokenA, {
      summary: marker('missing-files'),
    });
    const missingBody = (await missing.response).body;
    expect(missingBody.error?.code).toBe('INVALID_PARAMS');
    expect(missingBody.error?.message).toContain('files 必填');
  });
});

describe('API-RLH6~19 提交载荷结构与体积', () => {
  it('API-RLH6 顶层为数组 → BAD_USER_INPUT', async () => {
    const { review } = await newPending('struct-array');
    const json = await submitRaw(review.id, { fileReviews: [], status: 'approve' });
    expectBadUserInput(json, 'fileReviews must be a plain object');
    expect(await statusOf(review.id)).toBe('PENDING');
  });

  it('API-RLH7 顶层为字符串 → BAD_USER_INPUT', async () => {
    const { review } = await newPending('struct-string');
    const json = await submitRaw(review.id, { fileReviews: 'x', status: 'approve' });
    expectBadUserInput(json, 'fileReviews must be a plain object');
    expect(await statusOf(review.id)).toBe('PENDING');
  });

  it('API-RLH8 未知文件键 → BAD_USER_INPUT', async () => {
    const { review } = await newPending('unknown-key');
    const json = await submitRaw(review.id, {
      fileReviews: { 'src/unknown.ts': [] },
      status: 'approve',
    });
    expectBadUserInput(json, 'fileReviews contains unknown file path: src/unknown.ts');
    expect(await statusOf(review.id)).toBe('PENDING');
  });

  it.skipIf(!HAS_DB)('API-RLH9 键归一与归一键冲突', async () => {
    const first = await newPending('normalize');
    const submitted = await submitRaw(first.review.id, {
      fileReviews: { './src/a.ts': [] },
      status: 'comment',
    });
    expect(submitted.errors).toBeUndefined();
    expect(submitted.data.submitSessionReview.status).toBe('COMMENTED');
    const doc = await readReviewDoc(first.review.id);
    expect(doc?.fileReviews).toEqual({ 'src/a.ts': [] });

    const second = await newPending('duplicate-key');
    const conflict = await submitRaw(second.review.id, {
      fileReviews: { './src/a.ts': [], 'src/a.ts': [] },
      status: 'comment',
    });
    expectBadUserInput(conflict, 'duplicate file path after normalization: src/a.ts');
    expect((await readReviewDoc(second.review.id))?.status).toBe('PENDING');
  });

  it('API-RLH10 值非数组', async () => {
    const { review } = await newPending('value-not-array');
    const json = await submitRaw(review.id, {
      fileReviews: { 'src/a.ts': 'x' },
      status: 'comment',
    });
    expectBadUserInput(json, 'fileReviews value must be an array: src/a.ts');
  });

  it('API-RLH11 元素非 plain object', async () => {
    const { review } = await newPending('element-not-object');
    const json = await submitRaw(review.id, {
      fileReviews: { 'src/a.ts': ['x'] },
      status: 'comment',
    });
    expectBadUserInput(json, 'comment must be a plain object: src/a.ts');
  });

  it('API-RLH12 body 非字符串', async () => {
    const { review } = await newPending('body-not-string');
    const json = await submitRaw(review.id, {
      fileReviews: { 'src/a.ts': [{ id: 'c1', body: 1 }] },
      status: 'comment',
    });
    expectBadUserInput(json, 'comment body must be a string: src/a.ts');
  });

  it('API-RLH13 单文件超过 100 条', async () => {
    const { review } = await newPending('per-file-limit');
    const json = await submitRaw(review.id, {
      fileReviews: {
        'src/a.ts': Array.from({ length: 101 }, (_, index) => ({ id: `c${index}`, body: 'x' })),
      },
      status: 'comment',
    });
    expectBadUserInput(json, 'too many comments for file: src/a.ts (max 100)');
  });

  it('API-RLH14 总条数超过 500', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts', 'src/e.ts', 'src/f.ts'];
    const { review } = await newPending('total-limit', { files });
    const fileReviews = Object.fromEntries(
      files.map((file) => [
        file,
        Array.from({ length: 84 }, (_, index) => ({ id: `${file}-${index}`, body: 'x' })),
      ]),
    );
    const json = await submitRaw(review.id, { fileReviews, status: 'comment' });
    expectBadUserInput(json, 'too many comments (max 500)');
  });

  it('API-RLH15 单条正文超过 10000 字符', async () => {
    const { review } = await newPending('body-too-long');
    const json = await submitRaw(review.id, {
      fileReviews: { 'src/a.ts': [{ id: 'c1', body: 'x'.repeat(10_001) }] },
      status: 'comment',
    });
    expectBadUserInput(json, 'comment body too long (max 10000 characters)');
  });

  it('API-RLH16 总体意见超过 10000 字符', async () => {
    const { review } = await newPending('comment-too-long');
    const json = await submitRaw(review.id, {
      fileReviews: {},
      comment: 'x'.repeat(10_001),
      status: 'comment',
    });
    expectBadUserInput(json, 'comment too long (max 10000 characters)');
  });

  it('API-RLH17 总载荷超过 256KiB', async () => {
    const files = ['src/a.ts', 'src/b.ts', 'src/c.ts'];
    const { review } = await newPending('payload-too-large', { files });
    const fileReviews = Object.fromEntries(
      files.map((file) => [
        file,
        Array.from({ length: 90 }, (_, index) => ({
          id: `${file}-${index}`,
          body: 'x'.repeat(1_100),
        })),
      ]),
    );
    const json = await submitRaw(review.id, { fileReviews, status: 'comment' });
    expectBadUserInput(json, 'review payload too large (max 262144 bytes)');
    expect(await statusOf(review.id)).toBe('PENDING');
  });

  it('API-RLH18 合法 {} + 总体意见提交为 COMMENTED', async () => {
    const { review } = await newPending('comment-only');
    const json = await submitRaw(review.id, {
      fileReviews: {},
      comment: '仅总体意见',
      status: 'comment',
    });
    expect(json.errors).toBeUndefined();
    expect(json.data.submitSessionReview).toMatchObject({
      status: 'COMMENTED',
      fileReviews: {},
      comment: '仅总体意见',
    });
    expect(json.data.submitSessionReview.resolvedAt).toBeTruthy();
  });

  it.skipIf(!HAS_DB)('API-RLH19 白名单拷贝 + 拒绝后可重试', async () => {
    const first = await newPending('whitelist');
    const submitted = await submitRaw(first.review.id, {
      fileReviews: {
        'src/a.ts': [
          {
            id: 'c1',
            anchor: { kind: 'code' },
            body: 'fix',
            createdAt: '2026-11-05T00:00:00Z',
            extra: 'drop',
            secret: { token: 'nope' },
          },
        ],
      },
      status: 'comment',
    });
    expect(submitted.errors).toBeUndefined();
    const doc = await readReviewDoc(first.review.id);
    expect(doc?.fileReviews['src/a.ts']).toEqual([
      {
        id: 'c1',
        anchor: { kind: 'code' },
        body: 'fix',
        createdAt: '2026-11-05T00:00:00Z',
      },
    ]);

    const second = await newPending('retry-after-invalid');
    const rejected = await submitRaw(second.review.id, {
      fileReviews: { 'src/unknown.ts': [] },
      status: 'approve',
    });
    expectBadUserInput(rejected, 'fileReviews contains unknown file path: src/unknown.ts');
    expect((await readReviewDoc(second.review.id))?.status).toBe('PENDING');

    const retried = await submitRaw(second.review.id, { fileReviews: {}, status: 'approve' });
    expect(retried.errors).toBeUndefined();
    expect(retried.data.submitSessionReview.status).toBe('APPROVED');
  });
});

describe('API-RLH20~25 MCP 取消联动', () => {
  it.skipIf(!HAS_DB)('API-RLH20 数字请求号取消 → 回执 generation_cancelled + SSE 恰一条', async () => {
    const { review, handle } = await newPending('mcp-cancel-num', { jsonRpcId: 90001 });
    const stream = await openUserStream(AGENT_API_BASE, tokenA);
    try {
      const notification = await sendMcpNotification(
        controller.socket,
        sessionA,
        tokenA,
        'notifications/cancelled',
        { requestId: 90001 },
      );
      expect(notification.httpStatus).toBe(202);

      const data = parseToolResult((await handle.response).body);
      expect(data).toEqual({ cancelled: true, reason: 'generation_cancelled' });

      const doc = await readReviewDoc(review.id);
      expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'generation_cancelled' });
      expect(doc?.resolvedAt).toBeTruthy();

      const event = await stream.next(
        (item) =>
          item.type === 'session_review_updated' &&
          (item.data?.review as Record<string, any>)?.id === review.id &&
          (item.data?.review as Record<string, any>)?.status === 'CANCELLED',
        15_000,
      );
      expect((event.data?.review as Record<string, any>).cancelReason).toBe('generation_cancelled');
      await expect(
        stream.next(
          (item) =>
            item.type === 'session_review_updated' &&
            (item.data?.review as Record<string, any>)?.id === review.id,
          800,
        ),
      ).rejects.toThrow();
    } finally {
      stream.close();
    }
  }, 30_000);

  it.skipIf(!HAS_DB)('API-RLH21 字符串请求号取消命中同一评审', async () => {
    const { review, handle } = await newPending('mcp-cancel-str', { jsonRpcId: 90002 });
    await sendMcpNotification(controller.socket, sessionA, tokenA, 'notifications/cancelled', {
      requestId: '90002',
    });
    const data = parseToolResult((await handle.response).body);
    expect(data).toEqual({ cancelled: true, reason: 'generation_cancelled' });
    expect(await readReviewDoc(review.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'generation_cancelled',
    });
  }, 30_000);

  it.skipIf(!HAS_DB)('API-RLH22 未知请求号 no-op，随后仍可提交', async () => {
    const { review, handle } = await newPending('mcp-cancel-unknown', { jsonRpcId: 90003 });
    const notification = await sendMcpNotification(
      controller.socket,
      sessionA,
      tokenA,
      'notifications/cancelled',
      { requestId: 99999 },
    );
    expect(notification.httpStatus).toBe(202);
    await sleep(1_000);
    expect((await readReviewDoc(review.id))?.status).toBe('PENDING');

    const submitted = await submitRaw(review.id, { fileReviews: {}, status: 'approve' });
    expect(submitted.errors).toBeUndefined();
    expect((await handle.response).body.result).toBeTruthy();
  }, 30_000);

  it('API-RLH23 缺 requestId / params no-op', async () => {
    const response = await sendMcpNotification(
      controller.socket,
      sessionA,
      tokenA,
      'notifications/cancelled',
    );
    expect(response.httpStatus).toBe(202);
  });

  it.skipIf(!HAS_DB)('API-RLH24 跨会话隔离：B 会话同名请求号不取消 A', async () => {
    const { review } = await newPending('mcp-cancel-cross', { jsonRpcId: 90004 });
    const response = await sendMcpNotification(
      controller.socket,
      sessionB,
      tokenA,
      'notifications/cancelled',
      { requestId: 90004 },
    );
    expect(response.httpStatus).toBe(202);
    await sleep(1_000);
    expect(await readReviewDoc(review.id)).toMatchObject({ status: 'PENDING' });
  }, 30_000);

  it.skipIf(!HAS_DB)('API-RLH25 取消后不可提交', async () => {
    const { review, handle } = await newPending('mcp-cancel-then-submit', { jsonRpcId: 90005 });
    await sendMcpNotification(controller.socket, sessionA, tokenA, 'notifications/cancelled', {
      requestId: 90005,
    });
    await handle.response;

    const submitted = await submitRaw(review.id, { fileReviews: {}, status: 'approve' });
    expect(submitted.errors?.[0]?.message).toBe('Review not found or already resolved');
    expect(submitted.errors?.[0]?.extensions?.code).toBeUndefined();
    expect(await readReviewDoc(review.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'generation_cancelled',
    });
  }, 30_000);
});

describe('API-RLH26~28 停止生成联动', () => {
  it.skipIf(!HAS_DB)('API-RLH26 停止生成收敛本会话全部 PENDING', async () => {
    const first = await newPending('gen-cancel-1');
    const second = await newPending('gen-cancel-2');
    const before = controller.cancelledCommands.length;
    const stream = await openUserStream(AGENT_API_BASE, tokenA);
    try {
      const result = await cancelGeneration(tokenA, sessionA);
      expect(result.errors).toBeUndefined();
      expect(result.data.cancelGeneration).toBe(true);
      // Redis → controller-api → controller socket 异步中转，等待命令到达后再判定。
      await waitFor(
        () => controller.cancelledCommands.length > before,
        5_000,
        'acp:cancel delivered',
      );
      expect(controller.cancelledCommands.length).toBeGreaterThanOrEqual(before + 1);

      for (const review of [first.review, second.review]) {
        const doc = await readReviewDoc(review.id);
        expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'generation_cancelled' });
        const event = await stream.next(
          (item) =>
            item.type === 'session_review_updated' &&
            (item.data?.review as Record<string, any>)?.id === review.id &&
            (item.data?.review as Record<string, any>)?.status === 'CANCELLED',
          15_000,
        );
        expect((event.data?.review as Record<string, any>).cancelReason).toBe(
          'generation_cancelled',
        );
      }
    } finally {
      stream.close();
    }
  }, 40_000);

  it.skipIf(!HAS_DB)('API-RLH27 不影响其它会话', async () => {
    const other = await newPending('gen-cancel-other', { sessionId: sessionB });
    await cancelGeneration(tokenA, sessionA);
    await sleep(800);
    expect(await readReviewDoc(other.review.id)).toMatchObject({ status: 'PENDING' });
  }, 30_000);

  it('API-RLH28 无可取消评审仍返回 true', async () => {
    const emptySession = await createSession(
      controller.socket,
      tokenA,
      controller.controllerId,
      workspaceId,
    );
    const result = await cancelGeneration(tokenA, emptySession);
    expect(result.errors).toBeUndefined();
    expect(result.data.cancelGeneration).toBe(true);
  }, 30_000);
});

describe('API-RLH29~31 会话结束与并发', () => {
  it.skipIf(!HAS_DB)('API-RLH29 并发提交 + 关闭（多轮 + 先关闭确定性）', async () => {
    for (let round = 0; round < 3; round += 1) {
      const roundSession = await createSession(
        controller.socket,
        tokenA,
        controller.controllerId,
        workspaceId,
      );
      const { review } = await newPending(`race-${round}`, { sessionId: roundSession });
      const [submitJson] = await Promise.all([
        submitRaw(review.id, { fileReviews: {}, status: 'approve' }),
        closeSession(tokenA, roundSession),
      ]);
      const doc = await waitTerminal(review.id);
      if (submitJson.errors) {
        expect(submitJson.errors[0].message).toBe('Review not found or already resolved');
        expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });
      } else {
        expect(doc.status).toBe('APPROVED');
        expect(doc.cancelReason ?? null).toBeNull();
        expect(doc.resolvedAt).toBeTruthy();
      }
    }

    const closedSession = await createSession(
      controller.socket,
      tokenA,
      controller.controllerId,
      workspaceId,
    );
    const { review } = await newPending('race-close-first', { sessionId: closedSession });
    await closeSession(tokenA, closedSession);
    const lateSubmit = await submitRaw(review.id, { fileReviews: {}, status: 'approve' });
    expect(lateSubmit.errors?.[0]?.message).toBe('Review not found or already resolved');
    expect(await waitTerminal(review.id)).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'session_closed',
    });
  }, 120_000);

  it.skipIf(!HAS_DB)('API-RLH30 关闭只取消未提交', async () => {
    const session = await createSession(
      controller.socket,
      tokenA,
      controller.controllerId,
      workspaceId,
    );
    const approved = await newPending('close-approved', { sessionId: session });
    const kept = await newPending('close-kept-1', { sessionId: session });
    const kept2 = await newPending('close-kept-2', { sessionId: session });
    const submit = await submitRaw(approved.review.id, {
      fileReviews: {},
      status: 'approve',
    });
    expect(submit.errors).toBeUndefined();

    const stream = await openUserStream(AGENT_API_BASE, tokenA);
    try {
      await closeSession(tokenA, session);
      for (const review of [kept.review, kept2.review]) {
        const doc = await waitTerminal(review.id);
        expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });
      }
      expect(await readReviewDoc(approved.review.id)).toMatchObject({
        status: 'APPROVED',
      });
      await expect(
        stream.next(
          (item) =>
            item.type === 'session_review_updated' &&
            (item.data?.review as Record<string, any>)?.id === approved.review.id &&
            (item.data?.review as Record<string, any>)?.status === 'CANCELLED',
          1_000,
        ),
      ).rejects.toThrow();
    } finally {
      stream.close();
    }
  }, 60_000);

  it.skipIf(!HAS_DB)('API-RLH31 关闭幂等：不二次变化、不重复推送', async () => {
    const session = await createSession(
      controller.socket,
      tokenA,
      controller.controllerId,
      workspaceId,
    );
    const { review } = await newPending('close-idempotent', { sessionId: session });
    await closeSession(tokenA, session);
    const first = await waitTerminal(review.id);
    expect(first).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });

    await closeSession(tokenA, session);
    await sleep(800);
    const second = await readReviewDoc(review.id);
    expect(second?.status).toBe('CANCELLED');
    expect(second?.cancelReason).toBe('session_closed');
    expect(new Date(second?.resolvedAt).toISOString()).toBe(
      new Date(first.resolvedAt).toISOString(),
    );
  }, 60_000);
});

describe('API-RLH32~35 后台扫描兜底', () => {
  const expiredAt = () => new Date(Date.now() - MCP_TIMEOUT_MS * 2);

  it.skipIf(!HAS_DB || !SWEEP_ENABLED)('API-RLH32 过期遗留单收敛为 CANCELLED(timeout)', async () => {
    const value = marker('sweep-1');
    const id = await seedPendingReview({
      userId: userAId,
      tenantId: tenantAId,
      sessionId: sessionA,
      controllerId: controller.controllerId,
      marker: value,
      createdAt: expiredAt(),
    });
    const stream = await openUserStream(AGENT_API_BASE, tokenA);
    try {
      const doc = await waitFor(async () => {
        const row = await readReviewDoc(id);
        return row?.status === 'CANCELLED' ? row : null;
      }, 10_000, 'sweep-1 cancelled');
      expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'timeout' });
      expect(doc?.resolvedAt).toBeTruthy();

      const event = await stream.next(
        (item) =>
          item.type === 'session_review_updated' &&
          (item.data?.review as Record<string, any>)?.id === id &&
          (item.data?.review as Record<string, any>)?.status === 'CANCELLED',
        10_000,
      );
      expect((event.data?.review as Record<string, any>).cancelReason).toBe('timeout');
    } finally {
      stream.close();
    }
  }, 30_000);

  it.skipIf(!SWEEP_ENABLED)('API-RLH33 新鲜 PENDING 不误伤，随后可提交', async () => {
    const { review } = await newPending('sweep-fresh');
    await sleep(SWEEP_INTERVAL_MS * 2 + 1_000);
    expect(await statusOf(review.id)).toBe('PENDING');

    const submitted = await submitRaw(review.id, { fileReviews: {}, status: 'approve' });
    expect(submitted.errors).toBeUndefined();
    expect(submitted.data.submitSessionReview.status).toBe('APPROVED');
  }, 30_000);

  it.skipIf(!HAS_DB || !SWEEP_ENABLED)('API-RLH34 重复扫描幂等', async () => {
    const value = marker('sweep-idempotent');
    const id = await seedPendingReview({
      userId: userAId,
      tenantId: tenantAId,
      sessionId: sessionA,
      controllerId: controller.controllerId,
      marker: value,
      createdAt: expiredAt(),
    });
    const first = await waitFor(async () => {
      const row = await readReviewDoc(id);
      return row?.status === 'CANCELLED' ? row : null;
    }, 10_000, 'sweep-idempotent cancelled');
    await sleep(SWEEP_INTERVAL_MS * 2 + 1_000);
    const second = await readReviewDoc(id);
    expect(second?.status).toBe('CANCELLED');
    expect(second?.cancelReason).toBe('timeout');
    expect(new Date(second?.resolvedAt).toISOString()).toBe(
      new Date(first.resolvedAt).toISOString(),
    );
  }, 30_000);

  it.skipIf(!HAS_DB || !SWEEP_ENABLED)('API-RLH35 小批量全部收敛', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push(
        await seedPendingReview({
          userId: userAId,
          tenantId: tenantAId,
          sessionId: index % 2 === 0 ? sessionA : sessionB,
          controllerId: controller.controllerId,
          marker: marker(`sweep-batch-${index}`),
          createdAt: expiredAt(),
        }),
      );
    }

    for (const id of ids) {
      const row = await waitFor(async () => {
        const doc = await readReviewDoc(id);
        return doc?.status === 'CANCELLED' ? doc : null;
      }, SWEEP_INTERVAL_MS * 3 + 3_000, `sweep batch ${id}`);
      expect(row).toMatchObject({ status: 'CANCELLED', cancelReason: 'timeout' });
    }
  }, 30_000);
});

describe('API-RLH36~38 读取与 SSE 兼容', () => {
  it.skipIf(!HAS_DB)('API-RLH36 generation_cancelled 可经列表/详情读取', async () => {
    const { review } = await newPending('read-generation');
    await cancelGeneration(tokenA, sessionA);
    const detail = await waitTerminal(review.id);
    expect(detail).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'generation_cancelled',
      fileReviews: null,
    });

    const list = await gqlJson(
      `query R($status: SessionReviewStatus, $sessionId: ID) {
        sessionReviews(status: $status, sessionId: $sessionId) { id cancelReason status }
      }`,
      { status: 'CANCELLED', sessionId: sessionA },
      tokenA,
    );
    const row = (list.data.sessionReviews as Array<Record<string, any>>).find(
      (item) => item.id === review.id,
    );
    expect(row).toMatchObject({ status: 'CANCELLED', cancelReason: 'generation_cancelled' });
  }, 30_000);

  it.skipIf(!HAS_DB)('API-RLH37 SSE 载荷含 cancelReason 且无批注正文', async () => {
    const { review } = await newPending('sse-generation');
    const stream = await openUserStream(AGENT_API_BASE, tokenA);
    try {
      await cancelGeneration(tokenA, sessionA);
      const event = await stream.next(
        (item) =>
          item.type === 'session_review_updated' &&
          (item.data?.review as Record<string, any>)?.id === review.id,
        15_000,
      );
      const payload = event.data?.review as Record<string, any>;
      expect(payload).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'generation_cancelled',
      });
      expect(payload.fileReviews ?? null).toBeNull();
      expect(JSON.stringify(payload)).not.toContain('comment body');
    } finally {
      stream.close();
    }
  }, 30_000);

  it.skipIf(!HAS_DB)('API-RLH38 历史原因 timeout/session_closed 兼容读取', async () => {
    const timeoutId = await seedPendingReview({
      userId: userAId,
      tenantId: tenantAId,
      sessionId: sessionA,
      controllerId: controller.controllerId,
      marker: marker('history-timeout'),
      status: 'CANCELLED',
      cancelReason: 'timeout',
      createdAt: new Date(),
      resolvedAt: new Date(),
    });
    const closedId = await seedPendingReview({
      userId: userAId,
      tenantId: tenantAId,
      sessionId: sessionA,
      controllerId: controller.controllerId,
      marker: marker('history-closed'),
      status: 'CANCELLED',
      cancelReason: 'session_closed',
      createdAt: new Date(),
      resolvedAt: new Date(),
    });

    for (const [id, reason] of [
      [timeoutId, 'timeout'],
      [closedId, 'session_closed'],
    ] as const) {
      const row = await readReview(tokenA, id);
      expect(row.errors).toBeUndefined();
      expect(row.data.sessionReview).toMatchObject({
        status: 'CANCELLED',
        cancelReason: reason,
      });
      expect((await readReviewDoc(id))?.cancelReason).toBe(reason);
    }
  });
});

describe('API-RLH39~42 鉴权与隔离', () => {
  it('API-RLH39 越权 + 畸形载荷不泄露存在性', async () => {
    const { review } = await newPending('auth-malformed');
    const json = await submitRaw(review.id, { fileReviews: [], status: 'approve' }, tokenB);
    expect(json.errors?.[0]?.message).toBe('Review not found or already resolved');
    expect(json.errors?.[0]?.extensions?.code).toBeUndefined();
    expect(await statusOf(review.id)).toBe('PENDING');
  });

  it.skipIf(!HAS_DB)('API-RLH40 越权停止生成返回 false 且零副作用', async () => {
    const { review } = await newPending('auth-cancel');
    const before = controller.cancelledCommands.length;
    const result = await cancelGeneration(tokenB, sessionA);
    expect(result.errors).toBeUndefined();
    expect(result.data.cancelGeneration).toBe(false);
    // 留出一个中转窗口：若越权请求仍下发了命令，应在此窗口内到达 controller socket。
    await sleep(800);
    expect(controller.cancelledCommands.length).toBe(before);
    expect(await readReviewDoc(review.id)).toMatchObject({ status: 'PENDING' });
    expect(userBId).toBeTruthy();
  }, 30_000);

  it('API-RLH41 未登录调用拒绝', async () => {
    const submit = await gqlJson(
      `mutation S($id: ID!, $input: SubmitSessionReviewInput!) {
        submitSessionReview(id: $id, input: $input) { id status }
      }`,
      { id: '507f1f77bcf86cd799439011', input: { fileReviews: {}, status: 'approve' } },
      undefined,
    );
    expect(submit.errors?.[0]?.message).toBe('Not authenticated');

    const cancel = await gqlJson(
      `mutation C($sessionId: ID!) { cancelGeneration(sessionId: $sessionId) }`,
      { sessionId: '507f1f77bcf86cd799439011' },
      undefined,
    );
    expect(cancel.errors?.[0]?.message).toBe('Not authenticated');
  });

  it.skipIf(!HAS_DB)('API-RLH42 只读会话守卫（工作区缺失）', async () => {
    const guardedWorkspace = await createWorkspace(
      tokenA,
      controller.controllerId,
      'guarded',
    );
    const guardedSession = await createSession(
      controller.socket,
      tokenA,
      controller.controllerId,
      guardedWorkspace,
    );
    const { review } = await newPending('readonly-workspace', { sessionId: guardedSession });
    await deleteControllerWorkspaceDoc(guardedSession);

    const before = controller.cancelledCommands.length;
    const result = await cancelGeneration(tokenA, guardedSession);
    expect(result.errors?.[0]?.message).toBe('session is ended');
    expect(controller.cancelledCommands.length).toBe(before);
    expect(await readReviewDoc(review.id)).toMatchObject({ status: 'PENDING' });

    const sessionDoc = await readSessionDoc(guardedSession);
    expect(sessionDoc).toBeTruthy();
    const detail = await gqlJson(
      `query S($id: ID!) { session(id: $id) { id readOnlyReason } }`,
      { id: guardedSession },
      tokenA,
    );
    expect(detail.data.session.readOnlyReason).toBe('WORKSPACE_MISSING');
  }, 60_000);
});
