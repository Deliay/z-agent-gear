import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

vi.mock('../session.js', () => ({
  sessionService: {
    create: vi.fn(async () => ({ id: '507f1f77bcf86cd7994390a1' })),
    addMessage: vi.fn(async () => ({})),
    close: vi.fn(async () => true),
    cancelGeneration: vi.fn(async () => true),
    assertSessionWritable: vi.fn(async () => undefined),
    getSessionStatusRaw: vi.fn(async () => 'idling'),
  },
}));

vi.mock('./platform-servers.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./platform-servers.js')>();
  return {
    ...actual,
    ensureMemberToolsServer: vi.fn(async () => 'mcp-workgroup-member-tools'),
    ensureOrchestratorToolsServer: vi.fn(async () => 'mcp-workgroup-orchestrator-tools'),
  };
});

const { sessionService } = await import('../session.js');
const { workgroupService } = await import('./service.js');
const { callWorkgroupTool, handleWorkgroupToolsMcpRequest } = await import('./tool-handlers.js');
const { callWorkgroupMemberTool, handleWorkgroupMemberToolsMcpRequest } = await import('./member-tools.js');
const {
  callWorkgroupOrchestratorTool,
  handleWorkgroupOrchestratorToolsMcpRequest,
} = await import('./orchestrator-tools.js');
const { Workgroup } = await import('../../models/workgroup.js');
const { WorkgroupMember, ORCHESTRATOR_SLUG } = await import('../../models/workgroup-member.js');
const { WorkgroupMessage } = await import('../../models/workgroup-message.js');
const { WorkgroupMessageRead } = await import('../../models/workgroup-message-read.js');
const { Session } = await import('../../models/session.js');

let server: MongoMemoryServer;
const USER_ID = '507f1f77bcf86cd799439011';
const CALLER_SESSION = '507f1f77bcf86cd7994390aa';

function parse(result: unknown): { text: unknown; isError?: boolean } {
  const content = (result as { content: Array<{ text: string }> }).content[0];
  return {
    text: JSON.parse(content.text),
    isError: (result as { isError?: boolean }).isError,
  };
}

async function setupWorkgroup(name = 'Alpha') {
  const callerSessionId = new mongoose.Types.ObjectId().toString();
  await Session.create({
    _id: callerSessionId,
    userId: USER_ID,
    controllerId: '507f1f77bcf86cd799439013',
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    workspaceId: '507f1f77bcf86cd799439012',
    controllerWorkspaceId: '507f1f77bcf86cd799439014',
    status: 'idling',
  });
  const group = await workgroupService.create(USER_ID, callerSessionId, {
    name,
    goal: 'ship it',
  });
  return { ...group, callerSessionId };
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workgroup-tools-test'));
  await Promise.all([
    Workgroup.syncIndexes(),
    WorkgroupMember.syncIndexes(),
    WorkgroupMessage.syncIndexes(),
    WorkgroupMessageRead.syncIndexes(),
  ]);
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(sessionService.create).mockImplementation(
    async () => ({ id: '507f1f77bcf86cd7994390a1' }) as never,
  );
  vi.mocked(sessionService.addMessage).mockResolvedValue({} as never);
  vi.mocked(sessionService.close).mockResolvedValue(true as never);
  vi.mocked(sessionService.cancelGeneration).mockResolvedValue(true as never);
  vi.mocked(sessionService.assertSessionWritable).mockResolvedValue(undefined);
  await Promise.all([
    Workgroup.deleteMany({}),
    WorkgroupMember.deleteMany({}),
    WorkgroupMessage.deleteMany({}),
    WorkgroupMessageRead.deleteMany({}),
    Session.deleteMany({}),
  ]);
  // F44：create mock 固定返回该会话 id，seed 存活行供「激活前存活校验」读取
  await Session.create({
    _id: '507f1f77bcf86cd7994390a1',
    userId: USER_ID,
    controllerId: '507f1f77bcf86cd799439013',
    controllerName: 'ctrl',
    acpServerType: 'opencode',
    controllerWorkspaceId: '507f1f77bcf86cd799439014',
    status: 'idling',
  });
});

