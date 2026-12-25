import { describe, it, expect } from 'vitest';
import {
  isJsonSafe,
  isPlainJson,
  sanitizeElicitationPayload,
  sanitizePermissionPayload,
  sanitizeReviewPayload,
  truncateString,
} from './sanitize.js';

describe('needs-you sanitize（Mixed 清洗）', () => {
  it('permission.toolCall 仅对象且 toolCallId 非空字符串时按白名单清洗', () => {
    expect(
      sanitizePermissionPayload({
        toolCall: {
          toolCallId: 'tc-1',
          title: 'Bash',
          kind: 'shell',
          rawInput: { command: 'ls' },
          locations: [{ path: '/a' }],
          secret: 'drop',
        },
      }).toolCall,
    ).toEqual({
      toolCallId: 'tc-1',
      title: 'Bash',
      kind: 'shell',
      rawInput: { command: 'ls' },
      locations: [{ path: '/a' }],
    });
    for (const toolCall of [
      'string',
      ['array'],
      null,
      { title: 'no-id' },
      { toolCallId: '' },
      { toolCallId: '   ' },
      { toolCallId: 123 },
    ]) {
      expect(sanitizePermissionPayload({ toolCall }).toolCall).toBeNull();
    }
    expect(
      sanitizePermissionPayload({
        toolCall: { toolCallId: 'tc-2', title: 5, kind: {}, rawInput: 'text', locations: [1, 2] },
      }).toolCall,
    ).toEqual({
      toolCallId: 'tc-2',
      title: null,
      kind: null,
      rawInput: 'text',
      locations: [1, 2],
    });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(
      sanitizePermissionPayload({ toolCall: { toolCallId: 'tc-3', rawInput: cyclic, locations: undefined } })
        .toolCall,
    ).toMatchObject({ rawInput: null, locations: null });
  });

  it('permission.options 过滤非法项、按 optionId 去重、兜底 []', () => {
    expect(
      sanitizePermissionPayload({
        options: [
          { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
          { optionId: 'allow_once', name: '重复', kind: 'allow_once' },
          { optionId: 'bad-kind', name: '未知', kind: 'other' },
          { optionId: '', name: '空', kind: 'allow_once' },
          { optionId: 'reject', name: '', kind: 'reject_once' },
          null,
          'string',
          { optionId: 'always', name: '始终允许', kind: 'allow_always' },
        ],
      }).options,
    ).toEqual([
      { optionId: 'allow_once', name: '允许一次', kind: 'allow_once' },
      { optionId: 'always', name: '始终允许', kind: 'allow_always' },
    ]);
    expect(sanitizePermissionPayload({ options: 'not-array' }).options).toEqual([]);
    expect(sanitizePermissionPayload({}).options).toEqual([]);
  });

  it('elicitation：mode 仅 form/url，message/url 仅字符串，requestedSchema 仅 plain JSON 对象', () => {
    expect(
      sanitizeElicitationPayload({
        mode: 'form',
        message: '请输入',
        url: 'https://example.com',
        requestedSchema: { type: 'object', properties: { a: { type: 'string' } } },
      }),
    ).toEqual({
      mode: 'form',
      message: '请输入',
      url: 'https://example.com',
      requestedSchema: { type: 'object', properties: { a: { type: 'string' } } },
    });
    expect(
      sanitizeElicitationPayload({
        mode: 'other',
        message: 42,
        url: { href: 'x' },
        requestedSchema: ['array'],
      }),
    ).toEqual({ mode: null, message: null, url: null, requestedSchema: null });
    expect(sanitizeElicitationPayload({ mode: 'url', requestedSchema: 'string' })).toMatchObject({
      mode: 'url',
      requestedSchema: null,
    });
  });

  it('review.files 从 {path,absPath} 子文档提取非空 path 并兼容旧字符串，丢弃畸形项', () => {
    const rawFiles = [
      { path: 'src/a.ts', absPath: '/w/src/a.ts' },
      { path: 'src/b.ts', absPath: '/w/src/b.ts' },
      'legacy.ts',
      null,
      12,
      { path: '' },
      { path: '   ' },
      { absPath: '/w/no-path' },
      { path: 123 },
      {},
      { path: 'src/a.ts', absPath: '/w/src/a.ts' },
    ];
    expect(sanitizeReviewPayload({ files: rawFiles, summary: '背景' })).toEqual({
      files: ['src/a.ts', 'src/b.ts', 'legacy.ts'],
      summary: '背景',
    });
    expect(sanitizeReviewPayload({ files: 'bad', summary: 99 })).toEqual({
      files: [],
      summary: null,
    });
    expect(sanitizeReviewPayload({ files: null, summary: '   ' })).toEqual({
      files: [],
      summary: null,
    });
  });

  it('JSON-safe helpers 与字符串截断', () => {
    expect(isJsonSafe({ a: [1, 'x', true, null] })).toBe(true);
    expect(isJsonSafe(undefined)).toBe(false);
    expect(isJsonSafe(() => 1)).toBe(false);
    expect(isJsonSafe(new Date())).toBe(false);
    expect(isPlainJson({ a: 1 })).toBe(true);
    expect(isPlainJson([1])).toBe(false);
    expect(isPlainJson('x')).toBe(false);
    expect(isPlainJson(null)).toBe(false);
    expect(truncateString('abcdef', 4)).toBe('a...');
    expect(truncateString('abc', 4)).toBe('abc');
  });
});
