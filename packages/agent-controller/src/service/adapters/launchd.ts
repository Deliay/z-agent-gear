import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileRunner } from '../runner.js';
import { resolvePaths, type RuntimePaths } from '../paths.js';
import { ServiceError } from '../errors.js';
import { buildLaunchdPlist, LAUNCHD_LABEL, LAUNCHD_PLIST_NAME } from '../templates/launchd-plist.js';
import type { CommandRunner, ServiceAdapter, TemplateInput } from '../types.js';

export interface LaunchdAdapterOptions {
  runner?: CommandRunner;
  paths?: RuntimePaths;
  plistPath?: string;
  uid?: number;
}

export function createLaunchdAdapter(options: LaunchdAdapterOptions = {}): ServiceAdapter {
  const runner = options.runner ?? execFileRunner;
  const paths = options.paths ?? resolvePaths();
  const plistPath = options.plistPath ?? join(paths.home, 'Library', 'LaunchAgents', LAUNCHD_PLIST_NAME);
  const uid = options.uid ?? (typeof process.getuid === 'function' ? process.getuid() : 501);
  const domain = `gui/${uid}/${LAUNCHD_LABEL}`;

  return {
    kind: 'launchd',

    async isInstalled(): Promise<boolean> {
      return existsSync(plistPath);
    },

    async isRunning(): Promise<boolean> {
      const result = await runner('launchctl', ['print', domain]);
      return result.code === 0;
    },

    async register(input: TemplateInput): Promise<void> {
      mkdirSync(dirname(plistPath), { recursive: true });
      writeFileSync(plistPath, buildLaunchdPlist(input), { encoding: 'utf-8', mode: 0o600 });
      // 幂等替换：先 bootout（未加载时忽略失败）。
      // 不在此 bootstrap：立即启动由 start() 负责（--no-start 仅注册）。
      await runner('launchctl', ['bootout', domain]);
    },

    async unregister(): Promise<void> {
      const bootout = await runner('launchctl', ['bootout', domain]);
      if (
        bootout.code !== 0 &&
        existsSync(plistPath) &&
        !/no such|not found|not bootstrapped|already|service not loaded/i.test(bootout.stderr + bootout.stdout)
      ) {
        throw new ServiceError(
          'SERVICE_INSTALL_FAILED',
          `launchctl bootout failed (exit ${bootout.code}): ${(bootout.stderr || bootout.stdout).trim()}`,
          'Remove the LaunchAgent manually (launchctl bootout gui/<uid>/com.zeroash.agent-gear) and retry.',
        );
      }
      if (existsSync(plistPath)) unlinkSync(plistPath);
    },

    async start(): Promise<void> {
      const bootstrap = await runner('launchctl', ['bootstrap', `gui/${uid}`, plistPath]);
      // 已加载时 bootstrap 返回非 0（service already loaded）：继续 kickstart 幂等重启。
      if (bootstrap.code !== 0 && !/already loaded|service already loaded|37/i.test(bootstrap.stderr + bootstrap.stdout)) {
        throw new ServiceError(
          'SERVICE_START_FAILED',
          `launchctl bootstrap failed (exit ${bootstrap.code}): ${(bootstrap.stderr || bootstrap.stdout).trim()}`,
          'Check LaunchAgent plist and user session, then retry.',
        );
      }
      const kickstart = await runner('launchctl', ['kickstart', '-k', domain]);
      if (kickstart.code !== 0) {
        throw new ServiceError(
          'SERVICE_START_FAILED',
          `launchctl kickstart failed (exit ${kickstart.code}): ${(kickstart.stderr || kickstart.stdout).trim()}`,
          'Check LaunchAgent plist and user session, then retry.',
        );
      }
    },

    async stop(): Promise<void> {
      await runner('launchctl', ['kill', 'SIGTERM', domain]);
    },
  };
}
