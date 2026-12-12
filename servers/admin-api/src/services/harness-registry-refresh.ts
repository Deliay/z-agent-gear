import { config } from '../config/index.js';
import { logger as rootLogger } from '../observability/logger.js';

const logger = rootLogger.child({ component: 'harness-registry' });

/** 通知 agent-api 收敛 Harness 运行规格（超出即视为失败，仅告警不影响调用方）。 */
const NOTIFY_TIMEOUT_MS = 5_000;

/**
 * Harness 定义（工作负载）变更后通知 agent-api 收敛在线容器的运行规格
 * （`POST /internal/harness-registry/refresh`，agent-api 再转发 cloud-controller）。
 *
 * - 未配置 `AGENT_API_URL` / `INTERNAL_API_TOKEN` → `warn` 并返回（本地开发/单服务场景）；
 * - **fire-and-forget**：内部吞掉所有错误（非 2xx、超时、网络异常）仅 `warn`，绝不抛给调用方，
 *   保证 GraphQL mutation 的成功语义不被刷新链路阻塞或翻转；
 * - `harnessKey` 缺省表示刷新全部 Harness。
 */
export async function notifyHarnessRegistryChanged(harnessKey?: string): Promise<void> {
  if (!config.agentApiUrl || !config.internalApiToken) {
    logger.warn(
      {
        hasAgentApiUrl: Boolean(config.agentApiUrl),
        hasInternalApiToken: Boolean(config.internalApiToken),
      },
      'harness registry refresh skipped: agent-api not configured',
    );
    return;
  }

  try {
    const response = await fetch(`${config.agentApiUrl}/internal/harness-registry/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.internalApiToken}`,
      },
      body: JSON.stringify(harnessKey ? { harnessKey } : {}),
      signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger.warn(
        { status: response.status, harnessKey: harnessKey ?? null },
        'harness registry refresh rejected',
      );
    }
  } catch (err) {
    logger.warn({ err, harnessKey: harnessKey ?? null }, 'harness registry refresh failed');
  }
}
