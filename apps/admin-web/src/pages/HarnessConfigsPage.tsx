import { useState } from 'react'
import { useMutation, useQuery } from '@apollo/client/react'
import { toast } from 'sonner'
import ArgvListEditor from '@/components/common/ArgvListEditor'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { QueryError } from '@/components/ui/query-error'
import { LoadingSkeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/lib/format'
import {
  COMPACT_COMMAND_RULE_MESSAGE,
  HARNESS_PROTOCOL_MODE_LABELS,
  mapHarnessConfigError,
  normalizeArgv,
  validateCompactCommand,
  validateTuiAttachCommand,
} from '@/lib/harness-config'
import {
  ADMIN_HARNESS_CONFIGS,
  DEFAULT_COMPACT_COMMAND,
  UPSERT_HARNESS_CONFIG,
  type AdminHarnessConfigsData,
  type HarnessConfigData,
  type HarnessConfigSource,
  type HarnessProtocolModeValue,
  type UpsertHarnessConfigData,
} from '@/graphql/harness-config'

const SOURCE_LABELS: Record<HarnessConfigSource, string> = {
  BUILTIN: '内置',
  CUSTOM: '自定义',
}

interface HarnessRowErrors {
  compactCommand?: string
  tuiAttachCommand?: string
  general?: string
}

function formatUpdatedAt(updatedAt: string | undefined): string | null {
  if (!updatedAt) return null
  const formatted = formatDateTime(updatedAt)
  return formatted === '-' ? null : formatted
}

function errorField(message: string): keyof HarnessRowErrors {
  if (message.includes('invalid compact command')) return 'compactCommand'
  if (
    message.includes('tui attach command') ||
    message.includes('command contains shell metacharacters') ||
    message.includes('shell interpreter invocation is not allowed') ||
    message.includes('placeholder in tui attach command')
  ) {
    return 'tuiAttachCommand'
  }
  return 'general'
}

/**
 * Harness 配置页：动态渲染「内置 3 + 保留内置 ACP 5 + 自定义」Harness 全集，
 * 逐行编辑「原始上下文压缩指令」与「原生终端接管命令」并逐行保存（不做整页单保存）。
 */
export default function HarnessConfigsPage() {
  const { data, loading, error, refetch } = useQuery<AdminHarnessConfigsData>(
    ADMIN_HARNESS_CONFIGS,
    { fetchPolicy: 'cache-and-network' },
  )
  const [upsertConfig] = useMutation<UpsertHarnessConfigData>(UPSERT_HARNESS_CONFIG)

  // 逐行草稿：未编辑时回显服务端值（缺失行回落默认 /compact）
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [tuiDrafts, setTuiDrafts] = useState<Record<string, string[]>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, HarnessRowErrors>>({})
  const [savingKey, setSavingKey] = useState<string | null>(null)

  const configs = data?.adminHarnessConfigs ?? []

  const compactValueOf = (config: HarnessConfigData): string =>
    drafts[config.harnessKey] ?? config.compactCommand ?? DEFAULT_COMPACT_COMMAND

  const protocolModeOf = (config: HarnessConfigData): HarnessProtocolModeValue =>
    config.protocolMode === 'PTY_CLI' ? 'PTY_CLI' : 'ACP'

  const tuiValueOf = (config: HarnessConfigData): string[] => {
    if (protocolModeOf(config) === 'PTY_CLI') return []
    return tuiDrafts[config.harnessKey] ?? config.tuiAttachCommand ?? []
  }

  const clearRowFieldError = (
    harnessKey: string,
    field: keyof HarnessRowErrors,
  ): void => {
    setRowErrors((prev) => {
      const current = prev[harnessKey]
      if (!current || !current[field]) return prev
      const next = { ...current }
      delete next[field]
      return { ...prev, [harnessKey]: next }
    })
  }

  const handleSave = async (config: HarnessConfigData) => {
    const { harnessKey, displayName } = config
    const protocolMode = protocolModeOf(config)
    const compactCommand = compactValueOf(config).trim()
    const compactValid = validateCompactCommand(compactCommand)
    if (!compactValid) {
      setRowErrors((prev) => ({
        ...prev,
        [harnessKey]: { ...prev[harnessKey], compactCommand: COMPACT_COMMAND_RULE_MESSAGE },
      }))
      return
    }

    const tuiValue = tuiValueOf(config)
    const tuiError =
      protocolMode === 'PTY_CLI' ? null : validateTuiAttachCommand(tuiValue)
    if (tuiError) {
      setRowErrors((prev) => ({
        ...prev,
        [harnessKey]: { ...prev[harnessKey], tuiAttachCommand: tuiError },
      }))
      return
    }

    const tuiAttachCommand = protocolMode === 'PTY_CLI' ? [] : normalizeArgv(tuiValue)

    setSavingKey(harnessKey)
    setRowErrors((prev) => ({ ...prev, [harnessKey]: {} }))
    try {
      await upsertConfig({
        variables: {
          harnessKey,
          compactCommand,
          runtime: { tuiAttachCommand },
        },
        refetchQueries: [ADMIN_HARNESS_CONFIGS],
      })
      setDrafts((prev) => ({ ...prev, [harnessKey]: compactCommand }))
      setTuiDrafts((prev) => ({ ...prev, [harnessKey]: tuiAttachCommand }))
      toast.success(`${displayName} 压缩指令已保存`)
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const mapped = mapHarnessConfigError(raw)
      const field = errorField(raw)
      setRowErrors((prev) => ({
        ...prev,
        [harnessKey]: { ...prev[harnessKey], [field]: mapped },
      }))
      toast.error(mapped)
    } finally {
      setSavingKey(null)
    }
  }

  if (loading && !data) {
    return (
      <div className="mx-auto max-w-6xl p-6">
        <LoadingSkeleton rows={3} />
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="p-6">
        <QueryError message={error.message} onRetry={() => void refetch()} />
      </div>
    )
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div>
        <h1 className="font-heading text-xl font-semibold text-foreground">Harness 配置</h1>
        <p className="text-sm text-muted-foreground">
          配置各 Harness 的原始上下文压缩指令与原生终端接管命令。工作流节点在返工/复工时若选择「原始会话」并开启压缩，将向该会话发送压缩指令；原生终端接管命令用于空闲 ACP 会话切换到原生 TUI。
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">压缩指令与终端接管</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {configs.length === 0 ? (
            <p className="text-sm text-muted-foreground">暂无可用 Harness</p>
          ) : (
            configs.map((config) => {
              const protocolMode = protocolModeOf(config)
              const compactValue = compactValueOf(config)
              const compactValid = validateCompactCommand(compactValue)
              const tuiValue = tuiValueOf(config)
              const tuiError =
                protocolMode === 'PTY_CLI' ? null : validateTuiAttachCommand(tuiValue)
              const errors = rowErrors[config.harnessKey]
              const saving = savingKey === config.harnessKey
              const updatedAt = formatUpdatedAt(config.updatedAt)
              const isPtyCli = protocolMode === 'PTY_CLI'
              const editorIdPrefix = `harness-tui-attach-${config.harnessKey}`
              const compactError =
                !compactValid || errors?.compactCommand
                  ? errors?.compactCommand ?? COMPACT_COMMAND_RULE_MESSAGE
                  : null
              const tuiFieldError = tuiError ?? errors?.tuiAttachCommand ?? null
              const supportsTuiAttach =
                !isPtyCli && tuiValue.some((item) => item.trim().length > 0)

              return (
                <div key={config.harnessKey} className="min-w-0 space-y-3 rounded-md bg-muted/40 p-3">
                  <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="min-w-0 break-words text-sm font-medium">
                          {config.displayName}
                        </p>
                        <Badge variant={config.source === 'BUILTIN' ? 'info' : 'outline'}>
                          {SOURCE_LABELS[config.source]}
                        </Badge>
                        <Badge variant={isPtyCli ? 'info' : 'secondary'}>
                          {HARNESS_PROTOCOL_MODE_LABELS[protocolMode]}
                        </Badge>
                        {supportsTuiAttach ? (
                          <Badge variant="success">支持终端接管</Badge>
                        ) : null}
                      </div>
                      <p className="break-all text-xs tabular-nums text-muted-foreground">
                        {config.harnessKey}
                        {updatedAt ? ` · 更新于 ${updatedAt}` : ''}
                      </p>
                      <p className="break-words text-xs text-muted-foreground">
                        {config.displayName} 云容器恢复原始会话时的压缩指令
                      </p>
                    </div>
                  </div>

                  <div className="min-w-0 space-y-1">
                    <Label htmlFor={`harness-compact-${config.harnessKey}`}>压缩指令</Label>
                    <div className="flex min-w-0 items-center gap-2">
                      <Input
                        id={`harness-compact-${config.harnessKey}`}
                        aria-label={`${config.displayName} 压缩指令`}
                        aria-invalid={Boolean(compactError)}
                        value={compactValue}
                        onChange={(e) => {
                          setDrafts((prev) => ({
                            ...prev,
                            [config.harnessKey]: e.target.value,
                          }))
                          clearRowFieldError(config.harnessKey, 'compactCommand')
                        }}
                      />
                      <Button
                        size="sm"
                        aria-label={`保存 ${config.displayName}`}
                        disabled={!compactValid || Boolean(tuiError) || saving}
                        onClick={() => void handleSave(config)}
                      >
                        {saving ? '保存中…' : '保存'}
                      </Button>
                    </div>
                    {compactError && (
                      <p className="break-words text-xs text-destructive-text">{compactError}</p>
                    )}
                  </div>

                  <div className="min-w-0 space-y-1">
                    <Label
                      htmlFor={isPtyCli ? undefined : `${editorIdPrefix}-0`}
                    >
                      原生终端接管命令
                    </Label>
                    <ArgvListEditor
                      label={`${config.displayName} 原生终端接管命令`}
                      idPrefix={editorIdPrefix}
                      testId={`tui-attach-editor-${config.harnessKey}`}
                      value={tuiValue}
                      onChange={(next) => {
                        setTuiDrafts((prev) => ({
                          ...prev,
                          [config.harnessKey]: next,
                        }))
                        clearRowFieldError(config.harnessKey, 'tuiAttachCommand')
                      }}
                      disabled={isPtyCli}
                      addLabel="添加命令项"
                      emptyHint={
                        isPtyCli ? '无接管命令' : '未配置命令项（留空表示不支持终端接管）'
                      }
                      placeholder={(index) =>
                        index === 0
                          ? '可执行文件，例如：claude-agent-acp'
                          : '参数，例如：--resume={{acpSessionId}}'
                      }
                      hint={
                        isPtyCli
                          ? '终端 CLI 形态不支持接管命令'
                          : '第 1 项填写可执行文件；可用占位符：{{acpSessionId}}、{{cwd}}；留空表示不支持终端接管。'
                      }
                      error={tuiFieldError}
                    />
                  </div>

                  {errors?.general && (
                    <p
                      role="alert"
                      data-testid={`harness-row-error-${config.harnessKey}`}
                      className="break-words text-xs text-destructive-text"
                    >
                      {errors.general}
                    </p>
                  )}
                </div>
              )
            })
          )}
        </CardContent>
      </Card>
    </div>
  )
}
