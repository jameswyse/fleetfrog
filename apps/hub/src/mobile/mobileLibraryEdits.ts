import { Array, Effect, Layer, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { SqlClient } from "effect/sql";

import { Conflict } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  AddMobileLibraryCommentV1,
  ChangeMobileLibraryV1,
  MobileLibraryChangedV1,
  MobileLibraryCommentsV1,
  ResolveMobileLibraryCommentV1,
  UndoMobileLibraryV1,
  type MobileLibraryStepV1,
} from "@fleetfrog/protocol/dashboard/mobileLibraryV1";
import { LibraryRefused, type LibraryChanged } from "@fleetfrog/protocol/library/libraryChanges";
import { LibraryEntry } from "@fleetfrog/protocol/library/libraryEntries";

import { ExcludeLibraryTrash, libraryEditor, projectsReady } from "../library/libraryAccess.ts";
import { commentOnLibrary, readComments } from "../library/libraryComments.ts";
import { lockLibrary } from "../library/libraryTree.ts";
import { organizeLibrary, undoInLibrary } from "../library/organizeLibrary.ts";
import { transaction } from "../persistence/transaction.ts";
import {
  invalidRequest,
  itemPath,
  itemUnavailable,
  libraryResponse,
  versionUnavailable,
} from "./mobileLibraryRoutes.ts";
import { mobileNotFound } from "./mobileRead.ts";
import { refuseMobile, writeMobile } from "./mobileWrite.ts";
import { writerName } from "./writerName.ts";

import type { UserId } from "@fleetfrog/protocol/domain/user";

const base = "/mobile/v1/library";
const everyField = { onExcessProperty: "error" } as const;

const changeBody = HttpServerRequest.schemaBodyJson(ChangeMobileLibraryV1, everyField);
const undoBody = HttpServerRequest.schemaBodyJson(UndoMobileLibraryV1, everyField);
const commentBody = HttpServerRequest.schemaBodyJson(AddMobileLibraryCommentV1, everyField);
const resolveBody = HttpServerRequest.schemaBodyJson(ResolveMobileLibraryCommentV1, everyField);

const commentPath = HttpRouter.schemaPathParams(
  Schema.Struct({ item: LibraryEntry.fields.id, comment: LibraryEntry.fields.id }),
);

const encodeChanged = HttpServerResponse.schemaJson(MobileLibraryChangedV1);
const encodeComments = HttpServerResponse.schemaJson(MobileLibraryCommentsV1);

const decodeCurrent = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      description: Schema.NullOr(Schema.String),
      parent: Schema.NullOr(Schema.String),
    }),
  ),
);

class SharingUnconfirmed extends Schema.TaggedError<
  SharingUnconfirmed,
  { readonly brand: unique symbol }
>()("SharingUnconfirmed", {
  items: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  clients: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.NullOr(Schema.String) })),
}) {}

const shownField = { Rename: "name", Describe: "description", Move: "parent" } as const;

const requireShown = Effect.fnUntraced(function* (
  owner: UserId,
  { change, steps }: ChangeMobileLibraryV1,
) {
  const sql = yield* SqlClient.SqlClient;
  const ids = steps.map(({ id }) => id);

  const current =
    yield* sql`select i.id,coalesce(i.name,p.saved::json->>'name','') as name,i.description,
      i.parent_id as parent
    from library_items i left join projects p using(owner,project_id)
    where owner=${owner} and i.id=any(${ids}::uuid[])
      and not exists (select 1 from library_changes where id=${change})`.pipe(
      Effect.flatMap(decodeCurrent),
    );

  const changed = current.filter((item) =>
    steps.some(
      (step) => step.id === item.id && "was" in step && step.was !== item[shownField[step._tag]],
    ),
  );

  const entries = changed.map(({ id, name }) => ({ id, name }));

  return yield* Array.isReadonlyArrayNonEmpty(entries)
    ? new LibraryRefused({ reason: { _tag: "ChangedSince", entries } })
    : Effect.void;
});

const phoneFields = ["parent", "name", "description", "pinned", "archive", "trashed", "leftOutOf"];

const requireUndoable = Effect.fnUntraced(function* (owner: UserId, change: string) {
  const sql = yield* SqlClient.SqlClient;

  const [undoable] = yield* sql`select 1 from library_changes c
    where c.id=${change} and c.owner=${owner} and c.saved_by is null and c.kind<>'save'
      and not exists (select 1 from library_versions where change_id=c.id and path is not null)
      and not exists (
        select 1 from library_change_steps s left join library_items i on i.id=s.item_id
        where s.change_id=c.id and case when s.before is null then i.project_id is null
          else (s.before||s.after)-${phoneFields}::text[]<>'{}'::jsonb end)`;

  return yield* undoable
    ? Effect.void
    : new LibraryRefused({ reason: { _tag: "NotFound", id: change } });
});

const requireAccepted = Effect.fnUntraced(function* (
  { results }: LibraryChanged,
  accepted: readonly string[] = [],
) {
  const shared = results.filter(({ newReaders }) => newReaders);

  const clients = new Map(
    shared
      .flatMap(({ newReaders = [] }) => newReaders)
      .map(({ client, label }) => [client, { id: client, label }]),
  );

  return yield* [...clients.keys()].every((id) => accepted.includes(id))
    ? Effect.void
    : new SharingUnconfirmed({
        items: shared.map(({ id, name }) => ({ id, name })),
        clients: [...clients.values()],
      });
});

