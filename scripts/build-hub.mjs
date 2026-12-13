#!/usr/bin/env node
/**
 * Build the Hub Control Panel.
 *
 * Two shapes, deliberately:
 *
 *   node scripts/build-hub.mjs                  → hub/dist/hub.{js,css}
 *                                                  (what `hub/index.html` loads)
 *   HAX_HUB_STATIC=1 node scripts/build-hub.mjs → hub-static/ with a self-contained
 *                                                  index.html that can be zipped and
 *                                                  served from any folder, including
 *                                                  a Pages sub-path.
 *
 * The Hub is a single IIFE bundle. It pulls in nothing from the shop app: if an
 * import ever reached into `app/`, `lib/` or `components/`, the bundle would grow
 * by megabytes and the separation would be gone. `check-hub.mjs` asserts that.
 */
import esbuild from "esbuild";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const staticMode = process.env.HAX_HUB_STATIC === "1";
const debug = process.env.HAX_HUB_DEBUG === "1";
const outDir = path.join(root, staticMode ? "hub-static" : "hub/dist");

const t0 = Date.now();
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });

const result = await esbuild.build({
  entryPoints: [path.join(root, "hub/src/main.ts")],
  bundle: true,
  format: "iife",
  target: ["es2020"],
  platform: "browser",
  outdir: outDir,
  entryNames: "hub",
  assetNames: "[name]",
  minify: !debug,
  sourcemap: debug,
  legalComments: "none",
  loader: { ".css": "css" },
  metafile: true,
  logLevel: "warning",
  define: {
    "process.env.NODE_ENV": JSON.stringify(debug ? "development" : "production"),
  },
});

if (staticMode) {
  const html = await readFile(path.join(root, "hub/index.html"), "utf8");
  const standalone = html
    .replace("./dist/hub.css", "./hub.css")
    .replace("./dist/hub.js", "./hub.js")
    .replace(
      "<title>",
      `<!-- Hub Control Panel — built ${new Date().toISOString().slice(0, 10)}. Serve this folder over HTTP; opening index.html from a file:// path blocks the local store. -->\n    <title>`,
    );
  await writeFile(path.join(outDir, "index.html"), standalone, "utf8");
  await writeFile(
    path.join(outDir, "README.txt"),
    `Hub Control Panel — standalone build
====================================
Serve this folder over HTTP and open index.html:

  node scripts/serve-hub.mjs --dir hub-static --port 4173

The demo store keeps its data in this browser's localStorage.
To connect a real backend, add before the bundle:

  <script>
    window.HAX_HUB_API = { baseUrl: "https://hub-api.example.ug", auth: "cookie" };
  </script>

Endpoints expected by the Hub are documented in hub/README.md.
`,
    "utf8",
  );
}

const files = [];
for (const [file, meta] of Object.entries(result.metafile.outputs)) {
  if (file.endsWith(".map")) continue;
  const info = await stat(path.join(root, file));
  files.push({ file: path.relative(root, path.join(root, file)), bytes: info.size });
  void meta;
}

const total = files.reduce((sum, f) => sum + f.bytes, 0);
const kib = (n) => `${(n / 1024).toFixed(1)} kB`;
console.log(`\nHub built in ${Date.now() - t0} ms → ${path.relative(root, outDir)}/`);
for (const f of files) console.log(`  ${f.file.padEnd(42)} ${kib(f.bytes)}`);
console.log(`  ${"total".padEnd(42)} ${kib(total)}\n`);

if (!staticMode) {
  const js = files.find((f) => f.file.endsWith("hub.js"));
  if (js && js.bytes > 400 * 1024) {
    console.error("The Hub bundle grew past 400 kB — check that it is not importing the shop app.");
    process.exit(1);
  }
}
