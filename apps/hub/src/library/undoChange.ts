import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ItemState, labelOf, refuse } from "./libraryTree.ts";
import { moveVersion, readVersions, requireApart } from "./treeEdits.ts";
import { fieldsIn, pick, sameState } from "./writeChange.ts";

import type { LibraryTree, TreeItem } from "./libraryTree.ts";

const Moved = Schema.Struct({
  versions: Schema.optionalKey(Schema.Array(Schema.Tuple([Schema.Int, Schema.Boolean]))),
});

const State = Schema.Struct({ ...ItemState.fields, ...Moved.fields });

const decodeSteps = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.NullOr(Schema.String),
      name: Schema.String,
      before: Schema.NullOr(State),
      after: State,
    }),
  ),
);
type Step = Effect.Success<ReturnType<typeof decodeSteps>>[number];

const decodeSaved = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ item: Schema.String, id: Schema.String, number: Schema.Int })),
);

interface Changed {
  readonly id: string | null;
  readonly name: string;
}

const currentState = Effect.fnUntraced(function* (tree: LibraryTree, step: Step) {
  const found = step.id === null ? undefined : tree.items.get(step.id);

  if (!found) {
    return null;
  }

  const item = step.after.pageStorage === undefined ? found : yield* tree.withPageStorage(found);

  const { versions = [], ...after } = step.after;
  const fields = fieldsIn(after);

  if (item.project === null && !sameState(pick(item, fields), pick(after, fields))) {
    return null;
  }

  if (versions.length > 0) {
    const states = new Map(
      (yield* readVersions(tree, item.id)).map(({ number, trashed }) => [number, trashed]),
    );

    if (versions.some(([number, trashed]) => states.get(number) !== trashed)) {
      return null;
    }
  }

  return item;
});

const refuseChanged = (changed: ReadonlyArray<Changed | null>) => {
  const entries = changed.filter((entry) => entry !== null);

  return Array.isReadonlyArrayNonEmpty(entries)
    ? refuse({ _tag: "ChangedSince", entries })
    : Effect.void;
};

const reverse = Effect.fnUntraced(function* (
  tree: LibraryTree,
  item: TreeItem,
  step: Step,
  created: ReadonlySet<string | null>,
) {
  const { versions = [], ...before } = step.before ?? {};

  if (step.before === null) {
    if (!item.isFolder) {
      const kept = tree.chainFrom(item.parent).find(({ id }) => !created.has(id));
      tree.change(item, { trashed: true, parent: kept?.id ?? null });
    }

    return;
  }

  if (Object.keys(before).length > 0) {
    tree.change(item, before);
  }

  const restoredFirst = versions.toSorted(([, a], [, b]) => Number(a) - Number(b));

  for (const [version, trashed] of restoredFirst) {
    yield* moveVersion(tree, tree.items.get(item.id) ?? item, { version, trashed }).pipe(
      Effect.catchTag("LibraryRefused", () =>
        refuseChanged([{ id: item.id, name: labelOf(item) }]),
      ),
    );
  }
});

const reverseSaves = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  created: ReadonlySet<string | null>,
) {
  const sql = yield* SqlClient.SqlClient;

  const saved = yield* sql`select v.item_id as item,v.id,v.number from library_versions v
    where v.change_id=${change} and v.path is not null`.pipe(Effect.flatMap(decodeSaved));

  yield* tree.load(saved.map(({ item }) => item));

  return yield* Effect.forEach(saved, ({ item: id, id: version }) =>
    Effect.gen(function* () {
      const item = tree.items.get(id);

      if (!item || item.versionId !== version) {
        return { id, name: item ? labelOf(item) : "" };
      }

      if (created.has(id)) {
        return null;
      }

      const earlier = (yield* readVersions(tree, id)).find(
        (other) => !other.trashed && other.id !== version,
      );

      if (!earlier) {
        return { id, name: labelOf(item) };
      }

      tree.addVersion(item, { from: "Version", version: earlier.id });

      return null;
    }),
  );
});

const hasLostReference = Effect.fnUntraced(function* (tree: LibraryTree, item: TreeItem) {
  if (item.opensTo !== null && !(yield* tree.find(item.opensTo))) {
    return true;
  }

  let next = item.archive?.replacement ?? null;

  while (next !== null) {
    const replacement = yield* tree.find(next);

    if (!replacement || replacement.id === item.id) {
      return true;
    }

    next = replacement.archive?.replacement ?? null;
  }

  return false;
});

const checkPlaces = Effect.fnUntraced(function* (tree: LibraryTree, items: readonly string[]) {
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
    const lost = isCurrent && item.parent !== null && tree.stateOf(item.parent) !== "Current";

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

  const steps = yield* sql`select item_id as id,name,before,after from library_change_steps
    where change_id=${change} order by position`.pipe(Effect.flatMap(decodeSteps));

  const ids = steps.flatMap(({ id }) => id ?? []);
  yield* tree.load(ids);

  if (!apply) {
    return ids;
  }

  const found = yield* Effect.forEach(steps, (step) =>
    currentState(tree, step).pipe(Effect.map((item) => ({ step, item }))),
  );

  yield* refuseChanged(found.map(({ step: { id, name }, item }) => (item ? null : { id, name })));

  const created = steps.filter(({ before }) => before === null);
  const createdIds = new Set(created.map(({ id }) => id));
  yield* refuseChanged(yield* reverseSaves(tree, change, createdIds));

  for (const { step } of found) {
    const item = step.id === null ? undefined : tree.items.get(step.id);

    if (item) {
      yield* reverse(tree, item, step, createdIds);
    }
  }

  const folders = created.flatMap(({ id }) => {
    const item = id === null ? undefined : tree.items.get(id);

    return item?.isFolder && item.project === null ? item : [];
  });

  yield* tree.loadInside(folders.map(({ id }) => id));

  for (const folder of folders.toReversed()) {
    if (tree.children(folder.id).length > 0) {
      return yield* refuse({
        _tag: "ChangedSince",
        entries: [{ id: folder.id, name: labelOf(folder) }],
      });
    }

    tree.removeFolder(folder);
  }

  yield* refuseChanged(yield* checkPlaces(tree, ids));

  return ids;
});
