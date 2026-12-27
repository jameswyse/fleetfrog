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
import { PollingSettings } from "@fleetfrog/protocol/domain/polling";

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

const intervalSeconds = (name: keyof PollingSettings, value: string) =>
  Math.round(Number(value) * secondsPerUnit(name));

const shownInterval = (name: keyof PollingSettings, seconds: number) =>
  String(Math.round((seconds / secondsPerUnit(name)) * 100) / 100);

const input = (name: keyof PollingSettings) => Html.ref(name, "input");

const IntervalMessage = UiSchema.TaggedEnum({
  ChangedInterval: { name: Name, value: Schema.String },
  PressedEnter: { name: Name },
  LeftInterval: { name: Name },
  FinishedSaving: { name: Name, seconds: Schema.Int, state: SaveState },
});

class SaveInterval extends Command.Service<SaveInterval>()("web/SaveInterval", {
  args: { name: Name, seconds: Schema.Int },
  success: Schema.Void,
  error: HubRequestError,
  optimistic: ({ name, seconds }) => [
    patchFleet((fleet) => ({ ...fleet, polling: { ...fleet.polling, [name]: seconds } })),
  ],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ name, seconds }) =>
          hub.saveInterval(name, seconds),
    ),
  );
}

export const Intervals = Html.component({
  name: "Intervals",
  props: Schema.Struct({ polling: PollingSettings }),
  model: Schema.Struct({
    drafts: Schema.Record(
      Schema.String,
      Schema.Struct({
        value: Schema.String,
        invalid: Schema.Boolean,
        pending: Schema.Int,
        error: Schema.NullOr(Schema.String),
      }),
    ),
    saved: Schema.Boolean,
  }),
  message: IntervalMessage,
})
  .make({
    init: () => ({ drafts: {}, saved: false }),
    update: {
      ChangedInterval: ($, { name, value }) =>
        $.evolve({
          drafts: {
            ...$.model.drafts,
            [name]: {
              value,
              invalid: false,
              pending: $.model.drafts[name]?.pending ?? 0,
              error: null,
            },
          },
          saved: false,
        }),
      PressedEnter: ($, { name }) => $.run(HtmlCommand.blur(input(name), () => Component.noop)),
      LeftInterval: ($, { name }) => {
        const draft = $.model.drafts[name];

        if (!draft) {
          return $.model;
        }

        const { value } = draft;
        const seconds = intervalSeconds(name, value);
        const drafts = { ...$.model.drafts };

        if (value.trim() === "" || !Schema.is(PollingSettings.fields[name])(seconds)) {
          drafts[name] = { ...draft, invalid: true };

          return $.evolve({ drafts });
        }

        if ($.props.polling[name] === seconds) {
          if (draft.pending > 0) {
            return $.model;
          }

          delete drafts[name];

          return $.evolve({ drafts });
        }

        drafts[name] = { ...draft, pending: draft.pending + 1, error: null };

        return $.evolve({ drafts }).run(
          SaveInterval.make({ name, seconds }).pipe(
            finishSaving(({ state }) => IntervalMessage.FinishedSaving({ name, seconds, state })),
          ),
        );
      },
      FinishedSaving: ($, { name, seconds, state }) => {
        const drafts = { ...$.model.drafts };
        const draft = drafts[name];

        if (!draft) {
          return $.model;
        }

        const pending = draft.pending - 1;

        if (
          pending === 0 &&
          state._tag === "Saved" &&
          intervalSeconds(name, draft.value) === seconds
        ) {
          delete drafts[name];

          return $.evolve({ drafts, saved: true });
        }

        drafts[name] = {
          ...draft,
          pending,
          error: pending === 0 && state._tag === "Failed" ? state.message : null,
        };

        return $.evolve({ drafts });
      },
    },
    view: (h, model) => {
      const { polling } = h.props;
      const failure = Object.values(model.drafts).find((draft) => draft.error !== null);

      const status = h.isRunning(SaveInterval)
        ? SaveState.Saving()
        : model.saved
          ? SaveState.Saved()
          : SaveState.Idle();

      return SettingsSection(h, {
        title: "Intervals for every machine",
        status: SaveStatus(h, {
          state: failure?.error ? SaveState.Failed({ message: failure.error }) : status,
        }),
        children: fields.map(({ name, label, unit }) => {
          const draft = model.drafts[name];
          const invalid = draft?.invalid;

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
                  min: shownInterval(name, minimumSeconds),
                  step: "any",
                  required: "",
                  "aria-describedby": name + "-unit" + (invalid ? " " + name + "-error" : ""),
                  "aria-invalid": invalid ? "true" : undefined,
                })
                .value(draft?.value ?? shownInterval(name, polling[name]))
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
          ? waitingForHub(h, h.queries.fleet, "settings", "Hub")
          : Intervals(h, { key: "intervals", props: { polling: fleet.polling } }),
      ],
    });
  },
});
