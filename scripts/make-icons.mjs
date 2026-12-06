/**
 * Renders the Hax app icons from one inline SVG.
 * Run: node scripts/make-icons.mjs
 */
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import path from "node:path";

const dir = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(dir, "..", "public");

const GOLD = "#F5B41E";
const INK = "#0E1317";

// Full-bleed gold tile + ink "H" + brand notch. Safe inside a 20% maskable crop.
const svg = (size) => `
<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${GOLD}"/>
  <g fill="${INK}">
    <rect x="132" y="112" width="72" height="288" rx="10"/>
    <rect x="308" y="112" width="72" height="288" rx="10"/>
    <rect x="196" y="222" width="120" height="68" rx="8"/>
  </g>
</svg>`;

const targets = [
  { name: "icon-192.png", src: 512, size: 192 },
  { name: "icon-512.png", src: 512, size: 512 },
  { name: "icon-1024.png", src: 512, size: 1024 },
  { name: "apple-touch-icon.png", src: 512, size: 180 },
  { name: "favicon-32.png", src: 512, size: 32 },
];

for (const t of targets) {
  await sharp(Buffer.from(svg(t.src)))
    .resize(t.size, t.size)
    .png({ compressionLevel: 9 })
    .toFile(path.join(out, t.name));
  console.log("wrote", t.name);
}

// Also emit the vector source used by browsers that support SVG icons.
const fs = await import("node:fs/promises");
await fs.writeFile(
  path.join(out, "icon.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="96" fill="${GOLD}"/>
  <g fill="${INK}">
    <rect x="132" y="112" width="72" height="288" rx="10"/>
    <rect x="308" y="112" width="72" height="288" rx="10"/>
    <rect x="196" y="222" width="120" height="68" rx="8"/>
  </g>
</svg>`,
);
console.log("wrote icon.svg");
