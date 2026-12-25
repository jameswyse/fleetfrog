import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { Combobox, Field } from "effect/ui/kit";
import { X } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { instant } from "../../sessions/sessionsView.ts";
import { kindLabel } from "../libraryLabels.ts";

import type { ComboboxChangeReason } from "effect/ui/kit";

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

const typing = new Set<ComboboxChangeReason>(["input-change", "input-clear", "clear-press"]);

export const replacementField = Html.ref("Replaced by", "input");

export const Replacement = Schema.Struct({ item: Schema.String, title: Schema.String });
type Replacement = typeof Replacement.Type;

export function ReplacementPicker<M>(
  h: Html.H<M>,
  options: {
    readonly items: ReadonlyArray<LibraryListing>;
    readonly searching: boolean;
    readonly chosen: Replacement | null;
    readonly text: string;
    readonly unchosen: boolean;
    readonly failed: boolean;
    readonly open: boolean;
    readonly onOpenChange: (open: boolean) => M;
    readonly onType: (text: string) => M;
    readonly onPick: (chosen: Replacement | null) => M;
  },
) {
  const { items, searching, failed, chosen, text, unchosen, open, onOpenChange, onType, onPick } =
    options;

  const offered: ReadonlyArray<Replacement> =
    chosen === null || items.some(({ item }) => item === chosen.item) ? items : [chosen, ...items];

  return Field(h, {
    key: "replacement",
    props: { filled: chosen !== null, invalid: unchosen },
    view: (field) =>
      Combobox(h, {
        props: {
          open,
          value: chosen?.item ?? null,
          inputValue: text,
          items: offered.map(({ item, title }) => ({ value: item, label: title })),
          filter: "none",
          autoHighlight: true,
        },
        onEmit: {
          RequestedOpen: () => onOpenChange(true),
          RequestedClose: () => onOpenChange(false),
          Picked: ({ value }) => onPick(offered.find(({ item }) => item === value) ?? null),
          RequestedInputValue: ({ inputValue, reason }) =>
            typing.has(reason) ? onType(inputValue) : undefined,
          Highlighted: () => undefined,
          Settled: () => undefined,
        },
        view: (combobox) =>
          field.root(h.div.class("space-y-1.5")).children(
            field.label(h.label.class("block font-medium")).children("Replaced by (optional)"),
            combobox.inputGroup(h.div.class("relative")).children(
              combobox.input(
                field.control(
                  h.input
                    .ref(replacementField)
                    .attrs({ placeholder: "Search the Library", autocomplete: "off", dir: "auto" })
                    .class(
                      "min-h-9 w-full rounded-md border border-line bg-canvas ps-2.5 pe-10 text-sm aria-invalid:border-danger",
                    ),
                ),
              ),
              combobox
                .clear({
                  element: h.button
                    .attrs({ "aria-label": "Clear replacement", title: "Clear" })
                    .class(
                      "absolute end-0 top-0 grid size-9 place-items-center rounded-md text-ink-muted hover:text-ink",
                    ),
                })
                ?.children(Icon(h, X)),
            ),
            combobox
              .positioner(h.div.class("m-0 border-0 bg-transparent p-0 text-inherit"))
              .children(
                combobox
                  .popup(
                    h.div.class(
                      "mt-1 max-h-[min(18rem,var(--available-height))] w-(--anchor-width) overflow-y-auto overscroll-contain rounded-lg border border-line bg-surface p-1 text-sm shadow-lg",
                    ),
                  )
                  .children(
                    combobox
                      .empty(h.div.class("not-empty:px-2.5 not-empty:py-2 text-ink-muted"))
                      .children(
                        searching
                          ? "Searching…"
                          : failed
                            ? "Couldn’t search the Library. Check your connection and try again."
                            : "No current items match",
                      ),
                    combobox.list(h.div).children(
                      items.map((item) => {
                        const saved = instant(item.savedAt);

                        return combobox
                          .item({
                            element: h.div.class(
                              "cursor-pointer rounded px-2.5 py-1.5 data-highlighted:bg-surface-raised",
                            ),
                            value: item.item,
                          })
                          .children(
                            h.div
                              .attr("dir", "auto")
                              .class("truncate font-medium")
                              .children(item.title),
                            h.div
                              .class("truncate text-[0.8125rem] text-ink-muted")
                              .children(
                                kindLabel(item),
                                saved !== null && [
                                  " · saved ",
                                  RelativeTime(h, { key: item.item, props: { at: saved } }),
                                ],
                              ),
                          );
                      }),
                    ),
                  ),
              ),
            field
              .error(h.p.class("text-danger"))
              ?.children("Choose the replacement from the list, or clear it."),
          ),
      }),
  });
}
