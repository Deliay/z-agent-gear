import { useMemo, useState } from 'react';
import { Copy, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useSettingsOverview } from '@/stores/settingsOverview';
import { useWorkspaceAccess, useWorkspaceStore } from '@/stores/workspace';
import { useMutation } from '@apollo/client/react';
import { SETTINGS_OVERVIEW } from '@/graphql/queries';
import { REVOKE_PERSONAL_ACCESS_TOKEN } from '@/graphql/pat';
import type {
  PersonalAccessTokenData,
  RevokePersonalAccessTokenMutation,
} from '@/graphql/types';
import {
  isTokenActive,
  maskToken,
  patErrorMessage,
  patStatusLabel,
  patStatusVariant,
  scopeSummary,
  workspaceLabels,
} from '@/lib/pat';
import { formatDateTime } from '@/lib/format';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import CreatePersonalAccessTokenDialog from './CreatePersonalAccessTokenDialog';
import PersonalAccessTokenRevealDialog from './PersonalAccessTokenRevealDialog';
import McpAccessGuideDialog from './McpAccessGuideDialog';
import type { CreatePersonalAccessTokenPayloadData } from '@/graphql/types';

/**
 * 设置页「账号与安全 · 访问令牌」区块（contracts/pat.graphql；提案 §5.5）。
 *
 * - 列表数据取 `settingsOverview.personalAccessTokens`（第 16 分支，单次聚合，不新增轮询）；
 *   分支失败 degrade 为空数组 → 呈现空态（GraphQL 无 per-branch 错误信号），仅整查询失败才内联错误 + 重试；
 * - 令牌原文仅在创建成功弹窗展示一次，列表永远只有 `tokenPrefix` 前缀预览；
 * - 撤销二次确认后即时置「已撤销」并 refetch 聚合数据。
 */
