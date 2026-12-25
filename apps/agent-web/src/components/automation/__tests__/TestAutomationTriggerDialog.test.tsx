import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CombinedGraphQLErrors } from '@apollo/client/errors';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { TEST_AUTOMATION_TRIGGER } from '@/graphql/automation';
import { DEFAULT_PRESETS, makeTrigger, makeWebhookTrigger } from './fixtures';

const { mockUseMutation, mockToast } = vi.hoisted(() => ({
  mockUseMutation: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('sonner', () => ({ toast: mockToast }));

import TestAutomationTriggerDialog from '../TestAutomationTriggerDialog';

const TEST = vi.fn();

function renderDialog(
  trigger = makeWebhookTrigger(),
  onOpenChange = vi.fn(),
  onCompleted = vi.fn(),
) {
  return render(
    <MemoryRouter>
      <TestAutomationTriggerDialog
        open
        onOpenChange={onOpenChange}
        trigger={trigger}
        presets={DEFAULT_PRESETS}
        onCompleted={onCompleted}
      />
    </MemoryRouter>,
  );
}

describe('TestAutomationTriggerDialog 手动测试弹窗', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseMutation.mockImplementation((document: unknown) => {
      if (document === TEST_AUTOMATION_TRIGGER) return [TEST, { loading: false }];
      return [vi.fn(), { loading: false }];
    });
  });

  it('Webhook 支持一键载入预设样例，并校验样例报文与请求头 JSON', async () => {
    renderDialog();

    fireEvent.click(screen.getByTestId('automation-test-load-preset-gitlab-mr-issue'));
    const payload = screen.getByTestId('automation-test-sample-payload') as HTMLTextAreaElement;
    expect(payload.value).toContain('merge_request');

    fireEvent.change(payload, { target: { value: '{not-json' } });
    fireEvent.click(screen.getByTestId('automation-test-preview-button'));
    expect(
      screen.getByTestId('automation-test-error'),
    ).toHaveTextContent('样例报文不是合法的 JSON');
    expect(TEST).not.toHaveBeenCalled();

    fireEvent.change(payload, { target: { value: '{"message":"hi"}' } });
    fireEvent.change(screen.getByTestId('automation-test-sample-headers'), {
      target: { value: '["bad"]' },
    });
    fireEvent.click(screen.getByTestId('automation-test-preview-button'));
    expect(screen.getByTestId('automation-test-error')).toHaveTextContent(
      '样例请求头需为合法的 JSON 对象',
    );
    expect(TEST).not.toHaveBeenCalled();
  });

  it('预览渲染（干跑）展示渲染文本、截断标记与去重键，不触发完成回调', async () => {
    const onCompleted = vi.fn();
    TEST.mockResolvedValue({
      data: {
        testAutomationTrigger: {
          dryRun: true,
          renderedPrompt: '处理告警：HighCPU\nCPU usage above 90%',
          truncated: true,
          extractedDedupeKey: 'alert:high-cpu',
          run: null,
        },
      },
    });
    renderDialog(makeWebhookTrigger(), vi.fn(), onCompleted);

    fireEvent.change(screen.getByTestId('automation-test-sample-payload'), {
      target: { value: '{"status":"firing"}' },
    });
    fireEvent.change(screen.getByTestId('automation-test-sample-headers'), {
      target: { value: '{"x-event":"alert"}' },
    });
    fireEvent.click(screen.getByTestId('automation-test-preview-button'));

    await waitFor(() => expect(TEST).toHaveBeenCalledTimes(1));
    expect(TEST).toHaveBeenCalledWith({
      variables: {
        id: 'webhook-1',
        input: {
          dryRun: true,
          samplePayloadJson: '{"status":"firing"}',
          sampleHeaders: { 'x-event': 'alert' },
        },
      },
    });

    await waitFor(() =>
      expect(screen.getByTestId('automation-test-rendered-prompt')).toHaveTextContent(
        '处理告警：HighCPU',
      ),
    );
    expect(screen.getByTestId('automation-test-truncated')).toHaveTextContent('已截断');
    expect(screen.getByTestId('automation-test-dedupe-key')).toHaveTextContent('alert:high-cpu');
    expect(screen.queryByTestId('automation-test-run')).not.toBeInTheDocument();
    expect(onCompleted).not.toHaveBeenCalled();
  });

  it('执行测试触发展示 AutomationRun 状态、失败原因与产出资源直达链接', async () => {
    const onCompleted = vi.fn().mockResolvedValue(undefined);
    TEST.mockResolvedValue({
      data: {
        testAutomationTrigger: {
          dryRun: false,
          renderedPrompt: '处理告警：HighCPU',
          truncated: false,
          extractedDedupeKey: null,
          run: {
            id: 'run-9',
            triggerId: 'webhook-1',
            workspaceId: 'ws-1',
            source: 'MANUAL_TEST',
            status: 'SUCCEEDED',
            sourceSummary: '手动测试触发',
            dedupeKey: null,
            createdResourceType: 'SESSION',
            createdResourceId: 'session-42',
            errorCode: null,
            error: null,
            durationMs: 188,
            createdAt: '2026-12-25T03:00:00.000Z',
          },
        },
      },
    });
    renderDialog(makeWebhookTrigger(), vi.fn(), onCompleted);

    fireEvent.click(screen.getByTestId('automation-test-execute-button'));

    await waitFor(() => expect(TEST).toHaveBeenCalledTimes(1));
    expect(TEST).toHaveBeenCalledWith({
      variables: {
        id: 'webhook-1',
        input: {
          dryRun: false,
          samplePayloadJson: null,
          sampleHeaders: null,
        },
      },
    });
    await waitFor(() =>
      expect(screen.getByTestId('automation-test-run-status')).toHaveTextContent('成功'),
    );
    expect(screen.getByTestId('automation-test-resource-link')).toHaveAttribute(
      'href',
      '/sessions/session-42',
    );
    expect(onCompleted).toHaveBeenCalledTimes(1);
    expect(mockToast.success).toHaveBeenCalledWith('测试触发已执行');
  });

  it('执行失败的测试触发展示失败原因并通知错误 toast', async () => {
    TEST.mockResolvedValue({
      data: {
        testAutomationTrigger: {
          dryRun: false,
          renderedPrompt: 'x',
          truncated: false,
          extractedDedupeKey: null,
          run: {
            id: 'run-fail',
            triggerId: 'webhook-1',
            workspaceId: 'ws-1',
            source: 'MANUAL_TEST',
            status: 'FAILED',
            sourceSummary: '手动测试触发',
            dedupeKey: null,
            createdResourceType: null,
            createdResourceId: null,
            errorCode: 'TARGET_CONTROLLER_OFFLINE',
            error: '目标控制器离线或已删除',
            durationMs: 12,
            createdAt: '2026-12-25T03:00:00.000Z',
          },
        },
      },
    });
    renderDialog();
    fireEvent.click(screen.getByTestId('automation-test-execute-button'));
    await waitFor(() =>
      expect(screen.getByTestId('automation-test-run-status')).toHaveTextContent('失败'),
    );
    expect(screen.getByTestId('automation-test-run')).toHaveTextContent('目标控制器离线或已删除');
    expect(mockToast.error).toHaveBeenCalledWith('测试触发执行失败');
  });

  it('Apollo v4 CombinedGraphQLErrors 的业务错误码映射为中文提示并保持弹窗输入', async () => {
    TEST.mockRejectedValue(
      new CombinedGraphQLErrors({
        errors: [
          { message: 'invalid template', extensions: { code: 'AUTOMATION_INVALID_TEMPLATE' } },
        ],
      } as never),
    );
    renderDialog();
    fireEvent.change(screen.getByTestId('automation-test-sample-payload'), {
      target: { value: '{"a":1}' },
    });
    fireEvent.click(screen.getByTestId('automation-test-preview-button'));

    await waitFor(() =>
      expect(screen.getByTestId('automation-test-error')).toHaveTextContent(
        '任务模板语法不合法或包含受禁用的字段路径',
      ),
    );
    expect(screen.getByTestId('automation-test-sample-payload')).toHaveValue('{"a":1}');
    expect(mockToast.error).toHaveBeenCalledWith('任务模板语法不合法或包含受禁用的字段路径');
  });

  it('定时触发器不展示样例报文编辑器，预览直接提交空样例', async () => {
    TEST.mockResolvedValue({
      data: {
        testAutomationTrigger: {
          dryRun: true,
          renderedPrompt: '每日巡检',
          truncated: false,
          extractedDedupeKey: null,
          run: null,
        },
      },
    });
    renderDialog(makeTrigger());
    expect(screen.queryByTestId('automation-test-sample-payload')).not.toBeInTheDocument();
    expect(screen.queryByTestId('automation-test-sample-headers')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('automation-test-preview-button'));
    await waitFor(() => expect(TEST).toHaveBeenCalledTimes(1));
    expect(TEST).toHaveBeenCalledWith({
      variables: {
        id: 'trigger-1',
        input: { dryRun: true, samplePayloadJson: null, sampleHeaders: null },
      },
    });
  });
});
