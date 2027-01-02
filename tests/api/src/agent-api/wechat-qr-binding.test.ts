import crypto from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  HAS_IM_PLATFORM_MOCK,
  HAS_MONGO,
  HAS_REDIS,
  IM_MUTATIONS,
  IM_QUERIES,
  WECHAT_QR_STATUS_PATH,
  assertImEnv,
  buildPngMagic,
  cleanupImFixtures,
  closeMongo,
  closeRedis,
  countUpstreamStatusConcurrency,
  createFrontUser,
  createImConnection,
  createTeamUser,
  createTeamWorkspaceFixture,
  createTracker,
  createWechatConnection,
  decodeDataUrl,
  decryptWechatCredentialForTest,
  getDb,
  getRedis,
  gql,
  gqlRaw,
  oid,
  pttlMs,
  qrLeaseKey,
  qrLockKey,
  queryWechatQrSession,
  queryWechatQrSessionError,
  readQrSessionRedis,
  readQrTtlMs,
  recordQrSession,
  setQrSessionRedisForTest,
  setWechatQrcodeHandler,
  setWechatStatusHandler,
  startImPlatformMockServer,
  startWechatQrSession,
  startWechatQrSessionError,
  waitFor,
  waitForImBinding,
  waitForRedisKey,
  waitForRedisKeyGone,
  waitForWechatQrStatus,
  waitNoNewRequests,
  wechatStatusRequests,
  type EncryptedWechatCredential,
  type ImCleanupTracker,
  type ImPlatformMock,
  type StoredQrSessionForTest,
  type WechatQrAuthPayload,
} from './wechat-qr-binding-support.js';

const NEED_MOCK_DB_REDIS = !HAS_IM_PLATFORM_MOCK || !HAS_MONGO || !HAS_REDIS;
const T = 60_000;

