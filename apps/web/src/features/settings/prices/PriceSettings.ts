import { Effect, Equal, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { save, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import { TextField } from "#/ui/TextField.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import {
  highestPrice,
  listedPrice,
  PriceChange,
  TokenPrices,
  undatedModel,
  type SetPrice,
  type SetPrices,
} from "@fleetfrog/protocol/domain/modelPrices";

import { unpricedModels } from "../../usage/modelPricing.ts";
import { ReadUsage } from "../../usage/readUsage.ts";
import { compactNumber, wholeNumber } from "../../usage/usageLabels.ts";
import { priceText } from "./priceText.ts";
import { RunnerPriceSettings } from "./RunnerPriceSettings.ts";

const amountNames = ["input", "output", "cacheRead", "cacheWrite"] as const;

const amountFields = {
  input: { label: "Input", hint: undefined },
  output: { label: "Output", hint: undefined },
  cacheRead: { label: "Cache read", hint: "Same as input if blank" },
  cacheWrite: { label: "Cache write", hint: "Same as input if blank" },
} satisfies Record<(typeof amountNames)[number], { label: string; hint: string | undefined }>;

const FieldName = Schema.Literals(["model", ...amountNames]);
type FieldName = typeof FieldName.Type;

const Draft = Schema.Struct({
  model: Schema.String,
  input: Schema.String,
  output: Schema.String,
  cacheRead: Schema.String,
  cacheWrite: Schema.String,
});
type Draft = typeof Draft.Type;

const blank: Draft = { model: "", input: "", output: "", cacheRead: "", cacheWrite: "" };

const draftOf = (price: SetPrice): Draft => ({
  model: price.model,
  input: String(price.input),
  output: String(price.output),
  cacheRead: price.cacheRead === null ? "" : String(price.cacheRead),
  cacheWrite: price.cacheWrite === null ? "" : String(price.cacheWrite),
});

const { model: Model, price: Price } = PriceChange.fields;
const isModel = Schema.is(Model);

const isAmount = {
  input: Schema.is(TokenPrices.fields.input),
  output: Schema.is(TokenPrices.fields.output),
  cacheRead: Schema.is(TokenPrices.fields.cacheRead),
  cacheWrite: Schema.is(TokenPrices.fields.cacheWrite),
};

const decimalSeparator =
  new Intl.NumberFormat().formatToParts(0.5).find(({ type }) => type === "decimal")?.value ?? ".";

const amountProblem = `Enter a price from 0 to ${wholeNumber.format(highestPrice)}.`;
const decodePrice = Schema.decodeUnknownOption(Price);

function modelProblem(model: string, prices: SetPrices) {
  if (!isModel(model)) {
    return "Enter the model's name as your agent reports it, such as acme/large-2.";
  }

  return listedPrice(model) !== undefined && !prices.some((set) => set.model === model)
    ? `FleetFrog already has a price for ${model}.`
    : undefined;
}

function readDraft(draft: Draft, prices: SetPrices) {
  const model = undatedModel(draft.model.trim());

  const amount = (name: (typeof amountNames)[number]) =>
    draft[name].trim() === "" ? null : Number(draft[name].replace(decimalSeparator, "."));

  const amounts = {
    input: amount("input"),
    output: amount("output"),
    cacheRead: amount("cacheRead"),
    cacheWrite: amount("cacheWrite"),
  };

  const problem = modelProblem(model, prices);
  const price = decodePrice(amounts);

  return problem === undefined && Option.isSome(price)
    ? { change: { model, price: price.value }, problems: {} }
    : {
        change: null,
        problems: {
          ...(problem !== undefined && { model: problem }),
          ...Object.fromEntries(
            amountNames.flatMap((name) =>
              isAmount[name](amounts[name]) ? [] : [[name, amountProblem]],
            ),
          ),
        },
      };
}

const Message = UiSchema.TaggedEnum({
  Typed: { field: FieldName, value: Schema.String },
  Chose: { draft: Draft },
  Submitted: {},
  Removed: { model: Schema.String },
  Finished: { change: PriceChange, state: SaveState },
});

class SavePrice extends Command.Service<SavePrice>()("web/SavePrice", {
  args: PriceChange.fields,
  success: SaveState,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (change) => save(hub.write((client) => client.UpdatePrice({ change }))),
    ),
  );
}

const saving = (change: PriceChange) =>
  Command.map(SavePrice.make(change), (state) => Message.Finished({ change, state }));

const modelInput = Html.ref("Model", "input");
const inputPrice = Html.ref("Input price", "input");

