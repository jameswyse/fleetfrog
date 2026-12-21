import { NodeHttpClient } from "@effect/platform-node";
import { Config, ConfigProvider, Effect, Layer, Option, Schema, Tracer } from "effect";
import { HttpClient } from "effect/http";
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability";

import { Project } from "@fleetfrog/domain/Project/Project.aggregate";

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
  ...Project.definition.commands.map(({ tag }) => "Domain.send Project." + tag),
  "Projects.view",
]);

const historyRequests = new Set(["HistorySource", "HistoryPosition", "HistoryBatch"]);

const historySteps = new Set([
  "History.source",
  "History.position",
  "History.append",
  "History.transaction",
  "History.request",
]);

function traceHub(otlp: Tracer.Tracer) {
  return Tracer.make({
    span(options) {
      const parent = Option.getOrUndefined(options.parent);

      const request =
        options.kind === "server" &&
        (options.name === "RenameMachine" || historyRequests.has(options.name));

      const step =
        parent?._tag === "Span" &&
        parent.kind === "server" &&
        parent.name === "RenameMachine" &&
        renameSteps.has(options.name);

      if (!request && !step && !projectSteps.has(options.name) && !historySteps.has(options.name)) {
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

const reads = new Set(["Sessions", "Session", "Search", "Usage"]);
const outcomes = new Set(["Denied", "Held", "Invalid", "Conflict", "Unavailable"]);

function diagnosticName({ name, attributes }: OtlpTracer.ScopeSpan["spans"][number]) {
  if (!historySteps.has(name) && !historyRequests.has(name)) {
    return name;
  }

  const read = attributes.find(({ key }) => key === "history.read")?.value.stringValue;

  const operation =
    name === "History.request" && read && reads.has(read) ? `History.${read}` : name;

  if (attributes.some(({ key, value }) => key === "effect.fiber.interrupted" && value.boolValue)) {
    return `${operation}.Interrupted`;
  }

  const outcome = attributes.find(({ key }) => key === "fleetfrog.outcome")?.value.stringValue;

  return outcome && outcomes.has(outcome) ? `${operation}.${outcome}` : operation;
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
          parentSpanId:
            historyRequests.has(span.name) || span.name === "History.request"
              ? undefined
              : span.parentSpanId,
          name: diagnosticName(span),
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

export const HubTracing = Layer.unwrap(
  Effect.gen(function* () {
    const port = yield* Config.Port("FLEETFROG_TRACE_PORT").pipe(Config.withDefault(null));

    if (port === null) {
      return Layer.empty;
    }

    return Layer.effect(Tracer.Tracer)(
      OtlpTracer.make({
        url: `http://127.0.0.1:${port}/v1/traces`,
        resource: { serviceName: "fleetfrog-hub" },
      }).pipe(Effect.map(traceHub)),
    ).pipe(
      Layer.updateService(HttpClient.HttpClient, (client) =>
        client.pipe(
          HttpClient.tap((response) => Effect.ignore(response.arrayBuffer)),
          HttpClient.timeout("2 seconds"),
        ),
      ),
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
