/**
 * Packs the static build into one downloadable zip.
 *
 *   npm run pack:app
 *
 * The app is a PWA, so "download the app" means a folder of files the shop can
 * put on any web host — and that a phone can then install from an HTTPS URL.
 * The README inside the zip is checked in at `docs/pack/README-static.txt`
 * rather than written here, so the instructions can be edited like any other
 * doc and still ship with every pack.
 *
 * Output: `hax-app.zip` at the repo root (git-ignored — it is a build artifact,
 * not a source file).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "out");
const readme = path.join(root, "docs", "pack", "README-static.txt");
const zip = path.join(root, "hax-app.zip");

if (!fs.existsSync(out)) {
  console.error("No out/ folder. Run `npm run build:static` first.");
  process.exit(1);
}
if (!fs.existsSync(readme)) {
  console.error(`Missing ${path.relative(root, readme)}`);
  process.exit(1);
}

// The instructions live with the docs, but the zip needs them at its root.
fs.copyFileSync(readme, path.join(out, "README.txt"));

fs.rmSync(zip, { force: true });
execFileSync("zip", ["-qr9", zip, "."], { cwd: out, stdio: "inherit" });

const { size } = fs.statSync(zip);
console.log(`\nhax-app.zip — ${(size / 1024 / 1024).toFixed(2)} MB, ${count(out)} files`);
console.log("Unzip and serve the folder; install from an HTTPS URL on a phone.");

function count(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).reduce((total, entry) => {
    if (entry.isDirectory()) return total + count(path.join(dir, entry.name));
    return total + 1;
  }, 0);
}
