import { createHash, createHmac, randomBytes } from "node:crypto";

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
import { UserId } from "@fleetfrog/protocol/domain/user";

import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { lockCollectionOwner } from "../history/lockCollectionOwner.ts";
import { sharesSessions } from "../machines/machineFeatures.ts";
import { JsonColumn } from "../persistence/database.ts";
import { readPastResets, recordResets } from "./limitResets.ts";
import { planName } from "./planName.ts";

import type { Statement } from "effect/sql";

import type { AgentCapabilities } from "@fleetfrog/protocol/domain/action";
import type { AccountLimits, LimitsCheck, LimitsReading } from "@fleetfrog/protocol/domain/limits";

import type { HistoryReader } from "../history/visibleHistory.ts";

const askAgainAfter = Duration.minutes(10);
const longestRest = Duration.hours(1);

const readEvery = {
  codex: Duration.minutes(10),
  "claude-code": Duration.minutes(10),
  "grok-build": Duration.hours(1),
  antigravity: Duration.minutes(10),
} satisfies Record<typeof LimitTool.Type, Duration.Duration>;

const keptFor = Duration.weeks(1);

const shortestRefreshGap = Duration.minutes(1);

const answerWithin = {
  asked: Duration.minutes(2),
  reading: Duration.minutes(1),
} satisfies Record<NonNullable<HeldLimits["pending"]>["step"], Duration.Duration>;

export type OnlineMachines = ReadonlyMap<
  MachineId,
  { readonly capabilities: Pick<AgentCapabilities, "refreshesLimits"> }
>;

export const LimitsColumn = JsonColumn(Schema.Array(HeldLimits));
const encodeLimits = Schema.encodeSync(LimitsColumn);

const decodeMachines = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      machine: MachineId,
      owner: Schema.NullOr(UserId),
      uncollected: Schema.Array(HistoryTool),
      limits: Schema.NullOr(LimitsColumn),
    }),
  ),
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
      reading: {
        ...Struct.omit(read, ["_tag", "tool", "home", "checkedAt"]),
        readAt: DateTime.min(read.checkedAt ?? now, now),
      },
    }),
    NoLimits: () => tried,
    Failed: () => ({
      ...tried,
      failures: (prior?.failures ?? 0) + 1,
      reading: prior?.reading ?? null,
    }),
  });
}

function hasPending({ pending }: HeldLimits, now: DateTime.Utc) {
  return (
    pending !== undefined &&
    DateTime.isGreaterThan(DateTime.addDuration(pending.since, answerWithin[pending.step]), now)
  );
}

function lastTried({ triedAt, pending }: HeldLimits) {
  return pending === undefined ? triedAt : DateTime.max(triedAt, pending.since);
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
  if (limits.pending?.step === "asked" && hasPending(limits, now)) {
    return limits.pending.since;
  }

  const sharing = everyone.filter(({ held }) => sharesAccount(limits, held));

  const ahead = sharing.filter(
    ({ held: other, online }) =>
      online &&
      DateTime.isLessThan(other.triedAt, limits.triedAt) &&
      DateTime.isLessThanOrEqualTo(restsUntil(other), now),
  );

  const accountLastTried = sharing
    .map(({ held }) => (hasPending(held, now) ? lastTried(held) : held.triedAt))
    .reduce(DateTime.max, limits.triedAt);

  return DateTime.max(
    restsUntil(limits),
    DateTime.addDuration(
      accountLastTried,
      Duration.times(readEvery[limits.tool], ahead.length + 1),
    ),
  );
}

function accountId(machine: MachineId, home: string, { account }: LimitsReading) {
  return (
    account ??
    createHash("sha256")
      .update(JSON.stringify([machine, home]))
      .digest("hex")
  );
}

