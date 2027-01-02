import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { paneLoadingMark } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SkillSet } from "@fleetfrog/protocol/skills/skillSet";

import { DocumentLayout } from "../library/compare/DocumentLayout.ts";
import { emptyPanel } from "../overview/overviewFeedback.ts";
import { changedSkill, formattedNote } from "./ChangedSkill.ts";
import { PublishOutcome, PublishVersion } from "./changeSkills.ts";
import { confirmDialog } from "./confirmDialog.ts";
import { ReadSkillVersion, refreshSkills } from "./readSkillSet.ts";
import { changesBetween } from "./skillChanges.ts";
import { secondaryLink, versionName } from "./skillLabels.ts";
import { versionNote } from "./SkillVersions.ts";

const VersionRoute = AppRoute.subset(["SkillsVersion"]);

const Message = UiSchema.TaggedEnum({
  Asked: {},
  Cancelled: {},
  Confirmed: {},
  Finished: { outcome: PublishOutcome },
  Retried: {},
});

const feedback = notice("skills-published");

export const SkillVersionPage = Html.component({
  name: "SkillVersionPage",
  props: Schema.Struct({ owner: Schema.String, route: VersionRoute, set: SkillSet }),
  model: Schema.Struct({
    asking: Schema.NullOr(Schema.Struct({ after: Schema.Int })),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: {
    version: {
      query: ReadSkillVersion,
      args: ({ props: { owner, route } }) => ({ owner, version: route.params.version }),
    },
    earlier: {
      query: ReadSkillVersion,
      args: ({ props: { owner, route } }) =>
        route.params.version > 1 ? { owner, version: route.params.version - 1 } : undefined,
    },
  },
})
  .make({
    init: () => ({ asking: null, problem: null }),
    update: {
      Asked: ($) => {
        const { published } = $.props.set;

        return $.evolve({ asking: published && { after: published.number }, problem: null });
      },
      Cancelled: ($) => $.evolve({ asking: null, problem: null }),
      Confirmed: ($) => {
        const { owner, route } = $.props;
        const { asking } = $.model;

        return asking === null
          ? $.model
          : $.evolve({ problem: null }).run(
              Command.map(
                PublishVersion.make({
                  owner,
                  request: { after: asking.after, version: route.params.version },
                }),
                (outcome) => Message.Finished({ outcome }),
              ),
            );
      },
      Finished: ($, { outcome }) =>
        PublishOutcome.match(outcome, {
          Failed: ({ message }) => $.evolve({ problem: message }),
          Published: ({ version }) =>
            $.evolve({ asking: null })
              .send(ToastProvider, feedback.confirmed(`Published ${versionName(version.number)}`))
              .run(Router.push(AppRoute, AppRoute.SkillsMachines({})).pipe(Command.asNoop)),
        }),
      Retried: ($) => $.run(refreshSkills.make({})),
    },
    view: (h, { asking, problem }) => {
      const { owner, route, set } = h.props;
      const number = route.params.version;
      const current = set.published;
      const isCurrent = number === current?.number;
      const isFormatted = route.search.view === "formatted";
      const shown = loadedValue(h.queries.version);
      const earlier = loadedValue(h.queries.earlier);

      const back = h.a
        .attr("href", AppRoute.SkillsVersions.href())
        .class("inline-flex min-h-9 items-center gap-1.5 text-sm text-ink-muted hover:text-ink")
        .children(Icon(h, ArrowLeft, "size-4 rtl:-scale-x-100"), "Versions");

      const missing = (title: string, detail: string, retry: boolean) =>
        h.div.class("space-y-3").children(
          back,
          h.div.class(emptyPanel).children(
            h.h1.class("font-medium text-ink").children(title),
            h.p.attr("role", retry ? "alert" : undefined).children(detail),
            retry
              ? Button(h, {
                  disabled: h.queries.version.waiting || h.queries.earlier.waiting,
                  onPress: Message.Retried(),
                }).children("Try again")
              : h.a
                  .attr("href", AppRoute.SkillsVersions.href())
                  .class(secondaryLink)
                  .children("See all versions"),
          ),
        );

      const unloaded = missing(
        "Couldn’t load this version",
        "Check your connection and try again.",
        true,
      );

      if (shown === null || current === null) {
        if (AsyncResult.isFailure(h.queries.version)) {
          return unloaded;
        }

        return AsyncResult.isSuccess(h.queries.version) || current === null
          ? missing(
              `There’s no version ${number}`,
              "It may have been a link to another account’s skills.",
              false,
            )
          : h.div.class("space-y-3").children(back, paneLoadingMark(h, "Hub", "min-h-60"));
      }

      const waitsForEarlier = number > 1 && earlier === null;

      if (waitsForEarlier && !AsyncResult.isInitial(h.queries.earlier)) {
        return unloaded;
      }

      const changes = changesBetween(earlier?.items ?? [], shown.items);
      const isSameAsCurrent = shown.checksum === current.checksum;
      const next = current.number + 1;
      const note = versionNote(shown);

      const comparedWith =
        number === 1
          ? "The first version."
          : `${plural(changes.length, "change")} from ${versionName(number - 1)}.`;

      return h.div.class("space-y-3").children(
        back,
        h.div
          .key("heading")
          .class("flex flex-wrap items-center gap-x-4 gap-y-2")
          .children(
            h.div.class("min-w-40 flex-1").children(
              h.h1
                .attrs({ tabindex: "-1", autofocus: "" })
                .class("flex flex-wrap items-center gap-2 text-lg font-semibold")
                .children(
                  `Version ${number}`,
                  isCurrent &&
                    h.span
                      .class(
                        "rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent-text",
                      )
                      .children("Current"),
                ),
              h.p
                .class("text-sm text-ink-muted")
                .children(
                  "Published ",
                  RelativeTime(h, { props: { at: shown.publishedAt } }),
                  note !== "" && ` · ${note}`,
                ),
            ),
            DocumentLayout(h, {
              text: AppRoute.SkillsVersion.href({ params: { version: number } }),
              formatted: AppRoute.SkillsVersion.href({
                params: { version: number },
                search: { view: "formatted" },
              }),
              showFormatted: isFormatted,
            }),
            !isCurrent &&
              Button(h, {
                tone: "primary",
                disabled: isSameAsCurrent,
                focusableWhenDisabled: true,
                onPress: Message.Asked(),
              }).children(`Publish as ${versionName(next)}…`),
          ),
        waitsForEarlier
          ? paneLoadingMark(h, "Hub", "min-h-40")
          : h.div
              .key("changes")
              .class("space-y-3")
              .children(
                h.div
                  .attr("role", "status")
                  .class("text-sm text-ink-muted")
                  .children(
                    h.p.children(comparedWith),
                    !isCurrent &&
                      isSameAsCurrent &&
                      h.p.children(
                        `It has the same files as the current version, ${versionName(current.number)}, so there’s nothing to publish again.`,
                      ),
                  ),
                isFormatted && changes.length > 0 && formattedNote(h),
                changes.map((change) =>
                  changedSkill(h, { owner, change, isFormatted, version: number }),
                ),
              ),
        asking !== null &&
          confirmDialog(h, {
            key: "publish-again",
            title: `Publish ${versionName(number)} again as ${versionName(asking.after + 1)}?`,
            body: `Machines that allow skills install the files from ${versionName(number)}. Your draft changes are kept, and earlier versions stay as they are.`,
            problem,
            busy: h.isRunning(PublishVersion),
            cancel: "Cancel",
            confirm: `Publish ${versionName(asking.after + 1)}`,
            tone: "primary",
            onCancel: Message.Cancelled(),
            onConfirm: Message.Confirmed(),
          }),
      );
    },
  })
  .pipe(Component.provide([ReadSkillVersion.layer, PublishVersion.layer]));
