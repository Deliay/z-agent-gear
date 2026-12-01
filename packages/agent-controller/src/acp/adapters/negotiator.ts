import * as acp from '@agentclientprotocol/sdk';
import { CLIENT_CAPABILITIES } from '../capabilities.js';
import { CONTROLLER_VERSION } from '../../version.js';
import { toAuthMethods } from './config-helpers.js';
import { AcpV1Adapter } from './v1-adapter.js';
import { AcpV2Adapter } from './v2-adapter.js';
import type {
  AcpInitializeResult,
  AcpProtocolAdapter,
  AcpProtocolVersion,
} from './types.js';

export interface NegotiateProtocolOptions {
  stream: acp.Stream;
  maxProtocolVersion?: AcpProtocolVersion;
  timeoutMs?: number;
  exitPromise?: Promise<never>;
  clientInfo?: { name: string; version: string };
}

export interface NegotiateProtocolResult {
  adapter: AcpProtocolAdapter;
  stream: acp.Stream;
}

export function getMaxProtocolVersion(override?: AcpProtocolVersion): AcpProtocolVersion {
  if (override === 1 || override === 2) return override;
  if (process.env.ACP_MAX_PROTOCOL_VERSION === '1') return 1;
  return 2;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function wrapStreamWithBufferedMessages(
  stream: acp.Stream,
  buffered: acp.AnyMessage[],
): acp.Stream {
  let upstreamReader: ReadableStreamDefaultReader<acp.AnyMessage> | null = null;
  const readable = new ReadableStream<acp.AnyMessage>({
    async pull(controller) {
      if (buffered.length > 0) {
        controller.enqueue(buffered.shift()!);
        return;
      }
      if (!upstreamReader) {
        upstreamReader = stream.readable.getReader();
      }
      const next = await upstreamReader.read();
      if (next.done) {
        controller.close();
      } else {
        controller.enqueue(next.value);
      }
    },
    async cancel(reason) {
      if (upstreamReader) {
        await upstreamReader.cancel(reason);
      } else {
        await stream.readable.cancel(reason);
      }
    },
  });
  return { readable, writable: stream.writable };
}

function buildInitializeResult(
  rawResult: Record<string, unknown>,
  maxVersion: AcpProtocolVersion,
  clientCapabilitiesSent: unknown,
): AcpInitializeResult {
  const rawVersion = typeof rawResult.protocolVersion === 'number' ? rawResult.protocolVersion : null;

  let negotiatedVersion: AcpProtocolVersion = 1;
  let mismatch: AcpInitializeResult['mismatch'] = null;

  if (rawVersion === 2 && maxVersion >= 2) {
    negotiatedVersion = 2;
  } else if (rawVersion === 1 || rawVersion === null) {
    negotiatedVersion = 1;
  } else {
    negotiatedVersion = 1;
    mismatch = { expectedVersion: maxVersion, agentVersion: rawVersion };
  }

  const rawInfo = asRecord(
    negotiatedVersion === 2
      ? (rawResult.info ?? rawResult.agentInfo)
      : (rawResult.agentInfo ?? rawResult.info),
  );
  const agentInfo =
    rawInfo && typeof rawInfo.name === 'string'
      ? { name: rawInfo.name, version: typeof rawInfo.version === 'string' ? rawInfo.version : null }
      : null;

  const agentCapabilitiesRaw =
    negotiatedVersion === 2
      ? (rawResult.capabilities ?? rawResult.agentCapabilities ?? null)
      : (rawResult.agentCapabilities ?? rawResult.capabilities ?? null);

  const caps = asRecord(agentCapabilitiesRaw);
  const authMethodsRaw = rawResult.authMethods ?? null;
  const authMethods = toAuthMethods(
    Array.isArray(authMethodsRaw) ? (authMethodsRaw as Array<Record<string, unknown>>) : undefined,
  );

  let promptCapabilities: AcpInitializeResult['promptCapabilities'] = null;
  let mcpCapabilities: unknown = null;
  let supportsAdditionalDirectories = false;
  let supportsDelete = false;

  if (negotiatedVersion === 2) {
    const session = asRecord(caps?.session);
    const prompt = asRecord(session?.prompt);
    if (prompt) {
      promptCapabilities = {
        image: Boolean(prompt.image),
        audio: Boolean(prompt.audio),
        embeddedContext: Boolean(prompt.embeddedContext),
      };
    }
    mcpCapabilities = session?.mcp ?? null;
    supportsAdditionalDirectories = session?.additionalDirectories != null;
    supportsDelete = session?.delete != null;
  } else {
    const prompt = asRecord(caps?.promptCapabilities);
    if (prompt) {
      promptCapabilities = {
        image: Boolean(prompt.image),
        audio: Boolean(prompt.audio),
        embeddedContext: Boolean(prompt.embeddedContext),
      };
    }
    mcpCapabilities = caps?.mcpCapabilities ?? null;
    const sessionCaps = asRecord(caps?.sessionCapabilities);
    supportsAdditionalDirectories = sessionCaps?.additionalDirectories != null;
    supportsDelete = sessionCaps?.delete != null;
  }

  return {
    protocolVersion: rawVersion,
    negotiatedVersion,
    mismatch,
    agentInfo,
    agentCapabilitiesRaw,
    clientCapabilitiesRaw: clientCapabilitiesSent,
    authMethodsRaw,
    authMethods,
    promptCapabilities,
    mcpCapabilities,
    supportsAdditionalDirectories,
    supportsDelete,
    rawResult,
  };
}

export async function negotiateProtocol(
  options: NegotiateProtocolOptions,
): Promise<NegotiateProtocolResult> {
  const maxVersion = getMaxProtocolVersion(options.maxProtocolVersion);
  const clientInfo = options.clientInfo ?? { name: 'agent-gear', version: CONTROLLER_VERSION };
  const initId = 0;

  const params =
    maxVersion === 2
      ? {
          protocolVersion: 2,
          info: clientInfo,
          capabilities: CLIENT_CAPABILITIES,
          clientInfo,
          clientCapabilities: CLIENT_CAPABILITIES,
        }
      : {
          protocolVersion: 1,
          clientInfo,
          clientCapabilities: CLIENT_CAPABILITIES,
        };

  const hasRealStreams = Boolean(
    options.stream &&
    typeof options.stream === 'object' &&
    options.stream.readable &&
    options.stream.writable &&
    typeof options.stream.readable.getReader === 'function' &&
    typeof options.stream.writable.getWriter === 'function',
  );

  if (!hasRealStreams) {
    // Fallback for unit-test mocks that stub ndJsonStream() with {} and mock acp.client().connect().
    const tempConn = acp.client().connect(options.stream);
    const initReq = tempConn.agent.request(
      acp.methods.agent.initialize,
      params as unknown as acp.InitializeRequest,
    );
    initReq.catch(() => {});
    let mockTimer: ReturnType<typeof setTimeout> | undefined;
    const mockRacers: Array<Promise<unknown>> = [initReq];
    if (options.exitPromise) mockRacers.push(options.exitPromise);
    if (options.timeoutMs && options.timeoutMs > 0) {
      mockRacers.push(
        new Promise<never>((_, reject) => {
          mockTimer = setTimeout(
            () => reject(new Error(`ACP initialize timed out after ${options.timeoutMs}ms`)),
            options.timeoutMs,
          );
        }),
      );
    }
    let rawMockResult: Record<string, unknown>;
    try {
      rawMockResult = asRecord(await Promise.race(mockRacers)) ?? {};
    } finally {
      if (mockTimer) clearTimeout(mockTimer);
    }
    const initResult = buildInitializeResult(rawMockResult, maxVersion, CLIENT_CAPABILITIES);
    const adapter: AcpProtocolAdapter =
      initResult.negotiatedVersion === 2
        ? new AcpV2Adapter(initResult)
        : new AcpV1Adapter(initResult);
    return { adapter, stream: options.stream };
  }

  const writer = options.stream.writable.getWriter();
  try {
    await writer.write({
      jsonrpc: '2.0',
      id: initId,
      method: 'initialize',
      params,
    } as acp.AnyMessage);
  } finally {
    writer.releaseLock();
  }

  const buffered: acp.AnyMessage[] = [];
  const reader = options.stream.readable.getReader();

  const readInitResponse = async (): Promise<Record<string, unknown>> => {
    while (true) {
      const next = await reader.read();
      if (next.done) {
        throw new Error('ACP stream closed before initialize response');
      }
      const msg = next.value as Record<string, unknown>;
      if ('id' in msg && msg.id === initId && !('method' in msg)) {
        if ('error' in msg && msg.error != null) {
          const errObj = asRecord(msg.error);
          throw new Error(
            typeof errObj?.message === 'string'
              ? errObj.message
              : `ACP initialize failed: ${JSON.stringify(msg.error)}`,
          );
        }
        return asRecord(msg.result) ?? {};
      }
      buffered.push(next.value);
    }
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const initReadPromise = readInitResponse();
  initReadPromise.catch(() => {});
  const racers: Array<Promise<Record<string, unknown>>> = [initReadPromise];
  if (options.exitPromise) {
    racers.push(options.exitPromise);
  }
  if (options.timeoutMs && options.timeoutMs > 0) {
    racers.push(
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`ACP initialize timed out after ${options.timeoutMs}ms`)),
          options.timeoutMs,
        );
      }),
    );
  }

  let rawResult: Record<string, unknown>;
  try {
    rawResult = await Promise.race(racers);
  } finally {
    if (timer) clearTimeout(timer);
    reader.releaseLock();
  }

  const initResult = buildInitializeResult(rawResult, maxVersion, CLIENT_CAPABILITIES);
  const adaptedStream = wrapStreamWithBufferedMessages(options.stream, buffered);
  const adapter: AcpProtocolAdapter =
    initResult.negotiatedVersion === 2
      ? new AcpV2Adapter(initResult)
      : new AcpV1Adapter(initResult);

  return { adapter, stream: adaptedStream };
}
