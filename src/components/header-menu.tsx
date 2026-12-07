'use client';

import { useRef, useState } from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { EllipsisVertical, Power, RefreshCw, Settings } from 'lucide-react';
import type { RefreshDeps } from '@/lib/refresh-ui/deps';
import type { RefreshBadge } from '@/hooks/use-refresh-controller';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { REFRESH_LABEL_KEY, RefreshLauncher } from '@/components/refresh/refresh-button';

export interface HeaderMenuProps {
  deps: RefreshDeps;
  /** Opens the existing data entry form for today. */
  onAddByHand: () => void;
  onLogout: () => void;
}

/**
 * The header's 3-dot menu: Refresh, Settings, then Logout. The 3-dot button
 * carries the refresh badge (a spinning ring while a refresh runs, a primary
 * dot when it needs the user, a destructive dot when the last one partly
 * failed); the Refresh row names that state.
 */
export function HeaderMenu({ deps, onAddByHand, onLogout }: HeaderMenuProps) {
  return (
    <RefreshLauncher deps={deps} onAddByHand={onAddByHand}>
      {({ badge, openRefresh }) => <HeaderMenuButton badge={badge} onRefresh={openRefresh} onLogout={onLogout} />}
    </RefreshLauncher>
  );
}

/** The 3-dot button and its menu for a given refresh state; HeaderMenu wires it to a live refresh. */
export function HeaderMenuButton({ badge, onRefresh, onLogout }: { badge: RefreshBadge; onRefresh: () => void; onLogout: () => void }) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // Refresh opens its dialog only once the menu has closed (its focus trap and outside-pointer
  // lock released), with focus on the 3-dot button rather than on a menu row that is gone.
  const refreshChosen = useRef(false);
  const refreshLabel = t(REFRESH_LABEL_KEY[badge]);
  const name = badge === 'idle' ? t('bankroll.more') : t('bankroll.moreWithStatus', { status: refreshLabel });
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="outline" size="icon" className="relative" aria-label={name} title={name} data-badge={badge}>
          <EllipsisVertical className="h-4 w-4" aria-hidden />
          {badge === 'running' && (
            <span
              aria-hidden
              data-testid="menu-badge"
              className="absolute -right-1 -top-1 h-3 w-3 animate-spin rounded-full border-2 border-primary border-t-transparent bg-background"
            />
          )}
          {(badge === 'needs_you' || badge === 'partial') && (
            <span
              aria-hidden
              data-testid="menu-badge"
              className={cn(
                'absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ring-2 ring-background',
                badge === 'needs_you' ? 'bg-primary' : 'bg-destructive',
              )}
            />
          )}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="min-w-56"
        onCloseAutoFocus={(event) => {
          if (!refreshChosen.current) return;
          refreshChosen.current = false;
          event.preventDefault();
          trigger.current?.focus();
          onRefresh();
        }}
      >
        <DropdownMenuItem
          data-badge={badge}
          onSelect={() => {
            refreshChosen.current = true;
          }}
        >
          <RefreshCw
            aria-hidden
            className={cn(
              badge === 'running' && 'animate-spin',
              badge === 'needs_you' && 'text-primary',
              badge === 'partial' && 'text-destructive',
            )}
          />
          <span>{refreshLabel}</span>
          {(badge === 'needs_you' || badge === 'partial') && (
            <span
              aria-hidden
              className={cn('ml-auto h-2.5 w-2.5 rounded-full', badge === 'needs_you' ? 'bg-primary' : 'bg-destructive')}
            />
          )}
        </DropdownMenuItem>
        {/* Next's Link cancels the click, which stops Radix from closing the menu on select;
            close it here so the page is not left under an open modal menu while it navigates. */}
        <DropdownMenuItem asChild>
          <Link href="/settings" onClick={() => setOpen(false)}>
            <Settings aria-hidden />
            <span>{t('settings.title')}</span>
          </Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onLogout}>
          <Power aria-hidden />
          <span>{t('bankroll.logout')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
