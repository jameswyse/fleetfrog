import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ChevronDown, ChevronRight } from "lucide";

import { EnablePermission, managed } from "#/features/settings/agents/EnablePermission.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { notice } from "#/ui/notice.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { supportedHistoryTools } from "@fleetfrog/protocol/domain/action";
import { agentBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import {
  CollectionChange,
  collectionTargets,
  Machine,
  machineLabel,
} from "@fleetfrog/protocol/domain/fleet";

import { SaveMachine } from "../../fleet/SaveMachine.ts";
import { CollectedSessions, collectedText } from "./collectedText.ts";

function refusal<M>(h: Html.H<M>, machine: Machine, hubVersion: string) {
  if (machine.connection._tag === "Offline") {
    return null;
  }

  const { capabilities } = machine.connection;

  if (capabilities.allowedTiers.includes("sessions")) {
    const supported = supportedHistoryTools(capabilities);

    const missing = machine.sessionCollection
      .filter(({ tool, enabled }) => enabled && !supported.includes(tool))
      .map(({ tool }) => agentNames[tool]);

    return missing.length === 0
      ? null
      : h.p
          .class("mt-0.5 text-ink-muted")
          .children(
            `Update the FleetFrog agent to collect ${new Intl.ListFormat("en-AU").format(missing)} sessions.`,
          );
  }

  if (managed(machine)) {
    return EnablePermission(h, { key: "enable-sessions", props: { machine, tier: "sessions" } });
  }

  const reason = capabilities.policyReadable
    ? "Stopped on the machine. To allow it, run "
    : "The policy file on this machine can’t be read. To replace it, run ";

  return h.p
    .class("mt-0.5 text-ink-muted")
    .children(
      ...(agentBehindHub(machine, hubVersion)
        ? [
            "Its agent is out of date, or its policy doesn’t allow sessions. Update the agent to see which.",
          ]
        : [
            reason,
            h.code.children("fleetfrog agent allow sessions"),
            " there after updating FleetFrog.",
          ]),
    );
}

const Message = UiSchema.TaggedEnum({
  Toggled: {},
  Switched: CollectionChange.fields,
  FinishedSaving: { state: SaveState, label: Schema.String },
});

const labelFor = (machine: Machine, tool: CollectionChange["tool"]) =>
  tool === "all"
    ? `Session collection on ${machineLabel(machine)}`
    : `Collect ${agentNames[tool]} sessions on ${machineLabel(machine)}`;

function agentList(
  h: Html.H<typeof Message.Type>,
  machine: Machine,
  counts: typeof CollectedSessions.Type | null,
  saving: boolean,
) {
  return h.ul.class("divide-y divide-line px-5 max-xs:px-3 @2xl:ps-11").children(
    machine.sessionCollection.map(({ tool, enabled }) => {
      const text = collectedText(counts, { machine: machine.id, tool });
      const counted = `collected-${machine.id}-${tool}`;

      return h.li.key(tool).children(
        h.label.class("flex min-h-12 cursor-pointer items-center gap-3 py-2").children(
          AgentIcon(h, tool, "size-4 shrink-0"),
          h.span
            .class(
              "grid min-w-0 grow grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 @xl:grid-cols-[minmax(0,1fr)_auto_13rem]",
            )
            .children(
              h.span.class("font-medium wrap-anywhere").children(agentNames[tool]),
              text &&
                h.span
                  .attr("id", counted)
                  .class("contents text-xs text-ink-muted tabular-nums")
                  .children(
                    h.span.children(text.sessions),
                    text.days &&
                      h.span.class("@max-xl:col-span-full @xl:text-end").children(text.days),
                  ),
            ),
          h.input
            .attrs({
              type: "checkbox",
              "aria-label": labelFor(machine, tool),
              "aria-describedby": text ? counted : undefined,
              "aria-disabled": saving ? "true" : undefined,
            })
            .checked(enabled)
            .on("change", ({ checked }) => Message.Switched({ tool, enabled: checked }))
            .class("size-4 shrink-0 accent-accent"),
        ),
      );
    }),
  );
}

export const MachineCollection = Html.component({
  name: "MachineCollection",
  props: Schema.Struct({
    machine: Machine,
    hubVersion: Schema.String,
    counts: Schema.NullOr(CollectedSessions),
    visible: Schema.Boolean,
  }),
  model: Schema.Struct({ expanded: Schema.Boolean, state: SaveState }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
})
  .make({
    init: () => ({ expanded: false, state: SaveState.Idle() }),
    update: {
      Toggled: ($) => $.evolve({ expanded: !$.model.expanded }),
      Switched: ($, { tool, enabled }) => {
        const { machine } = $.props;
        const label = labelFor(machine, tool);

        return $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ state: SaveState.Saving() }).run(
              SaveMachine.make({
                machineId: machine.id,
                change: { _tag: "Collection", tool, enabled },
              }).pipe(finishSaving(({ state }) => Message.FinishedSaving({ state, label }))),
            );
      },
      FinishedSaving: ($, { state, label }) => {
        const change = notice(`collection-${$.props.machine.id}`);

        return $.evolve({ state }).send(
          ToastProvider,
          state._tag === "Failed" && !$.props.visible
            ? change.failed(`${label}. ${state.message}`)
            : change.cleared,
        );
      },
    },
    view: (h, { expanded, state }) => {
      const { machine, counts, hubVersion, visible } = h.props;
      const name = machineLabel(machine);
      const active = machine.sessionCollection.filter(({ enabled }) => enabled);

      const capabilities =
        machine.connection._tag === "Online" ? machine.connection.capabilities : undefined;

      const saving = state._tag === "Saving";
      const summary = `collecting-${machine.id}`;

      const all = (enabled: boolean) => {
        const change = { tool: "all", enabled } as const;
        const label = enabled ? "All on" : "All off";

        return Button(h, {
          size: "compact",
          className: "max-md:min-h-11",
          focusableWhenDisabled: true,
          disabled:
            saving ||
            !collectionTargets(machine, change, capabilities).some(
              (current) => current.enabled !== enabled,
            ),
          onPress: Message.Switched(change),
        })
          .attr("aria-label", `${label} for ${name}`)
          .children(label);
      };

      return h.li
        .attr("hidden", visible ? undefined : "")
        .class("@container")
        .children(
          h.div.class("px-5 py-2 max-xs:px-3", expanded && "bg-fill").children(
            h.div.class("flex flex-wrap items-center gap-x-4 gap-y-1").children(
              h.h3.class("min-w-0 flex-1 basis-80").children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-expanded": expanded ? "true" : "false",
                    "aria-describedby": summary,
                    "aria-label": name,
                  })
                  .class(
                    "flex min-h-11 w-full items-center gap-2 text-left font-semibold @max-[25rem]:flex-wrap",
                  )
                  .on("click", Message.Toggled())
                  .children(
                    Icon(
                      h,
                      expanded ? ChevronDown : ChevronRight,
                      "size-4 shrink-0 text-ink-muted",
                    ),
                    h.span
                      .class("min-w-0 wrap-anywhere")
                      .children(MachineLabel(h, { key: machine.id, machine })),
                    h.span
                      .attr("id", summary)
                      .class(
                        "ms-auto flex shrink-0 flex-wrap justify-end gap-1 text-sm font-normal text-ink-muted @lg:gap-2 @max-[25rem]:ms-6 @max-[25rem]:basis-full @max-[25rem]:justify-start",
                      )
                      .children(
                        active.length === 0
                          ? "Off"
                          : active.map(({ tool }) =>
                              h.span
                                .key(tool)
                                .attr("title", agentNames[tool])
                                .children(
                                  AgentIcon(h, tool),
                                  h.span.class("sr-only").children(agentNames[tool]),
                                ),
                            ),
                      ),
                  ),
              ),
              h.div
                .class("flex gap-2 @max-lg:w-full @max-lg:*:flex-1")
                .children(all(true), all(false)),
            ),
            refusal(h, machine, hubVersion),
            SaveStatus(h, { state }),
          ),
          expanded && agentList(h, machine, counts, saving),
        );
    },
  })
  .pipe(Component.provide(SaveMachine.layer));
