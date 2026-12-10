import type { Plugin } from 'graphql-yoga';

/**
 * `createPersonalAccessToken` 响应 `Cache-Control: no-store` 插件（D24 / 返工阻塞 1）。
 *
 * 判定依据是**解析后的 query 文本**是否包含 `createPersonalAccessToken`，而不是
 * `operationName`：匿名 mutation、任意自定义 operationName、字段别名都能命中。
 * 只做字符串判断，不记录 / 不输出 query 内容。
 *
 * 请求级 `WeakMap<Request, boolean>` 标记；`onResultProcess` 命中时包装结果处理器，
 * 在响应头补 `cache-control: no-store`。
 */
export function usePatNoStore(): Plugin {
  const flagged = new WeakMap<Request, boolean>();
  return {
    onParams({ request, params }) {
      const entries = Array.isArray(params) ? params : [params];
      const hit = entries.some(
        (entry) => typeof entry?.query === 'string' && entry.query.includes('createPersonalAccessToken'),
      );
      if (hit) flagged.set(request, true);
    },
    onResultProcess({ request, resultProcessor, setResultProcessor }) {
      if (!flagged.get(request)) return;
      flagged.delete(request);
      const processor =
        resultProcessor ??
        ((result, fetchAPI) => fetchAPI.Response.json(result as never));
      setResultProcessor(async (result, fetchAPI, acceptedMediaType) => {
        const response = await processor(result, fetchAPI, acceptedMediaType);
        response.headers.set('cache-control', 'no-store');
        return response;
      }, 'application/json');
    },
  };
}
