import { test, expect, type Page } from '@playwright/test';
import Redis from 'ioredis';
import { randomUUID } from 'node:crypto';
import {
  createControllerKey,
  createSession,
  createWorkspace,
  gqlRequest,
  loginViaUI,
  registerController,
  registerUser,
  type FakeController,
} from './helpers';

/**
 * Workgroup E2E（需求 #608 / 计划 Phase 6 E2E-WG1~6）。
 *
 * 前置：`aspire start && aspire wait agent-web agent-api controller-api`，注入 `REDIS_URL`
 * （复用 agent-api MCP relay：`mcp:relay:request`/`mcp:relay:response:{requestId}` 直调平台 MCP）
 * 与开户凭据（`INTERNAL_API_TOKEN` 或 `MONGODB_URI`）。缺 `REDIS_URL` 时整组跳过。
 *
 * 覆盖：
 * - E2E-WG1 workgroup_create（真实平台 MCP）→ 页面 Dashboard 展示编排者；
 * - E2E-WG2 三 tab 切换；
 * - E2E-WG3 role_create → Dashboard 出现成员 → 点击切换左侧会话；
 * - E2E-WG4 message_send → messages_unread → Messages 展开正文；
 * - E2E-WG5 Graph 出边（发送者→接收者、广播多边、同向聚合）；
 * - E2E-WG6 role_destroy → 会话只读回看/无「继续」→ 归档后全部只读 → 删除。
 */

const REDIS_URL = process.env.REDIS_URL;
const WORKGROUP_TOOLS = 'agent-workgroup-tools';
const MEMBER_TOOLS = 'agent-workgroup-member-tools';
const ORCHESTRATOR_TOOLS = 'agent-workgroup-orchestrator-tools';

function redisClient(): Redis {
  return new Redis(REDIS_URL!, {
    ...(REDIS_URL!.startsWith('rediss://')
      ? { tls: { rejectUnauthorized: false } }
      : {}),
  });
}

interface McpOutcome {
  ok: boolean;
  value?: unknown;
  code?: string;
  message?: string;
}

/** 经 agent-api MCP relay 调用平台工具（与 controller-api 中继同协议） */
async function mcpCall(
  publisher: Redis,
  subscriber: Redis,
  input: {
    sessionId: string;
    token: string;
    serverName: string;
    name: string;
    args?: Record<string, unknown>;
  },
): Promise<McpOutcome> {
  const requestId = randomUUID();
  const responseChannel = `mcp:relay:response:${requestId}`;
  await subscriber.subscribe(responseChannel);

  const response = new Promise<{ status: number; body: unknown }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`MCP relay timeout: ${input.name}`)), 30_000);
    subscriber.on('message', (channel, raw) => {
      if (channel !== responseChannel) return;
      clearTimeout(timer);
      const parsed = JSON.parse(raw) as { status: number; body: unknown };
      resolve(parsed);
    });
  });

  await publisher.publish(
    'mcp:relay:request',
    JSON.stringify({
      requestId,
      sessionId: input.sessionId,
      serverName: input.serverName,
      token: input.token,
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: input.name, arguments: input.args ?? {} },
      },
    }),
  );

  const result = await response;
  await subscriber.unsubscribe(responseChannel);
  const body = result.body as {
    result?: { content?: Array<{ text: string }>; isError?: boolean };
    error?: { code: string; message: string };
  };
  if (body.error) {
    return { ok: false, code: body.error.code, message: body.error.message };
  }
  const text = body.result?.content?.[0]?.text ?? 'null';
  const parsed = JSON.parse(text) as Record<string, unknown>;
  if (body.result?.isError) {
    return {
      ok: false,
      code: typeof parsed.code === 'string' ? parsed.code : 'ERROR',
      message: typeof parsed.message === 'string' ? parsed.message : text,
    };
  }
  return { ok: true, value: parsed };
}

async function graphql<T>(
  page: Page,
  query: string,
  variables: Record<string, unknown> | undefined,
  token: string,
): Promise<T> {
  const res = await gqlRequest(page, query, variables, token);
  const body = (await res.json()) as { data?: T; errors?: Array<{ message: string }> };
  if (!body.data) throw new Error(body.errors?.map((e) => e.message).join('; ') ?? 'no data');
  return body.data;
}

const WORKGROUP = `
  query Workgroup($id: ID!) {
    workgroup(id: $id) {
      id name status
      members { slug kind state sessionId statusSubject }
      messages { id slug subject description sender receivers }
    }
  }
`;

