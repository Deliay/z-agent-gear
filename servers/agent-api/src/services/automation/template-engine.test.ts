import { describe, it, expect } from 'vitest';
import {
  AUTOMATION_RENDER_MAX_LENGTH,
  AUTOMATION_RENDER_TRUNCATED_SUFFIX,
  compileAutomationTemplate,
  compileDedupeKeyExpr,
  extractDedupeKey,
  renderAutomationTemplate,
  type TemplateRenderContext,
} from './template-engine.js';

const ids = { userId: 'u1', tenantId: 't1', workspaceId: 'w1' };

function ctx(overrides: Partial<TemplateRenderContext> = {}): TemplateRenderContext {
  return {
    payload: {},
    headers: {},
    trigger: { id: 'trig1', name: '每日巡检', kind: 'WEBHOOK' },
    meta: { triggeredAt: '2026-12-25T00:00:00.000Z', source: 'WEBHOOK' },
    ...overrides,
  };
}

describe('template-engine 安全无代码模板', () => {
  it('拦截原型链关键字与非法命名空间', () => {
    for (const expr of [
      '{{payload.__proto__.polluted}}',
      '{{payload.constructor.name}}',
      '{{payload.prototype.x}}',
      '{{process.env}}',
      '{{json:payload.__defineGetter__}}',
    ]) {
      expect(() => compileAutomationTemplate(expr)).toThrowError(
        expect.objectContaining({ code: 'AUTOMATION_INVALID_TEMPLATE' }),
      );
    }
  });

  it('嵌套点路径 / 数组下标提取；headers 鉴权头强制剥离', async () => {
    const compiled = compileAutomationTemplate(
      '{{payload.issue.title}}|{{payload.alerts[0].labels.env}}|{{headers.x-custom-event}}|{{headers.authorization}}|{{headers.x-gitlab-token}}|{{trigger.name}}',
    );
    const result = await renderAutomationTemplate(
      compiled,
      ctx({
        payload: {
          issue: { title: 'Fix login' },
          alerts: [{ labels: { env: 'prod' } }],
        },
        headers: {
          'x-custom-event': 'deploy',
          authorization: 'Bearer secret',
          'x-gitlab-token': 'secret',
        },
      }),
      ids,
    );
    expect(result.text).toBe('Fix login|prod|deploy|||每日巡检');
    expect(result.truncated).toBe(false);
    expect(result.text).not.toContain('secret');
  });

  it('对象 {{json:...}} 单次序列化（无双重引号）；uri 只编码一次', async () => {
    const compiled = compileAutomationTemplate('{{json:payload.meta}}||{{uri:payload.title}}');
    const result = await renderAutomationTemplate(
      compiled,
      ctx({ payload: { meta: { env: 'prod' }, title: 'a b/c' } }),
      ids,
    );
    expect(result.text).toBe('{"env":"prod"}||a%20b%2Fc');
  });

  it('超 4096 静态文本自动分片；50,000 字符输入安全截断至 32,000 以内', async () => {
    const source = `${'A'.repeat(6000)}{{payload.body}}`;
    const compiled = compileAutomationTemplate(source);
    expect(compiled.fragmentCount).toBeGreaterThan(2);
    const result = await renderAutomationTemplate(
      compiled,
      ctx({ payload: { body: 'B'.repeat(50_000) } }),
      ids,
    );
    expect(result.truncated).toBe(true);
    expect(result.text.length).toBeLessThanOrEqual(AUTOMATION_RENDER_MAX_LENGTH);
    expect(result.text.endsWith(AUTOMATION_RENDER_TRUNCATED_SUFFIX)).toBe(true);
  });

  it('动态 strippedHeaders：自定义 signatureHeader 在渲染与去重提取两条路径均强制剥离', async () => {
    const compiled = compileAutomationTemplate('{{headers.x-my-token}}|{{payload.ok}}');
    const result = await renderAutomationTemplate(
      compiled,
      ctx({
        payload: { ok: true },
        headers: { 'x-my-token': 'my-secret-token' },
        strippedHeaders: ['X-My-Token'],
      }),
      ids,
    );
    expect(result.text).toBe('|true');
    expect(result.text).not.toContain('my-secret-token');
    const dedupe = compileDedupeKeyExpr('k:{{headers.x-my-token}}');
    expect(
      extractDedupeKey(
        dedupe,
        ctx({
          payload: {},
          headers: { 'x-my-token': 'my-secret-token' },
          strippedHeaders: ['X-My-Token'],
        }),
      ),
    ).toBeNull();
  });

  it('D1：含占位符但全为空白时 dedupeKey 返回 null；有效字段返回截断键', () => {
    const expr = compileDedupeKeyExpr('alert:{{payload.alerts[0].fingerprint}}');
    expect(extractDedupeKey(expr, ctx({ payload: {} }))).toBeNull();
    expect(extractDedupeKey(expr, ctx({ payload: { alerts: [{ fingerprint: 'abc' }] } }))).toBe(
      'alert:abc',
    );
    const path = compileDedupeKeyExpr('payload.issue.id');
    expect(extractDedupeKey(path, ctx({ payload: { issue: { id: '42' } } }))).toBe('42');
  });
});
