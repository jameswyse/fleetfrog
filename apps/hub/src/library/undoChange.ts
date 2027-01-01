import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { laterArchives, laterSteps, laterVersions } from "./laterChanges.ts";
import { findRecorded, ItemState, labelOf, projectAbove, refuse } from "./libraryTree.ts";
import { flipVersion, readVersions, requireApart } from "./treeEdits.ts";
import { fieldsIn, pick, sameState } from "./writeChange.ts";

import type { LibraryTree, TreeItem } from "./libraryTree.ts";

const Moved = Schema.Struct({
  versions: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.Int, Schema.Boolean]))),
});

const State = Schema.Struct({ ...ItemState.fields, ...Moved.fields });

const Before = Schema.Struct({ ...State.fields, removed: Schema.optionalKey(Schema.String) });

const decodeSteps = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.NullOr(Schema.String),
      name: Schema.String,
      project: Schema.NullOr(Schema.String),
      before: Schema.NullOr(Before),
      after: Schema.Struct({ ...State.fields, copiedFor: Schema.optionalKey(Schema.String) }),
    }),
  ),
);
type Step = Effect.Success<ReturnType<typeof decodeSteps>>[number];

const decodeSaved = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ item: Schema.String, number: Schema.Int, isReplaced: Schema.Boolean }),
  ),
);

const decodeIds = Schema.decodeUnknownEffect(Schema.Array(Schema.Struct({ id: Schema.String })));

const bringsBack = ({ before }: Step) => before === null || before.released === true;

interface Changed {
  readonly id: string | null;
  readonly name: string;
}

const currentState = Effect.fnUntraced(function* (tree: LibraryTree, step: Step) {
  const found = step.id === null ? undefined : tree.items.get(step.id);

  if (!found || found.released) {
    return "Deleted";
  }

  const item = step.after.pageStorage === undefined ? found : yield* tree.withPageStorage(found);

  const { versions = [], ...after } = step.after;
  const fields = fieldsIn(after);

  if (item.project === null && !sameState(pick(item, fields), pick(after, fields))) {
    return "Changed";
  }

  if (versions.length > 0) {
    const states = new Map(
      (yield* readVersions(tree, item.id)).map(({ number, trashed }) => [number, trashed]),
    );

    if (versions.some(([number]) => !states.has(number))) {
      return "Deleted";
    }

    if (versions.some(([number, trashed]) => states.get(number) !== trashed)) {
      return "Changed";
    }
  }

  return "Same";
});

const refuseChanged = (
  changed: ReadonlyArray<Changed | null>,
  _tag: "ChangedSince" | "DeletedSince" = "ChangedSince",
) => {
  const entries = changed.filter((entry) => entry !== null);

  return Array.isReadonlyArrayNonEmpty(entries) ? refuse({ _tag, entries }) : Effect.void;
};

const trashAgain = (
  tree: LibraryTree,
  item: TreeItem,
  created: ReadonlySet<string | null>,
  leftOutOf: string | null = null,
) => {
  const kept = tree.chainFrom(item.parent).find(({ id }) => !created.has(id));
  tree.change(item, { trashed: true, parent: kept?.id ?? null, leftOutOf });
};

const reverse = Effect.fnUntraced(function* (
  tree: LibraryTree,
  item: TreeItem,
  step: Step,
  created: ReadonlySet<string | null>,
) {
  const { versions = [], removed: _, ...before } = step.before ?? {};

  if (bringsBack(step)) {
    if (!item.isFolder) {
      trashAgain(tree, item, created, step.before?.leftOutOf);
    }

    return;
  }

  if (Object.keys(before).length > 0) {
    tree.change(item, before);
  }

  const restoredFirst = versions.toSorted(([, a], [, b]) => Number(a) - Number(b));

  for (const [version, trashed] of restoredFirst) {
    const shown = tree.items.get(item.id) ?? item;

    yield* shown.isFolder && trashed && shown.version === version
      ? refuseChanged([{ id: item.id, name: labelOf(item) }])
      : flipVersion(tree, shown, { version, trashed }).pipe(
          Effect.catchTag("LibraryRefused", () =>
            refuseChanged([{ id: item.id, name: labelOf(item) }]),
          ),
        );
  }
});

