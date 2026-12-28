import { DateTime, Effect, Option, Redacted, Schedule, Schema, Stream } from "effect";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { pushed } from "#/rpc/pushed.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  ConversationPage,
  EventBody,
  HistoryRead,
  LastCommand,
  EditedFiles,
  PromptSteps,
  PromptTotals,
  SessionCounts,
  SessionId,
  SessionList,
  SessionMatches,
  SessionOrder,
  SessionOutline,
  StartedTotals,
  isLongEnoughToSearch,
} from "@fleetfrog/protocol/domain/history";

import type { RpcClientError } from "effect/rpc";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";
import type { ListedSession } from "@fleetfrog/protocol/domain/history";

export const SearchText = Schema.Redacted(Schema.String);

export const FoundText = Schema.Struct({
  offset: Count,
  length: Schema.UndefinedOr(Count),
});
export type FoundText = typeof FoundText.Type;

const listed = HistoryRead.Sessions.fields;

export const SessionFilter = Schema.Struct({
  projects: listed.projects,
  machines: listed.machines,
  tools: listed.tools,
  startedBy: listed.startedBy,
  activeFrom: listed.activeFrom,
  activeTo: listed.activeTo,
  edited: listed.edited,
  folder: listed.folder,
  repository: listed.repository,
});
export type SessionFilter = typeof SessionFilter.Type;

const { ordinal } = HistoryRead.Event.fields;
const reader = { owner: Schema.String, purges: Count };
const session = { ...reader, session: SessionId };
const options = { error: ClientError, staleTime: "30 seconds", idleTimeToLive: 0 } as const;

export const ListedBy = Schema.Struct({
  ...reader,
  text: SearchText,
  filter: SessionFilter,
  order: SessionOrder,
});

const ListedPage = Schema.Struct({ ...SessionList.fields, listing: ListedBy });
export type ListedPage = typeof ListedPage.Type;

const read = <A>(
  owner: string,
  call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
) => OwnerClient.use((api) => api.request(owner, call));

export function isSearchable(text: typeof SearchText.Type) {
  return isLongEnoughToSearch(Redacted.value(text).trim());
}

export function lengthOf(text: typeof SearchText.Type) {
  return Array.from(Redacted.value(text).trim()).length;
}

function phrase(text: typeof SearchText.Type) {
  return isSearchable(text) ? { text: Redacted.value(text).trim() } : {};
}

export const Day = Schema.Struct({ today: Schema.String, zone: Schema.TimeZone });
export type Day = typeof Day.Type;

export class Today extends Query.StreamService<Today>()("Sessions/today", {
  args: {},
  success: Day,
}) {
  static readonly layer = this.toLayer(() => {
    const zone = DateTime.zoneMakeLocal();

    return Stream.fromEffect(DateTime.now).pipe(
      Stream.repeat(Schedule.spaced("30 seconds")),
      Stream.map((now) => calendarDay(now, zone)),
      Stream.changes,
      Stream.map((today) => ({ today, zone })),
    );
  });
}

export class Purges extends Query.Service<Purges>()("Sessions/purges", {
  ...options,
  ...pushed,
  reactivityKeys: () => ["sessions"],
  args: { owner: Schema.String },
  success: Count,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner }) => read(owner, (client) => client("PurgeCount", {}))),
  );
}

export class TypedText extends Query.Service<TypedText>()("Sessions/typedText", {
  args: { text: SearchText },
  success: SearchText,
  staleTime: "Infinity",
  idleTimeToLive: 0,
}) {
  static readonly layer = this.toLayer(({ text }) => Effect.succeed(text));
}

const sessionPages = {
  page: SessionList,
  items: (page: typeof SessionList.Type) => page.sessions,
  key: ({ conversation }: ListedSession) => conversation,
  cursor: Schema.String,
  next: ({ before }: typeof SessionList.Type) => Option.fromNullishOr(before),
};

const readSessions = (
  owner: string,
  request: SessionFilter & { readonly text?: string; readonly order?: SessionOrder },
  cursor: Option.Option<string>,
) =>
  read(owner, (client) =>
    client("Sessions", {
      ...request,
      ...(Option.isSome(cursor) && { before: cursor.value }),
    }),
  );

export class ListSessions extends Query.InfiniteService<ListSessions>()("Sessions/list", {
  ...options,
  ...sessionPages,
  page: ListedPage,
  args: ListedBy.fields,
  ...pushed,
  reactivityKeys: () => ["sessions"],
}) {
  static readonly layer = this.toLayer(
    stayRefused((listing, cursor) => {
      const { owner, text, filter, order } = listing;

      return readSessions(owner, { ...filter, ...phrase(text), order }, cursor).pipe(
        Effect.map((page) => ({ ...page, listing })),
      );
    }),
  );
}

export class LastSuccessfulCommand extends Query.Service<LastSuccessfulCommand>()(
  "Sessions/lastCommand",
  {
    ...options,
    args: { ...ListedBy.fields, words: SessionList.fields.words },
    success: Schema.Struct({ listing: ListedBy, command: Schema.NullOr(LastCommand) }),
    ...pushed,
    reactivityKeys: () => ["sessions"],
  },
) {
  static readonly layer = this.toLayer(
    stayRefused(({ words, ...listing }) =>
      read(listing.owner, (client) =>
        client("LastSuccessfulCommand", {
          ...(words && { words }),
          ...listing.filter,
          ...phrase(listing.text),
        }),
      ).pipe(Effect.map((command) => ({ listing, command }))),
    ),
  );
}

