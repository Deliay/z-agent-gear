import type { TemplateInput } from '../types.js';

/** systemd user unit 名称（`~/.config/systemd/user/agent-gear.service`）。 */
export const SYSTEMD_UNIT_NAME = 'agent-gear.service';

/**
 * 生成 Linux systemd **user** unit（契约 §4）。
 *
 * `ExecStart` 恒为 `node 绝对路径 + 入口 JS 绝对路径 + --service-managed`，
 * 并注入显式 `PATH`，规避 nvm/fnm/volta/Homebrew 极简 PATH。
 */
/** systemd 参数引号：含空格/特殊字符的绝对路径必须包裹，否则 ExecStart 被拆词。 */
export function systemdQuote(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

export function buildSystemdUnit(input: TemplateInput): string {
  const workingDirectory = input.workingDirectory;
  const lines = [
    '[Unit]',
    'Description=Agent Gear Controller',
    'After=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `ExecStart=${systemdQuote(input.nodePath)} ${systemdQuote(input.entryPath)} --service-managed`,
    `Environment="PATH=${input.pathEnv}"`,
    'Restart=always',
    'RestartSec=5',
  ];
  if (workingDirectory) lines.push(`WorkingDirectory=${systemdQuote(workingDirectory)}`);
  lines.push('', '[Install]', 'WantedBy=default.target', '');
  return lines.join('\n');
}
