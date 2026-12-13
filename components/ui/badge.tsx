import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs font-semibold uppercase tracking-wide transition-colors [&_svg]:size-3",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-border text-foreground",
        brand: "border-transparent bg-brand text-brand-foreground",
        success:
          "border-transparent bg-success/12 text-success dark:bg-success/20",
        warning:
          "border-transparent bg-warning/12 text-warning dark:bg-warning/20",
        danger:
          "border-transparent bg-destructive/12 text-destructive dark:bg-destructive/20",
        info: "border-transparent bg-info/12 text-info dark:bg-info/20",
        muted: "border-transparent bg-muted text-muted-foreground",
        mtn: "border-transparent bg-mtn/22 text-[#7a5a00] dark:text-mtn",
        airtel: "border-transparent bg-airtel/12 text-airtel",
        bank: "border-transparent bg-bank/12 text-bank dark:bg-bank/20",
      },
      size: {
        default: "text-2xs",
        sm: "px-1 py-0 text-[10px]",
        lg: "px-2 py-1 text-[11px]",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, size, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}

export { Badge, badgeVariants };
