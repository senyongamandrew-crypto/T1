# Install Hax on a phone

Hax is a **Progressive Web App**. There is no Play Store listing and no APK to
sideload: a shop opens the site once, adds it to the home screen, and from then
on it opens full-screen with the Hax icon and works with no network.

That is not a downgrade from a native app for this product. The till, the stock
book and the ebanja ledger already live in the phone's own storage (IndexedDB),
so the browser *is* the runtime — a wrapper would only add a download step and a
store account.

---

## 1. Install it

### Android (Chrome, Edge, Samsung Internet)

1. Open the Hax URL in the browser.
2. Tap the **Install** strip at the top of the screen — or the **⋮** menu →
   *Install app* / *Add to Home screen*.
3. Confirm. The Hax icon appears on the home screen.

The strip only appears while the app is not yet installed, and it can be
dismissed for good; Chrome's own menu entry stays available either way.

### iPhone / iPad (Safari)

iOS has no install prompt, so the app shows the instructions instead:

1. Open the Hax URL **in Safari** (not Chrome — iOS only installs from Safari).
2. Tap **Share** (the square with an arrow) in the toolbar.
3. Scroll and tap **Add to Home Screen**, then **Add**.

It then opens without Safari's address bar, like any other app.

### Desktop

Chrome/Edge: the install icon in the address bar, or **⋮** → *Install Hax*. The
app gets its own window and dock/taskbar icon.

The same offer lives in **Settings → Install on this phone**, with the steps
written out — that card is permanent, so a cashier who dismissed the strip can
find it again.

---

## 2. What makes it installable

| Piece | Where | Why it matters |
| --- | --- | --- |
| Manifest | `app/manifest.ts` → `/manifest.webmanifest` | `name`, `short_name`, `start_url: /home`, `scope: /`, `display: standalone`, theme and background colours, maskable icon, `prefer_related_applications: false`, `launch_handler: navigate-existing` |
| Icons | `public/icon-192.png`, `icon-512.png`, `icon-maskable-512.png`, `apple-touch-icon.png`, `icon.svg`, `favicon-32.png` | 192 + 512 (one maskable) is the minimum Chrome accepts; 180 is what iOS uses; all of them are rendered by `npm run brand:assets` from `scripts/brand-source.mjs` |
| Service worker | `public/sw.js` | Pre-caches `/home`, `/sell`, `/stock`, `/ledgers`, `/growth`, `/offline`, the manifest and the icons — the installed app opens with no signal |
| Registration | `components/providers/sw-registrar.tsx` | Registers `/sw.js` at scope `/`, production only (a stale shell would hide HMR in dev) |
| Install UI | `components/pwa/install-prompt.tsx` | Captures `beforeinstallprompt`, drops the strip once installed, gives iOS the Share steps |
| HTTPS | the host | Service workers and installation require a secure origin. `http://localhost` is the one exception. |

`npm run check:pwa` asserts every row above, including that the declared icon
sizes match the real PNG dimensions.

---

## 3. Hosting it

The default build is a normal Next.js server app:

```bash
npm run build && npm start          # any Node host: Vercel, Railway, a VPS
```

For a host with **no Node server**, export it to static files:

```bash
npm run build:static                # → out/
npx serve out                       # or drag `out/` into Netlify
```

`HAX_STATIC=1` turns on `output: "export"`, `trailingSlash` and unoptimised
images, and drops the response headers (a static host owns those). Everything
else — routes, service worker, manifest, install prompt — is identical.

Notes for static hosts:

* **Vercel / Netlify** deploy the default build with zero configuration; HTTPS
  and the `sw.js` headers are handled for you.
* **GitHub Pages** is wired up in this repo — see the next section.
* The app is fully client-side, so no database, no server runtime and no secrets
  are required to serve it.

### Deployed copy

**https://senyongamandrew-crypto.github.io/T1/**

