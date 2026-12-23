import { Effect, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import {
  LibraryCounts,
  libraryFileAddress,
  LibraryCursor,
  LibraryFilter,
  LibraryItem,
  LibraryNeighbours,
  LibraryPage,
  LibraryRead,
  LibrarySort,
  LibraryStatus,
  LibraryTrash,
} from "@fleetfrog/protocol/library/libraryItem";

import { SearchText } from "../sessions/sessionQueries.ts";

import type { RpcClientError } from "effect/rpc";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

const listing = {
  owner: Schema.String,
  text: SearchText,
  filter: LibraryFilter,
  sort: LibrarySort,
};

const options = { error: ClientError, staleTime: "30 seconds", idleTimeToLive: 0 } as const;

const read = <A>(
  owner: string,
  call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
) => OwnerClient.use((api) => api.request(owner, call));

export const typedText = (text: typeof SearchText.Type) => Redacted.value(text).trim();

const phrase = (text: typeof SearchText.Type) => {
  const typed = typedText(text);

  return typed === "" ? {} : { text: typed };
};

const untilSearched = (
  result: AsyncResult.AsyncResult<unknown, unknown>,
  { text }: { readonly text: typeof SearchText.Type },
) => (typedText(text) !== "" && AsyncResult.isSuccess(result) ? undefined : "30 seconds");

export class ListItems extends Query.InfiniteService<ListItems>()("Library/list", {
  ...options,
  args: listing,
  page: LibraryPage,
  items: (page) => page.items,
  key: ({ item }) => item,
  cursor: LibraryCursor,
  next: ({ next }) => Option.fromNullishOr(next),
  refetchInterval: untilSearched,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, filter, sort }, cursor) =>
      read(owner, (client) =>
        client("LibraryItems", {
          ...filter,
          ...phrase(text),
          sort,
          ...(Option.isSome(cursor) && { after: cursor.value }),
        }),
      ),
    ),
  );
}

export class CountItems extends Query.Service<CountItems>()("Library/counts", {
  ...options,
  args: {
    owner: Schema.String,
    text: SearchText,
    from: LibraryRead.Counts.fields.from,
    to: LibraryRead.Counts.fields.to,
  },
  success: LibraryCounts,
  refetchInterval: untilSearched,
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
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, ...wanted }) => read(owner, (client) => client("LibraryItem", wanted))),
  );
}

export class ReadNeighbours extends Query.Service<ReadNeighbours>()("Library/neighbours", {
  ...options,
  args: { ...listing, item: LibraryRead.Item.fields.item },
  success: LibraryNeighbours,
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, filter, sort, item }) =>
      read(owner, (client) =>
        client("LibraryNeighbours", { ...filter, ...phrase(text), sort, item }),
      ),
    ),
  );
}

export class ReadTrash extends Query.Service<ReadTrash>()("Library/trash", {
  ...options,
  args: { owner: Schema.String },
  success: LibraryTrash,
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) => read(owner, (client) => client("LibraryTrash", {}))),
  );
}

export const shownTextBytes = 512 * 1024;

export class FileUnread extends Schema.TaggedError<FileUnread, { readonly brand: unique symbol }>()(
  "FileUnread",
  { cause: Schema.Defect() },
) {}

export class ReadText extends Query.Service<ReadText>()("Library/text", {
  args: { item: Schema.String, version: Schema.Int, path: Schema.String, size: Schema.Int },
  success: Schema.String,
  error: FileUnread,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(
    Effect.map(HttpClient.HttpClient, (http) => {
      const client = HttpClient.filterStatusOk(http);

      return Effect.fnUntraced(
        function* ({ item, version, path, size }) {
          if (size === 0) {
            return "";
          }

          const request = HttpClientRequest.get(libraryFileAddress(item, version, path)).pipe(
            HttpClientRequest.setHeader("range", `bytes=0-${shownTextBytes - 1}`),
          );

          const response = yield* client.execute(request);
          const text = yield* response.text;

          return size > shownTextBytes ? text.slice(0, text.lastIndexOf("\n") + 1) || text : text;
        },
        Effect.timeout("30 seconds"),
        Effect.mapError((cause) => new FileUnread({ cause })),
      );
    }),
  );
}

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
  ]).pipe(Effect.as(Component.noop)),
);

export const refreshTrash = Command.make("Library/refreshTrash", {}, () =>
  ReadTrash.invalidate().pipe(Effect.as(Component.noop)),
);
