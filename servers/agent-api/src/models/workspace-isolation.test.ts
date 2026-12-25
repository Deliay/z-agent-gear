import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { Session } from './session.js';
import { Controller } from './controller.js';
import { ControllerKey } from './controller-key.js';
import { CloudHost } from './cloud-host.js';
import { ConfiguredWorkflow } from './configured-workflow.js';
import { WorkflowInstance } from './workflow-instance.js';
import { WorkflowTemplate } from './workflow-template.js';
import { GitHubAccount } from './github-account.js';
import { CloudStorage } from './cloud-storage.js';
import { UserCommitSetting } from './user-commit-setting.js';
import { Workgroup } from './workgroup.js';
import { Provider } from './provider.js';
import { Model } from './model.js';
import { Bot } from './bot.js';
import { WorkspaceBotMemory } from './workspace-bot-memory.js';
import { WorkspaceBotMemoryEvent } from './workspace-bot-memory-event.js';
import { KnowledgeBase } from './knowledge-base.js';
import { KnowledgeBaseDocument } from './knowledge-base-document.js';
import { KnowledgeBaseEvent } from './knowledge-base-event.js';
import { BotImChannelBinding } from './bot-im-channel-binding.js';
import { ImConversationMapping } from './im-conversation-mapping.js';
import { WORKSPACE_ID_COLLECTIONS } from '../migrations/015-team-workspaces.js';
import { runWithWorkspace, type WorkspaceContext } from '../services/workspace-context.js';

let server: MongoMemoryServer;

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-workspace-isolation-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(
    collections.map(async (collection) => {
      await collection.deleteMany({});
      await collection.dropIndexes().catch(() => undefined);
    }),
  );
});

const TENANT = '507f1f77bcf86cd7994390a1';
const WS_A = '507f1f77bcf86cd7994390b1';
const WS_B = '507f1f77bcf86cd7994390b2';
const WS_GLOBAL = '507f1f77bcf86cd7994390b3';
const BUILTIN_ID = new mongoose.Types.ObjectId();

const adminA: WorkspaceContext = {
  id: WS_A,
  tenantId: TENANT,
  type: 'normal',
  role: 'admin',
  readOnly: false,
  globalWorkspaceId: WS_GLOBAL,
};
const devA: WorkspaceContext = { ...adminA, role: 'developer' };
const devB: WorkspaceContext = { ...adminA, id: WS_B, role: 'developer' };
const devGlobal: WorkspaceContext = {
  id: WS_GLOBAL,
  tenantId: TENANT,
  type: 'global',
  role: 'developer',
  readOnly: true,
  globalWorkspaceId: WS_GLOBAL,
};

interface Case {
  name: string;
  model: mongoose.Model<unknown>;
  field: 'workspaceId' | 'resourceWorkspaceId';
  shared?: boolean;
  builtin?: boolean;
}

