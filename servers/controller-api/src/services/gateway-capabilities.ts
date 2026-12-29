export interface GatewayCapabilities {
  concurrentHttp: boolean;
  wsProxy: boolean;
}

/**
 * 连接级端口网关能力白名单归一化（Issue #891 / 提案 §3.3 #1）。
 * 不可信 register 载荷：布尔严格 === true，缺失/非法/旧版一律双 false。
 */
export function normalizeGatewayCapabilities(raw: unknown): GatewayCapabilities {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { concurrentHttp: false, wsProxy: false };
  }
  const record = raw as Record<string, unknown>;
  return {
    concurrentHttp: record.concurrentHttp === true,
    wsProxy: record.wsProxy === true,
  };
}
