import type { Page } from '@playwright/test';
import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { randomUUID } from 'node:crypto';
import {
  adminGqlRequest,
  adminLoginApi,
  createControllerKey,
  createFrontUser,
  gqlRequest,
  type FrontUser,
} from './helpers.js';

const CONTROLLER_API_URL = process.env.CONTROLLER_API_URL || 'http://localhost:4001';

export type NativeTuiLaunchMode = 'SHELL' | 'TUI_ATTACH' | 'PTY_CLI';

export interface NativeTuiFakeControllerOptions {
  hostname?: string;
  version?: string;
  ptyAvailable?: boolean;
  ptyFeatures?: { tuiAttach: boolean; ptyCliHook: boolean } | null;
  autoAckStart?: boolean;
  suspendDelayMs?: number;
  failSuspend?: boolean;
  cliStartDelayMs?: number;
  cliStartError?: string;
  cliExitDelayMs?: number;
  replayText?: string;
}

export interface NativeTuiFakeController {
  controllerId: string;
  rawKey: string;
  socket: ClientSocket;
  received: Record<string, Array<Record<string, any>>>;
  sent: Record<string, Array<Record<string, any>>>;
  events: Array<{ name: string; payload: Record<string, any>; at: number }>;
  specs: Array<Record<string, any>>;
  activePtys: Map<string, { ptyId: string; sessionId: string; cwd: string; launchMode: NativeTuiLaunchMode }>;
  emitHookStatus(payload: {
    sessionId: string;
    ptyId: string;
    status: 'running' | 'idle' | 'needs_attention';
    message?: string;
    seq: number;
  }): void;
  emitPtyData(ptyId: string, data: string): void;
  waitForReceived(
    name: string,
    predicate?: (payload: Record<string, any>) => boolean,
    timeoutMs?: number,
  ): Promise<Record<string, any>>;
  activePtyForSession(sessionId: string): { ptyId: string; sessionId: string; cwd: string; launchMode: NativeTuiLaunchMode } | null;
  disconnect(): void;
}

