import { useEffect, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import type { WorkgroupMemberData } from '@/graphql/workgroup';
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

function modelOptionName(member: WorkgroupMemberData | null, modelId: string | null): string {
  if (!modelId) return '默认模型';
  const option = member?.availableModels?.find((item) => item.id === modelId);
  return option?.name ?? modelId;
}

function modeOptionName(member: WorkgroupMemberData | null, modeId: string | null): string {
  if (!modeId) return '默认模式';
  const option = member?.availableModes?.find((item) => item.id === modeId);
  return option?.name ?? modeId;
}

/**
 * 工作组成员运行期更换模型弹窗（#762 / PRD 功能点 1 / 2 / 4）。
 *
 * - 模型：当前 Harness 可选清单，默认选中当前生效模型；清单为空时禁用提交；
 * - 模式：清单为空不渲染模式区；未选择 = 保持当前模式；
 * - 续跑指令：可选、单行化、≤500 字，留空使用服务端默认文案；
 * - 三阶段进度：起始步骤由成员运行态决定，失败步骤由 `extensions.code` 映射；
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
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [failedStep, setFailedStep] = useState<ModelSwitchStep | null>(null);
  const [completed, setCompleted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  /** 已为哪个成员初始化过草稿：轮询刷新（member 对象重建）不得重置用户输入 */
  const initializedMemberRef = useRef<string | null>(null);

  const models = member?.availableModels ?? [];
  const modes = member?.availableModes ?? [];
  const currentModelId = member?.effectiveModelId ?? null;
  const currentModeId = member?.effectiveModeId ?? null;

  // 每次打开（或切换成员）重置草稿、错误与选中项：默认选中当前生效模型；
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
    const initialModelId = available.some((item) => item.id === effective)
      ? effective
      : (available[0]?.id ?? '');
    setSelectedModelId(initialModelId);
    setSelectedModeId('');
    setPrompt('');
    setError(null);
    setFailedStep(null);
    setCompleted(false);
    setSubmitting(false);
    submittingRef.current = false;
  }, [open, member?.id, member?.effectiveModelId, member?.availableModels]);

  const hasModels = models.length > 0;
  const modeChanged = Boolean(selectedModeId) && selectedModeId !== (currentModeId ?? '');
  const isNoChange = selectedModelId === (currentModelId ?? '') && !modeChanged;
  const canSubmit = !submitting && hasModels && Boolean(selectedModelId) && !isNoChange;

  const initialStep = initialSwitchStep(member?.sessionStatus);
  const stepStates = modelSwitchStepStates(initialStep, failedStep, completed);

  const handleSubmit = async () => {
    if (submittingRef.current || !canSubmit) return;
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    setFailedStep(null);
    setCompleted(false);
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
          <span className="text-foreground">
            {modelOptionName(member, currentModelId)}
          </span>
          {' · '}
          <span className="text-foreground">{modeOptionName(member, currentModeId)}</span>
        </p>

        <div className="min-w-0 space-y-1.5">
          <Label>目标模型</Label>
          {hasModels ? (
            <div
              role="radiogroup"
              aria-label="目标模型"
              className="grid max-h-56 grid-cols-1 gap-1.5 overflow-y-auto"
            >
              {models.map((option) => {
                const checked = option.id === selectedModelId;
                return (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={checked}
                    data-testid={`workgroup-switch-model-option-${option.id}`}
                    onClick={() => setSelectedModelId(option.id)}
                    disabled={submitting}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60',
                      checked
                        ? 'border-primary bg-primary/5'
                        : 'border-border bg-card hover:bg-accent/40',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium text-foreground">
                        {option.name}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {option.provider ?? '未知提供方'}
                      </span>
                    </span>
                    {checked && <Check className="size-4 shrink-0 text-primary" />}
                  </button>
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
        </div>

        {modes.length > 0 && (
          <div className="space-y-1.5">
            <Label htmlFor="workgroup-switch-model-mode">模式（可选）</Label>
            <select
              id="workgroup-switch-model-mode"
              data-testid="workgroup-switch-model-mode"
              value={selectedModeId}
              onChange={(event) => setSelectedModeId(event.target.value)}
              disabled={submitting}
              className="h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 text-sm text-foreground transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60"
            >
              <option value="">
                保持当前模式（{modeOptionName(member, currentModeId)}）
              </option>
              {modes.map((option) => (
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

        {isNoChange && (
          <p data-testid="workgroup-switch-model-noop" className="text-xs text-muted-foreground">
            与当前模型相同，请选择其它模型或模式。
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
