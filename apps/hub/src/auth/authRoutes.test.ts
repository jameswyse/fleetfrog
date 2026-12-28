import { randomBytes, randomUUID } from "node:crypto";
import { createServer, request } from "node:http";
import path from "node:path";
import { text } from "node:stream/consumers";

import { NodeFileSystem, NodeHttpServer } from "@effect/platform-node";
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Redacted,
  Schema,
} from "effect";
import { Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcTest } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, test } from "ubqtest";

import { Session } from "@fleetfrog/protocol/dashboard/auth";
import { AuthenticationRpcs } from "@fleetfrog/protocol/dashboard/rpcs";
import { Email, type OidcInput, UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { startIdentityProvider } from "../../../../tools/e2e/oidc.ts";
import { installation } from "../client/testInstallation.ts";
import { AuthenticationHandlers } from "../dashboard/authenticationHandlers.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { listenOnServeSocket } from "../http/serveSocket.ts";
import { VisitorAddress } from "../http/visitorAddress.ts";
import { overlapWrites, TestDatabase } from "../persistence/testDatabase.ts";
import { configuredStore } from "../projects/projectStore.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import { testHubConfig } from "../testHubConfig.ts";
import { AuthRoutes } from "./authRoutes.ts";
import { AuthSettingsStore } from "./authSettingsStore.ts";
import { DashboardAuthenticationLive } from "./dashboardAuthenticationLive.ts";
import { DashboardSessions } from "./dashboardSessions.ts";
import { LoginThrottle } from "./loginThrottle.ts";
import { OidcSignIn } from "./oidcSignIn.ts";
import { hashPassword, PasswordCost } from "./passwords.ts";
import { ProviderIconStore } from "./providerIconStore.ts";
import { UserStore } from "./userStore.ts";

import type { IncomingMessage } from "node:http";

import type { MethodChange } from "@fleetfrog/protocol/dashboard/auth";

import type { EmailVerification, UserInfo } from "../../../../tools/e2e/oidc.ts";
import type { UserRecord } from "./userStore.ts";

const decodeSession = Schema.decodeUnknownSync(Schema.toCodecJson(Session));

const services = Layer.mergeAll(
  DashboardSessions.layer,
  LoginThrottle.layer,
  VisitorAddress.layer,
  OidcSignIn.layer,
  ProviderIconStore.layer,
  PreferencesStore.layer,
  RepositoryLayoutStore.layer,
).pipe(
  Layer.provideMerge(ChangeNotices.layer),
  Layer.provideMerge(UserStore.layer),
  Layer.provideMerge(AuthSettingsStore.layer),
  Layer.provideMerge(configuredStore),
  Layer.provideMerge(Layer.merge(TestDatabase, testHubConfig())),
);

function post(route: string, body: unknown, cookie = "") {
  return Effect.provideService(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(
      new Request("http://hub/auth/" + route, {
        method: "POST",
        headers: {
          cookie,
          "content-type": "application/json",
          host: "127.0.0.1:7420",
          "x-forwarded-proto": "https",
        },
        body: JSON.stringify(body),
      }),
    ),
  );
}

function linkProvider(cookie: string, password: string) {
  return Effect.provideService(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(
      new Request("http://hub/auth/oidc/link", {
        method: "POST",
        headers: { cookie, host: "127.0.0.1:7420", "x-forwarded-proto": "https" },
        body: new URLSearchParams({ password }),
      }),
    ),
  );
}

const startProviderSignInTo = (redirect: string) =>
  Effect.provideService(
    HttpServerRequest.HttpServerRequest,
    HttpServerRequest.fromWeb(
      new Request(`http://hub/auth/oidc/start?${new URLSearchParams({ redirect }).toString()}`, {
        headers: { host: "127.0.0.1:7420", "x-forwarded-proto": "https" },
      }),
    ),
  );

const startProviderSignIn = startProviderSignInTo("/");

const signInAtProvider = Effect.fnUntraced(function* (
  url: string | null | undefined,
  setCookie: string | null | undefined,
) {
  const state = setCookie?.split(";")[0];
  assert(url && state);

  const callback = yield* Effect.promise(async () =>
    (await fetch(url, { redirect: "manual" })).headers.get("location"),
  );

  assert(callback);
  assert(callback.startsWith("https://127.0.0.1:7420/auth/oidc/callback?"));

  return (cookie?: string, includeState = true) =>
    Effect.provideService(
      HttpServerRequest.HttpServerRequest,
      HttpServerRequest.fromWeb(
        new Request(callback, {
          headers: { cookie: [cookie, includeState && state].filter(Boolean).join("; ") },
        }),
      ),
    );
});

const returnFromProvider = Effect.fnUntraced(function* (
  redirect: HttpServerResponse.HttpServerResponse,
) {
  const { headers } = HttpServerResponse.toWeb(redirect);

  return yield* signInAtProvider(headers.get("location"), headers.get("set-cookie"));
});

const providerSignIn = Effect.fnUntraced(function* (
  verification: EmailVerification,
  userInfo: UserInfo | null = null,
) {
  const provider = yield* Effect.acquireRelease(
    Effect.promise(() => startIdentityProvider("ada@example.com", verification, userInfo)),
    (site) => Effect.promise(site.close),
  );

  const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
  const sessions = yield* DashboardSessions;

  yield* AuthSettingsStore.use((auth) =>
    auth.update((current) => ({
      ...current,
      provider: true,
      oidc: {
        providerName: "SSO",
        issuerUrl: provider.issuer,
        clientId: "fleetfrog-e2e",
        clientSecret: provider.clientSecret,
        adminGroup: null,
        requiredGroup: null,
      },
    })),
  );

  const signIn = Effect.gen(function* () {
    const returned = yield* handler.pipe(startProviderSignIn, Effect.flatMap(returnFromProvider));
    const { headers } = HttpServerResponse.toWeb(yield* handler.pipe(returned()));

    const cookie = headers.getSetCookie().find((value) => value.startsWith(sessions.cookie));

    if (cookie === undefined) {
      return headers.get("location");
    }

    const viewer = yield* sessions.viewer(
      Headers.fromInput({ cookie: cookie.split(";")[0] ?? "" }),
    );

    return viewer._tag === "SignedIn" ? viewer.userId : null;
  });

  return { provider, handler, signIn };
});

const serveTailnet = Effect.gen(function* () {
  const folder = yield* FileSystem.FileSystem.use((fs) => fs.makeTempDirectoryScoped());
  const socketPath = path.join(folder, "dashboard.sock");
  const server = createServer();

  yield* Layer.build(
    Layer.effectDiscard(listenOnServeSocket(server, socketPath)).pipe(
      Layer.provideMerge(HttpRouter.serve(AuthRoutes, { disableLogger: true })),
      Layer.provideMerge(NodeHttpServer.layer(() => server, { port: 0, host: "127.0.0.1" })),
      Layer.provide(testHubConfig({ dashboardSocket: socketPath })),
    ),
  );

  return (
    login: string,
    {
      change,
      cookie = "",
      route = change === undefined ? "tailscale" : "methods",
      password,
    }: { change?: MethodChange; cookie?: string; route?: string; password?: string } = {},
  ) =>
    Effect.promise(async () => {
      const sent = request({
        socketPath,
        path: `/auth/${route}`,
        method: "POST",
        headers: {
          cookie,
          "content-type":
            password === undefined ? "application/json" : "application/x-www-form-urlencoded",
          "tailscale-user-login": login,
          "tailscale-user-name": "Ada",
          "x-forwarded-host": "127.0.0.1:7420",
          "x-forwarded-proto": "https",
        },
      });

      sent.end(
        password === undefined
          ? change && JSON.stringify(change)
          : new URLSearchParams({ password }).toString(),
      );

      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        sent.once("response", resolve).once("error", reject);
      });

      const body = await text(response);
      const { location, "set-cookie": setCookie } = response.headers;

      if (location !== undefined) {
        return setCookie === undefined
          ? { status: response.statusCode, location }
          : { status: response.statusCode, location, setCookie };
      }

      if (response.statusCode !== 200) {
        return { status: response.statusCode, refusal: body };
      }

      const session = decodeSession(JSON.parse(body));

      return {
        status: response.statusCode,
        userId: session._tag === "SignedIn" ? session.user.id : null,
        startedSession: response.headers["set-cookie"] !== undefined,
        tailscaleLogin: session._tag === "SignedIn" ? session.tailscaleLogin : undefined,
        ownsTailscaleLogin: session._tag === "SignedIn" && session.ownsTailscaleLogin,
      };
    });
});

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

