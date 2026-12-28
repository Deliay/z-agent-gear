import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NeedsYouItemData } from '../../../graphql/types';
import { resetWorkspaceStore, syncWorkspaceContext } from '../../../stores/workspace';
import { PermissionCard } from '../PermissionCard';
import { ElicitationCard } from '../ElicitationCard';
import { SessionReviewCard } from '../SessionReviewCard';
import { WorkflowHumanNodeCard } from '../WorkflowHumanNodeCard';
import { WorkgroupStalledCard } from '../WorkgroupStalledCard';
import { ReviewDiffSummary } from '../ReviewDiffSummary';
import { RESPOND_PERMISSION, RESPOND_ELICITATION } from '../../../graphql/mutations';
import { SUBMIT_SESSION_REVIEW } from '../../../graphql/preview';
import { COMPLETE_HUMAN_NODE, REJECT_NODE } from '../../../graphql/workflow';
import { NUDGE_WORKGROUP_MEMBER } from '../../../graphql/workgroup';
import { SESSION_GIT_STATUS } from '../../../graphql/queries';

const apollo = vi.hoisted(() => ({
  mutation: vi.fn(),
  mutationOptions: [] as unknown[],
  query: vi.fn(),
  queryOptions: [] as unknown[],
}));

vi.mock('@apollo/client/react', () => ({
  useMutation: (document: unknown, options?: unknown) => {
    apollo.mutationOptions.push([document, options]);
    return [apollo.mutation, { loading: false }];
  },
  useQuery: (document: unknown, options?: Record<string, unknown>) => {
    apollo.queryOptions.push([document, options]);
    if (options?.skip) return { data: undefined, loading: false, error: undefined };
    return apollo.query(document, options);
  },
}));

const base = (overrides: Partial<NeedsYouItemData>): NeedsYouItemData => ({
  key: 'permission:p1',
  kind: 'PERMISSION',
  sourceId: 'source-1',
  title: '需要执行权限确认',
  subtitle: '会话 · 重构',
  route: '/sessions/s1',
  createdAt: '2026-12-25T00:00:00.000Z',
  expiresAt: null,
  sessionId: 's1',
  permission: { requestId: 'p1', toolCall: { toolCallId: 'tc1', title: 'shell', kind: 'execute', rawInput: { command: 'npm test' } }, options: [] },
  elicitation: null,
  review: null,
  workflowHumanNode: null,
  workgroupStalled: null,
  ...overrides,
});

