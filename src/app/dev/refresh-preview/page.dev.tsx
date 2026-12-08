/**
 * Dev-only route /dev/refresh-preview?state=<scene>&theme=light|dark (absent: the app's own theme wiring).
 *
 * This file is a page only when next.config's pageExtensions include
 * `dev.tsx`, which they do only under `next dev` (see
 * src/lib/dev-preview/page-extensions.ts). `next build` and a static export
 * never see it. The NODE_ENV check below is a second guard.
 */
import * as path from 'path';
import { notFound } from 'next/navigation';
import { fixturePages, loadFixtureSet } from '@/lib/refresh/testing/fixture-harness';
import { RefreshPreview } from './refresh-preview';
import { SCENES, type Scene } from './scene-names';
import { previewTheme } from '@/lib/dev-preview/preview-theme';

export const dynamic = 'force-dynamic';

export default async function RefreshPreviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.NODE_ENV !== 'development') notFound();
  const params = await searchParams;
  const state = typeof params.state === 'string' && (SCENES as readonly string[]).includes(params.state) ? (params.state as Scene) : 'idle';
  const theme = previewTheme(params.theme);
  // The engine's synthetic example-bank pages, read on the server; nothing is fetched.
  const pages = fixturePages(loadFixtureSet(path.join(process.cwd(), 'src/lib/refresh/__fixtures__/example')));
  return <RefreshPreview key={`${state}-${theme}`} pages={pages} scene={state} theme={theme} />;
}
