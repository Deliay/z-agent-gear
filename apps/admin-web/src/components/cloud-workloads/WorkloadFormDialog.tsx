import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import ArgvListEditor from '@/components/common/ArgvListEditor';
import type {
  CloudWorkloadData,
  CloudWorkloadInputData,
  CloudWorkloadKind,
  CloudWorkloadParamFieldInputData,
  CloudWorkloadVisibility,
  HarnessProtocolModeValue,
} from '@/graphql/types';
import ParamSchemaEditor from './ParamSchemaEditor';
import TenantWhitelistPicker from '@/components/tenant-whitelist/TenantWhitelistPicker';
import { HARNESS_PROTOCOL_MODE_LABELS, mapHarnessConfigError } from '@/lib/harness-config';
import { normalizeParamSchema, validateParamSchema } from '@/lib/workload-params';
import {
  detectDependencyCycle,
  MAX_WORKLOAD_DEPENDENCIES,
  type WorkloadPlanDefinition,
} from '@/lib/workload-plan';
import {
  toHarnessFormValues,
  toWorkloadInput,
  validateHarnessFields,
  type HarnessFieldErrors,
  type HarnessFormValues,
} from '@/lib/workload-harness';
import { MAX_VISIBLE_TENANTS } from '@/lib/tenant-whitelist';

interface WorkloadFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialData?: CloudWorkloadData | null;
  onSave: (input: CloudWorkloadInputData) => Promise<void>;
  /** 依赖候选项（当前工作负载列表，用于多选与环检测） */
  dependencyCandidates?: CloudWorkloadData[];
}

const SCRIPT_PLACEHOLDER = '# 例如：\ngit clone <repo> /workspace\nnpm install';

