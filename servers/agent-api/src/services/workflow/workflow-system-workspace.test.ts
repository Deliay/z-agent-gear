import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../models/workflow-instance.js', () => ({
  WorkflowInstance: { findById: vi.fn() },
}));
vi.mock('../../models/controller.js', () => ({
  Controller: { findById: vi.fn() },
}));
vi.mock('../../models/workspace.js', () => ({
  Workspace: { findOne: vi.fn() },
}));
vi.mock('../workspace-service.js', () => ({
  workspaceService: { systemWorkspaceContext: vi.fn() },
}));

import { WorkflowInstance } from '../../models/workflow-instance.js';
import { Controller } from '../../models/controller.js';
import { Workspace } from '../../models/workspace.js';
import { workspaceService } from '../workspace-service.js';
import { getWorkspaceContext, runWithWorkspace } from '../workspace-context.js';
import {
  loadSystemWorkspaceContextForInstance,
  runWithInstanceSystemWorkspace,
} from './workflow-system-workspace.js';

const TENANT_TEAM = 'team-tenant';
const USER_A = 'user-a';
const WS_TEAM = 'ws-team';
const WS_GLOBAL = 'ws-global';

function chain(result: unknown) {
  const query = { select: () => query, lean: async () => result };
  return query as never;
}

const requestContext = {
  id: 'ws-other-request',
  tenantId: 'other-tenant',
  type: 'normal' as const,
  role: 'admin' as const,
  readOnly: false,
  globalWorkspaceId: 'other-global',
};

