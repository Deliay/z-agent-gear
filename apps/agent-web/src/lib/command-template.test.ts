import { describe, it, expect } from 'vitest';
import {
  buildControllerCommand,
  buildServiceInstallCommand,
  buildSshBootstrapCommand,
  controllerEndpoint,
  isValidSshTarget,
  maskControllerKey,
  type Pm2Result,
} from './command-template';

describe('buildControllerCommand', () => {
  const testKey = 'test-controller-key-123';

  describe('npm', () => {
    it('global region', () => {
      const result = buildControllerCommand({ pm: 'npm', region: 'global', key: testKey });
      expect(result).toBe(
        `npx agent-gear --key ${testKey} --server https://zag-ctrl-api.fffdan.com`
      );
    });

    it('cn region', () => {
      const result = buildControllerCommand({ pm: 'npm', region: 'cn', key: testKey });
      expect(result).toBe(
        `npx agent-gear --key ${testKey} --server https://ctrl.zag.fffdan.com`
      );
    });
  });

  describe('pnpm', () => {
    it('global region', () => {
      const result = buildControllerCommand({ pm: 'pnpm', region: 'global', key: testKey });
      expect(result).toBe(
        `pnpm dlx agent-gear --key ${testKey} --server https://zag-ctrl-api.fffdan.com`
      );
    });

    it('cn region', () => {
      const result = buildControllerCommand({ pm: 'pnpm', region: 'cn', key: testKey });
      expect(result).toBe(
        `pnpm dlx agent-gear --key ${testKey} --server https://ctrl.zag.fffdan.com`
      );
    });
  });

  describe('bun', () => {
    it('global region', () => {
      const result = buildControllerCommand({ pm: 'bun', region: 'global', key: testKey });
      expect(result).toBe(
        `bunx agent-gear --key ${testKey} --server https://zag-ctrl-api.fffdan.com`
      );
    });

    it('cn region', () => {
      const result = buildControllerCommand({ pm: 'bun', region: 'cn', key: testKey });
      expect(result).toBe(
        `bunx agent-gear --key ${testKey} --server https://ctrl.zag.fffdan.com`
      );
    });
  });

  describe('pm2', () => {
    it('global region', () => {
      const result = buildControllerCommand({ pm: 'pm2', region: 'global', key: testKey }) as Pm2Result;
      expect(result).toHaveProperty('installHint');
      expect(result).toHaveProperty('pm2ConfigJson');
      expect(result.installHint).toBe('npm install -g agent-gear');

      const config = JSON.parse(result.pm2ConfigJson);
      expect(config).toEqual({
        apps: [
          {
            name: 'agent-gear',
            script: 'agent-gear',
            env: {
              ZAG_CONTROLLER_KEY: testKey,
              ZAG_SERVER_ENDPOINT: 'https://zag-ctrl-api.fffdan.com',
            },
          },
        ],
      });
    });

    it('cn region', () => {
      const result = buildControllerCommand({ pm: 'pm2', region: 'cn', key: testKey }) as Pm2Result;
      expect(result).toHaveProperty('installHint');
      expect(result).toHaveProperty('pm2ConfigJson');
      expect(result.installHint).toBe('npm install -g agent-gear');

      const config = JSON.parse(result.pm2ConfigJson);
      expect(config).toEqual({
        apps: [
          {
            name: 'agent-gear',
            script: 'agent-gear',
            env: {
              ZAG_CONTROLLER_KEY: testKey,
              ZAG_SERVER_ENDPOINT: 'https://ctrl.zag.fffdan.com',
            },
          },
        ],
      });
    });

    it('pm2 config JSON contains ZAG_CONTROLLER_KEY', () => {
      const result = buildControllerCommand({ pm: 'pm2', region: 'global', key: testKey }) as Pm2Result;
      expect(result.pm2ConfigJson).toContain('ZAG_CONTROLLER_KEY');
    });

    it('pm2 config JSON contains ZAG_SERVER_ENDPOINT', () => {
      const result = buildControllerCommand({ pm: 'pm2', region: 'global', key: testKey }) as Pm2Result;
      expect(result.pm2ConfigJson).toContain('ZAG_SERVER_ENDPOINT');
    });

    it('pm2 config JSON is parseable', () => {
      const result = buildControllerCommand({ pm: 'pm2', region: 'global', key: testKey }) as Pm2Result;
      expect(() => JSON.parse(result.pm2ConfigJson)).not.toThrow();
    });
  });
});
describe('controllerEndpoint', () => {
  it('returns the cn endpoint', () => {
    expect(controllerEndpoint('cn')).toBe('https://ctrl.zag.fffdan.com');
  });

  it('returns the global endpoint', () => {
    expect(controllerEndpoint('global')).toBe('https://zag-ctrl-api.fffdan.com');
  });
});

