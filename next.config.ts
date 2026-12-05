import type {NextConfig} from 'next';
import {PHASE_DEVELOPMENT_SERVER} from 'next/constants';
require('dotenv').config();

const DEFAULT_PAGE_EXTENSIONS = ['tsx', 'ts', 'jsx', 'js'];

/**
 * `*.dev.tsx` files under src/app are dev-only preview routes (mock data,
 * no Supabase). Only `next dev` treats them as pages; `next build` and a
 * static export never route or bundle them. Keep `dev.tsx` first so
 * `page.dev.tsx` reads as `page` + `dev.tsx`.
 */
export function pageExtensionsFor(phase: string): string[] {
  return phase === PHASE_DEVELOPMENT_SERVER
    ? ['dev.tsx', ...DEFAULT_PAGE_EXTENSIONS]
    : DEFAULT_PAGE_EXTENSIONS;
}

export default function nextConfig(phase: string): NextConfig {
  return {
    // Static export: the same out/ folder is served by Vercel and bundled into
    // the Capacitor Android app (webDir 'out'). The app is client-only Supabase,
    // so it needs no server runtime.
    output: 'export',
    pageExtensions: pageExtensionsFor(phase),
    typescript: {
      ignoreBuildErrors: true,
    },
    eslint: {
      ignoreDuringBuilds: true,
    },
    images: {
      remotePatterns: [
        {
          protocol: 'https',
          hostname: 'placehold.co',
          port: '',
          pathname: '/**',
        },
      ],
    },
  };
}
