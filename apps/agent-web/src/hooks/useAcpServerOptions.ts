import { useMutation, useQuery } from '@apollo/client/react'
import { GET_ACP_SERVER_OPTIONS } from '@/graphql/queries'
import { REFRESH_ACP_SERVER_OPTIONS } from '@/graphql/mutations'
import type {
  GetAcpServerOptionsQuery,
  RefreshAcpServerOptionsMutation,
} from '@/graphql/types'

/** 下拉选项（Mode / Model 统一形状） */
export interface AcpServerOption {
  id: string
  name: string
}

export interface UseAcpServerOptionsResult {
  modes: AcpServerOption[]
  models: AcpServerOption[]
  /** 首次探测中（查询未返回或正在刷新） */
  probing: boolean
  /** 主动刷新中 */
  refreshing: boolean
  /** 服务端清缓存重探测后回读同一查询；成功 true，失败 false（不抛错，不阻断字段编辑） */
  refresh: () => Promise<boolean>
}

/**
 * 统一封装某控制器 + Harness 的 Mode / Model 选项探测与刷新：
 * - `controllerId` 或 `acpServerType` 任一为空时跳过查询；
 * - 同一 `controllerId + acpServerType` 复用 Apollo 变量级缓存，不新增轮询。
 */
export function useAcpServerOptions(
  controllerId: string,
  acpServerType: string,
): UseAcpServerOptionsResult {
  const { data, loading, refetch } = useQuery<GetAcpServerOptionsQuery>(
    GET_ACP_SERVER_OPTIONS,
    {
      variables: { controllerId, acpServerType },
      skip: !controllerId || !acpServerType,
    },
  )
  const [refreshOptions, refreshState] = useMutation<RefreshAcpServerOptionsMutation>(
    REFRESH_ACP_SERVER_OPTIONS,
  )
  const refreshing = refreshState?.loading ?? false

  const modes = data?.acpServerOptions?.modes ?? []
  const models = data?.acpServerOptions?.models ?? []
  const probing = Boolean(acpServerType) && (loading || refreshing)

  const refresh = async (): Promise<boolean> => {
    if (!controllerId || !acpServerType || refreshing) return false
    try {
      await refreshOptions({ variables: { controllerId, acpServerType } })
      await refetch()
      return true
    } catch {
      return false
    }
  }

  return { modes, models, probing, refreshing, refresh }
}
