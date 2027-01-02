import { describe, it, expect, vi } from 'vitest';

vi.mock('../../config/index.js', () => ({
  config: { frontendUrl: 'https://app.example.com' },
}));

import {
  buildIssueNodeInput,
  buildIssueTriggerComment,
  buildTriggerInstanceName,
  buildWorkflowUrl,
} from './issues-prompts.js';

describe('issues-prompts', () => {
  it('工作流地址与回评文案', () => {
    expect(buildWorkflowUrl('inst-1')).toBe('https://app.example.com/workflows/inst-1');
    expect(buildIssueTriggerComment('inst-1')).toBe(
      '工作流已经触发创建，Issue 的后续修改将不会影响工作流的执行。\n工作流地址：https://app.example.com/workflows/inst-1 ，点击查看。',
    );
  });

  it('首人类节点输入含 Issue 内容与缺省值', () => {
    expect(
      buildIssueNodeInput({
        repoFullName: 'Deliay/z-agent-gear',
        issueNumber: 42,
        issueTitle: '标题',
        issueUrl: 'https://github.com/Deliay/z-agent-gear/issues/42',
        issueAuthor: null,
        issueBody: '正文',
      }),
    ).toBe(
      [
        '来源：GitHub Issue Deliay/z-agent-gear#42',
        '标题：标题',
        '链接：https://github.com/Deliay/z-agent-gear/issues/42',
        '提交人：未知',
        '',
        '正文',
      ].join('\n'),
    );
  });

  it('正常标题直接作为实例名，不含仓库与 Issue 序号前缀', () => {
    const name = buildTriggerInstanceName('a/b', 1, '修复登录跳转问题');
    expect(name).toBe('修复登录跳转问题');
    expect(name).not.toContain('a/b#1');
  });

  it('保留内部空白、符号与多语言字符，仅去除首尾空白', () => {
    expect(buildTriggerInstanceName('acme/demo', 43, '  修复 登录 #47: [API] & 边界  ')).toBe(
      '修复 登录 #47: [API] & 边界',
    );
    expect(buildTriggerInstanceName('acme/demo', 44, '\t\n 修复 🚀 登录（边界） \n')).toBe(
      '修复 🚀 登录（边界）',
    );
  });

  it('去空白后恰好 64 字符完整保留', () => {
    const exact64 = `${'a'.repeat(60)}1234`;
    expect(buildTriggerInstanceName('a/b', 1, exact64)).toBe(exact64);
    expect(buildTriggerInstanceName('a/b', 1, `  ${exact64}  `)).toBe(exact64);
  });

  it('65 与 100 字符标题截断为前 64 字符，不追加省略号', () => {
    const over65 = 'b'.repeat(65);
    const name65 = buildTriggerInstanceName('a/b', 1, over65);
    expect(name65).toBe(over65.slice(0, 64));
    expect(name65.length).toBe(64);
    expect(name65.endsWith('…')).toBe(false);
    expect(name65.endsWith('...')).toBe(false);
    expect(name65).not.toContain('a/b#1');

    const over100 = 'x'.repeat(100);
    const name100 = buildTriggerInstanceName('a/b', 1, over100);
    expect(name100).toBe(over100.slice(0, 64));
    expect(name100.length).toBe(64);
    expect(name100).not.toContain('a/b#1');
  });

  it('支持自定义 maxLength，默认仍为 64', () => {
    expect(buildTriggerInstanceName('a/b', 1, 'abcdefghijkl', 10)).toBe('abcdefghij');
    expect(buildTriggerInstanceName('a/b', 1, 'y'.repeat(80)).length).toBe(64);
  });

  it('空字符串或纯空白标题兜底为 owner/repo#number', () => {
    expect(buildTriggerInstanceName('owner/repo', 123, '')).toBe('owner/repo#123');
    expect(buildTriggerInstanceName('owner/repo', 123, '   \t\n  ')).toBe('owner/repo#123');
    expect(buildTriggerInstanceName('Deliay/z-agent-gear', 7, '  ')).toBe('Deliay/z-agent-gear#7');
  });

  it('兜底名称超过 64 字符同样截断至 64 且无省略号', () => {
    const repo = `${'a'.repeat(31)}/${'b'.repeat(32)}`;
    const fallback = `${repo}#123456`.trim();
    const name = buildTriggerInstanceName(repo, 123456, '  ');
    expect(name.length).toBe(64);
    expect(name).toBe(fallback.slice(0, 64));
    expect(name.endsWith('…')).toBe(false);
    expect(name.endsWith('...')).toBe(false);
  });

  it('多语言与 emoji 标题不抛错，截断口径与 JS slice 一致', () => {
    const title = '🚀'.repeat(40);
    const name = buildTriggerInstanceName('a/b', 1, title);
    expect(() => buildTriggerInstanceName('a/b', 1, title)).not.toThrow();
    expect(name).toBe(title.slice(0, 64));
    expect(name.length).toBe(64);
  });
});
