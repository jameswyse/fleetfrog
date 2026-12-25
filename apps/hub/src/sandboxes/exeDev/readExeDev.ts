import { Array as Arr, Cache, DateTime, Duration, Effect, Exit, Order } from "effect";

import { giveUpAfter20Seconds } from "../../connections/callService.ts";
import { listVms, readSamples, type ListedVm } from "./exeDevApi.ts";

import type { AwakeSandbox, SandboxReading } from "@fleetfrog/protocol/domain/sandbox";

import type { SandboxReadings } from "../sandboxConnections.ts";

const measuredEvery = Duration.minutes(5);
const unmeasuredTriedEvery = Duration.minutes(1);
const measuredAtOnce = 5;
const longestMeasuring = Duration.seconds(10);
const mostMeasured = 1000;
const currentFor = Duration.minutes(30);

type Measurement = Pick<AwakeSandbox, "usage" | "disk">;

const nothingMeasured: Measurement = { usage: null, disk: null };

const latest = Order.mapInput(
  DateTime.Order,
  ({ timestamp }: { readonly timestamp: DateTime.Utc }) => timestamp,
);

const measure = Effect.fn("ExeDev.measure")(
  function* ({ token, name }: { readonly token: string; readonly name: string }) {
    const samples = yield* readSamples(token, name);
    const oldest = DateTime.subtractDuration(yield* DateTime.now, currentFor);

    if (!Arr.isReadonlyArrayNonEmpty(samples)) {
      return nothingMeasured;
    }

    const sample = Arr.max(samples, latest);

    if (DateTime.isLessThan(sample.timestamp, oldest)) {
      return nothingMeasured;
    }

    return {
      usage:
        sample.cpu_nominal > 0 && sample.mem_total_bytes > 0
          ? {
              cpuShare: sample.cpu_cores / sample.cpu_nominal,
              memoryShare: sample.mem_used_bytes / sample.mem_total_bytes,
            }
          : null,
      disk:
        sample.fs_total_gb > 0
          ? {
              share: sample.fs_used_gb / sample.fs_total_gb,
              totalBytes: sample.fs_total_gb * 1000 ** 3,
            }
          : null,
    } satisfies Measurement;
  },
  Effect.timeout("5 seconds"),
  Effect.catchTags({
    TimeoutError: () => Effect.succeed(nothingMeasured),
    ConnectionFailure: (failure) =>
      failure.reason === "RateLimited" ? Effect.fail(failure) : Effect.succeed(nothingMeasured),
  }),
);

const describe = ({ vm_name, allocated_cpus, memory_capacity_bytes }: ListedVm) => ({
  id: vm_name,
  name: vm_name,
  vcpus: allocated_cpus ?? null,
  memoryBytes: memory_capacity_bytes ?? null,
  startedWith: null,
  dollarsThisMonth: null,
});

const isRunning = ({ status }: ListedVm) => status === "running";

const list = (token: string) => listVms(token).pipe(giveUpAfter20Seconds("exe.dev"));

export const checkExeDevToken = Effect.fn("ExeDev.checkToken")((token: string) =>
  Effect.asVoid(list(token)),
);

export const exeDevReader = Effect.gen(function* () {
  const measurements = yield* Cache.makeWith(measure, {
    capacity: mostMeasured,
    timeToLive: Exit.match({
      onSuccess: (measurement) =>
        measurement === nothingMeasured ? unmeasuredTriedEvery : measuredEvery,
      onFailure: () => Duration.zero,
    }),
  });

  return Effect.fn("ExeDev.read")(function* (token: string) {
    const readAt = yield* DateTime.now;
    const vms = yield* list(token);

    const running = vms.filter(isRunning);
    const measured = new Map<string, Measurement>();

    const failure = yield* Effect.forEach(
      running,
      ({ vm_name: name }) =>
        Effect.map(Cache.get(measurements, { token, name }), (measurement) =>
          measured.set(name, measurement),
        ),
      { concurrency: measuredAtOnce, discard: true },
    ).pipe(
      Effect.timeoutOption(longestMeasuring),
      Effect.as(null),
      Effect.catch((limited) => Effect.succeed(limited)),
    );

    const reading: SandboxReading = {
      readAt,
      awake: running.map((vm) => ({
        ...describe(vm),
        ...(measured.get(vm.vm_name) ?? nothingMeasured),
        awakeSince: null,
        stops: null,
        dollarsPerHour: null,
      })),
      notAwake: vms
        .filter((vm) => !isRunning(vm))
        .map((vm) => ({ ...describe(vm), state: vm.status })),
      ended: [],
      thisMonth: null,
    };

    return { reading, failure } satisfies SandboxReadings;
  });
});
