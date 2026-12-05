import { describe, it, expect, beforeEach, vi } from 'vitest';

const state = {
  sessions: [] as Array<Record<string, unknown>>,
  concurrent: 0,
  maxConcurrent: 0,
  specCalls: 0,
  published: [] as Array<Record<string, unknown>>,
  buildDelayMs: 0,
  onFind: undefined as undefined | (() => void),
};

vi.mock('../models/session.js', () => ({
  Session: {
    find: () => {
      state.onFind?.();
      return {
        select: () => ({
          lean: async () => state.sessions,
        }),
      };
    },
  },
}));

vi.mock('../middleware/publish.js', () => ({
  publish: async (_channel: string, payload: Record<string, unknown>) => {
    state.published.push(payload);
  },
}));

vi.mock('./gateway-provider-assembly.js', () => ({
  TokenMintFailedError: class TokenMintFailedError extends Error {},
  gatewayProviderAssemblyService: {
    buildSpec: async ({ sessionId }: { sessionId: string }) => {
      state.specCalls += 1;
      state.concurrent += 1;
      state.maxConcurrent = Math.max(state.maxConcurrent, state.concurrent);
      if (state.buildDelayMs) await new Promise((r) => setTimeout(r, state.buildDelayMs));
      state.concurrent -= 1;
      return {
        version: 1,
        entries: [{ id: 'zag' }],
        sessionId,
      };
    },
  },
}));

import { config } from '../config/index.js';
import {
  providersSyncPlatformEnabled,
  sessionSupportsProviders,
  syncProvidersForActiveSessions,
  syncProvidersForAllRunning,
} from './providers-sync-push.js';
import { getWorkspaceContext, runWithWorkspace } from './workspace-context.js';

function supportedSession(id: string) {
  return {
    _id: id,
    userId: 'u1',
    tenantId: 't1',
    workspaceId: 'w1',
    controllerId: 'c1',
    agentCapabilities: {
      features: [{ id: 'providers.manage', status: 'supported' }],
    },
  };
}

function unsupportedSession(id: string) {
  return {
    ...supportedSession(id),
    agentCapabilities: {
      features: [{ id: 'providers.manage', status: 'unsupported' }],
    },
  };
}

describe('providers/* 动态同步扇出（T-PRVPUSH）', () => {
  beforeEach(() => {
    state.sessions = [];
    state.concurrent = 0;
    state.maxConcurrent = 0;
    state.specCalls = 0;
    state.published = [];
    state.buildDelayMs = 0;
    state.onFind = undefined;
    config.providersSyncEnabled = false;
  });

  it('T-PRVPUSH1: 平台开关关闭时完全不下发（一键止损，P0-1）', async () => {
    state.sessions = [supportedSession('s1')];
    expect(providersSyncPlatformEnabled()).toBe(false);
    await syncProvidersForActiveSessions('t1');
    await syncProvidersForAllRunning();
    expect(state.specCalls).toBe(0);
    expect(state.published).toHaveLength(0);
  });

  it('T-PRVPUSH2: 开启后仅对 providers.manage=supported 的会话下发', async () => {
    config.providersSyncEnabled = true;
    state.sessions = [supportedSession('s1'), unsupportedSession('s2')];
    await syncProvidersForActiveSessions('t1');
    expect(state.published).toHaveLength(1);
    expect(state.published[0]).toMatchObject({
      type: 'acp:providers:sync',
      sessionId: 's1',
      controllerId: 'c1',
      providersSync: { enabled: true },
    });
    expect(String(state.published[0].requestId)).toMatch(/^prov_/);
  });

  it('T-PRVPUSH3: 同一会话并发同步串行化并合并，不交错铸造 Token', async () => {
    config.providersSyncEnabled = true;
    state.sessions = [supportedSession('s1')];
    state.buildDelayMs = 10;
    await Promise.all([
      syncProvidersForActiveSessions('t1'),
      syncProvidersForActiveSessions('t1'),
      syncProvidersForActiveSessions('t1'),
    ]);
    // 在途期间重复触发合并为「结束后再跑一轮」：至少两次，且绝不并发
    expect(state.specCalls).toBeGreaterThanOrEqual(2);
    expect(state.maxConcurrent).toBe(1);
    expect(state.published.length).toBe(state.specCalls);
  });

  it('T-PRVPUSH5: 带 ALS 工作区上下文调用时仍按租户全量查询（不被 applyWorkspaceScope 收窄，P1-A）', async () => {
    config.providersSyncEnabled = true;
    state.sessions = [supportedSession('s1')];
    const contexts: Array<ReturnType<typeof getWorkspaceContext>> = [];
    state.onFind = () => contexts.push(getWorkspaceContext());
    const context = {
      id: 'ws-current',
      tenantId: 't1',
      type: 'normal' as const,
      role: 'admin' as const,
      readOnly: false,
      globalWorkspaceId: 'ws-global',
    };

    await runWithWorkspace(context, async () => {
      expect(getWorkspaceContext()).toEqual(context);
      await syncProvidersForActiveSessions('t1');
    });

    // 查询执行时必须显式清空上下文；否则 Mongoose 插件会追加 workspaceId 过滤
    expect(contexts).toEqual([undefined]);
    expect(state.published).toHaveLength(1);
  });

  it('T-PRVPUSH4: 全局同步 single-flight（并发触发合并为一轮 + 一次补跑）', async () => {
    config.providersSyncEnabled = true;
    state.sessions = [supportedSession('s1')];
    state.buildDelayMs = 5;
    await Promise.all([syncProvidersForAllRunning(), syncProvidersForAllRunning()]);
    expect(state.maxConcurrent).toBe(1);
    expect(state.specCalls).toBe(2);
  });

  it('sessionSupportsProviders 仅识别 supported 快照', () => {
    expect(sessionSupportsProviders(supportedSession('x'))).toBe(true);
    expect(sessionSupportsProviders(unsupportedSession('x'))).toBe(false);
    expect(sessionSupportsProviders({})).toBe(false);
  });
});
