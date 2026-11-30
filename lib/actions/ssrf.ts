/**
 * SSRF protection for the `http.request` action.
 *
 * - Only https, only to hosts on the allow-list (env WORKFLOW_HTTP_ALLOWED_HOSTS and the workspace's
 *   own list), no credentials in the URL, no redirects followed.
 * - The host is resolved with DNS and EVERY address is checked: loopback, private (RFC 1918, ULA),
 *   link-local (incl. 169.254.169.254 cloud metadata), CGNAT, multicast, reserved and IPv4-mapped
 *   IPv6 forms of those are refused.
 * - The connection is made to the address we checked (custom `lookup` on the request), so a DNS
 *   answer that changes between check and connect (rebinding) can't reach an internal address.
 */
import dns from "node:dns";
import https from "node:https";
import net from "node:net";
import type { LookupAddress } from "node:dns";

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SsrfBlockedError";
  }
}

function ipv4ToInt(ip: string): number {
  return ip.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

const V4_BLOCKS: Array<[string, number]> = [
  ["0.0.0.0", 8], // "this network"
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // TEST-NET-1
  ["192.88.99.0", 24], // 6to4 relay
  ["192.168.0.0", 16],
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // TEST-NET-2
  ["203.0.113.0", 24], // TEST-NET-3
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved + broadcast
];

function inV4Block(ip: string): boolean {
  const n = ipv4ToInt(ip);
  return V4_BLOCKS.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (n & mask) === (ipv4ToInt(base) & mask);
  });
}

/** Expand an IPv6 address to 8 hextets (handles ::, embedded IPv4). */
function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase().split("%")[0];
  const v4 = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    if (!net.isIPv4(v4[1])) return null;
    const n = ipv4ToInt(v4[1]);
    addr = addr.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = addr.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  if (addr.includes("::")) {
    const fill = 8 - h.length - t.length;
    if (fill < 0) return null;
    return [...h, ...Array(fill).fill("0"), ...t].map((x) => parseInt(x || "0", 16));
  }
  if (h.length !== 8) return null;
  return h.map((x) => parseInt(x, 16));
}

/** True when the address must never be reached from a workflow. */
export function isBlockedAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return inV4Block(ip);
  if (!net.isIPv6(ip)) return true;
  const h = expandIpv6(ip);
  if (!h || h.some((x) => Number.isNaN(x))) return true;
  // :: and ::1
  if (h.every((x, i) => (i === 7 ? x <= 1 : x === 0))) return true;
  // IPv4-mapped (::ffff:a.b.c.d), IPv4-compatible (::a.b.c.d) and NAT64 (64:ff9b::/96): check the IPv4 part.
  const embedded = `${h[6] >>> 8}.${h[6] & 0xff}.${h[7] >>> 8}.${h[7] & 0xff}`;
  if (h.slice(0, 5).every((x) => x === 0) && (h[5] === 0xffff || h[5] === 0)) return inV4Block(embedded);
  if (h[0] === 0x64 && h[1] === 0xff9b) return inV4Block(embedded);
  const first = h[0];
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if (first === 0x2001 && h[1] === 0x0db8) return true; // documentation
  if (first === 0x2002) return inV4Block(`${h[1] >>> 8}.${h[1] & 0xff}.${h[2] >>> 8}.${h[2] & 0xff}`); // 6to4
  return false;
}

/** Hosts allowed for http.request: "api.example.com" or "*.example.com" (subdomains only). */
export function parseAllowedHosts(values: Array<string | null | undefined>): string[] {
  return [
    ...new Set(
      values
        .flatMap((v) => (v ?? "").split(/[\s,]+/))
        .map((h) => h.trim().toLowerCase().replace(/\.$/, ""))
        .filter((h) => /^(\*\.)?[a-z0-9.-]+$/.test(h) && h.includes("."))
    ),
  ];
}

