import {
  Cache,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Queue,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { SqlClient } from "effect/sql";

import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { buildFleet } from "@fleetfrog/protocol/domain/buildFleet";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { expandHome, isWithin } from "@fleetfrog/protocol/domain/cloneDestination";
import { fleetChanges } from "@fleetfrog/protocol/domain/fleetChange";
import { githubPullPath } from "@fleetfrog/protocol/domain/github";
import { repositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import { machineRepositoryTotals } from "@fleetfrog/protocol/domain/repositoryTotals";

import { waitingForRelease } from "../agents/agentRelease.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { AgentUpdates } from "../agents/agentUpdates.ts";
import { fleetReading, GithubReadings } from "../github/githubReadings.ts";
import { hubCommit } from "../hubBuild.ts";
import { newerThanHub, ReleaseCheck } from "../installation/releaseCheck.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { PriceStore } from "../settings/priceStore.ts";
import { TailscaleReadings } from "../tailscale/tailscaleReadings.ts";
import { CheckoutStore } from "./checkoutStore.ts";
import { fleetForUsers } from "./fleetForUsers.ts";
import { fleetMachine } from "./fleetMachine.ts";

import type { DateTime } from "effect";

import type { FleetParts } from "@fleetfrog/protocol/domain/buildFleet";
import type { Checkout, PullRequest } from "@fleetfrog/protocol/domain/checkout";
import type { Fleet } from "@fleetfrog/protocol/domain/fleet";
import type { FleetChange } from "@fleetfrog/protocol/domain/fleetChange";
import type { RepositoryKey } from "@fleetfrog/protocol/domain/repositoryIdentity";
import type { Role } from "@fleetfrog/protocol/domain/user";

import type { Readings } from "../github/githubReadings.ts";
import type { StorageError } from "../persistence/storageFailure.ts";

const archiveCounts = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ total: Schema.Int })),
);

const noCheckouts: ReadonlyMap<string, Checkout> = new Map();

function showsTransfer({ identity, github }: Checkout) {
  if (!github || identity._tag !== "Remote" || identity.host !== "github.com") {
    return false;
  }

  const owner = identity.path.split("/")[0]?.toLowerCase();

  const differentOwner = (pull: Pick<PullRequest, "number" | "url">) => {
    const destination = githubPullPath(pull)?.split("/")[0];

    return destination !== undefined && destination !== owner;
  };

  return github.pullRequests.some(differentOwner) || github.mergedPullRequests.some(differentOwner);
}

function visibleCheckouts(
  checkouts: ReadonlyMap<string, Checkout>,
  agentTransfers: ReadonlySet<RepositoryKey>,
  readings: Readings,
) {
  if (!agentTransfers.size && !readings.repositories.size) {
    return checkouts;
  }

  let filtered: Map<string, Checkout> | undefined;

  for (const [path, checkout] of checkouts) {
    const key = repositoryKey(checkout.identity);
    const moved = agentTransfers.has(key);

    if (moved || readings.repositories.get(key)?.transferred) {
      filtered ??= new Map(checkouts);
      filtered.set(path, { ...checkout, github: null, ...(moved && { githubTransferred: true }) });
    }
  }

  return filtered ?? checkouts;
}

function fleetOverview(parts: FleetParts): FleetParts {
  return {
    ...parts,
    pullRequests: new Map(),
    machines: new Map(
      [...parts.machines].map(([id, { machine, checkouts }]) => [
        id,
        {
          machine: { ...machine, repositoryTotals: machineRepositoryTotals(checkouts.values()) },
          checkouts: noCheckouts,
        },
      ]),
    ),
  };
}

export type GitFleet = Fleet & {
  readonly hasOriginConflict: (machineId: string, checkout: Checkout) => boolean;
};

