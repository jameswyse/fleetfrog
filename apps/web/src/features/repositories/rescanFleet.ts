import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { Hub, HubRequestFailed, HubRequestUnconfirmed } from "#/rpc/Hub.ts";
import { notice } from "#/ui/notice.ts";
import { RefreshTarget } from "@fleetfrog/protocol/dashboard/rpcs";

export class RescanFleet extends Command.Service<RescanFleet>()("web/RescanFleet", {
  args: { target: RefreshTarget },
  success: Schema.Void,
  error: Schema.Union([HubRequestFailed, HubRequestUnconfirmed]),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ target }) =>
          Effect.asVoid(hub.write((client) => client.Refresh({ target }), { task: "rescan" })),
    ),
  );
}

export const rescanNotice = notice("fleet-rescan");
