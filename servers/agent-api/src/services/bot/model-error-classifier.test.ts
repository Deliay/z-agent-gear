import { describe, it, expect } from 'vitest';
import { InsufficientBalanceError } from '../billing-client.js';
import { ModelResolutionError } from './model-resolution-error.js';
import { classifyModelError, extractGatewayErrorInfo } from './model-error-classifier.js';

function apiError(input: { status?: number; code?: string; message?: string; nested?: boolean }) {
  const err: Record<string, unknown> = { name: 'APIError', status: input.status };
  if (input.nested) err.error = { code: input.code };
  else err.code = input.code;
  if (input.message) err.message = input.message;
  return err;
}

describe('ModelErrorClassifier', () => {
  it('extracts status and structured code from OpenAI SDK style errors', () => {
    expect(extractGatewayErrorInfo(apiError({ status: 404, code: 'model_not_found' }))).toEqual({
      status: 404,
      gatewayCode: 'model_not_found',
    });
    expect(extractGatewayErrorInfo({ statusCode: 400, error: { code: 'model_not_priced' } })).toEqual({
      status: 400,
      gatewayCode: 'model_not_priced',
    });
    expect(extractGatewayErrorInfo({ response: { status: 502 }, body: { error: { code: 'upstream_error' } } })).toEqual({
      status: 502,
      gatewayCode: 'upstream_error',
    });
  });

  it('classifies 404 model_not_found and 400 model_not_priced', () => {
    expect(classifyModelError(apiError({ status: 404, code: 'model_not_found' }))).toMatchObject({
      code: 'MODEL_NOT_FOUND',
      httpStatus: 404,
      gatewayCode: 'model_not_found',
      severity: 'warn',
    });
    expect(classifyModelError(apiError({ status: 400, code: 'model_not_priced', nested: true }))).toMatchObject({
      code: 'MODEL_NOT_PRICED',
      httpStatus: 400,
      gatewayCode: 'model_not_priced',
      severity: 'warn',
    });
  });

  it('classifies 402 and InsufficientBalanceError as INSUFFICIENT_BALANCE', () => {
    expect(classifyModelError(apiError({ status: 402 }))).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      httpStatus: 402,
      severity: 'warn',
    });
    expect(classifyModelError(new InsufficientBalanceError(0))).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      severity: 'warn',
    });
  });

  it('passes through ModelResolutionError code', () => {
    expect(classifyModelError(new ModelResolutionError('MODEL_NOT_FOUND'))).toMatchObject({
      code: 'MODEL_NOT_FOUND',
      severity: 'warn',
    });
    expect(classifyModelError(new ModelResolutionError('MODEL_NOT_PRICED'))).toMatchObject({
      code: 'MODEL_NOT_PRICED',
      severity: 'warn',
    });
    expect(classifyModelError(new ModelResolutionError('MODEL_UNAVAILABLE'))).toMatchObject({
      code: 'MODEL_UNAVAILABLE',
      severity: 'error',
    });
  });

  it('falls back to MODEL_UNAVAILABLE for 429/5xx/unknown and never parses localized message', () => {
    expect(classifyModelError(apiError({ status: 429, code: 'rate_limit_exceeded' }))).toMatchObject({
      code: 'MODEL_UNAVAILABLE',
      httpStatus: 429,
      severity: 'warn',
    });
    expect(classifyModelError(apiError({ status: 502, code: 'upstream_error' }))).toMatchObject({
      code: 'MODEL_UNAVAILABLE',
      severity: 'error',
    });
    expect(
      classifyModelError(apiError({ status: 404, message: 'model_not_found 模型不存在' })),
    ).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(classifyModelError(new Error('模型未定价 model_not_priced'))).toMatchObject({
      code: 'MODEL_UNAVAILABLE',
    });
  });
});
