import { describe, it, expect, vi, beforeEach } from 'vitest';
import mongoose from 'mongoose';

const h = vi.hoisted(() => ({
  config: {
    harnessEnabled: true,
    harnessContainerTtlSeconds: 86400,
    cloudControllerUrl: 'http://cc:10004',
    internalApiToken: 'internal-token',
    controllerApiPublicEndpoint: 'wss://controller-api',
    controllerApiInternalEndpoint: 'wss://controller-api-internal',
    cloudHostModelBaseUrl: 'http://admin-api:8002/v1',
    cloudHostDefaultWorkspace: '/home/worker/workspace',
    agentGearAutoUpdateIntervalMinutes: 10,
  },
}));

vi.mock('../config/index.js', () => ({ config: h.config }));

vi.mock('../models/cloud-host.js', () => ({
  HARNESS_TYPES: ['OPENCODE', 'KIMI_CODE', 'DEEPSEEK_HARNESS'],
  HARNESS_ACP_TYPES: {
    OPENCODE: 'opencode',
    KIMI_CODE: 'kimi_code',
    DEEPSEEK_HARNESS: 'deepseek_harness',
  },
  normalizeCloudHostEverReady: (host: { everReady?: boolean; readyAt?: Date | null }) =>
    typeof host.everReady === 'boolean' ? host.everReady : host.readyAt != null,
  CloudHost: {
    countDocuments: vi.fn(),
    create: vi.fn(),
    deleteOne: vi.fn(),
    find: vi.fn(),
    findOne: vi.fn(),
    findById: vi.fn(),
    findByIdAndUpdate: vi.fn(),
    findOneAndUpdate: vi.fn(),
    updateOne: vi.fn(),
  },
}));

vi.mock('../models/controller.js', () => ({
  Controller: { deleteOne: vi.fn(), findOne: vi.fn() },
}));

vi.mock('../models/controller-key.js', () => ({
  ControllerKey: { deleteOne: vi.fn() },
}));

vi.mock('../models/working-directory.js', () => ({
  WorkingDirectory: { deleteOne: vi.fn() },
}));

vi.mock('../models/github-account.js', () => ({
  GitHubAccount: { findOne: vi.fn() },
}));

vi.mock('../models/session.js', () => ({
  Session: { countDocuments: vi.fn(), find: vi.fn(), aggregate: vi.fn() },
}));

vi.mock('./billing-client.js', () => ({
  BillingServiceUnavailableError: class BillingServiceUnavailableError extends Error {},
  InsufficientBalanceError: class InsufficientBalanceError extends Error {},
  billingClient: {
    getAccount: vi.fn(),
    createCharge: vi.fn(),
    refundCharge: vi.fn(),
    createCloudHostApiKey: vi.fn(),
    revokeApiKeysByHost: vi.fn(),
  },
}));

vi.mock('./cloud-controller-client.js', () => ({
  CloudControllerUnavailableError: class CloudControllerUnavailableError extends Error {
    readonly failureKind?: string;
    readonly status?: number;
    readonly code?: string;
    constructor(
      message = 'control plane unavailable',
      meta?: { failureKind?: string; status?: number; code?: string },
    ) {
      super(message);
      this.name = 'CloudControllerUnavailableError';
      this.failureKind = meta?.failureKind;
      this.status = meta?.status;
      this.code = meta?.code;
    }
  },
  CloudControllerRequestError: class CloudControllerRequestError extends Error {
    readonly failureKind = 'http';
    constructor(
      public readonly status: number,
      public readonly code: string,
      message?: string,
    ) {
      super(message ?? code);
      this.name = 'CloudControllerRequestError';
    }
  },
  CloudControllerClient: class {},
  cloudControllerClient: {
    startHarness: vi.fn(),
    destroyContainer: vi.fn(),
    listContainers: vi.fn(),
    upgradeAgentGear: vi.fn(),
  },
}));

vi.mock('./cloud-workload-reader.js', () => ({
  harnessSlug: (type: string) => type.toLowerCase(),
  cloudWorkloadReader: { findHarnessPreset: vi.fn(), findHarnessWorkload: vi.fn(), listHarnessWorkloads: vi.fn() },
  toHarnessSpec: (workload: {
    harnessKey?: string;
    displayName?: string;
    acpCommand?: string;
    acpArgs?: string[];
    probeCommand?: string | null;
  }) => ({
    key: workload.harnessKey,
    displayName: workload.displayName,
    command: workload.acpCommand,
    args: workload.acpArgs ?? [],
    probeCommand: workload.probeCommand ?? null,
  }),
}));

vi.mock('./key-cache.js', () => ({ evictKeyById: vi.fn() }));

vi.mock('./model.js', () => ({ modelService: { findAll: vi.fn() } }));

vi.mock('./provider.js', () => ({ providerService: { findAll: vi.fn() } }));

vi.mock('./session.js', () => ({
  sessionService: { create: vi.fn(), endByController: vi.fn() },
}));

vi.mock('./controller-key.js', () => ({
  controllerKeyService: { createForCloudHost: vi.fn() },
}));

vi.mock('./controller.js', () => ({
  controllerService: {
    createCloudHostController: vi.fn(),
    markCloudHostOffline: vi.fn(),
  },
}));

vi.mock('./working-directory.js', () => ({
  workingDirectoryService: { ensureCloudHostWorkingDirectory: vi.fn() },
}));

const catalogMock = vi.hoisted(() => ({
  listStandard: vi.fn(),
  listStandardAll: vi.fn(),
  findById: vi.fn(),
  findByPresetKey: vi.fn(),
  findGithubPreset: vi.fn(),
  listAll: vi.fn(),
  listAllUnfiltered: vi.fn(),
  listContainers: vi.fn(),
  findContainerByKey: vi.fn(),
  findByIds: vi.fn(),
}));

vi.mock('./cloud-workload-catalog.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./cloud-workload-catalog.js')>();
  return {
    ...actual,
    cloudWorkloadCatalog: catalogMock,
  };
});

const visibilityMock = vi.hoisted(() => ({
  logVisibilityDenied: vi.fn(),
}));
vi.mock('./workload-visibility.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./workload-visibility.js')>();
  return {
    ...actual,
    logVisibilityDenied: visibilityMock.logVisibilityDenied,
  };
});
vi.mock('./cloud-host-issues-linkage.js', () => ({
  cloudHostIssuesLinkageService: { deleteByController: vi.fn().mockResolvedValue(0) },
}));
vi.mock('./workflow/configured.js', () => ({
  configuredWorkflowService: { deleteRepoScopedByController: vi.fn().mockResolvedValue(0) },
}));

vi.mock('./cloud-storage-service.js', () => ({
  cloudStorageService: {
    attachStorage: vi.fn(),
    releaseStorage: vi.fn(),
    markAttached: vi.fn(),
    markArchiving: vi.fn(),
    detachToIdle: vi.fn(),
    getSummary: vi.fn(),
    reconcileFromTerminal: vi.fn().mockResolvedValue(false),
    recordContainer: vi.fn(),
  },
}));

const specServiceMock = vi.hoisted(() => ({
  findVisibleById: vi.fn(),
  listVisible: vi.fn(),
  quoteById: vi.fn(),
  quoteHourlyCredits: vi.fn(),
}));
vi.mock('./cloud-host-spec-service.js', () => ({
  cloudHostSpecService: specServiceMock,
  buildCloudHostSpecSnapshot: vi.fn(),
  fallbackSpecHourlyCredits: vi.fn(),
}));

const agentGearVersionMock = vi.hoisted(() => ({
  getLatestAgentGearVersion: vi.fn(),
}));
vi.mock('./agent-gear-version.js', () => agentGearVersionMock);

vi.mock('../models/cloud-container.js', () => ({
  CloudContainer: { findOne: vi.fn() },
}));

const wdCompatHoisted = vi.hoisted(() => ({
  deleteWorkingDirectoryRows: vi.fn(),
  legacyFindOneWorkingDirectory: vi.fn(),
  pickWorkingDirectoryId: (doc: Record<string, unknown> | null | undefined, legacy: string) => {
    if (!doc) return null;
    const canonical = doc.workingDirectoryId;
    return canonical !== undefined && canonical !== null ? canonical : (doc[legacy] ?? null);
  },
}));
vi.mock('./working-directory-compat.js', () => wdCompatHoisted);

import { CloudHostService, mapAgentGearUpgradeError, resolveDefaultWorkingDirectoryPath, toCloudHostGraphQLError } from './cloud-host-service.js';
import { KeyedMutex } from './keyed-mutex.js';

function createTestHostService(extra: Record<string, unknown> = {}) {
  return new CloudHostService({
    hostMutex: new KeyedMutex(),
    userMutex: new KeyedMutex(),
    ...(extra as object),
  } as never);
}
import { CloudContainer } from '../models/cloud-container.js';
import { getLatestAgentGearVersion } from './agent-gear-version.js';
import {
  CloudControllerRequestError,
  CloudControllerUnavailableError,
} from './cloud-controller-client.js';
import { runWithWorkspace } from './workspace-context.js';
import { CloudHost } from '../models/cloud-host.js';
import { Controller } from '../models/controller.js';
import { ControllerKey } from '../models/controller-key.js';
import { WorkingDirectory } from '../models/working-directory.js';
import { Session } from '../models/session.js';
import { billingClient, BillingServiceUnavailableError, InsufficientBalanceError } from './billing-client.js';
import { cloudControllerClient } from './cloud-controller-client.js';
import { cloudWorkloadReader } from './cloud-workload-reader.js';
import { evictKeyById } from './key-cache.js';
import { modelService } from './model.js';
import { providerService } from './provider.js';
import { sessionService } from './session.js';
import { controllerKeyService } from './controller-key.js';
import { controllerService } from './controller.js';
import { workingDirectoryService } from './working-directory.js';
import { GitHubAccount } from '../models/github-account.js';
import { cloudHostIssuesLinkageService } from './cloud-host-issues-linkage.js';
import { configuredWorkflowService } from './workflow/configured.js';
import { cloudStorageService } from './cloud-storage-service.js';

const HOST_ID = '507f1f77bcf86cd799439011';
const STORAGE_ID = '507f1f77bcf86cd7994390a9';
const CONTROLLER_ID = '507f1f77bcf86cd799439012';
const WORKSPACE_ID = '507f1f77bcf86cd799439013';
const SPEC_ID = '507f1f77bcf86cd7994390b1';

function oid(id: string) {
  return { toString: () => id };
}

function chain(value: unknown) {
  return { lean: vi.fn().mockResolvedValue(value) } as never;
}

function hostDoc(overrides: Record<string, unknown> = {}) {
  return {
    _id: oid(HOST_ID),
    userId: oid('user-1'),
    name: 'my-cloud',
    harnessTypes: ['OPENCODE'],
    status: 'STARTING',
    controllerId: oid(CONTROLLER_ID),
    keyId: oid('key-1'),
    workspaceId: oid(WORKSPACE_ID),
    containerId: 'container-1',
    defaultSessionId: null,
    createdAt: new Date('2026-10-20T00:00:00.000Z'),
    readyAt: null,
    stoppedAt: null,
    failureReason: null,
    deletedAt: null,
    ...overrides,
  };
}

function setupCreateSuccess() {
  vi.mocked(CloudHost.countDocuments).mockResolvedValue(0 as never);
  vi.mocked(billingClient.getAccount).mockResolvedValue({ id: 'account-1' } as never);
  vi.mocked(billingClient.createCharge).mockResolvedValue({
    charged: true,
    invoice: {},
    receipt: {},
  } as never);
  vi.mocked(controllerKeyService.createForCloudHost).mockResolvedValue({
    key: { id: 'key-1' },
    rawKey: 'zag_k_1_raw',
  } as never);
  vi.mocked(controllerService.createCloudHostController).mockResolvedValue({} as never);
  vi.mocked(workingDirectoryService.ensureCloudHostWorkingDirectory).mockResolvedValue({
    id: WORKSPACE_ID,
  } as never);
  vi.mocked(CloudHost.create).mockResolvedValue({} as never);
  vi.mocked(modelService.findAll).mockResolvedValue([
    { name: 'model-a', isEnabled: true, contextLength: 128000, scope: 'user', providerId: 'provider-1' },
    { name: 'model-a', isEnabled: true, contextLength: 64000, scope: 'user', providerId: 'provider-1' },
    { name: 'model-b', isEnabled: true, contextLength: null, scope: 'user', providerId: 'provider-1' },
    { name: 'disabled', isEnabled: false, contextLength: 1000, scope: 'user', providerId: 'provider-1' },
  ] as never);
  vi.mocked(providerService.findAll).mockResolvedValue([
    {
      id: 'provider-1',
      name: '我的 OpenAI',
      isEnabled: true,
      createdAt: '2026-01-01T00:00:00.000Z',
    },
  ] as never);
  vi.mocked(billingClient.createCloudHostApiKey).mockResolvedValue({
    apiKey: { id: 'model-key-1' },
    secret: 'zag_sk_secret',
  } as never);
  vi.mocked(cloudWorkloadReader.findHarnessWorkload).mockResolvedValue({
    id: 'preset-1',
    name: 'OpenCode（Harness）',
    displayName: 'OpenCode',
    harnessKey: 'opencode',
    initScript: 'echo',
    postScript: null,
    paramSchema: [],
    acpCommand: 'opencode',
    acpArgs: ['acp'],
    probeCommand: 'opencode -v',
  } as never);
  vi.mocked(cloudControllerClient.startHarness).mockResolvedValue({
    id: 'container-1',
    status: 'creating',
  } as never);
  vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
    chain(hostDoc({ containerId: 'container-1' })) as never,
  );
  vi.mocked(CloudHost.findById).mockReturnValue(
    chain(hostDoc({ containerId: 'container-1' })) as never,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  specServiceMock.findVisibleById.mockResolvedValue({
    _id: SPEC_ID,
    name: '8C 16G 20G',
    cpu: 8,
    memoryGi: 16,
    ephemeralStorageGi: 20,
  });
  h.config.harnessEnabled = true;
  catalogMock.listStandard.mockResolvedValue([]);
  catalogMock.listStandardAll.mockResolvedValue([]);
  catalogMock.listAllUnfiltered.mockResolvedValue([]);
  catalogMock.listContainers.mockResolvedValue([]);
  catalogMock.findContainerByKey.mockResolvedValue(null);
  vi.mocked(CloudHost.findByIdAndUpdate).mockReset();
  vi.mocked(CloudHost.findOneAndUpdate).mockReset();
  vi.mocked(CloudHost.findById).mockReset();
  vi.mocked(billingClient.revokeApiKeysByHost).mockResolvedValue(undefined as never);
  vi.mocked(billingClient.createCharge).mockResolvedValue({
    charged: true,
    invoice: {},
    receipt: {},
  } as never);
  vi.mocked(billingClient.refundCharge).mockResolvedValue({
    invoice: null,
    receipt: null,
  } as never);
  vi.mocked(evictKeyById).mockResolvedValue(undefined as never);
  vi.mocked(WorkingDirectory.deleteOne).mockResolvedValue(undefined as never);
  wdCompatHoisted.deleteWorkingDirectoryRows.mockResolvedValue(undefined as never);
  wdCompatHoisted.legacyFindOneWorkingDirectory.mockResolvedValue(null as never);
  vi.mocked(Controller.deleteOne).mockResolvedValue(undefined as never);
  vi.mocked(ControllerKey.deleteOne).mockResolvedValue(undefined as never);
  vi.mocked(CloudHost.deleteOne).mockResolvedValue(undefined as never);
  vi.mocked(CloudHost.updateOne).mockResolvedValue(undefined as never);
  vi.mocked(cloudControllerClient.listContainers).mockReset();
  vi.mocked(cloudControllerClient.listContainers).mockResolvedValue([] as never);
  vi.mocked(cloudControllerClient.destroyContainer).mockReset();
  vi.mocked(cloudControllerClient.destroyContainer).mockResolvedValue(undefined as never);
});

