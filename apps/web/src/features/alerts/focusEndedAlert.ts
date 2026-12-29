import { Effect } from "effect";
import { Command } from "effect/ui";

import { nextFrame } from "#/ui/nextFrame.ts";
import { AlertId } from "@fleetfrog/protocol/domain/alert";

import { alertRowId } from "./revealAlert.ts";

export class FocusEndedAlert extends Command.Service<FocusEndedAlert>()("web/FocusEndedAlert", {
  args: { id: AlertId },
}) {
  static readonly layer = this.toLayer(({ id }) =>
    Effect.map(nextFrame, () => {
      if (document.activeElement === document.body) {
        document.getElementById(alertRowId(id))?.focus({ preventScroll: true });
      }
    }),
  );
}
