"use client";

/**
 * The PIN pad used everywhere a PIN is asked for: signing a cashier in at the
 * counter, and a manager approving an override.
 *
 * One component, because the two flows must feel identical — the person holding
 * the phone should not have to learn a second keypad to allow a discount.
 *
 * It submits itself when the fourth digit lands: nobody wants to press "OK" on a
 * 4-inch screen with a customer waiting.
 */
import * as React from "react";
import { Delete, Loader2, LockKeyhole } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";
import { PIN_LENGTH } from "@/lib/auth/pin";
import { Button } from "@/components/ui/button";

export function PinDots({
  value,
  length = PIN_LENGTH,
  busy,
  error,
}: {
  value: string;
  length?: number;
  busy?: boolean;
  error?: string | null;
}) {
  return (
    <div className="flex flex-col items-center gap-2">
      <div className="flex items-center gap-2" aria-label="PIN">
        {Array.from({ length }).map((_, i) => (
          <span
            key={i}
            className={cn(
              "flex size-3.5 items-center justify-center rounded-full border transition-colors",
              i < value.length
                ? error
                  ? "border-destructive bg-destructive"
                  : "border-foreground bg-foreground"
                : "border-border bg-transparent",
            )}
          />
        ))}
      </div>
      <div className="flex h-4 items-center gap-1 text-[11px] font-semibold">
        {busy ? (
          <>
            <Loader2 className="size-3 animate-spin" />
            <span className="text-muted-foreground">…</span>
          </>
        ) : error ? (
          <span className="text-destructive">{error}</span>
        ) : (
          <span className="inline-flex items-center gap-1 text-muted-foreground">
            <LockKeyhole className="size-3" /> {PIN_LENGTH} digits
          </span>
        )}
      </div>
    </div>
  );
}

export function PinPad({
  onComplete,
  busy = false,
  error = null,
  disabled = false,
  className,
}: {
  /** Called with the four digits; the caller verifies and decides what is next. */
  onComplete: (pin: string) => void | Promise<void>;
  busy?: boolean;
  error?: string | null;
  disabled?: boolean;
  className?: string;
}) {
  const { t } = useI18n();
  const [value, setValue] = React.useState("");

  React.useEffect(() => {
    if (value.length !== PIN_LENGTH) return;
    const pin = value;
    setValue("");
    void onComplete(pin);
    // onComplete is stable per dialog; re-running on a new value is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  // A wrong PIN clears the dots; the keypad is ready for the next try.
  React.useEffect(() => {
    if (error) setValue("");
  }, [error]);

  const press = (digit: string) => {
    if (busy || disabled) return;
    setValue((prev) => (prev.length >= PIN_LENGTH ? prev : prev + digit));
  };

  const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];

  return (
    <div className={cn("flex flex-col items-center gap-3", className)}>
      <PinDots value={value} busy={busy} error={error} />
      <div className="grid w-full max-w-[15rem] grid-cols-3 gap-2">
        {keys.map((key) => (
          <Button
            key={key}
            type="button"
            variant="outline"
            onClick={() => press(key)}
            disabled={busy || disabled}
            className="h-12 font-display text-[18px] font-bold tabular"
          >
            {key}
          </Button>
        ))}
        <Button
          type="button"
          variant="ghost"
          onClick={() => setValue("")}
          disabled={busy || disabled || value.length === 0}
          className="h-12 text-[11px] font-bold uppercase tracking-wide text-muted-foreground"
        >
          {t("pin.clear")}
        </Button>
        <Button
          type="button"
          variant="outline"
          onClick={() => press("0")}
          disabled={busy || disabled}
          className="h-12 font-display text-[18px] font-bold tabular"
        >
          0
        </Button>
        <Button
          type="button"
          variant="ghost"
          onClick={() => setValue((prev) => prev.slice(0, -1))}
          disabled={busy || disabled || value.length === 0}
          aria-label={t("pin.back")}
          className="h-12"
        >
          <Delete className="size-4" />
        </Button>
      </div>
    </div>
  );
}
