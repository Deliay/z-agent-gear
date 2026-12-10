import { describe, it, expect } from 'vitest';
import { usePatNoStore } from './pat-no-store.js';

function makeRequest(query: string): Request {
  return new Request('http://localhost/graphql', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query }),
  });
}

function runPlugin(query: string) {
  const plugin = usePatNoStore();
  const request = makeRequest(query);
  plugin.onParams?.({
    request,
    params: { query },
    setParams: () => undefined,
  } as never);
  let processor:
    | ((result: unknown, fetchAPI: unknown, acceptedMediaType: string) => Promise<Response>)
    | undefined;
  plugin.onResultProcess?.({
    request,
    result: {},
    setResult: () => undefined,
    acceptableMediaTypes: ['application/json'],
    setResultProcessor: ((next: never) => {
      processor = next as never;
    }) as never,
    serverContext: {},
  } as never);
  return { processor, request };
}

describe('T-GQLPAT3 usePatNoStore（D24 / 返工阻塞 1）', () => {
  it('匿名 mutation 命中 query 文本 → cache-control: no-store', async () => {
    const { processor } = runPlugin('mutation { createPersonalAccessToken(input:{}) { rawToken } }');
    expect(processor).toBeDefined();
    const response = await processor!({ data: {} }, { Response }, 'application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('自定义 operationName 同样命中（不按 operationName 判定）', async () => {
    const { processor } = runPlugin(
      'mutation CreatePat { createPersonalAccessToken(input:{}) { rawToken } }',
    );
    const response = await processor!({ data: {} }, { Response }, 'application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('字段别名同样命中（不按字段名判定）', async () => {
    const { processor } = runPlugin(
      'mutation { x: createPersonalAccessToken(input:{}) { rawToken } }',
    );
    const response = await processor!({ data: {} }, { Response }, 'application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('普通查询不设置 no-store', () => {
    const { processor } = runPlugin('query { personalAccessTokens { id } }');
    expect(processor).toBeUndefined();
  });

  it('批量请求（params 数组）任一含 mutation 即 no-store', () => {
    const plugin = usePatNoStore();
    const request = makeRequest('batch');
    plugin.onParams?.({
      request,
      params: [
        { query: 'query { personalAccessTokens { id } }' },
        { query: 'mutation { createPersonalAccessToken(input:{}) { rawToken } }' },
      ],
      setParams: () => undefined,
    } as never);
    let processor: ((result: unknown, fetchAPI: unknown, acceptedMediaType: string) => Promise<Response>) | undefined;
    plugin.onResultProcess?.({
      request,
      result: [],
      setResult: () => undefined,
      acceptableMediaTypes: ['application/json'],
      setResultProcessor: ((next: never) => {
        processor = next as never;
      }) as never,
      serverContext: {},
    } as never);
    expect(processor).toBeDefined();
  });
});
