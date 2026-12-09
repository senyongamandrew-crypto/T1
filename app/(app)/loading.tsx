import { Skeleton } from "@/components/ui/skeleton";

/** Shown while a module's chunk and its first query land. */
export default function AppLoading() {
  return (
    <div className="space-y-3">
      <Skeleton className="h-7 w-40" />
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[86px] rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-[420px] rounded-lg" />
    </div>
  );
}
