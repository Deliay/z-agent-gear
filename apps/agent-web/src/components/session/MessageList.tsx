import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import type { ContentBlock, ContentChunk } from '@agentclientprotocol/sdk';
import { groupMessages, parseSessionUpdate, type AcpMessage } from './group-messages';
import MessageItem, { type MessageSegment } from './MessageItem';
import ThoughtBlock from './ThoughtBlock';
import ToolCallCard from './ToolCallCard';
import AvailableCommandsCard from './AvailableCommandsCard';
import UsageCard from './UsageCard';
import ConfigOptionCard from './ConfigOptionCard';
import CurrentModeCard from './CurrentModeCard';
import SubAgentCard from './SubAgentCard';
import SubagentAnchorCard from './SubagentAnchorCard';
import { collectSubagentAnchorCandidates, indexAnchorsByGroupKey, resolveSubagentAnchors } from './subagent-anchor';
import {
  deriveSubagentLineage,
  getSubagentChildren,
  getSubagentDisplayName,
  getSubagentOrdinalMap,
} from './subagent-state';
import ReadCard from './ReadCard';
import FetchCard from './FetchCard';
import CompactionCard from './CompactionCard';
import NoticeCard from './NoticeCard';
import RevertedBlock from './RevertedBlock';
import PlanCard from './PlanCard';
import PlanFloatingCard from './PlanFloatingCard';
import ScrollToBottomButton from './ScrollToBottomButton';
import { mergeToolCallMessages, type MergedToolCall } from './tool-call-state';
import InteractionCard from './InteractionCard';
import { SessionTerminalCard } from './TerminalCard';
import { useTerminalStream } from './terminal-stream-context';
import type { SessionInteractionData, SessionPlanData, SubagentNodeData } from '../../graphql/types';


/**
 * 合并同一消息组的 chunk：连续文本合并（保持既有 debounce/flush 语义），
 * 非文本内容块（image/audio/resource/resource_link）按原始顺序独立保留。
 * 文本与非文本交错时按出现顺序稳定输出（T-CHUNK3）。
 */
function mergeMessageSegments(messages: AcpMessage[]): MessageSegment[] {
  const segments: MessageSegment[] = [];
  let buffer = '';
  const flush = () => {
    if (buffer) {
      segments.push({ type: 'text', text: buffer });
      buffer = '';
    }
  };
  for (const msg of messages) {
    const parsed = parseSessionUpdate(msg.content);
    const updateType = parsed && 'sessionUpdate' in parsed ? (parsed.sessionUpdate as string) : undefined;
    if (
      parsed &&
      (updateType === 'agent_message_chunk' ||
        updateType === 'user_message_chunk' ||
        updateType === 'agent_message' ||
        updateType === 'user_message') &&
      'content' in parsed
    ) {
      const content = (parsed as { content?: unknown }).content;
      const blocks = Array.isArray(content) ? content : [content];
      for (const item of blocks) {
        if (item && typeof item === 'object' && 'type' in item) {
          const block = item as ContentBlock;
          if (block.type === 'text') {
            buffer += block.text || '';
          } else {
            flush();
            segments.push({ type: 'content', block });
          }
        }
      }
    }
  }
  flush();
  return segments;
}

function mergeMessageChunks(messages: AcpMessage[]): string {
  const segments = mergeMessageSegments(messages);
  const text = segments
    .filter((segment): segment is { type: 'text'; text: string } => segment.type === 'text')
    .map((segment) => segment.text)
    .join('');
  if (segments.length === 0) {
    const lastContent = messages[messages.length - 1]?.content;
    if (typeof lastContent === 'string') return lastContent || '';
    return JSON.stringify(lastContent) || '';
  }

  const last = parseSessionUpdate(messages[messages.length - 1].content);
  if (last && 'sessionUpdate' in last) {
    return JSON.stringify({
      ...last,
      content: { type: 'text', text },
    });
  }
  const lastContent = messages[messages.length - 1]?.content;
  if (typeof lastContent === 'string') return lastContent || '';
  return JSON.stringify(lastContent) || '';
}

