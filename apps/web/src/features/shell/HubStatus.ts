import { DateTime, Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Bell, ChevronRight, CloudOff, RefreshCw } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { HubState } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { speakAge } from "#/ui/formatRelativeTime.ts";
import { externalLink, guideLink, releaseNotes } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { plural } from "#/ui/plural.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { AlertId } from "@fleetfrog/protocol/domain/alert";
import { Fleet } from "@fleetfrog/protocol/domain/fleet";

import { alertIcons, alertTones } from "../alerts/alertLevels.ts";
import { alertsQuery, currentAlerts } from "../alerts/liveAlerts.ts";
import { RevealListedAlert } from "../alerts/revealAlert.ts";
import { agentsUpdate, UpdateAgents, updateEveryAgent } from "../fleet/AgentUpdate.ts";
import { fleetOffers, type FleetOffer } from "../fleet/fleetOffers.ts";
import { quickRestart } from "./UpdateScreen.ts";

import type { View } from "effect/ui";

import type { ActiveAlert } from "@fleetfrog/protocol/domain/alert";

const Message = UiSchema.TaggedEnum({
  ChangedMenu: { open: Schema.Boolean },
  ChoseAlert: { id: AlertId },
  LostConnection: {},
  RestoredConnection: {},
  RequestedUpdateAll: {},
  SucceededUpdateAgents: {},
  FailedUpdateAgents: { message: Schema.String },
});
type Message = typeof Message.Type;

const statuses = {
  Restarting: {
    label: "Restarting",
    tone: "text-changes",
    icon: CloudOff,
    details: "The hub is restarting. This page will reconnect automatically.",
  },
  Reconnecting: {
    label: "Offline",
    tone: "text-danger",
    icon: CloudOff,
    details: "Can't reach the hub. Reconnecting…",
  },
  Outdated: {
    label: "Out of date",
    tone: "text-changes",
    icon: RefreshCw,
    details: "FleetFrog was updated. Reload the page to keep using it.",
  },
} as const;

const announcements = {
  quiet: "",
  lost: "Lost connection to the hub. Readings are out of date.",
  restored: "Hub connection restored.",
};

const lostConnection = Subscription.make(
  "lostConnection",
  Stream.fromEffect(Effect.succeed(Message.LostConnection()).pipe(Effect.delay(quickRestart))),
);

const rowClass = "flex items-start gap-2.5 rounded px-3 py-2 text-sm";

const rowText = (h: Html.H<Message>, { title, detail }: Pick<ActiveAlert, "title" | "detail">) => [
  h.span.class("block font-medium wrap-anywhere max-xs:wrap-break-word").children(title),
  h.span.class("block text-ink-muted wrap-anywhere max-xs:wrap-break-word").children(detail),
];

function row(
  h: Html.H<Message>,
  {
    href,
    icon,
    onPress = Message.ChangedMenu({ open: false }),
    ...text
  }: Parameters<typeof rowText>[1] & {
    href: string | null;
    icon: View.Content<Message>;
    onPress?: Message;
  },
) {
  const body = h.span.class("min-w-0").children(rowText(h, text));

  return href === null
    ? h.div.class(rowClass).children(icon, body)
    : h.a
        .attr("href", href)
        .on("click", onPress)
        .class(rowClass + " hover:bg-surface-raised")
        .children(icon, body);
}

const alertRow = (
  h: Html.H<Message>,
  { id, level, title, detail, path }: ActiveAlert,
  offline: boolean,
) =>
  h.li.key(id).children(
    row(h, {
      href: offline ? null : path,
      icon: Icon(h, alertIcons[level], "mt-0.5 " + alertTones[level]),
      onPress: Message.ChoseAlert({ id }),
      title,
      detail,
    }),
  );

function offerRow(h: Html.H<Message>, offer: FleetOffer, updating: boolean) {
  const icon = Icon(h, offer.icon, "mt-0.5 text-changes");

  return h.li.key(offer.kind).children(
    offer.kind === "release"
      ? h.div
          .class(rowClass)
          .children(
            icon,
            h.div
              .class("min-w-0")
              .children(
                rowText(h, offer),
                h.div
                  .class("mt-1 flex flex-wrap gap-x-4 gap-y-1")
                  .children(
                    externalLink(h, "What's new", releaseNotes(offer.version)),
                    guideLink(h, "How to update", "install.md#update"),
                  ),
              ),
          )
      : [
          row(h, { ...offer, icon }),
          h.div.class("ps-9.5 pe-3 pt-0.5 pb-2").children(
            Button(h, {
              tone: "primary",
              size: "compact",
              className: "pointer-coarse:min-h-10",
              disabled: updating,
              onPress: Message.RequestedUpdateAll(),
            }).children(`Update to ${offer.version}`),
          ),
        ],
  );
}

