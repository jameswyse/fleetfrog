import { NodeHttpClient } from "@effect/platform-node";
import { Config, ConfigProvider, Effect, Layer, Option, Schema, Tracer } from "effect";
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability";

const renameSteps = new Set([
  "DashboardSessions.viewer",
  "MachineStore.find",
  "MachineStore.rename",
  "ActivityFeed.recordEvent",
]);

const validParent = Schema.is(
  Schema.Struct({
    traceId: Schema.String.check(Schema.isPattern(/^(?!0{32}$)[0-9a-f]{32}$/)),
    spanId: Schema.String.check(Schema.isPattern(/^(?!0{16}$)[0-9a-f]{16}$/)),
  }),
);

const projectSteps = new Set([
  "Projects.operation",
  "Projects.authorize",
  "Projects.commit",
  "Domain.send Project.EditProject",
  "Projects.view",
]);

function traceDashboard(otlp: Tracer.Tracer) {
  return Tracer.make({
    span(options) {
      const parent = Option.getOrUndefined(options.parent);
      const request = options.kind === "server" && options.name === "RenameMachine";

      const step =
        parent?._tag === "Span" &&
        parent.kind === "server" &&
        parent.name === "RenameMachine" &&
        renameSteps.has(options.name);

      if (!request && !step && !projectSteps.has(options.name)) {
        return new Tracer.NativeSpan(options);
      }

      return otlp.span({
        ...options,
        links: [],
        parent: Option.filter(options.parent, validParent),
      });
    },
  });
}

function withoutPrivateData(data: OtlpTracer.TraceData): OtlpTracer.TraceData {
  return {
    resourceSpans: data.resourceSpans.map(({ resource, scopeSpans }) => ({
      resource,
      scopeSpans: scopeSpans.map(({ scope, spans }) => ({
        scope,
        spans: spans.map((span) => ({
          traceId: span.traceId,
          spanId: span.spanId,
          parentSpanId: span.parentSpanId,
          name: span.name,
          kind: span.kind,
          startTimeUnixNano: span.startTimeUnixNano,
          endTimeUnixNano: span.endTimeUnixNano,
          status: { code: span.status.code },
          attributes: [],
          droppedAttributesCount: 0,
          events: [],
          droppedEventsCount: 0,
          links: [],
          droppedLinksCount: 0,
        })),
      })),
    })),
  };
}

export const DashboardTracing = Layer.unwrap(
  Effect.gen(function* () {
    const port = yield* Config.Port("FLEETFROG_TRACE_PORT").pipe(Config.withDefault(null));

    if (port === null) {
      return Layer.empty;
    }

    return Layer.effect(Tracer.Tracer)(
      OtlpTracer.make({
        url: `http://127.0.0.1:${port}/v1/traces`,
        resource: { serviceName: "fleetfrog-hub" },
      }).pipe(Effect.map(traceDashboard)),
    ).pipe(
      Layer.updateService(OtlpSerialization.OtlpSerialization, (json) => ({
        ...json,
        traces: (data) => json.traces(withoutPrivateData(data)),
      })),
      Layer.provide([
        ConfigProvider.layer(ConfigProvider.fromUnknown({})),
        OtlpExporter.layerFlusher,
        OtlpSerialization.layerJson,
        NodeHttpClient.layerNodeHttp,
      ]),
    );
  }),
);
