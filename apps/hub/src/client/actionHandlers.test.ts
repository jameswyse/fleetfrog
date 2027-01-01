import { randomUUID } from "node:crypto";

import { DateTime, Effect, Option, Predicate, Result, Stream } from "effect";
import { assert, test } from "ubqtest";

import { defaultCleanupSettings } from "@fleetfrog/protocol/domain/cleanup";
import { defaultRepositoryLayout } from "@fleetfrog/protocol/domain/repositoryLayout";
import { RunnerType, runnerRates } from "@fleetfrog/protocol/domain/runnerPrices";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { testAnswer } from "../alerts/testAlerts.ts";
import { hubCommit, hubVersion } from "../hubBuild.ts";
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
      const reader = yield* hub.grant(owner, "read");
      const { tools } = yield* connect(reader.env);
      assert(!tools.some(({ name }) => name === "actions-run"));
      assert.deepEqual((yield* editor.client("Actions", { area: "requests" })).areas, [
        "problem",
        "project-groups",
        "library-item",
        "delete-project",
        "delete-record",
        "library-version",
        "icons",
        "requests",
      ]);
      assert((yield* grant.client("Actions", {})).areas.includes("requests"));
      assert.equal(
        (yield* Effect.flip(editor.client("Actions", { area: "scanning" })))._tag,
        "Denied",
      );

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

      const input = {
        ...defaultRepositoryLayout,
        groupByOwner: true,
        hidden: ["example.test/team/shop"],
      };

      const group = { id: randomUUID(), name: "Work", repositories: [] };

      const duplicate = yield* Effect.flip(
        personal.client("Act", {
          action: "SetRepositoryLayout",
          revision: layout.revision,
          input: { ...input, groups: [group, group] },
        }),
      );

      assert.match(duplicate, {
        _tag: "InvalidAction",
        reason: "Give each repo group a different ID.",
      });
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
  "a settings client reads about the hub, and only an admin's sees the installation",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, allow, read } = yield* setup;
      const member = yield* hub.signIn("member", "user");
      const personal = yield* hub.grant(member, "read");
      yield* allow(member, personal.id);

      const shared = { hubVersion, hubCommit, machines: 1 };

      const installation = yield* hub.dashboard.ReadInstallation(undefined, {
        headers: { cookie: owner },
      });

      assert.equal(installation.people, 2);
      assert(installation.databaseBytes > 0);
      assert.match(installation.postgresVersion, /^\d+\.\d+$/);

      assert.match((yield* read("about")).current, {
        ...shared,
        newerVersion: null,
        installedAt: DateTime.formatIso(installation.installedAt),
        postgresVersion: installation.postgresVersion,
        people: 2,
      });

      assert.deepEqual((yield* personal.client("Actions", { area: "about" })).current, shared);

      const asMember = { headers: { cookie: member } };

      for (const { _tag } of [
        yield* Effect.flip(hub.dashboard.ReadInstallation(undefined, asMember)),
        yield* Effect.flip(hub.dashboard.CheckForUpdates(undefined, asMember)),
      ]) {
        assert.equal(_tag, "Forbidden");
      }

      const { areas } = yield* personal.client("Actions", {});
      assert(!areas.includes("updates") && (yield* read("about")).areas.includes("updates"));
    }),
  ),
);

