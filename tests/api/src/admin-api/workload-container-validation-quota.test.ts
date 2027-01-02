import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import mongoose from 'mongoose';
import { adminGql, ensureAdminLogin } from './helpers.js';

/**
 * 云容器基础镜像依赖校验与执行计划配额修复 - admin GraphQL API 集成测试
 * 用例：API-WCVQ-ADM1 ~ API-WCVQ-ADM8（见 docs/engineering/plan/20270102-fix-workload-container-validation-quota-api-spec.md）。
 * 需要 MONGODB_URI 做受控夹具/落库断言；缺省时整套显式跳过。
 */
const HAS_MONGO = Boolean(process.env.MONGODB_URI);

const WORKLOAD_FIELDS = `
  id name displayName initScript postScript workloadKind
  containerKey containerImage isPreset dependsOnWorkloadIds
`;

const LIST = `
  query AdminCloudWorkloads {
    adminCloudWorkloads { ${WORKLOAD_FIELDS} }
  }
`;

const CREATE = `
  mutation AdminCreateCloudWorkload($input: CreateCloudWorkloadInput!) {
    adminCreateCloudWorkload(input: $input) { ${WORKLOAD_FIELDS} }
  }
`;

const UPDATE = `
  mutation AdminUpdateCloudWorkload($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) { ${WORKLOAD_FIELDS} }
  }
`;

const DELETE = `mutation AdminDeleteCloudWorkload($id: ID!) { adminDeleteCloudWorkload(id: $id) }`;

const START = `
  mutation AdminStartCloudContainer(
    $purpose: CloudContainerPurpose!
    $workloadIds: [ID!]
    $workloads: [CloudWorkloadSelectionInput!]
    $containerKey: String
  ) {
    adminStartCloudContainer(
      purpose: $purpose
      workloadIds: $workloadIds
      workloads: $workloads
      containerKey: $containerKey
    ) {
      id name status purpose containerKey image
      workloads { id name }
    }
  }
`;

const DESTROY = `mutation AdminDestroyCloudContainer($id: ID!) { adminDestroyCloudContainer(id: $id) }`;

interface WorkloadNode {
  id: string;
  name: string;
  displayName: string;
  initScript: string | null;
  postScript: string | null;
  workloadKind: string;
  containerKey: string | null;
  containerImage: string | null;
  isPreset: boolean;
  dependsOnWorkloadIds: string[];
}

interface ContainerNode {
  id: string;
  name: string;
  status: string;
  purpose: string;
  containerKey: string | null;
  image: string | null;
  workloads: Array<{ id: string; name: string }>;
}

