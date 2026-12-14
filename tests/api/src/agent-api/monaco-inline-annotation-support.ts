import mongoose from 'mongoose';
import type { Socket as ClientSocket } from 'socket.io-client';
import { createFrontUser, type FrontUser } from '../support/front-users.js';
import {
  CREATE_KEY,
  CREATE_WORKSPACE,
  SESSION_FILE_CONTENT,
  callPreviewTool,
  closeSession,
  gql,
  openFakeController,
  openUserStream,
  sleep,
  startSessionWithRelay,
  submitReview,
  triggerReview,
  waitForPendingReview,
  withDb,
  type GqlResponse,
} from './review-draft-persistence-support.js';

/**
 * 代码编辑器内联批注（#766）API 回归 spec 的夹具与协议 helper。
 *
 * 后端零改动前提下复用 `review-draft-persistence-support.ts` 的 fake controller / MCP relay
 * 样板；仅补充本 spec 专用的 `respondFileReadsWithSize`、`recordFsReadRequests`、
 * `queryFileContent`、`readReviewDoc`、`introspectType` 与 `createInlineAnnotationFixture`。
 */

export interface FileReadEntry {
  content: string;
  truncated?: boolean;
  sizeBytes?: number;
}

export type FileReadMap = Record<string, string | FileReadEntry>;

export interface FsReadRecorder {
  requests: Array<{ requestId: string; path: string }>;
  clear(): void;
}

export interface InlineAnnotationFixture {
  userA: FrontUser;
  userB: FrontUser;
  socket: ClientSocket;
  controllerId: string;
  workspaceId: string;
  workspacePath: string;
  sessionId: string;
  rawKey: string;
}

export {
  callPreviewTool,
  closeSession,
  gql,
  openUserStream,
  sleep,
  submitReview,
  triggerReview,
  waitForPendingReview,
  withDb,
  type GqlResponse,
};

/** 计划口径别名：调用 MCP preview tools（与既有 `callPreviewTool` 同实现）。 */
export const callReviewTool = callPreviewTool;

/**
 * 创建 API-MIA 套件共享夹具：用户 A/B → fake controller key → 注册控制器 →
 * 工作区 → 会话（等待 acp:start 并回执成功，使 MCP endpoint 收敛 active）。
 */
export async function createInlineAnnotationFixture(): Promise<InlineAnnotationFixture> {
  if (!process.env.INTERNAL_API_TOKEN) {
    throw new Error('INTERNAL_API_TOKEN is required for API-MIA（createFrontUser 开户）');
  }

  const stamp = Date.now();
  const userA = await createFrontUser(`miau-${stamp}`);
  const userB = await createFrontUser(`miao-${stamp}`);

  const keyRes = await gql(
    CREATE_KEY,
    { input: { name: `mia-key-${stamp}`, type: 'local' } },
    userA.token,
  );
  const rawKey = keyRes.json.data?.createControllerKey?.rawKey as string | undefined;
  if (!rawKey) {
    throw new Error(`createControllerKey failed: ${JSON.stringify(keyRes.json.errors ?? keyRes.json)}`);
  }

  const fake = await openFakeController(rawKey);
  const workspacePath = `/tmp/mia-ws-${stamp}`;
  const wsRes = await gql(
    CREATE_WORKSPACE,
    { input: { controllerId: fake.controllerId, path: workspacePath } },
    userA.token,
  );
  const workspaceId = wsRes.json.data?.createWorkspace?.id as string | undefined;
  if (!workspaceId) {
    throw new Error(`createWorkspace failed: ${JSON.stringify(wsRes.json.errors ?? wsRes.json)}`);
  }

  const sessionId = await startSessionWithRelay(fake.socket, fake.controllerId, workspaceId, userA.token);

  return {
    userA,
    userB,
    socket: fake.socket,
    controllerId: fake.controllerId,
    workspaceId,
    workspacePath,
    sessionId,
    rawKey,
  };
}

/**
 * fake controller 应答 `fs:read-file`（会话文件预览 relay），支持自定义 `truncated` 与 `sizeBytes`。
 * 键为绝对路径；缺省 `sizeBytes = Buffer.byteLength(content, 'utf8')`。
 * 未命中的路径返回失败结果，agent-api 侧落 `not found`。
 */
export function respondFileReadsWithSize(
  socket: ClientSocket,
  files: FileReadMap = {},
): void {
  socket.on('fs:read-file', (data: { requestId: string; path: string }) => {
    const entry = files[data.path];
    if (entry === undefined) {
      socket.emit('fs:read-file:result', {
        requestId: data.requestId,
        success: false,
        error: 'not found',
      });
      return;
    }
    const content = typeof entry === 'string' ? entry : entry.content;
    const truncated = typeof entry === 'string' ? false : (entry.truncated ?? false);
    const sizeBytes =
      typeof entry === 'string'
        ? Buffer.byteLength(content, 'utf8')
        : (entry.sizeBytes ?? Buffer.byteLength(content, 'utf8'));
    socket.emit('fs:read-file:result', {
      requestId: data.requestId,
      success: true,
      content,
      truncated,
      sizeBytes,
    });
  });
}

/** 记录 `fs:read-file` 请求（不解包内容），用于负向断言「越界路径未下发命令」。 */
export function recordFsReadRequests(socket: ClientSocket): FsReadRecorder {
  const requests: Array<{ requestId: string; path: string }> = [];
  socket.on('fs:read-file', (data: { requestId: string; path: string }) => {
    requests.push({ requestId: data.requestId, path: data.path });
  });
  return {
    requests,
    clear() {
      requests.length = 0;
    },
  };
}

/** `sessionFileContent` 包装，保留逐字错误与 `extensions.code`。 */
export async function queryFileContent(
  token: string,
  sessionId: string,
  path: string,
): Promise<GqlResponse> {
  return gql(SESSION_FILE_CONTENT, { sessionId, path }, token);
}

/** 直读 `sessionreviews` 事实源（需 MONGODB_URI）。 */
export async function readReviewDoc(id: string): Promise<Record<string, any> | null> {
  return withDb(async (db) => {
    const doc = await db
      .collection('sessionreviews')
      .findOne({ _id: new mongoose.Types.ObjectId(id) });
    return (doc as Record<string, any> | null) ?? null;
  });
}

const INTROSPECT_TYPE = `
  query IntrospectType($name: String!) {
    __type(name: $name) {
      kind
      fields { name type { kind name ofType { name } } }
      inputFields { name type { kind name ofType { name } } }
    }
  }
`;

/** GraphQL 类型内省：对象类型读 `fields`，输入类型读 `inputFields`。 */
export async function introspectType(name: string): Promise<GqlResponse> {
  return gql(INTROSPECT_TYPE, { name });
}
