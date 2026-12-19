// Working time: where the phone is.
//
// The position is read at two moments only — when the worker taps "started" and "finished". While the shift runs the
// phone itself compares its position with the site and tells the server one of three words: at the site, not at the
// site, unknown. The position itself never leaves the phone in between, and outside a shift nothing is read at all.
//
// Inside the iPhone / Android app this keeps working with the screen off (background location, a notification stays
// visible on Android). In a browser it only works while the page is open and the screen is on; the office then sees
// "no signal" for the rest, which is the honest answer.
import { Capacitor, CapacitorHttp, registerPlugin } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import { api } from './api';

export type Pos = { lat: number; lng: number; acc: number; mock?: boolean };
export type GeoProblem = 'denied' | 'off' | 'timeout' | 'unsupported';
export class GeoError extends Error {
  problem: GeoProblem;
  constructor(problem: GeoProblem) {
    super(problem);
    this.problem = problem;
  }
}

type BgLocation = { latitude: number; longitude: number; accuracy: number; simulated?: boolean; time?: number | null };
type BgError = { code?: string; message?: string };
type BgPlugin = {
  addWatcher(
    options: { backgroundMessage?: string; backgroundTitle?: string; requestPermissions?: boolean; stale?: boolean; distanceFilter?: number },
    callback: (location?: BgLocation | null, error?: BgError | null) => void,
  ): Promise<string>;
  removeWatcher(options: { id: string }): Promise<void>;
  openSettings(): Promise<void>;
};
// (the plugin lives in the phone app; an older app without it uses the browser's own location instead)
const Bg = registerPlugin<BgPlugin>('BackgroundGeolocation');
const hasBg = () => Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('BackgroundGeolocation');

/** Can the phone keep checking "still at the site" with the screen off? (Only the installed app can.) */
export const backgroundPossible = () => hasBg();
export const geoPossible = () => hasBg() || (typeof navigator !== 'undefined' && !!navigator.geolocation);

/** Metres between two points. */
export function distance(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}

const fromBg = (l: BgLocation): Pos => ({ lat: l.latitude, lng: l.longitude, acc: Math.round(l.accuracy || 0), mock: !!l.simulated });
const bgProblem = (e: BgError): GeoProblem => (e.code === 'NOT_AUTHORIZED' ? 'denied' : 'off');

/** One position through the app's own location service: waits for a good one, takes the best after `timeout`. */
function nativeFix(timeout: number): Promise<Pos> {
  return new Promise((resolve, reject) => {
    let id: string | null = null;
    let done = false;
    let best: Pos | null = null;
    const finish = (run: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (id) Bg.removeWatcher({ id }).catch(() => null);
      run();
    };
    const timer = setTimeout(() => finish(() => (best ? resolve(best) : reject(new GeoError('timeout')))), timeout);
    Bg.addWatcher({ requestPermissions: true, stale: false, distanceFilter: 0 }, (loc, err) => {
      if (err) return finish(() => reject(new GeoError(bgProblem(err))));
      if (!loc) return;
      const p = fromBg(loc);
      if (!best || p.acc <= best.acc) best = p;
      if (p.acc <= 40) finish(() => resolve(p));
    }).then((wid) => {
      id = wid;
      if (done) Bg.removeWatcher({ id: wid }).catch(() => null);
    }).catch(() => finish(() => reject(new GeoError('unsupported'))));
  });
}

function webFix(timeout: number): Promise<Pos> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new GeoError('unsupported'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0) }),
      (e) => reject(new GeoError(e.code === e.PERMISSION_DENIED ? 'denied' : e.code === e.TIMEOUT ? 'timeout' : 'off')),
      { enableHighAccuracy: true, timeout, maximumAge: 10_000 },
    );
  });
}

let current: { shiftId: number; stop: () => void } | null = null;
// What the running check (below) saw last: the phone's position stays on the phone, in this variable.
let lastSeen: { pos: Pos; at: number } | null = null;
let watchFailing = false;

