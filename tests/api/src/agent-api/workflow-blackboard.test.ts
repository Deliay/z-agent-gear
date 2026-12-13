/**
 * 黑板条目 updatedAt 投影 API 集成测试（API-WFUX1~8）。
 *
 * 可独立执行细则见 `docs/engineering/plan/20261211-feat-workflow-instance-ux-polish-api-spec.md`。
 * 前置：`aspire start`（agent-api + controller-api 就绪）+ `MONGODB_URI`（直连投影事实源）。
 *
 * 不变量（任一命中即失败）：
 * - 同一黑板块两次查询间 `updatedAt` 不得变化；
 * - `updatedAt` 必须来自 `blackboardUpdatedAt[key]` 或稳定实例时间链；
 * - `blackboard` key/value/顺序不得因投影修复变化；
 * - 他人实例不可见。
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import {
  BLACKBOARD_INSTANCE_QUERY,
  BLACKBOARD_INSTANCES_QUERY,
  HOME_WORKFLOW_INSTANCE_IDS_QUERY,
  HOME_WORKFLOW_INSTANCES_QUERY,
  HAS_MONGO,
  closeRedis,
  connectMongo,
  createBlackboardFixture,
  disconnectMongo,
  freezeInstanceTimestamps,
  gqlData,
  gqlRequest,
  readInstanceDoc,
  seedTrash,
  setBlackboardUpdatedAt,
  sleep,
  unsetBlackboardUpdatedAtKey,
  unsetBlackboardUpdatedAtMap,
  type BlackboardFixture,
} from './workflow-blackboard-support.js';
import { createFrontUser } from '../support/front-users.js';

if (!HAS_MONGO) {
  // eslint-disable-next-line no-console
  console.warn('workflow-blackboard API 套件已跳过（需 MONGODB_URI）');
}

interface BlackboardEntry {
  key: string;
  value: string;
  updatedAt: string;
}

interface InstanceBlackboard {
  id: string;
  nodes: Array<{ id: string; type: string; status: string }>;
  blackboard: BlackboardEntry[];
  blackboardTrash: BlackboardEntry[];
}

async function queryInstance(token: string, id: string): Promise<InstanceBlackboard> {
  const data = await gqlData<{ workflowInstance: InstanceBlackboard | null }>(
    BLACKBOARD_INSTANCE_QUERY,
    { id },
    token,
  );
  if (!data.workflowInstance) throw new Error(`workflowInstance(${id}) 返回 null`);
  return data.workflowInstance;
}

function entryOf(entries: BlackboardEntry[], key: string): BlackboardEntry {
  const entry = entries.find((item) => item.key === key);
  if (!entry) throw new Error(`黑板条目不存在: ${key}`);
  return entry;
}

/** 固定过去时刻（避免与「当前时间」混淆） */
const FROZEN_T0 = new Date('2026-01-02T03:04:05.000Z');
const FROZEN_CREATED_AT = new Date('2026-01-01T00:00:00.000Z');

