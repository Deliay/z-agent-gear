import { defineConfig } from 'vitest/config';

/**
 * API-CLI 集成测试独立组（#727 控制器守护进程管理与 SSH 远程一键引导）。
 *
 * - 仅收集 `agent-gear-*.test.ts`（controller-api 目录下）；
 * - `fileParallelism:false`：共享 fake bin / 临时 HOME / 进程状态，必须串行；
 * - 健康校验与 SSH 阶段耗时较长，`testTimeout` 提升至 120s。
 *
 * 运行：
 *   API_URL=http://localhost:10001/graphql \
 *   CONTROLLER_API_URL=http://localhost:35273 \
 *   INTERNAL_API_TOKEN=<token> \
 *   pnpm --dir tests/api run test:cli
 */
export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: [],
    testTimeout: 120_000,
    hookTimeout: 60_000,
    fileParallelism: false,
    include: ['src/**/agent-gear-*.test.ts'],
  },
});
