import { afterEach, beforeEach, describe, expect, it } from "vitest";
import CryptoJS from "crypto-js";
import { randomBytes } from "node:crypto";
import {
  DERIVED_KEY_ID,
  activeKeyId,
  decrypt,
  encrypt,
  isEncryptedValue,
  needsReEncryption,
  reEncrypt,
} from "./crypto";

const KEY_A = randomBytes(32).toString("base64");
const KEY_B = randomBytes(32).toString("base64");
const PASSPHRASE = "old-passphrase-used-by-crypto-js";

const saved = { keys: process.env.ENCRYPTION_KEYS, key: process.env.ENCRYPTION_KEY };

function setEnv(keys?: string, legacy?: string) {
  if (keys === undefined) delete process.env.ENCRYPTION_KEYS;
  else process.env.ENCRYPTION_KEYS = keys;
  if (legacy === undefined) delete process.env.ENCRYPTION_KEY;
  else process.env.ENCRYPTION_KEY = legacy;
}

beforeEach(() => setEnv(`a:${KEY_A}`));
afterEach(() => setEnv(saved.keys, saved.key));

describe("lib/crypto v2", () => {
  it("round-trips text, including unicode and empty strings", () => {
    for (const text of ["ya29.a0AfH6SMB-token", "héllo ✓ 日本", "", "x".repeat(5000)]) {
      const ct = encrypt(text);
      expect(ct.startsWith("v2:a:")).toBe(true);
      expect(ct.split(":")).toHaveLength(5);
      expect(decrypt(ct)).toBe(text);
    }
  });

  it("uses a random IV, so the same text never encrypts the same way twice", () => {
    expect(encrypt("same")).not.toBe(encrypt("same"));
  });

  it("detects tampering with data, tag, IV or key id", () => {
    const ct = encrypt("secret-token");
    const [v, kid, iv, tag, data] = ct.split(":");
    const flip = (s: string) => {
      const buf = Buffer.from(s, "base64url");
      buf[0] ^= 0x01;
      return buf.toString("base64url");
    };
    expect(() => decrypt([v, kid, iv, tag, flip(data)].join(":"))).toThrow(/modified|wrong/);
    expect(() => decrypt([v, kid, iv, flip(tag), data].join(":"))).toThrow(/modified|wrong/);
    expect(() => decrypt([v, kid, flip(iv), tag, data].join(":"))).toThrow(/modified|wrong/);
    // Relabelling with another valid key id fails too (key id is authenticated).
    setEnv(`a:${KEY_A},b:${KEY_A}`);
    expect(() => decrypt([v, "b", iv, tag, data].join(":"))).toThrow(/modified|wrong/);
  });

  it("never puts the plaintext in error messages", () => {
    const ct = encrypt("super-secret-value");
    const broken = ct.slice(0, -2) + (ct.endsWith("AA") ? "BB" : "AA");
    try {
      decrypt(broken);
      expect.unreachable();
    } catch (err) {
      expect(String(err)).not.toContain("super-secret-value");
    }
  });

  it("rejects malformed input and unknown key ids", () => {
    expect(() => decrypt("v2:a:abc")).toThrow(/Malformed/);
    expect(() => decrypt("plaintext-token")).toThrow(/Unrecognised/);
    const ct = encrypt("x");
    setEnv(`b:${KEY_B}`);
    expect(() => decrypt(ct)).toThrow(/Unknown encryption key id "a"/);
  });

  it("rejects badly sized keys and malformed ENCRYPTION_KEYS", () => {
    setEnv("a:dG9vLXNob3J0");
    expect(() => encrypt("x")).toThrow(/32 bytes/);
    setEnv(KEY_A);
    expect(() => encrypt("x")).toThrow(/keyId/);
    setEnv(`a:${KEY_A},a:${KEY_B}`);
    expect(() => encrypt("x")).toThrow(/twice/);
  });

  it("fails clearly when nothing is configured", () => {
    setEnv(undefined, undefined);
    expect(() => encrypt("x")).toThrow(/ENCRYPTION_KEYS/);
  });
});

describe("legacy compatibility", () => {
  it("decrypts values written by the old crypto-js code", () => {
    setEnv(undefined, PASSPHRASE);
    const legacy = CryptoJS.AES.encrypt("gho_legacyGithubToken", PASSPHRASE).toString();
    expect(isEncryptedValue(legacy)).toBe(true);
    expect(decrypt(legacy)).toBe("gho_legacyGithubToken");
    // Still readable after ENCRYPTION_KEYS is introduced, as long as ENCRYPTION_KEY stays.
    setEnv(`a:${KEY_A}`, PASSPHRASE);
    expect(decrypt(legacy)).toBe("gho_legacyGithubToken");
  });

  it("throws (instead of returning garbage) when the legacy passphrase is wrong or missing", () => {
    const legacy = CryptoJS.AES.encrypt("token", PASSPHRASE).toString();
    setEnv(`a:${KEY_A}`, "a-different-passphrase");
    expect(() => decrypt(legacy)).toThrow(/legacy/);
    setEnv(`a:${KEY_A}`);
    expect(() => decrypt(legacy)).toThrow(/ENCRYPTION_KEY/);
  });

  it("derives a v2 key from ENCRYPTION_KEY when ENCRYPTION_KEYS is unset", () => {
    setEnv(undefined, PASSPHRASE);
    expect(activeKeyId()).toBe(DERIVED_KEY_ID);
    const ct = encrypt("token");
    expect(ct.startsWith(`v2:${DERIVED_KEY_ID}:`)).toBe(true);
    // Deterministic derivation: a fresh process with the same passphrase reads it.
    setEnv(`a:${KEY_A}`, PASSPHRASE);
    expect(decrypt(ct)).toBe("token");
  });
});

describe("key rotation", () => {
  it("encrypts with the first key and decrypts with any listed key", () => {
    setEnv(`a:${KEY_A}`);
    const old = encrypt("token-1");
    setEnv(`b:${KEY_B},a:${KEY_A}`);
    expect(activeKeyId()).toBe("b");
    expect(decrypt(old)).toBe("token-1");
    expect(encrypt("t").startsWith("v2:b:")).toBe(true);
  });

  it("reEncrypt moves old-key and legacy values to the active key and leaves current ones alone", () => {
    setEnv(`a:${KEY_A}`, PASSPHRASE);
    const oldV2 = encrypt("token-1");
    const legacy = CryptoJS.AES.encrypt("token-2", PASSPHRASE).toString();

    setEnv(`b:${KEY_B},a:${KEY_A}`, PASSPHRASE);
    expect(needsReEncryption(oldV2)).toBe(true);
    expect(needsReEncryption(legacy)).toBe(true);

    const rotated1 = reEncrypt(oldV2);
    const rotated2 = reEncrypt(legacy);
    expect(rotated1.startsWith("v2:b:")).toBe(true);
    expect(rotated2.startsWith("v2:b:")).toBe(true);
    expect(needsReEncryption(rotated1)).toBe(false);
    expect(reEncrypt(rotated1)).toBe(rotated1);

    // After rotation the old key and passphrase can be removed.
    setEnv(`b:${KEY_B}`);
    expect(decrypt(rotated1)).toBe("token-1");
    expect(decrypt(rotated2)).toBe("token-2");
  });

  it("recognises encrypted values", () => {
    expect(isEncryptedValue(encrypt("x"))).toBe(true);
    expect(isEncryptedValue("hello")).toBe(false);
    expect(isEncryptedValue(42)).toBe(false);
  });
});
