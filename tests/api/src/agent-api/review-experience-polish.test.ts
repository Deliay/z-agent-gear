import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  CANCEL_CAS_MESSAGE,
  cancelReview,
  closeDb,
  closeSession,
  createProjectFixture,
  createTeamWithMembers,
  callReviewTool,
  hasDb,
  isStillPending,
  openStream,
  parseToolResult,
  queryHomeReviews,
  queryReview,
  queryReviews,
  readReviewDoc,
  seedReviewDoc,
  sleep,
  submitReview,
  triggerReview,
  waitForPendingByFile,
  waitForReview,
  type ProjectFixture,
} from './review-experience-polish-support.js';

/**
 * API-RXP1~18：Review 背景 `summary` 全链路、用户取消（PENDING→CANCELLED/user_cancelled）、
 * 终态竞争、鉴权/租户隔离、历史行与 20 条上限兼容。
 *
 * 每个用例独立用户 + fake controller + 会话；仅竞争用例内部多步承接。
 * 断言口径见 docs/engineering/plan/20261214-feat-review-experience-polish-api-spec.md。
 */

function reviewOf(event: { data?: Record<string, unknown> }): Record<string, any> {
  return event.data?.review as Record<string, any>;
}

async function withFixture(
  tag: string,
  fn: (fixture: ProjectFixture) => Promise<void>,
): Promise<void> {
  const fixture = await createProjectFixture(tag);
  try {
    await fn(fixture);
  } finally {
    fixture.close();
  }
}

afterAll(async () => {
  await closeDb();
});

