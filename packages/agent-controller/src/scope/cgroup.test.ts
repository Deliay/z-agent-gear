import { describe, it, expect, vi } from 'vitest';
import { CgroupV2, type CgroupFs } from './cgroup.js';
import { ScopeError } from './errors.js';

const SCOPE = 'a'.repeat(24);
const ROOT = '/sys/fs/cgroup';

function createFakeCgroupFs(options: {
  killUnsupported?: boolean;
  procs?: string[];
  controllers?: string;
  subtreeControl?: string;
  subtreeWriteErrors?: Record<string, string>;
} = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>([ROOT]);
  files.set(`${ROOT}/cgroup.controllers`, options.controllers ?? 'cpu memory pids\n');
  files.set(
    `${ROOT}/cgroup.subtree_control`,
    options.subtreeControl ?? 'cpu memory pids\n',
  );
  let procs = options.procs ?? ['4242\n'];
  const fs: CgroupFs & { files: Map<string, string>; dirs: Set<string> } = {
    files,
    dirs,
    async readFile(path, encoding) {
      if (path.endsWith('/cgroup.procs')) return procs.join('');
      if (!files.has(path)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return files.get(path) as string;
    },
    async writeFile(path, data) {
      if (path.endsWith('/cgroup.subtree_control') && data.startsWith('+')) {
        const controller = data.slice(1);
        const code = options.subtreeWriteErrors?.[controller];
        if (code) {
          throw Object.assign(new Error(code), { code });
        }
      }
      if (path.endsWith('/cgroup.kill')) {
        if (options.killUnsupported) {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        }
        procs = [];
        return;
      }
      files.set(path, data);
    },
    async mkdir(path) {
      dirs.add(path);
    },
    async rmdir(path) {
      dirs.delete(path);
    },
    async access(path) {
      if (!dirs.has(path) && !files.has(path)) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      }
    },
  };
  return { fs, setProcs: (next: string[]) => { procs = next; }, getProcs: () => procs };
}

describe('CgroupV2 (T-WFRS-GEAR2)', () => {
  it('probe/create/attachPid/kill/remove on fake cgroup v2', async () => {
    const fake = createFakeCgroupFs();
    const cg = new CgroupV2({ root: ROOT, platform: 'linux', fs: fake.fs });
    await expect(cg.probe()).resolves.toBe(true);
    const path = await cg.create(SCOPE);
    expect(path).toBe(`${ROOT}/zag-scope-${SCOPE}`);
    await cg.attachPid(SCOPE, 123);
    expect(fake.fs.files.get(`${path}/cgroup.procs`)).toBe('123\n');
    await cg.kill(SCOPE);
    expect(fake.getProcs()).toEqual([]);
    await cg.remove(SCOPE);
    await expect(cg.exists(SCOPE)).resolves.toBe(false);
  });

  it('unavailable cgroup v2 throws CGROUP_UNAVAILABLE and non-linux probes false', async () => {
    const cg = new CgroupV2({
      root: ROOT,
      platform: 'linux',
      fs: {
        async readFile() { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); },
      },
    });
    await expect(cg.probe()).resolves.toBe(false);
    await expect(cg.create(SCOPE)).rejects.toMatchObject({ code: 'CGROUP_UNAVAILABLE' });
    const darwin = new CgroupV2({ root: ROOT, platform: 'darwin', fs: createFakeCgroupFs().fs });
    await expect(darwin.probe()).resolves.toBe(false);
    await expect(darwin.create(SCOPE)).rejects.toBeInstanceOf(ScopeError);
  });

  it('falls back to per-PID SIGKILL when cgroup.kill is unsupported', async () => {
    const fake = createFakeCgroupFs({ killUnsupported: true, procs: ['100\n', '200\n'] });
    const kill = vi.fn((pid: number) => {
      const remaining = fake.getProcs().filter((value) => value.trim() !== String(pid));
      fake.setProcs(remaining);
    });
    const cg = new CgroupV2({ root: ROOT, platform: 'linux', fs: fake.fs, kill, sleep: async () => {} });
    await cg.create(SCOPE);
    await cg.kill(SCOPE);
    expect(kill).toHaveBeenCalledWith(100, 'SIGKILL');
    expect(kill).toHaveBeenCalledWith(200, 'SIGKILL');
    expect(fake.getProcs()).toEqual([]);
  });

  it('rejects invalid scopeId (path injection protection)', () => {
    const cg = new CgroupV2({ root: ROOT, platform: 'linux', fs: createFakeCgroupFs().fs });
    expect(() => cg.getCgroupPath('../escape')).toThrow(ScopeError);
    expect(() => cg.getCgroupPath(`${SCOPE}/../x`)).toThrow(ScopeError);
  });

  it('probe 接受仅委托进程层级的空 cgroup.controllers（Sysbox/非特权容器）', async () => {
    const fake = createFakeCgroupFs({ controllers: '' });
    const cg = new CgroupV2({ root: ROOT, platform: 'linux', fs: fake.fs });
    await expect(cg.probe()).resolves.toBe(true);
    const path = await cg.create(SCOPE);
    expect(fake.fs.dirs.has(path)).toBe(true);
  });

  it('create 的 subtree_control 启用为 best-effort（EPERM/EINVAL/EOPNOTSUPP/EROFS 不阻断 mkdir）', async () => {
    const fake = createFakeCgroupFs({
      controllers: 'cpu memory rdma hugetlb cpuset\n',
      subtreeControl: 'cpu\n',
      subtreeWriteErrors: {
        memory: 'EPERM',
        rdma: 'EOPNOTSUPP',
        hugetlb: 'EINVAL',
        cpuset: 'EROFS',
      },
    });
    const cg = new CgroupV2({ root: ROOT, platform: 'linux', fs: fake.fs });
    const path = await cg.create(SCOPE);
    expect(path).toBe(`${ROOT}/zag-scope-${SCOPE}`);
    expect(fake.fs.dirs.has(path)).toBe(true);
    await cg.attachPid(SCOPE, 42);
    await cg.kill(SCOPE);
  });
});
