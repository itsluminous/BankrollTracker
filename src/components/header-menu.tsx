'use client';

import { useId, useRef, type KeyboardEvent } from 'react';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu';
import { EllipsisVertical, Monitor, Moon, Power, RefreshCw, Settings, Sun, SunMoon } from 'lucide-react';
import type { RunSummary } from '@/lib/refresh';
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
import { useThemeState } from '@/components/theme-sync';
import { setThemePreference, type ThemePreference } from '@/lib/theme';

export interface HeaderMenuProps {
  deps: RefreshDeps;
  /** Opens the existing data entry form for today. */
  onAddByHand: () => void;
  onLogout: () => void;
  /** The person closed the Refresh dialog after a run finished (see RefreshDialogProps.onSummaryClosed). */
  onRefreshSummaryClosed?: (summary: RunSummary, savedThisVisit: boolean) => void;
}

/**
 * The header's 3-dot menu: Refresh, Settings, the Theme row, then Logout. The 3-dot button
 * carries the refresh badge (a spinning ring while a refresh runs, a primary
 * dot when it needs the user, a destructive dot when the last one partly
 * failed); the Refresh row names that state.
 */
export function HeaderMenu({ deps, onAddByHand, onLogout, onRefreshSummaryClosed }: HeaderMenuProps) {
  return (
    <RefreshLauncher deps={deps} onAddByHand={onAddByHand} onSummaryClosed={onRefreshSummaryClosed}>
      {({ badge, openRefresh }) => <HeaderMenuButton badge={badge} onRefresh={openRefresh} onLogout={onLogout} />}
    </RefreshLauncher>
  );
}

/** The 3-dot button and its menu for a given refresh state; HeaderMenu wires it to a live refresh. */
export function HeaderMenuButton({ badge, onRefresh, onLogout }: { badge: RefreshBadge; onRefresh: () => void; onLogout: () => void }) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  // Refresh opens its dialog only once the menu has closed (its focus trap and outside-pointer
  // lock released), with focus on the 3-dot button rather than on a menu row that is gone.
  const refreshChosen = useRef(false);
  const refreshLabel = t(REFRESH_LABEL_KEY[badge]);
  const name = badge === 'idle' ? t('bankroll.more') : t('bankroll.moreWithStatus', { status: refreshLabel });
  return (
    <DropdownMenu>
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
          // A partly failed refresh keeps its red icon and dot readable while the row is focused.
          className={cn(badge === 'partial' && 'focus:bg-destructive/10 focus:text-foreground focus:ring-1 focus:ring-inset focus:ring-destructive')}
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
        <DropdownMenuItem asChild>
          <Link href="/settings">
            <Settings aria-hidden />
            <span>{t('settings.title')}</span>
          </Link>
        </DropdownMenuItem>
        <ThemeRow />
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onLogout}>
          <Power aria-hidden />
          <span>{t('bankroll.logout')}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** ArrowLeft/ArrowRight move between the theme buttons (the menu's own roving focus is vertical). */
function moveAlongRow(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const next = event.key === 'ArrowLeft' ? event.currentTarget.previousElementSibling : event.currentTarget.nextElementSibling;
  if (next instanceof HTMLElement) {
    event.preventDefault();
    next.focus();
  }
}

const THEME_CHOICES: { value: ThemePreference; icon: typeof Sun; labelKey: string }[] = [
  { value: 'system', icon: Monitor, labelKey: 'bankroll.themeSystem' },
  { value: 'light', icon: Sun, labelKey: 'bankroll.themeLight' },
  { value: 'dark', icon: Moon, labelKey: 'bankroll.themeDark' },
];

/**
 * The menu's Theme row: System / Light / Dark as three icon buttons, the
 * current choice pressed. They are the menu's own radio rows, so the arrow
 * keys reach them like the other rows. Choosing one keeps the menu open, so
 * the change shows at once; System clears the stored choice.
 */
function ThemeRow() {
  const { t } = useTranslation();
  const { preference } = useThemeState();
  const labelId = useId();
  return (
    <div className="flex items-center gap-2 px-2 py-1.5 text-sm">
      <SunMoon className="h-4 w-4 shrink-0" aria-hidden />
      <span id={labelId}>{t('bankroll.theme')}</span>
      <DropdownMenuPrimitive.RadioGroup
        aria-labelledby={labelId}
        value={preference}
        onValueChange={(v) => setThemePreference(window, v as ThemePreference)}
        className="ml-auto flex rounded-md bg-muted p-0.5"
      >
        {THEME_CHOICES.map(({ value, icon: Icon, labelKey }) => (
          <DropdownMenuPrimitive.RadioItem
            key={value}
            value={value}
            aria-label={t(labelKey)}
            title={t(labelKey)}
            textValue={t(labelKey)}
            onSelect={(event) => event.preventDefault()}
            onKeyDown={moveAlongRow}
            className={cn(
              'flex h-7 w-8 cursor-default select-none items-center justify-center rounded-sm text-muted-foreground outline-none transition-colors',
              'data-[state=checked]:bg-background data-[state=checked]:text-foreground data-[state=checked]:shadow-sm data-[state=checked]:ring-1 data-[state=checked]:ring-border',
              // Focus: the menu's green on an unpressed button; a ring on the pressed one, which keeps its chip.
              'data-[state=unchecked]:focus:bg-accent data-[state=unchecked]:focus:text-accent-foreground',
              'data-[state=checked]:focus:ring-2 data-[state=checked]:focus:ring-ring',
            )}
          >
            <Icon className="h-4 w-4" aria-hidden />
          </DropdownMenuPrimitive.RadioItem>
        ))}
      </DropdownMenuPrimitive.RadioGroup>
    </div>
  );
}
