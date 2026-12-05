import * as React from 'react';
import type { Metadata } from 'next';
import { ProtectedRoute } from '@/components/protected-route';
import { SettingsView } from '@/components/settings/settings-view';
import { Skeleton } from '@/components/ui/skeleton';

export const metadata: Metadata = {
  title: 'Settings · Balance Tracker',
};

export default function SettingsPage() {
  return (
    // ProtectedRoute reads the search params, which needs a Suspense boundary.
    <React.Suspense
      fallback={
        <div className="flex min-h-screen w-full flex-col bg-background p-4 md:p-8">
          <Skeleton className="h-16 w-full mb-4" />
          <Skeleton className="h-[400px] w-full" />
        </div>
      }
    >
      <ProtectedRoute>
        <SettingsView />
      </ProtectedRoute>
    </React.Suspense>
  );
}
