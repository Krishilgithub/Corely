"use client";

import { useEffect, useState } from "react";
import { UsageMeter, type UsageMeterSegment } from "@/components/ui/arc/usage-meter";
import { apiFetch } from "@/lib/client-api";
import type { HomeSource } from "../../dashboard-data";

interface Meter {
  resource: string;
  used: number;
  limit: number | null;
}

/** Sources shown by name; the rest of the workspace's documents go under "Other sources". */
const NAMED = 3;

/**
 * Indexed documents against the plan's document limit, split by source (Arc UsageMeter).
 * The total and limit come from /api/billing/usage, the same numbers the limit checks use. Only
 * sources this person can see are named; everything else, including sources they can't read, is
 * "Other sources". Shows nothing on plans without a document limit or while loading.
 */
export default function PlanUsageMeter({ sources }: { sources: HomeSource[] }) {
  const [meter, setMeter] = useState<Meter | null>(null);

  useEffect(() => {
    let alive = true;
    apiFetch<{ meters: Meter[] }>("/api/billing/usage")
      .then((d) => {
        if (alive) setMeter(d.meters.find((m) => m.resource === "documents") ?? null);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  if (!meter || meter.limit === null) return null;

  const named = [...sources]
    .filter((s) => s.documents > 0)
    .sort((a, b) => b.documents - a.documents)
    .slice(0, NAMED);
  const segments: UsageMeterSegment[] = named.map((s) => ({ id: s.id, label: s.name, value: s.documents }));
  const other = meter.used - named.reduce((sum, s) => sum + s.documents, 0);
  if (other > 0) segments.push({ id: "other", label: "Other sources", value: other });
  if (segments.length === 0) segments.push({ id: "none", label: "Documents", value: 0 });

  return (
    <div className="hm-plan-usage">
      <UsageMeter label="Indexed documents on your plan" segments={segments} limit={meter.limit} unit="docs" decimals={0} warnAt={0.8} />
    </div>
  );
}
