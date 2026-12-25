import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { unreachable } from "#/rpc/dashboardClient.ts";

import type { Html } from "effect/ui/html";

import type { HubRequestError, WriteRejected } from "#/rpc/Hub.ts";

export const SaveState = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  Saved: {},
  Failed: { message: Schema.String },
});
export type SaveState = typeof SaveState.Type;

type SaveError = HubRequestError | WriteRejected<"Disconnected" | "ViewerChanged">;

export function saveFailure(error: SaveError) {
  if (error._tag === "WriteRejected") {
    const message =
      error.reason === "Disconnected"
        ? unreachable
        : "You switched accounts before this change was saved.";

    return SaveState.Failed({ message: "Not saved. " + message });
  }

  return SaveState.Failed({
    message: error._tag === "HubRequestUnconfirmed" ? error.message : "Not saved. " + error.message,
  });
}

export function save<A, R>(request: Effect.Effect<A, SaveError, R>) {
  return request.pipe(Effect.match({ onSuccess: () => SaveState.Saved(), onFailure: saveFailure }));
}

export const finishSaving = <M>(finished: (result: { readonly state: SaveState }) => M) =>
  Command.match({
    onSuccess: () => finished({ state: SaveState.Saved() }),
    onFailure: (error: HubRequestError) => finished({ state: saveFailure(error) }),
  });

export function SaveStatus<M>(h: Html.H<M>, { state }: { state: SaveState }) {
  return h.p
    .attr("role", "status")
    .class("text-sm")
    .children(
      state._tag === "Saving" && h.span.class("text-ink-muted").children("Saving…"),
      state._tag === "Saved" && h.span.class("text-clean").children("Saved"),
      state._tag === "Failed" && h.span.class("text-danger").children(state.message),
    );
}
