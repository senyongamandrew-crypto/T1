/**
 * The Hax mark, as drawing primitives.
 *
 * GENERATED FILE — do not edit. Run `npm run brand:assets`, which renders this
 * from `scripts/brand-source.mjs`: the same geometry that produces the SVG
 * files in `public/brand/` and the PNG icon set, so the mark in the sidebar and
 * the icon on a home screen are the same drawing.
 *
 * Primitive widths are in geometry units (x-height = 100). `role` decides the
 * colour: letters take the mark's ink, `smile` takes the brand yellow.
 */

export type HaxPrimitive = {
  kind: "path" | "circle";
  width: number;
  role: "letter" | "smile";
  part: "hax" | "pos";
  /** Set on `pos`: one transform, one lighter weight, one baseline. */
  transform?: string;
  d?: string;
  cx?: number;
  cy?: number;
  r?: number;
};

/** Edge-to-edge bounds of the whole lockup, in geometry units. */
export const HAX_BOX = { x: -13.5, y: -165.5, w: 296, h: 225 } as const;

/** Where the lockup sits inside the 512 square of the app icon. */
export const HAX_ICON_PLACEMENT = { tx: 116.411, ty: 307.005, scale: 1.038 } as const;

export const HAX_BLUE = "#2CA9E1";
export const HAX_YELLOW = "#F5C518";

export const HAX_PRIMITIVES: readonly HaxPrimitive[] = [
  { kind: "path", width: 27, role: "letter", part: "hax", d: "M0 -138.5 L0 -13.5" },
  { kind: "path", width: 27, role: "letter", part: "hax", d: "M0 -48 C0 -70.5 14 -86.5 28 -86.5 C44 -86.5 54 -68.5 54 -46 L54 -13.5" },
  { kind: "circle", width: 27, role: "letter", part: "hax", cx: 130, cy: -50, r: 36 },
  { kind: "path", width: 27, role: "letter", part: "hax", d: "M166 -86.5 L166 -13.5" },
  { kind: "path", width: 27, role: "letter", part: "hax", d: "M197 -86.5 L265 -13.5" },
  { kind: "path", width: 27, role: "letter", part: "hax", d: "M265 -86.5 L197 -13.5" },
  { kind: "path", width: 21, role: "smile", part: "hax", d: "M38 26 Q104 66 160 14" },
  { kind: "path", width: 21.111, role: "letter", part: "pos", d: "M0 -66 L0 34", transform: "translate(200 40) scale(0.36)" },
  { kind: "path", width: 21.111, role: "letter", part: "pos", d: "M204 -60 C190 -74 166 -70 166 -52 C166 -32 206 -38 206 -14 C206 8 182 10 166 -4", transform: "translate(200 40) scale(0.36)" },
  { kind: "circle", width: 21.111, role: "letter", part: "pos", cx: 36, cy: -33, r: 33, transform: "translate(200 40) scale(0.36)" },
  { kind: "circle", width: 21.111, role: "letter", part: "pos", cx: 116, cy: -33, r: 33, transform: "translate(200 40) scale(0.36)" },
];
