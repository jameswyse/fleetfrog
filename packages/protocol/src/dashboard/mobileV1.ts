import { Schema } from "effect";

const text = Schema.NullOr(Schema.String);
const number = Schema.NullOr(Schema.Finite);

export const MobileFleetV1 = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      hostname: Schema.String,
      online: Schema.Boolean,
      outdated: Schema.Boolean,
      os: Schema.String,
      processor: text,
      agent: Schema.String,
      memory: number,
      usedMemory: number,
      cpu: number,
      gpu: number,
      temperature: number,
      sampledAt: text,
      disks: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          totalBytes: Schema.Finite,
          freeBytes: Schema.Finite,
        }),
      ),
    }),
  ),
  alerts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      detail: Schema.String,
      machineId: text,
    }),
  ),
  requests: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      action: Schema.String,
      name: Schema.String,
      title: text,
      machine: text,
      reason: text,
      client: text,
      requestedAt: Schema.String,
    }),
  ),
});
