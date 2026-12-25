import { logger, type LogLevel } from '../logger';
import type { MarkdownResolutionLevel } from './types';

/**
 * 预览批注可观测事件固定口径（提案 §3.4 / 实现计划 FE-7）。
 * 只允许结构化白名单字段，禁止透传文件正文、批注正文、innerHtml、token。
 */
export const PREVIEW_EVENTS = {
  markdownUnmappable: 'preview.markdown.unmappable',
  markdownFallback: 'preview.markdown.fallback',
  highlightUnsupported: 'preview.highlight.unsupported',
  htmlSelectorInvalid: 'preview.html.selector-invalid',
  htmlNotReady: 'preview.html.not-ready',
  htmlMessageDropped: 'preview.html.message-dropped',
  locateNotFound: 'preview.locate.not-found',
  appMessageDropped: 'preview.app.message-dropped',
  appNotReady: 'preview.app.not-ready',
  appScreenshotDegraded: 'preview.app.screenshot-degraded',
  appTokenRefreshed: 'preview.app.token-refreshed',
} as const;

export type PreviewEventName = (typeof PREVIEW_EVENTS)[keyof typeof PREVIEW_EVENTS];

export interface PreviewEventFields {
  resolutionLevel?: MarkdownResolutionLevel;
  blockLengthBucket?: string;
  commentCount?: number;
  selectorLength?: number;
  reason?: string;
}

const EVENT_LEVELS: Record<PreviewEventName, LogLevel> = {
  [PREVIEW_EVENTS.markdownUnmappable]: 'debug',
  [PREVIEW_EVENTS.markdownFallback]: 'debug',
  [PREVIEW_EVENTS.highlightUnsupported]: 'info',
  [PREVIEW_EVENTS.htmlSelectorInvalid]: 'warn',
  [PREVIEW_EVENTS.htmlNotReady]: 'warn',
  [PREVIEW_EVENTS.htmlMessageDropped]: 'debug',
  [PREVIEW_EVENTS.locateNotFound]: 'debug',
  [PREVIEW_EVENTS.appMessageDropped]: 'debug',
  [PREVIEW_EVENTS.appNotReady]: 'warn',
  [PREVIEW_EVENTS.appScreenshotDegraded]: 'info',
  [PREVIEW_EVENTS.appTokenRefreshed]: 'debug',
};

const ALLOWED_FIELDS: ReadonlyArray<keyof PreviewEventFields> = [
  'resolutionLevel',
  'blockLengthBucket',
  'commentCount',
  'selectorLength',
  'reason',
];

export function blockLengthBucket(length: number): string {
  if (!Number.isFinite(length) || length <= 0) return '0';
  if (length < 64) return '<64';
  if (length < 256) return '64-256';
  if (length < 1024) return '256-1024';
  return '>=1024';
}

/** 统一事件出口：仅保留白名单字段，事件名固定映射级别 */
export function logPreviewEvent(name: PreviewEventName, fields: PreviewEventFields = {}): void {
  const safe: Record<string, unknown> = {};
  for (const key of ALLOWED_FIELDS) {
    const value = fields[key];
    if (value === undefined) continue;
    if (typeof value === 'number') {
      if (Number.isFinite(value)) safe[key] = value;
    } else if (typeof value === 'string') {
      safe[key] = value;
    }
  }
  const level = EVENT_LEVELS[name];
  logger[level](safe, name);
}
