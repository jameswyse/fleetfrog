import { createHash, randomUUID } from "node:crypto";

import { DateTime, Effect, Redacted, Stream, type Schema } from "effect";
import { assert, test } from "ubqtest";

import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { startIdentityProvider } from "../../../../tools/e2e/oidc.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const owner = yield* hub.signIn("owner");
  const grant = yield* hub.grant(owner, "read");

  const access = {
    projects: "all",
    historyRead: false,
    settingsWrite: true,
    label: "Workshop",
    fleetActions: false,
  };

  const allow = { _tag: "Update", id: grant.id, revision: 1, ...access };
  assert.equal((yield* hub.rpc(owner, allow)).outcome, "Success");
  const page = approvalPage(hub, owner);

  const read = (area: string) =>
    grant.client("Actions", { area, ...(area === "machines" && { target: hub.machineId }) });

  const ask = Effect.fnUntraced(function* (area: string, action: string, input: Schema.JsonObject) {
    const { revision } = yield* read(area);
    assert(revision);
    const reply = yield* grant.client("Act", { revision, action, input });
    const { requestId: id } = yield* receiptOf(reply);
    const shown = waiting(yield* page.show(id));
    assert.equal(shown.problem, null);

    return { id, revision: shown.revision, shown };
  });

  const approve = (input: Parameters<typeof hub.dashboard.Approve>[0]) =>
    hub.dashboard.Approve(input, { headers: { cookie: owner } });

  const run = Effect.fnUntraced(function* (area: string, action: string, input: Schema.JsonObject) {
    const { revision } = yield* read(area);
    assert(revision);

    return yield* grant.client("Act", { revision, action, input });
  });

  return { hub, owner, grant, read, ask, run, approve, page, allow };
});