interface WorkgroupPayload {
  workgroup: {
    id: string;
    name: string;
    status: string;
    members: Array<{
      slug: string;
      kind: string;
      state: string;
      sessionId: string | null;
      statusSubject: string | null;
    }>;
    messages: Array<{
      id: string;
      slug: string;
      subject: string;
      description: string;
      sender: string;
      receivers: string[];
    }>;
  } | null;
}

async function waitForToken(tokens: Map<string, string>, sessionId: string): Promise<string> {
  for (let i = 0; i < 100; i += 1) {
    const token = tokens.get(sessionId);
    if (token) return token;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`session ${sessionId} acp:start token not captured`);
}

async function waitForWorkgroup(
  page: Page,
  token: string,
  workgroupId: string,
  predicate: (payload: WorkgroupPayload['workgroup']) => boolean,
): Promise<NonNullable<WorkgroupPayload['workgroup']>> {
  for (let i = 0; i < 50; i += 1) {
    const data = await graphql<WorkgroupPayload>(page, WORKGROUP, { id: workgroupId }, token);
    if (data.workgroup && predicate(data.workgroup)) return data.workgroup;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('workgroup state did not converge');
}

test.describe('Workgroup E2E（真实平台 MCP）', () => {
  test.skip(!REDIS_URL, 'requires REDIS_URL for MCP relay');

  test('E2E-WG1~6: create → role → messages → graph → destroy/archive/delete', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const publisher = redisClient();
    const subscriber = redisClient();
    const { token, username } = await registerUser(page);
    const { rawKey } = await createControllerKey(page, token);
    const controller: FakeController = await registerController(rawKey);

    // 捕获每个会话的 MCP endpoint token；会话默认建 worktree：伪控制器即时确认
    const tokens = new Map<string, string>();
    controller.socket.on('acp:start', (data: { sessionId?: string; mcpEndpoint?: { token?: string } }) => {
      if (data.sessionId && data.mcpEndpoint?.token) tokens.set(data.sessionId, data.mcpEndpoint.token);
    });
    controller.socket.on('git:worktree:add', (data: { requestId: string } & Record<string, unknown>) => {
      controller.socket.emit('git:worktree:add:result', {
        requestId: data.requestId,
        success: true,
        worktreePath: data.worktreePath,
        branch: data.branch,
      });
    });
    controller.socket.on('git:worktree:remove', (data: { requestId: string }) => {
      controller.socket.emit('git:worktree:remove:result', {
        requestId: data.requestId,
        success: true,
      });
    });

    try {
      const workspace = await createWorkspace(
        page,
        controller.controllerId,
        `/home/e2e/workgroup-${Date.now()}`,
        token,
      );
      // 调用会话（普通会话；workgroup_create 从其快照推导 controller/工作区/agentConfig）
      const callerSessionId = await createSession(
        page,
        controller.controllerId,
        token,
        workspace.id,
      );
      const callerToken = await waitForToken(tokens, callerSessionId);

      const name = `E2E 工作组 ${Date.now()}`;
      const created = await mcpCall(publisher, subscriber, {
        sessionId: callerSessionId,
        token: callerToken,
        serverName: WORKGROUP_TOOLS,
        name: 'workgroup_create',
        args: { name, goal: 'E2E 验收目标' },
      });
      expect(created.ok, JSON.stringify(created)).toBe(true);
      const workgroupId = (created.value as { workgroupId: string }).workgroupId;

      const orchestratorWorkgroup = await waitForWorkgroup(
        page,
        token,
        workgroupId,
        (group) => Boolean(group && group.members.some((member) => member.kind === 'ORCHESTRATOR')),
      );
      const orchestrator = orchestratorWorkgroup.members.find(
        (member) => member.kind === 'ORCHESTRATOR',
      )!;
      expect(orchestrator.state).toBe('ACTIVE');
      const orchestratorToken = await waitForToken(tokens, orchestrator.sessionId!);

      // E2E-WG1: UI Dashboard 展示编排者
      await loginViaUI(page, username);
      await page.goto(`/workgroups/${workgroupId}`);
      await expect(page.getByTestId('workgroup-page')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('workgroup-member-row-orchestrator')).toBeVisible();
      // 建组自动生成 @人类（不可销毁、无会话）
      await expect(page.getByTestId('workgroup-member-row-human')).toBeVisible();
      await expect(page.getByTestId('workgroup-member-row-human')).toContainText('人类参与者');
      await expect(page.getByTestId('workgroup-session-pane')).toHaveAttribute(
        'data-session-id',
        orchestrator.sessionId!,
      );

      // E2E-WG2: 三 tab 切换（此时尚无消息 → Messages 空态）
      await page.getByTestId('workgroup-tab-messages').click();
      await expect(page.getByText('暂无消息')).toBeVisible();
      await page.getByTestId('workgroup-tab-graph').click();
      await expect(page.getByTestId('workgroup-graph')).toBeVisible();
      await page.getByTestId('workgroup-tab-dashboard').click();

      // E2E-WGO4: 点击 @人类 行切 Messages tab，左侧会话保持不变
      await page.getByTestId('workgroup-member-row-human').click();
      await expect(page.getByTestId('workgroup-message-composer')).toBeVisible();
      await expect(page.getByTestId('workgroup-session-pane')).toHaveAttribute(
        'data-session-id',
        orchestrator.sessionId!,
      );
      await page.getByTestId('workgroup-tab-dashboard').click();

      // E2E-WG3: role_create → Dashboard 出现成员 → 点击切换左侧会话
      const role = await mcpCall(publisher, subscriber, {
        sessionId: orchestrator.sessionId!,
        token: orchestratorToken,
        serverName: ORCHESTRATOR_TOOLS,
        name: 'role_create',
        args: { slug: 'dev', subject: '开发角色', initial_prompt: '实现功能并同步进展' },
      });
      expect(role.ok, JSON.stringify(role)).toBe(true);
      await expect(page.getByTestId('workgroup-member-row-dev')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('workgroup-member-row-dev')).toContainText('开发角色');

      const devGroup = await waitForWorkgroup(
        page,
        token,
        workgroupId,
        (group) => Boolean(group?.members.find((member) => member.slug === 'dev')?.sessionId),
      );
      const dev = devGroup.members.find((member) => member.slug === 'dev')!;
      const devToken = await waitForToken(tokens, dev.sessionId!);

      await page.getByTestId('workgroup-member-row-dev').click();
      await expect(page.getByTestId('workgroup-session-pane')).toHaveAttribute(
        'data-session-id',
        dev.sessionId!,
      );

      // E2E-WG4: 成员发广播 → 编排者 messages_unread 拿到（未读语义）→ UI 展开正文
      const sent = await mcpCall(publisher, subscriber, {
        sessionId: dev.sessionId!,
        token: devToken,
        serverName: MEMBER_TOOLS,
        name: 'message_send',
        args: {
          slug: 'dev-progress',
          subject: '开发进展',
          description: '首条进展',
          body: '这是开发正文',
        },
      });
      expect(sent.ok, JSON.stringify(sent)).toBe(true);

      const unread = await mcpCall(publisher, subscriber, {
        sessionId: orchestrator.sessionId!,
        token: orchestratorToken,
        serverName: MEMBER_TOOLS,
        name: 'messages_unread',
      });
      expect(unread.ok).toBe(true);
      expect(unread.value as Array<{ slug: string }>).toEqual([
        expect.objectContaining({ slug: 'dev-progress' }),
      ]);

      await page.getByTestId('workgroup-tab-messages').click();
      await expect(page.getByTestId('workgroup-message-row-dev-progress')).toBeVisible({
        timeout: 15000,
      });
      // E2E-WGO3: 广播对 @人类 未读高亮 → 展开正文即收敛
      await expect(page.getByTestId('workgroup-message-unread-dev-progress')).toBeVisible();
      await page.getByTestId('workgroup-message-row-dev-progress').click();
      await expect(page.getByTestId('workgroup-message-body-dev-progress')).toContainText(
        '这是开发正文',
      );
      await expect(page.getByTestId('workgroup-message-unread-dev-progress')).toHaveCount(0);

      // E2E-WGO2: 人类仅填正文即可发给 @orchestrator（默认接收者）
      await page.getByLabel('消息正文').fill('人类请求协助');
      await page.getByRole('button', { name: '发送消息' }).click();
      await expect(page.getByText('人类请求协助')).toBeVisible({ timeout: 15000 });
      // 人类发送与 MCP 未读读取可能在毫秒级交错（全量曾偶发一次空数组）；
      // 用有界轮询等待未读可读，仍严格断言 sender=human，不降低语义。
      await expect
        .poll(
          async () => {
            const outcome = await mcpCall(publisher, subscriber, {
              sessionId: orchestrator.sessionId!,
              token: orchestratorToken,
              serverName: MEMBER_TOOLS,
              name: 'messages_unread',
            });
            expect(outcome.ok, JSON.stringify(outcome)).toBe(true);
            return (outcome.value as Array<{ sender: string }>).some(
              (message) => message.sender === 'human',
            );
          },
          { timeout: 15000, intervals: [500, 1000] },
        )
        .toBe(true);

      // E2E-WG5: Graph 出边（dev → 全体广播 = dev→orchestrator 一条）
      await page.getByTestId('workgroup-tab-graph').click();
      // dev 广播 → orchestrator + @人类；再加人类定向 @orchestrator
      await expect(page.locator('.react-flow__node')).toHaveCount(3);
      await expect(page.locator('.react-flow__edge')).toHaveCount(3);
      await page.getByTestId('workgroup-tab-dashboard').click();

      // E2E-WG6: role_destroy → 成员会话只读回看且无「继续」
      const destroyed = await mcpCall(publisher, subscriber, {
        sessionId: orchestrator.sessionId!,
        token: orchestratorToken,
        serverName: ORCHESTRATOR_TOOLS,
        name: 'role_destroy',
        args: { slug: 'dev' },
      });
      expect(destroyed.ok, JSON.stringify(destroyed)).toBe(true);
      await expect(page.getByTestId('workgroup-member-row-dev')).toContainText('已销毁', {
        timeout: 15000,
      });
      // 服务端权威只读判定（P1-1）：销毁后成员会话 readOnlyReason 必须是 WORKGROUP_MEMBER_DESTROYED
      const devSessionState = await graphql<{
        session: { status: string; readOnlyReason: string | null } | null;
      }>(
        page,
        `query($id: ID!) { session(id: $id) { id status readOnlyReason } }`,
        { id: dev.sessionId! },
        token,
      );
      expect(devSessionState.session?.readOnlyReason).toBe('WORKGROUP_MEMBER_DESTROYED');
      await page.getByTestId('workgroup-member-row-dev').click();
      await expect(page.getByTestId('session-readonly-notice')).toContainText('角色已销毁', {
        timeout: 15000,
      });
      await expect(page.getByRole('button', { name: '继续' })).toHaveCount(0);

      // 归档：全部成员会话（含 orchestrator）只读
      await page.getByTitle('归档工作组').click();
      await page.getByRole('button', { name: '确认归档' }).click();
      await expect(page.getByRole('dialog')).toBeHidden({ timeout: 15000 });
      await expect(page.getByText('已归档').first()).toBeVisible({ timeout: 15000 });
      await page.getByTestId('workgroup-member-row-orchestrator').click();
      await expect(page.getByTestId('session-readonly-notice')).toContainText('工作组已归档', {
        timeout: 15000,
      });

      // 删除：导航离开且列表不再出现
      await page.getByTitle('删除工作组').click();
      await page.getByRole('button', { name: '确认删除' }).click();
      await expect(page).toHaveURL(/\/$/, { timeout: 15000 });
      await page.getByTestId('rail-item-workgroups').click();
      await expect(page.getByTestId(`workgroup-link-${workgroupId}`)).toHaveCount(0, { timeout: 15000 });

      // E2E-WGO1: 侧边栏「+」新建工作组 → 详情页 @orchestrator 会话拉起 + @人类 就位
      await page.getByLabel('新建工作组').first().click();
      const dialog = page.getByTestId('create-workgroup-dialog');
      await expect(dialog).toBeVisible();
      await dialog.getByLabel('工作组名称').fill(`UI 工作组 ${Date.now()}`);
      await dialog.getByLabel('工作组目标').fill('UI 创建验收');
      await dialog.getByLabel('控制器').selectOption(controller.controllerId);
      await expect(dialog.getByLabel('Harness')).not.toHaveValue('', { timeout: 15000 });
      await expect(dialog.getByLabel('项目工作区')).not.toHaveValue('', { timeout: 15000 });
      await dialog.getByRole('button', { name: '创建工作组' }).click();
      await expect(page.getByTestId('workgroup-page')).toBeVisible({ timeout: 30000 });
      await expect(page.getByTestId('workgroup-member-row-orchestrator')).toBeVisible({
        timeout: 30000,
      });
      await expect(page.getByTestId('workgroup-member-row-human')).toBeVisible();
    } finally {
      controller.disconnect();
      await publisher.quit();
      await subscriber.quit();
    }
  });
});
