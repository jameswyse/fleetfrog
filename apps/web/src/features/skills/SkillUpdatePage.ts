import { Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { hasSameFiles } from "@fleetfrog/protocol/skills/skillUpdate";

import { DocumentLayout } from "../library/compare/DocumentLayout.ts";
import { Choice } from "../library/editing/draftMerge.ts";
import { keptText } from "../library/editing/ReviewChanges.ts";
import { emptyPanel } from "../overview/overviewFeedback.ts";
import { changedSkill, formattedNote } from "./ChangedSkill.ts";
import { showInvisible, showInvisibleInPath } from "./showInvisible.ts";
import { compareItem } from "./skillChanges.ts";
import { card, commitAddress, compareAddress, secondaryLink, textLink } from "./skillLabels.ts";
import {
  ApplyOutcome,
  ApplyUpdate,
  differencesIn,
  Kept,
  own,
  refreshUpdate,
  resolve,
  ReviewSkillUpdate,
  Side,
  type ConflictReview,
} from "./skillUpdates.ts";

import type { View } from "effect/ui";

const UpdateRoute = AppRoute.subset(["SkillUpdate"]);

const Message = UiSchema.TaggedEnum({
  KeptLines: { path: Schema.String, index: Schema.Int, choice: Choice },
  KeptFile: { path: Schema.String, take: Side },
  Applied: {},
  Finished: { outcome: ApplyOutcome },
  Retried: {},
});

const feedback = notice("skill-updated");

const nothingKept: Kept = { lines: {}, files: {} };

const overtaken =
  "This skill or its update changed while you were reading, so nothing was added. Check the changes below, then add the update again.";

const sideLabels = { mine: "Yours", theirs: "The repository’s" } satisfies Record<Side, string>;

function describeFile({ mine, theirs, executable }: ConflictReview, side: Side) {
  const file = { mine, theirs }[side];

  if (file === null) {
    return side === "mine" ? "You removed this file." : "The repository removed this file.";
  }

  const runs = executable ?? file.executable;
  const changed = runs ? "Becomes executable" : "Stops being executable";

  return [formatBytes(file.size), runs === file.executable ? runs && "Executable" : changed]
    .filter(Predicate.isString)
    .join(" · ");
}

const settled = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  !result.waiting && AsyncResult.isSuccess(result) ? result.value : null;

export const SkillUpdatePage = Html.component({
  name: "SkillUpdatePage",
  props: Schema.Struct({ owner: Schema.String, route: UpdateRoute }),
  model: Schema.Struct({
    kept: Kept,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    review: {
      query: ReviewSkillUpdate,
      args: ({ props: { owner, route } }) => ({ owner, name: route.params.name }),
    },
  },
})
  .make({
    init: () => ({ kept: nothingKept, problem: null }),
    update: {
      KeptLines: ($, { path, index, choice }) => {
        const { kept } = $.model;
        const lines = [...(own(kept.lines, path) ?? [])];
        lines[index] = choice;

        return $.set({
          problem: null,
          kept: {
            ...kept,
            lines: { ...kept.lines, [path]: Array.from(lines, (line) => line ?? null) },
          },
        });
      },
      KeptFile: ($, { path, take }) =>
        $.set({
          problem: null,
          kept: { ...$.model.kept, files: { ...$.model.kept.files, [path]: take } },
        }),
      Applied: ($) => {
        const review = settled($.queries.review);
        const commit = review?.update.source?.commit;

        if (!review || commit === undefined) {
          return $.model;
        }

        const choices = review.conflicts.map((conflict) => resolve(conflict, $.model.kept));

        return choices.every(Predicate.isNotNull)
          ? $.evolve({ problem: null }).run(
              Command.map(
                ApplyUpdate.make({
                  owner: $.props.owner,
                  name: $.props.route.params.name,
                  checksum: review.current.checksum,
                  commit,
                  choices: choices.filter(Predicate.isNotNull),
                }),
                (outcome) => Message.Finished({ outcome }),
              ),
            )
          : $.model;
      },
      Finished: ($, { outcome }) =>
        ApplyOutcome.match(outcome, {
          Failed: ({ message }) => $.evolve({ problem: message }),
          Overtaken: () =>
            $.set({ kept: nothingKept, problem: overtaken }).run(refreshUpdate.make({})),
          Applied: () =>
            $.send(ToastProvider, feedback.confirmed("Added the update to the draft")).run(
              Router.push(
                AppRoute,
                AppRoute.Skill({ params: { name: $.props.route.params.name } }),
              ).pipe(Command.asNoop),
            ),
        }),
      Retried: ($) => $.run(refreshUpdate.make({})),
    },
    view: (h, model) => {
      const { owner, route } = h.props;
      const { name } = route.params;
      const isFormatted = route.search.view === "formatted";
      const review = settled(h.queries.review);
      const applying = h.isRunning(ApplyUpdate);

      const back = h.a
        .attr("href", AppRoute.Skill.href({ params: { name } }))
        .class("inline-flex min-h-9 items-center gap-1.5 text-sm text-ink-muted hover:text-ink")
        .children(
          Icon(h, ArrowLeft, "size-4 rtl:-scale-x-100"),
          h.span.attr("dir", "ltr").children(name),
        );

      const heading = (...beside: View.Children<typeof Message.Type, never>) =>
        h.div
          .key("heading")
          .class("flex flex-wrap items-center gap-x-4 gap-y-2")
          .children(
            h.div
              .class("min-w-40 flex-1")
              .children(
                h.h1
                  .key("title")
                  .attrs({ tabindex: "-1", autofocus: "" })
                  .class("text-lg font-semibold wrap-anywhere")
                  .children("Update for ", h.span.attr("dir", "ltr").children(name)),
                beside[0],
              ),
            ...beside.slice(1),
          );

      if (review === null) {
        if (AsyncResult.isFailure(h.queries.review)) {
          return h.div.class("space-y-3").children(
            back,
            heading(),
            h.div.class(emptyPanel).children(
              h.h2.class("font-medium text-ink").children("Couldn’t load this update"),
              h.p.attr("role", "alert").children("Check your connection and try again."),
              Button(h, {
                disabled: h.queries.review.waiting,
                onPress: Message.Retried(),
              }).children("Try again"),
            ),
          );
        }

        return h.div.class("space-y-3").children(
          back,
          heading(),
          AsyncResult.isSuccess(h.queries.review) && !h.queries.review.waiting
            ? h.div.class(emptyPanel).children(
                h.h2.class("font-medium text-ink").children(`There’s no update for ${name}`),
                h.p.children(
                  "It may already be in the draft, or the skill no longer comes from a repository.",
                ),
                h.a
                  .attr("href", AppRoute.Skill.href({ params: { name } }))
                  .class(secondaryLink)
                  .children(`Open ${name}`),
              )
            : paneLoadingMark(h, "Hub", "min-h-60"),
        );
      }

      const { current, base, update, conflicts } = review;
      const { kept } = model;
      const change = compareItem(name, base, update);
      const isEdited = !hasSameFiles(base, current);
      const waiting = conflicts.filter((conflict) => resolve(conflict, kept) === null);

      const asked = conflicts.filter(
        (conflict) => differencesIn(conflict).length > 0 || !conflict.parts,
      );

      const combined = conflicts.length - asked.length;
      const repository = update.source?.repository ?? "";
      const from = base.source?.commit ?? "";
      const to = update.source?.commit ?? "";

      const outside = (href: string, label: string) =>
        h.a.attrs({ href, target: "_blank", rel: "noreferrer" }).class(textLink).children(label);

      const wholeFile = (conflict: ConflictReview, file: number) =>
        h.fieldset
          .key("file")
          .class("min-w-0 space-y-3 p-4")
          .disabled(applying)
          .children(
            h.legend.class("sr-only").children(`Keep which ${showInvisibleInPath(conflict.path)}`),
            h.div.class("grid gap-3 md:grid-cols-2").children(
              Side.literals.map((side) =>
                h.label
                  .key(side)
                  .class(
                    "min-w-0 cursor-pointer space-y-1 rounded-lg border border-line p-4 hover:bg-surface-raised has-checked:border-accent has-checked:bg-accent-soft has-focus-visible:outline-2 has-focus-visible:outline-accent",
                  )
                  .children(
                    h.span.class("flex items-center gap-2 font-semibold").children(
                      h.input
                        .attrs({
                          type: "radio",
                          name: `keep-${file}`,
                          "aria-label": sideLabels[side],
                          "aria-describedby": `keep-${file}-${side}`,
                        })
                        .class("size-4 accent-accent")
                        .checked(own(kept.files, conflict.path) === side)
                        .on("change", () => Message.KeptFile({ path: conflict.path, take: side })),
                      sideLabels[side],
                    ),
                    h.span
                      .attr("id", `keep-${file}-${side}`)
                      .class("block text-ink-muted")
                      .children(describeFile(conflict, side)),
                  ),
              ),
            ),
          );

      const choices = (conflict: ConflictReview, file: number) =>
        card(h)
          .key(`choice:${conflict.path}`)
          .attr("aria-label", showInvisibleInPath(conflict.path))
          .children(
            h.h3
              .attr("dir", "ltr")
              .class("section-heading border-b border-line px-4 py-2.5 font-medium wrap-anywhere")
              .children(showInvisibleInPath(conflict.path)),
            conflict.parts === null
              ? wholeFile(conflict, file)
              : differencesIn(conflict).map(({ index, line, original, draft, latest }) =>
                  h.fieldset
                    .key(String(index))
                    .class("min-w-0 space-y-3 border-b border-line p-4 last:border-b-0")
                    .children(
                      h.legend.class("mb-2 font-semibold").children(`Line ${line}`),
                      ...keptText(h, {
                        id: `keep-${file}-${index}`,
                        original: showInvisible(original),
                        sides: [
                          { value: "draft", label: sideLabels.mine, text: showInvisible(draft) },
                          {
                            value: "latest",
                            label: sideLabels.theirs,
                            text: showInvisible(latest),
                          },
                        ],
                        chosen: own(kept.lines, conflict.path)?.[index] ?? null,
                        disabled: applying,
                        onChoose: (choice) =>
                          Message.KeptLines({ path: conflict.path, index, choice }),
                      }),
                    ),
                ),
          );

      return h.div.class("space-y-3").children(
        back,
        heading(
          h.p
            .class("flex flex-wrap gap-x-3 text-sm text-ink-muted")
            .children(
              h.span
                .attr("dir", "ltr")
                .children(`${repository} · ${from.slice(0, 7)} → ${to.slice(0, 7)}`),
              outside(commitAddress({ repository, commit: to }), "Newest commit"),
              outside(compareAddress(repository, from, to), "Compare on GitHub"),
            ),
          DocumentLayout(h, {
            text: AppRoute.SkillUpdate.href({ params: { name } }),
            formatted: AppRoute.SkillUpdate.href({
              params: { name },
              search: { view: "formatted" },
            }),
            showFormatted: isFormatted,
          }),
          Button(h, {
            tone: "primary",
            disabled: waiting.length > 0 || applying,
            focusableWhenDisabled: true,
            onPress: Message.Applied(),
          }).children(applying ? "Adding…" : "Add update to draft"),
        ),
        h.div
          .key("summary")
          .attr("role", "status")
          .class("space-y-1 text-sm text-ink-muted")
          .children(
            h.p.children(
              `${plural(change.files.length, "file")} changed in the repository. Adding the update changes only your draft, and machines get it when you publish.`,
            ),
            isEdited &&
              h.p.children(
                asked.length > 0
                  ? "Your own edits are kept, except where you choose the repository’s version below."
                  : "Your own edits to this skill are kept.",
                combined > 0 &&
                  ` FleetFrog combined them with the repository’s changes in ${plural(combined, "file")}.`,
              ),
            waiting.length > 0 &&
              h.p
                .class("font-medium text-ink")
                .children(
                  `Choose what to keep in ${plural(waiting.length, "file")} before you add the update.`,
                ),
          ),
        model.problem !== null &&
          h.p
            .key("problem")
            .attr("role", "alert")
            .class("text-sm text-danger")
            .children(model.problem),
        asked.length > 0 &&
          h.section
            .key("choices")
            .attr("aria-labelledby", "update-choices")
            .class("space-y-3")
            .children(
              h.div.children(
                h.h2
                  .attr("id", "update-choices")
                  .class("font-semibold")
                  .children("Choose what to keep"),
                h.p
                  .class("text-sm text-ink-muted")
                  .children("You and the repository both changed these."),
              ),
              asked.map(choices),
            ),
        h.section
          .key("changes")
          .attr("aria-labelledby", "update-changes")
          .class("space-y-3")
          .children(
            h.h2
              .attr("id", "update-changes")
              .class("font-semibold")
              .children("What changed in the repository"),
            isFormatted && change.files.length > 0 && formattedNote(h),
            changedSkill(h, { owner, change, isFormatted }),
          ),
      );
    },
  })
  .pipe(Component.provide([ReviewSkillUpdate.layer, ApplyUpdate.layer]));
