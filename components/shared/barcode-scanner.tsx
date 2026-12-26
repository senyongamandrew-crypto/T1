"use client";

/**
 * The one barcode scanner in Hax.
 *
 * The till and the stock room are the same shop and the same stickers, so they
 * share this component and the same database field (`product_units.barcode`,
 * compared through `lib/inventory/barcode.ts`). A cartridge of 24 bottles and a
 * single bottle are two packs, two prices and two labels; whichever screen reads
 * the sticker, it resolves to the same pack.
 *
 * What the counter asked for, and what this does:
 *
 *   · **The rear camera, straight away** — `facingMode: "environment"`, not a
 *     text box with a placeholder barcode in it.
 *   · **EAN-13, EAN-8, UPC-A, Code 128 and QR.** A shop's stock is a mix:
 *     imported drinks (EAN-13), small hardware (EAN-8), US-imported cosmetics
 *     (UPC-A), and its own printed shelf labels (Code 128 / QR).
 *   · **A torch** for the back of a container at 6pm.
 *   · **A beep and a buzz** on every read, so the cashier can look at the
 *     customer instead of the screen — and a different buzz when the code is
 *     not in the catalogue.
 *   · **Continuous mode** with a per-barcode cooldown: holding one item in front
 *     of the lens must not ring it up five times.
 *   · **A manual field** at the bottom for a label the scanner cannot read.
 *   · **No dependency on the network** — decoding happens on the phone. Native
 *     `BarcodeDetector` where the browser has it; ZXing loaded on demand where
 *     it does not (desktop Chrome, iOS).
 */

import * as React from "react";
import { Flashlight, FlashlightOff, Keyboard, Loader2, ScanLine } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { SCAN_FORMATS } from "@/lib/inventory/barcode";
import { cn } from "@/lib/utils";

/** What the consumer wants to know about a read. */
export type ScanFeedback = "ok" | "error";

/**
 * Returning `false` (or resolving to it) means "I could not use that code" —
 * the scanner then buzzes the error tone and keeps the camera open. Anything
 * else is a success: beep, buzz, and continue if `continuous`.
 */
export type ScanHandler = (code: string, format: ScanFormatName) => boolean | void | Promise<boolean | void>;

export type ScanFormatName = (typeof SCAN_FORMATS)[number] | string;

/* -------------------------------------------------------------------------- */
/* Feedback — sound and touch                                                  */
/* -------------------------------------------------------------------------- */

let audio: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audio) audio = new Ctor();
  // A phone that has been asleep suspends the context; a scan is a gesture.
  if (audio.state === "suspended") void audio.resume().catch(() => undefined);
  return audio;
}

/**
 * A short two-tone confirmation (or a flat refusal), synthesised so the app
 * carries no audio file and works offline. Best-effort: a browser that refuses
 * audio must never break a scan.
 */
export function scanSound(feedback: ScanFeedback = "ok"): void {
  const ctx = audioContext();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const tones: { at: number; hz: number; ms: number }[] =
      feedback === "ok"
        ? [
            { at: now, hz: 1_760, ms: 0.06 },
            { at: now + 0.07, hz: 2_350, ms: 0.07 },
          ]
        : [
            { at: now, hz: 320, ms: 0.12 },
            { at: now + 0.14, hz: 240, ms: 0.16 },
          ];
    for (const tone of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = feedback === "ok" ? "square" : "sawtooth";
      osc.frequency.value = tone.hz;
      gain.gain.setValueAtTime(0.0001, tone.at);
      gain.gain.exponentialRampToValueAtTime(0.06, tone.at + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, tone.at + tone.ms);
      osc.connect(gain).connect(ctx.destination);
      osc.start(tone.at);
      osc.stop(tone.at + tone.ms + 0.02);
    }
  } catch {
    /* audio is a nicety, not a requirement */
  }
}

/** A buzz the cashier can feel through a phone in a pocket. */
export function scanHaptic(feedback: ScanFeedback = "ok"): void {
  if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return;
  try {
    navigator.vibrate(feedback === "ok" ? 40 : [30, 60, 30]);
  } catch {
    /* same */
  }
}

export function scanFeedback(feedback: ScanFeedback = "ok"): void {
  scanSound(feedback);
  scanHaptic(feedback);
}

/* -------------------------------------------------------------------------- */
/* Decoding                                                                    */
/* -------------------------------------------------------------------------- */

type DetectorLike = {
  detect: (source: HTMLVideoElement) => Promise<{ rawValue: string; format: string }[]>;
};

type DetectorCtor = new (options?: { formats?: string[] }) => DetectorLike;

function nativeDetector(): DetectorLike | null {
  if (typeof window === "undefined") return null;
  const ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (!ctor) return null;
  try {
    return new ctor({ formats: [...SCAN_FORMATS] });
  } catch {
    try {
      // Some builds expose the API with a narrower format list.
      return new ctor();
    } catch {
      return null;
    }
  }
}

const COOLDOWN_MS = 1_100;