const describeChanged = (tree: LibraryTree, id: string): Changed => {
  const item = tree.originals.get(id) ?? tree.items.get(id);

  return { id, name: item ? labelOf(item) : "" };
};

const placeOf = (tree: LibraryTree, id: string) => {
  const item = tree.items.get(id);
  const isGoneFile = item && !item.isFolder && (item.trashed || item.released);
  const folder = item?.parent ?? (isGoneFile ? item.lastFolder : null);

  return {
    project: item?.project ?? projectAbove(tree, folder),
    hidden: tree.stateOf(id) === "Trashed",
  };
};
type Places = ReadonlyMap<string, ReturnType<typeof placeOf>>;

const readPlaces = Effect.fnUntraced(function* (tree: LibraryTree, ids: readonly string[]) {
  const within = (id: string): readonly string[] => [
    id,
    ...tree.children(id).flatMap((child) => (child.isFolder ? within(child.id) : [])),
  ];

  const folders = Array.dedupe(ids.flatMap(within));
  yield* tree.loadInside(folders);
  const inside = folders.flatMap((id) => tree.children(id).map((child) => child.id));

  return new Map(
    [...ids, ...inside].flatMap((id) =>
      tree.items.has(id) ? [[id, placeOf(tree, id)] as const] : [],
    ),
  );
});

const sequenceOf = (sql: SqlClient.SqlClient, change: string) =>
  sql`(select sequence from library_changes where id=${change})`;

const findTouched = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  named: readonly string[],
  places: Places,
) {
  const sql = yield* SqlClient.SqlClient;

  const affected = [...places].flatMap(([id, before]) => {
    const { project, hidden } = placeOf(tree, id);

    return project !== before.project || (hidden && !before.hidden) ? id : [];
  });

  const sequence = sequenceOf(sql, change);

  const touched = yield* sql`${laterSteps(
    sql,
    sequence,
    sql`select unnest(${[...named, ...affected]}::uuid[])
      union select item_id from library_versions where change_id=${change}`,
  )}
    union ${laterVersions(sql, sequence, sql`select unnest(${affected}::uuid[])`)}`.pipe(
    Effect.flatMap(decodeIds),
  );

  return touched.map(({ id }) => describeChanged(tree, id));
});

const refuseOtherProjects = (tree: LibraryTree, places: Places, ids: readonly string[]) => {
  const leaving = new Set(
    ids.filter((id) => {
      const before = places.get(id);
      const { project } = placeOf(tree, id);

      return before && project !== null && project !== before.project;
    }),
  );

  const entries = [...leaving].flatMap((id) => {
    const item = tree.items.get(id);

    if (!item) {
      return [];
    }

    const above = tree.chainFrom(item.parent ?? item.lastFolder);
    const staysPut = (tree.originals.get(id) ?? item).parent === item.parent;

    if (staysPut && above.some((folder) => leaving.has(folder.id))) {
      return [];
    }

    const top = above.findIndex((folder) => folder.project !== null);
    const isThere = !above.some((folder) => tree.originals.has(folder.id));
    const isOpen = item.parent !== null && tree.stateOf(item.parent) === "Current";
    const path = above.slice(isThere && isOpen ? 0 : top);
    const [folder] = path;
    const holder = above[top];

    return folder && holder
      ? {
          id,
          name: describeChanged(tree, id).name,
          project: labelOf(holder),
          to: { folder: folder.id, path: path.map(labelOf).toReversed() },
        }
      : [];
  });

  return Array.isReadonlyArrayNonEmpty(entries)
    ? refuse({ _tag: "InAnotherProject", entries })
    : refuseChanged([...leaving].map((id) => describeChanged(tree, id)));
};

