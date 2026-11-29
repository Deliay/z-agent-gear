import { createRequire } from 'node:module';

/**
 * agent-gear 版本号唯一事实源：直接读取本包 `package.json`。
 *
 * 供 ACP `clientInfo.version`（bridge / sync-bridge）、register 上报与升级链路共用，
 * 禁止在其他位置硬编码版本字面量（历史问题：`1.1.5` / `1.0.0` 与包版本漂移）。
 */
const { version: CONTROLLER_VERSION } = createRequire(import.meta.url)('../package.json') as {
  version: string;
};

export { CONTROLLER_VERSION };
