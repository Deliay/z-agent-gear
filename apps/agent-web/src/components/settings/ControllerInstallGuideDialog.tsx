import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, TerminalSquare } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { StatusDot } from '@/components/ui/status-badge';
import {
  buildServiceInstallCommand,
  buildSshBootstrapCommand,
  controllerEndpoint,
  isValidSshTarget,
  maskControllerKey,
  type ServerRegion,
  type TargetShell,
} from '@/lib/command-template';
import { useControllerOnlineStatus } from '@/hooks/useControllerOnlineStatus';
import { cn } from '@/lib/utils';

type InstallMode = 'local' | 'ssh';

interface ControllerInstallGuideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 本次生成/重置返回的明文 Key（仅保留在组件内存态） */
  rawKey: string;
  /** 本次 Key 的 id，用于弹窗作用域上线检测 */
  keyId?: string | null;
}

const SHELL_OPTIONS: Array<{ value: TargetShell; label: string }> = [
  { value: 'posix', label: 'Linux · macOS' },
  { value: 'powershell', label: 'PowerShell' },
  { value: 'cmd', label: 'CMD' },
];

const REGION_OPTIONS: Array<{ value: ServerRegion; label: string }> = [
  { value: 'cn', label: '国内' },
  { value: 'global', label: '全球' },
];

function ControllerOnlineIndicator({
  keyId,
  enabled,
}: {
  keyId?: string | null;
  enabled: boolean;
}) {
  const { state } = useControllerOnlineStatus({ keyId, enabled });

  return (
    <div
      data-testid="controller-online-status"
      data-state={state}
      role="status"
      aria-live="polite"
      className={cn(
        'flex items-center gap-2 rounded-lg border px-3 py-2 text-sm',
        state === 'online'
          ? 'border-success/25 bg-success/10 text-success-text'
          : 'border-border bg-muted/30 text-muted-foreground',
      )}
    >
      <StatusDot
        domain="controller"
        status={state === 'online' ? 'online' : null}
        className={state === 'waiting' ? 'animate-pulse' : undefined}
      />
      <span>{state === 'online' ? '已上线' : '等待控制器连接'}</span>
    </div>
  );
}

