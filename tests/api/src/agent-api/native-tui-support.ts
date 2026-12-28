import { io as SocketIOClient, type Socket as ClientSocket } from 'socket.io-client';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { gql as controlPlaneGql, CONTROLLER_API_URL, waitFor, mongoDb, redis } from '../support/control-plane.js';
import { createFrontUser, agentApiBaseUrl } from '../support/front-users.js';
import { adminGql, ensureAdminLogin } from '../admin-api/helpers.js';

export { createFrontUser, waitFor, mongoDb, redis, adminGql, ensureAdminLogin, agentApiBaseUrl };
export { createTeamWorkspace, setTenantMemberRole } from '../support/control-plane.js';

function trackTokens(value: unknown): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) { for (const item of value) trackTokens(item); return; }
  const record = value as Record<string, unknown>;
  if (typeof record.token === 'string' && record.token && ('ptyId' in record || 'launchMode' in record || 'endpoint' in record)) {
    trackRedisKey(`pty:token:${record.token}`);
    if (typeof record.ptyId === 'string' && record.ptyId) {
      trackRedisKey(`pty:bind:${record.ptyId}`);
    }
  }
  if (typeof record.sessionId === 'string' && record.sessionId && record.terminalTakeoverActive === true) {
    trackRedisKey(`session:takeover:${record.sessionId}`);
  }
  for (const nested of Object.values(record)) trackTokens(nested);
}

export async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
  token?: string,
  extraHeaders?: Record<string, string>,
): Promise<{ data?: T; errors?: Array<{ message: string; extensions?: { code?: string } }> }> {
  const res = await controlPlaneGql<T>(query, variables, token, extraHeaders);
  try { trackTokens(res); } catch { /* tracking must not affect request */ }
  return res;
}

export interface NativeTuiFakeControllerOptions {
  hostname?: string;
  headers?: Record<string, string>;
  ptyAvailable?: boolean;
  ptyFeatures?: { tuiAttach: boolean; ptyCliHook: boolean } | null;
  omitPtyFeatures?: boolean;
  autoAckStart?: boolean;
  autoAckCliStart?: boolean;
  suspendDelayMs?: number;
  cliStartDelayMs?: number;
  cliExitDelayMs?: number;
  neverAckSuspend?: boolean;
  neverAckCliExit?: boolean;
  failSuspend?: boolean;
  cliStartError?: string;
  version?: string;
}

export interface NativeTuiFakeController {
  controllerId: string;
  keyId: string;
  rawKey: string;
  client: ClientSocket;
  events: Array<{ name: string; payload: any; at: number }>;
  received: Record<string, any[]>;
  sent: Record<string, any[]>;
  emitHookStatus(payload: Record<string, unknown>): void;
  emitPtyExit(ptyId: string, payload?: Record<string, unknown>): void;
  setPtyFeatures(features: { tuiAttach: boolean; ptyCliHook: boolean } | null): void;
  stop(): void;
}

const CREATE_KEY = `mutation CreateKey($input: CreateKeyInput!) { createControllerKey(input: $input) { key { id } rawKey } }`;

