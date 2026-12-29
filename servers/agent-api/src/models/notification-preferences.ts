import mongoose from 'mongoose';
import { applyTenantScope } from '../services/tenant-scope.js';

const { Schema } = mongoose;

/**
 * 通知类别（偏好开关粒度，契约 `NotificationCategory` 10 值）。
 *
 * **唯一枚举源**：GraphQL 手写模板、契约双写守卫、definitions 与 resolver 均复用本常量，
 * 禁止在其它文件重复声明（实现计划 §4.1「重构收敛单一来源」）。
 */
export const NOTIFICATION_CATEGORIES = [
  'PERMISSION_REQUEST',
  'ELICITATION_REQUEST',
  'HARNESS_LOGIN_REQUEST',
  'WORKFLOW_INTERVENTION',
  'WORKGROUP_INTERVENTION',
  'SESSION_COMPLETED',
  'SESSION_FAILED',
  'SESSION_DISCONNECTED',
  'SESSION_REVIEW_REQUESTED',
  'AUTOMATION_FAILED',
  'CLI_ATTENTION_REQUEST',
] as const;

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const SUPPRESSION_MODES = ['OFF', 'DELAY', 'SUPPRESS'] as const;
export type SuppressionMode = (typeof SUPPRESSION_MODES)[number];

const categorySettingSchema = new Schema(
  {
    category: { type: String, enum: NOTIFICATION_CATEGORIES, required: true },
    enabled: { type: Boolean, required: true },
  },
  { _id: false },
);

const quietHoursSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    startTime: { type: String, default: '22:00' },
    endTime: { type: String, default: '08:00' },
    /** IANA 时区；服务端按用户时区判定免打扰时段（PR #738 评审项 2） */
    timezone: { type: String, default: 'Asia/Shanghai' },
  },
  { _id: false },
);

const webActiveSuppressionSchema = new Schema(
  {
    mode: { type: String, enum: SUPPRESSION_MODES, default: 'DELAY' },
    delaySeconds: { type: Number, default: 60, min: 10, max: 600 },
  },
  { _id: false },
);

export function defaultCategorySettings(): Array<{ category: NotificationCategory; enabled: boolean }> {
  return NOTIFICATION_CATEGORIES.map((category) => ({ category, enabled: true }));
}

/**
 * 用户级通知偏好（NotificationPreferences）。
 *
 * **复合唯一索引 `{tenantId, userId}`**（`uniq_notification_preferences_tenant_user`）：
 * 偏好按租户隔离——同一用户在个人租户与团队租户各有一套。禁止使用单独 `{userId}` 唯一索引：
 * 跨租户保存时 upsert 过滤不到另一租户文档会插入并撞 E11000（PR #738 返工阻塞 1 / D22，
 * 同 `commit-settings-service.real.test.ts` 教训）。
 *
 * 无文档时服务层返回默认值且**不落库**（读路径无写放大）。
 */
const notificationPreferencesSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tenantId: { type: Schema.Types.ObjectId, ref: 'Tenant', required: true, index: true },
    categories: { type: [categorySettingSchema], default: () => defaultCategorySettings() },
    quietHours: {
      type: quietHoursSchema,
      default: () => ({ enabled: false, startTime: '22:00', endTime: '08:00', timezone: 'Asia/Shanghai' }),
    },
    webActiveSuppression: {
      type: webActiveSuppressionSchema,
      default: () => ({ mode: 'DELAY', delaySeconds: 60 }),
    },
  },
  { timestamps: true, collection: 'notificationpreferences' },
);

notificationPreferencesSchema.index(
  { tenantId: 1, userId: 1 },
  { unique: true, name: 'uniq_notification_preferences_tenant_user' },
);

applyTenantScope(notificationPreferencesSchema);

export const NotificationPreferences = mongoose.model(
  'NotificationPreferences',
  notificationPreferencesSchema,
);
export type INotificationPreferences = mongoose.InferSchemaType<typeof notificationPreferencesSchema>;
