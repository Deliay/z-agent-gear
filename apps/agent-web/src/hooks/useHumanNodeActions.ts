import { useCallback, useState, useSyncExternalStore } from 'react'
import { useMutation } from '@apollo/client/react'
import { toast } from 'sonner'
import {
  GET_WORKFLOW_INSTANCE,
  COMPLETE_HUMAN_NODE,
  REJECT_NODE,
} from '@/graphql/workflow'
import { workflowNodeDrafts } from '@/stores/workflow-node-drafts'

interface HumanNodeTarget {
  id: string
  name: string
}

export interface UseHumanNodeActionsOptions {
  instanceId: string
  node: HumanNodeTarget
}

/**
 * 人类节点操作（完成 / 打回）的共享实现：
 * 列表视图 `WorkflowNodeTree` 与详情抽屉 `NodeDetailDrawer` 共用；图形卡片不再持有输入。
 * 草稿由模块级 external store 按 `workflow-node-draft:{instanceId}:{nodeId}` 键共享：
 * 多个挂载点同时存在时输入实时同步，提交成功/打回成功后清空，重开时从 localStorage 恢复。
 */
export function useHumanNodeActions({ instanceId, node }: UseHumanNodeActionsOptions) {
  const nodeId = node.id
  const subscribe = useCallback(
    (listener: () => void) => workflowNodeDrafts.subscribe(instanceId, nodeId, listener),
    [instanceId, nodeId],
  )
  const getSnapshot = useCallback(
    () => workflowNodeDrafts.getSnapshot(instanceId, nodeId),
    [instanceId, nodeId],
  )
  const input = useSyncExternalStore(subscribe, getSnapshot, () => '')
  const setInput = useCallback(
    (value: string) => workflowNodeDrafts.setDraft(instanceId, nodeId, value),
    [instanceId, nodeId],
  )

  const [rejectOpen, setRejectOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const [completeHumanNode] = useMutation(COMPLETE_HUMAN_NODE)
  const [rejectNode] = useMutation(REJECT_NODE)

  const refetch = [{ query: GET_WORKFLOW_INSTANCE, variables: { id: instanceId } }]

  const handleComplete = async () => {
    setSubmitting(true)
    try {
      await completeHumanNode({
        variables: { instanceId, nodeId, input: input.trim() || null },
        refetchQueries: refetch,
      })
      workflowNodeDrafts.clearDraft(instanceId, nodeId)
      toast.success('节点已完成')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  const handleReject = async () => {
    if (!reason.trim()) return
    setSubmitting(true)
    try {
      await rejectNode({
        variables: { instanceId, nodeId, reason: reason.trim() },
        refetchQueries: refetch,
      })
      workflowNodeDrafts.clearDraft(instanceId, nodeId)
      setRejectOpen(false)
      setReason('')
      toast.success('已打回上游节点')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '打回失败，请重试')
    } finally {
      setSubmitting(false)
    }
  }

  return {
    input,
    setInput,
    rejectOpen,
    setRejectOpen,
    reason,
    setReason,
    submitting,
    handleComplete,
    handleReject,
    canReject: reason.trim().length > 0,
  }
}
