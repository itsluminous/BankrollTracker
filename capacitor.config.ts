import type { CapacitorConfig } from '@capacitor/cli';

// The app is bundled from the static export (out/) into the APK. There is
// deliberately no `server` block (no server.url): a web deploy must never be
// able to change the code that runs inside the Android app.
const config: CapacitorConfig = {
  appId: 'app.bankrolltracker',
  appName: 'Balance Tracker',
  webDir: 'out',
};

export default config;
