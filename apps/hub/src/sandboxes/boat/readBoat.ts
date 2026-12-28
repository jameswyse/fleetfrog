import { DateTime, Duration, Effect, Equal, Order } from "effect";

import { giveUpAfter20Seconds } from "../../connections/callService.ts";
import {
  listSandboxes,
  readMetrics,
  readUsage,
  type ListedSandbox,
  type Sample,
  type Usage,
} from "./boatApi.ts";

import type {
  AwakeSandbox,
  EndedSandbox,
  SandboxLifetime,
  SandboxReading,
} from "@fleetfrog/protocol/domain/sandbox";

const defaultSizeDollarsPerHour = 0.036;
const askedAtOnce = 50;
const endedStayFor = Duration.hours(24);

type LastDisks = ReadonlyMap<string, EndedSandbox["disk"]>;

const describe = (
  { id, name, vcpu, memoryGB, createdBy, createdByApiKey, labels, cost }: ListedSandbox,
  lastDisks: LastDisks,
) => ({
  id,
  name,
  vcpus: vcpu,
  memoryBytes: memoryGB * 1024 ** 3,
  ...(createdBy && { createdBy }),
  startedWith: createdByApiKey?.name ?? null,
  dollarsThisMonth: cost.dollars,
  disk: lastDisks.get(id) ?? null,
  ciRunner: labels?.ci === "github",
});

const diskIn = ({ diskPct, diskTotalGB }: Sample) =>
  diskPct === undefined || diskTotalGB === undefined
    ? null
    : { share: diskPct / 100, totalBytes: diskTotalGB * 1000 ** 3 };

const readLoad = Effect.fnUntraced(function* (key: string, id: string, awakeSince: DateTime.Utc) {
  const current = (yield* readMetrics(key, id))?.current ?? null;

  if (current === null || DateTime.isLessThan(current.ts, awakeSince)) {
    return null;
  }

  return {
    usage: { cpuShare: current.cpuPct / 100, memoryShare: current.memPct / 100 },
    disk: diskIn(current),
  };
});

const lifetimeOf = (
  { seconds, billingMultiplier, peakCpu, peakMemoryBytes }: Usage,
  memoryBytes: number | null,
) => {
  const ranSeconds = seconds / billingMultiplier;

  if (!Number.isFinite(ranSeconds)) {
    return null;
  }

  return {
    ranSeconds,
    peakCpuShare: peakCpu === null ? null : peakCpu / 100,
    peakMemoryShare:
      peakMemoryBytes === null || !memoryBytes ? null : peakMemoryBytes / memoryBytes,
  } satisfies SandboxLifetime;
};

const readEnding = Effect.fnUntraced(function* (key: string, sandbox: EndedSandbox) {
  const [usage, metrics] = yield* Effect.all(
    [readUsage(key, sandbox.id, "created"), readMetrics(key, sandbox.id)],
    { concurrency: "unbounded" },
  );

  const lastSample = metrics?.current ?? null;

  return {
    ...sandbox,
    ...(sandbox.estimatedEnd &&
      usage?.deletedAt && { endedAt: usage.deletedAt, estimatedEnd: false }),
    lifetime: usage && lifetimeOf(usage, sandbox.memoryBytes),
    disk: (lastSample && diskIn(lastSample)) ?? sandbox.disk,
  } satisfies EndedSandbox;
});

const readAwake = Effect.fnUntraced(function* (
  key: string,
  listed: ReadonlyArray<ListedSandbox>,
  lastDisks: LastDisks,
) {
  const awake = yield* Effect.forEach(
    listed.flatMap(({ awakeSince, ...sandbox }) =>
      awakeSince === null ? [] : [{ ...sandbox, awakeSince }],
    ),
    ({ awakeSince, ...sandbox }) =>
      Effect.map(readLoad(key, sandbox.id, awakeSince), (load): AwakeSandbox => {
        const described = describe({ ...sandbox, awakeSince }, lastDisks);

        return {
          ...described,
          awakeSince,
          stops:
            sandbox.archiveAfter === null
              ? { _tag: "OnlyWhenAsked" }
              : { _tag: "At", time: sandbox.archiveAfter },
          dollarsPerHour: sandbox.billingMultiplier * defaultSizeDollarsPerHour,
          usage: load?.usage ?? null,
          disk: load?.disk ?? described.disk,
        };
      }),
    { concurrency: askedAtOnce },
  );

  return [
    ...awake.filter(({ stops }) => stops?._tag === "OnlyWhenAsked"),
    ...awake.filter(({ stops }) => stops?._tag !== "OnlyWhenAsked"),
  ];
});

