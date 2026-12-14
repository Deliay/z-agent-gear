import { useEffect, useRef, useState } from 'react';
import type {
  WorkgroupMemberData,
  WorkgroupMemberModeOptionData,
  WorkgroupMemberModelOptionData,
} from '@/graphql/workgroup';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  MODEL_SWITCH_STEPS,
  MODEL_SWITCH_STEP_LABELS,
  type ModelSwitchStep,
  type ModelSwitchStepState,
  type WorkgroupModelSwitchInput,
  extractWorkgroupError,
  initialSwitchStep,
  modelSwitchStepStates,
  parseAvailableModes,
  parseAvailableModels,
  switchFailureStage,
} from '@/lib/workgroup-model-switch';

const PROMPT_MAX_LENGTH = 500;

const STEP_STATE_CLASSES: Record<ModelSwitchStepState, string> = {
  done: 'bg-success/15 text-success-text',
  active: 'bg-primary/15 text-primary',
  pending: 'bg-muted text-muted-foreground',
  failed: 'bg-destructive/15 text-destructive-text',
};

export interface WorkgroupSwitchModelDialogProps {
  open: boolean;
  /** 目标成员；关闭时可为 null */
  member: WorkgroupMemberData | null;
  onOpenChange: (open: boolean) => void;
  /**
   * 提交更换：服务端原子完成「停止 → 切换 → 续跑」。
   * 失败时抛出错误，弹窗就地展示服务端文案与失败步骤且不关闭。
   */
  onConfirm: (input: WorkgroupModelSwitchInput) => Promise<void>;
}

function modelOptionName(
  options: WorkgroupMemberModelOptionData[],
  modelId: string | null,
): string {
  if (!modelId) return '默认模型';
  const option = options.find((item) => item.id === modelId);
  return option?.name ?? modelId;
}

function modeOptionName(
  options: WorkgroupMemberModeOptionData[],
  modeId: string | null,
): string {
  if (!modeId) return '默认模式';
  const option = options.find((item) => item.id === modeId);
  return option?.name ?? modeId;
}

/**
 * 工作组成员运行期更换模型弹窗（#762 / PRD 功能点 1 / 2 / 4）。
 *
 * - 模型：当前 Harness 可选清单，默认选中当前生效模型（不在清单内时不预选）；清单为空时禁用提交；
 * - 模式：清单为空不渲染模式区；未选择 = 保持当前模式；
 * - 续跑指令：可选、单行化、≤500 字，留空使用服务端默认文案；
 * - 三阶段进度：起始步骤由成员运行态决定，失败步骤由 `extensions.code` 映射；
 * - 失败按 `extensions.details` 就地刷新权威清单（失效选中清空，需用户重新选择）；
 * - 提交互斥（重复点击只提交一次），失败就地展示且弹窗保留供重试。
 */
