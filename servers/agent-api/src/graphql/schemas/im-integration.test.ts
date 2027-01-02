import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Kind, parse, print } from 'graphql';
import { imIntegrationTypeDefs } from './im-integration.js';
import { typeDefs } from './index.js';

const CONTRACT_PATH = resolve(process.cwd(), '../../contracts/im-integration.graphql');
const SESSION_CONTRACT_PATH = resolve(process.cwd(), '../../contracts/agent-session.graphql');

const COMPARED_DEFINITIONS = [
  'ImPlatform',
  'ImConnectionMode',
  'ImConnectionStatus',
  'ImChannelRouteType',
  'ImBindingMethod',
  'ImUserBindingStatus',
  'WechatQrAuthStatus',
  'ImCallbackEndpoint',
  'ImAppConnection',
  'ImBindableApp',
  'ImUserBinding',
  'ImLinkCodePayload',
  'WechatQrAuthPayload',
  'ImOAuthStartPayload',
  'ImConnectivityTestResult',
  'ImChannelTestResult',
  'BotImChannelBinding',
  'ImCredentialInput',
  'CreateImAppConnectionInput',
  'UpdateImAppConnectionInput',
  'UpdateBotImChannelBindingInput',
  'CreateBotImChannelBindingInput',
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
  if (!definition) throw new Error(`${name} not found`);
  return print(definition);
}

