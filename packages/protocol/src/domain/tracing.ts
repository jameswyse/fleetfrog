import { Schema } from "effect";

export const TraceSettings = Schema.Struct({ enabled: Schema.Boolean });
export type TraceSettings = typeof TraceSettings.Type;

export const TraceStatus = Schema.Struct({
  enabled: Schema.Boolean,
  development: Schema.Boolean,
  destination: Schema.NullOr(Schema.String),
  viewer: Schema.NullOr(Schema.String),
  lastSent: Schema.NullOr(Schema.DateTimeUtc),
  failure: Schema.NullOr(
    Schema.Struct({
      since: Schema.DateTimeUtc,
      status: Schema.NullOr(Schema.Int),
    }),
  ),
});

export type TraceStatus = typeof TraceStatus.Type;
