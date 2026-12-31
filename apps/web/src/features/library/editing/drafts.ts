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

const startOf = ({ owner, item, path, fileId }: TextPlace) =>
  `fleetfrog.draft.${JSON.stringify([owner, item, fileId ? { fileId } : path])}.`;

export const needsFileCheck = (place: TextPlace, entry: typeof DraftEntry.Type) =>
  place.fileId !== undefined &&
  place.fileId !== place.item &&
  !entry.key.startsWith(startOf(place));

const startsOf = (place: TextPlace) => {
  const { owner, item, path } = place;

  return place.fileId ? [startOf(place), startOf({ owner, item, path })] : [startOf(place)];
};

const startOfAccount = (owner: string) =>
  `fleetfrog.draft.${JSON.stringify([owner]).slice(0, -1)},`;

const discarded = "";
const saved = "saved";

export const draftEditors = new Map<
  string,
  {
    unkept: () => string | undefined;
    written: (entry: typeof DraftEntry.Type | undefined) => void;
    finished: () => void;
    discarded: (entries: ReadonlyArray<typeof DraftEntry.Type>) => void;
  }
>();

export function newDraftKey(place: TextPlace, resumed?: typeof DraftEntry.Type) {
  const start = startOf(place);
  const prefix = resumed && startsOf(place).find((part) => resumed.key.startsWith(part));

  const draft =
    (prefix ? resumed.key.slice(prefix.length).split(".")[0] : undefined) ??
    SecureRandom.uuidV4Unsafe();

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
    startsOf(place)
      .flatMap(entriesStartingWith)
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

export const revisions = (draftKey: string) => entriesStartingWith(draftKey + ":");

function finish(entries: ReadonlyArray<typeof DraftEntry.Type>, marker: string) {
  try {
    for (const { key, value } of entries) {
      if (localStorage.getItem(key) === value) {
        localStorage.setItem(key, marker);
        removeIfUnchanged({ key, value: marker });
      }
    }

    return true;
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Signing out stops and says the drafts are still here.
  } catch {
    return false;
  }
}

export function unkeptEdits(owner: string) {
  const edits = [];

  for (const [key, editor] of draftEditors) {
    if (key.startsWith(startOfAccount(owner))) {
      const value = editor.unkept();

      if (value !== undefined) {
        edits.push({ key, value });
      }
    }
  }

  return edits;
}

export function discardDrafts(owner: string, drafts: ReadonlyArray<typeof DraftEntry.Type>) {
  if (!finish(drafts, discarded)) {
    return false;
  }

  for (const [key, editor] of draftEditors) {
    if (key.startsWith(startOfAccount(owner))) {
      editor.discarded(drafts);
    }
  }

  return true;
}

export function removedDraft(entry: DraftKeys["resumed"], event: StorageEvent) {
  return event.newValue === null && event.key === entry?.key && event.oldValue === entry.value;
}

export function draftText(value: string | null | undefined) {
  return Option.getOrNull(decode(value))?.text;
}

export function freedDraftSpace(event: StorageEvent) {
  return event.newValue === null && event.key?.startsWith("fleetfrog.draft.");
}

const draftPrefix = (draftKey: string) => draftKey.slice(0, draftKey.lastIndexOf(".") + 1);

export const matchingDraftKeys = (draftKey: string, text: string) =>
  entriesStartingWith(draftPrefix(draftKey))
    .filter(({ value }) => draftText(value) === text)
    .map(({ key }) => key);

export function finishesDraft({ draftKey, resumed }: DraftKeys, event: StorageEvent, text: string) {
  return (
    (event.newValue === discarded ||
      (event.newValue === saved && draftText(event.oldValue) === text)) &&
    (event.key === resumed?.key || event.key?.startsWith(draftPrefix(draftKey)) === true)
  );
}

export function keepDraft(
  key: string,
  draft: Omit<Draft, "keptAt">,
  resumed?: DraftKeys["resumed"],
) {
  let written: typeof DraftEntry.Type | undefined;

  try {
    const previous = revisions(key);
    const latest = previous[0];

    if (latest && draftText(latest.value) === draft.text) {
      written = latest;
    } else {
      const revision = {
        key: key + ":" + SecureRandom.uuidV4Unsafe(),
        value: encode({ ...draft, keptAt: Date.now() }),
      };

      localStorage.setItem(revision.key, revision.value);
      written = revision;

      for (const entry of previous) {
        removeIfUnchanged(entry);
      }
    }

    removeIfUnchanged(resumed);

    return true;
    // oxlint-disable-next-line wyse/no-swallowed-errors -- The editor asks before leaving when the browser can't keep the text.
  } catch {
    return false;
  } finally {
    draftEditors.get(key)?.written(written);
  }
}

export function dropDraft({ draftKey, resumed }: DraftKeys, savedText?: string) {
  draftEditors.get(draftKey)?.finished();

  try {
    const entries = revisions(draftKey);

    if (resumed) {
      entries.push(resumed);
    }

    if (savedText !== undefined) {
      finish(
        entries.filter(({ value }) => draftText(value) === savedText),
        saved,
      );
    }

    for (const entry of entries) {
      removeIfUnchanged(entry);
    }
    // oxlint-disable-next-line eslint/no-empty -- A browser that blocks site data never kept a draft.
  } catch {}
}

export function folderDraft(
  owner: string,
  item: string,
  files: readonly { path: string; id?: string | null }[],
) {
  const prefix = `fleetfrog.draft.${JSON.stringify([owner, item]).slice(0, -1)},`;
  const entries = entriesStartingWith(prefix).filter(({ value }) => Option.isSome(decode(value)));

  if (!entries.length) {
    return undefined;
  }

  return files.find(({ path, id }) =>
    startsOf({ owner, item, path, ...(id && { fileId: id }) }).some((start) =>
      entries.some(({ key }) => key.startsWith(start)),
    ),
  )?.path;
}
