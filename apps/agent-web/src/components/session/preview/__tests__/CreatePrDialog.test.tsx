import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MockedProvider } from '@apollo/client/testing/react';
import type { MockLink } from '@apollo/client/testing';
import CreatePrDialog from '../CreatePrDialog';
import { CREATE_SESSION_PULL_REQUEST } from '../../../../graphql/mutations';

function mocksWithFailure(code: string): MockLink.MockedResponse[] {
  return [
    {
      request: {
        query: CREATE_SESSION_PULL_REQUEST,
        variables: { sessionId: 's1', title: 'feat: x', body: null, baseBranch: 'main', draft: false },
      },
      result: {
        data: {
          createSessionPullRequest: {
            success: false,
            created: false,
            pullRequest: null,
            code,
            error: null,
          },
        },
      },
    },
  ];
}

function renderDialog(code: string) {
  return render(
    <MockedProvider mocks={mocksWithFailure(code)}>
      <CreatePrDialog
        open
        onOpenChange={vi.fn()}
        sessionId="s1"
        currentBranch="feature/x"
        defaultBaseBranch="main"
        onCreated={vi.fn()}
      />
    </MockedProvider>,
  );
}

async function submit() {
  fireEvent.change(await screen.findByTestId('create-pr-title'), { target: { value: 'feat: x' } });
  fireEvent.click(screen.getByTestId('create-pr-submit'));
}

describe('CreatePrDialog（前置边界三码 + 替代指引）', () => {
  it.each([
    ['PR_HEAD_EQUALS_BASE', '当前分支与目标分支相同，无法创建 PR'],
    ['PR_DETACHED_HEAD', '当前处于分离头状态，请先切换到分支'],
    ['PR_HEAD_NOT_PUSHED', '当前分支尚未推送到远端，请先推送后再创建 PR'],
  ])('%s 内联展示逐字文案', async (code, message) => {
    renderDialog(code);
    await submit();
    expect(await screen.findByTestId('create-pr-error')).toHaveTextContent(message);
  });

  it.each([
    ['GITHUB_NOT_BOUND', '可在 GitHub 网页手动创建 PR'],
    ['GH_UNAVAILABLE', '可在 GitHub 网页手动创建 PR'],
  ])('%s 附带替代指引', async (code, hint) => {
    renderDialog(code);
    await submit();
    const error = await screen.findByTestId('create-pr-error');
    expect(error.textContent).toContain(hint);
  });

  it('标题为空时本地校验，不发起 Mutation', async () => {
    renderDialog('UNKNOWN');
    fireEvent.click(await screen.findByTestId('create-pr-submit'));
    await waitFor(() => expect(screen.getByTestId('create-pr-error')).toHaveTextContent('请填写 PR 标题'));
  });
});
