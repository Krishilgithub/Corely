/**
 * Digest email (HTML + plain text). Every value is escaped; links are http(s) only (lib/email.ts
 * safeUrl); in-app links go through appUrl. The unsubscribe link is a signed one-click token.
 */
import { appUrl } from "@/lib/app-url";
import { escapeHtml, renderLayout, safeUrl } from "@/lib/email";
import { DIGEST_SECTIONS, DIGEST_SECTION_LABELS } from "./prefs";
import type { Digest, DigestLink } from "./build";

function hrefOf(link: DigestLink): string | null {
  if (!link.href) return null;
  if (link.href.startsWith("/")) return appUrl(link.href);
  const safe = safeUrl(link.href);
  return safe === "#" ? null : safe;
}

function fmt(d: Date) {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

export function digestSubject(d: Digest): string {
  const name = d.workspaceName.replace(/[\r\n]+/g, " ").slice(0, 80);
  return d.total === 0 ? `Your Noviant digest for ${name}: nothing new` : `Your Noviant digest for ${name}: ${d.total} item${d.total === 1 ? "" : "s"}`;
}

export function renderDigestEmail(d: Digest, unsubscribeUrl: string, options: { preview?: boolean } = {}): { subject: string; html: string; text: string } {
  const subject = `${options.preview ? "[Preview] " : ""}${digestSubject(d)}`;
  const period = `${fmt(d.since)} – ${fmt(d.until)}`;
  const htmlSections: string[] = [];
  const textSections: string[] = [];

  for (const key of DIGEST_SECTIONS) {
    const items = d.sections[key];
    if (!items) continue;
    const label = DIGEST_SECTION_LABELS[key].label;
    if (items.length === 0) {
      htmlSections.push(`<h3 style="margin:24px 0 8px;font-size:15px;">${escapeHtml(label)}</h3><p style="color:#71717a;font-size:14px;margin:0;">Nothing new.</p>`);
      textSections.push(`${label}\n  Nothing new.`);
      continue;
    }
    const rows = items
      .map((it) => {
        const href = hrefOf(it);
        const title = href
          ? `<a href="${escapeHtml(href)}" style="color:#18181b;font-weight:600;text-decoration:none;">${escapeHtml(it.title)}</a>`
          : `<strong>${escapeHtml(it.title)}</strong>`;
        return `<li style="margin:0 0 12px;">${title}${it.detail ? `<div style="color:#3f3f46;font-size:14px;margin-top:2px;">${escapeHtml(it.detail)}</div>` : ""}${it.meta ? `<div style="color:#a1a1aa;font-size:12px;margin-top:2px;">${escapeHtml(it.meta)}</div>` : ""}</li>`;
      })
      .join("");
    htmlSections.push(`<h3 style="margin:24px 0 8px;font-size:15px;">${escapeHtml(label)}</h3><ul style="padding-left:18px;margin:0;">${rows}</ul>`);
    textSections.push(
      `${label}\n${items
        .map((it) => {
          const href = hrefOf(it);
          return `  - ${it.title}${it.detail ? `\n    ${it.detail}` : ""}${href ? `\n    ${href}` : ""}`;
        })
        .join("\n")}`
    );
  }

  const settings = appUrl("/dashboard/profile?tab=general#digest");
  const body = `<p style="color:#3f3f46;margin:0 0 8px;">Here is what changed in <strong>${escapeHtml(d.workspaceName)}</strong> (${escapeHtml(period)}), from what you can see in Noviant.</p>
    ${d.total === 0 ? `<p style="color:#71717a;">Nothing new in the sections you follow.</p>` : ""}
    ${htmlSections.join("\n")}
    <p style="color:#a1a1aa;font-size:12px;margin:24px 0 0;">You get this ${options.preview ? "preview because you asked for one" : "digest because it is turned on in your profile"}.
    <a href="${escapeHtml(safeUrl(settings))}" style="color:#71717a;">Change digest settings</a> ·
    <a href="${escapeHtml(safeUrl(unsubscribeUrl))}" style="color:#71717a;">Unsubscribe</a></p>`;
  const html = renderLayout("Your Noviant digest", body);
  const text = `Your Noviant digest: ${d.workspaceName} (${period})\n\n${d.total === 0 ? "Nothing new in the sections you follow.\n\n" : ""}${textSections.join("\n\n")}\n\nChange digest settings: ${safeUrl(settings)}\nUnsubscribe: ${safeUrl(unsubscribeUrl)}\n`;
  return { subject, html, text };
}
