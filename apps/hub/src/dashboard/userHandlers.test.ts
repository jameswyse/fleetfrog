import { Effect, Layer } from "effect";
import { RpcTest } from "effect/rpc";
import { assert, test } from "ubqtest";

import { UserRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Email } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { UserHandlers } from "./userHandlers.ts";

import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

const services = Layer.mergeAll(DashboardAuthenticationLive, UserHandlers).pipe(
  Layer.provideMerge(DashboardSessions.layer),
  Layer.provideMerge(UserStore.layer),
  Layer.provideMerge(AuthSettingsStore.layer),
  Layer.provideMerge(Layer.merge(TestDatabase, testHubConfig())),
);

const createUser = (email: string, role: Role) =>
  UserStore.use((users) =>
    users.create({ email: Email.make(email), displayName: email, role, passwordHash: null }),
  );

const signIn = (userId: UserId) =>
  DashboardSessions.use((sessions) => sessions.start(userId)).pipe(
    Effect.map((token) => ({ headers: { cookie: "fleetfrog_session=" + token } })),
  );

test(
  "won't change a role while the provider's admin group sets roles",
  testEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(UserRpcs);
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const admin = yield* createUser("ada@example.com", "admin");
      const target = yield* createUser("bo@example.com", "user");

      yield* auth.update((settings) => ({
        ...settings,
        passwords: true,
        provider: true,
        oidc: {
          providerName: "SSO",
          issuerUrl: "https://issuer.example.test",
          clientId: "dashboard",
          clientSecret: "secret",
          dashboardUrl: "https://dashboard.example.test",
          adminGroup: "operators",
          requiredGroup: null,
        },
      }));

      const asAda = yield* signIn(admin.id);

      yield* client.UpdateUser(
        {
          userId: target.id,
          email: Email.make("bo@work.example"),
          displayName: "Bo",
          role: "user",
        },
        asAda,
      );

      const updated = yield* users.find(target.id);
      assert.equal(updated.email, "bo@work.example");
      assert.equal(updated.displayName, "Bo");

      const refused = yield* Effect.flip(
        client.UpdateUser(
          {
            userId: target.id,
            email: Email.make("bo@work.example"),
            displayName: "Bo",
            role: "admin",
          },
          asAda,
        ),
      );

      assert.equal(refused._tag, "RoleManagedByGroup");
      assert.equal((yield* users.find(target.id)).role, "user");

      yield* auth.update((settings) => ({ ...settings, provider: false }));
      yield* client.UpdateUser(
        {
          userId: target.id,
          email: Email.make("bo@work.example"),
          displayName: "Bo",
          role: "admin",
        },
        asAda,
      );
      assert.equal((yield* users.find(target.id)).role, "admin");
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "won't let an admin change their own role",
  testEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(UserRpcs);
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const ada = yield* createUser("ada@example.com", "admin");
      const bo = yield* createUser("bo@example.com", "admin");

      yield* auth.update((settings) => ({ ...settings, passwords: true }));

      const asAda = yield* signIn(ada.id);
      const asBo = yield* signIn(bo.id);

      yield* client.UpdateUser(
        {
          userId: ada.id,
          email: Email.make("ada@work.example"),
          displayName: "Ada",
          role: "admin",
        },
        asAda,
      );
      assert.equal((yield* users.find(ada.id)).email, "ada@work.example");

      const refused = yield* Effect.flip(
        client.UpdateUser(
          {
            userId: ada.id,
            email: Email.make("ada@work.example"),
            displayName: "Ada",
            role: "user",
          },
          asAda,
        ),
      );

      assert.equal(refused._tag, "CannotChangeOwnRole");
      assert.equal((yield* users.find(ada.id)).role, "admin");

      yield* client.UpdateUser(
        {
          userId: ada.id,
          email: Email.make("ada@work.example"),
          displayName: "Ada",
          role: "user",
        },
        asBo,
      );
      assert.equal((yield* users.find(ada.id)).role, "user");
    }).pipe(Effect.provide(services)),
  ),
);
