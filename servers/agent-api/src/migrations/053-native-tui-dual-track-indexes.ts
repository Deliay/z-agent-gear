import mongoose from 'mongoose';
import { logger } from '../observability/logger.js';
import { ensureIndex } from './index-utils.js';

const log = logger.child({ component: 'migration/053-native-tui-dual-track-indexes' });

export const name = '053-native-tui-dual-track-indexes';

type Collection = ReturnType<typeof mongoose.connection.collection>;

export const NATIVE_TUI_INDEXES = [
  {
    collection: 'sessions',
    keys: { terminalTakeoverActive: 1, terminalTakeoverLeaseExpiresAt: 1 },
    options: {
      name: 'session_takeover_sweep',
      partialFilterExpression: { terminalTakeoverActive: true },
    },
  },
  {
    collection: 'sessions',
    keys: { protocolMode: 1, status: 1 },
    options: { name: 'session_protocol_mode' },
  },
  {
    collection: 'todoitems',
    keys: {
      userId: 1,
      type: 1,
      'cliAttentionData.sessionId': 1,
      'cliAttentionData.attentionSeq': 1,
    },
    options: {
      name: 'uniq_todo_cli_attention',
      unique: true,
      partialFilterExpression: { type: 'cli_attention_request' },
    },
  },
  {
    collection: 'todoitems',
    keys: { 'cliAttentionData.sessionId': 1 },
    options: { name: 'todo_cli_attention_session' },
  },
] as const;

export async function run(): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) {
    log.warn('mongodb connection not ready, skip native tui indexes');
    return;
  }
  for (const index of NATIVE_TUI_INDEXES) {
    const collection = db.collection(index.collection) as Collection;
    await ensureIndex(collection, index.keys as never, index.options as never);
    log.info({ collection: index.collection, index: index.options.name }, 'native tui index ensured');
  }
}
