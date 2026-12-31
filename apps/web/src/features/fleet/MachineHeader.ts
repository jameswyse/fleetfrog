import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Ellipsis, RefreshCw } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { menuButton } from "#/ui/MenuItem.ts";
import { notice } from "#/ui/notice.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { Machine, machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { menuDivider } from "../overview/overviewMenus.ts";
import { phoneWidth } from "../overview/phoneDetails.ts";
import { MachineIconControl } from "./MachineIconControl.ts";
import { MachineLinkList } from "./MachineLinkList.ts";
import { canRescan, machineActions, removeMachine } from "./machineMenu.ts";
import { MachineRequest } from "./machineRequests.ts";
import { OnlineUptime } from "./OnlineUptime.ts";
import { purposeLabels } from "./PurposeSelect.ts";
import { describeProcessorCount, formatMemory, shortHardwareName } from "./systemFormat.ts";

import type { View } from "effect/ui";

import type { Platform } from "@fleetfrog/protocol/domain/machine";

const Message = UiSchema.TaggedEnum({
  Resized: { phone: Schema.Boolean },
  ToggledMenu: { open: Schema.Boolean },
  Requested: { request: MachineRequest },
  ClosedMenuForRemoval: {},
  SavedIcon: { state: SaveState },
});

const iconSave = notice("machine-icon");

const platformNames = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
} satisfies Record<Platform, string>;

const moreActions = Html.ref("More machine actions", "button");

function facts<M>(
  h: Html.H<M>,
  { connection, purpose, info: { system, platform } }: Machine,
): View.Children<M, never> {
  const intended = purpose === null ? [] : [purposeLabels[purpose]];

  if (system === null) {
    return [...intended, platformNames[platform]];
  }

  const hardware = [
    ...intended,
    shortHardwareName(system),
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
  props: Schema.Struct({ machine: Machine, rescanning: Schema.Boolean }),
  model: Schema.Struct({
    phone: Schema.Boolean,
    menu: Schema.Boolean,
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  events: MachineRequest,
}).make({
  init: () => ({ phone: false, menu: false }),
  subscriptions: () => [
    HtmlSubscription.onMediaQuery(phoneWidth, (phone) => Message.Resized({ phone })),
  ],
  update: {
    Resized: ($, { phone }) => $.evolve({ phone }),
    ToggledMenu: ($, { open }) => $.evolve({ menu: open }),
    Requested: ($, { request }) =>
      request._tag === "RequestedRemoval"
        ? $.evolve({ menu: false }).run(
            HtmlCommand.focus(moreActions, () => Message.ClosedMenuForRemoval()),
          )
        : $.evolve({ menu: false }).emit(request),
    ClosedMenuForRemoval: ($) =>
      $.emit(MachineRequest.RequestedRemoval({ machine: $.props.machine })),
    SavedIcon: ($, { state }) =>
      $.send(
        ToastProvider,
        state._tag === "Failed" ? iconSave.failed(state.message) : iconSave.cleared,
      ),
  },
  view: (h, { menu, phone }) => {
    const { machine, rescanning } = h.props;
    const online = machine.connection._tag === "Online";
    const send = (request: MachineRequest) => Message.Requested({ request });

    return h.div.class("space-y-2").children(
      h.div
        .class(
          "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-4 max-md:gap-x-2 max-xs:grid-cols-[auto_minmax(0,1fr)] max-xs:gap-y-2",
        )
        .children(
          h.div.class("@2xl:row-span-2").children(
            MachineIconControl(h, {
              key: "icon",
              props: { machine, trigger: "picture" },
              onEmit: (state) => Message.SavedIcon({ state }),
            }),
          ),
          h.div.class("flex flex-wrap items-center gap-x-3 gap-y-0.5 @2xl:self-end").children(
            h.h2
              .attrs({ tabindex: "-1", autofocus: "" })
              .class("line-clamp-3 text-xl font-semibold tracking-tight wrap-anywhere sm:text-2xl")
              .children(machineLabel(machine)),
            h.span
              .class(
                "flex flex-wrap items-center gap-x-2 font-medium " +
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
                phone &&
                  online &&
                  machine.info.system !== null &&
                  h.span
                    .class("text-ink-muted text-sm font-normal border-s border-line ps-2")
                    .children(
                      "Up ",
                      OnlineUptime(h, {
                        key: "uptime",
                        props: { bootedAt: machine.info.system.bootedAt },
                      }),
                    ),
              ),
          ),
          h.div.class("flex flex-wrap gap-2 max-xs:col-span-full @2xl:row-span-2").children(
            machine.features.repositories &&
              Button(h, {
                disabled: !canRescan(machine) || rescanning,
                focusableWhenDisabled: true,
                className: "max-md:min-h-11 max-md:min-w-11 max-sm:px-2.5",
                onPress: send(MachineRequest.RequestedRescan({ machineId: machine.id })),
              }).children(Icon(h, RefreshCw), h.span.class("max-sm:sr-only").children("Rescan")),
            Menu(h, {
              key: "more",
              label: "More actions",
              triggerRef: moreActions,
              open: menu,
              onOpenChange: (open) => Message.ToggledMenu({ open }),
              triggerClass:
                "grid size-9 max-md:size-11 place-items-center rounded-md border border-line bg-surface text-ink hover:bg-surface-raised",
              trigger: [Icon(h, Ellipsis)],
              content: [
                ...machineActions(h, machine, send).map((entry) =>
                  menuButton(h, entry, Message.ToggledMenu({ open: false })),
                ),
                h.div
                  .class(menuDivider)
                  .children(
                    menuButton(
                      h,
                      removeMachine(h, machine, send),
                      Message.ToggledMenu({ open: false }),
                    ),
                  ),
              ],
            }),
          ),
          (!phone || machine.links.length > 0) &&
            h.div
              .class(
                "col-span-full mt-2 space-y-1 text-ink-muted @2xl:col-span-1 @2xl:mt-0.5 @2xl:self-start",
              )
              .children(
                !phone &&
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
    );
  },
});
