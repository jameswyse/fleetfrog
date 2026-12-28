import { randomUUID } from "node:crypto";

import { DateTime, Effect, Option, Stream } from "effect";
import { assert, test } from "ubqtest";

import { Email } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { createSetUpCode } from "../auth/setUpCode.ts";
import { execute, installation, installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";
import { overlapWrites } from "../persistence/testDatabase.ts";
import { recordedEntries } from "./testAuditLog.ts";

import type { ActivityPage } from "@fleetfrog/protocol/domain/activity";

const orchard = "remote:example.test/orchard";

function events({ entries }: ActivityPage) {
  return entries.flatMap((entry) =>
    entry._tag === "Event"
      ? [{ event: entry.event._tag, by: entry.by?.name ?? null, detail: entry.detail }]
      : [],
  );
}

const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const owner = yield* hub.signIn("ada", "user");
  const admin = yield* hub.signIn("grace");
  const other = yield* hub.signIn("linus", "user");
  const as = (cookie: string) => ({ headers: { cookie } });

  const userId = (name: string) =>
    hub.users
      .findByEmail(Email.make(`${name}@example.test`))
      .pipe(Effect.map((found) => Option.getOrThrow(found).id));

  const changePolling = (githubSeconds: number) =>
    hub.dashboard.UpdatePolling({ patch: { githubSeconds } }, as(admin));

  const createProject = (client: Parameters<typeof execute>[0], name: string) => {
    const projectId = randomUUID();

    return execute(client, { _tag: "Create", projectId, commandId: randomUUID(), name }).pipe(
      Effect.as(projectId),
    );
  };

  return { ...hub, owner, admin, other, as, userId, changePolling, createProject };
});

test(
  "an owner reads what was changed, an admin reads that something was, and nobody else can tell",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { owner, admin, other, rpc, readActivity, as } = hub;
      yield* hub.changePolling(420);

      const executor = yield* hub.grant(owner, "edit");

      const renamed = {
        _tag: "Update",
        id: executor.id,
        label: "Executor",
        projects: "all",
        historyRead: true,
        revision: 1,
      };

      assert.equal((yield* rpc(owner, renamed)).outcome, "Success");

      const { client } = executor;
      const projectId = yield* hub.createProject(client, "Secret orchard");
      const command = () => ({ projectId, commandId: randomUUID() });
      yield* execute(client, { _tag: "Rename", ...command(), name: "Secret garden", revision: 1 });
      yield* execute(client, {
        _tag: "Link",
        ...command(),
        linkId: randomUUID(),
        key: orchard,
        purpose: "Secret purpose",
      });
      yield* rpc(owner, { _tag: "Delete", ...command(), revision: 3 });
      yield* rpc(owner, { _tag: "Revoke", id: executor.id, revision: 2 });
      yield* hub.dashboard.CreateUser(
        {
          email: Email.make("new@example.test"),
          displayName: "New person",
          role: "user",
          password: null,
        },
        as(admin),
      );

      const viaClient = "Executor";

      const own = [
        { event: "ClientRevoked", by: "ada", detail: { name: "Executor" } },
        { event: "ProjectDeleted", by: "ada", detail: { name: "Secret garden" } },
        {
          event: "ProjectChanged",
          by: "ada",
          detail: { name: "Secret garden", change: "RepositoryLinked", viaClient },
        },
        {
          event: "ProjectRenamed",
          by: "ada",
          detail: { name: "Secret garden", previousName: "Secret orchard", viaClient },
        },
        { event: "ProjectCreated", by: "ada", detail: { name: "Secret orchard", viaClient } },
        {
          event: "ClientChanged",
          by: "ada",
          detail: { name: "Executor", previousName: "Test client", sessionAccess: true },
        },
        { event: "ClientConnected", by: "ada", detail: { name: "Test client" } },
      ] as const;

      const shared = { event: "PollingChanged", by: "grace", detail: null } as const;

      assert.deepEqual(events(yield* readActivity(owner)), [...own, shared]);

      const forAdmin = yield* readActivity(admin);
      assert.deepEqual(events(forAdmin), [
        { event: "AccountCreated", by: "grace", detail: null },
        ...own.map((entry) => ({ ...entry, detail: null })),
        shared,
      ]);
      assert(!/Secret|Executor|orchard/.test(JSON.stringify(forAdmin)));
      assert.deepEqual(
        forAdmin.entries.flatMap((entry) =>
          entry._tag === "Event" && entry.by !== null && "viaClient" in entry.by
            ? [entry.event._tag]
            : [],
        ),
        ["ProjectChanged", "ProjectRenamed", "ProjectCreated"],
      );

      const adaId = yield* hub.userId("ada");
      const nothing = { entries: [], hasMore: false };
      const forOther = yield* readActivity(other, { limit: 1 });
      assert.deepEqual(events(forOther), [shared]);
      assert.equal(forOther.hasMore, false);
      assert.deepEqual(events(yield* readActivity(other, { limit: 2 })), [shared]);
      assert.deepEqual(yield* readActivity(other, { filter: { userIds: [adaId] } }), nothing);
      assert.deepEqual(
        yield* readActivity(other, {
          filter: { kinds: ["Projects", "Library", "Clients", "Sessions", "Accounts"] },
        }),
        nothing,
      );
      assert.deepEqual(yield* readActivity(owner, { filter: { kinds: ["Accounts"] } }), nothing);

      const first = yield* readActivity(owner, { limit: 1 });
      assert.deepEqual(events(first), own.slice(0, 1));
      assert.equal(first.hasMore, true);

      const projects = yield* readActivity(admin, {
        filter: { kinds: ["Projects"], userIds: [adaId] },
      });

      assert.deepEqual(
        events(projects).map(({ event }) => event),
        ["ProjectDeleted", "ProjectChanged", "ProjectRenamed", "ProjectCreated"],
      );
      assert.deepEqual(
        yield* readActivity(admin, {
          filter: { kinds: ["Projects"], userIds: [yield* hub.userId("linus")] },
        }),
        nothing,
      );
    }),
  ),
);

