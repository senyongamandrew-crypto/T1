import { CloudOff, WifiOff } from "lucide-react";

export const metadata = { title: "Offline" };

export default function OfflinePage() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center gap-4 bg-background p-6 text-center">
      <span className="flex size-16 items-center justify-center rounded-2xl bg-brand/15">
        <WifiOff className="size-7 text-foreground" />
      </span>
      <div>
        <h1 className="font-display text-xl font-bold tracking-tight">You are offline</h1>
        <p className="mx-auto mt-1.5 max-w-[34ch] text-sm leading-relaxed text-muted-foreground">
          This page was not saved on the phone yet. Every sale you already made is still safe in the
          Hax ledger and will sync when the network returns.
        </p>
      </div>
      <a
        href="/home"
        className="inline-flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground"
      >
        <CloudOff className="size-4" />
        Back to the shop
      </a>
    </main>
  );
}
