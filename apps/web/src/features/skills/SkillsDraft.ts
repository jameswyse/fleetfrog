import { Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { plural } from "#/ui/plural.ts";
import { ItemName, SkillSet } from "@fleetfrog/protocol/skills/skillSet";

import { DocumentLayout } from "../library/compare/DocumentLayout.ts";
import { emptyPanel } from "../overview/overviewFeedback.ts";
import { changedSkill, editedByNote, formattedNote } from "./ChangedSkill.ts";
import { EditOutcome, EditSkill, Seen, SkillEdit } from "./changeSkills.ts";
import { confirmDialog, overtaken } from "./confirmDialog.ts";
import { discardQuestion, Loss, lossOf, updateIn } from "./draftQuestions.ts";
import { clientEditorOf, draftChanges } from "./skillChanges.ts";
import { publishLink, secondaryLink, textLink, versionName } from "./skillLabels.ts";

import type { PublishRequest } from "@fleetfrog/protocol/skills/skillSet";

const DraftRoute = AppRoute.subset(["SkillsDraft"]);

const Message = UiSchema.TaggedEnum({
  AskedToDiscard: { name: ItemName },
  Kept: {},
  Discarded: {},
  Finished: { outcome: EditOutcome },
});

const askedFor = (names: PublishRequest["names"]) => {
  if (names === null) {
    return "every draft change";
  }

  return names.length === 1 && names[0] ? names[0] : plural(names.length, "change");
};

const waitingRequests = ({ draft, requests }: SkillSet) =>
  requests.flatMap((request) => {
    const names = request.names?.filter((name) => draft.some((each) => each.name === name)) ?? null;

    return names?.length === 0 ? [] : [{ ...request, names }];
  });

const shownChange = ({ published, draft }: SkillSet, name: ItemName) => {
  const change = draft.find((each) => each.name === name);

  return change === undefined
    ? null
    : {
        name,
        seen: change.item?.checksum ?? null,
        loss: lossOf(published?.items.find((each) => each.name === name) ?? null, change),
      };
};

export const SkillsDraft = Html.component({
  name: "SkillsDraft",
  props: Schema.Struct({ owner: Schema.String, route: DraftRoute, set: SkillSet }),
  model: Schema.Struct({
    discarding: Schema.NullOr(Schema.Struct({ name: ItemName, seen: Seen, loss: Loss })),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: () => ({ discarding: null, problem: null }),
    update: {
      AskedToDiscard: ($, { name }) =>
        $.evolve({ discarding: shownChange($.props.set, name), problem: null }),
      Kept: ($) => $.evolve({ discarding: null, problem: null }),
      Discarded: ($) => {
        const { discarding } = $.model;

        return discarding === null
          ? $.model
          : $.evolve({ problem: null }).run(
              Command.map(
                EditSkill.make({
                  owner: $.props.owner,
                  name: discarding.name,
                  edit: SkillEdit.Discard({ seen: discarding.seen }),
                }),
                (outcome) => Message.Finished({ outcome }),
              ),
            );
      },
      Finished: ($, { outcome }) =>
        EditOutcome.match(outcome, {
          Saved: () => $.evolve({ discarding: null }),
          Overtaken: () => $.evolve({ problem: overtaken }),
          Failed: ({ message }) => $.evolve({ problem: message }),
        }),
    },
    view: (h, { discarding, problem }) => {
      const { owner, route, set } = h.props;
      const changes = draftChanges(set);
      const isFormatted = route.search.view === "formatted";

      if (changes.length === 0) {
        return h.div
          .class(emptyPanel)
          .children(
            h.h2.class("font-medium text-ink").children("No draft changes"),
            h.p.children("Edits you save to the draft appear here until you publish them."),
            h.a.attr("href", AppRoute.Skills.href()).class(secondaryLink).children("Browse set"),
          );
      }

      return h.div.class("space-y-3").children(
        h.div
          .key("summary")
          .class("flex min-h-9 flex-wrap items-center gap-x-4 gap-y-2 text-sm")
          .children(
            h.p
              .attr("role", "status")
              .class("min-w-40 flex-1 text-ink-muted")
              .children(
                set.published
                  ? `${plural(changes.length, "change")} since ${versionName(set.published.number)}`
                  : `${plural(changes.length, "change")}. Nothing is published yet.`,
              ),
            DocumentLayout(h, {
              text: AppRoute.SkillsDraft.href(),
              formatted: AppRoute.SkillsDraft.href({ search: { view: "formatted" } }),
              showFormatted: isFormatted,
            }),
            publishLink(h, changes.length),
          ),
        waitingRequests(set).map(({ id, client, names }) =>
          h.p
            .key(`request:${id}`)
            .class("flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-ink-muted")
            .children(
              `${client ?? "A connected client"} asked you to publish ${askedFor(names)}.`,
              h.a
                .attr("href", AppRoute.Approval.href({ params: { id } }))
                .class(textLink)
                .children(
                  "Review request",
                  h.span.class("sr-only").children(` from ${client ?? "a connected client"}`),
                ),
            ),
        ),
        isFormatted && formattedNote(h),
        changes.map((change) => {
          const editedBy = clientEditorOf(set, change.name);

          return changedSkill(h, {
            owner,
            change,
            isFormatted,
            actions: h.span.class("flex flex-wrap items-center gap-x-3").children(
              editedByNote(h, { editedBy, removed: change.after === null }),
              Button(h, {
                size: "compact",
                tone: "quiet",
                onPress: Message.AskedToDiscard({ name: change.name }),
              }).children(
                "Discard",
                h.span.class("sr-only").children(` the changes to ${change.name}`),
              ),
            ),
          });
        }),
        discarding !== null &&
          confirmDialog(h, {
            key: "discard",
            ...discardQuestion(
              discarding.name,
              discarding.loss,
              updateIn(
                set.published?.items.find(({ name }) => name === discarding.name) ?? null,
                set.draft.find(({ name }) => name === discarding.name) ?? null,
              ),
            ),
            problem,
            busy: h.isRunning(EditSkill),
            onCancel: Message.Kept(),
            onConfirm: Message.Discarded(),
          }),
      );
    },
  })
  .pipe(Component.provide(EditSkill.layer));
