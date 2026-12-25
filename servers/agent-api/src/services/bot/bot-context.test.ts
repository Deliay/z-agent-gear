import { describe, it, expect } from 'vitest';
import {
  assembleBotContext,
  BOT_CONTEXT_MAX_LENGTH,
  BOT_MEMORY_CONTEXT_MAX,
  BOT_MEMORY_TRUNCATION_HINT,
} from './bot-context.js';

describe('assembleBotContext', () => {
  it('assembles identity, soul and memory without truncation when within budget', () => {
    const out = assembleBotContext({
      name: '运维管家',
      description: '负责日常巡检',
      soulMarkdown: '# 人设\n保持冷静',
      memoryMarkdown: '- 服务 A 在端口 8080',
    });
    expect(out).toContain('运维管家');
    expect(out).toContain('负责日常巡检');
    expect(out).toContain('# 人设');
    expect(out).toContain('服务 A 在端口 8080');
    expect(out).not.toContain(BOT_MEMORY_TRUNCATION_HINT);
    expect(out.length).toBeLessThanOrEqual(BOT_CONTEXT_MAX_LENGTH);
  });

  it('truncates memory above 12000 chars and appends fixed hint', () => {
    const longMem = 'M'.repeat(BOT_MEMORY_CONTEXT_MAX + 500);
    const out = assembleBotContext({
      name: '记忆测试',
      memoryMarkdown: longMem,
    });
    expect(out).toContain(BOT_MEMORY_TRUNCATION_HINT);
    expect(out).not.toContain('M'.repeat(BOT_MEMORY_CONTEXT_MAX + 1));
  });

  it('truncates soul when total exceeds 32000 chars without throwing', () => {
    const hugeSoul = 'S'.repeat(40_000);
    const out = assembleBotContext({
      name: '超长人设',
      soulMarkdown: hugeSoul,
      memoryMarkdown: '重要约定',
    });
    expect(out.length).toBeLessThanOrEqual(BOT_CONTEXT_MAX_LENGTH);
    expect(out).toContain('超长人设');
    expect(out).toContain('重要约定');
    expect(out).toContain('已截断');
  });
});
