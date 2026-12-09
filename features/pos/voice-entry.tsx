"use client";

import * as React from "react";
import { Check, Mic, MicOff, Sparkles, Trash2, TriangleAlert } from "lucide-react";
import { toast } from "sonner";
import { useI18n } from "@/lib/i18n/provider";
import { parseVoiceOrder, type ParsedLine } from "@/lib/pos/parse-voice";
import { ugxPlain } from "@/lib/format";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { ProductSellingUnit } from "@/types/domain";
import type { PosProduct } from "./use-pos-data";

type SpeechRecognitionLike = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: any) => void) | null;
  onerror: ((e: any) => void) | null;
  onend: (() => void) | null;
};

function getRecognition(): SpeechRecognitionLike | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  const Ctor = (w.SpeechRecognition ?? w.webkitSpeechRecognition) as
    | (new () => SpeechRecognitionLike)
    | undefined;
  return Ctor ? new Ctor() : null;
}

export function VoiceEntryDialog({
  open,
  onOpenChange,
  products,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  products: PosProduct[];
  onAdd: (
    lines: {
      product: PosProduct;
      unit: ProductSellingUnit | null;
      quantity: number;
      unitPrice: number;
    }[],
  ) => void;
}) {
  const { t, language, speechLocale } = useI18n();
  const [transcript, setTranscript] = React.useState("");
  const [listening, setListening] = React.useState(false);
  const [supported, setSupported] = React.useState<boolean | null>(null);
  const [lines, setLines] = React.useState<ParsedLine<PosProduct>[]>([]);
  const recog = React.useRef<SpeechRecognitionLike | null>(null);

  React.useEffect(() => {
    setSupported(getRecognition() !== null);
  }, []);

  React.useEffect(() => {
    if (!open) {
      recog.current?.stop();
      setListening(false);
    }
  }, [open]);

  const parse = React.useCallback(
    (text: string) => {
      const parsed = parseVoiceOrder(text, products);
      setLines(parsed);
      if (parsed.length === 0) toast.error(t("pos.voiceNothing"));
      return parsed;
    },
    [products, t],
  );

  function toggleMic() {
    if (listening) {
      recog.current?.stop();
      setListening(false);
      return;
    }
    const recognition = recog.current ?? getRecognition();
    if (!recognition) {
      setSupported(false);
      return;
    }
    recog.current = recognition;
    // Dictation follows the reader's language when the device has an engine for
    // it; otherwise English is the closest thing a Ugandan phone understands.
    recognition.lang = speechLocale ?? "en-UG";
    recognition.interimResults = true;
    recognition.continuous = false;
    recognition.onresult = (event: any) => {
      let text = "";
      for (let i = 0; i < event.results.length; i++) text += `${event.results[i][0].transcript} `;
      setTranscript(text.trim());
    };
    recognition.onerror = () => {
      setListening(false);
      toast.error(t("pos.voiceUnsupported"));
    };
    recognition.onend = () => {
      setListening(false);
    };
    try {
      recognition.start();
      setListening(true);
    } catch {
      setListening(false);
    }
  }

  const matched = lines.filter((l) => l.product);
  const addable = matched.length > 0;

  function commit() {
    const payload = matched.map((l) => ({
      product: l.product!,
      // The spoken package ("2 sacks", "three half-kilos") decides the price:
      // a sack is not a half-kilo, and the till must never guess that it is.
      unit: l.unit ?? l.product!.sell_unit,
      quantity: l.quantity,
      unitPrice: l.unitPrice ?? l.unit?.retail_price ?? l.product!.sell_price,
    }));
    onAdd(payload);
    toast.success(t("pos.voiceAdd", { count: payload.length }), {
      description: transcript,
    });
    setTranscript("");
    setLines([]);
    onOpenChange(false);
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-7 items-center justify-center rounded-lg bg-brand-soft text-brand-ink">
              <Mic className="size-4" />
            </span>
            {t("pos.voiceTitle")}
          </DialogTitle>
          <DialogDescription>{t("pos.voiceHint")}</DialogDescription>
        </DialogHeader>

        {/* microphone ------------------------------------------------------ */}
        <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-3">
          <button
            type="button"
            onClick={toggleMic}
            disabled={supported === false}
            aria-label={listening ? t("pos.voiceStop") : t("pos.voiceStart")}
            className={cn(
              "relative flex size-14 shrink-0 items-center justify-center rounded-full transition-all",
              listening
                ? "bg-destructive text-white ring-4 ring-destructive/20"
                : "bg-brand text-brand-foreground hover:brightness-105",
              supported === false && "opacity-40",
            )}
          >
            {listening && (
              <span className="absolute inset-0 rounded-full ring-2 ring-destructive/30" aria-hidden />
            )}
            {listening ? <MicOff className="size-6" /> : <Mic className="size-6" />}
          </button>
          <div className="min-w-0 flex-1">
            <div className="text-[12px] font-bold">
              {listening ? t("pos.voiceListening") : t("pos.voiceStart")}
            </div>
            <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
              {transcript || t("pos.voiceExample")}
            </div>
            <div className="mt-0.5 truncate text-[9.5px] font-semibold uppercase tracking-wide text-muted-foreground/70">
              {speechLocale
                ? t("pos.voiceLangOk", { lang: language.native })
                : t("pos.voiceNoLang", { lang: language.native })}
            </div>
          </div>
        </div>

        {supported === false && (
          <p className="flex items-start gap-1.5 rounded-lg bg-warning/10 p-2 text-[10.5px] leading-snug text-warning">
            <TriangleAlert className="mt-px size-3.5 shrink-0" />
            {t("pos.voiceUnsupported")}
          </p>
        )}

        {/* typed fallback -------------------------------------------------- */}
        <div>
          <Label htmlFor="voice-text">{t("pos.voiceTypeLabel")}</Label>
          <div className="mt-1.5 flex gap-1.5">
            <Input
              id="voice-text"
              value={transcript}
              onChange={(e) => setTranscript(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  parse(transcript);
                }
              }}
              placeholder={t("pos.voiceExample")}
              className="h-11"
            />
            <Button type="button" variant="outline" onClick={() => parse(transcript)} className="shrink-0">
              {t("pos.voiceParse")}
            </Button>
          </div>
        </div>

        {/* parsed result --------------------------------------------------- */}
        {lines.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-muted-foreground">
              <Sparkles className="size-3" />
              {t("pos.voiceHeard")}
            </div>
            <ul className="space-y-1.5">
              {lines.map((line, idx) => (
                <li
                  key={`${line.raw}-${idx}`}
                  className={cn(
                    "flex items-center gap-2 rounded-lg border p-2",
                    line.product ? "bg-card" : "border-warning/40 bg-warning/[0.06]",
                  )}
                >
                  <span className="w-7 shrink-0 text-center font-display text-[12px] font-bold tabular">
                    {line.quantity}×
                  </span>
                  <div className="min-w-0 flex-1">
                    {line.product ? (
                      <>
                        <div className="truncate text-[12px] font-semibold leading-tight">
                          {line.product.name}
                        </div>
                        <div className="mt-0.5 text-[10px] text-muted-foreground">
                          {line.unit ? (
                            <span className="font-semibold text-brand-ink">{line.unit.unit_name} · </span>
                          ) : null}
                          {ugxPlain(line.unitPrice ?? line.unit?.retail_price ?? line.product.sell_price)}
                          {line.unitPrice ? ` · ${t("pos.voiceSpokenPrice")}` : ""}
                          <span className="ml-1 opacity-60">“{line.raw}”</span>
                        </div>
                      </>
                    ) : (
                      <select
                        aria-label={t("pos.voiceChoose")}
                        defaultValue=""
                        onChange={(e) => {
                          const picked = products.find((p) => p.id === e.target.value);
                          if (!picked) return;
                          setLines((prev) =>
                            prev.map((l, i) => (i === idx ? { ...l, product: picked, confidence: 1 } : l)),
                          );
                        }}
                        className="h-8 w-full rounded border border-input bg-card px-1.5 text-[11.5px]"
                      >
                        <option value="">{t("pos.voiceChoose")} — “{line.phrase}”</option>
                        {products.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                    className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    aria-label={t("common.remove")}
                  >
                    <Trash2 className="size-3" />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="flex-1">
            {t("common.cancel")}
          </Button>
          <Button onClick={commit} disabled={!addable} className="flex-1">
            <Check className="size-4" />
            {t("pos.voiceAdd", { count: matched.length })}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
