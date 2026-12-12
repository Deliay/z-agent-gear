import { useState, useEffect, useMemo } from 'react'
import { useQuery, useMutation } from '@apollo/client/react'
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
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectIcon,
  SelectPopup,
  SelectItem,
  SelectItemText,
} from '@/components/ui/select'
import { GET_ACP_CAPABILITIES } from '@/graphql/queries'
import type { GetAcpCapabilitiesQuery } from '@/graphql/types'
import { HOME_OVERVIEW } from '@/graphql/home'
import { useHomeOverview } from '@/stores/homeOverview'
import {
  CONFIGURE_WORKFLOW,
  UPDATE_CONFIGURED_WORKFLOW,
  type ConfiguredWorkflowData,
  type ConfigureWorkflowInput,
} from '@/graphql/workflow'
import {
  configuredNodeToEditable,
  templateNodeToEditable,
  toConfiguredNodeInput,
  validateConfiguredNodes,
  type EditableNode,
} from './template-validation'
import WorkflowGraphEditor from './WorkflowGraphEditor'

interface ConfigureWorkflowDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 预选模板（从模板卡片「配置工作流」/「重新复制」进入时传入） */
  initialTemplateId?: string | null
  /** 编辑已配置工作流时传入（允许编辑完整节点图） */
  editing?: ConfiguredWorkflowData | null
}