export const PriceSettingsView = Html.component({
  name: "PriceSettings",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    draft: Draft,
    problems: Schema.Record(Schema.String, Schema.String),
    state: SaveState,
  }),
  message: Message,
  queries: {
    fleet: fleetQuery,
    usage: {
      query: ReadUsage,
      args: ({ props: { owner } }) => ({ owner, by: "model" as const, range: "quarter" as const }),
    },
  },
})
  .make({
    init: () => ({ draft: blank, problems: {}, state: SaveState.Idle() }),
    update: {
      Typed: ($, { field, value }) => $.evolve({ draft: { ...$.model.draft, [field]: value } }),
      Chose: ($, { draft }) =>
        $.evolve({ draft, problems: {} }).run(HtmlCommand.focus(inputPrice, () => Component.noop)),
      Submitted: ($) => {
        if ($.model.state._tag === "Saving") {
          return $.model;
        }

        const { change, problems } = readDraft(
          $.model.draft,
          currentFleet($.queries.fleet)?.prices ?? [],
        );

        return change === null
          ? $.evolve({ problems })
          : $.evolve({ problems, state: SaveState.Saving() }).run(saving(change));
      },
      Removed: ($, { model }) =>
        $.model.state._tag === "Saving"
          ? $.model
          : $.evolve({ state: SaveState.Saving() }).run(
              saving({ model, price: null }),
              HtmlCommand.focus(modelInput, () => Component.noop),
            ),
      Finished: ($, { change, state }) =>
        $.evolve({
          state,
          draft:
            state._tag === "Saved" &&
            change.price !== null &&
            Equal.equals(
              readDraft($.model.draft, currentFleet($.queries.fleet)?.prices ?? []).change,
              change,
            )
              ? blank
              : $.model.draft,
        }),
    },
    view: (h, { draft, problems, state }) => {
      const fleet = currentFleet(h.queries.fleet);

      if (fleet === null) {
        return SidebarPage(h, {
          title: "Prices",
          content: [waitingForHub(h, h.queries.fleet, "settings")],
        });
      }

      const { prices } = fleet;
      const busy = state._tag === "Saving";

      const unpriced = AsyncResult.isSuccess(h.queries.usage)
        ? unpricedModels(h.queries.usage.value.groups).flatMap(({ model, tokens }) =>
            model === null || listedPrice(model) !== undefined ? [] : [{ model, tokens }],
          )
        : null;

      const modelTitle = (model: string) =>
        h.span.class("font-mono text-[0.8125rem] wrap-anywhere").children(model);

      const field = (name: FieldName, label: string, hint?: string) =>
        TextField(h, {
          label,
          hint,
          name,
          value: draft[name],
          error: problems[name],
          element:
            name === "model"
              ? h.input
                  .ref(modelInput)
                  .attrs({ autocomplete: "off", autocapitalize: "off", spellcheck: "false" })
              : (name === "input" ? h.input.ref(inputPrice) : h.input).attrs({
                  autocomplete: "off",
                  inputmode: "decimal",
                }),
          onUpdate: (value) => Message.Typed({ field: name, value }),
        });

      return SidebarPage(h, {
        title: "Prices",
        content: [
          SettingsSection(h, {
            title: "Set prices",
            status: SaveStatus(h, { state }),
            children: [
              ...prices.map((price) => {
                const { model } = price;
                const listed = listedPrice(model);

                return h.div.key(model).children(
                  SettingsRow(h, {
                    title: modelTitle(model),
                    description:
                      priceText(price) +
                      (listed === undefined
                        ? ""
                        : `. FleetFrog now has a price too: ${priceText(listed)}. Yours is used.`),
                    control: h.div.class("flex flex-wrap gap-2").children(
                      Button(h, {
                        size: "compact",
                        disabled: busy,
                        onPress: Message.Chose({ draft: draftOf(price) }),
                      })
                        .attr("aria-label", `Edit price of ${model}`)
                        .children("Edit"),
                      Button(h, {
                        size: "compact",
                        disabled: busy,
                        onPress: Message.Removed({ model }),
                      })
                        .attr(
                          "aria-label",
                          listed === undefined
                            ? `Remove price of ${model}`
                            : `Use FleetFrog’s price for ${model}`,
                        )
                        .children(listed === undefined ? "Remove" : "Use FleetFrog’s"),
                    ),
                  }),
                );
              }),
              h.form
                .key("form")
                .attr("novalidate", "")
                .on("submit", Message.Submitted())
                .class("space-y-4 px-5 py-4 max-xs:px-3")
                .children(
                  h.p
                    .class("text-sm text-ink-muted")
                    .children(
                      "For unpriced models, enter US dollars per million tokens. Prices apply to past usage too.",
                    ),
                  field("model", "Model"),
                  h.div
                    .class("grid gap-4 sm:grid-cols-2")
                    .children(
                      amountNames.map((name) =>
                        field(name, amountFields[name].label, amountFields[name].hint),
                      ),
                    ),
                  Button(h, { type: "submit", tone: "primary", disabled: busy }).children(
                    "Save price",
                  ),
                ),
            ],
          }),
          unpriced !== null &&
            h.div.key("unpriced").children(
              SettingsSection(h, {
                title: "Models without a price",
                children:
                  unpriced.length === 0
                    ? [
                        h.p
                          .class("px-5 py-4 text-sm text-ink-muted max-xs:px-3")
                          .children("None in your sessions from the last 90 days."),
                      ]
                    : unpriced.map(({ model, tokens }) =>
                        h.div.key(model).children(
                          SettingsRow(h, {
                            title: modelTitle(model),
                            description: `${compactNumber.format(tokens)} tokens in the last 90 days aren’t in your costs.`,
                            control: Button(h, {
                              size: "compact",
                              onPress: Message.Chose({ draft: { ...blank, model } }),
                            })
                              .attr("aria-label", `Set price of ${model}`)
                              .children("Set price"),
                          }),
                        ),
                      ),
              }),
            ),
          RunnerPriceSettings(h, { key: "runners", props: {} }),
        ],
      });
    },
  })
  .pipe(Component.provide(SavePrice.layer));

export const PriceSettings = PriceSettingsView.pipe(Component.provide(ReadUsage.layer));
