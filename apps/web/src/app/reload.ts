import { Effect } from "effect";
import { Command } from "effect/ui";

import { isEditing } from "#/ui/isEditing.ts";

function reload() {
  if (window.location.hash !== "") {
    window.history.replaceState(null, "");
  }

  window.location.reload();
}

export const Reload = Command.make("web/Reload", { args: {} }, () => Effect.sync(reload));

export const ReloadUnlessEditing = Command.make("web/ReloadUnlessEditing", { args: {} }, () =>
  Effect.sync(() => {
    if (!isEditing(document)) {
      reload();
    }
  }),
);
