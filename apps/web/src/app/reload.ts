import { Effect, Predicate } from "effect";
import { Command } from "effect/ui";

import { isEditing } from "#/ui/isEditing.ts";

function reload() {
  const state: unknown = window.history.state;

  if (window.location.hash !== "" && Predicate.hasProperty(state, "effect/ui/scroll")) {
    window.history.replaceState({ ...state, "effect/ui/scroll": undefined }, "");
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
