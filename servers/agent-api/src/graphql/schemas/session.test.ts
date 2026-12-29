import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { sessionTypeDefs } from './session.js';
import { Session } from '../../models/session.js';
import { SubagentNode } from '../../models/subagent-node.js';
import { SessionInteraction } from '../../models/session-interaction.js';
import { AcpMessage } from '../../models/acp-message.js';

/**
 * 契约 ↔ 实现枚举对齐（无 mock）：
 *
 * DeepSeek Harness 会话曾漏扩展 agent-api 的 GraphQL / Mongoose 枚举，
 * 单测全 mock 时无法拦截；这里直接解析契约、GraphQL schema 与 Mongoose schema，
 * 任一侧缺失 `deepseek_harness` 都会失败。
 */
function contractAcpServerTypes(): string[] {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );
  const match = contract.match(/enum\s+AcpServerType\s*\{([^}]*)\}/);
  if (!match) throw new Error('enum AcpServerType not found in contracts/agent-session.graphql');
  return match[1]
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

describe('SessionTerminal 契约对齐（Issue #682）', () => {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );

  it('契约包含 SessionTerminal 类型、三枚举与查询/取消字段', () => {
    for (const token of [
      'type SessionTerminal',
      'type CancelSessionTerminalPayload',
      'enum SessionTerminalStatus',
      'enum SessionTerminalCancelState',
      'enum SessionTerminalCancelErrorCode',
      'sessionTerminals(sessionId: ID!): [SessionTerminal!]!',
      'cancelSessionTerminal(sessionId: ID!, terminalId: String!): CancelSessionTerminalPayload!',
    ]) {
      expect(contract).toContain(token);
    }
  });

  it('agent-api 手写 schema 与契约同现', () => {
    const document = parse(sessionTypeDefs);
    const names = document.definitions
      .filter((definition) => 'name' in definition && definition.name)
      .map((definition) => (definition as { name: { value: string } }).name.value);
    for (const name of [
      'SessionTerminal',
      'CancelSessionTerminalPayload',
      'SessionTerminalStatus',
      'SessionTerminalCancelState',
      'SessionTerminalCancelErrorCode',
    ]) {
      expect(names).toContain(name);
    }
    expect(sessionTypeDefs).toContain('sessionTerminals(sessionId: ID!): [SessionTerminal!]!');
    expect(sessionTypeDefs).toContain('cancelSessionTerminal(sessionId: ID!, terminalId: String!): CancelSessionTerminalPayload!');
  });
});

describe('AcpServerType 枚举契约对齐', () => {
  it('contracts/agent-session.graphql 含 deepseek_harness', () => {
    expect(contractAcpServerTypes()).toContain('deepseek_harness');
  });

  it('agent-api GraphQL schema 的 AcpServerType 与契约逐项一致', () => {
    const document = parse(sessionTypeDefs);
    const enumDefinition = document.definitions.find(
      (definition) =>
        definition.kind === Kind.ENUM_TYPE_DEFINITION &&
        definition.name.value === 'AcpServerType',
    );
    expect(enumDefinition).toBeDefined();
    const values = (enumDefinition as { values?: Array<{ name: { value: string } }> }).values ?? [];
    const names = values.map((value) => value.name.value);
    expect(names).toContain('deepseek_harness');
    expect(names).toEqual(contractAcpServerTypes());
  });

  it('agent-api GraphQL schema 的 Session.acpServerType 与入参均为 String', () => {
    const document = parse(sessionTypeDefs);
    const namedType = (type: unknown): string | undefined => {
      let current = type as { kind: string; name?: { value: string }; type?: unknown } | undefined;
      while (current && current.kind !== Kind.NAMED_TYPE) current = current.type as typeof current;
      return current?.name?.value;
    };
    const objectType = document.definitions.find(
      (definition) =>
        definition.kind === Kind.OBJECT_TYPE_DEFINITION &&
        (definition as { name?: { value: string } }).name?.value === 'Session',
    ) as { fields?: Array<{ name: { value: string }; type: unknown }> } | undefined;
    const field = objectType?.fields?.find((entry) => entry.name.value === 'acpServerType');
    expect(namedType(field?.type)).toBe('String');

    const inputType = document.definitions.find(
      (definition) =>
        definition.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION &&
        (definition as { name?: { value: string } }).name?.value === 'CreateSessionInput',
    ) as { fields?: Array<{ name: { value: string }; type: unknown }> } | undefined;
    const inputField = inputType?.fields?.find((entry) => entry.name.value === 'acpServerType');
    expect(namedType(inputField?.type)).toBe('String');
  });

  it('agent-api Mongoose Session.acpServerType 去枚举并加 key 格式约束', () => {
    const path = Session.schema.path('acpServerType') as unknown as {
      enumValues: string[];
      options: { match?: RegExp };
    };
    expect(path.enumValues).toEqual([]);
    expect(path.options.match?.test('deepseek_harness')).toBe(true);
    expect(path.options.match?.test('my_agent')).toBe(true);
    expect(path.options.match?.test('My_Agent')).toBe(false);
  });
});

describe('ModelAccessMode 双写守卫（T-PRVSCHEMA1）', () => {
  function enumValues(source: string, name: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) => entry.kind === Kind.ENUM_TYPE_DEFINITION && (entry as { name?: { value: string } }).name?.value === name,
    );
    expect(definition).toBeDefined();
    return ((definition as { values?: Array<{ name: { value: string } }> }).values ?? []).map(
      (value) => value.name.value,
    );
  }

  it('契约与手写 schema 的 ModelAccessMode 枚举逐项一致', () => {
    const contract = enumValues(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
      'ModelAccessMode',
    );
    expect(contract).toEqual(['PROTOCOL', 'FILE_SYNC', 'FALLBACK']);
    expect(enumValues(sessionTypeDefs, 'ModelAccessMode')).toEqual(contract);
  });

  it('Session.modelAccessMode 在契约与手写 schema 双向同现', () => {
    const contract = readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8');
    expect(contract).toMatch(/modelAccessMode:\s*ModelAccessMode/);
    expect(sessionTypeDefs).toMatch(/modelAccessMode:\s*ModelAccessMode/);
    const path = Session.schema.path('modelAccessMode') as unknown as { enumValues: string[] };
    expect([...path.enumValues].sort()).toEqual(['fallback', 'file-sync', 'protocol']);
  });
});

