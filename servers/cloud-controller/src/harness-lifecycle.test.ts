import { describe, it, expect } from 'vitest';
import { harnessTerminalStatus } from './index.js';
import { buildEventId } from './services/callback-delivery.js';

describe('harness lifecycle helpers', () => {
  it('maps exited/destroying to stopped and failed to failed', () => {
    expect(harnessTerminalStatus('exited')).toBe('stopped');
    expect(harnessTerminalStatus('destroying')).toBe('stopped');
    expect(harnessTerminalStatus('failed')).toBe('failed');
  });

  it('C-1: maps exited + mustFailure to failed (required init failure keeps its reason)', () => {
    // 必须工作负载失败经 forceDestroy 收口为 exited，mustFailure 标记不得丢失失败语义。
    expect(harnessTerminalStatus('exited', true)).toBe('failed');
    expect(harnessTerminalStatus('destroying', true)).toBe('failed');
    // 正常 exited（主动停止/TTL）仍为 stopped。
    expect(harnessTerminalStatus('exited', false)).toBe('stopped');
    expect(harnessTerminalStatus('failed', false)).toBe('failed');
  });

  it('builds lifecycle outbox event ids deterministically', () => {
    expect(buildEventId('cloud-host.ready', 'host-1', 'container-1')).toBe(
      'cloud-host.ready:host-1:container-1',
    );
    expect(buildEventId('cloud-host.terminal', 'host-1', 'container-1')).toBe(
      'cloud-host.terminal:host-1:container-1',
    );
    expect(buildEventId('billing.revoke-by-host', 'host-1', 'container-1')).toBe(
      'billing.revoke-by-host:host-1:container-1',
    );
  });
});
