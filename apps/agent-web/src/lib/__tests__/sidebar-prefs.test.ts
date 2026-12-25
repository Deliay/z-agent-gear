import { describe, expect, it } from 'vitest';
import { domainFromPathname, isContextDomainKey } from '../sidebar-prefs';

describe('sidebar-prefs：工作组领域', () => {
  it('/workgroups/:id 推导为 workgroups 领域', () => {
    expect(domainFromPathname('/workgroups/x')).toBe('workgroups');
    expect(domainFromPathname('/workgroups/abc-123')).toBe('workgroups');
  });

  it('workgroups 为合法上下文领域 key', () => {
    expect(isContextDomainKey('workgroups')).toBe(true);
  });

  it('既有领域推导不变', () => {
    expect(domainFromPathname('/sessions/1')).toBe('sessions');
    expect(domainFromPathname('/bots')).toBe('bots');
    expect(domainFromPathname('/bots/bot-1/chat')).toBe('bots');
    expect(isContextDomainKey('bots')).toBe(true);
    expect(domainFromPathname('/workflows/1')).toBe('workflows');
    expect(domainFromPathname('/knowledge-bases/kb/doc')).toBe('knowledgeBases');
    expect(domainFromPathname('/billing')).toBeNull();
  });

  it('/github 与 /github?... 归属 hosts 领域高亮（不新增一级导航项）', () => {
    expect(domainFromPathname('/github')).toBe('hosts');
    expect(domainFromPathname('/github?controllerId=ctrl-1&workingDirectoryId=wd-1')).toBe('hosts');
  });
});