function gitFleet(fleet: Fleet, parts: FleetParts): GitFleet {
  const origins = new Map<string, string | null>();

  const archives = new Map<string, string>();

  for (const [id, { machine, checkouts }] of parts.machines) {
    if (machine.archiveFolder !== null) {
      archives.set(id, expandHome(machine.archiveFolder, machine.info.homeDirectory));
    }

    for (const checkout of checkouts.values()) {
      if (checkout.unavailable) {
        continue;
      }

      const clone = JSON.stringify([id, clonePath(checkout)]);
      const origin = JSON.stringify([repositoryKey(checkout.identity), checkout.originUrl]);
      origins.set(clone, origins.has(clone) && origins.get(clone) !== origin ? null : origin);
    }
  }

  return {
    ...fleet,
    repositories: fleet.repositories.flatMap((repository) => {
      const checkouts = repository.checkouts.filter(({ machineId, checkout }) => {
        const archive = archives.get(machineId);

        return archive === undefined || !isWithin(checkout.path, archive);
      });

      return checkouts.length ? [{ ...repository, checkouts }] : [];
    }),
    hasOriginConflict: (id, checkout) =>
      origins.get(JSON.stringify([id, clonePath(checkout)])) === null,
  };
}

export class FleetFeed extends Context.Service<
  FleetFeed,
  {
    readonly invalidate: Effect.Effect<void>;
    readonly current: (role: Role, fresh?: boolean) => Effect.Effect<Fleet, StorageError>;
    readonly withTailscaleReadAt: Effect.Effect<
      { readonly fleet: Fleet; readonly tailscaleReadAt: DateTime.Utc | null },
      StorageError
    >;
    readonly git: (role: Role, lock?: "plan" | "dispatch") => Effect.Effect<GitFleet, StorageError>;
    readonly watch: (role: Role) => Stream.Stream<Fleet, StorageError>;
    readonly changesFor: (
      role: Role,
      view: "overview" | "full",
    ) => Stream.Stream<FleetChange, StorageError>;
  }