test(
  "MCP changes scanning through the dashboard store, names the client only to its owner and rejects stale writes",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, read, change } = yield* setup;
      const { tools, call } = yield* connect(grant.env);
      assert(tools.some(({ name }) => name === "actions-run"));
      const page = reply(yield* call("actions-list", { area: "scanning" }));
      assert(Predicate.isString(page.revision));
      assert.match(page.inputs, {
        UpdatePolling: { properties: { githubSeconds: { minimum: 5 } } },
      });
      assert.deepEqual(
        reply(
          yield* call("actions-run", {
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

      for (const [input, reason] of [
        [
          { githubSeconds: 1 },
          "Check input.githubSeconds against the input schema for this action.",
        ],
        [{ githubSeconds: 15, unknown: true }, "Remove the unexpected field from input."],
        [{}, "Check input against the input schema for this action."],
      ] as const) {
        assert.match(yield* Effect.flip(change("UpdatePolling", scanning, input)), {
          _tag: "InvalidAction",
          reason,
        });
      }

      assert.match(yield* Effect.flip(change("UpdatePrice", scanning, { model: "orchard" })), {
        _tag: "InvalidAction",
        reason: "Provide input.price.",
      });

      assert.equal(yield* revision("scanning"), scanning);
      assert.equal((yield* Effect.flip(change("SetBackups", scanning, {})))._tag, "InvalidAction");
      const original = yield* revision("automation");
      assert.equal(
        (yield* Effect.flip(
          change("UpdateAutomation", original, { emptyTrashDays: 30, updateAgents: true }),
        ))._tag,
        "InvalidAction",
      );
      assert.match(
        yield* Effect.flip(change("UpdateAutomation", original, { reason: "Tidy up." })),
        { _tag: "InvalidAction", reason: "Check input against the input schema for this action." },
      );
      assert.equal(yield* revision("automation"), original);
      yield* hub.dashboard.UpdateAutomation(
        { patch: { emptyTrashDays: 30 } },
        { headers: { cookie: owner } },
      );
      const current = yield* revision("automation");
      yield* change("UpdateAutomation", current, { emptyTrashDays: 90 });
      assert.match((yield* read("automation")).current, { emptyTrashDays: 90 });
      const { call } = yield* connect(grant.env);

      const refused = yield* call("actions-run", {
        action: "UpdatePrice",
        revision: yield* revision("prices"),
        input: { model: "orchard", price: { input: "wrong value" } },
      });

      assert.equal(refused.isError, true);
      assert.match(reply(refused), {
        reason: "InvalidAction",
        message: "Check input.price.input against the input schema for this action.",
      });
      const prices = reply(yield* call("actions-list", { area: "prices" }));
      assert(!("unpriced" in prices));
      assert.equal(
        prices.unpricedUnavailable,
        "Checking for models without prices requires access to sessions.",
      );
      assert.equal(prices.revision, yield* revision("prices"));
      yield* hub.setSessionAccess(owner, grant.id, true);
      assert.deepEqual(reply(yield* call("actions-list", { area: "prices" })).unpriced, []);
    }),
  ),
);

