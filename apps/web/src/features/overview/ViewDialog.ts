import { Effect, Equal, Predicate, Schema, Struct } from "effect";
import { Component, Mount } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ArrowLeft, Eye, Settings2, X } from "lucide";

import { Button } from "#/ui/Button.ts";
import { DialogFrame } from "#/ui/DialogFrame.ts";
import { Icon } from "#/ui/Icon.ts";
import { makeTabs } from "#/ui/Tabs.ts";
import { Switch } from "#/ui/TextField.ts";

import type { View } from "effect/ui";

const inspectPage = Mount.make(
  "InspectView",
  { args: { phone: Schema.Boolean } },
  (bar: HTMLElement, { phone }) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const listening = new AbortController();
        const { signal } = listening;
        const page = bar.ownerDocument;
        signal.addEventListener("abort", HtmlSubscription.holdModal(bar));

        const viewport = page.defaultView;

        if (phone && viewport) {
          const { scrollY } = viewport;
          signal.addEventListener("abort", () =>
            viewport.scrollTo({ top: scrollY, behavior: "instant" }),
          );
        }

        const preventAction = (event: Event) => {
          if (!event.composedPath().includes(bar)) {
            event.preventDefault();
            event.stopPropagation();
          }
        };

        for (const event of ["pointerdown", "click", "auxclick", "contextmenu"]) {
          page.addEventListener(event, preventAction, { capture: true, signal });
        }

        bar.addEventListener(
          "keydown",
          (event) => {
            if (event.key === "Tab") {
              event.preventDefault();
            }

            const grid = page.querySelector("[data-preview-grid]");
            const sideways = event.key === "ArrowLeft" || event.key === "ArrowRight";
            const modified = event.altKey || event.ctrlKey || event.metaKey || event.shiftKey;

            const scroller =
              grid ?? (phone && !sideways && !modified ? page.scrollingElement : null);

            if (!scroller || (!sideways && scroller.scrollHeight <= scroller.clientHeight)) {
              return;
            }

            const pageStep = grid ? grid.clientHeight : Math.floor(scroller.clientHeight * 0.875);

            const move = new Map<string, ScrollToOptions>([
              ["ArrowLeft", { left: -160 }],
              ["ArrowRight", { left: 160 }],
              ["ArrowUp", { top: -48 }],
              ["ArrowDown", { top: 48 }],
              ["PageUp", { top: -pageStep }],
              ["PageDown", { top: pageStep }],
              ["Home", { top: -scroller.scrollHeight }],
              ["End", { top: scroller.scrollHeight }],
            ]).get(event.key);

            if (move) {
              grid?.scrollIntoView({ block: "nearest" });
              event.preventDefault();
              scroller.scrollBy({ ...move, behavior: "instant" });
            }
          },
          { signal },
        );

        return listening;
      }),
      () => Effect.never,
      (listening) => Effect.sync(() => listening.abort()),
    ).pipe(Effect.as(Component.noop)),
);

export const viewTrigger = Html.ref("View options", "button");

export const viewDraft = <S extends Schema.Top>(view: S) =>
  Schema.NullOr(
    Schema.Struct({
      initial: view,
      view,
      preview: Schema.Boolean,
      details: Schema.optionalKey(Schema.Boolean),
    }),
  );

export type ViewDraft<V> = {
  readonly initial: V;
  readonly view: V;
  readonly preview: boolean;
  readonly details?: boolean;
} | null;

export function editView<V>(draft: ViewDraft<V>, view: V) {
  return { ...draft, initial: draft?.initial ?? view, view, preview: false };
}

export function appliedView<V extends object | string>(saved: V, draft: ViewDraft<V>) {
  if (draft === null || Equal.equals(draft.initial, draft.view)) {
    return saved;
  }

  const { initial, view } = draft;

  if (Predicate.isString(view)) {
    return view;
  }

  const merged = Object.assign({}, saved);

  for (const key of Struct.keys(view)) {
    if (!Equal.equals(view[key], initial[key])) {
      merged[key] = view[key];
    }
  }

  return merged;
}

