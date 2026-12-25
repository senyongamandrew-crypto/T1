/**
 * The shop's logo: from a phone photo to a small square data URL.
 *
 * A counter phone takes 3–6 MB pictures, and the logo is drawn in the header,
 * on every receipt and in the business switcher. Storing the original would
 * bloat the business row, the audit trail and every sync payload that carries
 * it — so the file is cropped to a square, drawn at 256 px and re-encoded as
 * JPEG before it ever reaches IndexedDB.
 *
 * Two rules this file exists to keep:
 *
 *   1. **Nothing is uploaded.** The picture never leaves the device at pick
 *      time; the resized data URL is what `businesses.logo_url` stores, which is
 *      the same row the offline app already syncs. Picking a logo on a phone
 *      with no signal works.
 *   2. **The visitor's file is checked, not trusted.** Type and size are
 *      validated before any decode, so a 40 MB video renamed `.png` costs
 *      nothing but a toast.
 *
 * The canvas work needs a browser; `logoProblemOf()` is pure and is what the
 * tests pin.
 */

/** The symbols the picker offers when the shop has no picture yet. */
export const LOGO_EMOJI_CHOICES = ["🏪", "💊", "🔨", "👗", "📦", "🌱", "🍲", "🛠️", "🧵", "🥤"];

/** Stored side length, in pixels. 256 covers the 44 px header on a 3× screen. */
export const LOGO_TARGET_PX = 256;

/**
 * How large the *source* may be. A modern phone photo is 3–6 MB, so a 200 KB
 * ceiling (the old rule) rejected almost every camera shot; the file is
 * downscaled anyway, so the only reason to refuse is a size we cannot decode
 * comfortably on a 1 GB device.
 */
export const MAX_LOGO_SOURCE_BYTES = 8 * 1024 * 1024;

/** JPEG quality after the crop. 0.82 is indistinguishable at 256 px. */
export const LOGO_QUALITY = 0.82;

export type LogoProblem = "type" | "size" | "read";

/** A refusal the UI can translate — never a raw English sentence. */
export class LogoError extends Error {
  readonly code: LogoProblem;
  constructor(code: LogoProblem) {
    super(`logo: ${code}`);
    this.name = "LogoError";
    this.code = code;
  }
}

/**
 * Why this file cannot be a logo, or `null` when it can.
 *
 * Pure on purpose: no `File`, no DOM — just the two fields the browser gives us.
 */
export function logoProblemOf(file: { type: string; size: number }): "type" | "size" | null {
  if (!file.type.startsWith("image/")) return "type";
  if (file.size <= 0 || file.size > MAX_LOGO_SOURCE_BYTES) return "size";
  return null;
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new LogoError("read"));
    };
    image.src = url;
  });
}

/**
 * Read a picked file and return a square JPEG data URL, ready to store.
 *
 * The centre square is cropped (not squashed): a wide shopfront photo keeps its
 * middle instead of turning into a letterbox, and `object-cover` in the shell
 * does the rest at render time.
 */
export async function logoFromFile(file: File): Promise<string> {
  const problem = logoProblemOf(file);
  if (problem) throw new LogoError(problem);

  const image = await loadImage(file);
  const side = Math.min(image.naturalWidth, image.naturalHeight);
  if (side <= 0) throw new LogoError("read");

  const canvas = document.createElement("canvas");
  canvas.width = LOGO_TARGET_PX;
  canvas.height = LOGO_TARGET_PX;
  const context = canvas.getContext("2d");
  if (!context) throw new LogoError("read");

  // A transparent PNG would encode as black in JPEG; white matches the card the
  // logo sits in, so a cut-out mark still reads.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, LOGO_TARGET_PX, LOGO_TARGET_PX);
  context.drawImage(
    image,
    (image.naturalWidth - side) / 2,
    (image.naturalHeight - side) / 2,
    side,
    side,
    0,
    0,
    LOGO_TARGET_PX,
    LOGO_TARGET_PX,
  );

  return canvas.toDataURL("image/jpeg", LOGO_QUALITY);
}

/** The toast text for a refusal, as a translation key the packs already hold. */
export function logoProblemKey(code: LogoProblem): "err.logoTooBig" | "err.logoNotImage" {
  return code === "type" ? "err.logoNotImage" : "err.logoTooBig";
}
