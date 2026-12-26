"use client";

/**
 * A passkey field you can look at.
 *
 * Typing a six-plus-character secret on a cracked phone screen in a busy shop is
 * exactly where a hidden field stops helping — one wrong keystroke and the person
 * has to start again. The eye toggle is therefore not a nicety: it is what makes
 * a *longer* credential practical than the four digits it replaced.
 *
 * The field is a plain `<input type="password">` when hidden, so the browser's
 * own password manager and the phone keyboard still behave normally; the toggle
 * only flips the type.
 */

import * as React from "react";
import { Eye, EyeOff } from "lucide-react";
import { useI18n } from "@/lib/i18n/provider";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export function SecretField({
  id,
  value,
  onChange,
  placeholder,
  autoFocus = false,
  autoComplete = "current-password",
  disabled = false,
  className,
  onEnter,
  ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  autoComplete?: "current-password" | "new-password" | "off";
  disabled?: boolean;
  className?: string;
  /** Enter submits — the keypad flows all do. */
  onEnter?: () => void;
  ariaLabel?: string;
}) {
  const { t } = useI18n();
  const [shown, setShown] = React.useState(false);

  return (
    <div className={cn("relative", className)}>
      <Input
        id={id}
        type={shown ? "text" : "password"}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && onEnter) {
            event.preventDefault();
            onEnter();
          }
        }}
        placeholder={placeholder}
        autoFocus={autoFocus}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        disabled={disabled}
        aria-label={ariaLabel}
        className="pr-11"
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? t("secret.hide") : t("secret.show")}
        title={shown ? t("secret.hide") : t("secret.show")}
        aria-pressed={shown}
        className="absolute right-0.5 top-1/2 flex size-9 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {shown ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
      </button>
    </div>
  );
}