/**
 * Where the phone is right now (asks for permission the first time). Throws a GeoError when it cannot tell.
 * While a shift's check is running it already knows: a second question to the phone would only wait (a phone lying
 * still often gives no new position for a while).
 */
export async function getPosition(timeout = 15_000): Promise<Pos> {
  const watching = current !== null && !watchFailing && lastSeen !== null;
  if (watching && Date.now() - lastSeen!.at < 90_000) return lastSeen!.pos;
  try {
    return await (hasBg() ? nativeFix(watching ? Math.min(timeout, 6_000) : timeout) : webFix(watching ? Math.min(timeout, 6_000) : timeout));
  } catch (e) {
    // the check is running and has not lost the position: the phone has not moved since its last report
    if (watching && current !== null && !watchFailing) return lastSeen!.pos;
    throw e;
  }
}

/** The phone's settings page of this app (to allow the location after a "no"). Only inside the app. */
export function openLocationSettings() {
  if (hasBg()) Bg.openSettings().catch(() => null);
}

// ───────────── While a shift runs: still at the site? ─────────────

export type Presence = 'inside' | 'outside' | 'unknown';
type Site = { lat: number | null; lng: number | null; radius_m: number } | null;
export type WatchState = { presence: Presence; problem: GeoProblem | null; background: boolean };
type WatchOpts = {
  shiftId: number;
  site: Site;
  /** The shift's own key: the app reports with it while the screen is off. */
  token: string | null;
  pingMinutes: number;
  /** The words of the notification Android shows while the shift runs. */
  title: string;
  message: string;
  onState?: (s: WatchState) => void;
  /** The server says the shift is over (the office ended it, or it was closed by itself). */
  onEnded?: () => void;
};

const OUTSIDE_AFTER_MS = 3 * 60_000; // away for this long before it counts (a jumpy position indoors does not)
const CHECK_EVERY_MS = 15_000; // positions arrive every second; one look every 15 seconds is plenty
const BAD_ACCURACY_M = 150; // a position this vague says nothing about a site

/** What one position says about the site (with the phone's own uncertainty on the worker's side). */
export function presenceOf(site: Site, pos: Pos): Presence {
  if (pos.mock) return 'outside'; // a position made up by an app proves nothing
  if (!site || site.lat === null || site.lng === null) return 'unknown';
  if (pos.acc > BAD_ACCURACY_M) return 'unknown';
  return distance({ lat: site.lat, lng: site.lng }, pos) <= site.radius_m + Math.min(pos.acc, 100) ? 'inside' : 'outside';
}

