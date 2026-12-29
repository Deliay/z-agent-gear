import { useCallback, useEffect, useRef, useState } from 'react';
import { Gauge } from 'lucide-react';
import type { SessionConfigOptionData } from '../../graphql/types';

interface ConfigOptionsPanelProps {
  configOptions: SessionConfigOptionData[];
  status: string;
  onSetConfigOption: (configId: string, value: string) => Promise<void>;
  /** 能力门控：仅布尔配置项受 config.boolean 影响（明确 unsupported 时禁用） */
  booleanBlocked?: boolean;
  /** 外部锁定/禁用（例如终端接管中）：禁用全部配置项写控件 */
  disabled?: boolean;
  /** 配置项设置失败提示（SSE session_error：configId + 文案）；状态修正随 configOptions 快照回读 */
  configOptionError?: { configId: string; error: string } | null;
  /** 原生 <select> 系统选择器生命周期上报（移动端打开/取消/返回期间锁定展开态） */
  onPickerActiveChange?: (active: boolean) => void;
}

const UNCATEGORIZED = '其他';

/** 已知类别（契约白名单 mode/model/model_config/speed/thought_level）；未知类别统一归「其他」 */
const KNOWN_CATEGORIES = new Set(['speed', 'thought_level', 'model_config']);

/** 分类展示单源：speed 独立分组 + 专属图标与中文文案（PRD 功能点 7） */
const CATEGORY_META: Record<string, { label: string; icon: typeof Gauge }> = {
  speed: { label: '速度', icon: Gauge },
};

function normalizeCategory(category?: string | null): string {
  if (!category) return UNCATEGORIZED;
  return KNOWN_CATEGORIES.has(category) ? category : UNCATEGORIZED;
}

