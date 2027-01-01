import { createHash, randomUUID } from "node:crypto";

import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  LibraryRefused,
  OrganizeLibrary,
  UndoInLibrary,
  type OrganizeStep,
} from "@fleetfrog/protocol/library/libraryChanges";
import { LibraryKind } from "@fleetfrog/protocol/library/libraryFiles";
import { PageEntries } from "@fleetfrog/protocol/library/pageStorage";

import { reportedOrigin } from "../history/reportedOrigin.ts";
import { knownIcon } from "../icons/iconPictures.ts";
import { JsonColumn } from "../persistence/database.ts";
import { transaction } from "../persistence/transaction.ts";
import { storedIcon } from "./itemIcons.ts";
import { libraryEditor, projectsReady } from "./libraryAccess.ts";
import { openTree, refuse } from "./libraryTree.ts";
import { withNewReaders } from "./newReaders.ts";
import { changeValues } from "./savePageStorage.ts";
import {
  bringBack,
  createFolder,
  describeItems,
  moveVersion,
  requireApart,
  restoreFolder,
  setFolder,
} from "./treeEdits.ts";
import { requireAgreement, undoChange } from "./undoChange.ts";
import { writeChange, type LibraryChange } from "./writeChange.ts";

import type { CurrentCaller } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { LibraryTree } from "./libraryTree.ts";

const encodeOrganize = Schema.encodeEffect(Schema.fromJsonString(OrganizeLibrary));
const encodeUndo = Schema.encodeEffect(Schema.fromJsonString(UndoInLibrary));
const decodeEntries = Schema.decodeUnknownEffect(JsonColumn(PageEntries));

const decodeVersion = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: LibraryKind,
      hasFile: Schema.Boolean,
      hidden: Schema.Boolean,
    }),
  ),
);

type Step<Tag extends OrganizeStep["_tag"]> = Extract<OrganizeStep, { _tag: Tag }>;

interface Permission {
  readonly agreed: boolean;
  readonly grant: string | null;
}

const needNamed = Effect.fnUntraced(function* (tree: LibraryTree, id: string) {
  const item = yield* tree.needCurrent(id);

  return item.project === null ? item : yield* refuse({ _tag: "ProjectFolder", id });
});

const createNew = Effect.fnUntraced(function* (
  tree: LibraryTree,
  step: Step<"CreateFolder">,
  { agreed }: Permission,
) {
  const sql = yield* SqlClient.SqlClient;
  const used = yield* sql`select 1 from library_items where id=${step.id}`;

  if (used.length > 0 || tree.items.has(step.id)) {
    return yield* refuse({ _tag: "NotInThisState", id: step.id });
  }

  return yield* createFolder(tree, step, agreed);
});

const move = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id, to }: Step<"Move">,
  { agreed }: Permission,
) {
  const item = yield* needNamed(tree, id);
  const parent = to === null ? null : (yield* tree.folderAt(to)).id;

  if (parent === null && !item.isFolder) {
    return yield* refuse({ _tag: "FileNeedsFolder" });
  }

  if (parent === null && item.parent !== null && !agreed) {
    return yield* refuse({ _tag: "NeedsAgreement", to: "add a top-level folder" });
  }

  if (tree.chainFrom(parent).some((folder) => folder.id === id)) {
    return yield* refuse({ _tag: "InsideItself", id });
  }

  const moved = tree.change(item, { parent });
  yield* requireApart(tree, id);

  return yield* tree.requireName(moved);
});

const setIcon = Effect.fnUntraced(function* (tree: LibraryTree, { id, icon }: Step<"SetIcon">) {
  const item = yield* needNamed(tree, id);

  if (icon !== null && icon !== item.icon && !knownIcon(icon)) {
    return yield* refuse({ _tag: "UnknownIcon", icon });
  }

  return tree.change(item, { icon: storedIcon(tree, icon) });
});

const setPageValue = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id, change }: Step<"SetPageValue">,
) {
  const item = yield* tree.withPageStorage(yield* needNamed(tree, id));
  const pageStorage = changeValues(yield* decodeEntries(item.pageStorage), change);

  if (pageStorage === null) {
    return yield* refuse({ _tag: "ValuesFull", id });
  }

  tree.change(item, { pageStorage });

  return undefined;
});

