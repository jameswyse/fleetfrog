import { Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  problemLimits,
  ProblemReport,
  ProjectProblem,
  RecordTarget,
} from "@fleetfrog/protocol/projects";

import { formLayout, oneLine, saveFailure, SaveFailure, textField } from "./recordFields.ts";
import { CountOpenProblems, ReadProblems, recordsOf } from "./recordQueries.ts";

const Field = Schema.Literals(["title", "workaround"]);

const Message = UiSchema.TaggedEnum({
  Typed: { field: Field, value: Schema.String },
  Submitted: {},
  Saved: { recordId: RecordTarget.fields.recordId },
  Failed: { failure: SaveFailure },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({
  Closed: {},
  Saved: { problemId: ProjectProblem.fields.problemId, announcement: Schema.String },
});

type Wording = Pick<ProjectProblem, "title" | "workaround">;

const wording = (title: string, workaround: string): Wording => ({
  title: title.trim(),
  workaround: workaround.trim() || null,
});

const saysTheSame = (one: Wording | null, other: Wording | null) =>
  one?.title === other?.title && one?.workaround === other?.workaround;

class SaveProblem extends Command.Service<SaveProblem>()("Projects/saveProblem", {
  args: {
    owner: Schema.String,
    report: ProblemReport,
    replacing: Schema.NullOr(ProjectProblem),
  },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OwnerClient;
      const reading = yield* Effect.context<ReadProblems>();

      return ({ owner, report, replacing }) => {
        const { projectId, problem } = report;

        const reload = ReadProblems.invalidate({ owner, projectId }).pipe(
          Effect.andThen(ReadProblems.get({ owner, projectId })),
          Effect.provide(reading),
        );

        const unchanged = Effect.filterOrFail(
          reload,
          (problems) =>
            saysTheSame(problems.find(({ problemId }) => problemId === problem) ?? null, replacing),
          () => new Conflict(),
        );

        const save = api.write(owner, (connection) =>
          connection.request((client) => client("ReportProblem", report)),
        );

        return (replacing === null ? save : Effect.andThen(unchanged, save)).pipe(
          Effect.ensuring(Effect.ignore(reload)),
          Effect.ensuring(CountOpenProblems.invalidate({ owner })),
          Effect.match({
            onSuccess: ({ recordId }) => Message.Saved({ recordId }),
            onFailure: (error) => Message.Failed({ failure: saveFailure(error) }),
          }),
        );
      };
    }),
  ).pipe(Layer.provide(ReadProblems.layer));
}

const titleField = Html.ref("Problem title", "textarea");
const workaroundField = Html.ref("Problem workaround", "textarea");

export const ProblemForm = Html.component({
  name: "ProblemForm",
  props: Schema.Struct({
    ...recordsOf,
    editing: Schema.NullOr(ProjectProblem),
    latest: Schema.NullOr(ProjectProblem),
  }),
  model: Schema.Struct({
    title: Schema.String,
    workaround: Schema.String,
    untitled: Schema.Boolean,
    attempt: Schema.NullOr(ProblemReport),
    saving: Schema.Boolean,
    failure: Schema.NullOr(SaveFailure),
  }),
  message: Message,
  events: Events,
})
  .make({
    init: ({ props: { editing } }) => ({
      title: editing?.title ?? "",
      workaround: editing?.workaround ?? "",
      untitled: false,
      attempt: null,
      saving: false,
      failure: null,
    }),
    update: {
      Typed: ($, { field, value }) =>
        $.evolve({
          [field]: field === "title" ? oneLine(value) : value,
          untitled: false,
          attempt: null,
        }),
      Submitted: ($) => {
        const { owner, projectId, latest } = $.props;
        const { attempt, saving } = $.model;
        const { title, workaround } = wording($.model.title, $.model.workaround);

        if (saving) {
          return $.model;
        }

        if (title === "") {
          return $.evolve({ untitled: true }).run(
            HtmlCommand.focus(titleField, () => Component.noop),
          );
        }

        if (saysTheSame({ title, workaround }, latest)) {
          return $.emit(Events.Closed());
        }

        const report = attempt ?? {
          projectId,
          commandId: SecureRandom.uuidV4Unsafe(),
          title,
          ...(workaround !== null && { workaround }),
          ...(latest !== null && { problem: latest.problemId }),
        };

        return $.evolve({
          attempt: latest === null ? report : null,
          saving: true,
          failure: null,
        }).run(SaveProblem.make({ owner, report, replacing: latest }));
      },
      Saved: ($, { recordId }) =>
        $.emit(
          Events.Saved({
            problemId: $.props.latest?.problemId ?? recordId,
            announcement: $.props.latest === null ? "Problem added." : "Problem saved.",
          }),
        ),
      Failed: ($, { failure }) =>
        $.evolve({
          failure,
          saving: false,
          attempt: failure === "Unavailable" ? $.model.attempt : null,
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, { title, workaround, untitled, saving, failure }) => {
      const { editing, latest } = h.props;

      const outcome =
        latest === null
          ? {
              happened: "This problem was deleted while you were editing.",
              says: [],
              saving: "Saving adds it again.",
            }
          : {
              happened: "This problem changed while you were editing. It now says:",
              says: [latest.title, latest.workaround ?? "No workaround."],
              saving: "Saving replaces it with yours.",
            };

      const changed =
        editing !== null &&
        !saving &&
        !saysTheSame(latest, editing) &&
        !saysTheSame(latest, wording(title, workaround))
          ? outcome
          : null;

      return Dialog(h, {
        key: "problem",
        title: editing === null ? "Add problem" : "Edit problem",
        open: true,
        onClose: Message.Closed(),
        dismissible: !saving,
        returnFocus: !saving,
        content: [
          formLayout(h, {
            saveLabel: editing === null ? "Add problem" : "Save",
            saving,
            submitted: Message.Submitted(),
            cancelled: Message.Closed(),
            fields: [
              textField(h, {
                name: "title",
                label: "Describe the problem",
                placeholder: "The print script fails on an empty spool",
                value: title,
                limit: problemLimits.title,
                autofocus: true,
                saving,
                error: untitled ? "Say what goes wrong." : null,
                ref: titleField,
                onInput: (value) => Message.Typed({ field: "title", value }),
                submitted: Message.Submitted(),
                enterSubmits: true,
              }),
              textField(h, {
                name: "workaround",
                label: "Workaround (optional)",
                placeholder: "Load the spool first, then run it again.",
                value: workaround,
                limit: problemLimits.workaround,
                autofocus: false,
                saving,
                error: null,
                ref: workaroundField,
                onInput: (value) => Message.Typed({ field: "workaround", value }),
                submitted: Message.Submitted(),
                enterSubmits: false,
              }),
            ],
            changed,
            failure,
          }),
        ],
      });
    },
  })
  .pipe(Component.provide(SaveProblem.layer));
