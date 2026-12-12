// Service worker: makes the app installable and shows reminder notifications (web push).
// No caching of data — everything always comes fresh from the server so nothing gets lost or stale.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { title: event.data && event.data.text() }; }
  const title = data.title || 'NIVO SMART';
  event.waitUntil((async () => {
    // The app is open and seen: it rings itself with the chosen ringtone and shows the alarm card (no second ring
    // from the system). Otherwise the notification with the phone's own sound.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const seen = windows.filter((c) => c.visibilityState === 'visible');
    if (seen.length) {
      for (const c of seen) c.postMessage({ type: 'nv-alarm', title, body: data.body || '', url: data.url || '/reminders', tag: data.tag || '' });
      return;
    }
    await self.registration.showNotification(title, {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/badge-96.png', // Android shows only its shape, in white
      tag: data.tag || undefined,
      renotify: !!data.tag,
      requireInteraction: true, // stays on the screen until it is tapped or closed
      vibrate: [400, 150, 400, 150, 800],
      data: { url: data.url || '/reminders' },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/reminders';
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) {
      if ('focus' in c) {
        await c.focus();
        if ('navigate' in c) return c.navigate(url);
        return undefined;
      }
    }
    return self.clients.openWindow(url);
  })());
});

// The browser renewed its subscription by itself: sign up the new one (the app also does this at every start)
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil((async () => {
    const key = event.oldSubscription && event.oldSubscription.options && event.oldSubscription.options.applicationServerKey;
    if (!key) return;
    const sub = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await fetch('/api/push/subscribe', {
      method: 'POST', credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-gt': '1' },
      body: JSON.stringify({ subscription: sub.toJSON() }),
    });
  })().catch(() => {}));
});
