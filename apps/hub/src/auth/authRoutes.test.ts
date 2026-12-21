import { randomUUID } from "node:crypto";

import { Deferred, Effect, Fiber, Layer, Option } from "effect";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { Email } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AuthRoutes } from "./authRoutes.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { LoginThrottle } from "./loginThrottle.ts";
import { OidcSignIn } from "./oidcSignIn.ts";
import { hashPassword, PasswordCost } from "./passwords.ts";
import { ProviderIconStore } from "./providerIconStore.ts";
import { UserStore } from "./userStore.ts";

const services = Layer.mergeAll(
  DashboardSessions.layer,
  LoginThrottle.layer,
  OidcSignIn.layer,
  ProviderIconStore.layer,
  PreferencesStore.layer,
  RepositoryLayoutStore.layer,
).pipe(
  Layer.provideMerge(UserStore.layer),
  Layer.provideMerge(AuthSettingsStore.layer),
  Layer.provideMerge(Layer.merge(TestDatabase, testHubConfig())),
);

function post(path: string, body: unknown, cookie = "") {
  return Effect.provideService(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(
      new Request("http://hub/auth/" + path, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    ),
  );
}

test(
  "rolls back the admin account if enabling password sign-in fails",
  testEffect(() =>
    Effect.gen(function* () {
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const sql = yield* SqlClient.SqlClient;
      const users = yield* UserStore;
      const email = Email.make("admin@example.com");

      const setup = () =>
        handler.pipe(
          post("methods", {
            _tag: "EnablePasswords",
            email,
            displayName: "Test",
            password: randomUUID(),
          }),
        );

      yield* sql`alter table settings add constraint reject_auth check (auth_json is null)`;
      assert.equal((yield* setup()).status, 503);
      assert(Option.isNone(yield* users.findByEmail(email)));
      yield* sql`alter table settings drop constraint reject_auth`;
      assert.equal((yield* setup()).status, 200);
      assert.equal(Option.getOrThrow(yield* users.findByEmail(email)).role, "admin");
    }).pipe(
      Effect.provide(services),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "keeps sign-in enabled when revoking sessions fails",
  testEffect(() =>
    Effect.gen(function* () {
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const sql = yield* SqlClient.SqlClient;
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;

      const user = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "admin",
        passwordHash: randomUUID(),
      });

      yield* auth.update((current) => ({ ...current, passwords: true, provider: true }));
      const cookie = "fleetfrog_session=" + (yield* sessions.start(user.id));
      yield* sessions.start(user.id);

      const disable = () => handler.pipe(post("methods", { _tag: "DisableProvider" }, cookie));

      yield* sql`create function reject_delete() returns trigger language plpgsql as $$ begin raise exception 'unavailable'; end $$`;
      yield* sql`create trigger reject_delete before delete on dashboard_sessions for each statement execute function reject_delete()`;
      assert.equal((yield* disable()).status, 503);
      assert((yield* auth.methods).provider);
      yield* sql`drop trigger reject_delete on dashboard_sessions`;
      assert.equal((yield* disable()).status, 200);
      assert.equal((yield* auth.methods).provider, false);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "refuses a password verified while an administrator was replacing it",
  testEffect(() =>
    Effect.gen(function* () {
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const password = randomUUID();
      const email = Email.make("test@example.com");

      const account = yield* users.create({
        email,
        displayName: "Test",
        role: "admin",
        passwordHash: yield* hashPassword(password),
      });

      yield* auth.update((current) => ({ ...current, passwords: true }));

      const [, response] = yield* overlapWrites(
        users.setPasswordHash({
          userId: account.id,
          passwordHash: yield* hashPassword(randomUUID()),
        }),
        handler.pipe(post("login", { email, password })),
      );

      assert.equal(response.status, 401);
    }).pipe(
      Effect.provide(services),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "password setup explains when an existing account cannot be promoted by the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;

      const owner = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "admin",
        passwordHash: null,
      });

      const account = yield* users.create({
        email: Email.make("test@example.com"),
        displayName: "Test",
        role: "user",
        passwordHash: null,
      });

      yield* auth.update((current) => ({
        ...current,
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
      const cookie = "fleetfrog_session=" + (yield* sessions.start(owner.id));

      const response = yield* handler.pipe(
        post(
          "methods",
          {
            _tag: "EnablePasswords",
            email: account.email,
            displayName: account.displayName,
            password: randomUUID(),
          },
          cookie,
        ),
      );

      assert.equal(response.status, 409);
      const message = yield* Effect.promise(() => HttpServerResponse.toWeb(response).text());
      assert(message.includes("admin group"));
      assert.equal((yield* auth.methods).passwords, false);
      assert.equal((yield* users.find(account.id)).role, "user");
    }).pipe(
      Effect.provide(services),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "enabling passwords for another account revokes its sessions and keeps the administrator signed in",
  testEffect(() =>
    Effect.gen(function* () {
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;

      const owner = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "admin",
        passwordHash: null,
      });

      const account = yield* users.create({
        email: Email.make("test@example.com"),
        displayName: "Test",
        role: "user",
        passwordHash: null,
      });

      yield* auth.update((current) => ({ ...current, provider: true }));
      const cookie = "fleetfrog_session=" + (yield* sessions.start(owner.id));
      const other = "fleetfrog_session=" + (yield* sessions.start(account.id));

      const sql = yield* SqlClient.SqlClient;
      const previous = sessions.viewer(Headers.fromInput({ cookie: other })).pipe(Effect.option);

      const [response, duringPromotion] = yield* overlapWrites(
        sql`lock table users in access exclusive mode`.pipe(
          Effect.andThen(handler),
          post(
            "methods",
            {
              _tag: "EnablePasswords",
              email: account.email,
              displayName: account.displayName,
              password: randomUUID(),
            },
            cookie,
          ),
        ),
        previous,
      );

      assert.equal(response.status, 200);
      assert(
        Option.isNone(duringPromotion) ||
          (duringPromotion.value._tag === "SignedIn" && duringPromotion.value.role === "user"),
      );
      assert.equal((yield* sessions.viewer(Headers.fromInput({ cookie })))._tag, "SignedIn");
      assert(Option.isNone(yield* previous));
    }).pipe(
      Effect.provide(services),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "signing out disconnects the session's other tabs when the request is abandoned",
  testEffect(() =>
    Effect.gen(function* () {
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const sql = yield* SqlClient.SqlClient;
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;

      const owner = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "admin",
        passwordHash: null,
      });

      yield* auth.update((current) => ({ ...current, provider: true }));
      const cookie = "fleetfrog_session=" + (yield* sessions.start(owner.id));
      const viewer = sessions.viewer(Headers.fromInput({ cookie }));

      const otherTab = yield* sessions
        .connect(yield* viewer, Effect.never)
        .pipe(Effect.forkScoped({ startImmediately: true }));

      const locked = yield* Deferred.make<void>();

      const signOut = yield* Deferred.await(locked).pipe(
        Effect.andThen(handler),
        post("logout", {}, cookie),
        Effect.forkScoped,
      );

      yield* sql.withTransaction(
        Effect.gen(function* () {
          yield* sql`select 1 from dashboard_sessions for update`;
          yield* Deferred.succeed(locked, undefined);
          yield* sql`select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`.pipe(
            Effect.repeat({ until: (locks) => locks.length > 0 }),
          );
          signOut.interruptUnsafe();
        }),
      );

      yield* Fiber.await(signOut);
      assert(Option.isNone(yield* Effect.option(viewer)));
      yield* Fiber.join(otherTab);
    }).pipe(Effect.provide(services)),
  ),
);
