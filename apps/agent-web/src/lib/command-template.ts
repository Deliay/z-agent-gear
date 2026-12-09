type PackageManager = 'npm' | 'pnpm' | 'bun' | 'pm2';
export type ServerRegion = 'global' | 'cn';

/** 接入引导命令目标平台/默认 Shell 形态 */
export type TargetShell = 'posix' | 'powershell' | 'cmd';

const ENDPOINTS: Record<ServerRegion, string> = {
  global: 'https://zag-ctrl-api.fffdan.com',
  cn: 'https://ctrl.zag.fffdan.com',
};

const PACKAGE_RUNNERS: Record<Exclude<PackageManager, 'pm2'>, string> = {
  npm: 'npx',
  pnpm: 'pnpm dlx',
  bun: 'bunx',
};

export interface Pm2Result {
  installHint: string;
  pm2ConfigJson: string;
}

/** 控制器接入端点（与既有 npm/pnpm 区域选择口径一致） */
export function controllerEndpoint(region: ServerRegion): string {
  return ENDPOINTS[region];
}

export function buildControllerCommand(opts: {
  pm: PackageManager;
  region: ServerRegion;
  key: string;
}): string | Pm2Result {
  const { pm, region, key } = opts;
  const endpoint = ENDPOINTS[region];

  if (pm === 'pm2') {
    const installHint = 'npm install -g agent-gear';
    const config = {
      apps: [
        {
          name: 'agent-gear',
          script: 'agent-gear',
          env: {
            ZAG_CONTROLLER_KEY: key,
            ZAG_SERVER_ENDPOINT: endpoint,
          },
        },
      ],
    };
    return {
      installHint,
      pm2ConfigJson: JSON.stringify(config, null, 2),
    };
  }

  const runner = PACKAGE_RUNNERS[pm];
  return `${runner} agent-gear --key ${key} --server ${endpoint}`;
}

/** 按目标 Shell 对单个参数做最小转义（避免引号/空格破坏命令）。 */
function quoteShellArg(value: string, shell: TargetShell): string {
  if (!value) return value;
  if (shell === 'powershell') {
    return `'${value.replace(/'/g, "''")}'`;
  }
  if (shell === 'cmd') {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const AGENT_GEAR_LATEST = ['npx', '-y', 'agent-gear@latest'] as const;

/** 本机守护安装命令（复制即用；三平台均无需 Bash 专属语法） */
export function buildServiceInstallCommand(opts: {
  key: string;
  endpoint: string;
  shell: TargetShell;
  name?: string;
}): string {
  const parts = [
    ...AGENT_GEAR_LATEST,
    'service',
    'install',
    '--server',
    opts.endpoint,
  ];
  if (opts.name) parts.push('--name', quoteShellArg(opts.name, opts.shell));
  parts.push('--key', opts.key);
  return parts.join(' ');
}

/** SSH 远程一键引导命令：目标位于子命令之后、选项之前（按终端规则引用，IPv6 在 zsh 下也不会被 glob）。 */
export function buildSshBootstrapCommand(opts: {
  key: string;
  endpoint: string;
  target: string;
  shell: TargetShell;
  name?: string;
}): string {
  const parts = [
    ...AGENT_GEAR_LATEST,
    'ssh-bootstrap',
    quoteShellArg(opts.target, opts.shell),
    '--server',
    opts.endpoint,
  ];
  if (opts.name) parts.push('--name', quoteShellArg(opts.name, opts.shell));
  parts.push('--key', opts.key);
  return parts.join(' ');
}

/** 展示层 Key 掩码：保留前缀（最后一个 `_` 之前）与最多 6 字符，其余以 **** 代替。 */
export function maskControllerKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '****';
  const lastUnderscore = trimmed.lastIndexOf('_');
  if (lastUnderscore >= 0) {
    return `${trimmed.slice(0, lastUnderscore + 1)}****`;
  }
  return `${trimmed.slice(0, Math.min(6, trimmed.length))}****`;
}

const SSH_USER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** 严格镜像 `contracts/agent-gear-cli.md` §3.1：IPv6 仅允许 `[0-9A-Fa-f:]+`。 */
const SSH_HOST_RE = /^(?:\[[0-9A-Fa-f:]+\]|[A-Za-z0-9][A-Za-z0-9._:-]*)$/;

/**
 * SSH 目标白名单（与 `contracts/agent-gear-cli.md` 的 target 语法一致）：
 * 支持 `user@host`、SSH Config 别名与 `user@[IPv6]`，拒绝一切 shell 元字符。
 */
export function isValidSshTarget(target: string): boolean {
  const value = target.trim();
  if (!value || value.startsWith('-')) return false;
  const at = value.lastIndexOf('@');
  if (at < 0) return SSH_HOST_RE.test(value);
  const user = value.slice(0, at);
  const host = value.slice(at + 1);
  return SSH_USER_RE.test(user) && SSH_HOST_RE.test(host);
}
