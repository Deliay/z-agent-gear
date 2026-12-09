import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { execFileRunner } from '../runner.js';
import { resolvePaths, type RuntimePaths } from '../paths.js';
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
      // 幂等替换：先 bootout（忽略失败），再 bootstrap。
      await runner('launchctl', ['bootout', domain]);
      await runner('launchctl', ['bootstrap', `gui/${uid}`, plistPath]);
    },

    async unregister(): Promise<void> {
      await runner('launchctl', ['bootout', domain]);
      if (existsSync(plistPath)) unlinkSync(plistPath);
    },

    async start(): Promise<void> {
      await runner('launchctl', ['kickstart', '-k', domain]);
    },

    async stop(): Promise<void> {
      await runner('launchctl', ['kill', 'SIGTERM', domain]);
    },
  };
}
