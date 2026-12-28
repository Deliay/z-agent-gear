import { describe, it, expect } from 'vitest';
import {
  elicitationKey,
  permissionKey,
  reviewKey,
  workflowHumanNodeKey,
  workgroupStalledKey,
} from './keys.js';

describe('needs-you stable keys', () => {
  it('五类 key 格式稳定且互不冲突', () => {
    expect(permissionKey('req-1')).toBe('permission:req-1');
    expect(elicitationKey('req-2')).toBe('elicitation:req-2');
    expect(reviewKey('rev-1')).toBe('review:rev-1');
    expect(workflowHumanNodeKey('inst-1', 'node-1')).toBe('workflow:inst-1:node-1');
    expect(workgroupStalledKey('wg-1', 'worker')).toBe('workgroup:wg-1:worker');
  });
});
