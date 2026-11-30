import { useState } from 'react';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import NewCloudHostDialog from '@/components/cloud-host/NewCloudHostDialog';
import type { CloudHostCapabilitiesData, CloudHostData } from '@/graphql/types';

interface SettingsCloudHostEntryProps {
  /** CLOUD_HOST_CAPABILITIES 结果；未开通（enabled=false）时不渲染入口 */
  capabilities?: CloudHostCapabilitiesData | null;
  /** 创建云电脑后回调（设置页用于刷新控制器列表并下钻配置页） */
  onCreated?: (cloudHost: CloudHostData) => void;
}

/**
 * 设置主视图右上角「+ 新建云电脑」入口。
 * 复用侧边栏同源的 NewCloudHostDialog 与云主机能力门控，避免设置页自建创建流程。
 */
export default function SettingsCloudHostEntry({
  capabilities,
  onCreated,
}: SettingsCloudHostEntryProps) {
  const [open, setOpen] = useState(false);

  if (!capabilities?.enabled) return null;

  return (
    <>
      <Button type="button" size="sm" onClick={() => setOpen(true)}>
        <Plus className="size-3.5" aria-hidden="true" />
        新建云电脑
      </Button>
      {open && (
        <NewCloudHostDialog
          open={open}
          capabilities={capabilities}
          onClose={() => setOpen(false)}
          onCreated={(cloudHost) => {
            setOpen(false);
            onCreated?.(cloudHost);
          }}
        />
      )}
    </>
  );
}
