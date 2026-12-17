import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';

const mocks = vi.hoisted(() => ({ repoDefaultBranch: vi.fn(), detectGitRepo: vi.fn() }));
vi.mock('./github.js', () => ({
  githubService: { getRepoDefaultBranch: mocks.repoDefaultBranch },
}));
vi.mock('./working-directory.js', () => ({
  workingDirectoryService: { detectGitRepo: mocks.detectGitRepo },
}));
vi.mock('../models/cloud-host-github-binding.js', () => ({
  CloudHostGithubBinding: { find: vi.fn(() => ({ lean: async () => [] })) },
}));

import { resolveWorkingDirectoryDefaultBranch } from './working-directory-default-branch.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-wd-default-branch-real-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
beforeEach(async () => {
  vi.clearAllMocks();
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
  mocks.repoDefaultBranch.mockResolvedValue('trunk');
  mocks.detectGitRepo.mockResolvedValue({ isGitRepo: true, branches: [] });
});

describe('resolveWorkingDirectoryDefaultBranch legacy backfill', () => {
  it('backfills legacy-only document and mirrors canonical with branch', async () => {
    const userId = new mongoose.Types.ObjectId();
    const controllerId = new mongoose.Types.ObjectId();
    const workingDirectoryId = new mongoose.Types.ObjectId();
    await mongoose.connection.db!.collection('controllerworkspaces').insertOne({
      _id: workingDirectoryId,
      userId,
      tenantId: userId,
      controllerId,
      name: 'repo',
      path: '/repo',
      isEnabled: true,
      defaultBranch: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const branch = await resolveWorkingDirectoryDefaultBranch({
      userId: String(userId),
      controllerId: String(controllerId),
      workingDirectoryId: String(workingDirectoryId),
      repoFullName: 'owner/repo',
    });

    expect(branch).toBe('trunk');
    expect(
      (await mongoose.connection.db!.collection('controllerworkspaces').findOne({ _id: workingDirectoryId }))?.defaultBranch,
    ).toBe('trunk');
    expect(
      (await mongoose.connection.db!.collection('workingdirectories').findOne({ _id: workingDirectoryId }))?.defaultBranch,
    ).toBe('trunk');
  });
});
