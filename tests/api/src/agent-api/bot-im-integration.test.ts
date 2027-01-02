import crypto from 'node:crypto';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  AGENT_API_BASE,
  HAS_IM_PLATFORM_MOCK,
  HAS_MONGO,
  HAS_REDIS,
  IM_MOCK_URLS,
  IM_MUTATIONS,
  IM_QUERIES,
  addTeamMember,
  assertImEnv,
  buildFeishuEncryptedBody,
  buildWeComEncryptedBody,
  cleanupImFixtures,
  closeMongo,
  closeRedis,
  createFrontUser,
  createImBot,
  createImConnection,
  createSlackConnection,
  createTeamUser,
  createTeamWorkspaceFixture,
  createWorkspace,
  createTracker,
  createWechatConnection,
  deriveQqPublicKey,
  encryptWecomMessage,
  feishuCredentials,
  findOutbox,
  getDb,
  getImCallback,
  getRedis,
  gql,
  gqlError,
  instantiateWorkflow,
  listIndexes,
  oid,
  postImCallback,
  qqCredentials,
  qqQuotaDateKey,
  registerFakeController,
  seedOutbox,
  simpleWorkflowNodes,
  slackCredentials,
  signQqRequest,
  signSlackRequest,
  startImPlatformMockServer,
  waitFor,
  waitForImBinding,
  waitForOutboxDelivery,
  waitForRedisKey,
  waitForRedisKeyGone,
  wakeWorker,
  wecomCredentials,
  wecomSignature,
  workflowInstantiateInput,
  type ImCleanupTracker,
  type ImPlatformMock,
} from './bot-im-integration-support.js';


const NEED_MOCK = !HAS_IM_PLATFORM_MOCK;
const NEED_DB = !HAS_MONGO;
const NEED_REDIS = !HAS_REDIS;
const NEED_MOCK_DB = NEED_MOCK || NEED_DB;
const NEED_MOCK_DB_REDIS = NEED_MOCK || NEED_DB || NEED_REDIS;
const T = 60_000;

async function dbOrNull(collection: string, filter: Record<string, unknown>): Promise<Record<string, any> | null> {
  const db = await getDb();
  return (await db.collection(collection).findOne(filter)) as Record<string, any> | null;
}

