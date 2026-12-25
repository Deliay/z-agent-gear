import { Button } from '@/components/ui/button';

interface DictationStatusBarProps {
  status: 'requesting' | 'recording';
  onStop: () => void;
  onCancel: () => void;
}

/**
 * 语音录音状态条（提案 §5.4；ui-ux-standards 语义 Token）。
 *
 * 录音中给出脉冲指示与「停止 / 取消」入口；不嵌套卡片，随输入浮岛一体化布局。
 */
export default function DictationStatusBar({ status, onStop, onCancel }: DictationStatusBarProps) {
  const recording = status === 'recording';

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="dictation-status-bar"
      className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-2 py-1.5 text-xs text-destructive-text"
    >
      <span
        className={`size-2 shrink-0 rounded-full bg-destructive ${recording ? 'animate-pulse' : ''}`}
        aria-hidden="true"
      />
      <span className="min-w-0">{recording ? '正在录音…' : '正在请求麦克风权限…'}</span>
      <span className="ml-auto flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11"
          aria-label="停止录音"
          onClick={onStop}
          disabled={!recording}
        >
          停止
        </Button>
        <Button type="button" size="sm" variant="outline" className="min-h-11" aria-label="取消录音" onClick={onCancel}>
          取消
        </Button>
      </span>
    </div>
  );
}