export async function createNativeTuiFakeController(
  token: string,
  opts: NativeTuiFakeControllerOptions = {},
): Promise<NativeTuiFakeController> {
  const keyRes = await gql<{ createControllerKey: { key: { id: string }; rawKey: string } }>(
    CREATE_KEY,
    { input: { name: `ntui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, type: 'local' } },
    token,
    opts.headers,
  );
  if (keyRes.errors?.length) throw new Error(keyRes.errors[0]!.message);
  const rawKey = keyRes.data!.createControllerKey.rawKey;
  const keyId = keyRes.data!.createControllerKey.key.id;
  createdTracker.controllerKeyIds.push(keyId);
  let ptyFeatures = opts.ptyFeatures === undefined ? { tuiAttach: true, ptyCliHook: true } : opts.ptyFeatures;
  const client = SocketIOClient(CONTROLLER_API_URL, { transports: ['websocket'], reconnection: false, forceNew: true });
  const events: Array<{ name: string; payload: any; at: number }> = [];
  const received: Record<string, any[]> = {};
  const sent: Record<string, any[]> = {};
  const record = (name: string) => (payload: any) => {
    events.push({ name, payload, at: Date.now() });
    (received[name] ??= []).push(payload);
  };
  const emit = (name: string, payload: any) => {
    (sent[name] ??= []).push(payload);
    client.emit(name, payload);
  };
  client.onAny((name: string, payload: any) => record(name)(payload));
  const ptyExitHandlers = new Set<() => void>();
  let cliStarts = 0;

  const registered = new Promise<{ controllerId: string }>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout registering fake controller')), 15000);
    client.once('registered', (p: { controllerId: string }) => { clearTimeout(timer); resolve(p); });
  });
  const payload: Record<string, unknown> = {
    key: rawKey,
    hostname: opts.hostname ?? `ntui-${Date.now()}`,
    version: opts.version ?? '2.32.0',
    ptyAvailable: opts.ptyAvailable !== false,
  };
  if (!opts.omitPtyFeatures) payload.ptyFeatures = ptyFeatures;
  emit('register', payload);
  const { controllerId } = await registered;

  let externalSeq = 0;
  client.on('acp:start', async (p: any) => {
    if (opts.autoAckStart === false) return;
    emit('acp:start:result', {
      requestId: p.requestId, sessionId: p.sessionId, success: true,
      externalSessionId: `ext_${Date.now()}_${++externalSeq}`,
    });
  });
  client.on('acp:resume', async (p: any) => {
    if (opts.autoAckStart === false) return;
    emit('acp:resume:result', { requestId: p.requestId, sessionId: p.sessionId, success: true });
  });
  client.on('acp:suspend', async (p: any) => {
    emit('acp:suspend:result', {
      requestId: p.requestId, sessionId: p.sessionId,
      ...(opts.failSuspend ? { success: false, error: 'spawn cleanup timeout' } : { success: true }),
    });
  });
  client.on('harness:specs', (p: any) => {
    emit('harness:specs:result', { requestId: p.requestId, applied: true, count: Array.isArray(p.specs) ? p.specs.length : 0 });
  });
  client.on('acp:check', (p: any) => {
    emit('acp:check:result', { requestId: p.requestId, servers: [
      { type: 'opencode', available: true, version: '1.0.0' },
      ...(Array.isArray(received['harness:specs']?.at(-1)?.specs) ? received['harness:specs']!.at(-1).specs.map((s: any) => ({ type: s.key, available: true, version: '1.0.0' })) : []),
    ] });
  });
  client.on('acp:stop', (p: any) => {
    emit('acp:stopped', { sessionId: p?.sessionId, reason: p?.reason ?? 'user_close' });
  });
  const activePty = new Map<string, { ptyId: string; sessionId: string; cwd: string; launchMode?: string }>();
  client.on('cli:start', async (p: any) => {
    cliStarts += 1;
    const delay = opts.cliStartDelayMs ?? 20;
    await new Promise((r) => setTimeout(r, delay));
    if (opts.cliStartError) {
      emit('cli:start:result', { requestId: p.requestId, sessionId: p.sessionId, success: false, error: opts.cliStartError });
      return;
    }
    const ptyId = `${p.sessionId}:${crypto.randomUUID()}`;
    trackRedisKey(`pty:bind:${ptyId}`);
    activePty.set(ptyId, { ptyId, sessionId: p.sessionId, cwd: p.cwd, launchMode: 'PTY_CLI' });
    emit('cli:start:result', { requestId: p.requestId, sessionId: p.sessionId, success: true, ptyId, cwd: p.cwd });
  });
  client.on('cli:stop', async (p: any) => {
    const stoppedPtyId = p.ptyId ?? null;
    if (stoppedPtyId) activePty.delete(stoppedPtyId);
    emit('cli:stopped', {
      sessionId: p.sessionId,
      ...(typeof p.requestId === 'string' ? { requestId: p.requestId } : {}),
      ptyId: stoppedPtyId,
      killed: true,
      exitCode: null,
      signal: 'SIGTERM',
      reason: 'session_ended',
    });
  });
  client.on('pty:open', (p: any) => {
    // serverCloseRequests / pty:bind keys tracked for precise cleanup
    if (p?.sessionId && p?.ptyId) trackRedisKey(`pty:bind:${p.ptyId}`);
    void p;
    activePty.set(p.ptyId, { ptyId: p.ptyId, sessionId: p.sessionId, cwd: p.cwd, launchMode: p.launchMode });
    const attached = p.launchMode === 'PTY_CLI' || p.attach === true;
    emit('pty:started', {
      ptyId: p.ptyId, shell: p.launchMode === 'PTY_CLI' ? 'fake-cli' : '/bin/bash', cwd: p.cwd, cols: p.cols ?? 80, rows: p.rows ?? 24,
      ...(p.launchMode ? { launchMode: p.launchMode, attached } : {}),
      ...(replayBytes ? { replayBytes: replayBytes.length } : {}),
    });
    if (attached && replayBytes.length > 0) emit('pty:data', { ptyId: p.ptyId, data: replayBytes.toString('base64') });
  });
  let replayBytes = Buffer.from('replay\r\n');
  client.on('pty:data', (p: any) => {
    if (p?.ptyId) replayBytes = Buffer.concat([replayBytes, Buffer.from(String(p.data ?? ''), 'base64')]).subarray(-65536);
  });
  client.on('pty:close', async (p: any) => {
    const entry = activePty.get(p.ptyId);
    if (!entry) {
      if (p.launchMode === 'TUI_ATTACH' && p.ackIfMissing === true) {
        emit('pty:exit', { ptyId: p.ptyId, launchMode: 'TUI_ATTACH', exitCode: null, signal: null, reason: 'takeover_cancelled' });
      }
      return;
    }
    if (opts.neverAckCliExit) {
      ptyExitHandlers.add(() => emit('pty:exit', { ptyId: p.ptyId, launchMode: entry.launchMode ?? p.launchMode, exitCode: 0, signal: null, reason: 'user_close' }));
      return;
    }
    await new Promise((r) => setTimeout(r, opts.cliExitDelayMs ?? 10));
    activePty.delete(p.ptyId);
    emit('pty:exit', { ptyId: p.ptyId, launchMode: entry.launchMode ?? p.launchMode, exitCode: 0, signal: null, reason: p.reason ?? 'user_close' });
  });
  client.on('pty:resize', (p: any) => record('pty:resize-forwarded')(p));

  return {
    controllerId, keyId, rawKey, client, events, received, sent,
    emitHookStatus(payload) { emit('cli:hook:status', payload); },
    emitPtyExit(ptyId, extra = {}) {
      const entry = activePty.get(ptyId);
      emit('pty:exit', { ptyId, launchMode: entry?.launchMode ?? 'TUI_ATTACH', exitCode: 0, signal: null, reason: 'cli_exit', ...extra });
    },
    setPtyFeatures(next) {
      ptyFeatures = next;
      emit('register', {
        key: rawKey, hostname: opts.hostname ?? 'ntui', version: opts.version ?? '2.32.0',
        ptyAvailable: opts.ptyAvailable !== false,
        ...(next ? { ptyFeatures: next } : {}),
      });
    },
    stop() { client.disconnect(); },
  };
}

export async function configureHarnessTuiAttachCommand(
  adminToken: string,
  harnessKey: string,
  argv: string[],
): Promise<Record<string, any>> {
  const res = await adminGql(
    `mutation Upsert($harnessKey: String!, $compactCommand: String!, $runtime: HarnessRuntimeConfigInput) {
      upsertHarnessConfig(harnessKey: $harnessKey, compactCommand: $compactCommand, runtime: $runtime) {
        harnessKey protocolMode tuiAttachCommand ptyCliCommand hookEnvName updatedAt
      }
    }`,
    { harnessKey, compactCommand: '/compact', runtime: { tuiAttachCommand: argv } },
    adminToken,
  );
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  return res.data!;
}

export async function createPtyCliHarnessWorkload(
  adminToken: string,
  opts: { ptyCliCommand?: string[]; hookEnvName?: string | null; visibility?: string; visibleTenantIds?: string[]; acpCommand?: string | null } = {},
): Promise<{ id: string; harnessKey: string; cleanup: () => Promise<void> }> {
  const harnessKey = `qa_cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`.slice(0, 32);
  const res = await adminGql<any>(
    `mutation Create($input: CreateCloudWorkloadInput!) {
      adminCreateCloudWorkload(input: $input) { id harnessKey protocolMode ptyCliCommand hookEnvName }
    }`,
    { input: {
      name: `QA CLI ${harnessKey}`, initScript: 'echo ok', workloadKind: 'HARNESS', harnessKey,
      displayName: `QA CLI ${harnessKey}`, protocolMode: 'PTY_CLI', acpCommand: opts.acpCommand ?? null,
      ptyCliCommand: opts.ptyCliCommand ?? ['fake-cli', '--cwd={{cwd}}'], hookEnvName: opts.hookEnvName === undefined ? 'MY_CLI_HOOK' : opts.hookEnvName,
      ...(opts.visibility ? { visibility: opts.visibility } : {}),
      ...(opts.visibleTenantIds ? { visibleTenantIds: opts.visibleTenantIds } : {}),
    } },
    adminToken,
  );
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  const id = res.data!.adminCreateCloudWorkload.id as string;
  return { id, harnessKey, cleanup: async () => { await adminGql(`mutation($id: ID!){ adminDeleteCloudWorkload(id:$id) }`, { id }, adminToken); } };
}

export interface OpenedPtySocket {
  socket: ClientSocket;
  connectError: Error | null;
  events: Array<{ name: string; payload: any }>;
  waitEvent(name: string, predicate?: (p: any) => boolean, timeoutMs?: number): Promise<any>;
  open(ptyId: string, cols?: number, rows?: number): void;
  close(): void;
}


export interface SessionStreamEvent {
  type: string;
  data?: Record<string, unknown>;
}
export interface SessionStream {
  next: (predicate?: (event: SessionStreamEvent) => boolean, timeoutMs?: number) => Promise<SessionStreamEvent>;
  close: () => void;
}

/** 会话级 SSE 读取器（`GET /api/session/:id/stream?token=…`）；session:status 只广播到该流。 */
export async function openSessionStream(token: string, sessionId: string): Promise<SessionStream> {
  const controller = new AbortController();
  const res = await fetch(`${agentApiBaseUrl()}/api/session/${sessionId}/stream?token=${encodeURIComponent(token)}`, {
    signal: controller.signal,
    headers: { Accept: 'text/event-stream' },
  });
  if (!res.ok || !res.body) throw new Error(`session SSE failed: ${res.status}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const buffered: SessionStreamEvent[] = [];
  const waiters: Array<{ predicate: (event: SessionStreamEvent) => boolean; resolve: (event: SessionStreamEvent) => void }> = [];
  let closed = false;
  let buffer = '';
  const push = (event: SessionStreamEvent) => {
    const index = waiters.findIndex((waiter) => waiter.predicate(event));
    if (index >= 0) {
      const [waiter] = waiters.splice(index, 1);
      waiter!.resolve(event);
      return;
    }
    buffered.push(event);
  };
  void (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf('\n\n');
        while (boundary >= 0) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = frame.split('\n').filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim()).join('\n');
          if (data) {
            try { push(JSON.parse(data) as SessionStreamEvent); } catch { /* ignore */ }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }
    } catch { /* abort on close */ }
  })();
  return {
    next(predicate = () => true, timeoutMs = 10_000) {
      const index = buffered.findIndex(predicate);
      if (index >= 0) return Promise.resolve(buffered.splice(index, 1)[0]!);
      return new Promise<SessionStreamEvent>((resolve, reject) => {
        const waiter = {
          predicate,
          resolve: (event: SessionStreamEvent) => { clearTimeout(timer); resolve(event); },
        };
        const timer = setTimeout(() => { const pos = waiters.indexOf(waiter); if (pos >= 0) waiters.splice(pos, 1); reject(new Error('Timeout waiting for session SSE event')); }, timeoutMs);
        waiters.push(waiter);
      });
    },
    close() { closed = true; controller.abort(); },
  };
}

