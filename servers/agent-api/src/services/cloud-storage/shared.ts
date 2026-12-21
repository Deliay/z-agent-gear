import { config } from '../../config/index.js';
import { logger as rootLogger, type ObservationLogger } from '../../observability/logger.js';
import {
  CloudControllerClient,
  CloudControllerRequestError,
  cloudControllerClient,
} from '../cloud-controller-client.js';
import {
  BillingClient,
  InsufficientBalanceError,
  billingClient,
} from '../billing-client.js';
import {
  assertWorkspaceWritable,
  getWorkspaceContext,
  type WorkspaceContext,
} from '../workspace-context.js';

export const CLOUD_STORAGE_NAME_MAX = 64;
export const CLOUD_STORAGE_SIZE_MIN_GI = 1;
export const CLOUD_STORAGE_SIZE_MAX_GI = 30;
export const CLOUD_STORAGE_ARCHIVE_SPACE_CAPACITY_GI = 100;
export const ARCHIVING_RECONCILE_AFTER_MS = 10 * 60 * 1000;

export type ArchiveStatusWire = 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface ArchiveCallbackInput {
  archiveId: string;
  storageId?: string;
  cloudHostId?: string | null;
  containerId?: string | null;
  cloudHostName?: string | null;
  fileName?: string | null;
  path?: string | null;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  usageBytes?: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  failureReason?: string | null;
  sourcePvcReleased?: boolean | null;
  operationId?: string | null;
}

export interface UsageCallbackInput {
  usageBytes: number;
  measuredAt?: string | null;
}

export interface RestoreCallbackInput {
  operationId: string;
  storageId?: string;
  status: 'RUNNING' | 'SUCCEEDED' | 'FAILED';
  usageBytes?: number | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  failureReason?: string | null;
}

export interface AttachStorageInput {
  storageId: string;
  cloudHostId: string;
  userId: string;
  controllerId?: string | null;
}

export type Doc = Record<string, unknown>;

export interface CloudStorageServiceDeps {
  controllerClient?: CloudControllerClient;
  billing?: BillingClient;
}

export function iso(value: unknown): string | null {
  return value instanceof Date ? value.toISOString() : null;
}

export function str(value: unknown): string | null {
  return value === undefined || value === null || value === '' ? null : String(value);
}

export function sanitizeArchiveName(hostName: string): string {
  const safe = String(hostName ?? '')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return safe || 'cloud-host';
}

