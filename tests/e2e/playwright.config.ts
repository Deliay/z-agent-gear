import { defineConfig } from '@playwright/test';

/**
 * 必须强制串行（workers=1）的 spec 清单（共 22 个）：
 * - 全部 12 个 `admin-*.spec.ts`：共用管理员凭据、轮换管理员密码或修改全局后台资源；
 * - `auth-oauth.spec.ts` / `auth-oidc-binding.spec.ts`：绑定固定 mock OIDC/GitHub 端口并修改全局 OAuth 配置；
 * - `cloud-host.spec.ts`：创建/删除全局云电脑规格（`adminCreateCloudSpec`/`adminDeleteCloudSpec`）；
 * - `model-config-sync.spec.ts` / `settings-llm.spec.ts`：修改全局模型供应商与系统模型；
 * - `observability.spec.ts`：改写管理员密码并检索共享服务日志；
 * - `session-capabilities.spec.ts`：向共享 `models` 集合写入 `scope: 'global'` 记录；
 * - `session-terminal-takeover.spec.ts` / `session-pty-cli.spec.ts`：修改管理员全局 Harness 配置/工作负载定义（原生 TUI 双轨 L4 黄金路径）；
 * - `settings-cloud-host-upgrade.spec.ts`：改写全局 Redis 键 `agent-gear:latest-version`。
 *
 * 其余所有 `src/*.spec.ts`（43 个）均按随机用户/租户隔离，归入 `isolated` project 并行执行。
 */
export const SERIAL_SPECS = [
  'admin-auth-oauth.spec.ts',
  'admin-auth.spec.ts',
  'admin-base-image.spec.ts',
  'admin-billing.spec.ts',
  'admin-cloud-container.spec.ts',
  'admin-cloud-host-spec.spec.ts',
  'admin-cloud-workload.spec.ts',
  'admin-harness-config.spec.ts',
  'admin-model-config.spec.ts',
  'admin-team-tenant.spec.ts',
  'admin-tenant.spec.ts',
  'admin-ui-shell.spec.ts',
  'auth-oauth.spec.ts',
  'auth-oidc-binding.spec.ts',
  'cloud-host.spec.ts',
  'model-config-sync.spec.ts',
  'observability.spec.ts',
  'session-capabilities.spec.ts',
  'session-pty-cli.spec.ts',
  'session-terminal-takeover.spec.ts',
  'settings-cloud-host-upgrade.spec.ts',
  'settings-llm.spec.ts',
] as const;

const SERIAL_PATTERNS = SERIAL_SPECS.map((file) => `**/${file}`);

function resolveWorkers(): number {
  if (process.env.E2E_WORKERS) {
    const parsed = Number(process.env.E2E_WORKERS);
    if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed);
  }
  // Playwright 单次运行只有一个全局 workers：
  // 仅当明确只跑 `isolated` project 时启用多 worker 并行，其余情况（包括直接执行
  // `playwright test` 或 `serial` project）默认 workers=1，防止串行用例并发污染。
  const argv = process.argv;
  const projectFlags: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--project=')) {
      projectFlags.push(argv[i].slice('--project='.length));
    } else if (argv[i] === '--project' && argv[i + 1]) {
      projectFlags.push(argv[i + 1]);
    }
  }
  const isolatedOnly = projectFlags.length > 0 && projectFlags.every((p) => p === 'isolated');
  return isolatedOnly ? 4 : 1;
}

export default defineConfig({
  testDir: './src',
  timeout: 30000,
  globalSetup: './src/global-setup.ts',
  // 文件级并行（单文件内用例按序执行，保护文件内 beforeAll/状态依赖）；
  // 通过 isolated（多 worker）与 serial（--workers=1）拆分实现安全提速。
  fullyParallel: false,
  workers: resolveWorkers(),

  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:35273',
    headless: true,
    viewport: { width: 1280, height: 720 },
    actionTimeout: 10000,
  },

  projects: [
    {
      name: 'isolated',
      testMatch: /.*\.spec\.ts/,
      testIgnore: SERIAL_PATTERNS,
      fullyParallel: false,
    },
    {
      name: 'serial',
      testMatch: SERIAL_PATTERNS,
      fullyParallel: false,
    },
  ],

  webServer: [],
});