test(
  "settings clients can name artwork, retain group uploads and correct unknown names",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, change, read, revision } = yield* setup;
      const machineId = hub.machineId;
      const group = { id: randomUUID(), name: "Lab", color: null };

      const save = (icon?: string | null) =>
        Effect.gen(function* () {
          return yield* change("SaveMachineGroup", yield* revision("machine-groups"), {
            group: { ...group, ...(icon !== undefined && { icon }) },
            machines: [machineId],
          });
        });

      const typo = yield* Effect.flip(save("tree-pnie"));
      assert(typo._tag === "InvalidAction" && typo.reason.includes("lucide.dev"));
      yield* save("treepine");
      assert.match((yield* read("machine-groups")).current, { groups: [{ icon: "tree-pine" }] });
      yield* save("letter-s");
      assert.match((yield* read("machine-groups")).current, { groups: [{ icon: "letter-s" }] });
      assert.match((yield* read("icons", "osx")).current, { "logo:macos": "macOS" });
      assert.match((yield* read("icons", "k8s")).current, { "logo:kubernetes": "Kubernetes" });
      assert.match((yield* read("icons", "Wi-Fi access point")).current, {
        "device:access-point": "Access point",
      });
      assert.match((yield* read("icons", "storage")).current, {
        "device:nas-8": "NAS, eight bays",
      });
      assert.match((yield* read("icons", "dokcer")).current, { "logo:docker": "Docker" });
      assert.match((yield* read("icons", "mac minn")).current, { "device:mac-mini": "Mac mini" });
      assert.match((yield* read("icons", "dockr")).current, { "logo:docker": "Docker" });
      assert.match((yield* read("icons", "mac-minn")).current, { "device:mac-mini": "Mac mini" });
      assert((yield* read("icons", "databases")).help?.includes("Showing 20 of"));
      yield* save("logo:docker");
      assert.match((yield* read("machine-groups")).current, { groups: [{ icon: "logo:docker" }] });
      const invalid = yield* Effect.flip(save("logo:dockr"));
      assert(invalid._tag === "InvalidAction" && invalid.reason.includes("docker"));
      yield* save("data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABAAg==");
      yield* save();
      assert.match((yield* read("machine-groups")).current, {
        groups: [{ icon: { uploaded: true } }],
      });
      yield* save(null);
      assert.match((yield* read("machine-groups")).current, { groups: [{ icon: null }] });

      const set = (name: string) =>
        Effect.gen(function* () {
          return yield* change("SetMachineIcon", yield* revision("machines", machineId), {
            machineId,
            icon: { _tag: "Device", name },
          });
        });

      const bare = yield* Effect.flip(
        change("SetMachineIcon", yield* revision("machines", machineId), {
          machineId,
          icon: "logo:docker",
        }),
      );

      assert(bare._tag === "InvalidAction" && bare.reason.includes('"_tag":"Logo"'));
      yield* change("SetMachineIcon", yield* revision("machines", machineId), {
        machineId,
        icon: { _tag: "Symbol", name: "treepine" },
      });
      assert.match((yield* read("machines", machineId)).current, {
        customIcon: { _tag: "Symbol", name: "tree-pine" },
      });
      const unknown = yield* Effect.flip(set("mac-min"));
      assert(unknown._tag === "InvalidAction" && unknown.reason.includes("mac-mini"));
      yield* set("apple-tv");
      assert.match((yield* read("machines", machineId)).current, {
        customIcon: { _tag: "Device", name: "apple-tv" },
      });
      yield* set("mac-mini");
      assert.match((yield* read("machines", machineId)).current, {
        customIcon: { _tag: "Device", name: "mac-mini" },
      });
    }),
  ),
);
test(
  "machine edits keep later dashboard changes, and groups include all selected machines",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, change, read, revision } = yield* setup;
      const machineId = hub.machineId;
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
      assert.match(
        yield* Effect.flip(
          change("SaveMachineGroup", yield* revision("machine-groups"), {
            group: { ...group, id: randomUUID() },
            machines: [],
          }),
        ),
        { _tag: "InvalidAction", reason: "Choose a different name for this machine group." },
      );
      const links = [{ name: "Runbook", address: "https://example.test/guides/setup#start" }];

      const requirements =
        "Give each link a unique name of 1 to 100 characters and an HTTP or HTTPS URL.";

      const { inputs } = yield* read("machines", machineId);
      assert.match(inputs?.SetMachineLinks, {
        properties: { links: { description: requirements } },
      });

      const setLinks = (values: typeof links) =>
        change("SetMachineLinks", stale, { machineId, links: values });

      for (const name of ["  ", "x".repeat(101)]) {
        assert.match(yield* Effect.flip(setLinks([{ name, address: "https://example.test" }])), {
          _tag: "InvalidAction",
          reason: `Check input.links.0.name. ${requirements}`,
        });
      }

      assert.match(yield* Effect.flip(setLinks([...links, ...links])), {
        _tag: "InvalidAction",
        reason: `Check input.links. ${requirements}`,
      });
      assert.match(yield* Effect.flip(setLinks([{ name: "Guide", address: "file:///guide" }])), {
        _tag: "InvalidAction",
        reason: `Check input.links.0.address. ${requirements}`,
      });
      yield* hub.dashboard.SetMachineLinks({ machineId, links }, { headers: { cookie: owner } });
      assert.match((yield* read("machines", machineId)).current, { links });

      const updated = [
        ...links,
        { name: "Monitoring", address: "https://example.test/metrics?view=daily" },
      ];

      yield* change("SetMachineLinks", yield* revision("machines", machineId), {
        machineId,
        links: updated,
      });
      const { call } = yield* connect(grant.env);
      assert.match(reply(yield* call("machines-list", { machine: machineId })), {
        machines: [{ links: updated }],
      });
      yield* change("RenameMachine", yield* revision("machines", machineId), {
        machineId,
        customName: "Workbench",
      });
      const reviewed = yield* revision("machines", machineId);
      assert.match(
        yield* Effect.flip(
          change("SetMachineSshName", reviewed, { machineId, sshName: "-oProxyCommand=evil" }),
        ),
        { _tag: "InvalidAction" },
      );
      yield* change("SetMachineSshName", reviewed, { machineId, sshName: "builder@workshop" });
      assert.match(reply(yield* call("machines-list")), {
        machines: [{ sshName: "builder@workshop", hostname: /./ }],
      });
      assert.match(reply(yield* call("machines-list", { machine: machineId })), {
        machines: [{ sshName: "builder@workshop", hostname: /./ }],
      });
      assert.match(reply(yield* call("machines-list")), {
        fleetStats: { machines: 1 },
        machines: [{ includeInFleetStats: true }],
      });
      yield* change("SetMachineFleetStats", yield* revision("machines", machineId), {
        machineId,
        includeInFleetStats: false,
      });
      assert.match(reply(yield* call("machines-list")), {
        fleetStats: { machines: 0, cpuCores: { machines: 0, total: null } },
        machines: [{ includeInFleetStats: false }],
      });
      assert.match((yield* read("machines", machineId)).current, { includeInFleetStats: false });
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

      assert.equal(
        (yield* Effect.flip(change("UpdatePrice", original, { model: "other", price })))._tag,
        "ActionChanged",
      );

      const builtIn = yield* Effect.flip(
        change("UpdatePrice", yield* revision("prices"), {
          model: "claude-opus-4-8-20260101",
          price,
        }),
      );

      assert.match(builtIn, {
        _tag: "InvalidAction",
        reason: "This model already has a listed price and no override to edit.",
      });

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
      assert.match((yield* read("prices")).current, {
        models: [{ model, ...price, input: results.indexOf("Saved") + 1 }],
      });
      assert.match((yield* read("prices", model)).current, {
        model,
        override: { model, output: 3 },
        listed: null,
      });
      yield* page.hears(
        "sessions",
        change("UpdatePrice", yield* revision("prices"), { model, price: null }),
      );
      assert.match((yield* read("prices")).current, { models: [] });
    }),
  ),
);

