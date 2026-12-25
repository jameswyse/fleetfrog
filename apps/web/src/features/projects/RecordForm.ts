import { Array as Arr, Effect, Layer, Predicate, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { loadedValue } from "#/rpc/keepLoaded.ts";
import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Select } from "#/ui/Select.ts";
import { MessagePlace, ProjectId } from "@fleetfrog/protocol/domain/history";
import {
  ProjectRecord,
  DashboardRecordInput,
  recordLimits,
  RecordTarget,
} from "@fleetfrog/protocol/projects";

import { versionLabel } from "../library/libraryLabels.ts";
import { newestFirst } from "../library/libraryListing.ts";
import { ListItems, ReadItem } from "../library/libraryQueries.ts";
import { noText } from "../sessions/sessionList.ts";
import { formLayout, oneLine, saveFailure, SaveFailure, textField } from "./recordFields.ts";
import { ReadRecords, recordsOf } from "./recordQueries.ts";

import type { LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";

const Kind = ProjectRecord.fields.kind;
type Kind = typeof Kind.Type;

const { library: Library } = ProjectRecord.fields;

const Message = UiSchema.TaggedEnum({
  ChoseKind: { kind: Kind },
  TypedTitle: { title: Schema.String },
  TypedExplanation: { explanation: Schema.String },
  ChoseItem: { library: Library },
  Submitted: {},
  Saved: { recordId: RecordTarget.fields.recordId },
  Failed: { failure: SaveFailure },
  Closed: {},
});

const Events = UiSchema.TaggedEnum({
  Closed: {},
  Confirmed: { recordId: RecordTarget.fields.recordId },
  Saved: { recordId: RecordTarget.fields.recordId, announcement: Schema.String },
});

class SaveRecord extends Command.Service<SaveRecord>()("Projects/saveRecord", {
  args: { owner: Schema.String, record: DashboardRecordInput },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OwnerClient;
      const reading = yield* Effect.context<ReadRecords>();

      return ({ owner, record }) => {
        const reload = ReadRecords.invalidate({ owner, projectId: record.projectId }).pipe(
          Effect.andThen(ReadRecords.get({ owner, projectId: record.projectId })),
          Effect.ignore,
          Effect.provide(reading),
        );

        return api
          .write(owner, (connection) => connection.request((client) => client("Record", record)))
          .pipe(
            Effect.ensuring(reload),
            Effect.match({
              onSuccess: ({ recordId }) => Message.Saved({ recordId }),
              onFailure: (error) => Message.Failed({ failure: saveFailure(error) }),
            }),
          );
      };
    }),
  ).pipe(Layer.provide(ReadRecords.layer));
}

const names = {
  decision: { name: "Decision", noun: "decision", example: "Keep the blue lid for every kit" },
  result: { name: "Result", noun: "result", example: "Lid revision 7 fits the plug" },
} as const satisfies Record<Kind, { name: string; noun: string; example: string }>;

const titleField = Html.ref("Record title", "textarea");
const explanationField = Html.ref("Record explanation", "textarea");

const itemLabel = ({ title, version }: { readonly title: string; readonly version: number }) =>
  `${title} (${versionLabel(version)})`;

const isClaim = ({ kind, confirmedAt }: ProjectRecord) => kind === "result" && confirmedAt === null;

const optionValue = (library: LibraryVersion | null) =>
  library === null ? "" : `${library.item}/${library.version}`;

const alreadySays = (
  record: ProjectRecord | null,
  {
    title,
    explanation,
    library,
  }: Pick<ProjectRecord, "title" | "library"> & { explanation: string },
) =>
  record !== null &&
  record.title === title.trim() &&
  (record.explanation ?? "") === explanation.trim() &&
  optionValue(record.library) === optionValue(library);

