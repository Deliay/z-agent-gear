/**
 * ACP Harness 能力过滤（单一出处）。
 *
 * `AcpCapability` 目录同时包含结构化会话（ACP）与终端 CLI（PTY_CLI）两种运行形态。
 * PTY_CLI 不参与 Chat 消息流、待发队列、轮次快照、Handoff、工作流/工作组/Bot/自动化/Issue 会话
 * 等 ACP-only 链路，因此这些选择器必须过滤掉 PTY_CLI；缺省/旧数据按 ACP 兼容处理。
 */
export interface AcpCapabilityLike {
  protocolMode?: string | null;
}

/** 是否为可参与结构化会话链路的 ACP Harness（缺省按 ACP 兼容）。 */
export function isAcpCapability(capability: AcpCapabilityLike): boolean {
  return capability.protocolMode !== 'PTY_CLI';
}

/** 过滤出 ACP 能力列表（保留服务端顺序）。 */
export function filterAcpCapabilities<T extends AcpCapabilityLike>(
  capabilities: T[] | null | undefined,
): T[] {
  return (capabilities ?? []).filter(isAcpCapability);
}
