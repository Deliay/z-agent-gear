import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface CopyButtonProps {
  value: string | null | undefined;
  /** 无障碍名称，例如「复制定时触发器入站地址」 */
  ariaLabel: string;
  /** 可见文案，默认「复制」 */
  label?: string;
  testId?: string;
}

/** 复制按钮：写入剪贴板后短暂展示「已复制」反馈；不打印敏感值到日志。 */
export default function CopyButton({ value, ariaLabel, label = '复制', testId }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (!value) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
      }
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => void handleCopy()}
      disabled={!value}
      aria-label={ariaLabel}
      data-testid={testId}
      className="shrink-0"
    >
      {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      <span>{copied ? '已复制' : label}</span>
    </Button>
  );
}
