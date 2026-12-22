import { describe, expect, it } from 'vitest';
import CloudContainersPage from '../CloudContainersPage';
import {
  ADMIN_CLOUD_CONTAINERS,
  ADMIN_CLOUD_WORKLOADS,
  ADMIN_CLOUD_WORKLOAD_LOGS,
} from '@/graphql/queries';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';

function container(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    name: 'zag-worker-abc123',
    status: 'ONLINE',
    purpose: 'IDLE',
    refId: null,
    createdAt: '2026-10-14T10:00:00Z',
    connectedAt: '2026-10-14T10:00:30Z',
    exitedAt: null,
    exitReason: null,
    workloads: [],
    currentWorkloadName: null,
    ...overrides,
  };
}

const WORKLOAD = {
  id: 'w1',
  name: 'node-env',
  initScript: 'echo init',
  postScript: null,
  paramSchema: [
    { key: 'version', label: '版本', type: 'TEXT', options: [], defaultValue: '22' },
  ],
  dependsOnWorkloadIds: [],
  isPreset: false,
  workloadKind: 'STANDARD',
  harnessType: null,
  harnessKey: null,
  displayName: null,
  acpCommand: null,
  acpArgs: null,
  probeCommand: null,
  visibility: 'GLOBAL',
  visibleTenantIds: [],
  createdAt: '2026-10-01T00:00:00Z',
  updatedAt: '2026-10-01T00:00:00Z',
};

describe('CloudContainersPage（browser）', () => {
  it('T-CCT-B1: keeps the open start dialog and focused param input across a polling refresh', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(<CloudContainersPage />, {
      mocks: [
        {
          request: { query: ADMIN_CLOUD_CONTAINERS },
          result: {
            data: {
              adminCloudContainers: [container()],
              adminCloudContainerControlPlane: { online: true, message: null },
            },
          },
        },
        {
          request: { query: ADMIN_CLOUD_WORKLOADS },
          result: { data: { adminCloudWorkloads: [WORKLOAD] } },
        },
        {
          request: { query: ADMIN_CLOUD_CONTAINERS },
          delay: 400,
          result: {
            data: {
              adminCloudContainers: [container()],
              adminCloudContainerControlPlane: { online: true, message: null },
            },
          },
        },
      ],
    });

    await expect.element(screen.getByText('zag-worker-abc123')).toBeVisible();
    await screen.getByRole('button', { name: '启动' }).click();
    await expect.element(screen.getByText('启动容器运行时实例')).toBeVisible();
    await screen.getByRole('checkbox', { name: 'node-env' }).click();
    const versionInput = screen.getByLabelText('版本');
    await versionInput.fill('20');
    await versionInput.click();
    const inputEl = versionInput.element() as HTMLInputElement;
    expect(inputEl.value).toBe('20');
    expect(document.activeElement).toBe(inputEl);

    // 模拟标签页切到后台再切回：恢复可见会立即补拉一次（延迟 400ms，期间 loading=true 且保留旧 data）
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    // 等待补拉进入 loading=true（仍保留旧 data）阶段
    await new Promise((resolve) => setTimeout(resolve, 100));

    // 刷新期间不卸载页面/弹窗、不丢失输入与焦点
    await expect.element(screen.getByText('启动容器运行时实例')).toBeVisible();
    const inputAfterRefresh = screen.getByLabelText('版本').element() as HTMLInputElement;
    expect(inputAfterRefresh.value).toBe('20');
    expect(document.activeElement).toBe(inputAfterRefresh);
    expect(screen.getByText('zag-worker-abc123').element()).toBeTruthy();

    // 等待补拉完成仍保持输入
    await new Promise((resolve) => setTimeout(resolve, 500));
    await expect.element(screen.getByText('启动容器运行时实例')).toBeVisible();
    expect((screen.getByLabelText('版本').element() as HTMLInputElement).value).toBe('20');
  });

  it('T-CCT-B2: disables force destroy on terminal rows, keeps logs usable and has no horizontal overflow', async () => {
    await setViewport('DESKTOP');
    const screen = await renderWithProviders(<CloudContainersPage />, {
      mocks: [
        {
          request: { query: ADMIN_CLOUD_CONTAINERS },
          result: {
            data: {
              adminCloudContainers: [
                container({ id: 'c-ex', name: 'exited-one', status: 'EXITED' }),
                container({ id: 'c-fail', name: 'failed-one', status: 'FAILED' }),
                container({ id: 'c-des', name: 'destroying-one', status: 'DESTROYING' }),
              ],
              adminCloudContainerControlPlane: { online: true, message: null },
            },
          },
        },
        {
          request: { query: ADMIN_CLOUD_WORKLOADS },
          result: { data: { adminCloudWorkloads: [] } },
        },
        {
          request: {
            query: ADMIN_CLOUD_WORKLOAD_LOGS,
            variables: { containerId: 'c-ex' },
          },
          result: {
            data: {
              adminCloudContainerWorkloadLogs: [
                {
                  id: 'l1',
                  containerId: 'c-ex',
                  workloadId: 'w1',
                  workloadName: 'setup-node',
                  phase: 'INIT',
                  status: 'SUCCESS',
                  script: 'echo "hello"',
                  params: {},
                  required: false,
                  exitCode: 0,
                  log: 'hello\n',
                  startedAt: '2026-10-14T10:00:35Z',
                  finishedAt: '2026-10-14T10:00:40Z',
                },
              ],
            },
          },
        },
      ],
    });

    await expect.element(screen.getByText('exited-one')).toBeVisible();
    for (const name of ['exited-one', 'failed-one', 'destroying-one']) {
      const button = screen.getByRole('button', { name: `强制销毁 ${name}` }).element() as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      button.click();
    }
    expect(document.body.textContent).not.toContain('强制销毁容器运行时实例');

    await screen.getByRole('button', { name: '工作负载日志 exited-one' }).click();
    await expect.element(screen.getByText('工作负载执行日志')).toBeVisible();
    await expect.element(screen.getByText('setup-node')).toBeVisible();

    expectNoHorizontalOverflow();
    await setViewport('MOBILE_NARROW');
    expectNoHorizontalOverflow();
  });
});