async function waitForQrSessionStatus(
  token: string,
  qrId: string,
  predicate: (payload: any) => boolean,
  headers?: Record<string, string>,
  timeoutMs = 25_000,
): Promise<any> {
  let last: any = null;
  const result = await waitFor(
    async () => {
      const res = await gql<any>(IM_QUERIES.wechatQrAuthSession, { qrId }, token, headers);
      last = res.wechatQrAuthSession;
      return predicate(last) ? last : null;
    },
    timeoutMs,
    200,
  );
  if (!result) {
    throw new Error(
      `waitForQrSessionStatus timeout qrId=${qrId} status=${last?.status ?? 'none'} errorCode=${last?.errorCode ?? 'none'}`,
    );
  }
  return result;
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

async function createSlackWithSecret(
  token: string,
  headers?: Record<string, string>,
  mode: 'EVENTS_API' | 'SOCKET_MODE' = 'EVENTS_API',
  extra: { publicConfig?: Record<string, unknown>; credentials?: Array<{ key: string; secret: string }> } = {},
): Promise<{ connection: any; secret: string; botToken: string; appToken?: string }> {
  const secret = `sign-${crypto.randomBytes(8).toString('hex')}`;
  const botToken = `xoxb-${crypto.randomBytes(4).toString('hex')}`;
  const appToken = `xapp-${crypto.randomBytes(6).toString('hex')}`;
  const connection = await createImConnection(
    token,
    {
      platform: 'SLACK',
      name: `slack-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      mode,
      ...(extra.publicConfig ? { publicConfig: extra.publicConfig } : {}),
      credentials: [
        { key: 'botToken', secret: botToken },
        { key: 'signingSecret', secret },
        ...(mode === 'SOCKET_MODE' ? [{ key: 'appToken', secret: appToken }] : []),
        ...(extra.credentials ?? []),
      ],
    },
    headers,
  );
  tracker.connectionIds.push(connection.id);
  return {
    connection,
    secret,
    botToken,
    ...(mode === 'SOCKET_MODE' ? { appToken } : {}),
  };
}

async function createQqWithSecret(
  token: string,
  headers?: Record<string, string>,
): Promise<{ connection: any; botSecret: string; appId: string; publicKey: string }> {
  const botSecret = crypto.randomBytes(32).toString('hex');
  const appId = `qq-app-${Date.now().toString(36)}`;
  const publicKey = deriveQqPublicKey(botSecret);
  const connection = await createImConnection(
    token,
    {
      platform: 'QQ',
      name: `qq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      mode: 'WEBHOOK',
      publicConfig: { appId, publicKey, interactiveButtons: false },
      credentials: [
        { key: 'appSecret', secret: `qq-secret-${crypto.randomBytes(4).toString('hex')}` },
        { key: 'botSecret', secret: botSecret },
      ],
    },
    headers,
  );
  tracker.connectionIds.push(connection.id);
  return { connection, botSecret, appId, publicKey };
}

async function createWecomWithSecret(
  token: string,
  headers?: Record<string, string>,
): Promise<{ connection: any; tokenSecret: string; aesKey: string; corpId: string }> {
  const tokenSecret = `wc-token-${crypto.randomBytes(4).toString('hex')}`;
  const aesKey = crypto.randomBytes(32).toString('base64').slice(0, 43);
  const corpId = `corp-${Date.now().toString(36)}`;
  const connection = await createImConnection(
    token,
    {
      platform: 'WECOM',
      name: `wecom-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      mode: 'WEBHOOK',
      publicConfig: { corpId, agentId: '1000002' },
      credentials: [
        { key: 'corpSecret', secret: `corp-secret-${crypto.randomBytes(4).toString('hex')}` },
        { key: 'token', secret: tokenSecret },
        { key: 'encodingAesKey', secret: aesKey },
      ],
    },
    headers,
  );
  tracker.connectionIds.push(connection.id);
  return { connection, tokenSecret, aesKey, corpId };
}

async function createFeishuWithSecret(
  token: string,
  headers?: Record<string, string>,
): Promise<{ connection: any; verificationToken: string; encryptKey: string; appId: string }> {
  const verificationToken = `vt-${crypto.randomBytes(6).toString('hex')}`;
  const encryptKey = crypto.randomBytes(32).toString('base64').slice(0, 43);
  const appId = `cli_${crypto.randomBytes(4).toString('hex')}`;
  const connection = await createImConnection(
    token,
    {
      platform: 'FEISHU',
      name: `feishu-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
      mode: 'WEBHOOK',
      publicConfig: { appId },
      credentials: [
        { key: 'appSecret', secret: `fs-${crypto.randomBytes(4).toString('hex')}` },
        { key: 'verificationToken', secret: verificationToken },
        { key: 'encryptKey', secret: encryptKey },
      ],
    },
    headers,
  );
  tracker.connectionIds.push(connection.id);
  return { connection, verificationToken, encryptKey, appId };
}

async function sendSlackMessageEvent(
  connectionId: string,
  secret: string,
  payload: Record<string, unknown>,
  options: { eventId?: string; timestamp?: string; badSignature?: boolean; query?: string } = {},
): Promise<Response> {
  const signed = signSlackRequest(secret, payload, {
    timestamp: options.timestamp,
    badSignature: options.badSignature,
  });
  return postImCallback(connectionId, '/slack/events', signed.rawBody, signed.headers, options.query ?? '');
}

async function bindViaSlackLink(params: {
  token: string;
  headers?: Record<string, string>;
  connectionId: string;
  connectionSecret: string;
  externalUserId: string;
  tag?: string;
}): Promise<Record<string, any>> {
  const codeData = await gql<{ generateImUserLinkCode: any }>(
    IM_MUTATIONS.generateImUserLinkCode,
    { appConnectionId: params.connectionId },
    params.token,
    params.headers,
  );
  const tag = params.tag ?? crypto.randomBytes(4).toString('hex');
  const res = await sendSlackMessageEvent(params.connectionId, params.connectionSecret, {
    type: 'event_callback',
    event_id: `Ev-link-${tag}`,
    team_id: 'T1',
    event: {
      type: 'message',
      user: params.externalUserId,
      channel: `D-${params.externalUserId}`,
      channel_type: 'im',
      text: `/zag link ${codeData.generateImUserLinkCode.code}`,
      ts: `${Date.now()}.1`,
    },
  });
  expect(res.status).toBe(200);
  return waitForImBinding({
    appConnectionId: oid(params.connectionId),
    platform: 'SLACK',
    externalUserId: params.externalUserId,
    status: 'ACTIVE',
  });
}

async function bindViaQqLink(params: {
  token: string;
  headers?: Record<string, string>;
  connectionId: string;
  botSecret: string;
  externalUserId: string;
  tag?: string;
}): Promise<Record<string, any>> {
  const codeData = await gql<{ generateImUserLinkCode: any }>(
    IM_MUTATIONS.generateImUserLinkCode,
    { appConnectionId: params.connectionId },
    params.token,
    params.headers,
  );
  const signed = signQqRequest(params.botSecret, {
    op: 0,
    id: `qq-link-${params.tag ?? crypto.randomBytes(4).toString('hex')}`,
    t: 'C2C_MESSAGE_CREATE',
    d: {
      id: `qq-msg-${crypto.randomBytes(4).toString('hex')}`,
      content: `/zag link ${codeData.generateImUserLinkCode.code}`,
      author: { user_openid: params.externalUserId, username: 'QQUser' },
    },
  });
  const res = await postImCallback(params.connectionId, '/qq/events', signed.rawBody, signed.headers);
  expect(res.status).toBe(200);
  return waitForImBinding({
    appConnectionId: oid(params.connectionId),
    platform: 'QQ',
    externalUserId: params.externalUserId,
    status: 'ACTIVE',
  });
}

async function waitSlackRequest(
  predicate: (req: any) => boolean,
  timeoutMs = 25_000,
): Promise<any> {
  let found: any = null;
  await waitFor(
    () => {
      const hit = mock!.requests.find(
        (req) => (req.path.endsWith('/chat.postMessage') || req.path.endsWith('/chat.update')) && predicate(req),
      );
      if (hit) found = hit;
      return hit;
    },
    timeoutMs,
    250,
  );
  if (!found) throw new Error('slack request not found');
  return found;
}

describe('API-IM 契约集成', () => {
  it.skipIf(NEED_DB)('API-IM1 租户管理员接入 CRUD/平台模式/凭据零回显/软删同名重建/管理员门禁', async () => {
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    const headers = { 'x-workspace-id': team.globalWorkspaceId };

    const slackEvents = await createImConnection(user.token, {
      platform: 'SLACK',
      name: 'slack-events',
      mode: 'EVENTS_API',
      credentials: slackCredentials(),
    }, headers);
    tracker.connectionIds.push(slackEvents.id);
    expect(slackEvents.configuredCredentials.sort()).toEqual(['botToken', 'signingSecret']);
    expect(slackEvents.callbackEndpoints.map((e: any) => e.purpose)).toEqual(['EVENTS', 'INTERACTIONS', 'OAUTH_CALLBACK']);
    expect(JSON.stringify(slackEvents)).not.toContain('credentialsEncrypted');
    expect(JSON.stringify(slackEvents)).not.toContain('xoxb-');

    const slackSocket = await createImConnection(user.token, {
      platform: 'SLACK',
      name: 'slack-socket',
      mode: 'SOCKET_MODE',
      credentials: slackCredentials({ appToken: `xapp-${crypto.randomBytes(4).toString('hex')}` }),
    }, headers);
    tracker.connectionIds.push(slackSocket.id);
    expect(slackSocket.callbackEndpoints).toEqual([]);

    const feishu = await createImConnection(user.token, {
      platform: 'FEISHU',
      name: 'feishu-hook',
      mode: 'WEBHOOK',
      publicConfig: { appId: `cli_${crypto.randomBytes(4).toString('hex')}` },
      credentials: feishuCredentials(),
    }, headers);
    tracker.connectionIds.push(feishu.id);
    expect(feishu.callbackEndpoints.map((e: any) => e.purpose)).toEqual(['EVENTS', 'CARD_CALLBACK', 'OAUTH_CALLBACK']);
    const feishuLong = await createImConnection(user.token, {
      platform: 'FEISHU',
      name: 'feishu-long',
      mode: 'LONG_CONNECTION',
      publicConfig: { appId: `cli_${crypto.randomBytes(4).toString('hex')}` },
      credentials: feishuCredentials(),
    }, headers);
    tracker.connectionIds.push(feishuLong.id);
    expect(feishuLong.callbackEndpoints).toEqual([]);

    const qq = await createImConnection(user.token, {
      platform: 'QQ',
      name: 'qq-hook',
      mode: 'WEBHOOK',
      publicConfig: { appId: `qq-${crypto.randomBytes(3).toString('hex')}` },
      credentials: qqCredentials(),
    }, headers);
    tracker.connectionIds.push(qq.id);
    expect(qq.callbackEndpoints.map((e: any) => e.purpose)).toEqual(['EVENTS']);
    const qqWs = await createImConnection(user.token, {
      platform: 'QQ',
      name: 'qq-ws',
      mode: 'WEBSOCKET',
      publicConfig: { appId: `qq-${crypto.randomBytes(3).toString('hex')}` },
      credentials: qqCredentials(),
    }, headers);
    tracker.connectionIds.push(qqWs.id);
    expect(qqWs.callbackEndpoints).toEqual([]);

    const wechat = await createWechatConnection(user.token, headers);
    tracker.connectionIds.push(wechat.id);
    expect(wechat.configuredCredentials).toEqual([]);
    expect(wechat.callbackEndpoints).toEqual([]);
    const db = await getDb();
    const wechatDoc = await db.collection('imappconnections').findOne({ _id: oid(wechat.id) });
    expect(wechatDoc?.credentialsEncrypted).toBeNull();

    const wecomWs = await createImConnection(user.token, {
      platform: 'WECOM',
      name: 'wecom-ws',
      mode: 'WECOM_WS',
      publicConfig: { corpId: `corp-${crypto.randomBytes(3).toString('hex')}`, agentId: '1000002' },
      credentials: wecomCredentials(),
    }, headers);
    tracker.connectionIds.push(wecomWs.id);
    expect(wecomWs.callbackEndpoints).toEqual([]);
    const wecomHook = await createImConnection(user.token, {
      platform: 'WECOM',
      name: 'wecom-hook',
      mode: 'WEBHOOK',
      publicConfig: { corpId: `corp-${crypto.randomBytes(3).toString('hex')}`, agentId: '1000002' },
      credentials: wecomCredentials(),
    }, headers);
    tracker.connectionIds.push(wecomHook.id);
    expect(wecomHook.callbackEndpoints.map((e: any) => e.purpose)).toEqual(['EVENTS']);

    const slackDoc = await db.collection('imappconnections').findOne({ _id: oid(slackEvents.id) });
    expect(slackDoc?.credentialsEncrypted).toMatchObject({ iv: expect.any(String), ciphertext: expect.any(String), tag: expect.any(String) });
    expect(slackDoc?.credentialKeys.sort()).toEqual(['botToken', 'signingSecret']);
    expect(slackDoc?.credentialsUpdatedAt).toBeTruthy();

    // 非法配置
    expect((await gqlError(IM_MUTATIONS.createImAppConnection, {
      input: { platform: 'SLACK', name: 'bad-mode', mode: 'WEBHOOK', credentials: slackCredentials() },
    }, user.token, headers)).message).toBe('IM_INVALID_CONNECTION_MODE');
    expect((await gqlError(IM_MUTATIONS.createImAppConnection, {
      input: { platform: 'SLACK', name: 'missing-creds', mode: 'EVENTS_API', credentials: [{ key: 'botToken', secret: 'x' }] },
    }, user.token, headers)).message).toBe('im credentials required');
    expect((await gqlError(IM_MUTATIONS.createImAppConnection, {
      input: { platform: 'SLACK', name: 'unknown-key', mode: 'EVENTS_API', credentials: [...slackCredentials(), { key: 'nope', secret: 'x' }] },
    }, user.token, headers)).message).toBe('im credential key invalid');
    expect((await gqlError(IM_MUTATIONS.createImAppConnection, {
      input: { platform: 'WECHAT', name: 'wechat-creds', mode: 'ILINK_POLLING', credentials: [{ key: 'botToken', secret: 'x' }] },
    }, user.token, headers)).message).toBe('IM_INVALID_CONFIGURATION');
    expect((await gqlError(IM_MUTATIONS.createImAppConnection, {
      input: { platform: 'SLACK', name: 'slack-events', mode: 'EVENTS_API', credentials: slackCredentials() },
    }, user.token, headers)).message).toBe('IM_INVALID_CONFIGURATION');

    // 更新名称/凭据轮换
    const beforeCipher = slackDoc?.credentialsEncrypted.ciphertext;
    const updated = await gql<{ updateImAppConnection: any }>(
      IM_MUTATIONS.updateImAppConnection,
      {
        id: slackEvents.id,
        input: {
          name: 'slack-events-2',
          publicConfig: {},
          credentials: [{ key: 'botToken', secret: `xoxb-rot-${crypto.randomBytes(4).toString('hex')}` }],
        },
      },
      user.token,
      headers,
    );
    expect(updated.updateImAppConnection.name).toBe('slack-events-2');
    expect(updated.updateImAppConnection.configuredCredentials.sort()).toEqual(['botToken', 'signingSecret']);
    const afterCipher = (await db.collection('imappconnections').findOne({ _id: oid(slackEvents.id) }))?.credentialsEncrypted.ciphertext;
    expect(afterCipher).not.toBe(beforeCipher);

    // 软删 + 同名重建
    const deleted = await gql<{ deleteImAppConnection: boolean }>(
      IM_MUTATIONS.deleteImAppConnection,
      { id: slackEvents.id },
      user.token,
      headers,
    );
    expect(deleted.deleteImAppConnection).toBe(true);
    const deletedDoc = await db.collection('imappconnections').findOne({ _id: oid(slackEvents.id) });
    expect(deletedDoc?.deletedAt).toBeTruthy();
    expect(deletedDoc?.enabled).toBe(false);
    const recreated = await createImConnection(user.token, {
      platform: 'SLACK',
      name: 'slack-events-2',
      mode: 'EVENTS_API',
      credentials: slackCredentials(),
    }, headers);
    tracker.connectionIds.push(recreated.id);

    // 管理门禁：developer 不可访问管理接口，未登录 Not authenticated
    const dev = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(dev.user.userId);
    const devHeaders = dev.headers;
    expect((await gqlError(IM_QUERIES.imAppConnections, undefined, dev.user.token, devHeaders)).message).toBe('IM_ADMIN_REQUIRED');
    expect((await gqlError(IM_MUTATIONS.createImAppConnection, {
      input: { platform: 'SLACK', name: 'dev-connection', mode: 'EVENTS_API', credentials: slackCredentials() },
    }, dev.user.token, devHeaders)).message).toBe('IM_ADMIN_REQUIRED');
    expect((await gqlError(IM_QUERIES.imAppConnections)).message).toBe('Not authenticated');
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM2 接入启停/凭据增量/连通测试（含 WECHAT 无凭据语义）', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const slack = await createSlackWithSecret(user.token);
    const test1 = await gql<{ testImAppConnection: any }>(
      IM_MUTATIONS.testImAppConnection,
      { id: slack.connection.id },
      user.token,
    );
    expect(test1.testImAppConnection.success).toBe(true);
    expect(test1.testImAppConnection.errorCode).toBeNull();
    expect(test1.testImAppConnection.durationMs).toBeGreaterThanOrEqual(0);
    expect(mock.requests.some((r) => r.path.endsWith('/slack/auth.test'))).toBe(true);

    mock.setHandler('/slack/auth.test', () => ({ status: 500, body: { ok: false } }));
    const failed = await gql<{ testImAppConnection: any }>(
      IM_MUTATIONS.testImAppConnection,
      { id: slack.connection.id },
      user.token,
    );
    expect(failed.testImAppConnection.success).toBe(false);
    expect(failed.testImAppConnection.errorCode).toBe('IM_CONNECTIVITY_TEST_FAILED');
    expect(failed.testImAppConnection.errorMessage).not.toContain(slack.secret);

    const wechat = await createWechatConnection(user.token);
    const wechatCheck = await gql<{ testImAppConnection: any }>(
      IM_MUTATIONS.testImAppConnection,
      { id: wechat.id },
      user.token,
    );
    expect(wechatCheck.testImAppConnection.success).toBe(true);
    expect(wechatCheck.testImAppConnection.errorCode).toBeNull();
    expect(wechatCheck.testImAppConnection.errorMessage).toContain('通道配置有效');
    const badBinding = await gql<{ testImAppConnection: any }>(
      IM_MUTATIONS.testImAppConnection,
      { id: wechat.id, testUserBindingId: oid().toString() },
      user.token,
    );
    expect(badBinding.testImAppConnection.success).toBe(false);
    expect(badBinding.testImAppConnection.errorCode).toBe('IM_CONNECTIVITY_TEST_FAILED');
    expect(mock.requests.some((r) => r.path.endsWith('/wechat/ilink/bot/sendmessage'))).toBe(false);

    const updated = await gql<{ updateImAppConnection: any }>(
      IM_MUTATIONS.updateImAppConnection,
      { id: slack.connection.id, input: { enabled: false } },
      user.token,
    );
    expect(updated.updateImAppConnection.enabled).toBe(false);
    expect((await gqlError(IM_MUTATIONS.testImAppConnection, { id: slack.connection.id }, user.token)).message).toBe('Im connection not enabled');
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM3 绑定码 /zag link 生命周期/冲突/解绑/未绑定引导/查询隔离', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const slack = await createSlackWithSecret(user.token, adminHeaders);

    const codeData = await gql<{ generateImUserLinkCode: any }>(
      IM_MUTATIONS.generateImUserLinkCode,
      { appConnectionId: slack.connection.id },
      user.token,
      adminHeaders,
    );
    expect(codeData.generateImUserLinkCode.instruction).toContain('/zag link');
    const signed = signSlackRequest(slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-link-1',
      team_id: 'T1',
      event: { type: 'message', user: 'U-1', channel: 'D-U-1', channel_type: 'im', text: `/zag link ${codeData.generateImUserLinkCode.code}`, ts: '170.1' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', signed.rawBody, signed.headers)).status).toBe(200);
    const binding = await waitForImBinding({
      appConnectionId: oid(slack.connection.id), platform: 'SLACK', externalUserId: 'U-1', status: 'ACTIVE',
    });
    tracker.bindingIds.push(String(binding._id));
    expect(String(binding.userId)).toBe(user.userId);
    expect(binding.bindMethod).toBe('LINK_CODE');
    expect(binding.boundAt).toBeTruthy();
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('绑定成功'));

    // 同一码二次使用失败
    const replay = signSlackRequest(slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-link-2',
      team_id: 'T1',
      event: { type: 'message', user: 'U-1', channel: 'D-U-1', channel_type: 'im', text: `/zag link ${codeData.generateImUserLinkCode.code}`, ts: '170.2' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', replay.rawBody, replay.headers)).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('绑定码无效'));
    const db = await getDb();
    expect(await db.collection('imuserbindings').countDocuments({ appConnectionId: oid(slack.connection.id), platform: 'SLACK', externalUserId: 'U-1' })).toBe(1);

    // 同 externalUserId ACTIVE 属他人 → IM_BINDING_CONFLICT
    const other = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(other.user.userId);
    const otherCode = await gql<{ generateImUserLinkCode: any }>(
      IM_MUTATIONS.generateImUserLinkCode,
      { appConnectionId: slack.connection.id },
      other.user.token,
      other.headers,
    );
    const conflictSigned = signSlackRequest(slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-link-3',
      team_id: 'T1',
      event: { type: 'message', user: 'U-1', channel: 'D-U-1', channel_type: 'im', text: `/zag link ${otherCode.generateImUserLinkCode.code}`, ts: '170.3' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', conflictSigned.rawBody, conflictSigned.headers)).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('已绑定到其他用户'));
    const stillA = await db.collection('imuserbindings').findOne({ appConnectionId: oid(slack.connection.id), platform: 'SLACK', externalUserId: 'U-1' });
    expect(String(stillA?.userId)).toBe(user.userId);

    // 查询仅本人可见；B 看不到 A 的绑定
    const aBindings = await gql<{ imUserBindings: any[] }>(IM_QUERIES.imUserBindings, undefined, user.token, adminHeaders);
    expect(aBindings.imUserBindings.length).toBeGreaterThanOrEqual(1);
    const bBindings = await gql<{ imUserBindings: any[] }>(IM_QUERIES.imUserBindings, undefined, other.user.token, other.headers);
    expect(bBindings.imUserBindings).toEqual([]);

    // 命中已绑定频道后，未绑定用户普通消息才回绑定引导；不创建会话/映射
    const imBot = await createImBot(user.token, adminHeaders, team.globalWorkspaceId);
    tracker.botIds.push(imBot.id);
    const bindForGuide = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: imBot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: '*' },
    }, user.token, adminHeaders);
    tracker.channelBindingIds.push(bindForGuide.createBotImChannelBinding.id);
    // 未命中频道的普通 DM 静默忽略（不向任意私聊泄露）
    const ignoredSigned = signSlackRequest(slack.secret, {
      type: 'event_callback', event_id: 'Ev-ignore-1', team_id: 'T1',
      event: { type: 'message', user: 'U-ignored', channel: 'D-ignored', channel_type: 'im', text: 'hi', ts: '170.4' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', ignoredSigned.rawBody, ignoredSigned.headers)).status).toBe(200);
    await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-ignore-1' });
      return ev?.status === 'SKIPPED' ? ev : null;
    }, 25_000, 300);
    const unboundSigned = signSlackRequest(slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-unbound-1',
      team_id: 'T1',
      event: { type: 'message', user: 'U-unbound', channel: 'D-U-unbound', channel_type: 'im', text: '你好', ts: '170.4' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', unboundSigned.rawBody, unboundSigned.headers)).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('尚未绑定'));
    expect(await db.collection('imconversationmappings').countDocuments({ userId: oid(user.userId) })).toBe(0);

    // 解绑清理 + 原标识可再次显式绑定
    const revoked = await gql<{ revokeImUserBinding: boolean }>(
      IM_MUTATIONS.revokeImUserBinding,
      { id: String(binding._id) },
      user.token,
      adminHeaders,
    );
    expect(revoked.revokeImUserBinding).toBe(true);
    const revokedDoc = await db.collection('imuserbindings').findOne({ _id: binding._id });
    expect(revokedDoc?.status).toBe('REVOKED');
    expect(revokedDoc?.revokedAt).toBeTruthy();
    const code2 = await gql<{ generateImUserLinkCode: any }>(
      IM_MUTATIONS.generateImUserLinkCode,
      { appConnectionId: slack.connection.id },
      user.token,
      adminHeaders,
    );
    const rebindSigned = signSlackRequest(slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-link-4',
      team_id: 'T1',
      event: { type: 'message', user: 'U-1', channel: 'D-U-1', channel_type: 'im', text: `/zag link ${code2.generateImUserLinkCode.code}`, ts: '170.5' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', rebindSigned.rawBody, rebindSigned.headers)).status).toBe(200);
    await waitFor(async () => {
      const doc = await db.collection('imuserbindings').findOne({ _id: binding._id });
      return doc?.status === 'ACTIVE' ? doc : null;
    }, 15_000, 250);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM4 个人微信扫码授权/成员级凭据隔离/冲突/解绑清理/轮询租约', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    const adminHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const wechat = await createWechatConnection(user.token, adminHeaders);
    tracker.connectionIds.push(wechat.id);

    const other = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(other.user.userId);

    const initialConfirmedBody = {
      status: 'confirmed',
      bot_token: `wx-bot-${crypto.randomBytes(6).toString('hex')}`,
      ilink_bot_id: 'ilink-bot-1',
      ilink_user_id: 'wx-user-a',
      nickname: 'WeChat A',
    };
    let qrStatusPhase: 'scaned' | 'confirmedInitial' | 'custom' = 'scaned';
    let customQrStatus: Record<string, unknown> = { status: 'wait' };
    mock.setHandler('/wechat/ilink/bot/get_qrcode_status', (req) => {
      if (
        req.method !== 'GET' ||
        !req.query.qrcode ||
        req.headers['ilink-app-clientversion'] !== '1'
      ) {
        return { status: 405, body: { ret: -1 } };
      }
      if (qrStatusPhase === 'scaned') return { body: { ret: 0, status: 'scaned' } };
      if (qrStatusPhase === 'confirmedInitial') return { body: { ret: 0, ...initialConfirmedBody } };
      return { body: { ret: 0, ...customQrStatus } };
    });
    const started = await gql<{ startWechatQrAuth: any }>(
      IM_MUTATIONS.startWechatQrAuth,
      { appConnectionId: wechat.id },
      user.token,
      adminHeaders,
    );
    const qrId = started.startWechatQrAuth.qrId;
    tracker.qrIds.push(qrId);
    expect(started.startWechatQrAuth.status).toBe('PENDING');
    expect(started.startWechatQrAuth.qrContent).toBeTruthy();
    expect(started.startWechatQrAuth.qrImageDataUrl).toMatch(/^data:image\/png;base64,/);

    const scanned = await waitForQrSessionStatus(user.token, qrId, (p) => p.status === 'SCANNED', adminHeaders);
    expect(scanned.qrContent).toBeNull();
    expect(scanned.qrImageDataUrl).toBeNull();
    qrStatusPhase = 'confirmedInitial';
    const confirmed = await waitForQrSessionStatus(user.token, qrId, (p) => p.status === 'CONFIRMED', adminHeaders);
    expect(confirmed.status).toBe('CONFIRMED');
    expect(confirmed.qrContent).toBeNull();
    expect(confirmed.qrImageDataUrl).toBeNull();

    const db = await getDb();
    const bindingA = await waitForImBinding({ appConnectionId: oid(wechat.id), platform: 'WECHAT', externalUserId: 'wx-user-a', status: 'ACTIVE' });
    tracker.bindingIds.push(String(bindingA._id));
    expect(String(bindingA.userId)).toBe(user.userId);
    expect(bindingA.bindMethod).toBe('QR');
    expect(bindingA.wechatCredentialEncrypted).toBeTruthy();
    expect(JSON.stringify(bindingA.wechatCredentialEncrypted)).not.toContain('wx-bot-');
    expect(bindingA.wechatCredentialUpdatedAt).toBeTruthy();
    const connectionDoc = await db.collection('imappconnections').findOne({ _id: oid(wechat.id) });
    expect(connectionDoc?.credentialsEncrypted).toBeNull();
    const listed = await gql<{ imUserBindings: any[] }>(IM_QUERIES.imUserBindings, { platform: 'WECHAT' }, user.token, adminHeaders);
    expect(listed.imUserBindings[0].credentialSet).toBe(true);

    // 非发起人不可读扫码会话
    expect((await gqlError(IM_QUERIES.wechatQrAuthSession, { qrId }, other.user.token, other.headers)).message).toBe('IM_QR_AUTH_NOT_FOUND');

    // 同用户已有 ACTIVE 微信绑定时，扫另一个 ilink_user_id 必须冲突，禁止产生多 ACTIVE / 多 poller
    qrStatusPhase = 'custom';
    customQrStatus = { status: 'confirmed', bot_token: 'wx-bot-a2', ilink_bot_id: 'ilink-bot-a2', ilink_user_id: 'wx-user-a2' };
    const startedA2 = await gql<{ startWechatQrAuth: any }>(IM_MUTATIONS.startWechatQrAuth, { appConnectionId: wechat.id }, user.token, adminHeaders);
    const qrIdA2 = startedA2.startWechatQrAuth.qrId;
    tracker.qrIds.push(qrIdA2);
    const failedA2 = await waitForQrSessionStatus(user.token, qrIdA2, (p) => p.status === 'FAILED', adminHeaders);
    expect(failedA2.errorCode).toBe('IM_BINDING_CONFLICT');
    expect(failedA2.qrContent).toBeNull();
    expect(failedA2.qrImageDataUrl).toBeNull();
    expect(await db.collection('imuserbindings').countDocuments({ tenantId: oid(team.tenantId), userId: oid(user.userId), platform: 'WECHAT', status: 'ACTIVE' })).toBe(1);

    // 同 ilink_user_id 已被 A 绑定 → B 扫码确认冲突
    customQrStatus = { status: 'confirmed', bot_token: 'wx-bot-conflict', ilink_bot_id: 'ilink-bot-2', ilink_user_id: 'wx-user-a' };
    const startedB = await gql<{ startWechatQrAuth: any }>(IM_MUTATIONS.startWechatQrAuth, { appConnectionId: wechat.id }, other.user.token, other.headers);
    const qrIdB = startedB.startWechatQrAuth.qrId;
    tracker.qrIds.push(qrIdB);
    const failedB = await waitForQrSessionStatus(other.user.token, qrIdB, (p) => p.status === 'FAILED', other.headers);
    expect(failedB.errorCode).toBe('IM_BINDING_CONFLICT');
    const stillA = await db.collection('imuserbindings').findOne({ appConnectionId: oid(wechat.id), externalUserId: 'wx-user-a' });
    expect(String(stillA?.userId)).toBe(user.userId);

    // B 绑定另一个 ilink_user_id 独立凭据
    customQrStatus = { status: 'confirmed', bot_token: 'wx-bot-b', ilink_bot_id: 'ilink-bot-b', ilink_user_id: 'wx-user-b' };
    const startedB2 = await gql<{ startWechatQrAuth: any }>(IM_MUTATIONS.startWechatQrAuth, { appConnectionId: wechat.id }, other.user.token, other.headers);
    const qrIdB2 = startedB2.startWechatQrAuth.qrId;
    tracker.qrIds.push(qrIdB2);
    const pollB = await waitForQrSessionStatus(other.user.token, qrIdB2, (p) => p.status === 'CONFIRMED', other.headers);
    expect(pollB.status).toBe('CONFIRMED');
    const bindingB = await waitForImBinding({ appConnectionId: oid(wechat.id), platform: 'WECHAT', externalUserId: 'wx-user-b', status: 'ACTIVE' });
    tracker.bindingIds.push(String(bindingB._id));
    expect(JSON.stringify(bindingB.wechatCredentialEncrypted)).not.toBe(JSON.stringify(bindingA.wechatCredentialEncrypted));

    // 租约存在（按 bindingId 独立）
    await waitForRedisKey(`im:gateway:lease:wechat:${String(bindingA._id)}`);
    await waitForRedisKey(`im:gateway:lease:wechat:${String(bindingB._id)}`);

    // 解绑清理
    await gql(IM_MUTATIONS.revokeImUserBinding, { id: String(bindingA._id) }, user.token, adminHeaders);
    const revoked = await db.collection('imuserbindings').findOne({ _id: bindingA._id });
    expect(revoked?.status).toBe('REVOKED');
    expect(revoked?.wechatCredentialEncrypted).toBeNull();
    expect(revoked?.wechatCursor).toBeNull();
    expect(revoked?.revokedAt).toBeTruthy();
    await waitForRedisKeyGone(`im:gateway:lease:wechat:${String(bindingA._id)}`);
    expect(await getRedis().get(`im:gateway:lease:wechat:${String(bindingB._id)}`)).toBeTruthy();
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM5 OAuth 绑定 start/callback/state 一次性/不支持平台/配置缺失门禁', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    // 缺少 clientId/clientSecret 的 Slack 接入不得展示或启动 OAuth
    const unconfigured = await createSlackWithSecret(user.token);
    const bindableUnconfigured = await gql<{ imBindableApps: any[] }>(IM_QUERIES.imBindableApps, undefined, user.token);
    const unconfApp = bindableUnconfigured.imBindableApps.find((a: any) => a.appConnectionId === unconfigured.connection.id);
    expect(unconfApp.bindMethods).toEqual(['LINK_CODE']);
    expect((await gqlError(IM_MUTATIONS.startImOAuthBinding, { appConnectionId: unconfigured.connection.id }, user.token)).message).toBe('IM_OAUTH_NOT_SUPPORTED');

    const slack = await createSlackWithSecret(user.token, undefined, 'EVENTS_API', {
      publicConfig: { clientId: 'cid-im5' },
      credentials: [{ key: 'clientSecret', secret: 'cs-im5' }],
    });
    const bindableConfigured = await gql<{ imBindableApps: any[] }>(IM_QUERIES.imBindableApps, undefined, user.token);
    const confApp = bindableConfigured.imBindableApps.find((a: any) => a.appConnectionId === slack.connection.id);
    expect(confApp.bindMethods).toEqual(['LINK_CODE', 'OAUTH']);
    const start = await gql<{ startImOAuthBinding: any }>(
      IM_MUTATIONS.startImOAuthBinding,
      { appConnectionId: slack.connection.id },
      user.token,
    );
    const authorizeUrl = new URL(start.startImOAuthBinding.authorizeUrl);
    // 官方 OAuth v2 根域授权地址，且 client_id 非空
    expect(authorizeUrl.pathname.endsWith('/oauth/v2/authorize')).toBe(true);
    expect(authorizeUrl.pathname).not.toContain('/api/oauth/');
    expect(authorizeUrl.searchParams.get('client_id')).toBe('cid-im5');
    const state = authorizeUrl.searchParams.get('state') ?? '';
    expect(state).toBeTruthy();
    const res = await fetch(`${AGENT_API_BASE}/api/im/oauth/${slack.connection.id}/callback?code=test-code&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toContain('imBind=success');
    const binding = await waitForImBinding({ appConnectionId: oid(slack.connection.id), platform: 'SLACK', externalUserId: 'U-OAUTH', status: 'ACTIVE' });
    tracker.bindingIds.push(String(binding._id));
    expect(binding.bindMethod).toBe('OAUTH');
    expect(String(binding.userId)).toBe(user.userId);

    const replay = await fetch(`${AGENT_API_BASE}/api/im/oauth/${slack.connection.id}/callback?code=test-code&state=${encodeURIComponent(state)}`, { redirect: 'manual' });
    expect(replay.status).toBe(302);
    expect(replay.headers.get('location')).toContain('imBind=error');

    const tampered = await fetch(`${AGENT_API_BASE}/api/im/oauth/${slack.connection.id}/callback?code=test-code&state=not-valid`, { redirect: 'manual' });
    expect(tampered.headers.get('location')).toContain('imBind=error');

    // 平台 exchange 返回 401/失败时回调不成功绑定
    const start2 = await gql<{ startImOAuthBinding: any }>(IM_MUTATIONS.startImOAuthBinding, { appConnectionId: slack.connection.id }, user.token);
    const state2 = new URL(start2.startImOAuthBinding.authorizeUrl).searchParams.get('state') ?? '';
    mock.setHandler('/oauth.v2.access', () => ({ status: 401, body: { ok: false, error: 'invalid_client' } }));
    const failedExchange = await fetch(`${AGENT_API_BASE}/api/im/oauth/${slack.connection.id}/callback?code=bad-code&state=${encodeURIComponent(state2)}`, { redirect: 'manual' });
    expect(failedExchange.status).toBe(302);
    expect(failedExchange.headers.get('location')).toContain('imBind=error');

    const qq = await createQqWithSecret(user.token);
    expect((await gqlError(IM_MUTATIONS.startImOAuthBinding, { appConnectionId: qq.connection.id }, user.token)).message).toBe('IM_OAUTH_NOT_SUPPORTED');
  });

  it.skipIf(NEED_MOCK_DB)('API-IM6 频道绑定 CRUD/冲突/默认私聊/WECHAT DM/公开脱敏/硬删/只读/测试消息', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const w1Headers = { 'x-workspace-id': team.workspaceId };
    const slack = await createSlackWithSecret(user.token, globalHeaders);
    const bot = await createImBot(user.token, w1Headers, team.workspaceId);
    tracker.botIds.push(bot.id);
    const bot2 = await createImBot(user.token, w1Headers, team.workspaceId);
    tracker.botIds.push(bot2.id);
    const wechat = await createWechatConnection(user.token, globalHeaders);
    tracker.connectionIds.push(wechat.id);

    const dm = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-1', channelName: '私聊一', redactSensitiveContent: false },
    }, user.token, w1Headers);
    const dmBinding = dm.createBotImChannelBinding;
    tracker.channelBindingIds.push(dmBinding.id);
    expect(dmBinding.redactSensitiveContent).toBe(false);
    expect(dmBinding.platform).toBe('SLACK');
    expect(dmBinding.appName).toBeTruthy();

    const group = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'GROUP', channelId: 'g-1' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(group.createBotImChannelBinding.id);
    expect(group.createBotImChannelBinding.redactSensitiveContent).toBe(true);

    const channel = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'CHANNEL', channelId: 'c-1' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(channel.createBotImChannelBinding.id);

    const defDm = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: '*' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(defDm.createBotImChannelBinding.id);

    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: '*' },
    }, user.token, w1Headers)).message).toBe('BOT_IM_CHANNEL_CONFLICT');
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot2.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-1' },
    }, user.token, w1Headers)).message).toBe('BOT_IM_CHANNEL_CONFLICT');
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'GROUP', channelId: '*' },
    }, user.token, w1Headers)).message).toBe('IM_CHANNEL_ID_INVALID');
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'GROUP', channelId: 'bad id' },
    }, user.token, w1Headers)).message).toBe('IM_CHANNEL_ID_INVALID');

    // WECHAT DM only
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: wechat.id, routeType: 'GROUP', channelId: 'wx-group' },
    }, user.token, w1Headers)).message).toBe('IM_WECHAT_DM_ONLY');
    const wxDm = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: wechat.id, routeType: 'DM', channelId: '*' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(wxDm.createBotImChannelBinding.id);
    expect(wxDm.createBotImChannelBinding.platform).toBe('WECHAT');

    // 公开脱敏不可关闭
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'GROUP', channelId: 'g-2', redactSensitiveContent: false },
    }, user.token, w1Headers)).message).toBe('IM_PUBLIC_CHANNEL_REDACTION_REQUIRED');
    expect((await gqlError(IM_MUTATIONS.updateBotImChannelBinding, {
      id: group.createBotImChannelBinding.id,
      input: { redactSensitiveContent: false },
    }, user.token, w1Headers)).message).toBe('IM_PUBLIC_CHANNEL_REDACTION_REQUIRED');
    const updatedGroup = await gql<any>(IM_MUTATIONS.updateBotImChannelBinding, {
      id: group.createBotImChannelBinding.id,
      input: { channelName: '群组改名', enabled: false },
    }, user.token, w1Headers);
    expect(updatedGroup.updateBotImChannelBinding.channelName).toBe('群组改名');
    expect(updatedGroup.updateBotImChannelBinding.enabled).toBe(false);

    const listed = await gql<any>(IM_QUERIES.botImChannelBindings, { botId: bot.id }, user.token, w1Headers);
    expect(listed.botImChannelBindings.map((b: any) => b.id)).toEqual(expect.arrayContaining([dmBinding.id, defDm.createBotImChannelBinding.id]));

    // 全局只读 developer 写拦截
    const dev = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(dev.user.userId);
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-dev' },
    }, dev.user.token, dev.headers)).message).toBe('global workspace is read-only');

    // 测试消息
    const tested = await gql<any>(IM_MUTATIONS.testBotImChannelBinding, { id: dmBinding.id }, user.token, w1Headers);
    expect(tested.testBotImChannelBinding.success).toBe(true);
    expect(mock.requests.some((r) => r.path.endsWith('/chat.postMessage') && r.json?.channel === 'dm-1')).toBe(true);
    // QQ 官方目标路径：群走 /v2/groups/{group_openid}/messages，频道走 /channels/{channel_id}/messages
    const qq = await createQqWithSecret(user.token, globalHeaders);
    tracker.connectionIds.push(qq.connection.id);
    const qqGroup = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: qq.connection.id, routeType: 'GROUP', channelId: 'qq-group-6' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(qqGroup.createBotImChannelBinding.id);
    const testedQqGroup = await gql<any>(IM_MUTATIONS.testBotImChannelBinding, { id: qqGroup.createBotImChannelBinding.id }, user.token, w1Headers);
    expect(testedQqGroup.testBotImChannelBinding.success).toBe(true);
    expect(mock.requests.some((r) => r.path.endsWith('/v2/groups/qq-group-6/messages'))).toBe(true);
    const qqChannel = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: qq.connection.id, routeType: 'CHANNEL', channelId: 'guild-channel-6' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(qqChannel.createBotImChannelBinding.id);
    const testedQqChannel = await gql<any>(IM_MUTATIONS.testBotImChannelBinding, { id: qqChannel.createBotImChannelBinding.id }, user.token, w1Headers);
    expect(testedQqChannel.testBotImChannelBinding.success).toBe(true);
    expect(mock.requests.some((r) => r.path.endsWith('/channels/guild-channel-6/messages'))).toBe(true);
    mock.setHandler('/slack/chat.postMessage', () => ({ status: 500, body: { ok: false } }));
    const failed = await gql<any>(IM_MUTATIONS.testBotImChannelBinding, { id: dmBinding.id }, user.token, w1Headers);
    expect(failed.testBotImChannelBinding.success).toBe(false);
    expect(failed.testBotImChannelBinding.errorCode).toBe('IM_CHANNEL_TEST_FAILED');
    const wildcardTest = await gql<any>(IM_MUTATIONS.testBotImChannelBinding, { id: defDm.createBotImChannelBinding.id }, user.token, w1Headers);
    expect(wildcardTest.testBotImChannelBinding.success).toBe(false);
    expect(wildcardTest.testBotImChannelBinding.errorCode).toBe('IM_CHANNEL_TEST_FAILED');

    // 硬删除并可重建同路由
    const del = await gql<any>(IM_MUTATIONS.deleteBotImChannelBinding, { id: dmBinding.id }, user.token, w1Headers);
    expect(del.deleteBotImChannelBinding).toBe(true);
    const db = await getDb();
    expect(await db.collection('botimchannelbindings').findOne({ _id: oid(dmBinding.id) })).toBeNull();
    const recreated = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-1' },
    }, user.token, w1Headers);
    tracker.channelBindingIds.push(recreated.createBotImChannelBinding.id);
    expect(recreated.createBotImChannelBinding.id).toBeTruthy();
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM7 DM 匹配矩阵（精确 > 默认、停用不回落、群 @Bot、未绑定忽略）与 Bot 删除级联', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const slack = await createSlackWithSecret(user.token, globalHeaders);
    const botExact = await createImBot(user.token, globalHeaders, team.globalWorkspaceId);
    tracker.botIds.push(botExact.id);
    const botDefault = await createImBot(user.token, globalHeaders, team.globalWorkspaceId);
    tracker.botIds.push(botDefault.id);
    await bindViaSlackLink({ token: user.token, headers: globalHeaders, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-7' });

    const exact = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: botExact.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-1' },
    }, user.token, globalHeaders);
    tracker.channelBindingIds.push(exact.createBotImChannelBinding.id);
    const def = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: botDefault.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: '*' },
    }, user.token, globalHeaders);
    tracker.channelBindingIds.push(def.createBotImChannelBinding.id);
    const groupBinding = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: botExact.id,
      input: { appConnectionId: slack.connection.id, routeType: 'CHANNEL', channelId: 'g-1' },
    }, user.token, globalHeaders);
    tracker.channelBindingIds.push(groupBinding.createBotImChannelBinding.id);

    const sendDm = async (eventId: string, channel: string, text: string) =>
      sendSlackMessageEvent(slack.connection.id, slack.secret, {
        type: 'event_callback',
        event_id: eventId,
        team_id: 'T1',
        event: { type: 'message', user: 'U-7', channel, channel_type: 'im', text, ts: `${Date.now()}.${Math.random()}` },
      });
    expect((await sendDm('Ev-dm1', 'dm-1', 'hello exact')).status).toBe(200);
    await waitFor(async () => {
      const db = await getDb();
      return db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'dm-1', botId: oid(botExact.id), status: 'ACTIVE' });
    }, 25_000, 300);
    expect((await sendDm('Ev-dm2', 'dm-2', 'hello default')).status).toBe(200);
    await waitFor(async () => {
      const db = await getDb();
      return db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'dm-2', botId: oid(botDefault.id), status: 'ACTIVE' });
    }, 25_000, 300);

    // 停用精确绑定后不回落默认
    await gql(IM_MUTATIONS.updateBotImChannelBinding, {
      id: exact.createBotImChannelBinding.id,
      input: { enabled: false },
    }, user.token, globalHeaders);
    expect((await sendDm('Ev-dm1-off', 'dm-1', 'should ignore')).status).toBe(200);
    await waitFor(async () => {
      const db = await getDb();
      const event = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-dm1-off' });
      return event?.status === 'SKIPPED' ? event : null;
    }, 25_000, 300);
    const db = await getDb();
    expect(await db.collection('imconversationmappings').countDocuments({ userId: oid(user.userId), channelId: 'dm-1' })).toBe(1);

    // 群组未 @ 忽略，@ 后精确路由
    const groupPlain = await sendSlackMessageEvent(slack.connection.id, slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-g-plain',
      team_id: 'T1',
      event: { type: 'message', user: 'U-7', channel: 'g-1', channel_type: 'channel', text: 'plain hello', ts: '171.1' },
    });
    expect(groupPlain.status).toBe(200);
    await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-g-plain' });
      return ev?.status === 'SKIPPED' ? ev : null;
    }, 25_000, 300);
    const groupMention = await sendSlackMessageEvent(slack.connection.id, slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-g-mention',
      team_id: 'T1',
      event: { type: 'app_mention', user: 'U-7', channel: 'g-1', channel_type: 'channel', text: '<@UBOT> hi', ts: '171.2' },
    });
    expect(groupMention.status).toBe(200);
    await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'g-1', status: 'ACTIVE' }), 25_000, 300);
    const plainMappingCount = await db.collection('imconversationmappings').countDocuments({ userId: oid(user.userId), channelId: 'g-1' });
    expect(plainMappingCount).toBe(1);

    // Bot 删除级联：硬删绑定并将映射置 CLOSED
    const del = await gql<{ deleteBot: boolean }>(
      'mutation DeleteBot($id: ID!) { deleteBot(id: $id) }',
      { id: botExact.id },
      user.token,
      globalHeaders,
    );
    expect(del.deleteBot).toBe(true);
    expect(await db.collection('botimchannelbindings').countDocuments({ botId: oid(botExact.id) })).toBe(0);
    expect(await db.collection('imconversationmappings').countDocuments({ botId: oid(botExact.id), status: { $ne: 'CLOSED' } })).toBe(0);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM8 原始字节回调验签/解密/时间窗/challenge/OpCode13/echostr/幂等/停用拒绝', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const slack = await createSlackWithSecret(user.token);
    const feishu = await createFeishuWithSecret(user.token);
    const qq = await createQqWithSecret(user.token);
    const wecom = await createWecomWithSecret(user.token);

    // Slack 合法事件 + 重复幂等 + 篡改/过窗 + challenge
    const slackPayload = {
      type: 'event_callback', event_id: 'Ev-im8-slack', team_id: 'T1',
      event: { type: 'message', user: 'U-8', channel: 'D-8', channel_type: 'im', text: 'hello', ts: '172.1' },
    };
    const s1 = signSlackRequest(slack.secret, slackPayload);
    expect((await postImCallback(slack.connection.id, '/slack/events', s1.rawBody, s1.headers)).status).toBe(200);
    expect((await postImCallback(slack.connection.id, '/slack/events', s1.rawBody, s1.headers)).status).toBe(200);
    const db = await getDb();
    await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'Ev-im8-slack' }), 10_000, 200);
    expect(await db.collection('iminboundevents').countDocuments({ externalEventId: 'Ev-im8-slack' })).toBe(1);
    const storedEvent = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-im8-slack' });
    const storedPayloadText = JSON.stringify(storedEvent?.payload ?? {});
    expect(storedPayloadText).not.toContain('context_token');
    expect(storedPayloadText).not.toContain('hello');
    expect(storedPayloadText).not.toContain('"text"');
    expect(storedPayloadText).not.toContain('actionToken');
    expect(Buffer.byteLength(storedPayloadText, 'utf8')).toBeLessThanOrEqual(64 * 1024);
    expect((await postImCallback(slack.connection.id, '/slack/events', s1.rawBody, { ...s1.headers, 'x-slack-signature': `v0=${'0'.repeat(64)}` })).status).toBe(401);
    const old = signSlackRequest(slack.secret, slackPayload, { timestamp: String(Math.floor(Date.now() / 1000) - 600) });
    expect((await postImCallback(slack.connection.id, '/slack/events', old.rawBody, old.headers)).status).toBe(401);
    const challenge = signSlackRequest(slack.secret, { type: 'url_verification', challenge: 'slack-ch' });
    const chRes = await postImCallback(slack.connection.id, '/slack/events', challenge.rawBody, challenge.headers);
    expect(await chRes.text()).toBe('slack-ch');

    // Feishu challenge + encrypted message + bad signature
    const fChallenge = buildFeishuEncryptedBody({
      verificationToken: feishu.verificationToken, encryptKey: feishu.encryptKey,
      payload: { token: feishu.verificationToken, challenge: 'fe-ch', type: 'url_verification' },
    });
    const fChRes = await postImCallback(feishu.connection.id, '/feishu/events', fChallenge.rawBody, fChallenge.headers);
    expect(fChRes.status).toBe(200);
    expect((await fChRes.json()).challenge).toBe('fe-ch');
    const fBad = buildFeishuEncryptedBody({
      verificationToken: feishu.verificationToken, encryptKey: feishu.encryptKey,
      payload: { token: feishu.verificationToken }, badSignature: true,
    });
    expect((await postImCallback(feishu.connection.id, '/feishu/events', fBad.rawBody, fBad.headers)).status).toBe(401);
    const fMsg = buildFeishuEncryptedBody({
      verificationToken: feishu.verificationToken, encryptKey: feishu.encryptKey,
      payload: {
        token: feishu.verificationToken, schema: '2.0',
        header: { event_id: 'Ev-im8-fe', event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_id: { open_id: 'ou-8' } },
          message: { message_id: 'om-8', chat_id: 'oc-8', chat_type: 'p2p', message_type: 'text', content: JSON.stringify({ text: 'hello feishu' }) },
        },
      },
    });
    expect((await postImCallback(feishu.connection.id, '/feishu/events', fMsg.rawBody, fMsg.headers)).status).toBe(200);
    await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'Ev-im8-fe' }), 10_000, 200);
    // Feishu topic 等非 p2p chat_type 归公开 GROUP：未 @Bot 时被忽略，不得命中默认 DM
    const fTopic = buildFeishuEncryptedBody({
      verificationToken: feishu.verificationToken, encryptKey: feishu.encryptKey,
      payload: {
        token: feishu.verificationToken, schema: '2.0',
        header: { event_id: 'Ev-im8-fe-topic', event_type: 'im.message.receive_v1' },
        event: {
          sender: { sender_id: { open_id: 'ou-topic-8' } },
          message: { message_id: 'om-topic-8', chat_id: 'oc-topic-8', chat_type: 'topic', message_type: 'text', content: JSON.stringify({ text: 'topic no mention' }) },
        },
      },
    });
    expect((await postImCallback(feishu.connection.id, '/feishu/events', fTopic.rawBody, fTopic.headers)).status).toBe(200);
    const topicEvent = await waitFor(async () => {
      const doc = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-im8-fe-topic' });
      return doc?.status === 'SKIPPED' ? doc : null;
    }, 25_000, 300);
    expect(topicEvent?.payload).toMatchObject({ routeTypeHint: 'GROUP', mentionBot: false, channelId: 'oc-topic-8' });
    expect(topicEvent?.lastErrorCode).toBe('IM_CHANNEL_NOT_BOUND');

    // QQ OpCode 13 + 合法消息 + 篡改
    const op13 = signQqRequest(qq.botSecret, { op: 13, d: { plain_token: 'pt-8', event_ts: '1700000000' } });
    const opRes = await postImCallback(qq.connection.id, '/qq/events', op13.rawBody, op13.headers);
    expect(opRes.status).toBe(200);
    const opJson = await opRes.json();
    expect(opJson.plain_token).toBe('pt-8');
    expect(opJson.signature).toMatch(/^[0-9a-f]+$/);
    const qqMsg = signQqRequest(qq.botSecret, {
      op: 0, id: 'qq-ev-8', t: 'MESSAGE_CREATE',
      d: { id: 'qq-msg-8', content: 'hello qq', author: { id: 'qq-u-8' }, channel_id: 'qq-c-8' },
    });
    expect((await postImCallback(qq.connection.id, '/qq/events', qqMsg.rawBody, qqMsg.headers)).status).toBe(200);
    await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'qq-ev-8' }), 10_000, 200);
    expect((await postImCallback(qq.connection.id, '/qq/events', qqMsg.rawBody, { ...qqMsg.headers, 'x-signature-ed25519': '0'.repeat(128) })).status).toBe(401);
    // QQ 官方 v2 私聊/群/频道事件夹具归一化（DM 不把 externalUserId 当 channelId）
    const qqC2c = signQqRequest(qq.botSecret, {
      op: 0, id: 'qq-ev-8-c2c', t: 'C2C_MESSAGE_CREATE',
      d: { id: 'qq-c2c-msg-8', content: 'c2c hi', author: { user_openid: 'qq-c2c-user' } },
    });
    expect((await postImCallback(qq.connection.id, '/qq/events', qqC2c.rawBody, qqC2c.headers)).status).toBe(200);
    const storedC2c = await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'qq-ev-8-c2c' }), 10_000, 200);
    expect(storedC2c?.payload).toMatchObject({ routeTypeHint: 'DM', channelId: null, externalUserId: 'qq-c2c-user' });
    const qqGroup = signQqRequest(qq.botSecret, {
      op: 0, id: 'qq-ev-8-group', t: 'GROUP_AT_MESSAGE_CREATE',
      d: { id: 'qq-group-msg-8', content: '<@!bot> group hi', group_openid: 'qq-group-openid-8', author: { member_openid: 'qq-group-member' } },
    });
    expect((await postImCallback(qq.connection.id, '/qq/events', qqGroup.rawBody, qqGroup.headers)).status).toBe(200);
    const storedGroup = await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'qq-ev-8-group' }), 10_000, 200);
    expect(storedGroup?.payload).toMatchObject({ routeTypeHint: 'GROUP', channelId: 'qq-group-openid-8', mentionBot: true });

    // WeCom GET echostr + POST encrypted event + 错误签名
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = 'wecom-nonce-8';
    const echoEncrypt = encryptWecomMessage('echo-8', wecom.aesKey, wecom.corpId);
    const echoSig = wecomSignature(wecom.tokenSecret, ts, nonce, echoEncrypt);
    const echoRes = await getImCallback(
      wecom.connection.id,
      '/wecom/events',
      `msg_signature=${echoSig}&timestamp=${ts}&nonce=${nonce}&echostr=${encodeURIComponent(echoEncrypt)}`,
    );
    expect(echoRes.status).toBe(200);
    expect(await echoRes.text()).toBe('echo-8');
    const wecomEvent = buildWeComEncryptedBody({
      token: wecom.tokenSecret,
      encodingAesKey: wecom.aesKey,
      message: '<xml><MsgId>wm-8</MsgId><FromUserName>wu-8</FromUserName><MsgType>text</MsgType><Content>hello wecom</Content><ChatId>wu-8</ChatId></xml>',
      timestamp: ts,
      nonce,
    });
    expect((await postImCallback(wecom.connection.id, '/wecom/events', wecomEvent.rawBody, wecomEvent.headers, wecomEvent.query)).status).toBe(200);
    await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'wm-8' }), 10_000, 200);
    const wecomBad = buildWeComEncryptedBody({
      token: wecom.tokenSecret, encodingAesKey: wecom.aesKey, message: '<xml><MsgId>wm-bad</MsgId></xml>', timestamp: ts, nonce, badSignature: true,
    });
    expect((await postImCallback(wecom.connection.id, '/wecom/events', wecomBad.rawBody, wecomBad.headers, wecomBad.query)).status).toBe(401);
    // WeCom 卡片动作 EventKey(Action Token) 不得进入 iminboundevents 任何字段，且回调按加密 XML 返回
    const wecomActionToken = 'WC-ACTION-TOKEN-SECRET-8';
    const wecomAction = buildWeComEncryptedBody({
      token: wecom.tokenSecret,
      encodingAesKey: wecom.aesKey,
      message: `<xml><MsgId>wm-act-8</MsgId><FromUserName>wu-8</FromUserName><MsgType>event</MsgType><Event>template_card_event</Event><EventKey><![CDATA[${JSON.stringify({ at: wecomActionToken })}]]></EventKey><ChatId>wu-8</ChatId></xml>`,
      timestamp: ts,
      nonce: `${nonce}-act`,
    });
    const actionRes = await postImCallback(wecom.connection.id, '/wecom/events', wecomAction.rawBody, wecomAction.headers, wecomAction.query);
    expect(actionRes.status).toBe(200);
    expect(actionRes.headers.get('content-type')).toContain('application/xml');
    expect(await actionRes.text()).toContain('<Encrypt>');
    const wecomRows = await db.collection('iminboundevents').find({ appConnectionId: oid(wecom.connection.id) }).toArray();
    expect(JSON.stringify(wecomRows)).not.toContain(wecomActionToken);

    // 连接不存在/停用统一拒绝
    expect((await postImCallback(oid().toString(), '/slack/events', s1.rawBody, s1.headers)).status).toBe(401);
    await gql(IM_MUTATIONS.updateImAppConnection, { id: slack.connection.id, input: { enabled: false } }, user.token);
    expect((await postImCallback(slack.connection.id, '/slack/events', s1.rawBody, s1.headers)).status).toBe(401);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM9 入站事件箱幂等/Worker 异步处理/TTL/Stream 唤醒/微信 context_token 加密刷新', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const db = await getDb();
    const globalWs = await db.collection('workspaces').findOne({ tenantId: oid(user.userId), type: 'global' });
    const workspaceId = String(globalWs!._id);
    const headers = { 'x-workspace-id': workspaceId };
    const slack = await createSlackWithSecret(user.token, headers);
    const bot = await createImBot(user.token, headers, workspaceId);
    tracker.botIds.push(bot.id);
    const binding = await bindViaSlackLink({ token: user.token, headers, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-9' });
    const dmBinding = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'D-U-9' },
    }, user.token, headers);
    tracker.channelBindingIds.push(dmBinding.createBotImChannelBinding.id);

    const signed = signSlackRequest(slack.secret, {
      type: 'event_callback',
      event_id: 'Ev-im9-1',
      team_id: 'T1',
      event: { type: 'message', user: 'U-9', channel: 'D-U-9', channel_type: 'im', text: 'hello worker', ts: '173.1' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', signed.rawBody, signed.headers)).status).toBe(200);
    const done = await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-im9-1' });
      return ev?.status === 'DONE' ? ev : null;
    }, 25_000, 300);
    expect(done.attempts).toBeGreaterThanOrEqual(1);
    expect(done.processedAt).toBeTruthy();
    // 重复投递仍仅 1 条
    expect((await postImCallback(slack.connection.id, '/slack/events', signed.rawBody, signed.headers)).status).toBe(200);
    expect(await db.collection('iminboundevents').countDocuments({ externalEventId: 'Ev-im9-1' })).toBe(1);
    const streamLen = await getRedis().xlen('im:inbound');
    expect(streamLen).toBeGreaterThan(0);

    // TTL 索引声明 7 天
    const indexes = await listIndexes('iminboundevents');
    const ttl = indexes.find((idx: any) => idx.name === 'ttl_im_inbound_event_created_at');
    expect(ttl?.expireAfterSeconds).toBe(604800);

    // 个人微信长轮询入站刷新成员级 context_token（加密写入 Redis，不入 iminboundevents.payload）
    const wechat = await createWechatConnection(user.token, headers);
    tracker.connectionIds.push(wechat.id);
    let served = false;
    mock.setHandler('/wechat/ilink/bot/getupdates', () => {
      if (served) return { body: { ret: 0, msgs: [], get_updates_buf: 'cursor-9b' } };
      served = true;
      return {
        body: {
          ret: 0,
          get_updates_buf: 'cursor-9a',
          msgs: [{
            message_id: 'wx-msg-9', from_user_id: 'wx-u-9', to_user_id: 'wx-bot-9',
            message_type: 1, item_list: [{ type: 1, text_item: { text: 'hello wechat' } }],
            context_token: 'ctx-secret-9', create_time: Math.floor(Date.now() / 1000),
          }],
        },
      };
    });
    mock.setQrStatuses([{ status: 'confirmed', bot_token: 'wx-bot-token-9', ilink_bot_id: 'ilink-bot-9', ilink_user_id: 'wx-u-9' }]);
    const started = await gql<any>(IM_MUTATIONS.startWechatQrAuth, { appConnectionId: wechat.id }, user.token, headers);
    const qrId9 = started.startWechatQrAuth.qrId;
    tracker.qrIds.push(qrId9);
    const polled = await waitForQrSessionStatus(user.token, qrId9, (p) => p.status === 'CONFIRMED', headers);
    expect(polled.status).toBe('CONFIRMED');
    const wxBinding = await waitForImBinding({ appConnectionId: oid(wechat.id), platform: 'WECHAT', externalUserId: 'wx-u-9', status: 'ACTIVE' });
    tracker.bindingIds.push(String(wxBinding._id));
    const tokenKey = `im:wechat:context-token:${String(wxBinding._id)}`;
    const rawTokenCache = await waitForRedisKey(tokenKey, 25_000);
    expect(rawTokenCache).not.toContain('ctx-secret-9');
    expect(JSON.parse(rawTokenCache)).toMatchObject({ iv: expect.any(String), ciphertext: expect.any(String), tag: expect.any(String) });
    const wxEvent = await waitFor(async () => db.collection('iminboundevents').findOne({ externalEventId: 'wx-msg-9' }), 25_000, 300);
    expect(String(wxEvent?.imUserBindingId)).toBe(String(wxBinding._id));
    expect(JSON.stringify(wxEvent?.payload ?? {})).not.toContain('ctx-secret-9');
    expect(wxEvent?.payload?.sensitiveSidecarRequired).toBe(true);
    // WECHAT 健康按 bindingId 记录并聚合，事件后连接级 lastEventAt 不再恒空
    await waitFor(async () => {
      const conns = await gql<{ imAppConnections: any[] }>(IM_QUERIES.imAppConnections, undefined, user.token, headers);
      const wxConn = conns.imAppConnections.find((c: any) => c.id === wechat.id);
      return wxConn?.lastEventAt ? wxConn : null;
    }, 15_000, 300);

    // sidecar 被淘汰/缺失：Worker 必须按可重试失败处理，不能以空内容标记 DONE
    const missingSidecarId = new oid();
    await db.collection('iminboundevents').insertOne({
      _id: missingSidecarId, userId: oid(user.userId), tenantId: oid(user.userId),
      appConnectionId: oid(slack.connection.id), platform: 'SLACK', externalEventId: 'Ev-missing-sidecar-9',
      eventKind: 'MESSAGE', status: 'PENDING', attempts: 0, nextRetryAt: new Date(), lastErrorCode: null,
      payload: {
        platform: 'SLACK', connectionId: slack.connection.id, externalEventId: 'Ev-missing-sidecar-9',
        eventKind: 'MESSAGE', externalUserId: 'U-9', channelId: 'D-U-9', routeTypeHint: 'DM',
        mentionBot: false, sensitiveSidecarRequired: true,
      },
      createdAt: new Date(), updatedAt: new Date(),
    } as never);
    await getRedis().xadd('im:inbound', '*', 'inboundEventId', String(missingSidecarId), '_meta', '{}');
    const missingFailed = await waitFor(async () => {
      const doc = await db.collection('iminboundevents').findOne({ _id: missingSidecarId });
      return doc?.status === 'FAILED' && doc?.lastErrorCode === 'IM_INBOUND_SENSITIVE_UNAVAILABLE' ? doc : null;
    }, 25_000, 300);
    expect(missingFailed.attempts).toBe(1);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM10 连接级网关租约单活/停用释放/WS 连接', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const slack = await createSlackWithSecret(user.token, undefined, 'SOCKET_MODE');
    const leaseKey = `im:gateway:lease:${slack.connection.id}`;
    await waitForRedisKey(leaseKey, 30_000);
    await waitFor(() => mock!.wsConnectionCount > 0, 20_000, 300);
    expect(mock.wsConnections.get('/slack/ws')?.length ?? 0).toBeGreaterThanOrEqual(1);
    const ws = mock.wsConnections.get('/slack/ws')![0];
    await waitFor(() => ws.readyState === 1, 10_000, 100);
    // Socket Mode 普通事件：先持久化再 ACK
    ws.send(JSON.stringify({
      envelope_id: 'env-im10-event', type: 'events_api',
      payload: {
        type: 'event_callback', event_id: 'Ev-im10-socket', team_id: 'T1',
        event: { type: 'message', user: 'U-10', channel: 'D-10', channel_type: 'im', text: 'socket hi', ts: '171.1' },
      },
    }));
    await waitFor(() => mock!.wsMessages.some((m) => m.path === '/slack/ws' && m.text.includes('env-im10-event')), 20_000, 200);
    expect(await dbOrNull('iminboundevents', { externalEventId: 'Ev-im10-socket' })).toBeTruthy();
    // Socket Mode interactive：同步解析 Action Token，并在 ACK payload 中返回原卡片更新/toast
    ws.send(JSON.stringify({
      envelope_id: 'env-im10-action', type: 'interactive',
      payload: {
        type: 'block_actions', trigger_id: 'trig-im10', user: { id: 'U-10' }, channel: { id: 'D-10' },
        actions: [{ action_id: 'approve', value: JSON.stringify({ at: 'invalid.action.token' }) }],
        message: { ts: '171.2' },
      },
    }));
    const actionAck = await waitFor(() => mock!.wsMessages.find((m) => m.path === '/slack/ws' && m.text.includes('env-im10-action')), 20_000, 200);
    const ackJson = JSON.parse(actionAck.text);
    expect(ackJson.payload).toMatchObject({ replace_original: true });
    expect(Array.isArray(ackJson.payload.blocks)).toBe(true);
    expect(JSON.stringify(ackJson.payload)).toContain('操作凭证无效');
    await gql(IM_MUTATIONS.updateImAppConnection, { id: slack.connection.id, input: { enabled: false } }, user.token);
    await waitForRedisKeyGone(leaseKey, 25_000);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM11 IM 消息驱动 Hosted Bot 双向对话/个人隔离//new/help/忽略规则', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const team = await createTeamWorkspaceFixture(user.token, user.username, 'admin');
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const slack = await createSlackWithSecret(user.token, globalHeaders);
    const bot = await createImBot(user.token, globalHeaders, team.globalWorkspaceId);
    tracker.botIds.push(bot.id);
    const defDm = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: '*' },
    }, user.token, globalHeaders);
    tracker.channelBindingIds.push(defDm.createBotImChannelBinding.id);
    const groupChannel = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'CHANNEL', channelId: 'G-11' },
    }, user.token, globalHeaders);
    tracker.channelBindingIds.push(groupChannel.createBotImChannelBinding.id);

    const other = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(other.user.userId);
    await bindViaSlackLink({ token: user.token, headers: globalHeaders, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-11A' });
    await bindViaSlackLink({ token: other.user.token, headers: other.headers, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-11B' });

    const sendEvent = async (eventId: string, user: string, channel: string, channelType: string, text: string, type = 'message') =>
      sendSlackMessageEvent(slack.connection.id, slack.secret, {
        type: 'event_callback', event_id: eventId, team_id: 'T1',
        event: { type, user, channel, channel_type: channelType, text, ts: `${Date.now()}.${Math.random()}` },
      });
    const db = await getDb();

    // /help 回复包含 /new、/zag link、审批快捷指令
    expect((await sendEvent('Ev-help', 'U-11A', 'D-A', 'im', '/help')).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('/new') && JSON.stringify(r.json ?? {}).includes('/zag link'));

    // A 私聊消息创建个人映射与会话
    expect((await sendEvent('Ev-a1', 'U-11A', 'D-A', 'im', '你好 Bot')).status).toBe(200);
    const mappingA = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'D-A', status: 'ACTIVE' }), 25_000, 300);
    const sessionA1 = String(mappingA!.botSessionId);
    expect(await db.collection('sessions').findOne({ _id: oid(sessionA1), userId: oid(user.userId) })).toBeTruthy();
    // 同一线程/会话复用映射
    expect((await sendEvent('Ev-a2', 'U-11A', 'D-A', 'im', '继续')).status).toBe(200);
    await waitFor(async () => {
      const row = await db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'D-A', status: 'ACTIVE' });
      return row && String(row.botSessionId) === sessionA1 && row.lastInboundAt ? row : null;
    }, 25_000, 300);
    // B 独立映射与会话
    expect((await sendEvent('Ev-b1', 'U-11B', 'D-B', 'im', '你好 B')).status).toBe(200);
    const mappingB = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(other.user.userId), channelId: 'D-B', status: 'ACTIVE' }), 25_000, 300);
    expect(String(mappingB!.botSessionId)).not.toBe(sessionA1);
    // /new 关闭当前映射并设置 force-new，下条消息新会话
    expect((await sendEvent('Ev-new', 'U-11A', 'D-A', 'im', '/new')).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('关闭当前会话'));
    await waitFor(async () => (await getRedis().keys(`im:conv:force-new:${defDm.createBotImChannelBinding.id}:${user.userId}:*`)).length > 0, 10_000, 200);
    await waitFor(async () => {
      const row = await db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'D-A', status: 'ACTIVE' });
      return row ? null : true;
    }, 15_000, 300);
    expect((await sendEvent('Ev-a3', 'U-11A', 'D-A', 'im', '新会话')).status).toBe(200);
    const mappingA2 = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'D-A', status: 'ACTIVE' }), 25_000, 300);
    expect(String(mappingA2!.botSessionId)).not.toBe(sessionA1);

    // 群频道 @Bot 路由且成员个人会话独立
    expect((await sendEvent('Ev-g-a', 'U-11A', 'G-11', 'channel', '<@UBOT> 大家好', 'app_mention')).status).toBe(200);
    expect((await sendEvent('Ev-g-b', 'U-11B', 'G-11', 'channel', '<@UBOT> 我也来', 'app_mention')).status).toBe(200);
    const groupMapA = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'G-11', status: 'ACTIVE' }), 25_000, 300);
    const groupMapB = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(other.user.userId), channelId: 'G-11', status: 'ACTIVE' }), 25_000, 300);
    expect(String(groupMapA!.botSessionId)).not.toBe(String(groupMapB!.botSessionId));
    // 非 @ 消息与未绑定频道忽略
    expect((await sendEvent('Ev-g-plain', 'U-11A', 'G-11', 'channel', 'no mention')).status).toBe(200);
    await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-g-plain' });
      return ev?.status === 'SKIPPED' ? ev : null;
    }, 25_000, 300);
    expect((await sendEvent('Ev-g-none', 'U-11A', 'G-none', 'channel', '<@UBOT> hi', 'app_mention')).status).toBe(200);
    await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-g-none' });
      return ev?.status === 'SKIPPED' ? ev : null;
    }, 25_000, 300);
    // 未知斜杠指令只回 /help 提示，不新建映射/会话
    const beforeSessions = await db.collection('sessions').countDocuments({ userId: oid(user.userId) });
    expect((await sendEvent('Ev-slash', 'U-11A', 'D-A', 'im', '/unknown')).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('未知指令'));
    expect(await db.collection('sessions').countDocuments({ userId: oid(user.userId) })).toBe(beforeSessions);

    // 并发入站同一用户/频道：每会话锁 + ACTIVE 局部唯一索引确保只产生一份 ACTIVE 映射
    await Promise.all([
      sendEvent('Ev-conc-1', 'U-11A', 'D-CONC-11', 'im', '并发一'),
      sendEvent('Ev-conc-2', 'U-11A', 'D-CONC-11', 'im', '并发二'),
    ]);
    const concMapping = await waitFor(async () => db.collection('imconversationmappings').findOne({
      userId: oid(user.userId), channelId: 'D-CONC-11', status: 'ACTIVE',
    }), 25_000, 300);
    await waitFor(async () => {
      const doneCount = await db.collection('iminboundevents').countDocuments({ externalEventId: { $in: ['Ev-conc-1', 'Ev-conc-2'] }, status: 'DONE' });
      return doneCount >= 2 ? doneCount : null;
    }, 25_000, 300);
    expect(await db.collection('imconversationmappings').countDocuments({ userId: oid(user.userId), channelId: 'D-CONC-11', status: 'ACTIVE' })).toBe(1);
    expect(concMapping).toBeTruthy();
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM12 入站权限与可用性：无工作区权脱敏/全局只读 Hosted 放行/未绑定引导', async () => {
    mock = await startImPlatformMockServer();
    const admin = await createFrontUser();
    tracker.userIds.push(admin.userId);
    const team = await createTeamWorkspaceFixture(admin.token, admin.username, 'admin');
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const w1Headers = { 'x-workspace-id': team.workspaceId };
    const slack = await createSlackWithSecret(admin.token, globalHeaders);
    const botW1 = await createImBot(admin.token, w1Headers, team.workspaceId);
    tracker.botIds.push(botW1.id);
    const bindW1 = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: botW1.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'D-E-12' },
    }, admin.token, w1Headers);
    tracker.channelBindingIds.push(bindW1.createBotImChannelBinding.id);
    const botGlobal = await createImBot(admin.token, globalHeaders, team.globalWorkspaceId);
    tracker.botIds.push(botGlobal.id);
    const bindGlobal = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: botGlobal.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'D-D-12' },
    }, admin.token, globalHeaders);
    tracker.channelBindingIds.push(bindGlobal.createBotImChannelBinding.id);

    const e = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(e.user.userId);
    const d = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(d.user.userId);
    await bindViaSlackLink({ token: e.user.token, headers: e.headers, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-E-12' });
    await bindViaSlackLink({ token: d.user.token, headers: d.headers, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-D-12' });
    const db = await getDb();

    // E 同租户但非 W1 成员：统一脱敏拒绝，无会话/无映射
    const eEvent = signSlackRequest(slack.secret, {
      type: 'event_callback', event_id: 'Ev-e-12', team_id: 'T1',
      event: { type: 'message', user: 'U-E-12', channel: 'D-E-12', channel_type: 'im', text: 'hi W1', ts: '174.1' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', eEvent.rawBody, eEvent.headers)).status).toBe(200);
    const deniedEvent = await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-e-12' });
      return ev?.status === 'SKIPPED' && ev?.lastErrorCode === 'IM_WORKSPACE_ACCESS_DENIED' ? ev : null;
    }, 25_000, 300);
    expect(deniedEvent).toBeTruthy();
    expect(await db.collection('imconversationmappings').countDocuments({ userId: oid(e.user.userId) })).toBe(0);
    expect(await db.collection('sessions').countDocuments({ userId: oid(e.user.userId) })).toBe(0);
    const deniedReq = await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('暂无权限'));
    expect(JSON.stringify(deniedReq.json ?? {})).not.toContain('IM 测试 Bot');

    // D 全局工作区 developer 只读：Hosted Bot 对话放行并落消息
    const dEvent = signSlackRequest(slack.secret, {
      type: 'event_callback', event_id: 'Ev-d-12', team_id: 'T1',
      event: { type: 'message', user: 'U-D-12', channel: 'D-D-12', channel_type: 'im', text: '只读也能聊', ts: '174.2' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', dEvent.rawBody, dEvent.headers)).status).toBe(200);
    const dMapping = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(d.user.userId), channelId: 'D-D-12', status: 'ACTIVE' }), 25_000, 300);
    expect(dMapping).toBeTruthy();
    const dSessionId = String(dMapping!.botSessionId);
    await waitFor(async () => db.collection('acpmessages').findOne({ sessionId: oid(dSessionId), direction: 'input' }), 15_000, 300);

    // 未绑定用户只回绑定引导
    const unboundEvent = signSlackRequest(slack.secret, {
      type: 'event_callback', event_id: 'Ev-unbound-12', team_id: 'T1',
      event: { type: 'message', user: 'U-UNBOUND-12', channel: 'D-D-12', channel_type: 'im', text: '你好', ts: '174.3' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', unboundEvent.rawBody, unboundEvent.headers)).status).toBe(200);
    await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('尚未绑定'));
    const unboundEventDoc = await waitFor(async () => {
      const ev = await db.collection('iminboundevents').findOne({ externalEventId: 'Ev-unbound-12' });
      return ev?.status === 'SKIPPED' ? ev : null;
    }, 25_000, 300);
    expect(unboundEventDoc.lastErrorCode).toBe('IM_UNBOUND_USER');
    expect(await db.collection('imconversationmappings').countDocuments({ channelId: 'D-D-12', userId: { $ne: oid(d.user.userId) } })).toBe(0);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM13 阶段进度投影/Throttle/编辑复用/终态深链/公开脱敏/非映射忽略', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const db = await getDb();
    const globalWs = await db.collection('workspaces').findOne({ tenantId: oid(user.userId), type: 'global' });
    const workspaceId = String(globalWs!._id);
    const headers = { 'x-workspace-id': workspaceId };
    const slack = await createSlackWithSecret(user.token, headers);
    const bot = await createImBot(user.token, headers, workspaceId);
    tracker.botIds.push(bot.id);
    await bindViaSlackLink({ token: user.token, headers, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-13' });
    const dm = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'D-13', redactSensitiveContent: true },
    }, user.token, headers);
    tracker.channelBindingIds.push(dm.createBotImChannelBinding.id);
    const signed = signSlackRequest(slack.secret, {
      type: 'event_callback', event_id: 'Ev-13-msg', team_id: 'T1',
      event: { type: 'message', user: 'U-13', channel: 'D-13', channel_type: 'im', text: '开始任务', ts: '175.1' },
    });
    expect((await postImCallback(slack.connection.id, '/slack/events', signed.rawBody, signed.headers)).status).toBe(200);
    const mapping = await waitFor(async () => db.collection('imconversationmappings').findOne({ userId: oid(user.userId), channelId: 'D-13', status: 'ACTIVE' }), 25_000, 300);
    const sessionId = String(mapping!.botSessionId);
    const mappingId = String(mapping!._id);
    const redis = getRedis();
    await redis.publish('session:message', JSON.stringify({
      sessionId,
      message: { direction: 'output', type: 'tool_call', content: { text: 'secret-body-13' } },
    }));
    await waitForRedisKey(`im:progress:${sessionId}:${mappingId}`, 20_000);
    const ttl = await redis.ttl(`im:progress:${sessionId}:${mappingId}`);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(3600);
    const progressReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && JSON.stringify(r.json ?? {}).includes(`/sessions/${sessionId}`)),
      20_000,
      250,
    );
    expect(JSON.stringify(progressReq.json ?? {})).not.toContain('secret-body-13');
    await redis.publish('session:status', JSON.stringify({ sessionId, status: 'idling', promptCompleted: true }));
    const finalReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/chat.update') && JSON.stringify(r.json ?? {}).includes(`/sessions/${sessionId}`)),
      20_000,
      250,
    );
    expect(JSON.stringify(finalReq.json ?? {})).not.toContain('secret-body-13');
    // QQ C2C 入站后阶段/终态进度：resolveTargetForMapping 恢复 externalUserId，必须走 /v2/users/{openid}/messages
    const qq = await createQqWithSecret(user.token, headers);
    tracker.connectionIds.push(qq.connection.id);
    const qqBot = await createImBot(user.token, headers, workspaceId);
    tracker.botIds.push(qqBot.id);
    await bindViaQqLink({ token: user.token, headers, connectionId: qq.connection.id, botSecret: qq.botSecret, externalUserId: 'qquser-13' });
    const qqDm = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: qqBot.id,
      input: { appConnectionId: qq.connection.id, routeType: 'DM', channelId: 'qquser-13' },
    }, user.token, headers);
    tracker.channelBindingIds.push(qqDm.createBotImChannelBinding.id);
    const qqEvent = signQqRequest(qq.botSecret, {
      op: 0, id: 'qq-ev-13-msg', t: 'C2C_MESSAGE_CREATE',
      d: { id: 'qq-msg-13', content: '开始QQ任务', author: { user_openid: 'qquser-13', username: 'QQ13' } },
    });
    expect((await postImCallback(qq.connection.id, '/qq/events', qqEvent.rawBody, qqEvent.headers)).status).toBe(200);
    const qqMapping = await waitFor(async () => db.collection('imconversationmappings').findOne({
      userId: oid(user.userId), platform: 'QQ', channelId: 'qquser-13', status: 'ACTIVE',
    }), 25_000, 300);
    const qqSessionId = String(qqMapping!.botSessionId);
    const qqMappingId = String(qqMapping!._id);
    await redis.publish('session:message', JSON.stringify({
      sessionId: qqSessionId,
      message: { direction: 'output', type: 'tool_call', content: { text: 'qq-secret-body-13' } },
    }));
    const qqProgressReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/qq/v2/users/qquser-13/messages') && String(r.json?.content ?? '').includes(`/sessions/${qqSessionId}`)),
      20_000,
      250,
    );
    expect(JSON.stringify(qqProgressReq.json ?? {})).not.toContain('qq-secret-body-13');
    await redis.publish('session:status', JSON.stringify({ sessionId: qqSessionId, status: 'idling', promptCompleted: true }));
    const qqFinalReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/qq/v2/users/qquser-13/messages') && String(r.json?.content ?? '').includes(`/sessions/${qqSessionId}`) && String(r.json?.content ?? '').includes('任务已完成')),
      20_000,
      250,
    );
    expect(JSON.stringify(qqFinalReq.json ?? {})).not.toContain('qq-secret-body-13');

    // 非映射会话事件不产生平台请求（先等待 QQ 入站触发的后台消息/事件请求落稳）
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    const before = mock.requests.length;
    await redis.publish('session:message', JSON.stringify({
      sessionId: oid().toString(),
      message: { direction: 'output', type: 'tool_call', content: { text: 'unmapped-body' } },
    }));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(mock.requests.length).toBe(before);
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM14 通知 Outbox IM 扇出/偏好门控/target 原因/载荷脱敏', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const slack = await createSlackWithSecret(user.token);
    const binding = await bindViaSlackLink({ token: user.token, headers: undefined, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-14' });
    tracker.bindingIds.push(String(binding._id));
    const db = await getDb();
    const workspace = await db.collection('workspaces').findOne({ tenantId: oid(user.userId), type: 'global' });

    const categories = [
      'PERMISSION_REQUEST', 'ELICITATION_REQUEST', 'HARNESS_LOGIN_REQUEST', 'WORKFLOW_INTERVENTION',
      'WORKGROUP_INTERVENTION', 'SESSION_COMPLETED', 'SESSION_FAILED', 'SESSION_DISCONNECTED',
      'SESSION_REVIEW_REQUESTED', 'AUTOMATION_FAILED',
    ];
    const setPrefs = async (permissionEnabled: boolean) => {
      await gql(
        `mutation UpdateNotificationPreferences($input: NotificationPreferencesInput!) {
          updateNotificationPreferences(input: $input) { categories { category enabled } }
        }`,
        {
          input: {
            categories: categories.map((category) => ({ category, enabled: category === 'PERMISSION_REQUEST' ? permissionEnabled : true })),
            quietHours: { enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' },
            webActiveSuppression: { mode: 'OFF', delaySeconds: 60 },
          },
        },
        user.token,
      );
    };
    const envelope = (eventId: string) => ({
      eventId,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      occurredAt: new Date().toISOString(),
      tenantId: user.userId,
      workspaceId: String(workspace!._id),
      userId: user.userId,
      title: '权限审批待处理',
      summary: '会话请求调用工具权限',
      deepLink: 'http://localhost:5173/sessions/s14',
      data: { sessionId: 's14', todoId: null, interactionId: null, reviewId: null },
    });

    // 偏好关闭 → SKIPPED preference-off
    await setPrefs(false);
    const e1 = 'im14:e1';
    tracker.outboxEventIds.push(e1);
    await seedOutbox({ userId: user.userId, tenantId: user.userId, workspaceId: String(workspace!._id), eventId: e1, eventType: 'todo.created', category: 'PERMISSION_REQUEST', payload: envelope(e1), deliveries: [] } as never);
    await wakeWorker(String((await findOutbox(e1))?._id), e1);
    const off = await waitForOutboxDelivery(e1, (o) => o.deliveries?.length === 1 && o.deliveries[0].status === 'SKIPPED');
    expect(off.deliveries[0]).toMatchObject({ channel: 'SLACK', targetId: oid(binding._id), status: 'SKIPPED', lastError: 'preference-off' });

    // 开启 → 投递成功，targetId 为 ImUserBinding._id
    await setPrefs(true);
    const e2 = 'im14:e2';
    tracker.outboxEventIds.push(e2);
    await seedOutbox({ userId: user.userId, tenantId: user.userId, workspaceId: String(workspace!._id), eventId: e2, eventType: 'todo.created', category: 'PERMISSION_REQUEST', payload: envelope(e2), deliveries: [] } as never);
    await wakeWorker(String((await findOutbox(e2))?._id), e2);
    const delivered = await waitForOutboxDelivery(e2, (o) => o.deliveries?.some((d: any) => d.status === 'DELIVERED'), 30_000);
    expect(delivered.deliveries[0]).toMatchObject({ channel: 'SLACK', targetId: oid(binding._id), status: 'DELIVERED' });
    expect(JSON.stringify(delivered.payload)).not.toContain(slack.secret);
    expect(JSON.stringify(delivered.payload)).not.toContain(slack.botToken);
    expect(mock.requests.some((r) => r.path.endsWith('/chat.postMessage'))).toBe(true);

    // 绑定 REVOKED → im-binding-gone（不是 endpoint-gone）
    await db.collection('imuserbindings').updateOne({ _id: oid(binding._id) }, { $set: { status: 'REVOKED', revokedAt: new Date() } });
    const e3 = 'im14:e3';
    tracker.outboxEventIds.push(e3);
    await seedOutbox({
      userId: user.userId, tenantId: user.userId, workspaceId: String(workspace!._id), eventId: e3, eventType: 'todo.created', category: 'PERMISSION_REQUEST', payload: envelope(e3),
      deliveries: [{ channel: 'SLACK', targetId: String(binding._id), status: 'PENDING' }],
    } as never);
    await wakeWorker(String((await findOutbox(e3))?._id), e3);
    const gone = await waitForOutboxDelivery(e3, (o) => o.deliveries?.[0]?.status === 'SKIPPED');
    expect(gone.deliveries[0].lastError).toBe('im-binding-gone');

    // 连接停用 → im-connection-disabled
    await db.collection('imuserbindings').updateOne({ _id: oid(binding._id) }, { $set: { status: 'ACTIVE', revokedAt: null } });
    await gql(IM_MUTATIONS.updateImAppConnection, { id: slack.connection.id, input: { enabled: false } }, user.token);
    const e4 = 'im14:e4';
    tracker.outboxEventIds.push(e4);
    await seedOutbox({
      userId: user.userId, tenantId: user.userId, workspaceId: String(workspace!._id), eventId: e4, eventType: 'todo.created', category: 'PERMISSION_REQUEST', payload: envelope(e4),
      deliveries: [{ channel: 'SLACK', targetId: String(binding._id), status: 'PENDING' }],
    } as never);
    await wakeWorker(String((await findOutbox(e4))?._id), e4);
    const disabled = await waitForOutboxDelivery(e4, (o) => o.deliveries?.[0]?.status === 'SKIPPED');
    expect(disabled.deliveries[0].lastError).toBe('im-connection-disabled');
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM15 卡片渲染/Action Token 与短码/首节点无打回/AI 失败无动作/Outbox 零令牌', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const db = await getDb();
    const workspace = await db.collection('workspaces').findOne({ tenantId: oid(user.userId), type: 'global' });
    const workspaceId = String(workspace!._id);
    const slack = await createSlackWithSecret(user.token);
    const slackBinding = await bindViaSlackLink({ token: user.token, headers: undefined, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-15' });
    tracker.bindingIds.push(String(slackBinding._id));
    const qq = await createQqWithSecret(user.token);
    const qqBinding = await bindViaQqLink({ token: user.token, headers: undefined, connectionId: qq.connection.id, botSecret: qq.botSecret, externalUserId: 'qquser-15' });
    tracker.bindingIds.push(String(qqBinding._id));
    // 入站白名单载荷保留 displayName（非敏感可恢复字段），/zag link 绑定后昵称不丢失
    expect(qqBinding.displayName).toBe('QQUser');

    const sessionId = oid();
    tracker.sessionIds.push(String(sessionId));
    await db.collection('sessions').insertOne({
      _id: sessionId, userId: oid(user.userId), tenantId: oid(user.userId), workspaceId: oid(workspaceId),
      status: 'idling', title: 'im15', runtimeKind: 'HOSTED_TOOL_LOOP', createdAt: new Date(), updatedAt: new Date(),
    });
    const interactionId = `perm-im15-${crypto.randomBytes(4).toString('hex')}`;
    tracker.interactionIds.push(interactionId);
    await db.collection('sessioninteractions').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), sessionId, interactionId, kind: 'PERMISSION', status: 'PENDING',
      message: '调用工具', options: [
        { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
        { optionId: 'allow_always', name: '始终允许', kind: 'allow_always' },
        { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' },
      ],
      expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), updatedAt: new Date(),
    });

    const payloadBase = (eventId: string, overrides: Record<string, unknown> = {}) => ({
      eventId,
      eventType: 'todo.created',
      category: 'PERMISSION_REQUEST',
      occurredAt: new Date().toISOString(),
      tenantId: user.userId,
      workspaceId,
      userId: user.userId,
      title: '权限审批待处理',
      summary: '请求调用 Bash 工具的执行权限',
      deepLink: `http://localhost:5173/sessions/${String(sessionId)}#interaction-${interactionId}`,
      data: { sessionId: String(sessionId), todoId: null, interactionId, reviewId: null },
      ...overrides,
    });
    const e1 = 'im15:slack';
    tracker.outboxEventIds.push(e1);
    const payload1 = payloadBase(e1);
    await seedOutbox({ userId: user.userId, tenantId: user.userId, workspaceId, eventId: e1, eventType: 'todo.created', category: 'PERMISSION_REQUEST', payload: payload1, deliveries: [] } as never);
    await wakeWorker(String((await findOutbox(e1))?._id), e1);
    const slackReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && JSON.stringify(r.json ?? {}).includes('actions')),
      30_000,
      300,
    );
    const blocks = Array.isArray(slackReq.json?.blocks) ? slackReq.json.blocks : [];
    const actionBlock = blocks.find((b: any) => b.type === 'actions');
    expect(actionBlock?.elements?.length).toBe(3);
    const tokens = actionBlock.elements.map((el: any) => JSON.parse(el.value).at as string);
    const decoded = tokens.map((token: string) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')));
    expect(decoded.map((d: any) => d.action)).toEqual(['allow_once', 'always', 'deny']);
    for (const d of decoded) {
      expect(d.targetKind).toBe('PERMISSION');
      expect(d.interactionId).toBe(interactionId);
      expect(d.userId).toBe(user.userId);
      expect(d.tenantId).toBe(user.userId);
      expect(d.workspaceId).toBe(workspaceId);
      expect(d.bindingId).toBe(String(slackBinding._id));
      expect(d.exp).toBeLessThanOrEqual(Math.floor((Date.now() + 1_800_000 + 5000) / 1000));
    }
    const outbox1 = await findOutbox(e1);
    expect(JSON.stringify(outbox1?.payload)).not.toContain(tokens[0]);

    // AI 失败介入：仅摘要+深链，无动作/短码
    const eAi = 'im15:ai';
    tracker.outboxEventIds.push(eAi);
    await seedOutbox({
      userId: user.userId, tenantId: user.userId, workspaceId, eventId: eAi,
      eventType: 'todo.created', category: 'WORKFLOW_INTERVENTION',
      payload: {
        eventId: eAi, eventType: 'todo.created', category: 'WORKFLOW_INTERVENTION', occurredAt: new Date().toISOString(),
        tenantId: user.userId, workspaceId, userId: user.userId,
        title: '工作流需要人工介入', summary: 'AI 节点会话失败需要人工介入',
        deepLink: 'http://localhost:5173/workflows/wf-ai',
        data: { sessionId: null, todoId: null, interactionId: null, reviewId: null, workflowInstanceId: 'wf-ai', nodeId: 'node-ai', workflowNodeType: 'AI' },
      },
      deliveries: [],
    } as never);
    await wakeWorker(String((await findOutbox(eAi))?._id), eAi);
    const aiReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && JSON.stringify(r.json ?? {}).includes('workflows/wf-ai')),
      30_000,
      300,
    );
    const aiBlocks = Array.isArray(aiReq.json?.blocks) ? aiReq.json.blocks : [];
    expect(aiBlocks.some((b: any) => b.type === 'actions')).toBe(false);
    expect(JSON.stringify(aiReq.json ?? {})).not.toContain('/approve');
    expect(JSON.stringify(aiReq.json ?? {})).toContain('workflows/wf-ai');

    // QQ 文本降级：短时效一次性短码（Redis TTL + 绑定字段）
    const eQq = 'im15:qq';
    tracker.outboxEventIds.push(eQq);
    await seedOutbox({ userId: user.userId, tenantId: user.userId, workspaceId, eventId: eQq, eventType: 'todo.created', category: 'PERMISSION_REQUEST', payload: payloadBase(eQq), deliveries: [] } as never);
    await wakeWorker(String((await findOutbox(eQq))?._id), eQq);
    const qqReq = await waitFor(
      () => mock!.requests.find((r) => /\/qq\/v2\/users\/qquser-15\/messages$/.test(r.path) && String(r.json?.content ?? '').includes('/approve')),
      30_000,
      300,
    );
    const content = String(qqReq.json.content);
    expect(content).toContain('/approve');
    expect(content).toContain('/deny');
    const codeMatch = /\/approve ([A-Z0-9]{10})/.exec(content);
    expect(codeMatch).toBeTruthy();
    const code = codeMatch![1];
    const rawCode = await getRedis().get(`im:action:code:${code}`);
    expect(rawCode).toBeTruthy();
    const codePayload = JSON.parse(rawCode!);
    expect(codePayload).toMatchObject({
      targetKind: 'PERMISSION', interactionId, userId: user.userId, tenantId: user.userId,
      workspaceId, bindingId: String(qqBinding._id), platform: 'QQ',
    });
    const codeTtl = await getRedis().ttl(`im:action:code:${code}`);
    expect(codeTtl).toBeGreaterThan(0);
    expect(codeTtl).toBeLessThanOrEqual(1800);
    expect(JSON.stringify((await findOutbox(eQq))?.payload)).not.toContain(code);
    tracker.redisKeys.push(`im:action:code:${code}`);
    // 首节点/非首节点渲染（直接读 renderer 输出约束由单元测试覆盖；此处断言 QQ 文本无按钮 JSON）
    expect(qqReq.json.keyboard).toBeUndefined();
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM16 权限审批闭环：共享响应服务/CAS 并发/过期/身份/GraphQL 等价', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const db = await getDb();
    const workspace = await db.collection('workspaces').findOne({ tenantId: oid(user.userId), type: 'global' });
    const workspaceId = String(workspace!._id);
    const slack = await createSlackWithSecret(user.token);
    const binding = await bindViaSlackLink({ token: user.token, headers: undefined, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-16' });
    tracker.bindingIds.push(String(binding._id));
    const sessionId = oid();
    tracker.sessionIds.push(String(sessionId));
    await db.collection('sessions').insertOne({
      _id: sessionId, userId: oid(user.userId), tenantId: oid(user.userId), workspaceId: oid(workspaceId),
      status: 'idling', title: 'im16', runtimeKind: 'HOSTED_TOOL_LOOP', createdAt: new Date(), updatedAt: new Date(),
    });
    const interactionId = `perm-im16-${crypto.randomBytes(4).toString('hex')}`;
    tracker.interactionIds.push(interactionId);
    await db.collection('sessioninteractions').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), sessionId, interactionId, kind: 'PERMISSION', status: 'PENDING',
      message: '调用工具', options: [{ optionId: 'allow_once', name: '允许一次', kind: 'allow_once' }, { optionId: 'reject_once', name: '拒绝', kind: 'reject_once' }],
      expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), updatedAt: new Date(),
    });
    await db.collection('todoitems').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), type: 'permission_request', priority: 'immediate',
      title: '权限请求', description: 'perm', isRead: false, createdAt: new Date(), updatedAt: new Date(),
      data: { requestId: interactionId, sessionId: oid(sessionId) },
    } as never);
    const e1 = 'im16:perm';
    tracker.outboxEventIds.push(e1);
    await seedOutbox({
      userId: user.userId, tenantId: user.userId, workspaceId, eventId: e1, eventType: 'todo.created', category: 'PERMISSION_REQUEST',
      payload: {
        eventId: e1, eventType: 'todo.created', category: 'PERMISSION_REQUEST', occurredAt: new Date().toISOString(),
        tenantId: user.userId, workspaceId, userId: user.userId, title: '权限审批待处理', summary: '请求调用工具',
        deepLink: `http://localhost:5173/sessions/${String(sessionId)}#interaction-${interactionId}`,
        data: { sessionId: String(sessionId), todoId: null, interactionId, reviewId: null },
      },
      deliveries: [],
    } as never);
    await wakeWorker(String((await findOutbox(e1))?._id), e1);
    const slackReq = await waitFor(
      () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && JSON.stringify(r.json ?? {}).includes('actions')),
      30_000,
      300,
    );
    const actionEls = slackReq.json.blocks.find((b: any) => b.type === 'actions').elements;
    const tokenOf = (el: any) => JSON.parse(el.value).at as string;
    const allowToken = actionEls
      .map(tokenOf)
      .find((token: string) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')).action === 'allow_once');
    expect(allowToken).toBeTruthy();

    const sub = getRedis().duplicate();
    const published: any[] = [];
    await sub.subscribe('permission:response');
    sub.on('message', (_ch, message) => {
      try {
        published.push(JSON.parse(message));
      } catch {
        // ignore
      }
    });
    const callbackPayload = {
      type: 'block_actions', trigger_id: `trig-${crypto.randomBytes(4).toString('hex')}`,
      user: { id: 'U-16', username: 'u16' }, channel: { id: 'D-16' },
      action_ts: '1700000016.1',
      actions: [{ action_id: 'allow_once', value: JSON.stringify({ at: allowToken }) }],
      message: { ts: '1700000016.2' },
    };
    const signed = signSlackRequest(slack.secret, callbackPayload, { form: true });
    const res = await postImCallback(slack.connection.id, '/slack/interactions', signed.rawBody, signed.headers);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.result).toBe('handled');
    const interactionAfter = await db.collection('sessioninteractions').findOne({ interactionId });
    expect(interactionAfter?.status).toBe('ACCEPTED');
    expect(interactionAfter?.response).toMatchObject({ outcome: 'selected', optionId: 'allow_once' });
    const todoAfter = await db.collection('todoitems').findOne({ 'data.requestId': interactionId });
    expect(todoAfter?.isRead).toBe(true);
    await waitFor(() => published.find((p) => p.requestId === interactionId), 10_000, 150);
    expect(published.find((p) => p.requestId === interactionId)).toMatchObject({
      requestId: interactionId, outcome: { outcome: 'selected', optionId: 'allow_once' },
    });
    const historyLen = interactionAfter?.history?.length;

    // 重复点击 → already_handled，不改库/不重复 publish
    const signedDup = signSlackRequest(slack.secret, { ...callbackPayload, trigger_id: `trig-${crypto.randomBytes(4).toString('hex')}` }, { form: true });
    const dupRes = await postImCallback(slack.connection.id, '/slack/interactions', signedDup.rawBody, signedDup.headers);
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).result).toBe('already_handled');
    const afterDup = await db.collection('sessioninteractions').findOne({ interactionId });
    expect(afterDup?.history?.length).toBe(historyLen);
    expect(published.filter((p) => p.requestId === interactionId)).toHaveLength(1);

    // 非接收人（外部账号不匹配）拒绝
    const otherPayload = {
      ...callbackPayload,
      trigger_id: `trig-${crypto.randomBytes(4).toString('hex')}`,
      user: { id: 'U-OTHER', username: 'other' },
    };
    const signedOther = signSlackRequest(slack.secret, otherPayload, { form: true });
    const otherRes = await postImCallback(slack.connection.id, '/slack/interactions', signedOther.rawBody, signedOther.headers);
    expect(otherRes.status).toBe(200);
    expect((await otherRes.json()).result).toBe('denied');

    await sub.unsubscribe('permission:response');
    sub.disconnect();

    // GraphQL 入口等价：respondPermission / respondElicitation
    const perm2 = `perm-im16-gql-${crypto.randomBytes(4).toString('hex')}`;
    tracker.interactionIds.push(perm2);
    await db.collection('sessioninteractions').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), sessionId, interactionId: perm2, kind: 'PERMISSION', status: 'PENDING',
      message: '调用工具2', options: [{ optionId: 'allow_once', name: '允许一次', kind: 'allow_once' }],
      expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), updatedAt: new Date(),
    });
    await db.collection('todoitems').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), type: 'permission_request', priority: 'immediate',
      title: '权限请求2', description: 'perm2', isRead: false, createdAt: new Date(), updatedAt: new Date(),
      data: { requestId: perm2, sessionId: oid(sessionId) },
    } as never);
    const gqlRespond = `mutation RespondPermission($requestId: String!, $outcome: String!, $optionId: String) {
      respondPermission(requestId: $requestId, outcome: $outcome, optionId: $optionId)
    }`;
    const ok = await gql<any>(gqlRespond, { requestId: perm2, outcome: 'selected', optionId: 'allow_once' }, user.token);
    expect(ok.respondPermission).toBe(true);
    expect((await db.collection('sessioninteractions').findOne({ interactionId: perm2 }))?.status).toBe('ACCEPTED');
    expect((await db.collection('todoitems').findOne({ 'data.requestId': perm2 }))?.isRead).toBe(true);
    const again = await gqlError(gqlRespond, { requestId: perm2, outcome: 'selected', optionId: 'allow_once' }, user.token);
    expect(again.message).toBe('Todo item not found or already handled');

    const elicitationId = `elic-im16-${crypto.randomBytes(4).toString('hex')}`;
    tracker.interactionIds.push(elicitationId);
    await db.collection('sessioninteractions').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), sessionId, interactionId: elicitationId, kind: 'ELICITATION', status: 'PENDING',
      mode: 'form', message: '请输入', requestedSchema: { properties: { choice: { type: 'string', enum: ['a', 'b'] } } },
      expiresAt: new Date(Date.now() + 600_000), createdAt: new Date(), updatedAt: new Date(),
    });
    await db.collection('todoitems').insertOne({
      userId: oid(user.userId), tenantId: oid(user.userId), type: 'elicitation_request', priority: 'immediate',
      title: '输入请求', description: 'el', isRead: false, resolution: null, createdAt: new Date(), updatedAt: new Date(),
      elicitationData: { requestId: elicitationId, sessionId: oid(sessionId) },
    } as never);
    const gqlElicitation = `mutation RespondElicitation($requestId: String!, $action: ElicitationAction!, $values: JSON) {
      respondElicitation(requestId: $requestId, action: $action, values: $values)
    }`;
    const elicOk = await gql<any>(gqlElicitation, { requestId: elicitationId, action: 'accept', values: { choice: 'a' } }, user.token);
    expect(elicOk.respondElicitation).toBe(true);
    expect((await db.collection('sessioninteractions').findOne({ interactionId: elicitationId }))?.status).toBe('ACCEPTED');
    expect((await db.collection('todoitems').findOne({ 'elicitationData.requestId': elicitationId }))?.resolution).toBe('accepted');
  });

  it.skipIf(NEED_MOCK_DB)('API-IM17 workflow.human.pending 首节点触发/确定性 eventId/24h 窗口/AI 失败区分（需 fake controller）', async () => {
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const fakeController = await registerFakeController(user.token, 'im17');
    try {
      const wdId = await createWorkspace(user.token, fakeController.controllerId).catch(async () => {
        // fallback: workspace fixture may already be created by controller
        return fakeController.controllerId;
      });
      const instance = await instantiateWorkflow(
        user.token,
        workflowInstantiateInput({ controllerId: fakeController.controllerId, workspaceId: wdId, name: `im17-${Date.now().toString(36)}`, nodes: simpleWorkflowNodes() }),
      );
      tracker.workflowIds.push(instance.id);
      const db = await getDb();
      const instDoc = await db.collection('workflowinstances').findOne({ _id: oid(instance.id) });
      const firstNode = instDoc!.nodes.find((n: any) => (n.dependsOn ?? []).length === 0);
      const outbox = await waitFor(async () => {
        const doc = await db.collection('notificationoutbox').findOne({
          eventType: 'workflow.human.pending',
          'payload.data.workflowInstanceId': instance.id,
        });
        return doc;
      }, 20_000, 300);
      expect(outbox.eventId).toBe(`workflow-human:${instance.id}:${firstNode.nodeId}:0:0`);
      expect(outbox.category).toBe('WORKFLOW_INTERVENTION');
      expect(outbox.tenantId).toEqual(oid(user.userId));
      expect(outbox.workspaceId).toBeTruthy();
      expect(outbox.userId).toEqual(oid(user.userId));
      expect(outbox.payload.data).toMatchObject({
        workflowInstanceId: instance.id,
        nodeId: firstNode.nodeId,
        workflowNodeType: 'HUMAN',
      });
      expect(String(outbox.payload.deepLink)).toContain(`/workflows/${instance.id}`);
      expect(await db.collection('todoitems').countDocuments({ userId: oid(user.userId) })).toBe(0);

      // AI 失败介入事件 data 透传且不被 HUMAN 消解误判
      const aiEventId = `im17:ai:${crypto.randomBytes(3).toString('hex')}`;
      tracker.outboxEventIds.push(aiEventId);
      await seedOutbox({
        userId: user.userId,
        tenantId: user.userId,
        workspaceId: String(outbox.workspaceId),
        eventId: aiEventId,
        eventType: 'todo.created',
        category: 'WORKFLOW_INTERVENTION',
        payload: {
          eventId: aiEventId, eventType: 'todo.created', category: 'WORKFLOW_INTERVENTION',
          occurredAt: new Date().toISOString(), tenantId: user.userId, workspaceId: String(outbox.workspaceId), userId: user.userId,
          title: '工作流需要人工介入', summary: 'AI 节点失败需要人工介入',
          deepLink: `http://localhost:5173/workflows/${instance.id}`,
          data: { sessionId: null, todoId: null, interactionId: null, reviewId: null, workflowInstanceId: instance.id, nodeId: instDoc!.nodes[1]?.nodeId ?? 'x', workflowNodeType: 'AI' },
        },
        deliveries: [],
      } as never);
      await wakeWorker(String((await findOutbox(aiEventId))?._id), aiEventId);
      const aiOutbox = await waitForOutboxDelivery(aiEventId, (o) => o.status !== 'PENDING', 20_000);
      expect(aiOutbox.status).not.toBe('PENDING');
    } finally {
      fakeController.disconnect();
    }
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM18 工作流 HUMAN 批准/打回/首节点无打回/原因必填/已处理/不可用实例映射', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const slack = await createSlackWithSecret(user.token);
    await bindViaSlackLink({ token: user.token, headers: undefined, connectionId: slack.connection.id, connectionSecret: slack.secret, externalUserId: 'U-18' });
    const db = await getDb();
    let fakeController = await registerFakeController(user.token, 'im18');
    try {
      const wdId = await createWorkspace(user.token, fakeController.controllerId).catch(() => fakeController.controllerId);
      const nodes = [
        { nodeKey: 'input', type: 'HUMAN', name: '需求审批', stage: '阶段一', dependsOn: [], requiresWorktree: false },
        { nodeKey: 'review', type: 'HUMAN', name: '结果审批', stage: '阶段二', dependsOn: ['input'], requiresWorktree: false },
        {
          nodeKey: 'exec', type: 'AI', name: 'AI执行', stage: '阶段三', dependsOn: ['review'],
          prompts: ['执行'], artifactTitles: ['结果'], requiresWorktree: false,
          agentConfig: { acpServerType: 'opencode', modeId: null, modelId: null, initNewWorktree: false },
        },
      ];
      const instance = await instantiateWorkflow(user.token, workflowInstantiateInput({ controllerId: fakeController.controllerId, workspaceId: wdId, name: `im18-${Date.now().toString(36)}`, nodes }));
      tracker.workflowIds.push(instance.id);
      const instDoc = await db.collection('workflowinstances').findOne({ _id: oid(instance.id) });
      const firstNodeId = instDoc!.nodes[0].nodeId;
      const reviewNodeId = instDoc!.nodes[1].nodeId;
      const firstReq = await waitFor(
        () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && JSON.stringify(r.json ?? {}).includes('/workflows/')),
        30_000,
        300,
      );
      const firstBlocks = firstReq.json.blocks;
      const firstActionBlock = firstBlocks.find((b: any) => b.type === 'actions');
      expect(firstActionBlock.elements.length).toBe(1);
      const firstApprove = JSON.parse(firstActionBlock.elements[0].value).at as string;
      const firstPayload = JSON.parse(Buffer.from(firstApprove.split('.')[0], 'base64url').toString('utf8'));
      expect(firstPayload.targetKind).toBe('WORKFLOW_HUMAN');
      expect(firstPayload.action).toBe('approve');
      expect(firstPayload.nodeId).toBe(firstNodeId);

      const sendInteraction = async (value: Record<string, unknown>, userId = 'U-18') => {
        const payload = {
          type: 'block_actions', trigger_id: `trig-${crypto.randomBytes(4).toString('hex')}`,
          user: { id: userId, username: userId }, channel: { id: 'D-18' },
          action_ts: `${Date.now()}.1`,
          actions: [{ action_id: 'approve', value: JSON.stringify(value) }],
          message: { ts: `${Date.now()}.2` },
        };
        const signed = signSlackRequest(slack.secret, payload, { form: true });
        const res = await postImCallback(slack.connection.id, '/slack/interactions', signed.rawBody, signed.headers);
        return { status: res.status, body: await res.json() };
      };

      const approved = await sendInteraction({ at: firstApprove, input: '同意启动' });
      expect(approved.status).toBe(200);
      expect(approved.body.result).toBe('handled');
      const instAfter = await db.collection('workflowinstances').findOne({ _id: oid(instance.id) });
      const firstNodeAfter = instAfter?.nodes.find((n: any) => n.nodeId === firstNodeId);
      expect(firstNodeAfter?.status).toBe('DONE');
      expect(JSON.stringify(instAfter?.blackboard ?? {})).toContain('同意启动');
      // 重复点击同一 token → already_handled，不改状态
      const dup = await sendInteraction({ at: firstApprove, input: '同意启动' });
      expect(dup.body.result).toBe('already_handled');
      expect((await db.collection('workflowinstances').findOne({ _id: oid(instance.id) }))?.nodes.find((n: any) => n.nodeId === firstNodeId)?.status).toBe('DONE');

      // 下游 HUMAN 待审批通知（非首节点渲染 approve+reject）
      const secondEvent = await waitFor(async () => db.collection('notificationoutbox').findOne({
        eventType: 'workflow.human.pending', 'payload.data.workflowInstanceId': instance.id, 'payload.data.nodeId': reviewNodeId,
      }), 20_000, 300);
      expect(secondEvent).toBeTruthy();
      const secondReq = await waitFor(
        () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && (r.json?.blocks ?? []).some((b: any) => b.type === 'actions' && b.elements?.length === 1) && JSON.stringify(r.json ?? {}).includes('/reject')),
        30_000,
        300,
      );
      const secondActionBlock = secondReq.json.blocks.find((b: any) => b.type === 'actions');
      // 不支持原因输入的平台不渲染 reject 按钮（仅 approve），打回走文本 /reject <code> <原因>
      expect(secondActionBlock.elements.length).toBe(1);
      const rejectCodeMatch = /\/reject ([A-Z0-9]{10})/.exec(JSON.stringify(secondReq.json));
      expect(rejectCodeMatch).toBeTruthy();
      const rejectCode = rejectCodeMatch![1];

      // 缺原因 → needs_reason 且不消费短码、不落库
      const sendSlackText = async (eventId: string, text: string) =>
        sendSlackMessageEvent(slack.connection.id, slack.secret, {
          type: 'event_callback', event_id: eventId, team_id: 'T1',
          event: { type: 'message', user: 'U-18', channel: 'D-18', channel_type: 'im', text, ts: `${Date.now()}.${Math.random()}` },
        });
      expect((await sendSlackText('Ev-18-reject-missing', `/reject ${rejectCode}`)).status).toBe(200);
      await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('请填写打回原因'));
      const reviewBefore = await db.collection('workflowinstances').findOne({ _id: oid(instance.id) });
      expect(reviewBefore?.nodes.find((n: any) => n.nodeId === reviewNodeId)?.status).not.toBe('REJECT');

      // 同一短码补充原因后可重试成功 → review REJECT / 上游 input REWORK
      expect((await sendSlackText('Ev-18-reject-ok', `/reject ${rejectCode} 请补充材料`)).status).toBe(200);
      await waitSlackRequest((r) => JSON.stringify(r.json ?? {}).includes('已打回'));
      const afterReject = await db.collection('workflowinstances').findOne({ _id: oid(instance.id) });
      expect(afterReject?.nodes.find((n: any) => n.nodeId === reviewNodeId)?.status).toBe('REJECT');
      expect(afterReject?.nodes.find((n: any) => n.nodeId === firstNodeId)?.status).toBe('REWORK');
      // 敏感红线：iminboundevents 全部字段不得包含原始 Action Token / 短码
      const auditRows = await db.collection('iminboundevents').find({ appConnectionId: oid(slack.connection.id) }).toArray();
      const auditText = JSON.stringify(auditRows);
      expect(auditText).not.toContain(firstApprove);
      expect(auditText).not.toContain(rejectCode);

      // 不可用实例（控制器离线）→ unavailable + 接续深链，不归类已处理
      const instance2 = await instantiateWorkflow(user.token, workflowInstantiateInput({ controllerId: fakeController.controllerId, workspaceId: wdId, name: `im18b-${Date.now().toString(36)}`, nodes: simpleWorkflowNodes() }));
      tracker.workflowIds.push(instance2.id);
      const secondWorkflowReq = await waitFor(
        () => mock!.requests.find((r) => r.path.endsWith('/chat.postMessage') && JSON.stringify(r.json ?? {}).includes(instance2.id)),
        30_000,
        300,
      );
      const actions2 = secondWorkflowReq.json.blocks.find((b: any) => b.type === 'actions');
      const approve2 = JSON.parse(actions2.elements[0].value).at as string;
      await db.collection('controllers').updateOne({ _id: oid(fakeController.controllerId) }, { $set: { status: 'offline' } });
      const unavailable = await sendInteraction({ at: approve2 });
      expect(unavailable.status).toBe(200);
      expect(unavailable.body.result).toBe('unavailable');
      expect(unavailable.body.text).toContain('暂不可用');
      expect(unavailable.body.text).toContain(`/workflows/${instance2.id}`);
      const inst2After = await db.collection('workflowinstances').findOne({ _id: oid(instance2.id) });
      expect(inst2After?.nodes[0]?.status).toBe('READY');
    } finally {
      fakeController.disconnect();
    }
  });

  it.skipIf(NEED_MOCK_DB_REDIS)('API-IM19 平台投递约束：QQ 窗口/配额、微信 context_token 缺失/过期、平台拒绝与瞬时失败语义', async () => {
    mock = await startImPlatformMockServer();
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const db = await getDb();
    const workspace = await db.collection('workspaces').findOne({ tenantId: oid(user.userId), type: 'global' });
    const workspaceId = String(workspace!._id);
    const qq = await createQqWithSecret(user.token);
    const qqBinding = await bindViaQqLink({ token: user.token, headers: undefined, connectionId: qq.connection.id, botSecret: qq.botSecret, externalUserId: 'qquser-19' });
    tracker.bindingIds.push(String(qqBinding._id));
    const envelope = (eventId: string) => ({
      eventId, eventType: 'session.status', category: 'SESSION_COMPLETED', occurredAt: new Date().toISOString(),
      tenantId: user.userId, workspaceId, userId: user.userId, title: '会话已完成', summary: '任务完成',
      deepLink: 'http://localhost:5173/sessions/s19',
      data: { sessionId: null, todoId: null, interactionId: null, reviewId: null },
    });
    const seed = async (eventId: string) => {
      tracker.outboxEventIds.push(eventId);
      await seedOutbox({ userId: user.userId, tenantId: user.userId, workspaceId, eventId, eventType: 'session.status', category: 'SESSION_COMPLETED', payload: envelope(eventId), deliveries: [] } as never);
      await wakeWorker(String((await findOutbox(eventId))?._id), eventId);
      return waitForOutboxDelivery(eventId, (o) => o.deliveries?.[0] && o.deliveries[0].status !== 'PENDING', 25_000);
    };
    const quotaKey = `im:qq:quota:${qq.connection.id}:${qqQuotaDateKey()}`;
    const passiveKey = `im:qq:passive:${qq.connection.id}:qquser-19`;
    tracker.redisKeys.push(quotaKey, passiveKey);

    // 主动消息（无被动窗口）：消耗配额并投递
    await getRedis().del(passiveKey);
    const first = await seed('im19:qq:active');
    expect(first.deliveries[0]).toMatchObject({ channel: 'QQ', status: 'DELIVERED' });
    expect(Number(await getRedis().get(quotaKey))).toBe(1);
    expect(mock.requests.some((r) => /\/qq\/v2\/users\/qquser-19\/messages$/.test(r.path))).toBe(true);

    // 配额耗尽 → SKIPPED qq-active-quota-exhausted 不重试
    await getRedis().set(quotaKey, '999', 'EX', 600);
    const sendsBeforeQuota = mock.requests.filter((r) => r.path.includes('/qq/v2/users/qquser-19/messages')).length;
    const quotaSkip = await seed('im19:qq:quota');
    expect(quotaSkip.deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: 'qq-active-quota-exhausted' });
    expect(mock.requests.filter((r) => r.path.includes('/qq/v2/users/qquser-19/messages')).length).toBe(sendsBeforeQuota);

    // 被动窗口有效：被动回复携带 msg_id/msg_seq
    await getRedis().del(quotaKey);
    await getRedis().set(passiveKey, JSON.stringify({ msgId: 'qm-reply-19', seq: 0 }), 'EX', 300);
    const passive = await seed('im19:qq:passive');
    expect(passive.deliveries[0]).toMatchObject({ status: 'DELIVERED' });
    const passiveReq = mock.requests.find((r) => r.path.includes('/qq/v2/users/qquser-19/messages') && r.json?.msg_id === 'qm-reply-19');
    expect(passiveReq?.json?.msg_seq).toBe(1);

    // 平台明确拒绝 → SKIPPED im-platform-rejected 不重试
    mock.setHandler('/qq/v2/users/qquser-19/messages', () => ({ status: 400, body: { code: 400, message: 'bad request' } }));
    const rejected = await seed('im19:qq:rejected');
    expect(rejected.deliveries[0]).toMatchObject({ status: 'SKIPPED', lastError: 'im-platform-rejected' });

    // 瞬时 5xx → FAILED 进入退避重试（不立即 DEAD_LETTER）
    mock.setHandler('/qq/v2/users/qquser-19/messages', () => ({ status: 500, body: { message: 'server error' } }));
    const transient = await seed('im19:qq:transient');
    expect(transient.deliveries[0]).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(transient.status).toBe('PENDING');
    expect(transient.deliveries[0].lastError).toBeTruthy();

    // 个人微信：context_token 缺失 → SKIPPED missing
    const wechat = await createWechatConnection(user.token);
    tracker.connectionIds.push(wechat.id);
    mock.setQrStatuses([{ status: 'confirmed', bot_token: 'wx-bot-19', ilink_bot_id: 'ilink-bot-19', ilink_user_id: 'wx-user-19' }]);
    const started = await gql<any>(IM_MUTATIONS.startWechatQrAuth, { appConnectionId: wechat.id }, user.token);
    const qrId19 = started.startWechatQrAuth.qrId;
    tracker.qrIds.push(qrId19);
    await waitForQrSessionStatus(user.token, qrId19, (p) => p.status === 'CONFIRMED');
    const wxBinding = await waitForImBinding({ appConnectionId: oid(wechat.id), platform: 'WECHAT', externalUserId: 'wx-user-19', status: 'ACTIVE' });
    tracker.bindingIds.push(String(wxBinding._id));
    const tokenKey = `im:wechat:context-token:${String(wxBinding._id)}`;
    tracker.redisKeys.push(tokenKey);
    const missing = await seed('im19:wx:missing');
    expect(missing.deliveries.find((d: any) => d.channel === 'WECHAT')).toMatchObject({ status: 'SKIPPED', lastError: 'wechat-context-token-missing' });
    expect(mock.requests.some((r) => r.path.endsWith('/wechat/ilink/bot/sendmessage'))).toBe(false);

    // 有 context_token 但平台返回过期 → 删除缓存 + SKIPPED expired
    const encryptForTest = (await import('./bot-im-integration-support.js')).encryptForTest;
    await getRedis().set(tokenKey, encryptForTest(JSON.stringify({ context_token: 'ctx-19' })), 'EX', 600);
    mock.setHandler('/wechat/ilink/bot/sendmessage', () => ({ status: 400, body: { ret: -1, err: 'context_token expired' } }));
    const expired = await seed('im19:wx:expired');
    expect(expired.deliveries.find((d: any) => d.channel === 'WECHAT')).toMatchObject({ status: 'SKIPPED', lastError: 'wechat-context-token-expired' });
    expect(await getRedis().get(tokenKey)).toBeNull();
    expect(mock.requests.filter((r) => r.path.endsWith('/wechat/ilink/bot/sendmessage')).length).toBe(1);
  });

  it.skipIf(NEED_DB)('API-IM20 跨租户/跨工作区/全局只读/凭据与 introspection 安全横切', async () => {
    const userA = await createFrontUser();
    tracker.userIds.push(userA.userId);
    const userB = await createFrontUser();
    tracker.userIds.push(userB.userId);
    const team = await createTeamWorkspaceFixture(userA.token, userA.username, 'admin');
    const globalHeaders = { 'x-workspace-id': team.globalWorkspaceId };
    const w1Headers = { 'x-workspace-id': team.workspaceId };
    const slack = await createSlackWithSecret(userA.token, globalHeaders);
    const bot = await createImBot(userA.token, w1Headers, team.workspaceId);
    tracker.botIds.push(bot.id);
    const binding = await gql<any>(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-20' },
    }, userA.token, w1Headers);
    tracker.channelBindingIds.push(binding.createBotImChannelBinding.id);
    const db = await getDb();

    // 跨租户不可见/不可写
    const connB = await gql<any>(IM_QUERIES.imAppConnection, { id: slack.connection.id }, userB.token);
    expect(connB.imAppConnection).toBeNull();
    expect((await gqlError(IM_MUTATIONS.updateImAppConnection, { id: slack.connection.id, input: { name: 'hack' } }, userB.token)).message).toBe('Im connection not found');
    expect((await gqlError(IM_MUTATIONS.deleteImAppConnection, { id: slack.connection.id }, userB.token)).message).toBe('Im connection not found');
    const bindingsB = await gql<any>(IM_QUERIES.botImChannelBindings, { botId: bot.id }, userB.token);
    expect(bindingsB.botImChannelBindings).toEqual([]);
    expect((await gqlError(IM_MUTATIONS.deleteBotImChannelBinding, { id: binding.createBotImChannelBinding.id }, userB.token)).message).toBe('im channel binding not found');
    expect((await gqlError(IM_QUERIES.wechatQrAuthSession, { qrId: 'any' }, userB.token)).message).toBe('IM_QR_AUTH_NOT_FOUND');
    expect((await gqlError(IM_MUTATIONS.revokeImUserBinding, { id: oid().toString() }, userB.token)).message).toBe('IM_BINDING_NOT_FOUND');
    expect(await db.collection('imappconnections').findOne({ _id: oid(slack.connection.id) })).toMatchObject({ name: expect.any(String) });

    // 跨工作区：切到另一普通工作区不可见/不可写
    const w2 = await gql<any>('mutation CreateWs($name: String!) { createTenantWorkspace(name: $name) { id } }', { name: `im20-w2-${Date.now().toString(36)}` }, userA.token, globalHeaders);
    const w2Headers = { 'x-workspace-id': w2.createTenantWorkspace.id };
    const listW2 = await gql<any>(IM_QUERIES.botImChannelBindings, { botId: bot.id }, userA.token, w2Headers);
    expect(listW2.botImChannelBindings).toEqual([]);
    expect((await gqlError(IM_MUTATIONS.updateBotImChannelBinding, { id: binding.createBotImChannelBinding.id, input: { enabled: false } }, userA.token, w2Headers)).message).toBe('im channel binding not found');

    // 全局只读 developer：写拒绝；管理员门禁；用户自有绑定操作仍可用
    const dev = await createTeamUser('developer', team.tenantId, team.globalWorkspaceId);
    tracker.userIds.push(dev.user.userId);
    expect((await gqlError(IM_MUTATIONS.createBotImChannelBinding, {
      botId: bot.id,
      input: { appConnectionId: slack.connection.id, routeType: 'DM', channelId: 'dm-dev20' },
    }, dev.user.token, dev.headers)).message).toBe('global workspace is read-only');
    expect((await gqlError(IM_QUERIES.imAppConnections, undefined, dev.user.token, dev.headers)).message).toBe('IM_ADMIN_REQUIRED');
    const bindable = await gql<any>(IM_QUERIES.imBindableApps, undefined, dev.user.token, dev.headers);
    expect(bindable.imBindableApps.some((app: any) => app.appConnectionId === slack.connection.id)).toBe(true);
    const devCode = await gql<any>(IM_MUTATIONS.generateImUserLinkCode, { appConnectionId: slack.connection.id }, dev.user.token, dev.headers);
    expect(devCode.generateImUserLinkCode.code).toBeTruthy();

    // introspection 无密文字段；NotificationChannelKind 7 值
    const intro = await gql<any>(
      `query Introspection {
        app: __type(name: "ImAppConnection") { fields { name } }
        userBinding: __type(name: "ImUserBinding") { fields { name } }
        channels: __type(name: "NotificationChannelKind") { enumValues { name } }
      }`,
      undefined,
      userA.token,
      globalHeaders,
    );
    const appFields = intro.app.fields.map((f: any) => f.name);
    expect(appFields).toContain('configuredCredentials');
    expect(appFields).not.toContain('credentialsEncrypted');
    const ubFields = intro.userBinding.fields.map((f: any) => f.name);
    expect(ubFields).toContain('credentialSet');
    expect(ubFields).not.toContain('wechatCredentialEncrypted');
    expect(intro.channels.enumValues.map((v: any) => v.name)).toEqual(['WEB_PUSH', 'WEBHOOK', 'SLACK', 'FEISHU', 'QQ', 'WECHAT', 'WECOM']);

    // 未认证
    expect((await gqlError(IM_QUERIES.imAppConnections)).message).toBe('Not authenticated');
    expect((await gqlError(IM_QUERIES.imUserBindings)).message).toBe('Not authenticated');
  });

  it.skipIf(NEED_DB)('API-IM21 迁移 053 索引/契约 introspection/既有索引与鉴权回归', async () => {
    const expected = [
      'im_app_connection_tenant_id', 'uniq_im_app_connection_tenant_platform_name', 'im_app_connection_tenant_enabled_deleted', 'im_app_connection_user_created',
      'im_user_binding_tenant_id', 'uniq_im_user_binding_external', 'im_user_binding_user_status_platform', 'im_user_binding_connection_status_platform', 'uniq_im_user_binding_wechat_user_active',
      'bot_im_channel_binding_tenant_id', 'uniq_bot_im_channel_binding_route', 'bot_im_channel_binding_workspace_bot', 'bot_im_channel_binding_connection_enabled',
      'im_conversation_mapping_tenant_id', 'idx_im_conversation_active', 'uniq_im_conversation_mapping_active', 'im_conversation_mapping_bot_session_status', 'im_conversation_mapping_workspace_updated',
      'im_inbound_event_tenant_id', 'uniq_im_inbound_event_external', 'im_inbound_event_status_next_retry', 'ttl_im_inbound_event_created_at',
    ];
    const collections = ['imappconnections', 'imuserbindings', 'botimchannelbindings', 'imconversationmappings', 'iminboundevents'];
    const allNames: string[] = [];
    for (const col of collections) {
      const idxs = await listIndexes(col);
      allNames.push(...idxs.map((i: any) => i.name).filter(Boolean));
    }
    for (const name of expected) expect(allNames).toContain(name);
    const appIdxs = await listIndexes('imappconnections');
    expect(appIdxs.find((i: any) => i.name === 'uniq_im_app_connection_tenant_platform_name')).toMatchObject({ unique: true, partialFilterExpression: { deletedAt: null } });
    const bindingIdxs = await listIndexes('imuserbindings');
    expect(bindingIdxs.find((i: any) => i.name === 'uniq_im_user_binding_wechat_user_active')).toMatchObject({ unique: true, partialFilterExpression: { status: 'ACTIVE', platform: 'WECHAT' } });
    const mappingIdxs = await listIndexes('imconversationmappings');
    expect(mappingIdxs.find((i: any) => i.name === 'uniq_im_conversation_mapping_active')).toMatchObject({ unique: true, partialFilterExpression: { status: 'ACTIVE' } });
    const inboundIdx = await listIndexes('iminboundevents');
    expect(inboundIdx.find((i: any) => i.name === 'ttl_im_inbound_event_created_at')?.expireAfterSeconds).toBe(604800);
    const outboxIdx = await listIndexes('notificationoutbox');
    expect(outboxIdx.map((i: any) => i.name)).toEqual(expect.arrayContaining(['uniq_notification_outbox_event_id', 'ttl_notification_outbox_created_at']));

    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const intro = await gql<any>(
      `query SchemaCheck {
        platform: __type(name: "ImPlatform") { enumValues { name } }
        mode: __type(name: "ImConnectionMode") { enumValues { name } }
        notifications: __type(name: "NotificationChannelKind") { enumValues { name } }
        q: __type(name: "Query") { fields { name } }
        m: __type(name: "Mutation") { fields { name } }
      }`,
      undefined,
      user.token,
    );
    expect(intro.platform.enumValues.map((v: any) => v.name)).toEqual(['SLACK', 'FEISHU', 'QQ', 'WECHAT', 'WECOM']);
    expect(intro.mode.enumValues).toHaveLength(7);
    expect(intro.mode.enumValues.map((v: any) => v.name)).toEqual(['EVENTS_API', 'SOCKET_MODE', 'WEBHOOK', 'LONG_CONNECTION', 'WEBSOCKET', 'WECOM_WS', 'ILINK_POLLING']);
    expect(intro.notifications.enumValues).toHaveLength(7);
    const queryFields = intro.q.fields.map((f: any) => f.name);
    for (const name of ['imAppConnections', 'imAppConnection', 'imBindableApps', 'imUserBindings', 'botImChannelBindings', 'wechatQrAuthSession']) expect(queryFields).toContain(name);
    const mutationFields = intro.m.fields.map((f: any) => f.name);
    for (const name of ['createImAppConnection', 'updateImAppConnection', 'deleteImAppConnection', 'testImAppConnection', 'generateImUserLinkCode', 'revokeImUserBinding', 'startWechatQrAuth', 'startImOAuthBinding', 'createBotImChannelBinding', 'updateBotImChannelBinding', 'deleteBotImChannelBinding', 'testBotImChannelBinding']) expect(mutationFields).toContain(name);
    expect((await gqlError(IM_QUERIES.imBindableApps)).message).toBe('Not authenticated');
    const empty = await gql<any>(IM_QUERIES.imBindableApps, undefined, user.token);
    expect(empty.imBindableApps).toEqual([]);
  });

  it.skipIf(NEED_DB)('API-IM22 既有通知/会话/鉴权接口抽样回归（执行纪律：与 E2E 串行）', async () => {
    const user = await createFrontUser();
    tracker.userIds.push(user.userId);
    const data = await gql<any>(
      `query Regression {
        notificationSettings {
          preferences { categories { category enabled } quietHours { enabled startTime endTime timezone } webActiveSuppression { mode delaySeconds } }
          push { enabled vapidPublicKey subscriptions { id } }
          webhooks { id }
        }
        imBindableApps { appConnectionId platform name mode bindMethods }
        imUserBindings { id status }
      }`,
      undefined,
      user.token,
    );
    expect(data.notificationSettings.preferences.categories).toHaveLength(10);
    expect(data.imBindableApps).toEqual([]);
    expect(data.imUserBindings).toEqual([]);
    expect((await gqlError('query { getTodoList { id } }')).message).toBe('Not authenticated');
  });
});
