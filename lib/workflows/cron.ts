/**
 * Five-field cron expressions with time zones (AI-03): "minute hour day-of-month month day-of-week".
 *
 *   nextCronRun("0 9 * * 1-5", "Europe/London", new Date())  // next weekday 09:00 London time
 *
 * Supports `*`, lists `1,15`, ranges `1-5`, steps `*\/15` and `10-40/10`, month and weekday names
 * (JAN…DEC, SUN…SAT; 0 and 7 are Sunday) and the macros @hourly @daily @weekly @monthly @yearly.
 * Like Vixie cron, when both day-of-month and day-of-week are restricted a day matches either.
 *
 * Time zones use Intl only (no tz database of our own). We search in the zone's wall-clock time and
 * convert each candidate to an instant:
 *  - a wall time skipped by a spring-forward gap (e.g. 02:30 in New York in March) runs at the same
 *    wall time shifted by the gap (03:30), i.e. right after the clocks change, once;
 *  - a wall time that happens twice in an autumn fall-back runs once, at the first occurrence.
 */

export interface CronSchedule {
  minutes: Set<number>;
  hours: Set<number>;
  daysOfMonth: Set<number>;
  months: Set<number>;
  daysOfWeek: Set<number>;
  domRestricted: boolean;
  dowRestricted: boolean;
}

export class CronParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CronParseError";
  }
}

const MACROS: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *",
};

const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const DAY_NAMES = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

function parseValue(raw: string, min: number, max: number, names: string[] | null, nameOffset: number, label: string): number {
  const upper = raw.toUpperCase();
  if (names) {
    const i = names.indexOf(upper);
    if (i !== -1) return i + nameOffset;
  }
  if (!/^\d+$/.test(raw)) throw new CronParseError(`"${raw}" is not a valid ${label}`);
  const n = Number(raw);
  if (n < min || n > max) throw new CronParseError(`${label} must be between ${min} and ${max} (got ${n})`);
  return n;
}

function parseField(field: string, min: number, max: number, label: string, names: string[] | null = null, nameOffset = 0): Set<number> {
  const out = new Set<number>();
  if (!field) throw new CronParseError(`Missing ${label}`);
  for (const part of field.split(",")) {
    const [rangePart, stepPart, extra] = part.split("/");
    if (extra !== undefined) throw new CronParseError(`"${part}" has more than one step`);
    let step = 1;
    if (stepPart !== undefined) {
      if (!/^\d+$/.test(stepPart) || Number(stepPart) < 1) throw new CronParseError(`"${stepPart}" is not a valid step`);
      step = Number(stepPart);
    }
    let start: number;
    let end: number;
    if (rangePart === "*") {
      start = min;
      end = max;
    } else if (rangePart.includes("-")) {
      const [a, b] = rangePart.split("-");
      start = parseValue(a, min, max, names, nameOffset, label);
      end = parseValue(b, min, max, names, nameOffset, label);
      if (end < start) throw new CronParseError(`Range "${rangePart}" ends before it starts`);
    } else {
      start = parseValue(rangePart, min, max, names, nameOffset, label);
      end = stepPart !== undefined ? max : start;
    }
    for (let v = start; v <= end; v += step) out.add(v);
  }
  return out;
}

export function parseCron(expression: string): CronSchedule {
  const trimmed = expression.trim().replace(/\s+/g, " ");
  const expanded = MACROS[trimmed.toLowerCase()] ?? trimmed;
  const fields = expanded.split(" ");
  if (fields.length !== 5) throw new CronParseError("A schedule needs 5 fields: minute hour day-of-month month day-of-week");
  const [mi, ho, dom, mo, dow] = fields;
  const daysOfWeek = parseField(dow, 0, 7, "day of week", DAY_NAMES, 0);
  if (daysOfWeek.has(7)) {
    daysOfWeek.delete(7);
    daysOfWeek.add(0);
  }
  return {
    minutes: parseField(mi, 0, 59, "minute"),
    hours: parseField(ho, 0, 23, "hour"),
    daysOfMonth: parseField(dom, 1, 31, "day of month"),
    months: parseField(mo, 1, 12, "month", MONTH_NAMES, 1),
    daysOfWeek,
    domRestricted: dom !== "*" && !dom.startsWith("*/"),
    dowRestricted: dow !== "*" && !dow.startsWith("*/"),
  };
}

export function isValidCron(expression: string): boolean {
  try {
    parseCron(expression);
    return true;
  } catch {
    return false;
  }
}

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// ── Time zone arithmetic with Intl ──────────────────────────────────────────

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset of `tz` from UTC at `instant`, in minutes (e.g. -240 for New York in summer). */
export function tzOffsetMinutes(instant: Date, tz: string): number {
  const parts = formatterFor(tz).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour") % 24, get("minute"), get("second"));
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return Math.round((asUtc - truncated) / 60_000);
}

/** The wall-clock time in `tz` at `instant`, as a Date whose UTC fields are the wall-clock fields. */
export function toWallTime(instant: Date, tz: string): Date {
  return new Date(instant.getTime() + tzOffsetMinutes(instant, tz) * 60_000);
}

