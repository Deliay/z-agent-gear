import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';
import SessionEnvInfoContent, { type SessionEnvInfo } from './SessionEnvInfoContent';

export interface SessionEnvInfoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: SessionEnvInfo | null;
}

/**
 * 窄档「更多操作 → 环境信息」打开的独立受控面板。
 * 脱离 DropdownMenu 生命周期，菜单关闭后仍可查看与关闭。
 */
export default function SessionEnvInfoDialog({
  open,
  onOpenChange,
  session,
}: SessionEnvInfoDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="session-env-dialog"
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>环境信息</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 text-xs">
          <SessionEnvInfoContent session={session} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