function rand(): string {
  return crypto.randomBytes(6).toString('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let tracker: ImCleanupTracker = createTracker();
let mock: ImPlatformMock | null = null;

beforeEach(() => {
  assertImEnv();
  tracker = createTracker();
  mock = null;
});

afterEach(async () => {
  if (mock) {
    await mock.close().catch(() => undefined);
    mock = null;
  }
  if (tracker) await cleanupImFixtures(tracker);
});

afterAll(async () => {
  await closeMongo().catch(() => undefined);
  await closeRedis().catch(() => undefined);
});

async function createPersonalFixture(): Promise<{
  user: { token: string; userId: string; username: string; tenantId: string };
  connection: any;
}> {
  const user = await createFrontUser();
  tracker.userIds.push(user.userId);
  const connection = await createWechatConnection(user.token);
  tracker.connectionIds.push(connection.id);
  return { user, connection };
}

async function expectTerminalQrSession(
  qrId: string,
  status: 'CONFIRMED' | 'EXPIRED' | 'FAILED',
  errorCode: string | null,
): Promise<StoredQrSessionForTest> {
  const session = await readQrSessionRedis(qrId);
  expect(session).toBeTruthy();
  expect(session).toMatchObject({ status, errorCode });
  expect(session!.qrContent).toBeNull();
  expect(session!.qrImageDataUrl).toBeNull();
  expect(session!.pollToken ?? null).toBeNull();
  const ttl = await readQrTtlMs(qrId);
  expect(ttl).toBeGreaterThan(0);
  expect(ttl).toBeLessThanOrEqual(65_000);
  return session!;
}

/** 观察窗口内请求数稳定（允许在途请求自然完成：失败重试有界）。 */
async function waitQuiet(
  currentMock: ImPlatformMock,
  predicate: (req: any) => boolean,
  attempts = 5,
): Promise<void> {
  let lastError: unknown = null;
  for (let i = 0; i < attempts; i += 1) {
    try {
      await waitNoNewRequests(currentMock, predicate, 800);
      return;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error('upstream requests did not stabilize');
}

function statusRequestForToken(token: string) {
  return (req: any) =>
    req.path.endsWith(WECHAT_QR_STATUS_PATH) && req.query.qrcode === token;
}

describe('个人微信扫码绑定可靠性修复 API 集成（Issue #951）', () => {
  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR1 真实 iLink GET 协议、pollToken 与展示内容分离、本地 PNG 渲染、启动失败零会话、data:image 透传',
    async () => {
      mock = await startImPlatformMockServer();
      const { user, connection } = await createPersonalFixture();
      const pollToken = `poll-token-${rand()}`;
      const qrUrl = `https://liteapp.weixin.qq.com/q/demo-${rand()}`;
      setWechatQrcodeHandler(mock, () => ({
        body: { ret: 0, qrcode: pollToken, qrcode_img_content: qrUrl },
      }));

      const { qrId, payload } = await startWechatQrSession(
        user.token,
        connection.id,
        undefined,
        tracker,
      );
      expect(payload.status).toBe('PENDING');
      expect(payload.qrId).toBe(qrId);
      expect(qrId).toBeTruthy();
      expect(Math.abs(Date.parse(payload.expiresAt) - (Date.now() + 300_000))).toBeLessThanOrEqual(10_000);
      expect(payload.qrContent).toBe(qrUrl);
      expect(payload.qrContent).not.toBe(pollToken);
      expect(payload.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
      const png = decodeDataUrl(payload.qrImageDataUrl);
      expect(png).toBeTruthy();
      expect(png!.subarray(0, 8)).toEqual(buildPngMagic());
      expect(png!.length).toBeGreaterThan(0);
      expect(JSON.stringify(payload)).not.toContain(pollToken);
      expect(JSON.stringify(await queryWechatQrSession(user.token, qrId))).not.toContain(pollToken);

      const session = await readQrSessionRedis(qrId);
      expect(session).toMatchObject({
        userId: user.userId,
        appConnectionId: connection.id,
        status: 'PENDING',
        qrContent: qrUrl,
        qrImageDataUrl: payload.qrImageDataUrl,
        pollToken,
        expiresAt: payload.expiresAt,
        errorCode: null,
      });
      const sessionTtl = await readQrTtlMs(qrId);
      expect(sessionTtl).toBeGreaterThan(250_000);
      expect(sessionTtl).toBeLessThanOrEqual(300_000);

      const qrcodeReqs = mock.requests.filter((r) => r.path.endsWith('/wechat/ilink/bot/get_bot_qrcode'));
      expect(qrcodeReqs.length).toBeGreaterThanOrEqual(1);
      expect(qrcodeReqs[0]).toMatchObject({ method: 'GET', query: { bot_type: '3' } });
      await waitFor(
        async () => wechatStatusRequests(mock!).some((r) => r.query.qrcode === pollToken),
        15_000,
        200,
      );
      const statusReq = wechatStatusRequests(mock).find((r) => r.query.qrcode === pollToken)!;
      expect(statusReq.method).toBe('GET');
      expect(statusReq.query.qrcode).toBe(pollToken);
      expect(statusReq.headers['ilink-app-clientversion']).toBe('1');
      expect(wechatStatusRequests(mock).every((r) => r.method === 'GET')).toBe(true);

      // 上游失败/缺字段：返回 IM_QR_AUTH_NOT_FOUND 且零会话残留
      const keysBefore = (await getRedis().keys('im:wechat:qr:*')).sort();
      const failureVariants: Array<{ status?: number; body: unknown }> = [
        { status: 500, body: { ret: 0 } },
        { body: { ret: -1, qrcode: 'x', qrcode_img_content: 'https://x' } },
        { body: { ret: 0, qrcode: '', qrcode_img_content: 'https://x' } },
        { body: { ret: 0, qrcode: 'x', qrcode_img_content: '' } },
      ];
      for (const variant of failureVariants) {
        setWechatQrcodeHandler(mock, () => variant);
        const err = await startWechatQrSessionError(user.token, connection.id);
        expect(err.message).toBe('IM_QR_AUTH_NOT_FOUND');
      }
      const keysAfterFailures = (await getRedis().keys('im:wechat:qr:*')).sort();
      expect(keysAfterFailures).toEqual(keysBefore);

      // 省略 ret 视为成功
      const pollToken2 = `poll-token-2-${rand()}`;
      const qrUrl2 = `https://liteapp.weixin.qq.com/q/demo-2-${rand()}`;
      setWechatQrcodeHandler(mock, () => ({
        body: { qrcode: pollToken2, qrcode_img_content: qrUrl2 },
      }));
      const started2 = await startWechatQrSession(user.token, connection.id, undefined, tracker);
      expect(started2.payload.status).toBe('PENDING');
      expect(started2.payload.qrContent).toBe(qrUrl2);
      expect(started2.payload.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
      expect(JSON.stringify(started2.payload)).not.toContain(pollToken2);

      // data:image/* 透传兼容
      setWechatQrcodeHandler(mock, () => ({
        body: {
          ret: 0,
          qrcode: `poll-token-3-${rand()}`,
          qrcode_img_content: 'data:image/png;base64,AA',
        },
      }));
      const started3 = await startWechatQrSession(user.token, connection.id, undefined, tracker);
      expect(started3.payload.status).toBe('PENDING');
      expect(started3.payload.qrContent).toBe('data:image/png;base64,AA');
      expect(started3.payload.qrImageDataUrl).toBe('data:image/png;base64,AA');
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR2 后台单飞轮询/缓存读取/SCANNED→CONFIRMED/base_url 加密持久化/终态 60s 清空',
    async () => {
      mock = await startImPlatformMockServer();
      const { user, connection } = await createPersonalFixture();
      const botToken = `wx-bot-${rand()}`;
      const ilinkBotId = `ilink-bot-${rand()}`;
      const externalUserId = `wx-user-${rand()}`;
      const nickname = `WeChat ${rand()}`;
      const baseUrl = 'https://ilink.example.com/base';
      let phase: 'wait' | 'scaned' | 'confirmed' = 'wait';
      const stats = countUpstreamStatusConcurrency(mock, async () => {
        if (phase === 'wait') {
          return { body: { ret: 0, status: 'wait' }, delayMs: 400 };
        }
        if (phase === 'scaned') {
          return { body: { ret: 0, status: 'scaned' } };
        }
        return {
          body: {
            ret: 0,
            status: 'confirmed',
            bot_token: botToken,
            ilink_bot_id: ilinkBotId,
            ilink_user_id: externalUserId,
            nickname,
            baseurl: baseUrl,
          },
        };
      });

      const { qrId, payload, startedAt } = await startWechatQrSession(
        user.token,
        connection.id,
        undefined,
        tracker,
      );
      const startDuration = Date.now() - startedAt;
      expect(startDuration).toBeLessThan(1_500);
      expect(payload.status).toBe('PENDING');

      const concurrent = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const t0 = Date.now();
          const p = await queryWechatQrSession(user.token, qrId);
          return { duration: Date.now() - t0, payload: p };
        }),
      );
      for (const item of concurrent) {
        expect(item.duration).toBeLessThan(1_000);
        expect(['PENDING', 'SCANNED']).toContain(item.payload.status);
      }
      await sleep(1_500);
      expect(stats.maxActive).toBe(1);
      expect(stats.calls).toBeGreaterThan(0);
      const pendingSession = await readQrSessionRedis(qrId);
      expect(pendingSession).toMatchObject({ status: 'PENDING', errorCode: null });
      expect(pendingSession!.qrContent).toBeTruthy();
      expect(pendingSession!.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
      const pollToken1 = pendingSession!.pollToken!;
      expect(pollToken1).toBeTruthy();

      // 阶段 B：SCANNED（Redis 保留展示字段，GraphQL 返回 null）
      phase = 'scaned';
      const scanned = await waitForWechatQrStatus(
        user.token,
        qrId,
        (p) => p.status === 'SCANNED',
        20_000,
      );
      expect(scanned.status).toBe('SCANNED');
      expect(scanned.qrContent).toBeNull();
      expect(scanned.qrImageDataUrl).toBeNull();
      expect(scanned.errorCode).toBeNull();
      expect(JSON.stringify(scanned)).not.toContain(pollToken1);
      const scannedSession = await readQrSessionRedis(qrId);
      expect(scannedSession).toMatchObject({ status: 'SCANNED', errorCode: null });
      expect(scannedSession!.qrContent).toBeTruthy();
      expect(scannedSession!.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
      expect(wechatStatusRequests(mock).length).toBeGreaterThan(0);

      // 阶段 C：CONFIRMED
      phase = 'confirmed';
      const confirmed = await waitForWechatQrStatus(
        user.token,
        qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
      );
      expect(confirmed.status).toBe('CONFIRMED');
      expect(confirmed.qrContent).toBeNull();
      expect(confirmed.qrImageDataUrl).toBeNull();
      expect(confirmed.errorCode).toBeNull();

      const binding = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(binding._id));
      expect(String(binding.userId)).toBe(user.userId);
      expect(binding.bindMethod).toBe('QR');
      expect(binding.displayName).toBe(nickname);
      expect(binding.wechatCredentialUpdatedAt).toBeTruthy();
      expect(binding.wechatCredentialEncrypted).toMatchObject({
        iv: expect.any(String),
        ciphertext: expect.any(String),
        tag: expect.any(String),
      });
      expect(JSON.stringify(binding.wechatCredentialEncrypted)).not.toContain(botToken);
      const credential = decryptWechatCredentialForTest(
        binding.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(credential).toEqual({
        bot_token: botToken,
        ilink_bot_id: ilinkBotId,
        base_url: baseUrl,
      });

      const db = await getDb();
      const connectionDoc = await db.collection('imappconnections').findOne({ _id: oid(connection.id) });
      expect(connectionDoc?.credentialsEncrypted ?? null).toBeNull();

      const listed = await gql<{ imUserBindings: any[] }>(
        IM_QUERIES.imUserBindings,
        { platform: 'WECHAT' },
        user.token,
      );
      const listedEntry = listed.imUserBindings.find((b) => b.id === String(binding._id));
      expect(listedEntry?.credentialSet).toBe(true);
      const listedText = JSON.stringify(listed);
      expect(listedText).not.toContain(botToken);
      expect(listedText).not.toContain(ilinkBotId);
      expect(listedText).not.toContain(baseUrl);
      expect(listedText).not.toContain(pollToken1);

      const connectionsResp = await gql<{ imAppConnections: any[] }>(
        IM_QUERIES.imAppConnections,
        undefined,
        user.token,
      );
      const connectionResp = connectionsResp.imAppConnections.find((c) => c.id === connection.id);
      expect(connectionResp?.configuredCredentials).toEqual([]);
      expect(JSON.stringify(connectionsResp)).not.toContain('credentialsEncrypted');

      await waitForRedisKey(`im:gateway:lease:wechat:${String(binding._id)}`, 20_000);
      await expectTerminalQrSession(qrId, 'CONFIRMED', null);
      await waitForRedisKeyGone(qrLeaseKey(qrId), 10_000);

      const beforeCount = wechatStatusRequests(mock).length;
      await waitNoNewRequests(mock, (r) => r.path.endsWith(WECHAT_QR_STATUS_PATH), 800);
      const afterQuery = await queryWechatQrSession(user.token, qrId);
      expect(afterQuery.status).toBe('CONFIRMED');
      expect(wechatStatusRequests(mock).length).toBe(beforeCount);
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR3 冲突/字段不完整落 FAILED payload 不覆盖他人绑定；base_url 缺省/空串省略',
    async () => {
      mock = await startImPlatformMockServer();
      const userA = await createFrontUser();
      tracker.userIds.push(userA.userId);
      const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
      tracker.tenantIds.push(team.tenantId);
      const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
      const connection = await createWechatConnection(userA.token, adminHeaders);
      tracker.connectionIds.push(connection.id);
      const other = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(other.user.userId);
      const incompleteUser = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(incompleteUser.user.userId);
      const memberC = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(memberC.user.userId);
      const memberD = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(memberD.user.userId);

      const sharedExternalUserId = `wx-shared-${rand()}`;
      const botA = `wx-bot-a-${rand()}`;
      let confirmedBody: Record<string, unknown> = {
        ilink_user_id: sharedExternalUserId,
        bot_token: botA,
        ilink_bot_id: `ilink-a-${rand()}`,
        nickname: `WeChat A ${rand()}`,
        baseurl: 'https://ilink.example.com/a',
      };
      setWechatStatusHandler(mock, () => ({
        body: { ret: 0, status: 'confirmed', ...confirmedBody },
      }));

      // ① userA 先成功绑定
      const startedA = await startWechatQrSession(
        userA.token,
        connection.id,
        adminHeaders,
        tracker,
      );
      const confirmedA = await waitForWechatQrStatus(
        userA.token,
        startedA.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
        adminHeaders,
      );
      expect(confirmedA.errorCode).toBeNull();
      await expectTerminalQrSession(startedA.qrId, 'CONFIRMED', null);
      const bindingA = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId: sharedExternalUserId,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(bindingA._id));
      expect(String(bindingA.userId)).toBe(userA.userId);
      const credA = decryptWechatCredentialForTest(
        bindingA.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(credA).toMatchObject({ bot_token: botA, base_url: 'https://ilink.example.com/a' });
      const cipherA = (bindingA.wechatCredentialEncrypted as EncryptedWechatCredential).ciphertext;
      const db = await getDb();

      // ② 冲突：同 ilink_user_id 已被他人绑定
      confirmedBody = {
        ilink_user_id: sharedExternalUserId,
        bot_token: `wx-bot-b-${rand()}`,
        ilink_bot_id: `ilink-b-${rand()}`,
      };
      const startedB = await startWechatQrSession(
        other.user.token,
        connection.id,
        other.headers,
        tracker,
      );
      const failedB = await waitForWechatQrStatus(
        other.user.token,
        startedB.qrId,
        (p) => p.status === 'FAILED',
        25_000,
        other.headers,
      );
      expect(failedB.status).toBe('FAILED');
      expect(failedB.errorCode).toBe('IM_BINDING_CONFLICT');
      expect(failedB.qrContent).toBeNull();
      expect(failedB.qrImageDataUrl).toBeNull();
      await expectTerminalQrSession(startedB.qrId, 'FAILED', 'IM_BINDING_CONFLICT');
      await waitForRedisKeyGone(qrLeaseKey(startedB.qrId), 10_000);
      const activeShared = await db.collection('imuserbindings').find({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId: sharedExternalUserId,
        status: 'ACTIVE',
      }).toArray();
      expect(activeShared).toHaveLength(1);
      expect(String(activeShared[0].userId)).toBe(userA.userId);
      expect(
        (activeShared[0].wechatCredentialEncrypted as EncryptedWechatCredential).ciphertext,
      ).toBe(cipherA);

      // ③ 冲突：同用户第二 active 绑定
      confirmedBody = {
        ilink_user_id: `wx-shared-second-${rand()}`,
        bot_token: `wx-bot-a2-${rand()}`,
        ilink_bot_id: `ilink-a2-${rand()}`,
      };
      const startedA2 = await startWechatQrSession(
        userA.token,
        connection.id,
        adminHeaders,
        tracker,
      );
      const failedA2 = await waitForWechatQrStatus(
        userA.token,
        startedA2.qrId,
        (p) => p.status === 'FAILED',
        25_000,
        adminHeaders,
      );
      expect(failedA2.errorCode).toBe('IM_BINDING_CONFLICT');
      await expectTerminalQrSession(startedA2.qrId, 'FAILED', 'IM_BINDING_CONFLICT');
      expect(
        await db.collection('imuserbindings').countDocuments({
          appConnectionId: oid(connection.id),
          platform: 'WECHAT',
          status: 'ACTIVE',
        }),
      ).toBe(1);

      // ④ 字段不完整：缺 bot_token / 缺 ilink_user_id
      confirmedBody = { ilink_user_id: `wx-incomplete-${rand()}` };
      const incomplete1 = await startWechatQrSession(
        incompleteUser.user.token,
        connection.id,
        incompleteUser.headers,
        tracker,
      );
      const failedIncomplete1 = await waitForWechatQrStatus(
        incompleteUser.user.token,
        incomplete1.qrId,
        (p) => p.status === 'FAILED',
        25_000,
        incompleteUser.headers,
      );
      expect(failedIncomplete1.errorCode).toBe('IM_CONNECTIVITY_TEST_FAILED');
      await expectTerminalQrSession(incomplete1.qrId, 'FAILED', 'IM_CONNECTIVITY_TEST_FAILED');

      confirmedBody = { bot_token: `wx-bot-incomplete-${rand()}` };
      const incomplete2 = await startWechatQrSession(
        incompleteUser.user.token,
        connection.id,
        incompleteUser.headers,
        tracker,
      );
      const failedIncomplete2 = await waitForWechatQrStatus(
        incompleteUser.user.token,
        incomplete2.qrId,
        (p) => p.status === 'FAILED',
        25_000,
        incompleteUser.headers,
      );
      expect(failedIncomplete2.errorCode).toBe('IM_CONNECTIVITY_TEST_FAILED');
      await expectTerminalQrSession(incomplete2.qrId, 'FAILED', 'IM_CONNECTIVITY_TEST_FAILED');
      expect(
        await db.collection('imuserbindings').countDocuments({
          appConnectionId: oid(connection.id),
          platform: 'WECHAT',
          status: 'ACTIVE',
        }),
      ).toBe(1);

      // ⑤ base_url 缺省省略 / 空串省略
      const externalC = `wx-user-c-${rand()}`;
      confirmedBody = {
        ilink_user_id: externalC,
        bot_token: `wx-bot-c-${rand()}`,
        ilink_bot_id: `ilink-c-${rand()}`,
      };
      const startedC = await startWechatQrSession(
        memberC.user.token,
        connection.id,
        memberC.headers,
        tracker,
      );
      await waitForWechatQrStatus(
        memberC.user.token,
        startedC.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
        memberC.headers,
      );
      const bindingC = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId: externalC,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(bindingC._id));
      const credC = decryptWechatCredentialForTest(
        bindingC.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(credC).not.toHaveProperty('base_url');
      expect(credC.bot_token).toBeTruthy();
      expect(credC.ilink_bot_id).toBeTruthy();

      const externalD = `wx-user-d-${rand()}`;
      confirmedBody = {
        ilink_user_id: externalD,
        bot_token: `wx-bot-d-${rand()}`,
        ilink_bot_id: `ilink-d-${rand()}`,
        baseurl: '',
      };
      const startedD = await startWechatQrSession(
        memberD.user.token,
        connection.id,
        memberD.headers,
        tracker,
      );
      await waitForWechatQrStatus(
        memberD.user.token,
        startedD.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
        memberD.headers,
      );
      const bindingD = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId: externalD,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(bindingD._id));
      const credD = decryptWechatCredentialForTest(
        bindingD.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(credD).not.toHaveProperty('base_url');
      expect(
        await db.collection('imuserbindings').countDocuments({
          appConnectionId: oid(connection.id),
          platform: 'WECHAT',
          status: 'ACTIVE',
        }),
      ).toBe(3);
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR4 408/429/5xx/空体/不可解析保持非终态并可恢复；其他 4xx/非零 ret/failed 显式拒绝',
    async () => {
      mock = await startImPlatformMockServer();

      // ① 瞬时序列恢复
      const { user, connection } = await createPersonalFixture();
      const transientExternalUserId = `wx-transient-${rand()}`;
      const transientBotToken = `wx-bot-transient-${rand()}`;
      const sequence: Array<{ status?: number; body?: unknown }> = [
        { status: 503, body: { ret: -1 } },
        { status: 429, body: { ret: -1 } },
        { status: 408, body: { ret: -1 } },
        { status: 500, body: 'oops' },
        { status: 200, body: '' },
        { status: 200, body: 'not-json' },
      ];
      let phase: 'transient' | 'confirmed' = 'transient';
      let consumed = 0;
      setWechatStatusHandler(mock, () => {
        if (phase === 'transient') {
          if (consumed < sequence.length) {
            const item = sequence[consumed];
            consumed += 1;
            return { ...item, delayMs: 50 };
          }
          return { body: { ret: 0, status: 'wait' } };
        }
        return {
          body: {
            ret: 0,
            status: 'confirmed',
            bot_token: transientBotToken,
            ilink_bot_id: `ilink-bot-transient-${rand()}`,
            ilink_user_id: transientExternalUserId,
            nickname: `WeChat Transient ${rand()}`,
          },
        };
      });
      const started = await startWechatQrSession(user.token, connection.id, undefined, tracker);
      const seenStatuses: WechatQrAuthPayload[] = [];
      const deadline = Date.now() + 30_000;
      while (consumed < 6) {
        if (Date.now() > deadline) {
          throw new Error(`transient sequence not consumed (consumed=${consumed})`);
        }
        const current = await queryWechatQrSession(user.token, started.qrId);
        seenStatuses.push(current);
        await sleep(200);
      }
      expect(consumed).toBe(6);
      expect(seenStatuses.length).toBeGreaterThan(0);
      for (const seen of seenStatuses) {
        expect(['PENDING', 'SCANNED']).toContain(seen.status);
        expect(seen.status).not.toBe('FAILED');
        expect(seen.status).not.toBe('EXPIRED');
        expect(seen.errorCode).toBeNull();
        expect(seen.qrContent).toBeTruthy();
        expect(seen.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
      }
      phase = 'confirmed';
      const confirmed = await waitForWechatQrStatus(
        user.token,
        started.qrId,
        (p) => p.status === 'CONFIRMED',
        35_000,
      );
      expect(confirmed.status).toBe('CONFIRMED');
      const binding = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId: transientExternalUserId,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(binding._id));
      const cred = decryptWechatCredentialForTest(
        binding.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(cred.bot_token).toBe(transientBotToken);

      // ② 显式拒绝 HTTP 4xx（除 408/429）
      const db = await getDb();
      const issuedTokens: string[] = [];
      setWechatQrcodeHandler(mock, () => {
        const token = `poll-token-explicit-${issuedTokens.length + 1}-${rand()}`;
        issuedTokens.push(token);
        return {
          body: {
            ret: 0,
            qrcode: token,
            qrcode_img_content: `https://liteapp.weixin.qq.com/q/explicit-${issuedTokens.length}-${rand()}`,
          },
        };
      });
      const leasesBefore = new Set(await getRedis().keys('im:gateway:lease:wechat:*'));
      for (const statusCode of [400, 401, 403, 404, 405]) {
        const fixture = await createPersonalFixture();
        setWechatStatusHandler(mock, () => ({ status: statusCode, body: { ret: -1 } }));
        const startedRejected = await startWechatQrSession(
          fixture.user.token,
          fixture.connection.id,
          undefined,
          tracker,
        );
        const rejectedToken = issuedTokens[issuedTokens.length - 1]!;
        const rejected = await waitForWechatQrStatus(
          fixture.user.token,
          startedRejected.qrId,
          (p) => p.status === 'FAILED',
          25_000,
        );
        expect(rejected.status).toBe('FAILED');
        expect(rejected.errorCode).toBe('IM_CONNECTIVITY_TEST_FAILED');
        expect(rejected.qrContent).toBeNull();
        expect(rejected.qrImageDataUrl).toBeNull();
        await expectTerminalQrSession(startedRejected.qrId, 'FAILED', 'IM_CONNECTIVITY_TEST_FAILED');
        expect(
          await db.collection('imuserbindings').countDocuments({
            appConnectionId: oid(fixture.connection.id),
          }),
        ).toBe(0);
        await waitQuiet(mock!, statusRequestForToken(rejectedToken));
      }
      const leasesAfter = await getRedis().keys('im:gateway:lease:wechat:*');
      expect(leasesAfter.filter((key) => !leasesBefore.has(key))).toEqual([]);

      // ③ 非零 ret / failed 状态显式拒绝
      for (const body of [
        { ret: 1, status: 'confirmed' },
        { ret: 0, status: 'failed' },
      ]) {
        const fixture = await createPersonalFixture();
        setWechatStatusHandler(mock, () => ({ status: 200, body }));
        const startedRejected = await startWechatQrSession(
          fixture.user.token,
          fixture.connection.id,
          undefined,
          tracker,
        );
        const rejectedToken = issuedTokens[issuedTokens.length - 1]!;
        const rejected = await waitForWechatQrStatus(
          fixture.user.token,
          startedRejected.qrId,
          (p) => p.status === 'FAILED',
          25_000,
        );
        expect(rejected.errorCode).toBe('IM_CONNECTIVITY_TEST_FAILED');
        expect(rejected.qrContent).toBeNull();
        expect(rejected.qrImageDataUrl).toBeNull();
        await expectTerminalQrSession(startedRejected.qrId, 'FAILED', 'IM_CONNECTIVITY_TEST_FAILED');
        expect(
          await db.collection('imuserbindings').countDocuments({
            appConnectionId: oid(fixture.connection.id),
          }),
        ).toBe(0);
        await waitQuiet(mock!, statusRequestForToken(rejectedToken));
      }
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR5 过期/旧格式收敛 EXPIRED；非终态剩余 TTL；归属/不存在/未登录隔离',
    async () => {
      mock = await startImPlatformMockServer();
      const userA = await createFrontUser();
      tracker.userIds.push(userA.userId);
      const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
      tracker.tenantIds.push(team.tenantId);
      const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
      const connection = await createWechatConnection(userA.token, adminHeaders);
      tracker.connectionIds.push(connection.id);
      const other = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(other.user.userId);
      const outsider = await createFrontUser();
      tracker.userIds.push(outsider.userId);

      let phase: 'wait' | 'scaned' = 'wait';
      setWechatStatusHandler(mock, () => ({
        body: { ret: 0, status: phase === 'scaned' ? 'scaned' : 'wait' },
      }));
      const started0 = await startWechatQrSession(
        userA.token,
        connection.id,
        adminHeaders,
        tracker,
      );
      const s0Session = await readQrSessionRedis(started0.qrId);
      expect(s0Session).toBeTruthy();
      const template = {
        userId: s0Session!.userId,
        tenantId: s0Session!.tenantId,
        appConnectionId: s0Session!.appConnectionId,
      };

      // ② 自然到期合成会话（无后台 poller）
      const expiredQrId = String(oid());
      recordQrSession(tracker, expiredQrId);
      await setQrSessionRedisForTest(
        expiredQrId,
        {
          ...template,
          status: 'PENDING',
          qrContent: 'expired-content',
          qrImageDataUrl: 'data:image/png;base64,AA',
          pollToken: 'expired-poll-token',
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
          errorCode: null,
        },
        120_000,
      );
      const expired1 = await queryWechatQrSession(userA.token, expiredQrId, adminHeaders);
      expect(expired1).toMatchObject({
        status: 'EXPIRED',
        errorCode: 'IM_QR_AUTH_EXPIRED',
        qrContent: null,
        qrImageDataUrl: null,
      });
      const expiredSession = await readQrSessionRedis(expiredQrId);
      expect(expiredSession).toMatchObject({
        status: 'EXPIRED',
        errorCode: 'IM_QR_AUTH_EXPIRED',
        qrContent: null,
        qrImageDataUrl: null,
      });
      expect(expiredSession!.pollToken ?? null).toBeNull();
      const expiredTtl = await readQrTtlMs(expiredQrId);
      expect(expiredTtl).toBeGreaterThan(0);
      expect(expiredTtl).toBeLessThanOrEqual(65_000);
      const expired2 = await queryWechatQrSession(userA.token, expiredQrId, adminHeaders);
      expect(expired2.status).toBe('EXPIRED');
      expect(
        wechatStatusRequests(mock).some(
          (r) => r.query.qrcode === 'expired-poll-token' || r.query.qrcode === 'expired-content',
        ),
      ).toBe(false);

      // ③ 旧格式会话（缺 pollToken）
      const legacyQrId = String(oid());
      recordQrSession(tracker, legacyQrId);
      const legacySession: StoredQrSessionForTest = {
        ...template,
        status: 'PENDING',
        qrContent: 'legacy-content',
        qrImageDataUrl: 'data:image/png;base64,AA',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        errorCode: null,
      };
      await setQrSessionRedisForTest(legacyQrId, legacySession, 300_000);
      const legacyPayload = await queryWechatQrSession(userA.token, legacyQrId, adminHeaders);
      expect(legacyPayload).toMatchObject({
        status: 'EXPIRED',
        errorCode: 'IM_QR_AUTH_EXPIRED',
        qrContent: null,
        qrImageDataUrl: null,
      });
      const convergedLegacy = await readQrSessionRedis(legacyQrId);
      expect(convergedLegacy).toMatchObject({
        status: 'EXPIRED',
        errorCode: 'IM_QR_AUTH_EXPIRED',
        qrContent: null,
        qrImageDataUrl: null,
      });
      expect(await getRedis().exists(qrLeaseKey(legacyQrId))).toBe(0);
      expect(
        wechatStatusRequests(mock).some((r) => r.query.qrcode === 'legacy-content'),
      ).toBe(false);

      // ④ 非终态剩余 TTL（缩短 expiresAt/TTL 后 SCANNED 写回按剩余时间）
      const shortenedExpiresAt = new Date(Date.now() + 120_000).toISOString();
      await setQrSessionRedisForTest(
        started0.qrId,
        {
          ...(s0Session as StoredQrSessionForTest),
          expiresAt: shortenedExpiresAt,
        },
        120_000,
      );
      phase = 'scaned';
      const scanned = await waitForWechatQrStatus(
        userA.token,
        started0.qrId,
        (p) => p.status === 'SCANNED',
        20_000,
        adminHeaders,
      );
      expect(scanned.status).toBe('SCANNED');
      const scannedSession = await readQrSessionRedis(started0.qrId);
      expect(scannedSession).toMatchObject({
        status: 'SCANNED',
        expiresAt: shortenedExpiresAt,
      });
      expect(scannedSession!.qrContent).toBeTruthy();
      expect(scannedSession!.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);
      const remainingTtl = await readQrTtlMs(started0.qrId);
      expect(remainingTtl).toBeGreaterThan(100_000);
      expect(remainingTtl).toBeLessThanOrEqual(130_000);

      // ⑤ 归属/不存在/未登录
      expect(
        (await queryWechatQrSessionError(other.user.token, started0.qrId, other.headers)).message,
      ).toBe('IM_QR_AUTH_NOT_FOUND');
      expect(
        (await queryWechatQrSessionError(outsider.token, started0.qrId)).message,
      ).toBe('IM_QR_AUTH_NOT_FOUND');
      expect(
        (await queryWechatQrSessionError(userA.token, String(oid()), adminHeaders)).message,
      ).toBe('IM_QR_AUTH_NOT_FOUND');
      expect((await queryWechatQrSessionError('', started0.qrId)).message).toBe('Not authenticated');
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR6 外部租约持有/释放后懒接续；确认锁短暂占用重试且只确认一次',
    async () => {
      mock = await startImPlatformMockServer();
      const { user, connection } = await createPersonalFixture();
      const externalUserId = `wx-lease-${rand()}`;
      const botToken = `wx-bot-lease-${rand()}`;
      const externalUserId2 = `wx-lock-${rand()}`;
      const botToken2 = `wx-bot-lock-${rand()}`;
      let mode: 'wait' | 'confirm1' | 'confirm2' = 'wait';
      setWechatStatusHandler(mock, () => {
        if (mode === 'confirm1') {
          return {
            body: {
              ret: 0,
              status: 'confirmed',
              bot_token: botToken,
              ilink_bot_id: `ilink-lease-${rand()}`,
              ilink_user_id: externalUserId,
              nickname: `WeChat Lease ${rand()}`,
            },
          };
        }
        if (mode === 'confirm2') {
          return {
            body: {
              ret: 0,
              status: 'confirmed',
              bot_token: botToken2,
              ilink_bot_id: `ilink-lock-${rand()}`,
              ilink_user_id: externalUserId2,
              nickname: `WeChat Lock ${rand()}`,
            },
          };
        }
        return { body: { ret: 0, status: 'wait' } };
      });
      const started = await startWechatQrSession(user.token, connection.id, undefined, tracker);
      const leaseKey = qrLeaseKey(started.qrId);
      await waitForRedisKey(leaseKey, 15_000);
      const initialLeaseTtl = await pttlMs(leaseKey);
      expect(initialLeaseTtl).toBeGreaterThan(30_000);
      expect(initialLeaseTtl).toBeLessThanOrEqual(65_000);
      const pollToken = (await readQrSessionRedis(started.qrId))!.pollToken!;
      await waitFor(
        async () => wechatStatusRequests(mock!).some((r) => r.query.qrcode === pollToken),
        15_000,
        200,
      );
      // 模拟其他副本持有租约
      await getRedis().set(leaseKey, 'other-token', 'PX', 60_000);
      // 覆盖两个 800ms 观察窗口（> loop 正常 1000ms 间隔），确保本地循环续租失败并退出
      await waitQuiet(mock, statusRequestForToken(pollToken));
      await waitNoNewRequests(mock, statusRequestForToken(pollToken), 800);
      const countBeforeQuery = wechatStatusRequests(mock).length;
      const whileHeld = await queryWechatQrSession(user.token, started.qrId);
      expect(whileHeld.status).toBe('PENDING');
      expect(await getRedis().get(leaseKey)).toBe('other-token');
      expect(wechatStatusRequests(mock).length).toBe(countBeforeQuery);

      // 模拟原持有者崩溃租约释放 → 读路径懒接续
      await getRedis().del(leaseKey);
      mode = 'confirm1';
      const trigger = await queryWechatQrSession(user.token, started.qrId);
      expect(trigger.status).toBe('PENDING');
      const confirmed = await waitForWechatQrStatus(
        user.token,
        started.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
      );
      expect(confirmed.status).toBe('CONFIRMED');
      const binding = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(binding._id));
      const cred = decryptWechatCredentialForTest(
        binding.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(cred.bot_token).toBe(botToken);
      await waitForRedisKeyGone(leaseKey, 10_000);

      // ② 确认锁短暂占用（初始 wait 确保锁先于 confirmed 写入）
      const fixture2 = await createPersonalFixture();
      mode = 'wait';
      const started2 = await startWechatQrSession(
        fixture2.user.token,
        fixture2.connection.id,
        undefined,
        tracker,
      );
      await waitForRedisKey(qrLeaseKey(started2.qrId), 15_000);
      const lockKey2 = qrLockKey(started2.qrId);
      await getRedis().set(lockKey2, 'other-lock', 'PX', 1_500);
      mode = 'confirm2';
      const confirmed2 = await waitForWechatQrStatus(
        fixture2.user.token,
        started2.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
      );
      expect(confirmed2.status).toBe('CONFIRMED');
      const db = await getDb();
      const bindings = await db
        .collection('imuserbindings')
        .find({
          appConnectionId: oid(fixture2.connection.id),
          platform: 'WECHAT',
          status: 'ACTIVE',
        })
        .toArray();
      expect(bindings).toHaveLength(1);
      expect(bindings[0].externalUserId).toBe(externalUserId2);
      tracker.bindingIds.push(String(bindings[0]._id));
      await waitForRedisKey(`im:gateway:lease:wechat:${String(bindings[0]._id)}`, 20_000);
      await waitForRedisKeyGone(qrLeaseKey(started2.qrId), 10_000);
      await waitFor(async () => (await pttlMs(lockKey2)) <= 0, 5_000, 200);
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR7 等待期停用/删除收敛 FAILED；启动失败白名单；重新生成独立会话互不影响',
    async () => {
      mock = await startImPlatformMockServer();
      const userA = await createFrontUser();
      tracker.userIds.push(userA.userId);
      const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
      tracker.tenantIds.push(team.tenantId);
      const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
      const connectionA = await createWechatConnection(userA.token, adminHeaders);
      tracker.connectionIds.push(connectionA.id);
      const dev = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(dev.user.userId);
      const outsider = await createFrontUser();
      tracker.userIds.push(outsider.userId);

      let qrcodeCounter = 0;
      setWechatQrcodeHandler(mock, () => {
        qrcodeCounter += 1;
        return {
          body: {
            ret: 0,
            qrcode: `poll-token-wqr7-${qrcodeCounter}-${rand()}`,
            qrcode_img_content: `https://liteapp.weixin.qq.com/q/wqr7-${qrcodeCounter}-${rand()}`,
          },
        };
      });
      let mode: 'wait' | 'routed' | 'confirmB' = 'wait';
      let tokenA = '';
      let tokenB = '';
      const externalUserIdB = `wx-user-b-${rand()}`;
      const botTokenB = `wx-bot-b-${rand()}`;
      setWechatStatusHandler(mock, (req) => {
        if (mode === 'routed') {
          if (req.query.qrcode === tokenA) return { body: { ret: 0, status: 'scaned' } };
          if (req.query.qrcode === tokenB) return { body: { ret: 0, status: 'wait' } };
          return { body: { ret: 0, status: 'wait' } };
        }
        if (mode === 'confirmB' && req.query.qrcode === tokenB) {
          return {
            body: {
              ret: 0,
              status: 'confirmed',
              bot_token: botTokenB,
              ilink_bot_id: `ilink-bot-b-${rand()}`,
              ilink_user_id: externalUserIdB,
              nickname: `WeChat B ${rand()}`,
            },
          };
        }
        return { body: { ret: 0, status: 'wait' } };
      });

      // ① dev 发起会话，等待租约与后台轮询
      const started1 = await startWechatQrSession(
        dev.user.token,
        connectionA.id,
        dev.headers,
        tracker,
      );
      await waitForRedisKey(qrLeaseKey(started1.qrId), 15_000);
      const token1 = (await readQrSessionRedis(started1.qrId))!.pollToken!;
      await waitFor(
        async () => wechatStatusRequests(mock!).some((r) => r.query.qrcode === token1),
        15_000,
        200,
      );

      // ② 管理员停用接入 → 会话 FAILED + Im connection not enabled
      await gql(
        IM_MUTATIONS.updateImAppConnection,
        { id: connectionA.id, input: { enabled: false } },
        userA.token,
        adminHeaders,
      );
      const failed = await waitForWechatQrStatus(
        dev.user.token,
        started1.qrId,
        (p) => p.status === 'FAILED',
        20_000,
        dev.headers,
      );
      expect(failed.status).toBe('FAILED');
      expect(failed.errorCode).toBe('Im connection not enabled');
      expect(failed.qrContent).toBeNull();
      expect(failed.qrImageDataUrl).toBeNull();
      await expectTerminalQrSession(started1.qrId, 'FAILED', 'Im connection not enabled');
      await waitForRedisKeyGone(qrLeaseKey(started1.qrId), 10_000);
      const db = await getDb();
      expect(
        await db.collection('imuserbindings').countDocuments({
          appConnectionId: oid(connectionA.id),
          platform: 'WECHAT',
        }),
      ).toBe(0);

      // ③ 启动失败白名单（停用/删除/跨租户/不存在/非 WECHAT），零会话残留
      const disabledErr = await startWechatQrSessionError(
        dev.user.token,
        connectionA.id,
        dev.headers,
      );
      expect(disabledErr.message).toBe('Im connection not enabled');

      await gql(
        IM_MUTATIONS.updateImAppConnection,
        { id: connectionA.id, input: { enabled: true } },
        userA.token,
        adminHeaders,
      );
      const connectionB = await createWechatConnection(userA.token, adminHeaders);
      tracker.connectionIds.push(connectionB.id);
      await gql(
        IM_MUTATIONS.updateImAppConnection,
        { id: connectionB.id, input: { enabled: false } },
        userA.token,
        adminHeaders,
      );
      const keysBeforeErrors = (await getRedis().keys('im:wechat:qr:*')).sort();
      expect(
        (await startWechatQrSessionError(dev.user.token, connectionB.id, dev.headers)).message,
      ).toBe('Im connection not enabled');
      await gql(
        IM_MUTATIONS.updateImAppConnection,
        { id: connectionB.id, input: { enabled: true } },
        userA.token,
        adminHeaders,
      );
      await gql(IM_MUTATIONS.deleteImAppConnection, { id: connectionB.id }, userA.token, adminHeaders);
      expect(
        (await startWechatQrSessionError(dev.user.token, connectionB.id, dev.headers)).message,
      ).toBe('Im connection not found');
      expect(
        (await startWechatQrSessionError(outsider.token, connectionA.id)).message,
      ).toBe('Im connection not found');
      expect(
        (await startWechatQrSessionError(userA.token, String(oid()), adminHeaders)).message,
      ).toBe('Im connection not found');
      const slack = await createImConnection(
        userA.token,
        {
          platform: 'SLACK',
          name: `slack-wqr7-${rand()}`,
          mode: 'EVENTS_API',
          credentials: [
            { key: 'botToken', secret: `xoxb-${rand()}` },
            { key: 'signingSecret', secret: `sign-${rand()}` },
          ],
        },
        adminHeaders,
      );
      tracker.connectionIds.push(slack.id);
      expect(
        (await startWechatQrSessionError(dev.user.token, slack.id, dev.headers)).message,
      ).toBe('IM_NOT_SUPPORTED');
      const keysAfterErrors = (await getRedis().keys('im:wechat:qr:*')).sort();
      expect(keysAfterErrors).toEqual(keysBeforeErrors);

      // ④ 重新生成独立会话：不同 qrId/pollToken/租约，各自轮询
      mode = 'wait';
      const startedA = await startWechatQrSession(
        dev.user.token,
        connectionA.id,
        dev.headers,
        tracker,
      );
      const sessionA = await readQrSessionRedis(startedA.qrId);
      tokenA = sessionA!.pollToken!;
      const startedB = await startWechatQrSession(
        dev.user.token,
        connectionA.id,
        dev.headers,
        tracker,
      );
      const sessionB = await readQrSessionRedis(startedB.qrId);
      tokenB = sessionB!.pollToken!;
      expect(startedA.qrId).not.toBe(startedB.qrId);
      expect(tokenA).toBeTruthy();
      expect(tokenB).toBeTruthy();
      expect(tokenA).not.toBe(tokenB);

      mode = 'routed';
      const scanned = await waitForWechatQrStatus(
        dev.user.token,
        startedA.qrId,
        (p) => p.status === 'SCANNED',
        20_000,
        dev.headers,
      );
      expect(scanned.qrContent).toBeNull();
      expect(scanned.qrImageDataUrl).toBeNull();
      const pendingB = await queryWechatQrSession(dev.user.token, startedB.qrId, dev.headers);
      expect(pendingB.status).toBe('PENDING');
      expect(await getRedis().exists(qrLeaseKey(startedA.qrId))).toBe(1);
      expect(await getRedis().exists(qrLeaseKey(startedB.qrId))).toBe(1);

      mode = 'confirmB';
      const confirmedB = await waitForWechatQrStatus(
        dev.user.token,
        startedB.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
        dev.headers,
      );
      expect(confirmedB.status).toBe('CONFIRMED');
      const bindingB = await waitForImBinding({
        appConnectionId: oid(connectionA.id),
        platform: 'WECHAT',
        externalUserId: externalUserIdB,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(bindingB._id));
      expect(String(bindingB.userId)).toBe(dev.user.userId);
      const credB = decryptWechatCredentialForTest(
        bindingB.wechatCredentialEncrypted as EncryptedWechatCredential,
      );
      expect(credB.bot_token).toBe(botTokenB);
      expect(
        wechatStatusRequests(mock).some((r) => r.query.qrcode === tokenA),
      ).toBe(true);
      expect(
        wechatStatusRequests(mock).some((r) => r.query.qrcode === tokenB),
      ).toBe(true);

      // ⑤ qrIdA 状态不被 B 覆盖，DB 仅 B 一条 ACTIVE
      const stillA = await queryWechatQrSession(dev.user.token, startedA.qrId, dev.headers);
      expect(stillA.status).toBe('SCANNED');
      expect(
        await db.collection('imuserbindings').countDocuments({
          appConnectionId: oid(connectionA.id),
          userId: oid(dev.user.userId),
          platform: 'WECHAT',
          status: 'ACTIVE',
        }),
      ).toBe(1);
    },
    T,
  );

  it.skipIf(NEED_MOCK_DB_REDIS)(
    'API-WQR8 契约形状/错误白名单零回归、凭据零回显、管理员/他人隔离、非 WECHAT 不受影响',
    async () => {
      mock = await startImPlatformMockServer();
      const user = await createFrontUser();
      tracker.userIds.push(user.userId);

      const intro = await gql<any>(
        `query Wqr8Introspection {
          payload: __type(name: "WechatQrAuthPayload") { fields { name } }
          status: __type(name: "WechatQrAuthStatus") { enumValues { name } }
          binding: __type(name: "ImUserBinding") { fields { name } }
        }`,
        undefined,
        user.token,
      );
      const payloadFields = intro.payload.fields.map((f: any) => f.name).sort();
      expect(payloadFields).toEqual(
        ['qrId', 'status', 'qrContent', 'qrImageDataUrl', 'expiresAt', 'errorCode'].sort(),
      );
      expect(intro.status.enumValues.map((v: any) => v.name).sort()).toEqual(
        ['PENDING', 'SCANNED', 'CONFIRMED', 'EXPIRED', 'FAILED'].sort(),
      );
      const bindingFields = intro.binding.fields.map((f: any) => f.name).sort();
      expect(bindingFields).toEqual(
        [
          'id',
          'platform',
          'appConnectionId',
          'appName',
          'externalUserId',
          'displayName',
          'bindMethod',
          'status',
          'credentialSet',
          'boundAt',
          'lastUsedAt',
          'revokedAt',
        ].sort(),
      );

      // 请求不存在的 pollToken 字段 → GraphQL validation error
      const badField = await gqlRaw(
        'query BadQrField($qrId: ID!) { wechatQrAuthSession(qrId: $qrId) { qrId pollToken } }',
        { qrId: String(oid()) },
        user.token,
      );
      expect(badField.errors?.length).toBeGreaterThan(0);
      expect(badField.errors![0]!.message).toContain('pollToken');
      expect(JSON.stringify(badField.errors)).not.toContain('internal error');

      // ③ 完整扫码到 CONFIRMED，扫描响应不泄露凭据/轮询 token/密文
      const connection = await createWechatConnection(user.token);
      tracker.connectionIds.push(connection.id);
      const pollToken = `poll-token-wqr8-${rand()}`;
      const botToken = `wx-bot-${rand()}`;
      const ilinkBotId = `ilink-bot-${rand()}`;
      const externalUserId = `wx-user-8-${rand()}`;
      const baseUrl = 'https://ilink.example.com/base';
      setWechatQrcodeHandler(mock, () => ({
        body: {
          ret: 0,
          qrcode: pollToken,
          qrcode_img_content: `https://liteapp.weixin.qq.com/q/wqr8-${rand()}`,
        },
      }));
      let phase8: 'wait' | 'confirmed' = 'wait';
      setWechatStatusHandler(mock, () => {
        if (phase8 === 'wait') return { body: { ret: 0, status: 'wait' } };
        return {
          body: {
            ret: 0,
            status: 'confirmed',
            bot_token: botToken,
            ilink_bot_id: ilinkBotId,
            ilink_user_id: externalUserId,
            nickname: `WeChat 8 ${rand()}`,
            baseurl: baseUrl,
          },
        };
      });
      const started = await startWechatQrSession(user.token, connection.id, undefined, tracker);
      phase8 = 'confirmed';
      const confirmed = await waitForWechatQrStatus(
        user.token,
        started.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
      );
      expect(confirmed.status).toBe('CONFIRMED');
      const binding = await waitForImBinding({
        appConnectionId: oid(connection.id),
        platform: 'WECHAT',
        externalUserId,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(binding._id));
      const encrypted = binding.wechatCredentialEncrypted as EncryptedWechatCredential;
      const parsedCred = decryptWechatCredentialForTest(encrypted);
      expect(parsedCred).toEqual({
        bot_token: botToken,
        ilink_bot_id: ilinkBotId,
        base_url: baseUrl,
      });

      const bindingsResp = await gql<{ imUserBindings: any[] }>(
        IM_QUERIES.imUserBindings,
        { platform: 'WECHAT' },
        user.token,
      );
      const listedEntry = bindingsResp.imUserBindings.find((b) => b.id === String(binding._id));
      expect(listedEntry?.credentialSet).toBe(true);
      const bindingsText = JSON.stringify(bindingsResp);
      for (const sensitive of [
        botToken,
        ilinkBotId,
        baseUrl,
        pollToken,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        'wx-bot-',
        'ilink-bot-',
      ]) {
        expect(bindingsText).not.toContain(sensitive);
      }

      const connectionsResp = await gql<{ imAppConnections: any[] }>(
        IM_QUERIES.imAppConnections,
        undefined,
        user.token,
      );
      const connEntry = connectionsResp.imAppConnections.find((c) => c.id === connection.id);
      expect(connEntry?.configuredCredentials).toEqual([]);
      expect(connEntry?.status).toBeTruthy();
      const connectionsText = JSON.stringify(connectionsResp);
      for (const sensitive of [
        botToken,
        ilinkBotId,
        baseUrl,
        pollToken,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        'credentialsEncrypted',
      ]) {
        expect(connectionsText).not.toContain(sensitive);
      }

      const sessionResp = await queryWechatQrSession(user.token, started.qrId);
      expect(sessionResp).toMatchObject({
        status: 'CONFIRMED',
        qrContent: null,
        qrImageDataUrl: null,
        errorCode: null,
      });
      const sessionText = JSON.stringify(sessionResp);
      for (const sensitive of [
        botToken,
        ilinkBotId,
        baseUrl,
        pollToken,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
      ]) {
        expect(sessionText).not.toContain(sensitive);
      }

      // ④ 团队场景：管理员/其他成员不能读取发起者会话或成员凭据
      const adminUser = await createFrontUser();
      tracker.userIds.push(adminUser.userId);
      const team = await createTeamWorkspaceFixture(adminUser.token, adminUser.username, 'admin');
      tracker.tenantIds.push(team.tenantId);
      const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
      const teamConnection = await createWechatConnection(adminUser.token, adminHeaders);
      tracker.connectionIds.push(teamConnection.id);
      const dev = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(dev.user.userId);
      const anotherDev = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
      tracker.userIds.push(anotherDev.user.userId);
      const teamExternalUserId = `wx-user-8-team-${rand()}`;
      const teamBotToken = `wx-bot-team-${rand()}`;
      setWechatStatusHandler(mock, () => ({
        body: {
          ret: 0,
          status: 'confirmed',
          bot_token: teamBotToken,
          ilink_bot_id: `ilink-bot-team-${rand()}`,
          ilink_user_id: teamExternalUserId,
          nickname: `WeChat Team ${rand()}`,
        },
      }));
      const teamStarted = await startWechatQrSession(
        dev.user.token,
        teamConnection.id,
        dev.headers,
        tracker,
      );
      await waitForWechatQrStatus(
        dev.user.token,
        teamStarted.qrId,
        (p) => p.status === 'CONFIRMED',
        25_000,
        dev.headers,
      );
      const teamBinding = await waitForImBinding({
        appConnectionId: oid(teamConnection.id),
        platform: 'WECHAT',
        externalUserId: teamExternalUserId,
        status: 'ACTIVE',
      });
      tracker.bindingIds.push(String(teamBinding._id));
      expect(
        (await queryWechatQrSessionError(adminUser.token, teamStarted.qrId, adminHeaders)).message,
      ).toBe('IM_QR_AUTH_NOT_FOUND');
      expect(
        (
          await queryWechatQrSessionError(
            anotherDev.user.token,
            teamStarted.qrId,
            anotherDev.headers,
          )
        ).message,
      ).toBe('IM_QR_AUTH_NOT_FOUND');
      const adminBindings = await gql<{ imUserBindings: any[] }>(
        IM_QUERIES.imUserBindings,
        { platform: 'WECHAT' },
        adminUser.token,
        adminHeaders,
      );
      expect(adminBindings.imUserBindings.some((b) => b.id === String(teamBinding._id))).toBe(false);
      expect(JSON.stringify(adminBindings)).not.toContain(teamBotToken);

      // ⑤ 非 WECHAT 接入不受影响
      const slack = await createImConnection(
        adminUser.token,
        {
          platform: 'SLACK',
          name: `slack-wqr8-${rand()}`,
          mode: 'EVENTS_API',
          credentials: [
            { key: 'botToken', secret: `xoxb-${rand()}` },
            { key: 'signingSecret', secret: `sign-${rand()}` },
          ],
        },
        adminHeaders,
      );
      tracker.connectionIds.push(slack.id);
      expect(
        (await startWechatQrSessionError(dev.user.token, slack.id, dev.headers)).message,
      ).toBe('IM_NOT_SUPPORTED');
      expect(
        (await queryWechatQrSessionError(dev.user.token, String(oid()), dev.headers)).message,
      ).toBe('IM_QR_AUTH_NOT_FOUND');

      // ⑥ 启动失败错误响应不含内部错误/堆栈/上游原文/敏感值
      const upstreamSecret = `upstream-secret-${rand()}`;
      setWechatQrcodeHandler(mock, () => ({
        status: 500,
        body: { ret: -1, err: upstreamSecret, qrcode: `leaky-qrcode-${rand()}` },
      }));
      const startError = await startWechatQrSessionError(
        dev.user.token,
        teamConnection.id,
        dev.headers,
      );
      expect(startError.message).toBe('IM_QR_AUTH_NOT_FOUND');
      const errorText = JSON.stringify(startError);
      expect(errorText).not.toContain('internal error');
      expect(errorText).not.toContain('stack');
      expect(errorText).not.toContain(upstreamSecret);
      expect(errorText).not.toContain('leaky-qrcode');
    },
    T,
  );
});
