import { DateTime, Schema, Struct } from "effect";

const standard = {
  "Linux x64": {
    labels: ["ubuntu-latest", "ubuntu-22.04", "ubuntu-24.04", "ubuntu-26.04"],
    price: 0.006,
  },
  "Linux arm64": {
    labels: ["ubuntu-22.04-arm", "ubuntu-24.04-arm", "ubuntu-26.04-arm"],
    price: 0.005,
  },
  "Linux slim": { labels: ["ubuntu-slim"], price: 0.002, cores: 1, memory: 5 },
  "Windows x64": {
    labels: ["windows-latest", "windows-2022", "windows-2025", "windows-2025-vs2026"],
    price: 0.01,
  },
  "Windows arm64": { labels: ["windows-11-arm", "windows-11-vs2026-arm"], price: 0.01 },
  macOS: {
    labels: ["macos-latest", "macos-15", "macos-26", "xcode-27"],
    price: 0.062,
    cores: 3,
    memory: 7,
  },
  "macOS Intel": {
    labels: ["macos-15-intel", "macos-26-intel"],
    price: 0.062,
    cores: 4,
    memory: 14,
  },
};

const larger = {
  "macOS Large": {
    labels: ["macos-latest-large", "macos-15-large", "macos-26-large"],
    price: 0.077,
    cores: 12,
    memory: 30,
  },
  "macOS XLarge": {
    labels: ["macos-latest-xlarge", "macos-15-xlarge", "macos-26-xlarge", "xcode-27-xlarge"],
    price: 0.102,
    cores: 5,
    memory: 14,
  },
};

export const runnerRates = { ...standard, ...larger };

export const standardRunners = Struct.keys(standard);
export const largerRunners = Struct.keys(larger);
export const RunnerType = Schema.Literals(Struct.keys(runnerRates));
export type RunnerType = typeof RunnerType.Type;

export const RunnerKey = Schema.Union([
  Schema.TaggedStruct("BuiltIn", { name: RunnerType }),
  Schema.TaggedStruct("Label", {
    name: Schema.NonEmptyString.check(Schema.isTrimmed(), Schema.isMaxLength(256)),
  }),
]);
export type RunnerKey = typeof RunnerKey.Type;

const Rate = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1_000_000 }));
export const RunnerPriceChange = Schema.Struct({ runner: RunnerKey, price: Schema.NullOr(Rate) });
export type RunnerPriceChange = typeof RunnerPriceChange.Type;
export const RunnerPrices = Schema.Array(Schema.Struct({ runner: RunnerKey, price: Rate }));
export type RunnerPrices = typeof RunnerPrices.Type;

export const sameRunner = (a: RunnerKey, b: RunnerKey) =>
  a._tag === b._tag && a.name.toLowerCase() === b.name.toLowerCase();

export const RunningJob = Schema.Struct({
  id: Schema.Int,
  job: Schema.String,
  workflow: Schema.String,
  repository: Schema.String,
  branch: Schema.NullOr(Schema.String),
  startedAt: Schema.DateTimeUtc,
  label: Schema.String,
  price: Schema.NullOr(Rate),
  cores: Schema.NullOr(Schema.Int),
  memory: Schema.NullOr(Schema.Int),
});
export type RunningJob = typeof RunningJob.Type;

export const estimatedDollars = ({ startedAt, price }: RunningJob, now: number) =>
  price === null
    ? null
    : Math.max(1, Math.ceil((now - DateTime.toEpochMillis(startedAt)) / 60_000)) * price;
