import { useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { AgentModelInfoData } from '../../graphql/types';
import { ModelSelectDialog } from './ModelSelectDialog';

interface ModelSwitcherProps {
  currentModelId: string | null | undefined;
  availableModels: AgentModelInfoData[];
  status: string;
  onSetModel: (modelId: string) => Promise<void>;
  disabled?: boolean;
  /** 能力门控：仅「有快照 + 明确 unsupported」时为 true */
  blocked?: boolean;
  blockedReason?: string | null;
  /** 模态选择弹窗打开态上报（供输入区交互守卫锁定展开态） */
  onDialogOpenChange?: (open: boolean) => void;
}

export function ModelSwitcher({ currentModelId, availableModels, status, onSetModel, disabled: disabledProp, blocked, blockedReason, onDialogOpenChange }: ModelSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const openRef = useRef(open);
  const onDialogOpenChangeRef = useRef(onDialogOpenChange);

  useEffect(() => {
    onDialogOpenChangeRef.current = onDialogOpenChange;
  });

  useEffect(() => {
    openRef.current = open;
    onDialogOpenChangeRef.current?.(open);
  }, [open]);

  useEffect(
    () => () => {
      if (openRef.current) {
        openRef.current = false;
        onDialogOpenChangeRef.current?.(false);
      }
    },
    [],
  );

  const currentModel = currentModelId
    ? availableModels.find((m) => m.id === currentModelId)
    : null;
  const disabled = disabledProp || blocked || status !== 'idling' || availableModels.length === 0;
  const title = blocked
    ? (blockedReason || '当前 Agent 不支持模型切换')
    : availableModels.length === 0
      ? '暂无可用模型'
      : '切换模型';

  const handleSelect = async (modelId: string) => {
    setLoading(true);
    setOpen(false);
    try {
      await onSetModel(modelId);
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        disabled={disabled || loading}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:bg-muted/30 disabled:text-muted-foreground md:min-h-0 md:min-w-0"
        title={title}
      >
        <span
          aria-hidden="true"
          className={`size-1.5 shrink-0 rounded-full ${disabled ? 'bg-muted-foreground' : 'bg-success'}`}
        />
        <span>{loading ? '切换中...' : (currentModel?.name || '模型')}</span>
        <ChevronDown className="size-3 text-muted-foreground" aria-hidden="true" />
      </button>
      <ModelSelectDialog
        open={open}
        models={availableModels}
        currentModelId={currentModelId}
        loading={loading}
        onSelect={handleSelect}
        onClose={() => setOpen(false)}
      />
    </>
  );
}