export const RecordForm = Html.component({
  name: "RecordForm",
  props: Schema.Struct({
    ...recordsOf,
    editing: Schema.NullOr(ProjectRecord),
    latest: Schema.NullOr(ProjectRecord),
    message: Schema.optionalKey(MessagePlace),
  }),
  model: Schema.Struct({
    kind: Kind,
    title: Schema.String,
    explanation: Schema.String,
    library: Library,
    untitled: Schema.Boolean,
    attempt: Schema.NullOr(DashboardRecordInput),
    saving: Schema.Boolean,
    failure: Schema.NullOr(SaveFailure),
  }),
  message: Message,
  events: Events,
  queries: {
    items: {
      query: ListItems,
      args: ({ props: { owner, projectId } }) => ({
        owner,
        text: noText,
        filter: { projects: [ProjectId.make(projectId)] as const },
        sort: newestFirst,
      }),
    },
    linked: {
      query: ReadItem,
      args: ({ props: { owner }, model: { library } }) =>
        library === null ? undefined : { owner, item: library.item },
    },
  },
})
  .make({
    init: ({ props: { editing } }) => ({
      kind: editing?.kind ?? "decision",
      title: editing?.title ?? "",
      explanation: editing?.explanation ?? "",
      library: editing?.library ?? null,
      untitled: false,
      attempt: null,
      saving: false,
      failure: null,
    }),
    update: {
      ChoseKind: ($, { kind }) => $.evolve({ kind, attempt: null }),
      TypedTitle: ($, { title }) =>
        $.evolve({ title: oneLine(title), untitled: false, attempt: null }),
      TypedExplanation: ($, { explanation }) => $.evolve({ explanation, attempt: null }),
      ChoseItem: ($, { library }) => $.evolve({ library, attempt: null, failure: null }),
      Submitted: ($) => {
        const { owner, projectId, editing, latest, message } = $.props;
        const { kind, attempt, saving } = $.model;
        const title = $.model.title.trim();
        const explanation = $.model.explanation.trim();
        const library = editing === null && kind === "decision" ? null : $.model.library;

        if (saving) {
          return $.model;
        }

        if (title === "") {
          return $.evolve({ untitled: true }).run(
            HtmlCommand.focus(titleField, () => Component.noop),
          );
        }

        if (latest !== null && alreadySays(latest, $.model)) {
          return $.emit(
            isClaim(latest) ? Events.Confirmed({ recordId: latest.recordId }) : Events.Closed(),
          );
        }

        const repeated = attempt?.replaces === latest?.recordId ? attempt : null;

        const record = repeated ?? {
          projectId,
          commandId: SecureRandom.uuidV4Unsafe(),
          kind,
          title,
          ...(explanation !== "" && { explanation }),
          ...(library && { library: { item: library.item, version: library.version } }),
          ...(latest !== null && { replaces: latest.recordId }),
          ...(message && { message }),
        };

        return $.evolve({ attempt: record, saving: true, failure: null }).run(
          SaveRecord.make({ owner, record }),
        );
      },
      Saved: ($, { recordId }) => {
        const { name } = names[$.model.kind];

        return $.emit(
          Events.Saved({
            recordId,
            announcement: $.props.editing === null ? `${name} added.` : `${name} saved.`,
          }),
        );
      },
      Failed: ($, { failure }) =>
        $.evolve({
          failure,
          saving: false,
          attempt: failure === "Unavailable" ? $.model.attempt : null,
        }),
      Closed: ($) => $.emit(Events.Closed()),
    },
    view: (h, model) => {
      const { editing, latest } = h.props;
      const { kind, saving, failure } = model;
      const { noun, example } = names[kind];
      const items = loadedValue(h.queries.items);

      const newest = (items?.items ?? []).map(({ item, version, title }) => ({
        item,
        version,
        title,
      }));

      const linked = [editing?.library, latest?.library].filter(Predicate.isNotNullish);

      const offered = Arr.dedupeWith(
        [...newest, ...linked, ...(model.library ? [model.library] : [])],
        (one, other) => one.item === other.item,
      );

      const saved = loadedValue(h.queries.linked)?.versions ?? [];
      const latestVersion = offered.find(({ item }) => item === model.library?.item)?.version ?? 1;
      const hasEarlier = latestVersion > 1 || saved.length > 1;

      const relinked =
        optionValue(latest?.library ?? null) !== optionValue(editing?.library ?? null);

      const linkNow = latest?.library ? itemLabel(latest.library) : "No Library item";

      const outcome =
        latest === null
          ? {
              happened: `This ${noun} was deleted while you were editing.`,
              says: [],
              saving: "Saving adds yours as a new one.",
            }
          : {
              happened: `This ${noun} changed while you were editing. It now says:`,
              says: [latest.title, latest.explanation, relinked ? linkNow : null].filter(
                Predicate.isNotNull,
              ),
              saving: "Saving replaces it with yours.",
            };

      const changed =
        editing !== null &&
        !saving &&
        latest?.recordId !== editing.recordId &&
        !alreadySays(latest, model)
          ? outcome
          : null;

      const kinds = h.fieldset
        .key("kind")
        .class("grid grid-cols-2 gap-2")
        .children(
          h.legend.class("sr-only").children("Kind"),
          Kind.literals.map((option) =>
            h.label
              .key(option)
              .class(
                "flex min-h-10 cursor-pointer items-center justify-center rounded-md border border-line bg-surface font-medium focus-within:outline-2 has-checked:border-accent has-checked:bg-accent-soft has-checked:text-accent-text",
              )
              .children(
                h.input
                  .class("sr-only")
                  .attrs({ type: "radio", name: "kind" })
                  .checked(kind === option)
                  .disabled(saving)
                  .on("change", () => Message.ChoseKind({ kind: option })),
                names[option].name,
              ),
          ),
        );

      const itemPicker = h.label.class("block min-w-0 font-medium").children(
        "Library item (optional)",
        Select(h, {
          className: "mt-1 font-normal",
          element: h.select
            .attr("name", "library")
            .value(model.library?.item ?? "")
            .disabled(saving)
            .on("change", ({ value }) =>
              Message.ChoseItem({ library: offered.find(({ item }) => item === value) ?? null }),
            ),
          children: [
            h.option.key("none").attr("value", "").children("None"),
            ...offered.map(({ item, title }) =>
              h.option.key(item).attr("value", item).children(title),
            ),
            items?.more._tag !== "End" &&
              items !== null &&
              h.option
                .key("older")
                .attrs({ value: "older", disabled: "" })
                .children("Older items aren't listed"),
          ],
        }),
      );

      const versionPicker = (library: NonNullable<typeof Library.Type>) =>
        h.label
          .key("version")
          .class("block min-w-0 font-medium")
          .children(
            "Version",
            Select(h, {
              className: "mt-1 font-normal",
              element: h.select
                .attr("name", "version")
                .value(String(library.version))
                .disabled(saving)
                .on("change", ({ value }) =>
                  Message.ChoseItem({ library: { ...library, version: Number(value) } }),
                ),
              children: [
                !saved.some(({ version }) => version === library.version) &&
                  h.option
                    .key("chosen")
                    .attr("value", String(library.version))
                    .children(versionLabel(library.version)),
                ...saved.map(({ version, savedAt }) =>
                  h.option
                    .key(String(version))
                    .attr("value", String(version))
                    .children(
                      `${versionLabel(version)} · ${dateAndTime.format(new Date(savedAt))}`,
                    ),
                ),
              ],
            }),
          );

      const picker = h.div
        .key("library")
        .class("grid gap-4 sm:grid-cols-2")
        .children(itemPicker, model.library !== null && hasEarlier && versionPicker(model.library));

      return Dialog(h, {
        key: "record",
        title: editing === null ? "Add record" : `Edit ${noun}`,
        open: true,
        onClose: Message.Closed(),
        dismissible: !saving,
        returnFocus: !saving,
        content: [
          formLayout(h, {
            saveLabel:
              editing === null
                ? `Add ${noun}`
                : isClaim(latest ?? editing)
                  ? "Save and confirm"
                  : "Save",
            saving,
            submitted: Message.Submitted(),
            cancelled: Message.Closed(),
            fields: [
              editing === null && kinds,
              textField(h, {
                name: "title",
                label: "Title",
                placeholder: example,
                value: model.title,
                limit: recordLimits.title,
                autofocus: true,
                saving,
                error: model.untitled ? "Enter a title." : null,
                ref: titleField,
                onInput: (title) => Message.TypedTitle({ title }),
                submitted: Message.Submitted(),
                enterSubmits: true,
              }),
              textField(h, {
                name: "explanation",
                label: "Explanation (optional)",
                value: model.explanation,
                limit: recordLimits.explanation,
                autofocus: false,
                saving,
                error: null,
                ref: explanationField,
                onInput: (explanation) => Message.TypedExplanation({ explanation }),
                submitted: Message.Submitted(),
                enterSubmits: false,
              }),
              h.props.message !== undefined &&
                h.p
                  .key("message")
                  .class("text-[0.8125rem] text-ink-muted")
                  .children(
                    `The ${noun} will link to this message. Only people who can open the session can follow the link.`,
                  ),
              (kind === "result" || linked.length > 0) && offered.length > 0 && picker,
            ],
            changed,
            failure,
          }),
        ],
      });
    },
  })
  .pipe(Component.provide([SaveRecord.layer, ListItems.layer, ReadItem.layer]));