const lockLimits = (machines: Statement.Fragment) =>
  SqlClient.SqlClient.use(
    (sql) =>
      sql`select pg_advisory_xact_lock(hashtextextended('limits:' || owner,0)) from machines where ${machines}`,
  );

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

    yield* lockLimits(sql`id=${machine}`);

    const now = yield* DateTime.now;

    const permitted = yield* Effect.filter(LimitTool.literals, (tool) =>
      lockCollectionOwner(machine, tool, "limits").pipe(Effect.map((owner) => owner !== null)),
    );

    const machines = yield* sql`select id as machine,owner,uncollected_tools as uncollected,
      limits_json as limits
    from machines where id=${machine} or owner=(select owner from machines where id=${machine})`.pipe(
      Effect.flatMap(decodeMachines),
    );

    const reporter = machines.find((other) => other.machine === machine);
    const owner = reporter?.owner;
    const prior = reporter?.limits ?? [];

    if (owner) {
      yield* sql.afterCommit(ChangeNotices.use((notices) => notices.publish(owner, ["limits"])));
    }

    const reported = homes
      .filter(({ tool }) => permitted.includes(tool))
      .map((home) => {
        const last = prior.find((held) => isSameHome(home, held)) ?? null;

        return { home, askedAt: last?.pending?.since ?? null, held: settle(home, last, now) };
      });

    if (owner) {
      for (const { home, askedAt, held } of reported) {
        if (home._tag === "Read" && held?.reading) {
          yield* recordResets({
            owner,
            tool: home.tool,
            account: accountId(machine, home.home, held.reading),
            askedAt: home.checkedAt ? null : askedAt,
            reading: held.reading,
          });
        }
      }
    }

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

    const asking: HeldLimits = {
      tool,
      home,
      failures: 0,
      reading: null,
      ...next.held,
      triedAt: now,
      pending: { step: "reading", since: now },
    };

    yield* save(
      next.held === null
        ? [...held, asking]
        : held.map((other) => (other === next.held ? asking : other)),
    );

    return LimitsTurn.cases.Read.make({ home: homes.indexOf(next.home) });
  },
  (recording) => SqlClient.SqlClient.use((sql) => sql.withTransaction(recording)),
);

const readAccounts = Effect.fnUntraced(function* (owner: UserId, now: DateTime.Utc) {
  const sql = yield* SqlClient.SqlClient;
  const oldest = DateTime.subtractDuration(now, keptFor);

  const machines = yield* sql`select id as machine,owner,uncollected_tools as uncollected,
      limits_json as limits
    from machines where owner=${owner} and ${sharesSessions(sql, "machines")} and limits_json is not null order by id`.pipe(
    Effect.flatMap(decodeMachines),
  );

  const homes = machines.flatMap(({ machine, uncollected, limits }) =>
    (limits ?? []).flatMap((held) =>
      held.reading !== null && !uncollected.includes(held.tool)
        ? [{ machine, held, reading: held.reading }]
        : [],
    ),
  );

  const accounts = LimitTool.literals.flatMap((tool) =>
    Object.values(
      Array.groupBy(
        homes.filter(({ held }) => held.tool === tool),
        ({ machine, held, reading }) => accountId(machine, held.home, reading),
      ),
    ).filter((shared) =>
      shared.some(({ reading }) => DateTime.isGreaterThan(reading.readAt, oldest)),
    ),
  );

  return { machines, accounts };
});

type AccountHomes = Effect.Success<ReturnType<typeof readAccounts>>["accounts"][number];

const newestReading = Order.mapInput(
  DateTime.Order,
  ({ reading }: AccountHomes[number]) => reading.readAt,
);

const newestTry = Order.mapInput(DateTime.Order, ({ held }: AccountHomes[number]) =>
  lastTried(held),
);

const mostReliable = Order.combine(
  Order.mapInput(Order.Number, ({ held }: AccountHomes[number]) => held.failures),
  Order.flip(newestReading),
);

function refreshable(homes: AccountHomes, online: OnlineMachines) {
  return homes.filter(({ machine }) => online.get(machine)?.capabilities.refreshesLimits === true);
}

function checkOf(homes: AccountHomes, online: OnlineMachines, now: DateTime.Utc): LimitsCheck {
  const reachable = homes.filter(({ machine }) => online.has(machine));

  if (reachable.some(({ held }) => hasPending(held, now))) {
    return "reading";
  }

  if (reachable.length === 0) {
    return "machine-offline";
  }

  if (refreshable(homes, online).length === 0) {
    return "agent-outdated";
  }

  const { failures, pending } = Array.max(homes, newestTry).held;

  return failures > 0 || pending !== undefined ? "failed" : "ready";
}

