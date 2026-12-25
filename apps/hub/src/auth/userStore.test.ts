import { Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { defaultAuthSettings, Email } from "@fleetfrog/protocol/domain/user";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { UserStore } from "./userStore.ts";

import type { Role } from "@fleetfrog/protocol/domain/user";

const TestStore = UserStore.layer.pipe(
  Layer.provideMerge(AuthSettingsStore.layer),
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(TestDatabase),
  Layer.provide(testHubConfig()),
);

const create = (email: string, role: Role) =>
  UserStore.use((users) =>
    users.create({ email: Email.make(email), displayName: email, role, passwordHash: null }),
  );

const recordedAccounts = Effect.gen(function* () {
  const entries = yield* recordedEntries(yield* SqlClient.SqlClient, ["Accounts"]);

  return entries.map(({ event }) =>
    event._tag === "AccountChanged" ? [event.userId, ...event.fields] : event._tag,
  );
});

test(
  "won't demote or remove the last admin",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const admin = yield* create("ada@example.com", "admin");
      const user = yield* create("bo@example.com", "user");

      const demote = users.update({
        userId: admin.id,
        email: Email.make(admin.email),
        displayName: admin.displayName,
        role: "user",
        actorId: null,
      });

      assert.equal((yield* Effect.flip(demote))._tag, "LastAdmin");
      assert.equal((yield* Effect.flip(users.remove(admin.id, Effect.void)))._tag, "LastAdmin");

      yield* users.update({
        userId: user.id,
        email: Email.make(user.email),
        displayName: user.displayName,
        role: "admin",
        actorId: null,
      });
      yield* users.remove(admin.id, Effect.void);

      assert.equal((yield* users.find(user.id)).role, "admin");
      assert.equal((yield* Effect.flip(users.find(admin.id)))._tag, "UserNotFound");
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "replaces and clears an uploaded avatar",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const user = yield* create("ada@example.com", "admin");

      const png = (byte: number) => ({
        mediaType: "image/png" as const,
        data: Uint8Array.of(byte),
      });

      yield* users.setAvatar({ userId: user.id, avatar: png(1) });
      yield* users.setAvatar({ userId: user.id, avatar: png(2) });

      const { avatarId } = yield* users.find(user.id);
      const stored = avatarId === null ? Option.none() : yield* users.findAvatar(avatarId);

      assert.deepEqual(Option.getOrUndefined(stored)?.data, Uint8Array.of(2));

      yield* users.setAvatar({ userId: user.id, avatar: null });

      assert.equal((yield* users.find(user.id)).avatarId, null);
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "keeps emails unique",
  testEffect(() =>
    Effect.gen(function* () {
      yield* create("ada@example.com", "admin");

      assert.equal((yield* Effect.flip(create("ada@example.com", "user")))._tag, "EmailTaken");
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "links a provider sign-in to the account with that email, then follows the provider account",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const local = yield* create("ada@example.com", "admin");

      yield* create("cy@example.com", "admin");

      const identity = {
        issuer: "https://auth.example.com",
        subject: "ada-at-provider",
        name: "Ada Lovelace",
        picture: null,
        emailVerified: true,
        groupRole: null,
        activating: false,
      };

      const first = yield* users.signInFromProvider({
        ...identity,
        email: Email.make("ada@example.com"),
      });

      yield* users.signInFromProvider({ ...identity, email: Email.make("ada@example.com") });
      assert.deepEqual(yield* recordedAccounts, [[local.id, "Name", "Provider"]]);

      assert.equal(first.user.id, local.id);
      assert.equal(first.user.role, "admin");
      assert.equal(first.user.providerName, "Ada Lovelace");

      const moved = yield* users.signInFromProvider({
        ...identity,
        email: Email.make("ada@newmail.example"),
        groupRole: "user",
      });

      assert.equal(moved.user.id, local.id);
      assert.equal(moved.user.email, "ada@newmail.example");
      assert.equal(moved.roleChanged, true);

      const stranger = yield* users.signInFromProvider({
        ...identity,
        subject: "someone-else",
        email: Email.make("bo@example.com"),
      });

      assert.notEqual(stranger.user.id, local.id);
      assert.equal(stranger.user.role, "user");

      const activated = yield* users.signInFromProvider({
        ...identity,
        email: Email.make("ada@newmail.example"),
        groupRole: "admin",
        activating: true,
      });

      assert.equal(activated.roleChanged, true);

      yield* users.signInFromProvider({
        ...identity,
        subject: "in-the-group",
        email: Email.make("di@example.com"),
        groupRole: "admin",
      });

      const roles = (yield* recordedEntries(yield* SqlClient.SqlClient, ["Accounts"])).flatMap(
        ({ event, by }) =>
          event._tag === "AccountCreated" ||
          (event._tag === "AccountChanged" && event.fields.includes("Role"))
            ? [[event._tag, event.role, event.roleFrom ?? null, by?.name ?? null]]
            : [],
      );

      assert.deepEqual(roles, [
        ["AccountChanged", "user", "ProviderGroup", null],
        ["AccountCreated", "user", null, "Ada Lovelace"],
        ["AccountChanged", "admin", null, "ada@example.com"],
        ["AccountCreated", "admin", "ProviderGroup", "Ada Lovelace"],
      ]);
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "won't hand an account linked at this provider to another of its accounts",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;

      const identity = {
        issuer: "https://auth.example.com",
        email: Email.make("ada@example.com"),
        name: null,
        picture: null,
        emailVerified: true,
        groupRole: null,
        activating: false,
      };

      yield* users.signInFromProvider({ ...identity, subject: "ada-at-provider" });

      const impostor = yield* Effect.flip(
        users.signInFromProvider({ ...identity, subject: "someone-else" }),
      );

      assert.equal(impostor._tag, "EmailTaken");
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "won't replace an account's link with another account at the same provider",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const { id: userId } = yield* create("ada@example.com", "user");

      const identity = {
        issuer: "https://auth.example.com",
        subject: "ada-at-provider",
        email: Email.make("ada@example.com"),
        name: null,
        picture: null,
        groupRole: null,
      };

      yield* users.linkProvider({ userId, identity });

      const other = { ...identity, subject: "someone-else" };
      const refused = yield* Effect.flip(users.linkProvider({ userId, identity: other }));
      assert.equal(refused._tag, "LinkedToAnotherProviderAccount");

      const moved = { ...other, issuer: "https://new-auth.example.com" };
      assert.deepEqual((yield* users.linkProvider({ userId, identity: moved })).user.oidc, {
        issuer: moved.issuer,
        subject: moved.subject,
      });
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "keeps the last admin an admin when the provider's group would demote them",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;

      yield* create("ada@example.com", "admin");

      const signedIn = yield* users.signInFromProvider({
        issuer: "https://auth.example.com",
        subject: "ada-at-provider",
        email: Email.make("ada@example.com"),
        name: null,
        picture: null,
        emailVerified: true,
        groupRole: "user",
        activating: false,
      });

      assert.equal(signedIn.user.role, "admin");
      assert.equal(signedIn.roleChanged, false);
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "won't link an account by an email the provider hasn't verified",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;

      yield* create("ada@example.com", "admin");

      const unverified = yield* Effect.flip(
        users.signInFromProvider({
          issuer: "https://auth.example.com",
          subject: "someone",
          email: Email.make("ada@example.com"),
          name: null,
          picture: null,
          emailVerified: false,
          groupRole: null,
          activating: false,
        }),
      );

      assert.equal(unverified._tag, "EmailTaken");
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "uses the provider's name only while people sign in through it",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const auth = yield* AuthSettingsStore;

      const { user } = yield* users.signInFromProvider({
        issuer: "https://auth.example.com",
        subject: "ada-at-provider",
        email: Email.make("ada@example.com"),
        name: "Ada from the provider",
        picture: null,
        emailVerified: true,
        groupRole: null,
        activating: false,
      });

      yield* users.setDisplayName({ userId: user.id, displayName: "Ada" });

      const current = yield* users.find(user.id);

      assert.equal((yield* users.describe(current)).displayName, "Ada");

      yield* auth.update(() => ({ ...defaultAuthSettings, provider: true }));

      const described = yield* users.describe(current);

      assert.equal(described.displayName, "Ada from the provider");
      assert.equal(described.displayNameFromProvider, true);

      const fields = yield* users.update({
        userId: user.id,
        email: Email.make(user.email),
        displayName: described.displayName,
        role: "admin",
        actorId: null,
      });

      assert.deepEqual(fields, ["Role"]);
    }).pipe(Effect.provide(TestStore)),
  ),
);

const tailnetUser = (login: string) => ({
  login,
  email: Email.make(login),
  name: login.split("@")[0] ?? login,
});

test(
  "links a Tailscale sign-in by email, then follows the tailnet login",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const local = yield* create("ada@example.com", "user");
      const first = yield* users.signInFromTailscale(tailnetUser("ada@example.com"));

      assert.match(first, { id: local.id, tailscaleLogin: "ada@example.com" });

      yield* users.update({
        userId: local.id,
        email: Email.make("ada@work.example"),
        displayName: local.displayName,
        role: "user",
        actorId: null,
      });
      yield* create("ada@example.com", "user");

      assert.equal((yield* users.signInFromTailscale(tailnetUser("ada@example.com"))).id, local.id);
      assert.deepEqual(yield* recordedAccounts, [[local.id, "Tailscale"]]);
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "won't hand an account linked to one tailnet login to another with its email",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const ada = yield* users.signInFromTailscale(tailnetUser("ada@github"));

      yield* users.update({
        userId: ada.id,
        email: Email.make("ada@example.com"),
        displayName: ada.displayName,
        role: "user",
        actorId: null,
      });

      const other = yield* Effect.flip(users.signInFromTailscale(tailnetUser("ada@example.com")));

      assert.equal(other._tag, "EmailTaken");
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "uses the committed role and password when another connection changes an account",
  testEffect(() =>
    Effect.gen(function* () {
      const users = yield* UserStore;
      const sql = yield* SqlClient.SqlClient;
      const admin = yield* create("ada@example.com", "admin");
      yield* create("bo@example.com", "admin");
      yield* sql`update users set role = 'user', password_hash = 'replaced' where id = ${admin.id}`;
      assert.equal((yield* users.find(admin.id)).role, "user");
      assert.equal(
        Option.getOrThrow(yield* users.findByEmail(Email.make(admin.email))).passwordHash,
        "replaced",
      );
    }).pipe(Effect.provide(TestStore)),
  ),
);

test(
  "the first account takes over the machines paired before it, and later accounts take none",
  testEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const pair = (id: string) =>
        sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
          values (${id},${id},'{}','[]','2026-01-01T00:00:00.000Z')`;

      yield* pair("shed");
      const first = yield* create("ada@example.com", "admin");
      yield* pair("barn");
      yield* create("bo@example.com", "admin");

      assert.deepEqual(yield* sql`select id,owner from machines order by id desc`, [
        { id: "shed", owner: first.id },
        { id: "barn", owner: null },
      ]);
    }).pipe(Effect.provide(TestStore)),
  ),
);
