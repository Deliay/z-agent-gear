import type { Socket } from 'socket.io-client';

/**
 * 会话验收夹具载荷（验收报告 D-02 / D-04）。
 *
 * - D-02：权限审批请求必须携带完整 ACP ToolCall（`title` / `kind` / `rawInput`），
 *   否则 `InteractionCard` 只能渲染通用「权限审批」形态，无法验证标题行、kind 徽标
 *   与 `$ 命令` 摘要块。视觉复验 02/06 屏的权限卡即由本夹具驱动。
 * - D-04：真实文件跟踪载荷 = `read` tool call（带 `locations`）+ fake controller 对
 *   `fs:read-file` 的应答，驱动预览区 `PreviewTabBar` / `PreviewPane` 出现文件标签
 *   与内容，而不是「暂无预览内容」空态。
 */

export interface PermissionOptionFixture {
  optionId: string;
  name: string;
  kind: string;
}

export const DEFAULT_PERMISSION_OPTIONS: PermissionOptionFixture[] = [
  { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
];

export interface PermissionRequestFixtureInput {
  requestId: string;
  sessionId: string;
  toolCallId: string;
  /** 工具标题（卡片标题行） */
  title: string;
  /** ACP ToolCall kind（execute / edit / read ...，驱动徽标与摘要口径） */
  kind: string;
  /** 原始输入（execute 用 `command`，edit/write/delete 用 `filePath`/`path`） */
  rawInput: Record<string, unknown>;
  locations?: Array<{ path: string; line?: number }>;
  options?: PermissionOptionFixture[];
  /** 权限请求外层标题/描述（可选，仅通知弹窗语义） */
  headerTitle?: string;
  headerDetail?: string;
}

/** 构造 `acp:permission` 载荷：完整 ToolCall 形态，避免权限卡退化为通用占位。 */
export function permissionRequestFixture(input: PermissionRequestFixtureInput): Record<string, unknown> {
  return {
    requestId: input.requestId,
    sessionId: input.sessionId,
    toolCall: {
      toolCallId: input.toolCallId,
      title: input.title,
      kind: input.kind,
      rawInput: input.rawInput,
      ...(input.locations ? { locations: input.locations } : {}),
    },
    ...(input.headerTitle ? { title: input.headerTitle } : {}),
    ...(input.headerDetail ? { detail: input.headerDetail } : {}),
    options: input.options ?? DEFAULT_PERMISSION_OPTIONS,
  };
}

/** fake controller 侧发送完整权限请求。 */
export function emitPermissionRequest(socket: Socket, input: PermissionRequestFixtureInput): void {
  socket.emit('acp:permission', permissionRequestFixture(input));
}

export interface ToolCallFixtureInput {
  sessionId: string;
  toolCallId: string;
  title: string;
  kind: string;
  status?: 'pending' | 'in_progress' | 'completed' | 'failed';
  rawInput?: Record<string, unknown>;
  locations?: Array<{ path: string; line?: number }>;
  content?: unknown[];
}

/** 构造 ACP `tool_call` 的 `acp:message` 载荷。 */
export function toolCallFixture(input: ToolCallFixtureInput): Record<string, unknown> {
  return {
    sessionId: input.sessionId,
    message: {
      type: 'tool_call',
      content: JSON.stringify({
        sessionUpdate: 'tool_call',
        toolCallId: input.toolCallId,
        title: input.title,
        kind: input.kind,
        status: input.status ?? 'completed',
        ...(input.rawInput ? { rawInput: input.rawInput } : {}),
        ...(input.locations ? { locations: input.locations } : {}),
        ...(input.content ? { content: input.content } : {}),
      }),
    },
  };
}

export function emitToolCall(socket: Socket, input: ToolCallFixtureInput): void {
  socket.emit('acp:message', toolCallFixture(input));
}

export interface ReadToolCallFixtureInput {
  sessionId: string;
  toolCallId: string;
  path: string;
  line?: number;
  title?: string;
}

/**
 * 发送 `read` 工具调用（D-04 文件跟踪载荷）。
 * 需先在 fake controller 上通过 `respondFileReads` 注册 `fs:read-file` 应答，
 * 否则前端预览会一直停在骨架/错误态。
 */
export function emitReadToolCall(socket: Socket, input: ReadToolCallFixtureInput): void {
  emitToolCall(socket, {
    sessionId: input.sessionId,
    toolCallId: input.toolCallId,
    title: input.title ?? 'Read',
    kind: 'read',
    status: 'completed',
    locations: [{ path: input.path, line: input.line ?? 1 }],
  });
}
