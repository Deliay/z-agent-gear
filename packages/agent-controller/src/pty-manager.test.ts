import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  PtyManager,
  killProcessTree,
  clampPtySize,
  type PtyModule,
  type PtyProcess,
  type PtySink,
} from './pty-manager.js';
import { createTestLogger } from './observability/testing.js';

interface FakePty extends PtyProcess {
  dataListeners: Array<(data: string) => void>;
  exitListeners: Array<(event: { exitCode: number; signal?: number | string }) => void>;
  written: string[];
  resized: Array<{ cols: number; rows: number }>;
  killed: boolean;
  emitData(data: string): void;
  emitExit(exitCode: number, signal?: number | string): void;
}

function createFakePty(pid = 1000): FakePty {
  const dataListeners: Array<(data: string) => void> = [];
  const exitListeners: Array<(event: { exitCode: number; signal?: number | string }) => void> = [];
  const written: string[] = [];
  const resized: Array<{ cols: number; rows: number }> = [];
  const fake: FakePty = {
    pid,
    dataListeners,
    exitListeners,
    written,
    resized,
    killed: false,
    onData: vi.fn((cb: (data: string) => void) => dataListeners.push(cb)),
    onExit: vi.fn((cb: (event: { exitCode: number; signal?: number | string }) => void) => exitListeners.push(cb)),
    write: vi.fn((data: string) => { written.push(data); }),
    resize: vi.fn((cols: number, rows: number) => { resized.push({ cols, rows }); }),
    kill: vi.fn(() => { fake.killed = true; }),
    emitData(data: string) {
      for (const cb of dataListeners) cb(data);
    },
    emitExit(exitCode: number, signal?: number | string) {
      for (const cb of exitListeners) cb({ exitCode, signal });
    },
  };
  return fake;
}

function createSink() {
  return {
    started: vi.fn(),
    data: vi.fn(),
    exit: vi.fn(),
    error: vi.fn(),
  } satisfies PtySink;
}

function createHarness(overrides: Partial<ConstructorParameters<typeof PtyManager>[0]> = {}) {
  const process = createFakePty();
  const module: PtyModule = {
    spawn: vi.fn(() => process),
  };
  const killTree = vi.fn();
  const cwdExists = vi.fn(async () => true);
  const manager = new PtyManager({
    loadPty: vi.fn(async () => module),
    killTree,
    cwdExists,
    idleTimeoutMs: 30 * 60 * 1000,
    idleSweepIntervalMs: 1000,
    ...overrides,
  });
  return { manager, process, module, killTree, cwdExists };
}

const OPEN = {
  ptyId: 'sess-1:pty-1',
  sessionId: 'sess-1',
  cwd: '/repo/.worktrees/feat',
  cols: 120,
  rows: 40,
};

