/**
 * Source.config as it may leave the server. Connectors keep secrets next to settings in that JSON
 * (GitHub/Linear `webhookSecret`, push-channel tokens, verification tokens…). They are encrypted,
 * but ciphertext is still a secret: anything that answers a browser or API client with a source's
 * config sends it through `publicSourceConfig` first.
 *
 * Removed, at any depth: keys that name a secret anywhere (secret, token, password, credential,
 * private key, api key, signing key) and keys ending in "Key". Everything else (folder and repo
 * selections, account names, visibility) is kept.
 */

const SECRET_NAME_RE = /(secret|token|passw(or)?d|credential|private.?key|api.?key|signing|cookie)/i;
const ENDS_IN_KEY_RE = /key$/i;

export function isSecretConfigKey(key: string): boolean {
  return SECRET_NAME_RE.test(key) || ENDS_IN_KEY_RE.test(key);
}

function strip(value: unknown, depth: number): unknown {
  if (depth > 20) return null;
  if (Array.isArray(value)) return value.map((v) => strip(v, depth + 1));
  if (value && typeof value === "object" && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (isSecretConfigKey(k)) continue;
      out[k] = strip(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** A copy of `config` without secrets. Non-object configs come back as {}. */
export function publicSourceConfig(config: unknown): Record<string, unknown> {
  if (!config || typeof config !== "object" || Array.isArray(config)) return {};
  return strip(config, 0) as Record<string, unknown>;
}
