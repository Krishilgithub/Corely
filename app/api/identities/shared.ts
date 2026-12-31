/**
 * Connected accounts (CON-02). An ExternalIdentity ties a Noviant user to an account in a tool
 * (provider + provider user id, written when they connect the tool) or to an alternate work
 * email they proved they own (provider "email"). Restricted documents are matched to people
 * through these rows (lib/document-access.ts), so a user may only add an email after typing
 * the code we mailed to it.
 *
 * Pending codes live in oauth_states (provider "email_verification"): only sha256(nonce:code)
 * is stored, they expire after 10 minutes, are single use and allow 5 wrong tries.
 */
import { randomBytes, randomInt, timingSafeEqual } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { sha256 } from "@/lib/rate-limit";
import { escapeHtml, renderLayout, sendEmail } from "@/lib/email";
import { VERIFIED_EMAIL_PROVIDER, normalizeEmail } from "@/lib/document-access";

export const EMAIL_VERIFICATION_PROVIDER = "email_verification";
export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_CODE_ATTEMPTS = 5;

export const IDENTITY_SELECT = { id: true, provider: true, externalId: true, email: true, createdAt: true } satisfies Prisma.ExternalIdentitySelect;

export type IdentityRow = Prisma.ExternalIdentityGetPayload<{ select: typeof IDENTITY_SELECT }>;

/** What the Profile page shows for one connected account. */
export function presentIdentity(row: IdentityRow) {
  const isEmail = row.provider === VERIFIED_EMAIL_PROVIDER;
  return {
    id: row.id,
    provider: row.provider,
    kind: isEmail ? ("verified_email" as const) : ("account" as const),
    /** The email for a verified email; the account's email (or id) in the tool otherwise. */
    label: isEmail ? row.externalId : row.email || row.externalId,
    email: isEmail ? row.externalId : row.email,
    createdAt: row.createdAt,
  };
}

interface PendingData {
  email: string;
  nonce: string;
  attempts: number;
}

function pendingData(value: unknown): PendingData | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  if (typeof v.email !== "string" || typeof v.nonce !== "string") return null;
  return { email: v.email, nonce: v.nonce, attempts: typeof v.attempts === "number" ? v.attempts : 0 };
}

const codeHash = (nonce: string, code: string) => sha256(`${nonce}:${code}`);

export function verificationEmail(code: string) {
  const subject = `${code} is your Noviant verification code`;
  const html = renderLayout(
    "Confirm this email for Noviant",
    `<p>Someone signed in to Noviant asked to add this address to their connected accounts, so documents shared with it in your tools can be found in Noviant.</p>
    <p style="font-size:28px;font-weight:700;letter-spacing:6px;margin:20px 0;">${escapeHtml(code)}</p>
    <p>The code expires in 10 minutes.</p>
    <p style="color:#71717a;font-size:14px;">If this wasn't you, ignore this email: nothing is added without the code.</p>`
  );
  const text = `Your Noviant verification code is ${code}. It expires in 10 minutes.\n\nIf you didn't ask to add this email to Noviant, ignore this message.`;
  return { subject, html, text };
}

export type StartResult = { ok: true; delivered: boolean } | { ok: false; status: number; error: string };

/** Creates a fresh code for `email` (replacing any pending one) and mails it. */
export async function startEmailVerification(user: { id: string; workspaceId: string; email: string }, rawEmail: string): Promise<StartResult> {
  const email = normalizeEmail(rawEmail);
  if (!email) return { ok: false, status: 400, error: "Enter a valid email address" };
  if (email === user.email.trim().toLowerCase()) {
    return { ok: false, status: 400, error: "That is already your sign-in email" };
  }
  const existing = await prisma.externalIdentity.findFirst({
    where: { userId: user.id, provider: VERIFIED_EMAIL_PROVIDER, externalId: email },
    select: { id: true },
  });
  if (existing) return { ok: false, status: 400, error: "You have already verified this email" };

  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const nonce = randomBytes(16).toString("hex");
  await prisma.oAuthState.deleteMany({ where: { userId: user.id, provider: EMAIL_VERIFICATION_PROVIDER, consumedAt: null } });
  const row = await prisma.oAuthState.create({
    data: {
      stateHash: codeHash(nonce, code),
      userId: user.id,
      workspaceId: user.workspaceId,
      provider: EMAIL_VERIFICATION_PROVIDER,
      data: { email, nonce, attempts: 0 },
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    },
    select: { id: true },
  });

  const sent = await sendEmail({ to: email, ...verificationEmail(code) });
  if (!sent.success) {
    await prisma.oAuthState.deleteMany({ where: { id: row.id } });
    console.error("[identities] verification email failed:", sent.error.message);
    return { ok: false, status: 503, error: "We couldn't send the code. Email delivery isn't set up on this Noviant deployment yet." };
  }
  return { ok: true, delivered: sent.delivered };
}

export type VerifyResult = { ok: true; identity: IdentityRow } | { ok: false; status: number; error: string };

/** Checks a code; on success stores the email as a verified identity of the user. */
export async function verifyEmailCode(userId: string, rawEmail: string, rawCode: string): Promise<VerifyResult> {
  const email = normalizeEmail(rawEmail);
  const code = rawCode.replace(/\s+/g, "");
  if (!email || !/^\d{6}$/.test(code)) return { ok: false, status: 400, error: "Enter the 6-digit code from the email" };

  const pending = await prisma.oAuthState.findFirst({
    where: { userId, provider: EMAIL_VERIFICATION_PROVIDER, consumedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
  });
  const data = pendingData(pending?.data);
  if (!pending || !data || data.email !== email) {
    return { ok: false, status: 400, error: "This code has expired. Send a new one." };
  }
  if (data.attempts >= MAX_CODE_ATTEMPTS) {
    await prisma.oAuthState.deleteMany({ where: { id: pending.id } });
    return { ok: false, status: 400, error: "Too many wrong codes. Send a new one." };
  }

  const expected = Buffer.from(pending.stateHash, "hex");
  const given = Buffer.from(codeHash(data.nonce, code), "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    await prisma.oAuthState.update({ where: { id: pending.id }, data: { data: { ...data, attempts: data.attempts + 1 } } });
    const left = MAX_CODE_ATTEMPTS - data.attempts - 1;
    return { ok: false, status: 400, error: left > 0 ? `That code isn't right. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Send a new one." };
  }

  // Single use, even with two requests racing.
  const consumed = await prisma.oAuthState.updateMany({
    where: { id: pending.id, consumedAt: null },
    data: { consumedAt: new Date() },
  });
  if (consumed.count !== 1) return { ok: false, status: 400, error: "This code has expired. Send a new one." };

  try {
    const identity = await prisma.externalIdentity.create({
      data: { userId, provider: VERIFIED_EMAIL_PROVIDER, externalId: email, email },
      select: IDENTITY_SELECT,
    });
    return { ok: true, identity };
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const mine = await prisma.externalIdentity.findFirst({
        where: { userId, provider: VERIFIED_EMAIL_PROVIDER, externalId: email },
        select: IDENTITY_SELECT,
      });
      if (mine) return { ok: true, identity: mine };
      return { ok: false, status: 409, error: "This email is already linked to another Noviant account." };
    }
    throw err;
  }
}

/** Errors auth() throws → API replies. */
export function identityRouteError(error: unknown, label: string) {
  if (error instanceof Error && (error.message === "Unauthorized" || error.message === "User not found")) {
    return { status: 401, message: "Unauthorized" };
  }
  console.error(`${label} error:`, error instanceof Error ? error.name : "error");
  return { status: 500, message: "Internal Server Error" };
}