describe('工作组成员会话只读原因双写守卫（T-WGR-RO）', () => {
  function readonlyReasons(source: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === 'SessionReadOnlyReason',
    );
    expect(definition).toBeDefined();
    const values =
      (definition as { values?: Array<{ name: { value: string } }> }).values ?? [];
    return values.map((value) => value.name.value);
  }

  it('contracts/agent-session.graphql 与手写 schema 均含 WORKGROUP_MEMBER_FAILED', () => {
    const contract = readonlyReasons(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
    );
    const schema = readonlyReasons(sessionTypeDefs);
    expect(contract).toContain('WORKGROUP_MEMBER_FAILED');
    expect(schema).toContain('WORKGROUP_MEMBER_FAILED');
    expect(schema).toEqual(contract);
  });
});

describe('ACP 认证双写守卫（T-AGG1，契约 ↔ 手写 schema）', () => {
  const contractSdl = () =>
    parse(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
    );

  function objectFields(document: ReturnType<typeof parse>, typeName: string) {
    const definition = document.definitions.find(
      (item) => item.kind === Kind.OBJECT_TYPE_DEFINITION && item.name.value === typeName,
    );
    expect(definition).toBeDefined();
    const fields =
      (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
        .fields ?? [];
    return new Map(fields.map((field) => [field.name.value, field]));
  }

  /** `extend type Mutation` 与 `type Mutation` 合并取字段 */
  function mutationFields(document: ReturnType<typeof parse>) {
    const merged = new Map<string, { name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }>();
    for (const definition of document.definitions) {
      const isMutation =
        (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
          definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (definition as { name?: { value: string } }).name?.value === 'Mutation';
      if (!isMutation) continue;
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      for (const field of fields) merged.set(field.name.value, field);
    }
    return merged;
  }

  function describeField(field: { type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }) {
    const args = (field.arguments ?? [])
      .map((argument) => `${argument.name.value}: ${print(argument.type as never)}`)
      .join(', ');
    return `${print(field.type as never)}(${args})`;
  }

  it('AuthenticateSessionPayload 三字段与契约逐项一致（success/authRequired/error）', () => {
    const contractPayload = objectFields(contractSdl(), 'AuthenticateSessionPayload');
    const schemaPayload = objectFields(parse(sessionTypeDefs), 'AuthenticateSessionPayload');

    expect([...schemaPayload.keys()].sort()).toEqual([...contractPayload.keys()].sort());
    expect([...schemaPayload.keys()].sort()).toEqual(['authRequired', 'error', 'success']);
    for (const [name, field] of contractPayload) {
      expect(describeField(schemaPayload.get(name)!)).toBe(describeField(field));
    }
  });

  it('authenticateAcpSession / logoutAcpSession 签名与契约一致', () => {
    const contractMutations = mutationFields(contractSdl());
    const schemaMutations = mutationFields(parse(sessionTypeDefs));

    for (const name of ['authenticateAcpSession', 'logoutAcpSession']) {
      expect(contractMutations.has(name)).toBe(true);
      expect(schemaMutations.has(name)).toBe(true);
      expect(describeField(schemaMutations.get(name)!)).toBe(describeField(contractMutations.get(name)!));
    }
  });
});

describe('CreateSessionInput.customMcpServerIds 契约对齐（Phase 3 / T-CF1）', () => {
  it('契约与 agent-api GraphQL schema 均声明 customMcpServerIds: [ID!]', () => {
    const contract = readFileSync(
      resolve(process.cwd(), '../../contracts/agent-session.graphql'),
      'utf-8',
    );
    // 契约注释里含 `}`：先剔除注释行再切 input 块，避免块被注释截断
    const withoutComments = contract
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    const contractInput = withoutComments.match(/input\s+CreateSessionInput\s*\{([^}]*)\}/);
    expect(contractInput).not.toBeNull();
    expect(contractInput![1]).toMatch(/^\s*customMcpServerIds:\s*\[ID!\]/m);

    const document = parse(sessionTypeDefs);
    const inputDefinition = document.definitions.find(
      (definition) =>
        definition.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION &&
        definition.name.value === 'CreateSessionInput',
    );
    expect(inputDefinition).toBeDefined();
    const fields =
      (inputDefinition as { fields?: Array<{ name: { value: string }; type: unknown }> }).fields ??
      [];
    const field = fields.find((entry) => entry.name.value === 'customMcpServerIds');
    expect(field).toBeDefined();
    expect(print(field!.type as never)).toBe('[ID!]');
  });
});

describe('Review 查询口径契约对齐（T-SR11 双写守卫）', () => {
  function queryField(document: ReturnType<typeof parse>, fieldName: string) {
    const definitions = document.definitions.filter(
      (definition) =>
        (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
          definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (definition as { name?: { value: string } }).name?.value === 'Query',
    );
    for (const definition of definitions) {
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      const field = fields.find((entry) => entry.name.value === fieldName);
      if (field) return field;
    }
    return undefined;
  }

  it('契约与 agent-api schema 均声明 sessionReviews(statuses: [SessionReviewStatus!])', () => {
    const contract = parse(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
    );
    const contractField = queryField(contract, 'sessionReviews');
    expect(contractField).toBeDefined();

    const document = parse(sessionTypeDefs);
    const schemaField = queryField(document, 'sessionReviews');
    expect(schemaField).toBeDefined();

    for (const field of [contractField!, schemaField!]) {
      const arg = field.arguments?.find((entry) => entry.name.value === 'statuses');
      expect(arg).toBeDefined();
      expect(print(arg!.type as never)).toBe('[SessionReviewStatus!]');
    }
  });

  it('契约与 schema 的 sessionTitle 注释口径一致：三类查询统一补齐', () => {
    const contract = readFileSync(
      resolve(process.cwd(), '../../contracts/agent-session.graphql'),
      'utf-8',
    );
    const wording = 'homeOverview.sessionReviews / sessionReview(id) / sessionReviews 查询统一补齐';
    expect(contract).toContain(wording);
    expect(sessionTypeDefs).toContain(wording);
  });
});

describe('Review 背景与用户取消契约对齐（T-RXP7 双写守卫）', () => {
  function objectFields(document: ReturnType<typeof parse>, typeName: string) {
    const definition = document.definitions.find(
      (item) => item.kind === Kind.OBJECT_TYPE_DEFINITION && item.name.value === typeName,
    );
    expect(definition).toBeDefined();
    const fields =
      (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
        .fields ?? [];
    return new Map(fields.map((field) => [field.name.value, field]));
  }

  function mutationFields(document: ReturnType<typeof parse>) {
    const merged = new Map<string, { name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }>();
    for (const definition of document.definitions) {
      const isMutation =
        (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
          definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (definition as { name?: { value: string } }).name?.value === 'Mutation';
      if (!isMutation) continue;
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      for (const field of fields) merged.set(field.name.value, field);
    }
    return merged;
  }

  function describeField(field: { type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }) {
    const args = (field.arguments ?? [])
      .map((argument) => `${argument.name.value}: ${print(argument.type as never)}`)
      .join(', ');
    return `${print(field.type as never)}(${args})`;
  }

  it('SessionReview.summary 在契约与手写 schema 双写同现且可空', () => {
    const contract = parse(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
    );
    const contractFields = objectFields(contract, 'SessionReview');
    const schemaFields = objectFields(parse(sessionTypeDefs), 'SessionReview');

    expect(contractFields.has('summary')).toBe(true);
    expect(schemaFields.has('summary')).toBe(true);
    expect(print(contractFields.get('summary')!.type as never)).toBe('String');
    expect(print(schemaFields.get('summary')!.type as never)).toBe('String');
  });

  it('cancelSessionReview 签名在契约与手写 schema 逐项一致', () => {
    const contract = parse(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
    );
    const contractMutation = mutationFields(contract).get('cancelSessionReview');
    const schemaMutation = mutationFields(parse(sessionTypeDefs)).get('cancelSessionReview');

    expect(contractMutation).toBeDefined();
    expect(schemaMutation).toBeDefined();
    expect(describeField(contractMutation!)).toBe('SessionReview!(id: ID!)');
    expect(describeField(schemaMutation!)).toBe(describeField(contractMutation!));
  });

  it('user_cancelled 取消原因与终态注释在契约与手写 schema 同现', () => {
    const contract = readFileSync(
      resolve(process.cwd(), '../../contracts/agent-session.graphql'),
      'utf-8',
    );
    for (const sdl of [contract, sessionTypeDefs]) {
      expect(sdl).toContain('timeout | session_closed | user_cancelled');
      expect(sdl).toContain('用户取消');
    }
  });
});

describe('CreateSessionInput.additionalDirectories 契约对齐（T-ADIR schema 双写守卫）', () => {
  it('契约与 agent-api GraphQL schema 均声明 additionalDirectories: [String!]', () => {
    const contract = readFileSync(
      resolve(process.cwd(), '../../contracts/agent-session.graphql'),
      'utf-8',
    );
    // 契约注释里含 `}`：先剔除注释行再切 input 块，避免块被注释截断
    const withoutComments = contract
      .split(/\r?\n/)
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    const contractInput = withoutComments.match(/input\s+CreateSessionInput\s*\{([^}]*)\}/);
    expect(contractInput).not.toBeNull();
    expect(contractInput![1]).toMatch(/^\s*additionalDirectories:\s*\[String!\]/m);

    const document = parse(sessionTypeDefs);
    const inputDefinition = document.definitions.find(
      (definition) =>
        definition.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION &&
        definition.name.value === 'CreateSessionInput',
    );
    expect(inputDefinition).toBeDefined();
    const fields =
      (inputDefinition as { fields?: Array<{ name: { value: string }; type: unknown }> }).fields ??
      [];
    const field = fields.find((entry) => entry.name.value === 'additionalDirectories');
    expect(field).toBeDefined();
    expect(print(field!.type as never)).toBe('[String!]');
  });
});

describe('原生 Subagent 子会话树契约双写守卫（T-SAGSCHEMA1）', () => {
  const contractSdl = () =>
    parse(
      readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'),
    );

  function typeFields(document: ReturnType<typeof parse>, typeName: string) {
    const definition = document.definitions.find(
      (item) =>
        (item.kind === Kind.OBJECT_TYPE_DEFINITION ||
          item.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        item.name.value === typeName,
    );
    expect(definition).toBeDefined();
    return new Map(
      (
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? []
      ).map((field) => [field.name.value, field]),
    );
  }

  function queryField(document: ReturnType<typeof parse>, name: string) {
    const definitions = document.definitions.filter(
      (item) =>
        (item.kind === Kind.OBJECT_TYPE_DEFINITION ||
          item.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        item.name.value === 'Query',
    );
    for (const definition of definitions) {
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      const field = fields.find((entry) => entry.name.value === name);
      if (field) return field;
    }
    return undefined;
  }

  function enumValues(document: ReturnType<typeof parse>, name: string) {
    const definition = document.definitions.find(
      (item) => item.kind === Kind.ENUM_TYPE_DEFINITION && item.name.value === name,
    );
    expect(definition).toBeDefined();
    return ((definition as { values?: Array<{ name: { value: string } }> }).values ?? []).map(
      (value) => value.name.value,
    );
  }

  it('SubagentState 枚举与 SubagentNode 字段契约/手写双向一致', () => {
    expect(enumValues(contractSdl(), 'SubagentState')).toEqual(
      enumValues(parse(sessionTypeDefs), 'SubagentState'),
    );
    const contract = typeFields(contractSdl(), 'SubagentNode');
    const schema = typeFields(parse(sessionTypeDefs), 'SubagentNode');
    expect([...schema.keys()].sort()).toEqual([...contract.keys()].sort());
    for (const [name, field] of contract) {
      expect(print(schema.get(name)!.type as never)).toBe(print(field.type as never));
    }
  });

  it('sessionSubagents 与 sessionMessages(subagentId) 契约/手写双向一致', () => {
    for (const document of [contractSdl(), parse(sessionTypeDefs)]) {
      const subagents = queryField(document, 'sessionSubagents');
      expect(subagents).toBeDefined();
      expect(print(subagents!.type as never)).toBe('[SubagentNode!]!');
      const messages = queryField(document, 'sessionMessages');
      const arg = messages?.arguments?.find((entry) => entry.name.value === 'subagentId');
      expect(arg).toBeDefined();
      expect(print(arg!.type as never)).toBe('String');
    }
  });

  it('AcpMessage / SessionInteraction 增量字段契约、手写 schema 与 Mongoose 模型三方同现', () => {
    for (const document of [contractSdl(), parse(sessionTypeDefs)]) {
      const message = typeFields(document, 'AcpMessage');
      expect(print(message.get('subagentId')!.type as never)).toBe('String');
      expect(print(message.get('subagentPath')!.type as never)).toBe('[String!]!');
      const interaction = typeFields(document, 'SessionInteraction');
      expect(print(interaction.get('subagentId')!.type as never)).toBe('String');
    }
    expect(SubagentNode.schema.path('subagentId')).toBeDefined();
    expect(SubagentNode.schema.path('path')).toBeDefined();
    expect(SessionInteraction.schema.path('subagentId')).toBeDefined();
  });
});

describe('ACP 会话体验增强契约双写守卫（T-SXPSCH1，先红）', () => {
  const contractSource = () =>
    readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8');

  const contractSdl = () => parse(contractSource());

  function mutationFieldsOf(document: ReturnType<typeof parse>) {
    const merged = new Map<string, { name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }>();
    for (const definition of document.definitions) {
      const isMutation =
        (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
          definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (definition as { name?: { value: string } }).name?.value === 'Mutation';
      if (!isMutation) continue;
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      for (const field of fields) merged.set(field.name.value, field);
    }
    return merged;
  }

  function describeFieldOf(field: { type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }) {
    const args = (field.arguments ?? [])
      .map((argument) => `${argument.name.value}: ${print(argument.type as never)}`)
      .join(', ');
    return `${print(field.type as never)}(${args})`;
  }

  function enumNames(source: string, name: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === name,
    );
    expect(definition, `enum ${name}`).toBeDefined();
    return ((definition as { values?: Array<{ name: { value: string } }> }).values ?? []).map(
      (value) => value.name.value,
    );
  }

  function objectFieldNames(source: string, typeName: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        (entry.kind === Kind.OBJECT_TYPE_DEFINITION ||
          entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION) &&
        (entry as { name?: { value: string } }).name?.value === typeName,
    );
    expect(definition, `type ${typeName}`).toBeDefined();
    return (
      ((definition as { fields?: Array<{ name: { value: string } }> }).fields ?? []) as Array<{
        name: { value: string };
      }>
    ).map((field) => field.name.value);
  }

  it('AcpMessageType：契约含 compaction/notice，手写 schema 与契约逐项一致', () => {
    const contract = enumNames(contractSource(), 'AcpMessageType');
    expect(contract).toContain('compaction');
    expect(contract).toContain('notice');
    expect(contract).toContain('plan');
    expect(enumNames(sessionTypeDefs, 'AcpMessageType')).toEqual(contract);
  });

  it('AcpMessage Mongoose type 枚举与契约 AcpMessageType 一致（含 compaction/notice/permission_request）', () => {
    const path = AcpMessage.schema.path('type') as unknown as { enumValues: string[] };
    expect(path.enumValues).toContain('compaction');
    expect(path.enumValues).toContain('notice');
    expect(path.enumValues).toContain('permission_request');
    expect([...path.enumValues].sort()).toEqual([...enumNames(contractSource(), 'AcpMessageType')].sort());
  });

  it('SessionPlanType 与 SessionPlan 字段契约 ↔ 手写 schema 一致', () => {
    expect(enumNames(sessionTypeDefs, 'SessionPlanType')).toEqual(
      enumNames(contractSource(), 'SessionPlanType'),
    );
    expect([...objectFieldNames(sessionTypeDefs, 'SessionPlan')].sort()).toEqual(
      [...objectFieldNames(contractSource(), 'SessionPlan')].sort(),
    );
    expect([...objectFieldNames(sessionTypeDefs, 'SessionPlanEntry')].sort()).toEqual(
      [...objectFieldNames(contractSource(), 'SessionPlanEntry')].sort(),
    );
  });

  it('Session.plans/forkedFromSessionId/systemPrompt 双向同现', () => {
    const contract = contractSource();
    for (const field of ['plans', 'forkedFromSessionId', 'systemPrompt']) {
      expect(contract).toMatch(new RegExp(`\\b${field}:`));
      expect(sessionTypeDefs).toMatch(new RegExp(`\\b${field}:`));
      expect(objectFieldNames(sessionTypeDefs, 'Session')).toContain(field);
    }
    expect(objectFieldNames(sessionTypeDefs, 'Session')).toContain('plans');
  });

  it('CreateSessionInput.systemPrompt 双向同现', () => {
    expect(objectFieldNames(contractSource(), 'CreateSessionInput')).toContain('systemPrompt');
    expect(objectFieldNames(sessionTypeDefs, 'CreateSessionInput')).toContain('systemPrompt');
  });

  it('forkSession / updateSessionTitle Mutation 与 Payload 契约 ↔ 手写 schema 一致', () => {
    const contractMutations = mutationFieldsOf(contractSdl());
    const schemaMutations = mutationFieldsOf(parse(sessionTypeDefs));
    for (const name of ['forkSession', 'updateSessionTitle']) {
      expect(contractMutations.has(name), name).toBe(true);
      expect(schemaMutations.has(name), name).toBe(true);
      expect(describeFieldOf(schemaMutations.get(name)!)).toBe(describeFieldOf(contractMutations.get(name)!));
    }
    expect([...objectFieldNames(sessionTypeDefs, 'ForkSessionPayload')].sort()).toEqual(
      [...objectFieldNames(contractSource(), 'ForkSessionPayload')].sort(),
    );
    expect([...objectFieldNames(sessionTypeDefs, 'UpdateSessionTitlePayload')].sort()).toEqual(
      [...objectFieldNames(contractSource(), 'UpdateSessionTitlePayload')].sort(),
    );
  });
});

describe('待发队列契约双写守卫（T-PQSEQ1，Issue #720）', () => {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );

  function findQueueDefinition(source: string, name: string): any {
    const document = parse(source);
    return document.definitions.find((item: any) => item?.name?.value === name);
  }

  function queueEnumValues(source: string, name: string): string[] {
    const definition = findQueueDefinition(source, name);
    if (!definition?.values) throw new Error(`enum ${name} not found`);
    return definition.values.map((value: any) => value.name.value);
  }

  function queueFieldSignature(source: string, parent: string, field: string): string {
    const definition = findQueueDefinition(source, parent);
    if (!definition?.fields) throw new Error(`${parent}.${field} not found`);
    const target = definition.fields.find((item: any) => item.name.value === field);
    if (!target) throw new Error(`${parent}.${field} not found`);
    return print(target);
  }

  it('两枚举取值契约 ↔ 手写 schema 逐字一致', () => {
    for (const name of ['QueuedPromptMode', 'QueuedPromptStatus']) {
      expect(queueEnumValues(sessionTypeDefs, name)).toEqual(queueEnumValues(contract, name));
    }
    expect(queueEnumValues(contract, 'QueuedPromptMode')).toEqual(['QUEUE', 'STEER']);
    expect(queueEnumValues(contract, 'QueuedPromptStatus')).toEqual(['PENDING', 'DISPATCHING', 'CANCELLED']);
  });

  it('QueuedPrompt / PromptPart 字段签名契约 ↔ 手写 schema 一致', () => {
    for (const [parent, field] of [
      ['QueuedPrompt', 'content'],
      ['QueuedPrompt', 'parts'],
      ['QueuedPrompt', 'mode'],
      ['QueuedPrompt', 'status'],
      ['QueuedPrompt', 'error'],
      ['PromptPart', 'type'],
      ['PromptPart', 'data'],
      ['PromptPart', 'uri'],
      ['PromptPart', 'size'],
    ] as const) {
      expect(queueFieldSignature(sessionTypeDefs, parent, field)).toBe(
        queueFieldSignature(contract, parent, field),
      );
    }
  });

  it('Session.queuedPrompts 与 queuedPrompt Query 双向同现', () => {
    expect(queueFieldSignature(contract, 'Session', 'queuedPrompts')).toBe(
      queueFieldSignature(sessionTypeDefs, 'Session', 'queuedPrompts'),
    );
    expect(queueFieldSignature(contract, 'Query', 'queuedPrompt')).toBe(
      queueFieldSignature(sessionTypeDefs, 'Query', 'queuedPrompt'),
    );
  });

  it('5 个队列 Mutation 签名逐字一致', () => {
    for (const name of [
      'enqueueSessionPrompt',
      'updateQueuedPrompt',
      'removeQueuedPrompt',
      'steerSession',
      'dispatchQueuedPrompt',
    ]) {
      expect(queueFieldSignature(sessionTypeDefs, 'Mutation', name)).toBe(
        queueFieldSignature(contract, 'Mutation', name),
      );
    }
  });

  it('Mongoose SessionQueuedPrompt enumValues 与契约三方一致', async () => {
    const { SessionQueuedPrompt } = await import('../../models/session-queued-prompt.js');
    expect((SessionQueuedPrompt.schema.path('mode') as any).enumValues).toEqual(
      queueEnumValues(contract, 'QueuedPromptMode'),
    );
    expect((SessionQueuedPrompt.schema.path('status') as any).enumValues).toEqual(
      queueEnumValues(contract, 'QueuedPromptStatus'),
    );
  });
});

describe('轮次快照契约双写守卫（T-CKSEQ1，Issue #721）', () => {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );

  function enumValues(source: string, name: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === name,
    );
    expect(definition).toBeDefined();
    return ((definition as { values?: Array<{ name: { value: string } }> }).values ?? []).map(
      (value) => value.name.value,
    );
  }

  function objectFields(source: string, typeName: string): Map<string, string> {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.OBJECT_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === typeName,
    );
    expect(definition).toBeDefined();
    const fields =
      (definition as { fields?: Array<{ name: { value: string }; type: unknown }> }).fields ?? [];
    return new Map(fields.map((field) => [field.name.value, print(field.type as never)]));
  }

  function operationFields(source: string, parent: 'Query' | 'Mutation'): Map<string, string> {
    const document = parse(source);
    const merged = new Map<string, string>();
    for (const definition of document.definitions) {
      const isParent =
        (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
          definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (definition as { name?: { value: string } }).name?.value === parent;
      if (!isParent) continue;
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      for (const field of fields) {
        const args = (field.arguments ?? [])
          .map((argument) => `${argument.name.value}: ${print(argument.type as never)}`)
          .join(', ');
        merged.set(field.name.value, `${print(field.type as never)}(${args})`);
      }
    }
    return merged;
  }

  it('CheckpointRevertMode / CheckpointFileChangeType 契约与手写 schema 逐项一致', () => {
    for (const name of ['CheckpointRevertMode', 'CheckpointFileChangeType']) {
      expect(enumValues(sessionTypeDefs, name)).toEqual(enumValues(contract, name));
    }
    expect(enumValues(contract, 'CheckpointRevertMode')).toEqual([
      'CODE_ONLY',
      'CODE_AND_CONVERSATION',
    ]);
    expect(enumValues(contract, 'CheckpointFileChangeType')).toEqual([
      'modified',
      'added',
      'deleted',
    ]);
  });

  it('SessionCheckpoint / CheckpointRevertPreview / CheckpointRevertFile / RevertCheckpointPayload 字段集与类型一致', () => {
    for (const typeName of [
      'SessionCheckpoint',
      'CheckpointRevertPreview',
      'CheckpointRevertFile',
      'RevertCheckpointPayload',
    ]) {
      expect([...objectFields(sessionTypeDefs, typeName).entries()].sort()).toEqual(
        [...objectFields(contract, typeName).entries()].sort(),
      );
    }
  });

  it('AcpMessage 增 checkpointId / reverted 且契约与手写 schema 同现', () => {
    for (const source of [contract, sessionTypeDefs]) {
      const fields = objectFields(source, 'AcpMessage');
      expect(fields.get('checkpointId')).toBe('ID');
      expect(fields.get('reverted')).toBe('Boolean!');
    }
  });

  it('Query/Mutation 签名与契约逐字一致', () => {
    for (const [parent, names] of [
      ['Query', ['sessionCheckpoints', 'previewCheckpointRevert']],
      ['Mutation', ['revertSessionToCheckpoint', 'undoCheckpointRevert']],
    ] as const) {
      const contractFields = operationFields(contract, parent);
      const schemaFields = operationFields(sessionTypeDefs, parent);
      for (const name of names) {
        expect(schemaFields.get(name)).toBe(contractFields.get(name));
      }
    }
  });

  it('Mongoose SessionCheckpoint 枚举与索引定义三方对齐', async () => {
    const { SessionCheckpoint } = await import('../../models/session-checkpoint.js');
    expect((SessionCheckpoint.schema.path('revertMode') as any).enumValues).toEqual(
      enumValues(contract, 'CheckpointRevertMode'),
    );
    const indexes = SessionCheckpoint.schema.indexes();
    const unique = indexes.find(([keys]) => keys.sessionId === 1 && keys.turnSeq === -1);
    expect(unique?.[1]?.unique).toBe(true);
  });
});

describe('会话内 Git 变更总览契约双写守卫（T-GDCSEQ1）', () => {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );

  function enumValues(source: string, name: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === name,
    );
    if (!definition) return [];
    return (
      (definition as { values?: Array<{ name: { value: string } }> }).values ?? []
    ).map((value) => value.name.value);
  }

  it('三枚举取值逐字双向同现', () => {
    for (const name of ['GitDiffScope', 'GitFileChangeType', 'GitErrorCode']) {
      const fromContract = enumValues(contract, name);
      expect(fromContract.length).toBeGreaterThan(0);
      expect(enumValues(sessionTypeDefs, name)).toEqual(fromContract);
    }
    expect(enumValues(contract, 'GitDiffScope')).toEqual([
      'WORKING_TREE',
      'VS_BASE',
      'CHECKPOINT_RANGE',
    ]);
    expect(enumValues(contract, 'GitFileChangeType')).toEqual([
      'modified',
      'added',
      'deleted',
      'renamed',
      'untracked',
    ]);
    expect(enumValues(contract, 'GitErrorCode')).toContain('PUSH_DEFAULT_BRANCH_BLOCKED');
    expect(enumValues(contract, 'GitErrorCode')).toContain('INSUFFICIENT_BALANCE');
  });

  it('十类型字段名与类型集在契约与手写 schema 同现', () => {
    const contractDocument = parse(contract);
    const schemaDocument = parse(sessionTypeDefs);
    const fieldMap = (document: ReturnType<typeof parse>, name: string): Record<string, string> => {
      const definition = document.definitions.find(
        (entry) =>
          entry.kind === Kind.OBJECT_TYPE_DEFINITION &&
          (entry as { name?: { value: string } }).name?.value === name,
      ) as { fields?: Array<{ name: { value: string }; type: unknown }> } | undefined;
      const result: Record<string, string> = {};
      for (const field of definition?.fields ?? []) {
        result[field.name.value] = print(field.type as never);
      }
      return result;
    };

    for (const name of [
      'GitFileEntry',
      'SessionGitStatus',
      'GitDiffFileSummary',
      'SessionGitDiff',
      'GeneratedCommitMessage',
      'SessionPullRequest',
      'StageGitFilesPayload',
      'CommitChangesPayload',
      'PushBranchPayload',
      'CreatePrPayload',
    ]) {
      expect(fieldMap(contractDocument, name)).toEqual(fieldMap(schemaDocument, name));
    }
  });

  it('3 Query / 5 Mutation 签名在契约与手写 schema 同现', () => {
    for (const token of [
      'sessionGitStatus(sessionId: ID!): SessionGitStatus!',
      'sessionGitDiff(',
      'sessionPullRequest(sessionId: ID!): SessionPullRequest',
      'generateSessionCommitMessage(sessionId: ID!, scope: GitDiffScope = WORKING_TREE): GeneratedCommitMessage!',
      'stageSessionGitFiles(sessionId: ID!, paths: [String!]!, staged: Boolean!): StageGitFilesPayload!',
      'commitSessionChanges(sessionId: ID!, message: String!, stageAll: Boolean = true): CommitChangesPayload!',
      'pushSessionBranch(sessionId: ID!): PushBranchPayload!',
      'createSessionPullRequest(',
    ]) {
      expect(contract).toContain(token);
      expect(sessionTypeDefs.replace(/\s+/g, ' ')).toContain(token.replace(/\s+/g, ' '));
    }
  });
});

