"use client";

/**
 * A wrong turn, in the shop's own language.
 *
 * Next's default 404 is an English dev page. A shopkeeper who mistypes a link
 * or opens last month's bookmark should land somewhere that still looks like
 * their shop and can take them back in one tap.
 */

import Link from "next/link";
import { Compass } from "lucide-react";
import { useSession } from "@/components/providers/session-provider";
import { useSafeT } from "@/lib/i18n/provider";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  const t = useSafeT();
  const { can } = useSession();
  const home = can("sale.create") ? "/sell" : "/home";

  return (
    <div className="flex min-h-[70dvh] items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-lg border bg-card p-6 text-center">
        <span className="mx-auto flex size-11 items-center justify-center rounded-lg bg-muted">
          <Compass className="size-5 text-muted-foreground" />
        </span>
        <h1 className="mt-3 font-display text-base font-bold">{t("nf.title")}</h1>
        <p className="mt-1 text-[12px] leading-snug text-muted-foreground">{t("nf.body")}</p>
        <Button asChild className="mt-4 w-full">
          <Link href={home}>{t("nf.home")}</Link>
        </Button>
      </div>
    </div>
  );
}
