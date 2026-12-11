/**
 * Server side of the workspace connector policy (lib/connector-policy.ts): reading it, and the
 * checks the rest of the app calls at its choke points:
 *   - connect start (lib/oauth-state.ts beginOAuthConnect): may this person connect this tool?
 *   - first sync (lib/jobs/source-sync.ts enqueueSourceSync, trigger "connect"): apply the admin's
 *     default visibility and schedule to the new source
 *   - every sync (handleSourceSync): a connector turned off pauses its sources
 *   - indexing (modules/sources/pipeline.ts upsertDocument): exclusion rules
 *   - automations (lib/actions/registry.ts, lib/workflows/engine.ts): read only / always ask first
 */
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import {
  ACTION_PROVIDER_SOURCE_TYPE,
  effectiveRule,
  exclusionReason,
  hasExcludeRules,
  mergeExclude,
  readConnectorPolicy,
  readExclude,
  type ConnectorActionMode,
  type ConnectorPolicy,
  type EffectiveRule,
  type ExcludeRules,
} from "./connector-policy";
import { SYNC_INTERVAL_MINUTES } from "./source-schedule";

export async function loadConnectorPolicy(workspaceId: string): Promise<ConnectorPolicy> {
  const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  return readConnectorPolicy(ws?.settings);
}

/** Ids of the teams this person belongs to in the workspace (connect rules can name teams). */
export async function teamIdsOf(workspaceId: string, userId: string): Promise<string[]> {
  const teams = await prisma.team.findMany({ where: { workspaceId, users: { some: { id: userId } } }, select: { id: true } });
  return teams.map((t) => t.id);
}

export async function loadRule(workspaceId: string, type: string): Promise<EffectiveRule> {
  return effectiveRule(await loadConnectorPolicy(workspaceId), type);
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** The rules that apply to one source: the admin's for its connector plus the source's own. */
export function sourceExcludeRules(workspaceSettings: unknown, type: string, sourceConfig: unknown): ExcludeRules {
  const rule = effectiveRule(readConnectorPolicy(workspaceSettings), type);
  return mergeExclude(rule.exclude, readExclude(obj(sourceConfig).exclude));
}

/**
 * Apply the admin's defaults to a source that was just connected and hasn't synced: who sees it
 * (only when the connect callback didn't store a choice) and the default schedule. Never throws:
 * a policy hiccup must not stop the first sync.
 */
export async function applyConnectDefaults(sourceId: string): Promise<void> {
  try {
    const source = await prisma.source.findUnique({
      where: { id: sourceId },
      select: { id: true, type: true, config: true, lastSyncedAt: true, syncIntervalMinutes: true, workspace: { select: { settings: true } } },
    });
    if (!source || source.lastSyncedAt) return;
    const rule = effectiveRule(readConnectorPolicy(source.workspace.settings), source.type);
    const config = obj(source.config);
    const data: Prisma.SourceUpdateInput = {};
    if (rule.defaultVisibility && config.permissions === undefined) {
      const next: Record<string, unknown> = { ...config, permissions: rule.defaultVisibility };
      if (rule.defaultVisibility === "roles") {
        if (rule.defaultRoleIds.length === 0) next.permissions = "private";
        else next.sharedRoleIds = rule.defaultRoleIds;
      }
      data.config = next as Prisma.InputJsonObject;
    }
    let interval = source.syncIntervalMinutes;
    if (rule.defaultIntervalMinutes) interval = rule.defaultIntervalMinutes;
    if (rule.minIntervalMinutes && interval < rule.minIntervalMinutes) interval = rule.minIntervalMinutes;
    if (interval !== source.syncIntervalMinutes) data.syncIntervalMinutes = interval;
    if (Object.keys(data).length) await prisma.source.update({ where: { id: source.id }, data });
  } catch (err) {
    console.error("[connector-policy] applying connect defaults failed:", err instanceof Error ? err.message : err);
  }
}

/** True when an admin turned this source's connector off (its syncs pause; data stays). */
export async function isConnectorOff(workspaceId: string, type: string): Promise<boolean> {
  try {
    return (await loadRule(workspaceId, type)).availability === "off";
  } catch {
    return false;
  }
}

/** What automations may do in the tool behind an action provider ("allowed" for non-connector providers). */
export async function actionModeFor(workspaceId: string, provider: string): Promise<ConnectorActionMode> {
  const type = ACTION_PROVIDER_SOURCE_TYPE[provider];
  if (!type) return "allowed";
  try {
    return (await loadRule(workspaceId, type)).actions;
  } catch {
    return "allowed";
  }
}

/**
 * After an admin raises a connector's slowest-allowed interval, existing sources syncing faster
 * move up to it. Returns how many changed.
 */
export async function clampSourceIntervals(workspaceId: string, type: string, minMinutes: number): Promise<number> {
  const res = await prisma.source.updateMany({
    where: { workspaceId, type, syncIntervalMinutes: { lt: minMinutes } },
    data: { syncIntervalMinutes: minMinutes },
  });
  return res.count;
}

/** Intervals the schedule picker offers under a minimum (always at least the slowest). */
export function allowedIntervals(minMinutes: number | null): number[] {
  const list = SYNC_INTERVAL_MINUTES.filter((m) => minMinutes === null || m >= minMinutes);
  return list.length ? list : [SYNC_INTERVAL_MINUTES[SYNC_INTERVAL_MINUTES.length - 1]];
}

/**
 * Remove documents already stored that the current exclusion rules leave out, for one source.
 * Runs right after the rules change, so excluded content disappears at once instead of waiting for
 * a full sync (incremental syncs never revisit old items). Returns how many were removed.
 */
export async function purgeExcludedDocuments(sourceId: string): Promise<number> {
  const source = await prisma.source.findUnique({
    where: { id: sourceId },
    select: { id: true, type: true, config: true, workspace: { select: { settings: true } } },
  });
  if (!source) return 0;
  const rules = sourceExcludeRules(source.workspace.settings, source.type, source.config);
  if (!hasExcludeRules(rules)) return 0;
  const now = Date.now();
  let removed = 0;
  let cursor: string | undefined;
  for (;;) {
    const page = await prisma.document.findMany({
      where: { sourceId: source.id },
      select: { id: true, title: true, url: true, fileType: true, sourceUpdatedAt: true, metadata: true },
      orderBy: { id: "asc" },
      take: 500,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    if (page.length === 0) break;
    const ids = page
      .filter((d) => exclusionReason({ ...d, metadata: obj(d.metadata) }, rules, now))
      .map((d) => d.id);
    if (ids.length) removed += (await prisma.document.deleteMany({ where: { id: { in: ids } } })).count;
    cursor = page[page.length - 1].id;
    if (page.length < 500) break;
  }
  if (removed) {
    const itemsIndexed = await prisma.document.count({ where: { sourceId: source.id, indexStatus: { not: "failed" } } });
    await prisma.source.update({ where: { id: source.id }, data: { itemsIndexed } });
  }
  return removed;
}

/** purgeExcludedDocuments for every source of one connector in a workspace. */
export async function purgeExcludedForType(workspaceId: string, type: string): Promise<number> {
  const sources = await prisma.source.findMany({ where: { workspaceId, type }, select: { id: true } });
  let removed = 0;
  for (const s of sources) removed += await purgeExcludedDocuments(s.id);
  return removed;
}
