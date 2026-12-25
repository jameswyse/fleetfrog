import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { sandboxProviderNames, type SandboxProvider } from "@fleetfrog/protocol/domain/sandbox";

import { connectionSection } from "../connections/connectionSection.ts";
import { LiveSandboxes } from "./liveSandboxes.ts";

const Message = UiSchema.TaggedEnum({ LostFocus: {} });

type ProviderConnection = Omit<
  Parameters<typeof connectionSection>[0],
  "service" | "reading" | "disconnect"
>;

export function sandboxProviderPage(provider: SandboxProvider, connection: ProviderConnection) {
  const service = sandboxProviderNames[provider];
  const heading = Html.ref(`${service} heading`, "h1");

  const Connection = connectionSection({
    ...connection,
    service,
    reading: "Reading sandboxes…",
    disconnect: (client) => client.DisconnectSandboxes({ provider }),
  });

  return Html.component({
    name: `${service}Page`,
    props: Schema.Struct({}),
    model: Schema.Null,
    message: Message,
    queries: { fleet: fleetQuery, sandboxes: { query: LiveSandboxes, args: () => ({}) } },
  })
    .make({
      init: () => null,
      update: {
        LostFocus: ($) => $.run(HtmlCommand.focus(heading, () => Component.noop)),
      },
      view: (h) => {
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
            read?._tag === "Ready" &&
              Connection(h, {
                key: "connection",
                props: {
                  connection: connected
                    ? { readAt: connected.reading?.readAt ?? null, failure: connected.failure }
                    : null,
                },
                onEmit: { LostFocus: () => Message.LostFocus() },
              }),
          ],
        });
      },
    })
    .pipe(Component.provide(LiveSandboxes.layer));
}
