'use client';

import type { ReactNode } from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { Home, LineChart, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';

export interface DashboardHeaderProps {
  view: 'dashboard' | 'trend';
  onViewChange: (view: 'dashboard' | 'trend') => void;
  isMobile: boolean;
  /** The 3-dot menu (HeaderMenu in the app). */
  menu: ReactNode;
}

/**
 * The dashboard's header: the logo, the Trend/Dashboard switch, and the 3-dot
 * menu that holds Refresh, Settings and Logout. On phones the switch is a
 * square icon button.
 */
export function DashboardHeader({ view, onViewChange, isMobile, menu }: DashboardHeaderProps) {
  const { t } = useTranslation();
  const next = view === 'dashboard' ? 'trend' : 'dashboard';
  const Icon = view === 'dashboard' ? LineChart : Home;
  const label = t(view === 'dashboard' ? 'bankroll.trend' : 'bankroll.dashboard');
  return (
    <header className="sticky top-0 z-10 flex h-16 items-center justify-between gap-4 border-b bg-background/80 backdrop-blur-sm px-4 md:px-6">
      <Link href="/" className="flex items-center gap-2 cursor-pointer">
        <Wallet className="h-6 w-6 text-primary" />
        <h1 className="text-xl font-semibold text-foreground">{t('bankroll.balanceTracker')}</h1>
      </Link>
      <div className="flex items-center gap-2 md:gap-4">
        <Button
          variant="outline"
          size={isMobile ? 'icon' : 'default'}
          onClick={() => onViewChange(next)}
          aria-label={isMobile ? label : undefined}
          title={isMobile ? label : undefined}
        >
          <Icon className={isMobile ? 'h-4 w-4' : 'mr-2 h-4 w-4'} />
          {!isMobile && <span>{label}</span>}
        </Button>
        {menu}
      </div>
    </header>
  );
}
