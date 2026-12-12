import * as React from 'react';
import { ProtectedRoute } from '@/components/protected-route';
import { Skeleton } from '@/components/ui/skeleton';

/** How every Settings page route is wrapped: ProtectedRoute reads the search params, which needs a Suspense boundary. */
export function SettingsRoute({ children }: { children: React.ReactNode }) {
  return (
    <React.Suspense
      fallback={
        <div className="flex min-h-screen w-full flex-col bg-background p-4 md:p-8">
          <Skeleton className="h-16 w-full mb-4" />
          <Skeleton className="h-[400px] w-full" />
        </div>
      }
    >
      <ProtectedRoute>{children}</ProtectedRoute>
    </React.Suspense>
  );
}