const identity = { displayName: "Ivy", email: "ivy@example.test" };
test(
  "only an admin can propose user changes and the approval page takes the password",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, ask, run, approve, page, read } = yield* setup;
      const create = { ...identity, setPassword: true, storageAllowanceBytes: 1234 };
      const credential = Redacted.make("orchard-account-passphrase");

      for (const extra of [{ role: "admin" }, { password: "unsafe" }]) {
        assert.equal(
          (yield* Effect.flip(run("users", "CreateUser", { ...create, ...extra })))._tag,
          "InvalidAction",
        );
      }

      const { id, revision } = yield* ask("users", "CreateUser", create);
      assert.equal((yield* Effect.flip(approve({ id, revision })))._tag, "SettingRejected");
      const other = yield* hub.signIn("other");
      assert.equal((yield* approvalPage(hub, other).show(id))._tag, "Missing");
      assert.equal((yield* approve({ id, revision, credential }))._tag, "Finished");
      const user = (yield* hub.users.records).find((u) => u.email === identity.email);
      assert(user?.passwordHash);
      assert.equal(user.role, "user");
      assert.equal(user.storageAllowanceBytes, 1234);

      const visible = JSON.stringify([
        yield* read("users"),
        yield* hub.sql`select * from approval_requests`,
        yield* hub.sql`select row_to_json(e)::text from hub_events e`,
      ]);

      assert(!visible.includes(user.passwordHash));
      assert(!visible.includes(Redacted.value(credential)));
      const userId = user.id;

      const removeLimit = yield* ask("users", "UpdateUser", {
        userId,
        email: identity.email,
        storageAllowanceBytes: null,
      });

      assert.equal((yield* hub.users.find(userId)).storageAllowanceBytes, 1234);
      assert.equal((yield* page.approve(removeLimit.id, removeLimit.revision))._tag, "Finished");
      assert.equal((yield* hub.users.find(userId)).storageAllowanceBytes, null);

      const waitingEdit = yield* ask("users", "UpdateUser", {
        userId,
        ...identity,
        storageAllowanceBytes: 0,
      });

      yield* hub.dashboard.UpdateUser(
        {
          userId,
          ...identity,
          email: Email.make(identity.email),
          role: "user",
          storageAllowanceBytes: 2000,
        },
        { headers: { cookie: owner } },
      );
      assert.equal((yield* page.approve(waitingEdit.id, waitingEdit.revision))._tag, "Waiting");
      assert.equal((yield* hub.users.find(userId)).storageAllowanceBytes, 2000);
      const reset = yield* ask("users", "SetUserPassword", { userId, resetPassword: true });

      const edit = yield* ask("users", "UpdateUser", {
        userId,
        ...identity,
        displayName: "Ivy Green",
      });

      assert.equal((yield* page.approve(edit.id, edit.revision))._tag, "Finished");
      assert.equal((yield* hub.users.find(userId)).storageAllowanceBytes, 2000);
      assert.equal(
        (yield* approve({ id: reset.id, revision: reset.revision, credential }))._tag,
        "Waiting",
      );
      assert.equal((yield* hub.users.find(userId)).passwordHash, user.passwordHash);
      const deletion = yield* ask("users", "DeleteUser", { userId, deleteUser: true });
      assert.equal((yield* page.approve(deletion.id, deletion.revision))._tag, "Finished");
      assert.equal((yield* Effect.flip(hub.users.find(userId)))._tag, "UserNotFound");
      assert.equal((yield* hub.users.records).length, 2);
    }),
  ),
);
test(
  "an admin cannot remove themselves, grant admin or turn off their last usable sign-in",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, run, ask, page, read } = yield* setup;
      const [admin] = yield* hub.users.records;
      assert(admin);

      for (const [action, input] of [
        ["DeleteUser", { deleteUser: true }],
        ["DemoteUser", { demote: true }],
        ["UpdateUser", { ...identity, role: "admin" }],
      ] as const) {
        assert.equal(
          (yield* Effect.flip(run("users", action, { userId: admin.id, ...input })))._tag,
          "InvalidAction",
        );
      }

      assert.equal(
        (yield* Effect.flip(run("sign-in", "DisableSignIn", { disable: "passwords" })))._tag,
        "InvalidAction",
      );
      const gravatar = yield* run("sign-in", "DisableGravatar", { disableGravatar: true });
      assert.equal(gravatar.applied, "DisableGravatar");
      const again = yield* ask("sign-in", "EnableGravatar", { enableGravatar: true });
      assert.equal((yield* page.approve(again.id, again.revision))._tag, "Finished");
      assert.match((yield* read("sign-in")).current, { gravatar: true });
    }),
  ),
);
test(
  "pairing gives only the deciding browser the endpoint and never returns the code",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, approve, page, run } = yield* setup;
      const code = "browser-only-code";
      const tokenHash = createHash("sha256").update(code).digest("hex");

      const missing = { purpose: "development", features: { repositories: true } };
      assert.equal(
        (yield* Effect.flip(run("pairing", "PairMachine", missing)))._tag,
        "InvalidAction",
      );

      const { id, revision } = yield* ask("pairing", "PairMachine", {
        purpose: "development",
        features: { sessions: true, repositories: true },
      });

      const other = yield* ask("pairing", "PairMachine", {
        purpose: "server",
        features: { sessions: true, repositories: true },
      });

      assert(id !== other.id);
      const first = yield* approve({ id, revision, tokenHash });
      assert(first._tag === "Finished" && first.pairing);
      const repeat = yield* approve({ id, revision, tokenHash });
      assert(repeat._tag === "Finished" && !repeat.pairing);

      const visible = JSON.stringify([
        first,
        repeat,
        yield* page.show(id),
        yield* hub.sql`select * from approval_requests`,
        yield* hub.sql`select row_to_json(e)::text from hub_events e`,
      ]);

      assert(!visible.includes(code));
      assert(!visible.includes(tokenHash));
      const [machine] = demoMachines;
      assert(machine);
      const info = machineInfo(machine, yield* DateTime.now, "1.0.0");
      const pair = { code, info, suggestedRoots: [] };
      const { machineId } = yield* hub.pairing.Pair(pair);
      assert.equal((yield* hub.machines.find(machineId)).purpose, "development");
      assert.equal((yield* Effect.flip(hub.pairing.Pair(pair)))._tag, "InvalidPairingCode");

      const reconnect = yield* ask("machines", "ReconnectMachine", {
        machineId: hub.machineId,
        reconnect: true,
      });

      const { findings } = reconnect.shown;
      assert(
        findings?._tag === "ChangeSettings" &&
          findings.host?.name.includes("(" + hub.machineId.slice(0, 4)),
      );
      const again = randomUUID();

      const approved = yield* approve({
        id: reconnect.id,
        revision: reconnect.revision,
        tokenHash: createHash("sha256").update(again).digest("hex"),
      });

      assert(approved._tag === "Finished" && approved.pairing);
      assert.equal((yield* hub.pairing.Pair({ ...pair, code: again })).machineId, hub.machineId);
    }),
  ),
);
test(
  "a settings client cannot use the dashboard's All on action to bypass approval",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, run } = yield* setup;
      const { machineId, agents, machines, dashboard } = hub;
      const admin = { headers: { cookie: owner } };
      const all = { machineId, tool: "all", enabled: true } as const;

      yield* agents
        .connect({
          machineId,
          capabilities: {
            historyTools: ["codex"],
            allowedTiers: ["sessions"],
            policyReadable: true,
            updatesItself: false,
          },
        })
        .pipe(Effect.asVoid);
      yield* dashboard.SetSessionCollection({ ...all, enabled: false }, admin);

      const denied = yield* Effect.flip(run("machines", "SetSessionCollection", all));
      assert.equal(denied._tag, "InvalidAction");
      assert((yield* machines.find(machineId)).sessionCollection.every(({ enabled }) => !enabled));

      yield* dashboard.SetSessionCollection(all, admin);
      const tools = (yield* machines.find(machineId)).sessionCollection;
      assert.deepEqual(
        tools.filter(({ enabled }) => enabled).map(({ tool }) => tool),
        ["codex"],
      );
    }),
  ),
);

