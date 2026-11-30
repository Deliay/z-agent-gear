import { useState } from 'react'
import { useMutation } from '@apollo/client/react'
import { gql } from '@apollo/client'
import type { CreateControllerKeyMutation, RegenerateControllerKeyMutation } from '@/graphql/types'
import { useSettingsOverview } from '@/stores/settingsOverview'
import { useHomeOverview } from '@/stores/homeOverview'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { StatusBadge, StatusDot } from '@/components/ui/status-badge'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { KeyRound } from 'lucide-react'
import CommandTemplate from '@/components/common/CommandTemplate'
const CREATE_KEY = gql`
  mutation CreateControllerKey($input: CreateKeyInput!) {
    createControllerKey(input: $input) {
      key { id name type keyPrefix status createdAt }
      rawKey
    }
  }
`

const UNBIND_CONTROLLER = gql`
  mutation UnbindController($id: ID!) {
    unbindController(id: $id)
  }
`

const RENAME_CONTROLLER = gql`
  mutation RenameController($input: RenameInput!) {
    renameController(input: $input) {
      id
      name
    }
  }
`

const REGENERATE_CONTROLLER_KEY = gql`
  mutation RegenerateControllerKey($input: RegenerateControllerKeyInput!) {
    regenerateControllerKey(input: $input) {
      key {
        id
        name
        type
        keyPrefix
        status
        rawKey
        lastUsedAt
        createdAt
        updatedAt
      }
      rawKey
    }
  }
`

function autoKeyName(): string {
  const now = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `Key-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

interface ControllerListSectionProps {
  onNavigateToConfig?: (controllerId: string) => void;
  /** 云电脑能力是否开通：用于空态解释「新的云端入口」是否存在 */
  cloudHostEnabled?: boolean;
}

interface ControllerCloudHost {
  activeSessionCount?: number;
  spec?: { hourlyCredits?: number | null } | null;
}

interface ControllerCardData {
  id: string;
  name: string;
  hostname: string;
  type: string;
  status: string;
  keyId: string;
  version: string;
  lastHeartbeatAt: string | null;
  cloudHost?: ControllerCloudHost | null;
}

/** 金额展示收敛浮点误差（credits 最多两位小数） */
function formatCredits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded} Credits / 时`;
}

