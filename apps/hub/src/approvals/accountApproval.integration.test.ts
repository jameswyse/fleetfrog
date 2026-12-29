import { randomUUID } from "node:crypto";

import { Effect, Option, Redacted, type Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { makeClient } from "@fleetfrog/protocol/dashboard/clientApi";
import {
  defaultFleetView,
  defaultSessionsView,
  sessionColumns,
} from "@fleetfrog/protocol/domain/preferences";
import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { hashPassword, checkPassword } from "../auth/passwords.ts";
import { hashGrant } from "../client/clientGrants.ts";
import { installation } from "../client/testInstallation.ts";
import { testGithub } from "../github/testGithub.ts";
import { librarySetup } from "../library/testLibrary.ts";
import { clientHint } from "./personalSettings.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const setup = Effect.gen(function* () {
  const token = "github_pat_test";
  const { fetch } = testGithub(new Map([[token, "orchard"]]), new Map());
  const hub = yield* installation.pipe(Effect.provideService(FetchHttpClient.Fetch, fetch));
  const owner = yield* hub.signIn("owner", "user");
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
  const read = (area: string) => grant.client("Actions", { area });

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

  const hidden = Effect.fnUntraced(function* (...values: string[]) {
    const shared = JSON.stringify([
      yield* read("requests"),
      yield* read("clients"),
      yield* read("account"),
      yield* hub.sql`select * from approval_requests`,
      yield* hub.sql`select row_to_json(e)::text from hub_events e`,
    ]);

    for (const value of values) {
      assert(!shared.includes(value));
    }
  });

  return { hub, owner, grant, allow, read, ask, page, approve, hidden, token };
});

test(
  "a member can change display options but revealing personal details and running scripts require consent",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, read, ask, approve, hub, owner } = yield* setup;
      const { revision } = yield* read("preferences");
      assert(revision);

      const change = (input: Schema.JsonObject) =>
        grant.client("Act", { revision, action: "SetDisplay", input });

      for (const input of [
        { libraryScripts: true },
        { blurPersonal: false },
        { fleet: { compact: true }, libraryScripts: true },
        { sessions: { nested: false }, blurPersonal: false },
        { library: { compact: true, libraryScripts: true } },
        { projects: { hiddenColumns: ["machine"] } },
        { sessions: { columnOrder: ["prompt", "Agent"] } },
        { usage: { columnOrder: ["input", "retired"] } },
        { gridColumns: { hiddenColumns: [] } },
        { openLibraryProjects: [] },
        { sessions: {} },
        {},
      ]) {
        assert.equal((yield* Effect.flip(change(input)))._tag, "InvalidAction");
      }

      const live = yield* hub.openPage(owner);
      yield* live.hears(
        "preferences",
        change({ colorScheme: "dark", fahrenheit: true, blurPersonal: true }),
      );
      assert.equal((yield* Effect.flip(change({ colorScheme: "light" })))._tag, "ActionChanged");
      const reveal = yield* ask("preferences", "ShowPersonalDetails", { show: true });
      const scripts = yield* ask("preferences", "EnableLibraryScripts", { enable: true });
      const current = yield* read("preferences");
      assert(current.revision);
      yield* grant.client("Act", {
        revision: current.revision,
        action: "SetDisplay",
        input: { fleet: { compact: true } },
      });
      assert.match((yield* read("preferences")).current, {
        libraryScripts: false,
        blurPersonal: true,
      });
      assert.equal((yield* approve(reveal))._tag, "Finished");
      assert.equal((yield* approve(scripts))._tag, "Waiting");
      assert.match((yield* read("preferences")).current, {
        colorScheme: "dark",
        fahrenheit: true,
        libraryScripts: false,
        blurPersonal: false,
        fleet: { compact: true },
      });
    }),
  ),
);