export async function openPtySocket(token: string, opts: { waitConnect?: boolean } = {}): Promise<OpenedPtySocket> {
  trackRedisKey(`pty:token:${token}`);
  const socket = SocketIOClient(`${CONTROLLER_API_URL}/pty`, {
    transports: ['websocket'], reconnection: false, forceNew: true, auth: { token },
  });
  let connectError: Error | null = null;
  const events: Array<{ name: string; payload: any }> = [];
  const waiters: Array<{ name: string; predicate?: (p: any) => boolean; resolve: (p: any) => void; reject: (e: Error) => void; timer: any }> = [];
  socket.onAny((name: string, payload: any) => {
    events.push({ name, payload });
    for (let i = waiters.length - 1; i >= 0; i -= 1) {
      const w = waiters[i]!;
      if (w.name === name && (!w.predicate || w.predicate(payload))) {
        clearTimeout(w.timer); waiters.splice(i, 1); w.resolve(payload);
      }
    }
  });
  socket.on('connect_error', (err) => { connectError = err as Error; });
  if (opts.waitConnect !== false) {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(connectError ?? new Error('pty connect timeout')), 8000);
      socket.once('connect', () => { clearTimeout(timer); resolve(); });
      socket.once('connect_error', (err) => { clearTimeout(timer); reject(err); });
    }).catch(() => undefined);
  }
  return {
    socket, events, get connectError() { return connectError; },
    waitEvent(name, predicate, timeoutMs = 8000) {
      return new Promise((resolve, reject) => {
        const immediate = events.find((e) => e.name === name && (!predicate || predicate(e.payload)));
        if (immediate) { resolve(immediate.payload); return; }
        const timer = setTimeout(() => reject(new Error(`timeout waiting pty event ${name}`)), timeoutMs);
        waiters.push({ name, predicate, resolve, reject, timer });
      });
    },
    open(ptyId, cols = 80, rows = 24) { socket.emit('pty:open', { ptyId, cols, rows }); },
    close() { socket.disconnect(); },
  };
}

