import { randomUUID } from "node:crypto";

import {
  DateTime,
  Duration,
  Effect,
  Equal,
  FiberHandle,
  FiberMap,
  Latch,
  PubSub,
  Redacted,
  Schedule,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import { RpcClient } from "effect/rpc";

import { HubCommand, heartbeatSeconds, ScanReport } from "@fleetfrog/protocol/agent/rpcs";
import { ActionOutcome, ActionUpdate } from "@fleetfrog/protocol/domain/action";
import { isReportedPermission, settingProblem } from "@fleetfrog/protocol/domain/agentSettings";
import { affected } from "@fleetfrog/protocol/domain/containerControl";
import { DiskUseResult } from "@fleetfrog/protocol/domain/diskUse";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";

import { createFolder, inspect, inspectArchive, planAction } from "./demoActions.ts";
import { demoCodingAgents } from "./demoCodingAgents.ts";
import { demoContainers } from "./demoContainers.ts";
import { sampleDiskUse } from "./demoDiskUse.ts";
import { sampleLimits } from "./demoLimits.ts";
import { allowsDemoSkills, demoSkillsReport } from "./demoSkills.ts";
import { answerDemoThread, demoT3CodeVersion } from "./demoT3Code.ts";
import { demoT3Projects, hasDemoT3Code, startingT3Projects } from "./demoT3Projects.ts";
import { demoTransfers } from "./demoTransfers.ts";
import {
  machineInfo,
  renderCheckouts,
  renderTrash,
  sampleLiveUsage,
  sampleUsage,
} from "./demoWorld.ts";

import type { RpcGroup } from "effect/rpc";

import type { AgentRpcs } from "@fleetfrog/protocol/agent/rpcs";
import type { ActionRequest, AgentCapabilities, Tier } from "@fleetfrog/protocol/domain/action";
import type { RunId } from "@fleetfrog/protocol/domain/activity";
import type { T3ThreadAnswer } from "@fleetfrog/protocol/domain/t3Code";
import type { T3ProjectsReply, T3ProjectsRequest } from "@fleetfrog/protocol/domain/t3Projects";

import type { DemoWorld, SimMachine } from "./demoWorld.ts";

type AgentClient = RpcClient.RpcClient<RpcGroup.Rpcs<typeof AgentRpcs>>;

const isHubCommand = Schema.is(HubCommand);

const capabilities: AgentCapabilities = {
  historyTools: HistoryTool.literals,
  allowedTiers: ["git", "cleanup", "sessions"],
  policyReadable: true,
  updatesItself: false,
  refreshesLimits: true,
  reportsLiveUsage: true,
  pacesGitStatus: true,
  measuresDiskUse: true,
  checksCleanup: true,
  cleansPackageCaches: true,
  clearsRebuildable: true,
  sharedArchive: true,
  deletesArchives: true,
  checksGitState: true,
  checksDiscard: true,
  fastForwardsBranches: true,
};

const usageInterval = Duration.minutes(1);
const limitsInterval = Duration.minutes(10);
const limitsReadTime = Duration.seconds(2);
const demoT3CodeRetry = Duration.minutes(1);
const inspectionTime = Duration.millis(700);
const diskMeasuringTime = Duration.seconds(4);
const concurrentActions = 3;

export const runSimulatedAgent = Effect.fn("runSimulatedAgent")(function* (options: {
  readonly client: AgentClient;
  readonly token: string;
  readonly world: DemoWorld;
  readonly machine: SimMachine;
  readonly agentVersion: string;
  readonly worldChanged: PubSub.PubSub<void>;
}) {
  const { client, world, machine } = options;
  const transfer = demoTransfers();
  const headers = { authorization: `Bearer ${options.token}` };
  const runs = yield* FiberMap.make<RunId>();
  const diskMeasuring = yield* FiberHandle.make();
  const permits = yield* Semaphore.make(concurrentActions);
  const worldChanges = yield* PubSub.subscribe(options.worldChanged);

  let roots: ReadonlyArray<string> | null = null;
  let statusSeconds = 30;
  const liveUsageSeconds = yield* SubscriptionRef.make<number | null>(null);

  const started = yield* DateTime.now;
  let reading = demoContainers(machine.spec.key, started);

  const old = machine.spec.key === "nas";
  const management = !old && machine.spec.key !== "homelab";
  const sharing = ["macbook", "studio"].includes(machine.spec.key);
  const tiers = new Set<Tier>(capabilities.allowedTiers);

  if (management) {
    tiers.add("management");
  }

  if (machine.spec.key !== "dns-backup") {
    tiers.add("containers");
    tiers.add("container-control");

    if (!old) {
      tiers.add("container-cleanup");
    }
  }

  if (sharing) {
    tiers.add("send");
    tiers.add("receive");
  }

  const folders = {
    send: sharing ? ["/Users/demo/Projects"] : [],
    receive: sharing ? ["/Users/demo/Downloads"] : [],
    excluded: ["/Users/demo/Private"],
    library: machine.spec.key === "macbook" ? ["/Users/kit/Documents"] : [],
  };

  let revision = randomUUID();
  let menuBarVisible = true;

  const permissions = {
    repositories: true,
    "t3-projects": hasDemoT3Code(machine.spec.key) && machine.spec.key !== "studio",
    skills: allowsDemoSkills(machine.spec.key),
    "library-folders": folders.library.length > 0,
  };

  const t3Projects = demoT3Projects(startingT3Projects(machine));

  const answerT3Projects = (request: T3ProjectsRequest): T3ProjectsReply => {
    if (!permissions["t3-projects"]) {
      return { _tag: "Unavailable", reason: "NotAllowed" };
    }

    return hasDemoT3Code(machine.spec.key)
      ? t3Projects(request)
      : { _tag: "Unavailable", reason: "NotInstalled" };
  };

  const advertised = (): AgentCapabilities => ({
    ...capabilities,
    reportsContainers: true,
    controlsContainers: true,
    cleansContainers: true,
    readsContainerLogs: true,
    updatesServices: true,
    checksContainerUpdates: true,
    allowedTiers: [...tiers],
    ...(!old && {
      permissions: { ...permissions },
      settings: {
        revision,
        hasSend: Boolean(folders.send.length),
        hasReceive: Boolean(folders.receive.length),
        ...(folders.library.length > 0 && { hasLibrary: true }),
      },
    }),
    sendsProjectFiles: true,
    ...(!old && permissions["library-folders"] && { libraryFolders: [...folders.library] }),
    ...(machine.spec.platform === "darwin" && { menuBarVisible }),
  });

  const send = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    RpcClient.withHeaders(effect, headers).pipe(
      Effect.catch(() => Effect.logWarning("A demo agent couldn't reach the hub")),
    );

  const report = (scan: ScanReport) => send(client.Report({ report: scan }));

  const publish = Effect.gen(function* () {
    const now = yield* DateTime.now;

    const paths = [
      ...(roots ?? []),
      ...(machine.archiveFolder === null ? [] : [machine.archiveFolder]),
    ];

    yield* report(
      ScanReport.cases.Discovery.make({
        checkouts: renderCheckouts(machine, now),
        roots: paths.map((path) => ({ path, status: "Folder" as const })),
        completedAt: now,
      }),
    );
    yield* report(ScanReport.cases.Trash.make({ items: renderTrash(machine) }));
  });

  const update = (runId: RunId, change: ActionUpdate) =>
    send(client.ReportAction({ runId, update: change }));

  const runAction = Effect.fnUntraced(
    function* (runId: RunId, request: ActionRequest) {
      yield* update(runId, ActionUpdate.cases.Started.make({}));

      const preview = planAction({ world, machine, request, now: yield* DateTime.now });
      const pause = Duration.millis(preview.millis / (preview.progress.length + 1));

      for (const line of preview.progress) {
        yield* Effect.sleep(pause);
        yield* update(runId, ActionUpdate.cases.Progress.make({ line }));
      }

      yield* Effect.sleep(pause);

      const plan = planAction({ world, machine, request, now: yield* DateTime.now });

      if (
        request._tag === "DeleteArchive" &&
        !(yield* send(client.BeginArchiveDeletion({ runId })))
      ) {
        yield* update(
          runId,
          ActionUpdate.cases.Finished.make({
            outcome: ActionOutcome.cases.Failed.make({
              message: "Refresh the shared archive and try again.",
            }),
            output: [],
          }),
        );

        return;
      }

      if (plan.outcome._tag === "Succeeded" && plan.outcome.result._tag === "SharedArchived") {
        const confirmed = yield* send(
          client.RegisterArchive({ runId, record: plan.outcome.result.record }),
        );

        if (!confirmed) {
          yield* update(
            runId,
            ActionUpdate.cases.Finished.make({
              outcome: ActionOutcome.cases.Failed.make({
                message: "The hub couldn't confirm the archive.",
              }),
              output: [],
            }),
          );

          return;
        }
      }

      plan.apply();
      yield* update(
        runId,
        ActionUpdate.cases.Finished.make({ outcome: plan.outcome, output: plan.output }),
      );
      yield* publish;
    },
    permits.withPermits(1),
    (effect, runId) =>
      Effect.onInterrupt(effect, () =>
        update(
          runId,
          ActionUpdate.cases.Finished.make({
            outcome: ActionOutcome.cases.Cancelled.make({}),
            output: [],
          }),
        ),
      ),
  );

  const reportLimits = DateTime.now.pipe(
    Effect.flatMap((now) =>
      send(client.ReportLimits({ homes: sampleLimits(machine.spec, world.startedAt, now) })),
    ),
  );

  const followT3Code = (answer?: T3ThreadAnswer): Effect.Effect<void> =>
    send(
      client.ReportT3Code({ version: demoT3CodeVersion, ...(answer !== undefined && { answer }) }),
    ).pipe(
      Effect.flatMap((turn) => {
        if (turn?._tag === "Read") {
          return followT3Code(answerDemoThread(turn.thread));
        }

        return Effect.suspend(() => followT3Code()).pipe(
          Effect.delay(turn?._tag === "Wait" ? Duration.seconds(turn.seconds) : demoT3CodeRetry),
        );
      }),
    );

  const configured = yield* Latch.make(false);

  const reportSkills = send(client.ReadSkillList({})).pipe(
    Effect.flatMap((list) =>
      list
        ? send(client.ReportSkills({ report: demoSkillsReport(machine.spec.key, list) }))
        : Effect.void,
    ),
  );

  const handle = (command: HubCommand) =>
    HubCommand.match(command, {
      Configure: (next) => {
        const sameFolders =
          machine.archiveFolder === next.archiveFolder && Equal.equals(roots, next.discoveryRoots);

        roots = next.discoveryRoots;
        machine.archiveFolder = next.archiveFolder;
        statusSeconds = next.schedule.statusSeconds;

        return SubscriptionRef.set(liveUsageSeconds, next.schedule.liveUsageSeconds ?? null).pipe(
          Effect.andThen(configured.open),
          Effect.andThen(sameFolders ? Effect.void : publish),
          Effect.andThen(next.skills && permissions.skills ? reportSkills : Effect.void),
        );
      },
      Refresh: () => publish,
      RefreshLimits: () =>
        reportLimits.pipe(Effect.delay(limitsReadTime), Effect.forkScoped, Effect.asVoid),
      RunAction: ({ runId, request }) =>
        FiberMap.run(runs, runId, runAction(runId, request)).pipe(Effect.asVoid),
      RunCleanup: ({ runId, request }) =>
        FiberMap.run(runs, runId, runAction(runId, request)).pipe(Effect.asVoid),
      CancelAction: ({ runId }) => FiberMap.remove(runs, runId),
      CheckContainerUpdates: () =>
        Effect.gen(function* () {
          if (reading._tag !== "Ready") {
            return;
          }

          yield* send(
            client.ReportContainers({
              reading: { ...reading, inventory: { ...reading.inventory, checkingUpdates: true } },
            }),
          );
          yield* Effect.sleep("1 second");
          const checkedAt = yield* DateTime.now;

          const containers = reading.inventory.containers.map((c) =>
            c.update ? { ...c, update: { ...c.update, checkedAt } } : c,
          );

          reading = { _tag: "Ready", inventory: { ...reading.inventory, containers } };
          yield* send(client.ReportContainers({ reading }));
        }).pipe(Effect.forkScoped, Effect.asVoid),
      CancelContainerLogs: () => Effect.void,
      ReadContainerLogs: ({ requestId, window }) =>
        Effect.gen(function* () {
          const target =
            reading._tag === "Ready"
              ? reading.inventory.containers.find((c) => c.id === window.container)
              : undefined;

          const running = target?.state === "running";
          const now = DateTime.toEpochMillis(yield* DateTime.now);

          const end = Math.floor(
            Math.min(
              window.until ? Date.parse(window.until) - 1 : now,
              running ? now : DateTime.toEpochMillis(started) - 3600000,
            ) / 1000,
          );

          const entries = Array.from({ length: window.lines }, (_, i) => end - window.lines + 1 + i)
            .filter(
              (second) => target && (!window.since || second * 1000 > Date.parse(window.since)),
            )
            .map((second) => {
              const stderr = second % 9 === 0;

              const text = stderr
                ? "Retrying connection to cache in 2s"
                : ([
                    "GET /api/health 200 3ms",
                    "GET /api/projects 200 18ms",
                    "Saved 24 records",
                    "Finished syncing projects",
                    "GET /api/users 200 8ms",
                    "Connected to cache",
                    "GET /api/health 200 2ms",
                  ][second % 7] ?? "Ready");

              return { at: new Date(second * 1000).toISOString(), stderr, text };
            });

          yield* send(
            client.ReportContainerLogs({
              requestId,
              page: {
                entries: Redacted.make(entries),
                running,
                limited: false,
                problem: target ? null : "Missing",
              },
            }),
          );
        }),
      UpdateService: ({ requestId, request }) =>
        Effect.gen(function* () {
          const id = "review" in request ? request.review.id : request.id;
          const inventory = reading._tag === "Ready" ? reading.inventory : null;
          const c = inventory?.containers.find((row) => row.id === id);

          if (!inventory || !c) {
            return yield* send(
              client.ReportContainerControl({
                requestId,
                result: { changed: [], problem: "Check the service again." },
              }),
            );
          }

          const review = {
            id,
            name: c.name,
            tag: c.image,
            previous: c.imageId,
            target: "sha256:" + "74d91e36c2bd44ea".repeat(4),
            digest: "sha256:" + "ab1164e1".repeat(8),
            settings: id,
            volumes: c.volumes,
            files: {
              count: 1,
              paths: ["/etc/nginx/conf.d/site.conf"],
              fingerprint: "demo",
              runtime: { count: 1, paths: ["/uploads/photo.jpg"] },
            },
            changes: ["Env.NGINX_VERSION", "Env.NJS_VERSION"],
            shared: inventory.containers
              .filter((item) => item.image === c.image && item.id !== id)
              .map((item) => item.name),
          };

          if ("review" in request) {
            const checkedAt = yield* DateTime.now;

            const containers = inventory.containers.map((item) =>
              item.id === id
                ? {
                    ...item,
                    imageId: review.target,
                    update: { status: "current" as const, managedBy: null, checkedAt },
                  }
                : item,
            );

            reading = { _tag: "Ready", inventory: { ...inventory, containers } };
            yield* send(client.ReportContainers({ reading }));
          }

          return yield* send(
            client.ReportContainerControl({
              requestId,
              result: {
                problem: null,
                changed: "review" in request ? [c.name] : [],
                ...(request.action === "review" && { review }),
              },
            }),
          );
        }),
      CleanContainers: ({ requestId, items }) =>
        Effect.gen(function* () {
          const changed: string[] = [];

          if (reading._tag === "Ready") {
            const inventory = reading.inventory;

            const retain = (kind: string, id: string) => {
              const item = items.find((i) => i.kind === kind && i.id === id);

              if (item) {
                changed.push(item.name);
              }

              return !item;
            };

            reading = {
              _tag: "Ready",
              inventory: {
                containers: inventory.containers.filter((c) => retain("containers", c.id)),
                ...(inventory.imageBytes !== undefined && {
                  imageBytes: items.some((item) => item.kind === "images")
                    ? 750000000
                    : inventory.imageBytes,
                }),
                images: inventory.images.filter((c) => retain("images", c.id)),
                networks: inventory.networks.filter((c) => retain("networks", c.id)),
                volumes: inventory.volumes.filter((c) => retain("volumes", c.name)),
              },
            };
            yield* send(client.ReportContainers({ reading }));
          }

          yield* send(
            client.ReportContainerControl({ requestId, result: { changed, problem: null } }),
          );
        }),
      ControlContainers: ({ requestId, change }) =>
        Effect.gen(function* () {
          const changed: string[] = [];

          if (reading._tag === "Ready") {
            const containers = reading.inventory.containers.map((c) => {
              if (!change.members.some((m) => m.id === c.id) || !affected(change.action, c)) {
                return c;
              }

              changed.push(c.name);
              const { exitCode: _, stoppedAt: _stopped, ...existing } = c;

              return change.action === "stop"
                ? {
                    ...existing,
                    state: "exited",
                    health: null,
                    exitCode: 0,
                    stoppedAt: new Date().toISOString(),
                  }
                : { ...existing, state: "running", health: null };
            });

            reading = { _tag: "Ready", inventory: { ...reading.inventory, containers } };
            yield* send(client.ReportContainers({ reading }));
          }

          yield* send(
            client.ReportContainerControl({ requestId, result: { changed, problem: null } }),
          );
        }),
      AgentSettings: ({ requestId, operation, revision: expected }) =>
        Effect.gen(function* () {
          const problem = settingProblem(advertised(), expected, operation);

          if (problem || operation._tag === "Folders") {
            return yield* send(
              client.ReportAgentSettings({ requestId, problem, folders: problem ? null : folders }),
            );
          }

          switch (operation._tag) {
            case "Permission":
              if (isReportedPermission(operation.tier)) {
                permissions[operation.tier] = operation.allow;
              } else if (operation.allow) {
                tiers.add(operation.tier);
              } else {
                tiers.delete(operation.tier);
              }

              break;
            case "Include":
              folders.excluded = folders.excluded.filter((p) => p !== operation.path);
              break;
            case "Exclude":
              folders.excluded.push(operation.path);
              break;

            case "RemoveTransferFolder": {
              const tier = operation.receive ? "receive" : "send";
              folders[tier] = folders[tier].filter((p) => p !== operation.path);

              if (!folders[tier].length) {
                tiers.delete(tier);
              }

              break;
            }

            case "ShowInLibrary":
              folders.library = [...new Set([...folders.library, operation.path])].toSorted();
              permissions["library-folders"] = true;
              break;
            case "HideFromLibrary":
              folders.library = folders.library.filter((p) => p !== operation.path);
              permissions["library-folders"] = folders.library.length > 0;
              break;
          }

          revision = randomUUID();
          yield* send(client.Advertise({ capabilities: advertised() }));

          if (
            operation._tag === "Permission" &&
            operation.tier === "containers" &&
            operation.allow
          ) {
            yield* send(client.ReportContainers({ reading }));
          }

          if (operation._tag === "Permission" && operation.tier === "skills" && operation.allow) {
            yield* reportSkills;
          }

          return yield* send(
            client.ReportAgentSettings({ requestId, problem: null, folders: null }),
          );
        }),
      Transfer: ({ requestId, request }) =>
        send(client.ReportTransfer({ requestId, reply: transfer(request) })),
      ReadLibraryFolder: ({ requestId }) =>
        send(
          client.ReportLibraryFolder({
            requestId,
            reply: { _tag: "Failed", problem: "NotAllowed" },
          }),
        ),
      CreateFolder: ({ requestId, path }) =>
        send(client.ReportFolder({ requestId, outcome: createFolder(machine, path) })),
      T3Projects: ({ requestId, request }) =>
        send(client.ReportT3Projects({ requestId, reply: answerT3Projects(request) })),
      Inspect: ({ requestId, path, worktree, sharedArchive }) =>
        send(
          client.ReportInspection({
            requestId,
            result: sharedArchive
              ? inspectArchive(machine, path)
              : inspect(machine, { path, worktree }),
          }),
        ).pipe(Effect.delay(inspectionTime), Effect.forkScoped, Effect.asVoid),
      MeasurePackageCaches: ({ requestId }) => {
        const mac = machine.spec.platform === "darwin";
        const home = mac ? "/Users/river" : "/home/river";
        const local = mac ? home + "/Library/Caches" : home + "/.cache";
        const pnpm = mac ? home + "/Library/pnpm" : home + "/.local/share/pnpm";

        return send(
          client.ReportPackageCaches({
            requestId,
            result: {
              _tag: "Measured",
              caches: [
                {
                  tool: "pnpm",
                  version: "12.30.1",
                  path: pnpm + "/store/v11",
                  otherPaths: [local + "/pnpm", pnpm + "/package-manager-store"],
                  bytes: mac ? 7_200_000_000 : 12_600_000_000,
                  stamp: "a".repeat(64),
                },
                ...(mac
                  ? []
                  : [
                      {
                        tool: "go" as const,
                        version: "go1.26.8",
                        path: local + "/go-build",
                        otherPaths: [],
                        bytes: 3_800_000_000,
                        stamp: "b".repeat(64),
                      },
                    ]),
              ],
            },
          }),
        );
      },
      StopMeasuringPackageCaches: () => Effect.void,
      CleanPackageCache: ({ requestId, tool }) =>
        send(
          client.ReportPackageCaches({
            requestId,
            result:
              tool === "pnpm" && machine.spec.platform !== "darwin"
                ? {
                    _tag: "Skipped",
                    nowBytes: 12_600_000_000,
                    message: "Finish installs and builds on this machine, then scan again.",
                  }
                : { _tag: "Cleaned", nowBytes: tool === "pnpm" ? 3_200_000_000 : 0 },
          }),
        ),
      MeasureDiskUse: ({ requestId }) =>
        DateTime.now.pipe(
          Effect.flatMap((now) => {
            const use = sampleDiskUse(machine, now);

            return send(
              client.ReportDiskUse({
                requestId,
                result:
                  use === null
                    ? DiskUseResult.cases.Failed.make({ message: "This machine has no disk." })
                    : DiskUseResult.cases.Measured.make({ use }),
              }),
            );
          }),
          Effect.delay(diskMeasuringTime),
          FiberHandle.run(diskMeasuring),
          Effect.asVoid,
        ),
      StopMeasuringDiskUse: () => FiberHandle.clear(diskMeasuring),
      SetMenuBar: ({ visible }) => {
        menuBarVisible = visible;

        return send(client.Advertise({ capabilities: advertised() }));
      },
      Update: ({ version }) =>
        send(
          client.ReportUpdateFailure({
            version,
            message: "Demo machines can't update their agent.",
          }),
        ),
    });

  const sendHeartbeat = send(client.Heartbeat());

  const reportUsage = DateTime.now.pipe(
    Effect.flatMap((now) =>
      send(
        client.ReportUsage({
          usage: sampleUsage(machine.spec, now),
        }),
      ),
    ),
  );

  const reportLiveUsage = DateTime.now.pipe(
    Effect.flatMap((now) =>
      send(client.ReportLiveUsage({ usage: sampleLiveUsage(machine.spec, now) })),
    ),
  );

  yield* SubscriptionRef.changes(liveUsageSeconds).pipe(
    Stream.changes,
    Stream.switchMap((seconds) =>
      seconds === null
        ? Stream.empty
        : Stream.fromEffectSchedule(reportLiveUsage, Schedule.spaced(Duration.seconds(seconds))),
    ),
    Stream.runDrain,
    Effect.forkScoped,
  );

  if (machine.spec.key !== "dns-backup") {
    yield* configured
      .whenOpen(
        Effect.suspend(() => send(client.ReportContainers({ reading }))).pipe(
          Effect.repeat(Schedule.spaced("5 minutes")),
        ),
      )
      .pipe(Effect.forkScoped);
  }

  yield* sendHeartbeat.pipe(
    Effect.repeat(Schedule.spaced(Duration.seconds(heartbeatSeconds))),
    Effect.forkScoped,
  );

  yield* reportLimits.pipe(Effect.repeat(Schedule.spaced(limitsInterval)), Effect.forkScoped);

  yield* send(client.ReportCodingAgents({ programs: demoCodingAgents(machine.spec.key) }));

  if (hasDemoT3Code(machine.spec.key)) {
    yield* followT3Code().pipe(Effect.forkScoped);
  }

  yield* configured
    .whenOpen(reportUsage.pipe(Effect.repeat(Schedule.spaced(usageInterval))))
    .pipe(Effect.forkScoped);

  yield* Effect.suspend(() => Effect.sleep(Duration.seconds(statusSeconds))).pipe(
    Effect.andThen(DateTime.now),
    Effect.flatMap((now) =>
      report(ScanReport.cases.Status.make({ changed: [], removedPaths: [], completedAt: now })),
    ),
    Effect.forever,
    Effect.forkScoped,
  );

  yield* Stream.fromSubscription(worldChanges).pipe(
    Stream.runForEach(() => publish),
    Effect.forkScoped,
  );

  const now = yield* DateTime.now;

  return yield* client
    .Connect(
      {
        info: machineInfo(machine.spec, now, old ? "1.3.0" : options.agentVersion),
        capabilities: advertised(),
      },
      { headers },
    )
    .pipe(
      Stream.runForEach((received) => (isHubCommand(received) ? handle(received) : Effect.void)),
    );
}, Effect.scoped);
