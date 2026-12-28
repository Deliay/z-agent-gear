import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { UPDATE_NOTIFICATION_PREFERENCES } from '@/graphql/mutations';
import type { NotificationPreferencesData } from '@/graphql/types';

const { mockUseMutation, mockToast } = vi.hoisted(() => ({
  mockUseMutation: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('sonner', () => ({ toast: mockToast }));

import NotificationPreferencesCard from '../NotificationPreferencesCard';

const SAVE = vi.fn();
const onRefresh = vi.fn();

function makePreferences(
  overrides: Partial<NotificationPreferencesData> = {},
): NotificationPreferencesData {
  return {
    categories: [
      { category: 'PERMISSION_REQUEST', enabled: true },
      { category: 'ELICITATION_REQUEST', enabled: true },
      { category: 'HARNESS_LOGIN_REQUEST', enabled: true },
      { category: 'WORKFLOW_INTERVENTION', enabled: true },
      { category: 'WORKGROUP_INTERVENTION', enabled: true },
      { category: 'SESSION_COMPLETED', enabled: true },
      { category: 'SESSION_FAILED', enabled: true },
      { category: 'SESSION_DISCONNECTED', enabled: true },
      { category: 'SESSION_REVIEW_REQUESTED', enabled: true },
      { category: 'AUTOMATION_FAILED', enabled: true },
      { category: 'CLI_ATTENTION_REQUEST', enabled: true },
    ],
    quietHours: {
      enabled: false,
      startTime: '22:00',
      endTime: '08:00',
      timezone: 'Asia/Shanghai',
    },
    webActiveSuppression: { mode: 'DELAY', delaySeconds: 60 },
    ...overrides,
  };
}

describe('T-NTF3 通知偏好卡片', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseMutation.mockImplementation((document: unknown) => {
      if (document === UPDATE_NOTIFICATION_PREFERENCES) return [SAVE, { loading: false }];
      return [vi.fn(), { loading: false }];
    });
    SAVE.mockResolvedValue({
      data: { updateNotificationPreferences: makePreferences() },
    });
  });

  it('T-WGWEB9: 渲染 11 类事件开关（含终端 CLI 需要关注）、免打扰与在线抑制', () => {
    render(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={onRefresh} />,
    );

    for (const label of [
      '权限审批',
      '提问',
      'Harness 登录',
      '工作流人工介入',
      '工作组干预',
      '会话完成',
      '会话失败',
      '会话断连',
      '评审挂起',
      '自动化触发失败',
      '终端 CLI 需要关注',
    ]) {
      expect(screen.getByRole('switch', { name: label })).toBeInTheDocument();
    }
    expect(screen.getByRole('switch', { name: '启用免打扰' })).toBeInTheDocument();
    expect(screen.getByLabelText('免打扰开始时间')).toHaveValue('22:00');
    expect(screen.getByLabelText('免打扰结束时间')).toHaveValue('08:00');
    expect(screen.getByLabelText('免打扰时区')).toHaveValue('Asia/Shanghai');
    expect(screen.getByLabelText('在线抑制模式')).toHaveValue('DELAY');
    expect(screen.getByLabelText('延迟秒数')).toHaveValue(60);
  });

  it('T-WGWEB9: 保存时全量提交 11 类开关、免打扰与在线抑制', async () => {
    render(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={onRefresh} />,
    );

    fireEvent.click(screen.getByRole('switch', { name: '权限审批' }));
    fireEvent.click(screen.getByRole('switch', { name: '启用免打扰' }));
    fireEvent.change(screen.getByLabelText('免打扰开始时间'), {
      target: { value: '23:30' },
    });
    fireEvent.change(screen.getByLabelText('在线抑制模式'), {
      target: { value: 'SUPPRESS' },
    });
    fireEvent.change(screen.getByLabelText('延迟秒数'), { target: { value: '120' } });

    fireEvent.click(screen.getByRole('button', { name: '保存通知偏好' }));

    await waitFor(() => expect(SAVE).toHaveBeenCalledTimes(1));
    expect(SAVE).toHaveBeenCalledWith({
      variables: {
        input: {
          categories: [
            { category: 'PERMISSION_REQUEST', enabled: false },
            { category: 'ELICITATION_REQUEST', enabled: true },
            { category: 'HARNESS_LOGIN_REQUEST', enabled: true },
            { category: 'WORKFLOW_INTERVENTION', enabled: true },
            { category: 'WORKGROUP_INTERVENTION', enabled: true },
            { category: 'SESSION_COMPLETED', enabled: true },
            { category: 'SESSION_FAILED', enabled: true },
            { category: 'SESSION_DISCONNECTED', enabled: true },
            { category: 'SESSION_REVIEW_REQUESTED', enabled: true },
            { category: 'AUTOMATION_FAILED', enabled: true },
            { category: 'CLI_ATTENTION_REQUEST', enabled: true },
          ],
          quietHours: {
            enabled: true,
            startTime: '23:30',
            endTime: '08:00',
            timezone: 'Asia/Shanghai',
          },
          webActiveSuppression: { mode: 'SUPPRESS', delaySeconds: 120 },
        },
      },
    });
    expect(mockToast.success).toHaveBeenCalledWith('通知偏好已保存');
    expect(onRefresh).toHaveBeenCalled();
  });

  it('时区为空时默认使用浏览器时区', () => {
    const browserTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    render(
      <NotificationPreferencesCard
        preferences={makePreferences({
          quietHours: {
            enabled: false,
            startTime: '22:00',
            endTime: '08:00',
            timezone: '',
          },
        })}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByLabelText('免打扰时区')).toHaveValue(browserTimeZone);
  });

  it('延迟秒数越界时禁用保存并提示', () => {
    render(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={onRefresh} />,
    );

    fireEvent.change(screen.getByLabelText('延迟秒数'), { target: { value: '5' } });

    expect(screen.getByText('延迟秒数需在 10~600 之间')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存通知偏好' })).toBeDisabled();
  });

  it('外部数据刷新不得覆盖用户已编辑的输入', () => {
    const { rerender } = render(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={onRefresh} />,
    );

    fireEvent.click(screen.getByRole('switch', { name: '权限审批' }));
    fireEvent.change(screen.getByLabelText('免打扰开始时间'), {
      target: { value: '01:15' },
    });

    rerender(
      <NotificationPreferencesCard
        preferences={makePreferences()}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByRole('switch', { name: '权限审批' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
    expect(screen.getByLabelText('免打扰开始时间')).toHaveValue('01:15');
  });

  it('非法 IANA 时区本地拦截并禁用保存（中文提示）', () => {
    render(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={onRefresh} />,
    );

    fireEvent.change(screen.getByLabelText('免打扰时区'), {
      target: { value: 'Mars/Olympus_Mons' },
    });

    expect(
      screen.getByText('时区必须是合法的 IANA 时区（如 Asia/Shanghai）'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存通知偏好' })).toBeDisabled();
  });

  it('保存失败展示服务端校验文案', async () => {
    SAVE.mockRejectedValueOnce(
      Object.assign(new Error('bad input'), {
        graphQLErrors: [
          {
            message: 'quietHours.timezone must be a valid IANA timezone',
            extensions: { code: 'BAD_USER_INPUT' },
          },
        ],
      }),
    );
    render(
      <NotificationPreferencesCard preferences={makePreferences()} onRefresh={onRefresh} />,
    );

    fireEvent.click(screen.getByRole('button', { name: '保存通知偏好' }));

    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockToast.error.mock.calls[0][0]).toContain('IANA');
  });
});
