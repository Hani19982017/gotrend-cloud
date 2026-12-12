// The same web app runs inside the iOS and Android apps (Capacitor). There it can set real alarms on the phone:
// every deadline from /reminders/upcoming becomes a local notification that rings even without internet.
//
// Store rules: inside the phone apps nothing may be bought and nothing may point to buying elsewhere.
// `canPurchase()` is false there, and every buy button / price / trial banner checks it.
import { Capacitor } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { App as CapApp } from '@capacitor/app';
import { api } from './api';
import { lang } from './i18n';
import type { UpcomingItem } from './types';

export const isNative = () => Capacitor.isNativePlatform();
export const nativePlatform = () => Capacitor.getPlatform(); // 'ios' | 'android' | 'web'
export const canPurchase = () => !isNative();

/** Stable number for a reminder key (notification ids are 32-bit integers). */
function idOf(key: string) {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h | 0) % 2_000_000_000 + 1;
}

export async function nativeAlarmsAllowed(): Promise<boolean> {
  if (!isNative()) return false;
  try {
    const p = await LocalNotifications.checkPermissions();
    return p.display === 'granted';
  } catch {
    return false;
  }
}

let syncing: Promise<void> | null = null;
// Set on logout: from then on nothing may put alarms back on this phone (until the page loads again after a login)
let stopped = false;

/** Replaces all alarms on the phone with the current list (max 60, iOS keeps 64 at most). */
export function syncNativeAlarms(): Promise<void> {
  // in the browser the same moment re-plans the tab's own alarms (lib/alarm.ts)
  if (!isNative() && !stopped) return import('./alarm').then((m) => m.planLocalAlarms());
  if (!isNative() || stopped) return Promise.resolve();
  if (syncing) return syncing;
  syncing = (async () => {
    try {
      if (!(await nativeAlarmsAllowed())) return;
      // alarms=1: with the daily "close the register" reminder of shops
      const items = await api<UpcomingItem[]>(`/reminders/upcoming?days=60&lang=${lang}&alarms=1`);
      if (stopped) return;
      const pending = await LocalNotifications.getPending();
      if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
      const soon = Date.now() + 30_000;
      const future = items.filter((i) => Date.parse(i.notifyAt) > soon).slice(0, 60);
      if (!future.length) return;
      await LocalNotifications.schedule({
        notifications: future.map((i) => ({
          id: idOf(i.key),
          title: i.title,
          body: i.body || '',
          schedule: { at: new Date(i.notifyAt), allowWhileIdle: true },
          extra: { url: i.url },
          channelId: nativePlatform() === 'android' ? 'reminders' : undefined,
        })),
      });
    } catch (e) {
      console.warn('[alarms]', e);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

/** Asks the phone for permission (once), creates the loud channel on Android and sets the alarms. */
export async function enableNativeAlarms(): Promise<boolean> {
  if (!isNative()) return false;
  const p = await LocalNotifications.requestPermissions();
  if (p.display !== 'granted') return false;
  if (nativePlatform() === 'android') {
    try {
      await LocalNotifications.createChannel({ id: 'reminders', name: 'Erinnerungen', description: 'Termine, Zahlungen, Verträge', importance: 5, visibility: 1, vibration: true, lights: true });
    } catch { /* older Android: no channels */ }
  }
  await syncNativeAlarms();
  return true;
}

/** Removes every alarm of this login from the phone (logout, account deleted). */
export async function clearNativeAlarms(): Promise<void> {
  if (!isNative()) return;
  stopped = true;
  await syncing?.catch(() => null); // a sync that is running right now finishes first, then everything goes
  try {
    const pending = await LocalNotifications.getPending();
    if (pending.notifications.length) await LocalNotifications.cancel({ notifications: pending.notifications.map((n) => ({ id: n.id })) });
  } catch (e) {
    console.warn('[alarms]', e);
  }
}

let started = false;
/** Once after login inside the app: keep alarms fresh when the app comes back, open the right page on tap. */
export function startNative(navigate: (url: string) => void) {
  if (!isNative() || started) return;
  started = true;
  syncNativeAlarms();
  CapApp.addListener('appStateChange', ({ isActive }) => { if (isActive) syncNativeAlarms(); }).catch(() => null);
  LocalNotifications.addListener('localNotificationActionPerformed', (a) => {
    const url = (a.notification.extra as { url?: string } | undefined)?.url;
    if (url && url.startsWith('/')) navigate(url);
  }).catch(() => null);
}
