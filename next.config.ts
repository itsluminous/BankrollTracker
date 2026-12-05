import type {NextConfig} from 'next';
import {PHASE_DEVELOPMENT_SERVER} from 'next/constants';
import {pageExtensionsFor} from './src/lib/dev-preview/page-extensions';
require('dotenv').config();

export {pageExtensionsFor};

export default function nextConfig(phase: string): NextConfig {
  return {
    // Static export: the same out/ folder is served by Vercel and bundled into
    // the Capacitor Android app (webDir 'out'). The app is client-only Supabase,
    // so it needs no server runtime. Every phase but `next dev` exports; the dev
    // server leaves it off because the dev-only refresh preview page is
    // force-dynamic, which next dev refuses while output is 'export'.
    ...(phase === PHASE_DEVELOPMENT_SERVER ? {} : {output: 'export' as const}),
    // Dev-only preview pages (page.dev.tsx) exist only under `next dev`.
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