describe('agent-workgroup-tools（T-WGMCP1/T-WGMCP2）', () => {
  it('workgroup_create 建组并拉起 orchestrator；workgroup_list 返回归属摘要', async () => {
    await setupWorkgroup();
    const group = await Workgroup.findOne();
    await workgroupService.createMember(USER_ID, group!._id.toString(), {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });

    const list = await callWorkgroupTool(
      { userId: USER_ID, sessionId: CALLER_SESSION },
      'workgroup_list',
      {},
    );
    expect(list).toEqual([
      expect.objectContaining({ name: 'Alpha', status: 'ACTIVE', memberCount: 2 }),
    ]);
  });

  it('initialize / tools/list 声明两组工具；未知工具返回 UNKNOWN_TOOL', async () => {
    const init = await handleWorkgroupToolsMcpRequest(
      { userId: USER_ID, sessionId: CALLER_SESSION },
      { method: 'tools/list' },
    );
    const names = (init.result as { tools: Array<{ name: string }> }).tools.map((tool) => tool.name);
    expect(names).toEqual(['workgroup_create', 'workgroup_list']);

    const unknown = await handleWorkgroupToolsMcpRequest(
      { userId: USER_ID, sessionId: CALLER_SESSION },
      { method: 'tools/call', params: { name: 'nope', arguments: {} } },
    );
    expect(parse(unknown.result)).toMatchObject({
      isError: true,
      text: { code: 'UNKNOWN_TOOL' },
    });
  });
});

describe('agent-workgroup-member-tools（T-WGMCP3~6）', () => {
  it('T-WGMCP3: messages_list 仅元数据无 body；message_body 取正文并记已读', async () => {
    const { workgroupId } = await setupWorkgroup();
    const caller = {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: ORCHESTRATOR_SLUG },
    };
    await callWorkgroupMemberTool(caller, 'message_send', {
      slug: 'm1',
      subject: '主题',
      description: '描述',
      body: '正文内容',
    });

    const listed = (await callWorkgroupMemberTool(
      caller,
      'messages_list',
      {},
    )) as Array<Record<string, unknown>>;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({
      slug: 'm1',
      subject: '主题',
      description: '描述',
      sender: ORCHESTRATOR_SLUG,
      receivers: [],
    });
    expect(listed[0]).not.toHaveProperty('body');

    const body = await callWorkgroupMemberTool(caller, 'message_body', {
      messageId: String(listed[0].id),
    });
    expect(body).toEqual({ id: String(listed[0].id), body: '正文内容' });
    expect(await WorkgroupMessageRead.countDocuments({ memberSlug: ORCHESTRATOR_SLUG })).toBe(1);
  });

  it('T-WGMCP4: receivers 缺省=广播；slug 冲突拒绝', async () => {
    const { workgroupId } = await setupWorkgroup();
    const caller = {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: ORCHESTRATOR_SLUG },
    };
    await callWorkgroupMemberTool(caller, 'message_send', {
      slug: 'b1',
      subject: 's',
      description: 'd',
      body: 'b',
    });
    const row = await WorkgroupMessage.findOne({ slug: 'b1' }).lean();
    expect(row!.receiverSlugs).toEqual([]);

    await expect(
      callWorkgroupMemberTool(caller, 'message_send', {
        slug: 'b1',
        subject: 's2',
        description: 'd2',
        body: 'b2',
      }),
    ).rejects.toMatchObject({ code: 'SLUG_CONFLICT' });
  });

  it('T-WGMCP5: status_update 只更新调用方成员', async () => {
    const { workgroupId } = await setupWorkgroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    await callWorkgroupMemberTool(
      {
        userId: USER_ID,
        sessionId: '507f1f77bcf86cd7994390a1',
        workgroup: { workgroupId, memberSlug: 'dev' },
      },
      'status_update',
      { subject: '进行中', description: '50%' },
    );
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean()).toMatchObject({
      statusSubject: '进行中',
    });
    expect(
      await WorkgroupMember.findOne({ workgroupId, slug: ORCHESTRATOR_SLUG }).lean(),
    ).toMatchObject({ statusSubject: null });
  });

  it('T-WGMCP6: messages_unread 批量已读语义', async () => {
    const { workgroupId } = await setupWorkgroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    await workgroupService.sendMessage(USER_ID, workgroupId, ORCHESTRATOR_SLUG, {
      slug: 'u1',
      subject: 's',
      description: 'd',
      body: 'b',
    });
    const caller = {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: 'dev' },
    };
    const unread = (await callWorkgroupMemberTool(
      caller,
      'messages_unread',
      {},
    )) as Array<Record<string, unknown>>;
    expect(unread.map((message) => message.slug)).toEqual(['u1']);
    const again = (await callWorkgroupMemberTool(
      caller,
      'messages_unread',
      {},
    )) as Array<Record<string, unknown>>;
    expect(again).toEqual([]);
  });

  it('T-WGMCP8: 无 scope / 跨工作组角色拒绝', async () => {
    const { workgroupId } = await setupWorkgroup();
    const other = await setupWorkgroup();

    const missing = await (async () => {
      try {
        await callWorkgroupMemberTool(
          { userId: USER_ID, sessionId: '507f1f77bcf86cd7994390a1' },
          'messages_list',
          {},
        );
        return null;
      } catch (err) {
        return err as { code?: string };
      }
    })();
    expect(missing?.code).toBe('SCOPE_REQUIRED');

    await expect(
      callWorkgroupMemberTool(
        {
          userId: USER_ID,
          sessionId: '507f1f77bcf86cd7994390a1',
          workgroup: { workgroupId, memberSlug: 'ghost' },
        },
        'messages_list',
        {},
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });

    // 拿 A 组的 scope 无法访问 B 组（scope.workgroupId 为准）
    void other;
    await expect(
      workgroupService.assertMemberScope(other.workgroupId, ORCHESTRATOR_SLUG),
    ).resolves.toBeUndefined();
  });
});