describe('Needs You 卡片的操作与状态（F21）', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    cleanup();
    apollo.mutationOptions.length = 0;
    apollo.queryOptions.length = 0;
    apollo.mutation.mockResolvedValue({ data: {} });
    apollo.query.mockReturnValue({ data: undefined, loading: false, error: undefined });
    resetWorkspaceStore();
  });

  it('PermissionCard：允许一次/始终允许/拒绝按选项渲染；提交复用 respondPermission；冲突按已消解', async () => {
    const onResolved = vi.fn();
    const item = base({
      permission: {
        requestId: 'p1',
        toolCall: { toolCallId: 'tc1', title: 'shell', kind: 'execute', rawInput: { command: 'npm test' } },
        options: [
          { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'allow_always', name: 'Allow always', kind: 'allow_always' },
          { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });
    render(<PermissionCard item={item} onResolved={onResolved} />);
    expect(screen.getByText('$ npm test')).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-permission-allow-always')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('needs-you-permission-allow-once'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('permission:p1'));
    expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { requestId: 'p1', outcome: 'selected', optionId: 'allow_once' },
    });
    expect((apollo.mutationOptions[0] as unknown[])[0]).toBe(RESPOND_PERMISSION);

    apollo.mutation.mockRejectedValueOnce(new Error('Todo item not found or already handled'));
    const conflictResolved = vi.fn();
    cleanup();
    render(<PermissionCard item={item} onResolved={conflictResolved} />);
    fireEvent.click(screen.getByTestId('needs-you-permission-reject'));
    await waitFor(() =>
      expect(conflictResolved).toHaveBeenCalledWith('permission:p1', { alreadyResolved: true }),
    );
  });

  it('PermissionCard：无选项不伪造按钮，引导前往会话；失败保留卡片并展示错误', async () => {
    const onResolved = vi.fn();
    cleanup();
    render(<PermissionCard item={base({})} onResolved={onResolved} />);
    expect(screen.queryByTestId('needs-you-permission-allow-once')).toBeNull();
    expect(screen.getByText('前往会话')).toHaveAttribute('href', '/sessions/s1');

    apollo.mutation.mockRejectedValueOnce(new Error('network down'));
    const withOption = base({
      permission: {
        requestId: 'p1',
        toolCall: null,
        options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
      },
    });
    cleanup();
    render(<PermissionCard item={withOption} onResolved={onResolved} />);
    fireEvent.click(screen.getByTestId('needs-you-permission-allow-once'));
    await waitFor(() => expect(screen.getAllByText('network down').length).toBeGreaterThan(0));
    expect(onResolved).not.toHaveBeenCalled();
  });

  it('PermissionCard：只有 allow_once（无 allow_always）不渲染始终允许；过期禁用操作', () => {
    const item = base({
      expiresAt: '2020-01-01T00:00:00.000Z',
      permission: {
        requestId: 'p1',
        toolCall: null,
        options: [{ optionId: 'allow_once', name: 'Allow', kind: 'allow_once' }],
      },
    });
    render(<PermissionCard item={item} onResolved={vi.fn()} />);
    expect(screen.queryByTestId('needs-you-permission-allow-always')).toBeNull();
    expect(screen.getByTestId('needs-you-permission-allow-once')).toBeDisabled();
    expect(screen.getByText('审批已过期，系统将自动移除。')).toBeInTheDocument();
  });

  it('ElicitationCard：表单必填校验与提交复用 respondElicitation；不支持 schema 降级前往会话', async () => {
    const onResolved = vi.fn();
    const item = base({
      key: 'elicitation:e1',
      kind: 'ELICITATION',
      sourceId: 'i1',
      route: '/sessions/s1',
      permission: null,
      elicitation: {
        requestId: 'e1',
        mode: 'form',
        message: '请填写变更说明',
        requestedSchema: {
          type: 'object',
          properties: { note: { type: 'string', title: '说明' } },
          required: ['note'],
        },
        url: null,
      },
    });
    render(<ElicitationCard item={item} onResolved={onResolved} />);
    expect(screen.getByTestId('needs-you-elicitation-accept')).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/说明/), { target: { value: '已完成' } });
    expect(screen.getByTestId('needs-you-elicitation-accept')).not.toBeDisabled();
    fireEvent.click(screen.getByTestId('needs-you-elicitation-accept'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('elicitation:e1'));
    expect((apollo.mutationOptions[0] as unknown[])[0]).toBe(RESPOND_ELICITATION);
    expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { requestId: 'e1', action: 'accept', values: { note: '已完成' } },
    });

    const unsupported = base({
      key: 'elicitation:e2',
      kind: 'ELICITATION',
      permission: null,
      elicitation: { requestId: 'e2', mode: 'form', message: '复杂问题', requestedSchema: null, url: null },
    });
    cleanup();
    render(<ElicitationCard item={unsupported} onResolved={vi.fn()} />);
    expect(screen.getByText('前往会话处理')).toHaveAttribute('href', '/sessions/s1');
  });

  it('ElicitationCard：URL 模式仅允许 http/https 外链并安全打开后 accept', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const onResolved = vi.fn();
    const item = base({
      key: 'elicitation:e3',
      kind: 'ELICITATION',
      permission: null,
      elicitation: { requestId: 'e3', mode: 'url', message: '打开文档', requestedSchema: null, url: 'https://example.com/docs' },
    });
    render(<ElicitationCard item={item} onResolved={onResolved} />);
    fireEvent.click(screen.getByTestId('needs-you-elicitation-open-url'));
    expect(openSpy).toHaveBeenCalledWith('https://example.com/docs', '_blank', 'noopener,noreferrer');
    await waitFor(() => expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { requestId: 'e3', action: 'accept', values: null },
    }));

    cleanup();
    const bad = base({
      key: 'elicitation:e4',
      kind: 'ELICITATION',
      permission: null,
      elicitation: { requestId: 'e4', mode: 'url', message: '打开', requestedSchema: null, url: 'javascript:alert(1)' },
    });
    render(<ElicitationCard item={bad} onResolved={vi.fn()} />);
    expect(screen.getByTestId('needs-you-elicitation-open-url')).toBeDisabled();
    expect(screen.getByText('链接地址无效或不安全')).toBeInTheDocument();
    openSpy.mockRestore();
  });

  it('SessionReviewCard：通过可不填意见；驳回/仅评论需意见；提交复用 submitSessionReview', async () => {
    const onResolved = vi.fn();
    const item = base({
      key: 'review:r1',
      kind: 'SESSION_REVIEW',
      sourceId: 'r1',
      title: '待审查变更',
      route: '/sessions/s1?review=r1',
      permission: null,
      review: { reviewId: 'r1', files: ['src/a.ts', 'src/b.ts'], summary: '请审查' },
    });
    render(<SessionReviewCard item={item} onResolved={onResolved} />);
    expect(screen.getByTestId('needs-you-review-reject')).toBeDisabled();
    expect(screen.getByTestId('needs-you-review-comment-submit')).toBeDisabled();
    fireEvent.click(screen.getByTestId('needs-you-review-approve'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('review:r1'));
    expect((apollo.mutationOptions[0] as unknown[])[0]).toBe(SUBMIT_SESSION_REVIEW);
    expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { id: 'r1', input: { fileReviews: {}, comment: null, status: 'approve' } },
    });
    expect(screen.getByText('2 个文件')).toBeInTheDocument();
    expect(screen.getByText('查看完整评审')).toHaveAttribute('href', '/sessions/s1?review=r1');

    fireEvent.change(screen.getByTestId('needs-you-review-comment'), { target: { value: '需补充测试' } });
    fireEvent.click(screen.getByTestId('needs-you-review-reject'));
    await waitFor(() => expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { id: 'r1', input: { fileReviews: {}, comment: '需补充测试', status: 'reject' } },
    }));
    fireEvent.click(screen.getByTestId('needs-you-review-comment-submit'));
    await waitFor(() => expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { id: 'r1', input: { fileReviews: {}, comment: '需补充测试', status: 'comment' } },
    }));
  });

  it('SessionReviewCard：冲突/失败映射；ReviewDiffSummary 按需懒加载并过滤评审文件', async () => {
    apollo.query.mockReturnValue({
      data: {
        sessionGitStatus: {
          isGitRepo: true,
          staged: [{ path: 'src/a.ts', additions: 5, deletions: 2, area: 'staged' }],
          unstaged: [{ path: 'other.ts', additions: 1, deletions: 0 }],
          untracked: [],
        },
      },
      loading: false,
      error: undefined,
    });
    render(<ReviewDiffSummary sessionId="s1" files={['src/a.ts']} />);
    expect(apollo.query).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('needs-you-review-diff-toggle'));
    expect(await screen.findByText('src/a.ts')).toBeInTheDocument();
    expect(screen.getByText('+5')).toBeInTheDocument();
    expect(screen.queryByText('other.ts')).toBeNull();
    expect((apollo.queryOptions[0] as unknown[])[0]).toBe(SESSION_GIT_STATUS);

    const onResolved = vi.fn();
    apollo.mutation.mockRejectedValueOnce(new Error('Review not found or already resolved'));
    const item = base({
      key: 'review:r2',
      kind: 'SESSION_REVIEW',
      sourceId: 'r2',
      permission: null,
      review: { reviewId: 'r2', files: ['a.ts'], summary: null },
    });
    cleanup();
    cleanup();
    render(<SessionReviewCard item={item} onResolved={onResolved} />);
    fireEvent.click(screen.getByTestId('needs-you-review-approve'));
    await waitFor(() =>
      expect(onResolved).toHaveBeenCalledWith('review:r2', { alreadyResolved: true }),
    );
  });

  it('ReviewDiffSummary：查询失败回退评审文件清单', async () => {
    apollo.query.mockReturnValue({ data: undefined, loading: false, error: new Error('fail') });
    render(<ReviewDiffSummary sessionId="s1" files={['src/a.ts']} />);
    fireEvent.click(screen.getByTestId('needs-you-review-diff-toggle'));
    expect(await screen.findByText('src/a.ts')).toBeInTheDocument();
    expect(screen.getByText('变更摘要加载失败，以下为评审文件清单：')).toBeInTheDocument();
  });

  it('WorkflowHumanNodeCard：通过/打回/首节点不可打回/不可用/只读禁用', async () => {
    const onResolved = vi.fn();
    const item = base({
      key: 'workflow:i1:n1',
      kind: 'WORKFLOW_HUMAN_NODE',
      sourceId: 'n1',
      title: '工作流人类节点',
      route: '/workflows/i1',
      permission: null,
      workflowHumanNode: {
        instanceId: 'i1',
        nodeId: 'n1',
        instanceName: '发布流程',
        nodeName: '人工审核',
        nodeDescription: '确认产物',
        nodeStatus: 'READY',
        canReject: true,
        unavailableReason: null,
      },
    });
    render(<WorkflowHumanNodeCard item={item} onResolved={onResolved} />);
    expect(screen.getByTestId('needs-you-workflow-reject')).toBeDisabled();
    fireEvent.change(screen.getByTestId('needs-you-workflow-output'), { target: { value: '产物 A' } });
    fireEvent.click(screen.getByTestId('needs-you-workflow-complete'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('workflow:i1:n1'));
    expect((apollo.mutationOptions[0] as unknown[])[0]).toBe(COMPLETE_HUMAN_NODE);
    expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { instanceId: 'i1', nodeId: 'n1', input: '产物 A' },
    });

    fireEvent.change(screen.getByTestId('needs-you-workflow-reason'), { target: { value: '请补充产物' } });
    fireEvent.click(screen.getByTestId('needs-you-workflow-reject'));
    await waitFor(() => expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { instanceId: 'i1', nodeId: 'n1', reason: '请补充产物' },
    }));
    expect(apollo.mutationOptions.find((entry) => (entry as unknown[])[0] === REJECT_NODE)).toBeTruthy();

    cleanup();
    render(
      <WorkflowHumanNodeCard
        item={base({
          key: 'workflow:i1:n0',
          workflowHumanNode: { ...item.workflowHumanNode!, nodeId: 'n0', canReject: false },
        })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.getByTestId('needs-you-workflow-reject')).toBeDisabled();
    expect(screen.getByText('当前节点为首节点，无上游可打回。')).toBeInTheDocument();

    cleanup();
    render(
      <WorkflowHumanNodeCard
        item={base({
          key: 'workflow:i2:n1',
          workflowHumanNode: { ...item.workflowHumanNode!, instanceId: 'i2', unavailableReason: 'CONTROLLER_OFFLINE' },
        })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.getByText(/工作流实例不可用：控制器离线/)).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-workflow-complete')).toBeDisabled();

    cleanup();
    syncWorkspaceContext({
      userId: 'u1',
      tenants: [{ tenant: { id: 't', name: 'T', type: 'team', memberCount: 1 }, role: 'developer' }],
      workspaces: [
        {
          id: 'g',
          name: 'G',
          type: 'global',
          tenant: { id: 't', name: 'T', type: 'team', memberCount: 1 },
          memberCount: 1,
          myRole: 'developer',
          readOnly: true,
          createdAt: '',
        },
      ],
    });
    render(<WorkflowHumanNodeCard item={base({ key: 'workflow:ro', workflowHumanNode: item.workflowHumanNode })} onResolved={vi.fn()} />);
    expect(screen.getByText(/当前工作区只读/)).toBeInTheDocument();
    expect(screen.getByTestId('needs-you-workflow-complete')).toBeDisabled();
  });

  it('WorkgroupStalledCard：催促弹窗提交复用 nudgeWorkgroupMember；只读禁用', async () => {
    const onResolved = vi.fn();
    const item = base({
      key: 'workgroup:g1:m1',
      kind: 'WORKGROUP_STALLED',
      sourceId: 'm1',
      title: '工作群组成员空闲停滞',
      route: '/workgroups/g1',
      permission: null,
      workgroupStalled: {
        workgroupId: 'g1',
        workgroupName: '发布组',
        memberId: 'm1',
        memberSlug: 'dev',
        memberSubject: '开发者',
        statusSubject: '等待中',
        statusDescription: '等待确认',
        lastSessionActivityAt: '2026-12-25T00:00:00Z',
        idleActionAt: '2026-12-25T00:05:00Z',
      },
    });
    render(<WorkgroupStalledCard item={item} onResolved={onResolved} />);
    expect(screen.getByText(/开发者/)).toBeInTheDocument();
    expect(screen.getByText('前往工作组')).toHaveAttribute('href', '/workgroups/g1');
    fireEvent.click(screen.getByTestId('needs-you-workgroup-nudge'));
    const dialog = await screen.findByTestId('workgroup-nudge-dialog');
    expect(dialog).toBeInTheDocument();
    fireEvent.change(screen.getByTestId('workgroup-nudge-note'), { target: { value: '继续推进' } });
    fireEvent.click(screen.getByTestId('workgroup-nudge-submit'));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('workgroup:g1:m1'));
    expect((apollo.mutationOptions[0] as unknown[])[0]).toBe(NUDGE_WORKGROUP_MEMBER);
    expect(apollo.mutation).toHaveBeenCalledWith({
      variables: { id: 'g1', memberId: 'm1', note: '继续推进' },
    });

    syncWorkspaceContext({
      userId: 'u1',
      tenants: [{ tenant: { id: 't', name: 'T', type: 'team', memberCount: 1 }, role: 'developer' }],
      workspaces: [
        {
          id: 'g',
          name: 'G',
          type: 'global',
          tenant: { id: 't', name: 'T', type: 'team', memberCount: 1 },
          memberCount: 1,
          myRole: 'developer',
          readOnly: true,
          createdAt: '',
        },
      ],
    });
    cleanup();
    render(<WorkgroupStalledCard item={item} onResolved={vi.fn()} />);
    expect(screen.getByTestId('needs-you-workgroup-nudge')).toBeDisabled();
    expect(screen.getByText('当前工作区只读，无法催促成员')).toBeInTheDocument();
  });

  it('工作流不可用错误保留卡片并提供重试；未知 unavailableReason 也禁用（fail-closed）', async () => {
    const onResolved = vi.fn();
    const item = base({
      key: 'workflow:i1:n1',
      kind: 'WORKFLOW_HUMAN_NODE',
      permission: null,
      workflowHumanNode: {
        instanceId: 'i1',
        nodeId: 'n1',
        instanceName: '发布',
        nodeName: '人工审核',
        nodeStatus: 'READY',
        canReject: true,
        unavailableReason: null,
      },
    });
    apollo.mutation.mockRejectedValueOnce(new Error('工作流实例不可用（控制器离线或已删除），请先接续后再操作'));
    apollo.mutation.mockResolvedValueOnce({ data: {} });
    render(<WorkflowHumanNodeCard item={item} onResolved={onResolved} />);
    fireEvent.click(screen.getByTestId('needs-you-workflow-complete'));
    await waitFor(() => expect(screen.getByTestId('needs-you-card-error')).toHaveTextContent('工作流实例不可用'));
    expect(onResolved).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(onResolved).toHaveBeenCalledWith('workflow:i1:n1'));
    expect(apollo.mutation).toHaveBeenCalledTimes(2);

    cleanup();
    render(
      <WorkflowHumanNodeCard
        item={base({
          key: 'workflow:unknown',
          kind: 'WORKFLOW_HUMAN_NODE',
          permission: null,
          workflowHumanNode: { ...item.workflowHumanNode!, unavailableReason: 'CONTROLLER_MAINTENANCE' },
        })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.getByTestId('needs-you-workflow-unavailable')).toHaveTextContent('CONTROLLER_MAINTENANCE');
    expect(screen.getByTestId('needs-you-workflow-complete')).toBeDisabled();
    expect(screen.getByTestId('needs-you-workflow-reject')).toBeDisabled();
  });

  it('卡片链接统一校验站内相对路径：javascript:/https:// route 不落 href', () => {
    const badRoute = 'javascript:alert(1)';
    render(
      <PermissionCard
        item={base({ route: badRoute, permission: { requestId: 'p1', toolCall: null, options: [] } })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    render(
      <ElicitationCard
        item={base({ key: 'elicitation:bad', kind: 'ELICITATION', route: badRoute, permission: null, elicitation: { requestId: 'e', mode: 'form', message: '复杂', requestedSchema: null, url: null } })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    render(
      <SessionReviewCard
        item={base({ key: 'review:bad', kind: 'SESSION_REVIEW', route: badRoute, sessionId: null, permission: null, review: { reviewId: 'r', files: [], summary: null } })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    render(
      <WorkflowHumanNodeCard
        item={base({ key: 'wf:bad', kind: 'WORKFLOW_HUMAN_NODE', route: badRoute, permission: null, workflowHumanNode: null })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    render(
      <WorkgroupStalledCard
        item={base({
          key: 'wg:bad',
          kind: 'WORKGROUP_STALLED',
          route: badRoute,
          permission: null,
          workgroupStalled: { workgroupId: 'g1', workgroupName: 'G', memberId: 'm1', memberSlug: 'dev' },
        })}
        onResolved={vi.fn()}
      />,
    );
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('复杂/不支持问询 schema 降级前往会话；多卡片同名字段 DOM id 作用域隔离', () => {
    for (const requestedSchema of [
      { type: 'object', properties: { nested: { type: 'object', properties: { inner: { type: 'string' } } } } },
      { type: 'object', properties: { tags: { type: 'array', items: { type: 'string' } } } },
      { type: 'object', properties: { choice: { type: 'string', anyOf: [{ const: 'a' }, { const: 'b' }] } } },
    ] as unknown as Array<import('../../../graphql/types').ElicitationRequestedSchema>) {
      cleanup();
      render(
        <ElicitationCard
          item={base({
            key: `elicitation:complex-${Math.random()}`,
            kind: 'ELICITATION',
            permission: null,
            elicitation: { requestId: 'e', mode: 'form', message: '复杂', requestedSchema, url: null },
          })}
          onResolved={vi.fn()}
        />,
      );
      expect(screen.getByText('复杂或未识别的问询请前往会话处理。')).toBeInTheDocument();
      expect(screen.getByText('前往会话处理')).toHaveAttribute('href', '/sessions/s1');
      expect(document.querySelectorAll('[data-elicitation-field]').length).toBe(0);
    }
    cleanup();
    const schema = { type: 'object', properties: { note: { type: 'string', title: '说明' } }, required: [] } as unknown as import('../../../graphql/types').ElicitationRequestedSchema;
    const { container } = render(
      <>
        <ElicitationCard
          item={base({ key: 'elicitation:one', kind: 'ELICITATION', permission: null, elicitation: { requestId: 'e1', mode: 'form', message: '一', requestedSchema: schema, url: null } })}
          onResolved={vi.fn()}
        />
        <ElicitationCard
          item={base({ key: 'elicitation:two', kind: 'ELICITATION', permission: null, elicitation: { requestId: 'e2', mode: 'form', message: '二', requestedSchema: schema, url: null } })}
          onResolved={vi.fn()}
        />
      </>,
    );
    const inputs = Array.from(container.querySelectorAll<HTMLInputElement>('[data-elicitation-field="note"]'));
    expect(inputs).toHaveLength(2);
    expect(inputs[0].id).not.toBe(inputs[1].id);
    for (const input of inputs) {
      expect(input.id).toContain('needs-you-elicitation-');
      expect(container.querySelector(`label[for="${input.id}"]`)).toBeTruthy();
    }
    fireEvent.change(inputs[0], { target: { value: '只改第一张' } });
    expect(inputs[0]).toHaveValue('只改第一张');
    expect(inputs[1]).toHaveValue('');
  });

});