describe('CloudHostService', () => {
  const service = createTestHostService();

  describe('capabilities', () => {
    it('returns visible harness options (builtin + custom)', async () => {
      vi.mocked(cloudWorkloadReader.listHarnessWorkloads).mockResolvedValue([
        { harnessKey: 'opencode', displayName: 'OpenCode' },
        { harnessKey: 'my_agent', displayName: 'My Agent' },
      ] as never);
      await expect(service.getCapabilities('tenant-1')).resolves.toEqual({
        enabled: true,
        supportedHarnesses: ['opencode', 'my_agent'],
        harnessOptions: [
          { harnessKey: 'opencode', displayName: 'OpenCode', source: 'BUILTIN', available: true, containerKey: null },
          { harnessKey: 'my_agent', displayName: 'My Agent', source: 'CUSTOM', available: true, containerKey: null },
        ],
        containerOptions: [],
      });
      expect(cloudWorkloadReader.listHarnessWorkloads).toHaveBeenCalledWith('tenant-1');
    });

    it('T-AG-CAP1: derives harness containerKey from full dependency graph (direct/transitive/generic/hidden dep) without N+1', async () => {
      vi.mocked(cloudWorkloadReader.listHarnessWorkloads).mockResolvedValue([
        { id: 'h-generic', harnessKey: 'generic_h', displayName: 'Generic' },
        { id: 'h-ubuntu', harnessKey: 'ubuntu_h', displayName: 'Ubuntu H' },
        { id: 'h-nixos', harnessKey: 'nixos_h', displayName: 'NixOS H' },
        { id: 'h-transitive', harnessKey: 'transitive_h', displayName: 'Transitive H' },
        { id: 'h-hidden-dep', harnessKey: 'hidden_dep_h', displayName: 'Hidden Dep H' },
      ] as never);
      catalogMock.listContainers.mockResolvedValue([
        {
          id: 'c-ubuntu',
          name: 'Ubuntu',
          displayName: 'Ubuntu',
          workloadKind: 'container',
          containerKey: 'ubuntu-container',
          containerImage: 'registry.example.com/ubuntu:latest',
          isPreset: true,
          dependsOnWorkloadIds: [],
        },
        {
          id: 'c-nixos',
          name: 'NixOS',
          displayName: 'NixOS',
          workloadKind: 'container',
          containerKey: 'nixos-container',
          containerImage: 'registry.example.com/nixos:latest',
          isPreset: true,
          dependsOnWorkloadIds: [],
        },
      ]);
      catalogMock.listAllUnfiltered.mockResolvedValue([
        { id: 'c-ubuntu', name: 'Ubuntu', workloadKind: 'container', containerKey: 'ubuntu-container', dependsOnWorkloadIds: [] },
        { id: 'c-nixos', name: 'NixOS', workloadKind: 'container', containerKey: 'nixos-container', dependsOnWorkloadIds: [] },
        { id: 'w-std-nixos', name: 'NixOS Std', workloadKind: 'standard', dependsOnWorkloadIds: ['c-nixos'] },
        { id: 'h-generic', name: 'Generic', workloadKind: 'harness', dependsOnWorkloadIds: [] },
        { id: 'h-ubuntu', name: 'Ubuntu H', workloadKind: 'harness', dependsOnWorkloadIds: ['c-ubuntu'] },
        { id: 'h-nixos', name: 'NixOS H', workloadKind: 'harness', dependsOnWorkloadIds: ['c-nixos'] },
        { id: 'h-transitive', name: 'Transitive H', workloadKind: 'harness', dependsOnWorkloadIds: ['w-std-nixos'] },
        { id: 'h-hidden-dep', name: 'Hidden Dep H', workloadKind: 'harness', dependsOnWorkloadIds: ['c-hidden'] },
        { id: 'c-hidden', name: 'Hidden Container', workloadKind: 'container', containerKey: 'hidden-container', dependsOnWorkloadIds: [] },
      ]);

      const result = await service.getCapabilities('tenant-1');

      expect(result.harnessOptions).toEqual([
        { harnessKey: 'generic_h', displayName: 'Generic', source: 'CUSTOM', available: true, containerKey: null },
        { harnessKey: 'ubuntu_h', displayName: 'Ubuntu H', source: 'CUSTOM', available: true, containerKey: 'ubuntu-container' },
        { harnessKey: 'nixos_h', displayName: 'NixOS H', source: 'CUSTOM', available: true, containerKey: 'nixos-container' },
        { harnessKey: 'transitive_h', displayName: 'Transitive H', source: 'CUSTOM', available: true, containerKey: 'nixos-container' },
        { harnessKey: 'hidden_dep_h', displayName: 'Hidden Dep H', source: 'CUSTOM', available: true, containerKey: 'hidden-container' },
      ]);
      expect(result.supportedHarnesses).toEqual([
        'generic_h',
        'ubuntu_h',
        'nixos_h',
        'transitive_h',
        'hidden_dep_h',
      ]);
      expect(result.containerOptions.map((option) => option.containerKey)).toEqual([
        'ubuntu-container',
        'nixos-container',
      ]);
      expect(cloudWorkloadReader.listHarnessWorkloads).toHaveBeenCalledTimes(1);
      expect(catalogMock.listContainers).toHaveBeenCalledTimes(1);
      expect(catalogMock.listAllUnfiltered).toHaveBeenCalledTimes(1);
    });

    it('returns disabled when harness feature is off', async () => {
      h.config.harnessEnabled = false;
      await expect(service.getCapabilities()).resolves.toEqual({
        enabled: false,
        supportedHarnesses: [],
        harnessOptions: [],
        containerOptions: [],
      });
    });

    it('returns empty list when catalog read fails', async () => {
      vi.mocked(cloudWorkloadReader.listHarnessWorkloads).mockRejectedValue(new Error('mongo down'));
      await expect(service.getCapabilities()).resolves.toEqual({
        enabled: true,
        supportedHarnesses: [],
        harnessOptions: [],
        containerOptions: [],
      });
    });

    it('T-AG-CAP2: returns empty list when full catalog read fails', async () => {
      vi.mocked(cloudWorkloadReader.listHarnessWorkloads).mockResolvedValue([
        { id: 'h-opencode', harnessKey: 'opencode', displayName: 'OpenCode' },
      ] as never);
      catalogMock.listAllUnfiltered.mockRejectedValue(new Error('mongo down'));
      await expect(service.getCapabilities('tenant-1')).resolves.toEqual({
        enabled: true,
        supportedHarnesses: [],
        harnessOptions: [],
        containerOptions: [],
      });
    });
  });

  describe('create validation', () => {
    it('rejects when feature disabled', async () => {
      h.config.harnessEnabled = false;
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'x', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('harness feature is disabled');
    });

    it('rejects missing configuration without writing records', async () => {
      h.config.cloudHostModelBaseUrl = '';
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'x', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('cloud host is not configured');
      expect(CloudHost.create).not.toHaveBeenCalled();
      h.config.cloudHostModelBaseUrl = 'http://admin-api:8002/v1';
    });

    it('T-CHS1: 规格不存在/不可见时拒绝创建且不扣费不落库', async () => {
      setupCreateSuccess();
      specServiceMock.findVisibleById.mockResolvedValueOnce(null);
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'x', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('spec not found');
      expect(billingClient.createCharge).not.toHaveBeenCalled();
      expect(CloudHost.create).not.toHaveBeenCalled();
      expect(cloudControllerClient.startHarness).not.toHaveBeenCalled();
    });

    it('T-CHS2: 规格快照落库并随 startHarness 下发', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'x', harnessTypes: ['OPENCODE'] });
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          specId: SPEC_ID,
          specName: '8C 16G 20G',
          specCpu: 8,
          specMemoryGi: 16,
          specEphemeralStorageGi: 20,
        }),
      );
      expect(cloudControllerClient.startHarness).toHaveBeenCalledWith(
        expect.objectContaining({
          spec: {
            id: SPEC_ID,
            name: '8C 16G 20G',
            cpu: 8,
            memoryGi: 16,
            ephemeralStorageGi: 20,
          },
        }),
      );
    });

    it.each([
      ['   ', 'name is required'],
      ['x'.repeat(65), 'name is too long'],
    ])('validates name %s', async (name, message) => {
      await expect(service.create('user-1', { specId: SPEC_ID, name, harnessTypes: ['OPENCODE'] })).rejects.toThrow(
        message,
      );
    });

    it('T-AH3: harnessTypes 允许 0 个；白名单外仍报错、去重保序不变', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'x', harnessTypes: [] });
      expect(cloudWorkloadReader.findHarnessWorkload).not.toHaveBeenCalled();
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ harnessTypes: [] }),
      );
      expect(cloudControllerClient.startHarness).toHaveBeenCalledWith(
        expect.objectContaining({ harnessTypes: [], workloadPlan: [] }),
      );

      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'x', harnessTypes: ['UNKNOWN'] }),
      ).rejects.toThrow('unsupported harness type: UNKNOWN');
      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'x',
          harnessTypes: ['OPENCODE' as never, 'OPENCODE' as never],
        }),
      ).resolves.toBeDefined();
    });

    it('T-CH-GH1: 非法/非本人 githubAccountId 拒绝，合法则落库透传', async () => {
      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'x',
          harnessTypes: ['OPENCODE'],
          githubAccountId: 'not-an-object-id',
        }),
      ).rejects.toThrow('Github 账号不存在或不属于当前用户');

      vi.mocked(GitHubAccount.findOne).mockReturnValue(chain(null) as never);
      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'x',
          harnessTypes: ['OPENCODE'],
          githubAccountId: '507f1f77bcf86cd799439099',
        }),
      ).rejects.toThrow('Github 账号不存在或不属于当前用户');
      expect(CloudHost.create).not.toHaveBeenCalled();

      setupCreateSuccess();
      vi.mocked(GitHubAccount.findOne).mockReturnValue(
        chain({ _id: '507f1f77bcf86cd799439099' }) as never,
      );
      await service.create('user-1', { specId: SPEC_ID,
        name: 'owned',
        harnessTypes: ['OPENCODE'],
        githubAccountId: '507f1f77bcf86cd799439099',
      });
      expect(GitHubAccount.findOne).toHaveBeenCalledWith({
        _id: '507f1f77bcf86cd799439099',
        userId: 'user-1',
      });
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ githubAccountId: '507f1f77bcf86cd799439099' }),
      );
    });

    it('T-CH-GH2: 工作区上下文内可选用本工作区共享的 Github 账号（不按 userId 过滤）', async () => {
      setupCreateSuccess();
      vi.mocked(GitHubAccount.findOne).mockReturnValue(
        chain({ _id: '507f1f77bcf86cd799439099' }) as never,
      );

      await runWithWorkspace(
        {
          id: 'ws-team',
          tenantId: 'tenant-team',
          type: 'normal',
          role: 'developer',
          readOnly: false,
          globalWorkspaceId: 'ws-global',
        },
        () =>
          service.create('user-1', { specId: SPEC_ID,
            name: 'shared-gh',
            harnessTypes: ['OPENCODE'],
            githubAccountId: '507f1f77bcf86cd799439099',
          }),
      );

      expect(GitHubAccount.findOne).toHaveBeenCalledWith({
        _id: '507f1f77bcf86cd799439099',
      });
    });

    it('T-CH-C7: allows consecutive creates without one-active-host limit', async () => {
      setupCreateSuccess();
      vi.mocked(cloudWorkloadReader.findHarnessWorkload).mockResolvedValue({} as never);
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'first', harnessTypes: ['OPENCODE'] }),
      ).resolves.toMatchObject({ name: 'my-cloud' });
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'second', harnessTypes: ['OPENCODE'] }),
      ).resolves.toMatchObject({ name: 'my-cloud' });
      expect(CloudHost.create).toHaveBeenCalledTimes(2);
      expect(CloudHost.countDocuments).not.toHaveBeenCalled();
    });
  });

  describe('create orchestration', () => {
    it('creates controller/key/host and starts harness container (no default workspace)', async () => {
      setupCreateSuccess();
      const result = await service.create('user-1', { specId: SPEC_ID,
        name: ' my-cloud ',
        harnessTypes: ['OPENCODE'],
      });

      expect(result.name).toBe('my-cloud');
      expect(controllerKeyService.createForCloudHost).toHaveBeenCalled();
      expect(controllerService.createCloudHostController).toHaveBeenCalledWith(
        'user-1',
        expect.any(String),
        'my-cloud',
        'key-1',
      );
      expect(workingDirectoryService.ensureCloudHostWorkingDirectory).not.toHaveBeenCalled();
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'STARTING', harnessTypes: ['OPENCODE'], workspaceId: null }),
      );
      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload).toMatchObject({
        hostId: expect.any(String),
        controllerKeyId: 'key-1',
        containerApiKeyId: 'model-key-1',
        hostName: 'my-cloud',
        harnessTypes: ['opencode'],
        userId: 'user-1',
        tenantId: 'user-1',
        billingAccountId: 'account-1',
        agentGearMinVersion: '2.17.1',
        // 容器 TTL 仍作为留档下发；模型 Key 不再与其绑定有效期。
        expiresAt: expect.any(Date),
      });
      expect(billingClient.createCloudHostApiKey).toHaveBeenCalledWith({
        accountId: 'account-1',
        ownerType: 'tenant',
        ownerId: 'user-1',
        name: 'cloud-host:my-cloud',
        cloudHostId: expect.any(String),
      });
      expect(
        vi.mocked(billingClient.createCloudHostApiKey).mock.calls[0][0],
      ).not.toHaveProperty('expiresAt');
      expect(payload.workloadPlan).toEqual([
        { workloadId: 'preset-1', params: {}, implicit: false, required: false },
      ]);
      expect(payload.secrets).toMatchObject({
        // 云主机内访问控制器走 INTERNAL 地址，而非浏览器可达的 PUBLIC 地址
        hostEndpoint: 'wss://controller-api-internal',
        hostKey: 'zag_k_1_raw',
        modelApiKey: 'zag_sk_secret',
        modelIds: '["model-a","model-b"]',
        // 同名保留首个有效值；contextLength=null 与禁用模型不出现
        modelContextLengths: '{"model-a":128000}',
        defaultWorkspace: '/home/worker/workspace',
      });
      // ModelProvision 是唯一构建口径：zag 组恒首位（可为空），旧字段是其投影（D1/D4）
      expect(JSON.parse(payload.secrets.modelProviders)).toEqual({
        providers: [
          { vendorId: 'zag', displayName: 'Agent Gear', models: [] },
          {
            vendorId: 'provider-1',
            displayName: '我的 OpenAI',
            models: [
              { id: 'model-a', contextLength: 128000 },
              { id: 'model-b' },
            ],
          },
        ],
      });
    });

    it('T-AH-SPEC: startHarness 载荷携带 harnessSpecs（自定义/内置同构）', async () => {
    setupCreateSuccess();

    await service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] });

    const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
    expect(payload.harnessTypes).toEqual(['opencode']);
    expect(payload.harnessSpecs).toEqual([
      {
        key: 'opencode',
        displayName: 'OpenCode',
        command: 'opencode',
        args: ['acp'],
        probeCommand: 'opencode -v',
      },
    ]);
  });

  it('T-BILL2: 工作区上下文下计费 owner=workspace.tenantId 且 startHarness 下发 workspaceId', async () => {
      setupCreateSuccess();
      await runWithWorkspace(
        {
          id: 'ws-team-1',
          tenantId: 'tenant-team',
          type: 'normal',
          role: 'developer',
          readOnly: false,
          globalWorkspaceId: 'ws-global',
        },
        async () => {
          await service.create('user-1', { specId: SPEC_ID, name: 'team-host', harnessTypes: ['OPENCODE'] });
        },
      );
      expect(billingClient.getAccount).toHaveBeenCalledWith('tenant', 'tenant-team');
      expect(billingClient.createCloudHostApiKey).toHaveBeenCalledWith(
        expect.objectContaining({ ownerType: 'tenant', ownerId: 'tenant-team' }),
      );
      expect(cloudControllerClient.startHarness).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 'tenant-team', workspaceId: 'ws-team-1' }),
      );
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ resourceWorkspaceId: 'ws-team-1' }),
      );
    });

    it('T-CH-B1: 扣费发生在落库/拉起之前且键位正确', async () => {
      setupCreateSuccess();
      const result = await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
      });
      const hostId = String(result.id);
      const charge = vi.mocked(billingClient.createCharge).mock.calls[0][0];
      expect(charge).toMatchObject({
        accountId: 'account-1',
        productId: 'cloud_host.create',
        quantity: 1,
        refType: 'cloud_host',
        description: '创建云容器 my-cloud',
      });
      expect(charge.idempotentKey).toMatch(/^cloud_host\.create:[0-9a-f]{24}$/);
      expect(charge.refId).toBe(charge.idempotentKey.split(':')[1]);
      expect(hostId).toBeTruthy();
      const chargeOrder = vi.mocked(billingClient.createCharge).mock.invocationCallOrder[0];
      const createOrder = vi.mocked(CloudHost.create).mock.invocationCallOrder[0];
      const startOrder = vi.mocked(cloudControllerClient.startHarness).mock.invocationCallOrder[0];
      expect(chargeOrder).toBeLessThan(createOrder);
      expect(chargeOrder).toBeLessThan(startOrder);
    });

    it('T-CH-B2: 余额不足拒绝创建且不落库/不退款', async () => {
      setupCreateSuccess();
      const err = Object.create(InsufficientBalanceError.prototype);
      err.message = 'insufficient balance';
      vi.mocked(billingClient.createCharge).mockRejectedValue(err as never);
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('insufficient balance');
      expect(CloudHost.create).not.toHaveBeenCalled();
      expect(controllerKeyService.createForCloudHost).not.toHaveBeenCalled();
      expect(billingClient.refundCharge).not.toHaveBeenCalled();
    });

    it('T-CH-B3: 拉起失败先退款再回滚并映射控制面不可用', async () => {
      setupCreateSuccess();
      vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(new Error('boom'));
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('control plane unavailable');
      expect(billingClient.refundCharge).toHaveBeenCalledWith(
        expect.objectContaining({
          refundKey: expect.stringMatching(/^cloud_host\.create\.refund:/),
        }),
      );
      expect(CloudHost.deleteOne).toHaveBeenCalled();
    });

    it('T-HL-API9: 仅 KIMI_CODE 时 agentGearMinVersion=2.17.1', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'kimi-cloud', harnessTypes: ['KIMI_CODE'] });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.harnessTypes).toEqual(['kimi_code']);
      expect(payload.agentGearMinVersion).toBe('2.17.1');
    });

    it('T-HL-API9b: 多选取按类型最大值（opencode+kimi_code → 2.17.1）', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'multi', harnessTypes: ['OPENCODE', 'KIMI_CODE'] });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.agentGearMinVersion).toBe('2.17.1');
    });

    it('T-DS-API3: 仅 DEEPSEEK_HARNESS 时 agentGearMinVersion=2.17.1，混合取最大', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'deepseek-cloud', harnessTypes: ['DEEPSEEK_HARNESS'] });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.harnessTypes).toEqual(['deepseek_harness']);
      expect(payload.agentGearMinVersion).toBe('2.17.1');

      await service.create('user-1', { specId: SPEC_ID,
        name: 'deepseek-mixed',
        harnessTypes: ['OPENCODE', 'KIMI_CODE', 'DEEPSEEK_HARNESS'],
      });
      const mixedPayload = vi.mocked(cloudControllerClient.startHarness).mock.calls[1][0];
      expect(mixedPayload.agentGearMinVersion).toBe('2.17.1');
    });

    it('T-CW1: never creates a default workspace at create time', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] });

      // 默认工作区只在「Git 项目设置」初始化 Github 项目时按 targetPath 创建
      expect(workingDirectoryService.ensureCloudHostWorkingDirectory).not.toHaveBeenCalled();
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ workspaceId: null }),
      );
    });

    it('T-CW2: ready without a default workspace skips default session creation', async () => {
      const starting = hostDoc({ status: 'STARTING', workspaceId: null });
      const running = hostDoc({ status: 'RUNNING', workspaceId: null });
      vi.mocked(CloudHost.findOne).mockReturnValueOnce(chain(starting) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await expect(service.handleReady(HOST_ID)).resolves.toMatchObject({
        status: 'RUNNING',
        defaultSessionId: null,
        hasDefaultWorkspace: false,
      });
      expect(sessionService.create).not.toHaveBeenCalled();
    });

    it('persists createDefaultSession=false so ready skips the default session (D1)', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID,
        name: 'with-project',
        harnessTypes: ['OPENCODE'],
        createDefaultSession: false,
      });

      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'STARTING', createDefaultSession: false }),
      );
    });

    it('defaults createDefaultSession to true when omitted', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'legacy-shape', harnessTypes: ['OPENCODE'] });

      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ createDefaultSession: true }),
      );
    });

    it('rolls back and maps control plane failure', async () => {
      setupCreateSuccess();      vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(new Error('boom'));

      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('control plane unavailable');

      expect(billingClient.revokeApiKeysByHost).toHaveBeenCalled();
      expect(workingDirectoryService.ensureCloudHostWorkingDirectory).not.toHaveBeenCalled();
      expect(WorkingDirectory.deleteOne).not.toHaveBeenCalled();
      expect(Controller.deleteOne).toHaveBeenCalled();
      expect(evictKeyById).toHaveBeenCalledWith('key-1');
      expect(ControllerKey.deleteOne).toHaveBeenCalled();
      expect(CloudHost.deleteOne).toHaveBeenCalled();
      expect(CloudHost.create).toHaveBeenCalled();
    });

    it('maps model key mint failure to billing service unavailable', async () => {
      setupCreateSuccess();
      vi.mocked(billingClient.createCloudHostApiKey).mockRejectedValue(
        new BillingServiceUnavailableError('down'),
      );

      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('billing service unavailable');
      expect(cloudControllerClient.startHarness).not.toHaveBeenCalled();
      expect(CloudHost.deleteOne).toHaveBeenCalled();
    });

    it('A-1 reclaims the started container when a concurrent stop wins the CAS', async () => {
      setupCreateSuccess();
      // stop 抢先 CAS 成功；创建侧回写未命中。
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(null) as never);
      vi.mocked(CloudHost.findById).mockReturnValue(
        chain(hostDoc({ status: 'STOPPED', containerId: null })) as never,
      );

      const result = await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
      });

      expect(cloudControllerClient.destroyContainer).toHaveBeenCalledWith('container-1');
      expect(billingClient.revokeApiKeysByHost).toHaveBeenCalled();
      expect(result.status).toBe('STOPPED');
      expect(result.containerId).toBeNull();
    });

    it('不再将唯一索引冲突映射为 too many cloud hosts', async () => {
      setupCreateSuccess();
      vi.mocked(CloudHost.create).mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key error ... uniq_active_cloud_host_per_user'), {
          code: 11000,
        }),
      );
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('uniq_active_cloud_host_per_user');
      expect(billingClient.refundCharge).toHaveBeenCalled();
    });

    it('R2-18 rethrows unrelated unique-key conflicts', async () => {
      setupCreateSuccess();
      vi.mocked(CloudHost.create).mockRejectedValue(
        Object.assign(new Error('E11000 duplicate key error ... controllerkeys.keyHash_1'), {
          code: 11000,
        }),
      );
      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow('controllerkeys.keyHash_1');
    });

    it('serializes concurrent creates so both hosts can start', async () => {
      setupCreateSuccess();

      const results = await Promise.allSettled([
        service.create('user-1', { specId: SPEC_ID, name: 'first', harnessTypes: ['OPENCODE'] }),
        service.create('user-1', { specId: SPEC_ID, name: 'second', harnessTypes: ['OPENCODE'] }),
      ]);

      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
      expect(cloudControllerClient.startHarness).toHaveBeenCalledTimes(2);
    });
  });

  describe('create container image selection (T-AG-CR1..CR6)', () => {
    const UBUNTU_CONTAINER = {
      id: 'c-ubuntu',
      name: 'Ubuntu',
      displayName: 'Ubuntu',
      workloadKind: 'container',
      containerKey: 'ubuntu-container',
      containerImage: 'registry.example.com/ubuntu:latest',
      isPreset: true,
      dependsOnWorkloadIds: [],
      paramSchema: [],
      initScript: null,
    };
    const NIXOS_CONTAINER = {
      id: 'c-nixos',
      name: 'NixOS',
      displayName: 'NixOS',
      workloadKind: 'container',
      containerKey: 'nixos-container',
      containerImage: 'registry.example.com/nixos:latest',
      isPreset: true,
      dependsOnWorkloadIds: [],
      paramSchema: [],
      initScript: null,
    };
    const UBUNTU_STD_ID = '507f1f77bcf86cd7994390a5';
    const NIXOS_STD_ID = '507f1f77bcf86cd7994390a6';

    function expectNoCreateSideEffects() {
      expect(billingClient.getAccount).not.toHaveBeenCalled();
      expect(billingClient.createCharge).not.toHaveBeenCalled();
      expect(controllerKeyService.createForCloudHost).not.toHaveBeenCalled();
      expect(controllerService.createCloudHostController).not.toHaveBeenCalled();
      expect(CloudHost.create).not.toHaveBeenCalled();
      expect(cloudControllerClient.startHarness).not.toHaveBeenCalled();
    }

    it('T-AG-CR1: explicitly selected visible NixOS snapshot + startHarness image/containerKey', async () => {
      setupCreateSuccess();
      catalogMock.findContainerByKey.mockImplementation(
        async (key: string, _tenantId?: string | null, options?: { skipVisibility?: boolean }) =>
          !options?.skipVisibility && key === 'nixos-container'
            ? (NIXOS_CONTAINER as never)
            : null,
      );

      await service.create('user-1', {
        specId: SPEC_ID,
        name: 'nixos-host',
        harnessTypes: [],
        containerKey: 'nixos-container',
      });

      expect(catalogMock.findContainerByKey).toHaveBeenCalledWith('nixos-container', 'user-1');
      expect(visibilityMock.logVisibilityDenied).not.toHaveBeenCalled();
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          containerWorkloadId: 'c-nixos',
          containerKey: 'nixos-container',
          containerDisplayName: 'NixOS',
          containerImage: NIXOS_CONTAINER.containerImage,
        }),
      );
      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload).toMatchObject({
        image: NIXOS_CONTAINER.containerImage,
        containerKey: 'nixos-container',
      });
    });

    it('T-AG-CR2: omitted/null/blank containerKey resolves visible default Ubuntu record', async () => {
      setupCreateSuccess();
      catalogMock.findContainerByKey.mockImplementation(async (key: string) =>
        key === 'ubuntu-container' ? (UBUNTU_CONTAINER as never) : null,
      );

      const variants: Array<Record<string, unknown>> = [
        { name: 'default-omitted' },
        { name: 'default-null', containerKey: null },
        { name: 'default-blank', containerKey: '   ' },
      ];
      for (const variant of variants) {
        await service.create('user-1', {
          specId: SPEC_ID,
          harnessTypes: [],
          ...variant,
        } as never);
      }

      expect(catalogMock.findContainerByKey).toHaveBeenCalledTimes(3);
      expect(catalogMock.findContainerByKey).toHaveBeenNthCalledWith(1, 'ubuntu-container', 'user-1');
      expect(catalogMock.findContainerByKey).toHaveBeenNthCalledWith(2, 'ubuntu-container', 'user-1');
      expect(catalogMock.findContainerByKey).toHaveBeenNthCalledWith(3, 'ubuntu-container', 'user-1');
      expect(CloudHost.create).toHaveBeenCalledTimes(3);
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          containerWorkloadId: 'c-ubuntu',
          containerKey: 'ubuntu-container',
          containerDisplayName: 'Ubuntu',
          containerImage: UBUNTU_CONTAINER.containerImage,
        }),
      );
      for (const call of vi.mocked(cloudControllerClient.startHarness).mock.calls) {
        expect(call[0]).toMatchObject({
          image: UBUNTU_CONTAINER.containerImage,
          containerKey: 'ubuntu-container',
        });
      }
    });

    it('T-AG-CR3: explicitly hidden/missing containers rejected uniformly with explicit=true and zero side effects', async () => {
      setupCreateSuccess();
      const hiddenDoc = {
        ...NIXOS_CONTAINER,
        id: 'c-hidden',
        containerKey: 'hidden-container',
        containerImage: 'registry.example.com/hidden:latest',
      };
      catalogMock.findContainerByKey.mockImplementation(
        async (key: string, _tenantId?: string | null, options?: { skipVisibility?: boolean }) => {
          if (!options?.skipVisibility) return null;
          if (key === 'hidden-container') return hiddenDoc as never;
          if (key === 'nixos-container') return NIXOS_CONTAINER as never;
          return null;
        },
      );

      for (const key of ['hidden-container', 'nixos-container', 'missing-container']) {
        await expect(
          service.create('user-1', {
            specId: SPEC_ID,
            name: `reject-${key}`,
            harnessTypes: [],
            containerKey: key,
          }),
        ).rejects.toThrow(`container image is not available: ${key}`);
        expect(visibilityMock.logVisibilityDenied).toHaveBeenLastCalledWith(
          'create_cloud_host',
          'user-1',
          'not_visible',
          { containerKey: key, explicit: true },
        );
      }
      expectNoCreateSideEffects();
    });

    it('T-AG-CR4: default ubuntu-container exists but hidden is rejected with explicit=false and zero side effects', async () => {
      setupCreateSuccess();
      catalogMock.findContainerByKey.mockImplementation(
        async (key: string, _tenantId?: string | null, options?: { skipVisibility?: boolean }) =>
          options?.skipVisibility && key === 'ubuntu-container' ? (UBUNTU_CONTAINER as never) : null,
      );

      await expect(
        service.create('user-1', {
          specId: SPEC_ID,
          name: 'default-hidden',
          harnessTypes: [],
        }),
      ).rejects.toThrow('container image is not available: ubuntu-container');

      expect(catalogMock.findContainerByKey).toHaveBeenCalledWith('ubuntu-container', 'user-1');
      expect(catalogMock.findContainerByKey).toHaveBeenCalledWith('ubuntu-container', null, {
        skipVisibility: true,
      });
      expect(visibilityMock.logVisibilityDenied).toHaveBeenCalledWith(
        'create_cloud_host',
        'user-1',
        'not_visible',
        { containerKey: 'ubuntu-container', explicit: false },
      );
      expectNoCreateSideEffects();
    });

    it('T-AG-CR5: unseeded default falls back historically with info log and no image payload', async () => {
      setupCreateSuccess();
      catalogMock.findContainerByKey.mockResolvedValue(null);
      const logger = (service as unknown as {
        rt: { logger: { info: (...args: unknown[]) => void } };
      }).rt.logger;
      const infoSpy = vi.spyOn(logger, 'info');

      await service.create('user-1', {
        specId: SPEC_ID,
        name: 'legacy-fallback',
        harnessTypes: [],
      });

      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          containerWorkloadId: null,
          containerKey: 'ubuntu-container',
          containerDisplayName: 'Ubuntu',
          containerImage: null,
        }),
      );
      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.containerKey).toBe('ubuntu-container');
      expect(payload).not.toHaveProperty('image');
      expect(infoSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'container_catalog_not_seeded',
          entryPoint: 'create_cloud_host',
          containerKey: 'ubuntu-container',
        }),
        'container catalog not seeded, fallback to default image',
      );
      expect(visibilityMock.logVisibilityDenied).not.toHaveBeenCalled();
      infoSpy.mockRestore();
    });

    it('T-AG-CR5b: explicitly requested unseeded ubuntu-container is rejected (no fallback)', async () => {
      setupCreateSuccess();
      catalogMock.findContainerByKey.mockResolvedValue(null);

      await expect(
        service.create('user-1', {
          specId: SPEC_ID,
          name: 'explicit-unseeded',
          harnessTypes: [],
          containerKey: 'ubuntu-container',
        }),
      ).rejects.toThrow('container image is not available: ubuntu-container');

      expect(visibilityMock.logVisibilityDenied).toHaveBeenCalledWith(
        'create_cloud_host',
        'user-1',
        'not_visible',
        { containerKey: 'ubuntu-container', explicit: true },
      );
      expectNoCreateSideEffects();
    });

    it('T-AG-CR6: rejects incompatible Harness/standard workload and allows generic Harness with NixOS workload', async () => {
      setupCreateSuccess();
      catalogMock.findContainerByKey.mockImplementation(
        async (key: string, _tenantId?: string | null, options?: { skipVisibility?: boolean }) =>
          !options?.skipVisibility && key === 'nixos-container'
            ? (NIXOS_CONTAINER as never)
            : null,
      );

      // Ubuntu-bound Harness vs selected NixOS
      catalogMock.listAllUnfiltered.mockResolvedValue([
        UBUNTU_CONTAINER,
        NIXOS_CONTAINER,
        {
          id: 'preset-1',
          name: 'OpenCode',
          displayName: 'OpenCode',
          workloadKind: 'harness',
          harnessKey: 'opencode',
          dependsOnWorkloadIds: ['c-ubuntu'],
          paramSchema: [],
          isPreset: true,
          initScript: 'echo',
        },
      ] as never);
      await expect(
        service.create('user-1', {
          specId: SPEC_ID,
          name: 'incompatible-harness',
          harnessTypes: ['OPENCODE'],
          containerKey: 'nixos-container',
        }),
      ).rejects.toThrow('workload is incompatible with selected container: OpenCode');
      expect(billingClient.createCharge).not.toHaveBeenCalled();
      expect(CloudHost.create).not.toHaveBeenCalled();

      // Ubuntu-bound standard workload vs selected NixOS (uses catalog name)
      const ubuntuStd = {
        id: UBUNTU_STD_ID,
        name: 'Ubuntu Std',
        displayName: 'Ubuntu Standard Display',
        workloadKind: 'standard',
        dependsOnWorkloadIds: ['c-ubuntu'],
        paramSchema: [],
        isPreset: false,
        initScript: 'echo ok',
      };
      catalogMock.listStandard.mockResolvedValue([ubuntuStd] as never);
      catalogMock.listAllUnfiltered.mockResolvedValue([
        UBUNTU_CONTAINER,
        NIXOS_CONTAINER,
        ubuntuStd,
      ] as never);
      await expect(
        service.create('user-1', {
          specId: SPEC_ID,
          name: 'incompatible-standard',
          harnessTypes: [],
          workloadIds: [UBUNTU_STD_ID],
          containerKey: 'nixos-container',
        }),
      ).rejects.toThrow('workload is incompatible with selected container: Ubuntu Std');
      expect(billingClient.createCharge).not.toHaveBeenCalled();

      // Generic Harness + NixOS-bound standard workload succeeds on NixOS
      const nixosStd = {
        id: NIXOS_STD_ID,
        name: 'NixOS Std',
        displayName: 'NixOS Std',
        workloadKind: 'standard',
        dependsOnWorkloadIds: ['c-nixos'],
        paramSchema: [],
        isPreset: false,
        initScript: 'echo ok',
      };
      catalogMock.listStandard.mockResolvedValue([nixosStd] as never);
      catalogMock.listAllUnfiltered.mockResolvedValue([
        UBUNTU_CONTAINER,
        NIXOS_CONTAINER,
        nixosStd,
        {
          id: 'preset-1',
          name: 'OpenCode',
          displayName: 'OpenCode',
          workloadKind: 'harness',
          harnessKey: 'opencode',
          dependsOnWorkloadIds: [],
          paramSchema: [],
          isPreset: true,
          initScript: 'echo',
        },
      ] as never);

      await service.create('user-1', {
        specId: SPEC_ID,
        name: 'compatible-nixos',
        harnessTypes: ['OPENCODE'],
        workloadIds: [NIXOS_STD_ID],
        containerKey: 'nixos-container',
      });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.workloadPlan.map((entry) => entry.workloadId)).toEqual([
        'preset-1',
        NIXOS_STD_ID,
      ]);
      expect(payload).toMatchObject({
        image: NIXOS_CONTAINER.containerImage,
        containerKey: 'nixos-container',
      });
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({
          containerKey: 'nixos-container',
          containerImage: NIXOS_CONTAINER.containerImage,
        }),
      );
    });
  });

  describe('create with workloadIds (T-CH-C1..C5)', () => {
    const DOCKER_ID = '507f1f77bcf86cd7994390a1';
    const DOTNET_ID = '507f1f77bcf86cd7994390a2';
    const ASPIRE_ID = '507f1f77bcf86cd7994390a3';
    const HARNESS_ID = '507f1f77bcf86cd7994390a4';

    function catalogItem(overrides: Record<string, unknown>) {
      return {
        name: 'w',
        paramSchema: [],
        dependsOnWorkloadIds: [],
        isPreset: false,
        workloadKind: 'standard',
        initScript: 'echo',
        ...overrides,
      };
    }

    const DOCKER = catalogItem({ id: DOCKER_ID, name: 'Docker' });
    const DOTNET = catalogItem({ id: DOTNET_ID, name: '.NET' });
    const ASPIRE = catalogItem({
      id: ASPIRE_ID,
      name: 'Aspire',
      dependsOnWorkloadIds: [DOCKER_ID, DOTNET_ID],
    });

    beforeEach(() => {
      catalogMock.listStandard.mockResolvedValue([DOCKER, DOTNET, ASPIRE]);
      catalogMock.listAllUnfiltered.mockResolvedValue([DOCKER, DOTNET, ASPIRE]);
      catalogMock.findById.mockImplementation((id: string) =>
        Promise.resolve(
          id === HARNESS_ID ? catalogItem({ id: HARNESS_ID, name: 'OpenCode', workloadKind: 'harness' }) : null,
        ),
      );
    });

    it('T-CH-C1: 不带 workloadIds 时 plan 与今天一致', async () => {
      setupCreateSuccess();

      await service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.workloadPlan).toEqual([
        { workloadId: 'preset-1', params: {}, implicit: false, required: false },
      ]);
      // 仅 Harness 也统一走计划展开（可见集校验 + 依赖全量集 + ≤10 上限）
      expect(catalogMock.listStandard).toHaveBeenCalledWith('user-1');
      expect(catalogMock.listAllUnfiltered).toHaveBeenCalled();
    });

    it('T-CH-C1b: 公开负载依赖隐藏负载时创建成功，plan 含隐藏依赖且目录不暴露', async () => {
      setupCreateSuccess();
      const visibleA = catalogItem({
        id: 'public-a',
        name: 'Public A',
        dependsOnWorkloadIds: ['hidden-b'],
      });
      const hiddenB = catalogItem({ id: 'hidden-b', name: 'Hidden B' });
      catalogMock.listStandard.mockResolvedValue([visibleA]);
      catalogMock.listAllUnfiltered.mockResolvedValue([visibleA, hiddenB]);

      await service.create('user-1', {
        specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
        workloadIds: ['public-a'],
      });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.workloadPlan?.map((entry) => entry.workloadId)).toEqual([
        'preset-1',
        'hidden-b',
        'public-a',
      ]);
      const hiddenEntry = payload.workloadPlan?.find((entry) => entry.workloadId === 'hidden-b');
      expect(hiddenEntry?.implicit).toBe(true);
    });

    it('T-CH-C1c: 显式选择隐藏负载仍被拒绝', async () => {
      setupCreateSuccess();
      catalogMock.listStandard.mockResolvedValue([]);
      catalogMock.listAllUnfiltered.mockResolvedValue([catalogItem({ id: 'hidden-b', name: 'Hidden B' })]);
      catalogMock.findById.mockResolvedValue(null);

      await expect(
        service.create('user-1', {
          specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          workloadIds: ['hidden-b'],
        }),
      ).rejects.toThrow('invalid workload: hidden-b');
      expect(billingClient.createCharge).not.toHaveBeenCalled();
    });

    it('T-CH-C2: 带 Docker 时 plan 含 harness + Docker（standard 非必须）', async () => {
      setupCreateSuccess();

      await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
        workloadIds: [DOCKER_ID],
      });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.workloadPlan).toEqual([
        { workloadId: 'preset-1', params: {}, implicit: false, required: false },
        { workloadId: DOCKER_ID, params: {}, implicit: false, required: false },
      ]);
    });

    it('T-CH-C3: 带 Aspire 时依赖先行（Docker → .NET → Aspire）', async () => {
      setupCreateSuccess();

      await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
        workloadIds: [ASPIRE_ID],
      });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.workloadPlan?.map((entry) => entry.workloadId)).toEqual([
        'preset-1',
        DOCKER_ID,
        DOTNET_ID,
        ASPIRE_ID,
      ]);
      expect(payload.workloadPlan?.[1]).toMatchObject({ implicit: true, required: false });
      expect(payload.workloadPlan?.[3]).toMatchObject({ implicit: false, required: false });
    });

    it('T-CH-C4: harness ID / 不存在 / 超量在落库前报错且不启动容器', async () => {
      setupCreateSuccess();

      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          workloadIds: [HARNESS_ID],
        }),
      ).rejects.toThrow('workload is not installable: OpenCode');

      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          workloadIds: ['507f1f77bcf86cd7994390ff'],
        }),
      ).rejects.toThrow('invalid workload: 507f1f77bcf86cd7994390ff');

      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          workloadIds: ['a', 'b', 'c', 'd', 'e', 'f'],
        }),
      ).rejects.toThrow('too many workloads (max 5)');

      expect(CloudHost.create).not.toHaveBeenCalled();
      expect(cloudControllerClient.startHarness).not.toHaveBeenCalled();
    });

    it('T-CH-C5: 重复 ID 去重后只出现一次', async () => {
      setupCreateSuccess();

      await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
        workloadIds: [DOCKER_ID, DOCKER_ID],
      });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.workloadPlan?.filter((entry) => entry.workloadId === DOCKER_ID)).toHaveLength(1);
    });
  });

  describe('list and stop impact', () => {
    it('maps hosts with active session counts via single aggregate and excludes soft-deleted hosts', async () => {
      const listUser = '507f1f77bcf86cd7994390c1';
      vi.mocked(CloudHost.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([
            hostDoc({ status: 'RUNNING' }),
            hostDoc({ _id: oid('507f1f77bcf86cd799439099'), status: 'STOPPED', controllerId: oid('507f1f77bcf86cd799439022') }),
          ]),
        }),
      } as never);
      vi.mocked(Session.aggregate).mockResolvedValue([
        { _id: CONTROLLER_ID, count: 2 },
      ] as never);

      const result = await service.list(listUser);

      expect(CloudHost.find).toHaveBeenCalledWith({ userId: listUser, deletedAt: null });
      expect(Session.aggregate).toHaveBeenCalledTimes(1);
      expect(Session.countDocuments).not.toHaveBeenCalled();
      expect(result).toHaveLength(2);
      expect(result[0]).toMatchObject({ status: 'RUNNING', activeSessionCount: 2 });
      expect(result[1]).toMatchObject({ status: 'STOPPED', activeSessionCount: 0 });
    });

    it('returns stop impact session summaries', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      vi.mocked(Session.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([
            { _id: oid('sess-1'), title: 'working', status: 'idling', acpServerType: 'opencode' },
          ]),
        }),
      } as never);

      const impact = await service.stopImpact(HOST_ID, 'user-1');

      expect(impact).toEqual({
        activeSessionCount: 1,
        sessionsWillBeLost: true,
        sessions: [
          { id: 'sess-1', title: 'working', status: 'idling', acpServerType: 'opencode' },
        ],
        storage: null,
      });
    });

    it('T-SKIP1: stopImpact 返回挂载存储摘要（供停止对话框展示归档勾选）', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'RUNNING', storageId: STORAGE_ID })) as never,
      );
      vi.mocked(Session.find).mockReturnValue({
        sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
      } as never);
      vi.mocked(cloudStorageService.getSummary).mockResolvedValue({
        id: STORAGE_ID,
        name: 'my-data',
        sizeGi: 10,
        status: 'ATTACHED',
        usageBytes: 1024,
        hourlyCredits: 5,
      } as never);

      const impact = await service.stopImpact(HOST_ID, 'user-1');

      expect(cloudStorageService.getSummary).toHaveBeenCalledWith(STORAGE_ID);
      expect(impact.storage).toMatchObject({ id: STORAGE_ID, name: 'my-data', status: 'ATTACHED' });
    });
  });

  describe('stop', () => {
    it('rejects when active sessions exist and force is false', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValueOnce(
        chain(hostDoc({ status: 'STOPPING' })) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(2 as never);

      await expect(service.stop(HOST_ID, 'user-1', false)).rejects.toThrow(
        'stopping this cloud host will permanently lose all active sessions',
      );
      expect(cloudControllerClient.destroyContainer).not.toHaveBeenCalled();
    });

    it('ends sessions, destroys container, revokes keys and stops host', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(CloudHost.findOneAndUpdate)
        .mockReturnValueOnce(chain(hostDoc({ status: 'STOPPING' })) as never)
        .mockReturnValueOnce(chain(hostDoc({ status: 'STOPPED', containerId: null })) as never);
      vi.mocked(sessionService.endByController).mockResolvedValue(1 as never);
      vi.mocked(cloudControllerClient.destroyContainer).mockResolvedValue(undefined as never);

      const result = await service.stop(HOST_ID, 'user-1', true);

      expect(Session.countDocuments).toHaveBeenCalled();
      expect(sessionService.endByController).toHaveBeenCalledWith(CONTROLLER_ID, 'user-1');
      expect(cloudControllerClient.destroyContainer).toHaveBeenCalledWith('container-1');
      expect(billingClient.revokeApiKeysByHost).toHaveBeenCalledWith(HOST_ID);
      expect(result.status).toBe('STOPPED');
      expect(result.containerId).toBeNull();
    });

    it('A-1 destroys the containerId observed after the STOPPING CAS', async () => {
      // 停止前快照 containerId=null；CAS 后并发创建回写 containerId → 必须按最新快照销毁。
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'STARTING', containerId: null })) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(CloudHost.findOneAndUpdate)
        .mockReturnValueOnce(
          chain(hostDoc({ status: 'STOPPING', containerId: 'container-late' })) as never,
        )
        .mockReturnValueOnce(chain(hostDoc({ status: 'STOPPED', containerId: null })) as never);
      vi.mocked(sessionService.endByController).mockResolvedValue(0 as never);
      vi.mocked(cloudControllerClient.destroyContainer).mockResolvedValue(undefined as never);

      const result = await service.stop(HOST_ID, 'user-1', false);

      expect(cloudControllerClient.destroyContainer).toHaveBeenCalledWith('container-late');
      expect(result.status).toBe('STOPPED');
    });

    it('T-SKIP1a: 挂载存储 + archiveStorage:false → destroy body 带 storageArchive:false', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'RUNNING', storageId: STORAGE_ID })) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(CloudHost.findOneAndUpdate)
        .mockReturnValueOnce(
          chain(hostDoc({ status: 'STOPPING', storageId: STORAGE_ID })) as never,
        )
        .mockReturnValueOnce(
          chain(hostDoc({ status: 'STOPPED', storageId: STORAGE_ID, containerId: null })) as never,
        );
      vi.mocked(sessionService.endByController).mockResolvedValue(0 as never);
      vi.mocked(cloudControllerClient.destroyContainer).mockResolvedValue(undefined as never);

      await service.stop(HOST_ID, 'user-1', false, false);

      expect(cloudControllerClient.destroyContainer).toHaveBeenCalledWith('container-1', {
        storageArchive: false,
      });
    });

    it('T-SKIP1b: 缺省/true 或未挂载 → 不携带 storageArchive（报文旧形状）', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'RUNNING', storageId: STORAGE_ID })) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(CloudHost.findOneAndUpdate)
        .mockReturnValueOnce(
          chain(hostDoc({ status: 'STOPPING', storageId: STORAGE_ID })) as never,
        )
        .mockReturnValueOnce(
          chain(hostDoc({ status: 'STOPPED', storageId: STORAGE_ID, containerId: null })) as never,
        );
      vi.mocked(sessionService.endByController).mockResolvedValue(0 as never);
      vi.mocked(cloudControllerClient.destroyContainer).mockResolvedValue(undefined as never);

      await service.stop(HOST_ID, 'user-1', false, true);
      expect(cloudControllerClient.destroyContainer).toHaveBeenLastCalledWith('container-1');

      vi.mocked(CloudHost.findOneAndUpdate)
        .mockReturnValueOnce(chain(hostDoc({ status: 'STOPPING', containerId: 'c-2' })) as never)
        .mockReturnValueOnce(chain(hostDoc({ status: 'STOPPED', containerId: null })) as never);
      await service.stop(HOST_ID, 'user-1', false, false);
      expect(cloudControllerClient.destroyContainer).toHaveBeenLastCalledWith('c-2');
    });

    it('A-9 reverts to the previous status when new active sessions appear before stop', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(1 as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValueOnce(
        chain(hostDoc({ status: 'STOPPING' })) as never,
      );

      await expect(service.stop(HOST_ID, 'user-1', false)).rejects.toThrow(
        'stopping this cloud host will permanently lose all active sessions',
      );
      expect(CloudHost.updateOne).toHaveBeenCalledWith(
        { _id: HOST_ID, userId: 'user-1', status: 'STOPPING' },
        { $set: { status: 'RUNNING' } },
      );
      expect(cloudControllerClient.destroyContainer).not.toHaveBeenCalled();
    });

    it('keeps STOPPING when control plane is unavailable', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ status: 'STOPPING' })) as never,
      );
      vi.mocked(sessionService.endByController).mockResolvedValue(0 as never);
      vi.mocked(cloudControllerClient.destroyContainer).mockRejectedValue(new Error('down'));

      await expect(service.stop(HOST_ID, 'user-1', false)).rejects.toThrow(
        'control plane unavailable',
      );
      expect(CloudHost.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('is idempotent for terminal hosts', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'STOPPED' })) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      await expect(service.stop(HOST_ID, 'user-1')).resolves.toMatchObject({ status: 'STOPPED' });
      expect(cloudControllerClient.destroyContainer).not.toHaveBeenCalled();
    });

    it('does not leak existence to non-owner', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(null) as never);
      await expect(service.stop(HOST_ID, 'other')).rejects.toThrow('Cloud host not found');
    });
  });

  describe('delete', () => {
    it('rejects running hosts', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      await expect(service.delete(HOST_ID, 'user-1')).rejects.toThrow(
        'stop the cloud host before deleting',
      );
    });

    it('soft deletes, revokes key and keeps controller row', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'STOPPED' })) as never);
      await expect(service.delete(HOST_ID, 'user-1')).resolves.toBe(true);
      expect(billingClient.revokeApiKeysByHost).toHaveBeenCalledWith(HOST_ID);
      expect(evictKeyById).toHaveBeenCalledWith('key-1');
      expect(ControllerKey.deleteOne).toHaveBeenCalled();
      expect(controllerService.markCloudHostOffline).toHaveBeenCalledWith(
        CONTROLLER_ID,
        'user-1',
      );
      expect(CloudHost.updateOne).toHaveBeenCalledWith(
        { _id: HOST_ID },
        { $set: { deletedAt: expect.any(Date) } },
      );
      expect(Controller.deleteOne).not.toHaveBeenCalled();
      expect(cloudHostIssuesLinkageService.deleteByController).toHaveBeenCalledWith(CONTROLLER_ID);
      expect(configuredWorkflowService.deleteRepoScopedByController).toHaveBeenCalledWith(CONTROLLER_ID);
    });

    it('T-DEL2 级联删除 REPO 失败仅告警不阻断云电脑删除', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'STOPPED' })) as never);
      vi.mocked(configuredWorkflowService.deleteRepoScopedByController).mockRejectedValueOnce(
        new Error('mongo down'),
      );

      await expect(service.delete(HOST_ID, 'user-1')).resolves.toBe(true);
      expect(CloudHost.updateOne).toHaveBeenCalled();
    });

    it('is idempotent for already soft-deleted hosts', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'STOPPED', deletedAt: new Date() })) as never,
      );
      await expect(service.delete(HOST_ID, 'user-1')).resolves.toBe(true);
      expect(CloudHost.updateOne).not.toHaveBeenCalled();
      expect(ControllerKey.deleteOne).not.toHaveBeenCalled();
    });
  });

  describe('callbacks', () => {
    it('ready atomically creates default session and transitions to RUNNING (R2-5)', async () => {
      const starting = hostDoc({ status: 'STARTING' });
      const running = hostDoc({ status: 'RUNNING', defaultSessionId: oid('sess-1') });
      vi.mocked(CloudHost.findOne).mockReturnValueOnce(chain(starting) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(running) as never);
      vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-1' } as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(1 as never);

      const result = await service.handleReady(HOST_ID);

      expect(sessionService.create).toHaveBeenCalledWith('user-1', {
        controllerId: CONTROLLER_ID,
        workingDirectoryId: WORKSPACE_ID,
        acpServerType: 'opencode',
        allowStartingCloudHost: true,
      });
      // 状态与会话 id 合并为一次 CAS 落库，避免 RUNNING+null 中间态
      expect(CloudHost.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: HOST_ID, deletedAt: null, status: 'STARTING' },
        {
          $set: {
            status: 'RUNNING',
            readyAt: expect.any(Date),
            everReady: true,
            wakeStartedAt: null,
            wakeStorageFrom: null,
            defaultSessionId: 'sess-1',
          },
        },
        { returnDocument: 'after' },
      );
      expect(result).toMatchObject({ status: 'RUNNING', defaultSessionId: 'sess-1' });
    });

    it('T-CREATE7: 单自定义 Harness key 的 ready 自动建默认会话', async () => {
      const starting = hostDoc({
        status: 'STARTING',
        harnessKeys: ['my_agent'],
        harnessTypes: [],
      });
      const running = hostDoc({ status: 'RUNNING', harnessKeys: ['my_agent'], harnessTypes: [] });
      vi.mocked(CloudHost.findOne).mockReturnValueOnce(chain(starting) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(sessionService.create).mockResolvedValue({ id: 'sess-custom' } as never);

      await service.handleReady(HOST_ID);

      expect(sessionService.create).toHaveBeenCalledWith(
        'user-1',
        expect.objectContaining({ acpServerType: 'my_agent' }),
      );
    });

    it('ready keeps RUNNING (without session id) when default session creation fails', async () => {
      const starting = hostDoc({ status: 'STARTING' });
      const running = hostDoc({ status: 'RUNNING' });
      vi.mocked(CloudHost.findOne).mockReturnValueOnce(chain(starting) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(running) as never);
      vi.mocked(sessionService.create).mockRejectedValue(new Error('agent offline'));
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await expect(service.handleReady(HOST_ID)).resolves.toMatchObject({
        status: 'RUNNING',
        defaultSessionId: null,
      });
      expect(CloudHost.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: HOST_ID, deletedAt: null, status: 'STARTING' },
        {
          $set: {
            status: 'RUNNING',
            readyAt: expect.any(Date),
            everReady: true,
            wakeStartedAt: null,
            wakeStorageFrom: null,
          },
        },
        { returnDocument: 'after' },
      );
    });

    it('does not create a default session when createDefaultSession=false', async () => {
      const starting = hostDoc({ status: 'STARTING', createDefaultSession: false });
      const running = hostDoc({ status: 'RUNNING', createDefaultSession: false });
      vi.mocked(CloudHost.findOne).mockReturnValueOnce(chain(starting) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await expect(service.handleReady(HOST_ID)).resolves.toMatchObject({
        status: 'RUNNING',
        defaultSessionId: null,
      });
      expect(sessionService.create).not.toHaveBeenCalled();
      expect(CloudHost.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: HOST_ID, deletedAt: null, status: 'STARTING' },
        {
          $set: {
            status: 'RUNNING',
            readyAt: expect.any(Date),
            everReady: true,
            wakeStartedAt: null,
            wakeStorageFrom: null,
          },
        },
        { returnDocument: 'after' },
      );
    });

    it('does not create a default session when multiple harness keys are selected', async () => {
      const starting = hostDoc({
        status: 'STARTING',
        harnessKeys: ['opencode', 'my_agent'],
        harnessTypes: ['OPENCODE'],
      });
      const running = hostDoc({
        status: 'RUNNING',
        harnessKeys: ['opencode', 'my_agent'],
        harnessTypes: ['OPENCODE'],
      });
      vi.mocked(CloudHost.findOne)
        .mockReturnValueOnce(chain(starting) as never)
        .mockReturnValueOnce(chain(running) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await expect(service.handleReady(HOST_ID)).resolves.toMatchObject({
        defaultSessionId: null,
      });
      expect(sessionService.create).not.toHaveBeenCalled();
    });

    it('repeated ready on RUNNING host does not create a duplicate session', async () => {
      const running = hostDoc({ status: 'RUNNING', defaultSessionId: oid('sess-existing') });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(1 as never);

      await expect(service.handleReady(HOST_ID)).resolves.toMatchObject({
        status: 'RUNNING',
        defaultSessionId: 'sess-existing',
      });
      expect(sessionService.create).not.toHaveBeenCalled();
      expect(CloudHost.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('repeated ready without a default workspace does not backfill a session', async () => {
      const running = hostDoc({ status: 'RUNNING', workspaceId: null, defaultSessionId: null });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await expect(service.handleReady(HOST_ID)).resolves.toMatchObject({
        status: 'RUNNING',
        defaultSessionId: null,
        hasDefaultWorkspace: false,
      });
      expect(sessionService.create).not.toHaveBeenCalled();
      expect(CloudHost.updateOne).not.toHaveBeenCalledWith(
        { _id: HOST_ID, defaultSessionId: null },
        expect.anything(),
      );
    });

    it('terminal ends sessions and revokes model key', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'RUNNING' })) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ status: 'STOPPED' })) as never,
      );
      vi.mocked(sessionService.endByController).mockResolvedValue(2 as never);

      await expect(
        service.handleTerminal(HOST_ID, { status: 'stopped' }),
      ).resolves.toMatchObject({ status: 'STOPPED' });
      expect(CloudHost.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: HOST_ID, status: { $in: ['STARTING', 'RUNNING', 'STOPPING'] } },
        {
          $set: {
            status: 'STOPPED',
            stoppedAt: expect.any(Date),
            containerId: null,
            failureReason: null,
            wakeStartedAt: null,
          },
        },
        { returnDocument: 'after' },
      );
      expect(sessionService.endByController).toHaveBeenCalledWith(CONTROLLER_ID, 'user-1');
      expect(billingClient.revokeApiKeysByHost).toHaveBeenCalledWith(HOST_ID);
    });

    it('terminal maps failed status with reason (asserts persisted $set, R2-4)', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'STARTING' })) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ status: 'FAILED', failureReason: 'job failed' })) as never,
      );
      vi.mocked(sessionService.endByController).mockResolvedValue(0 as never);

      const result = await service.handleTerminal(HOST_ID, {
        status: 'failed',
        reason: 'job failed',
      });
      expect(CloudHost.findOneAndUpdate).toHaveBeenCalledWith(
        { _id: HOST_ID, status: { $in: ['STARTING', 'RUNNING', 'STOPPING'] } },
        {
          $set: {
            status: 'FAILED',
            stoppedAt: expect.any(Date),
            containerId: null,
            failureReason: 'job failed',
            wakeStartedAt: null,
          },
        },
        { returnDocument: 'after' },
      );
      expect(result).toMatchObject({ status: 'FAILED', failureReason: 'job failed' });
    });

    it('repeated terminal callback is idempotent and replays side effects', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc({ status: 'STOPPED' })) as never);

      await expect(
        service.handleTerminal(HOST_ID, { status: 'stopped' }),
      ).resolves.toMatchObject({ status: 'STOPPED' });
      expect(CloudHost.findOneAndUpdate).not.toHaveBeenCalled();
      expect(sessionService.endByController).toHaveBeenCalledWith(CONTROLLER_ID, 'user-1');
      expect(billingClient.revokeApiKeysByHost).toHaveBeenCalledWith(HOST_ID);
    });

    it('T-CH-B4: 未 ready 退款、已 ready 不退、已终态早退分支补退', async () => {
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'STARTING', readyAt: null })) as never,
      );
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ status: 'FAILED', readyAt: null })) as never,
      );
      await service.handleTerminal(HOST_ID, { status: 'failed', reason: 'start failed' });
      expect(billingClient.refundCharge).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotentKey: `cloud_host.create:${HOST_ID}`,
          refundKey: `cloud_host.create.refund:${HOST_ID}`,
        }),
      );

      vi.mocked(billingClient.refundCharge).mockClear();
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'RUNNING', readyAt: new Date() })) as never,
      );
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ status: 'STOPPED', readyAt: new Date() })) as never,
      );
      await service.handleTerminal(HOST_ID, { status: 'stopped' });
      expect(billingClient.refundCharge).not.toHaveBeenCalled();

      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain(hostDoc({ status: 'FAILED', readyAt: null })) as never,
      );
      await service.handleTerminal(HOST_ID, { status: 'failed' });
      expect(billingClient.refundCharge).toHaveBeenCalledTimes(1);
    });
  });

  describe('cloud storage attachment (T-CS-A1..A5)', () => {
    const STORAGE_ID = '507f1f77bcf86cd7994390a9';

    beforeEach(() => {
      vi.mocked(cloudStorageService.attachStorage).mockReset();
      vi.mocked(cloudStorageService.recordContainer).mockResolvedValue(undefined as never);
      vi.mocked(cloudStorageService.markAttached).mockResolvedValue(null as never);
      vi.mocked(cloudStorageService.markArchiving).mockResolvedValue(null as never);
      vi.mocked(cloudStorageService.releaseStorage).mockResolvedValue(null as never);
    });

    function attachedStorage(overrides: Record<string, unknown> = {}) {
      return {
        _id: STORAGE_ID,
        pvcName: `zag-storage-${STORAGE_ID}`,
        sizeGi: 20,
        resourceWorkspaceId: WORKSPACE_ID,
        storageClass: 'ceph-rbd',
        currentArchive: null,
        ...overrides,
      };
    }

    it('T-CS-A0: 未传 storageId 时请求体不含 storage（零回归）', async () => {
      setupCreateSuccess();
      await service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] });
      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload).not.toHaveProperty('storage');
      expect(cloudStorageService.attachStorage).not.toHaveBeenCalled();
    });

    it('T-CS-A1/A3: IDLE 挂载 → 先占用再扣费，startHarness 带 storage，成功后 ATTACHED', async () => {
      setupCreateSuccess();
      vi.mocked(cloudStorageService.attachStorage).mockResolvedValue({
        storage: attachedStorage(),
        fromStatus: 'IDLE',
      } as never);

      await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
        storageId: STORAGE_ID,
      });

      const attach = vi.mocked(cloudStorageService.attachStorage).mock.calls[0][0];
      expect(attach).toMatchObject({
        storageId: STORAGE_ID,
        userId: 'user-1',
        cloudHostId: expect.any(String),
      });
      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.storage).toEqual({
        id: STORAGE_ID,
        pvcName: `zag-storage-${STORAGE_ID}`,
        sizeGi: 20,
        workspaceId: WORKSPACE_ID,
        storageClass: 'ceph-rbd',
      });
      expect(CloudHost.create).toHaveBeenCalledWith(
        expect.objectContaining({ storageId: STORAGE_ID }),
      );
      expect(cloudStorageService.recordContainer).toHaveBeenCalled();
      expect(cloudStorageService.markAttached).toHaveBeenCalledWith(
        STORAGE_ID,
        expect.any(String),
      );
      // 占用发生在扣费之前
      const attachOrder = vi.mocked(cloudStorageService.attachStorage).mock.invocationCallOrder[0];
      const chargeOrder = vi.mocked(billingClient.createCharge).mock.invocationCallOrder[0];
      expect(attachOrder).toBeLessThan(chargeOrder);
    });

    it('T-CS-A1b: ARCHIVED 挂载携带 restore.archivePath 与 storageClass', async () => {
      setupCreateSuccess();
      vi.mocked(cloudStorageService.attachStorage).mockResolvedValue({
        storage: attachedStorage({
          currentArchive: {
            archiveId: 'a1',
            status: 'FAILED',
            path: `/archive/${WORKSPACE_ID}/${STORAGE_ID}/host.tar.gz2`,
          },
        }),
        fromStatus: 'ARCHIVED',
      } as never);

      await service.create('user-1', { specId: SPEC_ID,
        name: 'my-cloud',
        harnessTypes: ['OPENCODE'],
        storageId: STORAGE_ID,
      });

      const payload = vi.mocked(cloudControllerClient.startHarness).mock.calls[0][0];
      expect(payload.storage).toMatchObject({
        storageClass: 'ceph-rbd',
        restore: {
          archivePath: `/archive/${WORKSPACE_ID}/${STORAGE_ID}/host.tar.gz2`,
        },
      });
    });

    it('T-CS-A2: 存储不可挂载 → 拒绝且不扣费、不建云电脑', async () => {
      setupCreateSuccess();
      vi.mocked(cloudStorageService.attachStorage).mockRejectedValue(
        new Error('storage is not attachable'),
      );

      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          storageId: STORAGE_ID,
        }),
      ).rejects.toThrow('storage is not attachable');
      expect(billingClient.createCharge).not.toHaveBeenCalled();
      expect(CloudHost.create).not.toHaveBeenCalled();
      expect(cloudControllerClient.startHarness).not.toHaveBeenCalled();
    });

    it('T-CS-A4: 拉起失败 → 退款、回滚并 releaseStorage 回挂载前状态', async () => {
      setupCreateSuccess();
      vi.mocked(cloudStorageService.attachStorage).mockResolvedValue({
        storage: attachedStorage(),
        fromStatus: 'IDLE',
      } as never);
      vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(new Error('boom'));

      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          storageId: STORAGE_ID,
        }),
      ).rejects.toThrow('control plane unavailable');

      expect(billingClient.refundCharge).toHaveBeenCalled();
      expect(cloudStorageService.releaseStorage).toHaveBeenCalledWith(
        STORAGE_ID,
        expect.any(String),
      );
    });

    it('T-CS-A4b: 占用后扣费失败 → 释放存储（不残留占用）', async () => {
      setupCreateSuccess();
      vi.mocked(cloudStorageService.attachStorage).mockResolvedValue({
        storage: attachedStorage(),
        fromStatus: 'IDLE',
      } as never);
      const err = Object.create(InsufficientBalanceError.prototype);
      err.message = 'insufficient balance';
      vi.mocked(billingClient.createCharge).mockRejectedValue(err as never);

      await expect(
        service.create('user-1', { specId: SPEC_ID,
          name: 'my-cloud',
          harnessTypes: ['OPENCODE'],
          storageId: STORAGE_ID,
        }),
      ).rejects.toThrow('insufficient balance');
      expect(cloudStorageService.releaseStorage).toHaveBeenCalledWith(
        STORAGE_ID,
        expect.any(String),
      );
      expect(CloudHost.create).not.toHaveBeenCalled();
    });

    it('T-CS-A5: 未 ready 即终止 → 释放存储', async () => {
      const host = hostDoc({ storageId: STORAGE_ID, readyAt: null, status: 'STARTING' });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(host) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ storageId: STORAGE_ID, status: 'STOPPED', readyAt: null })) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: 'pending' },
      });

      expect(cloudStorageService.releaseStorage).toHaveBeenCalledWith(STORAGE_ID, HOST_ID);
      expect(cloudStorageService.markArchiving).not.toHaveBeenCalled();
    });

    it('T-CS-AR1: 已 ready 终止 + archiveStatus=pending → ATTACHED→ARCHIVING', async () => {
      const host = hostDoc({
        storageId: STORAGE_ID,
        readyAt: new Date('2026-10-20T01:00:00.000Z'),
        status: 'RUNNING',
      });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(host) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(
          hostDoc({
            storageId: STORAGE_ID,
            readyAt: new Date('2026-10-20T01:00:00.000Z'),
            status: 'STOPPED',
          }),
        ) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: 'pending' },
      });

      expect(cloudStorageService.markArchiving).toHaveBeenCalledWith(STORAGE_ID, HOST_ID, null);
      expect(cloudStorageService.releaseStorage).not.toHaveBeenCalled();
    });

    it('T-SKIP2a: terminal archiveSkipped=true → detachToIdle（不归档）', async () => {
      const host = hostDoc({
        storageId: STORAGE_ID,
        readyAt: new Date('2026-10-20T01:00:00.000Z'),
        status: 'RUNNING',
      });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(host) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(
          hostDoc({
            storageId: STORAGE_ID,
            readyAt: new Date('2026-10-20T01:00:00.000Z'),
            status: 'STOPPED',
          }),
        ) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: null, archiveSkipped: true },
      });

      expect(cloudStorageService.detachToIdle).toHaveBeenCalledWith(STORAGE_ID, HOST_ID);
      expect(cloudStorageService.markArchiving).not.toHaveBeenCalled();
      expect(cloudStorageService.reconcileFromTerminal).not.toHaveBeenCalled();
      expect(cloudStorageService.releaseStorage).not.toHaveBeenCalled();
    });

    it('T-SKIP2b: 未就绪即终态（readyAt=null）即使 archiveSkipped=true 仍 releaseStorage', async () => {
      const host = hostDoc({
        storageId: STORAGE_ID,
        readyAt: null,
        status: 'STARTING',
      });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(host) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(
          hostDoc({
            storageId: STORAGE_ID,
            readyAt: null,
            status: 'STOPPED',
          }),
        ) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: null, archiveSkipped: true },
      });

      expect(cloudStorageService.releaseStorage).toHaveBeenCalledWith(STORAGE_ID, HOST_ID);
      expect(cloudStorageService.detachToIdle).not.toHaveBeenCalled();
    });

    it('T-SKIP2c: terminal 重投两次，第二次走终态幂等分支（不重复 CAS/副作用）', async () => {
      const running = hostDoc({
        storageId: STORAGE_ID,
        readyAt: new Date('2026-10-20T01:00:00.000Z'),
        status: 'RUNNING',
      });
      const stopped = hostDoc({
        storageId: STORAGE_ID,
        readyAt: new Date('2026-10-20T01:00:00.000Z'),
        status: 'STOPPED',
      });
      vi.mocked(CloudHost.findOne)
        .mockReturnValueOnce(chain(running) as never)
        .mockReturnValueOnce(chain(stopped) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(chain(stopped) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: null, archiveSkipped: true },
      });
      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: null, archiveSkipped: true },
      });

      // 第二次不再执行 STOPPED CAS（仅早退分支的幂等副作用补偿）。
      expect(CloudHost.findOneAndUpdate).toHaveBeenCalledTimes(1);
      // 存储侧依赖 detachToIdle 自身 CAS 幂等（T-SKIP2c 服务单测）。
      expect(cloudStorageService.detachToIdle).toHaveBeenCalledTimes(2);
    });

    it('T-CS-AR1b: 已 ready 终止但 archiveStatus=null（未触发归档）→ 释放存储，不永久卡已挂载', async () => {
      const host = hostDoc({
        storageId: STORAGE_ID,
        readyAt: new Date('2026-10-20T01:00:00.000Z'),
        status: 'RUNNING',
      });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(host) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(
          hostDoc({
            storageId: STORAGE_ID,
            readyAt: new Date('2026-10-20T01:00:00.000Z'),
            status: 'STOPPED',
          }),
        ) as never,
      );
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);
      vi.mocked(cloudStorageService.reconcileFromTerminal).mockResolvedValueOnce(false);

      await service.handleTerminal(HOST_ID, {
        status: 'stopped',
        storage: { id: STORAGE_ID, archiveStatus: null },
      });

      expect(cloudStorageService.reconcileFromTerminal).toHaveBeenCalledWith(
        STORAGE_ID,
        'container-1',
      );
      expect(cloudStorageService.releaseStorage).toHaveBeenCalledWith(STORAGE_ID, HOST_ID);
      expect(cloudStorageService.markArchiving).not.toHaveBeenCalled();
    });

    it('ready 幂等兜底 ATTACHING→ATTACHED（含重复 ready）', async () => {
      const running = hostDoc({
        storageId: STORAGE_ID,
        status: 'RUNNING',
        readyAt: new Date('2026-10-20T01:00:00.000Z'),
      });
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(running) as never);
      vi.mocked(Session.countDocuments).mockResolvedValue(0 as never);

      await service.handleReady(HOST_ID);
      expect(cloudStorageService.markAttached).toHaveBeenCalledWith(STORAGE_ID, HOST_ID);
    });
  });

  describe('graphql error mapping', () => {
    it('A-6 passes whitelisted contract messages through', () => {
      expect(() => toCloudHostGraphQLError(new Error('insufficient balance'))).toThrow(
        'insufficient balance',
      );
      expect(() => toCloudHostGraphQLError(new Error('github account is locked'))).toThrow(
        'github account is locked',
      );
      expect(() =>
        toCloudHostGraphQLError(new Error('unsupported harness type: CODEX')),
      ).toThrow('unsupported harness type: CODEX');
    });

    it('T-CH-C6: 创建期负载错误文案原样透传（含依赖成环）', () => {
      const messages = [
        'too many workloads (max 5)',
        'invalid workload: 507f1f77bcf86cd799439011',
        'workload is not installable: OpenCode',
        'invalid workload parameter: mode',
        'dependency workload not found: ghost',
        'dependency cycle detected',
        'workloads exceed 10',
      ];
      for (const message of messages) {
        expect(() => toCloudHostGraphQLError(new Error(message))).toThrow(message);
      }
    });

    it('A-6 hides unexpected internal errors', () => {
      expect(() =>
        toCloudHostGraphQLError(new Error('MongoServerError: duplicate key')),
      ).toThrow('internal error');
    });
  });
});