test(
  "starting or stopping session collection needs approval, including per-tool changes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page } = yield* setup;
      const machineId = hub.machineId;
      const get = () => hub.machines.find(machineId);

      const claude = yield* ask("machines", "SetSessionCollection", {
        machineId,
        tool: "claude-code",
        enabled: false,
      });

      for (const enabled of [false, true]) {
        const request = yield* ask("machines", "SetSessionCollection", {
          machineId,
          tool: "codex",
          enabled,
        });

        assert(request.id !== claude.id);
        assert.equal(
          (yield* get()).sessionCollection.find((c) => c.tool === "codex")?.enabled,
          !enabled,
        );
        assert.equal((yield* page.approve(request.id, request.revision))._tag, "Finished");
        assert.equal(
          (yield* get()).sessionCollection.find((c) => c.tool === "codex")?.enabled,
          enabled,
        );

        const machine = yield* ask("machines", "SetMachineSessions", {
          machineId,
          sessions: enabled,
        });

        assert.equal((yield* get()).features.sessions, !enabled);
        assert.equal((yield* page.approve(machine.id, machine.revision))._tag, "Finished");
        assert.equal((yield* get()).features.sessions, enabled);
      }
    }),
  ),
);

test(
  "session collection turned off while the agent doesn't support it stays off afterwards",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page } = yield* setup;
      const { machineId, machines } = hub;
      const { info } = yield* machines.find(machineId);
      yield* machines.setFeature({ machineId, feature: "sessions", enabled: true });
      yield* machines.recordConnection({ machineId, info: { ...info, supports: [] } });

      const request = yield* ask("machines", "SetMachineSessions", { machineId, sessions: false });
      assert.equal((yield* page.approve(request.id, request.revision))._tag, "Finished");

      yield* machines.recordConnection({ machineId, info });
      assert.equal((yield* machines.find(machineId)).features.sessions, false);
    }),
  ),
);