test(
  "a settings client can read and patch only its owner's saved views",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, read, hub, owner, allow } = yield* setup;
      const other = yield* hub.signIn("other", "user");
      const reader = yield* hub.grant(other, "read");
      const { revision, inputs, current } = yield* read("preferences");
      assert(revision);
      assert.match(inputs?.SetDisplay, {
        properties: {
          sessions: {
            additionalProperties: false,
            properties: { columnOrder: { items: { enum: sessionColumns } } },
          },
          library: { properties: { sections: { enum: ["folder", "date", "none"] } } },
        },
      });
      assert.match(current, { sessions: defaultSessionsView, fleet: defaultFleetView });
      assert.notContains(JSON.stringify(current), "gridColumns");
      assert.notContains(JSON.stringify(current), "openLibraryProjects");

      const input = {
        fleet: { compact: true },
        projects: { grouped: false },
        sessions: { order: "started", nested: false, columnOrder: ["agent", "project"] },
        library: { sections: "date" },
        pullRequests: { groupByRepo: true, hiddenColumns: ["opened"] },
        localWork: { hiddenColumns: ["machine"] },
        usage: { by: "day", sort: { by: "cost", descending: true } },
      };

      const change = { action: "SetDisplay", revision, input };
      const otherViews = reader.client("Actions", { area: "preferences" });
      assert.equal((yield* Effect.flip(otherViews))._tag, "Denied");
      assert.equal((yield* Effect.flip(reader.client("Act", change)))._tag, "Denied");
      const live = yield* hub.openPage(owner);
      yield* live.hears("preferences", grant.client("Act", change));
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "ClientSettingChanged", setting: "preferences" },
      });
      const saved = yield* read("preferences");
      assert.match(saved.current, input);
      assert(saved.revision);
      yield* grant.client("Act", {
        action: "SetDisplay",
        revision: saved.revision,
        input: { sessions: { hiddenColumns: ["duration"] }, usage: { measure: "tokens" } },
      });
      assert.match((yield* read("preferences")).current, {
        sessions: { ...input.sessions, hiddenColumns: ["duration"] },
        usage: { by: "day", measure: "tokens", sort: null },
      });
      yield* hub.rpc(other, { ...allow, id: reader.id });
      assert.deepEqual((yield* otherViews).current, current);
    }),
  ),
);

test(
  "only one of two simultaneous view changes can use the same revision",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, read } = yield* setup;
      const { revision } = yield* read("preferences");
      assert(revision);

      const change = (input: Schema.JsonObject) =>
        grant.client("Act", { action: "SetDisplay", revision, input }).pipe(
          Effect.as("saved"),
          Effect.catchTag("ActionChanged", () => Effect.succeed("stale")),
        );

      const outcomes = yield* Effect.all(
        [change({ fleet: { compact: true } }), change({ sessions: { nested: false } })],
        { concurrency: 2 },
      );

      assert.deepEqual(outcomes.toSorted(), ["saved", "stale"]);
    }),
  ),
);

test(
  "only the signed-in owner can issue a token once, change access, or approve a disconnected client's own revocation",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, owner, ask, page, read, approve, hidden } = yield* setup;

      const access = {
        label: "Notebook",
        projects: "all",
        settingsWrite: false,
        fleetActions: false,
      };

      const request = yield* ask("clients", "CreateToken", access);
      const { id, revision } = request;
      const other = yield* hub.signIn("other");
      assert.equal((yield* approvalPage(hub, other).show(id))._tag, "Missing");
      const tokenHash = hashGrant(randomUUID());
      const headers = { authorization: "Bearer " + grant.env.FLEETFROG_TOKEN };
      assert.equal(
        (yield* Effect.flip(hub.dashboard.Approve({ id, revision, tokenHash }, { headers })))._tag,
        "Denied",
      );
      assert.equal((yield* Effect.flip(approve({ id, revision })))._tag, "SettingRejected");
      assert.match(yield* approve({ id, revision, tokenHash }), {
        _tag: "Finished",
        tokenCreated: true,
      });
      const retry = yield* approve({ id, revision, tokenHash: hashGrant(randomUUID()) });
      assert(retry._tag === "Finished" && !retry.tokenCreated);
      yield* hidden(tokenHash, grant.env.FLEETFROG_TOKEN);
      const dashboard = yield* makeClient({ url: hub.url, headers: { cookie: owner } });
      const list = yield* dashboard("ListGrants", {});
      assert.equal(list.length, 2);
      const target = list.find((g) => g.id !== grant.id);
      assert(target && !target.historyRead && target.access === "read");

      const update = yield* ask("clients", "UpdateClient", {
        ...access,
        clientId: target.id,
        historyRead: true,
      });

      assert.match(update.shown.findings, {
        client: { id: target.id, historyRead: false },
      });
      const old = yield* ask("clients", "RevokeClient", { clientId: target.id });
      assert.equal((yield* approve(update))._tag, "Finished");
      assert.equal((yield* approve(old))._tag, "Waiting");
      assert.match((yield* read("requests")).current, [
        { state: "Waiting" },
        { state: "Done" },
        { state: "Done" },
      ]);
      const self = yield* ask("clients", "RevokeClient", { clientId: grant.id });
      assert.equal((yield* page.approve(self.id, self.revision))._tag, "Finished");
      assert.equal((yield* Effect.flip(read("clients")))._tag, "Denied");
      assert.match(yield* dashboard("ListGrants", {}), [{ id: target.id, historyRead: true }]);
    }),
  ),
);

