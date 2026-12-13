import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
import WorkgroupNudgeDialog from '../WorkgroupNudgeDialog';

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
    sessionStatus: 'idling',
    lastSessionActivityAt: '2026-12-01T00:00:00.000Z',
    idleActionCount: 1,
    idleActionAt: '2026-12-01T00:01:00.000Z',
    idleStalled: false,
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

describe('WorkgroupNudgeDialog（#761 / T-WGWEB6）', () => {
  it('备注单行化且最多 500 字；空备注提交 undefined', async () => {
    const onConfirm = vi.fn(async () => undefined);
    const onOpenChange = vi.fn();

    render(
      <WorkgroupNudgeDialog
        open
        member={member()}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );

    const textarea = screen.getByTestId('workgroup-nudge-note') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: '第一行\n第二行\r第三行' } });
    expect(textarea.value).toBe('第一行 第二行 第三行');

    fireEvent.change(textarea, { target: { value: 'x'.repeat(505) } });
    expect(textarea.value).toHaveLength(500);

    fireEvent.change(textarea, { target: { value: '   ' } });
    fireEvent.click(screen.getByTestId('workgroup-nudge-submit'));

    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(undefined));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('提交中互斥：重复点击只提交一次并禁用关闭', async () => {
    let resolveConfirm: () => void = () => undefined;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onOpenChange = vi.fn();

    render(
      <WorkgroupNudgeDialog
        open
        member={member()}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.change(screen.getByTestId('workgroup-nudge-note'), {
      target: { value: '请继续' },
    });
    const submit = screen.getByTestId('workgroup-nudge-submit');
    fireEvent.click(submit);
    fireEvent.click(submit);

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onConfirm).toHaveBeenCalledWith('请继续');
    expect(submit).toBeDisabled();
    expect(submit).toHaveTextContent('催促中…');
    expect(screen.getByRole('button', { name: '取消' })).toBeDisabled();

    resolveConfirm();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it('失败时就地展示错误且保持打开', async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error('global workspace is read-only');
    });
    const onOpenChange = vi.fn();

    render(
      <WorkgroupNudgeDialog
        open
        member={member()}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByTestId('workgroup-nudge-submit'));

    expect(await screen.findByTestId('workgroup-nudge-error')).toHaveTextContent(
      'global workspace is read-only',
    );
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.getByTestId('workgroup-nudge-submit')).toBeEnabled();
  });
});
