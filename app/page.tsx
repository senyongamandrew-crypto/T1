"use client";

/**
 * `/` is a doorway, not a screen: it sends the shop to its dashboard.
 *
 * Client-side on purpose. A server `redirect()` cannot be part of a static
 * export, and the Android build is exactly that — there is no server inside an
 * APK to issue a 307. The spinner is a single frame on a phone, and it also
 * gives the session provider the moment it needs before the shell mounts.
 */
import * as React from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";

export default function RootPage() {
  const router = useRouter();

  React.useEffect(() => {
    router.replace("/home");
  }, [router]);

  return (
    <div className="flex min-h-dvh items-center justify-center bg-background">
      <Loader2 className="size-5 animate-spin text-muted-foreground" aria-hidden />
    </div>
  );
}
