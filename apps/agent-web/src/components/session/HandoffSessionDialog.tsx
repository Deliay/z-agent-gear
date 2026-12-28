import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@apollo/client/react';
import { ArrowLeftRight, Loader2 } from 'lucide-react';
import { GET_ACP_CAPABILITIES, GET_ACP_SERVER_OPTIONS } from '../../graphql/queries';
import type {
  AcpCapabilityData,
  GetAcpServerOptionsQuery,
  HandoffContextStrategy,
  HandoffSessionInputData,
} from '../../graphql/types';
import {
  HANDOFF_NOTE_MAX_LENGTH,
  defaultHandoffModeModel,
  selectHandoffTargets,
  validateHandoffNote,
} from '../../lib/handoff-defaults';
import { harnessLabel } from '../../lib/harness-labels';

interface HandoffSessionDialogProps {
  controllerId: string;
  sourceSessionId: string;
  sourceAcpServerType: string;
  sourceModeId?: string | null;
  sourceModelId?: string | null;
  /** 父级提交态（交接到新会话进行中） */
  submitting?: boolean;
  onClose: () => void;
  onHandoff: (input: HandoffSessionInputData) => Promise<void>;
}

const STRATEGY_OPTIONS: Array<{ value: HandoffContextStrategy; label: string; description: string }> = [
  { value: 'SUMMARY', label: '摘要', description: '复用历史压缩摘要并补充增量提炼' },
  { value: 'RECENT_TURNS', label: '最近轮次', description: '仅带入最近若干轮关键对话' },
  { value: 'HYBRID', label: '混合', description: '摘要 + 最近轮次，信息最完整' },
];

