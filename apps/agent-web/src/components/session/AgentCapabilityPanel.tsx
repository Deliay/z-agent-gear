import type { AgentFeatureStatus, ModelAccessMode, SessionData } from '../../graphql/types';
import { useAgentCapabilities } from '../../hooks/useAgentCapabilities';
import { AGENT_FEATURE_ORDER } from '../../constants/agentFeatures';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '../ui/dialog';

const FEATURE_LABELS: Record<string, string> = {
  'session.load': '会话加载（带历史重放）',
  'session.resume': '会话恢复（继续）',
  'session.close': '会话关闭',
  'session.list': '历史会话列表',
  'session.delete': '历史会话删除',
  'session.fork': '会话分叉（Fork）',
  'session.setTitle': '会话标题同步',
  'session.systemPrompt': '系统提示词注入',
  'session.additionalDirectories': '附加工作目录',
  'prompt.image': '图片输入',
  'prompt.audio': '音频输入',
  'prompt.embeddedContext': '嵌入式上下文',
  'auth.login': 'Agent 认证登录',
  'auth.logout': 'Agent 认证登出',
  'mcp.http': 'MCP over HTTP',
  'mcp.sse': 'MCP over SSE',
  'config.boolean': '布尔配置项',
  'config.model': '模型切换',
  'config.mode': '模式切换',
  commands: '命令集（斜杠命令）',
  'elicitation.form': '问询：表单模式',
  'elicitation.url': '问询：链接模式',
  'providers.manage': '模型供应商管理',
  'subagents.native': '原生 Subagent 子会话树',
  'terminal.stream': '只读终端流',
};


const STATUS_META: Record<AgentFeatureStatus, { label: string; className: string }> = {
  supported: { label: '支持', className: 'bg-success/10 text-success-text' },
  partial: { label: '部分支持', className: 'bg-warning/10 text-warning-text' },
  unsupported: { label: '不支持', className: 'bg-muted text-muted-foreground' },
};

/**
 * 「模型接入方式」三态展示口径（PRD 3.4 词面逐字）：
 * 标准协议接入 / 传统配置同步 / 已回退。文案与配色收敛在本常量，组件内不维护第二套映射。
 */
const MODEL_ACCESS_MODE_META: Record<
  ModelAccessMode,
  { label: string; description: string; className: string }
> = {
  PROTOCOL: {
    label: '标准协议接入',
    description: '平台已通过标准模型供应商协议注入统一网关配置，模型变更对运行中的会话即时生效。',
    className: 'bg-success/10 text-success-text',
  },
  FILE_SYNC: {
    label: '传统配置同步',
    description: '当前通过本地配置文件同步平台模型（未使用标准协议注入）。',
    className: 'bg-info/10 text-info-text',
  },
  FALLBACK: {
    label: '已回退',
    description: '标准协议注入未生效，已自动回退传统配置同步，会话仍可正常使用。',
    className: 'bg-warning/10 text-warning-text',
  },
};

interface AgentCapabilityPanelProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: SessionData | null | undefined;
}

export function AgentCapabilityPanel({ open, onOpenChange, session }: AgentCapabilityPanelProps) {
  // 与门控共用同一取数路径（useAgentCapabilities），避免面板/门控对「空 features」判定不一致
  const { hasSnapshot, status, detail } = useAgentCapabilities(session);
  const agentName = session?.agentCapabilities?.agentInfo?.name ?? session?.agentInfo?.name ?? null;
  const agentVersion = session?.agentCapabilities?.agentInfo?.version ?? session?.agentInfo?.version ?? null;
  const agentLabel = agentName
    ? `${agentName}${agentVersion ? ` ${agentVersion}` : ''}`
    : null;
  const providerStatus = status('providers.manage');
  const accessMode = session?.modelAccessMode ?? null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[80vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>能力清单</DialogTitle>
        </DialogHeader>

        <div className="space-y-3">
          {agentLabel && (
            <p className="text-sm text-muted-foreground" data-testid="agent-capability-agent">
              Agent：{agentLabel}
            </p>
          )}

          <div
            className="rounded-md border border-border px-3 py-2"
            data-testid="session-model-access-mode"
            data-access-mode={accessMode ?? 'unknown'}
          >
            <p className="text-sm font-medium text-foreground">模型接入方式</p>
            {accessMode ? (
              <div className="mt-1 space-y-1">
                <span
                  className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${MODEL_ACCESS_MODE_META[accessMode].className}`}
                >
                  {MODEL_ACCESS_MODE_META[accessMode].label}
                </span>
                <p className="text-xs text-muted-foreground">
                  {MODEL_ACCESS_MODE_META[accessMode].description}
                </p>
              </div>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">
                暂无接入方式记录：该会话创建于接入方式标识上线前，继续会话后可获取。
              </p>
            )}
            {hasSnapshot && (
              <p
                className="mt-1 text-xs text-muted-foreground"
                data-testid="session-model-access-mode-provider-support"
              >
                Agent 协议支持状态：{FEATURE_LABELS['providers.manage']}（{STATUS_META[providerStatus].label}）
              </p>
            )}
          </div>

          {!hasSnapshot ? (
            <p className="text-sm text-muted-foreground" data-testid="agent-capability-empty">
              该会话创建于能力快照上线前，继续会话后可获取能力清单。
            </p>
          ) : (
            <ul className="space-y-1" data-testid="agent-capability-list">
              {AGENT_FEATURE_ORDER.map((id) => {
                const featureDetail = detail(id);
                const meta = STATUS_META[status(id)];
                return (
                  <li
                    key={id}
                    data-testid={`agent-capability-row-${id}`}
                    className="flex items-start justify-between gap-3 rounded-md border border-border px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-foreground">
                        {FEATURE_LABELS[id] ?? id}
                      </p>
                      <p className="text-xs text-muted-foreground font-mono">{id}</p>
                      {featureDetail && (
                        <p className="mt-0.5 text-xs text-muted-foreground">{featureDetail}</p>
                      )}
                    </div>
                    <span
                      data-testid={`agent-capability-status-${id}`}
                      className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${meta.className}`}
                    >
                      {meta.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