>()("fleetfrog/FleetFeed") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const machines = yield* MachineStore;
      const groups = yield* MachineGroupStore;
      const checkouts = yield* CheckoutStore;
      const sessions = yield* AgentSessions;
      const agentUpdates = yield* AgentUpdates;
      const polling = yield* PollingStore;
      const cleanup = yield* CleanupStore;
      const automation = yield* AutomationStore;
      const prices = yield* PriceStore;
      const release = yield* ReleaseCheck;
      const github = yield* GithubReadings;
      const tailscale = yield* TailscaleReadings;

      const hubVersion = agentUpdates.targetVersion;

      const read = Effect.fnUntraced(function* (fresh?: boolean) {
        const { records, online, latest, agentRelease, fromGithub, fromTailscale, ...settings } =
          yield* Effect.all({
            records: machines.all,
            agentRelease: SubscriptionRef.get(agentUpdates.release),
            online: sessions.online,
            latest: SubscriptionRef.get(release.latest),
            fromGithub: SubscriptionRef.get(github),
            fromTailscale: SubscriptionRef.get(tailscale),
            groups: groups.all,
            polling: SubscriptionRef.get(polling.settings),
            cleanup: SubscriptionRef.get(cleanup.settings),
            automation: SubscriptionRef.get(automation.settings),
            prices: SubscriptionRef.get(prices.settings),
          });

        const tailscaleDevices = fromTailscale.reading?.devices ?? new Map();

        const known = yield* Effect.forEach(
          records,
          Effect.fnUntraced(function* (record) {
            const { id } = record;
            const machine = fleetMachine(record, online.get(id), tailscaleDevices);

            return [
              id,
              {
                machine:
                  waitingForRelease(agentRelease, machine.info) &&
                  agentBehindHub(machine, hubVersion)
                    ? { ...machine, waitingForRelease: true as const }
                    : machine,
                checkouts: machine.features.repositories
                  ? yield* checkouts.onMachine(id, fresh)
                  : noCheckouts,
              },
            ] as const;
          }),
          { concurrency: 4 },
        );

        const shown = new Set<RepositoryKey>();
        const agentTransfers = new Set<RepositoryKey>();

        for (const [, { checkouts: found }] of known) {
          for (const checkout of found.values()) {
            const key = repositoryKey(checkout.identity);

            if (checkout.placement._tag === "Repositories") {
              shown.add(key);
            }

            if (showsTransfer(checkout)) {
              agentTransfers.add(key);
            }
          }
        }

        const parts: FleetParts = {
          ...settings,
          hubVersion,
          hubCommit,
          newerVersion: newerThanHub(latest),
          machines: new Map(
            known.map(([id, { machine, checkouts: found }]) => [
              id,
              { machine, checkouts: visibleCheckouts(found, agentTransfers, fromGithub) },
            ]),
          ),
          pullRequests: new Map(
            [...fromGithub.repositories.keys()].flatMap((key) => {
              const reading =
                !shown.has(key) || agentTransfers.has(key) ? null : fleetReading(fromGithub, key);

              return reading ? [[key, reading] as const] : [];
            }),
          ),
        };

        const [archives] = yield* sql`select count(*)::int as total from shared_archives`.pipe(
          Effect.flatMap(archiveCounts),
        );

        const sharedArchiveCount = archives?.total ?? 0;

        const partsFor = {
          admin: Effect.succeed(sharedArchiveCount > 0 ? { ...parts, sharedArchiveCount } : parts),
          user: yield* Effect.cached(Effect.sync(() => fleetForUsers(parts))),
        };

        return {
          tailscaleReadAt: fromTailscale.reading?.readAt ?? null,
          full: partsFor,
          overview: {
            admin: yield* Effect.cached(Effect.map(partsFor.admin, fleetOverview)),
            user: yield* Effect.cached(Effect.map(partsFor.user, fleetOverview)),
          },
          fleet: {
            admin: yield* Effect.cached(Effect.map(partsFor.admin, (seen) => buildFleet(seen))),
            user: yield* Effect.cached(Effect.map(partsFor.user, (seen) => buildFleet(seen))),
          },
        };
      });

      const cache = yield* Cache.makeWith(() => read(), {
        capacity: 1,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
      });

      const latest = Cache.get(cache, undefined);
      const invalidations = yield* Queue.sliding<void>(1);
      const revision = yield* SubscriptionRef.make(0);

      const invalidate = Cache.invalidate(cache, undefined).pipe(
        Effect.andThen(Queue.offer(invalidations, undefined)),
        Effect.asVoid,
      );

      yield* Stream.fromQueue(invalidations).pipe(
        Stream.throttle({ cost: () => 1, units: 1, duration: "150 millis", strategy: "shape" }),
        Stream.runForEach(() => SubscriptionRef.update(revision, (n) => n + 1)),
        Effect.forkScoped,
      );

      yield* Stream.mergeAll(
        [
          sessions.changes.pipe(Stream.as(undefined)),
          SubscriptionRef.changes(agentUpdates.release).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(release.latest).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(github).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(tailscale).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(polling.settings).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(cleanup.settings).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(automation.settings).pipe(Stream.as(undefined)),
          SubscriptionRef.changes(prices.settings).pipe(Stream.as(undefined)),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.runForEach(() => invalidate),
        Effect.forkScoped,
      );

      const states = SubscriptionRef.changes(revision).pipe(
        Stream.mapEffect(() => latest),
        Stream.changesWith((previous, next) => previous === next),
      );

      return {
        invalidate,
        current: Effect.fn("FleetFeed.current")((role, fresh) =>
          Effect.flatMap(fresh ? read(true) : latest, ({ fleet }) => fleet[role]),
        ),
        withTailscaleReadAt: Effect.flatMap(latest, ({ fleet, tailscaleReadAt }) =>
          Effect.map(fleet.admin, (admin) => ({ fleet: admin, tailscaleReadAt })),
        ).pipe(Effect.withSpan("FleetFeed.withTailscaleReadAt")),
        git: Effect.fn("FleetFeed.git")(function* (role, lock) {
          if (lock === "dispatch") {
            yield* sql`lock table machines in exclusive mode`;
          } else if (lock === "plan") {
            yield* sql`select id from machines order by id for share`;
          }

          const snapshot = yield* lock ? read(true) : latest;

          return gitFleet(yield* snapshot.fleet[role], yield* snapshot.full.admin);
        }),
        watch: (role) => Stream.mapEffect(states, ({ fleet }) => fleet[role]),
        changesFor: (role, view) =>
          states.pipe(
            Stream.mapEffect((state) => state[view][role]),
            fleetChanges,
            Stream.withSpan("FleetFeed.changesFor"),
          ),
      };
    }),
  );
}
