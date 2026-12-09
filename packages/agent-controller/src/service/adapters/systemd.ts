import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userInfo } from 'node:os';
import { execFileRunner } from '../runner.js';
import { ensureRuntimeDirs, resolvePaths, type RuntimePaths } from '../paths.js';
import { buildSystemdUnit, SYSTEMD_UNIT_NAME } from '../templates/systemd-unit.js';
import type { CommandRunner, ServiceAdapter, TemplateInput } from '../types.js';

export interface SystemdAdapterOptions {
  runner?: CommandRunner;
  paths?: RuntimePaths;
  unitPath?: string;
  user?: string;
}

export interface SystemdAdapter extends ServiceAdapter {
  /** linger 未开启时返回可行动提示，否则 null。 */
  lingerHint(): Promise<string | null>;
}

export function createSystemdAdapter(options: SystemdAdapterOptions = {}): SystemdAdapter {
  const runner = options.runner ?? execFileRunner;
  const paths = options.paths ?? resolvePaths();
  const unitPath = options.unitPath ?? join(paths.home, '.config', 'systemd', 'user', SYSTEMD_UNIT_NAME);
  const user = options.user ?? userInfo().username;

  return {
    kind: 'systemd',

    async isInstalled(): Promise<boolean> {
      return existsSync(unitPath);
    },

    async isRunning(): Promise<boolean> {
      const result = await runner('systemctl', ['--user', 'is-active', SYSTEMD_UNIT_NAME]);
      return result.code === 0 && result.stdout.trim() === 'active';
    },

    async register(input: TemplateInput): Promise<void> {
      mkdirSync(dirname(unitPath), { recursive: true });
      writeFileSync(unitPath, buildSystemdUnit(input), { encoding: 'utf-8', mode: 0o600 });
      await runner('systemctl', ['--user', 'daemon-reload']);
      await runner('systemctl', ['--user', 'enable', '--now', SYSTEMD_UNIT_NAME]);
    },

    async unregister(): Promise<void> {
      await runner('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT_NAME]);
      if (existsSync(unitPath)) unlinkSync(unitPath);
      await runner('systemctl', ['--user', 'daemon-reload']);
    },

    async start(): Promise<void> {
      await runner('systemctl', ['--user', 'start', SYSTEMD_UNIT_NAME]);
    },

    async stop(): Promise<void> {
      await runner('systemctl', ['--user', 'stop', SYSTEMD_UNIT_NAME]);
    },

    async lingerHint(): Promise<string | null> {
      try {
        const result = await runner('loginctl', ['show-user', user, '--property=Linger']);
        if (result.code === 0 && /Linger=no/i.test(result.stdout)) {
          return `提示：当前用户未开启 linger，注销后守护进程可能被终止。可执行 "loginctl enable-linger ${user}" 开启登出保活。`;
        }
      } catch {
        // loginctl 不可用时静默（不阻断安装）
      }
      return null;
    },
  };
}

/** 确保运行时目录（install 编排调用，避免 adapter 内部重复创建）。 */
export function prepareSystemdDirs(paths: RuntimePaths = resolvePaths()): void {
  ensureRuntimeDirs(paths);
}
