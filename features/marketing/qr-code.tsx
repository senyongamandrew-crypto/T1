"use client";

/**
 * The QR, drawn from data and nothing else.
 *
 * `qrcode-generator` is dependency-free and synchronous: it returns a module grid
 * we turn into one SVG path, so a code is a few hundred bytes on screen and can
 * be printed at any size without going soft. The PNG and the printable card are
 * drawn on a canvas at 3× so a cabinet-maker's sticker is crisp at A6.
 *
 * Nothing here talks to a service. A QR code is a URL, and the URL is the shop's
 * own address plus a slug — see `lib/marketing/menu.ts`.
 */

import * as React from "react";
import qrcode from "qrcode-generator";

/** The grid of a code: `true` is a dark module. */
export function qrMatrix(value: string): boolean[][] {
  const qr = qrcode(0, "M");
  qr.addData(value);
  qr.make();
  const count = qr.getModuleCount();
  const rows: boolean[][] = [];
  for (let row = 0; row < count; row += 1) {
    const line: boolean[] = [];
    for (let col = 0; col < count; col += 1) line.push(qr.isDark(row, col));
    rows.push(line);
  }
  return rows;
}

/** One `<path>` for the whole code — far cheaper than one rect per module. */
export function qrPath(value: string): { d: string; size: number } {
  const rows = qrMatrix(value);
  const size = rows.length;
  let d = "";
  rows.forEach((line, row) => {
    line.forEach((dark, col) => {
      if (dark) d += `M${col} ${row}h1v1h-1z`;
    });
  });
  return { d, size };
}

export function QrCode({
  value,
  size = 180,
  className,
  title,
}: {
  value: string;
  size?: number;
  className?: string;
  title?: string;
}) {
  const { d, size: modules } = React.useMemo(() => qrPath(value), [value]);
  return (
    <svg
      viewBox={`-2 -2 ${modules + 4} ${modules + 4}`}
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label={title ?? "QR code"}
      shapeRendering="crispEdges"
    >
      <rect x={-2} y={-2} width={modules + 4} height={modules + 4} fill="#ffffff" />
      <path d={d} fill="#0B1B26" />
    </svg>
  );
}

/** A canvas at `scale` device pixels per QR module, quiet zone included. */
function drawCode(canvas: HTMLCanvasElement, value: string, modulePx: number, originX: number, originY: number) {
  const rows = qrMatrix(value);
  const quiet = 2;
  const total = (rows.length + quiet * 2) * modulePx;
  canvas.width = Math.max(canvas.width, originX + total);
  canvas.height = Math.max(canvas.height, originY + total);
  const ctx = canvas.getContext("2d");
  if (!ctx) return total;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(originX, originY, total, total);
  ctx.fillStyle = "#0B1B26";
  rows.forEach((line, row) => {
    line.forEach((dark, col) => {
      if (!dark) return;
      ctx.fillRect(originX + (col + quiet) * modulePx, originY + (row + quiet) * modulePx, modulePx, modulePx);
    });
  });
  return total;
}

function triggerDownload(href: string, filename: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = filename;
  link.click();
}

/** A bare code as a PNG — for a sticker, a poster, a WhatsApp status. */
export function downloadQrPng(value: string, filename: string) {
  const canvas = document.createElement("canvas");
  drawCode(canvas, value, 12, 0, 0);
  triggerDownload(canvas.toDataURL("image/png"), filename);
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/** Break a sentence to fit a width, without splitting a word. */
function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const probe = line ? `${line} ${word}` : word;
    if (ctx.measureText(probe).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = probe;
    }
  }
  if (line) lines.push(line);
  return lines;
}

export type CardInput = {
  url: string;
  businessName: string;
  /** Data URL from the shop's logo, when there is one. */
  logoUrl?: string | null;
  headline: string;
  cta: string;
  station?: string | null;
};

/**
 * The whole table card, drawn to a canvas: brand band, logo, shop name, the
 * offer, the code, and where the customer is sitting.
 *
 * 1080 × 1528 (A6 at ~180 dpi) so it prints cleanly from a phone to a kiosk
 * printer and still reads on a WhatsApp status.
 */
