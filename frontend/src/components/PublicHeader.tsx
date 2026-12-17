import { Moon, Sun } from 'lucide-react';
import { BrandLogo } from './BrandLogo.tsx';

interface PublicHeaderProps {
  isDark: boolean;
  onToggleTheme: () => void;
  isSignedIn: boolean;
  onNavigateLanding: (anchor?: 'how-it-works' | 'features') => void;
  onOpenSignIn: () => void;
  onNavigateDashboard: () => void;
}

export function PublicHeader({
  isDark,
  onToggleTheme,
  isSignedIn,
  onNavigateLanding,
  onOpenSignIn,
  onNavigateDashboard,
}: PublicHeaderProps) {
  return (
    <header className="border-b border-light-border dark:border-dark-border bg-light-surface dark:bg-dark-surface-secondary">
      <div className="max-w-5xl mx-auto px-6 h-14 flex items-center justify-between gap-4">
        <button
          type="button"
          onClick={() => onNavigateLanding()}
          className="inline-flex items-center gap-2 text-light-on-surface dark:text-dark-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-light-primary dark:focus-visible:ring-dark-primary rounded-sm whitespace-nowrap shrink-0 cursor-pointer"
        >
          <BrandLogo size={22} />
          <span className="font-headline text-headline-sm">PugyoLink</span>
        </button>

        <nav aria-label="Primary" className="flex items-center gap-3 sm:gap-6">
          <button
            type="button"
            onClick={() => onNavigateLanding('how-it-works')}
            className="hidden sm:inline-block font-label text-label-md text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change whitespace-nowrap shrink-0 cursor-pointer"
          >
            How it works
          </button>
          <button
            type="button"
            onClick={() => onNavigateLanding('features')}
            className="hidden sm:inline-block font-label text-label-md text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface transition-colors duration-state-change whitespace-nowrap shrink-0 cursor-pointer"
          >
            Features
          </button>
          <div className="hidden sm:block h-4 w-px bg-light-border dark:bg-dark-border" aria-hidden="true" />
          {isSignedIn ? (
            <button
              type="button"
              onClick={onNavigateDashboard}
              className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface hover:text-light-primary dark:hover:text-dark-primary transition-colors duration-state-change whitespace-nowrap shrink-0 cursor-pointer"
            >
              Dashboard
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenSignIn}
              className="font-label text-label-md text-light-on-surface dark:text-dark-on-surface hover:text-light-primary dark:hover:text-dark-primary transition-colors duration-state-change whitespace-nowrap shrink-0 cursor-pointer"
            >
              Sign in
            </button>
          )}
          <button
            type="button"
            onClick={onToggleTheme}
            aria-label="Toggle color theme"
            className="inline-flex items-center justify-center p-2 rounded text-light-secondary-text dark:text-dark-secondary-text hover:text-light-on-surface dark:hover:text-dark-on-surface hover:bg-light-surface-secondary dark:hover:bg-dark-surface transition-colors duration-state-change ease-state-change cursor-pointer shrink-0"
          >
            {isDark ? <Sun className="w-[18px] h-[18px]" aria-hidden="true" /> : <Moon className="w-[18px] h-[18px]" aria-hidden="true" />}
          </button>
        </nav>
      </div>
    </header>
  );
}
