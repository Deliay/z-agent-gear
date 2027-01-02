import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { CREATE_CLOUD_HOST } from '../../graphql/mutations'
import {
  CLOUD_HOST_BILLING_QUOTE,
  CLOUD_HOST_SPEC_BILLING_QUOTE,
  CLOUD_HOST_SPECS,
  CLOUD_HOST_WORKLOAD_CATALOG,
  CLOUD_STORAGE_BILLING_QUOTE,
  CLOUD_STORAGE_CAPABILITIES,
  CLOUD_STORAGES,
} from '../../graphql/queries'
import type {
  CloudHostBillingQuoteQuery,
  CloudHostCapabilitiesData,
  CloudHostData,
  CloudHostHarnessOptionData,
  CloudHostSpecBillingQuoteQuery,
  CloudHostSpecData,
  CloudHostSpecsQuery,
  CloudHostWorkloadCatalogQuery,
  CloudHostWorkloadItemData,
  CloudStorageBillingQuoteQuery,
  CloudStorageCapabilitiesQuery,
  CloudStorageData,
  CreateCloudHostMutation,
  GetCloudStoragesQuery,
} from '../../graphql/types'
import { useGithubProjectForm } from '../../hooks/useGithubProjectForm'
import { useCloudHostProvisioning } from '../../hooks/useCloudHostProvisioning'
import GithubSetupProgressDialog from './GithubSetupProgressDialog'
import NewCloudStorageDialog from '@/components/settings/NewCloudStorageDialog'
import { cloudStorageStatusLabel, isArchivedStorage } from '@/lib/cloud-storage'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'

interface NewCloudHostDialogProps {
  open: boolean
  capabilities: CloudHostCapabilitiesData
  onClose: () => void
  onCreated: (cloudHost: CloudHostData) => void
}

const NAME_MAX_LENGTH = 64
/** 创建时显式勾选的 standard 负载上限（契约：去重后 ≤5） */
const MAX_CREATE_WORKLOADS = 5

/** 金额展示收敛浮点误差（credits 最多两位小数） */
function roundCredits(value: number): number {
  return Math.round(value * 100) / 100
}

/** 服务端契约错误 → 前台中文文案；未登记的契约错误仍原样展示 */
const SERVER_ERROR_MESSAGES: Record<string, string> = {
  'insufficient balance': '账户余额不足，请联系管理员充值后重试',
  'github account is locked': '云容器已绑定其他 Github 帐号，不可修改',
  'too many workloads (max 5)': '创建时最多选择 5 个工作负载',
  'workloads exceed 10': '展开依赖后超过工作负载上限（10 个）',
  'storage is not attachable': '所选云存储已被占用或不可挂载，请刷新后重试',
  'storage not found': '所选云存储不存在，请刷新后重试',
  'storage feature is disabled': '云存储功能未开启',
}

function getErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    const message = error.message.trim()
    if (SERVER_ERROR_MESSAGES[message]) return SERVER_ERROR_MESSAGES[message]
    // 先匹配更具体的 parameter 错误，避免被 invalid workload 前缀吞掉
    if (message.startsWith('invalid workload parameter')) return '工作负载参数默认值非法，无法创建'
    if (message.startsWith('invalid workload')) return '所选工作负载不存在或不可用'
    if (message.startsWith('workload is not installable')) return '该工作负载不支持创建时预装'
    if (message.startsWith('dependency workload not found')) return '工作负载依赖缺失，无法创建'
    if (message.startsWith('dependency cycle detected')) return '工作负载依赖成环，无法创建'
    if (message.startsWith('harness is not available:')) {
      return '所选 Harness 不可用（可能未对当前租户开放），请刷新后重试'
    }
    if (message.startsWith('container image is not available:')) {
      return '所选基础镜像不可用（可能未对当前租户开放），请刷新后重试'
    }
    if (message.startsWith('workload is incompatible with selected container:')) {
      return '所选工作负载或 Harness 与当前基础镜像不兼容，请重新选择'
    }
    if (message.startsWith('invalid harness key:')) return '所选 Harness 标识无效'
    if (message.startsWith('harnessTypes and harnessKeys')) {
      return 'Harness 选择参数冲突，请刷新后重试'
    }
    return message
  }
  return '创建云容器失败，请稍后重试'
}

/**
 * 新建云容器对话框：名称（trim 1~64）+ harness 多选（≥1）+ 可选预装 standard 负载。
 * 一期无存储/会话导入参数；选择 1 个 harness 时服务端会自动创建默认会话。
 */
function StepBadge({ step }: { step: number }) {
  return (
    <span
      aria-hidden="true"
      data-testid={`cloud-host-step-${step}`}
      className="mr-1.5 inline-flex size-5 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold tabular-nums text-primary"
    >
      {step}
    </span>
  )
}

