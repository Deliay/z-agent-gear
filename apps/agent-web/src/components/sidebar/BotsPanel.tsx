import { useMemo, useState } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { useQuery } from '@apollo/client/react';
import { Bot as BotIcon, Plus, Search } from 'lucide-react';
import { GET_BOTS } from '@/graphql/bot';
import type { BotData, BotScopeValue, GetBotsQuery } from '@/graphql/types';
import { Badge } from '@/components/ui/badge';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { formatRelativeTime } from '@/lib/format';
import { sortByUpdatedAtDesc } from '@/lib/sidebar-prefs';
import { useWorkspaceAccess } from '@/stores/workspace';
import { isImageAvatar } from '@/lib/bot-avatar';

export interface BotsPanelProps {
  mobile?: boolean;
}

const SCOPE_OPTIONS: Array<{ value: BotScopeValue; label: string }> = [
  { value: 'WORKSPACE', label: '工作区 Bot' },
  { value: 'PROJECT', label: '项目 Bot' },
];

function BotsPanelRow({ bot }: { bot: BotData }) {
  const relativeTime = formatRelativeTime(bot.updatedAt) ?? '';
  const subtitle =
    bot.scope === 'PROJECT'
      ? [bot.controllerName ?? bot.controllerId ?? '未知控制器', bot.workingDirectoryName ?? bot.workingDirectoryId ?? '未知工作目录']
          .filter(Boolean)
          .join(' · ')
      : bot.runtimeMode === 'HOSTED'
        ? '7×24 在线 · 无需控制器'
        : [bot.controllerName ?? bot.controllerId ?? '未知控制器', bot.workingDirectoryName ?? bot.workingDirectoryId ?? '未知工作目录']
            .filter(Boolean)
            .join(' · ');
  const projectSyncLabel =
    bot.scope === 'PROJECT'
      ? (formatRelativeTime(bot.memorySyncedAt ?? bot.soulSyncedAt) ?? '未同步')
      : null;

  return (
    <li>
      <NavLink
        to={`/bots/${bot.id}`}
        title={`${bot.name}（${bot.slug}）`}
        data-testid={`bot-list-item-${bot.id}`}
        className={({ isActive }) =>
          `flex min-w-0 items-start gap-2 rounded-md border-l-[3px] px-2.5 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
            isActive
              ? 'border-l-primary bg-primary/10 font-medium text-foreground'
              : 'border-l-transparent text-sidebar-foreground hover:bg-sidebar-accent/60'
          }`
        }
      >
        {isImageAvatar(bot.avatar) ? (
          <img
            src={bot.avatar}
            alt=""
            aria-hidden="true"
            className="mt-0.5 size-7 shrink-0 rounded-full object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary"
          >
            <BotIcon className="size-3.5" />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 flex-1 truncate text-sm leading-snug">{bot.name}</span>
            <Badge
              variant={bot.scope === 'PROJECT' ? 'info' : 'secondary'}
              size="sm"
              className="shrink-0 px-1.5 text-xs"
            >
              {bot.scope === 'PROJECT' ? '项目' : '工作区'}
            </Badge>
            <Badge
              variant={bot.runtimeMode === 'HOSTED' ? 'primary' : 'outline'}
              size="sm"
              className="shrink-0 px-1.5 text-xs"
              data-testid={`bot-runtime-badge-${bot.id}`}
            >
              {bot.runtimeMode === 'HOSTED' ? '托管' : '控制器'}
            </Badge>
            {bot.scope === 'PROJECT' && bot.controllerOnline === false && (
              <Badge variant="warning" size="sm" className="shrink-0 px-1.5 text-xs">
                离线
              </Badge>
            )}
            {relativeTime && (
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{relativeTime}</span>
            )}
          </div>
          <div className="mt-0.5 flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate font-mono">@{bot.slug}</span>
            <span className="min-w-0 flex-1 truncate">{subtitle}</span>
            {projectSyncLabel && (
              <span
                data-testid={`bot-sync-${bot.id}`}
                className="shrink-0 truncate tabular-nums text-muted-foreground"
                title="最近同步状态"
              >
                同步 {projectSyncLabel}
              </span>
            )}
          </div>
        </div>
      </NavLink>
    </li>
  );
}

/** Context Panel「Bot」领域专视图：工作区/项目两栏 + 搜索 + 空态/只读态。 */
export default function BotsPanel({ mobile = false }: BotsPanelProps) {
  const navigate = useNavigate();
  const { readOnly } = useWorkspaceAccess();
  const [scope, setScope] = useState<BotScopeValue>('WORKSPACE');
  const [filterQuery, setFilterQuery] = useState('');

  const { data, loading, error, refetch } = useQuery<GetBotsQuery>(GET_BOTS, {
    variables: { scope },
    fetchPolicy: 'cache-and-network',
  });

  const bots = useMemo(
    () => (data?.bots ?? []).map((bot) => ({ ...bot, updatedAt: bot.updatedAt ?? '' })),
    [data],
  );
  const sortedBots = useMemo(() => sortByUpdatedAtDesc(bots), [bots]);
  const normalizedQuery = filterQuery.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!normalizedQuery) return sortedBots;
    return sortedBots.filter(
      (bot) =>
        bot.name.toLowerCase().includes(normalizedQuery) ||
        bot.slug.toLowerCase().includes(normalizedQuery) ||
        (bot.description ?? '').toLowerCase().includes(normalizedQuery),
    );
  }, [sortedBots, normalizedQuery]);

  const createHref = `/bots/new?scope=${scope}`;

  return (
    <div
      data-testid="context-panel-domain-bots"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="shrink-0 space-y-2 border-b border-sidebar-border px-3 py-2.5">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <SegmentedControl
            aria-label="Bot 形态"
            value={scope}
            onValueChange={setScope}
            options={SCOPE_OPTIONS}
            size="sm"
            className="min-w-0"
          />
          {!readOnly && (
            <button
              type="button"
              data-testid="bot-create-button"
              onClick={() => navigate(createHref)}
              className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              title="新建 Bot"
              aria-label="新建 Bot"
            >
              <Plus className="size-3.5" />
              <span>新建</span>
            </button>
          )}
        </div>
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
            strokeWidth={1.75}
          />
          <input
            type="text"
            data-testid="bot-list-search"
            value={filterQuery}
            onChange={(event) => setFilterQuery(event.target.value)}
            placeholder="搜索 Bot 名称或短标识…"
            aria-label="搜索 Bot"
            className="h-8 w-full rounded-lg border border-border bg-card/60 pl-8 pr-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        {readOnly && (
          <p
            data-testid="bot-list-readonly-notice"
            className="rounded-md border border-warning/30 bg-warning/10 px-2 py-1.5 text-xs text-warning-text"
          >
            全局工作区为只读状态，仅可查看 Bot 与记忆，无法新建或修改。
          </p>
        )}
      </div>

      <div className={`min-h-0 flex-1 overflow-y-auto p-2 ${mobile ? 'pb-16' : ''}`}>
        {loading && !data ? (
          <p className="px-3 py-6 text-center text-xs text-muted-foreground">加载中…</p>
        ) : error ? (
          <div className="px-3 py-6 text-center text-xs text-destructive-text" role="alert">
            <p>Bot 列表加载失败</p>
            <button
              type="button"
              className="mt-1 underline"
              onClick={() => void refetch()}
            >
              重试
            </button>
          </div>
        ) : filtered.length === 0 && normalizedQuery ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground">
            <p>未找到匹配的 Bot</p>
            <button
              type="button"
              className="mt-2 text-primary hover:underline"
              onClick={() => setFilterQuery('')}
            >
              清空筛选
            </button>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-3 py-6 text-center text-xs text-muted-foreground" data-testid="bot-list-empty">
            <p>{scope === 'WORKSPACE' ? '还没有工作区 Bot' : '还没有项目 Bot'}</p>
            {!readOnly && (
              <button
                type="button"
                className="mt-2 text-primary hover:underline"
                onClick={() => navigate(createHref)}
              >
                {scope === 'WORKSPACE' ? '创建第一个工作区 Bot' : '创建第一个项目 Bot'}
              </button>
            )}
          </div>
        ) : (
          <ul className="space-y-0.5" data-testid="sidebar-bot-list">
            {filtered.map((bot) => (
              <BotsPanelRow key={bot.id} bot={bot} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
