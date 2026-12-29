import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Hub, HubRequestFailed } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import {
  CleanupItem,
  CleanupSelection,
  cleanupKey,
  validCleanup,
} from "@fleetfrog/protocol/domain/containerCleanup";
import { ContainerOutcome } from "@fleetfrog/protocol/domain/containerControl";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import {
  cleanupDetails,
  cleanupLabels,
  cleanupLoss,
  cleanupRow,
  cleanupSize,
  confirmVolume,
} from "./cleanupDetails.ts";

const heading = Html.ref("Clean up Docker", "h1");
const focus = HtmlCommand.focus(heading, () => Component.noop);

const Message = UiSchema.TaggedEnum({
  Toggle: { item: CleanupItem },
  Review: { volume: Schema.NullOr(CleanupItem) },
  Back: {},
  Confirm: {},
  Submit: {},
  Finished: { result: ContainerOutcome },
});

class CleanupRefused extends HubRequestFailed.extend<CleanupRefused>("CleanupRefused")({
  changed: ContainerOutcome.fields.changed,
}) {}

class Clean extends Command.Service<Clean>()("web/CleanContainers", {
  args: CleanupSelection.fields,
  group: ["machine"],
  success: ContainerOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .write(
            (client) =>
              Effect.gen(function* () {
                const result = yield* client.CleanContainers(input);

                if (result.problem !== null) {
                  return yield* new CleanupRefused({
                    message: result.problem,
                    changed: result.changed,
                  });
                }

                return result;
              }),
            { task: "finish cleaning up Docker" },
          )
          .pipe(
            Effect.catch((error) =>
              Effect.succeed({
                changed: error instanceof CleanupRefused ? error.changed : [],
                problem: error.message,
              }),
            ),
          ),
    ),
  );
}

