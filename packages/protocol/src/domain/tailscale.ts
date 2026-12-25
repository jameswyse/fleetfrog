import { Schema } from "effect";

export const TailscaleClientSecret = Schema.Trim.check(
  Schema.isPattern(/^tskey-client-[A-Za-z0-9]+-[A-Za-z0-9]+$/, {
    expected: "a Tailscale OAuth client secret",
  }),
);

export const TailscaleNodeId = Schema.String.pipe(Schema.brand("TailscaleNodeId"));
export type TailscaleNodeId = typeof TailscaleNodeId.Type;

export const TailscaleConnection = Schema.TaggedUnion({
  Online: {},
  Offline: { lastSeenAt: Schema.NullOr(Schema.DateTimeUtc) },
});
export type TailscaleConnection = typeof TailscaleConnection.Type;

export const TailscaleDevice = Schema.Struct({
  nodeId: TailscaleNodeId,
  name: Schema.String,
  addresses: Schema.Array(Schema.String),
  os: Schema.String,
  version: Schema.NullOr(Schema.String),
  updateAvailable: Schema.Boolean,
  connection: TailscaleConnection,
  keyExpiresAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type TailscaleDevice = typeof TailscaleDevice.Type;

export const IgnoredTailscaleDeviceChange = Schema.Struct({
  nodeId: TailscaleNodeId,
  ignored: Schema.Boolean,
});
export type IgnoredTailscaleDeviceChange = typeof IgnoredTailscaleDeviceChange.Type;

export const TailscaleStatus = Schema.Struct({
  readAt: Schema.NullOr(Schema.DateTimeUtc),
  failure: Schema.NullOr(Schema.String),
  unpaired: Schema.Array(TailscaleDevice),
  ignored: Schema.Array(TailscaleDevice),
});
export type TailscaleStatus = typeof TailscaleStatus.Type;

export const deviceLabel = ({ name }: Pick<TailscaleDevice, "name">) => name.split(".")[0] ?? name;
