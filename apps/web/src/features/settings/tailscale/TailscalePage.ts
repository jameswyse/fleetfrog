import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, watchResult } from "#/rpc/Hub.ts";
import { notice } from "#/ui/notice.ts";
import { save, SaveState } from "#/ui/SaveState.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  IgnoredTailscaleDeviceChange,
  TailscaleStatus,
} from "@fleetfrog/protocol/domain/tailscale";

import { TailscaleConnection } from "./TailscaleConnection.ts";
import { UnpairedDevices } from "./UnpairedDevices.ts";

class LiveTailscale extends Query.StreamService<LiveTailscale>()("web/LiveTailscale", {
  args: {},
  success: watchResult(Schema.NullOr(TailscaleStatus)),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchTailscale())),
  );
}

class ChangeIgnoredDevices extends Command.Service<ChangeIgnoredDevices>()(
  "web/ChangeIgnoredTailscaleDevices",
  { args: IgnoredTailscaleDeviceChange.fields, success: SaveState },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (change) =>
        save(hub.write((client) => client.ChangeIgnoredTailscaleDevices(change))),
    ),
  );
}

const ignoredChange = notice("ignored-tailscale-devices");

const heading = Html.ref("TailscaleHeading", "h1");
const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

const Message = UiSchema.TaggedEnum({
  PressedIgnore: IgnoredTailscaleDeviceChange.fields,
  FinishedIgnoring: { state: SaveState },
  LostFocus: {},
});

export const TailscalePage = Html.component({
  name: "TailscalePage",
  props: Schema.Struct({}),
  model: Schema.Struct({ saving: Schema.Boolean }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: { fleet: fleetQuery, tailscale: { query: LiveTailscale, args: () => ({}) } },
})
  .make({
    init: () => ({ saving: false }),
    update: {
      PressedIgnore: ($, change) =>
        $.model.saving
          ? $.model
          : $.set({ saving: true })
              .send(ToastProvider, ignoredChange.cleared)
              .run(
                ChangeIgnoredDevices.make(change).pipe(
                  Command.map((state) => Message.FinishedIgnoring({ state })),
                ),
              ),
      FinishedIgnoring: ($, { state }) =>
        state._tag === "Failed"
          ? $.set({ saving: false }).send(ToastProvider, ignoredChange.failed(state.message))
          : $.set({ saving: false }).run(focusHeading),
      LostFocus: ($) => $.run(focusHeading),
    },
    view: (h, { saving }) => {
      const { tailscale, fleet } = h.queries;
      const read = AsyncResult.isSuccess(tailscale) ? tailscale.value : null;
      const status = read?._tag === "Ready" ? read.value : null;

      return SidebarPage(h, {
        title: "Tailscale",
        heading,
        content: [
          read === null && waitingForHub(h, fleet, "settings"),
          read?._tag === "Failed" &&
            h.p
              .attr("role", "alert")
              .class("py-16 text-center text-sm text-danger")
              .children(read.message),
          read?._tag === "Ready" &&
            TailscaleConnection(h, {
              key: "connection",
              props: {
                connection: status && { readAt: status.readAt, failure: status.failure },
              },
              onEmit: { LostFocus: () => Message.LostFocus() },
            }),
          status !== null &&
            status.readAt !== null &&
            UnpairedDevices(h, {
              status,
              machines: currentFleet(fleet)?.machines ?? [],
              saving,
              onChangeIgnored: (change) => Message.PressedIgnore(change),
            }),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveTailscale.layer, ChangeIgnoredDevices.layer]));
