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

const headingPrefix = "heading:";

const groupOfHeading = (id: string) =>
  id.startsWith(headingPrefix) ? id.slice(headingPrefix.length) : null;

const dragsHeading = (drag: GroupDrag | null) => drag !== null && groupOfHeading(drag.id) !== null;

export const DragEvent = Sortable.Event;
export type DragEvent = typeof DragEvent.Type;

const keepAltForSelecting = (lists: HTMLElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();
      const capture = { capture: true, signal: listening.signal };
      let selecting: PointerEvent | undefined;
      let selected = false;

      lists.addEventListener(
        "pointerdown",
        (event) => {
          selected = false;
          selecting = event.altKey ? event : undefined;

          if (selecting) {
            event.stopPropagation();
          }
        },
        capture,
      );

      window.addEventListener(
        "pointerup",
        (event) => {
          const start = selecting;

          if (start?.pointerId !== event.pointerId) {
            return;
          }

          selecting = undefined;
          const selection = window.getSelection();

          if (
            selection?.isCollapsed &&
            start.target instanceof HTMLElement &&
            start.target.hasAttribute("data-select-label") &&
            Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) >= 4
          ) {
            selection.selectAllChildren(start.target);
          }

          selected = selection?.isCollapsed === false;
        },
        capture,
      );

      window.addEventListener(
        "click",
        (event) => {
          if (selected && event.detail > 0 && event.composedPath().includes(lists)) {
            event.preventDefault();
            event.stopPropagation();
          }
        },
        capture,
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

const TrackGroupDragArgs = Schema.Struct({
  ...Sortable.TrackDragArgs.fields,
  holdsPage: Schema.Boolean,
});
type TrackGroupDragArgs = typeof TrackGroupDragArgs.Type;

export function trackGroupDrag(
  lists: HTMLElement,
  args: TrackGroupDragArgs,
  changes?: Stream.Stream<TrackGroupDragArgs>,
) {
  const drag = Sortable.trackDrag(lists, args, changes);

  return Stream.unwrap(
    Effect.as(keepAltForSelecting(lists), args.holdsPage ? holdPageWhileDragging(drag) : drag),
  );
}

export const TrackGroupDrag = Mount.makeStream(
  "TrackGroupDrag",
  { args: TrackGroupDragArgs },
  trackGroupDrag,
);

export const followDrag = <M>(options: {
  readonly disabled: boolean;
  readonly holdsPage: boolean;
  readonly onDrag: (event: DragEvent) => M;
  readonly onMove: (id: string, groupId: string | null) => M;
  readonly onArrange: (groupId: string, target: string) => M;
}) =>
  TrackGroupDrag({ disabled: options.disabled, holdsPage: options.holdsPage }).pipe(
    Mount.map((event) => {
      if (event._tag !== "Dropped" || event.to.list === event.from.list) {
        return options.onDrag(event);
      }

      const target = event.to.list;
      const heading = groupOfHeading(event.id);

      if (heading === null) {
        return options.onMove(event.id, target === ungrouped ? null : target);
      }

      return target === ungrouped ? options.onDrag(event) : options.onArrange(heading, target);
    }),
  );

export const afterDrag =
  (event: DragEvent) =>
  (drag: GroupDrag | null): GroupDrag | null => {
    switch (event._tag) {
      case "Started":
        return { id: event.id, from: event.from.list, over: null };

      case "Over":
        return (
          drag && {
            ...drag,
            over:
              event.to.list === drag.from || (dragsHeading(drag) && event.to.list === ungrouped)
                ? null
                : event.to.list,
          }
        );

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
  return drag === null || dragsHeading(drag)
    ? sections
    : [
        ...sections,
        ...[...groups, null].flatMap((group) =>
          sections.some((section) => section.group === group)
            ? []
            : [{ group, items: [], onlyTakesDrops: true }],
        ),
      ];
}

export const draggedItem = (id: string) => ({ [Sortable.item]: id });

export const draggedHeading = (groupId: string) => draggedItem(headingPrefix + groupId);

export const isDraggedHeading = (groupId: string, drag: GroupDrag | null) =>
  drag?.id === headingPrefix + groupId;

export const dropGroup = (id: string, drag: GroupDrag | null) => ({
  [Sortable.list]: id,
  "data-drop": drag?.over === id ? "" : undefined,
});

export const dropHeadings = (id: string, drag: GroupDrag | null) =>
  drag === null || dragsHeading(drag) ? dropGroup(id, drag) : {};

export const draggedClass =
  "relative z-10 translate-y-(--sortable-drag-y) cursor-grabbing bg-accent-soft! shadow-xl";

export const draggedAcross = draggedClass + " translate-x-(--sortable-drag-x)";

export const holdsLiftedRow = (drag: GroupDrag | null) => drag !== null && "overflow-y-clip";