test(
  "an open tab disconnects when its session expires, and stays connected while the session is extended",
  testEffect(() => {
    const signInAndWait = Effect.gen(function* () {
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
      const signedInAt = yield* DateTime.now;

      const daysSinceSignIn = DateTime.now.pipe(
        Effect.map((now) => Duration.toDays(DateTime.distance(signedInAt, now))),
      );

      const openTab = Effect.gen(function* () {
        const cookie = "fleetfrog_session=" + (yield* sessions.start(owner.id));
        const viewer = yield* sessions.viewer(Headers.fromInput({ cookie }));
        assert(viewer._tag === "SignedIn");

        const closedAfter = yield* sessions
          .connect(viewer, Effect.never)
          .pipe(Effect.andThen(daysSinceSignIn), Effect.forkScoped);

        return { extend: sessions.extend(viewer.sessionHash), closedAfter };
      });

      const untilWaiting = (tabs: number) =>
        TestClock.testClockWith((clock) =>
          Effect.sync(() => clock.stateUnsafe().sleeps.length),
        ).pipe(Effect.repeat({ until: (waiting) => waiting === tabs }));

      const idle = yield* openTab;
      const extended = yield* openTab;
      yield* untilWaiting(2);

      yield* TestClock.adjust("20 days");
      yield* extended.extend;
      yield* TestClock.adjust("10 days");
      assert.equal(yield* Fiber.join(idle.closedAfter), 30);

      yield* untilWaiting(1);
      yield* TestClock.adjust("20 days");
      assert.equal(yield* Fiber.join(extended.closedAfter), 50);
    });

    return TestClock.withLive(Layer.build(services)).pipe(
      Effect.flatMap((context) => Effect.provideContext(signInAndWait, context)),
    );
  }),
);

const beginSetup = Effect.fnUntraced(function* (cookie: string, patch: OidcInput) {
  const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);

  const client = yield* RpcTest.makeClient(AuthenticationRpcs).pipe(
    Effect.provide(Layer.merge(DashboardAuthenticationLive, AuthenticationHandlers)),
  );

  const { setup } = yield* client.SetOidcSettings(
    { patch },
    { headers: Headers.fromInput({ cookie }) },
  );

  assert(setup);

  const finish = yield* handler.pipe(
    post("oidc/activate?setup=" + setup, {}, cookie),
    Effect.flatMap(returnFromProvider),
  );

  return (session = cookie) =>
    handler.pipe(
      finish(session),
      Effect.map((response) => response.headers.location),
    );
});

