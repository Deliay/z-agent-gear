import { useState, useEffect, useRef, useCallback } from 'react';
import { ImagePlus, ListPlus, Mic, Send, Slash, Square, Zap } from 'lucide-react';
import type { AgentModelInfoData } from '../../graphql/types';
import type { SessionConfigOptionData } from '../../graphql/types';
import type { Command } from '../../hooks/useCommandState';
import { fuzzyMatch } from '../../lib/fuzzyMatch';
import type { AgentCapabilitiesController } from '../../hooks/useAgentCapabilities';
import ModeSwitcher from './ModeSwitcher';
import { ModelSwitcher } from './ModelSwitcher';
import ConfigOptionsPanel from './ConfigOptionsPanel';
import CommandSuggest from './CommandSuggest';
import DictationStatusBar from './DictationStatusBar';
import { useDictation } from '../../hooks/useDictation';
import { usePromptComposer, type ComposerPart } from '../../stores/prompt-composer';
import {
  buildSendParts,
  checkPartSizes,
  serializeDraft,
  deserializeDraft,
  stripDataPrefix,
  nextPartId,
  MAX_IMAGE_BYTES,
  type PromptPart,
} from '../../lib/preview/prompt-parts';
import { toast } from 'sonner';

interface AgentMode {
  id: string;
  name: string;
  description?: string | null;
}

interface InputBoxProps {
  /** 发送组装（裁决 6）：`[...parts, ...(trim(input) ? [textPart] : [])]` */
  onSend: (parts: PromptPart[]) => void | Promise<boolean | void>;
  /** 运行中加入待发队列（PRD 功能点 1）；返回 false 表示入队失败（保留输入） */
  onEnqueue?: (parts: PromptPart[]) => void | Promise<boolean | void>;
  /** 运行中立即纠偏（PRD 功能点 3）；返回 false 表示失败（保留输入） */
  onSteer?: (parts: PromptPart[]) => void | Promise<boolean | void>;
  onStop?: () => void;
  disabled: boolean;
  sending?: boolean;
  isWorking?: boolean;
  modes?: AgentMode[];
  currentModeId?: string | null;
  onSetMode?: (modeId: string) => Promise<void>;
  status?: string;
  availableModels?: AgentModelInfoData[];
  currentModelId?: string | null;
  onSetModel?: (modelId: string) => Promise<void>;
  sessionId?: string;
  availableCommands?: Command[];
  configOptions?: SessionConfigOptionData[];
  onSetConfigOption?: (configId: string, value: string) => Promise<void>;
  /** 配置项设置失败提示（SSE session_error） */
  configOptionError?: { configId: string; error: string } | null;
  /** 会话能力门控（缺省 = 未知能力，全部放行） */
  capabilities?: AgentCapabilitiesController;
  /** 锁定态（轨道 A 终端接管中）：禁用全部写控件并展示提示 */
  locked?: boolean;
  /** 锁定提示文案 */
  lockedReason?: string;
  /** 隐藏发送按钮（PTY_CLI 等不参与 Chat 写路径场景） */
  hideSend?: boolean;
}

const STORAGE_PREFIX = 'session_input_';
const PARTS_STORAGE_PREFIX = 'session_input_parts_';

const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform);

