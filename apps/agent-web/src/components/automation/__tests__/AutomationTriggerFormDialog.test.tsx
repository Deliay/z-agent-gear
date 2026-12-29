import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  CREATE_AUTOMATION_TRIGGER,
  PREVIEW_CRON_SCHEDULE,
  UPDATE_AUTOMATION_TRIGGER,
} from '@/graphql/automation';
import { GET_ACP_CAPABILITIES } from '@/graphql/queries';
import { GET_BOTS } from '@/graphql/bot';
import { GET_WORKGROUP_SUMMARIES } from '@/graphql/workgroup';
import type { HomeOverviewData } from '@/graphql/types';
import { DEFAULT_PRESETS, makeSessionTargetConfig, makeTrigger, makeWebhookTrigger } from './fixtures';

const { h, mockToast } = vi.hoisted(() => ({
  h: {
    useQuery: vi.fn(),
    useMutation: vi.fn(),
    useHomeOverview: vi.fn(),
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

vi.mock('sonner', () => ({ toast: mockToast }));

import AutomationTriggerFormDialog from '../AutomationTriggerFormDialog';

const CREATE = vi.fn();
const UPDATE = vi.fn();

const PREVIEW_NEXT_RUNS = [
  '2026-12-26T09:00:00+08:00',
  '2026-12-27T09:00:00+08:00',
  '2026-12-28T09:00:00+08:00',
  '2026-12-29T09:00:00+08:00',
  '2026-12-30T09:00:00+08:00',
];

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
    {
      id: 'wd-2',
      controllerId: 'ctrl-1',
      name: '前端仓库',
      path: '/web',
      isEnabled: true,
      isGitRepo: true,
      worktrees: [],
    },
    {
      id: 'wd-disabled',
      controllerId: 'ctrl-1',
      name: '停用仓库',
      path: '/disabled',
      isEnabled: false,
      isGitRepo: true,
      worktrees: [],
    },
    {
      id: 'wd-off',
      controllerId: 'ctrl-off',
      name: '离线仓库',
      path: '/offline',
      isEnabled: true,
      isGitRepo: true,
      worktrees: [],
    },
  ],
  configuredWorkflows: [
    { id: 'wf-1', name: '发布流水线', controllerId: 'ctrl-1' },
    { id: 'wf-off', name: '离线流水线', controllerId: 'ctrl-off' },
  ],
} as unknown as HomeOverviewData;

function installQueries() {
  h.useHomeOverview.mockReturnValue({
    data: HOME_DATA,
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  });
  h.useQuery.mockImplementation(
    (document: unknown, options?: { variables?: Record<string, unknown>; skip?: boolean }) => {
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
              nextRuns: PREVIEW_NEXT_RUNS,
              minIntervalSeconds: 3600,
            },
          },
          loading: false,
          error: undefined,
        };
      }
      if (document === GET_WORKGROUP_SUMMARIES) {
        return {
          data: { workgroupSummaries: [{ id: 'wg-1', name: '运维值班组' }] },
          loading: false,
          error: undefined,
        };
      }
      if (document === GET_BOTS) {
        return {
          data: {
            bots: [
              { id: 'bot-1', name: '值班助手', scope: 'WORKSPACE', controllerOnline: null },
              { id: 'bot-2', name: '项目助手', scope: 'PROJECT', controllerOnline: false },
            ],
          },
          loading: false,
          error: undefined,
        };
      }
      if (document === GET_ACP_CAPABILITIES) {
        return {
          data: {
            acpCapabilities: [
              { type: 'opencode', available: true, version: '1.0.0', checkedAt: null },
            ],
          },
          loading: false,
          error: undefined,
        };
      }
      return { data: undefined, loading: false, error: undefined };
    },
  );
}

function installMutations() {
  h.useMutation.mockImplementation((document: unknown) => {
    if (document === CREATE_AUTOMATION_TRIGGER) return [CREATE, { loading: false }];
    if (document === UPDATE_AUTOMATION_TRIGGER) return [UPDATE, { loading: false }];
    return [vi.fn(), { loading: false }];
  });
}

function renderForm(
  props: Partial<React.ComponentProps<typeof AutomationTriggerFormDialog>> = {},
) {
  return render(
    <AutomationTriggerFormDialog
      open
      onOpenChange={vi.fn()}
      trigger={null}
      presets={DEFAULT_PRESETS}
      onSaved={vi.fn()}
      {...props}
    />,
  );
}