describe('API-RXP summary 全链路（API-RXP1~5）', () => {
  it(
    'API-RXP1 MCP 创建携带 summary：SSE → 查询 → DB 逐字一致',
    async () => {
      await withFixture('rxp1', async (fixture) => {
        const summary = '本次修改了鉴权中间件与错误码，请重点看 token 刷新路径';
        const stream = await openStream(fixture.user.token);
        try {
          triggerReview(fixture, { files: ['src/a.ts', 'README.md'], summary });
          const event = await stream.next(
            (item) =>
              item.type === 'session_review_requested' &&
              (item.data?.review as Record<string, any> | undefined)?.sessionId === fixture.sessionId &&
              ((item.data?.review as Record<string, any>)?.files as string[] | undefined)?.includes(
                'src/a.ts',
              ) === true,
            15_000,
          );
          const review = reviewOf(event);
          expect(review).toMatchObject({
            sessionId: fixture.sessionId,
            status: 'PENDING',
            summary,
          });
          expect(review.files).toEqual(['src/a.ts', 'README.md']);
          expect(typeof review.id).toBe('string');

          const detail = await waitForReview(
            () => queryReview(fixture.user.token, review.id),
            15_000,
            'review detail',
          );
          expect(detail.summary).toBe(summary);

          if (hasDb()) {
            const doc = await readReviewDoc(review.id);
            expect(doc?.summary).toBe(summary);
          }

          await cancelReview(fixture.user.token, review.id);
        } finally {
          stream.close();
        }
      });
    },
    60_000,
  );

  it(
    'API-RXP2 列表 / 首页透传 summary，sessionTitle 仍派生',
    async () => {
      await withFixture('rxp2', async (fixture) => {
        const summary = '列表与首页都应透传的评审背景';
        triggerReview(fixture, { files: ['src/list.ts'], summary });
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/list.ts');

        const list = await queryReviews(fixture.user.token, {
          status: 'PENDING',
          sessionId: fixture.sessionId,
        });
        const row = list.find((item) => item.id === pending.id);
        expect(row?.summary).toBe(summary);
        expect(typeof row?.sessionTitle === 'string' || row?.sessionTitle === null).toBe(true);

        const home = await queryHomeReviews(fixture.user.token);
        const homeRow = home.find((item) => item.id === pending.id);
        expect(homeRow?.summary).toBe(summary);

        const firstPendingIndex = home.findIndex((item) => item.status === 'PENDING');
        const firstResolvedIndex = home.findIndex((item) => item.status !== 'PENDING');
        if (firstPendingIndex >= 0 && firstResolvedIndex >= 0) {
          expect(firstPendingIndex).toBeLessThan(firstResolvedIndex);
        }

        await cancelReview(fixture.user.token, pending.id);
      });
    },
    60_000,
  );

  it(
    'API-RXP3 纯空白 / 空串 / 省略 summary：查询与 SSE 均为 null',
    async () => {
      await withFixture('rxp3', async (fixture) => {
        const cases: Array<{ file: string; args: Record<string, unknown> }> = [
          { file: 'blank-space.ts', args: { files: ['blank-space.ts'], summary: '   ' } },
          { file: 'blank-empty.ts', args: { files: ['blank-empty.ts'], summary: '' } },
          { file: 'blank-missing.ts', args: { files: ['blank-missing.ts'] } },
        ];
        const stream = await openStream(fixture.user.token);
        const created: string[] = [];
        try {
          for (const item of cases) {
            triggerReview(fixture, item.args);
            const event = await stream.next(
              (evt) =>
                evt.type === 'session_review_requested' &&
                ((evt.data?.review as Record<string, any> | undefined)?.files as string[] | undefined)?.includes(
                  item.file,
                ) === true,
              15_000,
            );
            expect(reviewOf(event).summary).toBeNull();
            created.push(reviewOf(event).id);
          }

          const list = await queryReviews(fixture.user.token, {
            statuses: ['PENDING'],
            sessionId: fixture.sessionId,
          });
          const mine = list.filter((row) => created.includes(row.id));
          expect(mine).toHaveLength(3);
          expect(mine.every((row) => row.summary === null)).toBe(true);
          if (hasDb()) {
            for (const id of created) {
              const doc = await readReviewDoc(id);
              // DB 保留原文（不 trim 改写展示内容）；对外映射必须归一为 null。
              expect(String(doc?.summary ?? '').trim()).toBe('');
            }
          }
        } finally {
          for (const id of created) {
            await cancelReview(fixture.user.token, id).catch(() => null);
          }
          stream.close();
        }
      });
    },
    90_000,
  );

  it.skipIf(!process.env.MONGODB_URI)(
    'API-RXP4 历史行缺 summary：查询返回 null 且不报错（需 MONGODB_URI）',
    async () => {
      await withFixture('rxp4', async (fixture) => {
        const id = await seedReviewDoc({
          userId: fixture.user.userId,
          tenantId: fixture.user.tenantId,
          sessionId: fixture.sessionId,
          controllerId: fixture.controllerId,
          files: [{ path: 'legacy.ts', absPath: `${fixture.workspaceId}/legacy.ts` }],
          status: 'PENDING',
        });

        const detail = await queryReview(fixture.user.token, id);
        expect(detail).toMatchObject({
          id,
          sessionId: fixture.sessionId,
          status: 'PENDING',
          summary: null,
        });
        expect(detail.files).toEqual(['legacy.ts']);
      });
    },
    60_000,
  );

  it(
    'API-RXP5 终态 SSE 携带 summary 原值与提交结果',
    async () => {
      await withFixture('rxp5', async (fixture) => {
        const summary = '终态事件也要保留背景';
        triggerReview(fixture, { files: ['src/terminal.ts'], summary });
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/terminal.ts');
        await sleep(400);

        const stream = await openStream(fixture.user.token);
        try {
          const submit = await submitReview(fixture.user.token, pending.id, 'approve', 'ok');
          expect(submit.errors).toBeUndefined();
          expect(submit.data.submitSessionReview.status).toBe('APPROVED');

          const updated = await stream.next(
            (evt) =>
              evt.type === 'session_review_updated' &&
              (evt.data?.review as Record<string, any> | undefined)?.id === pending.id,
            15_000,
          );
          const review = reviewOf(updated);
          expect(review).toMatchObject({
            id: pending.id,
            status: 'APPROVED',
            summary,
            comment: 'ok',
          });
          expect(review.resolvedAt).toBeTruthy();

          if (hasDb()) {
            const doc = await readReviewDoc(pending.id);
            expect(doc).toMatchObject({ status: 'APPROVED', summary, comment: 'ok' });
            expect(doc?.resolvedAt).toBeInstanceOf(Date);
          }
        } finally {
          stream.close();
        }
      });
    },
    60_000,
  );
});

