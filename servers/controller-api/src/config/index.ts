import dotenv from 'dotenv';

dotenv.config();

function toPositiveIntStrict(value: string | undefined, envName: string, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${envName}: expected a positive integer, got "${value}"`);
  }
  return parsed;
}

export const config = {
  port: parseInt(process.env.PORT || '4001', 10),
  mongodbUri: process.env.MONGODB_URI || process.env.MONGODB_CONNECTION_STRING || 'mongodb://localhost:27017/agent-gear',
  redisUri: process.env.REDIS_URI || process.env.REDIS_CONNECTION_STRING || 'redis://localhost:6379',
  nodeEnv: process.env.NODE_ENV || 'development',
  // 端口网关 WS 并发上限与 HTTP 响应体上限（Issue #891）
  gatewayWsMaxPerController: toPositiveIntStrict(
    process.env.GATEWAY_WS_MAX_PER_CONTROLLER,
    'GATEWAY_WS_MAX_PER_CONTROLLER',
    16,
  ),
  gatewayMaxResponseBytes: toPositiveIntStrict(
    process.env.GATEWAY_MAX_RESPONSE_BYTES,
    'GATEWAY_MAX_RESPONSE_BYTES',
    20 * 1024 * 1024,
  ),
  ptyBindTtlSeconds: toPositiveIntStrict(
    process.env.PTY_BIND_TTL_SECONDS,
    'PTY_BIND_TTL_SECONDS',
    86400,
  ),
  harnessSpecsResultTtlSeconds: toPositiveIntStrict(
    process.env.HARNESS_SPECS_RESULT_TTL_SECONDS,
    'HARNESS_SPECS_RESULT_TTL_SECONDS',
    60,
  ),
  harnessSpecsSyncTimeoutMs: toPositiveIntStrict(
    process.env.HARNESS_SPECS_SYNC_TIMEOUT_MS,
    'HARNESS_SPECS_SYNC_TIMEOUT_MS',
    60000,
  ),
};
