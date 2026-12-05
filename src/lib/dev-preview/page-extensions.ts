/**
 * Page extensions for next.config. Files named `page.dev.tsx` are routes only
 * under `next dev`: `next build` (and so a static export) runs with
 * NODE_ENV=production, where `page.dev.tsx` matches no extension and is not a
 * page. Keep `dev.tsx` first so `page.dev.tsx` reads as `page` + `dev.tsx`.
 */
export function pageExtensions(nodeEnv: string | undefined): string[] {
  const base = ['tsx', 'ts', 'jsx', 'js'];
  return nodeEnv === 'development' ? ['dev.tsx', ...base] : base;
}
