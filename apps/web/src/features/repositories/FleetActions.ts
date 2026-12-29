import { Schema } from "effect";
import { Command, Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChevronDown, CloudOff, Ellipsis, FolderDown } from "lucide";

import { writeProblem } from "#/rpc/Hub.ts";
import { CurrentSession } from "#/rpc/SessionService.ts";
import { isAdmin } from "#/rpc/viewerRole.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { Menu } from "#/ui/Menu.ts";
import { actionButton, menuButton } from "#/ui/MenuItem.ts";
import { watchOverflow } from "#/ui/watchOverflow.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { cloneBlocker } from "../actions/actionAvailability.ts";
import { CloneDialog } from "../actions/CloneDialog.ts";
import { PullDialog } from "../actions/PullDialog.ts";
import { actionStart, batchResults, StartBatch, startBatch } from "../actions/StartBatch.ts";
import { toolClass } from "../overview/overviewMenus.ts";
import { fleetActions, fleetScope } from "./gridActions.ts";
import { focusRing } from "./gridMessages.ts";
import { originalFleet } from "./renamedRepositories.ts";
import { RepositoryFleet } from "./repositoryFleet.ts";
import { RescanFleet, rescanNotice } from "./rescanFleet.ts";

const trigger = Html.ref("Fleet actions", "button");
const focusTrigger = HtmlCommand.focus(trigger, () => Component.noop);

const RequestFailure = batchResults.FailedToConfirm.error;

const Model = Schema.Struct({
  error: Schema.NullOr(RequestFailure),
  open: Schema.Boolean,
  shorten: Schema.Boolean,
  showIcon: Schema.Boolean,
  dialog: Schema.NullOr(Schema.Literals(["pull", "clone"])),
});

const Message = UiSchema.TaggedEnum({
  ...batchResults,
  MeasuredName: { shorten: Schema.Boolean },
  MeasuredIcon: { fits: Schema.Boolean },
  ChangedOpen: { open: Schema.Boolean },
  RequestedFetch: {},
  RequestedPull: {},
  RequestedClone: {},
  ClosedDialog: {},
  RequestedRescan: {},
  FailedRescan: { error: RequestFailure },
  SucceededRescan: {},
});

