/**
 * Small server-rendered pages for connect flows that need input before (or instead of) an OAuth
 * redirect: the WhatsApp Business manual connect form and the Zendesk subdomain prompt. The Sources
 * catalog links to `connectPath` with a full-page navigation, so these pages are served by the
 * connect routes themselves. Everything is escaped; no scripts; light and dark themes follow the OS.
 *
 * Why an interstitial instead of a 302 after a form: the site CSP has `form-action 'self'`, and
 * browsers apply it to redirects that follow a form submission. A page that continues with
 * `<meta http-equiv="refresh">` (plus a visible link) is an ordinary navigation.
 */
import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth-server";
import { Permissions } from "@/lib/rbac";
import { sourcesRedirect } from "@/lib/oauth-state";
import { brandDark, brandLight } from "@/lib/theme/brand-tokens";

/** Signed in with sources:write? Otherwise the redirect to send (login, or Sources with ?error=forbidden). */
export async function requireConnectUser(
  provider: string
): Promise<{ ok: true; user: Awaited<ReturnType<typeof requirePermission>> } | { ok: false; response: NextResponse }> {
  try {
    return { ok: true, user: await requirePermission(Permissions.SOURCES_WRITE) };
  } catch (err) {
    if (err instanceof Error && err.message.startsWith("Forbidden")) return { ok: false, response: sourcesRedirect({ error: "forbidden", provider }) };
    return { ok: false, response: new NextResponse(null, { status: 307, headers: { Location: `/login?next=${encodeURIComponent("/dashboard/sources")}` } }) };
  }
}

export interface ConnectField {
  name: string;
  label: string;
  type?: "text" | "password";
  placeholder?: string;
  help?: string;
  value?: string;
  required?: boolean;
  pattern?: string;
  autocomplete?: string;
  inputMode?: "text" | "numeric";
}

export type ConnectSection =
  | {
      kind: "form";
      heading?: string;
      description?: string;
      action: string;
      method: "GET" | "POST";
      hidden?: Record<string, string>;
      fields: ConnectField[];
      submit: string;
    }
  | { kind: "links"; heading?: string; description?: string; links: Array<{ href: string; label: string; primary?: boolean }> }
  | { kind: "details"; heading: string; description?: string; rows: Array<{ label: string; value: string; code?: boolean }>; steps?: string[] };

export interface ConnectPageOptions {
  title: string;
  intro?: string;
  notices?: Array<{ tone: "info" | "error" | "success"; text: string }>;
  sections?: ConnectSection[];
  /** Continue to this URL at once (meta refresh), with a visible link as a fallback. */
  continueTo?: { href: string; label: string };
  status?: number;
}

export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLES = `
:root{--bg:#FAFAFA;--surface:#FFFFFF;--text:#171717;--muted:#525252;--faint:#737373;--border:#E5E5E5;--strong:#D4D4D4;--accent:${brandLight.fill};--accent-hover:${brandLight.hover};--accent-text:${brandLight.text};--accent-fg:${brandLight.fg};--wash:${brandLight.soft};--err:#B42318;--err-wash:#FEF3F2;--ok:#067647;--ok-wash:#ECFDF3;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#0B0B0D;--surface:#131316;--text:#FAFAFA;--muted:#C9C9D1;--faint:#A1A1AA;--border:#242426;--strong:#3A3A42;--accent:${brandDark.fill};--accent-hover:${brandDark.hover};--accent-text:${brandDark.text};--accent-fg:${brandDark.fg};--wash:${brandDark.wash};--err:#F97066;--err-wash:rgba(240,68,56,.12);--ok:#47CD89;--ok-wash:rgba(23,178,106,.12)}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:15px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:560px;margin:0 auto;padding:40px 16px 64px}
.brand{font-weight:600;letter-spacing:-.01em;color:var(--muted);font-size:14px;margin-bottom:24px}
h1{font-size:22px;line-height:1.3;margin:0 0 8px;letter-spacing:-.01em}h2{font-size:15px;margin:0 0 4px}
p{margin:0 0 12px;color:var(--muted)}.card{background:var(--surface);border:1px solid var(--border);border-radius:12px;padding:20px;margin-top:16px}
label{display:block;font-weight:500;font-size:14px;margin:14px 0 6px}
input{width:100%;font:inherit;color:var(--text);background:var(--surface);border:1px solid var(--strong);border-radius:8px;padding:9px 11px}
input:focus{outline:2px solid var(--accent);outline-offset:1px;border-color:var(--accent)}
.help{font-size:13px;color:var(--faint);margin-top:4px}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font:inherit;font-weight:500;font-size:14px;border-radius:8px;padding:9px 16px;border:1px solid var(--strong);background:var(--surface);color:var(--text);text-decoration:none;cursor:pointer;min-height:40px}
.btn--primary{background:var(--accent);border-color:var(--accent);color:var(--accent-fg)}.btn--primary:hover{background:var(--accent-hover)}
.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
.notice{border-radius:8px;padding:10px 12px;margin-top:16px;font-size:14px}
.notice--info{background:var(--wash);color:var(--text)}.notice--error{background:var(--err-wash);color:var(--err)}.notice--success{background:var(--ok-wash);color:var(--ok)}
dl{margin:8px 0 0;display:grid;grid-template-columns:minmax(0,1fr);gap:10px}dt{font-size:13px;color:var(--faint)}dd{margin:2px 0 0;word-break:break-all}
code{font:13px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--bg);border:1px solid var(--border);border-radius:6px;padding:2px 6px}
ol{margin:12px 0 0;padding-left:20px;color:var(--muted)}li{margin:4px 0}
.back{display:inline-block;margin-top:24px;color:var(--accent-text);font-size:14px;text-decoration:none}
`;