describe('云电脑工作组件版本与立即升级（T-UPG-S）', () => {
  const service = createTestHostService();
  const controllerFindOne = Controller.findOne as unknown as {
    mockReturnValue: (value: unknown) => void;
  };

  function containerChain(value: unknown) {
    return {
      select: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(value) }),
    } as never;
  }

  it('T-UPG-S1: getAgentGearVersionInfo 组装 current/latest/upgradeAvailable/周期；单字段失败降级', async () => {
    vi.mocked(CloudContainer.findOne).mockReturnValue(containerChain({ agentGearVersion: '2.19.0' }) as never);
    vi.mocked(getLatestAgentGearVersion).mockResolvedValue('2.20.0');
    await expect(service.getAgentGearVersionInfo({ containerId: '507f1f77bcf86cd799439021' })).resolves.toEqual({
      currentVersion: '2.19.0',
      latestVersion: '2.20.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    });

    // 一致 → false
    vi.mocked(CloudContainer.findOne).mockReturnValue(containerChain({ agentGearVersion: '2.20.0' }) as never);
    await expect(service.getAgentGearVersionInfo({ containerId: '507f1f77bcf86cd799439021' })).resolves.toMatchObject({
      upgradeAvailable: false,
    });

    // 任一缺失 → false
    vi.mocked(CloudContainer.findOne).mockReturnValue(containerChain({ agentGearVersion: null }) as never);
    await expect(service.getAgentGearVersionInfo({ containerId: '507f1f77bcf86cd799439021' })).resolves.toMatchObject({
      currentVersion: null,
      upgradeAvailable: false,
    });
    vi.mocked(getLatestAgentGearVersion).mockResolvedValue(null);
    await expect(service.getAgentGearVersionInfo({})).resolves.toMatchObject({
      latestVersion: null,
      upgradeAvailable: false,
    });

    // 查询抛错 → currentVersion=null（不拖垮）
    vi.mocked(CloudContainer.findOne).mockImplementation(() => {
      throw new Error('mongo down');
    });
    await expect(service.getAgentGearVersionInfo({ containerId: '507f1f77bcf86cd799439021' })).resolves.toMatchObject({
      currentVersion: null,
    });
  });

  it('T-UPG-S2: upgradeCloudHostAgentGear 门禁链（归属 / 非 RUNNING 逐字文案）', async () => {
    controllerFindOne.mockReturnValue(chain(null) as never);
    await expect(service.upgradeCloudHostAgentGear(CONTROLLER_ID, 'user-1')).rejects.toThrow(
      'Cloud host not found',
    );

    controllerFindOne.mockReturnValue(chain({ _id: CONTROLLER_ID }) as never);
    vi.mocked(CloudHost.findOne).mockReturnValue(chain(null) as never);
    await expect(service.upgradeCloudHostAgentGear(CONTROLLER_ID, 'user-1')).rejects.toThrow(
      'Cloud host not found',
    );

    for (const status of ['STARTING', 'STOPPED', 'FAILED']) {
      vi.mocked(CloudHost.findOne).mockReturnValue(
        chain({ status, containerId: 'container-1' }) as never,
      );
      await expect(service.upgradeCloudHostAgentGear(CONTROLLER_ID, 'user-1')).rejects.toThrow(
        'cloud host is not running',
      );
    }

    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain({ status: 'RUNNING', containerId: null }) as never,
    );
    await expect(service.upgradeCloudHostAgentGear(CONTROLLER_ID, 'user-1')).rejects.toThrow(
      'container is not online',
    );
  });

  it('T-UPG-S3: 客户端错误码五分支映射与成功返回', async () => {
    controllerFindOne.mockReturnValue(chain({ _id: CONTROLLER_ID }) as never);
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain({ status: 'RUNNING', containerId: 'container-1' }) as never,
    );

    const cases: Array<[string, string]> = [
      ['NOT_FOUND', 'Cloud host not found'],
      ['CONTAINER_NOT_ONLINE', 'container is not online'],
      ['UPGRADE_UNSUPPORTED', 'agent-gear upgrade is not supported by the current version'],
      ['UPGRADE_IN_PROGRESS', 'agent-gear upgrade already in progress'],
      ['UPGRADE_NOT_ACCEPTED', 'container is not online'],
    ];
    for (const [code, message] of cases) {
      vi.mocked(cloudControllerClient.upgradeAgentGear).mockRejectedValueOnce(
        new CloudControllerRequestError(409, code),
      );
      await expect(service.upgradeCloudHostAgentGear(CONTROLLER_ID, 'user-1')).rejects.toThrow(
        message,
      );
      expect(mapAgentGearUpgradeError(new CloudControllerRequestError(409, code))).toBe(message);
    }

    vi.mocked(cloudControllerClient.upgradeAgentGear).mockResolvedValueOnce({ accepted: true });
    await expect(service.upgradeCloudHostAgentGear(CONTROLLER_ID, 'user-1')).resolves.toEqual({
      accepted: true,
    });
    expect(cloudControllerClient.upgradeAgentGear).toHaveBeenLastCalledWith('container-1');
  });

  it('T-UPG-S4: 白名单三条逐字透传；未知错误收敛 internal error', () => {
    for (const message of [
      'container is not online',
      'agent-gear upgrade is not supported by the current version',
      'agent-gear upgrade already in progress',
    ]) {
      expect(() => toCloudHostGraphQLError(new Error(message))).toThrow(message);
    }
    expect(() => toCloudHostGraphQLError(new Error('UPGRADE_SECRET_LEAK'))).toThrow(
      'internal error',
    );
  });
});