const findMisplaced = (tree: LibraryTree, steps: readonly Step[]) =>
  steps.flatMap((step) => {
    const id = step.before?.removed ?? step.id;

    return id !== null && !bringsBack(step) && projectAbove(tree, id) !== step.project
      ? describeChanged(tree, id)
      : [];
  });

const remakeFolders = Effect.fnUntraced(function* (tree: LibraryTree, steps: readonly Step[]) {
  for (const { before } of steps.toReversed()) {
    const { removed: id, versions: _, parent = null, name = null, ...state } = before ?? {};

    if (id !== undefined) {
      yield* tree.items.has(id)
        ? refuseChanged([{ id, name: name ?? "" }])
        : Effect.sync(() => tree.create({ ...state, id, isFolder: true, parent, name }));
    }
  }
});

function shownBefore(versions: Effect.Success<ReturnType<typeof readVersions>>, number: number) {
  const earlier = versions.filter((version) => version.number < number);
  const shown = earlier.findIndex(({ trashed }) => !trashed);

  return earlier[shown]?.number === number - 1 - shown ? earlier[shown] : undefined;
}

const reverseSaves = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  steps: readonly Step[],
) {
  const sql = yield* SqlClient.SqlClient;

  const isStep = (id: string, matches: (step: Step) => boolean) =>
    steps.some((step) => step.id === id && matches(step));

  const saved = yield* sql`select own.item_id as item,own.number,exists (
      ${laterVersions(sql, sequenceOf(sql, change), sql`own.item_id`)}) as "isReplaced"
    from library_versions own
    where own.change_id=${change} and own.path is not null`.pipe(Effect.flatMap(decodeSaved));

  yield* tree.load(saved.map(({ item }) => item));

  return yield* Effect.forEach(saved, ({ item: id, number, isReplaced }) =>
    Effect.gen(function* () {
      const item = tree.items.get(id);

      if (!item || isReplaced) {
        return { id, name: item ? labelOf(item) : "" };
      }

      if (isStep(id, bringsBack)) {
        return null;
      }

      const earlier = shownBefore(yield* readVersions(tree, id), number);

      if (!earlier || isStep(id, ({ after }) => after.versions !== undefined)) {
        return { id, name: labelOf(item) };
      }

      const copiedFor = steps.find((step) => step.id === id && step.after.copiedFor)?.after
        .copiedFor;

      tree.addVersion(item, { from: "Version", version: earlier.id, copiedFor });

      return null;
    }),
  );
});

const hasLostReference = Effect.fnUntraced(function* (tree: LibraryTree, item: TreeItem) {
  if (item.opensTo !== null && !(yield* tree.find(item.opensTo))) {
    return true;
  }

  const seen = new Set([item.id]);
  let next = item.archive?.replacement ?? null;

  while (next !== null) {
    const replacement = yield* tree.find(next);

    if (!replacement || seen.has(replacement.id)) {
      return true;
    }

    seen.add(replacement.id);
    next = replacement.archive?.replacement ?? null;
  }

  return false;
});

const isHiddenSince = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  folder: string,
) {
  const state = tree.stateOf(folder);

  if (state !== "Archived") {
    return state === "Trashed";
  }

  const sql = yield* SqlClient.SqlClient;
  const nearest = tree.chainFrom(folder).find(({ archive }) => archive !== null);

  const archived = yield* laterArchives(
    sql,
    sequenceOf(sql, change),
    sql`${nearest?.id ?? null}::uuid`,
  );

  return archived.length > 0;
});

const checkPlaces = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  items: readonly string[],
) {
  const changed: Changed[] = [];

  for (const id of items) {
    const item = tree.items.get(id);

    if (!item) {
      continue;
    }

    tree.touch(id);
    const chain = tree.chainFrom(id);
    const top = chain.at(-1);
    const isCurrent = !item.trashed && !item.released && item.archive === null;

    const lost =
      isCurrent &&
      (item.parent === null ? !item.isFolder : yield* isHiddenSince(tree, change, item.parent));

    if (lost || !top || top.parent !== null || (yield* hasLostReference(tree, item))) {
      changed.push({ id, name: labelOf(item) });
    } else if (isCurrent) {
      yield* tree.requireName(item);
      yield* requireApart(tree, id);
    }
  }

  return changed;
});