function field(f: ConnectField): string {
  const id = `f-${f.name}`;
  return `<label for="${id}">${escapeHtml(f.label)}</label>
<input id="${id}" name="${escapeHtml(f.name)}" type="${f.type ?? "text"}"${f.value ? ` value="${escapeHtml(f.value)}"` : ""}${
    f.placeholder ? ` placeholder="${escapeHtml(f.placeholder)}"` : ""
  }${f.required ? " required" : ""}${f.pattern ? ` pattern="${escapeHtml(f.pattern)}"` : ""} autocomplete="${escapeHtml(f.autocomplete ?? "off")}"${
    f.inputMode ? ` inputmode="${f.inputMode}"` : ""
  } spellcheck="false">
${f.help ? `<div class="help">${escapeHtml(f.help)}</div>` : ""}`;
}

function section(s: ConnectSection): string {
  const head = `${"heading" in s && s.heading ? `<h2>${escapeHtml(s.heading)}</h2>` : ""}${s.description ? `<p>${escapeHtml(s.description)}</p>` : ""}`;
  if (s.kind === "form") {
    const hidden = Object.entries(s.hidden ?? {})
      .map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`)
      .join("");
    return `<form class="card" method="${s.method.toLowerCase()}" action="${escapeHtml(s.action)}">${head}${hidden}${s.fields.map(field).join("")}
<div class="actions"><button class="btn btn--primary" type="submit">${escapeHtml(s.submit)}</button></div></form>`;
  }
  if (s.kind === "links") {
    const links = s.links.map(l => `<a class="btn${l.primary ? " btn--primary" : ""}" href="${escapeHtml(l.href)}">${escapeHtml(l.label)}</a>`).join("");
    return `<div class="card">${head}<div class="actions">${links}</div></div>`;
  }
  const rows = s.rows.map(r => `<div><dt>${escapeHtml(r.label)}</dt><dd>${r.code ? `<code>${escapeHtml(r.value)}</code>` : escapeHtml(r.value)}</dd></div>`).join("");
  const steps = s.steps?.length ? `<ol>${s.steps.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ol>` : "";
  return `<div class="card">${head}<dl>${rows}</dl>${steps}</div>`;
}

export function renderConnectPage(opts: ConnectPageOptions): string {
  const refresh = opts.continueTo ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(opts.continueTo.href)}">` : "";
  const notices = (opts.notices ?? []).map(n => `<div class="notice notice--${n.tone}" role="${n.tone === "error" ? "alert" : "status"}">${escapeHtml(n.text)}</div>`).join("");
  const cont = opts.continueTo
    ? `<div class="actions"><a class="btn btn--primary" href="${escapeHtml(opts.continueTo.href)}">${escapeHtml(opts.continueTo.label)}</a></div>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><meta name="referrer" content="no-referrer">${refresh}<title>${escapeHtml(opts.title)} · Noviant</title><style>${STYLES}</style></head>
<body><main><div class="brand">Noviant</div><h1>${escapeHtml(opts.title)}</h1>${opts.intro ? `<p>${escapeHtml(opts.intro)}</p>` : ""}${notices}${cont}${(opts.sections ?? [])
    .map(section)
    .join("")}<a class="back" href="/dashboard/sources">← Back to Sources</a></main></body></html>`;
}

export function connectPageResponse(opts: ConnectPageOptions): NextResponse {
  return new NextResponse(renderConnectPage(opts), {
    status: opts.status ?? 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex",
    },
  });
}
