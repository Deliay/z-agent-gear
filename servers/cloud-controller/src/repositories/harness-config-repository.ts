import { HarnessConfig } from '../models/harness-config.js';

export interface HarnessConfigRepository {
  findByKeys(keys: string[]): Promise<Map<string, string[]>>;
}

export class MongoHarnessConfigRepository implements HarnessConfigRepository {
  async findByKeys(keys: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    if (keys.length === 0) return result;
    const docs = (await HarnessConfig.find({ harnessKey: { $in: keys } })
      .select('harnessKey tuiAttachCommand')
      .lean()) as Array<{ harnessKey?: string | null; tuiAttachCommand?: unknown }>;
    for (const doc of docs) {
      if (!doc.harnessKey) continue;
      result.set(
        doc.harnessKey,
        Array.isArray(doc.tuiAttachCommand) ? doc.tuiAttachCommand.map(String) : [],
      );
    }
    return result;
  }
}

export class InMemoryHarnessConfigRepository implements HarnessConfigRepository {
  private readonly store = new Map<string, string[]>();

  constructor(initial: Record<string, string[]> = {}) {
    for (const [key, value] of Object.entries(initial)) {
      this.store.set(key, [...value]);
    }
  }

  async findByKeys(keys: string[]): Promise<Map<string, string[]>> {
    const result = new Map<string, string[]>();
    for (const key of keys) {
      if (this.store.has(key)) result.set(key, [...(this.store.get(key) ?? [])]);
    }
    return result;
  }
}
