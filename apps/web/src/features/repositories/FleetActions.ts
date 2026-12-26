import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChevronDown, Ellipsis } from "lucide";

import { writeProblem } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { Menu } from "#/ui/Menu.ts";
import { actionButton, menuButton } from "#/ui/MenuItem.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { PullDialog } from "../actions/PullDialog.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { fleetActions, fleetScope } from "./gridActions.ts";
import { focusRing } from "./gridMessages.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import { RescanFleet, rescanNotice } from "./rescanFleet.ts";

const trigger = Html.ref("Fleet actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);

const RequestFailure = batchResults.FailedToConfirm.error;

const Model = Schema.Struct({
  error: Schema.NullOr(RequestFailure),
  open: Schema.Boolean,
  pulling: Schema.Boolean,
});

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: {},
  RequestedPull: {},
  ClosedPull: {},
  RequestedRescan: {},
  FailedRescan: { error: RequestFailure },
  SucceededRescan: {},
});

export const FleetActions = Html.component({
  name: "FleetActions",
  props: Schema.Struct({
    fleet: RepositoryFleet,
    machine: Schema.NullOr(Machine),
    live: Schema.Boolean,
  }),
  model: Model,
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: { session: { query: CurrentSession, args: () => ({}) } },
})
  .make({
    init: () => ({
      error: null,
      open: false,
      pulling: false,
    }),
    update: {
      ChangedOpen: ($, { open }) => $.evolve({ open }),
      RequestedFetch: ($) =>
        $.evolve({ error: null })
          .send(ToastProvider, actionStart.cleared)
          .run(startBatch({ _tag: "Fetch", scope: fleetScope($.props.machine) })),
      Started: ($) =>
        $.model.open ? $.evolve({ error: null, open: false }).run(focusTrigger) : $.model,
      FailedToConfirm: ($, { error }) =>
        $.model.open
          ? $.evolve({ error })
          : $.send(ToastProvider, actionStart.unfinished("fetch", writeProblem(error))),
      RequestedPull: ($) => $.evolve({ open: false, pulling: true }),
      ClosedPull: ($) => $.evolve({ pulling: false }).run(focusTrigger),
      RequestedRescan: ($) =>
        $.evolve({ error: null })
          .send(ToastProvider, rescanNotice.cleared)
          .run(
            RescanFleet.make({ target: fleetScope($.props.machine) }).pipe(
              Command.match({
                onSuccess: () => Message.SucceededRescan(),
                onFailure: (error) => Message.FailedRescan({ error }),
              }),
            ),
          ),
      FailedRescan: ($, { error }) =>
        $.model.open
          ? $.evolve({ error })
          : $.send(ToastProvider, rescanNotice.unfinished("rescan", writeProblem(error))),
      SucceededRescan: ($) =>
        $.model.open ? $.evolve({ error: null, open: false }).run(focusTrigger) : $.model,
    },
    view: (h, model) => {
      const { fleet, machine, live } = h.props;
      const admin = isAdmin(h.queries.session);

      const online = machine !== null && machine.connection._tag === "Online";
      const label = machine === null ? "Fleet actions" : machineLabel(machine);
      const menuLabel = machine === null ? label : `${label}, ${online ? "online" : "offline"}`;
      const scope = fleetScope(machine);

      const { fetch, pull, rescan, settings } = fleetActions(
        h,
        { fleet, machine, live, admin },
        {
          onFetch: Message.RequestedFetch(),
          onPull: Message.RequestedPull(),
          onRescan: Message.RequestedRescan(),
        },
      );

      const fetching = h.isRunning(StartBatch);
      const rescanning = h.isRunning(RescanFleet);
      const busy = fetching || rescanning;

      const triggerClass =
        machine === null
          ? "inline-flex min-h-9 @max-[65rem]:px-2 items-center gap-2 rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-raised"
          : "group relative flex min-h-12 w-52 max-sm:w-40 max-sm:px-2 max-sm:gap-1 min-w-full items-center justify-center gap-2 px-7 hover:bg-surface-raised " +
            focusRing;

      const triggerContent =
        machine === null
          ? [
              h.span.class("@max-[65rem]:sr-only").children("Fleet actions"),
              Icon(h, Ellipsis, "size-4 @min-[65rem]:hidden"),
              Icon(h, ChevronDown, "size-4 text-ink-muted @max-[65rem]:hidden"),
            ]
          : [
              h.span
                .attr("aria-hidden", "true")
                .class(`size-2 shrink-0 rounded-full ${online ? "bg-clean" : "bg-ink-muted"}`),
              MachineGlyph(h, { key: machine.id, machine, className: "text-ink-muted" }),
              h.span.class("min-w-0 truncate font-semibold").attr("title", label).children(label),
              h.span.class("sr-only").children(online ? ", online" : ", offline"),
              Icon(
                h,
                ChevronDown,
                "absolute end-2 text-ink-muted opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
              ),
            ];

      const closePull = () => Message.ClosedPull();

      return h.div.class("contents").children(
        Menu(h, {
          key: "actions",
          label: menuLabel,
          open: model.open,
          initialFocus: false,
          triggerRef: trigger,
          onOpenChange: (open) => Message.ChangedOpen({ open }),
          triggerClass,
          trigger: triggerContent,
          content: [
            actionButton(h, fetch, { busy, progress: fetching ? "Starting…" : null }),
            actionButton(h, pull, { busy }),
            actionButton(h, rescan, { busy, progress: rescanning ? "Requesting rescan…" : null }),
            settings && menuButton(h, settings, Message.ChangedOpen({ open: false })),
            h.p
              .attr("role", "status")
              .class("px-3 text-sm text-danger")
              .children(model.error?.message),
          ],
        }),
        model.pulling &&
          PullDialog(h, {
            key: "pull",
            props: { fleet, scope },
            onEmit: { Closed: closePull, Started: closePull },
          }),
      );
    },
  })
  .pipe(Component.provide(RescanFleet.layer), Component.provide(StartBatch.layer));
