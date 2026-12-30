import { NodeHttpClient } from "@effect/platform-node";
import { Config, ConfigProvider, Context, Effect, Layer, Option, Predicate, Tracer } from "effect";
import { HttpClient, HttpMiddleware } from "effect/http";
import { OtlpExporter, OtlpSerialization, OtlpTracer } from "effect/observability";
import { Statement } from "effect/sql";

import { Project } from "@fleetfrog/domain/Project/Project.aggregate";
import { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import {
  ClientRpcs,
  HistoryRpcs,
  LibraryRpcs,
  ProjectRpcs,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DashboardRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { RequestTrace } from "@fleetfrog/protocol/domain/requestTrace";
import { PairingRpcs } from "@fleetfrog/protocol/pairing/rpcs";

import { statementName } from "./persistence/statementTrace.ts";

import type { Rpc } from "effect/rpc";

type Diagnostic =
  | "job"
  | "step"
  | "commit"
  | "rename"
  | "renameStep"
  | "history"
  | "historyRequest";

const DiagnosticSpan = Context.Reference<Diagnostic | null>("fleetfrog/DiagnosticSpan", {
  defaultValue: () => null,
});

export function diagnostic(kind: Diagnostic) {
  return { annotations: Context.make(DiagnosticSpan, kind) };
}

export function traceRequest(rpc: Rpc.AnyWithProps) {
  const trace = Context.get(rpc.annotations, RequestTrace);

  return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    trace === null
      ? effect
      : effect.pipe(
          Effect.withSpan(rpc._tag, {
            ...diagnostic(trace === "history" ? "historyRequest" : "rename"),
            kind: "server",
            root: true,
          }),
        );
}

export function traceDatabase<A, E, R>(effect: Effect.Effect<A, E, R>) {
  const quiet = Effect.withTracerEnabled(effect, false);

  return Effect.withFiber<A, E, R>((fiber) =>
    fiber.getRef(Statement.SpanPropagationEnabled) ? effect : quiet,
  );
}

const projectSpans = new Set(
  Project.definition.commands.flatMap(({ tag }) => [
    `Domain.send Project.${tag}`,
    `Domain.decide Project.${tag}`,
  ]),
);

function requestName(name: string) {
  if (HistoryRpcs.requests.has(name)) {
    return `History.${name}`;
  }

  if (LibraryRpcs.requests.has(name)) {
    return `Library.${name}`;
  }

  if (ProjectRpcs.requests.has(name)) {
    return `Projects.${name}`;
  }

  if (
    ClientRpcs.requests.has(name) ||
    DashboardRpcs.requests.has(name) ||
    AgentRpcs.requests.has(name) ||
    PairingRpcs.requests.has(name)
  ) {
    return name;
  }

  return undefined;
}

const controlStatements = [
  "BEGIN",
  "COMMIT",
  "ROLLBACK TO SAVEPOINT",
  "ROLLBACK",
  "SAVEPOINT",
  "RELEASE SAVEPOINT",
];

function traceHub(otlp: Tracer.Tracer) {
  const exported = new WeakSet<Tracer.AnySpan>();

  return Tracer.make({
    span(options) {
      const kind = Context.get(options.annotations, DiagnosticSpan);
      const request = options.kind === "server" ? requestName(options.name) : undefined;
      let parent = Option.getOrUndefined(options.parent);

      const decision =
        parent?._tag === "ExternalSpan" &&
        options.kind === "server" &&
        projectSpans.has(options.name) &&
        options.name.startsWith("Domain.decide ");

      while (parent?._tag === "Span" && !exported.has(parent)) {
        parent = Option.getOrUndefined(parent.parent);
      }

      if (
        (parent?._tag === "ExternalSpan" && !decision) ||
        request ||
        kind === "historyRequest" ||
        kind === "job"
      ) {
        parent = undefined;
      }

      const control =
        parent?._tag === "Span" && parent.name === "sql.transaction" && options.kind === "client"
          ? controlStatements.find(
              (operation) => options.name === operation || options.name.startsWith(operation + " "),
            )
          : undefined;

      const sql = options.name === "sql.execute" || options.name === "sql.transaction";
      const http = options.kind === "server" && options.name === "HTTP request";

      const selected =
        request ||
        http ||
        control ||
        (parent && (sql || projectSpans.has(options.name))) ||
        (kind !== null && (kind !== "renameStep" || parent));

      if (!selected) {
        return new Tracer.NativeSpan(options);
      }

      const span = otlp.span({
        ...options,
        name: request ?? (control ? `SQL ${control}` : options.name),
        sampled: true,
        links: [],
        parent: Option.fromUndefinedOr(parent),
      });

      exported.add(span);

      return span;
    },
  });
}

const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const outcomes = new Set(["Denied", "Held", "Invalid", "Conflict", "Unavailable"]);
const waitTime = "db.client.connection.wait_time_ms";

function diagnosticFields({ name, attributes }: OtlpTracer.ScopeSpan["spans"][number]) {
  if (name === "HTTP request") {
    const method = attributes.find(({ key }) => key === "http.request.method")?.value.stringValue;

    return { name: method && methods.has(method) ? `HTTP ${method}` : name, attributes: [] };
  }

  if (name === "sql.execute" || name === "sql.transaction") {
    const query = attributes.find(({ key }) => key === "db.query.text")?.value.stringValue;

    return {
      name: name === "sql.execute" ? statementName(query ?? "") : name,
      attributes: attributes.flatMap(({ key, value }) => {
        const ms = value.doubleValue ?? value.intValue;

        return key === waitTime && Predicate.isNumber(ms) && Number.isFinite(ms) && ms >= 0
          ? [{ key: waitTime, value: { doubleValue: ms } }]
          : [];
      }),
    };
  }

  const interrupted = attributes.some(
    ({ key, value }) => key === "effect.fiber.interrupted" && value.boolValue,
  );

  const outcome = attributes.find(({ key }) => key === "fleetfrog.outcome")?.value.stringValue;

  const suffix = interrupted
    ? ".Interrupted"
    : outcome && outcomes.has(outcome)
      ? `.${outcome}`
      : "";

  return { name: name + suffix, attributes: [] };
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
          ...diagnosticFields(span),
          kind: span.kind,
          startTimeUnixNano: span.startTimeUnixNano,
          endTimeUnixNano: span.endTimeUnixNano,
          status: { code: span.status.code },
          parentSpanId: span.parentSpanId,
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

    return Layer.mergeAll(
      Layer.succeed(Statement.SpanPropagationEnabled)(true),
      Layer.succeed(Statement.SpanNameGenerator)(() => "sql.execute"),
      Layer.succeed(HttpMiddleware.SpanNameGenerator)(() => "HTTP request"),
      Layer.effect(Tracer.Tracer)(
        OtlpTracer.make({
          url: `http://127.0.0.1:${port}/v1/traces`,
          resource: { serviceName: "fleetfrog-hub" },
        }).pipe(Effect.map(traceHub)),
      ),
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
