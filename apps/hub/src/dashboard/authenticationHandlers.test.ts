import { randomUUID } from "node:crypto";

import { Effect, Layer, Redacted } from "effect";
import { Headers } from "effect/http";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { AuthenticationRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Email, type OidcInput } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { OidcSignIn } from "../auth/oidcSignIn.ts";
import { ProviderIconStore } from "../auth/providerIconStore.ts";
import { UserStore } from "../auth/userStore.ts";
import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AuthenticationHandlers } from "./authenticationHandlers.ts";
import { ChangeNotices } from "./changeNotices.ts";

const services = Layer.merge(DashboardAuthenticationLive, AuthenticationHandlers).pipe(
  Layer.provideMerge(
    Layer.mock(OidcSignIn, {
      prepare: () => Effect.succeed("pending"),
      discoverIssuer: ({ issuerUrl }) => Effect.succeed(issuerUrl),
    }),
  ),
  Layer.provideMerge(ProviderIconStore.layer),
  Layer.provideMerge(Layer.merge(DashboardSessions.layer, ChangeNotices.layer)),
  Layer.provideMerge(UserStore.layer),
  Layer.provideMerge(AuthSettingsStore.layer),
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(TestDatabase),
);

const setup = Effect.gen(function* () {
  const auth = yield* AuthSettingsStore;
  const users = yield* UserStore;
  const sessions = yield* DashboardSessions;
  const client = yield* RpcTest.makeClient(AuthenticationRpcs);

  const admin = yield* users.create({
    displayName: "Ada",
    email: Email.make("ada@example.test"),
    role: "admin",
    passwordHash: randomUUID(),
  });

  const oidc = {
    providerName: "SSO",
    issuerUrl: "https://issuer.example.test",
    clientId: "dashboard",
    clientSecret: randomUUID(),
    requiredGroup: null,
    adminGroup: null,
  };

  yield* auth.update((current) => ({ ...current, provider: true, oidc }));
  yield* ProviderIconStore.use((icons) =>
    icons.replace({ data: Uint8Array.of(1), mediaType: "image/png", source: "uploaded" }),
  );

  const headers = Headers.fromInput({
    cookie: "fleetfrog_session=" + (yield* sessions.start(admin.id)),
  });

  const credentials = {
    issuerUrl: oidc.issuerUrl,
    clientId: oidc.clientId,
    clientSecret: Redacted.make(randomUUID()),
  };

  return { auth, sessions, client, oidc, headers, admin, credentials };
});

test(
  "leaving before signing in leaves the provider unconfigured",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, headers, credentials, oidc } = yield* setup;
      yield* auth.update((current) => ({
        ...current,
        passwords: true,
        provider: false,
        oidc: null,
      }));
      const before = yield* auth.current;
      const { clientSecret: _, ...details } = oidc;

      const result = yield* client.SetOidcSettings(
        { patch: { ...details, credentials } },
        { headers },
      );

      assert.equal(result.setup, "pending");
      assert.deepEqual(yield* auth.current, before);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "editing the only sign-in provider cannot lock out admins",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, oidc, headers, credentials } = yield* setup;

      for (const settings of [{ requiredGroup: "other" }, { credentials }]) {
        const change = client.SetOidcSettings({ patch: settings }, { headers });
        assert.equal((yield* Effect.flip(change))._tag, "ProviderRejected");
      }

      assert.deepEqual((yield* auth.current).oidc, oidc);
      assert((yield* auth.methods).provider);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "renaming a provider saves immediately but access changes wait for sign-in",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, sessions, client, oidc, headers, admin, credentials } = yield* setup;
      yield* auth.update((current) => ({ ...current, passwords: true }));

      const other = Headers.fromInput({
        cookie: "fleetfrog_session=" + (yield* sessions.start(admin.id)),
      });

      const save = (settings: OidcInput) =>
        client.SetOidcSettings({ patch: settings }, { headers });

      yield* save({ providerName: "New name" });
      assert((yield* auth.methods).provider);
      yield* sessions.viewer(other);
      assert.equal((yield* save({ adminGroup: "ops" })).setup, "pending");
      assert.equal((yield* save({ credentials })).setup, "pending");
      assert.deepEqual((yield* auth.current).oidc, { ...oidc, providerName: "New name" });
      assert((yield* auth.methods).provider);
      yield* sessions.viewer(other);
      const entries = yield* recordedEntries(yield* SqlClient.SqlClient);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [{ _tag: "OidcSettingsChanged", fields: ["providerName"] }],
      );
      assert.notContains(JSON.stringify(entries), Redacted.value(credentials.clientSecret));
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "a provider edit cannot reuse a secret for a new client or save an incomplete configuration",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, oidc, headers, credentials } = yield* setup;
      yield* auth.update((current) => ({ ...current, passwords: true }));

      const save = (settings: OidcInput) =>
        client.SetOidcSettings({ patch: settings }, { headers });

      assert.equal((yield* Effect.flip(save({ clientId: "other" })))._tag, "ProviderRejected");
      assert.equal(
        (yield* Effect.flip(save({ credentials: { ...credentials, clientId: "stale" } })))._tag,
        "ProviderRejected",
      );
      assert.deepEqual((yield* auth.current).oidc, oidc);
      yield* auth.update((current) => ({ ...current, provider: false, oidc: null }));
      assert.equal(
        (yield* Effect.flip(
          save({ issuerUrl: oidc.issuerUrl, clientId: oidc.clientId, credentials }),
        ))._tag,
        "ProviderRejected",
      );
      assert.equal((yield* auth.current).oidc, null);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "replacing the secret cannot overwrite an edit committed during provider validation",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, oidc, headers, credentials } = yield* setup;
      yield* auth.update((current) => ({ ...current, passwords: true }));
      const renamed = { ...oidc, providerName: "Another name" };

      const [, error] = yield* overlapWrites(
        auth.update((current) => ({ ...current, oidc: renamed })),
        Effect.flip(client.SetOidcSettings({ patch: { credentials } }, { headers })),
      );

      assert.equal(error._tag, "ProviderRejected");
      assert.deepEqual((yield* auth.current).oidc, renamed);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "revoking an admin session while a provider save waits prevents the write",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, sessions, client, oidc, headers, admin } = yield* setup;
      const sql = yield* SqlClient.SqlClient;

      const [, error] = yield* overlapWrites(
        sql`lock table settings in share row exclusive mode`.pipe(
          Effect.andThen(sessions.endForUser(admin.id)),
        ),
        Effect.flip(client.SetOidcSettings({ patch: { providerName: "New name" } }, { headers })),
      );

      assert.equal(error._tag, "NotSignedIn");
      assert.deepEqual((yield* auth.current).oidc, oidc);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "an automatic icon refresh failure still confirms a saved name",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, headers } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      yield* auth.update((current) => ({
        ...current,
        oidc: current.oidc && { ...current.oidc, issuerUrl: "http://127.0.0.1:1" },
      }));
      yield* ProviderIconStore.use((icons) => icons.replace(null));
      yield* sql`alter table provider_icon rename to unavailable_icon`;

      const saved = yield* client.SetOidcSettings(
        { patch: { providerName: "Renamed" } },
        { headers },
      );

      assert.equal(saved.setup, null);
      assert.equal((yield* auth.current).oidc?.providerName, "Renamed");
      assert.equal(
        (yield* Effect.flip(client.SetProviderIcon({ icon: null }, { headers })))._tag,
        "StorageUnavailable",
      );
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);