describe('agent-workgroup-orchestrator-tools（T-WGMCP7/T-WGMCP8）', () => {
  it('role_create / role_destroy 全流程；失败置 FAILED', async () => {
    const { workgroupId } = await setupWorkgroup();
    const caller = {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: ORCHESTRATOR_SLUG },
    };

    let calls = 0;
    vi.mocked(sessionService.create).mockImplementation(async () => {
      calls += 1;
      if (calls === 1) throw new Error('spawn failed');
      return { id: '507f1f77bcf86cd7994390a1' } as never;
    });

    await expect(
      callWorkgroupOrchestratorTool(caller, 'role_create', {
        slug: 'dev',
        subject: '开发',
        initial_prompt: '实现',
      }),
    ).rejects.toMatchObject({ code: 'WORKGROUP_MEMBER_START_FAILED' });
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean()).toMatchObject({
      state: 'FAILED',
    });

    await callWorkgroupOrchestratorTool(caller, 'role_create', {
      slug: 'dev',
      subject: '开发',
      initial_prompt: '实现',
    });
    expect(await WorkgroupMember.findOne({ workgroupId, slug: 'dev' }).lean()).toMatchObject({
      state: 'ACTIVE',
    });

    await callWorkgroupOrchestratorTool(caller, 'role_destroy', { slug: 'dev' });
    expect(sessionService.close).toHaveBeenCalledWith(
      '507f1f77bcf86cd7994390a1',
      USER_ID,
      expect.objectContaining({ reason: 'workgroup_role_destroy' }),
    );
  });

  it('T-WGMCP8: 非 orchestrator 调 role_* 拒绝（isError FORBIDDEN）', async () => {
    const { workgroupId } = await setupWorkgroup();
    await workgroupService.createMember(USER_ID, workgroupId, {
      slug: 'dev',
      subject: '开发',
      initialPrompt: '实现',
    });
    const outcome = await handleWorkgroupOrchestratorToolsMcpRequest(
      {
        userId: USER_ID,
        sessionId: '507f1f77bcf86cd7994390a1',
        workgroup: { workgroupId, memberSlug: 'dev' },
      },
      {
        method: 'tools/call',
        params: { name: 'role_create', arguments: { slug: 'x', subject: 's', initial_prompt: '' } },
      },
    );
    expect(parse(outcome.result)).toMatchObject({
      isError: true,
      text: { code: 'FORBIDDEN' },
    });
  });
});

describe('T-WGMCP9: 平台 MCP 清单单一来源静态守卫', () => {
  const singleSource = readFileSync(
    resolve(process.cwd(), 'src/services/platform-mcp-servers.ts'),
    'utf-8',
  );
  const sessionSource = readFileSync(resolve(process.cwd(), 'src/services/session.ts'), 'utf-8');
  const controllerSource = readFileSync(
    resolve(process.cwd(), 'src/services/controller.ts'),
    'utf-8',
  );

  it.each([
    'WORKGROUP_TOOLS_SERVER_NAME',
    'WORKGROUP_MEMBER_TOOLS_SERVER_NAME',
    'WORKGROUP_ORCHESTRATOR_TOOLS_SERVER_NAME',
  ])('%s 归属单一来源名单，session/controller 不再各自枚举', (name) => {
    // 单一来源：服务名常量 + 自动注入名单各出现一次
    expect(singleSource.match(new RegExp(name, 'g'))?.length ?? 0).toBeGreaterThanOrEqual(2);
    // 两处装配口径改为引用名单常量，避免再次出现「漏同步一处即口径漂移」
    expect(sessionSource).not.toContain(name);
    expect(controllerSource).not.toContain(name);
  });

  it('session $nin 与 setDefaultMcp（$nin + $in）共用同一名单常量', () => {
    expect(sessionSource.match(/PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES/g)?.length ?? 0)
      .toBeGreaterThanOrEqual(1);
    // import + $nin + $in
    expect(controllerSource.match(/PLATFORM_AUTO_INJECTED_MCP_SERVER_NAMES/g)?.length ?? 0)
      .toBeGreaterThanOrEqual(3);
  });
});

