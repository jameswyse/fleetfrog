import { Equal, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";

import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionList } from "@fleetfrog/protocol/domain/history";

import { ListedBy, type Day, type SessionFilter } from "./sessionQueries.ts";
import { dayOf } from "./sessionsView.ts";

import type { ListedSession, SessionOrder } from "@fleetfrog/protocol/domain/history";

import type { listArgs } from "./sessionList.ts";

interface LoadedList {
  readonly pages: ReadonlyArray<
    typeof SessionList.Type & { readonly listing?: typeof ListedBy.Type }
  >;
  readonly items: ReadonlyArray<ListedSession>;
}

export const Positions = Schema.Struct({
  pages: Count,
  sessions: SessionList.fields.sessions,
});

export const HeldRows = Schema.Struct({ listing: ListedBy, ...Positions.fields });
type HeldRows = typeof HeldRows.Type;

const orderedAt = ({ startedAt, activeAt }: ListedSession, order: SessionOrder) =>
  (order === "active" ? activeAt : startedAt) ?? "";

export function keptRows(
  sessions: HeldRows["sessions"],
  { pages, items }: LoadedList,
  order: SessionOrder,
) {
  const end = pages.at(-1)?.before?.split("/");
  const latest = new Map(items.map((item) => [item.conversation, item]));

  const isFurtherDown = (session: ListedSession) => {
    if (end === undefined) {
      return false;
    }

    const at = orderedAt(session, order);
    const [endAt = "", endSession = ""] = end;

    return at === endAt ? session.session > endSession : at < endAt;
  };

  return sessions.flatMap((placed) => {
    const item = latest.get(placed.conversation) ?? (isFurtherDown(placed) ? placed : null);

    return item === null ? [] : [{ item, placed }];
  });
}

export function holdPositions(
  previous: typeof Positions.Type | null,
  list: LoadedList,
  order: SessionOrder,
) {
  const pages = list.pages.length;

  const kept =
    previous &&
    keptRows(previous.sessions, list, order).map(({ item, placed }) => ({
      ...item,
      startedAt: placed.startedAt,
      activeAt: placed.activeAt,
    }));

  if (!previous || !kept?.length) {
    return { pages, sessions: list.items };
  }

  const placed = new Set(kept.map(({ conversation }) => conversation));

  const added = list.pages
    .slice(previous.pages)
    .flatMap((page) => page.sessions.filter(({ conversation }) => !placed.has(conversation)));

  return { pages, sessions: [...kept, ...added] };
}

export function holdRows(
  held: HeldRows | null,
  listing: ReturnType<typeof listArgs>,
  sessions: AsyncResult.AsyncResult<LoadedList, unknown>,
): HeldRows | null {
  if (listing === undefined || !AsyncResult.isSuccess(sessions)) {
    return held;
  }

  const previous = held && Equal.equals(held.listing, listing) ? held : null;

  if (sessions.waiting && !Equal.equals(sessions.value.pages[0]?.listing, listing)) {
    return null;
  }

  return { listing, ...holdPositions(previous, sessions.value, listing.order) };
}

function byDay(
  rows: ReadonlyArray<{ readonly item: ListedSession; readonly placed: ListedSession }>,
  order: SessionOrder,
  { zone }: Day,
) {
  const days = Map.groupBy(rows, ({ placed }) => dayOf(orderedAt(placed, order), zone));

  return [...days].map(([date, dated]) => ({ date, items: dated.map(({ item }) => item) }));
}

export const narrowRows = (
  rows: ReadonlyArray<ListedSession>,
  { projects, machines, tools, activeFrom, activeTo }: SessionFilter,
) =>
  rows.filter(
    ({ project, machine, tool, startedAt, activeAt }) =>
      (projects?.includes(project) ?? true) &&
      (machines?.some((id) => id === machine) ?? true) &&
      (tools?.includes(tool) ?? true) &&
      (activeFrom === undefined || (activeAt !== null && activeAt >= activeFrom)) &&
      (activeTo === undefined || (startedAt !== null && startedAt < activeTo)),
  );

export function narrowSections(sections: ReturnType<typeof byDay>, filter: SessionFilter) {
  return sections
    .map(({ date, items }) => ({ date, items: narrowRows(items, filter) }))
    .filter(({ items }) => items.length > 0);
}

export function arrangeRows(
  held: HeldRows | null,
  list: LoadedList,
  order: SessionOrder,
  day: Day,
) {
  return byDay(keptRows(held?.sessions ?? list.items, list, order), order, day);
}
