import { useState, useCallback, useMemo, useRef, useEffect } from 'react'
import { useMutation } from '@apollo/client/react'
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import { SETTINGS_OVERVIEW } from '@/graphql/queries'
import {
  TOGGLE_MODEL,
  UPDATE_MODEL_SORT_ORDER,
  CREATE_CUSTOM_MODEL,
  UPDATE_MODEL_CONTEXT_LENGTH,
  DELETE_CUSTOM_MODEL,
} from '@/graphql/mutations'
import { useSettingsOverview } from '@/stores/settingsOverview'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import ModelGroup from './ModelGroup'
import ModelItem from './ModelItem'
import CustomModelDialog, { type EditableModel } from './CustomModelDialog'
import { ResourceSourceBadge } from './ResourceSourceBadge'
import { useResourceSourceResolver } from '@/hooks/useResourceSource'
import { useWorkspaceAccess } from '@/stores/workspace'
import type { ResourceSource } from '@/lib/workspace-source'
import { notifyModelConfigApplied } from '@/lib/model-config-notice'

interface ModelData {
  id: string
  /** global（系统内置）模型由服务端掩蔽为 null */
  providerId: string | null
  provider?: {
    id: string
    name: string
    type: string
    isEnabled: boolean
  }
  name: string
  isCustom: boolean
  isEnabled: boolean
  sortOrder: number
  /** 最长上下文大小（token）；null/缺省 = 未设置 */
  contextLength?: number | null
  scope: 'user' | 'global'
  /** 所属租户工作区；scope=global 恒为 null（多租户二期） */
  workspaceId?: string | null
}

interface ModelGroupData {
  key: string
  title: string
  models: ModelData[]
  sortable: boolean
  source?: ResourceSource
}

const SYSTEM_KEY = 'system'