describe('workflow-system-workspace', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('T-WSW1: 个人租户（tenantId==userId）解析持久化工作区并覆盖 tenantId', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: 'ws-personal',
      tenantId: USER_A,
      userId: USER_A,
      controllerId: 'ctrl-1',
      deletedAt: null,
    }));
    vi.mocked(workspaceService.systemWorkspaceContext).mockResolvedValue({
      id: 'ws-personal',
      tenantId: USER_A,
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: 'ws-personal-global',
    });
    const pre = await loadSystemWorkspaceContextForInstance('inst-1');
    expect(pre.exists).toBe(true);
    expect(pre.workspace).toMatchObject({ id: 'ws-personal', tenantId: USER_A });
  });

  it('T-WSW2: 团队租户（tenantId!=userId）以实例持久化 tenantId 覆盖工作区上下文', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: WS_TEAM,
      tenantId: TENANT_TEAM,
      userId: USER_A,
      controllerId: 'ctrl-1',
      deletedAt: null,
    }));
    vi.mocked(workspaceService.systemWorkspaceContext).mockResolvedValue({
      id: WS_TEAM,
      tenantId: USER_A,
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: WS_GLOBAL,
    });
    const pre = await loadSystemWorkspaceContextForInstance('inst-1');
    expect(pre.exists).toBe(true);
    expect(pre.workspace?.tenantId).toBe(TENANT_TEAM);
    expect(pre.workspace?.id).toBe(WS_TEAM);
  });

  it('T-WSW3: 缺 resourceWorkspaceId 回退控制器持久化归属（workspaceId/tenantId）', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: null,
      tenantId: null,
      userId: USER_A,
      controllerId: '507f1f77bcf86cd799439011',
      deletedAt: null,
    }));
    vi.mocked(Controller.findById).mockReturnValue(chain({
      workspaceId: WS_TEAM,
      tenantId: TENANT_TEAM,
      userId: USER_A,
    }));
    vi.mocked(workspaceService.systemWorkspaceContext).mockResolvedValue({
      id: WS_TEAM,
      tenantId: TENANT_TEAM,
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: WS_GLOBAL,
    });
    const pre = await loadSystemWorkspaceContextForInstance('inst-1');
    expect(Controller.findById).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
    expect(pre.workspace).toMatchObject({ id: WS_TEAM, tenantId: TENANT_TEAM });
  });

  it('T-WSW4: 团队租户缺可用工作区时回退该租户全局工作区构造系统上下文', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: null,
      tenantId: TENANT_TEAM,
      userId: USER_A,
      controllerId: null,
      deletedAt: null,
    }));
    vi.mocked(Workspace.findOne).mockReturnValue(chain({ _id: WS_GLOBAL }));
    const pre = await loadSystemWorkspaceContextForInstance('inst-1');
    expect(pre.exists).toBe(true);
    expect(pre.workspace).toMatchObject({
      id: WS_GLOBAL,
      tenantId: TENANT_TEAM,
      type: 'global',
      role: 'admin',
      readOnly: false,
    });
  });

  it('T-WSW5: 实例不存在/已删除返回 exists=false', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain(null));
    await expect(loadSystemWorkspaceContextForInstance('inst-1')).resolves.toEqual({ exists: false });
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({ deletedAt: new Date() }));
    await expect(loadSystemWorkspaceContextForInstance('inst-1')).resolves.toEqual({ exists: false });
  });

  it('T-WSW6: runWithInstanceSystemWorkspace 脱离调用方请求 ALS 并还原目标团队上下文', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: WS_TEAM,
      tenantId: TENANT_TEAM,
      userId: USER_A,
      controllerId: null,
      deletedAt: null,
    }));
    const calls: Array<{ from: string | undefined; insideSystem: string | undefined }> = [];
    vi.mocked(workspaceService.systemWorkspaceContext).mockImplementation(async () => {
      calls.push({
        from: getWorkspaceContext()?.id,
        insideSystem: getWorkspaceContext()?.id,
      });
      return {
        id: WS_TEAM,
        tenantId: USER_A,
        type: 'normal',
        role: 'admin',
        readOnly: false,
        globalWorkspaceId: WS_GLOBAL,
      };
    });
    const result = await runWithWorkspace(requestContext, () =>
      runWithInstanceSystemWorkspace('inst-1', async () => {
        const ctx = getWorkspaceContext();
        expect(ctx).toMatchObject({ id: WS_TEAM, tenantId: TENANT_TEAM });
        return ctx?.id;
      }),
    );
    expect(result).toBe(WS_TEAM);
    expect(calls[0].from).toBeUndefined();
    // 外层调用方上下文未被改写（runWithWorkspace 返回后还原）
  });

  it('T-WSW7: runWithInstanceSystemWorkspace 实例不存在返回 {exists:false} 不执行任务', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain(null));
    const fn = vi.fn();
    await expect(runWithInstanceSystemWorkspace('inst-1', fn)).resolves.toEqual({ exists: false });
    expect(fn).not.toHaveBeenCalled();
  });
  it('T-WSW8: systemWorkspaceContext 抛错时 warn 并继续团队租户全局工作区回退链', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: WS_TEAM,
      tenantId: TENANT_TEAM,
      userId: USER_A,
      controllerId: null,
      deletedAt: null,
    }));
    vi.mocked(workspaceService.systemWorkspaceContext).mockRejectedValue(new Error('workspace lookup failed'));
    vi.mocked(Workspace.findOne).mockReturnValue(chain({ _id: WS_GLOBAL }));
    const pre = await loadSystemWorkspaceContextForInstance('inst-1');
    expect(pre.exists).toBe(true);
    expect(pre.workspace).toMatchObject({
      id: WS_GLOBAL,
      tenantId: TENANT_TEAM,
      type: 'global',
      role: 'admin',
      readOnly: false,
    });
  });

  it('T-WSW9: resourceWorkspaceId 存在但 tenantId 缺失时读取控制器团队 tenantId，不误用 userId', async () => {
    vi.mocked(WorkflowInstance.findById).mockReturnValue(chain({
      resourceWorkspaceId: WS_TEAM,
      tenantId: null,
      userId: USER_A,
      controllerId: '507f1f77bcf86cd799439011',
      deletedAt: null,
    }));
    vi.mocked(Controller.findById).mockReturnValue(chain({
      workspaceId: 'ws-controller-other',
      tenantId: TENANT_TEAM,
      userId: USER_A,
    }));
    vi.mocked(workspaceService.systemWorkspaceContext).mockResolvedValue({
      id: WS_TEAM,
      tenantId: USER_A,
      type: 'normal',
      role: 'admin',
      readOnly: false,
      globalWorkspaceId: WS_GLOBAL,
    });
    const pre = await loadSystemWorkspaceContextForInstance('inst-1');
    expect(Controller.findById).toHaveBeenCalledWith('507f1f77bcf86cd799439011');
    expect(workspaceService.systemWorkspaceContext).toHaveBeenCalledWith(WS_TEAM);
    expect(pre.exists).toBe(true);
    expect(pre.workspace).toMatchObject({
      id: WS_TEAM,
      tenantId: TENANT_TEAM,
    });
  });

});
