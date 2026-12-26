"use client";

/**
 * The package/unit selector, in one place, used by both Add‑Edit Product and
 * Stock Intake.
 *
 * The owner's hands know two things: the packs they buy every week, and the one
 * odd delivery that turns up in a size nobody sells. So the control is both —
 *
 *   · a **dropdown** of the presets (`Single Piece (1)` … `Carton (100)`) that
 *     fills the label and the pieces in one tap; and
 *   · **fully editable** — the pieces box is always live (a numeric keypad, not
 *     a spinner), and picking "Custom pack / edit pieces" reveals the label
 *     (Carton, Box, Crate, Bale, Tray, Packet, Sack — or anything the owner
 *     wants to type).
 *
 * Editing the pieces is the point. A shop that has always bought cartons of 100
 * eventually gets a carton of 24; they change `100` to `24` and the line says
 * `Carton (24 pcs)`, and — because the package cost is on screen — `UGX 1,020.83`
 * a piece, immediately, before anything is saved.
 *
 * The pieces are held as the **string the owner typed**, not as a number. That is
 * deliberate: a number-only field cannot be emptied, so "delete 100, type 24"
 * becomes "delete 100, get a 1, delete the 1, type 24". The string is validated
 * at the edge with `piecesProblem()`, which is the same check the database writer
 * uses, so what the screen refuses is exactly what would corrupt the ladder.
 */

import * as React from "react";
import {
  PACK_LABELS,
  PACK_PRESETS,
  cleanPackLabel,
  costPerPiece,
  packName,
  piecesProblem,
} from "@/lib/inventory/packs";
import { ugxExact } from "@/lib/format";
import { cn } from "@/lib/utils";
import { NumericInput } from "@/components/ui/numeric-input";
import { useI18n } from "@/lib/i18n/provider";

/**
 * The pack being described.
 *
 * `code` is the preset still selected (`null` once the owner edits the pieces or
 * the label). `pieces` stays a string so the field can be empty mid-typing.
 */
export type PackValue = {
  code: string | null;
  label: string;
  pieces: string;
};

export function packFromPreset(code: string): PackValue {
  const preset = PACK_PRESETS.find((p) => p.code === code) ?? PACK_PRESETS[0];
  return { code: preset.code, label: preset.label, pieces: String(preset.pieces) };
}

/**
 * A ladder row read back into the editor ("Carton (24 pcs)" -> Carton + "24").
 *
 * The count is stripped out of the label because the editor owns it: keeping
 * "Carton (100 pcs)" as a *label* beside a pieces box the owner changes to 24 is
 * how a screen ends up saying "Carton (100 pcs)" while receipting 24.
 */
export function packFromUnit(unit: { unit_name: string; base_unit_multiplier: number }): PackValue {
  const pieces = Math.max(1, Math.round(unit.base_unit_multiplier));
  const label = cleanPackLabel(unit.unit_name) || unit.unit_name;
  const preset = PACK_PRESETS.find((p) => p.pieces === pieces && p.label.toLowerCase() === label.toLowerCase());
  return { code: preset?.code ?? null, label, pieces: String(pieces) };
}

/** A pack size this product already sells, from its own ladder. */
export type ProductPack = { label: string; pieces: number };

/**
 * Read a product's ladder into the dropdown.
 *
 * One entry per size, count stripped: the shop's own names come first so a
 * cashier sees "Bale (30 pcs)" before the presets, and the next restock of that
 * item offers it without anyone remembering which carton it was.
 */
export function productPacksOf(
  units: readonly { unit_name: string; base_unit_multiplier: number; is_active?: boolean }[],
): ProductPack[] {
  const seen = new Set<number>();
  const packs: ProductPack[] = [];
  for (const unit of units) {
    if (unit.is_active === false) continue;
    const pieces = Math.max(1, Math.round(unit.base_unit_multiplier));
    if (seen.has(pieces)) continue;
    seen.add(pieces);
    packs.push({ label: cleanPackLabel(unit.unit_name) || unit.unit_name, pieces });
  }
  return packs.sort((a, b) => a.pieces - b.pieces);
}

/** The pieces a `PackValue` means, with a safe fallback for live arithmetic. */
export function packPieces(value: PackValue): number {
  return piecesProblem(value.pieces) === null ? Math.round(Number(value.pieces)) : 0;
}

/** The error to show under the fields, or `null` when the pack is saveable. */
export function packError(value: PackValue): "empty" | "zero" | "fraction" | "huge" | "label" | null {
  const problem = piecesProblem(value.pieces);
  if (problem) return problem;
  if (value.label.trim().length < 2) return "label";
  return null;
}

