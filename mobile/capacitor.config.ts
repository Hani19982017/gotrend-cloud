// The phone apps load the live web app (APP_URL) in a native shell and add what the web cannot do well:
// real alarms on the phone (local notifications), the camera, a splash screen, an offline page.
// APP_URL / APP_ID / APP_NAME are read when `npx cap sync` runs (locally or in GitHub Actions).
import type { CapacitorConfig } from '@capacitor/cli';

const url = process.env.APP_URL || 'https://app.go-trend-marketing.de';
// The product's name; an APP_NAME still set to the old name (Go.Trend, before NIVO SMART) does not count.
const envName = (process.env.APP_NAME || '').trim();
const appName = envName && !/go\W?trend/i.test(envName) ? envName : 'NIVO SMART';

const config: CapacitorConfig = {
  appId: process.env.APP_ID || 'de.gotrend.buchhaltung',
  appName,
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
    backgroundColor: '#ffffff',
  },
  android: {
    backgroundColor: '#ffffff',
  },
  plugins: {
    // The logo on white stays until the web app's own start screen (index.html) begins to move and hides it;
    // 20 s at most (the server may be waking up).
    SplashScreen: {
      launchShowDuration: 20000,
      launchAutoHide: true,
      launchFadeOutDuration: 250,
      backgroundColor: '#ffffff',
      showSpinner: false,
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_notify',
      iconColor: '#0063f1',
    },
  },
};

export default config;