describe('mapCloudHost 规格快照透传（P1-12）', () => {
  const service = createTestHostService();

  it('保留 spec* 字段（resolver → buildCloudHostSpecSnapshot 可装配）', () => {
    const mapped = service.mapCloudHost(
      hostDoc({
        specId: SPEC_ID,
        specName: '8C 16G 20G',
        specCpu: 8,
        specMemoryGi: 16,
        specEphemeralStorageGi: 20,
      }),
    );
    expect(mapped).toMatchObject({
      specId: SPEC_ID,
      specName: '8C 16G 20G',
      specCpu: 8,
      specMemoryGi: 16,
      specEphemeralStorageGi: 20,
    });
  });

  it('旧版云电脑 spec* 透传 null（不回查规格表）', () => {
    const mapped = service.mapCloudHost(hostDoc());
    expect(mapped.specId).toBeNull();
    expect(mapped.specName).toBeNull();
    expect(mapped.specCpu).toBeNull();
  });
});

describe('CloudHostService rollback 兼容旧集合镜像（#482）', () => {
  it('rollback 删除 canonical 与 legacy 集合同 _id 行', async () => {
    const service = createTestHostService();
    await (service as any).rollback({
      userId: 'user-1',
      cloudHostId: HOST_ID,
      controllerId: 'ctrl-rollback',
      keyId: 'key-rollback',
      workspaceId: 'ws-rollback',
    });
    expect(WorkingDirectory.deleteOne).toHaveBeenCalledWith({ _id: 'ws-rollback' });
    expect(wdCompatHoisted.deleteWorkingDirectoryRows).toHaveBeenCalledWith('ws-rollback');
  });
});