const toOrganizeStep = (step: MobileLibraryStepV1) => {
  if (!("was" in step)) {
    return step;
  }

  const { was: _, ...edit } = step;

  return edit;
};

const applyChange = Effect.fn("Mobile.changeLibrary")(function* (input: ChangeMobileLibraryV1) {
  const { owner } = yield* libraryEditor;
  yield* lockLibrary(owner);
  yield* requireShown(owner, input);

  const changed = yield* organizeLibrary({
    change: input.change,
    steps: Array.map(input.steps, toOrganizeStep),
    agreed: true,
  });

  yield* requireAccepted(changed, input.accepted);

  return changed;
}, transaction);

const applyUndo = Effect.fn("Mobile.undoLibrary")(function* ({
  change,
  undo,
  accepted,
}: UndoMobileLibraryV1) {
  const { owner } = yield* libraryEditor;
  yield* lockLibrary(owner);
  yield* requireUndoable(owner, undo);
  const changed = yield* undoInLibrary({ change, undo, agreed: true });
  yield* requireAccepted(changed, accepted);

  return changed;
}, transaction);

const addComment = Effect.fn("Mobile.commentOnLibrary")(function* (
  item: string,
  { comment, text, version }: typeof AddMobileLibraryCommentV1.Type,
) {
  const { owner } = yield* libraryEditor;
  yield* lockLibrary(owner);
  const sql = yield* SqlClient.SqlClient;

  const [found] = yield* sql`select c.item_id=${item} and i.owner=${owner} and c.written_by is null
      and (c.text=${text} or c.edited_at is not null) as same
    from library_comments c join library_items i on i.id=c.item_id where c.id=${comment}`;

  if (found) {
    return yield* found.same === true ? Effect.void : new Conflict();
  }

  yield* commentOnLibrary(
    { id: item, action: "add", text, ...(version !== undefined && { version }) },
    { newId: comment },
  );

  return undefined;
}, transaction);

const answerChange = ({ change, results }: LibraryChanged) =>
  encodeChanged({
    change,
    items: results.map(({ id, name, path }) => ({ id, name, path })),
  });

const change = Effect.gen(function* () {
  const input = yield* changeBody.pipe(Effect.option);

  if (Option.isNone(input)) {
    return invalidRequest;
  }

  const usesProject = input.value.steps.some(
    (step) => "to" in step && step.to && "project" in step.to,
  );

  yield* projectsReady(usesProject ? "any" : null);

  return yield* answerChange(yield* applyChange(input.value));
});

const undo = Effect.gen(function* () {
  const input = yield* undoBody.pipe(Effect.option);

  return Option.isNone(input) ? invalidRequest : yield* answerChange(yield* applyUndo(input.value));
});

const listComments = Effect.fnUntraced(function* (id: string) {
  const comments = yield* readComments({ id });

  return yield* encodeComments({
    rows: comments.map(({ by, ...comment }) => ({ ...comment, by: writerName(by) })),
  });
});

const comments = Effect.gen(function* () {
  const path = yield* itemPath.pipe(Effect.option);

  return Option.isNone(path) ? mobileNotFound : yield* listComments(path.value.item);
}).pipe(Effect.catchTag("LibraryItemMissing", () => itemUnavailable));

const comment = Effect.gen(function* () {
  const path = yield* itemPath.pipe(Effect.option);
  const input = yield* commentBody.pipe(Effect.option);

  if (Option.isNone(path) || Option.isNone(input)) {
    return invalidRequest;
  }

  yield* addComment(path.value.item, input.value);

  return yield* listComments(path.value.item);
});

const resolveComment = Effect.gen(function* () {
  const path = yield* commentPath.pipe(Effect.option);
  const input = yield* resolveBody.pipe(Effect.option);

  if (Option.isNone(path) || Option.isNone(input)) {
    return invalidRequest;
  }

  const { item: id, comment: chosen } = path.value;
  const action = input.value.resolved ? "resolve" : "reopen";
  yield* commentOnLibrary({ id, comment: chosen, action });

  return yield* listComments(id);
});

type EditError = Effect.Error<typeof change | typeof undo | typeof comment | typeof resolveComment>;

const editLibrary = <R>(edit: Effect.Effect<HttpServerResponse.HttpServerResponse, EditError, R>) =>
  writeMobile(
    edit.pipe(
      Effect.provideService(ExcludeLibraryTrash, true),
      Effect.catchTags({
        LibraryRefused: ({ reason: { _tag: reason, ...details }, step }) =>
          Effect.succeed(
            refuseMobile(409, { reason, ...details, ...(step !== undefined && { step }) }),
          ),
        SharingUnconfirmed: ({ items, clients }) =>
          Effect.succeed(refuseMobile(409, { reason: "ConfirmSharing", items, clients })),
        Conflict: () => Effect.succeed(refuseMobile(409, { reason: "IdUsed" })),
        LibraryItemMissing: () => itemUnavailable,
        LibraryVersionMissing: () => versionUnavailable,
      }),
    ),
  );

export const MobileLibraryEditRoutes = Layer.mergeAll(
  HttpRouter.add("POST", `${base}/changes`, editLibrary(change)),
  HttpRouter.add("POST", `${base}/changes/undo`, editLibrary(undo)),
  HttpRouter.add("GET", `${base}/items/:item/comments`, libraryResponse(comments)),
  HttpRouter.add("POST", `${base}/items/:item/comments`, editLibrary(comment)),
  HttpRouter.add("POST", `${base}/items/:item/comments/:comment`, editLibrary(resolveComment)),
);