test(
  "the machine settings list the repositories permission only when the agent supports it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, read } = yield* setup;
      const { machineId, machines } = hub;
      const { info } = yield* machines.find(machineId);

      yield* machines.recordPermissions(machineId, {
        allowedTiers: ["git"],
        permissions: { repositories: true },
        policyReadable: true,
      });

      const current = read("machines").pipe(Effect.map((page) => page.current));
      assert.match(yield* current, { agent: { allowed: ["repositories", "git"] } });

      yield* machines.recordConnection({ machineId, info: { ...info, supports: ["sessions"] } });
      assert.match(yield* current, { agent: { allowed: ["git"] } });

      yield* machines.recordPermissions(machineId, {
        allowedTiers: ["git"],
        permissions: { "t3-projects": true, skills: true },
        policyReadable: true,
      });
      assert.match(yield* current, { agent: { allowed: ["git", "t3-projects", "skills"] } });
    }),
  ),
);

test(
  "approval rechecks the admin role, client access and sign-in options",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page, allow, owner } = yield* setup;
      yield* hub.auth.update((settings) => ({ ...settings, passwords: false }));
      const enable = yield* ask("sign-in", "EnablePasswords", { enablePasswords: true });
      const credential = Redacted.make("orchard-account-passphrase");
      yield* hub.dashboard.Approve(
        { id: enable.id, revision: enable.revision, credential },
        { headers: { cookie: owner } },
      );
      assert((yield* hub.auth.current).passwords);
      assert((yield* hub.users.records)[0]?.passwordHash);
      yield* hub.auth.update((settings) => ({ ...settings, provider: true }));
      const disable = yield* ask("sign-in", "DisableSignIn", { disable: "provider" });
      yield* hub.sql`update users set password_hash=null`;
      assert.equal((yield* page.approve(disable.id, disable.revision))._tag, "Waiting");
      assert((yield* hub.auth.current).provider);

      const create = yield* ask("users", "CreateUser", { ...identity, setPassword: true });
      yield* hub.sql`update users set role='user'`;
      assert.equal((yield* page.approve(create.id, create.revision))._tag, "Waiting");
      yield* hub.sql`update users set role='admin'`;
      assert.equal(
        (yield* hub.rpc(owner, { ...allow, revision: 2, settingsWrite: false })).outcome,
        "Success",
      );
      assert.equal((yield* page.approve(create.id, create.revision))._tag, "Waiting");
      assert.equal((yield* hub.users.records).length, 1);
    }),
  ),
);

test(
  "deleting a user removes their projects and ends their access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page } = yield* setup;
      const ivy = yield* hub.signIn("ivy", "user");
      const user = (yield* hub.users.records).find((u) => u.email === identity.email);
      assert(user);
      const { client } = yield* hub.grant(ivy, "edit");
      const projectId = randomUUID();
      yield* client("Create", { commandId: randomUUID(), projectId, name: "Pump" });
      assert.equal((yield* hub.sql`select 1 from projects where owner=${user.id}`).length, 1);
      const deletion = yield* ask("users", "DeleteUser", { userId: user.id, deleteUser: true });
      assert.equal((yield* page.approve(deletion.id, deletion.revision))._tag, "Finished");
      assert.equal((yield* hub.sql`select 1 from projects where owner=${user.id}`).length, 0);
      assert.equal((yield* Effect.flip(hub.users.find(user.id)))._tag, "UserNotFound");
    }),
  ),
);

