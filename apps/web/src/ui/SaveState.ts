import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";

import { unreachable } from "#/rpc/dashboardClient.ts";
import { writeProblem } from "#/rpc/Hub.ts";

import type { Html } from "effect/ui/html";

import type { HubRequestError, WriteRejected } from "#/rpc/Hub.ts";
import type { WriteProblem } from "#/rpc/lateFailures.ts";

export const SaveState = UiSchema.TaggedEnum({
  Idle: {},
  Saving: {},
  Saved: {},
  Failed: { message: Schema.String },
});
export type SaveState = typeof SaveState.Type;

type SaveRejection = WriteRejected<"Disconnected" | "ViewerChanged">;
type SaveError = HubRequestError | SaveRejection;

const describeRejection = ({ reason }: SaveRejection) =>
  reason === "Disconnected" ? unreachable : "You switched accounts before this change was saved.";

export const saveProblem = (error: SaveError): WriteProblem =>
  error._tag === "WriteRejected"
    ? { _tag: "Refused", reason: describeRejection(error) }
    : writeProblem(error);

export function saveFailure(error: SaveError) {
  if (error._tag === "WriteRejected") {
    return SaveState.Failed({ message: "Not saved. " + describeRejection(error) });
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
