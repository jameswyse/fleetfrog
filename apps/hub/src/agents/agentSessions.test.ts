import {
  DateTime,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  Logger,
  Option,
  Queue,
  Schedule,
  Scope,
  Stream,
  SubscriptionRef,
} from "effect";
import { Rpc } from "effect/rpc";
import { SqlClient } from "effect/sql";
import { TestClock } from "effect/testing";
import { assert, describe, test } from "ubqtest";

import { RunId } from "@fleetfrog/protocol/domain/activity";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { liveEffect, testEffect } from "@fleetfrog/testing/effectTest";

import { DashboardPresence } from "../dashboard/dashboardPresence.ts";
import { LiveUsage } from "../machines/liveUsage.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { AgentSessions } from "./agentSessions.ts";
import { InspectionRequests } from "./inspectionRequests.ts";
import { TestAgentSessions } from "./testAgentSessions.ts";

import type { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";

const studio = MachineId.make("aaaaaaaa-0000-4000-8000-000000000000");

const pairStudio = MachineStore.use((machines) =>
  machines.create({
    owner: null,
    purpose: null,
    features: { repositories: true, sessions: true },
    id: studio,
    tokenHash: "hash",
    info: {
      hostname: "studio",
      prettyName: null,
      platform: "darwin",
      homeDirectory: "/Users/dev",
      agentVersion: "0.0.1",
      agentRuntime: "rust",
      githubCli: { _tag: "Unavailable", reason: "" },
      system: null,
    },
    discoveryRoots: [],
    pairedAt: DateTime.makeUnsafe("2026-09-26T00:00:00.000Z"),
  }),
);

const connectPairedStudio = AgentSessions.use((sessions) =>
  sessions.connect({
    machineId: studio,
    capabilities: {
      allowedTiers: [],
      policyReadable: true,
      updatesItself: false,
    },
  }),
);

const connectStudio = pairStudio.pipe(Effect.andThen(connectPairedStudio));

const onlineSession = AgentSessions.use(({ online }) =>
  online.pipe(Effect.map((agents) => agents.get(studio)?.sessionId)),
);

const checkRequests = <A>(
  watch: Stream.Stream<unknown>,
  setting: (command: Extract<HubCommand, { _tag: "Configure" }>) => A,
) =>
  Effect.fnUntraced(function* (capabilities: Partial<AgentCapabilities>, expected: A[]) {
    const sessions = yield* AgentSessions;

    const commands = yield* sessions.connect({
      machineId: studio,
      capabilities: {
        allowedTiers: [],
        policyReadable: true,
        updatesItself: false,
        ...capabilities,
      },
    });

    const sent = yield* Stream.toQueue(commands, { capacity: "unbounded" });
    const received = [yield* Queue.take(sent)];
    const changes = expected.length > 1;

    yield* Effect.gen(function* () {
      const next = yield* Stream.toPull(watch);
      yield* next;

      if (changes) {
        received.push(yield* Queue.take(sent));
      } else {
        yield* sessions.reconfigure(studio);
      }
    }).pipe(Effect.scoped);

    yield* TestClock.adjust("10 seconds");

    if (changes) {
      received.push(yield* Queue.take(sent));
    }

    yield* sessions.disconnect(studio);

    received.push(...(yield* Stream.runCollect(Stream.fromQueue(sent))));

    assert.deepEqual(
      received.map((command) => (command._tag === "Configure" ? setting(command) : command)),
      expected,
    );
  });

describe("AgentSessions", () => {
  test(
    "reconnecting discards held live readings and full reports expire on the hub clock",
    testEffect(() =>
      Effect.gen(function* () {
        const sessions = yield* AgentSessions;
        const live = yield* LiveUsage;

        const lastReport = sessions.online.pipe(
          Effect.map((agents) => agents.get(studio)?.usageReport?.receivedAt),
        );

        const sample = live.watch.pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        const first = new Rpc.ServerClient(1);
        const second = new Rpc.ServerClient(2);

        const connect = (client: Rpc.ServerClient) =>
          Effect.asVoid(
            sessions.connect({
              machineId: studio,
              client,
              capabilities: { allowedTiers: [], policyReadable: true, updatesItself: false },
            }),
          );

        yield* pairStudio;
        yield* sessions.receivedUsage(studio, first);
        yield* connect(first);
        yield* sample;
        yield* live.record({ machineId: studio, usage: { cpuUsedShare: 0.5, memoryUsedBytes: 1 } });
        assert.equal((yield* sample).changed.length, 1);
        assert.equal(yield* lastReport, 0);

        yield* TestClock.adjust("1 second");
        yield* connect(second);
        assert.deepEqual((yield* sample).changed, []);
        yield* sessions.receivedUsage(studio, first);
        assert.equal(yield* lastReport, undefined);

        yield* sessions.receivedUsage(studio, second);
        assert.equal(yield* lastReport, 1000);

        for (let i = 0; i < 9; i++) {
          yield* TestClock.adjust("15 seconds");
          yield* sessions.heartbeat(studio);
        }

        assert((yield* onlineSession) !== undefined);
        assert.equal(yield* lastReport, undefined);
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "only sends package cache commands when the agent advertises support",
    testEffect(() =>
      Effect.gen(function* () {
        yield* pairStudio;
        const sessions = yield* AgentSessions;

        for (const support of [{}, { cleansPackageCaches: false }, { cleansPackageCaches: true }]) {
          const commands = yield* sessions.connect({
            machineId: studio,
            capabilities: {
              allowedTiers: ["cleanup"],
              policyReadable: true,
              updatesItself: false,
              ...support,
            },
          });

          const requests = [
            { _tag: "MeasurePackageCaches", requestId: "scan" },
            { _tag: "StopMeasuringPackageCaches", requestId: "scan" },
            { _tag: "CleanPackageCache", requestId: "cleanup", tool: "go", stamp: "a".repeat(64) },
          ] as const;

          for (const request of requests) {
            const sent = yield* sessions.send(studio, request);
            assert.equal(sent !== null, support.cleansPackageCaches === true);
          }

          yield* sessions.disconnect(studio);
          const messages = yield* Stream.runCollect(commands);
          assert.deepEqual(
            messages.filter((command) => requests.some((request) => request._tag === command._tag)),
            support.cleansPackageCaches ? [...requests] : [],
          );
        }
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "only sends guarded removals to an agent that checks disk measurements",
    testEffect(() =>
      Effect.gen(function* () {
        yield* pairStudio;
        const sessions = yield* AgentSessions;

        for (const support of [{}, { checksCleanup: true }]) {
          const commands = yield* sessions.connect({
            machineId: studio,
            capabilities: {
              allowedTiers: ["cleanup"],
              policyReadable: true,
              updatesItself: false,
              ...support,
            },
          });

          const sent = yield* sessions.send(studio, {
            _tag: "RunCleanup",
            runId: RunId.make("aaaaaaaa-0000-4000-8000-000000000001"),
            request: { _tag: "Archive", path: "/orchard" },
            target: {
              repositoryKey: RepositoryKey.make("root:abc"),
              folderId: "a",
              branch: "main",
              commit: "abc",
            },
          });

          yield* sessions.disconnect(studio);

          const messages = yield* Stream.runCollect(commands);
          assert.equal(sent !== null, "checksCleanup" in support);
          assert.equal(
            messages.some((command) => command._tag === "RunCleanup"),
            sent !== null,
          );
        }
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "configures a connected agent again only when its configuration changes",
    testEffect(() =>
      Effect.gen(function* () {
        const machines = yield* MachineStore;
        const sessions = yield* AgentSessions;
        const commands = yield* connectStudio;

        yield* sessions.reconfigure(studio);
        yield* sessions.reconfigure(studio);
        yield* machines.setDiscoveryRoots({ machineId: studio, roots: ["~/Projects"] });
        yield* sessions.reconfigure(studio);
        yield* sessions.disconnect(studio);

        const sent = yield* Stream.runCollect(commands);

        assert.deepEqual(
          sent.map((command) => (command._tag === "Configure" ? command.discoveryRoots : command)),
          [[], ["~/Projects"]],
        );
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "asks an agent for live usage only while a page shows it, and only when it can report it",
    testEffect(() =>
      Effect.gen(function* () {
        const live = yield* LiveUsage;
        yield* pairStudio;

        const check = checkRequests(live.watch, (command) => command.schedule.liveUsageSeconds);
        yield* check({ reportsLiveUsage: true }, [undefined, 2, undefined]);
        yield* check({}, [undefined]);
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "asks an agent for frequent Docker readings only while a page shows it, and only when it can report it",
    testEffect(() =>
      Effect.gen(function* () {
        const live = (yield* DashboardPresence).containers;
        yield* pairStudio;

        const check = checkRequests(live.watch, (command) => command.watchingContainers);
        yield* check({ reportsContainers: true, allowedTiers: ["containers"] }, [
          false,
          true,
          false,
        ]);
        yield* check({ reportsContainers: true }, [undefined]);
        yield* check({}, [undefined]);
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "asks an agent for Git status sooner than every 30 seconds only when it limits its own cost",
    testEffect(() =>
      Effect.gen(function* () {
        const sessions = yield* AgentSessions;
        const polling = yield* PollingStore;
        yield* pairStudio;
        yield* polling.update({ idleStatusSeconds: 10 });

        const paceOf = Effect.fnUntraced(function* (capabilities: Partial<AgentCapabilities>) {
          const commands = yield* sessions.connect({
            machineId: studio,
            capabilities: {
              allowedTiers: [],
              policyReadable: true,
              updatesItself: false,
              ...capabilities,
            },
          });

          yield* sessions.disconnect(studio);

          return (yield* Stream.runCollect(commands)).map((command) =>
            command._tag === "Configure" ? command.schedule.statusSeconds : command,
          );
        });

        assert.deepEqual(yield* paceOf({ pacesGitStatus: true }), [10]);
        assert.deepEqual(yield* paceOf({}), [30]);
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "tells an agent whether a dashboard is visible, whatever the intervals are",
    testEffect(() =>
      Effect.gen(function* () {
        const sessions = yield* AgentSessions;
        const polling = yield* PollingStore;
        const presence = yield* DashboardPresence;
        yield* polling.update({ idleStatusSeconds: 10, watchingStatusSeconds: 120 });

        const commands = yield* connectStudio;

        yield* SubscriptionRef.set(presence.watchers, 1);
        yield* sessions.reconfigure(studio);
        yield* sessions.disconnect(studio);

        const sent = yield* Stream.runCollect(commands);

        assert.deepEqual(
          sent.map((command) =>
            command._tag === "Configure" ? command.schedule.dashboardVisible : command,
          ),
          [false, true],
        );
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "tells a connected agent which sessions to stop collecting",
    testEffect(() =>
      Effect.gen(function* () {
        const machines = yield* MachineStore;
        const sessions = yield* AgentSessions;
        const commands = yield* connectStudio;

        yield* machines.setSessionCollection({ machineId: studio, tool: "codex", enabled: false });
        yield* sessions.reconfigure(studio);
        yield* sessions.disconnect(studio);

        const sent = yield* Stream.runCollect(commands);

        assert.deepEqual(
          sent.map((command) => (command._tag === "Configure" ? command.collectSessions : command)),
          [["codex", "claude-code"], ["claude-code"]],
        );
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "a machine whose features are off is asked for nothing, and gets its folders and agents back",
    testEffect(() =>
      Effect.gen(function* () {
        const machines = yield* MachineStore;
        const sessions = yield* AgentSessions;
        yield* pairStudio;
        yield* machines.setDiscoveryRoots({ machineId: studio, roots: ["~/Projects"] });
        yield* machines.setArchiveFolder({ machineId: studio, folder: "~/Archive" });
        yield* machines.setSessionCollection({ machineId: studio, tool: "codex", enabled: false });
        const commands = yield* connectPairedStudio;

        for (const enabled of [false, true]) {
          yield* machines.setFeature({ machineId: studio, feature: "repositories", enabled });
          yield* sessions.reconfigure(studio);
          yield* machines.setFeature({ machineId: studio, feature: "sessions", enabled });
          yield* sessions.reconfigure(studio);
        }

        yield* sessions.disconnect(studio);

        const [original, noRepositories, neither, noSessions, restored] =
          yield* Stream.runCollect(commands);

        assert.match(original, {
          discoveryRoots: ["~/Projects"],
          archiveFolder: "~/Archive",
          collectSessions: ["claude-code"],
        });
        assert.match(noRepositories, {
          discoveryRoots: [],
          archiveFolder: null,
          collectSessions: ["claude-code"],
        });
        assert.match(neither, {
          discoveryRoots: [],
          archiveFolder: null,
          collectSessions: [],
        });
        assert.match(noSessions, { discoveryRoots: ["~/Projects"], collectSessions: [] });
        assert.deepEqual(restored, original);
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );

  test(
    "replaces a connection without showing the agent offline in between",
    testEffect(() =>
      Effect.gen(function* () {
        const sessions = yield* AgentSessions;
        const firstScope = yield* Scope.fork(yield* Scope.Scope);
        const subscribed = yield* Deferred.make<void>();

        const shown = yield* sessions.changes.pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.map((agents) => agents.get(studio)?.sessionId ?? "offline"),
          Stream.take(3),
          Stream.runCollect,
          Effect.forkScoped,
        );

        yield* Deferred.await(subscribed);
        yield* pairStudio;

        const first = yield* connectPairedStudio.pipe(Scope.provide(firstScope));
        const original = yield* onlineSession;
        const second = yield* connectPairedStudio;
        const replacement = yield* onlineSession;

        assert(original !== undefined && replacement !== undefined);
        assert.deepEqual(yield* Fiber.join(shown), ["offline", original, replacement]);
        assert.notEqual(replacement, original);

        assert.deepEqual(
          (yield* Stream.runCollect(first)).map(({ _tag }) => _tag),
          ["Configure"],
        );

        yield* Scope.close(firstScope, Exit.void);

        assert.equal(yield* onlineSession, replacement);

        yield* sessions.refresh([studio]);
        yield* sessions.disconnect(studio);

        assert.deepEqual(
          (yield* Stream.runCollect(second)).map(({ _tag }) => _tag),
          ["Configure", "Refresh"],
        );
      }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
    ),
  );
});

test(
  "keeps expiring silent agents after a failed last-seen write",
  testEffect(() => {
    const writeFailed = Latch.makeUnsafe();

    const logger = Logger.layer([
      Logger.map(Logger.formatJson, (line) => {
        if (line.includes("The hub couldn't access its data.")) {
          writeFailed.openUnsafe();
        }
      }),
    ]);

    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* Effect.asVoid(connectStudio);
      yield* sql`alter table machines add constraint reject_seen check (last_seen_at is null)`;
      yield* TestClock.adjust("61 seconds");
      assert.equal(yield* onlineSession, undefined);
      yield* writeFailed.await;
      yield* sql`alter table machines drop constraint reject_seen`;
      yield* Effect.asVoid(connectPairedStudio);
      assert((yield* onlineSession) !== undefined);
      yield* TestClock.adjust("61 seconds");
      assert.equal(yield* onlineSession, undefined);
    }).pipe(Effect.scoped, Effect.provide(TestAgentSessions.pipe(Layer.provideMerge(logger))));
  }),
);

test(
  "agents get settings that changed while the database was failing",
  liveEffect(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const polling = yield* PollingStore;
      const commands = yield* connectStudio;

      yield* sql`create sequence refusals`;
      yield* sql`create function refuse_read() returns boolean language plpgsql as
        'begin perform nextval(''refusals''); raise exception ''disk full'' using errcode = ''53100''; end'`;
      yield* sql`alter table machines rename to stored_machines`;
      yield* sql`create view machines as select * from stored_machines where refuse_read()`;

      yield* polling.update({ discoverySeconds: 777 });
      yield* sql`select 1 from refusals where is_called`.pipe(
        Effect.repeat({
          until: (refused) => refused.length > 0,
          schedule: Schedule.spaced("10 millis"),
        }),
      );
      yield* sql`drop view machines`;
      yield* sql`alter table stored_machines rename to machines`;

      const configured = yield* commands.pipe(
        Stream.filter((sent) => sent._tag === "Configure"),
        Stream.map((sent) => sent.schedule.discoverySeconds),
        Stream.filter((seconds) => seconds === 777),
        Stream.runHead,
        Effect.timeoutOption("10 seconds"),
      );

      assert.equal(Option.getOrNull(Option.flatten(configured)), 777);
    }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
  ),
);

for (const returned of ["/requested", "/different"]) {
  test(
    `inspection of /requested with a reply for ${returned}`,
    testEffect(() =>
      Effect.gen(function* () {
        const inspections = yield* InspectionRequests;
        const commands = yield* connectStudio;

        const pending = yield* inspections
          .inspect({
            machineId: studio,
            path: "/repo",
            worktree: "/requested",
          })
          .pipe(Effect.forkScoped);

        const command = yield* commands.pipe(
          Stream.filter((sent) => sent._tag === "Inspect"),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );

        yield* inspections.answer({
          machineId: studio,
          requestId: command.requestId,
          result: {
            _tag: "WorktreeInspected",
            inspection: {
              path: returned,
              fingerprint: "abc",
              branch: null,
              locked: null,
              missing: null,
              changedFiles: 0,
              untrackedFiles: 0,
              unreachableCommits: 0,
              nestedRepository: null,
              sha: null,
              caches: [],
              ignored: { items: [], total: 0 },
            },
          },
        });
        const result = yield* Fiber.join(pending);
        assert.equal(result._tag, returned === "/requested" ? "WorktreeInspected" : "Failed");
      }).pipe(
        Effect.scoped,
        Effect.provide(InspectionRequests.layer.pipe(Layer.provideMerge(TestAgentSessions))),
      ),
    ),
  );
}

test(
  "the hub selects only enabled readers advertised by a newer agent",
  testEffect(() =>
    Effect.gen(function* () {
      yield* pairStudio;
      const sessions = yield* AgentSessions;

      const commands = yield* sessions.connect({
        machineId: studio,
        capabilities: {
          allowedTiers: [],
          policyReadable: true,
          updatesItself: false,
          historyTools: ["deepseek", "future"],
        },
      });

      const machines = yield* MachineStore;
      yield* machines.setSessionCollection({ machineId: studio, tool: "deepseek", enabled: false });
      yield* sessions.reconfigure(studio);
      yield* sessions.disconnect(studio);
      const sent = yield* Stream.runCollect(commands);
      assert.deepEqual(
        sent.map((command) => command._tag === "Configure" && command.collectSessions),
        [["deepseek"], []],
      );
    }).pipe(Effect.scoped, Effect.provide(TestAgentSessions)),
  ),
);
