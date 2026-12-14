import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  AGENT_API_BASE,
  CREATE_KEY,
  CREATE_WORKSPACE,
  SESSION_FILE_CONTENT,
  SESSION_REVIEWS,
  SUBMIT_REVIEW,
  closeSession,
  getReviewDetail,
  gql,
  internalApi,
  listReviews,
  openFakeController,
  openUserStream,
  respondFileReads,
  seedSessionWithReviews,
  sleep,
  startSessionWithRelay,
  submitReview,
  triggerReview,
  waitForPendingReview,
  withDb,
} from './review-draft-persistence-support.js';

/**
 * API-RVDP1~15：Review 草稿持久化（#757）后端消费面回归契约。
 *
 * 本需求后端零改动（零 schema / 零模型 / 零迁移），本套件守住前端新面板依赖的读取、
 * 过滤、排序、提交、归属与零契约变更语义。见
 * `docs/engineering/plan/20261214-feat-review-draft-persistence-api-spec.md`。
 *
 * 执行纪律：串行（vitest `fileParallelism: false`）、不 skip、错误文案逐字断言；
 * `INTERNAL_API_TOKEN` / `MONGODB_URI` 缺失时 beforeAll 显式失败。
 */

const TERMINAL_STATUSES = ['APPROVED', 'REJECTED', 'COMMENTED', 'CANCELLED'] as const;

const CODE_ANCHOR = { kind: 'code', filePath: 'rvdp-code.ts', startLine: 3, endLine: 5 };
const MARKDOWN_ANCHOR = {
  kind: 'markdown',
  text: '选中的片段',
  startOffset: 10,
  endOffset: 16,
};
const HTML_ANCHOR = { kind: 'html', selector: '#app > main:nth-of-type(1)', innerHtml: '<p>x</p>' };

function reviewComment(id: string, anchor: Record<string, unknown>, body: string) {
  return { id, anchor, body, createdAt: '2026-12-14T00:00:00.000Z' };
}

function assertDescending(values: string[], label: string): void {
  const sorted = [...values].sort((a, b) => String(b).localeCompare(String(a)));
  expect(values, `${label} 必须倒序`).toEqual(sorted);
}

