import { InMemoryCache } from '@apollo/client';
import type { FieldPolicy } from '@apollo/client/cache';

/**
 * 工作流实例分页连接（`Query.workflowInstances`）的缓存策略。
 *
 * - `keyArgs` 只区分过滤维度，不区分 `first` / `after`：同一列表的所有页写入同一缓存条目；
 * - 首页（无 `after`）替换条目（显式刷新/重新进入时回到第一页）；
 * - 追加页按 id 去重后并入已有 `items`，保留服务端顺序。
 *
 * 这样 `HOME_OVERVIEW` 轮询更新已加载实例实体时，连接读取不会丢失 fetchMore 追加的页。
 */
const workflowInstancesFieldPolicy: FieldPolicy = {
  keyArgs: ['workingDirectoryId', 'controllerId', 'archived'],
  merge(existing, incoming, { args }) {
    if (!incoming) return existing;
    if (!existing || !args?.after) return incoming;
    const existingItems = Array.isArray(existing.items) ? existing.items : [];
    const incomingItems = Array.isArray(incoming.items) ? incoming.items : [];
    // 规范化缓存中的 items 是 { __ref } 引用；兼容未规范化时的 { id } 对象
    const itemKey = (item: { __ref?: string; id?: string } | null | undefined) =>
      item?.__ref ?? item?.id;
    const seen = new Set(existingItems.map(itemKey));
    const items = [...existingItems];
    for (const item of incomingItems) {
      const key = itemKey(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    return { ...incoming, items };
  },
};

/**
 * 自动化执行历史分页连接（`Query.automationRuns`）的缓存策略。
 *
 * - `keyArgs` 仅区分 `triggerId`，不区分 `first` / `after`：同一触发器的各页写入同一缓存条目；
 * - 首页（无 `after`）替换条目（刷新 / 切换触发器回到第一页）；
 * - 追加页按 id 去重后并入已有 `items`，保留服务端倒序顺序。
 *
 * 与 `workflowInstancesFieldPolicy` 同构，支撑 `AutomationRunHistoryList`
 * `fetchMore` 稳定累积历史页，不被触发器/状态刷新覆盖丢失。
 */
const automationRunsFieldPolicy: FieldPolicy = {
  keyArgs: ['triggerId'],
  merge(existing, incoming, { args }) {
    if (!incoming) return existing;
    if (!existing || !args?.after) return incoming;
    const existingItems = Array.isArray(existing.items) ? existing.items : [];
    const incomingItems = Array.isArray(incoming.items) ? incoming.items : [];
    const itemKey = (item: { __ref?: string; id?: string } | null | undefined) =>
      item?.__ref ?? item?.id;
    const seen = new Set(existingItems.map(itemKey));
    const items = [...existingItems];
    for (const item of incomingItems) {
      const key = itemKey(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      items.push(item);
    }
    return { ...incoming, items };
  },
};

/** 创建 agent-web 统一的 Apollo 缓存（含工作流实例与自动化执行历史分页字段策略） */
export function createAgentGearCache(): InMemoryCache {
  return new InMemoryCache({
    typePolicies: {
      NeedsYouItem: {
        keyFields: ['key'],
      },
      Query: {
        fields: {
          workflowInstances: workflowInstancesFieldPolicy,
          automationRuns: automationRunsFieldPolicy,
        },
      },
    },
  });
}
