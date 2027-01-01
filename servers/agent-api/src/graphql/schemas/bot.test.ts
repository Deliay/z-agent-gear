import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { botTypeDefs } from './bot.js';
import { sessionTypeDefs } from './session.js';
import { knowledgeBaseTypeDefs } from './knowledge-base.js';

const BOT_CONTRACT_PATH = resolve(process.cwd(), '../../contracts/bot.graphql');
const SESSION_CONTRACT_PATH = resolve(process.cwd(), '../../contracts/agent-session.graphql');
const KB_CONTRACT_PATH = resolve(process.cwd(), '../../contracts/knowledge-base.graphql');

const COMPARED_DEFINITIONS = [
  'BotScope',
  'BotRuntimeMode',
  'WorkspaceBotMemoryEventAction',
  'Bot',
  'BotToolGroupMeta',
  'WorkspaceBotMemory',
  'ProjectBotMemory',
  'WorkspaceBotMemoryEvent',
  'CreateBotInput',
  'UpdateBotInput',
  'BotOpenSessionErrorCode',
  'OpenBotSessionPayload',
  'DistillBotMemoryPayload',
  'Query',
  'Mutation',
] as const;

const DEFINITION_KINDS: string[] = [
  Kind.OBJECT_TYPE_DEFINITION,
  Kind.INPUT_OBJECT_TYPE_DEFINITION,
  Kind.OBJECT_TYPE_EXTENSION,
  Kind.INPUT_OBJECT_TYPE_EXTENSION,
  Kind.ENUM_TYPE_DEFINITION,
];

function definitionPrint(documentSource: string, name: string): string {
  const document = parse(documentSource);
  const definition = document.definitions.find(
    (entry) =>
      DEFINITION_KINDS.includes(entry.kind) &&
      (entry as { name?: { value: string } }).name?.value === name,
  );
  if (!definition) {
    throw new Error(`${name} not found`);
  }
  return print(definition);
}

describe('bot schema 契约对齐', () => {
  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字段一致', (name) => {
    const contract = readFileSync(BOT_CONTRACT_PATH, 'utf-8');
    expect(definitionPrint(botTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('SessionRuntimeKind 仅在 agent-session.graphql 声明一次', () => {
    const botContract = readFileSync(BOT_CONTRACT_PATH, 'utf-8');
    const sessionContract = readFileSync(SESSION_CONTRACT_PATH, 'utf-8');

    const countEnum = (src: string, name: string) =>
      parse(src).definitions.filter(
        (d) => d.kind === Kind.ENUM_TYPE_DEFINITION && d.name.value === name,
      ).length;

    expect(countEnum(botContract, 'SessionRuntimeKind')).toBe(0);
    expect(countEnum(botTypeDefs, 'SessionRuntimeKind')).toBe(0);
    expect(countEnum(sessionContract, 'SessionRuntimeKind')).toBe(1);
    expect(countEnum(sessionTypeDefs, 'SessionRuntimeKind')).toBe(1);
  });

  it('Session 托管字段可空且包含 runtimeKind / botId', () => {
    const sessionContract = readFileSync(SESSION_CONTRACT_PATH, 'utf-8');
    for (const src of [sessionContract, sessionTypeDefs]) {
      const doc = parse(src);
      const sessionType = doc.definitions.find(
        (d) => d.kind === Kind.OBJECT_TYPE_DEFINITION && d.name.value === 'Session',
      ) as { fields?: Array<{ name: { value: string }; type: { kind: string; name?: { value: string } } }> };
      const byName = new Map((sessionType.fields ?? []).map((f) => [f.name.value, print(f.type as never)]));
      expect(byName.get('runtimeKind')).toBe('SessionRuntimeKind!');
      expect(byName.get('botId')).toBe('ID');
      expect(byName.get('controllerId')).toBe('ID');
      expect(byName.get('controllerName')).toBe('String');
      expect(byName.get('acpServerType')).toBe('String');
    }
  });

  it('RepoKnowledgeBaseSource 包含 ZAG_BOTS', () => {
    const kbContract = readFileSync(KB_CONTRACT_PATH, 'utf-8');
    for (const src of [kbContract, knowledgeBaseTypeDefs]) {
      const doc = parse(src);
      const enumDef = doc.definitions.find(
        (d) => d.kind === Kind.ENUM_TYPE_DEFINITION && d.name.value === 'RepoKnowledgeBaseSource',
      ) as { values?: Array<{ name: { value: string } }> };
      expect((enumDef.values ?? []).map((v) => v.name.value)).toEqual([
        'ZAG',
        'DOCS',
        'DOCS_ROOT',
        'ZAG_BOTS',
      ]);
    }
  });

  it('botModelCandidates 查询签名在契约与 schema 双写一致', () => {
    const contract = readFileSync(BOT_CONTRACT_PATH, 'utf-8');
    const queryPrint = definitionPrint(botTypeDefs, 'Query');
    expect(queryPrint).toBe(definitionPrint(contract, 'Query'));
    expect(queryPrint).toContain('botModelCandidates: [Model!]!');
  });

  it('契约错误白名单注释锚点齐全', () => {
    const contract = readFileSync(BOT_CONTRACT_PATH, 'utf-8');
    for (const token of [
      'Not authenticated',
      'global workspace is read-only',
      'Bot not found',
      'Bot slug already exists',
      'REPO_WRITE_CONFIRMATION_REQUIRED',
      'MEMORY_VERSION_CONFLICT',
      'CONTROLLER_OFFLINE',
      'CLOUD_HOST_WAKE_IN_PROGRESS',
      'CLOUD_HOST_WAKE_FAILED',
      'WORKSPACE_READ_ONLY',
      'MODEL_NOT_FOUND',
      'MODEL_NOT_PRICED',
      'INSUFFICIENT_BALANCE',
      'MODEL_UNAVAILABLE',
      'bot memory tool unavailable',
    ]) {
      expect(contract).toContain(token);
    }
  });
});
