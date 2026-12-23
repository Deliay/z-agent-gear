import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { createServer, type Server } from 'node:http';

const h = vi.hoisted(() => ({
  config: { internalApiToken: 'test-internal-token-123456' },
}));

vi.mock('../config/index.js', () => ({ config: h.config }));

vi.mock('../services/cloud-host-service.js', () => ({
  cloudHostService: {
    findRawHost: vi.fn(),
    findRawHostByController: vi.fn(),
    handleReady: vi.fn(),
    handleTerminal: vi.fn(),
  },
}));

vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn(), findById: vi.fn() },
}));

vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));

vi.mock('../models/cloud-host-github-binding.js', () => ({
  CloudHostGithubBinding: { findOne: vi.fn(), find: vi.fn() },
}));

vi.mock('../services/github.js', () => ({
  githubService: { createRepoScopedToken: vi.fn() },
}));

vi.mock('../services/key-cache.js', () => ({
  lookupKey: vi.fn(),
}));

vi.mock('../services/commit-settings-service.js', () => ({
  commitSettingsService: { resolveCloudHostIdentity: vi.fn() },
}));

import { internalCloudHostRouter } from './internal-cloud-host.js';
import { cloudHostService } from '../services/cloud-host-service.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudHostGithubBinding } from '../models/cloud-host-github-binding.js';
import { githubService } from '../services/github.js';
import { lookupKey } from '../services/key-cache.js';
import { commitSettingsService } from '../services/commit-settings-service.js';

const HOST_ID = '507f1f77bcf86cd799439011';

