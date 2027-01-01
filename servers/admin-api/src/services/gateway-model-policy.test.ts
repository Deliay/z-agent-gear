import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  evaluateGatewayModel,
  resolveGatewayCatalog,
  type GatewayModelLike,
  type GatewayProviderLike,
} from './gateway-model-policy.js';

interface PolicyVectorCase {
  id: string;
  description: string;
  input: {
    tenantId?: string | null;
    visibleWorkspaceIds?: string[];
    models: GatewayModelLike[];
    providers: GatewayProviderLike[];
  };
  expected: {
    catalogIds: string[];
    rejected: Record<string, { reason: string; winnerId: string }>;
  };
}

const vectorsPath = resolve(
  process.cwd(),
  '../../contracts/fixtures/gateway-model-policy-vectors.json',
);
const vectors = JSON.parse(readFileSync(vectorsPath, 'utf-8')) as {
  cases: PolicyVectorCase[];
};

describe('GatewayModelPolicy 共享向量', () => {
  it.each(vectors.cases)('$id', (testCase) => {
    const result = resolveGatewayCatalog({
      ...testCase.input,
      models: testCase.input.models,
      providers: testCase.input.providers,
    });
    expect(result.catalog.map((entry) => entry.id)).toEqual(testCase.expected.catalogIds);
    expect(result.rejected).toEqual(testCase.expected.rejected);
  });

  it('evaluateGatewayModel 区分供应商不可用与 global 定价不可用', () => {
    const globalModel = {
      _id: 'g1',
      name: 'g',
      providerId: 'pg',
      scope: 'global',
      isEnabled: true,
      pricing: null,
    } satisfies GatewayModelLike;
    expect(
      evaluateGatewayModel(globalModel, { _id: 'pg', isEnabled: true }),
    ).toMatchObject({ callable: false, reason: 'MODEL_NOT_PRICED' });
    expect(
      evaluateGatewayModel(globalModel, { _id: 'pg', isEnabled: false }),
    ).toMatchObject({ callable: false, reason: 'MODEL_NOT_FOUND' });
    expect(evaluateGatewayModel(globalModel, null)).toMatchObject({
      callable: false,
      reason: 'MODEL_NOT_FOUND',
    });
  });

  it('缺省 sortOrder / createdAt 按 0 处理', () => {
    const result = resolveGatewayCatalog({
      tenantId: 't1',
      visibleWorkspaceIds: ['ws1'],
      models: [
        {
          _id: 'b',
          name: 'b',
          providerId: 'pu',
          scope: 'user',
          isEnabled: true,
          tenantId: 't1',
          workspaceId: 'ws1',
        },
        {
          _id: 'a',
          name: 'a',
          providerId: 'pu',
          scope: 'user',
          isEnabled: true,
          tenantId: 't1',
          workspaceId: 'ws1',
          sortOrder: null,
          createdAt: null,
        },
      ],
      providers: [
        { _id: 'pu', scope: 'user', tenantId: 't1', workspaceId: 'ws1', isEnabled: true },
      ],
    });
    expect(result.catalog.map((entry) => entry.id)).toEqual(['a', 'b']);
  });
});
