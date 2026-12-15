import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger } from '../../logger';
import { PREVIEW_EVENTS, blockLengthBucket, logPreviewEvent } from '../preview-events';

describe('preview-events（事件名/级别/字段白名单/不打印正文）', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('固定事件名与级别映射', () => {
    const debugSpy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    const infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {});
    const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

    logPreviewEvent(PREVIEW_EVENTS.markdownUnmappable, { reason: 'unmappable' });
    logPreviewEvent(PREVIEW_EVENTS.highlightUnsupported, { reason: 'unsupported' });
    logPreviewEvent(PREVIEW_EVENTS.htmlSelectorInvalid, { reason: 'too-long' });
    expect(debugSpy).toHaveBeenCalledWith({ reason: 'unmappable' }, PREVIEW_EVENTS.markdownUnmappable);
    expect(infoSpy).toHaveBeenCalledWith({ reason: 'unsupported' }, PREVIEW_EVENTS.highlightUnsupported);
    expect(warnSpy).toHaveBeenCalledWith({ reason: 'too-long' }, PREVIEW_EVENTS.htmlSelectorInvalid);
  });

  it('非白名单字段（正文/innerHtml/token）被丢弃', () => {
    const spy = vi.spyOn(logger, 'debug').mockImplementation(() => {});
    logPreviewEvent(PREVIEW_EVENTS.markdownFallback, {
      resolutionLevel: 'block',
      blockLengthBucket: blockLengthBucket(120),
      reason: 'fallback',
      // 故意传入非白名单字段验证过滤
      body: '敏感批注正文',
      innerHtml: '<p>secret</p>',
      token: 'tok',
    } as never);
    const payload = spy.mock.calls[0][0] as Record<string, unknown>;
    expect(payload).toEqual({
      resolutionLevel: 'block',
      blockLengthBucket: '64-256',
      reason: 'fallback',
    });
    expect(JSON.stringify(payload)).not.toContain('敏感');
    expect(JSON.stringify(payload)).not.toContain('tok');
  });

  it('blockLengthBucket 分级稳定', () => {
    expect(blockLengthBucket(0)).toBe('0');
    expect(blockLengthBucket(10)).toBe('<64');
    expect(blockLengthBucket(100)).toBe('64-256');
    expect(blockLengthBucket(500)).toBe('256-1024');
    expect(blockLengthBucket(2000)).toBe('>=1024');
  });
});
