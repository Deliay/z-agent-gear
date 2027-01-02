import { describe, it, expect } from 'vitest';
import {
  getRequestAuth,
  getWorkspaceContext,
  runWithRequestAuth,
  runWithoutRequestContext,
  runWithWorkspace,
  type RequestAuthContext,
  type WorkspaceContext,
} from './workspace-context.js';
import { readContext, runWithFreshLogContext, runWithLogContext } from '../observability/log-context.js';

const workspace: WorkspaceContext = {
  id: 'ws-1',
  tenantId: 'tenant-1',
  type: 'normal',
  role: 'admin',
  readOnly: false,
  globalWorkspaceId: 'ws-global',
};

const auth: RequestAuthContext = {
  user: { id: 'user-1', tenantId: 'tenant-1', name: 'tester' },
  workspace,
};

describe('runWithoutRequestContext / runWithFreshLogContext', () => {
  it('runWithoutRequestContext 不继承请求认证与工作区上下文，外部上下文不受影响', async () => {
    const inside = await runWithRequestAuth(auth, () =>
      runWithWorkspace(workspace, async () => {
        expect(getRequestAuth()).toBe(auth);
        expect(getWorkspaceContext()).toEqual(workspace);
        const detached = await runWithoutRequestContext(async () => {
          await Promise.resolve();
          return { auth: getRequestAuth(), workspace: getWorkspaceContext() };
        });
        expect(getRequestAuth()).toBe(auth);
        expect(getWorkspaceContext()).toEqual(workspace);
        return detached;
      }),
    );
    expect(inside).toEqual({ auth: undefined, workspace: undefined });
  });

  it('runWithFreshLogContext 替换当前 store 而非合并，异步续体不继承 requestId', async () => {
    const result = await runWithLogContext({ requestId: 'req-request' }, () =>
      runWithFreshLogContext({ userId: 'user-1', tenantId: 'tenant-1' }, async () => {
        await Promise.resolve();
        const first = readContext();
        const nested = runWithLogContext({ workspaceId: 'ws-1' }, () => readContext());
        return { first, nested };
      }),
    );
    expect(result.first).toEqual({ userId: 'user-1', tenantId: 'tenant-1' });
    expect(result.first).not.toHaveProperty('requestId');
    expect(result.nested).toEqual({
      userId: 'user-1',
      tenantId: 'tenant-1',
      workspaceId: 'ws-1',
    });
    expect(readContext()).toEqual({});
  });
});
