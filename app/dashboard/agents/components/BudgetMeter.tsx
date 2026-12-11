import { budgetShare, budgetTone, formatUsd } from "@/lib/preview/agents";
import { cn } from "@/lib/utils";

/** Thin spend bar: warning from 80% of the budget, error once it is reached. */
export function BudgetMeter({ spentUsd, budgetUsd, compact = false, className }: { spentUsd: number; budgetUsd: number; compact?: boolean; className?: string }) {
  const tone = budgetTone(spentUsd, budgetUsd);
  const pct = Math.min(100, Math.round(budgetShare(spentUsd, budgetUsd) * 100));
  return (
    <span className={cn("agx-meter", compact && "agx-meter--compact", className)} data-tone={tone}>
      <span className="agx-meter__text">
        <span className="agx-meter__spent">{formatUsd(spentUsd)}</span>
        <span className="agx-meter__of"> of {formatUsd(budgetUsd, 0)}</span>
      </span>
      <span
        className="agx-meter__bar"
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-label={`${pct}% of the monthly budget used`}
      >
        <span style={{ width: `${pct}%` }} />
      </span>
    </span>
  );
}
