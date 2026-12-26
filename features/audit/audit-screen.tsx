"use client";

/**
 * The audit trail — append-only, and the screen says so.
 *
 * There is no edit button, no delete button and no "clear" because the table has
 * no update or delete path anywhere in the app (`lib/db/audit.ts` only inserts).
 * The SQL side enforces it too: `audit_logs` has a trigger that refuses UPDATE
 * and DELETE. An audit log you can tidy up is not an audit log.
 *
 * Filters are deliberately crude — who, what broad family of actions, and a
 * free-text search over the labels and record ids — because the person reading
 * this is answering one question: "who took that money out of the drawer?"
 */
import * as React from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { Download, Lock, ScrollText, Search, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { useSession } from "@/components/providers/session-provider";
import { useI18n } from "@/lib/i18n/provider";
import { getDb } from "@/lib/db";
import { ugx } from "@/lib/format";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/shell/app-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { AuditAction } from "@/lib/domain";
import type { AuditLog } from "@/types/domain";
import type { TranslationKey } from "@/lib/i18n";

type Family = "all" | "staff" | "pin" | "sessions" | "sales" | "stock" | "other";

const FAMILIES: Record<Exclude<Family, "all">, AuditAction[]> = {
  // Access control first: it is the family this release is about.
  staff: ["staff_change", "permission_override"],
  pin: ["pin_login", "pin_failed", "password_failed", "password_change"],
  sessions: ["session_start", "session_end"],
  sales: ["insert", "void", "refund"],
  stock: ["stock_adjustment"],
  other: ["update", "delete", "approval", "price_change", "shift_close", "cash_variance"],
};

const familyLabel: Record<Family, TranslationKey> = {
  all: "audit.filterAll",
  staff: "audit.staffChange",
  pin: "audit.pin",
  sessions: "audit.sessions",
  sales: "audit.sales",
  stock: "audit.stock",
  other: "audit.ops",
};

const PAGE = 60;

export function AuditScreen() {
  const { t } = useI18n();
  const { business, staffList } = useSession();
  const [family, setFamily] = React.useState<Family>("all");
  const [who, setWho] = React.useState<string>("");
  const [query, setQuery] = React.useState("");
  const [limit, setLimit] = React.useState(PAGE);

  const rows = useLiveQuery(async () => {
    if (!business?.id) return [] as AuditLog[];
    const all = await getDb().audit_logs.where("business_id").equals(business.id).toArray();
    // Newest first; `created_at` is ISO so a string compare is a date compare.
    return all.sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
  }, [business?.id]);

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (rows ?? []).filter((row) => {
      if (family !== "all" && !FAMILIES[family].includes(row.action)) return false;
      if (who && row.actor_id !== who) return false;
      if (!needle) return true;
      return (
        row.entity_label?.toLowerCase().includes(needle) ||
        row.record_id?.toLowerCase().includes(needle) ||
        row.actor_name?.toLowerCase().includes(needle) ||
        row.table_name.toLowerCase().includes(needle)
      );
    });
  }, [rows, family, who, query]);

  const shown = filtered.slice(0, limit);
  const nameOf = (id: string | null | undefined) =>
    id ? staffList.find((s) => s.id === id)?.full_name ?? null : null;

  function exportCsv() {
    const head = ["when", "action", "staff", "role", "label", "table", "record", "device", "session", "approved_by"];
    const lines = filtered.map((row) =>
      [
        row.created_at,
        row.action,
        row.actor_name,
        row.actor_role,
        row.entity_label ?? "",
        row.table_name,
        row.record_id ?? "",
        row.device_id ?? "",
        row.session_id ?? "",
        row.approved_by_name ?? "",
      ]
        .map((cell) => `"${String(cell).replace(/"/g, '""')}"`)
        .join(","),
    );
    const blob = new Blob([[head.join(","), ...lines].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `hax-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success(t("audit.exported"), { description: `${filtered.length}` });
  }

  return (
    <div className="space-y-3.5">
      <PageHeader title={t("audit.title")} subtitle={t("audit.subtitle")} />

      <section className="hax-card overflow-hidden">
        <header className="flex flex-wrap items-center gap-2 border-b px-3.5 py-2.5">
          <h2 className="flex items-center gap-2 font-display text-[13px] font-bold">
            <ScrollText className="size-4 text-muted-foreground" />
            {t("audit.count", { count: filtered.length })}
          </h2>
          <Badge variant="muted" size="sm" className="inline-flex items-center gap-1">
            <Lock className="size-2.5" />
            {t("audit.locked")}
          </Badge>
          <Button variant="outline" size="sm" className="ml-auto h-7 px-2 text-[10.5px]" onClick={exportCsv}>
            <Download className="size-3" />
            {t("audit.export")}
          </Button>
        </header>

        <div className="space-y-2 border-b bg-muted/20 px-3.5 py-2.5">
          <div className="flex flex-wrap gap-1">
            {(Object.keys(familyLabel) as Family[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setFamily(key)}
                className={cn(
                  "rounded-full border px-2.5 py-1 text-[10.5px] font-semibold transition-colors",
                  family === key
                    ? "border-foreground bg-foreground text-background"
                    : "bg-card text-muted-foreground hover:border-foreground/40",
                )}
              >
                {t(familyLabel[key])}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t("common.search")}
                className="h-8 pl-7 text-[12px]"
              />
            </div>
            <select
              value={who}
              onChange={(e) => setWho(e.target.value)}
              className="h-8 rounded-lg border bg-background px-2 text-[11.5px]"
              aria-label={t("audit.filterStaff")}
            >
              <option value="">{t("audit.filterStaff")}: {t("audit.filterAll")}</option>
              {Array.from(new Set((rows ?? []).map((r) => r.actor_id).filter(Boolean))).map((id) => (
                <option key={id} value={id}>
                  {nameOf(id) ?? id}
                </option>
              ))}
            </select>
          </div>
        </div>

        {shown.length === 0 ? (
          <p className="px-3.5 py-6 text-center text-[11.5px] text-muted-foreground">{t("audit.empty")}</p>
        ) : (
          <ul className="divide-y">
            {shown.map((row) => (
              <li key={row.id} className="px-3.5 py-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-[12px] font-semibold">{row.entity_label ?? row.table_name}</p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] text-muted-foreground">
                      <span className="font-semibold text-foreground/80">{row.actor_name}</span>
                      <span>· {t(`role.${row.actor_role}` as "role.owner")}</span>
                      <span>· {new Date(row.created_at).toLocaleString(undefined, { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                      {row.device_id && <span>· {row.device_id.slice(0, 10)}</span>}
                      {row.session_id && <span>· {t("audit.session", { id: row.session_id.slice(-6) })}</span>}
                    </p>
                    {row.approved_by_name && (
                      <p className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-success">
                        <ShieldCheck className="size-2.5" />
                        {t("audit.approvedBy", { name: row.approved_by_name })}
                      </p>
                    )}
                    {valueDiff(row) && (
                      <p className="mt-0.5 truncate text-[10px] tabular text-muted-foreground">{valueDiff(row)}</p>
                    )}
                  </div>
                  <Badge variant={toneOf(row.action)} size="sm" className="shrink-0">
                    {row.action}
                  </Badge>
                </div>
              </li>
            ))}
          </ul>
        )}

        {filtered.length > shown.length && (
          <div className="border-t p-2.5">
            <Button variant="outline" size="sm" className="w-full" onClick={() => setLimit((n) => n + PAGE)}>
              {filtered.length - shown.length} more
            </Button>
          </div>
        )}
      </section>
    </div>
  );
}

function toneOf(action: AuditAction) {
  if (action === "delete" || action === "void" || action === "pin_failed" || action === "password_failed") {
    return "danger" as const;
  }
  if (action === "insert" || action === "pin_login" || action === "session_start") return "success" as const;
  if (action === "approval" || action === "permission_override") return "brand" as const;
  return "muted" as const;
}

/** The money that moved, when the row is about money — the first number anyone looks for. */
function valueDiff(row: AuditLog): string | null {
  const before = row.before;
  const after = row.after;
  if (!before && !after) return null;
  const parts: string[] = [];
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  for (const key of keys) {
    const a = (before ?? {})[key];
    const b = (after ?? {})[key];
    if (a === b) continue;
    if (typeof b === "number" && typeof a === "number") {
      parts.push(`${key}: ${ugx(a)} → ${ugx(b)}`);
    } else if (typeof b !== "object") {
      parts.push(`${key}: ${String(a ?? "—")} → ${String(b ?? "—")}`);
    }
    if (parts.length === 2) break;
  }
  return parts.length ? parts.join(" · ") : null;
}
