import { ConfigProvider, DateTime, Effect, Layer, Option, Predicate, Stream } from "effect";
import { assert, test } from "ubqtest";

import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installation } from "../client/testInstallation.ts";
import { connect, reply } from "../client/testMcpClient.ts";
import { HubTracing } from "../hubTracing.ts";
import { readSpans, traceReceiver } from "../testTraceReceiver.ts";

const viewer = "https://grafana.example.test/explore?left=private-filter&orgId=1";

const tracingTo = (endpoint: string) =>
  HubTracing.pipe(
    Layer.provide(
      ConfigProvider.layer(
        ConfigProvider.fromUnknown({
          OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: endpoint,
          FLEETFROG_TRACE_VIEWER_URL: viewer,
        }),
      ),
    ),
  );

const allowSettings = (id: string) =>
  ({
    _tag: "Update",
    id,
    revision: 1,
    label: "Workshop",
    historyRead: false,
    projects: "all",
    settingsWrite: true,
  }) as const;

test(
  "only administrators can see the destination and switch tracing from the dashboard or an authorised client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { bodies, port } = yield* traceReceiver;
      const destination = `http://127.0.0.1:${port}`;
      const tracing = tracingTo(destination + "/private-path");

      yield* Effect.gen(function* () {
        const hub = yield* installation;
        const cookie = yield* hub.signIn("private-owner");
        const member = yield* hub.signIn("private-member", "user");
        const headers = { cookie };
        const denied = { headers: { cookie: member } };

        const read = (enabled: boolean) =>
          hub.dashboard.WatchTracing(undefined, { headers }).pipe(
            Stream.filter((value) => value.enabled === enabled),
            Stream.runHead,
            Effect.map(Option.getOrThrow),
            Effect.timeout("5 seconds"),
          );

        assert.deepEqual(yield* read(false), {
          destination,
          viewer,
          development: false,
          enabled: false,
          failure: null,
          lastSent: null,
        });
        assert.equal(
          (yield* Effect.flip(hub.dashboard.SetTracing({ enabled: true }, denied)))._tag,
          "Forbidden",
        );
        assert.equal(
          (yield* Effect.flip(hub.dashboard.WatchTracing(undefined, denied).pipe(Stream.runHead)))
            ._tag,
          "Forbidden",
        );

        const memberGrant = yield* hub.grant(member, "read");
        assert.equal((yield* hub.rpc(member, allowSettings(memberGrant.id))).outcome, "Success");
        const { call: asMember } = yield* connect(memberGrant.env);
        assert.equal((yield* asMember("actions-list", { area: "tracing" })).isError, true);

        const grant = yield* hub.grant(cookie, "read");
        const { call: refused } = yield* connect(grant.env);
        assert.equal((yield* refused("actions-list", { area: "tracing" })).isError, true);
        assert.equal((yield* hub.rpc(cookie, allowSettings(grant.id))).outcome, "Success");

        const { call } = yield* connect(grant.env);
        const page = reply(yield* call("actions-list", { area: "tracing" }));
        assert(page.revision);
        assert.equal(
          (yield* asMember("actions-run", {
            action: "SetTracing",
            revision: page.revision,
            input: { enabled: true },
          })).isError,
          true,
        );
        assert.match(page.current, { sendsTo: destination, viewer, enabled: false });
        assert.notContains(JSON.stringify(page), "private-path");
        assert.equal(bodies.length, 0);
        assert.match(
          reply(
            yield* call("actions-run", {
              action: "SetTracing",
              revision: page.revision,
              input: { enabled: true },
            }),
          ),
          { applied: "SetTracing" },
        );
        yield* read(true);
        yield* hub.readActivity(cookie);
        yield* hub.dashboard.SetTracing({ enabled: false }, { headers });

        const off = yield* hub.dashboard.WatchTracing(undefined, { headers }).pipe(
          Stream.filter((value) => !value.enabled && value.lastSent !== null),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
          Effect.timeout("5 seconds"),
        );

        assert.equal(off.viewer, viewer);
        assert(off.lastSent);
        const refreshed = reply(yield* call("actions-list", { area: "tracing" }));
        assert.equal(refreshed.revision, page.revision);
        assert.match(refreshed.current, {
          enabled: false,
          lastSent: DateTime.formatIso(off.lastSent),
        });
        const entries = JSON.stringify((yield* hub.readActivity(cookie)).entries);
        assert.equal(entries.match(/TracingChanged/g)?.length, 2);
      }).pipe(Effect.scoped, Effect.provide(tracing));

      assert.notContains(bodies.join(""), "private-");
      assert(
        readSpans(bodies).some(
          (span) => span.name.startsWith("SQL ") && span.attributes.length > 0,
        ),
      );
    }),
  ),
);

test(
  "a client cannot enable a different receiver with an earlier tracing revision",
  liveEffect(() =>
    Effect.gen(function* () {
      const { port, bodies } = yield* traceReceiver;

      const visit = (path: string, previous?: string) =>
        Effect.gen(function* () {
          const hub = yield* installation;
          const cookie = yield* hub.signIn("owner");
          const grant = yield* hub.grant(cookie, "read");
          yield* hub.rpc(cookie, allowSettings(grant.id));
          const { call } = yield* connect(grant.env);
          const page = reply(yield* call("actions-list", { area: "tracing" }));
          assert(Predicate.isString(page.revision));

          if (previous) {
            const stale = yield* call("actions-run", {
              action: "SetTracing",
              revision: previous,
              input: { enabled: true },
            });

            assert.equal(stale.isError, true);
            assert.match(reply(yield* call("actions-list", { area: "tracing" })).current, {
              enabled: false,
            });
          }

          return page.revision;
        }).pipe(Effect.scoped, Effect.provide(tracingTo(`http://127.0.0.1:${port}/${path}`)));

      const previous = yield* visit("first");
      const current = yield* visit("second", previous);
      assert(previous !== current);
      assert.equal(bodies.length, 0);
    }),
  ),
);