test(
  "only the approver supplies OpenID Connect credentials and activation stays with a person",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, run, read, approve, page, owner, allow } = yield* setup;

      const provider = yield* Effect.acquireRelease(
        Effect.promise(() => startIdentityProvider("owner@example.test")),
        (site) => Effect.promise(site.close),
      );

      const settings = {
        providerName: "Garden",
        issuerUrl: provider.issuer,
        clientId: "fleetfrog-e2e",
        replaceSecret: true,
        requiredGroup: null,
      };

      for (const extra of [
        { adminGroup: "users" },
        { clientSecret: "should-not-be-accepted" },
        { issuerUrl: "https://user:pass@example.test" },
      ]) {
        assert.equal(
          (yield* Effect.flip(run("sign-in", "SetOidcSettings", { ...settings, ...extra })))._tag,
          "InvalidAction",
        );
      }

      const icon = Buffer.from("<svg></svg>").toString("base64");
      assert.equal(
        (yield* Effect.flip(run("sign-in", "SetProviderIcon", { providerIcon: icon + "!" })))._tag,
        "InvalidAction",
      );
      yield* run("sign-in", "SetProviderIcon", { providerIcon: icon });
      assert.match((yield* read("sign-in")).current, { icon: { source: "uploaded" } });
      const { id, revision } = yield* ask("sign-in", "SetOidcSettings", settings);
      yield* hub.auth.update((latest) => ({ ...latest, gravatar: !latest.gravatar }));
      assert.match(waiting(yield* page.show(id)).findings, { changedSinceAsked: false });
      assert.equal((yield* Effect.flip(approve({ id, revision })))._tag, "SettingRejected");
      const credential = Redacted.make(provider.clientSecret);

      const begin = Effect.fnUntraced(function* (request: { id: string; revision: string }) {
        const answer = waiting(
          yield* approve({ id: request.id, revision: request.revision, credential }),
        );

        const setupId = answer.providerSetup;
        assert(setupId);
        assert(!JSON.stringify(answer).includes(provider.clientSecret));
        assert.equal(waiting(yield* page.show(request.id)).providerSetup, undefined);

        const start = yield* Effect.promise(() =>
          fetch(hub.url + "/auth/oidc/activate?setup=" + setupId, {
            method: "POST",
            headers: { cookie: owner },
            redirect: "manual",
          }),
        );

        const location = start.headers.get("location");
        const state = start.headers.get("set-cookie")?.split(";")[0];
        assert(location && state);
        const redirect = yield* Effect.promise(() => fetch(location, { redirect: "manual" }));
        const callback = redirect.headers.get("location");
        assert(callback && callback.startsWith(hub.url + "/auth/oidc/callback?"));

        return () =>
          Effect.promise(async () =>
            (
              await fetch(callback, {
                headers: { cookie: owner + "; " + state },
                redirect: "manual",
              })
            ).headers.get("location"),
          );
      });

      const declined = yield* begin({ id, revision });
      assert.equal((yield* page.decline(id))._tag, "Declined");
      assert.equal(yield* declined(), "/settings/authentication?failure=Expired");
      assert.equal((yield* page.show(id))._tag, "Declined");
      const retry = yield* ask("sign-in", "SetOidcSettings", settings);
      const revoked = yield* begin(retry);
      assert.equal((yield* hub.auth.current).oidc, null);
      assert.equal(
        (yield* hub.rpc(owner, { ...allow, revision: 2, settingsWrite: false })).outcome,
        "Success",
      );
      assert.equal(yield* revoked(), "/settings/authentication?failure=Expired");
      assert.equal((yield* hub.auth.current).oidc, null);
      assert.equal((yield* page.show(retry.id))._tag, "Waiting");
      assert.equal((yield* hub.rpc(owner, { ...allow, revision: 3 })).outcome, "Success");
      const finish = yield* begin(retry);
      assert.equal(yield* finish(), "/settings/authentication");
      const answer = yield* page.show(retry.id);
      assert.equal(answer._tag, "Finished");
      const current = yield* hub.auth.current;
      assert.equal(current.provider, true);
      assert.equal(current.oidc?.adminGroup, null);
      assert(current.oidc?.clientSecret === provider.clientSecret);

      const rename = yield* ask("sign-in", "SetOidcSettings", {
        ...settings,
        providerName: "Garden ID",
        replaceSecret: false,
      });

      assert.equal((yield* page.approve(rename.id, rename.revision))._tag, "Finished");
      assert.equal((yield* hub.auth.current).oidc?.providerName, "Garden ID");

      const visible = JSON.stringify([
        answer,
        yield* read("sign-in"),
        yield* hub.sql`select * from approval_requests`,
        yield* hub.sql`select row_to_json(e)::text from hub_events e`,
      ]);

      assert(!visible.includes(provider.clientSecret));
    }),
  ),
);

