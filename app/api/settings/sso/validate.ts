/** Input rules for SSO connections (used by POST /api/settings/sso and PATCH /api/settings/sso/:id). */
import { X509Certificate } from "node:crypto";
import { z } from "zod";
import { normalizeCertificates } from "@/lib/sso/saml";

const httpsUrl = z
  .string()
  .trim()
  .max(2048)
  .url("Enter a full URL starting with https://")
  .refine((v) => v.startsWith("https://"), "The URL must start with https://");

export const connectionFields = z.object({
  name: z.string().trim().min(1, "Give the connection a name").max(100),
  enabled: z.boolean(),
  enforce: z.boolean(),
  jitProvisioning: z.boolean(),
  defaultRoleId: z.string().uuid().nullable(),
  issuer: httpsUrl,
  clientId: z.string().trim().min(1, "Enter the client ID").max(512),
  /** Write-only. "" or absent keeps the stored secret. */
  clientSecret: z.string().max(2048),
  samlEntityId: z.string().trim().min(1, "Enter the IdP entity ID (Issuer)").max(1024),
  samlSsoUrl: httpsUrl,
  samlCertificate: z.string().max(20_000),
});

export const createSchema = connectionFields.partial().extend({ type: z.enum(["oidc", "saml"]), name: connectionFields.shape.name });
export const patchSchema = connectionFields.partial();

/** Parses a pasted IdP certificate. Returns the PEM to store, or an error for the person. */
export function checkCertificate(input: string): { pem: string; notAfter: Date } | { error: string } {
  const pems = normalizeCertificates(input).filter((p) => p.includes("BEGIN CERTIFICATE"));
  if (pems.length === 0) return { error: "Paste the IdP's X.509 signing certificate (PEM or base64)." };
  try {
    const cert = new X509Certificate(pems[0]);
    const notAfter = new Date(cert.validTo);
    if (notAfter.getTime() < Date.now()) return { error: `That certificate expired on ${notAfter.toDateString()}.` };
    return { pem: pems.join("\n"), notAfter };
  } catch {
    return { error: "That certificate couldn't be read. Paste the whole PEM, including the BEGIN/END lines." };
  }
}

/** What is missing before a connection can be enabled. */
export function missingForEnable(c: {
  type: string;
  issuer: string | null;
  clientId: string | null;
  clientSecretEnc: string | null;
  samlEntityId: string | null;
  samlSsoUrl: string | null;
  samlCertificate: string | null;
}): string | null {
  if (c.type === "oidc") {
    if (!c.issuer) return "Enter the issuer URL first.";
    if (!c.clientId) return "Enter the client ID first.";
    if (!c.clientSecretEnc) return "Enter the client secret first.";
  } else {
    if (!c.samlSsoUrl) return "Enter the IdP single sign-on URL first.";
    if (!c.samlEntityId) return "Enter the IdP entity ID first.";
    if (!c.samlCertificate) return "Paste the IdP certificate first.";
  }
  return null;
}
