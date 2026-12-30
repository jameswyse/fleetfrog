import { createHash, randomBytes, randomUUID } from "node:crypto";

import { Effect, Logger, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import { ClientSignInReview, type ClientSignIn } from "@fleetfrog/protocol/dashboard/clientSignIn";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { recordedEntries } from "../activity/testAuditLog.ts";
import { traceReceiver } from "../testTraceReceiver.ts";
import { installation, installationWithMachine, openInstallation } from "./testInstallation.ts";

const callback = "https://client.example.test/callback";
const loopback = "http://127.0.0.1/callback";
const verifier = randomBytes(32).toString("base64url");
const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

const request = Effect.fnUntraced(function* (url: string, init: RequestInit = {}) {
  const response = yield* Effect.promise((signal) =>
    fetch(url, { redirect: "manual", signal, ...init }),
  );

  const text = yield* Effect.promise(() => response.text());

  return {
    status: response.status,
    headers: response.headers,
    text,
    body: response.headers.get("content-type")?.startsWith("application/json")
      ? yield* Schema.decodeEffect(Schema.fromJsonString(Schema.JsonObject))(text)
      : {},
  };
});

const text = Schema.decodeUnknownSync(Schema.NonEmptyString);

const Approval = Schema.Struct({ redirect: Schema.String });

interface Choices {
  readonly access?: ClientGrant["access"];
  readonly historyRead?: boolean;
  readonly settingsWrite?: boolean;
  readonly fleetActions?: boolean;
}

const setupWith = Effect.fnUntraced(function* (hub: Effect.Success<typeof installation>) {
  const { url, rpc } = hub;
  const cookie = yield* hub.signIn("owner");

  const register = (body: unknown) =>
    request(`${url}/oauth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  const form = (path: string, fields: Record<string, string>) =>
    request(url + path, { method: "POST", body: new URLSearchParams(fields) });

  const authorization = Effect.fnUntraced(function* (
    redirect: string = callback,
    changes: Record<string, string> = {},
  ) {
    const { body } = yield* register({
      client_name: "Notebook",
      redirect_uris: [redirect],
      grant_types: ["authorization_code", "refresh_token"],
    });

    return {
      response_type: "code",
      client_id: text(body.client_id),
      redirect_uri: redirect,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: "a state",
      resource: url + mcpPath,
      ...changes,
    };
  });

  const review = Effect.fnUntraced(function* (input: ClientSignIn) {
    const { value } = yield* rpc(cookie, { _tag: "ReviewSignIn", ...input });

    return yield* Schema.decodeUnknownEffect(ClientSignInReview)(value);
  });

  const approve = (input: ClientSignIn, choices: Choices = {}, owner: string = cookie) =>
    rpc(owner, {
      _tag: "ApproveSignIn",
      request: input,
      access: "read",
      historyRead: false,
      ...choices,
    });

  const approved = Effect.fnUntraced(function* (choices: Choices = {}, owner: string = cookie) {
    const input = yield* authorization();
    const { value } = yield* approve(input, choices, owner);
    const { redirect } = yield* Schema.decodeUnknownEffect(Approval)(value);

    return {
      redirect: new URL(redirect),
      exchange: {
        grant_type: "authorization_code",
        code: new URL(redirect).searchParams.get("code") ?? "",
        client_id: input.client_id,
        redirect_uri: input.redirect_uri,
        code_verifier: verifier,
        resource: input.resource,
      },
    };
  });

  const redeem = (exchange: Record<string, string>) => form("/oauth/token", exchange);

  const connected = Effect.fnUntraced(function* (choices: Choices = {}, owner: string = cookie) {
    const { exchange } = yield* approved(choices, owner);
    const { status, body } = yield* redeem(exchange);
    assert.equal(status, 200);

    return { exchange, token: text(body.access_token) };
  });

  const useMcp = (token: string, headers: Record<string, string> = {}) =>
    request(url + mcpPath, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-11-25",
        ...headers,
      },
      body: JSON.stringify(
        headers["mcp-session-id"]
          ? listTools
          : {
              ...listTools,
              method: "initialize",
              params: {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "test", version: "1" },
              },
            },
      ),
    });

  const grants = Effect.gen(function* () {
    const { value } = yield* rpc(cookie, { _tag: "ListGrants" });

    return yield* Schema.decodeUnknownEffect(Schema.Array(ClientGrant))(value);
  });

  return {
    ...hub,
    cookie,
    register,
    form,
    authorization,
    review,
    approve,
    approved,
    redeem,
    connected,
    useMcp,
    grants,
  };
});

const setup = installation.pipe(Effect.flatMap(setupWith));

test(
  "a refused MCP request leads a client to sign-in at the address it used",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url } = yield* setup;

      for (const [headers, origin] of [
        [{}, url],
        [{ "x-forwarded-proto": "https" }, url.replace("http:", "https:")],
      ] as const) {
        const refused = yield* request(url + mcpPath, { method: "POST", headers });
        assert.equal(refused.status, 401);

        const metadata = `${origin}/.well-known/oauth-protected-resource/mcp`;
        assert.equal(
          refused.headers.get("www-authenticate"),
          `Bearer resource_metadata="${metadata}"`,
        );

        const resource = yield* request(url + new URL(metadata).pathname, { headers });
        assert.match(resource.body, {
          resource: `${origin}/mcp`,
          authorization_servers: [origin],
        });

        const server = yield* request(`${url}/.well-known/oauth-authorization-server`, { headers });
        assert.match(server.body, {
          issuer: origin,
          authorization_endpoint: `${origin}/oauth/authorize`,
          client_id_metadata_document_supported: true,
          registration_endpoint: `${origin}/oauth/register`,
          token_endpoint: `${origin}/oauth/token`,
          revocation_endpoint: `${origin}/oauth/revoke`,
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none"],
          grant_types_supported: ["authorization_code", "refresh_token"],
        });
      }
    }),
  ),
);

test(
  "registration accepts only redirects that reach a secure site or this device",
  liveEffect(() =>
    Effect.gen(function* () {
      const { register, database } = yield* setup;

      for (const uri of [callback, loopback, "http://localhost:4000/a", "http://[::1]:4000/a"]) {
        const { status, body } = yield* register({ redirect_uris: [uri] });
        assert.equal(status, 201);
        assert.match(body, { redirect_uris: [uri], token_endpoint_auth_method: "none" });
      }

      for (const uri of [
        "http://client.example.test/callback",
        "http://localhost.example.test/callback",
        "http://127.0.0.1@client.example.test/callback",
        "https://name:password@client.example.test/callback",
        `${callback}#fragment`,
        "javascript:alert(1)",
        "data:text/html,hello",
        "notebook://callback",
        "/callback",
        `${callback}?${"a".repeat(2048)}`,
      ]) {
        const { status, body } = yield* register({ redirect_uris: [callback, uri] });
        assert.equal(status, 400, uri);
        assert.deepEqual(body, { error: "invalid_client_metadata" });
      }

      assert.equal((yield* register({ redirect_uris: [] })).status, 400);
      assert.equal(
        (yield* register({ redirect_uris: Array.from({ length: 21 }, () => callback) })).status,
        400,
      );

      const stored = yield* SqlClient.SqlClient.use(
        (sql) => sql`select code_hash from client_sign_ins union all select id from project_grants`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(stored, []);
    }),
  ),
);