test(
  "a Git run opens the same for everyone, and only a Git filter or its requester finds it",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { owner, admin, other, readActivity, as, dashboard } = hub;
      yield* hub.scan("orchard");

      const { batchId } = yield* dashboard.StartBatch(
        { request: { _tag: "Fetch", scope: { _tag: "All" } } },
        as(owner),
      );

      const open = (cookie: string) =>
        dashboard
          .WatchBatch({ batchId }, as(cookie))
          .pipe(Stream.runHead, Effect.map(Option.getOrThrow));

      const opened = yield* open(owner);
      assert.equal(opened.batch.requestedBy?.name, "ada");
      assert.deepEqual(yield* open(admin), opened);
      assert.deepEqual(yield* open(other), opened);

      const found = (filter: Parameters<typeof readActivity>[1]) =>
        readActivity(other, filter).pipe(Effect.map(({ entries }) => entries.length));

      assert.equal(yield* found({ filter: { kinds: ["Git"] } }), 1);
      assert.equal(yield* found({ filter: { kinds: ["Machines"] } }), 0);
      assert.equal(yield* found({ filter: { userIds: [yield* hub.userId("ada")] } }), 1);
      assert.equal(yield* found({ filter: { userIds: [yield* hub.userId("linus")] } }), 0);
    }),
  ),
);

