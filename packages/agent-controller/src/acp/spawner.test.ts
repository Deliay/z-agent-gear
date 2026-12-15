import { describe, it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { AcpSpawner } from './spawner.js';
import { ScopeError } from '../scope/errors.js';
import { createTestLogger } from '../observability/testing.js';

const SCOPE = 'a'.repeat(24);
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function tempDir(): Promise<string> {
  await mkdir('/tmp/opencode', { recursive: true });
  const dir = await mkdtemp(join('/tmp/opencode', 'spawner-'));
  dirs.push(dir);
  return dir;
}

describe('AcpSpawner resource scope (T-WFRS-GEAR6)', () => {
  it('fails when resourceScopeId is declared but scope runtime is unavailable', async () => {
    const dir = await tempDir();
    const spawner = new AcpSpawner({
      sessionId: 's1',
      cwd: dir,
      command: '/bin/echo',
      args: ['hello'],
      resourceScopeId: SCOPE,
      logger: createTestLogger('spawner').logger,
    });
    expect(() => spawner.start()).toThrow(ScopeError);
    expect(spawner.isRunning()).toBe(false);
  });

  it('injects scope env and wraps command to join cgroup before exec', async () => {
    const dir = await tempDir();
    const cgroupDir = join(dir, 'zag-scope');
    await mkdir(cgroupDir);
    const cgroupPath = join(cgroupDir, 'cgroup.procs');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(cgroupPath, '', 'utf8');
    const spawner = new AcpSpawner({
      sessionId: 's2',
      cwd: dir,
      command: '/bin/sh',
      args: ['-c', 'printf "%s|%s|%s" "$TMPDIR" "$COMPOSE_PROJECT_NAME" "$DOCKER_HOST"'],
      resourceScopeId: SCOPE,
      scopeHooks: {
        resolveEnv: (_scopeId, baseEnv) => ({
          ...baseEnv,
          TMPDIR: join(dir, 'tmp'),
          COMPOSE_PROJECT_NAME: `zag-scope-${SCOPE}`,
          DOCKER_HOST: `unix://${join(dir, 'docker.sock')}`,
        }),
        getCgroupPath: () => join(cgroupDir, 'exec-placeholder'),
      },
      logger: createTestLogger('spawner').logger,
    });
    // wrapper 写入的是 <dir>/zag-scope/exec-placeholder/cgroup.procs；创建对应目录文件
    await mkdir(join(cgroupDir, 'exec-placeholder'));
    await writeFile(join(cgroupDir, 'exec-placeholder', 'cgroup.procs'), '', 'utf8');
    spawner.start();
    const output = await new Promise<string>((resolve, reject) => {
      const reader = (spawner.stdout as unknown as ReadableStream<Uint8Array>).getReader();
      let text = '';
      const pump = async () => {
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            text += new TextDecoder().decode(value);
          }
          resolve(text);
        } catch (error) {
          reject(error);
        }
      };
      void pump();
      setTimeout(() => resolve(text), 2000);
    });
    expect(output).toBe(
      `${join(dir, 'tmp')}|zag-scope-${SCOPE}|unix://${join(dir, 'docker.sock')}`,
    );
    spawner.stop();
  });
});
