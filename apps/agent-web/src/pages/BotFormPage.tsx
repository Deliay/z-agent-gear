import { useMutation, useQuery } from '@apollo/client/react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import BotForm, { type BotFormValues } from '@/components/bot/BotForm';
import {
  CREATE_BOT,
  GET_BOT,
  GET_BOT_TOOL_GROUPS,
  GET_BOTS,
  UPDATE_BOT,
} from '@/graphql/bot';
import {
  GET_CONTROLLERS,
  GET_MODELS,
  GET_VISIBLE_WORKING_DIRECTORIES,
} from '@/graphql/queries';
import type {
  BotData,
  CreateBotMutation,
  CreateBotInputData,
  GetBotQuery,
  GetBotToolGroupsQuery,
  GetControllersQuery,
  GetModelsQuery,
  GetVisibleWorkingDirectoriesQuery,
  UpdateBotInputData,
  UpdateBotMutation,
} from '@/graphql/types';
import { useWorkspaceAccess } from '@/stores/workspace';

function toInitialValues(bot: BotData): Partial<BotFormValues> & { id?: string; projectBot?: boolean } {
  return {
    id: bot.id,
    scope: bot.scope,
    slug: bot.slug,
    name: bot.name,
    description: bot.description ?? '',
    avatar: bot.avatar ?? '',
    soulMarkdown: bot.soulMarkdown,
    runtimeMode: bot.runtimeMode,
    controllerId: bot.controllerId ?? '',
    workingDirectoryId: bot.workingDirectoryId ?? '',
    defaultHarnessKey: bot.defaultHarnessKey ?? '',
    defaultModelId: bot.defaultModelId ?? '',
    defaultModeId: bot.defaultModeId ?? '',
    enabledToolGroups: bot.enabledToolGroups,
    autoDistillMemory: bot.autoDistillMemory,
    autoWakeCloudHost: bot.autoWakeCloudHost,
    projectBot: bot.scope === 'PROJECT',
  };
}

/** `/bots/new` 与 `/bots/:id/edit`：创建/编辑 Bot 表单页。 */
export default function BotFormPage() {
  const { id } = useParams<{ id?: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { readOnly } = useWorkspaceAccess();
  const isEdit = Boolean(id);

  const { data: botData, loading: botLoading, error: botError } = useQuery<GetBotQuery>(GET_BOT, {
    variables: { id: id ?? '' },
    skip: !isEdit,
    fetchPolicy: 'cache-and-network',
  });

  const { data: toolGroupsData, loading: toolGroupsLoading } = useQuery<GetBotToolGroupsQuery>(
    GET_BOT_TOOL_GROUPS,
    { fetchPolicy: 'cache-and-network' },
  );
  const { data: controllersData } = useQuery<GetControllersQuery>(GET_CONTROLLERS);
  const { data: dirsData } = useQuery<GetVisibleWorkingDirectoriesQuery>(
    GET_VISIBLE_WORKING_DIRECTORIES,
    { fetchPolicy: 'cache-and-network' },
  );
  const { data: modelsData } = useQuery<GetModelsQuery>(GET_MODELS);

  const [createBot, createState] = useMutation<CreateBotMutation>(CREATE_BOT);
  const [updateBot, updateState] = useMutation<UpdateBotMutation>(UPDATE_BOT);

  const initialValues = botData?.bot
    ? toInitialValues(botData.bot)
    : !isEdit
      ? ({
          scope: searchParams.get('scope') === 'PROJECT' ? 'PROJECT' : 'WORKSPACE',
          projectBot: searchParams.get('scope') === 'PROJECT',
        } as Partial<BotFormValues> & { projectBot?: boolean })
      : undefined;

  if (isEdit && botLoading && !botData) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        加载中…
      </div>
    );
  }

  if (isEdit && (botError || !botData?.bot)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6" role="alert">
        <p className="text-sm text-destructive-text">Bot 不存在或无权访问</p>
        <Button variant="outline" onClick={() => navigate('/bots')}>
          返回 Bot 列表
        </Button>
      </div>
    );
  }

  if (toolGroupsLoading && !toolGroupsData) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-sm text-muted-foreground">
        加载中…
      </div>
    );
  }

  const toolGroups = toolGroupsData?.botToolGroups ?? [];
  const controllers = controllersData?.controllers ?? [];
  const workingDirectories = (dirsData?.visibleWorkingDirectories ?? []).map((directory) => ({
    ...directory,
    userId: '',
    createdAt: '',
    updatedAt: '',
  }));
  const models = modelsData?.models ?? [];

  const handleSubmit = async (input: CreateBotInputData | UpdateBotInputData) => {
    if (isEdit && id) {
      const result = await updateBot({
        variables: { id, input: input as UpdateBotInputData },
        refetchQueries: [{ query: GET_BOTS }, { query: GET_BOT, variables: { id } }],
      });
      const targetId = result.data?.updateBot?.id ?? id;
      navigate(`/bots/${targetId}`);
      return;
    }
    const result = await createBot({
      variables: { input: input as CreateBotInputData },
      refetchQueries: [{ query: GET_BOTS }],
    });
    const created = result.data?.createBot;
    if (created?.id) navigate(`/bots/${created.id}`);
    else navigate('/bots');
  };

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-5 px-4 py-6 sm:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => navigate(isEdit && id ? `/bots/${id}` : '/bots')}
        >
          <ArrowLeft className="size-3.5" />
          返回
        </Button>
        <h1 className="min-w-0 wrap-anywhere text-xl font-semibold text-foreground">
          {isEdit ? '编辑 Bot 配置' : '新建 Bot'}
        </h1>
      </div>

      <BotForm
        key={id ?? 'new'}
        mode={isEdit ? 'edit' : 'create'}
        initialValues={initialValues}
        toolGroups={toolGroups}
        controllers={controllers}
        workingDirectories={workingDirectories}
        models={models}
        readOnly={readOnly}
        draftKey={
          isEdit && id
            ? `bot-form-draft:edit:${initialValues?.scope ?? 'WORKSPACE'}:${id}`
            : `bot-form-draft:create:${initialValues?.scope ?? 'WORKSPACE'}`
        }
        submitting={createState.loading || updateState.loading}
        onSubmit={handleSubmit}
        onCancel={() => navigate(isEdit && id ? `/bots/${id}` : '/bots')}
      />
    </div>
  );
}
