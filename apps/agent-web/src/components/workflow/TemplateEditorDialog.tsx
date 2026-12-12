import { useState, useEffect, useRef } from 'react'
import { useMutation } from '@apollo/client/react'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  CREATE_WORKFLOW_TEMPLATE,
  UPDATE_WORKFLOW_TEMPLATE,
  type WorkflowTemplateData,
} from '@/graphql/workflow'
import { HOME_OVERVIEW } from '@/graphql/home'
import {
  createEmptyNode,
  templateNodeToEditable,
  toNodeInput,
  validateTemplateNodesDetailed,
  type EditableNode,
  type TemplateValidationIssue,
} from './template-validation'
import WorkflowGraphEditor from './WorkflowGraphEditor'

interface TemplateEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑模式传入模板；创建模式传 null */
  template?: WorkflowTemplateData | null
  /** 只读查看（内置模板） */
  readOnly?: boolean
}

export default function TemplateEditorDialog({
  open,
  onOpenChange,
  template = null,
  readOnly = false,
}: TemplateEditorDialogProps) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [nodes, setNodes] = useState<EditableNode[]>([])
  const [errors, setErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)
  const [discardOpen, setDiscardOpen] = useState(false)
  const [baseline, setBaseline] = useState<string | null>(null)
  // 校验定位：携带 nodeIndex 的错误驱动编辑器展开并滚动到对应节点；nonce 保证重复提交同样生效
  const [reveal, setReveal] = useState<{ index: number; nonce: number } | null>(null)
  const errorSlotRef = useRef<HTMLDivElement>(null)

  const [createTemplate] = useMutation(CREATE_WORKFLOW_TEMPLATE)
  const [updateTemplate] = useMutation(UPDATE_WORKFLOW_TEMPLATE)

  /** 校验失败后聚焦错误槽并保证其可见（读屏用户可立即感知） */
  const focusErrorSlot = () => {
    requestAnimationFrame(() => {
      const slot = errorSlotRef.current
      if (!slot) return
      slot.scrollIntoView?.({ block: 'nearest' })
      slot.focus()
    })
  }

  useEffect(() => {
    if (!open) return
    setErrors([])
    setSaving(false)
    setDiscardOpen(false)
    setReveal(null)
    if (template) {
      setName(template.name)
      setDescription(template.description ?? '')
      setNodes(template.nodes.map(templateNodeToEditable))
      setBaseline(
        JSON.stringify({
          name: template.name,
          description: template.description ?? '',
          nodes: template.nodes.map(templateNodeToEditable),
        }),
      )
    } else {
      const initialNodes = [createEmptyNode('HUMAN')]
      setName('')
      setDescription('')
      setNodes(initialNodes)
      setBaseline(JSON.stringify({ name: '', description: '', nodes: initialNodes }))
    }
  }, [open, template])

  const isDirty =
    open &&
    !readOnly &&
    baseline != null &&
    baseline !== JSON.stringify({ name, description, nodes })

  const handleOpenChange = (next: boolean) => {
    if (next) {
      onOpenChange(true)
      return
    }
    // 只读查看不拦截；有未保存改动时二次确认
    if (isDirty) {
      setDiscardOpen(true)
      return
    }
    onOpenChange(false)
  }

  const handleSave = async () => {
    const issues: TemplateValidationIssue[] = []
    if (!name.trim()) issues.push({ message: '模板名称不能为空' })
    issues.push(...validateTemplateNodesDetailed(nodes))
    setErrors(issues.map((issue) => issue.message))

    const firstIndex = issues.find((issue) => issue.nodeIndex != null)?.nodeIndex
    setReveal(firstIndex != null ? { index: firstIndex, nonce: Date.now() } : null)

    if (issues.length > 0) {
      focusErrorSlot()
      return
    }

    const input = {
      name: name.trim(),
      description: description.trim() || null,
      nodes: nodes.map(toNodeInput),
    }

    setSaving(true)
    try {
      if (template) {
        await updateTemplate({
          variables: { id: template.id, input },
          refetchQueries: [{ query: HOME_OVERVIEW }],
        })
        toast.success('工作流模板已更新')
      } else {
        await createTemplate({
          variables: { input },
          refetchQueries: [{ query: HOME_OVERVIEW }],
        })
        toast.success('工作流模板已创建')
      }
      onOpenChange(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存失败，请重试'
      setErrors([message])
      setReveal(null)
      focusErrorSlot()
    } finally {
      setSaving(false)
    }
  }

  const title = readOnly
    ? '查看工作流模板'
    : template
      ? '编辑工作流模板'
      : '创建工作流模板'

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            定义工作流的节点、依赖关系、提示词与产物。工作流的第一个节点必须是人类节点。
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>模板名称</Label>
              <Input
                aria-label="模板名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如: 开发工作流"
                disabled={readOnly}
              />
            </div>
            <div className="space-y-1.5">
              <Label>模板描述</Label>
              <Input
                aria-label="模板描述"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="可选"
                disabled={readOnly}
              />
            </div>
          </div>

          <WorkflowGraphEditor
            nodes={nodes}
            onNodesChange={setNodes}
            readOnly={readOnly}
            resetKey={template?.id ?? 'new'}
            revealIndex={reveal?.index ?? null}
            revealNonce={reveal?.nonce}
          />
        </div>

        {errors.length > 0 && (
          <div
            ref={errorSlotRef}
            tabIndex={-1}
            role="alert"
            data-testid="template-editor-errors"
            className="max-h-28 shrink-0 space-y-1 overflow-y-auto rounded-md bg-destructive/10 p-3 text-sm text-destructive-text outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {errors.map((err, i) => (
              <div key={i}>{err}</div>
            ))}
          </div>
        )}

        <DialogFooter className="shrink-0">
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            {readOnly ? '关闭' : '取消'}
          </Button>
          {!readOnly && (
            <Button onClick={handleSave} disabled={saving}>
              {saving ? '保存中...' : '保存'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃未保存的改动？"
        description="当前模板有未保存的修改，关闭后这些改动将丢失。"
        confirmLabel="放弃并关闭"
        onConfirm={() => {
          setDiscardOpen(false)
          onOpenChange(false)
        }}
      />
    </Dialog>
  )
}