describe.skipIf(!HAS_MONGO)('Workflow 黑板 updatedAt 投影 API (API-WFUX1~8)', () => {
  const fixtures: BlackboardFixture[] = [];

  async function fixture(tag: string, options: { completeHuman?: boolean } = {}): Promise<BlackboardFixture> {
    const created = await createBlackboardFixture(tag, options);
    fixtures.push(created);
    return created;
  }

  beforeAll(async () => {
    await connectMongo();
  }, 30_000);

  afterEach(() => {
    for (const created of fixtures.splice(0)) created.dispose();
  });

  afterAll(async () => {
    closeRedis();
    await disconnectMongo();
  });

  it(
    'API-WFUX1 真实写入的 updatedAt 来自持久化记录，两次查询逐字相等且非当前时间',
    async () => {
      const fx = await fixture('wfux1');
      const doc = await readInstanceDoc(fx.instanceId);
      const t1 = doc.blackboardUpdatedAt?.[fx.artifactKey];
      expect(t1, '引擎应写入 blackboardUpdatedAt[artifactKey]').toBeInstanceOf(Date);

      await sleep(1200);
      const first = await queryInstance(fx.token, fx.instanceId);
      await sleep(1200);
      const second = await queryInstance(fx.token, fx.instanceId);

      const firstEntry = entryOf(first.blackboard, fx.artifactKey);
      const secondEntry = entryOf(second.blackboard, fx.artifactKey);

      expect(firstEntry.updatedAt).toBe(t1!.toISOString());
      expect(secondEntry.updatedAt).toBe(firstEntry.updatedAt);
      expect(firstEntry.value).toBe(fx.artifactValue);
      // 排除「每次查询取当前时间」
      expect(Date.parse(firstEntry.updatedAt)).toBeLessThan(Date.now() - 1000);
    },
    90_000,
  );

  it(
    'API-WFUX2 条目被重新写入后 updatedAt 前移，value 与条目集合不变',
    async () => {
      const fx = await fixture('wfux2');
      const doc = await readInstanceDoc(fx.instanceId);
      const t1 = doc.blackboardUpdatedAt![fx.artifactKey];
      const t2 = new Date(t1.getTime() + 60_000);

      await setBlackboardUpdatedAt(fx.instanceId, fx.artifactKey, t2);
      const instance = await queryInstance(fx.token, fx.instanceId);
      const entry = entryOf(instance.blackboard, fx.artifactKey);

      expect(entry.updatedAt).toBe(t2.toISOString());
      expect(Date.parse(entry.updatedAt)).toBeGreaterThan(t1.getTime());
      expect(entry.value).toBe(fx.artifactValue);
      expect(instance.blackboard).toHaveLength(1);
    },
    90_000,
  );

  it(
    'API-WFUX3a 缺失键回退实例 updatedAt 且轮询稳定',
    async () => {
      const fx = await fixture('wfux3a');
      await unsetBlackboardUpdatedAtKey(fx.instanceId, fx.artifactKey);
      await freezeInstanceTimestamps(fx.instanceId, { updatedAt: FROZEN_T0 });

      const first = await queryInstance(fx.token, fx.instanceId);
      await sleep(1200);
      const second = await queryInstance(fx.token, fx.instanceId);

      const firstEntry = entryOf(first.blackboard, fx.artifactKey);
      expect(firstEntry.updatedAt).toBe(FROZEN_T0.toISOString());
      expect(entryOf(second.blackboard, fx.artifactKey).updatedAt).toBe(FROZEN_T0.toISOString());
    },
    90_000,
  );

  it(
    'API-WFUX3b 实例 updatedAt 缺失时回退 createdAt',
    async () => {
      const fx = await fixture('wfux3b');
      await unsetBlackboardUpdatedAtKey(fx.instanceId, fx.artifactKey);
      await freezeInstanceTimestamps(fx.instanceId, {
        updatedAt: null,
        createdAt: FROZEN_CREATED_AT,
      });

      const first = await queryInstance(fx.token, fx.instanceId);
      await sleep(1200);
      const second = await queryInstance(fx.token, fx.instanceId);

      expect(entryOf(first.blackboard, fx.artifactKey).updatedAt).toBe(FROZEN_CREATED_AT.toISOString());
      expect(entryOf(second.blackboard, fx.artifactKey).updatedAt).toBe(FROZEN_CREATED_AT.toISOString());
    },
    90_000,
  );

  it(
    'API-WFUX3c 实例时间均缺失时返回可解析 ISO 且请求不报错（防御分支）',
    async () => {
      const fx = await fixture('wfux3c');
      await unsetBlackboardUpdatedAtKey(fx.instanceId, fx.artifactKey);
      await freezeInstanceTimestamps(fx.instanceId, { updatedAt: null, createdAt: null });

      const instance = await queryInstance(fx.token, fx.instanceId);
      const updatedAt = entryOf(instance.blackboard, fx.artifactKey).updatedAt;

      expect(typeof updatedAt).toBe('string');
      expect(Number.isNaN(Date.parse(updatedAt))).toBe(false);
    },
    90_000,
  );

  it(
    'API-WFUX4 黑板与垃圾桶按各自 key 取更新时间，互不覆盖',
    async () => {
      const fx = await fixture('wfux4');
      const doc = await readInstanceDoc(fx.instanceId);
      const t1 = doc.blackboardUpdatedAt![fx.artifactKey];
      const trashKey = '人工移除-产物-草稿';
      const t2 = new Date(t1.getTime() + 120_000);
      await seedTrash(fx.instanceId, { key: trashKey, value: '草稿内容', at: t2 });

      const instance = await queryInstance(fx.token, fx.instanceId);

      const artifact = entryOf(instance.blackboard, fx.artifactKey);
      const trash = entryOf(instance.blackboardTrash, trashKey);
      expect(artifact.updatedAt).toBe(t1.toISOString());
      expect(trash.updatedAt).toBe(t2.toISOString());
      expect(trash.value).toBe('草稿内容');
      expect(artifact.updatedAt).not.toBe(trash.updatedAt);
    },
    90_000,
  );

  it(
    'API-WFUX5 单实例 / 列表 / 首页三条 .lean() 路径同口径',
    async () => {
      const fx = await fixture('wfux5');
      const doc = await readInstanceDoc(fx.instanceId);
      const persisted = doc.blackboardUpdatedAt![fx.artifactKey].toISOString();

      const single = await queryInstance(fx.token, fx.instanceId);

      const listedData = await gqlData<{
        workflowInstances: {
          items: Array<{ id: string; blackboard: BlackboardEntry[]; blackboardTrash: BlackboardEntry[] }>;
          nextCursor: string | null;
          hasNextPage: boolean;
        };
      }>(BLACKBOARD_INSTANCES_QUERY, { workspaceId: fx.workspaceId }, fx.token);
      const listed = listedData.workflowInstances.items.find((item) => item.id === fx.instanceId);
      expect(listed, '列表查询应包含该实例').toBeDefined();

      const homeData = await gqlData<{
        homeOverview: { workflowInstances: Array<{ id: string; blackboard: BlackboardEntry[] }> };
      }>(HOME_WORKFLOW_INSTANCES_QUERY, undefined, fx.token);
      const home = homeData.homeOverview.workflowInstances.find((item) => item.id === fx.instanceId);
      expect(home, '首页聚合应包含该实例').toBeDefined();

      const values = [
        entryOf(single.blackboard, fx.artifactKey),
        entryOf(listed!.blackboard, fx.artifactKey),
        entryOf(home!.blackboard, fx.artifactKey),
      ];
      for (const entry of values) {
        expect(entry.updatedAt).toBe(persisted);
        expect(entry.value).toBe(fx.artifactValue);
      }
    },
    90_000,
  );

  it(
    'API-WFUX6 首页聚合 nodes { id type status } 与单实例同口径，可判定 HUMAN 待审批',
    async () => {
      // 不完成人类节点：HUMAN READY / AI INITIALIZING（索引页四档分桶数据来源）
      const fx = await fixture('wfux6', { completeHuman: false });

      const single = await queryInstance(fx.token, fx.instanceId);
      const homeData = await gqlData<{
        homeOverview: {
          workflowInstances: Array<{ id: string; nodes: Array<{ id: string; type: string; status: string }> }>;
        };
      }>(HOME_WORKFLOW_INSTANCES_QUERY, undefined, fx.token);
      const home = homeData.homeOverview.workflowInstances.find((item) => item.id === fx.instanceId);
      expect(home, '首页聚合应包含该实例').toBeDefined();

      const normalize = (nodes: Array<{ id: string; type: string; status: string }>) =>
        nodes.map((node) => ({ id: node.id, type: node.type, status: node.status }));
      expect(normalize(home!.nodes)).toEqual(normalize(single.nodes));

      expect(normalize(home!.nodes).some((node) => node.type === 'HUMAN' && node.status === 'READY')).toBe(true);
      expect(normalize(home!.nodes).some((node) => node.type === 'AI' && node.status !== 'READY')).toBe(true);
    },
    90_000,
  );

  it(
    'API-WFUX7 未登录 / 越权 / 跨用户零回归',
    async () => {
      const fx = await fixture('wfux7');

      // ① 未登录
      const anonymous = await gqlRequest(BLACKBOARD_INSTANCE_QUERY, { id: fx.instanceId });
      const anonymousBody = await anonymous.json();
      expect(anonymousBody.errors?.[0]?.message).toBe('Not authenticated');

      // ② 他人实例不可见（不泄漏存在性）
      const { token: otherToken } = await createFrontUser();
      const otherData = await gqlData<{ workflowInstance: InstanceBlackboard | null }>(
        BLACKBOARD_INSTANCE_QUERY,
        { id: fx.instanceId },
        otherToken,
      );
      expect(otherData.workflowInstance).toBeNull();

      // ③ 他人首页聚合不含本实例
      const otherHome = await gqlData<{ homeOverview: { workflowInstances: Array<{ id: string }> } }>(
        HOME_WORKFLOW_INSTANCE_IDS_QUERY,
        undefined,
        otherToken,
      );
      expect(otherHome.homeOverview.workflowInstances.map((item) => item.id)).not.toContain(fx.instanceId);
    },
    90_000,
  );

  it(
    'API-WFUX8 blackboardUpdatedAt 整表缺失不崩，条目完整且回退稳定实例时间',
    async () => {
      const fx = await fixture('wfux8');
      const trashKey = '人工移除-产物-草稿';
      await seedTrash(fx.instanceId, { key: trashKey, value: '草稿内容', at: new Date() });
      await unsetBlackboardUpdatedAtMap(fx.instanceId);
      await freezeInstanceTimestamps(fx.instanceId, { updatedAt: FROZEN_T0 });

      const first = await queryInstance(fx.token, fx.instanceId);
      await sleep(1200);
      const second = await queryInstance(fx.token, fx.instanceId);

      expect(first.blackboard.map((entry) => entry.key)).toEqual([fx.artifactKey]);
      expect(first.blackboard.map((entry) => entry.value)).toEqual([fx.artifactValue]);
      expect(entryOf(first.blackboard, fx.artifactKey).updatedAt).toBe(FROZEN_T0.toISOString());
      expect(entryOf(second.blackboard, fx.artifactKey).updatedAt).toBe(FROZEN_T0.toISOString());

      expect(first.blackboardTrash.map((entry) => entry.key)).toEqual([trashKey]);
      expect(entryOf(first.blackboardTrash, trashKey).updatedAt).toBe(FROZEN_T0.toISOString());
      expect(entryOf(second.blackboardTrash, trashKey).updatedAt).toBe(FROZEN_T0.toISOString());
    },
    90_000,
  );
});
