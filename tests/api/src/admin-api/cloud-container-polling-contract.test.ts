import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import {
  adminGql,
  adminGqlRequest,
  ensureAdminLogin,
  type GqlResult,
} from './helpers.js';

/**
 * 云容器管理页轮询优化与术语一致性（Issue #852）API 契约回归套件：API-CCT1~7。
 *
 * 本需求零后端生产代码改动、零契约变更；本套件锁定前端轮询派生、终态守卫与日志收敛
 * 所依赖的既有 admin GraphQL 语义（contracts/admin-cloud-container.graphql、
 * contracts/admin-cloud-workload.graphql）。在现有后端基线上应直接通过。
 *
 * 直写白名单：仅 cloudcontainers（本套件直插夹具）与 cloudworkloadlogs（本套件直插夹具
 * 及模拟执行推进的收敛更新）；不直写 cloudworkloads / cloudstorages / cloudhosts / 账号权限数据。
 */

const START = `
  mutation AdminStartCloudContainer($purpose: CloudContainerPurpose!, $workloadIds: [ID!]) {
    adminStartCloudContainer(purpose: $purpose, workloadIds: $workloadIds) {
      id
      name
      status
      purpose
      createdAt
      workloads { id name }
      currentWorkloadName
    }
  }
`;

const DESTROY = `
  mutation AdminDestroyCloudContainer($id: ID!) {
    adminDestroyCloudContainer(id: $id)
  }
`;

/** 与 admin-web ADMIN_CLOUD_CONTAINERS 一致：列表与控制面健康同一次请求。 */
const LIST_WITH_CONTROL_PLANE = `
  query AdminCloudContainers {
    adminCloudContainers {
      id
      name
      status
      purpose
      refId
      createdAt
      connectedAt
      exitedAt
      exitReason
      workloads { id name }
      currentWorkloadName
    }
    adminCloudContainerControlPlane { online message }
  }
`;

/** 与 admin-web ADMIN_CLOUD_WORKLOAD_LOGS 一致的全字段日志查询。 */
const LOGS = `
  query AdminCloudContainerWorkloadLogs($containerId: ID!) {
    adminCloudContainerWorkloadLogs(containerId: $containerId) {
      id
      containerId
      workloadId
      workloadName
      phase
      status
      script
      params
      required
      exitCode
      log
      startedAt
      finishedAt
    }
  }
`;

const INTROSPECT_ENUM = `
  query IntrospectEnum($name: String!) {
    __type(name: $name) {
      name
      enumValues { name }
    }
  }
`;

const GRAPHQL_DOCS = {
  START,
  DESTROY,
  LIST_WITH_CONTROL_PLANE,
  LOGS,
  INTROSPECT_ENUM,
} as const;

const CONTAINER_STATUS_VALUES = [
  'CREATING',
  'CONNECTING',
  'INITIALIZING',
  'ONLINE',
  'EXITED',
  'DESTROYING',
  'FAILED',
];

const WORKLOAD_LOG_STATUS_VALUES = ['PENDING', 'RUNNING', 'SUCCESS', 'FAILED', 'TIMEOUT'];

interface ContainerRow {
  id: string;
  name: string;
  status: string;
  purpose: string;
  refId: string | null;
  createdAt: string;
  connectedAt: string | null;
  exitedAt: string | null;
  exitReason: string | null;
  workloads: Array<{ id: string; name: string }>;
  currentWorkloadName: string | null;
}

interface LogRow {
  id: string;
  containerId: string;
  workloadId: string;
  workloadName: string;
  phase: string;
  status: string;
  script: string;
  params: Record<string, unknown>;
  required: boolean;
  exitCode: number | null;
  log: string;
  startedAt: string | null;
  finishedAt: string | null;
}

interface ListWithControlPlaneData {
  adminCloudContainers: ContainerRow[];
  adminCloudContainerControlPlane: { online: boolean; message: string | null };
}

const HAS_MONGO = Boolean(process.env.MONGODB_URI);

let mongoDb: mongoose.mongo.Db | null = null;

/** 惰性连接共享 Mongo；MONGODB_URI 缺省返回 null，相关用例显式 skip。 */
async function ensureMongo(): Promise<mongoose.mongo.Db | null> {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri);
  mongoDb = mongoose.connection.db ?? null;
  return mongoDb;
}

