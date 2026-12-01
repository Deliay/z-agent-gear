import { WorkgroupError } from './errors.js';
import type { WorkgroupToolDefinition } from './platform-servers.js';

/** 平台 MCP 三组共用的 JSON-RPC 处理骨架（工具级错误 → isError 结果） */
export interface WorkgroupJsonRpcRequest {
  method?: string;
  params?: { name?: string; arguments?: Record<string, unknown> };
}

export interface WorkgroupMcpOutcome {
  result?: unknown;
  error?: { code: string; message: string };
}

function errorContent(err: WorkgroupError) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ code: err.code, message: err.message, ...(err.details ?? {}) }),
      },
    ],
    isError: true,
  };
}

/**
 * 统一处理 initialize / tools/list / tools/call。
 * - 未知工具 → `UNKNOWN_TOOL` isError（LLM 可读）；
 * - 非 WorkgroupError 异常 → JSON-RPC `INTERNAL_ERROR`（不泄露堆栈）。
 */
export async function handleWorkgroupMcpRequest(
  serverName: string,
  definitions: WorkgroupToolDefinition[],
  request: WorkgroupJsonRpcRequest,
  call: (name: string, args: Record<string, unknown>) => Promise<unknown>,
): Promise<WorkgroupMcpOutcome> {
  switch (request.method) {
    case 'initialize':
      return {
        result: {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {} },
          serverInfo: { name: serverName, version: '1.0.0' },
        },
      };
    case 'notifications/initialized':
    case 'notifications/cancelled':
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return { result: { tools: definitions } };
    case 'tools/call': {
      const toolName = request.params?.name;
      if (!toolName) {
        return { error: { code: 'INVALID_PARAMS', message: 'tools/call 缺少 params.name' } };
      }
      if (!definitions.some((tool) => tool.name === toolName)) {
        return {
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  code: 'UNKNOWN_TOOL',
                  message: `未知工具「${toolName}」。可用工具：${definitions
                    .map((tool) => tool.name)
                    .join('、')}。`,
                }),
              },
            ],
            isError: true,
          },
        };
      }
      try {
        const output = await call(toolName, request.params?.arguments ?? {});
        return { result: { content: [{ type: 'text', text: JSON.stringify(output) }] } };
      } catch (err) {
        if (err instanceof WorkgroupError) {
          return { result: errorContent(err) };
        }
        return {
          error: {
            code: 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : String(err),
          },
        };
      }
    }
    default:
      return { error: { code: 'METHOD_NOT_FOUND', message: `不支持的方法：${request.method}` } };
  }
}

/** 必填字符串参数校验（空串/非字符串 → INVALID_PARAMS） */
export function requireStringParam(
  args: Record<string, unknown>,
  name: string,
  hint?: string,
): string {
  const value = args[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new WorkgroupError(
      'INVALID_PARAMS',
      `${name} 必填且必须为非空字符串${hint ? `。${hint}` : ''}`,
    );
  }
  return value;
}
