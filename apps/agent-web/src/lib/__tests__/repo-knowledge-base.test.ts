import { describe, it, expect } from 'vitest';
import {
  decodeRepoKnowledgeBaseId,
  encodeRepoKnowledgeBaseId,
  isRepoKnowledgeBaseId,
  projectBotKnowledgeBaseId,
  sourceLabel,
} from '../repo-knowledge-base';

describe('repo-knowledge-base id（T-RKB-WEB-L1）', () => {
  it('repo: 前缀判定', () => {
    expect(isRepoKnowledgeBaseId('repo:ws-1:zag:a')).toBe(true);
    expect(isRepoKnowledgeBaseId('507f1f77bcf86cd799439011')).toBe(false);
    expect(isRepoKnowledgeBaseId('')).toBe(false);
  });

  it('三段解码（folder decodeURIComponent）', () => {
    expect(
      decodeRepoKnowledgeBaseId('repo:ws-1:docs:%E5%9B%A2%E9%98%9F%20%E8%A7%84%E8%8C%83'),
    ).toEqual({ workingDirectoryId: 'ws-1', source: 'DOCS', folder: '团队 规范' });
    expect(decodeRepoKnowledgeBaseId('repo:ws-1:zag:a')).toEqual({
      workingDirectoryId: 'ws-1',
      source: 'ZAG',
      folder: 'a',
    });
    expect(decodeRepoKnowledgeBaseId('repo:ws-1:docs-root:guides')).toEqual({
      workingDirectoryId: 'ws-1',
      source: 'DOCS_ROOT',
      folder: 'guides',
    });
  });

  it('非法形态返回 null', () => {
    expect(decodeRepoKnowledgeBaseId('repo:ws-1')).toBeNull();
    expect(decodeRepoKnowledgeBaseId('repo:ws-1:other:a')).toBeNull();
    expect(decodeRepoKnowledgeBaseId('repo:ws-1:zag:')).toBeNull();
    expect(decodeRepoKnowledgeBaseId('repo:ws-1:zag:%E0%A4%A')).toBeNull();
    expect(decodeRepoKnowledgeBaseId('abc')).toBeNull();
  });

  it('sourceLabel 四个来源（含 ZAG_BOTS）', () => {
    expect(sourceLabel('ZAG')).toBe('.zag/knowledges');
    expect(sourceLabel('DOCS')).toBe('docs/knowledges');
    expect(sourceLabel('DOCS_ROOT')).toBe('docs（一层文件夹）');
    expect(sourceLabel('ZAG_BOTS')).toBe('.zag/bots');
  });

  it('ZAG_BOTS 编解码与项目 Bot 知识库 id 同口径', () => {
    expect(decodeRepoKnowledgeBaseId('repo:ws-1:zag-bots:ops-bot')).toEqual({
      workingDirectoryId: 'ws-1',
      source: 'ZAG_BOTS',
      folder: 'ops-bot',
    });
    expect(
      encodeRepoKnowledgeBaseId({ workingDirectoryId: 'ws-1', source: 'ZAG_BOTS', folder: 'ops bot' }),
    ).toBe('repo:ws-1:zag-bots:ops%20bot');
    expect(projectBotKnowledgeBaseId('ws-1', 'ops-bot')).toBe('repo:ws-1:zag-bots:ops-bot');
    expect(decodeRepoKnowledgeBaseId(projectBotKnowledgeBaseId('wd-9', 'release-helper'))).toEqual({
      workingDirectoryId: 'wd-9',
      source: 'ZAG_BOTS',
      folder: 'release-helper',
    });
  });
});