test(
  "the sign-in provider controls roles and an approved demotion ends admin access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page, run } = yield* setup;
      yield* hub.signIn("sam");
      const target = (yield* hub.users.records).find((u) => u.email === "sam@example.test");
      assert(target);
      const demote = { userId: target.id, demote: true };
      const change = yield* ask("users", "DemoteUser", demote);
      yield* hub.auth.update((latest) => ({
        ...latest,
        provider: true,
        oidc: {
          providerName: "Garden",
          issuerUrl: "https://id.example.test",
          clientId: "garden",
          clientSecret: randomUUID(),
          adminGroup: "admins",
          requiredGroup: null,
        },
      }));
      assert.equal((yield* page.approve(change.id, change.revision))._tag, "Waiting");
      assert.equal((yield* Effect.flip(run("users", "DemoteUser", demote)))._tag, "InvalidAction");
      assert.equal((yield* hub.users.find(target.id)).role, "admin");

      yield* hub.auth.update((latest) => ({ ...latest, provider: false, oidc: null }));
      const current = waiting(yield* page.show(change.id));
      assert.equal((yield* page.approve(change.id, current.revision))._tag, "Finished");
      assert.equal((yield* hub.users.find(target.id)).role, "user");
      assert.equal(
        (yield* hub.sql`select 1 from dashboard_sessions where user_id=${target.id}`).length,
        0,
      );
    }),
  ),
);

test(
  "a failed account removal records the decision and the projects already deleted",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, page, read } = yield* setup;
      const ivy = yield* hub.signIn("ivy", "user");
      const user = (yield* hub.users.records).find((u) => u.email === identity.email);
      assert(user);
      const { client } = yield* hub.grant(ivy, "edit");
      yield* client("Create", { commandId: randomUUID(), projectId: randomUUID(), name: "Pump" });
      const deletion = yield* ask("users", "DeleteUser", { userId: user.id, deleteUser: true });
      yield* hub.sql`create table retained_user (id text references users(id))`;
      yield* hub.sql`insert into retained_user values (${user.id})`;
      const result = yield* page.approve(deletion.id, deletion.revision);
      assert.match(result, {
        _tag: "Finished",
        done: 0,
        outcome: {
          _tag: "Failed",
          message: "This request didn’t delete the account. Some projects may have been deleted.",
        },
      });
      assert.match((yield* read("requests")).current, [{ state: "Failed" }]);
      assert.equal((yield* hub.sql`select 1 from projects where owner=${user.id}`).length, 0);
      assert.equal((yield* hub.users.find(user.id)).role, "user");
      assert.deepEqual(yield* page.approve(deletion.id, deletion.revision), result);
      yield* hub.sql`delete from retained_user`;
      const retry = yield* ask("users", "DeleteUser", { userId: user.id, deleteUser: true });
      assert.match(yield* page.approve(retry.id, retry.revision), { _tag: "Finished", done: 1 });
      assert.deepEqual(yield* page.show(deletion.id), result);
      assert.match((yield* read("requests")).current, [{ state: "Done" }, { state: "Failed" }]);
    }),
  ),
);

test(
  "an admin email cannot be reassigned, even if the promotion came after the request",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, run, page } = yield* setup;
      yield* hub.signIn("ivy", "user");
      const user = (yield* hub.users.records).find((u) => u.email === identity.email);
      assert(user);
      const storedName = "Ivy\nRole: Admin\u202e";
      yield* hub.sql`update users set display_name=${storedName} where id=${user.id}`;
      const edit = { ...identity, userId: user.id, email: "new@example.test" };
      const request = yield* ask("users", "UpdateUser", edit);
      assert.match(request.shown.findings, { user: { displayName: "Ivy\ufffdRole: Admin\ufffd" } });
      assert.equal((yield* hub.users.find(user.id)).displayName, storedName);
      yield* hub.sql`update users set role='admin' where id=${user.id}`;
      assert.equal((yield* page.approve(request.id, request.revision))._tag, "Waiting");
      assert.equal((yield* Effect.flip(run("users", "UpdateUser", edit)))._tag, "InvalidAction");
      assert.equal((yield* hub.users.find(user.id)).email, identity.email);
      assert.equal(
        (yield* Effect.flip(
          run("users", "CreateUser", {
            ...identity,
            displayName: "Bob\u202eevil",
            email: "new@example.test",
            setPassword: false,
          }),
        ))._tag,
        "InvalidAction",
      );
    }),
  ),
);