interface StoredPlanEntry {
  workloadId: string;
  params: Record<string, unknown>;
  implicit: boolean;
  required: boolean;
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

describe.skipIf(!HAS_MONGO)('API-WCVQ admin workload container validation & quota', () => {
  let token = '';
  let suffix = '';
  let db: mongoose.mongo.Db;
  let ubuntuPreset: WorkloadNode;
  let nixosPreset: WorkloadNode;
  let ubuntuStd: WorkloadNode;
  let nixosStd: WorkloadNode;
  let genericStd: WorkloadNode;
  let tenUbuntu: WorkloadNode[] = [];
  let eleventhUbuntu: WorkloadNode;

  const createdWorkloadIds: string[] = [];
  const createdContainerIds: string[] = [];

  function trackWorkload(node: WorkloadNode): WorkloadNode {
    createdWorkloadIds.push(node.id);
    return node;
  }

  async function listWorkloads(): Promise<WorkloadNode[]> {
    const res = await adminGql<{ adminCloudWorkloads: WorkloadNode[] }>(LIST, undefined, token);
    expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
    return res.data!.adminCloudWorkloads;
  }

  async function createWorkload(input: Record<string, unknown>): Promise<WorkloadNode> {
    const res = await adminGql<{ adminCreateCloudWorkload: WorkloadNode }>(
      CREATE,
      { input },
      token,
    );
    expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
    return trackWorkload(res.data!.adminCreateCloudWorkload);
  }

  async function createWorkloadExpectError(
    input: Record<string, unknown>,
  ): Promise<string> {
    const res = await adminGql<{ adminCreateCloudWorkload: WorkloadNode }>(
      CREATE,
      { input },
      token,
    );
    expect(res.errors, 'expected GraphQL errors').toBeDefined();
    return res.errors![0]!.message;
  }

  async function updateWorkload(id: string, input: Record<string, unknown>) {
    return adminGql<{ adminUpdateCloudWorkload: WorkloadNode }>(
      UPDATE,
      { id, input },
      token,
    );
  }

  async function startContainer(args: Record<string, unknown>): Promise<ContainerNode> {
    const res = await adminGql<{ adminStartCloudContainer: ContainerNode }>(
      START,
      { purpose: 'IDLE', ...args },
      token,
    );
    expect(res.errors, JSON.stringify(res.errors)).toBeUndefined();
    const container = res.data!.adminStartCloudContainer;
    createdContainerIds.push(container.id);
    return container;
  }

  async function destroyContainer(id: string): Promise<void> {
    await adminGql(DESTROY, { id }, token).catch(() => {});
    const idx = createdContainerIds.indexOf(id);
    if (idx >= 0) createdContainerIds.splice(idx, 1);
  }

  async function containerCount(): Promise<number> {
    return db.collection('cloudcontainers').countDocuments();
  }

  async function readStoredContainer(id: string) {
    return db
      .collection('cloudcontainers')
      .findOne({ _id: new mongoose.Types.ObjectId(id) });
  }

  async function readStoredPlan(id: string): Promise<{
    workloadIds: string[];
    plan: StoredPlanEntry[];
    containerKey: string | null;
    image: string | null;
  }> {
    const doc = await readStoredContainer(id);
    const plan = (doc?.workloadPlan ?? []) as Array<{
      workloadId: unknown;
      params?: Record<string, unknown>;
      implicit?: unknown;
      required?: unknown;
    }>;
    return {
      workloadIds: ((doc?.workloadIds ?? []) as unknown[]).map(String),
      plan: plan.map((entry) => ({
        workloadId: String(entry.workloadId),
        params: entry.params ?? {},
        implicit: entry.implicit === true,
        required: entry.required === true,
      })),
      containerKey: (doc?.containerKey as string | null | undefined) ?? null,
      image: (doc?.image as string | null | undefined) ?? null,
    };
  }

  async function insertDirtyWorkload(
    overrides: Record<string, unknown>,
  ): Promise<mongoose.Types.ObjectId> {
    const id = new mongoose.Types.ObjectId();
    const now = new Date();
    await db.collection('cloudworkloads').insertOne({
      _id: id,
      name: `dirty-${suffix}-${id.toString()}`,
      displayName: null,
      initScript: 'echo dirty',
      postScript: null,
      paramSchema: [],
      dependsOnWorkloadIds: [],
      workloadKind: 'standard',
      harnessType: null,
      harnessKey: null,
      containerKey: null,
      containerImage: null,
      acpCommand: null,
      acpArgs: [],
      protocolMode: 'ACP',
      ptyCliCommand: [],
      hookEnvName: null,
      probeCommand: null,
      isPreset: false,
      visibility: 'public',
      visibleTenantIds: [],
      createdAt: now,
      updatedAt: now,
      ...overrides,
    });
    return id;
  }

  beforeAll(async () => {
    token = await ensureAdminLogin();
    db = await mongoDb();
    suffix = uniqueSuffix();

    const all = await listWorkloads();
    const ubuntu = all.find((w) => w.containerKey === 'ubuntu-container');
    const nixos = all.find((w) => w.containerKey === 'nixos-container');
    expect(ubuntu, 'ubuntu-container preset missing').toBeDefined();
    expect(nixos, 'nixos-container preset missing').toBeDefined();
    expect(ubuntu!.workloadKind).toBe('CONTAINER');
    expect(nixos!.workloadKind).toBe('CONTAINER');
    expect(ubuntu!.containerImage).toBeTruthy();
    expect(nixos!.containerImage).toBeTruthy();
    ubuntuPreset = ubuntu!;
    nixosPreset = nixos!;

    ubuntuStd = await createWorkload({
      name: `wcvq-ubuntu-std-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo ubuntu-bound',
      dependsOnWorkloadIds: [ubuntuPreset.id],
      visibility: 'PUBLIC',
    });
    nixosStd = await createWorkload({
      name: `wcvq-nixos-std-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo nixos-bound',
      dependsOnWorkloadIds: [nixosPreset.id],
      visibility: 'PUBLIC',
    });
    genericStd = await createWorkload({
      name: `wcvq-generic-std-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo generic',
      dependsOnWorkloadIds: [],
      visibility: 'PUBLIC',
    });
    tenUbuntu = [];
    for (let i = 0; i < 10; i += 1) {
      tenUbuntu.push(
        await createWorkload({
          name: `wcvq-ten-${i}-${suffix}`,
          workloadKind: 'STANDARD',
          initScript: `echo w${i}`,
          dependsOnWorkloadIds: [ubuntuPreset.id],
          visibility: 'PUBLIC',
        }),
      );
    }
    eleventhUbuntu = await createWorkload({
      name: `wcvq-eleven-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo w11',
      dependsOnWorkloadIds: [ubuntuPreset.id],
      visibility: 'PUBLIC',
    });
  }, 120_000);

  afterEach(async () => {
    while (createdContainerIds.length > 0) {
      const id = createdContainerIds.pop()!;
      const destroyed = await adminGql(DESTROY, { id }, token).catch(() => null);
      if (!destroyed?.data?.adminDestroyCloudContainer) {
        await db
          .collection('cloudcontainers')
          .deleteOne({ _id: new mongoose.Types.ObjectId(id) })
          .catch(() => {});
        await db
          .collection('cloudworkloadlogs')
          .deleteMany({ containerId: new mongoose.Types.ObjectId(id) })
          .catch(() => {});
      }
    }
  });

  afterAll(async () => {
    if (!db) return;
    // 逆序删除自定义工作负载；GraphQL 失败时按 _id 直删兜底
    while (createdWorkloadIds.length > 0) {
      const id = createdWorkloadIds.pop()!;
      const res = await adminGql(DELETE, { id }, token).catch(() => null);
      if (!res?.data?.adminDeleteCloudWorkload) {
        await db
          .collection('cloudworkloads')
          .deleteOne({ _id: new mongoose.Types.ObjectId(id) })
          .catch(() => {});
      }
    }
  }, 60_000);

  it('API-WCVQ-ADM1: rejects direct/transitive multi-container and reverse conflicts without mutation', async () => {
    const A = await createWorkload({
      name: `wcvq-adm1-a-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo A',
      dependsOnWorkloadIds: [],
    });
    const B = await createWorkload({
      name: `wcvq-adm1-b-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo B',
      dependsOnWorkloadIds: [A.id, ubuntuPreset.id],
    });
    const C = await createWorkload({
      name: `wcvq-adm1-c-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo C',
      dependsOnWorkloadIds: [B.id],
    });

    const beforeCount = await db.collection('cloudworkloads').countDocuments();
    const DName = `wcvq-adm1-d-${suffix}`;
    expect(
      await createWorkloadExpectError({
        name: DName,
        workloadKind: 'STANDARD',
        initScript: 'echo D',
        dependsOnWorkloadIds: [ubuntuPreset.id, nixosPreset.id],
      }),
    ).toBe('workload cannot depend on multiple containers');
    const EName = `wcvq-adm1-e-${suffix}`;
    expect(
      await createWorkloadExpectError({
        name: EName,
        workloadKind: 'STANDARD',
        initScript: 'echo E',
        dependsOnWorkloadIds: [ubuntuStd.id, nixosStd.id],
      }),
    ).toBe('workload cannot depend on multiple containers');
    expect(await db.collection('cloudworkloads').countDocuments()).toBe(beforeCount);
    expect(await db.collection('cloudworkloads').countDocuments({ name: DName })).toBe(0);
    expect(await db.collection('cloudworkloads').countDocuments({ name: EName })).toBe(0);

    const conflict = await updateWorkload(A.id, { dependsOnWorkloadIds: [nixosPreset.id] });
    expect(conflict.errors?.[0]?.message).toBe('workload cannot depend on multiple containers');

    const stored = async (id: string) =>
      db.collection('cloudworkloads').findOne({ _id: new mongoose.Types.ObjectId(id) });
    const aDoc = await stored(A.id);
    const bDoc = await stored(B.id);
    const cDoc = await stored(C.id);
    expect((aDoc?.dependsOnWorkloadIds ?? []).map(String)).toEqual([]);
    expect(aDoc?.initScript).toBe('echo A');
    expect(aDoc?.name).toBe(A.name);
    expect((bDoc?.dependsOnWorkloadIds ?? []).map(String)).toEqual([A.id, ubuntuPreset.id]);
    expect((cDoc?.dependsOnWorkloadIds ?? []).map(String)).toEqual([B.id]);

    expect(
      await createWorkloadExpectError({
        name: `wcvq-adm1-cd-${suffix}`,
        workloadKind: 'CONTAINER',
        containerKey: `wcvq-cd-${suffix}`,
        containerImage: 'registry.example.test/cd:latest',
        dependsOnWorkloadIds: [ubuntuPreset.id],
      }),
    ).toBe('container workload cannot have dependencies');
  });

  it('API-WCVQ-ADM2: allows same-image multi-path/legal updates and tolerates unrelated dirty data', async () => {
    const dirtyId = await insertDirtyWorkload({
      dependsOnWorkloadIds: [ubuntuPreset.id, nixosPreset.id],
    });
    try {
      const cleanA = await createWorkload({
        name: `wcvq-adm2-cleana-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo clean-a',
      });
      const cleanB = await createWorkload({
        name: `wcvq-adm2-cleanb-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo clean-b',
        dependsOnWorkloadIds: [cleanA.id],
      });
      const cleanC = await createWorkload({
        name: `wcvq-adm2-cleanc-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo clean-c',
        dependsOnWorkloadIds: [cleanB.id],
      });
      const same1 = await createWorkload({
        name: `wcvq-adm2-same1-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo same1',
        dependsOnWorkloadIds: [ubuntuPreset.id],
      });
      const same2 = await createWorkload({
        name: `wcvq-adm2-same2-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo same2',
        dependsOnWorkloadIds: [same1.id, ubuntuPreset.id],
      });

      const setUbuntu = await updateWorkload(cleanA.id, {
        dependsOnWorkloadIds: [ubuntuPreset.id],
      });
      expect(setUbuntu.errors, JSON.stringify(setUbuntu.errors)).toBeUndefined();
      expect(setUbuntu.data!.adminUpdateCloudWorkload.dependsOnWorkloadIds).toEqual([
        ubuntuPreset.id,
      ]);
      const cleared = await updateWorkload(cleanA.id, { dependsOnWorkloadIds: [] });
      expect(cleared.errors, JSON.stringify(cleared.errors)).toBeUndefined();
      expect(cleared.data!.adminUpdateCloudWorkload.dependsOnWorkloadIds).toEqual([]);

      const stored = async (id: string) =>
        db.collection('cloudworkloads').findOne({ _id: new mongoose.Types.ObjectId(id) });
      expect((await stored(cleanB.id))?.dependsOnWorkloadIds.map(String)).toEqual([cleanA.id]);
      expect((await stored(cleanC.id))?.dependsOnWorkloadIds.map(String)).toEqual([cleanB.id]);
      expect((await stored(dirtyId.toString()))?.dependsOnWorkloadIds.map(String)).toEqual([
        ubuntuPreset.id,
        nixosPreset.id,
      ]);

      const converged = await updateWorkload(same2.id, { dependsOnWorkloadIds: [same1.id] });
      expect(converged.errors, JSON.stringify(converged.errors)).toBeUndefined();
      expect(converged.data!.adminUpdateCloudWorkload.dependsOnWorkloadIds).toEqual([same1.id]);

      const tooMany = await updateWorkload(genericStd.id, {
        dependsOnWorkloadIds: [
          ubuntuStd.id,
          nixosStd.id,
          cleanA.id,
          cleanB.id,
          cleanC.id,
          same1.id,
        ],
      });
      expect(tooMany.errors?.[0]?.message).toBe('too many dependencies');

      const selfDep = await updateWorkload(cleanA.id, {
        dependsOnWorkloadIds: [cleanA.id],
      });
      expect(selfDep.errors?.[0]?.message).toBe('workload cannot depend on itself');

      const missingDep = await updateWorkload(cleanA.id, {
        dependsOnWorkloadIds: [new mongoose.Types.ObjectId().toString()],
      });
      expect(missingDep.errors?.[0]?.message).toBe('dependency workload not found');

      const y = await createWorkload({
        name: `wcvq-adm2-y-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo y',
        dependsOnWorkloadIds: [],
      });
      const x = await createWorkload({
        name: `wcvq-adm2-x-${suffix}`,
        workloadKind: 'STANDARD',
        initScript: 'echo x',
        dependsOnWorkloadIds: [y.id],
      });
      const cycle = await updateWorkload(y.id, { dependsOnWorkloadIds: [x.id] });
      expect(cycle.errors?.[0]?.message).toContain('dependency cycle detected');
      expect(cycle.errors?.[0]?.message).toContain(x.id);
      expect(cycle.errors?.[0]?.message).toContain(y.id);
      expect((await stored(y.id))?.dependsOnWorkloadIds ?? []).toEqual([]);
    } finally {
      await db
        .collection('cloudworkloads')
        .deleteOne({ _id: dirtyId })
        .catch(() => {});
    }
  });

  it('API-WCVQ-ADM3: rejects CONTAINER scripts, normalizes blanks, and requires clearing legacy scripts', async () => {
    const badInitName = `wcvq-adm3-badinit-${suffix}`;
    expect(
      await createWorkloadExpectError({
        name: badInitName,
        workloadKind: 'CONTAINER',
        containerKey: `wcvq-badinit-${suffix}`,
        containerImage: 'registry.example.test/custom:1',
        initScript: 'echo bad',
      }),
    ).toBe('container workload cannot have scripts');
    const badPostName = `wcvq-adm3-badpost-${suffix}`;
    expect(
      await createWorkloadExpectError({
        name: badPostName,
        workloadKind: 'CONTAINER',
        containerKey: `wcvq-badpost-${suffix}`,
        containerImage: 'registry.example.test/custom:1',
        postScript: 'echo bad',
      }),
    ).toBe('container workload cannot have scripts');
    expect(
      await db.collection('cloudworkloads').countDocuments({
        name: { $in: [badInitName, badPostName] },
      }),
    ).toBe(0);

    const valid = await createWorkload({
      name: `wcvq-adm3-valid-${suffix}`,
      workloadKind: 'CONTAINER',
      containerKey: `wcvq-valid-${suffix}`,
      containerImage: 'registry.example.test/custom:1',
      initScript: '   \n\t',
      postScript: '  ',
    });
    expect(valid.initScript).toBeNull();
    expect(valid.postScript).toBeNull();

    const snapshot = await db
      .collection('cloudworkloads')
      .findOne({ _id: new mongoose.Types.ObjectId(valid.id) });
    const rejectInit = await updateWorkload(valid.id, { initScript: 'echo bad' });
    expect(rejectInit.errors?.[0]?.message).toBe('container workload cannot have scripts');
    const rejectPost = await updateWorkload(valid.id, { postScript: 'echo bad' });
    expect(rejectPost.errors?.[0]?.message).toBe('container workload cannot have scripts');
    const unchanged = await db
      .collection('cloudworkloads')
      .findOne({ _id: new mongoose.Types.ObjectId(valid.id) });
    expect(unchanged?.initScript).toBe(snapshot?.initScript);
    expect(unchanged?.postScript).toBe(snapshot?.postScript);
    expect(unchanged?.containerImage).toBe(snapshot?.containerImage);
    expect(unchanged?.displayName).toBe(snapshot?.displayName);

    const okUpdate = await updateWorkload(valid.id, {
      containerImage: 'registry.example.test/custom:2',
      displayName: `updated-${suffix}`,
    });
    expect(okUpdate.errors, JSON.stringify(okUpdate.errors)).toBeUndefined();
    expect(okUpdate.data!.adminUpdateCloudWorkload.containerImage).toBe(
      'registry.example.test/custom:2',
    );
    expect(okUpdate.data!.adminUpdateCloudWorkload.displayName).toBe(`updated-${suffix}`);
    expect(okUpdate.data!.adminUpdateCloudWorkload.initScript).toBeNull();

    const dirtyId = await insertDirtyWorkload({
      workloadKind: 'container',
      containerKey: `wcvq-dirty-${suffix}`,
      containerImage: 'registry.example.test/legacy:1',
      initScript: 'echo legacy-script',
      postScript: null,
    });
    try {
      const rejected = await updateWorkload(dirtyId.toString(), {
        displayName: `edited-${suffix}`,
      });
      expect(rejected.errors?.[0]?.message).toBe('container workload cannot have scripts');
      const dirtyUnchanged = await db
        .collection('cloudworkloads')
        .findOne({ _id: dirtyId });
      expect(dirtyUnchanged?.displayName).toBeNull();
      expect(dirtyUnchanged?.initScript).toBe('echo legacy-script');

      const cleared = await updateWorkload(dirtyId.toString(), {
        displayName: `edited-${suffix}`,
        initScript: null,
      });
      expect(cleared.errors, JSON.stringify(cleared.errors)).toBeUndefined();
      expect(cleared.data!.adminUpdateCloudWorkload.displayName).toBe(`edited-${suffix}`);
      expect(cleared.data!.adminUpdateCloudWorkload.initScript).toBeNull();

      await db
        .collection('cloudworkloads')
        .updateOne({ _id: dirtyId }, { $set: { initScript: 'echo legacy-script-2' } });
      const whitespaceCleared = await updateWorkload(dirtyId.toString(), {
        initScript: '   ',
      });
      expect(whitespaceCleared.errors, JSON.stringify(whitespaceCleared.errors)).toBeUndefined();
      expect(whitespaceCleared.data!.adminUpdateCloudWorkload.initScript).toBeNull();
    } finally {
      await db
        .collection('cloudworkloads')
        .deleteOne({ _id: dirtyId })
        .catch(() => {});
    }
  });

  it('API-WCVQ-ADM4: resolves default Ubuntu image, explicit keys, and fallback without blocking', async () => {
    const originalUbuntuImage = ubuntuPreset.containerImage!;
    const newUbuntuImage = `registry.example.test/ubuntu-worker:${suffix}`;

    try {
      const updated = await updateWorkload(ubuntuPreset.id, {
        containerImage: newUbuntuImage,
      });
      expect(updated.errors, JSON.stringify(updated.errors)).toBeUndefined();
      expect(updated.data!.adminUpdateCloudWorkload.containerImage).toBe(newUbuntuImage);

      const defaultStarted = await startContainer({});
      expect(defaultStarted.containerKey).toBe('ubuntu-container');
      expect(defaultStarted.image).toBe(newUbuntuImage);
      expect(defaultStarted.purpose).toBe('IDLE');
      const defaultStored = await readStoredPlan(defaultStarted.id);
      expect(defaultStored.containerKey).toBe('ubuntu-container');
      expect(defaultStored.image).toBe(newUbuntuImage);
      await destroyContainer(defaultStarted.id);
    } finally {
      const restored = await updateWorkload(ubuntuPreset.id, {
        containerImage: originalUbuntuImage,
      });
      expect(restored.errors, JSON.stringify(restored.errors)).toBeUndefined();
    }
    expect(
      (await listWorkloads()).find((w) => w.id === ubuntuPreset.id)?.containerImage,
    ).toBe(originalUbuntuImage);

    const nixosStarted = await startContainer({ containerKey: 'nixos-container' });
    expect(nixosStarted.containerKey).toBe('nixos-container');
    expect(nixosStarted.image).toBe(nixosPreset.containerImage);
    const nixosStored = await readStoredPlan(nixosStarted.id);
    expect(nixosStored.containerKey).toBe('nixos-container');
    expect(nixosStored.image).toBe(nixosPreset.containerImage);
    await destroyContainer(nixosStarted.id);

    const blankStarted = await startContainer({ containerKey: '   ' });
    expect(blankStarted.containerKey).toBe('ubuntu-container');
    expect(blankStarted.image).toBe(originalUbuntuImage);
    await destroyContainer(blankStarted.id);

    const beforeCount = await containerCount();
    const ghost = await adminGql(START, {
      purpose: 'IDLE',
      containerKey: `ghost-${suffix}`,
    }, token);
    expect(ghost.errors?.[0]?.message).toBe(`container image is not available: ghost-${suffix}`);
    expect(await containerCount()).toBe(beforeCount);

    try {
      await db
        .collection('cloudworkloads')
        .updateOne(
          { _id: new mongoose.Types.ObjectId(ubuntuPreset.id) },
          { $set: { containerImage: null } },
        );
      const fallbackStarted = await startContainer({});
      expect(fallbackStarted.containerKey).toBe('ubuntu-container');
      expect(typeof fallbackStarted.image).toBe('string');
      expect((fallbackStarted.image ?? '').length).toBeGreaterThan(0);
      const fallbackStored = await readStoredPlan(fallbackStarted.id);
      expect(fallbackStored.containerKey).toBe('ubuntu-container');
      expect(fallbackStored.image).toBe(fallbackStarted.image);
      await destroyContainer(fallbackStarted.id);
    } finally {
      await db
        .collection('cloudworkloads')
        .updateOne(
          { _id: new mongoose.Types.ObjectId(ubuntuPreset.id) },
          { $set: { containerImage: originalUbuntuImage } },
        );
    }
    expect(
      (await db
        .collection('cloudworkloads')
        .findOne({ _id: new mongoose.Types.ObjectId(ubuntuPreset.id) }))?.containerImage,
    ).toBe(originalUbuntuImage);
  }, 120_000);

  it('API-WCVQ-ADM5: workloads path validates compatibility, skips container nodes, and rejects conflicts', async () => {
    const before = await containerCount();
    let res = await adminGql(START, {
      purpose: 'IDLE',
      workloads: [{ workloadId: nixosStd.id }],
    }, token);
    expect(res.errors?.[0]?.message).toBe(
      `workload is incompatible with selected container: ${nixosStd.name}`,
    );

    res = await adminGql(START, {
      purpose: 'IDLE',
      containerKey: 'nixos-container',
      workloads: [{ workloadId: ubuntuStd.id }],
    }, token);
    expect(res.errors?.[0]?.message).toBe(
      `workload is incompatible with selected container: ${ubuntuStd.name}`,
    );

    const genericStarted = await startContainer({
      containerKey: 'nixos-container',
      workloads: [{ workloadId: genericStd.id }],
    });
    expect(genericStarted.containerKey).toBe('nixos-container');
    expect(genericStarted.image).toBe(nixosPreset.containerImage);
    const genericStored = await readStoredPlan(genericStarted.id);
    expect(genericStored.plan).toEqual([
      { workloadId: genericStd.id, params: {}, implicit: false, required: false },
    ]);
    expect(genericStored.workloadIds).toEqual([genericStd.id]);
    await destroyContainer(genericStarted.id);

    const containerStarted = await startContainer({
      workloads: [{ workloadId: ubuntuPreset.id }],
    });
    const containerStored = await readStoredPlan(containerStarted.id);
    expect(containerStored.plan).toEqual([]);
    expect(containerStored.workloadIds).toEqual([]);
    expect(containerStarted.workloads).toEqual([]);
    await destroyContainer(containerStarted.id);

    res = await adminGql(START, {
      purpose: 'IDLE',
      workloads: [{ workloadId: nixosPreset.id }],
    }, token);
    expect(res.errors?.[0]?.message).toBe(
      `workload is incompatible with selected container: ${nixosPreset.name}`,
    );

    res = await adminGql(START, {
      purpose: 'IDLE',
      workloads: [{ workloadId: new mongoose.Types.ObjectId().toString() }],
    }, token);
    expect(res.errors?.[0]?.message).toBe('workload not found');

    const dirtyId = await insertDirtyWorkload({
      dependsOnWorkloadIds: [ubuntuPreset.id, nixosPreset.id],
    });
    const trans = await createWorkload({
      name: `wcvq-adm5-trans-${suffix}`,
      workloadKind: 'STANDARD',
      initScript: 'echo trans',
      dependsOnWorkloadIds: [nixosStd.id],
    });
    try {
      res = await adminGql(START, {
        purpose: 'IDLE',
        workloads: [{ workloadId: dirtyId.toString() }],
      }, token);
      expect(res.errors?.[0]?.message).toBe('workload cannot depend on multiple containers');

      res = await adminGql(START, {
        purpose: 'IDLE',
        workloads: [{ workloadId: trans.id }],
      }, token);
      expect(res.errors?.[0]?.message).toBe(
        `workload is incompatible with selected container: ${trans.name}`,
      );
      expect(await containerCount()).toBe(before + 2);
    } finally {
      await db
        .collection('cloudworkloads')
        .deleteOne({ _id: dirtyId })
        .catch(() => {});
    }
  }, 120_000);

  it('API-WCVQ-ADM6: workloadIds path validates order, dedupes, checks compatibility, and skips container quota', async () => {
    const tenIds = tenUbuntu.map((w) => w.id);
    const startedTen = await startContainer({ workloadIds: tenIds });
    expect(startedTen.containerKey).toBe('ubuntu-container');
    expect(startedTen.image).toBe(ubuntuPreset.containerImage);
    const tenStored = await readStoredPlan(startedTen.id);
    expect(tenStored.plan).toHaveLength(10);
    expect(tenStored.plan.map((e) => e.workloadId)).toEqual(tenIds);
    expect(tenStored.plan.some((e) => e.workloadId === ubuntuPreset.id)).toBe(false);
    expect(tenStored.workloadIds).toEqual(tenIds);
    await destroyContainer(startedTen.id);

    const deduped = await startContainer({
      workloadIds: [tenIds[0]!, tenIds[1]!, tenIds[0]!],
    });
    const dedupedStored = await readStoredPlan(deduped.id);
    expect(dedupedStored.workloadIds).toEqual([tenIds[0], tenIds[1]]);
    expect(dedupedStored.plan.map((e) => e.workloadId)).toEqual([tenIds[0], tenIds[1]]);
    await destroyContainer(deduped.id);

    const containerOnly = await startContainer({ workloadIds: [ubuntuPreset.id] });
    const containerOnlyStored = await readStoredPlan(containerOnly.id);
    expect(containerOnlyStored.plan).toEqual([]);
    expect(containerOnlyStored.workloadIds).toEqual([ubuntuPreset.id]);
    await destroyContainer(containerOnly.id);

    const beforeInvalid = await containerCount();
    const expectedInvalid =
      'INVALID_WORKLOAD: workloadIds 非法（须为已存在、去重且不超过 10 个的工作负载 ID）';
    for (const workloadIds of [
      Array.from({ length: 11 }, () => tenIds[0]!),
      [''],
    ]) {
      const invalid = await adminGql(START, { purpose: 'IDLE', workloadIds }, token);
      expect(invalid.errors?.[0]?.message).toBe(expectedInvalid);
    }
    expect(await containerCount()).toBe(beforeInvalid);

    const unknown = await adminGql(START, {
      purpose: 'IDLE',
      workloadIds: [new mongoose.Types.ObjectId().toString()],
    }, token);
    expect(unknown.errors?.[0]?.message).toBe('workload not found');

    const incompatible = await adminGql(START, {
      purpose: 'IDLE',
      workloadIds: [nixosStd.id],
    }, token);
    expect(incompatible.errors?.[0]?.message).toBe(
      `workload is incompatible with selected container: ${nixosStd.name}`,
    );

    const dirtyId = await insertDirtyWorkload({
      dependsOnWorkloadIds: [ubuntuPreset.id, nixosPreset.id],
    });
    try {
      const conflict = await adminGql(START, {
        purpose: 'IDLE',
        workloadIds: [dirtyId.toString()],
      }, token);
      expect(conflict.errors?.[0]?.message).toBe('workload cannot depend on multiple containers');
    } finally {
      await db
        .collection('cloudworkloads')
        .deleteOne({ _id: dirtyId })
        .catch(() => {});
    }
  }, 120_000);

  it('API-WCVQ-ADM7: workloads path allows 10 executables + explicit compatible container and rejects 11 executables', async () => {
    const selections = [
      ...tenUbuntu.map((w) => ({ workloadId: w.id })),
      { workloadId: ubuntuPreset.id },
    ];
    const started = await startContainer({ workloads: selections });
    expect(started.containerKey).toBe('ubuntu-container');
    const stored = await readStoredPlan(started.id);
    expect(stored.plan).toHaveLength(10);
    const expectedIds = tenUbuntu.map((w) => w.id);
    expect(new Set(stored.plan.map((e) => e.workloadId))).toEqual(new Set(expectedIds));
    expect(stored.plan.some((e) => e.workloadId === ubuntuPreset.id)).toBe(false);
    expect(stored.workloadIds).toEqual(expectedIds);
    expect(stored.workloadIds).not.toContain(ubuntuPreset.id);
    expect(started.workloads.map((w) => w.id)).toEqual(expectedIds);
    await destroyContainer(started.id);

    const before = await containerCount();
    const overflow = await adminGql(START, {
      purpose: 'IDLE',
      workloads: [
        ...tenUbuntu.map((w) => ({ workloadId: w.id })),
        { workloadId: eleventhUbuntu.id },
        { workloadId: ubuntuPreset.id },
      ],
    }, token);
    expect(overflow.errors?.[0]?.message).toBe('expanded workloads exceed 10');
    expect(await containerCount()).toBe(before);
  }, 120_000);

  it('API-WCVQ-ADM8: enforces auth, purpose guard, and mutual exclusion without side effects', async () => {
    const anonCreate = await adminGql(CREATE, {
      input: { name: `wcvq-adm8-anon-${suffix}`, initScript: 'echo x' },
    });
    expect(anonCreate.errors?.[0]?.message).toBe('Not authenticated');
    const anonUpdate = await adminGql(UPDATE, {
      id: new mongoose.Types.ObjectId().toString(),
      input: { displayName: 'x' },
    });
    expect(anonUpdate.errors?.[0]?.message).toBe('Not authenticated');
    const anonStart = await adminGql(START, { purpose: 'IDLE' });
    expect(anonStart.errors?.[0]?.message).toBe('Not authenticated');

    const before = await containerCount();
    const workflow = await adminGql(START, { purpose: 'WORKFLOW' }, token);
    expect(workflow.errors?.[0]?.message).toBe('该任务类型暂未开放');
    const both = await adminGql(START, {
      purpose: 'IDLE',
      workloadIds: [ubuntuPreset.id],
      workloads: [{ workloadId: ubuntuPreset.id }],
    }, token);
    expect(both.errors?.[0]?.message).toBe('workloadIds and workloads cannot both be provided');
    expect(await containerCount()).toBe(before);
  });
});
