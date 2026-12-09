import { describe, it, expect } from 'vitest';
import {
  buildInstallScript,
  buildRemoteServiceInstallCommand,
  parseEntryFromOutput,
  psQuote,
  shQuote,
} from './scripts.js';

describe('P2a/P2b 脚本装配与转义（T-SSH3）', () => {
  it('POSIX 脚本：npm 全局安装 + ZAG_ENTRY 输出，零敏感信息', () => {
    const { shell, script } = buildInstallScript('POSIX');
    expect(shell).toBe('POSIX');
    expect(script).toContain('npm i -g agent-gear@latest');
    expect(script).toContain('ZAG_ENTRY=');
    expect(script).not.toContain('--key');
    expect(script).not.toContain('server');
  });

  it('--install-node 分支存在且给官方指引', () => {
    const { script } = buildInstallScript('POSIX', { installNode: true });
    expect(script).toContain('setup_20.x');
    expect(script).toContain('https://nodejs.org');
  });

  it('PowerShell 脚本：单引号双写 + ConvertTo-Json', () => {
    const { script } = buildInstallScript('PowerShell', { installNode: true });
    expect(script).toContain('winget install --id OpenJS.NodeJS.LTS');
    expect(script).toContain('ConvertTo-Json');
    expect(script).toContain('ZAG_ENTRY=');
  });

  it('CMD 形态为单行 argv，不含多行/Bash 专属语法', () => {
    const { argv } = buildInstallScript('CMD');
    expect(argv?.[0]).toBe('cmd');
    expect(argv?.[1]).toBe('/c');
    const script = argv?.[2] ?? '';
    expect(script).not.toContain('\n');
    expect(script).not.toContain('$(command');
    expect(script).toContain('ZAG_ENTRY=');
  });

  it('parseEntryFromOutput 解析最后一个 ZAG_ENTRY', () => {
    const stdout = 'noise\nZAG_ENTRY={"node":"/usr/bin/node","entry":"/g/agent-gear/dist/index.js"}\n';
    expect(parseEntryFromOutput(stdout)).toEqual({ node: '/usr/bin/node', entry: '/g/agent-gear/dist/index.js' });
    expect(parseEntryFromOutput('no marker')).toBeNull();
    expect(parseEntryFromOutput('ZAG_ENTRY=not-json')).toBeNull();
  });

  it('P2b 命令：node/entry 绝对路径 + server/name 严格转义，零 Key', () => {
    const command = buildRemoteServiceInstallCommand({
      shell: 'POSIX',
      nodePath: '/usr/bin/node',
      entryPath: '/g/agent-gear/dist/index.js',
      server: 'https://example.com/?x=1&y=2',
      name: `a'b"c$(touch /tmp/pwn)`,
    });
    expect(command).toContain("'/usr/bin/node'");
    expect(command).toContain('--key-stdin');
    expect(command).not.toContain('zag_k_');
    // server 作为单个已转义参数（含查询串不被 shell 拆分）
    expect(command).toContain(`'https://example.com/?x=1&y=2'`);
    // name 中的单引号被 POSIX 转义，不产生可执行的 $(...)
    expect(command).toContain(`a'\\''b`);
    expect(shQuote("a'b")).toBe("'a'\\''b'");
    expect(psQuote("a'b")).toBe("'a''b'");
  });
});
