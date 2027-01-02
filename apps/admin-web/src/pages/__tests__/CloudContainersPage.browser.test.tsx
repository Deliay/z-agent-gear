import { describe, expect, it } from 'vitest';
import CloudContainersPage from '../CloudContainersPage';
import {
  ADMIN_CLOUD_CONTAINERS,
  ADMIN_CLOUD_WORKLOADS,
  ADMIN_CLOUD_WORKLOAD_LOGS,
} from '@/graphql/queries';
import type {
  CloudContainerData,
  CloudWorkloadData,
  CloudWorkloadLogData,
} from '@/graphql/types';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';

function container(overrides: Partial<CloudContainerData> = {}): CloudContainerData {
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
    containerKey: null,
    image: null,
    ...overrides,
  };
}

function workload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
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
    containerKey: null,
    containerImage: null,
    displayName: 'node-env',
    acpCommand: null,
    acpArgs: [],
    protocolMode: 'ACP',
    ptyCliCommand: [],
    hookEnvName: null,
    probeCommand: null,
    visibility: 'PUBLIC',
    visibleTenantIds: [],
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    ...overrides,
  };
}

function containerWorkload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return workload({
    id: 'img-u',
    name: 'ubuntu-container',
    workloadKind: 'CONTAINER',
    initScript: null,
    containerKey: 'ubuntu-container',
    containerImage: 'ubuntu:22.04',
    displayName: 'Ubuntu 22.04',
    ...overrides,
  });
}

function workloadLog(overrides: Partial<CloudWorkloadLogData> = {}): CloudWorkloadLogData {
  return {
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
    ...overrides,
  };
}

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
          result: {
            data: {
              adminCloudWorkloads: [
                containerWorkload(),
                workload({ dependsOnWorkloadIds: ['img-u'] }),
              ],
            },
          },
        },
        {
          request: { query: ADMIN_CLOUD_CONTAINERS },
          delay: 400,
          result: {
            data: {
              adminCloudContainers: [container({ name: 'zag-worker-refreshed' })],
              adminCloudContainerControlPlane: { online: true, message: null },
            },
          },
        },
      ],
    });

    await expect.element(screen.getByText('zag-worker-abc123')).toBeVisible();
    await screen.getByRole('button', { name: '启动' }).click();
    await expect.element(screen.getByText('启动容器运行时实例')).toBeVisible();
    expect(screen.getByLabelText('基础镜像').element().textContent).toContain('Ubuntu 22.04');
    await screen.getByRole('checkbox', { name: 'node-env' }).click();
    const versionInput = screen.getByLabelText('版本');
    await versionInput.fill('20');
    await versionInput.click();
    const inputEl = versionInput.element() as HTMLInputElement;
    expect(inputEl.value).toBe('20');
    expect(document.activeElement).toBe(inputEl);

    // 模拟标签页切到后台：等待一帧确认 hidden=true 已提交，再切回可见触发补拉
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise((resolve) => setTimeout(resolve, 50));

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    // 等待补拉进入 loading=true（仍保留旧 data）阶段
    await new Promise((resolve) => setTimeout(resolve, 100));

    // 补拉延迟期间不卸载页面/弹窗、不丢失旧数据/输入与焦点
    await expect.element(screen.getByText('启动容器运行时实例')).toBeVisible();
    await expect.element(screen.getByText('zag-worker-abc123')).toBeVisible();
    const inputAfterRefresh = screen.getByLabelText('版本').element() as HTMLInputElement;
    expect(inputAfterRefresh.value).toBe('20');
    expect(document.activeElement).toBe(inputAfterRefresh);
    expect(screen.getByLabelText('基础镜像').element().textContent).toContain('Ubuntu 22.04');

    // 等待补拉完成：新数据到达（证明 refetch 确实发生）且输入/焦点仍保持
    await expect.element(screen.getByText('zag-worker-refreshed')).toBeVisible();
    await expect.element(screen.getByText('启动容器运行时实例')).toBeVisible();
    const inputAfterReload = screen.getByLabelText('版本').element() as HTMLInputElement;
    expect(inputAfterReload.value).toBe('20');
    expect(document.activeElement).toBe(inputAfterReload);
    expect(screen.getByLabelText('基础镜像').element().textContent).toContain('Ubuntu 22.04');
    expect(document.body.textContent).not.toContain('zag-worker-abc123');

    delete (document as unknown as { hidden?: boolean }).hidden;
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
              adminCloudContainerWorkloadLogs: [workloadLog()],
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

  it('T-AWCI-CCT-B3: 容器列表基础镜像长地址/多容器行在桌面与窄视口无横向溢出', async () => {
    await setViewport('DESKTOP');
    const longImage = `registry.example.com/zero-tools/${'a'.repeat(220)}:latest`;
    const screen = await renderWithProviders(<CloudContainersPage />, {
      mocks: [
        {
          request: { query: ADMIN_CLOUD_CONTAINERS },
          result: {
            data: {
              adminCloudContainers: [
                container({
                  id: 'c1',
                  name: 'zag-worker-nixos',
                  containerKey: 'nixos-container',
                  image: longImage,
                }),
                container({
                  id: 'c2',
                  name: 'zag-worker-legacy',
                  containerKey: null,
                  image: null,
                }),
              ],
              adminCloudContainerControlPlane: { online: true, message: null },
            },
          },
        },
        {
          request: { query: ADMIN_CLOUD_WORKLOADS },
          result: {
            data: {
              adminCloudWorkloads: [
                containerWorkload({
                  id: 'img-u',
                  displayName: `Ubuntu ${'很长'.repeat(20)}`,
                  containerImage: `registry.example.com/zero-tools/${'b'.repeat(120)}:ubuntu`,
                }),
                containerWorkload({
                  id: 'img-n',
                  name: 'nixos-container',
                  containerKey: 'nixos-container',
                  displayName: `NixOS ${'很长'.repeat(20)}`,
                  containerImage: `registry.example.com/zero-tools/${'c'.repeat(120)}:nixos`,
                }),
              ],
            },
          },
        },
      ],
    });

    await expect.element(screen.getByText('zag-worker-nixos')).toBeVisible();
    await expect.element(screen.getByText('zag-worker-legacy')).toBeVisible();
    expectNoHorizontalOverflow();
    await setViewport('MOBILE_NARROW');
    expectNoHorizontalOverflow();
  });
});
