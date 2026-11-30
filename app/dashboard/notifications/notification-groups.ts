import { differenceInCalendarDays, format, isSameYear } from "date-fns";

/** Label for the day a notification arrived: "Today", "Yesterday", a weekday this week, else a date. */
export function dayLabel(date: Date, now = new Date()): string {
  const diff = differenceInCalendarDays(now, date);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return format(date, "EEEE");
  return format(date, isSameYear(date, now) ? "EEEE, d MMMM" : "d MMMM yyyy");
}

/** Splits a newest-first list into day groups, keeping the order. */
export function groupByDay<T extends { createdAt: string }>(items: T[], now = new Date()): Array<{ label: string; items: T[] }> {
  const groups: Array<{ label: string; items: T[] }> = [];
  for (const item of items) {
    const label = dayLabel(new Date(item.createdAt), now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}
