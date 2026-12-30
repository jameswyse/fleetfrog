import { DateTime, Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError, watchResult } from "#/rpc/Hub.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { externalLink, guideLink } from "#/ui/guideLink.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { Switch } from "#/ui/TextField.ts";
import { TraceStatus } from "@fleetfrog/protocol/domain/tracing";

import { unreadSettings } from "../unreadSettings.ts";

class LiveTracing extends Query.StreamService<LiveTracing>()("web/LiveTracing", {
  args: {},
  success: watchResult(TraceStatus),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchTracing())),
  );
}

class SendTraces extends Command.Service<SendTraces>()("web/SendTraces", {
  args: { enabled: Schema.Boolean },
  success: Schema.Void,
  error: HubRequestError,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => (change) => hub.write((client) => client.SetTracing(change))),
  );
}

const Message = UiSchema.TaggedEnum({
  Toggled: { enabled: Schema.Boolean },
  FinishedSaving: { state: SaveState },
});

function lastExport({ destination, enabled, lastSent, failure }: TraceStatus) {
  if (enabled && failure) {
    const since = dateAndTime.format(DateTime.toEpochMillis(failure.since));
    const summary = `Delivery problems since ${since}.`;

    if (failure.status !== null && failure.status >= 200 && failure.status < 300) {
      return `${summary} The hub couldn't confirm delivery of all traces to ${destination}.`;
    }

    return failure.status === null
      ? `${summary} The hub didn't get a complete response from ${destination}.`
      : `${summary} ${destination} refused the traces (HTTP ${failure.status}).`;
  }

  return lastSent
    ? `Sent ${dateAndTime.format(DateTime.toEpochMillis(lastSent))}`
    : "Nothing sent yet";
}

export const TracingSettings = Html.component({
  name: "TracingSettings",
  props: Schema.Struct({ route: AppRoute.subset(["TracingSettings"]) }),
  model: Schema.Struct({ state: SaveState }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    tracing: { query: LiveTracing, args: () => ({}) },
  },
})
  .make({
    init: () => ({ state: SaveState.Idle() }),
    update: {
      Toggled: ($, change) =>
        $.run(
          SendTraces.make({ enabled: change.enabled }).pipe(finishSaving(Message.FinishedSaving)),
        ),
      FinishedSaving: ($, { state }) => $.evolve({ state }),
    },
    view: (h, { state }) => {
      const { tracing, fleet } = h.queries;
      const result = AsyncResult.isSuccess(tracing) ? tracing.value : null;
      const status = result?._tag === "Ready" ? result.value : null;
      const saving = h.isRunning(SendTraces);
      const failed = status !== null && status.enabled && status.failure !== null;

      const viewer = status?.viewer
        ? { control: externalLink(h, "Open traces", status.viewer) }
        : {};

      return SidebarPage(h, {
        title: "Tracing",
        content: [
          unreadSettings(h, result, fleet),
          status &&
            SettingsSection(h, {
              title: "OpenTelemetry tracing",
              status: SaveStatus(h, { state: saving ? SaveState.Saving() : state }),
              children:
                status.destination === null
                  ? [
                      SettingsRow(h, {
                        title: "The hub sends no traces anywhere",
                        description: h.span.children(
                          "Set ",
                          h.code
                            .class("wrap-anywhere")
                            .children("OTEL_EXPORTER_OTLP_TRACES_ENDPOINT"),
                          " to your receiver's full URL in the hub environment. Restart the hub, then turn tracing on here.",
                        ),
                        children: [
                          guideLink(
                            h,
                            "Set up tracing with Docker Compose",
                            "hosting.md#send-traces-to-an-opentelemetry-receiver",
                          ),
                        ],
                        ...viewer,
                      }),
                    ]
                  : [
                      status.development
                        ? SettingsRow(h, {
                            title: "Development tracing is on",
                            description:
                              "Unset FLEETFROG_TRACE_PORT and restart the hub to turn it off.",
                          })
                        : SettingsRow(h, {
                            title: "Send traces",
                            htmlFor: "send-traces",
                            description:
                              "Record how long requests, background jobs and database queries take and whether they succeed, and send that only to the address below. Traces leave out query text and the contents of your sessions. Tracing uses extra CPU, so turn it off when you're finished.",
                            control: Switch(h, {
                              id: "send-traces",
                              label: "Send traces",
                              descriptionId: "send-traces-description",
                              checked: status.enabled,
                              readOnly: saving,
                              onToggle: (enabled) => Message.Toggled({ enabled }),
                            }),
                          }),
                      SettingsRow(h, {
                        title: "Sends to",
                        description: h.code.class("wrap-anywhere").children(status.destination),
                      }),
                      SettingsRow(h, {
                        title: "Last export",
                        description: h.span.class("wrap-anywhere").children(
                          h.span
                            .attr("role", "status")
                            .class("text-danger")
                            .children(failed && lastExport(status)),
                          !failed && lastExport(status),
                        ),
                        ...viewer,
                      }),
                    ],
            }),
        ],
      });
    },
  })
  .pipe(Component.provide([LiveTracing.layer, SendTraces.layer]));
