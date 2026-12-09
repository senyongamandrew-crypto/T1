"use client";

/**
 * The last line of defence.
 *
 * Every screen in this app is client-side over an offline database, so one bad
 * row can throw mid-render. The shop must not see a stack trace: it gets a
 * plain explanation, the reference code to quote, and a retry that re-renders
 * the segment without reloading the app or losing the queue.
 */

import * as React from "react";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { useSafeT } from "@/lib/i18n/provider";
import { Button } from "@/components/ui/button";
import { getMeta } from "@/lib/db";
import { logHealth } from "@/lib/db/platform";
import { SESSION_META_KEY, type DemoSession } from "@/lib/db/seed";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const t = useSafeT();

  React.useEffect(() => {
    // Kept as a warning, not a thrown error: the boundary must not loop.
    console.warn("[hax] screen failed", error.message, error.digest ?? "");
    // And tell the platform. A crash a support desk never hears about is a crash
    // that happens every day in silence. The report is throttled and, if the
    // database itself is what failed, it simply does not get written.
    (async () => {
      try {
        const session = await getMeta<DemoSession>(SESSION_META_KEY);
        await logHealth({
          business_id: session?.business_id ?? null,
          device_id: session?.device_id ?? null,
          severity: "critical",
          summary: `App crash: ${error.message}`.slice(0, 500),
          detail: { digest: error.digest ?? null, stack: (error.stack ?? "").slice(0, 4_000) },
        });
      } catch {
        /* the boundary must never throw twice */
      }
    })();
  }, [error]);

  return (
    <div className="flex min-h-[70dvh] items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-lg border bg-card p-6 text-center">
        <span className="mx-auto flex size-11 items-center justify-center rounded-lg bg-destructive/10">
          <TriangleAlert className="size-5 text-destructive" />
        </span>
        <h1 className="mt-3 font-display text-base font-bold">{t("err.title")}</h1>
        <p className="mt-1 text-[12px] leading-snug text-muted-foreground">{t("err.body")}</p>
        {error.digest && (
          <p className="mt-2 font-mono text-[10px] text-muted-foreground">
            {t("err.digest", { digest: error.digest })}
          </p>
        )}
        <div className="mt-4 flex gap-2">
          <Button onClick={reset} className="flex-1">
            {t("err.retry")}
          </Button>
          <Button asChild variant="outline" className="flex-1">
            <Link href="/home">{t("nf.home")}</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
