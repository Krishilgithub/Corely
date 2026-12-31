/**
 * Two-factor authentication with TOTP (authenticator apps) and single-use recovery codes.
 *
 * - The TOTP secret is stored encrypted (lib/crypto, AES-256-GCM) in users.mfa_secret_enc.
 *   While mfa_enabled_at is null the secret is an enrolment in progress, not yet in force.
 * - Recovery codes: 10 random codes shown once; only their sha256 is stored (users.mfa_recovery_codes).
 *   Each works once.
 * - A code is accepted for the current 30-second step and one step either side (clock drift), and
 *   a code that already worked can't be used again (replay protection, keyed on the time step).
 * - Verification is rate limited per user and per IP (lib/rate-limit).
 *
 * The sign-in side (pending sessions) lives in lib/session.ts (beginSignIn) and the routes in
 * app/api/auth/mfa/**.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { generateSecret, generateURI, verify } from "otplib";
import QRCode from "qrcode";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { checkRateLimit, rateLimit } from "@/lib/rate-limit";

export const MFA_ISSUER = "Noviant";
export const RECOVERY_CODE_COUNT = 10;
/** Wrong codes allowed per user (and per IP) in VERIFY_WINDOW_SEC before verification is refused. */
export const MAX_VERIFY_FAILS = 8;
export const VERIFY_WINDOW_SEC = 15 * 60;

/** True when the workspace setting "Require two-factor authentication" is on. */
export function workspaceRequiresMfa(settings: unknown): boolean {
  return Boolean(
    settings && typeof settings === "object" && !Array.isArray(settings) && (settings as Record<string, unknown>).requireMfa === true
  );
}

/** A fresh base32 TOTP secret (20 random bytes). */
export function newTotpSecret(): string {
  return generateSecret();
}

export function encryptSecret(secret: string): string {
  return encrypt(secret);
}

/** The otpauth:// address an authenticator app reads from the QR code. */
export function otpauthUri(secret: string, accountLabel: string): string {
  return generateURI({ issuer: MFA_ISSUER, label: accountLabel, secret });
}

/** The QR code for an otpauth address, as a data: URL for an <img>. */
export async function qrDataUrl(uri: string): Promise<string> {
  return QRCode.toDataURL(uri, { errorCorrectionLevel: "M", margin: 1, width: 220 });
}

/** "123 456", "123-456" → "123456". */
export function normalizeTotp(code: string): string {
  return code.replace(/[\s-]/g, "");
}

/**
 * Checks a 6-digit TOTP code against an encrypted secret. With `replayKey` (the user id), a code
 * whose time step was already used is refused. Never throws.
 */
export async function verifyTotp(secretEnc: string | null, code: string, replayKey?: string): Promise<boolean> {
  if (!secretEnc) return false;
  const token = normalizeTotp(code);
  if (!/^\d{6}$/.test(token)) return false;
  let secret: string;
  try {
    secret = decrypt(secretEnc);
  } catch {
    return false;
  }
  try {
    const result = await verify({ secret, token, epochTolerance: 30 });
    if (!result.valid) return false;
    if (replayKey) {
      // One use per time step: the first caller gets count 1, a replay gets refused.
      const r = result as { timeStep?: number; delta?: number };
      const step = r.timeStep ?? Math.floor(Date.now() / 30_000) + (r.delta ?? 0);
      const used = await rateLimit({ key: `mfa:step:${replayKey}:${step}`, limit: 1, windowSec: 180 });
      if (!used.success) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// Recovery codes: 10 characters from an alphabet without look-alikes, shown as xxxxx-xxxxx.
const RECOVERY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function randomRecoveryCode(): string {
  const bytes = randomBytes(10);
  let out = "";
  for (let i = 0; i < 10; i++) out += RECOVERY_ALPHABET[bytes[i] % RECOVERY_ALPHABET.length];
  return `${out.slice(0, 5)}-${out.slice(5)}`;
}

export function normalizeRecoveryCode(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function hashRecoveryCode(code: string): string {
  return createHash("sha256").update(`corely-recovery:${normalizeRecoveryCode(code)}`).digest("hex");
}

/** New recovery codes: the plain codes (show once) and the hashes to store. */
export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: count }, randomRecoveryCode);
  return { codes, hashes: codes.map(hashRecoveryCode) };
}

function storedHashes(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

export function recoveryCodesLeft(value: unknown): number {
  return storedHashes(value).length;
}

/**
 * Uses up a recovery code. Atomic: the update only applies if the stored list is unchanged, so the
 * same code can't be spent twice by two requests racing. Returns whether the code was valid.
 */
export async function consumeRecoveryCode(userId: string, code: string): Promise<boolean> {
  const normalized = normalizeRecoveryCode(code);
  if (normalized.length !== 10) return false;
  const target = Buffer.from(hashRecoveryCode(normalized), "hex");
  for (let attempt = 0; attempt < 3; attempt++) {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { mfaRecoveryCodes: true } });
    if (!user) return false;
    const hashes = storedHashes(user.mfaRecoveryCodes);
    const idx = hashes.findIndex((h) => {
      const b = Buffer.from(h, "hex");
      return b.length === target.length && timingSafeEqual(b, target);
    });
    if (idx < 0) return false;
    const remaining = hashes.filter((_, i) => i !== idx);
    const res = await prisma.user.updateMany({
      where: { id: userId, mfaRecoveryCodes: { equals: hashes as Prisma.InputJsonValue } },
      data: { mfaRecoveryCodes: remaining },
    });
    if (res.count === 1) return true;
  }
  return false;
}

/** False when this user or IP has had too many wrong codes recently (check before verifying). */
export async function mfaAttemptsAllowed(userId: string, ip: string): Promise<boolean> {
  const [u, i] = await Promise.all([
    checkRateLimit({ key: `mfa:fail:user:${userId}`, limit: MAX_VERIFY_FAILS }),
    checkRateLimit({ key: `mfa:fail:ip:${ip}`, limit: MAX_VERIFY_FAILS * 4 }),
  ]);
  return u.success && i.success;
}

/** Counts a wrong code against the user and the IP. */
export async function recordMfaFailure(userId: string, ip: string): Promise<void> {
  await Promise.all([
    rateLimit({ key: `mfa:fail:user:${userId}`, limit: MAX_VERIFY_FAILS, windowSec: VERIFY_WINDOW_SEC }),
    rateLimit({ key: `mfa:fail:ip:${ip}`, limit: MAX_VERIFY_FAILS * 4, windowSec: VERIFY_WINDOW_SEC }),
  ]);
}