describe('交互式 PTY 令牌契约双写守卫（T-PTYSEQ1）', () => {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );

  function objectFields(document: ReturnType<typeof parse>, typeName: string) {
    const definition = document.definitions.find(
      (item) => item.kind === Kind.OBJECT_TYPE_DEFINITION && item.name.value === typeName,
    );
    expect(definition).toBeDefined();
    const fields =
      (definition as { fields?: Array<{ name: { value: string }; type: unknown }> }).fields ?? [];
    return new Map(fields.map((field) => [field.name.value, field]));
  }

  function mutationFields(document: ReturnType<typeof parse>) {
    const merged = new Map<string, { name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }>();
    for (const definition of document.definitions) {
      const isMutation =
        (definition.kind === Kind.OBJECT_TYPE_DEFINITION ||
          definition.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (definition as { name?: { value: string } }).name?.value === 'Mutation';
      if (!isMutation) continue;
      const fields =
        (definition as { fields?: Array<{ name: { value: string }; type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }> })
          .fields ?? [];
      for (const field of fields) merged.set(field.name.value, field);
    }
    return merged;
  }

  function describeField(field: { type: unknown; arguments?: Array<{ name: { value: string }; type: unknown }> }) {
    const args = (field.arguments ?? [])
      .map((argument) => `${argument.name.value}: ${print(argument.type as never)}`)
      .join(', ');
    return `${print(field.type as never)}(${args})`;
  }

  it('SessionPtyToken 七字段与契约逐项一致', () => {
    const contractFields = objectFields(parse(contract), 'SessionPtyToken');
    const schemaFields = objectFields(parse(sessionTypeDefs), 'SessionPtyToken');
    expect([...schemaFields.keys()].sort()).toEqual([...contractFields.keys()].sort());
    expect([...schemaFields.keys()].sort()).toEqual([
      'attach',
      'controllerId',
      'cwd',
      'endpoint',
      'expiresAt',
      'launchMode',
      'ptyId',
      'sessionId',
      'token',
    ]);
    for (const [name, field] of contractFields) {
      expect(describeField(schemaFields.get(name)!)).toBe(describeField(field));
    }
  });

  it('Session.ptyAvailable: Boolean! 在契约与手写 schema 双向同现', () => {
    const contractField = objectFields(parse(contract), 'Session').get('ptyAvailable');
    const schemaField = objectFields(parse(sessionTypeDefs), 'Session').get('ptyAvailable');
    expect(contractField).toBeDefined();
    expect(schemaField).toBeDefined();
    expect(describeField(schemaField!)).toBe('Boolean!()');
    expect(describeField(contractField!)).toBe(describeField(schemaField!));
  });

  it('createSessionPtyToken(sessionId: ID!): SessionPtyToken! 签名逐字一致', () => {
    const contractMutation = mutationFields(parse(contract)).get('createSessionPtyToken');
    const schemaMutation = mutationFields(parse(sessionTypeDefs)).get('createSessionPtyToken');
    expect(contractMutation).toBeDefined();
    expect(schemaMutation).toBeDefined();
    expect(describeField(schemaMutation!)).toBe('SessionPtyToken!(sessionId: ID!)');
    expect(describeField(schemaMutation!)).toBe(describeField(contractMutation!));
  });
});