export const FleetActions = Html.component({
  name: "FleetActions",
  props: Schema.Struct({
    fleet: RepositoryFleet,
    machine: Schema.NullOr(Machine),
    heading: Schema.optionalKey(Schema.String),
    columnName: Schema.optionalKey(Schema.String),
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
      shorten: true,
      showIcon: false,
      open: false,
      dialog: null,
    }),
    update: {
      MeasuredIcon: ($, { fits }) => $.evolve({ showIcon: fits }),
      MeasuredName: ($, { shorten }) => $.evolve({ shorten }),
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
      RequestedPull: ($) => $.evolve({ open: false, dialog: "pull" }),
      RequestedClone: ($) => $.evolve({ open: false, dialog: "clone" }),
      ClosedDialog: ($) => $.evolve({ dialog: null }).run(focusTrigger),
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
      const { fleet, machine, live, heading } = h.props;
      const admin = isAdmin(h.queries.session);

      const online = machine !== null && machine.connection._tag === "Online";
      const name = machine === null ? "Fleet actions" : machineLabel(machine);
      const label = h.props.columnName ?? name;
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

      const status = online ? ", online" : ", offline";

      const dot = h.span
        .attr("aria-hidden", "true")
        .class(
          "shrink-0 rounded-full",
          heading === undefined ? "size-2" : "size-1.5",
          online ? "bg-clean" : "bg-ink-muted",
        );

      const triggerClass =
        machine === null
          ? toolClass(false) + " @max-[65rem]:px-2.5"
          : heading !== undefined
            ? "group relative flex w-full min-h-12 items-center justify-center gap-0.5 sm:px-0.75 text-xs font-semibold hover:bg-surface-raised " +
              focusRing
            : "group relative flex min-h-12 w-52 max-sm:w-40 max-sm:px-2 max-sm:gap-1 min-w-full items-center justify-center gap-2 px-7 hover:bg-surface-raised " +
              focusRing;

      const measureName = (icon: boolean) =>
        h.span
          .class(
            "compact-name-measure pointer-events-none invisible absolute inset-x-0 sm:inset-x-0.75 me-px h-0 overflow-hidden",
          )
          .onMount(
            watchOverflow().pipe(
              Mount.map((overflow) =>
                icon
                  ? Message.MeasuredIcon({ fits: !overflow })
                  : Message.MeasuredName({ shorten: overflow }),
              ),
            ),
          )
          .children(
            h.span
              .attr("data-measure", "")
              .class("block w-max whitespace-nowrap", icon && "pe-4.5")
              .children(label),
          );

      const shown = model.shorten ? heading : label;
      const fitsIcon = model.showIcon && shown === label;

      const triggerContent =
        machine === null
          ? [
              h.span.class("@max-[65rem]:sr-only").children("Fleet actions"),
              Icon(h, Ellipsis, "size-4 @min-[65rem]:hidden"),
              Icon(h, ChevronDown, "size-4 text-ink-muted @max-[65rem]:hidden"),
            ]
          : heading !== undefined
            ? [
                heading !== label && measureName(false),
                measureName(true),
                dot.class("compact-connection", !fitsIcon && "compact-without-icon"),
                fitsIcon &&
                  h.span
                    .class("compact-machine-icon shrink-0")
                    .children(
                      MachineGlyph(h, { key: machine.id, machine, className: "text-ink-muted" }),
                    ),
                !online && Icon(h, CloudOff, "compact-offline hidden size-3.5"),
                h.span
                  .class(
                    "compact-machine-heading relative min-w-0 max-w-full group-focus-visible:hidden wrap-anywhere",
                  )
                  .children(shown),
                h.span
                  .class("compact-machine-name hidden group-focus-visible:inline wrap-anywhere")
                  .children(label),
              ]
            : [
                dot,
                MachineGlyph(h, { key: machine.id, machine, className: "text-ink-muted" }),
                h.span
                  .class("min-w-0 font-semibold wrap-anywhere")
                  .attr("title", label)
                  .children(label),
                h.span.class("sr-only").children(status),
                Icon(
                  h,
                  ChevronDown,
                  "absolute end-2 text-ink-muted opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100",
                ),
              ];

      const close = () => Message.ClosedDialog();

      return h.div.class("contents").children(
        Menu(h, {
          key: "actions",
          label: shown && shown !== label && name === label ? `${menuLabel}, ${shown}` : menuLabel,
          open: model.open,
          initialFocus: false,
          triggerRef: trigger,
          onOpenChange: (open) => Message.ChangedOpen({ open }),
          triggerClass,
          trigger: triggerContent,
          content: [
            machine !== null &&
              h.p
                .class("px-3 py-2 text-sm font-semibold wrap-anywhere")
                .children(MachineLabel(h, { key: "menu", machine }), status),
            actionButton(h, fetch, { busy, progress: fetching ? "Starting…" : null }),
            actionButton(h, pull, { busy }),
            machine === null &&
              actionButton(
                h,
                {
                  kind: "action",
                  label: "Clone from GitHub",
                  icon: Icon(h, FolderDown),
                  opensDialog: true,
                  disabled: !live || !fleet.machines.some((item) => cloneBlocker(item) === null),
                  onPick: Message.RequestedClone(),
                },
                { busy },
              ),
            actionButton(h, rescan, { busy, progress: rescanning ? "Requesting rescan…" : null }),
            settings && menuButton(h, settings, Message.ChangedOpen({ open: false })),
            h.p
              .attr("role", "status")
              .class("px-3 text-sm text-danger")
              .children(model.error?.message),
          ],
        }),
        model.dialog === "clone" &&
          CloneDialog(h, {
            key: "clone",
            props: { fleet: originalFleet(fleet), repository: "github" },
            onEmit: { Closed: close, Started: close },
          }),
        model.dialog === "pull" &&
          PullDialog(h, {
            key: "pull",
            props: { fleet: originalFleet(fleet), scope },
            onEmit: { Closed: close, Started: close },
          }),
      );
    },
  })
  .pipe(Component.provide(RescanFleet.layer), Component.provide(StartBatch.layer));
