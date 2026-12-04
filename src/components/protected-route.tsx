"use client";

import { useEffect } from 'react';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/hooks/use-auth';
import { useSupabaseWatchdog } from '@/hooks/use-supabase-watchdog';
import { DatabaseUnavailable } from '@/components/database-unavailable';
import { Skeleton } from '@/components/ui/skeleton';

const publicPaths = ['/auth/login', '/auth/update-password'];

/**
 * Strip trailing slashes so '/auth/login/' (a static host may serve either
 * form) matches '/auth/login'. The root stays '/'.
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

    // If a 'code' parameter is present (indicating a Supabase auth callback)
    // AND the current path is the root ('/')
    // AND the user is not already on the update-password page
    // THEN redirect to the update-password page.
    if (code && pathname === '/' && !publicPaths.includes(pathname)) {
      router.replace('/auth/update-password');
      return;
    }

    if (!loading && !user && !publicPaths.includes(pathname)) {
      router.push('/auth/login');
    }
  }, [user, loading, pathname, router, searchParams]);

  if (dbUnavailable) {
    return <DatabaseUnavailable />;
  }

  if (loading || (!user && !publicPaths.includes(pathname))) {
    return (
      <div className="flex min-h-screen w-full flex-col bg-background p-4 md:p-8">
        <Skeleton className="h-16 w-full mb-4" />
        <Skeleton className="h-[400px] w-full" />
      </div>
    );
  }

  return <>{children}</>;
}
