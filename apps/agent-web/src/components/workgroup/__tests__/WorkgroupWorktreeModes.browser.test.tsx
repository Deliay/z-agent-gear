import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  WorkgroupMemberData,
  WorkgroupSharedWorktreeData,
  WorkgroupWorktreeData,
} from '@/graphql/workgroup';
import { expectNoHorizontalOverflow, renderWithProviders, setViewport } from '@/test/browser';
import CreateWorkgroupDialog from '../CreateWorkgroupDialog';
import WorkgroupDashboardTab from '../WorkgroupDashboardTab';
import WorkgroupWorktreesTab from '../WorkgroupWorktreesTab';

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  mutate: vi.fn(async () => ({ data: {} })),
}));

vi.mock('@apollo/client/react', () => ({
  useQuery: (...args: unknown[]) => mocks.useQuery(...args),
  useMutation: () => [mocks.mutate, { loading: false }],
  useApolloClient: () => ({ refetchQueries: vi.fn() }),
}));

const LONG_PATH = `/home/worker/.zag/worktrees/${'very-long-workspace-name-'.repeat(6)}group-shared`;
const LONG_BRANCH = `wg/${'feature-branch-'.repeat(8)}shared`;

const memberRow: WorkgroupWorktreeData = {
  id: 'm-1',
  memberSlug: 'backend-with-a-very-long-role-slug',
  subject: '后端开发',
  kind: 'MEMBER',
  memberState: 'ACTIVE',
  sessionId: 's-1',
  sessionStatus: 'running',
  acpServerType: 'opencode',
  worktreeBranch: LONG_BRANCH,
  worktreePath: LONG_PATH,
  activeSessionCount: 1,
  cleanupState: 'NONE',
  cleanupError: null,
  cleanupAttemptedAt: null,
  removedAt: null,
  cleanupRetryable: true,
};

const sharedRow: WorkgroupSharedWorktreeData = {
  worktreePath: LONG_PATH,
  worktreeBranch: LONG_BRANCH,
  activeSessionCount: 3,
  cleanupState: 'NONE',
  cleanupError: null,
  cleanupAttemptedAt: null,
  removedAt: null,
  cleanupRetryable: true,
};

const members: WorkgroupMemberData[] = [
  {
    id: 'm-1',
    slug: 'shared-member-with-a-very-long-slug',
    kind: 'MEMBER',
    subject: '共享成员',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: 'GROUP_SHARED',
    worktreePath: LONG_PATH,
    worktreeBranch: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    destroyedAt: null,
  },
  {
    id: 'm-2',
    slug: 'workspace-member',
    kind: 'MEMBER',
    subject: '工作目录成员',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-2',
    agentConfig: null,
    worktreeMode: 'WORKING_DIRECTORY',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-12T00:00:00.000Z',
    destroyedAt: null,
  },
];