export function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, "");
  return allowed.some((rule) => (rule.startsWith("*.") ? h.endsWith(rule.slice(1)) && h.length > rule.length - 1 : h === rule));
}

/** Validate a URL against the scheme/allow-list rules. Throws SsrfBlockedError. */
export function checkUrl(raw: string, allowed: string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SsrfBlockedError("That isn't a valid URL.");
  }
  if (url.protocol !== "https:") throw new SsrfBlockedError("Only https:// URLs are allowed.");
  if (url.username || url.password) throw new SsrfBlockedError("URLs with credentials are not allowed.");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (allowed.length === 0) throw new SsrfBlockedError("No hosts are allowed yet. An admin adds them under Automations → HTTP allow-list.");
  if (!hostAllowed(host, allowed)) throw new SsrfBlockedError(`${host} is not on the HTTP allow-list.`);
  if (net.isIP(host) && isBlockedAddress(host)) throw new SsrfBlockedError("That address is private or reserved.");
  return url;
}

export type Resolver = (host: string) => Promise<LookupAddress[]>;
const defaultResolver: Resolver = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

/** Resolve and check every address. Returns the first safe address to connect to. */
export async function resolveSafeAddress(host: string, resolve: Resolver = defaultResolver): Promise<LookupAddress> {
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new SsrfBlockedError("That address is private or reserved.");
    return { address: host, family: net.isIPv6(host) ? 6 : 4 };
  }
  let addresses: LookupAddress[];
  try {
    addresses = await resolve(host);
  } catch {
    throw new SsrfBlockedError(`Couldn't resolve ${host}.`);
  }
  if (addresses.length === 0) throw new SsrfBlockedError(`Couldn't resolve ${host}.`);
  if (addresses.some((a) => isBlockedAddress(a.address))) {
    throw new SsrfBlockedError(`${host} resolves to a private or reserved address.`);
  }
  return addresses[0];
}

export interface SafeRequestInput {
  url: string;
  method: "POST" | "PUT" | "PATCH";
  headers: Record<string, string>;
  body: string;
  allowedHosts: string[];
  timeoutMs: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
  resolve?: Resolver;
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
}

/** Send one request with the checks above. Never follows redirects (3xx is returned as-is). */
export async function safeHttpRequest(input: SafeRequestInput): Promise<SafeResponse> {
  const url = checkUrl(input.url, input.allowedHosts);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const pinned = await resolveSafeAddress(host, input.resolve);
  const maxBytes = input.maxResponseBytes ?? 256 * 1024;

  return new Promise<SafeResponse>((resolvePromise, reject) => {
    const req = https.request(
      {
        protocol: "https:",
        hostname: host,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: input.method,
        headers: { ...input.headers, "content-length": Buffer.byteLength(input.body).toString() },
        servername: net.isIP(host) ? undefined : host,
        // Connect to the address we checked, whatever DNS says now.
        lookup: (_hostname, options, cb) => {
          const all = typeof options === "object" && options && (options as { all?: boolean }).all;
          if (all) (cb as unknown as (e: null, a: LookupAddress[]) => void)(null, [pinned]);
          else (cb as (e: null, a: string, f: number) => void)(null, pinned.address, pinned.family);
        },
        timeout: input.timeoutMs,
        signal: input.signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        let truncated = false;
        res.on("data", (chunk: Buffer) => {
          if (size >= maxBytes) {
            truncated = true;
            return;
          }
          const room = maxBytes - size;
          chunks.push(chunk.length > room ? chunk.subarray(0, room) : chunk);
          if (chunk.length > room) truncated = true;
          size += Math.min(chunk.length, room);
        });
        res.on("end", () => {
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (typeof v === "string") headers[k] = v;
          resolvePromise({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks).toString("utf8"), truncated });
        });
        res.on("error", reject);
      }
    );
    req.on("timeout", () => req.destroy(new Error("The request timed out")));
    req.on("error", reject);
    req.end(input.body);
  });
}