export async function drawCard(input: CardInput): Promise<HTMLCanvasElement> {
  const W = 1080;
  const H = 1528;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  // Paper.
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, W, H);

  // Brand band — a flat sky field, with the gold rule under it.
  ctx.fillStyle = "#2CA9E1";
  ctx.fillRect(0, 0, W, 236);
  ctx.fillStyle = "#F5C518";
  ctx.fillRect(0, 236, W, 12);

  // Logo, or the shop's initial in a ring when there is no picture.
  const logoBox = 112;
  const logoX = 72;
  const logoY = 62;
  const logo = input.logoUrl ? await loadImage(input.logoUrl) : null;
  if (logo) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(logoX + logoBox / 2, logoY + logoBox / 2, logoBox / 2, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(logo, logoX, logoY, logoBox, logoBox);
    ctx.restore();
  } else {
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.arc(logoX + logoBox / 2, logoY + logoBox / 2, logoBox / 2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#2CA9E1";
    ctx.font = "700 54px system-ui, -apple-system, Segoe UI, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText((input.businessName.trim()[0] ?? "H").toUpperCase(), logoX + logoBox / 2, logoY + logoBox / 2 + 2);
  }

  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = "#ffffff";
  ctx.font = "700 46px system-ui, -apple-system, Segoe UI, sans-serif";
  const nameLines = wrap(ctx, input.businessName, 700).slice(0, 2);
  nameLines.forEach((line, index) => ctx.fillText(line, logoX + logoBox + 32, 112 + index * 50));
  ctx.font = "600 27px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.fillStyle = "rgba(255,255,255,0.92)";
  ctx.fillText(input.station ? input.station : "Our menu, on your phone", logoX + logoBox + 32, nameLines.length > 1 ? 214 : 160);

  // The offer.
  ctx.fillStyle = "#0B1B26";
  ctx.font = "700 52px system-ui, -apple-system, Segoe UI, sans-serif";
  wrap(ctx, input.headline, 900)
    .slice(0, 3)
    .forEach((line, index) => ctx.fillText(line, 72, 372 + index * 62));

  ctx.fillStyle = "#3F5866";
  ctx.font = "500 32px system-ui, -apple-system, Segoe UI, sans-serif";
  wrap(ctx, input.cta, 900)
    .slice(0, 3)
    .forEach((line, index) => ctx.fillText(line, 72, 372 + 200 + index * 44));

  // The code, on its own white field with a hairline frame.
  const codeBox = 720;
  const codeX = (W - codeBox) / 2;
  const codeY = 760;
  ctx.strokeStyle = "#DCE6EC";
  ctx.lineWidth = 3;
  ctx.strokeRect(codeX, codeY, codeBox, codeBox);
  const modulePx = Math.floor((codeBox - 64) / (qrMatrix(input.url).length + 4));
  drawCode(canvas, input.url, modulePx, codeX + 32, codeY + 32);

  // Station line, then the shop's address as text — a code that will not scan is
  // still a URL somebody can type.
  ctx.fillStyle = "#0B1B26";
  ctx.font = "600 30px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.textAlign = "center";
  if (input.station) ctx.fillText(input.station, W / 2, codeY + codeBox + 62);
  ctx.fillStyle = "#6B8494";
  ctx.font = "500 24px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.fillText(input.url.replace(/^https?:\/\//, ""), W / 2, codeY + codeBox + 104);

  ctx.fillStyle = "#F5C518";
  ctx.fillRect(0, H - 16, W, 16);
  ctx.fillStyle = "#8AA2B0";
  ctx.font = "600 22px system-ui, -apple-system, Segoe UI, sans-serif";
  ctx.fillText("Powered by Hax", W / 2, H - 44);
  return canvas;
}

export async function downloadCardPng(input: CardInput, filename: string) {
  const canvas = await drawCard(input);
  triggerDownload(canvas.toDataURL("image/png"), filename);
}

/**
 * Print the card.
 *
 * A pop-up window with just the picture and a print stylesheet: the browser's
 * own dialog offers "Save as PDF", which is both a PDF export and the exact page
 * the shop would put in a printer. No PDF library, no second copy of the layout.
 */
export async function printCard(input: CardInput) {
  const canvas = await drawCard(input);
  const html = `<!doctype html><html><head><title>${input.businessName} — QR card</title>
<style>@page{size:A6;margin:0}html,body{margin:0;padding:0;background:#fff}
img{display:block;width:105mm;height:auto;page-break-after:always}</style></head>
<body><img src="${canvas.toDataURL("image/png")}" alt="QR card for ${input.businessName}" />
<script>window.onload=function(){window.print()}</script></body></html>`;
  const win = window.open("", "_blank", "width=520,height=760");
  if (!win) return false;
  win.document.write(html);
  win.document.close();
  return true;
}
