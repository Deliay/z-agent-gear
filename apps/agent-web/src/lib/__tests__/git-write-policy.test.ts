import { describe, it, expect } from 'vitest';
import { isGitWriteDisabled } from '../git-write-policy';

describe('isGitWriteDisabled（PRD 3.5/4.2）', () => {
  it('只读会话禁用 Git 写操作', () => {
    expect(isGitWriteDisabled(true, 'idling')).toBe(true);
  });

  it('已结束会话禁用 Git 写操作', () => {
    expect(isGitWriteDisabled(false, 'ended')).toBe(true);
    expect(isGitWriteDisabled(true, 'ended')).toBe(true);
  });

  it('活跃会话可写', () => {
    expect(isGitWriteDisabled(false, 'idling')).toBe(false);
    expect(isGitWriteDisabled(false, 'running')).toBe(false);
    expect(isGitWriteDisabled(false, 'disconnected')).toBe(false);
  });
});
