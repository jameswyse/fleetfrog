import { Effect, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import {
  itemsPerPage,
  LibraryCounts,
  LibraryCursor,
  LibraryFilter,
  LibraryItem,
  LibraryNeighbours,
  LibraryPage,
  LibraryRead,
  LibrarySections,
  LibrarySort,
  LibraryStatus,
  LibraryTrash,
} from "@fleetfrog/protocol/library/libraryItem";

import { SearchText } from "../sessions/sessionQueries.ts";
import { refreshTree } from "./browse/treeQueries.ts";
import { ReadDocument } from "./preview/markdown/ReadDocument.ts";
import { ReadOfficeFile } from "./preview/office/ReadOfficeFile.ts";
import { OpenPage } from "./preview/page/OpenPage.ts";
import { ReadText } from "./preview/ReadText.ts";

import type { RpcClientError } from "effect/rpc";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

const listing = {
  owner: Schema.String,
  text: SearchText,
  filter: LibraryFilter,
  sort: LibrarySort,
  sections: Schema.optionalKey(LibrarySections),
};

const options = { error: ClientError, idleTimeToLive: 0 } as const;

const read = <A>(
  owner: string,
  call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
) => OwnerClient.use((api) => api.request(owner, call));

export const typedText = (text: typeof SearchText.Type) => Redacted.value(text).trim();

const phrase = (text: typeof SearchText.Type) => {
  const typed = typedText(text);

  return typed === "" ? {} : { text: typed };
};

interface Searchable {
  readonly text: typeof SearchText.Type;
}

const pushedUntilSearched = {
  ...pushed,
  refetchInterval: (result: AsyncResult.AsyncResult<unknown, unknown>, { text }: Searchable) =>
    typedText(text) !== "" && AsyncResult.isSuccess(result)
      ? undefined
      : pushed.refetchInterval(result),
  reactivityKeys: ({ text }: Searchable) => (typedText(text) === "" ? (["saves"] as const) : []),
};

export class ListItems extends Query.InfiniteService<ListItems>()("Library/list", {
  ...options,
  ...pushedUntilSearched,
  args: { ...listing, first: Schema.optionalKey(Schema.Int) },
  page: Schema.Struct({ ...LibraryPage.fields, kinds: LibraryFilter.fields.kinds }),
  items: (page) => page.items,
  key: ({ item }) => item,
  cursor: LibraryCursor,
  next: ({ next }) => Option.fromNullishOr(next),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, filter, sort, sections, first = itemsPerPage }, cursor) =>
      read(owner, (client) =>
        client("LibraryItems", {
          ...filter,
          ...phrase(text),
          sort,
          ...(sections && { sections }),
          ...(Option.isSome(cursor) ? { after: cursor.value } : { limit: first }),
        }),
      ).pipe(Effect.map((page) => ({ ...page, ...(filter.kinds && { kinds: filter.kinds }) }))),
    ),
  );
}

export class CountItems extends Query.Service<CountItems>()("Library/counts", {
  ...options,
  ...pushedUntilSearched,
  args: {
    owner: Schema.String,
    text: SearchText,
    from: LibraryRead.Counts.fields.from,
    to: LibraryRead.Counts.fields.to,
    archived: LibraryRead.Counts.fields.archived,
  },
  success: LibraryCounts,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, ...during }) =>
      read(owner, (client) => client("LibraryCounts", { ...during, ...phrase(text) })),
    ),
  );
}

export class ReadStatus extends Query.Service<ReadStatus>()("Library/status", {
  ...options,
  args: { owner: Schema.String },
  success: LibraryStatus,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) => read(owner, (client) => client("LibraryStatus", {}))),
  );
}

export class ReadItem extends Query.Service<ReadItem>()("Library/item", {
  ...options,
  args: { owner: Schema.String, ...LibraryRead.Item.fields },
  success: LibraryItem,
  ...pushed,
  refetchInterval: "30 seconds",
  reactivityKeys: () => ["saves"],
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, ...wanted }) => read(owner, (client) => client("LibraryItem", wanted))),
  );
}

export class ReadNeighbours extends Query.Service<ReadNeighbours>()("Library/neighbours", {
  ...options,
  args: { ...listing, item: LibraryRead.Item.fields.item },
  success: LibraryNeighbours,
  ...pushedUntilSearched,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, filter, sort, sections, item }) =>
      read(owner, (client) =>
        client("LibraryNeighbours", {
          ...filter,
          ...phrase(text),
          sort,
          ...(sections && { sections }),
          item,
        }),
      ),
    ),
  );
}

export class ReadTrash extends Query.Service<ReadTrash>()("Library/trash", {
  ...options,
  args: { owner: Schema.String },
  success: LibraryTrash,
  ...pushed,
  reactivityKeys: () => ["saves"],
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) => read(owner, (client) => client("LibraryTrash", {}))),
  );
}

export const invalidateItems = Effect.suspend(() =>
  Effect.all([
    ReadItem.invalidate(),
    ReadNeighbours.invalidate(),
    ReadTrash.invalidate(),
    refreshTree,
    ListItems.invalidate(),
    CountItems.invalidate(),
  ]),
);

export const refreshLibrary = Command.make("Library/refresh", {}, () =>
  Effect.all([ListItems.invalidate(), CountItems.invalidate(), ReadStatus.invalidate()]).pipe(
    Effect.as(Component.noop),
  ),
);

export const refreshItem = Command.make("Library/refreshItem", {}, () =>
  Effect.all([
    ReadItem.invalidate(),
    ReadNeighbours.invalidate(),
    ReadStatus.invalidate(),
    ReadText.invalidate(),
    ReadDocument.invalidate(),
    ReadOfficeFile.invalidate(),
    OpenPage.invalidate(),
  ]).pipe(Effect.as(Component.noop)),
);

export const refreshTrash = Command.make("Library/refreshTrash", {}, () =>
  ReadTrash.invalidate().pipe(Effect.as(Component.noop)),
);
