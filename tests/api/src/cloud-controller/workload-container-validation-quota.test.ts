import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import mongoose from 'mongoose';

/**
 * 云容器基础镜像依赖校验与执行计划配额修复 - cloud-controller 内部 REST API 集成测试
 * 用例：API-WCVQ-CC1 ~ API-WCVQ-CC5（见 docs/engineering/plan/20270102-fix-workload-container-validation-quota-api-spec.md）。
 */
const BASE = process.env.CLOUD_CONTROLLER_URL || 'http://localhost:10004';
const TOKEN = process.env.CLOUD_CONTROLLER_INTERNAL_TOKEN;
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

function req(path: string, init: RequestInit = {}, withAuth = true): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (withAuth) headers.Authorization = `Bearer ${TOKEN}`;
  return fetch(`${BASE}${path}`, { ...init, headers });
}

async function mongoDb(): Promise<mongoose.mongo.Db> {
  if (mongoose.connection.readyState === 0) await mongoose.connect(process.env.MONGODB_URI!);
  const db = mongoose.connection.db;
  if (!db) throw new Error('MongoDB connection not ready');
  return db;
}

function uniqueSuffix(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

interface Definition {
  id: string;
  objectId: mongoose.Types.ObjectId;
}

describe.skipIf(!TOKEN || !HAS_MONGO)(
  'API-WCVQ cloud-controller workload container validation & quota',
  () => {
    let db: mongoose.mongo.Db;
    let suffix = '';
    const fixtureIds: mongoose.Types.ObjectId[] = [];
    const cleanupContainerIds: string[] = [];
    /** 运行期用例容器（在线、无真实 worker）直接走 DB 清理，避免等待销毁宽限期。 */
    const directOnlyIds = new Set<string>();

    let containerA: Definition;
    let stdDepA: Definition;
    let tenExec: Definition[] = [];
    let leaves: Definition[] = [];
    let rootTooMany: Definition;
    let rootQuotaRuntime: Definition;

    async function insertWorkload(input: {
      initScript?: string | null;
      postScript?: string | null;
      workloadKind: 'standard' | 'container';
      dependsOnWorkloadIds?: mongoose.Types.ObjectId[];
      containerKey?: string | null;
      containerImage?: string | null;
      paramSchema?: unknown[];
    }): Promise<Definition> {
      const objectId = new mongoose.Types.ObjectId();
      const id = objectId.toString();
      const now = new Date();
      await db.collection('cloudworkloads').insertOne({
        _id: objectId,
        name: `wcvq-cc-${suffix}-${id}`,
        initScript: input.initScript ?? null,
        postScript: input.postScript ?? null,
        paramSchema: input.paramSchema ?? [],
        dependsOnWorkloadIds: input.dependsOnWorkloadIds ?? [],
        workloadKind: input.workloadKind,
        containerKey: input.containerKey ?? null,
        containerImage: input.containerImage ?? null,
        harnessType: null,
        harnessKey: null,
        isPreset: false,
        visibility: 'public',
        visibleTenantIds: [],
        createdAt: now,
        updatedAt: now,
      });
      fixtureIds.push(objectId);
      return { id, objectId };
    }

    async function cleanupContainer(id: string): Promise<void> {
      if (!directOnlyIds.has(id)) {
        await req(`/internal/containers/${id}`, { method: 'DELETE' }).catch(() => {});
      }
      directOnlyIds.delete(id);
      const objectId = new mongoose.Types.ObjectId(id);
      await db
        .collection('cloudworkloadlogs')
        .deleteMany({ containerId: objectId })
        .catch(() => {});
      await db
        .collection('cloudcontainers')
        .deleteOne({ _id: objectId })
        .catch(() => {});
      const index = cleanupContainerIds.indexOf(id);
      if (index >= 0) cleanupContainerIds.splice(index, 1);
    }

    async function createIdleContainer(directOnly = false): Promise<string> {
      const res = await req('/internal/containers', {
        method: 'POST',
        body: JSON.stringify({ purpose: 'idle' }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      cleanupContainerIds.push(body.id);
      if (directOnly) directOnlyIds.add(body.id);
      return body.id;
    }

    async function forceOnline(id: string): Promise<void> {
      await db.collection('cloudcontainers').updateOne(
        { _id: new mongoose.Types.ObjectId(id) },
        { $set: { status: 'online', connectedAt: new Date() } },
      );
    }

    beforeAll(async () => {
      db = await mongoDb();
      suffix = uniqueSuffix();

      containerA = await insertWorkload({
        workloadKind: 'container',
        initScript: 'echo forbidden-container-script',
        postScript: null,
        containerKey: `qa-container-${suffix}`,
        containerImage: `registry.example.test/qa-worker:${suffix}`,
      });
      stdDepA = await insertWorkload({
        workloadKind: 'standard',
        initScript: 'echo dep',
        dependsOnWorkloadIds: [containerA.objectId],
      });
      leaves = [];
      for (let i = 0; i < 10; i += 1) {
        leaves.push(
          await insertWorkload({
            workloadKind: 'standard',
            initScript: `echo leaf-${i}`,
          }),
        );
      }
      tenExec = [];
      for (let i = 0; i < 10; i += 1) {
        tenExec.push(
          await insertWorkload({
            workloadKind: 'standard',
            initScript: `echo exec-${i}`,
            dependsOnWorkloadIds: [containerA.objectId],
          }),
        );
      }
      rootTooMany = await insertWorkload({
        workloadKind: 'standard',
        initScript: 'echo too-many',
        dependsOnWorkloadIds: [
          ...leaves.map((leaf) => leaf.objectId),
          containerA.objectId,
        ],
      });
      rootQuotaRuntime = await insertWorkload({
        workloadKind: 'standard',
        initScript: 'echo root',
        dependsOnWorkloadIds: [
          ...leaves.slice(0, 9).map((leaf) => leaf.objectId),
          containerA.objectId,
        ],
      });
    }, 60_000);

    afterEach(async () => {
      while (cleanupContainerIds.length > 0) {
        await cleanupContainer(cleanupContainerIds[0]!);
      }
    });

    afterAll(async () => {
      if (!db) return;
      if (fixtureIds.length > 0) {
        await db
          .collection('cloudworkloads')
          .deleteMany({ _id: { $in: fixtureIds } })
          .catch(() => {});
      }
    }, 60_000);

    it('API-WCVQ-CC1: explicit workloadPlan containing a container entry returns 400 generic message without creating a container', async () => {
      const before = await db.collection('cloudcontainers').countDocuments();
      const logBefore = await db.collection('cloudworkloadlogs').countDocuments();
      const plans: Array<Record<string, unknown>> = [
        {
          workloadPlan: [
            { workloadId: containerA.id, params: {}, implicit: false, required: false },
          ],
        },
        {
          workloadPlan: [
            { workloadId: stdDepA.id, params: {}, implicit: false, required: false },
            { workloadId: containerA.id, params: {}, implicit: false, required: false },
          ],
        },
        {
          workloadIds: [containerA.id],
          workloadPlan: [
            { workloadId: containerA.id, params: {}, implicit: false, required: false },
          ],
        },
      ];
      for (const body of plans) {
        const res = await req('/internal/containers', {
          method: 'POST',
          body: JSON.stringify({ purpose: 'idle', ...body }),
        });
        expect(res.status).toBe(400);
        await expect(res.json()).resolves.toEqual({
          error: 'INVALID_WORKLOAD',
          message: 'workloadPlan 非法（须为已展开、去重且不超过 10 个条目的数组）',
        });
      }
      expect(await db.collection('cloudcontainers').countDocuments()).toBe(before);
      expect(await db.collection('cloudworkloadlogs').countDocuments()).toBe(logBefore);
    }, 30_000);

    it('API-WCVQ-CC2: workloadIds fallback skips container dependencies, respects quota, and rejects >10 executables', async () => {
      const ids = tenExec.map((item) => item.id);
      const res = await req('/internal/containers', {
        method: 'POST',
        body: JSON.stringify({ purpose: 'idle', workloadIds: ids }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        id: string;
        workloadIds: string[];
        workloadPlan: Array<{
          workloadId: string;
          params: Record<string, unknown>;
          implicit: boolean;
          required: boolean;
        }>;
        containerKey: string | null;
      };
      cleanupContainerIds.push(body.id);
      expect(body.workloadPlan).toHaveLength(10);
      expect(new Set(body.workloadPlan.map((entry) => entry.workloadId))).toEqual(new Set(ids));
      expect(body.workloadPlan.some((entry) => entry.workloadId === containerA.id)).toBe(false);
      for (const entry of body.workloadPlan) {
        expect(entry.params).toBeTypeOf('object');
        expect(typeof entry.implicit).toBe('boolean');
        expect(entry.required).toBe(false);
      }
      expect(body.workloadIds).toEqual(ids);
      expect(body.containerKey).toBeNull();

      const doc = await db
        .collection('cloudcontainers')
        .findOne({ _id: new mongoose.Types.ObjectId(body.id) });
      expect(((doc?.workloadPlan ?? []) as unknown[]).length).toBe(10);
      expect((doc?.workloadIds ?? []).map(String)).toEqual(ids);
      expect(doc?.status).toBeTypeOf('string');

      await cleanupContainer(body.id);

      const beforeCount = await db.collection('cloudcontainers').countDocuments();
      const tooMany = await req('/internal/containers', {
        method: 'POST',
        body: JSON.stringify({ purpose: 'idle', workloadIds: [rootTooMany.id] }),
      });
      expect(tooMany.status).toBe(400);
      await expect(tooMany.json()).resolves.toEqual({
        error: 'INVALID_WORKLOAD',
        message: 'expanded workloads exceed 10',
      });
      expect(await db.collection('cloudcontainers').countDocuments()).toBe(beforeCount);
    }, 60_000);

    it('API-WCVQ-CC3: workloadIds containing only container nodes returns an empty plan and preserves selection order', async () => {
      const res = await req('/internal/containers', {
        method: 'POST',
        body: JSON.stringify({ purpose: 'idle', workloadIds: [containerA.id] }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        id: string;
        workloadIds: string[];
        workloadPlan: unknown[];
        containerKey: string | null;
        status: string;
      };
      cleanupContainerIds.push(body.id);
      expect(body.workloadPlan).toEqual([]);
      expect(body.workloadIds).toEqual([containerA.id]);
      expect(body.containerKey).toBeNull();
      expect(['creating', 'connecting']).toContain(body.status);

      const doc = await db
        .collection('cloudcontainers')
        .findOne({ _id: new mongoose.Types.ObjectId(body.id) });
      expect((doc?.workloadPlan ?? []) as unknown[]).toEqual([]);
      expect((doc?.workloadIds ?? []).map(String)).toEqual([containerA.id]);
      expect(
        await db
          .collection('cloudworkloadlogs')
          .countDocuments({ containerId: new mongoose.Types.ObjectId(body.id) }),
      ).toBe(0);
      await cleanupContainer(body.id);
    }, 60_000);

    it('API-WCVQ-CC4: runtime install rejects container target with explicit message and no side effects', async () => {
      const containerId = await createIdleContainer(true);
      await forceOnline(containerId);
      const objectId = new mongoose.Types.ObjectId(containerId);
      const logsBefore = await db
        .collection('cloudworkloadlogs')
        .countDocuments({ containerId: objectId });
      expect(logsBefore).toBe(0);

      const res = await req(`/internal/containers/${containerId}/workloads`, {
        method: 'POST',
        body: JSON.stringify({ workloadId: containerA.id, source: 'user' }),
      });
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({
        error: 'INVALID_WORKLOAD',
        message: 'container workload cannot be installed at runtime',
      });
      expect(
        await db
          .collection('cloudworkloadlogs')
          .countDocuments({ containerId: objectId }),
      ).toBe(0);
      const doc = await db.collection('cloudcontainers').findOne({ _id: objectId });
      expect(doc?.status).toBe('online');
    }, 60_000);

    it('API-WCVQ-CC5: runtime install skips container dependencies and allows 10 executable entries', async () => {
      const c1 = await createIdleContainer(true);
      await forceOnline(c1);
      const c1Obj = new mongoose.Types.ObjectId(c1);
      const simple = await req(`/internal/containers/${c1}/workloads`, {
        method: 'POST',
        body: JSON.stringify({ workloadId: stdDepA.id, source: 'user' }),
      });
      expect(simple.status).toBe(200);
      const simpleBody = (await simple.json()) as {
        batchId: string;
        items: Array<{ logId: string; workloadId: string; workloadName: string }>;
      };
      expect(typeof simpleBody.batchId).toBe('string');
      expect(simpleBody.items).toHaveLength(1);
      expect(simpleBody.items[0]!.workloadId).toBe(stdDepA.id);
      expect(simpleBody.items.some((item) => item.workloadId === containerA.id)).toBe(false);
      const c1Logs = await db
        .collection('cloudworkloadlogs')
        .find({ containerId: c1Obj })
        .toArray();
      expect(c1Logs).toHaveLength(1);
      expect(c1Logs.map((log) => String(log.workloadId))).toEqual([stdDepA.id]);

      const c2 = await createIdleContainer(true);
      await forceOnline(c2);
      const quota = await req(`/internal/containers/${c2}/workloads`, {
        method: 'POST',
        body: JSON.stringify({ workloadId: rootQuotaRuntime.id, source: 'user', params: {} }),
      });
      expect(quota.status).toBe(200);
      const quotaBody = (await quota.json()) as {
        batchId: string;
        items: Array<{ logId: string; workloadId: string; workloadName: string }>;
      };
      expect(quotaBody.items).toHaveLength(10);
      const quotaIds = new Set(quotaBody.items.map((item) => item.workloadId));
      expect(quotaIds.has(containerA.id)).toBe(false);
      expect(quotaIds.has(rootQuotaRuntime.id)).toBe(true);
      for (const leaf of leaves.slice(0, 9)) {
        expect(quotaIds.has(leaf.id)).toBe(true);
      }
      const quotaLogs = await db
        .collection('cloudworkloadlogs')
        .find({ containerId: new mongoose.Types.ObjectId(c2) })
        .toArray();
      expect(quotaLogs).toHaveLength(10);
      expect(quotaLogs.some((log) => String(log.workloadId) === containerA.id)).toBe(false);
    }, 90_000);
  },
);
