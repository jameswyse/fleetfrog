import type { Html } from "effect/ui/html";

export function unpairedMachine<M>(h: Html.H<M>) {
  return h.div
    .class("py-16 text-center")
    .children(
      h.h2
        .attrs({ tabindex: "-1", autofocus: "" })
        .class("text-xl font-semibold tracking-tight")
        .children("This machine isn't paired"),
      h.p.class("mt-1 text-ink-muted").children("It may have been removed."),
    );
}
