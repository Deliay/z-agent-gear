import { describe, it, expect } from 'vitest';
import { listAutomationWebhookPresets } from './webhook-presets.js';
import {
  compileAutomationTemplate,
  renderAutomationTemplate,
} from './template-engine.js';

describe('webhook-presets 内置外部系统预设', () => {
  it('包含 4 套预设且配置符合契约', () => {
    const presets = listAutomationWebhookPresets();
    const byKey = new Map(presets.map((preset) => [preset.key, preset]));
    expect([...byKey.keys()]).toEqual(
      expect.arrayContaining(['gitlab-mr-issue', 'linear-issue', 'jira-issue', 'monitoring-alert']),
    );
    expect(byKey.get('gitlab-mr-issue')).toMatchObject({
      authMode: 'BEARER_TOKEN',
      signatureHeader: 'X-Gitlab-Token',
      signatureFormat: null,
    });
    expect(byKey.get('linear-issue')).toMatchObject({
      authMode: 'HMAC_SHA256',
      signatureHeader: 'Linear-Signature',
      signatureFormat: 'HEX',
    });
    expect(byKey.get('monitoring-alert')?.cooldownSec).toBe(60);
  });

  it('每套样例 JSON 合法且模板渲染无报错（不包含鉴权头回显）', async () => {
    for (const preset of listAutomationWebhookPresets()) {
      const payload = JSON.parse(preset.samplePayloadJson);
      const compiled = compileAutomationTemplate(preset.payloadTemplate);
      const rendered = await renderAutomationTemplate(
        compiled,
        {
          payload,
          headers: {},
          trigger: { id: 't1', name: preset.label, kind: 'WEBHOOK' },
          meta: { triggeredAt: '2026-12-25T00:00:00.000Z', source: 'WEBHOOK' },
        },
        { userId: 'u1', tenantId: 'tenant1', workspaceId: 'w1' },
      );
      expect(rendered.text.length).toBeGreaterThan(0);
      expect(rendered.text).not.toContain('zag_whsec_');
    }
  });
});
