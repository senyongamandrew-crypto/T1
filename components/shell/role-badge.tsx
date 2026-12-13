import { Boxes, ClipboardCheck, ShieldCheck, ShieldHalf, UserRound } from "lucide-react";
import type { UserRole } from "@/lib/domain";
import { cn } from "@/lib/utils";

const ROLE_STYLE: Record<UserRole, { className: string; Icon: typeof ShieldCheck }> = {
  owner: {
    className: "bg-brand-soft text-brand-ink border-brand/40",
    Icon: ShieldCheck,
  },
  manager: {
    className: "bg-info/12 text-info border-info/30",
    Icon: ShieldHalf,
  },
  cashier: {
    className: "bg-secondary text-secondary-foreground border-border",
    Icon: UserRound,
  },
  stock_clerk: {
    className: "bg-warning/12 text-warning border-warning/30",
    Icon: Boxes,
  },
  auditor: {
    className: "bg-muted text-muted-foreground border-border",
    Icon: ClipboardCheck,
  },
};

export function RoleBadge({
  role,
  label,
  className,
  withIcon = true,
}: {
  role: UserRole;
  label: string;
  className?: string;
  withIcon?: boolean;
}) {
  const { className: tone, Icon } = ROLE_STYLE[role];
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.08em]",
        tone,
        className,
      )}
    >
      {withIcon && <Icon className="size-3" />}
      {label}
    </span>
  );
}
