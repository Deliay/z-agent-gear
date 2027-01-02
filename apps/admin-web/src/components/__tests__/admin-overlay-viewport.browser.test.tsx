import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import { page } from 'vitest/browser';
import StartContainerDialog from '../cloud-containers/StartContainerDialog';
import WorkloadLogsDialog from '../cloud-containers/WorkloadLogsDialog';
import SpecFormDialog from '../cloud-host-specs/SpecFormDialog';
import WorkloadFormDialog from '../cloud-workloads/WorkloadFormDialog';
import {
  setViewport,
  setAppViewportOverride,
  expectElementWithinAppViewport,
  expectNoHorizontalOverflow,
} from '@/test/browser';

vi.mock('@apollo/client/react', () => ({
  useQuery: () => ({
    data: {
      adminCloudContainerWorkloadLogs: Array.from({ length: 20 }, (_, index) => ({
        id: `l-${index}`,
        containerId: 'c1',
        workloadId: 'w1',
        workloadName: `workload-${index}`,
        phase: 'INIT',
        status: 'SUCCESS',
        script: 'echo hello',
        params: { version: '22' },
        required: false,
        exitCode: 0,
        log: `line ${index}\n${'log output '.repeat(30)}`,
        startedAt: '2026-10-14T10:00:35Z',
        finishedAt: '2026-10-14T10:00:40Z',
      })),
    },
    loading: false,
    error: undefined,
    refetch: vi.fn(),
  }),
}));

const workloads = [
  {
    id: 'img-u',
    name: 'ubuntu-container',
    initScript: null,
    postScript: null,
    paramSchema: [],
    dependsOnWorkloadIds: [],
    isPreset: true,
    workloadKind: 'CONTAINER' as const,
    containerKey: 'ubuntu-container',
    containerImage: 'ubuntu:22.04',
    displayName: 'Ubuntu 22.04',
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  },
  ...Array.from({ length: 14 }, (_, index) => ({
    id: `w-${index}`,
    name: `宿主机组件-${index}-很长很长的名称用于窄屏布局与内部滚动测试`,
    initScript: 'echo init',
    postScript: null,
    paramSchema: [{ key: 'version', label: '版本', type: 'TEXT' as const, options: [], defaultValue: '22' }],
    dependsOnWorkloadIds: [],
    isPreset: false,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  })),
];

function dialogContent(): HTMLElement {
  const el = document.querySelector('[data-slot="dialog-content"]') as HTMLElement | null;
  if (!el) throw new Error('dialog content not found');
  return el;
}

describe('admin 业务弹窗（L2 real Chromium 有效视口帧）', () => {
  it('StartContainerDialog 在窄屏键盘覆盖帧内完整可见，长列表仅内部滚动且确认按钮可点', async () => {
    const onStart = vi.fn().mockResolvedValue(undefined);
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await render(
      <StartContainerDialog
        open
        onOpenChange={vi.fn()}
        workloads={workloads}
        onStart={onStart}
      />,
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    await expect.element(page.getByLabelText('基础镜像')).toBeVisible();
    const content = dialogContent();
    expectElementWithinAppViewport(content);
    expect(content.scrollHeight).toBeGreaterThan(content.clientHeight);
    expectNoHorizontalOverflow(document.documentElement);
    const submit = page.getByRole('button', { name: '确认启动' });
    await expect.element(submit).toBeVisible();
    content.scrollTop = content.scrollHeight;
    await expect.element(submit).toBeVisible();
    await submit.click();
    expect(onStart).toHaveBeenCalled();
  });

  it('WorkloadLogsDialog 在窄屏键盘覆盖帧内完整可见并保留固定像素日志滚动块', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await render(
      <WorkloadLogsDialog open onOpenChange={vi.fn()} containerId="c1" containerName="zag-worker" />,
    );
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const content = dialogContent();
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    expect(content.querySelector('.max-h-40, .max-h-48, .max-h-32')).not.toBeNull();
    expectNoHorizontalOverflow(document.documentElement);
  });

  it('SpecFormDialog 在窄屏键盘覆盖帧内完整可见，保存操作可达', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await render(<SpecFormDialog open onOpenChange={vi.fn()} onSave={vi.fn().mockResolvedValue(undefined)} />);
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const content = dialogContent();
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    const save = page.getByRole('button', { name: '保存' });
    await expect.element(save).toBeVisible();
  });

  it('WorkloadFormDialog 在窄屏键盘覆盖帧内完整可见，保存操作可达且无横向溢出', async () => {
    await setViewport('MOBILE_NARROW');
    setAppViewportOverride({ heightPx: 420, offsetTopPx: 40 });
    await render(<WorkloadFormDialog open onOpenChange={vi.fn()} onSave={vi.fn().mockResolvedValue(undefined)} />);
    await expect.element(page.getByRole('dialog')).toBeVisible();
    const content = dialogContent();
    await expect.poll(() => content.getBoundingClientRect().width).toBeGreaterThan(0);
    expectElementWithinAppViewport(content);
    expectNoHorizontalOverflow(document.documentElement);
    await page.getByRole('radio', { name: 'Harness' }).click();
    await expect.element(page.getByText('Harness 配置', { exact: true })).toBeVisible();
    expectNoHorizontalOverflow(content);
  });
});
