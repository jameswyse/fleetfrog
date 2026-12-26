import { randomUUID } from "node:crypto";

import { Effect, Predicate } from "effect";
import { assert, test } from "ubqtest";

import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { installationWithMachine } from "./testInstallation.ts";
import { connect, reply } from "./testMcpClient.ts";

import type { Schema } from "effect";

const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const owner = yield* hub.signIn("owner");
  const grant = yield* hub.grant(owner, "read");

  const allow = (cookie: string, id: string, settingsWrite = true, revision = 1) =>
    hub.rpc(cookie, {
      _tag: "Update",
      id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      settingsWrite,
    });

  assert.equal((yield* allow(owner, grant.id)).outcome, "Success");

  const read = (area: string, target?: string) =>
    grant.client("Actions", { area, ...(target && { target }) });

  const change = (action: string, revision: string, input: Schema.JsonObject) =>
    grant.client("Act", { action, revision, input });

  const revision = (area: string, target?: string) =>
    read(area, target).pipe(
      Effect.map((page) => {
        assert(page.revision);

        return page.revision;
      }),
    );

  return { hub, owner, grant, allow, read, change, revision };
});

test(
  "a settings grant is independent of editing, checked on each call and limited to its owner's role",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, allow, revision } = yield* setup;
      const editor = yield* hub.grant(owner, "edit");
      const { tools } = yield* connect(editor.env);
      assert(!tools.some(({ name }) => name === "act"));

      const update = {
        action: "UpdatePolling",
        revision: yield* revision("scanning"),
        input: { githubSeconds: 1800 },
      };

      assert.equal((yield* Effect.flip(editor.client("Act", update)))._tag, "Denied");
      const user = yield* hub.signIn("member", "user");
      const personal = yield* hub.grant(user, "read");
      yield* allow(user, personal.id);
      assert.equal((yield* Effect.flip(personal.client("Act", update)))._tag, "Denied");
      assert.equal(
        (yield* Effect.flip(personal.client("Actions", { area: "scanning" })))._tag,
        "Denied",
      );
      const layout = yield* personal.client("Actions", { area: "repos" });
      assert(layout.revision);
      const input = { ...defaultRepositoryLayout, groupByOwner: true };
      const group = { id: randomUUID(), name: "Work", repositories: [] };

      const duplicate = yield* Effect.flip(
        personal.client("Act", {
          action: "SetRepositoryLayout",
          revision: layout.revision,
          input: { ...input, groups: [group, group] },
        }),
      );

      assert.equal(duplicate._tag, "InvalidAction");
      const page = yield* hub.openPage(user);
      yield* page.hears(
        "repositoryLayout",
        personal.client("Act", {
          action: "SetRepositoryLayout",
          revision: layout.revision,
          input,
        }),
      );
      assert.deepEqual((yield* personal.client("Actions", { area: "repos" })).current, input);
      assert.deepEqual(
        (yield* grant.client("Actions", { area: "repos" })).current,
        defaultRepositoryLayout,
      );
      assert.equal((yield* allow(owner, grant.id, false, 2)).outcome, "Success");
      assert.equal((yield* Effect.flip(grant.client("Act", update)))._tag, "Denied");
    }),
  ),
);

test(
  "MCP changes scanning through the dashboard store, names the client only to its owner and rejects stale writes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, read, change } = yield* setup;
      const { tools, call } = yield* connect(grant.env);
      assert(tools.some(({ name }) => name === "act"));
      const page = reply(yield* call("actions", { area: "scanning" }));
      assert(Predicate.isString(page.revision));
      assert.match(page.inputs, {
        UpdatePolling: { properties: { githubSeconds: { minimum: 5 } } },
      });
      assert.deepEqual(
        reply(
          yield* call("act", {
            action: "UpdatePolling",
            revision: page.revision,
            input: { githubSeconds: 1800 },
          }),
        ),
        { applied: "UpdatePolling" },
      );
      const current = yield* read("scanning");
      assert(current.revision);
      assert.match(current.current, { githubSeconds: 1800 });
      const other = yield* hub.signIn("other");
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "PollingChanged", patch: { githubSeconds: 1800 } },
        by: { viaClient: true },
        detail: { viaClient: "Workshop" },
      });
      assert.match((yield* hub.readActivity(other)).entries[0], {
        event: { _tag: "PollingChanged" },
        detail: null,
      });
      yield* hub.dashboard.UpdatePolling(
        { patch: { githubSeconds: 600 } },
        { headers: { cookie: owner } },
      );
      assert.equal(
        (yield* Effect.flip(change("UpdatePolling", current.revision, { githubSeconds: 400 })))
          ._tag,
        "ActionChanged",
      );
      assert.match((yield* read("scanning")).current, { githubSeconds: 600 });
    }),
  ),
);