describe('API-RXP 用户取消与终态竞争（API-RXP6~11）', () => {
  it(
    'API-RXP6 取消成功：mutation / SSE / DB / MCP 回执一致',
    async () => {
      await withFixture('rxp6', async (fixture) => {
        const toolPromise = callReviewTool(fixture, { files: ['src/cancel.ts'] }, 30_000);
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/cancel.ts');
        await sleep(400);
        expect(await isStillPending(toolPromise)).toBe(true);

        const stream = await openStream(fixture.user.token);
        try {
          const cancelled = await cancelReview(fixture.user.token, pending.id);
          expect(cancelled.errors).toBeUndefined();
          expect(cancelled.data.cancelSessionReview).toMatchObject({
            id: pending.id,
            status: 'CANCELLED',
            cancelReason: 'user_cancelled',
            fileReviews: null,
          });
          expect(cancelled.data.cancelSessionReview.resolvedAt).toBeTruthy();

          const updated = await stream.next(
            (evt) =>
              evt.type === 'session_review_updated' &&
              (evt.data?.review as Record<string, any> | undefined)?.id === pending.id,
            15_000,
          );
          expect(reviewOf(updated)).toMatchObject({
            id: pending.id,
            status: 'CANCELLED',
            cancelReason: 'user_cancelled',
          });

          if (hasDb()) {
            const doc = await readReviewDoc(pending.id);
            expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'user_cancelled' });
            expect(doc?.resolvedAt).toBeInstanceOf(Date);
          }

          const tool = await toolPromise;
          const { isError, data } = parseToolResult(tool.body);
          expect(isError).toBe(false);
          expect(data).toEqual({ cancelled: true, reason: 'user_cancelled' });
        } finally {
          stream.close();
        }
      });
    },
    90_000,
  );

  it(
    'API-RXP7 重复取消：统一文案且 resolvedAt 不变',
    async () => {
      await withFixture('rxp7', async (fixture) => {
        const toolPromise = callReviewTool(fixture, { files: ['src/repeat.ts'] }, 30_000);
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/repeat.ts');
        await sleep(400);

        const first = await cancelReview(fixture.user.token, pending.id);
        expect(first.errors).toBeUndefined();
        const resolvedAt = first.data.cancelSessionReview.resolvedAt as string;

        const second = await cancelReview(fixture.user.token, pending.id);
        expect(second.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);

        if (hasDb()) {
          const doc = await readReviewDoc(pending.id);
          expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'user_cancelled' });
          expect((doc?.resolvedAt as Date).toISOString()).toBe(resolvedAt);
        }
        await toolPromise;
      });
    },
    90_000,
  );

  it(
    'API-RXP8 提交后取消：返回统一文案，DB 保持 APPROVED 且无 cancelReason',
    async () => {
      await withFixture('rxp8', async (fixture) => {
        const toolPromise = callReviewTool(fixture, { files: ['src/submitted.ts'] }, 30_000);
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/submitted.ts');
        await sleep(400);

        const submit = await submitReview(fixture.user.token, pending.id, 'approve', 'lgtm');
        expect(submit.errors).toBeUndefined();
        expect(submit.data.submitSessionReview.status).toBe('APPROVED');

        const cancel = await cancelReview(fixture.user.token, pending.id);
        expect(cancel.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);

        if (hasDb()) {
          const doc = await readReviewDoc(pending.id);
          expect(doc).toMatchObject({ status: 'APPROVED' });
          expect(doc?.cancelReason ?? null).toBeNull();
        }
        await toolPromise;
      });
    },
    90_000,
  );

  it(
    'API-RXP9 取消后提交：返回统一文案，fileReviews/comment 未被写入',
    async () => {
      await withFixture('rxp9', async (fixture) => {
        const toolPromise = callReviewTool(fixture, { files: ['src/cancelled.ts'] }, 30_000);
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/cancelled.ts');
        await sleep(400);

        const cancel = await cancelReview(fixture.user.token, pending.id);
        expect(cancel.errors).toBeUndefined();

        const submit = await submitReview(
          fixture.user.token,
          pending.id,
          'comment',
          'should not write',
          { 'src/cancelled.ts': [{ id: 'c1', body: 'nope' }] },
        );
        expect(submit.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);

        if (hasDb()) {
          const doc = await readReviewDoc(pending.id);
          expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'user_cancelled' });
          expect(doc?.fileReviews ?? null).toBeNull();
          expect(doc?.comment ?? null).toBeNull();
        }
        await toolPromise;
      });
    },
    90_000,
  );

  it(
    'API-RXP10 取消 × 会话关闭竞争：单终态、原因与 SSE/MCP 一致（5 轮）',
    async () => {
      for (let round = 0; round < 5; round += 1) {
        await withFixture(`rxp10-${round}`, async (fixture) => {
          const toolPromise = callReviewTool(fixture, { files: [`src/race-${round}.ts`] }, 40_000);
          const pending = await waitForPendingByFile(
            fixture.user.token,
            fixture.sessionId,
            `src/race-${round}.ts`,
          );
          await sleep(400);
          expect(await isStillPending(toolPromise)).toBe(true);

          const stream = await openStream(fixture.user.token);
          try {
            const [cancelOutcome] = await Promise.allSettled([
              cancelReview(fixture.user.token, pending.id),
              closeSession(fixture.user.token, fixture.sessionId),
            ]);

            const terminal = await waitForReview(
              async () => {
                const detail = await queryReview(fixture.user.token, pending.id);
                return detail && detail.status !== 'PENDING' ? detail : null;
              },
              20_000,
              `round ${round} terminal review`,
            );
            expect(terminal.status).toBe('CANCELLED');
            expect(['user_cancelled', 'session_closed']).toContain(terminal.cancelReason);

            let dbReason: string | null = terminal.cancelReason;
            if (hasDb()) {
              const doc = await readReviewDoc(pending.id);
              expect(doc?.status).toBe('CANCELLED');
              expect(['user_cancelled', 'session_closed']).toContain(doc?.cancelReason);
              dbReason = (doc?.cancelReason as string | null) ?? null;
            }

            const first = await stream.next(
              (evt) =>
                evt.type === 'session_review_updated' &&
                (evt.data?.review as Record<string, any> | undefined)?.id === pending.id,
              15_000,
            );
            const firstReason = reviewOf(first).cancelReason as string;
            expect(firstReason).toBe(dbReason);

            let secondReason: string | null = null;
            try {
              const second = await stream.next(
                (evt) =>
                  evt.type === 'session_review_updated' &&
                  (evt.data?.review as Record<string, any> | undefined)?.id === pending.id,
                2000,
              );
              secondReason = reviewOf(second).cancelReason as string;
            } catch {
              // 短窗口内无第二条为期望结果
            }
            if (secondReason) expect(secondReason).toBe(firstReason);

            const tool = await toolPromise;
            const { data } = parseToolResult(tool.body);
            expect(data).toEqual({ cancelled: true, reason: dbReason });

            if (cancelOutcome.status === 'fulfilled') {
              const payload = cancelOutcome.value as any;
              if (payload.errors?.length) {
                expect(payload.errors[0].message).toBe(CANCEL_CAS_MESSAGE);
              } else {
                expect(payload.data.cancelSessionReview).toMatchObject({
                  status: 'CANCELLED',
                  cancelReason: 'user_cancelled',
                });
                expect(dbReason).toBe('user_cancelled');
              }
            }
          } finally {
            stream.close();
          }
        });
      }
    },
    180_000,
  );

  it(
    'API-RXP11 会话关闭普通收敛：全部 session_closed，无 user_cancelled 误写',
    async () => {
      await withFixture('rxp11', async (fixture) => {
        triggerReview(fixture, { files: ['src/close-a.ts'] });
        triggerReview(fixture, { files: ['src/close-b.ts'] });
        const first = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/close-a.ts');
        const second = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/close-b.ts');

        const closed = await closeSession(fixture.user.token, fixture.sessionId);
        expect(closed.errors).toBeUndefined();

        for (const review of [first, second]) {
          const terminal = await waitForReview(
            async () => {
              const detail = await queryReview(fixture.user.token, review.id);
              return detail?.status === 'CANCELLED' ? detail : null;
            },
            20_000,
            `review ${review.id} closed`,
          );
          expect(terminal.cancelReason).toBe('session_closed');
        }

        const pending = await queryReviews(fixture.user.token, {
          statuses: ['PENDING'],
          sessionId: fixture.sessionId,
        });
        expect(pending).toEqual([]);

        const home = await queryHomeReviews(fixture.user.token);
        expect(home.some((row) => row.sessionId === fixture.sessionId && row.status === 'PENDING')).toBe(
          false,
        );

        if (hasDb()) {
          for (const review of [first, second]) {
            const doc = await readReviewDoc(review.id);
            expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'session_closed' });
          }
        }
      });
    },
    90_000,
  );
});

