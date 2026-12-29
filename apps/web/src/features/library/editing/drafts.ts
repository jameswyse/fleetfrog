import { Option, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

import type { TextPlace } from "./SaveText.ts";

export const TextForm = Schema.Struct({ marked: Schema.Boolean, newline: Schema.String });

export const DraftEntry = Schema.Struct({ key: Schema.String, value: Schema.String });

export const DraftKeys = Schema.Struct({
  draftKey: Schema.String,
  resumed: Schema.optionalKey(DraftEntry),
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

const startOfAccount = (owner: string) =>
  `fleetfrog.draft.${JSON.stringify([owner]).slice(0, -1)},`;

const discarded = "";
export const draftWrites = new EventTarget();

export function newDraftKey(place: TextPlace, resumed?: typeof DraftEntry.Type) {
  const start = startOf(place);
  const draft = resumed?.key.slice(start.length).split(".")[0] ?? SecureRandom.uuidV4Unsafe();

  return start + draft + "." + SecureRandom.uuidV4Unsafe();
}

function entriesStartingWith(start: string) {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(start))
      .flatMap((key) => {
        const value = localStorage.getItem(key);

        return value === null ? [] : [{ key, value }];
      });
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Browsers that block site data throw on any use of storage.
  } catch {
    return [];
  }
}

export function findDraft(place: TextPlace) {
  return (
    entriesStartingWith(startOf(place))
      .flatMap((entry) => Option.toArray(decode(entry.value)).map((draft) => ({ ...draft, entry })))
      .toSorted((left, right) => right.keptAt - left.keptAt)[0] ?? null
  );
}

export const draftsOf = (owner: string) => entriesStartingWith(startOfAccount(owner));

function removeIfUnchanged(entry: typeof DraftEntry.Type | undefined) {
  if (entry && localStorage.getItem(entry.key) === entry.value) {
    localStorage.removeItem(entry.key);
  }
}

export function discardDrafts(drafts: ReadonlyArray<typeof DraftEntry.Type>) {
  try {
    for (const { key, value } of drafts) {
      if (localStorage.getItem(key) === value) {
        localStorage.setItem(key, discarded);
        removeIfUnchanged({ key, value: discarded });
      }
    }

    return true;
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Signing out stops and says the drafts are still here.
  } catch {
    return false;
  }
}

export function removedDraft({ draftKey, resumed }: DraftKeys, event: StorageEvent) {
  return (
    event.newValue === null &&
    event.oldValue !== discarded &&
    (event.key === draftKey || (event.key === resumed?.key && event.oldValue === resumed.value))
  );
}

export function matchesDraft(value: string | null, text: string) {
  return Option.exists(decode(value), (draft) => draft.text === text);
}

export function freedDraftSpace(event: StorageEvent) {
  return event.newValue === null && event.key?.startsWith("fleetfrog.draft.");
}

export function discardsDraft({ draftKey, resumed }: DraftKeys, event: StorageEvent) {
  const draft = draftKey.slice(0, draftKey.lastIndexOf(".") + 1);

  return (
    event.newValue === discarded &&
    (event.key === resumed?.key || event.key?.startsWith(draft) === true)
  );
}

export function keepDraft(
  key: string,
  draft: Omit<Draft, "keptAt">,
  resumed?: DraftKeys["resumed"],
) {
  try {
    localStorage.setItem(key, encode({ ...draft, keptAt: Date.now() }));
    removeIfUnchanged(resumed);
    draftWrites.dispatchEvent(new Event(key));

    return true;
    // oxlint-disable-next-line wyse/no-swallowed-errors -- The editor asks before leaving when the browser can't keep the text.
  } catch {
    return false;
  }
}

export function dropDraft({ draftKey, resumed }: DraftKeys) {
  try {
    localStorage.removeItem(draftKey);
    removeIfUnchanged(resumed);
    // oxlint-disable-next-line eslint/no-empty -- A browser that blocks site data never kept a draft.
  } catch {}
}
