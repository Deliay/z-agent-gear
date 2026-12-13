/**
 * 黑板条目复合键解析（展示层，PRD 功能点 1 / 技术提案 §5.1）。
 *
 * 约定格式：
 * - 产物键 `{nodeId}-{nodeName}-产物-{title}`
 * - 打回键 `打回-{nodeId}-{seq}`
 *
 * 解析失败（不匹配 / 字段缺失 / 异常）一律回退原文，保证「不丢信息」优先于「好看」。
 */

export const BLACKBOARD_REJECT_PREFIX = '打回'

const ARTIFACT_KEY_SEPARATOR = '-产物-'

export type BlackboardEntryKeyKind = 'artifact' | 'reject' | 'raw'

export interface ParsedBlackboardKey {
  kind: BlackboardEntryKeyKind
  /** 可读标题（raw 回退原始键） */
  title: string
  /** 来源节点展示名；无法确定时为 null（不展示裸节点 ID） */
  nodeLabel: string | null
  nodeId: string | null
}

function resolveNodeLabel(nodeId: string, inKeyName: string, nodeNameById?: Record<string, string>): string | null {
  const keyName = inKeyName.trim()
  if (keyName) return keyName
  const mapped = nodeNameById?.[nodeId]?.trim()
  return mapped ? mapped : null
}

export function parseBlackboardKey(
  rawKey: string,
  nodeNameById?: Record<string, string>,
): ParsedBlackboardKey {
  const raw = typeof rawKey === 'string' ? rawKey : String(rawKey ?? '')

  const artifactIndex = raw.indexOf(ARTIFACT_KEY_SEPARATOR)
  if (artifactIndex > 0) {
    const prefix = raw.slice(0, artifactIndex)
    const title = raw.slice(artifactIndex + ARTIFACT_KEY_SEPARATOR.length)
    const firstDash = prefix.indexOf('-')
    const nodeId = firstDash === -1 ? prefix : prefix.slice(0, firstDash)
    const inKeyName = firstDash === -1 ? '' : prefix.slice(firstDash + 1)
    if (nodeId && title.trim()) {
      return {
        kind: 'artifact',
        title,
        nodeLabel: resolveNodeLabel(nodeId, inKeyName, nodeNameById),
        nodeId,
      }
    }
  }

  if (raw.startsWith(`${BLACKBOARD_REJECT_PREFIX}-`)) {
    const parts = raw.split('-')
    const nodeId = parts[1] ?? ''
    const seq = parts[2] ?? ''
    if (nodeId && seq.trim()) {
      return {
        kind: 'reject',
        title: `打回记录 ${seq}`,
        nodeLabel: resolveNodeLabel(nodeId, '', nodeNameById),
        nodeId,
      }
    }
  }

  return { kind: 'raw', title: raw, nodeLabel: null, nodeId: null }
}