describe('buildServiceInstallCommand', () => {
  const key = 'zag_k_1_secretvalue';
  const endpoint = controllerEndpoint('cn');

  it.each(['posix', 'powershell', 'cmd'] as const)(
    'T-WEB1 builds a service install command for %s without bash-only syntax',
    (shell) => {
      const command = buildServiceInstallCommand({ key, endpoint, shell });
      expect(command).toBe(
        `npx -y agent-gear@latest service install --server ${endpoint} --key ${key}`,
      );
      expect(command).not.toContain('$(');
      expect(command).not.toContain('&&');
      expect(command).not.toContain('\\\n');
    },
  );

  it('appends a shell-quoted controller name when provided', () => {
    expect(
      buildServiceInstallCommand({ key, endpoint, shell: 'posix', name: "My Mac's Box" }),
    ).toBe(
      `npx -y agent-gear@latest service install --server ${endpoint} --name 'My Mac'\\''s Box' --key ${key}`,
    );
    expect(
      buildServiceInstallCommand({ key, endpoint, shell: 'powershell', name: "My Mac's Box" }),
    ).toBe(
      `npx -y agent-gear@latest service install --server ${endpoint} --name 'My Mac''s Box' --key ${key}`,
    );
  });
});

describe('buildSshBootstrapCommand', () => {
  const key = 'zag_k_1_secretvalue';
  const endpoint = controllerEndpoint('global');

  it.each(['posix', 'powershell', 'cmd'] as const)(
    'T-WEB1 builds an ssh-bootstrap command for %s with the target in front of options',
    (shell) => {
      const command = buildSshBootstrapCommand({
        key,
        endpoint,
        shell,
        target: 'deploy@192.168.1.10',
      });
      const quotedTarget = shell === 'cmd' ? '"deploy@192.168.1.10"' : "'deploy@192.168.1.10'";
      expect(command).toBe(
        `npx -y agent-gear@latest ssh-bootstrap ${quotedTarget} --server ${endpoint} --key ${key}`,
      );
      expect(command).not.toContain('$(');
    },
  );

  it('quotes SSH config aliases and IPv6 targets so zsh does not glob-expand them', () => {
    expect(
      buildSshBootstrapCommand({ key, endpoint, shell: 'posix', target: 'my-dev-box' }),
    ).toContain("ssh-bootstrap 'my-dev-box' ");
    expect(
      buildSshBootstrapCommand({ key, endpoint, shell: 'posix', target: 'user@[2001:db8::1]' }),
    ).toContain("ssh-bootstrap 'user@[2001:db8::1]' ");
  });

  it('T-WEB1 passes a quoted IPv6 target through a real POSIX shell unchanged', async () => {
    const childProcessModule = 'node:child_process';
    const { execFileSync } = (await import(/* @vite-ignore */ childProcessModule)) as {
      execFileSync: (
        file: string,
        args: string[],
        options: { encoding: 'utf8' },
      ) => string;
    };
    const command = buildSshBootstrapCommand({
      key,
      endpoint,
      shell: 'posix',
      target: 'user@[2001:db8::1]',
    });
    // 用 printf 替换 npx 前缀并去掉尾部选项，验证 shell 解析后目标仍是字面量（引号不进入 argv）。
    const probe = command
      .replace(/^npx -y agent-gear@latest ssh-bootstrap /, 'printf "%s" ')
      .replace(/ --server .*$/, '');
    const output = execFileSync('sh', ['-c', probe], { encoding: 'utf8' });
    expect(output).toBe('user@[2001:db8::1]');
  });
});

describe('maskControllerKey', () => {
  it('T-WEB2 keeps the key prefix before the last underscore and masks the secret', () => {
    expect(maskControllerKey('zag_k_1_abcdef123456')).toBe('zag_k_1_****');
  });

  it('falls back to a short prefix when the key has no underscore', () => {
    expect(maskControllerKey('test-controller-key-123')).toBe('test-c****');
    expect(maskControllerKey('abc')).toBe('abc****');
  });

  it('masks empty keys safely', () => {
    expect(maskControllerKey('')).toBe('****');
  });
});

describe('isValidSshTarget', () => {
  it.each(['user@host', 'my-dev-box', 'user@[2001:db8::1]', 'deploy@192.168.1.10'])(
    'accepts %s',
    (target) => {
      expect(isValidSshTarget(target)).toBe(true);
    },
  );

  it.each([
    '-oProxyCommand=evil',
    'host;rm -rf /',
    'user@ho st',
    '$(whoami)@host',
    'user@host|cat /etc/passwd',
    '`id`@host',
    // 契约 §3.1 IPv6 仅允许 [0-9A-Fa-f:]+；以下契约外形态前端不得放行
    'user@[..]',
    'user@[::ffff:192.168.0.1]',
  ])('rejects %s', (target) => {
    expect(isValidSshTarget(target)).toBe(false);
  });
});
