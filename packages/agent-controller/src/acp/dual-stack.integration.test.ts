import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join, resolve } from 'path';
import { tmpdir } from 'os';
import type { Socket } from 'socket.io-client';
import { AcpSpawner } from './spawner.js';
import { AcpSessionBridge, type AcpInitializedPayload } from './bridge.js';
import { AcpSyncBridge } from './sync-bridge.js';

const FIXTURE_PATH = resolve(process.cwd(), 'src/acp/__fixtures__/fake-v2-agent.mjs');

function createRecordingSocket() {
  const emitted: Array<{ event: string; data: Record<string, unknown> }> = [];
  const socket = {
    emit: (event: string, data: Record<string, unknown>) => {
      emitted.push({ event, data });
      return true;
    },
  } as unknown as Socket;
  return { socket, emitted };
}

function waitForEvent(
  emitted: Array<{ event: string; data: Record<string, unknown> }>,
  event: string,
  predicate: (data: Record<string, unknown>) => boolean = () => true,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const existing = emitted.find((e) => e.event === event && predicate(e.data));
  if (existing) return Promise.resolve(existing.data);
  return new Promise((resolvePromise, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      const match = emitted.find((e) => e.event === event && predicate(e.data));
      if (match) {
        clearInterval(timer);
        resolvePromise(match.data);
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error(`Timed out waiting for socket event ${event}`));
      }
    }, 10);
  });
}

