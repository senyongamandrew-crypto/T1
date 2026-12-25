"use client";

/**
 * The one place a shop's logo is chosen.
 *
 * Onboarding and Settings both render this, because "change my logo" and "set my
 * logo" are the same job and used to be two different widgets — a real file
 * picker in the wizard and, in Settings, a text box that asked the owner to type
 * an emoji. The picture itself comes from the phone: `logoFromFile()` crops and
 * shrinks it on-device, and the resized data URL is what gets stored, so there
 * is no upload server and no network needed.
 */

import * as React from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { cn } from "@/lib/utils";
import {
  LOGO_EMOJI_CHOICES,
  LogoError,
  logoFromFile,
  logoProblemKey,
} from "@/lib/media/logo";

export function LogoPicker({
  id = "shop-logo",
  emoji,
  logoUrl,
  onChange,
  hint,
}: {
  id?: string;
  emoji: string;
  logoUrl: string | null;
  onChange: (next: { logoEmoji: string; logoUrl: string | null }) => void;
  /** Overrides the default explanation under the control. */
  hint?: string;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = React.useState(false);
  const inputRef = React.useRef<HTMLInputElement>(null);

  async function pick(file: File | null) {
    if (!file) return;
    setBusy(true);
    try {
      const dataUrl = await logoFromFile(file);
      onChange({ logoEmoji: emoji, logoUrl: dataUrl });
    } catch (error) {
      const code = error instanceof LogoError ? error.code : "read";
      toast.error(t(logoProblemKey(code)));
    } finally {
      setBusy(false);
      // Re-picking the same file must fire `change` again.
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2.5 rounded-lg border bg-card p-2.5">
        <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-brand-soft text-2xl">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="" className="size-full object-cover" />
          ) : (
            emoji
          )}
        </span>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap gap-1">
            {LOGO_EMOJI_CHOICES.map((choice) => (
              <button
                key={choice}
                type="button"
                onClick={() => onChange({ logoEmoji: choice, logoUrl: null })}
                className={cn(
                  "flex size-7 items-center justify-center rounded-md text-base transition-colors",
                  !logoUrl && emoji === choice
                    ? "bg-foreground/10 ring-2 ring-foreground/40"
                    : "hover:bg-muted",
                )}
                aria-label={t("ob.emoji")}
                aria-pressed={!logoUrl && emoji === choice}
              >
                {choice}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <label
              htmlFor={id}
              className={cn(
                "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border bg-card px-2 text-[11px] font-semibold",
                busy && "pointer-events-none opacity-60",
              )}
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <ImagePlus className="size-3.5" />}
              {logoUrl ? t("ob.change") : t("ob.upload")}
            </label>
            <input
              ref={inputRef}
              id={id}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => void pick(e.target.files?.[0] ?? null)}
            />
            {logoUrl ? (
              <button
                type="button"
                onClick={() => onChange({ logoEmoji: emoji, logoUrl: null })}
                className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] font-semibold text-muted-foreground hover:bg-muted"
              >
                <Trash2 className="size-3.5" /> {t("ob.remove")}
              </button>
            ) : null}
          </div>
        </div>
      </div>
      <p className="text-[10.5px] leading-snug text-muted-foreground">{hint ?? t("ob.logoHint")}</p>
    </div>
  );
}
