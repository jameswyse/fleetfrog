import { CircleCheck, CircleDashed, FileText, Split } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";

import { withInlineCode } from "../../markdown/withInlineCode.ts";
import { instant } from "../../sessions/sessionsView.ts";
import { describeRecorder } from "../recordOrigin.ts";
import { recordVersions } from "../recordVersions.ts";
import { emptyRow, panelRows, rowDetails, rowLink } from "./overviewPanel.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { ProjectRecord } from "@fleetfrog/protocol/projects";

import type { RecorderNames } from "../recordOrigin.ts";

const shown = 3;

const kinds = {
  decision: { icon: Split, label: "Decision", tone: "" },
  claimed: { icon: CircleDashed, label: "Claimed result", tone: "" },
  confirmed: { icon: CircleCheck, label: "Confirmed by you", tone: "font-medium text-clean" },
} as const;

const kindOf = ({ kind, confirmedAt }: ProjectRecord) =>
  kinds[kind === "decision" ? kind : confirmedAt === null ? "claimed" : "confirmed"];

export function recordRows<M>(
  h: Html.H<M>,
  options: {
    readonly projectId: string;
    readonly records: ReadonlyArray<ProjectRecord>;
    readonly names: RecorderNames | null;
    readonly saving: boolean;
    readonly linkRef: (recordId: string) => Renderer.Ref<HTMLAnchorElement>;
    readonly onConfirm: (recordId: string) => M;
  },
) {
  const { projectId, records, names, saving, linkRef, onConfirm } = options;
  const { current, earlierThan } = recordVersions(records);

  if (current.length === 0) {
    return emptyRow(h, "No decisions or results yet.");
  }

  return panelRows(h, {
    items: current,
    most: shown,
    draw: (record, rowClass) => {
      const { recordId, title, library, source, recordedBy } = record;
      const { icon, label, tone } = kindOf(record);
      const earlier = names ? earlierThan(record).length : 0;

      return h.li
        .key(recordId)
        .class(rowClass + "flex items-center gap-4 px-4 py-3 max-xs:flex-wrap")
        .children(
          h.div.class("min-w-0 flex-1 max-xs:basis-full").children(
            h.a
              .ref(linkRef(recordId))
              .attr(
                "href",
                AppRoute.Project.href({
                  params: { projectId },
                  search: { tab: "records", record: recordId },
                }),
              )
              .class(rowLink)
              .children(
                h.span
                  .attr("dir", "auto")
                  .class("line-clamp-2 font-semibold")
                  .children(withInlineCode(h, title)),
              ),
            rowDetails(h, {
              id: recordId,
              at: instant(record.recordedAt),
              details: [
                h.span
                  .class("inline-flex items-center gap-1.5 " + tone)
                  .children(Icon(h, icon, "size-3.5"), label),
                earlier > 0 && h.span.children(plural(earlier, "earlier version")),
                names &&
                  library &&
                  h.span
                    .class("inline-flex min-w-0 items-center gap-1")
                    .children(
                      Icon(h, FileText, "size-3.5"),
                      h.span
                        .attr("dir", "auto")
                        .class("max-w-[24ch] truncate")
                        .children(library.title),
                    ),
                names &&
                  h.span.children(
                    describeRecorder(h, recordId, { source, client: recordedBy }, names),
                  ),
              ],
            }),
          ),
          record.kind === "result" &&
            record.confirmedAt === null &&
            h.span.class("relative z-[1] shrink-0").children(
              Button(h, {
                className: "max-md:min-h-11",
                disabled: saving,
                onPress: onConfirm(recordId),
              })
                .attr("aria-label", `Confirm ${title}`)
                .children("Confirm"),
            ),
        );
    },
  });
}
