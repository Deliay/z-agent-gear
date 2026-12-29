import { beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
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
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';
import { DEFAULT_PRESETS, makeRun, makeTrigger, makeWebhookTrigger } from '@/components/automation/__tests__/fixtures';

const h = vi.hoisted(() => ({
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
  runs: { items: [] as unknown[], nextCursor: null as string | null, hasNextPage: false },
  runsFetchMore: vi.fn(),
  runsRefetch: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  rotate: vi.fn(),
  create: vi.fn(),
  test: vi.fn(),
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

import AutomationsPage from '../AutomationsPage';

const HOME_DATA = {
  controllers: [
    { id: 'ctrl-1', name: '开发机', status: 'online', hostname: 'dev', type: 'local' },
    { id: 'ctrl-off', name: '离线机', status: 'offline', hostname: 'offline', type: 'local' },
  ],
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

const PREVIEW_RUNS = [
  '2026-12-26T09:00:00+08:00',
  '2026-12-27T09:00:00+08:00',
  '2026-12-28T09:00:00+08:00',
  '2026-12-29T09:00:00+08:00',
  '2026-12-30T09:00:00+08:00',
];

function installQueries() {
  h.useHomeOverview.mockReturnValue({
    data: HOME_DATA,
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  });
  h.runsFetchMore.mockResolvedValue({ data: undefined });
  h.runsRefetch.mockResolvedValue({ data: undefined });
  h.useQuery.mockImplementation(
    (document: unknown, options?: { variables?: Record<string, unknown> }) => {
      if (document === GET_AUTOMATION_TRIGGERS) return h.list;
      if (document === GET_AUTOMATION_WEBHOOK_PRESETS) {
        return {
          data: { automationWebhookPresets: DEFAULT_PRESETS },
          loading: false,
          error: undefined,
        };
      }
      if (document === PREVIEW_CRON_SCHEDULE) {
        const cronExpr = String(options?.variables?.cronExpr ?? '');
        if (cronExpr.includes('*/2')) {
          return {
            data: {
              previewCronSchedule: {
                valid: false,
                error: 'cron interval must be at least 5 minutes',
                nextRuns: [],
                minIntervalSeconds: null,
              },
            },
            loading: false,
            error: undefined,
          };
        }
        return {
          data: {
            previewCronSchedule: {
              valid: true,
              error: null,
              nextRuns: PREVIEW_RUNS,
              minIntervalSeconds: 3600,
            },
          },
          loading: false,
          error: undefined,
        };
      }
      if (document === GET_AUTOMATION_RUNS) {
        return {
          data: { automationRuns: h.runs },
          loading: false,
          error: undefined,
          fetchMore: h.runsFetchMore,
          refetch: h.runsRefetch,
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
    },
  );
}

function installMutations() {
  h.useMutation.mockImplementation((document: unknown) => {
    if (document === UPDATE_AUTOMATION_TRIGGER) return [h.update, { loading: false }];
    if (document === DELETE_AUTOMATION_TRIGGER) return [h.remove, { loading: false }];
    if (document === ROTATE_AUTOMATION_WEBHOOK_SECRET) return [h.rotate, { loading: false }];
    if (document === CREATE_AUTOMATION_TRIGGER) return [h.create, { loading: false }];
    if (document === TEST_AUTOMATION_TRIGGER) return [h.test, { loading: false }];
    return [vi.fn(), { loading: false }];
  });
}

const LONG_URL = `https://example.com/api/webhooks/inbound/${'a'.repeat(140)}?token=${'b'.repeat(40)}`;
const LONG_NAME = `超长无空格自动化触发器名称${'x'.repeat(90)}`;

describe('AutomationsPage 真实浏览器交互（L2 browser）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.readOnly = false;
    h.list = {
      data: { automationTriggers: [makeTrigger(), makeWebhookTrigger()] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    h.runs = { items: [], nextCursor: null, hasNextPage: false };
    h.update.mockResolvedValue({ data: { updateAutomationTrigger: makeTrigger({ enabled: false }) } });
    h.remove.mockResolvedValue({ data: { deleteAutomationTrigger: true } });
    installQueries();
    installMutations();
  });

  it('375px 窄视口列表/详情无横向溢出，类型筛选与深链返回列表真实可用', async () => {
    await setViewport({ width: 375, height: 812 });
    const longWebhook = makeWebhookTrigger({
      name: LONG_NAME,
      webhookUrl: LONG_URL,
      payloadTemplate: `超长模板：${'w'.repeat(400)} {{payload.title}}`,
    });
    h.list.data = {
      automationTriggers: [
        makeTrigger({ name: `定时任务${'t'.repeat(80)}` }),
        longWebhook,
      ],
    };
    h.runs = {
      items: [
        makeRun({
          id: 'run-fail',
          triggerId: 'webhook-1',
          status: 'FAILED',
          errorCode: 'TARGET_CONTROLLER_OFFLINE',
          error: '目标控制器离线或已删除',
          createdResourceType: null,
          createdResourceId: null,
        }),
        makeRun({ id: 'run-ok', triggerId: 'webhook-1' }),
      ],
      nextCursor: 'cursor-1',
      hasNextPage: true,
    };

    const screen = await renderWithProviders(<AutomationsPage />, {
      initialEntries: ['/workflows/automations?triggerId=webhook-1&runId=run-fail'],
      withToaster: false,
    });

    await expect.element(screen.getByTestId('automation-detail-webhook-url')).toBeVisible();
    expect(screen.getByTestId('automation-detail-webhook-url').element().textContent).toBe(
      LONG_URL,
    );
    const highlighted = screen.getByTestId('automation-run-run-fail').element();
    expect(highlighted.getAttribute('data-highlighted')).toBe('true');
    expect(highlighted.textContent).toContain('目标控制器离线或已删除');
    expectNoHorizontalOverflow(document.documentElement);

    // 移动端详情返回列表
    await screen.getByTestId('automations-back-to-list').click();
    await expect.element(screen.getByTestId('automation-trigger-list')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    // 类型筛选：定时 / Webhook / 全部
    await page.getByRole('radio', { name: '定时', exact: true }).click();
    await expect.element(screen.getByTestId('automation-trigger-list')).toBeVisible();
    expect(screen.getByTestId('automations-count').element().textContent).toContain('共 1 条');
    await page.getByRole('radio', { name: 'Webhook', exact: true }).click();
    await expect.element(screen.getByTestId('automation-trigger-item-webhook-1')).toBeVisible();
    await page.getByRole('radio', { name: '全部', exact: true }).click();
    expect(screen.getByTestId('automations-count').element().textContent).toContain('共 2 条');
    expectNoHorizontalOverflow(document.documentElement);

    // 点击触发器选择（更新 URL）并查看详情
    await screen.getByTestId('automation-trigger-select-webhook-1').click();
    await expect.element(screen.getByTestId('automation-detail-panel')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('加载中骨架态真实浏览器渲染且 375px 无溢出', async () => {
    await setViewport({ width: 375, height: 812 });
    h.list = {
      data: undefined,
      loading: true,
      error: undefined,
      refetch: vi.fn(),
    };
    const screen = await renderWithProviders(<AutomationsPage />, { withToaster: false });
    await expect.element(screen.getByTestId('automations-skeleton')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('加载失败错误态可重试且 375px 无溢出', async () => {
    await setViewport({ width: 375, height: 812 });
    h.list = {
      data: undefined,
      loading: false,
      error: { message: 'network down' },
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    const screen = await renderWithProviders(<AutomationsPage />, { withToaster: false });
    await expect.element(screen.getByTestId('automations-error')).toBeVisible();
    await screen.getByTestId('automations-retry').click();
    expect(h.list.refetch).toHaveBeenCalledTimes(1);
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('空态真实浏览器渲染并可打开新建表单（375px 弹窗无溢出）', async () => {
    await setViewport({ width: 375, height: 812 });
    h.list = {
      data: { automationTriggers: [] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    const screen = await renderWithProviders(<AutomationsPage />, { withToaster: false });
    await expect.element(screen.getByText('暂无自动化触发器')).toBeVisible();
    await screen.getByTestId('automations-new-button').click();
    await expect.element(screen.getByTestId('automation-trigger-form-dialog')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('automation-trigger-form-dialog').element() as HTMLElement,
    );
  });

  it('新建 Cron 表单实时预览与报错、快捷预设、目标选择与提交闭环（375px 弹窗无溢出）', async () => {
    await setViewport({ width: 375, height: 900 });
    const created = makeTrigger({
      id: 'new-cron',
      name: '工作日巡检',
      cronExpr: '0 9 * * 1-5',
    });
    h.list = {
      data: { automationTriggers: [] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    h.create.mockResolvedValue({
      data: { createAutomationTrigger: { trigger: created, webhookSecret: null } },
    });

    const screen = await renderWithProviders(<AutomationsPage />, { withToaster: false });
    await screen.getByTestId('automations-new-button').click();
    await expect.element(screen.getByTestId('automation-trigger-form-dialog')).toBeVisible();
    expect(
      document.querySelectorAll('[data-testid="automation-cron-preview-time"]'),
    ).toHaveLength(5);
    expectNoHorizontalOverflow(document.documentElement);

    await page.getByLabelText('名称').fill('工作日巡检');
    await page.getByLabelText('Cron 表达式').fill('*/2 * * * *');
    await expect
      .element(screen.getByTestId('automation-cron-preview-error'))
      .toHaveTextContent('定时触发最小周期不能短于 5 分钟');
    expectNoHorizontalOverflow(document.documentElement);

    await screen.getByTestId('cron-preset-weekdays-0900').click();
    expect((page.getByLabelText('Cron 表达式').element() as HTMLInputElement).value).toBe(
      '0 9 * * 1-5',
    );
    await vi.waitFor(() => {
      expect(document.querySelector('[data-testid="automation-cron-preview-error"]')).toBeNull();
      expect(
        document.querySelectorAll('[data-testid="automation-cron-preview-time"]'),
      ).toHaveLength(5);
    });

    // 目标时区 Asia/Shanghai（浏览器常为 UTC）：按目标时区展示 +08:00 运行时间
    await page.getByLabelText('时区').fill('Asia/Shanghai');
    await vi.waitFor(() =>
      expect(
        document.querySelector('[data-testid="automation-cron-preview-time"]')?.textContent,
      ).toContain('2026-12-26 09:00:00 (GMT+8)'),
    );
    expect(
      document.querySelector('[data-testid="automation-cron-preview-time"]')?.textContent,
    ).not.toContain('17:00:00');

    await userEvent.selectOptions(
      page.getByLabelText('已配置工作流').element() as HTMLSelectElement,
      'wf-1',
    );
    await userEvent.selectOptions(
      page.getByLabelText('工作目录').element() as HTMLSelectElement,
      'wd-1',
    );
    await screen.getByRole('button', { name: '插入占位符 {{trigger.name}}' }).click();
    expect(
      (screen.getByTestId('automation-form-payload-template').element() as HTMLTextAreaElement)
        .value,
    ).toBe('{{trigger.name}}');
    const longTemplate = `{{trigger.name}}${'x'.repeat(600)}`;
    await screen.getByTestId('automation-form-payload-template').fill(longTemplate);
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      screen.getByTestId('automation-trigger-form-dialog').element() as HTMLElement,
    );

    await screen.getByTestId('automation-form-submit').click();
    await vi.waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create.mock.calls[0]?.[0]).toMatchObject({
      variables: {
        input: {
          name: '工作日巡检',
          kind: 'CRON',
          enabled: true,
          cronExpr: '0 9 * * 1-5',
          targetKind: 'WORKFLOW',
          targetConfig: {
            workflow: {
              configuredWorkflowId: 'wf-1',
              workingDirectoryId: 'wd-1',
              instanceNameTemplate: null,
              createWorkflowWorktree: false,
              autoCompleteFirstHumanNode: true,
            },
          },
          payloadTemplate: longTemplate,
          cooldownSec: 0,
          dedupeKeyExpr: null,
          dedupeWindowSec: 0,
        },
      },
    });
    await expect.element(screen.getByTestId('automation-trigger-form-dialog')).not.toBeInTheDocument();
  });

  it('Webhook 详情执行历史、手动测试预览/试跑、密钥轮换一次性展示与关闭不可回显', async () => {
    await setViewport('DESKTOP');
    const webhook = makeWebhookTrigger();
    h.list.data = { automationTriggers: [webhook] };
    h.runs = {
      items: [
        makeRun({ id: 'run-fail', triggerId: 'webhook-1', status: 'FAILED', error: '失败原因' }),
        makeRun({ id: 'run-ok', triggerId: 'webhook-1' }),
      ],
      nextCursor: 'cursor-1',
      hasNextPage: true,
    };
    h.test
      .mockResolvedValueOnce({
        data: {
          testAutomationTrigger: {
            dryRun: true,
            renderedPrompt: '处理告警：HighCPU',
            truncated: true,
            extractedDedupeKey: 'alert:high-cpu',
            run: null,
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          testAutomationTrigger: {
            dryRun: false,
            renderedPrompt: '处理告警：HighCPU',
            truncated: false,
            extractedDedupeKey: null,
            run: {
              id: 'run-manual',
              triggerId: 'webhook-1',
              workspaceId: 'ws-1',
              source: 'MANUAL_TEST',
              status: 'SUCCEEDED',
              sourceSummary: '手动测试触发',
              dedupeKey: null,
              createdResourceType: 'SESSION',
              createdResourceId: 'session-9',
              errorCode: null,
              error: null,
              durationMs: 120,
              createdAt: '2026-12-25T04:00:00.000Z',
            },
          },
        },
      });
    h.rotate.mockResolvedValue({
      data: {
        rotateAutomationWebhookSecret: {
          trigger: makeWebhookTrigger({ webhookSecretHint: '...d4e5' }),
          webhookSecret: 'zag_whsec_browser_rotated',
        },
      },
    });

    const screen = await renderWithProviders(<AutomationsPage />, {
      initialEntries: ['/workflows/automations?triggerId=webhook-1&runId=run-fail'],
      withToaster: false,
    });

    await expect.element(screen.getByTestId('automation-detail-panel')).toBeVisible();
    expect(screen.getByTestId('automation-run-run-fail').element().getAttribute('data-highlighted')).toBe(
      'true',
    );
    expect(
      screen.getByTestId('automation-run-resource-link-run-ok').element().getAttribute('href'),
    ).toBe('/sessions/session-1');

    // 历史加载更多
    await screen.getByTestId('automation-runs-load-more').click();
    await vi.waitFor(() => expect(h.runsFetchMore).toHaveBeenCalledTimes(1));
    expect(h.runsFetchMore.mock.calls[0]?.[0]).toMatchObject({
      variables: { triggerId: 'webhook-1', first: 20, after: 'cursor-1' },
    });

    // 手动测试弹窗
    await screen.getByTestId('automation-detail-test').click();
    await expect.element(screen.getByTestId('test-automation-trigger-dialog')).toBeVisible();
    await screen.getByTestId('automation-test-load-preset-gitlab-mr-issue').click();
    expect(
      (screen.getByTestId('automation-test-sample-payload').element() as HTMLTextAreaElement)
        .value,
    ).toContain('merge_request');
    await screen.getByTestId('automation-test-preview-button').click();
    await expect
      .element(screen.getByTestId('automation-test-rendered-prompt'))
      .toHaveTextContent('处理告警：HighCPU');
    await expect.element(screen.getByTestId('automation-test-truncated')).toBeVisible();
    expect(screen.getByTestId('automation-test-dedupe-key').element().textContent).toContain(
      'alert:high-cpu',
    );
    await screen.getByTestId('automation-test-execute-button').click();
    await expect.element(screen.getByTestId('automation-test-run-status')).toHaveTextContent('成功');
    expect(
      screen.getByTestId('automation-test-resource-link').element().getAttribute('href'),
    ).toBe('/sessions/session-9');
    await vi.waitFor(() => expect(h.runsRefetch).toHaveBeenCalled());
    await screen.getByTestId('automation-test-close').click();
    await expect.element(screen.getByTestId('test-automation-trigger-dialog')).not.toBeInTheDocument();

    // 轮换密钥：一次性展示 + 关闭后不再回显
    await screen.getByTestId('automation-detail-rotate').click();
    await expect
      .element(screen.getByTestId('webhook-secret-value'))
      .toHaveTextContent('zag_whsec_browser_rotated');
    expect(screen.getByTestId('webhook-secret-warning').element().textContent).toContain(
      '密钥仅展示本次',
    );
    await screen.getByTestId('webhook-secret-acknowledge').click();
    await expect
      .element(screen.getByTestId('webhook-secret-once-dialog'))
      .not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(document.body.textContent).not.toContain('zag_whsec_browser_rotated'),
    );
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('全局工作区只读态禁用写操作且 375px 无溢出', async () => {
    await setViewport({ width: 375, height: 900 });
    h.readOnly = true;
    h.list.data = { automationTriggers: [makeTrigger(), makeWebhookTrigger()] };
    const readonlyView = await renderWithProviders(<AutomationsPage />, {
      initialEntries: ['/workflows/automations?triggerId=webhook-1'],
      withToaster: false,
    });
    await expect.element(readonlyView.getByTestId('automations-readonly-banner')).toBeVisible();
    for (const hiddenTestId of [
      'automations-new-button',
      'automation-detail-edit',
      'automation-detail-test',
      'automation-detail-rotate',
      'automation-detail-delete',
    ]) {
      expect(document.querySelector(`[data-testid="${hiddenTestId}"]`)).toBeNull();
    }
    expect(
      readonlyView
        .getByTestId('automation-detail-enabled-switch')
        .element()
        .getAttribute('aria-disabled'),
    ).toBe('true');
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('后台刷新 loading 不卸载编辑表单与输入', async () => {
    await setViewport('DESKTOP');
    h.readOnly = false;
    h.list = {
      data: { automationTriggers: [makeTrigger()] },
      loading: false,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    const editView = await renderWithProviders(<AutomationsPage />, {
      initialEntries: ['/workflows/automations?triggerId=trigger-1'],
      withToaster: false,
    });
    await editView.getByTestId('automation-detail-edit').click();
    await expect.element(editView.getByTestId('automation-trigger-form-dialog')).toBeVisible();
    await page.getByLabelText('名称').fill('编辑中的新名称');

    h.list = {
      data: { automationTriggers: [makeTrigger()] },
      loading: true,
      error: undefined,
      refetch: vi.fn().mockResolvedValue({ data: undefined }),
    };
    editView.rerender(<AutomationsPage />);

    await expect.element(editView.getByTestId('automation-trigger-form-dialog')).toBeVisible();
    expect((page.getByLabelText('名称').element() as HTMLInputElement).value).toBe(
      '编辑中的新名称',
    );
  });
});