describe('Review 草稿持久化消费面回归 (API-RVDP1~15)', () => {
  let userA: FrontUser;
  let userB: FrontUser;
  let controllerId = '';
  let workspaceId = '';
  let workspacePath = '';
  let sessionId = '';
  let socket: ClientSocket | undefined;

  beforeAll(async () => {
    if (!process.env.INTERNAL_API_TOKEN) {
      throw new Error('INTERNAL_API_TOKEN is required for API-RVDP（createFrontUser 开户）');
    }
    if (!process.env.MONGODB_URI) {
      throw new Error('MONGODB_URI is required for API-RVDP（seed / DB 断言）');
    }

    userA = await createFrontUser(`rvdpu-${Date.now()}`);
    userB = await createFrontUser(`rvdpo-${Date.now()}`);

    const keyRes = await gql(
      CREATE_KEY,
      { input: { name: `rvdp-key-${Date.now()}`, type: 'local' } },
      userA.token,
    );
    const keyJson = keyRes.json;
    if (!keyJson.data?.createControllerKey?.rawKey) {
      throw new Error(`createControllerKey failed: ${JSON.stringify(keyJson.errors ?? keyJson)}`);
    }
    const rawKey = keyJson.data.createControllerKey.rawKey as string;

    const fake = await openFakeController(rawKey);
    socket = fake.socket;
    controllerId = fake.controllerId;

    workspacePath = `/tmp/rvdp-ws-${Date.now()}`;
    const wsRes = await gql(
      CREATE_WORKSPACE,
      { input: { controllerId, path: workspacePath } },
      userA.token,
    );
    if (!wsRes.json.data?.createWorkspace) {
      throw new Error(`createWorkspace failed: ${JSON.stringify(wsRes.json.errors ?? wsRes.json)}`);
    }
    workspaceId = wsRes.json.data.createWorkspace.id as string;

    sessionId = await startSessionWithRelay(socket, controllerId, workspaceId, userA.token);
  }, 180_000);

  afterAll(async () => {
    socket?.close();
    if (mongoose.connection.readyState !== 0) await mongoose.disconnect();
  });

  async function createPendingReview(file: string, summary = `review ${file}`) {
    triggerReview(socket!, sessionId, userA.token, [file], summary);
    return waitForPendingReview(userA.token, sessionId, file);
  }

  async function createSession(workspace = workspaceId): Promise<string> {
    return startSessionWithRelay(socket!, controllerId, workspace, userA.token);
  }

  // ---------------------------------------------------------------- 详情读取

  it('API-RVDP1 三锚点批注原样回读', async () => {
    const files = ['rvdp-code.ts', 'rvdp-md.md', 'rvdp-html.html', 'rvdp-empty.ts'];
    triggerReview(socket!, sessionId, userA.token, files, '三锚点回读');
    const pending = await waitForPendingReview(userA.token, sessionId, 'rvdp-code.ts');
    expect(pending.files).toEqual(files);

    const fileReviews = {
      'rvdp-code.ts': [reviewComment('rvdp-c1', CODE_ANCHOR, 'code note')],
      'rvdp-md.md': [reviewComment('rvdp-c2', MARKDOWN_ANCHOR, 'markdown note')],
      'rvdp-html.html': [reviewComment('rvdp-c3', HTML_ANCHOR, 'html note')],
      'rvdp-empty.ts': [],
    };

    const res = await submitReview(userA.token, pending.id, {
      fileReviews,
      comment: '  整体 OK  ',
      status: 'approve',
    });
    expect(res.json.errors).toBeUndefined();
    const review = res.json.data!.submitSessionReview as Record<string, any>;
    expect(review.status).toBe('APPROVED');
    expect(review.resolvedAt).toBeTruthy();
    expect(Object.keys(review.fileReviews).sort()).toEqual([...files].sort());
    expect(review.fileReviews).toEqual(fileReviews);
    expect(review.fileReviews['rvdp-code.ts'][0].anchor).toEqual(CODE_ANCHOR);
    expect(review.fileReviews['rvdp-md.md'][0].anchor).toEqual(MARKDOWN_ANCHOR);
    expect(review.fileReviews['rvdp-html.html'][0].anchor).toEqual(HTML_ANCHOR);
    expect(review.comment).toBe('  整体 OK  ');

    const detail = await getReviewDetail(userA.token, pending.id);
    expect(detail.json.errors).toBeUndefined();
    const snapshot = detail.json.data!.sessionReview as Record<string, any>;
    expect(snapshot.status).toBe('APPROVED');
    expect(snapshot.resolvedAt).toBeTruthy();
    expect(snapshot.id).toBe(pending.id);
    expect(snapshot.sessionId).toBe(sessionId);
    expect(snapshot.files).toEqual(files);
    expect(snapshot.fileReviews).toEqual(fileReviews);
    expect(snapshot.comment).toBe('  整体 OK  ');
  }, 60_000);

  it('API-RVDP2 PENDING 详情：fileReviews 与 comment 为空', async () => {
    const files = ['rvdp-pending-a.ts', 'rvdp-pending-b.ts'];
    triggerReview(socket!, sessionId, userA.token, files, 'pending detail');
    const pending = await waitForPendingReview(userA.token, sessionId, 'rvdp-pending-a.ts');

    const detail = await getReviewDetail(userA.token, pending.id);
    expect(detail.json.errors).toBeUndefined();
    const snapshot = detail.json.data!.sessionReview as Record<string, any>;
    expect(snapshot.status).toBe('PENDING');
    expect(snapshot.fileReviews).toBeNull();
    expect(snapshot.comment).toBeNull();
    expect(snapshot.cancelReason).toBeNull();
    expect(snapshot.resolvedAt).toBeNull();
    expect(snapshot.files).toEqual(files);
  }, 60_000);

  // ---------------------------------------------------------------- 提交与幂等

  it('API-RVDP3 三动作提交与终态快照', async () => {
    const cases = [
      { action: 'approve' as const, expected: 'APPROVED', file: 'rvdp-act-approve.ts' },
      { action: 'reject' as const, expected: 'REJECTED', file: 'rvdp-act-reject.ts' },
      { action: 'comment' as const, expected: 'COMMENTED', file: 'rvdp-act-comment.ts' },
    ];

    for (const item of cases) {
      const pending = await createPendingReview(item.file, `action ${item.action}`);
      const fileReviews = {
        [item.file]: [reviewComment(`rvdp-${item.action}`, { kind: 'code', filePath: item.file, startLine: 1, endLine: 2 }, `${item.action} body`)],
      };
      const comment = `${item.action} 总体意见`;

      const res = await submitReview(userA.token, pending.id, {
        fileReviews,
        comment,
        status: item.action,
      });
      expect(res.json.errors, JSON.stringify(res.json.errors)).toBeUndefined();
      const review = res.json.data!.submitSessionReview as Record<string, any>;
      expect(review.status).toBe(item.expected);
      expect(review.resolvedAt).toBeTruthy();
      expect(review.fileReviews).toEqual(fileReviews);
      expect(review.comment).toBe(comment);

      const detail = await getReviewDetail(userA.token, pending.id);
      expect(detail.json.data!.sessionReview).toMatchObject({
        id: pending.id,
        status: item.expected,
        fileReviews,
        comment,
      });
      expect(detail.json.data!.sessionReview.resolvedAt).toBe(review.resolvedAt);
    }
  }, 90_000);

  it('API-RVDP4 空载荷与空总体意见合法', async () => {
    const pending = await createPendingReview('rvdp-empty-payload.ts', 'empty payload');
    const res = await submitReview(userA.token, pending.id, {
      fileReviews: {},
      comment: null,
      status: 'comment',
    });
    expect(res.json.errors).toBeUndefined();
    const review = res.json.data!.submitSessionReview as Record<string, any>;
    expect(review.fileReviews).toEqual({});
    expect(review.comment).toBeNull();
    expect(review.status).toBe('COMMENTED');
  }, 60_000);

  it('API-RVDP5 重复提交逐字错误且终态不被改写', async () => {
    const pending = await createPendingReview('rvdp-duplicate.ts', 'duplicate submit');
    const first = await submitReview(userA.token, pending.id, {
      fileReviews: {
        'rvdp-duplicate.ts': [
          reviewComment('rvdp-dup', { kind: 'code', filePath: 'rvdp-duplicate.ts', startLine: 1, endLine: 1 }, 'first'),
        ],
      },
      comment: 'first comment',
      status: 'approve',
    });
    expect(first.json.errors).toBeUndefined();
    const firstReview = first.json.data!.submitSessionReview as Record<string, any>;

    const second = await submitReview(userA.token, pending.id, {
      fileReviews: {},
      comment: 'second comment',
      status: 'reject',
    });
    expect(second.json.errors?.[0]?.message).toBe('Review not found or already resolved');

    const doc = await withDb((db) =>
      db.collection('sessionreviews').findOne({ _id: new mongoose.Types.ObjectId(pending.id) }),
    );
    expect(doc!.status).toBe('APPROVED');
    expect(doc!.fileReviews).toEqual(firstReview.fileReviews);
    expect(doc!.comment).toBe('first comment');
    expect(new Date(doc!.resolvedAt as Date).toISOString()).toBe(firstReview.resolvedAt);
  }, 60_000);

  // ---------------------------------------------------------------- 会话维度列表

  it('API-RVDP6 待审分区：statuses:[PENDING] + sessionId 仅本会话', async () => {
    const sessionS6 = await createSession();
    const sessionS2 = await createSession();

    for (const file of ['rvdp-s6-a.ts', 'rvdp-s6-b.ts', 'rvdp-s6-c.ts']) {
      triggerReview(socket!, sessionS6, userA.token, [file], `s6 ${file}`);
    }
    for (const file of ['rvdp-s6-a.ts', 'rvdp-s6-b.ts', 'rvdp-s6-c.ts']) {
      await waitForPendingReview(userA.token, sessionS6, file);
    }
    triggerReview(socket!, sessionS2, userA.token, ['rvdp-s2-only.ts'], 's2 only');
    const s2Review = await waitForPendingReview(userA.token, sessionS2, 'rvdp-s2-only.ts');

    const list = await listReviews(userA.token, { statuses: ['PENDING'], sessionId: sessionS6 });
    expect(list).toHaveLength(3);
    expect(list.every((review) => review.status === 'PENDING')).toBe(true);
    expect(list.every((review) => review.sessionId === sessionS6)).toBe(true);
    expect(list.some((review) => review.id === s2Review.id)).toBe(false);
    assertDescending(
      list.map((review) => String(review.createdAt)),
      'PENDING createdAt',
    );
  }, 120_000);

  it('API-RVDP7 历史分区：四终态 + sessionId 与 resolvedAt 倒序', async () => {
    const sessionS7 = await createSession();
    const actions = [
      { file: 'rvdp-s7-approve.ts', action: 'approve' as const },
      { file: 'rvdp-s7-reject.ts', action: 'reject' as const },
      { file: 'rvdp-s7-comment.ts', action: 'comment' as const },
    ];
    for (const item of actions) {
      const pending = await (async () => {
        triggerReview(socket!, sessionS7, userA.token, [item.file], item.file);
        return waitForPendingReview(userA.token, sessionS7, item.file);
      })();
      const res = await submitReview(userA.token, pending.id, {
        fileReviews: {},
        comment: `${item.action} comment`,
        status: item.action,
      });
      expect(res.json.errors).toBeUndefined();
      await sleep(20);
    }

    let cancelledId = '';
    await withDb(async (db) => {
      [cancelledId] = await seedSessionWithReviews(db, {
        userId: userA.userId,
        tenantId: userA.tenantId,
        sessionId: sessionS7,
        controllerId,
        specs: [
          {
            path: 'rvdp-s7-cancelled.ts',
            status: 'CANCELLED',
            cancelReason: 'session_closed',
            // 未来偏移放宽到 60s：提交路径的 resolvedAt 取 now，避免高负载下抖动打乱倒序断言。
            resolvedAt: new Date(Date.now() + 60_000),
            fileReviews: null,
          },
        ],
      });
    });

    const list = await listReviews(userA.token, {
      statuses: [...TERMINAL_STATUSES],
      sessionId: sessionS7,
    });
    expect(list).toHaveLength(4);
    expect(new Set(list.map((review) => review.status))).toEqual(new Set(TERMINAL_STATUSES));
    expect(list.some((review) => review.status === 'PENDING')).toBe(false);
    expect(list.map((review) => review.status)).toEqual([
      'CANCELLED',
      'COMMENTED',
      'REJECTED',
      'APPROVED',
    ]);
    assertDescending(
      list.map((review) => String(review.resolvedAt)),
      '终态 resolvedAt',
    );

    const cancelled = list.find((review) => review.id === cancelledId)!;
    expect(cancelled).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });
    expect(cancelled.resolvedAt).toBeTruthy();
    expect(list.filter((review) => review.id !== cancelledId).every((review) => review.cancelReason === null)).toBe(true);
  }, 120_000);

  it('API-RVDP8 status 与 statuses 互斥逐字报错；statuses:[] 等价无过滤（默认 20 上限）', async () => {
    const conflict = await gql(
      SESSION_REVIEWS,
      { status: 'PENDING', statuses: ['APPROVED'], sessionId },
      userA.token,
    );
    expect(conflict.json.errors?.[0]?.message).toBe('Provide either status or statuses, not both');
    expect(conflict.json.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');

    // 独立会话造 25 条终态：无过滤 / statuses:[] 都必须收敛到默认 20 上限（不吃 statuses 的 50 上限）。
    const sessionS8 = await createSession();
    const now = Date.now();
    await withDb(async (db) => {
      await seedSessionWithReviews(db, {
        userId: userA.userId,
        tenantId: userA.tenantId,
        sessionId: sessionS8,
        controllerId,
        specs: Array.from({ length: 25 }, (_, index) => ({
          path: `rvdp-s8-${index}.ts`,
          status: 'APPROVED',
          createdAt: new Date(now - (index + 1) * 1000),
          resolvedAt: new Date(now - (index + 1) * 1000),
        })),
      });
    });

    const empty = await listReviews(userA.token, { statuses: [], sessionId: sessionS8 });
    const noArg = await listReviews(userA.token, { sessionId: sessionS8 });
    expect(empty).toHaveLength(20);
    expect(noArg).toHaveLength(20);
    expect(empty.map((review) => review.id)).toEqual(noArg.map((review) => review.id));
    expect(new Set(empty.map((review) => review.id)).size).toBe(20);
    assertDescending(
      empty.map((review) => String(review.resolvedAt)),
      '默认上限 resolvedAt',
    );
  }, 90_000);

  it('API-RVDP9 上限口径：statuses 50 / 无过滤 20，且 PENDING 在前', async () => {
    const sessionS9 = await createSession();
    const now = Date.now();
    await withDb(async (db) => {
      await seedSessionWithReviews(db, {
        userId: userA.userId,
        tenantId: userA.tenantId,
        sessionId: sessionS9,
        controllerId,
        specs: Array.from({ length: 55 }, (_, index) => ({
          path: `rvdp-bulk-${index}.ts`,
          status: 'APPROVED',
          createdAt: new Date(now - (index + 1) * 1000),
          resolvedAt: new Date(now - (index + 1) * 1000),
        })),
      });
      await seedSessionWithReviews(db, {
        userId: userA.userId,
        tenantId: userA.tenantId,
        sessionId: sessionS9,
        controllerId,
        specs: Array.from({ length: 25 }, (_, index) => ({
          path: `rvdp-mixed-${index}.ts`,
          status: index % 2 === 0 ? 'PENDING' : 'REJECTED',
          // 必须晚于全部终态，适配 service 的 limit * 2 = 40 候选窗口
          createdAt: new Date(now + (index + 1) * 1000),
          resolvedAt: index % 2 === 0 ? null : new Date(now + (index + 1) * 1000),
        })),
      });
    });

    const capped = await listReviews(userA.token, {
      statuses: [...TERMINAL_STATUSES],
      sessionId: sessionS9,
    });
    expect(capped).toHaveLength(50);

    const plain = await listReviews(userA.token, { sessionId: sessionS9 });
    expect(plain).toHaveLength(20);
    const pending = plain.filter((review) => review.status === 'PENDING');
    expect(pending).toHaveLength(13);
    expect(plain.slice(0, 13).every((review) => review.status === 'PENDING')).toBe(true);
    assertDescending(
      pending.map((review) => String(review.createdAt)),
      'PENDING createdAt',
    );
    expect(new Set(plain.map((review) => review.id)).size).toBe(plain.length);
  }, 120_000);

  // ---------------------------------------------------------------- 鉴权、归属与文件读取

  it('API-RVDP10a 独立个人租户：跨用户不可见 / 不可提交且不误伤归属人', async () => {
    // 用例内新建 PENDING 评审：让「归属拦截」可独立于 CAS 终态命中（已 APPROVED 的评审
    // 被拒可能仅由状态解释），并保留「归属人随后仍可提交」的正控制。
    const pending = await createPendingReview('rvdp-owner-guard.ts', 'owner guard');

    const list = await listReviews(userB.token, { sessionId });
    expect(list).toEqual([]);
    expect(list.some((review) => review.id === pending.id)).toBe(false);

    const detail = await getReviewDetail(userB.token, pending.id);
    expect(detail.json.data?.sessionReview).toBeNull();

    const submit = await submitReview(userB.token, pending.id, {
      fileReviews: {},
      comment: 'hijack',
      status: 'reject',
    });
    expect(submit.json.errors?.[0]?.message).toBe('Review not found or already resolved');

    // 负控制后确认：越权提交未改写终态（仍 PENDING），且归属人 A 仍可正常提交。
    const afterHijack = await getReviewDetail(userA.token, pending.id);
    expect(afterHijack.json.data!.sessionReview.status).toBe('PENDING');

    const ownerSubmit = await submitReview(userA.token, pending.id, {
      fileReviews: {},
      comment: 'owner ok',
      status: 'approve',
    });
    expect(ownerSubmit.json.errors).toBeUndefined();
    expect(ownerSubmit.json.data!.submitSessionReview.status).toBe('APPROVED');
  }, 90_000);

  it('API-RVDP10b 同团队租户 + x-workspace-id：同租户跨用户隔离', async () => {
    const team = await internalApi('/internal/tenants', 'POST', {
      name: `rvdp-team-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    });
    expect(team.status, JSON.stringify(team.body)).toBe(201);
    const teamId = team.body.tenant.id as string;
    const teamGlobalId = team.body.globalWorkspace.id as string;

    for (const member of [userA.username, userB.username]) {
      const added = await internalApi(`/internal/tenants/${teamId}/members`, 'POST', {
        username: member,
        role: 'admin',
      });
      expect([200, 201], JSON.stringify(added.body)).toContain(added.status);
    }

    let teamReviewId = '';
    await withDb(async (db) => {
      [teamReviewId] = await seedSessionWithReviews(db, {
        userId: userA.userId,
        tenantId: teamId,
        sessionId,
        controllerId,
        specs: [{ path: 'rvdp-team.ts', status: 'PENDING', createdAt: new Date() }],
      });
    });

    // 正控制：归属人 A 在团队工作区上下文可见
    const aList = await listReviews(userA.token, {}, teamGlobalId);
    expect(aList.some((review) => review.id === teamReviewId)).toBe(true);

    // 同租户成员 B 不可见 / 详情 null / 提交被拒
    const bList = await listReviews(userB.token, {}, teamGlobalId);
    expect(bList.some((review) => review.id === teamReviewId)).toBe(false);
    const bDetail = await getReviewDetail(userB.token, teamReviewId, teamGlobalId);
    expect(bDetail.json.data?.sessionReview).toBeNull();
    const bSubmit = await submitReview(
      userB.token,
      teamReviewId,
      { fileReviews: {}, comment: 'hijack', status: 'approve' },
      teamGlobalId,
    );
    expect(bSubmit.json.errors?.[0]?.message).toBe('Review not found or already resolved');

    // 归属用户 A 仍可正常提交（未误伤）
    const aSubmit = await submitReview(
      userA.token,
      teamReviewId,
      { fileReviews: {}, comment: 'ok', status: 'approve' },
      teamGlobalId,
    );
    expect(aSubmit.json.errors).toBeUndefined();
    expect(aSubmit.json.data!.submitSessionReview.status).toBe('APPROVED');
  }, 90_000);

  it('API-RVDP11 未认证：详情 / 列表 / 提交统一 Not authenticated', async () => {
    // 用例内自建评审，避免依赖前序用例产生的 id（用例数据独立）。
    const pending = await createPendingReview('rvdp-unauth.ts', 'unauth');

    const detail = await getReviewDetail(undefined, pending.id);
    expect(detail.json.errors?.[0]?.message).toBe('Not authenticated');

    const list = await gql(SESSION_REVIEWS, { sessionId });
    expect(list.json.errors?.[0]?.message).toBe('Not authenticated');

    const submit = await gql(SUBMIT_REVIEW, {
      id: pending.id,
      input: { fileReviews: {}, status: 'comment' },
    });
    expect(submit.json.errors?.[0]?.message).toBe('Not authenticated');

    // 未认证请求不得改动状态：归属人仍可正常提交。
    const ownerSubmit = await submitReview(userA.token, pending.id, {
      fileReviews: {},
      comment: null,
      status: 'comment',
    });
    expect(ownerSubmit.json.errors).toBeUndefined();
    expect(ownerSubmit.json.data!.submitSessionReview.status).toBe('COMMENTED');
  }, 90_000);

  it('API-RVDP12 文件内容读取：会话归属与只读会话', async () => {
    const absolutePath = `${workspacePath}/rvdp-file.ts`;
    respondFileReads(socket!, { [absolutePath]: 'line1\nline2\n' });

    const sessionS12 = await createSession();
    const close = await closeSession(userA.token, sessionS12);
    expect(close.json.errors).toBeUndefined();

    const read = await gql(
      SESSION_FILE_CONTENT,
      { sessionId: sessionS12, path: 'rvdp-file.ts' },
      userA.token,
    );
    expect(read.json.errors, JSON.stringify(read.json.errors)).toBeUndefined();
    expect(read.json.data!.sessionFileContent).toEqual({
      path: 'rvdp-file.ts',
      content: 'line1\nline2\n',
      truncated: false,
      sizeBytes: 12,
    });

    const otherRead = await gql(
      SESSION_FILE_CONTENT,
      { sessionId: sessionS12, path: 'rvdp-file.ts' },
      userB.token,
    );
    expect(otherRead.json.errors?.[0]?.message).toBe('Session not found');

    const escape = await gql(
      SESSION_FILE_CONTENT,
      { sessionId: sessionS12, path: '../../etc/passwd' },
      userA.token,
    );
    expect(escape.json.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
  }, 90_000);

  // ---------------------------------------------------------------- 终态只读快照与实时载荷

  it('API-RVDP13 取消态只读快照', async () => {
    let cancelledId = '';
    await withDb(async (db) => {
      [cancelledId] = await seedSessionWithReviews(db, {
        userId: userA.userId,
        tenantId: userA.tenantId,
        sessionId,
        controllerId,
        specs: [
          {
            path: 'rvdp-cancelled.ts',
            status: 'CANCELLED',
            cancelReason: 'session_closed',
            resolvedAt: new Date(),
            fileReviews: null,
          },
        ],
      });
    });

    const detail = await getReviewDetail(userA.token, cancelledId);
    expect(detail.json.errors).toBeUndefined();
    const snapshot = detail.json.data!.sessionReview as Record<string, any>;
    expect(snapshot.status).toBe('CANCELLED');
    expect(snapshot.fileReviews).toBeNull();
    expect(snapshot.cancelReason).toBe('session_closed');
    expect(snapshot.resolvedAt).toBeTruthy();

    const submit = await submitReview(userA.token, cancelledId, {
      fileReviews: {},
      comment: null,
      status: 'comment',
    });
    expect(submit.json.errors?.[0]?.message).toBe('Review not found or already resolved');
  }, 60_000);

  it('API-RVDP14 SSE 载荷字段驱动入口计数与终态切换', async () => {
    const ownerStream = await openUserStream(AGENT_API_BASE, userA.token);
    const otherStream = await openUserStream(AGENT_API_BASE, userB.token);
    try {
      triggerReview(socket!, sessionId, userA.token, ['rvdp-sse.ts'], 'sse review');
      const requested = await ownerStream.next(
        (event) =>
          event.type === 'session_review_requested' &&
          ((event.data?.review as Record<string, any>)?.files as string[] | undefined)?.includes(
            'rvdp-sse.ts',
          ) === true,
        15_000,
      );
      const requestedReview = requested.data?.review as Record<string, any>;
      expect(requestedReview).toMatchObject({ status: 'PENDING', sessionId, files: ['rvdp-sse.ts'] });
      expect(typeof requestedReview.id).toBe('string');

      const submit = await submitReview(userA.token, requestedReview.id, {
        fileReviews: {},
        comment: 'sse ok',
        status: 'approve',
      });
      expect(submit.json.errors).toBeUndefined();

      const updated = await ownerStream.next(
        (event) =>
          event.type === 'session_review_updated' &&
          (event.data?.review as Record<string, any>)?.id === requestedReview.id,
        15_000,
      );
      expect(updated.data?.review).toMatchObject({
        id: requestedReview.id,
        status: 'APPROVED',
        sessionId,
      });

      await expect(
        otherStream.next(
          (event) =>
            (event.type === 'session_review_requested' ||
              event.type === 'session_review_updated') &&
            (event.data?.review as Record<string, any>)?.id === requestedReview.id,
          800,
        ),
      ).rejects.toThrow();
    } finally {
      ownerStream.close();
      otherStream.close();
    }
  }, 90_000);

  it('API-RVDP15 零契约变更回归', async () => {
    const candidates = [
      resolve(process.cwd(), '../../contracts/agent-session.graphql'),
      resolve(process.cwd(), 'contracts/agent-session.graphql'),
    ];
    const contractPath = candidates.find((candidate) => existsSync(candidate));
    if (!contractPath) throw new Error(`contracts/agent-session.graphql not found: ${candidates.join(', ')}`);
    // 注释里含 `{ ... }`（如 JSON 形状说明），先剥离行注释再按类型块解析，避免非贪婪匹配截断。
    const contract = readFileSync(contractPath, 'utf8').replace(/^\s*#.*$/gm, '');

    const fieldNames = (block: string): string[] =>
      block
        .split('\n')
        .map((line) => /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(line)?.[1])
        .filter((name): name is string => Boolean(name));

    const typeMatch = /type\s+SessionReview\s*\{([\s\S]*?)\}/.exec(contract);
    expect(typeMatch, 'type SessionReview 必须存在').toBeTruthy();
    expect(fieldNames(typeMatch![1]).sort()).toEqual(
      [
        'id',
        'sessionId',
        'files',
        'sessionTitle',
        'status',
        'fileReviews',
        'comment',
        'cancelReason',
        'createdAt',
        'resolvedAt',
        // #759（评审背景透传）已在 main 增加 summary；本需求（#757）未新增字段，
        // 此处按当前契约全集钉住字段集合，防止后续误增/误删。
        'summary',
      ].sort(),
    );

    const queryArgsMatch = /sessionReviews\s*\(([^)]*)\)\s*:/.exec(contract);
    expect(queryArgsMatch, 'Query.sessionReviews 必须存在').toBeTruthy();
    const argNames = queryArgsMatch![1]
      .split(',')
      .map((arg) => arg.trim().split(':')[0]!.trim())
      .filter(Boolean)
      .sort();
    expect(argNames).toEqual(['sessionId', 'status', 'statuses']);

    const inputMatch = /input\s+SubmitSessionReviewInput\s*\{([\s\S]*?)\}/.exec(contract);
    expect(inputMatch, 'input SubmitSessionReviewInput 必须存在').toBeTruthy();
    expect(fieldNames(inputMatch![1]).sort()).toEqual(['comment', 'fileReviews', 'status']);
  });
});