const ERROR_TEXT: Record<NonNullable<ReturnType<typeof packError>>, string> = {
  empty: "How many pieces are in one pack?",
  zero: "Pieces per pack must be 1 or more.",
  fraction: "Pieces per pack must be a whole number.",
  huge: "That is more pieces than a pack can hold — check the number.",
  label: "Name the pack — Carton, Box, Crate, Bale…",
};

/**
 * Where a change came from. The two differ in what they mean:
 * "pieces"/"label" is the owner *redefining the pack already on screen*, while
 * "preset" is them *pointing at another pack* — which is why Product & Packaging
 * renames the selected rung for the first and selects/adds one for the second.
 */
export type PackChangeSource = "preset" | "pieces" | "label" | "custom";

export type PackEditorProps = {
  /** DOM id base; the select gets `-preset`, the pieces box `-pieces`. */
  id: string;
  value: PackValue;
  onChange: (next: PackValue, source: PackChangeSource) => void;
  /**
   * What one of these packs costs, when the screen knows it. Turns the editor
   * into the invoice check: package cost ÷ pieces, live, to the shilling.
   */
  packageCost?: number | null;
  /** The product's own pack sizes, offered above the presets when they match. */
  productPacks?: readonly ProductPack[];
  /** Force the error text on (after a failed save) instead of while typing. */
  showError?: boolean;
  disabled?: boolean;
  /** Rendered to the right of the actions row — e.g. "Add pack". */
  action?: React.ReactNode;
  /**
   * One row, no summary: `[Package ▼] [Pieces]` with their tiny labels, for
   * screens that already print the pack name and the cost per piece themselves
   * (Product & Packaging's "what this stock cost" row).
   */
  compact?: boolean;
  className?: string;
};