`.github/workflows/deploy-pages.yml` publishes it on every push to `main`: type
check → `check:all` → `HAX_BASE_PATH=/T1 npm run build:static` → upload `out/` →
`actions/deploy-pages`. Nothing is committed back to the repo; the export is an
artifact on the Pages CDN.

That URL is a **project site**, so the app is mounted at `/T1/` rather than the
domain root. That is what `HAX_BASE_PATH` is for — Next rewrites its own links
and `_next/` assets, and these carry the prefix themselves through
`lib/base-path.ts` (`withBasePath`):

| Path | Root deploy | Pages deploy |
| --- | --- | --- |
| manifest `start_url` / `scope` | `/home` · `/` | `/T1/home` · `/T1/` |
| manifest icons, shortcuts | `/icon-192.png` | `/T1/icon-192.png` |
| `<link rel="manifest">` | `/manifest.webmanifest` | `/T1/manifest.webmanifest` |
| service worker | `/sw.js`, scope `/` | `/T1/sw.js`, scope `/T1/` |
| cached shell (`sw.js`) | `/home`, `/sell` … | derived at runtime from `self.registration.scope` |
| receipt escrow link | `…/pay?b=…&o=…` | `…/T1/pay?b=…&o=…` |

The service worker reads its base from the registration scope instead of a build
constant, and it ignores paths outside that base — on `*.github.io` the origin is
shared with every other project site, and a worker scoped to `/` would otherwise
answer for a neighbour's page.

Two notes about Pages specifically:

* `out/.nojekyll` is created in CI. Without it Pages runs Jekyll, which discards
  directories starting with `_` — i.e. every `_next/` asset. The site then loads
  unstyled and the service worker never registers.
* Only `main` deploys. Pushing to a branch runs nothing; open a PR, and the URL
  updates the moment it merges.

To deploy a **fork** under your own account, change `HAX_BASE_PATH` to your repo
name in the workflow and enable Pages → *Source: GitHub Actions*.

---

## 4. Updates

The service worker is network-first for navigations: a phone with signal always
gets the newest shell, and drops back to the cache only when the fetch fails.
`sw.js` carries a `VERSION` (`hax-v2`); bumping it deletes older caches on
activate, so a stale build cannot linger forever. There is no "update now"
dialog on purpose — a shop mid-sale should never be interrupted by one.

The app's data is untouched by any of this: IndexedDB is not cleared when the
shell cache is.

The same is true of **uninstalling** the icon: the shell goes, the books stay.
So "start again on a fresh install" is not something the phone can do by itself —
Settings → **Start a new shop** is the deliberate door. It offers a JSON copy of
every table first, then asks the owner to type `FRESH`, then empties every table
while keeping the language and the boot markers, and lands on the setup wizard.
The seed marker survives on purpose: a device with no books must not be handed
the sample shop again. See `docs/CATEGORIES.md` §4a.

There is also a **sandbox** that clears nothing: opening `/T1/fresh` puts *this
tab* into a second database (`hax_v1_fresh`) and reloads into an empty setup
wizard. The flag is `sessionStorage`, so a new tab, the installed icon or
tomorrow's visit open the real shop; a stripe at the top of every screen says
"Fresh workspace" and carries a way back. Two databases, one schema, no shared
row — see `lib/db/workspace.ts` and `tests/fresh-workspace.test.ts`.

---

## 5. Why not an APK

An Android wrapper (Capacitor/Cordova) was prototyped and removed. It bought
nothing this app needs:

* the product is offline-first **by architecture** — a WebView adds no offline
  capability that the service worker and IndexedDB do not already provide;
* an APK means a sideloaded file (Play Protect warnings) or a store account, a
  signing key to keep safe, and a rebuild for every front-end change;
* the same URL installs on Android, iPhone and desktop, and updates itself.

The one thing a wrapper would add — a Play Store listing — is a distribution
decision, not a technical one. If Hax ever needs one, [Bubblewrap](https://github.com/GoogleChromeLabs/bubblewrap)
or PWABuilder can wrap this exact PWA without changing the app.
