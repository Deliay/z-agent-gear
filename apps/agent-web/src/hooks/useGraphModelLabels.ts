import { useEffect, useMemo, useState } from 'react'
import { useApolloClient } from '@apollo/client/react'
import { GET_ACP_SERVER_OPTIONS } from '@/graphql/queries'
import type { GetAcpServerOptionsQuery } from '@/graphql/types'
import { logger } from '@/lib/logger'

/** Harness 类型 → (modelId → 展示名) */
export type ModelLabelsByHarness = Record<string, Record<string, string>>

const EMPTY: ModelLabelsByHarness = {}

/**
 * 多 Harness 模型显示名解析（提案 §5.8）：
 * - 以节点自身 `agentConfig.acpServerType` 为维度，去重后逐 Harness 查询（Apollo `cache-first`）；
 * - 网络请求数 = 去重后的 Harness 数，不随节点数增长；
 * - 查询失败 / 超时静默降级（由视图模型回退原始 `modelId`），不阻塞画布渲染；
 * - 卸载后丢弃迟到结果，避免无效 setState。
 */
export function useGraphModelLabels(
  controllerId: string | null | undefined,
  acpServerTypes: Array<string | null | undefined>,
): ModelLabelsByHarness {
  const client = useApolloClient()

  // 去重并稳定排序，避免节点顺序变化导致重复请求
  const harnessKey = useMemo(
    () =>
      [...new Set(acpServerTypes.filter((type): type is string => Boolean(type)))].sort().join(','),
    [acpServerTypes],
  )

  const [labels, setLabels] = useState<ModelLabelsByHarness>(EMPTY)

  useEffect(() => {
    const harnesses = harnessKey ? harnessKey.split(',') : []
    if (!controllerId || harnesses.length === 0) {
      setLabels(EMPTY)
      return
    }

    let cancelled = false
    const run = async () => {
      const results = await Promise.all(
        harnesses.map(async (acpServerType) => {
          try {
            const { data } = await client.query<GetAcpServerOptionsQuery>({
              query: GET_ACP_SERVER_OPTIONS,
              variables: { controllerId, acpServerType },
              fetchPolicy: 'cache-first',
            })
            const models: Record<string, string> = {}
            for (const model of data?.acpServerOptions.models ?? []) {
              models[model.id] = model.name
            }
            return [acpServerType, models] as const
          } catch (error) {
            logger.debug(
              {
                acpServerType,
                hasModelId: true,
                err: error instanceof Error ? error.message : String(error),
              },
              'graph.model-label.fallback',
            )
            return [acpServerType, {}] as const
          }
        }),
      )
      if (cancelled) return
      setLabels(Object.fromEntries(results))
    }

    void run()
    return () => {
      cancelled = true
    }
  }, [client, controllerId, harnessKey])

  return labels
}