describe('AutomationTriggerFormDialog 新建/编辑触发器表单', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installQueries();
    installMutations();
  });

  it('新建 CRON 触发器：快捷预设、实时未来 5 次预览、占位符插入与目标配置提交', async () => {
    const onSaved = vi.fn().mockResolvedValue(undefined);
    CREATE.mockResolvedValue({
      data: {
        createAutomationTrigger: {
          trigger: makeTrigger({
            id: 'new-trigger',
            name: '每日巡检',
            cronExpr: '*/15 * * * *',
          }),
          webhookSecret: null,
        },
      },
    });
    renderForm({ onSaved });

    expect(screen.getByRole('radio', { name: '定时触发（Cron）' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByLabelText('Cron 表达式')).toHaveValue('0 9 * * *');

    // 目标时区与浏览器时区解耦：按目标时区 Asia/Shanghai 展示 +08:00 运行时间
    fireEvent.change(screen.getByLabelText('时区'), { target: { value: 'Asia/Shanghai' } });
    await waitFor(() =>
      expect(screen.getAllByTestId('automation-cron-preview-time')[0]).toHaveTextContent(
        '2026-12-26 09:00:00 (GMT+8)',
      ),
    );
    expect(screen.getAllByTestId('automation-cron-preview-time')).toHaveLength(5);

    fireEvent.click(screen.getByTestId('cron-preset-every-15-minutes'));
    expect(screen.getByLabelText('Cron 表达式')).toHaveValue('*/15 * * * *');

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '每日巡检' } });
    fireEvent.change(screen.getByLabelText('已配置工作流'), { target: { value: 'wf-1' } });
    const directorySelect = screen.getByLabelText('工作目录') as HTMLSelectElement;
    const directoryValues = Array.from(directorySelect.options).map((option) => option.value);
    expect(directoryValues).toContain('wd-1');
    expect(directoryValues).toContain('wd-2');
    expect(directoryValues).not.toContain('wd-disabled');
    expect(directoryValues).not.toContain('wd-off');
    fireEvent.change(directorySelect, { target: { value: 'wd-1' } });
    fireEvent.click(
      screen.getByRole('button', { name: '插入占位符 {{trigger.name}}' }),
    );
    expect(screen.getByTestId('automation-form-payload-template')).toHaveValue(
      '{{trigger.name}}',
    );

    const timezone = (screen.getByLabelText('时区') as HTMLInputElement).value;
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() => expect(CREATE).toHaveBeenCalledTimes(1));
    expect(CREATE).toHaveBeenCalledWith({
      variables: {
        input: {
          name: '每日巡检',
          description: null,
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
          payloadTemplate: '{{trigger.name}}',
          cooldownSec: 0,
          kind: 'CRON',
          enabled: true,
          cronExpr: '*/15 * * * *',
          timezone,
          dedupeKeyExpr: null,
          dedupeWindowSec: 0,
        },
      },
    });
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({
        trigger: expect.objectContaining({ id: 'new-trigger' }),
        webhookSecret: null,
        mode: 'create',
      }),
    );
  });

  it('Cron 预览返回不合法时阻止提交并展示错误提示', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '高频表达式' } });
    fireEvent.change(screen.getByLabelText('Cron 表达式'), {
      target: { value: '*/2 * * * *' },
    });

    await waitFor(() =>
      expect(screen.getByTestId('automation-cron-preview-error')).toHaveTextContent(
        '定时触发最小周期不能短于 5 分钟',
      ),
    );

    fireEvent.change(screen.getByLabelText('已配置工作流'), { target: { value: 'wf-1' } });
    fireEvent.change(screen.getByLabelText('工作目录'), { target: { value: 'wd-1' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('automation-form-error')).toHaveTextContent(
        '定时触发最小周期不能短于 5 分钟',
      ),
    );
    expect(CREATE).not.toHaveBeenCalled();
  });

  it('快速连续修改 Cron 表达式仅以防抖后的最终稳定值请求预览（cache-first，防抖 300ms）', () => {
    renderForm();
    vi.useFakeTimers();
    try {
      h.useQuery.mockClear();
      const previewCalls = () =>
        h.useQuery.mock.calls
          .filter(([document]) => document === PREVIEW_CRON_SCHEDULE)
          .map(([, options]) => options as { variables?: { cronExpr?: string }; fetchPolicy?: string; notifyOnNetworkStatusChange?: boolean });

      fireEvent.change(screen.getByLabelText('Cron 表达式'), { target: { value: '1 * * * *' } });
      fireEvent.change(screen.getByLabelText('Cron 表达式'), { target: { value: '1 2 * * *' } });
      fireEvent.change(screen.getByLabelText('Cron 表达式'), { target: { value: '1 2 3 * *' } });

      const cronValues = () => previewCalls().map((call) => call.variables?.cronExpr);
      expect(cronValues().filter((value) => value !== '0 9 * * *')).toEqual([]);

      act(() => {
        vi.advanceTimersByTime(299);
      });
      expect(cronValues().filter((value) => value !== '0 9 * * *')).toEqual([]);

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(cronValues()).toContain('1 2 3 * *');
      expect(cronValues()).not.toContain('1 * * * *');
      expect(cronValues()).not.toContain('1 2 * * *');

      const latestPreviewOptions = previewCalls().at(-1);
      expect(latestPreviewOptions?.fetchPolicy).toBe('cache-first');
      expect(latestPreviewOptions?.notifyOnNetworkStatusChange).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('Webhook 预设一键填充、鉴权模式切换归一，并创建返回一次性密钥', async () => {
    const onSaved = vi.fn().mockResolvedValue(undefined);
    CREATE.mockResolvedValue({
      data: {
        createAutomationTrigger: {
          trigger: makeWebhookTrigger({ id: 'wh-new' }),
          webhookSecret: 'zag_whsec_once_secret',
        },
      },
    });
    renderForm({ onSaved });

    fireEvent.click(screen.getByRole('radio', { name: 'Webhook 入站' }));
    expect(screen.getByTestId('automation-preset-gitlab-mr-issue')).toBeInTheDocument();
    expect(screen.getByTestId('automation-preset-linear-issue')).toBeInTheDocument();
    expect(screen.getByTestId('automation-preset-jira-issue')).toBeInTheDocument();
    expect(screen.getByTestId('automation-preset-monitoring-alert')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'HMAC-SHA256 签名' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByLabelText('校验请求头')).toHaveValue('X-ZAG-Signature-256');

    // 缺省头随鉴权模式自动归一
    fireEvent.click(screen.getByRole('radio', { name: '令牌校验' }));
    expect(screen.getByLabelText('校验请求头')).toHaveValue('Authorization');
    expect(screen.queryByLabelText('签名格式')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'HMAC-SHA256 签名' }));
    expect(screen.getByLabelText('校验请求头')).toHaveValue('X-ZAG-Signature-256');
    expect(screen.getByLabelText('签名格式')).toHaveValue('SHA256_HEX_PREFIXED');

    // GitLab 预设一键填充
    fireEvent.click(screen.getByTestId('automation-preset-gitlab-mr-issue'));
    expect(screen.getByRole('radio', { name: '令牌校验' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByLabelText('校验请求头')).toHaveValue('X-Gitlab-Token');
    expect(screen.getByLabelText('幂等去重键表达式')).toHaveValue(
      'gitlab:{{payload.object_kind}}:{{payload.project.id}}:{{payload.object_attributes.iid}}',
    );
    expect(screen.getByLabelText('去重时间窗口')).toHaveValue(300);
    expect(screen.getByLabelText('冷却时间')).toHaveValue(0);
    expect(screen.getByLabelText('频率限制')).toHaveValue(30);
    expect(screen.getByTestId('automation-form-payload-template')).toHaveValue(
      'GitLab {{payload.object_kind}}：{{payload.object_attributes.title}}',
    );

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '告警机器人' } });
    fireEvent.click(screen.getByRole('radio', { name: '新建会话' }));
    fireEvent.change(screen.getByLabelText('目标控制器'), { target: { value: 'ctrl-1' } });
    fireEvent.change(screen.getByLabelText('工作目录'), { target: { value: 'wd-1' } });
    await waitFor(() => expect(screen.getByLabelText('执行环境')).toHaveValue('opencode'));
    fireEvent.change(screen.getByLabelText('会话标题模板'), {
      target: { value: '告警-{{trigger.name}}' },
    });

    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() => expect(CREATE).toHaveBeenCalledTimes(1));
    expect(CREATE).toHaveBeenCalledWith({
      variables: {
        input: {
          name: '告警机器人',
          description: null,
          targetKind: 'SESSION',
          targetConfig: {
            session: {
              controllerId: 'ctrl-1',
              workingDirectoryId: 'wd-1',
              acpServerType: 'opencode',
              modelId: null,
              modeId: null,
              titleTemplate: '告警-{{trigger.name}}',
              initNewWorktree: false,
              systemPrompt: null,
            },
          },
          payloadTemplate: 'GitLab {{payload.object_kind}}：{{payload.object_attributes.title}}',
          cooldownSec: 0,
          kind: 'WEBHOOK',
          enabled: true,
          authMode: 'BEARER_TOKEN',
          signatureHeader: 'X-Gitlab-Token',
          signatureFormat: null,
          rateLimitPerMinute: 30,
          dedupeKeyExpr:
            'gitlab:{{payload.object_kind}}:{{payload.project.id}}:{{payload.object_attributes.iid}}',
          dedupeWindowSec: 300,
        },
      },
    });
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({
        trigger: expect.objectContaining({ id: 'wh-new' }),
        webhookSecret: 'zag_whsec_once_secret',
        mode: 'create',
      }),
    );
  });

  it('编辑态锁定触发类型，提交 updateAutomationTrigger 且不传 kind', async () => {
    const onSaved = vi.fn().mockResolvedValue(undefined);
    const existing = makeWebhookTrigger({ name: '旧名称' });
    UPDATE.mockResolvedValue({
      data: { updateAutomationTrigger: makeWebhookTrigger({ name: '新名称' }) },
    });
    renderForm({ trigger: existing, onSaved });

    expect(screen.getByTestId('automation-form-kind-locked')).toHaveTextContent(
      '创建后触发类型不可更改',
    );
    expect(screen.queryByRole('radio', { name: '定时触发（Cron）' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('名称')).toHaveValue('旧名称');
    expect(screen.getByLabelText('校验请求头')).toHaveValue('X-ZAG-Signature-256');
    expect(screen.getByLabelText('幂等去重键表达式')).toHaveValue('alert:{{payload.ruleId}}');
    expect(screen.getByLabelText('目标控制器')).toHaveValue('ctrl-1');

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '新名称' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() => expect(UPDATE).toHaveBeenCalledTimes(1));
    const call = UPDATE.mock.calls[0]?.[0] as {
      variables: { id: string; input: Record<string, unknown> };
    };
    expect(call.variables.id).toBe('webhook-1');
    expect(call.variables.input).toMatchObject({
      name: '新名称',
      description: '接收监控告警并创建排查会话',
      enabled: true,
      targetKind: 'SESSION',
      targetConfig: {
        session: {
          controllerId: 'ctrl-1',
          workingDirectoryId: 'wd-1',
          acpServerType: 'opencode',
          modelId: null,
          modeId: null,
          titleTemplate: null,
          initNewWorktree: false,
          systemPrompt: null,
        },
      },
      payloadTemplate: '处理告警：{{payload.alerts[0].labels.alertname}}',
      cooldownSec: 60,
      authMode: 'HMAC_SHA256',
      signatureHeader: 'X-ZAG-Signature-256',
      signatureFormat: 'SHA256_HEX_PREFIXED',
      rateLimitPerMinute: 30,
      dedupeKeyExpr: 'alert:{{payload.ruleId}}',
      dedupeWindowSec: 300,
    });
    expect(call.variables.input).not.toHaveProperty('kind');
    await waitFor(() =>
      expect(onSaved).toHaveBeenCalledWith({
        trigger: expect.objectContaining({ name: '新名称' }),
        webhookSecret: null,
        mode: 'edit',
      }),
    );
  });

  it('工作组与 Bot 目标选择器展示可用选项并按目标类型构建配置', async () => {
    const onSaved = vi.fn().mockResolvedValue(undefined);
    CREATE.mockResolvedValue({
      data: {
        createAutomationTrigger: {
          trigger: makeTrigger({ id: 'wg-trigger', targetKind: 'WORKGROUP' }),
          webhookSecret: null,
        },
      },
    });
    renderForm({ onSaved });

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '值班派发' } });
    fireEvent.click(screen.getByRole('radio', { name: '工作组' }));
    await waitFor(() =>
      expect(screen.getByRole('option', { name: '运维值班组' })).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText('工作组'), { target: { value: 'wg-1' } });
    fireEvent.change(screen.getByLabelText('主题模板'), { target: { value: '告警：{{trigger.name}}' } });
    fireEvent.change(screen.getByLabelText('接收角色 slug'), {
      target: { value: 'orchestrator, reviewer' },
    });
    fireEvent.change(screen.getByLabelText('投递方式'), { target: { value: 'INTERRUPT' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() => expect(CREATE).toHaveBeenCalledTimes(1));
    expect(CREATE.mock.calls[0]?.[0]).toMatchObject({
      variables: {
        input: {
          targetKind: 'WORKGROUP',
          targetConfig: {
            workgroup: {
              workgroupId: 'wg-1',
              subjectTemplate: '告警：{{trigger.name}}',
              receiverSlugs: ['orchestrator', 'reviewer'],
              delivery: 'INTERRUPT',
            },
          },
        },
      },
    });
  });

  it('会话目标目录选择器仅展示在线控制器下已启用目录；编辑存量离线绑定时保留当前项并显式标注', () => {
    const { unmount } = renderForm();
    fireEvent.click(screen.getByRole('radio', { name: '新建会话' }));
    fireEvent.change(screen.getByLabelText('目标控制器'), { target: { value: 'ctrl-off' } });
    const offlineDirectorySelect = screen.getByLabelText('工作目录') as HTMLSelectElement;
    expect(Array.from(offlineDirectorySelect.options).map((option) => option.value)).toEqual(['']);
    expect(screen.getByText(/目标控制器当前离线，暂无可用工作目录/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('目标控制器'), { target: { value: 'ctrl-1' } });
    const onlineDirectorySelect = screen.getByLabelText('工作目录') as HTMLSelectElement;
    const onlineValues = Array.from(onlineDirectorySelect.options).map((option) => option.value);
    expect(onlineValues).toEqual(['', 'wd-1', 'wd-2']);
    unmount();

    const existing = makeWebhookTrigger({
      targetConfig: {
        workflow: null,
        session: makeSessionTargetConfig({
          controllerId: 'ctrl-off',
          workingDirectoryId: 'wd-off',
          controllerName: '离线机',
          workingDirectoryName: '离线仓库',
        }),
        workgroup: null,
        bot: null,
      },
    });
    renderForm({ trigger: existing });
    const keptSelect = screen.getByLabelText('工作目录') as HTMLSelectElement;
    expect(keptSelect.value).toBe('wd-off');
    const keptOption = Array.from(keptSelect.options).find((option) => option.value === 'wd-off');
    expect(keptOption?.textContent).toContain('（控制器离线）');
  });

  it('表单提交后端拒绝的 Apollo v4 CombinedGraphQLErrors 错误码映射为中文提示', async () => {
    CREATE.mockRejectedValue(
      new CombinedGraphQLErrors({
        errors: [
          {
            message: 'cron interval must be at least 5 minutes',
            extensions: { code: 'AUTOMATION_CRON_INTERVAL_TOO_SHORT' },
          },
        ],
      } as never),
    );
    renderForm();

    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '后端拒绝' } });
    fireEvent.change(screen.getByLabelText('已配置工作流'), { target: { value: 'wf-1' } });
    fireEvent.change(screen.getByLabelText('工作目录'), { target: { value: 'wd-1' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('automation-form-error')).toHaveTextContent(
        '定时触发最小周期不能短于 5 分钟',
      ),
    );
    expect(mockToast.error).toHaveBeenCalledWith('定时触发最小周期不能短于 5 分钟');
  });

  it('缺少目标配置时阻止提交并展示校验错误', async () => {
    renderForm();
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '未绑定目标' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));

    await waitFor(() =>
      expect(screen.getByTestId('automation-form-error')).toHaveTextContent(
        '请选择已配置工作流',
      ),
    );
    expect(CREATE).not.toHaveBeenCalled();
  });

  it('限流上限越界与请求头非法给出明确中文校验提示', async () => {
    renderForm();
    fireEvent.click(screen.getByRole('radio', { name: 'Webhook 入站' }));
    fireEvent.change(screen.getByLabelText('名称'), { target: { value: '非法配置' } });
    fireEvent.change(screen.getByLabelText('校验请求头'), { target: { value: 'bad header!' } });
    fireEvent.change(screen.getByLabelText('已配置工作流'), { target: { value: 'wf-1' } });
    fireEvent.change(screen.getByLabelText('工作目录'), { target: { value: 'wd-1' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('automation-form-error')).toHaveTextContent(
        '校验请求头名称不合法',
      ),
    );

    fireEvent.change(screen.getByLabelText('校验请求头'), { target: { value: 'X-Custom-Signature' } });
    fireEvent.change(screen.getByLabelText('频率限制'), { target: { value: '999' } });
    fireEvent.click(screen.getByTestId('automation-form-submit'));
    await waitFor(() =>
      expect(screen.getByTestId('automation-form-error')).toHaveTextContent(
        '限流上限需为 1~300 的整数',
      ),
    );
    expect(CREATE).not.toHaveBeenCalled();
  });
});
