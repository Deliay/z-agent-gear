// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import GatewayDialog from '../GatewayDialog';
import { GET_GATEWAYS } from '../../graphql/queries';
import { HOME_OVERVIEW } from '../../graphql/home';
import type { GatewayData } from '../../graphql/types';

const mutationMock = vi.hoisted(() => ({
  mutate: vi.fn(),
  options: null as Record<string, unknown> | null,
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (_mutation: unknown, options: Record<string, unknown>) => {
    mutationMock.options = options;
    return [mutationMock.mutate, { loading: false }];
  },
}));

beforeEach(() => {
  cleanup();
  mutationMock.mutate.mockReset();
  mutationMock.options = null;
});

describe('GatewayDialog（T-APV-GWDIALOG）', () => {
  it('创建成功后透传网关数据给 onCreated 并关闭；可选按控制器刷新 GET_GATEWAYS', async () => {
    const onCreated = vi.fn();
    const onClose = vi.fn();
    mutationMock.mutate.mockResolvedValue({
      data: {
        createGateway: {
          id: 'gw-1',
          controllerId: 'ctrl-1',
          name: 'app-main',
          port: 3000,
          status: 'active',
          createdAt: '2026-12-25T00:00:00Z',
          endpoint: 'https://host/api/gateway/ctrl-1/app-main/',
        },
      },
    });
    render(
      <GatewayDialog
        controllerId="ctrl-1"
        onClose={onClose}
        onCreated={onCreated}
        refetchControllerId="ctrl-1"
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('服务名称 (如 my-api)'), { target: { value: 'app-main' } });
    fireEvent.change(screen.getByPlaceholderText('端口号 (1-65535)'), { target: { value: '3000' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));

    await waitFor(() =>
      expect(mutationMock.mutate).toHaveBeenCalledWith({
        variables: { controllerId: 'ctrl-1', name: 'app-main', port: 3000 },
      }),
    );

    const refetchQueries = mutationMock.options?.refetchQueries as Array<Record<string, unknown>>;
    expect(refetchQueries).toContainEqual({ query: HOME_OVERVIEW });
    expect(refetchQueries).toContainEqual({ query: GET_GATEWAYS, variables: { controllerId: 'ctrl-1' } });

    const gateway: GatewayData = {
      id: 'gw-1',
      controllerId: 'ctrl-1',
      name: 'app-main',
      port: 3000,
      status: 'active',
      createdAt: '2026-12-25T00:00:00Z',
      endpoint: 'https://host/api/gateway/ctrl-1/app-main/',
    };
    const onCompleted = mutationMock.options?.onCompleted as (data: { createGateway: GatewayData }) => void;
    onCompleted({ createGateway: gateway });
    expect(onCreated).toHaveBeenCalledWith(gateway);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('未传 refetchControllerId 时仅刷新 HOME_OVERVIEW；错误展示内联文案', async () => {
    render(<GatewayDialog controllerId="ctrl-1" onClose={vi.fn()} />);
    const refetchQueries = mutationMock.options?.refetchQueries as Array<Record<string, unknown>>;
    expect(refetchQueries).toEqual([{ query: HOME_OVERVIEW }]);

    const onError = mutationMock.options?.onError as (error: Error) => void;
    await act(async () => {
      onError(new Error('global workspace is read-only'));
    });
    expect(screen.getByText('global workspace is read-only')).toBeTruthy();
  });

  it('校验名称与端口范围，不发请求', () => {
    render(<GatewayDialog controllerId="ctrl-1" onClose={vi.fn()} />);
    fireEvent.change(screen.getByPlaceholderText('服务名称 (如 my-api)'), { target: { value: 'bad name' } });
    fireEvent.change(screen.getByPlaceholderText('端口号 (1-65535)'), { target: { value: '3000' } });
    fireEvent.click(screen.getByRole('button', { name: '创建' }));
    expect(mutationMock.mutate).not.toHaveBeenCalled();
    expect(screen.getByText('仅支持字母、数字、中划线和下划线')).toBeTruthy();
  });
});
