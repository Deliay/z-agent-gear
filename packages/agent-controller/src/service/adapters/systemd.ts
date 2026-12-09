import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { userInfo } from 'node:os';
import { execFileRunner } from '../runner.js';
import { ensureRuntimeDirs, resolvePaths, type RuntimePaths } from '../paths.js';
import { ServiceError } from '../errors.js';
import { buildSystemdUnit, SYSTEMD_UNIT_NAME } from '../templates/systemd-unit.js';
import type { CommandResult, CommandRunner, ServiceAdapter, TemplateInput } from '../types.js';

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

function ensureOk(result: CommandResult, code: 'SERVICE_INSTALL_FAILED' | 'SERVICE_START_FAILED', action: string): void {
  if (result.code === 0) return;
  throw new ServiceError(
    code,
    `systemctl ${action} failed (exit ${result.code}): ${(result.stderr || result.stdout).trim()}`,
    'Check systemd user session availability ("systemctl --user status"), then retry.',
  );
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
      ensureRuntimeDirs(paths);
      mkdirSync(dirname(unitPath), { recursive: true });
      writeFileSync(unitPath, buildSystemdUnit(input), { encoding: 'utf-8', mode: 0o600 });
      ensureOk(await runner('systemctl', ['--user', 'daemon-reload']), 'SERVICE_INSTALL_FAILED', 'daemon-reload');
      // 仅 enable（注册开机自启）；是否立即启动由 start()/--no-start 决定。
      ensureOk(
        await runner('systemctl', ['--user', 'enable', SYSTEMD_UNIT_NAME]),
        'SERVICE_INSTALL_FAILED',
        'enable',
      );
    },

    async unregister(): Promise<void> {
      const disable = await runner('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT_NAME]);
      if (
        disable.code !== 0 &&
        existsSync(unitPath) &&
        !/not loaded|does not exist|not found|no such/i.test(disable.stderr + disable.stdout)
      ) {
        throw new ServiceError(
          'SERVICE_INSTALL_FAILED',
          `systemctl disable failed (exit ${disable.code}): ${(disable.stderr || disable.stdout).trim()}`,
          'Resolve the systemd error (or run "systemctl --user disable --now agent-gear.service" manually), then retry uninstall.',
        );
      }
      if (existsSync(unitPath)) unlinkSync(unitPath);
      await runner('systemctl', ['--user', 'daemon-reload']);
    },

    async start(): Promise<void> {
      ensureOk(await runner('systemctl', ['--user', 'start', SYSTEMD_UNIT_NAME]), 'SERVICE_START_FAILED', 'start');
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
