import type { RemoteShellFamily } from '../types.js';

/** POSIX sh 单引号转义：`'` → `'\''`。 */
export function shQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** PowerShell 单引号转义：`'` → `''`。 */
export function psQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** CMD 双引号包裹并转义内部双引号（用于单个参数）。 */
export function cmdQuote(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export interface InstallScriptInput {
  /** 远端缺 Node 时自动安装（默认仅引导提示） */
  installNode?: boolean;
}

export interface InstallScript {
  shell: RemoteShellFamily;
  /** 脚本正文（POSIX / PowerShell 经 stdin） */
  script?: string;
  /** CMD 单行脚本作为 argv（零敏感信息） */
  argv?: string[];
}

const POSIX_INSTALL_NODE = `if ! command -v node >/dev/null 2>&1; then
  echo "ZAG_INSTALLING_NODE"
  if command -v apt-get >/dev/null 2>&1; then
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && apt-get install -y nodejs
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y nodejs
  elif command -v yum >/dev/null 2>&1; then
    yum install -y nodejs
  elif command -v brew >/dev/null 2>&1; then
    brew install node
  else
    echo "ZAG_NODE_INSTALL_MANUAL: install Node.js >= 20 from https://nodejs.org and retry"
    exit 1
  fi
fi`;

const POWERSHELL_INSTALL_NODE = `if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Output 'ZAG_INSTALLING_NODE'
  winget install --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements
}`;

const CMD_INSTALL_NODE = 'where node >nul 2>nul || winget install --id OpenJS.NodeJS.LTS --silent --accept-source-agreements --accept-package-agreements';

/**
 * 生成 P2a 安装脚本（契约 §3.2，D5/D6）。
 *
 * 脚本正文**零敏感信息**（无 Key/server/name 插值）：只保 Node（可选）→
 * `npm i -g agent-gear@latest` → 输出稳定入口 `ZAG_ENTRY={"node":...,"entry":...}`。
 */
export function buildInstallScript(shell: RemoteShellFamily, input: InstallScriptInput = {}): InstallScript {
  switch (shell) {
    case 'POSIX': {
      const lines: string[] = ['set -e'];
      if (input.installNode) lines.push(POSIX_INSTALL_NODE);
      lines.push(
        'npm i -g agent-gear@latest',
        'ZAG_NODE_BIN="$(command -v node)"',
        'ZAG_NPM_ROOT="$(npm root -g)"',
        'ZAG_ENTRY_PATH="$ZAG_NPM_ROOT/agent-gear/dist/index.js"',
        `printf 'ZAG_ENTRY={"node":"%s","entry":"%s"}\\n' "$ZAG_NODE_BIN" "$ZAG_ENTRY_PATH"`,
        '',
      );
      return { shell, script: lines.join('\n') };
    }
    case 'PowerShell': {
      const lines: string[] = ["$ErrorActionPreference = 'Stop'"];
      if (input.installNode) lines.push(POWERSHELL_INSTALL_NODE);
      lines.push(
        'npm i -g agent-gear@latest',
        '$zagNode = (Get-Command node).Source',
        '$zagEntry = Join-Path (npm root -g) "agent-gear/dist/index.js"',
        "Write-Output ('ZAG_ENTRY=' + (ConvertTo-Json @{ node = $zagNode; entry = $zagEntry } -Compress))",
        '',
      );
      return { shell, script: lines.join('\n') };
    }
    case 'CMD': {
      const parts: string[] = [];
      if (input.installNode) parts.push(CMD_INSTALL_NODE);
      parts.push(
        'npm i -g agent-gear@latest',
        'for /f "delims=" %i in (\'where node\') do @set "ZAG_NODE=%i"',
        'for /f "delims=" %j in (\'npm root -g\') do @echo ZAG_ENTRY={"node":"%ZAG_NODE%","entry":"%j\\agent-gear\\dist\\index.js"}',
      );
      return { shell, argv: ['cmd', '/c', parts.join(' && ')] };
    }
  }
}

export interface RemoteEntry {
  node: string;
  entry: string;
}

/** 从 P2a 输出解析稳定入口（最后一个 `ZAG_ENTRY=` 行）。 */
export function parseEntryFromOutput(stdout: string): RemoteEntry | null {
  const matches = [...stdout.matchAll(/ZAG_ENTRY=(\{[^\n\r]*\})/g)];
  if (matches.length === 0) return null;
  const raw = matches[matches.length - 1]?.[1];
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { node?: unknown; entry?: unknown };
    if (typeof parsed.node !== 'string' || typeof parsed.entry !== 'string') return null;
    if (!parsed.node || !parsed.entry) return null;
    return { node: parsed.node, entry: parsed.entry };
  } catch {
    return null;
  }
}

/**
 * P2b 远端命令：`"<nodeAbs>" "<entryAbs>" service install --server <url> [--name <name>] --key-stdin`。
 * 用户可控值严格转义（Key 永不进入该命令）。
 */
export function buildRemoteServiceInstallCommand(input: {
  shell: RemoteShellFamily;
  nodePath: string;
  entryPath: string;
  server: string;
  name?: string;
}): string {
  const quote = (value: string): string => {
    switch (input.shell) {
      case 'POSIX':
        return shQuote(value);
      case 'PowerShell':
        return psQuote(value);
      case 'CMD':
      default:
        return cmdQuote(value);
    }
  };
  const parts = [quote(input.nodePath), quote(input.entryPath), 'service', 'install', '--server', quote(input.server)];
  if (input.name) parts.push('--name', quote(input.name));
  parts.push('--key-stdin');
  return parts.join(' ');
}
