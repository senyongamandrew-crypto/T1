/**
 * The Hax logo, as geometry.
 *
 * One source of truth: `public/brand/*.svg`, the PWA icon set, the inline marks
 * in the shop shell and the Hub's brand tile are all generated from this file,
 * so the smile is the same curve everywhere and a change here reaches every
 * surface.
 *
 * The letters are drawn with round-capped strokes rather than hand-fitted
 * outlines. The mark is monoline with circular terminals, and a stroke-based
 * construction keeps the bowls of `a` and `h` exact at 16px and at 1024px with
 * no drift between the two.
 *
 *   node scripts/brand-assets.mjs     # renders every file
 */

/** The mark, in two colours and the white the tile needs. */
export const BLUE = "#2BA9E1";
export const YELLOW = "#F5CE2E";
export const WHITE = "#FFFFFF";

/* -------------------------------------------------------------------------- */
/*  Geometry                                                                  */
/*                                                                            */
/*  Units: x-height = 100, baseline = y 0, ascender = y -152. Every glyph is   */
/*  built so its *visual* (outer) edge lands on those lines — the stroke is    */
/*  centred on the path, so centre lines sit half a stroke inside.             */
/* -------------------------------------------------------------------------- */

const X = 100;
const ASC = 152;
const STROKE = 27;
const HALF = STROKE / 2;

const LETTER = "letter";
const SMILE = "smile";

/** `h` — a tall stem and a rounded shoulder. */
function glyphH(x) {
  const top = -(ASC - HALF);
  const bottom = -HALF;
  const shoulder = -(X - HALF); // centre line of the arch crown
  const bowl = 54; // centre-line distance between the two stems
  return [
    `M${x} ${top} L${x} ${bottom}`,
    `M${x} -48 C${x} ${shoulder + 16} ${x + 14} ${shoulder} ${x + 28} ${shoulder}` +
      ` C${x + 44} ${shoulder} ${x + bowl} ${shoulder + 18} ${x + bowl} -46 L${x + bowl} ${bottom}`,
  ];
}

/** `a` — a single-storey bowl with a straight right stem. */
function glyphA(x) {
  const r = 36;
  const top = -(X - HALF);
  return {
    circles: [{ cx: x + r, cy: -(X / 2), r }],
    paths: [`M${x + 2 * r} ${top} L${x + 2 * r} ${-HALF}`],
  };
}

/** `x` — two rounded diagonals. */
function glyphX(x) {
  const top = -(X - HALF);
  const bottom = -HALF;
  const w = 68;
  return [
    `M${x} ${top} L${x + w} ${bottom}`,
    `M${x + w} ${top} L${x} ${bottom}`,
  ];
}

/**
 * The smile.
 *
 * A crescent under `ha` that lifts at the right end, sitting below the
 * baseline — the only part of the mark that is not a letter, which is why it
 * reads as a smile and not as an underline.
 */
const SMILE_ARC = { x0: 38, y0: 26, cx: 104, cy: 66, x1: 160, y1: 14, width: 21 };

/** The four letters of `pos`, drawn at x-height 100 and scaled down as a group. */
function glyphPos() {
  return {
    paths: [
      "M0 -66 L0 34",
      "M204 -60 C190 -74 166 -70 166 -52 C166 -32 206 -38 206 -14 C206 8 182 10 166 -4",
    ],
    circles: [
      { cx: 36, cy: -33, r: 33 },
      { cx: 116, cy: -33, r: 33 },
    ],
  };
}

const POS = glyphPos();
const A = glyphA(94);
const H = glyphH(0);
const XX = glyphX(197);

/** `pos` is a group: one transform, one lighter weight, one baseline below `hax`. */
const POS_TRANSFORM = { x: 200, y: 40, scale: 0.36, stroke: 7.6 };

/**
 * Every drawing primitive in the lockup, flat, with a role rather than a colour.
 *
 * Roles are resolved by the renderer: `letter` becomes the wordmark colour and
 * `smile` becomes the yellow. Keeping primitives flat (instead of nesting SVG
 * markup in a string) lets the same list drive both the files written to disk
 * and the React mark in the app shell.
 */
export const HAX_ART = {
  primitives: [
    ...H.map((d) => ({ kind: "path", d, width: STROKE, role: LETTER, part: "hax" })),
    ...A.circles.map((c) => ({ kind: "circle", ...c, width: STROKE, role: LETTER, part: "hax" })),
    ...A.paths.map((d) => ({ kind: "path", d, width: STROKE, role: LETTER, part: "hax" })),
    ...XX.map((d) => ({ kind: "path", d, width: STROKE, role: LETTER, part: "hax" })),
    {
      kind: "path",
      d: `M${SMILE_ARC.x0} ${SMILE_ARC.y0} Q${SMILE_ARC.cx} ${SMILE_ARC.cy} ${SMILE_ARC.x1} ${SMILE_ARC.y1}`,
      width: SMILE_ARC.width,
      role: SMILE,
      part: "hax",
    },
    ...[...POS.paths, ...POS.circles].map((item) => ({
      ...(typeof item === "string" ? { kind: "path", d: item } : { kind: "circle", ...item }),
      width: POS_TRANSFORM.stroke / POS_TRANSFORM.scale,
      role: LETTER,
      part: "pos",
      transform: `translate(${POS_TRANSFORM.x} ${POS_TRANSFORM.y}) scale(${POS_TRANSFORM.scale})`,
    })),
  ],
  /**
   * Edge-to-edge bounds of the lockup, in geometry units.
   *
   * `pos` is tucked inside these bounds, so the same box also frames the
   * compact mark.
   */
  box: { x: -13.5, y: -165.5, w: 296, h: 225 },
};