test(
  "only a successful admin sign-in saves provider details, enables access and ends superseded sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const provider = yield* Effect.acquireRelease(
        Effect.promise(() => startIdentityProvider("owner@example.test")),
        (site) => Effect.promise(site.close),
      );

      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;

      const admin = yield* users.create({
        email: Email.make("owner@example.test"),
        displayName: "Owner",
        role: "admin",
        passwordHash: randomUUID(),
      });

      yield* auth.update((current) => ({ ...current, passwords: true }));
      const cookie = "fleetfrog_session=" + (yield* sessions.start(admin.id));
      const client = { issuerUrl: provider.issuer, clientId: "fleetfrog-e2e" };

      const initial = (secret: string) =>
        beginSetup(cookie, {
          ...client,
          providerName: "SSO",
          requiredGroup: null,
          adminGroup: null,
          credentials: { ...client, clientSecret: Redacted.make(secret) },
        });

      const before = yield* auth.current;
      const wrong = yield* initial(randomUUID());
      assert.equal(yield* wrong(), "/settings/authentication?failure=Incomplete");
      assert.deepEqual(yield* auth.current, before);
      const anotherSession = yield* initial(provider.clientSecret);
      const anotherCookie = "fleetfrog_session=" + (yield* sessions.start(admin.id));
      assert.equal(
        yield* anotherSession(anotherCookie),
        "/settings/authentication?failure=Expired",
      );
      assert.deepEqual(yield* auth.current, before);
      const complete = yield* initial(provider.clientSecret);
      assert.deepEqual(yield* auth.current, before);
      assert.equal(yield* complete(), "/settings/authentication");
      const active = yield* auth.current;
      assert(active.provider && active.passwords);
      assert.equal(active.oidc?.issuerUrl, provider.issuer);
      assert.equal((yield* users.find(admin.id)).oidc?.issuer, provider.issuer);

      const other = Headers.fromInput({
        cookie: "fleetfrog_session=" + (yield* sessions.start(admin.id)),
      });

      const rejected = yield* beginSetup(cookie, { adminGroup: "missing" });
      assert.equal(yield* rejected(), "/settings/authentication?failure=NotInAdminGroup");
      assert.deepEqual(yield* auth.current, active);
      yield* sessions.viewer(other);

      const stale = yield* beginSetup(cookie, { adminGroup: "fleetfrog-users" });
      yield* auth.update((current) => ({
        ...current,
        oidc: current.oidc && { ...current.oidc, providerName: "Renamed" },
      }));
      assert.equal(yield* stale(), "/settings/authentication?failure=Expired");
      yield* sessions.viewer(other);
      const edit = yield* beginSetup(cookie, { adminGroup: "fleetfrog-users" });
      assert.equal(yield* edit(), "/settings/authentication");
      assert.equal((yield* auth.current).oidc?.adminGroup, "fleetfrog-users");
      assert((yield* auth.methods).provider);
      assert.equal((yield* Effect.flip(sessions.viewer(other)))._tag, "NotSignedIn");
      yield* sessions.viewer(Headers.fromInput({ cookie }));
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "activating a provider with passwords on requires the same admin session and account",
  liveEffect(() =>
    Effect.gen(function* () {
      const provider = yield* Effect.acquireRelease(
        Effect.promise(() => startIdentityProvider("provider@e2e.example.test")),
        (site) => Effect.promise(site.close),
      );

      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;

      const account = yield* users.create({
        email: Email.make("provider@e2e.example.test"),
        displayName: "Owner",
        role: "admin",
        passwordHash: randomUUID(),
      });

      const other = yield* users.create({
        email: Email.make("other@example.test"),
        displayName: "Other",
        role: "admin",
        passwordHash: randomUUID(),
      });

      yield* auth.update((current) => ({
        ...current,
        passwords: true,
        oidc: {
          providerName: "SSO",
          issuerUrl: provider.issuer,
          clientId: "fleetfrog-e2e",
          clientSecret: provider.clientSecret,
          adminGroup: "fleetfrog-users",
          requiredGroup: null,
        },
      }));
      const owner = "fleetfrog_session=" + (yield* sessions.start(account.id));
      const another = "fleetfrog_session=" + (yield* sessions.start(other.id));

      const secondSession = "fleetfrog_session=" + (yield* sessions.start(account.id));

      const begin = (start: string) =>
        handler.pipe(
          post("oidc/activate", {}, start),
          Effect.flatMap(returnFromProvider),
          Effect.map(
            (returnAs) => (finish: string) =>
              handler.pipe(
                returnAs(finish),
                Effect.map((result) => result.headers.location),
              ),
          ),
        );

      const activate = (start: string, finish: string) =>
        begin(start).pipe(Effect.flatMap((complete) => complete(finish)));

      const changed = yield* begin(owner);
      yield* auth.update((current) => ({
        ...current,
        oidc: current.oidc && { ...current.oidc, providerName: "Renamed" },
      }));
      const expired = "/settings/authentication?failure=Expired";
      assert.equal(yield* changed(owner), expired);
      assert.equal(yield* activate(owner, secondSession), expired);
      assert.equal(yield* activate(another, owner), expired);
      assert.equal(
        yield* activate(another, another),
        "/settings/authentication?failure=WrongAdminAccount",
      );
      assert.equal((yield* auth.methods).provider, false);
      assert.equal((yield* users.find(account.id)).oidc, null);

      const verified = yield* handler.pipe(
        post("oidc/activate", {}, owner),
        Effect.flatMap(returnFromProvider),
      );

      assert.equal(
        (yield* handler.pipe(verified(owner))).headers.location,
        "/settings/authentication",
      );
      assert.equal(
        (yield* handler.pipe(verified(owner, false))).headers.location,
        "/login?failure=OtherBrowser",
      );
      assert.equal((yield* auth.methods).provider, true);
      assert.equal((yield* users.find(account.id)).oidc?.issuer, provider.issuer);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "an admin can't rely on a provider link from before its access changed until they sign in with it again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { provider, signIn } = yield* providerSignIn({ email_verified: true });
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;

      const create = (name: string) =>
        users.create({
          email: Email.make(`${name}@example.com`),
          displayName: name,
          role: "admin",
          passwordHash: randomUUID(),
        });

      const sessionOf = (userId: UserId) =>
        sessions.start(userId).pipe(Effect.map((token) => "fleetfrog_session=" + token));

      const ada = yield* create("ada");
      const bea = yield* create("bea");

      yield* auth.update((current) => ({ ...current, passwords: true }));
      assert.equal(yield* signIn, ada.id);

      provider.signInAs({ email: "bea@example.com", subject: "bea", name: "Bea" });

      const complete = yield* beginSetup(yield* sessionOf(bea.id), {
        requiredGroup: "fleetfrog-users",
      });

      assert.equal(yield* complete(), "/settings/authentication");
      provider.signInAs({ email: "ada@example.com", subject: "e2e-provider-user", name: "Ada" });

      const turnPasswordsOff = Effect.gen(function* () {
        const answer = yield* handler.pipe(
          post("methods", { _tag: "DisablePasswords" }, yield* sessionOf(ada.id)),
        );

        return answer.status;
      });

      assert.equal(yield* turnPasswordsOff, 409);
      assert.equal(yield* signIn, ada.id);

      yield* auth.update(({ signedInSinceProviderChange: _confirmed, ...stored }) => stored);
      assert.equal(yield* turnPasswordsOff, 409);
      assert.equal(yield* signIn, ada.id);
      assert.equal(yield* turnPasswordsOff, 200);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "someone linked to a provider that was replaced isn't linked to the new one, and no longer takes their name from it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { provider, signIn } = yield* providerSignIn({ email_verified: true });
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;

      const replacement = yield* Effect.acquireRelease(
        Effect.promise(() => startIdentityProvider("ada@example.com")),
        (site) => Effect.promise(site.close),
      );

      const admin = yield* users.create({
        email: Email.make("bea@example.com"),
        displayName: "Bea",
        role: "admin",
        passwordHash: randomUUID(),
      });

      const token = yield* DashboardSessions.use((sessions) => sessions.start(admin.id));

      const useProvider = Effect.fnUntraced(function* (issuerUrl: string, clientSecret: string) {
        const client = { issuerUrl, clientId: "fleetfrog-e2e" };

        const complete = yield* beginSetup("fleetfrog_session=" + token, {
          ...client,
          credentials: { ...client, clientSecret: Redacted.make(clientSecret) },
        });

        assert.equal(yield* complete(), "/settings/authentication");
      });

      yield* auth.update((current) => ({ ...current, passwords: true }));
      const ada = yield* signIn;
      assert(Schema.is(UserId)(ada));
      yield* users.setDisplayName({ userId: ada, displayName: "Ada" });

      const shown = users.find(ada).pipe(
        Effect.flatMap(users.describe),
        Effect.map(({ linkedToProvider, displayName, displayNameFromProvider }) => ({
          linkedToProvider,
          displayName,
          displayNameFromProvider,
        })),
      );

      const linked = {
        linkedToProvider: true,
        displayName: "E2E provider user",
        displayNameFromProvider: true,
      };

      assert.deepEqual(yield* shown, linked);

      for (const site of [provider, replacement]) {
        site.signInAs({ email: "bea@example.com", subject: "bea", name: "Bea" });
      }

      yield* useProvider(
        `${provider.issuer}/.well-known/openid-configuration`,
        provider.clientSecret,
      );
      assert.deepEqual(yield* shown, linked);
      yield* useProvider(replacement.issuer, replacement.clientSecret);
      assert.deepEqual(yield* shown, {
        linkedToProvider: false,
        displayName: "Ada",
        displayNameFromProvider: false,
      });
      yield* useProvider(provider.issuer, provider.clientSecret);
      assert.deepEqual(yield* shown, linked);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "signing in through a provider set up before FleetFrog kept its issuer shows who is still linked to an earlier one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn } = yield* providerSignIn({ email_verified: true });
      const users = yield* UserStore;

      const { user } = yield* users.signInFromProvider({
        issuer: "https://earlier.example.com",
        subject: "bea",
        email: Email.make("bea@example.com"),
        name: "Bea",
        picture: null,
        emailVerified: true,
        groupRole: null,
        activating: false,
      });

      yield* signIn;
      assert.equal((yield* users.describe(user)).linkedToProvider, false);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "only members of the required group can sign in through the provider",
  liveEffect(() =>
    Effect.gen(function* () {
      const email = Email.make("member@e2e.example.test");

      const provider = yield* Effect.acquireRelease(
        Effect.promise(() => startIdentityProvider(email)),
        (site) => Effect.promise(site.close),
      );

      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;

      const signIn = Effect.fnUntraced(function* (requiredGroup: string) {
        yield* auth.update((current) => ({
          ...current,
          provider: true,
          oidc: {
            providerName: "SSO",
            issuerUrl: provider.issuer,
            clientId: "fleetfrog-e2e",
            clientSecret: provider.clientSecret,
            adminGroup: null,
            requiredGroup,
          },
        }));

        const returned = yield* handler.pipe(
          startProviderSignIn,
          Effect.flatMap(returnFromProvider),
        );

        return HttpServerResponse.toWeb(yield* handler.pipe(returned()));
      });

      const refused = yield* signIn("operators");
      assert.match(refused.headers.get("location"), /failure=NotInRequiredGroup/);
      assert(!refused.headers.getSetCookie().some((cookie) => cookie.includes("session=")));
      assert(Option.isNone(yield* users.findByEmail(email)));

      const accepted = yield* signIn("fleetfrog-users");
      assert(accepted.headers.getSetCookie().some((cookie) => cookie.includes("session=")));
      assert(Option.isSome(yield* users.findByEmail(email)));
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a failed provider sign-in keeps the page to return to, only on this hub and in the same browser",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* providerSignIn({});
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const page = "/sessions?project=orchard&group=day";

      yield* users.create({
        email: Email.make("ada@example.com"),
        displayName: "Ada",
        role: "admin",
        passwordHash: null,
      });

      const failTo = Effect.fnUntraced(function* (redirect: string) {
        const returned = yield* handler.pipe(
          startProviderSignInTo(redirect),
          Effect.flatMap(returnFromProvider),
        );

        const { location } = (yield* handler.pipe(returned())).headers;
        assert(location);

        return location;
      });

      const signInPage = (kind: string, redirect: string) =>
        `/login?${new URLSearchParams({ failure: kind, redirect }).toString()}`;

      assert.equal(yield* failTo(page), signInPage("EmailTaken", page));
      assert.equal(yield* failTo("https://elsewhere.example/page"), signInPage("EmailTaken", "/"));
      assert.equal(yield* failTo("//elsewhere.example/page"), signInPage("EmailTaken", "/"));

      const returned = yield* handler.pipe(
        startProviderSignInTo(page),
        Effect.flatMap(returnFromProvider),
      );

      const elsewhere = yield* handler.pipe(returned("fleetfrog_oidc_state=another"));
      assert.equal(elsewhere.headers.location, "/login?failure=Expired");

      yield* auth.update((current) => ({ ...current, passwords: true, provider: false }));
      const off = yield* handler.pipe(startProviderSignInTo(page));
      assert.equal(off.headers.location, signInPage("ProviderOff", page));
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "links an account by email once the provider confirms the address, then follows the provider's account",
  liveEffect(() =>
    Effect.gen(function* () {
      const verification: EmailVerification = {};
      const userInfo: UserInfo = {};
      const { signIn } = yield* providerSignIn(verification, userInfo);
      const users = yield* UserStore;

      const account = yield* users.create({
        email: Email.make("ada@example.com"),
        displayName: "Ada",
        role: "admin",
        passwordHash: null,
      });

      assert.match(yield* signIn, /failure=EmailTaken/);
      assert.equal((yield* users.find(account.id)).oidc, null);

      const colleague = yield* users.create({
        email: Email.make("bo@example.com"),
        displayName: "Bo",
        role: "user",
        passwordHash: null,
      });

      verification.email_verified = true;
      userInfo.email = colleague.email;
      assert.match(yield* signIn, /failure=EmailTaken/);
      assert.equal((yield* users.find(colleague.id)).oidc, null);

      userInfo.email = "Ada@Example.com";
      assert.equal(yield* signIn, account.id);

      delete verification.email_verified;
      assert.equal(yield* signIn, account.id);
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a Tailscale identity signs in only while Tailscale sign-in is on",
  liveEffect(() =>
    Effect.gen(function* () {
      const auth = yield* AuthSettingsStore;
      const asTailnet = yield* serveTailnet;

      yield* auth.update((current) => ({ ...current, passwords: true }));
      assert.equal((yield* asTailnet("ada@example.com")).status, 409);

      yield* auth.update((current) => ({ ...current, tailscale: true }));
      assert.match(yield* asTailnet("ada@example.com"), { status: 200, startedSession: true });

      const newcomer = yield* UserStore.use((users) =>
        users.findByEmail(Email.make("ada@example.com")),
      );

      assert.equal(Option.getOrThrow(newcomer).role, "user");
    }).pipe(Effect.provide(Layer.merge(services, NodeFileSystem.layer))),
  ),
);

test(
  "a Tailscale sign-in doesn't take over an account that came from the provider",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn } = yield* providerSignIn({});
      const asTailnet = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const providerAccount = yield* signIn;

      yield* auth.update((current) => ({ ...current, tailscale: true }));

      assert.deepEqual(yield* asTailnet("ada@example.com"), {
        status: 409,
        refusal:
          "Another FleetFrog user already has your email address. If that's you, sign in the way you did before, then link Tailscale in your profile. If it's already linked, ask an admin to unlink it.",
      });
      assert.equal(yield* signIn, providerAccount);
    }).pipe(Effect.provide(Layer.merge(services, NodeFileSystem.layer))),
  ),
);

test(
  "turning on Tailscale links it to the signed-in admin's own account",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn } = yield* providerSignIn({});
      const asTailnet = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      const providerAccount = UserId.make((yield* signIn) ?? "");

      const { user: admin } = yield* users.signInFromProvider({
        issuer: "https://issuer.example.test",
        subject: "owner",
        email: Email.make("owner@example.com"),
        name: "Owner",
        picture: null,
        emailVerified: false,
        groupRole: null,
        activating: true,
      });

      const cookie = `${sessions.cookie}=${yield* sessions.start(admin.id)}`;
      const turnOn = { change: { _tag: "EnableTailscale" }, cookie } as const;
      const memberCookie = `${sessions.cookie}=${yield* sessions.start(providerAccount)}`;

      assert.match(yield* asTailnet("ada@example.com", { ...turnOn, cookie: memberCookie }), {
        status: 403,
      });
      assert.equal((yield* auth.current).tailscale, false);
      assert.deepEqual(yield* asTailnet("ada@example.com", turnOn), {
        status: 200,
        userId: admin.id,
        startedSession: false,
        tailscaleLogin: "ada@example.com",
        ownsTailscaleLogin: true,
      });
      assert.match(yield* users.find(providerAccount), { role: "user", tailscaleLogin: null });
      assert.match(yield* asTailnet("ada@example.com"), { status: 200, userId: admin.id });
      assert.match(yield* asTailnet("ada@example.com", turnOn), {
        status: 200,
        userId: admin.id,
      });

      yield* auth.update((current) => ({ ...current, tailscale: false }));
      assert.deepEqual(yield* asTailnet("ada@github", turnOn), {
        status: 409,
        refusal:
          "Your account is linked to the Tailscale login ada@example.com. Open the dashboard on a device signed in to Tailscale with it, or unlink it under Users.",
      });
      assert.equal((yield* auth.current).tailscale, false);
    }).pipe(Effect.provide(Layer.merge(services, NodeFileSystem.layer))),
  ),
);