describe('跨 Harness 会话接力契约双写守卫（T-HOFC1，Issue #726）', () => {
  const contract = readFileSync(
    resolve(process.cwd(), '../../contracts/agent-session.graphql'),
    'utf-8',
  );

  function definitionOf(source: string, kind: Kind, name: string): any {
    const document = parse(source);
    return document.definitions.find(
      (entry) => entry.kind === kind && (entry as { name?: { value: string } }).name?.value === name,
    );
  }

  function inputFieldSignatures(source: string, name: string): string[] {
    const definition = definitionOf(source, Kind.INPUT_OBJECT_TYPE_DEFINITION, name);
    expect(definition, `input ${name}`).toBeDefined();
    return (definition.fields ?? []).map((field: any) => print(field));
  }

  it('HandoffContextStrategy 三取值契约 ↔ 手写 schema 逐字一致', () => {
    const contractEnum = definitionOf(contract, Kind.ENUM_TYPE_DEFINITION, 'HandoffContextStrategy');
    const schemaEnum = definitionOf(sessionTypeDefs, Kind.ENUM_TYPE_DEFINITION, 'HandoffContextStrategy');
    expect(contractEnum).toBeDefined();
    expect(schemaEnum).toBeDefined();
    expect(schemaEnum.values.map((value: any) => value.name.value)).toEqual([
      'SUMMARY',
      'RECENT_TURNS',
      'HYBRID',
    ]);
    expect(schemaEnum.values.map((value: any) => value.name.value)).toEqual(
      contractEnum.values.map((value: any) => value.name.value),
    );
  });

  it('HandoffSessionInput 字段名/类型/默认值契约 ↔ 手写 schema 逐字一致', () => {
    expect(inputFieldSignatures(sessionTypeDefs, 'HandoffSessionInput')).toEqual(
      inputFieldSignatures(contract, 'HandoffSessionInput'),
    );
  });

  it('handoffSession(input: HandoffSessionInput!): CreateSessionPayload! 签名逐字一致', () => {
    const collect = (source: string) => {
      const document = parse(source);
      const merged = new Map<string, any>();
      for (const entry of document.definitions) {
        const isMutation =
          (entry.kind === Kind.OBJECT_TYPE_DEFINITION || entry.kind === Kind.OBJECT_TYPE_EXTENSION) &&
          (entry as { name?: { value: string } }).name?.value === 'Mutation';
        if (!isMutation) continue;
        for (const field of (entry as any).fields ?? []) merged.set(field.name.value, field);
      }
      return merged;
    };
    const describeFieldOf = (field: any) => {
      const args = (field.arguments ?? [])
        .map((argument: any) => `${argument.name.value}: ${print(argument.type)}`)
        .join(', ');
      return `${print(field.type)}(${args})`;
    };
    const contractMutation = collect(contract).get('handoffSession');
    const schemaMutation = collect(sessionTypeDefs).get('handoffSession');
    expect(contractMutation).toBeDefined();
    expect(schemaMutation).toBeDefined();
    expect(describeFieldOf(schemaMutation)).toBe('CreateSessionPayload!(input: HandoffSessionInput!)');
    expect(describeFieldOf(schemaMutation)).toBe(describeFieldOf(contractMutation));
  });

  it('Session.handedOffFromSessionId 契约 ↔ 手写 schema 双向同现', () => {
    const sessionOf = (source: string) =>
      definitionOf(source, Kind.OBJECT_TYPE_DEFINITION, 'Session') ??
      definitionOf(source, Kind.OBJECT_TYPE_EXTENSION, 'Session');
    const fieldOf = (source: string) =>
      (sessionOf(source).fields ?? []).find(
        (field: any) => field.name.value === 'handedOffFromSessionId',
      );
    expect(fieldOf(contract), 'contract Session.handedOffFromSessionId').toBeDefined();
    expect(fieldOf(sessionTypeDefs), 'schema Session.handedOffFromSessionId').toBeDefined();
    expect(print(fieldOf(sessionTypeDefs).type)).toBe(print(fieldOf(contract).type));
    expect(print(fieldOf(sessionTypeDefs).type)).toBe('ID');
  });
});

