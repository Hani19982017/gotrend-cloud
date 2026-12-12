// Web push for the browser and the installed web app (Android Chrome, desktop, iPhone from iOS 16.4 when the
// app was added to the home screen). The phone apps use local alarms instead (native.ts).
import { api } from './api';
import { isNative } from './native';

export type PushState = 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on';

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as any).standalone === true;

function keyBytes(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  const existing = await navigator.serviceWorker.getRegistration();
  return existing || navigator.serviceWorker.register('/sw.js');
}

export async function pushState(): Promise<PushState> {
  if (isNative()) return 'unsupported';
  if (!supported()) return isIos() && !standalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** The browser's subscription for the server's current key (a subscription made for an older key is replaced). */
async function subscription(publicKey: string) {
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const want = keyBytes(publicKey);
  let sub = await reg.pushManager.getSubscription();
  const have = sub?.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
  if (sub && have && (have.length !== want.length || have.some((b, i) => b !== want[i]))) {
    await sub.unsubscribe().catch(() => null);
    sub = null;
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  return sub;
}

export async function enablePush(publicKey: string): Promise<PushState> {
  if (!supported()) return pushState();
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  const sub = await subscription(publicKey);
  await api('/push/subscribe', { body: { subscription: sub.toJSON() } });
  return 'on';
}

/**
 * At every start, when notifications are allowed: tell the server this browser again. The server may have lost it
 * (a new start with an empty database) or have new keys; without this the app would show "on" and nothing arrives.
 */
export async function syncPush(publicKey: string): Promise<void> {
  try {
    if (isNative() || !publicKey || !supported() || Notification.permission !== 'granted') return;
    const sub = await subscription(publicKey);
    await api('/push/subscribe', { body: { subscription: sub.toJSON() } });
  } catch (e) {
    console.warn('[push]', e);
  }
}

export async function disablePush(): Promise<PushState> {
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) {
    await api('/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => null);
    await sub.unsubscribe().catch(() => null);
  }
  return 'off';
}
