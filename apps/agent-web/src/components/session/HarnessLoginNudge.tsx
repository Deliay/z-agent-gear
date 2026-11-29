import { useQuery } from '@apollo/client/react';
import { Link } from 'react-router-dom';
import { HARNESS_LOGIN_STATUS } from '@/graphql/queries';
import type { HarnessLoginStatusQuery } from '@/graphql/types';
import { HARNESS_SERVER_TYPE } from '@/lib/harness-login';

interface HarnessLoginNudgeProps {
  controllerId: string | null | undefined;
  acpServerType: string | null | undefined;
}

/**
 * 会话页 Harness 未登录温和提示（Issue #633，T-HNUDGE）：
 * 不弹登录框、不阻断收发消息；仅提示可到设置页主动登录。已登录/UNKNOWN/非 kimi 会话不渲染。
 */
export default function HarnessLoginNudge({ controllerId, acpServerType }: HarnessLoginNudgeProps) {
  const enabled = Boolean(controllerId) && acpServerType === HARNESS_SERVER_TYPE;
  const { data } = useQuery<HarnessLoginStatusQuery>(HARNESS_LOGIN_STATUS, {
    variables: { controllerId: controllerId ?? '' },
    skip: !enabled,
    fetchPolicy: 'cache-and-network',
  });

  if (!enabled) return null;
  if (data?.harnessLoginStatus !== 'LOGGED_OUT') return null;

  return (
    <div
      data-testid="harness-login-nudge"
      role="status"
      className="border-b bg-warning/10 px-4 py-2 text-sm text-warning-text"
    >
      尚未登录 Harness（Kimi Code），收发消息与启动会话不受影响；
      <Link to="/settings?section=harness-login" className="ml-1 underline underline-offset-4">
        前往设置页登录
      </Link>
    </div>
  );
}