interface MessageListProps {
  messages: AcpMessage[];
  /** 当前计划集合（Session.plans 直读；不依赖历史消息加载） */
  plans?: SessionPlanData[];
  hasMore?: boolean;
  onLoadMore?: () => void;
  loadingMore?: boolean;
  sseLoading?: boolean;
  sseError?: boolean;
  /** 会话交互记录（elicitation / permission），按 createdAt 合入时间线 */
  interactions?: SessionInteractionData[];
  onInteractionResponded?: () => void;
  /** 会话级原生子会话节点（有节点时启发式 SubAgentCard 会话级互斥降级） */
  subagentNodes?: readonly SubagentNodeData[];
  /** 当前消息流所属子会话 id；null/缺省 = 主会话流 */
  currentSubagentId?: string | null;
  /** 打开指定子会话钻取 */
  onSubagentDrilldown?: (subagentId: string) => void;
  /** 打开子会话树面板（无锚点节点入口） */
  onOpenSubagentTree?: () => void;
  /** 交互卡「来自子会话」跳转 */
  onInteractionOpenSubagent?: (subagentId: string) => void;
  /** 带轮次快照的用户消息「回滚到此轮次」入口 */
  onRevertTurn?: (message: AcpMessage) => void;
}

const BOTTOM_THRESHOLD = 24;

function distanceToBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