test(
  "the approval page shows a client's cleaned name and where its answer goes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { register, authorization, review } = yield* setup;

      const shown = Effect.fnUntraced(function* (
        client_name: string | undefined,
        uri: string = callback,
      ) {
        const { body } = yield* register({ client_name, redirect_uris: [uri] });

        return yield* review(yield* authorization(uri, { client_id: text(body.client_id) }));
      });

      const refusal = new URL(callback);
      refusal.search = new URLSearchParams({
        error: "access_denied",
        state: "a state",
        iss: (yield* authorization()).resource.replace("/mcp", ""),
      }).toString();

      assert.deepEqual(yield* shown("Notebook"), {
        _tag: "Ready",
        name: "Notebook",
        destination: { _tag: "Site", host: "client.example.test" },
        refusal: refusal.href,
      });
      assert.match(yield* shown("Note\u202Ebook\u200B\n"), { name: "Notebook" });
      assert.match(yield* shown("\u200B \u3164\uFE0F"), { name: "client.example.test" });
      assert.match(yield* shown(undefined), { name: "client.example.test" });
      assert.match(yield* shown("a".repeat(500)), { name: "a".repeat(100) });
      assert.match(yield* shown("Notebook", "http://localhost:4000/a"), {
        destination: { _tag: "ThisDevice", host: "localhost:4000" },
      });
    }),
  ),
);

