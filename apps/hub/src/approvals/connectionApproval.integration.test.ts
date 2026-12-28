import { NodeFileSystem } from "@effect/platform-node";
import { DateTime, Effect, Fiber, Redacted, SubscriptionRef, type Schema } from "effect";
import { FetchHttpClient } from "effect/http";
import { assert, test } from "ubqtest";

import { MachineGroupId } from "@fleetfrog/protocol/domain/machineGroup";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { prepareBackupFolder } from "../backups/testBackupFolder.ts";
import { testStorage } from "../backups/testStorage.ts";
import { installation } from "../client/testInstallation.ts";
import { connect, reply as mcpReply } from "../client/testMcpClient.ts";
import { testGithub } from "../github/testGithub.ts";
import { testBoat } from "../sandboxes/boat/testBoat.ts";
import { testExeDev } from "../sandboxes/exeDev/testExeDev.ts";
import { testFly } from "../sandboxes/fly/testFly.ts";
import { fetchFrom, type TestProviders } from "../sandboxes/testSandboxReadings.ts";
import { clientSecret, testTailscale } from "../tailscale/testTailscale.ts";
import { approvalPage, receiptOf, waiting } from "./testApprovals.ts";

const setup = Effect.fnUntraced(function* (provider?: typeof fetch) {
  const hub = yield* provider
    ? installation.pipe(Effect.provideService(FetchHttpClient.Fetch, provider))
    : installation;

  const owner = yield* hub.signIn("owner");
  const admin = { headers: { cookie: owner } };
  const grant = yield* hub.grant(owner, "read");

  const allow = (revision: number, settingsWrite: boolean) =>
    hub.rpc(owner, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      settingsWrite,
    });

  assert.equal((yield* allow(1, true)).outcome, "Success");
  const page = approvalPage(hub, owner);
  const read = (area: string) => grant.client("Actions", { area });

  const ask = Effect.fnUntraced(function* (
    area: string,
    action: string,
    input: Schema.JsonObject = {},
  ) {
    const { revision } = yield* read(area);
    assert(revision);
    const reply = yield* grant.client("Act", { action, revision, input });
    const { requestId: id } = yield* receiptOf(reply);
    const shown = waiting(yield* page.show(id));
    assert.equal(shown.problem, null);

    const approve = (credential?: string, accessKeyId?: string) =>
      hub.dashboard.Approve(
        {
          id,
          revision: shown.revision,
          ...(credential && { credential: Redacted.make(credential) }),
          ...(accessKeyId && { accessKeyId: Redacted.make(accessKeyId) }),
        },
        admin,
      );

    return { id, shown, approve, reply };
  });

  const checkPrivate = Effect.fnUntraced(function* (...secrets: string[]) {
    const shared = JSON.stringify([
      yield* read("requests"),
      yield* hub.sql`select * from approval_requests`,
      yield* hub.sql`select row_to_json(e)::text from hub_events e`,
    ]);

    for (const value of secrets) {
      assert(!shared.includes(value));
    }
  });

  return { hub, admin, owner, grant, allow, page, read, ask, checkPrivate };
});