export const HubStatus = Html.component({
  name: "HubStatus",
  props: Schema.Struct({
    status: HubState.fields.status,
    stale: Schema.NullOr(Schema.DateTimeUtc),
    fleet: Schema.NullOr(Fleet),
    admin: Schema.Boolean,
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    connection: Schema.Literals(["quiet", "lost", "restored"]),
  }),
  message: Message,
  queries: {
    alerts: alertsQuery,
    now: {
      query: Now,
      args: ({ model, props }) => (model.open && props.stale !== null ? {} : undefined),
    },
  },
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ open: false, connection: "quiet" }),
    onPropsChange: ({ status }, previous) =>
      status === "Live" && previous.status !== "Live" ? Message.RestoredConnection() : undefined,
    update: {
      ChangedMenu: ($, { open }) => $.evolve({ open }),
      ChoseAlert: ($, { id }) =>
        $.evolve({ open: false }).run(RevealListedAlert.make({ id }).pipe(Command.asNoop)),
      LostConnection: ($) => $.evolve({ connection: "lost" }),
      RestoredConnection: ($) =>
        $.model.connection === "lost"
          ? $.evolve({ connection: "restored", open: $.props.admin && $.model.open })
          : $.model,
      RequestedUpdateAll: ($) =>
        $.props.fleet === null || $.props.status !== "Live"
          ? $.model
          : $.evolve({ open: false })
              .send(ToastProvider, agentsUpdate.cleared)
              .run(updateEveryAgent($.props.fleet)),
      SucceededUpdateAgents: ($) => $.model,
      FailedUpdateAgents: ($, { message }) =>
        $.evolve({}).send(ToastProvider, agentsUpdate.failed(message)),
    },
    subscriptions: ({ props: { status } }) => [
      (status === "Reconnecting" || status === "Restarting") && lostConnection,
    ],
    view: (h, { open, connection }) => {
      const { status, stale, fleet, admin } = h.props;
      const now = h.queries.now;

      const notice =
        status === "Outdated" ||
        (connection === "lost" && (status === "Reconnecting" || status === "Restarting"))
          ? statuses[status]
          : null;

      const alerts = admin ? currentAlerts(h.queries.alerts) : [];
      const available = admin && fleet !== null ? fleetOffers(fleet) : [];
      const offers = notice === null ? available : [];
      const [worst] = alerts;
      const [offer] = offers;
      const summary = worst ? plural(alerts.length, "alert") : "Alerts";
      const loading = status === "Connecting" || AsyncResult.isInitial(h.queries.alerts);
      const label = !worst && offer ? `Alerts, ${offer.label}` : summary;
      const menuLabel = [notice?.label, admin && label].filter(Boolean).join(", ");

      return h.div.class("contents").children(
        h.span.attr("role", "status").class("sr-only").children(announcements[connection]),
        h.span
          .attr("aria-live", "polite")
          .class("sr-only")
          .children(worst ? summary : (available[0]?.label ?? "")),
        (admin || notice) &&
          Menu(h, {
            key: "status",
            label: menuLabel,
            open,
            onOpenChange: (next) => Message.ChangedMenu({ open: next }),
            triggerClass:
              "relative flex min-h-10 min-w-10 items-center justify-center rounded-md text-sm text-ink-muted hover:bg-surface-raised hover:text-ink aria-expanded:bg-surface-raised pointer-coarse:min-h-11 pointer-coarse:min-w-11",
            trigger: [
              notice &&
                h.span
                  .class(
                    "flex min-w-0 items-center gap-1.5 px-1.5 font-medium max-xs:absolute max-sm:flex-col max-sm:gap-0 max-sm:px-1 max-sm:text-xs md:max-lg:px-0 " +
                      notice.tone,
                  )
                  .children(
                    Icon(h, notice.icon, "size-5"),
                    h.span
                      .class("truncate @max-[24rem]/page:hidden md:max-lg:hidden")
                      .children(notice.label),
                  ),
              admin &&
                h.span.class("relative grid size-10 shrink-0 place-items-center").children(
                  Icon(h, Bell, notice ? "size-5 max-xs:hidden" : "size-5"),
                  worst
                    ? h.span
                        .attr("aria-hidden", "true")
                        .class(
                          "absolute -end-0.5 grid place-items-center rounded-full px-1 font-semibold tabular-nums text-surface ring-2 ring-surface " +
                            (alerts.length > 9
                              ? "-top-1.5 h-4 text-[0.6875rem] "
                              : "top-0 size-4.5 text-xs ") +
                            (worst.level === "critical" ? "bg-danger" : "bg-changes"),
                        )
                        .children(alerts.length > 99 ? "99+" : String(alerts.length))
                    : offer &&
                        h.span.class(
                          "absolute end-1 top-1 size-2.5 rounded-full bg-changes ring-2 ring-surface",
                        ),
                ),
            ],
            content: [
              notice &&
                h.p
                  .class("px-3 py-2 text-sm")
                  .children(
                    notice.details,
                    stale !== null &&
                      AsyncResult.isSuccess(now) &&
                      now.value - DateTime.toEpochMillis(stale) >= 60_000 &&
                      h.span
                        .class("block text-ink-muted")
                        .children("Last updated ", speakAge(stale, now.value)),
                  ),
              worst || offer
                ? h.ul.children(
                    alerts.map((alert) => alertRow(h, alert, notice !== null)),
                    offers.map((each) =>
                      offerRow(h, each, status !== "Live" || h.isRunning(UpdateAgents)),
                    ),
                  )
                : !notice &&
                  h.p
                    .class("px-3 py-2 text-sm")
                    .children(loading ? "Checking alerts…" : "Nothing needs attention."),
              admin &&
                notice === null &&
                h.a
                  .attr("href", AppRoute.Alerts.href())
                  .on("click", Message.ChangedMenu({ open: false }))
                  .class(
                    "mt-1 flex items-center justify-between rounded-b border-t border-line px-3 py-2 text-sm text-accent-text pointer-coarse:min-h-11 hover:bg-surface-raised",
                  )
                  .children("All alerts", Icon(h, ChevronRight, "rtl:-scale-x-100")),
            ],
          }),
      );
    },
  })
  .pipe(Component.provide([UpdateAgents.layer, RevealListedAlert.layer, Now.layer]));