export async function createNativeTuiFakeController(
  page: Page,
  frontUserToken: string,
  options: NativeTuiFakeControllerOptions = {},
): Promise<NativeTuiFakeController> {
  const { rawKey } = await createControllerKey(page, frontUserToken);
  const client = SocketIOClient(CONTROLLER_API_URL, {
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });
  const received: Record<string, Array<Record<string, any>>> = {};
  const sent: Record<string, Array<Record<string, any>>> = {};
  const events: Array<{ name: string; payload: Record<string, any>; at: number }> = [];
  const activePtys = new Map<string, { ptyId: string; sessionId: string; cwd: string; launchMode: NativeTuiLaunchMode }>();
  const replayByPty = new Map<string, Buffer>();
  let specs: Array<Record<string, any>> = [];
  let externalSeq = 0;

  const emit = (name: string, payload: Record<string, any>): void => {
    (sent[name] ??= []).push(payload);
    client.emit(name, payload);
  };

  client.onAny((name: string, payload: Record<string, any>) => {
    const safePayload = payload && typeof payload === 'object' ? payload : {};
    (received[name] ??= []).push(safePayload);
    events.push({ name, payload: safePayload, at: Date.now() });
  });

  client.on('git:worktree:list', (data: { requestId: string }) => {
    emit('git:worktree:list:result', { requestId: data.requestId, success: true, worktrees: [] });
  });
  client.on('fs:mkdir', (data: { requestId: string }) => {
    emit('fs:mkdir:result', { requestId: data.requestId, success: true });
  });
  client.on('knowledge-bases:scan', (data: { requestId: string }) => {
    emit('knowledge-bases:scan:result', { requestId: data.requestId, success: true, sources: [], truncated: false });
  });
  client.on('workflow-templates:scan', (data: { requestId: string }) => {
    emit('workflow-templates:scan:result', {
      requestId: data.requestId,
      success: true,
      templates: [],
      truncated: false,
    });
  });
  client.on('acp:probe-options', (data: { requestId: string; serverType?: string }) => {
    emit('acp:probe-options:result', {
      requestId: data.requestId,
      serverType: data.serverType ?? 'opencode',
      success: true,
      modes: [{ id: 'code', name: 'Code' }],
      availableModels: [],
      currentModeId: 'code',
      currentModelId: null,
    });
  });

  client.on('acp:check', (data: { requestId: string }) => {
    emit('acp:check:result', {
      requestId: data.requestId,
      servers: [
        { type: 'opencode', available: true, version: '1.0.0' },
        ...specs.map((spec) => ({ type: spec.key, available: true, version: '1.0.0' })),
      ],
    });
  });

  client.on('acp:start', async (data: { requestId: string; sessionId: string }) => {
    if (options.autoAckStart === false) return;
    externalSeq += 1;
    emit('acp:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      externalSessionId: `ext_e2e_${Date.now()}_${externalSeq}`,
    });
  });

  client.on('acp:resume', async (data: { requestId: string; sessionId: string; externalSessionId?: string }) => {
    emit('acp:resume:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      ...(data.externalSessionId ? { externalSessionId: data.externalSessionId } : {}),
    });
  });

  client.on('acp:stop', (data: { sessionId: string; ackRequired?: boolean }) => {
    if (data.ackRequired) {
      emit('acp:stopped', { sessionId: data.sessionId, reason: 'user_close', killed: true });
    }
  });

  client.on('acp:suspend', async (data: { requestId: string; sessionId: string }) => {
    if (options.suspendDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.suspendDelayMs));
    }
    if (options.failSuspend) {
      emit('acp:suspend:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        error: 'spawn cleanup timeout',
      });
      return;
    }
    emit('acp:suspend:result', { requestId: data.requestId, sessionId: data.sessionId, success: true });
  });

  client.on('harness:specs', (data: { requestId?: string; specs?: Array<Record<string, any>> }) => {
    const nextSpecs = Array.isArray(data.specs) ? data.specs : [];
    specs = nextSpecs;
    emit('harness:specs:result', {
      requestId: String(data.requestId ?? ''),
      applied: true,
      count: nextSpecs.length,
    });
  });

  client.on('cli:start', async (data: {
    requestId: string;
    sessionId: string;
    cwd: string;
    command?: string[];
  }) => {
    if (options.cliStartDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.cliStartDelayMs));
    }
    if (options.cliStartError) {
      emit('cli:start:result', {
        requestId: data.requestId,
        sessionId: data.sessionId,
        success: false,
        error: options.cliStartError,
      });
      return;
    }
    const ptyId = `${data.sessionId}:${randomUUID()}`;
    activePtys.set(ptyId, {
      ptyId,
      sessionId: data.sessionId,
      cwd: data.cwd,
      launchMode: 'PTY_CLI',
    });
    replayByPty.set(ptyId, Buffer.from(options.replayText ?? 'fake-cli ready\r\n', 'utf8'));
    emit('cli:start:result', {
      requestId: data.requestId,
      sessionId: data.sessionId,
      success: true,
      ptyId,
      cwd: data.cwd,
    });
  });

  client.on('cli:stop', (data: {
    requestId?: string;
    sessionId: string;
    ptyId?: string | null;
  }) => {
    const matching = [...activePtys.values()].find((entry) => entry.sessionId === data.sessionId);
    const ptyId = data.ptyId ?? matching?.ptyId ?? null;
    if (ptyId) activePtys.delete(ptyId);
    emit('cli:stopped', {
      sessionId: data.sessionId,
      ...(data.requestId ? { requestId: data.requestId } : {}),
      ptyId,
      killed: Boolean(matching),
      exitCode: null,
      signal: matching ? 'SIGTERM' : null,
      reason: 'session_ended',
    });
  });

  client.on('pty:open', async (data: {
    ptyId: string;
    sessionId: string;
    cwd: string;
    cols?: number;
    rows?: number;
    launchMode?: NativeTuiLaunchMode;
    command?: string[];
    attach?: boolean;
  }) => {
    const launchMode: NativeTuiLaunchMode = data.launchMode === 'TUI_ATTACH' || data.launchMode === 'PTY_CLI'
      ? data.launchMode
      : 'SHELL';
    activePtys.set(data.ptyId, {
      ptyId: data.ptyId,
      sessionId: data.sessionId,
      cwd: data.cwd,
      launchMode,
    });
    const attached = launchMode === 'PTY_CLI' ? true : false;
    const replay = replayByPty.get(data.ptyId) ?? Buffer.from(options.replayText ?? 'fake-cli ready\r\n', 'utf8');
    if (launchMode === 'PTY_CLI' && !replayByPty.has(data.ptyId)) replayByPty.set(data.ptyId, replay);
    emit('pty:started', {
      ptyId: data.ptyId,
      shell: launchMode === 'PTY_CLI' ? 'fake-cli' : launchMode === 'TUI_ATTACH' ? 'fake-tui' : 'fake-shell',
      cwd: data.cwd,
      cols: data.cols ?? 80,
      rows: data.rows ?? 24,
      ...(launchMode !== 'SHELL'
        ? {
            launchMode,
            attached,
            ...(launchMode === 'PTY_CLI' ? { replayBytes: replay.length } : {}),
          }
        : {}),
    });
    if (launchMode === 'PTY_CLI' && replay.length > 0) {
      emit('pty:data', { ptyId: data.ptyId, data: replay.toString('base64') });
    }
  });

  client.on('pty:data', (data: { ptyId: string; data: string }) => {
    const entry = activePtys.get(data.ptyId);
    if (!entry) return;
    const previous = replayByPty.get(data.ptyId) ?? Buffer.alloc(0);
    const chunk = Buffer.from(String(data.data ?? ''), 'base64');
    replayByPty.set(data.ptyId, Buffer.concat([previous, chunk]).subarray(-65536));
  });

  client.on('pty:close', async (data: {
    ptyId: string;
    launchMode?: NativeTuiLaunchMode;
    reason?: string;
    ackIfMissing?: boolean;
  }) => {
    const entry = activePtys.get(data.ptyId);
    if (data.launchMode === 'PTY_CLI') {
      // PTY_CLI 的 pty:close 仅分离查看者，不杀会话级进程
      return;
    }
    if (!entry) {
      if (data.launchMode === 'TUI_ATTACH' && data.ackIfMissing === true) {
        emit('pty:exit', {
          ptyId: data.ptyId,
          launchMode: 'TUI_ATTACH',
          exitCode: null,
          signal: null,
          reason: 'takeover_cancelled',
        });
      }
      return;
    }
    if (options.cliExitDelayMs) {
      await new Promise((resolve) => setTimeout(resolve, options.cliExitDelayMs));
    }
    activePtys.delete(data.ptyId);
    emit('pty:exit', {
      ptyId: data.ptyId,
      launchMode: entry.launchMode,
      exitCode: 0,
      signal: null,
      reason: data.reason ?? 'user_close',
    });
  });

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      client.disconnect();
      reject(new Error('timeout registering native-tui fake controller'));
    }, 15000);
    client.once('registered', (data: { controllerId: string }) => {
      clearTimeout(timer);
      (client as unknown as { __controllerId?: string }).__controllerId = data.controllerId;
      resolve();
    });
    client.once('error', (data: { code: string; message: string }) => {
      clearTimeout(timer);
      client.disconnect();
      reject(new Error(`Failed to register native-tui fake controller: ${data.message}`));
    });
    const ptyAvailable = options.ptyAvailable !== false;
    const ptyFeatures = options.ptyFeatures === undefined
      ? { tuiAttach: true, ptyCliHook: true }
      : options.ptyFeatures;
    const payload: Record<string, unknown> = {
      key: rawKey,
      hostname: options.hostname ?? `e2e-ntui-host-${Date.now()}`,
      version: options.version ?? '2.32.0',
      homeDir: '/home/fake',
      platform: 'linux',
      ptyAvailable,
    };
    if (ptyFeatures) payload.ptyFeatures = ptyFeatures;
    emit('register', payload);
  });

  const controllerId = String((client as unknown as { __controllerId?: string }).__controllerId ?? '');
  if (!controllerId) throw new Error('native-tui fake controller missing controllerId');

  return {
    controllerId,
    rawKey,
    socket: client,
    received,
    sent,
    events,
    get specs() {
      return specs;
    },
    activePtys,
    emitHookStatus(payload) {
      emit('cli:hook:status', payload);
    },
    emitPtyData(ptyId, data) {
      emit('pty:data', { ptyId, data });
    },
    async waitForReceived(name, predicate = () => true, timeoutMs = 15000) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const found = (received[name] ?? []).find((item) => predicate(item));
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(`timeout waiting fake controller event ${name}`);
    },
    activePtyForSession(sessionId) {
      for (const entry of activePtys.values()) {
        if (entry.sessionId === sessionId) return entry;
      }
      return null;
    },
    disconnect() {
      client.disconnect();
    },
  };
}

