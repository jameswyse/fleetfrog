import { Array, DateTime, Duration, Effect, Order, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { HistoryTool } from "@fleetfrog/protocol/domain/history";
import {
  creditsAndResetsAt,
  HeldLimits,
  HomeLimits,
  LimitsTurn,
  LimitTool,
} from "@fleetfrog/protocol/domain/limits";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { lockCollectionOwner } from "../history/lockCollectionOwner.ts";
import { JsonColumn } from "../persistence/database.ts";
import { planName } from "./planName.ts";

import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { HistoryReader } from "../history/visibleHistory.ts";

const askAgainAfter = Duration.minutes(10);
const longestRest = Duration.hours(1);

const readEvery = {
  codex: Duration.minutes(10),
  "claude-code": Duration.minutes(10),
  "grok-build": Duration.hours(1),
} satisfies Record<typeof LimitTool.Type, Duration.Duration>;

const keptFor = Duration.weeks(1);

const LimitsColumn = JsonColumn(Schema.Array(HeldLimits));
const encodeLimits = Schema.encodeSync(LimitsColumn);

const decodeMachines = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      machine: MachineId,
      uncollected: Schema.Array(HistoryTool),
      limits: Schema.NullOr(LimitsColumn),
    }),
  ),
);

const newestReading = Order.mapInput(
  DateTime.Order,
  ({ readAt }: { readonly readAt: DateTime.Utc }) => readAt,
);

const soonest = Order.mapInput(DateTime.Order, ({ due }: { readonly due: DateTime.Utc }) => due);

const isSameHome = (left: HomeLimits | HeldLimits, right: HomeLimits | HeldLimits) =>
  left.tool === right.tool && left.home === right.home;

function sharesAccount(left: HeldLimits, right: HeldLimits) {
  return (
    left === right ||
    (left.tool === right.tool &&
      left.reading !== null &&
      left.reading.account !== null &&
      left.reading.account === right.reading?.account)
  );
}

function settle(limits: HomeLimits, prior: HeldLimits | null, now: DateTime.Utc) {
  const { tool, home } = limits;
  const tried = { tool, home, triedAt: now, failures: 0, reading: null };

  return HomeLimits.match(limits, {
    Unchanged: () => prior,
    Read: (read) => ({
      ...tried,
      reading: { ...Struct.omit(read, ["_tag", "tool", "home"]), readAt: now },
    }),
    NoLimits: () => tried,
    Failed: () => ({
      ...tried,
      failures: (prior?.failures ?? 0) + 1,
      reading: prior?.reading ?? null,
    }),
  });
}

function restsUntil({ tool, triedAt, failures }: HeldLimits) {
  return DateTime.addDuration(
    triedAt,
    Duration.min(Duration.times(readEvery[tool], 2 ** failures), longestRest),
  );
}

function nextTurn(
  limits: HeldLimits,
  everyone: ReadonlyArray<{ readonly held: HeldLimits; readonly online: boolean }>,
  now: DateTime.Utc,
) {
  const sharing = everyone.filter(({ held }) => sharesAccount(limits, held));

  const ahead = sharing.filter(
    ({ held: other, online }) =>
      online &&
      DateTime.isLessThan(other.triedAt, limits.triedAt) &&
      DateTime.isLessThanOrEqualTo(restsUntil(other), now),
  );

  const lastTried = sharing.map(({ held }) => held.triedAt).reduce(DateTime.max, limits.triedAt);

  return DateTime.max(
    restsUntil(limits),
    DateTime.addDuration(lastTried, Duration.times(readEvery[limits.tool], ahead.length + 1)),
  );
}