function installQueries() {
  mocks.useQuery.mockImplementation(
    (doc: { definitions?: Array<{ name?: { value?: string } }> }) => {
      const name = doc?.definitions?.[0]?.name?.value ?? '';
      if (name === 'GetControllers') {
        return {
          data: {
            controllers: [
              { id: 'c-local', name: '本地主机', status: 'online', type: 'local', cloudHost: null },
            ],
          },
          loading: false,
        };
      }
      if (name === 'GetAcpCapabilities') {
        return { data: { acpCapabilities: [{ type: 'opencode', available: true }] }, loading: false };
      }
      if (name === 'GetEnabledWorkingDirectories') {
        return {
          data: {
            workingDirectories: [
              { id: 'ws-1', name: '项目 A', path: '/tmp/a', controllerId: 'c-local' },
            ],
          },
          loading: false,
        };
      }
      if (name === 'GetAcpServerOptions') {
        return { data: { acpServerOptions: { modes: [], models: [] } }, loading: false };
      }
      if (name === 'GetWorkgroupWorktreesOverview') {
        return {
          data: { workgroupWorktrees: [memberRow], workgroupSharedWorktree: sharedRow },
          loading: false,
          error: undefined,
          refetch: vi.fn(),
          startPolling: vi.fn(),
          stopPolling: vi.fn(),
        };
      }
      return { data: undefined, loading: false };
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  installQueries();
});

describe('Worktree 三态窄视口（T-WGWTM-WEB-B1）', () => {
  it('375px 下新建工作组三选一单选可切换，弹窗无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 });
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-3">
        <CreateWorkgroupDialog onClose={vi.fn()} />
      </div>,
      { withToaster: false },
    );

    await expect
      .element(screen.getByLabelText('工作目录', { exact: true }))
      .toBeInTheDocument();
    expect((screen.getByLabelText('工作目录', { exact: true }).element() as HTMLSelectElement).options[0].textContent).toBe(
      '选择工作目录',
    );
    await expect
      .element(screen.getByRole('radiogroup', { name: '工作目录策略' }))
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole('radio', { name: '不建 Worktree（直接使用工作目录）' }))
      .toBeInTheDocument();
    const shared = screen.getByRole('radio', { name: '工作组共享一个 Worktree' });
    await shared.click();
    await expect.element(shared).toBeChecked();
    await expect
      .element(screen.getByRole('radio', { name: '每个成员独立 Worktree' }))
      .not.toBeChecked();

    expectNoHorizontalOverflow(document.documentElement);
    const dialog = screen.getByTestId('create-workgroup-dialog').element() as HTMLElement;
    expectNoHorizontalOverflow(dialog);
  });

  it('375px 下共享行长路径 / 分支截断且保留 title，无横向溢出', async () => {
    await setViewport({ width: 375, height: 812 });
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-2">
        <WorkgroupWorktreesTab workgroupId="wg-1" worktreeMode="GROUP_SHARED" archived />
      </div>,
      { withToaster: false },
    );

    const card = screen.getByTestId('workgroup-shared-worktree').element() as HTMLElement;
    const pathLine = card.querySelector(`[title="${LONG_PATH}"]`) as HTMLElement | null;
    const branchLine = card.querySelector(`[title="${LONG_BRANCH}"]`) as HTMLElement | null;
    expect(pathLine).not.toBeNull();
    expect(branchLine).not.toBeNull();
    expect(pathLine?.className).toContain('truncate');
    expect(branchLine?.className).toContain('truncate');

    expectNoHorizontalOverflow(document.documentElement);
    expectNoHorizontalOverflow(card);
  });

  it('375px 下成员卡工作目录标签不溢出且旧枚举 WORKSPACE 兼容读为直接工作目录', async () => {
    await setViewport({ width: 375, height: 812 });
    const legacyMember: WorkgroupMemberData = {
      ...members[1],
      id: 'm-legacy',
      slug: 'legacy-member',
      subject: '旧值成员',
      worktreeMode: 'WORKSPACE',
      worktreeScope: null,
      worktreePath: null,
      worktreeBranch: null,
    };
    const screen = await renderWithProviders(
      <div className="min-h-dvh w-full bg-background p-2">
        <WorkgroupDashboardTab members={[...members, legacyMember]} onSelectMember={vi.fn()} />
      </div>,
      { withToaster: false },
    );

    const capsule = screen.getByTestId('workgroup-member-worktree-shared-member-with-a-very-long-slug');
    await expect.element(capsule).toBeInTheDocument();
    const element = capsule.element() as HTMLElement;
    const detail = element.querySelector('span:last-child') as HTMLElement | null;
    expect(detail?.className).toContain('truncate');

    const legacyCapsule = screen.getByTestId('workgroup-member-worktree-legacy-member');
    await expect.element(legacyCapsule).toHaveTextContent('直接工作目录');
    await expect.element(legacyCapsule).toHaveTextContent('直接使用工作目录');
    expectNoHorizontalOverflow(document.documentElement);
  });
});