export const ContainerCleanup = Html.component({
  name: "ContainerCleanup",
  props: Schema.Struct({
    machine: MachineId,
    name: Schema.String,
    items: Schema.Array(CleanupItem),
    available: Schema.Boolean,
  }),
  model: Schema.Struct({
    selected: Schema.Array(CleanupItem),
    review: Schema.NullOr(Schema.NonEmptyArray(CleanupItem)),
    confirmed: Schema.Boolean,
    result: Schema.NullOr(ContainerOutcome),
  }),
  message: Message,
})
  .make({
    init: ($) => $.set({ selected: [], review: null, confirmed: false, result: null }).run(focus),
    update: {
      Toggle: ($, { item }) => {
        const selected = $.model.selected.filter((i) => cleanupKey(i) !== cleanupKey(item));

        return $.evolve({
          selected: selected.length === $.model.selected.length ? [...selected, item] : selected,
          result: null,
        });
      },
      Review: ($, { volume }) => {
        const [first, ...rest] = volume ? [volume] : $.model.selected;

        return first
          ? $.evolve({ review: [first, ...rest], confirmed: false, result: null }).run(focus)
          : $.model;
      },
      Back: ($) =>
        $.evolve({
          review: null,
          confirmed: false,
          selected: $.model.selected.filter((i) => validCleanup([i], $.props.items)),
        }).run(focus),
      Confirm: ($) => $.evolve({ confirmed: !$.model.confirmed }),
      Submit: ($) => {
        const items = $.model.review;

        if (
          !items ||
          !$.props.available ||
          !validCleanup(items, $.props.items) ||
          (items[0].kind === "volumes" && !$.model.confirmed)
        ) {
          return $.model;
        }

        return $.run(
          Command.map(Clean.make({ machine: $.props.machine, items }), (result) =>
            Message.Finished({ result }),
          ),
        );
      },
      Finished: ($, { result }) =>
        $.evolve({ result, selected: [], review: null, confirmed: false }).run(focus),
    },
    view: (h, { selected, review, confirmed, result }) => {
      const { machine, name, items, available } = h.props;
      const busy = h.isRunning(Clean, { machine });
      const count = review?.length ?? selected.length;
      const size = cleanupSize(review ?? selected);
      const volume = review?.[0].kind === "volumes";
      const stale = !busy && available && count > 0 && !validCleanup(review ?? selected, items);
      const label = volume ? "Delete volume" : "Delete " + plural(count, "item");
      const chosen = new Set(selected.map(cleanupKey));
      const back = AppRoute.Containers.href({ search: { machine } });

      return h.div
        .class("mx-auto w-full max-w-2xl space-y-3 px-3 pt-3 text-sm sm:px-6 sm:pt-5")
        .children(
          h.a
            .attr("href", back)
            .class("inline-flex min-h-9 items-center gap-2 text-accent-text hover:underline")
            .children(Icon(h, ArrowLeft), "Containers"),
          h.h1
            .ref(heading)
            .attr("tabindex", "-1")
            .class("text-xl font-semibold wrap-anywhere outline-none")
            .children(review ? "Review deletion on " : "Clean up ", name),
          result &&
            h.div
              .attr("role", "status")
              .class("space-y-1 rounded-xl border border-line bg-surface p-3 wrap-anywhere")
              .children(
                result.changed.length > 0 &&
                  h.p.children("Deleted ", result.changed.join(", "), "."),
                result.problem && h.p.class("text-danger").children(result.problem),
              ),
          !available &&
            h.p
              .attr("role", "status")
              .children("Clean-up needs a current Docker reading and permission on this machine."),
          review
            ? [
                h.p.children(cleanupLoss(review)),
                cleanupDetails(h, review),
                volume && confirmVolume(h, { checked: confirmed, toggle: Message.Confirm() }),
              ]
            : available && [
                !items.length && h.p.class("text-ink-muted").children("Nothing to clean up."),
                ...(["containers", "images", "networks", "volumes"] as const).map((kind) => {
                  const rows = items.filter((i) => i.kind === kind);

                  return (
                    rows.length > 0 &&
                    h.section
                      .key(kind)
                      .class("overflow-hidden rounded-xl border border-line bg-surface")
                      .children(
                        h.h2
                          .class("section-heading px-3.5 py-2.5 font-semibold")
                          .children(cleanupLabels[kind]),
                        rows.map((item) => {
                          const row =
                            "flex min-h-14 items-center gap-3 border-t border-line px-3 py-2";

                          return kind === "volumes"
                            ? h.div
                                .key(item.id)
                                .class(row)
                                .children(
                                  ...cleanupRow(h, item),
                                  Button(h, {
                                    className: "min-h-11",
                                    onPress: Message.Review({ volume: item }),
                                  }).children("Review"),
                                )
                            : h.label
                                .key(item.id)
                                .class(row + " cursor-pointer hover:bg-fill")
                                .children(
                                  h.input
                                    .attr("type", "checkbox")
                                    .class("size-4 shrink-0 accent-accent")
                                    .checked(chosen.has(cleanupKey(item)))
                                    .on("change", Message.Toggle({ item })),
                                  ...cleanupRow(h, item),
                                );
                        }),
                      )
                  );
                }),
              ],
          (review || count > 0) &&
            h.div
              .class("sticky bottom-0 space-y-2 border-t border-line bg-surface px-3 py-3")
              .children(
                stale &&
                  h.p
                    .attr("role", "alert")
                    .class("text-danger")
                    .children("The list changed. Check your selection again."),
                h.div.class("flex flex-wrap items-center gap-2").children(
                  h.div
                    .attr("role", "status")
                    .class("me-auto font-semibold", review && "max-sm:w-full")
                    .children(
                      String(count),
                      " selected",
                      size &&
                        h.div.class("text-[0.8125rem] font-normal text-ink-muted").children(size),
                    ),
                  review
                    ? [
                        Button(h, {
                          className: "min-h-11",
                          disabled: busy,
                          onPress: Message.Back(),
                        }).children("Back"),
                        Button(h, {
                          tone: "danger",
                          className: "min-h-11",
                          disabled: busy || !available || stale || (volume && !confirmed),
                          onPress: Message.Submit(),
                        }).children(busy ? "Deleting…" : label),
                      ]
                    : stale
                      ? Button(h, { onPress: Message.Back() }).children("Refresh selection")
                      : Button(h, {
                          tone: "primary",
                          className: "min-h-11",
                          disabled: !available,
                          onPress: Message.Review({ volume: null }),
                        }).children("Review deletion"),
                ),
              ),
        );
    },
  })
  .pipe(Component.provide([Clean.layer]));
