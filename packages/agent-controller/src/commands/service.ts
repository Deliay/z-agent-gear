import type { Command } from 'commander';
import {
  runServiceInstall,
  runServiceLogs,
  runServiceStatus,
  runServiceUninstall,
  type InstallOptions,
  type LogsOptions,
  type StatusOptions,
  type UninstallOptions,
} from '../service/install.js';
import { USAGE_ERROR_EXIT_CODE } from '../service/errors.js';

export interface RegisterServiceCommandsDeps {
  runInstall?: (options: InstallOptions) => Promise<number>;
  runUninstall?: (options: UninstallOptions) => Promise<number>;
  runStatus?: (options: StatusOptions) => Promise<number>;
  runLogs?: (options: LogsOptions) => Promise<number>;
  /** 读取 stdin（`--key-stdin`）；测试可注入 */
  readStdin?: () => Promise<string>;
}

/** 一次性读取 stdin；读后即用，不打印。 */
export async function readKeyFromStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8').trim();
}

/**
 * 注册 `agent-gear service` 命令族（契约 `contracts/agent-gear-cli.md` §2）。
 *
 * 参数互斥（`--key` 与 `--key-stdin`）在命令层拦截：用法错误退出 1、零副作用。
 */
export function registerServiceCommands(program: Command, deps: RegisterServiceCommandsDeps = {}): Command {
  const runInstall = deps.runInstall ?? runServiceInstall;
  const runUninstall = deps.runUninstall ?? runServiceUninstall;
  const runStatus = deps.runStatus ?? runServiceStatus;
  const runLogs = deps.runLogs ?? runServiceLogs;
  const readStdin = deps.readStdin ?? readKeyFromStdin;

  const service = program
    .command('service')
    .description('Manage the agent-gear daemon (install / uninstall / status / logs)');

  service
    .command('install')
    .description('Install and register the agent-gear daemon, then verify it comes online')
    .option('-s, --server <url>', 'Server endpoint URL')
    .option('-k, --key <key>', 'Controller key (one-shot local install)')
    .option('--key-stdin', 'Read the controller key from stdin (scripting/remote)')
    .option('-n, --name <name>', 'Controller name (persisted to config)')
    .option('--no-start', 'Register only; do not start the daemon')
    .action(async (options: {
      server?: string;
      key?: string;
      keyStdin?: boolean;
      name?: string;
      start?: boolean;
    }) => {
      if (options.key && options.keyStdin) {
        process.stderr.write('用法错误：--key 与 --key-stdin 只能二选一。\n');
        process.exit(USAGE_ERROR_EXIT_CODE);
        return;
      }
      const key = options.keyStdin ? await readStdin() : options.key;
      const code = await runInstall({
        ...(options.server ? { server: options.server } : {}),
        ...(key ? { key } : {}),
        ...(options.name ? { name: options.name } : {}),
        noStart: options.start === false,
      });
      process.exit(code);
    });

  service
    .command('uninstall')
    .description('Stop the daemon process tree and remove its registration (config kept)')
    .action(async () => {
      const code = await runUninstall({});
      process.exit(code);
    });

  service
    .command('status')
    .description('Show daemon installation/running state, PID and last connection')
    .action(async () => {
      const code = await runStatus({});
      process.exit(code);
    });

  service
    .command('logs')
    .description('Show daemon logs (use -f to follow)')
    .option('-f, --follow', 'Follow log output')
    .action(async (options: { follow?: boolean }) => {
      const code = await runLogs({ follow: options.follow === true });
      process.exit(code);
    });

  return service;
}
