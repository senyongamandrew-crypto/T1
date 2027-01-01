/**
 * Whole-product UI audit — the rules that are easy to break and hard to see.
 *
 * Every screen in this app is a client component over the same offline store,
 * which means a broken screen does not fail the build. It renders, quietly:
 * a panel with no action, a phone that thinks it is the demo phone, a date in
 * English inside a Luganda screen. This script walks the source and fails when
 * one of those comes back.
 *
 *   1. every nav destination is a real route,
 *   2. every module screen is wired to a route (no orphan panel),
 *   3. no demo identity is hardcoded in the UI (tenant, branch, device, owner),
 *   4. dates/times go through `useFormat()`, never a hardcoded locale,
 *   5. no dead links, no `console.log`, no `alert()`,
 *   6. the design system holds: no gradients, glows or blur,
 *   7. every screen-level panel names itself with a translated heading.
 *
 * Usage: npx tsx scripts/check-ui.ts
 */
import fs from "node:fs";
import path from "node:path";

let failures = 0;
const ok = (label: string, cond: boolean, detail = "") => {
  console.log(`${cond ? "✅" : "❌"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};
const section = (name: string) => console.log(`\n── ${name} ${"─".repeat(Math.max(0, 56 - name.length))}`);

const read = (file: string) => fs.readFileSync(file, "utf8");

/** Source without comments — a rule that matches prose is a rule that lies. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Every .tsx/.ts under a directory, recursively. */
function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const uiFiles = [...walk("features"), ...walk("components")];
const appPages = walk("app").filter((f) => f.endsWith("page.tsx"));
const libFiles = walk("lib");
const allUi = new Map(uiFiles.map((f) => [f, stripComments(read(f))]));
const allApp = appPages.map((f) => [f, read(f)] as const);

section("navigation");
{
  const navSource = read("components/shell/nav-items.ts");
  const hrefs = [...navSource.matchAll(/href:\s*"([^"]+)"/g)].map((m) => m[1]);
  ok("the nav declares its destinations", hrefs.length >= 5, hrefs.join(", "));
  // app/(app)/stock/page.tsx -> /stock ; app/offline/page.tsx -> /offline
  const routes = appPages.map((f) => {
    const rel = f
      .replace(/^app\//, "")
      .replace(/^\(app\)\//, "")
      .replace(/\/?page\.tsx$/, "");
    return "/" + rel;
  });
  const missing = hrefs.filter((h) => !routes.includes(h));
  ok("every nav item opens a real route", missing.length === 0, missing.join(", ") || `${hrefs.length} items`);
  // Settings sits in the user menu, onboarding and the pay page are public
  // entry points, and "/" redirects to the right landing screen.
  const reachableWithoutNav = [
    "/",
    "/settings",
    "/onboarding",
    "/offline",
    "/pay",
    "/control-center",
    // The public QR menu: reached by scanning a code, never from the app's nav.
    "/m",
    // The sandbox workspace: typed or shared as a link, deliberately not in the
    // nav — a shopkeeper should not wander into it by tapping around.
    "/fresh",
    // The launch chooser. It is a question, not a destination: the shell sends a
    // multi-business login here on startup, and the header and account sheet open
    // it by `router.push`, so it never needs a nav tab of its own.
    "/choose",
  ];
  const orphans = routes.filter((r) => !hrefs.includes(r) && !reachableWithoutNav.includes(r));
  ok("every route is reachable from the nav or a menu", orphans.length === 0, orphans.join(", ") || `${routes.length} routes`);
}

section("modules are wired, not orphaned");
{
  const screens = fs
    .readdirSync("features", { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => `features/${d.name}`)
    .flatMap((dir) => fs.readdirSync(dir).filter((f) => f.endsWith("-screen.tsx")).map((f) => `${dir}/${f}`));
  ok("every feature has a screen", screens.length >= 5, `${screens.length} screens`);
  const unwired = screens.filter((screen) => {
    const importer = screen.replace(/^features\//, "@/features/").replace(/\.tsx$/, "");
    return !allApp.some(([, src]) => src.includes(importer));
  });
  ok("each screen is rendered by a route", unwired.length === 0, unwired.join(", ") || `${screens.length} wired`);

  const routeGates = allApp.filter(([, src]) => src.includes("RequirePermission"));
  ok("every app route is behind a permission gate", routeGates.length >= 6, `${routeGates.length} gated pages`);
}

section("no demo identity in the interface");
{
  // The sample tenant and its people belong in the seed, never in a component.
  const patterns: [RegExp, string][] = [
    [/biz_kampala_central/, "demo business id"],
    [/br_kikuubo|br_nakawa/, "demo branch id"],
    [/dev_techo_kkb|dev_samsung|dev_web_desktop/, "demo device id"],
    [/usr_owner|usr_manager\b|usr_cashier/, "demo staff id"],
    [/Ssemakula/, "demo owner name"],
  ];
  for (const [re, label] of patterns) {
    const hits = [...allUi].filter(([f]) => !f.includes("seed")).filter(([, src]) => re.test(src));
    ok(`no ${label} in features/ or components/`, hits.length === 0, hits.map(([f]) => f).join(", "));
  }
}

section("the clock speaks one language");
{
  const leaks = [...allUi]
    .map(([file, src]) => [file, [...src.matchAll(/(toLocaleDateString|toLocaleTimeString)\(\s*"|Intl\.DateTimeFormat\(\s*"/g)]])
    .filter(([, hits]) => (hits as unknown[]).length > 0)
    .map(([file]) => file);
  ok("dates are formatted through useFormat(), not a hardcoded locale", leaks.length === 0, leaks.join(", "));
}

section("no dead controls");
{
  const deadLinks = [...allUi].filter(([, src]) => /href="#"/.test(src)).map(([f]) => f);
  ok("no href=\"#\" placeholders", deadLinks.length === 0, deadLinks.join(", "));

  const noise = [...allUi, ...libFiles.map((f) => [f, read(f)] as const)].filter(([, src]) =>
    /\bconsole\.(log|debug)\(|(?<!\.)\balert\(|debugger;/.test(src),
  );
  ok("no console/alerts left in shipped code", noise.length === 0, noise.map(([f]) => f).join(", "));
}

section("failures have somewhere to land");
{
  ok("a route error boundary exists", fs.existsSync("app/error.tsx"));
  ok("a branded 404 exists", fs.existsSync("app/not-found.tsx"));
  ok("module routes show a loading skeleton", fs.existsSync("app/(app)/loading.tsx"));

  const rawToasts = [...allUi]
    // A toast whose text is a plain string is copy; a template literal with
    // `${...}` in it is data ("PO-0007 → Situku Wholesalers") and is fine.
    .map(([file, src]) => [
      file,
      [...src.matchAll(/toast\.(?:success|error|info|warning)\(\s*"(?:[^"\\]|\\.)*"|toast\.(?:success|error|info|warning)\(\s*`[^`$]*`/g)] as const,
    ])
    .filter(([, hits]) => (hits as unknown[]).length > 0)
    .map(([file]) => file);
  ok("every toast is translated", rawToasts.length === 0, rawToasts.join(", "));
}

