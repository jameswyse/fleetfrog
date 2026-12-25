import { AppRoute } from "#/app/routes.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { unclippedBody } from "#/ui/sectionBand.ts";

import type { Html } from "effect/ui/html";

import type { OpenedFrom } from "../../projects/openedFrom.ts";
import type { FileChange, SavedFile } from "./compareFiles.ts";

const labels = {
  added: { name: "Added", look: "text-inserted" },
  removed: { name: "Removed", look: "text-deleted" },
  changed: { name: "Changed", look: "text-ink-muted" },
} satisfies Record<FileChange["kind"], { readonly name: string; readonly look: string }>;

const sizeOf = ({ missing, size }: SavedFile) => (missing ? "missing" : formatBytes(size));

function describeSize(change: FileChange) {
  if (change.kind !== "changed") {
    return sizeOf(change.file);
  }

  const [before, after] = [sizeOf(change.before), sizeOf(change.after)];

  return before === after ? after : `${before} to ${after}`;
}

export function otherFiles<M>(
  h: Html.H<M>,
  changes: ReadonlyArray<FileChange>,
  options: {
    readonly item: string;
    readonly from: number;
    readonly to: number;
    readonly search: OpenedFrom;
  },
) {
  const { item, from, to, search } = options;

  return h.ul
    .key("files")
    .attr("aria-label", "Changed files")
    .class("divide-y divide-line rounded-t-xl border-t text-sm " + unclippedBody)
    .children(
      changes.map((change) => {
        const file = change.kind === "changed" ? change.after : change.file;
        const renamed = change.kind === "changed" && change.before.path !== file.path;
        const label = labels[change.kind];

        return h.li
          .key(`${change.kind}:${file.path}`)
          .class("flex min-h-10 flex-wrap items-center gap-x-3 px-4 py-1.5")
          .children(
            h.a
              .attrs({
                href: AppRoute.LibraryVersion.href({
                  params: { item, version: change.kind === "removed" ? from : to },
                  search: { ...search, file: file.path },
                }),
                dir: "auto",
              })
              .class(
                "min-w-0 flex-1 basis-48 wrap-anywhere text-accent-text underline-offset-2 hover:underline",
              )
              .children(file.path),
            h.span
              .class("text-[0.8125rem] text-ink-muted tabular-nums")
              .children(renamed ? `Was ${change.before.path}` : describeSize(change)),
            h.span
              .class("text-[0.8125rem] font-medium sm:w-18 sm:text-end " + label.look)
              .children(renamed && change.before.sha256 === file.sha256 ? "Renamed" : label.name),
          );
      }),
    );
}
