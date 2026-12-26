import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import {
  largerRunners,
  RunnerKey,
  RunnerPriceChange,
  RunnerPrices,
  runnerRates,
  sameRunner,
  standardRunners,
  type RunnerType,
} from "@fleetfrog/protocol/domain/runnerPrices";

class Rates extends Query.StreamService<Rates>()("web/RunnerPrices", {
  args: {},
  success: watchResult(RunnerPrices),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchRunnerPrices())),
  );
}

class SetPrice extends Command.Service<SetPrice>()("web/SetRunnerPrice", {
  args: RunnerPriceChange.fields,
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (change) => save(hub.write((client) => client.UpdateRunnerPrice({ change }))),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Chose: { runner: RunnerKey, price: Schema.Finite },
  Typed: { field: Schema.Literals(["label", "price"]), value: Schema.String },
  Cancelled: {},
  Submitted: {},
  Removed: { runner: RunnerKey },
  Finished: { state: SaveState, runner: RunnerKey },
});

const saving = (change: RunnerPriceChange) =>
  Command.map(SetPrice.make(change), (state) => Message.Finished({ state, runner: change.runner }));

const editButton = Html.ref("Edit runner price", "button");
const editRef = (runner: RunnerKey) => editButton.at(`${runner._tag}:${runner.name.toLowerCase()}`);
const labelInput = Html.ref("Runner label", "input");
const priceInput = Html.ref("Runner price", "input");
const blank = { editing: null, label: "", price: "", state: SaveState.Idle(), invalid: false };
const validRunner = Schema.is(RunnerKey);
const validChange = Schema.is(RunnerPriceChange);

const decimal =
  new Intl.NumberFormat().formatToParts(0.5).find(({ type }) => type === "decimal")?.value ?? ".";

const editableRate = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  maximumSignificantDigits: 17,
});

const rateText = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "USD",
  currencyDisplay: "narrowSymbol",
  maximumSignificantDigits: 17,
  minimumFractionDigits: 2,
});

function read({
  editing,
  label,
  price,
}: {
  editing: RunnerKey | null;
  label: string;
  price: string;
}) {
  const runner = editing ?? ({ _tag: "Label", name: label.trim() } as const);
  const amount = price.trim().replace(decimal, ".");
  const change = { runner, price: Number(amount) };

  return {
    valid: validRunner(runner),
    change: /^(?:\d+\.?\d*|\.\d+)$/.test(amount) && validChange(change) ? change : null,
  };
}