export const recordLimits = Effect.fnUntraced(
  function* ({
    machine,
    homes,
    online,
  }: {
    readonly machine: MachineId;
    readonly homes: readonly HomeLimits[];
    readonly online: { readonly has: (machine: MachineId) => boolean };
  }) {
    const sql = yield* SqlClient.SqlClient;

    yield* sql`select pg_advisory_xact_lock(hashtextextended('limits:' || owner,0))
      from machines where id=${machine}`;

    const now = yield* DateTime.now;

    const permitted = yield* Effect.filter(LimitTool.literals, (tool) =>
      lockCollectionOwner(machine, tool).pipe(Effect.map((owner) => owner !== null)),
    );

    const machines = yield* sql`select id as machine,uncollected_tools as uncollected,
      limits_json as limits
    from machines where id=${machine} or owner=(select owner from machines where id=${machine})`.pipe(
      Effect.flatMap(decodeMachines),
    );

    const prior = machines.find((other) => other.machine === machine)?.limits ?? [];

    const reported = homes
      .filter(({ tool }) => permitted.includes(tool))
      .map((home) => ({
        home,
        held: settle(home, prior.find((held) => isSameHome(home, held)) ?? null, now),
      }));

    const held = reported.flatMap((home) => home.held ?? []);

    const everyone = [
      ...held.map((limits) => ({ held: limits, online: true })),
      ...machines
        .filter((other) => other.machine !== machine)
        .flatMap(({ machine: id, limits }) =>
          (limits ?? []).map((other) => ({ held: other, online: online.has(id) })),
        ),
    ];

    const [next] = Array.sort(
      reported.map((home) => ({
        ...home,
        due: home.held === null ? now : nextTurn(home.held, everyone, now),
      })),
      soonest,
    );

    const save = (limits: readonly HeldLimits[]) =>
      sql`update machines set limits_json=${encodeLimits(limits)} where id=${machine}`;

    if (next === undefined || DateTime.isGreaterThan(next.due, now)) {
      yield* save(held);

      const wait = next === undefined ? askAgainAfter : DateTime.distance(now, next.due);

      return LimitsTurn.cases.Wait.make({
        seconds: Math.ceil(Duration.toSeconds(Duration.min(wait, askAgainAfter))),
      });
    }

    const { tool, home } = next.home;

    yield* save([
      ...held.filter((other) => other !== next.held),
      { tool, home, failures: 0, reading: null, ...next.held, triedAt: now },
    ]);

    return LimitsTurn.cases.Read.make({ home: homes.indexOf(next.home) });
  },
  (recording) => SqlClient.SqlClient.use((sql) => sql.withTransaction(recording)),
);

export const readLimits = Effect.fnUntraced(function* (owner: UserId) {
  const sql = yield* SqlClient.SqlClient;
  const oldest = DateTime.subtractDuration(yield* DateTime.now, keptFor);

  const machines = yield* sql`select id as machine,uncollected_tools as uncollected,
      limits_json as limits
    from machines where owner=${owner} and limits_json is not null order by id`.pipe(
    Effect.flatMap(decodeMachines),
  );

  const readings = machines.flatMap(({ machine, uncollected, limits }) =>
    (limits ?? []).flatMap(({ tool, home, reading }) =>
      reading !== null &&
      !uncollected.includes(tool) &&
      DateTime.isGreaterThan(reading.readAt, oldest)
        ? [{ ...reading, tool, home, machine }]
        : [],
    ),
  );

  return LimitTool.literals.flatMap((tool) =>
    Object.values(
      Array.groupBy(
        readings.filter((reading) => reading.tool === tool),
        ({ account, machine, home }) => account ?? JSON.stringify([machine, home]),
      ),
    ).map((shared): AccountLimits => {
      const latest = Array.max(shared, newestReading);

      return {
        ...Struct.omit(latest, ["account", "machine", "home"]),
        plan: planName(tool, latest.plan),
        homes: Array.map(shared, ({ machine, home }) => ({ machine, home })),
      };
    }),
  );
});

export const readPlanLimits = Effect.fnUntraced(function* ({ owner, projects }: HistoryReader) {
  if (projects !== "all") {
    return yield* new Denied();
  }

  const accounts = yield* readLimits(owner);
  const now = yield* DateTime.now;

  return accounts.map((account, index) => ({
    ...Struct.omit(account, ["homes"]),
    ...creditsAndResetsAt(account, now.epochMilliseconds),
    accountNumber: index + 1,
    ageSeconds: Math.max(
      0,
      Math.floor((now.epochMilliseconds - account.readAt.epochMilliseconds) / 1000),
    ),
  }));
});
