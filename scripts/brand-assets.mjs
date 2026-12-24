/**
 * Renders every Hax brand file from `scripts/brand-source.mjs`.
 *
 *   npm run brand:assets
 *
 * Nothing here is hand-drawn: the wordmark, the app icon, the tab icon and the
 * artwork the React shell draws inline are all the same geometry, so the smile
 * cannot drift between the home screen and the sidebar.
 *
 * Outputs
 *   public/brand/hax-wordmark.svg        blue lockup, for light surfaces
 *   public/brand/hax-wordmark-white.svg  white lockup, for the tile / dark UI
 *   public/brand/hax-icon.svg            app icon, rounded square
 *   public/brand/hax-icon-maskable.svg   app icon, full bleed
 *   public/brand/hax-mark.svg            compact tile (`hax` without `pos`)
 *   public/icon.svg                      app icon, the file the browser fetches
 *   public/icon-{192,512,1024}.png       install icons
 *   public/icon-maskable-512.png         the Android launcher crop
 *   public/apple-touch-icon.png          180px, iOS adds its own rounding
 *   public/favicon-32.png                32px tab icon, from the compact tile
 *   docs/brand/hax-wordmark.png          the lockup for the README and slides
 *   docs/brand/hax-brand-sheet.png       lockup + tile + the mark at 96/64/48/32
 *   components/shell/hax-art.ts          the same primitives, typed, for React
 *   hub/src/ui/brand.ts                  the tile for the Hub's own template layer
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import {
  BLUE,
  YELLOW,
  HAX_ART,
  iconPlacement,
  iconSvg,
  lockupSvg,
  markSvg,
  artMarkup,
} from "./brand-source.mjs";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const pub = path.join(root, "public");
const brandDir = path.join(pub, "brand");

await fs.mkdir(brandDir, { recursive: true });

/** Write a text asset and say so, so a failing build is obvious in the log. */
async function write(file, body) {
  await fs.writeFile(file, body, "utf8");
  if (file.startsWith(root)) console.log("  wrote", path.relative(root, file));
}

