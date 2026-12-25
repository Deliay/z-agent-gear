import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse, print, type ObjectTypeDefinitionNode, type ObjectTypeExtensionNode } from 'graphql';
import { gatewayTypeDefs } from './gateway.js';

const CONTRACT = readFileSync(resolve(process.cwd(), '../../contracts/gateway.graphql'), 'utf-8');

function findObject(source: string, name: string): ObjectTypeDefinitionNode | ObjectTypeExtensionNode {
  const doc = parse(source);
  const def = doc.definitions.find(
    (d) =>
      (d.kind === 'ObjectTypeDefinition' || d.kind === 'ObjectTypeExtension') &&
      d.name.value === name,
  );
  if (!def) throw new Error(`${name} not found`);
  return def as ObjectTypeDefinitionNode | ObjectTypeExtensionNode;
}

function printType(source: string, name: string): string {
  return print(findObject(source, name)).replace(/^extend /, '');
}

function fieldNames(source: string, name: string): string[] {
  return (findObject(source, name).fields ?? []).map((f) => f.name.value);
}

describe('agent gateway.graphql 契约双写一致性' + '', () => {
  it('Gateway / GatewayList / GatewayPreviewToken 字段与类型逐字段一致', () => {
    for (const name of ['Gateway', 'GatewayList', 'GatewayPreviewToken']) {
      expect(printType(gatewayTypeDefs, name)).toBe(printType(CONTRACT, name));
    }
  });

  it('Query.gateways 与 Mutation.createGateway/deleteGateway/createGatewayPreviewToken 签名逐字一致', () => {
    expect(fieldNames(gatewayTypeDefs, 'Query')).toEqual(fieldNames(CONTRACT, 'Query'));
    expect(fieldNames(gatewayTypeDefs, 'Mutation')).toEqual(fieldNames(CONTRACT, 'Mutation'));

    for (const [owner, field] of [
      ['Query', 'gateways'],
      ['Mutation', 'createGateway'],
      ['Mutation', 'deleteGateway'],
      ['Mutation', 'createGatewayPreviewToken'],
    ] as const) {
      const schemaField = (findObject(gatewayTypeDefs, owner).fields ?? []).find(
        (f) => f.name.value === field,
      );
      const contractField = (findObject(CONTRACT, owner).fields ?? []).find(
        (f) => f.name.value === field,
      );
      expect(schemaField, `${owner}.${field} in schema`).toBeDefined();
      expect(contractField, `${owner}.${field} in contract`).toBeDefined();
      expect(print(schemaField as never)).toBe(print(contractField as never));
    }
  });
});