describe('活动会话数聚合与默认目录 helper（T-CHLP-AGG1~5 / C2 / C4）', () => {
  const service = createTestHostService();
  const AGG_USER = '507f1f77bcf86cd7994390c1';
  const AGG_TENANT = '507f1f77bcf86cd7994390a1';
  const AGG_WS = '507f1f77bcf86cd7994390b1';
  const AGG_CTRL1 = '507f1f77bcf86cd799439012';
  const AGG_CTRL2 = '507f1f77bcf86cd799439013';

  it('T-CHLP-AGG1: 无上下文时 $match 显式 ObjectId 并带 userId+tenantId=userId 与 status!=ended', async () => {
    vi.mocked(Session.aggregate).mockResolvedValue([
      { _id: AGG_CTRL1, count: 3 },
    ] as never);
    const result = await service.countActiveSessionsByControllerIds(
      [AGG_CTRL1, AGG_CTRL2, 'bad-id'],
      AGG_USER,
    );
    expect(Session.aggregate).toHaveBeenCalledTimes(1);
    const pipeline = vi.mocked(Session.aggregate).mock.calls[0][0] as unknown as Array<Record<string, unknown>>;
    expect(pipeline[0]).toEqual({
      $match: {
        controllerId: {
          $in: [new mongoose.Types.ObjectId(AGG_CTRL1), new mongoose.Types.ObjectId(AGG_CTRL2)],
        },
        status: { $ne: 'ended' },
        userId: new mongoose.Types.ObjectId(AGG_USER),
        tenantId: new mongoose.Types.ObjectId(AGG_USER),
      },
    });
    expect(pipeline[1]).toEqual({ $group: { _id: '$controllerId', count: { $sum: 1 } } });
    expect(result.get(AGG_CTRL1)).toBe(3);
    expect(result.get(AGG_CTRL2)).toBe(0);
    expect(result.size).toBe(2);
  });

  it('T-CHLP-AGG2: 有工作区上下文时显式 tenantId+workspaceId 作用域且不注入 userId', async () => {
    vi.mocked(Session.aggregate).mockResolvedValue([] as never);
    await runWithWorkspace(
      {
        id: AGG_WS,
        tenantId: AGG_TENANT,
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: '507f1f77bcf86cd7994390b2',
      },
      () => service.countActiveSessionsByControllerIds([AGG_CTRL1], AGG_USER),
    );
    const pipeline = vi.mocked(Session.aggregate).mock.calls[0][0] as unknown as Array<Record<string, unknown>>;
    expect(pipeline[0]).toEqual({
      $match: {
        controllerId: { $in: [new mongoose.Types.ObjectId(AGG_CTRL1)] },
        status: { $ne: 'ended' },
        tenantId: new mongoose.Types.ObjectId(AGG_TENANT),
        workspaceId: new mongoose.Types.ObjectId(AGG_WS),
      },
    });
  });

  it('T-CHLP-AGG3: 非法用户/上下文 id 防护直接返回空 Map，不抛 BSONError', async () => {
    await expect(
      service.countActiveSessionsByControllerIds([AGG_CTRL1], 'user-1'),
    ).resolves.toEqual(new Map());
    await expect(
      service.countActiveSessionsByControllerIds(['bad-controller'], AGG_USER),
    ).resolves.toEqual(new Map());
    await runWithWorkspace(
      {
        id: 'bad-ws',
        tenantId: 'bad-tenant',
        type: 'normal',
        role: 'developer',
        readOnly: false,
        globalWorkspaceId: 'bad-global',
      },
      async () => {
        await expect(
          service.countActiveSessionsByControllerIds([AGG_CTRL1], AGG_USER),
        ).resolves.toEqual(new Map());
      },
    );
    expect(Session.aggregate).not.toHaveBeenCalled();
  });

  it('T-CHLP-AGG4: list N=50 仅一次 aggregate，不再逐台 countDocuments', async () => {
    const hosts = Array.from({ length: 50 }, (_, index) => {
      const controllerId = index.toString(16).padStart(24, '0');
      return hostDoc({
        _id: oid(index.toString(16).padStart(24, '1')),
        controllerId: oid(controllerId),
        status: 'RUNNING',
      });
    });
    vi.mocked(CloudHost.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(hosts) }),
    } as never);
    vi.mocked(Session.aggregate).mockResolvedValue([
      { _id: hosts[0].controllerId, count: 2 },
    ] as never);

    const result = await service.list(AGG_USER);

    expect(result).toHaveLength(50);
    expect(result[0]).toMatchObject({ activeSessionCount: 2 });
    expect(result[1]).toMatchObject({ activeSessionCount: 0 });
    expect(Session.aggregate).toHaveBeenCalledTimes(1);
    expect(Session.countDocuments).not.toHaveBeenCalled();
  });

  it('T-CHLP-AGG5: 空列表不触发聚合；默认目录 helper 归属/回退规则不变', async () => {
    vi.mocked(CloudHost.find).mockReturnValue({
      sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
    } as never);
    await expect(service.list(AGG_USER)).resolves.toEqual([]);
    expect(Session.aggregate).not.toHaveBeenCalled();

    const host = { controllerId: AGG_CTRL1, userId: '507f1f77bcf86cd7994390c2' };
    const directory = {
      controllerId: AGG_CTRL1,
      userId: '507f1f77bcf86cd7994390c3',
      path: '/work/a',
    };
    expect(resolveDefaultWorkingDirectoryPath(host, directory, AGG_USER, true)).toBe('/work/a');
    expect(
      resolveDefaultWorkingDirectoryPath(
        host,
        { ...directory, controllerId: AGG_CTRL2 },
        AGG_USER,
        true,
      ),
    ).toBe('/home/worker/workspace');
    expect(resolveDefaultWorkingDirectoryPath(host, directory, AGG_USER, false)).toBe(
      '/home/worker/workspace',
    );
    expect(
      resolveDefaultWorkingDirectoryPath(host, { ...directory, userId: host.userId }, AGG_USER, false),
    ).toBe('/work/a');
    expect(resolveDefaultWorkingDirectoryPath(host, null, AGG_USER, true)).toBe(
      '/home/worker/workspace',
    );
  });

  it('T-CHLP-AGG6: getAgentGearVersionInfo 可接受已加载 currentVersion 覆盖（不再查容器）', async () => {
    vi.mocked(CloudContainer.findOne).mockClear();
    vi.mocked(getLatestAgentGearVersion).mockResolvedValue('2.20.0');
    await expect(
      service.getAgentGearVersionInfo({ containerId: '507f1f77bcf86cd799439021' }, '2.19.0'),
    ).resolves.toEqual({
      currentVersion: '2.19.0',
      latestVersion: '2.20.0',
      upgradeAvailable: true,
      autoUpdateIntervalMinutes: 10,
    });
    expect(CloudContainer.findOne).not.toHaveBeenCalled();
    await expect(
      service.getAgentGearVersionInfo({ containerId: '507f1f77bcf86cd799439021' }, null),
    ).resolves.toMatchObject({ currentVersion: null, upgradeAvailable: false });
    expect(CloudContainer.findOne).not.toHaveBeenCalled();
  });
});