describe('PtyManager（T-PTYH）', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('T-PTYH1: node-pty 探测失败 → ptyAvailable=false 且开终端 PTY_UNAVAILABLE（不阻塞）', async () => {
    const manager = new PtyManager({
      loadPty: vi.fn(async () => {
        throw new Error('Cannot find module node-pty');
      }),
    });
    await expect(manager.probeAvailability()).resolves.toBe(false);
    expect(manager.isAvailable()).toBe(false);
    const sink = createSink();
    await expect(manager.open(OPEN, sink)).resolves.toBe(false);
    expect(sink.error).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: OPEN.ptyId, code: 'PTY_UNAVAILABLE' }),
    );
  });

  it('T-PTYH1b: 探测成功缓存且 register 值稳定', async () => {
    const loadPty = vi.fn(async () => ({ spawn: vi.fn() }));
    const manager = new PtyManager({ loadPty });
    await expect(manager.probeAvailability()).resolves.toBe(true);
    await expect(manager.probeAvailability()).resolves.toBe(true);
    expect(loadPty).toHaveBeenCalledTimes(1);
  });

  it('T-PTYH2: 使用平台锁定 cwd 拉起登录 Shell 并回 started', async () => {
    const { manager, module, process } = createHarness();
    await manager.probeAvailability();
    const sink = createSink();
    await expect(manager.open(OPEN, sink)).resolves.toBe(true);
    expect(module.spawn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Array),
      expect.objectContaining({
        cwd: OPEN.cwd,
        cols: 120,
        rows: 40,
        name: 'xterm-256color',
      }),
    );
    expect(sink.started).toHaveBeenCalledWith({
      ptyId: OPEN.ptyId,
      shell: expect.any(String),
      cwd: OPEN.cwd,
      cols: 120,
      rows: 40,
    });
    expect(process.onData).toHaveBeenCalled();
    expect(process.onExit).toHaveBeenCalled();
  });

  it('T-PTYH2b: cwd 不存在 → SPAWN_FAILED 且不拉起进程', async () => {
    const cwdExists = vi.fn(async () => false);
    const { manager, module } = createHarness({ cwdExists });
    await manager.probeAvailability();
    const sink = createSink();
    await expect(manager.open(OPEN, sink)).resolves.toBe(false);
    expect(module.spawn).not.toHaveBeenCalled();
    expect(sink.error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SPAWN_FAILED' }),
    );
  });

  it('T-PTYH3: 单会话 >2 PTY_LIMIT_SESSION；单控制器 >8 PTY_LIMIT_CONTROLLER；关闭释放名额', async () => {
    const existing: FakePty[] = [];
    let pid = 2000;
    const module: PtyModule = {
      spawn: vi.fn(() => {
        const process = createFakePty(pid++);
        existing.push(process);
        return process;
      }),
    };
    const manager = new PtyManager({
      loadPty: vi.fn(async () => module),
      killTree: vi.fn(),
      cwdExists: vi.fn(async () => true),
    });
    await manager.probeAvailability();

    const sink = createSink();
    await manager.open({ ...OPEN, ptyId: 'p1' }, sink);
    await manager.open({ ...OPEN, ptyId: 'p2' }, sink);
    await expect(manager.open({ ...OPEN, ptyId: 'p3' }, sink)).resolves.toBe(false);
    expect(sink.error).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 'PTY_LIMIT_SESSION' }),
    );

    for (let i = 0; i < 6; i++) {
      await manager.open({ ...OPEN, sessionId: `other-${i}`, ptyId: `other-${i}` }, sink);
    }
    await expect(
      manager.open({ ...OPEN, sessionId: 'controller-9', ptyId: 'controller-9' }, sink),
    ).resolves.toBe(false);
    expect(sink.error).toHaveBeenLastCalledWith(
      expect.objectContaining({ code: 'PTY_LIMIT_CONTROLLER' }),
    );

    manager.close('p1');
    await expect(manager.open({ ...OPEN, ptyId: 'p4' }, sink)).resolves.toBe(true);
  });

  it('T-PTYH4: 30 分钟无输入 → idle_timeout 退出并回收；有输入重置计时', async () => {
    const { manager, process, killTree } = createHarness();
    await manager.probeAvailability();
    const sink = createSink();
    await manager.open(OPEN, sink);

    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(sink.exit).not.toHaveBeenCalled();

    manager.write(OPEN.ptyId, Buffer.from('x').toString('base64'));
    expect(process.written).toEqual(['x']);

    vi.advanceTimersByTime(29 * 60 * 1000);
    expect(sink.exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2 * 60 * 1000);

    expect(sink.exit).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: OPEN.ptyId, reason: 'idle_timeout' }),
    );
    expect(killTree).toHaveBeenCalledWith(process.pid);
  });

  it('T-PTYH6: resize 钳制 5..500 / 5..300；输出高水位溢出 OUTPUT_DROPPED 不无界堆积', async () => {
    const { manager, process } = createHarness({ outputHighWaterBytes: 1024 });
    await manager.probeAvailability();
    const sink = createSink();
    await manager.open(OPEN, sink);

    manager.resize(OPEN.ptyId, 5000, 0);
    expect(process.resized).toContainEqual({ cols: 500, rows: 5 });
    manager.resize(OPEN.ptyId, 3, 400);
    expect(process.resized).toContainEqual({ cols: 5, rows: 300 });

    // 同一 tick 连续输出 3KB（高水位 1KB）→ 超出后丢弃并仅上报一次 OUTPUT_DROPPED
    process.emitData('a'.repeat(1000));
    process.emitData('b'.repeat(1000));
    process.emitData('c'.repeat(1000));
    expect(sink.data).toHaveBeenCalledTimes(1);
    expect(sink.error).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: OPEN.ptyId, code: 'OUTPUT_DROPPED' }),
    );

    // 微任务后水位回落，后续输出恢复
    await Promise.resolve();
    process.emitData('d'.repeat(100));
    expect(sink.data).toHaveBeenCalledTimes(2);
  });

  it('T-PTYH7: close/closeAll 统一进程树回收并上报 exit', async () => {
    const { manager, process, killTree } = createHarness();
    await manager.probeAvailability();
    const sink = createSink();
    await manager.open(OPEN, sink);

    manager.close(OPEN.ptyId);
    expect(killTree).toHaveBeenCalledWith(process.pid);
    expect(sink.exit).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: OPEN.ptyId, exitCode: null, signal: null }),
    );

    const sink2 = createSink();
    await manager.open({ ...OPEN, ptyId: 'p2' }, sink2);
    manager.closeAll('socket_disconnected');
    expect(sink2.exit).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: 'p2', reason: 'socket_disconnected' }),
    );
  });

  it('T-PTYH8: 自然退出上报 exitCode/signal 并释放配额', async () => {
    const { manager, process } = createHarness();
    await manager.probeAvailability();
    const sink = createSink();
    await manager.open(OPEN, sink);

    process.emitExit(130, 'SIGINT');
    expect(sink.exit).toHaveBeenCalledWith(
      expect.objectContaining({ ptyId: OPEN.ptyId, exitCode: 130, signal: 'SIGINT' }),
    );
    await expect(manager.open({ ...OPEN, ptyId: 'p2' }, sink)).resolves.toBe(true);
  });
});

