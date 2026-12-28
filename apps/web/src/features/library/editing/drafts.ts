import { Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import type { TextPlace } from "./SaveText.ts";

export const TextForm = Schema.Struct({ marked: Schema.Boolean, newline: Schema.String });

export const DraftKeys = Schema.Struct({
  draftKey: Schema.String,
  resumed: Schema.optionalKey(Schema.Struct({ key: Schema.String, value: Schema.String })),
});
export type DraftKeys = typeof DraftKeys.Type;

const Draft = Schema.Struct({
  text: Schema.String,
  form: TextForm,
  sha256: Schema.String,
  version: Schema.optionalKey(Schema.Int),
  keptAt: Schema.Int,
});
type Draft = typeof Draft.Type;

const json = Schema.fromJsonString(Draft);
const decode = Schema.decodeUnknownOption(json);
const encode = Schema.encodeSync(json);

const startOf = ({ owner, item, path }: TextPlace) =>
  `fleetfrog.draft.${JSON.stringify([owner, item, path])}.`;

export const newDraftKey = (place: TextPlace) => startOf(place) + SecureRandom.uuidV4Unsafe();

export function findDraft(place: TextPlace) {
  try {
    const start = startOf(place);

    return (
      Object.keys(localStorage)
        .filter((key) => key.startsWith(start))
        .flatMap((key) => {
          const value = localStorage.getItem(key);

          return value === null
            ? []
            : Option.toArray(decode(value)).map((draft) => ({ ...draft, entry: { key, value } }));
        })
        .toSorted((left, right) => right.keptAt - left.keptAt)[0] ?? null
    );
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Browsers that block site data throw on any use of storage.
  } catch {
    return null;
  }
}

function forgetResumed(resumed: DraftKeys["resumed"]) {
  if (resumed && localStorage.getItem(resumed.key) === resumed.value) {
    localStorage.removeItem(resumed.key);
  }
}

export function keepDraft(
  key: string,
  draft: Omit<Draft, "keptAt">,
  resumed?: DraftKeys["resumed"],
) {
  try {
    localStorage.setItem(key, encode({ ...draft, keptAt: Date.now() }));
    forgetResumed(resumed);

    return true;
    // oxlint-disable-next-line wyse/no-swallowed-errors -- The editor asks before leaving when the browser can't keep the text.
  } catch {
    return false;
  }
}

export function dropDraft({ draftKey, resumed }: DraftKeys) {
  try {
    localStorage.removeItem(draftKey);
    forgetResumed(resumed);
    // oxlint-disable-next-line eslint/no-empty -- A browser that blocks site data never kept a draft.
  } catch {}
}
