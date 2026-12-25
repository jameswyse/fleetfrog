import { CloudOff, Download, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { externalLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { describeAgentUpdate } from "./AgentUpdate.ts";
import { describeNearlyFullDisk } from "./nearlyFullDisk.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { FleetMachine } from "./fleetView.ts";

export function MachineNotices<M>(
  h: Html.H<M>,
  {
    described: { machine, nearlyFullDisks, repositories, endingKey },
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
        h.span.class("min-w-0 flex-1 basis-32").children(text),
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
      ...nearlyFullDisks.map((disk) =>
        notice(
          "disk:" + disk.name,
          TriangleAlert,
          "danger",
          describeNearlyFullDisk(disk, usage?.disks.length ?? 1),
          disk.holdsHome ? forwardLink(h, AppRoute.Trash.href(), "Open Trash") : undefined,
        ),
      ),
      endingKey !== null &&
        notice(
          "tailscale",
          TriangleAlert,
          endingKey.expired ? "danger" : "changes",
          h.span.children(
            endingKey.expired ? "The Tailscale key expired " : "The Tailscale key expires ",
            RelativeTime(h, { key: "key", props: { at: endingKey.expiresAt } }),
            endingKey.expired
              ? ". Sign in to Tailscale on this machine to bring it back."
              : ", and this machine then drops off your network.",
          ),
          externalLink(h, "Open Tailscale", "https://console.tailscale.com/admin/machines"),
        ),
      repositories.problems > 0 &&
        notice(
          "repositories",
          TriangleAlert,
          "danger",
          repositories.problems === 1
            ? "1 repository has a problem."
            : `${plural(repositories.problems, "repository", "repositories")} have problems.`,
          forwardLink(h, tab("repos"), "Review repositories"),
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