export default function ControllerListSection({
  onNavigateToConfig,
  cloudHostEnabled = false,
}: ControllerListSectionProps) {
  const { data: keyData, loading: keysLoading, refetch: refetchKeys } = useSettingsOverview()
  // 控制器在线状态与首页同源同新鲜度（15s 全局轮询），设置页不再自带轮询
  const { data: controllerData, loading: controllersLoading, refetch: refetchControllers } = useHomeOverview()
  const sessions = controllerData?.sessions ?? []

  const [createKey] = useMutation<CreateControllerKeyMutation>(CREATE_KEY)
  const [unbindController] = useMutation(UNBIND_CONTROLLER)
  const [renameController] = useMutation(RENAME_CONTROLLER)
  const [regenerateControllerKey] = useMutation<RegenerateControllerKeyMutation>(REGENERATE_CONTROLLER_KEY)

  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [confirmUnbind, setConfirmUnbind] = useState<{ id: string; name: string } | null>(null)
  const [confirmRegenerate, setConfirmRegenerate] = useState<{ id: string; name: string } | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [regeneratedKey, setRegeneratedKey] = useState<{ controllerId: string; rawKey: string } | null>(null)

  const keys = keyData?.controllerKeys ?? []
  const controllers = controllerData?.controllers ?? []

  const controllerByKeyId = new Map(controllers.map((c) => [c.keyId, c]))

  const unboundKeys = keys.filter((k) => !controllerByKeyId.has(k.id) && k.rawKey)
  const boundControllers = controllers.filter((c) => c.status !== 'unbound')
  const unboundControllers = controllers.filter((c) => c.status === 'unbound')

  const handleGenerateKey = async () => {
    await createKey({
      variables: { input: { name: autoKeyName(), type: 'local' } },
    })
    refetchKeys()
  }

  const handleCopyKey = async (keyId: string, rawKey: string) => {
    await navigator.clipboard.writeText(rawKey)
    setCopiedId(keyId)
    setTimeout(() => setCopiedId(null), 2000)
  }

  const handleUnbind = async (id: string) => {
    await unbindController({ variables: { id } })
    refetchKeys()
    refetchControllers()
    setConfirmUnbind(null)
  }

  const handleRename = async () => {
    if (!renameTarget || !renameValue.trim()) return
    await renameController({ variables: { input: { id: renameTarget.id, name: renameValue.trim() } } })
    refetchControllers()
    setRenameTarget(null)
    setRenameValue('')
  }

  const handleRegenerate = async () => {
    if (!confirmRegenerate) return
    try {
      const { data } = await regenerateControllerKey({
        variables: { input: { controllerId: confirmRegenerate.id } },
      })
      if (data?.regenerateControllerKey) {
        setRegeneratedKey({
          controllerId: confirmRegenerate.id,
          rawKey: data.regenerateControllerKey.rawKey,
        })
        try {
          await navigator.clipboard.writeText(data.regenerateControllerKey.rawKey)
        } catch {
          // Clipboard API may not be available in all contexts
        }
      }
    } finally {
      refetchKeys()
      refetchControllers()
      setConfirmRegenerate(null)
    }
  }

  const handleCopyRegeneratedKey = async () => {
    if (!regeneratedKey) return
    await navigator.clipboard.writeText(regeneratedKey.rawKey)
  }

  const loading = (keysLoading && !keyData) || (controllersLoading && !controllerData)

  return (
    <section className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <h3 className="text-base font-semibold text-foreground">活跃计算实例</h3>
          <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs font-medium tabular-nums text-muted-foreground">
            {boundControllers.length} 实例已连接
          </span>
        </div>
        <Button variant="outline" size="sm" onClick={handleGenerateKey}>
          <KeyRound className="size-3.5" aria-hidden="true" />
          生成 Key
        </Button>
      </div>

      {loading ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Skeleton className="h-44 w-full rounded-[10px]" />
          <Skeleton className="h-44 w-full rounded-[10px]" />
        </div>
      ) : unboundKeys.length === 0 && boundControllers.length === 0 && unboundControllers.length === 0 ? (
        <div className="rounded-[10px] border border-dashed border-border bg-card/50 p-10 text-center text-sm text-muted-foreground">
          {cloudHostEnabled
            ? '暂无控制器，点击右上角「+ 新建云电脑」创建云端实例，或点击「生成 Key」接入本地控制器。'
            : '暂无控制器，点击「生成 Key」接入本地控制器；云电脑功能未开通，暂不显示云端入口。'}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {boundControllers.map((ctrl: ControllerCardData) => {
            const isCloud = ctrl.type === 'cloud'
            const cloudHost = ctrl.cloudHost ?? null
            const activeSessionCount =
              isCloud && typeof cloudHost?.activeSessionCount === 'number'
                ? cloudHost.activeSessionCount
                : sessions.filter((session) => session.controllerId === ctrl.id).length
            const hourlyCredits = isCloud ? cloudHost?.spec?.hourlyCredits : null
            const fields = [
              {
                key: 'sessions',
                label: '活跃执行会话',
                value: `${activeSessionCount} 个活跃会话`,
                title: undefined,
              },
              {
                key: 'billing',
                label: '算力计费',
                value: typeof hourlyCredits === 'number' ? formatCredits(hourlyCredits) : '—',
                title:
                  typeof hourlyCredits === 'number'
                    ? undefined
                    : isCloud
                      ? '算力计费暂不可用'
                      : '本地控制器不计费',
              },
              {
                key: 'ip',
                label: 'IP',
                value: '—',
                title: '当前接口未提供控制器 IP 信息',
              },
              {
                key: 'latency',
                label: '延迟',
                value: '—',
                title: '当前接口未提供延迟数据',
              },
            ]
            return (
              <div
                key={ctrl.id}
                data-testid={`controller-card-${ctrl.id}`}
                className="flex flex-col justify-between rounded-[10px] border border-border bg-card p-4 shadow-xs transition-colors hover:border-border/80"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <StatusDot domain="controller" status={ctrl.status} />
                      <span className="truncate font-semibold text-foreground">{ctrl.name || ctrl.hostname}</span>
                      <StatusBadge domain="controller" status={ctrl.status} size="sm" showDot={false} />
                    </div>
                    <span
                      className={`shrink-0 rounded-md border px-2 py-0.5 text-xs font-medium ${
                        isCloud
                          ? 'border-primary/25 bg-primary/10 text-primary'
                          : 'border-border bg-muted/50 text-muted-foreground'
                      }`}
                    >
                      {isCloud ? '云电脑' : '本地控制器'}
                    </span>
                  </div>

                  <div className="mt-1.5 truncate font-mono text-xs tabular-nums text-muted-foreground">
                    {ctrl.hostname} · v{ctrl.version}
                  </div>

                  <div className="mt-3 grid grid-cols-2 gap-2.5">
                    {fields.map((field) => (
                      <div
                        key={field.key}
                        data-field={field.key}
                        className="rounded-lg border border-border/70 bg-muted/30 px-3 py-2"
                      >
                        <div className="text-xs text-muted-foreground">{field.label}</div>
                        <div
                          className="mt-0.5 truncate text-xs font-medium tabular-nums text-foreground"
                          title={field.title}
                        >
                          {field.value}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center justify-between gap-1.5 border-t border-border/60 pt-3">
                  <div className="flex flex-wrap gap-1">
                    {!isCloud && (
                      <>
                        <Button variant="ghost" size="xs" onClick={() => setRenameTarget({ id: ctrl.id, name: ctrl.name || ctrl.hostname })}>
                          重命名
                        </Button>
                        <Button variant="ghost" size="xs" onClick={() => setConfirmRegenerate({ id: ctrl.id, name: ctrl.name || ctrl.hostname })}>
                          重新生成Key
                        </Button>
                        <Button variant="ghost" size="xs" className="text-destructive-text" onClick={() => setConfirmUnbind({ id: ctrl.id, name: ctrl.name || ctrl.hostname })}>
                          解绑
                        </Button>
                      </>
                    )}
                  </div>
                  <Button
                    variant={isCloud ? 'default' : 'outline'}
                    size="xs"
                    className={isCloud ? 'bg-primary/10 text-primary hover:bg-primary/20' : undefined}
                    onClick={() => onNavigateToConfig?.(ctrl.id)}
                  >
                    配置
                  </Button>
                </div>
              </div>
            )
          })}

          {unboundControllers.map((ctrl: { id: string; name: string; hostname: string; type: string; status: string; keyId: string; version: string; lastHeartbeatAt: string | null }) => (
            <div
              key={ctrl.id}
              data-testid={`controller-card-${ctrl.id}`}
              className="flex flex-col justify-between rounded-[10px] border border-dashed border-border bg-card/60 p-4"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <div className="size-2 shrink-0 rounded-full bg-muted-foreground" />
                    <span className="truncate font-semibold text-foreground">{ctrl.name || ctrl.hostname}</span>
                    <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text">
                      未绑定
                    </span>
                  </div>
                  <span className="shrink-0 rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                    {ctrl.type === 'cloud' ? '云电脑' : '本地控制器'}
                  </span>
                </div>
                <div className="mt-1.5 truncate font-mono text-xs tabular-nums text-muted-foreground">
                  {ctrl.hostname} · v{ctrl.version}
                </div>
              </div>
              {ctrl.type !== 'cloud' && (
                <div className="mt-3 flex justify-end gap-1.5 border-t border-border/60 pt-3">
                  <Button variant="ghost" size="xs" onClick={() => setConfirmRegenerate({ id: ctrl.id, name: ctrl.name || ctrl.hostname })}>
                    重新生成Key
                  </Button>
                  <Button variant="ghost" size="xs" className="text-destructive-text" onClick={() => setConfirmUnbind({ id: ctrl.id, name: ctrl.name || ctrl.hostname })}>
                    删除
                  </Button>
                </div>
              )}
            </div>
          ))}

          {unboundKeys.map((key) => (
            <div
              key={key.id}
              className="flex flex-col justify-between rounded-[10px] border border-dashed border-border bg-card/40 p-4 lg:col-span-2"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-foreground">{key.name}</span>
                <span className="rounded-md border border-border bg-muted/50 px-2 py-0.5 text-xs text-muted-foreground">
                  {key.type}
                </span>
                <span className="rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning-text">
                  等待连接
                </span>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <code className="break-all font-mono text-xs text-muted-foreground">{key.rawKey}</code>
                <Button
                  variant="ghost"
                  size="xs"
                  className="shrink-0"
                  onClick={() => key.rawKey && handleCopyKey(key.id, key.rawKey)}
                >
                  {copiedId === key.id ? '已复制' : '复制'}
                </Button>
              </div>
              {key.rawKey && (
                <div className="mt-2">
                  <CommandTemplate keyValue={key.rawKey} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <Dialog open={!!renameTarget} onOpenChange={() => setRenameTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名</DialogTitle>
          </DialogHeader>
          <input
            className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            value={renameValue}
            onChange={(e) => setRenameValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleRename()}
            autoFocus
          />
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button onClick={handleRename}>确认</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmUnbind} onOpenChange={() => setConfirmUnbind(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>解绑控制器</DialogTitle>
            <DialogDescription>
              确定要解绑控制器「{confirmUnbind?.name}」吗？解绑后 Key 将被永久删除。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmUnbind(null)}>取消</Button>
            <Button variant="destructive" onClick={() => confirmUnbind && handleUnbind(confirmUnbind.id)}>
              确认
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!confirmRegenerate} onOpenChange={() => setConfirmRegenerate(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重新生成Key</DialogTitle>
            <DialogDescription>
              重新生成key后，旧key将立即失效，控制器需要使用新key重新连接。是否继续？
            </DialogDescription>
          </DialogHeader>
          <div className="text-sm text-muted-foreground">
            控制器: {confirmRegenerate?.name}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmRegenerate(null)}>取消</Button>
            <Button onClick={handleRegenerate}>确认</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!regeneratedKey} onOpenChange={() => setRegeneratedKey(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新Key已生成</DialogTitle>
            <DialogDescription>
              新Key已生成并复制到剪贴板，请妥善保存。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border bg-muted p-3">
            <code className="break-all font-mono text-sm">{regeneratedKey?.rawKey}</code>
          </div>
          {regeneratedKey?.rawKey && <CommandTemplate keyValue={regeneratedKey.rawKey} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setRegeneratedKey(null)}>关闭</Button>
            <Button onClick={handleCopyRegeneratedKey}>复制Key</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </section>
  )
}
