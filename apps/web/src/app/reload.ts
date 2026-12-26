import { Effect, Predicate } from "effect";
import { Command } from "effect/ui";

import { isEditing } from "#/ui/isEditing.ts";

const unreadFailure = '[data-toast-root]:is([data-type="error"], [data-type="late"])';

export function reload() {
  const state: unknown = window.history.state;

  if (window.location.hash !== "" && Predicate.hasProperty(state, "effect/ui/scroll")) {
    window.history.replaceState({ ...state, "effect/ui/scroll": undefined }, "");
  }

  window.location.reload();
}

const asksBeforeUnload = () =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

export const wouldLoseWork = Effect.sync(
  () => isEditing(document) || document.querySelector(unreadFailure) !== null || asksBeforeUnload(),
);

export const Reload = Command.make("web/Reload", { args: {} }, () => Effect.sync(reload));

export const ReloadUnlessEditing = Command.make("web/ReloadUnlessEditing", { args: {} }, () =>
  Effect.gen(function* () {
    if (!(yield* wouldLoseWork)) {
      reload();
    }
  }),
);
