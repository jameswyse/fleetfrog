import { Effect, Schema, Stream } from "effect";
import { Mount } from "effect/ui";
import { Sortable } from "effect/ui/kit";

import { holdPageStill } from "#/ui/holdPageStill.ts";

import { ungrouped, type OverviewSection } from "../overview/overviewSections.ts";

import type { Group } from "./groupCommands.ts";

export const GroupDrag = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  over: Schema.NullOr(Schema.String),
});
export type GroupDrag = typeof GroupDrag.Type;

export const DragEvent = Sortable.Event;
export type DragEvent = typeof DragEvent.Type;

const keepAltForSelecting = (lists: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();

      lists.addEventListener(
        "pointerdown",
        (event) => {
          if (event.altKey) {
            event.stopPropagation();
          }
        },
        { capture: true, signal: listening.signal },
      );

      return listening;
    }),
    (listening) => Effect.sync(() => listening.abort()),
  );

function holdPageWhileDragging<E, R>(events: Stream.Stream<DragEvent, E, R>) {
  let release = () => {};

  return events.pipe(
    Stream.tap(({ _tag }) =>
      Effect.sync(() => {
        if (_tag === "Started") {
          release = holdPageStill();
        } else if (_tag === "Dropped" || _tag === "Cancelled") {
          release();
        }
      }),
    ),
    Stream.ensuring(Effect.sync(() => release())),
  );
}

export const TrackGroupDrag = Mount.makeStream(
  "TrackGroupDrag",
  { args: { ...Sortable.TrackDragArgs.fields, holdsPage: Schema.Boolean } },
  (lists: HTMLElement, args, changes) => {
    const drag = Sortable.trackDrag(lists, args, changes);

    return Stream.unwrap(
      Effect.as(keepAltForSelecting(lists), args.holdsPage ? holdPageWhileDragging(drag) : drag),
    );
  },
);

export const followDrag = <M>(options: {
  readonly disabled: boolean;
  readonly holdsPage: boolean;
  readonly onDrag: (event: DragEvent) => M;
  readonly onMove: (id: string, groupId: string | null) => M;
}) =>
  TrackGroupDrag({ disabled: options.disabled, holdsPage: options.holdsPage }).pipe(
    Mount.map((event) =>
      event._tag === "Dropped" && event.to.list !== event.from.list
        ? options.onMove(event.id, event.to.list === ungrouped ? null : event.to.list)
        : options.onDrag(event),
    ),
  );

export const afterDrag =
  (event: DragEvent) =>
  (drag: GroupDrag | null): GroupDrag | null => {
    switch (event._tag) {
      case "Started":
        return { id: event.id, from: event.from.list, over: null };

      case "Over":
        return drag && { ...drag, over: event.to.list === drag.from ? null : event.to.list };

      case "Out":
        return drag && { ...drag, over: null };

      case "Dropped":
      case "Cancelled":
        return null;

      default: {
        const _exhaustive: never = event;

        return _exhaustive;
      }
    }
  };

export function withDropTargets<Item>(
  sections: ReadonlyArray<OverviewSection<Item>>,
  groups: ReadonlyArray<Group>,
  drag: GroupDrag | null,
): ReadonlyArray<OverviewSection<Item>> {
  return drag === null
    ? sections
    : [
        ...sections,
        ...[...groups, null].flatMap((group) =>
          sections.some((section) => section.group === group) ? [] : [{ group, items: [] }],
        ),
      ];
}

export const draggedItem = (id: string) => ({ [Sortable.item]: id });

export const dropGroup = (id: string, drag: GroupDrag | null) => ({
  [Sortable.list]: id,
  "data-drop": drag?.over === id ? "" : undefined,
});

export const draggedClass =
  "z-10 translate-y-(--sortable-drag-y) cursor-grabbing bg-accent-soft! shadow-xl";