export default function ConfigureWorkflowDialog({
  open,
  onOpenChange,
  initialTemplateId = null,
  editing = null,
}: ConfigureWorkflowDialogProps) {
  const [templateId, setTemplateId] = useState<string>('')
  const [name, setName] = useState('')
  const [controllerId, setControllerId] = useState('')
  const [nodes, setNodes] = useState<EditableNode[]>([])
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const { data: homeData, refetch: refetchHome } = useHomeOverview()
  const templatesData = homeData
  const controllersData = homeData
  const { data: capabilitiesData, loading: capabilitiesLoading } = useQuery<GetAcpCapabilitiesQuery>(GET_ACP_CAPABILITIES, {
    variables: { controllerId },
    skip: !controllerId,
  })

  const [configureWorkflow] = useMutation(CONFIGURE_WORKFLOW)
  const [updateConfiguredWorkflow] = useMutation(UPDATE_CONFIGURED_WORKFLOW)

  const templates = templatesData?.workflowTemplates ?? []
  const onlineControllers = (controllersData?.controllers ?? []).filter(
    (c) => c.status === 'online',
  )

  const sourceTemplate = editing
    ? templates.find((t) => t.id === editing.sourceTemplateId)
    : templates.find((t) => t.id === templateId)

  const availableAcpTypes = (capabilitiesData?.acpCapabilities ?? []).filter(
    (c) => c.available && c.type,
  ).map((c) => c.type)

  // 编辑绑定离线控制器时保留绑定值并明确展示离线态，而不是空白占位
  const boundControllerOffline =
    Boolean(editing) &&
    Boolean(controllerId) &&
    !onlineControllers.some((c) => c.id === controllerId)

  const controllerOptions = useMemo(() => {
    const options = onlineControllers.map((c) => ({
      id: c.id,
      label: c.name || c.hostname || c.id,
      offline: false,
    }))
    if (editing && controllerId && !options.some((option) => option.id === controllerId)) {
      options.push({ id: controllerId, label: '原控制器 · 离线', offline: true })
    }
    return options
  }, [onlineControllers, editing, controllerId])

  const incompatibleNodes = useMemo(() => {
    if (!controllerId || capabilitiesLoading) return []
    if (availableAcpTypes.length === 0) return []
    return nodes.filter(
      (node) =>
        node.type === 'AI' &&
        Boolean(node.agentConfig?.acpServerType) &&
        !availableAcpTypes.includes(node.agentConfig!.acpServerType),
    )
  }, [controllerId, capabilitiesLoading, availableAcpTypes, nodes])

  // 新建模式：仅当在线控制器恰好 1 台且尚未选择时自动选中（0 台或 ≥2 台保持手选）
  useEffect(() => {
    if (!open || editing) return
    if (controllerId) return
    if (onlineControllers.length === 1) setControllerId(onlineControllers[0].id)
  }, [open, editing, controllerId, onlineControllers])

  useEffect(() => {
    if (!open) return
    // 「打开即最新」：模板/配置/控制器随 HOME_OVERVIEW 刷新（不再是 15s 前的快照）
    void refetchHome()
    setError(null)
    setSaving(false)
    if (editing) {
      setTemplateId(editing.sourceTemplateId ?? '')
      setName(editing.name)
      setControllerId(editing.controllerId)
      setNodes(editing.nodes.map(configuredNodeToEditable))
    } else {
      setTemplateId(initialTemplateId ?? '')
      setName('')
      setControllerId('')
      setNodes(initialTemplateId ? [] : [])
    }
  }, [open, editing, initialTemplateId, refetchHome])

  // 创建模式：模板确定后载入模板节点图作为初值。
  // 依赖 open：对话框 dismiss 后再次打开时需重新加载模板节点图（同模板 sourceTemplate?.id 不变，
  // 仅靠 id 依赖无法重新触发；加入 open 确保每次打开都重置并载入）。
  useEffect(() => {
    if (!open) return
    if (editing || !sourceTemplate) return
    setNodes(sourceTemplate.nodes.map(templateNodeToEditable))
    if (!name) setName(sourceTemplate.name)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceTemplate?.id])

  const handleSave = async () => {
    if (!name.trim()) {
      setError('工作流名称不能为空')
      return
    }
    if (!controllerId) {
      setError('请选择一个在线控制器')
      return
    }
    if (boundControllerOffline) {
      setError('当前控制器已离线，请选择在线控制器')
      return
    }
    if (!editing && !templateId) {
      setError('请选择一个工作流模板')
      return
    }
    const nextErrors = validateConfiguredNodes(nodes)
    if (nextErrors.length > 0) {
      setError(nextErrors[0])
      return
    }

    const input: ConfigureWorkflowInput = {
      name: name.trim(),
      controllerId,
      nodes: nodes.map(toConfiguredNodeInput),
    }

    setSaving(true)
    setError(null)
    try {
      if (editing) {
        await updateConfiguredWorkflow({
          variables: { id: editing.id, input },
          refetchQueries: [{ query: HOME_OVERVIEW }],
        })
        toast.success('已配置工作流已更新')
      } else {
        await configureWorkflow({
          variables: { templateId, input },
          refetchQueries: [{ query: HOME_OVERVIEW }],
        })
        toast.success('工作流配置已创建')
      }
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? '编辑已配置工作流' : '配置工作流'}</DialogTitle>
          {sourceTemplate && (
            <DialogDescription>
              本配置复制自模板《{sourceTemplate.name}》v
              {editing ? (editing.sourceTemplateVersion ?? sourceTemplate.version) : sourceTemplate.version}
              ，模板后续更新不会同步到此配置
            </DialogDescription>
          )}
        </DialogHeader>

        <div className="space-y-4">
          {!editing && (
            <div className="space-y-1.5">
              <Label>工作流模板</Label>
              <Select value={templateId} onValueChange={(v) => v && setTemplateId(v)}>
                <SelectTrigger aria-label="工作流模板">
                  <SelectValue>{sourceTemplate?.name ?? '选择模板'}</SelectValue>
                  <SelectIcon />
                </SelectTrigger>
                <SelectPopup>
                  {templates.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      <SelectItemText>
                        {t.name}（v{t.version}）
                      </SelectItemText>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label>工作流名称</Label>
              <Input
                aria-label="工作流名称"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如: 开发工作流（本机）"
              />
            </div>
            <div className="space-y-1.5">
              <Label>控制器（在线）</Label>
              <Select value={controllerId} onValueChange={(v) => v && setControllerId(v)}>
                <SelectTrigger aria-label="控制器">
                  <SelectValue>
                    {controllerOptions.find((c) => c.id === controllerId)?.label ?? '选择控制器'}
                  </SelectValue>
                  <SelectIcon />
                </SelectTrigger>
                <SelectPopup>
                  {controllerOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      <SelectItemText>{c.label}</SelectItemText>
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              {onlineControllers.length === 0 && (
                <p className="text-xs text-muted-foreground">暂无在线控制器</p>
              )}
              {boundControllerOffline && (
                <p className="text-xs text-warning-text">
                  当前控制器已离线，请选择在线控制器
                </p>
              )}
            </div>
          </div>

          <WorkflowGraphEditor
            nodes={nodes}
            onNodesChange={setNodes}
            showAgentConfig
            availableServerTypes={availableAcpTypes}
            controllerId={controllerId}
            capabilitiesLoading={capabilitiesLoading}
            resetKey={editing ? editing.id : (templateId || 'new')}
          />

          {controllerId && capabilitiesLoading && (
            <p className="text-xs text-muted-foreground">正在获取能力清单…</p>
          )}
          {incompatibleNodes.length > 0 && (
            <div className="rounded-md bg-warning/10 p-3 text-sm text-warning-text">
              以下节点的 Harness 在当前控制器不可用，请重新选择：
              {incompatibleNodes
                .map((node) => node.name.trim() || node.nodeKey.trim())
                .join('、')}
            </div>
          )}

          {error && (
            <div className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">{error}</div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? '保存中...' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
