import { randomUUID } from "node:crypto";

import { Duration, Effect, Layer, Option } from "effect";
import { Headers, HttpRouter, HttpServerRequest } from "effect/http";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { openInstallation } from "../client/testInstallation.ts";
import { StoredServices } from "../hubServices.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AuthRoutes } from "./authRoutes.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { hashPassword, PasswordCost } from "./passwords.ts";
import { createSetUpCode } from "./setUpCode.ts";
import { UserStore } from "./userStore.ts";

const services = StoredServices.pipe(
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(Layer.merge(TestDatabase, testHubConfig())),
  Layer.provideMerge(Layer.succeed(PasswordCost)({ N: 2 ** 10, r: 8, p: 1 })),
);

const ada = { email: Email.make("ada@example.test"), displayName: "Ada" };

const hub = Effect.gen(function* () {
  const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);

  const post = (route: string, body: unknown) =>
    handler.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(
          new Request(`http://hub/auth/${route}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        ),
      ),
      Effect.map(({ status }) => status),
    );

  return {
    post,
    auth: yield* AuthSettingsStore,
    users: yield* UserStore,
    sessions: yield* DashboardSessions,
    sql: yield* SqlClient.SqlClient,
  };
});

test(
  "nobody can use a new hub until someone sets it up with its code, which works once",
  testEffect(() =>
    Effect.gen(function* () {
      const { post, users, sessions } = yield* hub;
      const code = yield* createSetUpCode();
      const grace = { email: Email.make("grace@example.test"), displayName: "Grace" };
      const password = randomUUID();

      assert.equal(
        (yield* Effect.flip(sessions.viewer(Headers.fromInput({}))))._tag,
        "NotSignedIn",
      );
      assert.equal(yield* post("methods", { _tag: "EnablePasswords", ...grace, password }), 403);
      assert.equal(yield* post("set-up", { ...grace, password, code: "0000-0000-0000-0000" }), 409);
      assert(Option.isNone(yield* users.findByEmail(grace.email)));

      const answers = yield* Effect.all(
        [
          post("set-up", { ...ada, password, code: code.toLowerCase().replaceAll("-", " ") }),
          post("set-up", { ...ada, password, code }),
        ],
        { concurrency: "unbounded" },
      );

      assert.deepEqual(
        answers.toSorted((a, b) => a - b),
        [200, 409],
      );
      assert.equal(Option.getOrThrow(yield* users.findByEmail(ada.email)).role, "admin");
      assert.equal(yield* post("login", { email: ada.email, password }), 200);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a set-up code gives an existing account a new password, even with password sign-in off",
  testEffect(() =>
    Effect.gen(function* () {
      const { post, auth, users, sessions } = yield* hub;
      const forgotten = randomUUID();
      const passwordHash = yield* hashPassword(forgotten);
      const { id } = yield* users.create({ ...ada, role: "user", passwordHash });

      yield* auth.update((settings) => ({
        ...settings,
        provider: true,
        oidc: {
          providerName: "SSO",
          issuerUrl: "https://issuer.example.test",
          clientId: "dashboard",
          clientSecret: "secret",
          adminGroup: "operators",
          requiredGroup: null,
        },
      }));

      const cookie = `${sessions.cookie}=${yield* sessions.start(id)}`;
      const password = randomUUID();
      const code = yield* createSetUpCode();

      assert.equal(yield* post("set-up", { ...ada, password, code }), 200);
      assert.equal((yield* users.find(id)).role, "admin");
      assert.equal(yield* post("login", { email: ada.email, password: forgotten }), 401);
      assert.equal(yield* post("login", { email: ada.email, password }), 200);
      assert((yield* auth.methods).provider);
      assert(Option.isNone(yield* sessions.optionalViewer(Headers.fromInput({ cookie }))));
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a set-up code recovers an account without its name, and a new account needs one",
  testEffect(() =>
    Effect.gen(function* () {
      const { post, auth, users, sql } = yield* hub;
      const { id } = yield* users.create({ ...ada, role: "admin", passwordHash: null });

      yield* auth.update((settings) => ({ ...settings, passwords: true, provider: true }));
      yield* users.signInFromProvider({
        issuer: "https://issuer.example.test",
        subject: "ada-at-provider",
        email: ada.email,
        name: "Ada from the provider",
        picture: null,
        emailVerified: true,
        groupRole: null,
        activating: false,
      });
      yield* sql`delete from hub_events`;

      const code = yield* createSetUpCode();
      const password = randomUUID();
      const mistyped = Email.make("ada@example.tset");

      assert.equal(yield* post("set-up", { email: mistyped, password, code }), 422);
      assert(Option.isNone(yield* users.findByEmail(mistyped)));

      assert.equal(yield* post("set-up", { email: ada.email, password, code }), 200);
      assert.equal((yield* users.find(id)).displayName, "Ada");
      assert.deepEqual(
        (yield* recordedEntries(sql, ["Accounts"])).map(({ event }) => event),
        [
          {
            _tag: "AccountChanged",
            userId: id,
            name: "Ada from the provider",
            role: "admin",
            fields: ["Password"],
          },
        ],
      );
      assert.equal(yield* post("login", { email: ada.email, password }), 200);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a set-up code stops working after an hour or when a newer one replaces it",
  testEffect(() =>
    Effect.gen(function* () {
      const { post } = yield* hub;
      const setUp = (code: string) => post("set-up", { ...ada, password: randomUUID(), code });
      const replaced = yield* createSetUpCode();
      const newest = yield* createSetUpCode();
      yield* TestClock.adjust(Duration.minutes(59));
      assert.equal(yield* setUp(replaced), 409);
      yield* TestClock.adjust(Duration.minutes(1));
      assert.equal(yield* setUp(newest), 409);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a set-up that fails leaves no account behind and its code still works",
  testEffect(() =>
    Effect.gen(function* () {
      const { post, users, sql } = yield* hub;
      const code = yield* createSetUpCode();
      const setUp = post("set-up", { ...ada, password: randomUUID(), code });

      yield* sql`create function refuse_sessions() returns trigger language plpgsql as $$ begin raise exception 'unavailable'; end $$`;
      yield* sql`create trigger refuse_sessions before insert on dashboard_sessions for each statement execute function refuse_sessions()`;
      assert.equal(yield* setUp, 503);
      assert(Option.isNone(yield* users.findByEmail(ada.email)));
      yield* sql`drop trigger refuse_sessions on dashboard_sessions`;
      assert.equal(yield* setUp, 200);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a visitor to an open hub can't take over an account",
  liveEffect(() =>
    Effect.gen(function* () {
      const { auth, users, dashboard, post } = yield* openInstallation;
      const { id: userId } = yield* users.create({ ...ada, role: "admin", passwordHash: null });
      const password = randomUUID();
      const code = yield* createSetUpCode().pipe(Effect.provideService(AuthSettingsStore, auth));

      assert.deepEqual(
        yield* dashboard.UpdatePolling({ patch: { githubSeconds: 420 } }),
        undefined,
      );

      const visitor = { ...ada, email: Email.make("visitor@example.test"), role: "admin" } as const;

      const refusals = yield* Effect.all([
        Effect.flip(dashboard.SetUserPassword({ userId, password })),
        Effect.flip(dashboard.UpdateUser({ ...visitor, userId })),
        Effect.flip(dashboard.CreateUser({ ...visitor, password })),
        Effect.flip(dashboard.DeleteUser({ userId })),
        Effect.flip(dashboard.SetGravatar({ enabled: false })),
      ]);

      assert.deepEqual(
        refusals.map(({ _tag }) => _tag),
        refusals.map(() => "Forbidden" as const),
      );

      const enable = { _tag: "EnablePasswords", ...ada, password };
      assert.equal((yield* post("/auth/methods", "", enable)).status, 403);
      assert.equal((yield* post("/auth/set-up", "", { ...ada, password, code })).status, 403);
      assert.equal((yield* post("/auth/oidc/activate", "", {})).status, 403);
      assert.equal((yield* users.find(userId)).passwordHash, null);
    }),
  ),
);