const CASES: Case[] = [
  { name: 'sessions', model: Session as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'controllers', model: Controller as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'controllerkeys', model: ControllerKey as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'cloudhosts', model: CloudHost as unknown as mongoose.Model<unknown>, field: 'resourceWorkspaceId' },
  { name: 'configuredworkflows', model: ConfiguredWorkflow as unknown as mongoose.Model<unknown>, field: 'resourceWorkspaceId' },
  { name: 'workflowinstances', model: WorkflowInstance as unknown as mongoose.Model<unknown>, field: 'resourceWorkspaceId' },
  { name: 'workflowtemplates', model: WorkflowTemplate as unknown as mongoose.Model<unknown>, field: 'resourceWorkspaceId', builtin: true },
  { name: 'githubaccounts', model: GitHubAccount as unknown as mongoose.Model<unknown>, field: 'workspaceId', shared: true },
  { name: 'providers', model: Provider as unknown as mongoose.Model<unknown>, field: 'workspaceId', shared: true },
  { name: 'models', model: Model as unknown as mongoose.Model<unknown>, field: 'workspaceId', shared: true },
  { name: 'bots', model: Bot as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'workspacebotmemories', model: WorkspaceBotMemory as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'workspacebotmemoryevents', model: WorkspaceBotMemoryEvent as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'botimchannelbindings', model: BotImChannelBinding as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
  { name: 'imconversationmappings', model: ImConversationMapping as unknown as mongoose.Model<unknown>, field: 'workspaceId' },
];

function isSharedType(name: string): boolean {
  return name === 'githubaccounts' || name === 'providers' || name === 'models';
}

/**
 * 真库直插绕过 Mongoose 校验，但**唯一索引仍然生效**。
 * 不同工作区的同构样本在 `keyId` / `keyHash` / `providerId+name` 等唯一索引上
 * 会因为缺省统一落成 null 而互相冲突（E11000），因此为每条样本注入唯一值。
 * 新增资源集合若带唯一索引，也需要在这里补齐。
 */
function uniqueSeedFields(name: string, seed: number): Record<string, unknown> {
  switch (name) {
    case 'controllers':
      return { keyId: new mongoose.Types.ObjectId() };
    case 'controllerkeys':
      return { keyHash: `workspace-isolation-key-${seed}` };
    case 'models':
      return {
        providerId: new mongoose.Types.ObjectId(),
        name: `workspace-isolation-model-${seed}`,
      };
    case 'bots':
      return {
        slug: `bot-${seed}`,
      };
    case 'workspacebotmemories':
      return {
        botId: new mongoose.Types.ObjectId(),
      };
    case 'workspacebotmemoryevents':
      return {
        botId: new mongoose.Types.ObjectId(),
        version: seed,
      };
    case 'botimchannelbindings':
      return {
        appConnectionId: new mongoose.Types.ObjectId(),
        channelId: `workspace-isolation-channel-${seed}`,
      };
    case 'imconversationmappings':
      return {
        appConnectionId: new mongoose.Types.ObjectId(),
        channelBindingId: new mongoose.Types.ObjectId(),
        botId: new mongoose.Types.ObjectId(),
        botSessionId: new mongoose.Types.ObjectId(),
        channelId: `workspace-isolation-channel-${seed}`,
        conversationKey: `workspace-isolation-conv-${seed}`,
      };
    default:
      return {};
  }
}

/**
 * T-WS 矩阵：11 集合 × 真实 Mongoose 查询中间件 × admin/developer 两档。
 * 断言：普通工作区仅见本工作区；共享型额外见本租户全局；全局上下文仅见全局；
 * 内置模板全工作区可见；角色不放大可见集（admin 通过切换工作区上下文直达）。
 */
describe('workspace-isolation 矩阵（T-WS，真库）', () => {
  it('迁移清单覆盖资源集合，且集合名与模型一致（Commit 设置已成员级，仅 015 历史回填保留）', () => {
    const modelCollections = CASES.map((item) => item.model.collection.name).sort();
    const migrationCollections = WORKSPACE_ID_COLLECTIONS.map((entry) => entry.collection)
      .filter((name) => name !== 'user_commit_settings')
      .sort();
    expect(migrationCollections).toEqual(
      modelCollections.filter(
        (name) => name !== 'providers' && name !== 'models' && name !== 'user_commit_settings',
      ),
    );
    // user_commit_settings 自本需求起为成员级（键 userId、无工作区维度），不参与工作区隔离矩阵
    expect(CASES).toHaveLength(15);
  });

  it.each(CASES)('$name：工作区 / 角色两档可见集', async (testCase) => {
    const collection = mongoose.connection.collection(testCase.model.collection.name);
    const stringField = testCase.name === 'githubaccounts' || testCase.name === 'user_commit_settings';
    const base = {
      tenantId: stringField ? TENANT : new mongoose.Types.ObjectId(TENANT),
      userId: new mongoose.Types.ObjectId(),
      scope: isSharedType(testCase.name) ? 'user' : undefined,
    };
    const ws = (id: string) => (stringField ? id : new mongoose.Types.ObjectId(id));
    const insertSample = (workspaceId: string, seed: number) =>
      collection.insertOne({
        ...base,
        ...uniqueSeedFields(testCase.name, seed),
        [testCase.field]: ws(workspaceId),
      });
    await insertSample(WS_A, 1);
    await insertSample(WS_B, 2);
    await insertSample(WS_GLOBAL, 3);
    if (testCase.builtin) {
      await collection.insertOne({
        _id: BUILTIN_ID,
        userId: null,
        tenantId: null,
        isBuiltin: true,
        name: '内置模板',
        resourceWorkspaceId: null,
      });
    }

    const count = (context: WorkspaceContext) =>
      runWithWorkspace(context, async () =>
        testCase.model.countDocuments(
          testCase.builtin
            ? { $or: [{ tenantId: base.tenantId }, { isBuiltin: true }] }
            : { tenantId: base.tenantId },
        ),
      );

    const expectedNormal = testCase.builtin ? 2 : isSharedType(testCase.name) ? 2 : 1;
    expect(await count(adminA)).toBe(expectedNormal);
    expect(await count(devA)).toBe(expectedNormal);
    // 不同工作区上下文只看到自身（不因角色放大）
    expect(await count(devB)).toBe(expectedNormal);
    // 全局上下文：共享型/模板只看到全局（+内置），独占型只看到全局
    const expectedGlobal = testCase.builtin ? 2 : 1;
    expect(await count(devGlobal)).toBe(expectedGlobal);
  });

  it('user_commit_settings 为成员级：无 workspaceId 维度、不挂 workspace-scope（T-WS 矩阵例外）', async () => {
    expect(UserCommitSetting.schema.path('workspaceId')).toBeUndefined();
    const collection = mongoose.connection.collection('user_commit_settings');
    await collection.insertMany([
      { userId: 'member-a', tenantId: String(TENANT), committerType: 'custom', customName: 'A', customEmail: 'a@example.com' },
      { userId: 'member-b', tenantId: String(TENANT), committerType: 'unset', customName: null, customEmail: null },
    ]);
    const count = () =>
      runWithWorkspace(devA, async () =>
        UserCommitSetting.countDocuments({ tenantId: TENANT }),
      );
    // 任意工作区上下文都看到同一份（成员级，不随工作区过滤）
    expect(await count()).toBe(2);
  });

  it('CloudStorage 工作区隔离（T-WSP2）：跨工作区不可见/不可写，且不修改迁移回填清单', async () => {
    // 计划期裁决 2：不修改 015 的 WORKSPACE_ID_COLLECTIONS，也不加入 TENANT_ID_COLLECTIONS
    expect(WORKSPACE_ID_COLLECTIONS.map((entry) => entry.collection)).not.toContain(
      'cloudstorages',
    );

    const collection = mongoose.connection.collection('cloudstorages');
    const tenantId = new mongoose.Types.ObjectId(TENANT);
    const insert = (workspaceId: string, nameKey: string) =>
      collection.insertOne({
        _id: new mongoose.Types.ObjectId(),
        name: nameKey,
        nameKey,
        sizeGi: 10,
        status: 'IDLE',
        tenantId,
        resourceWorkspaceId: new mongoose.Types.ObjectId(workspaceId),
        createdBy: new mongoose.Types.ObjectId(),
        pvcName: `zag-storage-${nameKey}`,
        destroyedAt: null,
      });
    await insert(WS_A, 'a');
    await insert(WS_B, 'b');
    await insert(WS_GLOBAL, 'g');
    const bDoc = await collection.findOne({ nameKey: 'b' });

    const count = (context: WorkspaceContext) =>
      runWithWorkspace(context, async () =>
        CloudStorage.countDocuments({ tenantId }),
      );
    expect(await count(adminA)).toBe(1);
    expect(await count(devB)).toBe(1);
    expect(await count(devGlobal)).toBe(1);

    // 跨工作区写入：save 路径拒绝（workspace not found）
    await expect(
      runWithWorkspace(devA, async () =>
        new CloudStorage({
          name: 'cross',
          nameKey: 'cross',
          sizeGi: 10,
          status: 'IDLE',
          tenantId,
          resourceWorkspaceId: new mongoose.Types.ObjectId(WS_B),
          createdBy: new mongoose.Types.ObjectId(),
          pvcName: 'zag-storage-cross',
        }).save(),
      ),
    ).rejects.toThrow('workspace not found');

    // 跨工作区更新：写过滤收敛到当前工作区（匹配为空）
    const updated = await runWithWorkspace(devA, async () =>
      CloudStorage.updateOne({ _id: bDoc?._id }, { $set: { name: 'hacked' } }),
    );
    expect(updated.modifiedCount).toBe(0);
    expect((await collection.findOne({ _id: bDoc?._id }))?.name).toBe('b');
  });

  it('工作流域字段名与项目工作区语义零冲突', () => {
    expect(WorkflowInstance.schema.path('workingDirectoryId')?.options.ref).toBe('WorkingDirectory');
    expect(WorkflowInstance.schema.path('resourceWorkspaceId')?.options.ref).toBe('Workspace');
    expect(CloudHost.schema.path('workingDirectoryId')?.options.ref).toBe('WorkingDirectory');
    expect(CloudHost.schema.path('resourceWorkspaceId')?.options.ref).toBe('Workspace');
    expect(Session.schema.path('workspaceId')?.options.ref).toBe('Workspace');
    expect(Session.schema.path('workingDirectoryId')?.options.ref).toBe('WorkingDirectory');
    expect(Workgroup.schema.path('workingDirectoryId')?.options.ref).toBe('WorkingDirectory');
    expect(Workgroup.schema.path('workspaceId')?.options.ref).toBe('Workspace');
  });

  it('三集合不挂作用域插件（不在迁移回填清单）', () => {
    const names = WORKSPACE_ID_COLLECTIONS.map((entry) => entry.collection);
    expect(names).not.toContain('tenantmembers');
    expect(names).not.toContain('workspaces');
    expect(names).not.toContain('workspacemembers');
  });

  it('知识库三集合不挂 workspace 插件：跨上下文读写不被过滤（#495 / D5）', async () => {
    const bases = mongoose.connection.collection('knowledgebases');
    const documents = mongoose.connection.collection('knowledgebasedocuments');
    const events = mongoose.connection.collection('knowledgebaseevents');
    await bases.insertMany([
      { tenantId: TENANT, workspaceId: WS_A, name: 'kb-a', permissionMode: 'NONE', createdBy: 'u' },
      { tenantId: TENANT, workspaceId: WS_B, name: 'kb-b', permissionMode: 'NONE', createdBy: 'u' },
      { tenantId: TENANT, workspaceId: WS_GLOBAL, name: 'kb-g', permissionMode: 'READ_ONLY', createdBy: 'u' },
    ]);
    await documents.insertMany([
      { tenantId: TENANT, knowledgeBaseId: BUILTIN_ID, path: '/a', title: 'a', createdBy: 'u', updatedBy: 'u' },
      { tenantId: TENANT, knowledgeBaseId: new mongoose.Types.ObjectId(), path: '/b', title: 'b', createdBy: 'u', updatedBy: 'u' },
      { tenantId: TENANT, knowledgeBaseId: new mongoose.Types.ObjectId(), path: '/c', title: 'c', createdBy: 'u', updatedBy: 'u' },
    ]);
    await events.insertMany([
      { tenantId: TENANT, knowledgeBaseId: BUILTIN_ID, path: '/a', op: 'CREATE', title: 'a', actorId: 'u', actorName: 'U' },
      { tenantId: TENANT, knowledgeBaseId: new mongoose.Types.ObjectId(), path: '/b', op: 'CREATE', title: 'b', actorId: 'u', actorName: 'U' },
      { tenantId: TENANT, knowledgeBaseId: new mongoose.Types.ObjectId(), path: '/c', op: 'CREATE', title: 'c', actorId: 'u', actorName: 'U' },
    ]);

    // 三集合都有 workspaceId 维度，但**不挂插件**：任意上下文都看到全部工作区行
    const models: Array<mongoose.Model<any>> = [
      KnowledgeBase as unknown as mongoose.Model<any>,
      KnowledgeBaseDocument as unknown as mongoose.Model<any>,
      KnowledgeBaseEvent as unknown as mongoose.Model<any>,
    ];
    for (const model of models) {
      expect(model.schema.path('workspaceId') ?? model.schema.path('tenantId')).toBeTruthy();
      const count = await runWithWorkspace(devA, () =>
        model.countDocuments({ tenantId: TENANT }),
      );
      expect(count).toBe(3);
    }

    // 跨工作区写入不被改写 / 不报错（全局库跨工作区可写的前提）
    const created = await runWithWorkspace(devA, () =>
      KnowledgeBase.create({
        tenantId: TENANT,
        workspaceId: WS_B,
        name: 'kb-cross',
        permissionMode: 'NONE',
        createdBy: 'u',
      }),
    );
    expect(String(created.workspaceId)).toBe(WS_B);
  });
});
