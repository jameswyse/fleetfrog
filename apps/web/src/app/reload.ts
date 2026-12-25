import { Effect } from "effect";
import { Command } from "effect/ui";

import { decodedAddress } from "#/ui/decodedAddress.ts";
import { isEditing } from "#/ui/isEditing.ts";

function reload() {
  const target = decodedAddress(window.location.hash.slice(1));

  if (target !== "" && document.getElementById(target) === null) {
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