test(
  "a request that isn't exactly what the client registered can't be approved",
  liveEffect(() =>
    Effect.gen(function* () {
      const { authorization, review, approve } = yield* setup;
      const valid = yield* authorization();
      const local = yield* authorization(loopback);
      const { code_challenge: _, ...unprotected } = valid;
      const { resource: __, ...unaddressed } = valid;

      assert.match(yield* review({ ...local, redirect_uri: "http://127.0.0.1:51234/callback" }), {
        _tag: "Ready",
        destination: { _tag: "ThisDevice", host: "127.0.0.1:51234" },
      });

      const forged = Buffer.from(
        JSON.stringify({ client_name: "Notebook", redirect_uris: ["javascript:alert(1)"] }),
      ).toString("base64url");

      for (const input of [
        {},
        unprotected,
        unaddressed,
        { ...valid, client_id: "unknown" },
        { ...valid, client_id: forged, redirect_uri: "javascript:alert(1)" },
        { ...valid, redirect_uri: "https://attacker.example/callback" },
        { ...valid, redirect_uri: `${callback}/other` },
        { ...valid, redirect_uri: `${callback}?next=other` },
        { ...valid, redirect_uri: "https://client.example.test:8443/callback" },
        { ...local, redirect_uri: "http://localhost:51234/callback" },
        { ...local, redirect_uri: "http://127.0.0.1:51234/other" },
        { ...valid, code_challenge_method: "plain" },
        { ...valid, code_challenge: "short" },
        { ...valid, response_type: "token" },
      ]) {
        assert.deepEqual(yield* review(input), { _tag: "Invalid" });
        assert.equal((yield* approve(input)).outcome, "Denied");
      }

      const elsewhere = { ...valid, resource: "https://other.example.test/mcp" };
      assert.deepEqual(yield* review(elsewhere), { _tag: "OtherAddress", address: valid.resource });
      assert.equal((yield* approve(elsewhere)).outcome, "Denied");
    }),
  ),
);

test(
  "an approved client gets the chosen access and is listed until someone revokes it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { url, approved, redeem, useMcp, grants, rpc, cookie } = yield* setup;

      for (const choices of [
        { access: "read", historyRead: false },
        { access: "edit", historyRead: true },
        { access: "read", historyRead: false, settingsWrite: true },
        { access: "read", historyRead: false, fleetActions: true },
      ] as const) {
        const { redirect, exchange } = yield* approved(choices);
        assert.equal(redirect.origin + redirect.pathname, callback);
        assert.equal(redirect.searchParams.get("state"), "a state");
        assert.equal(redirect.searchParams.get("iss"), url);
        assert.deepEqual(yield* grants, []);

        const issued = yield* redeem(exchange);
        assert.equal(issued.status, 200);
        assert.equal(issued.headers.get("cache-control"), "no-store");
        assert.equal(issued.body.token_type, "Bearer");
        const token = text(issued.body.access_token);
        assert.equal((yield* useMcp(token)).status, 200);

        const [grant, ...others] = yield* grants;
        assert(grant);
        assert.deepEqual(others, []);
        assert.match(grant, {
          ...choices,
          label: "Notebook",
          projects: "all",
          signedIn: { through: "client.example.test" },
        });

        const revoke = { _tag: "Revoke", id: grant.id, revision: grant.revision };
        assert.equal((yield* rpc(cookie, revoke)).outcome, "Success");
        const refused = yield* useMcp(token);
        assert.equal(refused.status, 401);
        assert.contains(refused.headers.get("www-authenticate") ?? "", 'error="invalid_token"');
      }
    }),
  ),
);

