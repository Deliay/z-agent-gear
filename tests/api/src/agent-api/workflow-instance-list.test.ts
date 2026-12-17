/**
 * 工作流画布加载性能与实例列表查询优化 - API 集成测试（API-WCLP1~13）。
 *
 * 覆盖：游标分页 / 参数校验、稳定排序与跨页一致性、重型字段排除投影与派生依赖、
 * 节点 Token 用量（含存量 subagentId 缺失）、50 实例批量加载、鉴权隔离、关联资源降级、
 * `acpmessages` 用量部分索引。
 *
 * 环境：需要 Aspire 启动 agent-api + controller-api + MongoDB/Redis，并注入
 * API_URL / CONTROLLER_API_URL / INTERNAL_API_TOKEN / MONGODB_URI / REDIS_URL。
 * 缺 MONGODB_URI 时整组显式 skip 并标注「(需 MONGODB_URI)」。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import mongoose from 'mongoose';
import { createFrontUser, type FrontUser } from '../support/front-users.js';

const AGENT_API_URL = process.env.API_URL || 'http://localhost:10001/graphql';
const MONGODB_URI = process.env.MONGODB_URI;
const HAS_MONGO = Boolean(MONGODB_URI);

function gqlRequest(query: string, variables?: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const body: Record<string, unknown> = { query };
  if (variables) body.variables = variables;
  return fetch(AGENT_API_URL, { method: 'POST', headers, body: JSON.stringify(body) });
}

async function gql<T>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
): Promise<{ data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> }> {
  const res = await gqlRequest(query, variables, token);
  return (await res.json()) as {
    data?: T;
    errors?: Array<{ message: string; extensions?: { code?: string } }>;
  };
}

const WORKFLOW_INSTANCES_QUERY = `
  query WorkflowInstances($workspaceId: ID, $first: Int, $after: String, $archived: Boolean) {
    workflowInstances(workspaceId: $workspaceId, first: $first, after: $after, archived: $archived) {
      items {
        id name controllerId workspaceId archived
        nodes { id name type status sessionId }
        workspace { id name }
        controller { id name status }
        pullRequestLinks { pullRequestId nodeId nodeName }
        pendingInteractionSessionIds
        unavailableReason
      }
      nextCursor
      hasNextPage
    }
  }
`;

const WORKFLOW_INSTANCE_DETAIL_QUERY = `
  query WorkflowInstanceDetail($id: ID!) {
    workflowInstance(id: $id) {
      id
      nodes { id type status sessionId tokenUsage }
    }
  }
`;

const EXPLICIT_HEAVY_FIELDS_QUERY = `
  query WorkflowInstancesHeavy($workspaceId: ID) {
    workflowInstances(workspaceId: $workspaceId) {
      items {
        id
        blackboard { key value updatedAt }
        blackboardTrash { key value }
        additionalPrompts { key value }
        nodes { id prompts }
      }
      nextCursor
      hasNextPage
    }
  }
`;

interface ListResult {
  items: Array<{
    id: string;
    name: string;
    controllerId: string;
    workspaceId: string;
    archived: boolean;
    nodes: Array<{ id: string; name: string; type: string; status: string; sessionId: string | null }>;
    workspace: { id: string; name: string } | null;
    controller: { id: string; name: string; status: string } | null;
    pullRequestLinks: Array<{ pullRequestId: string; nodeId: string; nodeName: string | null }>;
    pendingInteractionSessionIds: string[];
    unavailableReason: string | null;
  }>;
  nextCursor: string | null;
  hasNextPage: boolean;
}

function errorMessage(body: { errors?: Array<{ message: string }> }): string | undefined {
  return body.errors?.[0]?.message;
}

const describeApi = HAS_MONGO ? describe : describe.skip;

describeApi('workflow instance list API（API-WCLP1~13）(需 MONGODB_URI)', () => {
  const db = () => mongoose.connection.db!;
  const oid = () => new mongoose.Types.ObjectId();
  const baseTime = new Date('2026-12-12T10:00:00.000Z');

  let userA: FrontUser;
  let userB: FrontUser;
  let globalWorkspaceA: mongoose.Types.ObjectId;
  let controllerId: mongoose.Types.ObjectId;
  let wsPaging: mongoose.Types.ObjectId;
  let wsSpecial: mongoose.Types.ObjectId;
  let wsLoad: mongoose.Types.ObjectId;
  let wsDegraded: mongoose.Types.ObjectId;

  let specialInstanceId: mongoose.Types.ObjectId;
  let specialSessionId: mongoose.Types.ObjectId;
  let loadSessionA: mongoose.Types.ObjectId;
  let loadSessionB: mongoose.Types.ObjectId;
  let tokenInstanceId: mongoose.Types.ObjectId;
  let tokenSessionId: mongoose.Types.ObjectId;
  let degradedInstanceId: mongoose.Types.ObjectId;
  let pagingInstanceIds: mongoose.Types.ObjectId[] = [];

  const userId = () => new mongoose.Types.ObjectId(userA.userId);
  const tenantId = () => new mongoose.Types.ObjectId(userA.tenantId);

  function instanceDoc(input: {
    name: string;
    workspaceId: mongoose.Types.ObjectId;
    createdAt: Date;
    nodes?: Array<Record<string, unknown>>;
    blackboard?: Record<string, string>;
    additionalPrompts?: Record<string, string>;
    archivedAt?: Date | null;
  }) {
    return {
      userId: userId(),
      tenantId: tenantId(),
      controllerId,
      workspaceId: input.workspaceId,
      resourceWorkspaceId: globalWorkspaceA,
      configuredWorkflowId: null,
      name: input.name,
      nodes: input.nodes ?? [],
      blackboard: input.blackboard ?? {},
      blackboardTrash: {},
      additionalPrompts: input.additionalPrompts ?? {},
      currentNodeNames: [],
      lastNodeName: null,
      lastNodeStatus: null,
      deletedAt: null,
      archivedAt: input.archivedAt ?? null,
      createdAt: input.createdAt,
      updatedAt: input.createdAt,
    };
  }

  async function listInstances(
    token: string,
    variables: { workspaceId?: string; first?: number; after?: string; archived?: boolean } = {},
  ): Promise<ListResult> {
    const body = await gql<{ workflowInstances: ListResult }>(WORKFLOW_INSTANCES_QUERY, variables, token);
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    return body.data!.workflowInstances;
  }

  beforeAll(async () => {
    await mongoose.connect(MONGODB_URI!, { tlsAllowInvalidCertificates: true });
    userA = await createFrontUser();
    userB = await createFrontUser();

    const globalA = await db()
      .collection('workspaces')
      .findOne({ tenantId: new mongoose.Types.ObjectId(userA.tenantId), type: 'global' });
    if (!globalA) throw new Error('API-WCLP requires personal global workspace for user A');
    globalWorkspaceA = globalA._id as mongoose.Types.ObjectId;

    controllerId = oid();
    await db().collection('controllers').insertOne({
      _id: controllerId,
      userId: userId(),
      tenantId: tenantId(),
      workspaceId: globalWorkspaceA,
      name: 'wclp-controller',
      hostname: 'wclp-host',
      type: 'local',
      status: 'online',
      keyId: oid(),
      version: '2.0.0',
      createdAt: baseTime,
      updatedAt: baseTime,
    });

    const insertWorkspace = async (name: string) => {
      const id = oid();
      await db().collection('controllerworkspaces').insertOne({
        _id: id,
        userId: userId(),
        tenantId: tenantId(),
        controllerId,
        name,
        path: `/tmp/wclp/${name}`,
        isEnabled: true,
        isGitRepo: false,
        defaultBranch: null,
        createdAt: baseTime,
        updatedAt: baseTime,
      });
      return id;
    };
    wsPaging = await insertWorkspace('wclp-paging');
    wsSpecial = await insertWorkspace('wclp-special');
    wsLoad = await insertWorkspace('wclp-load');
    wsDegraded = await insertWorkspace('wclp-degraded');

    // 25 个分页实例：createdAt 递增，name 带序号便于人工排查
    const pagingDocs = Array.from({ length: 25 }, (_, index) =>
      instanceDoc({
        name: `wclp-page-${String(index).padStart(2, '0')}`,
        workspaceId: wsPaging,
        createdAt: new Date(baseTime.getTime() + index * 1000),
      }),
    );
    await db().collection('workflowinstances').insertMany(pagingDocs);
    pagingInstanceIds = pagingDocs.map((doc) => doc._id as mongoose.Types.ObjectId);

    // 投影 / 派生字段 / Token 专用实例
    specialSessionId = oid();
    specialInstanceId = oid();
    const specialCreatedAt = new Date(baseTime.getTime() + 10 * 60 * 1000);
    await db().collection('workflowinstances').insertOne({
      ...instanceDoc({
        name: 'wclp-special',
        workspaceId: wsSpecial,
        createdAt: specialCreatedAt,
        blackboard: { 'artifact-key': 'BLACKBOARD_MARKER_SHOULD_NOT_LEAK' },
        additionalPrompts: { 'github-pr': 'marker prompt' },
      }),
      _id: specialInstanceId,
      blackboardUpdatedAt: { 'artifact-key': specialCreatedAt },
      nodes: [
        {
          nodeId: 'n-ai',
          nodeKey: 'ai',
          type: 'AI',
          name: 'AI 节点',
          stage: '默认阶段',
          status: 'DONE',
          sessionId: specialSessionId,
          prompts: ['节点提示词 MARKER'],
          createdAt: specialCreatedAt,
        },
        {
          nodeId: 'n-human',
          nodeKey: 'human',
          type: 'HUMAN',
          name: '人类节点',
          stage: '默认阶段',
          status: 'READY',
          createdAt: specialCreatedAt,
        },
      ],
    });

    await db().collection('workflowprhandlers').insertOne({
      userId: userId(),
      tenantId: tenantId(),
      workflowInstanceId: specialInstanceId,
      nodeId: 'n-ai',
      nodeKey: 'ai',
      pullRequestId: 'acme/repo#1',
      pullRequestIdLower: 'acme/repo#1',
      prUrl: 'https://github.com/acme/repo/pull/1',
      createdAt: specialCreatedAt,
      updatedAt: specialCreatedAt,
    });
    await db().collection('sessioninteractions').insertOne({
      userId: userId(),
      tenantId: tenantId(),
      sessionId: specialSessionId,
      interactionId: `wclp-${Date.now()}`,
      kind: 'ELICITATION',
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: specialCreatedAt,
      updatedAt: specialCreatedAt,
    });

    tokenSessionId = oid();
    tokenInstanceId = oid();
    await db().collection('workflowinstances').insertOne({
      ...instanceDoc({
        name: 'wclp-token',
        workspaceId: wsSpecial,
        createdAt: new Date(baseTime.getTime() + 11 * 60 * 1000),
      }),
      _id: tokenInstanceId,
      nodes: [
        { nodeId: 'done-ai', nodeKey: 'done', type: 'AI', name: '完成 AI', stage: 's', status: 'DONE', sessionId: tokenSessionId },
        { nodeId: 'running-ai', nodeKey: 'run', type: 'AI', name: '运行 AI', stage: 's', status: 'RUNNING', sessionId: tokenSessionId },
        { nodeId: 'done-human', nodeKey: 'human', type: 'HUMAN', name: '人类', stage: 's', status: 'DONE', sessionId: tokenSessionId },
        { nodeId: 'no-session', nodeKey: 'none', type: 'AI', name: '无会话', stage: 's', status: 'DONE', sessionId: null },
      ],
    });

    const insertUsage = async (used: number, overrides: Record<string, unknown> = {}) => {
      await db().collection('acpmessages').insertOne({
        sessionId: tokenSessionId,
        direction: 'output',
        type: 'text',
        content: { sessionUpdate: 'usage_update', used, size: 200000 },
        subagentId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...overrides,
      });
    };
    await insertUsage(100);
    // 存量文档：无 subagentId 字段（#681 之前落库），仍应作为主会话用量命中
    await db().collection('acpmessages').insertOne({
      sessionId: tokenSessionId,
      direction: 'output',
      type: 'text',
      content: { sessionUpdate: 'usage_update', used: 250, size: 200000 },
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // 子会话用量最后写入（_id 最大）：若查询未过滤 subagentId，将错误返回 999
    await insertUsage(999, { subagentId: 'sub-1' });

    degradedInstanceId = oid();
    await db().collection('workflowinstances').insertOne({
      ...instanceDoc({
        name: 'wclp-degraded',
        workspaceId: wsDegraded,
        createdAt: new Date(baseTime.getTime() + 12 * 60 * 1000),
      }),
      _id: degradedInstanceId,
      nodes: [],
    });

    // 50 实例批量加载：带黑板 MARKER 证明默认不传输；最新两条挂 PR / 待处理交互
    loadSessionA = oid();
    loadSessionB = oid();
    const loadDocs = Array.from({ length: 50 }, (_, index) =>
      instanceDoc({
        name: `wclp-load-${String(index).padStart(2, '0')}`,
        workspaceId: wsLoad,
        createdAt: new Date(baseTime.getTime() + 20 * 60 * 1000 + index * 1000),
        blackboard: { 'load-marker': 'LOAD_BLACKBOARD_MARKER' },
        nodes: [
          {
            nodeId: `load-node-${index}`,
            nodeKey: 'ai',
            type: 'AI',
            name: 'Load AI',
            stage: 's',
            status: 'DONE',
            sessionId:
              index === 49 ? loadSessionA : index === 48 ? loadSessionB : null,
            createdAt: baseTime,
          },
        ],
      }),
    );
    await db().collection('workflowinstances').insertMany(loadDocs);

    await db().collection('workflowprhandlers').insertOne({
      userId: userId(),
      tenantId: tenantId(),
      workflowInstanceId: loadDocs[49]._id,
      nodeId: 'load-node-49',
      nodeKey: 'ai',
      pullRequestId: 'acme/repo#9',
      pullRequestIdLower: 'acme/repo#9',
      prUrl: 'https://github.com/acme/repo/pull/9',
      createdAt: baseTime,
      updatedAt: baseTime,
    });
    await db().collection('sessioninteractions').insertOne({
      userId: userId(),
      tenantId: tenantId(),
      sessionId: loadSessionB,
      interactionId: `wclp-load-${Date.now()}`,
      kind: 'ELICITATION',
      status: 'PENDING',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: baseTime,
      updatedAt: baseTime,
    });
  }, 120_000);

  afterAll(async () => {
    if (mongoose.connection.readyState === 1) {
      const users = [userA?.userId, userB?.userId].filter(Boolean).map((id) => new mongoose.Types.ObjectId(id));
      const tenants = [userA?.tenantId, userB?.tenantId].filter(Boolean).map((id) => new mongoose.Types.ObjectId(id));
      const sessions = [specialSessionId, tokenSessionId].filter(Boolean);
      await Promise.all([
        db().collection('workflowinstances').deleteMany({ userId: { $in: users } }),
        db().collection('workflowprhandlers').deleteMany({ userId: { $in: users } }),
        db().collection('sessioninteractions').deleteMany({ userId: { $in: users } }),
        db().collection('controllerworkspaces').deleteMany({ userId: { $in: users } }),
        db().collection('controllers').deleteMany({ userId: { $in: users } }),
        db().collection('acpmessages').deleteMany({ sessionId: { $in: sessions } }),
        db().collection('workspaces').deleteMany({ tenantId: { $in: tenants }, type: { $ne: 'global' } }),
      ]);
      await mongoose.disconnect().catch(() => undefined);
    }
  });

  it('API-WCLP1 首页与默认页大小：严格 createdAt DESC, _id DESC', async () => {
    const defaultPage = await listInstances(userA.token, { workspaceId: wsPaging.toString() });
    expect(defaultPage.items).toHaveLength(20);
    expect(defaultPage.hasNextPage).toBe(true);

    const page = await listInstances(userA.token, { workspaceId: wsPaging.toString(), first: 10 });
    expect(page.items).toHaveLength(10);
    expect(page.hasNextPage).toBe(true);
    expect(page.nextCursor).toBeTruthy();
    expect(new Set(page.items.map((item) => item.id)).size).toBe(10);
    for (const item of page.items) expect(item.workspaceId).toBe(wsPaging.toString());

    // 以 name 序号校验排序（夹具 createdAt 递增 + index）
    const indexes = page.items.map((item) => Number(item.name.replace('wclp-page-', '')));
    expect(indexes).toEqual([...indexes].sort((a, b) => b - a));
  });

  it('API-WCLP2 连续翻页：三页无重复/漏项，末页 nextCursor=null', async () => {
    const first = await listInstances(userA.token, { workspaceId: wsPaging.toString(), first: 10 });
    const second = await listInstances(userA.token, {
      workspaceId: wsPaging.toString(),
      first: 10,
      after: first.nextCursor!,
    });
    const third = await listInstances(userA.token, {
      workspaceId: wsPaging.toString(),
      first: 10,
      after: second.nextCursor!,
    });

    const ids = [...first.items, ...second.items, ...third.items].map((item) => item.id);
    expect(ids).toHaveLength(25);
    expect(new Set(ids).size).toBe(25);
    expect(third.items).toHaveLength(5);
    expect(third.hasNextPage).toBe(false);
    expect(third.nextCursor).toBeNull();
  });

  it('API-WCLP3 翻页期间插入/归档：不产生同页重复，未归档项不跳过', async () => {
    const first = await listInstances(userA.token, { workspaceId: wsPaging.toString(), first: 10 });
    const secondBefore = await listInstances(userA.token, {
      workspaceId: wsPaging.toString(),
      first: 10,
      after: first.nextCursor!,
    });

    // 新建实例（createdAt 更新，不应出现在 after 游标的后续页）
    await db().collection('workflowinstances').insertOne(
      instanceDoc({
        name: 'wclp-page-inserted',
        workspaceId: wsPaging,
        createdAt: new Date(Date.now() + 60_000),
      }),
    );
    // 归档第二页首条（允许从后续页消失，但不得出现重复或跳过其他未归档项）
    const archivedId = secondBefore.items[0].id;
    await db()
      .collection('workflowinstances')
      .updateOne({ _id: new mongoose.Types.ObjectId(archivedId) }, { $set: { archivedAt: new Date() } });

    const secondAfter = await listInstances(userA.token, {
      workspaceId: wsPaging.toString(),
      first: 10,
      after: first.nextCursor!,
    });
    const secondAfterIds = secondAfter.items.map((item) => item.id);
    expect(new Set(secondAfterIds).size).toBe(secondAfterIds.length);
    expect(secondAfterIds.some((id) => first.items.some((item) => item.id === id))).toBe(false);
    expect(secondAfterIds).toContain(secondBefore.items[1].id);
    expect(secondAfterIds).not.toContain(archivedId);

    // 清理：恢复归档与删除插入实例，避免污染后续用例
    await db()
      .collection('workflowinstances')
      .updateOne({ _id: new mongoose.Types.ObjectId(archivedId) }, { $set: { archivedAt: null } });
    await db().collection('workflowinstances').deleteOne({ name: 'wclp-page-inserted' });
  });

  it('API-WCLP4 页大小边界：1/100 通过，0/-1/101 逐字 BAD_USER_INPUT', async () => {
    const one = await listInstances(userA.token, { workspaceId: wsPaging.toString(), first: 1 });
    expect(one.items).toHaveLength(1);
    const hundred = await listInstances(userA.token, { workspaceId: wsPaging.toString(), first: 100 });
    expect(hundred.items.length).toBeLessThanOrEqual(100);

    for (const first of [0, -1, 101]) {
      const body = await gql<ListResult>(
        WORKFLOW_INSTANCES_QUERY,
        { workspaceId: wsPaging.toString(), first },
        userA.token,
      );
      expect(errorMessage(body)).toBe('first must be between 1 and 100');
      expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
      expect(body.data?.workflowInstances ?? null).toBeNull();
    }
  });

  it('API-WCLP5 非法游标逐字 invalid cursor，不回退第一页', async () => {
    const invalidCursors = [
      '',
      'not-base64',
      Buffer.from('{}').toString('base64url'),
      Buffer.from('{"c":"not-a-date","i":"x"}').toString('base64url'),
    ];
    for (const after of invalidCursors) {
      const body = await gql<ListResult>(
        WORKFLOW_INSTANCES_QUERY,
        { workspaceId: wsPaging.toString(), after },
        userA.token,
      );
      expect(errorMessage(body)).toBe('invalid cursor');
      expect(body.errors?.[0]?.extensions?.code).toBe('BAD_USER_INPUT');
      expect(body.data?.workflowInstances ?? null).toBeNull();
    }
  });

  it('API-WCLP6 默认列表不返回重型字段，派生依赖正确', async () => {
    const body = await gql<{ workflowInstances: ListResult }>(
      `query Q($workspaceId: ID) {
        workflowInstances(workspaceId: $workspaceId, first: 20) {
          items {
            id name
            nodes { id name type status sessionId }
            workspace { id name }
            controller { id name status }
            pullRequestLinks { pullRequestId nodeId nodeName }
            pendingInteractionSessionIds
            unavailableReason
          }
          nextCursor
          hasNextPage
        }
      }`,
      { workspaceId: wsSpecial.toString() },
      userA.token,
    );
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const item = body.data!.workflowInstances.items.find((row) => row.id === specialInstanceId.toString())!;
    expect(item).toBeDefined();
    expect(item.nodes.some((node) => node.id === 'n-ai')).toBe(true);
    expect(item.pullRequestLinks[0].nodeName).toBe('AI 节点');
    expect(item.pendingInteractionSessionIds).toContain(specialSessionId.toString());
    expect(item.unavailableReason).toBeNull();
    expect(item.workspace?.id).toBe(wsSpecial.toString());
    expect(item.controller?.id).toBe(controllerId.toString());
    expect('blackboard' in item).toBe(false);
    expect(JSON.stringify(body)).not.toContain('BLACKBOARD_MARKER_SHOULD_NOT_LEAK');
    expect(JSON.stringify(body)).not.toContain('节点提示词 MARKER');
  });

  it('API-WCLP7 显式选择重型字段仍可取（黑板/垃圾桶/追加提示词/节点提示词）', async () => {
    const body = await gql<{
      workflowInstances: {
        items: Array<{
          id: string;
          blackboard: Array<{ key: string; value: string; updatedAt: string }>;
          blackboardTrash: Array<{ key: string; value: string }>;
          additionalPrompts: Array<{ key: string; value: string }>;
          nodes: Array<{ id: string; prompts: string[] | null }>;
        }>;
        nextCursor: string | null;
        hasNextPage: boolean;
      };
    }>(EXPLICIT_HEAVY_FIELDS_QUERY, { workspaceId: wsSpecial.toString() }, userA.token);
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const item = body.data!.workflowInstances.items.find((row) => row.id === specialInstanceId.toString())!;
    expect(item.blackboard).toEqual([
      expect.objectContaining({ key: 'artifact-key', value: 'BLACKBOARD_MARKER_SHOULD_NOT_LEAK' }),
    ]);
    expect(item.blackboard[0].updatedAt).toBe(
      new Date(baseTime.getTime() + 10 * 60 * 1000).toISOString(),
    );
    expect(item.blackboardTrash).toEqual([]);
    expect(item.additionalPrompts).toEqual([{ key: 'github-pr', value: 'marker prompt' }]);
    expect(item.nodes.find((node) => node.id === 'n-ai')!.prompts).toEqual(['节点提示词 MARKER']);
  });

  it('API-WCLP8 已完成 AI 节点取最新主会话用量；8b 长会话不受最近消息窗口限制', async () => {
    const first = await gql<{
      workflowInstance: { nodes: Array<{ id: string; type: string; status: string; tokenUsage: number | null }> };
    }>(WORKFLOW_INSTANCE_DETAIL_QUERY, { id: tokenInstanceId.toString() }, userA.token);
    expect(first.errors, JSON.stringify(first.errors)).toBeUndefined();
    const nodes = first.data!.workflowInstance.nodes;
    expect(nodes.find((node) => node.id === 'done-ai')!.tokenUsage).toBe(250);
    expect(nodes.find((node) => node.id === 'running-ai')!.tokenUsage).toBeNull();
    expect(nodes.find((node) => node.id === 'done-human')!.tokenUsage).toBeNull();
    expect(nodes.find((node) => node.id === 'no-session')!.tokenUsage).toBeNull();

    // 长会话：先写 120 条普通消息，再写最新 usage_update
    const filler = Array.from({ length: 120 }, () => ({
      sessionId: tokenSessionId,
      direction: 'output',
      type: 'text',
      content: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'filler' } },
      subagentId: null,
      createdAt: new Date(),
    }));
    await db().collection('acpmessages').insertMany(filler);
    await db().collection('acpmessages').insertOne({
      sessionId: tokenSessionId,
      direction: 'output',
      type: 'text',
      content: { sessionUpdate: 'usage_update', used: 777, size: 200000 },
      subagentId: null,
      createdAt: new Date(),
    });

    const second = await gql<{
      workflowInstance: { nodes: Array<{ id: string; tokenUsage: number | null }> };
    }>(WORKFLOW_INSTANCE_DETAIL_QUERY, { id: tokenInstanceId.toString() }, userA.token);
    expect(second.errors, JSON.stringify(second.errors)).toBeUndefined();
    expect(second.data!.workflowInstance.nodes.find((node) => node.id === 'done-ai')!.tokenUsage).toBe(777);
  });

  it('API-WCLP9 50 实例单页关联字段正确且不传输黑板', async () => {
    const started = Date.now();
    const body = await gql<{ workflowInstances: ListResult }>(WORKFLOW_INSTANCES_QUERY, {
      workspaceId: wsLoad.toString(),
      first: 20,
    }, userA.token);
    expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
    const page = body.data!.workflowInstances;
    expect(page.items).toHaveLength(20);
    for (const item of page.items) {
      expect(item.workspace?.id).toBe(wsLoad.toString());
      expect(item.controller?.id).toBe(controllerId.toString());
    }
    const withPr = page.items.find((item) => item.name === 'wclp-load-49')!;
    expect(withPr.pullRequestLinks).toEqual([
      expect.objectContaining({ pullRequestId: 'acme/repo#9', nodeId: 'load-node-49', nodeName: 'Load AI' }),
    ]);
    const withPending = page.items.find((item) => item.name === 'wclp-load-48')!;
    expect(withPending.pendingInteractionSessionIds).toContain(loadSessionB.toString());
    // 其余实例没有关联登记，必须为空数组而不是共享错误数据
    for (const item of page.items.filter((row) => row.name !== 'wclp-load-49' && row.name !== 'wclp-load-48')) {
      expect(item.pullRequestLinks).toEqual([]);
      expect(item.pendingInteractionSessionIds).toEqual([]);
    }
    expect(JSON.stringify(body)).not.toContain('LOAD_BLACKBOARD_MARKER');
    // 本环境实测约 10~15ms；放宽到 5s，避免 CI 抖动（spec 允许按环境调整阈值并记录实测）
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('API-WCLP10 用户/工作区隔离：他人实例不可见，详情返回 null', async () => {
    const byWorkspace = await listInstances(userB.token, {
      workspaceId: wsPaging.toString(),
      first: 20,
    });
    expect(byWorkspace.items).toEqual([]);

    const all = await listInstances(userB.token, { first: 100 });
    expect(all.items.some((item) => item.id === specialInstanceId.toString())).toBe(false);
    expect(all.items.some((item) => item.id === tokenInstanceId.toString())).toBe(false);

    const detail = await gql<{ workflowInstance: unknown }>(
      WORKFLOW_INSTANCE_DETAIL_QUERY,
      { id: tokenInstanceId.toString() },
      userB.token,
    );
    expect(detail.errors).toBeUndefined();
    expect(detail.data!.workflowInstance).toBeNull();
  });

  it('API-WCLP11 关联工作区删除后列表主体可用，workspace=null 且不整页报错', async () => {
    await db()
      .collection('controllerworkspaces')
      .deleteOne({ _id: wsDegraded });
    const body = await gql<{ workflowInstances: ListResult }>(
      WORKFLOW_INSTANCES_QUERY,
      { workspaceId: wsDegraded.toString() },
      userA.token,
    );
    expect(body.errors).toBeUndefined();
    const item = body.data!.workflowInstances.items.find((row) => row.id === degradedInstanceId.toString())!;
    expect(item).toBeDefined();
    expect(item.workspace).toBeNull();
    expect(item.controller?.id).toBe(controllerId.toString());
    expect(item.unavailableReason).toBeNull();
    expect(item.pullRequestLinks).toEqual([]);
    expect(item.pendingInteractionSessionIds).toEqual([]);
  });

  it('API-WCLP13 acpmessages 用量部分索引与 workflowinstances 分页索引', async () => {
    const indexes = (await db().collection('acpmessages').indexes()) as Array<{
      name?: string;
      key: Record<string, unknown>;
      partialFilterExpression?: Record<string, unknown>;
    }>;
    const usage = indexes.find((index) => index.name === 'acp_usage_session_id_desc');
    expect(usage, '迁移 040 应创建 acp_usage_session_id_desc').toBeDefined();
    expect(usage!.key).toEqual({ sessionId: 1, _id: -1 });
    expect(usage!.partialFilterExpression).toEqual({ 'content.sessionUpdate': 'usage_update' });
    const sameKey = indexes.filter(
      (index) => JSON.stringify(index.key) === JSON.stringify({ sessionId: 1, _id: -1 }),
    );
    expect(sameKey).toHaveLength(1);

    const pageIndexes = (await db().collection('workflowinstances').indexes()) as Array<{
      name?: string;
      key: Record<string, unknown>;
      partialFilterExpression?: Record<string, unknown>;
    }>;
    const expected = {
      workflow_instance_user_active_created_id: { tenantId: 1, userId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
      workflow_instance_user_workspace_created_id: { tenantId: 1, userId: 1, workspaceId: 1, createdAt: -1, _id: -1 },
      workflow_instance_user_controller_active_created_id: { tenantId: 1, userId: 1, controllerId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
      workflow_instance_user_archived_created_id: { tenantId: 1, userId: 1, createdAt: -1, _id: -1 },
      workflow_instance_user_working_directory_created_id: { tenantId: 1, userId: 1, workingDirectoryId: 1, createdAt: -1, _id: -1 },
      workflow_instance_resource_scope: { resourceScopeId: 1 },
      workflow_instance_resource_active_created_id: { resourceWorkspaceId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
      workflow_instance_resource_working_directory_created_id: { resourceWorkspaceId: 1, workingDirectoryId: 1, createdAt: -1, _id: -1 },
      workflow_instance_resource_workspace_created_id: { resourceWorkspaceId: 1, workspaceId: 1, createdAt: -1, _id: -1 },
      workflow_instance_resource_controller_active_created_id: { resourceWorkspaceId: 1, controllerId: 1, archivedAt: 1, createdAt: -1, _id: -1 },
      workflow_instance_resource_archived_created_id: { resourceWorkspaceId: 1, createdAt: -1, _id: -1 },
    };
    // 仅统计迁移 041 的游标分页索引；资源进程域索引（#829
    // workflow_instance_resource_scope）不属于分页索引，避免前缀匹配误收。
    const paginationIndexes = pageIndexes.filter((index) =>
      /^workflow_instance_(user|resource)_.*_created_id$/.test(index.name ?? ''),
    );
    expect(paginationIndexes.map((index) => index.name).sort()).toEqual(
      Object.keys(expected).sort(),
    );
    for (const [name, key] of Object.entries(expected)) {
      const index = paginationIndexes.find((item) => item.name === name);
      expect(index, `迁移 041 应创建 ${name}`).toBeDefined();
      expect(index!.key).toEqual(key);
      // 每个键序只允许一个索引（含历史默认名重复即失败）
      expect(
        pageIndexes.filter((item) => JSON.stringify(item.key) === JSON.stringify(key)),
        `${name} 存在同键重复索引`,
      ).toHaveLength(1);
    }
    const archivedIndexNames = [
      'workflow_instance_user_archived_created_id',
      'workflow_instance_resource_archived_created_id',
    ];
    for (const name of archivedIndexNames) {
      expect(
        paginationIndexes.find((item) => item.name === name)!.partialFilterExpression,
        `${name} partialFilterExpression`,
      ).toEqual({ archivedAt: { $type: 'date' } });
    }
    for (const name of Object.keys(expected).filter(
      (name) => !archivedIndexNames.includes(name),
    )) {
      expect(
        paginationIndexes.find((item) => item.name === name)!.partialFilterExpression,
        `${name} 不应有 partialFilterExpression`,
      ).toBeUndefined();
    }

    const migrations = await db()
      .collection('migrations')
      .find({ name: { $in: ['040-acp-message-usage-index', '041-workflow-instance-page-indexes'] } })
      .toArray();
    expect(migrations.map((row) => row.name).sort()).toEqual([
      '040-acp-message-usage-index',
      '041-workflow-instance-page-indexes',
    ]);
  });
});
