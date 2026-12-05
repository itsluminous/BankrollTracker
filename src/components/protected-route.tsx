"use client";

import { useEffect } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useSupabaseWatchdog } from '@/hooks/use-supabase-watchdog';
import { DatabaseUnavailable } from '@/components/database-unavailable';
import { Skeleton } from '@/components/ui/skeleton';
import { hardNavigate, isNativeApp } from '@/lib/platform';

/**
 * Strip trailing slashes so '/?code=' and '//?code=' style variants (a static
 * host may serve either form) compare as '/'. The root stays '/'.
 */
export function normalizePathname(pathname: string | null): string {
  if (!pathname) return '/';
  const trimmed = pathname.replace(/\/+$/, '');
  return trimmed === '' ? '/' : trimmed;
}

export function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  // If the auth check hangs (e.g., paused Supabase project), detect it and
  // show a note instead of an endless skeleton
  const dbUnavailable = useSupabaseWatchdog(loading);
  const router = useRouter();
  const pathname = normalizePathname(usePathname());
  const searchParams = useSearchParams();

  useEffect(() => {
    const code = searchParams.get('code');

    // A Supabase password-reset callback lands on '/' with ?code=...; send it
    // to the update-password page.
    if (code && pathname === '/') {
      router.replace('/auth/update-password');
      return;
    }

    // ProtectedRoute only wraps protected content, so it always needs a user.
    // There is deliberately no public-path bypass: in the Android app,
    // Capacitor serves the root page for any extensionless path (a reload of
    // /auth/login renders this component under that URL), and a bypass would
    // then show the dashboard to a signed-out user.
    if (!loading && !user) {
      // In the Android app a non-root URL here means Capacitor served the root
      // page for another route (a hard load of /auth/login); a soft push to
      // the same URL would reuse that cached root page. Load the exported
      // login file instead.
      if (isNativeApp() && pathname !== '/') {
        hardNavigate('/auth/login.html');
        return;
      }
      router.push('/auth/login');
    }
  }, [user, loading, pathname, router, searchParams]);

  if (dbUnavailable) {
    return <DatabaseUnavailable />;
  }

  if (loading || !user) {
    return (
      <div className="flex min-h-screen w-full flex-col bg-background p-4 md:p-8">
        <Skeleton className="h-16 w-full mb-4" />
        <Skeleton className="h-[400px] w-full" />
      </div>
    );
  }

  return <>{children}</>;
}
