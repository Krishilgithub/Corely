import { formatUsd } from "@/lib/preview/agents";

/** Running total per day of the month (1-based index 0 = day 1), from spend per UTC day. */
/** Round gridlines (0, 50, 100…) with the top one at or above `max`. */
export function niceScale(max: number): { top: number; ticks: number[] } {
  const raw = max / 3;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((v) => v >= raw) ?? 10 * mag;
  const count = Math.ceil(max / step);
  const ticks = Array.from({ length: count + 1 }, (_, i) => i * step);
  return { top: count * step, ticks };
}

export function cumulativeByDay(daily: { day: string; costUsd: number }[], daysElapsed: number, monthPrefix: string): number[] {
  const byDay = new Map(daily.filter((d) => d.day.startsWith(monthPrefix)).map((d) => [Number(d.day.slice(8, 10)), d.costUsd]));
  const out: number[] = [];
  let total = 0;
  for (let d = 1; d <= daysElapsed; d++) {
    total += byDay.get(d) ?? 0;
    out.push(Math.round(total * 100) / 100);
  }
  return out;
}

const W = 720;
const H = 220;
const PAD = { l: 56, r: 16, t: 16, b: 28 };

/**
 * Month-to-date spend as a running total, a dashed forecast to the month's end at the current
 * daily rate, and the budget as a horizontal line. Plain SVG, no chart library.
 */
export function SpendForecast({
  cumulative,
  daysInMonth,
  forecastUsd,
  budgetUsd,
  monthLabel,
}: {
  cumulative: number[];
  daysInMonth: number;
  forecastUsd: number | null;
  budgetUsd: number | null;
  monthLabel: string;
}) {
  const spent = cumulative.at(-1) ?? 0;
  const { top, ticks } = niceScale(Math.max(1, spent, forecastUsd ?? 0, budgetUsd ?? 0));
  const x = (day: number) => PAD.l + ((day - 1) / Math.max(1, daysInMonth - 1)) * (W - PAD.l - PAD.r);
  const y = (usd: number) => PAD.t + (1 - usd / top) * (H - PAD.t - PAD.b);
  const line = cumulative.map((v, i) => `${i === 0 ? "M" : "L"}${x(i + 1).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const area = cumulative.length ? `${line} L${x(cumulative.length).toFixed(1)} ${y(0)} L${x(1).toFixed(1)} ${y(0)} Z` : "";
  const over = budgetUsd !== null && forecastUsd !== null && forecastUsd > budgetUsd;
  const days = [1, 8, 15, 22, daysInMonth];

  return (
    <svg className="bud-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Spend in ${monthLabel}: ${formatUsd(spent)} so far${forecastUsd !== null ? `, about ${formatUsd(forecastUsd, 0)} forecast by the end of the month` : ""}${budgetUsd !== null ? ` against a ${formatUsd(budgetUsd, 0)} budget` : ""}.`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} className="bud-chart__grid" />
          <text x={PAD.l - 8} y={y(t) + 4} textAnchor="end" className="bud-chart__tick">
            {formatUsd(t, 0)}
          </text>
        </g>
      ))}
      {days.map((d) => (
        <text key={d} x={x(d)} y={H - 8} textAnchor="middle" className="bud-chart__tick">
          {d}
        </text>
      ))}
      {budgetUsd !== null && (
        <g>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(budgetUsd)} y2={y(budgetUsd)} className="bud-chart__budget" data-over={over || undefined} />
          <text x={W - PAD.r} y={y(budgetUsd) - 6} textAnchor="end" className="bud-chart__label" data-over={over || undefined}>
            Budget {formatUsd(budgetUsd, 0)}
          </text>
        </g>
      )}
      {area && <path d={area} className="bud-chart__area" />}
      {line && <path d={line} className="bud-chart__line" />}
      {forecastUsd !== null && cumulative.length > 0 && cumulative.length < daysInMonth && (
        <g>
          <line x1={x(cumulative.length)} y1={y(spent)} x2={x(daysInMonth)} y2={y(forecastUsd)} className="bud-chart__forecast" data-over={over || undefined} />
          <circle cx={x(daysInMonth)} cy={y(forecastUsd)} r={3.5} className="bud-chart__end" data-over={over || undefined} />
        </g>
      )}
      {cumulative.length > 0 && <circle cx={x(cumulative.length)} cy={y(spent)} r={4} className="bud-chart__now" />}
    </svg>
  );
}
