/**
 * Dev-only route /dev/header-preview?badge=idle|running|needs_you|partial&theme=light|dark (absent: the app's own theme wiring)&view=dashboard|trend.
 *
 * This file is a page only when next.config's pageExtensions include
 * `dev.tsx`, which they do only under `next dev` (see
 * src/lib/dev-preview/page-extensions.ts). `next build` and a static export
 * never see it. The NODE_ENV check below is a second guard.
 */
import { notFound } from 'next/navigation';
import type { RefreshBadge } from '@/hooks/use-refresh-controller';
import { HeaderPreview } from './header-preview';
import { previewTheme } from '@/lib/dev-preview/preview-theme';

export const dynamic = 'force-dynamic';

const BADGES: readonly RefreshBadge[] = ['idle', 'running', 'needs_you', 'partial'];

export default async function HeaderPreviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.NODE_ENV !== 'development') notFound();
  const params = await searchParams;
  const badge = typeof params.badge === 'string' && (BADGES as readonly string[]).includes(params.badge) ? (params.badge as RefreshBadge) : 'idle';
  const theme = previewTheme(params.theme);
  const view = params.view === 'trend' ? 'trend' : 'dashboard';
  return <HeaderPreview key={`${badge}-${theme}-${view}`} badge={badge} theme={theme} view={view} />;
}