test(
  "a price list includes committed changes before dashboard subscriptions refresh",
  liveEffect(() =>
    Effect.gen(function* () {
      const {
        hub: { sql },
        change,
        read,
        revision,
      } = yield* setup;

      const initial = yield* revision("prices");
      const model = "orchard";
      const price = { input: 1, output: 2, cacheRead: null, cacheWrite: null };
      const models = [{ model, ...price }];
      const runner = { _tag: "Label", name: "orchard-large" };
      const rate = { runner, price: 0.02 };
      yield* sql`insert into settings(id, prices_json) values(1, ${JSON.stringify(models)})
        on conflict(id) do update set prices_json = excluded.prices_json`;
      assert.equal(
        (yield* Effect.flip(change("UpdateRunnerPrice", initial, rate)))._tag,
        "ActionChanged",
      );
      const saved = yield* read("prices");
      assert.match(saved.current, { models });
      assert(saved.revision);
      const single = yield* revision("prices", model);
      yield* sql`update settings set runner_prices_json = ${JSON.stringify([rate])} where id = 1`;
      assert.equal(
        (yield* Effect.flip(change("UpdatePrice", saved.revision, { model, price: null })))._tag,
        "ActionChanged",
      );
      yield* change("UpdatePrice", single, { model, price: null });
      assert.match((yield* read("prices")).current, { models: [], runners: { custom: [rate] } });
    }),
  ),
);

