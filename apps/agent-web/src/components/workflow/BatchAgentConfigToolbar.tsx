import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectIcon,
  SelectItem,
  SelectItemText,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { useAcpServerOptions } from '@/hooks/useAcpServerOptions'
import AgentOptionField from './AgentOptionField'
import type { AgentConfigSelection } from './template-validation'

export interface BatchAgentConfigToolbarProps {
  controllerId: string
  /** 当前目标控制器可用 Harness 清单 */
  availableServerTypes: string[]
  /** 控制器能力查询加载中（与「确实无可用 Harness」区分） */
  capabilitiesLoading?: boolean
  /** 目标 AI 节点数量（0 时禁用并提示） */
  targetCount: number
  /** 应用回调：返回受影响节点数（0 表示无节点需要填充） */
  onApply: (
    selection: AgentConfigSelection,
    options: { onlyUnconfigured: boolean },
  ) => number
}

/**
 * 批量应用 Agent 配置工具条（配置 / 仓库配置 / 实例化 / 接续四处共用）。
 * 只上报选择与应用动作，不直接持有节点图。
 */
export default function BatchAgentConfigToolbar({
  controllerId,
  availableServerTypes,
  capabilitiesLoading = false,
  targetCount,
  onApply,
}: BatchAgentConfigToolbarProps) {
  const [harness, setHarness] = useState('')
  const [modeId, setModeId] = useState('')
  const [modelId, setModelId] = useState('')
  const [onlyUnconfigured, setOnlyUnconfigured] = useState(false)

  const { modes, models, probing } = useAcpServerOptions(controllerId, harness)

  // 控制器能力变化后，清空已失效的 Harness 选择（能力清单为空视为尚未返回，不误清）
  useEffect(() => {
    if (!harness) return
    if (availableServerTypes.length === 0) return
    if (!availableServerTypes.includes(harness)) {
      setHarness('')
      setModeId('')
      setModelId('')
    }
  }, [availableServerTypes, harness])

  const noHarness = availableServerTypes.length === 0
  const canApply = targetCount > 0 && Boolean(harness) && !noHarness && !capabilitiesLoading

  const handleHarnessChange = (next: string | null) => {
    if (!next || next === harness) return
    // 切换 Harness 原子清空旧的 Mode / Model，避免跨 Harness 残留
    setHarness(next)
    setModeId('')
    setModelId('')
  }

  const handleApply = () => {
    if (!canApply) return
    const affectedCount = onApply(
      { acpServerType: harness, modeId, modelId },
      { onlyUnconfigured },
    )
    if (affectedCount === 0) {
      toast.info('没有需要填充的 AI 节点')
    } else {
      toast.success(`已应用到 ${affectedCount} 个 AI 节点`)
    }
  }

  return (
    <div
      className="space-y-3 rounded-lg border bg-muted/20 p-3"
      data-testid="batch-agent-config-toolbar"
    >
      <div className="text-sm font-medium">批量应用 Agent 配置</div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="min-w-0 space-y-1.5">
          <Label>Harness 工具</Label>
          <Select value={harness} onValueChange={handleHarnessChange}>
            <SelectTrigger
              aria-label="批量 Harness 工具"
              disabled={noHarness || capabilitiesLoading}
            >
              <SelectValue>{harness || '选择工具'}</SelectValue>
              <SelectIcon />
            </SelectTrigger>
            <SelectPopup>
              {availableServerTypes.map((type) => (
                <SelectItem key={type} value={type}>
                  <SelectItemText>{type}</SelectItemText>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          {capabilitiesLoading ? (
            <p className="text-xs text-muted-foreground">正在获取能力清单…</p>
          ) : (
            noHarness && <p className="text-xs text-muted-foreground">该控制器暂无可用 Harness</p>
          )}
        </div>
        <AgentOptionField
          label="Mode（可选）"
          ariaLabel="批量 Mode"
          value={modeId}
          options={modes}
          probing={probing}
          disabled={!harness}
          onChange={setModeId}
        />
        <AgentOptionField
          label="模型（可选）"
          ariaLabel="批量模型"
          value={modelId}
          options={models}
          probing={probing}
          disabled={!harness}
          onChange={setModelId}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch
            aria-label="仅填充未配置的 AI 节点"
            checked={onlyUnconfigured}
            onCheckedChange={(checked) => setOnlyUnconfigured(checked === true)}
          />
          <span>仅填充未配置的 AI 节点</span>
        </label>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={handleApply}
          disabled={!canApply}
        >
          {onlyUnconfigured ? '应用到未配置的 AI 节点' : '应用到全部 AI 节点'}
        </Button>
      </div>
      {targetCount === 0 && (
        <p className="text-xs text-muted-foreground">当前没有可配置的 AI 节点</p>
      )}
    </div>
  )
}
