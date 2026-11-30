import { useMutation } from '@apollo/client/react';
import { SETTINGS_OVERVIEW } from '@/graphql/queries';
import { useSettingsOverview } from '@/stores/settingsOverview';
import { SET_MCP_SERVER_ENABLED } from '@/graphql/mutations';
import { logger } from '@/lib/logger';
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { RefreshCw } from 'lucide-react';

interface McpServerTool {
  name: string;
  description?: string | null;
}

interface McpServer {
  id: string;
  name: string;
  transport: string;
  source: 'proxy' | 'manual' | 'platform';
  enabled: boolean;
  /** 派生字段：true = 服务端按会话类型自动注入，用户不可启停 */
  systemAutoInjected: boolean;
  command: string | null;
  url: string | null;
  hostname: string | null;
  status: 'active' | 'offline' | 'disabled';
  tools: McpServerTool[];
  lastHeartbeatAt: string | null;
  createdAt: string;
  updatedAt: string;
}

const SOURCE_LABELS: Record<string, string> = {
  proxy: '代理注册',
  manual: '远程绑定',
  platform: '平台内置',
};

export default function McpRegistrySection() {
  const { data, loading, refetch } = useSettingsOverview();
  const [setEnabled] = useMutation(SET_MCP_SERVER_ENABLED);

  const servers = (data?.mcpServers ?? []) as unknown as McpServer[];

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'active':
        return 'bg-success';
      case 'offline':
        return 'bg-warning';
      case 'disabled':
        return 'bg-muted-foreground';
      default:
        return 'bg-muted-foreground';
    }
  };

  const handleToggleEnabled = async (server: McpServer) => {
    try {
      await setEnabled({
        variables: { id: server.id, enabled: !server.enabled },
        refetchQueries: [{ query: SETTINGS_OVERVIEW }],
      });
    } catch (error) {
      logger.error({ err: error }, 'Failed to toggle MCP server');
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between">
        <CardTitle>MCP 目录</CardTitle>
        <Button variant="outline" size="sm" onClick={() => refetch()}>
          <RefreshCw className="mr-2 h-4 w-4" />
          刷新
        </Button>
      </CardHeader>
      <CardContent>
        {loading && !data ? (
          <p className="text-sm text-muted-foreground">加载中...</p>
        ) : servers.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            暂无已注册的 MCP 服务
          </p>
        ) : (
          <div className="space-y-4">
            {servers.map((server) => (
              <div
                key={server.id}
                className="flex items-center justify-between rounded-lg border p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-medium">{server.name}</span>
                    <Badge variant="secondary">{SOURCE_LABELS[server.source] ?? server.source}</Badge>
                    <Badge className={getStatusColor(server.status)}>
                      {server.status}
                    </Badge>
                    {!server.enabled && (
                      <Badge variant="outline">已停用</Badge>
                    )}
                    {server.systemAutoInjected && (
                      <Badge variant="outline">系统自动注入</Badge>
                    )}
                  </div>
                  {server.command && (
                    <code className="text-sm text-muted-foreground">{server.command}</code>
                  )}
                  {server.hostname && (
                    <p className="text-xs text-muted-foreground">来源机器: {server.hostname}</p>
                  )}
                  {server.tools.length > 0 && (
                    <p className="text-xs tabular-nums text-muted-foreground">工具数: {server.tools.length}</p>
                  )}
                  {server.lastHeartbeatAt && (
                    <p className="text-xs tabular-nums text-muted-foreground">
                      最后心跳: {new Date(server.lastHeartbeatAt).toLocaleString()}
                    </p>
                  )}
                </div>
                <label
                  className={`flex items-center gap-2 ${server.systemAutoInjected ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
                >
                  <input
                    type="checkbox"
                    checked={server.enabled}
                    disabled={server.systemAutoInjected}
                    title={server.systemAutoInjected ? '系统自动注入的服务由平台按会话类型装配，不可启停' : undefined}
                    onChange={() => handleToggleEnabled(server)}
                    className="h-4 w-4"
                  />
                  <span className="text-sm text-foreground">启用</span>
                </label>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
