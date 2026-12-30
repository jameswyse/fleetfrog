import { dateOnly } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";

import type { Html } from "effect/ui/html";

import type { CleanupItem } from "@fleetfrog/protocol/domain/containerCleanup";

export const cleanupLabels = {
  containers: "Stopped containers",
  images: "Unused images",
  networks: "Unused networks",
  volumes: "Unused volumes",
};

export function cleanupSize(items: readonly CleanupItem[], mode: "size" | "estimate" = "size") {
  const measured = items.filter((item) => item.kind !== "networks");

  if (!measured.length) {
    return null;
  }

  const bytes = measured.reduce((n, item) => n + (item.size ?? 0), 0);
  const unknown = measured.some((item) => item.size === null);

  if (unknown) {
    return "Size unknown";
  }

  if (mode === "estimate") {
    return "Free up to " + formatBytes(bytes);
  }

  return (measured.some((item) => item.kind === "images") ? "Up to " : "") + formatBytes(bytes);
}

export function cleanupLoss(items: readonly CleanupItem[]) {
  if (items.some((i) => i.kind === "volumes")) {
    return "All data in this volume will be permanently deleted.";
  }

  if (items.some((i) => i.kind === "containers")) {
    return "Files inside the selected containers will be lost. Volumes and mounted folders stay.";
  }

  return "You can't undo this.";
}

export function cleanupRow<M>(h: Html.H<M>, item: CleanupItem) {
  const created = Date.parse(item.createdAt ?? "");

  return [
    h.span.class("min-w-0 flex-1 wrap-anywhere").children(
      h.bdi.attr("translate", "no").class("block font-medium").children(item.name),
      h.bdi
        .attr("translate", "no")
        .class("block text-[0.8125rem] text-ink-muted")
        .children(
          {
            volumes: Number.isNaN(created)
              ? "Creation date unknown"
              : "Created " + dateOnly.format(created),
            networks: "Bridge network",
            images:
              "Image " +
              item.detail +
              (item.origin === "registry"
                ? ""
                : item.origin === "built"
                  ? " · Built here"
                  : " · Origin unknown"),
            containers: item.detail,
          }[item.kind],
        ),
    ),
    item.size !== null && h.span.class("shrink-0 tabular-nums").children(formatBytes(item.size)),
  ];
}

export function cleanupDetails<M>(h: Html.H<M>, items: readonly CleanupItem[]) {
  return h.ul
    .class("divide-y divide-line rounded-xl border border-line bg-surface")
    .children(
      items.map((item) =>
        h.li.class("flex items-center gap-3 px-3 py-2").children(...cleanupRow(h, item)),
      ),
    );
}

export function confirmVolume<M>(
  h: Html.H<M>,
  { checked, toggle }: { checked: boolean; toggle: M },
) {
  return h.label
    .class("flex min-h-11 cursor-pointer items-center gap-3")
    .children(
      h.input
        .attr("type", "checkbox")
        .class("size-4 shrink-0 accent-accent")
        .checked(checked)
        .on("change", toggle),
      "I no longer need the data in this volume.",
    );
}