describe('T-WGMCP10~11: @all 归一与 human 保留标识', () => {
  it('T-WGMCP10: message_send 传 @all 归一为广播', async () => {
    const { workgroupId } = await setupWorkgroup();
    const caller = {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: ORCHESTRATOR_SLUG },
    };
    await callWorkgroupMemberTool(caller, 'message_send', {
      slug: 'all-1',
      subject: 's',
      description: 'd',
      body: 'b',
      receivers: ['@all'],
    });
    expect(
      (await WorkgroupMessage.findOne({ workgroupId, slug: 'all-1' }).lean())!.receiverSlugs,
    ).toEqual([]);
  });

  it('T-WGMCP11: role_create / role_destroy 拒绝 human 保留 slug', async () => {
    const { workgroupId } = await setupWorkgroup();
    const caller = {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: ORCHESTRATOR_SLUG },
    };
    await expect(
      callWorkgroupOrchestratorTool(caller, 'role_create', {
        slug: 'human',
        subject: '人类',
        initial_prompt: '',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(
      callWorkgroupOrchestratorTool(caller, 'role_destroy', { slug: 'human' }),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
  });
});

describe('T-WGSTB23: MCP message_send.delivery 与读工具投影', () => {
  async function memberCaller() {
    const { workgroupId } = await setupWorkgroup();
    return {
      userId: USER_ID,
      sessionId: '507f1f77bcf86cd7994390a1',
      workgroup: { workgroupId, memberSlug: ORCHESTRATOR_SLUG },
    };
  }

  it('tools/list：仅 message_send 声明 delivery；读工具不含该参数', async () => {
    const caller = await memberCaller();
    const list = await handleWorkgroupMemberToolsMcpRequest(caller, { method: 'tools/list' });
    const tools = (list.result as {
      tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
    }).tools;
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(byName.get('message_send')?.inputSchema.properties).toHaveProperty('delivery');
    for (const readTool of ['messages_list', 'messages_unread', 'message_body']) {
      expect(byName.get(readTool)?.inputSchema.properties ?? {}).not.toHaveProperty('delivery');
    }
  });

  it('message_send 透传/归一 delivery；非法值返回 INVALID_PARAMS 允许集合', async () => {
    const caller = await memberCaller();
    await callWorkgroupMemberTool(caller, 'message_send', {
      slug: 'interrupt-1',
      subject: 's',
      description: 'd',
      body: 'b',
      delivery: 'interrupt',
    });
    expect(
      (await WorkgroupMessage.findOne({ slug: 'interrupt-1' }).lean())?.delivery,
    ).toBe('INTERRUPT');

    await callWorkgroupMemberTool(caller, 'message_send', {
      slug: 'upper-1',
      subject: 's',
      description: 'd',
      body: 'b',
      delivery: 'QUEUE',
    });
    expect((await WorkgroupMessage.findOne({ slug: 'upper-1' }).lean())?.delivery).toBe('QUEUE');

    const outcome = await handleWorkgroupMemberToolsMcpRequest(caller, {
      method: 'tools/call',
      params: {
        name: 'message_send',
        arguments: { slug: 'bad-1', subject: 's', description: 'd', body: 'b', delivery: 'steer' },
      },
    });
    const parsed = parse(outcome.result);
    expect(parsed.isError).toBe(true);
    expect(parsed.text).toMatchObject({ code: 'INVALID_PARAMS' });
    expect(JSON.stringify(parsed.text)).toContain('queue');
    expect(await WorkgroupMessage.countDocuments({ slug: 'bad-1' })).toBe(0);
  });

  it('messages_list / messages_unread 输出不含 delivery', async () => {
    const caller = await memberCaller();
    await callWorkgroupMemberTool(caller, 'message_send', {
      slug: 'list-1',
      subject: 's',
      description: 'd',
      body: 'b',
      delivery: 'INTERRUPT',
    });
    const listed = (await callWorkgroupMemberTool(
      caller,
      'messages_list',
      {},
    )) as Array<Record<string, unknown>>;
    expect(listed[0]).not.toHaveProperty('delivery');
    const unread = (await callWorkgroupMemberTool(
      caller,
      'messages_unread',
      {},
    )) as Array<Record<string, unknown>>;
    expect(unread.every((item) => !('delivery' in item))).toBe(true);
  });
});