export default function ControllerInstallGuideDialog({
  open,
  onOpenChange,
  rawKey,
  keyId,
}: ControllerInstallGuideDialogProps) {
  const [mode, setMode] = useState<InstallMode>('local');
  const [shell, setShell] = useState<TargetShell>('posix');
  const [region, setRegion] = useState<ServerRegion>('cn');
  const [sshTarget, setSshTarget] = useState('');
  const [masked, setMasked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);

  const endpoint = controllerEndpoint(region);
  const trimmedTarget = sshTarget.trim();
  const targetValid = isValidSshTarget(trimmedTarget);
  const canCopy = Boolean(rawKey) && (mode === 'local' || targetValid);

  useEffect(() => {
    setMasked(false);
    setCopied(false);
    setCopyError(false);
  }, [rawKey]);

  useEffect(() => {
    if (open) {
      setMasked(false);
      setCopied(false);
      setCopyError(false);
    }
  }, [open]);

  const command =
    mode === 'local'
      ? buildServiceInstallCommand({ key: rawKey, endpoint, shell })
      : buildSshBootstrapCommand({
          key: rawKey,
          endpoint,
          shell,
          target: trimmedTarget || '<user@host>',
        });

  const displayCommand = masked && rawKey ? command.split(rawKey).join(maskControllerKey(rawKey)) : command;

  const handleCopy = async () => {
    if (!canCopy) return;
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setCopyError(false);
      setMasked(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopyError(true);
      toast.error('复制失败，请手动选择命令复制');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="min-w-0 sm:max-w-2xl"
        data-testid="controller-install-guide"
      >
        <DialogHeader>
          <DialogTitle>接入控制器</DialogTitle>
          <DialogDescription>
            复制命令到目标主机执行即可完成安装、绑定与开机自启；复制后 Key 自动掩码显示。
          </DialogDescription>
        </DialogHeader>

        <div className="min-w-0 space-y-4">
          <div role="group" aria-label="安装方式" className="flex flex-wrap gap-2">
            <Button
              variant={mode === 'local' ? 'default' : 'outline'}
              size="sm"
              aria-pressed={mode === 'local'}
              onClick={() => setMode('local')}
            >
              <TerminalSquare className="size-3.5" aria-hidden="true" />
              在目标机本机执行
            </Button>
            <Button
              variant={mode === 'ssh' ? 'default' : 'outline'}
              size="sm"
              aria-pressed={mode === 'ssh'}
              onClick={() => setMode('ssh')}
            >
              <KeyRound className="size-3.5" aria-hidden="true" />
              从本机 SSH 远程部署
            </Button>
          </div>

          <div className="flex flex-wrap items-end gap-4">
            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">目标平台</div>
              <div role="group" aria-label="目标平台" className="flex flex-wrap gap-1.5">
                {SHELL_OPTIONS.map((option) => (
                  <Button
                    key={option.value}
                    variant={shell === option.value ? 'default' : 'outline'}
                    size="xs"
                    aria-pressed={shell === option.value}
                    onClick={() => setShell(option.value)}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                同一命令在 Bash / Zsh / PowerShell / CMD 通用；切换仅按终端规则引用目标参数。
              </p>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-muted-foreground">平台端点</div>
              <div role="group" aria-label="平台端点" className="flex flex-wrap gap-1.5">
                {REGION_OPTIONS.map((option) => (
                  <Button
                    key={option.value}
                    variant={region === option.value ? 'default' : 'outline'}
                    size="xs"
                    aria-pressed={region === option.value}
                    onClick={() => setRegion(option.value)}
                  >
                    {option.label}
                  </Button>
                ))}
              </div>
            </div>
          </div>

          {mode === 'ssh' && (
            <div className="space-y-1.5">
              <Label htmlFor="controller-ssh-target">SSH 目标主机</Label>
              <Input
                id="controller-ssh-target"
                placeholder="user@host 或 SSH Config 别名，例如 deploy@192.168.1.10"
                value={sshTarget}
                onChange={(event) => setSshTarget(event.target.value)}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={Boolean(trimmedTarget) && !targetValid}
                aria-describedby={
                  trimmedTarget && !targetValid ? 'controller-ssh-target-error' : undefined
                }
              />
              {trimmedTarget && !targetValid ? (
                <p id="controller-ssh-target-error" className="text-xs text-destructive-text">
                  请输入合法的 user@host、SSH 别名或 IPv6 地址
                </p>
              ) : null}
            </div>
          )}

          <div className="min-w-0 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs text-muted-foreground">安装命令</div>
              <Button
                variant="outline"
                size="xs"
                onClick={handleCopy}
                disabled={!canCopy}
              >
                {copied ? (
                  <Check className="size-3" aria-hidden="true" />
                ) : (
                  <Copy className="size-3" aria-hidden="true" />
                )}
                {copied ? '已复制' : '复制命令'}
              </Button>
            </div>
            <pre
              data-testid="install-command"
              className="min-w-0 w-full overflow-x-auto whitespace-pre rounded-md border border-border bg-muted/50 p-3 font-mono text-xs leading-relaxed text-foreground"
            >
              {displayCommand}
            </pre>
            <span role="status" aria-live="polite" className="sr-only">
              {copied ? '命令已复制到剪贴板' : copyError ? '复制失败' : ''}
            </span>
            {copyError ? (
              <p className="text-xs text-destructive-text">复制失败，请手动选择命令复制</p>
            ) : null}
          </div>

          <div
            data-testid="install-prerequisites"
            className="space-y-1 rounded-lg border border-border/70 bg-muted/30 p-3 text-xs text-muted-foreground"
          >
            <div>前置要求：目标机需 Node.js ≥ 20；缺失时可按命令提示补齐。</div>
            <div>SSH 远程部署到 Windows 目标机时，需已启用 OpenSSH Server。</div>
            <div>重复执行安装命令为幂等更新：更新配置并平滑重启，不会产生双实例。</div>
          </div>

          <ControllerOnlineIndicator
            key={`${keyId ?? 'none'}:${rawKey}:${open ? 'open' : 'closed'}`}
            keyId={keyId}
            enabled={open}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
