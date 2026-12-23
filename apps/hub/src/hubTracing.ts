import { NodeHttpClient } from "@effect/platform-node";
import { Config, ConfigProvider, Context, Effect, Layer, Option, Schema, Tracer } from "effect";
import { HttpClient } from "effect/http";
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability";

import { RequestTrace } from "@fleetfrog/protocol/domain/requestTrace";

import type { Rpc } from "effect/rpc";

type Diagnostic = "step" | "commit" | "rename" | "renameStep" | "history" | "historyRequest";

const DiagnosticSpan = Context.Reference<Diagnostic | null>("fleetfrog/DiagnosticSpan", {
  defaultValue: () => null,
});

export function diagnostic(kind: Diagnostic) {
  return { annotations: Context.make(DiagnosticSpan, kind) };
}

export function traceRequest(rpc: Rpc.AnyWithProps, parent: Tracer.ExternalSpan | undefined) {
  const trace = Context.get(rpc.annotations, RequestTrace);

  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    trace === null
      ? effect
      : effect.pipe(
          Effect.withSpan(rpc._tag, {
            ...diagnostic(trace === "history" ? "historyRequest" : "rename"),
            kind: "server",
            parent,
          }),
        );
}

const validParent = Schema.is(
  Schema.Struct({
    traceId: Schema.String.check(Schema.isPattern(/^(?!0{32}$)[0-9a-f]{32}$/)),
    spanId: Schema.String.check(Schema.isPattern(/^(?!0{16}$)[0-9a-f]{16}$/)),
  }),
);

function traceHub(otlp: Tracer.Tracer) {
  return Tracer.make({
    span(options) {
      const kind = Context.get(options.annotations, DiagnosticSpan);
      let parent = Option.getOrUndefined(options.parent);

      if (kind === "renameStep") {
        while (
          parent?._tag === "Span" &&
          Context.get(parent.annotations, DiagnosticSpan) === null
        ) {
          parent = Option.getOrUndefined(parent.parent);
        }
      }

      const parentKind = parent && Context.get(parent.annotations, DiagnosticSpan);
      const decision = parentKind === "commit" && options.kind === "client";

      if (!decision && (kind === null || (kind === "renameStep" && parentKind !== "rename"))) {
        return new Tracer.NativeSpan(options);
      }

      const span = otlp.span({
        ...options,
        links: [],
        parent: Option.filter(Option.fromUndefinedOr(parent), validParent),
      });

      if (decision) {
        span.attribute("fleetfrog.diagnostic", "decision");
      } else if (kind === "historyRequest" || kind === "history") {
        span.attribute("fleetfrog.diagnostic", kind);
      }

      return span;
    },
  });
}

const reads = new Set([
  "Sessions",
  "SessionCounts",
  "RecentSessions",
  "Outline",
  "Conversation",
  "Event",
  "PromptTotals",
  "StartedTotals",
  "PromptSteps",
  "Timeline",
  "Search",
  "SessionMatches",
  "Usage",
  "Session",
]);

const outcomes = new Set(["Denied", "Held", "Invalid", "Conflict", "Unavailable"]);

function optedIn(span: OtlpTracer.ScopeSpan["spans"][number]) {
  return (
    !span.attributes.some(
      ({ key, value }) => key === "fleetfrog.diagnostic" && value.stringValue === "decision",
    ) || span.attributes.some(({ key }) => key === "domain.aggregate" || key === "domain.decision")
  );
}

function diagnosticFields({
  name,
  attributes,
  parentSpanId: parent,
}: OtlpTracer.ScopeSpan["spans"][number]) {
  const kind = attributes.find(({ key }) => key === "fleetfrog.diagnostic")?.value.stringValue;
  const parentSpanId = kind === "historyRequest" ? undefined : parent;

  if (kind !== "history" && kind !== "historyRequest") {
    return { name, parentSpanId };
  }

  const read = attributes.find(({ key }) => key === "history.read")?.value.stringValue;

  const operation = read && reads.has(read) ? `History.${read}` : name;

  if (attributes.some(({ key, value }) => key === "effect.fiber.interrupted" && value.boolValue)) {
    return { name: `${operation}.Interrupted`, parentSpanId };
  }

  const outcome = attributes.find(({ key }) => key === "fleetfrog.outcome")?.value.stringValue;

  return {
    name: outcome && outcomes.has(outcome) ? `${operation}.${outcome}` : operation,
    parentSpanId,
  };
}

function withoutPrivateData(data: OtlpTracer.TraceData): OtlpTracer.TraceData {
  return {
    resourceSpans: data.resourceSpans.map(({ resource, scopeSpans }) => ({
      resource,
      scopeSpans: scopeSpans.map(({ scope, spans }) => ({
        scope,
        spans: spans.filter(optedIn).map((span) => ({
          traceId: span.traceId,
          spanId: span.spanId,
          ...diagnosticFields(span),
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