test(
  "runner edits use the full price list, keep dashboard changes and record the client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, grant, change, read, revision } = yield* setup;
      const admin = { headers: { cookie: owner } };

      const dashboardPrices = hub.dashboard
        .WatchRunnerPrices(undefined, admin)
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      const { call } = yield* connect(grant.env);
      const page = reply(yield* call("actions-list", { area: "prices" }));

      const builtIn = RunnerType.literals.map((name) => ({
        runner: { _tag: "BuiltIn", name },
        default: runnerRates[name].price,
        override: null,
      }));

      assert.match(page, { current: { runners: { builtIn, custom: [] } } });
      assert(Predicate.isString(page.revision));
      assert(
        Predicate.isString(page.help) &&
          page.help.includes("per minute") &&
          page.help.includes("per million tokens"),
      );
      const runner = { _tag: "BuiltIn", name: "Linux x64" } as const;
      const rate = { runner, price: 0.012 };
      assert.match(
        yield* Effect.flip(
          change("UpdateRunnerPrice", page.revision, {
            runner: { _tag: "Other", name: "sample" },
            price: 1,
          }),
        ),
        {
          _tag: "InvalidAction",
          reason: "Set input.runner._tag to BuiltIn or Label.",
        },
      );
      const model = yield* read("prices", "orchard");
      assert.deepEqual(Object.keys(model.inputs ?? {}), ["UpdatePrice"]);
      assert(model.revision);
      assert.equal(
        (yield* Effect.flip(change("UpdateRunnerPrice", model.revision, rate)))._tag,
        "ActionChanged",
      );

      const updated = yield* call("actions-run", {
        action: "UpdateRunnerPrice",
        revision: page.revision,
        input: rate,
      });

      assert.match(reply(updated), { applied: "UpdateRunnerPrice" });
      assert.deepEqual(yield* dashboardPrices, [rate]);
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "RunnerPriceChanged", ...rate },
        detail: { viaClient: "Workshop" },
      });

      const current = yield* read("prices");
      assert.match(current.current, {
        runners: {
          builtIn: builtIn.map((entry) =>
            entry.runner.name === runner.name ? { ...entry, override: rate.price } : entry,
          ),
        },
      });
      assert(current.revision);
      const later = { runner, price: 0.009 };
      yield* hub.dashboard.UpdateRunnerPrice({ change: later }, admin);
      const reset = { runner, price: null };
      assert.equal(
        (yield* Effect.flip(change("UpdateRunnerPrice", current.revision, reset)))._tag,
        "ActionChanged",
      );
      assert.deepEqual(yield* dashboardPrices, [later]);
      yield* change("UpdateRunnerPrice", yield* revision("prices"), reset);

      const custom = { runner: { _tag: "Label", name: "orchard-large" }, price: 0.037 };
      yield* change("UpdateRunnerPrice", yield* revision("prices"), custom);
      assert.match((yield* read("prices")).current, { runners: { builtIn, custom: [custom] } });
      yield* change("UpdateRunnerPrice", yield* revision("prices"), {
        runner: custom.runner,
        price: null,
      });
      assert.deepEqual(yield* dashboardPrices, []);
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
      const machineId = hub.machineId;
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

test(
  "an admin's client sets the Archive folder and turns repos off, and the agent hears about both",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, read, change, revision } = yield* setup;
      const { machineId, machines, agents } = hub;
      yield* machines.setDiscoveryRoots({ machineId, roots: ["/work/repos"] });

      const commands = yield* agents.connect({
        machineId,
        capabilities: { allowedTiers: ["cleanup"], policyReadable: true, updatesItself: false },
      });

      const original = yield* revision("machines", machineId);

      const setFolder = (archiveFolder: string, reviewed: string) =>
        change("SetArchiveFolder", reviewed, { machineId, archiveFolder });

      for (const [folder, reason] of [
        ["archive", "Enter a full path, or one starting with ~."],
        ["/work", "It holds /work/repos"],
        ["/work/\0", "Choose a valid folder name."],
      ] as const) {
        const failure = yield* Effect.flip(setFolder(folder, original));
        assert(failure._tag === "InvalidAction");
        assert.contains(failure.reason, reason);
      }

      yield* setFolder(" /work/archive ", original);
      assert.equal(
        (yield* Effect.flip(change("SetMachineRepos", original, { machineId, repos: false })))._tag,
        "ActionChanged",
      );
      yield* change("SetMachineRepos", yield* revision("machines", machineId), {
        machineId,
        repos: false,
      });
      assert.match((yield* read("machines", machineId)).current, {
        archiveFolder: "/work/archive",
        repos: false,
      });

      assert.deepEqual(
        yield* hub.sql`select client_label from hub_events where event_json::json->>'_tag'='MachineFeatureChanged'`,
        [{ client_label: "Workshop" }],
      );

      const configured = yield* commands.pipe(
        Stream.filter((command) => command._tag === "Configure"),
        Stream.takeUntil(({ discoveryRoots }) => !discoveryRoots.length),
        Stream.runCollect,
      );

      assert(configured.some(({ archiveFolder }) => archiveFolder === "/work/archive"));
    }),
  ),
);

