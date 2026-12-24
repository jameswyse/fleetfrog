import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { fleetQuery } from "#/rpc/fleetQuery.ts";

const Message = UiSchema.TaggedEnum({ BecameOutdated: {} });

export const ReloadNotice = Html.component({
  name: "ReloadNotice",
  model: Schema.Null,
  message: Message,
  reads: { toasts: ToastProvider },
  queries: {
    hub: {
      ...fleetQuery,
      onChange: (hub) =>
        AsyncResult.isSuccess(hub) && hub.value.status === "Outdated"
          ? Message.BecameOutdated()
          : undefined,
    },
  },
}).make({
  init: () => null,
  update: {
    BecameOutdated: ($) =>
      $.send(ToastProvider, {
        _tag: "RequestedAdd",
        toast: {
          id: "reload",
          title: "FleetFrog was updated",
          description: "Reload the page to keep using it.",
          type: "reload",
          timeout: 0,
        },
      }),
  },
  view: (h) => h.text(""),
});