export default function MessageList({ messages, plans = [], hasMore, onLoadMore, loadingMore, sseLoading, sseError, interactions = [], onInteractionResponded, subagentNodes = [], currentSubagentId = null, onSubagentDrilldown, onOpenSubagentTree, onInteractionOpenSubagent, onRevertTurn }: MessageListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollStateRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  /** 最近一次滚动事件记录的离底距离（同步值，避免 IO 异步回调滞后，R-12） */
  const distanceRef = useRef(0);
  /** 程序化滚动/初始加载期间抑制自动 load-more（R-14） */
  const suppressLoadMoreRef = useRef(true);
  /** 平滑滚动动画期间抑制跟随状态误判（R-12） */
  const suppressFollowStateRef = useRef(false);

  // 会话只读终端流（无 Provider 时为 null：零回归，不渲染独立终端卡片）
  const terminalStream = useTerminalStream();
  /** 未关联工具调用的终端以独立卡片按 createdAt 归并进消息时间线（PRD 功能点 5） */
  const standaloneTerminals = useMemo(() => {
    if (!terminalStream || currentSubagentId) return [];
    return Object.values(terminalStream.terminals)
      .filter((terminal) => !terminal.toolCallId)
      .sort((left, right) => Date.parse(left.createdAt) - Date.parse(right.createdAt));
  }, [terminalStream, currentSubagentId]);

  // 跟随判定：同步几何（滚动事件）为主、IntersectionObserver 为辅
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const isAtBottomRef = useRef(true);
  const hasMessages = messages.length > 0;

  const programmaticScroll = useCallback((behavior: ScrollBehavior) => {
    suppressLoadMoreRef.current = true;
    isAtBottomRef.current = true;
    distanceRef.current = 0;
    setIsAtBottom(true);
    setHasNewMessages(false);
    messagesEndRef.current?.scrollIntoView({ behavior });
    const release = () => {
      suppressLoadMoreRef.current = false;
      suppressFollowStateRef.current = false;
    };
    suppressFollowStateRef.current = behavior === 'smooth';
    if (behavior === 'smooth') {
      // 平滑动画期间持续抑制状态误判；用户一旦滚轮/触摸/按键即由手势 handler 提前接管
      setTimeout(release, 400);
    } else if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(release);
    } else {
      setTimeout(release, 0);
    }
  }, []);

  /** append 是否应跟随滚底：离底距离同步判定，避免「上翻被拉底」/「动画误判丢跟随」 */
  const shouldFollow = useCallback(() => {
    const list = listRef.current;
    if (!list) return isAtBottomRef.current;
    // 无溢出（含 jsdom 零几何）时以 IO 状态为准
    if (list.scrollHeight <= list.clientHeight) return isAtBottomRef.current;
    return distanceRef.current <= BOTTOM_THRESHOLD;
  }, []);

  useEffect(() => {
    if (!hasMessages) return;
    const anchor = messagesEndRef.current;
    if (!anchor || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        const list = listRef.current;
        const geometryTrusted = Boolean(list && list.scrollHeight > list.clientHeight);
        // 内容增长/平滑动画期间 IO 可能瞬时报告离底；几何仍贴底时保持跟随
        const next = geometryTrusted
          ? entry.isIntersecting || distanceRef.current <= BOTTOM_THRESHOLD
          : entry.isIntersecting;
        isAtBottomRef.current = next;
        setIsAtBottom(next);
        if (next) setHasNewMessages(false);
      },
      { threshold: 0.9 },
    );
    observer.observe(anchor);
    return () => observer.disconnect();
  }, [hasMessages]);

  const handleScrollToBottom = useCallback(() => {
    programmaticScroll('smooth');
  }, [programmaticScroll]);

  // Scroll to bottom when messages change (only for new messages, not initial load)
  const prevCountRef = useRef(messages.length);
  const prevFirstIdRef = useRef<string | null>(messages[0]?.id ?? null);
  useEffect(() => {
    const currentFirstId = messages[0]?.id ?? null;
    const prevFirstId = prevFirstIdRef.current;
    // 首条仍在列表中 → 真正的历史 prepend；整组替换（SSE 重放）不是 prepend
    const prepended = prevFirstId !== null
      && currentFirstId !== prevFirstId
      && messages.some((message) => message.id === prevFirstId);
    prevFirstIdRef.current = currentFirstId;

    if (messages.length > prevCountRef.current) {
      if (prepended) {
        // Prepend: restore scroll position
        const list = listRef.current;
        const savedState = scrollStateRef.current;
        if (list && savedState) {
          requestAnimationFrame(() => {
            const newScrollHeight = list.scrollHeight;
            list.scrollTop = newScrollHeight - savedState.scrollHeight + savedState.scrollTop;
            distanceRef.current = distanceToBottom(list);
            scrollStateRef.current = null;
          });
        }
      } else if (shouldFollow()) {
        // Append: 仅在底部时跟随滚底；auto 避免逐 chunk smooth 抖动
        programmaticScroll('auto');
      } else {
        setHasNewMessages(true);
        isAtBottomRef.current = false;
        setIsAtBottom(false);
      }
    } else if (messages.length === prevCountRef.current && currentFirstId !== prevFirstId) {
      // SSE 整组替换：清理可能残留的 prepend 恢复状态（M-13）
      scrollStateRef.current = null;
      if (listRef.current) distanceRef.current = distanceToBottom(listRef.current);
    }
    prevCountRef.current = messages.length;
  }, [messages, programmaticScroll, shouldFollow]);

  // Scroll to bottom on initial load (auto：平滑动画会沿途触发 load-more，R-14)
  const initialLoadDone = useRef(false);
  useEffect(() => {
    if (!initialLoadDone.current && messages.length > 0) {
      initialLoadDone.current = true;
      programmaticScroll('auto');
    }
  }, [messages.length, programmaticScroll]);

  const loadEarlier = useCallback(() => {
    const list = listRef.current;
    if (list) {
      scrollStateRef.current = {
        scrollHeight: list.scrollHeight,
        scrollTop: list.scrollTop,
      };
    }
    onLoadMore?.();
  }, [onLoadMore]);

  const handleScroll = useCallback(() => {
    const list = listRef.current;
    if (!list) return;

    distanceRef.current = distanceToBottom(list);
    // 平滑动画期间不更新跟随状态
    if (suppressFollowStateRef.current) return;

    const near = list.scrollHeight <= list.clientHeight || distanceRef.current <= BOTTOM_THRESHOLD;
    if (near) setHasNewMessages(false);
    if (near !== isAtBottomRef.current) {
      isAtBottomRef.current = near;
      setIsAtBottom(near);
    }

    // 初始加载/程序化滚动期间不触发自动 load-more
    if (suppressLoadMoreRef.current) return;
    if (!hasMore || loadingMore || !onLoadMore) return;

    // Load more when scrolled near the top
    if (list.scrollTop < 100) {
      loadEarlier();
    }
  }, [hasMore, loadingMore, onLoadMore, loadEarlier]);

  /** 用户手势立即接管跟随状态，避免平滑动画的抑制窗口吞掉主动上翻 */
  const handleUserScrollIntent = useCallback(() => {
    suppressLoadMoreRef.current = false;
    suppressFollowStateRef.current = false;
  }, []);

  const groups = useMemo(() => groupMessages(messages), [messages]);

  // 时间线合并（裁决 3）：消息组按首条消息 createdAt 与交互项稳定归并；
  // 同刻「消息组在前、交互在后」固定 tie-break，避免轮询刷新时跳动。
  // 连续 reverted 消息段折叠为「已回滚 N 条消息」区块（含目标轮次 input；历史不删除）。
  const timelineItems = useMemo(() => {
    type TimelineGroup = ReturnType<typeof groupMessages>[number];
    type TimelineItem =
      | { type: 'group'; group: TimelineGroup; createdAt: string }
      | { type: 'interaction'; interaction: SessionInteractionData; createdAt: string }
      | { type: 'terminal'; terminalId: string; createdAt: string };
    type RevertedItem = {
      type: 'reverted';
      key: string;
      groups: TimelineGroup[];
      interactions: SessionInteractionData[];
      terminals: string[];
      count: number;
      createdAt: string;
    };
    const items: TimelineItem[] = groups.map((group) => ({
      type: 'group' as const,
      group,
      createdAt: group.messages[0]?.createdAt ?? '',
    }));
    for (const interaction of interactions) {
      items.push({ type: 'interaction', interaction, createdAt: interaction.createdAt });
    }
    for (const terminal of standaloneTerminals) {
      items.push({ type: 'terminal', terminalId: terminal.terminalId, createdAt: terminal.createdAt });
    }
    const rank: Record<TimelineItem['type'], number> = { group: 0, terminal: 1, interaction: 2 };
    items.sort((a, b) => {
      const left = Date.parse(a.createdAt);
      const right = Date.parse(b.createdAt);
      if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right;
      if (a.type === b.type) return 0;
      return rank[a.type] - rank[b.type];
    });

    const merged: Array<TimelineItem | RevertedItem> = [];
    let run: RevertedItem | null = null;
    const flush = () => {
      if (run) {
        merged.push(run);
        run = null;
      }
    };
    for (const item of items) {
      const reverted = item.type === 'group'
        && item.group.messages.length > 0
        && item.group.messages.every((message) => message.reverted === true);
      if (reverted) {
        const group = (item as Extract<TimelineItem, { type: 'group' }>).group;
        if (!run) {
          run = {
            type: 'reverted',
            key: `reverted-${group.messages[0]?.id ?? 'unknown'}`,
            groups: [],
            interactions: [],
            terminals: [],
            count: 0,
            createdAt: item.createdAt,
          };
        }
        run.groups.push(group);
        run.count += group.messages.length;
        continue;
      }
      if (run && item.type !== 'group') {
        // 回滚区间内的交互/终端条目一并折叠，避免残留孤立条目
        if (item.type === 'interaction') run.interactions.push(item.interaction);
        else run.terminals.push(item.terminalId);
        continue;
      }
      flush();
      merged.push(item);
    }
    flush();
    return merged;
  }, [groups, interactions, standaloneTerminals]);

  // 工具调用视图模型合并：同一 toolCallId 的全部消息合并后统一传给四个卡片
  const mergedToolCalls = useMemo(() => {
    const map = new Map<string, MergedToolCall>();
    for (const group of groups) {
      if (group.type === 'tool_call' || group.type === 'read' || group.type === 'fetch' || group.type === 'sub_agent') {
        const key = group.messages[0]?.id || 'unknown';
        map.set(key, mergeToolCallMessages(group.messages));
      }
    }
    return map;
  }, [groups]);

  // ---- 原生 Subagent 子会话树（会话级互斥：有原生节点时不渲染启发式 SubAgentCard）----
  const hasNativeSubagents = subagentNodes.length > 0;
  const childSubagentNodes = useMemo(
    () => getSubagentChildren(subagentNodes, currentSubagentId),
    [subagentNodes, currentSubagentId],
  );
  const subagentOrdinals = useMemo(() => getSubagentOrdinalMap(subagentNodes), [subagentNodes]);
  const subagentLineage = useMemo(() => deriveSubagentLineage(subagentNodes), [subagentNodes]);
  const subagentAnchors = useMemo(
    () => resolveSubagentAnchors(childSubagentNodes, collectSubagentAnchorCandidates(groups)),
    [childSubagentNodes, groups],
  );
  const anchorGroupMap = useMemo(() => indexAnchorsByGroupKey(subagentAnchors), [subagentAnchors]);
  /** 实际可渲染锚点的工具类分组（锚点只有落在这些分组上才会被替换成锚点卡片） */
  const anchorableGroupKeys = useMemo(() => {
    const keys = new Set<string>();
    for (const group of groups) {
      if (
        group.type === 'tool_call' ||
        group.type === 'sub_agent' ||
        group.type === 'read' ||
        group.type === 'fetch'
      ) {
        const key = group.messages[0]?.id;
        if (key) keys.add(key);
      }
    }
    return keys;
  }, [groups]);
  // 仅当锚点确实命中可渲染分组时才算「已锚定」，否则保留树面板入口兜底（不得丢失子会话）
  const unanchoredChildCount = useMemo(
    () =>
      childSubagentNodes.filter((node) => {
        const candidate = subagentAnchors.get(node.subagentId);
        return !candidate || !anchorableGroupKeys.has(candidate.groupKey);
      }).length,
    [anchorableGroupKeys, childSubagentNodes, subagentAnchors],
  );

  // Extract the last plan group for floating display
  // Auto-expand logic: expand the last expandable group, allow user override
  const [expandedOverrides, setExpandedOverrides] = useState<Record<string, boolean>>({});
  /** 「已回滚」折叠区块展开态（不随最新分组自动展开） */
  const [revertedExpanded, setRevertedExpanded] = useState<Record<string, boolean>>({});
  const prevLastExpandableRef = useRef<string | null>(null);

  const lastExpandableGroup = useMemo(() => {
    for (let i = groups.length - 1; i >= 0; i--) {
      if (groups[i].type === 'thought' || groups[i].type === 'tool_call' || groups[i].type === 'sub_agent' || groups[i].type === 'read' || groups[i].type === 'fetch') {
        return groups[i];
      }
    }
    return null;
  }, [groups]);

  const lastExpandableKey = lastExpandableGroup?.messages[0]?.id || null;

  // When the last expandable group changes (new message arrived), reset overrides
  useEffect(() => {
    if (lastExpandableKey !== prevLastExpandableRef.current) {
      prevLastExpandableRef.current = lastExpandableKey;
      setExpandedOverrides({});
    }
  }, [lastExpandableKey]);

  const isExpanded = (groupKey: string) => {
    if (groupKey in expandedOverrides) {
      return expandedOverrides[groupKey];
    }
    return groupKey === lastExpandableKey;
  };

  /**
   * 原生锚点卡片：显式 `_meta.toolCallId` 可能落在任意工具类分组上
   * （tool_call / read / fetch / sub_agent），不能只在 `sub_agent` 分支消费。
   */
  const renderSubagentAnchor = (groupKey: string) => {
    const subagentId = anchorGroupMap.get(groupKey);
    if (!subagentId) return null;
    const node = childSubagentNodes.find((candidate) => candidate.subagentId === subagentId);
    if (!node) return null;
    return (
      <SubagentAnchorCard
        key={groupKey}
        node={node}
        ordinal={subagentOrdinals.get(node.subagentId) ?? 1}
        lineageActive={subagentLineage.has(node.subagentId)}
        onDrilldown={onSubagentDrilldown}
      />
    );
  };

  const renderGroup = (group: ReturnType<typeof groupMessages>[number]) => {
            const groupKey = group.messages[0]?.id || 'unknown';
            const expanded = isExpanded(groupKey);
            const handleExpandedChange = (next: boolean) => {
              setExpandedOverrides((prev) => ({ ...prev, [groupKey]: next }));
            };
            switch (group.type) {
              case 'thought':
                return (
                  <ThoughtBlock
                    key={groupKey}
                    chunks={group.messages
                      .map((m) => parseSessionUpdate(m.content))
                      .filter(
                        (p): p is ContentChunk & { sessionUpdate: 'agent_thought_chunk' } =>
                          p !== null &&
                          ((p.sessionUpdate as string) === 'agent_thought_chunk' ||
                            (p.sessionUpdate as string) === 'agent_thought'),
                      )}
                    createdAt={group.messages[0]?.createdAt}
                    expanded={expanded}
                    onExpandedChange={handleExpandedChange}
                  />
                );
              case 'available_commands':
                return group.parsed?.sessionUpdate === 'available_commands_update' ? (
                  <AvailableCommandsCard
                    key={groupKey}
                    data={group.parsed}
                  />
                ) : null;
              case 'usage':
                return group.parsed?.sessionUpdate === 'usage_update' ? (
                  <UsageCard
                    key={groupKey}
                    data={group.parsed}
                  />
                ) : null;
              case 'config_option_update':
                return (
                  <ConfigOptionCard
                    key={groupKey}
                    messages={group.messages}
                  />
                );
              case 'current_mode_update':
                return (
                  <CurrentModeCard
                    key={groupKey}
                    messages={group.messages}
                  />
                );
              case 'compaction':
                return (
                  <CompactionCard
                    key={group.messageId ?? groupKey}
                    messages={group.messages}
                  />
                );
              case 'notice':
                return (
                  <NoticeCard
                    key={group.messages[0]?.id ?? groupKey}
                    messages={group.messages}
                  />
                );
              case 'tool_call':
                if (hasNativeSubagents) {
                  const anchorCard = renderSubagentAnchor(groupKey);
                  if (anchorCard) return anchorCard;
                }
                return (
                  <ToolCallCard
                    key={groupKey}
                    toolCall={mergedToolCalls.get(groupKey)!}
                    expanded={expanded}
                    onExpandedChange={handleExpandedChange}
                  />
                );
              case 'user_message':
              case 'agent_message':
                return (
                  <MessageItem
                    key={group.messages[0].id}
                    message={{
                      ...group.messages[0],
                      content: mergeMessageChunks(group.messages),
                    }}
                    segments={mergeMessageSegments(group.messages)}
                    onRevertTurn={onRevertTurn}
                  />
                );
              case 'sub_agent':
                if (!hasNativeSubagents) {
                  return (
                    <SubAgentCard
                      key={groupKey}
                      toolCall={mergedToolCalls.get(groupKey)!}
                      expanded={expanded}
                      onExpandedChange={handleExpandedChange}
                    />
                  );
                }
                {
                  // 会话级互斥（D7）：原生数据可用但没有锚点命中的启发式工具调用，
                  // 不再渲染 SubAgentCard，避免两套识别结果混用。
                  const anchorCard = renderSubagentAnchor(groupKey);
                  if (!anchorCard) {
                    return (
                      <ToolCallCard
                        key={groupKey}
                        toolCall={mergedToolCalls.get(groupKey)!}
                        expanded={expanded}
                        onExpandedChange={handleExpandedChange}
                      />
                    );
                  }
                  return anchorCard;
                }
              case 'read':
                if (hasNativeSubagents) {
                  const anchorCard = renderSubagentAnchor(groupKey);
                  if (anchorCard) return anchorCard;
                }
                return (
                  <ReadCard
                    key={groupKey}
                    toolCall={mergedToolCalls.get(groupKey)!}
                    expanded={expanded}
                    onExpandedChange={handleExpandedChange}
                  />
                );
              case 'fetch':
                if (hasNativeSubagents) {
                  const anchorCard = renderSubagentAnchor(groupKey);
                  if (anchorCard) return anchorCard;
                }
                return (
                  <FetchCard
                    key={groupKey}
                    toolCall={mergedToolCalls.get(groupKey)!}
                    expanded={expanded}
                    onExpandedChange={handleExpandedChange}
                  />
                );
              case 'unknown':
              default:
                return group.messages.map((message) => (
                  <MessageItem key={message.id} message={message} />
                ));
            }
  };

  /** 交互卡（交互态与回滚折叠区块共用同一渲染） */
  const renderInteraction = (interaction: SessionInteractionData) => (
    <InteractionCard
      key={`interaction-${interaction.interactionId}`}
      interaction={interaction}
      onResponded={onInteractionResponded}
      subagentName={
        interaction.subagentId
          ? (() => {
              const sourceNode = subagentNodes.find(
                (node) => node.subagentId === interaction.subagentId,
              );
              return sourceNode
                ? getSubagentDisplayName(
                    sourceNode,
                    subagentOrdinals.get(sourceNode.subagentId) ?? 1,
                  )
                : null;
            })()
          : null
      }
      onOpenSubagent={onInteractionOpenSubagent}
    />
  );

  const renderTerminal = (terminalId: string) => (
    <SessionTerminalCard key={`terminal-${terminalId}`} terminalId={terminalId} />
  );

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        onScroll={handleScroll}
        onWheel={handleUserScrollIntent}
        onTouchMove={handleUserScrollIntent}
        onKeyDown={handleUserScrollIntent}
        data-testid="message-scroll-container"
        className="flex-1 overflow-y-auto bg-background p-4"
      >
      <div className="mx-auto w-full max-w-3xl space-y-4" data-testid="message-reading-column">
        {plans.length > 0 && <PlanFloatingCard plans={plans} />}
        {plans.length > 0 && (
          <div className="space-y-2" data-testid="session-plan-area">
            {plans.map((plan) => (
              <PlanCard
                key={plan.planId}
                plan={plan}
                defaultCollapsed={plan.planType === 'MARKDOWN'}
              />
            ))}
          </div>
        )}
        {messages.length === 0 && interactions.length === 0 && standaloneTerminals.length === 0 ? (
          sseLoading ? (
            <div className="flex h-full items-center justify-center">
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-input border-t-info" />
                正在加载消息…
              </div>
            </div>
          ) : sseError ? (
            <div className="flex h-full items-center justify-center text-sm text-destructive-text">
              消息加载失败，请检查网络连接
            </div>
          ) : (
            <div className="flex h-full items-center justify-center text-muted-foreground">
              暂无消息，开始一段对话吧
            </div>
          )
        ) : (
          <>
            {hasMore ? (
              <div className="py-2 text-center">
                {loadingMore ? (
                  <div className="flex items-center justify-center gap-2 text-sm text-muted-foreground">
                    <div className="h-4 w-4 animate-spin rounded-full border-2 border-border border-t-primary" />
                    正在加载更早的消息…
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={loadEarlier}
                    className="text-sm text-primary hover:text-primary/80"
                  >
                    加载更早的消息
                  </button>
                )}
              </div>
            ) : messages.length > 0 ? (
              <div className="py-2 text-center text-sm text-muted-foreground">
                已加载全部历史
              </div>
            ) : null}
            {unanchoredChildCount > 0 && onOpenSubagentTree && (
              <div className="flex justify-end" data-testid="subagent-tree-entry">
                <button
                  type="button"
                  onClick={onOpenSubagentTree}
                  className="rounded-md border border-input px-2.5 py-1 text-xs text-foreground transition-colors hover:bg-accent"
                >
                  查看子会话（{childSubagentNodes.length}）
                </button>
              </div>
            )}
            {timelineItems.map((item) => {
              if (item.type === 'reverted') {
                return (
                  <RevertedBlock
                    key={item.key}
                    count={item.count}
                    expanded={revertedExpanded[item.key] ?? false}
                    onExpandedChange={(next) => {
                      setRevertedExpanded((prev) => ({ ...prev, [item.key]: next }));
                    }}
                  >
                    <div className="space-y-4" data-testid="reverted-block-groups">
                      {item.groups.map((group) => renderGroup(group))}
                      {item.interactions.map((interaction) => renderInteraction(interaction))}
                      {item.terminals.map((terminalId) => renderTerminal(terminalId))}
                    </div>
                  </RevertedBlock>
                );
              }
              if (item.type === 'interaction') return renderInteraction(item.interaction);
              if (item.type === 'terminal') return renderTerminal(item.terminalId);
              return renderGroup(item.group);
            })}
          </>
        )}
        <div ref={messagesEndRef} />
      </div>
      </div>
      <ScrollToBottomButton
        visible={!isAtBottom}
        hasNewMessages={hasNewMessages}
        onClick={handleScrollToBottom}
      />
    </div>
  );
}
