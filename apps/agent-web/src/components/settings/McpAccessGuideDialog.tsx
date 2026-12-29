import { useMemo } from 'react';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { buildMcpConfig, controlPlaneEndpoint } from '@/lib/pat';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface McpAccessGuideDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * MCP 客户端接入配置引导（PRD 功能点 2；提案 §5.5）。
 *
 * 通用 `mcpServers` JSON 片段 + 一键复制 + 三步接入说明；
 * `Authorization` 仅占位符，永不回填真实令牌。
 */
export default function McpAccessGuideDialog({ open, onOpenChange }: McpAccessGuideDialogProps) {
  const endpoint = useMemo(() => controlPlaneEndpoint(), []);
  const snippet = useMemo(() => buildMcpConfig(endpoint), [endpoint]);

  const copySnippet = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(snippet);
      toast.success('接入配置已复制');
    } catch {
      toast.error('复制失败，请手动选择配置复制');
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="min-w-0" data-testid="mcp-access-guide">
        <DialogHeader>
          <DialogTitle>MCP 接入配置</DialogTitle>
          <DialogDescription>
            在 Claude Code / Cursor / Codex 等本地助手的 MCP 配置中加入以下片段，即可连接平台控制面。
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[calc(var(--app-viewport-height)*0.65)] min-w-0 space-y-4 overflow-y-auto pr-1">
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-medium text-foreground">控制面地址</p>
            <code
              className="block break-all rounded-md bg-muted px-2 py-1.5 text-xs text-foreground"
              data-testid="mcp-endpoint"
            >
              {endpoint}
            </code>
          </div>

          <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">mcpServers 配置</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="ml-auto"
                aria-label="复制配置"
                onClick={() => void copySnippet()}
              >
                <Copy className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                复制配置
              </Button>
            </div>
            <pre
              data-testid="mcp-config-snippet"
              className="max-h-64 min-w-0 overflow-x-auto overflow-y-auto whitespace-pre-wrap break-all rounded-md bg-muted/50 p-2 text-xs text-foreground"
            >
              {snippet}
            </pre>
          </div>

          <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
            <li>复制上方 JSON 片段并粘贴到客户端的 MCP 配置文件中。</li>
            <li>
              将 headers.Authorization 中的 <code>Bearer &lt;你的令牌&gt;</code>{' '}
              替换为刚创建的令牌原文（只需替换占位符，不含引号）。
            </li>
            <li>重启客户端后在助手里让它「列出工作区」，确认连接成功。</li>
          </ol>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
