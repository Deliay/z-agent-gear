import { logger as rootLogger } from '../../observability/logger.js';
import { withSpan } from '../../observability/trace.js';
import { getWorkspaceContext } from '../workspace-context.js';
import { sessionService } from '../session.js';
import { botService } from '../bot/bot-service.js';
import { controllerService } from '../controller.js';
import { workingDirectoryService } from '../working-directory.js';
import { workflowInstanceService } from '../workflow/instance.js';
import { listActiveGroupsForQuickJump } from '../workgroup/summary.js';
import { knowledgeBaseService } from '../knowledge-base-service.js';
import {
  botRoute,
  compareQuickJumpItems,
  controllerRoute,
  knowledgeBaseDocumentId,
  knowledgeBaseDocumentRoute,
  normalizeQuery,
  scoreFields,
  sessionRoute,
  workflowRoute,
  workgroupRoute,
  workingDirectoryRoute,
} from './match.js';
import {
  QUICK_JUMP_SOURCE_TIMEOUT_MS,
  quickJumpCandidateCap,
  type QuickJumpItem,
  type QuickJumpKind,
  type QuickJumpResult,
  type QuickJumpSourceResult,
  type ScoredQuickJumpItem,
} from './types.js';

const log = rootLogger.child({ component: 'quick-jump' });

type Row = Record<string, unknown>;

interface InternalSourceResult extends QuickJumpSourceResult {
  matchedCount: number;
  degraded?: boolean;
}

interface SourceContext {
  query: string;
  cap: number;
  workspaceId: string | null;
}

function toIsoString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === 'string') return value || null;
  return null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('source timeout')), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

function matchRows(
  rows: Row[],
  tokens: string,
  cap: number,
  workspaceId: string | null,
  source: {
    kind: QuickJumpKind;
    fields: (row: Row) => unknown[];
    id: (row: Row) => string;
    title: (row: Row) => string;
    subtitle: (row: Row) => string | null;
    route: (row: Row) => string;
    updatedAt: (row: Row) => string | null;
  },
): InternalSourceResult {
  const scored: ScoredQuickJumpItem[] = [];
  for (const row of rows) {
    const id = source.id(row);
    const title = source.title(row);
    if (!id || !title) continue;
    const score = scoreFields(tokens, source.fields(row));
    if (score === null) continue;
    scored.push({
      id,
      kind: source.kind,
      title,
      subtitle: source.subtitle(row),
      route: source.route(row),
      workspaceId,
      updatedAt: source.updatedAt(row),
      score,
    });
  }
  scored.sort(compareQuickJumpItems);
  return {
    items: scored.slice(0, cap),
    matchedCount: scored.length,
    truncated: scored.length >= cap,
  };
}

/**
 * 全局快速跳转只读检索（7 源并行；单源 150ms 预算；异常/无上下文安全降级）。
 * 不写库、不缓存；日志不记录 query 原文。
 */
