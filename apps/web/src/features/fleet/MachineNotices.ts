import { CloudOff, Download, TriangleAlert } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { forwardLink } from "#/ui/forwardLink.ts";
import { externalLink, guideLink } from "#/ui/guideLink.ts";
import { Icon } from "#/ui/Icon.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import type { IconNode } from "lucide";

import type { DescribedMachine } from "./fleetView.ts";

export function MachineNotices<M>(
  h: Html.H<M>,
  { machine, agentUpdate: update, endingKey }: DescribedMachine,
  { diskUnavailable }: { diskUnavailable: boolean },
) {
  const { connection } = machine;

  const updateNotice =
    update && !["waiting", "updating", "retrying"].includes(update.state) ? update : null;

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

  return h.ul.class("space-y-2 empty:hidden").children(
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
    (diskUnavailable || updateNotice !== null) &&
      notice(
        "update",
        updateNotice?.tone === "danger" ? TriangleAlert : Download,
        updateNotice?.tone === "danger" ? "danger" : "changes",
        h.span.children(
          updateNotice && `${updateNotice.label}. `,
          diskUnavailable &&
            h.span.attr("role", "alert").children("Update the agent before measuring this disk."),
        ),
        update === null
          ? guideLink(h, "How to update", "fleet.md#update-an-agent")
          : forwardLink(
              h,
              AppRoute.Machine.href({
                params: { machineId: machine.id },
                search: { tab: "settings" },
              }),
              diskUnavailable ? "Open machine settings" : "Review update",
            ),
      ),
  );
}