test(
  "only the owner can supply a token, and a replacement invalidates an open review",
  liveEffect(() => {
    const token = "github_pat_seed";
    const replacement = "github_pat_new";

    const { fetch } = testGithub(
      new Map([
        [token, "orchard"],
        [replacement, "orchard"],
      ]),
      new Map(),
    );

    return Effect.gen(function* () {
      const { ask, hub, grant, read, page, allow, checkPrivate } = yield* setup(fetch);
      const input = { owner: null };
      const request = yield* ask("github", "ConnectGithub", input);
      assert.equal((yield* ask("github", "ConnectGithub", input)).id, request.id);
      const other = yield* hub.signIn("visitor");
      assert.equal((yield* approvalPage(hub, other).show(request.id))._tag, "Missing");
      const revision = request.shown.revision;
      const headers = { authorization: "Bearer " + grant.env.FLEETFROG_TOKEN };
      assert.equal(
        (yield* Effect.flip(
          hub.dashboard.Approve(
            { id: request.id, revision, credential: Redacted.make(token) },
            { headers },
          ),
        ))._tag,
        "Denied",
      );
      assert.equal((yield* Effect.flip(request.approve()))._tag, "SettingRejected");
      assert.equal((yield* read("github")).current, null);
      assert.equal((yield* request.approve(token))._tag, "Finished");
      assert.equal((yield* request.approve(replacement))._tag, "Finished");
      assert.equal(
        (yield* hub.sql`select 1 from hub_events where event_json::json->>'_tag'='GithubConnected' and client_label='Workshop'`)
          .length,
        1,
      );
      const status = yield* read("github");
      assert.match(status.current, { connections: [{ owner: "gardener", login: "gardener" }] });
      assert(!JSON.stringify(status).includes(token));
      const disconnect = yield* ask("github", "DisconnectGithub", { disconnectOwner: "Gardener" });
      const replace = yield* ask("github", "ConnectGithub", { owner: "GARDENER" });
      assert.match(replace.shown.findings, { connected: true });
      assert.equal((yield* replace.approve(replacement))._tag, "Finished");
      assert.match((yield* read("github")).current, {
        connections: [{ owner: "gardener", login: "gardener" }],
      });
      const changed = waiting(yield* disconnect.approve());
      assert.notEqual(changed.revision, disconnect.shown.revision);
      assert.match(changed.findings, { changedSinceAsked: true });
      yield* checkPrivate(token, replacement);
      yield* allow(2, false);
      const blocked = waiting(yield* page.approve(disconnect.id, changed.revision));
      assert(blocked.problem);
      assert.equal(blocked.findings, null);
    });
  }),
);

test(
  "connection requests reject credential fields without echoing or saving them",
  liveEffect(() =>
    Effect.gen(function* () {
      const { grant, read, checkPrivate } = yield* setup();

      for (const [area, action, input] of [
        ["github", "ConnectGithub", { owner: null, token: clientSecret }],
        ["github", "ConnectGithub", { owner: "github_pat_example" }],
        ["tailscale", "ConnectTailscale", { connect: true, clientSecret }],
        ["sandboxes", "ConnectSandboxes", { provider: "boat", key: clientSecret }],
        ["backups", "ShowBackupKey", { showKey: true, secret: clientSecret }],
      ] as const) {
        const { revision } = yield* read(area);
        assert(revision);
        const error = yield* Effect.flip(grant.client("Act", { action, input, revision }));
        assert.equal(error._tag, "InvalidAction");
        assert(!JSON.stringify(error).includes(clientSecret));
      }

      assert.deepEqual((yield* read("requests")).current, []);
      yield* checkPrivate(clientSecret, "github_pat_example");
    }),
  ),
);

test(
  "Tailscale connects and disconnects with separate approvals",
  liveEffect(() =>
    Effect.gen(function* () {
      const { read, ask, checkPrivate } = yield* setup(testTailscale([]).fetch);
      assert.equal(
        (yield* (yield* ask("tailscale", "ConnectTailscale", { connect: true })).approve(
          clientSecret,
        ))._tag,
        "Finished",
      );
      const status = yield* read("tailscale");
      assert(status.current);
      assert(!JSON.stringify(status).includes(clientSecret));
      assert.equal(
        (yield* (yield* ask("tailscale", "DisconnectTailscale", { disconnect: true })).approve())
          ._tag,
        "Finished",
      );
      assert.equal((yield* read("tailscale")).current, null);
      yield* checkPrivate(clientSecret);
    }),
  ),
);

const setupSandboxes = Effect.fnUntraced(function* (providers: TestProviders) {
  const fetch = fetchFrom(providers);
  const context = yield* setup(fetch);

  const startReading = Effect.forkScoped(
    context.hub.keepReadingSandboxes.pipe(Effect.provideService(FetchHttpClient.Fetch, fetch)),
  );

  return { ...context, startReading };
});