describe('API-RXP 鉴权与归属（API-RXP12~14）', () => {
  it(
    'API-RXP12 他人评审不可见不可取消，DB 保持 PENDING',
    async () => {
      await withFixture('rxp12', async (fixture) => {
        triggerReview(fixture, { files: ['src/other.ts'] });
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/other.ts');
        const other = await createFrontUser();

        const detail = await queryReview(other.token, pending.id);
        expect(detail).toBeNull();

        const list = await queryReviews(other.token, { sessionId: fixture.sessionId });
        expect(list.some((row) => row.id === pending.id)).toBe(false);

        const home = await queryHomeReviews(other.token);
        expect(home.some((row) => row.id === pending.id)).toBe(false);

        const cancel = await cancelReview(other.token, pending.id);
        expect(cancel.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);

        if (hasDb()) {
          const doc = await readReviewDoc(pending.id);
          expect(doc?.status).toBe('PENDING');
        }

        const ownerCancel = await cancelReview(fixture.user.token, pending.id);
        expect(ownerCancel.errors).toBeUndefined();
        expect(ownerCancel.data.cancelSessionReview.status).toBe('CANCELLED');
      });
    },
    60_000,
  );

  it(
    'API-RXP13 无 token / 非法 id：Not authenticated 与统一 CAS 文案',
    async () => {
      await withFixture('rxp13', async (fixture) => {
        const anonymous = await cancelReview('', '64b000000000000000000001');
        expect(anonymous.errors?.[0]?.message).toBe('Not authenticated');

        const invalid = await cancelReview(fixture.user.token, 'not-an-object-id');
        expect(invalid.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);
      });
    },
    60_000,
  );

  it(
    'API-RXP14 取消不改写既有内容：summary 保留、fileReviews/comment 为 null',
    async () => {
      await withFixture('rxp14', async (fixture) => {
        const summary = '取消时背景不能丢';
        const toolPromise = callReviewTool(
          fixture,
          { files: ['src/preserve.ts'], summary },
          30_000,
        );
        const pending = await waitForPendingByFile(fixture.user.token, fixture.sessionId, 'src/preserve.ts');
        await sleep(400);

        const cancelled = await cancelReview(fixture.user.token, pending.id);
        expect(cancelled.errors).toBeUndefined();
        expect(cancelled.data.cancelSessionReview).toMatchObject({
          status: 'CANCELLED',
          cancelReason: 'user_cancelled',
          summary,
          fileReviews: null,
          comment: null,
        });

        if (hasDb()) {
          const doc = await readReviewDoc(pending.id);
          expect(doc).toMatchObject({
            status: 'CANCELLED',
            cancelReason: 'user_cancelled',
            summary,
          });
          expect(doc?.fileReviews ?? null).toBeNull();
          expect(doc?.comment ?? null).toBeNull();
        }
        await toolPromise;
      });
    },
    60_000,
  );
});