export async function createNativeTuiWorkspace(
  page: Page,
  token: string,
  controllerId: string,
  path: string,
): Promise<{ id: string; name: string; path: string }> {
  const res = await gqlRequest(
    page,
    `mutation CreateWorkspace($input: CreateWorkspaceInput!) {
      createWorkspace(input: $input) { id name path }
    }`,
    { input: { controllerId, path } },
    token,
  );
  const body = await res.json();
  if (body.errors?.length || !body.data?.createWorkspace?.id) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data.createWorkspace as { id: string; name: string; path: string };
}

export async function fetchHarnessConfig(
  page: Page,
  adminToken: string,
  harnessKey: string,
): Promise<{ harnessKey: string; displayName?: string; compactCommand: string; tuiAttachCommand: string[] } | null> {
  const res = await adminGqlRequest(
    page,
    `query {
      adminHarnessConfigs { harnessKey displayName compactCommand tuiAttachCommand protocolMode ptyCliCommand hookEnvName }
    }`,
    undefined,
    adminToken,
  );
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors[0]?.message ?? 'adminHarnessConfigs failed');
  const configs = (body.data?.adminHarnessConfigs ?? []) as Array<{
    harnessKey: string;
    displayName?: string;
    compactCommand: string;
    tuiAttachCommand: string[];
  }>;
  return configs.find((item) => item.harnessKey === harnessKey) ?? null;
}

