/**
 * Timed sessions — the clock a cyber café is paid by.
 *
 * The one rule that matters: **the elapsed time is derived, never stored.** A
 * running session knows only three facts — when it started, when it was paused,
 * and how many seconds earlier pauses took. Everything else is arithmetic done
 * at render time, so a phone that dies, a browser that is closed or a power cut
 * cannot leave a session with a wrong total: the same three facts recompute the
 * same minutes when the app comes back.
 *
 * Closing is a separate, human act: `stopSession` freezes `total_ugx` on the row,
 * and the money is only recognised when the till bills it (`PAID`).
 */
import type { TimedSession } from "@/types/domain";
import { roundUpTo } from "./pricing";

export const SESSION_LIMITS = {
  /** Nobody sits at a machine for two days — a session that old was forgotten. */
  maxSessionHours: 48,
  /** A pause longer than this is a closed session, not a pause. */
  maxPauseHours: 24,
  maxRatePerMinuteUgx: 500_000,
  maxMinChargeUgx: 5_000_000,
  maxStationLength: 24,
  maxNameLength: 40,
} as const;

type SessionClock = Pick<
  TimedSession,
  "started_at" | "paused_at" | "total_paused_sec" | "status" | "stopped_at"
>;

/**
 * Seconds this session has actually run, as of `nowIso`.
 *
 * A paused session stops accruing at `paused_at`; a stopped one stops at
 * `stopped_at`; a running one accrues to the current moment. Never negative, and
 * never longer than the cap — a forgotten tab must not bill a week.
 */
export function elapsedSeconds(session: SessionClock, nowIso: string): number {
  const start = new Date(session.started_at).getTime();
  if (!Number.isFinite(start)) return 0;
  const end = session.stopped_at
    ? new Date(session.stopped_at).getTime()
    : session.status === "PAUSED" && session.paused_at
      ? new Date(session.paused_at).getTime()
      : new Date(nowIso).getTime();
  const paused = Math.max(0, Math.round(session.total_paused_sec));
  const raw = Math.floor((end - start) / 1000) - paused;
  const capped = Math.max(0, Math.min(raw, SESSION_LIMITS.maxSessionHours * 3600));
  return Number.isFinite(capped) ? capped : 0;
}

/** Minutes billed: every started minute is a minute (61 s = 2 minutes). */
export function billableMinutes(seconds: number): number {
  return Math.max(1, Math.ceil(Math.max(0, seconds) / 60));
}

/**
 * What a session costs right now (or at stop).
 *
 * The floor and the rounding step are the service's, frozen onto the session
 * when it started: a price list edited mid-hour must not change what this
 * customer was told when they sat down.
 */
export function sessionCharge(
  session: Pick<
    TimedSession,
    "started_at" | "paused_at" | "total_paused_sec" | "status" | "stopped_at" | "rate_per_minute_ugx" | "min_charge_ugx" | "rounding_step"
  >,
  nowIso: string,
): { seconds: number; minutes: number; chargeUgx: number } {
  const seconds = elapsedSeconds(session, nowIso);
  const minutes = billableMinutes(seconds);
  const rate = Math.max(0, Math.round(session.rate_per_minute_ugx));
  const gross = rate * minutes;
  const floor = Math.max(0, Math.round(session.min_charge_ugx));
  const total = roundUpTo(Math.max(gross, floor), session.rounding_step || 1);
  return { seconds, minutes, chargeUgx: total };
}

/** "01:23:45" — the board's clock, zero-padded so it does not jitter. */
export function formatElapsed(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${two(h)}:${two(m)}:${two(s)}` : `${two(m)}:${two(s)}`;
}

/** A session still on a machine (running or paused) — the live board's rows. */
export function isLive(session: Pick<TimedSession, "status">): boolean {
  return session.status === "RUNNING" || session.status === "PAUSED";
}

/** Stopped but not yet billed — the till's "attach to a bill" list. */
export function isWaitingForBill(session: Pick<TimedSession, "status">): boolean {
  return session.status === "STOPPED_UNPAID";
}

/** A station name the shop can shout across the room. */
export function cleanStationName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 1) throw new Error("Name the station — \"PC 3\", \"Console 1\".");
  if (name.length > SESSION_LIMITS.maxStationLength) throw new Error("That station name is too long for the board.");
  return name;
}

/** Why a session cannot be started, or null when it can. */
export function startProblem(args: {
  stationName: string;
  ratePerMinuteUgx: number;
  liveStations: readonly string[];
}): string | null {
  const name = args.stationName.trim();
  if (name.length < 1) return "Name the station — \"PC 3\", \"Console 1\".";
  if (name.length > SESSION_LIMITS.maxStationLength) return "That station name is too long for the board.";
  if (!(Math.round(args.ratePerMinuteUgx) > 0)) return "A minute needs a price.";
  if (Math.round(args.ratePerMinuteUgx) > SESSION_LIMITS.maxRatePerMinuteUgx) {
    return "That minute rate is not a price — check the zeros.";
  }
  const taken = args.liveStations.some((station) => station.toLowerCase() === name.toLowerCase());
  if (taken) return `${name} already has someone on it — pause or stop that session first.`;
  return null;
}

/** Why a session cannot be billed, or null when it can. */
export function billProblem(session: Pick<TimedSession, "status" | "total_ugx">): string | null {
  if (session.status === "PAID") return "That session is already on a bill.";
  if (session.status === "RUNNING" || session.status === "PAUSED") {
    return "Stop the session before it goes on a bill.";
  }
  if (Math.round(session.total_ugx) <= 0) return "That session stopped with nothing to charge.";
  return null;
}
