import { ChevronDown, CircleCheck, CircleDashed, Download, FileDiff, FileX, Lock } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineLabel, type PicturedMachine } from "#/ui/machineIcons/MachineLabel.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { titleHeading, unclippedBody } from "#/ui/sectionBand.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { isInGitFolder } from "@fleetfrog/protocol/library/libraryFiles";
import { libraryFileAddress, libraryFolderAddress } from "@fleetfrog/protocol/library/libraryItem";

import { numbered } from "../sessions/eventPlace.ts";
import { noPlaces } from "../sessions/sessionList.ts";
import { instant, projectOf } from "../sessions/sessionsView.ts";
import { foldVersions } from "./foldVersions.ts";
import { makerName, missingNote, versionLabel } from "./libraryLabels.ts";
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
  readonly places: SessionPlaces | null;
  readonly search: OpenedFrom;
}

const heading = "flex items-baseline gap-2 text-base font-semibold";
const headingCount = "text-sm font-normal text-ink-muted tabular-nums";

const headingLink =
  "inline-flex min-h-8 items-center gap-2 rounded-md px-2.5 text-[0.8125rem] font-medium whitespace-nowrap text-ink-muted hover:bg-surface-raised hover:text-ink";

const listScroller = `${unclippedBody} max-h-86 divide-y divide-line overflow-y-auto overscroll-contain`;
const link = "text-accent-text underline-offset-2 hover:underline";

const chosenRow =
  "aria-[current]:bg-accent-soft aria-[current]:text-accent-text aria-[current]:outline-1 aria-[current]:-outline-offset-1 aria-[current]:outline-accent/60 in-[li:last-child]:rounded-es-[0.6875rem]";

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

