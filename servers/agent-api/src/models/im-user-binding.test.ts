import { describe, it, expect } from 'vitest';
import { ImUserBinding } from './im-user-binding.js';

describe('ImUserBinding model', () => {
  it('declares explicit binding enums/defaults/unique & query indexes; no email/phone fields', () => {
    expect(ImUserBinding.collection.name).toBe('imuserbindings');
    expect(ImUserBinding.schema.path('bindMethod').options.enum).toEqual(['LINK_CODE', 'OAUTH', 'QR']);
    expect(ImUserBinding.schema.path('status').options.enum).toEqual(['ACTIVE', 'REVOKED']);
    expect((ImUserBinding.schema.path('status') as any).defaultValue).toBe('ACTIVE');
    expect(ImUserBinding.schema.path('externalUserId').options.maxlength).toBe(256);
    expect(ImUserBinding.schema.path('email')).toBeUndefined();
    expect(ImUserBinding.schema.path('phone')).toBeUndefined();
    const names = ImUserBinding.schema.indexes().map(([, opt]) => opt.name);
    expect(names).toEqual(expect.arrayContaining(['uniq_im_user_binding_external', 'im_user_binding_user_status_platform', 'im_user_binding_connection_status_platform', 'uniq_im_user_binding_wechat_user_active']));
    const wechatUnique = ImUserBinding.schema.indexes().find(([, opt]) => opt.name === 'uniq_im_user_binding_wechat_user_active');
    expect(wechatUnique?.[1]).toMatchObject({ unique: true, partialFilterExpression: { status: 'ACTIVE', platform: 'WECHAT' } });
    const doc = new ImUserBinding({
      userId: '507f1f77bcf86cd799439011', tenantId: '507f1f77bcf86cd799439012',
      appConnectionId: '507f1f77bcf86cd799439013', platform: 'WECHAT', externalUserId: 'wx1',
      bindMethod: 'QR', boundAt: new Date(),
    });
    expect(doc.status).toBe('ACTIVE');
    expect(doc.wechatCredentialEncrypted).toBeNull();
    expect(doc.wechatCursor).toBeNull();
  });
});
