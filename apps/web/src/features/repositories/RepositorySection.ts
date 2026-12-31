import { ChevronRight, Folder, Pin } from "lucide";

import { gitHost } from "#/ui/gitHost.ts";
import { HostIcon, Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { draggedHeading, isDraggedHeading, type GroupDrag } from "../groups/groupDrag.ts";
import { draggedHeadingClass } from "./gridDrag.ts";
import { menuTarget } from "./gridMenu.ts";
import { choose, groupHeading, focusRing, GridMessage as Message } from "./gridMessages.ts";
import { repositoryMatches } from "./repositoryFilter.ts";
import { sectionTitle } from "./repositoryLayout.ts";
import { SectionActions } from "./SectionActions.ts";

import type { Html } from "effect/ui/html";

import type { MenuArea } from "#/ui/ContextMenu.ts";
import type { Repository } from "@fleetfrog/protocol/domain/fleet";

import type { GridOptions } from "./gridLayout.ts";
import type { ArrangedSection } from "./repositoryLayout.ts";

type GridView = Html.H<typeof Message.Type>;

function StatusCounts(h: GridView, repositories: ReadonlyArray<Repository>) {
  const count = (filter: "changes" | "out-of-sync") =>
    repositories.filter((repository) => repositoryMatches({ repository, filter, query: "" }))
      .length;

  const changes = count("changes");
  const sync = count("out-of-sync");

  return h.span
    .class("flex items-baseline gap-3 text-xs tabular-nums")
    .children(
      changes > 0 &&
        h.span
          .attr("title", `${changes} with changes`)
          .children(
            h.span.attr("aria-hidden", "true").class("text-changes").children("●"),
            ` ${changes}`,
            h.span.class("sr-only").children(" with changes"),
          ),
      sync > 0 &&
        h.span
          .attr("title", `${sync} out of sync`)
          .children(
            h.span.attr("aria-hidden", "true").class("text-sync").children("↑↓"),
            ` ${sync}`,
            h.span.class("sr-only").children(" out of sync"),
          ),
    );
}

export const landingClass = "bg-accent-soft shadow-[inset_0_0_0_2px_var(--accent)]";

export function SectionHeader(
  h: GridView,
  props: typeof GridOptions.Type,
  arranged: ArrangedSection,
  options: {
    readonly area: MenuArea<typeof Message.Type>;
    readonly drag: GroupDrag | null;
    readonly landing: boolean;
    readonly machineCount: number;
    readonly managing: boolean;
  },
) {
  const { area, drag, landing, managing } = options;
  const { fleet, layout, live, query } = props;
  const searching = query.trim() !== "";
  const { id, section, collapsed, repositories } = arranged;
  const title = sectionTitle(section);
  const group = section._tag === "Group" ? section.group : null;

  const dragged = group !== null && isDraggedHeading(group.id, drag);

  const toggle =
    group === null
      ? h.button
      : h.button.ref(groupHeading.at(group.id)).attrs(draggedHeading(group.id));

  return h.tr.key("header").children(
    h.th
      .attrs({ colspan: String(options.machineCount + 1), scope: "rowgroup" })
      .class(
        "border-b border-line p-0 text-start font-normal forced-colors:border-t",
        landing ? landingClass : "section-heading",
        dragged ? "relative z-10" : "sticky top-[3.0625rem] z-[2]",
      )
      .children(
        area(menuTarget.section(id)).children(
          h.div
            .class("sticky start-0 flex h-10 w-fit max-w-full items-center gap-2 ps-2 pe-4")
            .children(
              toggle
                .attrs({
                  type: "button",
                  "aria-expanded": collapsed ? "false" : "true",
                  "aria-controls": id,
                  title: searching ? "Sections stay open while you search" : undefined,
                })
                .disabled(searching || props.filter === "hidden")
                .on(
                  "click",
                  Message.ChangedLayout({ edit: { _tag: "Collapse", id, collapsed: !collapsed } }),
                )
                .class(
                  "flex min-w-0 items-center gap-2 rounded-md px-2 py-1 pointer-coarse:min-h-9 enabled:hover:bg-surface-raised " +
                    focusRing,
                  dragged && draggedHeadingClass,
                )
                .children(
                  Icon(
                    h,
                    ChevronRight,
                    `size-4 shrink-0 text-ink-muted transition-transform duration-150 motion-reduce:transition-none ${collapsed ? "" : "rotate-90"}`,
                  ),
                  section._tag === "Pinned" && Icon(h, Pin, "size-4 fill-current text-accent"),
                  group !== null && Icon(h, Folder, "size-4 text-ink-muted"),
                  section._tag === "Owner" &&
                    HostIcon(h, gitHost(section.identity), "text-ink-muted"),
                  h.span
                    .attrs({ title, "data-select-label": "" })
                    .class("truncate text-sm font-semibold pointer-fine:select-text")
                    .children(title),
                  h.span
                    .class(
                      "rounded-full bg-chip px-1.5 text-xs leading-5 font-medium text-ink-muted tabular-nums",
                    )
                    .children(
                      h.span.attr("aria-hidden", "true").children(String(repositories.length)),
                      h.span
                        .class("sr-only")
                        .children(plural(repositories.length, "repository", "repositories")),
                    ),
                ),
              StatusCounts(h, repositories),
              (repositories.length > 0 || group !== null) &&
                h.span.class("ms-1").children(
                  SectionActions(h, {
                    key: id,
                    props: {
                      fleet,
                      layout,
                      live,
                      title,
                      group,
                      repositories,
                      managing,
                    },
                    onEmit: { OpenedGroup: Message.OpenedDialog },
                  }),
                ),
            ),
        ),
      ),
  );
}

export function EmptySection(h: GridView, { section }: ArrangedSection, columns: number) {
  const cell = h.td.attr("colspan", String(columns));

  return h.tr.key("empty").children(
    section._tag === "Group"
      ? cell.class("border-b border-line bg-surface p-0").children(
          h.div
            .class("sticky start-0 flex w-fit items-center gap-1 px-4 py-3 text-sm text-ink-muted")
            .children(
              "Drag repositories here, or",
              h.button
                .ref(choose.at(section.group.id))
                .attr("type", "button")
                .on(
                  "click",
                  Message.OpenedDialog({ dialog: { action: "Choose", group: section.group } }),
                )
                .class("rounded px-1 font-medium text-accent-text hover:underline")
                .children("choose some"),
            ),
        )
      : cell
          .class("border-b border-line bg-surface px-4 py-3 text-sm text-ink-muted")
          .children(h.span.class("sticky start-4").children("Drop here")),
  );
}
