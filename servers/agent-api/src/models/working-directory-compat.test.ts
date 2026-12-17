import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { WorkflowInstance } from './workflow-instance.js';
import { Workgroup } from './workgroup.js';
import { CloudHost } from './cloud-host.js';
import { CloudHostIssuesLinkage } from './cloud-host-issues-linkage.js';
import { WorkgroupMember, WORKGROUP_MEMBER_WORKTREE_MODES } from './workgroup-member.js';
import { WorkingDirectory } from './working-directory.js';

let server: MongoMemoryServer;
beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-model-compat-test'));
}, 60_000);
afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});
beforeEach(async () => {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
});

const oid = () => new mongoose.Types.ObjectId();

describe('model compatibility window', () => {
  it('WorkingDirectory uses workingdirectories collection with tenant scope', () => {
    expect(WorkingDirectory.collection.name).toBe('workingdirectories');
    expect(WorkingDirectory.schema.path('tenantId')).toBeTruthy();
    expect(WorkingDirectory.schema.path('userId')).toBeTruthy();
  });

  it('WorkflowInstance old-only workspaceId document saves and fills workingDirectoryId', async () => {
    const workspaceId = oid();
    const doc = await WorkflowInstance.create({
      userId: oid(),
      tenantId: oid(),
      controllerId: oid(),
      workspaceId,
      name: 'legacy-workflow',
    });
    expect(String(doc.workingDirectoryId)).toBe(String(workspaceId));
    expect(String((doc as unknown as { workspaceId: unknown }).workspaceId)).toBe(String(workspaceId));
  });

  it('Workgroup old-only controllerWorkspaceId document saves and fills workingDirectoryId', async () => {
    const workspaceId = oid();
    const doc = await Workgroup.create({
      userId: oid(),
      tenantId: oid(),
      workspaceId: oid(),
      controllerWorkspaceId: workspaceId,
      controllerId: oid(),
      name: 'legacy-group',
      goal: 'goal',
      agentConfig: { acpServerType: 'opencode' },
    });
    expect(String(doc.workingDirectoryId)).toBe(String(workspaceId));
  });

  it('CloudHost old-only workspaceId fills workingDirectoryId and keeps resourceWorkspaceId tenant field', async () => {
    const dirId = oid();
    const tenantWs = oid();
    const doc = await CloudHost.create({
      userId: oid(),
      tenantId: oid(),
      name: 'legacy-host',
      controllerId: oid(),
      keyId: oid(),
      workspaceId: dirId,
      resourceWorkspaceId: tenantWs,
    });
    expect(String(doc.workingDirectoryId)).toBe(String(dirId));
    expect(String(doc.resourceWorkspaceId)).toBe(String(tenantWs));
  });

  it('CloudHostIssuesLinkage pre-validate fills both fields; schema declares only old unique index (C5)', async () => {
    const dirId = oid();
    const doc = await CloudHostIssuesLinkage.create({
      userId: oid(),
      tenantId: oid(),
      controllerId: oid(),
      workingDirectoryId: dirId,
      configuredWorkflowId: oid(),
      configuredWorkflowName: 'wf',
      labelName: 'start',
      labelNameLower: 'start',
      repoFullNames: ['a/b'],
    });
    expect(String(doc.controllerWorkspaceId)).toBe(String(dirId));
    const indexes = CloudHostIssuesLinkage.schema.indexes();
    expect(
      indexes.some(([keys, options]) => (options as { name?: string }).name === 'uniq_cloud_host_issues_linkage_workspace_label' && (options as { unique?: boolean }).unique === true),
    ).toBe(true);
    expect(
      indexes.some(([keys, options]) =>
        Object.prototype.hasOwnProperty.call(keys as object, 'workingDirectoryId') &&
        (options as { unique?: boolean }).unique === true,
      ),
    ).toBe(false);
  });

  it('WorkgroupMember enum accepts both WORKSPACE and WORKING_DIRECTORY', () => {
    expect(WORKGROUP_MEMBER_WORKTREE_MODES).toContain('WORKSPACE');
    expect(WORKGROUP_MEMBER_WORKTREE_MODES).toContain('WORKING_DIRECTORY');
    const member = new WorkgroupMember({ worktreeMode: 'WORKING_DIRECTORY' });
    expect(member.worktreeMode).toBe('WORKING_DIRECTORY');
  });
});