export function PackEditor({
  id,
  value,
  onChange,
  packageCost,
  productPacks = [],
  showError = false,
  disabled = false,
  action,
  compact = false,
  className,
}: PackEditorProps) {
  const { t } = useI18n();
  const error = packError(value);
  const pieces = packPieces(value);
  const perPiece = packageCost && pieces > 0 ? costPerPiece(packageCost, pieces) : null;
  // A preset only counts while the pieces still agree with it: a stale
  // `code: "carton"` next to "24" would leave the dropdown reading
  // "Carton (100)" while the receipt said 24.
  const preset = value.code ? PACK_PRESETS.find((p) => p.code === value.code) : undefined;
  const code = preset && preset.pieces === pieces ? preset.code : null;
  const custom = code === null;
  /** This product's sizes, minus any that a preset already names the same way. */
  const ownPacks = productPacks.filter(
    (p) => p.pieces >= 1 && !PACK_PRESETS.some((preset) => preset.pieces === p.pieces && preset.label === p.label),
  );
  const ownKey =
    ownPacks.find(
      (p) => p.pieces === packPieces(value) && p.label.toLowerCase() === value.label.trim().toLowerCase(),
    )?.pieces ?? null;
  // When no preset and no ladder row names this pack, the selected option still
  // has to read like the pack — "Carton (24 pcs)" — not like a menu item.
  const currentKey = code === null && ownKey == null ? "current" : null;
  const selectValue = code ?? (ownKey != null ? `pack:${ownKey}` : "current");

  const pick = (code: string) => {
    if (code === "current") return;
    if (code.startsWith("pack:")) {
      const pieces = Number(code.slice(5));
      const own = ownPacks.find((p) => p.pieces === pieces);
      if (own) {
        const preset = PACK_PRESETS.find((p) => p.pieces === pieces && p.label === own.label);
        onChange({ code: preset?.code ?? null, label: own.label, pieces: String(pieces) }, "preset");
      }
      return;
    }
    if (code === "custom") {
      onChange({
        code: null,
        // Default the label to what is on the ladder already, count stripped.
        label: value.label.replace(/\(\s*\d+\s*(?:pcs|pieces)?\s*\)/gi, "").trim() || "Carton",
        pieces: value.pieces || "24",
      }, "custom");
      return;
    }
    onChange(packFromPreset(code), "preset");
  };

  const typePieces = (raw: string) => {
    // Digits only: a phone keypad that lets in "2e3" and "-" is a bug report.
    const digits = raw.replace(/[^\d]/g, "").slice(0, 7);
    // The dropdown keeps following the label: typing 12 beside "Dozen" is still
    // a dozen, and typing 24 beside "Crate / Carton" turns the preset back on.
    const match = PACK_PRESETS.find((p) => String(p.pieces) === digits && p.label === value.label);
    onChange({ ...value, code: digits === "" ? value.code : (match?.code ?? null), pieces: digits }, "pieces");
  };

  const errorRow = showError && error ? (
    <p role="alert" className="text-[10.5px] font-semibold text-destructive">
      {ERROR_TEXT[error]}
    </p>
  ) : null;

  const labelField = custom ? (
    <label className="block" htmlFor={`${id}-label`}>
      <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
        {t("pack.label")}
      </span>
      <input
        id={`${id}-label`}
        type="text"
        list={`${id}-labels`}
        autoComplete="off"
        value={value.label}
        onChange={(e) => onChange({ ...value, label: e.target.value }, "label")}
        disabled={disabled}
        placeholder="Carton"
        className="h-10 w-full rounded-lg border border-input bg-field px-2 text-[13px] font-semibold text-foreground focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25"
      />
      <datalist id={`${id}-labels`}>
        {PACK_LABELS.map((label) => (
          <option key={label} value={label} />
        ))}
      </datalist>
    </label>
  ) : null;

  const select = (
    <select
      id={`${id}-preset`}
      aria-label={t("pack.package")}
      value={selectValue}
      onChange={(e) => pick(e.target.value)}
      disabled={disabled}
      className="h-11 w-full rounded-lg border border-input bg-field px-1.5 text-[12.5px] font-semibold text-foreground focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25"
    >
      {currentKey ? (
        // The selected option reads like the pack itself, so the field the owner
        // is looking at says "Carton (24 pcs)" the moment they type 24.
        <option value="current">{pieces > 0 ? packName(value.label, pieces) : t("pack.none")}</option>
      ) : null}
      {ownPacks.length > 0 ? (
        <optgroup label={t("pack.own")}>
          {ownPacks.map((pack) => (
            <option key={`pack:${pack.pieces}`} value={`pack:${pack.pieces}`}>
              {packName(pack.label, pack.pieces)}
            </option>
          ))}
        </optgroup>
      ) : null}
      {PACK_PRESETS.map((preset) => (
        <option key={preset.code} value={preset.code}>
          {`${preset.label} (${preset.pieces})`}
        </option>
      ))}
      <option value="custom">{t("pack.customPack")}</option>
    </select>
  );

  const piecesField = (
    /* One box for the pack size, shared with every other number in the app: the
       draft stays a string so "2" -> "24" types cleanly, and the size is only
       judged by `piecesProblem` when the owner finishes. */
    <NumericInput
      id={`${id}-pieces`}
      aria-label={t("pack.pieces")}
      value={value.pieces === "" ? null : Number(value.pieces)}
      onValueChange={(next) => typePieces(next == null ? "" : String(next))}
      min={1}
      emptyFallback={null}
      disabled={disabled}
      placeholder="24"
      aria-invalid={showError && error ? true : undefined}
      align="center"
      className={cn(
        "h-11 text-[14px] font-bold",
        showError && error ? "!border-destructive" : "",
      )}
    />
  );

  /* The compact row: exactly `[Package ▼] [Pieces]`, for the screen that prints
     the pack name and the cost per piece itself. */
  if (compact) {
    return (
      <div className={cn("min-w-0 space-y-1.5", className)}>
        <div className="flex items-end gap-1.5">
          <label className="min-w-0 flex-[3]" htmlFor={`${id}-preset`}>
            <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pack.package")}
            </span>
            {select}
          </label>
          <label className="shrink-0 basis-16" htmlFor={`${id}-pieces`}>
            <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
              {t("pack.pieces")}
            </span>
            {piecesField}
          </label>
        </div>
        {labelField}
        {errorRow}
      </div>
    );
  }

  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="grid grid-cols-12 gap-1.5">
        <label className="col-span-7" htmlFor={`${id}-preset`}>
          <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("pack.package")}
          </span>
          {select}
        </label>
        <label className="col-span-5" htmlFor={`${id}-pieces`}>
          <span className="mb-0.5 block text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
            {t("pack.pieces")}
          </span>
          {piecesField}
        </label>
      </div>

      {labelField}

      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <p className="text-[10.5px] leading-snug text-muted-foreground">
          <span className="font-semibold text-foreground">
            {pieces > 0 ? packName(value.label || t("pack.package"), pieces) : t("pack.none")}
          </span>
          {perPiece != null ? (
            <>
              {" · "}
              {/* The invoice check: 24 500 / 24 = 1 020.83. */}
              <span className="font-semibold text-brand">
                {t("pack.costPerPc")} {ugxExact(perPiece)}
              </span>
            </>
          ) : null}
        </p>
        {action}
      </div>

      {errorRow}
    </div>
  );
}

