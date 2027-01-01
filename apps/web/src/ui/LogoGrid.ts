import { Effect, Queue, Schema, Stream } from "effect";
import { Mount, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { searchLogos } from "@fleetfrog/protocol/domain/logoSearch";

import { IconArt } from "./machineIcons/MachineIcon.ts";

const VisibleRows = Schema.Struct({
  columns: Schema.Int,
  focused: Schema.Int,
  first: Schema.Int,
  end: Schema.Int,
});

const rowHeight = 6.5;

const watchRows = Mount.makeStream("LogoRows", { args: {} }, (grid: HTMLElement) =>
  Stream.callback<typeof VisibleRows.Type>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const measure = () => {
          const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
          const height = rem * rowHeight;
          Queue.offerUnsafe(queue, {
            focused: Number(grid.querySelector("input:focus")?.ariaPosInSet ?? 0) - 1,
            columns: Math.max(1, Math.floor(grid.clientWidth / (6.25 * rem))),
            first: Math.floor(grid.scrollTop / height),
            end: Math.ceil((grid.scrollTop + grid.clientHeight - rem * 0.5) / height),
          });
        };

        const reveal = (event: FocusEvent) => {
          if (event.target instanceof HTMLInputElement) {
            event.target.closest("label")?.scrollIntoView({ block: "nearest" });
          }
        };

        let pending: MutationObserver | undefined;

        const navigate = (event: KeyboardEvent) => {
          const { target, key } = event;

          if (
            !(target instanceof HTMLInputElement) ||
            event.altKey ||
            event.metaKey ||
            event.ctrlKey
          ) {
            return;
          }

          const current = Number(target.ariaPosInSet);
          const count = Number(target.ariaSetSize);
          const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
          const columns = Math.max(1, Math.floor(grid.clientWidth / (6.25 * rem)));
          const rows = Math.max(1, Math.floor(grid.clientHeight / (rowHeight * rem)));
          const page = rows * columns;

          const positions = new Map([
            ["PageDown", Math.min(count, current + page)],
            ["PageUp", Math.max(1, current - page)],
            ["Home", 1],
            ["End", count],
            ["ArrowRight", current === count ? 1 : current + 1],
            ["ArrowDown", current === count ? 1 : current + 1],
            ["ArrowLeft", current === 1 ? count : current - 1],
            ["ArrowUp", current === 1 ? count : current - 1],
          ]);

          const position = positions.get(key);

          if (position === undefined) {
            return;
          }

          event.preventDefault();
          pending?.disconnect();

          const focus = () => {
            const radio = grid.querySelector<HTMLInputElement>(
              `input[aria-posinset="${position}"]`,
            );

            if (radio) {
              pending?.disconnect();
              radio.focus({ preventScroll: true });

              if (key.startsWith("Arrow")) {
                radio.click();
              }
            }

            return radio;
          };

          if (!focus()) {
            pending = new MutationObserver(focus);
            pending.observe(grid, { childList: true, subtree: true });
            grid.scrollTop = Math.floor((position - 1) / columns) * rowHeight * rem;
            measure();
          }
        };

        const observer = new ResizeObserver(measure);
        observer.observe(grid);
        grid.addEventListener("scroll", measure);
        grid.addEventListener("keydown", navigate);
        grid.addEventListener("focusin", reveal);
        measure();

        return () => {
          observer.disconnect();
          pending?.disconnect();
          grid.removeEventListener("keydown", navigate);
          grid.removeEventListener("scroll", measure);
          grid.removeEventListener("focusin", reveal);
        };
      }),
      (stop) => Effect.sync(stop),
    ),
  ).pipe(
    Stream.changesWith(
      (a, b) =>
        a.first === b.first &&
        a.end === b.end &&
        a.columns === b.columns &&
        a.focused === b.focused,
    ),
  ),
);

const Chosen = UiSchema.TaggedEnum({ Chosen: { name: Schema.String } });

const Message = UiSchema.TaggedEnum({
  Measured: { window: VisibleRows },
  Chose: { name: Schema.String },
});

export const LogoGrid = Html.component({
  name: "LogoGrid",
  props: Schema.Struct({
    query: Schema.String,
    current: Schema.NullOr(Schema.String),
    disabled: Schema.Boolean,
  }),
  model: Schema.Struct({ initial: Schema.NullOr(Schema.String), window: VisibleRows }),
  message: Message,
  events: Chosen,
}).make({
  init: ({ props }) => ({
    initial: props.current,
    window: { columns: 1, first: 0, end: 0, focused: -1 },
  }),
  update: {
    Measured: ($, { window }) => $.evolve({ window }),
    Chose: ($, { name }) => $.emit(Chosen.Chosen({ name })),
  },
  view: (h, { initial, window: { columns, first, end, focused } }) => {
    const { query, current, disabled } = h.props;
    const results = searchLogos(query);
    const pinned = !query && initial ? results.findIndex(({ name }) => name === initial) : -1;
    const pinnedLogo = results[pinned];

    const matches =
      pinnedLogo && pinned > 0 ? [pinnedLogo, ...results.toSpliced(pinned, 1)] : results;

    const start = Math.max(first - 1, 0) * columns;
    const stop = (end + 1) * columns;
    const visible = matches.slice(start, stop).map((logo, i) => ({ ...logo, index: start + i }));
    const active = matches[focused];

    if (active && (focused < start || focused >= stop)) {
      visible.splice(focused < start ? 0 : visible.length, 0, { ...active, index: focused });
    }

    return h.div
      .class("mt-3 short:mt-1 min-h-0 flex-1 overflow-y-auto overscroll-contain")
      .attrs({ role: "radiogroup", "aria-label": "Logos" })
      .onMount(watchRows().pipe(Mount.map((window) => Message.Measured({ window }))))
      .children(
        h.div
          .class("grid content-start")
          .style({
            gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            gridAutoRows: `${rowHeight}rem`,
            height: `${Math.ceil(matches.length / columns) * rowHeight}rem`,
          })
          .children(
            visible.map(({ name, label, index }) => {
              const inView = index >= first * columns && index < end * columns;

              return h.label
                .key(name)
                .style({
                  gridRow: String(1 + Math.floor(index / columns)),
                  gridColumn: String(1 + (index % columns)),
                })
                .class(
                  "relative m-1 grid cursor-pointer content-center justify-items-center gap-1 rounded-lg border border-transparent px-1 text-center text-xs text-ink-muted hover:bg-fill has-checked:border-accent has-checked:bg-accent-soft has-checked:text-accent-text has-focus-visible:outline-2 has-focus-visible:outline-accent",
                )
                .attr("title", label)
                .children(
                  h.input
                    .class("sr-only")
                    .attrs({
                      type: "radio",
                      name: "icon",
                      "aria-label": label,
                      "aria-posinset": String(index + 1),
                      "aria-setsize": String(matches.length),
                    })
                    .disabled(disabled)
                    .checked(current === name)
                    .on("change", () => Message.Chose({ name })),
                  inView
                    ? IconArt(h, { key: name, icon: { _tag: "Logo", name }, className: "w-15" })
                    : h.span.class("block h-12"),
                  h.span.class("line-clamp-2 break-anywhere").children(label),
                );
            }),
          ),
        h.p
          .attr("role", "status")
          .class("text-ink-muted not-empty:p-3")
          .children(matches.length === 0 && "No logos match. Try a shorter word."),
      );
  },
});
