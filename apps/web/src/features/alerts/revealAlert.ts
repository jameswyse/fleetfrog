import { Effect } from "effect";
import { Command, Mount } from "effect/ui";

import { nextFrame } from "#/ui/nextFrame.ts";
import { AlertId } from "@fleetfrog/protocol/domain/alert";

export const alertRowId = (id: AlertId) => `alert-${id}`;

function reveal(row: HTMLElement | null) {
  row?.scrollIntoView({ block: "center" });
  row?.focus({ preventScroll: true });
}

export const revealAlert = Mount.make("RevealAlert", {}, (mark: HTMLElement) =>
  Effect.map(nextFrame, () => reveal(mark.closest("li"))),
);

export class RevealListedAlert extends Command.Service<RevealListedAlert>()(
  "web/RevealListedAlert",
  { args: { id: AlertId } },
) {
  static readonly layer = this.toLayer(({ id }) =>
    Effect.map(nextFrame, () => reveal(document.getElementById(alertRowId(id)))),
  );
}