export const undoChange = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  { apply }: { readonly apply: boolean },
) {
  const sql = yield* SqlClient.SqlClient;

  const [known] = yield* sql`select kind='save' as saved from library_changes
    where id=${change} and owner=${tree.owner}`;

  if (!known) {
    return yield* refuse({ _tag: "NotFound", id: change });
  }

  if (known.saved === true) {
    return yield* refuse({ _tag: "NotInThisState", id: change });
  }

  const recordedSteps = yield* sql`select item_id as id,name,project_before as project,before,after
    from library_change_steps
    where change_id=${change} order by position`.pipe(Effect.flatMap(decodeSteps));

  const everyStep = recordedSteps.filter(
    ({ after }) => after.copiedFor === undefined || Object.keys(after).length > 1,
  );

  const steps = everyStep.filter(({ before }) => before?.removed === undefined);

  const ids = everyStep.flatMap(({ id, before }) => before?.removed ?? id ?? []);
  yield* tree.load(ids);

  if (!apply) {
    return ids;
  }

  const found = yield* Effect.forEach(steps, (step) =>
    currentState(tree, step).pipe(Effect.map((state) => ({ step, state }))),
  );

  const inState = (wanted: "Changed" | "Deleted") =>
    found.flatMap(({ step: { id, name }, state }) => (state === wanted ? { id, name } : []));

  yield* refuseChanged(inState("Deleted"), "DeletedSince");
  yield* refuseChanged(inState("Changed"));

  const places = yield* readPlaces(
    tree,
    steps.flatMap(({ id }) => id ?? []),
  );

  const created = steps.filter(bringsBack);
  const createdIds = new Set(created.map(({ id }) => id));
  yield* refuseChanged(yield* reverseSaves(tree, change, recordedSteps));

  yield* remakeFolders(tree, everyStep);

  for (const { step } of found) {
    const item = step.id === null ? undefined : tree.items.get(step.id);

    if (item) {
      yield* reverse(tree, item, step, createdIds);
    }
  }

  yield* refuseOtherProjects(tree, places, ids);

  const folders = created.flatMap(({ id }) => {
    const item = id === null ? undefined : tree.items.get(id);

    return item?.isFolder && item.project === null ? item : [];
  });

  const folderIds = folders.map(({ id }) => id);

  const recorded = yield* sql`select item_id as id from library_comments
      where item_id=any(${folderIds}::uuid[])
    union
    ${laterVersions(sql, sequenceOf(sql, change), sql`select unnest(${folderIds}::uuid[])`)}`.pipe(
    Effect.flatMap(decodeIds),
  );

  const saved = yield* findRecorded(folderIds);

  for (const folder of folders.toReversed()) {
    if (recorded.some(({ id }) => id === folder.id) || tree.children(folder.id).length > 0) {
      return yield* refuse({
        _tag: "ChangedSince",
        entries: [{ id: folder.id, name: labelOf(folder) }],
      });
    }

    if (saved.has(folder.id)) {
      trashAgain(tree, folder, createdIds);
    } else {
      tree.removeFolder(folder);
    }
  }

  yield* refuseChanged(yield* checkPlaces(tree, change, ids));
  yield* refuseChanged(findMisplaced(tree, everyStep));
  yield* refuseChanged(yield* findTouched(tree, change, ids, places));

  return ids;
});

export const requireAgreement = Effect.fnUntraced(function* (tree: LibraryTree) {
  for (const [id, original] of tree.originals) {
    const item = tree.items.get(id);

    if (!item?.isFolder || item.project !== null) {
      continue;
    }

    if (item.parent === null && original?.parent !== null) {
      return yield* refuse({ _tag: "NeedsAgreement", to: "add a top-level folder" });
    }

    if (item.keepTogether && original?.keepTogether === false) {
      return yield* refuse({ _tag: "NeedsAgreement", to: "keep a folder together" });
    }
  }

  return undefined;
});
