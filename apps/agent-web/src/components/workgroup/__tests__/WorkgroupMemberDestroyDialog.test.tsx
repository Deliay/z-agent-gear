import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import WorkgroupMemberDestroyDialog from '../WorkgroupMemberDestroyDialog';

function member(overrides: Partial<WorkgroupMemberData> = {}): WorkgroupMemberData {
  return {
    id: 'm-1',
    slug: 'backend',
    kind: 'MEMBER',
    subject: '后端开发',
    statusSubject: null,
    statusDescription: null,
    state: 'ACTIVE',
    sessionId: 's-1',
    agentConfig: null,
    worktreeMode: 'INHERIT',
    worktreeScope: null,
    worktreePath: null,
    worktreeBranch: null,
    createdAt: '2026-12-01T00:00:00.000Z',
    destroyedAt: null,
    ...overrides,
  };
}

describe('WorkgroupMemberDestroyDialog（T-WGFB-WEB6b）', () => {
  it('展示销毁语义（停止工作、只读回看、不删工作副本），取消不提交', () => {
    const onConfirm = vi.fn(async () => undefined);
    const onOpenChange = vi.fn();

    render(
      <WorkgroupMemberDestroyDialog
        open
        member={member()}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );

    const dialog = screen.getByTestId('workgroup-member-destroy-dialog');
    expect(dialog).toHaveTextContent('@backend');
    expect(dialog).toHaveTextContent('立即停止其工作');
    expect(dialog).toHaveTextContent('保留只读回看');
    expect(dialog).toHaveTextContent('不会删除其工作副本');

    fireEvent.click(screen.getByText('取消'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('提交中禁用重复提交，成功后关闭', async () => {
    let resolveConfirm: () => void = () => undefined;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onOpenChange = vi.fn();

    render(
      <WorkgroupMemberDestroyDialog
        open
        member={member()}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );

    const submit = screen.getByTestId('workgroup-member-destroy-submit');
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(submit).toHaveTextContent('销毁中…');
    expect(submit).toBeDisabled();

    resolveConfirm();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('失败时就地展示服务端文案且不关闭', async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error('工作组已归档，不能销毁成员');
    });
    const onOpenChange = vi.fn();

    render(
      <WorkgroupMemberDestroyDialog
        open
        member={member()}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-member-destroy-submit'));

    expect(await screen.findByTestId('workgroup-member-destroy-error')).toHaveTextContent(
      '工作组已归档，不能销毁成员',
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
