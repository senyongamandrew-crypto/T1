Hax — offline-first shop app (static build)
===========================================

This folder IS the app. There is no server code: everything runs in the
browser and the shop's data is stored on the phone (IndexedDB), so it keeps
working with no network once it has been opened once.

This build carries the hax pos identity: the blue tile with the white wordmark
and the yellow smile. Source: github.com/senyongamandrew-crypto/T1

Try it on this computer
-----------------------
  cd <this folder>
  python3 -m http.server 8080
then open http://localhost:8080 in Chrome.

This bundle is built for the domain root: its scripts and styles live under
/_next/. `npm run pack:app` refuses to pack a sub-path build
(HAX_BASE_PATH=/T1), because that folder served at a root opens blank.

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

What is in this build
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
