import { ChevronDown } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { titleHeading } from "#/ui/sectionBand.ts";

import { instant } from "../../sessions/sessionsView.ts";
import { dropPlace, isDraggedFrom } from "../libraryDrag.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { GroupDrag } from "../../groups/groupDrag.ts";
import type { SessionProject } from "../../sessions/sessionsView.ts";
import type { ProjectGroup } from "./libraryGroups.ts";
import type { ProjectArea } from "./projectMenu.ts";

const folded =
  "section-heading flex min-h-10.5 items-center gap-x-2.5 rounded-xl border border-line px-4 py-0.5 max-xs:flex-wrap";

export function groupBand<M, R = never>(
  h: Html.H<M>,
  group: ProjectGroup,
  options: {
    readonly place: SessionProject;
    readonly body: View.Content<M, R> | null;
    readonly onToggle: M | null;
    readonly drag: GroupDrag | null;
    readonly area: ReturnType<ProjectArea<M>>;
  },
) {
  const { place, body, onToggle, drag, area } = options;
  const { key, items } = group;
  const id = "library-group-" + key;
  const open = body !== null;
  const latest = instant(group.latest);

  const name = [
    h.span
      .key("icon")
      .class("group-mark max-xs:hidden")
      .children(
        PickedIcon(h, { key, icon: place.icon, fallback: "project", className: "size-4.5" }),
      ),
    h.span.key("name").attr("dir", "auto").class("truncate").children(place.name),
    items > 0 &&
      h.span
        .key("count")
        .class("text-sm font-normal text-ink-muted tabular-nums")
        .children(items.toLocaleString()),
  ];

  const line = "flex min-h-9 w-full min-w-0 items-center gap-2.5 text-start max-xs:gap-1.5 ";

  const band = h.div
    .key("band")
    .class("relative max-md:min-h-11 max-xs:px-2 " + (open ? titleHeading : folded))
    .children(
      h.h2
        .attr("id", id)
        .class("min-w-0 flex-1 text-base font-semibold max-xs:basis-full")
        .children(
          onToggle === null
            ? h.span.class(line).children(name)
            : h.button
                .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
                .on("click", onToggle)
                .class(line + "after:absolute after:inset-0 after:rounded-xl")
                .children(
                  Icon(
                    h,
                    ChevronDown,
                    "size-4 shrink-0 " + (open ? "" : "-rotate-90 rtl:rotate-90"),
                  ),
                  name,
                ),
        ),
      latest !== null &&
        h.span
          .key("latest")
          .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
          .children(RelativeTime(h, { key: "latest-" + key, props: { at: latest } })),
    );

  return h.section
    .key(key)
    .attrs({
      ...dropPlace({ shownIn: "list", project: group.project }, drag),
      "aria-labelledby": id,
      "data-color": place.group?.color ?? "none",
    })
    .class(
      "@container rounded-xl data-drop:outline-2 data-drop:outline-accent",
      isDraggedFrom(group.project, drag) && "relative z-[1]",
    )
    .children(area === null ? band : area.key("menu").children(band), body);
}
