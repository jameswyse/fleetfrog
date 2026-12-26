import { AppRoute } from "#/app/routes.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { draggedAcross, draggedItem } from "../groups/groupDrag.ts";
import { openedFrom } from "../projects/openedFrom.ts";
import { projectLabel } from "../sessions/sessionRow.ts";
import { instant, projectOf } from "../sessions/sessionsView.ts";
import { foundTitle, matchNote } from "./foundText.ts";
import { dragsAs } from "./libraryDrag.ts";
import {
  archivedNote,
  decisionNote,
  latestDecision,
  latestResults,
  showsFileCount,
  missingNote,
  pinnedMark,
  resultNote,
  versionLabel,
} from "./libraryLabels.ts";
import { libraryPicture } from "./libraryPicture.ts";
import { kinds } from "./libraryTypes.ts";
import { pictureFrame } from "./pictureFit.ts";

import type { Html } from "effect/ui/html";

import type { ProjectId } from "@fleetfrog/protocol/domain/history";
import type { LibraryView } from "@fleetfrog/protocol/domain/preferences";
import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import type { RowMenu } from "../overview/OverviewTable.ts";
import type { SessionPlaces } from "../sessions/sessionsView.ts";

export const cardGrid = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,15.5rem),1fr))] gap-4";

export function libraryCard<M>(
  h: Html.H<M>,
  item: LibraryListing,
  {
    places,
    available,
    view,
    project,
    typed,
    menu: { area, drag },
  }: {
    readonly places: SessionPlaces;
    readonly available: boolean;
    readonly view: Pick<LibraryView, "hiddenColumns">;
    readonly project: typeof ProjectId.Type | null;
    readonly typed: string;
    readonly menu: Pick<RowMenu<M>, "area" | "drag">;
  },
) {
  const [newestResult] = latestResults(item);
  const decision = latestDecision(item);
  const saved = instant(item.savedAt);
  const detailsId = "card-" + item.item;
  const dragId = dragsAs(item);
  const draggable = drag !== undefined && !item.archived;

  const card = h.a
    .attrs({
      ...(draggable && { ...draggedItem(dragId), draggable: "false" }),
      href: AppRoute.LibraryItem.href({
        params: { item: item.item },
        search: openedFrom(project),
      }),
      "aria-label": item.title,
      "aria-describedby": detailsId,
    })
    .class(
      "group flex h-full flex-col overflow-hidden rounded-xl border border-line bg-surface text-sm hover:bg-surface-raised",
      draggable && drag?.id === dragId && draggedAcross + " opacity-85",
    )
    .children(
      h.span
        .class(pictureFrame + " relative aspect-5/3 border-b border-line bg-canvas text-ink-muted")
        .children(
          libraryPicture(h, item, { available, iconClass: "size-10" }),
          h.span
            .attr("aria-hidden", "true")
            .class(
              "absolute end-2.5 bottom-2.5 rounded-md border border-line bg-surface px-1.5 py-0.5 text-xs text-ink tabular-nums",
            )
            .children(
              showsFileCount(item) && `${plural(item.files, "file")} · `,
              versionLabel(item.version),
            ),
        ),
      h.span.class("min-w-0 space-y-1 px-3.5 py-3").children(
        h.span
          .attr("dir", "auto")
          .class(
            "line-clamp-2 text-[0.9375rem] leading-snug font-semibold group-hover:text-accent-text",
          )
          .children(item.pinned && pinnedMark(h), foundTitle(h, item, typed)),
        h.span
          .attr("id", detailsId)
          .class("block space-y-1 text-[0.8125rem]")
          .children(
            h.span
              .class("sr-only")
              .children(
                `${kinds[item.kind].name}, version ${item.version}, ${plural(item.files, "file")}`,
              ),
            h.span
              .class("flex items-center justify-between gap-3 text-ink-muted")
              .children(
                !view.hiddenColumns.includes("project") &&
                  projectLabel(h, item.item, projectOf(places, item.project)),
                saved !== null &&
                  h.span
                    .class("shrink-0 tabular-nums")
                    .children(RelativeTime(h, { key: item.item, props: { at: saved } })),
              ),
            matchNote(h, item, typed),
            item.filesMissing && missingNote(h),
            newestResult && resultNote(h, newestResult),
            decision && decisionNote(h, decision),
            item.archived && archivedNote(h, item.archived),
          ),
      ),
    );

  return h.li.key(item.item).children(area(item.item).class("h-full").children(card));
}