test(
  "a browser sign-in rotates short-lived tokens once across concurrent retries and Settings revokes both",
  liveEffect(() =>
    Effect.gen(function* () {
      const { approved, redeem, useMcp, grants, rpc, cookie } = yield* setup;
      const { exchange } = yield* approved();
      const { body } = yield* redeem(exchange);
      assert.equal(body.expires_in, 900);
      const initial = text(body.access_token);
      const refresh = text(body.refresh_token);

      const renew = (token: string) =>
        redeem({
          grant_type: "refresh_token",
          client_id: exchange.client_id,
          resource: exchange.resource,
          refresh_token: token,
        });

      const session = (yield* useMcp(initial)).headers.get("mcp-session-id");
      assert(session);

      const [first, retry] = yield* Effect.all([renew(refresh), renew(refresh)], {
        concurrency: "unbounded",
      });

      assert.equal(first.status, 200);
      assert.equal(retry.status, 200);
      const access = text(first.body.access_token);
      const next = text(first.body.refresh_token);
      assert(access !== initial && next !== refresh);
      assert(retry.body.refresh_token === next && retry.body.access_token === access);
      assert.equal((yield* useMcp(initial)).status, 200);
      assert.equal((yield* useMcp(access)).status, 200);
      assert.equal((yield* useMcp(next)).status, 401);
      assert.contains((yield* useMcp(access, { "mcp-session-id": session })).text, "sessions-list");

      const [grant] = yield* grants;
      assert(grant);
      assert.equal(
        (yield* rpc(cookie, { _tag: "Revoke", id: grant.id, revision: grant.revision })).outcome,
        "Success",
      );
      assert.equal((yield* useMcp(initial)).status, 401);
      assert.equal((yield* useMcp(access)).status, 401);
      assert.equal((yield* renew(next)).body.error, "invalid_grant");
    }),
  ),
);

test(
  "access expires separately from refresh and only the original client and resource can renew",
  liveEffect(() =>
    Effect.gen(function* () {
      const { approved, redeem, useMcp, database, form } = yield* setup;
      const { exchange } = yield* approved();
      const { body } = yield* redeem(exchange);
      const access = text(body.access_token);
      const refresh = { grant_type: "refresh_token", refresh_token: text(body.refresh_token) };
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update oauth_tokens set issued_at=now() - interval '16 minutes'`,
      ).pipe(Effect.provide(database));
      assert.equal((yield* useMcp(access)).status, 401);

      for (const [changes, error] of [
        [{ client_id: "wrong" }, "invalid_grant"],
        [{ resource: "https://other.example.test/mcp" }, "invalid_target"],
      ] as const) {
        assert.equal((yield* redeem({ ...refresh, ...changes })).body.error, error);
      }

      yield* form("/oauth/revoke", { token: access });
      const renewed = yield* redeem({ ...refresh, scope: "offline_access" });
      assert.equal(renewed.status, 200);
      const next = text(renewed.body.access_token);
      assert.equal((yield* useMcp(next)).status, 200);
      yield* form("/oauth/revoke", { token: text(renewed.body.refresh_token) });
      assert.equal((yield* useMcp(next)).status, 401);
    }),
  ),
);

test(
  "a lost reply can be recovered until the replacement is used and idle clients can sign out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { approved, redeem, useMcp, database, grants, form } = yield* setup;

      const issue = Effect.gen(function* () {
        const { exchange } = yield* approved();
        const { body } = yield* redeem(exchange);

        return { grant_type: "refresh_token", refresh_token: text(body.refresh_token) };
      });

      const refresh = yield* issue;
      const { body } = yield* redeem(refresh);
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update oauth_tokens set rotated_at=now() - interval '2 minutes' where rotated_at is not null`,
      ).pipe(Effect.provide(database));
      const recovered = yield* redeem(refresh);
      assert.equal(recovered.status, 200);
      assert(recovered.body.refresh_token === body.refresh_token);
      assert(recovered.body.access_token === body.access_token);
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update oauth_tokens set issued_at=now() - interval '1 hour'`,
      ).pipe(Effect.provide(database));
      const resumed = yield* redeem(refresh);
      assert.equal(resumed.status, 200);
      assert(resumed.body.refresh_token === body.refresh_token);
      assert(resumed.body.access_token !== body.access_token);
      assert((yield* redeem(refresh)).body.access_token === resumed.body.access_token);
      assert.equal((yield* useMcp(text(body.access_token))).status, 401);
      assert.equal((yield* useMcp(text(resumed.body.access_token))).status, 200);
      const concurrent = yield* redeem(refresh);
      assert.equal(concurrent.status, 200);
      assert(concurrent.body.refresh_token === resumed.body.refresh_token);
      yield* SqlClient.SqlClient.use(
        (sql) =>
          sql`update oauth_tokens set confirmed_at=now() - interval '2 minutes' where confirmed_at is not null`,
      ).pipe(Effect.provide(database));
      assert.equal((yield* redeem(refresh)).body.error, "invalid_grant");
      assert.equal((yield* useMcp(text(resumed.body.access_token))).status, 401);
      assert.deepEqual(yield* grants, []);
      const idle = yield* issue;
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update oauth_tokens set issued_at=now() - interval '91 days'`,
      ).pipe(Effect.provide(database));
      assert.equal((yield* redeem(idle)).body.error, "invalid_grant");
      yield* form("/oauth/revoke", { token: idle.refresh_token });
      assert.deepEqual(yield* grants, []);
    }),
  ),
);

