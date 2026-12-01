import type { FullConfig } from '@playwright/test';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import { ADMIN_TEST_PASSWORD, DEFAULT_ADMIN_PASSWORD } from './helpers.js';

const ADMIN_API_URL = process.env.ADMIN_API_URL || 'http://localhost:10003/graphql';

async function normalizeViaMongo(uri: string): Promise<boolean> {
  await mongoose.connect(uri);
  try {
    const db = mongoose.connection.db;
    if (!db) return false;
    const passwordHash = await bcrypt.hash(ADMIN_TEST_PASSWORD, 10);
    await db.collection('admin_users').updateOne(
      { username: 'admin' },
      { $set: { passwordHash, mustChangePassword: false } },
      { upsert: true },
    );
    return true;
  } finally {
    await mongoose.disconnect().catch(() => undefined);
  }
}

async function adminGqlFetch(query: string, variables: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(ADMIN_API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) return null;
  return (await res.json()) as { data?: Record<string, any> };
}

async function normalizeViaAdminApi(): Promise<boolean> {
  const loginQuery = `
    mutation AdminLogin($username: String!, $password: String!) {
      adminLogin(username: $username, password: $password) {
        token admin { mustChangePassword }
      }
    }
  `;

  const already = await adminGqlFetch(loginQuery, { username: 'admin', password: ADMIN_TEST_PASSWORD });
  const existing = already?.data?.adminLogin as { token: string; admin: { mustChangePassword: boolean } } | undefined;
  if (existing && !existing.admin.mustChangePassword) return true;

  const fallback = await adminGqlFetch(loginQuery, { username: 'admin', password: DEFAULT_ADMIN_PASSWORD });
  const initial = fallback?.data?.adminLogin as { token: string; admin: { mustChangePassword: boolean } } | undefined;
  if (!initial) return false;
  if (!initial.admin.mustChangePassword) return true;

  const changed = await adminGqlFetch(
    `
      mutation ChangeAdminPassword($oldPassword: String!, $newPassword: String!) {
        changeAdminPassword(oldPassword: $oldPassword, newPassword: $newPassword) {
          token admin { mustChangePassword }
        }
      }
    `,
    { oldPassword: DEFAULT_ADMIN_PASSWORD, newPassword: ADMIN_TEST_PASSWORD },
    initial.token,
  );
  return Boolean(changed?.data?.changeAdminPassword);
}

/**
 * Playwright globalSetup：在整套 E2E 启动前一次性归一化内置管理员凭据到
 * `ADMIN_TEST_PASSWORD`（`mustChangePassword = false`），避免每个用例/worker
 * 反复执行 `bcrypt.hash` 并改写共享 MongoDB。
 *
 * - 优先走 `MONGODB_URI` 直写哈希（与 `helpers.forceAdminPassword` 同口径）；
 * - 缺 `MONGODB_URI` 但显式提供 `ADMIN_API_URL` 时回落 GraphQL 登录/改密；
 * - 均不可达或未配置时静默跳过，不影响不依赖后台的服务测试。
 * - 专门测试「首登强制改密」的用例（如 `admin-auth.spec.ts` T-E1）位于 `serial`
 *   project，会在用例内主动调用 `resetAdminToDefaultPassword()`。
 */
export default async function globalSetup(_config: FullConfig): Promise<void> {
  const mongoUri = process.env.MONGODB_URI;
  if (mongoUri) {
    try {
      await normalizeViaMongo(mongoUri);
      return;
    } catch {
      // Mongo 暂不可达时回落到 Admin API 尝试或由具体用例处理
    }
  }

  if (process.env.ADMIN_API_URL) {
    try {
      await normalizeViaAdminApi();
    } catch {
      // admin-api 未启动时不阻塞仅运行前台用例的场景
    }
  }
}