describe('im-integration schema 契约对齐', () => {
  const contract = readFileSync(CONTRACT_PATH, 'utf-8');

  it.each(COMPARED_DEFINITIONS)('%s 与契约逐字一致', (name) => {
    expect(definitionPrint(imIntegrationTypeDefs, name)).toBe(definitionPrint(contract, name));
  });

  it('scalar JSON 仅由 agent-session.graphql 声明', () => {
    const sessionContract = readFileSync(SESSION_CONTRACT_PATH, 'utf-8');
    const hasScalarJson = (source: string) =>
      parse(source).definitions.some(
        (entry) =>
          entry.kind === Kind.SCALAR_TYPE_DEFINITION &&
          (entry as { name?: { value: string } }).name?.value === 'JSON',
      );
    expect(hasScalarJson(sessionContract)).toBe(true);
    expect(hasScalarJson(contract)).toBe(false);
    expect(hasScalarJson(imIntegrationTypeDefs)).toBe(false);
  });

  it('错误白名单注释含全部约定文案', () => {
    const whitelist = [
      'Not authenticated',
      'workspace not found',
      'global workspace is read-only',
      'IM_ADMIN_REQUIRED',
      'Im connection not found',
      'IM_INVALID_CONNECTION_MODE',
      'IM_INVALID_CONFIGURATION',
      'im credentials required',
      'im credential key invalid',
      'Im connection not enabled',
      'IM_CONNECTIVITY_TEST_FAILED',
      'IM_LINK_CODE_INVALID',
      'IM_BINDING_NOT_FOUND',
      'IM_BINDING_CONFLICT',
      'BOT_IM_CHANNEL_CONFLICT',
      'Bot not found',
      'IM_WECHAT_DM_ONLY',
      'IM_PUBLIC_CHANNEL_REDACTION_REQUIRED',
      'IM_CHANNEL_ID_INVALID',
      'IM_WORKSPACE_ACCESS_DENIED',
      'im channel binding not found',
      'IM_CHANNEL_TEST_FAILED',
      'IM_QR_AUTH_NOT_FOUND',
      'IM_QR_AUTH_EXPIRED',
      'IM_OAUTH_NOT_SUPPORTED',
      'IM_PLATFORM_MISMATCH',
      'IM_NOT_SUPPORTED',
    ];
    for (const code of whitelist) {
      expect(contract).toContain(code);
    }
    expect(contract).toContain('scalar JSON');
    expect(contract).toContain('特殊值 "*"');
  });

  it('既有 schema 合并后无重复非扩展类型定义', () => {
    const seen = new Set<string>();
    for (const source of typeDefs) {
      const document = parse(source);
      for (const entry of document.definitions) {
        if (
          entry.kind === Kind.OBJECT_TYPE_DEFINITION ||
          entry.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION ||
          entry.kind === Kind.ENUM_TYPE_DEFINITION ||
          entry.kind === Kind.SCALAR_TYPE_DEFINITION ||
          entry.kind === Kind.INTERFACE_TYPE_DEFINITION ||
          entry.kind === Kind.UNION_TYPE_DEFINITION
        ) {
          const name = (entry as { name?: { value: string } }).name?.value;
          if (!name) continue;
          expect(seen.has(name), `duplicate type ${name}`).toBe(false);
          seen.add(name);
        }
      }
    }
  });

  it('ImCredentialInput 注释 QQ 仅 appSecret 且与契约逐字同步', () => {
    const extract = (source: string) => {
      const match = /input ImCredentialInput \{([\s\S]*?)key: String!/.exec(source);
      if (!match) throw new Error('ImCredentialInput comment not found');
      return match[1];
    };
    const contractComment = extract(contract);
    const schemaComment = extract(imIntegrationTypeDefs);
    expect(schemaComment).toBe(contractComment);
    expect(contractComment).toContain('QQ: appSecret（AppId 在 publicConfig.appId；QQ 官方无独立 botSecret）');
    expect(contractComment).not.toContain('QQ: appSecret / botSecret');
    expect(schemaComment).not.toContain('QQ: appSecret / botSecret');
  });

  it('ImPlatform 枚举值 5 个且与契约一致', () => {
    const enumDefinition = parse(imIntegrationTypeDefs).definitions.find(
      (entry) => entry.kind === Kind.ENUM_TYPE_DEFINITION && (entry as { name?: { value: string } }).name?.value === 'ImPlatform',
    ) as { values?: Array<{ name: { value: string } }> } | undefined;
    expect((enumDefinition?.values ?? []).map((v) => v.name.value)).toEqual([
      'SLACK',
      'FEISHU',
      'QQ',
      'WECHAT',
      'WECOM',
    ]);
  });

  it('# SDL 注释语义对齐且带引号 GraphQL Description 逐字未改', () => {
    const contractText = readFileSync(CONTRACT_PATH, 'utf-8');
    const schemaText = imIntegrationTypeDefs;
    for (const source of [contractText, schemaText]) {
      expect(source).toContain('PENDING/SCANNED 为非终态；CONFIRMED/EXPIRED/FAILED 为终态且不可逆');
      expect(source).toContain('非内部轮询 token');
      expect(source).toContain('仅 PENDING 返回，其余状态为 null');
      expect(source).toContain('服务端本地渲染的可直接用于 <img src> 的图片 data URL');
      expect(source).toContain('仅从 Redis 只读缓存投影，不等待上游长轮询');
      expect(source).toContain('会话不存在或非本人/跨租户统一抛 IM_QR_AUTH_NOT_FOUND');
      expect(source).toContain('过期/旧格式会话收敛为 EXPIRED + errorCode=IM_QR_AUTH_EXPIRED');
      expect(source).toContain('单飞后台轮询器');
      expect(source).toContain('上游申请失败/缺字段或服务端二维码渲染失败抛 IM_QR_AUTH_NOT_FOUND');
      // 带双引号 Description 不得改动（graphql-codegen 会生成到前端 schema.ts JSDoc）
      expect(source).toContain(
        '"查询本人发起的个人微信扫码授权会话状态（轮询用）"\n  wechatQrAuthSession(qrId: ID!): WechatQrAuthPayload!',
      );
      expect(source).toContain(
        '"开始个人微信扫码授权绑定（仅当前用户；返回二维码与过期时间；确认后凭据加密写入该成员 ImUserBinding 并启动按 bindingId 的长轮询，不写租户级接入凭据）"\n  startWechatQrAuth(appConnectionId: ID!): WechatQrAuthPayload!',
      );
    }
  });
});
