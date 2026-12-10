import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { patTypeDefs } from './pat.js';
import { PAT_ERRORS } from '../../services/personal-access-token-service.js';

const contractPath = path.resolve(process.cwd(), '../../contracts/pat.graphql');
const contract = fs.readFileSync(contractPath, 'utf8');

describe('T-CONTRACT1 PAT 契约双写守卫', () => {
  it('契约文件存在且无 DateTime scalar（时间统一 String）', () => {
    expect(contract.length).toBeGreaterThan(0);
    expect(contract).not.toMatch(/:\s*DateTime/);
    expect(contract).toContain('expiresAt: String!');
    expect(contract).toContain('revokedAt: String');
    expect(contract).toContain('lastUsedAt: String');
    expect(contract).toContain('createdAt: String!');
  });

  it('枚举取值在契约与 schema 同现', () => {
    for (const value of [
      'SESSIONS_READ',
      'SESSIONS_WRITE',
      'WORKFLOWS_READ',
      'WORKFLOWS_TRIGGER',
      'WORKGROUPS_DISPATCH',
    ]) {
      expect(contract).toContain(value);
      expect(patTypeDefs).toContain(value);
    }
    for (const value of ['ACTIVE', 'EXPIRED', 'REVOKED']) {
      expect(contract).toContain(value);
      expect(patTypeDefs).toContain(value);
    }
  });

  it('字段名在契约与 schema 同现', () => {
    for (const field of [
      'id: ID!',
      'name: String!',
      'tokenPrefix: String!',
      'workspaceIds: [ID!]!',
      'scopes: [PatScope!]!',
      'status: PatStatus!',
    ]) {
      expect(contract).toContain(field);
      expect(patTypeDefs).toContain(field);
    }
  });

  it('错误文案白名单逐字同现', () => {
    for (const message of Object.values(PAT_ERRORS)) {
      // invalidName / invalidScope 是实现层补充校验，不在契约白名单正文中
      if (message === PAT_ERRORS.invalidName || message === PAT_ERRORS.invalidScope) continue;
      expect(contract).toContain(message);
    }
  });

  it('create 响应顶层 rawToken 与 token 分界（PersonalAccessToken 不含 rawToken）', () => {
    expect(contract).toContain('type CreatePersonalAccessTokenPayload');
    expect(contract).toContain('rawToken: String!');
    const typeBlock = contract.slice(
      contract.indexOf('type PersonalAccessToken'),
      contract.indexOf('input CreatePersonalAccessTokenInput'),
    );
    expect(typeBlock).not.toContain('rawToken');
  });

  it('撤销幂等：白名单不含 already revoked', () => {
    expect(contract).not.toContain('personal access token already revoked');
  });
});
