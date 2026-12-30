import { Archive, Check, CircleDashed, Pin, Split, TriangleAlert } from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { reportedMachine } from "#/ui/reportedBy.ts";

import { kinds } from "./libraryTypes.ts";
import { addedByHand, madeOn } from "./libraryView.ts";

import type { Html } from "effect/ui/html";

import type { LibraryItem, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import type { SessionPlaces } from "../sessions/sessionsView.ts";

export const versionLabel = (version: number) => `v${version}`;

export const showsFileCount = ({ kind, files }: Pick<LibraryListing, "kind" | "files">) =>
  files > 1 && kind !== "website";

export function kindLabel(item: Pick<LibraryListing, "kind" | "files">) {
  const { name } = kinds[item.kind];

  if (!showsFileCount(item)) {
    return name;
  }

  const count = plural(item.files, "file");

  return item.kind === "file" ? count : `${name} · ${count}`;
}

export function makerName(
  places: SessionPlaces,
  {
    source,
    savedBy,
    reportedOrigin,
    savedByLabel,
  }: Pick<LibraryListing, "source" | "savedBy" | "reportedOrigin" | "savedByLabel">,
) {
  if (savedBy === null) {
    return addedByHand;
  }

  if (source) {
    return madeOn(places, source.machine);
  }

  return reportedOrigin
    ? (reportedMachine(reportedOrigin, places.machines) ?? reportedOrigin.app)
    : (savedByLabel ?? madeOn(places, null));
}

export function saverName({
  savedBy,
  savedByLabel,
  source,
  reportedOrigin,
}: LibraryItem["versions"][number]) {
  if (savedBy === null) {
    return "you";
  }

  if (source) {
    return agentNames[source.tool];
  }

  return reportedOrigin?.app ?? savedByLabel ?? "an agent";
}

type Result = LibraryListing["results"][number];

export const latestResults = ({ results, version }: LibraryListing) =>
  results.filter((result) => result.version === version);

export function resultMark<M>(h: Html.H<M>, { title, confirmed }: Result) {
  const label = confirmed ? `Confirmed result: ${title}` : `Result, not confirmed: ${title}`;

  return h.span
    .attr("title", label)
    .class(confirmed ? "shrink-0 text-clean" : "shrink-0 text-ink-muted")
    .children(
      Icon(h, confirmed ? Check : CircleDashed, "size-3.5"),
      h.span.class("sr-only").children(label),
    );
}

export function resultNote<M>(h: Html.H<M>, { title, confirmed }: Result) {
  return h.span
    .class(
      "flex min-w-0 items-center gap-1 text-[0.8125rem] " +
        (confirmed ? "text-clean" : "text-ink-muted"),
    )
    .children(
      confirmed && Icon(h, Check, "size-3.5"),
      h.span
        .class("sr-only")
        .children(confirmed ? "Confirmed result: " : "Result, not confirmed: "),
      h.span.attr("dir", "auto").class("truncate").children(title),
    );
}

export const pinnedMark = <M>(h: Html.H<M>) =>
  h.span
    .key("pinned")
    .attr("title", "Pinned")
    .class("text-ink-muted")
    .children(
      Icon(h, Pin, "me-1.5 inline size-3.5 align-[-0.125em]"),
      h.span.class("sr-only").children("Pinned: "),
    );

export const latestDecision = ({ decisions, version }: LibraryListing) =>
  decisions.find((decision) => decision.version === version);

export function decisionMark<M>(h: Html.H<M>, { title }: LibraryListing["decisions"][number]) {
  const label = `Decision: ${title}`;

  return h.span
    .attr("title", label)
    .class("shrink-0 text-ink-muted")
    .children(Icon(h, Split, "size-3.5"), h.span.class("sr-only").children(label));
}

export function decisionNote<M>(h: Html.H<M>, { title }: LibraryListing["decisions"][number]) {
  return h.span
    .key("decision")
    .class("flex min-w-0 items-center gap-1 text-[0.8125rem] text-ink-muted")
    .children(
      Icon(h, Split, "size-3.5"),
      h.span.class("sr-only").children("Decision: "),
      h.span.attr("dir", "auto").class("truncate").children(title),
    );
}

export function archivedNote<M>(
  h: Html.H<M>,
  { reason, replacement }: NonNullable<LibraryListing["archived"]>,
) {
  return h.span
    .key("archived")
    .class("block truncate text-[0.8125rem] text-changes")
    .children(
      Icon(h, Archive, "me-1 inline size-3.5 align-[-0.125em]"),
      replacement === null ? (reason ?? "Archived") : `Replaced by ${replacement.title}`,
    );
}

export function missingNote<M>(h: Html.H<M>) {
  return h.span
    .class("text-changes")
    .children(Icon(h, TriangleAlert, "me-1 inline size-3.5 align-[-0.125em]"), "Files missing");
}
