/**
 * `{{ }}` templating for workflow steps (AI-03).
 *
 *   renderTemplate("New docs in {{ trigger.sourceName }}: {{ steps.summary.text | truncate: 200 }}", ctx)
 *
 * - A path walks own properties only: `trigger.*` (the trigger payload), `steps.<key>.*` (an earlier
 *   step's output), `workflow.*`, `run.*`, `now`. Unknown paths render as "" (never throw), so a
 *   missing optional value can't fail a run. `__proto__`, `constructor` and `prototype` never resolve.
 * - A string that is exactly one `{{ expr }}` keeps the value's type (number, boolean, array…), so a
 *   field such as `priority: "{{ trigger.priority }}"` stays a number.
 * - Filters: `default: "x"`, `truncate: N`, `json`, `upper`, `lower`, `trim`, `length`, `join: ", "`.
 * Rendering is pure string substitution: nothing is evaluated as code.
 */

export type TemplateContext = Record<string, unknown>;

const EXPR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;
const WHOLE_RE = /^\s*\{\{\s*([^{}]+?)\s*\}\}\s*$/;
const BLOCKED = new Set(["__proto__", "constructor", "prototype"]);
/** Keep a rendered field from growing without bound (e.g. a huge step output inside a Slack message). */
export const MAX_RENDERED_LENGTH = 100_000;

/** Split "a.b[0].c" / a["b c"] into segments. */
export function parsePath(path: string): string[] | null {
  const segments: string[] = [];
  const re = /([A-Za-z_$][\w$-]*)|\[(\d+)\]|\[\s*"([^"]*)"\s*\]|\[\s*'([^']*)'\s*\]|(\.)/g;
  let lastIndex = 0;
  let expectSegment = true;
  let m: RegExpExecArray | null;
  const trimmed = path.trim();
  while ((m = re.exec(trimmed))) {
    if (m.index !== lastIndex) return null;
    lastIndex = re.lastIndex;
    if (m[5]) {
      if (expectSegment) return null;
      expectSegment = true;
      continue;
    }
    const seg = m[1] ?? m[2] ?? m[3] ?? m[4] ?? "";
    if (!expectSegment && m[1]) return null;
    segments.push(seg);
    expectSegment = false;
  }
  if (lastIndex !== trimmed.length || segments.length === 0 || expectSegment) return null;
  return segments;
}

export function lookupPath(ctx: unknown, path: string): unknown {
  const segments = parsePath(path);
  if (!segments) return undefined;
  let current: unknown = ctx;
  for (const seg of segments) {
    if (BLOCKED.has(seg)) return undefined;
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") {
      if (typeof current === "string" && seg === "length") return current.length;
      return undefined;
    }
    if (Array.isArray(current) && seg === "length") {
      current = current.length;
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(current, seg)) return undefined;
    current = (current as Record<string, unknown>)[seg];
  }
  return current;
}

/** Split on "|" outside quotes. */
function splitPipes(expr: string): string[] {
  const parts: string[] = [];
  let buf = "";
  let quote: string | null = null;
  for (const ch of expr) {
    if (quote) {
      if (ch === quote) quote = null;
      buf += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === "|") {
      parts.push(buf.trim());
      buf = "";
    } else {
      buf += ch;
    }
  }
  parts.push(buf.trim());
  return parts;
}

function literal(raw: string | undefined): unknown {
  if (raw === undefined) return undefined;
  const v = raw.trim();
  if (/^".*"$/.test(v) || /^'.*'$/.test(v)) return v.slice(1, -1);
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if (v === "true") return true;
  if (v === "false") return false;
  return v;
}

export function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value instanceof Date) return value.toISOString();
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function applyFilter(value: unknown, filter: string): unknown {
  const colon = filter.indexOf(":");
  const name = (colon === -1 ? filter : filter.slice(0, colon)).trim().toLowerCase();
  const arg = colon === -1 ? undefined : literal(filter.slice(colon + 1));
  switch (name) {
    case "default":
      return value === undefined || value === null || value === "" ? arg : value;
    case "truncate": {
      const n = typeof arg === "number" && arg > 0 ? Math.floor(arg) : 200;
      const s = stringify(value);
      return s.length > n ? `${s.slice(0, Math.max(0, n - 1))}…` : s;
    }
    case "json":
      return JSON.stringify(value ?? null);
    case "upper":
      return stringify(value).toUpperCase();
    case "lower":
      return stringify(value).toLowerCase();
    case "trim":
      return stringify(value).trim();
    case "length":
      return Array.isArray(value) ? value.length : stringify(value).length;
    case "join":
      return Array.isArray(value) ? value.map(stringify).join(typeof arg === "string" ? arg : ", ") : stringify(value);
    default:
      return value;
  }
}

