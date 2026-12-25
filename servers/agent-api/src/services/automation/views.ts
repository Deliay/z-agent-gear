import type { AutomationRunStatus } from '../../models/automation-trigger.js';

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date().toISOString();
}

function nullableString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  return String(value);
}

export interface AutomationRunView {
  id: string;
  triggerId: string;
  workspaceId: string;
  source: string;
  status: AutomationRunStatus;
  sourceSummary: string;
  dedupeKey: string | null;
  createdResourceType: string | null;
  createdResourceId: string | null;
  errorCode: string | null;
  error: string | null;
  durationMs: number | null;
  createdAt: string;
}

export function mapAutomationRun(doc: Record<string, unknown>): AutomationRunView {
  return {
    id: String(doc._id ?? doc.id ?? ''),
    triggerId: String(doc.triggerId ?? ''),
    workspaceId: String(doc.workspaceId ?? ''),
    source: String(doc.source ?? ''),
    status: doc.status as AutomationRunStatus,
    sourceSummary: String(doc.sourceSummary ?? ''),
    dedupeKey: nullableString(doc.dedupeKey),
    createdResourceType: nullableString(doc.createdResourceType),
    createdResourceId: nullableString(doc.createdResourceId),
    errorCode: nullableString(doc.errorCode),
    error: nullableString(doc.error),
    durationMs:
      typeof doc.durationMs === 'number' && Number.isFinite(doc.durationMs)
        ? Math.round(doc.durationMs as number)
        : null,
    createdAt: iso(doc.createdAt),
  };
}
