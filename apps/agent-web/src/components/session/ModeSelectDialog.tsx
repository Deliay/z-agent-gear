import { useState } from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';

interface AgentMode {
  id: string;
  name: string;
  description?: string | null;
}

interface ModeSelectDialogProps {
  open: boolean;
  modes: AgentMode[];
  currentModeId: string | null | undefined;
  loading: boolean;
  onSelect: (modeId: string) => void;
  onClose: () => void;
}

export default function ModeSelectDialog({ open, modes, currentModeId, loading, onSelect, onClose }: ModeSelectDialogProps) {
  const [selectedId, setSelectedId] = useState<string | null>(currentModeId ?? null);

  if (!open) return null;

  const handleConfirm = () => {
    if (selectedId) {
      onSelect(selectedId);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent aria-label="切换模式" className="w-full min-w-0 p-6">
        <h2 className="mb-4 text-lg font-semibold text-popover-foreground">切换模式</h2>
        <div className="space-y-2">
          {modes.map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setSelectedId(mode.id)}
              className={`flex min-h-11 w-full items-center justify-between rounded-md border px-3 py-2 text-left text-sm md:min-h-0 ${
                selectedId === mode.id
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border hover:bg-accent'
              }`}
            >
              <div>
                <div className="font-medium text-popover-foreground">{mode.name}</div>
                {mode.description && (
                  <div className="mt-0.5 text-xs text-muted-foreground">{mode.description}</div>
                )}
              </div>
              {selectedId === mode.id && <span className="text-primary">✓</span>}
            </button>
          ))}
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="min-h-11 rounded-md border border-border px-3 py-1.5 text-sm text-foreground hover:bg-accent md:min-h-0"
          >
            取消
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={!selectedId || loading}
            className="min-h-11 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground hover:bg-primary/90 disabled:bg-muted disabled:text-muted-foreground md:min-h-0"
          >
            {loading ? '切换中...' : '确认'}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