/** Evaluate one `{{ … }}` body: a path, or a quoted literal, followed by filters. */
export function evaluateExpression(expr: string, ctx: TemplateContext): unknown {
  const [head, ...filters] = splitPipes(expr);
  let value: unknown = /^["'].*["']$/.test(head) || /^-?\d+(\.\d+)?$/.test(head) ? literal(head) : lookupPath(ctx, head);
  for (const f of filters) if (f) value = applyFilter(value, f);
  return value;
}

/** Render a string. A string that is exactly one expression returns the raw value. */
export function renderTemplate(template: string, ctx: TemplateContext): unknown {
  const whole = WHOLE_RE.exec(template);
  if (whole) return evaluateExpression(whole[1], ctx);
  const out = template.replace(EXPR_RE, (_m, expr: string) => stringify(evaluateExpression(expr, ctx)));
  return out.length > MAX_RENDERED_LENGTH ? out.slice(0, MAX_RENDERED_LENGTH) : out;
}

/** Render every string inside a value (objects and arrays recursively). Keys are not rendered. */
export function renderValue<T = unknown>(value: T, ctx: TemplateContext, depth = 0): T {
  if (depth > 20) return value;
  if (typeof value === "string") return renderTemplate(value, ctx) as T;
  if (Array.isArray(value)) return value.map((v) => renderValue(v, ctx, depth + 1)) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (BLOCKED.has(k)) continue;
      out[k] = renderValue(v, ctx, depth + 1);
    }
    return out as T;
  }
  return value;
}

/** True when the string contains a `{{ }}` expression. */
export function hasTemplate(value: string): boolean {
  return /\{\{[^{}]+\}\}/.test(value);
}

// ── Conditions (the `condition` step and event-trigger filters) ─────────────

export const CONDITION_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "greater_than",
  "less_than",
  "is_empty",
  "is_not_empty",
  "is_true",
  "is_false",
] as const;
export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const CONDITION_LABELS: Record<ConditionOperator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  contains: "contains",
  not_contains: "does not contain",
  greater_than: "is greater than",
  less_than: "is less than",
  is_empty: "is empty",
  is_not_empty: "is not empty",
  is_true: "is true",
  is_false: "is false",
};

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === "object") return Object.keys(v as object).length === 0;
  return false;
}

function truthy(v: unknown): boolean {
  if (typeof v === "string") return !["", "false", "0", "no", "off"].includes(v.trim().toLowerCase());
  if (Array.isArray(v)) return v.length > 0;
  return Boolean(v);
}

/** Compare already-rendered values. Text comparisons ignore case and surrounding spaces. */
export function compareValues(left: unknown, operator: ConditionOperator, right?: unknown): boolean {
  const l = stringify(left).trim().toLowerCase();
  const r = stringify(right).trim().toLowerCase();
  switch (operator) {
    case "equals":
      return l === r;
    case "not_equals":
      return l !== r;
    case "contains":
      return Array.isArray(left) ? left.some((x) => stringify(x).trim().toLowerCase() === r) : l.includes(r);
    case "not_contains":
      return Array.isArray(left) ? !left.some((x) => stringify(x).trim().toLowerCase() === r) : !l.includes(r);
    case "greater_than":
    case "less_than": {
      const a = Number(stringify(left));
      const b = Number(stringify(right));
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      return operator === "greater_than" ? a > b : a < b;
    }
    case "is_empty":
      return isEmpty(left);
    case "is_not_empty":
      return !isEmpty(left);
    case "is_true":
      return truthy(left);
    case "is_false":
      return !truthy(left);
    default:
      return false;
  }
}

/** Render both sides, then compare. */
export function evaluateCondition(
  cond: { left: string; operator: ConditionOperator; right?: string | null },
  ctx: TemplateContext
): boolean {
  const left = renderTemplate(cond.left, ctx);
  const right = cond.right === undefined || cond.right === null ? undefined : renderTemplate(cond.right, ctx);
  return compareValues(left, cond.operator, right);
}