describe('killProcessTree（T-PTYH5）', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('POSIX 进程组 SIGTERM → 5s 存活探测 → SIGKILL', () => {
    vi.useFakeTimers();
    const processKill = vi.fn();
    const alive = vi.fn(() => true);
    killProcessTree(4321, {
      platform: 'linux',
      processKill,
      isProcessAlive: alive,
      setTimer: setTimeout,
    });
    expect(processKill).toHaveBeenCalledWith(-4321, 'SIGTERM');
    vi.advanceTimersByTime(5000);
    expect(processKill).toHaveBeenCalledWith(-4321, 'SIGKILL');
  });

  it('POSIX 进程已退出时不再 SIGKILL', () => {
    vi.useFakeTimers();
    const processKill = vi.fn();
    killProcessTree(4321, {
      platform: 'darwin',
      processKill,
      isProcessAlive: () => false,
      setTimer: setTimeout,
    });
    vi.advanceTimersByTime(5000);
    expect(processKill).toHaveBeenCalledTimes(1);
  });

  it('win32 复用 taskkill /T /F，失败时 process.kill 兜底', () => {
    const taskkill = vi.fn(() => {
      throw new Error('taskkill failed');
    });
    const processKill = vi.fn();
    killProcessTree(4321, { platform: 'win32', taskkill, processKill });
    expect(taskkill).toHaveBeenCalledWith(4321);
    expect(processKill).toHaveBeenCalledWith(4321, 'SIGKILL');
  });
});

describe('clampPtySize', () => {
  it('越界钳制与正常值透传', () => {
    expect(clampPtySize(5000, 0)).toEqual({ cols: 500, rows: 5 });
    expect(clampPtySize(3, 400)).toEqual({ cols: 5, rows: 300 });
    expect(clampPtySize(120, 40)).toEqual({ cols: 120, rows: 40 });
    expect(clampPtySize(Number.NaN, Number.NaN)).toEqual({ cols: 80, rows: 24 });
  });
});
