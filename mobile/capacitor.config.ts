// The phone apps load the live web app (APP_URL) in a native shell and add what the web cannot do well:
// real alarms on the phone (local notifications), the camera, a splash screen, an offline page.
// APP_URL / APP_ID / APP_NAME are read when `npx cap sync` runs (locally or in GitHub Actions).
import type { CapacitorConfig } from '@capacitor/cli';

const url = process.env.APP_URL || 'https://app.go-trend-marketing.de';

const config: CapacitorConfig = {
  appId: process.env.APP_ID || 'de.gotrend.buchhaltung',
  appName: process.env.APP_NAME || 'Go.Trend Buchhaltung',
  webDir: 'www',
  server: {
    url,
    cleartext: false,
    allowNavigation: [new URL(url).host],
    // Shown when the server cannot be reached (no internet)
    errorPath: 'offline.html',
  },
  ios: {
    contentInset: 'never',
    backgroundColor: '#f6f7fb',
  },
  android: {
    backgroundColor: '#f6f7fb',
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 600,
      launchAutoHide: true,
      backgroundColor: '#4f46e5',
      showSpinner: false,
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_notify',
      iconColor: '#4f46e5',
    },
  },
};

export default config;
