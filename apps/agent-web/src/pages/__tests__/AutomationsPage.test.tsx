import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import {
  CREATE_AUTOMATION_TRIGGER,
  DELETE_AUTOMATION_TRIGGER,
  GET_AUTOMATION_RUNS,
  GET_AUTOMATION_TRIGGERS,
  GET_AUTOMATION_WEBHOOK_PRESETS,
  PREVIEW_CRON_SCHEDULE,
  ROTATE_AUTOMATION_WEBHOOK_SECRET,
  TEST_AUTOMATION_TRIGGER,
  UPDATE_AUTOMATION_TRIGGER,
} from '@/graphql/automation';
import { GET_ACP_CAPABILITIES } from '@/graphql/queries';
import { GET_BOTS } from '@/graphql/bot';
import { GET_WORKGROUP_SUMMARIES } from '@/graphql/workgroup';
import type { HomeOverviewData } from '@/graphql/types';
import { DEFAULT_PRESETS, makeRun, makeTrigger, makeWebhookTrigger } from '../../components/automation/__tests__/fixtures';

const { h, mockToast } = vi.hoisted(() => ({
  h: {
    useQuery: vi.fn(),
    useMutation: vi.fn(),
    useHomeOverview: vi.fn(),
    readOnly: false,
    list: {
      data: undefined as unknown,
      loading: false,
      error: undefined as unknown,
      refetch: vi.fn(),
    },
  },
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@apollo/client/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@apollo/client/react')>();
  return {
    ...actual,
    useQuery: (...args: unknown[]) => h.useQuery(...args),
    useMutation: (...args: unknown[]) => h.useMutation(...args),
  };
});

vi.mock('@/stores/homeOverview', () => ({
  useHomeOverview: () => h.useHomeOverview(),
}));

vi.mock('@/stores/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/stores/workspace')>();
  return {
    ...actual,
    useWorkspaceAccess: () => ({ readOnly: h.readOnly }),
  };
});

vi.mock('sonner', () => ({ toast: mockToast }));

import AutomationsPage from '../AutomationsPage';

const UPDATE = vi.fn();
const DELETE = vi.fn();
const ROTATE = vi.fn();
const CREATE = vi.fn();
const TEST = vi.fn();

const HOME_DATA = {
  controllers: [{ id: 'ctrl-1', name: '开发机', status: 'online' }],
  workingDirectories: [
    {
      id: 'wd-1',
      controllerId: 'ctrl-1',
      name: '主仓库',
      path: '/repo',
      isEnabled: true,
      isGitRepo: true,
      worktrees: [],
    },
  ],
  configuredWorkflows: [{ id: 'wf-1', name: '发布流水线', controllerId: 'ctrl-1' }],
} as unknown as HomeOverviewData;

const cronTrigger = makeTrigger();
const webhookTrigger = makeWebhookTrigger({
  id: 'webhook-1',
  enabled: false,
  lastRunStatus: 'FAILED',
});

function installQueries(runs = [makeRun({ id: 'run-1' })]) {
  h.useHomeOverview.mockReturnValue({
    data: HOME_DATA,
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  });
  h.useQuery.mockImplementation((document: unknown, options?: { variables?: Record<string, unknown> }) => {
    if (document === GET_AUTOMATION_TRIGGERS) return h.list;
    if (document === GET_AUTOMATION_WEBHOOK_PRESETS) {
      return {
        data: { automationWebhookPresets: DEFAULT_PRESETS },
        loading: false,
        error: undefined,
      };
    }
    if (document === PREVIEW_CRON_SCHEDULE) {
      return {
        data: {
          previewCronSchedule: {
            valid: String(options?.variables?.cronExpr ?? '').includes('*/2') ? false : true,
            error: String(options?.variables?.cronExpr ?? '').includes('*/2')
              ? 'cron interval must be at least 5 minutes'
              : null,
            nextRuns: ['2026-12-26T09:00:00.000Z'],
            minIntervalSeconds: 300,
          },
        },
        loading: false,
        error: undefined,
      };
    }
    if (document === GET_AUTOMATION_RUNS) {
      return {
        data: {
          automationRuns: { items: runs, nextCursor: null, hasNextPage: false },
        },
        loading: false,
        error: undefined,
        fetchMore: vi.fn(),
        refetch: vi.fn(),
      };
    }
    if (document === GET_WORKGROUP_SUMMARIES) {
      return { data: { workgroupSummaries: [] }, loading: false, error: undefined };
    }
    if (document === GET_BOTS) {
      return { data: { bots: [] }, loading: false, error: undefined };
    }
    if (document === GET_ACP_CAPABILITIES) {
      return { data: { acpCapabilities: [] }, loading: false, error: undefined };
    }
    return { data: undefined, loading: false, error: undefined };
  });
}

