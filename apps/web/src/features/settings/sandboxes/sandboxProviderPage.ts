import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { sandboxProviderNames, type SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import { connectionForm } from "../connections/connectionForm.ts";
import { ConnectionStatus } from "../connections/ConnectionStatus.ts";
import { disconnectDialog } from "../connections/disconnectDialog.ts";
import { LiveSandboxes } from "./liveSandboxes.ts";

const Message = UiSchema.TaggedEnum({
  Connected: {},
  FoundNoButton: {},
  RequestedKey: {},
  RequestedDisconnect: {},
  ClosedKey: {},
  ClosedDisconnect: { disconnected: Schema.Boolean },
});

type ConnectionForm = Parameters<typeof connectionForm>[0];

export function sandboxProviderPage(
  provider: SandboxProvider,
  { disconnecting, ...form }: Omit<ConnectionForm, "service"> & { readonly disconnecting: string },
) {
  const service = sandboxProviderNames[provider];
  const noun = form.label.toLowerCase();

  const { Form } = connectionForm({ service, ...form });

  const Disconnect = disconnectDialog({
    service,
    consequence: disconnecting,
    disconnect: (client) => client.DisconnectSandboxes({ provider }),
  });

  const heading = Html.ref(`${service} heading`, "h1");
  const replaceKey = Html.ref(`Replace the ${service} ${noun}`, "button");
  const disconnect = Html.ref(`Disconnect ${service}`, "button");

  const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

  return Html.component({
    name: `${service}Page`,
    props: Schema.Struct({}),
    model: Schema.Struct({ dialog: Schema.NullOr(Schema.Literals(["Key", "Disconnect"])) }),
    message: Message,
    queries: { fleet: fleetQuery, sandboxes: { query: LiveSandboxes, args: () => ({}) } },
  })
    .make({
      init: () => ({ dialog: null }),
      update: {
        Connected: ($) => $.run(focusHeading),
        FoundNoButton: ($) => $.run(focusHeading),
        RequestedKey: ($) => $.set({ dialog: "Key" }),
        RequestedDisconnect: ($) => $.set({ dialog: "Disconnect" }),
        ClosedKey: ($) =>
          $.set({ dialog: null }).run(
            HtmlCommand.focus(replaceKey, ({ found }) =>
              found ? Component.noop : Message.FoundNoButton(),
            ),
          ),
        ClosedDisconnect: ($, { disconnected }) => {
          const closed = $.set({ dialog: null });

          return disconnected
            ? closed
            : closed.run(HtmlCommand.focus(disconnect, () => Component.noop));
        },
      },
      view: (h, { dialog }) => {
        const { sandboxes, fleet } = h.queries;
        const read = AsyncResult.isSuccess(sandboxes) ? sandboxes.value : null;

        const connected =
          read?._tag === "Ready"
            ? read.value.connected.find((candidate) => candidate.provider === provider)
            : undefined;

        return SidebarPage(h, {
          title: service,
          heading,
          content: [
            read === null && waitingForHub(h, fleet, "settings"),
            read?._tag === "Failed" &&
              h.p
                .attr("role", "alert")
                .class("py-16 text-center text-sm text-danger")
                .children(read.message),
            connected !== undefined &&
              ConnectionStatus(h, {
                title: "Connected",
                reading: "Reading sandboxes…",
                readAt: connected.reading?.readAt ?? null,
                failure: connected.failure,
                actions: [
                  Button(h, { onPress: Message.RequestedKey() })
                    .ref(replaceKey)
                    .children(`Replace ${noun}`),
                  Button(h, { onPress: Message.RequestedDisconnect() })
                    .ref(disconnect)
                    .children("Disconnect"),
                ],
              }),
            read?._tag === "Ready" &&
              dialog !== "Key" &&
              h.div.attr("hidden", connected === undefined ? undefined : "").children(
                SettingsSection(h, {
                  title: `Connect ${service}`,
                  children: [
                    h.div.class("px-5 py-4 max-xs:px-3").children(
                      Form(h, {
                        key: "first",
                        props: { connected: connected !== undefined, account: null, dialog: null },
                        onEmit: { Done: () => Message.Connected() },
                      }),
                    ),
                  ],
                }),
              ),
            dialog === "Key" &&
              Form(h, {
                key: "replacement",
                props: { connected: true, account: null, dialog: `Replace the ${service} ${noun}` },
                onEmit: { Done: () => Message.ClosedKey() },
              }),
            dialog === "Disconnect" &&
              Disconnect(h, {
                key: "disconnect",
                props: { name: service },
                onEmit: {
                  Closed: ({ disconnected }) => Message.ClosedDisconnect({ disconnected }),
                },
              }),
          ],
        });
      },
    })
    .pipe(Component.provide(LiveSandboxes.layer));
}
