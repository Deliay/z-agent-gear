import { useMemo, useState } from 'react';
import type { ContentBlock, SessionUpdate } from '@agentclientprotocol/sdk';
import MarkdownContent from './MarkdownContent';
import MessageActions from './MessageActions';
import { ContentBlockView } from './ContentBlockRenderer';
import HandoffContextCard from './HandoffContextCard';
import { markdownToPlainText } from '../../lib/markdown-plain-text';
import { formatSessionModelError } from '../../lib/session-model-error-messages';
import { AgentGearLogo } from '../brand/AgentGearLogo';

interface AcpMessage {
  id: string;
  sessionId: string;
  direction: string;
  type: string;
  content: string | Record<string, unknown>;
  metadata: string | null;
  /** 该 input 消息执行前创建的轮次快照 id（其余消息为 null） */
  checkpointId?: string | null;
  /** 已被「回滚代码与对话」标记折叠 */
  reverted?: boolean;
  createdAt: string;
}

/**
 * 合并后的消息片段：连续文本合并为 text，非文本内容块按原始顺序独立保留。
 * 主对话流与历史回看共用同一渲染路径（T-CHUNK1~4）。
 */
export type MessageSegment =
  | { type: 'text'; text: string }
  | { type: 'content'; block: ContentBlock };

interface MessageItemProps {
  message: AcpMessage;
  /** 非文本内容块的有序片段（由 MessageList 合并 chunk 后传入） */
  segments?: MessageSegment[];
  /** 「回滚到此轮次」入口（仅带 checkpointId 的用户消息渲染） */
  onRevertTurn?: (message: AcpMessage) => void;
}

