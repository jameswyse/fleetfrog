import { DateTime, Duration, Effect, Order } from "effect";

import { giveUpAfter20Seconds } from "../connections/callService.ts";
import { listSandboxes, readMetrics, readUsage, type ListedSandbox } from "./boatApi.ts";

import type { AwakeSandbox, EndedSandbox, SandboxReading } from "@fleetfrog/protocol/domain/boat";

const defaultSizeDollarsPerHour = 0.036;
const askedAtOnce = 50;
const endedStayFor = Duration.hours(24);

const spent = ({
  seconds,
  dollars,
  billingMultiplier,
}: ListedSandbox["cost"] & Pick<ListedSandbox, "billingMultiplier">) => ({
  ranSecondsThisMonth: seconds / billingMultiplier,
  dollarsThisMonth: dollars,
});

const describe = ({
  id,
  name,
  vcpu,
  memoryGB,
  billingMultiplier,
  createdByApiKey,
  cost,
}: ListedSandbox) => ({
  id,
  name,
  vcpus: vcpu,
  memoryBytes: memoryGB * 1024 ** 3,
  startedWith: createdByApiKey?.name ?? null,
  ...spent({ ...cost, billingMultiplier }),
});

const readLoad = Effect.fnUntraced(function* (key: string, id: string, awakeSince: DateTime.Utc) {
  const current = (yield* readMetrics(key, id))?.current ?? null;

  if (current === null || DateTime.isLessThan(current.ts, awakeSince)) {
    return null;
  }

  const { cpuPct, memPct, diskPct, diskTotalGB } = current;

  return {
    cpuShare: cpuPct / 100,
    memoryShare: memPct / 100,
    disk:
      diskPct === undefined || diskTotalGB === undefined
        ? null
        : { share: diskPct / 100, totalBytes: diskTotalGB * 1000 ** 3 },
  };
});

const readAwake = Effect.fnUntraced(function* (key: string, listed: ReadonlyArray<ListedSandbox>) {
  const awake = yield* Effect.forEach(
    listed.flatMap(({ awakeSince, ...sandbox }) =>
      awakeSince === null ? [] : [{ ...sandbox, awakeSince }],
    ),
    ({ awakeSince, ...sandbox }) =>
      Effect.map(readLoad(key, sandbox.id, awakeSince), (usage): AwakeSandbox => ({
        ...describe({ ...sandbox, awakeSince }),
        awakeSince,
        stopsAt: sandbox.archiveAfter,
        dollarsPerHour: sandbox.billingMultiplier * defaultSizeDollarsPerHour,
        usage,
      })),
    { concurrency: askedAtOnce },
  );

  return [
    ...awake.filter(({ stopsAt }) => stopsAt === null),
    ...awake.filter(({ stopsAt }) => stopsAt !== null),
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
    stopped,
    earlier,
  }: {
    readonly readAt: DateTime.Utc;
    readonly monthStart: DateTime.Utc;
    readonly awake: ReadonlyArray<AwakeSandbox>;
    readonly stopped: ReadonlyArray<ListedSandbox>;
    readonly earlier: SandboxReading | null;
  },
) {
  const ended = new Map<string, EndedSandbox>();
  const awakeIds = new Set(awake.map(({ id }) => id));

  for (const sandbox of earlier?.ended ?? []) {
    ended.set(sandbox.id, sandbox);
  }

  for (const sandbox of stopped) {
    if (sandbox.stoppedAt !== null) {
      ended.set(sandbox.id, { ...describe(sandbox), endedAt: sandbox.stoppedAt });
    }
  }

  for (const id of awakeIds) {
    ended.delete(id);
  }

  if (earlier !== null) {
    const unlisted = earlier.awake.filter(({ id }) => !awakeIds.has(id) && !ended.has(id));

    yield* Effect.forEach(
      unlisted,
      Effect.fnUntraced(function* (sandbox) {
        const usage = yield* readUsage(key, sandbox.id, monthStart);

        ended.set(sandbox.id, {
          ...sandbox,
          ...(usage !== null && spent(usage)),
          endedAt: usage?.deletedAt ?? earlier.readAt,
        });
      }),
      { concurrency: askedAtOnce, discard: true },
    );
  }

  const oldest = DateTime.subtractDuration(readAt, endedStayFor);

  return [...ended.values()]
    .filter(({ endedAt }) => DateTime.isGreaterThan(endedAt, oldest))
    .toSorted(latestEndFirst);
});

export const checkBoatKey = Effect.fn("Boat.checkKey")(
  (key: string) => Effect.asVoid(listSandboxes(key)),
  giveUpAfter20Seconds("Boat"),
);

export const readSandboxes = Effect.fn("Boat.readSandboxes")(function* (
  key: string,
  earlier: SandboxReading | null,
) {
  const { readAt, notStopped, stopped, costs } = yield* listSandboxes(key);
  const awake = yield* readAwake(key, notStopped);
  const monthStart = costs.since;
  const ended = yield* readEnded(key, { readAt, monthStart, awake, stopped, earlier });

  return {
    readAt,
    awake,
    ended,
    monthStart,
    dollarsThisMonth: costs.dollars,
  } satisfies SandboxReading;
}, giveUpAfter20Seconds("Boat"));
