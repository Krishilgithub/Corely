/**
 * Next.js instrumentation hook (runs once per server instance).
 *
 * 1. OpenTelemetry tracing, only when OTEL_EXPORTER_OTLP_ENDPOINT is set and only
 *    in the Node.js runtime. Spans go to that OTLP/HTTP endpoint (headers from
 *    OTEL_EXPORTER_OTLP_HEADERS, service name from OTEL_SERVICE_NAME). Every span
 *    passes through a redacting exporter first: prompt/answer attributes
 *    (input.value, output.value, llm.* messages, gen_ai.* prompts) are dropped and
 *    tokens/emails in other attributes are masked, so user content never reaches
 *    the trace backend. If another SDK (e.g. AWS ADOT via --require) already
 *    registered a tracer provider, we leave it alone.
 * 2. onRequestError: every uncaught server error is logged as one redacted JSON line.
 */
import type { Instrumentation } from "next";

export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT && !process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) return;

  try {
    const api = await import("@opentelemetry/api");
    const current = api.trace.getTracerProvider() as { getDelegate?: () => unknown };
    const delegate = current.getDelegate?.();
    if (delegate && delegate.constructor?.name !== "NoopTracerProvider") return;

    const [{ NodeTracerProvider, BatchSpanProcessor }, { OTLPTraceExporter }, { resourceFromAttributes }, { redactAttributes, redactText, logger }] =
      await Promise.all([
        import("@opentelemetry/sdk-trace-node"),
        import("@opentelemetry/exporter-trace-otlp-http"),
        import("@opentelemetry/resources"),
        import("./lib/logger"),
      ]);
    type ReadableSpan = import("@opentelemetry/sdk-trace-node").ReadableSpan;
    type SpanExporter = import("@opentelemetry/sdk-trace-node").SpanExporter;

    const redactSpan = (span: ReadableSpan): ReadableSpan =>
      new Proxy(span, {
        get(target, prop) {
          if (prop === "attributes") return redactAttributes(target.attributes);
          if (prop === "events") {
            return target.events.map((e) => ({ ...e, attributes: e.attributes ? redactAttributes(e.attributes) : e.attributes }));
          }
          if (prop === "name") return redactText(target.name);
          return Reflect.get(target, prop, target);
        },
      });

    // OTLPTraceExporter reads OTEL_EXPORTER_OTLP_(TRACES_)ENDPOINT / _HEADERS itself.
    const otlp = new OTLPTraceExporter();
    const exporter: SpanExporter = {
      export: (spans, done) => otlp.export(spans.map(redactSpan), done),
      shutdown: () => otlp.shutdown(),
      forceFlush: () => otlp.forceFlush(),
    };

    const provider = new NodeTracerProvider({
      resource: resourceFromAttributes({
        "service.name": process.env.OTEL_SERVICE_NAME || "corely",
        "service.version": process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || process.env.npm_package_version || "dev",
        "deployment.environment": process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
      }),
      spanProcessors: [new BatchSpanProcessor(exporter)],
    });
    provider.register();
    logger.info("OpenTelemetry tracing enabled", { exporter: "otlp-http" });
  } catch (error) {
    // Tracing must never stop the app from starting.
    console.error(JSON.stringify({ level: "error", msg: "OpenTelemetry setup failed", error: String((error as Error)?.message ?? error) }));
  }
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { logger } = await import("./lib/logger");
  const header = (name: string) => {
    const v = request.headers[name];
    return Array.isArray(v) ? v[0] : v;
  };
  logger.error("unhandled server error", {
    requestId: header("x-request-id") || header("x-vercel-id"),
    // Path only: query strings can carry OAuth codes and reset tokens.
    route: context.routePath,
    path: request.path.split("?")[0],
    method: request.method,
    routeType: context.routeType,
    error,
  });
};