test(
  "only an admin can cancel a run that a user couldn't have started",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { admin, as, dashboard, machineId } = hub;
      const user = yield* hub.signIn("mary", "user");
      yield* hub.agents
        .connect({
          machineId,
          capabilities: {
            allowedTiers: ["git", "cleanup"],
            policyReadable: true,
            updatesItself: false,
          },
        })
        .pipe(Effect.asVoid);
      yield* hub.scan("orchard");

      const fetch = yield* dashboard.StartBatch(
        { request: { _tag: "Fetch", scope: { _tag: "All" } } },
        as(admin),
      );

      const [copy] = (yield* dashboard
        .WatchBatch(fetch, as(admin))
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow))).runs;

      assert(copy);
      assert.equal(copy.run.state._tag, "Queued");
      yield* dashboard.Cancel({ target: { _tag: "Batch", batchId: fetch.batchId } }, as(user));
      yield* dashboard.Cancel({ target: { _tag: "Run", runId: copy.run.id } }, as(user));

      const archive = yield* dashboard.StartBatch(
        {
          request: {
            _tag: "Targeted",
            runs: [{ machineId, request: { _tag: "Archive", path: copy.run.path } }],
          },
        },
        as(admin),
      );

      const [run] = (yield* dashboard
        .WatchBatch(archive, as(admin))
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow))).runs;

      assert(run);
      assert.equal(run.run.state._tag, "Queued");
      const batch = { target: { _tag: "Batch", batchId: archive.batchId } } as const;
      const oneRun = { target: { _tag: "Run", runId: run.run.id } } as const;

      for (const target of [batch, oneRun]) {
        const refused = yield* Effect.flip(dashboard.Cancel(target, as(user)));
        assert.equal(refused._tag, "Forbidden");
        yield* dashboard.Cancel(target, as(admin));
      }
    }),
  ),
);

test(
  "pairing a machine is recorded under the person who created the code, the first time and again",
  liveEffect(() =>
    Effect.gen(function* () {
      const { admin, as, dashboard, pairing, readActivity } = yield* setup;
      const [machine] = demoMachines;
      assert(machine);
      const info = machineInfo(machine, yield* DateTime.now, "1.0.0");

      const first = yield* dashboard.CreatePairingOffer(
        { purpose: null, features: { repositories: true, sessions: true } },
        as(admin),
      );

      const { machineId } = yield* pairing.Pair({ code: first.code, info, suggestedRoots: [] });
      const again = yield* dashboard.CreatePairingOfferFor({ machineId }, as(admin));
      yield* pairing.Pair({ code: again.code, info, suggestedRoots: [] });

      assert.match(events(yield* readActivity(admin, { filter: { kinds: ["Machines"] } })), [
        { event: "MachinePaired", by: "grace" },
        { event: "MachinePaired", by: "grace" },
      ]);
    }),
  ),
);

test(
  "a log read up to an entry starts with that entry and leaves out anything newer",
  liveEffect(() =>
    Effect.gen(function* () {
      const { changePolling, readActivity, admin, scan, dashboard, as } = yield* setup;
      yield* changePolling(420);
      yield* changePolling(480);
      yield* scan("orchard");
      yield* dashboard.StartBatch(
        { request: { _tag: "Fetch", scope: { _tag: "All" } } },
        as(admin),
      );

      const all = yield* readActivity(admin);
      const [run, latest, earliest] = all.entries;
      assert(run?._tag === "Batch" && latest?._tag === "Event" && earliest);
      assert.deepEqual((yield* readActivity(admin, { before: latest.at })).entries, [
        latest,
        earliest,
      ]);
    }),
  ),
);

test(
  "an open log updates for its owner without telling anyone else that something happened",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { owner, other, dashboard, as } = hub;
      yield* hub.changePolling(420);
      const { client } = yield* hub.grant(owner, "edit");

      const watch = (cookie: string) =>
        dashboard
          .WatchActivity(
            {
              filter: { machineIds: [], repositoryKeys: [], outcomes: [], kinds: [], userIds: [] },
              limit: 10,
            },
            as(cookie),
          )
          .pipe(Stream.map(events), Stream.toPull);

      const ownerPages = yield* watch(owner);
      const otherPages = yield* watch(other);
      const [before] = yield* otherPages;
      yield* ownerPages;

      yield* hub.createProject(client, "Orchard");
      const [updated] = yield* ownerPages;
      assert.equal(updated[0]?.event, "ProjectCreated");

      yield* hub.changePolling(480);
      const [next] = yield* otherPages;
      assert.equal(before.length, 1);
      assert.deepEqual(
        next.map(({ event }) => event),
        ["PollingChanged", "PollingChanged"],
      );
    }),
  ),
);

