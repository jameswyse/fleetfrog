import { Option, Schema } from "effect";

import { TextForm } from "./textForm.ts";

import type { TextPlace } from "./SaveText.ts";

const Draft = Schema.Struct({ text: Schema.String, form: TextForm, sha256: Schema.String });
export type Draft = typeof Draft.Type;

const json = Schema.fromJsonString(Draft);
const decode = Schema.decodeUnknownOption(json);
const encode = Schema.encodeSync(json);

const keyOf = ({ owner, item, path }: TextPlace) => `fleetfrog.draft.${owner}.${item}.${path}`;

export function readDraft(place: TextPlace) {
  try {
    return Option.getOrNull(decode(localStorage.getItem(keyOf(place))));
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Browsers that block site data throw on any use of storage.
  } catch {
    return null;
  }
}

export function keepDraft(place: TextPlace, draft: Draft) {
  try {
    localStorage.setItem(keyOf(place), encode(draft));

    return true;
    // oxlint-disable-next-line wyse/no-swallowed-errors -- The editor asks before leaving when the browser can't keep the text.
  } catch {
    return false;
  }
}

export function dropDraft(place: TextPlace) {
  try {
    localStorage.removeItem(keyOf(place));
    // oxlint-disable-next-line eslint/no-empty -- A browser that blocks site data never kept a draft.
  } catch {}
}

export function dropDraftOf(place: TextPlace, text: string) {
  if (readDraft(place)?.text === text) {
    dropDraft(place);
  }
}
