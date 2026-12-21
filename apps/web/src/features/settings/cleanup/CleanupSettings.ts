import { Effect, Equal, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { X } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Icon } from "#/ui/Icon.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";

import { listEntry } from "../listEntry.ts";
import { currentSnapshot, settingsFleet, waitingForHub } from "../settingsFleet.ts";
import { SettingsRow, SettingsSection } from "../SettingsSection.ts";
import { afterReport, latest } from "../submittedValues.ts";
import { save, SaveState, SaveStatus } from "../useAutoSave.ts";

const whitespace = /\s/;

function additionProblem(name: string, branches: ReadonlyArray<string>) {
  if (name === "") {
    return "Enter a branch name to add.";
  }

  if (whitespace.test(name)) {
    return "Branch names can't contain spaces.";
  }

  return branches.includes(name) ? `${name} is already in the list.` : null;
}

const input = Html.ref("new-ignored-branch", "input");
const Branches = Schema.Array(Schema.String);

export const BranchMessage = UiSchema.TaggedEnum({
  ChangedDraft: { value: Schema.String },
  SubmittedBranch: {},
  RemovedBranch: { branch: Schema.String },
  ReceivedBranches: { unchanged: Schema.Boolean },
  FinishedSaving: { state: SaveState },
});

class SaveBranches extends Command.Service<SaveBranches>()("web/SaveBranches", {
  args: { ignoredBranches: Branches },
  success: BranchMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ ignoredBranches }) =>
          save(
            hub.request((client) => client.UpdateCleanup({ cleanup: { ignoredBranches } })),
          ).pipe(
            Effect.uninterruptible,
            Effect.map((state) => BranchMessage.FinishedSaving({ state })),
          ),
    ),
  );
}

export const IgnoredBranches = Html.component({
  name: "IgnoredBranches",
  props: Schema.Struct({ receivedAt: Schema.DateTimeUtc, saved: Branches }),
  model: Schema.Struct({
    draft: Schema.String,
    problem: Schema.NullOr(Schema.String),
    submitted: Schema.Array(Branches),
    state: SaveState,
  }),
  message: BranchMessage,
  restore: false,
})
  .make({
    init: () => ({ draft: "", problem: null, submitted: [], state: SaveState.Idle() }),
    onPropsChange: (props, previous) =>
      BranchMessage.ReceivedBranches({ unchanged: Equal.equals(props.saved, previous.saved) }),
    update: {
      ChangedDraft: ($, { value }) => $.evolve({ draft: value, problem: null }),
      ReceivedBranches: ($, report) =>
        $.evolve({
          submitted: afterReport($.model.submitted, $.props.saved, {
            unchanged: report.unchanged,
            pending: $.model.state._tag === "Saving" ? 1 : 0,
          }),
        }),
      SubmittedBranch: ($) => {
        if ($.model.state._tag === "Saving") {
          return $.model;
        }

        const name = $.model.draft.trim();
        const branches = latest($.model.submitted, $.props.saved);
        const problem = additionProblem(name, branches);

        if (problem !== null) {
          return $.evolve({ problem }).run(HtmlCommand.focus(input, () => Component.noop));
        }

        const pending = [...branches, name];

        return $.evolve({
          submitted: [...$.model.submitted, pending],
          draft: "",
          problem: null,
          state: SaveState.Saving(),
        }).run(SaveBranches.make({ ignoredBranches: pending }));
      },
      RemovedBranch: ($, { branch }) => {
        if ($.model.state._tag === "Saving") {
          return $.model;
        }

        const pending = latest($.model.submitted, $.props.saved).filter(
          (other) => other !== branch,
        );

        return $.evolve({
          submitted: [...$.model.submitted, pending],
          state: SaveState.Saving(),
          problem: null,
        })
          .run(SaveBranches.make({ ignoredBranches: pending }))
          .run(HtmlCommand.focus(input, () => Component.noop));
      },
      FinishedSaving: ($, { state }) =>
        $.evolve({
          state,
          submitted: state._tag === "Failed" ? $.model.submitted.slice(0, -1) : $.model.submitted,
        }),
    },
    view: (h, model) => {
      const branches = latest(model.submitted, h.props.saved);
      const saving = model.state._tag === "Saving";

      return SettingsSection(h, {
        title: "Branches on every machine",
        status: SaveStatus(h, model),
        children: [
          SettingsRow(h, {
            title: "Ignored branches",
            description:
              "Tidy branches never lists these, so they can't be deleted by mistake. Names must match exactly.",
            children: [
              h.div.class("rounded-lg border border-line").children(
                branches.length === 0
                  ? h.p
                      .class("px-3 py-2.5 text-sm text-ink-muted")
                      .children("No ignored branches, so Tidy branches lists every branch.")
                  : h.ul.class("flex flex-wrap gap-1.5 px-3 py-2.5").children(
                      branches.map((branch) =>
                        h.li
                          .key(branch)
                          .class(
                            "inline-flex items-center gap-0.5 rounded-md border border-line bg-canvas ps-2",
                          )
                          .children(
                            h.span.class("font-mono text-[13px] break-all").children(branch),
                            h.button
                              .attrs({
                                type: "button",
                                "aria-label": "Stop ignoring " + branch,
                                title: "Remove",
                              })
                              .disabled(saving)
                              .on("click", BranchMessage.RemovedBranch({ branch }))
                              .class(
                                "grid size-7 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-danger",
                              )
                              .children(Icon(h, X, "size-3.5")),
                          ),
                      ),
                    ),
                listEntry(h, {
                  ...model,
                  saving,
                  id: "new-ignored-branch",
                  input: h.input.ref(input),
                  label: "Branch to ignore",
                  placeholder: "Add a branch, such as release",
                  onInput: (value) => BranchMessage.ChangedDraft({ value }),
                  onSubmit: BranchMessage.SubmittedBranch(),
                }),
              ),
            ],
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveBranches.layer));

export const CleanupSettings = Html.component({
  name: "CleanupSettings",
  props: Schema.Struct({ route: AppRoute.subset(["CleanupSettings"]) }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { fleet: settingsFleet },
}).make({
  init: () => null,
  update: () => null,
  view: (h) => {
    const snapshot = currentSnapshot(h.queries.fleet);

    return SidebarPage(h, {
      title: "Cleanup",
      content: [
        snapshot === null
          ? waitingForHub(h)
          : IgnoredBranches(h, {
              key: "branches",
              props: {
                receivedAt: snapshot.receivedAt,
                saved: snapshot.fleet.cleanup.ignoredBranches,
              },
            }),
      ],
    });
  },
});