describe('internal cloud host routes', () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.mocked(Controller.findById).mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    } as never);
    const app = express();
    app.use(express.json());
    app.use('/internal/cloud-hosts', internalCloudHostRouter);
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function post(path: string, token = 'test-internal-token-123456', body?: unknown) {
    return fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  it('rejects missing/invalid/empty internal token with 401 UNAUTHORIZED before handlers', async () => {
    const missing = await fetch(`${baseUrl}/internal/cloud-hosts/${HOST_ID}/ready`, {
      method: 'POST',
    });
    expect(missing.status).toBe(401);
    expect(await missing.json()).toEqual({ error: 'UNAUTHORIZED' });

    for (const token of ['wrong', '']) {
      const response = await post(`/internal/cloud-hosts/${HOST_ID}/ready`, token);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'UNAUTHORIZED' });
    }
    expect(cloudHostService.findRawHost).not.toHaveBeenCalled();
    expect(cloudHostService.handleReady).not.toHaveBeenCalled();

    const terminal = await post(`/internal/cloud-hosts/${HOST_ID}/terminal`, 'wrong', {
      status: 'stopped',
    });
    expect(terminal.status).toBe(401);
    expect(await terminal.json()).toEqual({ error: 'UNAUTHORIZED' });
    expect(cloudHostService.findRawHost).not.toHaveBeenCalled();
    expect(cloudHostService.handleTerminal).not.toHaveBeenCalled();
  });

  it('returns 404 only for unknown hosts; custom-only / 0-harness are accepted', async () => {
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue(null);
    expect((await post(`/internal/cloud-hosts/${HOST_ID}/ready`)).status).toBe(404);

    vi.mocked(cloudHostService.handleReady).mockResolvedValue({ status: 'RUNNING' } as never);
    // 自定义 Harness：harnessTypes 仅内置投影（可能为空），canonical harnessKeys 存在
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessKeys: ['my_agent'],
      harnessTypes: [],
    } as never);
    expect((await post(`/internal/cloud-hosts/${HOST_ID}/ready`)).status).toBe(200);

    // 0-harness 云电脑同样必须收到 ready
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessKeys: [],
      harnessTypes: [],
    } as never);
    expect((await post(`/internal/cloud-hosts/${HOST_ID}/ready`)).status).toBe(200);
  });

  it('handles ready callback idempotently', async () => {
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessTypes: ['OPENCODE'],
    } as never);
    vi.mocked(cloudHostService.handleReady).mockResolvedValue({ status: 'RUNNING' } as never);

    const response = await post(`/internal/cloud-hosts/${HOST_ID}/ready`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'RUNNING' });
    expect(cloudHostService.handleReady).toHaveBeenCalledWith(HOST_ID);
  });

  it('validates terminal status', async () => {
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessTypes: ['OPENCODE'],
    } as never);
    const response = await post(`/internal/cloud-hosts/${HOST_ID}/terminal`, undefined, {
      status: 'unknown',
    });
    expect(response.status).toBe(400);
    expect(cloudHostService.handleTerminal).not.toHaveBeenCalled();
  });

  it('forwards terminal status and reason', async () => {
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessTypes: ['OPENCODE'],
    } as never);
    vi.mocked(cloudHostService.handleTerminal).mockResolvedValue({ status: 'FAILED' } as never);

    const response = await post(`/internal/cloud-hosts/${HOST_ID}/terminal`, undefined, {
      status: 'failed',
      reason: 'job failed',
    });
    expect(response.status).toBe(200);
    expect(cloudHostService.handleTerminal).toHaveBeenCalledWith(HOST_ID, {
      status: 'failed',
      reason: 'job failed',
    });
  });

  it('forwards terminal storage {id, archiveStatus} (T-CS-AR1)', async () => {
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessTypes: ['OPENCODE'],
    } as never);
    vi.mocked(cloudHostService.handleTerminal).mockResolvedValue({ status: 'STOPPED' } as never);

    const response = await post(`/internal/cloud-hosts/${HOST_ID}/terminal`, undefined, {
      status: 'stopped',
      storage: { id: '507f1f77bcf86cd7994390d1', archiveStatus: 'pending' },
    });
    expect(response.status).toBe(200);
    expect(cloudHostService.handleTerminal).toHaveBeenCalledWith(HOST_ID, {
      status: 'stopped',
      reason: undefined,
      storage: { id: '507f1f77bcf86cd7994390d1', archiveStatus: 'pending' },
    });
  });

  describe('POST /:controllerId/github-credential', () => {
    const CONTROLLER_ID = '507f1f77bcf86cd799439022';
    const USER_ID = '507f1f77bcf86cd799439023';

    function lean<T>(value: T) {
      return { lean: vi.fn().mockResolvedValue(value) } as never;
    }

    /** 链式查询替身：`find(...).sort().limit().lean()` 与 `find(...).lean()` 共用。 */
    function chain<T>(value: T) {
      const node = {
        sort: vi.fn(() => node),
        limit: vi.fn(() => node),
        lean: vi.fn().mockResolvedValue(value),
      };
      return node as never;
    }

    function mockRunningHost() {
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue({
        userId: USER_ID,
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue(lean({ status: 'RUNNING' }));
    }

    it('T-ICG1: 无凭据 401', async () => {
      const response = await fetch(`${baseUrl}/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`, {
        method: 'POST',
      });
      expect(response.status).toBe(401);
    });

    it('T-ICG2: 无 body（主项目口径）取最早绑定、55 分钟余量并回显 repoFullName', async () => {
      mockRunningHost();
      const query = chain([{ accountId: 'acc1', repoFullName: 'owner/repo' }]);
      vi.mocked(CloudHostGithubBinding.find).mockReturnValue(query);
      vi.mocked(githubService.createRepoScopedToken).mockResolvedValue({
        token: 'ghs_scoped',
        expiresAt: new Date('2026-10-22T01:00:00.000Z'),
      });

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`);
      const body = (await response.json()) as Record<string, unknown>;
      expect(response.status).toBe(200);
      expect(body).toEqual({
        token: 'ghs_scoped',
        expiresAt: '2026-10-22T01:00:00.000Z',
        repoFullName: 'owner/repo',
      });
      expect((query as unknown as { sort: ReturnType<typeof vi.fn> }).sort).toHaveBeenCalledWith({
        createdAt: 1,
      });
      expect(githubService.createRepoScopedToken).toHaveBeenCalledWith('acc1', 'owner/repo', {
        // 容器凭据契约：50min 续期间隔 + 10min 到期余量，取 55min 作为安全下限
        minRemainingMs: 55 * 60 * 1000,
      });
    });

    it('T-ICG-P1: 带 body 按项目签发（大小写不敏感命中）并回显绑定仓库名', async () => {
      mockRunningHost();
      vi.mocked(CloudHostGithubBinding.find).mockReturnValue(
        chain([
          { accountId: 'accA', repoFullName: 'owner/a' },
          { accountId: 'accB', repoFullName: 'owner/b' },
        ]),
      );
      vi.mocked(githubService.createRepoScopedToken).mockResolvedValue({
        token: 'ghs_b',
        expiresAt: new Date('2026-10-22T01:00:00.000Z'),
      });

      const response = await post(
        `/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`,
        undefined,
        { repoFullName: 'OWNER/B' },
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        token: 'ghs_b',
        expiresAt: '2026-10-22T01:00:00.000Z',
        repoFullName: 'owner/b',
      });
      // 项目级口径使用默认 5 分钟余量（不传 options）
      expect(githubService.createRepoScopedToken).toHaveBeenCalledWith('accB', 'owner/b');
    });

    it('T-ICG-P2: 绑定不存在 → 404 PROJECT_NOT_BOUND', async () => {
      mockRunningHost();
      vi.mocked(CloudHostGithubBinding.find).mockReturnValue(
        chain([{ accountId: 'accA', repoFullName: 'owner/a' }]),
      );
      const response = await post(
        `/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`,
        undefined,
        { repoFullName: 'owner/unknown' },
      );
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'PROJECT_NOT_BOUND' });
      expect(githubService.createRepoScopedToken).not.toHaveBeenCalled();
    });

    it('T-ICG-P3: 账号无该项目权限 → 403 REPO_NOT_AUTHORIZED', async () => {
      mockRunningHost();
      vi.mocked(CloudHostGithubBinding.find).mockReturnValue(
        chain([{ accountId: 'accB', repoFullName: 'owner/b' }]),
      );
      vi.mocked(githubService.createRepoScopedToken).mockRejectedValue(
        new Error('repository is not authorized'),
      );
      const response = await post(
        `/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`,
        undefined,
        { repoFullName: 'owner/b' },
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'REPO_NOT_AUTHORIZED' });
    });

    it('T-ICG-P4: 非法 repoFullName → 400 INVALID_REPO（不查询绑定）', async () => {
      mockRunningHost();
      for (const repoFullName of ['bad', 'a/b/c', 'own er/repo', 123, `${'a'.repeat(100)}/${'b'.repeat(100)}`]) {
        const response = await post(
          `/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`,
          undefined,
          { repoFullName },
        );
        expect(response.status, String(repoFullName)).toBe(400);
        expect(await response.json()).toEqual({ error: 'INVALID_REPO' });
      }
      expect(CloudHostGithubBinding.find).not.toHaveBeenCalled();
    });

    it('T-ICG4/T-ICG5: controller key 与 controllerId 不匹配 / 非 cloud 403', async () => {
      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key1',
        keyHash: 'hash',
        userId: USER_ID,
        status: 'active',
        type: 'cloud',
      });
      const bcrypt = await import('bcryptjs');
      const compare = vi.spyOn(bcrypt.default, 'compare').mockResolvedValue(true as never);

      const controller = await import('../models/controller.js');
      vi.mocked(controller.Controller.findOne).mockReturnValue(
        lean({ _id: 'other-controller' }),
      );
      let response = await post(
        `/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`,
        'zag_k_1_abc',
      );
      expect(response.status).toBe(403);

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key1',
        keyHash: 'hash',
        userId: USER_ID,
        status: 'active',
        type: 'local',
      });
      response = await post(
        `/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`,
        'zag_k_1_abc',
      );
      expect(response.status).toBe(403);
      compare.mockRestore();
    });

    it('T-ICG6: 无绑定（无 body）404 NO_BINDING', async () => {
      mockRunningHost();
      vi.mocked(CloudHostGithubBinding.find).mockReturnValue(chain([]));

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`);
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'NO_BINDING' });
    });

    it('T-ICG7: 主机 STOPPED 409', async () => {
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue({
        userId: USER_ID,
      } as never);
      vi.mocked(CloudHost.findOne).mockReturnValue(lean({ status: 'STOPPED' }));

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`);
      expect(response.status).toBe(409);
    });

    it('T-ICG8: GitHub 失败 502 且响应不含上游细节', async () => {
      mockRunningHost();
      vi.mocked(CloudHostGithubBinding.find).mockReturnValue(
        chain([{ accountId: 'acc1', repoFullName: 'owner/repo' }]),
      );
      vi.mocked(githubService.createRepoScopedToken).mockRejectedValue(
        new Error('failed to issue github token: secret-body'),
      );

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/github-credential`);
      expect(response.status).toBe(502);
      expect(JSON.stringify(await response.json())).not.toContain('secret-body');
    });
  });

  describe('POST /:controllerId/commit-identity', () => {
    const CONTROLLER_ID = '507f1f77bcf86cd799439032';
    const USER_ID = '507f1f77bcf86cd799439033';

    it('T-IC-B1: 恒 bot（无视个人设置）', async () => {
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue({
        userId: USER_ID,
      } as never);
      vi.mocked(commitSettingsService.resolveCloudHostIdentity).mockResolvedValue({
        mode: 'agent_only',
        name: 'zag-bot[bot]',
        email: '123456+zag-bot[bot]@users.noreply.github.com',
      });

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({
        mode: 'agent_only',
        name: 'zag-bot[bot]',
        email: '123456+zag-bot[bot]@users.noreply.github.com',
      });
      // 不再按 controllerId 解析个人设置（恒 bot）
      expect(commitSettingsService.resolveCloudHostIdentity).toHaveBeenCalledWith();
    });

    it('T-IC-B2: bot 失败兜底 { mode: unset }（不含 null 字段）', async () => {
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue({
        userId: USER_ID,
      } as never);
      vi.mocked(commitSettingsService.resolveCloudHostIdentity).mockResolvedValue({
        mode: 'unset',
      });

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toEqual({ mode: 'unset' });
      expect(Object.keys(body)).toEqual(['mode']);
    });

    it('T-IC-B2b: 解析抛错也按 unset 兜底', async () => {
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue({
        userId: USER_ID,
      } as never);
      vi.mocked(commitSettingsService.resolveCloudHostIdentity).mockRejectedValue(
        new Error('db down'),
      );

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ mode: 'unset' });
    });

    it('T-IC-B4: 主机不存在（含软删）返回 unset，不解析 bot', async () => {
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue(null);

      const response = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ mode: 'unset' });
      expect(commitSettingsService.resolveCloudHostIdentity).not.toHaveBeenCalled();
    });

    it('T-IC-B3: 双鉴权与永不 404 不变（无凭据 401、错 key 403、INTERNAL_API_TOKEN 放行、主机缺失仍 200）', async () => {
      const noAuth = await fetch(
        `${baseUrl}/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`,
        { method: 'POST' },
      );
      expect(noAuth.status).toBe(401);

      vi.mocked(lookupKey).mockResolvedValue({
        keyId: 'key1',
        keyHash: 'hash',
        userId: USER_ID,
        status: 'active',
        type: 'local',
      });
      const bcrypt = await import('bcryptjs');
      const compare = vi.spyOn(bcrypt.default, 'compare').mockResolvedValue(true as never);
      const forbidden = await post(
        `/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`,
        'zag_k_1_abc',
      );
      expect(forbidden.status).toBe(403);
      compare.mockRestore();

      // 主机缺失（服务间 token 鉴权路径）仍 200，永不 404
      vi.mocked(cloudHostService.findRawHostByController).mockResolvedValue(null);
      vi.mocked(commitSettingsService.resolveCloudHostIdentity).mockResolvedValue({
        mode: 'unset',
      });
      const allowed = await post(`/internal/cloud-hosts/${CONTROLLER_ID}/commit-identity`);
      expect(allowed.status).toBe(200);
      expect(await allowed.json()).toEqual({ mode: 'unset' });
    });
  });

  it('lock wait timeout from handleReady/handleTerminal bubbles to 500 INTERNAL_ERROR', async () => {
    const { LockAcquireTimeoutError } = await import('../services/distributed-lock.js');
    vi.mocked(cloudHostService.findRawHost).mockResolvedValue({
      harnessTypes: ['OPENCODE'],
    } as never);
    vi.mocked(cloudHostService.handleReady).mockRejectedValueOnce(
      new LockAcquireTimeoutError('agent-api:lock:cloud-host:host:h1', 4000),
    );
    const ready = await post(`/internal/cloud-hosts/${HOST_ID}/ready`);
    expect(ready.status).toBe(500);
    expect(await ready.json()).toEqual({ error: 'INTERNAL_ERROR' });

    vi.mocked(cloudHostService.handleTerminal).mockRejectedValueOnce(
      new LockAcquireTimeoutError('agent-api:lock:cloud-host:host:h1', 4000),
    );
    const terminal = await post(`/internal/cloud-hosts/${HOST_ID}/terminal`, undefined, {
      status: 'stopped',
    });
    expect(terminal.status).toBe(500);
    expect(await terminal.json()).toEqual({ error: 'INTERNAL_ERROR' });
  });
});