test(
  "a new user needs a password whenever password sign-in is on",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, run, page } = yield* setup;
      const input = { ...identity, setPassword: false };
      assert.equal((yield* Effect.flip(run("users", "CreateUser", input)))._tag, "InvalidAction");
      yield* hub.auth.update((settings) => ({ ...settings, passwords: false, provider: true }));
      const pending = yield* ask("users", "CreateUser", input);
      yield* hub.auth.update((settings) => ({ ...settings, passwords: true }));
      assert.equal((yield* page.approve(pending.id, pending.revision))._tag, "Waiting");
    }),
  ),
);

test(
  "turning on passwords records the name the provider shows",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, approve } = yield* setup;
      yield* hub.auth.update((settings) => ({ ...settings, passwords: false, provider: true }));
      yield* hub.sql`update users set oidc_issuer='https://provider.example.test', oidc_subject='subject', provider_name='Garden owner'`;
      const { id, revision } = yield* ask("sign-in", "EnablePasswords", { enablePasswords: true });
      yield* approve({ id, revision, credential: Redacted.make("orchard-account-passphrase") });
      assert.deepEqual(
        yield* hub.sql`select event_json::json->>'name' as name from hub_events where event_json::json->>'_tag'='AccountChanged'`,
        [{ name: "Garden owner" }],
      );
    }),
  ),
);

test(
  "an approval that turns on showing folders in the Library lists every saved folder",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, run } = yield* setup;
      const { machineId, agents, agent, asMachine } = hub;
      const saved = ["/home/kit/Plans"];

      const capabilities = (hasLibrary: boolean) => ({
        allowedTiers: ["management" as const],
        policyReadable: true,
        updatesItself: false,
        permissions: { "library-folders": false },
        settings: {
          revision: "first",
          hasSend: false,
          hasReceive: false,
          ...(hasLibrary && { hasLibrary }),
        },
      });

      const commands = yield* agents.connect({ machineId, capabilities: capabilities(false) });

      yield* commands.pipe(
        Stream.runForEach((command) =>
          command._tag === "AgentSettings"
            ? agent.ReportAgentSettings(
                {
                  requestId: command.requestId,
                  problem: null,
                  folders: { excluded: [], send: [], receive: [], library: saved },
                },
                asMachine,
              )
            : Effect.void,
        ),
        Effect.forkScoped,
      );

      const input = { machineId, revision: "first" };
      const turnOn = { _tag: "Permission", tier: "library-folders", allow: true };

      const unchosen = yield* Effect.flip(
        run("machines", "ChangeAgent", { ...input, operation: turnOn }),
      );

      assert.equal(unchosen._tag, "InvalidAction");
      yield* agent.Advertise({ capabilities: capabilities(true) }, asMachine);

      for (const operation of [turnOn, { _tag: "ShowInLibrary", path: "/home/kit/Garden" }]) {
        const { shown } = yield* ask("machines", "ChangeAgent", { ...input, operation });
        assert.match(shown.findings, { transferFolders: saved });
      }
    }),
  ),
);

