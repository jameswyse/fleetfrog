import { Effect, Layer, Redacted, Schema } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import {
  LibraryMaker,
  LibraryFolders,
  LibraryFolderPage,
  LibraryFound,
  LibraryOpened,
  LibraryRecent,
  LibraryTreeRead,
} from "@fleetfrog/protocol/library/libraryEntries";

import { SearchText } from "../../sessions/sessionQueries.ts";
import { folderDraft } from "../editing/KeptDraft.ts";
import { describeFailure } from "../libraryFailure.ts";

const ownerFields = { owner: Schema.String };

const live = {
  ...pushed,
  error: ClientError,
  idleTimeToLive: 0,
  reactivityKeys: () => ["saves"] as const,
} as const;

export class Recent extends Query.Service<Recent>()("Library/recent", {
  ...live,
  args: ownerFields,
  success: LibraryRecent,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) => api.request(owner, (rpc) => rpc("RecentInLibrary", {}))),
    ),
  );
}

export class Folders extends Query.Service<Folders>()("Library/folders", {
  ...live,
  args: ownerFields,
  success: LibraryFolders,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) => api.request(owner, (rpc) => rpc("LibraryFolders", {}))),
    ),
  );
}

export class FolderPage extends Query.Service<FolderPage>()("Library/folder", {
  ...live,
  staleTime: "1 minute",
  idleTimeToLive: "30 minutes",
  args: { ...ownerFields, ...LibraryTreeRead.Folder.fields },
  success: LibraryFolderPage,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, ...input }) =>
      OwnerClient.use((api) => api.request(owner, (rpc) => rpc("LibraryFolder", input))),
    ),
  );
}

export class PrepareFolder extends Command.Service<PrepareFolder>()("Library/prepareFolder", {
  args: { ...FolderPage.args.fields, preview: Schema.Boolean },
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Effect.context<FolderPage>(),
      (context) =>
        ({ preview, ...args }) =>
          (preview
            ? FolderPage.prefetch(args).pipe(Effect.as(null))
            : FolderPage.get(args).pipe(
                Effect.match({
                  onSuccess: () => null,
                  onFailure: (error) => describeFailure(error, "open this folder"),
                }),
              )
          ).pipe(Effect.provide(context)),
    ),
  ).pipe(Layer.provide(FolderPage.layer));
}

export class Found extends Query.Service<Found>()("Library/search", {
  ...live,
  refetchInterval: () => undefined,
  args: { ...ownerFields, filter: LibraryTreeRead.Search, text: SearchText },
  success: Schema.Struct({
    ...LibraryFound.fields,
    search: Schema.Struct({ filter: LibraryTreeRead.Search, text: SearchText }),
  }),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, filter, text }) =>
      OwnerClient.use((api) =>
        api.request(owner, (rpc) => {
          const term = Redacted.value(text).trim();

          return rpc("SearchLibrary", { ...filter, ...(term && { text: term }) });
        }),
      ).pipe(Effect.map((page) => ({ ...page, search: { filter, text } }))),
    ),
  );
}

export class OpenEntry extends Query.Service<OpenEntry>()("Library/open", {
  ...live,
  args: { ...ownerFields, ...LibraryTreeRead.Entry.fields },
  success: Schema.Struct({ ...LibraryOpened.fields, draft: Schema.optionalKey(Schema.String) }),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, ...input }) =>
      OwnerClient.use((api) => api.request(owner, (rpc) => rpc("OpenFromLibrary", input))).pipe(
        Effect.flatMap(
          Effect.fnUntraced(function* (opened) {
            const draft =
              opened.entry.folder?.keepTogether &&
              opened.shown &&
              !input.version &&
              (yield* folderDraft(owner, input.id, opened.shown.files));

            return draft ? { ...opened, draft } : opened;
          }),
        ),
      ),
    ),
  );
}

export class Authors extends Query.Service<Authors>()("Library/authors", {
  ...live,
  args: ownerFields,
  success: Schema.Array(LibraryMaker),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) =>
      OwnerClient.use((api) => api.request(owner, (rpc) => rpc("LibraryAuthors", {}))),
    ),
  );
}
export class MarkOpened extends Command.Service<MarkOpened>()("Library/markOpened", {
  args: { ...ownerFields, id: Schema.String },
  success: Schema.Void,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      OwnerClient,
      (api) =>
        ({ owner, id }) =>
          api
            .request(owner, (rpc) => rpc("MarkLibraryOpened", { id }))
            .pipe(Effect.ignore, Effect.andThen(Recent.invalidate())),
    ),
  );
}

export const refreshTree = Effect.all([
  Recent.invalidate(),
  Folders.invalidate(),
  FolderPage.invalidate(),
  Found.invalidate(),
  OpenEntry.invalidate(),
]);

export const retryTree = Command.make("Library/retryTree", {}, () =>
  refreshTree.pipe(Effect.as(Component.noop)),
);
