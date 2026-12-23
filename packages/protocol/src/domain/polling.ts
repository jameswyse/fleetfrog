import { Schema, Struct } from "effect";

const Seconds = Schema.Int.check(Schema.isGreaterThanOrEqualTo(5));

export const PollingSettings = Schema.Struct({
  idleStatusSeconds: Seconds,
  watchingStatusSeconds: Seconds,
  discoverySeconds: Seconds,
  githubSeconds: Seconds,
});
export type PollingSettings = typeof PollingSettings.Type;

export const PollingPatch = PollingSettings.mapFields(Struct.map(Schema.optionalKey)).check(
  Schema.isMinProperties(1),
);
export type PollingPatch = typeof PollingPatch.Type;

export const defaultPollingSettings: PollingSettings = {
  idleStatusSeconds: 300,
  watchingStatusSeconds: 30,
  discoverySeconds: 1800,
  githubSeconds: 900,
};