export default function NewCloudHostDialog({
  open,
  capabilities,
  onClose,
  onCreated,
}: NewCloudHostDialogProps) {
  const [name, setName] = useState('')
  const [selectedContainerKey, setSelectedContainerKey] = useState('')
  const [selectedSpecId, setSelectedSpecId] = useState('')
  const [selectedHarnesses, setSelectedHarnesses] = useState<string[]>([])
  const [selectedWorkloadIds, setSelectedWorkloadIds] = useState<string[]>([])
  const [projectEnabled, setProjectEnabled] = useState(false)
  const [storageAttachEnabled, setStorageAttachEnabled] = useState(false)
  const [selectedStorageId, setSelectedStorageId] = useState('')
  const [createdStorage, setCreatedStorage] = useState<CloudStorageData | null>(null)
  const [newStorageOpen, setNewStorageOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [setupError, setSetupError] = useState<string | null>(null)
  const [removedHarnessNames, setRemovedHarnessNames] = useState<string[]>([])
  const [removedWorkloadNames, setRemovedWorkloadNames] = useState<string[]>([])
  const [removedNoticeContainerName, setRemovedNoticeContainerName] = useState('')
  const workloadMetaRef = useRef<
    Map<string, { name: string; displayName?: string; containerKey?: string | null }>
  >(new Map())
  const harnessMetaRef = useRef<Map<string, { displayName: string; containerKey?: string | null }>>(
    new Map(),
  )
  const [createCloudHost] = useMutation<CreateCloudHostMutation>(CREATE_CLOUD_HOST)

  const provisioning = useCloudHostProvisioning()
  const projectForm = useGithubProjectForm({
    open,
    controllerId: '',
    // 云容器尚未创建，没有 controllerId；Github 预制负载由服务端 setup 自动补齐
    includeWorkloads: false,
  })
  // 编排启动后只允许发起一次 setup（云容器 RUNNING 回调可能重复触发）
  const setupStartedRef = useRef(false)
  const runningHostRef = useRef<CloudHostData | null>(null)

  const containerOptions = useMemo(
    () => capabilities.containerOptions ?? [],
    [capabilities.containerOptions],
  )
  const visibleContainerKeys = useMemo(
    () => new Set(containerOptions.map((item) => item.containerKey)),
    [containerOptions],
  )
  const defaultContainerKey = useMemo(
    () =>
      containerOptions.find((item) => item.isDefault)?.containerKey ??
      containerOptions[0]?.containerKey ??
      'ubuntu-container',
    [containerOptions],
  )
  const effectiveContainerKey = visibleContainerKeys.has(selectedContainerKey)
    ? selectedContainerKey
    : defaultContainerKey

  const {
    data: catalogData,
    loading: catalogLoading,
    error: catalogError,
  } = useQuery<CloudHostWorkloadCatalogQuery>(CLOUD_HOST_WORKLOAD_CATALOG, {
    skip: !open,
    variables: containerOptions.length > 0 ? { containerKey: effectiveContainerKey } : undefined,
    fetchPolicy: 'cache-and-network',
  })

  // 当前租户可见规格：服务端已按 cpu/内存/临时存储降序返回
  const {
    data: specsData,
    loading: specsLoading,
    error: specsError,
    refetch: refetchSpecs,
  } = useQuery<CloudHostSpecsQuery>(
    CLOUD_HOST_SPECS,
    { skip: !open, fetchPolicy: 'cache-and-network' },
  )
  const specs = useMemo<CloudHostSpecData[]>(
    () => specsData?.cloudHostSpecs ?? [],
    [specsData],
  )
  const selectedSpec = specs.find((spec) => spec.id === selectedSpecId) ?? null
  // 加载中（无数据）/加载失败（无数据）/空列表均无法创建；有数据优先展示
  const specsUnavailable = specs.length === 0

  const {
    data: quoteData,
    loading: quoteLoading,
    error: quoteError,
    refetch: refetchQuote,
  } = useQuery<CloudHostBillingQuoteQuery>(CLOUD_HOST_BILLING_QUOTE, {
    skip: !open,
    fetchPolicy: 'cache-and-network',
  })
  const quote = quoteData?.cloudHostBillingQuote
  const balanceInsufficient =
    quote?.availableBalance !== null &&
    quote?.availableBalance !== undefined &&
    quote.availableBalance < quote.createCredits

  // 选中规格后刷新运行费用与分段明细
  const { data: specQuoteData, loading: specQuoteLoading } =
    useQuery<CloudHostSpecBillingQuoteQuery>(CLOUD_HOST_SPEC_BILLING_QUOTE, {
      variables: { specId: selectedSpecId },
      skip: !open || !selectedSpecId,
      fetchPolicy: 'cache-and-network',
    })
  const specQuote = specQuoteData?.cloudHostSpecBillingQuote

  const { data: storageCapabilitiesData } = useQuery<CloudStorageCapabilitiesQuery>(
    CLOUD_STORAGE_CAPABILITIES,
    { skip: !open },
  )
  const storageFeatureEnabled =
    storageCapabilitiesData?.cloudStorageCapabilities?.enabled === true
  const {
    data: storagesData,
    refetch: refetchStorages,
  } = useQuery<GetCloudStoragesQuery>(CLOUD_STORAGES, {
    variables: { onlyAttachable: true, includeDestroyed: false },
    skip: !open || !storageFeatureEnabled,
    fetchPolicy: 'cache-and-network',
  })

  const attachableStorages = useMemo(() => {
    const fromServer = (storagesData?.cloudStorages ?? []).filter(
      (storage) => storage.status === 'IDLE' || storage.status === 'ARCHIVED',
    )
    // 新建成功后立即出现在下拉中，无需等待列表重拉
    if (createdStorage && !fromServer.some((storage) => storage.id === createdStorage.id)) {
      return [...fromServer, createdStorage]
    }
    return fromServer
  }, [storagesData, createdStorage])
  const selectedStorage =
    attachableStorages.find((storage) => storage.id === selectedStorageId) ?? null

  // 挂载云存储时并列展示其小时费用（与规格运行费用分开列示）
  const { data: storageQuoteData } = useQuery<CloudStorageBillingQuoteQuery>(
    CLOUD_STORAGE_BILLING_QUOTE,
    {
      variables: { sizeGi: selectedStorage?.sizeGi },
      skip: !open || !storageAttachEnabled || !selectedStorage,
      fetchPolicy: 'cache-and-network',
    },
  )
  const storageHourlyCredits = storageQuoteData?.cloudStorageBillingQuote.full.hourlyCredits
  // 仅在实际勾选并选中云存储时计入合计（skip 状态下残留的缓存不得计费）
  const attachedStorageHourlyCredits =
    storageAttachEnabled && selectedStorage ? (storageHourlyCredits ?? 0) : 0

  useEffect(() => {
    if (open) {
      setName('')
      setSelectedContainerKey(defaultContainerKey)
      setSelectedSpecId('')
      setSelectedHarnesses([])
      setSelectedWorkloadIds([])
      setProjectEnabled(false)
      setStorageAttachEnabled(false)
      setSelectedStorageId('')
      setCreatedStorage(null)
      setNewStorageOpen(false)
      setSubmitting(false)
      setError(null)
      setSetupError(null)
      setRemovedHarnessNames([])
      setRemovedWorkloadNames([])
      setRemovedNoticeContainerName('')
      workloadMetaRef.current = new Map()
      harnessMetaRef.current = new Map()
      setupStartedRef.current = false
      runningHostRef.current = null
      provisioning.reset()
    }
    // 仅在打开/关闭时重置，避免编排状态变化导致表单被清空
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  // 异步能力到达或可见项变化后，已选镜像不在可见列表中时回落到默认可见项
  useEffect(() => {
    if (!open || containerOptions.length === 0) return
    if (visibleContainerKeys.has(selectedContainerKey)) return
    setSelectedContainerKey(defaultContainerKey)
  }, [open, containerOptions.length, selectedContainerKey, defaultContainerKey, visibleContainerKeys])

  // 默认自动选中第一款可见规格（用户已选且仍可见时保留）
  useEffect(() => {
    if (!open) return
    setSelectedSpecId((prev) =>
      prev && specs.some((spec) => spec.id === prev) ? prev : (specs[0]?.id ?? ''),
    )
  }, [open, specs])

  const workloads = useMemo(() => {
    const raw = catalogData?.cloudHostWorkloadCatalog ?? []
    if (containerOptions.length === 0) return raw
    return raw.filter(
      (item) => !item.containerKey || item.containerKey === effectiveContainerKey,
    )
  }, [catalogData, containerOptions.length, effectiveContainerKey])

  // 新契约固定返回 harnessOptions（含自定义与可见性过滤）；缺失时按空列表渲染。
  const harnessOptions = useMemo<CloudHostHarnessOptionData[]>(
    () => capabilities.harnessOptions ?? [],
    [capabilities.harnessOptions],
  )

  // 按当前有效基础镜像过滤 Harness；containerOptions 为空时短路展示全部（兼容旧夹具/旧服务端）
  const supportedHarnesses = useMemo(() => {
    if (containerOptions.length === 0) return harnessOptions
    return harnessOptions.filter((harness) => {
      const boundContainerKey = harness.containerKey
      return (
        boundContainerKey == null ||
        boundContainerKey === '' ||
        boundContainerKey === effectiveContainerKey
      )
    })
  }, [harnessOptions, containerOptions.length, effectiveContainerKey])

  // 累积已见目录元数据，保证快速切换/目录刷新窗口仍能识别通用项并输出完整展示名
  useEffect(() => {
    if (!open) return
    const catalog = catalogData?.cloudHostWorkloadCatalog ?? []
    for (const item of catalog) {
      workloadMetaRef.current.set(item.workloadId, {
        name: item.name,
        displayName: item.displayName,
        containerKey: item.containerKey ?? null,
      })
    }
  }, [open, catalogData])

  useEffect(() => {
    if (!open) return
    for (const harness of harnessOptions) {
      harnessMetaRef.current.set(harness.harnessKey, {
        displayName: harness.displayName || harness.harnessKey,
        containerKey: harness.containerKey ?? null,
      })
    }
  }, [open, harnessOptions])

  // 用户在弹窗内显式切换基础镜像：一次性清理不兼容已选 Harness / 工作负载并展示被移除项名称
  const handleContainerSelect = (nextKey: string) => {
    if (containerOptions.length === 0 || nextKey === effectiveContainerKey) return
    const nextOption = containerOptions.find((option) => option.containerKey === nextKey)
    const nextDisplayName = nextOption?.displayName?.trim() || nextKey
    const currentCatalog = catalogData?.cloudHostWorkloadCatalog ?? []

    const removedHarnesses: string[] = []
    const nextHarnesses = selectedHarnesses.filter((key) => {
      const current = harnessOptions.find((option) => option.harnessKey === key)
      const meta = current
        ? {
            displayName: current.displayName || key,
            containerKey: current.containerKey ?? null,
          }
        : harnessMetaRef.current.get(key)
      // 元数据缺失的已选项不误删，保留至目录到达
      if (!meta) return true
      const boundContainerKey = meta.containerKey
      const compatible =
        boundContainerKey == null ||
        boundContainerKey === '' ||
        boundContainerKey === nextKey
      if (compatible) return true
      removedHarnesses.push(meta.displayName || key)
      return false
    })

    const removedWorkloads: string[] = []
    const nextWorkloadIds = selectedWorkloadIds.filter((id) => {
      const current = currentCatalog.find((item) => item.workloadId === id)
      const meta = current
        ? {
            name: current.name,
            displayName: current.displayName,
            containerKey: current.containerKey ?? null,
          }
        : workloadMetaRef.current.get(id)
      if (!meta) return true
      const boundContainerKey = meta.containerKey
      const compatible =
        boundContainerKey == null ||
        boundContainerKey === '' ||
        boundContainerKey === nextKey
      if (compatible) return true
      removedWorkloads.push(meta.displayName || meta.name || id)
      return false
    })

    setSelectedContainerKey(nextKey)
    if (removedHarnesses.length > 0) {
      setSelectedHarnesses(nextHarnesses)
      setRemovedHarnessNames(removedHarnesses)
    } else {
      setRemovedHarnessNames([])
    }
    if (removedWorkloads.length > 0) {
      setSelectedWorkloadIds(nextWorkloadIds)
      setRemovedWorkloadNames(removedWorkloads)
    } else {
      setRemovedWorkloadNames([])
    }
    if (removedHarnesses.length > 0 || removedWorkloads.length > 0) {
      setRemovedNoticeContainerName(nextDisplayName)
    } else {
      setRemovedNoticeContainerName('')
    }
  }

  const trimmedName = name.trim()
  const nameError = trimmedName.length === 0
    ? '请输入云容器名称'
    : trimmedName.length > NAME_MAX_LENGTH
      ? `名称不能超过 ${NAME_MAX_LENGTH} 个字符`
      : null
  const featureDisabled = !capabilities.enabled
  const projectIncomplete = projectEnabled && !projectForm.isValid
  const storageIncomplete = storageAttachEnabled && !selectedStorageId
  // harness 为可选工作负载：不选（0 个）也可提交，就绪后可在「设置-工作负载」补装。
  // 规格为新增必选项：无可用规格或未选中时禁止创建。
  const submitDisabled =
    submitting ||
    featureDisabled ||
    Boolean(nameError) ||
    projectIncomplete ||
    storageIncomplete ||
    specsUnavailable ||
    !selectedSpecId

  const handleCreateError = (err: unknown) => {
    setError(getErrorMessage(err));
    if (err instanceof Error && err.message.includes('insufficient balance')) {
      if (typeof refetchQuote === 'function') void refetchQuote();
    }
    if (
      err instanceof Error &&
      (err.message.includes('storage is not attachable') || err.message.includes('storage not found'))
    ) {
      void refetchStorages();
    }
  };

  const toggleHarness = (harness: string, checked: boolean) => {
    setSelectedHarnesses((prev) =>
      checked ? [...prev.filter((item) => item !== harness), harness] : prev.filter((item) => item !== harness),
    )
  }

  const toggleWorkload = (workloadId: string, checked: boolean) => {
    setSelectedWorkloadIds((prev) => {
      if (checked) {
        if (prev.includes(workloadId) || prev.length >= MAX_CREATE_WORKLOADS) return prev
        return [...prev, workloadId]
      }
      return prev.filter((id) => id !== workloadId)
    })
  }

  // 展示严格消费服务端派生的可读依赖，禁止回退 dependsOnWorkloadIds 原始 ID
  const dependencyNames = (workload: CloudHostWorkloadItemData): string[] =>
    (workload.dependsOnWorkloads ?? []).map((dependency) => dependency.displayName || dependency.name)

  const handleStorageCreated = async (storage: CloudStorageData) => {
    setCreatedStorage(storage)
    setSelectedStorageId(storage.id)
    setNewStorageOpen(false)
    try {
      await refetchStorages()
    } catch {
      // 列表重拉失败不影响已选中的新建存储（本地已合并）
    }
  }

  const handleHostRunning = async (host: CloudHostData) => {
    runningHostRef.current = host
    if (setupStartedRef.current) return
    if (!projectForm.normalizedPrefix) return
    setupStartedRef.current = true
    setSetupError(null)
    try {
      await provisioning.beginProjectSetup({
        controllerId: host.controllerId ?? '',
        harnessKeys: selectedHarnesses,
        project: {
          accountId: projectForm.accountId,
          repoFullName: projectForm.repoFullName,
          targetPath: projectForm.normalizedPrefix,
        },
      })
    } catch (err) {
      // 允许用户原地重试（云容器仍可用）
      setupStartedRef.current = false
      setSetupError(getErrorMessage(err))
    }
  }

  /** 仅提交 canonical harnessKeys（新契约）；旧 harnessTypes 由服务端 deprecated 字段保留读取。 */
  const harnessSelection = { harnessKeys: selectedHarnesses }

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (submitDisabled) return
    setSubmitting(true)
    setError(null)

    // 选了 Github 项目：createCloudHost(createDefaultSession=false) → 等 RUNNING → setup
    if (projectEnabled) {
      if (!projectForm.isValid || projectForm.normalizedPrefix === null) {
        setSubmitting(false)
        return
      }
      setupStartedRef.current = false
      try {
        await provisioning.start({
          name: trimmedName,
          ...harnessSelection,
          specId: selectedSpecId,
          githubAccountId: projectForm.accountId,
          ...(selectedWorkloadIds.length > 0 ? { workloadIds: selectedWorkloadIds } : {}),
          ...(storageAttachEnabled && selectedStorageId
            ? { storageId: selectedStorageId }
            : {}),
          ...(containerOptions.length > 0 ? { containerKey: effectiveContainerKey } : {}),
          project: {
            accountId: projectForm.accountId,
            repoFullName: projectForm.repoFullName,
            targetPath: projectForm.normalizedPrefix,
          },
        })
      } catch (err) {
        handleCreateError(err)
      } finally {
        setSubmitting(false)
      }
      return
    }

    try {
      const { data } = await createCloudHost({
        variables: {
          input: {
            name: trimmedName,
            ...harnessSelection,
            specId: selectedSpecId,
            ...(containerOptions.length > 0 ? { containerKey: effectiveContainerKey } : {}),
            // 未勾选时不传 workloadIds / storageId，保持旧报文形状
            ...(selectedWorkloadIds.length > 0 ? { workloadIds: selectedWorkloadIds } : {}),
            ...(storageAttachEnabled && selectedStorageId
              ? { storageId: selectedStorageId }
              : {}),
          },
        },
      })
      const created = data?.createCloudHost
      if (created) {
        onCreated(created)
      }
    } catch (err) {
      // 服务端错误文案原样展示（name is required / insufficient balance / ...）
      handleCreateError(err)
    } finally {
      setSubmitting(false)
    }
  }

  // 编排中：同一对话框推进「启动云容器 → 工作负载 → Git 项目 → 会话创建」
  if (provisioning.hostId) {
    return (
      <GithubSetupProgressDialog
        open={open}
        hostId={provisioning.hostId}
        operationId={provisioning.operationId}
        setupError={setupError}
        onRetrySetup={() => {
          const host = runningHostRef.current
          if (host) void handleHostRunning(host)
        }}
        onHostRunning={(host) => { void handleHostRunning(host) }}
        onStartupFailed={() => {
          setupStartedRef.current = false
          setSetupError(null)
          runningHostRef.current = null
          provisioning.reset()
        }}
        onClose={() => {
          provisioning.reset()
          onClose()
        }}
      />
    )
  }

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="min-w-0 overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建云容器</DialogTitle>
          <DialogDescription>
            云容器创建后立即启动，使用所选 Harness 工具。
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-w-0 flex-col gap-4">
          <div className="min-w-0">
            <label htmlFor="cloud-host-name" className="mb-1 block text-sm font-medium">
              名称
            </label>
            <input
              id="cloud-host-name"
              type="text"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例如：我的 OpenCode 云容器"
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
            />
            {nameError && (
              <p className="mt-1 text-xs text-destructive-text">{nameError}</p>
            )}
          </div>

          {containerOptions.length > 0 && (
            <div className="min-w-0">
              <span className="mb-1 block text-sm font-medium">基础镜像</span>
              <div
                role="radiogroup"
                aria-label="基础镜像"
                className="flex flex-wrap gap-2 rounded-md border border-border p-3"
              >
                {containerOptions.map((option) => {
                  const checked = option.containerKey === effectiveContainerKey
                  return (
                    <label
                      key={option.containerKey}
                      className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-sm ${
                        checked ? 'border-ring bg-muted/40 font-medium' : 'border-border'
                      }`}
                    >
                      <input
                        type="radio"
                        name="cloud-host-container"
                        aria-label={option.displayName}
                        checked={checked}
                        onChange={() => handleContainerSelect(option.containerKey)}
                        className="h-4 w-4 shrink-0"
                      />
                      <span className="truncate text-foreground">{option.displayName}</span>
                      {option.isDefault && (
                        <Badge variant="secondary" className="shrink-0">
                          默认
                        </Badge>
                      )}
                    </label>
                  )
                })}
              </div>
            </div>
          )}

          <div className="min-w-0">
            <span className="mb-1 block text-sm font-medium"><StepBadge step={1} />规格</span>
            {specs.length > 0 ? (
              <div
                role="radiogroup"
                aria-label="规格"
                className="space-y-2 rounded-md border border-border p-3"
              >
                {specs.map((spec) => {
                  const checked = spec.id === selectedSpecId
                  return (
                    <label
                      key={spec.id}
                      className={`flex min-w-0 cursor-pointer items-start gap-2 rounded-md border p-2 ${
                        checked ? 'border-ring bg-muted/40' : 'border-border'
                      }`}
                    >
                      <input
                        type="radio"
                        name="cloud-host-spec"
                        aria-label={spec.name}
                        checked={checked}
                        onChange={() => setSelectedSpecId(spec.id)}
                        className="mt-0.5 h-4 w-4 shrink-0"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium text-foreground">
                            {spec.name}
                          </span>
                          {spec.isPreset && (
                            <Badge variant="secondary" className="shrink-0">
                              预制
                            </Badge>
                          )}
                          {spec.unlimited && (
                            <Badge variant="outline" className="shrink-0 whitespace-normal text-left">
                              不限制容器，随时可能会被系统销毁
                            </Badge>
                          )}
                        </span>
                        {!spec.unlimited && (
                          <span className="mt-0.5 block break-words text-xs tabular-nums text-muted-foreground">
                            CPU {spec.cpu} 核 · 内存 {spec.memoryGi} GiB · 临时存储{' '}
                            {spec.ephemeralStorageGi} GiB
                          </span>
                        )}
                        <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">
                          {spec.hourlyCredits} credits/小时
                        </span>
                      </span>
                    </label>
                  )
                })}
              </div>
            ) : specsLoading ? (
              <p className="text-sm text-muted-foreground">正在加载规格...</p>
            ) : specsError ? (
              <div className="space-y-2">
                <p role="alert" className="break-words text-sm text-destructive-text">
                  规格加载失败：{getErrorMessage(specsError)}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => { void refetchSpecs() }}
                >
                  重试
                </Button>
              </div>
            ) : (
              <p className="text-sm text-destructive-text">暂无可用规格，请联系管理员</p>
            )}
          </div>

          <div className="min-w-0">
            <span className="mb-1 block text-sm font-medium"><StepBadge step={2} />Harness 工具</span>
            {supportedHarnesses.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无可用的 Harness 工具</p>
            ) : (
              <div className="space-y-2 rounded-md border border-border p-3">
                {supportedHarnesses.map((harness) => (
                  <label key={harness.harnessKey} className="flex min-w-0 items-center gap-2">
                    <input
                      type="checkbox"
                      aria-label={harness.displayName}
                      checked={selectedHarnesses.includes(harness.harnessKey)}
                      disabled={!harness.available}
                      onChange={(event) => toggleHarness(harness.harnessKey, event.target.checked)}
                      className="h-4 w-4 shrink-0"
                    />
                    <span className="min-w-0 truncate text-sm text-foreground">
                      {harness.displayName}
                    </span>
                    <Badge variant="outline" className="shrink-0">
                      {harness.source === 'BUILTIN' ? '内置' : '自定义'}
                    </Badge>
                    {!harness.available && (
                      <span className="shrink-0 text-xs text-muted-foreground">不可用</span>
                    )}
                  </label>
                ))}
              </div>
            )}
            {supportedHarnesses.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                可不选，之后在设置-工作负载中补装
              </p>
            )}
            {removedHarnessNames.length > 0 && (
              <p
                role="status"
                className="mt-1 min-w-0 break-words rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-xs text-warning-text"
              >
                {`已自动移除与 ${removedNoticeContainerName} 不兼容的 Harness 工具：${removedHarnessNames.join('、')}`}
              </p>
            )}
            {/* 默认工作目录只在「Git 项目设置」初始化时创建：普通创建就绪后不会自动进会话 */}
            {selectedHarnesses.length === 1 && (
              <p className="mt-1 text-xs text-muted-foreground">
                就绪后不会自动创建会话，需先创建或绑定工作目录
              </p>
            )}
            {selectedHarnesses.length > 1 && (
              <p className="mt-1 text-xs text-muted-foreground">不自动创建会话</p>
            )}
          </div>

          <div className="min-w-0">
            <span className="mb-1 block text-sm font-medium"><StepBadge step={3} />预装工作负载（可选）</span>
            {catalogError ? (
              <p className="text-xs text-muted-foreground">负载列表加载失败，可仅创建基础云容器</p>
            ) : catalogLoading && !catalogData ? (
              <p className="text-sm text-muted-foreground">正在加载工作负载...</p>
            ) : workloads.length === 0 ? (
              <p className="text-sm text-muted-foreground">暂无可预装工作负载</p>
            ) : (
              <div className="space-y-2 rounded-md border border-border p-3">
                {workloads.map((workload) => {
                  const deps = dependencyNames(workload)
                  return (
                    <label key={workload.workloadId} className="flex min-w-0 items-start gap-2">
                      <input
                        type="checkbox"
                        aria-label={workload.name}
                        checked={selectedWorkloadIds.includes(workload.workloadId)}
                        onChange={(event) => toggleWorkload(workload.workloadId, event.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="truncate text-sm text-foreground">{workload.name}</span>
                          {workload.isPreset && (
                            <Badge variant="outline" className="shrink-0">
                              预制
                            </Badge>
                          )}
                        </span>
                        {deps.length > 0 && (
                          <span className="mt-0.5 block break-words text-xs text-muted-foreground">
                            依赖：{deps.join('、')}
                          </span>
                        )}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
            {removedWorkloadNames.length > 0 && (
              <p
                role="status"
                className="mt-1 min-w-0 break-words rounded-md border border-warning/30 bg-warning/10 px-2 py-1 text-xs text-warning-text"
              >
                {`已自动移除与 ${removedNoticeContainerName} 不兼容的预装工作负载：${removedWorkloadNames.join('、')}`}
              </p>
            )}
            {selectedWorkloadIds.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                勾选运行环境负载会延长首次就绪时间
              </p>
            )}
          </div>

          {storageFeatureEnabled && (
            <div className="min-w-0 rounded-md border p-3">
              <label className="flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  aria-label="挂载云存储"
                  checked={storageAttachEnabled}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setStorageAttachEnabled(checked)
                    if (!checked) setSelectedStorageId('')
                  }}
                  className="h-4 w-4"
                />
                <span className="text-sm font-medium"><StepBadge step={4} />云存储（可选）</span>
              </label>
              <p className="mt-1 text-xs text-muted-foreground">
                将云容器主目录 /home/worker 挂载到云存储，停止云容器时自动归档数据
              </p>
              {storageAttachEnabled && (
                <div className="mt-3 space-y-2">
                  {attachableStorages.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      暂无可用云存储，可先新建
                    </p>
                  ) : (
                    <div className="min-w-0">
                      <label htmlFor="cloud-host-storage" className="mb-1 block text-sm font-medium">
                        云存储
                      </label>
                      <select
                        id="cloud-host-storage"
                        aria-label="云存储"
                        value={selectedStorageId}
                        onChange={(event) => {
                          const value = event.target.value
                          if (value === '__new__') {
                            setSelectedStorageId('')
                            setNewStorageOpen(true)
                            return
                          }
                          setSelectedStorageId(value)
                        }}
                        className="w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
                      >
                        <option value="">请选择云存储</option>
                        {attachableStorages.map((storage) => (
                          <option key={storage.id} value={storage.id}>
                            {storage.name} · {storage.sizeGi}Gi ·{' '}
                            {cloudStorageStatusLabel(storage.status)} ·{' '}
                            {storage.hourlyCredits} credits/小时 · {storage.createdBy.name}
                          </option>
                        ))}
                        <option value="__new__">新建…</option>
                      </select>
                    </div>
                  )}
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setNewStorageOpen(true)}
                  >
                    新建…
                  </Button>
                  {isArchivedStorage(selectedStorage) && (
                    <p className="break-words text-xs text-muted-foreground">
                      该存储已归档，启动时将先恢复数据，耗时取决于数据量
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="min-w-0 rounded-md border p-3">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                aria-label="配置 Github 项目"
                checked={projectEnabled}
                onChange={(event) => setProjectEnabled(event.target.checked)}
                className="h-4 w-4"
              />
              <span className="text-sm font-medium"><StepBadge step={5} />配置 Github 项目（可选）</span>
            </label>
            <p className="mt-1 text-xs text-muted-foreground">
              创建后自动安装 Github 工作负载、克隆仓库并进入项目会话
            </p>
            {projectEnabled && (
              <div className="mt-3 space-y-3">
                {!projectForm.hasAccounts ? (
                  <p className="text-sm text-muted-foreground">
                    尚未绑定 Github 帐号，请前往设置页绑定
                  </p>
                ) : (
                  <>
                    <div className="min-w-0">
                      <label htmlFor="cloud-host-github-account" className="mb-1 block text-sm font-medium">
                        Github 账号
                      </label>
                      <select
                        id="cloud-host-github-account"
                        aria-label="Github 账号"
                        value={projectForm.accountId}
                        onChange={(event) => projectForm.setAccountId(event.target.value)}
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
                      >
                        {projectForm.accounts.map((account) => (
                          <option key={account.id} value={account.id}>
                            {account.githubLogin}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="min-w-0">
                      <label htmlFor="cloud-host-github-repo" className="mb-1 block text-sm font-medium">
                        仓库
                      </label>
                      {projectForm.repos.length === 0 ? (
                        <p className="text-sm text-muted-foreground">
                          该账号暂无授权仓库，请前往设置页授权
                        </p>
                      ) : (
                        <select
                          id="cloud-host-github-repo"
                          aria-label="仓库"
                          value={projectForm.repoFullName}
                          onChange={(event) => projectForm.setRepoFullName(event.target.value)}
                          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
                        >
                          <option value="">请选择仓库</option>
                          {projectForm.repos.map((repo) => (
                            <option key={repo.fullName} value={repo.fullName}>
                              {repo.fullName}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>

                    <div className="min-w-0">
                      <label htmlFor="cloud-host-github-prefix" className="mb-1 block text-sm font-medium">
                        前缀地址（工作根目录）
                      </label>
                      <input
                        id="cloud-host-github-prefix"
                        type="text"
                        aria-label="前缀地址"
                        value={projectForm.targetPath}
                        onChange={(event) => projectForm.setTargetPath(event.target.value)}
                        placeholder="~/workspace"
                        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring"
                      />
                      {projectForm.prefixError !== null && (
                        <p className="mt-1 text-xs text-destructive-text">{projectForm.prefixError}</p>
                      )}
                      {projectForm.normalizedPrefix !== null && (
                        <p className="mt-1 break-all text-xs text-muted-foreground">
                          最终 clone 地址：{projectForm.finalClonePath ?? '—'}
                        </p>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="min-w-0 rounded-md border p-3">
            <span className="mb-1 block text-sm font-medium"><StepBadge step={6} />收费详情</span>
            {quoteError && !quote ? (
              <p className="text-xs text-muted-foreground">创建与运行将产生费用，详见账单</p>
            ) : quoteLoading && !quote ? (
              <p className="text-xs text-muted-foreground">正在加载报价...</p>
            ) : quote ? (
              <div className="space-y-1 text-xs tabular-nums text-muted-foreground">
                <p>创建花费：{quote.createCredits} credits（一次性，确认创建即扣费）</p>
                {!selectedSpec ? (
                  <p>请选择规格以查看运行费用</p>
                ) : specQuoteLoading && !specQuote ? (
                  <p>正在计算运行费用...</p>
                ) : specQuote ? (
                  <div className="space-y-1">
                    <p>运行费用：{specQuote.hourlyCredits} credits/小时（按小时结算）</p>
                    {specQuote.tiers.length > 0 && (
                      <ul className="space-y-0.5 pl-3">
                        {specQuote.tiers.map((tier) => (
                          <li key={tier.label} className="break-words">
                            {tier.label}：{tier.amountCredits} credits/小时
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : (
                  <p>运行费用将按所选规格计费，详见账单</p>
                )}
                {storageAttachEnabled && selectedStorage && storageHourlyCredits !== undefined && (
                  <p className="break-words">云存储：{storageHourlyCredits} credits/小时</p>
                )}
                {selectedSpec && specQuote && (
                  <p className="font-medium text-foreground" data-testid="cloud-host-hourly-total">
                    {`合计运行费用：${roundCredits(specQuote.hourlyCredits + attachedStorageHourlyCredits)} credits/小时`}
                  </p>
                )}
                <p>余额不足持续 10 分钟云容器将被强制销毁</p>
                {balanceInsufficient && (
                  <p className="text-destructive-text">
                    当前可用余额：{quote.availableBalance} credits，余额不足，请联系管理员充值
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">创建与运行将产生费用，详见账单</p>
            )}
            {storageAttachEnabled && selectedStorage && (
              <div className="mt-2 space-y-1 text-xs text-muted-foreground">
                <p>{`存储费用：${selectedStorage.hourlyCreditsFull} credits/小时（挂载期间按全价计费；归档后 ${selectedStorage.hourlyCreditsArchived} credits/小时）`}</p>
                {isArchivedStorage(selectedStorage) && (
                  <p>该存储已归档，启动时先恢复数据，恢复完成后挂载期间按全价计费</p>
                )}
              </div>
            )}
          </div>

          {featureDisabled && (
            <p className="text-sm text-destructive-text">云容器功能未开启</p>
          )}
          {error && (
            <p role="alert" className="break-words text-sm text-destructive-text">
              {error}
            </p>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
              取消
            </Button>
            <Button type="submit" disabled={submitDisabled}>
              {submitting ? '创建中...' : '创建云容器'}
            </Button>
          </DialogFooter>
        </form>
        <NewCloudStorageDialog
          open={newStorageOpen}
          onClose={() => setNewStorageOpen(false)}
          onCreated={(storage) => { void handleStorageCreated(storage) }}
        />
      </DialogContent>
    </Dialog>
  )
}
