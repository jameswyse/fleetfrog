import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Button } from "#/ui/Button.ts";
import { nextFrame } from "#/ui/nextFrame.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { Switch } from "#/ui/TextField.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  AlertCondition,
  alertConditions,
  AlertSwitch,
  isTurnedOff,
  visibleConditions,
} from "@fleetfrog/protocol/domain/alert";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { LiveAlertsTurnedOff, SwitchAlert, turnedOffQuery } from "../../alerts/alertsTurnedOff.ts";
import { alertDescriptions, describeSubject } from "./alertDescriptions.ts";

const sections: ReadonlyArray<{
  readonly title: string;
  readonly conditions: ReadonlyArray<AlertCondition>;
}> = [
  {
    title: "Machines",
    conditions: [
      "disk-nearly-full",
      "server-offline",
      "tailscale-key-expires-soon",
      "tailscale-key-expired",
      "agent-update-failed",
    ],
  },
  { title: "Repos", conditions: ["checkouts-unavailable", "checkout-unreadable"] },
  {
    title: "Integrations",
    conditions: ["integration-not-working", "github-token-expires-soon"],
  },
  { title: "Backups", conditions: ["backup-failed"] },
  { title: "Database", conditions: ["database-indexes-out-of-date"] },
];

const Message = UiSchema.TaggedEnum({
  Switched: { change: AlertSwitch },
  FinishedSaving: { state: SaveState },
});

export class FocusSwitch extends Command.Service<FocusSwitch>()("web/FocusAlertSwitch", {
  args: { id: Schema.String },
}) {
  static readonly layer = this.toLayer(({ id }) =>
    Effect.map(nextFrame, () => document.getElementById(id)?.focus()),
  );
}

export const AlertSettingsView = Html.component({
  name: "AlertSettings",
  props: Schema.Struct({ signedIn: Schema.Boolean }),
  model: Schema.Struct({ changed: Schema.NullOr(AlertCondition), state: SaveState }),
  message: Message,
  queries: { fleet: fleetQuery, turnedOff: turnedOffQuery },
}).make({
  init: () => ({ changed: null, state: SaveState.Idle() }),
  update: {
    Switched: ($, { change }) => {
      const saving = $.evolve({ changed: change.condition, state: SaveState.Saving() }).run(
        SwitchAlert.make(change).pipe(finishSaving(Message.FinishedSaving)),
      );

      return change.subject === undefined
        ? saving
        : saving.run(FocusSwitch.make({ id: change.condition }).pipe(Command.asNoop));
    },
    FinishedSaving: ($, { state }) => $.evolve({ state }),
  },
  view: (h, { changed, state }) => {
    const fleet = currentFleet(h.queries.fleet);
    const answer = AsyncResult.isSuccess(h.queries.turnedOff) ? h.queries.turnedOff.value : null;
    const visible = visibleConditions(h.props);

    if (answer?._tag === "Failed") {
      return SidebarPage(h, {
        title: "Alerts",
        content: [h.p.attr("role", "alert").class("text-sm text-danger").children(answer.message)],
      });
    }

    if (fleet === null || answer === null) {
      return SidebarPage(h, {
        title: "Alerts",
        content: [waitingForHub(h, h.queries.fleet, "settings", "Hub")],
      });
    }

    const turnedOff = answer.value;

    const machineNames = new Map(
      fleet.machines.map((machine) => [machine.id, machineLabel(machine)]),
    );

    const row = (condition: AlertCondition) => {
      const { label } = alertConditions[condition];
      const on = !isTurnedOff(turnedOff, { condition });

      const exceptions = turnedOff.filter(
        (each) => each.condition === condition && each.subject !== undefined,
      );

      return SettingsRow(h, {
        title: label,
        description: alertDescriptions[condition],
        htmlFor: condition,
        control: Switch(h, {
          id: condition,
          label,
          descriptionId: `${condition}-description`,
          checked: on,
          onToggle: (next) => Message.Switched({ change: { condition, on: next } }),
        }),
        ...(exceptions.length > 0 && {
          children: [
            h.ul.class("space-y-1").children(
              exceptions.map((exception) => {
                const name = describeSubject(exception, machineNames);

                return h.li
                  .key(exception.subject ?? "")
                  .class("flex min-h-8 items-center justify-between gap-4 text-sm text-ink-muted")
                  .children(
                    h.span.class("min-w-0 wrap-anywhere").children(`Off for ${name}`),
                    Button(h, {
                      tone: "secondary",
                      size: "compact",
                      disabled: !on,
                      onPress: Message.Switched({
                        change: {
                          condition,
                          ...(exception.subject !== undefined && { subject: exception.subject }),
                          on: true,
                        },
                      }),
                    })
                      .attr("aria-label", `Turn on ${label} for ${name}`)
                      .children("Turn on"),
                  );
              }),
            ),
          ],
        }),
      }).key(condition);
    };

    return SidebarPage(h, {
      title: "Alerts",
      content: sections.flatMap(({ title, conditions }) => {
        const shown = conditions.filter((condition) => visible.includes(condition));

        return shown.length === 0
          ? []
          : [
              SettingsSection(h, {
                title,
                status: SaveStatus(h, {
                  state: changed !== null && shown.includes(changed) ? state : SaveState.Idle(),
                }),
                children: shown.map(row),
              }).key(title),
            ];
      }),
    });
  },
});

export const AlertSettings = AlertSettingsView.pipe(
  Component.provide([LiveAlertsTurnedOff.layer, SwitchAlert.layer, FocusSwitch.layer]),
);
