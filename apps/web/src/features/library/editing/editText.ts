import { Effect, Schema } from "effect";
import { HttpClient } from "effect/http";
import { Command, UiSchema } from "effect/ui";

import { dropDraft, keepDraft, readDraft } from "./drafts.ts";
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
    fresh: Schema.Boolean,
  },
  success: Opening,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      HttpClient.HttpClient,
      (http) =>
        ({ place, latest, fresh }) =>
          Effect.gen(function* () {
            if (latest === null) {
              return yield* new TextNotEditable({ reason: "Gone" });
            }

            const { sha256 } = latest;
            const whole = yield* readWholeText(http, latest.address, latest.size);
            const { text, form } = readForm(whole);
            const draft = fresh ? null : readDraft(place);

            if (draft === null || draft.text === text) {
              dropDraft(place);

              return Opening.Opened({ base: { text, form, sha256 }, text });
            }

            return Opening.Opened({
              base: {
                text: draft.sha256 === sha256 ? text : null,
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

            dropDraft(place);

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
