import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  getValue,
  setValue,
  removeKey,
  listKeys,
  getArtifactKeys,
  addRejectRecord,
  artifactKey,
  encodeBlackboardKey,
  decodeBlackboardKey,
  type BlackboardInstance,
} from './blackboard.js';

function makeInstance(): BlackboardInstance & { save: ReturnType<typeof vi.fn> } {
  return {
    blackboard: new Map<string, string>(),
    blackboardTrash: new Map<string, string>(),
    blackboardUpdatedAt: new Map<string, Date>(),
    save: vi.fn().mockResolvedValue(undefined),
  };
}

describe('BlackboardService', () => {
  let instance: ReturnType<typeof makeInstance>;

  beforeEach(() => {
    instance = makeInstance();
  });

  it('B1: set/get value 读写一致，并更新 updatedAt', async () => {
    await setValue(instance, 'n1-需求-产物-需求文档', '需求内容');

    expect(getValue(instance, 'n1-需求-产物-需求文档')).toBe('需求内容');
    expect(instance.blackboardUpdatedAt.get('n1-需求-产物-需求文档')).toBeInstanceOf(Date);
    expect(instance.save).toHaveBeenCalled();

    // 覆盖写：值与 updatedAt 都更新
    const firstUpdatedAt = instance.blackboardUpdatedAt.get('n1-需求-产物-需求文档')!;
    await new Promise((r) => setTimeout(r, 2));
    await setValue(instance, 'n1-需求-产物-需求文档', '需求内容v2');
    expect(getValue(instance, 'n1-需求-产物-需求文档')).toBe('需求内容v2');
    expect(instance.blackboardUpdatedAt.get('n1-需求-产物-需求文档')!.getTime()).toBeGreaterThanOrEqual(
      firstUpdatedAt.getTime(),
    );
  });

  it('B1b: 读取不存在的 key 返回 null', () => {
    expect(getValue(instance, '不存在')).toBeNull();
  });

  it('B2: remove key 后从黑板消失、出现在垃圾桶，并记录时间', async () => {
    await setValue(instance, 'n1-需求-产物-需求文档', '需求内容');

    await removeKey(instance, 'n1-需求-产物-需求文档');

    expect(getValue(instance, 'n1-需求-产物-需求文档')).toBeNull();
    expect(instance.blackboard.has('n1-需求-产物-需求文档')).toBe(false);
    expect(instance.blackboardTrash.get('n1-需求-产物-需求文档')).toBe('需求内容');
    expect(instance.blackboardUpdatedAt.get('n1-需求-产物-需求文档')).toBeInstanceOf(Date);
    expect(instance.save).toHaveBeenCalled();
  });

  it('B2b: remove 不存在的 key 拒绝', async () => {
    await expect(removeKey(instance, '不存在')).rejects.toThrow(/不存在/);
  });

  it('B3: 产物 key 前缀匹配 {nodeId}-{nodeName}-产物，仅返回该节点产物 keys', async () => {
    await setValue(instance, 'n1-技术方案-产物-方案文档', 'A');
    await setValue(instance, 'n1-技术方案-产物-评审记录', 'B');
    await setValue(instance, 'n2-代码实现-产物-代码', 'C'); // 其他节点
    await setValue(instance, 'n1-技术方案-其他', 'D'); // 同节点但非产物
    await setValue(instance, '打回-n1-1', '{}'); // 打回记录
    await removeKey(instance, 'n2-代码实现-产物-代码'); // 已入垃圾桶的不返回

    const keys = getArtifactKeys(instance, 'n1', '技术方案');
    expect(keys).toHaveLength(2);
    expect(keys).toContain('n1-技术方案-产物-方案文档');
    expect(keys).toContain('n1-技术方案-产物-评审记录');
  });

  it('B4: 打回记录 key 为 打回-{nodeId}-{序号}，序号递增，内容含 reason/来源/时间', async () => {
    const key1 = await addRejectRecord(instance, 'n2', '方案不完整', 'n3');
    const key2 = await addRejectRecord(instance, 'n2', '仍有问题', 'n3');
    const otherNodeKey = await addRejectRecord(instance, 'n9', '别的节点打回', 'n1');

    expect(key1).toBe('打回-n2-1');
    expect(key2).toBe('打回-n2-2');
    // 不同 nodeId 序号独立
    expect(otherNodeKey).toBe('打回-n9-1');

    const record = JSON.parse(getValue(instance, '打回-n2-1')!);
    expect(record.reason).toBe('方案不完整');
    expect(record.fromNodeId).toBe('n3');
    expect(new Date(record.at).getTime()).not.toBeNaN();
    expect(instance.blackboardUpdatedAt.get('打回-n2-2')).toBeInstanceOf(Date);
  });

  it('B4b: 打回记录被移除后序号继续递增（不复用垃圾桶中的序号）', async () => {
    await addRejectRecord(instance, 'n2', '第一次', 'n3');
    await removeKey(instance, '打回-n2-1');

    const key = await addRejectRecord(instance, 'n2', '第二次', 'n3');
    expect(key).toBe('打回-n2-2');
  });

  it('listKeys 返回当前黑板 keys（不含垃圾桶）', async () => {
    await setValue(instance, 'k1', 'v1');
    await setValue(instance, 'k2', 'v2');
    await removeKey(instance, 'k1');

    expect(listKeys(instance)).toEqual(['k2']);
  });

  it('B5: key 编码可逆，`.` / `$` / `%` 均被安全转义且不产生冲突', () => {
    const cases = ['n1-1. 需求评审-产物-README.md', 'n1-x-产物-v1.0.2', 'n1-x-产物-$ref', 'n1-x-产物-a%2Eb'];
    for (const key of cases) {
      const encoded = encodeBlackboardKey(key);
      expect(encoded).not.toContain('.');
      expect(encoded.startsWith('$')).toBe(false);
      expect(decodeBlackboardKey(encoded)).toBe(key);
    }
    // 不同逻辑 key 编码后仍不同（`%` 转义避免 `%2E` 与 `.` 冲突）
    expect(encodeBlackboardKey('a.b')).not.toBe(encodeBlackboardKey('a%2Eb'));
  });

  it('B6: 节点名/产物标题含 `.` 或 `$` 时，读写/列表/垃圾桶全程使用可读逻辑 key', async () => {
    const nodeName = '1. 需求评审';
    const title = 'README.md';
    const key = artifactKey('n1', nodeName, title);

    await setValue(instance, key, '评审内容');

    // 存储层 key 无非法字符，逻辑层 key 保持可读
    const [storedKey] = [...instance.blackboard.keys()];
    expect(storedKey).not.toContain('.');
    expect(listKeys(instance)).toEqual([key]);
    expect(getArtifactKeys(instance, 'n1', nodeName)).toEqual([key]);
    expect(getValue(instance, key)).toBe('评审内容');
    expect(instance.blackboardUpdatedAt.get(storedKey)).toBeInstanceOf(Date);

    await removeKey(instance, key);
    expect(getValue(instance, key)).toBeNull();
    expect([...instance.blackboardTrash.keys()]).toEqual([storedKey]);
  });

  it('B10: 逻辑 key `a.b` 与 `a%2Eb` 共存时各自读写，removeKey 不误删', async () => {
    await setValue(instance, 'a.b', 'DOT');
    await setValue(instance, 'a%2Eb', 'PERCENT');

    expect(getValue(instance, 'a.b')).toBe('DOT');
    expect(getValue(instance, 'a%2Eb')).toBe('PERCENT');
    expect(listKeys(instance).sort()).toEqual(['a%2Eb', 'a.b'].sort());

    await removeKey(instance, 'a%2Eb');

    // 只删除 a%2Eb 对应的编码项；a.b 的存储项保留
    expect(getValue(instance, 'a.b')).toBe('DOT');
    expect(instance.blackboard.has('a%252Eb')).toBe(false);
    expect(instance.blackboard.has('a%2Eb')).toBe(true);
    expect(instance.blackboardTrash.get('a%252Eb')).toBe('PERCENT');
  });

  it('B11: 历史未编码含 `%` 的产物 key 仍能被 getArtifactKeys 命中并可读删', async () => {
    const nodeName = '进度100%';
    const historicalKey = artifactKey('n1', nodeName, 'x');
    // 模拟升级前落库的未编码原文
    instance.blackboard.set(historicalKey, '历史值');
    const newKey = artifactKey('n1', nodeName, 'y');
    await setValue(instance, newKey, '新值');

    expect(getArtifactKeys(instance, 'n1', nodeName).sort()).toEqual([historicalKey, newKey].sort());
    expect(getValue(instance, historicalKey)).toBe('历史值');
    expect(getValue(instance, newKey)).toBe('新值');

    await removeKey(instance, historicalKey);
    expect(instance.blackboard.has(historicalKey)).toBe(false);
    expect(instance.blackboardTrash.get(historicalKey)).toBe('历史值');
    expect(getValue(instance, newKey)).toBe('新值');
  });

  it('B12: 同一逻辑 key 的新编码与历史原文共存时去重，编码版本优先', async () => {
    const nodeName = '进度100%';
    const logicalKey = artifactKey('n1', nodeName, 'z');
    instance.blackboard.set(logicalKey, '历史值');
    await setValue(instance, logicalKey, '新值');

    expect(getArtifactKeys(instance, 'n1', nodeName)).toEqual([logicalKey]);
    expect(getValue(instance, logicalKey)).toBe('新值');

    await removeKey(instance, logicalKey);
    expect(instance.blackboard.has(encodeBlackboardKey(logicalKey))).toBe(false);
    // 历史原文仍保留，不被编码版本的删除动作误删
    expect(instance.blackboard.has(logicalKey)).toBe(true);
  });

  it('B7: 产物标题含 `v1.0.2` / `$ref` 时仍可正常写入与复用', async () => {
    const nodeName = '设计';
    await setValue(instance, artifactKey('n1', nodeName, 'v1.0.2'), '版本产物');
    await setValue(instance, artifactKey('n1', nodeName, '$ref'), '引用产物');

    expect(getArtifactKeys(instance, 'n1', nodeName)).toEqual([
      artifactKey('n1', nodeName, 'v1.0.2'),
      artifactKey('n1', nodeName, '$ref'),
    ]);
    expect(getValue(instance, artifactKey('n1', nodeName, 'v1.0.2'))).toBe('版本产物');
    expect(getValue(instance, artifactKey('n1', nodeName, '$ref'))).toBe('引用产物');
  });
});
