import { waitingForHub } from "#/ui/waitingForHub.ts";

import type { AsyncResult } from "effect/reactivity";
import type { Html } from "effect/ui/html";

import type { HubState } from "#/rpc/Hub.ts";

export function unreadSettings<M>(
  h: Html.H<M>,
  read: { readonly _tag: "Failed"; readonly message: string } | { readonly _tag: "Ready" } | null,
  hub: AsyncResult.AsyncResult<HubState>,
) {
  if (read === null) {
    return waitingForHub(h, hub, "settings", "Hub");
  }

  return (
    read._tag === "Failed" &&
    h.p.attr("role", "alert").class("py-16 text-center text-sm text-danger").children(read.message)
  );
}
