import { InsufficientBalanceError } from '../billing-client.js';
import { ModelResolutionError, type ModelResolutionErrorCode } from './model-resolution-error.js';

export type ModelErrorCode = ModelResolutionErrorCode | 'INSUFFICIENT_BALANCE';

export interface GatewayErrorInfo {
  status?: number;
  gatewayCode?: string;
}

export interface ModelErrorClassification extends GatewayErrorInfo {
  code: ModelErrorCode;
  httpStatus?: number;
  /** 日志分级：4xx 模型/余额错误 warn，未知/5xx error。 */
  severity: 'warn' | 'error';
}

function readStatus(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{3}$/.test(value)) return Number(value);
  return undefined;
}

function readCode(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/**
 * 仅从结构化字段读取网关 status 与 error.code，不解析本地化 message 文本。
 * 支持 OpenAI SDK APIError 常见形态：
 * - err.status / err.statusCode / err.response.status
 * - err.error.code / err.code / err.body.error.code / err.response.data.error.code
 */
export function extractGatewayErrorInfo(err: unknown): GatewayErrorInfo {
  const record = asRecord(err);
  if (!record) return {};

  const response = asRecord(record.response);
  const status =
    readStatus(record.status) ??
    readStatus(record.statusCode) ??
    readStatus(response?.status);

  const error = asRecord(record.error);
  const body = asRecord(record.body);
  const bodyError = asRecord(body?.error);
  const responseData = asRecord(response?.data);
  const responseDataError = asRecord(responseData?.error);
  const cause = asRecord(record.cause);

  const gatewayCode =
    readCode(error?.code) ??
    readCode(record.code) ??
    readCode(bodyError?.code) ??
    readCode(responseDataError?.code) ??
    readCode(asRecord(cause?.error)?.code);

  return {
    ...(status !== undefined ? { status } : {}),
    ...(gatewayCode !== undefined ? { gatewayCode } : {}),
  };
}

export function classifyModelError(err: unknown): ModelErrorClassification {
  if (err instanceof ModelResolutionError) {
    const code = err.code;
    return {
      code,
      severity: code === 'MODEL_UNAVAILABLE' ? 'error' : 'warn',
    };
  }

  const { status, gatewayCode } = extractGatewayErrorInfo(err);
  if (err instanceof InsufficientBalanceError || status === 402) {
    return {
      code: 'INSUFFICIENT_BALANCE',
      ...(status !== undefined ? { httpStatus: status } : {}),
      ...(gatewayCode !== undefined ? { gatewayCode } : {}),
      severity: 'warn',
    };
  }
  if (status === 404 && gatewayCode === 'model_not_found') {
    return {
      code: 'MODEL_NOT_FOUND',
      httpStatus: status,
      gatewayCode,
      severity: 'warn',
    };
  }
  if (status === 400 && gatewayCode === 'model_not_priced') {
    return {
      code: 'MODEL_NOT_PRICED',
      httpStatus: status,
      gatewayCode,
      severity: 'warn',
    };
  }
  const isClientError = status !== undefined && status >= 400 && status < 500;
  return {
    code: 'MODEL_UNAVAILABLE',
    ...(status !== undefined ? { httpStatus: status } : {}),
    ...(gatewayCode !== undefined ? { gatewayCode } : {}),
    severity: isClientError ? 'warn' : 'error',
  };
}