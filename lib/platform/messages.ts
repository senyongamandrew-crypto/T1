"use client";

/**
 * One translation for the guard's refusal.
 *
 * The write guard is enforced deep inside `lib/db/*`, far from any component,
 * and every caller already has a `catch` that turns an unknown error into a
 * toast description. Without this helper a locked shop would read
 * `platform:suspended` in a red box, which is exactly the kind of leak this
 * codebase refuses to ship.
 */
import { lockMessageKey } from "./access";
import { PlatformLockedError } from "./state";

type Translate = (key: never) => string;

/**
 * Returns the translated sentence for a platform refusal, or `null` when the
 * error is something else (so the caller keeps its own generic handling).
 */
export function platformErrorText(err: unknown, t: Translate): string | null {
  if (!(err instanceof PlatformLockedError)) return null;
  const title = t(
    (err.code === "maintenance" ? "platform.toastMaintenance" : "platform.toastLocked") as never,
  );
  const why = t(lockMessageKey(err.access.lockReason) as never);
  return `${title} ${why}`;
}

/** True when this error is the guard, for callers that branch on it. */
export function isPlatformLocked(err: unknown): err is PlatformLockedError {
  return err instanceof PlatformLockedError;
}