/** Rasterise an SVG string at an exact pixel size. */
async function png(svg, size, file) {
  await sharp(Buffer.from(svg), { density: 384 })
    .resize(size, size, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png({ compressionLevel: 9 })
    .toFile(path.join(pub, file));
  console.log("  wrote", `public/${file}`);
}

console.log("brand: vector");
await write(path.join(brandDir, "hax-wordmark.svg"), lockupSvg({ tone: "color" }));
await write(path.join(brandDir, "hax-wordmark-white.svg"), lockupSvg({ tone: "white" }));
await write(path.join(brandDir, "hax-icon.svg"), iconSvg({ size: 512 }));
await write(path.join(brandDir, "hax-icon-maskable.svg"), iconSvg({ maskable: true }));
await write(path.join(brandDir, "hax-mark.svg"), markSvg({ size: 512 }));

console.log("brand: raster");
await write(path.join(pub, "icon.svg"), iconSvg({ size: 512 }));
await png(iconSvg({ size: 1024 }), 192, "icon-192.png");
await png(iconSvg({ size: 1024 }), 512, "icon-512.png");
await png(iconSvg({ size: 1024 }), 1024, "icon-1024.png");
await png(iconSvg({ maskable: true }), 512, "icon-maskable-512.png");
await png(iconSvg({ size: 512 }), 180, "apple-touch-icon.png");
await png(markSvg({ size: 256 }), 32, "favicon-32.png");

// A raster copy for the places that cannot take an SVG (GitHub, slide decks).
const docs = path.join(root, "docs", "brand");
await fs.mkdir(docs, { recursive: true });
await sharp(Buffer.from(lockupSvg({ tone: "color", padding: 24 })), { density: 384 })
  .resize({ width: 960 })
  .png({ compressionLevel: 9 })
  .toFile(path.join(docs, "hax-wordmark.png"));
console.log("  wrote docs/brand/hax-wordmark.png");

/**
 * One sheet for the whole identity: the lockup, the app tile, and the compact
 * mark at the sizes a tab, a task switcher and a header actually ask for. It is
 * generated rather than assembled by hand, so it cannot show a retired mark.
 */
const sheetLockup = await sharp(Buffer.from(lockupSvg({ padding: 16 })))
  .resize({ height: 260 })
  .png()
  .toBuffer();
const sheetTile = await sharp(Buffer.from(iconSvg())).resize(220, 220).png().toBuffer();
const smallMarks = [];
let left = 340;
for (const size of [96, 64, 48, 32]) {
  smallMarks.push({
    input: await sharp(Buffer.from(markSvg())).resize(size, size).png().toBuffer(),
    top: 490 - size / 2,
    left,
  });
  left += size + 28;
}
await sharp({ create: { width: 800, height: 680, channels: 3, background: "#FFFFFF" } })
  .composite([
    { input: sheetLockup, top: 70, left: 60 },
    { input: sheetTile, top: 380, left: 60 },
    ...smallMarks,
  ])
  .png({ compressionLevel: 9 })
  .toFile(path.join(docs, "hax-brand-sheet.png"));
console.log("  wrote docs/brand/hax-brand-sheet.png");

/* -------------------------------------------------------------------------- */
/*  The typed primitives the React shell draws                                */
/* -------------------------------------------------------------------------- */

const round = (n) => Math.round(n * 1000) / 1000;
const placement = iconPlacement();

const primitives = HAX_ART.primitives
  .map((p) => {
    const common = `kind: "${p.kind}", width: ${Number(p.width.toFixed(3))}, role: "${p.role}", part: "${p.part}"`;
    const move = p.transform ? `, transform: "${p.transform}"` : "";
    return p.kind === "circle"
      ? `  { ${common}, cx: ${p.cx}, cy: ${p.cy}, r: ${p.r}${move} },`
      : `  { ${common}, d: ${JSON.stringify(p.d)}${move} },`;
  })
  .join("\n");

const module = `/**
 * The Hax mark, as drawing primitives.
 *
 * GENERATED FILE — do not edit. Run \`npm run brand:assets\`, which renders this
 * from \`scripts/brand-source.mjs\`: the same geometry that produces the SVG
 * files in \`public/brand/\` and the PNG icon set, so the mark in the sidebar and
 * the icon on a home screen are the same drawing.
 *
 * Primitive widths are in geometry units (x-height = 100). \`role\` decides the
 * colour: letters take the mark's ink, \`smile\` takes the brand yellow.
 */

export type HaxPrimitive = {
  kind: "path" | "circle";
  width: number;
  role: "letter" | "smile";
  part: "hax" | "pos";
  /** Set on \`pos\`: one transform, one lighter weight, one baseline. */
  transform?: string;
  d?: string;
  cx?: number;
  cy?: number;
  r?: number;
};

/** Edge-to-edge bounds of the whole lockup, in geometry units. */
export const HAX_BOX = { x: ${HAX_ART.box.x}, y: ${HAX_ART.box.y}, w: ${HAX_ART.box.w}, h: ${HAX_ART.box.h} } as const;

/** Where the lockup sits inside the 512 square of the app icon. */
export const HAX_ICON_PLACEMENT = { tx: ${round(placement.tx)}, ty: ${round(placement.ty)}, scale: ${round(placement.scale)} } as const;

export const HAX_BLUE = "${BLUE}";
export const HAX_YELLOW = "${YELLOW}";

export const HAX_PRIMITIVES: readonly HaxPrimitive[] = [
${primitives}
];
`;

await write(path.join(root, "components", "shell", "hax-art.ts"), module);

/* -------------------------------------------------------------------------- */
/*  The Hub's copy of the tile                                                */
/* -------------------------------------------------------------------------- */

/**
 * The Hub is a separate bundle with its own tiny template layer, so it cannot
 * import the React mark. It gets the same tile as a function that returns SVG
 * markup — still generated from the one source, never hand-copied.
 */
const hubTile = iconSvg({ size: 512 })
  .replace("width=\"512\" height=\"512\"", 'width="${size}" height="${size}"')
  .replace("role=\"img\" aria-label=\"hax pos\"", 'role="img" aria-label="Hax"');

const hubModule = `/**
 * The Hax tile, for the Hub's brand marks.
 *
 * GENERATED FILE — do not edit. \`npm run brand:assets\` writes it from
 * \`scripts/brand-source.mjs\`, the same geometry behind the shop's SVG and PNG
 * icon set, so the operator console and the till show one brand.
 */

/** The blue tile at \`size\` pixels, as SVG markup. Wrap in \`raw()\` to render. */
export function brandTile(size = 34): string {
  return \`${hubTile}\`;
}
`;

await write(path.join(root, "hub", "src", "ui", "brand.ts"), hubModule);

console.log("done");
