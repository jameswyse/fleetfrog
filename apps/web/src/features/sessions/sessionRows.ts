import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { SessionList } from "@fleetfrog/protocol/domain/history";

import { ListedBy, type Day } from "./sessionQueries.ts";
import { dayOf } from "./sessionsView.ts";

import type { ListedSession, SessionOrder } from "@fleetfrog/protocol/domain/history";

import type { listArgs } from "./sessionList.ts";

interface LoadedList {
  readonly pages: ReadonlyArray<typeof SessionList.Type>;
  readonly items: ReadonlyArray<ListedSession>;
}

export const HeldRows = Schema.Struct({
  listing: ListedBy,
  sessions: SessionList.fields.sessions,
});
type HeldRows = typeof HeldRows.Type;

export function loadedRows(
  listing: ReturnType<typeof listArgs>,
  sessions: AsyncResult.AsyncResult<LoadedList, unknown>,
): HeldRows | null {
  return listing === undefined || !AsyncResult.isSuccess(sessions) || sessions.waiting
    ? null
    : { listing, sessions: sessions.value.pages[0]?.sessions ?? [] };
}

export function keepHeld(held: HeldRows | null, loaded: HeldRows | null) {
  if (held === null || loaded === null) {
    return held ?? loaded;
  }

  const fetched = new Set(loaded.sessions.map(({ conversation }) => conversation));

  return Equal.equals(held.listing, loaded.listing) &&
    held.sessions.some(({ conversation }) => fetched.has(conversation))
    ? held
    : loaded;
}

const orderedAt = ({ startedAt, activeAt }: ListedSession, order: SessionOrder) =>
  (order === "active" ? activeAt : startedAt) ?? "";

function placeRows(held: HeldRows | null, { pages, items }: LoadedList, order: SessionOrder) {
  const first = pages[0]?.sessions ?? [];
  const last = pages.at(-1)?.before ? items.at(-1) : undefined;
  const latest = new Map(items.map((item) => [item.conversation, item]));
  const own = (item: ListedSession) => ({ item, placed: item });

  const isFurtherDown = (session: ListedSession) =>
    last !== undefined && orderedAt(session, order) <= orderedAt(last, order);

  const kept = (held?.sessions ?? first).flatMap((placed) => {
    const item = latest.get(placed.conversation) ?? (isFurtherDown(placed) ? placed : null);

    return item === null ? [] : [{ item, placed }];
  });

  const placed = new Set(kept.map(({ item }) => item.conversation));
  const later = items.slice(first.length).filter(({ conversation }) => !placed.has(conversation));

  return { latest: first.map(own), kept, later: later.map(own) };
}

export function orderedRows(held: HeldRows | null, list: LoadedList, order: SessionOrder) {
  const { kept, later } = placeRows(held, list, order);

  return [...kept, ...later].map(({ item }) => item);
}

function byDay(
  rows: ReadonlyArray<{ readonly item: ListedSession; readonly placed: ListedSession }>,
  order: SessionOrder,
  { zone }: Day,
) {
  const days = Map.groupBy(rows, ({ placed }) => dayOf(orderedAt(placed, order), zone));

  return [...days].map(([date, dated]) => ({ date, items: dated.map(({ item }) => item) }));
}

const places = (sections: ReturnType<typeof byDay>) =>
  sections.map(({ date, items }) => ({ date, items: items.map((item) => item.conversation) }));

export function arrangeRows(
  held: HeldRows | null,
  list: LoadedList,
  order: SessionOrder,
  day: Day,
) {
  const { latest, kept, later } = placeRows(held, list, order);

  return {
    sections: byDay([...kept, ...later], order, day),
    outdated: !Equal.equals(places(byDay(kept, order, day)), places(byDay(latest, order, day))),
  };
}
