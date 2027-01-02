import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import StartContainerDialog from '@/components/cloud-containers/StartContainerDialog';
import type { CloudWorkloadData } from '@/graphql/types';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
} from '@/test/browser';

const LONG_UNBROKEN = 'a'.repeat(180);

function workload(overrides: Partial<CloudWorkloadData> = {}): CloudWorkloadData {
  return {
    id: 'w',
    name: 'workload',
    initScript: 'echo init',
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: false,
    workloadKind: 'STANDARD',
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

function dialogContent(): HTMLElement {
  const el = document.querySelector('[data-slot="dialog-content"]') as HTMLElement | null;
  if (!el) throw new Error('dialog content not found');
  return el;
}

describe('StartContainerDialog（browser）', () => {
  it('T-AWCI-DLG-B1 基础镜像选择器/长镜像地址/长负载名在窄视口不溢出，切换镜像清理并提示空态', async () => {
    await setViewport('MOBILE_NARROW');
    const ubuntu = containerWorkload({
      displayName: `Ubuntu ${'很长的展示名'.repeat(8)}`,
      containerImage: `registry.example.com/zero-tools/worker-ubuntu:${LONG_UNBROKEN}`,
    });
    const nixos = containerWorkload({
      id: 'img-n',
      name: 'nixos-container',
      containerKey: 'nixos-container',
      containerImage: `registry.example.com/zero-tools/worker-nixos:${LONG_UNBROKEN}`,
      displayName: `NixOS ${'很长的展示名'.repeat(8)}`,
    });
    const ubuntuWorkload = workload({
      id: 'u1',
      name: `Ubuntu Workload ${LONG_UNBROKEN}`,
      dependsOnWorkloadIds: ['img-u'],
    });
    const onStart = vi.fn().mockResolvedValue(undefined);
    await renderWithProviders(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={[ubuntu, nixos, ubuntuWorkload]}
        onStart={onStart}
      />,
    );

    await expect.element(page.getByLabelText('基础镜像')).toBeVisible();
    await expect.element(page.getByRole('checkbox', { name: ubuntuWorkload.name })).toBeVisible();
    expectNoHorizontalOverflow(dialogContent());
    expectNoHorizontalOverflow();

    // 选择 Ubuntu 负载后切换 NixOS：清理不兼容项并提示，同时展示空态
    await page.getByRole('checkbox', { name: ubuntuWorkload.name }).click();
    await page.getByLabelText('基础镜像').click();
    await page.getByRole('option', { name: /NixOS/ }).click();
    await expect.element(page.getByRole('status')).toBeVisible();
    await expect.element(page.getByText('当前基础镜像暂无兼容的工作负载')).toBeVisible();
    expectNoHorizontalOverflow(dialogContent());
    expectNoHorizontalOverflow();

    await expect.element(page.getByRole('button', { name: '确认启动' })).toBeVisible();
  });
});
