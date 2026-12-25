import {
  BOT_MEMORY_TOOL_GROUP,
  BOT_TOOL_GROUP_DEFAULT,
  type BotRuntimeMode,
  type BotScope,
} from '../../models/bot.js';
import { createBotError } from './bot-errors.js';

export interface BotToolGroupMeta {
  key: string;
  label: string;
  description: string;
  defaultEnabled: boolean;
  reserved: boolean;
}

const BUILTIN_BOT_TOOL_GROUPS: readonly BotToolGroupMeta[] = [
  {
    key: 'control_plane',
    label: '平台控制面',
    description: '查询/管理工作区、控制器、会话与工作流等控制面能力',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: 'knowledge_base',
    label: '工作区知识库',
    description: '检索与维护工作区平台知识库文档',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: 'workflow_admin',
    label: '工作流管理',
    description: '管理工作流模板、配置工作流与实例调度',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: 'workgroup',
    label: '工作组',
    description: '创建与查看工作组及成员协作',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: 'cloud_host',
    label: '云容器工作负载',
    description: '列出与安装云容器工作负载',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: 'valut',
    label: '密钥库名单',
    description: '查看当前工作区可用密钥名称（不返回明文值）',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: 'custom_tools',
    label: '自定义工具',
    description: '调用工作区级自定义工具目录',
    defaultEnabled: true,
    reserved: false,
  },
  {
    key: BOT_MEMORY_TOOL_GROUP,
    label: 'Bot 长期记忆',
    description: '读写工作区托管 Bot 的独立长期记忆（仅 WORKSPACE + HOSTED 自动并入）',
    defaultEnabled: false,
    reserved: false,
  },
  {
    key: 'browser',
    label: '浏览器工具（预留）',
    description: '预留扩展位，当前版本暂未提供实际工具',
    defaultEnabled: false,
    reserved: true,
  },
];

const extraToolGroupMeta = new Map<string, BotToolGroupMeta>();

export function registerToolGroupMeta(meta: BotToolGroupMeta): void {
  extraToolGroupMeta.set(meta.key, meta);
}

export function listBotToolGroupMetas(): BotToolGroupMeta[] {
  const byKey = new Map<string, BotToolGroupMeta>();
  for (const meta of BUILTIN_BOT_TOOL_GROUPS) byKey.set(meta.key, meta);
  for (const [key, meta] of extraToolGroupMeta.entries()) byKey.set(key, meta);
  return Array.from(byKey.values());
}

export function isKnownBotToolGroup(key: string): boolean {
  return BUILTIN_BOT_TOOL_GROUPS.some((m) => m.key === key) || extraToolGroupMeta.has(key);
}

export function normalizeAndValidateBotToolGroups(
  scope: BotScope,
  runtimeMode: BotRuntimeMode,
  rawGroups?: readonly string[] | null,
): string[] {
  const isWorkspaceHosted = scope === 'WORKSPACE' && runtimeMode === 'HOSTED';
  const allowBotMemory = isWorkspaceHosted;

  const baseGroups = rawGroups == null ? [...BOT_TOOL_GROUP_DEFAULT] : rawGroups;
  const deduped: string[] = [];
  const seen = new Set<string>();

  for (const raw of baseGroups) {
    const group = String(raw).trim();
    if (!group || !isKnownBotToolGroup(group)) {
      throw createBotError(`invalid tool group: ${group}`);
    }
    if (group === BOT_MEMORY_TOOL_GROUP && !allowBotMemory) {
      throw createBotError(`invalid tool group: ${group}`);
    }
    if (!seen.has(group)) {
      seen.add(group);
      deduped.push(group);
    }
  }

  if (isWorkspaceHosted && !seen.has(BOT_MEMORY_TOOL_GROUP)) {
    deduped.push(BOT_MEMORY_TOOL_GROUP);
  }

  return deduped;
}
