import { GraphQLError } from 'graphql';
import { config } from '../../config/index.js';
import { projectBuiltinHarnessTypes } from '../../models/harness-keys.js';
import { pickWorkingDirectoryId } from '../working-directory-compat.js';
import { getWorkspaceContext } from '../workspace-context.js';
import { CloudControllerRequestError } from '../cloud-controller-client.js';
import { iso, resolveHostHarnessKeys, type Doc } from './shared.js';

export function resolveDefaultWorkingDirectoryPath(
  host: Doc,
  directory: Doc | null,
  requestUserId: string,
  hasWorkspaceContext = Boolean(getWorkspaceContext()),
): string {
  if (!directory) return config.cloudHostDefaultWorkspace;
  const path = directory.path ? String(directory.path) : '';
  if (!path) return config.cloudHostDefaultWorkspace;
  const owned = hasWorkspaceContext
    ? String(directory.controllerId ?? '') === String(host.controllerId ?? '')
    : String(directory.userId ?? '') === String(host.userId ?? requestUserId);
  return owned ? path : config.cloudHostDefaultWorkspace;
}

export function mapCloudHost(host: Doc, activeSessionCount = 0): Doc {
  const harnessKeys = resolveHostHarnessKeys(host);
  return {
    id: String(host._id ?? host.id),
    name: host.name,
    controllerId: String(host.controllerId),
    status: host.status,
    harnessTypes: projectBuiltinHarnessTypes(harnessKeys),
    harnessKeys,
    defaultSessionId: host.defaultSessionId ? String(host.defaultSessionId) : null,
    activeSessionCount,
    containerId: host.containerId ?? null,
    createdAt: iso(host.createdAt) ?? new Date(0).toISOString(),
    readyAt: iso(host.readyAt),
    stoppedAt: iso(host.stoppedAt),
    failureReason: host.failureReason ?? null,
    deletedAt: iso(host.deletedAt),
    githubAccountId: host.githubAccountId ? String(host.githubAccountId) : null,
    workspaceId: host.resourceWorkspaceId ? String(host.resourceWorkspaceId) : null,
    workingDirectoryId: (() => {
      const value = pickWorkingDirectoryId(host, 'workspaceId');
      return value ? String(value) : null;
    })(),
    hasDefaultWorkingDirectory: Boolean(pickWorkingDirectoryId(host, 'workspaceId')),
    hasDefaultWorkspace: Boolean(pickWorkingDirectoryId(host, 'workspaceId')),
    storageId: host.storageId ? String(host.storageId) : null,
    specId: host.specId ? String(host.specId) : null,
    specName: host.specName ?? null,
    specCpu: host.specCpu ?? null,
    specMemoryGi: host.specMemoryGi ?? null,
    specEphemeralStorageGi: host.specEphemeralStorageGi ?? null,
    containerKey:
      typeof host.containerKey === 'string' && host.containerKey.trim()
        ? host.containerKey
        : 'ubuntu-container',
    containerDisplayName:
      typeof host.containerDisplayName === 'string' && host.containerDisplayName.trim()
        ? host.containerDisplayName
        : 'Ubuntu',
  };
}

export function mapAgentGearUpgradeError(err: unknown): string {
  if (err instanceof CloudControllerRequestError) {
    switch (err.code) {
      case 'NOT_FOUND':
        return 'Cloud host not found';
      case 'CONTAINER_NOT_ONLINE':
      case 'UPGRADE_NOT_ACCEPTED':
        return 'container is not online';
      case 'UPGRADE_UNSUPPORTED':
        return 'agent-gear upgrade is not supported by the current version';
      case 'UPGRADE_IN_PROGRESS':
        return 'agent-gear upgrade already in progress';
      default:
        return err.message;
    }
  }
  return err instanceof Error ? err.message : String(err);
}

const CLOUD_HOST_PUBLIC_ERRORS = new Set(
  [
    'name is required',
    'name is too long',
    'insufficient balance',
    'harness feature is disabled',
    'cloud host is not configured',
    'control plane unavailable',
    'billing service unavailable',
    'Github 账号不存在或不属于当前用户',
    'github account is locked',
    'Cloud host not found',
    'cloud host is not running',
    'stop the cloud host before deleting',
    'stopping this cloud host will permanently lose all active sessions',
    'session is ended',
    'global workspace is read-only',
    'storage feature is disabled',
    'storage not found',
    'storage is not attachable',
    'storage size must be between 1 and 30 Gi',
    'spec not found',
    'controller not supported: only cloud host or local controller',
    'workspace not found',
    'Working directory not found',
    'local linkage requires exactly 1 repo',
    'workflow must contain a human node',
    'invalid label name',
    'at least one repo is required',
    'too many repos',
    'linkage not found',
    'container is not online',
    'agent-gear upgrade is not supported by the current version',
    'agent-gear upgrade already in progress',
    'harnessTypes and harnessKeys are mutually exclusive',
    'container workload cannot be installed at runtime',
  ].map((message) => message.toLowerCase()),
);

const CLOUD_HOST_PUBLIC_ERROR_PREFIXES = [
  'unsupported harness type:',
  'harness is not available:',
  'invalid harness key:',
  'container image is not available:',
  'workload is incompatible with selected container:',
  'invalid workload:',
  'workload is not installable:',
  'invalid workload parameter:',
  'dependency workload not found:',
  'dependency cycle detected',
  'too many workloads (max',
  'workloads exceed',
  '前缀地址',
  'label name already exists:',
  'repo not authorized:',
  'label sync failed:',
] as const;

export function toCloudHostGraphQLError(err: unknown): never {
  if (err instanceof GraphQLError) throw err;
  const message = err instanceof Error ? err.message : String(err);
  if (
    CLOUD_HOST_PUBLIC_ERRORS.has(message.toLowerCase()) ||
    CLOUD_HOST_PUBLIC_ERROR_PREFIXES.some((prefix) => message.startsWith(prefix))
  ) {
    if (message.toLowerCase() === 'working directory not found') {
      throw new GraphQLError(message, { extensions: { code: 'WORKING_DIRECTORY_NOT_FOUND' } });
    }
    throw new GraphQLError(message);
  }
  throw new GraphQLError('internal error');
}
