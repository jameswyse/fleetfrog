import { Effect, Schema, Stream } from "effect";
import { Component, Mount } from "effect/ui";
import { SortableList } from "effect/ui/kit";
import { GripVertical } from "lucide";

import { holdPageStill } from "./holdPageStill.ts";
import { Icon } from "./Icon.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

interface Move {
  readonly from: number;
  readonly to: number;
}

export function rearranged<Item>(items: ReadonlyArray<Item>, { from, to }: Move) {
  return items.toSpliced(from, 1).toSpliced(to, 0, ...items.slice(from, from + 1));
}

export const moveAnnouncements = {
  PickedUp: ({ name, place }: { name: string; place: string }) =>
    `${name} picked up, ${place}. Select the destination handle, or use the arrow keys and Enter. Escape cancels.`,
  Moved: ({ name, place }: { name: string; place: string }) => `${name}, ${place}.`,
  Dropped: ({ name, place }: { name: string; place: string }) => `${name} dropped, ${place}.`,
  Cancelled: ({ name, place }: { name: string; place: string }) =>
    `Move cancelled. ${name}, ${place}.`,
};

export const liftedRow = "group-data-moving/row:bg-accent-soft group-data-dragging/row:shadow-xl ";

export const slidingRow =
  "motion-safe:transition-[translate] motion-safe:duration-150 motion-safe:ease-out ";

function dragLayout({ from, to }: Move, index: number) {
  const above = index < from;
  const displaced = above ? index >= to : index <= to;

  if (index === from) {
    return { row: "", content: "" };
  }

  return above
    ? {
        row: "translate-y-1/2",
        content: "[transform:translateY(-50%)] " + (displaced ? "translate-y-full" : ""),
      }
    : {
        row: "-translate-y-1/2",
        content: "[transform:translateY(50%)] " + (displaced ? "-translate-y-full" : ""),
      };
}

const limitDragToList = Mount.make(
  "LimitDragToList",
  { args: { above: Schema.Int, below: Schema.Int } },
  (row: HTMLElement, _args, changes) =>
    changes.pipe(
      Stream.runForEach(({ above, below }) =>
        Effect.sync(() => {
          row.style.setProperty("--rows-above", String(above));
          row.style.setProperty("--rows-below", String(below));
        }),
      ),
      Effect.as(Component.noop),
    ),
);

const keepPageStill = Mount.make("KeepPageStill", {}, () =>
  Effect.acquireUseRelease(
    Effect.sync(holdPageStill),
    () => Effect.never,
    (release) => Effect.sync(release),
  ).pipe(Effect.as(Component.noop)),
);

const dragByHandle = Mount.make("DragByHandle", {}, (row: HTMLElement) =>
  Effect.callback<typeof Component.noop>((_resume, signal) => {
    row.addEventListener(
      "pointerdown",
      (event) => {
        if (
          event.pointerType === "mouse" &&
          event.button === 0 &&
          event.target instanceof Element &&
          !event.target.closest("[data-sortable-handle]")
        ) {
          event.stopPropagation();
        }
      },
      { signal },
    );
  }),
);

export interface SortableRow<Id extends string, M, R> {
  readonly id: Id;
  readonly name: string;
  readonly content: View.Children<M, R>;
}

export function SortableRows<Id extends string, M, R = never>(
  h: Html.H<M>,
  options: {
    readonly rows: ReadonlyArray<SortableRow<Id, M, R>>;
    readonly className: string;
    readonly disabled?: boolean;
    readonly revision?: number;
    readonly dragFrom?: "handle" | "row";
    readonly scrollPage?: boolean;
    readonly listClass: string;
    readonly rowClass: string;
    readonly heading: (movingByHandle: string | null) => View.Children<M, R>;
    readonly onOrder: (order: ReadonlyArray<Id>) => M;
  },
) {
  const { rows, className, listClass, rowClass, heading, onOrder } = options;
  const ids = rows.map(({ id }) => id);
  const handleId = (id: Id) => (options.revision === undefined ? id : `${options.revision}:${id}`);
  const several = rows.length > 1;
  const handleOnly = options.dragFrom === "handle";
  const rowContent = handleOnly && several ? h.div.onMount(dragByHandle()) : h.div;
  const nameOf = (id: string) => rows.find((row) => handleId(row.id) === id)?.name ?? "";
  const handle = h.button.forward((node) => node.attr("style", undefined));

  return SortableList(h, {
    props: { items: ids.map(handleId), disabled: !several || options.disabled === true },
    onEmit: (move) => onOrder(rearranged(ids, move)),
    view: (sortable) => {
      const { moving, dragging, announcement } = sortable;

      return h.div.class(className).children(
        ...heading(moving !== undefined && !dragging ? nameOf(moving.id) : null),
        sortable
          .list(options.scrollPage ? h.ul : h.ul.onMount(keepPageStill()))
          .class(
            listClass +
              (dragging
                ? " bg-fill before:fixed before:inset-0 before:z-20 before:cursor-grabbing"
                : ""),
          )
          .children(
            rows.map(({ id, name, content }, index) => {
              const layout =
                moving !== undefined && dragging
                  ? dragLayout(moving, index)
                  : { row: "", content: "" };

              return sortable
                .item({ element: h.li, id: handleId(id) })
                .key(id)
                .onMount(limitDragToList({ above: index, below: rows.length - 1 - index }))
                .class(
                  "group/row relative has-focus-visible:z-10 data-dragging:z-10 data-dragging:translate-y-[clamp(-100%*var(--rows-above),var(--sortable-drag-y),100%*var(--rows-below))] " +
                    (dragging
                      ? layout.row
                      : "data-drop-position:before:absolute data-drop-position:before:inset-x-0 data-drop-position:before:z-20 data-drop-position:before:h-0.5 data-drop-position:before:bg-accent data-[drop-position=after]:before:-bottom-px data-[drop-position=before]:before:-top-px"),
                )
                .children(
                  rowContent
                    .class(
                      `flex items-center rounded-lg bg-surface ${liftedRow}${rowClass} ` +
                        (several ? "ps-1 " : "ps-3 ") +
                        (several && !handleOnly ? "cursor-grab " : "") +
                        (dragging ? slidingRow + layout.content : ""),
                    )
                    .children(
                      several &&
                        sortable
                          .handle({ element: handle, id: handleId(id) })
                          .disabled(false)
                          .attr("aria-disabled", options.disabled ? "true" : undefined)
                          .attr("aria-label", `Move ${name}`)
                          .class(
                            "grid size-9 shrink-0 cursor-grab touch-none place-items-center rounded-md text-ink-muted select-none hover:bg-surface-raised hover:text-ink",
                          )
                          .children(Icon(h, GripVertical)),
                      ...content,
                    ),
                );
            }),
          ),
        sortable.status(h.p.class("sr-only")).children(
          announcement === undefined ||
            options.disabled ||
            (announcement._tag === "Dropped" && options.revision !== undefined)
            ? ""
            : moveAnnouncements[announcement._tag]({
                name: nameOf(announcement.id),
                place: `position ${announcement.position} of ${announcement.count}`,
              }),
        ),
      );
    },
  });
}