test(
  "invalid, unknown, secret and destructive inputs never change settings",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, revision, change, read } = yield* setup;
      const scanning = yield* revision("scanning");

      for (const input of [{ githubSeconds: 1 }, { githubSeconds: 15, unknown: true }, {}]) {
        assert.equal(
          (yield* Effect.flip(change("UpdatePolling", scanning, input)))._tag,
          "InvalidAction",
        );
      }

      assert.equal(yield* revision("scanning"), scanning);
      assert.equal((yield* Effect.flip(change("SetBackups", scanning, {})))._tag, "InvalidAction");
      const original = yield* revision("automation");
      assert.equal(
        (yield* Effect.flip(
          change("UpdateAutomation", original, { emptyTrashDays: 30, updateAgents: true }),
        ))._tag,
        "InvalidAction",
      );
      assert.equal(yield* revision("automation"), original);
      yield* hub.dashboard.UpdateAutomation(
        { patch: { emptyTrashDays: 30 } },
        { headers: { cookie: owner } },
      );
      const current = yield* revision("automation");
      assert.equal(
        (yield* Effect.flip(change("UpdateAutomation", current, { emptyTrashDays: 7 })))._tag,
        "InvalidAction",
      );
      yield* change("UpdateAutomation", current, { emptyTrashDays: 90 });
      assert.match((yield* read("automation")).current, { emptyTrashDays: 90 });
      const { call } = yield* connect(grant.env);
      const prices = reply(yield* call("actions", { area: "prices" }));
      assert(!("unpriced" in prices));
      yield* hub.setSessionAccess(owner, grant.id, true);
      assert.deepEqual(reply(yield* call("actions", { area: "prices" })).unpriced, []);
    }),
  ),
);

test(
  "machine edits keep later dashboard changes, and groups include all selected machines",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, change, read, revision } = yield* setup;
      const { machineId } = hub;
      const stale = yield* revision("machines", machineId);
      const group = { id: randomUUID(), name: "Work", icon: null, color: null };
      const groups = yield* revision("machine-groups");
      yield* change("SaveMachineGroup", groups, { group, machines: [machineId] });
      assert.match((yield* read("machines", machineId)).current, { groupId: group.id });
      assert.equal(
        (yield* Effect.flip(change("SetMachineGroup", stale, { machineId, groupId: null })))._tag,
        "ActionChanged",
      );
      assert.equal(
        (yield* Effect.flip(change("DeleteMachineGroup", groups, { groupId: group.id })))._tag,
        "ActionChanged",
      );
      yield* hub.dashboard.SetMachineLinks(
        { machineId, links: [{ name: "Private", address: "https://example.test/?private" }] },
        { headers: { cookie: owner } },
      );
      assert.match((yield* read("machines", machineId)).current, { links: null });
      const { call } = yield* connect(grant.env);
      assert.match(reply(yield* call("machines", { machine: machineId })), {
        machines: [{ links: [] }],
      });
      yield* change("RenameMachine", yield* revision("machines", machineId), {
        machineId,
        customName: "Workbench",
      });
      assert.match((yield* read("machines", machineId)).current, {
        customName: "Workbench",
        groupId: group.id,
      });
    }),
  ),
);

test(
  "only one of two prices submitted at the same revision wins and the dashboard hears about it",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, change, read, revision } = yield* setup;
      const page = yield* hub.openPage(owner);
      const model = "orchard";
      const original = yield* revision("prices", model);
      const price = { input: 1, output: 3, cacheRead: null, cacheWrite: null };

      const builtIn = yield* Effect.flip(
        change("UpdatePrice", original, { model: "claude-opus-4-8-20260101", price }),
      );

      assert.equal(builtIn._tag, "InvalidAction");

      const compete = Effect.forEach(
        [1, 2],
        (input) =>
          change("UpdatePrice", original, { model, price: { ...price, input } }).pipe(
            Effect.match({ onSuccess: () => "Saved", onFailure: (failure) => failure._tag }),
          ),
        { concurrency: 2 },
      );

      const results = yield* compete;
      assert.deepEqual(results.toSorted(), ["ActionChanged", "Saved"]);
      assert.deepEqual((yield* read("prices")).current, [
        { model, ...price, input: results.indexOf("Saved") + 1 },
      ]);
      assert.match((yield* read("prices", model)).current, {
        model,
        override: { model, output: 3 },
        listed: null,
      });
      yield* page.hears(
        "sessions",
        change("UpdatePrice", yield* revision("prices"), { model, price: null }),
      );
      assert.deepEqual((yield* read("prices")).current, []);
    }),
  ),
);

test(
  "a settings client changes the Library limit and ignored branches, without receiving connection credentials",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, change, read, revision } = yield* setup;
      const page = yield* hub.openPage(owner);
      const limit = { maximumFileBytes: 50_000_000 };
      yield* page.hears(
        "librarySettings",
        change("SetLibrarySettings", yield* revision("library"), limit),
      );
      assert.match(
        yield* hub.dashboard.ReadLibraryUsage(undefined, { headers: { cookie: owner } }),
        limit,
      );
      yield* change("UpdateCleanup", yield* revision("cleanup"), {
        branch: "release",
        ignored: true,
      });
      assert.match((yield* read("cleanup")).current, {
        ignoredBranches: [...defaultCleanupSettings.ignoredBranches, "release"],
      });

      for (const area of ["github", "tailscale"]) {
        assert.equal((yield* read(area)).current, null);
      }
    }),
  ),
);

test(
  "machine icon uploads accept base64 PNGs and reject other content",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, read, change, revision } = yield* setup;
      const { machineId } = hub;
      const original = yield* revision("machines", machineId);

      const upload = (data: string) =>
        change("SetMachineIcon", original, {
          machineId,
          icon: { _tag: "Upload", image: { mediaType: "image/png", data } },
        });

      assert.equal((yield* Effect.flip(upload("bm90IHBuZw==")))._tag, "InvalidAction");
      yield* upload(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
      );
      assert.match((yield* read("machines", machineId)).current, { customIcon: { _tag: "Image" } });
    }),
  ),
);
