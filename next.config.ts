import type {NextConfig} from 'next';
require('dotenv').config();

const nextConfig: NextConfig = {
  // Static export: the same out/ folder is served by Vercel and bundled into
  // the Capacitor Android app (webDir 'out'). The app is client-only Supabase,
  // so it needs no server runtime.
  output: 'export',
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

export default nextConfig;
