import { describe, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import {
  expectNoHorizontalOverflow,
  renderWithProviders,
  setViewport,
  VIEWPORTS,
} from '@/test/browser';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import WorkgroupDashboardTab from '../WorkgroupDashboardTab';

const longMember: WorkgroupMemberData = {
  id: 'm-1',
  slug: 'backend-with-a-very-long-slug-name',
  kind: 'MEMBER',
  subject: '负责超长名称的后端服务开发与联调验证成员',
  statusSubject: '正在处理一个非常非常长的状态主题，用于验证窄视口下不会撑破布局',
  statusDescription:
    '这段状态描述同样非常长且包含连续无空格内容ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  state: 'ACTIVE',
  sessionId: 's-1',
  statusUpdatedAt: new Date().toISOString(),
  sessionStatus: 'idling',
  lastSessionActivityAt: new Date().toISOString(),
  idleActionCount: 2,
  idleActionAt: new Date().toISOString(),
  idleStalled: true,
  agentConfig: { acpServerType: 'opencode', modeId: 'build', modelId: 'gpt-5' },
  worktreeMode: 'INHERIT',
  worktreeScope: null,
  worktreePath: null,
  worktreeBranch: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  destroyedAt: null,
};

function renderDashboard() {
  return renderWithProviders(
    <div className="w-full">
      <WorkgroupDashboardTab
        members={[longMember]}
        onSelectMember={vi.fn()}
        onNudgeMember={vi.fn(async () => undefined)}
      />
    </div>,
  );
}

describe('T-WGWEB-B1 工作组 Dashboard 窄视口布局', () => {
  it('320px 下成员行无横向溢出，长状态文案与运行态信息不撑破', async () => {
    await setViewport(VIEWPORTS.MOBILE_NARROW);
    await renderDashboard();

    await expect.element(page.getByTestId('workgroup-dashboard')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    const row = page.getByTestId(`workgroup-member-row-${longMember.slug}`).element() as HTMLElement;
    expectNoHorizontalOverflow(row);

    const runtime = page
      .getByTestId(`workgroup-member-runtime-${longMember.slug}`)
      .element() as HTMLElement;
    expectNoHorizontalOverflow(runtime);
  });
});

describe('T-WGWEB-B2 催促弹窗窄视口布局', () => {
  it('320px 下打开催促弹窗无横向溢出', async () => {
    await setViewport(VIEWPORTS.MOBILE_NARROW);
    await renderDashboard();

    await page.getByTestId(`workgroup-member-nudge-${longMember.slug}`).click();
    await expect.element(page.getByTestId('workgroup-nudge-dialog')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('workgroup-nudge-dialog').element() as HTMLElement,
    );
  });
});

describe('T-WGWEB-B4 更换模型入口窄视口布局（#762）', () => {
  const switchableMember: WorkgroupMemberData = {
    ...longMember,
    effectiveModelId: 'provider/very-long-model-id-0123456789abcdef',
    effectiveModeId: 'mode-0123456789abcdef',
    availableModels: [
      {
        id: 'provider/very-long-model-id-0123456789abcdef',
        name: 'Very-Long-Model-Name-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        provider: 'provider-with-a-very-long-name',
      },
      {
        id: 'provider/second-model-id-0123456789abcdef',
        name: 'Second-Model-Name-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
        provider: 'another-provider',
      },
    ],
    availableModes: [],
  };

  async function renderSwitchableDashboard() {
    return renderWithProviders(
      <div className="w-full">
        <WorkgroupDashboardTab
          members={[switchableMember]}
          onSelectMember={vi.fn()}
          onNudgeMember={vi.fn(async () => undefined)}
          onSwitchMemberModel={vi.fn(async () => undefined)}
        />
      </div>,
    );
  }

  it('320px 下成员行同时展示催促与更换模型入口且无横向溢出', async () => {
    await setViewport(VIEWPORTS.MOBILE_NARROW);
    await renderSwitchableDashboard();

    await expect
      .element(page.getByTestId(`workgroup-member-switch-model-${switchableMember.slug}`))
      .toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);

    const row = page
      .getByTestId(`workgroup-member-row-${switchableMember.slug}`)
      .element() as HTMLElement;
    expectNoHorizontalOverflow(row);
  });

  it('320px 下打开更换模型弹窗无横向溢出', async () => {
    await setViewport(VIEWPORTS.MOBILE_NARROW);
    await renderSwitchableDashboard();

    await page.getByTestId(`workgroup-member-switch-model-${switchableMember.slug}`).click();
    await expect.element(page.getByTestId('workgroup-switch-model-dialog')).toBeVisible();
    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(
      page.getByTestId('workgroup-switch-model-dialog').element() as HTMLElement,
    );
  });
});
