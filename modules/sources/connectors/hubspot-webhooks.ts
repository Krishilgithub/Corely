/**
 * HubSpot app webhooks (https://developers.hubspot.com/docs/api/webhooks).
 *
 * Signature v3 (https://developers.hubspot.com/docs/api/webhooks/validating-requests):
 *   X-HubSpot-Signature-v3 = base64( HMAC-SHA256( app client secret,
 *                              method + uri + rawBody + X-HubSpot-Request-Timestamp ) )
 * where `uri` is the full URL HubSpot called, with a fixed set of percent-encoded characters decoded.
 * Requests whose timestamp is more than 5 minutes away from now are refused (replay).
 *
 * A delivery is a JSON array of up to 100 events from one or more portals. Deletions remove documents
 * at once; every other change queues a hinted, debounced `source.sync` that re-reads those records.
 */
import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/webhooks/verify";
import { unionList } from "./github-linear-sync-hints";
import { HUBSPOT_KINDS, hubspotExternalId, hubspotKindOf, type HubSpotKind } from "./hubspot-render";

export const HUBSPOT_SIGNATURE_MAX_AGE_MS = 5 * 60_000;

/** Percent-encodings HubSpot decodes before signing (from their validation guide). */
const DECODE: Record<string, string> = {
  "%3A": ":",
  "%2F": "/",
  "%3F": "?",
  "%40": "@",
  "%21": "!",
  "%24": "$",
  "%27": "'",
  "%28": "(",
  "%29": ")",
  "%2A": "*",
  "%2C": ",",
  "%3B": ";",
};

export function hubspotSignatureUri(uri: string): string {
  return uri.replace(/%(3A|2F|3F|40|21|24|27|28|29|2A|2C|3B)/gi, m => DECODE[m.toUpperCase()] ?? m);
}

export function signHubSpotV3(input: { method: string; uri: string; body: string; timestamp: string; secret: string }): string {
  const source = `${input.method.toUpperCase()}${hubspotSignatureUri(input.uri)}${input.body}${input.timestamp}`;
  return createHmac("sha256", input.secret).update(source, "utf8").digest("base64");
}

/**
 * True when `signature` is a valid v3 signature for this request and the timestamp is within five
 * minutes of now. `uris` are the candidate URLs HubSpot may have signed (the request URL and the
 * public app URL, which differ behind a proxy).
 */
export function verifyHubSpotSignature(input: {
  method: string;
  uris: string[];
  body: string;
  timestamp: string | null | undefined;
  signature: string | null | undefined;
  secret: string | null | undefined;
  now?: number;
}): boolean {
  const { signature, timestamp, secret } = input;
  if (!signature || !timestamp || !secret) return false;
  if (!/^\d{10,16}$/.test(timestamp)) return false;
  const now = input.now ?? Date.now();
  if (Math.abs(now - Number(timestamp)) > HUBSPOT_SIGNATURE_MAX_AGE_MS) return false;
  const given = signature.trim();
  let ok = false;
  // Check every candidate (no early exit) so timing does not reveal which URI matched.
  for (const uri of new Set(input.uris)) {
    if (safeEqual(given, signHubSpotV3({ method: input.method, uri, body: input.body, timestamp, secret }))) ok = true;
  }
  return ok;
}

// ── Hints ────────────────────────────────────────────────────────────────────

export interface HubSpotSyncHint {
  provider: "hubspot";
  objects: Partial<Record<HubSpotKind, string[]>>;
}

export function readHubSpotHint(value: unknown): HubSpotSyncHint | null {
  const v = value as Partial<HubSpotSyncHint> | null;
  return v && v.provider === "hubspot" && v.objects && typeof v.objects === "object" ? (v as HubSpotSyncHint) : null;
}

export function mergeHubSpotHints(current: unknown, next: HubSpotSyncHint): HubSpotSyncHint {
  const a = readHubSpotHint(current);
  if (!a) return next;
  const objects: Partial<Record<HubSpotKind, string[]>> = {};
  for (const kind of HUBSPOT_KINDS) {
    const merged = unionList<string>(a.objects[kind], next.objects[kind]);
    if (merged.length) objects[kind] = merged;
  }
  return { provider: "hubspot", objects };
}

