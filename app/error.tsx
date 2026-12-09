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
