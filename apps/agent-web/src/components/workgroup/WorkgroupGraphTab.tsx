import { useMemo } from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { Network, Users } from 'lucide-react';
import type { WorkgroupMemberData, WorkgroupMessageData } from '@/graphql/workgroup';
import {
  buildWorkgroupGraph,
  buildWorkgroupLayoutEdges,
  computeWorkgroupRanks,
  type WorkgroupGraphNode,
} from '@/lib/workgroup-graph';
import { layoutGraphNodes } from '@/components/workflow/graph/graph-layout';
import { workgroupMemberRuntimeVisual } from '@/lib/status-matrix';
import { EmptyState } from '@/components/ui/empty-state';
import { cn } from '@/lib/utils';

export interface WorkgroupGraphTabProps {
  members: WorkgroupMemberData[];
  messages: WorkgroupMessageData[];
  /** 当前左侧会话展示的成员 slug（拓扑节点高亮） */
  selectedSlug?: string | null;
  /**
   * 点击角色节点：成员切左侧会话；人类参与者由页面切到群消息
   * （页面 `handleSelectMember` 内部按 `kind === 'HUMAN'` 分流）。
   */
  onSelectMember?: (member: WorkgroupMemberData) => void;
}

/** 卡片高度（与 dagre 布局测量一致） */
const MEMBER_NODE_HEIGHT = 104;
const MEMBER_NODE_WIDTH = 280;

type WorkgroupMemberGraphNodeData = WorkgroupGraphNode & {
  [key: string]: unknown;
  /** 当前节点是否对应当前左侧会话成员 */
  selected?: boolean;
  /** 节点点击（成员切换会话；人类切群消息） */
  onSelect?: () => void;
};

type WorkgroupMemberGraphNode = Node<WorkgroupMemberGraphNodeData, 'workgroupMember'>;

/** 角色节点卡片：slug + 状态 + 入/出边徽标；整卡可点击并带选中描边 */
function WorkgroupMemberNodeCard({ data }: NodeProps<WorkgroupMemberGraphNode>) {
  const visual = workgroupMemberRuntimeVisual(data);
  const onSelect = data.onSelect;
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!onSelect) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onSelect();
    }
  };

  return (
    <div
      data-testid={`workgroup-graph-node-${data.id}`}
      data-selected={data.selected ? 'true' : 'false'}
      role={onSelect ? 'button' : undefined}
      tabIndex={onSelect ? 0 : undefined}
      aria-label={
        onSelect
          ? `${data.kind === 'HUMAN' ? '查看群消息' : '查看'} @${data.id} ${data.label}`
          : undefined
      }
      aria-pressed={onSelect ? Boolean(data.selected) : undefined}
      onClick={onSelect}
      onKeyDown={handleKeyDown}
      className={cn(
        'w-[280px] rounded-[10px] border bg-card p-3 text-card-foreground shadow-sm transition-colors',
        onSelect && 'cursor-pointer hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        data.selected ? 'border-primary/60 ring-2 ring-primary/30' : 'border-border',
      )}
    >
      <Handle
        type="target"
        position={Position.Top}
        isConnectable={false}
        className="pointer-events-none !size-1 !min-h-0 !min-w-0 !border-0 !bg-transparent"
      />
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">@{data.id}</span>
        {visual && (
          <span
            className={`ml-auto shrink-0 rounded-full px-1.5 py-0.5 text-xs font-medium ${visual.badge}`}
          >
            {visual.label}
          </span>
        )}
      </div>
      <p className="mt-1 min-w-0 truncate text-sm font-medium text-foreground">{data.label}</p>
      <div className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
        <span className="rounded-full bg-muted px-1.5 py-0.5 tabular-nums">入边 {data.incoming}</span>
        <span className="rounded-full bg-muted px-1.5 py-0.5 tabular-nums">出边 {data.outgoing}</span>
      </div>
      <Handle
        type="source"
        position={Position.Bottom}
        isConnectable={false}
        className="pointer-events-none !size-1 !min-h-0 !min-w-0 !border-0 !bg-transparent"
      />
    </div>
  );
}

const NODE_TYPES: NodeTypes = { workgroupMember: WorkgroupMemberNodeCard };