test(
  "turning on Tailscale is refused when the login belongs to someone else",
  liveEffect(() =>
    Effect.gen(function* () {
      const asTailnet = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;

      const admin = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "admin",
        passwordHash: randomUUID(),
      });

      yield* auth.update((current) => ({ ...current, passwords: true, tailscale: true }));
      const other = yield* asTailnet("ada@example.com");
      const cookie = `${sessions.cookie}=${yield* sessions.start(admin.id)}`;

      assert.match(
        yield* asTailnet("ada@example.com", { change: { _tag: "DisableTailscale" }, cookie }),
        {
          status: 200,
          userId: admin.id,
          tailscaleLogin: "ada@example.com",
          ownsTailscaleLogin: false,
        },
      );
      assert.deepEqual(
        yield* asTailnet("ada@example.com", { change: { _tag: "EnableTailscale" }, cookie }),
        {
          status: 409,
          refusal:
            "The FleetFrog user ada@example.com already signs in with your Tailscale login. Unlink it from them under Users, then try again.",
        },
      );
      assert.equal((yield* auth.current).tailscale, false);
      assert.equal((yield* users.find(admin.id)).tailscaleLogin, null);

      yield* auth.update((current) => ({ ...current, tailscale: true }));
      assert.deepEqual(yield* asTailnet("ada@example.com"), other);
    }).pipe(Effect.provide(Layer.merge(services, NodeFileSystem.layer))),
  ),
);