export async function upsertHarnessTuiAttach(
  page: Page,
  adminToken: string,
  harnessKey: string,
  argv: string[],
  compactCommand = '/compact',
): Promise<Record<string, any>> {
  const res = await adminGqlRequest(
    page,
    `mutation Upsert($harnessKey: String!, $compactCommand: String!, $runtime: HarnessRuntimeConfigInput) {
      upsertHarnessConfig(harnessKey: $harnessKey, compactCommand: $compactCommand, runtime: $runtime) {
        harnessKey protocolMode tuiAttachCommand ptyCliCommand hookEnvName compactCommand
      }
    }`,
    { harnessKey, compactCommand, runtime: { tuiAttachCommand: argv } },
    adminToken,
  );
  const body = await res.json();
  if (body.errors?.length || !body.data?.upsertHarnessConfig) {
    throw new Error(`upsertHarnessConfig failed: ${JSON.stringify(body.errors ?? body)}`);
  }
  return body.data.upsertHarnessConfig as Record<string, any>;
}

export async function listAdminCloudWorkloads(
  page: Page,
  adminToken: string,
): Promise<Array<Record<string, any>>> {
  const res = await adminGqlRequest(
    page,
    `query {
      adminCloudWorkloads {
        id name workloadKind harnessKey displayName protocolMode acpCommand acpArgs ptyCliCommand hookEnvName
      }
    }`,
    undefined,
    adminToken,
  );
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors[0]?.message ?? 'adminCloudWorkloads failed');
  return (body.data?.adminCloudWorkloads ?? []) as Array<Record<string, any>>;
}

export async function deleteWorkloadByHarnessKey(
  page: Page,
  adminToken: string,
  harnessKey: string,
): Promise<void> {
  const workloads = await listAdminCloudWorkloads(page, adminToken);
  for (const workload of workloads.filter((item) => item.harnessKey === harnessKey)) {
    await adminGqlRequest(
      page,
      `mutation($id: ID!) { adminDeleteCloudWorkload(id: $id) }`,
      { id: workload.id },
      adminToken,
    ).catch(() => undefined);
  }
}

export async function fetchSessionSummary(
  page: Page,
  token: string,
  sessionId: string,
): Promise<Record<string, any> | null> {
  const res = await gqlRequest(
    page,
    `query($id: ID!) {
      session(id: $id) {
        id status protocolMode terminalTakeoverActive tuiAttachAvailable
        cliAttentionActive cliAttentionMessage externalSessionId acpServerType
      }
    }`,
    { id: sessionId },
    token,
  );
  const body = await res.json();
  if (body.errors?.length) return null;
  return (body.data?.session ?? null) as Record<string, any> | null;
}

