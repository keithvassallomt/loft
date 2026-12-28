import type { OverrideNotice } from './override';
import { LONGEST_RING_MS } from '../../shared/ringing';

/**
 * Which of a service's notifications are incoming calls, and when each of them stops ringing.
 *
 * No service tells the page's notification apart as a call, and closing it doesn't mean that the
 * ringing is over: Messenger closes its own after 8 seconds, WhatsApp as soon as its page is
 * looked at, Slack and Talk not at all. The ringtone does stop at the right moment, so that is
 * what decides. Recorded on real calls on 2026-12-28, except Telegram (from its public code):
 *
 *   WhatsApp    `requireInteraction`; the ringtone loops
 *   Slack       a tag of `huddle_...`; the ringtone is 15 seconds long and plays once
 *   Telegram    a tag of `call_...`; the ringtone loops
 *   Messenger   nothing to tell it by; the ringtone loops, from up to 0.5s before the notification
 *   Element     nothing to tell it by; the ringtone loops, from up to 0.3s after it
 *   Talk        see talkCalls.ts: its ringtone plays for 5 seconds, however long the call rings
 */
const IS_CALL: Record<string, (n: OverrideNotice) => boolean> = {
  whatsapp: (n) => n.requireInteraction === true,
  slack: (n) => n.tag.startsWith('huddle_'),
  telegram: (n) => n.tag.startsWith('call_'),
};
/** Told apart by the ringtone alone. Not all services, since an outgoing call can loop one too. */
const BY_RINGTONE: readonly string[] = ['messenger', 'element'];

/** The furthest apart that a notification and its ringtone may start. */
export const PAIR_MS = 3_000;
/** A ringtone that starts again this soon was only between two rounds. */
export const BREAK_MS = 700;
/** For a call without a ringtone, which a service can have switched off. */
export const SILENT_MS = 45_000;

export interface CallTrackerDeps {
  started(n: OverrideNotice): void;
  ended(n: OverrideNotice): void;
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export interface CallTracker {
  /** The page posted a notification. True when it is known to be a call, which `started` has then had. */
  notice(n: OverrideNotice): boolean;
  /** The page closed a notification. */
  closed(notifyId: number): void;
  /** A ringtone started. Returns what to call when it stops, or when it `failed` to play at all. */
  ringtone(): (failed?: boolean) => void;
  /** This is a call, and the caller says when it ends. */
  begin(n: OverrideNotice, limitMs: number): void;
  finish(n: OverrideNotice): void;
  isRinging(n: OverrideNotice): boolean;
  /** Is it a call, or was it one? */
  isCall(n: OverrideNotice): boolean;
}

interface Ringtone { at: number; playing: boolean }

export function createCallTracker(kind: string, deps: CallTrackerDeps): CallTracker {
  /** One at a time: a service that rings for a second caller announces that one instead. */
  let call: { n: OverrideNotice; at: number; ringtone?: Ringtone; limit: unknown } | undefined;
  let lastCall: OverrideNotice | undefined;
  /** The last notification that could still turn out to be a call. */
  let maybe: { n: OverrideNotice; at: number } | undefined;
  let last: Ringtone | undefined;

  const finish = (n: OverrideNotice): void => {
    if (call?.n !== n) return;
    deps.clearTimer(call.limit);
    call = undefined;
    deps.ended(n);
  };

  const begin = (n: OverrideNotice, limitMs: number, ringtone?: Ringtone): void => {
    if (call) finish(call.n);
    call = { n, at: deps.now(), ringtone, limit: deps.setTimer(() => finish(n), limitMs) };
    lastCall = n;
    maybe = undefined;
    deps.started(n);
  };

  return {
    begin: (n, limitMs) => begin(n, limitMs),
    finish,
    isRinging: (n) => call?.n === n,
    isCall: (n) => lastCall === n,

    notice(n) {
      const ringtone = last?.playing ? last : undefined;
      if (IS_CALL[kind]?.(n)) {
        begin(n, ringtone ? LONGEST_RING_MS : SILENT_MS, ringtone);
        return true;
      }
      if (!BY_RINGTONE.includes(kind)) return false;
      // One notification per ringtone: a message that arrives while it rings is only a message.
      if (ringtone && !call && deps.now() - ringtone.at < PAIR_MS) {
        begin(n, LONGEST_RING_MS, ringtone);
        return true;
      }
      maybe = { n, at: deps.now() };
      return false;
    },

    closed(notifyId) {
      if (call && call.n.notifyId === notifyId && !call.ringtone) finish(call.n);
    },

    ringtone() {
      const now = deps.now();
      const ringtone: Ringtone = last = { at: now, playing: true };
      if (call) {
        const wanted = call.ringtone ? !call.ringtone.playing : now - call.at < PAIR_MS;
        if (wanted) {
          const { n } = call;
          deps.clearTimer(call.limit);
          call.ringtone = ringtone;
          call.limit = deps.setTimer(() => finish(n), LONGEST_RING_MS);
        }
      } else if (maybe && now - maybe.at < PAIR_MS) {
        begin(maybe.n, LONGEST_RING_MS, ringtone);
      }
      return (failed = false) => {
        ringtone.playing = false;
        const rang = call;
        if (rang?.ringtone !== ringtone) return;
        if (failed) {
          // It still rings, only without a sound.
          deps.clearTimer(rang.limit);
          rang.ringtone = undefined;
          rang.limit = deps.setTimer(() => finish(rang.n), SILENT_MS);
          return;
        }
        deps.setTimer(() => { if (rang.ringtone === ringtone) finish(rang.n); }, BREAK_MS);
      };
    },
  };
}