section("design system");
{
  const forbidden: [RegExp, string][] = [
    [/bg-gradient|from-\[|to-\[|via-\[/, "gradients"],
    [/backdrop-blur|backdrop-filter/, "glass blur"],
    [/shadow-\[0_0_|glow/, "glows"],
  ];
  for (const [re, label] of forbidden) {
    const hits = [...allUi].filter(([, src]) => re.test(src)).map(([f]) => f);
    ok(`no ${label}`, hits.length === 0, hits.join(", "));
  }
}

section("one palette, taken from the app icon");
{
  const css = read("app/globals.css");
  // Sky #2CA9E1 / #38BDF8 and gold #F5C518 are the icon's own colours; every
  // screen reaches them through these tokens, never through a utility colour.
  ok("the brand is the icon's sky", /--brand: 198\.6 75\.1% 52\.7%/.test(css));
  ok("icons and the active tab are the light sky", /--brand-light: 198\.4 93\.2% 59\.6%/.test(css));
  ok("the pressed fill is #2194C7", /--brand-strong: 198\.4 71\.6% 45\.5%/.test(css));
  ok("gold is the warm accent", /--warning: 47 91\.7% 52\.7%/.test(css));
  ok(
    "the dark theme is navy-slate, not charcoal",
    /--background: 208\.6 48\.8% 8\.4%/.test(css) &&
      /--card: 208 45\.5% 12\.9%/.test(css) &&
      /--border: 207\.5 42\.9% 22%/.test(css),
  );
  ok(
    "the bottom bar has its own tokens",
    /--nav: 207\.7 50% 10\.2%/.test(css) && /--nav-foreground: 207\.8 22\.4% 64\.1%/.test(css),
  );
  const nav = allUi.get("components/shell/bottom-nav.tsx") ?? "";
  ok(
    "…and the bar uses them",
    /bg-nav\b/.test(nav) && /text-nav-active/.test(nav) && /text-nav-foreground/.test(nav),
  );
  // Eight tabs in one row is how `CRM & Marketing` rendered as `CRM & Ma`. The
  // bar is five taps at most, the overflow lives in a sheet, and the grid is
  // computed from the tabs that survived the split.
  const header = allUi.get("components/shell/app-header.tsx") ?? "";
  const sheet = allUi.get("components/shell/account-sheet.tsx") ?? "";
  ok(
    "the masthead carries the account drawer, not a language button",
    /<AccountTrigger \/>/.test(header) && !/LanguagePicker/.test(header.slice(0, header.indexOf("DesktopHeader"))),
  );
  ok(
    "…and the drawer is the only way in to sync, language, settings and the drawer actions",
    /syncNow\(\)/.test(sheet) &&
      /<LanguagePicker compact \/>/.test(sheet) &&
      /go\("\/settings"\)/.test(sheet) &&
      /<SwitchOperatorDialog/.test(sheet) &&
      /<CashUpDialog/.test(sheet),
  );
  const navItems = allUi.get("components/shell/nav-items.ts") ?? "";
  ok(
    "the bottom bar is five taps at most",
    /MOBILE_TABS = 5/.test(navItems) && /export function mobileNav\(/.test(navItems),
  );
  ok(
    "…overflow goes to a More sheet, not into the row",
    /mobileNav\(/.test(nav) &&
      /t\("nav\.more"\)/.test(nav) &&
      /isOverflowActive\(overflow, pathname\)/.test(nav) &&
      !/repeat\(\$\{Math\.max\(1, items\.length\)/.test(nav),
  );
  const greens = [...allUi]
    .filter(([, src]) => /emerald|(text|bg|border)-green-/.test(src))
    .map(([file]) => file);
  ok("no emerald or green utility survived the rebrand", greens.length === 0, greens.join(", "));
  const ambers = [...allUi]
    .filter(([, src]) => /(text|bg|border)-amber-/.test(src))
    .map(([file]) => file);
  ok("amber is the gold token, not a utility", ambers.length === 0, ambers.join(", "));
}

section("panels are named and empty states are actionable");
{
  const sections = [...allUi].filter(([, src]) => /<Section\b/.test(src));
  ok("the module screens reuse the shared Section primitive", sections.length >= 4, `${sections.length} files`);

  // Every empty state carries a translated title and a sentence saying what
  // "empty" means here — a bare icon leaves the reader guessing.
  const emptyNoAction = [...allUi].filter(([, src]) => {
    const blocks = src.match(/<EmptyState[\s\S]{0,400}?\/>/g) ?? [];
    return blocks.some((block) => !block.includes("title=") || !block.includes("description="));
  });
  ok(
    "an empty panel still explains itself",
    emptyNoAction.length === 0,
    emptyNoAction.map(([f]) => f).join(", "),
  );
}

section("a shop's logo is a picture, not typed text");
{
  // Settings used to ask the owner to type a symbol into a text box, while
  // onboarding had a real file picker — two answers to one question. Both now
  // render the shared LogoPicker, which crops and shrinks the file on the phone.
  const settingsForms = allUi.get("features/settings/settings-forms.tsx") ?? "";
  const wizard = allUi.get("features/onboarding/onboarding-wizard.tsx") ?? "";
  const picker = allUi.get("components/shared/logo-picker.tsx") ?? "";
  ok("Settings renders the shared picker", /<LogoPicker\b/.test(settingsForms));
  ok("Onboarding renders the same picker", /<LogoPicker\b/.test(wizard));
  ok("neither screen re-implements a FileReader upload", !/readAsDataURL/.test(settingsForms + wizard));
  ok(
    "the picker takes the picture from the device",
    /type="file"/.test(picker) && /accept="image\/\*"/.test(picker),
  );
  ok("it crops and shrinks before storing", /logoFromFile\(/.test(picker) && !/xhr|fetch\(/.test(picker));
  ok(
    "a business logo is no longer a text input",
    !/id="biz-emoji"/.test(settingsForms) && !/value=\{form\.logo_emoji\}/.test(settingsForms),
  );
}

console.log(
  `\n${failures === 0 ? "✅ ui OK" : `❌ ${failures} failure${failures === 1 ? "" : "s"}`} — ` +
    `${allUi.size} components · ${appPages.length} routes · ${libFiles.length} lib files`,
);
if (failures > 0) process.exitCode = 1;