function installMutations() {
  h.useMutation.mockImplementation((document: unknown) => {
    if (document === UPDATE_AUTOMATION_TRIGGER) return [UPDATE, { loading: false }];
    if (document === DELETE_AUTOMATION_TRIGGER) return [DELETE, { loading: false }];
    if (document === ROTATE_AUTOMATION_WEBHOOK_SECRET) return [ROTATE, { loading: false }];
    if (document === CREATE_AUTOMATION_TRIGGER) return [CREATE, { loading: false }];
    if (document === TEST_AUTOMATION_TRIGGER) return [TEST, { loading: false }];
    return [vi.fn(), { loading: false }];
  });
}

function renderPage(initialEntry = '/workflows/automations') {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <AutomationsPage />
    </MemoryRouter>,
  );
}

describe('AutomationsPage 自动化触发器管理页', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.readOnly = false;
    h.list = {
      data: { automationTriggers: [cronTrigger, webhookTrigger] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    installQueries();
    installMutations();
  });

  it('首屏 loading 展示骨架、错误态可重试、空列表展示空态', () => {
    h.list = { data: undefined, loading: true, error: undefined, refetch: vi.fn() };
    const { rerender } = renderPage();
    expect(screen.getByTestId('automations-skeleton')).toBeInTheDocument();

    h.list = {
      data: undefined,
      loading: false,
      error: new CombinedGraphQLErrors({
        errors: [{ message: 'global workspace is read-only', extensions: { code: 'WORKSPACE_READ_ONLY' } }],
      } as never),
      refetch: vi.fn(),
    };
    rerender(
      <MemoryRouter initialEntries={['/workflows/automations']}>
        <AutomationsPage />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('automations-error')).toHaveTextContent(
      '当前工作区为只读状态，无法执行该操作',
    );
    fireEvent.click(screen.getByTestId('automations-retry'));
    expect(h.list.refetch).toHaveBeenCalledTimes(1);

    h.list = {
      data: { automationTriggers: [] },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    };
    rerender(
      <MemoryRouter initialEntries={['/workflows/automations']}>
        <AutomationsPage />
      </MemoryRouter>,
    );
    expect(screen.getByText('暂无自动化触发器')).toBeInTheDocument();
    expect(screen.getByTestId('automations-new-button')).toBeInTheDocument();
  });

  it('按触发类型与启用状态筛选，默认选中首条并展示详情', () => {
    renderPage();

    expect(screen.getByTestId('automation-trigger-item-trigger-1')).toBeInTheDocument();
    expect(screen.getByTestId('automation-trigger-item-webhook-1')).toBeInTheDocument();
    expect(screen.getByTestId('automation-detail-panel')).toHaveTextContent('每日巡检');

    fireEvent.click(screen.getByRole('radio', { name: '定时' }));
    expect(screen.queryByTestId('automation-trigger-item-webhook-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('automation-trigger-item-trigger-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: 'Webhook' }));
    expect(screen.queryByTestId('automation-trigger-item-trigger-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('automation-trigger-item-webhook-1')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: '全部' }));
    fireEvent.click(screen.getByRole('radio', { name: '已停用' }));
    expect(screen.getByTestId('automation-trigger-item-webhook-1')).toBeInTheDocument();
    expect(screen.queryByTestId('automation-trigger-item-trigger-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('automations-count')).toHaveTextContent('共 1 条');
    // 筛选后桌面默认详情同步切换到首条可见触发器
    expect(screen.getByTestId('automation-detail-panel')).toHaveTextContent('告警自动分诊');
  });

  it('列表启停开关调用 updateAutomationTrigger 并刷新', async () => {
    UPDATE.mockResolvedValue({ data: { updateAutomationTrigger: makeTrigger({ enabled: false }) } });
    renderPage();

    fireEvent.click(screen.getByTestId('automation-list-toggle-trigger-1'));

    await waitFor(() => expect(UPDATE).toHaveBeenCalledTimes(1));
    expect(UPDATE).toHaveBeenCalledWith({
      variables: { id: 'trigger-1', input: { enabled: false } },
    });
    expect(mockToast.success).toHaveBeenCalledWith('触发器已停用');
    expect(h.list.refetch).toHaveBeenCalled();
  });

  it('轮换密钥成功后即使列表刷新失败也保留一次性密钥弹窗且不误报轮换失败', async () => {
    ROTATE.mockResolvedValue({
      data: {
        rotateAutomationWebhookSecret: {
          trigger: makeWebhookTrigger({ webhookSecretHint: '...b1c2' }),
          webhookSecret: 'zag_whsec_rotated_once',
        },
      },
    });
    h.list.refetch = vi.fn().mockRejectedValue(new Error('refresh down'));
    renderPage('/workflows/automations?triggerId=webhook-1');

    fireEvent.click(screen.getByTestId('automation-detail-rotate'));
    await waitFor(() =>
      expect(screen.getByTestId('webhook-secret-value')).toHaveTextContent('zag_whsec_rotated_once'),
    );
    expect(ROTATE).toHaveBeenCalledWith({ variables: { id: 'webhook-1' } });
    expect(screen.getByTestId('webhook-secret-warning')).toHaveTextContent('密钥仅展示本次');
    await waitFor(() =>
      expect(mockToast.error).toHaveBeenCalledWith('列表刷新失败，请稍后重试'),
    );
    expect(mockToast.error).not.toHaveBeenCalledWith('轮换密钥失败，请稍后重试');

    fireEvent.click(screen.getByTestId('webhook-secret-acknowledge'));
    await waitFor(() =>
      expect(screen.queryByTestId('webhook-secret-once-dialog')).not.toBeInTheDocument(),
    );
    expect(document.body.textContent).not.toContain('zag_whsec_rotated_once');
  });

  it('创建 Webhook 触发器后列表刷新失败仍立即展示一次性密钥且不误报创建失败', async () => {
    CREATE.mockResolvedValue({
      data: {
        createAutomationTrigger: {
          trigger: makeWebhookTrigger({ id: 'new-webhook-1', name: '新建告警机器人' }),
          webhookSecret: 'zag_whsec_created_once_after_refetch_fail',
        },
      },
    });
    h.list = {
      data: { automationTriggers: [] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockRejectedValue(new Error('refresh down')),
    };
    renderPage();

    fireEvent.click(screen.getByTestId('automations-new-button'));
    fireEvent.click(screen.getByRole('radio', { name: 'Webhook 入站' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新建告警机器人' } });
    fireEvent.change(screen.getByLabelText('已配置工作流'), { target: { value: 'wf-1' } });
    fireEvent.change(screen.getByLabelText('工作目录'), { target: { value: 'wd-1' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('webhook-secret-value')).toHaveTextContent(
        'zag_whsec_created_once_after_refetch_fail',
      ),
    );
    expect(mockToast.success).toHaveBeenCalledWith('触发器已创建');
    expect(mockToast.error).toHaveBeenCalledWith('列表刷新失败，请稍后重试');
    expect(mockToast.error).not.toHaveBeenCalledWith('创建触发器失败，请稍后重试');
    expect(screen.queryByTestId('automation-trigger-form-dialog')).not.toBeInTheDocument();
    expect(h.list.refetch).toHaveBeenCalled();
  });

  it('新建表单 Cron 预览真实后端英文错误展示中文提示', async () => {
    h.list = {
      data: { automationTriggers: [] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    renderPage();
    fireEvent.click(screen.getByTestId('automations-new-button'));
    fireEvent.change(screen.getByLabelText('Cron 表达式'), { target: { value: '*/2 * * * *' } });
    await waitFor(
      () =>
        expect(screen.getByTestId('automation-cron-preview-error')).toHaveTextContent(
          '定时触发最小周期不能短于 5 分钟',
        ),
      { timeout: 2000 },
    );
  });

  it('删除触发器经二次确认后调用 deleteAutomationTrigger', async () => {
    DELETE.mockResolvedValue({ data: { deleteAutomationTrigger: true } });
    renderPage('/workflows/automations?triggerId=webhook-1');

    fireEvent.click(screen.getByTestId('automation-detail-delete'));
    fireEvent.click(screen.getByRole('button', { name: '删除触发器' }));

    await waitFor(() => expect(DELETE).toHaveBeenCalledWith({ variables: { id: 'webhook-1' } }));
    expect(mockToast.success).toHaveBeenCalledWith('触发器已删除');
  });

  it('深链 runId 高亮对应执行记录，未知 triggerId 展示未找到提示', () => {
    h.list = {
      data: { automationTriggers: [webhookTrigger] },
      loading: false,
      error: undefined,
      refetch: vi.fn(),
    };
    installQueries([makeRun({ id: 'run-fail', triggerId: 'webhook-1', status: 'FAILED', error: '失败原因' })]);
    const view = renderPage(
      '/workflows/automations?triggerId=webhook-1&runId=run-fail',
    );
    expect(screen.getByTestId('automation-run-run-fail')).toHaveAttribute(
      'data-highlighted',
      'true',
    );
    view.unmount();

    renderPage('/workflows/automations?triggerId=missing-id');
    expect(screen.getByTestId('automations-trigger-not-found')).toHaveTextContent(
      '未找到该自动化触发器',
    );
  });

  it('全局工作区只读态展示横幅、隐藏新建与写操作按钮并禁用启停开关', () => {
    h.readOnly = true;
    renderPage('/workflows/automations?triggerId=trigger-1');

    expect(screen.getByTestId('automations-readonly-banner')).toHaveTextContent(
      '全局工作区为只读状态',
    );
    expect(screen.queryByTestId('automations-new-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('automation-list-toggle-trigger-1')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByTestId('automation-detail-enabled-switch')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.queryByTestId('automation-detail-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-test')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-delete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-rotate')).not.toBeInTheDocument();
  });
});
