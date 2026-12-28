import { Effect } from "effect";
import { Command } from "effect/ui";

import { Hub } from "#/rpc/Hub.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { AlertDismissal } from "@fleetfrog/protocol/domain/alert";

export class DismissAlert extends Command.Service<DismissAlert>()("web/DismissAlert", {
  args: AlertDismissal.fields,
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (dismissal) => save(hub.write((client) => client.DismissAlert(dismissal))),
    ),
  );
}