export async function waitForSessionSummary(
  page: Page,
  token: string,
  sessionId: string,
  predicate: (session: Record<string, any>) => boolean,
  label: string,
  timeoutMs = 20000,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, any> | null = null;
  while (Date.now() < deadline) {
    last = await fetchSessionSummary(page, token, sessionId);
    if (last && predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timeout waiting ${label}; last=${JSON.stringify(last)}`);
}

export async function fetchAcpCapabilities(
  page: Page,
  token: string,
  controllerId: string,
): Promise<Array<Record<string, any>>> {
  const res = await gqlRequest(
    page,
    `query($controllerId: ID!) {
      acpCapabilities(controllerId: $controllerId) {
        type available version protocolMode displayName tuiAttachAvailable
      }
    }`,
    { controllerId },
    token,
  );
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors[0]?.message ?? 'acpCapabilities failed');
  return (body.data?.acpCapabilities ?? []) as Array<Record<string, any>>;
}

export async function waitForAcpCapability(
  page: Page,
  token: string,
  controllerId: string,
  key: string,
  predicate: (capability: Record<string, any>) => boolean,
  timeoutMs = 20000,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  let last: Array<Record<string, any>> = [];
  while (Date.now() < deadline) {
    last = await fetchAcpCapabilities(page, token, controllerId);
    const found = last.find((item) => item.type === key);
    if (found && predicate(found)) return found;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`timeout waiting capability ${key}; last=${JSON.stringify(last)}`);
}

export async function fetchTodoList(page: Page, token: string): Promise<Array<Record<string, any>>> {
  const res = await gqlRequest(
    page,
    `query {
      getTodoList {
        id type priority title description isRead
        cliAttentionData { sessionId attentionSeq message }
      }
    }`,
    undefined,
    token,
  );
  const body = await res.json();
  if (body.errors?.length) throw new Error(body.errors[0]?.message ?? 'getTodoList failed');
  return (body.data?.getTodoList ?? []) as Array<Record<string, any>>;
}

export async function waitForCliAttentionTodo(
  page: Page,
  token: string,
  sessionId: string,
  message: string,
  timeoutMs = 15000,
): Promise<Record<string, any>> {
  const deadline = Date.now() + timeoutMs;
  let last: Array<Record<string, any>> = [];
  while (Date.now() < deadline) {
    last = await fetchTodoList(page, token);
    const found = last.find((todo) =>
      todo.type === 'cli_attention_request'
      && String(todo.cliAttentionData?.sessionId ?? '') === sessionId
      && String(todo.cliAttentionData?.message ?? '') === message);
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`timeout waiting cli_attention_request todo; last=${JSON.stringify(last)}`);
}

export interface NativeTuiE2eFixtures {
  user: FrontUser;
  adminToken: string;
  fake: NativeTuiFakeController;
  workspace: { id: string; name: string; path: string };
}

/** 开户 + 管理员 token + fake controller（含双能力位）+ 真实工作目录（API 夹具复用）。 */
export async function setupNativeTuiFixtures(
  page: Page,
  options: NativeTuiFakeControllerOptions = {},
): Promise<NativeTuiE2eFixtures> {
  const user = await createFrontUser(page, { prefix: 'ntui' });
  const adminToken = await adminLoginApi(page);
  const hostname = options.hostname ?? `e2e-ntui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const fake = await createNativeTuiFakeController(page, user.token, { ...options, hostname });
  const workspace = await createNativeTuiWorkspace(
    page,
    user.token,
    fake.controllerId,
    `/tmp/e2e-ntui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
  );
  return { user, adminToken, fake, workspace };
}

/** 通过 GraphQL 创建会话（不驱动 UI，供黄金路径准备空闲会话）。 */
export async function createNativeTuiSession(
  page: Page,
  token: string,
  controllerId: string,
  workspaceId: string,
  harnessKey: string,
): Promise<string> {
  const res = await gqlRequest(
    page,
    `mutation($input: CreateSessionInput!) {
      createSession(input: $input) { session { id status protocolMode } }
    }`,
    { input: { controllerId, acpServerType: harnessKey, workingDirectoryId: workspaceId } },
    token,
  );
  const body = await res.json();
  if (body.errors?.length || !body.data?.createSession?.session?.id) {
    throw new Error(`createSession failed: ${JSON.stringify(body.errors ?? body)}`);
  }
  return String(body.data.createSession.session.id);
}

export function decodeBase64Utf8(data: string): string {
  return Buffer.from(data, 'base64').toString('utf8');
}