export default function PersonalAccessTokenSection() {
  const { data, loading, error, refetch } = useSettingsOverview();
  const { workspace } = useWorkspaceAccess();
  const { myWorkspaces } = useWorkspaceStore();
  const [revokeToken] = useMutation<RevokePersonalAccessTokenMutation, { id: string }>(
    REVOKE_PERSONAL_ACCESS_TOKEN,
    { refetchQueries: [{ query: SETTINGS_OVERVIEW }] },
  );

  const [createOpen, setCreateOpen] = useState(false);
  const [reveal, setReveal] = useState<CreatePersonalAccessTokenPayloadData | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<PersonalAccessTokenData | null>(null);
  const [revoking, setRevoking] = useState(false);
  const [revokedIds, setRevokedIds] = useState<Set<string>>(() => new Set());

  const tokens = data?.personalAccessTokens ?? [];

  // 工作区多选仅列当前工作区同租户；无当前工作区时不允许跨租户授权
  const workspaceOptions = useMemo(
    () =>
      workspace
        ? myWorkspaces.filter((item) => item.tenant.id === workspace.tenant.id)
        : [],
    [myWorkspaces, workspace],
  );

  const statusOf = (token: PersonalAccessTokenData): PersonalAccessTokenData['status'] =>
    revokedIds.has(token.id) ? 'REVOKED' : token.status;

  const handleRevoke = async () => {
    if (!revokeTarget) return;
    const target = revokeTarget;
    setRevoking(true);
    try {
      await revokeToken({ variables: { id: target.id } });
      setRevokedIds((prev) => {
        const next = new Set(prev);
        next.add(target.id);
        return next;
      });
      setRevokeTarget(null);
      toast.success('令牌已撤销');
    } catch (err) {
      setRevokeTarget(null);
      toast.error(patErrorMessage(err));
    } finally {
      setRevoking(false);
    }
  };

  const handleCreated = (payload: CreatePersonalAccessTokenPayloadData) => {
    setCreateOpen(false);
    setReveal(payload);
  };

  return (
    <section
      id="access-token-section"
      className="mb-8 md:mb-10"
      data-testid="personal-access-token-section"
    >
      <div className="mb-4 flex flex-wrap items-center gap-2 md:mb-6">
        <h2 className="text-lg font-semibold text-foreground md:text-xl">访问令牌</h2>
        <Badge variant="secondary">个人</Badge>
        <span className="text-xs text-muted-foreground">
          为 Claude Code / Cursor 等本地 MCP 客户端签发可撤销令牌
        </span>
        {workspaceOptions.length === 0 && (
          <span className="text-xs text-warning-text">请先选择有权限的工作区</span>
        )}
        <div className="ml-auto">
          <Button
            type="button"
            size="sm"
            aria-label="创建令牌"
            disabled={workspaceOptions.length === 0}
            title={workspaceOptions.length === 0 ? '请先选择有权限的工作区' : undefined}
            onClick={() => setCreateOpen(true)}
          >
            <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            创建令牌
          </Button>
        </div>
      </div>

      <Card>
        <CardContent>
          {loading && !data ? (
            <p className="text-sm text-muted-foreground">加载中...</p>
          ) : error && !data ? (
            <div className="flex flex-wrap items-center gap-2" role="alert">
              <p className="text-sm text-destructive-text">访问令牌加载失败，可稍后重试</p>
              <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>
                重试
              </Button>
            </div>
          ) : tokens.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">
              暂无访问令牌，创建后即可在本地 MCP 客户端接入
            </p>
          ) : (
            <ul className="space-y-2">
              {tokens.map((token) => {
                const status = statusOf(token);
                const workspaceText = workspaceLabels(token.workspaceIds, myWorkspaces).join('、');
                return (
                  <li
                    key={token.id}
                    className="min-w-0 rounded-lg border border-border p-3"
                    data-testid={`pat-item-${token.id}`}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 break-all text-sm font-medium text-foreground">
                        {token.name}
                      </span>
                      <Badge variant={patStatusVariant(status)} className="shrink-0">
                        {patStatusLabel(status)}
                      </Badge>
                      <Badge variant="outline" className="shrink-0">
                        {scopeSummary(token.scopes)}
                      </Badge>
                      <span className="ml-auto flex shrink-0 flex-wrap items-center gap-2">
                        {isTokenActive({ status }) && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            aria-label={`接入配置 ${token.name}`}
                            onClick={() => setGuideOpen(true)}
                          >
                            <Copy className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                            接入配置
                          </Button>
                        )}
                        {status !== 'REVOKED' && (
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            aria-label={`撤销 ${token.name}`}
                            onClick={() => setRevokeTarget(token)}
                          >
                            撤销
                          </Button>
                        )}
                      </span>
                    </div>
                    <p className="mt-1 break-all text-xs text-muted-foreground">
                      前缀 {maskToken(token.tokenPrefix)}
                    </p>
                    <p className="mt-1 break-words text-xs text-muted-foreground">
                      工作区：{workspaceText || '-'}
                    </p>
                    <p className="mt-1 break-words text-xs text-muted-foreground">
                      创建于 {formatDateTime(token.createdAt)} · 到期于{' '}
                      {formatDateTime(token.expiresAt)} · 最近使用{' '}
                      {token.lastUsedAt ? formatDateTime(token.lastUsedAt) : '从未使用'}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <CreatePersonalAccessTokenDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        workspaces={workspaceOptions}
        onCreated={handleCreated}
      />

      <PersonalAccessTokenRevealDialog
        open={reveal !== null}
        payload={reveal}
        onOpenChange={(open) => {
          if (!open) setReveal(null);
        }}
        onOpenGuide={() => {
          // 保留一次性原文弹窗：引导关闭后仍可复制 rawToken（原文永不进入 guide）
          setGuideOpen(true);
        }}
      />

      <McpAccessGuideDialog open={guideOpen} onOpenChange={setGuideOpen} />

      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="撤销访问令牌"
        description={
          revokeTarget
            ? `撤销后「${revokeTarget.name}」立即失效，使用该令牌的 MCP 客户端后续调用将被拒绝。`
            : ''
        }
        confirmLabel="撤销令牌"
        loading={revoking}
        onConfirm={handleRevoke}
      />
    </section>
  );
}