describe('工作目录命名契约双写守卫（#482）', () => {
  const contract = () =>
    readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8');

  function namesOf(source: string, typeName: string): string[] {
    const document = parse(source);
    const definition = document.definitions.find(
      (entry) =>
        (entry.kind === Kind.OBJECT_TYPE_DEFINITION ||
          entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION) &&
        (entry as { name?: { value: string } }).name?.value === typeName,
    );
    expect(definition, `type ${typeName}`).toBeDefined();
    return (
      ((definition as { fields?: Array<{ name: { value: string } }> }).fields ?? []).map(
        (field) => field.name.value,
      )
    );
  }

  it('Session.workingDirectoryId 在契约与 schema 双向同现，且 Session 不暴露旧别名', () => {
    expect(namesOf(contract(), 'Session')).toContain('workingDirectoryId');
    expect(namesOf(sessionTypeDefs, 'Session')).toContain('workingDirectoryId');
    expect(namesOf(sessionTypeDefs, 'Session')).not.toContain('workspaceId');
  });

  it('CreateSessionInput 双字段均保留且 workspaceId 为 deprecated', () => {
    expect(namesOf(contract(), 'CreateSessionInput')).toEqual(
      expect.arrayContaining(['workingDirectoryId', 'workspaceId']),
    );
    expect(namesOf(sessionTypeDefs, 'CreateSessionInput')).toEqual(
      expect.arrayContaining(['workingDirectoryId', 'workspaceId']),
    );
    expect(sessionTypeDefs).toMatch(/workspaceId: ID\s*@deprecated/);
  });

  it('WorkingDirectoryArchiveImpact / WorkspaceArchiveImpact 与 archive impact mutations 双向同现', () => {
    for (const name of ['WorkingDirectoryArchiveImpact', 'WorkspaceArchiveImpact']) {
      expect(namesOf(contract(), name)).toEqual(['sessionCount']);
      expect(namesOf(sessionTypeDefs, name)).toEqual(['sessionCount']);
    }
    expect(contract()).toContain('workingDirectoryArchiveImpact(id: ID!): WorkingDirectoryArchiveImpact!');
    expect(sessionTypeDefs).toContain('workingDirectoryArchiveImpact(id: ID!): WorkingDirectoryArchiveImpact!');
    expect(contract()).toContain('workspaceArchiveImpact(id: ID!): WorkspaceArchiveImpact!');
    expect(sessionTypeDefs).toContain('workspaceArchiveImpact(id: ID!): WorkspaceArchiveImpact!');
  });
});

