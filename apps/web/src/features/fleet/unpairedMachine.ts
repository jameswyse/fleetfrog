import type { Html } from "effect/ui/html";

export function unpairedMachine<M>(h: Html.H<M>) {
  return h.h2
    .attrs({ tabindex: "-1", autofocus: "" })
    .class("py-16 text-center text-xl font-semibold tracking-tight")
    .children("This machine isn't paired");
}
