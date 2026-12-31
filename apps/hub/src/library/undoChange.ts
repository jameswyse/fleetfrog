import { Array, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { ItemState, labelOf, refuse } from "./libraryTree.ts";
import { readVersions, requireApart } from "./treeEdits.ts";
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

const reverse = Effect.fnUntraced(function* (tree: LibraryTree, item: TreeItem, step: Step) {
  const { versions = [], ...before } = step.before ?? {};

  if (step.before === null) {
    if (!item.isFolder) {
      tree.change(item, { trashed: true });
    }

    return;
  }

  let changed = Object.keys(before).length === 0 ? item : tree.change(item, before);

  for (const [number, trashed] of versions) {
    const states = (yield* readVersions(tree, item.id)).map((version) =>
      version.number === number ? { ...version, trashed } : version,
    );

    const latest = states.find((version) => !version.trashed);

    tree.moveVersion(
      changed,
      { number, trashed },
      { version: latest?.number ?? null, versionId: latest?.id ?? null },
    );
    changed = tree.items.get(item.id) ?? changed;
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

    if (lost || !top || top.parent !== null) {
      changed.push({ id, name: labelOf(item) });
    } else if (isCurrent) {
      yield* tree.requireName(item);
      yield* requireApart(tree, id);
    }
  }

  return changed;
});

const refuseChanged = (changed: ReadonlyArray<Changed | null>) => {
  const entries = changed.filter((entry) => entry !== null);

  return Array.isReadonlyArrayNonEmpty(entries)
    ? refuse({ _tag: "ChangedSince", entries })
    : Effect.void;
};

export const undoChange = Effect.fnUntraced(function* (
  tree: LibraryTree,
  change: string,
  { apply }: { readonly apply: boolean },
) {
  const sql = yield* SqlClient.SqlClient;

  const known = yield* sql`select 1 from library_changes
    where id=${change} and owner=${tree.owner}`;

  if (known.length === 0) {
    return yield* refuse({ _tag: "NotFound", id: change });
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
  yield* refuseChanged(yield* reverseSaves(tree, change, new Set(created.map(({ id }) => id))));

  for (const { step } of found) {
    const item = step.id === null ? undefined : tree.items.get(step.id);

    if (item) {
      yield* reverse(tree, item, step);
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
