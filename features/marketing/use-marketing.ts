"use client";

/**
 * The session, in the shape the marketing writes need.
 *
 * One place builds `MarketingCtx`, so a screen cannot invent a business id or
 * forget which branch a reward was issued at. The gate is resolved here too, and
 * re-resolved by every write in `lib/db/marketing.ts` — the hook decides what to
 * *draw*, the write path decides what may *happen*.
 */

import * as React from "react";
import { useSession } from "@/components/providers/session-provider";
import { marketingAccess, marketingSettingsOf, type MarketingAccess } from "@/lib/marketing/gate";
import type { MarketingCtx } from "@/lib/db/marketing";
import type { Business, MarketingSettings } from "@/types/domain";

export type MarketingSession = {
  ready: boolean;
  business: Business | null;
  branchId: string | null;
  access: MarketingAccess;
  /** Null until there is a business to write against. */
  ctx: MarketingCtx | null;
  settings: ReturnType<typeof marketingSettingsOf> | null;
  marketing: MarketingSettings;
};

export function useMarketing(): MarketingSession {
  const { ready, business, branch, role, staff } = useSession();

  return React.useMemo(() => {
    const access = marketingAccess({ business, role });
    const ctx: MarketingCtx | null =
      business && staff
        ? {
            business_id: business.id,
            branch_id: branch?.id ?? null,
            staff: { id: staff.id, full_name: staff.full_name },
            role,
          }
        : null;
    return {
      ready,
      business: business ?? null,
      branchId: branch?.id ?? null,
      access,
      ctx,
      settings: business ? marketingSettingsOf(business) : null,
      marketing: business?.settings?.marketing ?? {},
    };
  }, [ready, business, branch, role, staff]);
}
