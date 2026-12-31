import { Clock, Context, Effect, Fiber, Layer, Option, Stream } from "effect";

import { HubCommand } from "@fleetfrog/protocol/agent/rpcs";
import { allowsPermission, quotedPermission } from "@fleetfrog/protocol/domain/agentSettings";
import { cleanupMachineName } from "@fleetfrog/protocol/domain/containerCleanup";
import {
  PackageCacheResult,
  type CacheChoice,
  type CacheSelection,
} from "@fleetfrog/protocol/domain/packageCaches";

import { AuditLog } from "../activity/auditLog.ts";
import { AgentSessions, type OnlineAgent } from "../agents/agentSessions.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { PackageCacheQueries } from "./packageCaches.ts";

import type { MachineId } from "@fleetfrog/protocol/domain/machine";
import type { UserId } from "@fleetfrog/protocol/domain/user";

const rescan = "This scan is out of date. Scan the machine again.";
const failed = (message: string) => PackageCacheResult.cases.Failed.make({ message });
const skipped = (message: string) => PackageCacheResult.cases.Skipped.make({ message });
const scanLifetime = 24 * 60 * 60 * 1000;
const idleLimit = 5 * 60 * 1000;

interface ClientScan {
  readonly sessionId: string;
  readonly expiresAt: number;
  readonly fiber: Fiber.Fiber<PackageCacheResult>;
  readonly activity: { deadline: number };
}