const archive = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id, reason, replacement }: Step<"Archive">,
  { grant }: Permission,
) {
  const item = yield* needNamed(tree, id);

  if (replacement !== undefined) {
    const found = yield* tree.find(replacement);

    if (!found || replacement === id || tree.stateOf(replacement) === "Trashed") {
      return yield* refuse({ _tag: "ReplacementRefused", because: "Missing" });
    }

    if (tree.stateOf(replacement) === "Archived") {
      return yield* refuse({ _tag: "ReplacementRefused", because: "Archived" });
    }
  }

  tree.change(item, {
    archive: {
      id: randomUUID(),
      by: grant,
      reason: reason ?? null,
      replacement: replacement ?? null,
    },
  });

  return undefined;
});

const unarchive = Effect.fnUntraced(function* (tree: LibraryTree, { id, to }: Step<"Unarchive">) {
  const item = yield* tree.need(id);

  return tree.stateOf(id) === "Archived"
    ? yield* bringBack(tree, item, to, { archive: null })
    : yield* refuse({ _tag: "NotInThisState", id });
});

const trash = Effect.fnUntraced(function* (tree: LibraryTree, { id, version }: Step<"Trash">) {
  const item = yield* tree.need(id);

  if (tree.stateOf(id) === "Trashed") {
    return yield* refuse({ _tag: "NotInThisState", id });
  }

  if (version !== undefined) {
    return yield* moveVersion(tree, item, { version, trashed: true });
  }

  if (item.project !== null) {
    return yield* refuse({ _tag: "ProjectFolder", id });
  }

  tree.change(item, { trashed: true });

  return undefined;
});

const restore = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id, version, to }: Step<"Restore">,
) {
  const item = yield* tree.need(id);

  if (version !== undefined) {
    if (tree.stateOf(id) === "Trashed") {
      return yield* refuse({ _tag: "NotInThisState", id });
    }

    tree.shownAgain.add(id);

    return yield* moveVersion(tree, item, { version, trashed: false });
  }

  if (tree.stateOf(id) !== "Trashed") {
    return yield* refuse({ _tag: "NotInThisState", id });
  }

  if (item.archive !== null && to === undefined) {
    return tree.change(item, { trashed: false });
  }

  return yield* bringBack(tree, item, to, { trashed: false, archive: null });
});