test(
  "stopping collection from a machine is recorded once, for admins only",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, readActivity, owner, admin, as } = yield* setup;
      const stop = { machineId, tool: "claude-code", enabled: false } as const;
      yield* dashboard.SetSessionCollection(stop, as(admin));
      yield* dashboard.SetSessionCollection(stop, as(admin));

      assert.deepEqual(events(yield* readActivity(admin)), [
        { event: "SessionCollectionChanged", by: "grace", detail: null },
      ]);
      assert.deepEqual(events(yield* readActivity(owner)), []);
    }),
  ),
);

test(
  "a machine's purpose, links and features are recorded for everyone, once for each change",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, readActivity, owner, admin, as } = yield* setup;
      const purpose = { machineId, purpose: "network" } as const;
      const router = { name: "Router", address: "http://192.0.2.1" };
      const links = { machineId, links: [router] };
      const sessionsOff = { machineId, feature: "sessions", enabled: false } as const;
      yield* dashboard.SetMachinePurpose(purpose, as(admin));
      yield* dashboard.SetMachinePurpose(purpose, as(admin));
      yield* dashboard.SetMachineLinks(links, as(admin));
      yield* dashboard.SetMachineLinks({ machineId, links: [{ ...router }] }, as(admin));
      yield* dashboard.SetMachineFeature(sessionsOff, as(admin));
      yield* dashboard.SetMachineFeature(sessionsOff, as(admin));

      assert.deepEqual(events(yield* readActivity(owner)), [
        { event: "MachineFeatureChanged", by: "grace", detail: null },
        { event: "MachineLinksChanged", by: "grace", detail: null },
        { event: "MachinePurposeChanged", by: "grace", detail: null },
      ]);
    }),
  ),
);

test(
  "setting up a hub names its owner, without their password, email or code",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, auth, post } = yield* installation;
      const password = randomUUID();
      yield* auth.update((settings) => ({ ...settings, passwords: false }));

      const code = yield* createSetUpCode().pipe(Effect.provideService(AuthSettingsStore, auth));

      const account = { email: "ada@example.test", displayName: "Ada", password };
      assert.equal((yield* post("/auth/set-up", "", { ...account, code })).status, 200);
      const entries = yield* recordedEntries(sql);
      assert.deepEqual(
        entries.map(({ event, by }) => [event._tag, by?.name]),
        [
          ["AccountCreated", "Ada"],
          ["SignInMethodChanged", "Ada"],
        ],
      );
      assert.notContains(JSON.stringify(entries), password);
      assert.notContains(JSON.stringify(entries), "@");
      assert.notContains(JSON.stringify(entries), code);
    }),
  ),
);

test(
  "deleting an account removes its private entries and keeps what it did to shared things",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { admin, rpc, readActivity, as } = hub;
      const leaver = yield* hub.signIn("joan");
      yield* rpc(leaver, {
        _tag: "Create",
        projectId: randomUUID(),
        commandId: randomUUID(),
        name: "Orchard",
      });
      yield* hub.dashboard.UpdatePolling({ patch: { githubSeconds: 420 } }, as(leaver));
      yield* hub.dashboard.DeleteUser({ userId: yield* hub.userId("joan") }, as(admin));

      const page = yield* readActivity(admin);
      assert.deepEqual(events(page), [
        { event: "AccountDeleted", by: "grace", detail: null },
        { event: "PollingChanged", by: "joan", detail: null },
      ]);
      assert.match(page.entries[0], { event: { name: "joan" } });
    }),
  ),
);

