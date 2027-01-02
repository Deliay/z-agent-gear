import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { adminGql } from './helpers.js';

export const REFRESH_MIGRATION_NAME = '029-nixos-runtime-refresh';
export const BASE_MIGRATION_NAME = '028-container-workloads-and-nixos';

export const PLAYWRIGHT_DOWNLOAD_HOST_DEFAULT =
  'https://registry.npmmirror.com/-/binary/playwright';

export const PLAYWRIGHT_DOWNLOAD_HOST_HISTORICAL_VALUES = [
  'https://nexus.internal.fffdan.com/repository/playwright-proxy',
  'https://nexus.internal.fffdan.com/repository/playwright-proxy/',
  'https://npmmirror.com/mirrors/playwright',
  'https://npmmirror.com/mirrors/playwright/',
] as const;

export const LEGACY_INTERNAL_HOSTS = [
  'nexus.internal.fffdan.com',
  'core.harbor.internal.fffdan.com',
] as const;

export const NIXOS_PRESET_NAMES = [
  'Node.js (NixOS)',
  '.NET (NixOS)',
  'MongoDB (NixOS)',
  'Playwright (NixOS)',
] as const;

export type NixosPresetName = (typeof NIXOS_PRESET_NAMES)[number];

export const NIXOS_PRESET_KEY_BY_NAME: Record<NixosPresetName, string> = {
  'Node.js (NixOS)': 'nodejs-nixos',
  '.NET (NixOS)': 'dotnet-nixos',
  'MongoDB (NixOS)': 'mongodb-nixos',
  'Playwright (NixOS)': 'playwright-nixos',
};

/** 旧 Ubuntu 预置项（迁移 029 不得修改）。 */
export const OLD_UBUNTU_PRESET_NAMES = ['Playwright', 'Node.js', 'MongoDB', '.NET'] as const;
export const CONTAINER_KEYS = ['nixos-container', 'ubuntu-container'] as const;

/**
 * 029 目标脚本的 SHA-256（与 `servers/admin-api/src/migrations/029-nixos-runtime-refresh.ts`
 * 的 NODEJS_NIXOS_SCRIPT_V2 / PLAYWRIGHT_NIXOS_SCRIPT_V2 字节一致），用于两阶段升级用例断言「与
 * fresh 目标脚本字节一致」而不跨包导入服务端代码。
 */
export const TARGET_SCRIPT_SHA256: Record<string, string> = {
  'nodejs-nixos': '58d67e261d08c796807b604ad1d754cabc5667d38493ea01cef7f6d4a9e49085',
  'dotnet-nixos': '91ddb2df60c316e97b0f33379dc6058be66a219b6137b77f000bda527bbc53af',
  'mongodb-nixos': 'ed79f3d358081116957affa55d85a67f7590cf37588ed28be6a19a088a6406f0',
  'playwright-nixos': '43b4c59e126fcf910a3652c934ee6e42f3288040582d53b09b5d9b52fb1ff782',
};

export interface WorkloadParamNode {
  key: string;
  label: string;
  type: string;
  options: string[];
  defaultValue: unknown;
}

export interface WorkloadNode {
  id: string;
  name: string;
  initScript: string | null;
  postScript: string | null;
  paramSchema: WorkloadParamNode[];
  dependsOnWorkloadIds: string[];
  isPreset: boolean;
  workloadKind: string;
  harnessType: string | null;
  containerKey: string | null;
  containerImage: string | null;
  visibility: string;
  visibleTenantIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ParamFieldInput {
  key: string;
  label: string;
  type: string;
  options: string[];
  defaultValue: unknown;
}

interface AdminMigrationsDoc {
  name: string;
  executedAt?: Date | string;
}

export function uniqueSuffix(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text).digest('hex');
}

