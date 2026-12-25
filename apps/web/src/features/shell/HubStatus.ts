import { Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { CloudOff, RefreshCw } from "lucide";

import { HubState } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { externalLink, guideLink, releaseNotes } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";

import { agentsUpdate, UpdateAgents, updateEveryAgent } from "../fleet/AgentUpdate.ts";
import { fleetNotices, type FleetNotice } from "../fleet/fleetNotices.ts";

import type { View } from "effect/ui";

const Message = UiSchema.TaggedEnum({
  ChangedMenu: { open: Schema.Boolean },
  ChangedAnnouncement: { active: Schema.Boolean },
  RequestedUpdateAll: {},
  SucceededUpdateAgents: {},
  FailedUpdateAgents: { message: Schema.String },
});
type Message = typeof Message.Type;

const statuses = {
  Connecting: { label: "Connecting…", tone: "text-ink-muted", icon: null, details: null },
  Live: { label: "Connected", tone: "text-clean", icon: null, details: null },
  Restarting: {
    label: "Waiting for the hub to restart",
    tone: "text-changes",
    icon: CloudOff,
    details: "The hub was stopped. This page will reconnect by itself when it starts again.",
  },
  Reconnecting: {
    label: "Hub unreachable, retrying",
    tone: "text-danger",
    icon: CloudOff,
    details: "This page may be out of date.",
  },
  Outdated: {
    label: "Out of date",
    tone: "text-changes",
    icon: RefreshCw,
    details: "FleetFrog was updated. Reload the page to keep using it.",
  },
} as const;

const noticeTones = { danger: "text-danger", changes: "text-changes", sync: "text-sync" } as const;

const rowClass = "flex items-start gap-2.5 rounded px-3 py-2 text-sm";

function noticeRow(h: Html.H<Message>, notice: FleetNotice, updating: boolean) {
  const { kind, icon, tone, title, detail } = notice;

  const text = [
    h.span.class("block font-medium wrap-anywhere max-xs:wrap-break-word").children(title),
    h.span.class("block text-ink-muted wrap-anywhere max-xs:wrap-break-word").children(detail),
  ];

  const symbol = Icon(h, icon, "mt-0.5 " + noticeTones[tone]);

  return h.li.key(kind).children(
    kind === "release"
      ? h.div
          .class(rowClass)
          .children(
            symbol,
            h.div
              .class("min-w-0")
              .children(
                text,
                h.div
                  .class("mt-1 flex flex-wrap gap-x-4 gap-y-1")
                  .children(
                    externalLink(h, "What's new", releaseNotes(notice.version)),
                    guideLink(h, "How to update", "install.md#update"),
                  ),
              ),
          )
      : h.a
          .attr("href", notice.href)
          .on("click", Message.ChangedMenu({ open: false }))
          .class(rowClass + " hover:bg-surface-raised")
          .children(symbol, h.span.class("min-w-0").children(text)),
    kind === "agentUpdates" &&
      h.div.class("ps-9.5 pe-3 pt-0.5 pb-2").children(
        Button(h, {
          tone: "primary",
          size: "compact",
          className: "pointer-coarse:min-h-10",
          disabled: updating,
          onPress: Message.RequestedUpdateAll(),
        }).children(`Update to ${notice.version}`),
      ),
  );
}

export const HubStatus = Html.component({
  name: "HubStatus",
  props: Schema.Struct({
    status: HubState.fields.status,
    stale: Schema.NullOr(Schema.DateTimeUtc),
    fleet: Schema.NullOr(Fleet),
  }),
  model: Schema.Struct({ open: Schema.Boolean, announcing: Schema.Boolean }),
  message: Message,
  queries: { now: { query: Now, args: () => ({}) } },
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ open: false, announcing: false }),
    update: {
      ChangedMenu: ($, { open }) => $.evolve({ open }),
      ChangedAnnouncement: ($, { active }) => $.evolve({ announcing: active }),
      RequestedUpdateAll: ($) =>
        $.props.fleet === null
          ? $.model
          : $.evolve({ open: false })
              .send(ToastProvider, agentsUpdate.cleared)
              .run(updateEveryAgent($.props.fleet)),
      SucceededUpdateAgents: ($) => $.model,
      FailedUpdateAgents: ($, { message }) =>
        $.evolve({}).send(ToastProvider, agentsUpdate.failed(message)),
    },
    subscriptions: ({ props }) => [
      props.stale !== null &&
        Subscription.make(
          "announce",
          Stream.make(
            { active: false, delay: 0 },
            { active: true, delay: 5000 },
            { active: false, delay: 6000 },
          ).pipe(
            Stream.mapEffect(({ active, delay }) =>
              Effect.succeed(Message.ChangedAnnouncement({ active })).pipe(Effect.delay(delay)),
            ),
          ),
        ),
    ],
    view: (h, { open, announcing }) => {
      const { status, stale, fleet } = h.props;
      const { label, tone, icon, details } = statuses[status];

      const notices =
        status === "Live" && fleet !== null && AsyncResult.isSuccess(h.queries.now)
          ? fleetNotices(fleet, h.queries.now.value)
          : [];

      const nothingToShow =
        status === "Live" ? "Nothing needs attention." : "Connecting to the hub.";

      const [first] = notices;
      const others = notices.length - 1;
      const shown = first?.label ?? label;
      const summary = shown + (others > 0 ? `, and ${others} more` : "");
      const shownTone = first === undefined ? tone : noticeTones[first.tone];

      const connection = details === null ? null : `${label}. ${details}`;

      const explanation: ReadonlyArray<View.Children<Message, never>[number]> =
        connection === null
          ? []
          : [
              connection,
              ...(stale === null
                ? []
                : [" Last updated ", RelativeTime(h, { props: { at: stale } }), "."]),
            ];

      return h.div.class("relative min-w-0").children(
        h.span
          .attr("role", "status")
          .class("sr-only")
          .children(connection ?? summary),
        Menu(h, {
          key: "status",
          label: summary,
          open,
          onOpenChange: (next) => Message.ChangedMenu({ open: next }),
          triggerClass:
            "flex h-10 min-w-10 max-w-full items-center justify-center gap-2 rounded-md px-2 text-sm text-ink-muted max-xs:min-w-0 max-xs:px-1 hover:bg-surface-raised hover:text-ink",
          trigger: [
            h.span
              .key(status)
              .class(
                "flex min-w-0 items-center gap-2 " +
                  (status === "Connecting" ? "appears-late" : ""),
              )
              .children(
                notices.length > 0 &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "grid size-5 place-items-center rounded-full border border-current text-xs font-semibold tabular-nums lg:hidden " +
                        shownTone,
                    )
                    .children(String(notices.length)),
                h.span
                  .attr("aria-hidden", "true")
                  .class(
                    `size-2 shrink-0 rounded-full bg-current ${first || icon || status === "Connecting" ? "max-lg:hidden" : ""} ${shownTone}`,
                  ),
                status === "Connecting" && Spinner(h, "lg:hidden", "size-4"),
                icon && Icon(h, icon, "size-5 lg:hidden " + tone),
                h.span.class("max-lg:sr-only lg:truncate").children(shown),
                others > 0 &&
                  h.span
                    .attr("aria-hidden", "true")
                    .class("shrink-0 tabular-nums max-lg:hidden")
                    .children(`+${others}`),
              ),
          ],
          content:
            notices.length > 0
              ? [
                  h.ul.children(
                    notices.map((notice) => noticeRow(h, notice, h.isRunning(UpdateAgents))),
                  ),
                ]
              : [
                  h.p
                    .class("px-3 py-2 text-sm")
                    .children(...(explanation.length > 0 ? explanation : [nothingToShow])),
                ],
        }),
        explanation.length > 0 &&
          h.div
            .class(
              "pointer-events-none absolute -end-12 z-[5] mt-2.5 w-52 max-xs:-end-7 max-xs:w-[90cqw] sm:w-64 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-ink shadow-xl transition-[opacity,visibility] duration-150 " +
                (announcing && !open ? "visible opacity-100" : "invisible opacity-0"),
            )
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "absolute -top-[5px] end-[3.875rem] max-xs:end-10 size-2 rotate-45 border-s border-t border-line bg-surface",
                ),
              ...explanation,
            ),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(Now.layer, UpdateAgents.layer)));
