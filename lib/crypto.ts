/**
 * Encryption at rest for secrets Noviant stores (connector OAuth tokens and
 * anything else that must be readable again later).
 *
 * Format (v2): `v2:<keyId>:<iv>:<tag>:<data>`, every part base64url.
 *   - AES-256-GCM with a fresh random 12-byte IV per value (authenticated:
 *     any change to the ciphertext, IV, tag or key id makes decrypt throw).
 *   - The `v2:<keyId>` header is bound in as additional authenticated data, so
 *     a value cannot be relabelled with another key id.
 *
 * Keys:
 *   - ENCRYPTION_KEYS = "k2:<base64 32 bytes>,k1:<base64 32 bytes>"
 *     The FIRST key encrypts; every listed key can decrypt. Rotate by putting a
 *     new key first, deploying, then running `scripts/rotate-encryption.ts`.
 *   - ENCRYPTION_KEY (legacy passphrase). Still read so that
 *       a) values written by the old crypto-js code (`U2FsdGVkX1...`) decrypt, and
 *       b) when ENCRYPTION_KEYS is unset, a v2 key with id "k0" is derived from
 *          it (HKDF-SHA256), so existing deployments keep working with no change.
 *
 * Generate a key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import CryptoJS from "crypto-js";

const VERSION = "v2";
const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
/** Key id used for the key derived from the legacy ENCRYPTION_KEY passphrase. */
export const DERIVED_KEY_ID = "k0";
/** Every crypto-js passphrase ciphertext starts with base64("Salted__"). */
const LEGACY_PREFIX = "U2FsdGVkX1";
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,32}$/;

interface Keyring {
  activeId: string;
  keys: Map<string, Buffer>;
  legacyPassphrase: string | null;
}

let cached: { fingerprint: string; ring: Keyring } | null = null;

function decodeKey(raw: string, keyId: string): Buffer {
  const trimmed = raw.trim();
  // Accept standard base64 and base64url.
  const buf = Buffer.from(trimmed.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  if (buf.length !== KEY_BYTES) {
    throw new Error(
      `ENCRYPTION_KEYS: key "${keyId}" must be ${KEY_BYTES} bytes encoded as base64 (got ${buf.length} bytes)`,
    );
  }
  return buf;
}

function deriveFromPassphrase(passphrase: string): Buffer {
  return Buffer.from(hkdfSync("sha256", passphrase, "corely-crypto-v2", "aes-256-gcm token key", KEY_BYTES));
}

function loadKeyring(): Keyring {
  const keysEnv = process.env.ENCRYPTION_KEYS?.trim() || "";
  const legacy = process.env.ENCRYPTION_KEY || "";
  const fingerprint = `${keysEnv}\u0000${legacy}`;
  if (cached && cached.fingerprint === fingerprint) return cached.ring;

  const keys = new Map<string, Buffer>();
  let activeId: string | null = null;

  if (keysEnv) {
    for (const entry of keysEnv.split(",").map((s) => s.trim()).filter(Boolean)) {
      const sep = entry.indexOf(":");
      if (sep <= 0) throw new Error('ENCRYPTION_KEYS: each entry must look like "<keyId>:<base64 key>"');
      const id = entry.slice(0, sep).trim();
      if (!KEY_ID_RE.test(id)) throw new Error(`ENCRYPTION_KEYS: invalid key id "${id}" (use letters, digits, - or _)`);
      if (keys.has(id)) throw new Error(`ENCRYPTION_KEYS: key id "${id}" is listed twice`);
      keys.set(id, decodeKey(entry.slice(sep + 1), id));
      activeId ??= id;
    }
  }

  if (legacy) {
    // Always available for decryption, so values written before ENCRYPTION_KEYS
    // existed still read after it is introduced.
    if (!keys.has(DERIVED_KEY_ID)) keys.set(DERIVED_KEY_ID, deriveFromPassphrase(legacy));
    activeId ??= DERIVED_KEY_ID;
  }

  if (!activeId) {
    throw new Error("Encryption is not configured: set ENCRYPTION_KEYS (or the legacy ENCRYPTION_KEY)");
  }

  const ring: Keyring = { activeId, keys, legacyPassphrase: legacy || null };
  cached = { fingerprint, ring };
  return ring;
}

const b64u = (buf: Buffer) => buf.toString("base64url");
const fromB64u = (s: string) => Buffer.from(s, "base64url");

/** Encrypts `text` with the active key. Returns a `v2:` string. */
export function encrypt(text: string): string {
  const ring = loadKeyring();
  const key = ring.keys.get(ring.activeId)!;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(`${VERSION}:${ring.activeId}`));
  const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, ring.activeId, b64u(iv), b64u(tag), b64u(data)].join(":");
}

function decryptV2(ciphertext: string, ring: Keyring): string {
  const parts = ciphertext.split(":");
  if (parts.length !== 5) throw new Error("Malformed ciphertext");
  const [, keyId, ivPart, tagPart, dataPart] = parts;
  const key = ring.keys.get(keyId);
  if (!key) throw new Error(`Unknown encryption key id "${keyId}": add it to ENCRYPTION_KEYS`);
  const iv = fromB64u(ivPart);
  const tag = fromB64u(tagPart);
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("Malformed ciphertext");
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(`${VERSION}:${keyId}`));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(fromB64u(dataPart)), decipher.final()]).toString("utf8");
  } catch {
    // Never include the value in the error.
    throw new Error("Decryption failed: ciphertext was modified or the key is wrong");
  }
}

function decryptLegacy(ciphertext: string, ring: Keyring): string {
  if (!ring.legacyPassphrase) {
    throw new Error("Cannot decrypt a legacy value: ENCRYPTION_KEY (the old passphrase) is not set");
  }
  let plain = "";
  try {
    plain = CryptoJS.AES.decrypt(ciphertext, ring.legacyPassphrase).toString(CryptoJS.enc.Utf8);
  } catch {
    plain = "";
  }
  // crypto-js has no integrity check; a wrong key shows up as empty or invalid UTF-8.
  if (!plain) throw new Error("Decryption failed: legacy value could not be decrypted with ENCRYPTION_KEY");
  return plain;
}

/** Decrypts a value written by `encrypt` (v2) or by the old crypto-js code. Throws if it was tampered with. */
export function decrypt(ciphertext: string): string {
  const ring = loadKeyring();
  if (ciphertext.startsWith(`${VERSION}:`)) return decryptV2(ciphertext, ring);
  if (ciphertext.startsWith(LEGACY_PREFIX)) return decryptLegacy(ciphertext, ring);
  throw new Error("Unrecognised ciphertext format");
}

/** True if the string looks like something `decrypt` can read (v2 or legacy crypto-js). */
export function isEncryptedValue(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.startsWith(`${VERSION}:`)) return value.split(":").length === 5;
  return value.startsWith(LEGACY_PREFIX) && /^[A-Za-z0-9+/=]+$/.test(value);
}

/** The key id new values are encrypted with. */
export function activeKeyId(): string {
  return loadKeyring().activeId;
}

/** True when a stored value is legacy or was written with a key other than the active one. */
export function needsReEncryption(ciphertext: string): boolean {
  if (!ciphertext.startsWith(`${VERSION}:`)) return true;
  return ciphertext.split(":")[1] !== loadKeyring().activeId;
}

/**
 * Re-encrypts a stored value with the active key. Returns the same string if
 * it is already current. Throws if it cannot be decrypted.
 */
export function reEncrypt(ciphertext: string): string {
  if (!needsReEncryption(ciphertext)) return ciphertext;
  return encrypt(decrypt(ciphertext));
}
