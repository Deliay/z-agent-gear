import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Code2 } from 'lucide-react';
import ModeSelectDialog from './ModeSelectDialog';

interface AgentMode {
  id: string;
  name: string;
  description?: string | null;
}

interface ModeSwitcherProps {
  currentModeId: string | null | undefined;
  modes: AgentMode[];
  status: string;
  onSetMode: (modeId: string) => Promise<void>;
  disabled?: boolean;
  /** 能力门控：仅「有快照 + 明确 unsupported」时为 true */
  blocked?: boolean;
  blockedReason?: string | null;
  /** 模态选择弹窗打开态上报（供输入区交互守卫锁定展开态） */
  onDialogOpenChange?: (open: boolean) => void;
}

export default function ModeSwitcher({ currentModeId, modes, status, onSetMode, disabled: disabledProp, blocked, blockedReason, onDialogOpenChange }: ModeSwitcherProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const dialogOpenRef = useRef(dialogOpen);
  const onDialogOpenChangeRef = useRef(onDialogOpenChange);

  useEffect(() => {
    onDialogOpenChangeRef.current = onDialogOpenChange;
  });

  useEffect(() => {
    dialogOpenRef.current = dialogOpen;
    onDialogOpenChangeRef.current?.(dialogOpen);
  }, [dialogOpen]);

  useEffect(
    () => () => {
      if (dialogOpenRef.current) {
        dialogOpenRef.current = false;
        onDialogOpenChangeRef.current?.(false);
      }
    },
    [],
  );

  const currentMode = modes.find((m) => m.id === currentModeId);
  const disabled = disabledProp || blocked || status !== 'idling' || modes.length === 0;
  const title = blocked
    ? (blockedReason || '当前 Agent 不支持模式切换')
    : disabled
      ? (modes.length === 0 ? '暂无可用模式' : '仅空闲时可用')
      : '切换模式';

  const handleSelect = async (modeId: string) => {
    if (modeId === currentModeId) {
      setDialogOpen(false);
      return;
    }
    setLoading(true);
    try {
      await onSetMode(modeId);
      setDialogOpen(false);
    } catch {
      // error handled by parent
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setDialogOpen(true)}
        disabled={disabled}
        title={title}
        className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-muted/40 px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:bg-muted/30 disabled:text-muted-foreground md:min-h-0 md:min-w-0"
      >
        <Code2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span>{currentMode?.name || '模式'}</span>
        <ChevronDown className="size-3 text-muted-foreground" aria-hidden="true" />
      </button>
      <ModeSelectDialog
        open={dialogOpen}
        modes={modes}
        currentModeId={currentModeId}
        loading={loading}
        onSelect={handleSelect}
        onClose={() => setDialogOpen(false)}
      />
    </>
  );
}
