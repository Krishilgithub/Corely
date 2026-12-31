import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { appUrl } from "@/lib/app-url";
import { escapeHtml } from "@/lib/email";
import { verifyUnsubscribeToken } from "@/lib/digest/token";
import { saveDigestPreferences } from "@/lib/digest/send";

export const dynamic = "force-dynamic";

/**
 * Unsubscribe from digest emails without signing in. The link in every digest carries a signed token
 * (lib/digest/token.ts) that can only turn digests off for that one person.
 *   GET  ?token=…  shows a confirmation page with a button (mail scanners that pre-fetch links must
 *                  not unsubscribe people)
 *   POST ?token=…  unsubscribes (the page's button, and one-click List-Unsubscribe-Post clients)
 */
function page(title: string, body: string, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{margin:0;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;background:#fafafa;color:#18181b}main{max-width:440px;margin:12vh auto;padding:32px 24px;background:#fff;border:1px solid #e4e4e7;border-radius:12px}h1{font-size:20px;margin:0 0 12px}p{color:#52525b;line-height:1.5}button,a.btn{display:inline-block;padding:10px 18px;border-radius:8px;border:0;background:#18181b;color:#fff;font-weight:600;font-size:14px;text-decoration:none;cursor:pointer}@media (prefers-color-scheme:dark){body{background:#09090b;color:#fafafa}main{background:#18181b;border-color:#27272a}p{color:#a1a1aa}button,a.btn{background:#fafafa;color:#09090b}}</style></head>
<body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
  return new NextResponse(html, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
}

const invalid = () =>
  page("This link doesn't work", `<p>The unsubscribe link is incomplete or no longer valid. You can turn digests off in your profile instead.</p><p><a class="btn" href="${escapeHtml(appUrl("/dashboard/profile?tab=general#digest"))}">Open my profile</a></p>`, 400);

export async function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("token");
  if (!verifyUnsubscribeToken(token)) return invalid();
  return page(
    "Stop Noviant digests?",
    `<p>You'll stop getting digest emails from Noviant. You can turn them back on at any time in your profile.</p>
     <form method="post" action="/api/digest/unsubscribe?token=${escapeHtml(encodeURIComponent(token!))}"><button type="submit">Unsubscribe</button></form>`
  );
}

export async function POST(request: NextRequest) {
  const userId = verifyUnsubscribeToken(request.nextUrl.searchParams.get("token"));
  if (!userId) return invalid();
  const exists = await prisma.user.findUnique({ where: { id: userId }, select: { id: true } });
  if (exists) await saveDigestPreferences(userId, { frequency: "off" });
  return page(
    "You're unsubscribed",
    `<p>Noviant won't send you digest emails any more. To get them again, choose a frequency in your profile.</p><p><a class="btn" href="${escapeHtml(appUrl("/dashboard/profile?tab=general#digest"))}">Digest settings</a></p>`
  );
}
