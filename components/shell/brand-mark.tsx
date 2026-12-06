import { cn } from "@/lib/utils";

/**
 * Hax mark: a gold tile with a cut "H" notch. Drawn with CSS only so it costs
 * zero network bytes and stays crisp at every size (PWA icon, header, splash).
 */
export function BrandMark({
  size = 36,
  className,
  showPulse = false,
}: {
  size?: number;
  className?: string;
  showPulse?: boolean;
}) {
  return (
    <span
      className={cn("relative inline-flex shrink-0 items-center justify-center", className)}
      style={{ width: size, height: size }}
      aria-hidden
    >
      {showPulse && (
        <span className="absolute inset-0 animate-pulse-ring rounded-[10px] bg-brand/50" />
      )}
      <span
        className="relative flex items-center justify-center rounded-[10px] bg-brand text-brand-foreground shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
        style={{ width: size, height: size }}
      >
        <span
          className="font-display font-bold leading-none tracking-tighter"
          style={{ fontSize: size * 0.56 }}
        >
          H
        </span>
        <span
          className="absolute bottom-[15%] right-[15%] rounded-[1px] bg-brand-foreground/85"
          style={{ width: size * 0.1, height: size * 0.1 }}
        />
      </span>
    </span>
  );
}

export function BrandLockup({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <BrandMark size={compact ? 32 : 38} />
      <div className="leading-none">
        <div className="font-display text-[19px] font-bold tracking-tight">hax</div>
        {!compact && (
          <div className="mt-1 text-[10px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            Business OS
          </div>
        )}
      </div>
    </div>
  );
}
