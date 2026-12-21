import { Effect, Equal, Schema, Semaphore } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { PollingSettings } from "@fleetfrog/protocol/domain/polling";

import { currentSnapshot, settingsFleet, waitingForHub } from "../settingsFleet.ts";
import { SettingsRow, SettingsSection } from "../SettingsSection.ts";
import { afterReport, latest } from "../submittedValues.ts";
import { save, SaveState, SaveStatus } from "../useAutoSave.ts";

type Field = {
  readonly name: keyof PollingSettings;
  readonly label: string;
  readonly hint: string;
  readonly unit: "seconds" | "minutes";
};

const fields: ReadonlyArray<Field> = [
  {
    name: "idleStatusSeconds",
    label: "Status checks",
    hint: "How often agents reread each checkout while nobody has the dashboard open.",
    unit: "minutes",
  },
  {
    name: "watchingStatusSeconds",
    label: "Status checks while watching",
    hint: "The faster rate used while any dashboard is open.",
    unit: "seconds",
  },
  {
    name: "discoverySeconds",
    label: "New repositories",
    hint: "How often agents search their repository folders for repositories.",
    unit: "minutes",
  },
  {
    name: "githubSeconds",
    label: "GitHub",
    hint: "How often agents ask GitHub for default branches and pull requests.",
    unit: "minutes",
  },
];

const minimumSeconds = 5;

function secondsPerUnit(name: keyof PollingSettings) {
  return fields.find((field) => field.name === name)?.unit === "minutes" ? 60 : 1;
}

const Name = Schema.Literals(fields.map((field) => field.name));
const input = (name: keyof PollingSettings) => Html.ref(name, "input");

export const IntervalMessage = UiSchema.TaggedEnum({
  ChangedInterval: { name: Name, value: Schema.String },
  PressedEnter: { name: Name },
  LeftInterval: { name: Name },
  ReceivedPolling: { unchanged: Schema.Boolean },
  FinishedSaving: { state: SaveState },
});

export class SavePolling extends Command.Service<SavePolling>()("web/SavePolling", {
  args: { polling: PollingSettings, queued: Schema.Boolean },
  success: IntervalMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const hub = yield* Hub;
      const lock = yield* Semaphore.make(1);
      let previous: SaveState = SaveState.Idle();

      return ({ polling, queued }) =>
        Effect.gen(function* () {
          if (!queued || previous._tag !== "Failed") {
            previous = yield* save(hub.request((client) => client.UpdatePolling({ polling })));
          }

          return IntervalMessage.FinishedSaving({ state: previous });
        }).pipe((effect) => lock.withPermit(effect), Effect.uninterruptible);
    }),
  );
}

const Model = Schema.Struct({
  drafts: Schema.Record(Schema.String, Schema.String),
  invalid: Schema.Array(Name),
  submitted: Schema.Array(PollingSettings),
  saving: Schema.Int,
  state: SaveState,
});

export const Intervals = Html.component({
  name: "Intervals",
  props: Schema.Struct({ receivedAt: Schema.DateTimeUtc, polling: PollingSettings }),
  model: Model,
  message: IntervalMessage,
  restore: false,
})
  .make({
    init: () => ({ drafts: {}, invalid: [], submitted: [], saving: 0, state: SaveState.Idle() }),
    onPropsChange: (props, previous) =>
      IntervalMessage.ReceivedPolling({ unchanged: Equal.equals(props.polling, previous.polling) }),
    update: {
      ReceivedPolling: ($, report) =>
        $.evolve({
          submitted: afterReport($.model.submitted, $.props.polling, {
            unchanged: report.unchanged,
            pending: $.model.saving,
          }),
        }),
      ChangedInterval: ($, { name, value }) =>
        $.evolve({ drafts: { ...$.model.drafts, [name]: value } }),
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
        const current = latest($.model.submitted, $.props.polling);

        if (current[name] === seconds) {
          return $.evolve({ invalid, drafts });
        }

        const polling = { ...current, [name]: seconds };

        return $.evolve({
          invalid,
          drafts,
          submitted: [...$.model.submitted, polling],
          saving: $.model.saving + 1,
          state: SaveState.Saving(),
        }).run(SavePolling.make({ polling, queued: $.model.saving > 0 }));
      },
      FinishedSaving: ($, { state }) => {
        const { saving, submitted } = $.model;

        return $.evolve({
          saving: saving - 1,
          state: saving > 1 && state._tag === "Saved" ? SaveState.Saving() : state,
          submitted:
            state._tag === "Failed" && $.model.state._tag !== "Failed"
              ? submitted.slice(0, -saving)
              : submitted,
        });
      },
    },
    view: (h, model) => {
      const polling = latest(model.submitted, h.props.polling);

      return SettingsSection(h, {
        title: "Intervals for every machine",
        status: SaveStatus(h, model),
        children: fields.map(({ name, label, hint, unit }) => {
          const invalid = model.invalid.includes(name);
          const scale = secondsPerUnit(name);

          return SettingsRow(h, {
            title: label,
            description: hint,
            htmlFor: name,
            control: h.span.class("flex items-center gap-2 text-sm").children(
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
                  "aria-describedby":
                    name + "-description" + (invalid ? " " + name + "-error" : ""),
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
              h.span.class("w-14 text-ink-muted").children(unit),
            ),
            ...(invalid && {
              children: [
                h.p
                  .attr("id", name + "-error")
                  .class("text-sm text-danger")
                  .children("Enter an interval of at least 5 seconds."),
              ],
            }),
          });
        }),
      });
    },
  })
  .pipe(Component.provide(SavePolling.layer));

export const ScanningSettings = Html.component({
  name: "ScanningSettings",
  props: Schema.Struct({ route: AppRoute.subset(["Scanning"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: settingsFleet },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const snapshot = currentSnapshot(h.queries.fleet);

    return SidebarPage(h, {
      title: "Scanning",
      content: [
        snapshot === null
          ? waitingForHub(h)
          : Intervals(h, {
              key: "intervals",
              props: { receivedAt: snapshot.receivedAt, polling: snapshot.fleet.polling },
            }),
      ],
    });
  },
});
