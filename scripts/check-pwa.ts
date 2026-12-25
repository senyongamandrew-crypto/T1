/**
 * Installability, checked instead of hoped for.
 *
 * "Add to home screen" is not one feature, it is a chain of small contracts, and
 * a PWA that fails any of them silently becomes a bookmark with a nice icon:
 *
 *   1. **The manifest** — name, start_url inside scope, standalone display, theme,
 *      and a 192 + a 512 icon, one of them maskable. Chrome refuses to install
 *      without those, and an Android launcher crops a non-maskable icon badly.
 *   2. **The icons themselves** — declared sizes must be the real pixel sizes, or
 *      the install sheet shows a blurry stamp.
 *   3. **The service worker** — registered in production, scoped to `/`, caching
 *      the shell and the manifest so the installed app opens with no signal.
 *   4. **The prompt** — a `beforeinstallprompt` handler and an iOS fallback, both
 *      wired into the shell and into Settings, because Safari has no prompt.
 *   5. **No packaging detour** — no Capacitor/Cordova left in the tree: the app
 *      ships as the web app, not as a wrapped one.
 *
 *   npx tsx scripts/check-pwa.ts
 */
import fs from "node:fs";
import path from "node:path";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 58 - name.length))}`);
const read = (file: string) => fs.readFileSync(path.join(process.cwd(), file), "utf8");
const exists = (file: string) => fs.existsSync(path.join(process.cwd(), file));

/** Every .tsx under a directory, so the anchor scan covers files added later. */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(path.join(process.cwd(), dir), { withFileTypes: true })) {
    const rel = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(rel, out);
    else if (rel.endsWith(".tsx")) out.push(rel);
  }
  return out;
}

/** Width and height straight out of the PNG IHDR chunk. */
function pngSize(file: string): { width: number; height: number } | null {
  const buffer = fs.readFileSync(path.join(process.cwd(), file));
  if (buffer.length < 24 || buffer.readUInt32BE(0) !== 0x89504e47) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

const manifest = read("app/manifest.ts");

section("The manifest");
ok("the manifest exists", manifest.includes("MetadataRoute.Manifest"));
ok("it is static, so a static host can serve it", /export const dynamic = "force-static"/.test(manifest));
ok("it has a name and a short name", /name: "Hax/.test(manifest) && /short_name: "Hax"/.test(manifest));
const startUrl = /start_url: (?:withBasePath\()?"([^"]+)"/.exec(manifest)?.[1];
const scope = /scope: (?:withBasePath\()?"([^"]+)"/.exec(manifest)?.[1];
ok("start_url is inside the scope", startUrl === "/home" && scope === "/", `${startUrl} ⊂ ${scope}`);
ok("it opens standalone, not in a browser tab", /display: "standalone"/.test(manifest));
ok("it declares a theme and a background colour", /theme_color: "#/.test(manifest) && /background_color: "#/.test(manifest));
ok("it says the app is not in a store", /prefer_related_applications: false/.test(manifest));
ok("it reuses the open window instead of stacking copies", /launch_handler: \{ client_mode: "navigate-existing" \}/.test(manifest));

const iconEntries = [...manifest.matchAll(/\{ src: (?:withBasePath\()?"([^"]+)"\), sizes: "([^"]+)", type: "([^"]+)"(?:, purpose: "([^"]+)")? \}/g)];
ok("it lists an icon set", iconEntries.length >= 3, `${iconEntries.length} entries`);
ok(
  "192 and 512 are both declared",
  iconEntries.some((m) => m[2] === "192x192") && iconEntries.some((m) => m[2] === "512x512"),
);
ok(
  "one icon is maskable, for the Android launcher",
  iconEntries.some((m) => m[4] === "maskable" && m[2] === "512x512"),
);

section("The icons are the size they claim");
for (const [file, expected] of [
  ["public/icon-192.png", 192],
  ["public/icon-512.png", 512],
  ["public/icon-maskable-512.png", 512],
  ["public/apple-touch-icon.png", 180],
  ["public/favicon-32.png", 32],
] as const) {
  const size = exists(file) ? pngSize(file) : null;
  ok(
    `${file.replace("public/", "")} is a real ${expected}px PNG`,
    Boolean(size) && size!.width === expected && size!.height === expected,
    size ? `${size.width}×${size.height}` : "missing",
  );
}
ok("an SVG icon is offered for the tab", exists("public/icon.svg"));

section("The mark comes from one place");
/*
 * Every surface draws the same geometry: the SVG files, the PNG set, the React
 * mark in the shell and the Hub's tile. The one failure this cannot catch by
 * eye is a mark that drifts, so the paths in the icon file are checked against
 * the generated React primitives — if someone edits one and forgets to run
 * `npm run brand:assets`, the build says so.
 */
ok(
  "one geometry module draws every mark",
  exists("scripts/brand-source.mjs") && !exists("scripts/make-icons.mjs"),
);
for (const file of [
  "public/brand/hax-wordmark.svg",
  "public/brand/hax-wordmark-white.svg",
  "public/brand/hax-icon.svg",
  "public/brand/hax-mark.svg",
]) {
  ok(`${file.replace("public/brand/", "")} exists`, exists(file));
}
const tileSvg = read("public/icon.svg");
const iconPaths = [...tileSvg.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]);
const reactArt = read("components/shell/hax-art.ts");
ok(
  "the inline React mark is generated from the icon's own paths",
  iconPaths.length >= 8 && iconPaths.every((d) => reactArt.includes(JSON.stringify(d))),
  `${iconPaths.length} paths`,
);
ok(
  "the Hub draws the same tile",
  iconPaths.length > 0 && read("hub/src/ui/brand.ts").includes(iconPaths[0]),
);
ok(
  "the theme colour is the tile blue",
  /theme_color: "#2CA9E1"/.test(manifest) && tileSvg.includes("#2CA9E1"),
);
ok(
  "the maskable entry points at the full-bleed icon, not the rounded one",
  /icon-maskable-512\.png/.test(manifest) && /purpose: "maskable"/.test(manifest),
);

section("The service worker");
const sw = read("public/sw.js");
ok("it caches an app shell", /SHELL_URLS/.test(sw) && /caches\.open\(SHELL_CACHE\)/.test(sw));
const shellRoutes: string[] = (/const SHELL_ROUTES = \[([^\]]+)\]/.exec(sw)?.[1] ?? "").match(/"[a-z-]+"/g) ?? [];
for (const route of ['"home"', '"sell"', '"stock"', '"ledgers"', '"offline"']) {
  ok(`the shell includes ${route.replace(/"/g, "/")}`, shellRoutes.includes(route));
}
ok("it caches the manifest and icons, so install works offline too", /manifest\.webmanifest/.test(sw) && /icon-512\.png/.test(sw));
ok("navigations fall back to the shell, then /offline", /request\.mode === "navigate"/.test(sw) && /caches\.match\(OFFLINE\)/.test(sw));
ok("a version bump clears the old caches", /keys\.filter\(\(k\) => !k\.startsWith\(VERSION\)\)/.test(sw));

const registrar = read("components/providers/sw-registrar.tsx");
ok("the worker is registered in production only", /NODE_ENV !== "production"/.test(registrar));
ok("it registers from the mount point, not the domain root", /register\(`\$\{BASE_PATH\}\/sw\.js`, \{ scope: `\$\{BASE_PATH\}\/` \}\)/.test(registrar));

section("The install button");
const prompt = read("components/pwa/install-prompt.tsx");
ok("the browser prompt is captured", /beforeinstallprompt/.test(prompt));
ok("…and kept until the cashier taps, not fired on sight", /event\.preventDefault\(\)/.test(prompt) && /userChoice/.test(prompt));
ok("iOS gets real instructions instead of a dead button", /isIosDevice/.test(prompt) && /pwa\.stepIos/.test(prompt));
ok("an installed app stops asking", /runningStandalone/.test(prompt) && /appinstalled/.test(prompt));
ok("dismissal is remembered", /localStorage\.setItem\(DISMISS_KEY/.test(prompt));
ok("the strip is mounted in the shell", /<InstallPrompt \/>/.test(read("components/shell/app-shell.tsx")));
ok("and the settings card explains it", /<InstallCard \/>/.test(read("features/settings/settings-screen.tsx")));

section("It installs correctly on a sub-path host");
const config = read("next.config.ts");
const manifestSrc = read("app/manifest.ts");
const layoutSrc = read("app/layout.tsx");
const receipt = read("lib/pos/receipt.ts");
ok("the build reads a mount point", /HAX_BASE_PATH/.test(config) && /basePath/.test(config));
ok("the mount point reaches the browser bundle", /NEXT_PUBLIC_BASE_PATH/.test(config));
ok("manifest start_url and scope are prefixed", /start_url: withBasePath\("\/home"\)/.test(manifestSrc) && /scope: withBasePath\("\/"\)/.test(manifestSrc));
ok("manifest icons and shortcuts are prefixed", /src: withBasePath\("\/icon-192\.png"\)/.test(manifestSrc) && /url: withBasePath\("\/sell"\)/.test(manifestSrc));
ok("the <link rel=manifest> is prefixed", /manifest: withBasePath\("\/manifest\.webmanifest"\)/.test(layoutSrc));
ok("the service worker derives its base from the scope it was registered with", /new URL\(self\.registration\.scope\)\.pathname/.test(sw));
ok("…and ignores paths outside the app on a shared origin", /BASE && !url\.pathname\.startsWith\(`\$\{BASE\}\/`\)/.test(sw));
ok("printed receipt links carry the mount point", /withBasePath\("\/pay"\)/.test(receipt));

// `next/link` and `router.push` rewrite their destination with the base path. A
// raw `<a href="/x">` does not, and it lands on the domain root — on a Pages
// project site that is a different app entirely. One escaped on the offline
// page and was only visible by opening the deployed URL.
const rawAnchors: string[] = [];
const stripComments = (source: string) =>
  source
    .split("\n")
    .filter((line) => {
      const trimmed = line.trim();
      return !trimmed.startsWith("//") && !trimmed.startsWith("*") && !trimmed.startsWith("/*");
    })
    .join("\n");
for (const dir of ["app", "components", "features"]) {
  for (const file of walk(dir)) {
    const body = stripComments(fs.readFileSync(file, "utf8"));
    for (const match of body.matchAll(/<a\b[^>]*?href="(\/[^"]*)"/gs)) {
      rawAnchors.push(`${file} → ${match[1]}`);
    }
  }
}
ok("no raw <a href=\"/…\"> escapes the mount point", rawAnchors.length === 0, rawAnchors.join(", "));

section("No packaging detour");
ok("no Capacitor project in the tree", !exists("android") && !exists("capacitor.config.ts"));
const pkg = read("package.json");
ok("no Capacitor or Cordova dependency", !/@capacitor|cordova/.test(pkg));
ok("the static build target is named for hosting, not for APKs", /HAX_STATIC=1 next build/.test(pkg));
ok("a Pages workflow deploys that build", exists(".github/workflows/deploy-pages.yml"));
ok("there is a documented install path", exists("docs/PWA.md"));

section("The page tells the platform it is an app");
const layout = read("app/layout.tsx");
ok("the manifest is linked", /manifest: (?:withBasePath\()?"\/manifest\.webmanifest"/.test(layout));
ok("iOS gets a standalone status bar", /appleWebApp: \{/.test(layout) && /statusBarStyle/.test(layout));
ok("the theme colour follows the system theme", /themeColor: \[/.test(layout));

console.log(
  `\n${failures === 0 ? "✅ pwa OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
    `1 manifest · ${iconEntries.length} icons · shell of ${shellRoutes.length} screens · base path aware · install prompt wired`,
);
if (failures > 0) process.exitCode = 1;