export async function createNativeTuiFakeControllerWithWorkspace(
  token: string,
  opts: NativeTuiFakeControllerOptions = {},
): Promise<NativeTuiFakeController & { workspaceId: string; cwd: string }> {
  const fake = await createNativeTuiFakeController(token, opts);
  const ws = await gql<{ createWorkspace: { id: string; path: string } }>(
    `mutation($input: CreateWorkspaceInput!) { createWorkspace(input: $input) { id path } }`,
    { input: { controllerId: fake.controllerId, path: `/tmp/ntui-${Date.now()}-${Math.random().toString(36).slice(2, 6)}` } },
    token,
    opts.headers,
  );
  if (ws.errors?.length) { fake.stop(); throw new Error(ws.errors[0]!.message); }
  createdTracker.workspaceIds.push(ws.data!.createWorkspace.id);
  return { ...fake, workspaceId: ws.data!.createWorkspace.id, cwd: ws.data!.createWorkspace.path };
}

const createdTracker = {
  fakeControllers: [] as NativeTuiFakeController[],
  cleanupFns: [] as Array<() => Promise<void>>,
  ptySockets: [] as OpenedPtySocket[],
  sessionIds: [] as string[],
  workspaceIds: [] as string[],
  adminTokens: [] as string[],
  controllerKeyIds: [] as string[],
  userIds: [] as string[],
  redisKeys: new Set<string>(),
  cleanupErrors: [] as string[],
};