test(
  "each sandbox provider needs approval, moving the group checks its current position",
  liveEffect(() => {
    const providers = {
      boat: testBoat("boat_seed", []),
      exeDev: testExeDev("exe1.seed", []),
      fly: testFly("fm2_seed", []),
    };

    return Effect.gen(function* () {
      const { ask, grant, read, admin, hub, page, checkPrivate, startReading } =
        yield* setupSandboxes(providers);

      yield* startReading;

      const id = MachineGroupId.make(crypto.randomUUID());
      yield* hub.dashboard.SaveMachineGroup(
        { group: { id, name: "Garden", icon: null, color: null }, machines: [] },
        admin,
      );
      const { revision } = yield* read("sandboxes");
      assert(revision);

      const place = (before: string | null) =>
        grant.client("Act", { action: "PlaceSandboxes", revision, input: { before } });

      yield* place(id);
      assert.match((yield* read("sandboxes")).current, { before: id });
      assert.equal((yield* Effect.flip(place(null)))._tag, "ActionChanged");

      const boat = yield* ask("sandboxes", "ConnectSandboxes", { provider: "boat" });
      const groups = yield* read("machine-groups");
      assert(groups.revision);
      yield* grant.client("Act", {
        action: "DeleteMachineGroup",
        revision: groups.revision,
        input: { groupId: id },
      });
      assert.match((yield* read("sandboxes")).current, { before: null });

      for (const provider of ["exeDev", "fly", "boat"] as const) {
        const { key } = providers[provider];

        const request =
          provider === "boat" ? boat : yield* ask("sandboxes", "ConnectSandboxes", { provider });

        assert.equal((yield* request.approve(key))._tag, "Finished");
        assert(!JSON.stringify(yield* read("sandboxes")).includes(key));

        if (provider !== "boat") {
          assert.equal(waiting(yield* page.show(boat.id)).revision, boat.shown.revision);
        }

        assert.equal(
          (yield* (yield* ask("sandboxes", "DisconnectSandboxes", {
            disconnectProvider: provider,
          })).approve())._tag,
          "Finished",
        );
        yield* checkPrivate(key);
      }
    });
  }),
);

test(
  "folder approval is bound to the attached drive, and a shared schedule change invalidates a pending run",
  { skip: process.platform !== "linux" && "Requires Linux mount information." },
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, ask, read, admin, grant } = yield* setup();
      const { fs, volume, marker } = yield* prepareBackupFolder(hub.backupFolder);
      const { identity } = yield* hub.dashboard.InspectBackupFolder(undefined, admin);

      const policy = {
        every: "day",
        hour: 3,
        timeZone: "Australia/Brisbane",
        keep: 3,
        keepDaily: 0,
        keepWeekly: 0,
        keepMonthly: 0,
        keepYearly: 0,
      };

      assert.match(
        (yield* grant.client("Actions", { area: "backups", target: "folder" })).current,
        { drive: { volume, identity } },
      );
      const add = yield* ask("backups", "SetBackupFolder", { volume, identity, ...policy });
      yield* fs.writeFileString(marker, "869fe7e0-7dae-49c3-ace2-01c7b6301130");
      assert.equal((yield* Effect.flip(add.approve()))._tag, "SettingRejected");
      yield* fs.writeFileString(marker, volume);
      assert.equal((yield* add.approve())._tag, "Finished");
      assert.match((yield* read("backups")).current, { mounted: { policy } });
      const stale = yield* ask("backups", "BackUpToFolder", { runFolder: true });
      const schedule = yield* ask("backups", "SetBackupSchedule", { ...policy, hour: 7 });
      assert.equal((yield* schedule.approve())._tag, "Finished");
      assert.equal((yield* stale.approve())._tag, "Waiting");
      const run = yield* ask("backups", "BackUpToFolder", { runFolder: true });
      assert.equal((yield* run.approve())._tag, "Finished");
      const disable = yield* ask("backups", "DisableBackupFolder", { disableFolder: true });
      assert.equal((yield* disable.approve())._tag, "Finished");
      const savedPolicy = { ...policy, hour: 7 };
      assert.match((yield* read("backups")).current, { savedPolicy });
      const reconnected = yield* ask("backups", "SetBackupFolder", { volume, identity, ...policy });
      assert.equal((yield* reconnected.approve())._tag, "Finished");
      assert.match((yield* read("backups")).current, { mounted: { policy: savedPolicy } });
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  ),
);

