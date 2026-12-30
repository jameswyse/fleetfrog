import { Effect, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { ConnectedDevice } from "@fleetfrog/protocol/dashboard/rpcs";

const result = Html.ref("DisconnectResult", "p");
const focusResult = HtmlCommand.focus(result, () => Component.noop);

const connectedTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "medium",
});

class ReadDevices extends Query.StreamService<ReadDevices>()("Account/devices", {
  args: { owner: Schema.String },
  success: watchResult(Schema.Array(ConnectedDevice)),
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ owner }) =>
          hub.watch((client) =>
            Stream.fromEffect(
              client.ListConnectedDevices({}, { headers: { "x-fleetfrog-owner": owner } }),
            ).pipe(Stream.repeat(Schedule.spaced("30 seconds"))),
          ),
    ),
  );
}

const refreshDevices = Command.make("Account/refreshDevices", {}, () =>
  ReadDevices.invalidate().pipe(Effect.as(Component.noop)),
);

const Message = UiSchema.TaggedEnum({
  Retry: {},
  Disconnect: { id: Schema.String },
  Done: {},
  Failed: { message: Schema.String },
});

class Disconnect extends Command.Service<Disconnect>()("Account/disconnect", {
  args: { id: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ id }) =>
          hub
            .write((client) => client.DisconnectDevice({ id }))
            .pipe(
              Effect.tap(() => ReadDevices.invalidate()),
              Effect.match({
                onSuccess: () => Message.Done(),
                onFailure: ({ message }) => Message.Failed({ message }),
              }),
            ),
    ),
  );
}

export const ConnectedDevices = Html.component({
  name: "ConnectedDevices",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    busy: Schema.Boolean,
    disconnected: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { devices: { query: ReadDevices, args: ({ props }) => props } },
})
  .make({
    init: () => ({ busy: false, disconnected: false, problem: null }),
    update: {
      Retry: ($) => $.run(refreshDevices.make({})),
      Disconnect: ($, { id }) =>
        $.model.busy
          ? $.model
          : $.evolve({ busy: true, disconnected: false, problem: null }).run(
              Disconnect.make({ id }),
            ),
      Done: ($) => $.evolve({ busy: false, disconnected: true }).run(focusResult),
      Failed: ($, { message }) => $.evolve({ busy: false, problem: message }),
    },
    view: (h, model) => {
      const devices = h.queries.devices;

      if (!AsyncResult.isSuccess(devices)) {
        return h.div();
      }

      if (devices.value._tag === "Failed") {
        return SettingsSection(h, {
          title: "Connected devices",
          children: [
            SettingsRow(h, {
              title: "Couldn't load devices.",
              control: Button(h, { onPress: Message.Retry(), disabled: devices.waiting }).children(
                "Try again",
              ),
            }),
          ],
        });
      }

      const rows = devices.value.value;

      if (!rows.length && !model.disconnected) {
        return h.div();
      }

      return SettingsSection(h, {
        title: "Connected devices",
        children: [
          model.disconnected &&
            h.p
              .ref(result)
              .attr("tabindex", "-1")
              .class("px-5 py-3 text-sm")
              .children("Device disconnected."),
          model.problem &&
            h.p.attr("role", "alert").class("px-5 py-3 text-danger").children(model.problem),
          ...rows.map((device) => {
            const connected = "Connected " + connectedTime.format(new Date(device.connectedAt));

            return SettingsRow(h, {
              title: h.bdi.class("wrap-anywhere").children(device.label),
              description: connected,
              control: Button(h, {
                onPress: Message.Disconnect({ id: device.id }),
                disabled: model.busy,
                focusableWhenDisabled: true,
              }).children(
                "Disconnect",
                h.span.class("sr-only").children(" ", device.label, ", ", connected),
              ),
            }).key(device.id);
          }),
        ],
      });
    },
  })
  .pipe(Component.provide([ReadDevices.layer, Disconnect.layer]));
