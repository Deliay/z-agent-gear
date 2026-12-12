import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { Session } from './session.js';

describe('controller-api Session.acpServerType (T-CAPI)', () => {
  it('T-CAPI1: 自定义 harness key 可写入（去枚举 + 格式约束）', () => {
    const path = Session.schema.path('acpServerType') as unknown as {
      enumValues: string[];
      options: { match?: RegExp };
    };
    expect(path.enumValues).toEqual([]);

    const valid = new Session({
      userId: new mongoose.Types.ObjectId(),
      tenantId: new mongoose.Types.ObjectId(),
      controllerId: new mongoose.Types.ObjectId(),
      controllerName: 'c',
      acpServerType: 'my_agent',
    });
    expect(valid.validateSync()).toBeUndefined();

    const invalid = new Session({
      userId: new mongoose.Types.ObjectId(),
      tenantId: new mongoose.Types.ObjectId(),
      controllerId: new mongoose.Types.ObjectId(),
      controllerName: 'c',
      acpServerType: 'My_Agent',
    });
    expect(invalid.validateSync()?.errors.acpServerType).toBeTruthy();
  });

  it('T-CAPI2: 内置 key 与历史值继续合法', () => {
    for (const key of ['opencode', 'kimi_code', 'deepseek_harness', 'claude_code']) {
      const session = new Session({
        userId: new mongoose.Types.ObjectId(),
        tenantId: new mongoose.Types.ObjectId(),
        controllerId: new mongoose.Types.ObjectId(),
        controllerName: 'c',
        acpServerType: key,
      });
      expect(session.validateSync()).toBeUndefined();
    }
  });
});
