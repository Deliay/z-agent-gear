import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import {
  CREATE_WEBHOOK_ENDPOINT,
  DELETE_WEBHOOK_ENDPOINT,
  TEST_WEBHOOK_ENDPOINT,
  UPDATE_WEBHOOK_ENDPOINT,
} from '@/graphql/mutations';
import type { WebhookEndpointData } from '@/graphql/types';

const { mockUseMutation, mockToast } = vi.hoisted(() => ({
  mockUseMutation: vi.fn(),
  mockToast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (...args: unknown[]) => mockUseMutation(...args),
}));

vi.mock('sonner', () => ({ toast: mockToast }));

import NotificationWebhookCard from '../NotificationWebhookCard';

const CREATE = vi.fn();
const UPDATE = vi.fn();
const DELETE = vi.fn();
const TEST = vi.fn();
const onRefresh = vi.fn();

function installMutations() {
  mockUseMutation.mockImplementation((document: unknown) => {
    if (document === CREATE_WEBHOOK_ENDPOINT) return [CREATE, { loading: false }];
    if (document === UPDATE_WEBHOOK_ENDPOINT) return [UPDATE, { loading: false }];
    if (document === DELETE_WEBHOOK_ENDPOINT) return [DELETE, { loading: false }];
    if (document === TEST_WEBHOOK_ENDPOINT) return [TEST, { loading: false }];
    return [vi.fn(), { loading: false }];
  });
}

const LONG_URL = `https://hooks.example.com/${'a'.repeat(160)}/notify?token=${'b'.repeat(64)}`;

function makeEndpoint(overrides: Partial<WebhookEndpointData> = {}): WebhookEndpointData {
  return {
    id: 'wh1',
    scope: 'USER',
    name: '我的机器人',
    url: 'https://hooks.example.com/zag',
    eventCategories: ['PERMISSION_REQUEST', 'SESSION_FAILED'],
    enabled: true,
    createdAt: '2026-12-10T08:00:00.000Z',
    lastDeliveryAt: '2026-12-10T09:00:00.000Z',
    lastDeliveryStatus: 'DELIVERED',
    secretSet: true,
    ...overrides,
  };
}