describe.skipIf(!hasDb())('API-RXP 兼容与上限（API-RXP15）', () => {
  it(
    'API-RXP15 21 条 PENDING：列表 / 首页均上限 20，PENDING 优先且 summary 字段存在',
    async () => {
      const user = await createFrontUser();
      const sessionId = new mongoose.Types.ObjectId().toString();
      const controllerId = new mongoose.Types.ObjectId().toString();
      const now = Date.now();
      for (let index = 0; index < 21; index += 1) {
        await seedReviewDoc({
          userId: user.userId,
          tenantId: user.tenantId,
          sessionId,
          controllerId,
          files: [{ path: `cap-${index}.ts`, absPath: `/tmp/cap-${index}.ts` }],
          status: 'PENDING',
          createdAt: new Date(now - index * 1000),
        });
      }

      const list = await queryReviews(user.token, {});
      expect(list).toHaveLength(20);
      expect(list.every((row) => row.status === 'PENDING')).toBe(true);
      expect(list.every((row) => Object.prototype.hasOwnProperty.call(row, 'summary'))).toBe(true);
      expect(list.every((row) => row.summary === null)).toBe(true);

      const home = await queryHomeReviews(user.token);
      expect(home).toHaveLength(20);
      expect(home.every((row) => row.status === 'PENDING')).toBe(true);
    },
    60_000,
  );
});

