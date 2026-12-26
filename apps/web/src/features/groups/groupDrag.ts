import { Schema } from "effect";
import { Mount } from "effect/ui";
import { Sortable } from "effect/ui/kit";

import { ungrouped } from "../overview/overviewSections.ts";

export const GroupDrag = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  over: Schema.NullOr(Schema.String),
});
export type GroupDrag = typeof GroupDrag.Type;

export const DragEvent = Sortable.Event;
export type DragEvent = typeof DragEvent.Type;

export const followDrag = <M>(options: {
  readonly disabled: boolean;
  readonly onDrag: (event: DragEvent) => M;
  readonly onMove: (id: string, groupId: string | null) => M;
}) =>
  Sortable.TrackDrag({ disabled: options.disabled }).pipe(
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

export const draggedItem = (id: string) => ({ [Sortable.item]: id });

export const dropGroup = (id: string, drag: GroupDrag | null) => ({
  [Sortable.list]: id,
  "data-drop": drag?.over === id ? "" : undefined,
});

export const draggedClass =
  "z-10 translate-y-(--sortable-drag-y) cursor-grabbing bg-accent-soft shadow-xl";