test(
  "a new password ends the account's other sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, sessions, signIn, users } = yield* installation;
      const admin = yield* signIn("admin");
      const member = yield* signIn("member", "user");

      const isSignedIn = (cookie: string) =>
        sessions.optionalViewer(Headers.fromInput({ cookie })).pipe(Effect.map(Option.isSome));

      const { id: userId } = Option.getOrThrow(
        yield* users.findByEmail(Email.make("member@example.test")),
      );

      const [reset, chosen] = [randomUUID(), randomUUID()];

      yield* dashboard.SetUserPassword({ userId, password: reset }, { headers: { cookie: admin } });
      assert.equal(yield* isSignedIn(member), false);
      assert.equal(yield* isSignedIn(admin), true);

      const kept = `${sessions.cookie}=${yield* sessions.start(userId)}`;
      const other = `${sessions.cookie}=${yield* sessions.start(userId)}`;

      yield* dashboard.ChangePassword(
        { currentPassword: reset, newPassword: chosen },
        { headers: { cookie: kept } },
      );
      assert.equal(yield* isSignedIn(other), false);
      assert.equal(yield* isSignedIn(kept), true);
    }).pipe(Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 })),
  ),
);

test(
  "someone links the provider to the account they're signed in to, once their password confirms it's them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { provider, signIn } = yield* providerSignIn({ email_verified: false });
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      const password = randomUUID();

      const account = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "user",
        passwordHash: yield* hashPassword(password),
      });

      const sessionOf = (userId: UserId) =>
        sessions.start(userId).pipe(Effect.map((token) => "fleetfrog_session=" + token));

      yield* auth.update((current) => ({ ...current, passwords: true }));
      const cookie = yield* sessionOf(account.id);
      const begin = handler.pipe(linkProvider(cookie, password));

      const finish = (
        returned: Effect.Success<ReturnType<typeof returnFromProvider>>,
        as: string,
      ) =>
        handler.pipe(
          returned(as),
          Effect.map((response) => response.headers.location),
        );

      const refused = yield* handler.pipe(linkProvider(cookie, randomUUID()));
      assert.equal(refused.headers.location, "/account?failure=WrongPassword");
      assert.equal((yield* handler.pipe(linkProvider("", password))).status, 403);

      const elsewhere = yield* begin.pipe(Effect.flatMap(returnFromProvider));
      assert.equal(
        yield* finish(elsewhere, yield* sessionOf(account.id)),
        "/account?failure=Expired",
      );

      const beforeNewPassword = yield* begin.pipe(Effect.flatMap(returnFromProvider));
      yield* users.setPasswordHash({
        userId: account.id,
        passwordHash: yield* hashPassword(randomUUID()),
      });
      assert.equal(yield* finish(beforeNewPassword, cookie), "/account?failure=Expired");
      assert.equal((yield* users.find(account.id)).oidc, null);
      yield* users.setPasswordHash({
        userId: account.id,
        passwordHash: yield* hashPassword(password),
      });

      const started = yield* begin;
      assert.equal(new URL(started.headers.location ?? "").searchParams.get("max_age"), "0");

      const returned = yield* returnFromProvider(started);
      assert.equal(yield* finish(returned, cookie), "/account");
      assert.equal((yield* users.find(account.id)).email, "ada@example.com");
      assert.equal(yield* signIn, account.id);

      const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
      const moved = { subject: "ada-again", email: "ada@example.com", name: "Ada" };

      for (const { signedInAt, location, subject } of [
        {
          signedInAt: seconds - 3600,
          location: "/account?failure=ReusedProviderSignIn",
          subject: "e2e-provider-user",
        },
        { signedInAt: seconds, location: "/account", subject: moved.subject },
      ]) {
        provider.signInAs({ ...moved, signedInAt });
        assert.equal(
          yield* finish(yield* begin.pipe(Effect.flatMap(returnFromProvider)), cookie),
          location,
        );
        assert.equal((yield* users.find(account.id)).oidc?.subject, subject);
      }

      const other = yield* users.create({
        email: Email.make("other@example.com"),
        displayName: "Other",
        role: "user",
        passwordHash: yield* hashPassword(password),
      });

      const another = yield* sessionOf(other.id);

      const taken = yield* handler.pipe(
        linkProvider(another, password),
        Effect.flatMap(returnFromProvider),
      );

      assert.equal(yield* finish(taken, another), "/account?failure=ProviderAccountTaken");
      assert.equal((yield* users.find(other.id)).oidc, null);

      yield* handler.pipe(linkProvider(another, randomUUID()), Effect.repeat({ times: 5 }));
      assert.equal(
        (yield* handler.pipe(linkProvider(another, password))).headers.location,
        "/account?failure=TooManyAttempts",
      );
    }).pipe(
      Effect.provide(services),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "a provider sign-in still finishes after thousands of others were started",
  liveEffect(() =>
    Effect.gen(function* () {
      const { handler, signIn } = yield* providerSignIn({ email_verified: true });
      assert(yield* signIn);

      const returned = yield* handler.pipe(startProviderSignIn, Effect.flatMap(returnFromProvider));
      yield* Effect.replicateEffect(handler.pipe(startProviderSignIn), 1001, { discard: true });

      const { headers } = HttpServerResponse.toWeb(yield* handler.pipe(returned()));
      assert.equal(headers.get("location"), "/");
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "linking the provider applies its admin group, and refuses an email another account has",
  liveEffect(() =>
    Effect.gen(function* () {
      const verification = {};
      const userInfo: UserInfo = {};
      yield* providerSignIn(verification, userInfo);
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      const password = randomUUID();

      const create = (name: string) =>
        hashPassword(password).pipe(
          Effect.flatMap((passwordHash) =>
            users.create({
              email: Email.make(`${name}@example.com`),
              displayName: name,
              role: "admin",
              passwordHash,
            }),
          ),
        );

      const account = yield* create("owner");
      const colleague = yield* create("bo");

      yield* auth.update((current) => ({
        ...current,
        passwords: true,
        oidc: current.oidc && { ...current.oidc, adminGroup: "operators" },
      }));

      const cookie = "fleetfrog_session=" + (yield* sessions.start(account.id));

      const link = handler.pipe(
        linkProvider(cookie, password),
        Effect.flatMap(returnFromProvider),
        Effect.flatMap((returned) => handler.pipe(returned(cookie))),
        Effect.map((response) => HttpServerResponse.toWeb(response).headers),
      );

      userInfo.email = colleague.email;
      assert.equal((yield* link).get("location"), "/account?failure=EmailInUse");
      assert.equal((yield* users.find(account.id)).oidc, null);

      userInfo.email = "ada@example.com";
      const linked = yield* link;
      assert.equal(linked.get("location"), "/account");
      assert.equal((yield* users.find(account.id)).role, "user");

      const renewed = linked.getSetCookie().find((value) => value.startsWith(sessions.cookie));
      assert(renewed);

      const viewerOf = (header: string) =>
        sessions.optionalViewer(Headers.fromInput({ cookie: header }));

      assert(Option.isNone(yield* viewerOf(cookie)));
      assert(Option.isSome(yield* viewerOf(renewed.split(";")[0] ?? "")));
    }).pipe(
      Effect.provide(services),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "an account without a password links the provider only from its own Tailscale login",
  liveEffect(() =>
    Effect.gen(function* () {
      yield* providerSignIn({ email_verified: false });
      const visit = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      yield* auth.update((current) => ({ ...current, tailscale: true }));

      const account = yield* users.signInFromTailscale({
        login: "owner@example.com",
        email: Email.make("owner@example.com"),
        name: "Owner",
      });

      const cookie = "fleetfrog_session=" + (yield* sessions.start(account.id));
      const link = (login: string) => visit(login, { cookie, route: "oidc/link" });

      assert.deepEqual(yield* link("visitor@example.com"), {
        status: 302,
        location: "/account?failure=OwnerUnconfirmed",
      });

      const started = yield* link("owner@example.com");
      assert.match(started.location ?? "", /\/authorize\?/);
    }).pipe(Effect.provide(Layer.merge(services, NodeFileSystem.layer))),
  ),
);

test(
  "someone with a password links the Tailscale login they're visiting with",
  liveEffect(() =>
    Effect.gen(function* () {
      const visit = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      const password = randomUUID();

      const create = (name: string) =>
        hashPassword(password).pipe(
          Effect.flatMap((passwordHash) =>
            users.create({
              email: Email.make(`${name}@example.com`),
              displayName: name,
              role: "user",
              passwordHash,
            }),
          ),
          Effect.flatMap(({ id }) =>
            sessions
              .start(id)
              .pipe(Effect.map((token) => ({ id, cookie: "fleetfrog_session=" + token }))),
          ),
        );

      const owner = yield* create("owner");
      const colleague = yield* create("bo");

      const link = (login: string, cookie: string, attempt = password) =>
        visit(login, { cookie, route: "tailscale/link", password: attempt });

      yield* auth.update((current) => ({ ...current, passwords: true }));
      assert.match(yield* link("orchard@github", owner.cookie), {
        location: "/account?failure=TailscaleUnavailable",
      });

      yield* auth.update((current) => ({ ...current, tailscale: true }));
      assert.match(yield* link("ada@tailnet.example", owner.cookie, randomUUID()), {
        location: "/account?failure=WrongPassword",
      });
      assert.equal((yield* link("ada@tailnet.example", "")).status, 403);
      assert.equal((yield* users.find(owner.id)).tailscaleLogin, null);

      assert.match(yield* link("ada@tailnet.example", owner.cookie), { location: "/account" });
      assert.match(yield* visit("ada@tailnet.example"), { status: 200, userId: owner.id });

      assert.match(yield* link("ada@tailnet.example", colleague.cookie), {
        location: "/account?failure=TailscaleLoginTaken",
      });
      assert.match(yield* link("other@tailnet.example", owner.cookie), {
        location: "/account?failure=LinkedToAnotherTailscaleLogin",
      });
    }).pipe(
      Effect.provide(Layer.merge(services, NodeFileSystem.layer)),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "a Tailscale link is saved only while the session and what confirmed the person still hold",
  liveEffect(() =>
    Effect.gen(function* () {
      const visit = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      const password = randomUUID();
      const login = "ada@example.com";
      yield* auth.update((current) => ({ ...current, passwords: true, tailscale: true }));

      const linkDuring = Effect.fnUntraced(function* <E>(
        { id }: UserRecord,
        change: Effect.Effect<unknown, E>,
      ) {
        const token = yield* sessions.start(id);

        const [, { location }] = yield* overlapWrites(
          change,
          visit(login, {
            cookie: `${sessions.cookie}=${token}`,
            route: "tailscale/link",
            password,
          }),
        );

        return { location, tailscaleLogin: (yield* users.find(id)).tailscaleLogin };
      });

      const refused = { location: "/account?failure=Expired", tailscaleLogin: null };

      const visitor = users.signInFromTailscale({
        login,
        email: Email.make(login),
        name: "Ada",
      });

      const linked = yield* visitor;
      const unlink = users.unlinkTailscale(linked.id);
      const unlinkByAdmin = unlink.pipe(Effect.andThen(sessions.endForUser(linked.id)));
      assert.deepEqual(yield* linkDuring(linked, unlinkByAdmin), refused);
      assert.deepEqual(yield* linkDuring(yield* visitor, unlink), refused);

      const owner = yield* users.create({
        email: Email.make("owner@example.com"),
        displayName: "Owner",
        role: "user",
        passwordHash: yield* hashPassword(password),
      });

      const signOutEverywhere = users
        .recordSignIn(owner.id)
        .pipe(Effect.andThen(sessions.endForUser(owner.id)));

      assert.deepEqual(yield* linkDuring(owner, signOutEverywhere), refused);

      const passwordHash = yield* hashPassword(randomUUID());
      const reset = users.setPasswordHash({ userId: owner.id, passwordHash });
      assert.deepEqual(yield* linkDuring(owner, reset), refused);

      yield* users.setPasswordHash({
        userId: owner.id,
        passwordHash: yield* hashPassword(password),
      });
      const alsoLinks = users.linkTailscale({ userId: owner.id, login });
      assert.deepEqual(yield* linkDuring(owner, alsoLinks), {
        location: "/account",
        tailscaleLogin: login,
      });
    }).pipe(
      Effect.provide(Layer.merge(services, NodeFileSystem.layer)),
      Effect.provideService(PasswordCost, { N: 2 ** 10, r: 8, p: 1 }),
    ),
  ),
);

test(
  "someone the provider created links Tailscale by signing in to that provider account again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { provider, signIn } = yield* providerSignIn({});
      const handler = yield* HttpRouter.toHttpEffect(AuthRoutes);
      const visit = yield* serveTailnet;
      const auth = yield* AuthSettingsStore;
      const users = yield* UserStore;
      const sessions = yield* DashboardSessions;
      const owner = UserId.make((yield* signIn) ?? "");

      const { user: colleague } = yield* users.signInFromProvider({
        issuer: "https://issuer.example.test",
        subject: "colleague",
        email: Email.make("bo@example.com"),
        name: "Bo",
        picture: null,
        emailVerified: false,
        groupRole: null,
        activating: false,
      });

      yield* auth.update((current) => ({ ...current, tailscale: true }));

      const linkAs = Effect.fnUntraced(function* (userId: UserId) {
        const cookie = "fleetfrog_session=" + (yield* sessions.start(userId));

        const started = yield* visit("ada@example.com", { cookie, route: "tailscale/link" });
        const url = started.location ?? "";
        assert.equal(new URL(url).searchParams.get("max_age"), "0");
        assert.equal((yield* users.find(userId)).tailscaleLogin, null);

        const returned = yield* signInAtProvider(url, started.setCookie?.[0]);

        return (yield* handler.pipe(returned(cookie))).headers.location;
      });

      const seconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);

      const ada = {
        subject: "e2e-provider-user",
        email: "ada@example.com",
        name: "E2E provider user",
      };

      assert.equal(yield* linkAs(owner), "/account?failure=UndatedProviderSignIn");
      provider.signInAs({ ...ada, signedInAt: seconds - 3600 });
      assert.equal(yield* linkAs(owner), "/account?failure=ReusedProviderSignIn");
      provider.signInAs({ ...ada, signedInAt: seconds });

      assert.equal(yield* linkAs(colleague.id), "/account?failure=OtherProviderAccount");
      assert.equal((yield* users.find(colleague.id)).tailscaleLogin, null);

      assert.equal(yield* linkAs(owner), "/account");
      assert.match(yield* visit("ada@example.com"), { status: 200, userId: owner });
    }).pipe(Effect.provide(Layer.merge(services, NodeFileSystem.layer))),
  ),
);

test(
  "a provider sign-in can't finish in a browser that started a different one",
  liveEffect(() =>
    Effect.gen(function* () {
      const { handler, signIn } = yield* providerSignIn({ email_verified: true });
      assert(yield* signIn);

      const returned = yield* handler.pipe(startProviderSignIn, Effect.flatMap(returnFromProvider));
      const { headers } = HttpServerResponse.toWeb(yield* handler.pipe(startProviderSignIn));
      const started = headers.get("set-cookie")?.split(";")[0];
      const refused = HttpServerResponse.toWeb(yield* handler.pipe(returned(started)));

      assert.match(refused.headers.get("location"), /failure=OtherBrowser/);
      assert(!refused.headers.getSetCookie().some((cookie) => cookie.includes("session=")));
    }).pipe(Effect.provide(services)),
  ),
);

for (const { fits, bytes } of [
  { fits: true, bytes: 900 },
  { fits: false, bytes: 2048 },
]) {
  test(
    fits
      ? "provider sign-in returns to a long MCP approval link"
      : "provider sign-in returns to the approval page without a request too long for a cookie, even after a failed attempt",
    liveEffect(() =>
      Effect.gen(function* () {
        const { handler } = yield* providerSignIn({ email_verified: true });
        const page = "/oauth/authorize?state=" + randomBytes(bytes).toString("hex");
        const expected = fits ? page : "/oauth/authorize";
        const started = yield* handler.pipe(startProviderSignInTo(page));
        const cookies = HttpServerResponse.toWeb(started).headers.getSetCookie();
        assert.equal(cookies.length, 1);
        assert(cookies.join("").length < 4096);

        const returned = yield* returnFromProvider(started);
        const response = yield* handler.pipe(returned());
        assert.equal(response.headers.location, expected);

        const refused = yield* handler.pipe(returned());
        const login = new URL(refused.headers.location ?? "", "http://hub");
        assert.equal(login.pathname, "/login");
        assert.equal(login.searchParams.get("redirect"), expected);
      }).pipe(Effect.provide(services)),
    ),
  );
}

test(
  "a sign-in survives a restart and only its own live session can revisit the callback",
  liveEffect(() =>
    Effect.gen(function* () {
      const { handler } = yield* providerSignIn({ email_verified: true });
      const sessions = yield* DashboardSessions;
      const sql = yield* SqlClient.SqlClient;
      const page = "/projects?view=mine";
      const started = yield* handler.pipe(startProviderSignInTo(page));
      const returned = yield* returnFromProvider(started);
      const secondCode = yield* returnFromProvider(started);
      assert.deepEqual(yield* sql`select * from oidc_callbacks`, []);
      const restarted = handler.pipe(Effect.provide(Layer.fresh(OidcSignIn.layer)));
      const first = HttpServerResponse.toWeb(yield* restarted.pipe(returned()));
      assert.equal(first.headers.get("location"), page);

      const session = first.headers
        .getSetCookie()
        .find((value) => value.startsWith(sessions.cookie))
        ?.split(";")[0];

      assert(session);
      const again = HttpServerResponse.toWeb(yield* restarted.pipe(returned(session, false)));
      assert.equal(again.headers.get("location"), page);
      assert(!again.headers.getSetCookie().some((value) => value.startsWith(sessions.cookie)));
      assert.equal((yield* restarted.pipe(returned(session))).headers.location, page);
      const newer = yield* handler.pipe(startProviderSignInTo("/settings"));
      const pending = HttpServerResponse.toWeb(newer).headers.get("set-cookie")?.split(";")[0];
      assert(pending);

      const duplicate = HttpServerResponse.toWeb(
        yield* restarted.pipe(returned(session + "; " + pending, false)),
      );

      assert.equal(duplicate.headers.get("location"), page);
      assert.deepEqual(duplicate.headers.getSetCookie(), []);
      const reused = yield* restarted.pipe(secondCode());
      assert.match(reused.headers.location, /failure=Expired/);
      const elsewhere = yield* restarted.pipe(returned(undefined, false));
      assert.equal(elsewhere.headers.location, "/login?failure=OtherBrowser");
      const replay = yield* restarted.pipe(returned());
      assert.match(replay.headers.location, /failure=/);
      assert.equal((yield* sql`select 1 from dashboard_sessions`).length, 1);
      const receipts = yield* sql`select * from oidc_callbacks`;
      assert.equal(receipts.length, 1);
      assert(!JSON.stringify(receipts).includes(page));
      const viewer = yield* sessions.viewer(Headers.fromInput({ cookie: session }));
      assert(viewer._tag === "SignedIn");
      const other = sessions.cookie + "=" + (yield* sessions.start(viewer.userId));
      assert.equal(
        (yield* restarted.pipe(returned(other, false))).headers.location,
        "/login?failure=OtherBrowser",
      );
      const finishNewer = yield* returnFromProvider(newer);
      assert.equal((yield* restarted.pipe(finishNewer(session))).headers.location, "/settings");
      yield* sessions.end(viewer.sessionHash);
      assert.equal(
        (yield* restarted.pipe(returned(session, false))).headers.location,
        "/login?failure=OtherBrowser",
      );
    }).pipe(Effect.provide(services)),
  ),
);

test(
  "a restart does not extend the ten minutes for a pending sign-in or its return page",
  testEffect(() => {
    const run = Effect.gen(function* () {
      const { handler } = yield* providerSignIn({ email_verified: true });
      const sessions = yield* DashboardSessions;
      const sql = yield* SqlClient.SqlClient;
      const start = handler.pipe(startProviderSignIn, Effect.flatMap(returnFromProvider));
      const first = yield* start;
      const pending = yield* start;
      yield* TestClock.adjust("9 minutes");
      const restarted = handler.pipe(Effect.provide(Layer.fresh(OidcSignIn.layer)));
      const response = HttpServerResponse.toWeb(yield* restarted.pipe(first()));

      const session = response.headers
        .getSetCookie()
        .find((value) => value.startsWith(sessions.cookie))
        ?.split(";")[0];

      assert(session);
      yield* TestClock.adjust("1 minute");
      assert.match((yield* restarted.pipe(pending())).headers.location, /failure=Expired/);
      assert.equal(
        (yield* restarted.pipe(first(session, false))).headers.location,
        "/login?failure=OtherBrowser",
      );
      const next = yield* start;
      assert.equal((yield* restarted.pipe(next())).headers.location, "/");
      assert.equal((yield* sql`select 1 from oidc_callbacks`).length, 1);
    });

    return TestClock.withLive(Layer.build(services)).pipe(
      Effect.flatMap((context) => Effect.provideContext(run, context)),
    );
  }),
);

test(
  "a return path too long even without its query falls back to the dashboard",
  liveEffect(() =>
    Effect.gen(function* () {
      const { handler } = yield* providerSignIn({ email_verified: true });

      const started = yield* handler.pipe(
        startProviderSignInTo("/" + "x".repeat(5000) + "?view=mine"),
      );

      assert((HttpServerResponse.toWeb(started).headers.get("set-cookie")?.length ?? 0) < 4096);
      const returned = yield* returnFromProvider(started);
      assert.equal((yield* handler.pipe(returned())).headers.location, "/");
    }).pipe(Effect.provide(services)),
  ),
);
