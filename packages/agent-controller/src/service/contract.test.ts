import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { SERVICE_ERROR_CODES } from './errors.js';

const contractUrl = new URL('../../../../contracts/agent-gear-cli.md', import.meta.url);
const contract = readFileSync(contractUrl, 'utf8');

/**
 * T-SVC0 契约双写守卫：CLI 命令面常量与 `contracts/agent-gear-cli.md` 逐字同现，
 * 防止文档与实现漂移（GraphQL/WS 契约零变更）。
 */
describe('T-SVC0 契约双写守卫', () => {
  it('错误码与退出码与契约逐字一致', () => {
    for (const [code, exitCode] of Object.entries(SERVICE_ERROR_CODES)) {
      expect(contract, `error code ${code} missing in contract`).toContain(`\`${code}\``);
      const row = contract
        .split('\n')
        .find((line) => new RegExp(`^\\|\\s*\`${code}\`\\s*\\|`).test(line.trim()));
      expect(row, `error code row for ${code}`).toBeTruthy();
      expect(row, `exit code ${exitCode} for ${code}`).toMatch(new RegExp(`\\|\\s*${exitCode}\\s*\\|?\\s*$`));
    }
  });

  it('状态文件 state 取值全部在契约中', () => {
    for (const state of ['connecting', 'connected', 'disconnected', 'error']) {
      expect(contract).toContain(`\`${state}\``);
    }
  });

  it('目标白名单正则口径在契约中', () => {
    expect(contract).toContain('[A-Za-z0-9][A-Za-z0-9._-]*');
    expect(contract).toContain('[A-Za-z0-9._:-]+');
    expect(contract).toContain('[0-9A-Fa-f:]+');
  });

  it('平台标签与守护机制在契约中', () => {
    for (const value of ['linux', 'darwin', 'win32', 'systemd', 'launchd', 'task-scheduler']) {
      expect(contract).toContain(value);
    }
  });

  it('状态文件/生成物路径与内部隐藏参数在契约中', () => {
    for (const path of [
      '~/.zag/config.toml',
      '~/.zag/run/agent-gear.pid',
      '~/.zag/run/daemon-status.json',
      '~/.zag/logs/agent-gear.log',
      '~/.zag/run/launch-hidden.vbs',
      '--service-managed',
    ]) {
      expect(contract).toContain(path);
    }
  });

  it('GraphQL 与 WebSocket 契约零 CLI 增量', () => {
    const graphql = readFileSync(new URL('../../../../contracts/agent-controller.graphql', import.meta.url), 'utf8');
    const websocket = readFileSync(new URL('../../../../contracts/agent-controller-websocket.md', import.meta.url), 'utf8');
    for (const text of [graphql, websocket]) {
      expect(text).not.toContain('ssh-bootstrap');
      expect(text).not.toContain('service install');
    }
  });
});