test(
  "a code works once, soon, and only for the client that asked for it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { approved, redeem, useMcp, grants, database } = yield* setup;
      const { exchange } = yield* approved();
      const { code_verifier: _, ...unproven } = exchange;

      for (const [changed, error] of [
        [{ ...exchange, code: "wrong" }, "invalid_grant"],
        [{ ...exchange, code_verifier: "a".repeat(43) }, "invalid_grant"],
        [{ ...exchange, client_id: "wrong" }, "invalid_grant"],
        [{ ...exchange, redirect_uri: `${callback}/other` }, "invalid_grant"],
        [{ ...exchange, resource: "https://other.example.test/mcp" }, "invalid_target"],
        [unproven, "invalid_request"],
        [{ ...exchange, grant_type: "refresh_token" }, "invalid_request"],
      ] as const) {
        const refused = yield* redeem(changed);
        assert.equal(refused.status, 400);
        assert.deepEqual(refused.body, { error });
      }

      const attempts = yield* Effect.all([redeem(exchange), redeem(exchange)], {
        concurrency: "unbounded",
      });

      const [issued, ...repeated] = attempts.filter(({ status }) => status === 200);
      assert(issued);
      assert.deepEqual(repeated, []);
      assert.equal((yield* useMcp(text(issued.body.access_token))).status, 401);
      assert.deepEqual(yield* grants, []);

      const late = yield* approved();
      yield* SqlClient.SqlClient.use(
        (sql) => sql`update client_sign_ins set expires_at=now() - interval '1 second'`,
      ).pipe(Effect.provide(database));
      assert.deepEqual((yield* redeem(late.exchange)).body, { error: "invalid_grant" });
    }),
  ),
);

test(
  "someone who sees a used code can't disconnect the client without its verifier",
  liveEffect(() =>
    Effect.gen(function* () {
      const { connected, redeem, useMcp } = yield* setup;
      const { exchange, token } = yield* connected();
      yield* redeem({ ...exchange, code_verifier: "a".repeat(43) });
      assert.equal((yield* useMcp(token)).status, 200);
      yield* redeem(exchange);
      assert.equal((yield* useMcp(token)).status, 401);
    }),
  ),
);

test(
  "a signed-in client's token works only on MCP at the address that issued it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { connected, useMcp, rpc, grant, cookie, url } = yield* setup;
      const { token } = yield* connected({ access: "edit", historyRead: true });
      const { env } = yield* grant(cookie, "edit");
      const copied = env.FLEETFROG_TOKEN;
      const elsewhere = { "x-forwarded-proto": "https" };

      assert.equal((yield* useMcp(token)).status, 200);
      assert.equal((yield* useMcp(token, elsewhere)).status, 401);
      assert.equal((yield* useMcp(copied)).status, 200);
      assert.equal((yield* useMcp(copied, elsewhere)).status, 200);

      const read = { _tag: "ReadProjects" };
      assert.equal((yield* rpc("", read, undefined, `Bearer ${token}`)).outcome, "Denied");
      assert.equal((yield* rpc("", read, undefined, `Bearer ${copied}`)).outcome, "Success");

      const openFile = (bearer: string) =>
        request(`${url}/library-files/${randomUUID()}/1/report.md`, {
          headers: { authorization: `Bearer ${bearer}` },
        });

      assert.equal((yield* openFile(token)).status, 401);
      assert.equal((yield* openFile(copied)).status, 404);
    }),
  ),
);

