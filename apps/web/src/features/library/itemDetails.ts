import { Download, FileX } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { reportedBy } from "#/ui/reportedBy.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { isInGitFolder } from "@fleetfrog/protocol/library/libraryFiles";
import { libraryFileAddress, libraryFolderAddress } from "@fleetfrog/protocol/library/libraryItem";

import { numbered } from "../sessions/eventPlace.ts";
import { noPlaces } from "../sessions/sessionList.ts";
import { projectOf } from "../sessions/sessionsView.ts";
import { makerName } from "./libraryLabels.ts";
import { addedByHand } from "./libraryView.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import type { OpenedFrom } from "../projects/openedFrom.ts";
import type { SessionPlaces } from "../sessions/sessionsView.ts";

export type ItemVersion = LibraryItem["versions"][number];

interface ItemFacts {
  readonly icons: readonly PicturedMachine[];
  readonly item: LibraryItem;
  readonly shown: ItemVersion;
  readonly description: string | null;
  readonly places: SessionPlaces | null;
  readonly search: OpenedFrom;
}

const heading = "flex items-baseline gap-2 text-base font-semibold";
const headingCount = "text-sm font-normal text-ink-muted tabular-nums";

const headingLink =
  "inline-flex min-h-8 items-center gap-2 rounded-md px-2.5 text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted hover:bg-surface-raised hover:text-ink";

const listScroller = `${unclippedBody} max-h-86 overflow-y-auto overscroll-contain`;
const link = "text-accent-text underline-offset-2 hover:underline";

export const chosenRow =
  "aria-[current]:bg-accent-soft aria-[current]:text-accent-text aria-[current]:outline-1 aria-[current]:-outline-offset-1 aria-[current]:outline-accent/60";

export const downloadAddress = (item: string, version: number, path: string) =>
  `${libraryFileAddress(item, version, path)}?download`;

function fact<M>(h: Html.H<M>, name: string, value: View.Children<M, never>) {
  return h.div
    .key(name)
    .class("grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 max-xs:grid-cols-1")
    .children(
      h.dt.class("text-ink-muted").children(name),
      h.dd.class("min-w-0 space-y-0.5").children(value),
    );
}

function madeIn<M>(
  h: Html.H<M>,
  { shown, places, search, icons }: Omit<ItemFacts, "item" | "description">,
) {
  const { source } = shown;

  if (source === null) {
    if (shown.savedBy === null) {
      return [addedByHand];
    }

    const label = shown.reportedOrigin
      ? reportedBy(shown.reportedOrigin, places?.machines)
      : (shown.savedByLabel ?? "An agent");

    return [h.bdi.class("wrap-anywhere").children(label)];
  }

  return [
    h.a
      .attrs({
        href: AppRoute.Session.href({
          params: { session: source.session },
          search: {
            ...search,
            from: "library",
            at: source.from,
            ...numbered(source.numbering),
          },
        }),
        dir: "auto",
      })
      .class("line-clamp-3 " + link)
      .children(source.title ?? "Untitled session"),
    h.p.class("text-[0.8125rem] text-ink-muted").children(
      places === null
        ? agentNames[source.tool]
        : [
            agentNames[source.tool],
            " on ",
            MachineLabel(h, {
              key: "maker",
              id: source.machine,
              machines: icons,
              name: makerName(places, shown),
            }),
          ],
    ),
  ];
}

export function itemFacts<M>(h: Html.H<M>, options: ItemFacts) {
  const { item, shown, description, places } = options;

  const project =
    places === null && item.project !== null
      ? "\u00A0"
      : ProjectLabel(h, "project", projectOf(places ?? noPlaces, item.project));

  return h.section
    .key("facts")
    .attr("aria-label", "Details")
    .class("overflow-hidden rounded-xl border border-line bg-surface")
    .children(
      description &&
        h.p
          .key("description")
          .attr("dir", "auto")
          .class("px-4 pt-4 whitespace-pre-line")
          .children(description),
      h.dl.class("space-y-3 px-4 py-4").children(
        fact(
          h,
          "Project",
          item.project !== null && places?.projects.has(item.project)
            ? [
                h.a
                  .attr("href", AppRoute.Project.href({ params: { projectId: item.project } }))
                  .class("block " + link)
                  .children(project),
              ]
            : [project],
        ),
        item.project !== null &&
          item.folder !== null &&
          fact(h, "Folder", [
            h.a
              .attrs({
                href: AppRoute.Library.href({
                  search: { projects: [ProjectId.make(item.project)], folders: [item.folder] },
                }),
                dir: "auto",
              })
              .class("block " + link)
              .children(item.folder),
          ]),
        fact(h, "Made in", madeIn(h, options)),
        fact(h, "Size", [
          formatBytes(shown.size),
          item.versions.length > 1 &&
            h.p
              .class("text-[0.8125rem] text-ink-muted")
              .children(`${formatBytes(item.size)} for all ${item.versions.length} versions`),
        ]),
        fact(h, "Access", ["Private"]),
      ),
    );
}

export function itemFiles<M>(
  h: Html.H<M>,
  options: {
    readonly item: LibraryItem;
    readonly path: string;
    readonly available: boolean;
    readonly onChoose: (path: string) => M;
  },
) {
  const { item, path: chosen, available, onChoose } = options;
  const { version, files } = item.shown;

  return (
    files.length > 1 &&
    h.section
      .key("files")
      .attr("aria-labelledby", "library-files")
      .children(
        h.div.class(`${titleHeading} justify-between pe-2`).children(
          h.h2
            .attr("id", "library-files")
            .class(heading)
            .children("Files", h.span.class(headingCount).children(files.length.toLocaleString())),
          available &&
            !files.some(({ missing, path }) => missing || isInGitFolder(path)) &&
            h.a
              .attrs({
                href: libraryFolderAddress(item.item, version),
                rel: "external",
                download: "",
                "aria-label": "Download all files",
              })
              .class(headingLink)
              .children(Icon(h, Download), "Download all"),
        ),
        h.ul.class(listScroller).children(
          files.map(({ path, size, missing }) =>
            h.li
              .key(path)
              .class("flex")
              .children(
                h.button
                  .attrs({
                    type: "button",
                    "aria-current": path === chosen ? "true" : undefined,
                    title: path,
                  })
                  .on("click", onChoose(path))
                  .class(
                    "flex min-h-10 min-w-0 flex-1 items-center gap-3 ps-4 pe-3 text-start max-xs:flex-wrap max-xs:gap-y-0 max-xs:py-2 hover:bg-surface-raised focus-visible:-outline-offset-2 in-[li:last-child]:rounded-es-[0.6875rem] " +
                      chosenRow,
                  )
                  .children(
                    h.span
                      .attr("dir", "ltr")
                      .class("min-w-0 flex-1 truncate max-xs:flex-auto")
                      .children(path),
                    h.span
                      .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
                      .children(missing ? "Missing" : formatBytes(size)),
                  ),
                available && !missing
                  ? h.a
                      .attrs({
                        href: downloadAddress(item.item, version, path),
                        rel: "external",
                        download: "",
                        "aria-label": `Download ${path}`,
                        title: "Download",
                      })
                      .class(
                        "grid w-11 shrink-0 place-items-center text-ink-muted hover:bg-surface-raised hover:text-ink focus-visible:-outline-offset-2",
                      )
                      .children(Icon(h, Download))
                  : h.span
                      .class("grid w-11 shrink-0 place-items-center text-ink-muted")
                      .children(missing && Icon(h, FileX)),
              ),
          ),
        ),
      )
  );
}
