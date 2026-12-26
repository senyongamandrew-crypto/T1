"use client";

/**
 * The one numeric field in Hax.
 *
 * The bug this exists to kill: a quantity box holding `1` that cannot be
 * emptied, because every keystroke ran `Math.max(1, Number(value) || 1)`.
 * Backspace gives `""`, `Number("")` is `0`, `|| 1` makes it `1` again — so a
 * shopkeeper cannot type `4` without ending up with `14`, and a write-off of one
 * bottle becomes a write-off of four.
 *
 * Two rules fix it, and both matter:
 *
 *   1. **While the box has focus it holds a string, not a number.** Empty is a
 *      legal state. Nothing is rounded, clamped or defaulted until the owner
 *      has finished — `onBlur` (or a submit) is the only place `min`, `max` and
 *      the empty-fallback are applied.
 *   2. **Focus selects the whole value.** Tapping `1` and pressing `5` gives `5`,
 *      not `15`. On a phone in a busy shop that is the difference between a
 *      correct count and an argument.
 *
 * `onValueChange` still fires on every keystroke so totals, margins and the
 * "value written off" figure stay live — it just reports the number the field
 * would mean *right now* (`null` when empty), and never pulls the text back.
 *
 * `stepper` adds − / + for quick counts; typing stays fully available.
 */

import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { cn } from "@/lib/utils";

export type NumericInputProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "value" | "onChange" | "type" | "min" | "max" | "step" | "inputMode" | "defaultValue"
> & {
  /**
   * The committed number. `null` means "nothing entered" — it renders as an
   * empty box with the placeholder, and it is what an emptied box returns unless
   * `emptyFallback` says otherwise.
   */
  value: number | null;
  /** Fires on every keystroke (and on blur/stepper) with the live number. */
  onValueChange: (value: number | null) => void;
  min?: number;
  max?: number;
  /** Allowed decimal places. `0` (default) is a whole-number field. */
  decimals?: number;
  /** How much − / + moves. Defaults to 1 (or 0.1 on a decimal field). */
  step?: number;
  /** Render − / + buttons either side of the box. */
  stepper?: boolean;
  /** What an emptied box becomes on blur. Defaults to `null` (stays empty). */
  emptyFallback?: number | null;
  inputMode?: "numeric" | "decimal";
  align?: "left" | "center" | "right";
};

/** `null`/NaN -> "", otherwise a plain number with no stray trailing zeros. */
export function formatNumeric(value: number | null, decimals = 0): string {
  if (value == null || !Number.isFinite(value)) return "";
  if (decimals <= 0) return String(Math.round(value));
  return String(Number(value.toFixed(decimals)));
}

/**
 * Keep only what a number field may hold: digits, and at most one decimal point
 * with at most `decimals` places. Exported because the rule is worth testing.
 */
export function sanitizeNumeric(raw: string, decimals = 0): string {
  const digitsOnly = raw.replace(decimals > 0 ? /[^0-9.]/g : /[^0-9]/g, "");
  if (decimals <= 0) return digitsOnly;
  const [whole, ...rest] = digitsOnly.split(".");
  if (rest.length === 0) return whole;
  return `${whole}.${rest.join("").slice(0, decimals)}`;
}

/** "". / "." -> null; anything else -> the number it reads as. */
export function parseNumericDraft(raw: string): number | null {
  if (raw.trim() === "" || raw.trim() === ".") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/** Apply the field's limits — only ever called when the owner has finished. */
export function settleNumeric(
  value: number | null,
  limits: { min?: number; max?: number; emptyFallback?: number | null } = {},
): number | null {
  const { min, max, emptyFallback = null } = limits;
  let n = value;
  if (n == null) {
    if (emptyFallback == null) return null;
    n = emptyFallback;
  }
  if (min != null && n < min) n = min;
  if (max != null && n > max) n = max;
  return Number.isFinite(n) ? n : null;
}

export const NumericInput = React.forwardRef<HTMLInputElement, NumericInputProps>(
  (
    {
      value,
      onValueChange,
      min,
      max,
      decimals = 0,
      step,
      stepper = false,
      emptyFallback,
      inputMode,
      align = "left",
      className,
      disabled,
      onFocus,
      onBlur,
      onKeyDown,
      ...rest
    },
    ref,
  ) => {
    /**
     * `null` = not editing, show the committed value.
     * A string = the owner is typing; it is theirs until blur, even if it is "".
     */
    const [draft, setDraft] = React.useState<string | null>(null);
    const settled = formatNumeric(value, decimals);
    const shown = draft ?? settled;

    const commit = (raw: string | null) => {
      const next = settleNumeric(raw === null ? null : parseNumericDraft(raw), { min, max, emptyFallback });
      onValueChange(next);
      setDraft(null);
      return next;
    };

    const type = (raw: string) => {
      const clean = sanitizeNumeric(raw, decimals);
      setDraft(clean);
      // Live, but never clamped: what the box says is what the box says.
      onValueChange(parseNumericDraft(clean));
    };

    const bump = (direction: 1 | -1) => {
      const base = draft != null ? parseNumericDraft(draft) : value;
      const delta = (step ?? (decimals > 0 ? 0.1 : 1)) * direction;
      const next = settleNumeric((base ?? 0) + delta, { min, max });
      onValueChange(next);
      setDraft(null);
    };

    const field = (
      <input
        ref={ref}
        type="text"
        inputMode={inputMode ?? (decimals > 0 ? "decimal" : "numeric")}
        autoComplete="off"
        enterKeyHint="done"
        value={shown}
        disabled={disabled}
        onFocus={(event) => {
          setDraft(settled);
          // Tap a 1, type a 5: the 1 goes away.
          event.currentTarget.select();
          onFocus?.(event);
        }}
        onChange={(event) => type(event.target.value)}
        onBlur={(event) => {
          commit(draft);
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(draft);
            event.currentTarget.blur();
          }
          onKeyDown?.(event);
        }}
        className={cn(
          "h-12 w-full rounded-md border border-input bg-field px-3 py-2 text-[15px] tabular text-foreground",
          "placeholder:text-muted-foreground/70",
          "focus-visible:border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/25",
          "disabled:cursor-not-allowed disabled:opacity-50",
          align === "center" && "text-center",
          align === "right" && "text-right",
          className,
        )}
        {...rest}
      />
    );

    if (!stepper) return field;

    return (
      <div className="flex items-center gap-1">
        <button
          type="button"
          tabIndex={-1}
          aria-label="−"
          disabled={disabled || (min != null && (value ?? min) <= min && draft == null)}
          onClick={() => bump(-1)}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-input bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-40"
        >
          <Minus className="size-4" />
        </button>
        <div className="min-w-0 flex-1">{field}</div>
        <button
          type="button"
          tabIndex={-1}
          aria-label="+"
          disabled={disabled || (max != null && (value ?? 0) >= max && draft == null)}
          onClick={() => bump(1)}
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-input bg-card text-foreground transition-colors hover:bg-muted disabled:opacity-40"
        >
          <Plus className="size-4" />
        </button>
      </div>
    );
  },
);
NumericInput.displayName = "NumericInput";
