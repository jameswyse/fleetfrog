import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Copy, Ellipsis, RefreshCw, ScrollText, Settings, Trash2 } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { copyText } from "#/ui/copyText.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu, menuItemClass } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import { SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import { MachineIconControl } from "./MachineIconControl.ts";
import { MachineLinkList } from "./MachineLinkList.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { purposeLabels } from "./PurposeSelect.ts";
import { describeProcessorCount, formatMemory, shortProcessorName } from "./systemFormat.ts";

import type { View } from "effect/ui";

const Notice = Schema.Struct({ text: Schema.String, failed: Schema.Boolean });

const Events = UiSchema.TaggedEnum({ RequestedRemoval: {} });

const Message = UiSchema.TaggedEnum({
  RequestedRescan: {},
  ToggledMenu: { open: Schema.Boolean },
  CopiedSshCommand: { command: Schema.String },
  Reported: { notice: Notice },
  RequestedRemoval: {},
  ClosedMenuForRemoval: {},
  SavedIcon: { state: SaveState },
});

const plainHostname = /^[a-z0-9][a-z0-9._-]*$/i;

const moreActions = Html.ref("More machine actions", "button");

class Rescan extends Command.Service<Rescan>()("web/Rescan", {
  args: { machineId: MachineId },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub
            .write((client) => client.Refresh({ target: { _tag: "Machine", machineId } }))
            .pipe(
              Effect.match({
                onFailure: (error) =>
                  Message.Reported({
                    notice: {
                      text:
                        error._tag === "HubRequestUnconfirmed"
                          ? error.message
                          : "Couldn't start a rescan. " + error.message,
                      failed: true,
                    },
                  }),
                onSuccess: () =>
                  Message.Reported({ notice: { text: "Rescan requested.", failed: false } }),
              }),
            ),
    ),
  );
}

const copySshCommand = Command.make(
  "web/CopySshCommand",
  { args: { command: Schema.String } },
  ({ command }) =>
    Effect.map(copyText(command), (copied) =>
      Message.Reported({
        notice: copied
          ? { text: `Copied "${command}".`, failed: false }
          : { text: `Couldn't copy. To connect, run ${command}`, failed: true },
      }),
    ),
);

function facts<M>(
  h: Html.H<M>,
  { connection, purpose, info: { system, platform } }: Machine,
): View.Children<M, never> {
  const intended = purpose === null ? [] : [purposeLabels[purpose]];

  if (system === null) {
    return [...intended, platform === "darwin" ? "macOS" : "Linux"];
  }

  const hardware = [
    ...intended,
    shortProcessorName(system.cpu.model),
    describeProcessorCount(system),
    formatMemory(system.memoryBytes),
    system.os,
  ];

  return connection._tag === "Online"
    ? [
        ...hardware,
        h.span.children(
          "Up ",
          OnlineUptime(h, { key: "uptime", props: { bootedAt: system.bootedAt } }),
        ),
      ]
    : hardware;
}