describe('API-RXP SSE 用户隔离（API-RXP16）', () => {
  it(
    'API-RXP16 事件只推送给归属用户，B 连接保持可用',
    async () => {
      await withFixture('rxp16', async (fixture) => {
        const other = await createFrontUser();
        const ownerStream = await openStream(fixture.user.token);
        const otherStream = await openStream(other.token);
        try {
          triggerReview(fixture, { files: ['src/isolated.ts'] });
          const ownerEvent = await ownerStream.next(
            (evt) =>
              evt.type === 'session_review_requested' &&
              ((evt.data?.review as Record<string, any> | undefined)?.files as string[] | undefined)?.includes(
                'src/isolated.ts',
              ) === true,
            15_000,
          );
          const reviewId = reviewOf(ownerEvent).id as string;

          await expect(
            otherStream.next(
              (evt) =>
                evt.type === 'session_review_requested' &&
                (evt.data?.review as Record<string, any> | undefined)?.id === reviewId,
              2000,
            ),
          ).rejects.toThrow();

          await cancelReview(fixture.user.token, reviewId);
        } finally {
          ownerStream.close();
          otherStream.close();
        }
      });
    },
    60_000,
  );
});

describe.skipIf(!hasDb())('API-RXP 租户与跨租户隔离（API-RXP17~18）', () => {
  let fixture: ProjectFixture;
  let memberB: FrontUser;
  let team: { teamId: string; teamGlobalId: string };
  let review17 = '';
  let review18 = '';
  let streamA: Awaited<ReturnType<typeof openStream>>;
  let streamB: Awaited<ReturnType<typeof openStream>>;

  // 团队夹具共享：beforeAll 创建 A/B、团队租户与两条独立团队 Review（F7/F8）。
  beforeAll(async () => {
    fixture = await createProjectFixture('rxp-team');
    memberB = await createFrontUser();
    team = await createTeamWithMembers([fixture.user.username, memberB.username], 'admin');
    review17 = await seedReviewDoc({
      userId: fixture.user.userId,
      tenantId: team.teamId,
      sessionId: fixture.sessionId,
      controllerId: fixture.controllerId,
      files: [{ path: 'team-scope.ts', absPath: `${fixture.workspaceId}/team-scope.ts` }],
      status: 'PENDING',
    });
    review18 = await seedReviewDoc({
      userId: fixture.user.userId,
      tenantId: team.teamId,
      sessionId: fixture.sessionId,
      controllerId: fixture.controllerId,
      files: [{ path: 'cross-tenant.ts', absPath: `${fixture.workspaceId}/cross-tenant.ts` }],
      status: 'PENDING',
    });
    streamA = await openStream(fixture.user.token);
    streamB = await openStream(memberB.token);
  }, 120_000);

  afterAll(() => {
    streamA?.close();
    streamB?.close();
    fixture?.close();
  });

  it(
    'API-RXP17 同租户跨用户：A 可见可取消，B 不可见不可取消且无 SSE',
    async () => {
      // ① A 正控制：团队上下文可见
      const aDetail = await queryReview(fixture.user.token, review17, team.teamGlobalId);
      expect(aDetail).toMatchObject({ id: review17, status: 'PENDING' });
      const aList = await queryReviews(
        fixture.user.token,
        { statuses: ['PENDING'] },
        team.teamGlobalId,
      );
      expect(aList.some((row) => row.id === review17)).toBe(true);

      // ② B 同租户：详情/列表不可见
      const bDetail = await queryReview(memberB.token, review17, team.teamGlobalId);
      expect(bDetail).toBeNull();
      const bList = await queryReviews(memberB.token, { statuses: ['PENDING'] }, team.teamGlobalId);
      expect(bList.some((row) => row.id === review17)).toBe(false);

      // ③ B 取消：统一文案，DB 仍 PENDING
      const bCancel = await cancelReview(memberB.token, review17, team.teamGlobalId);
      expect(bCancel.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);
      const stillPending = await readReviewDoc(review17);
      expect(stillPending?.status).toBe('PENDING');

      // ④ A 取消成功；A 流收到终态，B 流 2s 内无该 review
      const aCancel = await cancelReview(fixture.user.token, review17, team.teamGlobalId);
      expect(aCancel.errors).toBeUndefined();
      expect(aCancel.data.cancelSessionReview).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'user_cancelled',
      });

      const updated = await streamA.next(
        (evt) =>
          evt.type === 'session_review_updated' &&
          (evt.data?.review as Record<string, any> | undefined)?.id === review17,
        15_000,
      );
      expect(reviewOf(updated)).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'user_cancelled',
      });

      await expect(
        streamB.next(
          (evt) =>
            evt.type === 'session_review_updated' &&
            (evt.data?.review as Record<string, any> | undefined)?.id === review17,
          2000,
        ),
      ).rejects.toThrow();
    },
    90_000,
  );

  it(
    'API-RXP18 同用户跨租户：个人上下文不可读写团队 Review，团队上下文可取消',
    async () => {
      // ①② 个人租户上下文（不带 x-workspace-id）：不可见、不可取消、零写入
      const personalDetail = await queryReview(fixture.user.token, review18);
      expect(personalDetail).toBeNull();
      const personalList = await queryReviews(fixture.user.token, { statuses: ['PENDING'] });
      expect(personalList.some((row) => row.id === review18)).toBe(false);

      const personalCancel = await cancelReview(fixture.user.token, review18);
      expect(personalCancel.errors?.[0]?.message).toBe(CANCEL_CAS_MESSAGE);
      const stillPending = await readReviewDoc(review18);
      expect(stillPending?.status).toBe('PENDING');

      // ③④ 团队上下文：可见且取消成功
      const teamDetail = await queryReview(fixture.user.token, review18, team.teamGlobalId);
      expect(teamDetail).toMatchObject({ id: review18, status: 'PENDING' });

      const teamCancel = await cancelReview(fixture.user.token, review18, team.teamGlobalId);
      expect(teamCancel.errors).toBeUndefined();
      expect(teamCancel.data.cancelSessionReview).toMatchObject({
        status: 'CANCELLED',
        cancelReason: 'user_cancelled',
      });

      const doc = await readReviewDoc(review18);
      expect(doc).toMatchObject({ status: 'CANCELLED', cancelReason: 'user_cancelled' });
    },
    90_000,
  );
});
