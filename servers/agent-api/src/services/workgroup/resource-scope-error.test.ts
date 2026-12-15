import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { ResourceScope } from '../../models/resource-scope.js';
import { Session } from '../../models/session.js';
import { Workgroup } from '../../models/workgroup.js';
import { workgroupService } from './service.js';
import { WorkgroupError } from './errors.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workgroup-scope-error-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await Promise.all([
    ResourceScope.deleteMany({}),
    Session.deleteMany({}),
    Workgroup.deleteMany({}),
  ]);
});

describe('workgroup 派生作用域错误转换（Review P1）', () => {
  it('旧控制器会话派生时 ResourceScopeError 转为 WorkgroupError(RESOURCE_SCOPE_CONTROLLER_MISMATCH)', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const controllerA = new mongoose.Types.ObjectId();
    const controllerB = new mongoose.Types.ObjectId();
    const workspaceId = new mongoose.Types.ObjectId();
    const controllerWorkspaceId = new mongoose.Types.ObjectId();
    const scope = await ResourceScope.create({
      userId,
      tenantId: userId,
      resourceWorkspaceId: workspaceId,
      rootKind: 'WORKFLOW',
      rootId: new mongoose.Types.ObjectId(),
      rootName: 'root',
      controllerId: controllerB,
      isolationMode: 'SUB_WORKER',
      status: 'ACTIVE',
    });
    const caller = await Session.create({
      userId,
      tenantId: userId,
      controllerId: controllerA,
      controllerName: 'old-controller',
      acpServerType: 'opencode',
      workspaceId,
      controllerWorkspaceId,
      status: 'idling',
      resourceScopeId: scope._id,
    });

    const error = await workgroupService
      .create(userId, caller._id.toString(), { name: 'child-group', goal: 'goal' })
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(error).toBeInstanceOf(WorkgroupError);
    expect(error).toMatchObject({
      code: 'RESOURCE_SCOPE_CONTROLLER_MISMATCH',
      name: 'WorkgroupError',
      details: {
        scopeControllerId: controllerB.toString(),
        targetControllerId: controllerA.toString(),
      },
    });
    expect(await Workgroup.countDocuments({})).toBe(0);
    expect(await ResourceScope.countDocuments({})).toBe(1);
  });
});
