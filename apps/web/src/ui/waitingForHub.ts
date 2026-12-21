import type { Html } from "effect/ui/html";

export function waitingForHub<M>(h: Html.H<M>) {
  return h.p.class("py-16 text-center text-sm text-ink-muted").children("Waiting for the hub…");
}