test(
  "an entry and its change are saved together or not at all",
  liveEffect(() =>
    Effect.gen(function* () {
      const hub = yield* setup;
      const { owner, readActivity, sql } = hub;
      const { client } = yield* hub.grant(owner, "edit");
      yield* sql`create function refuse_entry() returns trigger language plpgsql as
        'begin raise exception ''refused''; end'`;
      yield* sql`create trigger refuse_entry before insert on hub_events
        for each row execute function refuse_entry()`;

      const refused = yield* hub.rpc(owner, {
        _tag: "IssueGrant",
        id: randomUUID(),
        label: "Laptop",
        access: "read",
        projects: "all",
      });

      assert.equal(refused.outcome, "StorageUnavailable");
      assert.equal((yield* sql`select 1 from project_grants`).length, 1);

      yield* sql`drop trigger refuse_entry on hub_events`;
      yield* hub.createProject(client, "Orchard");
      assert.deepEqual(
        events(yield* readActivity(owner)).map(({ event }) => event),
        ["ProjectCreated", "ClientConnected"],
      );
    }),
  ),
);

test(
  "All on collects only supported tools on a connected machine that allows sessions",
  liveEffect(() =>
    Effect.gen(function* () {
      const { agents, machines, dashboard, machineId, readActivity, admin, as, database } =
        yield* setup;

      const change = (enabled: boolean) =>
        dashboard.SetSessionCollection({ machineId, tool: "all", enabled }, as(admin));

      const enabledTools = machines
        .find(machineId)
        .pipe(
          Effect.map((machine) =>
            machine.sessionCollection.filter(({ enabled }) => enabled).map(({ tool }) => tool),
          ),
        );

      yield* change(false);
      assert.deepEqual(yield* enabledTools, []);

      const capabilities = {
        historyTools: ["codex", "pi"],
        policyReadable: true,
        updatesItself: false,
      };

      const allow = agents.advertise({
        machineId,
        capabilities: { ...capabilities, allowedTiers: ["sessions"] },
      });

      const deny = { machineId, capabilities: { ...capabilities, allowedTiers: [] } };

      yield* agents.connect(deny).pipe(Effect.asVoid);
      yield* allow;

      const [, blocked] = yield* overlapWrites(
        machines.findForChange(machineId),
        change(true).pipe(Effect.flip),
        agents.advertise(deny),
      ).pipe(Effect.provide(database));

      assert.deepEqual(yield* enabledTools, []);
      assert.equal(blocked._tag, "SessionCollectionUnavailable");
      yield* allow;
      const before = events(yield* readActivity(admin));
      yield* change(true);
      yield* change(true);
      assert.deepEqual(yield* enabledTools, ["codex", "pi"]);
      assert.equal(events(yield* readActivity(admin)).length, before.length + 2);
    }),
  ),
);

test(
  "a failure partway through All off rolls back every switch and audit entry",
  liveEffect(() =>
    Effect.gen(function* () {
      const { sql, machines, dashboard, machineId, admin, as, readActivity } = yield* setup;
      yield* sql`alter table machines add constraint refuse_second check (cardinality(uncollected_tools) < 2)`;

      const refused = yield* dashboard
        .SetSessionCollection({ machineId, tool: "all", enabled: false }, as(admin))
        .pipe(Effect.flip);

      assert.equal(refused._tag, "StorageUnavailable");
      assert((yield* machines.find(machineId)).sessionCollection.every(({ enabled }) => enabled));
      assert.deepEqual(events(yield* readActivity(admin)), []);
    }),
  ),
);

test(
  "All on reports that collection is unavailable when the machine goes offline",
  liveEffect(() =>
    Effect.gen(function* () {
      const { dashboard, machineId, admin, as } = yield* setup;
      yield* dashboard.SetSessionCollection({ machineId, tool: "all", enabled: false }, as(admin));

      const result = yield* dashboard
        .SetSessionCollection({ machineId, tool: "all", enabled: true }, as(admin))
        .pipe(Effect.flip);

      assert.equal(result._tag, "SessionCollectionUnavailable");
    }),
  ),
);