export function trackNativeTuiFakeController(fake: NativeTuiFakeController): void {
  createdTracker.fakeControllers.push(fake);
}
export function trackCleanup(fn: () => Promise<void>): void {
  createdTracker.cleanupFns.push(fn);
}
export function trackPtySocket(s: OpenedPtySocket): void {
  createdTracker.ptySockets.push(s);
}
export function trackRedisKey(key: string): void {
  if (key) createdTracker.redisKeys.add(key);
}
export function trackSession(sessionId: string): void {
  createdTracker.sessionIds.push(sessionId);
  trackRedisKey(`session:takeover:${sessionId}`);
}

export async function cleanupNativeTui(): Promise<void> {
  const errors: string[] = [];
  for (const s of createdTracker.ptySockets.splice(0)) { try { s.close(); } catch (err) { errors.push(`pty socket: ${String(err)}`); } }
  for (const fake of createdTracker.fakeControllers.splice(0)) { try { fake.stop(); } catch (err) { errors.push(`fake controller: ${String(err)}`); } }
  for (const fn of createdTracker.cleanupFns.splice(0).reverse()) { try { await fn(); } catch (err) { errors.push(`cleanup fn: ${String(err)}`); } }
  const sessionIds = createdTracker.sessionIds.splice(0);
  const workspaceIds = createdTracker.workspaceIds.splice(0);
  const keyIds = createdTracker.controllerKeyIds.splice(0);
  const userIds = createdTracker.userIds.splice(0);
  const db = await mongoDb().catch((err) => { errors.push(`mongo: ${String(err)}`); return null; });
  if (db) {
    for (const id of sessionIds) {
      try {
        await db.collection('sessions').deleteOne({ _id: new mongoose.Types.ObjectId(id) });
        await db.collection('acpmessages').deleteMany({ sessionId: new mongoose.Types.ObjectId(id) });
        await db.collection('todoitems').deleteMany({ 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(id) });
        await db.collection('sessionqueuedprompts').deleteMany({ sessionId: new mongoose.Types.ObjectId(id) });
        await db.collection('sessioncheckpoints').deleteMany({ sessionId: new mongoose.Types.ObjectId(id) });
        await db.collection('notificationoutbox').deleteMany({
          $or: [
            { 'payload.data.sessionId': id },
            { 'payload.data.sessionId': new mongoose.Types.ObjectId(id) },
          ],
        });
      } catch (err) { errors.push(`mongo session ${id}: ${String(err)}`); }
    }
    for (const id of workspaceIds) {
      try { await db.collection('controllerworkspaces').deleteOne({ _id: new mongoose.Types.ObjectId(id) }); } catch (err) { errors.push(`workspace ${id}: ${String(err)}`); }
    }
    for (const userId of userIds) {
      try {
        await db.collection('todoitems').deleteMany({ userId: new mongoose.Types.ObjectId(userId) });
        await db.collection('notificationoutbox').deleteMany({ userId: new mongoose.Types.ObjectId(userId) });
        await db.collection('notificationpreferences').deleteMany({ userId: new mongoose.Types.ObjectId(userId) });
      } catch (err) { errors.push(`user cleanup ${userId}: ${String(err)}`); }
    }
    for (const keyId of keyIds) {
      try {
        const ctrl = await db.collection('controllers').findOne({ keyId: new mongoose.Types.ObjectId(keyId) });
        if (ctrl) await db.collection('controllers').deleteOne({ _id: ctrl._id });
        await db.collection('controllerkeys').deleteOne({ _id: new mongoose.Types.ObjectId(keyId) });
      } catch (err) { errors.push(`controller ${keyId}: ${String(err)}`); }
    }
  }
  try {
    for (const id of sessionIds) {
      const leaseKey = `session:takeover:${id}`;
      createdTracker.redisKeys.add(leaseKey);
      await redis().del(leaseKey);
    }
    const trackedRedisKeys = [...createdTracker.redisKeys];
    for (const key of trackedRedisKeys) {
      await redis().del(key);
    }
  } catch (err) { errors.push(`redis cleanup: ${String(err)}`); }
  // 零残留断言：本次创建记录均已清空且关键 Redis 键不存在
  if (db) {
    for (const id of sessionIds) {
      const left = await db.collection('sessions').countDocuments({ _id: new mongoose.Types.ObjectId(id) });
      if (left > 0) errors.push(`residual session ${id}`);
      const outboxLeft = await db.collection('notificationoutbox').countDocuments({
        $or: [{ 'payload.data.sessionId': id }, { 'payload.data.sessionId': new mongoose.Types.ObjectId(id) }],
      });
      if (outboxLeft > 0) errors.push(`residual outbox ${id}`);
      const msgsLeft = await db.collection('acpmessages').countDocuments({ sessionId: new mongoose.Types.ObjectId(id) });
      if (msgsLeft > 0) errors.push(`residual acpmessages ${id}`);
      const queueLeft = await db.collection('sessionqueuedprompts').countDocuments({ sessionId: new mongoose.Types.ObjectId(id) });
      if (queueLeft > 0) errors.push(`residual queued prompts ${id}`);
      const todoLeft = await db.collection('todoitems').countDocuments({ 'cliAttentionData.sessionId': new mongoose.Types.ObjectId(id) });
      if (todoLeft > 0) errors.push(`residual todoitems session ${id}: ${todoLeft}`);
    }
    for (const id of workspaceIds) {
      const left = await db.collection('controllerworkspaces').countDocuments({ _id: new mongoose.Types.ObjectId(id) });
      if (left > 0) errors.push(`residual workspace ${id}`);
    }
    for (const userId of userIds) {
      const todos = await db.collection('todoitems').countDocuments({ userId: new mongoose.Types.ObjectId(userId) });
      if (todos > 0) errors.push(`residual todoitems ${userId}: ${todos}`);
      const prefs = await db.collection('notificationpreferences').countDocuments({ userId: new mongoose.Types.ObjectId(userId) });
      if (prefs > 0) errors.push(`residual preferences ${userId}: ${prefs}`);
      const outbox = await db.collection('notificationoutbox').countDocuments({ userId: new mongoose.Types.ObjectId(userId) });
      if (outbox > 0) errors.push(`residual outbox user ${userId}: ${outbox}`);
    }
    for (let i = 0; i < 8; i += 1) {
      const left = await db.collection('controllers').countDocuments({ keyId: { $in: keyIds.map((id) => new mongoose.Types.ObjectId(id)) } });
      const keyLeft = await db.collection('controllerkeys').countDocuments({ _id: { $in: keyIds.map((id) => new mongoose.Types.ObjectId(id)) } });
      if (left === 0 && keyLeft === 0) break;
      if (i === 7) {
        if (left > 0) errors.push(`residual controllers ${left}`);
        if (keyLeft > 0) errors.push(`residual controllerkeys ${keyLeft}`);
      }
    }
  }
  const keysToCheck = [...createdTracker.redisKeys];
  createdTracker.redisKeys.clear();
  for (const key of keysToCheck) {
    try {
      const val = await redis().get(key);
      if (val !== null) errors.push(`residual redis ${key}`);
    } catch (err) {
      errors.push(`redis check failed ${key}: ${String(err)}`);
    }
  }
  if (errors.length > 0) throw new Error(`cleanupNativeTui failed: ${errors.join('; ')}`);
}

