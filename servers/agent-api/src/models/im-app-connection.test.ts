import { describe, it, expect } from 'vitest';
import { ImAppConnection } from './im-app-connection.js';

describe('ImAppConnection model', () => {
  it('declares tenant scope fields, defaults, enum and indexes', () => {
    expect(ImAppConnection.collection.name).toBe('imappconnections');
    expect(ImAppConnection.schema.path('platform').options.enum).toEqual(['SLACK', 'FEISHU', 'QQ', 'WECHAT', 'WECOM']);
    expect(ImAppConnection.schema.path('mode').options.enum).toHaveLength(7);
    expect((ImAppConnection.schema.path('enabled') as any).defaultValue).toBe(true);
    expect((ImAppConnection.schema.path('credentialKeys') as any).defaultValue()).toEqual([]);
    const indexes = ImAppConnection.schema.indexes();
    const unique = indexes.find(([, opt]) => opt.name === 'uniq_im_app_connection_tenant_platform_name');
    expect(unique?.[1]).toMatchObject({ unique: true, partialFilterExpression: { deletedAt: null } });
    expect(indexes.some(([keys, opt]) => opt.name === 'im_app_connection_user_created' && keys.createdAt === -1)).toBe(true);
    const doc = new ImAppConnection({
      userId: '507f1f77bcf86cd799439011', tenantId: '507f1f77bcf86cd799439012',
      platform: 'SLACK', name: 'test', mode: 'EVENTS_API',
    });
    expect(doc.publicConfig).toEqual({});
    expect(doc.credentialsEncrypted).toBeNull();
    expect(doc.deletedAt).toBeNull();
  });
});