describe('CloudHostService create 校验顺序（拆分零回归）', () => {
  it('invalid create input fails before userMutex/span and keeps original error message', async () => {
    const userMutex = {
      runExclusive: vi.fn().mockRejectedValue(new Error('should not acquire user mutex')),
    };
    const hostMutex = {
      runExclusive: vi.fn().mockRejectedValue(new Error('should not acquire host mutex')),
    };
    const service = new CloudHostService({ userMutex, hostMutex });

    await expect(
      service.create('user-1', { name: '   ', specId: SPEC_ID }),
    ).rejects.toThrow('name is required');
    expect(userMutex.runExclusive).not.toHaveBeenCalled();
    expect(hostMutex.runExclusive).not.toHaveBeenCalled();

    await expect(
      service.create('user-1', { name: 'ok', specId: 'not-an-object-id' }),
    ).rejects.toThrow('spec not found');
    expect(userMutex.runExclusive).not.toHaveBeenCalled();

    const originalEnabled = h.config.harnessEnabled;
    h.config.harnessEnabled = false;
    try {
      await expect(
        service.create('user-1', { name: 'ok', specId: SPEC_ID }),
      ).rejects.toThrow('harness feature is disabled');
      expect(userMutex.runExclusive).not.toHaveBeenCalled();
    } finally {
      h.config.harnessEnabled = originalEnabled;
    }
  });
});

