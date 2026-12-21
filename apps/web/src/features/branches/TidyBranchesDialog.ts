import { Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { clonePath } from "@fleetfrog/protocol/domain/checkout";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { hiddenTrashReason } from "../actions/actionAvailability.ts";
import {
  ActionEvents,
  ActionForm,
  CheckoutActionProps,
  formMessages,
  ready,
  submission,
} from "../actions/ActionForm.ts";
import { StartBatch, startBatch } from "../actions/StartBatch.ts";
import { branchesInOtherWorktrees, isPreselected, tidyCandidates } from "./branchTidying.ts";

import type { TidyCandidate } from "./branchTidying.ts";

const branchNames = new Intl.ListFormat("en-AU", { type: "conjunction" });

interface Group {
  readonly title: string;
  readonly description: string;
  readonly candidates: ReadonlyArray<TidyCandidate>;
  readonly tone: "normal" | "warning";
}

function detail(candidate: TidyCandidate) {
  const { standing } = candidate;

  return standing._tag === "MergedPullRequest" ? `Merged in #${standing.pullRequest.number}` : null;
}

function warning(candidate: TidyCandidate) {
  if (candidate.standing._tag === "LocalOnly") {
    const count = plural(candidate.standing.commits, "commit");

    return candidate.isDefault ? `The default branch. ${count} only here` : `${count} only here`;
  }

  return candidate.isDefault
    ? "The default branch. You can check it out again from the remote"
    : null;
}

const Props = Schema.Struct({
  ...CheckoutActionProps.fields,
  ignoredBranches: Schema.Array(Schema.String),
  initiallyChosen: Schema.optionalKey(Schema.Array(Schema.String)),
});

const Message = UiSchema.TaggedEnum({
  ...formMessages,
  ChangedSelection: { names: Schema.Array(Schema.String), checked: Schema.Boolean },
});

function branches({ repository, machine, checkout, git, ignoredBranches }: typeof Props.Type) {
  if (hiddenTrashReason(repository, machine, checkout) !== null) {
    return null;
  }

  return tidyCandidates({
    checkout,
    git,
    ignoredBranches,
    inOtherWorktrees: branchesInOtherWorktrees({ repository, machineId: machine.id, checkout }),
  });
}

function branchGroup(h: Html.H<typeof Message.Type>, group: Group, chosen: ReadonlySet<string>) {
  if (group.candidates.length === 0) {
    return null;
  }

  const names = group.candidates.map(({ name }) => name);
  const allChosen = names.every((name) => chosen.has(name));
  const toggle = allChosen ? "Select none" : "Select all";

  return h.fieldset
    .key(group.title)
    .class("min-w-0")
    .children(
      h.legend.class("sr-only").children(group.title),
      h.div.class("mb-2 flex items-baseline gap-2").children(
        h.span
          .attr("aria-hidden", "true")
          .class(`font-medium ${group.tone === "warning" ? "text-changes" : ""}`)
          .children(group.title),
        h.span.class("text-xs text-ink-muted tabular-nums").children(String(names.length)),
        h.button
          .attrs({ type: "button", "aria-label": `${toggle} in ${group.title}` })
          .on("click", Message.ChangedSelection({ names, checked: !allChosen }))
          .class("ms-auto text-xs text-accent-text underline-offset-2 hover:underline")
          .children(toggle),
      ),
      h.p.class("mb-2 text-ink-muted").children(group.description),
      h.ul.class("divide-y divide-line rounded-md border border-line").children(
        group.candidates.map((candidate) => {
          const caution = warning(candidate);
          const extra = caution ?? detail(candidate);

          return h.li.key(candidate.name).children(
            h.label.class("flex items-start gap-2.5 px-3 py-2").children(
              h.input
                .attr("type", "checkbox")
                .checked(chosen.has(candidate.name))
                .on("change", ({ checked }) =>
                  Message.ChangedSelection({ names: [candidate.name], checked }),
                )
                .class("mt-0.5 size-4 shrink-0 accent-accent"),
              h.span.class("min-w-0 flex-1").children(
                h.span.class("block font-mono text-[13px] break-all").children(candidate.name),
                h.span.class("block truncate text-xs text-ink-muted").children(
                  extra !== null &&
                    h.span.class(caution === null ? "" : "text-changes").children(extra, " · "),
                  candidate.tip.subject,
                  " · ",
                  RelativeTime(h, {
                    key: candidate.name,
                    props: { at: candidate.tip.committedAt },
                  }),
                ),
              ),
            ),
          );
        }),
      ),
    );
}

export const TidyBranchesDialog = Html.component({
  name: "TidyBranchesDialog",
  props: Props,
  model: Schema.Struct({ ...submission, chosen: Schema.Array(Schema.String) }),
  message: Message,
  events: ActionEvents,
  restore: false,
})
  .make({
    init: ($) => ({
      ...ready,
      chosen:
        $.props.initiallyChosen ??
        (branches($.props)?.candidates ?? []).filter(isPreselected).map(({ name }) => name),
    }),
    update: {
      Closed: ($) => $.emit(ActionEvents.Closed()),
      ChangedSelection: ($, { names, checked }) => {
        const chosen = new Set($.model.chosen);

        for (const name of names) {
          if (checked) {
            chosen.add(name);
          } else {
            chosen.delete(name);
          }
        }

        return $.evolve({ chosen: [...chosen] });
      },
      Submitted: ($) => {
        const { machine, checkout } = $.props;
        const chosen = new Set($.model.chosen);

        const [first, ...rest] = (branches($.props)?.candidates ?? [])
          .filter(({ name }) => chosen.has(name))
          .map(({ name, tip }) => ({ name, sha: tip.sha }));

        if ($.model.pending || first === undefined) {
          return $.model;
        }

        return $.evolve({ pending: true, error: null }).run(
          startBatch({
            _tag: "Targeted",
            runs: [
              {
                machineId: machine.id,
                request: {
                  _tag: "DeleteBranches",
                  path: checkout.path,
                  branches: [first, ...rest],
                },
              },
            ],
          }),
        );
      },
      Started: ($, { batchId }) => $.emit(ActionEvents.Started({ batchId })),
      FailedToConfirm: ($, { error }) => $.evolve({ pending: false, error }),
    },
    view: (h, model) => {
      const { git, repository, machine, checkout } = h.props;
      const tidying = branches(h.props);

      const form = {
        ...model,
        title: `Tidy branches in ${repository.label}`,
        onClose: Message.Closed(),
        onSubmit: Message.Submitted(),
      };

      if (tidying === null) {
        return ActionForm(h, {
          ...form,
          label: null,
          body: [
            h.p
              .class("wrap-anywhere")
              .children(
                `FleetFrog doesn't list the main checkout at ${clonePath(checkout)}, so deleted branches wouldn't appear in the Trash. Add that path to Repository folders on ${machineLabel(machine)} to tidy branches.`,
              ),
          ],
        });
      }

      const { candidates, kept, ignored } = tidying;
      const chosen = new Set(model.chosen);

      const defaultBranch =
        git.defaultBranch ?? checkout.github?.defaultBranch ?? "the default branch";

      const groups: ReadonlyArray<Group> = [
        {
          title: "Merged",
          description: `Their commits are in ${defaultBranch}.`,
          candidates: candidates.filter(({ standing }) => standing._tag === "Merged"),
          tone: "normal",
        },
        {
          title: "Merged pull request",
          description:
            "A pull request from each was merged, such as by squashing, and the branch hasn't changed since.",
          candidates: candidates.filter(({ standing }) => standing._tag === "MergedPullRequest"),
          tone: "normal",
        },
        {
          title: "Pushed, not merged",
          description: "Their commits are on the remote, so deleting them here loses nothing.",
          candidates: candidates.filter(({ standing }) => standing._tag === "Pushed"),
          tone: "normal",
        },
        {
          title: "Only on this machine",
          description: "Some of their commits exist nowhere else.",
          candidates: candidates.filter(({ standing }) => standing._tag === "LocalOnly"),
          tone: "warning",
        },
      ];

      const selected = candidates.filter(({ name }) => chosen.has(name));

      return ActionForm(h, {
        ...form,
        tone: "danger",
        label:
          candidates.length === 0
            ? null
            : `Delete ${plural(selected.length, "branch", "branches")}`,
        disabled: selected.length === 0,
        body: [
          h.p(
            `Deleted branches go to the Trash on ${machineLabel(machine)}, where you can restore them until you empty it. A branch with new commits since the last scan is kept, and the Activity page says which.`,
          ),
          h.div.class("max-h-[55vh] space-y-4 overflow-y-auto overscroll-contain").children(
            groups.map((group) => branchGroup(h, group, chosen)),
            kept.length > 0 &&
              h.section
                .attr("aria-labelledby", "tidy-kept")
                .class("min-w-0")
                .children(
                  h.h3
                    .attr("id", "tidy-kept")
                    .class("mb-2 font-medium")
                    .children("Can't delete yet"),
                  h.ul
                    .class("divide-y divide-line rounded-md border border-line")
                    .children(
                      kept.map(({ name, reason }) =>
                        h.li
                          .key(name)
                          .class("px-3 py-2")
                          .children(
                            h.span.class("block font-mono text-[13px] break-all").children(name),
                            h.span.class("block text-xs text-ink-muted").children(reason),
                          ),
                      ),
                    ),
                ),
          ),
          git.branches.total > git.branches.items.length &&
            h.p
              .class("text-ink-muted")
              .children(
                `${plural(git.branches.total - git.branches.items.length, "branch", "branches")} weren't listed by the agent. Tidy these, and the rest appear once they're gone.`,
              ),
          ignored.length > 0 &&
            h.p
              .class("text-ink-muted")
              .children(
                `Leaving out ${branchNames.format(ignored)}, which your `,
                h.a
                  .attr("href", AppRoute.CleanupSettings.href({}))
                  .class("text-accent-text underline-offset-2 hover:underline")
                  .children("Cleanup settings"),
                " ignore.",
              ),
        ],
      });
    },
  })
  .pipe(Component.provide(StartBatch.layer));
