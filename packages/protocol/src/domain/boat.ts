import { Schema } from "effect";

export const BoatKey = Schema.Trim.check(
  Schema.isPattern(/^(boat|box)_\S+$/, { expected: "a Boat API key" }),
);

export const Sandbox = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  awakeSince: Schema.DateTimeUtc,
  dollarsThisMonth: Schema.Finite,
});
export type Sandbox = typeof Sandbox.Type;

export const SandboxReading = Schema.Struct({
  readAt: Schema.DateTimeUtc,
  awake: Schema.Array(Sandbox),
  monthStart: Schema.DateTimeUtc,
  dollarsThisMonth: Schema.Finite,
});
export type SandboxReading = typeof SandboxReading.Type;

export const BoatStatus = Schema.Struct({
  reading: Schema.NullOr(SandboxReading),
  failure: Schema.NullOr(Schema.String),
});
export type BoatStatus = typeof BoatStatus.Type;