test(
  "the bucket keys and backup key stay out of approvals, client responses and audit entries",
  liveEffect(() =>
    Effect.gen(function* () {
      const { ask, read, hub, admin, grant, checkPrivate } = yield* setup();
      const { location } = yield* testStorage();
      const { endpoint, region, bucket, accessKeyId, secretAccessKey } = location;

      const settings = {
        endpoint,
        region,
        bucket,
        folder: null,
        every: "day",
        hour: 3,
        timeZone: "Australia/Brisbane",
        keep: 7,
        keepDaily: 0,
        keepWeekly: 4,
        keepMonthly: 6,
        keepYearly: 0,
      };

      const setupRequest = yield* ask("backups", "SetBackups", { ...settings, replaceKeys: true });
      assert.equal((yield* setupRequest.approve(secretAccessKey, accessKeyId))._tag, "Finished");
      assert.match((yield* read("backups")).current, { settings });
      const run = yield* ask("backups", "BackUpNow", { runNow: true });

      const edit = yield* ask("backups", "SetBackups", {
        ...settings,
        hour: 6,
        replaceKeys: false,
      });

      assert.equal((yield* edit.approve())._tag, "Finished");
      assert.equal((yield* run.approve())._tag, "Waiting");
      const fresh = yield* ask("backups", "BackUpNow", { runNow: true });
      assert.equal((yield* fresh.approve())._tag, "Finished");
      assert.match(
        (yield* grant.client("Actions", { area: "requests", target: fresh.id })).current,
        [{ state: "BackupRequested" }],
      );
      const enable = yield* ask("backups", "SetBackupEncryption", { encrypted: true });
      const { recipient, secret } = yield* hub.dashboard.ShowBackupKey(undefined, admin);
      assert.equal((yield* Effect.flip(enable.approve()))._tag, "SettingRejected");
      assert.equal(
        (yield* hub.dashboard.Approve(
          { id: enable.id, revision: enable.shown.revision, recipient },
          admin,
        ))._tag,
        "Finished",
      );
      const show = yield* ask("backups", "ShowBackupKey", { showKey: true });

      const visible = JSON.stringify([
        yield* read("backups"),
        show.shown,
        show.reply,
        yield* show.approve(),
      ]);

      for (const value of [secret, secretAccessKey, recipient, "accessKeyId"]) {
        assert(!visible.includes(value));
      }

      yield* checkPrivate(secret, secretAccessKey, recipient);
      const off = yield* ask("backups", "TurnOffBackups", { turnOff: true });
      assert.equal((yield* off.approve())._tag, "Finished");
      assert.match((yield* read("backups")).current, { settings: null });
    }),
  ),
);

test(
  "clients can read scheduled and running backups without provider error details",
  liveEffect(() =>
    Effect.gen(function* () {
      const { hub, read } = yield* setup();
      const at = "2026-12-28T03:00:00.000Z";
      const time = DateTime.makeUnsafe(at);

      yield* SubscriptionRef.set(hub.backups.progress, {
        next: time,
        running: { startedAt: time, sent: 10, checking: false },
        checked: { at: time },
        finished: { at: time, bytes: 100 },
        failed: { at: time, reason: "private provider detail" },
      });

      assert.deepEqual((yield* read("backups")).current, {
        settings: null,
        encrypted: false,
        next: at,
        running: { startedAt: at, sent: 10, checking: false },
        checked: { at },
        finished: { at, bytes: 100 },
        failed: { at },
      });
    }),
  ),
);