let suffixSeq = 0;
function uniqueSuffix(): string {
  suffixSeq += 1;
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}-${suffixSeq}`;
}

interface SeedContainerOverrides {
  name?: string;
  namespace?: string;
  image?: string;
  status?: 'creating' | 'connecting' | 'initializing' | 'online' | 'exited' | 'destroying' | 'failed';
  purpose?: 'idle' | 'harness' | 'admin-task' | 'workflow' | 'session';
  refId?: string | null;
  connectedAt?: Date | null;
  exitedAt?: Date | null;
  exitReason?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** 直插 cloudcontainers 夹具，返回字符串 `_id`。 */
async function seedCloudContainer(
  db: mongoose.mongo.Db,
  overrides: SeedContainerOverrides = {},
): Promise<string> {
  const now = new Date();
  const _id = new mongoose.Types.ObjectId();
  await db.collection('cloudcontainers').insertOne({
    _id,
    name: overrides.name ?? `contract-polling-${uniqueSuffix()}`,
    namespace: overrides.namespace ?? 'zag-test',
    image: overrides.image ?? 'test-image',
    status: overrides.status ?? 'creating',
    purpose: overrides.purpose ?? 'idle',
    refId: overrides.refId ?? null,
    connectedAt: overrides.connectedAt ?? null,
    exitedAt: overrides.exitedAt ?? null,
    exitReason: overrides.exitReason ?? null,
    workloadIds: [],
    workloadPlan: [],
    currentWorkloadName: null,
    createdAt: overrides.createdAt ?? now,
    updatedAt: overrides.updatedAt ?? now,
  });
  return _id.toString();
}

interface SeedWorkloadLogInput {
  workloadName: string;
  phase: 'init' | 'post';
  status: 'pending' | 'running' | 'success' | 'failed' | 'timeout';
  script?: string;
  params?: Record<string, unknown>;
  required?: boolean;
  exitCode?: number | null;
  log?: string;
  startedAt?: Date | null;
  finishedAt?: Date | null;
  createdAt: Date;
  updatedAt?: Date;
  _id?: mongoose.Types.ObjectId;
}

/** 按给定顺序直插 cloudworkloadlogs（`_id` 可显式指定，便于后续收敛更新/清理）。 */
async function seedWorkloadLogs(
  db: mongoose.mongo.Db,
  containerId: string,
  records: SeedWorkloadLogInput[],
): Promise<mongoose.Types.ObjectId[]> {
  const containerObjectId = new mongoose.Types.ObjectId(containerId);
  const ids: mongoose.Types.ObjectId[] = [];
  const docs = records.map((record) => {
    const _id = record._id ?? new mongoose.Types.ObjectId();
    ids.push(_id);
    const updatedAt = record.updatedAt ?? record.createdAt;
    return {
      _id,
      containerId: containerObjectId,
      workloadId: new mongoose.Types.ObjectId(),
      workloadName: record.workloadName,
      phase: record.phase,
      status: record.status,
      script: record.script ?? '',
      params: record.params ?? {},
      required: record.required ?? false,
      exitCode: record.exitCode ?? null,
      log: record.log ?? '',
      startedAt: record.startedAt ?? null,
      finishedAt: record.finishedAt ?? null,
      createdAt: record.createdAt,
      updatedAt,
    };
  });
  if (docs.length > 0) await db.collection('cloudworkloadlogs').insertMany(docs);
  return ids;
}

async function deleteWorkloadLogsByContainer(
  db: mongoose.mongo.Db,
  containerIds: string[],
): Promise<void> {
  if (containerIds.length === 0) return;
  await db.collection('cloudworkloadlogs').deleteMany({
    containerId: { $in: containerIds.map((id) => new mongoose.Types.ObjectId(id)) },
  });
}

async function deleteCloudContainersByIds(
  db: mongoose.mongo.Db,
  ids: string[],
): Promise<void> {
  if (ids.length === 0) return;
  await db.collection('cloudcontainers').deleteMany({
    _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) },
  });
}

async function forceContainerStatus(
  db: mongoose.mongo.Db,
  id: string,
  status: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  await db
    .collection('cloudcontainers')
    .updateOne(
      { _id: new mongoose.Types.ObjectId(id) },
      { $set: { status, updatedAt: new Date(), ...extra } },
    );
}

async function readCloudContainer(
  db: mongoose.mongo.Db,
  id: string,
): Promise<Record<string, unknown> | null> {
  return db
    .collection('cloudcontainers')
    .findOne({ _id: new mongoose.Types.ObjectId(id) });
}

async function readWorkloadLogs(
  db: mongoose.mongo.Db,
  containerId: string,
): Promise<Array<Record<string, unknown>>> {
  return db
    .collection('cloudworkloadlogs')
    .find({ containerId: new mongoose.Types.ObjectId(containerId) })
    .sort({ createdAt: 1, _id: 1 })
    .toArray();
}

async function expectNotAuthenticated(
  query: string,
  variables?: Record<string, unknown>,
): Promise<void> {
  // 缺失 Authorization 与非法 Bearer 两种鉴权失败形态
  for (const token of [undefined, 'invalid-admin-token'] as const) {
    const res = await adminGqlRequest(query, variables, token);
    // 鉴权失败不得表现为 5xx/内部错误
    expect(res.status).toBeLessThan(500);
    const body = (await res.json()) as GqlResult<Record<string, unknown>>;
    expect(body.errors?.length, JSON.stringify(body)).toBeGreaterThan(0);
    expect(body.errors![0].message).toBe('Not authenticated');
    const errorText = JSON.stringify(body.errors);
    expect(errorText).not.toContain('INTERNAL_SERVER_ERROR');
    expect(errorText).not.toContain('ENOENT');
    expect(errorText).not.toContain('MongoServerError');
    // 不得返回有效业务数据（字段缺失或为 null）
    expect(body.data?.adminCloudContainers ?? null).toBeNull();
    expect(body.data?.adminCloudContainerControlPlane ?? null).toBeNull();
    expect(body.data?.adminCloudContainerWorkloadLogs ?? null).toBeNull();
    expect(body.data?.adminStartCloudContainer ?? null).toBeNull();
    expect(body.data?.adminDestroyCloudContainer ?? null).toBeNull();
  }
}

describe('Admin Cloud Container Polling Contract API (API-CCT1~7)', () => {
  let token = '';
  let seededContainerIds: string[] = [];
  let startedContainerIds: string[] = [];

  beforeAll(async () => {
    token = await ensureAdminLogin();
  });

  afterEach(async () => {
    const db = HAS_MONGO ? await ensureMongo() : null;
    // 清理顺序：先删本用例 cloudworkloadlogs → 再销毁经 API 启动的容器 → 最后删除直插夹具
    if (db) {
      try {
        await deleteWorkloadLogsByContainer(db, [...seededContainerIds, ...startedContainerIds]);
      } catch (err) {
        console.warn('[cloud-container-polling-contract] cleanup logs failed:', err);
      }
    }
    while (startedContainerIds.length > 0) {
      const id = startedContainerIds.pop()!;
      try {
        if (db) {
          // 在线夹具在清理前清除 connectedAt，避免销毁路径等待 shutdown 宽限期（仅清理夹具状态）
          const doc = await readCloudContainer(db, id);
          if (doc && doc.connectedAt !== null && doc.connectedAt !== undefined) {
            await db
              .collection('cloudcontainers')
              .updateOne({ _id: new mongoose.Types.ObjectId(id) }, { $set: { connectedAt: null } });
          }
        }
        await adminGql(DESTROY, { id }, token).catch(() => {});
      } catch (err) {
        console.warn('[cloud-container-polling-contract] cleanup started container failed:', id, err);
      }
    }
    if (db) {
      try {
        await deleteCloudContainersByIds(db, seededContainerIds);
      } catch (err) {
        console.warn('[cloud-container-polling-contract] cleanup seeded containers failed:', err);
      }
    }
    seededContainerIds = [];
    startedContainerIds = [];
  });

  it('API-CCT1: rejects missing/invalid admin token on container queries and mutations without side effects', async () => {
    const db = HAS_MONGO ? await ensureMongo() : null;
    const beforeContainers = db ? await db.collection('cloudcontainers').countDocuments() : 0;
    const beforeLogs = db ? await db.collection('cloudworkloadlogs').countDocuments() : 0;

    const arbitraryContainerId = new mongoose.Types.ObjectId().toString();

    await expectNotAuthenticated(GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE);
    await expectNotAuthenticated(GRAPHQL_DOCS.LOGS, { containerId: arbitraryContainerId });
    await expectNotAuthenticated(GRAPHQL_DOCS.START, { purpose: 'IDLE' });
    await expectNotAuthenticated(GRAPHQL_DOCS.DESTROY, { id: arbitraryContainerId });

    if (db) {
      expect(await db.collection('cloudcontainers').countDocuments()).toBe(beforeContainers);
      expect(await db.collection('cloudworkloadlogs').countDocuments()).toBe(beforeLogs);
    }
  });

  it.skipIf(!HAS_MONGO)(
    'API-CCT2: returns all container statuses with control-plane health hard-coupled (需 MONGODB_URI)',
    async () => {
      const db = (await ensureMongo())!;

      // 在线夹具：K8S_ENABLED=false 下 list() 会校验 Job 是否仍存在；先经真实启动创建
      // InMemory K8s Job，再把落库状态置为 online（仍属本用例直插/夹具范畴）。
      const started = await adminGql<{ adminStartCloudContainer: ContainerRow }>(
        GRAPHQL_DOCS.START,
        { purpose: 'IDLE' },
        token,
      );
      expect(started.errors, JSON.stringify(started.errors)).toBeUndefined();
      const onlineId = started.data!.adminStartCloudContainer.id;
      startedContainerIds.push(onlineId);
      const onlineConnectedAt = new Date('2026-12-22T01:00:00.000Z');
      await forceContainerStatus(db, onlineId, 'online', { connectedAt: onlineConnectedAt });

      const exitedAt = new Date('2026-12-22T02:00:00.000Z');
      const exitedId = await seedCloudContainer(db, {
        status: 'exited',
        exitedAt,
        exitReason: 'contract-exited',
      });
      const failedId = await seedCloudContainer(db, {
        status: 'failed',
        exitedAt,
        exitReason: 'contract-failed',
      });
      const destroyingId = await seedCloudContainer(db, {
        status: 'destroying',
        exitReason: 'contract-destroying',
      });
      seededContainerIds.push(exitedId, failedId, destroyingId);

      const expectedStatuses = new Map<string, string>([
        [onlineId, 'ONLINE'],
        [exitedId, 'EXITED'],
        [failedId, 'FAILED'],
        [destroyingId, 'DESTROYING'],
      ]);

      const readBoth = async () => {
        const body = await adminGql<ListWithControlPlaneData>(
          GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE,
          undefined,
          token,
        );
        expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
        expect(body.data!.adminCloudContainerControlPlane).toEqual({
          online: true,
          message: null,
        });
        return body.data!.adminCloudContainers;
      };

      const first = await readBoth();
      for (const [id, status] of expectedStatuses) {
        const row = first.find((container) => container.id === id);
        expect(row, `container ${id} should be listed`).toBeTruthy();
        expect(row!.status).toBe(status);
        expect(typeof row!.id).toBe('string');
        expect(typeof row!.name).toBe('string');
        expect(row!.name.length).toBeGreaterThan(0);
        expect(row!.purpose).toBe('IDLE');
        expect(Array.isArray(row!.workloads)).toBe(true);
        expect(typeof row!.createdAt).toBe('string');
        expect(Number.isNaN(Date.parse(row!.createdAt))).toBe(false);
        if (row!.exitedAt !== null) {
          expect(typeof row!.exitedAt).toBe('string');
          expect(Number.isNaN(Date.parse(row!.exitedAt))).toBe(false);
        }
        if (row!.connectedAt !== null) {
          expect(typeof row!.connectedAt).toBe('string');
          expect(Number.isNaN(Date.parse(row!.connectedAt))).toBe(false);
        }
        if (row!.exitReason !== null) expect(typeof row!.exitReason).toBe('string');
      }

      const exitedRow = first.find((container) => container.id === exitedId)!;
      expect(exitedRow.exitedAt).toBe(exitedAt.toISOString());
      expect(exitedRow.exitReason).toBe('contract-exited');
      const failedRow = first.find((container) => container.id === failedId)!;
      expect(failedRow.exitReason).toBe('contract-failed');
      const onlineRow = first.find((container) => container.id === onlineId)!;
      expect(onlineRow.connectedAt).toBe(onlineConnectedAt.toISOString());

      // 再次查询：夹具状态一致，无字段缺失/GraphQL 校验错误
      const second = await readBoth();
      for (const [id, status] of expectedStatuses) {
        expect(second.find((container) => container.id === id)?.status).toBe(status);
      }
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCT3: terminal container destroy stays idempotent and workload logs remain readable (需 MONGODB_URI)',
    async () => {
      const db = (await ensureMongo())!;
      const exitedAt = new Date('2026-12-22T03:00:00.000Z');

      const exitedId = await seedCloudContainer(db, {
        status: 'exited',
        exitedAt,
        exitReason: 'contract-exited',
      });
      const failedId = await seedCloudContainer(db, {
        status: 'failed',
        exitedAt,
        exitReason: 'contract-failed',
      });
      const destroyingId = await seedCloudContainer(db, {
        status: 'destroying',
        exitReason: 'contract-destroying',
      });
      seededContainerIds.push(exitedId, failedId, destroyingId);

      await seedWorkloadLogs(db, exitedId, [
        {
          workloadName: 'poll-terminal-log',
          phase: 'init',
          status: 'success',
          script: 'echo terminal',
          exitCode: 0,
          log: 'terminal log',
          startedAt: new Date('2026-12-22T02:59:00.000Z'),
          finishedAt: new Date('2026-12-22T02:59:30.000Z'),
          createdAt: new Date('2026-12-22T02:59:00.000Z'),
        },
      ]);

      // 每个终态容器重复销毁两次：服务端幂等返回 true
      for (const id of [exitedId, failedId, destroyingId]) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const result = await adminGql<{ adminDestroyCloudContainer: boolean }>(
            GRAPHQL_DOCS.DESTROY,
            { id },
            token,
          );
          expect(result.errors, JSON.stringify(result.errors)).toBeUndefined();
          expect(result.data!.adminDestroyCloudContainer).toBe(true);
        }
      }

      const exitedDoc = await readCloudContainer(db, exitedId);
      expect(exitedDoc?.status).toBe('exited');
      expect(exitedDoc?.exitedAt).toBeInstanceOf(Date);
      expect((exitedDoc?.exitedAt as Date).toISOString()).toBe(exitedAt.toISOString());

      const failedDoc = await readCloudContainer(db, failedId);
      expect(failedDoc?.status).toBe('failed');
      expect(failedDoc?.exitedAt).toBeInstanceOf(Date);
      expect((failedDoc?.exitedAt as Date).toISOString()).toBe(exitedAt.toISOString());

      // destroying：K8S_ENABLED=false 下经真实销毁路径幂等收敛（exited 或仍 destroying，无异常错误）
      const destroyingDoc = await readCloudContainer(db, destroyingId);
      expect(destroyingDoc).toBeTruthy();
      expect(['exited', 'destroying']).toContain(destroyingDoc?.status);
      if (destroyingDoc?.status === 'exited') {
        expect(destroyingDoc.exitedAt).toBeInstanceOf(Date);
      }

      // 终态容器日志查看能力不受影响
      const logs = await adminGql<{ adminCloudContainerWorkloadLogs: LogRow[] }>(
        GRAPHQL_DOCS.LOGS,
        { containerId: exitedId },
        token,
      );
      expect(logs.errors, JSON.stringify(logs.errors)).toBeUndefined();
      expect(logs.data!.adminCloudContainerWorkloadLogs).toHaveLength(1);
      expect(logs.data!.adminCloudContainerWorkloadLogs[0].status).toBe('SUCCESS');

      const list = await adminGql<ListWithControlPlaneData>(
        GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE,
        undefined,
        token,
      );
      expect(list.errors, JSON.stringify(list.errors)).toBeUndefined();
      expect(list.data!.adminCloudContainers.find((c) => c.id === exitedId)?.status).toBe('EXITED');
      expect(list.data!.adminCloudContainers.find((c) => c.id === failedId)?.status).toBe('FAILED');
      expect(['EXITED', 'DESTROYING']).toContain(
        list.data!.adminCloudContainers.find((c) => c.id === destroyingId)?.status,
      );
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCT4: returns ordered workload logs with enum mapping and observes convergence on re-poll (需 MONGODB_URI)',
    async () => {
      const db = (await ensureMongo())!;
      const containerId = await seedCloudContainer(db, { status: 'online' });
      seededContainerIds.push(containerId);

      const base = new Date('2026-12-22T04:00:00.000Z').getTime();
      const specs: Array<{
        workloadName: string;
        phase: 'init' | 'post';
        status: SeedWorkloadLogInput['status'];
        script: string;
        params: Record<string, unknown>;
        required: boolean;
        exitCode: number | null;
        log: string;
        startedAt: Date | null;
        finishedAt: Date | null;
      }> = [
        {
          workloadName: 'poll-log-1',
          phase: 'init',
          status: 'pending',
          script: 'echo 1',
          params: { version: '20' },
          required: true,
          exitCode: null,
          log: '',
          startedAt: null,
          finishedAt: null,
        },
        {
          workloadName: 'poll-log-2',
          phase: 'init',
          status: 'running',
          script: 'echo 2',
          params: { mode: 'a' },
          required: false,
          exitCode: null,
          log: 'running output',
          startedAt: new Date(base + 1000),
          finishedAt: null,
        },
        {
          workloadName: 'poll-log-3',
          phase: 'init',
          status: 'success',
          script: 'echo 3',
          params: { flags: ['x', 'y'] },
          required: false,
          exitCode: 0,
          log: 'done 3',
          startedAt: new Date(base + 2000),
          finishedAt: new Date(base + 3000),
        },
        {
          workloadName: 'poll-log-4',
          phase: 'post',
          status: 'failed',
          script: 'echo 4',
          params: { enabled: true },
          required: false,
          exitCode: 1,
          log: 'failed 4',
          startedAt: new Date(base + 4000),
          finishedAt: new Date(base + 5000),
        },
        {
          workloadName: 'poll-log-5',
          phase: 'post',
          status: 'timeout',
          script: 'echo 5',
          params: {},
          required: false,
          exitCode: 124,
          log: 'timeout 5',
          startedAt: new Date(base + 6000),
          finishedAt: new Date(base + 7000),
        },
      ];

      const logIds = await seedWorkloadLogs(
        db,
        containerId,
        specs.map((spec, index) => ({
          ...spec,
          createdAt: new Date(base + index * 1000),
          updatedAt: new Date(base + index * 1000),
        })),
      );

      const fetchLogs = async () => {
        const body = await adminGql<{ adminCloudContainerWorkloadLogs: LogRow[] }>(
          GRAPHQL_DOCS.LOGS,
          { containerId },
          token,
        );
        expect(body.errors, JSON.stringify(body.errors)).toBeUndefined();
        return body.data!.adminCloudContainerWorkloadLogs;
      };

      const first = await fetchLogs();
      expect(first).toHaveLength(5);
      expect(first.map((log) => log.workloadName)).toEqual(specs.map((spec) => spec.workloadName));
      expect(first.map((log) => log.status)).toEqual([
        'PENDING',
        'RUNNING',
        'SUCCESS',
        'FAILED',
        'TIMEOUT',
      ]);
      expect(first.map((log) => log.phase)).toEqual(['INIT', 'INIT', 'INIT', 'POST', 'POST']);

      for (let i = 0; i < specs.length; i += 1) {
        const log = first[i];
        const spec = specs[i];
        expect(log.containerId).toBe(containerId);
        expect(typeof log.workloadId).toBe('string');
        expect(log.workloadId.length).toBeGreaterThan(0);
        expect(log.workloadName).toBe(spec.workloadName);
        expect(log.script).toBe(spec.script);
        expect(log.log).toBe(spec.log);
        expect(log.params).toEqual(spec.params);
        expect(typeof log.required).toBe('boolean');
        expect(log.required).toBe(spec.required);
        if (log.exitCode !== null) expect(typeof log.exitCode).toBe('number');
        if (log.startedAt !== null) expect(typeof log.startedAt).toBe('string');
        if (log.finishedAt !== null) expect(typeof log.finishedAt).toBe('string');
      }

      // 模拟执行推进：poll-log-1 pending → success；再次轮询可观察到收敛
      const finishedAt1 = new Date(base + 9000);
      await db.collection('cloudworkloadlogs').updateOne(
        { _id: logIds[0] },
        {
          $set: {
            status: 'success',
            exitCode: 0,
            finishedAt: finishedAt1,
            updatedAt: finishedAt1,
          },
        },
      );
      const second = await fetchLogs();
      expect(second).toHaveLength(5);
      expect(second[0].status).toBe('SUCCESS');
      expect(second[0].exitCode).toBe(0);
      expect(second[0].finishedAt).toBe(finishedAt1.toISOString());
      expect(second[1].status).toBe('RUNNING');

      // 将剩余 running 更新为 timeout：PENDING/RUNNING 均不再出现（全部收敛）
      const finishedAt2 = new Date(base + 10000);
      await db.collection('cloudworkloadlogs').updateOne(
        { _id: logIds[1] },
        {
          $set: {
            status: 'timeout',
            exitCode: 124,
            finishedAt: finishedAt2,
            updatedAt: finishedAt2,
          },
        },
      );
      const third = await fetchLogs();
      expect(third).toHaveLength(5);
      expect(third.map((log) => log.status)).toEqual([
        'SUCCESS',
        'TIMEOUT',
        'SUCCESS',
        'FAILED',
        'TIMEOUT',
      ]);
      expect(third.some((log) => log.status === 'PENDING' || log.status === 'RUNNING')).toBe(false);
    },
  );

  it.skipIf(!HAS_MONGO)(
    'API-CCT5: empty logs and repeated read-only polling produce no database side effects (需 MONGODB_URI)',
    async () => {
      const db = (await ensureMongo())!;
      const started = await adminGql<{ adminStartCloudContainer: ContainerRow }>(
        GRAPHQL_DOCS.START,
        { purpose: 'IDLE' },
        token,
      );
      expect(started.errors, JSON.stringify(started.errors)).toBeUndefined();
      const containerId = started.data!.adminStartCloudContainer.id;
      startedContainerIds.push(containerId);

      const beforeDoc = await readCloudContainer(db, containerId);
      expect(beforeDoc).toBeTruthy();
      const beforeTotalContainers = await db.collection('cloudcontainers').countDocuments();
      const beforeTotalLogs = await db.collection('cloudworkloadlogs').countDocuments();

      for (let i = 0; i < 3; i += 1) {
        const logs = await adminGql<{ adminCloudContainerWorkloadLogs: LogRow[] }>(
          GRAPHQL_DOCS.LOGS,
          { containerId },
          token,
        );
        expect(logs.errors, JSON.stringify(logs.errors)).toBeUndefined();
        expect(logs.data!.adminCloudContainerWorkloadLogs).toEqual([]);

        const list = await adminGql<ListWithControlPlaneData>(
          GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE,
          undefined,
          token,
        );
        expect(list.errors, JSON.stringify(list.errors)).toBeUndefined();
        expect(list.data!.adminCloudContainerControlPlane.online).toBe(true);
        expect(list.data!.adminCloudContainers.some((c) => c.id === containerId)).toBe(true);
      }

      const afterDoc = await readCloudContainer(db, containerId);
      expect(afterDoc).toBeTruthy();
      for (const field of ['status', 'updatedAt', 'connectedAt', 'exitedAt', 'exitReason'] as const) {
        expect(afterDoc?.[field], `field ${field} should remain unchanged`).toEqual(
          beforeDoc?.[field],
        );
      }
      expect(await readWorkloadLogs(db, containerId)).toHaveLength(0);
      expect(await db.collection('cloudworkloadlogs').countDocuments()).toBe(beforeTotalLogs);
      expect(await db.collection('cloudcontainers').countDocuments()).toBe(beforeTotalContainers);
    },
  );

  it('API-CCT6: enum values and admin-web operation fields remain contract-stable', async () => {
    const containerEnum = await adminGql<{
      __type: { name: string; enumValues: Array<{ name: string }> } | null;
    }>(GRAPHQL_DOCS.INTROSPECT_ENUM, { name: 'CloudContainerStatus' }, token);
    expect(containerEnum.errors, JSON.stringify(containerEnum.errors)).toBeUndefined();
    expect(containerEnum.data!.__type).toBeTruthy();
    const containerEnumValues = containerEnum.data!.__type!.enumValues
      .map((value) => value.name)
      .sort();
    expect(containerEnumValues).toEqual([...CONTAINER_STATUS_VALUES].sort());
    // 前端终态集合与日志未收敛集合拼写一致
    for (const value of ['EXITED', 'DESTROYING', 'FAILED']) {
      expect(containerEnumValues).toContain(value);
    }

    const logEnum = await adminGql<{
      __type: { name: string; enumValues: Array<{ name: string }> } | null;
    }>(GRAPHQL_DOCS.INTROSPECT_ENUM, { name: 'CloudWorkloadLogStatus' }, token);
    expect(logEnum.errors, JSON.stringify(logEnum.errors)).toBeUndefined();
    expect(logEnum.data!.__type).toBeTruthy();
    const logEnumValues = logEnum.data!.__type!.enumValues.map((value) => value.name).sort();
    expect(logEnumValues).toEqual([...WORKLOAD_LOG_STATUS_VALUES].sort());
    for (const value of ['PENDING', 'RUNNING']) {
      expect(logEnumValues).toContain(value);
    }

    // admin-web 实际列表+控制面查询字段集
    const list = await adminGql<ListWithControlPlaneData>(
      GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE,
      undefined,
      token,
    );
    expect(list.errors, JSON.stringify(list.errors)).toBeUndefined();
    expect(Array.isArray(list.data!.adminCloudContainers)).toBe(true);
    expect(typeof list.data!.adminCloudContainerControlPlane.online).toBe('boolean');

    // admin-web 实际日志查询字段集：需要一个已存在容器 id（无则经真实启动创建）
    let cleanupContainerId: string | null = null;
    let containerId = list.data!.adminCloudContainers[0]?.id;
    if (!containerId) {
      const started = await adminGql<{ adminStartCloudContainer: ContainerRow }>(
        GRAPHQL_DOCS.START,
        { purpose: 'IDLE' },
        token,
      );
      expect(started.errors, JSON.stringify(started.errors)).toBeUndefined();
      containerId = started.data!.adminStartCloudContainer.id;
      cleanupContainerId = containerId;
      startedContainerIds.push(containerId);
    }

    try {
      const logs = await adminGql<{ adminCloudContainerWorkloadLogs: LogRow[] }>(
        GRAPHQL_DOCS.LOGS,
        { containerId },
        token,
      );
      expect(logs.errors, JSON.stringify(logs.errors)).toBeUndefined();
      expect(Array.isArray(logs.data!.adminCloudContainerWorkloadLogs)).toBe(true);

      // 销毁 mutation 字段选择可正常通过 schema 校验
      const destroyId = cleanupContainerId ?? new mongoose.Types.ObjectId().toString();
      const destroy = await adminGql<{ adminDestroyCloudContainer: boolean }>(
        GRAPHQL_DOCS.DESTROY,
        { id: destroyId },
        token,
      );
      expect(destroy.errors, JSON.stringify(destroy.errors)).toBeUndefined();
      expect(typeof destroy.data!.adminDestroyCloudContainer).toBe('boolean');
    } finally {
      if (cleanupContainerId) {
        await adminGql(DESTROY, { id: cleanupContainerId }, token).catch(() => {});
      }
    }
  });

  it('API-CCT7: real start -> destroy -> terminal list and empty logs remains readable', async () => {
    let containerId: string | null = null;
    try {
      const started = await adminGql<{ adminStartCloudContainer: ContainerRow }>(
        GRAPHQL_DOCS.START,
        { purpose: 'IDLE' },
        token,
      );
      expect(started.errors, JSON.stringify(started.errors)).toBeUndefined();
      const container = started.data!.adminStartCloudContainer;
      containerId = container.id;
      startedContainerIds.push(container.id);
      expect(typeof container.id).toBe('string');
      expect(container.id.length).toBeGreaterThan(0);
      expect(container.purpose).toBe('IDLE');
      expect(['CREATING', 'CONNECTING']).toContain(container.status);

      const listed = await adminGql<ListWithControlPlaneData>(
        GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE,
        undefined,
        token,
      );
      expect(listed.errors, JSON.stringify(listed.errors)).toBeUndefined();
      const listedRow = listed.data!.adminCloudContainers.find((c) => c.id === containerId);
      expect(listedRow, 'started container should be listed').toBeTruthy();
      expect(listedRow!.status).toBe(container.status);

      const destroyed = await adminGql<{ adminDestroyCloudContainer: boolean }>(
        GRAPHQL_DOCS.DESTROY,
        { id: containerId },
        token,
      );
      expect(destroyed.errors, JSON.stringify(destroyed.errors)).toBeUndefined();
      expect(destroyed.data!.adminDestroyCloudContainer).toBe(true);

      const after = await adminGql<ListWithControlPlaneData>(
        GRAPHQL_DOCS.LIST_WITH_CONTROL_PLANE,
        undefined,
        token,
      );
      expect(after.errors, JSON.stringify(after.errors)).toBeUndefined();
      expect(after.data!.adminCloudContainers.find((c) => c.id === containerId)?.status).toBe(
        'EXITED',
      );

      const logs = await adminGql<{ adminCloudContainerWorkloadLogs: LogRow[] }>(
        GRAPHQL_DOCS.LOGS,
        { containerId },
        token,
      );
      expect(logs.errors, JSON.stringify(logs.errors)).toBeUndefined();
      expect(logs.data!.adminCloudContainerWorkloadLogs).toEqual([]);
    } finally {
      if (containerId) {
        await adminGql(DESTROY, { id: containerId }, token).catch(() => {});
      }
    }
  });
});
