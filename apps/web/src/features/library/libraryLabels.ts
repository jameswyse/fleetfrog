import { Check, TriangleAlert } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { kinds } from "./libraryTypes.ts";
import { addedByHand, madeOn } from "./libraryView.ts";

import type { Html } from "effect/ui/html";

import type { LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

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
  { source, savedBy }: Pick<LibraryListing, "source" | "savedBy">,
) {
  return savedBy === null ? addedByHand : madeOn(places, source?.machine ?? null);
}

type Result = LibraryListing["results"][number];

export function confirmedTick<M>(h: Html.H<M>, { title, version }: Result, latest: number) {
  const label =
    `Confirmed result: ${title}` + (version === latest ? "" : ` for ${versionLabel(version)}`);

  return h.span
    .attr("title", label)
    .class("shrink-0 text-clean")
    .children(Icon(h, Check, "size-3.5"), h.span.class("sr-only").children(label));
}

export function resultNote<M>(h: Html.H<M>, { title, confirmed, version }: Result, latest: number) {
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
