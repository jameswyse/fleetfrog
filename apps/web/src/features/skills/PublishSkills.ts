import { Schema } from "effect";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { ItemName, SkillItem, SkillSet } from "@fleetfrog/protocol/skills/skillSet";

import { DocumentLayout } from "../library/compare/DocumentLayout.ts";
import { emptyPanel } from "../overview/overviewFeedback.ts";
import { changedSkill, editedByNote, formattedNote } from "./ChangedSkill.ts";
import { PublishOutcome, PublishVersion } from "./changeSkills.ts";
import { ownMachines } from "./machineSkillStatus.ts";
import { ReadMachineSkills } from "./readSkillSet.ts";
import { clientEditorOf, draftChanges } from "./skillChanges.ts";
import { card, secondaryLink, textLink, versionName } from "./skillLabels.ts";

const ReviewRoute = AppRoute.subset(["SkillsReview"]);

const Seen = Schema.Struct({
  name: ItemName,
  checksum: Schema.NullOr(SkillItem.fields.checksum),
});

const Message = UiSchema.TaggedEnum({
  Included: { name: ItemName, included: Schema.Boolean },
  ReviewedAgain: {},
  Published: {},
  Finished: { outcome: PublishOutcome, left: Schema.Int },
});

const feedback = notice("skills-published");

const heading = Html.ref("PublishSkills", "h1");

const seenIn = ({ draft }: SkillSet) =>
  draft.map(({ name, item }) => ({ name, checksum: item?.checksum ?? null }));

const isSame = (a: ReadonlyArray<typeof Seen.Type>, b: ReadonlyArray<typeof Seen.Type>) =>
  a.length === b.length &&
  a.every((seen) => b.some((each) => each.name === seen.name && each.checksum === seen.checksum));

