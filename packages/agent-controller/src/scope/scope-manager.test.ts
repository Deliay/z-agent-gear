import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { ScopeManager } from './scope-manager.js';
import { ScopeMetadataStore } from './metadata.js';
import { ScopeError } from './errors.js';
import type { CgroupV2 } from './cgroup.js';
import type { ScopeDockerProxyController } from './docker-proxy.js';

const SCOPE = 'a'.repeat(24);
const SCOPE_B = 'b'.repeat(24);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempRoot(): Promise<string> {
  await mkdir('/tmp/opencode', { recursive: true });
  const dir = await mkdtemp(join('/tmp/opencode', 'scope-manager-'));
  dirs.push(dir);
  return join(dir, 'workflow-scopes');
}

function createHarness(options: {
  root?: string;
  cgroupAvailable?: boolean;
  cleanup?: () => Promise<{ containersRemoved: number; networksRemoved: number; volumesRemoved: number; errors: string[] }>;
  proxyStart?: (scopeId: string) => Promise<{ enabled: boolean; socketPath: string; pid?: number }>;
} = {}) {
  const existing = new Set<string>();
  let cgroupAvailable = options.cgroupAvailable !== false;
  const cgroup = {
    probe: vi.fn(async () => cgroupAvailable),
    create: vi.fn(async (scopeId: string) => {
      existing.add(scopeId);
      return `/sys/fs/cgroup/zag-scope-${scopeId}`;
    }),
    exists: vi.fn(async (scopeId: string) => existing.has(scopeId)),
    kill: vi.fn(async (scopeId: string) => {
      existing.delete(scopeId);
    }),
    remove: vi.fn(async (scopeId: string) => {
      existing.delete(scopeId);
    }),
    getCgroupPath: (scopeId: string) => `/sys/fs/cgroup/zag-scope-${scopeId}`,
  } as unknown as CgroupV2;
  const proxies = new Map<string, { enabled: boolean; pid: number }>();
  const proxy: ScopeDockerProxyController = {
    start: vi.fn(async (scopeId, socketPath) => {
      const result = options.proxyStart
        ? await options.proxyStart(scopeId)
        : { enabled: true, socketPath, pid: process.pid };
      if (result.enabled) proxies.set(scopeId, { enabled: true, pid: result.pid ?? process.pid });
      return result;
    }),
    stop: vi.fn(async (scopeId: string) => {
      proxies.delete(scopeId);
    }),
    isAlive: vi.fn(async (scopeId: string) => proxies.has(scopeId)),
    hostAvailable: vi.fn(async () => true),
  };
  const cleanupDocker = vi.fn(options.cleanup ?? (async () => ({
    containersRemoved: 0,
    networksRemoved: 0,
    volumesRemoved: 0,
    errors: [],
  })));
  const root = options.root;
  const metadata = root ? new ScopeMetadataStore({ root }) : new ScopeMetadataStore();
  const manager = new ScopeManager({
    ...(root ? { root } : {}),
    metadata,
    cgroup,
    proxy,
    cleanupDocker,
    platform: 'linux',
    probeDockerSocket: async () => true,
  });
  return {
    manager,
    cgroup,
    proxy,
    cleanupDocker,
    setCgroupAvailable(value: boolean) { cgroupAvailable = value; },
    existing,
  };
}

