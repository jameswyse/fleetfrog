import { Effect, Option, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command, UiSchema } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { libraryFileAddress } from "@fleetfrog/protocol/library/libraryItem";

import { chosenText, combine, MergeFailed, Review } from "./draftMerge.ts";
import { DraftKeys, dropDraft, keepDraft, newDraftKey, stillKept, TextForm } from "./drafts.ts";
import { matchingDraft } from "./KeptDraft.ts";
import { readWholeText, TextNotEditable } from "./readWholeText.ts";
import { describeTextRefusal, SaveText, TextPlace } from "./SaveText.ts";
import { readForm, writeForm } from "./textForm.ts";

export const Base = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  form: TextForm,
  sha256: Schema.String,
  ...DraftKeys.fields,
  version: Schema.optionalKey(Schema.Int),
});

export const Opening = UiSchema.TaggedEnum({
  Opened: { base: Base, text: Schema.String, kept: Schema.Boolean },
  Closed: {},
  Unopened: { message: Schema.String },
});

const startingText = Effect.fnUntraced(
  function* (
    api: OwnerClient["Service"],
    http: HttpClient.HttpClient,
    { owner, item, path, fileId }: TextPlace,
    version: number,
    sha256: string,
  ) {
    const { shown } = yield* api.request(owner, (client) =>
      client("LibraryItem", { item, version }),
    );

    const file = shown.files.find((entry) => (fileId ? entry.id === fileId : entry.path === path));

    if (!file || file.sha256 !== sha256) {
      return null;
    }

    const source = yield* readWholeText(
      http,
      libraryFileAddress(item, version, file.path),
      file.size,
    );

    return readForm(source).text;
  },
  Effect.option,
  Effect.map(Option.getOrNull),
);

export class OpenText extends Command.Service<OpenText>()("Library/openText", {
  args: {
    place: TextPlace,
    latest: Schema.NullOr(
      Schema.Struct({
        address: Schema.String,
        size: Schema.Int,
        sha256: Schema.String,
        version: Schema.Int,
      }),
    ),
    leaving: Schema.NullOr(DraftKeys),
  },
  success: Opening,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.all([OwnerClient, HttpClient.HttpClient]),
      ([api, http]) =>
        ({ place, latest, leaving }) =>
          Effect.gen(function* () {
            if (latest === null) {
              return yield* new TextNotEditable({ reason: "Gone" });
            }

            const { sha256 } = latest;
            const found = leaving === null ? yield* matchingDraft(api, place, sha256) : null;

            const saved = yield* readWholeText(http, latest.address, latest.size).pipe(
              Effect.map(readForm),
              Effect.catchTag("TextNotEditable", (refusal) =>
                found !== null ? Effect.succeed(null) : Effect.fail(refusal),
              ),
            );

            const draftKey = newDraftKey(place, found?.entry);

            if (found !== null && found.text !== saved?.text) {
              const { entry, text, form, sha256: startedFrom, version } = found;

              const original =
                startedFrom === sha256
                  ? (saved?.text ?? null)
                  : version === undefined
                    ? null
                    : yield* startingText(api, http, place, version, startedFrom);

              if (!stillKept(entry)) {
                return Opening.Closed();
              }

              const kept = keepDraft(draftKey, found, entry);

              return Opening.Opened({
                base: {
                  text: original,
                  ...(!kept && { resumed: entry }),
                  ...(version && { version }),
                  form,
                  sha256: startedFrom,
                  draftKey,
                },
                text,
                kept,
              });
            }

            if (saved === null) {
              return yield* new TextNotEditable({ reason: "NotText" });
            }

            if (leaving) {
              dropDraft(leaving);
            } else if (found) {
              dropDraft({ draftKey, resumed: found.entry }, found.text);
            }

            return Opening.Opened({
              base: { ...saved, sha256, version: latest.version, draftKey },
              text: saved.text,
              kept: true,
            });
          }).pipe(
            Effect.catchTag("TextNotEditable", (refusal) => {
              if (leaving === null) {
                return Effect.fail(refusal);
              }

              dropDraft(leaving);

              return Effect.succeed(Opening.Closed());
            }),
            Effect.catch((refusal) =>
              Effect.succeed(Opening.Unopened({ message: describeTextRefusal(refusal) })),
            ),
          ),
    ),
  );
}

export const SaveOutcome = UiSchema.TaggedEnum({
  Saved: { version: Schema.Int },
  Overtaken: {},
  CannotMerge: { sha256: Schema.String },
  Review: { review: Review },
  Refused: { message: Schema.String },
});

class NewerText extends Schema.TaggedError<NewerText, { readonly brand: unique symbol }>()(
  "NewerText",
  { cause: Schema.optionalKey(Schema.Defect()) },
) {}

class NeedsReview extends Schema.TaggedError<NeedsReview, { readonly brand: unique symbol }>()(
  "NeedsReview",
  { review: Review },
) {}

export class SaveTyped extends Command.Service<SaveTyped>()("Library/saveTyped", {
  args: {
    place: TextPlace,
    text: Schema.String,
    base: Base,
    known: Schema.String,
    separate: Schema.Boolean,
    review: Schema.NullOr(Review),
  },
  success: SaveOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SaveText,
      (saveText) =>
        ({ place, text, base, known, separate, review }) =>
          Effect.gen(function* () {
            const { form, sha256, draftKey } = base;
            const whole = writeForm(text, form);

            const keptDraft = keepDraft(
              draftKey,
              {
                text,
                form,
                sha256,
                ...(base.version && { version: base.version }),
              },
              base.resumed,
            );

            const version = yield* saveText.save(
              place,
              Effect.fnUntraced(function* (latest) {
                if (latest.sha256 !== known) {
                  if (review || separate) {
                    return yield* new NewerText();
                  }

                  const newest = yield* latest.read.pipe(
                    Effect.mapError((cause) => new NewerText({ cause })),
                  );

                  return newest === whole ? null : yield* new NewerText();
                }

                if (review) {
                  const resolved = chosenText(review);

                  return resolved ?? (yield* new NeedsReview({ review }));
                }

                if (latest.sha256 === sha256 || separate) {
                  return whole;
                }

                const saved = yield* latest.read.pipe(
                  Effect.mapError((cause) => new MergeFailed({ cause })),
                );

                if (saved === whole) {
                  return null;
                }

                const parts =
                  base.text === null
                    ? [{ line: 1, original: "", draft: whole, latest: saved }]
                    : yield* combine({ base: base.text, draft: text, latest: saved });

                const merged = {
                  version: latest.version,
                  position: 0,
                  sha256: latest.sha256,
                  parts,
                  choices: parts.map(() => null),
                };

                const resolved = chosenText(merged) ?? (yield* new NeedsReview({ review: merged }));

                return resolved === saved ? null : resolved;
              }),
              { keptDraft, whenSaved: Effect.sync(() => dropDraft(base, text)) },
            );

            return SaveOutcome.Saved({ version });
          }).pipe(
            Effect.catchTags({
              NewerText: () => Effect.succeed(SaveOutcome.Overtaken()),
              NeedsReview: (conflict) =>
                Effect.succeed(SaveOutcome.Review({ review: conflict.review })),
              MergeFailed: () => Effect.succeed(SaveOutcome.CannotMerge({ sha256: known })),
            }),
            Effect.catch((refusal) =>
              Effect.succeed(SaveOutcome.Refused({ message: describeTextRefusal(refusal) })),
            ),
          ),
    ),
  );
}
