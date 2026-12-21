import { Effect, Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";

import type { Html } from "effect/ui/html";

import type { HubRequestError } from "#/rpc/Hub.ts";

export const SaveState = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  Saved: {},
  Failed: { message: Schema.String },
});
export type SaveState = typeof SaveState.Type;

export function save<A, R>(request: Effect.Effect<A, string | HubRequestError, R>) {
  return request.pipe(
    Effect.match({
      onSuccess: () => SaveState.Saved(),
      onFailure: (error) => {
        if (Predicate.isString(error)) {
          return SaveState.Failed({ message: "Not saved. " + error });
        }

        return SaveState.Failed({
          message:
            error._tag === "HubRequestUnconfirmed" ? error.message : "Not saved. " + error.message,
        });
      },
    }),
  );
}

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
