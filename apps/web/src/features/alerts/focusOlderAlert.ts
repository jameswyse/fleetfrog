import { Effect } from "effect";
import { Command } from "effect/ui";

import { nextFrame } from "#/ui/nextFrame.ts";
import { AlertId } from "@fleetfrog/protocol/domain/alert";

import { alertRowId } from "./revealAlert.ts";

export const showOlderId = "alerts-show-older";

export class FocusOlderAlert extends Command.Service<FocusOlderAlert>()("web/FocusOlderAlert", {
  args: { after: AlertId },
}) {
  static readonly layer = this.toLayer(({ after }) =>
    Effect.map(nextFrame, () => {
      const focused = document.activeElement;
      const next = document.getElementById(alertRowId(after))?.nextElementSibling;

      if (
        next instanceof HTMLElement &&
        (focused === document.body || focused?.id === showOlderId)
      ) {
        next.focus({ preventScroll: true });
      }
    }),
  );
}
