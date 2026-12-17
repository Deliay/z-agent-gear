import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import WorkingDirectorySection from './WorkingDirectorySection';

interface WorkingDirectoryManagerDialogProps {
  controllerId: string;
  controllerName: string;
  controllerOnline?: boolean;
  onClose: () => void;
}

export default function WorkingDirectoryManagerDialog({ controllerId, controllerName, controllerOnline = false, onClose }: WorkingDirectoryManagerDialogProps) {
  return (
    <Dialog open onOpenChange={() => onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>管理工作目录</DialogTitle>
          <DialogDescription>
            管理控制器「{controllerName}」的工作目录
          </DialogDescription>
        </DialogHeader>

        <WorkingDirectorySection controllerId={controllerId} controllerOnline={controllerOnline} />

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
