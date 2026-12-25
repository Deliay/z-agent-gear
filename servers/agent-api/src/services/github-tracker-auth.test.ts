import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../middleware/redis.js', () => ({
  getRedisClient: vi.fn(),
}));
vi.mock('../middleware/publish.js', () => ({
  publish: vi.fn().mockResolvedValue(1),
}));
vi.mock('../models/controller.js', () => ({
  Controller: { findOne: vi.fn() },
}));
vi.mock('../models/cloud-host.js', () => ({
  CloudHost: { findOne: vi.fn() },
}));
vi.mock('../models/session.js', () => ({
  Session: { findOne: vi.fn() },
}));
vi.mock('../models/github-account.js', () => ({
  GitHubAccount: { find: vi.fn() },
}));
vi.mock('./working-directory.js', () => ({
  workingDirectoryService: { findById: vi.fn() },
}));
vi.mock('./working-directory-default-branch.js', () => ({
  findBoundRepoFullName: vi.fn(),
}));

import { getRedisClient } from '../middleware/redis.js';
import { publish } from '../middleware/publish.js';
import { Controller } from '../models/controller.js';
import { CloudHost } from '../models/cloud-host.js';
import { Session } from '../models/session.js';
import { GitHubAccount } from '../models/github-account.js';
import { workingDirectoryService } from './working-directory.js';
import { findBoundRepoFullName } from './working-directory-default-branch.js';
import { githubService } from './github.js';
import {
  resetWorkingDirectoryOriginMemo,
  resolveTrackerAuthorization,
  resolveWorkingDirectoryContext,
} from './github-tracker-auth.js';

function lean(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) };
}

const redisMock = { get: vi.fn(), del: vi.fn().mockResolvedValue(1) };

beforeEach(() => {
  vi.clearAllMocks();
  resetWorkingDirectoryOriginMemo();
  vi.mocked(getRedisClient).mockReturnValue(redisMock as never);
  vi.mocked(redisMock.del).mockResolvedValue(1);
  vi.spyOn(githubService, 'resolveRepoReadAuthorization').mockResolvedValue(null as never);
  vi.mocked(Controller.findOne).mockReturnValue(
    lean({ _id: 'ctrl-1', status: 'online', type: 'local', keyId: 'key-1' }) as never,
  );
  vi.mocked(workingDirectoryService.findById).mockResolvedValue({
    id: 'wd-1',
    controllerId: 'ctrl-1',
    path: '/home/fake/project',
    name: 'project',
  } as never);
  vi.mocked(findBoundRepoFullName).mockResolvedValue(null);
  vi.mocked(publish).mockResolvedValue(1);
  vi.mocked(GitHubAccount.find).mockReturnValue({
    select: () => lean([]),
  } as never);
});

