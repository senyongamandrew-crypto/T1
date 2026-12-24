"use client";

import { cn } from "@/lib/utils";
import { useSession } from "@/components/providers/session-provider";
import type { Business } from "@/types/domain";
import {
  HAX_BLUE,
  HAX_BOX,
  HAX_ICON_PLACEMENT,
  HAX_PRIMITIVES,
  HAX_YELLOW,
  type HaxPrimitive,
} from "./hax-art";

/**
 * The Hax mark, drawn from the same geometry as the installed app's icon.
 *
 * `scripts/brand-source.mjs` owns the drawing; `npm run brand:assets` writes the
 * SVG files, the PNG icon set *and* the primitives below, so the smile in the
 * sidebar is the same curve as the one on a home screen. Nothing here is
 * hand-fitted — an inline mark also means no request, no flash of a missing
 * image, and crisp edges on any display.
 */

const TILE = 512;
/** Corner radius of the icon tile, in the 512 grid the app icon is drawn on. */
const TILE_RADIUS = 112;

/** Draw a subset of the mark: `hax` + smile, or the whole lockup with `pos`. */
function Art({ letter, part }: { letter: string; part?: HaxPrimitive["part"] }) {
  return (
    <>
      {HAX_PRIMITIVES.filter((p) => !part || p.part === part).map((p, i) => {
        const stroke = p.role === "smile" ? HAX_YELLOW : letter;
        return p.kind === "circle" ? (
          <circle
            key={i}
            cx={p.cx}
            cy={p.cy}
            r={p.r}
            stroke={stroke}
            strokeWidth={p.width}
            transform={p.transform}
          />
        ) : (
          <path
            key={i}
            d={p.d}
            stroke={stroke}
            strokeWidth={p.width}
            transform={p.transform}
          />
        );
      })}
    </>
  );
}

/** The icon files' own placement, so the inline tile matches them exactly. */
const IN_TILE = `translate(${HAX_ICON_PLACEMENT.tx} ${HAX_ICON_PLACEMENT.ty}) scale(${HAX_ICON_PLACEMENT.scale})`;

/**
 * The square mark: the app icon, inline.
 *
 * Used wherever a tile is needed — the sidebar, the control panel, a business
 * with no logo of its own — so the thing on the home screen and the thing in the
 * header are recognisably one app.
 */
export function BrandMark({
  size = 36,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      viewBox={`0 0 ${TILE} ${TILE}`}
      width={size}
      height={size}
      aria-hidden
      focusable="false"
      className={cn("block shrink-0", className)}
    >
      <rect width={TILE} height={TILE} rx={TILE_RADIUS} fill={HAX_BLUE} />
      <g
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        transform={IN_TILE}
      >
        <Art letter="#FFFFFF" />
      </g>
    </svg>
  );
}

/**
 * The horizontal lockup, for a light surface or a dark one.
 *
 * Sized by height: the wordmark's own proportions set the width, so it never
 * stretches. `part="hax"` drops the `pos`, which is what a narrow sidebar or a
 * small header can carry without the last three letters turning into a smudge.
 */
export function HaxWordmark({
  height = 34,
  tone = "color",
  part,
  className,
}: {
  height?: number;
  tone?: "color" | "white";
  part?: HaxPrimitive["part"];
  className?: string;
}) {
  const { x, y, w, h } = HAX_BOX;
  return (
    <svg
      viewBox={`${x} ${y} ${w} ${h}`}
      height={height}
      width={(height * w) / h}
      role="img"
      aria-label={part === "hax" ? "Hax" : "Hax POS"}
      className={cn("block shrink-0 overflow-visible", className)}
    >
      <g fill="none" strokeLinecap="round" strokeLinejoin="round">
        <Art letter={tone === "white" ? "#FFFFFF" : HAX_BLUE} part={part} />
      </g>
    </svg>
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
          "inline-flex shrink-0 items-center justify-center rounded-md bg-brand-soft ring-1 ring-brand/15",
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
