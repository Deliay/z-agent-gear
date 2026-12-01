import type * as acp from '@agentclientprotocol/sdk';
import type { AcpAuthMethodData, SessionConfigOptionData } from './types.js';

type RawConfigOption = {
  id?: string;
  configId?: string;
  name: string;
  description?: string | null;
  category?: string | null;
  type: string;
  currentValue?: unknown;
  options?: unknown;
};

export function extractConfigOptions(
  configOptions: ReadonlyArray<RawConfigOption> | null | undefined,
): SessionConfigOptionData[] {
  if (!configOptions) return [];
  return configOptions.map((opt) => {
    const base = {
      id: opt.id ?? opt.configId ?? '',
      name: opt.name,
      description: opt.description ?? null,
      category: opt.category ?? null,
    };
    if (opt.type === 'boolean') {
      return {
        ...base,
        type: 'boolean' as const,
        currentValue: String(opt.currentValue),
        options: [],
      };
    }
    const options = Array.isArray(opt.options)
      ? (opt.options as Array<acp.SessionConfigSelectOption | acp.SessionConfigSelectGroup>).flatMap((o) =>
          'group' in o
            ? o.options.map((inner) => ({ value: inner.value, name: `${o.name}/${inner.name}` }))
            : [{ value: o.value, name: o.name }],
        )
      : [];
    return {
      ...base,
      type: 'select' as const,
      currentValue: typeof opt.currentValue === 'string' ? opt.currentValue : null,
      options,
    };
  });
}

export function toAuthMethods(authMethods: ReadonlyArray<Record<string, unknown>> | undefined | null): AcpAuthMethodData[] {
  if (!authMethods || authMethods.length === 0) return [];
  return authMethods.map((m) => {
    const id = String(m.id ?? '');
    if ('type' in m) {
      const wireType = typeof m.type === 'string' ? m.type : undefined;
      const kind = wireType === 'env_var' ? 'env_var' : wireType === 'terminal' ? 'terminal' : 'agent';
      return {
        id,
        kind,
        description: typeof m.description === 'string' ? m.description : null,
        url: typeof m.url === 'string' ? m.url : null,
      };
    }
    return { id, kind: 'agent', description: null, url: null };
  });
}
