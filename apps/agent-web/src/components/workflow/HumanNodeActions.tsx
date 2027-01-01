import { useHumanNodeActions } from '@/hooks/useHumanNodeActions'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'

interface HumanNodeActionsProps {
  instanceId: string
  node: { id: string; name: string; prefilledInput?: string | null }
  /** 实例不可用（控制器离线/已删除）：禁用完成/打回 */
  disabled?: boolean
  /** 抽屉等场景下可自定义按钮文案与布局 */
  approveLabel?: string
  rejectLabel?: string
  stacked?: boolean
  /** 从「去审批」入口打开抽屉时自动聚焦结论输入 */
  autoFocus?: boolean
}

/**
 * 人类节点操作区（完成 / 打回）：列表视图与详情抽屉共用同一份 hook 与交互。
 * 图形卡片不再内嵌输入（D-05 单入口），草稿由 external store 按 `instanceId:nodeId` 共享，
 * 列表与抽屉同时挂载时输入实时同步、提交后清空。
 */
export default function HumanNodeActions({
  instanceId,
  node,
  disabled = false,
  approveLabel = '完成',
  rejectLabel = '打回',
  stacked = false,
  autoFocus = false,
}: HumanNodeActionsProps) {
  const {
    input,
    setInput,
    rejectOpen,
    setRejectOpen,
    reason,
    setReason,
    submitting,
    handleComplete,
    handleReject,
    canReject,
  } = useHumanNodeActions({ instanceId, node })

  return (
    <div className="mt-3 space-y-2 border-t pt-3">
      <textarea
        aria-label={`${node.name} 完成输入`}
        data-testid="human-node-input"
        autoFocus={autoFocus}
        className="nodrag min-h-16 w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
        value={input}
        disabled={disabled}
        onChange={(e) => setInput(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        placeholder="输入内容（将作为节点产物写入黑板，可为空）"
      />
      <div className={stacked ? 'nodrag flex flex-col gap-2' : 'nodrag flex gap-2'}>
        <Button
          size={stacked ? 'sm' : 'xs'}
          className={stacked ? 'w-full justify-center' : undefined}
          onClick={(e) => {
            e.stopPropagation()
            void handleComplete()
          }}
          disabled={submitting || disabled}
          title={disabled ? '实例不可用，请先接续' : undefined}
        >
          {approveLabel}
        </Button>
        <Button
          size={stacked ? 'sm' : 'xs'}
          variant="outline"
          className={
            stacked
              ? 'w-full justify-center border-destructive/40 text-destructive-text hover:bg-destructive/10'
              : undefined
          }
          onClick={(e) => {
            e.stopPropagation()
            setRejectOpen(true)
          }}
          disabled={submitting || disabled}
          title={disabled ? '实例不可用，请先接续' : undefined}
        >
          {rejectLabel}
        </Button>
      </div>

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle>打回节点「{node.name}」</DialogTitle>
            <DialogDescription>
              请填写打回理由，上游节点将收到理由并返工修正。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label>打回理由</Label>
            <textarea
              aria-label="打回理由"
              className="min-h-20 w-full rounded-lg border border-input bg-transparent px-2.5 py-1.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请说明打回原因"
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => void handleReject()}
              disabled={!canReject || submitting}
            >
              确认打回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
