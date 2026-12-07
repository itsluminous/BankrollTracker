import type { CapacitorConfig } from '@capacitor/cli';

// The app is bundled from the static export (out/) into the APK. There is
// deliberately no `server` block (no server.url): a web deploy must never be
// able to change the code that runs inside the Android app.
const config: CapacitorConfig = {
  appId: 'com.itsluminous.bankroll',
  appName: 'Balance Tracker',
  webDir: 'out',
  android: {
    // The bridge must never log plugin calls: BankWebView carries bank
    // passwords (fill), page HTML (snapshot) and SMS codes.
    loggingBehavior: 'none',
  },
};

export default config;