/** Starts (or keeps) the check for this shift. Calling it again for the same shift changes nothing. */
export function startPresenceWatch(o: WatchOpts) {
  if (current?.shiftId === o.shiftId) return;
  stopPresenceWatch();

  let stopped = false;
  let presence: Presence = 'unknown'; // what the positions say (after the waiting time for "away")
  let told: Presence | null = null; // what the server knows
  let outsideSince = 0;
  let lastCheck = 0;
  let lastPing = 0;
  let lastFix = 0;
  let sending = false;
  let problem: GeoProblem | null = null;
  const background = hasBg();
  const monitor = background ? 'app' : 'web';
  const every = Math.max(1, o.pingMinutes) * 60_000;
  const tell = () => o.onState?.({ presence, problem, background });

  const ping = async (force = false) => {
    if (stopped || sending) return;
    const now = Date.now();
    // No position for a while (location switched off, no reception): the phone says nothing, and the server
    // writes that stretch down as "no signal". Saying "still here" without knowing it would be a guess.
    if (now - lastFix > every + 60_000) return;
    if (!force && presence === told && now - lastPing < every) return;
    sending = true;
    const state = presence;
    const inside = state === 'unknown' ? null : state === 'inside';
    try {
      let open = true;
      if (background && o.token) {
        // the phone's own network layer: the web view's requests are held back once the app is in the background
        const r = await CapacitorHttp.post({
          url: `${window.location.origin}/api/time/ping/${o.token}`,
          headers: { 'content-type': 'application/json', 'x-gt': '1' },
          data: { inside, monitor },
          connectTimeout: 20_000,
          readTimeout: 20_000,
        });
        if (r.status >= 400) throw new Error(String(r.status));
        open = (typeof r.data === 'string' ? JSON.parse(r.data) : r.data)?.open !== false;
      } else {
        open = (await api<{ open: boolean }>('/time/me/ping', { body: { inside, monitor } })).open !== false;
      }
      lastPing = Date.now();
      told = state;
      if (!open) {
        stopPresenceWatch();
        o.onEnded?.();
      }
    } catch {
      /* no network right now: the next look tries again */
    } finally {
      sending = false;
    }
  };

  const onPosition = (pos: Pos) => {
    if (stopped) return;
    const now = Date.now();
    lastSeen = { pos, at: now };
    watchFailing = false;
    if (now - lastCheck < CHECK_EVERY_MS) return;
    lastCheck = now;
    const hadProblem = problem !== null;
    problem = null;
    const noCoords = !o.site || o.site.lat === null || o.site.lng === null;
    const p = presenceOf(o.site, pos);
    // (a site without coordinates cannot be compared: any position shows the phone is on and the location works)
    if (p !== 'unknown' || noCoords) lastFix = now;
    let next = presence;
    if (p === 'inside') {
      outsideSince = 0;
      next = 'inside';
    } else if (p === 'outside') {
      if (!outsideSince) outsideSince = now;
      if (now - outsideSince >= OUTSIDE_AFTER_MS) next = 'outside';
    }
    const changed = next !== presence;
    presence = next;
    if (changed || hadProblem) tell();
    void ping();
  };

  const onProblem = (p: GeoProblem) => {
    if (stopped) return;
    // (a browser's "took too long" only means the phone did not move; anything else means the position is gone)
    if (p !== 'timeout') watchFailing = true;
    if (problem === p) return;
    problem = p;
    tell();
  };

  let stopSource: () => void = () => undefined;
  if (background) {
    let id: string | null = null;
    (async () => {
      // Android 13+: the notification that stays while the shift runs needs the user's yes
      try {
        const perm = await LocalNotifications.checkPermissions();
        if (perm.display !== 'granted') await LocalNotifications.requestPermissions();
      } catch { /* the check runs without it */ }
      if (stopped) return;
      try {
        const wid = await Bg.addWatcher(
          { backgroundTitle: o.title, backgroundMessage: o.message, requestPermissions: true, stale: false, distanceFilter: 0 },
          (loc, err) => {
            if (err) return onProblem(bgProblem(err));
            if (loc) onPosition(fromBg(loc));
          },
        );
        if (stopped) Bg.removeWatcher({ id: wid }).catch(() => null);
        else id = wid;
      } catch {
        onProblem('unsupported');
      }
    })();
    stopSource = () => { if (id) Bg.removeWatcher({ id }).catch(() => null); };
  } else if (typeof navigator !== 'undefined' && navigator.geolocation) {
    const wid = navigator.geolocation.watchPosition(
      (p) => onPosition({ lat: p.coords.latitude, lng: p.coords.longitude, acc: Math.round(p.coords.accuracy || 0) }),
      (e) => { if (e.code !== e.TIMEOUT) onProblem(e.code === e.PERMISSION_DENIED ? 'denied' : 'off'); },
      { enableHighAccuracy: true, maximumAge: 20_000 },
    );
    stopSource = () => navigator.geolocation.clearWatch(wid);
  } else {
    problem = 'unsupported';
  }

  // A sign of life on the clock too: positions may stop coming (no reception in a cellar) while the phone is fine.
  const timer = window.setInterval(() => void ping(), 30_000);
  // back on the screen: say so right away
  const onVisible = () => { if (document.visibilityState === 'visible') void ping(Date.now() - lastPing > 60_000); };
  document.addEventListener('visibilitychange', onVisible);

  current = {
    shiftId: o.shiftId,
    stop: () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      stopSource();
    },
  };
  tell();
}

export function stopPresenceWatch() {
  current?.stop();
  current = null;
  lastSeen = null;
  watchFailing = false;
}