/** Resolve the roles to colours and emit the primitives as SVG markup. */
export function artMarkup({ letter, smile = YELLOW, part }) {
  return HAX_ART.primitives
    .filter((p) => !part || p.part === part)
    .map((p) => {
      const stroke = p.role === SMILE ? smile : letter;
      const common = `fill="none" stroke="${stroke}" stroke-width="${round(p.width)}"` +
        ` stroke-linecap="round" stroke-linejoin="round"`;
      const transform = p.transform ? ` transform="${p.transform}"` : "";
      if (p.kind === "circle") {
        return `<circle cx="${round(p.cx)}" cy="${round(p.cy)}" r="${round(p.r)}" ${common}${transform} />`;
      }
      return `<path d="${p.d}" ${common}${transform} />`;
    })
    .join("\n    ");
}

function round(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

/**
 * The horizontal lockup: blue letters on white, or white letters for the tile
 * and any dark surface.
 */
export function lockupSvg({ tone = "color", padding = 12 } = {}) {
  const letter = tone === "white" ? WHITE : BLUE;
  const { x, y, w, h } = HAX_ART.box;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(x - padding)} ${round(y - padding)} ${round(w + padding * 2)} ${round(h + padding * 2)}" role="img" aria-label="hax pos">
  <title>hax pos</title>
  <g>
    ${artMarkup({ letter })}
  </g>
</svg>`;
}

/**
 * The app icon: the lockup in white on a blue tile.
 *
 * `maskable` fills the square and shrinks the art into the safe circle that
 * Android crops to; the plain icon keeps the rounded-square silhouette that a
 * dock, a home screen and a task switcher all draw.
 */
const ICON_FILL = 0.6;
const ICON_MASKABLE_FILL = 0.5;
/** Optical lift: the smile adds weight below the baseline, so the art sits high. */
const ICON_LIFT = 4;

/**
 * Where the lockup sits inside the 512 square of the app icon.
 *
 * Shared, not re-derived: the React mark in the shell and the PNG the phone
 * installs are placed by these three numbers, so they cannot disagree.
 */
export function iconPlacement({ maskable = false } = {}) {
  const { x, y, w, h } = HAX_ART.box;
  const scale = ((maskable ? ICON_MASKABLE_FILL : ICON_FILL) * 512) / w;
  return {
    scale,
    tx: (512 - w * scale) / 2 - x * scale,
    ty: (512 - h * scale) / 2 - y * scale - ICON_LIFT,
  };
}

/**
 * The app icon: the lockup in white on a blue tile.
 *
 * `maskable` fills the square and shrinks the art into the safe circle that
 * Android crops to; the plain icon keeps the rounded-square silhouette that a
 * dock, a home screen and a task switcher all draw.
 */
export function iconSvg({ size = 512, maskable = false, radius = 112 } = {}) {
  const { scale, tx, ty } = iconPlacement({ maskable });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}" role="img" aria-label="hax pos">
  <title>hax pos</title>
  <rect width="512" height="512"${maskable ? "" : ` rx="${radius}"`} fill="${BLUE}" />
  <g transform="translate(${round(tx)} ${round(ty)}) scale(${round(scale)})">
    ${artMarkup({ letter: WHITE })}
  </g>
</svg>`;
}

/* -------------------------------------------------------------------------- */
/*  Small sizes                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The compact mark: `hax` and the smile, without `pos`.
 *
 * At 16–48px `pos` collapses into a smudge and drags the whole lockup down with
 * it. Dropping it gives the tab icon and the small square marks a silhouette
 * that still reads: a blue tile, three white letters, a yellow smile.
 */
export function markSvg({ size = 512, maskable = false, radius = 112 } = {}) {
  const { x, y, w, h } = HAX_ART.box;
  const scale = ((maskable ? 0.62 : 0.8) * 512) / w;
  const tx = 512 / 2 - (x + w / 2) * scale;
  const ty = 512 / 2 - (y + h / 2) * scale - 6;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="${size}" height="${size}" role="img" aria-label="hax">
  <title>hax</title>
  <rect width="512" height="512"${maskable ? "" : ` rx="${radius}"`} fill="${BLUE}" />
  <g transform="translate(${round(tx)} ${round(ty)}) scale(${round(scale)})">
    ${artMarkup({ letter: WHITE, part: "hax" })}
  </g>
</svg>`;
}