function madeIn<M>(h: Html.H<M>, { shown, places, search, icons }: Omit<ItemFacts, "item">) {
  const { source } = shown;

  return source === null
    ? shown.savedBy === null
      ? [addedByHand]
      : [
          "An agent",
          h.p
            .class("text-[0.8125rem] text-ink-muted")
            .children("FleetFrog doesn’t know which session saved it."),
        ]
    : [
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
  const { item, shown, places } = options;

  const project =
    places === null && item.project !== null
      ? "\u00A0"
      : ProjectLabel(h, "project", projectOf(places ?? noPlaces, item.project));

  return h.section
    .key("facts")
    .attr("aria-label", "Details")
    .class("overflow-hidden rounded-xl border border-line bg-surface")
    .children(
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
      ),
      shown.results.length > 0 &&
        h.div
          .key("results")
          .class("border-t border-line px-4 py-3.5")
          .children(
            h.h2.class("pb-2 font-semibold").children("Results"),
            h.ul.class("space-y-2.5").children(
              shown.results.map(({ record, title, confirmed }) =>
                h.li
                  .key(record)
                  .class("flex gap-2 " + (confirmed ? "text-clean" : ""))
                  .children(
                    Icon(h, confirmed ? CircleCheck : CircleDashed, "mt-0.5 size-4"),
                    h.div
                      .class("min-w-0")
                      .children(
                        h.p.attr("dir", "auto").children(title),
                        h.p
                          .class("text-[0.8125rem] text-ink-muted")
                          .children(confirmed ? "Confirmed by you" : "Claimed"),
                      ),
                  ),
              ),
            ),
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
                    "flex min-h-10 min-w-0 flex-1 items-center gap-3 ps-4 pe-3 text-start max-xs:flex-wrap max-xs:gap-y-0 max-xs:py-2 hover:bg-surface-raised focus-visible:-outline-offset-2 " +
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

export function comparedVersions({ versions, shown }: Pick<LibraryItem, "versions" | "shown">) {
  const newestFirst = versions.toSorted((left, right) => right.version - left.version);
  const index = newestFirst.findIndex(({ version }) => version === shown.version);
  const earlier = newestFirst[index + 1];
  const later = newestFirst[index - 1];

  if (earlier) {
    return { from: earlier.version, to: shown.version };
  }

  return later ? { from: shown.version, to: later.version } : null;
}

export function itemVersions<M, R>(
  h: Html.H<M>,
  {
    item,
    search,
    unfolded,
    onUnfold,
    compared,
    action,
  }: {
    readonly item: LibraryItem;
    readonly search: OpenedFrom;
    readonly unfolded: ReadonlyArray<number>;
    readonly onUnfold: (version: number) => M;
    readonly compared: ReturnType<typeof comparedVersions>;
    readonly action: View.Input<M, R>;
  },
) {
  const row = ({ version, savedAt, size, filesMissing, results }: ItemVersion, latest: boolean) => {
    const saved = instant(savedAt);
    const params = { item: item.item, version };

    return h.a
      .attrs({
        href: latest
          ? AppRoute.LibraryItem.href({ params: { item: item.item }, search })
          : AppRoute.LibraryVersion.href({ params, search }),
        "aria-current": version === item.shown.version ? "page" : undefined,
      })
      .class(
        "flex min-h-10 min-w-0 flex-1 items-center gap-3 px-4 max-xs:flex-wrap max-xs:gap-y-0 max-xs:py-2 hover:bg-surface-raised focus-visible:-outline-offset-2 in-[li:last-child]:rounded-ee-[0.6875rem] " +
          chosenRow,
      )
      .children(
        h.span
          .class("w-9 shrink-0 font-semibold tabular-nums")
          .children(
            h.span.class("sr-only").children("Version "),
            h.span.attr("aria-hidden", "true").children(versionLabel(version)),
            h.span.class("sr-only").children(String(version)),
          ),
        h.span
          .class("min-w-0 flex-1 truncate max-xs:flex-auto")
          .children(
            saved !== null && RelativeTime(h, { key: String(version), props: { at: saved } }),
          ),
        results.some(({ confirmed }) => confirmed) && [
          Icon(h, CircleCheck, "size-4 text-clean"),
          h.span.class("sr-only").children("Has a confirmed result"),
        ],
        h.span
          .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
          .children(filesMissing ? missingNote(h) : formatBytes(size)),
      );
  };

  return h.section
    .key("versions")
    .attr("aria-labelledby", "library-versions")
    .children(
      h.div.class(`${titleHeading} justify-between pe-2`).children(
        h.h2
          .attr("id", "library-versions")
          .class(heading)
          .children(
            "Versions",
            h.span.class(headingCount).children(item.versions.length.toLocaleString()),
          ),
        h.div.class("flex items-center gap-1").children(
          compared &&
            h.a
              .key("compare")
              .attrs({
                href: AppRoute.LibraryCompare.href({
                  params: { item: item.item },
                  search: { ...search, ...compared },
                }),
                "aria-label": "Compare versions",
              })
              .class(headingLink)
              .children(Icon(h, FileDiff), "Compare"),
          action,
        ),
      ),
      h.ol.class(listScroller).children(
        foldVersions(item).flatMap(([newest, ...folded], index) => {
          const place = (folded.at(-1) ?? newest).version;
          const showsFolded = folded.some(({ version }) => version === item.shown.version);
          const open = showsFolded || unfolded.includes(place);

          return [
            h.li
              .key(String(newest.version))
              .class("flex")
              .children(
                row(newest, index === 0),
                folded.length > 0 &&
                  !showsFolded &&
                  h.button
                    .key("unfold")
                    .attrs({
                      type: "button",
                      "aria-expanded": open ? "true" : "false",
                      "aria-label": `+${plural(folded.length, "version")} saved around the same time`,
                      title: "Versions saved around the same time",
                    })
                    .on("click", onUnfold(place))
                    .class(
                      "flex min-w-11 shrink-0 items-center justify-center gap-0.5 px-2 text-[0.8125rem] text-ink-muted tabular-nums hover:bg-surface-raised hover:text-ink focus-visible:-outline-offset-2",
                    )
                    .children(
                      `+${folded.length}`,
                      Icon(h, ChevronDown, "size-3.5 " + (open ? "rotate-180" : "")),
                    ),
              ),
            ...(open
              ? folded.map((version) =>
                  h.li
                    .key(String(version.version))
                    .class("flex bg-canvas")
                    .children(row(version, false)),
                )
              : []),
          ];
        }),
      ),
    );
}

export function privateNote<M>(h: Html.H<M>) {
  return h.p
    .key("private")
    .class("flex gap-2 px-1 text-[0.8125rem] text-ink-muted")
    .children(
      Icon(h, Lock, "mt-0.5 size-3.5"),
      "Private. Only you and the agents you allow can open it.",
    );
}