test(
  "only a signed-in person can approve a client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { authorization, rpc, grant, cookie } = yield* setup;
      const input = yield* authorization();
      const { env } = yield* grant(cookie, "edit");
      const bearer = `Bearer ${env.FLEETFROG_TOKEN}`;
      const approval = { _tag: "ApproveSignIn", request: input, access: "edit", historyRead: true };

      for (const [session, authorizationHeader] of [
        ["", undefined],
        ["", bearer],
        [cookie, bearer],
      ] as const) {
        for (const message of [approval, { _tag: "ReviewSignIn", ...input }]) {
          assert.equal(
            (yield* rpc(session, message, undefined, authorizationHeader)).outcome,
            "Denied",
          );
        }
      }
    }),
  ),
);

test(
  "nobody can approve a client on an open hub",
  liveEffect(() =>
    Effect.gen(function* () {
      const { authorization, approve } = yield* openInstallation.pipe(Effect.flatMap(setupWith));
      const input = yield* authorization();
      assert.equal((yield* approve(input)).outcome, "Denied");
      assert.equal((yield* approve(input, {}, "")).outcome, "Denied");
    }),
  ),
);

test(
  "a client can end its own sign-in but not a copied token",
  liveEffect(() =>
    Effect.gen(function* () {
      const { connected, form, useMcp, grant, cookie } = yield* setup;
      const first = yield* connected();
      const second = yield* connected();
      const { env } = yield* grant(cookie, "read");
      const copied = env.FLEETFROG_TOKEN;

      for (const token of [first.token, copied, "unknown"]) {
        assert.equal((yield* form("/oauth/revoke", { token })).status, 200);
      }

      assert.equal((yield* useMcp(first.token)).status, 401);
      assert.equal((yield* useMcp(second.token)).status, 200);
      assert.equal((yield* useMcp(copied)).status, 200);
    }),
  ),
);

test(
  "each way a client's sign-in starts and ends is recorded once, without its code or token",
  liveEffect(() =>
    Effect.gen(function* () {
      const { connected, redeem, form, setSessionAccess, grants, cookie, sql } = yield* setup;
      const reused = yield* connected();
      yield* redeem(reused.exchange);
      yield* redeem(reused.exchange);

      const ended = yield* connected();
      yield* form("/oauth/revoke", { token: ended.token });
      yield* form("/oauth/revoke", { token: ended.token });

      const kept = yield* connected({ access: "read", historyRead: true });
      const [grant] = yield* grants;
      assert(grant);
      yield* setSessionAccess(cookie, grant.id, false);
      yield* setSessionAccess(cookie, grant.id, false);

      const entries = yield* recordedEntries(sql);
      assert.deepEqual(
        entries.map(({ event, by }) => [event, by?.viaClient ?? false]),
        [
          [{ _tag: "ClientConnected", through: "SignIn" }, false],
          [{ _tag: "ClientRevoked", reason: "CodeReused" }, false],
          [{ _tag: "ClientConnected", through: "SignIn" }, false],
          [{ _tag: "ClientRevoked", reason: "SignedOut" }, true],
          [{ _tag: "ClientConnected", through: "SignIn" }, false],
          [{ _tag: "ClientChanged" }, false],
        ],
      );
      assert.deepEqual(entries.at(-1)?.detail, { name: "Notebook", sessionAccess: false });

      for (const { exchange, token } of [reused, ended, kept]) {
        assert.notContains(JSON.stringify(entries), exchange.code);
        assert.notContains(JSON.stringify(entries), token);
      }
    }),
  ),
);

