import { DateTime, Effect, Option, Redacted, Schedule, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query } from "effect/ui";

import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { stayRefused } from "#/rpc/stayRefused.ts";
import { calendarDay } from "@fleetfrog/protocol/domain/calendarDay";
import { Count } from "@fleetfrog/protocol/domain/count";
import {
  ConversationPage,
  EventBody,
  HistoryRead,
  PromptSteps,
  PromptTotals,
  SessionCounts,
  SessionId,
  SessionList,
  SessionMatches,
  SessionOutline,
  isLongEnoughToSearch,
  windowSize,
} from "@fleetfrog/protocol/domain/history";

import type { RpcClientError } from "effect/rpc";

import type { Client } from "@fleetfrog/protocol/dashboard/clientApi";

export const SearchText = Schema.Redacted(Schema.String);

const listed = HistoryRead.Sessions.fields;

export const SessionFilter = Schema.Struct({
  projects: listed.projects,
  machines: listed.machines,
  tools: listed.tools,
  subagents: listed.subagents,
  from: listed.from,
  to: listed.to,
});
export type SessionFilter = typeof SessionFilter.Type;

const { ordinal } = HistoryRead.Event.fields;
const reader = { owner: Schema.String, purges: Count };
const session = { ...reader, session: SessionId };
const options = { error: ClientError, staleTime: "30 seconds", idleTimeToLive: 0 } as const;

const read = <A>(
  owner: string,
  call: (client: Client) => Effect.Effect<A, ClientError | RpcClientError.RpcClientError>,
) => OwnerClient.use((api) => api.request(owner, call));

export function isSearchable(text: typeof SearchText.Type) {
  return isLongEnoughToSearch(Redacted.value(text).trim());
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
  staleTime: 0,
  refetchInterval: "5 seconds",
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

export class ListSessions extends Query.InfiniteService<ListSessions>()("Sessions/list", {
  ...options,
  args: { ...reader, text: SearchText, filter: SessionFilter },
  page: SessionList,
  items: (page) => page.sessions,
  key: ({ session: id }) => id,
  cursor: Schema.String,
  next: ({ before }) => Option.fromNullishOr(before),
  refetchInterval: (result, { text }) =>
    AsyncResult.isSuccess(result) && (isSearchable(text) || result.value.length > 1)
      ? undefined
      : "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, filter }, cursor) =>
      read(owner, (client) =>
        client("Sessions", {
          ...filter,
          ...phrase(text),
          ...(Option.isSome(cursor) && { before: cursor.value }),
        }),
      ),
    ),
  );
}

export class CountSessions extends Query.Service<CountSessions>()("Sessions/counts", {
  ...options,
  args: {
    ...reader,
    text: SearchText,
    from: listed.from,
    to: listed.to,
    subagents: listed.subagents,
  },
  success: SessionCounts,
  refetchInterval: (result, { text }) =>
    isSearchable(text) && AsyncResult.isSuccess(result) ? undefined : "30 seconds",
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, text, purges: _, ...during }) =>
      read(owner, (client) => client("SessionCounts", { ...during, ...phrase(text) })),
    ),
  );
}

export class ReadOutline extends Query.Service<ReadOutline>()("Sessions/outline", {
  ...options,
  args: session,
  success: SessionOutline,
  refetchInterval: "30 seconds",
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

const EventWindow = Schema.Struct({ ...EventBody.fields, offset: ordinal });

export class ReadEvent extends Query.InfiniteService<ReadEvent>()("Sessions/event", {
  ...options,
  staleTime: "Infinity",
  args: { ...session, ordinal, start: ordinal },
  page: EventWindow,
  items: (page) => [page],
  key: ({ offset }) => String(offset),
  cursor: ordinal,
  next: ({ offset, length }) =>
    offset + windowSize < length ? Option.some(offset + windowSize) : Option.none(),
}) {
  static readonly layer = this.toLayer(
    stayRefused(({ owner, session: id, ordinal: event, start }, cursor) => {
      const offset = Option.getOrElse(cursor, () => start);

      return read(owner, (client) => client("Event", { session: id, ordinal: event, offset })).pipe(
        Effect.map((window) => ({ ...window, offset })),
      );
    }),
  );
}

export const refreshSessions = Command.make("Sessions/refresh", {}, () =>
  Effect.all([ListSessions.invalidate(), CountSessions.invalidate()]).pipe(
    Effect.as(Component.noop),
  ),
);

export const invalidateConversation = Effect.suspend(() =>
  Effect.all([
    ReadConversation.invalidate(),
    FindInSession.invalidate(),
    ReadPromptTotals.invalidate(),
    ReadPromptSteps.invalidate(),
  ]),
);

export const refreshReader = Command.make("Sessions/refreshReader", {}, () =>
  Effect.all([ReadOutline.invalidate(), invalidateConversation]).pipe(Effect.as(Component.noop)),
);
