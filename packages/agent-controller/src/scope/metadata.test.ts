import { describe, it, expect } from 'vitest';
import { mkdtemp, stat, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ScopeMetadataStore,
  isValidScopeId,
  type ScopeMetadata,
} from './metadata.js';
import { ScopeError } from './errors.js';

const SCOPE_A = 'a'.repeat(24);
const SCOPE_B = 'b'.repeat(24);

function meta(scopeId: string, generation = 1): ScopeMetadata {
  return {
    version: 1,
    scopeId,
    generation,
    cgroupPath: `/sys/fs/cgroup/zag-scope-${scopeId}`,
    tmpPath: `/tmp/scopes/${scopeId}/tmp`,
    composeProjectName: `zag-scope-${scopeId}`,
    dockerProxy: { enabled: true, socketPath: `/tmp/scopes/${scopeId}/docker.sock`, pid: 1234 },
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

async function tempRoot(): Promise<string> {
  await mkdir('/tmp/opencode', { recursive: true });
  return mkdtemp(join('/tmp/opencode', 'scope-meta-'));
}

describe('scope metadata (T-WFRS-GEAR1)', () => {
  it('validates scopeId ObjectId hex and derives fixed paths', async () => {
    expect(isValidScopeId(SCOPE_A)).toBe(true);
    expect(isValidScopeId('../../etc/passwd')).toBe(false);
    expect(isValidScopeId('A'.repeat(24))).toBe(false);
    const root = await tempRoot();
    const store = new ScopeMetadataStore({ root });
    const paths = store.paths(SCOPE_A);
    expect(paths.metadataPath).toBe(join(root, `${SCOPE_A}.json`));
    expect(paths.tmpPath).toBe(join(root, SCOPE_A, 'tmp'));
    expect(paths.socketPath).toBe(join(root, SCOPE_A, 'docker.sock'));
    expect(() => store.paths('../evil')).toThrow(ScopeError);
    await rm(root, { recursive: true, force: true });
  });

  it('atomic writes metadata with 0700 dirs / 0600 files, load/list/delete idempotent', async () => {
    const root = await tempRoot();
    const store = new ScopeMetadataStore({ root });
    await store.ensureScopeDirs(SCOPE_A);
    await store.save(meta(SCOPE_A));
    const paths = store.paths(SCOPE_A);
    expect((await stat(paths.scopeDir)).mode & 0o777).toBe(0o700);
    expect((await stat(paths.tmpPath)).mode & 0o777).toBe(0o700);
    expect((await stat(paths.metadataPath)).mode & 0o777).toBe(0o600);
    const loaded = await store.load(SCOPE_A);
    expect(loaded).toEqual(meta(SCOPE_A));
    expect(await store.scan()).toEqual([meta(SCOPE_A)]);
    await store.delete(SCOPE_A);
    await store.delete(SCOPE_A);
    expect(await store.load(SCOPE_A)).toBeNull();
    await rm(root, { recursive: true, force: true });
  });

  it('scan ignores corrupt/non-scopeId files and directories', async () => {
    const root = await tempRoot();
    const store = new ScopeMetadataStore({ root });
    await store.ensureScopeDirs(SCOPE_A);
    await store.save(meta(SCOPE_A));
    await writeFile(join(root, `${SCOPE_B}.json`), '{corrupt', 'utf8');
    await writeFile(join(root, 'not-a-scope.json'), JSON.stringify(meta(SCOPE_A)), 'utf8');
    await writeFile(join(root, `${'c'.repeat(24)}.json`), JSON.stringify(meta(SCOPE_A)), 'utf8');
    await mkdir(join(root, 'somedir'));
    const scanned = await store.scan();
    expect(scanned.map((item) => item.scopeId)).toEqual([SCOPE_A]);
    await rm(root, { recursive: true, force: true });
  });
});