function latestReading(homes: AccountHomes) {
  const { held, reading } = Array.max(homes, newestReading);

  return {
    tool: held.tool,
    ...Struct.omit(reading, ["account"]),
    plan: planName(held.tool, reading.plan),
  };
}

const limitsKey = randomBytes(32);

function accountOf({ machine, held, reading }: AccountHomes[number]) {
  return [held.tool, accountId(machine, held.home, reading)] as const;
}

function accountKey(owner: UserId, home: AccountHomes[number]) {
  return createHmac("sha256", limitsKey)
    .update(JSON.stringify([owner, ...accountOf(home)]))
    .digest("base64url");
}

export const readMenuAccounts = Effect.fnUntraced(function* (
  owner: UserId,
  online: OnlineMachines,
  now: DateTime.Utc,
) {
  const { accounts } = yield* readAccounts(owner, now);

  return accounts.flatMap((homes) => {
    const { windows, plan, readAt } = latestReading(homes);

    if (!Array.isReadonlyArrayNonEmpty(windows)) {
      return [];
    }

    const [tool, account] = accountOf(homes[0]);

    return [{ tool, account, plan, readAt, windows, check: checkOf(homes, online, now) }];
  });
});

export const readLimits = Effect.fnUntraced(function* (owner: UserId, online: OnlineMachines) {
  const now = yield* DateTime.now;
  const { accounts } = yield* readAccounts(owner, now);
  const pastResets = yield* readPastResets(owner, now);

  return accounts.map((homes): AccountLimits => ({
    key: accountKey(owner, homes[0]),
    ...latestReading(homes),
    pastResets: pastResets(...accountOf(homes[0])),
    check: checkOf(homes, online, now),
    homes: Array.map(homes, ({ machine, held: { home } }) => ({ machine, home })),
  }));
});

export const askForLimits = Effect.fnUntraced(function* (owner: UserId, online: OnlineMachines) {
  const sql = yield* SqlClient.SqlClient;

  yield* lockLimits(sql`owner=${owner}`);

  const now = yield* DateTime.now;
  const { machines, accounts } = yield* readAccounts(owner, now);
  const latestTry = DateTime.subtractDuration(now, shortestRefreshGap);

  const asked = new Map<HeldLimits, HeldLimits>();
  const chosen = new Set<MachineId>();

  for (const homes of accounts) {
    const [best] = Array.sort(refreshable(homes, online), mostReliable);

    if (
      best === undefined ||
      checkOf(homes, online, now) === "reading" ||
      homes.some(({ held }) => DateTime.isGreaterThan(held.triedAt, latestTry))
    ) {
      continue;
    }

    chosen.add(best.machine);

    for (const { held } of homes) {
      asked.set(
        held,
        held === best.held
          ? { ...held, pending: { step: "asked", since: now } }
          : Struct.omit(held, ["pending"]),
      );
    }
  }

  yield* Effect.forEach(
    machines.filter(({ limits }) => limits?.some((held) => asked.has(held))),
    ({ machine, limits }) =>
      sql`update machines set limits_json=${encodeLimits((limits ?? []).map((held) => asked.get(held) ?? held))}
        where id=${machine}`,
    { discard: true },
  );

  return [...chosen];
});

export const readPlanLimits = Effect.fnUntraced(function* ({ owner, projects }: HistoryReader) {
  if (projects !== "all") {
    return yield* new Denied();
  }

  const now = yield* DateTime.now;
  const { accounts } = yield* readAccounts(owner, now);
  const pastResets = yield* readPastResets(owner, now);

  return accounts
    .map((homes) => ({ homes, account: latestReading(homes) }))
    .map(({ homes, account }, index) => ({
      ...account,
      pastResets: pastResets(...accountOf(homes[0])),
      ...creditsAndResetsAt(account, now.epochMilliseconds),
      accountNumber: index + 1,
      ageSeconds: Math.max(
        0,
        Math.floor((now.epochMilliseconds - account.readAt.epochMilliseconds) / 1000),
      ),
    }));
});
