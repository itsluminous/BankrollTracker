import { isNativeApp } from '@/lib/platform';

export const registerSW = () => {
  // The Android app serves bundled files from Capacitor's local server; a
  // service worker there would only cache stale copies, so skip it.
  if (isNativeApp()) return;
  if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js')
        .then((registration) => {
          console.log('SW registered: ', registration);
        })
        .catch((registrationError) => {
          console.log('SW registration failed: ', registrationError);
        });
    });
  }
};