describe('T-NTF4 Webhook 管理', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMutations();
    CREATE.mockResolvedValue({ data: { createWebhookEndpoint: makeEndpoint() } });
    UPDATE.mockResolvedValue({ data: { updateWebhookEndpoint: makeEndpoint() } });
    DELETE.mockResolvedValue({ data: { deleteWebhookEndpoint: true } });
    TEST.mockResolvedValue({
      data: { testWebhookEndpoint: { success: true, statusCode: 204, error: null, durationMs: 42 } },
    });
  });

  it('列表展示名称、地址、作用域、订阅类别与最近投递结果', () => {
    render(<NotificationWebhookCard webhooks={[makeEndpoint()]} onRefresh={onRefresh} />);

    const item = screen.getByTestId('webhook-item-wh1');
    expect(within(item).getByText('我的机器人')).toBeInTheDocument();
    expect(within(item).getByText('https://hooks.example.com/zag')).toBeInTheDocument();
    expect(within(item).getByText('个人')).toBeInTheDocument();
    expect(within(item).getByText('成功')).toBeInTheDocument();
    expect(within(item).getByText('权限审批')).toBeInTheDocument();
    expect(within(item).getByText('会话失败')).toBeInTheDocument();
  });

  it('空列表展示引导空态', () => {
    render(<NotificationWebhookCard webhooks={[]} onRefresh={onRefresh} />);
    expect(screen.getByText(/尚未配置 Webhook/)).toBeInTheDocument();
  });

  it('只读工作区仅禁用 WORKSPACE 行写操作，USER 行仍可管理且可新建个人 Webhook', async () => {
    render(
      <NotificationWebhookCard
        webhooks={[
          makeEndpoint({ id: 'wh-user', name: '个人机器人', scope: 'USER' }),
          makeEndpoint({ id: 'wh-workspace', name: '团队机器人', scope: 'WORKSPACE' }),
        ]}
        readOnly
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByText(/个人 Webhook 不受影响/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新建 Webhook' })).toBeInTheDocument();

    const userRow = screen.getByTestId('webhook-item-wh-user');
    expect(within(userRow).getByRole('button', { name: '编辑' })).not.toBeDisabled();
    expect(within(userRow).getByRole('button', { name: '删除' })).not.toBeDisabled();

    const workspaceRow = screen.getByTestId('webhook-item-wh-workspace');
    expect(within(workspaceRow).getByText('只读')).toBeInTheDocument();
    expect(within(workspaceRow).getByRole('button', { name: '编辑' })).toBeDisabled();
    expect(within(workspaceRow).getByRole('button', { name: '删除' })).toBeDisabled();
    expect(within(workspaceRow).getByRole('switch')).toHaveAttribute('aria-disabled', 'true');

    fireEvent.click(within(userRow).getByRole('switch'));
    await waitFor(() => expect(UPDATE).toHaveBeenCalledWith({
      variables: { id: 'wh-user', input: { enabled: false } },
    }));
  });

  it('只读工作区新建弹窗仍可选择个人作用域，WORKSPACE 选项禁用', () => {
    render(<NotificationWebhookCard webhooks={[]} readOnly onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '新建 Webhook' }));

    const scope = screen.getByLabelText('作用域') as HTMLSelectElement;
    expect(scope.value).toBe('USER');
    const workspaceOption = Array.from(scope.options).find(
      (option) => option.value === 'WORKSPACE',
    );
    expect(workspaceOption?.disabled).toBe(true);
  });

  it('启停切换调用 updateWebhookEndpoint 并刷新', async () => {
    render(<NotificationWebhookCard webhooks={[makeEndpoint()]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('switch', { name: '启用 我的机器人' }));

    await waitFor(() => expect(UPDATE).toHaveBeenCalledTimes(1));
    expect(UPDATE).toHaveBeenCalledWith({
      variables: { id: 'wh1', input: { enabled: false } },
    });
    expect(onRefresh).toHaveBeenCalled();
  });

  it('删除需二次确认后调用 deleteWebhookEndpoint', async () => {
    render(<NotificationWebhookCard webhooks={[makeEndpoint()]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '删除' }));
    expect(screen.getByText('删除 Webhook')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '确认' }));

    await waitFor(() => expect(DELETE).toHaveBeenCalledWith({ variables: { id: 'wh1' } }));
    expect(mockToast.success).toHaveBeenCalledWith('Webhook 已删除');
    expect(onRefresh).toHaveBeenCalled();
  });

  it('发送测试事件成功时展示状态码与耗时', async () => {
    render(<NotificationWebhookCard webhooks={[makeEndpoint()]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '发送测试事件' }));

    await waitFor(() => expect(TEST).toHaveBeenCalledWith({ variables: { id: 'wh1' } }));
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('204'));
    expect(mockToast.success).toHaveBeenCalledWith(expect.stringContaining('42ms'));
  });

  it('发送测试事件失败时展示状态码与错误原因', async () => {
    TEST.mockResolvedValueOnce({
      data: {
        testWebhookEndpoint: {
          success: false,
          statusCode: 500,
          error: 'receiver exploded',
          durationMs: 12,
        },
      },
    });
    render(<NotificationWebhookCard webhooks={[makeEndpoint()]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '发送测试事件' }));

    await waitFor(() => expect(mockToast.error).toHaveBeenCalled());
    expect(mockToast.error.mock.calls[0][0]).toContain('500');
    expect(mockToast.error.mock.calls[0][0]).toContain('receiver exploded');
  });

  it('新建 Webhook 提交完整输入', async () => {
    render(<NotificationWebhookCard webhooks={[]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '新建 Webhook' }));

    fireEvent.change(screen.getByLabelText('Webhook 名称'), {
      target: { value: '告警机器人' },
    });
    fireEvent.change(screen.getByLabelText('回调地址'), {
      target: { value: 'https://hooks.example.com/alert' },
    });
    fireEvent.change(screen.getByLabelText('共享密钥'), {
      target: { value: 'secret-123' },
    });
    fireEvent.change(screen.getByLabelText('作用域'), { target: { value: 'WORKSPACE' } });

    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(CREATE).toHaveBeenCalledTimes(1));
    expect(CREATE).toHaveBeenCalledWith({
      variables: {
        input: {
          scope: 'WORKSPACE',
          name: '告警机器人',
          url: 'https://hooks.example.com/alert',
          secret: 'secret-123',
          eventCategories: [
            'PERMISSION_REQUEST',
            'ELICITATION_REQUEST',
            'HARNESS_LOGIN_REQUEST',
            'WORKFLOW_INTERVENTION',
            'WORKGROUP_INTERVENTION',
            'SESSION_COMPLETED',
            'SESSION_FAILED',
            'SESSION_DISCONNECTED',
            'SESSION_REVIEW_REQUESTED',
            'AUTOMATION_FAILED',
            'CLI_ATTENTION_REQUEST',
          ],
        },
      },
    });
    expect(mockToast.success).toHaveBeenCalledWith('Webhook 已创建');
    expect(onRefresh).toHaveBeenCalled();
  });

  it('SSRF 拦截错误码映射为中文提示且弹窗保持打开', async () => {
    CREATE.mockRejectedValueOnce(
      Object.assign(new Error('WEBHOOK_URL_FORBIDDEN'), {
        graphQLErrors: [
          { message: 'WEBHOOK_URL_FORBIDDEN', extensions: { code: 'WEBHOOK_URL_FORBIDDEN' } },
        ],
      }),
    );
    render(<NotificationWebhookCard webhooks={[]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '新建 Webhook' }));
    fireEvent.change(screen.getByLabelText('Webhook 名称'), { target: { value: '内网' } });
    fireEvent.change(screen.getByLabelText('回调地址'), {
      target: { value: 'http://127.0.0.1:8080/hook' },
    });
    fireEvent.change(screen.getByLabelText('共享密钥'), { target: { value: 'secret-123' } });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() =>
      expect(screen.getByText(/回调地址指向内网或环回等危险目标/)).toBeInTheDocument(),
    );
    expect(screen.getByLabelText('回调地址')).toBeInTheDocument();
  });

  it('编辑时密钥留空不轮换，仅提交变更字段', async () => {
    render(<NotificationWebhookCard webhooks={[makeEndpoint()]} onRefresh={onRefresh} />);

    fireEvent.click(screen.getByRole('button', { name: '编辑' }));
    expect(screen.getByLabelText('Webhook 名称')).toHaveValue('我的机器人');
    expect(screen.getByLabelText('共享密钥')).toHaveValue('');

    fireEvent.change(screen.getByLabelText('Webhook 名称'), {
      target: { value: '改名后' },
    });
    fireEvent.click(screen.getByRole('button', { name: '保存' }));

    await waitFor(() => expect(UPDATE).toHaveBeenCalledTimes(1));
    expect(UPDATE).toHaveBeenCalledWith({
      variables: {
        id: 'wh1',
        input: {
          name: '改名后',
          url: 'https://hooks.example.com/zag',
          eventCategories: ['PERMISSION_REQUEST', 'SESSION_FAILED'],
          enabled: true,
        },
      },
    });
    expect(mockToast.success).toHaveBeenCalledWith('Webhook 已更新');
  });

  it('长地址在列表中保留完整文本且不截断 DOM 可访问性', () => {
    render(
      <NotificationWebhookCard webhooks={[makeEndpoint({ url: LONG_URL })]} onRefresh={onRefresh} />,
    );
    expect(screen.getByText(LONG_URL)).toBeInTheDocument();
  });
});