export type BarcodeScannerProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called for every read. Return `false` to signal "not in the catalogue". */
  onScan: ScanHandler;
  title: string;
  hint?: string;
  /** Keep the camera open after a successful read. Default true. */
  continuous?: boolean;
  /** Per-barcode cooldown so one held item is one scan. Default 1.1s. */
  cooldownMs?: number;
  /** Rendered under the viewfinder — running cart total, last item, etc. */
  children?: React.ReactNode;
  /** Extra actions beside the manual-entry row (e.g. "Done"). */
  footer?: React.ReactNode;
  manualLabel: string;
  manualPlaceholder?: string;
  manualAddLabel: string;
  torchLabel: string;
  cameraDeniedLabel: string;
  className?: string;
};

export function BarcodeScanner({
  open,
  onOpenChange,
  onScan,
  title,
  hint,
  continuous = true,
  cooldownMs = COOLDOWN_MS,
  children,
  footer,
  manualLabel,
  manualPlaceholder,
  manualAddLabel,
  torchLabel,
  cameraDeniedLabel,
  className,
}: BarcodeScannerProps) {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const loopRef = React.useRef<number | null>(null);
  const zxingRef = React.useRef<{ stop?: () => void; reset?: () => void } | null>(null);
  const lastRef = React.useRef<{ code: string; at: number }>({ code: "", at: 0 });
  const busyRef = React.useRef(false);
  /** The handler lives in a ref so the camera effect never restarts on re-render. */
  const handlerRef = React.useRef(onScan);
  handlerRef.current = onScan;

  const [status, setStatus] = React.useState<"idle" | "starting" | "live" | "denied" | "error">("idle");
  const [torchOn, setTorchOn] = React.useState(false);
  const [torchAvailable, setTorchAvailable] = React.useState(false);
  const [manual, setManual] = React.useState("");
  const [manualOpen, setManualOpen] = React.useState(false);
  const [lastRead, setLastRead] = React.useState<string | null>(null);

  const deliver = React.useCallback(
    async (raw: string, format: string) => {
      const code = raw.replace(/[\u0000-\u001f\u007f]/g, "").trim();
      if (!code || busyRef.current) return;
      const now = Date.now();
      // The same label inside the cooldown is the item still under the lens.
      if (lastRef.current.code === code && now - lastRef.current.at < cooldownMs) return;
      lastRef.current = { code, at: now };
      busyRef.current = true;
      setLastRead(code);
      try {
        const accepted = await handlerRef.current(code, format);
        if (accepted === false) {
          scanFeedback("error");
          return;
        }
        scanFeedback("ok");
        if (!continuous) onOpenChange(false);
      } finally {
        // A tiny hold keeps a single physical label from being read twice by two
        // decoders (native and ZXing) within the same frame.
        window.setTimeout(() => {
          busyRef.current = false;
        }, 250);
      }
    },
    [continuous, cooldownMs, onOpenChange],
  );

  /* Camera lifecycle ------------------------------------------------------- */
  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setStatus("starting");
    setTorchOn(false);
    setTorchAvailable(false);
    setManual("");
    setManualOpen(false);
    setLastRead(null);

    const start = async () => {
      if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
        setStatus("error");
        return;
      }
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
      } catch {
        if (!cancelled) setStatus("denied");
        return;
      }
      if (cancelled) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      video.setAttribute("playsinline", "true");
      video.muted = true;
      try {
        await video.play();
      } catch {
        /* autoplay with a muted stream is allowed; if not, the frame still shows */
      }
      setStatus("live");

      const track = stream.getVideoTracks()[0];
      const capabilities = track?.getCapabilities?.() as { torch?: boolean } | undefined;
      setTorchAvailable(Boolean(capabilities?.torch));

      const detector = nativeDetector();
      if (detector) {
        const tick = async () => {
          if (cancelled || !videoRef.current || videoRef.current.readyState < 2) {
            loopRef.current = window.setTimeout(tick, 220);
            return;
          }
          try {
            const found = await detector.detect(videoRef.current);
            const hit = found.find((row) => row.rawValue.trim().length > 0);
            if (hit) await deliver(hit.rawValue, hit.format);
          } catch {
            /* a frame that will not decode is normal */
          }
          if (!cancelled) loopRef.current = window.setTimeout(tick, 220);
        };
        loopRef.current = window.setTimeout(tick, 400);
        return;
      }

      // No native detector (desktop Chrome, iOS Safari): decode with ZXing,
      // imported only when it is actually needed so the app stays small.
      try {
        const { BrowserMultiFormatReader } = await import("@zxing/browser");
        const { BarcodeFormat, DecodeHintType } = await import("@zxing/library");
        const hints = new Map();
        hints.set(DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.CODE_128,
          BarcodeFormat.QR_CODE,
        ]);
        const reader = new BrowserMultiFormatReader(hints as never);
        const controls = await reader.decodeFromStream(stream, video, (result) => {
          if (result) void deliver(result.getText(), String(result.getBarcodeFormat()));
        });
        zxingRef.current = controls as unknown as { stop?: () => void; reset?: () => void };
      } catch {
        if (!cancelled) setStatus("error");
      }
    };

    void start();

    return () => {
      cancelled = true;
      if (loopRef.current) window.clearTimeout(loopRef.current);
      loopRef.current = null;
      try {
        zxingRef.current?.stop?.();
      } catch {
        /* already stopped */
      }
      zxingRef.current = null;
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      busyRef.current = false;
      lastRef.current = { code: "", at: 0 };
    };
  }, [open, deliver]);

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({ advanced: [{ torch: next } as unknown as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setTorchAvailable(false);
    }
  };

  const submitManual = async () => {
    const code = manual.trim();
    if (!code) return;
    lastRef.current = { code: "", at: 0 };
    await deliver(code, "manual");
    setManual("");
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={cn("max-w-md gap-3 p-3", className)}>
        <DialogHeader className="space-y-0.5">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <ScanLine className="size-4 text-brand" />
            {title}
          </DialogTitle>
          {hint ? <DialogDescription className="text-[11.5px]">{hint}</DialogDescription> : null}
        </DialogHeader>

        {/* viewfinder ------------------------------------------------------ */}
        <div className="relative overflow-hidden rounded-xl border border-border bg-black">
          <video
            ref={videoRef}
            className="aspect-square w-full object-cover"
            playsInline
            muted
            aria-label={title}
          />
          {/* the reticle: a sky frame with a hairline through the middle */}
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="relative h-[42%] w-[78%] rounded-lg border-2 border-brand/80">
              <span className="absolute left-1/2 top-1/2 h-px w-full -translate-x-1/2 -translate-y-1/2 bg-brand/60" />
            </div>
          </div>

          {status !== "live" ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/80 px-6 text-center text-brand-foreground">
              {status === "starting" || status === "idle" ? (
                <>
                  <Loader2 className="size-5 animate-spin text-brand" />
                  <p className="text-[12px] font-medium">{title}</p>
                </>
              ) : (
                <>
                  <ScanLine className="size-5 text-warning" />
                  <p className="text-[12px] font-medium leading-snug">{cameraDeniedLabel}</p>
                </>
              )}
            </div>
          ) : null}

          <div className="absolute left-2 top-2 flex items-center gap-1.5">
            {torchAvailable ? (
              <button
                type="button"
                onClick={toggleTorch}
                aria-pressed={torchOn}
                title={torchLabel}
                aria-label={torchLabel}
                className={cn(
                  "flex h-10 w-10 items-center justify-center rounded-full border text-brand-foreground",
                  torchOn ? "border-brand bg-brand/90 text-brand-ink" : "border-white/30 bg-black/50",
                )}
              >
                {torchOn ? <Flashlight className="size-4" /> : <FlashlightOff className="size-4" />}
              </button>
            ) : null}
          </div>

          {lastRead ? (
            <div className="absolute inset-x-2 bottom-2 truncate rounded-md bg-black/70 px-2 py-1 text-center font-mono text-[11px] tabular text-brand-foreground">
              {lastRead}
            </div>
          ) : null}
        </div>

        {children}

        {/* manual fallback ------------------------------------------------ */}
        <div className="space-y-2">
          {manualOpen ? (
            <div className="flex items-center gap-1.5">
              <Input
                value={manual}
                onChange={(event) => setManual(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void submitManual();
                  }
                }}
                autoFocus
                inputMode="numeric"
                autoComplete="off"
                enterKeyHint="done"
                aria-label={manualLabel}
                placeholder={manualPlaceholder}
                className="h-11 font-mono text-[13px] tabular"
              />
              <Button type="button" onClick={() => void submitManual()} disabled={!manual.trim()} className="h-11">
                {manualAddLabel}
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setManualOpen(true)}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed px-2 py-2 text-[11px] font-semibold text-muted-foreground hover:bg-muted"
            >
              <Keyboard className="size-3.5" />
              {manualLabel}
            </button>
          )}
          {footer}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A sky-blue "scan" button that owns its own scanner. Used in the stock header,
 * in the intake drawer and beside the product form's barcode field, so there is
 * exactly one place that opens a camera.
 */
export function BarcodeScanButton({
  onScan,
  label,
  title,
  hint,
  continuous = false,
  manualLabel,
  manualAddLabel,
  manualPlaceholder,
  torchLabel,
  cameraDeniedLabel,
  variant = "outline",
  className,
  children,
}: {
  onScan: ScanHandler;
  label: React.ReactNode;
  title: string;
  hint?: string;
  continuous?: boolean;
  manualLabel: string;
  manualAddLabel: string;
  manualPlaceholder?: string;
  torchLabel: string;
  cameraDeniedLabel: string;
  variant?: "default" | "outline" | "ghost";
  className?: string;
  children?: React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button type="button" variant={variant} onClick={() => setOpen(true)} className={cn("gap-1.5", className)}>
        <ScanLine className="size-3.5" />
        {label}
      </Button>
      <BarcodeScanner
        open={open}
        onOpenChange={setOpen}
        onScan={onScan}
        title={title}
        hint={hint}
        continuous={continuous}
        manualLabel={manualLabel}
        manualAddLabel={manualAddLabel}
        manualPlaceholder={manualPlaceholder}
        torchLabel={torchLabel}
        cameraDeniedLabel={cameraDeniedLabel}
      >
        {children}
      </BarcodeScanner>
    </>
  );
}
