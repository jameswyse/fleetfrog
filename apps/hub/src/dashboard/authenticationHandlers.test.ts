import { randomUUID } from "node:crypto";

import { Effect, Layer } from "effect";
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

const services = Layer.merge(DashboardAuthenticationLive, AuthenticationHandlers).pipe(
  Layer.provideMerge(Layer.mock(OidcSignIn, { check: () => Effect.void })),
  Layer.provideMerge(ProviderIconStore.layer),
  Layer.provideMerge(DashboardSessions.layer),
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
    dashboardUrl: "https://dashboard.example.test",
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

  return { auth, sessions, client, oidc, headers, admin };
});

test(
  "editing the only sign-in provider cannot lock out admins",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, oidc, headers } = yield* setup;

      for (const settings of [
        { ...oidc, requiredGroup: "other", clientSecret: null },
        { ...oidc, clientSecret: randomUUID() },
        { ...oidc, dashboardUrl: "https://other.example.test", clientSecret: null },
      ]) {
        const change = client.SetOidcSettings({ settings }, { headers });
        assert.equal((yield* Effect.flip(change))._tag, "ProviderRejected");
      }

      assert.deepEqual((yield* auth.current).oidc, oidc);
      assert((yield* auth.methods).provider);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "changing provider access turns it off and ends every other session, unlike renaming it",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, sessions, client, oidc, headers, admin } = yield* setup;
      yield* auth.update((current) => ({ ...current, passwords: true }));

      const other = Headers.fromInput({
        cookie: "fleetfrog_session=" + (yield* sessions.start(admin.id)),
      });

      const save = (settings: OidcInput) => client.SetOidcSettings({ settings }, { headers });
      yield* save({ ...oidc, providerName: "New name", dashboardUrl: oidc.dashboardUrl + "/" });
      assert((yield* auth.methods).provider);
      yield* sessions.viewer(other);
      yield* save({ ...oidc, adminGroup: "ops" });
      assert.equal((yield* auth.methods).provider, false);
      assert.equal((yield* auth.current).oidc?.adminGroup, "ops");
      assert.equal((yield* sessions.viewer(headers))._tag, "SignedIn");
      assert.equal((yield* Effect.flip(sessions.viewer(other)))._tag, "NotSignedIn");

      const clientSecret = randomUUID();
      yield* save({ ...oidc, adminGroup: "ops", clientSecret });
      yield* save({ ...oidc, adminGroup: "ops", clientSecret });
      const entries = yield* recordedEntries(yield* SqlClient.SqlClient);
      assert.deepEqual(
        entries.map(({ event }) => event),
        [
          { _tag: "OidcSettingsChanged", fields: ["providerName", "dashboardUrl"] },
          { _tag: "OidcSettingsChanged", fields: ["providerName", "dashboardUrl", "adminGroup"] },
          { _tag: "SignInMethodChanged", method: "provider", enabled: false },
          { _tag: "OidcSettingsChanged", fields: ["clientSecret"] },
        ],
      );
      assert.notContains(JSON.stringify(entries), clientSecret);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "an operator can repair the provider while the hub overrides sign-in",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, oidc } = yield* setup;
      yield* client.SetOidcSettings({ settings: { ...oidc, clientId: "repaired" } });
      assert.equal((yield* auth.current).oidc?.clientId, "repaired");
      assert((yield* auth.current).provider);
      assert.equal((yield* auth.methods).provider, false);
    }).pipe(
      Effect.provide(services.pipe(Layer.provide(testHubConfig({ authModeOverride: "none" })))),
    ),
  ),
);

test(
  "revoking an admin session while a provider save waits prevents the write",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, sessions, client, oidc, headers } = yield* setup;
      const sql = yield* SqlClient.SqlClient;

      const [, error] = yield* overlapWrites(
        sql`lock table settings in share row exclusive mode`.pipe(Effect.andThen(sessions.endAll)),
        Effect.flip(
          client.SetOidcSettings({ settings: { ...oidc, providerName: "New name" } }, { headers }),
        ),
      );

      assert.equal(error._tag, "NotSignedIn");
      assert.deepEqual((yield* auth.current).oidc, oidc);
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);

test(
  "an automatic icon refresh failure still confirms the provider was turned off",
  testEffect(() =>
    Effect.gen(function* () {
      const { auth, client, oidc, headers } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      yield* auth.update((current) => ({ ...current, passwords: true }));
      yield* ProviderIconStore.use((icons) => icons.replace(null));
      yield* sql`alter table provider_icon rename to unavailable_icon`;

      const saved = yield* client.SetOidcSettings(
        { settings: { ...oidc, issuerUrl: "http://127.0.0.1:1" } },
        { headers },
      );

      assert.equal(saved.turnedOff, true);
      assert.equal((yield* auth.methods).provider, false);
      assert.equal(
        (yield* Effect.flip(client.SetProviderIcon({ icon: null }, { headers })))._tag,
        "StorageUnavailable",
      );
    }).pipe(Effect.provide(services.pipe(Layer.provide(testHubConfig())))),
  ),
);