export const MachineHeader = Html.component({
  name: "MachineHeader",
  props: Schema.Struct({ machine: Machine }),
  model: Schema.Struct({
    menu: Schema.Boolean,
    notice: Schema.NullOr(Notice),
    icon: SaveState,
  }),
  message: Message,
  events: Events,
})
  .make({
    init: () => ({ menu: false, notice: null, icon: SaveState.Idle() }),
    update: {
      RequestedRescan: ($) =>
        $.evolve({ notice: null }).run(Rescan.make({ machineId: $.props.machine.id })),
      ToggledMenu: ($, { open }) => $.evolve({ menu: open }),
      CopiedSshCommand: ($, { command }) =>
        $.evolve({ menu: false, notice: null }).run(copySshCommand.make({ command })),
      Reported: ($, { notice }) => $.evolve({ notice }),
      RequestedRemoval: ($) =>
        $.evolve({ menu: false }).run(
          HtmlCommand.focus(moreActions, () => Message.ClosedMenuForRemoval()),
        ),
      ClosedMenuForRemoval: ($) => $.emit(Events.RequestedRemoval()),
      SavedIcon: ($, { state }) => $.evolve({ icon: state }),
    },
    view: (h, { menu, notice, icon }) => {
      const { machine } = h.props;
      const online = machine.connection._tag === "Online";
      const rescanning = h.isRunning(Rescan);
      const close = Message.ToggledMenu({ open: false });

      return h.div.class("space-y-2").children(
        h.div
          .class(
            "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 max-xs:grid-cols-1 max-xs:gap-y-2",
          )
          .children(
            h.div.class("@2xl:row-span-2").children(
              MachineIconControl(h, {
                key: "icon",
                props: { machine, trigger: "picture" },
                onEmit: (state) => Message.SavedIcon({ state }),
              }),
            ),
            h.div
              .class("flex flex-wrap items-center gap-x-3 gap-y-0.5 @2xl:self-end")
              .children(
                h.h2
                  .attrs({ tabindex: "-1", autofocus: "" })
                  .class("text-xl font-semibold tracking-tight sm:text-2xl")
                  .children(machineLabel(machine)),
                h.span
                  .class(
                    "flex items-center gap-2 font-medium " +
                      (online ? "text-clean" : "text-ink-muted"),
                  )
                  .children(
                    h.span
                      .attr("aria-hidden", "true")
                      .class(
                        "size-2 shrink-0 rounded-full " +
                          (online ? "bg-clean" : "border-[1.5px] border-ink-muted"),
                      ),
                    online ? "Online" : "Offline",
                  ),
              ),
            h.div.class("flex gap-2 @2xl:row-span-2").children(
              machine.features.repositories &&
                Button(h, {
                  disabled: !online || rescanning,
                  focusableWhenDisabled: true,
                  className: "max-sm:px-2.5",
                  onPress: Message.RequestedRescan(),
                }).children(Icon(h, RefreshCw), h.span.class("max-sm:sr-only").children("Rescan")),
              Menu(h, {
                key: "more",
                label: "More actions",
                triggerRef: moreActions,
                open: menu,
                onOpenChange: (open) => Message.ToggledMenu({ open }),
                triggerClass:
                  "grid size-9 place-items-center rounded-md border border-line bg-surface text-ink hover:bg-surface-raised",
                trigger: [Icon(h, Ellipsis)],
                content: [
                  plainHostname.test(machine.info.hostname) &&
                    MenuItem(
                      h,
                      Copy,
                      "Copy SSH command",
                      Message.CopiedSshCommand({ command: "ssh " + machine.info.hostname }),
                    ),
                  h.a
                    .attr("href", AppRoute.AuditLog.href({ search: { machines: [machine.id] } }))
                    .on("click", close)
                    .class(menuItemClass)
                    .children(Icon(h, ScrollText, "text-ink-muted"), "View in the audit log"),
                  h.a
                    .attr(
                      "href",
                      AppRoute.Machine.href({
                        params: { machineId: machine.id },
                        search: { tab: "settings" },
                      }),
                    )
                    .on("click", close)
                    .class(menuItemClass)
                    .children(Icon(h, Settings, "text-ink-muted"), "Machine settings"),
                  h.div
                    .class("mt-1 border-t border-line pt-1 text-danger")
                    .children(MenuItem(h, Trash2, "Remove machine…", Message.RequestedRemoval())),
                ],
              }),
            ),
            h.div
              .class(
                "col-span-full mt-2 space-y-1 text-ink-muted @2xl:col-span-1 @2xl:mt-0.5 @2xl:self-start",
              )
              .children(
                h.ul
                  .class("flex flex-wrap gap-x-2")
                  .children(
                    facts(h, machine).map((fact, index) =>
                      h.li
                        .key(String(index))
                        .class("not-last:after:ms-2 not-last:after:content-['·']")
                        .children(fact),
                    ),
                  ),
                machine.links.length > 0 && MachineLinkList(h, machine.links),
              ),
          ),
        h.p
          .attr("role", "status")
          .class(
            notice === null
              ? "sr-only"
              : "text-sm " + (notice.failed ? "text-danger" : "text-ink-muted"),
          )
          .children(notice?.text),
        icon._tag === "Failed" && SaveStatus(h, { state: icon }),
      );
    },
  })
  .pipe(Component.provide(Rescan.layer));