export default function MessageItem({ message, segments, onRevertTurn }: MessageItemProps) {
  const isUser = message.direction === 'input';
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  // 多片段历史（裁决 16）：metadata.parts 提取图片片段（text 片段已并入 content 渲染）
  const partImages = useMemo(() => {
    if (!isUser || !message.metadata) return [];
    try {
      const parsed = JSON.parse(message.metadata) as { parts?: Array<{ type?: string; data?: string; mimeType?: string; name?: string }> };
      return (parsed.parts ?? []).filter((part) => part.type === 'image' && typeof part.data === 'string');
    } catch {
      return [];
    }
  }, [isUser, message.metadata]);

  // 跨 Harness 会话接力的降级首条消息：按 metadata.handoffContext 渲染折叠卡片，不按普通用户气泡。
  const isHandoffContext = useMemo(() => {
    if (!isUser || !message.metadata) return false;
    try {
      const parsed = JSON.parse(message.metadata) as { handoffContext?: unknown };
      return parsed.handoffContext === true;
    } catch {
      return false;
    }
  }, [isUser, message.metadata]);

  const acpUpdate = (() => {
    if (typeof message.content === 'string') {
      try {
        const parsed = JSON.parse(message.content);
        return parsed && typeof parsed === 'object' ? (parsed as SessionUpdate) : null;
      } catch {
        return null;
      }
    }
    if (message.content && typeof message.content === 'object') {
      return message.content as unknown as SessionUpdate;
    }
    return null;
  })();

  const displayType = (() => {
    if (!acpUpdate) return message.type;
    switch (acpUpdate.sessionUpdate as string) {
      case 'agent_message':
      case 'user_message':
      case 'agent_message_chunk':
      case 'user_message_chunk':
        return 'text';
      case 'tool_call':
        return 'tool_call';
      case 'tool_call_update':
        return 'tool_call';
      default:
        return message.type;
    }
  })();

  const displayContent: string = (() => {
    if (!acpUpdate) return typeof message.content === 'string' ? message.content : '';
    switch (acpUpdate.sessionUpdate as string) {
      case 'agent_message':
      case 'user_message':
      case 'agent_message_chunk':
      case 'user_message_chunk': {
        const rawContent = (acpUpdate as { content?: unknown }).content;
        const blocks = Array.isArray(rawContent) ? rawContent : [rawContent];
        return blocks
          .map((block) => {
            if (block && typeof block === 'object' && (block as { type?: unknown }).type === 'text') {
              const text = (block as { text?: unknown }).text;
              return typeof text === 'string' ? text : '';
            }
            return '';
          })
          .join('');
      }
      case 'tool_call': {
        const title = (acpUpdate as { title?: unknown }).title;
        return typeof title === 'string' ? title : '';
      }
      case 'tool_call_update': {
        const title = (acpUpdate as { title?: string }).title;
        return title || '';
      }
      default: {
        const text = (acpUpdate as { text?: unknown }).text;
        if (typeof text === 'string') return text;
        return typeof message.content === 'string' ? message.content : '';
      }
    }
  })();

  const renderedContent =
    displayType === 'error' ? formatSessionModelError(displayContent) : displayContent;
  const rawContentText =
    displayType === 'error'
      ? typeof message.content === 'string'
        ? message.content
        : JSON.stringify(message.content)
      : undefined;

  const toolTitle = (() => {
    if (!acpUpdate) return null;
    if (acpUpdate.sessionUpdate === 'tool_call') return acpUpdate.title;
    if (acpUpdate.sessionUpdate === 'tool_call_update') return acpUpdate.title;
    return null;
  })();

  if (isHandoffContext) {
    return (
      <div className="flex min-w-0 justify-start" data-testid="handoff-context-row">
        <HandoffContextCard content={displayContent} />
      </div>
    );
  }

  // 实时 session_info_update 已由 controller-api 作为元信息处理（不落消息）；
  // 历史遗留 type:'text' 消息优雅降级：不渲染原始 JSON（D5/PRD 异常表）。
  if (acpUpdate?.sessionUpdate === 'session_info_update') {
    return (
      <div className="flex justify-start" data-testid="session-info-update">
        <div className="rounded-md border border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          会话信息已更新
        </div>
      </div>
    );
  }

  const hasContentSegments = Boolean(segments?.some((segment) => segment.type === 'content'));

  const getMessageStyle = (type: string) => {
    switch (type) {
      case 'text':
        return isUser
          ? 'bg-muted/80 border border-border/70 text-foreground rounded-2xl rounded-tr-sm'
          : 'bg-transparent text-foreground';
      case 'tool_call':
        return 'bg-secondary text-secondary-foreground border border-border';
      case 'tool_result':
        return 'bg-secondary text-secondary-foreground border border-border';
      case 'error':
        return 'bg-destructive/10 text-destructive-text border border-destructive/20';
      case 'image':
        return 'bg-secondary text-secondary-foreground border border-border';
      default:
        return 'bg-muted text-foreground border border-border';
    }
  };

  const getTypeLabel = (type: string) => {
    switch (type) {
      case 'tool_call':
        return toolTitle ? `工具调用：${toolTitle}` : '工具调用';
      case 'error':
        return '错误';
      case 'image':
        return '图片';
      default:
        return null;
    }
  };

  const typeLabel = getTypeLabel(displayType);
  // 仅非空文本消息挂复制操作条（纯非文本内容块复制无意义，与 AGENTS 口径一致）
  const showMessageActions = !isUser && displayType === 'text' && displayContent.trim().length > 0;
  const isAssistantText = !isUser && displayType === 'text';
  const isUserPill = isUser && displayType === 'text';
  const timeLabel = new Date(message.createdAt).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const renderContent = () => (
    <>
      <div className="prose prose-sm max-w-none break-words">
        {hasContentSegments ? (
          <div className="flex flex-col gap-2" data-testid="message-content-segments">
            {segments!.map((segment, index) => {
              if (segment.type === 'text') {
                if (!segment.text) return null;
                return isUser ? (
                  <div key={index} className="whitespace-pre-wrap break-all">{segment.text}</div>
                ) : (
                  <MarkdownContent key={index} content={segment.text} />
                );
              }
              return (
                <div key={index} data-testid="message-content-block" data-block-type={segment.block.type}>
                  <ContentBlockView block={segment.block} />
                </div>
              );
            })}
          </div>
        ) : displayType === 'image' ? (
          <img
            src={renderedContent.startsWith('data:') || renderedContent.startsWith('http') ? renderedContent : `data:image/png;base64,${renderedContent}`}
            alt="ACP output"
            className="max-h-64 rounded"
          />
        ) : isUser ? (
          <div className="whitespace-pre-wrap break-all">{renderedContent}</div>
        ) : (
          <MarkdownContent content={renderedContent} />
        )}
      </div>
      {/* 多片段历史渲染（裁决 16）：metadata.parts 存在时追加图片缩略（点击放大）与片段分隔 */}
      {partImages.length > 0 && (
        <div className="mt-2 space-y-1 border-t border-current/10 pt-2" data-testid="message-parts">
          {partImages.map((image, index) => (
            <button
              key={index}
              type="button"
              className="block"
              onClick={() => setZoomImage(`data:${image.mimeType ?? 'image/png'};base64,${image.data}`)}
              data-testid="message-part-image"
            >
              <img
                src={`data:${image.mimeType ?? 'image/png'};base64,${image.data}`}
                alt={image.name ?? 'image'}
                className="max-h-32 rounded"
              />
              {image.name && <div className="text-xs opacity-70">{image.name}</div>}
            </button>
          ))}
        </div>
      )}
    </>
  );

  // 带快照的用户消息展示「回滚到此轮次」入口；无快照消息（历史消息/非 Git 会话）零入口
  const showRevertAction = isUser && Boolean(message.checkpointId) && Boolean(onRevertTurn);
  const renderRevertAction = () => (
    showRevertAction ? (
      <div className="mt-1 flex justify-end" data-testid="user-message-actions">
        <MessageActions
          content={displayContent}
          showCopy={false}
          onRevertTurn={() => onRevertTurn?.(message)}
        />
      </div>
    ) : null
  );

  return (
    <div className={`group flex ${isUser ? 'justify-end' : 'justify-start'}`} data-testid="message-row">
      {isUserPill ? (
        <div className="max-w-[85%] text-right">
          <div
            data-testid="message-bubble"
            data-direction="user"
            data-raw-content={rawContentText}
            className="inline-block overflow-hidden rounded-2xl rounded-tr-sm border border-border/60 bg-muted/70 px-4 py-2.5 text-left text-foreground dark:bg-card"
          >
            {renderContent()}
          </div>
          <div className="mt-1.5 text-right text-xs tabular-nums text-muted-foreground">
            {timeLabel}
          </div>
          {renderRevertAction()}
        </div>
      ) : (
        <div
          data-testid="message-bubble"
          data-direction={isUser ? 'user' : 'agent'}
          data-raw-content={rawContentText}
          className={`overflow-hidden ${
            isAssistantText
              ? 'w-full max-w-full px-1 py-1'
              : `max-w-[85%] rounded-lg px-4 py-2 ${getMessageStyle(displayType)}`
          }`}
        >
          {isAssistantText ? (
            <div className="mb-1.5 flex items-center gap-2" data-testid="assistant-message-header">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <AgentGearLogo size={14} />
              </span>
              <span className="text-xs font-semibold text-foreground">Agent Gear</span>
              <span className="text-xs tabular-nums text-muted-foreground">{timeLabel}</span>
              {showMessageActions && (
                <div className="ml-auto">
                  <MessageActions
                    content={displayContent}
                    getPlainText={() => markdownToPlainText(displayContent)}
                  />
                </div>
              )}
            </div>
          ) : (
            (typeLabel || showMessageActions) && (
              <div className="mb-1 flex items-center gap-2">
                {typeLabel && (
                  <div className="text-xs font-medium opacity-75">{typeLabel}</div>
                )}
                {showMessageActions && (
                  <div className="ml-auto">
                    <MessageActions
                      content={displayContent}
                      getPlainText={() => markdownToPlainText(displayContent)}
                    />
                  </div>
                )}
              </div>
            )
          )}
          {renderContent()}
          {!isAssistantText && (
            <div className="mt-1 text-xs tabular-nums text-muted-foreground">
              {timeLabel}
            </div>
          )}
          {renderRevertAction()}
        </div>
      )}
      {zoomImage && (
        <div
          className="fixed inset-0 z-50 bg-overlay/80"
          onClick={() => setZoomImage(null)}
          data-testid="message-image-zoom"
        >
          <div className="app-overlay-frame pointer-events-none z-50 items-center justify-center">
            <img
              src={zoomImage}
              alt="preview"
              className="pointer-events-auto max-h-[calc(var(--app-viewport-height)*0.9)] max-w-[90vw]"
            />
          </div>
        </div>
      )}
    </div>
  );
}
