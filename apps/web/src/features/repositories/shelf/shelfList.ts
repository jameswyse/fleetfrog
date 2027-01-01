import { Predicate } from "effect";
import { Ellipsis, type IconNode } from "lucide";

import { ContextMenu } from "#/ui/ContextMenu.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel } from "#/ui/machineIcons/MachineLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { rowHighlight } from "#/ui/rowHighlight.ts";

import { actionButtons } from "../../library/browse/mounts.ts";

import type { DateTime } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ContextMenuChange, MenuSections, OpenContextMenu } from "#/ui/ContextMenu.ts";
import type { Machine } from "@fleetfrog/protocol/domain/fleet";

export interface ShelfRow<M> {
  readonly key: string;
  readonly icon: IconNode;
  readonly name: string;
  readonly origin: string;
  readonly originIsPath: boolean;
  readonly machine: Machine | undefined;
  readonly machineName: string;
  readonly details: ReadonlyArray<string>;
  readonly note: string | View.Children<M, never> | null;
  readonly status: {
    readonly tone: "active" | "blocked" | "failed";
    readonly text: string | View.Children<M, never>;
  } | null;
  readonly at: DateTime.Utc | null;
  readonly choice?: {
    readonly label: string;
    readonly checked: boolean;
    readonly disabled: boolean;
    readonly onToggle: M;
  };
  readonly menu: MenuSections<M>;
}

const columns =
  "grid items-center gap-x-3 ps-3 pe-1 grid-cols-[1.25rem_minmax(0,1fr)_2.75rem] @md:ps-4 @3xl:gap-x-5 @3xl:grid-cols-[1.25rem_minmax(0,1fr)_minmax(0,11rem)_minmax(0,13rem)_5rem_2.75rem]";

const wideOnly = "hidden min-w-0 @3xl:block";

const tones = {
  active: "text-sync",
  blocked: "text-ink-muted",
  failed: "text-danger",
};

export function shelfList<M>(
  h: Html.H<M>,
  options: {
    readonly label: string;
    readonly dated: string;
    readonly rows: ReadonlyArray<ShelfRow<M>>;
    readonly menu: OpenContextMenu | null;
    readonly onMenu: (change: ContextMenuChange) => M;
  },
) {
  const { label, dated, rows, menu, onMenu } = options;
  const target = rows.find(({ key }) => key === menu?.target);

  const age = ({ key, at }: ShelfRow<M>, place: string) =>
    at && RelativeTime(h, { key: `${place}-${key}`, props: { at, format: "short" } });

  return ContextMenu(h, {
    key: "shelf",
    label: target ? `Actions for ${target.name}` : "Actions",
    open: target ? menu : null,
    sections: target?.menu ?? [],
    onChange: onMenu,
    view: (area) =>
      h.section
        .attrs({ "aria-label": label, tabindex: "-1", "data-entry-list": "" })
        .onMount(actionButtons({}))
        .class("@container overflow-clip rounded-xl border border-line bg-surface")
        .children(
          h.div
            .class(
              columns,
              "min-h-9 border-b border-line bg-surface-raised/50 text-[0.8125rem] font-semibold text-ink-muted",
            )
            .children(
              h.span.class("col-span-2").children("Name"),
              ["Machine", "Details", dated].map((heading) =>
                h.span.key(heading).class(wideOnly).children(heading),
              ),
            ),
          h.ul.children(
            rows.map((row) => {
              const { key, name, origin, machine, machineName, details, note, status, choice } =
                row;

              const device = (place: string) =>
                machine ? MachineLabel(h, { key: `${place}-${key}`, machine }) : machineName;

              return h.li.key(key).children(
                area(key)
                  .class(columns, "py-2.5 text-sm @3xl:min-h-17", rowHighlight)
                  .children(
                    choice
                      ? h.label
                          .class(
                            "relative flex size-5 cursor-pointer items-center justify-center before:absolute before:-inset-3",
                          )
                          .children(
                            h.input
                              .attrs({ type: "checkbox", "aria-label": choice.label })
                              .class("relative size-4 accent-accent")
                              .checked(choice.checked)
                              .disabled(choice.disabled)
                              .on("change", choice.onToggle),
                          )
                      : Icon(h, row.icon, "size-5 text-ink-muted"),
                    h.div.class("min-w-0").children(
                      h.p
                        .class("flex min-w-0 items-baseline gap-x-2 @max-[16rem]:flex-wrap")
                        .children(
                          h.span
                            .attrs({ title: name, dir: "auto" })
                            .class("max-w-full truncate text-[0.9375rem] font-semibold")
                            .children(name),
                          h.span
                            .class("shrink-0 text-xs whitespace-nowrap text-ink-muted @3xl:hidden")
                            .children(age(row, "beside")),
                        ),
                      h.p
                        .attr("title", origin)
                        .class(
                          "truncate text-[0.8125rem] text-ink-muted",
                          row.originIsPath && "font-mono text-xs leading-5",
                        )
                        .children(origin),
                      h.p
                        .class("text-[0.8125rem] wrap-anywhere text-ink-muted @3xl:hidden")
                        .children(
                          device("beside"),
                          details.map((detail) => h.span.key(detail).children(" · ", detail)),
                          note && h.span.class("block").children(note),
                        ),
                      status &&
                        h.p
                          .class("text-[0.8125rem] wrap-anywhere", tones[status.tone])
                          .children(status.text),
                    ),
                    h.div.class(wideOnly, "truncate").children(device("cell")),
                    h.div.class(wideOnly, "text-[0.8125rem]").children(
                      h.p
                        .attr("title", details.join(" · "))
                        .class("truncate")
                        .children(details.join(" · ")),
                      note &&
                        h.p
                          .attr("title", Predicate.isString(note) ? note : undefined)
                          .class("truncate text-ink-muted")
                          .children(note),
                    ),
                    h.div
                      .class(wideOnly, "text-[0.8125rem] whitespace-nowrap text-ink-muted")
                      .children(age(row, "cell")),
                    row.menu.length > 0 &&
                      h.button
                        .attrs({
                          type: "button",
                          "aria-label": `Actions for ${name} on ${machineName}`,
                          "aria-haspopup": "menu",
                          "data-entry-actions": "",
                        })
                        .class(
                          "col-start-3 grid size-11 place-items-center self-center rounded-md text-ink-muted hover:bg-fill-hover hover:text-ink @3xl:col-start-6",
                        )
                        .children(Icon(h, Ellipsis)),
                  ),
              );
            }),
          ),
        ),
  });
}
