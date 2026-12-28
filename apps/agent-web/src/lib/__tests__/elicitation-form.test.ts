import { describe, expect, it } from 'vitest';
import { isSupportedElicitationSchema } from '../elicitation-form';
import type { ElicitationRequestedSchema } from '../../graphql/types';

const schema = (properties: Record<string, unknown>): ElicitationRequestedSchema =>
  ({ type: 'object', properties } as unknown as ElicitationRequestedSchema);

describe('isSupportedElicitationSchema（F21 支持子集守卫）', () => {
  it('支持标量/枚举/带枚举数组', () => {
    expect(
      isSupportedElicitationSchema(
        schema({
          text: { type: 'string' },
          count: { type: 'number' },
          flag: { type: 'boolean' },
          choice: { type: 'string', enum: ['a', 'b'] },
          single: { type: 'string', oneOf: [{ const: 'x', title: 'X' }] },
          tags: { type: 'array', items: { type: 'string', enum: ['a', 'b'] } },
        }),
      ),
    ).toBe(true);
  });

  it('拒绝嵌套 object、无枚举 array、anyOf 等复杂 schema', () => {
    expect(isSupportedElicitationSchema(schema({ nested: { type: 'object', properties: {} } }))).toBe(false);
    expect(isSupportedElicitationSchema(schema({ tags: { type: 'array', items: { type: 'string' } } }))).toBe(false);
    expect(isSupportedElicitationSchema(schema({ choice: { type: 'string', anyOf: [{ const: 'a' }] } }))).toBe(false);
    expect(isSupportedElicitationSchema({ type: 'string' } as unknown as ElicitationRequestedSchema)).toBe(false);
  });
});
