import { describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
  VIEWPORTS,
} from '@/test/browser';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import WorkgroupSwitchModelDialog from '../WorkgroupSwitchModelDialog';

const LONG_MODEL_ID = 'provider/super-long-model-id-without-any-breakpoints-0123456789abcdef';
const LONG_MODEL_NAME =
  'Super-Long-Model-Name-Without-Any-Break-Points-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

const longMember: WorkgroupMemberData = {
  id: 'm-1',
  slug: 'backend-with-a-very-long-slug-name',
  kind: 'MEMBER',
  subject: '负责超长名称的后端服务开发与联调验证成员',
  statusSubject: null,
  statusDescription: null,
  state: 'ACTIVE',
  sessionId: 's-1',
  sessionStatus: 'idling',
  agentConfig: null,
  effectiveModelId: LONG_MODEL_ID,
  effectiveModeId: 'mode-with-a-very-long-identifier-0123456789abcdef',
  availableModels: [
    { id: LONG_MODEL_ID, name: LONG_MODEL_NAME, provider: 'provider-with-a-very-long-name' },
    {
      id: 'another/very-long-model-id-0123456789abcdefghijklmnopqrstuvwxyz',
      name: '另一个超长模型名称ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
      provider: 'another-provider-with-long-name',
    },
  ],
  availableModes: [
    {
      id: 'mode-with-a-very-long-identifier-0123456789abcdef',
      name: 'Mode-Name-Without-Breakpoints-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
      description: '超长模式描述ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    },
  ],
  worktreeMode: 'INHERIT',
  worktreeScope: null,
  worktreePath: null,
  worktreeBranch: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  destroyedAt: null,
};

async function renderDialog() {
  return renderWithProviders(
    <WorkgroupSwitchModelDialog
      open
      member={longMember}
      onOpenChange={vi.fn()}
      onConfirm={vi.fn(async () => undefined)}
    />,
  );
}

describe('T-WGWEB-B3 更换模型弹窗窄视口布局', () => {
  it('320px 下超长模型名 / 模式名不撑破弹窗与视口', async () => {
    await setViewport(VIEWPORTS.MOBILE_NARROW);
    await renderDialog();

    await expect.element(page.getByTestId('workgroup-switch-model-dialog')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    const dialog = page.getByTestId('workgroup-switch-model-dialog').element() as HTMLElement;
    expectNoHorizontalOverflow(dialog);

    const current = page.getByTestId('workgroup-switch-model-current').element() as HTMLElement;
    expectNoHorizontalOverflow(current);
  });

  it('桌面视口下弹窗内容仍在视口内且无横向溢出', async () => {
    await setViewport(VIEWPORTS.DESKTOP);
    await renderDialog();

    await expect.element(page.getByTestId('workgroup-switch-model-dialog')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('workgroup-switch-model-dialog').element() as HTMLElement,
    );
  });

  it('模型单选组支持键盘方向键切换选中，Enter 提交（原生 radio 语义）', async () => {
    await setViewport(VIEWPORTS.DESKTOP);
    const onConfirm = vi.fn(async () => undefined);
    await renderWithProviders(
      <WorkgroupSwitchModelDialog
        open
        member={longMember}
        onOpenChange={vi.fn()}
        onConfirm={onConfirm}
      />,
    );

    const firstOption = page
      .getByTestId(`workgroup-switch-model-option-${LONG_MODEL_ID}`)
      .element() as HTMLInputElement;
    expect(firstOption.checked).toBe(true);
    firstOption.focus();

    await userEvent.keyboard('{ArrowDown}');

    const secondId = 'another/very-long-model-id-0123456789abcdefghijklmnopqrstuvwxyz';
    const secondOption = page
      .getByTestId(`workgroup-switch-model-option-${secondId}`)
      .element() as HTMLInputElement;
    await vi.waitFor(() => expect(secondOption.checked).toBe(true));

    const submit = page
      .getByTestId('workgroup-switch-model-submit')
      .element() as HTMLButtonElement;
    expect(submit.disabled).toBe(false);
    submit.focus();
    await userEvent.keyboard('{Enter}');

    await vi.waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
    expect(onConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ modelId: secondId }),
    );
  });
});
