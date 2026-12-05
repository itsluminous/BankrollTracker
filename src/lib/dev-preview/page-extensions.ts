import {PHASE_DEVELOPMENT_SERVER} from 'next/constants';

const DEFAULT_PAGE_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js'];

/**
 * Page extensions for next.config. Files named `page.dev.tsx` under src/app
 * are dev-only preview routes (mock data, no Supabase): only the `next dev`
 * phase treats them as pages. `next build` and a static export run in other
 * phases, where `page.dev.tsx` matches no extension and is not a page. Keep
 * `dev.tsx` first so `page.dev.tsx` reads as `page` + `dev.tsx`.
 */
export function pageExtensionsFor(phase: string): string[] {
  return phase === PHASE_DEVELOPMENT_SERVER
    ? ['dev.tsx', ...DEFAULT_PAGE_EXTENSIONS]
    : DEFAULT_PAGE_EXTENSIONS;
}
