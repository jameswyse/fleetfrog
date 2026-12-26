import { Effect, Predicate } from "effect";
import { Command } from "effect/ui";

import { isEditing } from "#/ui/isEditing.ts";

import { keepPlace } from "./scrollPlace.ts";

const unreadFailure =
  '[data-toast-root]:is([data-type="error"], [data-type="late"], [data-type="problem"])';

function reload() {
  const state: unknown = window.history.state;

  if (window.location.hash !== "" && Predicate.hasProperty(state, "effect/ui/scroll")) {
    window.history.replaceState({ ...state, "effect/ui/scroll": undefined }, "");
  }

  window.location.reload();
}

const asksBeforeUnload = () =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

const wouldLoseWork = () =>
  isEditing(document) || document.querySelector(unreadFailure) !== null || asksBeforeUnload();

export const reloadUnlessEditing = Effect.gen(function* () {
  if (wouldLoseWork()) {
    return false;
  }

  yield* keepPlace;
  reload();

  return true;
});

export const Reload = Command.make("web/Reload", { args: {} }, () => Effect.sync(reload));

export const ReloadUnlessEditing = Command.make(
  "web/ReloadUnlessEditing",
  { args: {} },
  () => reloadUnlessEditing,
);
