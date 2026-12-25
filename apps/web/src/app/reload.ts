import { Effect, Schema } from "effect";
import { Command } from "effect/ui";

import { isEditing } from "#/ui/isEditing.ts";

const ReloadRequest = Schema.Struct({ from: Schema.optionalKey(Schema.Literal("failed-page")) });

function reload({ from }: typeof ReloadRequest.Type) {
  if (from === "failed-page" && window.location.hash !== "") {
    window.history.replaceState(null, "");
  }

  window.location.reload();
}

export const Reload = Command.make("web/Reload", { args: ReloadRequest.fields }, (request) =>
  Effect.sync(() => reload(request)),
);

export const ReloadUnlessEditing = Command.make(
  "web/ReloadUnlessEditing",
  { args: ReloadRequest.fields },
  (request) =>
    Effect.sync(() => {
      if (!isEditing(document)) {
        reload(request);
      }
    }),
);