test(
  "deleting an account ends its clients and any unused code",
  liveEffect(() =>
    Effect.gen(function* () {
      const { signIn, connected, approved, redeem, useMcp, users } = yield* setup;
      const leaver = yield* signIn("leaver");
      const { token } = yield* connected({}, leaver);
      const { exchange } = yield* approved({}, leaver);
      const account = yield* users.findByEmail(Email.make("leaver@example.test"));
      assert(Option.isSome(account));
      yield* users.remove(account.value.id, Effect.void);

      assert.equal((yield* useMcp(token)).status, 401);
      assert.deepEqual((yield* redeem(exchange)).body, { error: "invalid_grant" });
    }),
  ),
);

test(
  "sign-in keeps codes and tokens out of the database, logs and traces",
  liveEffect(() => {
    const logs: string[] = [];
    const logger = Logger.layer([Logger.map(Logger.formatJson, (entry) => logs.push(entry))]);

    return Effect.gen(function* () {
      const { tracing, bodies } = yield* traceReceiver;

      const secrets = yield* Effect.gen(function* () {
        const { connected, approved, redeem, database } = yield* setup;
        const { exchange, token } = yield* connected();

        const stored = yield* SqlClient.SqlClient.use(
          (sql) => sql`select to_json(client_sign_ins)::text as row from client_sign_ins
            union all select to_json(project_grants)::text from project_grants`,
        ).pipe(Effect.provide(database));

        assert.equal(stored.length, 2);

        for (const secret of [exchange.code, token]) {
          assert.notContains(JSON.stringify(stored), secret);
        }

        const unused = yield* approved();
        yield* SqlClient.SqlClient.use(
          (sql) => sql`alter table client_sign_ins rename to offline_sign_ins`,
        ).pipe(Effect.provide(database));
        const failed = yield* redeem(unused.exchange);
        assert.equal(failed.status, 503);
        assert.notContains(failed.text, "client_sign_ins");

        return [exchange.code, unused.exchange.code, token, verifier];
      }).pipe(Effect.scoped, Effect.provide(tracing));

      assert.contains(logs.join(""), "SqlError");

      for (const secret of secrets) {
        assert.notContains(logs.join(""), secret);
        assert.notContains(bodies.join(""), secret);
      }
    }).pipe(Effect.provide(logger));
  }),
);

test(
  "the owner's pages hear when a client signs in, is used and signs out",
  liveEffect(() =>
    Effect.gen(function* () {
      const { cookie, openPage, connected, form, useMcp } = yield* setup;
      const { token } = yield* connected();
      const page = yield* openPage(cookie);

      yield* page.hears("clients", connected());
      yield* page.hears("clients", useMcp(token));
      yield* page.hears("clients", form("/oauth/revoke", { token }));
    }),
  ),
);

test(
  "the CLI can report a paired machine without changing the approved name",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { approved, redeem, grants, database } = yield* setupWith(hub);
      const { exchange } = yield* approved();
      const challenge = createHash("sha256").update(verifier).digest("base64url");

      const hint = createHash("sha256")
        .update(challenge + hub.machineId)
        .digest("base64");

      assert.equal((yield* redeem({ ...exchange, fleetfrog_machine_hint: hint })).status, 200);
      assert.match(yield* grants, [{ label: "Notebook" }]);

      const rows = yield* SqlClient.SqlClient.use(
        (sql) => sql`select cli_machine from project_grants`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(rows, [{ cli_machine: hub.machineId }]);

      const other = yield* approved();

      const unknown = createHash("sha256")
        .update(challenge + randomUUID())
        .digest("base64");

      assert.equal(
        (yield* redeem({ ...other.exchange, fleetfrog_machine_hint: unknown })).status,
        200,
      );

      const unmatched = yield* SqlClient.SqlClient.use(
        (sql) => sql`select cli_machine from project_grants where cli_machine is null`,
      ).pipe(Effect.provide(database));

      assert.deepEqual(unmatched, [{ cli_machine: null }]);
    }),
  ),
);