/**
 * 按精确 `name` 过滤 4 条 NixOS 预置项并构建 Map；不依赖 GraphQL 不暴露的 `presetKey`，
 * 也不依赖全局列表长度。缺失或同精确 name 多条时直接抛错（核心用例不得静默继续）。
 */
export function parseNixosPresets(list: WorkloadNode[]): Map<NixosPresetName, WorkloadNode> {
  const result = new Map<NixosPresetName, WorkloadNode>();
  for (const name of NIXOS_PRESET_NAMES) {
    const matches = list.filter((workload) => workload.name === name);
    if (matches.length !== 1) {
      throw new Error(
        `API-NIX fixture: expected exactly one NixOS preset with name "${name}", got ${matches.length}`,
      );
    }
    result.set(name, matches[0]);
  }
  return result;
}

/** 在 GraphQL 工作负载列表里按 `workloadKind==='CONTAINER' && containerKey===...` 解析基础镜像 id。 */
export function resolveContainerId(list: WorkloadNode[], containerKey: string): string {
  const container = list.find(
    (workload) => workload.workloadKind === 'CONTAINER' && workload.containerKey === containerKey,
  );
  if (!container) {
    throw new Error(`API-NIX fixture: container workload "${containerKey}" not found`);
  }
  return container.id;
}

export function getParam(workload: WorkloadNode, key: string): WorkloadParamNode | undefined {
  return workload.paramSchema?.find((param) => param.key === key);
}

export function toParamInputs(workload: WorkloadNode): ParamFieldInput[] {
  return (workload.paramSchema ?? []).map((param) => ({
    key: param.key,
    label: param.label,
    type: param.type,
    options: param.options ?? [],
    defaultValue: param.defaultValue,
  }));
}

const UPDATE_WORKLOAD = `
  mutation AdminUpdateCloudWorkload($id: ID!, $input: UpdateCloudWorkloadInput!) {
    adminUpdateCloudWorkload(id: $id, input: $input) {
      id name initScript postScript
      paramSchema { key label type options defaultValue }
      dependsOnWorkloadIds isPreset workloadKind harnessType containerKey containerImage
      visibility visibleTenantIds createdAt updatedAt
    }
  }
`;

/** 恢复管理员编辑前的 prebuilt `initScript` 与 `paramSchema`（只回写这两个字段，避免触碰其他字段）。 */
export async function restoreWorkload(snapshot: WorkloadNode, token: string): Promise<void> {
  const res = await adminGql(UPDATE_WORKLOAD, {
    id: snapshot.id,
    input: {
      initScript: snapshot.initScript,
      paramSchema: toParamInputs(snapshot),
    },
  }, token);
  if (res.errors?.length) {
    throw new Error(`restoreWorkload(${snapshot.name}) failed: ${res.errors.map((e) => e.message).join('; ')}`);
  }
}

export async function mongoDb(): Promise<mongoose.mongo.Db> {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('MONGODB_URI is required for DB assertions (Aspire shared Mongo)');
  }
  if (mongoose.connection.readyState === 0) {
    await mongoose.connect(uri);
  }
  const db = mongoose.connection.db;
  if (!db) {
    throw new Error('MongoDB connection is not ready (db unavailable)');
  }
  return db;
}

export async function readAdminMigrations(
  db: mongoose.mongo.Db,
): Promise<Array<{ name: string; executedAt?: string }>> {
  const docs = await db
    .collection<AdminMigrationsDoc>('admin_migrations')
    .find({ name: { $exists: true } })
    .toArray();
  return docs.map((doc) => ({
    name: doc.name,
    executedAt: doc.executedAt instanceof Date ? doc.executedAt.toISOString() : doc.executedAt,
  }));
}

export async function readPresetDocs(
  db: mongoose.mongo.Db,
  presetKeys: string[],
): Promise<Array<Record<string, unknown>>> {
  return db
    .collection('cloudworkloads')
    .find({ presetKey: { $in: presetKeys } })
    .sort({ presetKey: 1 })
    .toArray();
}
