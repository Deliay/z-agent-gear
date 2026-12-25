import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { GET_AUTOMATION_RUNS, PREVIEW_CRON_SCHEDULE } from '@/graphql/automation';
import { makeTrigger, makeWebhookTrigger } from './fixtures';

const h = vi.hoisted(() => ({
  useQuery: vi.fn(),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => h.useQuery(...args),
}));

import AutomationTriggerDetailPanel from '../AutomationTriggerDetailPanel';

const callbacks = {
  onEdit: vi.fn(),
  onToggleEnabled: vi.fn(),
  onRotateSecret: vi.fn(),
  onTest: vi.fn(),
  onDelete: vi.fn().mockResolvedValue(undefined),
};

const clipboardWriteText = vi.fn().mockResolvedValue(undefined);

function renderPanel(
  props: Partial<React.ComponentProps<typeof AutomationTriggerDetailPanel>> = {},
) {
  return render(
    <MemoryRouter>
      <AutomationTriggerDetailPanel trigger={makeTrigger()} {...callbacks} {...props} />
    </MemoryRouter>,
  );
}

function installQueries(previewValid = true) {
  h.useQuery.mockImplementation((document: unknown) => {
    if (document === PREVIEW_CRON_SCHEDULE) {
      return {
        data: {
          previewCronSchedule: previewValid
            ? {
                valid: true,
                error: null,
                nextRuns: [
                  '2026-12-26T09:00:00+08:00',
                  '2026-12-27T09:00:00+08:00',
                  '2026-12-28T09:00:00+08:00',
                  '2026-12-29T09:00:00+08:00',
                  '2026-12-30T09:00:00+08:00',
                ],
                minIntervalSeconds: 300,
              }
            : {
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
    if (document === GET_AUTOMATION_RUNS) {
      return {
        data: {
          automationRuns: { items: [], nextCursor: null, hasNextPage: false },
        },
        loading: false,
        error: undefined,
        fetchMore: vi.fn(),
        refetch: vi.fn(),
      };
    }
    return { data: undefined, loading: false, error: undefined };
  });
}

describe('AutomationTriggerDetailPanel 详情面板', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installQueries();
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: clipboardWriteText },
      configurable: true,
    });
  });

  it('Cron 触发器展示计划信息、未来 5 次预览、目标摘要、模板与历史', () => {
    renderPanel();

    expect(screen.getByTestId('automation-detail-panel')).toHaveTextContent('每日巡检');
    expect(screen.getByTestId('automation-detail-trigger-card')).toHaveTextContent('0 9 * * 1-5');
    expect(screen.getByTestId('automation-detail-trigger-card')).toHaveTextContent('Asia/Shanghai');
    expect(screen.getByTestId('automation-detail-next-run')).toHaveTextContent(
      '2026-12-26 09:00:00 (GMT+8)',
    );
    expect(screen.getAllByTestId('automation-detail-cron-preview-time')).toHaveLength(5);
    expect(screen.getAllByTestId('automation-detail-cron-preview-time')[0]).toHaveTextContent(
      '2026-12-26 09:00:00 (GMT+8)',
    );
    expect(screen.getByTestId('automation-detail-trigger-card')).toHaveTextContent(
      '最小触发间隔 300 秒',
    );
    expect(screen.getByTestId('automation-detail-target-card')).toHaveTextContent('发布流水线');
    expect(screen.getByTestId('automation-detail-target-card')).toHaveTextContent('主仓库');
    expect(screen.getByTestId('automation-detail-template')).toHaveTextContent(
      '执行巡检：{{trigger.name}}',
    );
    expect(screen.getByTestId('automation-runs-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-rotate')).not.toBeInTheDocument();
  });

  it('Cron 预览非法时展示错误文案且不渲染时间列表', () => {
    installQueries(false);
    renderPanel();
    expect(screen.getByTestId('automation-detail-cron-preview-error')).toHaveTextContent(
      '定时触发最小周期不能短于 5 分钟',
    );
    expect(screen.queryAllByTestId('automation-detail-cron-preview-time')).toHaveLength(0);
  });

  it('操作栏回调与启用开关交互，删除二次确认后调用 onDelete', async () => {
    renderPanel();

    fireEvent.click(screen.getByTestId('automation-detail-edit'));
    expect(callbacks.onEdit).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('automation-detail-test'));
    expect(callbacks.onTest).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('automation-detail-enabled-switch'));
    expect(callbacks.onToggleEnabled).toHaveBeenCalledWith(false);

    fireEvent.click(screen.getByTestId('automation-detail-delete'));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('删除「每日巡检」吗');
    fireEvent.click(screen.getByRole('button', { name: '删除触发器' }));
    await waitFor(() => expect(callbacks.onDelete).toHaveBeenCalledTimes(1));
  });

  it('Webhook 触发器展示入站地址与脱敏鉴权摘要，复制地址不暴露明文密钥，轮换入口可用', async () => {
    const webhook = makeWebhookTrigger();
    renderPanel({ trigger: webhook });

    expect(screen.getByTestId('automation-detail-webhook-url')).toHaveTextContent(
      webhook.webhookUrl ?? '',
    );
    const card = screen.getByTestId('automation-detail-trigger-card');
    expect(card).toHaveTextContent('HMAC-SHA256 签名');
    expect(card).toHaveTextContent('X-ZAG-Signature-256');
    expect(card).toHaveTextContent('sha256=<hex>');
    expect(card).toHaveTextContent('密钥已配置');
    expect(card).toHaveTextContent('指纹 ...a9f2');
    expect(card).not.toHaveTextContent('zag_whsec_');
    expect(card).toHaveTextContent('每分钟 30 次');
    expect(card).toHaveTextContent('alert:{{payload.ruleId}}');
    expect(card).toHaveTextContent('300 秒');
    expect(card).toHaveTextContent('60 秒');

    fireEvent.click(screen.getByTestId('automation-detail-copy-url'));
    await waitFor(() => expect(clipboardWriteText).toHaveBeenCalledWith(webhook.webhookUrl));

    fireEvent.click(screen.getByTestId('automation-detail-rotate'));
    expect(callbacks.onRotateSecret).toHaveBeenCalledTimes(1);
  });

  it('只读态隐藏全部写操作按钮并禁用启用开关', () => {
    renderPanel({ trigger: makeWebhookTrigger(), readOnly: true });

    expect(screen.queryByTestId('automation-detail-edit')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-test')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-rotate')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-detail-delete')).not.toBeInTheDocument();
    expect(screen.getByTestId('automation-detail-enabled-switch')).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
