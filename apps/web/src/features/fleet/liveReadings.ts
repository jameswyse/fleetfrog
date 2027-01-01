import { DateTime, Duration, Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { tabVisible } from "#/rpc/tabVisible.ts";
import { LiveReading, type LiveReadings } from "@fleetfrog/protocol/domain/liveReadings";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { machineReadings } from "./fleetView.ts";
import { describeReadingAmount, percent } from "./systemFormat.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const TopSpeed = Schema.Struct({ bytesPerSecond: Schema.Finite, at: Schema.DateTimeUtc });

const ShownReading = Schema.Struct({
  ...LiveReading.fields,
  receivedAt: Schema.DateTimeUtc,
  topSpeed: TopSpeed,
});
export type ShownReading = typeof ShownReading.Type;

export const ShownReadings = Schema.ReadonlyMap(MachineId, ShownReading);
export type ShownReadings = typeof ShownReadings.Type;

const noReadings: ShownReadings = new Map();
const topSpeedHeldFor = Duration.minutes(1);

function topSpeed(
  { usage: { networkSpeed } }: LiveReading,
  at: DateTime.Utc,
  held: ShownReading["topSpeed"] | undefined,
) {
  const bytesPerSecond = Math.max(
    networkSpeed?.receivedBytesPerSecond ?? 0,
    networkSpeed?.sentBytesPerSecond ?? 0,
  );

  return held !== undefined &&
    held.bytesPerSecond > bytesPerSecond &&
    DateTime.isGreaterThan(DateTime.addDuration(held.at, topSpeedHeldFor), at)
    ? held
    : { bytesPerSecond, at };
}

export function applyReadings(shown: ShownReadings, { at, changed }: LiveReadings): ShownReadings {
  const next = new Map(shown);

  for (const reading of changed) {
    const { machineId } = reading;

    next.set(machineId, {
      ...reading,
      receivedAt: at,
      topSpeed: topSpeed(reading, at, shown.get(machineId)?.topSpeed),
    });
  }

  return next;
}

export class WatchedReadings extends Query.StreamService<WatchedReadings>()("web/WatchedReadings", {
  args: {},
  success: ShownReadings,
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => {
      const readings = hub
        .watch((client) =>
          client.WatchLiveReadings().pipe(Stream.scan(() => noReadings, applyReadings)),
        )
        .pipe(Stream.map((result) => (result._tag === "Ready" ? result.value : noReadings)));

      const connected = hub.fleet.pipe(Stream.map(({ status }) => status === "Live"));

      return Stream.zipLatestWith(
        tabVisible,
        connected,
        (visible, isConnected) => visible && isConnected,
      ).pipe(
        Stream.changes,
        Stream.switchMap((arriving) => (arriving ? readings : Stream.make(noReadings))),
      );
    }),
  );
}

export function currentReading(readings: ShownReadings, { id, connection }: Machine) {
  const reading = readings.get(id);

  return connection._tag === "Online" &&
    reading &&
    DateTime.isGreaterThanOrEqualTo(reading.receivedAt, connection.since)
    ? reading
    : null;
}

export function liveReadingOf(
  readings: AsyncResult.AsyncResult<ShownReadings>,
  machine: Machine,
): ShownReading | null {
  return AsyncResult.isSuccess(readings) ? currentReading(readings.value, machine) : null;
}

export function withLiveReading(machine: Machine, live: ShownReading | null): Machine {
  if (live === null || machine.usage === null) {
    return machine;
  }

  const { disks, sampledAt } = machine.usage;

  return { ...machine, usage: { ...live.usage, disks, sampledAt } };
}

export function describeLiveReading(
  readings: Parameters<typeof liveReadingOf>[0],
  stored: Machine,
  reading: "cpu" | "memory",
) {
  const live = liveReadingOf(readings, stored);
  const machine = withLiveReading(stored, live);
  const storedShare = machineReadings(stored)[reading];

  return {
    machine,
    share: machineReadings(machine)[reading],
    stopped: live?.stopped ?? false,
    spoken:
      storedShare === null
        ? "no reading"
        : [percent.format(storedShare), describeReadingAmount(stored, reading)]
            .filter((part) => part !== null)
            .join(", "),
  };
}
