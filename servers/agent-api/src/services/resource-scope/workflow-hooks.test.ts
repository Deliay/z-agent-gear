import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  hooks: {} as Record<string, (instance: unknown) => unknown>,
  releaseForOwner: vi.fn(),
  runOutside: vi.fn(),
}));

vi.mock('../workflow/engine.js', () => ({
  workflowEngine: {
    registerHooks: vi.fn((hooks: Record<string, (instance: unknown) => unknown>) => {
      state.hooks = { ...state.hooks, ...hooks };
    }),
    runOutsideTransitionLock: (id: string, task: () => Promise<unknown>) =>
      state.runOutside(id, task),
  },
}));
vi.mock('./service.js', () => ({
  resourceScopeService: { releaseForOwner: state.releaseForOwner },
}));

import { registerResourceScopeWorkflowHooks } from './workflow-hooks.js';

function makeInstance(overrides: Record<string, unknown> = {}) {
  return {
    _id: { toString: () => 'inst-1' },
    resourceScopeId: { toString: () => 'a'.repeat(24) },
    resourceScopeRelation: 'OWNED',
    isolationMode: 'SUB_WORKER',
    ...overrides,
  };
}

describe('resource scope workflow hooks（T-WFRS9）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    state.hooks = {};
    state.releaseForOwner.mockResolvedValue({ status: 'RELEASED' });
    state.runOutside.mockImplementation(async (_id: string, task: () => Promise<unknown>) => task());
    registerResourceScopeWorkflowHooks();
  });

  it('根 OWNED+SUB_WORKER 完成触发 releaseForOwner(WORKFLOW_FINISHED) 且脱离转移锁', async () => {
    await state.hooks.onWorkflowFinished(makeInstance());
    await vi.waitFor(() => expect(state.releaseForOwner).toHaveBeenCalledTimes(1));
    expect(state.runOutside).toHaveBeenCalledWith('inst-1', expect.any(Function));
    expect(state.releaseForOwner).toHaveBeenCalledWith(
      'WORKFLOW',
      'inst-1',
      'WORKFLOW_FINISHED',
    );
  });

  it('子流程/共享模式/无 scope 不触发释放', async () => {
    await state.hooks.onWorkflowFinished(makeInstance({ resourceScopeRelation: 'INHERITED' }));
    await state.hooks.onWorkflowFinished(makeInstance({ isolationMode: 'SHARED' }));
    await state.hooks.onWorkflowFinished(makeInstance({ resourceScopeId: null }));
    await Promise.resolve();
    expect(state.releaseForOwner).not.toHaveBeenCalled();
    expect(state.runOutside).not.toHaveBeenCalled();
  });

  it('释放异常被吞并（不抛出）', async () => {
    state.releaseForOwner.mockRejectedValue(new Error('boom'));
    await expect(
      Promise.resolve(state.hooks.onWorkflowFinished(makeInstance())),
    ).resolves.toBeUndefined();
    await vi.waitFor(() => expect(state.releaseForOwner).toHaveBeenCalled());
  });
});
