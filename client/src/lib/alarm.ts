// Alarms inside the web app: while it is open, a reminder that comes due rings with the chosen ringtone and shows a
// big card (AlarmOverlay), with or without the server's push. In the background the browser shows the push
// notification with the phone's own sound (browsers do not let a web page choose that sound).
// The ringtones are made right here with Web Audio: no sound files, nothing to download.
import { api } from './api';
import { isNative } from './native';
import type { UpcomingItem } from './types';

export type RingtoneId = 'classic' | 'bell' | 'digital' | 'chime' | 'pulse' | 'none';
export const RINGTONES: RingtoneId[] = ['classic', 'bell', 'digital', 'chime', 'pulse', 'none'];
const KEY = 'nv-ringtone';

export function ringtone(): RingtoneId {
  try {
    const v = localStorage.getItem(KEY) as RingtoneId | null;
    return v && RINGTONES.includes(v) ? v : 'classic';
  } catch {
    return 'classic';
  }
}
export function setRingtone(id: RingtoneId) {
  try { localStorage.setItem(KEY, id); } catch { /* private mode: only for this visit */ }
}

// ───────────── sound ─────────────

let ctx: AudioContext | null = null;
function audio(): AudioContext | null {
  if (ctx) return ctx;
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  return ctx;
}
/** Browsers play sound only after the person touched the page once: wake the audio up on the first touch. */
export function unlockAudio() {
  const c = audio();
  if (!c) return;
  if (c.state !== 'running') c.resume().catch(() => null);
  // a tiny silent sound, for Safari
  const b = c.createBuffer(1, 1, 22050);
  const s = c.createBufferSource();
  s.buffer = b;
  s.connect(c.destination);
  s.start(0);
}
export const audioReady = () => !!ctx && ctx.state === 'running';

/** One note: frequency, start, length, wave, loudness (soft start and end, no clicks). */
function note(c: AudioContext, out: AudioNode, f: number, t: number, len: number, type: OscillatorType = 'sine', vol = 0.5, decay = false) {
  const o = c.createOscillator();
  const g = c.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.012);
  if (decay) g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  else {
    g.gain.setValueAtTime(vol, t + Math.max(0.013, len - 0.03));
    g.gain.exponentialRampToValueAtTime(0.0001, t + len);
  }
  o.connect(g).connect(out);
  o.start(t);
  o.stop(t + len + 0.02);
}

/** One round of a ringtone, starting at t; returns how long the round is (with its pause). */
function round(id: RingtoneId, c: AudioContext, out: AudioNode, t: number): number {
  switch (id) {
    case 'classic': {
      // the old phone's trill: two tones switching fast, twice
      for (let r = 0; r < 2; r++) {
        for (let i = 0; i < 20; i++) note(c, out, i % 2 ? 1250 : 1560, t + r * 1.2 + i * 0.04, 0.04, 'triangle', 0.22);
      }
      return 2.6;
    }
    case 'bell': {
      for (const s of [0, 0.9]) {
        note(c, out, 880, t + s, 1.6, 'sine', 0.5, true);
        note(c, out, 880 * 2.76, t + s, 0.9, 'sine', 0.16, true);
        note(c, out, 880 * 5.4, t + s, 0.45, 'sine', 0.07, true);
      }
      return 2.6;
    }
    case 'digital':
      for (let i = 0; i < 4; i++) note(c, out, 2100, t + i * 0.2, 0.1, 'square', 0.12);
      return 1.5;
    case 'chime':
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => note(c, out, f, t + i * 0.2, 0.9, 'sine', 0.38, true));
      return 2.2;
    case 'pulse':
      note(c, out, 520, t, 0.35, 'triangle', 0.4);
      note(c, out, 520, t + 0.5, 0.35, 'triangle', 0.4);
      return 1.8;
    default:
      return 1;
  }
}