export default function ConfigOptionsPanel({ configOptions, status, onSetConfigOption, booleanBlocked, disabled: disabledProp, configOptionError, onPickerActiveChange }: ConfigOptionsPanelProps) {
  const [savingId, setSavingId] = useState<string | null>(null);
  const pickerActiveRef = useRef(false);
  const onPickerActiveChangeRef = useRef(onPickerActiveChange);

  useEffect(() => {
    onPickerActiveChangeRef.current = onPickerActiveChange;
  });

  const setPickerActive = useCallback((active: boolean) => {
    if (pickerActiveRef.current === active) return;
    pickerActiveRef.current = active;
    onPickerActiveChangeRef.current?.(active);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleWindowFocus = () => setPickerActive(false);
    window.addEventListener('focus', handleWindowFocus);
    return () => window.removeEventListener('focus', handleWindowFocus);
  }, [setPickerActive]);

  useEffect(
    () => () => {
      if (pickerActiveRef.current) {
        pickerActiveRef.current = false;
        onPickerActiveChangeRef.current?.(false);
      }
    },
    [],
  );

  // mode/model 由 ModeSwitcher/ModelSwitcher 负责（bridge 已双轨路由到 setSessionConfigOption），此处过滤避免重复控件
  const visibleOptions = configOptions.filter((opt) => opt.category !== 'mode' && opt.category !== 'model');

  if (visibleOptions.length === 0) return null;

  const groups: Array<{ category: string; options: SessionConfigOptionData[] }> = [];
  for (const opt of visibleOptions) {
    const category = normalizeCategory(opt.category);
    let group = groups.find((g) => g.category === category);
    if (!group) {
      group = { category, options: [] };
      groups.push(group);
    }
    group.options.push(opt);
  }
  // 速度档位独立分组置顶（其余类别保持原有展示顺序；比较器对非 speed/同 speed 返回 0）
  groups.sort((a, b) => Number(b.category === 'speed') - Number(a.category === 'speed'));

  const disabled = Boolean(disabledProp) || status !== 'idling';

  const handleSelect = async (opt: SessionConfigOptionData, value: string) => {
    if (disabled || !value || value === opt.currentValue) return;
    // 布尔配置项提交前显式校验（T-CFG8）：仅 true/false 合法，非法值不发请求
    if (opt.type === 'boolean' && value !== 'true' && value !== 'false') return;
    setSavingId(opt.id);
    try {
      await onSetConfigOption(opt.id, value);
    } finally {
      setSavingId(null);
    }
  };

  const failingOptionName = configOptionError
    ? (visibleOptions.find((opt) => opt.id === configOptionError.configId)?.name || configOptionError.configId)
    : '';

  return (
    <div className="mb-2 flex flex-col gap-1.5 rounded-md border border-border bg-muted/30 px-2 py-1.5">
      {configOptionError && (
        <div
          role="alert"
          data-testid="config-option-error"
          className="rounded border border-destructive/20 bg-destructive/10 px-2 py-1 text-xs text-destructive-text"
        >
          设置「{failingOptionName}」失败：{configOptionError.error || '请稍后重试'}
        </div>
      )}
      {groups.map((group) => (
        <div key={group.category} className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid={`config-group-${group.category}`}>
          {(groups.length > 1 || Boolean(CATEGORY_META[group.category])) && (
            <span className="flex w-full items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {(() => {
                const meta = CATEGORY_META[group.category];
                if (!meta) return null;
                const Icon = meta.icon;
                return <Icon className="size-3.5" aria-hidden="true" />;
              })()}
              {CATEGORY_META[group.category]?.label ?? group.category}
            </span>
          )}
          {group.options.map((opt) => {
        const currentValue = opt.currentValue ?? '';
        if (opt.type === 'boolean') {
          const checked = currentValue === 'true';
          return (
            <label
              key={opt.id}
              title={booleanBlocked ? '当前 Agent 不支持布尔配置项' : (opt.description || undefined)}
              className="flex min-h-11 cursor-pointer items-center gap-1.5 text-xs text-foreground md:min-h-0"
            >
              <button
                type="button"
                role="switch"
                aria-checked={checked}
                disabled={disabled || booleanBlocked || savingId === opt.id}
                onClick={() => handleSelect(opt, checked ? 'false' : 'true')}
                className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md disabled:cursor-not-allowed disabled:opacity-50 md:min-h-0 md:min-w-0"
              >
                <span
                  aria-hidden="true"
                  className={`relative inline-flex h-4 w-7 items-center rounded-full transition-colors ${
                    checked ? 'bg-primary' : 'bg-muted-foreground/40'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 h-3 w-3 rounded-full bg-background transition-transform ${
                      checked ? 'translate-x-3.5' : 'translate-x-0.5'
                    }`}
                  />
                </span>
              </button>
              <span className="font-medium">{opt.name || opt.id.replace(/_/g, ' ')}</span>
            </label>
          );
        }

        if (opt.type === 'select' && opt.options && opt.options.length > 0) {
          return (
            <label
              key={opt.id}
              title={opt.description || undefined}
              className="flex min-h-11 items-center gap-1.5 text-xs text-foreground md:min-h-0"
            >
              <span className="font-medium">{opt.name || opt.id.replace(/_/g, ' ')}</span>
              <select
                value={currentValue}
                disabled={disabled || savingId === opt.id}
                onPointerDown={() => setPickerActive(true)}
                onFocus={() => setPickerActive(true)}
                onBlur={() => setPickerActive(false)}
                onChange={(e) => {
                  setPickerActive(false);
                  handleSelect(opt, e.target.value);
                }}
                className="min-h-11 min-w-11 rounded-md border border-input bg-background px-1.5 py-0.5 text-xs disabled:cursor-not-allowed disabled:opacity-50 md:min-h-0 md:min-w-0"
              >
                <option value="" disabled>
                  请选择
                </option>
                {opt.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.name || o.value}
                  </option>
                ))}
              </select>
            </label>
          );
        }

        if (currentValue) {
          return (
            <span
              key={opt.id}
              title={opt.description || undefined}
              className="text-xs text-foreground"
            >
              <span className="font-medium">{opt.name || opt.id.replace(/_/g, ' ')}:</span>{' '}
              <span className="font-mono break-all">{currentValue}</span>
            </span>
          );
        }

        return null;
          })}
          {savingId && group.options.some((option) => option.id === savingId) && (
            <span data-testid="config-option-saving" className="text-xs text-muted-foreground">
              保存中…
            </span>
          )}
        </div>
      ))}
    </div>
  );
}