export function preview<V>(draft: ViewDraft<V>) {
  return draft?.preview ? draft.view : undefined;
}

export const viewButtonClass =
  "grid size-9 shrink-0 place-items-center rounded-md border border-line bg-surface hover:bg-surface-raised max-md:size-11";

export function viewButton<M>(h: Html.H<M>, onPress: M, button = h.button.attr("type", "button")) {
  return button
    .ref(viewTrigger)
    .attrs({
      type: "button",
      title: "View options",
      "aria-label": "View options",
      "aria-haspopup": "dialog",
    })
    .class(viewButtonClass)
    .on("click", onPress)
    .children(Icon(h, Settings2));
}

const Tabs = makeTabs(Schema.Literals(["display", "groups"]));
export interface GroupPanel<M, R> {
  readonly current: "display" | "groups";
  readonly onChoose: (tab: "display" | "groups") => M;
  readonly content: View.Children<M, R>;
  readonly busy: boolean;
  readonly error: string;
}

export interface ViewOptions<M, V> {
  readonly view: V;
  readonly draft: ViewDraft<V>;
  readonly onDraft: (draft: ViewDraft<V>) => M;
  readonly onApply: (view: V) => M;
  readonly phoneDetails?: boolean;
}

export function ViewDialog<M, V extends object | string, R = never>(
  h: Html.H<M>,
  options: ViewOptions<M, V> & {
    readonly display: View.Children<M, R>;
    readonly groups?: GroupPanel<M, R>;
    readonly columnPanel?: View.Children<M, R>;
    readonly stackColumns?: boolean;
    readonly reset?: M;
    readonly resetLabel?: string | null;
  },
) {
  const { view, draft, onDraft, onApply, display, columnPanel: columns, reset } = options;
  const peeking = draft?.preview === true;
  const cancel = onDraft(null);
  const applied = appliedView(view, draft);

  const details = draft?.details ?? options.phoneDetails;

  const toggle = onDraft(
    peeking
      ? editView(draft, draft.view)
      : { ...draft, initial: view, view: applied, preview: true },
  );

  const split = columns !== undefined && !options.stackColumns;

  const width =
    columns === undefined || options.phoneDetails !== undefined
      ? "max-w-[26rem]"
      : split
        ? "max-w-[50rem]"
        : "md:max-w-[26rem]";

  const { groups } = options;
  const busy = groups?.busy ?? false;

  const displayPanel = h.fieldset
    .disabled(busy)
    .class(
      "min-w-0",
      columns && "max-md:grid max-md:gap-4",
      split && "md:grid md:grid-cols-2 md:gap-6",
    )
    .children(
      h.div.class("min-w-0 space-y-2").children(
        options.phoneDetails !== undefined &&
          draft &&
          h.div.class("flex min-h-11 flex-wrap items-center justify-between gap-2").children(
            h.span.attr("aria-hidden", "true").children("More details"),
            Switch(h, {
              label: "More details",
              checked: details ?? false,
              onToggle: (checked) => onDraft({ ...draft, details: checked }),
            }),
          ),
        display,
      ),
      columns &&
        h.div
          .class("min-w-0 border-line max-md:border-t max-md:pt-3", split && "md:border-s md:ps-6")
          .children(columns),
    );

  const panel = (content: View.Children<M, R>) =>
    h.div
      .class(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain short:py-1 short:max-md:pb-0 pointer-coarse:has-[[data-dragging]]:overflow-hidden px-5 py-4 max-sm:px-3 @max-[16rem]/view:p-1",
      )
      .children(content);

  return DialogFrame(h, {
    key: "view-options",
    trigger: groups
      ? undefined
      : (p) => viewButton(h, onDraft(editView(null, view)), p.finalFocus(h.button)),
    open: draft !== null,
    onClose: busy ? undefined : peeking ? toggle : cancel,
    closesOnPressOutside: false,
    ...(peeking && { modal: false, backdropClass: "pointer-events-none bg-transparent" }),
    className: peeking
      ? "pointer-events-auto mx-auto mt-auto mb-4 max-w-[calc(100vw-1rem)] rounded-xl border p-1"
      : "@container/view m-auto flex max-md:[&_button:not([role=switch])]:min-h-11 max-md:[&_button:not([role=switch])]:min-w-11 max-md:[&_select]:text-base max-md:[&_select]:min-h-11 max-md:[&_a]:min-h-11 max-md:[&_label:has(input)]:min-h-11 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border text-sm max-xs:w-[calc(100vw-1rem)] " +
        (groups
          ? "max-w-[50rem] h-[min(52rem,100dvh-2rem)] short:max-h-[calc(100dvh-0.5rem)] short:h-[calc(100dvh-0.5rem)]"
          : width),
    content: (p) => [
      (peeking ? h.div.onMount(inspectPage({ phone: options.phoneDetails !== undefined })) : h.div)
        .class(
          peeking
            ? "flex"
            : "flex items-center gap-2 border-b border-line px-5 py-3 short:py-1 max-sm:px-3 @max-[16rem]/view:p-1",
        )
        .children(
          p
            .title(
              h.h2.class(
                peeking ? "sr-only" : "me-auto text-base font-semibold @max-[16rem]/view:sr-only",
              ),
            )
            .children("View options"),
          Button(h, {
            tone: peeking ? "primary" : "quiet",
            onPress: toggle,
            disabled: busy,
            className:
              "pointer-coarse:min-h-11 max-md:min-h-11 @max-[16rem]/view:me-auto @max-[16rem]/view:px-1",
          }).children(Icon(h, peeking ? ArrowLeft : Eye), peeking ? "Back to options" : "Preview"),
          !peeking &&
            p
              .close(
                h.button
                  .disabled(busy)
                  .attr("aria-label", "Close")
                  .class(
                    "grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-fill pointer-coarse:size-11",
                  ),
              )
              .children(Icon(h, X)),
        ),
      !peeking &&
        (groups
          ? Tabs(h, {
              key: "group-tabs",
              label: "View options",
              current: groups.current,
              tabs: [
                { value: "display", label: "Display" },
                { value: "groups", label: "Groups" },
              ],
              onChoose: groups.onChoose,
              header: (list) =>
                h.div.class("shrink-0 border-b border-line px-5 max-sm:px-3").children(list),
              content: panel(groups.current === "groups" ? groups.content : [displayPanel]),
              fill: true,
            })
          : panel([displayPanel])),
      !peeking &&
        groups?.error &&
        h.p.attr("role", "alert").class("px-5 py-1 text-sm text-danger").children(groups.error),
      !peeking &&
        h.div
          .class(
            "flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3 short:py-1 max-sm:px-3 [&_button]:pointer-coarse:min-h-11 @max-[18rem]/view:gap-1 @max-[18rem]/view:p-1 @max-[18rem]/view:[&_button]:px-1",
          )
          .children(
            groups?.current !== "groups" &&
              options.resetLabel !== null &&
              Button(h, {
                tone: "quiet",
                className: "me-auto max-sm:px-1",
                disabled: busy || reset === undefined,
                focusableWhenDisabled: true,
                ...(reset !== undefined && { onPress: reset }),
              }).children(options.resetLabel ?? "Reset view"),
            Button(h, { tone: "quiet", disabled: busy, onPress: cancel }).children("Cancel"),
            Button(h, {
              tone: "primary",
              disabled: busy,
              onPress:
                !groups && Equal.equals(applied, view) && details === options.phoneDetails
                  ? cancel
                  : onApply(applied),
            }).children(busy ? "Saving…" : "Apply"),
          ),
    ],
  });
}
