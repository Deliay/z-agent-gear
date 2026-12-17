/**
 * API-HOF1~28：跨 Harness 会话接力（Portable Handoff，Issue #726）后端 API 集成测试。
 *
 * 覆盖：五节交接包与策略/裁剪、拉起形态与 Mode-Model、注入回执与降级兜底、
 * 守卫矩阵、源只读/留痕/多级血缘与零回归。
 * 执行：`pnpm --dir tests/api test -- run src/agent-api/session-handoff.test.ts`（需 Aspire 编排）。
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import mongoose from 'mongoose';
import type { Socket as ClientSocket } from 'socket.io-client';
import {
  ackHandoffStart,
  connectDb,
  createFreshController,
  createFrontUser,
  createStartedSession,
  defaultAcpServers,
  findMessages,
  findPlans,
  findSessionDoc,
  gql,
  gqlRequest,
  MONGODB_URI,
  seedAcpCapabilities,
  waitForHandoffStart,
  waitUntil,
  watchRedis,
  type FakeController,
} from './session-experience-support.js';

const HANDOFF = `
  mutation Handoff($input: HandoffSessionInput!) {
    handoffSession(input: $input) {
      session {
        id title status controllerId acpServerType cwd worktreePath worktreeBranch
        handedOffFromSessionId forkedFromSessionId workflowInstanceId workflowNodeId workgroupInstanceId
      }
    }
  }
`;

const CREATE_SESSION = `
  mutation CreateSession($input: CreateSessionInput!) {
    createSession(input: $input) { session { id status title cwd } }
  }
`;

interface HandoffSession {
  id: string;
  title: string;
  status: string;
  controllerId: string;
  acpServerType: string;
  cwd: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  handedOffFromSessionId: string | null;
  forkedFromSessionId: string | null;
  workflowInstanceId: string | null;
  workflowNodeId: string | null;
  workgroupInstanceId: string | null;
}

let token = '';
let controller: FakeController;
let workspaceId = '';
let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

/** 模型网关 mock（需在启动 Aspire 前把 CLOUD_HOST_MODEL_BASE_URL 指向本机空闲端口）。 */
const MODEL_BASE = process.env.CLOUD_HOST_MODEL_BASE_URL ?? '';
let modelMock: Server | null = null;
let modelVariant: 'success' | '402' | '500' | 'timeout' = 'success';
const modelRequests: Array<{ model?: string; messages?: Array<{ role: string; content: string }> }> = [];

async function startModelMock(): Promise<void> {
  if (!MODEL_BASE) return;
  const port = Number(new URL(MODEL_BASE).port || 80);
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        modelRequests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        modelRequests.push({});
      }
      if (modelVariant === 'timeout') return;
      if (modelVariant === '402') {
        res.writeHead(402, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'payment required' } }));
        return;
      }
      if (modelVariant === '500') {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'gateway down' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'cmpl-hof',
          object: 'chat.completion',
          created: 0,
          model: 'mock-handoff-summary',
          choices: [
            { index: 0, message: { role: 'assistant', content: '模型生成的交接摘要' }, finish_reason: 'stop' },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => {
    server.once('error', () => resolve());
    server.listen(port, () => {
      modelMock = server;
      resolve();
    });
  });
}

async function activeBillingKeys(sessionId: string): Promise<number> {
  if (!MONGODB_URI) return 0;
  return mongoose.connection
    .collection('billingapikeys')
    .countDocuments({ sessionId: new mongoose.Types.ObjectId(sessionId), status: 'active' });
}

async function handoff(input: Record<string, unknown>): Promise<HandoffSession> {
  const result = await gql<{ handoffSession: { session: HandoffSession } }>(HANDOFF, { input }, token);
  return result.handoffSession.session;
}

async function handoffError(
  input: Record<string, unknown>,
): Promise<{ message: string; code?: string }> {
  try {
    await handoff(input);
    throw new Error('expected handoffSession to fail');
  } catch (err) {
    const error = err as Error & { extensions?: { code?: string } };
    if (error.message === 'expected handoffSession to fail') throw error;
    return { message: error.message, code: error.extensions?.code };
  }
}

async function db() {
  return (await connectDb()).connection.db!;
}

async function updateSessionDb(id: string, update: Record<string, unknown>): Promise<void> {
  await (await db())
    .collection('sessions')
    .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: update });
}

async function insertMessages(
  sessionId: string,
  rows: Array<{
    direction: 'input' | 'output';
    type?: string;
    content: unknown;
    createdAt?: Date;
    reverted?: boolean;
    subagentId?: string | null;
  }>,
): Promise<void> {
  const base = Date.now();
  await (await db()).collection('acpmessages').insertMany(
    rows.map((row, index) => ({
      sessionId: new mongoose.Types.ObjectId(sessionId),
      direction: row.direction,
      type: row.type ?? 'text',
      content: row.content,
      metadata: null,
      messageId: `api-hof-${index}`,
      subagentId: row.subagentId ?? null,
      subagentPath: [],
      reverted: row.reverted ?? false,
      createdAt: row.createdAt ?? new Date(base + index),
      updatedAt: row.createdAt ?? new Date(base + index),
    })),
  );
}

function userChunk(text: string) {
  return { sessionUpdate: 'user_message_chunk', content: { type: 'text', text } };
}

function agentChunk(text: string) {
  return { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } };
}

