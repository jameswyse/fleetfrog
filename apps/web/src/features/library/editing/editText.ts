import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command, UiSchema } from "effect/ui";

import { dropDraft, dropDraftOf, keepDraft, readDraft } from "./drafts.ts";
import { readWholeText, TextNotEditable } from "./readWholeText.ts";
import { describeTextRefusal, SaveText, TextPlace } from "./SaveText.ts";
import { readForm, TextForm, writeForm } from "./textForm.ts";

export const Base = Schema.Struct({
  text: Schema.NullOr(Schema.String),
  form: TextForm,
  sha256: Schema.String,
});

export const Opening = UiSchema.TaggedEnum({
  Opened: { base: Base, text: Schema.String },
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

            const readSaved = Effect.map(
              readWholeText(http, latest.address, latest.size),
              readForm,
            );

            const draft = leaving === null ? readDraft(place) : null;

            const openSaved = ({ text, form }: ReturnType<typeof readForm>) =>
              Opening.Opened({ base: { text, form, sha256 }, text });

            if (draft === null) {
              const saved = yield* readSaved;

              if (leaving !== null) {
                dropDraftOf(place, leaving);
              }

              return openSaved(saved);
            }

            const saved = yield* readSaved.pipe(
              Effect.catchTag("TextNotEditable", () => Effect.succeed(null)),
            );

            if (saved?.text === draft.text) {
              dropDraft(place);

              return openSaved(saved);
            }

            return Opening.Opened({
              base: {
                text: saved !== null && draft.sha256 === sha256 ? saved.text : null,
                form: draft.form,
                sha256: draft.sha256,
              },
              text: draft.text,
            });
          }).pipe(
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
  args: { place: TextPlace, text: Schema.String, form: TextForm, known: Schema.String },
  success: SaveOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      SaveText,
      (saveText) =>
        ({ place, text, form, known }) =>
          Effect.gen(function* () {
            const whole = writeForm(text, form);
            keepDraft(place, { text, form, sha256: known });

            const version = yield* saveText.save(
              place,
              Effect.fnUntraced(function* (latest) {
                if (latest.sha256 === known) {
                  return whole;
                }

                return (yield* latest.read) === whole ? null : yield* new NewerText();
              }),
            );

            dropDraftOf(place, text);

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
