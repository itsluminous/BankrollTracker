import { MetadataRoute } from 'next'

// Required by `output: 'export'`: emit /manifest.webmanifest as a static file.
export const dynamic = 'force-static'
 
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Balance Tracker',
    short_name: 'Balance Tracker',
    description: 'Track your bank account balances and financial trends',
    start_url: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    orientation: 'portrait-primary',
    icons: [
      {
        src: '/icon-192x192.svg',
        sizes: '192x192',
        type: 'image/svg+xml',
        purpose: 'maskable'
      },
      {
        src: '/icon-512x512.svg',
        sizes: '512x512',
        type: 'image/svg+xml',
        purpose: 'maskable'
      },
      {
        src: '/icon-192x192.svg',
        sizes: '192x192',
        type: 'image/svg+xml',
        purpose: 'any'
      },
      {
        src: '/icon-512x512.svg',
        sizes: '512x512',
        type: 'image/svg+xml',
        purpose: 'any'
      }
    ],
    categories: ['finance', 'productivity'],
    screenshots: [
      {
        src: '/screenshots/mobile_dashboard_portrait.png',
        sizes: '390x844',
        type: 'image/png',
        form_factor: 'narrow'
      },
      {
        src: '/screenshots/mobile_dashboard_landscape.png',
        sizes: '844x390',
        type: 'image/png',
        form_factor: 'wide'
      }
    ]
  }
}