/**
 * Graph 页签：消息依赖图（节点 = 角色，边 = Sender → Receiver，广播展开为多条边）。
 *
 * #765 分层与联动：
 * - 初始层级「人类 → 编排者 → 成员」，按主导消息方向单趟松弛并压缩空层；
 * - 布局依赖只取 rank 递增边，孤立成员锚定最近非空更低层，dagre 不再一字排开；
 * - 点击角色节点联动左侧会话（人类参与者切群消息），当前选中成员高亮。
 * 同向边由 `buildWorkgroupGraph` 聚合为一条并以 `主题 ×次数` 标注（D10）。
 */
export default function WorkgroupGraphTab({
  members,
  messages,
  selectedSlug = null,
  onSelectMember,
}: WorkgroupGraphTabProps) {
  const graph = useMemo(() => buildWorkgroupGraph(members, messages), [members, messages]);
  const memberBySlug = useMemo(
    () => new Map(members.map((member) => [member.slug, member])),
    [members],
  );

  const { nodes, edges } = useMemo(() => {
    const { ranks, dominantEdges } = computeWorkgroupRanks(graph);
    // 复用同一次推导的主导边，避免轮询时重复聚合
    const layoutDependencies = buildWorkgroupLayoutEdges(graph, ranks, dominantEdges);
    const positions = layoutGraphNodes(
      graph.nodes.map((node) => ({
        id: node.id,
        dependsOn: layoutDependencies.get(node.id) ?? [],
        height: MEMBER_NODE_HEIGHT,
      })),
    );

    const flowNodes: WorkgroupMemberGraphNode[] = graph.nodes.map((node) => {
      const position = positions.get(node.id) ?? { x: 0, y: 0, height: MEMBER_NODE_HEIGHT };
      const member = memberBySlug.get(node.id);
      const selected = !selectedSlug ? false : node.id === selectedSlug;
      const onSelect =
        member && onSelectMember
          ? () => {
              onSelectMember(member);
            }
          : undefined;
      return {
        id: node.id,
        type: 'workgroupMember',
        position: { x: position.x, y: position.y },
        data: {
          ...(node as WorkgroupMemberGraphNodeData),
          selected,
          onSelect,
        },
        width: MEMBER_NODE_WIDTH,
        style: { width: MEMBER_NODE_WIDTH },
      };
    });

    const flowEdges: Edge[] = graph.edges.map((edge) => {
      const label =
        edge.count > 1
          ? `${edge.labels[0] ?? edge.id} ×${edge.count}`
          : (edge.labels[0] ?? undefined);
      return {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'smoothstep',
        markerEnd: {
          type: MarkerType.ArrowClosed,
          width: 16,
          height: 16,
          color: 'var(--color-border)',
        },
        style: { stroke: 'var(--color-border)', strokeWidth: 2 },
        label,
        labelStyle: { fill: 'var(--color-muted-foreground)', fontSize: 12 },
        labelBgStyle: { fill: 'var(--color-card)' },
      };
    });

    return { nodes: flowNodes, edges: flowEdges };
  }, [graph, memberBySlug, onSelectMember, selectedSlug]);

  if (members.length === 0) {
    return (
      <EmptyState
        icon={Users}
        title="暂无成员"
        description="工作组创建后会自动拉起编排者（orchestrator）角色。"
      />
    );
  }

  return (
    <div className="flex h-full min-h-[420px] flex-col gap-2" data-testid="workgroup-graph">
      {graph.edges.length === 0 ? (
        <p className="flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <Network className="size-3.5 shrink-0" />
          暂无消息关系：仍按「人类 → 编排者 → 成员」展示层级；成员发送消息后生成有向边。
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">
          共 {graph.nodes.length} 个角色、{graph.edges.length} 条依赖边（同向消息已聚合计数）。
        </p>
      )}
      <div className="min-h-0 flex-1">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          fitView
          minZoom={0.2}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          proOptions={{ hideAttribution: true }}
          className="h-full w-full rounded-lg border border-border bg-background"
        >
          <Background variant={BackgroundVariant.Dots} gap={18} size={1.25} color="var(--color-border)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}