/** Plays a ringtone (again and again while `loop`, at most a minute); returns a function that stops it. */
export function playRingtone(id: RingtoneId = ringtone(), loop = false): () => void {
  const c = audio();
  if (!c || id === 'none') return () => {};
  if (c.state !== 'running') c.resume().catch(() => null);
  const out = c.createGain();
  out.gain.value = 0.9;
  out.connect(c.destination);
  let stopped = false;
  let next = c.currentTime + 0.05;
  const until = next + (loop ? 60 : 0.01);
  let timer = 0;
  const plan = () => {
    if (stopped) return;
    while (next < c.currentTime + 1.5 && next <= until) next += round(id, c, out, next);
    if (loop && next <= until) timer = window.setTimeout(plan, 500);
  };
  plan();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    try {
      out.gain.cancelScheduledValues(c.currentTime);
      out.gain.setValueAtTime(out.gain.value, c.currentTime);
      out.gain.exponentialRampToValueAtTime(0.0001, c.currentTime + 0.08);
      window.setTimeout(() => out.disconnect(), 150);
    } catch { /* already gone */ }
  };
}

// ───────────── alarms while the app is open ─────────────

export interface Alarm { key: string; title: string; body?: string; url?: string }
type Listener = (a: Alarm) => void;
const listeners = new Set<Listener>();
export function onAlarm(fn: Listener) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

const FIRED = 'nv-fired';
/** Each reminder rings once on this device (push and the app's own timer may both bring it). */
function firstTime(key: string) {
  try {
    const now = Date.now();
    const seen: Record<string, number> = JSON.parse(localStorage.getItem(FIRED) || '{}');
    for (const k of Object.keys(seen)) if (now - seen[k] > 3 * 86400_000) delete seen[k];
    if (seen[key]) return false;
    seen[key] = now;
    localStorage.setItem(FIRED, JSON.stringify(seen));
    return true;
  } catch {
    return true;
  }
}

export function fireAlarm(a: Alarm, force = false) {
  if (!a?.key || (!force && !firstTime(a.key))) return;
  listeners.forEach((fn) => fn(a));
}

let timers: number[] = [];
let started = false;

/** Sets this tab's own timers for the next day's reminders (works even while the server sleeps). */
export async function planLocalAlarms() {
  if (isNative()) return; // the phone apps have real alarms
  try {
    const items = await api<UpcomingItem[]>('/reminders/upcoming?days=2&alarms=1');
    timers.forEach((t) => window.clearTimeout(t));
    timers = [];
    const now = Date.now();
    for (const i of items) {
      const at = Date.parse(i.notifyAt);
      // due in the last minute (the page just opened) or within the next 36 hours
      if (!(at > now - 60_000) || at - now > 36 * 3600_000) continue;
      timers.push(window.setTimeout(() => fireAlarm({ key: i.key, title: i.title, body: i.body, url: i.url }), Math.max(0, at - now)));
    }
  } catch { /* offline: try again later */ }
}

/** Snooze: the same alarm again in a few minutes (while the app stays open). */
export function snooze(a: Alarm, minutes = 10) {
  timers.push(window.setTimeout(() => fireAlarm({ ...a, key: `${a.key}#${Date.now()}` }, true), minutes * 60_000));
}

/** Once after login: first touch wakes the audio, push messages ring here too, timers follow the reminders. */
export function startWebAlarms() {
  if (started || isNative()) return;
  started = true;
  const wake = () => unlockAudio();
  window.addEventListener('pointerdown', wake, { once: true, capture: true });
  window.addEventListener('keydown', wake, { once: true, capture: true });
  navigator.serviceWorker?.addEventListener('message', (e: MessageEvent) => {
    const d = e.data;
    if (d && d.type === 'nv-alarm') fireAlarm({ key: d.tag || d.key || `${d.title}|${Date.now()}`, title: d.title, body: d.body, url: d.url });
  });
  planLocalAlarms();
  window.setInterval(planLocalAlarms, 10 * 60_000);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') planLocalAlarms(); });
}

export function stopWebAlarms() {
  timers.forEach((t) => window.clearTimeout(t));
  timers = [];
}