export const RunnerPriceSettings = Html.component({
  name: "RunnerPriceSettings",
  props: Schema.Struct({}),
  model: Schema.Struct({
    editing: Schema.NullOr(RunnerKey),
    label: Schema.String,
    price: Schema.String,
    state: SaveState,
    invalid: Schema.Boolean,
  }),
  message: Message,
  queries: { rates: { query: Rates, args: () => ({}) } },
})
  .make({
    init: () => blank,
    update: {
      Chose: ($, { runner, price }) =>
        $.evolve({
          ...blank,
          editing: runner,
          price: editableRate.format(price).replace(".", decimal),
        }).run(HtmlCommand.focus(priceInput, () => Component.noop)),
      Typed: ($, { field, value }) =>
        $.evolve({ [field]: value, invalid: false, state: SaveState.Idle() }),
      Cancelled: ($) => $.evolve(blank).run(HtmlCommand.focus(labelInput, () => Component.noop)),
      Submitted: ($) => {
        if ($.model.state._tag === "Saving") {
          return $.model;
        }

        const { change } = read($.model);

        return change
          ? $.evolve({ state: SaveState.Saving() }).run(saving(change))
          : $.evolve({ invalid: true });
      },
      Removed: ($, { runner }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ ...blank, state: SaveState.Saving() }).run(saving({ runner, price: null })),
      Finished: ($, { state, runner }) => {
        if (state._tag !== "Saved") {
          return $.evolve({ state });
        }

        return $.evolve({ ...blank, state }).run(
          $.model.editing || runner._tag === "BuiltIn"
            ? HtmlCommand.focus(editRef(runner), () => Component.noop)
            : HtmlCommand.focus(labelInput, () => Component.noop),
        );
      },
    },
    view: (h, model) => {
      const rates = h.queries.rates;
      const current = AsyncResult.isSuccess(rates) ? rates.value : null;
      const title = "GitHub Actions runners";

      if (current?._tag !== "Ready") {
        return SettingsSection(h, {
          title,
          children: [
            h.p
              .class("px-5 py-4 text-sm text-ink-muted")
              .children(current?.message ?? "Loading runner prices…"),
          ],
        });
      }

      const { editing, label, price, state, invalid } = model;
      const busy = state._tag === "Saving";
      const { valid } = read(model);

      const row = (runner: RunnerKey, amount: number, changed: boolean) => {
        const builtIn = runner._tag === "BuiltIn";
        const reset = builtIn ? "Restore default" : "Remove";

        return h.div
          .key(`${runner._tag}:${runner.name}`)
          .attr("data-personal", builtIn ? undefined : "")
          .children(
            SettingsRow(h, {
              title: h.span.class("wrap-anywhere").children(runner.name),
              description:
                `${rateText.format(amount)} per minute` +
                (builtIn && changed
                  ? ` · Default ${rateText.format(runnerRates[runner.name].price)}`
                  : ""),
              control: h.div.class("flex flex-wrap gap-2").children(
                Button(h, {
                  size: "compact",
                  disabled: busy,
                  onPress: Message.Chose({ runner, price: amount }),
                })
                  .ref(editRef(runner))
                  .attr("aria-label", `Edit price for ${runner.name}`)
                  .children("Edit"),
                changed &&
                  Button(h, {
                    size: "compact",
                    disabled: busy,
                    onPress: Message.Removed({ runner }),
                  })
                    .attr("aria-label", `${reset} for ${runner.name}`)
                    .children(reset),
              ),
            }),
          );
      };

      const builtIn = (name: RunnerType) => {
        const runner = { _tag: "BuiltIn", name } as const;
        const override = current.value.find((entry) => sameRunner(entry.runner, runner));

        return row(runner, override?.price ?? runnerRates[name].price, override !== undefined);
      };

      return SettingsSection(h, {
        title,
        status: SaveStatus(h, { state }),
        children: [
          h.p
            .class("px-5 py-4 text-sm text-ink-muted max-xs:px-3")
            .children(
              "Fleet rounds each running job up to a whole minute. Standard runners are free for public repositories. Estimates don’t take off minutes included in your GitHub plan.",
            ),
          ...standardRunners.map(builtIn),
          h.details
            .class("divide-y divide-line")
            .children(
              h.summary
                .class("cursor-pointer px-5 py-4 text-sm font-medium text-accent-text max-xs:px-3")
                .children("Larger runners"),
              ...largerRunners.map(builtIn),
            ),
          ...current.value.flatMap(({ runner, price: amount }) =>
            runner._tag === "Label" ? [row(runner, amount, true)] : [],
          ),
          h.form
            .key("runner-price")
            .attr("novalidate", "")
            .on("submit", Message.Submitted())
            .class("space-y-4 px-5 py-4 max-xs:px-3")
            .children(
              h.h3
                .class("font-medium wrap-anywhere")
                .children(editing ? `Edit price for ${editing.name}` : "Add a runner label"),
              !editing &&
                h.p
                  .class("text-sm text-ink-muted")
                  .children(
                    "Add the label from your workflow to show jobs on a custom runner in Fleet.",
                  ),
              h.div.class("grid items-start gap-4 sm:grid-cols-2").children(
                !editing &&
                  TextField(h, {
                    name: "runnerLabel",
                    label: "Runner label",
                    value: label,
                    disabled: busy,
                    element: h.input
                      .ref(labelInput)
                      .attrs({ autocomplete: "off", autocapitalize: "off", spellcheck: "false" }),
                    error:
                      invalid && !valid
                        ? "Enter a runner label of up to 256 characters."
                        : undefined,
                    onUpdate: (value) => Message.Typed({ field: "label", value }),
                  }),
                TextField(h, {
                  name: "runnerPrice",
                  label: "US dollars per minute",
                  value: price,
                  disabled: busy,
                  element: h.input
                    .ref(priceInput)
                    .attrs({ autocomplete: "off", inputmode: "decimal" }),
                  error: invalid && valid ? "Enter a price from 0 to 1,000,000." : undefined,
                  onUpdate: (value) => Message.Typed({ field: "price", value }),
                }),
              ),
              externalLink(
                h,
                "GitHub’s runner prices",
                "https://docs.github.com/en/billing/reference/actions-runner-pricing",
              ),
              h.div
                .class("flex gap-2")
                .children(
                  Button(h, { type: "submit", tone: "primary", disabled: busy }).children(
                    "Save runner price",
                  ),
                  editing &&
                    Button(h, { disabled: busy, onPress: Message.Cancelled() }).children("Cancel"),
                ),
            ),
        ],
      });
    },
  })
  .pipe(Component.provide(Rates.layer), Component.provide(SetPrice.layer));
