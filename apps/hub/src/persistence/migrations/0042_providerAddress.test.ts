import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultAuthSettings } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../../auth/authSettingsStore.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const saved = {
  ...defaultAuthSettings,
  passwords: true,
  provider: true,
  oidc: {
    providerName: "SSO",
    issuerUrl: "https://issuer.example.test",
    clientId: "dashboard",
    clientSecret: "secret",
    adminGroup: "operators",
    requiredGroup: null,
  },
};

const upgrade = upgradedTestDatabase(
  "0042_providerAddress",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;

    const auth = {
      ...saved,
      oidc: { ...saved.oidc, dashboardUrl: "https://dashboard.example.test" },
    };

    yield* sql`insert into settings (id, auth_json) values (1, ${JSON.stringify(auth)})`;
  }),
);

test(
  "an upgrade keeps the sign-in provider and forgets the dashboard's address",
  testEffect(() =>
    Effect.gen(function* () {
      assert.deepEqual(yield* AuthSettingsStore.use((auth) => auth.current), saved);

      const [row] = yield* SqlClient.SqlClient.use((sql) => sql`select auth_json from settings`);
      assert.notContains(String(row?.auth_json), "dashboard.example.test");
    }).pipe(
      Effect.provide(
        AuthSettingsStore.layer.pipe(Layer.provideMerge(Layer.merge(upgrade, testHubConfig()))),
      ),
    ),
  ),
);
