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
  unknown: { name: "Unknown", look: "text-ink-muted" },
} satisfies Record<FileChange["kind"], { readonly name: string; readonly look: string }>;

const sizeOf = ({ missing, size }: SavedFile) => (missing ? "missing" : formatBytes(size));

function describe(
  change: FileChange,
  { from, to }: { readonly from: number; readonly to: number },
) {
  if (change.kind === "added" || change.kind === "removed") {
    return sizeOf(change.file);
  }

  if (change.kind === "unknown") {
    return change.missing === "both"
      ? "Missing from both versions"
      : `Missing from version ${change.missing === "from" ? from : to}`;
  }

  if (change.before.path !== change.after.path) {
    return `Was ${change.before.path}`;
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
        const file = "file" in change ? change.file : change.after;
        const label = labels[change.kind];

        const isEarlier =
          change.kind === "removed" || (change.kind === "unknown" && change.savedIn === "from");

        const renamed = change.kind === "changed" && change.before.sha256 === file.sha256;

        return h.li
          .key(`${change.kind}:${file.path}`)
          .class("flex min-h-10 flex-wrap items-center gap-x-3 px-4 py-1.5")
          .children(
            h.a
              .attrs({
                href: AppRoute.LibraryVersion.href({
                  params: { item, version: isEarlier ? from : to },
                  search: { ...search, file: file.path },
                }),
                dir: "auto",
              })
              .class(
                "min-w-0 flex-1 basis-36 wrap-anywhere text-accent-text underline-offset-2 hover:underline",
              )
              .children(file.path),
            h.span
              .class("min-w-0 text-[0.8125rem] wrap-anywhere text-ink-muted tabular-nums")
              .children(describe(change, { from, to })),
            h.span
              .class("text-[0.8125rem] font-medium sm:w-18 sm:text-end " + label.look)
              .children(renamed ? "Renamed" : label.name),
          );
      }),
    );
}