/** 与服务端契约一致的校验上限（裁决 12）。 */
export const WORKLOAD_NAME_MAX_LENGTH = 64;
export const WORKLOAD_SCRIPT_MAX_BYTES = 16 * 1024;

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export default function WorkloadFormDialog({
  open,
  onOpenChange,
  initialData,
  onSave,
  dependencyCandidates = [],
}: WorkloadFormDialogProps) {
  const isEditing = Boolean(initialData);
  const isPreset = initialData?.isPreset === true;

  const [name, setName] = useState('');
  const [initScript, setInitScript] = useState('');
  const [postScript, setPostScript] = useState('');
  const [paramSchema, setParamSchema] = useState<CloudWorkloadParamFieldInputData[]>([]);
  const [dependsOnWorkloadIds, setDependsOnWorkloadIds] = useState<string[]>([]);
  const [harness, setHarness] = useState<HarnessFormValues>(() => toHarnessFormValues(null));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setError(null);
      setName(initialData?.name ?? '');
      setInitScript(initialData?.initScript ?? '');
      setPostScript(initialData?.postScript ?? '');
      setParamSchema(initialData?.paramSchema ?? []);
      setDependsOnWorkloadIds(initialData?.dependsOnWorkloadIds ?? []);
      setHarness(toHarnessFormValues(initialData));
    }
  }, [open, initialData]);

  const updateHarness = <K extends keyof HarnessFormValues>(
    key: K,
    value: HarnessFormValues[K],
  ): void => {
    setHarness((prev) => ({ ...prev, [key]: value }));
  };

  const changeProtocolMode = (next: HarnessProtocolModeValue): void => {
    if (isPreset) return;
    setHarness((prev) =>
      next === 'ACP'
        ? { ...prev, protocolMode: 'ACP', ptyCliCommand: [], hookEnvName: '' }
        : { ...prev, protocolMode: 'PTY_CLI', acpArgsText: '', probeCommand: '' },
    );
  };

  const isHarness = harness.workloadKind === 'HARNESS';
  const isContainer = harness.workloadKind === 'CONTAINER';
  const containerKeyValid = isEditing || /^[a-z][a-z0-9_-]{0,31}$/.test(harness.containerKey.trim());
  const containerImageValid =
    harness.containerImage.trim().length > 0 && !/\s/.test(harness.containerImage.trim());
  const containerValid = !isContainer || (containerKeyValid && containerImageValid);

  // 前端预校验（服务端仍强制）：名称 1~64 字符；非 CONTAINER 至少一个脚本非空；
  // CONTAINER 不允许非空脚本（空白视为空）；单脚本 ≤16 KiB
  const trimmedName = name.trim();
  const nameTooLong = trimmedName.length > WORKLOAD_NAME_MAX_LENGTH;
  const hasScript = initScript.trim().length > 0 || postScript.trim().length > 0;
  const containerScriptInvalid = isContainer && hasScript;
  const scriptValid = isContainer ? !hasScript : hasScript;
  const initScriptTooLarge = byteLength(initScript) > WORKLOAD_SCRIPT_MAX_BYTES;
  const postScriptTooLarge = byteLength(postScript) > WORKLOAD_SCRIPT_MAX_BYTES;
  const baseValid =
    trimmedName.length > 0 &&
    !nameTooLong &&
    scriptValid &&
    !initScriptTooLarge &&
    !postScriptTooLarge;

  // 参数预校验：错误定位到具体参数（服务端仍强制）
  const paramErrors = validateParamSchema(paramSchema);

  // 依赖环检测（仅编辑已有工作负载时可能成环）
  const definitions: WorkloadPlanDefinition[] = dependencyCandidates.map((candidate) => ({
    id: candidate.id,
    name: candidate.name,
    dependsOnWorkloadIds: candidate.dependsOnWorkloadIds ?? [],
  }));
  const cycle = detectDependencyCycle(
    initialData?.id ?? null,
    isContainer ? [] : dependsOnWorkloadIds,
    definitions,
  );

  const harnessErrors: HarnessFieldErrors = isHarness
    ? validateHarnessFields(harness, {
        mode: isEditing ? 'update' : 'create',
        isPreset,
      })
    : {};
  const harnessValid = Object.keys(harnessErrors).length === 0;
  const isValid = baseValid && paramErrors.length === 0 && cycle === null && harnessValid && containerValid;

  // 依赖候选项：排除自身；勾选顺序即初始化顺序
  const dependencyOptions = dependencyCandidates.filter(
    (candidate) => candidate.id !== initialData?.id,
  );
  const dependencyNameById = new Map(
    dependencyCandidates.map((candidate) => [candidate.id, candidate.name]),
  );
  const atDependencyLimit = dependsOnWorkloadIds.length >= MAX_WORKLOAD_DEPENDENCIES;

  const toggleDependency = (id: string, checked: boolean): void => {
    setDependsOnWorkloadIds((prev) => {
      if (checked) {
        if (prev.includes(id) || prev.length >= MAX_WORKLOAD_DEPENDENCIES) return prev;
        return [...prev, id];
      }
      return prev.filter((value) => value !== id);
    });
  };

  const handleSave = async () => {
    if (!isValid) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(
        toWorkloadInput(
          {
            name,
            initScript,
            postScript,
            paramSchema: normalizeParamSchema(paramSchema),
            dependsOnWorkloadIds,
          },
          harness,
          { mode: isEditing ? 'update' : 'create', isPreset },
        ),
      );
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? mapHarnessConfigError(err.message) : '保存失败，请重试');
    } finally {
      setSaving(false);
    }
  };

  const harnessKeyReadonly = isEditing;
  const harnessCommandReadonly = isPreset;
  const protocolMode: HarnessProtocolModeValue =
    harness.protocolMode === 'PTY_CLI' && !isPreset ? 'PTY_CLI' : 'ACP';
  const isPtyCli = protocolMode === 'PTY_CLI';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isEditing ? '编辑工作负载' : '新建工作负载'}</DialogTitle>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <div className="min-w-0 space-y-2 rounded-lg border p-3">
            <p className="text-sm font-medium text-foreground">类型</p>
            {isEditing ? (
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  {isHarness ? 'Harness' : isContainer ? '容器镜像' : '标准'}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  类型与标识创建后不可修改
                </span>
              </div>
            ) : (
              <div role="radiogroup" aria-label="类型" className="flex flex-wrap gap-4">
                {(['STANDARD', 'HARNESS', 'CONTAINER'] as CloudWorkloadKind[]).map((kind) => {
                  const label = kind === 'HARNESS' ? 'Harness' : kind === 'CONTAINER' ? '容器镜像' : '标准';
                  return (
                    <label key={kind} className="flex cursor-pointer items-center gap-2">
                      <input
                        type="radio"
                        name="workload-kind"
                        value={kind}
                        aria-label={label}
                        checked={harness.workloadKind === kind}
                        onChange={() => updateHarness('workloadKind', kind)}
                        className="h-4 w-4"
                      />
                      <span className="text-sm text-foreground">{label}</span>
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="workload-name">名称</Label>
            <Input
              id="workload-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如: node-env-setup"
              aria-invalid={nameTooLong}
            />
            {nameTooLong && (
              <p className="text-xs text-destructive-text">
                名称最多 {WORKLOAD_NAME_MAX_LENGTH} 个字符
              </p>
            )}
          </div>

          {isContainer && (
            <div className="min-w-0 space-y-3 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-foreground">容器镜像配置</p>
                {isPreset && <Badge variant="info">内置</Badge>}
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-container-key">镜像标识（Slug）</Label>
                <Input
                  id="workload-container-key"
                  value={harness.containerKey}
                  onChange={(e) => updateHarness('containerKey', e.target.value)}
                  placeholder="例如: nixos-container"
                  readOnly={isEditing}
                  className={isEditing ? 'bg-muted/40' : undefined}
                />
                {!containerKeyValid && (
                  <p className="text-xs text-destructive-text">
                    小写字母开头，仅含小写字母/数字/下划线/连字符，长度 1~32
                  </p>
                )}
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-container-image">容器镜像地址</Label>
                <Input
                  id="workload-container-image"
                  value={harness.containerImage}
                  onChange={(e) => updateHarness('containerImage', e.target.value)}
                  placeholder="例如: core.harbor.internal.fffdan.com/zero-tools/worker-nixos:latest"
                />
                {!containerImageValid && (
                  <p className="text-xs text-destructive-text">请输入合法的容器镜像地址（不含空白）</p>
                )}
              </div>
              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-container-display-name">显示名称</Label>
                <Input
                  id="workload-container-display-name"
                  value={harness.displayName}
                  onChange={(e) => updateHarness('displayName', e.target.value)}
                  placeholder="缺省使用工作负载名称"
                />
              </div>
            </div>
          )}

          {isHarness && (
            <div className="min-w-0 space-y-3 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-medium text-foreground">Harness 配置</p>
                {isPreset && <Badge variant="info">内置</Badge>}
              </div>

              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-harness-key">Harness 标识</Label>
                <Input
                  id="workload-harness-key"
                  value={harness.harnessKey}
                  onChange={(e) => updateHarness('harnessKey', e.target.value)}
                  placeholder="例如: my_agent"
                  readOnly={harnessKeyReadonly}
                  aria-invalid={Boolean(harnessErrors.harnessKey)}
                  className={harnessKeyReadonly ? 'bg-muted/40' : undefined}
                />
                <p className="text-xs text-muted-foreground">
                  小写字母开头，仅含小写字母/数字/下划线/连字符；创建后不可修改。
                </p>
                {harnessErrors.harnessKey && (
                  <p className="text-xs text-destructive-text">{harnessErrors.harnessKey}</p>
                )}
              </div>

              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-display-name">显示名称</Label>
                <Input
                  id="workload-display-name"
                  value={harness.displayName}
                  onChange={(e) => updateHarness('displayName', e.target.value)}
                  placeholder="缺省使用工作负载名称"
                  aria-invalid={Boolean(harnessErrors.displayName)}
                />
                {harnessErrors.displayName && (
                  <p className="text-xs text-destructive-text">{harnessErrors.displayName}</p>
                )}
              </div>

              <div className="min-w-0 space-y-2">
                <p className="text-sm font-medium text-foreground">运行形态</p>
                <div role="radiogroup" aria-label="运行形态" className="flex flex-wrap gap-4">
                  {(['ACP', 'PTY_CLI'] as HarnessProtocolModeValue[]).map((mode) => {
                    const label =
                      mode === 'ACP'
                        ? '结构化会话（ACP）'
                        : '终端 CLI（PTY_CLI）'
                    return (
                      <label
                        key={mode}
                        className={`flex items-center gap-2 ${
                          isPreset ? 'cursor-not-allowed' : 'cursor-pointer'
                        }`}
                      >
                        <input
                          type="radio"
                          name="harness-protocol-mode"
                          value={mode}
                          aria-label={label}
                          checked={protocolMode === mode}
                          disabled={isPreset}
                          onChange={() => changeProtocolMode(mode)}
                          className="h-4 w-4"
                        />
                        <span className="text-sm text-foreground">
                          {HARNESS_PROTOCOL_MODE_LABELS[mode]}（{mode}）
                        </span>
                      </label>
                    );
                  })}
                </div>
                {isPreset && (
                  <p className="break-words text-xs text-muted-foreground">
                    内置 Harness 的运行形态固定为结构化会话（ACP），不可修改。
                  </p>
                )}
                {harnessErrors.protocolMode && (
                  <p className="break-words text-xs text-destructive-text">
                    {harnessErrors.protocolMode}
                  </p>
                )}
              </div>

              {isPtyCli && (
                <>
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor="workload-pty-cli-command-0">终端 CLI 启动命令</Label>
                    <ArgvListEditor
                      label="终端 CLI 启动命令"
                      idPrefix="workload-pty-cli-command"
                      testId="pty-cli-command-editor"
                      value={harness.ptyCliCommand}
                      onChange={(next) => updateHarness('ptyCliCommand', next)}
                      disabled={harnessCommandReadonly}
                      addLabel="添加命令行"
                      emptyHint="尚未配置终端 CLI 启动命令"
                      placeholder={(index) =>
                        index === 0
                          ? '可执行文件，例如：fake-cli'
                          : '参数，例如：--cwd={{cwd}}'
                      }
                      hint="第 1 项填写可执行文件；可用占位符：{{cwd}}"
                      error={harnessErrors.ptyCliCommand}
                    />
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor="workload-hook-env-name">Hook 环境变量名</Label>
                    <Input
                      id="workload-hook-env-name"
                      value={harness.hookEnvName}
                      onChange={(e) => updateHarness('hookEnvName', e.target.value)}
                      placeholder="ZAG_HOOK_ENDPOINT"
                      disabled={harnessCommandReadonly}
                      aria-invalid={Boolean(harnessErrors.hookEnvName)}
                    />
                    <p className="break-words text-xs text-muted-foreground">
                      可选；留空表示不覆盖 CLI 的 Hook 环境变量名。需大写字母开头，仅含大写字母/数字/下划线，长度 1~64。
                    </p>
                    {harnessErrors.hookEnvName && (
                      <p className="break-words text-xs text-destructive-text">
                        {harnessErrors.hookEnvName}
                      </p>
                    )}
                  </div>
                </>
              )}

              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-acp-command">ACP 启动命令</Label>
                <Input
                  id="workload-acp-command"
                  value={harness.acpCommand}
                  onChange={(e) => updateHarness('acpCommand', e.target.value)}
                  placeholder={isPtyCli ? '可留空（不参与终端 CLI 启动）' : '例如: my-agent'}
                  readOnly={harnessCommandReadonly}
                  aria-invalid={Boolean(harnessErrors.acpCommand)}
                  className={harnessCommandReadonly ? 'bg-muted/40' : undefined}
                />
                {isPtyCli && (
                  <p className="break-words text-xs text-muted-foreground">
                    终端 CLI 形态下结构化启动命令不参与启动，可留空。
                  </p>
                )}
                {harnessErrors.acpCommand && (
                  <p className="break-words text-xs text-destructive-text">
                    {harnessErrors.acpCommand}
                  </p>
                )}
              </div>

              {!isPtyCli && (
                <>
                  <div className="min-w-0 space-y-2">
                    <Label htmlFor="workload-acp-args">ACP 参数（每行一个）</Label>
                    <textarea
                      id="workload-acp-args"
                      value={harness.acpArgsText}
                      onChange={(e) => updateHarness('acpArgsText', e.target.value)}
                      rows={3}
                      spellCheck={false}
                      readOnly={harnessCommandReadonly}
                      placeholder={'--acp\n--stdio'}
                      aria-invalid={Boolean(harnessErrors.acpArgs)}
                      className={`w-full min-w-0 resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-sm whitespace-pre-wrap break-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 ${
                        harnessCommandReadonly ? 'bg-muted/40' : ''
                      }`}
                    />
                    {harnessErrors.acpArgs && (
                      <p className="break-words text-xs text-destructive-text">
                        {harnessErrors.acpArgs}
                      </p>
                    )}
                  </div>

                  <div className="min-w-0 space-y-2">
                    <Label htmlFor="workload-probe-command">探测命令</Label>
                    <Input
                      id="workload-probe-command"
                      value={harness.probeCommand}
                      onChange={(e) => updateHarness('probeCommand', e.target.value)}
                      placeholder="例如: my-agent --version"
                      readOnly={harnessCommandReadonly}
                      aria-invalid={Boolean(harnessErrors.probeCommand)}
                      className={harnessCommandReadonly ? 'bg-muted/40' : undefined}
                    />
                    {harnessErrors.probeCommand && (
                      <p className="break-words text-xs text-destructive-text">
                        {harnessErrors.probeCommand}
                      </p>
                    )}
                  </div>
                </>
              )}

              <div className="min-w-0 space-y-2">
                <Label htmlFor="workload-compact-command">
                  压缩指令{isEditing ? '（留空不修改）' : ''}
                </Label>
                <Input
                  id="workload-compact-command"
                  value={harness.compactCommand}
                  onChange={(e) => updateHarness('compactCommand', e.target.value)}
                  placeholder={isEditing ? '留空则不修改' : '/compact'}
                  aria-invalid={Boolean(harnessErrors.compactCommand)}
                />
                {harnessErrors.compactCommand && (
                  <p className="text-xs text-destructive-text">{harnessErrors.compactCommand}</p>
                )}
              </div>

              <p className="break-words text-xs text-muted-foreground">
                原生终端接管命令请在「Harness 配置」页维护。
              </p>

              {harnessCommandReadonly && (
                <p className="text-xs text-muted-foreground">
                  内置 Harness 的标识与 ACP 命令不可修改。
                </p>
              )}
            </div>
          )}

          <div className="min-w-0 space-y-2 rounded-lg border p-3">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-sm font-medium text-foreground">可见性</p>
              {harness.visibility === 'PUBLIC' && (
                <span className="text-xs text-muted-foreground">所有租户可见</span>
              )}
            </div>
            <div role="radiogroup" aria-label="可见性" className="flex flex-wrap gap-4">
              {(['PUBLIC', 'HIDDEN'] as CloudWorkloadVisibility[]).map((value) => (
                <label key={value} className="flex cursor-pointer items-center gap-2">
                  <input
                    type="radio"
                    name="workload-visibility"
                    value={value}
                    aria-label={value === 'PUBLIC' ? '公开' : '隐藏'}
                    checked={harness.visibility === value}
                    onChange={() => updateHarness('visibility', value)}
                    className="h-4 w-4"
                  />
                  <span className="text-sm text-foreground">
                    {value === 'PUBLIC' ? '公开' : '隐藏'}
                  </span>
                </label>
              ))}
            </div>
            {harness.visibility === 'HIDDEN' ? (
              <div className="min-w-0 space-y-2 border-t pt-3">
                <div>
                  <p className="text-sm font-medium text-foreground">可见租户</p>
                  <p className="text-xs text-muted-foreground">
                    仅名单内租户可见；允许空名单（等价于对所有租户不可见），最多{' '}
                    {MAX_VISIBLE_TENANTS} 个。
                  </p>
                </div>
                <TenantWhitelistPicker
                  selectedIds={harness.visibleTenantIds}
                  onChange={(ids) => updateHarness('visibleTenantIds', ids)}
                />
                {harnessErrors.visibleTenants && (
                  <p className="text-xs text-destructive-text">{harnessErrors.visibleTenants}</p>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                切换为公开保存时，可见租户名单将自动清空。
              </p>
            )}
          </div>

          <div className="min-w-0 space-y-2">
            <Label htmlFor="workload-init-script">初始化脚本</Label>
            <textarea
              id="workload-init-script"
              value={initScript}
              onChange={(e) => setInitScript(e.target.value)}
              rows={8}
              spellCheck={false}
              placeholder={SCRIPT_PLACEHOLDER}
              aria-invalid={containerScriptInvalid}
              className="w-full min-w-0 resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-sm whitespace-pre-wrap break-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </div>
          <div className="min-w-0 space-y-2">
            <Label htmlFor="workload-post-script">清理脚本</Label>
            <textarea
              id="workload-post-script"
              value={postScript}
              onChange={(e) => setPostScript(e.target.value)}
              rows={8}
              spellCheck={false}
              placeholder={SCRIPT_PLACEHOLDER}
              aria-invalid={containerScriptInvalid}
              className="w-full min-w-0 resize-y rounded-lg border border-input bg-transparent px-2.5 py-1.5 font-mono text-sm whitespace-pre-wrap break-all outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
            />
          </div>
          {isContainer ? (
            <p className="text-xs text-muted-foreground">
              容器镜像工作负载不能配置脚本，请保持为空。
              {containerScriptInvalid && (
                <span role="alert" className="text-destructive-text">
                  {' '}容器镜像工作负载不能配置脚本。
                </span>
              )}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">
              两个脚本至少填写一个；单个脚本不超过 16 KiB。
              {(initScriptTooLarge || postScriptTooLarge) && (
                <span className="text-destructive-text"> 脚本超过 16 KiB 上限。</span>
              )}
            </p>
          )}

          <div className="min-w-0 space-y-2 rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium text-foreground">参数</p>
              <p className="text-xs text-muted-foreground">
                参数表单可以为空；每个参数必须有默认值。
              </p>
            </div>
            <ParamSchemaEditor value={paramSchema} onChange={setParamSchema} errors={paramErrors} />
          </div>

          <div className="min-w-0 space-y-2 rounded-lg border p-3">
            <div>
              <p className="text-sm font-medium text-foreground">依赖工作负载</p>
              <p className="text-xs text-muted-foreground">
                可选 0~{MAX_WORKLOAD_DEPENDENCIES} 个依赖，按勾选顺序初始化；不能依赖自身。
              </p>
            </div>
            {dependencyOptions.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无可选依赖</p>
            ) : (
              <ScrollArea className="max-h-40 rounded-md border p-2">
                <ul className="space-y-1">
                  {dependencyOptions.map((candidate) => (
                    <li key={candidate.id} className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        aria-label={candidate.name}
                        checked={dependsOnWorkloadIds.includes(candidate.id)}
                        disabled={atDependencyLimit && !dependsOnWorkloadIds.includes(candidate.id)}
                        onCheckedChange={(checked) => toggleDependency(candidate.id, checked)}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm text-foreground">
                        {candidate.name}
                      </span>
                    </li>
                  ))}
                </ul>
              </ScrollArea>
            )}
            <p className="text-xs text-muted-foreground">
              已选依赖（按初始化顺序）：
              {dependsOnWorkloadIds.length === 0
                ? '无'
                : dependsOnWorkloadIds
                    .map((id) => dependencyNameById.get(id) ?? id)
                    .join(' → ')}
            </p>
            {cycle && (
              <p role="alert" className="text-xs text-destructive-text">
                检测到依赖环：{cycle.join(' → ')} → {cycle[0]}，无法保存。
              </p>
            )}
          </div>
        </div>
        {error && (
          <div role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive-text">
            {error}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={!isValid || saving}>
            {saving ? '保存中...' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
