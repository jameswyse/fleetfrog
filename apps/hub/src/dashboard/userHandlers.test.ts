import { randomUUID } from "node:crypto";

import { Effect, Fiber, Layer, Option, Result } from "effect";
import { Headers } from "effect/http";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { UserRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { DashboardAuthenticationLive } from "../auth/dashboardAuthenticationLive.ts";
import { DashboardSessions } from "../auth/dashboardSessions.ts";
import { UserStore } from "../auth/userStore.ts";
import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore, ProjectStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { ChangeNotices } from "./changeNotices.ts";
import { UserHandlers } from "./userHandlers.ts";

import type { Role, UserId } from "@fleetfrog/protocol/domain/user";

const services = Layer.mergeAll(DashboardAuthenticationLive, UserHandlers).pipe(
  Layer.provideMerge(Layer.merge(DashboardSessions.layer, ChangeNotices.layer)),
  Layer.provideMerge(UserStore.layer),
  Layer.provideMerge(AuthSettingsStore.layer),
  Layer.provideMerge(configuredStore),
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
  "closes someone's open dashboard when their role changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(UserRpcs);
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;
      const ada = yield* createUser("ada@example.com", "admin");
      const bo = yield* createUser("bo@example.com", "admin");

      yield* auth.update((settings) => ({ ...settings, passwords: true }));

      const asAda = yield* signIn(ada.id);
      const asBo = yield* signIn(bo.id);
      const viewer = sessions.viewer(Headers.fromInput(asBo.headers));

      const dashboard = yield* sessions
        .connect(yield* viewer, Effect.never)
        .pipe(Effect.forkScoped({ startImmediately: true }));

      yield* client.UpdateUser(
        { userId: bo.id, email: Email.make("bo@example.com"), displayName: "Bo", role: "user" },
        asAda,
      );
      yield* Fiber.join(dashboard);
      assert.equal((yield* Effect.flip(viewer))._tag, "NotSignedIn");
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
          storageAllowanceBytes: 1500,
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

      const entries = yield* recordedEntries(yield* SqlClient.SqlClient);
      assert.deepEqual(
        entries.map(({ event, by }) => [event, by?.name]),
        [
          [
            {
              _tag: "AccountChanged",
              userId: ada.id,
              name: "Ada",
              role: "admin",
              fields: ["Name", "Email", "StorageAllowance"],
            },
            "Ada",
          ],
          [
            {
              _tag: "AccountChanged",
              userId: ada.id,
              name: "Ada",
              role: "user",
              fields: ["Role"],
            },
            "bo@example.com",
          ],
        ],
      );
      assert.notContains(JSON.stringify(entries.map(({ event }) => event)), "@");
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "deleting a user retires their projects even if the account deletion needs a retry",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(UserRpcs);
      const sql = yield* SqlClient.SqlClient;
      const users = yield* UserStore;
      const projects = yield* ProjectStore;
      const { id: userId } = yield* createUser("ada@example.com", "admin");
      yield* AuthSettingsStore.use((auth) =>
        auth.update((settings) => ({ ...settings, passwords: true })),
      );
      const asAda = yield* signIn(userId);

      const owner = {
        _tag: "Owner",
        role: "admin",
        owner: userId,
        projects: Effect.succeed("all" as const),
        history: Effect.succeed("all" as const),
        write: Effect.void,
      } as const;

      const create = {
        _tag: "Create",
        name: "Garden",
        projectId: randomUUID(),
        commandId: randomUUID(),
      } as const;

      yield* projects.execute(owner, create);
      yield* projects.execute(owner, {
        ...create,
        projectId: randomUUID(),
        commandId: randomUUID(),
      });
      assert.equal((yield* Effect.flip(client.DeleteUser({ userId }, asAda)))._tag, "LastAdmin");
      assert.equal((yield* projects.list(userId)).length, 2);

      const other = yield* createUser("bo@example.com", "admin");
      const asBo = yield* signIn(other.id);
      yield* sql`create table held_users (id text references users(id))`;
      yield* sql`insert into held_users values (${userId})`;
      const pending = { ...create, projectId: randomUUID(), commandId: randomUUID() };
      yield* sql`insert into projects (owner, project_id, pending, attempt)
        values (${userId}, ${pending.projectId}, ${JSON.stringify(pending)}, ${randomUUID()})`;
      const remove = client.DeleteUser({ userId }, asBo);
      assert.equal((yield* Effect.flip(remove))._tag, "StorageUnavailable");
      assert.equal((yield* users.find(userId)).id, userId);
      assert.deepEqual(yield* projects.list(userId), []);
      assert.equal((yield* Effect.flip(projects.execute(owner, create)))._tag, "ProjectMissing");
      assert.equal((yield* Effect.flip(projects.execute(owner, pending)))._tag, "ProjectMissing");

      yield* sql`delete from held_users`;
      yield* remove;
      assert.equal((yield* Effect.flip(users.find(userId)))._tag, "UserNotFound");
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a removal protects the remaining admin and blocks new projects until it finishes",
  liveEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* ProjectStore;
      const ada = yield* createUser("ada@example.com", "admin");
      const bo = yield* createUser("bo@example.com", "admin");

      const owner = {
        _tag: "Owner",
        role: "admin",
        owner: bo.id,
        projects: Effect.succeed("all" as const),
        history: Effect.succeed("all" as const),
        write: Effect.void,
      } as const;

      const create = () =>
        projects.execute(owner, {
          _tag: "Create",
          name: "Garden",
          projectId: randomUUID(),
          commandId: randomUUID(),
        });

      yield* create();

      yield* overlapWrites(
        sql`lock table projects in access exclusive mode`,
        users.remove(bo.id, Effect.void),
        Effect.gen(function* () {
          const demotion = yield* Effect.result(
            users.update({
              userId: ada.id,
              actorId: bo.id,
              email: Email.make(ada.email),
              displayName: ada.displayName,
              role: "user",
            }),
          );

          const edit = yield* Effect.result(create());
          assert(Result.isFailure(edit));
          assert.equal(edit.failure._tag, "ProjectsUnavailable");
          assert(Result.isFailure(demotion));
          assert.equal(demotion.failure._tag, "LastAdmin");
        }),
      );

      assert.equal((yield* users.find(ada.id)).role, "admin");
      assert.equal((yield* Effect.flip(users.find(bo.id)))._tag, "UserNotFound");
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "an admin unlinks someone's Tailscale login, and their own only while they can still sign in",
  liveEffect(() =>
    Effect.gen(function* () {
      const client = yield* RpcTest.makeClient(UserRpcs);
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;
      const sessions = yield* DashboardSessions;
      const ada = yield* createUser("ada@example.com", "admin");
      const bo = yield* createUser("bo@example.com", "user");
      const asAda = yield* signIn(ada.id);
      const asBo = yield* signIn(bo.id);

      const isSignedIn = ({ headers }: typeof asBo) =>
        sessions.optionalViewer(Headers.fromInput(headers)).pipe(Effect.map(Option.isSome));

      yield* auth.update((settings) => ({ ...settings, passwords: true, tailscale: true }));
      yield* users.linkTailscale({ userId: ada.id, login: "ada@tailnet.example" });
      yield* users.linkTailscale({ userId: bo.id, login: "bo@tailnet.example" });

      yield* client.UnlinkTailscale({ userId: bo.id }, asAda);
      assert.equal((yield* users.find(bo.id)).tailscaleLogin, null);
      assert.equal(yield* isSignedIn(asBo), false);
      yield* users.linkTailscale({ userId: bo.id, login: "bo@other.example" });

      const entries = yield* recordedEntries(yield* SqlClient.SqlClient);
      assert.match(entries[2], {
        event: { _tag: "AccountChanged", userId: bo.id, fields: ["Tailscale"] },
        by: { name: "ada@example.com" },
      });

      const own = client.UnlinkTailscale({ userId: ada.id }, asAda);
      assert.match(yield* Effect.flip(own), {
        message:
          "You couldn't sign in again without Tailscale. First, set yourself a password under Users.",
      });
      assert.equal((yield* users.find(ada.id)).tailscaleLogin, "ada@tailnet.example");

      yield* users.setPasswordHash({ userId: ada.id, passwordHash: "hash" });
      yield* auth.update((settings) => ({ ...settings, passwords: false }));
      assert.match(yield* Effect.flip(own), {
        message: "Turn on another sign-in method first.",
      });

      yield* auth.update((settings) => ({ ...settings, passwords: true }));
      yield* own;
      assert.equal((yield* users.find(ada.id)).tailscaleLogin, null);
      assert.equal(yield* isSignedIn(asAda), true);
    }).pipe(Effect.provide(services)),
  ),
);