export async function readRedisJson<T = any>(key: string): Promise<T | null> {
  const raw = await redis().get(key);
  if (!raw) return null;
  try { return JSON.parse(raw) as T; } catch { return null; }
}

export async function assertRedisKeyMissing(key: string): Promise<boolean> {
  const val = await redis().get(key);
  if (val === null) return true;
  throw new Error(`expected redis key ${key} missing`);
}

export async function createIdleAcpSession(input: {
  token: string;
  controllerId: string;
  workspaceId: string;
  harnessKey?: string;
  title?: string;
  headers?: Record<string, string>;
}): Promise<{ sessionId: string }> {
  const res = await gql<any>(
    `mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id status protocolMode externalSessionId } } }`,
    { input: {
      controllerId: input.controllerId, acpServerType: input.harnessKey ?? 'opencode',
      workingDirectoryId: input.workspaceId, ...(input.title ? { title: input.title } : {}),
    } },
    input.token,
    input.headers,
  );
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  const sessionId = res.data!.createSession.session.id as string;
  trackSession(sessionId);
  await waitFor(async () => {
    const r = await gql<any>(`query($id: ID!) { session(id: $id) { id status externalSessionId } }`, { id: sessionId }, input.token, input.headers);
    return r.data?.session?.status === 'idling' ? r.data.session : null;
  }, 15000, `session ${sessionId} idling`);
  return { sessionId };
}