export class QuickJumpSearchService {
  async search(userId: string, rawQuery: string, limit: number): Promise<QuickJumpResult> {
    const query = normalizeQuery(rawQuery);
    if (!query) {
      return { items: [], truncated: false, partial: false };
    }
    const ws = getWorkspaceContext();
    const workspaceId = ws?.id ?? null;
    const hasWorkspace = Boolean(ws);
    const cap = quickJumpCandidateCap(limit);
    const startedAt = Date.now();

    return withSpan(
      'quickjump.search',
      { userId, workspaceId, limit },
      async (span) => {
        let controllersPromise: Promise<Row[]> | null = null;
        const loadControllers = (): Promise<Row[]> => {
          controllersPromise ??= controllerService.findAllByUser(userId) as Promise<Row[]>;
          return controllersPromise;
        };

        const ctx: SourceContext = { query, cap, workspaceId };
        const sources: Array<{ name: string; run: () => Promise<InternalSourceResult> }> = [
          {
            name: 'SESSION',
            run: async () => {
              const rows = (await sessionService.findAllByUser(userId, {
                includeWorkflowSessions: false,
                archived: false,
              })) as Row[];
              return matchRows(rows, ctx.query, ctx.cap, workspaceId, {
                kind: 'SESSION',
                fields: (row) => [row.title, row.cwd, row.worktreePath, row.worktreeBranch],
                id: (row) => String(row.id ?? row._id ?? ''),
                title: (row) => text(row.title),
                subtitle: (row) => text(row.controllerName) || text(row.cwd) || null,
                route: (row) => sessionRoute(String(row.id ?? row._id ?? '')),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
          {
            name: 'BOT',
            run: async () => {
              if (!hasWorkspace) {
                return { items: [], matchedCount: 0, truncated: false, degraded: true };
              }
              const rows = (await botService.listForQuickJump(userId)) as unknown as Row[];
              return matchRows(rows, ctx.query, ctx.cap, workspaceId, {
                kind: 'BOT',
                fields: (row) => [row.name, row.slug, row.description],
                id: (row) => String(row.id ?? ''),
                title: (row) => text(row.name),
                subtitle: (row) => [text(row.scope), text(row.slug)].filter(Boolean).join(' · ') || null,
                route: (row) => botRoute(String(row.id ?? '')),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
          {
            name: 'CONTROLLER',
            run: async () => {
              const rows = (await loadControllers()).filter((row) => row.status === 'online');
              return matchRows(rows, ctx.query, ctx.cap, workspaceId, {
                kind: 'CONTROLLER',
                fields: (row) => [row.name, row.hostname],
                id: (row) => String(row.id ?? ''),
                title: (row) => text(row.name),
                subtitle: (row) => `${text(row.type) || 'local'} · 在线`,
                route: (row) => controllerRoute(String(row.id ?? '')),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
          {
            name: 'WORKING_DIRECTORY',
            run: async () => {
              const [directories, controllers] = await Promise.all([
                workingDirectoryService.findAllByUser(userId),
                loadControllers(),
              ]);
              const controllerNameById = new Map(
                controllers.map((controller) => [String(controller.id ?? ''), text(controller.name)]),
              );
              return matchRows(directories, ctx.query, ctx.cap, workspaceId, {
                kind: 'WORKING_DIRECTORY',
                fields: (row) => [
                  row.name,
                  row.path,
                  controllerNameById.get(String(row.controllerId ?? '')) ?? '',
                ],
                id: (row) => String(row.id ?? ''),
                title: (row) => text(row.name),
                subtitle: (row) => {
                  const controllerName = controllerNameById.get(String(row.controllerId ?? ''));
                  return [controllerName, text(row.path)].filter(Boolean).join(' · ') || null;
                },
                route: (row) => workingDirectoryRoute(String(row.id ?? '')),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
          {
            name: 'WORKFLOW_INSTANCE',
            run: async () => {
              const rows = ((await workflowInstanceService.listLight(userId, { archived: false })) as Row[])
                .filter((row) => row.finishedAt === null || row.finishedAt === undefined);
              const activeNames = (row: Row): string[] => {
                const nodes = Array.isArray(row.nodes) ? (row.nodes as Row[]) : [];
                const names = nodes
                  .filter((node) => ['READY', 'RUNNING', 'REWORK', 'QUEUED'].includes(String(node.status)))
                  .map((node) => text(node.name))
                  .filter(Boolean);
                const current = Array.isArray(row.currentNodeNames)
                  ? (row.currentNodeNames as unknown[]).map((name) => String(name ?? '')).filter(Boolean)
                  : [];
                const last = text(row.lastNodeName);
                return Array.from(new Set([...current, ...names, ...(last ? [last] : [])]));
              };
              return matchRows(rows, ctx.query, ctx.cap, workspaceId, {
                kind: 'WORKFLOW_INSTANCE',
                fields: (row) => [row.name, ...activeNames(row)],
                id: (row) => String(row._id ?? row.id ?? ''),
                title: (row) => text(row.name),
                subtitle: (row) => {
                  const names = activeNames(row);
                  return names.length > 0 ? names.join('、') : null;
                },
                route: (row) => workflowRoute(String(row._id ?? row.id ?? '')),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
          {
            name: 'WORKGROUP',
            run: async () => {
              const rows = (await listActiveGroupsForQuickJump(userId)) as unknown as Row[];
              return matchRows(rows, ctx.query, ctx.cap, workspaceId, {
                kind: 'WORKGROUP',
                fields: (row) => [row.name, row.goal],
                id: (row) => String(row.id ?? ''),
                title: (row) => text(row.name),
                subtitle: (row) =>
                  `${Number(row.memberCount) || 0} 名成员 · ${text(row.status) || 'ACTIVE'}`,
                route: (row) => workgroupRoute(String(row.id ?? '')),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
          {
            name: 'KNOWLEDGE_BASE_DOCUMENT',
            run: async () => {
              if (!hasWorkspace) {
                return { items: [], matchedCount: 0, truncated: false, degraded: true };
              }
              const rows = (await knowledgeBaseService.listTreeForQuickJump(userId)) as unknown as Row[];
              return matchRows(rows, ctx.query, ctx.cap, workspaceId, {
                kind: 'KNOWLEDGE_BASE_DOCUMENT',
                fields: (row) => [
                  row.title,
                  row.path,
                  Array.isArray(row.tags) ? row.tags.join(' ') : '',
                  row.description,
                ],
                id: (row) => {
                  const kbId = String(row.knowledgeBaseId ?? '');
                  const path = String(row.path ?? '');
                  return kbId && path ? knowledgeBaseDocumentId(kbId, path) : '';
                },
                title: (row) => {
                  const title = text(row.title);
                  if (title) return title;
                  const path = text(row.path);
                  const segments = path.split('/').filter(Boolean);
                  return segments[segments.length - 1] ?? '';
                },
                subtitle: (row) => {
                  const kbName = text(row.knowledgeBaseName);
                  const path = text(row.path);
                  return [kbName, path].filter(Boolean).join(' · ') || null;
                },
                route: (row) =>
                  knowledgeBaseDocumentRoute(
                    String(row.knowledgeBaseId ?? ''),
                    String(row.path ?? ''),
                  ),
                updatedAt: (row) => toIsoString(row.updatedAt),
              });
            },
          },
        ];

        const settled = await Promise.allSettled(
          sources.map(async (source) => ({
            name: source.name,
            result: await withTimeout(source.run(), QUICK_JUMP_SOURCE_TIMEOUT_MS),
          })),
        );

        let partial = false;
        let sourceTruncated = false;
        let mergedCount = 0;
        const merged: ScoredQuickJumpItem[] = [];
        const branchCounts: Record<string, number> = {};

        for (let index = 0; index < settled.length; index += 1) {
          const outcome = settled[index]!;
          const sourceName = sources[index]!.name;
          if (outcome.status === 'rejected') {
            partial = true;
            branchCounts[sourceName] = 0;
            const reason = outcome.reason;
            log.warn(
              {
                err: reason instanceof Error ? reason : undefined,
                branch: sourceName,
                userId,
                workspaceId,
              },
              'quick-jump source degraded',
            );
            continue;
          }
          const { result } = outcome.value;
          if (result.degraded) partial = true;
          if (result.truncated) sourceTruncated = true;
          mergedCount += result.matchedCount;
          branchCounts[sourceName] = result.items.length;
          merged.push(...(result.items as ScoredQuickJumpItem[]));
        }

        merged.sort(compareQuickJumpItems);
        const truncated = sourceTruncated || mergedCount > limit;
        const items: QuickJumpItem[] = merged.slice(0, limit).map((item) => ({
          id: item.id,
          kind: item.kind,
          title: item.title,
          subtitle: item.subtitle,
          route: item.route,
          workspaceId: item.workspaceId,
          updatedAt: item.updatedAt,
        }));
        const durationMs = Date.now() - startedAt;

        span.setAttribute('partial', partial);
        span.setAttribute('truncated', truncated);
        span.setAttribute('resultCount', items.length);
        span.setAttribute('durationMs', durationMs);
        span.setAttribute('branchCounts', JSON.stringify(branchCounts));
        log.info(
          {
            userId,
            workspaceId,
            resultCount: items.length,
            branchCounts,
            durationMs,
            partial,
            truncated,
          },
          'quickjump.search completed',
        );

        return { items, truncated, partial };
      },
    );
  }
}

export const quickJumpSearchService = new QuickJumpSearchService();