export const PublishSkills = Html.component({
  name: "PublishSkills",
  props: Schema.Struct({ owner: Schema.String, route: ReviewRoute, set: SkillSet }),
  model: Schema.Struct({
    seen: Schema.Array(Seen),
    after: Schema.NullOr(Schema.Int),
    left: Schema.Array(ItemName),
    problem: Schema.NullOr(Schema.String),
    done: Schema.Boolean,
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    fleet: fleetQuery,
    owned: { query: ReadMachineSkills, args: ({ props: { owner } }) => ({ owner }) },
  },
})
  .make({
    init: ({ props: { set } }) => ({
      seen: seenIn(set),
      after: set.published?.number ?? null,
      left: [],
      problem: null,
      done: false,
    }),
    update: {
      Included: ($, { name, included }) =>
        $.evolve({
          problem: null,
          left: (left) =>
            included ? left.filter((each) => each !== name) : [...new Set([...left, name])],
        }),
      ReviewedAgain: ($) =>
        $.evolve({
          seen: seenIn($.props.set),
          after: $.props.set.published?.number ?? null,
          left: (left) =>
            left.filter((name) => $.props.set.draft.some((each) => each.name === name)),
          problem: null,
        }).run(HtmlCommand.focus(heading, () => Component.noop)),
      Published: ($) => {
        const { seen, after, left } = $.model;
        const [first, ...others] = seen.filter(({ name }) => !left.includes(name));

        return first === undefined
          ? $.model
          : $.evolve({ problem: null }).run(
              Command.map(
                PublishVersion.make({
                  owner: $.props.owner,
                  request: { after, changes: [first, ...others] },
                }),
                (outcome) => Message.Finished({ outcome, left: left.length }),
              ),
            );
      },
      Finished: ($, { outcome, left }) =>
        PublishOutcome.match(outcome, {
          Failed: ({ message }) => $.evolve({ problem: message }),
          Published: ({ version }) =>
            $.evolve({ done: true })
              .send(
                ToastProvider,
                feedback.confirmed(
                  left === 0
                    ? `Published ${versionName(version.number)}`
                    : `Published ${versionName(version.number)}. ${plural(left, "change")} ${left === 1 ? "remains" : "remain"} in the draft.`,
                ),
              )
              .run(Router.push(AppRoute, AppRoute.SkillsMachines({})).pipe(Command.asNoop)),
        }),
    },
    view: (h, { seen, after, left, problem, done }) => {
      const { owner, route, set } = h.props;
      const isFormatted = route.search.view === "formatted";
      const busy = h.isRunning(PublishVersion);

      const changed =
        !done && (!isSame(seen, seenIn(set)) || after !== (set.published?.number ?? null));

      const changes = draftChanges(set).filter(({ name }) =>
        seen.some((each) => each.name === name),
      );

      const included = changes.filter(({ name }) => !left.includes(name));
      const next = (set.published?.number ?? 0) + 1;
      const fleet = currentFleet(h.queries.fleet);
      const owned = loadedValue(h.queries.owned);
      const machines = fleet && owned ? ownMachines(fleet.machines, owned) : undefined;
      const allowed = machines?.filter(({ allowsSkills }) => allowsSkills).length;

      const back = h.a
        .attr("href", AppRoute.SkillsDraft.href())
        .class("inline-flex min-h-9 items-center gap-1.5 text-sm text-ink-muted hover:text-ink")
        .children(Icon(h, ArrowLeft, "size-4 rtl:-scale-x-100"), "Draft");

      if (set.draft.length === 0 || (changes.length === 0 && !changed)) {
        return h.div.class("space-y-3").children(
          back,
          h.div.class(emptyPanel).children(
            h.h1.class("font-medium text-ink").children("Nothing to publish"),
            h.p.children("The draft has no changes."),
            problem !== null && h.p.attr("role", "alert").class("text-danger").children(problem),
            h.a
              .attr(
                "href",
                problem === null ? AppRoute.Skills.href() : AppRoute.SkillsVersions.href(),
              )
              .class(secondaryLink)
              .children(problem === null ? "Browse set" : "See versions"),
          ),
        );
      }

      const installs = () => {
        if (machines === undefined || allowed === undefined) {
          return null;
        }

        if (machines.length === 0) {
          return "No machines are paired yet, so nothing installs it.";
        }

        if (allowed === 0) {
          return "No machine allows skills yet. Allow skills on each machine to install it.";
        }

        return allowed === machines.length
          ? `${allowed === 1 ? "Your machine installs" : `All ${allowed} machines install`} it when connected.`
          : `${allowed} of ${machines.length} machines install it when connected. The others don’t allow skills.`;
      };

      return h.div.class("space-y-3").children(
        back,
        h.div
          .key("heading")
          .class("flex flex-wrap items-center gap-x-4 gap-y-2")
          .children(
            h.h1
              .ref(heading)
              .attrs({ tabindex: "-1", autofocus: "" })
              .class("min-w-40 flex-1 text-lg font-semibold")
              .children(`Publish ${versionName(next)}`),
            DocumentLayout(h, {
              text: AppRoute.SkillsReview.href(),
              formatted: AppRoute.SkillsReview.href({ search: { view: "formatted" } }),
              showFormatted: isFormatted,
            }),
          ),
        changed &&
          card(h)
            .key("changed")
            .attr("role", "status")
            .class("flex flex-wrap items-center gap-x-4 gap-y-2 border-warning/50 px-4 py-3")
            .children(
              h.p
                .class("min-w-48 flex-1")
                .children(
                  "The draft or the published version changed after you opened this page. Check the latest changes before you publish.",
                ),
              Button(h, { onPress: Message.ReviewedAgain() }).children("Show the latest changes"),
            ),
        isFormatted && formattedNote(h),
        changes.map((change) => {
          const isIncluded = !left.includes(change.name);
          const editedBy = clientEditorOf(set, change.name);

          return changedSkill(h, {
            owner,
            change,
            isFormatted,
            opensEveryFile: editedBy !== null,
            actions: editedByNote(h, { editedBy, removed: change.after === null }),
            lead: h.label
              .class("flex min-h-9 items-center gap-2 text-[0.8125rem] font-medium text-ink-muted")
              .children(
                h.input
                  .attrs({ type: "checkbox", disabled: busy || changed ? "" : undefined })
                  .checked(isIncluded)
                  .on("change", ({ checked }) =>
                    Message.Included({ name: change.name, included: checked }),
                  )
                  .class("size-4 cursor-pointer accent-accent"),
                "Include",
                h.span.class("sr-only").children(` ${change.name}`),
              ),
          });
        }),
        card(h)
          .key("publish")
          .attr("aria-label", "Publish")
          .class("space-y-3 px-4 py-4")
          .children(
            h.div
              .attr("role", "status")
              .class("space-y-1")
              .children(
                h.p
                  .class("font-medium")
                  .children(
                    `${included.length} of ${plural(changes.length, "change")} included. The whole set becomes version ${next}.`,
                  ),
                left.length > 0 &&
                  h.p
                    .class("text-ink-muted")
                    .children(
                      `${new Intl.ListFormat("en").format(left)} ${left.length === 1 ? "stays" : "stay"} in the draft.`,
                    ),
                h.p
                  .class("text-ink-muted")
                  .children(
                    installs(),
                    " ",
                    h.a
                      .attr("href", AppRoute.SkillsMachines.href())
                      .class(textLink)
                      .children("See machines"),
                  ),
              ),
            problem !== null && h.p.attr("role", "alert").class("text-danger").children(problem),
            h.div.class("flex flex-wrap gap-2").children(
              Button(h, {
                tone: "primary",
                disabled: busy || changed || included.length === 0,
                focusableWhenDisabled: true,
                onPress: Message.Published(),
              }).children(busy ? "Publishing…" : `Publish ${versionName(next)}`),
              h.a.attr("href", AppRoute.SkillsDraft.href()).class(secondaryLink).children("Cancel"),
            ),
          ),
      );
    },
  })
  .pipe(Component.provide([PublishVersion.layer, ReadMachineSkills.layer]));