export async function createPtyCliSession(input: {
  token: string;
  controllerId: string;
  workspaceId: string;
  harnessKey: string;
  waitIdling?: boolean;
  headers?: Record<string, string>;
}): Promise<{ sessionId: string }> {
  const res = await gql<any>(
    `mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id status protocolMode } } }`,
    { input: { controllerId: input.controllerId, acpServerType: input.harnessKey, workingDirectoryId: input.workspaceId } },
    input.token,
    input.headers,
  );
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  const sessionId = res.data!.createSession.session.id as string;
  trackSession(sessionId);
  if (input.waitIdling !== false) {
    await waitFor(async () => {
      const r = await gql<any>(`query($id: ID!) { session(id: $id) { id status protocolMode } }`, { id: sessionId }, input.token, input.headers);
      return r.data?.session?.status === 'idling' ? r.data.session : null;
    }, 15000, `pty cli session ${sessionId} idling`);
  }
  return { sessionId };
}

export async function createAgentScopedSession(input: {
  token: string;
  controllerId: string;
  workspaceId: string;
  harnessKey?: string;
}): Promise<string> {
  const res = await gql<any>(
    `mutation($input: CreateSessionInput!) { createSession(input: $input) { session { id } } }`,
    { input: { controllerId: input.controllerId, acpServerType: input.harnessKey ?? 'opencode', workingDirectoryId: input.workspaceId } },
    input.token,
  );
  if (res.errors?.length) throw new Error(res.errors[0]!.message);
  const id = res.data!.createSession.session.id as string;
  trackSession(id);
  return id;
}