export default function ModelSection() {
  const { data, loading } = useSettingsOverview()
  const providersData = data
  const { readOnly: contextReadOnly } = useWorkspaceAccess()
  const resolveSource = useResourceSourceResolver()
  const [toggleModel] = useMutation(TOGGLE_MODEL)
  const [updateSortOrder] = useMutation(UPDATE_MODEL_SORT_ORDER)
  const [createCustom] = useMutation(CREATE_CUSTOM_MODEL)
  const [updateContextLength] = useMutation(UPDATE_MODEL_CONTEXT_LENGTH)
  const [deleteCustomModel] = useMutation(DELETE_CUSTOM_MODEL)

  const [customDialogOpen, setCustomDialogOpen] = useState(false)
  /** 非 null 时打开 CustomModelDialog 编辑模式（仅可改/清空最长上下文） */
  const [editingModel, setEditingModel] = useState<EditableModel | null>(null)
  // 默认全部折叠；refetch 不重置（仅内存，不持久化）
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set())

  const models: ModelData[] = useMemo(() => data?.models ?? [], [data])

  // 系统内置固定 key=system、排首位；其余按 providerId 首次出现顺序分组
  const groups = useMemo<ModelGroupData[]>(() => {
    const systemModels = models.filter((model) => model.scope === 'global')
    const order: string[] = []
    const map = new Map<string, ModelGroupData>()
    for (const model of models) {
      if (model.scope === 'global') continue
      const key = model.provider ? (model.providerId ?? 'unknown') : 'unknown'
      if (!map.has(key)) {
        map.set(key, {
          key,
          title: model.provider?.name ?? '未知供应商',
          models: [],
          sortable: false,
        })
        order.push(key)
      }
      map.get(key)!.models.push(model)
    }
    // 来源/可编辑性逐模型计算；组头徽标仅在组内来源一致时展示，混合来源由行内徽标区分
    for (const group of map.values()) {
      const sources = group.models.map((model) => resolveSource(model.workspaceId))
      group.sortable = !contextReadOnly && sources.every((source) => source.editable)
      group.source =
        sources.length > 0 && sources.every((source) => source.kind === sources[0].kind)
          ? sources[0]
          : undefined
    }
    return [
      ...(systemModels.length
        ? [{
            key: SYSTEM_KEY,
            title: '系统内置',
            models: systemModels,
            sortable: false,
            source: { kind: 'global' as const, label: '全局工作区', editable: false },
          }]
        : []),
      ...order.map((key) => map.get(key)!),
    ]
  }, [models, contextReadOnly, resolveSource])

  const groupsRef = useRef(groups)
  useEffect(() => {
    groupsRef.current = groups
  }, [groups])

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  )

  const toggleGroup = useCallback((key: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }, [])

  const handleDelete = useCallback(async (id: string) => {
    await deleteCustomModel({
      variables: { id },
      refetchQueries: [{ query: SETTINGS_OVERVIEW }],
    })
    notifyModelConfigApplied()
  }, [deleteCustomModel])

  const handleToggle = async (id: string) => {
    await toggleModel({
      variables: { id },
      refetchQueries: [{ query: SETTINGS_OVERVIEW }],
    })
    notifyModelConfigApplied()
  }

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const currentGroups = groupsRef.current
    const group = currentGroups.find((g) => g.models.some((m) => m.id === active.id))
    const overGroup = currentGroups.find((g) => g.models.some((m) => m.id === over.id))
    // 跨组 / 系统内置组拖拽一律忽略（只读且不参与排序）
    if (!group || !group.sortable || group.key !== overGroup?.key) return

    const ids = group.models.map((m) => m.id)
    const from = ids.indexOf(String(active.id))
    const to = ids.indexOf(String(over.id))
    if (from === -1 || to === -1) return

    const reordered = [...ids]
    const [removed] = reordered.splice(from, 1)
    reordered.splice(to, 0, removed)

    // 只提交用户模型 id（按用户组展示顺序拼接，不含 global）
    const userIds = currentGroups
      .filter((g) => g.sortable)
      .flatMap((g) => (g.key === group.key ? reordered : g.models.map((m) => m.id)))

    await updateSortOrder({
      variables: { ids: userIds },
      refetchQueries: [{ query: SETTINGS_OVERVIEW }],
    })
    notifyModelConfigApplied()
  }

  const handleCustomSave = async (
    providerId: string,
    name: string,
    contextLength: number | null,
  ) => {
    await createCustom({
      variables: { input: { providerId, name, contextLength } },
      refetchQueries: [{ query: SETTINGS_OVERVIEW }],
    })
    notifyModelConfigApplied()
  }

  const handleEditContextLength = async (
    _providerId: string | null,
    _name: string,
    contextLength: number | null,
  ) => {
    if (!editingModel) return
    try {
      await updateContextLength({
        variables: { modelId: editingModel.id, contextLength },
        refetchQueries: [{ query: SETTINGS_OVERVIEW }],
      })
      notifyModelConfigApplied()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存失败，请重试')
      // 抛出后对话框保持打开并展示错误
      throw err
    }
  }

  const handleOpenEditContextLength = useCallback((id: string) => {
    const target = groupsRef.current
      .flatMap((group) => group.models)
      .find((model) => model.id === id)
    if (!target) return
    setEditingModel({
      id: target.id,
      providerId: target.providerId,
      provider: target.provider ? { name: target.provider.name } : undefined,
      name: target.name,
      contextLength: target.contextLength ?? null,
    })
  }, [])

  const enabledProviders = useMemo(
    () =>
      (providersData?.providers ?? [])
        .filter((p: { isEnabled: boolean }) => p.isEnabled)
        .map((p: { id: string; name: string }) => ({ id: p.id, name: p.name })),
    [providersData],
  )

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-lg font-medium text-foreground">可用模型</h3>
        {contextReadOnly ? (
          <span className="text-xs text-muted-foreground">全局工作区对开发者只读</span>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setCustomDialogOpen(true)}>
            自定义模型
          </Button>
        )}
      </div>

      {loading && !data ? (
        <div className="text-sm text-muted-foreground">加载中...</div>
      ) : models.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
          暂无可用模型，添加供应商后自动同步模型
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <div className="space-y-2">
            {groups.map((group) => (
              <ModelGroup
                key={group.key}
                title={group.title}
                count={group.models.length}
                expanded={expandedGroups.has(group.key)}
                onToggle={() => toggleGroup(group.key)}
                sortableIds={group.sortable ? group.models.map((m) => m.id) : undefined}
              >
                <div className="space-y-2">
                  {group.source && (
                    <div className="flex justify-end">
                      <ResourceSourceBadge source={group.source} />
                    </div>
                  )}
                  {group.models.map((model) => {
                    const modelSource: ResourceSource =
                      model.scope === 'global'
                        ? { kind: 'global', label: '全局工作区', editable: false }
                        : resolveSource(model.workspaceId)
                    return (
                      <ModelItem
                        key={model.id}
                        model={model}
                        onToggle={handleToggle}
                        onDelete={handleDelete}
                        onEditContextLength={handleOpenEditContextLength}
                        sortable={group.sortable}
                        hideProviderName
                        readOnlyToggle={contextReadOnly || !modelSource.editable}
                        readOnly={contextReadOnly || !modelSource.editable}
                        source={modelSource}
                      />
                    )
                  })}
                </div>
              </ModelGroup>
            ))}
          </div>
        </DndContext>
      )}

      <CustomModelDialog
        open={customDialogOpen}
        onOpenChange={setCustomDialogOpen}
        providers={enabledProviders}
        onSave={handleCustomSave}
      />

      <CustomModelDialog
        open={editingModel !== null}
        onOpenChange={(open) => {
          if (!open) setEditingModel(null)
        }}
        providers={enabledProviders}
        model={editingModel}
        onSave={handleEditContextLength}
      />
    </section>
  )
}