describe('ACP v1/v2 Dual-Stack Integration (fake-v2-agent)', () => {
  const bridges: AcpSessionBridge[] = [];
  const syncBridges: AcpSyncBridge[] = [];
  const originalMaxEnv = process.env.ACP_MAX_PROTOCOL_VERSION;
  const originalProvidersEnv = process.env.ZAG_ACP_PROVIDERS_SYNC;
  const originalProvidersMode = process.env.FAKE_PROVIDERS_MODE;

  afterEach(async () => {
    if (originalMaxEnv === undefined) {
      delete process.env.ACP_MAX_PROTOCOL_VERSION;
    } else {
      process.env.ACP_MAX_PROTOCOL_VERSION = originalMaxEnv;
    }
    while (bridges.length > 0) {
      await bridges.pop()!.stop({ silent: true }).catch(() => {});
    }
    while (syncBridges.length > 0) {
      await syncBridges.pop()!.disconnect().catch(() => {});
    }
    if (originalProvidersEnv === undefined) delete process.env.ZAG_ACP_PROVIDERS_SYNC;
    else process.env.ZAG_ACP_PROVIDERS_SYNC = originalProvidersEnv;
    if (originalProvidersMode === undefined) delete process.env.FAKE_PROVIDERS_MODE;
    else process.env.FAKE_PROVIDERS_MODE = originalProvidersMode;
  });

  function spawnBridge(
    mode: string,
    options: {
      maxProtocolVersion?: 1 | 2;
      mcpServers?: Array<{ name: string; command: string; args?: string[] }>;
    } = {},
  ) {
    const { socket, emitted } = createRecordingSocket();
    const sessionId = `dual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const spawner = new AcpSpawner({
      sessionId,
      cwd: tmpdir(),
      command: process.execPath,
      args: [FIXTURE_PATH, `--mode=${mode}`],
    });
    // 回退文件重写必须落在临时目录：绝不可写真实 `~/.config/opencode` 或 `~/.zag`
    const harnessRoot = mkdtempSync(join(tmpdir(), 'acp-providers-dual-'));
    const bridge = new AcpSessionBridge(
      socket,
      {
        sessionId,
        cwd: tmpdir(),
        ...options,
        harnessModelPaths: {
          configDir: join(harnessRoot, 'opencode'),
          dshHome: join(harnessRoot, 'dsh'),
          statePath: join(harnessRoot, 'state.json'),
        },
      },
      spawner,
    );
    bridges.push(bridge);
    return { bridge, emitted, sessionId };
  }

  it('negotiates v2 by default with no mismatch and exposes v2 capabilities snapshot', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
    await bridge.start();
    const init = await initPromise;

    expect(init.protocolVersion).toBe(2);
    expect(init.capabilities.protocolVersion).toBe(2);
    expect(init.capabilities.agentInfo).toEqual({ name: 'fake-v2-agent', version: '2.0.0' });
    expect(emitted.some((e) => e.event === 'acp:protocol-version-mismatch')).toBe(false);
  });

  it('falls back cleanly to v1 when agent responds protocolVersion=1 without mismatch', async () => {
    const { bridge, emitted } = spawnBridge('v1');
    const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
    await bridge.start();
    const init = await initPromise;

    expect(init.protocolVersion).toBe(1);
    expect(emitted.some((e) => e.event === 'acp:protocol-version-mismatch')).toBe(false);

    bridge.sendInput({ type: 'text', content: 'hello-v1' });
    await waitForEvent(emitted, 'acp:prompt:complete');
    expect(emitted.filter((e) => e.event === 'acp:prompt:start')).toHaveLength(1);
    expect(emitted.filter((e) => e.event === 'acp:prompt:complete')).toHaveLength(1);
  });

  it('respects ACP_MAX_PROTOCOL_VERSION=1 env override for forced v1 downgrade', async () => {
    process.env.ACP_MAX_PROTOCOL_VERSION = '1';
    const { bridge, emitted } = spawnBridge('v1');
    const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
    await bridge.start();
    const init = await initPromise;

    expect(init.protocolVersion).toBe(1);
    expect(emitted.some((e) => e.event === 'acp:protocol-version-mismatch')).toBe(false);
  });

  it('emits acp:protocol-version-mismatch only when agent returns unsupported version', async () => {
    const { bridge, emitted } = spawnBridge('mismatch');
    const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
    await bridge.start();
    await initPromise;

    const mismatch = emitted.find((e) => e.event === 'acp:protocol-version-mismatch');
    expect(mismatch).toBeDefined();
    expect(mismatch!.data).toMatchObject({ expectedVersion: 2, agentVersion: 99 });
  });

  it('handles v2 async prompt + state_update + duplicate idle idempotency', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    await bridge.start();

    bridge.sendInput({ type: 'text', content: 'duplicate-idle' });
    await waitForEvent(emitted, 'acp:prompt:complete');
    // Wait briefly to ensure second idle notification arrives and is ignored
    await new Promise((r) => setTimeout(r, 50));

    expect(emitted.filter((e) => e.event === 'acp:prompt:start')).toHaveLength(1);
    expect(emitted.filter((e) => e.event === 'acp:prompt:complete')).toHaveLength(1);
    const states = emitted
      .filter((e) => e.event === 'acp:session:state')
      .map((e) => e.data.state);
    expect(states).toEqual(['running', 'idle']);
  });

  it('drives requires_action state during v2 request_permission and queues concurrent input', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    await bridge.start();

    bridge.sendInput({ type: 'text', content: 'permission' });
    const permEvent = await waitForEvent(emitted, 'acp:permission');
    expect(permEvent.toolCall).toMatchObject({ toolCallId: 'tc-perm', kind: 'edit' });

    // Queue a second prompt while in requires_action
    bridge.sendInput({ type: 'text', content: 'queued-after-perm' });

    bridge.handlePermissionResponse(permEvent.requestId as string, {
      outcome: 'selected',
      optionId: 'allow',
    });

    // Wait for both prompts to complete
    await waitForEvent(
      emitted,
      'acp:message',
      (d) => {
        const msg = d.message as { content?: { text?: string } | Array<{ text?: string }> };
        const text = Array.isArray(msg?.content)
          ? msg.content.map((c) => c.text ?? '').join('')
          : (msg?.content?.text ?? '');
        return text.includes('echo:queued-after-perm');
      },
    );
    await waitForEvent(emitted, 'acp:prompt:complete', () => {
      return emitted.filter((e) => e.event === 'acp:prompt:complete').length === 2;
    });

    const states = emitted
      .filter((e) => e.event === 'acp:session:state')
      .map((e) => e.data.state);
    expect(states).toEqual(['running', 'requires_action', 'running', 'idle', 'running', 'idle']);
  });

  it('cancels active v2 prompt via session/cancel and transitions to idle(cancelled)', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    await bridge.start();

    bridge.sendInput({ type: 'text', content: 'slow' });
    await waitForEvent(emitted, 'acp:prompt:start');

    bridge.cancel();
    const complete = await waitForEvent(emitted, 'acp:prompt:complete');
    expect(complete.stopReason).toBe('cancelled');
  });

  it('forwards session-experience variants and silently ignores other Phase-2 / _-prefixed v2 updates', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    await bridge.start();

    bridge.sendInput({ type: 'text', content: 'unknown-updates' });
    await waitForEvent(emitted, 'acp:prompt:complete');

    const messages = emitted
      .filter((e) => e.event === 'acp:message')
      .map((e) => (e.data.message as { sessionUpdate: string }).sessionUpdate);
    // plan_removed 属会话体验增强变体（保真透传）；terminal_update/_vendor_ext 仍静默
    expect(messages).toEqual(['plan_removed', 'agent_message_chunk']);
  });

  it('forks v2 session with inherited MCP servers (session/fork mcpServers non-empty)', async () => {
    const { bridge, emitted } = spawnBridge('v2', {
      mcpServers: [{ name: 'personal-mcp', command: process.execPath, args: [] }],
    });
    const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
    await bridge.forkSession('v2-sess-1');
    const init = await initPromise;
    expect(init.acpSessionId).toBe('v2-forked-1');
    expect(emitted.some((e) => e.event === 'acp:stopped')).toBe(false);
  });

  it('T-SAGI1: 原生子会话树字节流透传 scopeSessionId（嵌套/乱序/patch/终态）', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    await bridge.start();

    bridge.sendInput({ type: 'text', content: 'subagent-tree' });
    await waitForEvent(emitted, 'acp:prompt:complete');

    const acpMessages = emitted
      .filter((e) => e.event === 'acp:message')
      .map((e) => ({
        update: (e.data.message as { sessionUpdate: string }).sessionUpdate,
        scopeSessionId: e.data.scopeSessionId,
        messageId: (e.data.message as { messageId?: string }).messageId,
        subagentId: (e.data.message as { sessionId?: string }).sessionId,
      }));

    const subagentUpdates = acpMessages.filter((m) => m.update === 'subagent_update');
    expect(subagentUpdates.length).toBeGreaterThanOrEqual(5);
    // 根 announce：通知级 sessionId = 主 ACP 会话 id，必须归一化为「无 scope = 主会话流」
    expect(subagentUpdates[0]).toMatchObject({ subagentId: 'sub-1' });
    expect(subagentUpdates[0].scopeSessionId).toBeUndefined();
    // 嵌套 announce：通知级 scope = 父会话 sub-1 / sub-2
    expect(subagentUpdates.find((m) => m.subagentId === 'sub-2')?.scopeSessionId).toBe('sub-1');
    expect(subagentUpdates.find((m) => m.subagentId === 'sub-3')?.scopeSessionId).toBe('sub-2');
    // 根节点所有 patch 都在主会话流（无 scope）
    expect(
      subagentUpdates
        .filter((m) => m.subagentId === 'sub-1')
        .every((m) => m.scopeSessionId === undefined),
    ).toBe(true);

    expect(acpMessages).toEqual(expect.arrayContaining([
      expect.objectContaining({ update: 'agent_message', scopeSessionId: 'sub-1', messageId: 'm-sub1-early' }),
      expect.objectContaining({ update: 'agent_message', scopeSessionId: 'sub-1', messageId: 'm-sub1' }),
      expect.objectContaining({ update: 'session_message', scopeSessionId: 'sub-1', messageId: 'sm-1' }),
      expect.objectContaining({ update: 'session_message_chunk', scopeSessionId: 'sub-2', messageId: 'sm-2' }),
    ]));
  });

  it('streams v2 terminal_update / terminal_output_chunk and maps terminal/cancel accept', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    await bridge.start();

    bridge.sendInput({ type: 'text', content: 'terminal-stream' });
    await waitForEvent(emitted, 'acp:prompt:complete');

    const updates = emitted.filter((e) => e.event === 'acp:terminal:update').map((e) => e.data.terminal as Record<string, unknown>);
    expect(updates[0]).toMatchObject({ terminalId: 'term-1', command: 'cargo test' });
    expect(updates.at(-1)).toMatchObject({ exitStatus: { exitCode: 0, signal: null } });

    const outputs = emitted.filter((e) => e.event === 'acp:terminal:output').map((e) => e.data as { seq: number; chunks: string[] });
    expect(outputs.length).toBeGreaterThan(0);
    expect(Buffer.concat(outputs.flatMap((o) => o.chunks.map((chunk) => Buffer.from(chunk, 'base64')))).toString('utf8'))
      .toBe('hello 世界\u001b[31mred\u001b[0m\n');

    await bridge.handleTerminalUpdate({ terminalId: 'term-2', capabilities: { cancel: {} } });
    await bridge.cancelTerminal({ sessionId: emitted[0].data.sessionId as string, terminalId: 'term-2', requestId: 'terminalcancel_test' });
    expect(emitted.some((e) => e.event === 'acp:terminal:cancel:result'
      && (e.data as { success?: boolean }).success === true)).toBe(true);
  });

  it('AcpSessionBridge.resume() in v2 does NOT replay full history', async () => {
    const { bridge, emitted } = spawnBridge('v2');
    const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
    await bridge.resume('v2-sess-1');
    const init = await initPromise;

    expect(init.acpSessionId).toBe('v2-sess-1');
    // No replayed history messages emitted on acp:message
    expect(emitted.filter((e) => e.event === 'acp:message')).toHaveLength(0);
  });

  it('AcpSyncBridge replays history via v2 session/resume(replayFrom) + replay_complete, lists and deletes sessions', async () => {
    const spawner = new AcpSpawner({
      sessionId: 'sync-v2',
      cwd: tmpdir(),
      command: process.execPath,
      args: [FIXTURE_PATH, '--mode=v2'],
    });
    const syncBridge = new AcpSyncBridge({ cwd: tmpdir() }, spawner);
    syncBridges.push(syncBridge);

    await syncBridge.connect();
    expect(syncBridge.supportsDelete()).toBe(true);

    const list = await syncBridge.listSessions(tmpdir());
    expect(list.sessions).toHaveLength(1);
    expect(list.sessions[0].sessionId).toBe('v2-sess-1');

    const loaded = await syncBridge.loadSession('v2-sess-1', tmpdir());
    expect(loaded.updates.length).toBeGreaterThanOrEqual(1);
    expect(loaded.updates[0].update).toMatchObject({
      sessionUpdate: 'agent_message',
      messageId: 'hist-1',
      content: [{ type: 'text', text: 'replayed-history' }],
    });

    await syncBridge.deleteSession('v2-sess-1');
    await syncBridge.disconnect('v2-sess-1');
  });

  it('AcpSyncBridge.loadSession rejects on timeout or unexpected process exit', async () => {
    const hangSpawner = new AcpSpawner({
      sessionId: 'sync-hang',
      cwd: tmpdir(),
      command: process.execPath,
      args: [FIXTURE_PATH, '--mode=hang-resume'],
    });
    const hangBridge = new AcpSyncBridge({ cwd: tmpdir() }, hangSpawner);
    syncBridges.push(hangBridge);
    await hangBridge.connect();
    await expect(hangBridge.loadSession('v2-sess-1', tmpdir(), 80)).rejects.toThrow(
      'ACP load-session timed out after 80ms',
    );

    const exitSpawner = new AcpSpawner({
      sessionId: 'sync-exit',
      cwd: tmpdir(),
      command: process.execPath,
      args: [FIXTURE_PATH, '--mode=exit-resume'],
    });
    const exitBridge = new AcpSyncBridge({ cwd: tmpdir() }, exitSpawner);
    syncBridges.push(exitBridge);
    await exitBridge.connect();
    await expect(exitBridge.loadSession('v2-sess-1', tmpdir(), 5000)).rejects.toThrow(
      /ACP process exited unexpectedly|ACP connection closed/,
    );
  });

  describe('providers/* 注入决策树（T-PRVI1~4）', () => {
    const providersSpec = {
      version: 1,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      gateway: { baseUrl: 'http://gw/v1', dialect: 'openai-completions' },
      token: { type: 'api_key', value: 'zag_sk_integration' },
      entries: [
        {
          id: 'zag',
          name: 'Agent Gear',
          api: 'openai-completions',
          url: 'http://gw/v1',
          auth: { type: 'api_key', value: 'zag_sk_integration' },
          models: [{ id: 'kimi-k2', contextLength: 262144 }],
          enabled: true,
        },
      ],
    } as never;

    it('T-PRVI1: 能力命中 + 主机灰度开启 → providers/set 注入成功（protocol）', async () => {
      process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
      const { bridge } = spawnBridge('v2', {
        providersSync: { enabled: true, spec: providersSpec },
      } as never);
      const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
      void bridge.start();
      const init = await initPromise;
      expect(init.providersInjected).toBe(true);
      expect(init.providerAccessMode).toBe('protocol');
    });

    it('T-PRVI2: 主机灰度关闭 → 不注入（file-sync）', async () => {
      delete process.env.ZAG_ACP_PROVIDERS_SYNC;
      const { bridge } = spawnBridge('v2', { providersSync: { enabled: true, spec: providersSpec } } as never);
      const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
      void bridge.start();
      const init = await initPromise;
      expect(init.providersInjected).toBe(false);
      expect(init.providerAccessMode).toBe('file-sync');
    });

    it('T-PRVI3: Agent 拒绝注入 → fallback（会话仍可用）', async () => {
      process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
      process.env.FAKE_PROVIDERS_MODE = 'reject';
      const { bridge } = spawnBridge('v2', { providersSync: { enabled: true, spec: providersSpec } } as never);
      const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
      void bridge.start();
      const init = await initPromise;
      expect(init.providersInjected).toBe(false);
      expect(init.providerAccessMode).toBe('fallback');
    });

    it('T-PRVI4: Agent 挂起 → 500ms 注入预算超时 fallback，不阻断初始化', async () => {
      process.env.ZAG_ACP_PROVIDERS_SYNC = 'on';
      process.env.FAKE_PROVIDERS_MODE = 'timeout';
      const { bridge } = spawnBridge('v2', { providersSync: { enabled: true, spec: providersSpec } } as never);
      const started = Date.now();
      const initPromise = new Promise<AcpInitializedPayload>((r) => bridge.once('acp:initialized', r));
      void bridge.start();
      const init = await initPromise;
      expect(init.providerAccessMode).toBe('fallback');
      expect(Date.now() - started).toBeLessThan(5000);
    });
  });
});
