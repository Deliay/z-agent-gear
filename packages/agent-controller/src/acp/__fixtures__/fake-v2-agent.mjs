#!/usr/bin/env node
import * as readline from 'node:readline';
import { tmpdir } from 'node:os';

const modeArg = process.argv.find((a) => a.startsWith('--mode='));
const mode = modeArg ? modeArg.slice('--mode='.length) : 'v2';

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const providersMode = process.env.FAKE_PROVIDERS_MODE ?? 'ok';
const forkMode = process.env.FAKE_FORK_MODE ?? 'ok';
const setTitleMode = process.env.FAKE_SET_TITLE_MODE ?? 'ok';
const configuredProviders = new Map();

let nextReqId = 1;
const pendingClientRequests = new Map();
let activeSlowTimer = null;

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function notifyUpdate(sessionId, update) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update },
  });
}

function requestClient(method, params) {
  const id = nextReqId++;
  return new Promise((resolve, reject) => {
    pendingClientRequests.set(id, { resolve, reject });
    send({ jsonrpc: '2.0', id, method, params });
  });
}

rl.on('line', async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  // Handle response to agent->client requests (e.g. requestPermission)
  if (!('method' in msg) && 'id' in msg) {
    const pending = pendingClientRequests.get(msg.id);
    if (pending) {
      pendingClientRequests.delete(msg.id);
      if (msg.error) pending.reject(new Error(msg.error.message ?? 'client error'));
      else pending.resolve(msg.result);
    }
    return;
  }

  const { id, method, params } = msg;

  if (method === 'initialize') {
    if (mode === 'v1') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 1,
          agentInfo: { name: 'fake-v1-agent', version: '1.0.0' },
          agentCapabilities: {
            loadSession: true,
            sessionCapabilities: { resume: {}, delete: {}, fork: {}, title: {}, systemPrompt: {} },
          },
          authMethods: [],
        },
      });
      return;
    }
    if (mode === 'mismatch') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: 99,
          agentInfo: { name: 'future-agent', version: '9.0.0' },
          agentCapabilities: {},
          authMethods: [],
        },
      });
      return;
    }
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: 2,
        info: { name: 'fake-v2-agent', version: '2.0.0' },
        capabilities: {
          session: {
            prompt: { image: true },
            delete: {},
            additionalDirectories: {},
            fork: {},
            title: {},
            systemPrompt: {},
          },
          providers: {},
        },
        authMethods: [],
      },
    });
    return;
  }

  if (method === 'providers/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        providers: [...configuredProviders.entries()].map(([providerId, entry]) => ({
          providerId,
          supported: [entry.apiType ?? 'openai'],
          required: false,
          current: { apiType: entry.apiType ?? 'openai', baseUrl: entry.baseUrl ?? '' },
        })),
      },
    });
    return;
  }

  if (method === 'providers/set') {
    if (providersMode === 'timeout') return; // 不应答：用于 15s ack 超时用例
    if (providersMode === 'reject') {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'providers rejected' } });
      return;
    }
    configuredProviders.set(params.providerId, {
      apiType: params.apiType,
      baseUrl: params.baseUrl,
      headers: params.headers ?? {},
      meta: params._meta ?? null,
    });
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'providers/disable') {
    configuredProviders.delete(params.providerId);
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'terminal/cancel') {
    // 终端取消：terminalId 含 reject 时按 -32602 拒绝；否则接受（接受 ≠ 进程已停）。
    if (typeof params?.terminalId === 'string' && params.terminalId.includes('reject')) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'terminal not cancellable' } });
      return;
    }
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessionId: 'v2-sess-1',
        configOptions: [
          {
            configId: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'gpt-5',
            options: [{ value: 'gpt-5', name: 'GPT-5' }],
          },
        ],
      },
    });
    return;
  }

  if (method === 'session/fork') {
    if (forkMode === 'timeout') return;
    if (forkMode === 'reject') {
      send({ jsonrpc: '2.0', id, error: { code: -32002, message: 'source session not found' } });
      return;
    }
    // 断言 mcpServers 非空：分叉必须继承 MCP 装配（空数组即拒绝，防回归）
    if (!Array.isArray(params?.mcpServers) || params.mcpServers.length === 0) {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'mcpServers must be inherited for fork' } });
      return;
    }
    send({ jsonrpc: '2.0', id, result: { sessionId: 'v2-forked-1', configOptions: [] } });
    return;
  }

  if (method === 'session/set_title') {
    if (setTitleMode === 'timeout') return;
    if (setTitleMode === 'reject') {
      send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'invalid title' } });
      return;
    }
    const requested = typeof params?.title === 'string' ? params.title : '';
    const stored = setTitleMode === 'normalize' ? requested.trim().toUpperCase() : requested.trim();
    send({ jsonrpc: '2.0', id, result: { title: stored } });
    return;
  }

  if (method === 'session/resume') {
    if (mode === 'hang-resume') return;
    if (mode === 'exit-resume') {
      process.exit(1);
    }
    const sid = params?.sessionId ?? 'v2-sess-1';
    if (params?.replayFrom) {
      notifyUpdate(sid, {
        sessionUpdate: 'agent_message',
        messageId: 'hist-1',
        content: [{ type: 'text', text: 'replayed-history' }],
      });
      notifyUpdate(sid, { sessionUpdate: 'replay_complete' });
    }
    notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
    send({ jsonrpc: '2.0', id, result: { configOptions: [] } });
    return;
  }

  if (method === 'session/list') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        sessions: [
          {
            sessionId: 'v2-sess-1',
            title: 'V2 Session',
            cwd: params?.cwd ?? '/tmp',
            updatedAt: '2026-12-01T00:00:00Z',
          },
        ],
        nextCursor: null,
      },
    });
    return;
  }

  if (method === 'session/delete' || method === 'session/close') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }

  if (method === 'session/cancel') {
    if (activeSlowTimer) {
      clearTimeout(activeSlowTimer);
      activeSlowTimer = null;
      notifyUpdate(params?.sessionId ?? 'v2-sess-1', {
        sessionUpdate: 'state_update',
        state: 'idle',
        stopReason: 'cancelled',
      });
    }
    return;
  }

  if (method === 'session/prompt') {
    const sid = params?.sessionId ?? 'v2-sess-1';
    const text = params?.prompt?.[0]?.text ?? '';

    if (mode === 'v1') {
      notifyUpdate(sid, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'v1-m1',
        content: { type: 'text', text: `v1:${text}` },
      });
      send({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
      return;
    }

    // Async v2 response
    send({ jsonrpc: '2.0', id, result: { messageId: `user-${Date.now()}` } });

    if (text.includes('duplicate-idle')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, {
        sessionUpdate: 'agent_message',
        messageId: 'm-dup',
        content: [{ type: 'text', text: 'ok' }],
      });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    if (text.includes('permission')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'requires_action' });
      await requestClient('session/request_permission', {
        sessionId: sid,
        title: 'Edit file',
        subject: { type: 'tool_call', toolCall: { toolCallId: 'tc-perm', kind: 'edit' } },
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, {
        sessionUpdate: 'agent_message',
        messageId: 'm-perm',
        content: [{ type: 'text', text: 'after-perm' }],
      });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    if (text.includes('slow')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      activeSlowTimer = setTimeout(() => {
        activeSlowTimer = null;
        notifyUpdate(sid, {
          sessionUpdate: 'agent_message',
          messageId: 'm-slow',
          content: [{ type: 'text', text: 'slow-done' }],
        });
        notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      }, 250);
      return;
    }

    if (text.includes('plan-multi')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, {
        sessionUpdate: 'plan_update',
        plan: {
          type: 'items',
          planId: 'plan-a',
          entries: [{ content: '实现后端', priority: 'high', status: 'in_progress' }],
        },
      });
      notifyUpdate(sid, {
        sessionUpdate: 'plan_update',
        plan: { type: 'markdown', planId: 'plan-b', content: '# Plan B', path: '/tmp/plan-b.md' },
      });
      notifyUpdate(sid, { sessionUpdate: 'plan_removed', planId: 'plan-a' });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    if (text.includes('compaction')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'in_progress' });
      notifyUpdate(sid, {
        sessionUpdate: 'compaction_summary_chunk',
        compactionId: 'cmp-1',
        content: { type: 'text', text: 'summary-part-1' },
      });
      notifyUpdate(sid, {
        sessionUpdate: 'compaction_summary_chunk',
        compactionId: 'cmp-1',
        content: { type: 'text', text: '-part-2' },
      });
      notifyUpdate(sid, { sessionUpdate: 'compaction_update', compactionId: 'cmp-1', status: 'completed' });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    if (text.includes('notice')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, { sessionUpdate: 'notice', severity: 'info', title: 'Info', description: 'hello' });
      notifyUpdate(sid, { sessionUpdate: 'notice', severity: 'warning', title: 'Warning' });
      notifyUpdate(sid, { sessionUpdate: 'notice', severity: 'weird', title: 'Unknown' });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    if (text.includes('unknown-updates')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, {
        sessionUpdate: 'terminal_update',
        terminalId: 't1',
        command: 'echo t1',
        cwd: '/tmp',
        capabilities: { cancel: {} },
      });
      notifyUpdate(sid, { sessionUpdate: 'plan_removed', planId: 'p1' });
      notifyUpdate(sid, { sessionUpdate: '_vendor_ext', custom: true });
      notifyUpdate(sid, {
        sessionUpdate: 'agent_message_chunk',
        messageId: 'm-vis',
        content: { type: 'text', text: 'visible' },
      });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    if (text.includes('terminal-stream')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      notifyUpdate(sid, {
        sessionUpdate: 'terminal_update',
        terminalId: 'term-1',
        command: 'cargo test',
        cwd: '/workspace/project',
        size: { cols: 120, rows: 40 },
        capabilities: { cancel: {} },
      });
      // 切断 UTF-8 码点（'世界' 的字节被拆成两块）与 ANSI 转义序列，验证逐块保真。
      const world = Buffer.from('世界', 'utf8');
      notifyUpdate(sid, {
        sessionUpdate: 'terminal_output_chunk',
        terminalId: 'term-1',
        data: Buffer.concat([Buffer.from('hello '), world.subarray(0, 2)]).toString('base64'),
      });
      notifyUpdate(sid, {
        sessionUpdate: 'terminal_output_chunk',
        terminalId: 'term-1',
        data: Buffer.concat([world.subarray(2), Buffer.from('\u001b[31mred\u001b[0m\n')]).toString('base64'),
      });
      notifyUpdate(sid, {
        sessionUpdate: 'terminal_update',
        terminalId: 'term-1',
        exitStatus: { exitCode: 0, signal: null },
        capabilities: null,
      });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    // 原生子会话树：嵌套 announce（sub-1→sub-2→sub-3）、乱序消息（先于 announce）、
    // patch 三态（缺省/null/替换）与终态收敛。通知级 sessionId = 父会话作用域。
    if (text.includes('subagent-tree')) {
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
      // 乱序：sub-1 的消息先于 sub-1 announce（controller-api 建占位）
      notifyUpdate('sub-1', {
        sessionUpdate: 'agent_message',
        messageId: 'm-sub1-early',
        content: [{ type: 'text', text: 'early-sub-1' }],
      });
      notifyUpdate(sid, {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-1',
        title: '子会话 1',
        description: 'desc 1',
        capabilities: { cancel: true },
        state: { state: 'running' },
        cwd: tmpdir(),
        _meta: { toolCallId: 'tc-sub-1' },
      });
      notifyUpdate('sub-1', {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-2',
        title: '子会话 2',
        state: { state: 'requires_action' },
      });
      notifyUpdate('sub-2', {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-3',
        title: '子会话 3',
        state: { state: 'running' },
      });
      // patch：缺省（不变）/ null（清除）/ 替换
      notifyUpdate(sid, {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-1',
        title: null,
      });
      notifyUpdate(sid, {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-1',
        description: 'desc 1 patched',
      });
      notifyUpdate('sub-1', {
        sessionUpdate: 'agent_message',
        messageId: 'm-sub1',
        content: [{ type: 'text', text: 'from-sub-1' }],
      });
      notifyUpdate('sub-1', {
        sessionUpdate: 'session_message',
        messageId: 'sm-1',
        senderSessionId: 'sub-2',
        recipientSessionId: 'sub-1',
        content: [{ type: 'text', text: 'report-to-parent' }],
      });
      notifyUpdate('sub-2', {
        sessionUpdate: 'session_message_chunk',
        messageId: 'sm-2',
        content: { type: 'text', text: 'chunk' },
      });
      // 终态收敛 + 同态幂等
      notifyUpdate('sub-1', {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-2',
        state: { state: 'idle', stopReason: 'end_turn' },
      });
      notifyUpdate('sub-1', {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-2',
        state: { state: 'idle', stopReason: 'end_turn' },
      });
      notifyUpdate(sid, {
        sessionUpdate: 'subagent_update',
        sessionId: 'sub-1',
        state: { state: 'idle', stopReason: 'end_turn' },
      });
      notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
      return;
    }

    notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'running' });
    notifyUpdate(sid, {
      sessionUpdate: 'agent_message',
      messageId: `m-${Date.now()}`,
      content: [{ type: 'text', text: `echo:${text}` }],
    });
    notifyUpdate(sid, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' });
    return;
  }

  if (id !== undefined) {
    send({ jsonrpc: '2.0', id, result: {} });
  }
});