const makeCacheActions = Effect.gen(function* () {
  const sessions = yield* AgentSessions;
  const queries = yield* PackageCacheQueries;
  const audit = yield* AuditLog;
  const feed = yield* FleetFeed;
  const scope = yield* Effect.scope;
  const pending = new Map<MachineId, Map<string, ClientScan>>();
  const scans = new Map<string, { selection: CacheSelection; expiresAt: number }>();

  const key = (
    owner: UserId,
    client: string | undefined,
    choice: Pick<CacheChoice, "machine" | "tool">,
  ) => JSON.stringify([owner, client, choice.machine, choice.tool]);

  const load = Effect.fnUntraced(function* (id: MachineId) {
    const { machines } = yield* feed.current("admin");
    const machine = machines.find((item) => item.id === id);
    const session = (yield* sessions.online).get(id);

    if (!machine || !session) {
      return { problem: "Reconnect the machine and scan again." };
    }

    if (!machine.features.repositories || !allowsPermission(session.capabilities, "repositories")) {
      return { problem: `Turn on ${quotedPermission("repositories")} on this machine first.` };
    }

    if (!session.capabilities.cleansPackageCaches) {
      return { problem: "Update the agent to clean up package caches." };
    }

    if (
      !session.capabilities.policyReadable ||
      !session.capabilities.allowedTiers.includes("cleanup")
    ) {
      return { problem: `Turn on ${quotedPermission("cleanup")} on this machine first.` };
    }

    return { problem: null, session, machineName: cleanupMachineName(machine, machines) };
  });

  const disconnected = (machine: MachineId, sessionId: string, message: string) =>
    sessions.changes.pipe(
      Stream.filter((online) => online.get(machine)?.sessionId !== sessionId),
      Stream.runHead,
      Effect.as(failed(message)),
    );

  const startScan = (machine: MachineId, session: OnlineAgent) =>
    queries
      .ask(
        machine,
        (requestId) =>
          sessions.send(
            machine,
            HubCommand.cases.MeasurePackageCaches.make({ requestId }),
            session.since,
          ),
        (requestId) =>
          sessions.send(
            machine,
            HubCommand.cases.StopMeasuringPackageCaches.make({ requestId }),
            session.since,
          ),
      )
      .pipe(
        Effect.raceFirst(
          disconnected(
            machine,
            session.sessionId,
            "The machine disconnected. Scan it again when it reconnects.",
          ),
        ),
      );

  const remember = Effect.fnUntraced(function* (
    machine: MachineId,
    session: OnlineAgent,
    owner: UserId,
    result: PackageCacheResult,
    request?: { client: string; expiresAt: number; isCurrent: () => boolean },
  ) {
    const client = request?.client;

    if (result._tag !== "Measured") {
      return result._tag === "Cleaned" ? failed("Scan the machine again.") : result;
    }

    const latest = yield* load(machine);

    if (latest.problem !== null) {
      return skipped(latest.problem);
    }

    if (latest.session.sessionId !== session.sessionId) {
      return skipped(rescan);
    }

    const now = yield* Clock.currentTimeMillis;

    if (request && (!request.isCurrent() || request.expiresAt <= now)) {
      return skipped(rescan);
    }

    for (const [id, entry] of scans) {
      if (entry.expiresAt <= now) {
        scans.delete(id);
      }
    }

    for (const tool of ["pnpm", "go"] as const) {
      scans.delete(key(owner, client, { machine, tool }));
    }

    if (new Set(result.caches.map((cache) => cache.tool)).size !== result.caches.length) {
      return failed("The machine returned duplicate caches. Scan again.");
    }

    for (const cache of result.caches) {
      if (!cache.blocked) {
        scans.set(key(owner, client, { machine, tool: cache.tool }), {
          selection: { machine, cache, sessionId: session.sessionId },
          expiresAt: request?.expiresAt ?? now + scanLifetime,
        });
      }
    }

    return result;
  });

  const measure = Effect.fn("PackageCaches.measure")(function* (machine: MachineId, owner: UserId) {
    const current = yield* load(machine);

    if (current.problem !== null) {
      return skipped(current.problem);
    }

    const result = yield* startScan(machine, current.session);

    return yield* remember(machine, current.session, owner, result);
  });

  const startClientScan = Effect.fnUntraced(function* (
    machine: MachineId,
    session: OnlineAgent,
    requests: Map<string, ClientScan>,
    now: number,
  ) {
    const activity = { deadline: now + idleLimit };

    const stopWhenIdle = Effect.gen(function* () {
      for (;;) {
        const remaining = activity.deadline - (yield* Clock.currentTimeMillis);

        if (remaining <= 0) {
          break;
        }

        yield* Effect.sleep(remaining);
      }

      for (const [id, request] of requests) {
        if (request.activity === activity) {
          requests.delete(id);
        }
      }

      return skipped(rescan);
    });

    const fiber = yield* startScan(machine, session).pipe(
      Effect.raceFirst(stopWhenIdle),
      Effect.forkIn(scope),
    );

    return { activity, sessionId: session.sessionId, expiresAt: now + scanLifetime, fiber };
  });

  const measureForClient = Effect.fn("PackageCaches.measureForClient")(function* (
    machine: MachineId,
    owner: UserId,
    client: string,
  ) {
    const current = yield* load(machine);

    if (current.problem !== null) {
      return skipped(current.problem);
    }

    const { session } = current;
    const now = yield* Clock.currentTimeMillis;
    const requests = pending.get(machine) ?? new Map<string, ClientScan>();
    pending.set(machine, requests);

    for (const [id, scan] of requests) {
      if (scan.sessionId !== session.sessionId || scan.expiresAt <= now) {
        requests.delete(id);
      }
    }

    const id = JSON.stringify([owner, client]);

    const request =
      requests.get(id) ??
      [...requests.values()].find((scan) => scan.fiber.pollUnsafe() === undefined) ??
      (yield* startClientScan(machine, session, requests, now));

    request.activity.deadline = now + idleLimit;
    requests.set(id, request);

    const result = yield* Fiber.join(request.fiber).pipe(Effect.timeoutOption("3 seconds"));

    if (Option.isNone(result)) {
      return {
        _tag: "Measuring",
        message:
          "Still measuring. List this machine's caches again within five minutes to keep the scan running.",
      } as const;
    }

    const answer = yield* remember(machine, session, owner, result.value, {
      client,
      expiresAt: request.expiresAt,
      isCurrent: () =>
        pending.get(machine) === requests && (requests.get(id) ?? request) === request,
    });

    if (requests.get(id) === request) {
      requests.delete(id);
    }

    return answer;
  });

  const check = Effect.fnUntraced(function* (selection: CacheSelection) {
    const current = yield* load(selection.machine);

    if (current.problem !== null) {
      return current;
    }

    if (current.session.sessionId !== selection.sessionId) {
      return { problem: rescan };
    }

    return current;
  });

  const select = Effect.fnUntraced(function* (choice: CacheChoice, owner: UserId, client?: string) {
    const id = key(owner, client, choice);
    const scan = scans.get(id);

    if (
      !scan ||
      choice.stamp !== scan.selection.cache.stamp ||
      scan.expiresAt <= (yield* Clock.currentTimeMillis)
    ) {
      return { problem: rescan };
    }

    const { selection } = scan;
    const current = yield* check(selection);

    if (current.problem !== null) {
      return current;
    }

    return { ...current, selection };
  });

  const run = Effect.fn("PackageCaches.run")(function* (
    selection: CacheSelection,
    owner: UserId,
    client?: string,
  ) {
    const current = yield* check(selection);

    if (current.problem !== null) {
      return skipped(current.problem);
    }

    const { machine, cache } = selection;
    const { tool, stamp } = cache;
    pending.delete(machine);

    for (const [id, scan] of scans) {
      if (scan.selection.machine === machine && scan.selection.cache.tool === tool) {
        scans.delete(id);
      }
    }

    const details = { machineId: machine, machineName: current.machineName, tool };
    const actor = yield* audit.person(owner);

    yield* audit.record({ _tag: "PackageCacheCleanupRequested", ...details }, actor, client);

    const outcome = yield* queries
      .ask(machine, (requestId) =>
        sessions.send(
          machine,
          HubCommand.cases.CleanPackageCache.make({ requestId, tool, stamp }),
          current.session.since,
        ),
      )
      .pipe(
        Effect.raceFirst(
          disconnected(
            machine,
            current.session.sessionId,
            "The machine disconnected. Check the cache before trying again.",
          ),
        ),
      );

    const result =
      outcome._tag === "Measured" ? failed("Check the audit log before trying again.") : outcome;

    yield* audit.record(
      { _tag: "PackageCacheCleanupFinished", ...details, outcome: result._tag },
      actor,
      client,
    );

    return result;
  });

  const clean = Effect.fn("PackageCaches.clean")(function* (choice: CacheChoice, owner: UserId) {
    const current = yield* select(choice, owner);

    if (current.problem !== null) {
      return skipped(current.problem);
    }

    const id = key(owner, undefined, choice);

    if (scans.get(id)?.selection !== current.selection) {
      return skipped(rescan);
    }

    scans.delete(id);

    return yield* run(current.selection, owner);
  }, Effect.uninterruptible);

  return { measure, measureForClient, select, check, run, clean };
});

export class PackageCacheActions extends Context.Service<
  PackageCacheActions,
  Effect.Success<typeof makeCacheActions>
>()("fleetfrog/PackageCacheActions") {
  static readonly layer = Layer.effect(this, makeCacheActions).pipe(
    Layer.provideMerge(PackageCacheQueries.layer),
  );
}
