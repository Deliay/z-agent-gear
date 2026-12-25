import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { NotificationPreferences, NOTIFICATION_CATEGORIES } from '../../models/notification-preferences.js';
import { NotificationPreferencesService, DEFAULT_QUIET_HOURS, DEFAULT_WEB_ACTIVE_SUPPRESSION } from './preferences-service.js';
import { NotificationError } from './errors.js';

let server: MongoMemoryServer;
const service = new NotificationPreferencesService();
const USER_ID = new mongoose.Types.ObjectId().toString();
const TENANT_A = new mongoose.Types.ObjectId().toString();
const TENANT_B = new mongoose.Types.ObjectId().toString();

function validInput() {
  return {
    categories: NOTIFICATION_CATEGORIES.map((category) => ({
      category,
      enabled: category !== 'SESSION_COMPLETED',
    })),
    quietHours: { enabled: true, startTime: '23:00', endTime: '07:30', timezone: 'Asia/Shanghai' },
    webActiveSuppression: { mode: 'SUPPRESS' as const, delaySeconds: 120 },
  };
}

beforeAll(async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri('agent-api-notification-preferences-test'));
}, 60_000);

afterAll(async () => {
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  await NotificationPreferences.deleteMany({});
});

describe('NotificationPreferencesService（T-NTM2 / D22）', () => {
  it('无文档返回默认值且不落库（10 类全开、免打扰关、抑制 DELAY）', async () => {
    const prefs = await service.get(USER_ID, TENANT_A);
    expect(prefs.categories).toHaveLength(10);
    expect(prefs.categories.every((entry) => entry.enabled)).toBe(true);
    expect(prefs.quietHours).toEqual(DEFAULT_QUIET_HOURS);
    expect(prefs.webActiveSuppression).toEqual(DEFAULT_WEB_ACTIVE_SUPPRESSION);
    expect(await NotificationPreferences.countDocuments({})).toBe(0);
  });

  it('全量更新后可逐字回读', async () => {
    const input = validInput();
    await service.update(USER_ID, TENANT_A, input);
    const prefs = await service.get(USER_ID, TENANT_A);
    expect(prefs.categories).toEqual(input.categories);
    expect(prefs.quietHours).toEqual(input.quietHours);
    expect(prefs.webActiveSuppression).toEqual(input.webActiveSuppression);
  });

  it('复合唯一键 {tenantId,userId}：同一用户跨两个租户各存一套，不撞 E11000', async () => {
    await service.update(USER_ID, TENANT_A, validInput());
    await service.update(USER_ID, TENANT_B, {
      ...validInput(),
      quietHours: { enabled: false, startTime: '01:00', endTime: '02:00', timezone: 'UTC' },
    });

    expect(await NotificationPreferences.collection.countDocuments({
      userId: new mongoose.Types.ObjectId(USER_ID),
    })).toBe(2);
    const a = await service.get(USER_ID, TENANT_A);
    const b = await service.get(USER_ID, TENANT_B);
    expect(a.quietHours.timezone).toBe('Asia/Shanghai');
    expect(b.quietHours.timezone).toBe('UTC');
    // 互不串读
    expect(await NotificationPreferences.countDocuments({ tenantId: TENANT_A, userId: USER_ID })).toBe(1);
    expect(await NotificationPreferences.countDocuments({ tenantId: TENANT_B, userId: USER_ID })).toBe(1);
  });

  it('嵌套空对象归一化：物化的空 quietHours/webActiveSuppression 补默认值', async () => {
    await NotificationPreferences.collection.insertOne({
      userId: new mongoose.Types.ObjectId(USER_ID),
      tenantId: new mongoose.Types.ObjectId(TENANT_A),
      categories: [],
      quietHours: {},
      webActiveSuppression: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const prefs = await service.get(USER_ID, TENANT_A);
    expect(prefs.quietHours).toEqual(DEFAULT_QUIET_HOURS);
    expect(prefs.webActiveSuppression).toEqual(DEFAULT_WEB_ACTIVE_SUPPRESSION);
    expect(prefs.categories.every((entry) => entry.enabled)).toBe(true);
  });

  it.each([
    ['startTime=25:00', { quietHours: { enabled: true, startTime: '25:00', endTime: '08:00', timezone: 'UTC' } }],
    ['endTime=08:60', { quietHours: { enabled: true, startTime: '22:00', endTime: '08:60', timezone: 'UTC' } }],
    ['timezone=Mars/Base', { quietHours: { enabled: true, startTime: '22:00', endTime: '08:00', timezone: 'Mars/Base' } }],
    ['delaySeconds=9', { webActiveSuppression: { mode: 'DELAY' as const, delaySeconds: 9 } }],
    ['delaySeconds=601', { webActiveSuppression: { mode: 'DELAY' as const, delaySeconds: 601 } }],
  ])('校验拒绝：%s → BAD_USER_INPUT', async (_label, patch) => {
    await expect(service.update(USER_ID, TENANT_A, { ...validInput(), ...patch } as never)).rejects.toMatchObject({
      code: 'BAD_USER_INPUT',
    });
    expect(await NotificationPreferences.countDocuments({})).toBe(0);
  });

  it('分类缺项 / 重复 → BAD_USER_INPUT（全量覆盖）', async () => {
    const missing = validInput();
    missing.categories = missing.categories.slice(0, 7);
    await expect(service.update(USER_ID, TENANT_A, missing)).rejects.toBeInstanceOf(NotificationError);

    const duplicated = validInput();
    duplicated.categories[1] = { ...duplicated.categories[0]! };
    await expect(service.update(USER_ID, TENANT_A, duplicated)).rejects.toMatchObject({
      code: 'BAD_USER_INPUT',
    });
  });

  it('isCategoryEnabled 按类别判定', async () => {
    const prefs = await service.get(USER_ID, TENANT_A);
    expect(service.isCategoryEnabled(prefs, 'PERMISSION_REQUEST')).toBe(true);
  });
});