test(
  "renewal fills in a missing CLI machine once, for this sign-in and owner only",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* installationWithMachine;
      const { approved, redeem, grants, connected, signIn, database } = yield* setupWith(hub);
      const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(database));
      const { exchange } = yield* approved({ access: "edit" });
      const { body } = yield* redeem(exchange);
      const [client] = yield* grants;
      assert(client);
      yield* connected({}, yield* signIn("other"));
      const other = randomUUID();
      yield* sql`update machines set custom_name='Workshop',
        info_json=jsonb_set(info_json::jsonb,'{hostname}','"desktop.example.test"')::text`;
      yield* sql`insert into machines(id,token_hash,info_json,discovery_roots_json,paired_at)
        values(${other},${other},'{"hostname":"another.local"}','[]',now())`;
      yield* sql`insert into projects(owner,project_id,saved)
        select owner,'plans','{}' from project_grants`;
      yield* sql`insert into library_items(owner,title,last_version)
        select owner,id,1 from project_grants`;
      yield* sql`insert into library_versions(save_id,item_id,number,expected,request,kind,lead,saved_at,saved_by)
        select gen_random_uuid(),id,1,0,'','document',0,now(),${client.id} from library_items`;
      yield* sql`insert into library_archives(item_id,archived_by,reported_origin)
        select id,${client.id},'{"app":"Codex","machine":null}' from library_items`;
      yield* sql`insert into project_records(owner,project_id,command_id,series,recorded_by,kind,title,recorded_at,reported_origin)
        select owner,'plans',gen_random_uuid(),gen_random_uuid(),${client.id},'decision',v.title,v.at,v.origin
        from project_grants cross join (values
          ('saved',clock_timestamp(),null::jsonb),
          ('earlier',now()-interval '1 day',null),
          ('known',clock_timestamp(),jsonb_build_object('app','Executor','machine',${other}::text))
        ) v(title,at,origin)`;

      const renew = (token: string, machine: string) => {
        const challenge = createHash("sha256").update(token).digest("base64url");

        return redeem({
          grant_type: "refresh_token",
          refresh_token: token,
          fleetfrog_machine_hint: createHash("sha256")
            .update(challenge + machine)
            .digest("base64"),
        });
      };

      const unknown = yield* renew(text(body.refresh_token), randomUUID());
      assert.equal(unknown.status, 200);
      const machines = sql`select id,cli_machine from project_grants where cli_machine is not null`;
      assert.deepEqual(yield* machines, []);

      const refresh = text(unknown.body.refresh_token);
      const first = yield* redeem({ grant_type: "refresh_token", refresh_token: refresh });
      assert.equal(first.status, 200);
      assert.deepEqual(yield* machines, []);

      const retry = yield* renew(refresh, hub.machineId);
      assert.equal(retry.status, 200);
      assert(retry.body.refresh_token === first.body.refresh_token);
      assert.deepEqual(yield* machines, [{ id: client.id, cli_machine: hub.machineId }]);

      const saves = sql`select v.reported_origin as version,a.reported_origin as archive
        from library_items i join library_versions v on i.id=v.item_id
        join library_archives a on i.id=a.item_id order by (i.title=${client.id}) desc`;

      const records = sql`select title,reported_origin from project_records
        where reported_origin is not null order by title`;

      const origin = { app: "FleetFrog CLI", machine: hub.machineId };
      const known = { title: "known", reported_origin: { app: "Executor", machine: other } };

      const expected = [
        { version: origin, archive: { app: "Codex", machine: hub.machineId } },
        { version: null, archive: { app: "Codex", machine: null } },
      ];

      assert.deepEqual(yield* saves, expected);
      assert.deepEqual(yield* records, [known, known, { title: "saved", reported_origin: origin }]);

      yield* sql`insert into project_records(owner,project_id,command_id,series,recorded_by,kind,title)
        select owner,'plans',gen_random_uuid(),gen_random_uuid(),${client.id},'decision','Unattributed'
        from project_grants where id=${client.id}`;
      const moved = yield* renew(text(first.body.refresh_token), other);
      assert.equal(moved.status, 200);
      assert.deepEqual(yield* machines, [{ id: client.id, cli_machine: other }]);
      assert.deepEqual(yield* saves, expected);
      assert.deepEqual(yield* records, [known, known, { title: "saved", reported_origin: origin }]);
    }),
  ),
);
