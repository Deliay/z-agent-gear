import { useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import { Scale } from 'lucide-react'
import { ADMIN_RECONCILIATION_REPORTS } from '@/graphql/queries'
import { RUN_RECONCILIATION } from '@/graphql/mutations'
import type { GetAdminReconciliationReportsQuery, ReconciliationReportData } from '@/graphql/types'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { QueryError } from '@/components/ui/query-error'
import { LoadingSkeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/lib/format'

// R10-6：与后端 RECONCILIATION_LINES 全量对齐（7 条），避免其余线被误标为「资源对账」。
const LINES = [
  { value: 'funds', label: '资金对账' },
  { value: 'metering', label: '计量对账' },
  { value: 'resources', label: '资源对账' },
  { value: 'events', label: '事件对账' },
  { value: 'rollups', label: '汇总对账' },
  { value: 'apiCalls', label: '模型调用对账' },
  { value: 'containerInvoices', label: '云容器凭证对账' },
] as const

const LINE_LABELS: Record<string, string> = Object.fromEntries(
  LINES.map((line) => [line.value, line.label]),
)

export default function ReconciliationPage() {
  const [reports, setReports] = useState<ReconciliationReportData[] | null>(null)
  const [running, setRunning] = useState(false)
  const { data, loading, error, refetch } = useQuery<GetAdminReconciliationReportsQuery>(
    ADMIN_RECONCILIATION_REPORTS,
  )
  const [runReconciliation] = useMutation(RUN_RECONCILIATION)

  const run = async (line?: string) => {
    setRunning(true)
    try {
      const result = await runReconciliation({ variables: { line: line ?? null } })
      const next = (result.data as { runReconciliation?: ReconciliationReportData[] } | undefined)
        ?.runReconciliation
      setReports(next ?? [])
      toast.success('对账完成')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '对账失败')
    } finally {
      setRunning(false)
    }
  }

  const shown = reports ?? data?.adminReconciliationReports ?? []

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-heading text-xl font-semibold text-foreground">对账中心</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            按资金、计量、资源、事件、汇总、模型调用与云容器凭证七条线运行对账，差异项醒目展示。
          </p>
        </div>
        <Button onClick={() => run()} disabled={running}>
          运行全部对账
        </Button>
      </div>

      <div className="flex flex-wrap gap-2">
        {LINES.map((line) => (
          <Button key={line.value} variant="outline" size="sm" onClick={() => run(line.value)} disabled={running}>
            {line.label}
          </Button>
        ))}
      </div>

      {loading && !data && !reports ? (
        <LoadingSkeleton rows={3} />
      ) : error && !data && !reports ? (
        <QueryError message={error.message} onRetry={() => void refetch()} />
      ) : shown.length === 0 ? (
        <EmptyState icon={Scale} title="尚无对账结果" description="点击上方按钮运行对账。" />
      ) : (
        shown.map((report) => (
          <Card key={`${report.line}-${report.ranAt}`}>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle>{LINE_LABELS[report.line] ?? report.line}</CardTitle>
              <div className="flex items-center gap-2 text-sm">
                <span className="tabular-nums text-muted-foreground">{formatDateTime(report.ranAt)}</span>
                <Badge variant={report.errorCount > 0 ? 'destructive' : 'success'} className="tabular-nums">
                  {report.errorCount > 0 ? `${report.errorCount} 项差错` : '通过'}
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="space-y-2 text-sm">
              <div className="tabular-nums text-muted-foreground">检查 {report.checkedCount} 项</div>
              {report.errors.length > 0 && (
                <pre className="max-h-64 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-all">
                  {JSON.stringify(report.errors, null, 2)}
                </pre>
              )}
            </CardContent>
          </Card>
        ))
      )}
    </div>
  )
}