export function archiveTimestamp(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`
  );
}

export function buildArchiveFileName(hostName: string, date = new Date()): string {
  return `${sanitizeArchiveName(hostName)}-${archiveTimestamp(date)}.tar.gz2`;
}

export function archivePath(workspaceId: string, storageId: string, fileName: string): string {
  return `/archive/${workspaceId}/${storageId}/${fileName}`;
}

export function assertStorageName(name: string): string {
  const trimmed = String(name ?? '').trim();
  if (!trimmed) throw new Error('storage name is required');
  if (trimmed.length > CLOUD_STORAGE_NAME_MAX) throw new Error('storage name is too long');
  return trimmed;
}

export function assertStorageSize(sizeGi: unknown): number {
  const size = typeof sizeGi === 'number' ? sizeGi : Number(sizeGi);
  if (
    !Number.isInteger(size) ||
    size < CLOUD_STORAGE_SIZE_MIN_GI ||
    size > CLOUD_STORAGE_SIZE_MAX_GI
  ) {
    throw new Error('storage size must be between 1 and 30 Gi');
  }
  return size;
}

export function isArchiveTerminal(status: unknown): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED';
}

export function isRestoreTerminal(status: unknown): boolean {
  return status === 'SUCCEEDED' || status === 'FAILED';
}

export function quoteCents(sizeGi: number): { base: number; tier1: number; tier2: number; full: number } {
  const base = 500;
  const tier1 = Math.max(0, Math.min(sizeGi, 25) - 10) * 100;
  const tier2 = Math.max(0, sizeGi - 25) * 300;
  return { base, tier1, tier2, full: base + tier1 + tier2 };
}

export function fallbackStorageQuote(sizeGi: number): {
  sizeGi: number;
  full: {
    hourlyCredits: number;
    items: Array<{
      productId: string;
      quantity: number;
      unitPriceCredits: number;
      amountCredits: number;
    }>;
  };
  archived: {
    hourlyCredits: number;
    items: Array<{
      productId: string;
      quantity: number;
      unitPriceCredits: number;
      amountCredits: number;
    }>;
  };
} {
  const cents = quoteCents(sizeGi);
  const items = [
    {
      productId: 'cloud_storage.base.hour',
      quantity: 1,
      unitPriceCredits: cents.base / 100,
      amountCredits: cents.base / 100,
    },
    {
      productId: 'cloud_storage.tier1.gib_hour',
      quantity: Math.max(0, Math.min(sizeGi, 25) - 10),
      unitPriceCredits: 1,
      amountCredits: cents.tier1 / 100,
    },
    {
      productId: 'cloud_storage.tier2.gib_hour',
      quantity: Math.max(0, sizeGi - 25),
      unitPriceCredits: 3,
      amountCredits: cents.tier2 / 100,
    },
  ].filter((item) => item.quantity > 0);
  return {
    sizeGi,
    full: { hourlyCredits: cents.full / 100, items },
    archived: {
      hourlyCredits: cents.full / 200,
      items: items.map((item) => ({
        ...item,
        unitPriceCredits: item.unitPriceCredits / 2,
        amountCredits: item.amountCredits / 2,
      })),
    },
  };
}

export interface CloudStoragePresenterLike {
  present(doc: Doc): Promise<Doc>;
  presentMany(docs: Doc[]): Promise<Doc[]>;
}

export interface CloudStorageCallbacksLike {
  handleArchiveCallback(storageId: string, input: ArchiveCallbackInput): Promise<Doc | null>;
  handleRestoreCallback(storageId: string, input: RestoreCallbackInput): Promise<Doc | null>;
}

/**
 * 云存储服务拆分共享运行时：依赖、logger、账户/余额校验与 presenter/callbacks 引用。
 */
export class CloudStorageRuntime {
  readonly controllerClient: CloudControllerClient;
  readonly billing: BillingClient;
  readonly logger: ObservationLogger;
  presenter!: CloudStoragePresenterLike;
  callbacks!: CloudStorageCallbacksLike;

  constructor(deps: CloudStorageServiceDeps = {}) {
    this.controllerClient = deps.controllerClient ?? cloudControllerClient;
    this.billing = deps.billing ?? billingClient;
    this.logger = rootLogger.child({ component: 'cloud-storage' }) as unknown as ObservationLogger;
  }

  isEnabled(): boolean {
    return config.cloudStorageEnabled !== false;
  }

  getCapabilities(): { enabled: boolean } {
    return { enabled: this.isEnabled() };
  }

  assertEnabled(): void {
    if (!this.isEnabled()) throw new Error('storage feature is disabled');
  }

  requireContext(): WorkspaceContext {
    const context = getWorkspaceContext();
    if (!context) throw new Error('workspace not found');
    return context;
  }

  async resolveAccount(
    tenantId: string,
  ): Promise<{ id: string | null; availableBalance: number | null }> {
    try {
      const account = await this.billing.getAccount('tenant', tenantId);
      return { id: account.id, availableBalance: account.availableBalance };
    } catch (err) {
      this.logger.warn(
        { event: 'storage_billing_unavailable', tenantId, err },
        'billing unavailable, storage continues without account',
      );
      return { id: null, availableBalance: null };
    }
  }

  async assertCanAfford(
    account: { id: string | null; availableBalance: number | null },
    sizeGi: number,
  ): Promise<void> {
    if (account.availableBalance === null) return;
    let hourlyCredits: number;
    try {
      const quote = await this.billing.getStorageQuote(sizeGi);
      hourlyCredits = quote.full.hourlyCredits;
    } catch {
      hourlyCredits = fallbackStorageQuote(sizeGi).full.hourlyCredits;
      this.logger.warn(
        { event: 'storage_quote_fallback', sizeGi },
        'storage quote unavailable, fallback to default tiers',
      );
    }
    if (account.availableBalance < hourlyCredits) {
      throw new InsufficientBalanceError(account.availableBalance);
    }
  }
}

export {
  assertWorkspaceWritable,
  getWorkspaceContext,
  CloudControllerRequestError,
  InsufficientBalanceError,
};
export type { WorkspaceContext };
