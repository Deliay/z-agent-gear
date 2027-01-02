import { Badge } from '@/components/ui/badge';
import type { BaseImageCatalogItem } from '@/lib/workload-container';

interface ContainerBaseImageCellProps {
  containerKey?: string | null;
  image?: string | null;
  /** 已加载的基础镜像目录（来自 adminCloudWorkloads 的 CONTAINER 行） */
  catalog?: ReadonlyArray<BaseImageCatalogItem>;
}

/**
 * 容器列表「基础镜像」单元格：
 * - 历史 containerKey 为空按 ubuntu-container 语义展示；
 * - 目录匹配时优先展示展示名徽标并保留标识信息；
 * - 镜像地址缺失显示占位 `-`，长地址截断且 title 可查看完整值。
 */
export default function ContainerBaseImageCell({
  containerKey,
  image,
  catalog = [],
}: ContainerBaseImageCellProps) {
  const effectiveKey = (containerKey ?? '').trim() || 'ubuntu-container';
  const matched = catalog.find((item) => item.key === effectiveKey);
  const displayName = matched?.name.trim() || effectiveKey;
  const showKeySecondary = Boolean(matched) && displayName !== effectiveKey;
  const imageText = (image ?? '').trim();

  return (
    <div className="min-w-0 space-y-1">
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <Badge variant="secondary" className="max-w-full overflow-hidden">
          <span className="min-w-0 truncate" title={displayName}>
            {displayName}
          </span>
        </Badge>
        {showKeySecondary && (
          <span
            className="min-w-0 truncate font-mono text-xs text-muted-foreground"
            title={effectiveKey}
          >
            {effectiveKey}
          </span>
        )}
      </div>
      {imageText ? (
        <span
          className="block min-w-0 truncate font-mono text-xs text-muted-foreground"
          title={imageText}
        >
          {imageText}
        </span>
      ) : (
        <span className="block text-xs text-muted-foreground">-</span>
      )}
    </div>
  );
}