export class ListStarted extends Query.InfiniteService<ListStarted>()("Sessions/started", {
  ...options,
  ...sessionPages,
  ...pushed,
  idleTimeToLive: "1 hour",
  args: { owner: Schema.String, session: SessionId, filter: SessionFilter },
  reactivityKeys: () => ["sessions"],
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: startedBy, filter }, cursor) =>
      readSessions(owner, { ...filter, startedBy }, cursor),
    ),
  );
}

export class CountSessions extends Query.Service<CountSessions>()("Sessions/counts", {
  ...options,
  args: {
    ...reader,
    text: SearchText,
    activeFrom: listed.activeFrom,
    activeTo: listed.activeTo,
    edited: listed.edited,
    folder: listed.folder,
    repository: listed.repository,
    fromList: SessionCounts,
  },
  success: SessionCounts,
  ...pushed,
  reactivityKeys: () => ["sessions"],
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, purges: _, fromList, ...during }) =>
      fromList === null
        ? read(owner, (client) => client("SessionCounts", { ...during, ...phrase(text) }))
        : Effect.succeed(fromList),
    ),
  );
}

export class ReadOutline extends Query.Service<ReadOutline>()("Sessions/outline", {
  ...options,
  args: session,
  success: SessionOutline,
  staleTime: 0,
  refetchInterval: "30 seconds",
  reactivityKeys: () => ["sessions", "saves"],
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id }) =>
      read(owner, (client) => client("Outline", { session: id })),
    ),
  );
}

export class ReadConversation extends Query.InfiniteService<ReadConversation>()(
  "Sessions/conversation",
  {
    ...options,
    args: { ...session, from: ordinal },
    page: ConversationPage,
    items: (page) => page.entries,
    key: (entry) => String(entry.ordinal),
    cursor: ordinal,
    next: ({ next }) => Option.fromNullishOr(next),
  },
) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id, from }, cursor) =>
      read(owner, (client) =>
        client("Conversation", { session: id, from: Option.getOrElse(cursor, () => from) }),
      ),
    ),
  );
}

export class ReadEditedFiles extends Query.Service<ReadEditedFiles>()("Sessions/editedFiles", {
  ...options,
  args: session,
  success: EditedFiles,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id }) =>
      read(owner, (client) => client("EditedFiles", { session: id })),
    ),
  );
}

export class ReadPromptTotals extends Query.Service<ReadPromptTotals>()("Sessions/promptTotals", {
  ...options,
  args: session,
  success: PromptTotals,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id }) =>
      read(owner, (client) => client("PromptTotals", { session: id })),
    ),
  );
}

export class ReadStartedTotals extends Query.Service<ReadStartedTotals>()(
  "Sessions/startedTotals",
  {
    ...options,
    args: session,
    success: StartedTotals,
    ...pushed,
    reactivityKeys: () => ["sessions"],
  },
) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id }) =>
      read(owner, (client) => client("StartedTotals", { session: id })),
    ),
  );
}

export class ReadPromptSteps extends Query.Service<ReadPromptSteps>()("Sessions/promptSteps", {
  ...options,
  args: { ...session, at: ordinal },
  success: PromptSteps,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id, at }) =>
      read(owner, (client) => client("PromptSteps", { session: id, at })),
    ),
  );
}

export class FindInSession extends Query.Service<FindInSession>()("Sessions/find", {
  ...options,
  args: { ...session, text: SearchText },
  success: SessionMatches,
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id, text }) =>
      read(owner, (client) =>
        client("SessionMatches", { session: id, text: Redacted.value(text).trim() }),
      ),
    ),
  );
}

const EventWindow = Schema.Struct({ ...EventBody.fields, offset: ordinal, size: Count });

export class ReadEvent extends Query.InfiniteService<ReadEvent>()("Sessions/event", {
  ...options,
  staleTime: "Infinity",
  args: { ...session, ordinal, start: ordinal, size: Count },
  page: EventWindow,
  items: (page) => [page],
  key: ({ offset }) => String(offset),
  cursor: ordinal,
  next: ({ offset, size, length }) =>
    offset + size < length ? Option.some(offset + size) : Option.none(),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id, ordinal: event, start, size }, cursor) => {
      const offset = Option.getOrElse(cursor, () => start);

      return read(owner, (client) =>
        client("Event", { session: id, ordinal: event, offset, size }),
      ).pipe(Effect.map((window) => ({ ...window, offset, size })));
    }),
  );
}

export const refreshSessions = Command.make("Sessions/refresh", {}, () =>
  Effect.all([
    Purges.invalidate(),
    ListSessions.invalidate(),
    LastSuccessfulCommand.invalidate(),
    ListStarted.invalidate(),
    CountSessions.invalidate(),
  ]).pipe(Effect.as(Component.noop)),
);

export const refreshOutline = Command.make("Sessions/refreshOutline", {}, () =>
  ReadOutline.invalidate().pipe(Effect.as(Component.noop)),
);

export const refreshEditedFiles = Command.make("Sessions/refreshEditedFiles", {}, () =>
  ReadEditedFiles.invalidate().pipe(Effect.as(Component.noop)),
);

export const invalidateConversation = Effect.suspend(() =>
  Effect.all([
    ReadConversation.invalidate(),
    FindInSession.invalidate(),
    ReadPromptTotals.invalidate(),
    ReadPromptSteps.invalidate(),
    ReadStartedTotals.invalidate(),
  ]),
);

export const refreshReader = Command.make("Sessions/refreshReader", {}, () =>
  Effect.all([ReadOutline.invalidate(), invalidateConversation]).pipe(Effect.as(Component.noop)),
);
