import { Check, TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";

import { addedByHand, madeOn } from "./libraryView.ts";

import type { Html } from "effect/ui/html";

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import type { SessionPlaces } from "../sessions/sessionsView.ts";

export const versionLabel = (version: number) => `v${version}`;

export function filesLabel(files: number) {
  return `${files.toLocaleString()} ${files === 1 ? "file" : "files"}`;
}

export function makerName(
  places: SessionPlaces,
  { source, savedBy }: Pick<LibraryListing, "source" | "savedBy">,
) {
  return savedBy === null ? addedByHand : madeOn(places, source?.machine ?? null);
}

export function resultNote<M>(
  h: Html.H<M>,
  { title, confirmed, version }: NonNullable<LibraryListing["result"]>,
  latest: number,
) {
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
      version !== latest && h.span.class("shrink-0").children(`for ${versionLabel(version)}`),
    );
}

export function missingNote<M>(h: Html.H<M>) {
  return h.span
    .class("text-changes")
    .children(Icon(h, TriangleAlert, "me-1 inline size-3.5 align-[-0.125em]"), "Files missing");
}