export default function InputBox({ onSend, onEnqueue, onSteer, onStop, disabled: disabledProp, sending, isWorking, modes = [], currentModeId, onSetMode, status = '', availableModels = [], currentModelId, onSetModel, sessionId, availableCommands = [], configOptions = [], onSetConfigOption, configOptionError, capabilities, locked = false, lockedReason, hideSend = false }: InputBoxProps) {
  const disabled = disabledProp || locked;
  const lockNotice = locked ? (lockedReason ?? '终端接管中，返回 Chat 后可继续对话') : null;
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const inputRef = useRef('');
  const [input, setInput] = useState(() => {
    if (sessionId) {
      return localStorage.getItem(STORAGE_PREFIX + sessionId) || '';
    }
    return '';
  });
  const [showSuggest, setShowSuggest] = useState(false);
  const [commandQuery, setCommandQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);

  const textareaRef = useState<HTMLTextAreaElement | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** 语音写入后待恢复的光标位置（受控 textarea 渲染完成后再 setSelectionRange） */
  const pendingCaretRef = useRef<number | null>(null);

  // ---- 提示词片段区（#461，裁决 6）：prompt-composer store 单一来源 ----
  const composer = usePromptComposer(sessionId ?? 'standalone');
  const composerParts = composer.parts;
  const imageBlocked = capabilities?.isBlocked('prompt.image') ?? false;

  // 外部回填（回滚代码与对话）：一次性消费 refill 载荷，写入输入框并保留既有草稿持久化口径
  const refill = composer.refill;
  const clearRefill = composer.clearRefill;
  const textareaElement = textareaRef[0];

  // ---- 语音输入（#728 / 8b）：能力探测 + 流式转写写回受控输入框 ----
  const dictation = useDictation({
    value: input,
    getCaret: () => textareaRef[0]?.selectionStart ?? inputRef.current.length,
    getElement: () => textareaRef[0],
    onValueChange: (next, caret) => {
      inputRef.current = next;
      setInput(next);
      pendingCaretRef.current = caret;
    },
    sessionId,
    disabled,
  });

  useEffect(() => {
    if (!refill) return;
    inputRef.current = refill.text;
    setInput(refill.text);
    // 长提示词回填后自动增高并聚焦（textarea 仍非受控，保持 IME/草稿口径）
    if (textareaElement) {
      textareaElement.style.height = 'auto';
      textareaElement.style.height = `${textareaElement.scrollHeight}px`;
      textareaElement.focus();
    }
    clearRefill();
  }, [refill, clearRefill, textareaElement]);

  // 供异步提交回包时判断「提交后是否已有新草稿」（同步更新，避免 setState 滞后）
  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  // 片段草稿：>2MB 不持久化（裁决 6）；挂载时恢复
  useEffect(() => {
    if (!sessionId) return;
    try {
      const raw = localStorage.getItem(PARTS_STORAGE_PREFIX + sessionId);
      const restored = deserializeDraft(raw);
      if (restored.length > 0 && composerParts.length === 0) {
        for (const part of restored) composer.appendPart(part as ComposerPart);
      }
    } catch { /* 忽略损坏草稿 */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (!sessionId) return;
    const serialized = serializeDraft(composerParts);
    if (serialized === null) {
      localStorage.removeItem(PARTS_STORAGE_PREFIX + sessionId);
      return;
    }
    if (composerParts.length > 0) {
      localStorage.setItem(PARTS_STORAGE_PREFIX + sessionId, serialized);
    } else {
      localStorage.removeItem(PARTS_STORAGE_PREFIX + sessionId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [composerParts, sessionId]);

  /** 图片添加（粘贴 / 文件选择）：单图 ≤5MB、合计 ≤10MB（裁决 8） */
  const addImageFiles = useCallback((files: FileList | File[]) => {
    if (disabled) return;
    const list = Array.from(files).filter((file) => file.type.startsWith('image/'));
    for (const file of list) {
      if (file.size > MAX_IMAGE_BYTES) {
        toast.error(`图片 ${file.name} 超过 5MB 上限`);
        continue;
      }
      const reader = new FileReader();
      reader.onload = () => {
        const data = stripDataPrefix(String(reader.result ?? ''));
        const next = [...composerParts, { id: nextPartId('img'), type: 'image' as const, data, mimeType: file.type, name: file.name }];
        const sizeCheck = checkPartSizes(next as PromptPart[]);
        if (!sizeCheck.ok) {
          toast.error(sizeCheck.reason === 'image-too-large' ? `图片 ${file.name} 超过 5MB 上限` : '片段合计超过 10MB 上限');
          return;
        }
        composer.appendPart({ id: next[next.length - 1].id, type: 'image', data, mimeType: file.type, name: file.name });
      };
      reader.readAsDataURL(file);
    }
  }, [composer, composerParts, disabled]);

  const filteredCommands = availableCommands.filter((cmd) => fuzzyMatch(commandQuery, cmd.name));

  const getCommandTrigger = useCallback((value: string) => {
    if (!value.startsWith('/')) return null;
    
    const spaceIndex = value.indexOf(' ');
    const newlineIndex = value.indexOf('\n');
    const endIndex = Math.min(
      spaceIndex === -1 ? Infinity : spaceIndex,
      newlineIndex === -1 ? Infinity : newlineIndex
    );
    
    if (endIndex === 1) return null;
    
    return value.slice(1, endIndex === Infinity ? undefined : endIndex);
  }, []);

  useEffect(() => {
    if (!sessionId) return;
    if (input) {
      localStorage.setItem(STORAGE_PREFIX + sessionId, input);
    } else {
      localStorage.removeItem(STORAGE_PREFIX + sessionId);
    }
  }, [input, sessionId]);

  const updateCommandSuggest = useCallback((value: string) => {
    const query = getCommandTrigger(value);
    if (query !== null && availableCommands.length > 0) {
      setCommandQuery(query);
      setShowSuggest(true);
      setSelectedIndex(0);
    } else {
      setShowSuggest(false);
      setCommandQuery('');
    }
  }, [getCommandTrigger, availableCommands]);

  const autoGrow = (el: HTMLTextAreaElement | null) => {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  };

  // 语音转写写回后恢复光标并自适应高度（受控渲染完成再设置 selection）
  useEffect(() => {
    const el = textareaRef[0];
    if (!el) return;
    if (pendingCaretRef.current !== null) {
      const caret = pendingCaretRef.current;
      pendingCaretRef.current = null;
      el.focus();
      el.setSelectionRange(caret, caret);
    }
    autoGrow(el);
    // autoGrow 为纯 DOM 操作，无稳定依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input]);

  const working = Boolean(isWorking);
  const hasContent = composerParts.length > 0 || input.trim() !== '';

  const submit = async (mode: 'send' | 'enqueue' | 'steer') => {
    // sending 且状态尚未推进到 running：等待首个回包，避免空闲窗口重复直发；
    // submittingRef 封堵连点 / 连按快捷键导致的重复入队或重复纠偏（P3 返工）
    if (disabled || (sending && !working) || submittingRef.current) return;
    // 发送组装（裁决 6）：[...parts, ...(trim(input) ? [textPart] : [])]；能力门控降级图片（裁决 14）
    const composed = composerParts.map((part): PromptPart => {
      if (part.type === 'image' && imageBlocked) {
        return { id: part.id, type: 'text', text: `[图片 ${part.name ?? ''}]`.trim() };
      }
      return part as PromptPart;
    });
    const sendParts = buildSendParts(composed, input);
    if (sendParts.length === 0) return;
    const handler = mode === 'enqueue' ? onEnqueue : mode === 'steer' ? onSteer : onSend;
    if (!handler) return;
    // 发送/入队/纠偏都会清空输入框：先停止并重置语音区间，避免下一次识别结果写入空框
    if (dictation.status !== 'idle') dictation.reset();
    // 提交快照：仅清理/回填本次提交的内容，保留 pending 期间新输入的草稿与附件（P1 返工）
    const submittedInput = input;
    const submittedParts = composerParts.map((part) => ({ ...part }));
    const submittedIds = submittedParts.map((part) => part.id);
    const restoreSubmitted = () => {
      // 用户已输入新内容 / 新加片段时不回填，避免覆盖更新草稿
      if (inputRef.current !== '' || composer.getSnapshot().parts.length > 0) return;
      setInput(submittedInput);
      for (const part of submittedParts) composer.appendPart(part);
    };
    submittingRef.current = true;
    setSubmitting(true);
    // 提交即清空本次内容（空闲态同步清空零回归）；失败时再按需回填
    inputRef.current = '';
    setInput('');
    setShowSuggest(false);
    composer.removeParts(submittedIds);
    try {
      const result: unknown = handler(sendParts);
      if (result instanceof Promise) {
        const resolved = await result;
        if (resolved === false) restoreSubmitted();
      } else if (result === false) {
        restoreSubmitted();
      }
    } catch (err) {
      restoreSubmitted();
      throw err;
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    // Cmd/Ctrl+Enter 主提交语义随会话状态迁移（D7）：空闲=发送、运行中=加入队列
    void submit(working && onEnqueue ? 'enqueue' : 'send');
  };

  const handleSteer = () => {
    void submit('steer');
  };

  const handleStop = () => {
    if (disabled) return;
    onStop?.();
  };

  const handleCommandSelect = (command: Command) => {
    if (disabled) return;
    setInput(`/${command.name} `);
    setShowSuggest(false);
    setCommandQuery('');
    textareaRef[0]?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (showSuggest && filteredCommands.length > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.min(prev + 1, filteredCommands.length - 1));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSelectedIndex((prev) => Math.max(prev - 1, 0));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        handleCommandSelect(filteredCommands[selectedIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setShowSuggest(false);
        return;
      }
    }

    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      // 运行中：Cmd/Ctrl+Shift+Enter = 立即纠偏；Cmd/Ctrl+Enter = 加入队列（D7）
      if (working && e.shiftKey && onSteer) {
        void submit('steer');
        return;
      }
      handleSubmit(e);
    }
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    if (locked || disabled) return;
    const value = e.target.value;
    dictation.handleManualChange(inputRef.current, value, e.target.selectionStart ?? value.length);
    inputRef.current = value;
    setInput(value);
    autoGrow(e.target);
    updateCommandSuggest(value);
  };

  return (
    <div ref={containerRef} className="relative px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:px-4 sm:pb-4" data-testid="input-box">
      {/* 一体化浮岛（规范 §6-C）：模式/模型/配置/附件/片段全部收进输入卡片 */}
      <form
        onSubmit={handleSubmit}
        data-testid="input-island"
        className="mx-auto flex w-full max-w-[780px] flex-col gap-2 rounded-2xl border border-border bg-card p-3 shadow-lg focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-ring/20"
      >
        {lockNotice && (
          <div
            role="status"
            data-testid="input-locked-notice"
            className="min-w-0 rounded-md border border-warning/30 bg-warning/10 px-2.5 py-1.5 text-xs text-warning-text wrap-anywhere"
          >
            {lockNotice}
          </div>
        )}
        {onSetConfigOption && (
          <ConfigOptionsPanel
            configOptions={configOptions}
            status={status}
            onSetConfigOption={onSetConfigOption}
            booleanBlocked={capabilities?.isBlocked('config.boolean') ?? false}
            disabled={disabled}
            configOptionError={configOptionError}
          />
        )}
        {dictation.status !== 'idle' && (
          <DictationStatusBar
            status={dictation.status}
            onStop={dictation.stop}
            onCancel={dictation.cancel}
          />
        )}
        {/* 提示词片段区（文本片段首行摘要 + 来源徽标；图片缩略 + 名称；逐行删除） */}
        {composerParts.length > 0 && (
          <div className="space-y-1" data-testid="prompt-parts">
            {composerParts.map((part) => (
              <div
                key={part.id}
                className="flex items-center gap-2 rounded-md bg-muted/60 px-2 py-1 text-xs"
                data-testid="prompt-part"
                data-part-type={part.type}
              >
                {part.type === 'image' ? (
                  <>
                    {part.data && (
                      <img
                        src={`data:${part.mimeType ?? 'image/png'};base64,${part.data}`}
                        alt={part.name ?? 'image'}
                        className="h-8 w-8 rounded-sm object-cover"
                        data-testid="prompt-part-image"
                      />
                    )}
                    <span className="min-w-0 truncate">{part.name ?? '图片'}</span>
                  </>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 truncate">
                      {(part.text ?? '').split('\n')[0].slice(0, 80)}
                    </span>
                    {part.origin && (
                      <span className="shrink-0 rounded-sm bg-muted px-1 text-xs text-muted-foreground" data-testid="prompt-part-origin">
                        批注
                      </span>
                    )}
                  </>
                )}
                <button
                  type="button"
                  className="shrink-0 text-muted-foreground hover:text-destructive-text disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={disabled}
                  onClick={() => {
                    if (!disabled) composer.removePart(part.id);
                  }}
                  data-testid="prompt-part-remove"
                >
                  删除
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="relative">
          <textarea
            ref={(el) => {
              textareaRef[1](el);
              if (el) autoGrow(el);
            }}
            value={input}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            onPaste={(event) => {
              if (disabled || imageBlocked) return;
              const files = event.clipboardData?.files;
              if (files && files.length > 0) {
                event.preventDefault();
                addImageFiles(files);
              }
            }}
            disabled={disabled}
            placeholder={
              locked
                ? lockNotice ?? '终端接管中，返回 Chat 后可继续对话'
                : disabled
                ? '会话未激活，暂不可发送'
                : isWorking
                  ? `输入消息，${IS_MAC ? '⌘' : 'Ctrl'} + Enter 加入队列`
                  : sending
                    ? 'Agent 正在处理…'
                    : `输入消息，${IS_MAC ? '⌘' : 'Ctrl'} + Enter 发送`
            }
            className="w-full resize-none border-0 bg-transparent px-1 py-1 text-sm leading-relaxed outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:text-muted-foreground"
            style={{ maxHeight: '10rem', overflowY: 'auto' }}
            rows={1}
          />
          {showSuggest && filteredCommands.length > 0 && (
            <CommandSuggest
              commands={availableCommands}
              query={commandQuery}
              position={{ top: 8, left: 0 }}
              onSelect={handleCommandSelect}
              onClose={() => setShowSuggest(false)}
              selectedIndex={selectedIndex}
              onSelectedIndexChange={setSelectedIndex}
            />
          )}
        </div>
        {/* 底栏：模式 / 模型 / 附件 / 中文主按钮 */}
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2" data-testid="input-island-footer">
          {onSetMode && (
            <ModeSwitcher
              currentModeId={currentModeId}
              modes={modes}
              status={status}
              onSetMode={onSetMode}
              disabled={isWorking || disabled}
              blocked={capabilities?.isBlocked('config.mode') ?? false}
              blockedReason={capabilities?.detail('config.mode')}
            />
          )}
          {onSetModel && (
            <ModelSwitcher
              currentModelId={currentModelId}
              availableModels={availableModels}
              status={status}
              onSetModel={onSetModel}
              disabled={isWorking || disabled}
              blocked={capabilities?.isBlocked('config.model') ?? false}
              blockedReason={capabilities?.detail('config.model')}
            />
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {dictation.supported && (
              <button
                type="button"
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                title="语音输入"
                aria-label="语音输入"
                data-testid="dictation-start"
                disabled={disabled || dictation.status !== 'idle'}
                onClick={() => dictation.start()}
              >
                <Mic className="size-4" aria-hidden="true" />
              </button>
            )}
            {!imageBlocked && (
              <>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  disabled={disabled}
                  data-testid="prompt-image-input"
                  onChange={(event) => {
                    if (event.target.files) addImageFiles(event.target.files);
                    event.target.value = '';
                  }}
                />
                <button
                  type="button"
                  className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                  title="添加图片"
                  aria-label="添加图片"
                  disabled={disabled}
                  onClick={() => {
                    if (!disabled) fileInputRef.current?.click();
                  }}
                  data-testid="prompt-image-add"
                >
                  <ImagePlus className="size-4" aria-hidden="true" />
                </button>
              </>
            )}
            {availableCommands.length > 0 && (
              <button
                type="button"
                className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                title="斜杠命令"
                aria-label="斜杠命令"
                data-testid="prompt-slash-trigger"
                disabled={disabled}
                onClick={() => {
                  if (disabled) return;
                  const next = input.startsWith('/') ? input : `/${input}`;
                  setInput(next);
                  updateCommandSuggest(next);
                  textareaRef[0]?.focus();
                }}
              >
                <Slash className="size-3.5" aria-hidden="true" />
              </button>
            )}
            <span className="hidden px-1 text-xs text-muted-foreground sm:inline">
              {IS_MAC ? '⌘↵' : 'Ctrl+↵'}
            </span>
            {(working) ? (
              <>
                {onSteer && (
                  <button
                    type="button"
                    onClick={handleSteer}
                    data-testid="input-steer"
                    disabled={disabled || submitting || !hasContent}
                    title={`立即纠偏（${IS_MAC ? '⌘' : 'Ctrl'}+Shift+Enter）`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:opacity-50"
                  >
                    <Zap className="size-3.5" aria-hidden="true" />
                    <span>立即纠偏</span>
                  </button>
                )}
                {onEnqueue ? (
                  <button
                    type="submit"
                    data-testid="input-enqueue"
                    disabled={disabled || submitting || !hasContent}
                    className={`inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground ${hideSend ? 'hidden' : ''}`}
                  >
                    <span>加入队列</span>
                    <ListPlus className="size-3.5" aria-hidden="true" />
                  </button>
                ) : (
                  <button
                    type="submit"
                    data-testid="input-send"
                    disabled={disabled || submitting || !hasContent}
                    className={`inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground ${hideSend ? 'hidden' : ''}`}
                  >
                    <span>发送</span>
                    <Send className="size-3.5" aria-hidden="true" />
                  </button>
                )}
                {onStop && (
                  <button
                    type="button"
                    onClick={handleStop}
                    data-testid="input-stop"
                    disabled={disabled}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground transition-colors hover:bg-destructive/90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Square className="size-3 fill-current" aria-hidden="true" />
                    <span>停止</span>
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  type="submit"
                  data-testid="input-send"
                  disabled={disabled || sending || submitting || !hasContent}
                  className={`inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground ${hideSend ? 'hidden' : ''}`}
                >
                  <span>发送</span>
                  <Send className="size-3.5" aria-hidden="true" />
                </button>
                {sending && onStop && (
                  <button
                    type="button"
                    onClick={handleStop}
                    data-testid="input-stop"
                    disabled={disabled}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground transition-colors hover:bg-destructive/90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Square className="size-3 fill-current" aria-hidden="true" />
                    <span>停止</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </form>
    </div>
  );
}