const latestEndFirst = Order.flip(
  Order.mapInput(DateTime.Order, ({ endedAt }: EndedSandbox) => endedAt),
);

const readEnded = Effect.fnUntraced(function* (
  key: string,
  {
    readAt,
    monthStart,
    awake,
    notStopped,
    stopped,
    earlier,
    lastDisks,
  }: {
    readonly readAt: DateTime.Utc;
    readonly monthStart: DateTime.Utc;
    readonly awake: ReadonlyArray<AwakeSandbox>;
    readonly notStopped: ReadonlyArray<ListedSandbox>;
    readonly stopped: ReadonlyArray<ListedSandbox>;
    readonly earlier: SandboxReading | null;
    readonly lastDisks: LastDisks;
  },
) {
  const ended = new Map<string, EndedSandbox>();
  const listedIds = new Set([...notStopped, ...stopped].map(({ id }) => id));
  const awakeIds = new Set(awake.map(({ id }) => id));

  const monthChanged = earlier !== null && DateTime.isLessThan(earlier.readAt, monthStart);

  for (const sandbox of earlier?.ended ?? []) {
    ended.set(sandbox.id, monthChanged ? { ...sandbox, dollarsThisMonth: null } : sandbox);
  }

  for (const { stoppedAt, ...sandbox } of stopped) {
    if (stoppedAt !== null) {
      const known = ended.get(sandbox.id);

      ended.set(sandbox.id, {
        ...describe({ ...sandbox, stoppedAt }, lastDisks),
        endedAt: stoppedAt,
        lifetime: known && Equal.equals(known.endedAt, stoppedAt) ? known.lifetime : null,
      });
    }
  }

  for (const id of awakeIds) {
    ended.delete(id);
  }

  if (earlier !== null) {
    const unlisted = [
      ...earlier.awake.filter(({ id }) => !awakeIds.has(id) && !ended.has(id)),
      ...earlier.ended.filter(({ id, estimatedEnd }) => estimatedEnd && !listedIds.has(id)),
    ];

    yield* Effect.forEach(
      unlisted,
      Effect.fnUntraced(function* (sandbox) {
        const usage = yield* readUsage(key, sandbox.id, monthStart);
        const lastSeen = "endedAt" in sandbox ? sandbox.endedAt : earlier.readAt;
        const sameMonth = DateTime.isGreaterThanOrEqualTo(lastSeen, monthStart);

        ended.set(sandbox.id, {
          ...sandbox,
          dollarsThisMonth: usage?.dollars ?? (sameMonth ? sandbox.dollarsThisMonth : null),
          endedAt: usage?.deletedAt ?? lastSeen,
          estimatedEnd: !usage?.deletedAt,
          lifetime: "lifetime" in sandbox ? sandbox.lifetime : null,
        });
      }),
      { concurrency: askedAtOnce, discard: true },
    );
  }

  const oldest = DateTime.subtractDuration(readAt, endedStayFor);

  const recent = ({ endedAt }: EndedSandbox) => DateTime.isGreaterThan(endedAt, oldest);

  const measured = yield* Effect.forEach(
    [...ended.values()].filter(recent),
    (sandbox) => (sandbox.lifetime === null ? readEnding(key, sandbox) : Effect.succeed(sandbox)),
    { concurrency: askedAtOnce },
  );

  return measured
    .filter(recent)
    .map((sandbox) =>
      !sandbox.estimatedEnd && DateTime.isLessThan(sandbox.endedAt, monthStart)
        ? { ...sandbox, dollarsThisMonth: null }
        : sandbox,
    )
    .toSorted(latestEndFirst);
});

export const checkBoatKey = Effect.fn("Boat.checkKey")(
  (key: string) => Effect.asVoid(listSandboxes(key)),
  giveUpAfter20Seconds("Boat"),
);

export const readBoat = Effect.fn("Boat.read")(function* (
  key: string,
  earlier: SandboxReading | null,
) {
  const { readAt, notStopped, stopped, costs } = yield* listSandboxes(key);

  const lastDisks: LastDisks = new Map(
    [...(earlier?.awake ?? []), ...(earlier?.ended ?? [])].map(({ id, disk }) => [id, disk]),
  );

  const awake = yield* readAwake(key, notStopped, lastDisks);

  const ended = yield* readEnded(key, {
    readAt,
    monthStart: costs.since,
    awake,
    notStopped,
    stopped,
    earlier,
    lastDisks,
  });

  return {
    readAt,
    awake,
    notAwake: [],
    ended,
    thisMonth: costs,
  } satisfies SandboxReading;
}, giveUpAfter20Seconds("Boat"));
