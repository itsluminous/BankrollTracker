"use client";

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Skeleton } from '@/components/ui/skeleton';
import { rememberUnknownLink } from '@/lib/app-links/arrival';

/**
 * A link to a path the site does not have (static export: out/404.html). No page of its own: the
 * visitor is sent to the dashboard, which opens the latest day with a toast saying the link did
 * not open a page (use-link-landing). Shows the dashboard's own loading skeleton meanwhile.
 */
export default function NotFound() {
  const router = useRouter();
  React.useEffect(() => {
    rememberUnknownLink();
    router.replace('/');
  }, [router]);
  return (
    <div className="flex min-h-screen w-full flex-col bg-background p-4 md:p-8">
      <Skeleton className="h-16 w-full mb-4" />
      <Skeleton className="h-[400px] w-full" />
    </div>
  );
}
