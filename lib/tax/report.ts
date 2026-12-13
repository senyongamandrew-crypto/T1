/**
 * Tax reports: the numbers a shop hands to its accountant, and the CSV it opens
 * in a spreadsheet.
 *
 * Pure on purpose. The screen, the CSV and the printed page all read the same
 * `TaxSummary`, so what the owner sees is what the file contains — there is no
 * second query that could disagree with the first.
 */
import type { TaxSummary, TaxClass } from "./engine";

export type TaxReportMeta = {
  business_name: string;
  /** "March 2026", "Week of 2 March 2026", "1–31 March 2026"… */
  period_label: string;
  /** ISO dates, so a spreadsheet can sort and a person can still read them. */
  from: string;
  to: string;
  generated_at: string;
  generated_by: string;
};

const CLASS_LABEL: Record<TaxClass, string> = {
  standard: "Standard-rated",
  zero_rated: "Zero-rated",
  exempt: "Exempt",
};

export function taxClassLabel(taxClass: TaxClass): string {
  return CLASS_LABEL[taxClass];
}

/**
 * One CSV cell, quoted only when it has to be.
 *
 * A shop called "Kikuubo & Sons, Ltd" must not split its own file in two, and a
 * number must never be quoted — Excel then reads it as text and the accountant
 * gets a column that will not add up.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "";
  const text = String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function row(cells: (string | number | null | undefined)[]): string {
  return cells.map(csvCell).join(",");
}

/**
 * The full report as CSV: a header block for context, one line per rate, then
 * the totals a return is actually filed from.
 *
 * Amounts are integers in UGX — the same numbers the receipt and the ledger
 * hold. Nothing is divided by 100 for display here: a file that silently changes
 * units is how a shop reports a thousand times the wrong tax.
 */
export function taxReportCsv(meta: TaxReportMeta, summary: TaxSummary): string {
  const lines: string[] = [];
  lines.push(row(["Tax report", meta.business_name]));
  lines.push(row(["Period", meta.period_label]));
  lines.push(row(["From", meta.from, "To", meta.to]));
  lines.push(row(["Generated", meta.generated_at, "by", meta.generated_by]));
  lines.push("");
  lines.push(row(["Class", "Rate %", "Net (UGX)", "Tax (UGX)", "Gross (UGX)"]));

  for (const bucket of summary.byRate) {
    lines.push(
      row([
        taxClassLabel(bucket.tax_class),
        bucket.rate,
        bucket.net,
        bucket.tax,
        bucket.net + bucket.tax,
      ]),
    );
  }
  if (summary.byRate.length === 0) {
    lines.push(row(["No taxable sales in this period", "", 0, 0, 0]));
  }

  lines.push("");
  lines.push(row(["Totals", "", "Net (UGX)", "Tax (UGX)"]));
  lines.push(row(["Taxable sales (standard)", "", summary.taxableNet, ""]));
  lines.push(row(["Zero-rated sales", "", summary.zeroRatedNet, ""]));
  lines.push(row(["Exempt sales", "", summary.exemptNet, ""]));
  lines.push(row(["Gross sales", "", summary.grossSales, ""]));
  lines.push(row(["Output tax collected", "", "", summary.outputTax]));
  lines.push(row(["Refunds / credit notes (tax)", "", "", summary.refunds]));
  lines.push(row(["Input tax recoverable", "", "", summary.inputTax]));
  lines.push(row(["Net tax payable", "", "", summary.netPayable]));
  lines.push(row(["Postings included", summary.postings, "", ""]));
  lines.push("");
  lines.push(row(["Note", "Figures are built from the tax ledger, not re-estimated. A negative net payable means URA owes the shop a credit."]));
  return lines.join("\r\n");
}

/** `hax-tax-kikuubo-2026-03.csv` — safe on Windows, macOS and Android. */
export function taxReportFileName(meta: TaxReportMeta, periodKey: string): string {
  const slug =
    meta.business_name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || "shop";
  return `hax-tax-${slug}-${periodKey}.csv`;
}