// ── Events ───────────────────────────────────────────────────────────────────

export interface HubSpotWebhookEvent {
  eventId?: number;
  subscriptionType?: string;
  portalId?: number | string;
  objectId?: number | string;
  objectTypeId?: string;
  occurredAt?: number;
  propertyName?: string;
  mergedObjectIds?: Array<number | string>;
  primaryObjectId?: number | string;
  newObjectId?: number | string;
  fromObjectId?: number | string;
  toObjectId?: number | string;
  fromObjectTypeId?: string;
  toObjectTypeId?: string;
  associationType?: string;
}

export interface HubSpotPortalPlan {
  /** Document external ids to delete now. */
  deleteExternalIds: string[];
  hint: HubSpotSyncHint | null;
}

const id = (v: unknown): string | null => (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v)) ? String(v) : null);

/** "CONTACT_TO_COMPANY" → the target kind. */
function associationTarget(type: string | undefined): HubSpotKind | null {
  const to = type?.split("_TO_")[1];
  return to ? hubspotKindOf(to.toLowerCase()) : null;
}

/** Group a delivery's events per portal into deletions and records to re-read. */
export function planHubSpotEvents(events: HubSpotWebhookEvent[]): Map<string, HubSpotPortalPlan> {
  const plans = new Map<string, HubSpotPortalPlan>();
  const deleted = new Set<string>();
  const planFor = (portal: string) => {
    let p = plans.get(portal);
    if (!p) plans.set(portal, (p = { deleteExternalIds: [], hint: null }));
    return p;
  };
  const touch = (plan: HubSpotPortalPlan, kind: HubSpotKind | null, objectId: string | null) => {
    if (!kind || !objectId) return;
    plan.hint ??= { provider: "hubspot", objects: {} };
    const list = (plan.hint.objects[kind] ??= []);
    if (!list.includes(objectId) && list.length < 500) list.push(objectId);
  };

  for (const e of events) {
    const portal = id(e.portalId);
    const [object, action] = (e.subscriptionType ?? "").split(".");
    if (!portal || !object || !action) continue;
    const kind = object === "object" ? hubspotKindOf(e.objectTypeId) : hubspotKindOf(object);
    const objectId = id(e.objectId);
    const plan = planFor(portal);

    switch (action) {
      case "deletion":
      case "privacyDeletion":
        if (kind && objectId) {
          plan.deleteExternalIds.push(hubspotExternalId(kind, objectId));
          deleted.add(`${portal}:${kind}:${objectId}`);
        }
        break;
      case "merge": {
        const primary = id(e.primaryObjectId) ?? id(e.newObjectId) ?? objectId;
        for (const merged of e.mergedObjectIds ?? []) {
          const m = id(merged);
          if (kind && m && m !== primary) plan.deleteExternalIds.push(hubspotExternalId(kind, m));
        }
        touch(plan, kind, primary);
        break;
      }
      case "associationChange": {
        const fromKind = e.fromObjectTypeId ? hubspotKindOf(e.fromObjectTypeId) : kind;
        const toKind = e.toObjectTypeId ? hubspotKindOf(e.toObjectTypeId) : associationTarget(e.associationType);
        touch(plan, fromKind, id(e.fromObjectId) ?? objectId);
        touch(plan, toKind, id(e.toObjectId));
        break;
      }
      default:
        // creation, propertyChange, restore, and anything new: re-read the record.
        touch(plan, kind, objectId);
    }
  }

  // A record deleted in this delivery is not re-read, even if an earlier event touched it.
  for (const [portal, plan] of plans) {
    if (plan.hint) {
      for (const kind of HUBSPOT_KINDS) {
        const kept = (plan.hint.objects[kind] ?? []).filter(o => !deleted.has(`${portal}:${kind}:${o}`));
        if (kept.length) plan.hint.objects[kind] = kept;
        else delete plan.hint.objects[kind];
      }
      if (Object.keys(plan.hint.objects).length === 0) plan.hint = null;
    }
    plan.deleteExternalIds = [...new Set(plan.deleteExternalIds)];
    if (!plan.hint && plan.deleteExternalIds.length === 0) plans.delete(portal);
  }
  return plans;
}
