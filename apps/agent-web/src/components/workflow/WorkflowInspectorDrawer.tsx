import { Fragment, useMemo } from 'react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  GET_WORKFLOW_INSTANCES,
  type ResourceScopeData,
  type WorkflowInstanceData,
} from '@/graphql/workflow';
import { HOME_OVERVIEW } from '@/graphql/home';
import InheritedScopeBadge from '@/components/resource-scope/InheritedScopeBadge';
import ResourceScopePanel from '@/components/resource-scope/ResourceScopePanel';
import BlackboardPanel from './BlackboardPanel';
import WorkflowContextPanel from './WorkflowContextPanel';

export interface WorkflowInspectorDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  instance: WorkflowInstanceData;
  /** 资源进程域释放/重试成功后回调（详情页刷新详情与首页摘要） */
  onScopeUpdated?: (scope: ResourceScopeData) => void;
}

/** 实例资源右侧抽屉：顶部展示进程资源域，随后为黑板、垃圾桶、关联 PR 与追加提示词 */
export default function WorkflowInspectorDrawer({
  open,
  onOpenChange,
  instance,
  onScopeUpdated,
}: WorkflowInspectorDrawerProps) {
  // 黑板键内缺节点名时按节点 id 反查（模块输入契约：由抽屉派生后下发）
  const nodeNameById = useMemo(
    () => Object.fromEntries(instance.nodes.map((node) => [node.id, node.name])),
    [instance.nodes],
  );

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent data-testid="workflow-inspector-drawer" className="sm:max-w-lg">
        <SheetHeader>
          <SheetTitle>实例资源</SheetTitle>
          <SheetDescription>
            查看当前工作流实例的进程资源域、黑板产物、垃圾桶、关联 Pull Request 与追加提示词。
          </SheetDescription>
        </SheetHeader>
        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto">
          {instance.resourceScopeRelation === 'INHERITED' && instance.resourceScope ? (
            <InheritedScopeBadge key={instance.id} scope={instance.resourceScope} />
          ) : instance.resourceScope ? (
            <ResourceScopePanel
              key={instance.id}
              variant="drawer"
              rootKind="WORKFLOW"
              rootId={instance.id}
              scope={instance.resourceScope}
              resourceUnreleased={instance.resourceUnreleased}
              refetchQueries={[HOME_OVERVIEW, GET_WORKFLOW_INSTANCES]}
              onScopeUpdated={onScopeUpdated}
            />
          ) : null}
          <Fragment key={`inspector-content-${instance.id}`}>
            <BlackboardPanel
              key={instance.id}
              blackboard={instance.blackboard}
              trash={instance.blackboardTrash}
              nodeNameById={nodeNameById}
            />
            <WorkflowContextPanel
              additionalPrompts={instance.additionalPrompts}
              pullRequestLinks={instance.pullRequestLinks}
            />
          </Fragment>
        </div>
      </SheetContent>
    </Sheet>
  );
}
