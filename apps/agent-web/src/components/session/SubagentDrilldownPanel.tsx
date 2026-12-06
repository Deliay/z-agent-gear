import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApolloClient } from '@apollo/client/react';
import { ArrowLeft, GitBranch } from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../ui/sheet';
import { GET_SESSION_MESSAGES } from '../../graphql/queries';
import type {
  GetSessionMessagesQuery,
  SubagentNodeData,
} from '../../graphql/types';
import { logger } from '../../lib/logger';
import MessageList from './MessageList';
import SubagentTreeNav from './SubagentTreeNav';
import {
  SUBAGENT_STATE_META,
  formatSubagentDuration,
  getSubagentDisplayName,
  getSubagentDisplayState,
  getSubagentOrdinalMap,
  getSubagentPathNodes,
  sortSubagentNodes,
} from './subagent-state';

interface AcpMessage {
  id: string;
  sessionId: string;
  direction: string;
  type: string;
  content: string | Record<string, unknown>;
  metadata: string | null;
  subagentId?: string | null;
  subagentPath?: string[];
  createdAt: string;
}

export interface SubagentDrilldownPanelProps {
  sessionId: string;
  nodes: readonly SubagentNodeData[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 当前钻取子会话 id（null = 打开时回退到第一个节点） */
  activeSubagentId: string | null;
  onActiveChange: (subagentId: string | null) => void;
  /** SSE 实时推送的子会话消息（按 subagentId 归档） */
  liveMessages?: Record<string, AcpMessage[]>;
}

const PAGE_SIZE = 25;

function mergeById(older: readonly AcpMessage[], newer: readonly AcpMessage[]): AcpMessage[] {
  const byId = new Map<string, AcpMessage>();
  for (const message of [...older, ...newer]) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => {
    const left = Date.parse(a.createdAt);
    const right = Date.parse(b.createdAt);
    if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** 子会话只读钻取抽屉（PRD 功能点 2/3）：面包屑层级路径 + 树导航 + 只读消息流 + 嵌套锚点 */
export default function SubagentDrilldownPanel({
  sessionId,
  nodes,
  open,
  onOpenChange,
  activeSubagentId,
  onActiveChange,
  liveMessages = {},
}: SubagentDrilldownPanelProps) {
  const client = useApolloClient();
  const [messagesBySubagent, setMessagesBySubagent] = useState<Record<string, AcpMessage[]>>({});
  const [hasMoreBySubagent, setHasMoreBySubagent] = useState<Record<string, boolean>>({});
  const [loadingMoreBySubagent, setLoadingMoreBySubagent] = useState<Record<string, boolean>>({});
  const [loadingSubagentId, setLoadingSubagentId] = useState<string | null>(null);
  const [errorSubagentId, setErrorSubagentId] = useState<string | null>(null);
  const requestedRef = useRef(new Set<string>());

  useEffect(() => {
    requestedRef.current.clear();
    setMessagesBySubagent({});
    setHasMoreBySubagent({});
    setLoadingMoreBySubagent({});
    setLoadingSubagentId(null);
    setErrorSubagentId(null);
  }, [sessionId]);

  const ordinals = useMemo(() => getSubagentOrdinalMap(nodes), [nodes]);
  const ordered = useMemo(() => sortSubagentNodes(nodes), [nodes]);
  const currentSubagentId = activeSubagentId ?? ordered[0]?.subagentId ?? null;
  const currentNode = currentSubagentId
    ? nodes.find((node) => node.subagentId === currentSubagentId) ?? null
    : null;

  useEffect(() => {
    if (!open) return;
    if (activeSubagentId) return;
    const first = ordered[0];
    if (first) onActiveChange(first.subagentId);
  }, [activeSubagentId, onActiveChange, open, ordered]);

  const loadMessages = useCallback(
    async (subagentId: string) => {
      if (requestedRef.current.has(subagentId)) return;
      requestedRef.current.add(subagentId);
      setLoadingSubagentId(subagentId);
      setErrorSubagentId(null);
      try {
        const { data } = await client.query<GetSessionMessagesQuery>({
          query: GET_SESSION_MESSAGES,
          variables: { sessionId, subagentId, limit: PAGE_SIZE },
          fetchPolicy: 'network-only',
        });
        const messages = (data?.sessionMessages ?? []) as AcpMessage[];
        setMessagesBySubagent((prev) => ({
          ...prev,
          [subagentId]: mergeById(messages, prev[subagentId] ?? []),
        }));
        setHasMoreBySubagent((prev) => ({ ...prev, [subagentId]: messages.length >= PAGE_SIZE }));
      } catch (err) {
        requestedRef.current.delete(subagentId);
        setErrorSubagentId(subagentId);
        logger.error({ err, subagentId }, 'Failed to load subagent messages');
      } finally {
        setLoadingSubagentId((prev) => (prev === subagentId ? null : prev));
      }
    },
    [client, sessionId],
  );

  useEffect(() => {
    if (!open || !currentSubagentId) return;
    void loadMessages(currentSubagentId);
  }, [currentSubagentId, loadMessages, open]);

  const handleLoadMore = useCallback(async () => {
    if (!currentSubagentId) return;
    const current = messagesBySubagent[currentSubagentId] ?? [];
    const firstMessageId = current[0]?.id;
    if (!firstMessageId || loadingMoreBySubagent[currentSubagentId]) return;
    setLoadingMoreBySubagent((prev) => ({ ...prev, [currentSubagentId]: true }));
    try {
      const { data } = await client.query<GetSessionMessagesQuery>({
        query: GET_SESSION_MESSAGES,
        variables: {
          sessionId,
          subagentId: currentSubagentId,
          before: firstMessageId,
          limit: PAGE_SIZE,
        },
        fetchPolicy: 'network-only',
      });
      const older = (data?.sessionMessages ?? []) as AcpMessage[];
      setMessagesBySubagent((prev) => ({
        ...prev,
        [currentSubagentId]: mergeById(older, prev[currentSubagentId] ?? []),
      }));
      if (older.length < PAGE_SIZE) {
        setHasMoreBySubagent((prev) => ({ ...prev, [currentSubagentId]: false }));
      }
    } catch (err) {
      logger.error({ err, subagentId: currentSubagentId }, 'Failed to load more subagent messages');
    } finally {
      setLoadingMoreBySubagent((prev) => ({ ...prev, [currentSubagentId]: false }));
    }
  }, [client, currentSubagentId, loadingMoreBySubagent, messagesBySubagent, sessionId]);

  const currentMessages = useMemo(() => {
    if (!currentSubagentId) return [];
    return mergeById(
      messagesBySubagent[currentSubagentId] ?? [],
      (liveMessages[currentSubagentId] ?? []) as AcpMessage[],
    );
  }, [currentSubagentId, liveMessages, messagesBySubagent]);

  const pathNodes = useMemo(
    () => (currentNode ? getSubagentPathNodes(nodes, currentNode.path) : []),
    [currentNode, nodes],
  );

  const state = currentNode ? getSubagentDisplayState(currentNode) : null;
  const meta = state ? SUBAGENT_STATE_META[state] : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        data-testid="subagent-drilldown-panel"
        className="gap-3 sm:max-w-xl"
      >
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <GitBranch className="size-4 text-muted-foreground" aria-hidden="true" />
            子会话详情
          </SheetTitle>
          <SheetDescription>
            子会话为只读执行现场，可逐层钻取查看消息、思考与工具调用。
          </SheetDescription>
        </SheetHeader>

        <div className="flex flex-wrap items-center gap-1 text-xs" data-testid="subagent-breadcrumb">
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ArrowLeft className="size-3" aria-hidden="true" />
            主对话
          </button>
          {pathNodes.map((node, index) => {
            const name = getSubagentDisplayName(node, ordinals.get(node.subagentId) ?? 1);
            const isLast = index === pathNodes.length - 1;
            return (
              <span key={node.subagentId} className="inline-flex items-center gap-1">
                <span className="text-muted-foreground">/</span>
                <button
                  type="button"
                  onClick={() => onActiveChange(node.subagentId)}
                  aria-current={isLast ? 'true' : undefined}
                  data-testid={`subagent-breadcrumb-${node.subagentId}`}
                  className={`min-w-0 truncate rounded px-1.5 py-0.5 transition-colors ${
                    isLast
                      ? 'bg-muted font-medium text-foreground'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                  }`}
                >
                  {name}
                </button>
              </span>
            );
          })}
        </div>

        <div className="shrink-0 rounded-md border border-border">
          <div className="max-h-40 overflow-y-auto p-1">
            <SubagentTreeNav
              nodes={nodes}
              currentSubagentId={currentSubagentId}
              onSelect={(subagentId) => onActiveChange(subagentId)}
            />
          </div>
        </div>

        {currentNode && meta && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="subagent-current-summary">
            <span className={`rounded-full border px-2 py-0.5 font-medium ${meta.badgeClassName}`}>
              {meta.label}
            </span>
            <span className="tabular-nums">
              耗时 {formatSubagentDuration(currentNode.startedAt, currentNode.endedAt)}
            </span>
            <span className="min-w-0 truncate wrap-anywhere">
              {currentNode.description || '暂无子会话描述'}
            </span>
          </div>
        )}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-md border border-border">
          <MessageList
            messages={currentMessages}
            subagentNodes={nodes}
            currentSubagentId={currentSubagentId}
            onSubagentDrilldown={(subagentId) => onActiveChange(subagentId)}
            hasMore={Boolean(currentSubagentId && hasMoreBySubagent[currentSubagentId])}
            onLoadMore={handleLoadMore}
            loadingMore={Boolean(
              currentSubagentId && loadingMoreBySubagent[currentSubagentId],
            )}
            sseLoading={Boolean(currentSubagentId && loadingSubagentId === currentSubagentId)}
            sseError={Boolean(currentSubagentId && errorSubagentId === currentSubagentId)}
          />
        </div>
      </SheetContent>
    </Sheet>
  );
}
