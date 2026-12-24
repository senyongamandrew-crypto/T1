#!/usr/bin/env node
/**
 * A static server for the Hub, with no dependencies.
 *
 *   node scripts/serve-hub.mjs                    → hub/        on :4173
 *   node scripts/serve-hub.mjs --dir hub-static   → the standalone build
 *
 * Binds 0.0.0.0 so a preview proxy outside the container can reach it, and does
 * not set any X-Frame-Options header (the preview renders the app in an iframe).
 */
import { createServer } from "node:http";
import { stat, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const dir = path.resolve(root, arg("dir", "hub"));
const port = Number(arg("port", process.env.PORT ?? 4173));
const host = arg("host", "0.0.0.0");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  let pathname = decodeURIComponent(url.pathname);
  if (pathname.endsWith("/")) pathname += "index.html";

  const target = path.join(dir, path.normalize(pathname).replace(/^(\.\.[/\\])+/, ""));
  if (!target.startsWith(dir)) {
    res.writeHead(403).end("Forbidden");
    return;
  }

  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error("not a file");
    const body = await readFile(target);
    res.writeHead(200, {
      "content-type": MIME[path.extname(target)] ?? "application/octet-stream",
      "content-length": body.byteLength,
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
    });
    res.end(req.method === "HEAD" ? undefined : body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end(`Not found: ${pathname}\n\nServing ${dir}\nBuild first: node scripts/build-hub.mjs\n`);
  }
});

server.listen(port, host, () => {
  console.log(`Hub static server → http://localhost:${port}/  (root: ${path.relative(root, dir) || "."})`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
