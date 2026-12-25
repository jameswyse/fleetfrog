import { ArrowUpRight, ChevronRight } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";

import { serviceTarget } from "../destinations.ts";
import { mark, serviceMarks } from "../directoryIcons.ts";
import { visibleSpaces } from "../projectLabels.ts";
import { serviceKind } from "../referenceDraft.ts";

import type { Html } from "effect/ui/html";

import type { Project, ProjectReference } from "@fleetfrog/protocol/projects";

const mostTiles = 5;

const tileClass =
  "group flex h-full min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-3 py-2 @max-[23rem]/page:gap-2 @max-[23rem]/page:px-2 hover:bg-surface-raised";

const tileWidth = "@min-[34rem]:max-w-72 @min-[34rem]:flex-1 @min-[34rem]:basis-48";

type ServiceReference = ProjectReference & {
  readonly target: Exclude<ProjectReference["target"], { _tag: "Folder" }>;
};

const isService = (reference: ProjectReference): reference is ServiceReference =>
  reference.target._tag !== "Folder";

export function serviceTiles<M>(h: Html.H<M>, { projectId, references }: Project) {
  const services = references.filter(isService);
  const tiles = services.length > mostTiles ? services.slice(0, mostTiles - 1) : services;

  return (
    services.length > 0 &&
    h.ul
      .attr("aria-label", "Services")
      .class(
        "grid grid-cols-2 gap-2 max-xs:grid-cols-1 @min-[34rem]:flex @min-[34rem]:flex-wrap @min-[34rem]:gap-3",
      )
      .children(
        tiles.map(({ linkId, target, label, resource, environment }) => {
          const { name, path, tone } = serviceMarks[serviceKind(target)];

          const context = [label, resource, environment]
            .flatMap((part) => (part ? [visibleSpaces(part)] : []))
            .join("\u00A0· ");

          return h.li
            .key(linkId)
            .class(tileWidth)
            .children(
              h.a
                .attrs({
                  href: serviceTarget(target).href,
                  target: "_blank",
                  rel: "noopener noreferrer",
                })
                .class(tileClass)
                .children(
                  h.span
                    .class(
                      "grid size-9 shrink-0 place-items-center rounded-lg bg-fill @max-[23rem]/page:size-7",
                    )
                    .children(mark(h, path, tone)),
                  h.span
                    .class("min-w-0 flex-1 wrap-anywhere max-xs:wrap-break-word")
                    .children(
                      h.span
                        .class("block font-semibold group-hover:text-accent-text")
                        .children(target._tag === "JiraBoard" ? `${name} board` : name),
                      h.span
                        .attr("dir", "auto")
                        .class("line-clamp-2 text-[0.8125rem] leading-snug text-ink-muted")
                        .children(context),
                      h.span.class("sr-only").children(" (opens in a new tab)"),
                    ),
                  Icon(
                    h,
                    ArrowUpRight,
                    "size-4 shrink-0 self-start text-ink-muted @max-[34rem]:hidden",
                  ),
                ),
            );
        }),
        tiles.length < services.length &&
          h.li
            .key("all")
            .class(tileWidth + " @max-[34rem]:col-span-2 max-xs:col-span-1")
            .children(
              h.a
                .attr(
                  "href",
                  AppRoute.Project.href({ params: { projectId }, search: { tab: "resources" } }),
                )
                .class(tileClass + " font-medium text-accent-text @max-[34rem]:min-h-11")
                .children(
                  h.span.class("flex-1").children(`All ${services.length} services`),
                  Icon(h, ChevronRight, "size-4 shrink-0 rtl:-scale-x-100"),
                ),
            ),
      )
  );
}
