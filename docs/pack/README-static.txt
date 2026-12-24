Hax — offline-first shop app (static build)
===========================================

This folder IS the app. There is no server code: everything runs in the
browser and the shop's data is stored on the phone (IndexedDB), so it keeps
working with no network once it has been opened once.

Built from branch arena/5bc9883d-t1, with the new hax pos mark: the blue tile
with the white wordmark and the yellow smile.

Try it on this computer
-----------------------
  cd <this folder>
  python3 -m http.server 8080
then open http://localhost:8080 in Chrome.

Put it online (needed for installing on a phone)
------------------------------------------------
Service workers — and therefore "Add to Home screen" — require HTTPS.
Upload the CONTENTS of this folder to any static host:

  · GitHub Pages      this repo already has .github/workflows/deploy-pages.yml,
                      which builds with HAX_BASE_PATH=/T1 and publishes to
                      https://senyongamandrew-crypto.github.io/T1/
  · Netlify Drop      drag the folder onto https://app.netlify.com/drop
  · Cloudflare Pages / Vercel / S3 / any cPanel web root

If you host it under a sub-path (https://example.com/hax/), rebuild with
  HAX_BASE_PATH=/hax HAX_STATIC=1 npx next build
so the manifest, icons, service worker and receipt links point to the right
place.

Install on a phone
------------------
Android (Chrome/Edge): open the HTTPS URL, tap "Install" in the strip at the
top, or ⋮ → Install app / Add to Home screen.
iPhone (Safari only): open the URL in Safari → Share → Add to Home Screen.
The app then opens full screen, offline, with its own icon.

What is in this build (branch arena/5bc9883d-t1)
------------------------------------------------
· Till, stock, ledgers, growth, tax reports, operations, team, audit trail
· Five roles (owner, manager, cashier, stock clerk, auditor) with per-person
  permission overrides
· Brand: public/brand/hax-wordmark.svg, hax-wordmark-white.svg, hax-icon.svg,
  hax-icon-maskable.svg, hax-mark.svg; the installed icons are generated from
  the same geometry by `npm run brand:assets`
· The Hub control panel is a separate bundle (hub-control-panel.zip), not part
  of this folder

Demo PINs
---------
Owner 2468 · Manager 1357 · Cashier 4321 · Stock clerk 5678 · Auditor 9012
