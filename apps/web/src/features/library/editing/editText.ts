import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command, UiSchema } from "effect/ui";

import { dropDraft, findDraft, keepDraft, newDraftKey } from "./drafts.ts";
import { readWholeText, TextNotEditable } from "./readWholeText.ts";
import { describeTextRefusal, SaveText, TextPlace } from "./SaveText.ts";
import { readForm, TextForm, writeForm } from "./textForm.ts";

export const Base = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  form: TextForm,
  sha256: Schema.String,
  draftKey: Schema.String,
});

export const Opening = UiSchema.TaggedEnum({
  Opened: { base: Base, text: Schema.String, kept: Schema.Boolean },
  Closed: {},
  Unopened: { message: Schema.String },
});

export class OpenText extends Command.Service<OpenText>()("Library/openText", {
  args: {
    place: TextPlace,
    latest: Schema.NullOr(
      Schema.Struct({ address: Schema.String, size: Schema.Int, sha256: Schema.String }),
    ),
    leaving: Schema.NullOr(Schema.String),
  },
  success: Opening,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (http) =>
        ({ place, latest, leaving }) =>
          Effect.gen(function* () {
            if (latest === null) {
              return yield* new TextNotEditable({ reason: "Gone" });
            }

            const { sha256 } = latest;

            const saved = yield* readWholeText(http, latest.address, latest.size).pipe(
              Effect.map(readForm),
              Effect.catchTag("TextNotEditable", (refusal) =>
                leaving === null && findDraft(place) !== null
                  ? Effect.succeed(null)
                  : Effect.fail(refusal),
              ),
            );

            const draftKey = newDraftKey(place);
            const found = leaving === null ? findDraft(place) : null;

            if (found !== null && found.text !== saved?.text) {
              const { key, text, form, sha256: startedFrom } = found;

              dropDraft(key);
              const kept = keepDraft(draftKey, { text, form, sha256: startedFrom });

              return Opening.Opened({
                base: {
                  text: saved !== null && startedFrom === sha256 ? saved.text : null,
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

            const finished = leaving ?? found?.key;

            if (finished !== undefined) {
              dropDraft(finished);
            }

            return Opening.Opened({
              base: { ...saved, sha256, draftKey },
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
  Refused: { message: Schema.String },
});

class NewerText extends Schema.TaggedError<NewerText, { readonly brand: unique symbol }>()(
  "NewerText",
  {},
) {}

export class SaveTyped extends Command.Service<SaveTyped>()("Library/saveTyped", {
  args: {
    place: TextPlace,
    text: Schema.String,
    base: Base,
    known: Schema.String,
  },
  success: SaveOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SaveText,
      (saveText) =>
        ({ place, text, base: { form, sha256, draftKey }, known }) =>
          Effect.gen(function* () {
            const whole = writeForm(text, form);
            const keptDraft = keepDraft(draftKey, { text, form, sha256 });

            const version = yield* saveText.save(
              place,
              Effect.fnUntraced(function* (latest) {
                if (latest.sha256 === known) {
                  return whole;
                }

                return (yield* latest.read) === whole ? null : yield* new NewerText();
              }),
              { keptDraft, whenSaved: Effect.sync(() => dropDraft(draftKey)) },
            );

            return SaveOutcome.Saved({ version });
          }).pipe(
            Effect.catchTag("NewerText", () => Effect.succeed(SaveOutcome.Overtaken())),
            Effect.catch((refusal) =>
              Effect.succeed(SaveOutcome.Refused({ message: describeTextRefusal(refusal) })),
            ),
          ),
    ),
  );
}
