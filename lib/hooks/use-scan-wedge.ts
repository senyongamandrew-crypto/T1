"use client";

/**
 * USB / Bluetooth laser scanners on the till and the stock screen.
 *
 * A wedge scanner is a keyboard: it types the label and presses Enter. The
 * cashier is holding the gun, not the phone, so the app listens on the window
 * and never asks them to tap a text box first. Two guards keep a human from
 * being mistaken for a gun:
 *
 *   1. a keystroke that arrives more than `maxGapMs` after the previous one
 *      starts a new burst (`lib/scan/wedge.ts`), and
 *   2. nothing at all is captured while a text field has focus — typing a search
 *      query must not ring up a product.
 */

import * as React from "react";
import { EMPTY_WEDGE, pushWedgeKey, type WedgeState } from "@/lib/scan/wedge";

const EDITABLE = new Set(["INPUT", "TEXTAREA", "SELECT"]);

function typingInAField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (EDITABLE.has(target.tagName)) return true;
  if (target.isContentEditable) return true;
  // A dialog with a form in it is someone entering data by hand.
  return target.closest("[data-scan-ignore]") !== null;
}

export type ScanWedgeOptions = {
  /** Turn the listener off (another modal is open, nobody is signed in). */
  enabled?: boolean;
  minLength?: number;
  maxGapMs?: number;
};

/**
 * Calls `onCode` with the label a gun typed. Returns nothing: the listener is
 * global and stateless outside this component.
 */
export function useScanWedge(onCode: (code: string) => void, options: ScanWedgeOptions = {}) {
  const { enabled = true, minLength = 6, maxGapMs = 90 } = options;
  const handler = React.useRef(onCode);
  handler.current = onCode;

  React.useEffect(() => {
    if (!enabled || typeof window === "undefined") return;
    let state: WedgeState = EMPTY_WEDGE;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (typingInAField(event.target)) {
        state = EMPTY_WEDGE;
        return;
      }
      // The scanner's own dialog handles its keys; the till's cart should not
      // also swallow them.
      if (document.querySelector("[data-scan-overlay='open']")) return;

      const next = pushWedgeKey(state, event.key, Date.now(), { minLength, maxGapMs });
      state = next.state;
      if (next.code) {
        event.preventDefault();
        handler.current(next.code);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled, minLength, maxGapMs]);
}
