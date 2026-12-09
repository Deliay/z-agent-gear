import type { Command } from 'commander';
import { runSshBootstrap, type SshBootstrapOptions } from '../service/remote/bootstrap.js';
import { USAGE_ERROR_EXIT_CODE } from '../service/errors.js';
import { readKeyFromStdin } from './service.js';

export interface RegisterSshBootstrapCommandsDeps {
  runBootstrap?: (options: SshBootstrapOptions) => Promise<number>;
  readStdin?: () => Promise<string>;
}

const SSH_TARGET_USAGE =
  '用法：agent-gear ssh-bootstrap [user@]host [--port <port>] [--identity <path>] --server <url> [--key <key> | --key-stdin] [--name <name>] [--install-node]';

/**
 * 注册 `agent-gear ssh-bootstrap <target>`（契约 `contracts/agent-gear-cli.md` §3）。
 */
export function registerSshBootstrapCommands(
  program: Command,
  deps: RegisterSshBootstrapCommandsDeps = {},
): Command {
  const runBootstrap = deps.runBootstrap ?? runSshBootstrap;
  const readStdin = deps.readStdin ?? readKeyFromStdin;

  program
    .command('ssh-bootstrap')
    .description('Install, bind and daemonize agent-gear on a remote host over SSH')
    // 目标可能形如 `-oProxyCommand=...`（选项注入）；必须放行到目标白名单，
    // 由 parseTarget 统一拒绝并映射 SSH_TARGET_INVALID（退出码 5），而非 commander 用法错误。
    .allowUnknownOption()
    .argument('<target>', 'Remote target: [user@]host (SSH alias or IPv6 "user@[2001:db8::1]")')
    .option('--port <port>', 'SSH port (default 22)')
    .option('--identity <path>', 'Private key path passed to ssh -i (never read)')
    .requiredOption('-s, --server <url>', 'Server endpoint URL')
    .option('-k, --key <key>', 'Controller key (one-shot)')
    .option('--key-stdin', 'Read the controller key from stdin')
    .option('-n, --name <name>', 'Controller name (persisted on the remote host)')
    .option('--install-node', 'Install Node.js on the remote host if missing')
    .action(async (target: string, options: {
      port?: string;
      identity?: string;
      server: string;
      key?: string;
      keyStdin?: boolean;
      name?: string;
      installNode?: boolean;
    }) => {
      if (options.key && options.keyStdin) {
        process.stderr.write('用法错误：--key 与 --key-stdin 只能二选一。\n');
        process.exit(USAGE_ERROR_EXIT_CODE);
        return;
      }
      // 严格十进制端口（拒绝 `2222abc` / `1e3` 等 parseInt 前缀解析）。
      const port = options.port === undefined ? undefined : /^\d+$/.test(options.port) ? Number(options.port) : NaN;
      if (options.port !== undefined && (!Number.isInteger(port) || (port as number) <= 0 || (port as number) > 65535)) {
        process.stderr.write(`用法错误：--port 必须是 1~65535 的整数。\n${SSH_TARGET_USAGE}\n`);
        process.exit(USAGE_ERROR_EXIT_CODE);
        return;
      }
      const key = options.keyStdin ? await readStdin() : options.key;
      const code = await runBootstrap({
        target,
        ...(port !== undefined ? { port } : {}),
        ...(options.identity ? { identity: options.identity } : {}),
        server: options.server,
        ...(key ? { key } : {}),
        ...(options.name ? { name: options.name } : {}),
        installNode: options.installNode === true,
      });
      process.exit(code);
    });

  return program;
}
