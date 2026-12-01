import { useEffect, useMemo, useRef, useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import { GET_MCP_SERVERS, GET_CONTROLLERS, GET_CUSTOM_MCP_SERVERS } from '@/graphql/queries'
import { SET_CONTROLLER_DEFAULT_MCP } from '@/graphql/mutations'
import type {
  ControllerData,
  CustomMcpServerData,
  SetControllerDefaultMcpMutation,
} from '@/graphql/types'
import { HOME_OVERVIEW } from '@/graphql/home'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'

interface McpServerItem {
  id: string
  name: string
  source: string
  enabled: boolean
  status: string
  /** 派生字段：true = 服务端按会话类型自动注入，用户不可手动勾选 */
  systemAutoInjected?: boolean
}

interface GetMcpServersData {
  mcpServers: McpServerItem[]
}

interface GetCustomMcpServersData {
  customMcpServers: CustomMcpServerData[]
}

const SOURCE_LABELS: Record<string, string> = {
  proxy: '代理注册',
  manual: '远程绑定',
  platform: '平台内置',
}

function parseError(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (message.includes('MCP_SERVER_NOT_SELECTABLE')) return '系统自动注入的平台服务不可手动选择'
  if (message.includes('CUSTOM_MCP_SERVER_NOT_FOUND')) {
    return '所选自定义 MCP 已删除或不可见，请重新选择'
  }
  if (message.includes('MCP_SERVER_NOT_FOUND')) return '所选 MCP 已停用或不存在，请重新选择'
  if (message.includes('Controller not found')) return '控制器不存在或已删除'
  return message || '保存失败，请稍后重试'
}

interface McpDefaultSectionProps {
  controller: ControllerData
}

/**
 * 控制器默认 MCP：新建会话（含 Git 项目自动建会话）默认注入的 MCP 集合。
 * `useAllEnabled` 打开时新 MCP 上线后自动注入；关闭时按勾选列表注入（空 = 不注入）。
 */
export default function McpDefaultSection({ controller }: McpDefaultSectionProps) {
  const { data: mcpData, loading: mcpLoading } = useQuery<GetMcpServersData>(GET_MCP_SERVERS, {
    fetchPolicy: 'cache-and-network',
  })
  // #669：自定义 MCP（工作区级）与个人级注册表 MCP 正交，独立一组候选
  const { data: customMcpData } = useQuery<GetCustomMcpServersData>(GET_CUSTOM_MCP_SERVERS, {
    fetchPolicy: 'cache-and-network',
  })
  const [saveDefaultMcp, { loading: saving }] = useMutation<SetControllerDefaultMcpMutation>(
    SET_CONTROLLER_DEFAULT_MCP,
    {
      refetchQueries: [{ query: GET_CONTROLLERS }, { query: HOME_OVERVIEW }],
    },
  )

  const defaultMcp = controller.defaultMcp ?? null
  const [useAllEnabled, setUseAllEnabled] = useState(defaultMcp?.useAllEnabled !== false)
  const [serverIds, setServerIds] = useState<string[]>(defaultMcp?.serverIds ?? [])
  const [customServerIds, setCustomServerIds] = useState<string[]>(
    defaultMcp?.customMcpServerIds ?? [],
  )
  const [error, setError] = useState<string | null>(null)
  // C-18：用户已编辑但未保存时，后台轮询/父级刷新不得覆盖表单
  const dirtyRef = useRef(false)
  const prevControllerIdRef = useRef(controller.id)

  // 控制器数据刷新后同步服务端权威值（保存成功由 mutation 结果/refetch 驱动）
  const serverIdsKey = (defaultMcp?.serverIds ?? []).join(',')
  const customServerIdsKey = (defaultMcp?.customMcpServerIds ?? []).join(',')
  useEffect(() => {
    // 切换控制器必须强制重置，不能把上一台的脏值/错误带过去
    if (prevControllerIdRef.current !== controller.id) {
      prevControllerIdRef.current = controller.id
      dirtyRef.current = false
    }
    if (dirtyRef.current) return
    setUseAllEnabled(defaultMcp?.useAllEnabled !== false)
    setServerIds(defaultMcp?.serverIds ?? [])
    setCustomServerIds(defaultMcp?.customMcpServerIds ?? [])
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [controller.id, defaultMcp?.useAllEnabled, serverIdsKey, customServerIdsKey])

  const servers = useMemo(
    // 系统自动注入的平台服务（#615）不可手动勾选：只读展示，避免勾选保存报 MCP_SERVER_NOT_SELECTABLE
    () => (mcpData?.mcpServers ?? []).filter((server) => !server.systemAutoInjected),
    [mcpData],
  )
  const autoInjectedServers = useMemo(
    () => (mcpData?.mcpServers ?? []).filter((server) => server.systemAutoInjected),
    [mcpData],
  )
  const enabledServers = servers.filter((server) => server.enabled)
  // #669：工作区级自定义 MCP 作为独立候选组（无 enabled 开关，始终按显式勾选注入）
  const customServers = useMemo(
    () => customMcpData?.customMcpServers ?? [],
    [customMcpData],
  )
  const customServerIdSet = new Set(customServers.map((server) => server.id))
  // 自定义 MCP 列表尚未加载时不得按空集合裁剪，否则保存会误清空既有默认项
  const visibleCustomServerIds =
    customMcpData === undefined
      ? customServerIds
      : customServerIds.filter((id) => customServerIdSet.has(id))
  const staleCustomIds =
    customMcpData === undefined
      ? []
      : customServerIds.filter((id) => !customServerIdSet.has(id))
  // 历史 defaultMcp 可能残留平台自动注入服务 id（曾按旧校验口径保存成功）：读侧统一剔除，
  // 避免保存时再次命中原有 MCP_SERVER_NOT_SELECTABLE，也避免显示为「已删除条目」。
  const autoInjectedIdSet = new Set(autoInjectedServers.map((server) => server.id))
  const visibleServerIds = serverIds.filter((id) => !autoInjectedIdSet.has(id))
  const effectiveSelection = useAllEnabled ? enabledServers.map((s) => s.id) : visibleServerIds
  const staleIds = visibleServerIds.filter((id) => !servers.some((s) => s.id === id))

  const toggleServer = (serverId: string, checked: boolean) => {
    dirtyRef.current = true
    setServerIds((prev) =>
      checked ? [...prev.filter((id) => id !== serverId), serverId] : prev.filter((id) => id !== serverId),
    )
  }

  const toggleCustomServer = (serverId: string, checked: boolean) => {
    dirtyRef.current = true
    setCustomServerIds((prev) =>
      checked ? [...prev.filter((id) => id !== serverId), serverId] : prev.filter((id) => id !== serverId),
    )
  }

  const handleSave = async () => {
    setError(null)
    try {
      const result = await saveDefaultMcp({
        variables: {
          controllerId: controller.id,
          useAllEnabled,
          serverIds: useAllEnabled ? [] : visibleServerIds,
          // 自定义 MCP 与全量开关独立，始终提交显式勾选集合
          customMcpServerIds: visibleCustomServerIds,
        },
      })
      // N-2：保存成功后解除 dirty，并立即回写服务端权威值（不能永久短路同步 effect）
      dirtyRef.current = false
      const saved = result?.data?.setControllerDefaultMcp?.defaultMcp
      if (saved) {
        setUseAllEnabled(saved.useAllEnabled !== false)
        setServerIds(saved.serverIds ?? [])
        setCustomServerIds(saved.customMcpServerIds ?? [])
      }
      setError(null)
      toast.success('已保存，对后续新建会话生效')
    } catch (err) {
      setError(parseError(err))
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>默认 MCP</CardTitle>
        <CardDescription>
          新建会话时默认注入的 MCP 服务；会话内仍可单独调整。Git 项目自动创建的会话同样生效。
          系统自动注入的平台服务不可勾选，仅作展示。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            aria-label="默认注入全部 MCP"
            checked={useAllEnabled}
            onChange={(event) => {
              dirtyRef.current = true
              setUseAllEnabled(event.target.checked)
            }}
            className="mt-0.5 h-4 w-4 shrink-0"
          />
          <span className="min-w-0">
            <span className="block text-sm font-medium">默认注入全部已启用的 MCP</span>
            <span className="block text-xs text-muted-foreground">
              新 MCP 上线后自动注入，无需再次保存
            </span>
          </span>
        </label>

        {useAllEnabled ? (
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm text-muted-foreground">
            {enabledServers.length === 0
              ? '暂无已启用的 MCP 服务'
              : `已启用 ${enabledServers.length} 个 MCP 服务，全部自动注入`}
          </div>
        ) : mcpLoading && !mcpData ? (
          <p className="text-sm text-muted-foreground">正在加载 MCP 服务...</p>
        ) : servers.length === 0 ? (
          <p className="text-sm text-muted-foreground">暂无 MCP 服务</p>
        ) : (
          <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border border-border p-3">
            {servers.map((server) => {
              const checked = effectiveSelection.includes(server.id)
              return (
                <label
                  key={server.id}
                  className={`flex min-w-0 items-center gap-2 ${server.enabled ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                >
                  <input
                    type="checkbox"
                    aria-label={server.name}
                    checked={checked}
                    disabled={!server.enabled}
                    onChange={(event) => toggleServer(server.id, event.target.checked)}
                    className="h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {server.name}
                  </span>
                  <Badge variant="outline" className="shrink-0">
                    {SOURCE_LABELS[server.source] ?? server.source}
                  </Badge>
                  {!server.enabled && (
                    <span className="shrink-0 text-xs text-muted-foreground">已停用</span>
                  )}
                </label>
              )
            })}
          </div>
        )}

        <div className="space-y-2">
          <p className="text-sm font-medium text-foreground">自定义 MCP（工作区）</p>
          <p className="text-xs text-muted-foreground">
            工作区级自定义 MCP，独立于上方全量开关；勾选后新建会话默认注入。
          </p>
          {customMcpData === undefined ? (
            <p className="text-sm text-muted-foreground">正在加载自定义 MCP...</p>
          ) : customServers.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无自定义 MCP</p>
          ) : (
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border p-3">
              {customServers.map((server) => (
                <label key={server.id} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    aria-label={server.name}
                    checked={visibleCustomServerIds.includes(server.id)}
                    onChange={(event) => toggleCustomServer(server.id, event.target.checked)}
                    className="h-4 w-4 shrink-0"
                  />
                  <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                    {server.name}
                  </span>
                  <span className="min-w-0 max-w-[50%] truncate text-xs text-muted-foreground">
                    {server.endpoint}
                  </span>
                </label>
              ))}
            </div>
          )}
          {staleCustomIds.length > 0 && (
            <p className="text-xs text-warning-text">
              已选择的自定义 MCP 中有已删除条目，请重新选择
            </p>
          )}
        </div>

        {autoInjectedServers.length > 0 && (
          <div
            data-testid="platform-auto-injected-servers"
            className="rounded-md border border-border bg-muted/40 p-3"
          >
            <p className="text-sm font-medium text-foreground">系统自动注入</p>
            <p className="mt-1 text-xs text-muted-foreground">
              以下平台服务由会话按类型自动装配，无需也无法在此勾选
            </p>
            <ul className="mt-2 space-y-1">
              {autoInjectedServers.map((server) => (
                <li key={server.id} className="flex min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">
                    {server.name}
                  </span>
                  <Badge variant="outline" className="shrink-0">
                    系统自动注入
                  </Badge>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!useAllEnabled && staleIds.length > 0 && (
          <p className="text-xs text-warning-text">已选择的 MCP 中有已删除条目，请重新选择</p>
        )}
        {!useAllEnabled && visibleServerIds.length === 0 && (
          <p className="text-xs text-muted-foreground">未选择任何 MCP：新建会话不注入 MCP</p>
        )}
        {error && (
          <p role="alert" className="break-words text-sm text-destructive-text">
            {error}
          </p>
        )}

        <div className="flex justify-end">
          <Button type="button" onClick={() => { void handleSave() }} disabled={saving}>
            {saving ? '保存中...' : '保存默认 MCP'}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}