describe('ScopeManager (T-WFRS-GEAR4)', () => {
  it('init is idempotent for same generation; new generation cleans old first', async () => {
    const root = await tempRoot();
    const harness = createHarness({ root });
    const runtime = await harness.manager.init(SCOPE, 1);
    expect(runtime).toMatchObject({
      cgroupV2: true,
      dockerProxy: true,
      tmpPath: join(root, SCOPE, 'tmp'),
      proxySocket: join(root, SCOPE, 'docker.sock'),
    });
    const again = await harness.manager.init(SCOPE, 1);
    expect(again).toEqual(runtime);
    expect(harness.cgroup.create).toHaveBeenCalledTimes(1);
    await harness.manager.init(SCOPE, 2);
    expect(harness.cgroup.create).toHaveBeenCalledTimes(2);
    expect(harness.cleanupDocker).toHaveBeenCalledWith(SCOPE);
    await harness.manager.shutdown();
  });

  it('release is idempotent; missing scope returns success with notFound; partial failure reports details', async () => {
    const root = await tempRoot();
    const harness = createHarness({ root });
    const missing = await harness.manager.release(SCOPE_B);
    expect(missing.success).toBe(true);
    expect(missing.notFound).toBe(true);

    await harness.manager.init(SCOPE, 1);
    const first = await harness.manager.release(SCOPE);
    expect(first.success).toBe(true);
    expect(first.details).toMatchObject({ cgroupKilled: true, proxyStopped: true, tmpRemoved: true });
    const second = await harness.manager.release(SCOPE);
    expect(second.success).toBe(true);
    expect(second.notFound).toBe(true);

    const failing = createHarness({
      root: await tempRoot(),
      cleanup: async () => ({
        containersRemoved: 1,
        networksRemoved: 0,
        volumesRemoved: 0,
        errors: ['network delete failed'],
      }),
    });
    await failing.manager.init(SCOPE_B, 1);
    const partial = await failing.manager.release(SCOPE_B);
    expect(partial.success).toBe(false);
    expect(partial.error).toBe('SCOPE_RELEASE_FAILED');
    expect(partial.details?.containersRemoved).toBe(1);
    await failing.manager.shutdown();
  });

  it('rejects late init after release with SCOPE_RELEASING; allows explicit new generation', async () => {
    const root = await tempRoot();
    const harness = createHarness({ root });
    await harness.manager.init(SCOPE, 1);
    await harness.manager.release(SCOPE, 1);
    await expect(harness.manager.init(SCOPE, 1)).rejects.toMatchObject({ code: 'SCOPE_RELEASING' });
    await expect(harness.manager.init(SCOPE, 2)).resolves.toMatchObject({ cgroupV2: true });
  });

  it('returns CGROUP_UNAVAILABLE when cgroup v2 is unavailable', async () => {
    const root = await tempRoot();
    const harness = createHarness({ root, cgroupAvailable: false });
    await expect(harness.manager.init(SCOPE, 1)).rejects.toMatchObject({ code: 'CGROUP_UNAVAILABLE' });
    await expect(harness.manager.init(SCOPE, 1)).rejects.toBeInstanceOf(ScopeError);
  });

  it('buildScopeEnv injects TMPDIR/COMPOSE_PROJECT_NAME/DOCKER_HOST; shutdown preserves domains', async () => {
    const root = await tempRoot();
    const harness = createHarness({ root });
    await harness.manager.init(SCOPE, 1);
    const env = harness.manager.buildScopeEnv(SCOPE, { PATH: '/bin', ZAG_HOST_KEY: 'secret-value' });
    expect(env.TMPDIR).toBe(join(root, SCOPE, 'tmp'));
    expect(env.COMPOSE_PROJECT_NAME).toBe(`zag-scope-${SCOPE}`);
    expect(env.DOCKER_HOST).toBe(`unix://${join(root, SCOPE, 'docker.sock')}`);
    expect(env.ZAG_HOST_KEY).toBe('secret-value');
    expect(() => harness.manager.buildScopeEnv(SCOPE_B, {})).toThrow(ScopeError);
    await harness.manager.shutdown();
    // shutdown 不删除域目录/元数据、不 kill cgroup
    expect(await harness.manager.getRuntime(SCOPE)).not.toBeNull();
    expect(harness.cgroup.kill).not.toHaveBeenCalled();
    expect((await stat(join(root, `${SCOPE}.json`))).isFile()).toBe(true);
  });

  it('adopt scans metadata, reports alive scopes and restarts dead proxy at same socket (T-WFRS-GEAR7)', async () => {
    const root = await tempRoot();
    const first = createHarness({ root });
    await first.manager.init(SCOPE, 3);
    await first.manager.shutdown();

    const restarted = createHarness({ root });
    // 模拟重启后真实 cgroup 子树仍存活（cgroup 由内核维持，不随主进程退出）。
    restarted.existing.add(SCOPE);
    const adopted = await restarted.manager.adopt();
    expect(adopted).toEqual([
      { scopeId: SCOPE, generation: 3, active: true, dockerProxyEnabled: true },
    ]);
    expect(restarted.proxy.start).toHaveBeenCalledWith(SCOPE, join(root, SCOPE, 'docker.sock'));
    expect(restarted.cleanupDocker).not.toHaveBeenCalled();
    expect(restarted.cgroup.kill).not.toHaveBeenCalled();
  });

  it('reconcile KEEP/RELEASE and getCapabilities', async () => {
    const root = await tempRoot();
    const harness = createHarness({ root });
    await harness.manager.init(SCOPE, 1);
    const capabilities = await harness.manager.getCapabilities();
    expect(capabilities).toEqual({ supported: true, cgroupV2: true, dockerProxy: true, platform: 'linux' });
    const results = await harness.manager.reconcile([
      { scopeId: SCOPE, generation: 1, action: 'KEEP' },
      { scopeId: SCOPE_B, generation: 1, action: 'RELEASE' },
    ]);
    expect(results).toEqual([
      { scopeId: SCOPE, generation: 1, active: true, released: false },
      { scopeId: SCOPE_B, generation: 1, active: false, released: true },
    ]);
  });
});