test(
  "only an admin settings client can request cloud readings without opening Fleet",
  liveEffect(() => {
    const boat = testBoat("boat_orchard", [
      {
        name: "sprout",
        awakeSince: "2026-12-05T08:00:00Z",
        dollars: 1.5,
        stopsAt: "2026-12-05T10:00:00Z",
      },
    ]);

    const fly = testFly("fm2_orchard", [
      { name: "trellis", status: "asleep", spendLimit: { month_spend_cents: 0 } },
    ]);

    const exeDev = testExeDev("exe1.orchard", []);
    const providers = { boat, exeDev, fly };

    return Effect.gen(function* () {
      const { hub, owner, grant, read, startReading } = yield* setupSandboxes(providers);

      for (const provider of ["boat", "exeDev", "fly"] as const) {
        yield* hub.dashboard.ConnectSandboxes(
          { provider, key: providers[provider].key },
          { headers: { cookie: owner } },
        );
      }

      exeDev.refuseWith(429);
      const member = yield* hub.signIn("member", "user");
      const ordinary = yield* hub.grant(member, "read");
      assert.equal(
        (yield* hub.rpc(member, {
          _tag: "Update",
          id: ordinary.id,
          revision: 1,
          label: "Trellis",
          historyRead: false,
          projects: "all",
          settingsWrite: true,
        })).outcome,
        "Success",
      );
      const limited = yield* hub.grant(owner, "read");
      const requests = () => boat.requests.length + fly.requests.length + exeDev.requests.length;
      const before = requests();

      for (const client of [ordinary, limited]) {
        assert.equal(
          (yield* Effect.flip(client.client("Actions", { area: "sandboxes" })))._tag,
          "Denied",
        );
      }

      assert.equal(requests(), before);

      yield* startReading;
      const { call } = yield* connect(grant.env);
      const answer = mcpReply(yield* call("actions-list", { area: "sandboxes" }));
      assert.match(answer, {
        current: {
          providers: [
            {
              provider: "boat",
              connected: true,
              read: true,
              failed: false,
              reading: {
                awake: [
                  {
                    name: "sprout",
                    createdBy: "morgan@example.com",
                    dollarsThisMonth: 1.5,
                    stops: { _tag: "At", time: "2026-12-05T10:00:00.000Z" },
                  },
                ],
              },
            },
            {
              provider: "exeDev",
              connected: true,
              failed: true,
              read: false,
              reading: null,
              failure: /asked the hub to wait/,
            },
            {
              provider: "fly",
              read: true,
              reading: { notAwake: [{ name: "trellis", state: "asleep", dollarsThisMonth: 0 }] },
            },
          ],
        },
      });

      for (const secret of [
        boat.key,
        exeDev.key,
        fly.key,
        "orchard-secret",
        "desktop-secret",
        "secret-process",
      ]) {
        assert.notContains(JSON.stringify(answer), secret);
      }

      const after = requests();
      assert(after > before);
      assert.deepEqual((yield* read("sandboxes")).current, answer.current);
      assert.equal(requests(), after);
    });
  }),
);

test(
  "a client cannot receive the previous account's rows if it disconnects while another provider is loading",
  liveEffect(() =>
    Effect.gen(function* () {
      const boat = testBoat("boat_seed", [
        { name: "greenhouse", awakeSince: "2026-12-05T08:00:00Z" },
      ]);

      const fly = testFly("fm2_seed", []);
      const started = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();

      const { hub, admin, read, startReading } = yield* setupSandboxes({
        boat,
        fly: {
          key: fly.key,
          fetch: async (input, init) => {
            if (fly.requests.length > 0) {
              started.resolve();
              await finish.promise;
            }

            return fly.fetch(input, init);
          },
        },
      });

      yield* startReading;
      yield* hub.dashboard.ConnectSandboxes({ provider: "boat", key: boat.key }, admin);
      assert(JSON.stringify((yield* read("sandboxes")).current).includes("greenhouse"));
      yield* hub.dashboard.ConnectSandboxes({ provider: "fly", key: fly.key }, admin);
      const pending = yield* Effect.forkScoped(Effect.result(read("sandboxes")));
      yield* Effect.promise(() => started.promise);
      const { requested } = yield* SubscriptionRef.get(hub.sandboxes.fly.readings);
      yield* requested.await;
      yield* hub.dashboard.DisconnectSandboxes({ provider: "boat" }, admin);
      finish.resolve();
      const result = yield* Fiber.join(pending);
      assert.notContains(JSON.stringify(result), "greenhouse");
      assert.match(result, { _tag: "Failure", failure: { _tag: "InvalidAction" } });
    }),
  ),
);
