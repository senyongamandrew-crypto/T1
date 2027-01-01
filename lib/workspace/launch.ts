"use client";

/**
 * "Which business am I opening?" — asked once per tab, never twice.
 *
 * A login can hold several shops (a supermarket, a bar, a boutique) and the app
 * must not guess between them on startup. The rule is three-way:
 *
 *   · **no business** → the setup wizard;
 *   · **exactly one** → straight in, no extra tap for a single-shop owner;
 *   · **two or more** → the chooser, once.
 *
 * The flag below is what stops the chooser from re-appearing on every reload of
 * the same tab (and on every route change, which is the bug a naive "always
 * redirect when there are two businesses" implementation has: it would bounce a
 * user out of Settings mid-edit). It is `sessionStorage`, so a fresh launch of
 * the app asks again — which is the point of a launch screen.
 */

/** Set the moment a person has chosen a shop in this tab. */
export const LAUNCH_CHOICE_KEY = "hax_workspace_chosen";

/** Has this tab already opened a business? Never true during SSR. */
export function launchChoiceMade(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.sessionStorage.getItem(LAUNCH_CHOICE_KEY) === "1";
  } catch {
    // A browser with storage disabled is treated as "not chosen yet", so the
    // chooser still appears rather than a silent guess at the first business.
    return false;
  }
}

/** Remember the choice for this tab. Called on a card tap and on any switch. */
export function markLaunchChoice(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(LAUNCH_CHOICE_KEY, "1");
  } catch {
    /* storage disabled: the app still works, it just asks again next time */
  }
}

/** Forget it — the next launch asks which shop to open. */
export function clearLaunchChoice(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(LAUNCH_CHOICE_KEY);
  } catch {
    /* nothing stored, nothing to forget */
  }
}

/**
 * Does this session need the chooser before the workspace opens?
 *
 * Pure so the shell, a test and (one day) the PWA shortcut can all agree.
 */
export function needsBusinessChoice(input: {
  ready: boolean;
  businessCount: number;
  chosen: boolean;
}): boolean {
  return input.ready && input.businessCount > 1 && !input.chosen;
}