/**
 * The instant at which the wall clock in `tz` shows `wall` (UTC fields = wall fields). Ambiguous wall
 * times resolve to the first occurrence; wall times inside a gap shift forward by the gap.
 */
export function fromWallTime(wall: Date, tz: string): Date {
  return wallTimeInstants(wall, tz)[0];
}

/** Every instant showing `wall` in `tz`, earliest first (two during a fall-back, the shifted one in a gap). */
export function wallTimeInstants(wall: Date, tz: string): Date[] {
  const w = wall.getTime();
  // Two candidate offsets: the one just before and just after (DST changes are ≤ a few hours).
  const before = tzOffsetMinutes(new Date(w - 6 * 3600_000), tz);
  const after = tzOffsetMinutes(new Date(w + 6 * 3600_000), tz);
  const candidates = [...new Set([before, after])]
    .map((off) => new Date(w - off * 60_000))
    .filter((c) => toWallTime(c, tz).getTime() === w)
    .sort((a, b) => a.getTime() - b.getTime());
  if (candidates.length > 0) return candidates;
  // Gap: no instant shows this wall time. Use the offset in force before the gap, which lands the
  // same distance past the change (02:30 → 03:30 when clocks jump 02:00 → 03:00).
  return [new Date(w - before * 60_000)];
}

const MAX_SEARCH_DAYS = 366 * 5;

function dayMatches(s: CronSchedule, wall: Date): boolean {
  const domOk = s.daysOfMonth.has(wall.getUTCDate());
  const dowOk = s.daysOfWeek.has(wall.getUTCDay());
  if (s.domRestricted && s.dowRestricted) return domOk || dowOk;
  if (s.domRestricted) return domOk;
  if (s.dowRestricted) return dowOk;
  return true;
}

/**
 * The first run strictly after `after`, or null when the expression never matches (e.g. "0 0 30 2 *").
 * Throws CronParseError for an invalid expression and RangeError for an unknown time zone.
 */
export function nextCronRun(expression: string | CronSchedule, timeZone = "UTC", after: Date = new Date()): Date | null {
  const s = typeof expression === "string" ? parseCron(expression) : expression;
  if (!isValidTimeZone(timeZone)) throw new RangeError(`Unknown time zone "${timeZone}"`);

  // Start at the next whole minute in wall time.
  const startWall = toWallTime(after, timeZone);
  const cur = new Date(Math.floor(startWall.getTime() / 60_000) * 60_000 + 60_000);
  const limit = cur.getTime() + MAX_SEARCH_DAYS * 86_400_000;

  while (cur.getTime() < limit) {
    if (!s.months.has(cur.getUTCMonth() + 1)) {
      cur.setUTCMonth(cur.getUTCMonth() + 1, 1);
      cur.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!dayMatches(s, cur)) {
      cur.setUTCDate(cur.getUTCDate() + 1);
      cur.setUTCHours(0, 0, 0, 0);
      continue;
    }
    if (!s.hours.has(cur.getUTCHours())) {
      cur.setUTCHours(cur.getUTCHours() + 1, 0, 0, 0);
      continue;
    }
    if (!s.minutes.has(cur.getUTCMinutes())) {
      cur.setUTCMinutes(cur.getUTCMinutes() + 1, 0, 0);
      continue;
    }
    // The first occurrence after `after` (the second one only matters when `after` sits between them).
    const instant = wallTimeInstants(cur, timeZone).find((i) => i.getTime() > after.getTime());
    if (instant) return instant;
    cur.setUTCMinutes(cur.getUTCMinutes() + 1, 0, 0);
  }
  return null;
}

const DAY_LABEL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A short human description for common shapes; falls back to the expression itself. */
export function describeCron(expression: string, timeZone = "UTC"): string {
  let s: CronSchedule;
  try {
    s = parseCron(expression);
  } catch {
    return expression;
  }
  const tz = timeZone === "UTC" ? "UTC" : timeZone.split("/").pop()?.replace(/_/g, " ") ?? timeZone;
  const single = (set: Set<number>) => (set.size === 1 ? [...set][0] : null);
  const minute = single(s.minutes);
  const hour = single(s.hours);
  const all = (set: Set<number>, n: number) => set.size === n;
  if (minute !== null && all(s.hours, 24) && !s.domRestricted && !s.dowRestricted && all(s.months, 12)) {
    return minute === 0 ? "Every hour" : `Every hour at :${String(minute).padStart(2, "0")}`;
  }
  if (minute !== null && hour !== null && all(s.months, 12)) {
    const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")} ${tz}`;
    if (!s.domRestricted && !s.dowRestricted) return `Every day at ${time}`;
    if (!s.domRestricted && s.dowRestricted) {
      const days = [...s.daysOfWeek].sort();
      if (days.join(",") === "1,2,3,4,5") return `Weekdays at ${time}`;
      return `Every ${days.map((d) => DAY_LABEL[d]).join(", ")} at ${time}`;
    }
    if (s.domRestricted && !s.dowRestricted && s.daysOfMonth.size === 1) return `Monthly on day ${[...s.daysOfMonth][0]} at ${time}`;
  }
  return `${expression} (${tz})`;
}
