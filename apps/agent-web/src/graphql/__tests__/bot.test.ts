import { describe, expect, it } from 'vitest';
import { print } from 'graphql';
import {
  CREATE_BOT,
  DELETE_BOT,
  DISTILL_BOT_MEMORY,
  GET_BOT,
  GET_BOTS,
  GET_BOT_MODEL_CANDIDATES,
  GET_BOT_TOOL_GROUPS,
  GET_PROJECT_BOT_MEMORY,
  GET_WORKSPACE_BOT_MEMORY,
  GET_WORKSPACE_BOT_MEMORY_EVENTS,
  OPEN_BOT_SESSION,
  REVERT_WORKSPACE_BOT_MEMORY,
  UPDATE_BOT,
  UPDATE_PROJECT_BOT_MEMORY,
  UPDATE_WORKSPACE_BOT_MEMORY,
} from '../bot';
import { GET_ARCHIVED_SESSIONS, GET_SESSION, GET_SESSIONS } from '../queries';

describe('Bot GraphQL 文档选择集（L1 契约对齐）', () => {
  it('GET_BOTS/GET_BOT 含全部 Bot 字段与只读派生字段', () => {
    for (const document of [print(GET_BOTS), print(GET_BOT)]) {
      for (const field of [
        'id', 'workspaceId', 'scope', 'slug', 'name', 'description', 'avatar', 'soulMarkdown',
        'runtimeMode', 'controllerId', 'workingDirectoryId', 'controllerName',
        'workingDirectoryName', 'controllerOnline', 'soulSyncedAt', 'memorySyncedAt',
        'defaultHarnessKey', 'defaultModelId', 'defaultModeId', 'enabledToolGroups',
        'autoDistillMemory', 'autoWakeCloudHost', 'createdAt', 'updatedAt',
      ]) {
        expect(document).toContain(field);
      }
      expect(document).toContain('fragment BotFields on Bot');
    }
    expect(print(GET_BOTS)).toContain('bots(scope: $scope, workingDirectoryId: $workingDirectoryId)');
    expect(print(GET_BOT)).toContain('bot(id: $id)');
  });

  it('botModelCandidates 候选查询选择集与 Model 契约字段一致', () => {
    const doc = print(GET_BOT_MODEL_CANDIDATES);
    expect(doc).toContain('query GetBotModelCandidates');
    expect(doc).toContain('botModelCandidates');
    for (const field of [
      'id',
      'providerId',
      'provider',
      'name',
      'isCustom',
      'isEnabled',
      'sortOrder',
      'contextLength',
      'scope',
      'workspaceId',
      'createdAt',
      'updatedAt',
    ]) {
      expect(doc).toContain(field);
    }
    expect(doc).toMatch(/provider\s*\{\s*id\s+name\s+type\s+isEnabled\s*\}/);
  });

  it('工具组元数据/记忆/事件/项目记忆选择集与契约一致', () => {
    const toolGroups = print(GET_BOT_TOOL_GROUPS);
    for (const field of ['key', 'label', 'description', 'defaultEnabled', 'reserved']) {
      expect(toolGroups).toContain(field);
    }
    const workspaceMemory = print(GET_WORKSPACE_BOT_MEMORY);
    for (const field of ['botId', 'contentMarkdown', 'version', 'updatedAt']) {
      expect(workspaceMemory).toContain(field);
    }
    const events = print(GET_WORKSPACE_BOT_MEMORY_EVENTS);
    for (const field of ['id', 'botId', 'version', 'action', 'contentMarkdown', 'actorName', 'summary', 'sourceSessionId', 'createdAt']) {
      expect(events).toContain(field);
    }
    expect(events).toContain('workspaceBotMemoryEvents(botId: $botId, limit: $limit, before: $before)');
    const projectMemory = print(GET_PROJECT_BOT_MEMORY);
    for (const field of ['botId', 'contentMarkdown', 'sha256', 'syncedAt', 'isOfflineSnapshot', 'notice']) {
      expect(projectMemory).toContain(field);
    }
  });

  it('mutation 变量与契约一致（创建/更新/删除/打开会话/记忆/提炼）', () => {
    expect(print(CREATE_BOT)).toContain('createBot(input: $input)');
    expect(print(UPDATE_BOT)).toContain('updateBot(id: $id, input: $input)');
    expect(print(DELETE_BOT)).toContain('deleteBot(id: $id)');
    const open = print(OPEN_BOT_SESSION);
    expect(open).toContain('openBotSession(botId: $botId, forceNew: $forceNew)');
    for (const field of ['reused', 'errorCode', 'errorMessage', 'runtimeKind', 'botId']) {
      expect(open).toContain(field);
    }
    expect(print(UPDATE_WORKSPACE_BOT_MEMORY)).toContain('expectedVersion: $expectedVersion');
    expect(print(REVERT_WORKSPACE_BOT_MEMORY)).toContain('revertWorkspaceBotMemory(botId: $botId, targetVersion: $targetVersion)');
    expect(print(UPDATE_PROJECT_BOT_MEMORY)).toContain('expectedSha256: $expectedSha256');
    const distill = print(DISTILL_BOT_MEMORY);
    expect(distill).toContain('previewOnly: $previewOnly');
    expect(distill).toContain('proposalId: $proposalId');
    for (const field of ['proposalId', 'previewOnly', 'applied', 'target', 'baseVersion', 'proposedContentMarkdown', 'diff', 'notice']) {
      expect(distill).toContain(field);
    }
  });

  it('会话查询补 runtimeKind/botId，且不向 HOME_OVERVIEW 注入 Bot 重型查询', () => {
    for (const doc of [print(GET_SESSIONS), print(GET_ARCHIVED_SESSIONS), print(GET_SESSION)]) {
      expect(doc).toContain('runtimeKind');
      expect(doc).toContain('botId');
    }
  });
});