test(
  "client changes reject foreign targets, secrets, extra permissions and withdrawn settings access",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, grant, owner, allow, read, approve, ask } = yield* setup;
      const other = yield* hub.grant(yield* hub.signIn("other"), "read");
      const { revision } = yield* read("clients");
      assert(revision);

      const access = {
        label: "Reader",
        projects: "all",
        settingsWrite: false,
        fleetActions: false,
      };

      for (const input of [
        { ...access, token: "secret" },
        { ...access, access: "edit" },
        { ...access, label: grant.env.FLEETFROG_TOKEN },
        { ...access, projects: [randomUUID()] },
      ]) {
        const error = yield* Effect.flip(
          grant.client("Act", { revision, action: "CreateToken", input }),
        );

        assert(
          error._tag === "InvalidAction" &&
            !JSON.stringify(error).includes(grant.env.FLEETFROG_TOKEN),
        );
      }

      assert.equal(
        (yield* Effect.flip(
          grant.client("Act", { revision, action: "RevokeClient", input: { clientId: other.id } }),
        ))._tag,
        "InvalidAction",
      );
      const request = yield* ask("preferences", "EnableLibraryScripts", { enable: true });
      assert.equal(
        (yield* hub.rpc(owner, { ...allow, revision: 2, settingsWrite: false })).outcome,
        "Success",
      );
      const blocked = waiting(yield* approve(request));
      assert(blocked.problem && !blocked.findings);
    }),
  ),
);

test(
  "only the browser supplies the GitHub username and the current and replacement passwords",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, read, approve, token, hidden } = yield* setup;

      const user = Option.getOrThrow(
        yield* hub.users.findByEmail(Email.make("owner@example.test")),
      );

      const current = "A private test password";
      const replacement = "A different test password";
      yield* hub.users.setPasswordHash({
        userId: user.id,
        passwordHash: yield* hashPassword(current),
      });
      yield* hub.sessions.start(user.id);
      const password = yield* ask("account", "ChangePassword", { change: true });
      const credential = Redacted.make(replacement);
      assert.equal(
        (yield* Effect.flip(
          approve({ ...password, currentPassword: Redacted.make("wrong"), credential }),
        ))._tag,
        "SettingRejected",
      );
      assert.equal(
        (yield* approve({ ...password, currentPassword: Redacted.make(current), credential }))._tag,
        "Finished",
      );
      assert(
        yield* checkPassword({
          hash: (yield* hub.users.find(user.id)).passwordHash,
          password: replacement,
        }),
      );
      assert.equal(
        (yield* hub.sql`select 1 from dashboard_sessions where user_id=${user.id}`).length,
        1,
      );
      const link = yield* ask("account", "LinkGithub", { link: true });
      assert.equal(
        (yield* Effect.flip(approve({ ...link, credential: Redacted.make(token) })))._tag,
        "SettingRejected",
      );
      assert.equal(
        (yield* approve({ ...link, credential: Redacted.make("gardener") }))._tag,
        "Finished",
      );
      assert.match((yield* read("account")).current, { github: "gardener" });
      assert.equal(
        (yield* approve(yield* ask("account", "UnlinkGithub", { unlink: true })))._tag,
        "Finished",
      );
      assert.match((yield* read("account")).current, { github: null });
      yield* hidden(current, replacement, token);
    }),
  ),
);

