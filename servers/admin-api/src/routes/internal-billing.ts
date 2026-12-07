import { Router, type NextFunction, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import { BillingInvoice } from '../models/billing-invoice.js';
import { BillingLedger } from '../models/billing-ledger.js';
import { BillingReceipt } from '../models/billing-receipt.js';
import { BillingApiCall } from '../models/billing-api-call.js';
import { CloudHost } from '../models/cloud-host.js';
import { CloudHostSpec } from '../models/cloud-host-spec.js';
import { accountService } from '../services/billing/account-service.js';
import { type BillingOwnerType } from '../models/billing-account.js';
import { apiKeyService, ApiKeyNotFoundError } from '../services/billing/api-key-service.js';
import {
  toBillingAccountWire,
  toBillingApiCall,
  toBillingInvoice,
  toBillingReceipt,
  toBillingRollup,
} from '../services/billing/mappers.js';
import { rollupService, type RollupGranularity } from '../services/billing/rollup-service.js';
import {
  AccountFrozenError,
  AccountNotFoundError,
  InsufficientBalanceError,
  InvalidChargeInputError,
  oneTimeChargeService,
} from '../services/billing/one-time-charge.js';
import { centsToCredits } from '../services/billing/money.js';
import {
  isUnlimitedSpec,
  specPricingService,
} from '../services/billing/spec-pricing.js';
import {
  storagePricingService,
  type StorageRateQuote,
} from '../services/billing/storage-pricing.js';
import { storageChargeService } from '../services/billing/storage-charge.js';
import { isCloudHostOwnedBy } from '../services/billing/cloud-host-ownership.js';

const logger = rootLogger.child({ component: 'internal-billing' });

function authorized(req: Request): boolean {
  if (!config.internalApiToken) return false;
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const expected = Buffer.from(`Bearer ${config.internalApiToken}`);
  const actual = Buffer.from(header);
  // C5：内部 token 比较使用恒定时间，避免时序侧信道。
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/** C4：分页参数必须是整数并限定上界，阻止 `page=Infinity`/超大 skip 慢查询 DoS。 */
function parsePage(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isInteger(n)) return fallback;
  return Math.min(max, Math.max(1, n));
}

/**
 * 读请求 ownerType 归一（F5 兼容解析）：
 * - `front_user` 为已废弃枚举，按同 ownerId 的 `tenant` 行解析（迁移 014 保证 ownerId 不变）；
 * - `tenant` / `admin_user` 原样通过；其余返回 null（调用方回 400）。
 */
function resolveReadOwnerType(value: unknown): BillingOwnerType | null {
  if (value === 'front_user') return 'tenant';
  if (value === 'tenant' || value === 'admin_user') return value;
  return null;
}

function toDate(value: unknown): Date | undefined {
  if (typeof value !== 'string' || !value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** 存储报价 wire：金额统一换算为 credits（分 → credits 仅在边界）。 */
function toStorageRateWire(rate: StorageRateQuote) {
  return {
    hourlyCredits: rate.hourlyCredits,
    items: rate.items.map((item) => ({
      productId: item.productId,
      quantity: item.quantity,
      unitPriceCredits: centsToCredits(item.unitPrice),
      amountCredits: centsToCredits(item.amount),
    })),
  };
}

/** API Key DTO → 内部 REST wire（时间 ISO；含 scope/cloudHostId/expiresAt；expiresAt 仅历史数据可能非空）。 */
function apiKeyToWire(key: {
  ownerType: string;
  scope: string;
  cloudHostId: string | null;
  expiresAt: Date | null;
  lastUsedAt: Date | null;
  createdAt: Date;
}) {
  return {
    ...key,
    expiresAt: key.expiresAt ? key.expiresAt.toISOString() : null,
    lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
    createdAt: key.createdAt.toISOString(),
  };
}

/** `/internal/billing/*`：仅供 agent-api 调用（Bearer INTERNAL_API_TOKEN）。 */
export function createInternalBillingRouter(): Router {
  const router = Router();

  router.use((req: Request, res: Response, next) => {
    if (!authorized(req)) {
      res.status(401).json({ error: 'UNAUTHORIZED' });
      return;
    }
    next();
  });

  router.get('/account', async (req: Request, res: Response) => {
    const ownerType = resolveReadOwnerType(req.query.ownerType);
    const ownerId = req.query.ownerId;
    if (!ownerType || typeof ownerId !== 'string' || !ownerId) {
      res.status(400).json({ error: 'INVALID_OWNER' });
      return;
    }
    try {
      const account = await accountService.getOrCreate(
        ownerType,
        ownerId,
        typeof req.query.ownerName === 'string' ? req.query.ownerName : undefined,
      );
      // C3：内部 REST `/account` 返回真实 ledger 计数（此前被 mappers 硬编码为 0）。
      const ledgerCount = await BillingLedger.countDocuments({ accountId: account.id });
      res.json({ ...toBillingAccountWire(account), ledgerCount });
    } catch (err) {
      // C2：内部错误详情只记服务端日志，绝不把 Mongo/驱动信息原样吐给调用方/终端用户。
      logger.error({ err }, '[internal-billing] GET /account failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  router.post('/charges', async (req: Request, res: Response) => {
    const {
      accountId,
      productId,
      quantity,
      idempotentKey,
      refType,
      refId,
      description,
    } = req.body ?? {};
    if (
      typeof accountId !== 'string' ||
      !mongoose.isValidObjectId(accountId) ||
      typeof productId !== 'string' ||
      productId !== 'cloud_host.create' ||
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      typeof idempotentKey !== 'string' ||
      !idempotentKey ||
      typeof refType !== 'string' ||
      !refType ||
      typeof refId !== 'string' ||
      !refId ||
      typeof description !== 'string'
    ) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      const result = await oneTimeChargeService.createOneTimeCharge({
        accountId,
        productId,
        quantity,
        idempotentKey,
        refType,
        refId,
        description,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof InvalidChargeInputError) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      if (err instanceof AccountNotFoundError) {
        res.status(404).json({ error: 'ACCOUNT_NOT_FOUND' });
        return;
      }
      if (err instanceof AccountFrozenError) {
        res.status(403).json({ error: 'ACCOUNT_FROZEN' });
        return;
      }
      if (err instanceof InsufficientBalanceError) {
        res.status(409).json({ error: 'INSUFFICIENT_BALANCE', available: err.available });
        return;
      }
      logger.error({ err }, '[internal-billing] POST /charges failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  router.post('/refunds', async (req: Request, res: Response) => {
    const { idempotentKey, refundKey, reason } = req.body ?? {};
    if (
      typeof idempotentKey !== 'string' ||
      !idempotentKey ||
      typeof refundKey !== 'string' ||
      !refundKey ||
      typeof reason !== 'string'
    ) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      const result = await oneTimeChargeService.refundCharge({
        idempotentKey,
        refundKey,
        reason,
      });
      res.json(result);
    } catch (err) {
      logger.error({ err }, '[internal-billing] POST /refunds failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  router.get('/price-quote', async (req: Request, res: Response) => {
    const raw = req.query.productIds;
    const productIds = (typeof raw === 'string' ? raw : '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean);
    if (productIds.length === 0) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      res.json(await oneTimeChargeService.getPriceQuote(productIds));
    } catch (err) {
      logger.error({ err }, '[internal-billing] GET /price-quote failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  /** 云存储容量阶梯报价（全价/归档半价）；单位 credits，items 供账单页展示分档。 */
  router.get('/storage-quote', async (req: Request, res: Response) => {
    const raw = req.query.sizeGi;
    const sizeGi =
      typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
    if (!Number.isInteger(sizeGi) || sizeGi < 1 || sizeGi > 30) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      const quote = await storagePricingService.quote(sizeGi);
      res.json({
        sizeGi: quote.sizeGi,
        full: toStorageRateWire(quote.full),
        archived: toStorageRateWire(quote.archived),
      });
    } catch (err) {
      logger.error({ err }, '[internal-billing] GET /storage-quote failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  /** 云电脑规格分段报价：specId（快照）优先，或 cpu/memoryGi/ephemeralStorageGi 三元组直接报价。 */
  router.get('/spec-quote', async (req: Request, res: Response) => {
    const rawSpecId = req.query.specId;
    let specId: string | null = null;
    let name: string | null = null;
    let cpu: number;
    let memoryGi: number;
    let ephemeralStorageGi: number;

    if (typeof rawSpecId === 'string' && rawSpecId.trim() !== '') {
      if (!mongoose.isValidObjectId(rawSpecId.trim())) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      const spec = await CloudHostSpec.findById(rawSpecId.trim()).lean();
      if (!spec) {
        res.status(404).json({ error: 'SPEC_NOT_FOUND' });
        return;
      }
      specId = String(spec._id);
      name = spec.name ?? null;
      cpu = Number(spec.cpu ?? 0);
      memoryGi = Number(spec.memoryGi ?? 0);
      ephemeralStorageGi = Number(spec.ephemeralStorageGi ?? 0);
    } else {
      const toInt = (value: unknown): number =>
        typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
      cpu = toInt(req.query.cpu);
      memoryGi = toInt(req.query.memoryGi);
      ephemeralStorageGi = toInt(req.query.ephemeralStorageGi);
    }

    try {
      const quote = await specPricingService.quote({ cpu, memoryGi, ephemeralStorageGi });
      const prices = await specPricingService.unitPrices();
      res.json({
        specId,
        name,
        cpu,
        memoryGi,
        ephemeralStorageGi,
        unlimited: isUnlimitedSpec({ cpu, memoryGi, ephemeralStorageGi }),
        hourlyCredits: quote.hourlyCredits,
        tiers: quote.tiers,
        prices: {
          cpuTier1: centsToCredits(prices.cpuTier1Cents),
          cpuTier2: centsToCredits(prices.cpuTier2Cents),
          memTier1: centsToCredits(prices.memTier1Cents),
          memTier2: centsToCredits(prices.memTier2Cents),
          memTier3: centsToCredits(prices.memTier3Cents),
          memTier4: centsToCredits(prices.memTier4Cents),
          ephemeralTier: centsToCredits(prices.ephemeralTierCents),
        },
      });
    } catch (err) {
      if (err instanceof RangeError) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      logger.error({ err }, '[internal-billing] GET /spec-quote failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  /** 云存储整点出账：单次只结算 1 小时（periodEnd - periodStart === 1h）。 */
  router.post('/storage-charges', async (req: Request, res: Response) => {
    const {
      accountId,
      storageId,
      sizeGi,
      rate,
      periodStart,
      periodEnd,
      idempotentKey,
      description,
    } = req.body ?? {};
    const start = toDate(periodStart);
    const end = toDate(periodEnd);
    if (
      typeof accountId !== 'string' ||
      !mongoose.isValidObjectId(accountId) ||
      typeof storageId !== 'string' ||
      !storageId ||
      !Number.isInteger(sizeGi) ||
      sizeGi < 1 ||
      sizeGi > 30 ||
      (rate !== 'FULL' && rate !== 'HALF') ||
      !start ||
      !end ||
      end.getTime() - start.getTime() !== 60 * 60 * 1000 ||
      typeof idempotentKey !== 'string' ||
      !idempotentKey ||
      (description !== undefined && description !== null && typeof description !== 'string')
    ) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      const result = await storageChargeService.chargeHour({
        accountId,
        storageId,
        sizeGi,
        rate,
        periodStart: start,
        periodEnd: end,
        idempotentKey,
        description: typeof description === 'string' ? description : undefined,
      });
      res.status(200).json(result);
    } catch (err) {
      if (err instanceof InvalidChargeInputError) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      if (err instanceof AccountNotFoundError) {
        res.status(404).json({ error: 'ACCOUNT_NOT_FOUND' });
        return;
      }
      if (err instanceof AccountFrozenError) {
        res.status(403).json({ error: 'ACCOUNT_FROZEN' });
        return;
      }
      if (err instanceof InsufficientBalanceError) {
        res.status(409).json({ error: 'INSUFFICIENT_BALANCE', available: err.available });
        return;
      }
      logger.error({ err }, '[internal-billing] POST /storage-charges failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  router.get('/invoices', async (req: Request, res: Response) => {
    const accountId = String(req.query.accountId ?? '');
    if (!mongoose.isValidObjectId(accountId)) {
      res.status(400).json({ error: 'INVALID_ACCOUNT' });
      return;
    }
    const page = parsePage(req.query.page, 1, 100_000);
    const pageSize = parsePage(req.query.pageSize, 50, 200);
    const filter: Record<string, unknown> = { accountId };
    if (typeof req.query.type === 'string') filter.type = req.query.type;
    if (typeof req.query.category === 'string') filter.category = req.query.category;
    const from = toDate(req.query.from);
    const to = toDate(req.query.to);
    if (from || to) {
      filter.createdAt = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
    }
    const docs = await BillingInvoice.find(filter)
      .sort({ seq: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean();
    res.json(docs.map((doc) => toBillingInvoice(doc as never)));
  });

  router.get('/receipts', async (req: Request, res: Response) => {
    const accountId = String(req.query.accountId ?? '');
    if (!mongoose.isValidObjectId(accountId)) {
      res.status(400).json({ error: 'INVALID_ACCOUNT' });
      return;
    }
    const page = parsePage(req.query.page, 1, 100_000);
    const pageSize = parsePage(req.query.pageSize, 50, 200);
    const filter: Record<string, unknown> = { accountId };
    const rawInvoiceId = req.query.invoiceId;
    if (rawInvoiceId !== undefined) {
      // 一旦传入 invoiceId 就必须是合法 ObjectId（空串/数组/非法串均按「无匹配收据」处理，
      // 保持对外 200 + []，避免 mongoose CastError 500/堆栈泄露，也避免退化为「未过滤」而错配归属）
      if (typeof rawInvoiceId !== 'string' || !mongoose.isValidObjectId(rawInvoiceId)) {
        res.json([]);
        return;
      }
      filter.invoiceId = rawInvoiceId;
    }
    const docs = await BillingReceipt.find(filter)
      .sort({ issuedAt: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean();
    res.json(docs.map((doc) => toBillingReceipt(doc as never)));
  });

  router.get('/api-calls', async (req: Request, res: Response) => {
    const accountId = String(req.query.accountId ?? '');
    if (!mongoose.isValidObjectId(accountId)) {
      res.status(400).json({ error: 'INVALID_ACCOUNT' });
      return;
    }
    const page = parsePage(req.query.page, 1, 100_000);
    const pageSize = parsePage(req.query.pageSize, 50, 200);
    const filter: Record<string, unknown> = { accountId };
    if (typeof req.query.status === 'string' && req.query.status) filter.status = req.query.status;
    const docs = await BillingApiCall.find(filter)
      .sort({ startedAt: -1 })
      .skip((page - 1) * pageSize)
      .limit(pageSize)
      .lean();
    res.json(docs.map((doc) => toBillingApiCall(doc as never)));
  });

  router.get('/rollups', async (req: Request, res: Response) => {
    const accountId = String(req.query.accountId ?? '');
    const granularity = String(req.query.granularity ?? '') as RollupGranularity;
    const from = toDate(req.query.from);
    const to = toDate(req.query.to);
    if (
      !mongoose.isValidObjectId(accountId) ||
      !['minute', 'hour', 'day'].includes(granularity) ||
      !from ||
      !to
    ) {
      res.status(400).json({ error: 'INVALID_QUERY' });
      return;
    }
    // C4：rollup 必须 from < to 且限制查询跨度，避免无界聚合。
    if (from.getTime() >= to.getTime() || to.getTime() - from.getTime() > 366 * 24 * 60 * 60 * 1000) {
      res.status(400).json({ error: 'INVALID_QUERY' });
      return;
    }
    const buckets = await rollupService.query(accountId, granularity, from, to);
    res.json(buckets.map((bucket) => toBillingRollup(bucket as never)));
  });

  router.get('/api-keys', async (req: Request, res: Response) => {
    const ownerType = resolveReadOwnerType(req.query.ownerType);
    const ownerId = req.query.ownerId;
    if (!ownerType || typeof ownerId !== 'string') {
      res.status(400).json({ error: 'INVALID_OWNER' });
      return;
    }
    const keys = await apiKeyService.list(ownerType, ownerId);
    res.json(keys.map(apiKeyToWire));
  });

  router.post('/api-keys', async (req: Request, res: Response) => {
    const { ownerType: rawOwnerType, ownerId, name, scope: rawScope, cloudHostId, sessionId, expiresAt } = req.body ?? {};
    // 发布窗口兼容：旧版 agent-api 仍以 front_user 铸造 Key，写路径与读路径一样归一为 tenant
    // （迁移 014 保证 ownerId 不变；仅归一 ownerType，不产生 front_user 新行）。
    const ownerType = resolveReadOwnerType(rawOwnerType);
    if (
      !ownerType ||
      typeof ownerId !== 'string' ||
      typeof name !== 'string' ||
      !name.trim()
    ) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    // 缺省 scope=account（既有 agent-api 调用零改动）；cloud_host 必须绑定云电脑与合法有效期。
    const scope = rawScope === undefined || rawScope === null ? 'account' : rawScope;
    if (scope !== 'account' && scope !== 'cloud_host' && scope !== 'session') {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    let hostId: string | null = null;
    let scopedSessionId: string | null = null;
    if (scope === 'session') {
      if (typeof sessionId !== 'string' || !mongoose.isValidObjectId(sessionId)) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      scopedSessionId = sessionId;
    }
    if (scope === 'cloud_host') {
      if (typeof cloudHostId !== 'string' || !mongoose.isValidObjectId(cloudHostId)) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      // `expiresAt` 已废弃：云电脑 Key 随容器回收，不再按时间失效。仍接受旧版 agent-api
      // 传入的合法 ISO 时间（滚动发布兼容）但忽略其值；不可解析时按脏输入拒绝。
      if (expiresAt !== undefined && expiresAt !== null && !toDate(expiresAt)) {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      hostId = cloudHostId;
    }
    try {
      // B-5/R2-14：非 admin_user 的 cloud_host Key 必须绑定本人且未软删除的云电脑，避免越权；
      // admin_user 与网关鉴权口径一致保留管理豁免（可代任意宿主铸造）。
      // 归属口径：tenant 比较 host.tenantId（ownerId=tenantId），front_user 比较 host.userId。
      if (hostId && ownerType !== 'admin_user') {
        const host = await CloudHost.findById(hostId)
          .select({ userId: 1, tenantId: 1, deletedAt: 1 })
          .lean<{
            userId?: unknown;
            tenantId?: unknown;
            deletedAt?: Date | null;
          } | null>();
        if (!host || host.deletedAt || !isCloudHostOwnedBy(host, ownerType, ownerId)) {
          res.status(404).json({ error: 'CLOUD_HOST_NOT_FOUND' });
          return;
        }
      }
      const account = await accountService.getOrCreate(ownerType, ownerId);
      const created =
        scope === 'cloud_host'
          ? await apiKeyService.createCloudHostScopedKey({
              accountId: account.id,
              ownerType,
              ownerId,
              name,
              cloudHostId: hostId!,
            })
          : scope === 'session'
            ? await apiKeyService.createSessionScopedKey({
                accountId: account.id,
                ownerType,
                ownerId,
                name,
                sessionId: scopedSessionId!,
              })
            : await apiKeyService.create({
              accountId: account.id,
              ownerType,
              ownerId,
              name,
            });
      res.status(201).json({
        apiKey: apiKeyToWire(created.apiKey),
        secret: created.secret,
      });
    } catch (err) {
      // P3：校验类失败 400，其余（Mongo/驱动等）500——基建故障不误报为请求错误。
      const message = (err as Error).message;
      if (message === 'API Key 名称不能为空' || message === '云电脑 ID 非法' || message === '会话 ID 非法') {
        res.status(400).json({ error: 'INVALID_BODY' });
        return;
      }
      logger.error({ err }, '[internal-billing] POST /api-keys failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  // 按云电脑 ID 撤销全部 active Key（停止/删除/终态兜底）：幂等。
  router.post('/api-keys/revoke-by-host', async (req: Request, res: Response) => {
    const cloudHostId = req.body?.cloudHostId;
    if (typeof cloudHostId !== 'string' || !mongoose.isValidObjectId(cloudHostId)) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      const revoked = await apiKeyService.revokeByCloudHost(cloudHostId);
      res.json({ success: true, revoked });
    } catch (err) {
      logger.error({ err }, '[internal-billing] POST /api-keys/revoke-by-host failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  // 按会话 ID 撤销全部 active session Key（会话结束/删除/终态兜底）：幂等。
  router.post('/api-keys/revoke-by-session', async (req: Request, res: Response) => {
    const sessionId = req.body?.sessionId;
    if (typeof sessionId !== 'string' || !mongoose.isValidObjectId(sessionId)) {
      res.status(400).json({ error: 'INVALID_BODY' });
      return;
    }
    try {
      const revoked = await apiKeyService.revokeBySession(sessionId);
      res.json({ success: true, revoked });
    } catch (err) {
      logger.error({ err }, '[internal-billing] POST /api-keys/revoke-by-session failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  // 按 ID 撤销（不要求 owner）：幂等；未知 id 404。
  router.post('/api-keys/:id/revoke', async (req: Request, res: Response) => {
    if (!mongoose.isValidObjectId(String(req.params.id))) {
      res.status(400).json({ error: 'INVALID_ID' });
      return;
    }
    try {
      const revoked = await apiKeyService.revokeById(String(req.params.id));
      res.json({ success: true, apiKey: apiKeyToWire(revoked) });
    } catch (err) {
      if (err instanceof ApiKeyNotFoundError) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      logger.error({ err }, '[internal-billing] POST /api-keys/:id/revoke failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  router.delete('/api-keys/:id', async (req: Request, res: Response) => {
    const rawOwnerType = req.query.ownerType;
    // 发布窗口兼容：front_user 写请求归一为 tenant（与读路径一致）。
    const ownerType = resolveReadOwnerType(rawOwnerType);
    const ownerId = req.query.ownerId;
    if (!ownerType || typeof ownerId !== 'string') {
      res.status(400).json({ error: 'INVALID_OWNER' });
      return;
    }
    // C6：非 ObjectId 按参数错误 400（而非 404）；仅「不存在/无权」映射 404，其余内部错误 500。
    if (!mongoose.isValidObjectId(String(req.params.id))) {
      res.status(400).json({ error: 'INVALID_ID' });
      return;
    }
    try {
      const revoked = await apiKeyService.revoke(String(req.params.id), { ownerType, ownerId });
      res.json({ success: true, apiKey: revoked });
    } catch (err) {
      if (err instanceof ApiKeyNotFoundError) {
        res.status(404).json({ error: 'NOT_FOUND' });
        return;
      }
      logger.error({ err }, '[internal-billing] DELETE /api-keys failed');
      res.status(500).json({ error: 'INTERNAL_ERROR' });
    }
  });

  // C2：兜底错误处理——任何端点未捕获异常（Express 5 自动转发 rejected promise）统一返回
  // 通用 INTERNAL_ERROR，绝不把 err.message/堆栈回给调用方。
  router.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    logger.error({ err }, '[internal-billing] unhandled error');
    // P3：响应头已发出时不能再写 body，转交 Express 默认处理器关闭连接，避免悬挂 socket。
    if (res.headersSent) {
      next(err);
      return;
    }
    res.status(500).json({ error: 'INTERNAL_ERROR' });
  });

  return router;
}
