import type {NextConfig} from 'next';
import {pageExtensions} from './src/lib/dev-preview/page-extensions';
require('dotenv').config();

const nextConfig: NextConfig = {
  // Dev-only preview pages (page.dev.tsx) exist only under `next dev`.
  pageExtensions: pageExtensions(process.env.NODE_ENV),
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