describe('Issue #845: 销毁长超时/孤儿清理接入与终态容器标识快照', () => {
  it('T-845-ORPHAN-L1: uncertain startHarness failure rolls back then schedules hostId-scoped cleanup', async () => {
    setupCreateSuccess();
    const tasks: Array<Promise<void>> = [];
    const service = createTestHostService({
      scheduleBackground: (task: () => Promise<void>) => {
        tasks.push(task());
      },
    });
    vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(
      new CloudControllerUnavailableError(undefined, { failureKind: 'timeout' }),
    );
    vi.mocked(cloudControllerClient.listContainers).mockResolvedValue([
      { id: 'orphan-c1', status: 'online' },
    ] as never);

    await expect(
      service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
    ).rejects.toThrow('control plane unavailable');

    expect(billingClient.refundCharge).toHaveBeenCalled();
    expect(CloudHost.deleteOne).toHaveBeenCalled();
    expect(tasks).toHaveLength(1);
    await Promise.all(tasks);

    const createArg = vi.mocked(CloudHost.create).mock.calls.at(-1)?.[0] as Record<string, unknown>;
    const hostId = String(createArg._id);
    expect(cloudControllerClient.listContainers).toHaveBeenCalledWith({ hostId });
    expect(cloudControllerClient.destroyContainer).toHaveBeenCalledWith('orphan-c1', {
      ignoreNotFound: true,
    });
    expect(cloudControllerClient.listContainers).toHaveBeenCalledTimes(1);
  });

  it('T-845-ORPHAN-L2: unknown startHarness error is also treated as uncertain and cleans up', async () => {
    setupCreateSuccess();
    const tasks: Array<Promise<void>> = [];
    const service = createTestHostService({
      scheduleBackground: (task: () => Promise<void>) => {
        tasks.push(task());
      },
    });
    vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(new Error('boom'));

    await expect(
      service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
    ).rejects.toThrow('control plane unavailable');
    expect(tasks).toHaveLength(1);
    await Promise.all(tasks);
    expect(cloudControllerClient.listContainers).toHaveBeenCalledTimes(1);
  });

  it('T-845-ORPHAN-L3~5: deterministic 4xx, config and request errors skip cleanup', async () => {
    const cases: Array<[unknown, string]> = [
      [
        new CloudControllerUnavailableError(undefined, {
          failureKind: 'http',
          status: 400,
          code: 'INVALID_HARNESS',
        }),
        'control plane unavailable',
      ],
      [
        new CloudControllerUnavailableError(undefined, { failureKind: 'config' }),
        'control plane unavailable',
      ],
      [new CloudControllerRequestError(409, 'STORAGE_IN_USE'), 'control plane unavailable'],
    ];
    for (const [failure, message] of cases) {
      vi.clearAllMocks();
      setupCreateSuccess();
      const tasks: Array<Promise<void>> = [];
      const service = createTestHostService({
        scheduleBackground: (task: () => Promise<void>) => {
          tasks.push(task());
        },
      });
      vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(failure);
      vi.mocked(cloudControllerClient.listContainers).mockResolvedValue([] as never);

      await expect(
        service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
      ).rejects.toThrow(message);
      expect(tasks).toHaveLength(0);
      expect(cloudControllerClient.listContainers).not.toHaveBeenCalled();
      expect(cloudControllerClient.destroyContainer).not.toHaveBeenCalled();
      expect(billingClient.refundCharge).toHaveBeenCalled();
    }
  });

  it('T-845-ORPHAN-L6: pre-start failures (model key creation) never trigger cleanup', async () => {
    setupCreateSuccess();
    const tasks: Array<Promise<void>> = [];
    const service = createTestHostService({
      scheduleBackground: (task: () => Promise<void>) => {
        tasks.push(task());
      },
    });
    vi.mocked(billingClient.createCloudHostApiKey).mockRejectedValue(
      new BillingServiceUnavailableError('down'),
    );

    await expect(
      service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
    ).rejects.toThrow('billing service unavailable');
    expect(cloudControllerClient.startHarness).not.toHaveBeenCalled();
    expect(tasks).toHaveLength(0);
    expect(cloudControllerClient.listContainers).not.toHaveBeenCalled();
  });

  it('T-845-ORPHAN-L7: cleanup failures never alter the main create error or refund result', async () => {
    setupCreateSuccess();
    const tasks: Array<Promise<void>> = [];
    const service = createTestHostService({
      scheduleBackground: (task: () => Promise<void>) => {
        tasks.push(task());
      },
    });
    vi.mocked(cloudControllerClient.startHarness).mockRejectedValue(
      new CloudControllerUnavailableError(undefined, { failureKind: 'network' }),
    );
    vi.mocked(cloudControllerClient.listContainers).mockRejectedValue(new Error('list down'));
    const before = vi.mocked(billingClient.refundCharge).mock.calls.length;

    await expect(
      service.create('user-1', { specId: SPEC_ID, name: 'my-cloud', harnessTypes: ['OPENCODE'] }),
    ).rejects.toThrow('control plane unavailable');
    expect(tasks).toHaveLength(1);
    await Promise.all(tasks);
    expect(billingClient.refundCharge).toHaveBeenCalledTimes(before + 1);
  });

  it('T-845-CB1: active terminal captures previousContainerId before CAS clears it', async () => {
    const readyAt = new Date('2026-10-20T01:00:00.000Z');
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain(
        hostDoc({
          status: 'RUNNING',
          readyAt,
          containerId: 'container-pre-cas',
          storageId: STORAGE_ID,
        }),
      ) as never,
    );
    vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
      chain(
        hostDoc({
          status: 'STOPPED',
          readyAt,
          containerId: null,
          storageId: STORAGE_ID,
        }),
      ) as never,
    );
    vi.mocked(cloudStorageService.reconcileFromTerminal).mockResolvedValueOnce(true);

    const service = createTestHostService();
    await service.handleTerminal(HOST_ID, { status: 'stopped' });

    expect(cloudStorageService.reconcileFromTerminal).toHaveBeenCalledWith(
      STORAGE_ID,
      'container-pre-cas',
    );
    expect(cloudStorageService.releaseStorage).not.toHaveBeenCalled();
  });

  it('T-845-CB2: terminal branches preserve previousContainerId semantics (release / markArchiving / detach)', async () => {
    const readyAt = new Date('2026-10-20T01:00:00.000Z');
    const service = createTestHostService();
    const cases: Array<{
      label: string;
      hostOverrides: Record<string, unknown>;
      input: { status: 'stopped'; storage: Record<string, unknown> };
      assert: () => void;
    }> = [
      {
        label: 'unready release',
        hostOverrides: { readyAt: null, status: 'STARTING', storageId: STORAGE_ID, containerId: 'c1' },
        input: { status: 'stopped', storage: { id: STORAGE_ID, archiveStatus: 'pending' } },
        assert: () => expect(cloudStorageService.releaseStorage).toHaveBeenCalledWith(STORAGE_ID, HOST_ID),
      },
      {
        label: 'pending markArchiving',
        hostOverrides: { readyAt, status: 'RUNNING', storageId: STORAGE_ID, containerId: 'c1' },
        input: { status: 'stopped', storage: { id: STORAGE_ID, archiveStatus: 'pending', archiveId: 'a1' } },
        assert: () => expect(cloudStorageService.markArchiving).toHaveBeenCalledWith(STORAGE_ID, HOST_ID, 'a1'),
      },
      {
        label: 'archiveSkipped detach',
        hostOverrides: { readyAt, status: 'RUNNING', storageId: STORAGE_ID, containerId: 'c1' },
        input: { status: 'stopped', storage: { id: STORAGE_ID, archiveSkipped: true } },
        assert: () => expect(cloudStorageService.detachToIdle).toHaveBeenCalledWith(STORAGE_ID, HOST_ID),
      },
    ];
    for (const entry of cases) {
      vi.clearAllMocks();
      vi.mocked(CloudHost.findOne).mockReturnValue(chain(hostDoc(entry.hostOverrides)) as never);
      vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
        chain(hostDoc({ ...entry.hostOverrides, status: 'STOPPED', containerId: null })) as never,
      );
      await service.handleTerminal(HOST_ID, entry.input);
      entry.assert();
      expect(cloudStorageService.reconcileFromTerminal).not.toHaveBeenCalled();
    }
  });

  it('T-845-CB3: repeated terminal callback is idempotent and passes current containerId (or fallback)', async () => {
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain(
        hostDoc({
          status: 'STOPPED',
          readyAt: new Date('2026-10-20T01:00:00.000Z'),
          containerId: 'container-retry',
          storageId: STORAGE_ID,
        }),
      ) as never,
    );
    vi.mocked(cloudStorageService.reconcileFromTerminal).mockResolvedValue(true);

    const service = createTestHostService();
    await service.handleTerminal(HOST_ID, { status: 'stopped' });
    await service.handleTerminal(HOST_ID, { status: 'stopped' });

    expect(CloudHost.findOneAndUpdate).not.toHaveBeenCalled();
    expect(cloudStorageService.reconcileFromTerminal).toHaveBeenNthCalledWith(
      1,
      STORAGE_ID,
      'container-retry',
    );
    expect(cloudStorageService.reconcileFromTerminal).toHaveBeenNthCalledWith(
      2,
      STORAGE_ID,
      'container-retry',
    );
    expect(sessionService.endByController).toHaveBeenCalledTimes(2);
    expect(billingClient.revokeApiKeysByHost).toHaveBeenCalledTimes(2);
  });

  it('T-845-CB4: host without storage skips all storage side effects', async () => {
    vi.mocked(CloudHost.findOne).mockReturnValue(
      chain(hostDoc({ status: 'RUNNING', readyAt: new Date(), containerId: 'c-nostorage' })) as never,
    );
    vi.mocked(CloudHost.findOneAndUpdate).mockReturnValue(
      chain(hostDoc({ status: 'STOPPED', readyAt: new Date(), containerId: null })) as never,
    );
    const service = createTestHostService();
    await service.handleTerminal(HOST_ID, { status: 'stopped' });
    expect(cloudStorageService.reconcileFromTerminal).not.toHaveBeenCalled();
    expect(cloudStorageService.releaseStorage).not.toHaveBeenCalled();
    expect(cloudStorageService.markArchiving).not.toHaveBeenCalled();
    expect(cloudStorageService.detachToIdle).not.toHaveBeenCalled();
  });
});
