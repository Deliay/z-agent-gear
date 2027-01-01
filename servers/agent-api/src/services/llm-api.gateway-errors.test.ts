import { describe, it, expect, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LLMAPIService } from './llm-api.js';
import { classifyModelError, extractGatewayErrorInfo } from './bot/model-error-classifier.js';

let server: Server | null = null;
let baseUrl = '';
let responseStatus = 404;
let responseBody: Record<string, unknown> = {};

async function startServer(): Promise<void> {
  server = createServer((req, res) => {
    req.resume();
    res.writeHead(responseStatus, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(responseBody));
  });
  await new Promise<void>((resolve) => {
    server!.listen(0, '127.0.0.1', () => resolve());
  });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
}

afterAll(async () => {
  await new Promise<void>((resolve) => server?.close(() => resolve()));
});

describe('llm-api OpenAI SDK 真实错误形状', () => {
  it('surfaces status + error.code for 404 model_not_found and 400 model_not_priced', async () => {
    if (!server) await startServer();
    const service = new LLMAPIService();
    responseStatus = 404;
    responseBody = {
      error: { type: 'invalid_request_error', code: 'model_not_found', message: '模型不存在' },
    };
    let err404: unknown;
    try {
      for await (const _ of service.streamChatCompletion({
        baseUrl,
        apiKey: 'sk-test',
        model: 'missing',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        // no-op
      }
    } catch (err) {
      err404 = err;
    }
    expect(extractGatewayErrorInfo(err404)).toMatchObject({ status: 404, gatewayCode: 'model_not_found' });
    expect(classifyModelError(err404)).toMatchObject({ code: 'MODEL_NOT_FOUND' });

    responseStatus = 400;
    responseBody = {
      error: { type: 'invalid_request_error', code: 'model_not_priced', message: '模型未定价' },
    };
    let err400: unknown;
    try {
      for await (const _ of service.streamChatCompletion({
        baseUrl,
        apiKey: 'sk-test',
        model: 'unpriced',
        messages: [{ role: 'user', content: 'hi' }],
      })) {
        // no-op
      }
    } catch (err) {
      err400 = err;
    }
    expect(extractGatewayErrorInfo(err400)).toMatchObject({ status: 400, gatewayCode: 'model_not_priced' });
    expect(classifyModelError(err400)).toMatchObject({ code: 'MODEL_NOT_PRICED' });
  });
});
