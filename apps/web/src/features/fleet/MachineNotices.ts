import { ChevronRight, CloudOff, Download, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { diskUsedBytes } from "@fleetfrog/protocol/domain/usageShares";

import { describeAgentUpdate } from "./AgentUpdate.ts";
import { formatDiskSize, percent } from "./systemFormat.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { FleetMachine } from "./fleetView.ts";

export function forwardLink<M>(h: Html.H<M>, href: string, text: string) {
  return h.a
    .attr("href", href)
    .class(
      "ms-auto inline-flex min-h-7 shrink-0 items-center gap-1 rounded font-medium text-accent-text hover:underline",
    )
    .children(text, Icon(h, ChevronRight, "size-3.75 rtl:-scale-x-100"));
}

export function MachineNotices<M>(
  h: Html.H<M>,
  {
    described: { machine, disk, diskNearlyFull, repositories },
    hubVersion,
  }: { readonly described: FleetMachine; readonly hubVersion: string },
) {
  const { connection, usage } = machine;
  const update = describeAgentUpdate(machine, hubVersion);

  const tab = (name: "repos" | "settings") =>
    AppRoute.Machine.href({ params: { machineId: machine.id }, search: { tab: name } });

  const notice = (
    key: string,
    icon: IconNode,
    tone: "danger" | "changes" | "quiet",
    text: View.Children<M, never>[number],
    link?: View.Content<M>,
  ) =>
    h.li
      .key(key)
      .class(
        "flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-4 py-2 font-medium " +
          { danger: "bg-danger-soft", changes: "bg-changes-soft", quiet: "bg-fill-hover" }[tone],
      )
      .children(
        Icon(
          h,
          icon,
          { danger: "text-danger", changes: "text-changes", quiet: "text-ink-muted" }[tone],
        ),
        h.span.class("min-w-0 flex-1").children(text),
        link,
      );

  return h.ul
    .class("space-y-2 empty:hidden")
    .children(
      connection._tag === "Offline" &&
        notice(
          "offline",
          CloudOff,
          "quiet",
          h.span.children(
            connection.lastSeenAt === null
              ? "This machine hasn't connected yet."
              : [
                  "Last seen ",
                  RelativeTime(h, { key: "seen", props: { at: connection.lastSeenAt } }),
                  ". Everything here is from before then.",
                ],
          ),
        ),
      diskNearlyFull &&
        disk !== null &&
        usage?.disk &&
        notice(
          "disk",
          TriangleAlert,
          "danger",
          `Disk is ${percent.format(disk)} full, with ${formatDiskSize(usage.disk.totalBytes - diskUsedBytes(usage.disk))} free.`,
          forwardLink(h, AppRoute.Cleanup.href(), "Open Cleanup"),
        ),
      repositories.problems > 0 &&
        notice(
          "repositories",
          TriangleAlert,
          "danger",
          repositories.problems === 1
            ? "1 repo has a problem."
            : `${plural(repositories.problems, "repo")} have problems.`,
          forwardLink(h, tab("repos"), "Review repos"),
        ),
      update !== null &&
        notice(
          "update",
          update.tone === "danger" ? TriangleAlert : Download,
          update.tone === "danger" ? "danger" : "changes",
          `${update.label}.`,
          forwardLink(h, tab("settings"), "Review update"),
        ),
    );
}
