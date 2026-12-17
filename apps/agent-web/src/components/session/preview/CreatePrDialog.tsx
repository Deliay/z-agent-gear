import { useEffect, useState } from 'react';
import { useMutation } from '@apollo/client/react';
import { AlertTriangle, GitPullRequest, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/dialog';
import { Button } from '../../ui/button';
import { Checkbox } from '../../ui/checkbox';
import { Input } from '../../ui/input';
import { Label } from '../../ui/label';
import { Textarea } from '../../ui/textarea';
import { CREATE_SESSION_PULL_REQUEST } from '../../../graphql/mutations';
import type {
  CreateSessionPullRequestMutation,
  CreateSessionPullRequestMutationVariables,
} from '../../../graphql/generated/operations';
import type { GitErrorCode } from '../../../graphql/generated/schema';
import type { SessionPullRequestData } from './GitChangesPanel';
import { extractGitErrorCode, gitErrorMessage, gitGraphQLErrorMessage } from '../../../lib/git-error-messages';

const PR_FALLBACK_HINTS: Partial<Record<GitErrorCode, string>> = {
  GITHUB_NOT_BOUND: '可在 GitHub 网页手动创建 PR，或先在设置中绑定 GitHub。',
  GH_UNAVAILABLE: '可在 GitHub 网页手动创建 PR，或检查当前环境的 gh 登录状态。',
};

function withFallbackHint(code: string | null | undefined, message: string): string {
  if (code && code in PR_FALLBACK_HINTS) {
    return `${message}；${PR_FALLBACK_HINTS[code as GitErrorCode]}`;
  }
  return message;
}

export interface CreatePrDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  /** 当前分支（展示 + 与服务端前置边界口径一致） */
  currentBranch?: string | null;
  /** 目标分支缺省值（工作目录默认分支） */
  defaultBaseBranch?: string | null;
  onCreated: (pullRequest: SessionPullRequestData, created: boolean) => void;
}

/**
 * 创建 PR 弹窗（#722）：标题 / 描述 / 目标分支 / 草稿标记。
 * 前置边界错误（PR_HEAD_EQUALS_BASE / PR_DETACHED_HEAD / PR_HEAD_NOT_PUSHED）内联提示。
 */
export default function CreatePrDialog({
  open,
  onOpenChange,
  sessionId,
  currentBranch,
  defaultBaseBranch,
  onCreated,
}: CreatePrDialogProps) {
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [baseBranch, setBaseBranch] = useState('');
  const [draft, setDraft] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createPr, { loading }] = useMutation<
    CreateSessionPullRequestMutation,
    CreateSessionPullRequestMutationVariables
  >(CREATE_SESSION_PULL_REQUEST);

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setBody('');
    setBaseBranch(defaultBaseBranch ?? '');
    setDraft(false);
    setError(null);
  }, [open, defaultBaseBranch]);

  const submit = async () => {
    const trimmedTitle = title.trim();
    const trimmedBase = baseBranch.trim();
    if (!trimmedTitle) {
      setError('请填写 PR 标题');
      return;
    }
    if (!trimmedBase) {
      setError('请填写目标分支');
      return;
    }
    setError(null);
    try {
      const result = await createPr({
        variables: {
          sessionId,
          title: trimmedTitle,
          body: body.trim() || null,
          baseBranch: trimmedBase,
          draft,
        },
      });
      const payload = result.data?.createSessionPullRequest;
      if (!payload?.success || !payload.pullRequest) {
        setError(withFallbackHint(payload?.code, gitErrorMessage(payload?.code, payload?.error)));
        return;
      }
      onCreated(payload.pullRequest, payload.created);
      toast.success(payload.created ? `PR #${payload.pullRequest.number} 创建成功` : `分支已有 PR #${payload.pullRequest.number}`);
      onOpenChange(false);
    } catch (err) {
      setError(withFallbackHint(extractGitErrorCode(err), gitGraphQLErrorMessage(err)));
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!loading) onOpenChange(next); }}>
      <DialogContent className="sm:max-w-lg" data-testid="create-pr-dialog">
        <DialogHeader>
          <DialogTitle>创建 PR</DialogTitle>
          <DialogDescription className="min-w-0 break-words">
            {currentBranch ? `将 ${currentBranch} 合并到目标分支` : '填写信息后创建 Pull Request'}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div
            className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
            role="alert"
            data-testid="create-pr-error"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{error}</span>
          </div>
        )}

        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="create-pr-title" className="text-xs">
              标题
            </Label>
            <Input
              id="create-pr-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="PR 标题"
              maxLength={256}
              data-testid="create-pr-title"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="create-pr-base" className="text-xs">
              目标分支
            </Label>
            <Input
              id="create-pr-base"
              value={baseBranch}
              onChange={(event) => setBaseBranch(event.target.value)}
              placeholder="main"
              data-testid="create-pr-base"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="create-pr-body" className="text-xs">
              描述（可选）
            </Label>
            <Textarea
              id="create-pr-body"
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="PR 描述"
              rows={4}
              maxLength={65536}
              data-testid="create-pr-body"
              className="resize-y"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-sm text-foreground">
            <Checkbox
              checked={draft}
              onCheckedChange={(checked) => setDraft(checked === true)}
              data-testid="create-pr-draft"
            />
            创建为草稿 PR
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={loading}>
            取消
          </Button>
          <Button onClick={() => void submit()} disabled={loading} data-testid="create-pr-submit">
            {loading ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <GitPullRequest className="size-3.5" aria-hidden />}
            创建 PR
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
