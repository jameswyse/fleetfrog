import { Effect } from "effect";
import { Command } from "effect/ui";

import { isEditing } from "#/ui/isEditing.ts";

export const Reload = Command.make("web/Reload", { args: {} }, () =>
  Effect.sync(() => window.location.reload()),
);

export const ReloadUnlessEditing = Command.make("web/ReloadUnlessEditing", { args: {} }, () =>
  Effect.sync(() => {
    if (!isEditing(document)) {
      window.location.reload();
    }
  }),
);
