import { describe, it, expect } from 'vitest';
import { parseTarget } from './target.js';
import { ServiceError } from '../errors.js';

describe('SSH 目标白名单（T-SSH1）', () => {
  it.each(['user@host.example.com', 'my-dev-box', 'user@127.0.0.1', 'user@[2001:db8::1]', 'deploy@10.0.0.5:2222'])(
    '合法目标：%s',
    (raw) => {
      const parsed = parseTarget(raw);
      expect(parsed.target).toBe(raw);
      expect(parsed.display).toBe(raw);
    },
  );

  it.each([
    '-oProxyCommand=touch /tmp/x',
    'user;id',
    'user@host;id',
    'user@host $(id)',
    ' user@host',
    'user@host ',
    'user@',
    '@host',
    'user@-host',
    '-host',
    'a@b@c',
    'us er@host',
    'user@host|cat',
    'user@host`id`',
    'user@[2001:db8::1',
    'user@host$(id)',
  ])('非法目标拒绝且抛 SSH_TARGET_INVALID：%s', (raw) => {
    try {
      parseTarget(raw);
      throw new Error('expected throw');
    } catch (error) {
      expect(error).toBeInstanceOf(ServiceError);
      expect((error as ServiceError).code).toBe('SSH_TARGET_INVALID');
      expect((error as ServiceError).exitCode).toBe(5);
    }
  });

  it('解析 user / host 字段并保留 IPv6 括号', () => {
    const parsed = parseTarget('user@[2001:db8::1]');
    expect(parsed.user).toBe('user');
    expect(parsed.host).toBe('[2001:db8::1]');
    expect(parseTarget('alias').host).toBe('alias');
  });
});
