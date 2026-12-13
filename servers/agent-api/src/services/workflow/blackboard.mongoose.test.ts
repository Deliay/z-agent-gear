import { describe, it, expect } from 'vitest';
import { WorkflowInstance } from '../../models/workflow-instance.js';
import { artifactKey, encodeBlackboardKey, putValue } from './blackboard.js';

/**
 * 回归：Mongoose 9 的 Map 不接受含 `.` 或以 `$` 开头的 key
 * （`Mongoose maps do not support keys that contain "."`）。
 * 黑板的节点名/产物标题来自用户输入，必须在落库前完成安全编码。
 */
describe('Blackboard Mongoose Map 兼容性', () => {
  it('B8: 节点名含 `1. 需求评审`、标题含 `README.md` / `v1.0.2` / `$ref` 可安全写入文档 Map', () => {
    const doc = new WorkflowInstance({ name: '回归实例' });
    const logicalKeys = [
      artifactKey('n1', '1. 需求评审', 'README.md'),
      artifactKey('n1', '1. 需求评审', 'v1.0.2'),
      artifactKey('n1', '1. 需求评审', '$ref'),
    ];

    for (const key of logicalKeys) {
      expect(() => putValue(doc, key, '内容')).not.toThrow();
      const storedKey = encodeBlackboardKey(key);
      expect(doc.blackboard.get(storedKey)).toBe('内容');
      expect(() => doc.blackboardUpdatedAt.get(storedKey)).not.toThrow();
    }
  });

  it('B9: 未编码的含 `.` key 直接写入会抛错（证明编码为根因修复而非绕过）', () => {
    const doc = new WorkflowInstance({ name: '回归实例' });
    expect(() => doc.blackboard.set('n1-1. 需求评审-产物-README.md', '内容')).toThrow(
      /Mongoose maps do not support keys that contain/,
    );
  });
});
