/**
 * Where the app is mounted.
 *
 * Hosting the app at a domain root (`https://hax.ug/`) needs nothing: every path
 * in this codebase is absolute from `/`. Hosting it under a **sub-path** — a
 * GitHub Pages project site (`/T1/`), a university server
 * (`/apps/hax/`), a shared cPanel folder — means every absolute path needs that
 * prefix, including the ones Next.js cannot see because they are ours: the
 * manifest's `start_url`, the icon URLs, the service worker's scope and cached
 * shell, and the escrow link printed on a receipt.
 *
 * Set `HAX_BASE_PATH=/T1` at build time and `next.config.ts` hands the same
 * string to Next (`basePath`) and to the client (`NEXT_PUBLIC_BASE_PATH`). Read
 * it through here — never interpolate `window.location.origin` and assume the
 * app is at the root, which is exactly how a receipt link 404s on Pages.
 */

const RAW = process.env.NEXT_PUBLIC_BASE_PATH ?? "";

/** `""` at a domain root, `"/T1"` on a project site — never a trailing slash. */
export const BASE_PATH = RAW === "/" ? "" : RAW.replace(/\/+$/, "");

/** Prefix an app-absolute path with the mount point: `/home` → `/T1/home`. */
export function withBasePath(path: string): string {
  const absolute = path.startsWith("/") ? path : `/${path}`;
  if (!BASE_PATH) return absolute;
  return absolute === "/" ? `${BASE_PATH}/` : `${BASE_PATH}${absolute}`;
}
