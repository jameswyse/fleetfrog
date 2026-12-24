import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Equal,
  Layer,
  Queue,
  Stream,
  SubscriptionRef,
} from "effect";

import type { Cause } from "effect";

import type { LiveReading, LiveReadings } from "@fleetfrog/protocol/domain/liveReadings";
import type { LiveUsage as Usage, MachineId } from "@fleetfrog/protocol/domain/machine";

interface Held {
  readonly shown: Usage;
  readonly usage: Usage;
  readonly receivedAt: number;
}

export const liveUsageSeconds = 2;
const batchInterval = Duration.seconds(1);
const beatInterval = Duration.seconds(15);
const longestSilence = Duration.seconds(15);
const longestGap = Duration.seconds(10);
const lingerTime = Duration.seconds(10);

const toFigures = (figures: number) => (amount: number) => Number(amount.toPrecision(figures));
const threeFigures = toFigures(3);
const fourFigures = toFigures(4);

function atShownPrecision({ cpuUsedShare, memoryUsedBytes, ...usage }: Usage): Usage {
  return {
    ...usage,
    cpuUsedShare: cpuUsedShare === null ? null : Math.round(cpuUsedShare * 100) / 100,
    memoryUsedBytes: memoryUsedBytes === null ? null : fourFigures(memoryUsedBytes),
    ...(usage.networkSpeed && {
      networkSpeed: {
        receivedBytesPerSecond: threeFigures(usage.networkSpeed.receivedBytesPerSecond),
        sentBytesPerSecond: threeFigures(usage.networkSpeed.sentBytesPerSecond),
      },
    }),
    ...(usage.cpuCelsius !== undefined && { cpuCelsius: Math.round(usage.cpuCelsius) }),
  };
}

export class LiveUsage extends Context.Service<
  LiveUsage,
  {
    readonly watchers: SubscriptionRef.SubscriptionRef<number>;
    readonly record: (report: {
      readonly machineId: MachineId;
      readonly usage: Usage;
    }) => Effect.Effect<void>;
    readonly watch: Stream.Stream<LiveReadings>;
  }
>()("fleetfrog/LiveUsage") {
  static readonly layer = Layer.effect(this)(
    Effect.gen(function* () {
      const scope = yield* Effect.scope;
      const watchers = yield* SubscriptionRef.make(0);
      const held = new Map<MachineId, Held>();

      const isWatched = Effect.map(SubscriptionRef.get(watchers), (count) => count > 0);

      const stopWatching = SubscriptionRef.updateAndGet(watchers, (count) => count - 1).pipe(
        Effect.tap((count) => Effect.sync(() => count === 0 && held.clear())),
        Effect.delay(lingerTime),
        Effect.forkIn(scope),
      );

      const send = (batches: Queue.Queue<LiveReadings, Cause.Done>) => {
        const sent = new Map<MachineId, LiveReading>();
        let sentAt = Number.NEGATIVE_INFINITY;

        return Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          const changed = [...held].flatMap(([machineId, { usage, receivedAt }]) => {
            const stopped = now - receivedAt > Duration.toMillis(longestGap);
            const last = sent.get(machineId);
            const known = last?.usage === usage && last.stopped === stopped;

            return known ? [] : [{ machineId, usage, stopped }];
          });

          if (changed.length > 0 || now - sentAt >= Duration.toMillis(beatInterval)) {
            yield* Queue.offer(batches, { at: DateTime.makeUnsafe(now), changed }).pipe(
              Effect.timeout(longestSilence),
            );

            for (const reading of changed) {
              sent.set(reading.machineId, reading);
            }

            sentAt = now;
          }

          yield* Effect.sleep(batchInterval);
        }).pipe(Effect.forever);
      };

      return {
        watchers,
        record: Effect.fnUntraced(function* ({ machineId, usage }) {
          if (!(yield* isWatched)) {
            return;
          }

          const shown = atShownPrecision(usage);
          const last = held.get(machineId);
          const receivedAt = yield* Clock.currentTimeMillis;

          held.set(
            machineId,
            last !== undefined && Equal.equals(last.shown, shown)
              ? { ...last, receivedAt }
              : {
                  shown,
                  usage: { ...shown, memoryUsedBytes: usage.memoryUsedBytes },
                  receivedAt,
                },
          );
        }),
        watch: Stream.callback<LiveReadings>(
          (batches) =>
            Effect.acquireUseRelease(
              SubscriptionRef.update(watchers, (count) => count + 1),
              () => send(batches).pipe(Effect.ignore),
              () => stopWatching,
            ).pipe(Effect.andThen(Queue.end(batches))),
          { bufferSize: 1 },
        ).pipe(Stream.withSpan("LiveUsage.watch")),
      };
    }),
  );
}
