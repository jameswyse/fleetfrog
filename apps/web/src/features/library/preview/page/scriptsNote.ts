import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

export const scriptsNoteId = "scripts-note";

export const scriptsNote = <M>(h: Html.H<M>, text: string, action?: View.Content<M>) =>
  h.div
    .key("scripts")
    .class(
      "flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-line bg-surface px-4 py-2",
    )
    .children(
      h.p
        .attrs({ id: scriptsNoteId, role: "status" })
        .class("min-w-0 flex-1 basis-60 text-[0.8125rem] text-ink-muted")
        .children(text),
      action,
    );
