import { Effect, Schema, Struct } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery, patchFleet } from "#/rpc/fleetQuery.ts";
import { Hub, HubRequestError } from "#/rpc/Hub.ts";
import { finishSaving, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { PollingPatch, PollingSettings } from "@fleetfrog/protocol/domain/polling";

const Name = Schema.Literals(Struct.keys(PollingSettings.fields));

type Field = {
  readonly name: keyof PollingSettings;
  readonly label: string;
  readonly unit: "seconds" | "minutes";
};

const fields: ReadonlyArray<Field> = [
  {
    name: "idleStatusSeconds",
    label: "Git status when no dashboard is on screen",
    unit: "minutes",
  },
  {
    name: "watchingStatusSeconds",
    label: "Git status when a dashboard is on screen",
    unit: "seconds",
  },
  {
    name: "discoverySeconds",
    label: "New repositories",
    unit: "minutes",
  },
  {
    name: "githubSeconds",
    label: "GitHub when no dashboard is on screen",
    unit: "minutes",
  },
];

const minimumSeconds = 5;

function secondsPerUnit(name: keyof PollingSettings) {
  return fields.find((field) => field.name === name)?.unit === "minutes" ? 60 : 1;
}

const input = (name: keyof PollingSettings) => Html.ref(name, "input");

const IntervalMessage = UiSchema.TaggedEnum({
  ChangedInterval: { name: Name, value: Schema.String },
  PressedEnter: { name: Name },
  LeftInterval: { name: Name },
  FinishedSaving: { state: SaveState },
});

class SaveInterval extends Command.Service<SaveInterval>()("web/SaveInterval", {
  args: { patch: PollingPatch },
  success: Schema.Void,
  error: HubRequestError,
  optimistic: ({ patch }) => [
    patchFleet((fleet) => ({ ...fleet, polling: { ...fleet.polling, ...patch } })),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ patch }) =>
          hub.write((client) => client.UpdatePolling({ patch })),
    ),
  );
}

export const Intervals = Html.component({
  name: "Intervals",
  props: Schema.Struct({ polling: PollingSettings }),
  model: Schema.Struct({
    drafts: Schema.Record(Schema.String, Schema.String),
    invalid: Schema.Array(Name),
    state: SaveState,
  }),
  message: IntervalMessage,
})
  .make({
    init: () => ({ drafts: {}, invalid: [], state: SaveState.Idle() }),
    update: {
      ChangedInterval: ($, { name, value }) =>
        $.evolve({
          drafts: { ...$.model.drafts, [name]: value },
          invalid: $.model.invalid.filter((field) => field !== name),
        }),
      PressedEnter: ($, { name }) => $.run(HtmlCommand.blur(input(name), () => Component.noop)),
      LeftInterval: ($, { name }) => {
        const value = $.model.drafts[name];

        if (value === undefined) {
          return $.model;
        }

        const seconds = Math.round(Number(value) * secondsPerUnit(name));
        const invalid = $.model.invalid.filter((field) => field !== name);

        if (value.trim() === "" || !Schema.is(PollingSettings.fields[name])(seconds)) {
          return $.evolve({ invalid: [...invalid, name] });
        }

        const drafts = { ...$.model.drafts };
        delete drafts[name];
        const change = $.evolve({ invalid, drafts });

        return $.props.polling[name] === seconds
          ? change
          : change
              .evolve({ state: SaveState.Idle() })
              .run(
                SaveInterval.make({ patch: { [name]: seconds } }).pipe(
                  finishSaving(IntervalMessage.FinishedSaving),
                ),
              );
      },
      FinishedSaving: ($, { state }) =>
        $.model.state._tag === "Failed" ? $.model : $.evolve({ state }),
    },
    view: (h, model) => {
      const { polling } = h.props;

      return SettingsSection(h, {
        title: "Intervals for every machine",
        status: SaveStatus(h, {
          state:
            model.state._tag !== "Failed" && h.isRunning(SaveInterval)
              ? SaveState.Saving()
              : model.state,
        }),
        children: fields.map(({ name, label, unit }) => {
          const invalid = model.invalid.includes(name);
          const scale = secondsPerUnit(name);

          return SettingsRow(h, {
            title: label,
            htmlFor: name,
            control: h.span.class("flex items-center gap-2 text-sm max-xs:flex-wrap").children(
              h.span.class("text-ink-muted").children("Every"),
              h.input
                .ref(input(name))
                .attrs({
                  id: name,
                  type: "number",
                  inputmode: "decimal",
                  min: String(minimumSeconds / scale),
                  step: "any",
                  required: "",
                  "aria-describedby": name + "-unit" + (invalid ? " " + name + "-error" : ""),
                  "aria-invalid": invalid ? "true" : undefined,
                })
                .value(model.drafts[name] ?? String(polling[name] / scale))
                .on("input", ({ value }) => IntervalMessage.ChangedInterval({ name, value }))
                .on("keydown", ({ key, composing }) =>
                  key === "Enter" && !composing
                    ? IntervalMessage.PressedEnter({ name })
                    : undefined,
                )
                .on("blur", IntervalMessage.LeftInterval({ name }))
                .class(
                  "min-h-9 w-20 rounded-md border border-line bg-canvas px-2.5 text-end tabular-nums aria-invalid:border-danger",
                ),
              h.span
                .attr("id", name + "-unit")
                .class("w-14 text-ink-muted")
                .children(unit),
            ),
            ...(invalid && {
              children: [
                h.p
                  .attrs({ id: name + "-error", role: "alert" })
                  .class("text-sm text-danger")
                  .children("Enter an interval of at least 5 seconds."),
              ],
            }),
          });
        }),
      });
    },
  })
  .pipe(Component.provide(SaveInterval.layer));

export const ScanningSettings = Html.component({
  name: "ScanningSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Scanning"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: fleetQuery },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const fleet = currentFleet(h.queries.fleet);

    return SidebarPage(h, {
      title: "Scanning",
      content: [
        fleet === null
          ? waitingForHub(h, h.queries.fleet, "settings")
          : Intervals(h, { key: "intervals", props: { polling: fleet.polling } }),
      ],
    });
  },
});
