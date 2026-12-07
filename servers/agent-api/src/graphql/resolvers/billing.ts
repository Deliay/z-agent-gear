import { GraphQLError } from 'graphql';
import {
  billingClient,
  BillingServiceUnavailableError,
  type BillingAccountWire,
} from '../../services/billing-client.js';
import type { AuthContext } from './auth.js';

interface BillingOwner {
  tenantId: string;
  name?: string;
}

/** 前台计费归属：工作区所属租户（ownerType=tenant，ownerId=tenantId；缺省上下文=个人租户）。 */
function requireUser(context: AuthContext): BillingOwner {
  if (!context.currentUser) {
    throw new GraphQLError('Not authenticated', { extensions: { code: 'UNAUTHENTICATED' } });
  }
  const tenantId =
    context.workspaceAccess?.tenantId ?? context.currentUser.tenantId ?? context.currentUser.id;
  return { tenantId, name: context.currentUser.name ?? context.currentUser.username };
}

/** C2/R2-3：按上游状态码映射稳定 GraphQL 错误码（与 admin-api/cloud-container 统一词汇：
 *  400 → INVALID_ARGUMENT、404 → NOT_FOUND、其余 → BILLING_UNAVAILABLE）。 */
function toGraphQLError(err: unknown): GraphQLError {
  if (err instanceof GraphQLError) return err;
  const status = err instanceof BillingServiceUnavailableError ? err.httpStatus : undefined;
  const message = err instanceof Error ? err.message : '费用服务请求失败';
  const code =
    status === 400 ? 'INVALID_ARGUMENT' : status === 404 ? 'NOT_FOUND' : 'BILLING_UNAVAILABLE';
  return new GraphQLError(message, { extensions: { code } });
}

/** P2：统一包裹 resolver —— 所有上游调用错误都经 `toGraphQLError` 稳定映射（含 INVALID_ARGUMENT/NOT_FOUND/BILLING_UNAVAILABLE）。 */
async function run<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task();
  } catch (err) {
    throw toGraphQLError(err);
  }
}

async function myAccount(context: AuthContext): Promise<BillingAccountWire> {
  const user = requireUser(context);
  return run(() => billingClient.getAccount('tenant', user.tenantId, user.name));
}

/** 前台「我的费用」：只读 + API Key 管理；无充值 mutation（仅后台充值）。 */
export const billingResolvers = {
  Query: {
    myBillingAccount: async (_parent: unknown, _args: unknown, context: AuthContext) =>
      myAccount(context),
    myBillingInvoices: async (
      _parent: unknown,
      args: {
        from?: string;
        to?: string;
        type?: string;
        category?: string;
        page?: number;
        pageSize?: number;
      },
      context: AuthContext,
    ) =>
      run(async () => {
        const account = await myAccount(context);
        return billingClient.listInvoices(account.id, args);
      }),
    myBillingReceipts: async (
      _parent: unknown,
      args: { page?: number; pageSize?: number },
      context: AuthContext,
    ) =>
      run(async () => {
        const account = await myAccount(context);
        return billingClient.listReceipts(account.id, args);
      }),
    myBillingReceipt: async (
      _parent: unknown,
      args: { invoiceId: string },
      context: AuthContext,
    ) =>
      run(async () => {
        const account = await myAccount(context);
        return billingClient.getReceiptByInvoice(account.id, args.invoiceId);
      }),
    myBillingRollups: async (
      _parent: unknown,
      args: { granularity: 'minute' | 'hour' | 'day'; from: string; to: string },
      context: AuthContext,
    ) =>
      run(async () => {
        const account = await myAccount(context);
        return billingClient.listRollups(account.id, args.granularity, args.from, args.to);
      }),
    myBillingApiKeys: async (_parent: unknown, _args: unknown, context: AuthContext) =>
      run(async () => {
        const user = requireUser(context);
        // B-3 / #685：只展示账号 Key；`cloud_host` 与 `session` 均为平台运行期专用 Key
        // （生命周期由云电脑/会话编排管理），不应出现在用户可管理列表中。
        const keys = await billingClient.listApiKeys('tenant', user.tenantId);
        return keys.filter((key) => key.scope !== 'cloud_host' && key.scope !== 'session');
      }),
    myBillingApiCalls: async (
      _parent: unknown,
      args: { status?: string; page?: number; pageSize?: number },
      context: AuthContext,
    ) =>
      run(async () => {
        const account = await myAccount(context);
        return billingClient.listApiCalls(account.id, args);
      }),
  },
  Mutation: {
    createMyBillingApiKey: async (
      _parent: unknown,
      args: { name: string },
      context: AuthContext,
    ) =>
      run(async () => {
        const user = requireUser(context);
        return billingClient.createApiKey('tenant', user.tenantId, args.name);
      }),
    revokeMyBillingApiKey: async (
      _parent: unknown,
      args: { id: string },
      context: AuthContext,
    ) =>
      run(async () => {
        const user = requireUser(context);
        const result = await billingClient.revokeApiKey(args.id, 'tenant', user.tenantId);
        return result.apiKey;
      }),
  },
};
