"use client";

import { cn } from "@/lib/utils";
import { useSession } from "@/components/providers/session-provider";
import type { Business } from "@/types/domain";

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

/**
 * The tenant's own mark.
 *
 * An uploaded logo wins, then the emoji the owner picked during onboarding, and
 * only when a business has neither does the Hax tile stand in. This is the one
 * place the shell asks "who am I?", so a second business in the switcher shows
 * its own face instead of the platform's.
 */
export function BusinessMark({
  business,
  size = 36,
  className,
}: {
  business?: Business | null;
  size?: number;
  className?: string;
}) {
  const { business: active } = useSession();
  const tenant = business ?? active;

  if (tenant?.logo_url) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={tenant.logo_url}
        alt=""
        className={cn("shrink-0 rounded-[10px] object-cover ring-1 ring-black/5", className)}
        style={{ width: size, height: size }}
      />
    );
  }

  if (tenant?.logo_emoji) {
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-[10px] bg-brand/15 ring-1 ring-brand/25",
          className,
        )}
        style={{ width: size, height: size, fontSize: size * 0.54 }}
        aria-hidden
      >
        {tenant.logo_emoji}
      </span>
    );
  }

  return <BrandMark size={size} className={className} />;
}