describe('GitHub Issue / PR Tracker 会话契约双写守卫（Issue #892 / #515）', () => {
  const contractDocument = () =>
    parse(readFileSync(resolve(process.cwd(), '../../contracts/agent-session.graphql'), 'utf-8'));
  const schemaDocument = () => parse(sessionTypeDefs);

  function enumValues(document: ReturnType<typeof parse>, name: string): string[] {
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.ENUM_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === name,
    );
    expect(definition, `enum ${name}`).toBeDefined();
    return ((definition as { values?: Array<{ name: { value: string } }> }).values ?? []).map(
      (value) => value.name.value,
    );
  }

  function inputFields(document: ReturnType<typeof parse>, name: string): Map<string, string> {
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === name,
    );
    expect(definition, `input ${name}`).toBeDefined();
    const fields = ((definition as { fields?: Array<{ name: { value: string } }> }).fields ?? []);
    return new Map(
      fields.map((field) => [field.name.value, print(field as never).replace(/\s+/g, ' ').trim()]),
    );
  }

  function objectFields(document: ReturnType<typeof parse>, name: string): Map<string, string> {
    const definition = document.definitions.find(
      (entry) =>
        entry.kind === Kind.OBJECT_TYPE_DEFINITION &&
        (entry as { name?: { value: string } }).name?.value === name,
    );
    expect(definition, `type ${name}`).toBeDefined();
    const fields = ((definition as { fields?: Array<{ name: { value: string } }> }).fields ?? []);
    return new Map(
      fields.map((field) => [field.name.value, print(field as never).replace(/\s+/g, ' ').trim()]),
    );
  }

  function fieldOf(
    document: ReturnType<typeof parse>,
    typeName: 'Query' | 'Mutation',
    fieldName: string,
  ) {
    const definitions = document.definitions.filter(
      (entry) =>
        (entry.kind === Kind.OBJECT_TYPE_DEFINITION || entry.kind === Kind.OBJECT_TYPE_EXTENSION) &&
        (entry as { name?: { value: string } }).name?.value === typeName,
    );
    for (const definition of definitions) {
      const fields = ((definition as { fields?: Array<{ name: { value: string } }> }).fields ?? []);
      const found = fields.find((field) => field.name.value === fieldName);
      if (found) return print(found as never).replace(/\s+/g, ' ').trim();
    }
    return undefined;
  }

  it('PrFeedbackDeliveryMode 与两个 input 字段及默认值逐项一致', () => {
    expect(enumValues(schemaDocument(), 'PrFeedbackDeliveryMode')).toEqual(
      enumValues(contractDocument(), 'PrFeedbackDeliveryMode'),
    );
    expect(enumValues(schemaDocument(), 'PrFeedbackDeliveryMode')).toEqual(['QUEUE', 'STEER']);
    for (const name of ['CreateSessionFromIssueInput', 'DispatchPrFeedbackInput']) {
      const contract = inputFields(contractDocument(), name);
      const schema = inputFields(schemaDocument(), name);
      expect([...schema.keys()].sort()).toEqual([...contract.keys()].sort());
      for (const [field, printed] of contract) {
        expect(schema.get(field), `${name}.${field}`).toBe(printed);
      }
    }
    const issueInput = inputFields(schemaDocument(), 'CreateSessionFromIssueInput');
    expect(issueInput.get('acpServerType')).toContain('= "opencode"');
    const feedbackInput = inputFields(schemaDocument(), 'DispatchPrFeedbackInput');
    expect(feedbackInput.get('checkRunIds')).toContain('= []');
    expect(feedbackInput.get('reviewThreadIds')).toContain('= []');
    expect(feedbackInput.get('deliveryMode')).toContain('= QUEUE');
  });

  it('CreateSessionPayload 新字段可空且与契约一致；ForkSessionPayload 不含新字段', () => {
    const contractPayload = objectFields(contractDocument(), 'CreateSessionPayload');
    const schemaPayload = objectFields(schemaDocument(), 'CreateSessionPayload');
    expect([...schemaPayload.keys()].sort()).toEqual([...contractPayload.keys()].sort());
    expect([...schemaPayload.keys()].sort()).toEqual([
      'code',
      'contextAccepted',
      'error',
      'queuedPrompt',
      'session',
    ]);
    expect(schemaPayload.get('queuedPrompt')).toBe('queuedPrompt: QueuedPrompt');
    expect(schemaPayload.get('contextAccepted')).toBe('contextAccepted: Boolean');
    expect(schemaPayload.get('code')).toBe('code: GitHubTrackerErrorCode');
    expect(schemaPayload.get('error')).toBe('error: String');
    expect([...objectFields(schemaDocument(), 'ForkSessionPayload').keys()]).toEqual(['session']);
  });

  it('sessionPullRequestDetails 查询与两个 mutation 签名逐项一致', () => {
    expect(fieldOf(schemaDocument(), 'Query', 'sessionPullRequestDetails')).toBe(
      fieldOf(contractDocument(), 'Query', 'sessionPullRequestDetails'),
    );
    expect(fieldOf(schemaDocument(), 'Query', 'sessionPullRequestDetails')).toContain(
      'RepoPullRequestDetail',
    );
    for (const name of ['createSessionFromIssue', 'dispatchPrFeedbackToSession']) {
      expect(fieldOf(schemaDocument(), 'Mutation', name)).toBe(
        fieldOf(contractDocument(), 'Mutation', name),
      );
    }
    expect(fieldOf(schemaDocument(), 'Mutation', 'createSessionFromIssue')).toContain(
      'CreateSessionPayload!',
    );
    expect(fieldOf(schemaDocument(), 'Mutation', 'dispatchPrFeedbackToSession')).toContain(
      'QueuedPrompt!',
    );
  });
});
