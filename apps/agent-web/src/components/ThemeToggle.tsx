import { Moon, Sun, Monitor } from 'lucide-react';
import { useTheme } from '../contexts/ThemeContext';

const themeOrder = ['light', 'dark', 'system'] as const;

const themeLabels = {
  light: '明亮模式',
  dark: '黑暗模式',
  system: '跟随系统',
};

const themeIcons = {
  light: Moon,
  dark: Sun,
  system: Monitor,
};

export interface ThemeToggleProps {
  className?: string;
}

export default function ThemeToggle({ className }: ThemeToggleProps = {}) {
  const { theme, setTheme } = useTheme();

  const handleClick = () => {
    const currentIndex = themeOrder.indexOf(theme);
    const nextIndex = (currentIndex + 1) % themeOrder.length;
    setTheme(themeOrder[nextIndex]);
  };

  const Icon = themeIcons[theme];
  const label = themeLabels[theme];

  return (
    <button
      type="button"
      onClick={handleClick}
      className={
        className ??
        'flex h-9 w-10 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'
      }
      title={label}
      aria-label={label}
    >
      <Icon className="size-[18px]" strokeWidth={1.75} />
    </button>
  );
}