test(
  "an admin's client dismisses an alert and turns it off and on, and a person's client can't",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, owner, allow, read, change, revision } = yield* setup;
      const machineId = hub.machineId;
      const condition = "disk-nearly-full";
      const subject = `${machineId}//archive`;
      yield* hub.alerts.settle([testAnswer(subject, { condition, machineId })]);
      const [alert] = yield* hub.alerts.current({ role: "admin", signedIn: true });
      assert(alert);
      const { id, title } = alert;
      assert.match((yield* read("alerts")).current, { alerts: [{ id, title, dismissed: false }] });

      const first = yield* revision("alerts");
      yield* change("DismissAlert", first, { id, dismissed: true });
      assert.match((yield* read("alerts")).current, { alerts: [{ id, dismissed: true }] });
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "AlertDismissalChanged", title, dismissed: true },
        detail: { viaClient: "Workshop" },
      });

      const restores = yield* revision("alerts").pipe(
        Effect.flatMap((current) =>
          Effect.forEach(
            [1, 2],
            () => Effect.result(change("DismissAlert", current, { id, dismissed: false })),
            { concurrency: "unbounded" },
          ),
        ),
      );

      assert.equal(restores.filter(Result.isSuccess).length, 1);
      yield* change("DismissAlert", yield* revision("alerts"), { id, dismissed: true });

      const stale = yield* Effect.flip(change("DismissAlert", first, { id, dismissed: false }));
      assert.equal(stale._tag, "ActionChanged");

      const unknown = yield* Effect.flip(
        change("DismissAlert", yield* revision("alerts"), { id: randomUUID(), dismissed: true }),
      );

      assert.equal(unknown._tag, "InvalidAction");

      yield* change("DismissAlert", yield* revision("alerts"), { id, dismissed: false });
      assert.match((yield* read("alerts")).current, { alerts: [{ id, dismissed: false }] });

      const current = yield* revision("alerts");
      yield* change("SwitchAlert", current, { condition, subject, on: false });
      assert.match((yield* read("alerts")).current, {
        alerts: [],
        turnedOff: [{ condition, subject, title }],
      });
      assert.match((yield* hub.readActivity(owner)).entries[0], {
        event: { _tag: "AlertSwitched", title, place: "/archive", on: false },
        detail: { viaClient: "Workshop" },
      });

      const late = yield* Effect.flip(change("SwitchAlert", current, { condition, on: false }));
      assert.equal(late._tag, "ActionChanged");

      const unseen = yield* Effect.flip(
        change("SwitchAlert", yield* revision("alerts"), {
          condition,
          subject: "mill",
          on: false,
        }),
      );

      assert.equal(unseen._tag, "InvalidAction");

      const elsewhere = yield* Effect.flip(
        change("SwitchAlert", yield* revision("alerts"), { condition, on: true }),
      );

      assert.equal(elsewhere._tag, "InvalidAction");
      yield* change("SwitchAlert", yield* revision("alerts"), { condition, subject, on: true });
      assert.match((yield* read("alerts")).current, { turnedOff: [] });

      const member = yield* hub.signIn("member", "user");
      const personal = yield* hub.grant(member, "read");
      yield* allow(member, personal.id);
      const denied = yield* Effect.flip(personal.client("Actions", { area: "alerts" }));
      assert.equal(denied._tag, "Denied");
    }),
  ),
);