test(
  "an editor can ask its owner to confirm only the current result",
  liveEffect(() =>
    Effect.gen(function* () {
      const { editor, socket, owner, project: projectId } = yield* librarySetup;
      const page = approvalPage({ dashboard: socket }, owner);

      const record = (title: string, replaces?: string) =>
        editor.client("Record", {
          commandId: randomUUID(),
          projectId,
          title,
          kind: "result",
          ...(replaces && { replaces }),
        });

      const request = Effect.fnUntraced(function* (recordId: string) {
        const { revision } = yield* editor.client("Actions", {
          area: "confirm-result",
          target: recordId,
        });

        assert(revision);

        const { requestId } = yield* editor
          .client("Act", { revision, action: "ConfirmResult", input: { recordId } })
          .pipe(Effect.flatMap(receiptOf));

        const shown = waiting(yield* page.show(requestId));
        assert.match(shown.findings, { result: { projectId } });

        return { approve: page.approve(requestId, shown.revision) };
      });

      const first = yield* record("First");
      const previous = yield* request(first.recordId);
      const latest = yield* record("Second", first.recordId);
      assert(waiting(yield* previous.approve).problem);
      assert.equal((yield* (yield* request(latest.recordId)).approve)._tag, "Finished");
      assert.equal(
        (yield* Effect.flip(
          editor.client("Actions", { area: "confirm-result", target: latest.recordId }),
        ))._tag,
        "InvalidAction",
      );
    }),
  ),
);

test(
  "different token requests keep separate approval links and identical retries reuse them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask } = yield* setup;

      const request = (label: string) =>
        ask("clients", "CreateToken", {
          label,
          projects: "all",
          settingsWrite: false,
          fleetActions: false,
        });

      const laptop = yield* request("Laptop");
      const server = yield* request("Server");
      assert.notEqual(laptop.id, server.id);
      assert.equal((yield* request("Laptop")).id, laptop.id);
    }),
  ),
);

test("only clients sharing a displayed name need enough of their ID to tell them apart", () => {
  const grants = [
    { id: "abcd126", label: "Workshop" },
    { id: "abcd121", label: "Workshop" },
    { id: "abcd123", label: "Different" },
  ];

  assert.equal(clientHint(grants, "abcd126"), "abcd126");
  assert.equal(clientHint(grants, "abcd123"), undefined);
});

test(
  "a selected project needs an ID prefix only if its owner has another with the same name",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, ask } = yield* setup;
      const editor = yield* hub.grant(owner, "edit");

      const create = (projectId: string) =>
        editor.client("Create", { projectId, name: "Orchard", commandId: randomUUID() });

      const id = "12345678-0def-4b1d-bd9c-89beaa159aaa";
      yield* create(id);
      const input = { label: "Reports", projects: [id], settingsWrite: false, fleetActions: false };
      assert.match((yield* ask("clients", "CreateToken", input)).shown.findings, {
        projectNames: { [id]: "Orchard" },
      });
      yield* create("1234a678-0def-4b1d-bd9c-89beaa159aaa");
      assert.match(
        (yield* ask("clients", "CreateToken", { ...input, label: "Reports 2" })).shown.findings,
        { projectNames: { [id]: "Orchard (12345)" } },
      );
    }),
  ),
);

test(
  "a permission update keeps the original client name even when it contains a joiner",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, ask, approve } = yield* setup;
      const { id } = yield* hub.grant(owner, "read");
      const label = "👩‍💻 Laptop";
      const access = { projects: "all", settingsWrite: false, fleetActions: false };
      yield* hub.rpc(owner, {
        _tag: "Update",
        id,
        revision: 1,
        label,
        ...access,
        historyRead: false,
      });

      for (const patch of [{ label: "👩💻 Laptop", historyRead: true }, { historyRead: false }]) {
        const change = yield* ask("clients", "UpdateClient", { clientId: id, ...access, ...patch });
        assert.equal((yield* approve(change))._tag, "Finished");
        const [row] = yield* hub.sql`select label,history_read from project_grants where id=${id}`;
        assert.match(row, { label, history_read: patch.historyRead });
      }
    }),
  ),
);
