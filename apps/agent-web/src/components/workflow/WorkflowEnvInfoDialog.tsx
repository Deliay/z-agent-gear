import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { EnvInfoRows } from '@/components/ui/env-capsule-popover';
import type { WorkflowInstanceData } from '@/graphql/workflow';

export interface WorkflowEnvInfoDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instance: WorkflowInstanceData;
}

/**
 * 工作流窄档「更多操作 → 环境信息」受控面板。
 * 字段严格基于既有 WorkflowInstanceData：控制器/主机、工作目录、Worktree、分支、创建时间；
 * 不展示不存在的实例级 Harness（Harness 属节点级）。
 */
export default function WorkflowEnvInfoDialog({
  open,
  onOpenChange,
  instance,
}: WorkflowEnvInfoDialogProps) {
  const hostName =
    instance.controller?.name ||
    instance.workingDirectory?.name ||
    instance.workflowWorktreeBranch ||
    '环境信息';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="workflow-env-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>环境信息</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 text-xs">
          <EnvInfoRows
            hostName={hostName}
            cwd={instance.workingDirectory?.name ?? null}
            cwdLabel="工作目录"
            worktreePath={instance.workflowWorktreePath}
            branch={instance.workflowWorktreeBranch}
            createdAt={instance.createdAt || null}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