export default function WorkgroupSwitchModelDialog({
  open,
  member,
  onOpenChange,
  onConfirm,
}: WorkgroupSwitchModelDialogProps) {
  const [selectedModelId, setSelectedModelId] = useState('');
  const [selectedModeId, setSelectedModeId] = useState('');
  const [modelOptions, setModelOptions] = useState<WorkgroupMemberModelOptionData[]>([]);
  const [modeOptions, setModeOptions] = useState<WorkgroupMemberModeOptionData[]>([]);
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failedStep, setFailedStep] = useState<ModelSwitchStep | null>(null);
  /** 权威清单因 extensions.details 就地刷新（仅用于提示，不自动提交） */
  const [optionsRefreshed, setOptionsRefreshed] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  /** 已为哪个成员初始化过草稿：轮询刷新（member 对象重建）不得重置用户输入 */
  const initializedMemberRef = useRef<string | null>(null);

  const currentModelId = member?.effectiveModelId ?? null;
  const currentModeId = member?.effectiveModeId ?? null;
  // 首帧（effect 尚未执行）回退成员快照，避免弹窗打开瞬间闪现「无清单」空态
  const visibleModelOptions =
    modelOptions.length > 0 ? modelOptions : (member?.availableModels ?? []);
  const visibleModeOptions =
    modeOptions.length > 0 ? modeOptions : (member?.availableModes ?? []);

  // 每次打开（或切换成员）重置草稿、错误与候选清单：默认选中当前生效模型；
  // 依赖里带上模型清单只是为了「首次拿到清单后补选中」，同一成员轮询刷新不重置草稿。
  useEffect(() => {
    if (!open) {
      initializedMemberRef.current = null;
      return;
    }
    const memberKey = member?.id ?? null;
    if (initializedMemberRef.current === memberKey) return;
    initializedMemberRef.current = memberKey;
    const available = member?.availableModels ?? [];
    const effective = member?.effectiveModelId ?? '';
    // 当前生效模型不在权威清单内时不预选，避免把「清单第一项」当成当前模型误提交
    const initialModelId = available.some((item) => item.id === effective) ? effective : '';
    setModelOptions(available);
    setModeOptions(member?.availableModes ?? []);
    setSelectedModelId(initialModelId);
    setSelectedModeId('');
    setPrompt('');
    setError(null);
    setFailedStep(null);
    setOptionsRefreshed(false);
    setCompleted(false);
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, member?.id, member?.effectiveModelId, member?.availableModels, member?.availableModes]);

  const hasModels = visibleModelOptions.length > 0;
  const hasModes = visibleModeOptions.length > 0;
  const modeChanged = Boolean(selectedModeId) && selectedModeId !== (currentModeId ?? '');
  const isNoChange = selectedModelId === (currentModelId ?? '') && !modeChanged;
  const currentModelMissing =
    Boolean(currentModelId) &&
    hasModels &&
    !visibleModelOptions.some((item) => item.id === currentModelId);
  const canSubmit = !submitting && hasModels && Boolean(selectedModelId) && !isNoChange;

  const initialStep = initialSwitchStep(member?.sessionStatus);
  const stepStates = modelSwitchStepStates(initialStep, failedStep, completed);

  /** 改选目标时清掉上一次的失败文案与失败步骤（避免与实际选择不符） */
  const clearFailure = () => {
    setError(null);
    setFailedStep(null);
    setCompleted(false);
  };

  const handleSelectModel = (modelId: string) => {
    setSelectedModelId(modelId);
    clearFailure();
  };

  const handleSelectMode = (modeId: string) => {
    setSelectedModeId(modeId);
    clearFailure();
  };

  const handleSubmit = async () => {
    if (submittingRef.current || !canSubmit) return;
    submittingRef.current = true;
    setSubmitting(true);
    clearFailure();
    try {
      await onConfirm({
        modelId: selectedModelId,
        modeId: selectedModeId || undefined,
        continuePrompt: prompt.trim() ? prompt.trim() : undefined,
      });
      // 成功：三步全部完成，随后关闭弹窗并由父级刷新成员行
      setCompleted(true);
      onOpenChange(false);
    } catch (err) {
      const info = extractWorkgroupError(err);
      setError(info.message);
      setFailedStep(switchFailureStage(info.code));

      // 权威清单失败：按 details 就地刷新候选清单；失效选中清空，需用户重新选择（不自动提交）
      const nextModels = parseAvailableModels(info.details);
      const nextModes = parseAvailableModes(info.details);
      if (nextModels) {
        setModelOptions(nextModels);
        setOptionsRefreshed(true);
        setSelectedModelId((previous) =>
          nextModels.some((item) => item.id === previous) ? previous : '',
        );
      }
      if (nextModes) {
        setModeOptions(nextModes);
        setOptionsRefreshed(true);
        setSelectedModeId((previous) =>
          previous && nextModes.some((item) => item.id === previous) ? previous : '',
        );
      }
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  const slug = member?.slug ?? '';
  const subject = member?.subject?.trim() || slug;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="workgroup-switch-model-dialog"
        className="grid-cols-1 sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle>更换模型</DialogTitle>
          <DialogDescription className="break-words">
            为「{subject}」（@{slug}）更换模型并继续当前任务。
          </DialogDescription>
        </DialogHeader>

        <p
          data-testid="workgroup-switch-model-current"
          className="min-w-0 break-words rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
        >
          当前生效：
          <span className="text-foreground">{modelOptionName(visibleModelOptions, currentModelId)}</span>
          {' · '}
          <span className="text-foreground">{modeOptionName(visibleModeOptions, currentModeId)}</span>
        </p>

        <div className="min-w-0 space-y-1.5">
          <Label>目标模型</Label>
          {hasModels ? (
            <div
              role="radiogroup"
              aria-label="目标模型"
              className="grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto"
            >
              {visibleModelOptions.map((option) => {
                const checked = option.id === selectedModelId;
                return (
                  <label
                    key={option.id}
                    className={cn(
                      'flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors',
                      checked
                        ? 'border-primary bg-primary/5'
                        : 'border-border bg-card hover:bg-accent/40',
                      submitting && 'cursor-not-allowed opacity-60',
                    )}
                  >
                    <input
                      type="radio"
                      name="workgroup-switch-model"
                      value={option.id}
                      data-testid={`workgroup-switch-model-option-${option.id}`}
                      className="size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      checked={checked}
                      disabled={submitting}
                      onChange={() => handleSelectModel(option.id)}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">
                        {option.name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {option.provider ?? '未知提供方'}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <p
              data-testid="workgroup-switch-model-empty"
              className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
            >
              暂未获得可选模型清单，请稍后重试（可关闭弹窗后重新打开以刷新清单），或到会话页确认 Harness 状态。
            </p>
          )}
          {currentModelMissing && (
            <p
              data-testid="workgroup-switch-model-stale-selection"
              className="text-xs text-warning-text"
            >
              当前模型不在清单内，请重新选择目标模型。
            </p>
          )}
        </div>

        {hasModes && (
          <div className="space-y-1.5">
            <Label htmlFor="workgroup-switch-model-mode">模式（可选）</Label>
            <select
              id="workgroup-switch-model-mode"
              data-testid="workgroup-switch-model-mode"
              value={selectedModeId}
              onChange={(event) => handleSelectMode(event.target.value)}
              disabled={submitting}
              className="h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm text-foreground transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="">
                保持当前模式（{modeOptionName(visibleModeOptions, currentModeId)}）
              </option>
              {visibleModeOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="workgroup-switch-model-prompt">续跑指令（可选）</Label>
          <Textarea
            id="workgroup-switch-model-prompt"
            data-testid="workgroup-switch-model-prompt"
            value={prompt}
            maxLength={PROMPT_MAX_LENGTH}
            rows={2}
            placeholder="例如：重点先把测试补齐，再继续原任务"
            onChange={(event) => {
              // 单行化：换行替换为空格，避免注入多行系统消息
              setPrompt(event.target.value.replace(/[\r\n]+/g, ' ').slice(0, PROMPT_MAX_LENGTH));
            }}
            disabled={submitting}
          />
          <p className="text-xs text-muted-foreground">
            最多 {PROMPT_MAX_LENGTH} 字，留空使用默认续跑提示。
          </p>
        </div>

        <div className="space-y-1.5">
          <Label>进度</Label>
          <ol
            data-testid="workgroup-switch-model-progress"
            aria-label="更换模型进度"
            aria-live="polite"
            className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs"
          >
            {MODEL_SWITCH_STEPS.map((step) => (
              <li
                key={step}
                data-testid={`workgroup-switch-model-step-${step}`}
                data-state={stepStates[step]}
                aria-current={stepStates[step] === 'active' ? 'step' : undefined}
                className={cn(
                  'min-w-0 rounded-full px-2 py-0.5 font-medium',
                  STEP_STATE_CLASSES[stepStates[step]],
                )}
              >
                {MODEL_SWITCH_STEP_LABELS[step]}
              </li>
            ))}
          </ol>
        </div>

        {hasModels && isNoChange && (
          <p data-testid="workgroup-switch-model-noop" className="text-xs text-muted-foreground">
            与当前模型相同，请选择其它模型或模式。
          </p>
        )}

        {optionsRefreshed && (
          <p
            data-testid="workgroup-switch-model-refreshed"
            className="text-xs text-muted-foreground"
          >
            已按服务端返回的最新清单刷新候选项，请重新选择目标模型或模式。
          </p>
        )}

        <p className="break-words text-xs text-muted-foreground">
          仅支持在同一 Harness 内更换模型；需要更换 Harness 时请重建角色。
        </p>

        {error && (
          <p
            role="alert"
            data-testid="workgroup-switch-model-error"
            className="break-words rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          >
            {error}
          </p>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={submitting}
          >
            取消
          </Button>
          <Button
            type="button"
            data-testid="workgroup-switch-model-submit"
            aria-busy={submitting}
            disabled={!canSubmit}
            onClick={() => void handleSubmit()}
          >
            {submitting ? '更换中…' : '更换并继续'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
