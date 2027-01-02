import { Context, Layer, Schema } from "effect";

import {
  TailscaleClientSecret,
  TailscaleNodeId,
  type IgnoredTailscaleDeviceChange,
} from "@fleetfrog/protocol/domain/tailscale";

import { makeConnectionStore, type ConnectionStore } from "../connections/connectionStore.ts";

export const TailscaleSettings = Schema.Struct({
  clientSecret: TailscaleClientSecret,
  ignored: Schema.Array(TailscaleNodeId),
});
export type TailscaleSettings = typeof TailscaleSettings.Type;

export function changeIgnoredDevices(
  settings: TailscaleSettings | null,
  { nodeId, ignored }: IgnoredTailscaleDeviceChange,
): TailscaleSettings | null {
  if (settings === null || settings.ignored.includes(nodeId) === ignored) {
    return settings;
  }

  return {
    ...settings,
    ignored: ignored
      ? [...settings.ignored, nodeId]
      : settings.ignored.filter((other) => other !== nodeId),
  };
}

export class TailscaleStore extends Context.Service<
  TailscaleStore,
  ConnectionStore<TailscaleSettings>
>()("fleetfrog/TailscaleStore") {
  static readonly layer = Layer.effect(this)(
    makeConnectionStore("tailscale_json", TailscaleSettings),
  );
}