test(
  "only a signed-in admin changes a supported online agent and clients need approval in both directions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, ask, run, approve, read } = yield* setup;
      const { machineId, agents, dashboard, agent, asMachine } = hub;
      const admin = { headers: { cookie: owner } };
      const user = { headers: { cookie: yield* hub.signIn("other", "user") } };
      const operation = { _tag: "Permission", tier: "containers", allow: true } as const;
      const input = { machineId, revision: "first", operation };
      const settings = { revision: "first", hasSend: false, hasReceive: false };
      const base = { allowedTiers: [], policyReadable: true, updatesItself: false };
      const change = dashboard.ManageAgent(input, admin);
      assert((yield* change).problem?.includes("offline"));
      const commands = yield* agents.connect({ machineId, capabilities: base });
      let writes = 0;
      yield* commands.pipe(
        Stream.runForEach((command) =>
          Effect.gen(function* () {
            if (command._tag !== "AgentSettings") {
              return;
            }

            if (command.revision === "unconfirmed") {
              yield* agents.settings.answer({
                machineId,
                requestId: command.requestId,
                value: null,
              });

              return;
            }

            const folders =
              command.operation._tag === "Folders"
                ? { excluded: ["/local"], send: [], receive: [] }
                : null;

            if (!folders) {
              writes++;
            }

            yield* agent.ReportAgentSettings(
              { requestId: command.requestId, problem: null, folders },
              asMachine,
            );
          }),
        ),
        Effect.forkScoped,
      );
      assert((yield* change).problem?.includes("Update"));

      const advertise = (managed: boolean, revision = "first") =>
        agent.Advertise(
          {
            capabilities: {
              ...base,
              settings: { ...settings, revision },
              allowedTiers: managed ? ["management", "git"] : [],
            },
          },
          asMachine,
        );

      yield* advertise(false);
      assert((yield* change).problem?.includes("management"));
      const revoke = { ...input, operation: { ...operation, tier: "git", allow: false } } as const;
      assert((yield* dashboard.ManageAgent(revoke, admin)).problem?.includes("management"));
      assert.match((yield* read("machines")).current, {
        agent: { revision: null, optIn: "fleetfrog agent allow management" },
      });
      assert(
        (yield* dashboard.ManageAgent({ ...input, operation: { _tag: "Folders" } }, admin)).problem,
      );
      yield* advertise(true);
      assert.equal((yield* Effect.flip(dashboard.ManageAgent(input, user)))._tag, "Forbidden");
      assert.equal(writes, 0);
      assert.match((yield* read("machines")).current, {
        agent: { folders: { excluded: ["/local"] } },
      });
      assert.equal((yield* change).problem, null);
      assert.equal(writes, 1);

      for (const same of [
        { ...input, operation: { ...operation, tier: "git" } },
        { ...input, operation: { ...operation, allow: false } },
      ] as const) {
        assert.equal(
          (yield* Effect.flip(run("machines", "ChangeAgent", same)))._tag,
          "InvalidAction",
        );
        assert((yield* dashboard.ManageAgent(same, admin)).problem?.includes("already"));
      }

      assert.equal(writes, 1);
      const grant = yield* ask("machines", "ChangeAgent", input);
      const withdrawal = yield* ask("machines", "ChangeAgent", revoke);
      assert.notEqual(grant.id, withdrawal.id);

      for (const { id, revision } of [withdrawal, grant]) {
        const before = writes;

        assert.equal(writes, before);
        assert.match(yield* approve({ id, revision }), { _tag: "Finished", outcome: null });
        assert.equal(writes, before + 1);
        yield* approve({ id, revision });
        assert.equal(writes, before + 1);
      }

      yield* advertise(true, "unconfirmed");
      const missing = yield* dashboard.ManageAgent({ ...input, revision: "unconfirmed" }, admin);
      assert(missing.problem?.includes("took effect"));
      assert(
        (yield* hub.readActivity(owner)).entries.some(
          (e) =>
            e._tag === "Event" &&
            e.event._tag === "AgentPermissionUnconfirmed" &&
            e.event.request === "turn on “Show containers”",
        ),
      );

      yield* advertise(false, "changed");
      assert((yield* change).problem?.includes("changed"));
      assert(!JSON.stringify((yield* read("machines")).current).includes("/local"));
      assert.equal(writes, 3);

      const events = (yield* hub.readActivity(owner)).entries.filter(
        (e) => e._tag === "Event" && e.event._tag === "AgentPermissionChanged",
      );

      assert.equal(events.length, 3);
    }),
  ),
);
