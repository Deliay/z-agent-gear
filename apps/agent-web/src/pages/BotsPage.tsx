import { useNavigate } from 'react-router-dom';
import { Bot as BotIcon, FolderGit2, Plus, ServerCog } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useWorkspaceAccess } from '@/stores/workspace';

/** `/bots` 主舞台引导页：工作区 Bot / 项目 Bot 分组说明与创建入口。 */
export default function BotsPage() {
  const navigate = useNavigate();
  const { readOnly } = useWorkspaceAccess();

  return (
    <div className="mx-auto min-w-0 max-w-4xl space-y-6 px-4 py-6 sm:px-6 sm:py-8" data-testid="bots-page">
      <header className="min-w-0 space-y-1 border-b border-border pb-5">
        <div className="flex min-w-0 items-center gap-2">
          <BotIcon className="size-6 shrink-0 text-primary" aria-hidden="true" />
          <h1 className="min-w-0 wrap-anywhere text-2xl font-semibold tracking-tight text-foreground">
            常驻 Bot
          </h1>
        </div>
        <p className="max-w-2xl text-sm text-muted-foreground">
          创建 7×24 在线的工作区 Bot，或绑定项目控制器与仓库 .zag/bots/ 的项目 Bot；从左侧列表选择 Bot 查看配置、记忆与对话。
        </p>
      </header>

      {readOnly && (
        <div
          role="status"
          data-testid="bots-page-readonly"
          className="rounded-lg border border-warning/30 bg-warning/10 px-4 py-3 text-sm text-warning-text"
        >
          全局工作区为只读状态：可查看 Bot 与记忆，并与工作区 Bot 只读对话；无法创建、编辑或删除 Bot。
        </div>
      )}

      {!readOnly && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            data-testid="bots-page-create-workspace"
            onClick={() => navigate('/bots/new?scope=WORKSPACE')}
          >
            <Plus className="size-4" />
            新建工作区 Bot
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="bots-page-create-project"
            onClick={() => navigate('/bots/new?scope=PROJECT')}
          >
            <Plus className="size-4" />
            新建项目 Bot
          </Button>
        </div>
      )}

      <div className="min-w-0 grid grid-cols-1 gap-4 md:grid-cols-2">
        <section className="min-w-0 rounded-lg border border-border bg-card p-5">
          <div className="mb-2 flex items-center gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/12 text-primary">
              <ServerCog className="size-4" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold text-foreground">工作区 Bot</h2>
          </div>
          <p className="text-sm text-muted-foreground">
            默认运行在服务端托管运行时，无需任何在线控制器即可 7×24 对话；拥有独立长期记忆，可查看、编辑、对比历史版本并一键回滚。
          </p>
        </section>

        <section className="min-w-0 rounded-lg border border-border bg-card p-5">
          <div className="mb-2 flex items-center gap-2">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-info/12 text-info-text">
              <FolderGit2 className="size-4" aria-hidden="true" />
            </span>
            <h2 className="text-base font-semibold text-foreground">项目 Bot</h2>
          </div>
          <p className="text-sm text-muted-foreground">
            绑定项目控制器与工作目录，在控制器 ACP 会话中运行；人设与长期记忆写入仓库 .zag/bots/&lt;slug&gt;/ 目录，并可在仓库知识库中只读浏览。
          </p>
        </section>
      </div>
    </div>
  );
}
