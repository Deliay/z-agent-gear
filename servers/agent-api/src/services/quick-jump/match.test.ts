import { describe, it, expect } from 'vitest';
import {
  botRoute,
  compareQuickJumpItems,
  controllerRoute,
  encodeDocumentPath,
  escapeRegExp,
  knowledgeBaseDocumentId,
  knowledgeBaseDocumentRoute,
  normalizeQuery,
  scoreFields,
  sessionRoute,
  tokenizeQuery,
  workflowRoute,
  workgroupRoute,
  workingDirectoryRoute,
} from './match.js';

describe('quick-jump match（纯函数）', () => {
  it('query 归一化：trim + NFKC + 小写，空白切分为 AND tokens', () => {
    expect(normalizeQuery('  ＡＢＣ  ')).toBe('abc');
    expect(tokenizeQuery('  Fix   LOGIN  ')).toEqual(['fix', 'login']);
    expect(tokenizeQuery('   ')).toEqual([]);
    expect(tokenizeQuery('a a b')).toEqual(['a', 'b']);
  });

  it('regex 特殊字符转义后按字面匹配', () => {
    expect(escapeRegExp('.*+?()[]{}^$|\\')).toBe('\\.\\*\\+\\?\\(\\)\\[\\]\\{\\}\\^\\$\\|\\\\');
    expect(scoreFields('.*', ['a.*b'])).not.toBeNull();
    expect(scoreFields('.*', ['plain text'])).toBeNull();
    expect(scoreFields('a+b', ['a+b'])).toBeGreaterThan(scoreFields('a+b', ['x a+b y']) ?? 0);
  });

  it('多 token 为 AND，任一 token 未命中返回 null；跨字段命中有组合分', () => {
    expect(scoreFields('alpha beta', ['alpha', 'beta'])).not.toBeNull();
    expect(scoreFields('alpha gamma', ['alpha beta'])).toBeNull();
    expect(scoreFields('', ['alpha'])).toBeNull();
    const bothFields = scoreFields('alpha beta', ['alpha', 'beta'])!;
    const oneField = scoreFields('alpha beta', ['alpha beta'])!;
    expect(bothFields).toBeGreaterThan(0);
    expect(oneField).toBeGreaterThan(0);
  });

  it('评分顺序：精确 > 前缀 > token 边界 > 子串；大小写/全半角/中文片段可命中', () => {
    const exact = scoreFields('login', ['login'])!;
    const prefix = scoreFields('login', ['login-page'])!;
    const boundary = scoreFields('login', ['user-login-page'])!;
    const substring = scoreFields('login', ['reloginx'])!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(boundary);
    expect(boundary).toBeGreaterThan(substring);
    expect(scoreFields('ＬＯＧＩＮ', ['Login Page'])).not.toBeNull();
    expect(scoreFields('登录', ['修复登录缺陷'])).not.toBeNull();
  });

  it('稳定排序比较器：score desc → kind 固定顺序 → updatedAt desc（空值末尾）→ id asc', () => {
    const items = [
      { id: 'b', kind: 'BOT' as const, score: 100, updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 'a', kind: 'BOT' as const, score: 100, updatedAt: '2026-01-01T00:00:00.000Z' },
      { id: 's', kind: 'SESSION' as const, score: 100, updatedAt: null },
      { id: 'top', kind: 'KNOWLEDGE_BASE_DOCUMENT' as const, score: 200, updatedAt: null },
      { id: 'new', kind: 'BOT' as const, score: 100, updatedAt: '2026-02-01T00:00:00.000Z' },
    ];
    const sorted = [...items].sort(compareQuickJumpItems);
    expect(sorted.map((item) => item.id)).toEqual(['top', 's', 'new', 'a', 'b']);
  });

  it('路由构造全部为站内相对路径，KB 路径逐段编码与前端 knowledgeBaseDocHref 同口径', () => {
    expect(sessionRoute('s 1')).toBe('/sessions/s%201');
    expect(botRoute('b1')).toBe('/bots/b1');
    expect(controllerRoute('c1')).toBe('/settings?controllerId=c1');
    expect(workingDirectoryRoute('w1')).toBe('/sessions?workingDirectoryId=w1');
    expect(workflowRoute('f1')).toBe('/workflows/f1');
    expect(workgroupRoute('g1')).toBe('/workgroups/g1');
    expect(encodeDocumentPath('/docs/中文 文档/a b.md')).toBe('/docs/%E4%B8%AD%E6%96%87%20%E6%96%87%E6%A1%A3/a%20b.md');
    expect(knowledgeBaseDocumentId('kb1', '/docs/a.md')).toBe('kb1:/docs/a.md');
    expect(knowledgeBaseDocumentRoute('kb1', '/docs/中文 文档/a b.md')).toBe(
      '/knowledge-bases/kb1/docs/%E4%B8%AD%E6%96%87%20%E6%96%87%E6%A1%A3/a%20b.md',
    );
    for (const route of [
      sessionRoute('s1'),
      botRoute('b1'),
      controllerRoute('c1'),
      workingDirectoryRoute('w1'),
      workflowRoute('f1'),
      workgroupRoute('g1'),
      knowledgeBaseDocumentRoute('kb1', '/a.md'),
    ]) {
      expect(route.startsWith('/')).toBe(true);
      expect(route).not.toMatch(/https?:|javascript:|^\/\//);
    }
  });
});