export default function HandoffSessionDialog({
  controllerId,
  sourceSessionId,
  sourceAcpServerType,
  sourceModeId,
  sourceModelId,
  submitting,
  onClose,
  onHandoff,
}: HandoffSessionDialogProps) {
  const [selectedTarget, setSelectedTarget] = useState('');
  const [selectedModeId, setSelectedModeId] = useState('');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [strategy, setStrategy] = useState<HandoffContextStrategy>('HYBRID');
  const [includeGitDiff, setIncludeGitDiff] = useState(true);
  const [customNote, setCustomNote] = useState('');
  const [noteError, setNoteError] = useState<string | null>(null);
  const [localSubmitting, setLocalSubmitting] = useState(false);
  const submitLockRef = useRef(false);

  const {
    data: capabilitiesData,
    loading: capabilitiesLoading,
    refetch: refetchCapabilities,
  } = useQuery<{ acpCapabilities: AcpCapabilityData[] }>(GET_ACP_CAPABILITIES, {
    variables: { controllerId },
    skip: !controllerId,
  });

  const { targets, defaultTarget } = useMemo(
    () => selectHandoffTargets(capabilitiesData?.acpCapabilities, sourceAcpServerType),
    [capabilitiesData, sourceAcpServerType],
  );

  const { data: optionsData, loading: optionsLoading } = useQuery<GetAcpServerOptionsQuery>(
    GET_ACP_SERVER_OPTIONS,
    {
      variables: { controllerId, acpServerType: selectedTarget },
      skip: !controllerId || !selectedTarget,
    },
  );

  const modes = optionsData?.acpServerOptions?.modes ?? [];
  const models = optionsData?.acpServerOptions?.models ?? [];
  const busy = Boolean(submitting || localSubmitting);

  // 目标列表变化时校正选中项：过期目标回退默认项，首次加载自动选中。
  useEffect(() => {
    if (capabilitiesData === undefined) return;
    if (!selectedTarget) {
      if (defaultTarget) setSelectedTarget(defaultTarget);
      return;
    }
    if (!targets.some((item) => item.type === selectedTarget)) {
      setSelectedTarget(defaultTarget ?? '');
    }
  }, [capabilitiesData, defaultTarget, selectedTarget, targets]);

  // Mode/Model 缺省只在目标切换时重置：同 Harness 继承源会话当前值，跨 Harness 用目标默认。
  useEffect(() => {
    if (!selectedTarget) return;
    const defaults = defaultHandoffModeModel(
      selectedTarget,
      sourceAcpServerType,
      sourceModeId,
      sourceModelId,
    );
    setSelectedModeId(defaults.modeId);
    setSelectedModelId(defaults.modelId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTarget]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || busy) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);

  const handleNoteChange = (value: string) => {
    setCustomNote(value);
    setNoteError(value.length > HANDOFF_NOTE_MAX_LENGTH ? validateHandoffNote(value) : null);
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || submitLockRef.current || !selectedTarget) return;
    const validation = validateHandoffNote(customNote);
    if (validation) {
      setNoteError(validation);
      return;
    }
    submitLockRef.current = true;
    setLocalSubmitting(true);
    try {
      await onHandoff({
        sourceSessionId,
        targetAcpServerType: selectedTarget,
        targetModeId: selectedModeId || undefined,
        targetModelId: selectedModelId || undefined,
        strategy,
        includeGitDiff,
        customNote: customNote.trim() || undefined,
      });
      onClose();
    } catch {
      // 父级统一 Toast；目标不可用时刷新可选项，避免继续提交过期目标。
      void refetchCapabilities();
    } finally {
      submitLockRef.current = false;
      setLocalSubmitting(false);
    }
  };

  const emptyTargets = !capabilitiesLoading && targets.length === 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="交接到其他 Agent"
      data-testid="handoff-dialog"
      className="fixed inset-0 z-50 bg-overlay/50"
    >
      <div className="app-overlay-frame pointer-events-none z-50 items-center justify-center">
      <div className="pointer-events-auto max-h-app-viewport-inset w-full max-w-lg overflow-y-auto rounded-lg bg-card p-6 shadow-xl">
        <div className="mb-4 flex items-start gap-2">
          <span className="mt-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <ArrowLeftRight className="size-4" aria-hidden />
          </span>
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-foreground">交接到其他 Agent</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              在同一租户工作区拉起目标 Agent 的新会话，并自动带入当前任务上下文。
            </p>
          </div>
        </div>

        <form onSubmit={handleSubmit}>
          <div className="mb-4">
            <label htmlFor="handoff-target" className="mb-2 block text-sm font-medium text-card-foreground">
              目标 Agent
            </label>
            {capabilitiesLoading ? (
              <p className="text-sm text-muted-foreground">检测可用 Agent 中...</p>
            ) : emptyTargets ? (
              <p className="rounded-md border border-dashed border-border p-3 text-sm text-muted-foreground">
                当前控制器没有可用的 Agent，暂无法交接。
              </p>
            ) : (
              <select
                id="handoff-target"
                data-testid="handoff-target"
                value={selectedTarget}
                onChange={(event) => setSelectedTarget(event.target.value)}
                disabled={busy}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                required
              >
                {targets.map((target) => (
                  <option key={target.type} value={target.type}>
                    {harnessLabel(target.type)}
                    {target.type === sourceAcpServerType ? '（当前 Agent）' : ''}
                    {target.version ? ` · v${target.version}` : ''}
                  </option>
                ))}
              </select>
            )}
          </div>

          {selectedTarget && (
            <div className="mb-4 rounded-md border border-border p-3">
              <div className="mb-2 text-sm font-medium text-card-foreground">模式与模型（可选）</div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="handoff-mode" className="mb-1 block text-xs text-muted-foreground">
                    模式
                  </label>
                  <select
                    id="handoff-mode"
                    data-testid="handoff-mode"
                    value={selectedModeId}
                    onChange={(event) => setSelectedModeId(event.target.value)}
                    disabled={busy || optionsLoading}
                    className="w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                  >
                    <option value="">默认</option>
                    {selectedModeId && !modes.some((mode) => mode.id === selectedModeId) && (
                      <option value={selectedModeId}>{selectedModeId}</option>
                    )}
                    {modes.map((mode) => (
                      <option key={mode.id} value={mode.id}>
                        {mode.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="min-w-0">
                  <label htmlFor="handoff-model" className="mb-1 block text-xs text-muted-foreground">
                    模型
                  </label>
                  <select
                    id="handoff-model"
                    data-testid="handoff-model"
                    value={selectedModelId}
                    onChange={(event) => setSelectedModelId(event.target.value)}
                    disabled={busy || optionsLoading}
                    className="w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
                  >
                    <option value="">默认</option>
                    {selectedModelId && !models.some((model) => model.id === selectedModelId) && (
                      <option value={selectedModelId}>{selectedModelId}</option>
                    )}
                    {models.map((model) => (
                      <option key={model.id} value={model.id}>
                        {model.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              {optionsLoading && (
                <p className="mt-2 text-xs text-muted-foreground">正在探测可选模式与模型…</p>
              )}
            </div>
          )}

          <fieldset className="mb-4" data-testid="handoff-strategy">
            <legend className="mb-2 block text-sm font-medium text-card-foreground">上下文策略</legend>
            <div className="space-y-2">
              {STRATEGY_OPTIONS.map((option) => (
                <label
                  key={option.value}
                  className="flex cursor-pointer items-start gap-2 rounded-md border border-border p-2 hover:bg-accent/40"
                >
                  <input
                    type="radio"
                    name="handoff-strategy"
                    value={option.value}
                    data-testid={`handoff-strategy-${option.value.toLowerCase()}`}
                    checked={strategy === option.value}
                    onChange={() => setStrategy(option.value)}
                    disabled={busy}
                    className="mt-0.5 size-4 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block text-sm text-foreground">{option.label}</span>
                    <span className="block text-xs text-muted-foreground">{option.description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <label className="mb-4 flex cursor-pointer items-center gap-2">
            <input
              type="checkbox"
              data-testid="handoff-include-git"
              checked={includeGitDiff}
              onChange={(event) => setIncludeGitDiff(event.target.checked)}
              disabled={busy}
              className="size-4 shrink-0"
            />
            <span className="min-w-0 text-sm text-foreground">附带代码变更摘要</span>
          </label>

          <div className="mb-6">
            <div className="mb-2 flex items-center justify-between gap-2">
              <label htmlFor="handoff-note" className="block text-sm font-medium text-card-foreground">
                自定义交接备注（可选）
              </label>
              <span
                data-testid="handoff-note-counter"
                className="shrink-0 text-xs tabular-nums text-muted-foreground"
              >
                {customNote.length} / {HANDOFF_NOTE_MAX_LENGTH.toLocaleString('en-US')}
              </span>
            </div>
            <textarea
              id="handoff-note"
              data-testid="handoff-note"
              value={customNote}
              onChange={(event) => handleNoteChange(event.target.value)}
              rows={4}
              maxLength={HANDOFF_NOTE_MAX_LENGTH}
              disabled={busy}
              placeholder="补充目标 Agent 需要知道的额外指示，例如：优先完成迁移脚本并保留回滚方案"
              className="w-full min-w-0 resize-y rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
            />
            {noteError && (
              <p role="alert" data-testid="handoff-note-error" className="mt-1 text-xs text-destructive-text">
                {noteError}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              data-testid="handoff-cancel"
              onClick={onClose}
              disabled={busy}
              className="rounded-md border border-input bg-background px-4 py-2 text-sm text-card-foreground hover:bg-accent disabled:opacity-50"
            >
              取消
            </button>
            <button
              type="submit"
              data-testid="handoff-submit"
              disabled={busy || !selectedTarget || emptyTargets}
              className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
              {busy ? '交接中...' : '确认交接'}
            </button>
          </div>
        </form>
      </div>
      </div>
    </div>
  );
}
