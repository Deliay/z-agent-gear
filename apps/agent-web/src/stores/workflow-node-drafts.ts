const STORAGE_PREFIX = 'workflow-node-draft:'
const PREFILL_SEEN_PREFIX = 'workflow-node-prefill-seen:'

/** 草稿存储键：沿用既有持久化键格式，保证刷新后草稿可恢复、无数据迁移 */
export function workflowNodeDraftKey(instanceId: string, nodeId: string): string {
  return `${STORAGE_PREFIX}${instanceId}:${nodeId}`
}

/** 预填「已水合/已主动清空」标记键：持久化以承受刷新，避免回填被用户清空的内容 */
export function workflowNodePrefillSeenKey(instanceId: string, nodeId: string): string {
  return `${PREFILL_SEEN_PREFIX}${instanceId}:${nodeId}`
}

const cache = new Map<string, string>()
const listeners = new Map<string, Set<() => void>>()

function hasStorage(): boolean {
  return typeof localStorage !== 'undefined'
}

function read(key: string): string {
  const cached = cache.get(key)
  if (cached !== undefined) return cached
  const stored = hasStorage() ? localStorage.getItem(key) ?? '' : ''
  cache.set(key, stored)
  return stored
}

function emit(key: string): void {
  const set = listeners.get(key)
  if (!set) return
  for (const listener of set) listener()
}

/**
 * 人类节点审批草稿的模块级 external store（按 `instanceId:nodeId` 键隔离）：
 * - 列表视图内联审批与详情抽屉共用同一份草稿，结构上消除「双草稿不同步」；
 * - 首读惰性从 localStorage 恢复，写入同步持久化；提交成功显式清空；
 * - 供 `useSyncExternalStore` 订阅，同一 key 的多个挂载点实时同步。
 */
export const workflowNodeDrafts = {
  getSnapshot(instanceId: string, nodeId: string): string {
    return read(workflowNodeDraftKey(instanceId, nodeId))
  },

  subscribe(instanceId: string, nodeId: string, listener: () => void): () => void {
    const key = workflowNodeDraftKey(instanceId, nodeId)
    const set = listeners.get(key) ?? new Set<() => void>()
    set.add(listener)
    listeners.set(key, set)
    return () => {
      const current = listeners.get(key)
      if (!current) return
      current.delete(listener)
      if (current.size === 0) listeners.delete(key)
    }
  },

  setDraft(instanceId: string, nodeId: string, value: string): void {
    const key = workflowNodeDraftKey(instanceId, nodeId)
    if (read(key) === value) return
    cache.set(key, value)
    if (hasStorage()) {
      if (value) localStorage.setItem(key, value)
      else localStorage.removeItem(key)
    }
    emit(key)
  },

  clearDraft(instanceId: string, nodeId: string): void {
    const key = workflowNodeDraftKey(instanceId, nodeId)
    cache.set(key, '')
    if (hasStorage()) localStorage.removeItem(key)
    emit(key)
  },

  /** 是否已记录该节点预填水合/清空标记（直接读 localStorage，刷新后仍生效） */
  hasPrefillSeen(instanceId: string, nodeId: string): boolean {
    if (!hasStorage()) return false
    return localStorage.getItem(workflowNodePrefillSeenKey(instanceId, nodeId)) !== null
  },

  markPrefillSeen(instanceId: string, nodeId: string): void {
    if (!hasStorage()) return
    localStorage.setItem(workflowNodePrefillSeenKey(instanceId, nodeId), '1')
  },

  clearPrefillSeen(instanceId: string, nodeId: string): void {
    if (!hasStorage()) return
    localStorage.removeItem(workflowNodePrefillSeenKey(instanceId, nodeId))
  },

  /** 完成/打回成功或服务端清空预填后，一并清理草稿与预填标记 */
  clearDraftAndPrefillSeen(instanceId: string, nodeId: string): void {
    workflowNodeDrafts.clearDraft(instanceId, nodeId)
    workflowNodeDrafts.clearPrefillSeen(instanceId, nodeId)
  },

  /** 测试隔离：清空内存缓存与订阅（不影响 localStorage，调用方按需自行清理） */
  resetForTests(): void {
    cache.clear()
    listeners.clear()
  },
}
