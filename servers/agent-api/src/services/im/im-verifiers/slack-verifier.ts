import crypto from 'node:crypto';
import { timingSafeEqualString, verifyTimestampWindow } from '../im-verify.js';

export interface SlackVerifyResult {
  ok: boolean;
  reason?: 'IM_SIGNATURE_INVALID' | 'IM_TIMESTAMP_OUT_OF_WINDOW';
}

export interface SlackVerifyInput {
  rawBody: Buffer;
  signature?: string;
  timestamp?: string;
  signingSecret: string;
  nowMs?: number;
}

export function verifySlackSignature(input: SlackVerifyInput): SlackVerifyResult {
  if (!input.signingSecret || !input.signingSecret.trim()) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  if (!verifyTimestampWindow(input.timestamp, input.nowMs)) {
    return { ok: false, reason: 'IM_TIMESTAMP_OUT_OF_WINDOW' };
  }
  const base = `v0:${input.timestamp}:${input.rawBody.toString('utf8')}`;
  const expected = `v0=${crypto.createHmac('sha256', input.signingSecret).update(base).digest('hex')}`;
  if (!input.signature || !timingSafeEqualString(input.signature.trim(), expected)) {
    return { ok: false, reason: 'IM_SIGNATURE_INVALID' };
  }
  return { ok: true };
}

export function parseSlackPayload(rawBody: Buffer, contentType?: string): Record<string, unknown> {
  const text = rawBody.toString('utf8');
  if (contentType && contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(text);
    const payload = params.get('payload');
    if (payload) {
      try {
        const parsed = JSON.parse(payload);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    }
    return Object.fromEntries(params.entries());
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