async function createSource(options: { worktree?: boolean; cwd?: string; systemPrompt?: string } = {}): Promise<string> {
  controller.received.length = 0;
  const created = await createStartedSession(token, controller, {
    ...(options.systemPrompt ? { systemPrompt: options.systemPrompt } : {}),
  });
  // create() 会校验 existingWorktreePath 归属：必须落在控制器 worktree scope 内
  // （homeDir 展开后 `~/.zag/worktrees/<workspaceName>/`）。
  let worktreePath: string | undefined;
  if (options.worktree) {
    const d = await db();
    const doc = await findSessionDoc(created.sessionId);
    const ws = await d.collection('controllerworkspaces').findOne({ _id: doc?.controllerWorkspaceId });
    const name = String(ws?.name ?? 'workspace');
    worktreePath = `/home/fake/.zag/worktrees/${name}/wt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  }
  await updateSessionDb(created.sessionId, {
    ...(worktreePath ? { worktreePath, cwd: worktreePath } : {}),
    ...(options.cwd ? { cwd: options.cwd } : {}),
    currentModeId: 'mode-a',
    currentModelId: 'model-a',
  });
  return created.sessionId;
}

async function seedRichContext(sessionId: string): Promise<void> {
  const d = await db();
  await d.collection('sessionplans').insertMany([
    {
      sessionId: new mongoose.Types.ObjectId(sessionId),
      planId: 'plan-1',
      planType: 'items',
      entries: [
        { content: '拆分调度器', status: 'completed', priority: 'high' },
        { content: '补齐测试', status: 'in_progress', priority: 'medium' },
      ],
      content: null,
      path: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]);
  await insertMessages(sessionId, [
    { direction: 'input', content: userChunk('先把调度器拆开') },
    { direction: 'output', content: agentChunk('已完成第一版拆分') },
    { direction: 'input', content: userChunk('第3轮问题') },
    { direction: 'output', content: agentChunk('第3轮回复') },
    { direction: 'input', content: userChunk('第4轮问题') },
    { direction: 'output', content: agentChunk('第4轮回复') },
    { direction: 'input', content: userChunk('已回滚的对话内容XYZ'), reverted: true },
    { direction: 'output', content: agentChunk('已回滚的回复XYZ'), reverted: true },
    { direction: 'input', content: userChunk('子会话内容ABC'), subagentId: 'sub-1' },
    { direction: 'output', content: agentChunk('子会话回复ABC'), subagentId: 'sub-1' },
    {
      direction: 'output',
      type: 'tool_result',
      content: { title: 'run tests', locations: [{ path: 'src/scheduler.ts' }], output: 'X'.repeat(5_000) },
    },
    { direction: 'input', content: userChunk('继续补测试') },
    { direction: 'output', content: agentChunk('测试已补齐') },
  ]);
  await insertMessages(sessionId, [
    {
      direction: 'output',
      type: 'compaction',
      content: {
        sessionUpdate: 'compaction_update',
        compactionId: 'cmp-1',
        status: 'completed',
        summary: '此前完成了调度器主体拆分。',
      },
      createdAt: new Date(Date.now() - 60_000),
    },
  ]);
}

async function startHandoff(input: Record<string, unknown>): Promise<{
  promise: Promise<HandoffSession>;
  startPayload: Record<string, any>;
  newSessionId: string;
}> {
  await seedAcpCapabilities(controller.controllerId, defaultAcpServers());
  controller.received.length = 0;
  const promise = handoff(input);
  const startPayload = await waitForHandoffStart(controller);
  return { promise, startPayload, newSessionId: String(startPayload.sessionId) };
}

beforeAll(async () => {
  const user = await createFrontUser();
  token = user.token;
  controller = await createFreshController(token);
  await seedAcpCapabilities(controller.controllerId, defaultAcpServers());
  // 与 mock 控制器 homeDir 对齐（create() existingWorktreePath 归属校验）
  await (await db()).collection('controllers').updateOne(
    { _id: new mongoose.Types.ObjectId(controller.controllerId) },
    { $set: { homeDir: '/home/fake', platform: 'linux' } },
  );
  const created = await gql<{ createWorkspace: { id: string } }>(
    `mutation CreateWorkspace($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id } }`,
    { input: { controllerId: controller.controllerId, path: `/tmp/api-hof-${Date.now()}` } },
    token,
  );
  workspaceId = created.createWorkspace.id;
  await startModelMock();
  // fake controller 需保活 Redis `session:{keyId}`（TTL 90s）；否则长套件中途会被判离线。
  heartbeatTimer = setInterval(() => controller.client.emit('heartbeat'), 20_000);

  controller.client.on('git:status', (data: { requestId: string }) => {
    controller.client.emit('git:status:result', {
      requestId: data.requestId,
      isGitRepo: true,
      isClean: false,
      currentBranch: 'feat/x',
      baseBranch: 'main',
      ahead: 2,
      behind: 1,
      staged: [{ path: 'a.ts', changeType: 'modified', binary: false, additions: 3, deletions: 1 }],
      unstaged: [{ path: 'b.ts', changeType: 'modified', binary: false, additions: 2, deletions: 0 }],
      untracked: [{ path: 'c.ts', changeType: 'untracked', binary: false, additions: 1, deletions: 0 }],
    });
  });
});

afterAll(async () => {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  (controller?.client as ClientSocket | undefined)?.disconnect();
  if (modelMock) await new Promise<void>((resolve) => modelMock!.close(() => resolve()));
});

describe('API-HOF 交接包装配（1~8）', () => {
  it('API-HOF1: 五节完整性与标题逐字', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      customNote: '请接手完成重构',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;

    const pack = String(startPayload.context.handoffPack);
    const headings = pack.split('\n').filter((line) => line.startsWith('## '));
    expect(headings).toEqual([
      '## 1. 交接说明与任务目标',
      '## 2. 当前执行计划',
      '## 3. 历史对话摘要',
      '## 4. 最近关键对话',
      '## 5. Git 状态与变更摘要',
    ]);
    expect(pack).toContain('请接手完成重构');
    expect(pack).toContain('拆分调度器');
    expect(pack.length).toBeLessThanOrEqual(24_000);
  });

  it('API-HOF2: SUMMARY 含第 3 节、不含第 4 节', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      strategy: 'SUMMARY',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;
    const pack = String(startPayload.context.handoffPack);
    expect(pack).toContain('## 3. 历史对话摘要');
    expect(pack).not.toContain('## 4. 最近关键对话');
    expect(pack).toContain('此前完成了调度器主体拆分。');
  });

  it('API-HOF3: RECENT_TURNS 含第 4 节、不含第 3 节', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      strategy: 'RECENT_TURNS',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;
    const pack = String(startPayload.context.handoffPack);
    expect(pack).toContain('## 4. 最近关键对话');
    expect(pack).not.toContain('## 3. 历史对话摘要');
  });

  it('API-HOF4: reverted/子会话过滤、工具摘要与轮次上限', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      strategy: 'RECENT_TURNS',
      recentTurnsCount: 3,
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;
    const pack = String(startPayload.context.handoffPack);
    expect(pack).not.toContain('已回滚的对话内容XYZ');
    expect(pack).not.toContain('子会话内容ABC');
    expect(pack).toContain('[工具] run tests src/scheduler.ts');
    expect(pack).not.toContain('X'.repeat(2_500));
    // recentTurnsCount=3：只保留最近 3 轮（第4轮问题、工具轮、继续补测试），更早轮次被裁
    expect(pack).toContain('第4轮问题');
    expect(pack).toContain('继续补测试');
    expect(pack).not.toContain('先把调度器拆开');
  });

  it('API-HOF5: Compaction 复用（网关不可用降级不报错）', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      strategy: 'SUMMARY',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    const session = await promise;
    expect(session.id).toBeTruthy();
    expect(String(startPayload.context.handoffPack)).toContain('此前完成了调度器主体拆分。');
  });

  it('API-HOF6: 24,000 预算与裁剪标记', async () => {
    const source = await createSource({ worktree: true });
    const d = await db();
    const manyPlans = Array.from({ length: 3 }, (_, planIndex) => ({
      sessionId: new mongoose.Types.ObjectId(source),
      planId: `bulk-plan-${planIndex}`,
      planType: 'items',
      entries: Array.from({ length: 40 }, (_, entryIndex) => ({
        content: `任务 ${planIndex}-${entryIndex} ${'P'.repeat(400)}`,
        status: 'pending',
        priority: 'medium',
      })),
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    await d.collection('sessionplans').insertMany(manyPlans);
    const rows = Array.from({ length: 40 }, (_, index) => [
      { direction: 'input' as const, content: userChunk(`问题${index} ${'Q'.repeat(900)}`) },
      { direction: 'output' as const, content: agentChunk(`回答${index} ${'R'.repeat(900)}`) },
    ]).flat();
    await insertMessages(source, rows);

    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      recentTurnsCount: 20,
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;
    const pack = String(startPayload.context.handoffPack);
    expect(pack.length).toBeLessThanOrEqual(24_000);
    expect(pack).toContain('（内容已按长度裁剪）');
    // 保底最近 1 轮
    expect(pack).toContain('问题39');
    // D3 顺序 ②：每个计划条目裁到 ≤10（或整节已移除）
    if (pack.includes('## 2. 当前执行计划')) {
      const planBlock = pack.split('## 3.')[0].split('## 2. 当前执行计划')[1] ?? '';
      for (const section of planBlock.split('### 计划').slice(1)) {
        const entries = section.split('\n').filter((line) => line.startsWith('- '));
        expect(entries.length).toBeLessThanOrEqual(10);
      }
    }
    // D3 顺序 ⑤：Git 清单若保留则每组 ≤50；发生二次裁剪时每组 ≤20 且标注截断
    if (pack.includes('## 5. Git 状态与变更摘要')) {
      const gitBlock = pack.split('## 5. Git 状态与变更摘要')[1] ?? '';
      const listLines = gitBlock.split('\n').filter((line) => line.startsWith('  - '));
      if (gitBlock.includes('已截断')) {
        expect(listLines.length).toBeLessThanOrEqual(60);
      } else {
        expect(listLines.length).toBeLessThanOrEqual(150);
      }
    }
  });

  it.skipIf(!MODEL_BASE)(
    'API-HOF7: 摘要网关四态（成功/402/500/超时）不中断交接 + 该 session 活跃 BillingApiKey=0',
    async () => {
      expect(modelMock).toBeTruthy();
      const run = async (variant: 'success' | '402' | '500' | 'timeout') => {
        modelVariant = variant;
        const source = await createSource({ worktree: true });
        await seedRichContext(source);
        const before = modelRequests.length;
        const { promise, startPayload } = await startHandoff({
          sourceSessionId: source,
          targetAcpServerType: 'claude_code',
          strategy: 'SUMMARY',
        });
        await ackHandoffStart(token, controller, startPayload, 'system_prompt');
        const created = await promise;
        const pack = String(startPayload.context.handoffPack);
        // 402/500/超时均静默降级为关键轮次摘要，交接不中断、不抛余额错误
        if (variant === 'success') {
          expect(pack).toContain('模型生成的交接摘要');
        } else {
          expect(pack).toContain('User: 继续补测试');
        }
        expect(created.id).toBeTruthy();
        // BillingApiKey 即用即销：无论成功/失败/超时，活跃 Key 归零
        expect(await activeBillingKeys(source)).toBe(0);
        // 回退链：真实调用模型网关时记录 model（首选 env 或源会话 currentModelId）
        if (variant === 'success') {
          const request = modelRequests.slice(before).at(-1);
          expect(request?.model).toBeTruthy();
        }
      };

      try {
        await run('success');
        await run('402');
        await run('500');
        await run('timeout');
      } finally {
        modelVariant = 'success';
      }
    },
    90_000,
  );

  it('API-HOF8: Git 摘要装配与 includeGitDiff=false 跳过', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const first = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, first.startPayload, 'system_prompt');
    await first.promise;
    const pack = String(first.startPayload.context.handoffPack);
    expect(pack).toContain('feat/x');
    expect(pack).toContain('+2/-1');
    expect(pack).toContain('a.ts');

    const second = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      includeGitDiff: false,
    });
    await ackHandoffStart(token, controller, second.startPayload, 'system_prompt');
    await second.promise;
    expect(String(second.startPayload.context.handoffPack)).not.toContain('## 5. Git 状态与变更摘要');
  });
});

describe('API-HOF 拉起形态与 Mode/Model（9~12）', () => {
  it('API-HOF9: 同 Harness 继承、跨 Harness 缺省 null、显式优先', async () => {
    const source = await createSource({ worktree: true });

    const cross = await startHandoff({ sourceSessionId: source, targetAcpServerType: 'claude_code' });
    await ackHandoffStart(token, controller, cross.startPayload, 'system_prompt');
    await cross.promise;
    expect(cross.startPayload).not.toHaveProperty('modeId');
    expect(cross.startPayload).not.toHaveProperty('modelId');

    controller.received.length = 0;
    const samePromise = handoff({ sourceSessionId: source, targetAcpServerType: 'opencode' });
    const sameStart = await waitForHandoffStart(controller);
    await ackHandoffStart(token, controller, sameStart, 'system_prompt');
    await samePromise;
    expect(sameStart).toMatchObject({ modeId: 'mode-a', modelId: 'model-a' });

    const explicit = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
      targetModeId: 'mode-x',
      targetModelId: 'model-x',
    });
    await ackHandoffStart(token, controller, explicit.startPayload, 'system_prompt');
    await explicit.promise;
    expect(explicit.startPayload).toMatchObject({ modeId: 'mode-x', modelId: 'model-x' });
  });

  it('API-HOF10: Worktree 形态保真（同 worktreePath、worktreeBranch=null、不透传 systemPrompt）', async () => {
    const source = await createSource({ worktree: true });
    const sourceDoc = await findSessionDoc(source);
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    const created = await promise;

    expect(created.worktreePath).toBe(sourceDoc?.worktreePath);
    expect(created.cwd).toBe(sourceDoc?.worktreePath);
    expect(created.worktreeBranch).toBeNull();
    expect(startPayload.cwd).toBe(sourceDoc?.worktreePath);
    // D6：新会话文档不写 worktreeBranch（绝不触发共享 Worktree 删除）
    const newDoc = await findSessionDoc(created.id);
    expect(newDoc?.worktreeBranch ?? null).toBeNull();
    expect(startPayload).not.toHaveProperty('systemPrompt');
  });

  it('API-HOF11: 非 Worktree 形态保真（仅 cwd、worktreePath=null）', async () => {
    const cwd = `/tmp/api-hof-plain-${Date.now()}`;
    const source = await createSource({ cwd });
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    const created = await promise;
    expect(created.cwd).toBe(cwd);
    expect(created.worktreePath).toBeNull();
    expect(created.worktreeBranch).toBeNull();
    expect(startPayload.cwd).toBe(cwd);
  });

  it('API-HOF12: 血缘、标题截断与 MCP 重签发（不复用源 token）', async () => {
    const source = await createSource({ worktree: true });
    await updateSessionDb(source, { title: 'T'.repeat(260) });
    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    const created = await promise;
    expect(created.handedOffFromSessionId).toBe(source);
    expect(created.title.startsWith('接力自 ')).toBe(true);
    expect(created.title.length).toBe(200);
    expect(created.workflowInstanceId).toBeNull();
    expect(created.workflowNodeId).toBeNull();
    expect(created.workgroupInstanceId).toBeNull();

    const d = await db();
    const sourceEndpoint = await d.collection('mcpsessionendpoints').findOne({ sessionId: source });
    const newEndpoint = await d.collection('mcpsessionendpoints').findOne({ sessionId: created.id });
    expect(sourceEndpoint).toBeTruthy();
    expect(newEndpoint).toBeTruthy();
    expect(newEndpoint!.tokenHash).not.toBe(sourceEndpoint!.tokenHash);

    // providersSync 与 create 同口径：仅平台开关开启时携带（缺省关闭 → 不携带）
    if (process.env.ACP_PROVIDERS_SYNC_ENABLED === 'true') {
      expect(startPayload).toHaveProperty('providersSync');
    } else {
      expect(startPayload).not.toHaveProperty('providersSync');
    }
  });
});

describe('API-HOF 注入回执与降级兜底（13~17）', () => {
  it('API-HOF13: first_message 落一条 handoffContext 输入消息且不二次转发', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const { promise, startPayload, newSessionId } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    controller.received.length = 0;
    await ackHandoffStart(token, controller, startPayload, 'first_message');
    await promise;

    const messages = await findMessages(newSessionId);
    const handoffMessage = messages.find((message) => {
      const metadata = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata;
      return message.direction === 'input' && metadata?.handoffContext === true;
    });
    expect(handoffMessage).toBeTruthy();
    const notice = messages.find((message) => message.type === 'notice');
    expect(notice).toBeTruthy();
    // 预生成 ObjectId：交接消息序早于其后的输出/留痕消息
    expect(String(handoffMessage!._id) < String(notice!._id)).toBe(true);
    // 未二次转发该输入给 controller（无对应 acp:message）
    expect(
      controller.received.some(
        (entry) => entry.event === 'acp:message' && String((entry.data as any).sessionId) === newSessionId,
      ),
    ).toBe(false);
  });

  it('API-HOF14: success:true + contextDelivery=failed/null → 待发队列兜底且会话保留', async () => {
    for (const delivery of ['failed', undefined] as const) {
      const source = await createSource({ worktree: true });
      const { promise, startPayload, newSessionId } = await startHandoff({
        sourceSessionId: source,
        targetAcpServerType: 'claude_code',
      });
      await ackHandoffStart(token, controller, startPayload, delivery);
      const created = await promise;
      expect(created.id).toBe(newSessionId);

      const queued = await (await db())
        .collection('sessionqueuedprompts')
        .find({ sessionId: new mongoose.Types.ObjectId(newSessionId), status: 'PENDING' })
        .toArray();
      expect(queued.length).toBeGreaterThanOrEqual(1);
      expect(String(queued[0].content)).toContain('## 1. 交接说明与任务目标');
      expect(await findSessionDoc(newSessionId)).toBeTruthy();
    }
  });

  it('API-HOF15: 队列占满导致兜底失败 → HANDOFF_CONTEXT_DELIVERY_FAILED + 无残留', async () => {
    const source = await createSource({ worktree: true });
    const { promise, startPayload, newSessionId } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    const d = await db();
    await d.collection('sessionqueuedprompts').insertMany(
      Array.from({ length: 20 }, (_, index) => ({
        sessionId: new mongoose.Types.ObjectId(newSessionId),
        mode: 'QUEUE',
        status: 'PENDING',
        content: `占位 ${index}`,
        parts: [],
        attempts: 0,
        error: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      })),
    );

    const watcher = await watchRedis('session:command');
    try {
      await ackHandoffStart(token, controller, startPayload, 'failed');
      await expect(promise).rejects.toMatchObject({
        message: 'HANDOFF_CONTEXT_DELIVERY_FAILED',
        extensions: { code: 'HANDOFF_CONTEXT_DELIVERY_FAILED' },
      });
      // 清理复用 delete()：对在途会话下发 acp:stop，避免控制器孤儿运行时
      await watcher.waitFor(
        (event) => event.type === 'acp:stop' && event.sessionId === newSessionId,
        8000,
      );
    } finally {
      await watcher.close();
    }
    expect(await findSessionDoc(newSessionId)).toBeNull();
    expect(await findMessages(newSessionId)).toHaveLength(0);
    const d2 = await db();
    expect(
      await d2.collection('sessionplans').countDocuments({ sessionId: new mongoose.Types.ObjectId(newSessionId) }),
    ).toBe(0);
    expect(
      await d2.collection('sessionqueuedprompts').countDocuments({ sessionId: new mongoose.Types.ObjectId(newSessionId) }),
    ).toBe(0);
    const endpoint = await d2.collection('mcpsessionendpoints').findOne({ sessionId: newSessionId });
    expect(endpoint?.status ?? 'revoked').toBe('revoked');
  }, 30_000);

  it('API-HOF16: 不应答 → 30s registerPendingRequest 超时后 success:false，交接失败清理', async () => {
    const source = await createSource({ worktree: true });
    const { promise, newSessionId } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await expect(promise).rejects.toMatchObject({
      message: 'HANDOFF_TARGET_UNAVAILABLE',
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });
    expect(await findSessionDoc(newSessionId)).toBeNull();
    // 结果键缺失子路径（controller-api 不写键 / 35s 超时）由单测 T-HOFS3 覆盖；
    // 此处 API 层覆盖 controller-api 30s registerPendingRequest 超时 → 写 success:false 的等价清理。
    const d = await db();
    expect(
      await d.collection('sessionplans').countDocuments({ sessionId: new mongoose.Types.ObjectId(newSessionId) }),
    ).toBe(0);
    expect(
      await d.collection('sessionqueuedprompts').countDocuments({ sessionId: new mongoose.Types.ObjectId(newSessionId) }),
    ).toBe(0);
    const endpoint = await d.collection('mcpsessionendpoints').findOne({ sessionId: newSessionId });
    expect(endpoint?.status ?? 'revoked').toBe('revoked');
  }, 60_000);

  it('API-HOF17: acp:start:result success:false → HANDOFF_TARGET_UNAVAILABLE + 清理', async () => {
    const source = await createSource({ worktree: true });
    controller.received.length = 0;
    const promise = handoff({ sourceSessionId: source, targetAcpServerType: 'claude_code' });
    const startPayload = await waitForHandoffStart(controller);
    controller.client.emit('acp:start:result', {
      requestId: startPayload.requestId,
      sessionId: startPayload.sessionId,
      success: false,
      error: 'boom',
    });
    await expect(promise).rejects.toMatchObject({
      message: 'HANDOFF_TARGET_UNAVAILABLE',
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });
    expect(await findSessionDoc(String(startPayload.sessionId))).toBeNull();
  }, 30_000);
});

describe('API-HOF 守卫矩阵（18~23）', () => {
  it('API-HOF18: 他人会话 → Session not found', async () => {
    const source = await createSource({ worktree: true });
    const other = await createFrontUser();
    try {
      await gql(HANDOFF, {
        input: { sourceSessionId: source, targetAcpServerType: 'claude_code' },
      }, other.token);
      throw new Error('expected failure');
    } catch (err) {
      expect((err as Error).message).toBe('Session not found');
    }
  });

  it('API-HOF19: 只读场景逐字 session is ended', async () => {
    // CONTROLLER_MISSING：指向不存在的控制器
    const controllerMissing = await createSource({ worktree: true });
    await updateSessionDb(controllerMissing, {
      controllerId: new mongoose.Types.ObjectId(),
    });
    expect((await handoffError({ sourceSessionId: controllerMissing, targetAcpServerType: 'claude_code' })).message).toBe(
      'session is ended',
    );

    // WORKSPACE_MISSING：指向不存在的工作区
    const workspaceMissing = await createSource({ worktree: true });
    const missingWorkspaceId = new mongoose.Types.ObjectId();
    await updateSessionDb(workspaceMissing, {
      workingDirectoryId: missingWorkspaceId,
      controllerWorkspaceId: missingWorkspaceId,
      worktreePath: null,
      cwd: '/tmp/api-hof-missing-workspace',
    });
    expect((await handoffError({ sourceSessionId: workspaceMissing, targetAcpServerType: 'claude_code' })).message).toBe(
      'session is ended',
    );

    // WORKGROUP_ARCHIVED
    const d = await db();
    const sourceDoc = (await findSessionDoc(await createSource({ worktree: true })))!;
    const groupId = new mongoose.Types.ObjectId();
    const memberId = new mongoose.Types.ObjectId();
    await d.collection('workgroups').insertOne({
      _id: groupId,
      userId: sourceDoc.userId,
      tenantId: sourceDoc.tenantId,
      workspaceId: sourceDoc.workspaceId,
      status: 'ARCHIVED',
      archivedAt: new Date(),
      deletedAt: null,
    });
    await d.collection('workgroupmembers').insertOne({
      _id: memberId,
      workgroupId: groupId,
      userId: sourceDoc.userId,
      tenantId: sourceDoc.tenantId,
      workspaceId: sourceDoc.workspaceId,
      state: 'ACTIVE',
      sessionId: sourceDoc._id,
    });
    await updateSessionDb(String(sourceDoc._id), {
      workgroupInstanceId: groupId,
      workgroupMemberId: memberId,
    });
    expect(
      (await handoffError({ sourceSessionId: String(sourceDoc._id), targetAcpServerType: 'claude_code' })).message,
    ).toBe('session is ended');

    // WORKGROUP_MEMBER_FAILED（指向当前会话）不放行
    const failedDoc = (await findSessionDoc(await createSource({ worktree: true })))!;
    const groupId2 = new mongoose.Types.ObjectId();
    const memberId2 = new mongoose.Types.ObjectId();
    await d.collection('workgroups').insertOne({
      _id: groupId2,
      userId: failedDoc.userId,
      tenantId: failedDoc.tenantId,
      workspaceId: failedDoc.workspaceId,
      status: 'ACTIVE',
      archivedAt: null,
      deletedAt: null,
    });
    await d.collection('workgroupmembers').insertOne({
      _id: memberId2,
      workgroupId: groupId2,
      userId: failedDoc.userId,
      tenantId: failedDoc.tenantId,
      workspaceId: failedDoc.workspaceId,
      state: 'FAILED',
      sessionId: failedDoc._id,
    });
    await updateSessionDb(String(failedDoc._id), {
      workgroupInstanceId: groupId2,
      workgroupMemberId: memberId2,
    });
    expect(
      (await handoffError({ sourceSessionId: String(failedDoc._id), targetAcpServerType: 'claude_code' })).message,
    ).toBe('session is ended');

    // WORKGROUP_MEMBER_DESTROYED
    const destroyedDoc = (await findSessionDoc(await createSource({ worktree: true })))!;
    const groupId3 = new mongoose.Types.ObjectId();
    const memberId3 = new mongoose.Types.ObjectId();
    await d.collection('workgroups').insertOne({
      _id: groupId3,
      userId: destroyedDoc.userId,
      tenantId: destroyedDoc.tenantId,
      workspaceId: destroyedDoc.workspaceId,
      status: 'ACTIVE',
      archivedAt: null,
      deletedAt: null,
    });
    await d.collection('workgroupmembers').insertOne({
      _id: memberId3,
      workgroupId: groupId3,
      userId: destroyedDoc.userId,
      tenantId: destroyedDoc.tenantId,
      workspaceId: destroyedDoc.workspaceId,
      state: 'DESTROYED',
      sessionId: destroyedDoc._id,
    });
    await updateSessionDb(String(destroyedDoc._id), {
      workgroupInstanceId: groupId3,
      workgroupMemberId: memberId3,
    });
    expect(
      (await handoffError({ sourceSessionId: String(destroyedDoc._id), targetAcpServerType: 'claude_code' })).message,
    ).toBe('session is ended');

    // CLOUD_HOST_DESTROYED：控制器标记为 cloud 且无 CloudHost
    const cloudController = await createFreshController(token);
    const cloudSource = await createStartedSession(token, cloudController);
    await (await db()).collection('controllers').updateOne(
      { _id: new mongoose.Types.ObjectId(cloudController.controllerId) },
      { $set: { type: 'cloud' } },
    );
    expect(
      (await handoffError({ sourceSessionId: cloudSource.sessionId, targetAcpServerType: 'claude_code' })).message,
    ).toBe('session is ended');
    cloudController.client.disconnect();
  });

  it('API-HOF20: 源 creating / 无工作目录 → HANDOFF_SOURCE_UNAVAILABLE', async () => {
    const creating = await createSource({ worktree: true });
    await updateSessionDb(creating, { status: 'creating' });
    expect(
      (await handoffError({ sourceSessionId: creating, targetAcpServerType: 'claude_code' })).code,
    ).toBe('HANDOFF_SOURCE_UNAVAILABLE');

    const noDir = await createSource({ worktree: true });
    await updateSessionDb(noDir, { worktreePath: null, cwd: null });
    expect(
      (await handoffError({ sourceSessionId: noDir, targetAcpServerType: 'claude_code' })).code,
    ).toBe('HANDOFF_SOURCE_UNAVAILABLE');
  });

  it('API-HOF21: 工作流 / 工作组会话直调 → HANDOFF_SOURCE_UNSUPPORTED', async () => {
    const workflow = await createSource({ worktree: true });
    await updateSessionDb(workflow, {
      workflowInstanceId: new mongoose.Types.ObjectId(),
      workflowNodeId: 'node-1',
    });
    expect(
      (await handoffError({ sourceSessionId: workflow, targetAcpServerType: 'claude_code' })).code,
    ).toBe('HANDOFF_SOURCE_UNSUPPORTED');

    const workgroup = await createSource({ worktree: true });
    const wgDoc = (await findSessionDoc(workgroup))!;
    const d = await db();
    const wgId = new mongoose.Types.ObjectId();
    const wgMemberId = new mongoose.Types.ObjectId();
    await d.collection('workgroups').insertOne({
      _id: wgId,
      userId: wgDoc.userId,
      tenantId: wgDoc.tenantId,
      workspaceId: wgDoc.workspaceId,
      status: 'ACTIVE',
      archivedAt: null,
      deletedAt: null,
    });
    await d.collection('workgroupmembers').insertOne({
      _id: wgMemberId,
      workgroupId: wgId,
      userId: wgDoc.userId,
      tenantId: wgDoc.tenantId,
      workspaceId: wgDoc.workspaceId,
      state: 'ACTIVE',
      sessionId: wgDoc._id,
    });
    await updateSessionDb(workgroup, {
      workgroupInstanceId: wgId,
      workgroupMemberId: wgMemberId,
    });
    const wgErr = await handoffError({ sourceSessionId: workgroup, targetAcpServerType: 'claude_code' });
    expect(wgErr.code).toBe('HANDOFF_SOURCE_UNSUPPORTED');
  });

  it('API-HOF22: 目标 Harness 不可用 → HANDOFF_TARGET_UNAVAILABLE（无 acp:start）', async () => {
    const source = await createSource({ worktree: true });
    await seedAcpCapabilities(controller.controllerId, [
      { type: 'opencode', available: true },
      { type: 'claude_code', available: false },
    ]);
    controller.received.length = 0;
    expect(
      (await handoffError({ sourceSessionId: source, targetAcpServerType: 'claude_code' })).code,
    ).toBe('HANDOFF_TARGET_UNAVAILABLE');
    expect(
      controller.received.some((entry) => entry.event === 'acp:start' && Boolean((entry.data as any).context)),
    ).toBe(false);
    await seedAcpCapabilities(controller.controllerId, defaultAcpServers());
  });

  it('API-HOF23: 入参边界 BAD_USER_INPUT；非法 key 格式在服务层拒绝', async () => {
    const source = await createSource({ worktree: true });
    for (const input of [
      { sourceSessionId: source, targetAcpServerType: 'claude_code', recentTurnsCount: 0 },
      { sourceSessionId: source, targetAcpServerType: 'claude_code', recentTurnsCount: 21 },
      { sourceSessionId: source, targetAcpServerType: 'claude_code', customNote: 'N'.repeat(2_001) },
    ]) {
      expect((await handoffError(input)).code).toBe('BAD_USER_INPUT');
    }

    const res = await gqlRequest(
      HANDOFF,
      { input: { sourceSessionId: source, targetAcpServerType: 'Bad_Key' } },
      token,
    );
    const body = (await res.json()) as { errors?: Array<{ message: string; extensions?: { code?: string } }> };
    expect(body.errors?.[0]?.message).toBe('invalid harness key: Bad_Key');
  });
});

describe('API-HOF 源只读 / 留痕 / 多级血缘 / 零回归（24~28）', () => {
  it('API-HOF24: 源会话成功路径零写入', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const before = (await findSessionDoc(source))!;
    const beforeMessages = await findMessages(source);
    const beforePlans = await findPlans(source);

    const { promise, startPayload } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;

    const after = (await findSessionDoc(source))!;
    expect(after.status).toBe(before.status);
    expect(after.title).toBe(before.title);
    expect(String(after.currentModeId)).toBe(String(before.currentModeId));
    expect(after.worktreePath).toBe(before.worktreePath);
    expect(after.handedOffFromSessionId ?? null).toBeNull();
    expect(await findMessages(source)).toHaveLength(beforeMessages.length);
    expect(await findPlans(source)).toHaveLength(beforePlans.length);

    // 失败路径（success:false → 清理）源会话同样零写入
    const failSource = await createSource({ worktree: true });
    await seedRichContext(failSource);
    const failBefore = (await findSessionDoc(failSource))!;
    const failMessagesBefore = await findMessages(failSource);
    await seedAcpCapabilities(controller.controllerId, defaultAcpServers());
    controller.received.length = 0;
    const failing = handoff({ sourceSessionId: failSource, targetAcpServerType: 'claude_code' });
    const failStart = await waitForHandoffStart(controller);
    controller.client.emit('acp:start:result', {
      requestId: failStart.requestId,
      sessionId: failStart.sessionId,
      success: false,
      error: 'boom',
    });
    await expect(failing).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });
    const failAfter = (await findSessionDoc(failSource))!;
    expect(failAfter.status).toBe(failBefore.status);
    expect(failAfter.title).toBe(failBefore.title);
    expect(await findMessages(failSource)).toHaveLength(failMessagesBefore.length);
  }, 30_000);

  it('API-HOF24b: 结果键超时（不应答）源会话零写入', async () => {
    const source = await createSource({ worktree: true });
    await seedRichContext(source);
    const before = (await findSessionDoc(source))!;
    const beforeMessages = await findMessages(source);
    const beforePlans = await findPlans(source);

    const { promise } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await expect(promise).rejects.toMatchObject({
      extensions: { code: 'HANDOFF_TARGET_UNAVAILABLE' },
    });

    const after = (await findSessionDoc(source))!;
    expect(after.status).toBe(before.status);
    expect(after.title).toBe(before.title);
    expect(after.worktreePath).toBe(before.worktreePath);
    expect(await findMessages(source)).toHaveLength(beforeMessages.length);
    expect(await findPlans(source)).toHaveLength(beforePlans.length);
  }, 70_000);

  it('API-HOF25: notice 留痕与标题', async () => {
    const source = await createSource({ worktree: true });
    const sourceDoc = (await findSessionDoc(source))!;
    const { promise, startPayload, newSessionId } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, startPayload, 'first_message');
    const created = await promise;
    const messages = await findMessages(newSessionId);
    const notice = messages.find((message) => message.type === 'notice');
    expect(notice).toBeTruthy();
    expect(JSON.stringify(notice?.content)).toContain('接力自');
    expect(JSON.stringify(notice?.content)).toContain(String(sourceDoc.title));
    expect(created.title).toBe(`接力自 ${String(sourceDoc.title)}`);
  });

  it('API-HOF26: 多级接力 A→B→C 血缘逐级', async () => {
    const a = await createSource({ worktree: true });
    const bRun = await startHandoff({ sourceSessionId: a, targetAcpServerType: 'claude_code' });
    await ackHandoffStart(token, controller, bRun.startPayload, 'system_prompt');
    const b = await bRun.promise;
    expect(b.handedOffFromSessionId).toBe(a);

    const cRun = await startHandoff({ sourceSessionId: b.id, targetAcpServerType: 'opencode' });
    await ackHandoffStart(token, controller, cRun.startPayload, 'system_prompt');
    const c = await cRun.promise;
    expect(c.handedOffFromSessionId).toBe(b.id);

    const aAfter = (await findSessionDoc(a))!;
    expect(aAfter.handedOffFromSessionId ?? null).toBeNull();
  });

  it('API-HOF27: system_prompt 路径不生成 handoffContext 输入消息且不透传源 systemPrompt', async () => {
    const source = await createSource({ worktree: true, systemPrompt: '源 Harness 角色设定' });
    const { promise, startPayload, newSessionId } = await startHandoff({
      sourceSessionId: source,
      targetAcpServerType: 'claude_code',
    });
    await ackHandoffStart(token, controller, startPayload, 'system_prompt');
    await promise;
    expect(startPayload).not.toHaveProperty('systemPrompt');
    const messages = await findMessages(newSessionId);
    expect(
      messages.some((message) => {
        const metadata = typeof message.metadata === 'string' ? JSON.parse(message.metadata) : message.metadata;
        return metadata?.handoffContext === true;
      }),
    ).toBe(false);
  });

  it('API-HOF28: 既有 createSession 载荷不含 context（零回归）', async () => {
    controller.received.length = 0;
    const created = await gql<{ createSession: { session: { id: string } } }>(
      CREATE_SESSION,
      { input: { controllerId: controller.controllerId, acpServerType: 'opencode', workspaceId } },
      token,
    );
    const startPayload = await waitUntil(
      async () => controller.received.find((entry) => entry.event === 'acp:start')?.data as Record<string, any> | undefined,
      'createSession acp:start',
    );
    expect(startPayload).not.toHaveProperty('context');
    controller.client.emit('acp:start:result', {
      requestId: startPayload.requestId,
      sessionId: created.createSession.session.id,
      success: true,
      externalSessionId: `ext-${created.createSession.session.id}`,
      modes: [],
      configOptions: [],
    });
  });
});
