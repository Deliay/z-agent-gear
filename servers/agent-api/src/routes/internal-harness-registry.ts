import { Router, type Request, type Response } from 'express';
import crypto from 'node:crypto';
import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';
import {
  cloudControllerClient,
  CloudControllerUnavailableError,
} from '../services/cloud-controller-client.js';
import { HARNESS_KEY_PATTERN } from '../services/workload-visibility.js';
import { harnessSpecsSyncService } from '../services/harness-specs-sync.js';
import { Controller } from '../models/controller.js';
import mongoose from 'mongoose';

const logger = rootLogger.child({ component: 'harness-registry' });

function authorized(req: Request): boolean {
  if (!config.internalApiToken) return false;
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const expected = Buffer.from(`Bearer ${config.internalApiToken}`);
  const actual = Buffer.from(header);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * admin-api → agent-api 内部端点：Harness 定义变更后收敛在线容器运行规格。
 *
 * - `POST /internal/harness-registry/refresh`：Bearer `INTERNAL_API_TOKEN`；
 * - body `{ harnessKey? }`（缺省 = 刷新全部；格式非法 → 400 `INVALID_HARNESS_KEY`）；
 * - 转调 cloud-controller `POST /internal/harness-specs/refresh`，返回 `{delivered, skipped}`；
 * - 控制面不可达 → 503 `CONTROL_PLANE_UNAVAILABLE`（调用方 best-effort，仅告警）。
 */
export const internalHarnessRegistryRouter = Router();

internalHarnessRegistryRouter.post('/refresh', async (req: Request, res: Response) => {
  if (!authorized(req)) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  const rawKey = (req.body as { harnessKey?: unknown } | undefined)?.harnessKey;
  if (rawKey !== undefined && rawKey !== null) {
    if (typeof rawKey !== 'string' || !HARNESS_KEY_PATTERN.test(rawKey)) {
      res.status(400).json({ error: 'INVALID_HARNESS_KEY' });
      return;
    }
  }

  // 本地/非云在线控制器同步 + 能力缓存失效（尽力而为，不阻断响应；云不可达仍 503）
  try {
    await harnessSpecsSyncService.syncHarnessSpecsToLocalControllers({ timeoutMs: 2000, pollIntervalMs: 200 });
    await harnessSpecsSyncService.invalidateWarmCapabilities();
  } catch (err) {
    logger.warn({ err, harnessKey: rawKey ?? null }, 'local harness sync failed (non-fatal)');
  }

  try {
    const result = await cloudControllerClient.refreshHarnessSpecs(
      typeof rawKey === 'string' ? { harnessKey: rawKey } : {},
    );
    res.status(200).json({ delivered: result.delivered, skipped: result.skipped });
  } catch (err) {
    if (err instanceof CloudControllerUnavailableError) {
      logger.warn({ err, harnessKey: rawKey ?? null }, 'harness specs refresh: control plane unavailable');
      res.status(503).json({ error: 'CONTROL_PLANE_UNAVAILABLE' });
      return;
    }
    logger.warn({ err, harnessKey: rawKey ?? null }, 'harness specs refresh failed');
    res.status(503).json({ error: 'CONTROL_PLANE_UNAVAILABLE' });
  }
});

internalHarnessRegistryRouter.post('/cache-invalidate', async (req: Request, res: Response) => {
  if (!authorized(req)) {
    res.status(401).json({ error: 'UNAUTHORIZED' });
    return;
  }
  const raw = (req.body as { controllerKeyId?: unknown } | undefined)?.controllerKeyId;
  if (typeof raw !== 'string' || raw.trim().length === 0 || !mongoose.isValidObjectId(raw.trim())) {
    res.status(400).json({ error: 'INVALID_CONTROLLER_KEY_ID' });
    return;
  }
  const keyId = raw.trim();
  const controllers = (await Controller.find({ keyId }).select('_id').lean()) as Array<{ _id: unknown }>;
  const ids = controllers.map((row) => String(row._id));
  await harnessSpecsSyncService.invalidateWarmCapabilities(ids);
  res.status(200).json({ ok: true });
});