export async function assertNoticeMessages(
  sessionId: string,
  expected: { count?: number; title?: string; source?: string; resumed?: boolean } = {},
): Promise<Array<Record<string, any>>> {
  const db = await mongoDb();
  if (!db) throw new Error('MONGODB_URI required for notice assertion');
  const rows = await db.collection('acpmessages')
    .find({ sessionId: new mongoose.Types.ObjectId(sessionId), type: 'notice' })
    .toArray();
  if (expected.count !== undefined && rows.length !== expected.count) {
    throw new Error(`expected ${expected.count} notices, got ${rows.length}`);
  }
  for (const row of rows) {
    const content = row.content as Record<string, any>;
    if (expected.title && content?.title !== expected.title) throw new Error(`notice title mismatch: ${content?.title}`);
    const meta = typeof row.metadata === 'string' ? JSON.parse(row.metadata) : row.metadata;
    if (expected.source && meta?.source !== expected.source) throw new Error('notice source mismatch');
    if (expected.resumed !== undefined && meta?.resumed !== expected.resumed) throw new Error('notice resumed mismatch');
    if (JSON.stringify(row).includes('pty:data')) throw new Error('notice leaked terminal data');
  }
  return rows;
}

export async function createFreshUser(prefix = 'ntui'): Promise<Awaited<ReturnType<typeof createFrontUser>>> {
  const user = await createFrontUser(`${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`.slice(0, 20));
  createdTracker.userIds.push(user.userId);
  return user;
}


export interface ControllerApiLogEntry {
  resourceName?: string;
  isError?: boolean;
  content: string;
  parsed?: Record<string, any>;
}

/** 仓库根目录（与调用 cwd 无关；Aspire CLI 需在 AppHost 所在仓库根扫描）。 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** 读取当前 Aspire controller-api 进程真实日志（CLI backchannel 聚合），用于 API-NTUI27 真实链路 warn 断言。 */
export async function controllerApiLogs(): Promise<ControllerApiLogEntry[]> {
  const raw = execFileSync('aspire', ['logs', 'controller-api', '--format', 'json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const start = raw.indexOf('{');
  if (start < 0) return [];
  const body = JSON.parse(raw.slice(start)) as { logs?: Array<{ resourceName?: string; content?: string; isError?: boolean }> };
  return (body.logs ?? []).map((entry) => {
    const content = String(entry.content ?? '');
    let parsed: Record<string, any> | undefined;
    try {
      const trimmed = content.trim();
      if (trimmed.startsWith('{')) parsed = JSON.parse(trimmed) as Record<string, any>;
    } catch { /* non-json line */ }
    return { resourceName: entry.resourceName, isError: entry.isError, content, parsed };
  });
}
