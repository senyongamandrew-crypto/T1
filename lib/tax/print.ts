"use client";

/**
 * Printing and downloading a tax report.
 *
 * Both are browser-only and both are deliberately dumb: they take the same
 * `TaxSummary` the screen is showing and render it, so the paper a shop files and
 * the numbers on the phone cannot drift apart.
 */
import { taxClassLabel, taxReportCsv, taxReportFileName, type TaxReportMeta } from "./report";
import type { TaxSummary } from "./engine";

const esc = (value: string | number) =>
  String(value).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);

const ugx = (value: number) => value.toLocaleString("en-UG");

/**
 * Open the system print dialog on a plain page.
 *
 * A popup that the browser blocks returns null; the caller says so instead of
 * silently doing nothing, which is what a shop assumes happened when the printer
 * stays quiet.
 */
export function printTaxReport(meta: TaxReportMeta, summary: TaxSummary): boolean {
  if (typeof window === "undefined") return false;
  const rateRows =
    summary.byRate.length === 0
      ? `<tr><td colspan="3" class="muted">No taxable sales in this period.</td></tr>`
      : summary.byRate
          .map(
            (bucket) => `<tr>
      <td>${esc(taxClassLabel(bucket.tax_class))} · ${esc(bucket.rate)}%</td>
      <td class="num">${esc(ugx(bucket.net))}</td>
      <td class="num">${esc(ugx(bucket.tax))}</td>
    </tr>`,
          )
          .join("");

  const totals: [string, number][] = [
    ["Taxable sales (standard), excluding tax", summary.taxableNet],
    ["Zero-rated sales", summary.zeroRatedNet],
    ["Exempt sales", summary.exemptNet],
    ["Gross sales, tax included", summary.grossSales],
    ["Output tax collected", summary.outputTax],
    ["Refunds and credit notes (tax)", -summary.refunds],
    ["Input tax recoverable", -summary.inputTax],
    ["Net tax payable", summary.netPayable],
  ];

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<title>Tax report · ${esc(meta.period_label)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font: 12px/1.45 -apple-system, "Segoe UI", Roboto, sans-serif; color: #111; }
  h1 { font-size: 17px; margin: 0 0 2px; }
  .sub { color: #555; margin: 0 0 14px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  th, td { text-align: left; padding: 5px 6px; border-bottom: 1px solid #e5e5e5; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: .04em; color: #666; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.total td { font-weight: 700; border-top: 2px solid #111; }
  .muted { color: #777; font-style: italic; }
  .note { font-size: 10.5px; color: #666; }
</style></head>
<body>
  <h1>${esc(meta.business_name)} — tax report</h1>
  <p class="sub">${esc(meta.period_label)} · ${esc(meta.from)} to ${esc(meta.to)} · generated ${esc(
    meta.generated_at.slice(0, 16).replace("T", " "),
  )} by ${esc(meta.generated_by)}</p>

  <table>
    <thead><tr><th>Rate</th><th class="num">Net (UGX)</th><th class="num">Tax (UGX)</th></tr></thead>
    <tbody>${rateRows}</tbody>
  </table>

  <table>
    <tbody>
      ${totals
        .map(
          ([label, value], index) =>
            `<tr${index === totals.length - 1 ? ' class="total"' : ""}><td>${esc(label)}</td><td class="num">${esc(
              ugx(value),
            )}</td></tr>`,
        )
        .join("")}
    </tbody>
  </table>

  <p class="note">Built from ${esc(summary.postings)} tax postings written at the till and in the
  purchase ledger — not re-estimated from sales. A negative net payable means the shop is owed a credit.
  Keep the receipt trail: every figure above can be traced to a sale, a refund or a delivery.</p>
  <script>window.onload = function () { window.print(); };</script>
</body></html>`;

  const win = window.open("", "_blank", "noopener,noreferrer,width=900,height=1000");
  if (!win) return false;
  win.document.write(html);
  win.document.close();
  return true;
}

/** Save the CSV. Returns false when the browser refuses a download. */
export function downloadTaxCsv(meta: TaxReportMeta, summary: TaxSummary, periodKey: string): boolean {
  if (typeof window === "undefined") return false;
  try {
    const blob = new Blob([`\uFEFF${taxReportCsv(meta, summary)}`], {
      // The BOM makes Excel read the file as UTF-8 — without it "Nakawa · Branch"
      // arrives as mojibake on a Windows laptop, which is where these files go.
      type: "text/csv;charset=utf-8;",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = taxReportFileName(meta, periodKey);
    document.body.appendChild(link);
    link.click();
    link.remove();
    // Revoked on the next tick: Safari cancels the download if the URL dies first.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}
