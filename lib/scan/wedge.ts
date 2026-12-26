/**
 * Keyboard-wedge scanners — the £20 laser gun on the counter.
 *
 * A USB or Bluetooth scanner is a keyboard that types very fast and presses
 * Enter. On a phone-first app the cashier has usually put the phone down and is
 * holding the gun; making them tap a text box first defeats the point. So the
 * till and the stock screen listen on the window, accumulate the characters the
 * gun types, and treat the burst as a barcode when it ends in Enter.
 *
 * The buffer is the part worth testing — a human typing "12" into nothing must
 * not become a barcode, and a pause must break the burst rather than glue two
 * labels together. Pure functions; the React hook and the DOM live elsewhere.
 */

export type WedgeState = {
  /** Characters accumulated since the last flush. */
  buffer: string;
  /** `Date.now()` of the last accepted keystroke. */
  lastAt: number;
};

export const EMPTY_WEDGE: WedgeState = { buffer: "", lastAt: 0 };

export type WedgeOptions = {
  /** Shorter than this is a stray keypress, not a label. EAN-8 is 8 characters. */
  minLength?: number;
  /** A human types slower than this. A gun types a whole label in this window. */
  maxGapMs?: number;
};

const DEFAULTS: Required<WedgeOptions> = {
  minLength: 6,
  maxGapMs: 90,
};

/** What a gun can type. A space means a hand brushed the counter, not a label. */
const LABEL_CHARS = /^[A-Za-z0-9\-._]$/;

/**
 * Feed one key. Returns the barcode when that key was Enter and the burst was
 * long enough to be a label, otherwise `null` — and always the buffer to keep.
 *
 * Keys that are not a single character (Shift, ArrowLeft, F5) are ignored rather
 * than appended: a `Shift` press between two digits would otherwise sit inside
 * the label invisibly.
 */
export function pushWedgeKey(
  state: WedgeState,
  key: string,
  at: number,
  options: WedgeOptions = {},
): { state: WedgeState; code: string | null } {
  const { minLength, maxGapMs } = { ...DEFAULTS, ...options };

  if (key === "Enter") {
    const code = state.buffer.length >= minLength ? state.buffer : null;
    return { state: EMPTY_WEDGE, code };
  }

  if (key === "Escape") return { state: EMPTY_WEDGE, code: null };
  if (key.length !== 1) return { state, code: null };
  if (!LABEL_CHARS.test(key)) return { state: EMPTY_WEDGE, code: null };

  // A pause longer than a gun would ever take means a new burst: the person
  // typed a digit, looked away, and typed another. Never join the two.
  const stale = state.lastAt > 0 && at - state.lastAt > maxGapMs;
  const buffer = stale ? key : state.buffer + key;
  if (buffer.length > 128) return { state: EMPTY_WEDGE, code: null };
  return { state: { buffer, lastAt: at }, code: null };
}

/** Did a burst ever reach label length? Used to decide if Enter means "scan". */
export function looksScanned(state: WedgeState, options: WedgeOptions = {}): boolean {
  const { minLength } = { ...DEFAULTS, ...options };
  return state.buffer.length >= minLength;
}
