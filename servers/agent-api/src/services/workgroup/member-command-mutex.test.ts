import { describe, it, expect } from 'vitest';
import { memberCommandKey, memberCommandMutex } from './member-command-mutex.js';

/**
 * T-WGLOCK1~2（#762）：成员级命令串行锁。
 *
 * 唯一 key 拼装点：消息「先停后发」调度与运行期换模型必须共用同一把锁与同一个 key，
 * 否则二者会交错执行（停止 / 切换 / 投递互相打断）。
 */
describe('member-command-mutex（T-WGLOCK1~2）', () => {
  it('T-WGLOCK1: 同 key 串行（任务不重叠），不同 key 并行', async () => {
    const events: string[] = [];
    const run = (label: string, ms: number) => async () => {
      events.push(`${label}:start`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      events.push(`${label}:end`);
    };

    const first = memberCommandMutex.runExclusive('wg-1:dev', run('a', 30));
    const second = memberCommandMutex.runExclusive('wg-1:dev', run('b', 5));
    await Promise.all([first, second]);

    // 同 key：a 完整结束后 b 才开始
    expect(events).toEqual(['a:start', 'a:end', 'b:start', 'b:end']);

    const parallelEvents: string[] = [];
    const task = (label: string, ms: number) => async () => {
      parallelEvents.push(`${label}:start`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      parallelEvents.push(`${label}:end`);
    };
    await Promise.all([
      memberCommandMutex.runExclusive('wg-1:dev', task('x', 20)),
      memberCommandMutex.runExclusive('wg-1:qa', task('y', 20)),
    ]);
    // 不同 key：两个任务均先开始（互不阻塞）
    expect(parallelEvents.slice(0, 2).sort()).toEqual(['x:start', 'y:start']);
  });

  it('T-WGLOCK2: key 拼装唯一且稳定（同一组/成员恒等）', () => {
    expect(memberCommandKey('wg-1', 'dev')).toBe('workgroup-command:wg-1:dev');
    expect(memberCommandKey('wg-1', 'dev')).toBe(memberCommandKey('wg-1', 'dev'));
    expect(memberCommandKey('wg-1', 'dev')).not.toBe(memberCommandKey('wg-1', 'qa'));
    expect(memberCommandKey('wg-1', 'dev')).not.toBe(memberCommandKey('wg-2', 'dev'));
  });
});
