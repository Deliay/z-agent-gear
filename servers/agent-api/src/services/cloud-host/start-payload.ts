import { config } from '../../config/index.js';
import type {
  StartHarnessInput,
  StartHarnessStorageInput,
} from '../cloud-controller-client.js';
import { modelService } from '../model.js';
import { providerService } from '../provider.js';
import { buildModelProvision, projectProvision } from '../model-provision.js';
import type { Doc } from './shared.js';

/**
 * 云电脑创建与唤醒共用的启动载荷构造函数（叶子模块，避免 lifecycle ↔ session 循环依赖）。
 */
export function buildStartHarnessStoragePayload(
  storage: Doc,
  fromStatus: 'IDLE' | 'ARCHIVED',
): StartHarnessStorageInput {
  const archive = storage.currentArchive as Doc | null;
  const restorePath =
    fromStatus === 'ARCHIVED' && archive?.path ? String(archive.path) : null;
  return {
    id: String(storage._id),
    pvcName: String(storage.pvcName),
    sizeGi: Number(storage.sizeGi),
    workspaceId: String(storage.resourceWorkspaceId),
    ...(storage.storageClass ? { storageClass: String(storage.storageClass) } : {}),
    ...(restorePath ? { restore: { archivePath: restorePath } } : {}),
  };
}

export async function buildStartHarnessSecrets(params: {
  hostKey: string;
  modelApiKey: string;
}): Promise<StartHarnessInput['secrets']> {
  const models = await modelService.findAll();
  const providers = await providerService.findAll();
  const provision = buildModelProvision(models, providers);
  const legacy = projectProvision(provision);
  return {
    hostEndpoint: config.controllerApiInternalEndpoint,
    hostKey: params.hostKey,
    modelApiKey: params.modelApiKey,
    modelBaseUrl: config.cloudHostModelBaseUrl,
    modelIds: JSON.stringify(legacy.modelIds),
    modelContextLengths: JSON.stringify(legacy.modelContextLengths),
    modelProviders: JSON.stringify(provision),
    defaultWorkspace: config.cloudHostDefaultWorkspace,
  };
}

/**
 * 创建与唤醒共用的 startHarness 载荷装配器：锁定同一契约字段集合，
 * 避免两条链路各自拼装导致缺字段/字段名漂移。
 */
export function assembleStartHarnessInput(params: {
  input: Omit<StartHarnessInput, 'secrets' | 'storage'>;
  secrets: StartHarnessInput['secrets'];
  storage?: StartHarnessStorageInput | null;
}): StartHarnessInput {
  const { input, secrets, storage } = params;
  return {
    ...input,
    ...(storage ? { storage } : {}),
    secrets,
  };
}
