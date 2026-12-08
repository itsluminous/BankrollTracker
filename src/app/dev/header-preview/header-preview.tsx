'use client';

/**
 * DEV-ONLY PREVIEW of the dashboard header: the real DashboardHeader and
 * 3-dot menu, with the refresh badge set from the query instead of a live
 * refresh. No data is loaded and no network call is made; the menu rows do
 * nothing here except Settings, which is a plain link.
 */
import { useEffect, useState } from 'react';
import type { RefreshBadge } from '@/hooks/use-refresh-controller';
import { useIsMobile } from '@/hooks/use-mobile';
import { DashboardHeader } from '@/components/dashboard-header';
import { HeaderMenuButton } from '@/components/header-menu';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { applyPreviewTheme, type PreviewTheme } from '@/lib/dev-preview/preview-theme';

export function HeaderPreview({ badge, theme, view: initialView }: { badge: RefreshBadge; theme: PreviewTheme; view: 'dashboard' | 'trend' }) {
  const isMobile = useIsMobile();
  const [view, setView] = useState(initialView);
  useEffect(() => {
    applyPreviewTheme(theme);
  }, [theme]);
  return (
    <div className="flex min-h-screen w-full flex-col bg-background">
      <DashboardHeader
        view={view}
        onViewChange={setView}
        isMobile={isMobile}
        menu={<HeaderMenuButton badge={badge} onRefresh={() => undefined} onLogout={() => undefined} />}
      />
      <main className="flex flex-1 flex-col gap-4 p-4 md:gap-8 md:p-8">
        <Card>
          <CardHeader>
            <CardTitle>
              <span className="text-xl font-semibold text-blue-600 underline dark:text-primary">7 December 2026</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Skeleton className="h-10 w-1/3" />
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
