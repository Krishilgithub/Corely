/**
 * How a demo workspace and its sources are marked. Kept free of database imports so the ingestion
 * pipeline, the action registry and client code can all use it.
 *
 * A demo workspace has `settings.demo === true`. A demo source has `config.demo === true` and this
 * placeholder token instead of an OAuth token: it never calls the real tool.
 */
export const DEMO_TOKEN = "corely-demo";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isDemoSettings(settings: unknown): boolean {
  return isRecord(settings) && settings.demo === true;
}

export function isDemoSourceConfig(config: unknown): boolean {
  return isRecord(config) && config.demo === true;
}