describe('resolveTrackerAuthorization', () => {
  it('App 授权命中优先返回 GITHUB_APP（含动态 managementUrl 来源字段）', async () => {
    vi.spyOn(githubService, 'resolveRepoReadAuthorization').mockResolvedValue({
      accountId: 'acc-1',
      installationId: 123,
      managementUrl: 'https://github.com/settings/installations/123',
      repoFullName: 'owner/repo',
    });
    const auth = await resolveTrackerAuthorization({
      userId: 'user-1',
      repoFullName: 'owner/repo',
    });
    expect(auth).toMatchObject({
      source: 'GITHUB_APP',
      accountId: 'acc-1',
      installationId: 123,
      managementUrl: 'https://github.com/settings/installations/123',
      repoFullName: 'owner/repo',
    });
    expect(Controller.findOne).not.toHaveBeenCalled();
  });

  it('无 App 授权且无可见账号/上下文 → GITHUB_NOT_BOUND；有账号未命中 → GITHUB_REPO_NOT_AUTHORIZED', async () => {
    await expect(
      resolveTrackerAuthorization({ userId: 'user-1', repoFullName: 'owner/repo' }),
    ).rejects.toMatchObject({ code: 'GITHUB_NOT_BOUND' });
    vi.mocked(GitHubAccount.find).mockReturnValue({
      select: () => lean([{ _id: 'acc-1' }]),
    } as never);
    await expect(
      resolveTrackerAuthorization({ userId: 'user-1', repoFullName: 'owner/repo' }),
    ).rejects.toMatchObject({ code: 'GITHUB_REPO_NOT_AUTHORIZED' });
  });

  it('工作目录 binding 优先且控制器在线 → GH_CLI 上下文；仓库不一致统一 GITHUB_REPO_NOT_AUTHORIZED', async () => {
    vi.mocked(findBoundRepoFullName).mockResolvedValue('owner/bound');
    const auth = await resolveTrackerAuthorization({
      userId: 'user-1',
      repoFullName: 'OWNER/BOUND',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    });
    expect(auth).toMatchObject({
      source: 'GH_CLI',
      repoFullName: 'OWNER/BOUND',
      controllerId: 'ctrl-1',
      path: '/home/fake/project',
      contextKey: 'wd-1',
    });
    await expect(
      resolveTrackerAuthorization({
        userId: 'user-1',
        repoFullName: 'owner/other',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_REPO_NOT_AUTHORIZED' });
  });

  it('工作目录不存在/不属于控制器统一 Working directory not found；只传一个上下文参数校验失败', async () => {
    vi.mocked(workingDirectoryService.findById).mockResolvedValue({
      id: 'wd-1',
      controllerId: 'ctrl-other',
      path: '/home/fake/project',
    } as never);
    await expect(
      resolveWorkingDirectoryContext('user-1', 'ctrl-1', 'wd-1'),
    ).rejects.toThrow('Working directory not found');
    await expect(
      resolveTrackerAuthorization({
        userId: 'user-1',
        repoFullName: 'owner/repo',
        controllerId: 'ctrl-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_VALIDATION_ERROR' });
  });

  it('工作目录通过 git:status origin 归一（仅 github.com），与请求仓库大小写不敏感一致', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'online', type: 'local' }) as never,
    );
    redisMock.get.mockResolvedValueOnce(
      JSON.stringify({ isGitRepo: true, originUrl: 'git@github.com:Owner/Local.git' }),
    );
    const auth = await resolveTrackerAuthorization({
      userId: 'user-1',
      repoFullName: 'owner/local',
      controllerId: 'ctrl-1',
      workingDirectoryId: 'wd-1',
    });
    expect(auth).toMatchObject({ source: 'GH_CLI', repoFullName: 'owner/local' });
    expect(publish).toHaveBeenCalledWith(
      'session:command',
      expect.objectContaining({ type: 'git:status', controllerId: 'ctrl-1', path: '/home/fake/project' }),
    );
    expect(redisMock.del).toHaveBeenCalledWith(expect.stringMatching(/^git:status:/));
  });

  it('控制器离线或云容器非 RUNNING → GITHUB_GH_UNAVAILABLE', async () => {
    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'offline', type: 'local' }) as never,
    );
    await expect(
      resolveTrackerAuthorization({
        userId: 'user-1',
        repoFullName: 'owner/repo',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_GH_UNAVAILABLE' });

    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'online', type: 'cloud' }) as never,
    );
    vi.mocked(CloudHost.findOne).mockReturnValue(
      lean({ _id: 'host-1', status: 'STOPPED' }) as never,
    );
    await expect(
      resolveTrackerAuthorization({
        userId: 'user-1',
        repoFullName: 'owner/repo',
        controllerId: 'ctrl-1',
        workingDirectoryId: 'wd-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_GH_UNAVAILABLE' });
  });

  it('会话上下文使用 contextKey=session:{id}，仓库不匹配/控制器离线拒绝', async () => {
    vi.mocked(Session.findOne).mockReturnValue(
      lean({
        _id: 'sess-1',
        controllerId: 'ctrl-1',
        worktreePath: '/home/fake/project',
        status: 'idling',
      }) as never,
    );
    vi.mocked(findBoundRepoFullName).mockResolvedValue('owner/repo');
    const auth = await resolveTrackerAuthorization({
      userId: 'user-1',
      repoFullName: 'owner/repo',
      sessionId: 'sess-1',
    });
    expect(auth).toMatchObject({
      source: 'GH_CLI',
      contextKey: 'session:sess-1',
      path: '/home/fake/project',
    });

    await expect(
      resolveTrackerAuthorization({
        userId: 'user-1',
        repoFullName: 'owner/other',
        sessionId: 'sess-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_REPO_NOT_AUTHORIZED' });

    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'offline', type: 'local' }) as never,
    );
    await expect(
      resolveTrackerAuthorization({
        userId: 'user-1',
        repoFullName: 'owner/repo',
        sessionId: 'sess-1',
      }),
    ).rejects.toMatchObject({ code: 'GITHUB_GH_UNAVAILABLE' });
  });

  it('工作目录 origin 解析短 memo 仅用于离线发现，不缓存授权结论', async () => {
    vi.mocked(findBoundRepoFullName).mockResolvedValue('owner/local');
    vi.mocked(Controller.findOne).mockReturnValue(
      lean({ _id: 'ctrl-1', status: 'online', type: 'local' }) as never,
    );
    const online = await resolveWorkingDirectoryContext('user-1', 'ctrl-1', 'wd-1');
    expect(online).toMatchObject({ repoFullName: 'owner/local', online: true, unavailable: false });
  });
});