const restoreVersion = Effect.fnUntraced(function* (
  tree: LibraryTree,
  { id, version, to }: Step<"RestoreVersion">,
) {
  const item = yield* tree.find(id);

  if (!item) {
    return yield* refuse({ _tag: "NotFound", id });
  }

  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select id,kind,path is not null as "hasFile",
      (trashed_at is not null or released) as hidden from library_versions
    where item_id=${id} and number=${version}`.pipe(Effect.flatMap(decodeVersion));

  if (!found || found.hasFile === item.isFolder) {
    return yield* refuse({ _tag: "NotFound", id });
  }

  if (found.hidden) {
    tree.shownAgain.add(id);
  }

  const gone = tree.stateOf(id) !== "Current";

  if (!gone && to === undefined && item.versionId === found.id) {
    return yield* refuse({ _tag: "NotInThisState", id });
  }

  const placed =
    gone || to !== undefined
      ? yield* bringBack(tree, item, to, { trashed: false, released: false, archive: null })
      : item;

  if (item.isFolder) {
    return yield* restoreFolder(tree, placed, found);
  }

  if (placed.versionId !== found.id) {
    tree.addVersion(placed, { from: "Version", version: found.id });
  }

  return undefined;
});

const applyStep = Effect.fnUntraced(function* (
  tree: LibraryTree,
  step: OrganizeStep,
  permission: Permission,
) {
  switch (step._tag) {
    case "CreateFolder":
      yield* createNew(tree, step, permission);
      break;
    case "Move":
      yield* move(tree, step, permission);
      break;

    case "Rename": {
      const item = yield* needNamed(tree, step.id);

      yield* tree.requireName(tree.change(item, { name: step.name }));
      break;
    }

    case "Describe":
      tree.change(yield* tree.needCurrent(step.id), { description: step.description });
      break;
    case "SetIcon":
      yield* setIcon(tree, step);
      break;
    case "Pin":
      tree.change(yield* tree.needCurrent(step.id), { pinned: step.pinned });
      break;
    case "SetFolder":
      yield* setFolder(tree, step, permission.agreed);
      break;
    case "SetPageValue":
      yield* setPageValue(tree, step);
      break;
    case "Archive":
      yield* archive(tree, step, permission);
      break;
    case "Unarchive":
      yield* unarchive(tree, step);
      break;
    case "Trash":
      yield* trash(tree, step);
      break;
    case "Restore":
      yield* restore(tree, step);
      break;
    case "RestoreVersion":
      yield* restoreVersion(tree, step);
      break;
  }
});

export const applySteps = Effect.fnUntraced(function* (
  tree: LibraryTree,
  steps: readonly OrganizeStep[],
  permission: Permission,
) {
  for (const [index, step] of steps.entries()) {
    yield* applyStep(tree, step, permission).pipe(
      Effect.catchTag("LibraryRefused", ({ reason }) =>
        Effect.fail(new LibraryRefused({ reason, step: index })),
      ),
    );
  }
});

const hash = (request: string) => createHash("sha256").update(request).digest("hex");
const grantOf = (caller: CurrentCaller["Service"]) => (caller._tag === "Grant" ? caller.id : null);

const alreadyDone = Effect.fnUntraced(function* (
  caller: CurrentCaller["Service"],
  change: string,
  request: string,
) {
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select owner=${caller.owner} and request=${request}
      and saved_by is not distinct from ${grantOf(caller)} as same
    from library_changes where id=${change}`;

  if (found && found.same !== true) {
    return yield* new Conflict();
  }

  return found !== undefined;
});

const finish = Effect.fnUntraced(function* (
  tree: LibraryTree,
  caller: CurrentCaller["Service"],
  change: Pick<LibraryChange, "id" | "kind" | "request" | "note" | "undoes">,
  preview: boolean,
) {
  if (!preview) {
    yield* writeChange(tree, {
      ...change,
      grant: grantOf(caller),
      origin: reportedOrigin(caller),
    });
  }
});

export const organizeLibrary = Effect.fn("Library.organize")(function* (input: OrganizeLibrary) {
  const { change, steps, note, preview = false, agreed = false } = input;
  const request = hash(yield* encodeOrganize(input));

  const usesProject = steps.some(
    (step) =>
      ("to" in step && step.to && "project" in step.to) ||
      (step._tag === "CreateFolder" && step.in && "project" in step.in),
  );

  yield* projectsReady(usesProject ? "any" : null);

  return yield* transaction(
    Effect.gen(function* () {
      const caller = yield* libraryEditor;
      const tree = yield* openTree(caller.owner);

      if (!(yield* alreadyDone(caller, change, request))) {
        const grant = grantOf(caller);
        yield* applySteps(tree, steps, { agreed: agreed || caller._tag === "Owner", grant });
        yield* finish(tree, caller, { id: change, kind: "organize", request, note }, preview);
      }

      const results = yield* describeItems(
        tree,
        steps.map(({ id }) => id),
      );

      return { change, preview, results: yield* withNewReaders(tree, results) };
    }),
  );
});

export const undoInLibrary = Effect.fn("Library.undo")(function* (input: UndoInLibrary) {
  const { change, undo, note, preview = false, agreed = false } = input;
  const request = hash(yield* encodeUndo(input));

  return yield* transaction(
    Effect.gen(function* () {
      const caller = yield* libraryEditor;
      const tree = yield* openTree(caller.owner);
      const done = yield* alreadyDone(caller, change, request);
      const ids = yield* undoChange(tree, undo, { apply: !done });

      if (!agreed && caller._tag !== "Owner") {
        yield* requireAgreement(tree);
      }

      if (!done) {
        yield* finish(
          tree,
          caller,
          { id: change, kind: "undo", request, note, undoes: undo },
          preview,
        );
      }

      return {
        change,
        preview,
        results: yield* withNewReaders(tree, yield* describeItems(tree, ids)),
      };
    }),
  );
});
