import { useState } from 'react';
import { useQuickJumpRecentVisit } from '../hooks/useQuickJumpRecentVisit';
import { useMutation, useQuery } from '@apollo/client/react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import MobileBackButton from '@/components/MobileBackButton';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import BotDetailHeader from '@/components/bot/BotDetailHeader';
import WorkspaceBotMemoryPanel from '@/components/bot/WorkspaceBotMemoryPanel';
import ProjectBotMemoryPanel from '@/components/bot/ProjectBotMemoryPanel';
import BotImChannelBindingsPanel from '@/components/bot/BotImChannelBindingsPanel';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DELETE_BOT, GET_BOT, GET_BOT_TOOL_GROUPS, GET_BOTS } from '@/graphql/bot';
import { GET_MODELS } from '@/graphql/queries';
import type {
  DeleteBotMutation,
  GetBotQuery,
  GetBotToolGroupsQuery,
  GetModelsQuery,
} from '@/graphql/types';
import { knowledgeBaseDocHref } from '@/lib/knowledge-base-path';
import { projectBotKnowledgeBaseId } from '@/lib/repo-knowledge-base';
import { useWorkspaceAccess } from '@/stores/workspace';
import { toast } from 'sonner';
import { botErrorMessage } from '@/lib/bot-error-messages';

/** `/bots/:id` 详情页：Bot 顶栏 + 工作区独立记忆 / 项目 Bot 仓库人设与记忆。 */
export default function BotDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { readOnly } = useWorkspaceAccess();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [activeTab, setActiveTab] = useState<'memory' | 'im'>('memory');

  const { data, loading, error, refetch } = useQuery<GetBotQuery>(GET_BOT, {
    variables: { id: id ?? '' },
    skip: !id,
    fetchPolicy: 'cache-and-network',
  });
  const { data: toolGroupsData } = useQuery<GetBotToolGroupsQuery>(GET_BOT_TOOL_GROUPS, {
    fetchPolicy: 'cache-and-network',
  });
  const { data: modelsData } = useQuery<GetModelsQuery>(GET_MODELS, {
    skip: !data?.bot?.defaultModelId,
    fetchPolicy: 'cache-and-network',
  });
  const [deleteBot, deleteState] = useMutation<DeleteBotMutation>(DELETE_BOT);
  const bot = data?.bot ?? null;
  useQuickJumpRecentVisit(
    bot ? { kind: 'BOT', id: id ?? bot.id, title: bot.name, subtitle: bot.slug ?? null, route: `/bots/${id ?? bot.id}` } : null,
  );
  const toolGroups = toolGroupsData?.botToolGroups ?? [];
  const defaultModelName = bot?.defaultModelId
    ? (modelsData?.models.find((model) => model.id === bot.defaultModelId)?.name ?? null)
    : null;

  if (loading && !data) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        加载中…
      </div>
    );
  }

  if (error || !bot) {
    return (
      <div
        className="flex h-full flex-col items-center justify-center gap-3 p-6"
        role="alert"
        data-testid="bot-detail-unavailable"
      >
        <p className="text-sm text-destructive-text">Bot 不存在或无权访问</p>
        <Button variant="outline" onClick={() => navigate('/bots')}>
          返回 Bot 列表
        </Button>
      </div>
    );
  }

  const deleteDescription =
    bot.scope === 'WORKSPACE'
      ? '删除工作区 Bot 将清理其独立记忆与版本历史，并结束未结束的会话；历史会话将保留为只读回看。'
      : '删除项目 Bot 仅移除平台配置与关联会话绑定，不会删除仓库 .zag/bots/<slug>/ 文件，请自行通过 Git 管理。';

  const handleDelete = async () => {
    try {
      await deleteBot({
        variables: { id: bot.id },
        refetchQueries: [{ query: GET_BOTS }],
      });
      toast.success('Bot 已删除');
      setDeleteOpen(false);
      navigate('/bots');
    } catch (err) {
      toast.error(botErrorMessage(err, '删除 Bot 失败，请重试'));
      setDeleteOpen(false);
    }
  };

  const kbHref =
    bot.scope === 'PROJECT' && bot.workingDirectoryId
      ? knowledgeBaseDocHref(projectBotKnowledgeBaseId(bot.workingDirectoryId, bot.slug), '/SOUL.md')
      : null;

  return (
    <div className="mx-auto min-w-0 max-w-5xl space-y-5 px-4 py-6 sm:px-6" data-testid="bot-detail-page">
      <div className="md:hidden">
        <MobileBackButton to="/bots" label="返回 Bot 列表" />
      </div>
      <BotDetailHeader
        bot={bot}
        readOnly={readOnly}
        deleting={deleteState.loading}
        onStartChat={() => navigate(`/bots/${bot.id}/chat`)}
        onEdit={() => navigate(`/bots/${bot.id}/edit`)}
        onDelete={() => setDeleteOpen(true)}
        onOpenKnowledgeBase={kbHref ? () => navigate(kbHref) : undefined}
        toolGroups={toolGroups}
        defaultModelName={defaultModelName}
      />

      <Tabs
        value={activeTab}
        onValueChange={(value) => setActiveTab(value as 'memory' | 'im')}
        variant="underline"
        className="min-w-0"
      >
        <TabsList className="max-w-full overflow-x-auto" aria-label="Bot 详情分区">
          <TabsTrigger value="memory" data-testid="bot-detail-tab-memory">
            Bot 记忆
          </TabsTrigger>
          <TabsTrigger value="im" data-testid="bot-detail-tab-im">
            绑定 IM 频道
          </TabsTrigger>
        </TabsList>
        <TabsContent value="memory" className="min-w-0">
          <div className="min-w-0 rounded-lg border border-border bg-card">
            {activeTab === 'memory' ? (
              bot.scope === 'WORKSPACE' ? (
                <WorkspaceBotMemoryPanel bot={bot} readOnly={readOnly} />
              ) : (
                <ProjectBotMemoryPanel bot={bot} readOnly={readOnly} />
              )
            ) : null}
          </div>
        </TabsContent>
        <TabsContent value="im" className="min-w-0">
          <div className="min-w-0 rounded-lg border border-border bg-card p-4">
            {activeTab === 'im' ? (
              <BotImChannelBindingsPanel bot={bot} readOnly={readOnly} />
            ) : null}
          </div>
        </TabsContent>
      </Tabs>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`删除 Bot「${bot.name}」？`}
        description={deleteDescription}
        confirmLabel="确认删除"
        loading={deleteState.loading}
        onConfirm={handleDelete}
      />

      {readOnly && (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            刷新
          </Button>
        </div>
      )}
    </div>
  );
}
